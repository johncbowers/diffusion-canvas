// SVG overlay: artboard frame, curve outlines, anchors and handles, side markers,
// gradient and texture handles, pen preview. Also hit testing for the tools.
import { sideColor, dist, handleKeys } from './doc.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const f1 = (v) => v.toFixed(1);

export function toScreen(view, p) { return [p[0] * view.scale + view.tx, p[1] * view.scale + view.ty]; }

// Marker positions just off each side of the curve, at its midpoint (screen coordinates).
export function sideMarkers(app, curve) {
  const f = app.flats.get(curve.id);
  if (!f || f.pts.length < 2) return null;
  const pts = f.pts.map((p) => toScreen(app.view, p));
  // find the point at half arc length
  let i = 0;
  while (i < f.ts.length - 2 && f.ts[i + 1] < 0.5) i++;
  const a = pts[i], b = pts[i + 1];
  let ex = b[0] - a[0], ey = b[1] - a[1];
  const len = Math.hypot(ex, ey) || 1;
  ex /= len; ey /= len;
  const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const off = 16;
  // left of the walking direction is (ey, -ex) in y-down screen space
  return { left: [m[0] + ey * off, m[1] - ex * off], right: [m[0] - ey * off, m[1] + ex * off], mid: m };
}

export function drawOverlay(app, svg) {
  const { view, doc } = app;
  const S = (p) => toScreen(view, p);
  let s = '';
  const a0 = S([0, 0]), a1 = S([doc.width, doc.height]);
  s += `<rect class="art-frame" x="${f1(a0[0])}" y="${f1(a0[1])}" width="${f1(a1[0] - a0[0])}" height="${f1(a1[1] - a0[1])}"/>`;

  const sel = app.selectedCurve();
  const showAll = app.showCurves;
  for (const c of doc.curves) {
    if (c.visible === false) continue;
    const isSel = sel && c.id === sel.id;
    const isHover = app.hover && app.hover.curveId === c.id && !isSel;
    if (!showAll && !isSel && !isHover) continue;
    const f = app.flats.get(c.id);
    if (!f || f.pts.length < 2) continue;
    const d = 'M' + f.pts.map((p) => S(p).map(f1).join(' ')).join('L') + (c.closed ? 'Z' : '');
    if (isSel) s += `<path class="curve-halo" d="${d}"/>`;
    s += `<path class="curve${isSel ? ' selected' : ''}${isHover ? ' hover' : ''}" d="${d}"/>`;
  }

  if (sel && sel.visible !== false) {
    // gradient / texture handles for the side being edited
    const side = sel[app.editSide];
    const hk = handleKeys(side);
    if (hk && side[hk[0]] && side[hk[1]]) {
      const g0 = S(side[hk[0]]), g1 = S(side[hk[1]]);
      if (side.kind === 'texture') {
        const c = [(g0[0] + g1[0]) / 2, (g0[1] + g1[1]) / 2];
        s += `<rect class="tex-frame" x="${f1(Math.min(g0[0], g1[0]))}" y="${f1(Math.min(g0[1], g1[1]))}" width="${f1(Math.abs(g1[0] - g0[0]))}" height="${f1(Math.abs(g1[1] - g0[1]))}"/>`;
        s += `<rect class="ghandle" x="${f1(g0[0] - 6)}" y="${f1(g0[1] - 6)}" width="12" height="12" rx="2" style="fill:${esc(side.tint)}"/>`;
        s += `<rect class="ghandle" x="${f1(g1[0] - 6)}" y="${f1(g1[1] - 6)}" width="12" height="12" rx="2" style="fill:${esc(side.tint)}"/>`;
        s += `<g class="move-handle"><circle cx="${f1(c[0])}" cy="${f1(c[1])}" r="9"/><path d="M${f1(c[0] - 5)} ${f1(c[1])}h10M${f1(c[0])} ${f1(c[1] - 5)}v10"/></g>`;
      } else {
        if (side.gradType === 'radial') {
          const r = Math.hypot(g1[0] - g0[0], g1[1] - g0[1]);
          s += `<circle class="grad-ring" cx="${f1(g0[0])}" cy="${f1(g0[1])}" r="${f1(r)}"/>`;
        }
        s += `<line class="grad-line" x1="${f1(g0[0])}" y1="${f1(g0[1])}" x2="${f1(g1[0])}" y2="${f1(g1[1])}"/>`;
        s += `<circle class="ghandle" cx="${f1(g0[0])}" cy="${f1(g0[1])}" r="7" style="fill:${esc(side.c0)}"/>`;
        s += `<circle class="ghandle" cx="${f1(g1[0])}" cy="${f1(g1[1])}" r="7" style="fill:${esc(side.c1)}"/>`;
      }
    }

    const showHandles = app.tool === 'direct' || app.tool === 'pen';
    sel.anchors.forEach((a, i) => {
      const p = S(a.p);
      if (showHandles) {
        for (const hk of ['hi', 'ho']) {
          if (dist(a[hk], a.p) < 0.01) continue;
          if (!sel.closed && ((hk === 'hi' && i === 0) || (hk === 'ho' && i === sel.anchors.length - 1))) continue;
          const q = S(a[hk]);
          s += `<line class="handle-line" x1="${f1(p[0])}" y1="${f1(p[1])}" x2="${f1(q[0])}" y2="${f1(q[1])}"/>`;
          s += `<circle class="handle" cx="${f1(q[0])}" cy="${f1(q[1])}" r="3.5"/>`;
        }
      }
      const active = app.selAnchor === i && showHandles;
      const first = app.pen && i === 0 && sel.anchors.length > 1 && app.hover && app.hover.closeTarget;
      s += `<rect class="anchor${active ? ' active' : ''}${first ? ' close-target' : ''}" x="${f1(p[0] - 4)}" y="${f1(p[1] - 4)}" width="8" height="8"/>`;
    });

    const m = sideMarkers(app, sel);
    if (m && !app.pen) {
      for (const k of ['left', 'right']) {
        const q = m[k];
        const active = app.editSide === k;
        s += `<g class="side-marker${active ? ' active' : ''}"><circle cx="${f1(q[0])}" cy="${f1(q[1])}" r="9" style="fill:${esc(sideColor(sel[k]))}"/>` +
             `<text x="${f1(q[0])}" y="${f1(q[1] + 3.5)}">${k === 'left' ? 'L' : 'R'}</text></g>`;
      }
    }
  }

  // pen rubber band
  if (app.pen && app.cursorDoc) {
    const c = app.selectedCurve();
    if (c && c.anchors.length && !app.drag) {
      const last = c.anchors[c.anchors.length - 1];
      const p0 = S(last.p), h0 = S(last.ho), p1 = S(app.cursorDoc);
      s += `<path class="pen-preview" d="M${f1(p0[0])} ${f1(p0[1])}C${f1(h0[0])} ${f1(h0[1])} ${f1(p1[0])} ${f1(p1[1])} ${f1(p1[0])} ${f1(p1[1])}"/>`;
    }
  }
  svg.innerHTML = s;
}

function distToSegment(p, a, b) {
  const ex = b[0] - a[0], ey = b[1] - a[1];
  const l2 = ex * ex + ey * ey;
  let t = l2 ? ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + ex * t), p[1] - (a[1] + ey * t));
}

// What is under screen point sp? Among the selected curve's targets (gradient or texture
// handles, side markers, anchor handles, anchors) the nearest one wins; otherwise the
// topmost curve within reach.
export function hitTest(app, sp, { curvesOnly = false } = {}) {
  const S = (p) => toScreen(app.view, p);
  const sel = app.selectedCurve();
  if (sel && !curvesOnly && sel.visible !== false) {
    const cands = [];
    const add = (p, r, hit) => { const d = Math.hypot(p[0] - sp[0], p[1] - sp[1]); if (d <= r) cands.push({ d, hit }); };
    const side = sel[app.editSide];
    const hk = handleKeys(side);
    if (hk && side[hk[0]] && side[hk[1]]) {
      add(S(side[hk[0]]), 9, { type: 'g', which: hk[0], curveId: sel.id });
      add(S(side[hk[1]]), 9, { type: 'g', which: hk[1], curveId: sel.id });
      if (side.kind === 'texture') {
        const c = [(side.t0[0] + side.t1[0]) / 2, (side.t0[1] + side.t1[1]) / 2];
        add(S(c), 10, { type: 'g', which: 'tc', curveId: sel.id });
      }
    }
    const m = sideMarkers(app, sel);
    if (m && !app.pen) for (const k of ['left', 'right']) add(m[k], 10, { type: 'side', side: k, curveId: sel.id });
    const showHandles = app.tool === 'direct' || app.tool === 'pen';
    sel.anchors.forEach((a, i) => {
      if (showHandles) for (const k of ['ho', 'hi']) {
        if (dist(a[k], a.p) >= 0.01) add(S(a[k]), 7, { type: 'handle', which: k, index: i, curveId: sel.id });
      }
      add(S(a.p), 7, { type: 'anchor', index: i, curveId: sel.id });
    });
    if (cands.length) {
      // anchors win exact ties so a point can always be grabbed
      cands.sort((x, y) => x.d - y.d || (y.hit.type === 'anchor') - (x.hit.type === 'anchor'));
      return cands[0].hit;
    }
  }
  let best = null;
  for (let ci = app.doc.curves.length - 1; ci >= 0; ci--) {
    const c = app.doc.curves[ci];
    if (c.visible === false) continue;
    const f = app.flats.get(c.id);
    if (!f || f.pts.length < 2) continue;
    const pts = f.pts.map(S);
    if (c.closed) pts.push(pts[0]);
    for (let i = 0; i + 1 < pts.length; i++) {
      const d = distToSegment(sp, pts[i], pts[i + 1]);
      if (d <= 6 && (!best || d < best.d)) best = { type: 'curve', curveId: c.id, d };
    }
    if (best) return best;
  }
  return null;
}
