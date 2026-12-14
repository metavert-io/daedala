// Convex hulls (three.js's quickhull): the faces of the hull of a set of points, and the hull as planes for exact
// point queries. Rapier's own point projection and its ball-against-polyhedron contacts go wrong for some small flat hulls
// (a disc a few millimetres thick: a point above its middle projects inside it), so contacts and audits that need a hull's
// surface measure it here, from its planes: inside, the distance to the nearest face's plane is the distance to the surface;
// outside, the farthest plane is a close bound (exact over a face, short of the truth past an edge or corner).
import { ConvexHull } from 'three/addons/math/ConvexHull.js';
import { Vector3 } from 'three';

// the faces of the convex hull of points, each a triangle wound outward, or null when they are flat: three.js's quickhull,
// which keeps points within a tolerance of a face on it (a fine mesh's nearly coplanar points made an incremental hull of
// our own grow tens of thousands of sliver faces)
export function convexHullFaces(points) {
  const P = []; { const seen = new Set(); for (const v of points) { const k = v.map(x => Math.round(x * 1e7)).join(','); if (!seen.has(k)) { seen.add(k); P.push(v); } } }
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
export function hullPlanes(points) {
  const faces = convexHullFaces(points); if (!faces) return null;
  const out = [];
  for (const [a, b, c] of faces) {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]], n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...n);
    if (l < 1e-14) continue;
    const nn = n.map(x => x / l), d = nn[0] * a[0] + nn[1] * a[1] + nn[2] * a[2];
    if (!out.some(q => q.n[0] * nn[0] + q.n[1] * nn[1] + q.n[2] * nn[2] > 1 - 1e-9 && Math.abs(q.d - d) < 1e-9)) out.push({ n: nn, d });
  }
  return out;
}
// the signed distance from p to a hull (its planes), and the outward normal there: { d (negative inside), n }
export function hullDistance(planes, p) {
  let best = -Infinity, n = null;
  for (const q of planes) { const s = q.n[0] * p[0] + q.n[1] * p[1] + q.n[2] * p[2] - q.d; if (s > best) { best = s; n = q.n; } }
  return { d: best, n };
}
