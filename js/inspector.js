// Right-hand inspector: document settings, or the selected curve's side shaders
// (color ramp, gradient builder, texture builder), weight and transparency.
import { h, icon } from './dom.js';
import { defaultHandles, sideColor } from './doc.js';

const section = (title, ...children) =>
  h('section', { class: 'panel-section' }, title ? h('div', { class: 'section-title' }, title) : null, ...children);

const row = (label, ...controls) =>
  h('div', { class: 'row' }, h('div', { class: 'row-label' }, label), h('div', { class: 'row-controls' }, ...controls));

function segmented(options, value, onSelect, cls = '') {
  return h('div', { class: 'seg ' + cls, role: 'tablist' },
    options.map(([v, label, ic]) => h('button', {
      class: 'seg-btn' + (v === value ? ' on' : ''), role: 'tab', 'aria-selected': v === value ? 'true' : 'false',
      onclick: () => { if (v !== value) onSelect(v); },
    }, ic ? icon(ic, 15) : null, label)));
}

function swatch(app, get, set, title) {
  const hex = h('span', { class: 'swatch-hex' }, get());
  const chip = h('span', { class: 'swatch-chip', style: { background: get() } });
  const btn = h('button', { class: 'swatch', title: title || 'Choose color' }, chip, hex);
  btn.addEventListener('click', () => app.openColor(btn, get(), (c, final) => {
    set(c);
    chip.style.background = c;
    hex.textContent = c;
    app.changed({ inspector: false });
    if (final) app.commit();
  }));
  return btn;
}

function slider(app, { min, max, step, value, format, onInput }) {
  const out = h('span', { class: 'slider-value' }, format(value));
  const input = h('input', { type: 'range', min, max, step, value: String(value), class: 'slider' });
  input.addEventListener('input', () => { const v = +input.value; out.textContent = format(v); onInput(v); app.changed({ inspector: false }); });
  input.addEventListener('change', () => app.commit());
  return h('div', { class: 'slider-wrap' }, input, out);
}

function numberField(value, onCommit, attrs = {}) {
  const el = h('input', { type: 'number', class: 'num', value: String(value), ...attrs });
  el.addEventListener('change', () => { const v = +el.value; if (Number.isFinite(v)) onCommit(v); });
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter') el.blur(); });
  return el;
}

function curveList(app) {
  const list = h('div', { class: 'curve-list' });
  const curves = [...app.doc.curves].reverse();
  if (!curves.length) list.append(h('div', { class: 'empty-note' }, 'No curves yet. Use the Pen tool (P) to draw one.'));
  for (const c of curves) {
    const sel = c.id === app.selId;
    const item = h('div', { class: 'curve-item' + (sel ? ' on' : '') + (c.visible === false ? ' hidden-curve' : ''), title: c.name },
      h('span', { class: 'mini-sides' },
        h('span', { style: { background: sideColor(c.left) } }),
        h('span', { style: { background: sideColor(c.right) } })),
      h('span', { class: 'curve-name' }, c.name),
      h('button', {
        class: 'icon-btn tiny', title: c.visible === false ? 'Show curve' : 'Hide curve',
        'aria-label': c.visible === false ? 'Show curve' : 'Hide curve',
        onclick: (e) => { e.stopPropagation(); c.visible = c.visible === false; app.changed(); app.commit(); },
      }, icon(c.visible === false ? 'eyeOff' : 'eye', 15)));
    item.addEventListener('click', () => app.select(c.id));
    list.append(item);
  }
  return section(`Curves · ${app.doc.curves.length}`, list);
}

function paletteGrid(app) {
  const grid = h('div', { class: 'palette' });
  app.doc.palette.forEach((c, i) => {
    const b = h('button', { class: 'pal', style: { background: c }, title: `${c} — click to use for new curves, Alt-click to remove` });
    b.addEventListener('click', (e) => {
      if (e.altKey) { app.doc.palette.splice(i, 1); app.changed({ scene: false }); app.commit(); return; }
      app.setNewColor(c);
    });
    grid.append(b);
  });
  const add = h('button', { class: 'pal add', title: 'Add a color to the palette' }, icon('plus', 14));
  add.addEventListener('click', () => app.openColor(add, '#3b6cff', (c, final) => {
    if (final) { app.doc.palette.push(c); app.changed({ scene: false }); app.commit(); }
  }, { live: false }));
  grid.append(add);
  return grid;
}

function docPanel(app) {
  const d = app.doc;
  return [
    h('div', { class: 'panel-head' }, h('div', { class: 'panel-title' }, 'Document'),
      h('div', { class: 'panel-sub' }, 'Select a curve to edit its colors, gradients and textures.')),
    section('Artboard',
      row('Size',
        numberField(d.width, (v) => { d.width = Math.max(16, Math.min(8000, Math.round(v))); app.changed(); app.commit(); app.fitView(); }, { min: 16, max: 8000, 'aria-label': 'Width' }),
        h('span', { class: 'times' }, '×'),
        numberField(d.height, (v) => { d.height = Math.max(16, Math.min(8000, Math.round(v))); app.changed(); app.commit(); app.fitView(); }, { min: 16, max: 8000, 'aria-label': 'Height' })),
      row('Background', swatch(app, () => d.background, (c) => { d.background = c; }, 'Shown where no curve is visible'))),
    section('Diffusion',
      row('Falloff', slider(app, { min: 0, max: 3, step: 0.1, value: d.falloff, format: (v) => v.toFixed(1), onInput: (v) => { d.falloff = v; } })),
      h('div', { class: 'help-text' }, 'How quickly a curve’s influence fades with distance. 0 = even blending, higher = sharper, more local color.')),
    section('Rendering',
      row('Quality', h('select', { class: 'select', onchange: (e) => app.setQuality(+e.target.value) },
        [[64, 'Draft · 64 rays'], [128, 'Good · 128 rays'], [256, 'High · 256 rays'], [512, 'Best · 512 rays'], [1024, 'Max · 1024 rays']]
          .map(([v, l]) => h('option', { value: String(v), selected: v === app.renderer.maxSamples }, l)))),
      row('Resolution', h('select', { class: 'select', onchange: (e) => app.setDprCap(+e.target.value) },
        [[1, 'Standard'], [2, 'High-DPI']].map(([v, l]) => h('option', { value: String(v), selected: v === app.renderer.dprCap }, l))))),
    section('Palette', paletteGrid(app)),
    curveList(app),
  ];
}

function sideEditor(app, curve, sideKey) {
  const side = curve[sideKey];
  const setKind = (k) => {
    side.kind = k;
    if (k !== 'color' && (!side.g0 || !side.g1)) [side.g0, side.g1] = defaultHandles(curve, side, app.doc);
    app.changed(); app.commit();
  };
  const blocks = [
    segmented([['color', 'Color'], ['gradient', 'Gradient'], ['texture', 'Texture']], side.kind, setKind, 'kind-seg'),
  ];

  if (side.kind === 'color') {
    const ramp = h('div', { class: 'ramp', style: { background: `linear-gradient(90deg, ${side.c0}, ${side.c1})` } });
    const upd = () => { ramp.style.background = `linear-gradient(90deg, ${side.c0}, ${side.c1})`; };
    blocks.push(
      row('Start', swatch(app, () => side.c0, (c) => { side.c0 = c; upd(); }, 'Color at the start of the curve')),
      row('End', swatch(app, () => side.c1, (c) => { side.c1 = c; upd(); }, 'Color at the end of the curve')),
      h('div', { class: 'ramp-row' }, ramp,
        h('button', { class: 'text-btn', title: 'Use the start color along the whole curve', onclick: () => { side.c1 = side.c0; app.changed(); app.commit(); } }, 'Solid')),
      h('div', { class: 'help-text' }, 'Color runs from the curve’s first point to its last.'));
  } else if (side.kind === 'gradient') {
    const bar = h('div', { class: 'ramp' });
    const upd = () => {
      bar.style.background = side.gradType === 'radial' ? `radial-gradient(circle at 0% 50%, ${side.c0}, ${side.c1})`
        : side.gradType === 'angular' ? `conic-gradient(from 90deg, ${side.c0}, ${side.c1})`
        : `linear-gradient(90deg, ${side.c0}, ${side.c1})`;
    };
    upd();
    blocks.push(
      row('Type', segmented([['linear', 'Linear'], ['radial', 'Radial'], ['angular', 'Angular']], side.gradType,
        (t) => { side.gradType = t; [side.g0, side.g1] = defaultHandles(curve, side, app.doc); app.changed(); app.commit(); }, 'small')),
      row('From', swatch(app, () => side.c0, (c) => { side.c0 = c; upd(); }, 'Color at the first handle')),
      row('To', swatch(app, () => side.c1, (c) => { side.c1 = c; upd(); }, 'Color at the second handle')),
      h('div', { class: 'ramp-row' }, bar,
        h('button', { class: 'icon-btn tiny', title: 'Reverse colors', 'aria-label': 'Reverse colors', onclick: () => { [side.c0, side.c1] = [side.c1, side.c0]; app.changed(); app.commit(); } }, icon('swap', 15))),
      h('div', { class: 'help-text' }, 'Drag the two round handles on the canvas to place the gradient.'));
  } else {
    const grid = h('div', { class: 'tex-grid' });
    for (const t of app.textures.entries) {
      const b = h('button', { class: 'tex' + (side.texture === t.id ? ' on' : ''), title: t.name, 'aria-label': t.name },
        h('img', { src: t.thumb, alt: '' }), h('span', {}, t.name));
      b.addEventListener('click', () => { side.texture = t.id; app.changed(); app.commit(); });
      if (t.kind === 'image') {
        const x = h('span', { class: 'tex-remove', title: 'Remove this texture', role: 'button' }, icon('close', 12));
        x.addEventListener('click', (e) => { e.stopPropagation(); app.removeTexture(t.id); });
        b.append(x);
      }
      grid.append(b);
    }
    const up = h('button', { class: 'tex upload', title: 'Upload an image to use as a texture', disabled: app.textures.full },
      icon('upload', 18), h('span', {}, 'Upload'));
    up.addEventListener('click', () => app.uploadTexture(sideKey));
    grid.append(up);
    blocks.push(grid,
      row('Tint', swatch(app, () => side.tint, (c) => { side.tint = c; }, 'Multiplies the texture colors')),
      h('div', { class: 'help-text' }, 'Drag the two square handles on the canvas to position and scale the texture.'));
  }

  blocks.push(
    h('div', { class: 'divider' }),
    row('Influence', slider(app, { min: 0, max: 3, step: 0.05, value: side.weight, format: (v) => v === 0 ? 'Barrier' : v.toFixed(2), onInput: (v) => { side.weight = v; } })),
    row('Transparency', slider(app, { min: 0, max: 1, step: 0.01, value: side.alpha, format: (v) => Math.round(v * 100) + '%', onInput: (v) => { side.alpha = v; } })),
    h('div', { class: 'help-text' }, 'Influence 0 makes this side a barrier: it blocks color without adding any. Transparency lets curves behind show through.'));
  return blocks;
}

function curvePanel(app, curve) {
  const name = h('input', { class: 'name-input', value: curve.name, 'aria-label': 'Curve name', spellcheck: 'false' });
  name.addEventListener('change', () => { curve.name = name.value.trim() || 'Curve'; app.changed({ scene: false, inspector: false }); app.commit(); app.refreshList?.(); });
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') name.blur(); e.stopPropagation(); });

  const sideTab = (k, label) => h('button', {
    class: 'side-tab' + (app.editSide === k ? ' on' : ''), onclick: () => app.setEditSide(k),
    title: k === 'left' ? 'The side on your left as you walk from the first point to the last' : 'The side on your right as you walk from the first point to the last',
  }, h('span', { class: 'side-dot', style: { background: sideColor(curve[k]) } }), label);

  return [
    h('div', { class: 'panel-head' },
      h('div', { class: 'head-row' }, name,
        h('button', { class: 'icon-btn', title: 'Duplicate (⌘D)', 'aria-label': 'Duplicate curve', onclick: () => app.duplicate() }, icon('copy', 17)),
        h('button', { class: 'icon-btn danger', title: 'Delete (⌫)', 'aria-label': 'Delete curve', onclick: () => app.deleteSelected() }, icon('trash', 17)))),
    section('Sides',
      h('div', { class: 'side-tabs' }, sideTab('left', 'Left side'), sideTab('right', 'Right side'),
        h('button', { class: 'icon-btn tiny', title: 'Swap left and right', 'aria-label': 'Swap sides', onclick: () => { [curve.left, curve.right] = [curve.right, curve.left]; app.changed(); app.commit(); } }, icon('swap', 15))),
      ...sideEditor(app, curve, app.editSide)),
    section('Path',
      row('Shape', segmented([[false, 'Open', 'openPath'], [true, 'Closed', 'closedPath']], !!curve.closed,
        (v) => { curve.closed = v; app.changed(); app.commit(); }, 'small')),
      row('Points', h('span', { class: 'muted' }, String(curve.anchors.length)))),
    curveList(app),
  ];
}

export function renderInspector(app, el) {
  const scroll = el.scrollTop;
  el.replaceChildren(...(app.selectedCurve() ? curvePanel(app, app.selectedCurve()) : docPanel(app)));
  el.scrollTop = scroll;
}
