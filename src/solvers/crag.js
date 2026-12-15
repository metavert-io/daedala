// crag: craggy, jointed rock and the ice that collects on it, as a signed-distance field over a smooth base surface (a rock
// face's own distance field, coarse), for close-up ground near a path (a climbing route). Plain JS (Node and pages): the
// `crag` op meshes it; a page or a bake evaluates the same field to put things on the rock (anchors, ropes).
//
// The rock: the base split into blocks by three plane families, the beds (gently dipping) and two steep joint sets, each
// family's planes unevenly spaced and the joints staggered from bed to bed (they stop at the bed planes, as joints in
// layered rock do). Each block keeps a planar outer face, the base's tangent plane at its middle tilted a little and set out
// or back (some blocks proud, some recessed, a few fallen out: niches with roofs over them), sometimes with a corner cut
// off; open joints between them are cracks a few centimetres to a few decimetres wide, floored a metre or so down. Ledges
// are block tops along the beds; roofs their undersides over recessed blocks; corners and grooves where joints cross.
// The ice: water runs down the face from seeps and melting snow and freezes. Flows are traced down the base surface's fall
// line (they gather into its gullies and corners), widening as they go, frozen in stretches: a smooth ice surface over the
// rock up to a thickness, the proud blocks poking through thin ice, bulges where a flow crosses a ledge. Water ice and
// verglas show where the rock is wet: a wetness around every flow and in streaks down from ledges.
// The field mixes back into the base away from the path (band) and on gentle base (steep), and under a mask (0..1).
//
//   cragField({ base(x, y, z, g?) -> m (and g = [gx, gy, gz], its gradient, when given), path: [[x, y, z]...], mask?(x, z)
//     -> 0..1, flows?: [{ points, width, thick, wet }] (traced if not given: traceFlows), ...settings }) ->
//     { at(x, y, z) -> m, sample(x, y, z) -> { d, rock, ice, wet, crack, recess, block, weight }, weight(x, y, z),
//       pathAt(x, y, z) -> { s, d }, flows, settings }
//   traceFlows(field-like { base, path, weight }, settings) -> flows
//
// The work and memory, for a caller that holds them to a budget (the crag op; a page passes neither): cragField({ ...,
// work, mem }) with work anything with add(n) (a workCounter of geo/limits.js), in samples of the field (about a microsecond
// each): the path's search adds a 32nd of a sample for each cell of its grid it looks at, and the path's and the flows'
// bucket grids a quarter for each cell a segment is put in, counted before it is looked at or put in; mem (ctx, or a
// nodeMemory) is given what the bucket grids and the caches hold, as they grow (in values: GRID_WORDS a cell a segment is
// put in, LAT_WORDS a point of the distance's lattice and BLOCK_WORDS a block, each cache to the most it held at once).
import { perlin3 } from '../rand.js';

export const GRID_WORDS = 24, LAT_WORDS = 12, BLOCK_WORDS = 128;

const RAD = Math.PI / 180;
const unit = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
// a plane's normal from its strike (deg, its horizontal line's direction from +x toward +z) and dip (deg from level)
export const planeNormal = (strike, dip) => { const s = strike * RAD, d = dip * RAD, dd = s + Math.PI / 2; return unit([Math.sin(d) * Math.cos(dd), Math.cos(d), Math.sin(d) * Math.sin(dd)]); };
const hash = (a, b, c, seed) => {
  let h = (Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(c | 0, 0x9e3779b1) ^ Math.imul(seed | 0, 0x85ebca77)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0; h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0; return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export const CRAG_DEFAULTS = {
  band: [40, 55],              // full within band[0] m of the path, none past band[1]
  steep: [0.84, 0.66],         // by the base's normal y: none above steep[0] (gentle ground), all below steep[1]
  // the beds and two joint sets: spacing (m, each plane moved up to jitter x spacing), gap: the cracks' width range (m; most
  // tight, a few open), stagger: joints shifted from bed to bed by up to this share of their spacing
  beds: { dip: 22, dipDir: 100, spacing: 1.5, jitter: 0.35, gap: [0.02, 0.16] },
  joints: [{ strike: 10, dip: 84, spacing: 2.1, jitter: 0.4, gap: [0.03, 0.3], stagger: 1 }, { strike: 95, dip: 78, spacing: 2.9, jitter: 0.4, gap: [0.03, 0.24], stagger: 1 }],
  relief: 0.42,                // blocks stand out or back by up to this (m)
  swell: 0.5, swellScale: 8,   // and share a larger swell (m, at this scale m): buttresses and bays a few blocks across
  missing: 0.07, missingDepth: [0.55, 1.15],   // share of blocks fallen out, and how far back their place is
  tilt: 0.42, chamfer: 0.45,   // the outer face's tilt (slope of its turn), the share of blocks with a corner cut
  crackDepth: [0.45, 1.2],     // how far down the cracks are floored (m below the base)
  ice: { max: 0.42, bulge: 0.35, through: 1 },  // the ice's greatest thickness, bulges on ledges (m), and how flows show
  seed: 1,
};

// the nearest point of a polyline (3D), by a bucket grid of its segments: { s (arc length), d (distance), i (segment), t };
// the search grows ring by ring until no nearer segment can be left
const K3 = (a, b, c) => ((a + 40000) * 80021 + (b + 40000)) * 80039 + (c + 40000);
export function polylineIndex(points, cell = 12, { work = null, mem = null } = {}) {
  const n = points.length, cum = new Float64Array(n), grid = new Map();
  for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1], points[i][2] - points[i - 1][2]);
  // (the cells the segments are put in, counted before any is: a long segment is put in every cell of its box)
  if (work || mem) {
    const span = (lo, hi) => { const a = Math.floor(lo / cell), b = Math.floor(hi / cell); return b >= a ? b - a + 1 : 0; };
    let cells = 0;
    for (let i = 0; i + 1 < n; i++) { const A = points[i], B = points[i + 1]; cells += span(Math.min(A[0], B[0]) - 0.01, Math.max(A[0], B[0]) + 0.01) * span(Math.min(A[1], B[1]) - 0.01, Math.max(A[1], B[1]) + 0.01) * span(Math.min(A[2], B[2]) - 0.01, Math.max(A[2], B[2]) + 0.01); }
    work?.add(cells / 4); mem?.reserve(cells * GRID_WORDS, `the path's bucket grid (${cells} cells for its ${Math.max(0, n - 1)} segments)`);
  }
  for (let i = 0; i + 1 < n; i++) {
    const A = points[i], B = points[i + 1];
    for (let a = Math.floor((Math.min(A[0], B[0]) - 0.01) / cell); a <= Math.floor((Math.max(A[0], B[0]) + 0.01) / cell); a++)
      for (let b = Math.floor((Math.min(A[1], B[1]) - 0.01) / cell); b <= Math.floor((Math.max(A[1], B[1]) + 0.01) / cell); b++)
        for (let c = Math.floor((Math.min(A[2], B[2]) - 0.01) / cell); c <= Math.floor((Math.max(A[2], B[2]) + 0.01) / cell); c++) { const k = K3(a, b, c); let l = grid.get(k); if (!l) grid.set(k, l = []); l.push(i); }
  }
  const nearest = (x, y, z, reach = Infinity) => {
    let best = Infinity, bs = 0, bi = -1, bt = 0;
    const a0 = Math.floor(x / cell), b0 = Math.floor(y / cell), c0 = Math.floor(z / cell), rMax = Math.min(64, Math.ceil(reach / cell) + 1);
    for (let r = 0; r <= rMax; r++) {
      if (best < (r - 1) * cell) break;
      work?.add((2 * r + 1) ** 3 / 32);   // (the cube of cells it looks through for this ring)
      for (let a = a0 - r; a <= a0 + r; a++) for (let b = b0 - r; b <= b0 + r; b++) for (let c = c0 - r; c <= c0 + r; c++) {
        if (Math.max(Math.abs(a - a0), Math.abs(b - b0), Math.abs(c - c0)) !== r) continue;
        const l = grid.get(K3(a, b, c)); if (!l) continue;
        for (const i of l) {
          const A = points[i], B = points[i + 1], ex = B[0] - A[0], ey = B[1] - A[1], ez = B[2] - A[2], l2 = ex * ex + ey * ey + ez * ez || 1e-12;
          const t = Math.max(0, Math.min(1, ((x - A[0]) * ex + (y - A[1]) * ey + (z - A[2]) * ez) / l2)), d = Math.hypot(x - A[0] - ex * t, y - A[1] - ey * t, z - A[2] - ez * t);
          if (d < best) { best = d; bi = i; bt = t; bs = cum[i] + (cum[i + 1] - cum[i]) * t; }
        }
      }
    }
    return { d: best <= reach ? best : Infinity, s: bs, i: bi, t: bt };
  };
  // the distance alone, smooth enough for weights: trilinear over a lazily filled 2 m lattice
  const LC = 2, lat = new Map();
  let latHeld = 0;
  const latAt = (a, b, c) => { const k = K3(a, b, c); let v = lat.get(k); if (v === undefined) { v = nearest(a * LC, b * LC, c * LC, 400).d; if (!Number.isFinite(v)) v = 1e4; if (lat.size > 4e6) lat.clear(); if (mem && lat.size >= latHeld) { mem.reserve(LAT_WORDS, "the path distance's lattice"); latHeld = lat.size + 1; } lat.set(k, v); } return v; };
  const distance = (x, y, z) => {
    const fx = x / LC, fy = y / LC, fz = z / LC, a = Math.floor(fx), b = Math.floor(fy), c = Math.floor(fz), u = fx - a, v = fy - b, w = fz - c;
    const l = (bb, cc) => latAt(a, bb, cc) * (1 - u) + latAt(a + 1, bb, cc) * u;
    return (l(b, c) * (1 - v) + l(b + 1, c) * v) * (1 - w) + (l(b, c + 1) * (1 - v) + l(b + 1, c + 1) * v) * w;
  };
  return { nearest, distance, length: cum[n - 1] ?? 0, cum };
}

// water running down the base surface from sources in the band: each traced along the fall line on the base (gravity less its
// part along the base's normal), kept on the surface, to gentle ground, the band's edge or `maxLength`; frozen in stretches
// (the settings a trace uses: these, under what it is given)
export const flowSettings = (o = {}) => ({ count: 40, step: 0.6, maxLength: 140, minLength: 12, width: [0.35, 2.6], thick: [0.05, 0.42], icy: 0.62, stretch: 22, seed: 1, ...o });
// The steps a trace may take: each source's flow at most maxLength / step steps down the face (the work crag holds to
// WORK_LIMITS.crag before it traces)
export const flowWork = (o = {}) => { const S = flowSettings(o); return S.count * Math.ceil(S.maxLength / S.step); };
export function traceFlows(F, o = {}) {
  const S = flowSettings(o);
  const flows = [], g = [0, 0, 0];
  const path = F.path, idx = F.pathIndex, L = idx.length;
  for (let k = 0; k < S.count; k++) {
    // a source: along the path, out to either side within the band, on the base surface (projected along its gradient)
    const s0 = L * hash(k, 1, 0, S.seed), side = (hash(k, 2, 0, S.seed) * 2 - 1) * F.settings.band[0] * 0.9, up = hash(k, 3, 0, S.seed) * 25;
    let j = 0; while (j + 2 < path.length && idx.cum[j + 1] < s0) j++;
    const A = path[j], B = path[j + 1] ?? A, ex = B[0] - A[0], ez = B[2] - A[2], el = Math.hypot(ex, ez) || 1;
    let p = [A[0] - ez / el * side, A[1] + up, A[2] + ex / el * side];
    for (let it = 0; it < 12; it++) { const d = F.base(p[0], p[1], p[2], g), n = unit(g); p = [p[0] - n[0] * d, p[1] - n[1] * d, p[2] - n[2] * d]; if (Math.abs(d) < 0.01) break; }
    if (!(F.weight(p[0], p[1], p[2]) > 0.3)) continue;
    const pts = [p.slice()];
    let len = 0;
    for (let it = 0; it < S.maxLength / S.step; it++) {
      F.base(p[0], p[1], p[2], g); const n = unit(g);
      if (n[1] > 0.85) break;   // gentle ground: the water spreads and soaks in
      let dir = [-n[0] * n[1], -1 + n[1] * n[1], -n[2] * n[1]]; const dl = Math.hypot(...dir); if (dl < 0.2) break; dir = dir.map(v => v / dl);
      let q = [p[0] + dir[0] * S.step, p[1] + dir[1] * S.step, p[2] + dir[2] * S.step];
      for (let r = 0; r < 4; r++) { const d = F.base(q[0], q[1], q[2], g), m = unit(g); q = [q[0] - m[0] * d, q[1] - m[1] * d, q[2] - m[2] * d]; }
      if (q[1] > p[1] - 0.05 || !(F.weight(q[0], q[1], q[2]) > 0.25)) break;
      len += Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]); p = q; pts.push(p.slice());
    }
    if (len < S.minLength) continue;
    // per point: width and thickness grow downstream; frozen in stretches (noise along it), wet everywhere along it
    const n = pts.length, width = [], thick = [], wet = [];
    let s = 0;
    for (let i = 0; i < n; i++) {
      if (i) s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2]);
      const u = Math.min(1, s / 90), w = S.width[0] + (S.width[1] - S.width[0]) * Math.sqrt(u) * (0.75 + 0.5 * hash(k, 9, 0, S.seed));
      const frozen = smooth(-0.12, 0.12, perlin3(s / S.stretch, k * 1.37, 0.5, S.seed + 7) + (S.icy - 0.5) * 0.5);
      const t = (S.thick[0] + (S.thick[1] - S.thick[0]) * Math.sqrt(u)) * frozen * Math.min(1, s / 3) * Math.min(1, (len - s) / 2 + 0.3);
      width.push(+w.toFixed(3)); thick.push(+t.toFixed(3)); wet.push(1);
    }
    flows.push({ points: pts.map(q => q.map(v => +v.toFixed(3))), width, thick, wet });
  }
  return flows;
}

export function cragField(o) {
  const S = { ...CRAG_DEFAULTS, ...o, beds: { ...CRAG_DEFAULTS.beds, ...(o.beds ?? {}) }, ice: { ...CRAG_DEFAULTS.ice, ...(o.ice ?? {}) }, joints: o.joints ?? CRAG_DEFAULTS.joints };
  const base = o.base, mask = o.mask ?? null, seed = S.seed | 0, work = o.work ?? null, mem = o.mem ?? null;
  const pathIndex = polylineIndex(o.path, 12, { work, mem });
  const sets = [{ n: planeNormal((S.beds.dipDir ?? 0) - 90, S.beds.dip ?? 20), ...S.beds, stagger: 0 }, ...S.joints.map(j => ({ n: planeNormal(j.strike, j.dip ?? 85), ...j }))];
  // the families' frame and its inverse (u = M p: a point from its three plane coordinates)
  const M = sets.map(st => st.n), det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const D = det(M), Minv = [
    [(M[1][1] * M[2][2] - M[1][2] * M[2][1]) / D, (M[0][2] * M[2][1] - M[0][1] * M[2][2]) / D, (M[0][1] * M[1][2] - M[0][2] * M[1][1]) / D],
    [(M[1][2] * M[2][0] - M[1][0] * M[2][2]) / D, (M[0][0] * M[2][2] - M[0][2] * M[2][0]) / D, (M[0][2] * M[1][0] - M[0][0] * M[1][2]) / D],
    [(M[1][0] * M[2][1] - M[1][1] * M[2][0]) / D, (M[0][1] * M[2][0] - M[0][0] * M[2][1]) / D, (M[0][0] * M[1][1] - M[0][1] * M[1][0]) / D]];
  // plane k of family f: at (k + jitter (h - 0.5)) spacing, plus the family's stagger for a bed (joints)
  const plane = (f, k) => (k + sets[f].jitter * (hash(k, f, 11, seed) - 0.5)) * sets[f].spacing;
  const gapOf = (f, k) => { const G = sets[f].gap, h = hash(k, f, 13, seed); return G[0] + (G[1] - G[0]) * h * h * h; };
  const offset = (f, bed) => (f === 0 ? 0 : (sets[f].stagger ?? 0) * sets[f].spacing * hash(bed, f, 17, seed));
  const indexOf = (f, u) => { const sp = sets[f].spacing; let k = Math.floor(u / sp); if (u < plane(f, k)) k--; else if (u >= plane(f, k + 1)) k++; return k; };
  // per block: its middle, the outer face's plane, its corner cut, how far down its cracks go
  const cache = new Map(), g = [0, 0, 0];
  let blocksHeld = 0;
  const block = (b, j1, j2) => {
    const key = K3(b, j1, j2); let c = cache.get(key);
    if (c && c.b === b && c.j1 === j1 && c.j2 === j2) return c;
    const u = [(plane(0, b) + plane(0, b + 1)) / 2, (plane(1, j1) + plane(1, j1 + 1)) / 2 - offset(1, b), (plane(2, j2) + plane(2, j2 + 1)) / 2 - offset(2, b)];
    const c0 = [Minv[0][0] * u[0] + Minv[0][1] * u[1] + Minv[0][2] * u[2], Minv[1][0] * u[0] + Minv[1][1] * u[1] + Minv[1][2] * u[2], Minv[2][0] * u[0] + Minv[2][1] * u[1] + Minv[2][2] * u[2]];
    const b0 = base(c0[0], c0[1], c0[2], g), n0 = unit(g);
    const h = k => hash(b * 7 + k, j1 * 13 + k * 3, j2 * 29 + k * 5, seed + 101);
    // (the tangent directions, for the tilt)
    let t1 = unit([n0[2], 0, -n0[0]]); if (Math.hypot(n0[0], n0[2]) < 0.05) t1 = [1, 0, 0];
    const t2 = unit([n0[1] * t1[2] - n0[2] * t1[1], n0[2] * t1[0] - n0[0] * t1[2], n0[0] * t1[1] - n0[1] * t1[0]]);
    const ta = (h(1) - 0.5) * 2 * S.tilt, tb = (h(2) - 0.5) * 2 * S.tilt, nf = unit([n0[0] + t1[0] * ta + t2[0] * tb, n0[1] + t1[1] * ta + t2[1] * tb, n0[2] + t1[2] * ta + t2[2] * tb]);
    // (how far it stands out: its own, the shared swell, or fallen out)
    const sw = perlin3(c0[0] / S.swellScale, c0[1] / S.swellScale, c0[2] / S.swellScale, seed + 3) * 2 * S.swell;
    let out = (h(3) - 0.5) * 2 * S.relief + sw;
    const gone = h(4) < S.missing; if (gone) out = -(S.missingDepth[0] + (S.missingDepth[1] - S.missingDepth[0]) * h(5)) + Math.min(0, sw);
    // (a corner cut: a second plane, turned further, set back from the face's edge)
    let ch = null;
    if (h(6) < S.chamfer) { const ca = (h(7) - 0.5) * 2.6, cb = (h(8) - 0.5) * 2.6, nc = unit([nf[0] + t1[0] * ca + t2[0] * cb, nf[1] + t1[1] * ca + t2[1] * cb, nf[2] + t1[2] * ca + t2[2] * cb]); ch = { n: nc, o: 0.35 + 0.5 * h(9) }; }
    // (its walls: the planes either side in each family, the cracks' widths, the joints' offsets for its bed)
    const pl = [plane(0, b), plane(0, b + 1), plane(1, j1), plane(1, j1 + 1), plane(2, j2), plane(2, j2 + 1)];
    const gp = [gapOf(0, b), gapOf(0, b + 1), gapOf(1, j1), gapOf(1, j1 + 1), gapOf(2, j2), gapOf(2, j2 + 1)].map(v => v * 0.5);
    c = { b, j1, j2, c0, b0, nf, out, ch, pl, gp, o1: offset(1, b), o2: offset(2, b), depth: S.crackDepth[0] + (S.crackDepth[1] - S.crackDepth[0]) * h(10), id: h(11), gone };
    if (cache.size > 200000) cache.clear();
    if (mem && cache.size >= blocksHeld) { mem.reserve(BLOCK_WORDS, "the blocks' cache"); blocksHeld = cache.size + 1; }
    cache.set(key, c); return c;
  };
  // one block's distance at (x, y, z) (negative inside); blockWall: whether a wall (1) or its face (0) is the nearest bound
  let blockWall = 0;
  const blockAt = (c, x, y, z, u0, u1r, u2r, w) => {
    const dx = x - c.c0[0], dy = y - c.c0[1], dz = z - c.c0[2], o = c.b0 - c.out * w;
    let v = c.nf[0] * dx + c.nf[1] * dy + c.nf[2] * dz + o;
    if (c.ch) { const fc = c.ch.n[0] * dx + c.ch.n[1] * dy + c.ch.n[2] * dz + o - c.ch.o * w; if (fc > v) v = fc; }
    // walls (the cracks' half widths inside them)
    const P = c.pl, G = c.gp, u1 = u1r + c.o1, u2 = u2r + c.o2;
    const wd = Math.min(u0 - P[0] - G[0] * w, P[1] - G[1] * w - u0, u1 - P[2] - G[2] * w, P[3] - G[3] * w - u1, u2 - P[4] - G[4] * w, P[5] - G[5] * w - u2);
    blockWall = 0; if (-wd > v) { v = -wd; blockWall = 1; }
    return v;
  };
  const gp = [0, 0, 0];
  const weight = (x, y, z) => {
    const d = pathIndex.distance(x, y, z);
    if (!(d < S.band[1])) return 0;
    base(x, y, z, gp); const l = Math.hypot(gp[0], gp[1], gp[2]) || 1;
    return smooth(S.band[1], S.band[0], d) * smooth(S.steep[0], S.steep[1], gp[1] / l) * (mask ? mask(x, z) : 1);
  };
  // the ice flows: given, or traced on the base
  const F = { base, path: o.path, pathIndex, weight: (x, y, z) => weight(x, y, z), settings: S };
  const flows = o.flows ?? traceFlows(F, { seed: seed + 5, ...(o.flowSettings ?? {}) });
  // (the field reads the flows at about 2 m a segment)
  const coarse = fl => { const keep = [0]; let acc = 0; for (let i = 1; i < fl.points.length; i++) { const a = fl.points[i - 1], b = fl.points[i]; acc += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]); if (acc >= 2 || i === fl.points.length - 1) { keep.push(i); acc = 0; } } return { points: keep.map(i => fl.points[i]), width: keep.map(i => fl.width[i]), thick: keep.map(i => fl.thick[i]) }; };
  // (a bucket grid of the flows' segments)
  const FC = 6, fgrid = new Map(), fkey = K3, fsegs = [], coarsened = flows.map(coarse);
  // (the cells the segments are put in, counted before any is: a wide flow's segment is put in every cell round it)
  if (work || mem) {
    let cells = 0, segs = 0;
    for (const fl of coarsened) for (let i = 0; i + 1 < fl.points.length; i++) {
      const A = fl.points[i], B = fl.points[i + 1], r = Math.max(fl.width[i], fl.width[i + 1]) * 2.6 + 0.6;
      const span = c => { const a0 = Math.floor((Math.min(A[c], B[c]) - r) / FC), a1 = Math.floor((Math.max(A[c], B[c]) + r) / FC); return a1 >= a0 ? a1 - a0 + 1 : 0; };
      cells += span(0) * span(1) * span(2); segs++;
    }
    work?.add(cells / 4); mem?.reserve(cells * GRID_WORDS, `the flows' bucket grid (${cells} cells for their ${segs} segments)`);
  }
  for (const fl of coarsened) { for (let i = 0; i + 1 < fl.points.length; i++) {
    const A = fl.points[i], B = fl.points[i + 1], r = Math.max(fl.width[i], fl.width[i + 1]) * 2.6 + 0.6, q = fsegs.length;
    fsegs.push([A, B, fl.width[i], fl.width[i + 1], fl.thick[i], fl.thick[i + 1]]);
    for (let a = Math.floor((Math.min(A[0], B[0]) - r) / FC); a <= Math.floor((Math.max(A[0], B[0]) + r) / FC); a++)
      for (let b = Math.floor((Math.min(A[1], B[1]) - r) / FC); b <= Math.floor((Math.max(A[1], B[1]) + r) / FC); b++)
        for (let c = Math.floor((Math.min(A[2], B[2]) - r) / FC); c <= Math.floor((Math.max(A[2], B[2]) + r) / FC); c++) { const k = fkey(a, b, c); let l = fgrid.get(k); if (!l) fgrid.set(k, l = []); l.push(q); }
  } }
  // the ice's thickness at p (m; very negative off the flows: iceT) and how wet the rock is (0..1: iceWet)
  let iceT = -4, iceWet = 0;
  const iceAt = (x, y, z) => {
    const l = fgrid.get(fkey(Math.floor(x / FC), Math.floor(y / FC), Math.floor(z / FC)));
    let t = -4, wet = 0, lens = 0;
    if (l) for (let k = 0; k < l.length; k++) {
      const sg = fsegs[l[k]], A = sg[0], B = sg[1], ex = B[0] - A[0], ey = B[1] - A[1], ez = B[2] - A[2], l2 = ex * ex + ey * ey + ez * ez || 1e-12;
      const u = Math.max(0, Math.min(1, ((x - A[0]) * ex + (y - A[1]) * ey + (z - A[2]) * ez) / l2)), qx = x - A[0] - ex * u, qy = y - A[1] - ey * u, qz = z - A[2] - ez * u, d = Math.sqrt(qx * qx + qy * qy + qz * qz);
      const w = sg[2] + (sg[3] - sg[2]) * u, th = sg[4] + (sg[5] - sg[4]) * u;
      const wt = 1 - smooth(w * 0.8, w * 2.6 + 0.6, d); if (wt > wet) wet = wt;
      if (th > 0.003) {
        // (a lens across the flow, rounded at its edges)
        const across = 1 - (d / w) * (d / w);
        if (across > 0) { const tt = th * Math.sqrt(across); if (tt > lens) lens = tt; }
        else { const tt = -4 * smooth(0, 0.25, d / w - 1); if (tt > t) t = tt; }
      }
    }
    // (frozen ripples and bulges along it)
    if (lens > 0) t = Math.min(S.ice.max * 1.6, lens * (1 + 0.22 * perlin3(x / 0.9, y / 0.35, z / 0.9, seed + 21) + S.ice.bulge * Math.max(0, perlin3(x / 2.2, y / 1.6, z / 2.2, seed + 23))));
    iceT = t; iceWet = wet;
  };
  // streaks down from the beds: seeps (wet, no ice), a few centimetres wide, metres long
  const seep = (x, y, z) => Math.max(0, perlin3(x / 0.55 + z * 0.3, y / 7, z / 0.55 - x * 0.3, seed + 31) * 2.2 - 0.9);
  const ug = [0, 0, 0], n0s = sets[0].n, n1s = sets[1].n, n2s = sets[2].n;
  const evaluate = (x, y, z, full) => {
    const b = base(x, y, z, ug), gl = Math.hypot(ug[0], ug[1], ug[2]) || 1, d0 = pathIndex.distance(x, y, z);
    const w = d0 < S.band[1] ? smooth(S.band[1], S.band[0], d0) * smooth(S.steep[0], S.steep[1], ug[1] / gl) * (mask ? mask(x, z) : 1) : 0;
    if (!(w > 0.001)) return full ? { d: b, rock: b, ice: 0, wet: 0, crack: 0, recess: Math.max(0, -b), proud: Math.max(0, b), block: 0, gone: 0, weight: 0, base: b } : b;
    const u0 = x * n0s[0] + y * n0s[1] + z * n0s[2], u1 = x * n1s[0] + y * n1s[1] + z * n1s[2], u2 = x * n2s[0] + y * n2s[1] + z * n2s[2];
    const bi = indexOf(0, u0);
    let best = Infinity, bw = 0, bc = null;
    for (let db = -1; db <= 1; db++) {
      const bb = bi + db, o1 = offset(1, bb), o2 = offset(2, bb), j1 = indexOf(1, u1 + o1), j2 = indexOf(2, u2 + o2);
      for (let q = 0; q < (db === 0 ? 5 : 1); q++) {
        const c = block(bb, j1 + (q === 1 ? -1 : q === 2 ? 1 : 0), j2 + (q === 3 ? -1 : q === 4 ? 1 : 0)), v = blockAt(c, x, y, z, u0, u1, u2, w);
        if (v < best) { best = v; bw = blockWall; bc = c; }
      }
    }
    // the cracks' floors: the base a metre or so down
    const floor = b + (bc ? bc.depth : 0.8) * w;
    let rock = best, crack = bw;
    if (floor < rock) { rock = floor; crack = 1; }
    rock = b + (rock - b) * Math.min(1, w * 1.4);
    // the ice over it
    iceAt(x, y, z);
    const ice = b - iceT * w, d = Math.min(rock, ice);
    if (!full) return d;
    const wet = Math.max(iceWet, seep(x, y, z) * smooth(0.75, 0.35, ug[1] / gl) * 0.7) * w;
    return { d, rock, ice: rock > ice ? Math.max(0, rock - ice) : 0, wet, crack, recess: Math.max(0, -b), proud: Math.max(0, b), block: bc ? bc.id : 0, gone: bc?.gone ? 1 : 0, weight: w, base: b };
  };
  return {
    settings: S, flows, pathIndex,
    at: (x, y, z) => evaluate(x, y, z, false),
    sample: (x, y, z) => evaluate(x, y, z, true),
    weight: (x, y, z) => weight(x, y, z),
    pathAt: (x, y, z, reach = Infinity) => pathIndex.nearest(x, y, z, reach),
  };
}

// a volume's trilinear sampler (samples at box0 + i dx, x fastest, then y, then z; clamped inside), with its gradient by
// central differences half a cell wide when g is given: the crag's base, the same in the op and in a page or bake that reads
// the volume back
export function volumeSampler({ data, dims, box0, dx }) {
  const [n0, n1, n2] = dims;
  const tri = (x, y, z) => {
    const fx = Math.min(n0 - 1.000001, Math.max(0, (x - box0[0]) / dx)), fy = Math.min(n1 - 1.000001, Math.max(0, (y - box0[1]) / dx)), fz = Math.min(n2 - 1.000001, Math.max(0, (z - box0[2]) / dx));
    const i = Math.floor(fx), j = Math.floor(fy), k = Math.floor(fz), u = fx - i, w = fy - j, s = fz - k, c = (k * n1 + j) * n0 + i, sy = n0, sz = n0 * n1;
    const a = data[c] * (1 - u) + data[c + 1] * u, b = data[c + sy] * (1 - u) + data[c + sy + 1] * u, e = data[c + sz] * (1 - u) + data[c + sz + 1] * u, f = data[c + sz + sy] * (1 - u) + data[c + sz + sy + 1] * u;
    return (a * (1 - w) + b * w) * (1 - s) + (e * (1 - w) + f * w) * s;
  };
  const h = dx * 0.5;
  return (x, y, z, g) => {
    if (g) { g[0] = (tri(x + h, y, z) - tri(x - h, y, z)) / (2 * h); g[1] = (tri(x, y + h, z) - tri(x, y - h, z)) / (2 * h); g[2] = (tri(x, y, z + h) - tri(x, y, z - h)) / (2 * h); }
    return tri(x, y, z);
  };
}
// a height field layer's bilinear sampler (samples at origin + (i + 0.5) dx: a Daedala field's cell centres), clamped
export function gridSampler2({ data, nx, nz, origin, dx }) {
  return (x, z) => {
    const fx = Math.min(nx - 1.000001, Math.max(0, (x - origin[0]) / dx - 0.5)), fz = Math.min(nz - 1.000001, Math.max(0, (z - origin[1]) / dx - 0.5)), i = Math.floor(fx), k = Math.floor(fz), u = fx - i, v = fz - k, c = k * nx + i;
    return (data[c] * (1 - u) + data[c + 1] * u) * (1 - v) + (data[c + nx] * (1 - u) + data[c + nx + 1] * u) * v;
  };
}
