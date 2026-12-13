// Right-hand inspector: document settings, or the selected curve's side shaders
// (color ramp, gradient builder, texture builder), weight and transparency.
// The curve list lives in its own pinned panel below (renderLayers).
import { h, icon } from './dom.js';
import { ensureHandles, sideColor } from './doc.js';

const section = (title, action, ...children) =>
  h('section', { class: 'panel-section' },
    title ? h('div', { class: 'section-head' }, h('div', { class: 'section-title' }, title), action || null) : null,
    ...children);

const row = (label, ...controls) =>
  h('div', { class: 'row' }, h('div', { class: 'row-label' }, label), h('div', { class: 'row-controls' }, ...controls));

// Single-choice button group (radio semantics).
function segmented(key, label, options, value, onSelect, cls = '') {
  return h('div', { class: 'seg ' + cls, role: 'radiogroup', 'aria-label': label },
    options.map(([v, text, ic]) => h('button', {
      class: 'seg-btn' + (v === value ? ' on' : ''), role: 'radio', 'aria-checked': v === value ? 'true' : 'false',
      'data-k': `${key}:${v}`, onclick: () => { if (v !== value) onSelect(v); },
    }, ic ? icon(ic, 15) : null, text)));
}

function swatch(app, key, label, get, set, title) {
  const hex = h('span', { class: 'swatch-hex' }, get());
  const chip = h('span', { class: 'swatch-chip', style: { background: get() } });
  const btn = h('button', { class: 'swatch', title: title || 'Choose color', 'aria-label': `${label}: ${get()}`, 'data-k': key }, chip, hex);
  btn.addEventListener('click', () => app.openColor(btn, get(), (c, final) => {
    set(c);
    chip.style.background = c;
    hex.textContent = c;
    btn.setAttribute('aria-label', `${label}: ${c}`);
    app.interacting();
    app.changed({ inspector: false });
    if (final) app.commit();
  }));
  return btn;
}

function slider(app, key, label, { min, max, step, value, format, onInput }) {
  const out = h('span', { class: 'slider-value', 'aria-hidden': 'true' }, format(value));
  const input = h('input', { type: 'range', min, max, step, value: String(value), class: 'slider', 'aria-label': label, 'aria-valuetext': format(value), 'data-k': key });
  input.addEventListener('input', () => {
    const v = +input.value;
    out.textContent = format(v);
    input.setAttribute('aria-valuetext', format(v));
    onInput(v);
    app.interacting();
    app.changed({ inspector: false });
  });
  input.addEventListener('change', () => app.commit());
  return h('div', { class: 'slider-wrap' }, input, out);
}

function numberField(key, label, value, onCommit, attrs = {}) {
  const el = h('input', { type: 'number', class: 'num', value: String(value), 'aria-label': label, 'data-k': key, ...attrs });
  el.addEventListener('change', () => { const v = +el.value; if (Number.isFinite(v)) onCommit(v); });
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter') el.blur(); });
  return el;
}

const help = (text) => h('div', { class: 'help-text' }, text);

function paletteGrid(app) {
  const grid = h('div', { class: 'palette' });
  app.doc.palette.forEach((c, i) => {
    const b = h('button', { class: 'pal', style: { background: c }, title: `${c}: click to use as the left color for new curves · Alt-click to remove`, 'aria-label': `Palette color ${c}` });
    b.addEventListener('click', (e) => {
      if (e.altKey) { app.doc.palette.splice(i, 1); app.changed({ scene: false }); app.commit(); return; }
      app.setNewColor(c);
    });
    grid.append(b);
  });
  return grid;
}

function docPanel(app) {
  const d = app.doc;
  const addColor = h('button', { class: 'text-btn small', 'data-k': 'pal-add', title: 'Add a color to the palette' }, icon('plus', 13), 'Add');
  addColor.addEventListener('click', () => app.openColor(addColor, '#3b6cff', (c, final) => {
    if (final && !d.palette.includes(c)) { d.palette.push(c); app.changed({ scene: false }); app.commit(); }
  }, { live: false }));
  return [
    h('div', { class: 'panel-head' }, h('div', { class: 'panel-title' }, 'Document'),
      h('div', { class: 'panel-sub' }, 'Select a curve to edit its colors, gradients and textures.')),
    section('Artboard', null,
      row('Size',
        numberField('art-w', 'Artboard width', d.width, (v) => { d.width = Math.max(16, Math.min(8000, Math.round(v))); app.changed(); app.commit(); app.fitView(); }, { min: 16, max: 8000 }),
        h('span', { class: 'times', 'aria-hidden': 'true' }, '×'),
        numberField('art-h', 'Artboard height', d.height, (v) => { d.height = Math.max(16, Math.min(8000, Math.round(v))); app.changed(); app.commit(); app.fitView(); }, { min: 16, max: 8000 })),
      row('Background', swatch(app, 'bg', 'Background', () => d.background, (c) => { d.background = c; }, 'Shown where no curve is visible'))),
    section('Diffusion', null,
      row('Falloff', slider(app, 'falloff', 'Falloff', { min: 0, max: 3, step: 0.1, value: d.falloff, format: (v) => v.toFixed(1), onInput: (v) => { d.falloff = v; } })),
      help('How quickly a curve’s influence fades with distance. 0 blends evenly; higher values keep color close to its curve.')),
    section('Rendering', null,
      row('Quality', h('select', { class: 'select', 'aria-label': 'Quality', 'data-k': 'quality', onchange: (e) => app.setQuality(+e.target.value) },
        [[64, 'Draft · 64 rays'], [128, 'Good · 128 rays'], [256, 'High · 256 rays'], [512, 'Best · 512 rays'], [1024, 'Max · 1024 rays']]
          .map(([v, l]) => h('option', { value: String(v), selected: v === app.renderer.maxSamples }, l)))),
      row('Resolution', h('select', { class: 'select', 'aria-label': 'Resolution', 'data-k': 'dpr', onchange: (e) => app.setDprCap(+e.target.value) },
        [[1, 'Standard'], [2, 'High-DPI']].map(([v, l]) => h('option', { value: String(v), selected: v === app.renderer.dprCap }, l))))),
    section('Palette', addColor, paletteGrid(app)),
  ];
}

const GRAD_CSS = {
  linear: (a, b) => `linear-gradient(90deg, ${a}, ${b})`,
  radial: (a, b) => `radial-gradient(circle at 0% 50%, ${a}, ${b} 100%)`,
  angular: (a, b) => `conic-gradient(from 90deg at 50% 50%, ${a}, ${b}, ${a})`,
};

function sideEditor(app, curve, sideKey) {
  const side = curve[sideKey];
  const K = (k) => `${sideKey}:${k}`;
  const setKind = (k) => { side.kind = k; ensureHandles(curve, side, app.doc); app.changed(); app.commit(); };
  const blocks = [segmented(K('kind'), 'Side fill', [['color', 'Color'], ['gradient', 'Gradient'], ['texture', 'Texture']], side.kind, setKind, 'kind-seg')];

  if (side.kind === 'color') {
    const ramp = h('div', { class: 'ramp', style: { background: GRAD_CSS.linear(side.c0, side.c1) } });
    const upd = () => { ramp.style.background = GRAD_CSS.linear(side.c0, side.c1); };
    blocks.push(
      row('Start', swatch(app, K('c0'), 'Start color', () => side.c0, (c) => { side.c0 = c; upd(); }, 'Color at the curve’s first point')),
      row('End', swatch(app, K('c1'), 'End color', () => side.c1, (c) => { side.c1 = c; upd(); }, 'Color at the curve’s last point')),
      h('div', { class: 'ramp-row' }, ramp,
        h('button', { class: 'text-btn small', 'data-k': K('solid'), title: 'Use the start color along the whole curve', onclick: () => { side.c1 = side.c0; app.changed(); app.commit(); } }, 'Make solid')));
  } else if (side.kind === 'gradient') {
    const bar = h('div', { class: 'ramp' });
    const upd = () => { bar.style.background = GRAD_CSS[side.gradType](side.c0, side.c1); };
    upd();
    blocks.push(
      row('Type', segmented(K('gtype'), 'Gradient type', [['linear', 'Linear'], ['radial', 'Radial'], ['angular', 'Angular']], side.gradType,
        (t) => { side.gradType = t; app.changed(); app.commit(); }, 'small')),
      row('From', swatch(app, K('c0'), 'Gradient start color', () => side.c0, (c) => { side.c0 = c; upd(); }, 'Color at the first handle')),
      row('To', swatch(app, K('c1'), 'Gradient end color', () => side.c1, (c) => { side.c1 = c; upd(); }, 'Color at the second handle')),
      h('div', { class: 'ramp-row' }, bar,
        h('button', { class: 'icon-btn tiny', 'data-k': K('rev'), title: 'Reverse colors', 'aria-label': 'Reverse gradient colors', onclick: () => { [side.c0, side.c1] = [side.c1, side.c0]; app.changed(); app.commit(); } }, icon('swap', 15))),
      help('Drag the round handles on the canvas to place the gradient.'));
  } else {
    const grid = h('div', { class: 'tex-grid', role: 'radiogroup', 'aria-label': 'Texture' });
    for (const t of app.textures.entries) {
      const on = side.texture === t.id;
      const cell = h('div', { class: 'tex-cell' });
      const b = h('button', { class: 'tex' + (on ? ' on' : ''), title: t.name, role: 'radio', 'aria-checked': on ? 'true' : 'false', 'aria-label': t.name, 'data-k': K('tex:' + t.id) },
        h('img', { src: t.thumb, alt: '' }), h('span', {}, t.name));
      b.addEventListener('click', () => { side.texture = t.id; app.changed(); app.commit(); });
      cell.append(b);
      if (t.kind === 'image') {
        cell.append(h('button', { class: 'tex-remove', title: `Remove ${t.name}`, 'aria-label': `Remove texture ${t.name}`, onclick: () => app.removeTexture(t.id) }, icon('close', 11)));
      }
      grid.append(cell);
    }
    const up = h('button', { class: 'tex upload', title: app.textures.full ? 'Texture limit reached: remove an uploaded texture first' : 'Upload an image to use as a texture', disabled: app.textures.full, 'data-k': K('upload') },
      icon('upload', 18), h('span', {}, 'Upload'));
    up.addEventListener('click', () => app.uploadTexture(sideKey));
    grid.append(h('div', { class: 'tex-cell' }, up));
    blocks.push(grid,
      row('Tint', swatch(app, K('tint'), 'Texture tint', () => side.tint, (c) => { side.tint = c; }, 'Multiplies the texture colors')),
      help('Drag the corner squares on the canvas to scale the texture (hold Shift to keep it square); drag the center to move it.'));
  }

  blocks.push(
    h('div', { class: 'divider' }),
    row(h('span', { title: 'How strongly this side pulls color. 0 makes it a barrier: it blocks color without adding any.' }, 'Influence'),
      slider(app, K('weight'), 'Influence', { min: 0, max: 3, step: 0.05, value: side.weight, format: (v) => (v === 0 ? 'Barrier' : v.toFixed(2)), onInput: (v) => { side.weight = v; } })),
    row(h('span', { title: 'Lets curves behind this side show through.' }, 'Transparency'),
      slider(app, K('alpha'), 'Transparency', { min: 0, max: 1, step: 0.01, value: side.alpha, format: (v) => Math.round(v * 100) + '%', onInput: (v) => { side.alpha = v; } })));
  return blocks;
}

function curvePanel(app, curve) {
  const name = h('input', { class: 'name-input', value: curve.name, 'aria-label': 'Curve name', spellcheck: 'false', 'data-k': 'name' });
  name.addEventListener('change', () => { curve.name = name.value.trim() || 'Curve'; app.changed({ scene: false, inspector: false }); app.commit(); });
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') name.blur(); e.stopPropagation(); });

  const sideTab = (k, label) => h('button', {
    class: 'side-tab' + (app.editSide === k ? ' on' : ''), 'aria-pressed': app.editSide === k ? 'true' : 'false', 'data-k': 'tab:' + k,
    onclick: () => app.setEditSide(k),
    title: `The side on your ${k} as you walk from the curve’s first point to its last. You can also click the ${k === 'left' ? 'L' : 'R'} marker on the canvas.`,
  }, h('span', { class: 'side-dot', style: { background: sideColor(curve[k]) } }), label);

  return [
    h('div', { class: 'panel-head' },
      h('div', { class: 'head-row' }, name,
        h('button', { class: 'icon-btn', title: `Duplicate (${app.MOD}D)`, 'aria-label': 'Duplicate curve', 'data-k': 'dup', onclick: () => app.duplicate() }, icon('copy', 17)),
        h('button', { class: 'icon-btn danger', title: 'Delete (⌫)', 'aria-label': 'Delete curve', 'data-k': 'del', onclick: () => app.deleteSelected() }, icon('trash', 17)))),
    section('Sides', h('button', { class: 'icon-btn tiny', 'data-k': 'swap', title: 'Swap left and right (X)', 'aria-label': 'Swap left and right sides', onclick: () => { [curve.left, curve.right] = [curve.right, curve.left]; app.changed(); app.commit(); } }, icon('swap', 15)),
      h('div', { class: 'side-tabs' }, sideTab('left', 'Left'), sideTab('right', 'Right')),
      ...sideEditor(app, curve, app.editSide)),
    section('Path', null,
      row('Shape', segmented('shape', 'Path shape', [[false, 'Open', 'openPath'], [true, 'Closed', 'closedPath']], !!curve.closed,
        (v) => { curve.closed = v; app.changed(); app.commit(); }, 'small')),
      row('Points', h('span', { class: 'muted' }, String(curve.anchors.length)))),
  ];
}

function keepFocus(el, render) {
  const k = document.activeElement && el.contains(document.activeElement) ? document.activeElement.dataset.k : null;
  const scroll = el.scrollTop;
  render();
  el.scrollTop = scroll;
  if (k) el.querySelector(`[data-k="${CSS.escape(k)}"]`)?.focus();
}

export function renderInspector(app, el) {
  keepFocus(el, () => el.replaceChildren(...(app.selectedCurve() ? curvePanel(app, app.selectedCurve()) : docPanel(app))));
}

// Pinned curve list. Rows are buttons (Tab to reach, Enter to select, ↑/↓ to move,
// double-click or F2 to rename).
export function renderLayers(app, el) {
  keepFocus(el, () => {
    const curves = [...app.doc.curves].reverse();
    const list = h('div', { class: 'curve-list', role: 'listbox', 'aria-label': 'Curves' });
    if (!curves.length) list.append(h('div', { class: 'empty-note' }, 'No curves yet. Press P for the Pen tool.'));
    curves.forEach((c, idx) => {
      const sel = c.id === app.selId;
      const hidden = c.visible === false;
      const row = h('div', { class: 'curve-item' + (sel ? ' on' : '') + (hidden ? ' hidden-curve' : '') });
      const label = h('button', { class: 'curve-main', role: 'option', 'aria-selected': sel ? 'true' : 'false', 'data-k': 'layer:' + c.id, title: `${c.name} (double-click to rename)` },
        h('span', { class: 'mini-sides', 'aria-hidden': 'true' },
          h('span', { style: { background: sideColor(c.left) } }),
          h('span', { style: { background: sideColor(c.right) } })),
        h('span', { class: 'curve-name' }, c.name));
      const rename = () => {
        const inp = h('input', { class: 'rename-input', value: c.name, 'aria-label': 'Rename curve', spellcheck: 'false' });
        let done = false;
        const finish = (ok) => {
          if (done) return; done = true;
          if (ok) { c.name = inp.value.trim() || c.name; app.commit(); }
          app.changed({ scene: false });
          el.querySelector(`[data-k="${CSS.escape('layer:' + c.id)}"]`)?.focus();
        };
        inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); });
        inp.addEventListener('blur', () => finish(true));
        label.replaceChildren(inp);
        inp.focus(); inp.select();
      };
      label.addEventListener('click', () => app.select(c.id));
      label.addEventListener('dblclick', rename);
      label.addEventListener('keydown', (e) => {
        if (e.key === 'F2') { e.preventDefault(); rename(); }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault(); e.stopPropagation();
          const next = curves[idx + (e.key === 'ArrowDown' ? 1 : -1)];
          if (next) { app.select(next.id); el.querySelector(`[data-k="${CSS.escape('layer:' + next.id)}"]`)?.focus(); }
        }
      });
      const eye = h('button', {
        class: 'icon-btn tiny', title: hidden ? 'Show curve' : 'Hide curve', 'aria-label': `${hidden ? 'Show' : 'Hide'} ${c.name}`, 'aria-pressed': hidden ? 'true' : 'false', 'data-k': 'eye:' + c.id,
        onclick: () => { c.visible = hidden; if (!c.visible && app.selId === c.id) app.select(null); app.changed(); app.commit(); },
      }, icon(hidden ? 'eyeOff' : 'eye', 15));
      row.append(label, eye);
      list.append(row);
    });
    el.replaceChildren(h('div', { class: 'section-head layers-head' }, h('div', { class: 'section-title' }, `Curves · ${app.doc.curves.length}`)), list);
  });
}
