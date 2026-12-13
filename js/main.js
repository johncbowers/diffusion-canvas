// App controller: state, tools, keyboard, file I/O, chrome.
import { h, icon } from './dom.js';
import * as D from './doc.js';
import { Renderer } from './renderer.js';
import { TextureLibrary } from './textures.js';
import { drawOverlay, hitTest, toScreen } from './overlay.js';
import { renderInspector } from './inspector.js';
import { exampleDoc } from './sample.js';

const $ = (id) => document.getElementById(id);
const stage = $('stage'), canvas = $('gpu'), svg = $('overlay'), inspectorEl = $('inspector');
const AUTOSAVE_KEY = 'dcc:autosave:v1';
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = isMac ? '⌘' : 'Ctrl+';

const TOOLS = [
  { id: 'select', icon: 'select', label: 'Select', key: 'V', hint: 'Click a curve to select it · Drag to move it · Arrow keys nudge · Click empty space to see document settings' },
  { id: 'direct', icon: 'direct', label: 'Edit points', key: 'A', hint: 'Drag points and handles · Double-click a curve to add a point · Alt-click a point to toggle smooth/corner · ⌫ deletes a point' },
  { id: 'pen', icon: 'pen', label: 'Pen', key: 'P', hint: 'Click to add corner points · Drag to pull out smooth handles · Click the first point to close · Enter or Esc to finish' },
  { id: 'hand', icon: 'hand', label: 'Hand', key: 'H', hint: 'Drag to pan · Scroll to pan · ' + MOD + 'scroll or pinch to zoom' },
];

const app = {
  doc: D.newDoc(),
  history: new D.History(),
  renderer: new Renderer(canvas),
  textures: null,
  view: { scale: 1, tx: 0, ty: 0 },
  tool: 'select',
  selId: null,
  selAnchor: -1,
  editSide: 'left',
  showCurves: true,
  hover: null,
  pen: null,
  drag: null,
  cursorDoc: null,
  flats: new Map(),
  newColors: ['#3b6cff', '#ffd166'],
  spaceDown: false,
  gpuOk: false,
};

// ------------------------------------------------------------------ core updates
app.selectedCurve = () => app.doc.curves.find((c) => c.id === app.selId) || null;

app.changed = function ({ scene = true, inspector = true, overlay = true } = {}) {
  if (scene) {
    const sc = D.compileScene(app.doc, (id) => app.textures.layerOf(id));
    app.flats = sc.flats;
    app.renderer.setScene(sc);
    app.renderer.setDocParams({ art: [app.doc.width, app.doc.height], bg: D.hexToRgb(app.doc.background), falloff: app.doc.falloff });
  }
  if (overlay) drawOverlay(app, svg);
  if (inspector) renderInspector(app, inspectorEl);
  updateChrome();
};

app.commit = function () {
  if (app.history.push(JSON.stringify(app.doc))) scheduleAutosave();
  updateChrome();
};

function restore(snap) {
  app.doc = JSON.parse(snap);
  if (!app.selectedCurve()) { app.selId = null; app.selAnchor = -1; }
  app.pen = null;
  app.changed();
  scheduleAutosave();
}
app.undo = () => { if (app.pen) finishPen(); const s = app.history.undo(); if (s) restore(s); };
app.redo = () => { const s = app.history.redo(); if (s) restore(s); };

app.select = function (id, { anchor = -1 } = {}) {
  if (app.pen && id !== app.pen.id) finishPen();
  const changedSel = app.selId !== id;
  app.selId = id;
  app.selAnchor = anchor;
  if (changedSel) {
    const c = app.selectedCurve();
    // open the side that is not a plain color, if any, so its handles show
    if (c && c.left.kind === 'color' && c.right.kind !== 'color') app.editSide = 'right';
    else if (c && c.right.kind === 'color' && c.left.kind !== 'color') app.editSide = 'left';
  }
  app.changed({ scene: false, inspector: changedSel || !id });
};

app.setEditSide = (k) => { app.editSide = k; app.changed({ scene: false }); };
app.setQuality = (n) => { app.renderer.setMaxSamples(n); localStorage.setItem('dcc:quality', String(n)); };
app.setDprCap = (n) => { app.renderer.setDprCap(n); localStorage.setItem('dcc:dpr', String(n)); };

app.setNewColor = function (c) {
  app.newColors[0] = c;
  renderNewColors();
  toast(`New curves will start with ${c} on the left side`);
};

app.duplicate = function () {
  const c = app.selectedCurve();
  if (!c) return;
  const copy = D.clone(c);
  copy.id = D.uid();
  copy.name = c.name + ' copy';
  const off = 20;
  for (const a of copy.anchors) for (const k of ['p', 'hi', 'ho']) { a[k][0] += off; a[k][1] += off; }
  for (const k of ['left', 'right']) for (const g of ['g0', 'g1']) if (copy[k][g]) { copy[k][g][0] += off; copy[k][g][1] += off; }
  app.doc.curves.push(copy);
  app.selId = copy.id;
  app.changed();
  app.commit();
};

app.deleteSelected = function () {
  const c = app.selectedCurve();
  if (!c) return;
  if (app.pen) app.pen = null;
  app.doc.curves = app.doc.curves.filter((x) => x.id !== c.id);
  app.selId = null;
  app.selAnchor = -1;
  app.changed();
  app.commit();
};

app.uploadTexture = function (sideKey) {
  const input = $('fileImage');
  input.value = '';
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    try {
      const entry = await app.textures.addImage(file);
      app.renderer.setTextures(app.textures.entries);
      const c = app.selectedCurve();
      if (c) c[sideKey].texture = entry.id;
      app.changed();
      app.commit();
      scheduleAutosave();
    } catch (e) { toast(e.message, 'error'); }
  };
  input.click();
};

app.removeTexture = function (id) {
  for (const c of app.doc.curves) for (const k of ['left', 'right']) if (c[k].texture === id) c[k].texture = 'preset:wood';
  app.textures.remove(id);
  app.renderer.setTextures(app.textures.entries);
  app.changed();
  app.commit();
  scheduleAutosave();
};

// ------------------------------------------------------------------ view
const local = (e) => { const r = stage.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
const toDoc = (sp) => [(sp[0] - app.view.tx) / app.view.scale, (sp[1] - app.view.ty) / app.view.scale];

function viewChanged() {
  app.renderer.setView(app.view);
  drawOverlay(app, svg);
  $('zoomLabel').textContent = Math.round(app.view.scale * 100) + '%';
}

app.fitView = function () {
  const r = stage.getBoundingClientRect();
  const pad = 48;
  const s = Math.max(0.02, Math.min((r.width - pad * 2) / app.doc.width, (r.height - pad * 2) / app.doc.height));
  app.view = { scale: s, tx: (r.width - app.doc.width * s) / 2, ty: (r.height - app.doc.height * s) / 2 };
  viewChanged();
};

function zoomAt(sp, factor) {
  const s = Math.max(0.05, Math.min(32, app.view.scale * factor));
  const k = s / app.view.scale;
  app.view = { scale: s, tx: sp[0] - (sp[0] - app.view.tx) * k, ty: sp[1] - (sp[1] - app.view.ty) * k };
  viewChanged();
}
const zoomCenter = (f) => { const r = stage.getBoundingClientRect(); zoomAt([r.width / 2, r.height / 2], f); };

// ------------------------------------------------------------------ tools
function setTool(t) {
  if (app.pen && t !== 'pen') finishPen();
  app.tool = t;
  stage.dataset.tool = t;
  document.querySelectorAll('.tool-btn').forEach((b) => b.classList.toggle('on', b.dataset.tool === t));
  $('stHint').textContent = TOOLS.find((x) => x.id === t).hint;
  drawOverlay(app, svg);
}

function newCurveSides() {
  return [D.makeSide(app.newColors[0], app.newColors[0]), D.makeSide(app.newColors[1], app.newColors[1])];
}

function finishPen() {
  const c = app.doc.curves.find((x) => x.id === app.pen?.id);
  app.pen = null;
  if (c && c.anchors.length < 2) {
    app.doc.curves = app.doc.curves.filter((x) => x.id !== c.id);
    app.selId = null;
  }
  app.changed();
  app.commit();
}

function penDown(dp, sp) {
  let c = app.pen && app.doc.curves.find((x) => x.id === app.pen.id);
  if (!c) {
    const [l, r] = newCurveSides();
    c = D.makeCurve([D.makeAnchor(dp[0], dp[1])], l, r, `Curve ${app.doc.curves.length + 1}`);
    app.doc.curves.push(c);
    app.pen = { id: c.id };
    app.selId = c.id;
    app.drag = { type: 'penHandle', curveId: c.id, index: 0, moved: false };
    app.changed();
    return;
  }
  const first = c.anchors[0];
  if (c.anchors.length >= 2 && Math.hypot(...toScreen(app.view, first.p).map((v, i) => v - sp[i])) <= 9) {
    c.closed = true;
    finishPen();
    toast('Closed the curve');
    return;
  }
  c.anchors.push(D.makeAnchor(dp[0], dp[1]));
  app.selAnchor = c.anchors.length - 1;
  app.drag = { type: 'penHandle', curveId: c.id, index: c.anchors.length - 1, moved: false };
  app.changed({ inspector: false });
}

function toggleSmooth(c, i) {
  const a = c.anchors[i];
  const collapsed = D.dist(a.hi, a.p) < 0.5 && D.dist(a.ho, a.p) < 0.5;
  if (!collapsed) { a.hi = [...a.p]; a.ho = [...a.p]; return; }
  const n = c.anchors.length;
  const prev = c.anchors[(i - 1 + n) % n], next = c.anchors[(i + 1) % n];
  const hasPrev = c.closed || i > 0, hasNext = c.closed || i < n - 1;
  const A = hasPrev ? prev.p : a.p, B = hasNext ? next.p : a.p;
  let tx = B[0] - A[0], ty = B[1] - A[1];
  const tl = Math.hypot(tx, ty) || 1;
  tx /= tl; ty /= tl;
  const lp = hasPrev ? D.dist(prev.p, a.p) / 3 : 0, ln = hasNext ? D.dist(next.p, a.p) / 3 : 0;
  a.hi = [a.p[0] - tx * lp, a.p[1] - ty * lp];
  a.ho = [a.p[0] + tx * ln, a.p[1] + ty * ln];
}

function insertPointNear(c, dp) {
  const cs = D.cubics(c);
  let best = null;
  cs.forEach((cb, i) => {
    for (let k = 1; k < 64; k++) {
      const t = k / 64, p = D.bez(cb, t), d = D.dist(p, dp);
      if (!best || d < best.d) best = { i, t, d };
    }
  });
  if (!best) return -1;
  const { aHo, mid, bHi } = D.splitCubic(cs[best.i], best.t);
  const n = c.anchors.length;
  c.anchors[best.i].ho = aHo;
  c.anchors[(best.i + 1) % n].hi = bHi;
  c.anchors.splice(best.i + 1, 0, mid);
  return best.i + 1;
}

function onPointerDown(e) {
  if (e.button === 2) return;
  stage.setPointerCapture(e.pointerId);
  const sp = local(e), dp = toDoc(sp);
  if (e.button === 1 || app.tool === 'hand' || app.spaceDown) {
    app.drag = { type: 'pan', sp, tx: app.view.tx, ty: app.view.ty };
    stage.classList.add('panning');
    return;
  }
  if (app.tool === 'pen') {
    const hit = hitTest(app, sp);
    if (!app.pen && hit && hit.type === 'g') { startGradientDrag(hit, dp); return; }
    penDown(dp, sp);
    return;
  }
  const hit = hitTest(app, sp);
  if (hit && hit.type === 'g') { startGradientDrag(hit, dp); return; }
  if (hit && hit.type === 'side') { app.setEditSide(hit.side); return; }

  if (app.tool === 'direct') {
    const c = app.selectedCurve();
    if (hit && (hit.type === 'anchor' || hit.type === 'handle')) {
      if (hit.type === 'anchor' && e.altKey) { toggleSmooth(c, hit.index); app.changed(); app.commit(); return; }
      app.selAnchor = hit.index;
      const a = c.anchors[hit.index];
      const smooth = isSmooth(a);
      app.drag = { type: hit.type, curveId: c.id, index: hit.index, which: hit.which, start: dp, orig: D.clone(a), smooth, moved: false };
      app.changed({ scene: false, inspector: false });
      return;
    }
    if (hit && hit.type === 'curve') {
      if (hit.curveId === app.selId && e.detail >= 2) {
        const i = insertPointNear(c, dp);
        if (i >= 0) { app.selAnchor = i; app.changed(); app.commit(); }
        return;
      }
      app.select(hit.curveId);
      return;
    }
    app.select(null);
    return;
  }

  // select tool
  if (hit && (hit.type === 'curve' || hit.type === 'anchor')) {
    if (hit.curveId !== app.selId) app.select(hit.curveId);
    const c = app.selectedCurve();
    app.drag = { type: 'move', curveId: c.id, start: dp, orig: D.clone(c), moved: false };
    return;
  }
  app.select(null);
}

function isSmooth(a) {
  const ux = a.hi[0] - a.p[0], uy = a.hi[1] - a.p[1], vx = a.ho[0] - a.p[0], vy = a.ho[1] - a.p[1];
  const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
  if (lu < 0.5 || lv < 0.5) return false;
  return (ux * vx + uy * vy) / (lu * lv) < -0.996;
}

function startGradientDrag(hit, dp) {
  const c = app.selectedCurve();
  app.drag = { type: 'g', curveId: c.id, which: hit.which, side: app.editSide, start: dp, orig: [...c[app.editSide][hit.which]], moved: false };
}

function onPointerMove(e) {
  const sp = local(e), dp = toDoc(sp);
  app.cursorDoc = dp;
  $('stCursor').textContent = `${Math.round(dp[0])}, ${Math.round(dp[1])}`;
  const d = app.drag;
  if (!d) {
    const hit = app.tool === 'hand' ? null : hitTest(app, sp);
    const prev = app.hover;
    app.hover = hit ? { ...hit } : null;
    if (app.pen && hit && hit.type === 'anchor' && hit.index === 0) app.hover.closeTarget = true;
    stage.dataset.hover = hit ? hit.type : '';
    if (app.pen || (prev?.curveId !== app.hover?.curveId) || prev?.type !== app.hover?.type) drawOverlay(app, svg);
    return;
  }
  if (d.type === 'pan') {
    app.view.tx = d.tx + sp[0] - d.sp[0];
    app.view.ty = d.ty + sp[1] - d.sp[1];
    viewChanged();
    return;
  }
  const c = app.doc.curves.find((x) => x.id === d.curveId);
  if (!c) return;
  let dx = dp[0] - (d.start ? d.start[0] : 0), dy = dp[1] - (d.start ? d.start[1] : 0);
  if (e.shiftKey && d.type === 'move') { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
  d.moved = true;
  if (d.type === 'penHandle') {
    const a = c.anchors[d.index];
    a.ho = [...dp];
    if (!e.altKey) a.hi = [2 * a.p[0] - dp[0], 2 * a.p[1] - dp[1]];
  } else if (d.type === 'move') {
    c.anchors.forEach((a, i) => {
      for (const k of ['p', 'hi', 'ho']) a[k] = [d.orig.anchors[i][k][0] + dx, d.orig.anchors[i][k][1] + dy];
    });
    for (const s of ['left', 'right']) for (const g of ['g0', 'g1']) {
      if (d.orig[s][g]) c[s][g] = [d.orig[s][g][0] + dx, d.orig[s][g][1] + dy];
    }
  } else if (d.type === 'anchor') {
    const a = c.anchors[d.index];
    for (const k of ['p', 'hi', 'ho']) a[k] = [d.orig[k][0] + dx, d.orig[k][1] + dy];
  } else if (d.type === 'handle') {
    const a = c.anchors[d.index];
    const other = d.which === 'ho' ? 'hi' : 'ho';
    a[d.which] = [d.orig[d.which][0] + dx, d.orig[d.which][1] + dy];
    if (d.smooth && !e.altKey) {
      const vx = a[d.which][0] - a.p[0], vy = a[d.which][1] - a.p[1], lv = Math.hypot(vx, vy) || 1;
      const lo = D.dist(d.orig[other], d.orig.p);
      a[other] = [a.p[0] - (vx / lv) * lo, a.p[1] - (vy / lv) * lo];
    }
  } else if (d.type === 'g') {
    c[d.side][d.which] = [d.orig[0] + dx, d.orig[1] + dy];
  }
  app.changed({ inspector: false });
}

function onPointerUp(e) {
  const d = app.drag;
  app.drag = null;
  stage.classList.remove('panning');
  if (stage.hasPointerCapture(e.pointerId)) stage.releasePointerCapture(e.pointerId);
  if (!d) return;
  if (d.type === 'pan') return;
  if (d.type === 'penHandle') { app.changed(); app.commit(); return; }
  if (d.moved) { app.changed({ inspector: false }); app.commit(); }
}

// ------------------------------------------------------------------ keyboard
function onKeyDown(e) {
  const tag = (e.target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable) return;
  if (!$('modal').classList.contains('hidden')) { if (e.key === 'Escape') closeModal(); return; }
  if (!$('popover').classList.contains('hidden')) { if (e.key === 'Escape') closePopover(); return; }
  const mod = e.metaKey || e.ctrlKey;
  const k = e.key.toLowerCase();
  if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? app.redo() : app.undo(); return; }
  if (mod && k === 'y') { e.preventDefault(); app.redo(); return; }
  if (mod && k === 's') { e.preventDefault(); saveFile(); return; }
  if (mod && k === 'o') { e.preventDefault(); openFileDialog(); return; }
  if (mod && k === 'e') { e.preventDefault(); exportDialog(); return; }
  if (mod && k === 'd') { e.preventDefault(); app.duplicate(); return; }
  if (mod && (k === '=' || k === '+')) { e.preventDefault(); zoomCenter(1.25); return; }
  if (mod && k === '-') { e.preventDefault(); zoomCenter(0.8); return; }
  if (mod && k === '0') { e.preventDefault(); app.fitView(); return; }
  if (mod && k === '1') { e.preventDefault(); const r = stage.getBoundingClientRect(); zoomAt([r.width / 2, r.height / 2], 1 / app.view.scale); return; }
  if (mod) return;
  if (e.key === ' ') { if (!app.spaceDown) { app.spaceDown = true; stage.classList.add('space'); } e.preventDefault(); return; }
  if (e.key === 'Enter' || e.key === 'Escape') {
    if (app.pen) { finishPen(); return; }
    if (e.key === 'Escape' && app.selId) { app.select(null); return; }
  }
  if (e.key === 'Backspace' || e.key === 'Delete') {
    e.preventDefault();
    const c = app.selectedCurve();
    if (!c) return;
    if ((app.tool === 'direct' || app.pen) && app.selAnchor >= 0 && c.anchors.length > 2) {
      c.anchors.splice(app.selAnchor, 1);
      app.selAnchor = Math.min(app.selAnchor, c.anchors.length - 1);
      if (c.anchors.length < 3) c.closed = false;
      app.changed(); app.commit();
    } else app.deleteSelected();
    return;
  }
  if (e.key.startsWith('Arrow') && app.selId) {
    e.preventDefault();
    const step = (e.shiftKey ? 10 : 1);
    const [dx, dy] = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    const c = app.selectedCurve();
    for (const a of c.anchors) for (const kk of ['p', 'hi', 'ho']) { a[kk][0] += dx; a[kk][1] += dy; }
    for (const s of ['left', 'right']) for (const g of ['g0', 'g1']) if (c[s][g]) { c[s][g][0] += dx; c[s][g][1] += dy; }
    app.changed({ inspector: false });
    clearTimeout(onKeyDown.nudge);
    onKeyDown.nudge = setTimeout(() => app.commit(), 400);
    return;
  }
  const tool = TOOLS.find((t) => t.key.toLowerCase() === k);
  if (tool) { setTool(tool.id); return; }
  if (k === 'c') { toggleCurves(); return; }
  if (k === 'x' && app.selId) { const c = app.selectedCurve(); [c.left, c.right] = [c.right, c.left]; app.changed(); app.commit(); return; }
  if (k === '?' ) { helpDialog(); }
}
function onKeyUp(e) {
  if (e.key === ' ') { app.spaceDown = false; stage.classList.remove('space'); }
}

function toggleCurves() {
  app.showCurves = !app.showCurves;
  const b = $('btnCurves');
  b.replaceChildren(icon(app.showCurves ? 'eye' : 'eyeOff', 18));
  b.classList.toggle('on', !app.showCurves);
  b.title = app.showCurves ? 'Hide curve outlines (C)' : 'Show curve outlines (C)';
  drawOverlay(app, svg);
}

// ------------------------------------------------------------------ popover (color picker)
let popoverCb = null;
function closePopover() {
  const p = $('popover');
  if (p.classList.contains('hidden')) return;
  p.classList.add('hidden');
  const cb = popoverCb; popoverCb = null;
  cb?.finish();
}

app.openColor = function (anchorEl, value, onChange, { live = true } = {}) {
  closePopover();
  const p = $('popover');
  let current = D.normalizeHex(value) || '#000000';
  let dirty = false;
  const native = h('input', { type: 'color', class: 'native-color', value: current, 'aria-label': 'Color picker' });
  const hex = h('input', { class: 'hex-input', value: current, spellcheck: 'false', 'aria-label': 'Hex color' });
  const preview = h('span', { class: 'pop-preview', style: { background: current } });
  const set = (c, final = false) => {
    current = c; dirty = true;
    native.value = c; hex.value = c; preview.style.background = c;
    if (live || final) onChange(c, final);
  };
  native.addEventListener('input', () => set(native.value));
  hex.addEventListener('input', () => { const c = D.normalizeHex(hex.value); if (c) set(c); });
  hex.addEventListener('keydown', (e) => { if (e.key === 'Enter') closePopover(); e.stopPropagation(); });
  const pal = h('div', { class: 'palette small' }, app.doc.palette.map((c) =>
    h('button', { class: 'pal', style: { background: c }, title: c, onclick: () => { set(c); closePopover(); } })));
  const addBtn = h('button', { class: 'text-btn', onclick: () => { if (!app.doc.palette.includes(current)) { app.doc.palette.push(current); app.commit(); pal.append(h('button', { class: 'pal', style: { background: current }, title: current, onclick: () => { set(current); closePopover(); } })); } } }, '+ Add to palette');
  p.replaceChildren(
    h('div', { class: 'pop-row' }, h('label', { class: 'native-wrap', title: 'Open the system color picker' }, preview, native), hex),
    h('div', { class: 'pop-label' }, 'Palette'),
    pal,
    h('div', { class: 'pop-foot' }, addBtn));
  popoverCb = { finish: () => { if (dirty) onChange(current, true); } };
  p.classList.remove('hidden');
  const r = anchorEl.getBoundingClientRect();
  const pw = 248, ph = p.offsetHeight;
  let x = r.left - pw - 10, y = r.top - 8;
  if (x < 8) x = Math.min(window.innerWidth - pw - 8, r.left);
  if (y + ph > window.innerHeight - 8) y = window.innerHeight - ph - 8;
  p.style.left = `${Math.max(8, x)}px`;
  p.style.top = `${Math.max(8, y)}px`;
  setTimeout(() => hex.select(), 0);
};

document.addEventListener('pointerdown', (e) => {
  const p = $('popover');
  if (!p.classList.contains('hidden') && !p.contains(e.target)) closePopover();
}, true);

// ------------------------------------------------------------------ modal, toast
function openModal(title, body, actions = []) {
  const m = $('modal');
  const card = h('div', { class: 'modal-card', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'modal-head' }, h('div', { class: 'modal-title' }, title),
      h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: closeModal }, icon('close', 16))),
    h('div', { class: 'modal-body' }, body),
    actions.length ? h('div', { class: 'modal-foot' }, actions) : null);
  m.replaceChildren(card);
  m.classList.remove('hidden');
  m.onclick = (e) => { if (e.target === m) closeModal(); };
  setTimeout(() => card.querySelector('.btn.primary')?.focus(), 0);
  return card;
}
function closeModal() { $('modal').classList.add('hidden'); $('modal').replaceChildren(); }

let toastTimer = null;
function toast(msg, kind = '') {
  const t = $('toast');
  t.textContent = msg;
  t.className = 'toast show ' + kind;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = 'toast'; }, 2600);
}

// ------------------------------------------------------------------ files
const slug = (s) => (s || 'drawing').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'drawing';
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function serialize() { return { format: D.FORMAT, version: D.VERSION, doc: app.doc, textures: app.textures.serialize() }; }

function saveFile() {
  download(new Blob([JSON.stringify(serialize())], { type: 'application/json' }), `${slug(app.doc.name)}.dcurves.json`);
  toast('Saved a copy to your downloads');
}

function openFileDialog() {
  const input = $('fileOpen');
  input.value = '';
  input.onchange = async () => {
    const f = input.files[0];
    if (!f) return;
    try { await loadData(JSON.parse(await f.text())); toast(`Opened ${f.name}`); }
    catch (e) { toast('Could not open that file: ' + e.message, 'error'); }
  };
  input.click();
}

async function loadData(data, { fit = true } = {}) {
  if (!data || data.format !== D.FORMAT || !data.doc) throw new Error('not a Diffusion Canvas file');
  await app.textures.loadImages(data.textures || []);
  app.renderer.setTextures(app.textures.entries);
  setDoc(D.normalizeDoc(data.doc), { fit });
}

function setDoc(doc, { fit = true } = {}) {
  app.pen = null;
  app.doc = doc;
  app.selId = null;
  app.selAnchor = -1;
  app.history.reset(JSON.stringify(app.doc));
  app.changed();
  if (fit) app.fitView();
  scheduleAutosave();
}

let autosaveTimer = null;
function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    try { localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(serialize())); }
    catch {
      try { localStorage.setItem(AUTOSAVE_KEY, JSON.stringify({ ...serialize(), textures: [] })); } catch { /* storage full */ }
    }
  }, 600);
}

function newDialog() {
  let w = 1200, hgt = 800;
  const sizes = [['Landscape', 1200, 800], ['Square', 1000, 1000], ['Portrait', 800, 1200], ['HD', 1920, 1080]];
  const wIn = h('input', { type: 'number', class: 'num', value: String(w), min: 16, max: 8000, 'aria-label': 'Width' });
  const hIn = h('input', { type: 'number', class: 'num', value: String(hgt), min: 16, max: 8000, 'aria-label': 'Height' });
  const presets = h('div', { class: 'preset-row' }, sizes.map(([n, pw, ph]) =>
    h('button', { class: 'chip', onclick: () => { wIn.value = pw; hIn.value = ph; } }, `${n} · ${pw}×${ph}`)));
  const body = h('div', {},
    h('p', { class: 'muted' }, 'Start a new drawing. Your current drawing is replaced. Save it first if you want to keep it.'),
    presets,
    h('div', { class: 'row' }, h('div', { class: 'row-label' }, 'Size'), h('div', { class: 'row-controls' }, wIn, h('span', { class: 'times' }, '×'), hIn)));
  openModal('New drawing', body, [
    h('button', { class: 'btn', onclick: () => { closeModal(); setDoc(exampleDoc()); } }, 'Open example'),
    h('span', { class: 'spacer' }),
    h('button', { class: 'btn', onclick: closeModal }, 'Cancel'),
    h('button', { class: 'btn primary', onclick: () => {
      const doc = D.newDoc(Math.max(16, Math.min(8000, +wIn.value || 1200)), Math.max(16, Math.min(8000, +hIn.value || 800)));
      closeModal(); setDoc(doc); setTool('pen');
    } }, 'Create'),
  ]);
}

function exportDialog() {
  if (!app.gpuOk) { toast('Export needs WebGPU, which this browser does not provide.', 'error'); return; }
  let scale = 1, samples = 512;
  const sizeLabel = h('span', { class: 'muted' });
  const updSize = () => { sizeLabel.textContent = `${Math.round(app.doc.width * scale)} × ${Math.round(app.doc.height * scale)} px`; };
  const seg = (opts, val, set) => {
    const wrap = h('div', { class: 'seg small' });
    const render = () => wrap.replaceChildren(...opts.map(([v, l]) => h('button', { class: 'seg-btn' + (v === val ? ' on' : ''), onclick: () => { val = v; set(v); render(); updSize(); } }, l)));
    render();
    return wrap;
  };
  updSize();
  const bar = h('div', { class: 'progress hidden' }, h('div', { class: 'progress-fill' }));
  const body = h('div', {},
    h('div', { class: 'row' }, h('div', { class: 'row-label' }, 'Scale'), h('div', { class: 'row-controls' }, seg([[0.5, '0.5×'], [1, '1×'], [2, '2×'], [4, '4×']], scale, (v) => { scale = v; }))),
    h('div', { class: 'row' }, h('div', { class: 'row-label' }, 'Size'), h('div', { class: 'row-controls' }, sizeLabel)),
    h('div', { class: 'row' }, h('div', { class: 'row-label' }, 'Quality'), h('div', { class: 'row-controls' }, seg([[256, 'Good'], [512, 'High'], [1024, 'Best'], [2048, 'Max']], samples, (v) => { samples = v; }))),
    h('p', { class: 'help-text' }, 'Images are rendered at full resolution on your GPU. Higher quality takes longer but has less grain.'),
    bar);
  const go = h('button', { class: 'btn primary' }, 'Export PNG');
  go.addEventListener('click', async () => {
    go.disabled = true; go.textContent = 'Rendering…';
    bar.classList.remove('hidden');
    try {
      const img = await app.renderer.renderImage({ scale, samples, onProgress: (p) => { bar.firstChild.style.width = Math.round(p * 100) + '%'; } });
      const c = document.createElement('canvas');
      c.width = img.width; c.height = img.height;
      c.getContext('2d').putImageData(img, 0, 0);
      c.toBlob((b) => { download(b, `${slug(app.doc.name)}.png`); closeModal(); toast('Exported PNG'); }, 'image/png');
    } catch (e) { toast(e.message, 'error'); go.disabled = false; go.textContent = 'Export PNG'; }
  });
  openModal('Export image', body, [h('span', { class: 'spacer' }), h('button', { class: 'btn', onclick: closeModal }, 'Cancel'), go]);
}

function helpDialog() {
  const keys = [
    ['V', 'Select and move curves'], ['A', 'Edit points and handles'], ['P', 'Pen: draw a new curve'], ['H / Space', 'Pan'],
    ['Enter / Esc', 'Finish the curve you are drawing'], ['⌫', 'Delete the selected point or curve'],
    ['X', 'Swap the left and right sides'], ['C', 'Show or hide curve outlines'],
    [MOD + 'Z / ' + MOD + '⇧Z', 'Undo / redo'], [MOD + 'D', 'Duplicate curve'],
    [MOD + 'S', 'Save file'], [MOD + 'O', 'Open file'], [MOD + 'E', 'Export PNG'],
    [MOD + '0 / ' + MOD + '1', 'Fit / 100%'], [MOD + 'scroll', 'Zoom'],
  ];
  const body = h('div', { class: 'help' },
    h('p', {}, 'Diffusion curves are vector curves that carry color on each side. The color spreads out smoothly until it meets other curves, so a few curves are enough for soft, painterly shading.'),
    h('p', {}, 'Each curve has a ', h('b', {}, 'left'), ' and a ', h('b', {}, 'right'), ' side (as you walk from its first point to its last). Each side can be a color ramp, a gradient fill, or a texture. ',
      h('b', {}, 'Influence'), ' sets how strongly a side pulls color (0 makes it a barrier), and ', h('b', {}, 'Transparency'), ' lets curves behind it show through.'),
    h('p', { class: 'muted' }, 'Rendering uses GPU ray tracing in your browser, following Bowers, Leahey & Wang, “A Ray Tracing Approach to Diffusion Curves”, Computer Graphics Forum 30(4), 2011. Nothing is uploaded anywhere.'),
    h('div', { class: 'keys' }, keys.map(([k, d]) => h('div', { class: 'key-row' }, h('kbd', {}, k), h('span', {}, d)))));
  openModal('Diffusion Canvas — help', body, [h('span', { class: 'spacer' }), h('button', { class: 'btn primary', onclick: closeModal }, 'Got it')]);
}

// ------------------------------------------------------------------ chrome
function iconBtn(name, title, onclick, extra = {}) {
  return h('button', { class: 'icon-btn', title, 'aria-label': title.replace(/\s*\(.*\)$/, ''), onclick, ...extra }, icon(name, 18));
}

function buildChrome() {
  const docName = h('input', { id: 'docName', class: 'doc-name', value: app.doc.name, spellcheck: 'false', 'aria-label': 'Drawing name' });
  docName.addEventListener('change', () => { app.doc.name = docName.value.trim() || 'Untitled'; app.commit(); });
  docName.addEventListener('keydown', (e) => { if (e.key === 'Enter') docName.blur(); e.stopPropagation(); });

  $('topbar').replaceChildren(
    h('div', { class: 'brand' }, h('span', { class: 'logo', 'aria-hidden': 'true' }), h('span', { class: 'brand-name' }, 'Diffusion Canvas')),
    h('div', { class: 'top-group' },
      iconBtn('file', 'New drawing', newDialog),
      iconBtn('open', `Open file (${MOD}O)`, openFileDialog),
      iconBtn('save', `Save file (${MOD}S)`, saveFile)),
    h('div', { class: 'top-sep' }),
    h('div', { class: 'top-group' },
      iconBtn('undo', `Undo (${MOD}Z)`, () => app.undo(), { id: 'btnUndo' }),
      iconBtn('redo', `Redo (${MOD}⇧Z)`, () => app.redo(), { id: 'btnRedo' })),
    h('div', { class: 'top-center' }, docName),
    h('div', { class: 'top-group' },
      iconBtn('zoomOut', `Zoom out (${MOD}−)`, () => zoomCenter(0.8)),
      h('button', { class: 'zoom-label', id: 'zoomLabel', title: `Fit to window (${MOD}0)`, onclick: () => app.fitView() }, '100%'),
      iconBtn('zoomIn', `Zoom in (${MOD}+)`, () => zoomCenter(1.25)),
      iconBtn('eye', 'Hide curve outlines (C)', toggleCurves, { id: 'btnCurves' })),
    h('div', { class: 'top-sep' }),
    iconBtn('help', 'Help and shortcuts (?)', helpDialog),
    h('button', { class: 'btn primary', onclick: exportDialog, title: `Export PNG (${MOD}E)` }, icon('image', 16), 'Export'));

  const tb = $('toolbar');
  tb.replaceChildren(...TOOLS.map((t) => {
    const b = h('button', { class: 'tool-btn', 'data-tool': t.id, title: `${t.label} (${t.key})`, 'aria-label': t.label, onclick: () => setTool(t.id) }, icon(t.icon, 20));
    return b;
  }), h('div', { class: 'tool-sep' }), h('div', { id: 'newColors', class: 'new-colors' }));
  renderNewColors();
}

function renderNewColors() {
  const wrap = $('newColors');
  const chip = (i, label) => {
    const b = h('button', { class: 'nc-chip nc-' + i, style: { background: app.newColors[i] }, title: `${label} color for new curves`, 'aria-label': `${label} color for new curves` });
    b.addEventListener('click', () => app.openColor(b, app.newColors[i], (c) => { app.newColors[i] = c; b.style.background = c; }));
    return b;
  };
  wrap.replaceChildren(
    h('div', { class: 'nc-stack' }, chip(1, 'Right side'), chip(0, 'Left side')),
    h('button', { class: 'icon-btn tiny', title: 'Swap new-curve colors', 'aria-label': 'Swap new-curve colors', onclick: () => { app.newColors.reverse(); renderNewColors(); } }, icon('swap', 14)),
    h('div', { class: 'nc-label' }, 'New'));
}

function updateChrome() {
  const u = $('btnUndo'), r = $('btnRedo');
  if (u) u.disabled = !app.history.canUndo;
  if (r) r.disabled = !app.history.canRedo;
  const dn = $('docName');
  if (dn && document.activeElement !== dn) dn.value = app.doc.name;
  $('emptyHint').classList.toggle('hidden', app.doc.curves.length > 0);
}

function fmtRays(r) {
  if (r >= 1e9) return (r / 1e9).toFixed(1) + ' G rays/s';
  if (r >= 1e6) return Math.round(r / 1e6) + ' M rays/s';
  return '';
}

// ------------------------------------------------------------------ boot
async function boot() {
  buildChrome();
  app.textures = new TextureLibrary();
  const q = +localStorage.getItem('dcc:quality'); if (q) app.renderer.maxSamples = q;
  const dp = +localStorage.getItem('dcc:dpr'); if (dp) app.renderer.dprCap = dp;

  app.renderer.onStats = ({ samples, max, raysPerSec, done }) => {
    $('stSamples').textContent = app.doc.curves.length ? (done ? `Done · ${samples} rays/px` : `Refining · ${samples}/${max}`) : '';
    $('stSamples').classList.toggle('busy', !done);
    $('stSpeed').textContent = fmtRays(raysPerSec);
  };
  app.renderer.onError = (msg) => { $('noGpu').classList.remove('hidden'); $('noGpuMsg').textContent = msg; };
  app.gpuOk = await app.renderer.init();
  if (!app.gpuOk) {
    $('noGpu').classList.remove('hidden');
    $('noGpuMsg').textContent = app.renderer.error;
  } else {
    app.renderer.setTextures(app.textures.entries);
  }

  let loaded = false;
  try {
    const saved = JSON.parse(localStorage.getItem(AUTOSAVE_KEY) || 'null');
    if (saved) { await loadData(saved); loaded = true; }
  } catch { /* ignore a broken autosave */ }
  if (!loaded) setDoc(exampleDoc());

  setTool('select');
  app.fitView();
  new ResizeObserver(() => drawOverlay(app, svg)).observe(stage);

  stage.addEventListener('pointerdown', onPointerDown);
  stage.addEventListener('pointermove', onPointerMove);
  stage.addEventListener('pointerup', onPointerUp);
  stage.addEventListener('pointercancel', onPointerUp);
  stage.addEventListener('pointerleave', () => { if (!app.drag) { app.cursorDoc = null; app.hover = null; drawOverlay(app, svg); $('stCursor').textContent = ''; } });
  stage.addEventListener('contextmenu', (e) => e.preventDefault());
  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    const sp = local(e);
    if (e.ctrlKey || e.metaKey) zoomAt(sp, Math.exp(-e.deltaY * 0.01));
    else { app.view.tx -= e.deltaX; app.view.ty -= e.deltaY; viewChanged(); }
  }, { passive: false });
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', () => { app.spaceDown = false; stage.classList.remove('space'); });
  window.__app = app;
}

boot();
