// Independent safety check run on every saved file before it can be downloaded.
// It re-reads the output from scratch and rejects anything that changed more
// than the requested edits.
import { readZip, getEntryData, crc32 } from './zip.js';
import { TlvNode } from './tlv.js';
import { equal, u16, u32, u16be } from './bytes.js';

export class VerifyError extends Error {}

// Edits may only touch, inside a component or group definition
// (0x1f9/0x1770/0x1771/0x157c), its name (0x157e) and the attribute block of
// its own entity (0x1388/0x07d0/0x05dc/0x05dd), where authors live. Attribute
// blocks elsewhere, e.g. on placed copies, must not change. Material records
// (0x32c8) never change: material names live in material.xml, the name in
// model.dat (0x32cc) is the material's folder key, and materials have no authors.
const DEFINITION_PATH = [0x01f9, 0x1770, 0x1771, 0x157c];
const NAME_TAG = 0x157e;
const ENTITY_PATH = [0x1388, 0x07d0, 0x05dc];
const ATTRS_TAG = 0x05dd;
const MATERIAL_TAG = 0x32c8;

// `path` starts with the root record's tag, which is skipped.
const startsWith = (path, at, prefix) => prefix.every((t, i) => path[at + i] === t);
const inDefinition = (path) => startsWith(path, 1, DEFINITION_PATH);
const isDefinitionName = (path) => inDefinition(path) && path.length === 6 && path[5] === NAME_TAG;
const isDefinitionEntity = (path) => inDefinition(path) && path.length === 8 && startsWith(path, 5, ENTITY_PATH);
const isDefinitionAttrs = (path) => inDefinition(path) && path.length >= 9 && startsWith(path, 5, ENTITY_PATH) && path[8] === ATTRS_TAG;

function fail(msg) {
  throw new VerifyError(msg);
}

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const IHDR = new Uint8Array([0x49, 0x48, 0x44, 0x52]);

// A rewritten image must keep the format its name says, in the most widely
// supported variant: baseline JPEG, or PNG without a palette.
function imageProblem(name, data) {
  if (/\.jpe?g$/i.test(name)) {
    if (data[0] !== 0xff || data[1] !== 0xd8) return 'is no longer a JPEG';
    for (let p = 2; p + 4 <= data.length;) {
      if (data[p] !== 0xff) break;
      const marker = data[p + 1];
      if (marker === 0xff) { p++; continue; }
      // Start-of-frame markers; 0xc4, 0xc8 and 0xcc are other segments.
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return marker <= 0xc1 ? null : 'is not a baseline JPEG';
      p += 2 + u16be(data, p + 2);
    }
    return 'is not a valid JPEG';
  }
  if (/\.png$/i.test(name)) {
    if (data.length < 29 || !equal(data.subarray(0, 8), PNG_SIGNATURE) || !equal(data.subarray(12, 16), IHDR)) return 'is no longer a PNG';
    return data[25] === 3 ? 'became a palette PNG' : null;
  }
  return 'is not a JPG or PNG and must not change';
}

// Readers may use either copy of an entry's checksum and sizes, so they must agree.
const headersAgree = (e) => [[14, 16], [18, 20], [22, 24]].every(([l, c]) => u32(e.local, l) === u32(e.central, c))
  && u16(e.local, 8) === u16(e.central, 10);

function checkZip(before, after, allowedEntries) {
  const a = readZip(before);
  const b = readZip(after);
  if (!equal(a.prefix, b.prefix)) fail('File header changed.');
  if (a.entries.length !== b.entries.length) fail('Number of files inside the model changed.');
  a.entries.forEach((ea, i) => {
    const eb = b.entries[i];
    if (ea.name !== eb.name) fail(`Entry order changed at ${ea.name}.`);
    let data;
    try {
      data = getEntryData(eb);
    } catch (e) {
      fail(`${eb.name} can't be decompressed (${e.message}).`);
    }
    if (crc32(data) !== u32(eb.central, 16) || data.length !== u32(eb.central, 24)) fail(`${eb.name} failed its checksum.`);
    if (u16(ea.central, 10) !== u16(eb.central, 10)) fail(`${ea.name} changed compression method.`);
    if (headersAgree(ea) && !headersAgree(eb)) fail(`${eb.name} has mismatched headers.`);
    if (equal(ea.raw, eb.raw)) return;
    const unchanged = equal(getEntryData(ea), data);
    // Recompression may change the stored bytes, but the content must stay identical.
    if (!allowedEntries.has(ea.name) && !unchanged) fail(`${ea.name} changed unexpectedly.`);
    if (!unchanged && ea.name !== 'model.dat' && !/\.xml$/i.test(ea.name)) {
      const problem = imageProblem(ea.name, data);
      if (problem) fail(`${ea.name} ${problem}.`);
    }
  });
  return { a, b };
}

// Walks both trees together. Identical subtrees are skipped by comparing bytes,
// so this stays fast even for large models.
function compareTrees(na, nb, path, problems) {
  if (problems.length > 5) return;
  if (na.tag !== nb.tag) return problems.push(`${fmt(path)}: record type changed`);
  if (equal(na.value, nb.value)) return;
  const here = path.concat(na.tag);
  if (na.tag === MATERIAL_TAG) return problems.push(`${fmt(here)}: material record changed`);
  if (isDefinitionName(here) || isDefinitionAttrs(here)) return;

  const ka = na.tryChildren();
  const kb = nb.tryChildren();
  if (!ka || !kb) return problems.push(`${fmt(here)}: data changed`);
  // A definition's entity may gain an attribute block when authors are added for the first time.
  const extra = kb.slice(ka.length);
  const appendedAttrs = isDefinitionEntity(here) && extra.length === 1 && extra[0].tag === ATTRS_TAG;
  if (ka.length !== kb.length && !appendedAttrs) return problems.push(`${fmt(here)}: structure changed`);
  ka.forEach((ca, i) => compareTrees(ca, kb[i], here, problems));
}

function fmt(path) {
  return path.map((t) => `0x${t.toString(16)}`).join('/');
}

/**
 * @param before  Uint8Array of the file before the edits
 * @param after   Uint8Array about to be offered for download
 * @param expected { allowedEntries:Set<string>, materials:Map<id,{name}>, components:Map<id,{name,authors}> }
 *                 Authors are only checked where `authors` is given.
 * @param SkpFile SkpFile class (injected to avoid a circular import)
 */
export async function verifySave(before, after, expected, SkpFile) {
  const { a, b } = checkZip(before, after, expected.allowedEntries);

  const mdA = TlvNode.parseRoot(getEntryData(a.entries.find((e) => e.name === 'model.dat')));
  const mdB = TlvNode.parseRoot(getEntryData(b.entries.find((e) => e.name === 'model.dat')));
  const problems = [];
  compareTrees(mdA, mdB, [], problems);
  if (problems.length) fail(`Model data changed outside the edited fields: ${problems.join('; ')}`);

  let reopened;
  try {
    reopened = new SkpFile(after).overview({ previews: false });
  } catch (e) {
    fail(`Saved file can't be reopened (${e.message}).`);
  }
  for (const [kind, list] of [['materials', reopened.materials], ['components', reopened.components]]) {
    const want = expected[kind];
    if (list.length !== want.size) fail(`Number of ${kind} changed.`);
    for (const item of list) {
      const w = want.get(item.id);
      if (!w) fail(`Unexpected ${kind} entry ${item.name}.`);
      if (item.name !== w.name) fail(`${item.name} should be named ${w.name}.`);
      if (w.authors !== undefined && JSON.stringify(item.authors) !== JSON.stringify(w.authors)) fail(`Authors of ${item.name} didn't save correctly.`);
    }
  }
}
