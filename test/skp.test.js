'use strict';

// Core guarantees only: lossless round trip, edits persist, corruption is caught.
// Requires a real .skp file; run via `docker compose run --rm test`.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const { SkpFile } = require('../lib/skp');
const { verifySave } = require('../lib/verify');
const { readZip, writeZip, setEntryData, getEntryData } = require('../lib/zip');
const { TlvNode } = require('../lib/tlv');
const sharp = require('sharp');

const FIXTURE = process.env.SKP_FIXTURE;
const skip = !FIXTURE || !fs.existsSync(FIXTURE) ? 'set SKP_FIXTURE to a .skp file' : false;
const original = skip ? null : fs.readFileSync(FIXTURE);

test('saving without edits reproduces the file byte-for-byte', { skip }, async () => {
  const { buffer } = await SkpFile.saveSafely(original, {});
  assert.ok(buffer.equals(original));
});

test('name and author edits persist after reopening', { skip }, async () => {
  const ov = await new SkpFile(original).overview({ previews: false });
  const mat = ov.materials.find((m) => m.editable);
  const comp = ov.components.find((c) => c.editableAuthors);

  const { buffer } = await SkpFile.saveSafely(original, {
    materials: { [mat.id]: { name: 'Edited Material' } },
    components: { [comp.id]: { name: 'Edited Component', authors: ['Ana', 'Pedro'] } },
  });

  const after = await new SkpFile(buffer).overview({ previews: false });
  const m = after.materials.find((x) => x.id === mat.id);
  const c = after.components.find((x) => x.id === comp.id);
  assert.strictEqual(m.name, 'Edited Material');
  assert.deepStrictEqual([c.name, c.authors], ['Edited Component', ['Ana', 'Pedro']]);
});

test('maximum compression is lossless', { skip }, async () => {
  const { buffer } = await SkpFile.saveSafely(original, { compress: true });
  const before = readZip(original).entries;
  const after = readZip(buffer).entries;
  assert.deepStrictEqual(after.map((e) => e.name), before.map((e) => e.name));
  after.forEach((e, i) => assert.ok(getEntryData(e).equals(getEntryData(before[i])), e.name));
  assert.ok(buffer.length <= original.length);
});

// The output must stay loadable by the desktop application, so image edits may
// change pixels but never entry names, order or image formats.
test('texture edits keep the file layout and image formats', { skip }, async () => {
  const file = new SkpFile(original);
  const textured = file.materials.filter((m) => m.imageEntry);
  assert.ok(textured.length >= 2, 'fixture needs at least two textured materials');
  const [optimized, removed] = textured;

  const { buffer } = await SkpFile.saveSafely(original, {
    materials: {
      [optimized.id]: { optimize: { maxSize: 128, quality: 70 } },
      [removed.id]: { removeTexture: true },
    },
  });

  const before = readZip(original).entries;
  const after = readZip(buffer).entries;
  assert.deepStrictEqual(after.map((e) => e.name), before.map((e) => e.name));
  for (const m of [optimized, removed]) {
    const entry = (list) => getEntryData(list.find((e) => e.name === m.imageEntry));
    const [was, now] = await Promise.all([sharp(entry(before)).metadata(), sharp(entry(after)).metadata()]);
    assert.strictEqual(now.format, was.format, m.imageEntry);
  }
});

test('verification rejects output that changed outside the edits', { skip }, async () => {
  const ov = await new SkpFile(original).overview({ previews: false });
  const map = (list) => new Map(list.map((x) => [x.id, { name: x.name, authors: x.authors }]));
  const expected = { allowedEntries: new Set(['model.dat']), materials: map(ov.materials), components: map(ov.components) };
  const tampered = (change) => {
    const zip = readZip(original);
    const md = zip.entries.find((e) => e.name === 'model.dat');
    setEntryData(md, change(Buffer.from(getEntryData(md))));
    return writeZip(zip);
  };

  await assert.rejects(verifySave(original, tampered((data) => { data[data.length - 10] ^= 0xff; return data; }), expected, SkpFile));

  // Author edits only touch a definition's own attributes, never those of a placed copy.
  const placedAttrs = tampered((data) => {
    const root = TlvNode.parseRoot(data);
    const leafIn = (node) => {
      const kids = node.tryChildren();
      if (!kids) return node.value.length ? node : null;
      for (const k of kids) { const leaf = leafIn(k); if (leaf) return leaf; }
      return null;
    };
    const copies = root.child(0x01f6).child(0x1388).child(0x138c).children();
    const attrs = copies.map((c) => c.child(0x07d0)?.child(0x05dc)?.child(0x05dd)).find(Boolean);
    assert.ok(attrs, 'fixture needs a placed copy with attributes');
    const leaf = leafIn(attrs);
    const value = Buffer.from(leaf.value);
    value[0] ^= 0xff;
    leaf.setValue(value);
    return root.serialize();
  });
  await assert.rejects(verifySave(original, placedAttrs, expected, SkpFile), /outside the edited fields/);
});
