// Convex hulls (three.js's quickhull): the faces of the hull of a set of points, and the hull as planes for exact
// point queries. Rapier's own point projection and its ball-against-polyhedron contacts go wrong for some small flat hulls
// (a disc a few millimetres thick: a point above its middle projects inside it), so contacts and audits that need a hull's
// surface measure it here, from its planes: inside, the distance to the nearest face's plane is the distance to the surface;
// outside, the farthest plane is a close bound (exact over a face, short of the truth past an edge or corner).
import { ConvexHull } from 'three/addons/math/ConvexHull.js';
import { Vector3 } from 'three';
import { overLimit } from '../geo/limits.js';

// The most points one hull is made from (after repeats are dropped): quickhull takes about 0.7 s for 65,536 points on a
// sphere, every one of them a corner. Past it, over_limit: a hull is a convex piece, not a mesh.
export const HULL_LIMITS = Object.freeze({ points: 1 << 16 });

// the faces of the convex hull of points, each a triangle wound outward, or null when they are flat: three.js's quickhull,
// which keeps points within a tolerance of a face on it (a fine mesh's nearly coplanar points made an incremental hull of
// our own grow tens of thousands of sliver faces). work: a counter ({ add(n) }) its points are counted on first, when given
// (a caller's budget for every hull it makes)
export function convexHullFaces(points, work = null) {
  work?.add(points.length);
  const P = []; { const seen = new Set(); for (const v of points) { const k = v.map(x => Math.round(x * 1e7)).join(','); if (!seen.has(k)) { seen.add(k); P.push(v); if (P.length > HULL_LIMITS.points) overLimit(`a convex hull of more than ${HULL_LIMITS.points} points (HULL_LIMITS.points)`, 'A hull is one convex piece: give it its corners, or a mesh collider (collide: \'decompose\' or \'trimesh\').'); } } }
  if (P.length < 4) return null;
  let hull;
  try { hull = new ConvexHull().setFromPoints(P.map(v => new Vector3(v[0], v[1], v[2]))); } catch { return null; }
  const out = [];
  for (const f of hull.faces) {
    const vs = []; let e = f.edge; do { vs.push(e.head().point); e = e.next; } while (e !== f.edge && vs.length < 64);
    for (let k = 1; k + 1 < vs.length; k++) out.push([vs[0], vs[k], vs[k + 1]].map(p => [p.x, p.y, p.z]));
  }
  return out.length >= 4 ? out : null;
}


// a hull as outward planes [{ n: [x, y, z], d }] (n . p <= d inside), coplanar faces merged; null when flat
// (a face's plane is merged into one already kept when their normals are within 1e-9 (cosine) and their offsets within 1e-9
// m. Such a plane's normal differs in each component by under 4.5e-5 and its offset by under 1e-9, so on a 1e-4 grid over
// (normal, offset) it lies in the same cell, or in the next one on the side the value is nearer: only those (at most 16)
// cells are searched, not every plane kept, and the planes kept are the same)
export function hullPlanes(points, work = null) {
  const faces = convexHullFaces(points, work); if (!faces) return null;
  const out = [], cells = new Map(), G = 1e4, cell = v => Math.floor(v * G), side = v => (v * G - Math.floor(v * G) < 0.5 ? -1 : 1);
  for (const [a, b, c] of faces) {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]], n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...n);
    if (l < 1e-14) continue;
    const nn = n.map(x => x / l), d = nn[0] * a[0] + nn[1] * a[1] + nn[2] * a[2], w = [nn[0], nn[1], nn[2], d], g = w.map(cell), o = w.map(side);
    let same = false;
    near: for (const i of [0, o[0]]) for (const j of [0, o[1]]) for (const k of [0, o[2]]) for (const m of [0, o[3]]) {
      const list = cells.get(`${g[0] + i},${g[1] + j},${g[2] + k},${g[3] + m}`);
      if (list && list.some(q => q.n[0] * nn[0] + q.n[1] * nn[1] + q.n[2] * nn[2] > 1 - 1e-9 && Math.abs(q.d - d) < 1e-9)) { same = true; break near; }
    }
    if (same) continue;
    const q = { n: nn, d }, key = g.join(',');
    out.push(q);
    const list = cells.get(key); if (list) list.push(q); else cells.set(key, [q]);
  }
  return out;
}
// the signed distance from p to a hull (its planes), and the outward normal there: { d (negative inside), n }
export function hullDistance(planes, p) {
  let best = -Infinity, n = null;
  for (const q of planes) { const s = q.n[0] * p[0] + q.n[1] * p[1] + q.n[2] * p[2] - q.d; if (s > best) { best = s; n = q.n; } }
  return { d: best, n };
}
