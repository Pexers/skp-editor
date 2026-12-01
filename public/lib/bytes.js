// Byte helpers on plain Uint8Arrays, so the same code runs in browsers and Node.

const encoder = new TextEncoder();
// Keeps a leading byte-order mark, so decoding and re-encoding text never drops it.
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

export const utf8 = (s) => encoder.encode(s);
export const text = (b) => decoder.decode(b);

// Node passes Buffers, whose methods behave differently; use a plain view of the same memory.
export const plain = (b) => (b.constructor === Uint8Array ? b : new Uint8Array(b.buffer, b.byteOffset, b.byteLength));

export function copy(b) {
  const out = new Uint8Array(b.length);
  out.set(b);
  return out;
}

export function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export function equal(a, b) {
  if (a.length !== b.length) return false;
  let i = 0;
  // Compares 4 bytes at a time when both arrays can be aligned the same way.
  if (a.byteOffset % 4 === b.byteOffset % 4) {
    for (; i < a.length && (a.byteOffset + i) % 4; i++) if (a[i] !== b[i]) return false;
    const n = (a.length - i) >> 2;
    if (n > 0) {
      const wa = new Uint32Array(a.buffer, a.byteOffset + i, n);
      const wb = new Uint32Array(b.buffer, b.byteOffset + i, n);
      for (let k = 0; k < n; k++) if (wa[k] !== wb[k]) return false;
      i += n * 4;
    }
  }
  for (; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export const u16 = (b, p) => b[p] | (b[p + 1] << 8);
export const u32 = (b, p) => (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16)) + b[p + 3] * 0x1000000;
export const u16be = (b, p) => (b[p] << 8) | b[p + 1];
export const u32be = (b, p) => b[p] * 0x1000000 + ((b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]);

export function setU16(b, p, v) {
  b[p] = v & 0xff;
  b[p + 1] = (v >>> 8) & 0xff;
}

export function setU32(b, p, v) {
  b[p] = v & 0xff;
  b[p + 1] = (v >>> 8) & 0xff;
  b[p + 2] = (v >>> 16) & 0xff;
  b[p + 3] = (v >>> 24) & 0xff;
}

export function u32Bytes(v) {
  const b = new Uint8Array(4);
  setU32(b, 0, v);
  return b;
}

export const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
