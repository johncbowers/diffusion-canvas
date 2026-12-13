// App controller: state, tools, keyboard, file I/O, dialogs, chrome.
import { h, icon } from './dom.js';
import * as D from './doc.js';
import { Renderer, MAX_LAYERS } from './renderer.js';
import { TextureLibrary } from './textures.js';
import { drawOverlay, hitTest, toScreen } from './overlay.js';
import { renderInspector, renderLayers } from './inspector.js';
import { buildPicker } from './colorpicker.js';
import { exampleDoc } from './sample.js';

const $ = (id) => document.getElementById(id);
const stage = $('stage'), canvas = $('gpu'), svg = $('overlay');
const AUTOSAVE_KEY = 'dcc:autosave:v1';
const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const MOD = isMac ? '⌘' : 'Ctrl+';
const SHIFT = isMac ? '⇧' : 'Shift+';

const TOOLS = [
  { id: 'select', icon: 'select', label: 'Select', key: 'V', code: 'KeyV', hint: 'Click a curve to select it · Drag to move (Shift locks the axis) · Arrow keys nudge · Double-click to edit points' },
  { id: 'direct', icon: 'direct', label: 'Edit points', key: 'A', code: 'KeyA', hint: 'Drag points and handles · Double-click a curve to add a point · Alt-click a point to toggle smooth/corner · ⌫ deletes a point' },
  { id: 'pen', icon: 'pen', label: 'Pen', key: 'P', code: 'KeyP', hint: 'Click to add corner points · Drag to pull out smooth handles · Click the first point to close · Enter or Esc to finish' },
  { id: 'hand', icon: 'hand', label: 'Hand', key: 'H', code: 'KeyH', hint: 'Drag to pan · Scroll to pan · ' + MOD + 'scroll or pinch to zoom' },
];

const app = {
  MOD,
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
  uploaded: new Map(),   // texture layer -> entry id currently on the GPU
  texVersion: -1,
};

// ------------------------------------------------------------------ core updates
app.selectedCurve = () => app.doc.curves.find((c) => c.id === app.selId) || null;
app.interacting = () => app.renderer.interacting();

function syncTextures() {
  if (!app.gpuOk) return;
  if (app.texVersion !== app.textures.version) { app.uploaded.clear(); app.texVersion = app.textures.version; }
  for (const c of app.doc.curves) for (const k of ['left', 'right']) {
    const s = c[k];
    if (s.kind !== 'texture') continue;
    const layer = app.textures.layerOf(s.texture);
    const entry = app.textures.entries[layer];
    if (entry && layer < MAX_LAYERS && app.uploaded.get(layer) !== entry.id) {
      app.renderer.uploadLayer(layer, entry.canvas);
      app.uploaded.set(layer, entry.id);
    }
  }
}

app.changed = function ({ scene = true, inspector = true, overlay = true } = {}) {
  if (scene) {
    syncTextures();
    const sc = D.compileScene(app.doc, (id) => app.textures.layerOf(id));
    app.flats = sc.flats;
    app.renderer.setScene(sc);
    app.renderer.setDocParams({ art: [app.doc.width, app.doc.height], bg: D.hexToRgb(app.doc.background), falloff: app.doc.falloff });
  }
  if (overlay) drawOverlay(app, svg);
  if (inspector) { renderInspector(app, $('props')); renderLayers(app, $('layers')); }
  updateChrome();
};

app.commit = function () {
  if (app.history.push(JSON.stringify(app.doc))) scheduleAutosave();
  updateChrome();
};

function restore(snap) {
  const w = app.doc.width, hgt = app.doc.height;
  app.doc = JSON.parse(snap);
  if (!app.selectedCurve()) { app.selId = null; app.selAnchor = -1; }
  app.pen = null;
  app.changed();
  if (app.doc.width !== w || app.doc.height !== hgt) app.fitView();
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
  toast(`New curves will use ${c} on their left side`);
};

function offsetCurve(c, dx, dy, { anchors = true } = {}) {
  if (anchors) for (const a of c.anchors) for (const k of ['p', 'hi', 'ho']) { a[k][0] += dx; a[k][1] += dy; }
  for (const s of ['left', 'right']) for (const g of ['g0', 'g1', 't0', 't1']) if (c[s][g]) { c[s][g][0] += dx; c[s][g][1] += dy; }
}

app.duplicate = function () {
  const c = app.selectedCurve();
  if (!c) return;
  const copy = D.clone(c);
  copy.id = D.uid();
  copy.name = c.name + ' copy';
  offsetCurve(copy, 20, 20);
  app.doc.curves.push(copy);
  app.selId = copy.id;
  app.changed();
  app.commit();
};

app.deleteSelected = function () {
  const c = app.selectedCurve();
  if (!c) return;
  app.pen = null;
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
  const pad = r.width < 500 ? 16 : 48;
  const s = Math.max(0.02, Math.min((r.width - pad * 2) / app.doc.width, (r.height - pad * 2) / app.doc.height));
  app.view = { scale: s, tx: (r.width - app.doc.width * s) / 2, ty: (r.height - app.doc.height * s) / 2 };
  viewChanged();
};

function zoomAt(sp, factor) {
  const s = Math.max(0.05, Math.min(32, app.view.scale * factor));
  const k = s / app.view.scale;
  app.view = { scale: s, tx: sp[0] - (sp[0] - app.view.tx) * k, ty: sp[1] - (sp[1] - app.view.ty) * k };
  app.interacting();
  viewChanged();
}
const zoomCenter = (f) => { const r = stage.getBoundingClientRect(); zoomAt([r.width / 2, r.height / 2], f); };

// ------------------------------------------------------------------ tools
function setTool(t) {
  if (app.pen && t !== 'pen') finishPen();
  app.tool = t;
  stage.dataset.tool = t;
  document.querySelectorAll('.tool-btn').forEach((b) => {
    b.classList.toggle('on', b.dataset.tool === t);
    b.setAttribute('aria-pressed', b.dataset.tool === t ? 'true' : 'false');
  });
  $('stHint').textContent = TOOLS.find((x) => x.id === t).hint;
  drawOverlay(app, svg);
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
    c = D.makeCurve([D.makeAnchor(dp[0], dp[1])], D.makeSide(app.newColors[0]), D.makeSide(app.newColors[1]), `Curve ${app.doc.curves.length + 1}`);
    app.doc.curves.push(c);
    app.pen = { id: c.id };
    app.selId = c.id;
    app.selAnchor = 0;
    app.editSide = 'left';
    app.drag = { type: 'penHandle', curveId: c.id, index: 0, moved: false };
    app.changed();
    return;
  }
  const first = c.anchors[0];
  const fs = toScreen(app.view, first.p);
  if (c.anchors.length >= 2 && Math.hypot(fs[0] - sp[0], fs[1] - sp[1]) <= 9) {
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
      const t = k / 64, d = D.dist(D.bez(cb, t), dp);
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

function isSmooth(a) {
  const ux = a.hi[0] - a.p[0], uy = a.hi[1] - a.p[1], vx = a.ho[0] - a.p[0], vy = a.ho[1] - a.p[1];
  const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
  if (lu < 0.5 || lv < 0.5) return false;
  return (ux * vx + uy * vy) / (lu * lv) < -0.996;
}

function startHandleDrag(hit, dp) {
  const c = app.selectedCurve();
  const s = c[app.editSide];
  app.drag = { type: 'g', curveId: c.id, which: hit.which, side: app.editSide, start: dp, orig: D.clone({ g0: s.g0, g1: s.g1, t0: s.t0, t1: s.t1 }), moved: false };
}

// Touch: two pointers pinch-zoom and pan the canvas.
const pointers = new Map();
let pinch = null;

function onPointerDown(e) {
  if (e.button === 2) return;
  pointers.set(e.pointerId, local(e));
  if (pointers.size === 2) {
    // a second finger turns any gesture into a pinch; undo what the first finger started
    if (app.drag && app.drag.moved === false && app.drag.type === 'penHandle') { /* keep the point */ }
    app.drag = null;
    const [a, b] = [...pointers.values()];
    pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), c: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
    return;
  }
  if (pointers.size > 2) return;
  stage.setPointerCapture(e.pointerId);
  const sp = local(e), dp = toDoc(sp);
  if (e.button === 1 || app.tool === 'hand' || app.spaceDown) {
    app.drag = { type: 'pan', sp, tx: app.view.tx, ty: app.view.ty };
    stage.classList.add('panning');
    return;
  }
  const hit = hitTest(app, sp);
  if (app.tool === 'pen') {
    if (!app.pen && hit && hit.type === 'g') { startHandleDrag(hit, dp); return; }
    penDown(dp, sp);
    return;
  }
  if (hit && hit.type === 'g') { startHandleDrag(hit, dp); return; }
  if (hit && hit.type === 'side') { app.setEditSide(hit.side); return; }

  if (app.tool === 'direct') {
    const c = app.selectedCurve();
    if (hit && (hit.type === 'anchor' || hit.type === 'handle')) {
      if (hit.type === 'anchor' && e.altKey) { toggleSmooth(c, hit.index); app.changed(); app.commit(); return; }
      app.selAnchor = hit.index;
      const a = c.anchors[hit.index];
      app.drag = { type: hit.type, curveId: c.id, index: hit.index, which: hit.which, start: dp, orig: D.clone(a), smooth: isSmooth(a), moved: false };
      app.changed({ scene: false, inspector: false });
      return;
    }
    if (hit && hit.type === 'curve') { if (hit.curveId !== app.selId) app.select(hit.curveId); return; }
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

function onDoubleClick(e) {
  if (app.tool === 'pen' || app.tool === 'hand') return;
  const sp = local(e), dp = toDoc(sp);
  const hit = hitTest(app, sp, { curvesOnly: true });
  if (!hit) return;
  if (app.tool === 'select') {
    // like most vector editors: double-click a curve to edit its points
    app.select(hit.curveId);
    setTool('direct');
    toast('Editing points. Double-click the curve again to add a point.');
    return;
  }
  if (hit.curveId !== app.selId) app.select(hit.curveId);
  const i = insertPointNear(app.selectedCurve(), dp);
  if (i >= 0) { app.selAnchor = i; app.changed(); app.commit(); }
}

function onPointerMove(e) {
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, local(e));
  if (pinch && pointers.size >= 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a[0] - b[0], a[1] - b[1]), c = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    app.view.tx += c[0] - pinch.c[0];
    app.view.ty += c[1] - pinch.c[1];
    zoomAt(c, d / (pinch.d || 1));
    pinch = { d, c };
    return;
  }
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
    if (app.pen || prev?.curveId !== app.hover?.curveId || prev?.type !== app.hover?.type) drawOverlay(app, svg);
    return;
  }
  app.interacting();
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
    for (const s of ['left', 'right']) for (const g of ['g0', 'g1', 't0', 't1']) {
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
    const s = c[d.side], o = d.orig;
    if (d.which === 'tc') {
      s.t0 = [o.t0[0] + dx, o.t0[1] + dy];
      s.t1 = [o.t1[0] + dx, o.t1[1] + dy];
    } else {
      let p = [o[d.which][0] + dx, o[d.which][1] + dy];
      if (e.shiftKey && (d.which === 't0' || d.which === 't1')) {
        const fixed = o[d.which === 't0' ? 't1' : 't0'];
        const size = Math.max(Math.abs(p[0] - fixed[0]), Math.abs(p[1] - fixed[1]));
        p = [fixed[0] + Math.sign(p[0] - fixed[0] || 1) * size, fixed[1] + Math.sign(p[1] - fixed[1] || 1) * size];
      }
      s[d.which] = p;
    }
  }
  app.changed({ inspector: false });
}

function onPointerUp(e) {
  pointers.delete(e.pointerId);
  if (pinch) { if (pointers.size < 2) pinch = null; return; }
  const d = app.drag;
  app.drag = null;
  stage.classList.remove('panning');
  if (stage.hasPointerCapture(e.pointerId)) stage.releasePointerCapture(e.pointerId);
  if (!d || d.type === 'pan') return;
  if (d.type === 'penHandle') { app.changed(); app.commit(); return; }
  if (d.moved) { app.changed({ inspector: false }); app.commit(); }
}

// ------------------------------------------------------------------ keyboard
function onKeyDown(e) {
  const t = e.target;
  const tag = (t.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || t.isContentEditable) return;
  if (!$('modal').classList.contains('hidden') || !$('popover').classList.contains('hidden')) return; // handled by their own key handlers
  // let a focused button activate with Space or Enter
  if ((e.key === ' ' || e.key === 'Enter') && tag === 'button') return;
  const mod = e.metaKey || e.ctrlKey;
  const code = e.code;
  if (mod && code === 'KeyZ') { e.preventDefault(); e.shiftKey ? app.redo() : app.undo(); return; }
  if (mod && code === 'KeyY') { e.preventDefault(); app.redo(); return; }
  if (mod && code === 'KeyS') { e.preventDefault(); saveFile(); return; }
  if (mod && code === 'KeyO') { e.preventDefault(); openFileDialog(); return; }
  if (mod && code === 'KeyE') { e.preventDefault(); exportDialog(); return; }
  if (mod && code === 'KeyD') { e.preventDefault(); app.duplicate(); return; }
  if (mod && (code === 'Equal' || code === 'NumpadAdd')) { e.preventDefault(); zoomCenter(1.25); return; }
  if (mod && (code === 'Minus' || code === 'NumpadSubtract')) { e.preventDefault(); zoomCenter(0.8); return; }
  if (mod && code === 'Digit0') { e.preventDefault(); app.fitView(); return; }
  if (mod && code === 'Digit1') { e.preventDefault(); zoomCenter(1 / app.view.scale); return; }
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
    if (app.pen) {
      // while drawing, remove the last point placed
      c.anchors.pop();
      app.selAnchor = c.anchors.length - 1;
      if (!c.anchors.length) { app.pen = null; app.deleteSelected(); return; }
      app.changed(); app.commit();
    } else if (app.tool === 'direct' && app.selAnchor >= 0 && c.anchors.length > 2) {
      c.anchors.splice(app.selAnchor, 1);
      app.selAnchor = Math.min(app.selAnchor, c.anchors.length - 1);
      if (c.anchors.length < 3) c.closed = false;
      app.changed(); app.commit();
    } else app.deleteSelected();
    return;
  }
  if (e.key.startsWith('Arrow') && app.selId) {
    e.preventDefault();
    const step = e.shiftKey ? 10 : 1;
    const [dx, dy] = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    const c = app.selectedCurve();
    if (app.tool === 'direct' && app.selAnchor >= 0 && c.anchors[app.selAnchor]) {
      const a = c.anchors[app.selAnchor];
      for (const k of ['p', 'hi', 'ho']) { a[k][0] += dx; a[k][1] += dy; }
    } else offsetCurve(c, dx, dy);
    app.interacting();
    app.changed({ inspector: false });
    clearTimeout(onKeyDown.nudge);
    onKeyDown.nudge = setTimeout(() => app.commit(), 400);
    return;
  }
  const tool = TOOLS.find((x) => x.code === code);
  if (tool) { setTool(tool.id); return; }
  if (code === 'KeyC') { toggleCurves(); return; }
  if (code === 'KeyX' && app.selId) { const c = app.selectedCurve(); [c.left, c.right] = [c.right, c.left]; app.changed(); app.commit(); return; }
  if (e.key === '?' || (code === 'Slash' && e.shiftKey)) helpDialog();
}
function onKeyUp(e) {
  if (e.key === ' ') { app.spaceDown = false; stage.classList.remove('space'); }
}

function toggleCurves() {
  app.showCurves = !app.showCurves;
  const b = $('btnCurves');
  b.replaceChildren(icon(app.showCurves ? 'eye' : 'eyeOff', 18));
  b.classList.toggle('on', !app.showCurves);
  b.setAttribute('aria-pressed', app.showCurves ? 'false' : 'true');
  b.title = app.showCurves ? 'Hide curve outlines (C)' : 'Show curve outlines (C)';
  drawOverlay(app, svg);
}

// ------------------------------------------------------------------ popover (color picker)
let popState = null;
function closePopover({ revert = false } = {}) {
  const p = $('popover');
  if (p.classList.contains('hidden') || !popState) return;
  const st = popState;
  popState = null;
  if (revert) st.picker.revert();
  else if (st.pending) st.onChange(st.picker.value, true);
  p.classList.add('hidden');
  p.replaceChildren();
  if (st.returnFocus && document.contains(st.returnFocus)) st.returnFocus.focus();
}

app.openColor = function (anchorEl, value, onChange, { live = true } = {}) {
  closePopover();
  const p = $('popover');
  const st = { onChange, pending: false, returnFocus: anchorEl };
  st.picker = buildPicker({
    value,
    palette: () => app.doc.palette,
    onPick: (c, final) => {
      // live pickers apply every change and commit on `final`; others apply once on close
      if (live) { onChange(c, final); st.pending = !final; } else st.pending = true;
    },
    onAddToPalette: (c) => { if (!app.doc.palette.includes(c)) { app.doc.palette.push(c); app.commit(); if (!app.selectedCurve()) renderInspector(app, $('props')); } },
    onClose: () => closePopover(),
  });
  popState = st;
  p.replaceChildren(st.picker.el);
  p.classList.remove('hidden');
  // place beside the trigger, on the side with more room, without covering it
  const r = anchorEl.getBoundingClientRect();
  const pw = p.offsetWidth, ph = p.offsetHeight;
  let x = r.left + r.width / 2 > window.innerWidth / 2 ? r.left - pw - 10 : r.right + 10;
  x = Math.max(8, Math.min(window.innerWidth - pw - 8, x));
  let y = Math.max(8, Math.min(window.innerHeight - ph - 8, r.top - 8));
  p.style.left = `${x}px`;
  p.style.top = `${y}px`;
  setTimeout(() => st.picker.focus(), 0);
};

$('popover').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePopover({ revert: true }); }
  else if (e.key === 'Tab') trapFocus(e, $('popover'));
});

document.addEventListener('pointerdown', (e) => {
  const p = $('popover');
  if (!p.classList.contains('hidden') && !p.contains(e.target)) closePopover();
}, true);

function trapFocus(e, root) {
  const f = [...root.querySelectorAll('button:not(:disabled), input, select, [tabindex="0"]')].filter((x) => x.offsetParent !== null);
  if (!f.length) return;
  const first = f[0], last = f[f.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}

// ------------------------------------------------------------------ modal, toast
let modalState = null;
function openModal(title, body, actions = [], { onClose = null, locked = () => false } = {}) {
  const m = $('modal');
  const ret = document.activeElement;
  const card = h('div', { class: 'modal-card', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'modal-head' }, h('div', { class: 'modal-title' }, title),
      h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: () => closeModal() }, icon('close', 16))),
    h('div', { class: 'modal-body' }, body),
    actions.length ? h('div', { class: 'modal-foot' }, actions) : null);
  m.replaceChildren(card);
  m.classList.remove('hidden');
  modalState = { ret, onClose, locked };
  m.onpointerdown = (e) => { if (e.target === m && !locked()) closeModal(); };
  setTimeout(() => (card.querySelector('.btn.primary') || card.querySelector('button'))?.focus(), 0);
  return card;
}
function closeModal() {
  if (!modalState) return;
  const st = modalState;
  if (st.onClose && st.onClose() === false) return;
  modalState = null;
  $('modal').classList.add('hidden');
  $('modal').replaceChildren();
  if (st.ret && document.contains(st.ret)) st.ret.focus();
}
$('modal').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeModal(); }
  else if (e.key === 'Tab') trapFocus(e, $('modal'));
});

let toastTimer = null;
function toast(msg, kind = '') {
  const t = $('toast');
  t.textContent = msg;
  t.className = 'toast show ' + kind;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = 'toast'; }, kind === 'error' ? 4500 : 2600);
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
    try { await loadData(JSON.parse(await f.text()), { undoable: true }); toast(`Opened ${f.name}. ${MOD}Z goes back.`); }
    catch (e) { toast('Could not open that file: ' + e.message, 'error'); }
  };
  input.click();
}

async function loadData(data, opts = {}) {
  if (!data || data.format !== D.FORMAT || !data.doc) throw new Error('it is not a Diffusion Canvas file');
  await app.textures.loadImages(data.textures || []);
  setDoc(D.normalizeDoc(data.doc), opts);
}

// Replace the document. With undoable, the previous drawing stays one undo step away.
function setDoc(doc, { fit = true, undoable = false } = {}) {
  app.pen = null;
  app.doc = doc;
  app.selId = null;
  app.selAnchor = -1;
  if (undoable) app.history.push(JSON.stringify(app.doc));
  else app.history.reset(JSON.stringify(app.doc));
  app.changed();
  if (fit) app.fitView();
  scheduleAutosave();
}

let autosaveTimer = null;
function saveNow() {
  clearTimeout(autosaveTimer);
  try { localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(serialize())); }
  catch {
    try { localStorage.setItem(AUTOSAVE_KEY, JSON.stringify({ ...serialize(), textures: [] })); } catch { /* storage full */ }
  }
}
function scheduleAutosave() { clearTimeout(autosaveTimer); autosaveTimer = setTimeout(saveNow, 600); }

function newDialog() {
  const sizes = [['Landscape', 1200, 800], ['Square', 1000, 1000], ['Portrait', 800, 1200], ['HD', 1920, 1080]];
  const wIn = h('input', { type: 'number', class: 'num', value: '1200', min: 16, max: 8000, 'aria-label': 'Width' });
  const hIn = h('input', { type: 'number', class: 'num', value: '800', min: 16, max: 8000, 'aria-label': 'Height' });
  const presets = h('div', { class: 'preset-row' }, sizes.map(([n, pw, ph]) =>
    h('button', { class: 'chip', onclick: () => { wIn.value = pw; hIn.value = ph; } }, `${n} · ${pw}×${ph}`)));
  const body = h('div', {},
    h('p', { class: 'muted' }, `Start a new drawing. If you change your mind, ${MOD}Z brings the current drawing back.`),
    presets,
    h('div', { class: 'row' }, h('div', { class: 'row-label' }, 'Size'), h('div', { class: 'row-controls' }, wIn, h('span', { class: 'times' }, '×'), hIn)));
  openModal('New drawing', body, [
    h('button', { class: 'btn', onclick: () => { closeModal(); setDoc(exampleDoc(), { undoable: true }); } }, 'Open example'),
    h('span', { class: 'spacer' }),
    h('button', { class: 'btn', onclick: () => closeModal() }, 'Cancel'),
    h('button', { class: 'btn primary', onclick: () => {
      const doc = D.newDoc(Math.max(16, Math.min(8000, +wIn.value || 1200)), Math.max(16, Math.min(8000, +hIn.value || 800)));
      closeModal(); setDoc(doc, { undoable: true }); setTool('pen');
    } }, 'Create'),
  ]);
}

function exportDialog() {
  if (!app.gpuOk) { toast('Export needs WebGPU, which this browser does not provide.', 'error'); return; }
  if (!$('modal').classList.contains('hidden')) return;
  let scale = 1, samples = 512, rendering = false;
  const sizeLabel = h('span', { class: 'muted' });
  const updSize = () => { sizeLabel.textContent = `${Math.round(app.doc.width * scale)} × ${Math.round(app.doc.height * scale)} px`; };
  const seg = (label, opts, val, set) => {
    const wrap = h('div', { class: 'seg small', role: 'radiogroup', 'aria-label': label });
    const render = () => wrap.replaceChildren(...opts.map(([v, l]) => h('button', {
      class: 'seg-btn' + (v === val ? ' on' : ''), role: 'radio', 'aria-checked': v === val ? 'true' : 'false',
      onclick: () => { if (rendering) return; val = v; set(v); render(); updSize(); },
    }, l)));
    render();
    return wrap;
  };
  updSize();
  const fill = h('div', { class: 'progress-fill' });
  const bar = h('div', { class: 'progress hidden', role: 'progressbar', 'aria-label': 'Export progress' }, fill);
  const body = h('div', {},
    h('div', { class: 'row' }, h('div', { class: 'row-label' }, 'Scale'), h('div', { class: 'row-controls' }, seg('Scale', [[0.5, '0.5×'], [1, '1×'], [2, '2×'], [4, '4×']], scale, (v) => { scale = v; }))),
    h('div', { class: 'row' }, h('div', { class: 'row-label' }, 'Size'), h('div', { class: 'row-controls' }, sizeLabel)),
    h('div', { class: 'row' }, h('div', { class: 'row-label' }, 'Quality'), h('div', { class: 'row-controls' }, seg('Quality', [[256, 'Good'], [512, 'High'], [1024, 'Best'], [2048, 'Max']], samples, (v) => { samples = v; }))),
    h('p', { class: 'help-text' }, 'The image is rendered at full resolution on your GPU. Higher quality takes longer and has less grain.'),
    bar);
  const go = h('button', { class: 'btn primary' }, 'Export PNG');
  const cancel = h('button', { class: 'btn' }, 'Cancel');
  cancel.addEventListener('click', () => closeModal());
  go.addEventListener('click', async () => {
    rendering = true;
    go.disabled = true; go.textContent = 'Rendering…';
    bar.classList.remove('hidden');
    try {
      const img = await app.renderer.renderImage({ scale, samples, onProgress: (p) => { fill.style.width = Math.round(p * 100) + '%'; bar.setAttribute('aria-valuenow', String(Math.round(p * 100))); } });
      const c = document.createElement('canvas');
      c.width = img.width; c.height = img.height;
      c.getContext('2d').putImageData(img, 0, 0);
      rendering = false;
      c.toBlob((b) => { download(b, `${slug(app.doc.name)}.png`); closeModal(); toast('Exported PNG'); }, 'image/png');
    } catch (e) {
      rendering = false;
      if (e.message === 'cancelled') { toast('Export cancelled'); return; }
      toast(e.message, 'error');
      go.disabled = false; go.textContent = 'Export PNG';
      bar.classList.add('hidden');
    }
  });
  openModal('Export image', body, [h('span', { class: 'spacer' }), cancel, go], {
    // closing while rendering cancels the render
    onClose: () => { if (rendering) app.renderer.cancelExport(); return true; },
  });
}

function helpDialog() {
  if (!$('modal').classList.contains('hidden')) return;
  const keys = [
    ['V', 'Select and move curves'], ['A', 'Edit points and handles'], ['P', 'Pen: draw a new curve'], ['H, Space', 'Pan'],
    ['Enter, Esc', 'Finish the curve you are drawing'], ['⌫', 'Delete point or curve'],
    ['Double-click', 'Edit points / add a point'], ['Alt-click', 'Toggle smooth or corner point'],
    ['Arrows', 'Nudge (Shift: 10 px)'], ['Shift-drag', 'Lock axis / square texture'],
    ['X', 'Swap left and right sides'], ['C', 'Show or hide curve outlines'],
    [`${MOD}Z`, 'Undo'], [`${SHIFT}${MOD}Z`, 'Redo'], [`${MOD}D`, 'Duplicate curve'],
    [`${MOD}S`, 'Save file'], [`${MOD}O`, 'Open file'], [`${MOD}E`, 'Export PNG'],
    [`${MOD}0`, 'Fit to window'], [`${MOD}1`, 'Zoom to 100%'], [`${MOD}scroll`, 'Zoom'], ['?', 'This help'],
  ];
  const body = h('div', { class: 'help' },
    h('p', {}, 'Diffusion curves are vector curves that carry color on each side. The color spreads out smoothly until it meets other curves, so a few curves are enough for soft, painterly shading.'),
    h('p', {}, 'Each curve has a ', h('b', {}, 'left'), ' and a ', h('b', {}, 'right'), ' side (as you walk from its first point to its last; the L and R markers on the canvas show which is which). Each side can be a color ramp, a gradient fill, or a texture. ',
      h('b', {}, 'Influence'), ' sets how strongly a side pulls color (0 makes it a barrier), and ', h('b', {}, 'Transparency'), ' lets curves behind it show through.'),
    h('div', { class: 'keys' }, keys.map(([k, d]) => h('div', { class: 'key-row' }, h('kbd', {}, k), h('span', {}, d)))),
    h('p', { class: 'muted small' }, 'Rendering uses GPU ray tracing in your browser, after Bowers, Leahey & Wang, “A Ray Tracing Approach to Diffusion Curves”, Computer Graphics Forum 30(4), 2011. Nothing is uploaded anywhere; drawings autosave in this browser.'));
  openModal('Help', body, [h('span', { class: 'spacer' }), h('button', { class: 'btn primary', onclick: () => closeModal() }, 'Got it')]);
}

// ------------------------------------------------------------------ chrome
function iconBtn(name, title, onclick, extra = {}) {
  return h('button', { class: 'icon-btn', title, 'aria-label': title.replace(/\s*\(.*\)$/, ''), onclick, ...extra }, icon(name, 18));
}

function buildChrome() {
  const docName = h('input', { id: 'docName', class: 'doc-name', value: app.doc.name, spellcheck: 'false', 'aria-label': 'Drawing name' });
  docName.addEventListener('change', () => { app.doc.name = docName.value.trim() || 'Untitled'; app.commit(); });
  docName.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') docName.blur(); e.stopPropagation(); });

  $('topbar').replaceChildren(
    h('div', { class: 'brand' }, h('span', { class: 'logo', 'aria-hidden': 'true' }), h('span', { class: 'brand-name' }, 'Diffusion Canvas')),
    h('div', { class: 'top-group' },
      iconBtn('file', 'New drawing', newDialog),
      iconBtn('open', `Open file (${MOD}O)`, openFileDialog),
      iconBtn('save', `Save file (${MOD}S)`, saveFile)),
    h('div', { class: 'top-sep' }),
    h('div', { class: 'top-group' },
      iconBtn('undo', `Undo (${MOD}Z)`, () => app.undo(), { id: 'btnUndo' }),
      iconBtn('redo', `Redo (${SHIFT}${MOD}Z)`, () => app.redo(), { id: 'btnRedo' })),
    h('div', { class: 'top-center' }, docName),
    h('div', { class: 'top-group' },
      iconBtn('zoomOut', `Zoom out (${MOD}−)`, () => zoomCenter(0.8), { class: 'icon-btn zoom-btn' }),
      h('button', { class: 'zoom-label', id: 'zoomLabel', title: `Fit to window (${MOD}0)`, 'aria-label': 'Zoom level. Click to fit to window', onclick: () => app.fitView() }, '100%'),
      iconBtn('zoomIn', `Zoom in (${MOD}+)`, () => zoomCenter(1.25), { class: 'icon-btn zoom-btn' }),
      iconBtn('eye', 'Hide curve outlines (C)', toggleCurves, { id: 'btnCurves', 'aria-pressed': 'false' })),
    h('div', { class: 'top-sep' }),
    iconBtn('help', 'Help and shortcuts (?)', helpDialog),
    iconBtn('sliders', 'Properties', () => document.body.classList.toggle('insp-open'), { id: 'btnInspector', class: 'icon-btn insp-toggle' }),
    h('button', { class: 'btn primary export-btn', onclick: exportDialog, title: `Export PNG (${MOD}E)`, 'aria-label': 'Export PNG' }, icon('image', 16), h('span', {}, 'Export')));

  $('toolbar').replaceChildren(...TOOLS.map((t) =>
    h('button', { class: 'tool-btn', 'data-tool': t.id, title: `${t.label} (${t.key})`, 'aria-label': t.label, 'aria-pressed': 'false', onclick: () => setTool(t.id) }, icon(t.icon, 20))),
    h('div', { class: 'tool-sep' }), h('div', { id: 'newColors', class: 'new-colors' }));
  renderNewColors();
}

function renderNewColors() {
  const wrap = $('newColors');
  const chip = (i, label, letter) => {
    const b = h('button', { class: 'nc-chip nc-' + i, style: { background: app.newColors[i] }, title: `${label} color for new curves`, 'aria-label': `${label} color for new curves: ${app.newColors[i]}` }, h('span', { 'aria-hidden': 'true' }, letter));
    b.addEventListener('click', () => app.openColor(b, app.newColors[i], (c) => { app.newColors[i] = c; b.style.background = c; b.setAttribute('aria-label', `${label} color for new curves: ${c}`); }));
    return b;
  };
  wrap.replaceChildren(
    h('div', { class: 'nc-stack' }, chip(1, 'Right side', 'R'), chip(0, 'Left side', 'L')),
    h('button', { class: 'icon-btn tiny', title: 'Swap new-curve colors', 'aria-label': 'Swap new-curve colors', onclick: () => { app.newColors.reverse(); renderNewColors(); } }, icon('swap', 14)),
    h('div', { class: 'nc-label', title: 'Colors for new curves' }, 'New'));
}

function updateChrome() {
  const u = $('btnUndo'), r = $('btnRedo');
  if (u) u.disabled = !app.history.canUndo;
  if (r) r.disabled = !app.history.canRedo;
  const dn = $('docName');
  if (dn && document.activeElement !== dn) dn.value = app.doc.name;
  $('emptyHint').classList.toggle('hidden', app.doc.curves.length > 0);
  document.title = `${app.doc.name} · Diffusion Canvas`;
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

  app.renderer.onStats = ({ samples, max, raysPerSec, done, preview }) => {
    const el = $('stSamples');
    el.textContent = !app.doc.curves.length ? '' : preview ? 'Preview' : done ? `Done · ${samples} rays/px` : `Refining · ${samples}/${max}`;
    el.classList.toggle('busy', !done);
    $('stSpeed').textContent = fmtRays(raysPerSec);
  };
  app.renderer.onError = (msg) => {
    $('noGpu').classList.remove('hidden');
    $('noGpuMsg').textContent = msg;
    $('noGpuHelp').classList.add('hidden');
    $('btnReload').classList.remove('hidden');
  };
  $('btnReload').addEventListener('click', () => { saveNow(); location.reload(); });
  app.gpuOk = await app.renderer.init();
  if (!app.gpuOk) {
    $('noGpu').classList.remove('hidden');
    $('noGpuMsg').textContent = app.renderer.error;
  }

  let loaded = false;
  try {
    const saved = JSON.parse(localStorage.getItem(AUTOSAVE_KEY) || 'null');
    if (saved) { await loadData(saved); loaded = true; }
  } catch { /* ignore a broken autosave */ }
  if (!loaded) setDoc(exampleDoc());
  app.textures.warmUp();

  setTool('select');
  app.fitView();
  new ResizeObserver(() => drawOverlay(app, svg)).observe(stage);

  stage.addEventListener('pointerdown', onPointerDown);
  stage.addEventListener('pointermove', onPointerMove);
  stage.addEventListener('pointerup', onPointerUp);
  stage.addEventListener('pointercancel', onPointerUp);
  stage.addEventListener('dblclick', onDoubleClick);
  stage.addEventListener('pointerleave', () => { if (!app.drag) { app.cursorDoc = null; app.hover = null; drawOverlay(app, svg); $('stCursor').textContent = ''; } });
  stage.addEventListener('contextmenu', (e) => e.preventDefault());
  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    const sp = local(e);
    const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? stage.clientHeight : 1;
    if (e.ctrlKey || e.metaKey) zoomAt(sp, Math.exp(-e.deltaY * k * 0.01));
    else { app.view.tx -= e.deltaX * k; app.view.ty -= e.deltaY * k; app.interacting(); viewChanged(); }
  }, { passive: false });
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', () => { app.spaceDown = false; stage.classList.remove('space'); });
  window.addEventListener('pagehide', saveNow);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveNow(); });
  window.__app = app;
}

boot();
