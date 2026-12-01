'use strict';

// Independent safety check run on every saved file before it can be downloaded.
// It re-reads the output from scratch and rejects anything that changed more
// than the requested edits.
const { readZip, getEntryData, crc32 } = require('./zip');
const { TlvNode } = require('./tlv');

class VerifyError extends Error {}

// Edits may only touch names (definition 0x157e, material 0x32cc) and the
// attribute dictionaries under an entity (0x05dd) where authors live.
const NAME_TAGS = new Set([0x157e, 0x32cc]);
const ATTRS_TAG = 0x05dd;
const ENTITY_TAG = 0x05dc;

function fail(msg) {
  throw new VerifyError(msg);
}

function checkZip(before, after, allowedEntries) {
  const a = readZip(before);
  const b = readZip(after);
  if (!a.prefix.equals(b.prefix)) fail('File header changed.');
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
    if (crc32(data) !== eb.central.readUInt32LE(16) || data.length !== eb.central.readUInt32LE(24)) fail(`${eb.name} failed its checksum.`);
    if (ea.central.readUInt16LE(10) !== eb.central.readUInt16LE(10)) fail(`${ea.name} changed compression method.`);
    // Recompression may change the stored bytes, but the content must stay identical.
    if (!allowedEntries.has(ea.name) && !ea.raw.equals(eb.raw) && !getEntryData(ea).equals(data)) fail(`${ea.name} changed unexpectedly.`);
  });
  return { a, b };
}

// Walks both trees together. Identical subtrees are skipped by comparing bytes,
// so this stays fast even for large models.
function compareTrees(na, nb, path, problems) {
  if (problems.length > 5) return;
  if (na.tag !== nb.tag) return problems.push(`${fmt(path)}: record type changed`);
  const va = na.value;
  const vb = nb.value;
  if (va.equals(vb)) return;
  const here = path.concat(na.tag);
  if (here.some((t) => NAME_TAGS.has(t) || t === ATTRS_TAG)) return;

  const ka = na.tryChildren();
  const kb = nb.tryChildren();
  if (!ka || !kb) return problems.push(`${fmt(here)}: data changed`);
  // An entity may gain an attribute block when authors are added for the first time.
  const extra = kb.slice(ka.length);
  const appendedAttrs = na.tag === ENTITY_TAG && extra.length === 1 && extra[0].tag === ATTRS_TAG;
  if (ka.length !== kb.length && !appendedAttrs) return problems.push(`${fmt(here)}: structure changed`);
  ka.forEach((ca, i) => compareTrees(ca, kb[i], here, problems));
}

function fmt(path) {
  return path.map((t) => `0x${t.toString(16)}`).join('/');
}

/**
 * @param before  Buffer of the file before the edits
 * @param after   Buffer about to be offered for download
 * @param expected { allowedEntries:Set<string>, materials:Map<id,{name,authors}>, components:Map<id,{name,authors}> }
 * @param SkpFile SkpFile class (injected to avoid a circular require)
 */
async function verifySave(before, after, expected, SkpFile) {
  const { a, b } = checkZip(before, after, expected.allowedEntries);

  const mdA = TlvNode.parseRoot(getEntryData(a.entries.find((e) => e.name === 'model.dat')));
  const mdB = TlvNode.parseRoot(getEntryData(b.entries.find((e) => e.name === 'model.dat')));
  const problems = [];
  compareTrees(mdA, mdB, [], problems);
  if (problems.length) fail(`Model data changed outside the edited fields: ${problems.join('; ')}`);

  let reopened;
  try {
    reopened = await new SkpFile(after).overview({ previews: false });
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
      if (JSON.stringify(item.authors) !== JSON.stringify(w.authors)) fail(`Authors of ${item.name} didn't save correctly.`);
    }
  }
}

module.exports = { verifySave, VerifyError };
