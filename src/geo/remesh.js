// Remeshing: an even mesh of triangles about `L` metres on a side over the same surface (isotropic, after Botsch and
// Kobbelt 2004), keeping its sharp features; and a surface from a signed-distance volume by marching tetrahedra.
//
// isotropic(P, T, { L, iterations, featureAngle, project, limits, work, mem, held }) -> { P, T, flags, features }: each
//   pass splits edges longer than 4/3 L, collapses edges shorter than 4/5 L (never into an edge longer than 4/3 L,
//   never turning a face over, never joining two parts of the surface), flips edges toward valence 6, and moves every
//   point toward the middle of its ring along the surface, then back onto the original surface (the nearest point).
//   Feature edges (those turning more than featureAngle, and borders) are never flipped; their points slide only along
//   them and are put back on the original feature lines; corners (where the number of feature edges is not two, or a
//   feature line turns sharply) never move. Nothing folds: a point moves only where no face round it turns over, folds
//   flat or tips by 60 degrees (else half way, else not at all), one point at a time; a flip's new faces stay within
//   the feature angle of the pair they replace; a collapse along a feature line keeps the line within a tenth of L of
//   the original's (a hole smaller than L stays round enough that its wall does not cross itself). The mesh never grows
//   past `limits` (a node's: GEO_LIMITS when not given): a split that would make more points or triangles than they
//   allow (those a collapse has since removed counted too) throws over_limit, so no pass can run on until memory is
//   gone. With `work` (a node's workCounter for WORK_LIMITS.remesh) and `mem` (its account), what the passes do and
//   hold is counted as they go, as ops/remesh.js counts it before they start: a unit for each triangle at the start of
//   each pass, eight for each triangle a split makes; and once the mesh outgrows the `held` triangles its caller
//   reserved for (isotropicHolds), what more it holds, before it is made. A caller that gives neither (a page) runs as
//   before.
// marchingTets(field, layer, iso, limits) -> { P, T }: the iso-surface of a volume's samples, each cube between eight
//   samples cut into six tetrahedra round one diagonal (the same in every cube, so neighbours agree): closed and manifold
//   where the surface stays inside the volume, wound so that faces look out of the inside (values below iso). With limits
//   (a node's), held to them as it goes, its points (in plain arrays) to GEO_LIMITS.builder too.
import { PairMap } from './edges.js';
import { nearestTo } from './nearest.js';
import { GEO_LIMITS, overLimit } from './limits.js';

const KEY = 67108864;
const ek = (a, b) => (a < b ? a * KEY + b : b * KEY + a);

// ------------------------------------------------------------------ growable typed arrays
class Grow {
  constructor(C, n) { this.C = C; this.a = new C(Math.max(16, n)); this.n = 0; }
  ensure(n) { if (n > this.a.length) { let m = this.a.length; while (m < n) m *= 2; const b = new this.C(m); b.set(this.a.subarray(0, this.n)); this.a = b; } }
}

// What the passes hold, in 4-byte values ([values, what] pairs, for a node's account), for a mesh of `tris` triangles at its
// largest (half a point each) made from `n` input triangles: its points and triangles as they grow (by doubling) with the
// points' flags, each point's list of triangles (plain arrays), a pass's hash and list of edges, the relaxation's arrays;
// and, for each of the input's triangles, its copy and the nearest-point tree that puts points back on it (kept; the
// tree's building and the feature lines' smaller tree are made and dropped inside the passes, not counted)
export const isotropicHolds = (tris, n) => [[13 * tris, 'the points and triangles as they grow'], [14 * tris, "each point's triangles (plain arrays)"], [24 * tris, "a pass's hash of edges"], [6 * tris, "a pass's edges (plain arrays)"], [13 * tris, "the relaxation's arrays"], [12 * n, "the input's copy for its nearest-point tree"], [11 * n, "the input's nearest-point tree"]];
const HELD = isotropicHolds(1, 0).reduce((t, [v]) => t + v, 0);   // values a triangle of the mesh holds

export function isotropic(Pin, Tin, o) {
  const L = o.L, hi = 4 / 3 * L, lo = 4 / 5 * L, cosF = Math.cos(o.featureAngle * Math.PI / 180);
  const V = new Grow(Float64Array, Pin.length * 2); V.ensure(Pin.length); V.a.set(Pin); V.n = Pin.length;
  const T = new Grow(Int32Array, Tin.length * 2); T.ensure(Tin.length); T.a.set(Tin); T.n = Tin.length;
  let nv = Pin.length / 3;
  const flag = new Grow(Uint8Array, nv * 2); flag.n = nv; flag.ensure(nv);   // 0 regular, 1 on a feature line, 2 corner, 9 gone
  const vt = Array.from({ length: nv }, () => []);
  for (let t = 0; t < T.n / 3; t++) for (let k = 0; k < 3; k++) vt[T.a[t * 3 + k]].push(t);
  const P = () => V.a, Tr = () => T.a;
  const alive = t => Tr()[t * 3] >= 0;
  const has = (t, v) => { const a = Tr(); return a[t * 3] === v || a[t * 3 + 1] === v || a[t * 3 + 2] === v; };
  const trisWith = (a, b) => vt[a].filter(t => alive(t) && has(t, b));
  const normalOf = (a, b, c, pa) => {
    const p = P(), A = pa?.[0] === a ? pa[1] : [p[a * 3], p[a * 3 + 1], p[a * 3 + 2]];
    const B = pa?.[0] === b ? pa[1] : [p[b * 3], p[b * 3 + 1], p[b * 3 + 2]], C = pa?.[0] === c ? pa[1] : [p[c * 3], p[c * 3 + 1], p[c * 3 + 2]];
    const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2], wx = C[0] - A[0], wy = C[1] - A[1], wz = C[2] - A[2];
    return [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx];
  };
  const dist = (a, b) => { const p = P(); return Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]); };
  const ring = v => { const s = new Set(); for (const t of vt[v]) if (alive(t)) for (let k = 0; k < 3; k++) { const u = Tr()[t * 3 + k]; if (u !== v) s.add(u); } return s; };

  // ---------------------------------------------------------------- features of the original
  const feat = new Set();
  {
    const em = new Map();
    for (let t = 0; t < T.n / 3; t++) for (let k = 0; k < 3; k++) { const a = Tr()[t * 3 + k], b = Tr()[t * 3 + (k + 1) % 3], key = ek(a, b); const l = em.get(key); if (l) l.push(t); else em.set(key, [t]); }
    for (const [key, ts] of em) {
      if (ts.length !== 2) { feat.add(key); continue; }
      const [t1, t2] = ts, n1 = normalOf(...Tr().subarray(t1 * 3, t1 * 3 + 3)), n2 = normalOf(...Tr().subarray(t2 * 3, t2 * 3 + 3));
      const l1 = Math.hypot(...n1), l2 = Math.hypot(...n2);
      if (l1 > 0 && l2 > 0 && (n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2]) / (l1 * l2) < cosF) feat.add(key);
    }
  }
  const featEdges = [...feat].map(k => [Math.floor(k / KEY), k % KEY]);
  // points: corners where feature edges do not make one line through them
  {
    const fe = Array.from({ length: nv }, () => []);
    for (const [a, b] of featEdges) { fe[a].push(b); fe[b].push(a); }
    for (let v = 0; v < nv; v++) {
      if (!vt[v].length) { flag.a[v] = 9; continue; }
      const c = fe[v].length;
      if (c === 0) continue;
      if (c !== 2) { flag.a[v] = 2; continue; }
      const p = P(), d1 = [p[fe[v][0] * 3] - p[v * 3], p[fe[v][0] * 3 + 1] - p[v * 3 + 1], p[fe[v][0] * 3 + 2] - p[v * 3 + 2]], d2 = [p[fe[v][1] * 3] - p[v * 3], p[fe[v][1] * 3 + 1] - p[v * 3 + 1], p[fe[v][1] * 3 + 2] - p[v * 3 + 2]];
      const cs = (d1[0] * d2[0] + d1[1] * d2[1] + d1[2] * d2[2]) / (Math.hypot(...d1) * Math.hypot(...d2) || 1);
      flag.a[v] = cs > -cosF ? 2 : 1;   // a line turning by more than the feature angle is a corner
    }
  }
  // where to put points back: the original surface, and its feature lines (as degenerate triangles a, b, b)
  const onSurface = o.project ?? nearestTo(Float64Array.from(Pin), Int32Array.from(Tin));
  const fT = []; for (const [a, b] of featEdges) fT.push(a, b, b);
  const onFeature = fT.length ? nearestTo(Float64Array.from(Pin), Int32Array.from(fT)) : null;
  const tmp = new Float64Array(3);

  // (the most points and triangles the mesh may grow to: the node's limits)
  const maxP = o.limits?.points ?? GEO_LIMITS.points, maxT = o.limits?.prims ?? GEO_LIMITS.prims;
  const tooMany = (n, max, what) => overLimit(`remesh would make more than the ${max} ${what} a node may have (GEO_LIMITS.${what === 'triangles' ? 'prims' : what}), splitting toward edges of ${+L.toPrecision(4)} (it has made ${n})`, 'A longer edgeLength (or fewer iterations).');
  // (with the node's account: a mesh of nt triangles and np points holds what the larger of nt and 2 np triangles hold
  // (isotropicHolds, half a point a triangle); past what was held, a sixteenth more at a time, reserved before it is made)
  const mem = o.mem, work = o.work;
  let held = o.held ?? 0;
  const holding = (nt, np) => {
    const size = Math.max(nt, 2 * np);
    if (!mem || size <= held) return;
    const more = Math.max(size - held, Math.ceil(held / 16));
    mem.reserve(HELD * more, `remesh's passes, splitting toward edges of ${+L.toPrecision(4)} m: what ${more} more triangles hold, past the ${held} counted so far`);
    held += more;
  };
  const newVertex = (x, y, z, f) => {
    if (nv >= maxP) tooMany(nv, maxP, 'points');
    holding(T.n / 3, nv + 1);
    V.ensure(V.n + 3); V.a[V.n++] = x; V.a[V.n++] = y; V.a[V.n++] = z;
    flag.ensure(nv + 1); flag.a[nv] = f; flag.n = nv + 1; vt.push([]);
    return nv++;
  };
  const newTri = (a, b, c) => { if (T.n / 3 >= maxT) tooMany(T.n / 3, maxT, 'triangles'); holding(T.n / 3 + 1, nv); work?.add(8); T.ensure(T.n + 3); T.a[T.n++] = a; T.a[T.n++] = b; T.a[T.n++] = c; return T.n / 3 - 1; };

  // ---------------------------------------------------------------- split
  const split = (a, b) => {
    const ts = trisWith(a, b);
    if (!ts.length || ts.length > 2) return false;
    const p = P(), isF = feat.has(ek(a, b));
    const m = newVertex((p[a * 3] + p[b * 3]) / 2, (p[a * 3 + 1] + p[b * 3 + 1]) / 2, (p[a * 3 + 2] + p[b * 3 + 2]) / 2, isF ? 1 : 0);
    for (const t of ts) {
      const tr = Tr(); let k = 0;
      for (; k < 3; k++) { const x = tr[t * 3 + k], y = tr[t * 3 + (k + 1) % 3]; if ((x === a && y === b) || (x === b && y === a)) break; }
      const x = tr[t * 3 + k], y = tr[t * 3 + (k + 1) % 3], z = tr[t * 3 + (k + 2) % 3];
      tr[t * 3] = x; tr[t * 3 + 1] = m; tr[t * 3 + 2] = z;
      const t2 = newTri(m, y, z);
      const vy = vt[y]; vy[vy.indexOf(t)] = t2; vt[z].push(t2); vt[m].push(t, t2);
    }
    if (isF) { feat.delete(ek(a, b)); feat.add(ek(a, m)); feat.add(ek(m, b)); }
    return true;
  };
  // ---------------------------------------------------------------- collapse a into b (b moves to `to`)
  const rank = v => (flag.a[v] === 2 ? 2 : flag.a[v] === 1 ? 1 : 0);
  const collapse = (a, b) => {
    const ra = rank(a), rb = rank(b), isF = feat.has(ek(a, b));
    if (ra > rb) { const t = a; a = b; b = t; }
    const fa = rank(a), fb = rank(b);
    if (fa === 2) return false;                         // corners stay
    if (fa === 1 && !isF) return false;                 // a feature point only slides along its line
    if (fa >= 1 && fb >= 1 && !isF) return false;
    const ts = trisWith(a, b);
    if (!ts.length) return false;
    // the link condition
    const ra2 = ring(a), rb2 = ring(b); let common = 0; for (const u of ra2) if (rb2.has(u)) common++;
    if (common !== ts.length) return false;
    if (ra2.size + rb2.size - common - 2 < 3) return false;
    const p = P();
    const to = fa === 0 && fb === 0 ? [(p[a * 3] + p[b * 3]) / 2, (p[a * 3 + 1] + p[b * 3 + 1]) / 2, (p[a * 3 + 2] + p[b * 3 + 2]) / 2] : [p[b * 3], p[b * 3 + 1], p[b * 3 + 2]];
    // along a feature line, the line must stay where it was: the side that replaces a's two keeps within a tenth of L of
    // the original feature lines (a hole smaller than L kept round enough that its wall does not cross itself, not worn
    // down to a triangle one collapse at a time)
    if (fa === 1 && onFeature) for (const u of ra2) {
      if (u === b || !feat.has(ek(a, u))) continue;
      for (const s2 of [0.25, 0.5, 0.75]) {
        const qx = to[0] + (p[u * 3] - to[0]) * s2, qy = to[1] + (p[u * 3 + 1] - to[1]) * s2, qz = to[2] + (p[u * 3 + 2] - to[2]) * s2;
        if (onFeature(qx, qy, qz, tmp).tri < 0 || Math.hypot(tmp[0] - qx, tmp[1] - qy, tmp[2] - qz) > 0.1 * L) return false;
      }
    }
    // no edge longer than hi, no face turned over or squeezed flat
    for (const u of ra2) if (u !== b && Math.hypot(p[u * 3] - to[0], p[u * 3 + 1] - to[1], p[u * 3 + 2] - to[2]) > hi) return false;
    for (const v of [a, b]) for (const t of vt[v]) {
      if (!alive(t) || ts.includes(t)) continue;
      const tr = Tr(), c = [tr[t * 3], tr[t * 3 + 1], tr[t * 3 + 2]], before = normalOf(c[0], c[1], c[2]);
      const after = normalOf(c[0] === a || c[0] === b ? -1 : c[0], c[1] === a || c[1] === b ? -1 : c[1], c[2] === a || c[2] === b ? -1 : c[2], [-1, to]);
      const lb = Math.hypot(...before), la = Math.hypot(...after);
      if (lb < 1e-30) continue;
      if (la < 1e-12 * lb || (after[0] * before[0] + after[1] * before[1] + after[2] * before[2]) / (la * lb) < 0.2) return false;
    }
    // apply
    for (const t of ts) { const tr = Tr(); for (let k = 0; k < 3; k++) { const v = tr[t * 3 + k]; if (v !== a) { const l = vt[v], i = l.indexOf(t); if (i >= 0) l.splice(i, 1); } } tr[t * 3] = -1; tr[t * 3 + 1] = -1; tr[t * 3 + 2] = -1; }
    for (const t of vt[a]) { if (!alive(t)) continue; const tr = Tr(); for (let k = 0; k < 3; k++) if (tr[t * 3 + k] === a) tr[t * 3 + k] = b; vt[b].push(t); }
    vt[a] = []; flag.a[a] = 9;
    p[b * 3] = to[0]; p[b * 3 + 1] = to[1]; p[b * 3 + 2] = to[2];
    for (const u of ra2) if (feat.has(ek(a, u))) { feat.delete(ek(a, u)); if (u !== b) feat.add(ek(b, u)); }
    vt[b] = vt[b].filter(t => alive(t));
    return true;
  };
  // ---------------------------------------------------------------- flip toward valence 6
  const flip = (a, b) => {
    if (feat.has(ek(a, b))) return false;
    const ts = trisWith(a, b);
    if (ts.length !== 2) return false;
    const tr = Tr();
    // t1 runs a -> b
    let [t1, t2] = ts, k1 = 0;
    for (; k1 < 3; k1++) if (tr[t1 * 3 + k1] === a && tr[t1 * 3 + (k1 + 1) % 3] === b) break;
    if (k1 === 3) { [t1, t2] = [t2, t1]; for (k1 = 0; k1 < 3; k1++) if (tr[t1 * 3 + k1] === a && tr[t1 * 3 + (k1 + 1) % 3] === b) break; if (k1 === 3) return false; }
    const c = tr[t1 * 3 + (k1 + 2) % 3];
    let d = -1; for (let k = 0; k < 3; k++) { const x = tr[t2 * 3 + k]; if (x !== a && x !== b) d = x; }
    if (d < 0 || c === d || vt[c].some(t => alive(t) && has(t, d))) return false;
    const val = v => vt[v].length, dev = (v, x) => (val(v) + x - 6) ** 2;
    if (dev(a, -1) + dev(b, -1) + dev(c, 1) + dev(d, 1) >= dev(a, 0) + dev(b, 0) + dev(c, 0) + dev(d, 0)) return false;
    // not across a fold, and the new faces facing the old way
    const n1 = normalOf(a, b, c), n2 = normalOf(b, a, d), nA = normalOf(a, d, c), nB = normalOf(b, c, d);
    const dt = (x, y) => (x[0] * y[0] + x[1] * y[1] + x[2] * y[2]) / (Math.hypot(...x) * Math.hypot(...y) || 1);
    if (dt(n1, n2) < cosF) return false;
    // (each new face within the feature angle of the pair it replaces, not just facing roughly its way: a flip between
    // two faces of a chamfer whose far corners lie on the flat face beside it made a face in that face's plane, folded
    // over it)
    const s = [n1[0] + n2[0], n1[1] + n2[1], n1[2] + n2[2]], keep = Math.max(0.2, cosF);
    if (dt(nA, s) < keep || dt(nB, s) < keep) return false;
    tr[t1 * 3] = a; tr[t1 * 3 + 1] = d; tr[t1 * 3 + 2] = c;
    tr[t2 * 3] = b; tr[t2 * 3 + 1] = c; tr[t2 * 3 + 2] = d;
    vt[a].splice(vt[a].indexOf(t2), 1); vt[b].splice(vt[b].indexOf(t1), 1); vt[c].push(t2); vt[d].push(t1);
    return true;
  };
  const edges = () => {
    const tr = Tr(), nt = T.n / 3, seen = new PairMap(nt * 2), out = [];
    for (let t = 0; t < nt; t++) { if (tr[t * 3] < 0) continue; for (let k = 0; k < 3; k++) { const a = tr[t * 3 + k], b = tr[t * 3 + (k + 1) % 3]; if (seen.getOrSet(a, b, 1) === 1 && seen.size > out.length / 2) out.push(a, b); } }
    return out;
  };

  // ---------------------------------------------------------------- relax along the surface, then back onto it
  const relax = () => {
    const p = P(), next = new Float64Array(nv * 3), move = new Uint8Array(nv), tr = Tr();
    const fn = new Float64Array(nv * 3), sum = new Float64Array(nv * 3), cnt = new Float64Array(nv);
    for (let t = 0; t < T.n / 3; t++) {
      if (tr[t * 3] < 0) continue;
      const a = tr[t * 3], b = tr[t * 3 + 1], c = tr[t * 3 + 2], n = normalOf(a, b, c), ar = Math.hypot(...n) / 2;
      for (const v of [a, b, c]) { fn[v * 3] += n[0]; fn[v * 3 + 1] += n[1]; fn[v * 3 + 2] += n[2]; }
      // ring middles weighted by the faces' areas (each face's middle, as Botsch and Kobbelt's area-weighted centroid)
      const cx = (p[a * 3] + p[b * 3] + p[c * 3]) / 3, cy = (p[a * 3 + 1] + p[b * 3 + 1] + p[c * 3 + 1]) / 3, cz = (p[a * 3 + 2] + p[b * 3 + 2] + p[c * 3 + 2]) / 3;
      for (const v of [a, b, c]) { sum[v * 3] += cx * ar; sum[v * 3 + 1] += cy * ar; sum[v * 3 + 2] += cz * ar; cnt[v] += ar; }
    }
    // feature points: the middle of their two feature neighbours
    const fsum = new Float64Array(nv * 3), fcnt = new Uint8Array(nv);
    for (const key of feat) { const a = Math.floor(key / KEY), b = key % KEY; for (const [x, y] of [[a, b], [b, a]]) if (flag.a[x] === 1) { fsum[x * 3] += p[y * 3]; fsum[x * 3 + 1] += p[y * 3 + 1]; fsum[x * 3 + 2] += p[y * 3 + 2]; fcnt[x]++; } }
    for (let v = 0; v < nv; v++) {
      const f = flag.a[v];
      if (f === 9 || f === 2 || !cnt[v]) continue;
      let qx, qy, qz;
      if (f === 1) { if (fcnt[v] !== 2) continue; qx = fsum[v * 3] / 2; qy = fsum[v * 3 + 1] / 2; qz = fsum[v * 3 + 2] / 2; }
      else {
        qx = sum[v * 3] / cnt[v]; qy = sum[v * 3 + 1] / cnt[v]; qz = sum[v * 3 + 2] / cnt[v];
        const nl = Math.hypot(fn[v * 3], fn[v * 3 + 1], fn[v * 3 + 2]) || 1, nx = fn[v * 3] / nl, ny = fn[v * 3 + 1] / nl, nz = fn[v * 3 + 2] / nl;
        const dx = qx - p[v * 3], dy = qy - p[v * 3 + 1], dz = qz - p[v * 3 + 2], dn = dx * nx + dy * ny + dz * nz;
        qx -= dn * nx; qy -= dn * ny; qz -= dn * nz;
      }
      next[v * 3] = qx; next[v * 3 + 1] = qy; next[v * 3 + 2] = qz; move[v] = 1;
    }
    // one point at a time, each only where no face round it turns over, folds flat or tips over by more than 60 degrees
    // with its neighbours where they are now (moving all at once, or past the edge of a ring that is not convex, turned
    // faces over on flat faces: a fold in the plane); if the whole way is refused, half of it
    for (let v = 0; v < nv; v++) if (move[v]) {
      const q = flag.a[v] === 1 && onFeature ? onFeature(next[v * 3], next[v * 3 + 1], next[v * 3 + 2], tmp) : onSurface(next[v * 3], next[v * 3 + 1], next[v * 3 + 2], tmp);
      if (q.tri < 0) continue;
      const to = [tmp[0], tmp[1], tmp[2]];
      if (keepsFaces(v, to)) { p[v * 3] = to[0]; p[v * 3 + 1] = to[1]; p[v * 3 + 2] = to[2]; continue; }
      const half = [(p[v * 3] + to[0]) / 2, (p[v * 3 + 1] + to[1]) / 2, (p[v * 3 + 2] + to[2]) / 2];
      const back = flag.a[v] === 1 && onFeature ? onFeature(half[0], half[1], half[2], tmp) : onSurface(half[0], half[1], half[2], tmp);
      if (back.tri >= 0 && keepsFaces(v, [tmp[0], tmp[1], tmp[2]])) { p[v * 3] = tmp[0]; p[v * 3 + 1] = tmp[1]; p[v * 3 + 2] = tmp[2]; }
    }
  };
  // would moving v to `to` leave every face round it the right way up, not squeezed flat and not tipped by 60 degrees or more?
  // (a face squeezed flat already has no way up of its own: it must come out facing the way the faces round v face)
  const keepsFaces = (v, to) => {
    const ref = [0, 0, 0], tr = Tr(); let big = 0;
    for (const t of vt[v]) { if (!alive(t)) continue; const n = normalOf(tr[t * 3], tr[t * 3 + 1], tr[t * 3 + 2]); ref[0] += n[0]; ref[1] += n[1]; ref[2] += n[2]; big = Math.max(big, Math.hypot(...n)); }
    for (const t of vt[v]) {
      if (!alive(t)) continue;
      const c = [tr[t * 3], tr[t * 3 + 1], tr[t * 3 + 2]], before = normalOf(c[0], c[1], c[2]);
      const after = normalOf(c[0] === v ? -1 : c[0], c[1] === v ? -1 : c[1], c[2] === v ? -1 : c[2], [-1, to]);
      const lb = Math.hypot(...before), la = Math.hypot(...after);
      if (lb < 1e-9 * big) { if (la > 1e-9 * big && after[0] * ref[0] + after[1] * ref[1] + after[2] * ref[2] <= 0) return false; continue; }
      if (la < 1e-6 * lb || (after[0] * before[0] + after[1] * before[1] + after[2] * before[2]) / (la * lb) < 0.5) return false;
    }
    return true;
  };

  const stats = { splits: 0, collapses: 0, flips: 0 };
  for (let it = 0; it < o.iterations; it++) {
    work?.add(T.n / 3);
    for (let pass = 0; pass < 8; pass++) {
      const E = edges(); let n = 0;
      for (let i = 0; i < E.length; i += 2) if (dist(E[i], E[i + 1]) > hi && split(E[i], E[i + 1])) n++;
      stats.splits += n; if (!n) break;
    }
    { const E = edges(); for (let i = 0; i < E.length; i += 2) { const a = E[i], b = E[i + 1]; if (flag.a[a] === 9 || flag.a[b] === 9) continue; if (dist(a, b) < lo && collapse(a, b)) stats.collapses++; } }
    { const E = edges(); for (let i = 0; i < E.length; i += 2) if (flip(E[i], E[i + 1])) stats.flips++; }
    relax();
  }
  // compact
  const tr = Tr(), map = new Int32Array(nv).fill(-1), outP = [], outT = [], outF = [];
  for (let t = 0; t < T.n / 3; t++) {
    if (tr[t * 3] < 0) continue;
    for (let k = 0; k < 3; k++) { const v = tr[t * 3 + k]; if (map[v] < 0) { map[v] = outP.length / 3; outP.push(V.a[v * 3], V.a[v * 3 + 1], V.a[v * 3 + 2]); outF.push(flag.a[v]); } outT.push(map[v]); }
  }
  const features = []; for (const key of feat) { const a = map[Math.floor(key / KEY)], b = map[key % KEY]; if (a >= 0 && b >= 0) features.push(a, b); }
  return { P: Float64Array.from(outP), T: Int32Array.from(outT), flags: Uint8Array.from(outF), features: Int32Array.from(features), stats };
}

// ------------------------------------------------------------------ marching tetrahedra
const CORNER = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
const TETS = [[0, 5, 1, 6], [0, 1, 2, 6], [0, 2, 3, 6], [0, 3, 7, 6], [0, 7, 4, 6], [0, 4, 5, 6]];

export function marchingTets(field, layer, iso = 0, limits = null) {
  const [NX, NY, NZ] = field.dims, d = field.layer(layer), dx = field.dx, o = field.origin;
  const map = new PairMap(1 << 16), P = [], T = [];
  const maxP = limits ? Math.min(limits.points ?? GEO_LIMITS.points, GEO_LIMITS.builder) : Infinity, maxT = limits ? limits.prims ?? GEO_LIMITS.prims : Infinity;
  const id = (i, j, k) => i + NX * (j + NY * k);
  const vert = (ga, gb) => {
    const key = map.get(ga, gb); if (key >= 0) return key;
    const fa = d[ga], fb = d[gb], t = Math.min(1, Math.max(0, (iso - fa) / (fb - fa)));
    const ia = ga % NX, ja = Math.floor(ga / NX) % NY, ka = Math.floor(ga / (NX * NY)), ib = gb % NX, jb = Math.floor(gb / NX) % NY, kb = Math.floor(gb / (NX * NY));
    const x = o[0] + (ia + 0.5 + (ib - ia) * t) * dx, y = o[1] + (ja + 0.5 + (jb - ja) * t) * dx, z = o[2] + (ka + 0.5 + (kb - ka) * t) * dx;
    const v = P.length / 3;
    if (v >= maxP) overLimit(`Marching tetrahedra would make more than the ${maxP} points a node may have (GEO_LIMITS.points, and GEO_LIMITS.builder: they are built in plain arrays)`, 'A larger voxel size, or a closed input (a noisy volume has surface everywhere).');
    P.push(x, y, z); map.set(ga, gb, v);
    return v;
  };
  const g = new Int32Array(8), f = new Float64Array(8);
  const emit = (a, b, c, inC, outC) => {
    // face out of the inside: toward the outside corners
    const pa = [P[a * 3], P[a * 3 + 1], P[a * 3 + 2]], ux = P[b * 3] - pa[0], uy = P[b * 3 + 1] - pa[1], uz = P[b * 3 + 2] - pa[2], wx = P[c * 3] - pa[0], wy = P[c * 3 + 1] - pa[1], wz = P[c * 3 + 2] - pa[2];
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const dir = [0, 0, 0];
    for (const q of outC) for (let k = 0; k < 3; k++) dir[k] += CORNER[q][k] / outC.length;
    for (const q of inC) for (let k = 0; k < 3; k++) dir[k] -= CORNER[q][k] / inC.length;
    if (T.length / 3 >= maxT) overLimit(`Marching tetrahedra would make more than the ${maxT} triangles a node may have (GEO_LIMITS.prims)`, 'A larger voxel size, or a closed input (a noisy volume has surface everywhere).');
    if (nx * dir[0] + ny * dir[1] + nz * dir[2] >= 0) T.push(a, b, c); else T.push(a, c, b);
  };
  for (let k = 0; k < NZ - 1; k++) for (let j = 0; j < NY - 1; j++) for (let i = 0; i < NX - 1; i++) {
    let lo = Infinity, hi = -Infinity;
    for (let q = 0; q < 8; q++) { g[q] = id(i + CORNER[q][0], j + CORNER[q][1], k + CORNER[q][2]); f[q] = d[g[q]]; if (f[q] < lo) lo = f[q]; if (f[q] > hi) hi = f[q]; }
    if (lo >= iso || hi < iso) continue;
    for (const tet of TETS) {
      const inC = tet.filter(q => f[q] < iso), outC = tet.filter(q => f[q] >= iso);
      if (inC.length === 0 || inC.length === 4) continue;
      if (inC.length === 1 || inC.length === 3) {
        const lone = inC.length === 1 ? inC[0] : outC[0], others = tet.filter(q => q !== lone);
        emit(vert(g[lone], g[others[0]]), vert(g[lone], g[others[1]]), vert(g[lone], g[others[2]]), inC, outC);
      } else {
        const [a, b] = inC, [c, e] = outC;
        const ac = vert(g[a], g[c]), ae = vert(g[a], g[e]), be = vert(g[b], g[e]), bc = vert(g[b], g[c]);
        emit(ac, ae, be, inC, outC); emit(ac, be, bc, inC, outC);
      }
    }
  }
  return { P: Float64Array.from(P), T: Int32Array.from(T) };
}
