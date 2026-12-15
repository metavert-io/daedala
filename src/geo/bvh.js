// A bounding-volume tree over triangles, in flat typed arrays (browser-safe, transferable to and from a Web Worker), and the
// two questions everything else is built from: the first triangle along a ray, and the closest point of a triangle.
//
// buildBVH(tris: Float32Array (9 numbers a triangle), { leaf = 4, bins = 12, split = 'sah' | 'middle' })
//   -> { tris (reordered so every leaf is a run of neighbours), order: Uint32Array (new index -> old), bounds: Float32Array
//        (min x y z, max x y z per node), links: Int32Array (2 per node), nodes, depth, ms }
// A node is a leaf when links[2i] < 0: it holds links[2i + 1] triangles from -(links[2i] + 1). Otherwise links holds its two
// children. Splits are chosen by the surface-area heuristic over `bins` buckets along the longest side of the centres (the
// cheapest of the splits by expected ray cost), or with split 'middle' at the middle of that side (about twice as quick to
// build, rays a little dearer); runs whose centres coincide are halved.
//
// rayBVH(bvh, ox, oy, oz, dx, dy, dz, tMin, tMax, flags, mask, hit) -> the nearest triangle k with tMin <= t <= tMax (both
//   faces), skipping triangles whose flags[k] & mask is 0 (flags null: none skipped); fills hit { t, k, u, v }, returns k or -1
//   (-1 at once for an origin or a direction that is not finite).
//   t is in units of the direction's length. Nearer children are visited first and their entry distances kept on the stack,
//   so every box is tested once.
// closestOnTri(tris, k, px, py, pz, out) writes the closest point of triangle k to p into out[0..2] (Ericson 5.1.5).

export function buildBVH(src, { leaf = 4, bins = 12, split = 'sah' } = {}) {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const n = (src.length / 9) | 0;
  const cen = new Float32Array(n * 3), box = new Float32Array(n * 6), order = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    const o = 9 * i; order[i] = i;
    for (let a = 0; a < 3; a++) {
      const p = src[o + a], q = src[o + 3 + a], r = src[o + 6 + a];
      const lo = p < q ? (p < r ? p : r) : (q < r ? q : r), hi = p > q ? (p > r ? p : r) : (q > r ? q : r);
      box[6 * i + a] = lo; box[6 * i + 3 + a] = hi; cen[3 * i + a] = (lo + hi) * 0.5;      // the box's centre: what the bins sort by
    }
  }
  const cap = Math.max(2 * n, 2);
  const bounds = new Float32Array(cap * 6), links = new Int32Array(cap * 2);
  const B = Math.max(2, bins | 0), bCount = new Int32Array(B), bBox = new Float64Array(B * 6), rArea = new Float64Array(B), rCount = new Int32Array(B);
  const area = (x0, y0, z0, x1, y1, z1) => { const ex = x1 - x0, ey = y1 - y0, ez = z1 - z0; return ex * ey + ey * ez + ez * ex; };
  let nodes = n ? 1 : 0, depth = 0;
  const stack = n ? [0, 0, n, 1] : [];                                  // node, first, end, level
  while (stack.length) {
    const lvl = stack.pop(), end = stack.pop(), first = stack.pop(), node = stack.pop(); if (lvl > depth) depth = lvl;
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    let cx0 = Infinity, cy0 = Infinity, cz0 = Infinity, cx1 = -Infinity, cy1 = -Infinity, cz1 = -Infinity;
    for (let k = first; k < end; k++) {
      const i = order[k], b = 6 * i, c = 3 * i;
      if (box[b] < x0) x0 = box[b]; if (box[b + 1] < y0) y0 = box[b + 1]; if (box[b + 2] < z0) z0 = box[b + 2];
      if (box[b + 3] > x1) x1 = box[b + 3]; if (box[b + 4] > y1) y1 = box[b + 4]; if (box[b + 5] > z1) z1 = box[b + 5];
      const cx = cen[c], cy = cen[c + 1], cz = cen[c + 2];
      if (cx < cx0) cx0 = cx; if (cx > cx1) cx1 = cx; if (cy < cy0) cy0 = cy; if (cy > cy1) cy1 = cy; if (cz < cz0) cz0 = cz; if (cz > cz1) cz1 = cz;
    }
    const nb = 6 * node; bounds[nb] = x0; bounds[nb + 1] = y0; bounds[nb + 2] = z0; bounds[nb + 3] = x1; bounds[nb + 4] = y1; bounds[nb + 5] = z1;
    const count = end - first;
    if (count <= leaf) { links[2 * node] = -(first + 1); links[2 * node + 1] = count; continue; }
    const ex = cx1 - cx0, ey = cy1 - cy0, ez = cz1 - cz0, axis = ex >= ey && ex >= ez ? 0 : (ey >= ez ? 1 : 2);
    const lo = axis === 0 ? cx0 : axis === 1 ? cy0 : cz0, span = axis === 0 ? ex : axis === 1 ? ey : ez;
    let mid = first;
    if (split === 'middle' && span > 0 && lvl < 48) {
      const m = lo + span / 2; let i = first, j = end - 1;
      while (i <= j) { if (cen[3 * order[i] + axis] < m) i++; else { const t = order[i]; order[i] = order[j]; order[j] = t; j--; } }
      mid = i;
    } else if (span > 0 && lvl < 48) {                                          // (past 48 levels, plain halving keeps the depth bounded)
      // bin the centres along the axis; sweep from the right for the cost of every right side, then from the left
      const scale = B / span * (1 - 1e-6);
      bCount.fill(0); for (let j = 0; j < B; j++) { const o = 6 * j; bBox[o] = bBox[o + 1] = bBox[o + 2] = Infinity; bBox[o + 3] = bBox[o + 4] = bBox[o + 5] = -Infinity; }
      for (let k = first; k < end; k++) {
        const i = order[k], j = ((cen[3 * i + axis] - lo) * scale) | 0, o = 6 * j, b = 6 * i; bCount[j]++;
        if (box[b] < bBox[o]) bBox[o] = box[b]; if (box[b + 1] < bBox[o + 1]) bBox[o + 1] = box[b + 1]; if (box[b + 2] < bBox[o + 2]) bBox[o + 2] = box[b + 2];
        if (box[b + 3] > bBox[o + 3]) bBox[o + 3] = box[b + 3]; if (box[b + 4] > bBox[o + 4]) bBox[o + 4] = box[b + 4]; if (box[b + 5] > bBox[o + 5]) bBox[o + 5] = box[b + 5];
      }
      let ax0 = Infinity, ay0 = Infinity, az0 = Infinity, ax1 = -Infinity, ay1 = -Infinity, az1 = -Infinity, c = 0;
      for (let j = B - 1; j > 0; j--) {
        const o = 6 * j; c += bCount[j];
        if (bBox[o] < ax0) ax0 = bBox[o]; if (bBox[o + 1] < ay0) ay0 = bBox[o + 1]; if (bBox[o + 2] < az0) az0 = bBox[o + 2];
        if (bBox[o + 3] > ax1) ax1 = bBox[o + 3]; if (bBox[o + 4] > ay1) ay1 = bBox[o + 4]; if (bBox[o + 5] > az1) az1 = bBox[o + 5];
        rCount[j] = c; rArea[j] = c ? area(ax0, ay0, az0, ax1, ay1, az1) : 0;
      }
      ax0 = ay0 = az0 = Infinity; ax1 = ay1 = az1 = -Infinity; c = 0;
      let best = Infinity, bestJ = -1;
      for (let j = 0; j < B - 1; j++) {
        const o = 6 * j; c += bCount[j];
        if (bBox[o] < ax0) ax0 = bBox[o]; if (bBox[o + 1] < ay0) ay0 = bBox[o + 1]; if (bBox[o + 2] < az0) az0 = bBox[o + 2];
        if (bBox[o + 3] > ax1) ax1 = bBox[o + 3]; if (bBox[o + 4] > ay1) ay1 = bBox[o + 4]; if (bBox[o + 5] > az1) az1 = bBox[o + 5];
        if (!c || !rCount[j + 1]) continue;
        const cost = c * area(ax0, ay0, az0, ax1, ay1, az1) + rCount[j + 1] * rArea[j + 1];
        if (cost < best) { best = cost; bestJ = j; }
      }
      if (bestJ >= 0) {
        let i = first, j = end - 1;
        while (i <= j) { if ((((cen[3 * order[i] + axis] - lo) * scale) | 0) <= bestJ) i++; else { const t = order[i]; order[i] = order[j]; order[j] = t; j--; } }
        mid = i;
      }
    }
    if (mid <= first || mid >= end) mid = (first + end) >> 1;          // coincident centres: halve the run as it stands
    const left = nodes++, right = nodes++;
    links[2 * node] = left; links[2 * node + 1] = right;
    stack.push(left, first, mid, lvl + 1, right, mid, end, lvl + 1);
  }
  const tris = new Float32Array(n * 9);
  for (let k = 0; k < n; k++) { const s = 9 * order[k], o = 9 * k; for (let a = 0; a < 9; a++) tris[o + a] = src[s + a]; }
  return { tris, order, bounds: bounds.slice(0, Math.max(nodes, 1) * 6), links: links.slice(0, Math.max(nodes, 1) * 2), nodes, depth, ms: (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0 };
}

// the transferable buffers of a built tree (for postMessage)
export const bvhBuffers = b => [b.tris.buffer, b.order.buffer, b.bounds.buffer, b.links.buffer];

const STACK = 256;
const stackN = new Int32Array(STACK), stackT = new Float64Array(STACK);
// entry distance of a ray into box b (6 numbers from bounds[b]), clipped to [tMin, tMax], or Infinity when it misses there;
// a zero direction component gives 0 * Infinity on the slab's own plane, taken as inside
function slab(bounds, b, ox, oy, oz, ix, iy, iz, tMin, tMax) {
  let a = (bounds[b] - ox) * ix, c = (bounds[b + 3] - ox) * ix;
  if (a > c) { const t = a; a = c; c = t; }
  let lo = a === a ? a : -Infinity, hi = c === c ? c : Infinity;
  a = (bounds[b + 1] - oy) * iy; c = (bounds[b + 4] - oy) * iy; if (a > c) { const t = a; a = c; c = t; } if (a > lo) lo = a; if (c < hi) hi = c;
  a = (bounds[b + 2] - oz) * iz; c = (bounds[b + 5] - oz) * iz; if (a > c) { const t = a; a = c; c = t; } if (a > lo) lo = a; if (c < hi) hi = c;
  if (lo < tMin) lo = tMin;
  return hi >= lo && lo <= tMax ? lo : Infinity;
}

export function rayBVH(bvh, ox, oy, oz, dx, dy, dz, tMin, tMax, flags, mask, hit) {
  const { tris, bounds, links, nodes } = bvh;
  if (!nodes) return -1;
  // (a ray from no place, or along no direction, meets nothing: a start or a direction that is not a finite number opens
  // every box, NaN against a slab being taken as inside, and would test every triangle to find no hit)
  if (!(Number.isFinite(ox) && Number.isFinite(oy) && Number.isFinite(oz) && Number.isFinite(dx) && Number.isFinite(dy) && Number.isFinite(dz))) return -1;
  const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz;
  let best = tMax, bk = -1, bu = 0, bv = 0, sp = 0;
  const t0 = slab(bounds, 0, ox, oy, oz, ix, iy, iz, tMin, best); if (t0 === Infinity) return -1;
  stackN[sp] = 0; stackT[sp++] = t0;
  while (sp) {
    const node = stackN[--sp]; if (stackT[sp] > best) continue;
    const l = links[2 * node];
    if (l >= 0) {
      const r = links[2 * node + 1], tl = slab(bounds, 6 * l, ox, oy, oz, ix, iy, iz, tMin, best), tr = slab(bounds, 6 * r, ox, oy, oz, ix, iy, iz, tMin, best);
      if (tl <= tr) { if (tr !== Infinity) { stackN[sp] = r; stackT[sp++] = tr; } if (tl !== Infinity) { stackN[sp] = l; stackT[sp++] = tl; } }
      else { if (tl !== Infinity) { stackN[sp] = l; stackT[sp++] = tl; } stackN[sp] = r; stackT[sp++] = tr; }
      if (sp > STACK - 2) throw new Error('rayBVH: the tree is deeper than its stack');
      continue;
    }
    for (let k = -l - 1, end = k + links[2 * node + 1]; k < end; k++) {     // Möller–Trumbore, both faces
      if (flags && (flags[k] & mask) === 0) continue;
      const o = 9 * k, ax = tris[o], ay = tris[o + 1], az = tris[o + 2];
      const e1x = tris[o + 3] - ax, e1y = tris[o + 4] - ay, e1z = tris[o + 5] - az, e2x = tris[o + 6] - ax, e2y = tris[o + 7] - ay, e2z = tris[o + 8] - az;
      const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x, det = e1x * px + e1y * py + e1z * pz;
      if (det > -1e-14 && det < 1e-14) continue;
      const inv = 1 / det, tx = ox - ax, ty = oy - ay, tz = oz - az, u = (tx * px + ty * py + tz * pz) * inv; if (u < 0 || u > 1) continue;
      const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x, v = (dx * qx + dy * qy + dz * qz) * inv; if (v < 0 || u + v > 1) continue;
      const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
      if (t >= tMin && t <= best) { best = t; bk = k; bu = u; bv = v; }
    }
  }
  if (bk >= 0 && hit) { hit.t = best; hit.k = bk; hit.u = bu; hit.v = bv; }
  return bk;
}

// Every node whose box overlaps [x0, x1] x [y0, y1] x [z0, z1]: calls visit(k) for each triangle k in their leaves (a
// closure is fine here: these queries visit a handful of leaves).
const stackB = new Int32Array(STACK);
export function boxBVH(bvh, x0, y0, z0, x1, y1, z1, visit) {
  const { bounds, links, nodes } = bvh;
  if (!nodes) return;
  let sp = 0; stackB[sp++] = 0;
  while (sp) {
    const node = stackB[--sp], b = 6 * node;
    if (bounds[b] > x1 || bounds[b + 3] < x0 || bounds[b + 1] > y1 || bounds[b + 4] < y0 || bounds[b + 2] > z1 || bounds[b + 5] < z0) continue;
    const l = links[2 * node];
    if (l >= 0) { stackB[sp++] = l; stackB[sp++] = links[2 * node + 1]; if (sp > STACK - 2) throw new Error('boxBVH: the tree is deeper than its stack'); continue; }
    for (let k = -l - 1, end = k + links[2 * node + 1]; k < end; k++) visit(k);
  }
}

export function closestOnTri(tris, k, px, py, pz, out) {
  const o = 9 * k, ax = tris[o], ay = tris[o + 1], az = tris[o + 2], bx = tris[o + 3], by = tris[o + 4], bz = tris[o + 5], cx = tris[o + 6], cy = tris[o + 7], cz = tris[o + 8];
  const abx = bx - ax, aby = by - ay, abz = bz - az, acx = cx - ax, acy = cy - ay, acz = cz - az, apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) { out[0] = ax; out[1] = ay; out[2] = az; return; }
  const bpx = px - bx, bpy = py - by, bpz = pz - bz, d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) { out[0] = bx; out[1] = by; out[2] = bz; return; }
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const t = d1 / (d1 - d3); out[0] = ax + abx * t; out[1] = ay + aby * t; out[2] = az + abz * t; return; }
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz, d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) { out[0] = cx; out[1] = cy; out[2] = cz; return; }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const t = d2 / (d2 - d6); out[0] = ax + acx * t; out[1] = ay + acy * t; out[2] = az + acz * t; return; }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const t = (d4 - d3) / ((d4 - d3) + (d5 - d6)); out[0] = bx + (cx - bx) * t; out[1] = by + (cy - by) * t; out[2] = bz + (cz - bz) * t; return; }
  const den = 1 / (va + vb + vc), s = vb * den, t = vc * den;
  out[0] = ax + abx * s + acx * t; out[1] = ay + aby * s + acy * t; out[2] = az + abz * s + acz * t;
}
