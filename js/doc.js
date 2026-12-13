// Document model: curves made of cubic Bézier anchors, each with a left and a right side shader.
// "Left" means the side on your left as you walk along the curve from its first to its last anchor.

export const FORMAT = 'diffusion-curves-canvas';
export const VERSION = 1;

export const DEFAULT_PALETTE = [
  '#1d2130', '#5b6170', '#a7adba', '#ffffff', '#f6e7cf', '#e9c46a',
  '#ffd166', '#f4a261', '#e76f51', '#d62839', '#9d0208', '#7b2cbf',
  '#5a4fcf', '#3b6cff', '#4cc9f0', '#2a9d8f', '#52b788', '#2d6a4f',
  '#8ab17d', '#b5838d', '#6d4c41', '#3d405b', '#81b29a', '#f2cc8f',
];

export const uid = () => Math.random().toString(36).slice(2, 10);
export const clone = (o) => JSON.parse(JSON.stringify(o));
export const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const lerp2 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

export function makeSide(c0 = '#888888', c1 = c0) {
  // g0/g1: gradient handles; t0/t1: texture frame corners (kept separately so switching kinds loses nothing)
  return { kind: 'color', c0, c1, gradType: 'linear', g0: null, g1: null, t0: null, t1: null, texture: 'preset:wood', tint: '#ffffff', weight: 1, alpha: 0 };
}

// Which handle pair a side shows on the canvas, if any.
export function handleKeys(side) {
  if (side.kind === 'gradient') return ['g0', 'g1'];
  if (side.kind === 'texture') return ['t0', 't1'];
  return null;
}

export function makeAnchor(x, y, hi = null, ho = null) {
  return { p: [x, y], hi: hi ? [...hi] : [x, y], ho: ho ? [...ho] : [x, y] };
}

export function makeCurve(anchors, left, right, name = 'Curve') {
  return { id: uid(), name, closed: false, visible: true, anchors, left, right };
}

export function newDoc(width = 1200, height = 800) {
  return { version: VERSION, name: 'Untitled', width, height, background: '#ffffff', falloff: 1, curves: [], palette: [...DEFAULT_PALETTE] };
}

// Fill in any missing fields (files from older versions or hand-edited JSON).
export function normalizeDoc(d) {
  const base = newDoc();
  const doc = { ...base, ...d };
  doc.palette = Array.isArray(d.palette) && d.palette.length ? d.palette : base.palette;
  doc.curves = (d.curves || []).map((c) => ({
    id: c.id || uid(), name: c.name || 'Curve', closed: !!c.closed, visible: c.visible !== false,
    anchors: (c.anchors || []).map((a) => ({ p: [...a.p], hi: [...(a.hi || a.p)], ho: [...(a.ho || a.p)] })),
    left: migrateSide({ ...makeSide(), ...(c.left || {}) }),
    right: migrateSide({ ...makeSide(), ...(c.right || {}) }),
  }));
  return doc;
}

function migrateSide(s) {
  if (s.kind === 'texture' && !s.t0 && s.g0) { s.t0 = s.g0; s.t1 = s.g1; s.g0 = s.g1 = null; }
  return s;
}

export function cubics(curve) {
  const A = curve.anchors, n = A.length, out = [];
  if (n < 2) return out;
  const m = curve.closed ? n : n - 1;
  for (let i = 0; i < m; i++) {
    const a = A[i], b = A[(i + 1) % n];
    out.push([a.p, a.ho, b.hi, b.p]);
  }
  return out;
}

export function bez(c, t) {
  const u = 1 - t, b0 = u * u * u, b1 = 3 * u * u * t, b2 = 3 * u * t * t, b3 = t * t * t;
  return [b0 * c[0][0] + b1 * c[1][0] + b2 * c[2][0] + b3 * c[3][0],
          b0 * c[0][1] + b1 * c[1][1] + b2 * c[2][1] + b3 * c[3][1]];
}

// Split a cubic at t (de Casteljau). Returns the new middle anchor and updated neighbor handles.
export function splitCubic(c, t) {
  const p01 = lerp2(c[0], c[1], t), p12 = lerp2(c[1], c[2], t), p23 = lerp2(c[2], c[3], t);
  const p012 = lerp2(p01, p12, t), p123 = lerp2(p12, p23, t), p = lerp2(p012, p123, t);
  return { aHo: p01, mid: { p, hi: p012, ho: p123 }, bHi: p23 };
}

// Polyline approximation with arc-length parameter t in [0, 1] at each point.
export function flatten(curve) {
  const pts = [];
  const cs = cubics(curve);
  cs.forEach((c) => {
    const len = dist(c[0], c[1]) + dist(c[1], c[2]) + dist(c[2], c[3]);
    const n = Math.max(2, Math.min(64, Math.ceil(len / 6)));
    for (let i = pts.length ? 1 : 0; i <= n; i++) pts.push(bez(c, i / n));
  });
  const ts = new Float32Array(pts.length);
  let L = 0;
  for (let i = 1; i < pts.length; i++) { L += dist(pts[i - 1], pts[i]); ts[i] = L; }
  if (L > 0) for (let i = 0; i < ts.length; i++) ts[i] /= L;
  return { pts, ts, length: L };
}

export function curveBounds(curve) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const a of curve.anchors) for (const p of [a.p, a.hi, a.ho]) {
    x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]);
  }
  if (!isFinite(x0)) return [0, 0, 1, 1];
  return [x0, y0, x1, y1];
}

// Default handle positions when a side first becomes a gradient or a texture.
// They are placed away from the curve's anchors so both stay easy to grab.
export function defaultHandles(curve, kind, gradType, doc) {
  const A = curve.anchors.map((a) => a.p);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of A) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
  if (!isFinite(x0)) { x0 = y0 = 0; x1 = doc.width; y1 = doc.height; }
  const w = Math.max(60, x1 - x0), h = Math.max(60, y1 - y0);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  if (kind === 'gradient') {
    if (gradType === 'linear') return [[cx - w * 0.35, cy + h * 0.12], [cx + w * 0.35, cy + h * 0.12]];
    const r = Math.max(w, h) / 2 * 0.75;
    return [[cx, cy], [cx + r * Math.SQRT1_2, cy - r * Math.SQRT1_2]];
  }
  const s = Math.round(Math.min(doc.width, doc.height) / 3);
  return [[cx - s / 2, cy - s / 2], [cx + s / 2, cy + s / 2]];
}

// Give a side its handles for its current kind if it has none yet.
export function ensureHandles(curve, side, doc) {
  const k = handleKeys(side);
  if (!k || (side[k[0]] && side[k[1]])) return;
  [side[k[0]], side[k[1]]] = defaultHandles(curve, side.kind, side.gradType, doc);
}

export function hexToRgb(hex) {
  let h = String(hex || '#000000').replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h.slice(0, 6), 16) || 0;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function normalizeHex(s) {
  let h = String(s || '').trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(h)) h = h.split('').map((c) => c + c).join('');
  return /^[0-9a-f]{6}$/i.test(h) ? '#' + h.toLowerCase() : null;
}

// Representative color of a side, for UI markers.
export function sideColor(side) {
  if (side.kind === 'texture') return side.tint || '#ffffff';
  return side.c0;
}

const GRAD = { linear: 0, radial: 1, angular: 2 };

function packSide(f, u, o, s, layerOf) {
  const kind = s.kind === 'gradient' ? 1 : s.kind === 'texture' ? 2 : 0;
  const c0 = hexToRgb(kind === 2 ? s.tint : s.c0), c1 = hexToRgb(s.c1 ?? s.c0);
  f[o] = c0[0]; f[o + 1] = c0[1]; f[o + 2] = c0[2]; f[o + 3] = 1;
  f[o + 4] = c1[0]; f[o + 5] = c1[1]; f[o + 6] = c1[2]; f[o + 7] = 1;
  const g0 = (kind === 2 ? s.t0 : s.g0) || [0, 0], g1 = (kind === 2 ? s.t1 : s.g1) || [100, 100];
  f[o + 8] = g0[0]; f[o + 9] = g0[1]; f[o + 10] = g1[0]; f[o + 11] = g1[1];
  u[o + 12] = kind;
  u[o + 13] = kind === 1 ? (GRAD[s.gradType] ?? 0) : kind === 2 ? (layerOf(s.texture) ?? 0) : 0;
  f[o + 14] = Math.max(0, s.weight ?? 1);
  f[o + 15] = Math.min(1, Math.max(0, s.alpha ?? 0));
}

// Uniform grid with about 4 cells per segment (2√N × 2√N, as in the 2011 paper), covering the
// artboard and every curve, so curves that extend past the artboard keep their influence.
export function buildGrid(sf, n, artW, artH) {
  let X0 = 0, Y0 = 0, X1 = artW, Y1 = artH;
  for (let s = 0; s < n; s++) {
    const o = s * 8;
    X0 = Math.min(X0, sf[o], sf[o + 2]); X1 = Math.max(X1, sf[o], sf[o + 2]);
    Y0 = Math.min(Y0, sf[o + 1], sf[o + 3]); Y1 = Math.max(Y1, sf[o + 1], sf[o + 3]);
  }
  X0 -= 1; Y0 -= 1; X1 += 1; Y1 += 1;
  const W = X1 - X0, H = Y1 - Y0;
  const cells = Math.max(1, Math.min(1 << 20, 4 * n));
  const gw = Math.min(2048, Math.max(1, Math.round(Math.sqrt((cells * W) / H))));
  const gh = Math.min(2048, Math.max(1, Math.round(cells / gw)));
  const cw = W / gw, ch = H / gh;
  const cx = (v) => Math.min(gw - 1, Math.max(0, Math.floor((v - X0) / cw)));
  const cy = (v) => Math.min(gh - 1, Math.max(0, Math.floor((v - Y0) / ch)));
  const counts = new Uint32Array(gw * gh);
  const range = (s) => {
    const o = s * 8;
    return [cx(Math.min(sf[o], sf[o + 2])), cx(Math.max(sf[o], sf[o + 2])), cy(Math.min(sf[o + 1], sf[o + 3])), cy(Math.max(sf[o + 1], sf[o + 3]))];
  };
  let total = 0;
  for (let s = 0; s < n; s++) {
    const [x0, x1, y0, y1] = range(s);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { counts[y * gw + x]++; total++; }
  }
  const start = new Uint32Array(gw * gh + 1);
  for (let c = 0; c < gw * gh; c++) start[c + 1] = start[c] + counts[c];
  const fill = start.slice(0, gw * gh);
  const items = new Uint32Array(Math.max(1, total));
  for (let s = 0; s < n; s++) {
    const [x0, x1, y0, y1] = range(s);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) items[fill[y * gw + x]++] = s;
  }
  return { gw, gh, start, items, rect: [X0, Y0, X1, Y1] };
}

// Pack the document for the GPU.
export function compileScene(doc, layerOf) {
  const flats = new Map();
  const visible = [];
  let segCount = 0;
  for (const c of doc.curves) {
    const f = flatten(c);
    flats.set(c.id, f);
    if (c.visible !== false && f.pts.length > 1) { visible.push(c); segCount += f.pts.length - 1; }
  }
  const segBuf = new ArrayBuffer(Math.max(32, segCount * 32));
  const sf = new Float32Array(segBuf), su = new Uint32Array(segBuf);
  const curveBuf = new ArrayBuffer(Math.max(128, visible.length * 128));
  const cf = new Float32Array(curveBuf), cu = new Uint32Array(curveBuf);
  let k = 0, anyAlpha = false;
  visible.forEach((c, ci) => {
    const { pts, ts } = flats.get(c.id);
    for (let i = 0; i + 1 < pts.length; i++, k++) {
      const o = k * 8;
      sf[o] = pts[i][0]; sf[o + 1] = pts[i][1]; sf[o + 2] = pts[i + 1][0]; sf[o + 3] = pts[i + 1][1];
      sf[o + 4] = ts[i]; sf[o + 5] = ts[i + 1]; su[o + 6] = ci;
    }
    packSide(cf, cu, ci * 32, c.left, layerOf);
    packSide(cf, cu, ci * 32 + 16, c.right, layerOf);
    if ((c.left.alpha || 0) > 0 || (c.right.alpha || 0) > 0) anyAlpha = true;
  });
  const grid = buildGrid(sf, segCount, doc.width, doc.height);
  return { segBuf, segCount, curveBuf, curveCount: visible.length, grid, flats, maxHits: anyAlpha ? 6 : 1 };
}

export class History {
  constructor(limit = 200) { this.stack = []; this.i = -1; this.limit = limit; }
  reset(snap) { this.stack = [snap]; this.i = 0; }
  push(snap) {
    if (this.stack[this.i] === snap) return false;
    this.stack.length = this.i + 1;
    this.stack.push(snap);
    if (this.stack.length > this.limit) this.stack.shift();
    this.i = this.stack.length - 1;
    return true;
  }
  undo() { return this.i > 0 ? this.stack[--this.i] : null; }
  redo() { return this.i < this.stack.length - 1 ? this.stack[++this.i] : null; }
  get canUndo() { return this.i > 0; }
  get canRedo() { return this.i < this.stack.length - 1; }
}
