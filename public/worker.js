// Runs all file processing off the page's main thread. It plays the part a
// server used to: it holds the imported file in memory and only ever replaces
// it with a version that passed SkpFile.saveSafely. Nothing leaves the device.
import { SkpFile, EditError, SaveError } from './lib/skp.js';
import { imageFormat } from './lib/images.js';

const PREVIEW_SIZE = 160;
const MIME = { jpeg: 'image/jpeg', png: 'image/png' };

let session = null;
// Previews by entry name and checksum, so saves only redraw images that changed.
let previewCache = new Map();

const blobOf = (data) => new Blob([data], { type: MIME[imageFormat(data)] || 'application/octet-stream' });

// A small square JPEG, cropped from the centre like the material swatches in
// the desktop application. Falls back to the original image where the
// browser can't draw in a worker, and to no preview if it can't read the image.
async function makePreview(data) {
  const blob = blobOf(data);
  if (typeof OffscreenCanvas !== 'function') return blob;
  try {
    const bitmap = await createImageBitmap(blob);
    const side = Math.min(bitmap.width, bitmap.height);
    const canvas = new OffscreenCanvas(PREVIEW_SIZE, PREVIEW_SIZE);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, PREVIEW_SIZE, PREVIEW_SIZE);
    bitmap.close();
    return await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
  } catch {
    return null;
  }
}

async function withPreviews(file) {
  const ov = file.overview();
  const cache = new Map();
  const preview = async (entryName, make) => {
    if (!entryName) return null;
    // Checksum and sizes from the ZIP header identify the content without reading it.
    const key = `${entryName}:${file.entries.get(entryName).central.subarray(16, 28).join()}`;
    if (!cache.has(key)) cache.set(key, previewCache.get(key) ?? await make(file.entryData(entryName)));
    return cache.get(key);
  };
  // One at a time keeps memory low with many large textures.
  for (const m of ov.materials) {
    m.preview = await preview(m.previewEntry, makePreview);
    delete m.previewEntry;
  }
  for (const c of ov.components) {
    c.thumbnail = await preview(c.thumbnailEntry, async (data) => blobOf(data));
    delete c.thumbnailEntry;
  }
  previewCache = cache;
  return ov;
}

const handlers = {
  async open({ data, name }) {
    const bytes = new Uint8Array(data);
    const file = new SkpFile(bytes);
    previewCache = new Map();
    session = { file, bytes, name };
    return { name, ...(await withPreviews(file)) };
  },

  // Each save starts from the last verified file. The session only changes
  // after SkpFile.saveSafely has verified the new file, so a failure at any
  // step keeps the previous good version.
  async save({ edits }) {
    if (!session) throw new EditError('Import a .skp file first.');
    const { file, buffer } = await SkpFile.saveSafely(session.bytes, edits || {});
    const previousSize = session.bytes.length;
    session = { ...session, file, bytes: buffer };
    return { size: buffer.length, previousSize, ...(await withPreviews(file)) };
  },

  materialImage({ id }) {
    const { fileName, data } = session.file.materialImage(id);
    return { fileName, blob: blobOf(data) };
  },

  download() {
    return {
      fileName: `${session.name.replace(/\.skp$/i, '')}-edited.skp`,
      blob: new Blob([session.bytes], { type: 'application/octet-stream' }),
    };
  },

  close() {
    session = null;
    previewCache = new Map();
  },
};

self.addEventListener('message', async ({ data: { id, type, args } }) => {
  try {
    self.postMessage({ id, result: await handlers[type](args || {}) });
  } catch (err) {
    const known = err instanceof EditError || err instanceof SaveError;
    if (!known) console.error(err);
    self.postMessage({ id, error: known ? err.message : 'Something went wrong while processing the file.' });
  }
});
