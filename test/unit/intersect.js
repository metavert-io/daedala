// Self-intersections of a polygon mesh, for the tests: every pair of its triangles (polygons cut as the ops cut them) that
// cross, found through a uniform grid of their boxes. Every triangle is tested shrunk a little toward its middle, so
// neighbours that only meet along an edge or at a corner do not count, but one folded back over its neighbour (a flat
// region turned over) or passing through it does. Coplanar pairs are tested in their plane by the area they share.
//
// selfIntersections(g, { shrink = 1e-4, limit = Infinity }) -> { pairs (count), folded (of them, pairs lying in one plane:
//   and facing the same way: a flat face folded over itself), tris (triangles tested), examples, folds: [[a, b, where]] }
import { meshEdges, polyTriangles } from '../../src/geo/edges.js';

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

export function selfIntersections(g, { shrink = 1e-4, limit = Infinity } = {}) {
  // (polygons cut as the ops cut them: fans when convex, ear clipping when not; slivers of no real area, a fan across a
  // straight run of corners, left out: they cover nothing)
  const P = g.P, tri = [], pts = [], E = meshEdges(g), T = polyTriangles(g, E).tri;
  const at = i => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
  let reach = 0; for (let i = 0; i < P.length; i++) reach = Math.max(reach, Math.abs(P[i]));
  const noise = 5e-7 * reach;   // (a few float32 steps at the mesh's largest coordinate)
  for (let k = 0; k < T.length; k += 3) {
    const t = [g.vertPoint[T[k]], g.vertPoint[T[k + 1]], g.vertPoint[T[k + 2]]], q = t.map(at);
    const u = sub(q[1], q[0]), v = sub(q[2], q[0]), w = sub(q[2], q[1]), l = Math.sqrt(Math.max(dot(u, u), dot(v, v), dot(w, w)));
    const height = Math.hypot(...cross(u, v)) / (l || 1);
    if (height <= Math.max(1e-5 * l, noise)) continue;   // (flat to float32 noise: a fan across a straight run of corners)
    tri.push(t); pts.push(q);
  }
  // the grid: cells about the mean triangle size
  let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], mean = 0;
  const boxes = pts.map(T => {
    const b0 = [0, 1, 2].map(k => Math.min(T[0][k], T[1][k], T[2][k])), b1 = [0, 1, 2].map(k => Math.max(T[0][k], T[1][k], T[2][k]));
    for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], b0[k]); hi[k] = Math.max(hi[k], b1[k]); }
    mean += Math.max(b1[0] - b0[0], b1[1] - b0[1], b1[2] - b0[2]);
    return [b0, b1];
  });
  mean /= Math.max(1, tri.length);
  // (coplanar: every corner of each within a millionth of the mesh's size of the other's plane; points are float32)
  const size = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]), eps = size * 1e-12, flat = size * 1e-6;
  const cell = Math.max(mean * 2, size / 256, 1e-12), cells = new Map();
  const ci = (x, k) => Math.floor((x - lo[k]) / cell), key = (x, y, z) => (x * 4096 + y) * 4096 + z;
  const span = boxes.map(([b0, b1]) => [[ci(b0[0], 0), ci(b0[1], 1), ci(b0[2], 2)], [ci(b1[0], 0), ci(b1[1], 1), ci(b1[2], 2)]]);
  span.forEach(([c0, c1], i) => {
    for (let x = c0[0]; x <= c1[0]; x++) for (let y = c0[1]; y <= c1[1]; y++) for (let z = c0[2]; z <= c1[2]; z++) {
      const k = key(x, y, z); let l = cells.get(k); if (!l) cells.set(k, (l = [])); l.push(i);
    }
  });
  const shrunk = (T, f) => { const c = [0, 1, 2].map(k => (T[0][k] + T[1][k] + T[2][k]) / 3); return T.map(p => p.map((x, k) => x + (c[k] - x) * f)); };
  const stamp = new Int32Array(tri.length).fill(-1), examples = [], folds = [];
  let pairs = 0, folded = 0;
  for (let i = 0; i < tri.length; i++) {
    const [c0, c1] = span[i];
    for (let x = c0[0]; x <= c1[0]; x++) for (let y = c0[1]; y <= c1[1]; y++) for (let z = c0[2]; z <= c1[2]; z++) {
      for (const j of cells.get(key(x, y, z)) ?? []) {
        if (j <= i || stamp[j] === i) continue; stamp[j] = i;
        const [a0, a1] = boxes[i], [b0, b1] = boxes[j];
        if (a0[0] > b1[0] + eps || b0[0] > a1[0] + eps || a0[1] > b1[1] + eps || b0[1] > a1[1] + eps || a0[2] > b1[2] + eps || b0[2] > a1[2] + eps) continue;
        // (both shrunk a hair toward their middles: triangles that only touch, along an edge they share or one that runs
        // past a neighbour's corner on a straight run, do not count; ones that pass through each other do)
        const A = shrunk(pts[i], shrink), B = shrunk(pts[j], shrink);
        if (triTri(A, B, eps, flat)) {
          pairs++; if (triTri.flat) { folded++; if (folds.length < 8) folds.push([i, j, A[0].map(v => +v.toPrecision(5))]); }
          if (examples.length < 8) examples.push([i, j, A[0].map(v => +v.toPrecision(5))]); if (pairs >= limit) return { pairs, folded, tris: tri.length, examples, folds };
        }
      }
    }
  }
  return { pairs, folded, tris: tri.length, examples, folds };
}

// do two triangles cross (Moller's interval test; coplanar ones by their edges and corners in the plane)
export function triTri(A, B, eps = 1e-12, flat = 0) {
  const nB = cross(sub(B[1], B[0]), sub(B[2], B[0])), lB = Math.hypot(...nB);
  const nA = cross(sub(A[1], A[0]), sub(A[2], A[0])), lA = Math.hypot(...nA);
  if (lA < 1e-30 || lB < 1e-30) return false;
  const dA = A.map(p => dot(nB, sub(p, B[0])) / lB), dB = B.map(p => dot(nA, sub(p, A[0])) / lA);
  triTri.flat = false;
  // (in one plane: a fold when they face the same way; two solids pressed face to face are not one)
  if (Math.max(...dA.map(Math.abs)) <= flat && Math.max(...dB.map(Math.abs)) <= flat) { const hit = coplanar(A, B, nA); triTri.flat = hit && dot(nA, nB) > 0; return hit; }
  const z = d => (Math.abs(d) < eps ? 0 : d);
  const sA = dA.map(z), sB = dB.map(z);
  if ((sA[0] > 0 && sA[1] > 0 && sA[2] > 0) || (sA[0] < 0 && sA[1] < 0 && sA[2] < 0)) return false;
  if ((sB[0] > 0 && sB[1] > 0 && sB[2] > 0) || (sB[0] < 0 && sB[1] < 0 && sB[2] < 0)) return false;
  if (sA.every(d => d === 0)) { const hit = coplanar(A, B, nA); triTri.flat = hit && dot(nA, nB) > 0; return hit; }
  // the line where the planes meet, and each triangle's interval along it
  const D = cross(nA, nB);
  const interval = (T, s) => {
    const proj = T.map(p => dot(D, p)), out = [];
    for (let k = 0; k < 3; k++) {
      const m = (k + 1) % 3;
      if (s[k] === 0) out.push(proj[k]);
      if ((s[k] > 0 && s[m] < 0) || (s[k] < 0 && s[m] > 0)) out.push(proj[k] + (proj[m] - proj[k]) * s[k] / (s[k] - s[m]));
    }
    return out.length ? [Math.min(...out), Math.max(...out)] : null;
  };
  const iA = interval(A, sA), iB = interval(B, sB);
  if (!iA || !iB) return false;
  const tol = eps * Math.hypot(...D);
  return iA[0] < iB[1] - tol && iB[0] < iA[1] - tol;
}

function coplanar(A, B, n) {
  // in the plane (the normal's largest axis dropped): the area the two share, by clipping one by the other (both convex).
  // Neighbours that only touch share none; one folded over another shares a real part of the smaller one.
  const ax = Math.abs(n[0]) > Math.abs(n[1]) ? (Math.abs(n[0]) > Math.abs(n[2]) ? 0 : 2) : (Math.abs(n[1]) > Math.abs(n[2]) ? 1 : 2);
  const u = (ax + 1) % 3, v = (ax + 2) % 3, to2 = T => T.map(p => [p[u], p[v]]);
  const area = Q => { let s = 0; for (let i = 0; i < Q.length; i++) { const [x1, y1] = Q[i], [x2, y2] = Q[(i + 1) % Q.length]; s += x1 * y2 - x2 * y1; } return s / 2; };
  let a = to2(A), b = to2(B);
  if (area(a) < 0) a = a.reverse();
  if (area(b) < 0) b = b.reverse();
  let poly = a;
  for (let i = 0; i < 3 && poly.length; i++) {
    const p = b[i], q = b[(i + 1) % 3], side = r => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]), out = [];
    for (let k = 0; k < poly.length; k++) {
      const c = poly[k], d = poly[(k + 1) % poly.length], sc = side(c), sd = side(d);
      if (sc >= 0) out.push(c);
      if ((sc >= 0) !== (sd >= 0)) { const t = sc / (sc - sd); out.push([c[0] + (d[0] - c[0]) * t, c[1] + (d[1] - c[1]) * t]); }
    }
    poly = out;
  }
  const shared = poly.length >= 3 ? area(poly) : 0, smaller = Math.min(area(a), area(b));
  return shared > 1e-2 * smaller && shared > 0;
}
