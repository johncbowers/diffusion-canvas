// Color picker popover: saturation/value area, hue slider, hex field, eyedropper,
// revert-to-original, and the document palette.
import { h, icon } from './dom.js';
import { normalizeHex } from './doc.js';

export function hexToHsv(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let hue = 0;
  if (d) {
    if (max === r) hue = ((g - b) / d) % 6;
    else if (max === g) hue = (b - r) / d + 2;
    else hue = (r - g) / d + 4;
    hue *= 60;
    if (hue < 0) hue += 360;
  }
  return [hue, max ? d / max : 0, max];
}

export function hsvToHex(hue, s, v) {
  const f = (n) => {
    const k = (n + hue / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return '#' + [f(5), f(3), f(1)].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('');
}

function dragOn(el, onMove) {
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const r = el.getBoundingClientRect();
      onMove(Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height)), ev.type === 'pointerup');
    };
    move(e);
    const up = (ev) => { move(ev); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  });
}

// Builds the picker UI. onPick(hex, final) is called for every change; `final` marks
// the end of a drag or a discrete choice. Returns { el, focus }.
export function buildPicker({ value, palette, onPick, onAddToPalette, onClose }) {
  const original = normalizeHex(value) || '#000000';
  let current = original;
  let [hue, sat, val] = hexToHsv(current);

  const svThumb = h('span', { class: 'sv-thumb' });
  const sv = h('div', { class: 'sv', role: 'slider', tabindex: '0', 'aria-label': 'Saturation and brightness', 'data-k': 'cp-sv' }, svThumb);
  const hueThumb = h('span', { class: 'hue-thumb' });
  const hueBar = h('div', { class: 'hue', role: 'slider', tabindex: '0', 'aria-label': 'Hue', 'aria-valuemin': '0', 'aria-valuemax': '360' }, hueThumb);
  const hex = h('input', { class: 'hex-input', value: current, spellcheck: 'false', maxlength: '7', 'aria-label': 'Hex color' });
  const before = h('button', { class: 'cmp-old', title: 'Revert to the original color', 'aria-label': 'Revert to the original color', style: { background: original } });
  const after = h('span', { class: 'cmp-new', style: { background: current } });

  const paint = ({ skipHex = false } = {}) => {
    sv.style.background = `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, ${hsvToHex(hue, 1, 1)})`;
    svThumb.style.left = `${sat * 100}%`;
    svThumb.style.top = `${(1 - val) * 100}%`;
    svThumb.style.background = current;
    hueThumb.style.left = `${(hue / 360) * 100}%`;
    hueBar.setAttribute('aria-valuenow', String(Math.round(hue)));
    after.style.background = current;
    if (!skipHex) hex.value = current;
  };
  const setHex = (c, final, opts = {}) => {
    current = c;
    if (!opts.keepHsv) [hue, sat, val] = hexToHsv(c);
    paint(opts);
    onPick(c, final);
  };
  const fromHsv = (final) => setHex(hsvToHex(hue, sat, val), final, { keepHsv: true });

  dragOn(sv, (x, y, end) => { sat = x; val = 1 - y; fromHsv(end); });
  dragOn(hueBar, (x, _y, end) => { hue = x * 359.9; fromHsv(end); });
  sv.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 0.1 : 0.02;
    const map = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    if (!map[e.key]) return;
    e.preventDefault(); e.stopPropagation();
    sat = Math.min(1, Math.max(0, sat + map[e.key][0]));
    val = Math.min(1, Math.max(0, val + map[e.key][1]));
    fromHsv(true);
  });
  hueBar.addEventListener('keydown', (e) => {
    const d = { ArrowLeft: -1, ArrowRight: 1, ArrowDown: -1, ArrowUp: 1 }[e.key];
    if (!d) return;
    e.preventDefault(); e.stopPropagation();
    hue = (hue + d * (e.shiftKey ? 15 : 3) + 360) % 360;
    fromHsv(true);
  });

  // Only a full 6-digit value applies while typing; never rewrite the field under the cursor.
  hex.addEventListener('input', () => {
    const t = hex.value.trim().replace(/^#?/, '');
    if (/^[0-9a-f]{6}$/i.test(t)) setHex('#' + t.toLowerCase(), false, { skipHex: true });
  });
  const commitHex = () => {
    const c = normalizeHex(hex.value);
    if (c) setHex(c, true); else hex.value = current;
  };
  hex.addEventListener('blur', commitHex);
  hex.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { commitHex(); onClose(); }
    else if (e.key === 'Escape') { e.preventDefault(); revert(); onClose(); }
    e.stopPropagation();
  });

  const revert = () => { if (current !== original) setHex(original, true); };
  before.addEventListener('click', revert);

  const tools = [];
  if (window.EyeDropper) {
    const eye = h('button', { class: 'icon-btn tiny', title: 'Pick a color from the screen', 'aria-label': 'Pick a color from the screen' }, icon('dropper', 15));
    eye.addEventListener('click', async () => {
      try { const r = await new window.EyeDropper().open(); setHex(normalizeHex(r.sRGBHex) || current, true); } catch { /* cancelled */ }
    });
    tools.push(eye);
  }

  const pal = h('div', { class: 'palette small' });
  const renderPal = () => pal.replaceChildren(...palette().map((c) =>
    h('button', { class: 'pal', style: { background: c }, title: c, 'aria-label': c, onclick: () => { setHex(c, true); onClose(); } })));
  renderPal();
  const add = h('button', { class: 'text-btn', onclick: () => { onAddToPalette(current); renderPal(); } }, '+ Add to palette');

  paint();
  const el = h('div', { class: 'picker' },
    sv, hueBar,
    h('div', { class: 'pop-row' }, h('div', { class: 'cmp' }, before, after), hex, ...tools),
    h('div', { class: 'pop-label' }, 'Palette'),
    pal,
    h('div', { class: 'pop-foot' }, add));
  return { el, focus: () => hex.focus(), revert, get changed() { return current !== original; }, get value() { return current; } };
}
