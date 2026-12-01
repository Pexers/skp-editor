// Texture processing in plain JS plus WebAssembly codecs (MozJPEG and a PNG
// codec), so it behaves the same in browsers and in Node.
import decodeJpegWasm, { init as initJpegDecoder } from '../vendor/jsquash/jpeg/decode.js';
import encodeJpegWasm, { init as initJpegEncoder } from '../vendor/jsquash/jpeg/encode.js';
import decodePngWasm, { init as initPngDecoder } from '../vendor/jsquash/png/decode.js';
import encodePngWasm, { init as initPngEncoder } from '../vendor/jsquash/png/encode.js';
import { copy, u16, u32, u16be, u32be } from './bytes.js';

let codecs;

// Browsers fetch each codec's .wasm file next to its script; Node reads them from disk.
function codecsReady() {
  codecs ||= (async () => {
    if (typeof process !== 'object' || !process.versions?.node) return;
    const { readFile } = await import('node:fs/promises');
    const load = async (path) => WebAssembly.compile(await readFile(new URL(`../vendor/jsquash/${path}`, import.meta.url)));
    const [dec, enc, png] = await Promise.all([
      load('jpeg/codec/dec/mozjpeg_dec.wasm'), load('jpeg/codec/enc/mozjpeg_enc.wasm'), load('png/codec/pkg/squoosh_png_bg.wasm'),
    ]);
    await Promise.all([initJpegDecoder(dec), initJpegEncoder(enc), initPngDecoder(png), initPngEncoder(png)]);
  })();
  return codecs;
}

// ---------- file headers ----------

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function imageFormat(data) {
  if (data[0] === 0xff && data[1] === 0xd8) return 'jpeg';
  if (PNG_SIGNATURE.every((v, i) => data[i] === v)) return 'png';
  return null;
}

// The EXIF orientation tag from an APP1 segment, or 0 when there is none.
function exifOrientation(seg) {
  if (seg.length < 14 || seg[0] !== 0x45 || seg[1] !== 0x78 || seg[2] !== 0x69 || seg[3] !== 0x66) return 0;
  const tiff = seg.subarray(6);
  const le = tiff[0] === 0x49;
  const r16 = (p) => (le ? u16(tiff, p) : u16be(tiff, p));
  const ifd = le ? u32(tiff, 4) : u32be(tiff, 4);
  if (ifd + 2 > tiff.length) return 0;
  for (let i = 0, n = r16(ifd); i < n; i++) {
    const e = ifd + 2 + i * 12;
    if (e + 12 > tiff.length) break;
    if (r16(e) === 0x0112) return r16(e + 8);
  }
  return 0;
}

// Size and EXIF orientation of a JPEG or PNG, read from its header without decoding it.
export function imageInfo(data) {
  const format = imageFormat(data);
  if (format === 'png') return data.length >= 24 ? { format, width: u32be(data, 16), height: u32be(data, 20), orientation: 1 } : null;
  if (format !== 'jpeg') return null;
  let orientation = 1;
  for (let p = 2; p + 9 <= data.length;) {
    if (data[p] !== 0xff) return null;
    const marker = data[p + 1];
    if (marker === 0xff) { p++; continue; }
    const len = u16be(data, p + 2);
    if (marker === 0xe1) orientation = exifOrientation(data.subarray(p + 4, p + 2 + len)) || orientation;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { format, width: u16be(data, p + 7), height: u16be(data, p + 5), orientation };
    }
    p += 2 + len;
  }
  return null;
}

// ---------- codecs ----------

// Images are { width, height, data } with 4 bytes (RGBA) per pixel.
export async function decode(data) {
  await codecsReady();
  const format = imageFormat(data);
  if (!format) throw new Error('only JPG and PNG images can be read');
  const buffer = copy(data).buffer;
  const image = format === 'jpeg' ? await decodeJpegWasm(buffer) : await decodePngWasm(buffer);
  return { width: image.width, height: image.height, data: new Uint8ClampedArray(image.data) };
}

// JPEGs are baseline (not progressive) with 8-bit quantisation tables, the
// most widely supported kind. PNGs are 8-bit RGBA, never palette-based.
export async function encode(format, image, { quality = 92 } = {}) {
  await codecsReady();
  if (format === 'png') return new Uint8Array(await encodePngWasm(image));
  return new Uint8Array(await encodeJpegWasm(flatten(image), {
    quality, baseline: true, progressive: false, optimize_coding: true, quant_table: 3, arithmetic: false,
  }));
}

// ---------- pixels ----------

export function solid(width, height, [r, g, b]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  }
  return { width, height, data };
}

// Mean of each colour channel over all pixels.
export function average({ data }) {
  const sum = [0, 0, 0];
  for (let i = 0; i < data.length; i += 4) {
    sum[0] += data[i];
    sum[1] += data[i + 1];
    sum[2] += data[i + 2];
  }
  const n = Math.max(1, data.length / 4);
  return sum.map((s) => Math.round(s / n));
}

// Composites transparent pixels onto white, since JPEG has no transparency.
function flatten({ width, height, data }) {
  const out = new Uint8ClampedArray(data.length);
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3] / 255;
    for (let c = 0; c < 3; c++) out[i + c] = data[i + c] * a + 255 * (1 - a);
    out[i + 3] = 255;
  }
  return { width, height, data: out };
}

function crop({ width, data }, x, y, w, h) {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let row = 0; row < h; row++) {
    const start = ((y + row) * width + x) * 4;
    out.set(data.subarray(start, start + w * 4), row * w * 4);
  }
  return { width: w, height: h, data: out };
}

function lanczos3(x) {
  if (x === 0) return 1;
  if (x <= -3 || x >= 3) return 0;
  const px = Math.PI * x;
  return (3 * Math.sin(px) * Math.sin(px / 3)) / (px * px);
}

// For each output pixel along one axis: the first source pixel and the normalised filter weights.
function weights(src, dst) {
  const scale = src / dst;
  const stretch = Math.max(1, scale);
  const support = 3 * stretch;
  const starts = new Int32Array(dst);
  const lists = [];
  for (let i = 0; i < dst; i++) {
    const center = (i + 0.5) * scale;
    const lo = Math.max(0, Math.floor(center - support));
    const hi = Math.min(src - 1, Math.ceil(center + support));
    const w = new Float32Array(hi - lo + 1);
    let sum = 0;
    for (let j = lo; j <= hi; j++) sum += (w[j - lo] = lanczos3((j + 0.5 - center) / stretch));
    for (let k = 0; k < w.length; k++) w[k] /= sum;
    starts[i] = lo;
    lists.push(w);
  }
  return { starts, lists };
}

// Lanczos-3 resampling with premultiplied alpha, so transparent pixels don't
// bleed their colour into the edges.
export function resize(image, width, height) {
  const { width: sw, height: sh, data } = image;
  if (width === sw && height === sh) return image;
  const kx = weights(sw, width);
  const mid = new Float32Array(width * sh * 4);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < width; x++) {
      const w = kx.lists[x];
      let p = (y * sw + kx.starts[x]) * 4;
      let r = 0; let g = 0; let b = 0; let a = 0;
      for (let k = 0; k < w.length; k++, p += 4) {
        const fa = w[k] * data[p + 3];
        r += data[p] * fa;
        g += data[p + 1] * fa;
        b += data[p + 2] * fa;
        a += fa;
      }
      const o = (y * width + x) * 4;
      mid[o] = r;
      mid[o + 1] = g;
      mid[o + 2] = b;
      mid[o + 3] = a;
    }
  }
  const ky = weights(sh, height);
  const out = new Uint8ClampedArray(width * height * 4);
  const stride = width * 4;
  for (let y = 0; y < height; y++) {
    const w = ky.lists[y];
    for (let x = 0; x < width; x++) {
      let p = ky.starts[y] * stride + x * 4;
      let r = 0; let g = 0; let b = 0; let a = 0;
      for (let k = 0; k < w.length; k++, p += stride) {
        r += mid[p] * w[k];
        g += mid[p + 1] * w[k];
        b += mid[p + 2] * w[k];
        a += mid[p + 3] * w[k];
      }
      const o = (y * width + x) * 4;
      const inv = a > 0 ? 1 / a : 0;
      out[o] = r * inv;
      out[o + 1] = g * inv;
      out[o + 2] = b * inv;
      out[o + 3] = a;
    }
  }
  return { width, height, data: out };
}

// Scales down to fit inside size × size, keeping the aspect ratio. Never enlarges.
export function fitInside(image, size) {
  const scale = Math.min(1, size / image.width, size / image.height);
  if (scale >= 1) return image;
  return resize(image, Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
}

// A size × size square from the centre of the image, filling it completely.
export function cover(image, size) {
  const side = Math.min(image.width, image.height);
  const square = crop(image, (image.width - side) >> 1, (image.height - side) >> 1, side, side);
  return resize(square, size, size);
}

// ---------- tint ----------

const LINEAR = Float64Array.from({ length: 256 }, (_, c) => {
  const v = c / 255;
  return v > 0.04045 ? ((v + 0.055) / 1.055) ** 2.4 : v / 12.92;
});
const gamma = (v) => 255 * (v > 0.0031308 ? 1.055 * v ** (1 / 2.4) - 0.055 : 12.92 * v);
const labF = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
const labInv = (t) => (t ** 3 > 0.008856 ? t ** 3 : (t - 16 / 116) / 7.787);
const luma = ([r, g, b]) => 0.299 * r + 0.587 * g + 0.114 * b;

function toLab(r, g, b) {
  const [R, G, B] = [LINEAR[r], LINEAR[g], LINEAR[b]];
  const fx = labF((R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047);
  const fy = labF(R * 0.2126 + G * 0.7152 + B * 0.0722);
  const fz = labF((R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function fromLab(L, a, b) {
  const fy = (L + 16) / 116;
  const X = labInv(fy + a / 500) * 0.95047;
  const Y = labInv(fy);
  const Z = labInv(fy - b / 200) * 1.08883;
  return [
    gamma(3.2406 * X - 1.5372 * Y - 0.4986 * Z),
    gamma(-0.9689 * X + 1.8758 * Y + 0.0415 * Z),
    gamma(0.0557 * X - 0.204 * Y + 1.057 * Z),
  ];
}

// Approximates how the desktop app draws a tinted texture: the texture's
// lightness in the material's hue, scaled to that colour's brightness.
export function tint(image, color) {
  const [, ta, tb] = toLab(...color);
  const out = new Uint8ClampedArray(image.data.length);
  const { data } = image;
  for (let i = 0; i < data.length; i += 4) {
    const [L] = toLab(data[i], data[i + 1], data[i + 2]);
    out.set(fromLab(L, ta, tb), i);
    out[i + 3] = 255;
  }
  const factor = luma(color) / Math.max(1, luma(average({ data: out })));
  for (let i = 0; i < out.length; i += 4) {
    out[i] *= factor;
    out[i + 1] *= factor;
    out[i + 2] *= factor;
  }
  return { width: image.width, height: image.height, data: out };
}
