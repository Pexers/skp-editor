'use strict';

// Minimal ZIP reader/writer that preserves every header byte of untouched
// entries, so a file can be rewritten without unexpected differences.
const zlib = require('zlib');

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;

const CRC_TABLE = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function findEocd(buf) {
  const min = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === SIG_EOCD) return i;
  }
  throw new Error('Not a .skp file: no ZIP directory found.');
}

// SKP files start with a binary header followed by a ZIP archive whose
// offsets are relative to the start of the archive, not the file.
function readZip(buf) {
  const eocdPos = findEocd(buf);
  const eocd = Buffer.from(buf.subarray(eocdPos));
  const count = eocd.readUInt16LE(10);
  const cdSize = eocd.readUInt32LE(12);
  const cdOff = eocd.readUInt32LE(16);
  if (count === 0xffff || cdOff === 0xffffffff) throw new Error('ZIP64 files are not supported.');
  const base = eocdPos - cdSize - cdOff;
  if (base < 0) throw new Error('Corrupt ZIP directory.');

  const zip = buf.subarray(base);
  const entries = [];
  let p = cdOff;
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(p) !== SIG_CENTRAL) throw new Error('Corrupt ZIP central directory.');
    const central = Buffer.from(zip.subarray(p, p + 46));
    const nl = central.readUInt16LE(28);
    const el = central.readUInt16LE(30);
    const cl = central.readUInt16LE(32);
    const nameRaw = Buffer.from(zip.subarray(p + 46, p + 46 + nl));
    const centralExtra = Buffer.from(zip.subarray(p + 46 + nl, p + 46 + nl + el));
    const comment = Buffer.from(zip.subarray(p + 46 + nl + el, p + 46 + nl + el + cl));
    p += 46 + nl + el + cl;

    if (central.readUInt16LE(8) & 0x8) throw new Error('ZIP data descriptors are not supported.');
    const off = central.readUInt32LE(42);
    if (zip.readUInt32LE(off) !== SIG_LOCAL) throw new Error('Corrupt ZIP local header.');
    const local = Buffer.from(zip.subarray(off, off + 30));
    const lnl = local.readUInt16LE(26);
    const lel = local.readUInt16LE(28);
    const localName = Buffer.from(zip.subarray(off + 30, off + 30 + lnl));
    const localExtra = Buffer.from(zip.subarray(off + 30 + lnl, off + 30 + lnl + lel));
    const dataStart = off + 30 + lnl + lel;
    const raw = zip.subarray(dataStart, dataStart + central.readUInt32LE(20));

    entries.push({ name: nameRaw.toString('utf8'), central, nameRaw, centralExtra, comment, local, localName, localExtra, raw });
  }
  return { prefix: Buffer.from(buf.subarray(0, base)), entries, eocd };
}

function getEntryData(entry) {
  const method = entry.central.readUInt16LE(10);
  if (method === 0) return entry.raw;
  if (method === 8) return zlib.inflateRawSync(entry.raw);
  throw new Error(`Unsupported compression method ${method} in ${entry.name}.`);
}

function setEntryData(entry, data) {
  const method = entry.central.readUInt16LE(10);
  entry.raw = method === 8 ? zlib.deflateRawSync(data, { level: 9 }) : Buffer.from(data);
  const crc = crc32(data);
  for (const [hdr, at] of [[entry.local, 14], [entry.central, 16]]) {
    hdr.writeUInt32LE(crc, at);
    hdr.writeUInt32LE(entry.raw.length, at + 4);
    hdr.writeUInt32LE(data.length, at + 8);
  }
}

// Lossless: re-deflates at the highest level and keeps the result only if smaller.
// The CRC and uncompressed size stay the same because the data is identical.
function recompressEntry(entry) {
  if (entry.central.readUInt16LE(10) !== 8 || entry.raw.length === 0) return;
  const raw = zlib.deflateRawSync(getEntryData(entry), { level: 9, memLevel: 9 });
  if (raw.length >= entry.raw.length) return;
  entry.raw = raw;
  entry.local.writeUInt32LE(raw.length, 18);
  entry.central.writeUInt32LE(raw.length, 20);
}

function writeZip({ prefix, entries, eocd }) {
  const parts = [prefix];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const local = Buffer.concat([e.local, e.localName, e.localExtra]);
    parts.push(local, e.raw);
    const central = Buffer.from(e.central);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, e.nameRaw, e.centralExtra, e.comment);
    offset += local.length + e.raw.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.from(eocd);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  parts.push(cd, end);
  return Buffer.concat(parts);
}

module.exports = { readZip, writeZip, getEntryData, setEntryData, recompressEntry, crc32 };
