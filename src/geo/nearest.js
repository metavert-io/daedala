// Nearest points on a set of triangles or segments, through the bounding-volume tree of bvh.js (branch and bound, the nearer
// child first), and surface-to-surface distances (Hausdorff) built on them.
//
// nearestTo(P, T) -> query(x, y, z, out) writes the closest point into out[0..2] and returns { tri (index into T / 3), d2 }
//   (the same object each call: copy what you keep). Segments: pass T with three corners a triangle as [a, b, b].
// surfaceDistance(Pa, Ta, Pb, Tb) -> { max, mean, rms }: from points on surface a (its corners, the middles of its edges and
//   of its triangles) to surface b. hausdorff(...) is the larger of the two directions.
import { buildBVH, closestOnTri } from './bvh.js';

export function nearestTo(P, T) {
  const nt = T.length / 3, tris = new Float32Array(nt * 9);
  for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) { const v = T[t * 3 + k] * 3; tris[t * 9 + k * 3] = P[v]; tris[t * 9 + k * 3 + 1] = P[v + 1]; tris[t * 9 + k * 3 + 2] = P[v + 2]; }
  const bvh = buildBVH(tris, { split: 'middle' }), { bounds, links, order } = bvh, bt = bvh.tris;
  const stack = new Int32Array(256), q = new Float64Array(3), res = { tri: -1, d2: Infinity };
  const boxD2 = (node, x, y, z) => {
    const b = node * 6;
    const dx = Math.max(bounds[b] - x, 0, x - bounds[b + 3]), dy = Math.max(bounds[b + 1] - y, 0, y - bounds[b + 4]), dz = Math.max(bounds[b + 2] - z, 0, z - bounds[b + 5]);
    return dx * dx + dy * dy + dz * dz;
  };
  return function query(x, y, z, out) {
    res.tri = -1; res.d2 = Infinity;
    if (!nt) return res;
    let sp = 0; stack[sp++] = 0;
    while (sp) {
      const node = stack[--sp];
      if (boxD2(node, x, y, z) >= res.d2) continue;
      const l = links[2 * node];
      if (l >= 0) {
        const r = links[2 * node + 1], dl = boxD2(l, x, y, z), dr = boxD2(r, x, y, z);
        if (dl < dr) { if (dr < res.d2) stack[sp++] = r; if (dl < res.d2) stack[sp++] = l; } else { if (dl < res.d2) stack[sp++] = l; if (dr < res.d2) stack[sp++] = r; }
        if (sp > 250) throw new Error('nearestTo: the tree is deeper than its stack');
        continue;
      }
      for (let k = -l - 1, end = k + links[2 * node + 1]; k < end; k++) {
        closestOnTri(bt, k, x, y, z, q);
        const d2 = (q[0] - x) ** 2 + (q[1] - y) ** 2 + (q[2] - z) ** 2;
        if (d2 < res.d2) { res.d2 = d2; res.tri = order[k]; out[0] = q[0]; out[1] = q[1]; out[2] = q[2]; }
      }
    }
    return res;
  };
}

export function surfaceDistance(Pa, Ta, Pb, Tb) {
  const query = nearestTo(Pb, Tb), out = new Float64Array(3);
  let max = 0, sum = 0, sum2 = 0, n = 0;
  const at = (x, y, z) => { const d = Math.sqrt(query(x, y, z, out).d2); if (d > max) max = d; sum += d; sum2 += d * d; n++; };
  for (let i = 0; i < Pa.length; i += 3) at(Pa[i], Pa[i + 1], Pa[i + 2]);
  for (let t = 0; t < Ta.length; t += 3) {
    const a = Ta[t] * 3, b = Ta[t + 1] * 3, c = Ta[t + 2] * 3;
    at((Pa[a] + Pa[b] + Pa[c]) / 3, (Pa[a + 1] + Pa[b + 1] + Pa[c + 1]) / 3, (Pa[a + 2] + Pa[b + 2] + Pa[c + 2]) / 3);
    for (const [i, j] of [[a, b], [b, c], [c, a]]) if (i < j) at((Pa[i] + Pa[j]) / 2, (Pa[i + 1] + Pa[j + 1]) / 2, (Pa[i + 2] + Pa[j + 2]) / 2);
  }
  return { max, mean: n ? sum / n : 0, rms: n ? Math.sqrt(sum2 / n) : 0 };
}

export function hausdorff(Pa, Ta, Pb, Tb) {
  const ab = surfaceDistance(Pa, Ta, Pb, Tb), ba = surfaceDistance(Pb, Tb, Pa, Ta);
  return { max: Math.max(ab.max, ba.max), aToB: ab, bToA: ba };
}
