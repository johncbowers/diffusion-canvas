// WGSL for the ray-traced diffusion curve renderer (Bowers, Leahey & Wang 2011, Eq. 1).
// Color at a point = sum over rays of w * L(first visible curve side) / sum of w,
// with per-side shaders (color ramp, gradient fill, texture), weights and transparency.

const COMMON = /* wgsl */`
struct U {
  scale: f32, tx: f32, ty: f32, dpr: f32,
  artW: f32, artH: f32, falloff: f32, maxHits: u32,
  width: u32, height: u32, gridW: u32, gridH: u32,
  raysThisPass: u32, sampleBase: u32, segCount: u32, stride: u32,
  bg: vec4f,
  paste: vec4f,
  grid: vec4f,   // grid bounds in document space: x0, y0, x1, y1 (covers the artboard and all curves)
};
`;

export const TRACE_WGSL = COMMON + /* wgsl */`
struct Seg { a: vec2f, b: vec2f, t0: f32, t1: f32, curve: u32, pad: u32 };
struct Side { c0: vec4f, c1: vec4f, g0: vec2f, g1: vec2f, kind: u32, sub: u32, weight: f32, alpha: f32 };
struct Curve { left: Side, right: Side };

@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> segs: array<Seg>;
@group(0) @binding(2) var<storage, read> curves: array<Curve>;
@group(0) @binding(3) var<storage, read> cellStart: array<u32>;
@group(0) @binding(4) var<storage, read> cellItems: array<u32>;
@group(0) @binding(5) var<storage, read_write> accum: array<vec4f>;
@group(0) @binding(6) var texArr: texture_2d_array<f32>;
@group(0) @binding(7) var samp: sampler;

const NONE: u32 = 0xffffffffu;

fn hash(x: u32) -> u32 {
  let v = x * 747796405u + 2891336453u;
  let w = ((v >> ((v >> 28u) + 4u)) ^ v) * 277803737u;
  return (w >> 22u) ^ w;
}
fn u01(x: u32) -> f32 { return f32(hash(x)) * (1.0 / 4294967296.0); }
fn cross2(a: vec2f, b: vec2f) -> f32 { return a.x * b.y - a.y * b.x; }

struct Hit { seg: u32, s: f32, t: f32 };

// First segment hit along o + t d (t > 0), skipping one segment index.
// 2D DDA through a uniform grid that covers the artboard.
fn firstHit(o: vec2f, dIn: vec2f, skip: u32) -> Hit {
  let gw = i32(u.gridW);
  let gh = i32(u.gridH);
  let cs = (u.grid.zw - u.grid.xy) / vec2f(f32(u.gridW), f32(u.gridH));
  let d = vec2f(select(dIn.x, 1e-9, abs(dIn.x) < 1e-9), select(dIn.y, 1e-9, abs(dIn.y) < 1e-9));
  let og = (o - u.grid.xy) / cs;
  let dg = d / cs;
  var cell = clamp(vec2i(floor(og)), vec2i(0), vec2i(gw - 1, gh - 1));
  let stp = vec2i(select(-1, 1, dg.x > 0.0), select(-1, 1, dg.y > 0.0));
  let inv = 1.0 / dg;
  var tMax = vec2f(
    (f32(cell.x + select(0, 1, dg.x > 0.0)) - og.x) * inv.x,
    (f32(cell.y + select(0, 1, dg.y > 0.0)) - og.y) * inv.y);
  let tDelta = abs(inv);
  var best = Hit(NONE, 0.0, 1e30);
  loop {
    let c = u32(cell.y) * u.gridW + u32(cell.x);
    let end = cellStart[c + 1u];
    for (var j = cellStart[c]; j < end; j++) {
      let si = cellItems[j];
      if (si == skip) { continue; }
      let a = segs[si].a;
      let e = segs[si].b - a;
      let den = cross2(d, e);
      if (abs(den) < 1e-12) { continue; }
      let w0 = a - o;
      let t = cross2(w0, e) / den;
      let s = cross2(w0, d) / den;
      if (t > 1e-4 && t < best.t && s >= 0.0 && s <= 1.0) { best = Hit(si, s, t); }
    }
    if (best.t <= min(tMax.x, tMax.y)) { break; }
    if (tMax.x < tMax.y) { cell.x += stp.x; tMax.x += tDelta.x; }
    else { cell.y += stp.y; tMax.y += tDelta.y; }
    if (cell.x < 0 || cell.y < 0 || cell.x >= gw || cell.y >= gh) { break; }
  }
  return best;
}

// Source radiance of one curve side seen from receiver point o.
// kind 0: color ramp along the curve (tc = arc-length parameter)
// kind 1: gradient fill evaluated at the receiver (sub: 0 linear, 1 radial, 2 angular)
// kind 2: texture placed by two corners g0, g1, sampled at the receiver, tinted by c0
fn radiance(sd: Side, o: vec2f, tc: f32) -> vec3f {
  if (sd.kind == 1u) {
    let d = sd.g1 - sd.g0;
    let r = o - sd.g0;
    var t: f32;
    if (sd.sub == 0u) { t = dot(r, d) / max(dot(d, d), 1e-6); }
    else if (sd.sub == 1u) { t = length(r) / max(length(d), 1e-6); }
    else { t = 1.0 - abs(1.0 - 2.0 * fract(atan2(cross2(d, r), dot(d, r)) / 6.28318530718 + 1.0)); }  // mirrored: no seam
    return mix(sd.c0.rgb, sd.c1.rgb, clamp(t, 0.0, 1.0));
  }
  if (sd.kind == 2u) {
    let d = sd.g1 - sd.g0;
    let dd = vec2f(select(d.x, 1e-3, abs(d.x) < 1e-3), select(d.y, 1e-3, abs(d.y) < 1e-3));
    let uv = (o - sd.g0) / dd;
    return textureSampleLevel(texArr, samp, uv, i32(sd.sub), 0.0).rgb * sd.c0.rgb;
  }
  return mix(sd.c0.rgb, sd.c1.rgb, tc);
}

// One ray: returns (sum w*L, sum w) with transparency compositing
// (1 - a) * front + a * behind, applied to both numerator and weight.
fn shade(o: vec2f, d: vec2f) -> vec4f {
  var origin = o;
  var dist = 0.0;
  var trans = 1.0;
  var acc = vec4f(0.0);
  var skip = NONE;
  for (var h = 0u; h < u.maxHits; h++) {
    let hit = firstHit(origin, d, skip);
    if (hit.seg == NONE) { break; }
    dist += hit.t;
    let sg = segs[hit.seg];
    let isLeft = cross2(sg.b - sg.a, d) > 0.0;   // receiver is on the curve's left
    var sd = curves[sg.curve].right;
    if (isLeft) { sd = curves[sg.curve].left; }
    let w = sd.weight * pow(max(dist, 1e-3), -u.falloff);
    let f = trans * (1.0 - sd.alpha) * w;
    acc += vec4f(radiance(sd, o, mix(sg.t0, sg.t1, hit.s)) * f, f);
    trans *= sd.alpha;
    if (trans < 0.01) { break; }
    origin = origin + d * hit.t;
    skip = hit.seg;
  }
  return acc;
}

@compute @workgroup_size(8, 8)
fn trace(@builtin(global_invocation_id) gid: vec3u) {
  // stride > 1: low-resolution preview while editing (one sample site per stride×stride block)
  let st = max(u.stride, 1u);
  let px = gid.xy * st;
  if (px.x >= u.width || px.y >= u.height || u.segCount == 0u) { return; }
  let pix = px.y * u.width + px.x;
  let t = vec2f(u.tx, u.ty);
  let fst = f32(st);
  let center = ((vec2f(px) + 0.5 * fst) / u.dpr - t) / u.scale;
  if (center.x < 0.0 || center.y < 0.0 || center.x > u.artW || center.y > u.artH) { return; }
  // Fixed per-pixel rotations of low-discrepancy sequences: progressive and temporally stable.
  let r = vec3f(u01(pix * 3u + 11u), u01(pix * 3u + 12u), u01(pix * 3u + 13u));
  var acc = vec4f(0.0);
  for (var i = 0u; i < u.raysThisPass; i++) {
    let k = f32(u.sampleBase + i);
    let jit = fract(r.yz + k * vec2f(0.7548776662, 0.5698402910));
    let o = ((vec2f(px) + jit * fst) / u.dpr - t) / u.scale;
    let th = 6.28318530718 * fract(r.x + k * 0.6180339887);
    acc += shade(o, vec2f(cos(th), sin(th)));
  }
  accum[pix] += acc;
}
`;

export const BLIT_WGSL = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> accum: array<vec4f>;

@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = array(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(p[i], 0.0, 1.0);
}

@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let doc = (pos.xy / u.dpr - vec2f(u.tx, u.ty)) / u.scale;
  if (doc.x < 0.0 || doc.y < 0.0 || doc.x > u.artW || doc.y > u.artH) { return u.paste; }
  let st = max(u.stride, 1u);
  let q = (vec2u(pos.xy) / st) * st;
  let a = accum[q.y * u.width + q.x];
  if (a.w > 0.0) { return vec4f(clamp(a.rgb / a.w, vec3f(0.0), vec3f(1.0)), 1.0); }
  return u.bg;
}
`;
