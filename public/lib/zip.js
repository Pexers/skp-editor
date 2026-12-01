// Minimal ZIP reader/writer that preserves every header byte of untouched
// entries, so a file can be rewritten without unexpected differences.
import { inflateSync, deflateSync } from '../vendor/fflate.js';
import { plain, copy, concat, text, u16, u32, setU16, setU32 } from './bytes.js';

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;

const CRC_TABLE = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

export function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function findEocd(buf) {
  const min = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= min; i--) {
    if (u32(buf, i) === SIG_EOCD) return i;
  }
  throw new Error('Not a .skp file: no ZIP directory found.');
}

// SKP files start with a binary header followed by a ZIP archive whose
// offsets are relative to the start of the archive, not the file.
export function readZip(input) {
  const buf = plain(input);
  const eocdPos = findEocd(buf);
  const eocd = copy(buf.subarray(eocdPos));
  const count = u16(eocd, 10);
  const cdSize = u32(eocd, 12);
  const cdOff = u32(eocd, 16);
  if (count === 0xffff || cdOff === 0xffffffff) throw new Error('ZIP64 files are not supported.');
  const base = eocdPos - cdSize - cdOff;
  if (base < 0) throw new Error('Corrupt ZIP directory.');

  const zip = buf.subarray(base);
  const entries = [];
  let p = cdOff;
  for (let i = 0; i < count; i++) {
    if (u32(zip, p) !== SIG_CENTRAL) throw new Error('Corrupt ZIP central directory.');
    const central = copy(zip.subarray(p, p + 46));
    const nl = u16(central, 28);
    const el = u16(central, 30);
    const cl = u16(central, 32);
    const nameRaw = copy(zip.subarray(p + 46, p + 46 + nl));
    const centralExtra = copy(zip.subarray(p + 46 + nl, p + 46 + nl + el));
    const comment = copy(zip.subarray(p + 46 + nl + el, p + 46 + nl + el + cl));
    p += 46 + nl + el + cl;

    if (u16(central, 8) & 0x8) throw new Error('ZIP data descriptors are not supported.');
    const off = u32(central, 42);
    if (u32(zip, off) !== SIG_LOCAL) throw new Error('Corrupt ZIP local header.');
    const local = copy(zip.subarray(off, off + 30));
    const lnl = u16(local, 26);
    const lel = u16(local, 28);
    const localName = copy(zip.subarray(off + 30, off + 30 + lnl));
    const localExtra = copy(zip.subarray(off + 30 + lnl, off + 30 + lnl + lel));
    const dataStart = off + 30 + lnl + lel;
    const raw = zip.subarray(dataStart, dataStart + u32(central, 20));

    entries.push({ name: text(nameRaw), central, nameRaw, centralExtra, comment, local, localName, localExtra, raw });
  }
  return { prefix: copy(buf.subarray(0, base)), entries, eocd };
}

export function getEntryData(entry) {
  const method = u16(entry.central, 10);
  if (method === 0) return entry.raw;
  if (method === 8) return inflateSync(entry.raw);
  throw new Error(`Unsupported compression method ${method} in ${entry.name}.`);
}

export function setEntryData(entry, data) {
  const method = u16(entry.central, 10);
  entry.raw = method === 8 ? deflateSync(data, { level: 9 }) : copy(data);
  const crc = crc32(data);
  for (const [hdr, at] of [[entry.local, 14], [entry.central, 16]]) {
    setU32(hdr, at, crc);
    setU32(hdr, at + 4, entry.raw.length);
    setU32(hdr, at + 8, data.length);
  }
}

// Lossless: re-deflates at the highest level and keeps the result only if smaller.
// The CRC and uncompressed size stay the same because the data is identical.
export function recompressEntry(entry) {
  if (u16(entry.central, 10) !== 8 || entry.raw.length === 0) return;
  const raw = deflateSync(getEntryData(entry), { level: 9, mem: 12 });
  if (raw.length >= entry.raw.length) return;
  entry.raw = raw;
  setU32(entry.local, 18, raw.length);
  setU32(entry.central, 20, raw.length);
}

export function writeZip({ prefix, entries, eocd }) {
  const parts = [prefix];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const local = concat([e.local, e.localName, e.localExtra]);
    parts.push(local, e.raw);
    const central = copy(e.central);
    setU32(central, 42, offset);
    centrals.push(central, e.nameRaw, e.centralExtra, e.comment);
    offset += local.length + e.raw.length;
  }
  const cd = concat(centrals);
  const end = copy(eocd);
  setU16(end, 8, entries.length);
  setU16(end, 10, entries.length);
  setU32(end, 12, cd.length);
  setU32(end, 16, offset);
  parts.push(cd, end);
  return concat(parts);
}