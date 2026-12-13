// Triangle-mesh tools for ops that shape closed surfaces: an even mesh over a star-shaped surface (split, flip, relax), a cut
// along a level set (a row of points where a value passes through nought), normals per corner (edges that turn sharply stay
// sharp), mean curvature per point, Taubin smoothing, and quadric-error reduction (fewer triangles, the same shape: Garland
// and Heckbert 1997).
//
// A mesh here is { P, T }: P a plain array of x, y, z; T a plain array of point numbers, three per triangle, counter-clockwise
// seen from outside. Functions that change a mesh change these arrays in place unless they say otherwise.

const BIG = 67108864;                                   // 2^26: edge keys a * BIG + b stay exact in a double
export const edgeKey = (a, b) => (a < b ? a * BIG + b : b * BIG + a);

// ------------------------------------------------------------------ an icosahedron subdivided `level` times, on the unit sphere
export function icosphere(level) {
  const t = (1 + Math.sqrt(5)) / 2, W = [];
  for (const [x, y, z] of [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]]) {
    const l = Math.hypot(x, y, z); W.push(x / l, y / l, z / l);
  }
  let T = [0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11, 1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8, 3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9, 4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1];
  for (let l = 0; l < level; l++) {
    const mids = new Map(), next = [];
    const mid = (a, b) => {
      const k = edgeKey(a, b); let m = mids.get(k);
      if (m === undefined) {
        const x = W[a * 3] + W[b * 3], y = W[a * 3 + 1] + W[b * 3 + 1], z = W[a * 3 + 2] + W[b * 3 + 2], s = Math.hypot(x, y, z);
        m = W.length / 3; W.push(x / s, y / s, z / s); mids.set(k, m);
      }
      return m;
    };
    for (let i = 0; i < T.length; i += 3) {
      const a = T[i], b = T[i + 1], c = T[i + 2], ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
      next.push(a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca);
    }
    T = next;
  }
  return { W, T };
}

// ------------------------------------------------------------------ adjacency
/** Point -> neighbouring points (along edges), as CSR arrays { start, list }. */
export function neighbours(n, T) {
  // every edge end into its point's run (counted first, so no list per point), each run sorted and made unique in place
  const cnt = new Int32Array(n + 1);
  for (let i = 0; i < T.length; i++) cnt[T[i] + 1] += 2;
  for (let i = 0; i < n; i++) cnt[i + 1] += cnt[i];
  const fill = cnt.slice(0, n), raw = new Int32Array(cnt[n]);
  for (let i = 0; i + 2 < T.length; i += 3) for (let k = 0; k < 3; k++) { const a = T[i + k], b = T[i + (k + 1) % 3]; raw[fill[a]++] = b; raw[fill[b]++] = a; }
  const start = new Int32Array(n + 1);
  let m = 0;
  for (let i = 0; i < n; i++) {
    const s = cnt[i], e = cnt[i + 1];
    for (let x = s + 1; x < e; x++) { const v = raw[x]; let y = x - 1; while (y >= s && raw[y] > v) { raw[y + 1] = raw[y]; y--; } raw[y + 1] = v; }   // runs are short: insertion sort
    for (let x = s; x < e; x++) if (x === s || raw[x] !== raw[x - 1]) raw[m++] = raw[x];
    start[i + 1] = m;
  }
  return { start, list: raw.slice(0, m) };
}

/** Point -> the triangles it is a corner of, CSR. */
export function pointTriangles(n, T) {
  const start = new Int32Array(n + 1), nt = T.length / 3;
  for (let i = 0; i < T.length; i++) start[T[i] + 1]++;
  for (let i = 0; i < n; i++) start[i + 1] += start[i];
  const fill = start.slice(0, n), list = new Int32Array(T.length);
  for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) list[fill[T[t * 3 + k]]++] = t;
  return { start, list };
}

/** The edges of a triangle list and the triangles on each (one or two; more on a non-manifold edge), in the order the edges
 *  first appear (triangle by triangle, corner by corner) and each edge's triangles in the order they come: what a Map from
 *  edgeKey to a list would hold, built without one (its keys are doubles past the small-integer range, slow to hash, and a
 *  list per edge kept the garbage collector busy; the stone op rebuilt it dozens of times a stone).
 *  { count, lo, hi (an edge's two points, lo <= hi), start, tris (edge e's triangles: tris[start[e] .. start[e + 1]]),
 *    has(a, b) } */
export function edgeTable(T) {
  const nt = (T.length / 3) | 0, nh = nt * 3;
  // each half-edge's two points, lower first
  const L = new Int32Array(nh), H = new Int32Array(nh);
  let n = 0;
  for (let t = 0; t < nt; t++) {
    const a = T[t * 3], b = T[t * 3 + 1], c = T[t * 3 + 2], h = t * 3;
    if (a < b) { L[h] = a; H[h] = b; } else { L[h] = b; H[h] = a; }
    if (b < c) { L[h + 1] = b; H[h + 1] = c; } else { L[h + 1] = c; H[h + 1] = b; }
    if (c < a) { L[h + 2] = c; H[h + 2] = a; } else { L[h + 2] = a; H[h + 2] = c; }
    if (a >= n) n = a + 1; if (b >= n) n = b + 1; if (c >= n) n = c + 1;
  }
  // half-edges grouped by their lower point, each group in order
  const bStart = new Int32Array(n + 1);
  for (let h = 0; h < nh; h++) bStart[L[h] + 1]++;
  for (let i = 0; i < n; i++) bStart[i + 1] += bStart[i];
  const fill = bStart.slice(0, n), bHi = new Int32Array(nh), bH = new Int32Array(nh);
  for (let h = 0; h < nh; h++) { const q = fill[L[h]]++; bHi[q] = H[h]; bH[q] = h; }
  // each half-edge's edge: numbered when its first half-edge comes
  const edgeOf = new Int32Array(nh), lo = new Int32Array(nh), hi = new Int32Array(nh), per = new Int32Array(nh + 1);
  let count = 0;
  for (let h = 0; h < nh; h++) {
    const a = L[h], b = H[h];
    let q = bStart[a]; while (bHi[q] !== b) q++;
    const first = bH[q];
    let e;
    if (first === h) { lo[count] = a; hi[count] = b; e = count++; } else e = edgeOf[first];
    edgeOf[h] = e; per[e + 1]++;
  }
  for (let e = 0; e < count; e++) per[e + 1] += per[e];
  const at = per.slice(0, count), tris = new Int32Array(nh);
  for (let h = 0; h < nh; h++) tris[at[edgeOf[h]]++] = (h / 3) | 0;
  const has = (x, y) => {
    const a = x < y ? x : y, b = x < y ? y : x;
    if (a >= n || a < 0) return false;
    for (let q = bStart[a], e = bStart[a + 1]; q < e; q++) if (bHi[q] === b) return true;
    return false;
  };
  return { count, lo: lo.subarray(0, count), hi: hi.subarray(0, count), start: per.subarray(0, count + 1), tris, has };
}

// ------------------------------------------------------------------ normals
/** Unit normal and area of every triangle: { N (3 per triangle), A }. */
export function faceNormals(P, T) {
  const nt = T.length / 3, N = new Float64Array(nt * 3), A = new Float64Array(nt);
  for (let t = 0; t < nt; t++) {
    const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz);
    A[t] = l / 2; if (l > 0) { N[t * 3] = nx / l; N[t * 3 + 1] = ny / l; N[t * 3 + 2] = nz / l; }
  }
  return { N, A };
}

/** Area-weighted normal at every point. */
export function vertexNormals(P, T) {
  const n = P.length / 3, out = new Float64Array(n * 3);
  for (let i = 0; i < T.length; i += 3) {
    const a = T[i] * 3, b = T[i + 1] * 3, c = T[i + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const q of [a, b, c]) { out[q] += nx; out[q + 1] += ny; out[q + 2] += nz; }
  }
  for (let i = 0; i < n; i++) { const l = Math.hypot(out[i * 3], out[i * 3 + 1], out[i * 3 + 2]) || 1; out[i * 3] /= l; out[i * 3 + 1] /= l; out[i * 3 + 2] /= l; }
  return out;
}

/** Normals per corner: the faces round a point are gathered into groups across every edge that turns less than `cusp`
 *  degrees; each group gets its own (angle-weighted) normal, so an edge that turns more is drawn sharp. Returns the mesh with
 *  its points split where they carry more than one normal: { P, T, N, from (the original point of each new one) }. */
export function splitByNormals(P, T, cusp) {
  const n = P.length / 3, nt = T.length / 3, { N: FN } = faceNormals(P, T), cos = Math.cos(cusp * Math.PI / 180);
  const pt = pointTriangles(n, T), corner = new Int32Array(T.length);   // corner -> new point
  const outP = [], outN = [], from = [];
  for (let v = 0; v < n; v++) {
    const s = pt.start[v], e = pt.start[v + 1], m = e - s;
    if (!m) continue;
    const parent = Int32Array.from({ length: m }, (_, i) => i), find = i => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    // the other two corners of each face round v; two faces share an edge from v when they share one of those
    const other = new Map();
    for (let j = 0; j < m; j++) {
      const t = pt.list[s + j];
      for (let k = 0; k < 3; k++) if (T[t * 3 + k] !== v) { const x = T[t * 3 + k], q = other.get(x); if (q === undefined) other.set(x, j); else if (q >= 0) { const t2 = pt.list[s + q]; if (FN[t * 3] * FN[t2 * 3] + FN[t * 3 + 1] * FN[t2 * 3 + 1] + FN[t * 3 + 2] * FN[t2 * 3 + 2] >= cos) parent[find(j)] = find(q); other.set(x, -1); } }
    }
    const ids = new Map();
    for (let j = 0; j < m; j++) {
      const r = find(j); let id = ids.get(r);
      if (id === undefined) { id = from.length; ids.set(r, id); from.push(v); outP.push(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]); outN.push(0, 0, 0); }
      const t = pt.list[s + j];
      // angle of the face at v
      let k = 0; while (T[t * 3 + k] !== v) k++;
      const a = v * 3, b = T[t * 3 + (k + 1) % 3] * 3, c = T[t * 3 + (k + 2) % 3] * 3;
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], wx = P[c] - P[a], wy = P[c + 1] - P[a + 1], wz = P[c + 2] - P[a + 2];
      const ang = Math.acos(Math.max(-1, Math.min(1, (ux * wx + uy * wy + uz * wz) / (Math.hypot(ux, uy, uz) * Math.hypot(wx, wy, wz) || 1))));
      outN[id * 3] += FN[t * 3] * ang; outN[id * 3 + 1] += FN[t * 3 + 1] * ang; outN[id * 3 + 2] += FN[t * 3 + 2] * ang;
      corner[t * 3 + k] = id;
    }
  }
  for (let i = 0; i < outN.length; i += 3) { const l = Math.hypot(outN[i], outN[i + 1], outN[i + 2]) || 1; outN[i] /= l; outN[i + 1] /= l; outN[i + 2] /= l; }
  return { P: outP, T: Array.from(corner), N: outN, from };
}

/** How many edges turn more than `deg` degrees (for checks). */
export function sharpEdges(P, T, deg) {
  const { N } = faceNormals(P, T), cos = Math.cos(deg * Math.PI / 180); let k = 0;
  const et = edgeTable(T);
  for (let e = 0; e < et.count; e++) if (et.start[e + 1] - et.start[e] === 2) { const a = et.tris[et.start[e]], b = et.tris[et.start[e] + 1]; if (N[a * 3] * N[b * 3] + N[a * 3 + 1] * N[b * 3 + 1] + N[a * 3 + 2] * N[b * 3 + 2] < cos) k++; }
  return k;
}

/** Mean curvature at every point (1/m; positive where the surface is convex, negative in a crease), from the turn of each edge:
 *  the integral of H over a point's share of the surface is a quarter of the sum of |edge| x its dihedral angle. */
export function meanCurvature(P, T) {
  const n = P.length / 3, { N, A } = faceNormals(P, T), H = new Float64Array(n), area = new Float64Array(n);
  for (let t = 0; t < T.length / 3; t++) for (let k = 0; k < 3; k++) area[T[t * 3 + k]] += A[t] / 3;
  const et = edgeTable(T);
  for (let e = 0; e < et.count; e++) {
    if (et.start[e + 1] - et.start[e] !== 2) continue;
    const a = et.lo[e], b = et.hi[e], t1 = et.tris[et.start[e]], t2 = et.tris[et.start[e] + 1];
    const d = N[t1 * 3] * N[t2 * 3] + N[t1 * 3 + 1] * N[t2 * 3 + 1] + N[t1 * 3 + 2] * N[t2 * 3 + 2];
    let theta = Math.acos(Math.max(-1, Math.min(1, d)));
    // convex when the far corner of the second face lies below the first face's plane
    let w = 0; for (let k = 0; k < 3; k++) { const v = T[t2 * 3 + k]; if (v !== a && v !== b) w = v; }
    const off = (P[w * 3] - P[a * 3]) * N[t1 * 3] + (P[w * 3 + 1] - P[a * 3 + 1]) * N[t1 * 3 + 1] + (P[w * 3 + 2] - P[a * 3 + 2]) * N[t1 * 3 + 2];
    if (off > 0) theta = -theta;
    const len = Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2]);
    H[a] += len * theta; H[b] += len * theta;
  }
  for (let i = 0; i < n; i++) H[i] = area[i] > 0 ? H[i] / (4 * area[i]) : 0;
  return H;
}

// ------------------------------------------------------------------ smoothing
/** Taubin smoothing with uniform weights (keeps the size): `iterations` pairs of a step in and a step back out. only: a mask
 *  of the points that may move (the rest stay put). */
export function smoothMesh(P, T, iterations, lambda = 0.5, only = null) {
  if (iterations <= 0) return;
  const n = P.length / 3, { start, list } = neighbours(n, T), tmp = new Float64Array(n * 3), mu = 1 / (0.1 - 1 / lambda);
  const pass = f => {
    for (let i = 0; i < n; i++) {
      const s = start[i], e = start[i + 1];
      if (s === e || (only && !only[i])) { tmp[i * 3] = P[i * 3]; tmp[i * 3 + 1] = P[i * 3 + 1]; tmp[i * 3 + 2] = P[i * 3 + 2]; continue; }
      let x = 0, y = 0, z = 0;
      for (let k = s; k < e; k++) { const j = list[k] * 3; x += P[j]; y += P[j + 1]; z += P[j + 2]; }
      const c = 1 / (e - s);
      tmp[i * 3] = P[i * 3] + f * (x * c - P[i * 3]); tmp[i * 3 + 1] = P[i * 3 + 1] + f * (y * c - P[i * 3 + 1]); tmp[i * 3 + 2] = P[i * 3 + 2] + f * (z * c - P[i * 3 + 2]);
    }
    for (let i = 0; i < n * 3; i++) P[i] = tmp[i];
  };
  for (let it = 0; it < iterations; it++) { pass(lambda); pass(mu); }
}

/** Points that stand far out of their neighbours (further from the middle of their ring than `k` times its mean edge: a spike
 *  or a thin flap left by a cut, not a sharp edge, whose points sit within about half an edge) are drawn back into it.
 *  Returns how many moved. */
export function despike(P, T, k = 0.9, passes = 2) {
  const n = P.length / 3, { start, list } = neighbours(n, T);
  let moved = 0;
  for (let pass = 0; pass < passes; pass++) {
    let m = 0;
    for (let i = 0; i < n; i++) {
      const s = start[i], e = start[i + 1]; if (e - s < 3) continue;
      let x = 0, y = 0, z = 0, el = 0;
      for (let q = s; q < e; q++) { const j = list[q] * 3; x += P[j]; y += P[j + 1]; z += P[j + 2]; el += Math.hypot(P[j] - P[i * 3], P[j + 1] - P[i * 3 + 1], P[j + 2] - P[i * 3 + 2]); }
      const c = 1 / (e - s); x *= c; y *= c; z *= c; el *= c;
      const d = Math.hypot(x - P[i * 3], y - P[i * 3 + 1], z - P[i * 3 + 2]);
      if (d > k * el) { const f = 1 - (k * 0.5 * el) / d; P[i * 3] += (x - P[i * 3]) * f; P[i * 3 + 1] += (y - P[i * 3 + 1]) * f; P[i * 3 + 2] += (z - P[i * 3 + 2]) * f; m++; }
    }
    moved += m; if (!m) break;
  }
  return moved;
}

// ------------------------------------------------------------------ an even mesh over a star-shaped surface
/** A closed mesh of triangles about `edge` metres on a side over the surface X(w) (w a unit direction from the middle; X returns
 *  [x, y, z]); dirOf(x, y, z) is the direction whose surface point lies nearest along the way X reaches it (the inverse of X's
 *  direction part). Starts from a subdivided icosahedron (`level`), then splits edges longer than 4/3 of `edge`, flips edges
 *  to the Delaunay condition, and relaxes the points along the surface. Returns { P, T }. */
export function evenMesh(X, dirOf, edge, level, passes = 4) {
  const ico = icosphere(level), W = ico.W, T = ico.T, P = [];
  const place = i => { const p = X(W[i * 3], W[i * 3 + 1], W[i * 3 + 2]); P[i * 3] = p[0]; P[i * 3 + 1] = p[1]; P[i * 3 + 2] = p[2]; };
  for (let i = 0; i < W.length / 3; i++) place(i);
  const mid = (a, b) => {
    const x = W[a * 3] + W[b * 3], y = W[a * 3 + 1] + W[b * 3 + 1], z = W[a * 3 + 2] + W[b * 3 + 2], s = Math.hypot(x, y, z) || 1, m = W.length / 3;
    W.push(x / s, y / s, z / s); place(m); return m;
  };
  const max2 = (edge * 4 / 3) ** 2;
  for (let pass = 0; pass < passes; pass++) {
    for (let r = 0; r < 10; r++) if (!splitLong(P, T, max2, mid)) break;
    flipDelaunay(P, T);
    relax(P, T, W, X, dirOf, 0.6);
    flipDelaunay(P, T);
  }
  for (let r = 0; r < 4; r++) if (!splitLong(P, T, max2, mid)) break;
  flipDelaunay(P, T);
  return { P, T };
}

function splitLong(P, T, max2, mid) {
  const et = edgeTable(T), cand = [];
  for (let e = 0; e < et.count; e++) {
    if (et.start[e + 1] - et.start[e] !== 2) continue;
    const a = et.lo[e], b = et.hi[e], l2 = (P[a * 3] - P[b * 3]) ** 2 + (P[a * 3 + 1] - P[b * 3 + 1]) ** 2 + (P[a * 3 + 2] - P[b * 3 + 2]) ** 2;
    if (l2 > max2) cand.push([l2, a, b, et.tris[et.start[e]], et.tris[et.start[e] + 1]]);
  }
  if (!cand.length) return 0;
  cand.sort((p, q) => q[0] - p[0] || p[1] - q[1] || p[2] - q[2]);
  const touched = new Uint8Array(T.length / 3 + cand.length * 2);
  let count = 0;
  for (const [, a, b, t1, t2] of cand) {
    if (touched[t1] || touched[t2]) continue;
    touched[t1] = touched[t2] = 1;
    const m = mid(a, b);
    splitTri(T, t1, a, b, m); splitTri(T, t2, a, b, m);
    count++;
  }
  return count;
}
function splitTri(T, t, a, b, m) {
  let k = 0;
  for (; k < 3; k++) { const x = T[t * 3 + k], y = T[t * 3 + (k + 1) % 3]; if ((x === a && y === b) || (x === b && y === a)) break; }
  const x = T[t * 3 + k], y = T[t * 3 + (k + 1) % 3], z = T[t * 3 + (k + 2) % 3];
  T[t * 3] = x; T[t * 3 + 1] = m; T[t * 3 + 2] = z;
  T.push(m, y, z);
}

const angleAt = (P, o, a, b) => {
  const ux = P[a * 3] - P[o * 3], uy = P[a * 3 + 1] - P[o * 3 + 1], uz = P[a * 3 + 2] - P[o * 3 + 2], vx = P[b * 3] - P[o * 3], vy = P[b * 3 + 1] - P[o * 3 + 1], vz = P[b * 3 + 2] - P[o * 3 + 2];
  return Math.acos(Math.max(-1, Math.min(1, (ux * vx + uy * vy + uz * vz) / (Math.hypot(ux, uy, uz) * Math.hypot(vx, vy, vz) || 1))));
};
const triNormal = (P, a, b, c) => {
  const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2], vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
};

/** Flip edges until every pair of triangles meets the Delaunay condition (the angles facing an edge add to at most 180
 *  degrees), measured on the surface; never across a fold. */
export function flipDelaunay(P, T, rounds = 6) {
  for (let r = 0; r < rounds; r++) {
    const et = edgeTable(T), touched = new Uint8Array(T.length / 3), made = new Set();
    let count = 0;
    for (let e = 0; e < et.count; e++) {
      if (et.start[e + 1] - et.start[e] !== 2) continue;
      const t1 = et.tris[et.start[e]], t2 = et.tris[et.start[e] + 1];
      if (touched[t1] || touched[t2]) continue;
      const a = et.lo[e], b = et.hi[e];
      let k = 0; for (; k < 3; k++) { const p = T[t1 * 3 + k], q = T[t1 * 3 + (k + 1) % 3]; if ((p === a && q === b) || (p === b && q === a)) break; }
      const x = T[t1 * 3 + k], y = T[t1 * 3 + (k + 1) % 3], z = T[t1 * 3 + (k + 2) % 3];
      let w = -1; for (let j = 0; j < 3; j++) { const v = T[t2 * 3 + j]; if (v !== x && v !== y) w = v; }
      if (w < 0 || w === z) continue;
      if (angleAt(P, z, x, y) + angleAt(P, w, x, y) <= Math.PI + 1e-9) continue;
      const nk = edgeKey(z, w); if (et.has(z, w) || made.has(nk)) continue;
      const n0 = triNormal(P, x, y, z), n1 = triNormal(P, y, x, w), nA = triNormal(P, x, w, z), nB = triNormal(P, w, y, z);
      const sx = n0[0] + n1[0], sy = n0[1] + n1[1], sz = n0[2] + n1[2];
      if (nA[0] * sx + nA[1] * sy + nA[2] * sz <= 0 || nB[0] * sx + nB[1] * sy + nB[2] * sz <= 0) continue;
      // nor across a fold: the two old faces must be nearly level with each other
      const l0 = Math.hypot(...n0), l1 = Math.hypot(...n1);
      if ((n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2]) / (l0 * l1 || 1) < 0.85) continue;
      T[t1 * 3] = x; T[t1 * 3 + 1] = w; T[t1 * 3 + 2] = z;
      T[t2 * 3] = w; T[t2 * 3 + 1] = y; T[t2 * 3 + 2] = z;
      touched[t1] = touched[t2] = 1; made.add(nk); count++;
    }
    if (!count) break;
  }
}

// each point moves part way to the middle of its neighbours, along the surface, and is put back on it
function relax(P, T, W, X, dirOf, f) {
  const n = P.length / 3, { start, list } = neighbours(n, T), N = vertexNormals(P, T), next = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) {
    let x = 0, y = 0, z = 0; const s = start[i], e = start[i + 1];
    for (let k = s; k < e; k++) { const j = list[k] * 3; x += P[j]; y += P[j + 1]; z += P[j + 2]; }
    const c = 1 / Math.max(e - s, 1); x = x * c - P[i * 3]; y = y * c - P[i * 3 + 1]; z = z * c - P[i * 3 + 2];
    const d = x * N[i * 3] + y * N[i * 3 + 1] + z * N[i * 3 + 2];
    next[i * 3] = P[i * 3] + f * (x - d * N[i * 3]); next[i * 3 + 1] = P[i * 3 + 1] + f * (y - d * N[i * 3 + 1]); next[i * 3 + 2] = P[i * 3 + 2] + f * (z - d * N[i * 3 + 2]);
  }
  for (let i = 0; i < n; i++) {
    const w = dirOf(next[i * 3], next[i * 3 + 1], next[i * 3 + 2]);
    W[i * 3] = w[0]; W[i * 3 + 1] = w[1]; W[i * 3 + 2] = w[2];
    const p = X(w[0], w[1], w[2]); P[i * 3] = p[0]; P[i * 3 + 1] = p[1]; P[i * 3 + 2] = p[2];
  }
}

// ------------------------------------------------------------------ a cut along a level set
/** Cuts the mesh along the line where f (one value per point) passes through nought: every edge it crosses gets a point there,
 *  and the triangles are divided, so a row of points runs along the line. Returns { P, T, f } (new points appended; f is 0 on
 *  them). Values within `snap` of nought are pushed off it first, so no sliver is cut. */
export function cutLevel(P, T, f, snap = 1e-9) {
  const g = Array.from(f, v => (Math.abs(v) < snap ? (v < 0 ? -snap : snap) : v));
  const P2 = P.slice(), T2 = [], made = new Map();
  const at = (a, b) => {
    const k = edgeKey(a, b); let m = made.get(k);
    if (m === undefined) {
      const t = g[a] / (g[a] - g[b]); m = P2.length / 3;
      P2.push(P[a * 3] + (P[b * 3] - P[a * 3]) * t, P[a * 3 + 1] + (P[b * 3 + 1] - P[a * 3 + 1]) * t, P[a * 3 + 2] + (P[b * 3 + 2] - P[a * 3 + 2]) * t);
      g.push(0); made.set(k, m);
    }
    return m;
  };
  for (let i = 0; i < T.length; i += 3) {
    const v = [T[i], T[i + 1], T[i + 2]], s = v.map(q => g[q] > 0);
    if (s[0] === s[1] && s[1] === s[2]) { T2.push(v[0], v[1], v[2]); continue; }
    // the corner alone on its side: v2 after rotating
    let k = 0; for (; k < 3; k++) if (s[k] !== s[(k + 1) % 3] && s[k] !== s[(k + 2) % 3]) break;
    const v2 = v[k], v0 = v[(k + 1) % 3], v1 = v[(k + 2) % 3];
    // the boundary in order: v0, v1, p (on v1-v2), v2, q (on v2-v0)
    const p = at(v1, v2), q = at(v2, v0);
    T2.push(p, v2, q, v0, v1, p, v0, p, q);
  }
  return { P: P2, T: T2, f: g };
}

// ------------------------------------------------------------------ quadric-error reduction
class Heap {
  constructor() { this.c = []; this.k = []; }
  get size() { return this.c.length; }
  push(cost, item) {
    const c = this.c, k = this.k; let i = c.length; c.push(cost); k.push(item);
    while (i > 0) { const p = (i - 1) >> 1; if (c[p] <= cost) break; c[i] = c[p]; k[i] = k[p]; i = p; }
    c[i] = cost; k[i] = item;
  }
  pop() {
    const c = this.c, k = this.k, top = k[0], tc = c[0], lc = c.pop(), lk = k.pop(), n = c.length;
    if (n) {
      let i = 0;
      for (;;) { let m = 2 * i + 1; if (m >= n) break; if (m + 1 < n && c[m + 1] < c[m]) m++; if (c[m] >= lc) break; c[i] = c[m]; k[i] = k[m]; i = m; }
      c[i] = lc; k[i] = lk;
    }
    return [tc, top];
  }
}

/** Fewer triangles with the same shape: edges collapse cheapest first by the squared distance of the new point from the
 *  planes of the faces round it (area weighted). Flat stretches lose their triangles first; sharp edges and corners keep them.
 *  A collapse that would turn a face over, or join two parts of the surface, is skipped. Stops at `target` triangles (or when
 *  the next collapse would move the surface more than `maxError` metres). Open edges keep their place.
 *  Returns { P, T, map } (map: old point -> new point, -1 if gone). */
export function reduceMesh(Pin, Tin, { target, maxError = Infinity } = {}) {
  const n = Pin.length / 3, nt0 = Tin.length / 3;
  const P = Float64Array.from(Pin), T = Int32Array.from(Tin), alive = new Uint8Array(nt0).fill(1);
  if (target >= nt0) return { P: Array.from(P), T: Array.from(T), map: Int32Array.from({ length: n }, (_, i) => i) };
  const vt = Array.from({ length: n }, () => []);
  for (let t = 0; t < nt0; t++) for (let k = 0; k < 3; k++) vt[T[t * 3 + k]].push(t);
  const Q = new Float64Array(n * 10);
  const addPlane = (v, a, b, c, d, w) => { const q = v * 10; Q[q] += w * a * a; Q[q + 1] += w * a * b; Q[q + 2] += w * a * c; Q[q + 3] += w * a * d; Q[q + 4] += w * b * b; Q[q + 5] += w * b * c; Q[q + 6] += w * b * d; Q[q + 7] += w * c * c; Q[q + 8] += w * c * d; Q[q + 9] += w * d * d; };
  let meanArea = 0;
  for (let t = 0; t < nt0; t++) {
    const [a, b, c] = [T[t * 3], T[t * 3 + 1], T[t * 3 + 2]], nrm = triNormal(P, a, b, c), l = Math.hypot(...nrm);
    if (l <= 0) continue;
    const nx = nrm[0] / l, ny = nrm[1] / l, nz = nrm[2] / l, d = -(nx * P[a * 3] + ny * P[a * 3 + 1] + nz * P[a * 3 + 2]);
    for (const v of [a, b, c]) addPlane(v, nx, ny, nz, d, l / 2);
    meanArea += l / 2 / nt0;
  }
  // open edges: a plane through the edge, upright to its face, heavily weighted, so the outline stays where it is
  const boundary = new Uint8Array(n);
  const et = edgeTable(T);
  for (let e = 0; e < et.count; e++) {
    if (et.start[e + 1] - et.start[e] !== 1) continue;
    const a = et.lo[e], b = et.hi[e], t = et.tris[et.start[e]], nrm = triNormal(P, T[t * 3], T[t * 3 + 1], T[t * 3 + 2]);
    const ex = P[b * 3] - P[a * 3], ey = P[b * 3 + 1] - P[a * 3 + 1], ez = P[b * 3 + 2] - P[a * 3 + 2];
    let px = ey * nrm[2] - ez * nrm[1], py = ez * nrm[0] - ex * nrm[2], pz = ex * nrm[1] - ey * nrm[0]; const l = Math.hypot(px, py, pz);
    if (l <= 0) continue; px /= l; py /= l; pz /= l;
    const d = -(px * P[a * 3] + py * P[a * 3 + 1] + pz * P[a * 3 + 2]);
    addPlane(a, px, py, pz, d, meanArea * 100); addPlane(b, px, py, pz, d, meanArea * 100);
    boundary[a] = boundary[b] = 1;
  }
  const stamp = new Int32Array(n), heap = new Heap();
  const qerr = (q, x, y, z) => Q[q] * x * x + 2 * Q[q + 1] * x * y + 2 * Q[q + 2] * x * z + 2 * Q[q + 3] * x + Q[q + 4] * y * y + 2 * Q[q + 5] * y * z + 2 * Q[q + 6] * y + Q[q + 7] * z * z + 2 * Q[q + 8] * z + Q[q + 9];
  const S = new Float64Array(10);
  const best = (a, b) => {
    for (let k = 0; k < 10; k++) S[k] = Q[a * 10 + k] + Q[b * 10 + k];
    const at = (x, y, z) => S[0] * x * x + 2 * S[1] * x * y + 2 * S[2] * x * z + 2 * S[3] * x + S[4] * y * y + 2 * S[5] * y * z + 2 * S[6] * y + S[7] * z * z + 2 * S[8] * z + S[9];
    const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2], bx = P[b * 3], by = P[b * 3 + 1], bz = P[b * 3 + 2];
    const cands = [[ax, ay, az], [bx, by, bz], [(ax + bx) / 2, (ay + by) / 2, (az + bz) / 2]];
    // the point that minimises the error, if the quadric has one near the edge
    const A = S[0], B = S[1], C = S[2], D = S[4], E = S[5], F = S[7];
    const det = A * (D * F - E * E) - B * (B * F - C * E) + C * (B * E - C * D), tr = (A + D + F) / 3;
    if (Math.abs(det) > 1e-9 * tr * tr * tr) {
      const r0 = -S[3], r1 = -S[6], r2 = -S[8];
      const x = (r0 * (D * F - E * E) - B * (r1 * F - E * r2) + C * (r1 * E - D * r2)) / det;
      const y = (A * (r1 * F - E * r2) - r0 * (B * F - C * E) + C * (B * r2 - r1 * C)) / det;
      const z = (A * (D * r2 - r1 * E) - B * (B * r2 - r1 * C) + r0 * (B * E - C * D)) / det;
      const len = Math.hypot(bx - ax, by - ay, bz - az), mx = (ax + bx) / 2, my = (ay + by) / 2, mz = (az + bz) / 2;
      if (Math.hypot(x - mx, y - my, z - mz) < len) cands.push([x, y, z]);
    }
    let bc = Infinity, bp = cands[0];
    for (const c of cands) { const e = at(c[0], c[1], c[2]); if (e < bc) { bc = e; bp = c; } }
    return [Math.max(bc, 0), bp];
  };
  const pushEdge = (a, b) => { if (boundary[a] && boundary[b] && !isOpen(a, b)) return; const [c, p] = best(a, b); heap.push(c, [a, b, stamp[a], stamp[b], p[0], p[1], p[2]]); };
  const isOpen = (a, b) => { let k = 0; for (const t of vt[a]) if (alive[t] && (T[t * 3] === b || T[t * 3 + 1] === b || T[t * 3 + 2] === b)) k++; return k === 1; };
  for (let e = 0; e < et.count; e++) pushEdge(et.lo[e], et.hi[e]);
  const ring = v => { const s = new Set(); for (const t of vt[v]) if (alive[t]) for (let k = 0; k < 3; k++) { const u = T[t * 3 + k]; if (u !== v) s.add(u); } return s; };
  let live = nt0;
  const maxE2 = maxError * maxError;
  while (live > target && heap.size) {
    const [cost, [a, b, sa, sb, x, y, z]] = heap.pop();
    if (stamp[a] !== sa || stamp[b] !== sb || stamp[a] < 0 || stamp[b] < 0) continue;
    if (cost > maxE2 * 1.0 && maxError !== Infinity) break;
    // the faces on the edge, and the link condition: the points next to both a and b are exactly those faces' far corners
    const shared = [];
    for (const t of vt[a]) if (alive[t] && (T[t * 3] === b || T[t * 3 + 1] === b || T[t * 3 + 2] === b)) shared.push(t);
    if (!shared.length) continue;
    const ra = ring(a), rb = ring(b); let common = 0; for (const u of ra) if (rb.has(u)) common++;
    if (common !== shared.length) continue;
    if (ra.size + rb.size - common - 2 < 3) continue;                       // (the point left must keep three neighbours)
    // no face may turn over, or be squeezed to nothing
    let ok = true;
    for (const v of [a, b]) {
      for (const t of vt[v]) {
        if (!alive[t] || shared.includes(t)) continue;
        const c = [T[t * 3], T[t * 3 + 1], T[t * 3 + 2]], before = triNormal(P, c[0], c[1], c[2]);
        const q = c.map(u => (u === v ? -1 : u));
        const pos = k => (q[k] < 0 ? [x, y, z] : [P[q[k] * 3], P[q[k] * 3 + 1], P[q[k] * 3 + 2]]);
        const p0 = pos(0), p1 = pos(1), p2 = pos(2);
        const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2], wx = p2[0] - p0[0], wy = p2[1] - p0[1], wz = p2[2] - p0[2];
        const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx, la = Math.hypot(nx, ny, nz), lb = Math.hypot(...before);
        if (lb < 1e-14) continue;                                                // (a face of no area before: anything is better)
        if (la < 1e-14 || (nx * before[0] + ny * before[1] + nz * before[2]) / (la * lb) < 0.25) { ok = false; break; }
      }
      if (!ok) break;
    }
    if (!ok) continue;
    // collapse b into a
    for (const t of shared) { alive[t] = 0; live--; }
    for (const t of vt[b]) { if (!alive[t]) continue; for (let k = 0; k < 3; k++) if (T[t * 3 + k] === b) T[t * 3 + k] = a; vt[a].push(t); }
    vt[a] = vt[a].filter(t => alive[t]); vt[b] = [];
    P[a * 3] = x; P[a * 3 + 1] = y; P[a * 3 + 2] = z;
    for (let k = 0; k < 10; k++) Q[a * 10 + k] += Q[b * 10 + k];
    if (boundary[b]) boundary[a] = 1;
    stamp[a]++; stamp[b] = -1;
    for (const u of ring(a)) pushEdge(a, u);
  }
  const map = new Int32Array(n).fill(-1), outP = [], outT = [];
  for (let t = 0; t < nt0; t++) if (alive[t]) for (let k = 0; k < 3; k++) { const v = T[t * 3 + k]; if (map[v] < 0) { map[v] = outP.length / 3; outP.push(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]); } outT.push(map[v]); }
  return { P: outP, T: outT, map };
}

/** The enclosed volume of a closed mesh (divergence theorem). */
export function meshVolume(P, T) {
  let v = 0;
  for (let i = 0; i < T.length; i += 3) {
    const a = T[i] * 3, b = T[i + 1] * 3, c = T[i + 2] * 3;
    v += P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c]);
  }
  return v / 6;
}
