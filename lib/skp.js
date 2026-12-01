'use strict';

const sharp = require('sharp');
const { readZip, writeZip, getEntryData, setEntryData, recompressEntry } = require('./zip');
const { TlvNode } = require('./tlv');
const { verifySave, VerifyError } = require('./verify');

// Record tags in model.dat, found by inspecting .skp files.
const TAG = {
  MATERIALS: 0x01f7,
  LAYERS: 0x01f8,
  DEFINITIONS: [0x01f9, 0x1770, 0x1771],
  DEFINITION: 0x157c,
  DEF_GUID: 0x157d,
  DEF_NAME: 0x157e,
  DEF_KIND: 0x1583,
  DEF_THUMBNAIL: [0x1585, 0x251c, 0x251e, 0x2328, 0x232a],
  DEF_ENTITY: [0x1388, 0x07d0, 0x05dc],
  // Placed copies (instances): the model's top level and each definition's contents
  // hold lists of instances, each pointing at a definition by its entity ID.
  // Component instances sit directly in INSTANCES; group instances are wrapped in GROUP.
  MODEL_CONTENTS: [0x01f6, 0x1388],
  DEF_CONTENTS: 0x1388,
  INSTANCES: 0x138c,
  GROUPS: 0x138d,
  GROUP: 0x1d4c,
  INSTANCE: 0x1964,
  INSTANCE_DEF: 0x1967,
  ENTITY_ID: 0x05de,
  MATERIAL: 0x32c8,
  // The material's folder key (materials/<key>/), not its display name, which lives in material.xml.
  MAT_NAME: 0x32cc,
  MAT_THUMBNAIL: [0x32ce, 0x2134],
  ENTITY: 0x05dc,
  ENTITY_ATTRS: 0x05dd,
  ATTR_ROOT: 0x36b1,
  ATTR_LIST: 0x36b2,
  DICT: 0x36b3,
  DICT_ENTITY: 0x36b0,
  DICT_NAME: 0x36b4,
  DICT_ENTRIES: 0x36b5,
  DICT_KEY: 0x36b6,
  DICT_FLAG: 0x36b7,
  VARIANT: 0x38a4,
  V_STRING: 0x38ad,
  V_ARRAY: 0x38ae,
};

// SKP files keep component authors in this attribute dictionary. Materials have no authors.
const AUTHOR_DICT = 'GSU_ContributorsInfo';
const AUTHOR_KEY = 'NicknamesKey';
const KINDS = { 0: 'component', 1: 'group', 2: 'image' };
const THUMBNAIL_SIZE = 256;
const PREVIEW_SIZE = 160;
const MAX_NAME_LENGTH = 255;
const SOLID_TEXTURE_SIZE = 8;
// Only these texture formats are rewritten; anything else (BMP, TGA, TIFF…) is left untouched.
const EDITABLE_IMAGE = /\.(jpe?g|png)$/i;

class EditError extends Error {}
// Raised when an edited file fails verification; the edits are discarded.
class SaveError extends Error {}

// ---------- XML helpers ----------

const XML_DECODE = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
const decodeXml = (s) => s.replace(/&(lt|gt|quot|apos|amp);/g, (_, e) => XML_DECODE[e]);
const encodeXml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function findTag(xml, tag) {
  const m = xml.match(new RegExp(`<${tag}\\b[^>]*>`));
  return m ? m[0] : null;
}

function getAttr(tagText, attr) {
  if (!tagText) return undefined;
  const m = tagText.match(new RegExp(`\\s${attr}="([^"]*)"`));
  return m ? decodeXml(m[1]) : undefined;
}

function setAttr(xml, tag, attr, value) {
  const encoded = encodeXml(String(value));
  return xml.replace(new RegExp(`<${tag}\\b[^>]*>`), (t) => {
    const re = new RegExp(`(\\s${attr}=")[^"]*(")`);
    if (re.test(t)) return t.replace(re, (_, a, b) => a + encoded + b);
    return t.replace(/\s*(\/?>)$/, (_, end) => ` ${attr}="${encoded}"${end}`);
  });
}

// ---------- image helpers ----------

async function averageColor(image) {
  const { channels } = await sharp(image).stats();
  return channels.slice(0, 3).map((c) => Math.round(c.mean));
}

// Approximates how the desktop app draws a tinted texture: the texture's
// shading in the material colour, at that colour's brightness.
async function tintLike(image, [r, g, b]) {
  const lum = ([r, g, b]) => 0.299 * r + 0.587 * g + 0.114 * b;
  const tinted = await sharp(image).removeAlpha().tint({ r, g, b }).toBuffer();
  return sharp(tinted).linear(lum([r, g, b]) / Math.max(1, lum(await averageColor(tinted))), 0);
}

// material.xml stores the average colour as 0xAABBGGRR.
const packColor = ([r, g, b]) => String((((255 << 24) | (b << 16) | (g << 8) | r) >>> 0));

// Encodes in the same format as the existing entry, so file names and references never change.
// JPEGs are baseline (not progressive) for maximum compatibility. The
// `mozjpeg` preset is not used because it forces progressive output; its
// size-saving options are set one by one instead.
function encodeLike(entryName, pipeline, { quality = 92 } = {}) {
  if (!EDITABLE_IMAGE.test(entryName)) throw new EditError(`${entryName.split('/').pop()} is not a JPG or PNG, so it can't be changed.`);
  return /\.png$/i.test(entryName)
    ? pipeline.png({ compressionLevel: 9, adaptiveFiltering: true, palette: false }).toBuffer()
    : pipeline.flatten({ background: '#ffffff' }).jpeg({
      quality, progressive: false, optimiseCoding: true, trellisQuantisation: true, overshootDeringing: true, quantisationTable: 3,
    }).toBuffer();
}

// ---------- model.dat helpers ----------

function childPath(node, tags) {
  let cur = node;
  for (const tag of tags) {
    if (!cur) return undefined;
    const kids = cur.tryChildren();
    cur = kids ? kids.find((c) => c.tag === tag) : undefined;
  }
  return cur;
}

function u32(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n, 0);
  return b;
}

function decodeVariant(node) {
  if (!node || node.tag !== TAG.VARIANT) return null;
  const inner = node.tryChildren()?.[0];
  if (!inner) return null;
  if (inner.tag === TAG.V_STRING) return inner.text();
  if (inner.tag === TAG.V_ARRAY) return (inner.tryChildren() || []).map(decodeVariant);
  return null;
}

function stringArrayVariant(values) {
  const items = values.map((v) => TlvNode.container(TAG.VARIANT, [TlvNode.leaf(TAG.V_STRING, v)]));
  return TlvNode.container(TAG.VARIANT, [TlvNode.container(TAG.V_ARRAY, items)]);
}

function attributeList(entity, create) {
  let parent = entity;
  for (const tag of [TAG.ENTITY_ATTRS, TAG.ATTR_ROOT, TAG.ATTR_LIST]) {
    let next = parent.child(tag);
    if (!next) {
      if (!create) return null;
      next = TlvNode.container(tag, []);
      parent.children().push(next);
    }
    parent = next;
  }
  return parent;
}

function findDict(list, name) {
  return list.children().find((d) => d.tag === TAG.DICT && d.child(TAG.DICT_NAME)?.text() === name);
}

function getAuthors(entity) {
  if (!entity) return [];
  const list = attributeList(entity, false);
  const dict = list && findDict(list, AUTHOR_DICT);
  if (!dict) return [];
  const entries = dict.child(TAG.DICT_ENTRIES)?.children() || [];
  const i = entries.findIndex((e) => e.tag === TAG.DICT_KEY && e.text() === AUTHOR_KEY);
  const value = i >= 0 ? decodeVariant(entries[i + 1]) : null;
  if (typeof value === 'string') return [value];
  return Array.isArray(value) ? value.filter((v) => typeof v === 'string') : [];
}

// Returns true when model.dat changed.
function setAuthors(entity, authors) {
  if (sameList(getAuthors(entity), authors)) return false;
  const existing = attributeList(entity, false);
  let dict = existing && findDict(existing, AUTHOR_DICT);
  if (!dict) {
    if (!authors.length) return false;
    dict = TlvNode.container(TAG.DICT, [
      TlvNode.leaf(TAG.DICT_ENTITY, Buffer.alloc(0)),
      TlvNode.leaf(TAG.DICT_NAME, AUTHOR_DICT),
      TlvNode.container(TAG.DICT_ENTRIES, []),
      TlvNode.leaf(TAG.DICT_FLAG, u32(1)),
    ]);
    attributeList(entity, true).children().push(dict);
  }
  const entries = dict.child(TAG.DICT_ENTRIES).children();
  const value = stringArrayVariant(authors);
  const i = entries.findIndex((e) => e.tag === TAG.DICT_KEY && e.text() === AUTHOR_KEY);
  if (i >= 0 && entries[i + 1]?.tag === TAG.VARIANT) entries[i + 1] = value;
  else entries.push(TlvNode.leaf(TAG.DICT_KEY, AUTHOR_KEY), value);
  return true;
}

function sameList(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function cleanAuthors(list) {
  if (!Array.isArray(list)) throw new EditError('Authors must be a list.');
  return list.map((a) => String(a).trim()).filter(Boolean);
}

function cleanOptimize(opt) {
  if (!opt) return null;
  const maxSize = Number(opt.maxSize);
  const quality = Number(opt.quality ?? 82);
  if (!Number.isInteger(maxSize) || maxSize < 128 || maxSize > 8192) throw new EditError('Texture size limit must be between 128 and 8192 px.');
  if (!Number.isInteger(quality) || quality < 40 || quality > 100) throw new EditError('Image quality must be between 40 and 100.');
  return { maxSize, quality };
}

function cleanName(name, what) {
  const n = String(name ?? '').trim();
  if (!n) throw new EditError(`${what} name cannot be empty.`);
  if (n.length > MAX_NAME_LENGTH) throw new EditError(`${what} name "${n.slice(0, 40)}…" is too long.`);
  return n;
}

function ensureUnique(names, what) {
  const seen = new Set();
  for (const n of names) {
    const key = n.toLowerCase();
    if (seen.has(key)) throw new EditError(`Two ${what}s would be named "${n}". Names must be unique.`);
    seen.add(key);
  }
}

// ---------- SKP file ----------

class SkpFile {
  constructor(buf) {
    try {
      this.zip = readZip(buf);
      this.size = buf.length;
      this.entries = new Map(this.zip.entries.map((e) => [e.name, e]));
      this.modelEntry = this.entries.get('model.dat');
      if (!this.modelEntry) throw new Error('model.dat is missing.');
      this.root = TlvNode.parseRoot(getEntryData(this.modelEntry));
      this.modelDirty = false;
      this.compressOnSave = false;
      this.materials = this._loadMaterials();
      this.components = this._loadComponents();
      this._loadPlacements();
    } catch (err) {
      if (err instanceof EditError) throw err;
      throw new EditError(`This doesn't look like a supported .skp file (${err.message})`);
    }
  }

  _data(name) {
    const e = this.entries.get(name);
    return e ? getEntryData(e) : null;
  }

  _setData(name, buf) {
    setEntryData(this.entries.get(name), buf);
  }

  _loadMaterials() {
    const stubs = new Map();
    const collect = (node, owner) => {
      if (node.tag === TAG.MATERIAL) {
        try {
          const name = node.child(TAG.MAT_NAME)?.text();
          if (name !== undefined) stubs.set(name, { node, owner });
          // The stored name can differ from material.xml (e.g. "_1" vs "*1"); the thumbnail path identifies the folder reliably.
          const thumb = childPath(node, TAG.MAT_THUMBNAIL)?.text();
          const folder = thumb && thumb.match(/^materials\/(.+)\/thumbnail\.jpg$/);
          if (folder) stubs.set(`folder:${folder[1]}`, { node, owner });
        } catch {
          // Not a material record; ignore.
        }
        return;
      }
      (node.tryChildren() || []).forEach((c) => collect(c, owner));
    };
    const rootKids = this.root.children();
    for (const [tag, owner] of [[TAG.MATERIALS, 'model'], [TAG.LAYERS, 'tag']]) {
      rootKids.filter((n) => n.tag === tag).forEach((n) => collect(n, owner));
    }

    const materials = [];
    for (const e of this.zip.entries) {
      const m = e.name.match(/^materials\/([^/]+)\/material\.xml$/);
      if (!m) continue;
      const xml = getEntryData(e).toString('utf8');
      const name = getAttr(findTag(xml, 'mat:material'), 'name');
      if (name === undefined) continue;
      const folder = m[1];
      const imageTag = findTag(xml, 'mat:image');
      const textureTag = findTag(xml, 'mat:texture');
      const file = getAttr(imageTag, 'file_name') || (getAttr(textureTag, 'textureFilename') || '').split(/[\\/]/).pop();
      const imageEntry = file && this.entries.has(`materials/${folder}/${file}`) ? `materials/${folder}/${file}` : null;
      const stub = stubs.get(`folder:${folder}`) || stubs.get(folder) || stubs.get(name);
      // Tag colours are stored as materials (e.g. "Layer_Layer0"), but they belong
      // to their tag and aren't listed as materials in the desktop application.
      if (stub?.owner === 'tag') continue;
      materials.push({
        id: folder,
        xmlEntry: e.name,
        xml,
        name,
        stub: stub?.node,
        imageEntry,
        thumbnailEntry: this.entries.has(`materials/${folder}/thumbnail.jpg`) ? `materials/${folder}/thumbnail.jpg` : null,
      });
    }
    return materials;
  }

  _loadComponents() {
    const list = childPath(this.root, TAG.DEFINITIONS);
    if (!list) return [];
    return list.children()
      .filter((n) => n.tag === TAG.DEFINITION)
      .map((def) => {
        // Measured before parsing children, while the raw record is still intact.
        const bytes = def.value.length;
        const nameNode = def.child(TAG.DEF_NAME);
        const kindNode = def.child(TAG.DEF_KIND);
        const kind = kindNode && kindNode.value.length >= 4 ? kindNode.value.readUInt32LE(0) : 0;
        let thumbnailEntry = null;
        try {
          const path = childPath(def, TAG.DEF_THUMBNAIL)?.text();
          if (path && this.entries.has(path)) thumbnailEntry = path;
        } catch {
          // No thumbnail.
        }
        return {
          id: def.child(TAG.DEF_GUID)?.value.toString('hex') || nameNode.text(),
          nameNode,
          entity: childPath(def, TAG.DEF_ENTITY),
          kind: KINDS[kind] || 'other',
          bytes,
          thumbnailEntry,
          def,
        };
      })
      .filter((c) => c.nameNode);
  }

  // Counts where each definition is placed: at the model's top level, or
  // inside other components and groups (nested). Read-only.
  _loadPlacements() {
    const list = (contents, tag) => (contents && childPath(contents, [tag])?.tryChildren()) || [];
    const instancesIn = (contents) => [
      ...list(contents, TAG.INSTANCES),
      ...list(contents, TAG.GROUPS).filter((g) => g.tag === TAG.GROUP).map((g) => g.tryChildren()?.find((n) => n.tag === TAG.INSTANCE)),
    ].filter(Boolean);
    const byEntityId = new Map();
    for (const c of this.components) {
      const id = c.entity?.tryChildren()?.find((n) => n.tag === TAG.ENTITY_ID)?.value.toString('hex');
      if (id) byEntityId.set(id, c);
      c.topLevel = 0;
      c.parents = new Set();
    }
    const place = (contents, parent) => {
      for (const inst of instancesIn(contents)) {
        if (inst.tag !== TAG.INSTANCE) continue;
        const target = byEntityId.get(inst.tryChildren()?.find((n) => n.tag === TAG.INSTANCE_DEF)?.value.toString('hex'));
        if (!target) continue;
        if (parent) target.parents.add(parent.id);
        else target.topLevel++;
      }
    };
    place(childPath(this.root, TAG.MODEL_CONTENTS), null);
    for (const c of this.components) place(c.def.child(TAG.DEF_CONTENTS), c);
  }

  _material(id) {
    const m = this.materials.find((x) => x.id === id);
    if (!m) throw new EditError(`Unknown material "${id}".`);
    return m;
  }

  _component(id) {
    const c = this.components.find((x) => x.id === id);
    if (!c) throw new EditError(`Unknown component "${id}".`);
    return c;
  }

  _describeMaterial(m) {
    const tag = findTag(m.xml, 'mat:material');
    const tex = findTag(m.xml, 'mat:texture');
    const num = (v) => (v === undefined ? null : Number(v));
    return {
      id: m.id,
      name: m.name,
      textured: Boolean(m.imageEntry),
      is3d: getAttr(tag, 'workflow') === '1' || /<mat:enable_(metalness|roughness|normal|occlusion)>1</.test(m.xml),
      // Type 2: the desktop app recolours the texture with the material colour
      // (colorizeType 1 tints it, 0 shifts its hue), so the image alone looks different.
      colorized: Boolean(m.imageEntry) && getAttr(tag, 'type') === '2',
      color: [num(getAttr(tag, 'colorRed')), num(getAttr(tag, 'colorGreen')), num(getAttr(tag, 'colorBlue'))],
      size: tex ? [num(getAttr(tex, 'xScale')), num(getAttr(tex, 'yScale'))] : null,
      imageName: m.imageEntry ? m.imageEntry.split('/').pop() : null,
      imageEditable: Boolean(m.imageEntry) && EDITABLE_IMAGE.test(m.imageEntry),
      imageBytes: m.imageEntry ? this.entries.get(m.imageEntry).raw.length : 0,
      editable: Boolean(m.stub),
    };
  }

  // Splits the file size into parts that add up exactly to the total: each
  // entry counts its stored data plus its ZIP headers, and the file header and
  // directory end go to "other".
  sizeBreakdown() {
    const textures = new Set(this.materials.map((m) => m.imageEntry).filter(Boolean));
    const parts = { model: 0, textures: 0, materials: 0, componentPreviews: 0, other: 0 };
    for (const e of this.zip.entries) {
      const bytes = 30 + e.localName.length + e.localExtra.length + e.raw.length
        + 46 + e.nameRaw.length + e.centralExtra.length + e.comment.length;
      let part = 'other';
      if (e.name === 'model.dat') part = 'model';
      else if (textures.has(e.name)) part = 'textures';
      else if (e.name.startsWith('materials/')) part = 'materials';
      else if (e.name.startsWith('thumbnails/')) part = 'componentPreviews';
      parts[part] += bytes;
    }
    parts.other += this.size - Object.values(parts).reduce((a, b) => a + b, 0);
    return parts;
  }

  // Pass { previews: false } for a fast listing without image data.
  async overview({ previews = true } = {}) {
    const materials = await Promise.all(this.materials.map(async (m) => {
      const info = this._describeMaterial(m);
      const source = previews && m.imageEntry ? this._data(m.imageEntry) : null;
      if (source) {
        try {
          const meta = await sharp(source).metadata();
          info.pixels = [meta.width, meta.height];
          info.solid = meta.width <= SOLID_TEXTURE_SIZE && meta.height <= SOLID_TEXTURE_SIZE;
          info.rotated = meta.orientation > 1;
          // For recoloured textures, show the file's own thumbnail: it is what the desktop app shows.
          const shown = info.colorized && m.thumbnailEntry ? this._data(m.thumbnailEntry) : source;
          info.preview = `data:image/jpeg;base64,${(await sharp(shown).resize(PREVIEW_SIZE, PREVIEW_SIZE, { fit: 'cover' }).jpeg({ quality: 80 }).toBuffer()).toString('base64')}`;
        } catch {
          info.preview = null;
        }
      }
      return info;
    }));
    const components = this.components.map((c) => {
      const thumb = previews && c.thumbnailEntry ? this._data(c.thumbnailEntry) : null;
      return {
        id: c.id,
        name: c.nameNode.text(),
        kind: c.kind,
        bytes: c.bytes,
        topLevel: c.topLevel,
        parents: [...c.parents],
        authors: getAuthors(c.entity),
        editableAuthors: Boolean(c.entity),
        thumbnail: thumb ? `data:image/jpeg;base64,${thumb.toString('base64')}` : null,
      };
    });
    return { materials, components, sizes: this.sizeBreakdown() };
  }

  // Only the display name in material.xml changes. The name stored in model.dat
  // is the key of the material's folder; changing it makes the material load
  // without its settings or texture (it shows up white).
  renameMaterial(id, name) {
    const m = this._material(id);
    if (m.name === name) return;
    if (!m.stub) throw new EditError(`Material "${m.name}" can't be renamed.`);
    this._setXml(m, setAttr(m.xml, 'mat:material', 'name', name));
    m.name = name;
  }

  async convertMaterialTo2D(id) {
    const m = this._material(id);
    if (!this._describeMaterial(m).is3d) return;
    let xml = setAttr(m.xml, 'mat:material', 'workflow', '0');
    xml = setAttr(xml, 'mat:material', 'pbrPromoState', '0');
    xml = xml.replace(/<mat:enable_(metalness|roughness|normal|occlusion)>1</g, '<mat:enable_$1>0<');
    this._setXml(m, xml);
    await this._writeThumbnail(m);
  }

  async setMaterialImage(id, upload) {
    const m = this._material(id);
    let img;
    try {
      img = sharp(upload).rotate();
      await img.metadata();
    } catch {
      throw new EditError(`The image for "${m.name}" couldn't be read. Use a JPG or PNG.`);
    }
    const data = await encodeLike(m.imageEntry, img);
    const { width, height } = await sharp(data).metadata();
    const rgb = await averageColor(data);
    this._setData(m.imageEntry, data);

    let xml = setAttr(m.xml, 'mat:texture', 'avgColor', packColor(rgb));
    // Colourised materials (type 2) keep their tint colour; plain image materials show the image's average colour.
    if (getAttr(findTag(xml, 'mat:material'), 'type') !== '2') {
      ['colorRed', 'colorGreen', 'colorBlue'].forEach((attr, i) => { xml = setAttr(xml, 'mat:material', attr, rgb[i]); });
    }
    // Keep the real-world width and follow the new image's aspect ratio.
    const xScale = Number(getAttr(findTag(xml, 'mat:texture'), 'xScale'));
    if (xScale > 0 && width && height) {
      const yScale = String(xScale * (height / width));
      xml = setAttr(xml, 'mat:texture', 'yScale', yScale);
      if (findTag(xml, 'mat:pbrMR')) xml = setAttr(xml, 'mat:pbrMR', 'yScale', yScale);
    }
    this._setXml(m, xml);
    await this._writeThumbnail(m);
  }

  _setXml(m, xml) {
    m.xml = xml;
    this._setData(m.xmlEntry, Buffer.from(xml, 'utf8'));
  }

  async _writeThumbnail(m) {
    if (!m.thumbnailEntry) return;
    let thumb;
    const info = this._describeMaterial(m);
    if (info.colorized && getAttr(findTag(m.xml, 'mat:material'), 'colorizeType') === '1') {
      thumb = (await tintLike(this._data(m.imageEntry), info.color.map((c) => c ?? 128))).resize(THUMBNAIL_SIZE, THUMBNAIL_SIZE, { fit: 'cover' });
    } else if (m.imageEntry) {
      thumb = sharp(this._data(m.imageEntry)).resize(THUMBNAIL_SIZE, THUMBNAIL_SIZE, { fit: 'cover' });
    } else {
      const [r, g, b] = info.color.map((c) => c ?? 128);
      thumb = sharp({ create: { width: THUMBNAIL_SIZE, height: THUMBNAIL_SIZE, channels: 3, background: { r, g, b } } });
    }
    this._setData(m.thumbnailEntry, await thumb.jpeg({ quality: 85 }).toBuffer());
  }

  renameComponent(id, name) {
    const c = this._component(id);
    if (c.nameNode.text() === name) return;
    c.nameNode.setValue(name);
    this.modelDirty = true;
  }

  setComponentAuthors(id, authors) {
    const c = this._component(id);
    if (!c.entity) throw new EditError(`Component "${c.nameNode.text()}" can't store an author.`);
    if (setAuthors(c.entity, authors)) this.modelDirty = true;
  }

  // Validates everything first so a bad edit never produces a half-edited file.
  async applyEdits(edits = {}, images = {}) {
    const matEdits = Object.entries(edits.materials || {});
    const compEdits = Object.entries(edits.components || {});

    const matNames = new Map(this.materials.map((m) => [m.id, m.name]));
    for (const [id, e] of matEdits) {
      this._material(id);
      if (e.name !== undefined) matNames.set(id, cleanName(e.name, 'Material'));
      if (e.authors !== undefined) throw new EditError('Materials have no authors; only components and groups do.');
    }
    ensureUnique([...matNames.values()], 'material');

    const compNames = new Map(this.components.map((c) => [c.id, c.nameNode.text()]));
    for (const [id, e] of compEdits) {
      this._component(id);
      if (e.name !== undefined) compNames.set(id, cleanName(e.name, 'Component'));
      if (e.authors !== undefined) e.authors = cleanAuthors(e.authors);
    }
    ensureUnique([...compNames.values()], 'component');

    for (const [id, e] of matEdits) {
      if (e.optimize !== undefined) e.optimize = cleanOptimize(e.optimize);
      if (e.removeTexture && images[id]) throw new EditError(`Material "${this._material(id).name}" can't get a new image and have its texture removed at the same time.`);
    }
    // Image edits only apply to materials that have an image.
    const needsImage = new Set([...Object.keys(images), ...matEdits.filter(([, e]) => e.removeTexture).map(([id]) => id)]);
    for (const id of needsImage) {
      const m = this._material(id);
      if (!m.imageEntry) throw new EditError(`Material "${m.name}" is a plain colour and has no image.`);
      if (!EDITABLE_IMAGE.test(m.imageEntry)) throw new EditError(`The texture of "${m.name}" is not a JPG or PNG, so it can't be changed.`);
    }

    for (const [id, e] of matEdits) {
      if (e.name !== undefined) this.renameMaterial(id, matNames.get(id));
      if (e.to2d) await this.convertMaterialTo2D(id);
    }
    for (const [id, buf] of Object.entries(images)) await this.setMaterialImage(id, buf);
    for (const [id, e] of matEdits) {
      if (e.removeTexture) await this.removeMaterialTexture(id);
      // Runs after replacements so a newly uploaded image is optimized too.
      else if (e.optimize) await this.optimizeMaterialImage(id, e.optimize);
    }
    for (const [id, e] of compEdits) {
      if (e.name !== undefined) this.renameComponent(id, compNames.get(id));
      if (e.authors !== undefined) this.setComponentAuthors(id, e.authors);
    }
    if (edits.compress) this.compressOnSave = true;
  }

  // Downscales oversized textures and re-encodes them in the same format.
  // The real-world texture size is unchanged, so the model looks the same,
  // just with fewer pixels. Kept only when the result is actually smaller.
  async optimizeMaterialImage(id, { maxSize, quality }) {
    const m = this._material(id);
    if (!m.imageEntry || !EDITABLE_IMAGE.test(m.imageEntry)) return;
    const source = this._data(m.imageEntry);
    // Re-encoding drops the EXIF rotation tag, which could turn the texture, so rotated images are skipped.
    if ((await sharp(source).metadata()).orientation > 1) return;
    const out = await encodeLike(m.imageEntry, sharp(source).resize(maxSize, maxSize, { fit: 'inside', withoutEnlargement: true }), { quality });
    if (out.length < source.length) this._setData(m.imageEntry, out);
  }

  // "Removes" a texture without changing the file structure: the image is
  // replaced by a tiny solid image in its average colour (same name and
  // format), so the material looks like a plain colour and the space is freed.
  async removeMaterialTexture(id) {
    const m = this._material(id);
    const [r, g, b] = await averageColor(this._data(m.imageEntry));
    const solid = sharp({ create: { width: SOLID_TEXTURE_SIZE, height: SOLID_TEXTURE_SIZE, channels: 3, background: { r, g, b } } });
    this._setData(m.imageEntry, await encodeLike(m.imageEntry, solid, { quality: 95 }));
    this._setXml(m, setAttr(m.xml, 'mat:texture', 'avgColor', packColor([r, g, b])));
    await this._writeThumbnail(m);
  }

  materialImage(id) {
    const m = this._material(id);
    if (!m.imageEntry) throw new EditError(`Material "${m.name}" has no image.`);
    return { fileName: m.imageEntry.split('/').pop(), data: this._data(m.imageEntry) };
  }

  toBuffer() {
    if (this.modelDirty) {
      this._setData('model.dat', this.root.serialize());
      this.modelDirty = false;
    }
    if (this.compressOnSave) {
      this.zip.entries.forEach(recompressEntry);
      this.compressOnSave = false;
    }
    return writeZip(this.zip);
  }

  // The only save path the server uses: edits run on a private copy, and the
  // result must pass verifySave before it's returned. Any failure throws and
  // leaves the caller's current file untouched.
  static async saveSafely(before, edits = {}, images = {}) {
    const copy = new SkpFile(before);
    const current = await copy.overview({ previews: false });
    await copy.applyEdits(edits, images);
    const after = copy.toBuffer();

    const allowedEntries = new Set(['model.dat']);
    const touched = new Set([...Object.keys(edits.materials || {}), ...Object.keys(images)]);
    for (const m of copy.materials.filter((x) => touched.has(x.id))) {
      [m.xmlEntry, m.imageEntry, m.thumbnailEntry].filter(Boolean).forEach((e) => allowedEntries.add(e));
    }
    const expect = (items, changes) => new Map(items.map((it) => {
      const e = changes[it.id] || {};
      return [it.id, {
        name: e.name !== undefined ? String(e.name).trim() : it.name,
        authors: e.authors !== undefined ? cleanAuthors(e.authors) : it.authors,
      }];
    }));
    const expected = {
      allowedEntries,
      materials: expect(current.materials, edits.materials || {}),
      components: expect(current.components, edits.components || {}),
    };

    try {
      await verifySave(before, after, expected, SkpFile);
    } catch (err) {
      if (err instanceof VerifyError) {
        throw new SaveError(`Save cancelled to protect your file: ${err.message} Nothing was changed.`);
      }
      throw err;
    }
    return { file: new SkpFile(after), buffer: after };
  }
}

module.exports = { SkpFile, EditError, SaveError };
