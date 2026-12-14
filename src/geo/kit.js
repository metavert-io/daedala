// kit: a small modelling kit for code ops (generate hands it to your code as `kit`). A mesh under construction (points,
// polygons with a material, an optional part name and uvs per corner, extra values per point), the shapes that made things
// start from (rounded boxes, lathes, tubes along paths, lofted rounded polygons, rough stones, bamboo culms, cord lashings and
// knots, ellipsoids), and the maths to place them. `mesh.build()` returns what generate returns: points (split where corner uvs
// differ), polygons, normals (area-weighted over the points faces share: parts that share no points meet in a hard edge),
// uvs (box projection in metres where a face has none), per-point tags, and str prim attributes mat and part.
//
// Shapes take an `axis` ('x', 'y' or 'z'; default 'y') where they have one: they are made round z and turned so that z goes
// to the axis, with the angle measured from +x toward -z for 'y' (so a model written z-up and turned with mesh.zUp() comes
// out the same as one made with axis 'y').
import { perlin3, fbm3 } from '../rand.js';
import { GEO_LIMITS, overLimit } from './limits.js';
import { gearMesh } from './gear.js';
import { airframe, AIR_PART } from './airframe.js';
export { airframe, AIR_PART };

const TAU = Math.PI * 2;
// ------------------------------------------------------------------ vectors [x, y, z]
export const V = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  mul: (a, k) => [a[0] * k, a[1] * k, a[2] * k],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  len: a => Math.hypot(a[0], a[1], a[2]),
  norm: a => { const l = Math.hypot(a[0], a[1], a[2]); return l > 1e-20 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0]; },
  lerp: (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t],
  // a unit vector at right angles to a
  ortho: a => { const b = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]; const c = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], l = Math.hypot(...c); return c.map(x => x / l); },
  // spherical interpolation between two unit vectors
  slerp: (a, b, t) => { const d = Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])), w = Math.acos(d); if (w < 1e-6) return V.norm(V.lerp(a, b, t)); const s = Math.sin(w), ka = Math.sin((1 - t) * w) / s, kb = Math.sin(t * w) / s; return [a[0] * ka + b[0] * kb, a[1] * ka + b[1] * kb, a[2] * ka + b[2] * kb]; },
};
// ------------------------------------------------------------------ 4x4 matrices (row-major arrays of 16: m[r * 4 + c])
export const M4 = {
  identity: () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  translate: (x, y, z) => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1],
  scale: (x, y = x, z = x) => [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1],
  // a right-handed turn of rad radians about an axis ('x', 'y', 'z' or a vector)
  rotate(axis, rad) {
    const a = typeof axis === 'string' ? { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }[axis] : V.norm(axis), [x, y, z] = a, c = Math.cos(rad), s = Math.sin(rad), t = 1 - c;
    return [t * x * x + c, t * x * y - s * z, t * x * z + s * y, 0, t * x * y + s * z, t * y * y + c, t * y * z - s * x, 0, t * x * z - s * y, t * y * z + s * x, t * z * z + c, 0, 0, 0, 0, 1];
  },
  // the frame whose columns are the given axes, at an origin
  basis: (x, y, z, o = [0, 0, 0]) => [x[0], y[0], z[0], o[0], x[1], y[1], z[1], o[1], x[2], y[2], z[2], o[2], 0, 0, 0, 1],
  mul(a, b) { const o = new Array(16).fill(0); for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) o[r * 4 + c] += a[r * 4 + k] * b[k * 4 + c]; return o; },
  apply: (m, p) => [m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3], m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7], m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11]],
  dir: (m, p) => [m[0] * p[0] + m[1] * p[1] + m[2] * p[2], m[4] * p[0] + m[5] * p[1] + m[6] * p[2], m[8] * p[0] + m[9] * p[1] + m[10] * p[2]],
};
// z-up modelling to Daedala's y-up (x, y, z) -> (x, z, -y), and the turns taking z to each axis
const Z_TO = { z: M4.identity(), y: [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1], x: [0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1] };

const clamp = (x, a = 0, b = 1) => Math.min(Math.max(x, a), b);
const smooth = t => { t = clamp(t); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;

// ------------------------------------------------------------------ the mesh
export class Mesh {
  constructor() { this.P = []; this.F = []; this.A = {}; }
  get count() { return this.P.length; }
  // (checked as it grows: a mesh never holds more than GEO_LIMITS.builder points in its plain arrays)
  vert(p) { if (this.P.length >= GEO_LIMITS.builder) overLimit(`a kit mesh: more than GEO_LIMITS.builder (${GEO_LIMITS.builder}) points`, 'A part asks for far more points than a model needs: check the counts and steps that build it.'); this.P.push([+p[0], +p[1], +p[2]]); return this.P.length - 1; }
  // a polygon through points (by number), with a material name and optionally a uv per corner
  face(idx, mat = 'default', uv = null) { this.F.push({ v: idx.slice(), mat, uv: uv ? uv.map(t => [t[0], t[1]]) : null, part: null }); return this; }
  // quads between rows of point numbers I[row][col]; uv[row][col] per corner; wrap joins the last column to the first
  quads(I, mat = 'default', { uv = null, wrap = false, flip = false, skip = null } = {}) {
    const rows = I.length, cols = I[0].length;
    for (let i = 0; i < rows - 1; i++) for (let j = 0; j < (wrap ? cols : cols - 1); j++) {
      if (skip && skip(i, j)) continue;
      const j1 = (j + 1) % cols;
      let q = [I[i][j], I[i][j1], I[i + 1][j1], I[i + 1][j]];
      let t = uv ? [uv[i][j], uv[i][j + 1] ?? uv[i][j1], uv[i + 1][j + 1] ?? uv[i + 1][j1], uv[i + 1][j]] : [null, null, null, null];
      const keep = [0, 1, 2, 3].filter(k => q[k] !== q[(k + 3) % 4]);
      if (keep.length < 3) continue;
      q = keep.map(k => q[k]); t = keep.map(k => t[k]);
      if (flip) { q.reverse(); t.reverse(); }
      this.face(q, mat, uv ? t : null);
    }
    return this;
  }
  // rows of points: new points and the quads between them; returns their numbers
  grid(rows, mat = 'default', opts = {}) { const I = rows.map(r => r.map(p => this.vert(p))); this.quads(I, mat, opts); return I; }
  // another mesh's points and faces (and tags), optionally moved by a matrix
  add(m, M = null) {
    const b = this.P.length;
    if (b + m.P.length > GEO_LIMITS.builder) overLimit(`a kit mesh: more than GEO_LIMITS.builder (${GEO_LIMITS.builder}) points`, 'A part asks for far more points than a model needs: check the counts and steps that build it.');
    for (const p of m.P) this.P.push(M ? M4.apply(M, p) : p.slice());
    for (const f of m.F) this.F.push({ v: f.v.map(i => i + b), mat: f.mat, uv: f.uv ? f.uv.map(t => t.slice()) : null, part: f.part });
    for (const [k, d] of Object.entries(m.A)) { const t = (this.A[k] ??= new Map()); for (const [i, x] of d) t.set(i + b, Array.isArray(x) ? x.slice() : x); }
    return this;
  }
  xf(M) { this.P = this.P.map(p => M4.apply(M, p)); return this; }
  move(x = 0, y = 0, z = 0) { return this.xf(M4.translate(x, y, z)); }
  rot(axis, deg) { return this.xf(M4.rotate(axis, deg * Math.PI / 180)); }
  scale(x = 1, y = x, z = x) { return this.xf(M4.scale(x, y, z)); }
  // models written z-up turned to y-up: (x, y, z) -> (x, z, -y)
  zUp() { return this.xf(Z_TO.y); }
  warp(fn) { this.P = this.P.map((p, i) => { const q = fn(p, i); return [q[0], q[1], q[2]]; }); return this; }
  // move every point along its normal by fn(p, n)
  push(fn) { const N = this.normals(); this.P = this.P.map((p, i) => { const d = fn(p, N[i], i); return [p[0] + N[i][0] * d, p[1] + N[i][1] * d, p[2] + N[i][2] * d]; }); return this; }
  flip() { for (const f of this.F) { f.v.reverse(); if (f.uv) f.uv.reverse(); } return this; }
  // a value per point (a number or a vector), for these points or all
  tag(name, value, idx = null) { const t = (this.A[name] ??= new Map()); for (const i of idx ?? this.P.keys()) t.set(i, Array.isArray(value) ? value.slice() : value); return this; }
  material(mat) { for (const f of this.F) f.mat = mat; return this; }
  part(name) { for (const f of this.F) f.part = name; return this; }
  tris() { return this.F.reduce((a, f) => a + f.v.length - 2, 0); }
  // area-weighted face normals (Newell's method, so bent quads are fine)
  faceNormals() {
    return this.F.map(f => {
      let x = 0, y = 0, z = 0; const n = f.v.length;
      for (let k = 0; k < n; k++) { const p = this.P[f.v[k]], q = this.P[f.v[(k + 1) % n]]; x += (p[1] - q[1]) * (p[2] + q[2]); y += (p[2] - q[2]) * (p[0] + q[0]); z += (p[0] - q[0]) * (p[1] + q[1]); }
      return [x / 2, y / 2, z / 2];
    });
  }
  normals() {
    const FN = this.faceNormals(), N = this.P.map(() => [0, 0, 0]);
    this.F.forEach((f, k) => { for (const i of f.v) { N[i][0] += FN[k][0]; N[i][1] += FN[k][1]; N[i][2] += FN[k][2]; } });
    return N.map(V.norm);
  }
  // a thin sheet given a back: the same faces turned over, a hair behind
  twoSided(gap = 0.0004) { const g = new Mesh().add(this), N = g.normals(); g.P = g.P.map((p, i) => V.sub(p, V.mul(N[i], gap))); g.flip(); return this.add(g); }
  // closed (or nearly closed) shells: faces turned to look outward (by the sign of the enclosed volume)
  outward() {
    const c = this.P.reduce((a, p) => V.add(a, p), [0, 0, 0]).map(x => x / Math.max(1, this.P.length)); let vol = 0;
    for (const f of this.F) { const p0 = V.sub(this.P[f.v[0]], c); for (let k = 1; k + 1 < f.v.length; k++) vol += V.dot(p0, V.cross(V.sub(this.P[f.v[k]], c), V.sub(this.P[f.v[k + 1]], c))); }
    return vol < 0 ? this.flip() : this;
  }
  // uvs in metres for wood: v along the grain direction g, u across it; end grain (faces along g) mapped across
  uvGrain(g = [1, 0, 0], off = [0, 0]) {
    g = V.norm(g); const FN = this.faceNormals(), a = V.ortho(g), b = V.cross(g, a);
    this.F.forEach((f, k) => {
      let n = V.norm(FN[k]); if (!V.len(n)) n = [0, 0, 1];
      if (Math.abs(V.dot(n, g)) > 0.85) f.uv = f.v.map(i => [V.dot(this.P[i], a) + off[0], V.dot(this.P[i], b) + off[1]]);
      else { const t = V.norm(V.cross(g, n)); f.uv = f.v.map(i => [V.dot(this.P[i], t) + off[0], V.dot(this.P[i], g) + off[1]]); }
    });
    return this;
  }
  bbox() { const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (const p of this.P) for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], p[c]); hi[c] = Math.max(hi[c], p[c]); } return { min: lo, max: hi }; }
  // What generate returns. Points are split where corners of one point have different uvs (normals stay as computed before
  // the split, so the surface still shades smoothly). Faces without uvs get a box projection in metres. Tags become point
  // attributes (missing values: defaults[name] or 0). Options: normals (default true), uvs (default true), defaults.
  build({ normals = true, uvs = true, defaults = {} } = {}) {
    const N = normals ? this.normals() : null, FN = uvs ? this.faceNormals() : null;
    const key = new Map(), src = [], uvOut = [], polys = [];
    this.F.forEach((f, k) => {
      let fuv = f.uv;
      if (uvs && !fuv) {   // box projection, metres: the axis the face looks along chooses the plane (v up on walls)
        const n = FN[k], a = [0, 1, 2].reduce((m, c) => (Math.abs(n[c]) > Math.abs(n[m]) ? c : m), 0), [u, v] = [[2, 1], [0, 2], [0, 1]][a];
        fuv = f.v.map(i => [this.P[i][u], this.P[i][v]]);
      }
      polys.push(f.v.map((i, c) => {
        if (!uvs) return i;
        const t = fuv[c] ?? [0, 0], kk = `${i}|${Math.round(t[0] * 1e6)}|${Math.round(t[1] * 1e6)}`;
        let j = key.get(kk); if (j === undefined) { j = src.length; key.set(kk, j); src.push(i); uvOut.push(t[0], t[1]); } return j;
      }));
    });
    const pts = uvs ? src : this.P.map((_, i) => i);
    // points used by no face still go along (empties, markers)
    if (uvs) { const used = new Set(src); this.P.forEach((_, i) => { if (!used.has(i)) { pts.push(i); uvOut.push(0, 0); } }); }
    const P = new Float32Array(pts.length * 3); pts.forEach((i, j) => P.set(this.P[i], j * 3));
    const attribs = {};
    if (N) { const d = new Float32Array(pts.length * 3); pts.forEach((i, j) => d.set(N[i], j * 3)); attribs.N = { type: 'f32x3', data: d }; }
    if (uvs) attribs.uv = { type: 'f32x2', data: Float32Array.from(uvOut) };
    for (const [name, m] of Object.entries(this.A)) {
      const first = m.values().next().value, size = Array.isArray(first) ? first.length : 1, def = defaults[name] ?? 0;
      if (typeof first === 'string') { attribs[name] = { type: 'str', data: pts.map(i => m.get(i) ?? (typeof def === 'string' ? def : '')) }; continue; }
      const d = new Float32Array(pts.length * size);
      pts.forEach((i, j) => { const x = m.has(i) ? m.get(i) : def; if (size === 1) d[j] = Array.isArray(x) ? x[0] : x; else for (let c = 0; c < size; c++) d[j * size + c] = Array.isArray(x) ? x[c] : x; });
      attribs[name] = { type: size === 1 ? 'f32' : `f32x${size}`, data: d };
    }
    const primAttribs = { mat: { type: 'str', data: this.F.map(f => f.mat ?? 'default') } };
    if (this.F.some(f => f.part)) primAttribs.part = { type: 'str', data: this.F.map(f => f.part ?? '') };
    return { P, polys, attribs, primAttribs: this.F.length ? primAttribs : undefined };
  }
}

// ------------------------------------------------------------------ noise (seeded): fractal sums about -1..1 and vector noise
export function makeNoise(seed = 0) {
  const fbm = (p, f = 1, s = 0, octaves = 4) => fbm3(p[0] * f + s * 31.7, p[1] * f + s * 17.1, p[2] * f + s * 5.3, { seed, octaves }) * (2 - 0.5 ** (octaves - 1));
  const vec = (p, f = 1, s = 0) => { const q = [p[0] * f + s * 13.1, p[1] * f + s * 7.7, p[2] * f + s * 23.9]; return [perlin3(q[0], q[1], q[2], seed), perlin3(q[0] + 31.4, q[1] + 15.9, q[2] + 26.5, seed), perlin3(q[0] - 27.1, q[1] + 82.8, q[2] + 18.2, seed)].map(v => v * 1.6); };
  return { fbm, vec };
}
// a smooth curve through (xs, ys) (cubic Hermite with slopes from neighbours), clamped at the ends
export function curve(xs, ys) {
  const n = xs.length, d = ys.map((_, i) => (i === 0 ? (ys[1] - ys[0]) / (xs[1] - xs[0]) : i === n - 1 ? (ys[n - 1] - ys[n - 2]) / (xs[n - 1] - xs[n - 2]) : ((ys[i] - ys[i - 1]) / (xs[i] - xs[i - 1]) + (ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i])) / 2));
  return x => {
    x = Math.min(Math.max(x, xs[0]), xs[n - 1]); let i = 0; while (i < n - 2 && x >= xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h;
    return (2 * t ** 3 - 3 * t ** 2 + 1) * ys[i] + (t ** 3 - 2 * t ** 2 + t) * h * d[i] + (-2 * t ** 3 + 3 * t ** 2) * ys[i + 1] + (t ** 3 - t ** 2) * h * d[i + 1];
  };
}
export const bezier = (p0, p1, p2, p3, t) => { const u = 1 - t; return p0.map((_, k) => u ** 3 * p0[k] + 3 * u * u * t * p1[k] + 3 * u * t * t * p2[k] + t ** 3 * p3[k]); };

// ------------------------------------------------------------------ shapes
const axisM = axis => Z_TO[axis ?? 'y'] ?? (() => { throw new Error(`axis must be 'x', 'y' or 'z', got ${axis}`); })();

// A box centred on the origin whose edges are rounded over radius r (two facets), one shell of shared points.
// seg: cells along each axis between the rounded edges; skip: sides left open, e.g. [[1, 0]] is the -y side ([axis, 0 low | 1 high]).
export function rbox(sx, sy, sz, { r = 0.008, seg = [1, 1, 1], mat = 'default', skip = [] } = {}) {
  const h = [sx / 2, sy / 2, sz / 2], ax = [];
  for (let a = 0; a < 3; a++) { const hi = h[a] - r; ax.push([-h[a], ...Array.from({ length: seg[a] + 1 }, (_, k) => lerp(-hi, hi, k / seg[a])), h[a]]); }
  const g = new Mesh(), ids = new Map();
  const vid = (i, j, k) => {
    const key = `${i},${j},${k}`;
    if (!ids.has(key)) {
      const p = [ax[0][i], ax[1][j], ax[2][k]], q = p.map((x, a) => clamp(x, -h[a] + r, h[a] - r)), d = V.sub(p, q);
      ids.set(key, g.vert(V.len(d) > 1e-9 ? V.add(q, V.mul(V.norm(d), r)) : p));
    }
    return ids.get(key);
  };
  const n = ax.map(a => a.length);
  for (let a = 0; a < 3; a++) {
    const b = (a + 1) % 3, c = (a + 2) % 3;
    for (const side of [0, n[a] - 1]) {
      if (skip.some(([sa, ss]) => sa === a && ss === (side === 0 ? 0 : 1))) continue;
      for (let i = 0; i < n[b] - 1; i++) for (let j = 0; j < n[c] - 1; j++) {
        const quad = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([di, dj]) => { const idx = [0, 0, 0]; idx[a] = side; idx[b] = i + di; idx[c] = j + dj; return vid(...idx); });
        g.face(side === 0 ? quad.reverse() : quad, mat);
      }
    }
  }
  return g;
}
// a planed timber: a rounded box with uvs along the grain (an axis vector) from a random place in the texture
export function beam(sx, sy, sz, { grain = [1, 0, 0], r = 0.005, seg = [1, 1, 1], mat = 'wood', rand = null, skip = [] } = {}) {
  return rbox(sx, sy, sz, { r, seg, mat, skip }).uvGrain(grain, rand ? [rand() * 3, rand() * 3] : [0, 0]);
}
// A profile [[r, h], ...] turned round the axis; r = 0 at either end closes it with a point. uvs: u round (metres at uvRadius), v along the profile.
export function lathe(profile, n, { mat = 'default', axis = 'y', uvRadius = null } = {}) {
  const g = new Mesh(), I = [], uv = [], ru = uvRadius ?? Math.max(...profile.map(p => p[0]));
  let s = 0;
  profile.forEach(([r, z], k) => {
    if (k) s += Math.hypot(r - profile[k - 1][0], z - profile[k - 1][1]);
    if (r <= 1e-7) { const i = g.vert([0, 0, z]); I.push(new Array(n).fill(i)); }
    else I.push(Array.from({ length: n }, (_, j) => g.vert([r * Math.cos(TAU * j / n), r * Math.sin(TAU * j / n), z])));
    uv.push(Array.from({ length: n + 1 }, (_, j) => [j / n * TAU * ru, s]));
  });
  g.quads(I, mat, { uv, wrap: true });
  return axis === 'z' ? g : g.xf(axisM(axis));
}
// A round rod along a path of points (parallel-transport frames); radius one number or one per point. Caps close the ends.
export function tube(path, radius, { sides = 6, mat = 'default', caps = true } = {}) {
  const P = path.map(p => [p[0], p[1], p[2]]), m = P.length, rad = i => (Array.isArray(radius) ? radius[i] : radius);
  const T = P.map((_, i) => V.norm(V.sub(P[Math.min(i + 1, m - 1)], P[Math.max(i - 1, 0)])));
  const ref = Math.abs(T[0][2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  let Nn = V.norm(V.sub(ref, V.mul(T[0], V.dot(ref, T[0])))); const rows = [], uv = []; let s = 0;
  for (let i = 0; i < m; i++) {
    if (i) { Nn = V.norm(V.sub(Nn, V.mul(T[i], V.dot(Nn, T[i])))); s += V.len(V.sub(P[i], P[i - 1])); }
    const B = V.cross(T[i], Nn), r = rad(i);
    rows.push(Array.from({ length: sides }, (_, j) => V.add(P[i], V.mul(V.add(V.mul(Nn, Math.cos(TAU * j / sides)), V.mul(B, Math.sin(TAU * j / sides))), r))));
    uv.push(Array.from({ length: sides + 1 }, (_, j) => [j / sides * TAU * rad(0), s]));
  }
  const g = new Mesh(), I = g.grid(rows, mat, { uv, wrap: true });
  if (caps) { const c0 = g.vert(P[0]), c1 = g.vert(P[m - 1]); g.quads([new Array(sides).fill(c0), I[0]], mat, { wrap: true }); g.quads([I[m - 1], new Array(sides).fill(c1)], mat, { wrap: true }); }
  return g;
}
// One ring of a regular n-gon with corner radius R at height h round z, its corners rounded over a length e. Per side: the
// rounded corner, the end of its fillet, points at `mids` (fractions along the side), the start of the next fillet.
// shape(p, w) may move a point; w is 1 at a corner and 0 in the middle of a side. Returns points (z-up).
export function polyRing(n, R, h, { mids = [0.5], e = 0.012, rot = 0, shape = null } = {}) {
  const C = Array.from({ length: n }, (_, s) => [R * Math.cos(rot + TAU * s / n), R * Math.sin(rot + TAU * s / n), h]);
  const f = Math.min(e / Math.max(V.len(V.sub(C[1], C[0])), 1e-9), 0.3), k = 1 / (1 + Math.sin(Math.PI * (n - 2) / n / 2)), pts = [];
  for (let s = 0; s < n; s++) {
    const c = C[s], nx = C[(s + 1) % n], pv = C[(s - 1 + n) % n], a = V.lerp(c, nx, f), b = V.lerp(c, pv, f);
    const row = [[V.add(c, V.mul(V.sub(V.mul(V.add(a, b), 0.5), c), k)), 1], [a, 1 - 2 * f], ...mids.map(t => [V.lerp(c, nx, t), Math.abs(2 * t - 1)]), [V.lerp(c, nx, 1 - f), 1 - 2 * f]];
    for (const [p, w] of row) pts.push(shape ? shape(p, w) : p);
  }
  return pts;
}
// Rounded n-gon rings lofted up a profile [[R, h], ...]; R = 0 closes an end with a point. One smooth shell.
// shape(p, w, R, h) may move each point.
export function prism(n, profile, { mat = 'default', mids = [0.5], e = 0.012, rot = 0, shape = null, axis = 'y' } = {}) {
  const g = new Mesh(), I = [], per = n * (3 + mids.length);
  for (const [R, z] of profile) {
    if (R <= 1e-7) { const i = g.vert([0, 0, z]); I.push(new Array(per).fill(i)); }
    else I.push(polyRing(n, R, z, { mids, e, rot, shape: shape ? (p, w) => shape(p, w, R, z) : null }).map(p => g.vert(p)));
  }
  g.quads(I, mat, { wrap: true });
  return axis === 'z' ? g : g.xf(axisM(axis));
}
// rings of points (each a closed loop, the same count) joined by quads; caps: close the first / last ring with a point at its centre
export function loft(rings, { mat = 'default', caps = [false, false], uv = null } = {}) {
  const g = new Mesh(), I = g.grid(rings, mat, { wrap: true, uv }), n = rings[0].length;
  const centre = r => r.reduce((a, p) => V.add(a, p), [0, 0, 0]).map(x => x / r.length);
  if (caps[0]) { const c = g.vert(centre(rings[0])); g.quads([new Array(n).fill(c), I[0]], mat, { wrap: true }); }
  if (caps[1]) { const c = g.vert(centre(rings[rings.length - 1])); g.quads([I[I.length - 1], new Array(n).fill(c)], mat, { wrap: true }); }
  return g;
}
// an ellipsoid (a uv sphere scaled), seg round and rings from pole to pole
export function ellipsoid(centre, radii, { seg = 10, rings = 6, mat = 'default' } = {}) {
  const g = new Mesh(), I = [];
  for (let i = 0; i <= rings; i++) {
    const th = Math.PI * i / rings, y = Math.cos(th), s = Math.sin(th);
    if (i === 0 || i === rings) { const k = g.vert([centre[0], centre[1] + radii[1] * y, centre[2]]); I.push(new Array(seg).fill(k)); continue; }
    I.push(Array.from({ length: seg }, (_, j) => { const a = TAU * j / seg; return g.vert([centre[0] + radii[0] * s * Math.cos(a), centre[1] + radii[1] * y, centre[2] - radii[2] * s * Math.sin(a)]); }));
  }
  g.quads(I, mat, { wrap: true, flip: true });   // rows run pole to pole, so turned to look outward
  return g;
}
// A natural stone from a rounded box (z up): an uneven outline, sides leaning in toward the top, flat cleavage faces shaved
// off the sides, lumps along the normals, fine chisel marks, optionally a flatter top. Returns a z-up mesh (turn it with zUp()).
export function stone(sx, sy, sz, { r = 0.03, seg = [3, 3, 2], seed = 0, lump = 0.02, rough = 0.004, flatTop = 0, mat = 'granite', skip = [[2, 0]], cuts = 5, taper = 0.1, wob = 0.09, shave = 0.8, rand } = {}) {
  const g = rbox(sx, sy, sz, { r, seg, mat, skip }), R = rand ?? mulberry(seed * 7919 + 13), ph = [R() * TAU, R() * TAU, R() * TAU], nz = makeNoise(seed);
  g.warp(p => {
    const a = Math.atan2(p[1] / sy, p[0] / sx), k = 1 + wob * (0.6 * Math.sin(2 * a + ph[0]) + 0.4 * Math.sin(3 * a + ph[1]) + 0.25 * Math.sin(5 * a + ph[2])), t = 1 - taper * (p[2] / sz + 0.5);
    return [p[0] * k * t, p[1] * k * t, p[2]];
  });
  for (let c = 0; c < cuts; c++) {
    const a = R() * TAU, n = V.norm([Math.cos(a), Math.sin(a), lerp(-0.15, 0.45, R())]);
    const d = Math.max(...g.P.map(p => V.dot(p, n))) * lerp(shave, 0.5 + shave / 2, R());
    g.warp(p => V.sub(p, V.mul(n, Math.max(0, V.dot(p, n) - d) * 0.85)));
  }
  return g.push((p, n) => (lump * nz.fbm(p, 2.6 / Math.max(sx, sy, sz), seed, 3) + rough * nz.fbm(p, 14, seed + 5, 3)) * (1 - flatTop * smooth((n[2] - 0.5) / 0.4)));
}
// A bamboo culm along +z from 0 to L (z-up), radius r, a raised ring at each node height. top: 'node' (closed just above a
// node, a shallow dish), 'bore' (open, the hollow showing) or null (left open); cut: tangent of a diagonal cut at the top,
// cutDir its long lip's azimuth (radians). bottom 'flat' closes the foot. uvs: u round the culm, v along it, in metres.
export function culm(L, r, { sides = 12, nodes = [], mat = 'bamboo', taper = 0, ridge = 0.075, top = 'node', bottom = null, cut = 0, cutDir = 0, wall = 0.16, bore = 0.1, extra = 0.3, rand = null } = {}) {
  const g = new Mesh(), low = L - 2 * r * cut;
  let zs = [[0, 1]];
  for (const zn of [...nodes].sort((a, b) => a - b)) zs.push([zn - 0.009, 1], [zn, 1 + ridge], [zn + 0.008, 0.975]);
  zs = zs.filter(([z]) => z === 0 || (z > 0.004 && z < low - 0.004)); zs.push([L, 1]);
  const rings = [zs[0]];
  for (let q = 0; q + 1 < zs.length; q++) {
    const a = zs[q], b = zs[q + 1], gap = Math.min(b[0], low) - a[0], k = Math.max(0, Math.floor(gap / extra));
    for (let i = 1; i <= k; i++) rings.push([a[0] + gap * i / (k + 1), 1]);
    rings.push(b);
  }
  const [u0, v0] = rand ? [rand() * 2, rand() * 2] : [0, 0];
  const ring = (z, rad, topRing = false) => Array.from({ length: sides }, (_, j) => { const a = TAU * j / sides; return [rad * Math.cos(a), rad * Math.sin(a), z - (topRing ? cut * r * (1 - Math.cos(a - cutDir)) : 0)]; });
  const Rz = z => r * (1 - taper * z / L);
  g.grid(rings.map(([z, k]) => ring(z, Rz(z) * k, z === L)), mat, { uv: rings.map(([z]) => Array.from({ length: sides + 1 }, (_, j) => [u0 + j / sides * TAU * r, v0 + z])), wrap: true });
  const rt = Rz(L), w = rt * wall, uvc = rad => Array.from({ length: sides + 1 }, (_, j) => [u0 + rad * Math.cos(TAU * j / sides), v0 + rad * Math.sin(TAU * j / sides)]);
  if (top) {
    g.grid([ring(L, rt, true), ring(L, rt - w, true)], mat, { uv: [uvc(rt), uvc(rt - w)], wrap: true });   // the cut rim
    if (top === 'node') {
      const I = g.grid([ring(L, rt - w, true), ring(L - 0.006, rt - w - 0.002, true)], mat, { wrap: true }), c = g.vert([0, 0, L - 0.007 - cut * r]);
      g.quads([I[1], new Array(sides).fill(c)], mat, { wrap: true });
    } else {
      const b0 = g.count, I = g.grid([ring(L, rt - w, true), ring(low - bore, rt - w)], mat, { wrap: true }), c = g.vert([0, 0, low - bore]);
      g.quads([I[1], new Array(sides).fill(c)], mat, { wrap: true });
      g.tag('ao', 0.06, Array.from({ length: g.count - b0 - sides }, (_, i) => b0 + sides + i));   // the hollow is dark
    }
  }
  if (bottom === 'flat') { const I = g.grid([ring(0, Rz(0))], mat), c = g.vert([0, 0, 0]); g.quads([new Array(sides).fill(c), I[0]], mat, { wrap: true }); }
  return g;
}
// a few turns of cord wound round a pole of radius R about z, centred on z = 0
export function lashing(R, { turns = 3, cord = 0.004, sides = 8, mat = 'cord' } = {}) {
  const prof = [];
  for (let t = 0; t < turns; t++) { const zc = (t - (turns - 1) / 2) * 2 * cord; prof.push([R + cord * 0.15, zc - cord], [R + cord * 1.5, zc]); }
  prof.push([R + cord * 0.15, (turns - 1) * cord + cord]);
  return lathe(prof, sides, { mat, axis: 'z' });
}
// a cord knot at the origin facing -y (z-up), with two loose ends hanging
export function knot(size = 0.009, { tails = 0.045, droop = 0.6, mat = 'cord', rand = null } = {}) {
  const g = lathe([[0, -size], [size * 0.8, -size * 0.5], [size, 0], [size * 0.8, size * 0.5], [0, size]], 6, { mat, axis: 'z' }).scale(1, 0.8, 1);
  for (const sgn of [-1, 1]) {
    const a = sgn * (0.5 + (rand ? rand() * 0.3 : 0.1)), d = V.norm([Math.sin(a), -0.35, Math.cos(a) * (1 - droop) - droop * 0.4]);
    const p1 = V.mul(d, tails * 0.5), p2 = V.add(p1, V.mul(V.norm(V.add(d, [0, -0.1, -droop])), tails * 0.5));
    g.add(tube([[0, 0, 0], p1, p2], [size * 0.42, size * 0.38, size * 0.3], { sides: 4, mat }));
  }
  return g;
}

// a small seeded generator (mulberry32): rand() in [0, 1)
// ------------------------------------------------------------------ ships' hulls
// A ship's lines: x along the ship (the bow at +length/2), y up with the design waterline at y = 0 and the keel at -draft,
// z across (starboard +z). Stations from stern to bow; each section below the waterline a superellipse (round or V-shaped
// toward the ends, flat-floored and hard-bilged amidships when the hull is full), straight above it from the waterline's
// breadth to the deck's (flare toward the bow, tumblehome on old hulls); the keel line rising into the stem at the bow
// (`bow.run` of the length: long and straight for a raked stem, short for a plumb one; `bow.curve` > 1 a spoon, < 1 a
// clipper's hollow) and at the stern into a transom, a rounded counter or a stern post; the deck rising toward the ends
// (sheer). The waterplane's fullness is solved so the hull's block coefficient below the waterline is `cb`.
//   hullLines(spec) -> { deckAt(x), keelAt(x), halfBreadth(x, y), deckHalf(x), waterHalf(x), volume, cb, displacement (t of
//     sea water), waterplane (m^2), spec }
//   hull(spec) -> a closed kit mesh, faces outward (sides and bottom `mat`, the flat deck from rail to rail `deckMat`, the
//     transom `mat`), with `lines` attached: ready for boolean, bevel and uv. hullDeck(spec, { inset, from, to }) -> a closed
//     prism over the deck's outline inset by `inset`, from deck + from to deck + to along the sheer: cut it from the hull for
//     bulwarks round a sunken deck.
// spec: { length, beam, depth (keel to deck amidships), draft, cb (0.35 fine .. 0.85 full), deadrise (0 flat floor .. 1 V),
//   bow: { run, curve, entrance (share of the length the deck narrows over) }, stern: { kind: 'transom' | 'round' |
//   'pointed', width (transom's half-breadth at the deck, share of the half beam), rise (keel's height at the stern, share of
//   the draft: -1 the keel, 0 the waterline, > 0 above it), run, curve, entrance }, sheer: [aft, fore] (m), tumblehome (share),
//   stations, levels, mat, deckMat }
export function hullLines(spec = {}) {
  const L = spec.length ?? 30, B = spec.beam ?? L / 5, T = spec.draft ?? B * 0.35, D = Math.max(spec.depth ?? T * 1.6, T + 0.05);
  const bow = { run: 0.08, curve: 1, entrance: 0.35, ...(spec.bow ?? {}) }, kind = spec.stern?.kind ?? 'transom';
  const stern = { kind, width: kind === 'transom' ? 0.6 : kind === 'round' ? 0.25 : 0.01, rise: kind === 'transom' ? -0.2 : kind === 'round' ? 0.5 : 1.0, run: kind === 'pointed' ? 0.08 : 0.16, curve: kind === 'pointed' ? 1 : 1.6, entrance: 0.3, ...(spec.stern ?? {}) };
  const sheer = spec.sheer ?? [0, 0], tumble = spec.tumblehome ?? 0, deadrise = spec.deadrise ?? 0.2, cbWant = clamp(spec.cb ?? 0.6, 0.3, 0.9);
  const yd = s => D - T + sheer[0] * Math.max(0, 1 - s / 0.5) ** 2 + sheer[1] * Math.max(0, (s - 0.5) / 0.5) ** 2;
  const ystern = kind === 'pointed' ? yd(0) - 0.02 * D : stern.rise > 0 ? stern.rise * (yd(0) - 0) : stern.rise * T;
  const yk = s => {
    if (s > 1 - bow.run) { const u = (s - (1 - bow.run)) / bow.run; return -T + (yd(1) - 0.02 * D + T) * u ** bow.curve; }
    if (s < stern.run) { const u = (stern.run - s) / stern.run; return -T + (ystern + T) * u ** stern.curve; }
    return -T;
  };
  const wpow = (u, a, b) => Math.pow(Math.max(0, 1 - Math.pow(clamp(u), a)), b);
  // the deck's outline: full amidships, narrowing to the stem and to the transom (or a point); fuller bows on fuller hulls
  const deckOf = phi => s => {
    const ub = (s - (1 - bow.entrance)) / bow.entrance, us = (stern.entrance - s) / stern.entrance;
    let h = 1;
    if (ub > 0) h = Math.min(h, wpow(ub, 2 + 1.2 * Math.max(0, phi - 1), 0.85));
    if (us > 0) h = Math.min(h, stern.width + (1 - stern.width) * wpow(us, 2, 0.5));
    return (B / 2) * Math.max(h, 0.012) * (1 - tumble);
  };
  // the waterline's and the sections': one fullness phi, solved for cb (fuller waterlines, shorter entrance and run, fuller
  // sections toward the ends); the waterline leaves the water where the keel rises above it
  const midN = cbWant < 0.45 ? lerp(1.3, 2, clamp((cbWant - 0.3) / 0.15)) : 2 + 6 * (1 - deadrise) * clamp((cbWant - 0.45) / 0.4);
  const make = phi => {
    const a = clamp(1.1 + 2.2 * phi, 0.5, 14), b = clamp(1.1 - 0.2 * phi, 0.4, 2.2), eB = clamp(0.5 - 0.06 * phi, 0.2, 0.6), eS = clamp(0.45 - 0.05 * phi, 0.18, 0.55);
    const nEnd = clamp(1.4 + 0.5 * phi, 1.05, Math.max(1.4, midN)), nAt = s => lerp(nEnd, midN, 1 - smooth(Math.abs(2 * s - 1) * 1.15 - 0.15));
    const hd = deckOf(phi);
    const hw = s => {
      const ub = (s - (1 - eB)) / eB, us = (eS - s) / eS; let h = 1;
      if (ub > 0) h = Math.min(h, wpow(ub, a, b));
      if (us > 0) h = Math.min(h, wpow(us, a, b * 0.8));
      const k = yk(s);
      return (B / 2) * h * Math.sqrt(clamp(-k / (0.35 * T)));
    };
    const hb = (s, y) => {
      const k = yk(s), top = yd(s), d = hd(s), w = Math.min(hw(s), d * 1.0001 / (1 - tumble) + 1e-9);
      if (y > top) return 0;
      if (k >= 0) { const t = clamp((y - k) / Math.max(1e-6, top - k)); return y < k ? 0 : d * Math.sqrt(1 - (1 - t) ** 2); }
      if (y < k) return 0;
      if (y <= 0) { const n = nAt(s), t = clamp(-y / -k); return w * Math.pow(Math.max(0, 1 - Math.pow(t, n)), 1 / n); }
      // above the waterline: on from the side's own tangent there (upright) out to the deck's edge (flare) or in (tumblehome)
      const t = y / Math.max(1e-6, top);
      return w + (d - w) * t * t;
    };
    return { hw, hb, hd };
  };
  // the volume below the waterline by sections (Simpson-free: fine midpoint sums)
  const volumeOf = hb => {
    let v = 0; const S = 240, Y = 60;
    for (let i = 0; i < S; i++) { const s = (i + 0.5) / S, k = yk(s); if (k >= 0) continue; let a = 0; for (let j = 0; j < Y; j++) { const y = k + (j + 0.5) / Y * -k; a += 2 * hb(s, y) * (-k / Y); } v += a * L / S; }
    return v;
  };
  let lo = -1.5, hi = 4, best = make(1.5);
  for (let it = 0; it < 22; it++) { const mid = (lo + hi) / 2, m = make(mid), cb = volumeOf(m.hb) / (L * B * T); best = m; if (cb < cbWant) lo = mid; else hi = mid; }
  const volume = volumeOf(best.hb);
  let wpA = 0; for (let i = 0; i < 400; i++) wpA += 2 * best.hb((i + 0.5) / 400, -1e-6) * L / 400;
  const sOf = x => clamp(x / L + 0.5);
  return {
    spec: { ...spec, length: L, beam: B, draft: T, depth: D }, bow, stern, L, B, T, D,
    deckAt: x => yd(sOf(x)), keelAt: x => yk(sOf(x)), deckHalf: x => best.hd(sOf(x)), waterHalf: x => best.hb(sOf(x), -1e-6),
    halfBreadth: (x, y) => best.hb(sOf(x), y), volume, cb: volume / (L * B * T), displacement: volume * 1.025, waterplane: wpA,
    // (by station, for the mesh)
    _s: { yd, yk, hd: best.hd, hb: best.hb },
  };
}
export function hull(spec = {}) {
  const lines = hullLines(spec), { yd, yk, hd, hb } = lines._s, L = lines.L, T = lines.T;
  const S = spec.stations ?? 44, M = spec.levels ?? 12, mat = spec.mat ?? 'hull', deckMat = spec.deckMat ?? 'deck';
  const rings = [];
  for (let i = 0; i <= S; i++) {
    const u = i / S, s = lerp(u, 0.5 - 0.5 * Math.cos(Math.PI * u), 0.65), x = (s - 0.5) * L, top = yd(s), k = Math.min(yk(s), top - 0.01 * lines.D);
    // levels from the deck down to the keel
    // (the same share of the section's height at every station, closer together toward the bilge, so rows run smoothly
    // along the hull whatever the keel does)
    const ys = []; for (let j = 0; j <= M; j++) ys.push(top - (top - k) * (1 - (1 - j / M) ** 1.5));
    ys[M] = k;
    const half = ys.map((y, j) => { const w = j === ys.length - 1 ? 0 : j === 0 ? hd(s) : Math.max(hb(s, y), 0.004 * lines.B); return [x, y, w]; });
    // the deck's edge is the deck's half-breadth (the side reaches it at the top)
    const ring = [...half.map(([px, py, w]) => [px, py, -w]), ...half.slice(0, -1).reverse().map(([px, py, w]) => [px, py, w])];
    rings.push(ring);
  }
  const g = new Mesh(), I = g.grid(rings, mat, { wrap: true }), n = rings[0].length;
  // the deck: the quads across from the starboard rail to the port rail (the wrap's last column) are the deck's
  const deckFaces = new Set(); for (let i = 0; i < S; i++) deckFaces.add(i * n + n - 1);
  g.F.forEach((f, k) => { if (deckFaces.has(k)) f.mat = deckMat; });
  const centre = r => r.reduce((a, p) => V.add(a, p), [0, 0, 0]).map(v => v / r.length);
  const c0 = g.vert(centre(rings[0])), c1 = g.vert(centre(rings[S]));
  g.quads([new Array(n).fill(c0), I[0]], mat, { wrap: true }); g.quads([I[S], new Array(n).fill(c1)], mat, { wrap: true });
  g.outward();
  g.lines = lines;
  return g;
}
export function hullDeck(spec = {}, { inset = 0.2, from = -1, to = 4, stations = 40, mat = 'cut' } = {}) {
  const lines = spec.deckAt ? spec : hullLines(spec), { yd, hd } = lines._s, L = lines.L;
  // the stretch of the deck wider than the inset
  let s0 = 0, s1 = 1; while (s0 < 0.5 && hd(s0) <= inset + 0.02) s0 += 0.002; while (s1 > 0.5 && hd(s1) <= inset + 0.02) s1 -= 0.002;
  const rings = [];
  for (let i = 0; i <= stations; i++) {
    const s = lerp(s0, s1, i / stations), x = (s - 0.5) * L, w = Math.max(0.01, hd(s) - inset), y = yd(s);
    rings.push([[x, y + from, -w], [x, y + to, -w], [x, y + to, w], [x, y + from, w]]);
  }
  return loft(rings, { mat, caps: [true, true] }).outward();
}
export function mulberry(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// What code ops receive as `kit`.
export function makeKit(seed = 0) {
  return {
    mesh: () => new Mesh(), Mesh, V, M4, rbox, beam, lathe, tube, polyRing, prism, loft, ellipsoid, stone, culm, lashing, knot, hull, hullLines, hullDeck,
    curve, bezier, airframe, noise: makeNoise(seed), rng: s => mulberry(s), smooth, lerp, clamp, TAU,
    // climbing hardware (src/geo/gear.js): kit.gear('bolt' | 'piton' | 'screw' | 'vthread' | 'picket' | 'deadman' | 'wand' |
    // 'cairn' | 'quickdraw' | 'sling' | 'carabiner' | 'link' | 'ring', { seed })
    gear: (kind, o) => gearMesh(kind, o),
  };
}
