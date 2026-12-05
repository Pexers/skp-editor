'use strict';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const state = {
  loaded: false,
  undownloaded: false, // saved since the last download, so leaving would lose the edited copy
  data: null,      // { materials, components, sizes } as last saved
  original: null,  // { materials, components }: Map id -> name as imported, to show previous names
  edits: emptyEdits(),
  tab: 'materials',
  busy: false,
};

const DEFAULT_OPTIMIZE = { maxSize: 1024, quality: 82 };

function emptyEdits() {
  return { materials: {}, components: {}, compress: false };
}

// ---------- small helpers ----------

const parseAuthors = (s) => s.split(',').map((a) => a.trim()).filter(Boolean);
const authorsText = (list) => list.join(', ');
const sameList = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const round = (n) => Math.round(n * 100) / 100;
const colorCss = ([r, g, b]) => `rgb(${r ?? 128}, ${g ?? 128}, ${b ?? 128})`;
const pendingName = (kind, item) => state.edits[kind][item.id]?.name ?? item.name;
const pendingAuthors = (kind, item) => state.edits[kind][item.id]?.authors ?? item.authors;

function formatBytes(n) {
  if (n >= 1048576) return `${(n / 1048576).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v === true) node.setAttribute(k, '');
    else if (v !== false && v != null) node.setAttribute(k, v);
  }
  node.append(...children.filter((c) => c != null));
  return node;
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

// ---------- file processing ----------

// Files are read, edited and verified by a worker on this device; nothing is uploaded.
const WORKER_FAILED = "The editor couldn't start in this browser. Please use a recent version of Chrome, Edge, Firefox or Safari.";
const worker = new Worker('worker.js', { type: 'module' });
const pending = new Map();
let nextCall = 0;
let workerFailed = false;

worker.addEventListener('message', ({ data: { id, result, error } }) => {
  const call = pending.get(id);
  pending.delete(id);
  if (error) call.reject(new Error(error));
  else call.resolve(result);
});

worker.addEventListener('error', (e) => {
  e.preventDefault();
  workerFailed = true;
  for (const call of pending.values()) call.reject(new Error(WORKER_FAILED));
  pending.clear();
});

function call(type, args, transfer = []) {
  if (workerFailed) return Promise.reject(new Error(WORKER_FAILED));
  return new Promise((resolve, reject) => {
    const id = ++nextCall;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, type, args }, transfer);
  });
}

// Previews arrive as images; each new listing replaces the previous links.
let objectUrls = [];
function withUrls(data) {
  objectUrls.forEach((u) => URL.revokeObjectURL(u));
  objectUrls = [];
  const url = (blob) => {
    if (!blob) return null;
    const u = URL.createObjectURL(blob);
    objectUrls.push(u);
    return u;
  };
  data.materials.forEach((m) => { m.preview = url(m.preview); });
  data.components.forEach((c) => { c.thumbnail = url(c.thumbnail); });
  return data;
}

function downloadBlob({ fileName, blob }) {
  const url = URL.createObjectURL(blob);
  const link = el('a', { href: url, download: fileName, hidden: true });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function download(type, args) {
  try {
    downloadBlob(await call(type, args));
    if (type === 'download') {
      state.undownloaded = false;
      showStartOverHint();
    }
  } catch (err) {
    toast(err.message, 'error');
  }
}

// ---------- toasts & dialogs ----------

function toast(text, kind = 'info', ms = kind === 'error' ? 9000 : 4500) {
  const t = el('div', { class: `toast toast-${kind}`, role: kind === 'error' ? 'alert' : 'status' }, text);
  t.addEventListener('click', () => t.remove());
  $('#toasts').append(t);
  setTimeout(() => t.classList.add('leaving'), ms);
  setTimeout(() => t.remove(), ms + 300);
}

// Shows the shared <dialog>. Resolves to true when confirmed.
function openDialog({ title, body, okText = 'OK', danger = false, onOpen }) {
  const dialog = $('#dialog');
  $('#dialog-title').textContent = title;
  $('#dialog-body').replaceChildren(...[].concat(body));
  const ok = $('#dialog-ok');
  ok.textContent = okText;
  ok.className = `btn ${danger ? 'btn-danger' : 'btn-primary'}`;
  ok.disabled = false;
  dialog.returnValue = '';
  dialog.showModal();
  onOpen?.(ok);
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true });
  });
}

// ---------- edits ----------

// Records a field edit, dropping it again when it matches the saved value.
function setEdit(kind, item, field, value) {
  const e = (state.edits[kind][item.id] ||= {});
  let same;
  if (field === 'authors') same = sameList(value, item.authors);
  else if (field === 'name') same = value === item.name;
  else same = !value;
  if (same) delete e[field];
  else e[field] = value;
  if (!Object.keys(e).length) delete state.edits[kind][item.id];
  updateChangeCount();
}

function tabChangeCount(kind) {
  if (kind === 'components') return Object.keys(state.edits.components).length;
  return Object.keys(state.edits.materials).length + (state.edits.compress ? 1 : 0);
}

const changeCount = () => tabChangeCount('materials') + tabChangeCount('components');

function updateChangeCount() {
  const n = changeCount();
  if (n) hideStartOverHint();
  const badge = $('#change-count');
  badge.hidden = n === 0;
  badge.textContent = `${n} unsaved change${n === 1 ? '' : 's'}`;
  $('#save-btn').disabled = state.busy || n === 0;
}

function uniqueName(kind, base, selfId) {
  const taken = new Set(state.data[kind].filter((x) => x.id !== selfId).map((x) => pendingName(kind, x).toLowerCase()));
  let name = base;
  for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${base} ${i}`;
  return name;
}

// ---------- colour naming ----------

function toLab([r, g, b]) {
  const lin = (c) => { c /= 255; return c > 0.04045 ? ((c + 0.055) / 1.055) ** 2.4 : c / 12.92; };
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047);
  const y = f(R * 0.2126 + G * 0.7152 + B * 0.0722);
  const z = f((R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

const PALETTE = window.COLOR_NAMES.map(([name, r, g, b]) => ({ name, lab: toLab([r, g, b]) }));

function colorName(rgb) {
  const lab = toLab(rgb.map((c) => c ?? 128));
  let best = PALETTE[0];
  let bestD = Infinity;
  for (const p of PALETTE) {
    const d = (p.lab[0] - lab[0]) ** 2 + (p.lab[1] - lab[1]) ** 2 + (p.lab[2] - lab[2]) ** 2;
    if (d < bestD) { bestD = d; best = p; }
  }
  return best.name;
}

function nameByColour(m) {
  if (!m.editable) return false;
  const name = uniqueName('materials', colorName(m.color), m.id);
  setEdit('materials', m, 'name', name);
  return true;
}

// ---------- import ----------

// Asks before anything the user hasn't downloaded yet is thrown away.
async function confirmDiscard() {
  const n = changeCount();
  if (!n && !state.undownloaded) return true;
  const lost = [];
  if (n) lost.push(`${n} unsaved change${n === 1 ? '' : 's'}`);
  if (state.undownloaded) lost.push('the saved copy you haven\'t downloaded yet');
  return openDialog({ title: 'Discard your work?', body: el('p', {}, `This discards ${lost.join(' and ')}.`), okText: 'Discard and start over', danger: true });
}

function showStartOverHint() {
  $('#start-over-hint').hidden = false;
  $('#brand').classList.add('attention');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function hideStartOverHint() {
  $('#start-over-hint').hidden = true;
  $('#brand').classList.remove('attention');
}

async function startOver() {
  hideStartOverHint();
  if (!state.loaded || state.busy || !(await confirmDiscard())) return;
  call('close').catch(() => {});
  withUrls({ materials: [], components: [] });
  Object.assign(state, { loaded: false, undownloaded: false, data: null, original: null, edits: emptyEdits() });
  $('#materials').replaceChildren();
  $('#components').replaceChildren();
  $('#tree-list').replaceChildren();
  resetTreeState();
  $('#search').value = '';
  $('#editor').hidden = true;
  $('#file-info').hidden = true;
  $('#import').hidden = false;
  $('#brand').removeAttribute('title');
  updateChangeCount();
  window.scrollTo(0, 0);
}

async function importFile(file) {
  if (!file || state.loaded) return;
  if (!/\.skp$/i.test(file.name)) return toast('Please choose a .skp file.', 'error');
  document.body.classList.add('busy');
  toast(`Reading ${file.name}…`);
  try {
    const bytes = await file.arrayBuffer();
    const data = withUrls(await call('open', { data: bytes, name: file.name }, [bytes]));
    const names = (list) => new Map(list.map((x) => [x.id, x.name]));
    const original = { materials: names(data.materials), components: names(data.components) };
    resetTreeState();
    Object.assign(state, { loaded: true, undownloaded: false, data, original, edits: emptyEdits() });
    $('#import').hidden = true;
    $('#editor').hidden = false;
    $('#file-info').hidden = false;
    $('#brand').title = 'Start over with another file';
    $('#file-name').textContent = data.name;
    $('#download-btn').hidden = true;
    render();
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    document.body.classList.remove('busy');
    $('#file-input').value = '';
  }
}

// ---------- rendering ----------

function render() {
  for (const kind of Object.keys(VIEWS)) $(`#count-${kind}`).textContent = VIEWS[kind].list().length;
  renderStats();
  renderFilterButton();
  renderSortButton();
  renderCards('materials');
  renderCards('components');
  updateChangeCount();
}

// Parts of the file, in the order shown. Keys match SkpFile.sizeBreakdown().
const SIZE_PARTS = [
  ['model', 'Model geometry', 'Faces, edges, components and groups'],
  ['textures', 'Material images', 'Texture images used by materials'],
  ['materials', 'Material settings & previews', 'Material settings and their small preview images'],
  ['componentPreviews', 'Component previews', 'Thumbnail images of components'],
  ['other', 'Other', 'Styles, scene previews, metadata and file structure'],
];

function renderStats() {
  const { sizes } = state.data;
  const total = Object.values(sizes).reduce((a, b) => a + b, 0);
  const pct = (n) => (total ? (n / total) * 100 : 0);
  $('#stat-file').textContent = formatBytes(total);
  $('#file-size').textContent = formatBytes(total);
  $('#size-bar').setAttribute('aria-label', SIZE_PARTS.map(([k, label]) => `${label} ${formatBytes(sizes[k])}`).join(', '));
  $('#size-bar').replaceChildren(...SIZE_PARTS.filter(([k]) => sizes[k] > 0).map(([k, label]) =>
    el('span', { class: `seg seg-${k}`, style: `width: ${pct(sizes[k])}%`, title: `${label}: ${formatBytes(sizes[k])}` })));
  $('#size-legend').replaceChildren(...SIZE_PARTS.map(([k, label, hint]) =>
    el('div', { class: 'legend-item', title: hint },
      el('span', { class: `dot seg-${k}` }),
      el('span', { class: 'legend-label' }, label),
      el('span', { class: 'legend-value' }, formatBytes(sizes[k])),
      el('span', { class: 'legend-pct' }, `${Math.round(pct(sizes[k]))}%`))));
}

function nameMatches(kind, item) {
  const q = $('#search').value.trim().toLowerCase();
  return !q || pendingName(kind, item).toLowerCase().includes(q);
}

// ---------- filters ----------

const isEdited = (kind, item) => Boolean(state.edits[kind][item.id]);
const hasAuthors = (kind, item) => pendingAuthors(kind, item).length > 0;
const baseName = (name) => name.replace(/#\d+$/, '').trim().toLowerCase();
const LARGE_TEXTURE = 300 * 1024;

// Each group is a row in the Filter menu with checkbox options. Within a group,
// an item is shown if it matches any checked option; no checks means no filter.
// Groups combine with AND. `test` gets (item, ctx).
const authorsGroup = (kind) => ({
  id: 'authors', label: 'Authors',
  options: [['with', 'With authors', (i) => hasAuthors(kind, i)], ['without', 'Without authors', (i) => !hasAuthors(kind, i)]],
});
const statusGroup = (kind) => ({
  id: 'status', label: 'Status',
  options: [['edited', 'Unsaved changes', (i) => isEdited(kind, i)], ['unchanged', 'Unchanged', (i) => !isEdited(kind, i)]],
});

const initialFilters = (kind) => Object.fromEntries(VIEWS[kind].filters.map((g) => [g.id, new Set(g.initial || [])]));

function filterPasses(kind, item, ctx) {
  return VIEWS[kind].filters.every((g) => {
    const checked = filterState[kind][g.id];
    return !checked.size || g.options.some(([v, , test]) => checked.has(v) && test(item, ctx));
  });
}

const isDefaultFilter = (kind) => VIEWS[kind].filters.every((g) => {
  const checked = filterState[kind][g.id];
  const initial = g.initial || [];
  return checked.size === initial.length && initial.every((v) => checked.has(v));
});

function renderFilterButton() {
  const kind = state.tab;
  const active = VIEWS[kind].filters.filter((g) => filterState[kind][g.id].size).length;
  $('#filter-count').textContent = active || '';
  $('#filter-count').hidden = !active;
  $('#filter-btn').classList.toggle('has-filters', active > 0);
}

function renderFilters() {
  const kind = state.tab;
  renderFilterButton();

  const rows = VIEWS[kind].filters.map((g) => {
    const checked = filterState[kind][g.id];
    const summary = g.options.filter(([v]) => checked.has(v)).map(([, label]) => label).join(', ') || 'Any';
    const boxes = g.options.map(([v, label]) => {
      const box = el('input', { type: 'checkbox', checked: checked.has(v) });
      box.addEventListener('change', () => {
        if (box.checked) checked.add(v);
        else checked.delete(v);
        renderFilters();
        renderList();
      });
      return el('label', { class: 'check-row' }, box, el('span', {}, label));
    });
    return el('div', { class: 'submenu-row', tabindex: 0 },
      el('span', { class: 'submenu-label' }, g.label),
      el('span', { class: `submenu-summary${checked.size ? ' on' : ''}` }, summary),
      icon('chevron-right'),
      el('div', { class: 'submenu' }, ...boxes));
  });
  const reset = el('button', { class: 'menu-item', disabled: isDefaultFilter(kind), onclick: () => {
    filterState[kind] = initialFilters(kind);
    renderFilters();
    renderList();
  } }, icon('undo'), 'Reset filters');
  $('#filter-menu').replaceChildren(...rows, el('hr'), reset);
}

// Opens a submenu to the left when there's no room on the right.
document.addEventListener('mouseover', (e) => {
  const row = e.target.closest?.('.submenu-row');
  if (!row) return;
  const sub = $('.submenu', row);
  row.classList.remove('flip');
  if (row.getBoundingClientRect().right + sub.offsetWidth > window.innerWidth - 8) row.classList.add('flip');
});

const renderList = () => renderCards(state.tab);

// ---------- sorting ----------

// Shared by every view; each view only defines what its `size` means.
const byName = (kind) => (a, b) => pendingName(kind, a).localeCompare(pendingName(kind, b), undefined, { numeric: true, sensitivity: 'base' });
const SORTS = [
  ['file', 'File order', null],
  ['name-asc', 'Name (A–Z)', (kind) => byName(kind)],
  ['name-desc', 'Name (Z–A)', (kind) => (a, b) => byName(kind)(b, a)],
  ['size-desc', 'Size (largest first)', (kind) => (a, b) => VIEWS[kind].size(b) - VIEWS[kind].size(a) || byName(kind)(a, b)],
  ['size-asc', 'Size (smallest first)', (kind) => (a, b) => VIEWS[kind].size(a) - VIEWS[kind].size(b) || byName(kind)(a, b)],
];
const sortState = { materials: 'size-desc', components: 'size-desc' };

function sortItems(kind, items) {
  const compare = SORTS.find(([id]) => id === sortState[kind])[2];
  return compare ? [...items].sort(compare(kind)) : items;
}

function renderSortButton() {
  const id = sortState[state.tab];
  $('#sort-label').textContent = id === 'file' ? '' : `· ${SORTS.find(([s]) => s === id)[1]}`;
}

function renderSorts() {
  const kind = state.tab;
  $('#sort-menu').replaceChildren(...SORTS.map(([id, label]) =>
    el('button', { class: `menu-item${sortState[kind] === id ? ' selected' : ''}`, role: 'menuitemradio', 'aria-checked': String(sortState[kind] === id), onclick: () => {
      sortState[kind] = id;
      closeDropdowns();
      renderSortButton();
      renderList();
    } }, icon('check'), label)));
}

function setResultCount(shown, total, noun) {
  $('#result-count').textContent = shown === total ? `${total} ${noun}` : `${shown} of ${total} ${noun}`;
}

function emptyNote() {
  return el('p', { class: 'empty' }, 'Nothing matches your search or filters.');
}

// ---------- cards ----------

// Placement helpers: whether an item is nested in a component or a group.
const componentById = (id) => state.data.components.find((c) => c.id === id);
const nestedInKind = (c, kind) => c.parents.some((id) => componentById(id)?.kind === kind);

// Materials and components share one card layout. Each view describes only
// what differs: preview, badges, details line, extra edit chips and actions.
const VIEWS = {
  materials: {
    list: () => state.data.materials,
    countNoun: 'materials',
    // Rows of the Filter menu (see filterPasses).
    filters: [
      {
        id: 'type', label: 'Type',
        options: [
          ['image', 'Image', (m) => m.textured && !m.solid],
          ['colour', 'Plain colour', (m) => !m.textured || m.solid],
          ['3d', '3D', (m) => m.is3d],
        ],
      },
      {
        id: 'size', label: 'Texture size',
        options: [['large', `Large (> ${formatBytes(LARGE_TEXTURE)})`, (m) => m.imageBytes > LARGE_TEXTURE], ['small', 'Small', (m) => m.textured && m.imageBytes <= LARGE_TEXTURE]],
      },
      statusGroup('materials'),
    ],
    // Items of the Actions menu; null draws a separator.
    menu: [
      ['palette', 'Name all by colour', actionNameAllByColour],
      ['flat', 'Make all 3D materials 2D', actionAll2D],
      ['shrink', 'Reduce file size…', actionReduceSize],
      ['replace', 'Find & replace in names…', actionFindReplace],
      null,
      ['trash', 'Remove all textures…', actionRemoveAllTextures, 'danger'],
      null,
      ['undo', 'Undo unsaved changes here', actionUndoAll],
    ],
    canRename: (m) => m.editable,
    // Materials have no authors in .skp files; only components and groups do.
    canEditAuthors: null,
    size: (m) => m.imageBytes,
    // 3D materials are drawn as a cube, like in the desktop application, until they're made 2D.
    preview(m, edit) {
      const cube = m.is3d && !edit.to2d;
      if (edit.removeTexture) return { color: m.color, cube };
      return m.preview ? { src: m.preview, cube } : { color: m.color, cube };
    },
    badges(m, edit) {
      const badges = [];
      if (m.is3d && !edit.to2d) badges.push({ text: '3D', cls: 'dark' });
      if (m.colorized) badges.push({ text: 'Colourised', title: 'This material recolours its texture with its own colour, so the model looks different from the image itself. The preview shows the recoloured swatch stored in the file; Download image gives the original image.' });
      if (m.textured && !m.solid) badges.push({ text: formatBytes(m.imageBytes), cls: m.imageBytes > LARGE_TEXTURE ? 'warn' : '' });
      return badges;
    },
    details(m) {
      if (m.textured && m.solid) return 'Solid colour (texture removed)';
      if (!m.textured) return `Plain colour · RGB ${m.color.join(', ')}`;
      return [m.pixels && `${m.pixels[0]}×${m.pixels[1]} px`, m.size && `${round(m.size[0])} × ${round(m.size[1])} in`].filter(Boolean).join(' · ');
    },
    chips(m, edit) {
      const chips = [];
      if (edit.to2d) chips.push({ text: '3D → 2D' });
      if (edit.optimize) chips.push({ text: `Optimize ≤ ${edit.optimize.maxSize} px` });
      if (edit.removeTexture) chips.push({ text: 'Texture removed', cls: 'danger' });
      return chips;
    },
    actions(m, edit, redraw) {
      const hasTexture = m.textured && !m.solid && !edit.removeTexture && m.imageEditable;
      const toggle = (field, value) => () => { setEdit('materials', m, field, value); redraw(); };
      return [
        m.textured && iconButton('download', 'Download image', () => download('materialImage', { id: m.id })),
        m.editable && iconButton('palette', `Name by colour (${colorName(m.color)})`, () => { nameByColour(m); redraw(); }),
        hasTexture && iconButton('shrink', edit.optimize ? 'Cancel texture optimization' : `Optimize texture (max ${DEFAULT_OPTIMIZE.maxSize} px)`,
          toggle('optimize', edit.optimize ? null : DEFAULT_OPTIMIZE), { active: Boolean(edit.optimize) }),
        m.is3d && iconButton('flat', edit.to2d ? 'Keep as 3D' : 'Make 2D', toggle('to2d', !edit.to2d), { active: Boolean(edit.to2d) }),
        m.textured && !m.solid && m.imageEditable && iconButton('trash', edit.removeTexture ? 'Keep texture' : 'Remove texture (keep its average colour)', () => {
          const removing = !edit.removeTexture;
          setEdit('materials', m, 'removeTexture', removing);
          if (removing) setEdit('materials', m, 'optimize', null);
          redraw();
        }, { active: Boolean(edit.removeTexture), danger: true }),
      ];
    },
    reset(m) {
      delete state.edits.materials[m.id];
    },
  },
  components: {
    // Only components and groups are listed: the hidden definition behind a
    // placed picture (and any kind this editor doesn't know) is not one.
    list: () => state.data.components.filter((c) => c.kind === 'component' || c.kind === 'group'),
    countNoun: 'components & groups',
    // Rows of the Filter menu (see filterPasses).
    filters: [
      {
        id: 'type', label: 'Type',
        options: [['component', 'Components', (c) => c.kind === 'component'], ['group', 'Groups', (c) => c.kind === 'group']],
        // Files usually contain many unnamed groups, so only components are shown at first.
        initial: ['component'],
      },
      {
        id: 'preview', label: 'Preview',
        options: [['with', 'With preview', (c) => Boolean(c.thumbnail)], ['without', 'No preview', (c) => !c.thumbnail]],
      },
      {
        id: 'names', label: 'Names',
        options: [['dupes', 'Duplicates (e.g. "Door#1")', (c, ctx) => ctx.counts.get(baseName(pendingName('components', c))) > 1]],
      },
      {
        id: 'placement', label: 'Placement',
        options: [
          ['top', 'Top level', (c) => c.topLevel > 0],
          ['nested-component', 'Nested in a component', (c) => nestedInKind(c, 'component')],
          ['nested-group', 'Nested in a group', (c) => nestedInKind(c, 'group')],
        ],
      },
      authorsGroup('components'),
      statusGroup('components'),
    ],
    // Items of the Actions menu; null draws a separator.
    menu: [
      ['replace', 'Find & replace in names…', actionFindReplace],
      null,
      ['user', 'Set authors for all…', () => actionAuthors('set')],
      ['user-x', 'Clear all authors…', () => actionAuthors('clear'), 'danger'],
      null,
      ['undo', 'Undo unsaved changes here', actionUndoAll],
    ],
    canRename: () => true,
    canEditAuthors: (c) => c.editableAuthors,
    size: (c) => c.bytes,
    preview: (c) => (c.thumbnail ? { src: c.thumbnail } : {}),
    badges: (c) => [
      c.kind === 'group' && { text: 'Group', cls: 'dark' },
      !c.topLevel && c.parents.length && { text: 'Nested', title: 'Nested in another component or group. In the desktop application it appears under its parent in the Outliner, not at the model\'s top level.' },
      { text: formatBytes(c.bytes), title: `Uncompressed size of this ${c.kind}'s own geometry. Nested items only add a small reference; their geometry is counted once, on their own card.` },
    ].filter(Boolean),
    details: (c) => (c.parents.length ? `Nested in ${c.parents.map((id) => pendingName('components', componentById(id))).join(', ')}${c.topLevel ? ' and at the top level' : ''}` : ''),
    chips: () => [],
    actions: () => [],
    reset(c) {
      delete state.edits.components[c.id];
    },
  },
};

const filterState = Object.fromEntries(Object.keys(VIEWS).map((kind) => [kind, initialFilters(kind)]));

function iconButton(name, title, onclick, { active = false, danger = false } = {}) {
  return el('button', { type: 'button', class: `icon-btn${active ? ' active' : ''}${danger ? ' danger' : ''}`, title, 'aria-label': title, onclick }, icon(name));
}

const badge = ({ text, cls = '', title }) => el('span', { class: `badge ${cls}`, title }, text);

function cube({ src, color }) {
  const fill = src ? `background-image: url("${src}")` : `background-color: ${colorCss(color)}`;
  return el('div', { class: 'cube', 'aria-hidden': 'true' },
    ...['front', 'right', 'top'].map((side) => el('div', { class: `face ${side}`, style: fill })));
}

const treeState = { selected: null, expanded: new Set(), showUnplaced: false };

function resetTreeState() {
  treeState.selected = null;
  treeState.expanded.clear();
  treeState.showUnplaced = false;
}

function componentGraph(all) {
  const byId = new Map(all.map((c) => [c.id, c]));
  const children = new Map(all.map((c) => [c.id, []]));
  for (const c of all) {
    for (const p of c.parents) {
      if (children.has(p)) children.get(p).push(c);
    }
  }
  const roots = all.filter((c) => c.topLevel > 0);
  const unplaced = all.filter((c) => c.topLevel === 0 && !c.parents.some((p) => byId.has(p)));
  return { byId, children, roots, unplaced };
}

function subtreeIds(rootId, children) {
  const ids = new Set();
  const walk = (id) => {
    if (ids.has(id)) return;
    ids.add(id);
    for (const child of children.get(id) || []) walk(child.id);
  };
  walk(rootId);
  return ids;
}

function renderTree(all, graph) {
  const q = $('#search').value.trim().toLowerCase();
  const matchMemo = new Map();
  const branchMatches = (item, seen = new Set()) => {
    if (!q) return true;
    if (matchMemo.has(item.id)) return matchMemo.get(item.id);
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    const self = pendingName('components', item).toLowerCase().includes(q);
    const kids = (graph.children.get(item.id) || []).some((k) => branchMatches(k, seen));
    const hit = self || kids;
    matchMemo.set(item.id, hit);
    return hit;
  };

  const expandableKeys = [];
  const collectKeys = (items, prefix = '', ancestors = new Set()) => {
    for (const item of items) {
      if (ancestors.has(item.id)) continue;
      const key = `${prefix}/${item.id}`;
      const kids = (graph.children.get(item.id) || []).filter((k) => !ancestors.has(k.id));
      if (kids.length) {
        expandableKeys.push(key);
        const next = new Set(ancestors);
        next.add(item.id);
        collectKeys(kids, key, next);
      }
    }
  };
  collectKeys(graph.roots);
  collectKeys(graph.unplaced, 'u');

  const toggleBtn = $('#tree-toggle-all');
  toggleBtn.hidden = expandableKeys.length === 0;
  if (!toggleBtn.hidden) {
    const anyOpen = treeState.expanded.size > 0;
    toggleBtn.textContent = anyOpen ? 'Collapse all' : 'Expand all';
    toggleBtn.onclick = () => {
      if (anyOpen) treeState.expanded.clear();
      else {
        for (const k of expandableKeys) treeState.expanded.add(k);
        if (graph.unplaced.some((c) => (graph.children.get(c.id) || []).length)) treeState.showUnplaced = true;
      }
      renderTree(all, graph);
    };
  }

  const buildBranch = (item, prefix, ancestors) => {
    const key = `${prefix}/${item.id}`;
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(item.id);
    const allKids = sortItems('components', (graph.children.get(item.id) || []).filter((k) => !nextAncestors.has(k.id)));
    const kids = q ? allKids.filter((k) => branchMatches(k)) : allKids;
    const hasKids = kids.length > 0;
    const open = hasKids && (Boolean(q) || treeState.expanded.has(key));
    const selected = treeState.selected === item.id;
    const name = pendingName('components', item);

    const toggleExpand = (e) => {
      e.stopPropagation();
      if (treeState.expanded.has(key)) treeState.expanded.delete(key);
      else treeState.expanded.add(key);
      renderTree(all, graph);
    };

    const caret = hasKids
      ? el('button', { type: 'button', class: `tree-caret${open ? ' open' : ''}`, title: open ? 'Collapse' : 'Expand', 'aria-label': open ? 'Collapse' : 'Expand', onclick: toggleExpand }, icon('chevron-right'))
      : el('span', { class: 'tree-caret-spacer', 'aria-hidden': 'true' });

    const kindIcon = icon(item.kind === 'group' ? 'group' : 'flat');
    kindIcon.classList.add('tree-kind');

    const dot = el('span', { class: 'tree-dot', title: 'Unsaved changes' });
    dot.hidden = !isEdited('components', item);

    const row = el('div', {
      class: `tree-row${item.kind === 'group' ? ' group' : ''}${selected ? ' selected' : ''}`,
      role: 'treeitem',
      tabindex: '0',
      'data-id': item.id,
      'aria-selected': String(selected),
      ...(hasKids ? { 'aria-expanded': String(open) } : {}),
      title: `${name} (${item.kind === 'group' ? 'Group' : 'Component'})`,
      onclick: () => {
        treeState.selected = selected ? null : item.id;
        renderCards('components');
      },
      ondblclick: hasKids ? toggleExpand : null,
      onkeydown: (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); row.click(); }
        else if (e.key === 'ArrowRight' && hasKids && !open) { e.preventDefault(); toggleExpand(e); }
        else if (e.key === 'ArrowLeft' && hasKids && open) { e.preventDefault(); toggleExpand(e); }
      },
    }, caret, kindIcon, el('span', { class: 'tree-label' }, name), dot, allKids.length ? el('span', { class: 'tree-count', title: `${allKids.length} nested` }, String(allKids.length)) : null);

    if (!open) return row;
    return el('div', { class: 'tree-node' }, row, el('div', { class: 'tree-children', role: 'group' }, ...kids.map((k) => buildBranch(k, key, nextAncestors))));
  };

  const nodes = [];
  nodes.push(el('div', {
    class: `tree-row${treeState.selected === null ? ' selected' : ''}`,
    role: 'treeitem',
    tabindex: '0',
    'aria-selected': String(treeState.selected === null),
    onclick: () => {
      if (treeState.selected === null) return;
      treeState.selected = null;
      renderCards('components');
    },
    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.currentTarget.click(); } },
  }, el('span', { class: 'tree-caret-spacer', 'aria-hidden': 'true' }), el('span', { class: 'tree-label' }, 'All components & groups'), el('span', { class: 'tree-count' }, String(all.length))));

  const visibleRoots = sortItems('components', q ? graph.roots.filter((r) => branchMatches(r)) : graph.roots);
  for (const r of visibleRoots) nodes.push(buildBranch(r, '', new Set()));

  const visibleUnplaced = sortItems('components', q ? graph.unplaced.filter((u) => branchMatches(u)) : graph.unplaced);
  if (visibleUnplaced.length) {
    const showU = Boolean(q) || treeState.showUnplaced;
    const secCaret = icon('chevron-right');
    const secBtn = el('button', {
      type: 'button',
      class: 'tree-section',
      'aria-expanded': String(showU),
      onclick: () => { treeState.showUnplaced = !treeState.showUnplaced; renderTree(all, graph); },
    }, el('span', { class: `tree-caret${showU ? ' open' : ''}` }, secCaret), el('span', { class: 'tree-label' }, 'Not placed in model'), el('span', { class: 'tree-count' }, String(visibleUnplaced.length)));
    nodes.push(secBtn);
    if (showU) {
      for (const u of visibleUnplaced) nodes.push(buildBranch(u, 'u', new Set()));
    }
  }

  if (q && !visibleRoots.length && !visibleUnplaced.length) {
    nodes.push(el('div', { class: 'tree-empty' }, 'No matches in hierarchy.'));
  }

  $('#tree-list').replaceChildren(...nodes);
}

function syncTreeItem(item) {
  const name = pendingName('components', item);
  const edited = isEdited('components', item);
  for (const row of $$(`#tree-list .tree-row[data-id="${CSS.escape(item.id)}"]`)) {
    $('.tree-label', row).textContent = name;
    row.title = `${name} (${item.kind === 'group' ? 'Group' : 'Component'})`;
    $('.tree-dot', row).hidden = !edited;
  }
}

function renderCards(kind) {
  const view = VIEWS[kind];
  const all = view.list();
  const ctx = kind === 'components' ? { counts: nameCounts(all) } : {};
  let scope = null;
  if (kind === 'components') {
    const graph = componentGraph(all);
    if (treeState.selected && !graph.byId.has(treeState.selected)) treeState.selected = null;
    renderTree(all, graph);
    if (treeState.selected) scope = subtreeIds(treeState.selected, graph.children);
  }
  let list = sortItems(kind, all.filter((item) => {
    if (scope && !scope.has(item.id)) return false;
    if (!nameMatches(kind, item)) return false;
    // When the user selects a specific item in the tree (e.g. a group), show it even if the Type filter excludes its kind.
    if (kind === 'components' && item.id === treeState.selected) return true;
    return filterPasses(kind, item, ctx);
  }));
  if (kind === 'components' && treeState.selected) {
    const idx = list.findIndex((i) => i.id === treeState.selected);
    if (idx > 0) {
      const [picked] = list.splice(idx, 1);
      list.unshift(picked);
    }
  }
  $(`#${kind}`).replaceChildren(...(list.length ? list.map((item) => card(kind, item)) : [emptyNote()]));
  if (state.tab === kind) setResultCount(list.length, all.length, view.countNoun);
}

function nameCounts(items) {
  const counts = new Map();
  for (const c of items) {
    const key = baseName(pendingName('components', c));
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}

function card(kind, item) {
  const view = VIEWS[kind];
  const node = $('#card-tpl').content.firstElementChild.cloneNode(true);
  const edit = state.edits[kind][item.id] || {};
  const redraw = () => node.replaceWith(card(kind, item));

  const preview = view.preview(item, edit);
  const box = $('.preview', node);
  if (preview.cube) {
    $('img', box).replaceWith(cube(preview));
    box.classList.add('preview-3d');
  } else if (preview.src) $('img', box).src = preview.src;
  else {
    $('img', box).remove();
    if (preview.color) box.style.background = colorCss(preview.color);
    else box.classList.add('empty');
  }
  $('.badges', node).replaceChildren(...view.badges(item, edit).map(badge));
  $('.details', node).textContent = [view.details(item), !view.canRename(item) && 'Read-only'].filter(Boolean).join(' · ');

  const name = $('.name', node);
  name.value = pendingName(kind, item);
  name.disabled = !view.canRename(item);
  name.addEventListener('input', () => { setEdit(kind, item, 'name', name.value.trim()); refresh(); });

  // Shows the name the item had when the file was imported, once it differs (saved or not).
  const was = $('.was', node);
  const original = state.original[kind].get(item.id);
  $('.restore', was).addEventListener('click', () => {
    name.value = original;
    setEdit(kind, item, 'name', original);
    refresh();
  });

  const authors = $('.authors', node);
  if (view.canEditAuthors) {
    authors.value = authorsText(pendingAuthors(kind, item));
    authors.disabled = !view.canEditAuthors(item);
    authors.addEventListener('input', () => { setEdit(kind, item, 'authors', parseAuthors(authors.value)); refresh(); });
  } else {
    authors.closest('.field').remove();
  }

  const reset = iconButton('undo', 'Undo changes', () => { view.reset(item); updateChangeCount(); redraw(); });
  reset.classList.add('reset');
  $('.actions', node).replaceChildren(...view.actions(item, edit, redraw).filter(Boolean), reset);

  // Updates the change chips without rebuilding inputs, so typing keeps focus.
  function refresh() {
    const e = state.edits[kind][item.id] || {};
    const chips = [
      e.name !== undefined && { text: 'Renamed' },
      e.authors !== undefined && { text: 'Authors' },
      ...view.chips(item, e),
    ].filter(Boolean);
    $('.chips', node).replaceChildren(...chips.map(({ text, cls }) => el('span', { class: `chip${cls ? ` ${cls}` : ''}` }, text)));
    const edited = chips.length > 0;
    node.classList.toggle('edited', edited);
    reset.hidden = !edited;

    const renamed = original !== undefined && pendingName(kind, item) !== original;
    was.hidden = !renamed;
    $('.was-name', was).textContent = original ?? '';
    if (kind === 'components') syncTreeItem(item);
  }
  refresh();
  return node;
}

// ---------- bulk actions ----------

async function actionAuthors(mode) {
  const setting = mode === 'set';
  const kind = state.tab;
  const input = el('input', { class: 'input', placeholder: 'e.g. Pedro, Ana', required: setting });
  const body = setting
    ? [el('label', { class: 'field' }, 'Authors (comma-separated)', input), el('p', { class: 'hint' }, `Replaces the authors on every ${kind.slice(0, -1)}.`)]
    : [el('p', {}, `Removes the authors from every ${kind.slice(0, -1)}. You can still undo before saving.`)];
  const ok = await openDialog({
    title: setting ? `Set authors for all ${kind}` : `Clear all ${kind.slice(0, -1)} authors`,
    body, okText: setting ? 'Set authors' : 'Clear authors', danger: !setting,
    onOpen: () => setting && input.focus(),
  });
  if (!ok) return;
  const value = setting ? parseAuthors(input.value) : [];
  const targets = VIEWS[kind].list().filter((item) => VIEWS[kind].canEditAuthors(item) && !sameList(pendingAuthors(kind, item), value));
  if (!targets.length) return toast('Nothing to change.');
  targets.forEach((item) => setEdit(kind, item, 'authors', value));
  render();
  toast(`${setting ? 'Set' : 'Cleared'} authors on ${targets.length} ${targets.length === 1 ? kind.slice(0, -1) : kind}. Save to apply.`, 'success');
}

async function actionFindReplace() {
  const kind = state.tab;
  const find = el('input', { class: 'input', required: true, placeholder: 'Text to find' });
  const repl = el('input', { class: 'input', placeholder: 'Replace with (leave empty to remove)' });
  const caseBox = el('input', { type: 'checkbox' });
  const preview = el('p', { class: 'hint' }, 'Type something to find.');
  const compute = () => {
    const q = find.value;
    if (!q) return [];
    const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), caseBox.checked ? 'g' : 'gi');
    return VIEWS[kind].list()
      .filter((item) => VIEWS[kind].canRename(item))
      .map((item) => {
        const before = pendingName(kind, item);
        return [item, before, before.replace(re, repl.value).replace(/\s+/g, ' ').trim()];
      })
      .filter(([, before, after]) => after !== before);
  };
  const update = (ok) => {
    const changes = compute();
    ok.disabled = !changes.length || changes.some(([, , after]) => !after);
    preview.textContent = !find.value ? 'Type something to find.'
      : changes.length ? `${changes.length} name${changes.length === 1 ? '' : 's'} will change, e.g. "${changes[0][1]}" → "${changes[0][2] || '(empty)'}".`
        : 'No names match.';
  };
  const body = [
    el('label', { class: 'field' }, 'Find', find),
    el('label', { class: 'field' }, 'Replace with', repl),
    el('label', { class: 'toggle' }, caseBox, el('span', {}, 'Match case')),
    preview,
  ];
  const ok = await openDialog({
    title: `Find & replace in ${kind} names`, body, okText: 'Replace',
    onOpen: (btn) => { btn.disabled = true; [find, repl, caseBox].forEach((i) => i.addEventListener('input', () => update(btn))); find.focus(); },
  });
  if (!ok) return;
  const changes = compute();
  changes.forEach(([item, , after]) => setEdit(kind, item, 'name', after));
  render();
  toast(`Renamed ${changes.length} ${kind}. Duplicate names are checked when you save.`, 'success');
}

function actionNameAllByColour() {
  const list = state.data.materials.filter((m) => m.editable);
  // Clear pending names first so colour names don't collide with stale ones.
  list.forEach((m) => setEdit('materials', m, 'name', m.name));
  let n = 0;
  for (const m of list) if (nameByColour(m)) n++;
  render();
  toast(`Named ${n} materials by colour. Review them, then save.`, 'success');
}

function actionAll2D() {
  const list = state.data.materials.filter((m) => m.is3d);
  if (!list.length) return toast('There are no 3D materials.');
  list.forEach((m) => setEdit('materials', m, 'to2d', true));
  render();
  toast(`${list.length} material${list.length === 1 ? '' : 's'} will become 2D.`, 'success');
}

async function actionReduceSize() {
  const all = state.data.materials.filter((m) => m.textured && !m.solid && !state.edits.materials[m.id]?.removeTexture);
  const skipped = all.filter((m) => !m.imageEditable || m.rotated);
  const textured = all.filter((m) => !skipped.includes(m));
  const isPng = (m) => /\.png$/i.test(m.imageName);
  const sizeSel = el('select', { class: 'input' },
    ...[[512, '512 px (smallest)'], [1024, '1024 px (recommended)'], [2048, '2048 px (high detail)'], [8192, "Don't resize, only recompress"]]
      .map(([v, l]) => el('option', { value: v, selected: v === DEFAULT_OPTIMIZE.maxSize }, l)));
  const quality = el('input', { type: 'range', min: 60, max: 95, value: DEFAULT_OPTIMIZE.quality, class: 'range' });
  const qLabel = el('span', { class: 'muted' }, String(DEFAULT_OPTIMIZE.quality));
  const compress = el('input', { type: 'checkbox', checked: true });
  const plan = el('ul', { class: 'plan' });
  const textureList = el('ul', { class: 'plan-textures' });
  const listToggle = el('summary', {});
  const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  // Same rule as SkpFile.optimizeMaterialImage: fit inside max × max, keeping the aspect ratio, never enlarging.
  const resized = (m, max) => {
    const scale = m.pixels ? Math.min(1, max / Math.max(...m.pixels)) : 1;
    return scale < 1 ? m.pixels.map((p) => Math.max(1, Math.round(p * scale))) : null;
  };
  const update = () => {
    const max = Number(sizeSel.value);
    const big = textured.filter((m) => resized(m, max));
    const pngs = textured.filter(isPng);
    const jpgs = textured.length - pngs.length;
    qLabel.textContent = quality.value;
    plan.replaceChildren(...[
      big.length && `Scale down ${count(big.length, 'texture')} to at most ${max} px on the longest side. They keep their size in the model, so they still fit surfaces exactly, with less detail up close.`,
      jpgs && `Re-encode ${count(jpgs, 'JPG texture')} at quality ${quality.value}. This is lossy: lower quality saves more space but can look blurry or blocky up close.`,
      pngs.length && `Re-encode ${count(pngs.length, 'PNG texture')} losslessly (the quality setting doesn't apply to PNG).`,
      textured.length && 'Keep any texture whose new version isn\'t smaller exactly as it is.',
      skipped.length && `Leave ${count(skipped.length, 'texture')} untouched: ${skipped.map((m) => m.imageName).join(', ')} (not a JPG or PNG, or stored with a rotation tag).`,
      compress.checked && 'Re-pack every part of the file with the strongest standard compression. This is lossless: the content stays exactly the same.',
      !textured.length && !compress.checked && 'Nothing to do.',
    ].filter(Boolean).map((text) => el('li', {}, text)));
    listToggle.textContent = `Show the ${count(textured.length, 'texture')}`;
    textureList.replaceChildren(...[...textured].sort((a, b) => b.imageBytes - a.imageBytes).map((m) => {
      const to = resized(m, max);
      const px = m.pixels ? `${m.pixels.join('×')} px${to ? ` → ${to.join('×')} px` : ''}` : '';
      return el('li', {}, el('span', { class: 'plan-name', title: m.name }, m.name),
        el('span', { class: 'muted' }, [isPng(m) ? 'PNG' : 'JPG', px, formatBytes(m.imageBytes)].filter(Boolean).join(' · ')));
    }));
  };
  [sizeSel, quality, compress].forEach((i) => i.addEventListener('input', update));
  update();
  const body = [
    el('label', { class: 'field' }, 'Maximum texture size', sizeSel),
    el('label', { class: 'field' }, el('span', {}, 'JPG quality ', qLabel), quality),
    el('label', { class: 'toggle' }, compress, el('span', {}, 'Maximum compression for the whole file (lossless)')),
    el('p', { class: 'plan-title' }, 'What will happen'),
    plan,
    textured.length && el('details', { class: 'plan-details' }, listToggle, textureList),
    el('p', { class: 'hint' }, 'Not changed: geometry, components, tags, material names, colours and settings, texture file names and formats, and material previews. Before you can download it, the saved file is checked against the original and rejected if anything else changed.'),
  ].filter(Boolean);
  const ok = await openDialog({ title: 'Reduce file size', body, okText: 'Apply' });
  if (!ok) return;
  const opt = { maxSize: Number(sizeSel.value), quality: Number(quality.value) };
  textured.forEach((m) => setEdit('materials', m, 'optimize', opt));
  state.edits.compress = compress.checked;
  render();
  toast('Size reduction is ready. Save to apply it; you\'ll see the new file size.', 'success');
}

async function actionRemoveAllTextures() {
  const list = state.data.materials.filter((m) => m.textured && !m.solid && m.imageEditable);
  if (!list.length) return toast('There are no textures to remove.');
  const total = list.reduce((s, m) => s + m.imageBytes, 0);
  const ok = await openDialog({
    title: 'Remove all textures?',
    body: [
      el('p', {}, `Every image material (${list.length}) becomes a solid colour matching its texture's average. This frees about ${formatBytes(total)}.`),
      el('p', { class: 'hint' }, 'You can undo before saving. After saving, download your original file again to get the textures back.'),
    ],
    okText: 'Remove textures', danger: true,
  });
  if (!ok) return;
  list.forEach((m) => {
    setEdit('materials', m, 'optimize', null);
    setEdit('materials', m, 'removeTexture', true);
  });
  render();
  toast(`${list.length} textures will be removed when you save.`, 'success');
}

async function actionUndoAll() {
  const kind = state.tab;
  const n = tabChangeCount(kind);
  if (!n) return toast(`There are no unsaved ${kind} changes.`);
  const ok = await openDialog({ title: `Undo unsaved ${kind} changes?`, body: el('p', {}, `This discards ${n} unsaved ${kind.slice(0, -1)} change${n === 1 ? '' : 's'}.`), okText: 'Undo', danger: true });
  if (!ok) return;
  if (kind === 'components') state.edits.components = {};
  else {
    state.edits.materials = {};
    state.edits.compress = false;
  }
  render();
}

// Shared by the Filter and Actions buttons: opening one closes the other.
const DROPDOWNS = {
  actions: { btn: '#actions-btn', menu: '#actions-menu', render: renderActions },
  filter: { btn: '#filter-btn', menu: '#filter-menu', render: renderFilters },
  sort: { btn: '#sort-btn', menu: '#sort-menu', render: renderSorts },
};

function toggleDropdown(name, open) {
  for (const [key, d] of Object.entries(DROPDOWNS)) {
    const show = key === name && (open ?? $(d.menu).hidden);
    if (show) d.render();
    $(d.menu).hidden = !show;
    $(d.btn).setAttribute('aria-expanded', String(show));
  }
}

const closeDropdowns = () => toggleDropdown(null);

function renderActions() {
  $('#actions-menu').replaceChildren(...VIEWS[state.tab].menu.map((item) => {
    if (!item) return el('hr');
    const [ic, label, fn, cls] = item;
    return el('button', { class: `menu-item ${cls || ''}`, role: 'menuitem', onclick: () => { closeDropdowns(); fn(); } }, icon(ic), label);
  }));
}

// ---------- save ----------

function validate() {
  for (const kind of ['materials', 'components']) {
    const seen = new Set();
    for (const item of state.data[kind]) {
      const name = pendingName(kind, item);
      if (!name) return `A ${kind.slice(0, -1)} name is empty.`;
      if (seen.has(name.toLowerCase())) return `Two ${kind} would be named "${name}". Names must be unique.`;
      seen.add(name.toLowerCase());
    }
  }
  return null;
}

async function save() {
  if (state.busy || !changeCount()) return;
  const problem = validate();
  if (problem) return toast(problem, 'error');
  state.busy = true;
  document.body.classList.add('busy');
  $('#save-btn span').textContent = 'Saving & verifying…';
  updateChangeCount();
  try {
    const data = withUrls(await call('save', { edits: state.edits }));
    Object.assign(state, { data, edits: emptyEdits(), undownloaded: true });
    $('#download-btn').hidden = false;
    const diff = data.size - data.previousSize;
    const pct = data.previousSize ? Math.round((Math.abs(diff) / data.previousSize) * 100) : 0;
    const sizeNote = diff < 0 ? ` · ${formatBytes(data.previousSize)} → ${formatBytes(data.size)} (−${pct}%)` : '';
    toast(`Saved and verified${sizeNote}. Download the edited copy when you're done.`, 'success', 7000);
    render();
  } catch (err) {
    // The worker keeps the last good version; unsaved edits stay so nothing is lost.
    toast(err.message, 'error');
  } finally {
    state.busy = false;
    document.body.classList.remove('busy');
    $('#save-btn span').textContent = 'Save changes';
    updateChangeCount();
  }
}

// ---------- theme ----------

// Follows the system setting until the user picks a theme with the toggle.
const systemDark = matchMedia('(prefers-color-scheme: dark)');
let themePref = (() => { try { return localStorage.getItem('theme'); } catch { return null; } })();
if (themePref !== 'light' && themePref !== 'dark') themePref = null;

function currentTheme() {
  return themePref || (systemDark.matches ? 'dark' : 'light');
}

function applyTheme() {
  const theme = currentTheme();
  document.documentElement.dataset.theme = theme;
  const next = theme === 'dark' ? 'light' : 'dark';
  const btn = $('#theme-btn');
  btn.querySelector('use').setAttribute('href', `#i-theme-${next}`);
  btn.title = `Switch to ${next} mode`;
  btn.setAttribute('aria-label', btn.title);
}

function toggleTheme() {
  themePref = currentTheme() === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem('theme', themePref); } catch { /* storage blocked: the choice lasts until the page is closed */ }
  applyTheme();
}

// ---------- wiring ----------

function switchTab(tab) {
  state.tab = tab;
  $$('[role=tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  $('#materials').hidden = tab !== 'materials';
  $('#components-view').hidden = tab !== 'components';
  closeDropdowns();
  renderFilterButton();
  renderSortButton();
  renderList();
}

const drop = $('#drop-zone');
$('#file-input').addEventListener('change', (e) => importFile(e.target.files[0]));
// Files can be dropped anywhere on the start page. While editing, drops are
// still caught so the browser doesn't open the file and leave the editor.
const hasFiles = (e) => Array.from(e.dataTransfer ? e.dataTransfer.types : []).includes('Files');
window.addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  if (state.loaded) e.dataTransfer.dropEffect = 'none';
  else drop.classList.add('over');
});
window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) drop.classList.remove('over'); });
window.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  drop.classList.remove('over');
  if (!state.loaded) importFile(e.dataTransfer.files[0]);
});
$$('[role=tab]').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));
$('#search').addEventListener('input', renderList);
$('#save-btn').addEventListener('click', save);
$('#reduce-btn').addEventListener('click', actionReduceSize);
for (const name of Object.keys(DROPDOWNS)) {
  $(DROPDOWNS[name].btn).addEventListener('click', (e) => { e.stopPropagation(); toggleDropdown(name); });
}
document.addEventListener('click', (e) => { if (!e.target.closest('.menu')) closeDropdowns(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeDropdowns();
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && state.loaded) { e.preventDefault(); save(); }
});
$('#download-btn').addEventListener('click', () => download('download'));
$('#brand').addEventListener('click', startOver);
$('#start-over-hint .callout-close').addEventListener('click', hideStartOverHint);
const TREE_DEFAULT_WIDTH = 220;
const TREE_MIN_WIDTH = 180;
const TREE_MAX_WIDTH = 420;

function initTreeResizer() {
  const panel = $('#component-tree');
  const handle = $('#tree-resizer');
  const view = $('#components-view');
  const maxWidth = () => Math.max(TREE_MIN_WIDTH, Math.min(TREE_MAX_WIDTH, Math.floor((view.clientWidth || 1000) * 0.45)));
  const applyWidth = (px) => {
    const clamped = Math.round(Math.min(maxWidth(), Math.max(TREE_MIN_WIDTH, px)));
    panel.style.setProperty('--tree-w', `${clamped}px`);
    return clamped;
  };
  try {
    const saved = Number(localStorage.getItem('treeWidth'));
    if (saved >= TREE_MIN_WIDTH && saved <= TREE_MAX_WIDTH) panel.style.setProperty('--tree-w', `${saved}px`);
  } catch { /* ignore storage errors */ }

  let startX = 0;
  let startW = TREE_DEFAULT_WIDTH;
  const stop = (e) => {
    if (!document.body.classList.contains('resizing-tree')) return;
    document.body.classList.remove('resizing-tree');
    handle.releasePointerCapture?.(e.pointerId);
    const finalW = applyWidth(startW + (e.clientX - startX));
    try { localStorage.setItem('treeWidth', String(finalW)); } catch { /* ignore */ }
  };
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    startX = e.clientX;
    startW = panel.getBoundingClientRect().width;
    document.body.classList.add('resizing-tree');
    handle.setPointerCapture?.(e.pointerId);
  });
  handle.addEventListener('pointermove', (e) => {
    if (!document.body.classList.contains('resizing-tree')) return;
    applyWidth(startW + (e.clientX - startX));
  });
  handle.addEventListener('pointerup', stop);
  handle.addEventListener('pointercancel', stop);
  handle.addEventListener('dblclick', () => {
    panel.style.setProperty('--tree-w', `${TREE_DEFAULT_WIDTH}px`);
    try { localStorage.removeItem('treeWidth'); } catch { /* ignore */ }
  });
}

$('#theme-btn').addEventListener('click', toggleTheme);
systemDark.addEventListener('change', applyTheme);
applyTheme();
initTreeResizer();
window.addEventListener('beforeunload', (e) => { if (changeCount() || state.undownloaded) e.preventDefault(); });

console.info('%cSKP Editor%c is open source. Curious how it works, or want to help? https://github.com/Pexers/skp-editor',
  'background:#d0402f;color:#fff;font-weight:800;padding:2px 6px;border-radius:4px', '');
