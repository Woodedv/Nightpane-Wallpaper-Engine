import { EFFECTS, PRESETS, defaults } from '../effects/settings.js';

const $ = (s) => document.querySelector(s), $$ = (s) => [...document.querySelectorAll(s)];
const host = window.chrome?.webview;
const send = (m) => host?.postMessage(m);
const make = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

let state = null, view = 'wall', filter = 'all', chosen = null, target = 'all';
const tiles = new Map();
const find = (id) => state?.wallpapers.find((w) => w.id === id);
const KIND = { video: 'Video', image: 'Picture', web: 'Live page', scene: 'Scene', effects: 'Picture with effects' };
const about = (w) => `${KIND[w.kind] || w.kind}${w.source === 'steam' ? ' from Steam' : w.source === 'builtin' ? ' made for Nightpane' : ''}`;

// ---------- stage ----------
let frame = null, shown = '', turn = 0;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const valuesOf = (w) => { const o = {}; for (const k in w.properties || {}) if (w.properties[k] && 'value' in w.properties[k]) o[k] = w.properties[k].value; return Object.assign(o, w.values); };
const tell = (values) => frame?.contentWindow?.postMessage({ values }, '*');

function frameFor(url, kind) {
  const f = make('iframe', { title: 'Preview' });
  // Scenes may contain scripts from other people, so they get no access to this window.
  f.setAttribute('sandbox', kind === 'effects' || kind === 'web' ? 'allow-scripts allow-same-origin' : 'allow-scripts');
  if (kind === 'scene') f.dataset.waits = '1';
  f.src = url;
  return f;
}

async function put(key, build, curtain = true) {
  if (key === shown) return;
  shown = key;
  const mine = ++turn, stage = $('#stage');
  if (curtain) { stage.classList.add('closed'); await wait(matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 300); }
  if (mine !== turn) return;
  frame = null;
  const el = build();
  const ready = new Promise((r) => {
    if (!el) { r(); return; }
    el.addEventListener('load', () => { if (!el.dataset.waits) r(); }, { once: true });
    const on = (e) => { if (e.source === el.contentWindow && e.data?.sceneState) { removeEventListener('message', on); r(); } };
    if (el.dataset.waits) addEventListener('message', on);
  });
  if (el?.tagName === 'IFRAME') frame = el;
  $('#live').replaceChildren(...(el ? [el] : []));
  if (el) { await Promise.race([ready, wait(7000)]); await wait(120); }
  if (mine === turn) stage.classList.remove('closed');
}

function showOnStage(w) {
  if (!w) return put('', () => null);
  if (w.problem) return put(w.id, () => (w.thumb ? make('img', { src: w.thumb, alt: '' }) : null));
  // A very large scene would load a second full copy onto the graphics card, so show its still picture.
  if (w.heavy && w.thumb) return put(`${w.id}|still`, () => make('img', { src: w.thumb, alt: '', title: 'Still preview: this wallpaper is large, so it only plays on the desktop' }));
  const extra = w.kind === 'scene' || w.kind === 'effects' ? `&values=${encodeURIComponent(JSON.stringify(valuesOf(w)))}` : '';
  return put(`${w.id}|${w.url}`, () => frameFor(`${w.url}${w.url.includes('?') ? '&' : '?'}preview=1${extra}`, w.kind));
}

// ---------- wallpapers ----------
const onDesktop = (id) => { const ids = state.displays.filter((d) => target === 'all' || d.id === target).map((d) => d.wallpaper); return ids.length > 0 && ids.every((x) => x === id); };
const FILTERS = [['all', 'All', () => true], ['steam', 'Steam', (w) => w.source === 'steam'], ['scene', 'Scenes', (w) => w.kind === 'scene'], ['video', 'Videos', (w) => w.kind === 'video'],
  ['mine', 'Yours', (w) => w.source === 'mine'], ['builtin', 'Built in', (w) => w.source === 'builtin'], ['playlist', 'Playlist', (w) => w.inPlaylist]];

function tile(w) {
  const pic = make('span', { className: 'pic' });
  if (w.thumb) pic.append(make('img', { loading: 'lazy', decoding: 'async', draggable: false, alt: '', src: w.thumb }));
  else if (w.kind === 'video') pic.append(make('video', { muted: true, preload: 'metadata', src: `${new URL(w.url).searchParams.get('src')}#t=1` }));
  else pic.textContent = [...w.name][0] || '';
  const b = make('button', { className: 'tile', title: w.name }, pic, make('span', { className: 'name', textContent: w.name }), make('small'));
  b.onclick = () => { chosen = w.id; closeProps(); render(); };
  b.ondblclick = apply;
  b.dataset.key = `${w.url}|${w.thumb}|${w.name}`;
  return b;
}

function apply() { const w = find(chosen); if (w && !w.problem) send({ cmd: 'apply', id: w.id, display: target }); }

function renderWall() {
  $('#filters').replaceChildren(...FILTERS.map(([id, label, test]) => [id, label, state.wallpapers.filter(test).length]).filter(([id, , n]) => n || id === 'all').map(([id, label, n]) => {
    const b = make('button', { onclick: () => { filter = id; render(); } }, label, make('span', { textContent: n }));
    b.setAttribute('aria-pressed', filter === id);
    return b;
  }));
  const q = $('#search').value.trim().toLowerCase(), test = (FILTERS.find((f) => f[0] === filter) || FILTERS[0])[2];
  for (const [id, t] of tiles) if (!find(id)) { t.remove(); tiles.delete(id); }
  let visible = 0, prev = null;
  for (const x of state.wallpapers) {
    let t = tiles.get(x.id);
    if (!t || t.dataset.key !== `${x.url}|${x.thumb}|${x.name}`) { t?.remove(); t = tile(x); tiles.set(x.id, t); }
    const show = test(x) && (!q || x.name.toLowerCase().includes(q)), live = onDesktop(x.id);
    t.hidden = !show; visible += show;
    t.classList.toggle('live', live); t.classList.toggle('cannot', !!x.problem);
    t.setAttribute('aria-pressed', x.id === chosen);
    t.querySelector('small').textContent = live ? 'On your desktop' : x.problem ? "Can't play yet" : KIND[x.kind] || x.kind;
    if (prev ? prev.nextSibling !== t : $('#grid').firstChild !== t) { if (prev) prev.after(t); else $('#grid').prepend(t); }
    prev = t;
  }
  $('#none').hidden = visible > 0;
  $('#none').textContent = q ? `Nothing here is called "${$('#search').value.trim()}".` : 'Nothing here yet.';
}

function renderCaption(w) {
  $('#caption').hidden = !w;
  if (!w) return;
  const live = onDesktop(w.id);
  $('#title').textContent = w.name;
  $('#about').textContent = w.problem || about(w);
  $('#apply').textContent = live ? 'On your desktop' : 'Set as wallpaper';
  $('#apply').disabled = live || !!w.problem;
  $('#customize').hidden = !!w.problem || !hasProps(w);
  $('#animate').hidden = w.kind !== 'image';
  $('#star').hidden = !!w.problem;
  $('#star').textContent = w.inPlaylist ? 'In playlist' : 'Add to playlist';
  $('#star').setAttribute('aria-pressed', !!w.inPlaylist);
  $('#remove').hidden = w.source !== 'mine';
  $('#steamPage').hidden = w.source !== 'steam';
}

function renderSettings(s) {
  const d = $('#display');
  d.hidden = state.displays.length < 2;
  d.replaceChildren(...[{ id: 'all', name: 'All displays' }, ...state.displays].map((x) => make('option', { value: x.id, textContent: x.name })));
  d.value = target;
  $$('input[data-key]').forEach((i) => { i.checked = !!s[i.dataset.key]; });
  if (document.activeElement !== $('#volume')) $('#volume').value = s.volume;
  $$('[data-choice] button').forEach((b) => b.setAttribute('aria-pressed', String(s[b.parentElement.dataset.choice]) === b.dataset.value));
  $('#playlistMinutes').value = String(s.playlistMinutes);
  for (const [id, on, yes, no] of [['#pause', s.paused, 'Paused', 'Pause'], ['#mute', s.muted, 'Muted', 'Mute']]) { $(id).textContent = on ? yes : no; $(id).setAttribute('aria-pressed', on); }
}

function render() {
  if (!state) return;
  if (!find(chosen)) chosen = state.displays.find((d) => find(d.wallpaper))?.wallpaper ?? state.wallpapers[0]?.id ?? null;
  renderWall();
  renderSettings(state.settings);
  if (view === 'wall') { const w = find(chosen); renderCaption(w); showOnStage(w); }
}

function go(v) {
  view = v; closeProps(); stopPainting();
  document.body.className = v;
  for (const x of ['wall', 'studio', 'settings']) $(`#${x}`).hidden = x !== v;
  $$('[data-view]').forEach((b) => { if (b.dataset.view === v) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  $('#caption').hidden = v !== 'wall';
  $('#drop').hidden = v !== 'studio' || !!draft;
  if (v === 'settings') { turn++; shown = ''; frame = null; $('#live').replaceChildren(); $('#stage').classList.remove('closed'); } else if (v === 'studio') stageDraft(); else render();
}

// ---------- customize ----------
let propsId = null;
// Names written by wallpaper authors can contain markup; read them in a document that never runs.
const plain = (t, fallback) => { const s = t ? new DOMParser().parseFromString(String(t), 'text/html').body.textContent.trim() : ''; return !s || s.startsWith('ui_') ? fallback : s; };
const readable = (k) => (k === 'schemecolor' ? 'Theme colour' : k.replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase()));
const EDITABLE = new Set(['slider', 'bool', 'color', 'combo', 'textinput']);
const hasProps = (w) => Object.values(w.properties || {}).some((p) => p && EDITABLE.has(p.type));
const hex2 = (n) => Math.round(Math.max(0, Math.min(1, +n || 0)) * 255).toString(16).padStart(2, '0');
const toHex = (v) => (String(v).startsWith('#') ? String(v) : `#${String(v || '1 1 1').trim().split(/\s+/).slice(0, 3).map(hex2).join('')}`);
const fromHex = (h) => [1, 3, 5].map((i) => +(parseInt(h.slice(i, i + 2), 16) / 255).toFixed(4)).join(' ');

function control(key, p, value, set) {
  const label = plain(p.text, readable(key));
  if (p.type === 'bool') { const i = make('input', { type: 'checkbox', checked: !!value }); i.onchange = () => set(i.checked); return make('label', { className: 'check' }, i, ` ${label}`); }
  const head = make('span', { className: 't' }, make('span', { textContent: label })), box = make('label', { className: 'prop' }, head);
  let i;
  if (p.type === 'slider') {
    const out = make('output', { textContent: value });
    i = make('input', { type: 'range', min: p.min ?? 0, max: p.max ?? 100, step: p.step ?? (p.fraction ? 10 ** -(p.precision ?? 2) : 1) });
    i.value = value;
    i.oninput = () => { out.textContent = i.value; set(+i.value); };
    head.append(out);
  } else if (p.type === 'color') {
    i = make('input', { type: 'color', value: toHex(value) });
    i.oninput = () => set(String(p.value).startsWith('#') ? i.value : fromHex(i.value));
  } else if (p.type === 'combo') {
    i = make('select', {}, ...(p.options || []).map((o) => make('option', { value: String(o.value), textContent: plain(o.label, String(o.value)) })));
    i.value = String(value);
    i.onchange = () => set((p.options || []).find((o) => String(o.value) === i.value)?.value ?? i.value);
  } else if (p.type === 'textinput') {
    i = make('input', { type: 'text', value: value ?? '' });
    i.onchange = () => set(i.value);
  } else return null;
  box.append(i);
  return box;
}

function openProps() {
  const w = find(chosen);
  if (!w) return;
  propsId = w.id; $('#propsTitle').textContent = w.name; $('#props').hidden = false;
  const now = valuesOf(w);
  const rows = Object.entries(w.properties || {}).filter(([, p]) => p && p.type).sort((a, b) => (a[1].order ?? 0) - (b[1].order ?? 0)).map(([k, p]) => {
    if (p.type === 'text' || p.type === 'group') { const t = plain(p.text, ''); return t ? make('p', { className: 'note', textContent: t }) : null; }
    return control(k, p, now[k], (v) => {
      const cur = find(w.id);
      if (cur) cur.values = { ...cur.values, [k]: v };
      send({ cmd: 'setProperty', id: w.id, key: k, value: v });
      tell({ [k]: v });
    });
  });
  $('#propsBody').replaceChildren(...rows.filter(Boolean));
}
function closeProps() { propsId = null; $('#props').hidden = true; }

// ---------- studio ----------
let draft = null; // {url, name, file or id, size, painted}
let values = defaults(), brush = -1;
const mask = document.createElement('canvas'), ink = mask.getContext('2d', { willReadFrequently: true });
const effects = () => (view === 'studio' && draft ? frame?.contentWindow?.effects : null);

async function stageDraft() {
  $('#drop').hidden = !!draft;
  if (!draft) { put('empty', () => null, false); return; }
  await put(`draft|${draft.url}`, () => frameFor(`effects.html?studio=1&values=${encodeURIComponent(JSON.stringify(values))}&src=${encodeURIComponent(draft.url)}`, 'effects'));
  if (draft?.painted) effects()?.setMask(mask);
}

async function open(picture) {
  const img = new Image(); img.src = picture.url;
  try { await img.decode(); } catch { if (view !== 'studio') go('studio'); $('#saveNote').textContent = 'That file could not be opened as a picture. Try a JPG or PNG.'; return; }
  draft = { ...picture, size: [img.naturalWidth, img.naturalHeight], painted: false };
  const k = 768 / Math.max(...draft.size);
  mask.width = Math.round(draft.size[0] * k); mask.height = Math.round(draft.size[1] * k);
  ink.fillStyle = '#000'; ink.fillRect(0, 0, mask.width, mask.height);
  values = defaults(); syncSliders();
  $('#saveName').value = picture.name; $('#saveNote').textContent = '';
  if (view !== 'studio') go('studio'); else stageDraft();
}
const openFile = (f) => f && open({ url: URL.createObjectURL(f), file: f, name: f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ') });

function change(v) { Object.assign(values, v); if (brush < 0) effects()?.setValues(values); }
function syncSliders() {
  const groups = new Map();
  for (const [k, p] of Object.entries(EFFECTS)) {
    if (!groups.has(p.group)) groups.set(p.group, make('div', {}, make('h2', { textContent: p.group })));
    groups.get(p.group).append(control(k, p, values[k], (v) => change({ [k]: v })));
  }
  $('#sliders').replaceChildren(...groups.values());
}
$('#presets').replaceChildren(...PRESETS.map((p) => make('button', { textContent: p.name, onclick: () => { change({ ...defaults(), ...p.values }); syncSliders(); } })));

// Painting: the picture holds still and the painted parts are tinted. Each layer is one colour channel.
const LAYER = ['#ff0000', '#00ff00', '#0000ff'], OTHERS = ['#00ffff', '#ff00ff', '#ffff00'];
function startPainting(n) {
  if (!draft) { $('#saveNote').textContent = 'Choose a picture first.'; return; }
  if (brush === n) { stopPainting(); return; }
  brush = n;
  effects()?.setValues({ ...values, sway: 0, depth: 0, drift: 0, ripple: 0 });
  $('#paint').hidden = false; $('#brushTools').hidden = false; tint();
  $$('[data-brush]').forEach((b) => b.setAttribute('aria-pressed', +b.dataset.brush === brush));
}
function stopPainting() {
  brush = -1; $('#paint').hidden = true; $('#brushTools').hidden = true;
  $$('[data-brush]').forEach((b) => b.setAttribute('aria-pressed', false));
  effects()?.setValues(values);
}
function cover() { const c = $('#paint'), k = Math.max(c.clientWidth / mask.width, c.clientHeight / mask.height); return { k, x: (c.clientWidth - mask.width * k) / 2, y: (c.clientHeight - mask.height * k) / 2 }; }
function tint() {
  const c = $('#paint'), r = cover();
  c.width = c.clientWidth; c.height = c.clientHeight;
  const g = c.getContext('2d');
  g.drawImage(mask, r.x, r.y, mask.width * r.k, mask.height * r.k);
  g.globalCompositeOperation = 'multiply'; g.fillStyle = LAYER[brush]; g.fillRect(0, 0, c.width, c.height);
}
let from = null;
function stroke(e) {
  const r = cover(), box = $('#paint').getBoundingClientRect(), p = [(e.clientX - box.left - r.x) / r.k, (e.clientY - box.top - r.y) / r.k], erase = $('#erase').checked;
  ink.globalCompositeOperation = erase ? 'multiply' : 'lighten';
  ink.strokeStyle = (erase ? OTHERS : LAYER)[brush];
  ink.lineWidth = $('#brushSize').value / r.k; ink.lineCap = ink.lineJoin = 'round';
  ink.filter = `blur(${ink.lineWidth / 8}px)`;
  ink.beginPath(); ink.moveTo(...(from || p)); ink.lineTo(p[0] + 0.01, p[1]); ink.stroke();
  from = p; draft.painted = true; tint();
}
$('#paint').onpointerdown = (e) => { $('#paint').setPointerCapture(e.pointerId); from = null; stroke(e); };
$('#paint').onpointermove = (e) => { if (e.buttons & 1) stroke(e); };
$('#paint').onpointerup = () => effects()?.setMask(mask);
$('#clearPaint').onclick = () => { ink.filter = 'none'; ink.globalCompositeOperation = 'multiply'; ink.fillStyle = OTHERS[brush]; ink.fillRect(0, 0, mask.width, mask.height); effects()?.setMask(mask); tint(); };
$$('[data-brush]').forEach((b) => { b.onclick = () => startPainting(+b.dataset.brush); });

$('#save').onclick = () => {
  if (!draft) { $('#saveNote').textContent = 'Choose a picture first.'; return; }
  stopPainting();
  const live = effects()?.canvas, still = make('canvas', { width: 640, height: 360 });
  if (live) { const k = Math.max(640 / live.width, 360 / live.height); still.getContext('2d').drawImage(live, (640 - live.width * k) / 2, (360 - live.height * k) / 2, live.width * k, live.height * k); }
  const properties = Object.fromEntries(Object.entries(EFFECTS).map(([k, p]) => [k, { ...p, value: values[k] }]));
  const m = { cmd: 'studioSave', name: $('#saveName').value.trim() || 'My wallpaper', properties, from: draft.id ?? null, mask: draft.painted ? mask.toDataURL('image/png') : null, preview: live ? still.toDataURL('image/jpeg', 0.86) : null };
  $('#saveNote').textContent = 'Saving';
  if (draft.file) host?.postMessageWithAdditionalObjects(m, [draft.file]); else send(m);
};
const pick = () => { $('#file').value = ''; $('#file').click(); };
$('#choose').onclick = pick; $('#other').onclick = pick;
$('#file').onchange = (e) => openFile(e.target.files[0]);
addEventListener('dragover', (e) => { e.preventDefault(); $('#stage').classList.add('over'); });
addEventListener('dragleave', () => $('#stage').classList.remove('over'));
addEventListener('drop', (e) => { e.preventDefault(); $('#stage').classList.remove('over'); openFile([...e.dataTransfer.files].find((f) => f.type.startsWith('image/'))); });

// ---------- buttons ----------
$$('[data-view]').forEach((b) => { b.onclick = () => go(b.dataset.view); });
$('#apply').onclick = apply;
$('#display').onchange = (e) => { target = e.target.value; render(); };
$('#customize').onclick = () => (propsId ? closeProps() : openProps());
$('#propsClose').onclick = closeProps;
$('#propsReset').onclick = () => { const w = find(propsId); if (!w) return; send({ cmd: 'resetProperties', id: w.id }); w.values = null; tell(valuesOf(w)); openProps(); };
$('#animate').onclick = () => { const w = find(chosen); if (w) open({ url: w.thumb, id: w.id, name: w.name }); };
$('#star').onclick = () => { const w = find(chosen); if (w) send({ cmd: 'playlist', id: w.id, on: !w.inPlaylist }); };
$('#remove').onclick = () => send({ cmd: 'delete', id: chosen });
$('#steamPage').onclick = () => send({ cmd: 'workshop', id: chosen });
$('#workshop').onclick = () => send({ cmd: 'workshop' });
$('#search').oninput = render;
for (const [id, cmd] of [['addFiles', 'import'], ['addFolder', 'importFolder'], ['openFolder', 'openFolder'], ['refresh', 'refresh'], ['next', 'next']]) $(`#${id}`).onclick = () => send({ cmd });
const option = (key, value) => send({ cmd: 'set', key, value });
$('#pause').onclick = () => option('paused', !state.settings.paused);
$('#mute').onclick = () => option('muted', !state.settings.muted);
$$('input[data-key]').forEach((i) => { i.onchange = () => option(i.dataset.key, i.checked); });
$('#volume').oninput = (e) => option('volume', +e.target.value);
$('#playlistMinutes').onchange = (e) => option('playlistMinutes', +e.target.value);
$$('[data-choice] button').forEach((b) => { const key = b.parentElement.dataset.choice; b.onclick = () => option(key, key === 'fps' ? +b.dataset.value : b.dataset.value); });
addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeProps(); stopPainting(); } });
addEventListener('resize', () => { if (brush >= 0) tint(); });

syncSliders();
host?.addEventListener('message', (e) => {
  const m = e.data || {};
  if (m.type === 'state') { state = m; render(); } else if (m.type === 'saved') { draft = null; chosen = m.id; filter = 'all'; go('wall'); } else if (m.type === 'saveFailed') $('#saveNote').textContent = m.message;
});
send({ cmd: 'ready' });
