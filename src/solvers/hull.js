// Convex hulls in plain JavaScript (no three.js): the faces of the hull of a set of points, and the hull as planes for exact
// point queries. Rapier's own point projection and its ball-against-polyhedron contacts go wrong for some small flat hulls
// (a disc a few millimetres thick: a point above its middle projects inside it), so contacts and audits that need a hull's
// surface measure it here, from its planes: inside, the distance to the nearest face's plane is the distance to the surface;
// outside, the farthest plane is a close bound (exact over a face, short of the truth past an edge or corner).
// the faces of the convex hull of points (incremental, O(n^2): for the few hundred points of a piece), or null when flat
export function convexHullFaces(points) {
  const P = []; { const seen = new Set(); for (const v of points) { const k = v.map(x => Math.round(x * 1e7)).join(','); if (!seen.has(k)) { seen.add(k); P.push(v); } } }
  if (P.length < 4) return null;
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], cr = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], dt = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const scale = Math.max(...P.map(v => Math.hypot(...sub(v, P[0])))) || 1, eps = 1e-10 * scale ** 3;
  // a first tetrahedron
  let i1 = -1, i2 = -1, i3 = -1;
  for (let i = 1; i < P.length && i1 < 0; i++) if (Math.hypot(...sub(P[i], P[0])) > 1e-9 * scale) i1 = i;
  if (i1 < 0) return null;
  for (let i = 1; i < P.length && i2 < 0; i++) if (Math.hypot(...cr(sub(P[i1], P[0]), sub(P[i], P[0]))) > 1e-9 * scale * scale) i2 = i;
  if (i2 < 0) return null;
  const n0 = cr(sub(P[i1], P[0]), sub(P[i2], P[0]));
  for (let i = 1; i < P.length && i3 < 0; i++) if (Math.abs(dt(n0, sub(P[i], P[0]))) > eps) i3 = i;
  if (i3 < 0) return null;
  const orient = (a, b, c) => { const n = cr(sub(P[b], P[a]), sub(P[c], P[a])); return { v: [a, b, c], n, d: dt(n, P[a]) }; };
  const inner = [0, 1, 2].map(k => (P[0][k] + P[i1][k] + P[i2][k] + P[i3][k]) / 4);
  let faces = [[0, i1, i2], [0, i2, i3], [0, i3, i1], [i1, i3, i2]].map(([a, b, c]) => { const f = orient(a, b, c); return dt(f.n, inner) - f.d > 0 ? orient(a, c, b) : f; });
  for (let i = 0; i < P.length; i++) {
    if (i === 0 || i === i1 || i === i2 || i === i3) continue;
    const vis = faces.filter(f => dt(f.n, P[i]) - f.d > eps);
    if (!vis.length) continue;
    const edges = new Map();
    for (const f of vis) for (let k = 0; k < 3; k++) { const a = f.v[k], b = f.v[(k + 1) % 3], key = `${b},${a}`; if (edges.has(key)) edges.delete(key); else edges.set(`${a},${b}`, [a, b]); }
    faces = faces.filter(f => !vis.includes(f));
    for (const [a, b] of edges.values()) faces.push(orient(a, b, i));
  }
  return faces.map(f => f.v.map(k => P[k]));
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
