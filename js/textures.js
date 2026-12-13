// Texture library: tileable procedural presets plus images the user uploads.
// Every texture is a 512×512 canvas, uploaded as one layer of a GPU texture array.
import { MAX_LAYERS, TEX_SIZE } from './renderer.js';

const S = TEX_SIZE;

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Periodic value noise, so that every preset tiles seamlessly.
function makeNoise(seed) {
  const rand = mulberry32(seed);
  const N = 256;
  const lat = new Float32Array(N * N).map(() => rand());
  const noise = (x, y, period) => {
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
    const g = (i, j) => lat[((((yi + j) % period) + period) % period) * N + ((((xi + i) % period) + period) % period)];
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const a = g(0, 0) + (g(1, 0) - g(0, 0)) * sx, b = g(0, 1) + (g(1, 1) - g(0, 1)) * sx;
    return a + (b - a) * sy;
  };
  const fbm = (u, v, base = 4, oct = 4) => {
    let s = 0, amp = 0.5, tot = 0, p = base;
    for (let o = 0; o < oct; o++) { s += amp * noise(u * p, v * p, p); tot += amp; amp *= 0.5; p *= 2; }
    return s / tot;
  };
  return { noise, fbm };
}

function pixelPreset(fn, seed) {
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(S, S);
  const nz = makeNoise(seed);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const [r, g, b] = fn(x / S, y / S, nz);
    const o = (y * S + x) * 4;
    img.data[o] = r; img.data[o + 1] = g; img.data[o + 2] = b; img.data[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

const mix3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const TAU = Math.PI * 2;

const GENERATORS = {
  wood: () => pixelPreset((u, v, { fbm, noise }) => {
    const n = fbm(u, v, 4, 4);
    const ring = 0.5 + 0.5 * Math.sin(TAU * (u * 9 + n * 2.5));
    const grain = noise(u * 128, v * 8, 128);
    return mix3([226, 186, 136], [138, 88, 46], Math.pow(ring, 2.2) * 0.8 + grain * 0.2);
  }, 7),
  marble: () => pixelPreset((u, v, { fbm }) => {
    const n = fbm(u, v, 4, 5);
    const s = Math.sin(TAU * (u + 2 * v) + n * 9);
    const vein = Math.pow(1 - Math.abs(s), 7);
    const base = 236 + fbm(u, v, 16, 3) * 14;
    return [base - vein * 120, base - vein * 118, base - vein * 104];
  }, 11),
  linen: () => pixelPreset((u, v, { noise, fbm }) => {
    const wx = 0.5 + 0.5 * Math.sin(TAU * 96 * u + noise(u * 32, v * 32, 32) * 2);
    const wy = 0.5 + 0.5 * Math.sin(TAU * 96 * v + noise(u * 32 + 7, v * 32, 32) * 2);
    const t = 0.82 + 0.1 * (wx * 0.5 + wy * 0.5) + 0.08 * fbm(u, v, 8, 3);
    return [236 * t, 226 * t, 204 * t];
  }, 3),
  paper: () => pixelPreset((u, v, { fbm, noise }) => {
    const t = 0.93 + 0.05 * fbm(u, v, 16, 4) + 0.03 * noise(u * 256, v * 256, 256);
    return [250 * t, 245 * t, 233 * t];
  }, 5),
  stripes: () => pixelPreset((u, v) => {
    const t = 0.5 + 0.5 * Math.sin(TAU * 8 * (u + v));
    const s = Math.min(1, Math.max(0, (t - 0.5) * 6 + 0.5));
    return mix3([255, 255, 255], [150, 150, 150], s);
  }, 1),
  checker: () => pixelPreset((u, v) => {
    const c = (Math.floor(u * 8) + Math.floor(v * 8)) % 2;
    return c ? [255, 255, 255] : [200, 200, 200];
  }, 1),
  dots: () => pixelPreset((u, v) => {
    const fx = (u * 8) % 1 - 0.5, fy = (v * 8) % 1 - 0.5;
    const r = Math.hypot(fx, fy);
    const t = Math.min(1, Math.max(0, (0.3 - r) * 40 + 0.5));
    return mix3([255, 255, 255], [110, 110, 120], t);
  }, 1),
  brush: () => {
    const c = document.createElement('canvas');
    c.width = c.height = S;
    const ctx = c.getContext('2d');
    const rand = mulberry32(42);
    ctx.fillStyle = '#e9e3d6';
    ctx.fillRect(0, 0, S, S);
    ctx.lineCap = 'round';
    for (let i = 0; i < 900; i++) {
      const x = rand() * S, y = rand() * S, a = rand() * Math.PI, len = 14 + rand() * 36;
      const l = 55 + rand() * 40;
      ctx.strokeStyle = `hsla(${30 + rand() * 40}, ${15 + rand() * 25}%, ${l}%, ${0.25 + rand() * 0.35})`;
      ctx.lineWidth = 4 + rand() * 10;
      for (const ox of [-S, 0, S]) for (const oy of [-S, 0, S]) {
        ctx.beginPath();
        ctx.moveTo(x + ox, y + oy);
        ctx.lineTo(x + ox + Math.cos(a) * len, y + oy + Math.sin(a) * len);
        ctx.stroke();
      }
    }
    return c;
  },
};

export const PRESETS = [
  ['wood', 'Wood'], ['marble', 'Marble'], ['linen', 'Linen'], ['paper', 'Paper'],
  ['brush', 'Brush'], ['stripes', 'Stripes'], ['checker', 'Checker'], ['dots', 'Dots'],
];

function thumbOf(canvas) {
  const t = document.createElement('canvas');
  t.width = t.height = 96;
  t.getContext('2d').drawImage(canvas, 0, 0, 96, 96);
  return t.toDataURL();
}

function coverCanvas(source) {
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const ctx = c.getContext('2d');
  const sw = source.width, sh = source.height, s = Math.max(S / sw, S / sh);
  ctx.drawImage(source, (S - sw * s) / 2, (S - sh * s) / 2, sw * s, sh * s);
  return c;
}

function loadImage(src) {
  return new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = () => rej(new Error('Could not read that image.'));
    im.src = src;
  });
}

export class TextureLibrary {
  constructor() {
    // Presets are generated lazily (on first use) so startup stays fast.
    this.entries = PRESETS.map(([id, name]) => ({
      id: 'preset:' + id, name, kind: 'preset', _canvas: null, _thumb: null,
      get canvas() { return this._canvas || (this._canvas = GENERATORS[id]()); },
      get thumb() { return this._thumb || (this._thumb = thumbOf(this.canvas)); },
    }));
    this.version = 1;
  }

  // Generate the remaining presets in idle time.
  warmUp() {
    const todo = this.entries.filter((e) => e.kind === 'preset' && !e._thumb);
    const step = (deadline) => {
      while (todo.length && (!deadline || deadline.timeRemaining() > 8)) void todo.shift().thumb;
      if (todo.length) idle(step);
    };
    const idle = (fn) => (window.requestIdleCallback ? requestIdleCallback(fn, { timeout: 2000 }) : setTimeout(() => fn(null), 60));
    idle(step);
  }

  get full() { return this.entries.length >= MAX_LAYERS; }
  get(id) { return this.entries.find((e) => e.id === id) || null; }
  layerOf(id) { const i = this.entries.findIndex((e) => e.id === id); return i < 0 ? 0 : i; }

  async addImage(file) {
    if (this.full) throw new Error(`You can use up to ${MAX_LAYERS} textures. Remove an uploaded one first.`);
    const url = URL.createObjectURL(file);
    try {
      const im = await loadImage(url);
      const canvas = coverCanvas(im);
      const entry = {
        id: 'img:' + Math.random().toString(36).slice(2, 10),
        name: (file.name || 'Image').replace(/\.[^.]+$/, '').slice(0, 24),
        kind: 'image', canvas, thumb: thumbOf(canvas), dataURL: canvas.toDataURL('image/jpeg', 0.9),
      };
      this.entries.push(entry);
      this.version++;
      return entry;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  remove(id) {
    const i = this.entries.findIndex((e) => e.id === id && e.kind === 'image');
    if (i >= 0) { this.entries.splice(i, 1); this.version++; }
  }

  serialize() {
    return this.entries.filter((e) => e.kind === 'image').map(({ id, name, dataURL }) => ({ id, name, dataURL }));
  }

  async loadImages(list) {
    this.entries = this.entries.filter((e) => e.kind === 'preset');
    for (const t of list || []) {
      if (this.full) break;
      try {
        const im = await loadImage(t.dataURL);
        const canvas = coverCanvas(im);
        this.entries.push({ id: t.id, name: t.name || 'Image', kind: 'image', canvas, thumb: thumbOf(canvas), dataURL: t.dataURL });
      } catch { /* skip unreadable images */ }
    }
    this.version++;
  }
}
