// Example drawing shown on first launch: a landscape with color ramps, a radial gradient,
// a textured field and a semi-transparent cloud.
import { newDoc, makeCurve, makeSide, makeAnchor } from './doc.js';

const K = 0.5523;

// Clockwise on screen (y down), so the inside is the curve's right side.
function ellipse(cx, cy, rx, ry) {
  return [
    makeAnchor(cx + rx, cy, [cx + rx, cy - K * ry], [cx + rx, cy + K * ry]),
    makeAnchor(cx, cy + ry, [cx + K * rx, cy + ry], [cx - K * rx, cy + ry]),
    makeAnchor(cx - rx, cy, [cx - rx, cy + K * ry], [cx - rx, cy - K * ry]),
    makeAnchor(cx, cy - ry, [cx - K * rx, cy - ry], [cx + K * rx, cy - ry]),
  ];
}

// Smooth open curve through points (Catmull-Rom tangents).
function smooth(points) {
  return points.map((p, i) => {
    const a = points[Math.max(0, i - 1)], b = points[Math.min(points.length - 1, i + 1)];
    const tx = (b[0] - a[0]) / 6, ty = (b[1] - a[1]) / 6;
    return makeAnchor(p[0], p[1], [p[0] - tx, p[1] - ty], [p[0] + tx, p[1] + ty]);
  });
}

function side(props) { return Object.assign(makeSide(), props); }

export function exampleDoc() {
  const doc = newDoc(1200, 800);
  doc.name = 'Example landscape';

  const sky = makeCurve(smooth([[0, 4], [1200, 4]]),
    side({ c0: '#2f5fae', c1: '#2f5fae' }), side({ c0: '#2b59a8', c1: '#5d8ad8' }), 'Sky');

  const sun = makeCurve(ellipse(850, 300, 70, 70),
    side({ c0: '#ffcf8a', c1: '#ffcf8a', weight: 0.7 }),
    side({ kind: 'gradient', gradType: 'radial', c0: '#fffbe6', c1: '#ffc94d', g0: [850, 300], g1: [900, 250] }), 'Sun');
  sun.closed = true;

  // Both sides white and partly transparent: the cloud glows softly into the sky.
  const cloud = makeCurve(ellipse(320, 200, 130, 44),
    side({ c0: '#ffffff', c1: '#ffffff', alpha: 0.5, weight: 0.45 }),
    side({ c0: '#ffffff', c1: '#ffffff', alpha: 0.35, weight: 0.8 }), 'Cloud');
  cloud.closed = true;

  const horizon = makeCurve(smooth([[0, 520], [260, 452], [560, 528], [860, 456], [1200, 505]]),
    side({ c0: '#f7b882', c1: '#f39b6d' }), side({ c0: '#6f9f45', c1: '#4e7f34' }), 'Horizon');

  const field = makeCurve(smooth([[0, 662], [380, 612], [760, 690], [1200, 628]]),
    side({ c0: '#5c8f3a', c1: '#4a7a2e' }),
    side({ kind: 'texture', texture: 'preset:stripes', tint: '#8cc152', t0: [0, 620], t1: [260, 880] }), 'Field');

  const ground = makeCurve(smooth([[0, 796], [1200, 796]]),
    side({ c0: '#3e6b2a', c1: '#355f24' }), side({ c0: '#3e6b2a', c1: '#3e6b2a' }), 'Ground');

  doc.curves = [sky, horizon, field, ground, sun, cloud];
  return doc;
}
