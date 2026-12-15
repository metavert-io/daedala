// Curves: resample polylines by length, optionally smoothed as subdivision (B-spline) curves.
import { Geometry } from '../geo/geometry.js';
import { GEO_LIMITS, nodeMemory, plannedFits } from '../geo/limits.js';

// Uniform cubic B-spline through control values (dim numbers per point): open curves keep their end points (ends tripled),
// loops wrap around. Returns dense samples, `per` per span.
function bspline(ctrl, dim, loop, per) {
  const m = ctrl.length / dim, out = [];
  const idx = loop ? k => ((k % m) + m) % m : k => Math.min(Math.max(k, 0), m - 1);
  // span s blends control points s - 1 .. s + 2. Open: spans -1 .. m - 1 run from the first point to the last (the clamped
  // index repeats the end points). Loop: spans 0 .. m - 1 go once around.
  for (let s = loop ? 0 : -1; s < m; s++) {
    for (let j = 0; j < per; j++) {
      const t = j / per, t2 = t * t, t3 = t2 * t;
      const w = [(1 - 3 * t + 3 * t2 - t3) / 6, (4 - 6 * t2 + 3 * t3) / 6, (1 + 3 * t + 3 * t2 - 3 * t3) / 6, t3 / 6];
      for (let c = 0; c < dim; c++) { let v = 0; for (let k = 0; k < 4; k++) v += w[k] * ctrl[idx(s + k - 1) * dim + c]; out.push(v); }
    }
  }
  if (!loop) for (let c = 0; c < dim; c++) out.push(ctrl[(m - 1) * dim + c]);   // finish on the last point
  else for (let c = 0; c < dim; c++) out.push(out[c]);                          // close the loop
  return out;
}

// Uniform Catmull-Rom spline: passes through every control point. Open curves repeat their end points; loops wrap.
function catmullRom(ctrl, dim, loop, per) {
  const m = ctrl.length / dim, out = [];
  const idx = loop ? k => ((k % m) + m) % m : k => Math.min(Math.max(k, 0), m - 1);
  for (let s = 0; s < (loop ? m : m - 1); s++) {
    for (let j = 0; j < per; j++) {
      const t = j / per, t2 = t * t, t3 = t2 * t;
      const w = [(-t3 + 2 * t2 - t) / 2, (3 * t3 - 5 * t2 + 2) / 2, (-3 * t3 + 4 * t2 + t) / 2, (t3 - t2) / 2];
      for (let c = 0; c < dim; c++) { let v = 0; for (let k = 0; k < 4; k++) v += w[k] * ctrl[idx(s + k - 1) * dim + c]; out.push(v); }
    }
  }
  if (!loop) for (let c = 0; c < dim; c++) out.push(ctrl[(m - 1) * dim + c]);
  else for (let c = 0; c < dim; c++) out.push(out[c]);
  return out;
}

// Even spacing along a polyline (dense values, dim per point, the first three are x, y, z): n + 1 samples.
// Points at the given arc lengths along a polyline (dense values, dim per point, the first three are x, y, z).
function arcLength(vals, dim) {
  const m = vals.length / dim, cum = [0];
  for (let k = 1; k < m; k++) cum.push(cum[k - 1] + Math.hypot(vals[k * dim] - vals[(k - 1) * dim], vals[k * dim + 1] - vals[(k - 1) * dim + 1], vals[k * dim + 2] - vals[(k - 1) * dim + 2]));
  return cum;
}
function at(vals, dim, cum, stations) {
  const m = cum.length, out = [];
  let k = 1;
  for (const s of stations) {
    while (k < m - 1 && cum[k] < s) k++;
    const a = cum[k - 1], b = cum[k], t = b > a ? (s - a) / (b - a) : 0;
    for (let c = 0; c < dim; c++) out.push(vals[(k - 1) * dim + c] + (vals[k * dim + c] - vals[(k - 1) * dim + c]) * t);
  }
  return out;
}
// Where the points go: n even segments, or as many even segments as make them about `len` long (on mem, the node's account).
function stations(L, n, len, mem) {
  const m = n || Math.max(1, Math.round(L / len)), out = mem.alloc(Array, m + 1, "a curve's stations");
  for (let i = 0; i <= m; i++) out[i] = L * i / m;
  return out;
}

const resample = {
  name: 'resample', version: 1, category: 'modify',
  summary: 'Re-space every curve evenly (by segment length or count), optionally as a smooth curve through or near its points first. Float point attributes are carried along.',
  inputs: { min: 1, max: 1 },
  settings: {
    length: { type: 'number', default: 0.1, min: 1e-6, doc: 'About how long each segment is, in metres: the curve is cut into the whole number of even segments nearest that length.' },
    segments: { type: 'int', default: 0, min: 0, max: GEO_LIMITS.points, doc: 'A fixed number of segments per curve instead of a length (0 = use length).' },
    shape: { type: 'enum', values: ['straight', 'interpolate', 'bspline'], default: 'straight', doc: 'straight: the polyline as it is. interpolate: a Catmull-Rom curve through every point. bspline: a cubic B-spline (subdivision) curve that passes near the points and rounds corners off more; open curves keep their ends.' },
  },
  example: "g.resample('shore', outline, { length: 0.12, shape: 'interpolate' })",
  pitfalls: ['Loops (closed polygons, or polylines ending on their first point) stay loops: the output ends on its first point.', 'Polygons become polylines; closed polygons become loops.'],
  cook(ctx, [src], s) {
    const attrs = src.points.names().filter(a => src.points.get(a).type === 'f32' && a !== 'P').map(a => src.points.get(a));
    const dim = 3 + attrs.reduce((t, a) => t + a.size, 0);
    const pts = [], polys = [], mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'resample');
    // (a curve's points, copied into a plain array one curve at a time: the most one has, counted once)
    let most = 0; for (let p = 0; p < src.primCount; p++) most = Math.max(most, src.primStart[p + 1] - src.primStart[p]);
    mem.reserve(2 * most, `a curve's points (a plain array: ${most}, the most one has)`);
    let planned = 0;
    for (let p = 0; p < src.primCount; p++) {
      const a = src.primStart[p], b = src.primStart[p + 1];
      let ids = Array.from(src.vertPoint.subarray(a, b));
      if (ids.length < 2) continue;
      const loop = src.primClosed[p] === 1 || (ids.length > 2 && ids[0] === ids[ids.length - 1]);
      if (loop && ids[0] === ids[ids.length - 1]) ids = ids.slice(0, -1);
      const ctrl = [];
      for (const id of ids) { for (let c = 0; c < 3; c++) ctrl.push(src.P[id * 3 + c]); for (const at of attrs) for (let c = 0; c < at.size; c++) ctrl.push(at.data[id * at.size + c]); }
      let dense = s.shape === 'bspline' ? bspline(ctrl, dim, loop, 16) : s.shape === 'interpolate' ? catmullRom(ctrl, dim, loop, 16) : ctrl.slice();
      if (s.shape === 'straight' && loop) for (let c = 0; c < dim; c++) dense.push(ctrl[c]);
      const cum = arcLength(dense, dim), L = cum[cum.length - 1];
      // (the points every curve so far makes, held to the node's limits before this one's are made)
      planned += (s.segments || Math.max(1, Math.round(L / s.length))) + 1;
      plannedFits(ctx.limits, { points: planned, values: planned * dim }, `resample (${planned} points so far)`);
      const st = stations(L, s.segments, s.length, mem), n = st.length - 1;
      const out = at(dense, dim, cum, st);
      const base = pts.length / dim, count = loop ? n : n + 1;
      for (let i = 0; i < count; i++) for (let c = 0; c < dim; c++) pts.push(out[i * dim + c]);
      const poly = Array.from({ length: count }, (_, i) => base + i);
      if (loop) poly.push(base);
      polys.push(poly);
    }
    const np = pts.length / dim, P = new Float32Array(np * 3);
    const g = Geometry.fromPositions(P);
    const dst = attrs.map(at => g.points.add(at.name, 'f32', at.size).data);
    for (let i = 0; i < np; i++) {
      for (let c = 0; c < 3; c++) P[i * 3 + c] = pts[i * dim + c];
      let o = 3;
      attrs.forEach((at, k) => { for (let c = 0; c < at.size; c++) dst[k][i * at.size + c] = pts[i * dim + o + c]; o += at.size; });
    }
    g.setPolys(polys, false);
    return g;
  },
};

export default [resample];
