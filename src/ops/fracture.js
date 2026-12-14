// fracture: cut closed meshes into Voronoi pieces. Each piece is the mesh clipped by the planes halfway between its seed and
// the others (the nearest ones), and the cut is closed with a cap (ear clipping, so non-convex cuts work). Cut faces are
// marked inside = 1 (for shading, dust, glue). Each connected part (or each value of a prim attribute) is cut on its own.
import { Geometry } from '../geo/geometry.js';
import { meshQuery } from '../geo/query.js';
import { codeHelpers } from './code.js';
import { GEO_LIMITS, nodeMemory, overLimit, workOf, WORK_CEILING } from '../geo/limits.js';

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
// How near a plane a point must be to count as on it (m). A few float32 steps where the part is: its pieces are written as
// float32, so a crossing closer than that to a point already there would land on it (two points in one place, and
// triangles of no area between them). But never more than a thousandth of the part's own thickness (its volume over its
// area): a part only a few float32 steps thick (a pane far from the origin) would otherwise lie within it of a plane
// through it on both of its sides, be kept whole by the pieces either side, or be welded flat and lost. So the part's own
// size and position say, not its distance from the origin alone. (Never 0: a part of no volume keeps float64 steps.)
const onPlaneEps = (P, vol, area) => {
  let m = 0; for (const p of P) m = Math.max(m, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]));
  const f32 = Math.max(1e-9, m * 2 ** -21), thin = area > 0 ? Math.abs(vol) / area * 2 ** -10 : 0;
  return Math.max(Math.min(f32, thin), m * 2 ** -50, Number.MIN_VALUE);
};
// The work one fracture may do (a point tested against an ear, a triangle clipped, a step along a loop, a ray cast...): past
// it, over_limit (times the cook's own limits.work, as every budget: geo/limits.js). Far past what a real cut needs (the
// destruction example's whole cut, 8 s, is about a thirtieth of it); it stops an input that would take hours (a seed layout
// or a mesh made to be slow) in minutes. And the most one cap's ear clipping may test: past it the rest of that cap is a fan
// from one of its points, which still closes the piece and keeps its volume (a fan of a plane polygon from any of its points
// has the polygon's area), only in thinner triangles.
export const FRACTURE_WORK = 2 ** 33, EAR_WORK = 2 ** 27;

// The working arrays of one call (a cut's loops and their ear clipping, a part's weld): each call's are gone before the next
// call's are made, so mem, the node's account, holds the most one call has made, counted as each array is made (begin() at
// a call's start). A caller with no account (a test) counts them on one of its own.
function scratchOf(mem = nodeMemory(undefined, 'fracture')) {
  let now = 0, most = 0;
  return {
    begin() { now = 0; },
    alloc(Type, n, what) {
      if (!Number.isInteger(n) || n < 0) overLimit(`fracture: ${what} asks for ${n} elements`);
      now += Math.ceil(n * Type.BYTES_PER_ELEMENT / 4);
      if (now > most) { mem.reserve(now - most, what); most = now; }
      return new Type(n);
    },
  };
}

// A triangle soup: tris = [[a, b, c, inside]...] over points P (array of [x, y, z]). Clip to the side dot(n, x) <= d, and cap.
// A point within eps of the plane is on it: it stays, and it is its own crossing for the edges from it to the other side
// (a crossing a hair from it would be a second point in the same place once written as float32, with triangles of no
// area between them, and no ear of the cap could be cut past the pair).
function clip(P, tris, n, d, eps, tick = () => {}, S = scratchOf()) {
  tick(P.length + tris.length);
  const side = P.map(p => dot(n, p) - d), out = [], cut = new Map(), segs = [];
  const u = Math.abs(n[0]) < 0.9 ? cross(n, [1, 0, 0]) : cross(n, [0, 1, 0]), ul = Math.hypot(...u), U = u.map(x => x / ul), V = cross(n, U);
  const crossing = (i, j) => {   // i kept, j not: where edge i-j crosses the plane, shared by both triangles on that edge
    if (side[i] >= -eps) return i;
    const key = i < j ? `${i},${j}` : `${j},${i}`;
    let k = cut.get(key);
    if (k === undefined) { const t = side[i] / (side[i] - side[j]); k = P.length; P.push([0, 1, 2].map(c => P[i][c] + (P[j][c] - P[i][c]) * t)); side.push(0); cut.set(key, k); }
    return k;
  };
  for (const [a, b, c, ins] of tris) {
    const v = [a, b, c], keep = v.map(i => side[i] <= eps);
    const nk = keep.filter(Boolean).length;
    if (nk === 3) { out.push([a, b, c, ins]); continue; }
    if (nk === 0) continue;
    // walk the triangle's edges, keeping the kept vertices and adding where it leaves the kept side (exit) and comes back
    // (enter): a polygon of 3 or 4 points, fewer where a kept vertex on the plane is its own crossing
    const poly = []; let exit = -1, enter = -1;
    for (let k = 0; k < 3; k++) {
      const i = v[k], j = v[(k + 1) % 3];
      if (keep[k]) poly.push(i);
      if (keep[k] && !keep[(k + 1) % 3]) poly.push(exit = crossing(i, j));
      else if (!keep[k] && keep[(k + 1) % 3]) poly.push(enter = crossing(j, i));
    }
    const q = poly.filter((x, k) => x !== poly[(k + poly.length - 1) % poly.length]);
    for (let k = 1; k + 1 < q.length; k++) out.push([q[0], q[k], q[k + 1], ins]);
    // the cut edge runs exit -> enter around this polygon; the cap shares it the other way (enter -> exit), which keeps the
    // surface closed and the cap facing out of the kept side (none where the triangle only touches the plane at a point)
    if (exit !== enter) segs.push([enter, exit]);
  }
  // cap: chain the segments into loops (capLoops) and triangulate each (ear clipping in the plane)
  const loops = capLoops(segs, P, U, V, tick, S);
  for (const loop of loops) {
    if (loop.length < 3) continue;
    // 2D coordinates; ear clipping (the loop is counter-clockwise seen from +n when the cap faces +n)
    const q = loop.map(i => [dot(P[i], U), dot(P[i], V)]);
    let area = 0; for (let i = 0; i < q.length; i++) { const a = q[i], b = q[(i + 1) % q.length]; area += a[0] * b[1] - b[0] * a[1]; }
    const idx = loop.map((_, i) => i); if (area < 0) idx.reverse();
    const emit = ([ia, ib, ic]) => out.push(area < 0 ? [loop[ia], loop[ic], loop[ib], 1] : [loop[ia], loop[ib], loop[ic], 1]);
    // as it always was, the first ear from the start of the loop each time; where that stalls (what is left has no ear) or
    // cuts an ear of no area (its middle point within eps of the line through the other two: a cap edge with many points
    // along it leaves such slivers at the end), again, taking the best-shaped ear each time, which leaves none
    // (a cap of so many points that the first ear clipping ran out of its work, EAR_WORK, goes straight to the fan below:
    // the others would run out too)
    const first = earClip(q, idx, 1e-14, false, 0, tick, S), clean = !first.rest && first.tris.every(t => !flatQ(q, t, eps));
    const second = clean || first.over ? first : earClip(q, idx, eps, true, eps, tick, S);
    for (const t of second.tris) emit(t);
    // where that stalls too (a thin spike of the cap, all of whose ears are thinner than eps), the best ears of any area; then,
    // with no ear at all (every point left on one line), a fan, which keeps the cap closed
    const third = second.rest && !second.over ? earClip(q, second.rest, 1e-14, true, 0, tick, S) : null;
    for (const t of third?.tris ?? []) emit(t);
    const rest = third ? third.rest : second.rest;
    if (rest) for (let i = 1; i + 1 < rest.length; i++) emit([rest[0], rest[i], rest[i + 1]]);
  }
  return out;
}

// The cap's loops: the cut's segments ([from, to] point indices, the cap's way round) chained into closed loops of point
// indices, P the points and U, V the plane's axes (to turn by at a point the cut passes through twice). Exported for the
// tests.
export function capLoops(segs, P, U, V, tick = () => {}, S = scratchOf()) {
  S.begin();
  const from = new Map(); segs.forEach(([s], k) => { const l = from.get(s); if (l) l.push(k); else from.set(s, [k]); });
  // the segment after segment k: the only one leaving its end, or where the cut passes through a point twice (a point on the
  // plane where two parts of the cut touch), the one turning furthest left, which keeps each loop to its own side
  // (where many leave one point, by their angles sorted once there: a binary search for the largest angle below the way
  // back, the first of its equals, which is the least turn; the same choice, without a look at each one each time)
  const sorted = new Map();
  const byAngle = (e, l) => {
    let o = sorted.get(e);
    if (o) return o;
    tick(l.length * 16);
    const a = l.map(m => { const w = sub(P[segs[m][1]], P[e]); return Math.atan2(dot(w, V), dot(w, U)); });
    const order = l.map((_, i) => i).sort((x, y) => a[x] - a[y] || x - y), A = order.map(i => a[i]), firstOf = S.alloc(Int32Array, A.length, "a cut point's segments by angle");
    for (let i = 1; i < A.length; i++) firstOf[i] = A[i] === A[i - 1] ? firstOf[i - 1] : i;
    sorted.set(e, o = { A, M: order.map(i => l[i]), firstOf });
    return o;
  };
  const after = k => {
    const [s, e] = segs[k], l = from.get(e);
    if (!l || l.length === 1) return l ? l[0] : -1;
    const back = Math.atan2(dot(sub(P[s], P[e]), V), dot(sub(P[s], P[e]), U));
    if (l.length > 64) {
      const { A, M, firstOf } = byAngle(e, l), n = A.length;
      let lo = 0, hi = n; while (lo < hi) { const mid = (lo + hi) >> 1; if (A[mid] < back) lo = mid + 1; else hi = mid; }
      tick(32);
      const j = lo > 0 ? lo - 1 : A[n - 1] > back ? n - 1 : -1;
      return j < 0 ? l[0] : M[firstOf[j]];
    }
    tick(l.length);
    let best = -1, bestTurn = Infinity;
    for (const m of l) {
      const w = sub(P[segs[m][1]], P[e]), turn = (((back - Math.atan2(dot(w, V), dot(w, U))) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI;
      if (turn < bestTurn) { bestTurn = turn; best = m; }
    }
    return best;
  };
  // the loops: by that rule; or, should it leave a segment out (segments along one line, which have no left), by taking any
  // unused segment at each point (each point's in turn), and the loop's own first segment when none is left there. That
  // closes every loop of a closed cut (every point of it has as many segments in as out), however its loops touch: a loop
  // is never dropped for meeting another at a point. A path that does not close (where the mesh itself is not closed) is
  // left uncapped, and the loops that do close are capped all the same.
  const chain = (next, strict) => {
    const used = S.alloc(Uint8Array, segs.length, "a cut's segments used"), loops = [];
    for (let first = 0; first < segs.length; first++) {
      if (used[first]) continue;
      const loop = []; let k = first;
      while (k >= 0 && !used[k]) { used[k] = 1; loop.push(segs[k][0]); k = next(k, used, first); }
      tick(loop.length);
      if (k !== first) { if (strict) return null; continue; }
      loops.push(loop);
    }
    return loops;
  };
  const cursor = new Map();
  const anyUnused = (k, used, first) => {
    const e = segs[k][1], l = from.get(e);
    if (!l) return -1;
    let c = cursor.get(e) ?? 0;
    while (c < l.length && used[l[c]]) c++;
    cursor.set(e, c);
    return c < l.length ? l[c] : segs[first][0] === e ? first : -1;
  };
  return chain(after, true) ?? chain(anyUnused, false);
}

// Ear clipping of a counter-clockwise loop q (2D points) in the order idx: { tris: [[ia, ib, ic]...], rest: what is left
// when no ear can be cut, else null }. An ear: convex by more than tol (best: tol times its base, a height), and holding no
// other point (on its edges counts; within band of them too, unless within band of one of its corners: a second point in
// the same place). best: each time the ear with the largest area for its longest edge (from those still known to be ears;
// when none is, every point is looked at again), else the first one from the start of the loop. At most EAR_WORK points
// tested (and looked at for the best), then what is left is the rest (over: true); tick: the fracture's own count of its work.
function earClip(q, idx, tol, best, band = 0, tick = () => {}, S = scratchOf()) {
  S.begin();
  const n = idx.length, prev = S.alloc(Int32Array, n, "a cap loop's links"), next = S.alloc(Int32Array, n, "a cap loop's links");
  for (let i = 0; i < n; i++) { prev[i] = (i + n - 1) % n; next[i] = (i + 1) % n; }
  const tris = [];
  let left = n, head = 0, spent = 0;
  const quality = i => {
    if (++spent > EAR_WORK) return -1;
    const ia = idx[prev[i]], ib = idx[i], ic = idx[next[i]], a = q[ia], b = q[ib], c = q[ic];
    const cr = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (cr <= (best ? tol * Math.hypot(c[0] - a[0], c[1] - a[1]) : tol)) return -1;
    spent += left;
    const e1 = -band * Math.hypot(b[0] - a[0], b[1] - a[1]), e2 = -band * Math.hypot(c[0] - b[0], c[1] - b[1]), e3 = -band * Math.hypot(a[0] - c[0], a[1] - c[1]);
    for (let j = next[next[i]]; j !== prev[i]; j = next[j]) { const p = q[idx[j]];
      const d1 = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]), d2 = (c[0] - b[0]) * (p[1] - b[1]) - (c[1] - b[1]) * (p[0] - b[0]), d3 = (a[0] - c[0]) * (p[1] - c[1]) - (a[1] - c[1]) * (p[0] - c[0]);
      if (d1 >= e1 && d2 >= e2 && d3 >= e3 && !(band && [a, b, c].some(v => Math.hypot(p[0] - v[0], p[1] - v[1]) <= band))) return -1; }
    return cr / Math.max((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2, (c[0] - b[0]) ** 2 + (c[1] - b[1]) ** 2, (a[0] - c[0]) ** 2 + (a[1] - c[1]) ** 2);
  };
  let Q = null;
  if (best) { Q = S.alloc(Float64Array, n, "a cap loop's ears"); for (let i = 0; i < n; i++) Q[i] = quality(i); }
  const cut = i => {
    tris.push([idx[prev[i]], idx[i], idx[next[i]]]);
    left--; const p = prev[i], x = next[i]; next[p] = x; prev[x] = p;
    if (head === i) head = x;
    if (Q) { Q[p] = quality(p); Q[x] = quality(x); }
  };
  while (left > 3 && spent <= EAR_WORK) {
    let at = -1;
    if (best) {
      for (let pass = 0; pass < 2 && at < 0; pass++) {
        spent += left;
        if (pass) for (let i = head, k = 0; k < left; i = next[i], k++) Q[i] = quality(i);
        let top = 0; for (let i = head, k = 0; k < left; i = next[i], k++) if (Q[i] > top) { top = Q[i]; at = i; }
      }
    } else for (let i = head, k = 0; k < left && at < 0; i = next[i], k++) if (quality(i) >= 0) at = i;
    if (at < 0) break;
    cut(at);
  }
  tick(spent);
  const order = [], over = spent > EAR_WORK; for (let i = head, k = 0; k < left; i = next[i], k++) order.push(idx[i]);
  if (left === 3) {   // the last triangle: an ear of no area here means the loop had none to give
    const [ia, ib, ic] = order, a = q[ia], b = q[ib], c = q[ic], cr = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (!best || cr > tol * Math.hypot(c[0] - a[0], c[1] - a[1])) { tris.push(order); return { tris, rest: null, over }; }
  }
  return { tris, rest: order, over };
}
// a triangle of q whose middle point is within eps of the line through the other two
const flatQ = (q, [ia, ib, ic], eps) => { const a = q[ia], b = q[ib], c = q[ic]; return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) <= eps * Math.max(Math.hypot(c[0] - a[0], c[1] - a[1]), Math.hypot(b[0] - a[0], b[1] - a[1]), Math.hypot(c[0] - b[0], c[1] - b[1])); };

// The centre of the bounds of the points the triangles use
const centreOf = (P, tris) => {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const t of tris) for (let k = 0; k < 3; k++) { const p = P[t[k]]; for (let c = 0; c < 3; c++) { if (p[c] < lo[c]) lo[c] = p[c]; if (p[c] > hi[c]) hi[c] = p[c]; } }
  return lo.map((v, c) => (v + hi[c]) / 2);
};
// The signed volume of triangles over points P and their centre of volume, as tetrahedra from a point o near them (the
// centre of their bounds unless given), each one's from the triangle's own edges: dot(a - o, (b - a) x (c - a)) / 6, taken
// at the corner between its two shortest edges (the same for any corner, but a sliver's two long edges, nearly parallel,
// would lose their product's digits). Each term is then about the size of the triangle times its distance from o, and
// they sum to the volume with little lost. About a point far from them (the origin, a corner of a long part) each term
// would be the size of that distance cubed, cancelling to a volume far smaller: a thin pane, or a piece at the far end of
// a long part, would keep few of its digits (and an open mesh's volume is the cone from o to its opening).
// { volume, centre } (the centre o when there is no volume).
function volumeAndCentre(P, tris, o = centreOf(P, tris)) {
  let v = 0, cx = 0, cy = 0, cz = 0;
  for (const [a, b, c] of tris) {
    const A = P[a], B = P[b], C = P[c], ab = sub(B, A), bc = sub(C, B), ca = sub(A, C);
    const lab = dot(ab, ab), lbc = dot(bc, bc), lca = dot(ca, ca);
    // (the corner opposite the longest edge: (b - a) x (c - a) = (c - b) x (a - b) = (a - c) x (b - c))
    const w = (lbc >= lab && lbc >= lca ? dot(sub(A, o), cross(ab, sub(C, A))) : lca >= lab ? dot(sub(B, o), cross(bc, sub(A, B))) : dot(sub(C, o), cross(ca, sub(B, C)))) / 6;
    const pa = sub(A, o), pb = sub(B, o), pc = sub(C, o);
    // (the tetrahedron's centre is the mean of its four corners, o the fourth)
    v += w; cx += w * (pa[0] + pb[0] + pc[0]) / 4; cy += w * (pa[1] + pb[1] + pc[1]) / 4; cz += w * (pa[2] + pb[2] + pc[2]) / 4;
  }
  return { volume: v, centre: v ? [o[0] + cx / v, o[1] + cy / v, o[2] + cz / v] : o.slice() };
}
const volumeOf = (P, tris) => (tris.length ? volumeAndCentre(P, tris).volume : 0);
// closed: every edge used once each way (an open mesh has no inside to turn outward)
const isClosed = tris => {
  const e = new Map(), k = (a, b) => `${a},${b}`;
  for (const [a, b, c] of tris) for (const [u, v] of [[a, b], [b, c], [c, a]]) { const key = k(u, v); if (e.has(key)) return false; e.set(key, 1); }
  for (const key of e.keys()) { const [u, v] = key.split(','); if (!e.has(k(v, u))) return false; }
  return true;
};
const areaOf = (P, tris) => tris.reduce((s, [a, b, c]) => s + Math.hypot(...cross(sub(P[b], P[a]), sub(P[c], P[a]))) / 2, 0);
// The most seed points inside one part (count's largest)
const MAX_SEEDS = 5000;
// The seed points given, sorted once for every part: one where several are in one place (they have no plane between them),
// the first of them; and in a grid of cells over their bounds (about four seeds a cell), each cell's seeds in their order.
// Q: their positions (x, y, z each), n of them; alloc: the node's typed arrays (ctx.alloc); tick: the fracture's work.
// Returns within(lo, hi): the seeds inside those bounds (on them counts), in their order, from the cells the bounds touch
// only: each part looks at the seeds near it, not at every seed, and a seed repeated many times is looked at once.
export function seedGrid(Q, n, alloc = nodeMemory(undefined, 'fracture').alloc, tick = () => {}) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) { const v = Q[i * 3 + c]; if (v < lo[c]) lo[c] = v; if (v > hi[c]) hi[c] = v; }
  // (cells of one size on every axis, as many as a quarter of the seeds; one across an axis the seeds do not spread along)
  const ext = lo.map((v, c) => hi[c] - v), span = Math.max(...ext);
  const size = span > 0 ? Math.max(span / 1024, Math.cbrt(ext.reduce((m, e) => m * Math.max(e, span / 1024), 1) / Math.max(1, n / 4))) : 1;
  const G = ext.map(e => Math.min(1024, Math.max(1, Math.ceil(e / size))));
  const axis = (v, c) => Math.min(G[c] - 1, Math.max(0, Math.floor((v - lo[c]) / size)));
  const cells = G[0] * G[1] * G[2], cellOf = alloc(Int32Array, n, "the seed points' cells"), start = alloc(Int32Array, cells + 1, "the seed points' grid");
  for (let i = 0; i < n; i++) { const k = axis(Q[i * 3], 0) + G[0] * (axis(Q[i * 3 + 1], 1) + G[1] * axis(Q[i * 3 + 2], 2)); cellOf[i] = k; start[k + 1]++; }
  for (let k = 0; k < cells; k++) start[k + 1] += start[k];
  const list = alloc(Int32Array, n, 'the seed points by cell'), fill = alloc(Int32Array, cells, "the seed points' grid, as it fills");
  fill.set(start.subarray(0, cells));
  for (let i = 0; i < n; i++) list[fill[cellOf[i]]++] = i;
  tick(4 * n + cells);
  // one seed of several in one place: in each cell, sorted by position and then by order, the first of each run of equals
  // kept (a cell's sort counts its comparisons); the cells' lists closed up over the rest, still in order
  const same = (i, j) => Q[i * 3] === Q[j * 3] && Q[i * 3 + 1] === Q[j * 3 + 1] && Q[i * 3 + 2] === Q[j * 3 + 2];
  const keep = alloc(Uint8Array, n, 'the seed points kept');
  // (a cell's seeds sorted in a plain array, one cell at a time: as many as the fullest cell holds, counted once)
  let most = 0; for (let k = 0; k < cells; k++) most = Math.max(most, start[k + 1] - start[k]);
  const s = alloc(Array, most > 1 ? most : 0, "a cell's seed points, sorted");
  for (let k = 0, m = 0; k < cells; k++) {
    const a = start[k], b = start[k + 1];
    if (b - a > 1) {
      s.length = 0; for (let q = a; q < b; q++) s.push(list[q]);
      s.sort((i, j) => Q[i * 3] - Q[j * 3] || Q[i * 3 + 1] - Q[j * 3 + 1] || Q[i * 3 + 2] - Q[j * 3 + 2] || i - j);
      tick((b - a) * Math.ceil(Math.log2(b - a) + 1));
      for (let q = 0; q < s.length; q++) if (!q || !same(s[q], s[q - 1])) keep[s[q]] = 1;
    } else if (b > a) keep[list[a]] = 1;
    start[k] = m;
    for (let q = a; q < b; q++) if (keep[list[q]]) list[m++] = list[q];
    if (k + 1 === cells) start[k + 1] = m;
  }
  return {
    within(plo, phi) {
      const out = [], c0 = plo.map((v, c) => axis(v, c)), c1 = phi.map((v, c) => axis(v, c));
      let looked = 0;
      // (bounds outside the seeds' own touch no cell)
      if (plo.some((v, c) => v > hi[c]) || phi.some((v, c) => v < lo[c])) { tick(1); return out; }
      for (let z = c0[2]; z <= c1[2]; z++) for (let y = c0[1]; y <= c1[1]; y++) for (let x = c0[0]; x <= c1[0]; x++) {
        const k = x + G[0] * (y + G[1] * z);
        looked += 1 + start[k + 1] - start[k];
        for (let q = start[k]; q < start[k + 1]; q++) {
          const i = list[q], X = Q[i * 3], Y = Q[i * 3 + 1], Z = Q[i * 3 + 2];
          if (X >= plo[0] && X <= phi[0] && Y >= plo[1] && Y <= phi[1] && Z >= plo[2] && Z <= phi[2]) out.push(i);
        }
      }
      tick(looked + out.length * Math.ceil(Math.log2(out.length + 1)));
      return out.sort((a, b) => a - b);
    },
  };
}
// A typed array the pieces grow into (doubling): 4 bytes a number where a plain array takes 8, and more for a triangle's own
// array, so the pieces' memory stays near the output's own while the node's limits are checked as each piece is added. Each
// time it grows, what it grows by is counted on mem, the node's account, first (the array it leaves is dropped)
function grown(Type, mem) {
  let a = new Type(1024), n = 0;
  return {
    push(...v) { if (n + v.length > a.length) { const m = Math.max(a.length * 2, n + v.length); mem.reserve((m - a.length) * Type.BYTES_PER_ELEMENT / 4, "the pieces' arrays as they grow"); const b = new Type(m); b.set(a); a = b; } for (const x of v) a[n++] = x; },
    get length() { return n; },
    array: () => a.slice(0, n),
  };
}

// A triangle with no area to speak of: its height over its longest edge is within eps.
const flat = (P, a, b, c, eps) => {
  const ab = sub(P[b], P[a]), ac = sub(P[c], P[a]), bc = sub(P[c], P[b]);
  return Math.hypot(...cross(ab, ac)) <= eps * Math.max(Math.hypot(...ab), Math.hypot(...ac), Math.hypot(...bc));
};
// Each polygon as a fan from its first point (as every op triangulates), or, where that fan has a triangle of no area (a
// point in the middle of a straight run of edges next to the first, as a boolean or a bevel leaves them), from the first
// point that gives none. (At most 32 n + 1024 triangles looked at, else null: a polygon made so that every start fails
// late, or one through the same point many times, would take n^2.)
function fanOf(P, poly, eps, tick = () => {}) {
  const n = poly.length;
  let work = 32 * n + 1024;
  for (let s = 0; s < n; s++) {
    let ok = true;
    for (let k = 1; k + 1 < n && ok; k++) { if (--work < 0) { tick(32 * n + 1024); return null; } ok = !flat(P, poly[s], poly[(s + k) % n], poly[(s + k + 1) % n], eps); }
    if (ok) { tick(32 * n + 1024 - work); const t = []; for (let k = 1; k + 1 < n; k++) t.push([poly[s], poly[(s + k) % n], poly[(s + k + 1) % n], 0]); return t; }
  }
  tick(32 * n + 1024 - work);
  return null;
}

// A part made sound to cut, or null when it already is (it is cut as it came) or could not be made so (likewise). Meshes
// with points in one place (an edge of no length) and faces of no area (every point on one line) are closed by their
// indices, but every such face the planes cut turns into two crossings in one place, which no ear of the cap can be cut
// past; the cap falls back to a fan with more triangles of no area, and every later plane makes it worse. So, before
// cutting: points within eps of each other become one; polygons are triangulated without triangles of no area where they
// can be; a triangle of no area left (three points on a line) goes, the triangle across its long edge split at its middle
// point instead; two triangles on the same three points facing opposite ways (a fin) go. The result is used only if it is
// still closed with every edge between two triangles, holds anything, and has the volume it had (within a thousandth: a
// part welded flat, or a thin one whose faces were welded together, is cut as it came instead). Its work is bounded: the
// splits are no more than the triangles there were at first (a mesh made so that each split makes more triangles of no
// area, and each of those more, is cut as it came), so each of the 20 passes looks at no more than twice as many.
function soundPart(P, polys, eps, vol, tick = () => {}, S = scratchOf()) {
  S.begin();
  // points within eps of each other: one
  const rep = S.alloc(Int32Array, P.length, "a part's points welded"), grid = new Map(), cell = p => p.map(x => Math.floor(x / eps));
  let welded = 0;
  P.forEach((p, i) => {
    const [x, y, z] = cell(p); let r = -1;
    for (let a = x - 1; a <= x + 1 && r < 0; a++) for (let b = y - 1; b <= y + 1 && r < 0; b++) for (let c = z - 1; c <= z + 1 && r < 0; c++) for (const j of grid.get(`${a},${b},${c}`) ?? []) if (Math.hypot(...sub(P[j], p)) <= eps) { r = j; break; }
    if (r >= 0) { rep[i] = r; welded++; } else { rep[i] = i; const k = `${x},${y},${z}`, l = grid.get(k); if (l) l.push(i); else grid.set(k, [i]); }
  });
  let changed = welded > 0;
  const tris = [];
  for (const poly0 of polys) {
    const m = poly0.map(i => rep[i]), poly = m.filter((x, k) => x !== m[(k + m.length - 1) % m.length]);
    if (poly.length !== poly0.length) changed = true;
    if (poly.length < 3) continue;
    if (poly.length === 3) { tris.push([...poly, 0]); continue; }
    const f = fanOf(P, poly, eps, tick);
    if (f && f[0][0] !== poly[0]) changed = true;
    for (let k = 1; !f && k + 1 < poly.length; k++) tris.push([poly[0], poly[k], poly[k + 1], 0]);
    if (f) tris.push(...f);
  }
  // triangles of no area left, and fins
  const edge = new Map(), ek = (a, b) => `${a},${b}`, alive = tris.map(() => true);
  const link = t => { const [a, b, c] = tris[t]; for (const [u, v] of [[a, b], [b, c], [c, a]]) edge.set(ek(u, v), t); };
  const unlink = t => { const [a, b, c] = tris[t]; for (const [u, v] of [[a, b], [b, c], [c, a]]) if (edge.get(ek(u, v)) === t) edge.delete(ek(u, v)); };
  tris.forEach((t, i) => { if (t[0] === t[1] || t[1] === t[2] || t[2] === t[0]) { alive[i] = false; changed = true; } else link(i); });
  // (a pass goes on to the triangles its splits add, as they come; the splits, no more than the triangles there were at
  // first, bound it)
  let splits = 0;
  const maxSplits = tris.length + 64;
  for (let pass = 0; pass < 20; pass++) {
    let fixed = 0;
    tick(tris.length);
    for (let t = 0; t < tris.length; t++) {
      if (!alive[t]) continue;
      const [a, b, c] = tris[t];
      // a fin: the same three points the other way round
      const o = edge.get(ek(b, a));
      if (o !== undefined && o !== t && alive[o] && tris[o].slice(0, 3).includes(c)) { unlink(t); unlink(o); alive[t] = alive[o] = false; fixed++; continue; }
      if (!flat(P, a, b, c, eps)) continue;
      // its middle point m (between the other two, x -> y in its own order), and the triangle across x -> y
      const v = [a, b, c], len = k => Math.hypot(...sub(P[v[(k + 1) % 3]], P[v[k]]));
      const k = [0, 1, 2].reduce((best, q) => (len(q) > len(best) ? q : best), 0), x = v[k], y = v[(k + 1) % 3], mid = v[(k + 2) % 3];
      const nb = edge.get(ek(y, x));
      if (nb === undefined || !alive[nb]) continue;
      const w = tris[nb], r = w.indexOf(y), z = w[(r + 2) % 3];
      if (w[(r + 1) % 3] !== x || z === mid) continue;
      if (++splits > maxSplits) return null;
      unlink(t); unlink(nb); alive[t] = false;
      tris[nb] = [y, mid, z, 0]; link(nb);
      tris.push([mid, x, z, 0]); alive.push(true); link(tris.length - 1);
      fixed++;
    }
    if (!fixed) break;
    changed = true;
  }
  if (!changed) return null;
  // still closed, every edge between exactly two triangles facing the same way
  const out = tris.filter((_, i) => alive[i]), seen = new Map();
  if (!out.length) return null;
  for (const [a, b, c] of out) for (const [u, v] of [[a, b], [b, c], [c, a]]) { const kk = ek(u, v); if (seen.has(kk)) return null; seen.set(kk, 1); }
  for (const kk of seen.keys()) { const [u, v] = kk.split(','); if (!seen.has(ek(v, u))) return null; }
  // the points the triangles use, in their old order
  const used = S.alloc(Int32Array, P.length, "a part's points used").fill(-1), Q = [];
  for (const t of out) for (let q = 0; q < 3; q++) if (used[t[q]] < 0) used[t[q]] = 1;
  P.forEach((p, i) => { if (used[i] > 0) { used[i] = Q.length; Q.push(p); } });
  const T = out.map(t => [used[t[0]], used[t[1]], used[t[2]], 0]);
  const vQ = volumeOf(Q, T);
  if (!(Math.abs(vQ) > 0 && Math.abs(vQ - vol) <= Math.abs(vol) * 2 ** -10)) return null;
  return { P: Q, tris: T, welded };
}

const fracture = {
  name: 'fracture', version: 1, category: 'modify',
  summary: 'Cut closed meshes into Voronoi pieces (stone, concrete, glass, ice): each piece is the part of the mesh nearer its seed point than any other, closed with caps marked inside = 1. Each part is cut on its own.',
  inputs: { min: 1, max: 2, doc: 'A closed mesh; optionally seed points (else count random seeds inside each part).' },
  settings: {
    count: { type: 'int', default: 10, min: 1, max: 5000, doc: 'Seeds per part, scattered inside it (when no seed points are given).' },
    seed: { type: 'int', default: 0 },
    by: { type: 'string', default: '', doc: 'A prim attribute that says which polygons belong together (cut separately); empty: connected parts.' },
    neighbours: { type: 'int', default: 24, min: 1, max: 500, doc: 'How many of the nearest other seeds bound each piece (more is exact for odd layouts, slower).' },
  },
  reads: ['P', 'closed polygons', 'by attribute?'], writes: ['P', 'prim piece (i32)', 'prim inside (i32: 1 on cut faces)', 'prim part (i32)', 'point centre (f32x3: the piece\'s centre of volume)', 'detail.fracture'],
  example: "g.fracture('rubble', wall, { count: 40, seed: 3 })",
  pitfalls: ['The mesh must be closed (watertight): the volume test that places seeds and the caps both need an inside.', 'A cut through a hollow (a ring, a cup) closes each loop of the cut separately; a loop inside another (a hole in the cut) is not supported.', 'Points and seeds must be finite numbers (a NaN or an infinity is refused); at most 5000 seed points inside each part.', 'A part only a few float32 steps thick where it is (a millimetre pane kilometres from the origin) is cut, but its pieces are written as float32: they may have points in one place there.'],
  cook(ctx, [src, seeds], s) {
    const g = src;
    if (!g.primCount) ctx.fail('no_polygons', 'fracture needs a closed mesh.');
    // what the pieces may hold (the node's limits), checked as each piece is added; and the work it may do
    // (a loop guard that counts its work in units: points tested, triangles clipped, steps along a cut, a ray cast 16)
    const L = ctx.limits ?? GEO_LIMITS, budget = FRACTURE_WORK * workOf(ctx.limits);
    let work = 0;
    const tick = (k = 1) => { if ((work += k) > budget) overLimit(`fracture: more than ${budget} units of work (points tested, triangles clipped, steps along the cuts, rays cast)`, `Fewer seeds or neighbours, or a simpler mesh: one made of fewer triangles, or without thousands of them meeting at one point; or raise every budget for this cook from a script: cook(g, { limits: { work: N } }), at most ${WORK_CEILING}.`); };
    // the parts: by attribute, or connected components of the polygons
    const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'fracture'), scratch = scratchOf(mem);
    const np = g.primCount, partOf = mem.alloc(Int32Array, np, "the prims' parts");
    if (s.by) {
      if (!g.prims.has(s.by)) ctx.fail('missing_attribute', `There is no prim attribute '${s.by}'.`);
      const a = g.prims.data(s.by), ids = new Map(); for (let p = 0; p < np; p++) { const k = a[p]; if (!ids.has(k)) ids.set(k, ids.size); partOf[p] = ids.get(k); }
    } else {
      const par = mem.alloc(Int32Array, g.pointCount, "the points' parents"), find = i => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
      for (let i = 0; i < g.pointCount; i++) par[i] = i;
      for (let p = 0; p < np; p++) { const a = find(g.vertPoint[g.primStart[p]]); for (let k = g.primStart[p] + 1; k < g.primStart[p + 1]; k++) { const b = find(g.vertPoint[k]); if (a !== b) par[b] = a; } }
      const ids = new Map(); for (let p = 0; p < np; p++) { const r = find(g.vertPoint[g.primStart[p]]); if (!ids.has(r)) ids.set(r, ids.size); partOf[p] = ids.get(r); }
    }
    const nparts = partOf.reduce((m, v) => (v > m ? v : m), -1) + 1,   // (not Math.max(...): a big mesh overflows the stack)
     Pin = g.P, { randf } = codeHelpers(s.seed);
    const outP = grown(Float32Array, mem), outT = grown(Uint32Array, mem), piece = grown(Int32Array, mem), inside = grown(Int32Array, mem), part = grown(Int32Array, mem), centres = grown(Float32Array, mem);
    const added = () => {
      const np = outP.length / 3, nt = outT.length / 3;
      if (np > L.points) overLimit(`fracture's pieces have ${np} points, more than the ${L.points} a node may have (GEO_LIMITS.points)`, 'Fewer seeds, or a simpler mesh.');
      if (nt > L.prims || nt * 3 > L.vertices) overLimit(`fracture's pieces have ${nt} triangles, more than the ${Math.min(L.prims, Math.floor(L.vertices / 3))} a node may have (GEO_LIMITS.prims, vertices)`, 'Fewer seeds, or a simpler mesh.');
    };
    // (seed points: finite, or a NaN would be dropped without a word)
    if (seeds?.pointCount) for (let i = 0; i < seeds.pointCount * 3; i++) if (!Number.isFinite(seeds.P[i])) ctx.fail('bad_input', `Seed point ${Math.floor(i / 3)} has the coordinate ${seeds.P[i]}: seed points must be finite.`);
    // (and sorted once into cells for every part: seedGrid)
    const grid = seeds?.pointCount ? seedGrid(seeds.P, seeds.pointCount, mem.alloc, tick) : null;
    let volIn = 0, volOut = 0, pieces = 0, empty = 0, mended = 0;
    // (each part's closed polygons, in their order, found in one pass: not a look at every polygon for each part)
    const byPart = mem.alloc(Array, nparts, "the parts' polygons"); for (let k = 0; k < nparts; k++) byPart[k] = [];
    for (let p = 0; p < np; p++) if (g.primClosed[p]) byPart[partOf[p]].push(p);
    tick(np + nparts);
    for (let pi = 0; pi < nparts; pi++) {
      // this part's triangles over its own point list
      const map = new Map(), polys = [];
      let P = [], tris = [];
      const at = i => {
        let k = map.get(i);
        if (k === undefined) {
          k = P.length; map.set(i, k); P.push([Pin[i * 3], Pin[i * 3 + 1], Pin[i * 3 + 2]]);
          if (!P[k].every(Number.isFinite)) ctx.fail('bad_input', `Point ${i} is at (${P[k].join(', ')}): fracture needs finite coordinates (a NaN or an infinity would drop every triangle near it without a word).`, { hint: 'Find where the mesh got it (a division by zero, a loaded file), or remove the point.' });
        }
        return k;
      };
      for (const p of byPart[pi]) { const a = g.primStart[p], b = g.primStart[p + 1], poly = []; for (let k = a; k < b; k++) poly.push(at(g.vertPoint[k])); polys.push(poly); for (let k = 1; k + 1 < poly.length; k++) tris.push([poly[0], poly[k], poly[k + 1], 0]); }
      if (!tris.length) continue;
      tick(P.length + tris.length);
      const vol = volumeOf(P, tris); volIn += Math.abs(vol);
      const eps = onPlaneEps(P, vol, areaOf(P, tris)), sound = soundPart(P, polys, eps, vol, tick, scratch);
      if (sound) { P = sound.P; tris = sound.tris; mended++; }
      // wound inward: turn it outward (a part still open after mending has no inside: as it came)
      if (vol < 0 && (sound || isClosed(tris))) for (const t of tris) { const x = t[1]; t[1] = t[2]; t[2] = x; }
      // seeds: given points inside this part, or random ones inside it (ray parity against its triangles)
      // (not Math.min(...): a part of many points overflows the stack)
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (const p of P) for (let c = 0; c < 3; c++) { if (p[c] < lo[c]) lo[c] = p[c]; if (p[c] > hi[c]) hi[c] = p[c]; }
      const partGeo = Geometry.fromPositions(Float32Array.from(P.flat())); partGeo.setPolys(tris.map(t => t.slice(0, 3)));
      const mq = meshQuery(partGeo);
      // (each ray cast counted: a point under many layers of the part casts one for each, up to 64)
      const isInside = (x, y, z) => { let n = 0, oy = y; for (let t = 0; t < 64; t++) { tick(16); const h = mq.intersect(x, oy, z, 0, (hi[1] - lo[1]) * 4 + 1, 0); if (!h) break; n++; oy = h.y + 1e-7; } return n % 2 === 1; };
      let S = [];
      if (grid) {
        const Q = seeds.P;
        // (the seeds inside its bounds, from the grid's cells near it, before a ray is cast, each place once; as many as count
        // may ask for, and the search stops at the first one past that: each piece is clipped by its nearest neighbours, found
        // among them all)
        for (const i of grid.within(lo, hi)) {
          const x = Q[i * 3], y = Q[i * 3 + 1], z = Q[i * 3 + 2];
          if (!isInside(x, y, z)) continue;
          S.push([x, y, z]);
          if (S.length > MAX_SEEDS) ctx.fail('too_big', `More than ${MAX_SEEDS} seed points inside part ${pi}; at most ${MAX_SEEDS} a part (count's largest).`, { hint: 'Give fewer seed points, or split the part.' });
        }
      }
      else for (let k = 0; k < s.count * 400 && S.length < s.count; k++) { const q = [0, 1, 2].map(c => lo[c] + (hi[c] - lo[c]) * randf(pi * 7919 + k * 3 + c + 0.5)); if (isInside(...q)) S.push(q); }
      if (S.length < 2) {   // one piece: the part itself
        const base = outP.length / 3; P.forEach(p => outP.push(...p)); for (const t of tris) { outT.push(base + t[0], base + t[1], base + t[2]); piece.push(pieces); inside.push(0); part.push(pi); }
        // (its volume and centre about the centre of its bounds)
        const { volume: cw, centre: c } = volumeAndCentre(P, tris, lo.map((v, q) => (v + hi[q]) / 2));
        for (let k = 0; k < P.length; k++) centres.push(...c);
        volOut += Math.abs(cw); pieces++; added(); continue;
      }
      for (let i = 0; i < S.length; i++) {
        tick(S.length * 16 + P.length + tris.length);
        const near = S.map((q, j) => [j, (q[0] - S[i][0]) ** 2 + (q[1] - S[i][1]) ** 2 + (q[2] - S[i][2]) ** 2]).filter(([j]) => j !== i).sort((a, b) => a[1] - b[1]).slice(0, s.neighbours);
        const PP = P.map(p => p.slice()); let T = tris.map(t => t.slice());
        for (const [j] of near) {
          const n = sub(S[j], S[i]), l = Math.hypot(...n), nn = n.map(x => x / l), mid = S[i].map((v, c) => (v + S[j][c]) / 2);
          T = clip(PP, T, nn, dot(nn, mid), eps, tick, scratch);
          if (!T.length) break;
        }
        if (!T.length) { empty++; continue; }
        // its volume and centre about its seed, which is inside it (its seed when it has no volume)
        const { volume: v, centre: c } = volumeAndCentre(PP, T, S[i]); volOut += v;
        // keep only the points this piece uses
        const remap = new Map(), base = outP.length / 3;
        for (const t of T) for (let k = 0; k < 3; k++) if (!remap.has(t[k])) { remap.set(t[k], base + remap.size); outP.push(...PP[t[k]]); }
        for (const t of T) { outT.push(remap.get(t[0]), remap.get(t[1]), remap.get(t[2])); piece.push(pieces); inside.push(t[3]); part.push(pi); }
        for (let k = 0; k < remap.size; k++) centres.push(...c);
        pieces++; added();
      }
    }
    const out = Geometry.fromPositions(outP.array()), NT = outT.length / 3;
    out.setTopology(Uint32Array.from({ length: NT + 1 }, (_, i) => i * 3), outT.array(), new Uint8Array(NT).fill(1));
    out.prims.add('piece', 'i32', 1).data.set(piece.array());
    out.prims.add('inside', 'i32', 1).data.set(inside.array());
    out.prims.add('part', 'i32', 1).data.set(part.array());
    out.points.set('centre', 'f32', 3, centres.array());
    out.detail = { ...structuredClone(g.detail), fracture: { parts: nparts, pieces, emptyCells: empty, volume: volIn, piecesVolume: volOut, mended } };
    return out;
  },
};

export default [fracture];
