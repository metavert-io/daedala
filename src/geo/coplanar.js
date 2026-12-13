// Flat faces back from triangles: neighbouring polygons that lie in one plane and agree about every attribute are merged
// into convex polygons. Booleans (Manifold) return every flat face as a fan of triangles, often long slivers; the ops that
// follow (bevel, uv, remesh, render, export) do better with the faces whole.
//
// mergeCoplanar(g, { distance, angle }) -> { g, detail: { before, after, merged, regions, largest } }
//   distance  how far (m) a polygon's corners may stand off the plane of the polygon it joins (default: 1e-6 of the mesh's
//             bounding-box diagonal: what float rounding of exact intersections leaves)
//   angle     how far (degrees) the two normals may differ (default 0.01; slivers' normals are the least precise part)
//
// Two polygons sharing a side are merged when the side has exactly those two polygons on it (running opposite ways), their
// prim attributes are equal, their vertex attributes agree at both ends of the side, both lie in one plane, and the merged
// polygon is convex (a straight angle, a point in the middle of a straight side, is allowed: a neighbour's corner may sit
// there, and the mesh must stay closed). Sides are taken longest first, and each kept only if the result stays convex: the
// Hertel-Mehlhorn rule, at most four times the fewest convex pieces a face can be cut into, usually one or two. Points are
// never moved, added or removed: the mesh is exactly the same surface, closed where it was. Each polygon starts at the
// corner that makes its fan of triangles fattest (no zero-area triangle where a side has a point in its middle), since
// render, export, sdf and occlusion cut polygons into fans from the first corner.
import { Geometry } from './geometry.js';
import { meshEdges } from './edges.js';

export function mergeCoplanar(g, { distance = -1, angle = 0.01 } = {}) {
  const np = g.primCount, P = g.P, vp = g.vertPoint, st = g.primStart;
  const E = meshEdges(g);
  // tolerance from the size of the thing
  let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < g.pointCount; i++) for (let c = 0; c < 3; c++) { const v = P[i * 3 + c]; if (v < lo[c]) lo[c] = v; if (v > hi[c]) hi[c] = v; }
  const diag = g.pointCount ? Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) : 1;
  const tolD = distance >= 0 ? distance : 1e-6 * diag, cosA = Math.cos(angle * Math.PI / 180);
  // the attributes that must agree
  const primAttrs = [...g.prims.map.values()], vertAttrs = [...g.verts.map.values()];
  const samePrim = (a, b) => {
    for (const at of primAttrs) { const s = at.size, d = at.data; for (let c = 0; c < s; c++) if (d[a * s + c] !== d[b * s + c]) return false; }
    return true;
  };
  const sameCorner = (v, w) => {
    for (const at of vertAttrs) { const s = at.size, d = at.data; for (let c = 0; c < s; c++) if (at.type === 'str' ? d[v * s + c] !== d[w * s + c] : Math.abs(d[v * s + c] - d[w * s + c]) > 1e-6) return false; }
    return true;
  };

  // polygons as lists of corners (vertex numbers: their attributes ride along), each with the plane of its largest piece
  const poly = new Array(np), parent = new Int32Array(np), plane = new Float64Array(np * 4), planeArea = new Float64Array(np);
  for (let p = 0; p < np; p++) {
    parent[p] = p;
    if (!g.primClosed[p]) { poly[p] = null; continue; }
    const c = []; for (let v = st[p]; v < st[p + 1]; v++) c.push(v);
    poly[p] = c;
    const n = E.normal, ce = E.centre;
    plane[p * 4] = n[p * 3]; plane[p * 4 + 1] = n[p * 3 + 1]; plane[p * 4 + 2] = n[p * 3 + 2];
    plane[p * 4 + 3] = n[p * 3] * ce[p * 3] + n[p * 3 + 1] * ce[p * 3 + 1] + n[p * 3 + 2] * ce[p * 3 + 2];
    planeArea[p] = E.area[p];
  }
  const find = p => { while (parent[p] !== p) { parent[p] = parent[parent[p]]; p = parent[p]; } return p; };

  // the sides that may go: two polygons on them, opposite ways, same attributes, one plane
  const cand = [];
  for (let k = 0; k < E.count; k++) {
    if (E.heStart[k + 1] - E.heStart[k] !== 2) continue;
    const h0 = E.he[E.heStart[k]], h1 = E.he[E.heStart[k] + 1], A = E.primOf[h0], B = E.primOf[h1];
    if (A === B || !g.primClosed[A] || !g.primClosed[B]) continue;
    if (vp[h0] !== vp[E.next[h1]] || vp[h1] !== vp[E.next[h0]]) continue;   // not running opposite ways
    const n = E.normal;
    if (n[A * 3] * n[B * 3] + n[A * 3 + 1] * n[B * 3 + 1] + n[A * 3 + 2] * n[B * 3 + 2] < cosA) continue;
    if (!samePrim(A, B)) continue;
    if (vertAttrs.length && !(sameCorner(h0, E.next[h1]) && sameCorner(E.next[h0], h1))) continue;
    const a = E.a[k] * 3, b = E.b[k] * 3;
    cand.push([Math.hypot(P[a] - P[b], P[a + 1] - P[b + 1], P[a + 2] - P[b + 2]), h0, h1]);
  }
  cand.sort((x, y) => y[0] - x[0]);

  const at = v => vp[v] * 3;
  const offPlane = (q, list) => {   // the farthest any corner stands off q's plane
    let m = 0; for (const v of list) { const i = at(v); m = Math.max(m, Math.abs(plane[q * 4] * P[i] + plane[q * 4 + 1] * P[i + 1] + plane[q * 4 + 2] * P[i + 2] - plane[q * 4 + 3])); }
    return m;
  };
  // a left turn (or straight on) at b, going a -> b -> c, seen from the side the normal points to
  const turnOk = (a, b, c, q) => {
    const ia = at(a), ib = at(b), ic = at(c);
    const ux = P[ib] - P[ia], uy = P[ib + 1] - P[ia + 1], uz = P[ib + 2] - P[ia + 2], wx = P[ic] - P[ib], wy = P[ic + 1] - P[ib + 1], wz = P[ic + 2] - P[ib + 2];
    const cx = uy * wz - uz * wy, cy = uz * wx - ux * wz, cz = ux * wy - uy * wx;
    const s = cx * plane[q * 4] + cy * plane[q * 4 + 1] + cz * plane[q * 4 + 2], lu = Math.hypot(ux, uy, uz), lw = Math.hypot(wx, wy, wz);
    if (s >= -1e-9 * lu * lw) {
      // straight on must keep going forward (not fold back on itself)
      if (Math.abs(s) <= 1e-9 * lu * lw) return ux * wx + uy * wy + uz * wz > 0;
      return true;
    }
    return false;
  };
  let merged = 0;
  for (const [, h0, h1] of cand) {
    const A = find(E.primOf[h0]), B = find(E.primOf[h1]);
    if (A === B) continue;                                    // both sides of one polygon: merging would make a hole
    const a = poly[A], b = poly[B], u = vp[h0], w = vp[E.next[h0]];
    // a runs u -> w at index i, b runs w -> u at index j
    let i = -1, j = -1;
    for (let k = 0; k < a.length; k++) if (vp[a[k]] === u && vp[a[(k + 1) % a.length]] === w) { i = k; break; }
    for (let k = 0; k < b.length; k++) if (vp[b[k]] === w && vp[b[(k + 1) % b.length]] === u) { j = k; break; }
    if (i < 0 || j < 0) continue;
    // a from w round to u, then b's corners strictly between u and w
    const out = [];
    for (let k = 0; k < a.length; k++) out.push(a[(i + 1 + k) % a.length]);
    for (let k = 2; k < b.length; k++) out.push(b[(j + k) % b.length]);
    const q = planeArea[A] >= planeArea[B] ? A : B;
    if (offPlane(q, q === A ? b : a) > tolD) continue;
    // convex where they join (at u: from a's corner before it into b; at w: from b's last into a), every point once
    const m = out.length, iu = a.length - 1;
    if (!turnOk(out[iu - 1], out[iu], out[(iu + 1) % m], q) || !turnOk(out[m - 1], out[0], out[1], q)) continue;
    const pts = new Set(); let dup = false; for (const v of out) { if (pts.has(vp[v])) { dup = true; break; } pts.add(vp[v]); }
    if (dup) continue;
    poly[A] = out; poly[B] = null; parent[B] = A; merged++;
    if (planeArea[B] > planeArea[A]) { for (let c = 0; c < 4; c++) plane[A * 4 + c] = plane[B * 4 + c]; }
    planeArea[A] += planeArea[B];
  }

  // start each polygon where its fan is fattest; then the new topology with the corners' attributes
  const keep = [], corners = [];
  const fanMin = (c, s0) => {
    const m = c.length, o = at(c[s0]); let worst = Infinity;
    for (let k = 1; k + 1 < m; k++) {
      const i = at(c[(s0 + k) % m]), j = at(c[(s0 + k + 1) % m]);
      const ux = P[i] - P[o], uy = P[i + 1] - P[o + 1], uz = P[i + 2] - P[o + 2], wx = P[j] - P[o], wy = P[j + 1] - P[o + 1], wz = P[j + 2] - P[o + 2];
      worst = Math.min(worst, Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx));
    }
    return worst;
  };
  let largest = 0;
  for (let p = 0; p < np; p++) {
    if (parent[p] !== p) continue;
    let c = poly[p];
    if (!c) { c = []; for (let v = st[p]; v < st[p + 1]; v++) c.push(v); }   // open polylines as they were
    else if (c.length > 3) {
      let best = 0, bestScore = -1; const step = Math.max(1, Math.floor(c.length / 48));
      for (let s0 = 0; s0 < c.length; s0 += step) { const sc = fanMin(c, s0); if (sc > bestScore) { bestScore = sc; best = s0; } }
      if (best) c = c.slice(best).concat(c.slice(0, best));
    }
    largest = Math.max(largest, c.length);
    keep.push(p); corners.push(c);
  }
  const nv = corners.reduce((s, c) => s + c.length, 0), start = new Uint32Array(keep.length + 1), vpo = new Uint32Array(nv), closed = new Uint8Array(keep.length), flat = new Array(nv);
  let v = 0;
  keep.forEach((p, k) => { start[k] = v; closed[k] = g.primClosed[p]; for (const c of corners[k]) { flat[v] = c; vpo[v++] = vp[c]; } });
  start[keep.length] = v;
  const out = new Geometry();
  out.points = g.points.clone();
  out.setTopology(start, vpo, closed);
  out.prims = g.prims.select(keep);
  out.verts = g.verts.select(flat);
  out.detail = structuredClone(g.detail);
  for (const [k, f] of g.fields) out.fields.set(k, f.clone());
  return { g: out, detail: { before: np, after: keep.length, merged, largest } };
}
