// Spatial queries on curves and outlines, for code that runs per cell or per point (fieldwrangle, wrangle helpers):
//   nearest(x, y, z)  the closest point on any polyline or polygon edge: distance, prim, and point attributes interpolated there
//   inside(x, z)      whether (x, z) is inside the closed loops, seen from above (even-odd rule)
// A loop is a closed polygon, or a polyline whose last vertex is its first point (line and resample make those).
import { triangulate } from './geometry.js';
import { buildBVH, rayBVH } from './bvh.js';

// Segments of every prim with two or more vertices, closing the loop for closed polygons.
function segmentsOf(g) {
  const P = g.P, segs = [];
  for (let p = 0; p < g.primCount; p++) {
    const a = g.primStart[p], b = g.primStart[p + 1], nv = b - a;
    if (nv < 2) continue;
    const loop = g.primClosed[p] === 1;
    for (let k = 0; k < (loop ? nv : nv - 1); k++) segs.push([p, g.vertPoint[a + k], g.vertPoint[a + ((k + 1) % nv)]]);
  }
  return { P, segs };
}

export function curveQuery(g) {
  const { P, segs } = segmentsOf(g);
  const ns = segs.length;
  const sa = new Uint32Array(ns), sb = new Uint32Array(ns), sp = new Uint32Array(ns);
  segs.forEach(([p, a, b], i) => { sp[i] = p; sa[i] = a; sb[i] = b; });

  // a bounding-volume tree over the segments: nodes hold boxes; leaves hold up to four segments
  const order = Array.from({ length: ns }, (_, i) => i);
  const box = new Float64Array(Math.max(1, 2 * ns) * 6), left = new Int32Array(Math.max(1, 2 * ns)), right = new Int32Array(Math.max(1, 2 * ns));
  const from = new Int32Array(Math.max(1, 2 * ns)), to = new Int32Array(Math.max(1, 2 * ns));
  let nodes = 0;
  const mid = (i, c) => (P[sa[i] * 3 + c] + P[sb[i] * 3 + c]) / 2;
  const build = (a, b) => {
    const k = nodes++, o = k * 6;
    for (let c = 0; c < 3; c++) { box[o + c] = Infinity; box[o + 3 + c] = -Infinity; }
    for (let j = a; j < b; j++) for (const v of [sa[order[j]], sb[order[j]]]) for (let c = 0; c < 3; c++) { box[o + c] = Math.min(box[o + c], P[v * 3 + c]); box[o + 3 + c] = Math.max(box[o + 3 + c], P[v * 3 + c]); }
    from[k] = a; to[k] = b; left[k] = right[k] = -1;
    if (b - a > 4) {
      let ax = 0;
      for (let c = 1; c < 3; c++) if (box[o + 3 + c] - box[o + c] > box[o + 3 + ax] - box[o + ax]) ax = c;
      const part = order.slice(a, b).sort((p, q) => mid(p, ax) - mid(q, ax));
      for (let j = a; j < b; j++) order[j] = part[j - a];
      const m = (a + b) >> 1;
      left[k] = build(a, m); right[k] = build(m, b);
    }
    return k;
  };
  if (ns) build(0, ns);
  const boxDist2 = (k, x, y, z) => {
    const o = k * 6;
    const dx = Math.max(box[o] - x, 0, x - box[o + 3]), dy = Math.max(box[o + 1] - y, 0, y - box[o + 4]), dz = Math.max(box[o + 2] - z, 0, z - box[o + 5]);
    return dx * dx + dy * dy + dz * dz;
  };

  // the closest point on segment i to (x, y, z), written to segD2 and segT (no allocation per test)
  let segD2 = 0, segT = 0;
  const onSeg = (i, x, y, z) => {
    const a = sa[i] * 3, b = sb[i] * 3;
    const ex = P[b] - P[a], ey = P[b + 1] - P[a + 1], ez = P[b + 2] - P[a + 2], L2 = ex * ex + ey * ey + ez * ez;
    let t = L2 > 0 ? ((x - P[a]) * ex + (y - P[a + 1]) * ey + (z - P[a + 2]) * ez) / L2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const dx = P[a] + ex * t - x, dy = P[a + 1] + ey * t - y, dz = P[a + 2] + ez * t - z;
    segD2 = dx * dx + dy * dy + dz * dz; segT = t;
  };

  // nearest: branch and bound down the tree, nearer child first
  const stack = new Int32Array(128);
  function nearest(x, y, z) {
    if (!ns) return null;
    let best = Infinity, bi = -1, bt = 0, top = 0;
    stack[top++] = 0;
    while (top) {
      const k = stack[--top];
      if (boxDist2(k, x, y, z) >= best) continue;
      if (left[k] < 0) {
        for (let j = from[k]; j < to[k]; j++) { onSeg(order[j], x, y, z); if (segD2 < best) { best = segD2; bi = order[j]; bt = segT; } }
        continue;
      }
      const dl = boxDist2(left[k], x, y, z), dr = boxDist2(right[k], x, y, z);
      if (dl < dr) { stack[top++] = right[k]; stack[top++] = left[k]; } else { stack[top++] = left[k]; stack[top++] = right[k]; }
    }
    return new Hit(Math.sqrt(best), bi, bt);
  }
  // a hit: distance, prim, fraction t along the segment, the closest point, and point attributes interpolated there
  function Hit(dist, i, t) {
    const a = sa[i], b = sb[i];
    this.dist = dist; this.prim = sp[i]; this.t = t; this.a = a; this.b = b;
    this.x = P[a * 3] + (P[b * 3] - P[a * 3]) * t; this.y = P[a * 3 + 1] + (P[b * 3 + 1] - P[a * 3 + 1]) * t; this.z = P[a * 3 + 2] + (P[b * 3 + 2] - P[a * 3 + 2]) * t;
  }
  Hit.prototype.at = function (name, c = 0) { const at = g.points.get(name), s = at.size, d = at.data; return d[this.a * s + c] + (d[this.b * s + c] - d[this.a * s + c]) * this.t; };

  let z0 = Infinity, z1 = -Infinity;
  for (let i = 0; i < ns; i++) for (const v of [sa[i], sb[i]]) { z0 = Math.min(z0, P[v * 3 + 2]); z1 = Math.max(z1, P[v * 3 + 2]); }

  // inside: count crossings of a ray toward +x, using the loops' edges only (open curves have no inside)
  const loopSegs = [];
  for (let p = 0; p < g.primCount; p++) {
    const a = g.primStart[p], b = g.primStart[p + 1], nv = b - a;
    if (nv < 3) continue;
    const closedPoly = g.primClosed[p] === 1, closedLine = !closedPoly && g.vertPoint[a] === g.vertPoint[b - 1];
    if (!closedPoly && !closedLine) continue;
    const m = closedPoly ? nv : nv - 1;
    for (let k = 0; k < m; k++) loopSegs.push([g.vertPoint[a + k], g.vertPoint[a + ((k + 1) % nv)]]);
  }
  const rows = 256, rowOf = z => Math.min(rows - 1, Math.max(0, Math.floor((z - z0) / Math.max(z1 - z0, 1e-9) * rows)));
  const byRow = Array.from({ length: rows }, () => []);
  for (const [a, b] of loopSegs) { const za = P[a * 3 + 2], zb = P[b * 3 + 2]; for (let r = rowOf(Math.min(za, zb)); r <= rowOf(Math.max(za, zb)); r++) byRow[r].push([a, b]); }
  function inside(x, z) {
    if (!loopSegs.length || z < z0 || z > z1) return false;
    let c = false;
    for (const [a, b] of byRow[rowOf(z)]) {
      const xa = P[a * 3], za = P[a * 3 + 2], xb = P[b * 3], zb = P[b * 3 + 2];
      if ((za > z) !== (zb > z) && x < xa + (z - za) * (xb - xa) / (zb - za)) c = !c;
    }
    return c;
  }
  return { nearest, inside, segments: ns, loops: loopSegs.length };
}

// Rays against the closed polygons of a geometry (triangulated): intersect(origin, dir) finds the first hit along
// origin + t * dir for t in [0, 1] (the direction's length bounds the ray), or null. The triangles sit in the same
// bounding-volume tree the collider uses (bvh.js).

export function meshQuery(g) {
  const P = g.P, { tri, prim } = triangulate(g), nt = prim.length;
  const T = new Float32Array(nt * 9);
  for (let k = 0; k < nt * 3; k++) { const p = g.vertPoint[tri[k]] * 3; T[3 * k] = P[p]; T[3 * k + 1] = P[p + 1]; T[3 * k + 2] = P[p + 2]; }
  const bvh = buildBVH(T), primOf = new Uint32Array(nt);
  for (let k = 0; k < nt; k++) primOf[k] = prim[bvh.order[k]];
  const hit = { t: 0, k: -1, u: 0, v: 0 };
  function intersect(ox, oy, oz, dx, dy, dz) {
    if (!nt || rayBVH(bvh, ox, oy, oz, dx, dy, dz, 0, 1, null, 0, hit) < 0) return null;   // t in [0, 1]: the direction's length bounds the ray
    const t = hit.t;
    return { t, x: ox + dx * t, y: oy + dy * t, z: oz + dz * t, prim: primOf[hit.k] };
  }
  return { intersect, triangles: nt };
}
