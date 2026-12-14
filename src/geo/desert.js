// Desert plants modelled whole, by species, as a botanist would describe them (plain JavaScript; the desertplant op wraps it):
// saguaro, teddy-bear and chain-fruit cholla, prickly pear, ocotillo, barrel cactus, palo verde, mesquite, creosote bush and
// brittlebush. Metres, y up, the plant's foot at the origin.
//
// Every builder writes into a PlantMesh: triangles, and per point what a page shades by:
//   mat    0 body (opaque surfaces), 1 spine (thin needles, drawn from both sides), 2 card (a foliage card: the twig op's
//          desert sprays through an atlas), 3 fuzz (a soft shell of spines round a cholla joint or a barrel, seen from afar)
//   part   PART below: what the surface is (green skin, cork, bark, spine, fruit, flower, cavity, felt, card, fuzz, pad,
//          pod, leaf, dead)
//   along  metres along the stem, arm, joint, cane or branch from its own base (areoles, nodes and bands are spaced by it)
//   crest  0..1: 1 on a rib's crest, 0 in the groove between ribs (cacti); for cards and fuzz, the depth in the crown
//          (0 the outside, 1 deep inside: darker)
//   tone   0..1, a value per stem, joint, pad or branch (colour variety)
//   u, v   a card's texture coordinates (0..1, v along its twig), a pad's own coordinates (metres), a fuzz shell's (round
//          the joint, along it)
//   kind   which atlas cell a card shows; for pads the face (0, 1); for spines 0 living, 1 dead and grey
//   sway   0..1: how much the wind moves it (0 at the foot, 1 at the most limber tips)
// Normals are smooth over each body and given for cards (the crown's own normal, so a crown shades as one mass).
//
// Levels of detail: lod 0 is for close up (spines as needles, fine rings), lod 1 the middle distance (no needles; a fuzz
// shell where spines make the look), lod 2 the far mesh (few sides, cards only where they make the silhouette).
import { rng as mulberry, hash01 } from '../rand.js';
import { GEO_LIMITS, overLimit } from './limits.js';

export const PART = { skin: 0, cork: 1, bark: 2, spine: 3, fruit: 4, flower: 5, cavity: 6, felt: 7, card: 8, fuzz: 9, pad: 10, pod: 11, leaf: 12, dead: 13 };
export const MAT = { body: 0, spine: 1, card: 2, fuzz: 3 };
export const SPECIES = ['saguaro', 'teddybear', 'chainfruit', 'pricklypear', 'ocotillo', 'barrel', 'paloverde', 'mesquite', 'creosote', 'brittlebush'];
// the atlas cells the cards use: the twig op's desert sprays, four variants each, in this order (cell = 4 * index + variant)
export const SPRAYS = ['creosote', 'paloverde', 'mesquite', 'brittlebush', 'ocotillo'];

const PI = Math.PI, TAU = 2 * PI;
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const madd = (a, b, k) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = a => Math.hypot(a[0], a[1], a[2]);
const unit = a => { const l = len(a); return l > 1e-12 ? mul(a, 1 / l) : [0, 1, 0]; };
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;
// rotate v about a unit axis by angle
const rotv = (v, k, a) => { const c = Math.cos(a), s = Math.sin(a), d = dot(k, v); return add(add(mul(v, c), mul(cross(k, v), s)), mul(k, d * (1 - c))); };
// any unit vector perpendicular to a
const perp = a => unit(Math.abs(a[1]) < 0.9 ? cross(a, [0, 1, 0]) : cross(a, [1, 0, 0]));
// a direction from an azimuth (radians, from +x toward +z) and an elevation above the horizontal
const dirAE = (az, el) => [Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el)];

/** Seeded randomness for one plant. */
export class Rnd {
  constructor(...seeds) { this.r = mulberry(Math.floor(hash01(...seeds.map(s => Math.round(s))) * 4294967296)); }
  random() { return this.r(); }
  u(a = 0, b = 1) { return a + (b - a) * this.r(); }
  i(lo, hi) { return lo + Math.floor(this.r() * (hi - lo + 1)); }
  n(mu = 0, sd = 1) { const a = 1 - this.r(), b = this.r(); return mu + sd * Math.sqrt(-2 * Math.log(a)) * Math.cos(TAU * b); }
  pick(arr) { return arr[Math.floor(this.r() * arr.length)]; }
  chance(p) { return this.r() < p; }
}

// a separate stream for detail (spines, leaves, cards), drawn whatever the level of detail, so every level shares one structure
export const fork = rnd => new Rnd(Math.floor(rnd.random() * 1e9));

// cheap smooth 1D and 3D value noise for shapes (deterministic by seed)
const h1 = (i, s) => hash01(i, s) * 2 - 1;
export function noise1(x, s = 0) { const i = Math.floor(x), f = x - i, w = f * f * (3 - 2 * f); return lerp(h1(i, s), h1(i + 1, s), w); }

const DEF = { part: 0, along: 0, crest: 0, tone: 0, u: 0, v: 0, kind: 0, sway: 0, mat: 0 };
export const ATTRS = Object.keys(DEF);

/** The accumulator: points with their values, triangles, and fixed normals where a builder gives them. */
export class PlantMesh {
  constructor() { this.P = []; this.T = []; this.A = Object.fromEntries(ATTRS.map(k => [k, []])); this.NF = []; }
  get n() { return this.P.length / 3; }
  vert(p, at = {}, N = null) {
    // (checked as it grows: a plant never holds more than GEO_LIMITS.builder points)
    if (this.P.length >= GEO_LIMITS.builder * 3) overLimit(`a desert plant's mesh: more than GEO_LIMITS.builder (${GEO_LIMITS.builder}) points`, 'Lower its height, ribs, arms or level of detail.');
    this.P.push(p[0], p[1], p[2]);
    for (const k of ATTRS) this.A[k].push(at[k] ?? DEF[k]);
    this.NF.push(N);
    return this.n - 1;
  }
  tri(a, b, c) { if (this.T.length >= GEO_LIMITS.prims * 3) overLimit(`a desert plant's mesh: more than GEO_LIMITS.prims (${GEO_LIMITS.prims}) triangles`); this.T.push(a, b, c); }
  quad(a, b, c, d) { if (this.T.length >= GEO_LIMITS.prims * 3) overLimit(`a desert plant's mesh: more than GEO_LIMITS.prims (${GEO_LIMITS.prims}) triangles`); this.T.push(a, b, c, a, c, d); }
  /** Rows of point indices (all the same length): quads between them; wrap closes each row into a ring. */
  strip(rows, wrap = true) {
    for (let r = 0; r + 1 < rows.length; r++) {
      const A = rows[r], B = rows[r + 1], n = A.length;
      for (let j = 0; j < (wrap ? n : n - 1); j++) { const j1 = (j + 1) % n; this.quad(A[j], A[j1], B[j1], B[j]); }
    }
  }
  /** Smooth normals from the triangles (area-weighted), the given ones kept. */
  normals() {
    const n = this.n, N = new Float32Array(n * 3), P = this.P, T = this.T;
    for (let t = 0; t < T.length; t += 3) {
      const a = T[t] * 3, b = T[t + 1] * 3, c = T[t + 2] * 3;
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      for (const k of [a, b, c]) { N[k] += nx; N[k + 1] += ny; N[k + 2] += nz; }
    }
    for (let i = 0; i < n; i++) {
      const f = this.NF[i];
      if (f) { N[i * 3] = f[0]; N[i * 3 + 1] = f[1]; N[i * 3 + 2] = f[2]; continue; }
      const l = Math.hypot(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]);
      if (l > 0) { N[i * 3] /= l; N[i * 3 + 1] /= l; N[i * 3 + 2] /= l; } else N[i * 3 + 1] = 1;
    }
    return N;
  }
  /** Turn and move everything added from point `from` on (a 3x3 rotation as rows, then a translation). */
  transform(M, t = [0, 0, 0], from = 0) {
    for (let i = from; i < this.n; i++) {
      const x = this.P[i * 3], y = this.P[i * 3 + 1], z = this.P[i * 3 + 2];
      this.P[i * 3] = M[0][0] * x + M[0][1] * y + M[0][2] * z + t[0];
      this.P[i * 3 + 1] = M[1][0] * x + M[1][1] * y + M[1][2] * z + t[1];
      this.P[i * 3 + 2] = M[2][0] * x + M[2][1] * y + M[2][2] * z + t[2];
      const f = this.NF[i];
      if (f) this.NF[i] = [M[0][0] * f[0] + M[0][1] * f[1] + M[0][2] * f[2], M[1][0] * f[0] + M[1][1] * f[1] + M[1][2] * f[2], M[2][0] * f[0] + M[2][1] * f[1] + M[2][2] * f[2]];
    }
  }
  bbox() { const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < this.P.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], this.P[i + k]); hi[k] = Math.max(hi[k], this.P[i + k]); } return { min: lo, max: hi }; }
}
// a rotation (rows) about a unit axis
export function rotM(k, a) {
  const [x, y, z] = unit(k), c = Math.cos(a), s = Math.sin(a), C = 1 - c;
  return [[c + x * x * C, x * y * C - z * s, x * z * C + y * s], [y * x * C + z * s, c + y * y * C, y * z * C - x * s], [z * x * C - y * s, z * y * C + x * s, c + z * z * C]];
}

// ------------------------------------------------------------------ paths and frames
/** Resample a polyline (or a function of t in 0..1) at about `step` metres: points, tangents, normals (parallel transport), s. */
export function frames(pts, step) {
  let L = 0; const cum = [0];
  for (let i = 1; i < pts.length; i++) { L += len(sub(pts[i], pts[i - 1])); cum.push(L); }
  const n = Math.max(2, Math.ceil(L / step) + 1), out = [];
  // (a ring at every step: no more of them than a mesh may have points)
  if (!(n <= GEO_LIMITS.builder)) overLimit(`a path of ${L} m in steps of ${step} m: more than GEO_LIMITS.builder (${GEO_LIMITS.builder}) rings`);
  let k = 0;
  for (let i = 0; i < n; i++) {
    const s = L * i / (n - 1);
    while (k < pts.length - 2 && cum[k + 1] < s) k++;
    const f = cum[k + 1] > cum[k] ? (s - cum[k]) / (cum[k + 1] - cum[k]) : 0;
    out.push({ p: add(pts[k], mul(sub(pts[k + 1], pts[k]), f)), s });
  }
  for (let i = 0; i < n; i++) out[i].t = unit(sub(out[Math.min(n - 1, i + 1)].p, out[Math.max(0, i - 1)].p));
  let N1 = perp(out[0].t);
  for (let i = 0; i < n; i++) {
    const t = out[i].t; N1 = unit(sub(N1, mul(t, dot(N1, t))));
    out[i].n1 = N1; out[i].n2 = cross(t, N1);
  }
  return { st: out, length: L };
}
/** A smooth path through control points (centripetal Catmull-Rom), as a dense polyline. */
export function spline(C, per = 12) {
  if (C.length < 3) return C;
  const P = [mul(add(C[0], mul(sub(C[0], C[1]), -1)), 1), ...C, add(C[C.length - 1], sub(C[C.length - 1], C[C.length - 2]))];
  P[0] = sub(mul(C[0], 2), C[1]);
  const out = [];
  for (let i = 1; i < P.length - 2; i++) {
    const p0 = P[i - 1], p1 = P[i], p2 = P[i + 1], p3 = P[i + 2];
    for (let j = 0; j < per; j++) {
      const t = j / per, t2 = t * t, t3 = t2 * t;
      out.push([0, 1, 2].map(k => 0.5 * (2 * p1[k] + (-p0[k] + p2[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2 + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3)));
    }
  }
  out.push(C[C.length - 1]);
  return out;
}

// the most rings a stem's dome closes with (the plants' own domes need 12 at most)
const DOME_RINGS = 32;
/**
 * A stem round a path: rings every `step` m of `sides` points, its section r(s, theta) (ribs as pleats, tubercles, caps),
 * values per point from at(s, theta, crest, p). caps: [bottom, top] 'dome' | 'open' | 'flat'. Returns the ring rows.
 *  radius(s) the radius at s (m along); ribs; depth(s) the pleats' depth as a share of the radius; shape(s, th) a further
 *  factor (tubercles, holes); phase: where the first rib stands.
 */
export function stem(m, path, { step, sides, radius, ribs = 0, depth = () => 0, sharp = 1, shape = null, phase = 0, at = () => ({}), cap = ['open', 'dome'], capLen = null, offset = null }) {
  const { st, length: L } = frames(path, step);
  const R0 = radius(L), cl = cap[1] === 'dome' ? (capLen ?? R0 * 0.9) : 0;
  const rows = [];
  // the dome: extra rings past the path's end, closing over the top (the path is extended along its last tangent); at
  // most DOME_RINGS (a short stem's step is tied to its length, the dome to its radius: an all but flat plant asked for
  // hundreds of millions)
  const extra = cl > 0 ? Math.min(DOME_RINGS, Math.max(2, Math.ceil(cl / Math.min(step, R0 * 0.35)))) : 0;
  const ring = (c, s, rad, dep, n1, n2, t) => {
    const row = [];
    for (let j = 0; j < sides; j++) {
      const th = phase + TAU * j / sides, cw = ribs ? Math.cos(th * ribs) : 1;
      // a pleat: full radius on the crest, (1 - depth) in the groove; sharp > 1 narrows the crest
      const crest = ribs ? Math.pow((1 + cw) / 2, sharp) : 1;
      let r = rad * (1 - dep * (1 - crest));
      if (shape) r *= shape(s, th);
      const d = add(mul(n1, Math.cos(th)), mul(n2, Math.sin(th)));
      const p = madd(c, d, r);
      row.push(m.vert(offset ? offset(p, s, th) : p, { crest, along: s, ...at(s, th, crest, p, d) }));
    }
    return row;
  };
  for (const f of st) rows.push(ring(f.p, f.s, radius(f.s), depth(f.s), f.n1, f.n2, f.t));
  if (extra) {
    const f = st[st.length - 1];
    for (let k = 1; k <= extra; k++) {
      const a = k / extra * PI / 2, s = L + Math.sin(a) * cl, rad = radius(L) * Math.cos(a);
      if (k === extra) { const tip = madd(f.p, f.t, cl); const i = m.vert(tip, { crest: 1, along: s, ...at(s, 0, 1, tip, f.t) }); rows.push(Array(sides).fill(i)); }
      else rows.push(ring(madd(f.p, f.t, Math.sin(a) * cl), s, rad, depth(L) * Math.cos(a), f.n1, f.n2, f.t));
    }
  }
  m.strip(rows);
  if (cap[0] === 'flat' || cap[0] === 'dome') {
    const f = st[0], c = m.vert(f.p, { along: 0, ...at(0, 0, 1, f.p, mul(f.t, -1)) });
    const r0 = rows[0]; for (let j = 0; j < sides; j++) m.tri(c, r0[(j + 1) % sides], r0[j]);
  }
  return { rows, st, length: L };
}

// a thin needle: a flat triangle from base along dir, turned to face the side
function needle(m, base, dir, L, w, at, side = null) {
  const s = side ?? perp(dir), a = madd(base, s, w / 2), b = madd(base, s, -w / 2), tip = madd(base, dir, L);
  const nrm = unit(cross(s, dir));
  const i = m.vert(a, at, nrm), j = m.vert(b, at, nrm), k = m.vert(tip, { ...at, sway: at.sway ?? 0 }, nrm);
  m.tri(i, j, k);
}
// a hooked needle (a barrel's central spine): two segments, the last bent back
function hooked(m, base, dir, L, w, hookAxis, at) {
  const mid = madd(base, dir, L * 0.82), d2 = rotv(dir, hookAxis, 1.9), s = unit(cross(dir, hookAxis));
  const a = madd(base, s, w / 2), b = madd(base, s, -w / 2), c = madd(mid, s, w * 0.35), d = madd(mid, s, -w * 0.35), tip = madd(mid, d2, L * 0.12);
  const nrm = hookAxis;
  const ia = m.vert(a, at, nrm), ib = m.vert(b, at, nrm), ic = m.vert(c, at, nrm), id = m.vert(d, at, nrm), it = m.vert(tip, at, nrm);
  m.quad(ia, ib, id, ic); m.tri(ic, id, it);
}
// a closed lumpy egg (fruit, fallen joints): from base along axis, length L, radius R
function egg(m, base, axis, L, R, sides, rings, at, bulge = 0.55) {
  const a = unit(axis), n1 = perp(a), n2 = cross(a, n1), rows = [];
  for (let i = 0; i <= rings; i++) {
    const t = i / rings, r = R * Math.pow(Math.sin(PI * clamp(t, 0, 1)), 0.6) * (1 + (t - bulge) * 0.25);
    const c = madd(base, a, t * L), row = [];
    if (i === 0 || i === rings) { const k = m.vert(c, { ...at, along: t * L }); rows.push(Array(sides).fill(k)); continue; }
    for (let j = 0; j < sides; j++) { const th = TAU * j / sides; row.push(m.vert(madd(c, add(mul(n1, Math.cos(th)), mul(n2, Math.sin(th))), r), { ...at, along: t * L })); }
    rows.push(row);
  }
  m.strip(rows);
}
// a flat card: centre c, along v (unit, the twig's way: v = 0 at its foot), facing n; w x h; the cell and the crown normal
function card(m, foot, vdir, n, w, h, at, Nc) {
  const v = unit(vdir), uu = unit(cross(n, v)), nn = cross(v, uu);
  const c0 = madd(foot, uu, -w / 2), c1 = madd(foot, uu, w / 2), c2 = madd(c1, v, h), c3 = madd(c0, v, h);
  const N = Nc ?? nn;
  const a = m.vert(c0, { ...at, u: 0, v: 0, mat: MAT.card, part: PART.card }, N), b = m.vert(c1, { ...at, u: 1, v: 0, mat: MAT.card, part: PART.card }, N);
  const c = m.vert(c2, { ...at, u: 1, v: 1, mat: MAT.card, part: PART.card, sway: Math.min(1, (at.sway ?? 0) + 0.15) }, N), d = m.vert(c3, { ...at, u: 0, v: 1, mat: MAT.card, part: PART.card, sway: Math.min(1, (at.sway ?? 0) + 0.15) }, N);
  m.quad(a, b, c, d);
}

// ================================================================== saguaro (Carnegiea gigantea)
// A column 3 to 12 m tall of 12 to 24 pleated ribs; areoles every 2 to 3 cm along the crests, each with a dozen or more
// grey spines; arms from about 2.5 m on plants old enough (roughly 50 to 75 years), growing out and then up; a corky
// grey-brown skirt at the foot of old ones; now and then a woodpecker's cavity with its callused rim.
export function saguaro(m, rnd, { height = 7, lod = 0, arms = null, ribs = null, holes = null }) {
  const H = height, R = clamp(0.16 + 0.018 * H, 0.17, 0.36) * rnd.u(0.9, 1.1), nRib = ribs ?? Math.round(clamp(12 + H * 1.1 + rnd.n(0, 1.5), 12, 24));
  const per = [6, 3, 2][lod], step = [0.03, 0.2, 0.5][lod], sides = nRib * per;
  const age = clamp((H - 2) / 9, 0, 1), tone = rnd.u(0, 1);
  // growth bands: drought years leave slight waists along the trunk
  const bands = Array.from({ length: 6 }, () => [rnd.u(0.8, H - 0.5), rnd.u(0.025, 0.06), rnd.u(0.15, 0.4)]);
  const radius = s => {
    let r = R * (0.9 + 0.1 * Math.sin(PI * clamp(s / H, 0, 1)) + 0.05 * sstep(0, 0.4, s) - (age > 0.5 ? 0.06 * (1 - sstep(0, 0.6, s)) : 0));
    for (const [c, a, w] of bands) r *= 1 - a * Math.exp(-((s - c) ** 2) / (2 * w * w));
    return r;
  };
  // the cork skirt: up to 1.5 m on old plants, ragged
  const corkH = age > 0.45 ? (age - 0.4) * 2.4 : 0, cs = rnd.u(0, 100);
  // cavities: on old plants, one or two, 3 to 6 m up (r 2.5 cm, a callused rim to 4 cm)
  const nh = holes ?? (age > 0.4 && rnd.chance(0.55) ? rnd.i(1, 2) : 0);
  const cav = Array.from({ length: nh }, () => ({ s: rnd.u(Math.min(3, H * 0.5), Math.min(H - 0.8, 6)), th: rnd.u(0, TAU), r: rnd.u(0.022, 0.03) }));
  const lean = [rnd.n(0, 0.03), 0, rnd.n(0, 0.03)];
  const trunkPath = spline([[0, -0.15, 0], [lean[0] * 0.3, H * 0.33, lean[2] * 0.3], [lean[0] * 0.7 + rnd.n(0, 0.03), H * 0.66, lean[2] * 0.7 + rnd.n(0, 0.03)], [lean[0] * H * 0.3, H - R * 0.9, lean[2] * H * 0.3]]);
  const ph = rnd.u(0, TAU);
  const cavity = (s, th, rr) => {
    for (const c of cav) {
      let dth = Math.abs(((th - c.th + PI) % TAU + TAU) % TAU - PI) * rr, ds = (s - c.s) * 0.85, d = Math.hypot(dth, ds);
      if (d < c.r) return { f: 1 - 0.55 * Math.sqrt(1 - (d / c.r) ** 2), part: PART.cavity };
      if (d < c.r * 1.6) return { f: 1 + 0.025 * Math.sin(PI * (d - c.r) / (0.6 * c.r)), part: PART.cork };
    }
    return null;
  };
  const skinAt = (s, th) => {
    const ragged = corkH * (0.7 + 0.5 * noise1(th * 3 + cs, 3) + 0.2 * noise1(th * 9, 4));
    return s < ragged ? PART.cork : PART.skin;
  };
  stem(m, trunkPath, {
    step, sides, radius, ribs: nRib, phase: ph, sharp: 1.35,
    depth: s => (0.13 + 0.03 * age) * (s < 0.6 ? 0.8 : 1),
    shape: lod === 0 && cav.length ? (s, th) => cavity(s, th, radius(s))?.f ?? 1 : null,
    at: (s, th) => ({ part: cavity(s, th, radius(s))?.part ?? skinAt(s, th), tone, sway: 0.04 * (s / H) ** 2 }),
    cap: ['open', 'dome'], capLen: R * 0.85,
  });
  // arms: plants of 4 m or more; more on older ones; from about 2.2 to 4.5 m up, out 25 to 60 cm, then up
  const nArm = arms ?? (H < 4 ? 0 : H < 6 ? rnd.i(0, 2) : H < 8.5 ? rnd.i(1, 4) : rnd.i(2, 6));
  const armRecs = [];
  for (let k = 0; k < nArm; k++) {
    let az = 0;
    for (let tries = 0; tries < 12; tries++) { az = rnd.u(0, TAU); if (armRecs.every(a => Math.abs(((az - a.az + PI) % TAU + TAU) % TAU - PI) > 0.9 || Math.abs(a.h - 0) > 99)) break; }
    const h = clamp(rnd.u(2.2, Math.min(4.8, H * 0.62)) + k * 0.15, 1.8, H - 1.0);
    const Ra = R * rnd.u(0.68, 0.82), out = rnd.u(0.25, 0.55), up = clamp(rnd.u(0.9, 2.6) * (H / 9), 0.5, H - h + rnd.u(-0.6, 0.4));
    const d = [Math.cos(az), 0, Math.sin(az)], base = [lean[0] * h / H * H * 0.3, h, lean[2] * h / H * H * 0.3];
    const droop = rnd.chance(0.08);   // now and then an arm bent down by a frost, then up again
    // out from the trunk, rising a little, then round a broad elbow (radius about twice the arm's) and up
    const Rb = Math.max(0.4, Ra * 2.1), rise = rnd.u(0.05, 0.25), C = [madd(base, d, R * 0.2)];
    const x0 = R + out * 0.5;
    C.push(add(madd(base, d, x0), [0, rise * x0, 0]));
    const ex = x0, ey = rise * x0;
    for (let q = 1; q <= 14; q++) { const a = q / 14 * PI / 2; C.push(add(madd(base, d, ex + Math.sin(a) * Rb), [0, ey + (1 - Math.cos(a)) * Rb, 0])); }
    if (droop) { C.splice(2); C.push(add(madd(base, d, x0 + 0.35), [0, -0.35, 0]), add(madd(base, d, x0 + 0.55), [0, -0.1, 0]), add(madd(base, d, x0 + 0.6), [0, 0.4, 0])); }
    const top = C[C.length - 1];
    C.push(add(top, [d[0] * rnd.u(0, 0.06), up * 0.5, d[2] * rnd.u(0, 0.06)]), add(top, [d[0] * rnd.u(0.02, 0.12), up, d[2] * rnd.u(0.02, 0.12)]));
    // (a polyline, not a spline: the points are far from evenly spaced, and a uniform spline would loop)
    const path = C, nr = Math.max(10, Math.round(nRib * 0.8));
    armRecs.push({ az, h });
    stem(m, path, {
      step, sides: nr * per, ribs: nr, phase: rnd.u(0, TAU), sharp: 1.35,
      radius: s => Ra * (0.72 + 0.28 * sstep(R * 0.4, R * 0.4 + 0.35, s)), depth: () => 0.13,
      at: (s) => ({ part: PART.skin, tone, sway: 0.05 + 0.05 * sstep(0, 1.5, s) }), cap: ['open', 'dome'], capLen: Ra * 0.85,
    });
  }
  // spines (lod 0): an areole every 2.5 cm along every crest; on old trunks the lowest 1.5 m is worn nearly bare
  if (lod === 0) addRibSpines(m, rnd, trunkPath, { ribs: nRib, phase: ph, radius, H, spacing: 0.025, n: 9, len: [0.012, 0.045], age, skip: s => (corkH && s < corkH + 0.2) || cav.some(c => Math.abs(s - c.s) < 0.06) });
  return { height: H, radius: R, ribs: nRib, arms: nArm, holes: cav.length };
}
// spines along a stem's rib crests: n per areole (a few long centrals, the rest radial), greyer toward the foot
function addRibSpines(m, rnd, path, { ribs, phase, radius, H, spacing, n, len: [l0, l1], age = 0, skip = () => false, colour = 0, central = 3 }) {
  const { st, length: L } = frames(path, spacing);
  for (const f of st) {
    if (skip(f.s) || f.s < 0.05) continue;
    const r = radius(f.s), up = clamp(f.s / H, 0, 1);
    for (let k = 0; k < ribs; k++) {
      const th = phase + TAU * k / ribs + rnd.n(0, 0.01), d = add(mul(f.n1, Math.cos(th)), mul(f.n2, Math.sin(th))), base = madd(f.p, d, r * 0.995);
      const dead = up < 0.25 * age ? 1 : 0;
      for (let q = 0; q < n; q++) {
        const isC = q < central, a = isC ? rnd.u(0.1, 0.5) : rnd.u(0.9, 1.35), az = rnd.u(0, TAU);
        const side = add(mul(f.t, Math.cos(az)), mul(cross(d, f.t), Math.sin(az)));
        const dir = unit(add(mul(d, Math.cos(a)), mul(side, Math.sin(a))));
        const Ls = isC ? rnd.u(l1 * 0.6, l1) : rnd.u(l0, l0 * 2);
        needle(m, base, dir, Ls * (dead ? 0.6 : 1), isC ? 0.0011 : 0.0007, { part: PART.spine, mat: MAT.spine, along: f.s, kind: dead || colour, tone: rnd.random(), sway: 0.04 * up * up }, null);
      }
    }
  }
}

// ================================================================== chollas (Cylindropuntia)
// a joint: a short cylinder of tubercles in a spiral, each with an areole; its spines as needles (lod 0) or a fuzz shell
function joint(m, rnd, base, dir, L, r, { lod, tone, spines = 11, spineLen = [0.014, 0.03], fuzz = 0.02, sway = 0.2, dead = false, along0 = 0, fuzzKind = 0, part = PART.skin, fuzz0 = true }) {
  const a = unit(dir), per = [12, 6, 4][lod], step = [0.01, 0.04, 0.1][lod], sr = fork(rnd);
  const tub = 9, pitch = L / Math.max(3, Math.round(L / 0.013));
  const shape = (s, th) => {
    // tubercles in a spiral lattice: bumps of 15 % of the radius
    const u = th * tub / TAU + s / pitch * 0.5, v = s / pitch, fu = u - Math.floor(u) - 0.5, fv = v - Math.floor(v) - 0.5;
    return 1 + 0.16 * Math.max(0, 1 - (fu * fu + fv * fv) * 7);
  };
  const path = [base, madd(base, a, L)];
  stem(m, path, {
    step: Math.min(step, L / 3), sides: per, radius: s => r * (0.55 + 0.45 * Math.pow(Math.sin(PI * clamp(s / L * 0.92 + 0.06, 0, 1)), 0.5)),
    shape: lod === 0 ? shape : null, at: s => ({ part: dead ? PART.dead : part, tone, along: along0 + s, sway }), cap: ['dome', 'dome'], capLen: r * 0.5,
  });
  if (lod === 0 && spines > 0) {
    const n1 = perp(a), n2 = cross(a, n1);
    for (let s = pitch * 0.5; s < L - pitch * 0.3; s += pitch) for (let k = 0; k < tub; k++) {
      const th = (k + (Math.round(s / pitch) % 2) * 0.5) / tub * TAU + sr.n(0, 0.05), d = add(mul(n1, Math.cos(th)), mul(n2, Math.sin(th)));
      const rr = r * (0.55 + 0.45 * Math.pow(Math.sin(PI * clamp(s / L * 0.92 + 0.06, 0, 1)), 0.5)) * 1.12, b = add(madd(base, a, s), mul(d, rr));
      for (let q = 0; q < spines; q++) {
        const ang = sr.u(0.15, 1.1), az = sr.u(0, TAU), side = add(mul(a, Math.cos(az)), mul(cross(d, a), Math.sin(az)));
        const dir2 = unit(add(mul(d, Math.cos(ang)), mul(side, Math.sin(ang))));
        needle(m, b, dir2, sr.u(spineLen[0], spineLen[1]), 0.0009, { part: PART.spine, mat: MAT.spine, kind: dead ? 1 : 0, tone: sr.random(), along: along0 + s, sway });
      }
    }
  }
  if (fuzz > 0 && (lod > 0 || fuzz0)) {
    // the fuzz: a shell a spine's length out, drawn soft and translucent (u round the joint, v along it, in metres)
    const n1 = perp(a), n2 = cross(a, n1), rows = [], ns = lod === 1 ? 7 : 5, nl = Math.max(2, Math.round(L / 0.05));
    for (let i = 0; i <= nl; i++) {
      const s = L * i / nl, rr = r * (0.55 + 0.45 * Math.pow(Math.sin(PI * clamp(s / L * 0.92 + 0.06, 0, 1)), 0.5)) + fuzz * (0.5 + 0.5 * Math.sin(PI * clamp(i / nl, 0.05, 0.95))), row = [];
      for (let j = 0; j < ns; j++) {
        const th = TAU * j / ns, d = add(mul(n1, Math.cos(th)), mul(n2, Math.sin(th)));
        row.push(m.vert(add(madd(base, a, s), mul(d, rr)), { part: PART.fuzz, mat: MAT.fuzz, u: th * rr, v: s, kind: dead ? 1 : lod === 0 ? fuzzKind + 4 : fuzzKind, tone, along: along0 + s, sway }));
      }
      rows.push(row);
    }
    m.strip(rows);
  }
  return madd(base, a, L);
}

// teddy-bear cholla (Cylindropuntia bigelovii): 1 to 1.5 m, one trunk, short side branches crowded along its upper half,
// joints thick with straw-gold spines; the lower trunk dead and dark; fallen joints round the foot, some rooting
export function teddybear(m, rnd, { height = 1.3, lod = 0 }) {
  const H = height, tone = rnd.u(0, 1), lean = [rnd.n(0, 0.08), 1, rnd.n(0, 0.08)];
  const trunkL = H * rnd.u(0.35, 0.5), rT = rnd.u(0.045, 0.06);
  const dTrunk = unit(lean);
  // the dead trunk: dark, its old joints' scars as lumps, spines grey and broken
  const top = joint(m, rnd, [0, -0.05, 0], dTrunk, trunkL + 0.05, rT, { lod, tone, spines: 3, spineLen: [0.008, 0.016], dead: true, fuzz: 0.008, sway: 0 });
  // the living stem: joints stacked up the axis, each with side branches
  let p = top, dir = dTrunk, along = trunkL;
  const nMain = Math.max(3, Math.round((H - trunkL) / 0.11));
  for (let i = 0; i < nMain; i++) {
    const L = rnd.u(0.09, 0.14), r = rnd.u(0.022, 0.03) * (1 - i / nMain * 0.15);
    dir = unit(add(dir, [rnd.n(0, 0.15), 0.15, rnd.n(0, 0.15)]));
    const end = joint(m, rnd, p, dir, L, r, { lod, tone, sway: 0.1 + 0.2 * i / nMain, along0: along });
    // two to four side branches from near the top of each main joint, angled out and turning up
    const nb = i < nMain - 1 ? rnd.i(2, 4) : rnd.i(1, 3);
    for (let b = 0; b < nb; b++) {
      let q = madd(p, dir, L * rnd.u(0.6, 0.95)), az = rnd.u(0, TAU), d = unit(add(mul([Math.cos(az), 0, Math.sin(az)], 1), mul(dir, rnd.u(0.15, 0.7)))), al = along + L;
      const nj = rnd.i(1, i > nMain * 0.6 ? 2 : 3);
      for (let k = 0; k < nj; k++) {
        const Lj = rnd.u(0.07, 0.13), rj = rnd.u(0.019, 0.026);
        const e = joint(m, rnd, q, d, Lj, rj, { lod, tone, sway: 0.3 + 0.15 * k, along0: al });
        q = madd(e, d, -0.012); al += Lj; d = unit(add(d, [rnd.n(0, 0.25), rnd.u(0.25, 0.6), rnd.n(0, 0.25)]));
        // a second branch off the branch, now and then
        if (rnd.chance(0.3)) { const d2 = unit(add(d, [rnd.n(0, 0.6), 0.3, rnd.n(0, 0.6)])); joint(m, rnd, madd(e, d, -0.03), d2, rnd.u(0.06, 0.11), rnd.u(0.018, 0.024), { lod, tone, sway: 0.45, along0: al }); }
      }
    }
    p = madd(end, dir, -0.012); along += L;
  }
  // fallen joints round the foot: lying in the litter, some greening where they root
  const nf = lod === 2 ? 0 : rnd.i(6, 14);
  for (let k = 0; k < nf; k++) {
    const az = rnd.u(0, TAU), rr = rnd.u(0.12, 0.6), L = rnd.u(0.07, 0.12), r = rnd.u(0.018, 0.024);
    const b = [Math.cos(az) * rr, r * 0.8, Math.sin(az) * rr], d = unit([Math.cos(az + rnd.u(-1.5, 1.5)), rnd.u(-0.08, 0.15), Math.sin(az + rnd.u(-1.5, 1.5))]);
    joint(m, rnd, b, d, L, r, { lod, tone: rnd.u(0, 1), sway: 0, part: rnd.chance(0.5) ? PART.dead : PART.skin, along0: 0 });
  }
  return { height: H };
}

// chain-fruit cholla (Cylindropuntia fulgida): a little tree 2 to 3.5 m; a scaly dark trunk; branches of longer, greener joints
// with fewer spines; chains of green fruit hanging from the branch ends, a fruit growing from last year's fruit
export function chainfruit(m, rnd, { height = 2.6, lod = 0 }) {
  const H = height, tone = rnd.u(0, 1), trunkL = H * rnd.u(0.22, 0.32), rT = rnd.u(0.06, 0.09), from = m.n;
  const top = joint(m, rnd, [0, -0.05, 0], unit([rnd.n(0, 0.06), 1, rnd.n(0, 0.06)]), trunkL, rT, { lod, tone, spines: 2, spineLen: [0.008, 0.014], dead: true, fuzz: 0.006, sway: 0 });
  const tips = [];
  const grow = (p, d, depth, al) => {
    const L = rnd.u(0.14, 0.24) * (depth < 2 ? 1.3 : 1), r = rnd.u(0.024, 0.034) * (depth < 2 ? 1.25 : 1);
    const e = joint(m, rnd, p, d, L, r, { lod, tone, spines: 4, spineLen: [0.008, 0.02], fuzz: 0.01, sway: clamp(0.1 + depth * 0.12, 0, 0.8), along0: al, fuzzKind: 2 });
    const reach = len([e[0], 0, e[2]]), maxD = 7;
    if (depth >= maxD || e[1] > H - 0.12) { tips.push({ p: e, d, al: al + L }); return; }
    const nb = depth < 1 ? rnd.i(2, 3) : rnd.chance(depth < 3 ? 0.35 : 0.12) ? 2 : 1;
    for (let b = 0; b < nb; b++) {
      const az = Math.atan2(e[2], e[0]) + rnd.n(0, 1.1), out = [Math.cos(az), 0, Math.sin(az)];
      const nd = unit(add(add(mul(d, 0.7), mul(out, 0.3 + 0.3 * (reach < 0.5 ? 1 : 0))), [rnd.n(0, 0.25), rnd.u(0.25, 0.7), rnd.n(0, 0.25)]));
      grow(madd(e, nd, -0.01), nd, depth + 1, al + L);
    }
  };
  for (let b = 0, nb = rnd.i(3, 5); b < nb; b++) { const az = TAU * b / nb + rnd.n(0, 0.4); grow(top, unit([Math.cos(az) * 0.8, 1, Math.sin(az) * 0.8]), 0, trunkL); }
  // fruit chains from about half the branch ends: hanging, a fruit on a fruit, sometimes forking
  if (lod < 2) for (const t of tips) {
    if (!rnd.chance(0.55)) continue;
    let p = madd(t.p, t.d, -0.02), d = unit([t.d[0] * 0.4 + rnd.n(0, 0.2), -1, t.d[2] * 0.4 + rnd.n(0, 0.2)]), n = rnd.i(3, 10);
    const chain = (p0, d0, n0, al) => {
      let q = p0, dd = d0;
      for (let k = 0; k < n0; k++) {
        const L = rnd.u(0.035, 0.05);
        egg(m, q, dd, L, L * 0.36, lod === 0 ? 9 : 5, lod === 0 ? 6 : 3, { part: PART.fruit, tone: rnd.u(0, 1), sway: 0.6 + 0.04 * k, along: al + k * L });
        q = madd(q, dd, L * 0.9); dd = unit(add(dd, [rnd.n(0, 0.35), -0.15, rnd.n(0, 0.35)]));
        if (k > 1 && rnd.chance(0.18)) chain(q, unit(add(dd, [rnd.n(0, 0.8), 0, rnd.n(0, 0.8)])), rnd.i(1, 4), al + k * L);
      }
    };
    chain(p, d, n, t.al);
  }
  // the little tree stands its height (its crown's spread follows)
  let topY = 0; for (let i = from; i < m.n; i++) topY = Math.max(topY, m.P[i * 3 + 1]);
  const k = clamp(H / Math.max(0.3, topY), 0.7, 1.8);
  m.transform([[k, 0, 0], [0, k, 0], [0, 0, k]], [0, 0, 0], from);
  return { height: H, tips: tips.length };
}

// ================================================================== prickly pear (Opuntia engelmannii)
// a pad: an obovate lens, length L along a, width W in the pad's plane (normal nrm), thickness T; areoles on a diagonal
// lattice on both faces (glochids and a few white spines); returns points on its upper rim where pads and fruit grow
function pad(m, rnd, base, a, nrm, L, W, T, { lod, tone, corky = 0, sway }) {
  const ax = unit(a), nz = unit(sub(nrm, mul(ax, dot(nrm, ax)))), nx = cross(ax, nz);
  const nPhi = [28, 16, 10][lod], nRho = [7, 3, 2][lod], sr = fork(rnd);
  const outline = phi => { const y = L * (1 - Math.cos(phi)) / 2, x = (W / 2) * Math.sin(phi) * (0.72 + 0.38 * y / L); return [x, y]; };
  const C = [0, L * 0.56], rimPts = [];
  // where pads and fruit may grow: points on the rim at fixed angles (the same at every level of detail)
  for (let j = 0; j < 16; j++) { const phi = TAU * j / 16, [ex, ey] = outline(phi); rimPts.push({ p: add(add(base, mul(ax, ey)), mul(nx, ex)), phi }); }
  for (const face of [0, 1]) {
    const sgn = face ? -1 : 1, rows = [];
    for (let i = nRho; i >= 0; i--) {
      const rho = i / nRho, row = [];
      for (let j = 0; j < nPhi; j++) {
        const phi = TAU * j / nPhi, [ex, ey] = outline(phi), x = C[0] + (ex - C[0]) * rho, y = C[1] + (ey - C[1]) * rho;
        const z = sgn * (T / 2) * Math.sqrt(Math.max(0, 1 - rho * rho)) * (0.85 + 0.15 * Math.sin(PI * clamp(y / L, 0, 1)));
        const p = add(add(base, mul(ax, y)), add(mul(nx, x), mul(nz, z)));
        const wood = corky * sstep(0.45, 0, y / L);
        row.push(m.vert(p, { part: wood > 0.5 ? PART.cork : PART.pad, u: x, v: y, kind: face, tone, sway: sway * (0.4 + 0.6 * y / L), along: y }));

      }
      rows.push(row);
    }
    if (face === 1) rows.reverse();
    m.strip(rows);
  }
  if (lod === 0) {
    // spines: one to three at each areole of the lattice (3 cm), white-yellow, spreading and pointing a little down the pad
    const sp = 0.03;
    for (let gy = sp * 0.5; gy < L; gy += sp * 0.7) for (let gx = -W / 2; gx < W / 2; gx += sp) {
      const x = gx + (Math.round(gy / (sp * 0.7)) % 2 ? sp / 2 : 0), y = gy;
      const [ex] = outline(Math.acos(clamp(1 - 2 * y / L, -1, 1)));
      if (Math.abs(x) > Math.abs(ex) * 0.88 || y < L * 0.06 || y > L * 0.96) continue;
      for (const face of [0, 1]) {
        const sgn = face ? -1 : 1, rho = 0.5, z = sgn * (T / 2) * 0.86;
        const p = add(add(base, mul(ax, y)), add(mul(nx, x), mul(nz, z)));
        const ns = sr.chance(0.35) ? 0 : sr.i(1, 3);
        for (let q = 0; q < ns; q++) {
          const d = unit(add(add(mul(nz, sgn * sr.u(0.4, 0.9)), mul(ax, -sr.u(0.3, 0.9))), mul(nx, sr.n(0, 0.4))));
          needle(m, p, d, sr.u(0.015, 0.04), 0.0011, { part: PART.spine, mat: MAT.spine, kind: 0, tone: sr.random(), sway: sway * y / L, along: y });
        }
        void rho;
      }
    }
  }
  return { rim: rimPts.filter(r => r.phi > PI * 0.55 && r.phi < PI * 1.45), axis: ax, normal: nz, side: nx };
}
export function pricklypear(m, rnd, { height = 1.0, lod = 0 }) {
  const tone = rnd.u(0, 1), scale = clamp(height, 0.5, 1.6);
  const grow = (base, a, nrm, depth, corky) => {
    const L = rnd.u(0.18, 0.28) * (depth === 0 ? 1.05 : 1) * (0.85 + 0.15 * scale), W = L * rnd.u(0.72, 0.85), T = rnd.u(0.016, 0.026);
    const r = pad(m, rnd, base, a, nrm, L, W, T, { lod, tone: clamp(tone + rnd.n(0, 0.15), 0, 1), corky, sway: 0.15 + depth * 0.1 });
    const top = base[1] + dot(a, [0, 1, 0]) * L;
    const kids = depth >= 3 + (scale > 1.1 ? 1 : 0) || top > height ? 0 : rnd.i(depth === 0 ? 1 : 0, 3);
    for (let k = 0; k < kids && r.rim.length; k++) {
      const q = r.rim[rnd.i(0, r.rim.length - 1)];
      // a child pad grows from an areole on the rim, its plane turned about its own axis
      const out = unit(sub(q.p, base)), na = unit(add(mul(out, 0.6), add(mul(r.axis, 0.5), [rnd.n(0, 0.25), rnd.u(0.1, 0.5), rnd.n(0, 0.25)])));
      const nn = rotv(r.normal, na, rnd.u(-1.2, 1.2));
      grow(madd(q.p, na, -0.01), na, nn, depth + 1, depth === 0 ? 0.4 : 0);
    }
    // fruit on the upper rim of the youngest pads: purple-red, egg-shaped, ripe in late summer
    if (lod < 2 && (kids === 0 || depth >= 2) && rnd.chance(0.6)) {
      const nfr = rnd.i(2, 6);
      for (let k = 0; k < nfr && r.rim.length; k++) {
        const q = r.rim[rnd.i(0, r.rim.length - 1)], d = unit(add(sub(q.p, base), mul([0, 1, 0], 0.15)));
        egg(m, madd(q.p, d, -0.005), d, rnd.u(0.04, 0.06), rnd.u(0.014, 0.019), lod === 0 ? 10 : 6, lod === 0 ? 8 : 4, { part: PART.fruit, tone: rnd.u(0, 1), sway: 0.3, kind: 1 });
      }
    }
  };
  const nBase = rnd.i(2, 5), from = m.n;
  for (let b = 0; b < nBase; b++) {
    const az = TAU * b / nBase + rnd.n(0, 0.4), r0 = rnd.u(0, 0.25), tilt = rnd.u(0.15, 1.1);
    const base = [Math.cos(az) * r0, -0.02, Math.sin(az) * r0], a = unit([Math.cos(az) * Math.sin(tilt), Math.cos(tilt), Math.sin(az) * Math.sin(tilt)]);
    const nrm = rotv(perp(a), a, rnd.u(0, TAU));
    grow(base, a, nrm, 0, 0.7);
  }
  let top = 0; for (let i = from; i < m.n; i++) top = Math.max(top, m.P[i * 3 + 1]);
  const k = clamp(height / Math.max(0.1, top), 0.6, 1.6);
  m.transform([[k, 0, 0], [0, k, 0], [0, 0, k]], [0, 0, 0], from);
  return { height };
}

// ================================================================== ocotillo (Fouquieria splendens)
// ten to thirty whip-like canes from one short crown, 2.5 to 6 m, grey-green and furrowed, a spine every few centimetres in a
// spiral; after rain, clusters of small obovate leaves at the spines' feet (leafy); bare in drought
export function ocotillo(m, rnd, { height = 4.5, lod = 0, leafy = true }) {
  const n = rnd.i(12, 28), H = height, share = leafy === true ? 1 : leafy === false ? 0 : clamp(+leafy, 0, 1);
  for (let c = 0; c < n; c++) {
    // each cane its own tone (greener or greyer bark) and, when only some are in leaf, its own state
    const tone = rnd.u(0, 1), inLeaf = rnd.random() < share, leafFrom = rnd.u(0.15, 0.9);
    const az = rnd.u(0, TAU), rb = rnd.u(0.02, 0.12), tilt = rnd.u(0.05, 0.42) * (0.6 + 0.4 * rb / 0.12), Lc = H * rnd.u(0.6, 1.05) / Math.cos(tilt);
    const base = [Math.cos(az) * rb, -0.05, Math.sin(az) * rb], out = [Math.cos(az), 0, Math.sin(az)];
    const bow = rnd.u(-0.05, 0.12), C = [];
    for (let i = 0; i <= 6; i++) {
      const t = i / 6, s = t * Lc;
      C.push(add(base, add(mul(out, Math.sin(tilt) * s + bow * Lc * Math.sin(PI * t) * 0.5), [rnd.n(0, 0.015) * i, Math.cos(tilt) * s, rnd.n(0, 0.015) * i])));
    }
    const path = spline(C, 6), r0 = rnd.u(0.012, 0.022), lr = fork(rnd);
    const radius = s => r0 * (1 - 0.72 * s / Lc) + 0.002;
    const sides = [7, 5, 3][lod];
    stem(m, path, { step: [0.05, 0.2, 0.6][lod], sides, radius, ribs: lod === 0 ? 7 : 0, depth: () => 0.08, at: s => ({ part: PART.bark, tone, sway: Math.pow(s / Lc, 1.6) }), cap: ['open', 'dome'], capLen: 0.01 });
    // a side cane or two from the lower part, now and then
    if (rnd.chance(0.3)) {
      const s0 = rnd.u(0.3, 0.9), fr = frames(path, 0.1).st, f = fr[Math.min(fr.length - 1, Math.round(s0 / 0.1))], d = unit(add(f.t, mul(out, 0.3)));
      const L2 = rnd.u(0.6, 1.6), q = [f.p, madd(f.p, d, L2 * 0.5), madd(madd(f.p, d, L2), [0, 1, 0], L2 * 0.1)];
      stem(m, spline(q, 6), { step: [0.05, 0.2, 0.6][lod], sides, radius: s => 0.009 * (1 - 0.6 * s / L2) + 0.002, at: s => ({ part: PART.bark, tone, sway: Math.pow((s0 + s) / Lc, 1.6) }), cap: ['open', 'dome'], capLen: 0.01 });
    }
    // spines and leaves along the cane: a node every 2 to 3 cm in a spiral
    if (lod < 2) {
      const fr = frames(path, 0.025).st;
      for (let i = 2; i < fr.length - 2; i++) {
        const f = fr[i], th = i * 2.4, d = add(mul(f.n1, Math.cos(th)), mul(f.n2, Math.sin(th))), b = madd(f.p, d, radius(f.s)), sw = Math.pow(f.s / Lc, 1.6);
        if (lod === 0) needle(m, b, unit(add(d, mul(f.t, -0.25))), lr.u(0.012, 0.022), 0.0016, { part: PART.spine, mat: MAT.spine, kind: 1, tone: lr.random(), along: f.s, sway: sw });
        if (inLeaf && f.s > leafFrom) {
          if (lod === 0) {
            // three to six leaves in a cluster, each a small obovate blade
            for (let q = 0, nl = lr.i(3, 6); q < nl; q++) {
              const ld = unit(add(add(mul(d, lr.u(0.6, 1)), mul(f.t, lr.u(0.1, 0.8))), mul(cross(f.t, d), lr.n(0, 0.6))));
              leafBlade(m, madd(b, d, 0.002), ld, lr.u(0.016, 0.035), lr.u(0.35, 0.45), { part: PART.leaf, tone: lr.random(), along: f.s, sway: sw });
            }
          } else if (i % 3 === 0) {
            // the middle distance: a card of the ocotillo spray (a stretch of leafy cane) every 7.5 cm round the cane
            const nrm = unit(cross(f.t, cross(d, f.t)));
            card(m, madd(f.p, f.t, -0.03), f.t, nrm, 0.14, 0.14, { kind: 4 * 4 + lr.i(0, 3), crest: 0.2, tone: lr.random(), sway: sw }, unit(add(d, [0, 0.4, 0])));
          }
        }
      }
    }
  }
  return { height: H, canes: n, leafy: share };
}
// a small flat obovate leaf (6 points) from base along d
function leafBlade(m, base, d, L, wr, at) {
  const s = perp(d), n = unit(cross(s, d)), W = L * wr;
  const pts = [[0, 0], [0.45, 0.32], [0.5, 0.75], [0, 1], [-0.5, 0.75], [-0.45, 0.32]].map(([x, y]) => add(madd(base, d, y * L), mul(s, x * W)));
  const c = m.vert(madd(base, d, L * 0.55), { ...at, u: 0.5, v: 0.55 }, n), ids = pts.map(p => m.vert(p, at, n));
  for (let k = 0; k < 6; k++) m.tri(c, ids[k], ids[(k + 1) % 6]);
}

// ================================================================== barrel cactus (Ferocactus wislizeni)
// a ribbed barrel 0.4 to 1.2 m (the tall ones columnar), leaning south-south-west; 20 to 28 ribs; areoles every 3 cm with a
// flattened, hooked red-tan central spine, a few subcentrals and whitish bristly radials; a ring of yellow fruit on top and,
// late in summer, orange flowers
export function barrel(m, rnd, { height = 0.8, lod = 0, flowers = true }) {
  const H = height, R = clamp(0.14 + H * 0.16, 0.16, 0.3) * rnd.u(0.9, 1.08), nRib = rnd.i(20, 27), tone = rnd.u(0, 1), lean = rnd.u(0.09, 0.33), dr = fork(rnd);
  const per = [6, 3, 2][lod], step = [0.02, 0.06, 0.2][lod];
  const radius = s => R * (0.86 + 0.14 * Math.sin(PI * clamp(s / H * 0.85 + 0.1, 0, 1)));
  const path = [[0, -0.06, 0], [0, H - R * 0.5, 0]], from = m.n, ph = rnd.u(0, TAU);
  stem(m, path, { step, sides: nRib * per, radius, ribs: nRib, depth: () => 0.17, sharp: 1.6, phase: ph, at: s => ({ part: PART.skin, tone, sway: 0 }), cap: ['open', 'dome'], capLen: R * 0.55 });
  const sr = fork(rnd);
  if (lod === 0) {
    const rnd = sr, { st } = frames(path, 0.03);
    for (const f of st) {
      if (f.s < 0.06) continue;
      for (let k = 0; k < nRib; k++) {
        const th = ph + TAU * k / nRib, d = [Math.cos(th), 0, Math.sin(th)], r = radius(f.s), b = madd(f.p, d, r * 1.0);
        const t = [0, 1, 0], hookAxis = unit(cross(d, t));
        hooked(m, b, unit(add(d, [0, rnd.u(-0.35, 0.15), 0])), rnd.u(0.05, 0.075), 0.0045, mul(hookAxis, rnd.chance(0.5) ? 1 : -1), { part: PART.spine, mat: MAT.spine, kind: 2, tone: rnd.random(), along: f.s });
        for (let q = 0; q < 4; q++) needle(m, b, unit(add(d, [rnd.n(0, 0.5), rnd.u(-0.4, 0.6), rnd.n(0, 0.5)])), rnd.u(0.035, 0.055), 0.0026, { part: PART.spine, mat: MAT.spine, kind: 2, tone: rnd.random(), along: f.s });
        for (let q = 0; q < 12; q++) { const az = rnd.u(0, TAU); needle(m, b, unit(add(mul(d, 0.3), [Math.cos(az) * 0.9 * Math.abs(d[2]) + rnd.n(0, 0.3), Math.sin(az), Math.cos(az) * 0.9 * Math.abs(d[0]) + rnd.n(0, 0.3)])), rnd.u(0.025, 0.045), 0.0011, { part: PART.spine, mat: MAT.spine, kind: 3, tone: rnd.random(), along: f.s }); }
      }
    }
  } else if (lod === 2) {
    // the spine cage seen from afar: a shell 3 cm out, red-tan streaks (the middle distance shades the crests instead)
    const n1 = [1, 0, 0], n2 = [0, 0, 1], rows = [], ns = lod === 1 ? 14 : 8, nl = 6;
    for (let i = 0; i <= nl; i++) {
      const s = 0.05 + (H - 0.05 - R * 0.4) * i / nl, rr = radius(Math.min(s, H - R * 0.5)) * (i === nl ? 0.7 : 1) + 0.03, row = [];
      for (let j = 0; j < ns; j++) { const th = TAU * j / ns; row.push(m.vert([Math.cos(th) * rr, s, Math.sin(th) * rr], { part: PART.fuzz, mat: MAT.fuzz, u: th * rr, v: s, kind: 3, tone })); }
      rows.push(row);
    }
    void n1; void n2;
    m.strip(rows);
  }
  // the crown: yellow fruit in a ring round the woolly apex; flowers (orange-red) late in summer
  rnd = dr;
  const apex = [0, H - R * 0.5 + R * 0.5, 0], nfr = rnd.i(6, 14);
  for (let k = 0; k < nfr; k++) {
    const az = TAU * k / nfr + rnd.n(0, 0.2), rr = R * rnd.u(0.25, 0.45), b = [Math.cos(az) * rr, apex[1] - 0.02 - rr * 0.2, Math.sin(az) * rr];
    egg(m, b, unit([Math.cos(az) * 0.4, 1, Math.sin(az) * 0.4]), rnd.u(0.03, 0.045), rnd.u(0.011, 0.015), lod === 0 ? 9 : 5, lod === 0 ? 6 : 3, { part: PART.fruit, kind: 2, tone: rnd.random() });
  }
  if (flowers && lod < 2) for (let k = 0, nf = rnd.i(0, 5); k < nf; k++) {
    const az = rnd.u(0, TAU), rr = R * rnd.u(0.45, 0.6), b = [Math.cos(az) * rr, apex[1] - rr * 0.35, Math.sin(az) * rr];
    egg(m, b, unit([Math.cos(az) * 0.5, 1, Math.sin(az) * 0.5]), 0.05, 0.024, lod === 0 ? 10 : 6, lod === 0 ? 5 : 3, { part: PART.flower, tone: rnd.random() }, 0.9);
  }
  // the lean: 5 to 20 degrees toward the south-south-west (the way the stem grows slower on its sunny side); +z is south
  const dir = unit([-0.34, 0, 0.94]), axis = cross([0, 1, 0], dir);
  m.transform(rotM(axis, lean), [0, 0, 0], from);
  return { height: H, ribs: nRib, lean: lean * 180 / PI };
}

// ================================================================== woody plants: axes that branch (palo verde, mesquite, creosote, brittlebush)
// An axis grows from p along d for L, bending toward `trop` (a direction) and wandering; it spawns side axes along its length
// by the species' rules; its radius follows the pipe model. Leaves come as cards near the ends of the finest axes.
function axis(m, rnd, sp, p, d, L, r, order, al, out) {
  const n = Math.max(3, Math.round(L / sp.seg)), pts = [p];
  let q = p, dd = unit(d);
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    dd = unit(add(add(dd, mul(sp.trop(q, dd, order, t), sp.bend)), [rnd.n(0, sp.wander), rnd.n(0, sp.wander) * 0.5, rnd.n(0, sp.wander)]));
    q = madd(q, dd, L / n); pts.push(q);
  }
  const rEnd = Math.max(sp.rMin, r * sp.taper);
  const radius = s => lerp(r, rEnd, s / L);
  const lod = sp.lod, sides = r > 0.04 ? [10, 7, 5][lod] : r > 0.012 ? [7, 5, 3][lod] : [5, 3, 3][lod];
  if (r >= sp.meshMin[lod] && !(lod === 2 && order > sp.lod2Order)) {
    stem(m, pts, {
      step: Math.max(L / n / (lod === 0 ? 3 : 1.5), 0.02), sides, radius, shape: sp.bark ? (s, th) => sp.bark(s, th, r) : null,
      at: s => ({ part: sp.partAt ? sp.partAt(order, al + s) : PART.bark, tone: out.tone, along: al + s, sway: sp.sway(order, (al + s)) }), cap: ['open', 'dome'], capLen: rEnd * 1.2,
    });
  }
  out.axes.push({ pts, order, r, rEnd, L, al });
  // side axes
  if (order < sp.maxOrder) {
    const kids = sp.kids(order, L, r, rnd);
    for (const k of kids) {
      const i = clamp(Math.round(k.t * n), 1, n - 1), base = pts[i], t = unit(sub(pts[i + 1], pts[i - 1]));
      const az = k.az ?? rnd.u(0, TAU), ref = perp(t), side = rotv(ref, t, az);
      const cd = unit(add(mul(t, Math.cos(k.angle)), mul(side, Math.sin(k.angle))));
      axis(m, rnd, sp, base, cd, k.L, Math.max(sp.rMin, radius(k.t * L) * k.rf), order + 1, al + k.t * L, out);
    }
  }
}
// cards along the finest axes: the crown's leaves (the twig op's desert sprays)
function crownCards(m, rnd, axes, { cell, density, size, from, minOrder, center, sway, tilt = 0.6, droop = 0, maxR = 0.012 }) {
  for (const a of axes) {
    if (a.order < minOrder || a.r > maxR * 3) continue;
    const pts = a.pts, n = pts.length;
    let acc = 0;
    for (let i = 1; i < n; i++) {
      const t = i / (n - 1); if (t < from) continue;
      acc += len(sub(pts[i], pts[i - 1])) * density;
      while (acc >= 1) {
        acc -= 1;
        const p = pts[i], td = unit(sub(pts[i], pts[i - 1])), out = unit(sub(p, center));
        // the card leans out from its twig, faces outward (the crown's normal), droops a little
        let v = unit(add(add(mul(td, 0.6), mul(out, tilt)), [rnd.n(0, 0.35), -droop + rnd.n(0, 0.2), rnd.n(0, 0.35)]));
        const nrm = unit(sub(out, mul(v, dot(out, v))));
        const sz = size * rnd.u(0.75, 1.2), depth = clamp(1 - len(sub(p, center)) / (len(sub(p, center)) + 0.4), 0, 1);
        const Nc = unit(add(out, [0, 0.35, 0]));
        card(m, p, v, len(nrm) > 0.1 ? nrm : perp(v), sz, sz, { kind: cell(rnd), crest: depth, tone: rnd.random(), sway: sway(a.order, a.al + t * a.L) }, Nc);
      }
    }
  }
}
function woody(m, rnd, sp, stems) {
  const out = { axes: [], tone: rnd.u(0, 1) };
  for (const s of stems) axis(m, rnd, sp, s.p, s.d, s.L, s.r, s.order ?? 0, 0, out);
  return out;
}
// scale what was built from point `from` (and the skeleton) so the plant stands `H` tall (its crown's reach follows)
function standTo(m, w, H, from, extra = 0) {
  let top = 0; for (const a of w.axes) for (const p of a.pts) top = Math.max(top, p[1]);
  const k = H / Math.max(0.05, top + extra);
  m.transform([[k, 0, 0], [0, k, 0], [0, 0, k]], [0, 0, 0], from);
  for (const a of w.axes) { a.pts = a.pts.map(p => mul(p, k)); a.r *= k; a.rEnd *= k; a.L *= k; }
  return k;
}

// palo verde (Parkinsonia microphylla and P. florida): a short trunk splitting low into several limbs; a broad, open dome of
// fine green twigs; bark smooth yellow-green to blue-green (greyer and rougher low on the trunk); tiny leaflets after rain
export function paloverde(m, rnd, { height = 5, lod = 0, blue = false }) {
  const H = height, R0 = clamp(0.03 * H, 0.08, 0.22) * rnd.u(0.85, 1.15), crownC = [0, H * 0.62, 0];
  const sp = {
    lod, seg: 0.25, bend: 0.12, wander: 0.08, taper: 0.55, rMin: 0.004, meshMin: [0.004, 0.012, 0.03], maxOrder: 4, lod2Order: 2,
    trop: (q, d, order, t) => unit(add(sub(q, [0, q[1] * 0.2, 0]), [0, 1.4 - order * 0.25, 0])),
    kids: (order, L, r) => {
      const n = [0, 4, 3, 3, 3, 2][order + 1] ?? 2, ks = [];
      for (let i = 0; i < n + rnd.i(0, 1); i++) ks.push({ t: order === 0 ? rnd.u(0.75, 0.98) : rnd.u(0.3, 0.95), angle: order === 0 ? rnd.u(0.5, 0.8) : rnd.u(0.45, 0.85), L: order === 0 ? L * rnd.u(1.6, 2.2) : L * rnd.u(0.55, 0.8), rf: rnd.u(0.55, 0.75) });
      return ks;
    },
    sway: (order, s) => clamp(0.02 + order * 0.12 + s * 0.04, 0, 1),
    partAt: (order, s) => (order === 0 && s < 0.8 ? PART.cork : PART.bark),
  };
  const from = m.n, w = woody(m, rnd, sp, [{ p: [0, -0.1, 0], d: unit([rnd.n(0, 0.1), 1, rnd.n(0, 0.1)]), L: H * rnd.u(0.22, 0.32), r: R0 }]);
  standTo(m, w, H - 0.15, from);
  crownCards(m, fork(rnd), w.axes, { cell: r => 4 * 1 + r.i(0, 3), density: [6.5, 3.6, 1.7][lod], size: [0.3, 0.38, 0.6][lod], from: 0.35, minOrder: lod === 2 ? 2 : 3, center: crownC, sway: (o) => clamp(0.4 + o * 0.12, 0, 1), maxR: 0.02 });
  return { height: H, blue, axes: w.axes.length };
}

// velvet mesquite (Prosopis velutina): two to four dark, furrowed, twisting trunks; long limbs arching out and drooping; feathery
// twice-pinnate leaves; clusters of tan bean pods hanging in late summer
export function mesquite(m, rnd, { height = 6, lod = 0 }) {
  const H = height, R0 = clamp(0.025 * H, 0.07, 0.18), crownC = [0, H * 0.55, 0];
  const sp = {
    lod, seg: 0.22, bend: 0.1, wander: 0.14, taper: 0.5, rMin: 0.004, meshMin: [0.006, 0.02, 0.04], maxOrder: 4, lod2Order: 2,
    trop: (q, d, order, t) => unit(add(mul([q[0], 0, q[2]], 0.35), [0, order < 2 ? 1.3 : 0.45 - order * 0.12, 0])),
    kids: (order, L) => {
      const n = [0, 3, 3, 3, 2][order + 1] ?? 2, ks = [];
      for (let i = 0; i < n + rnd.i(0, 1); i++) ks.push({ t: order === 0 ? rnd.u(0.6, 0.98) : rnd.u(0.25, 0.95), angle: rnd.u(0.6, 1.1), L: order === 0 ? L * rnd.u(1.0, 1.4) : L * rnd.u(0.55, 0.85), rf: rnd.u(0.5, 0.7) });
      return ks;
    },
    // furrowed bark: ridges that wander
    bark: (s, th, r) => (r > 0.03 ? 1 + 0.06 * Math.abs(Math.sin(th * 7 + s * 3 + noise1(s * 4, 2) * 2)) : 1),
    sway: (order, s) => clamp(0.02 + order * 0.13 + s * 0.03, 0, 1),
    partAt: () => PART.bark,
  };
  const nt = rnd.i(2, 4), stems = [];
  for (let k = 0; k < nt; k++) { const az = TAU * k / nt + rnd.n(0, 0.4), lean = rnd.u(0.2, 0.45); stems.push({ p: [Math.cos(az) * 0.06, -0.1, Math.sin(az) * 0.06], d: dirAE(az, PI / 2 - lean), L: H * rnd.u(0.3, 0.42), r: R0 * rnd.u(0.6, 0.85) }); }
  const from = m.n, w = woody(m, rnd, sp, stems);
  standTo(m, w, H - 0.2, from);
  crownCards(m, fork(rnd), w.axes, { cell: r => 4 * 2 + r.i(0, 3), density: [6, 3.4, 1.6][lod], size: [0.34, 0.42, 0.65][lod], from: 0.3, minOrder: lod === 2 ? 2 : 3, center: crownC, sway: o => clamp(0.45 + o * 0.12, 0, 1), droop: 0.35, maxR: 0.02 });
  // pods: two to five together, 12 to 18 cm, flattened and curving, hanging from the twigs
  if (lod < 2) for (const a of w.axes) {
    if (a.order < 3 || !rnd.chance(0.12)) continue;
    const p = a.pts[a.pts.length - 1];
    for (let k = 0, n = rnd.i(2, 5); k < n; k++) {
      const L = rnd.u(0.12, 0.18), dir0 = unit([rnd.n(0, 0.4), -1, rnd.n(0, 0.4)]), bend = perp(dir0), pts = [];
      for (let i = 0; i <= 6; i++) pts.push(add(madd(p, dir0, L * i / 6), mul(bend, 0.03 * Math.sin(PI * i / 6))));
      stem(m, pts, { step: L / 6, sides: lod === 0 ? 5 : 3, radius: s => 0.0055 * (0.6 + 0.4 * Math.sin(PI * clamp(s / L, 0.05, 0.95))), shape: (s, th) => 0.6 + 0.4 * Math.abs(Math.cos(th)), at: () => ({ part: PART.pod, tone: rnd.random(), sway: 0.8 }), cap: ['dome', 'dome'], capLen: 0.004 });
    }
  }
  return { height: H, trunks: nt };
}

// creosote bush (Larrea tridentata): an open vase of many slender grey stems from the crown, swollen dark nodes, branching
// above; small paired dark olive leaves, resinous, clustered toward the tips (the crown is see-through)
export function creosote(m, rnd, { height = 1.6, lod = 0 }) {
  const H = height, center = [0, H * 0.7, 0];
  const sp = {
    lod, seg: 0.12, bend: 0.06, wander: 0.07, taper: 0.4, rMin: 0.0025, meshMin: [0.002, 0.004, 0.008], maxOrder: 2, lod2Order: 1,
    trop: (q, d) => unit(add(mul(unit([q[0], 0, q[2]]), 0.25), [0, 1, 0])),
    kids: (order, L) => { const ks = []; for (let i = 0, n = order === 0 ? rnd.i(1, 3) : rnd.i(0, 2); i < n; i++) ks.push({ t: rnd.u(0.45, 0.85), angle: rnd.u(0.3, 0.6), L: L * rnd.u(0.3, 0.55), rf: 0.7 }); return ks; },
    // dark swollen nodes every 6 to 12 cm (shading reads along)
    bark: (s) => 1 + 0.25 * Math.max(0, 1 - Math.abs(((s / 0.08) % 1) - 0.5) * 12),
    sway: (order, s) => clamp(0.05 + s * 0.45, 0, 1),
    partAt: () => PART.bark,
  };
  const n = rnd.i(10, 24), stems = [];
  for (let k = 0; k < n; k++) {
    const az = rnd.u(0, TAU), lean = rnd.u(0.12, 0.6);
    stems.push({ p: [Math.cos(az) * rnd.u(0, 0.06), -0.03, Math.sin(az) * rnd.u(0, 0.06)], d: dirAE(az, PI / 2 - lean), L: H * rnd.u(0.7, 1.05) / Math.cos(lean * 0.7), r: rnd.u(0.006, 0.014) });
  }
  const from = m.n, w = woody(m, rnd, sp, stems);
  standTo(m, w, H - 0.08, from);
  crownCards(m, fork(rnd), w.axes, { cell: r => 4 * 0 + r.i(0, 3), density: [9, 4.5, 2][lod], size: [0.15, 0.19, 0.3][lod], from: 0.58, minOrder: 0, center, sway: () => 0.7, tilt: 0.35, maxR: 0.02 });
  return { height: H, stems: n };
}

// brittlebush (Encelia farinosa): a rounded dome 0.5 to 1 m of silvery-grey leaves crowded at the stem ends; in late summer a
// few dry flower stalks stand above it, their heads gone to seed
export function brittlebush(m, rnd, { height = 0.8, lod = 0 }) {
  const H = height, center = [0, H * 0.3, 0];
  const sp = {
    lod, seg: 0.08, bend: 0.08, wander: 0.1, taper: 0.5, rMin: 0.002, meshMin: [0.0015, 0.004, 0.007], maxOrder: 2, lod2Order: 1,
    trop: (q) => unit(add(mul(unit([q[0], 0, q[2]]), 0.6), [0, 0.8, 0])),
    kids: (order, L) => { const ks = []; for (let i = 0, n = order === 0 ? rnd.i(1, 3) : rnd.i(0, 2); i < n; i++) ks.push({ t: rnd.u(0.4, 0.9), angle: rnd.u(0.4, 0.8), L: L * rnd.u(0.4, 0.7), rf: 0.7 }); return ks; },
    sway: (order, s) => clamp(0.1 + s * 0.8, 0, 1),
    partAt: () => PART.bark,
  };
  const n = rnd.i(14, 30), stems = [];
  for (let k = 0; k < n; k++) { const az = rnd.u(0, TAU), lean = rnd.u(0.2, 1.1); stems.push({ p: [Math.cos(az) * 0.03, -0.02, Math.sin(az) * 0.03], d: dirAE(az, PI / 2 - lean), L: H * rnd.u(0.55, 0.85), r: rnd.u(0.004, 0.009) }); }
  const from = m.n, w = woody(m, rnd, sp, stems);
  standTo(m, w, H - 0.06, from);
  crownCards(m, fork(rnd), w.axes, { cell: r => 4 * 3 + r.i(0, 3), density: [24, 12, 5][lod], size: [0.15, 0.2, 0.3][lod], from: 0.55, minOrder: 0, center, sway: () => 0.6, tilt: 0.8, maxR: 0.02 });
  // dry flower stalks: thin, straight, 15 to 30 cm above the leaves, a brown seed head on each
  if (lod < 2) for (let k = 0, nf = rnd.i(4, 14); k < nf; k++) {
    const az = rnd.u(0, TAU), rr = rnd.u(0, H * 0.45), base = [Math.cos(az) * rr, H * rnd.u(0.45, 0.7), Math.sin(az) * rr], L = rnd.u(0.15, 0.3), d = unit([rnd.n(0, 0.15) + Math.cos(az) * 0.2, 1, rnd.n(0, 0.15) + Math.sin(az) * 0.2]);
    stem(m, [base, madd(base, d, L)], { step: L / 2, sides: lod === 0 ? 4 : 3, radius: () => 0.0013, at: () => ({ part: PART.flower, kind: 1, tone: rnd.random(), sway: 0.9 }), cap: ['open', 'open'] });
    egg(m, madd(base, d, L - 0.004), d, 0.01, 0.007, lod === 0 ? 7 : 4, 3, { part: PART.flower, kind: 1, tone: rnd.random(), sway: 0.95 });
  }
  return { height: H, stems: n };
}

// ------------------------------------------------------------------ the presets
export const PRESETS = {
  saguaro: { build: saguaro, height: [3, 12], seed: 11 },
  teddybear: { build: teddybear, height: [0.8, 1.6], seed: 23 },
  chainfruit: { build: chainfruit, height: [1.8, 3.5], seed: 37 },
  pricklypear: { build: pricklypear, height: [0.5, 1.3], seed: 41 },
  ocotillo: { build: ocotillo, height: [2.5, 6], seed: 53 },
  barrel: { build: barrel, height: [0.4, 1.2], seed: 67 },
  paloverde: { build: paloverde, height: [3.5, 7], seed: 71 },
  mesquite: { build: mesquite, height: [4, 8], seed: 83 },
  creosote: { build: creosote, height: [0.9, 2.4], seed: 97 },
  brittlebush: { build: brittlebush, height: [0.4, 1], seed: 101 },
};
// What a plant may be asked for, so its mesh stays bounded (a saguaro's spines grow with its height and its ribs, its
// arms with each other; a plant far smaller than its kind grows parts out of proportion): height in metres (from
// minHeight to height), and a saguaro's arms, ribs and woodpecker cavities.
export const DESERT_LIMITS = Object.freeze({ minHeight: 0.05, height: 25, arms: 24, ribs: 48, holes: 16 });
/** One plant: preset, its size, seed and level of detail; extra settings go to the builder. Returns { mesh, info }. */
export function buildPlant(preset, { height, seed = 0, lod = 0, ...opts } = {}) {
  const P = typeof preset === 'string' && Object.hasOwn(PRESETS, preset) ? PRESETS[preset] : null;
  if (!P) throw new Error(`unknown desert plant '${preset}'`);
  const L = DESERT_LIMITS;
  if (height !== undefined && !(Number.isFinite(height) && height >= L.minHeight && height <= L.height)) throw new Error(`desert plant: height must be from DESERT_LIMITS.minHeight (${L.minHeight} m) to DESERT_LIMITS.height (${L.height} m), got ${height}`);
  if (!(Number.isInteger(lod) && lod >= 0 && lod <= 2)) throw new Error(`desert plant: lod must be 0, 1 or 2, got ${lod}`);
  for (const [k, lo] of [['arms', 0], ['ribs', 1], ['holes', 0]]) {
    const v = opts[k];
    if (v != null && !(Number.isInteger(v) && v >= lo && v <= L[k])) throw new Error(`desert plant: ${k} must be a whole number from ${lo} to DESERT_LIMITS.${k} (${L[k]}), got ${v}`);
  }
  const rnd = new Rnd(P.seed, seed, lod === 2 ? 0 : 0);
  const H = height ?? lerp(P.height[0], P.height[1], new Rnd(P.seed, seed, 7).random());
  const m = new PlantMesh(), info = P.build(m, rnd, { height: H, lod, ...opts });
  return { mesh: m, info: { preset, seed, lod, ...info } };
}
