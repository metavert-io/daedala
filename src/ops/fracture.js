// fracture: cut closed meshes into Voronoi pieces. Each piece is the mesh clipped by the planes halfway between its seed and
// the others (the nearest ones), and the cut is closed with a cap (ear clipping, so non-convex cuts work). Cut faces are
// marked inside = 1 (for shading, dust, glue). Each connected part (or each value of a prim attribute) is cut on its own.
import { Geometry } from '../geo/geometry.js';
import { meshQuery } from '../geo/query.js';
import { codeHelpers } from './code.js';

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
// How near a plane a point must be to count as on it (m): a few float32 steps at the part's size. The pieces are written
// as float32, so a crossing closer than that to a point already there would land on it: two points in one place, and
// triangles of no area between them.
const onPlaneEps = P => { let m = 0; for (const p of P) m = Math.max(m, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2])); return Math.max(1e-9, m * 2 ** -21); };

// A triangle soup: tris = [[a, b, c, inside]...] over points P (array of [x, y, z]). Clip to the side dot(n, x) <= d, and cap.
// A point within eps of the plane is on it: it stays, and it is its own crossing for the edges from it to the other side
// (a crossing a hair from it would be a second point in the same place once written as float32, with triangles of no
// area between them, and no ear of the cap could be cut past the pair).
function clip(P, tris, n, d, eps) {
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
  // cap: chain the segments into loops and triangulate each (ear clipping in the plane)
  const from = new Map(); segs.forEach(([s], k) => { const l = from.get(s); if (l) l.push(k); else from.set(s, [k]); });
  // the segment after segment k: the only one leaving its end, or where the cut passes through a point twice (a point on the
  // plane where two parts of the cut touch), the one turning furthest left, which keeps each loop to its own side
  const after = k => {
    const [s, e] = segs[k], l = from.get(e);
    if (!l || l.length === 1) return l ? l[0] : -1;
    const back = Math.atan2(dot(sub(P[s], P[e]), V), dot(sub(P[s], P[e]), U));
    let best = -1, bestTurn = Infinity;
    for (const m of l) {
      const w = sub(P[segs[m][1]], P[e]), turn = (((back - Math.atan2(dot(w, V), dot(w, U))) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI;
      if (turn < bestTurn) { bestTurn = turn; best = m; }
    }
    return best;
  };
  // the loops: by that rule, or, should it leave a segment out (segments along one line, which have no left), by taking any
  // unused segment at each point, which still closes every loop
  const chain = next => {
    const used = new Uint8Array(segs.length), loops = [];
    for (let first = 0; first < segs.length; first++) {
      if (used[first]) continue;
      const loop = []; let k = first;
      while (k >= 0 && !used[k]) { used[k] = 1; loop.push(segs[k][0]); k = next(k, used); }
      if (k !== first) return null;
      loops.push(loop);
    }
    return loops;
  };
  const loops = chain(after) ?? chain((k, used) => { const l = from.get(segs[k][1]) ?? []; return l.find(m => !used[m]) ?? l[0] ?? -1; }) ?? [];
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
    const first = earClip(q, idx, 1e-14, false), clean = !first.rest && first.tris.every(t => !flatQ(q, t, eps));
    const second = clean ? first : earClip(q, idx, eps, true, eps);
    for (const t of second.tris) emit(t);
    // where that stalls too (a thin spike of the cap, all of whose ears are thinner than eps), the best ears of any area; then,
    // with no ear at all (every point left on one line), a fan, which keeps the cap closed
    const third = second.rest ? earClip(q, second.rest, 1e-14, true) : null;
    for (const t of third?.tris ?? []) emit(t);
    const rest = third?.rest;
    if (rest) for (let i = 1; i + 1 < rest.length; i++) emit([rest[0], rest[i], rest[i + 1]]);
  }
  return out;
}

// Ear clipping of a counter-clockwise loop q (2D points) in the order idx: { tris: [[ia, ib, ic]...], rest: what is left
// when no ear can be cut, else null }. An ear: convex by more than tol (best: tol times its base, a height), and holding no
// other point (on its edges counts; within band of them too, unless within band of one of its corners: a second point in
// the same place). best: each time the ear with the largest area for its longest edge (from those still known to be ears;
// when none is, every point is looked at again), else the first one from the start of the loop.
function earClip(q, idx, tol, best, band = 0) {
  const n = idx.length, prev = Int32Array.from({ length: n }, (_, i) => (i + n - 1) % n), next = Int32Array.from({ length: n }, (_, i) => (i + 1) % n);
  const tris = [];
  let left = n, head = 0;
  const quality = i => {
    const ia = idx[prev[i]], ib = idx[i], ic = idx[next[i]], a = q[ia], b = q[ib], c = q[ic];
    const cr = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (cr <= (best ? tol * Math.hypot(c[0] - a[0], c[1] - a[1]) : tol)) return -1;
    const e1 = -band * Math.hypot(b[0] - a[0], b[1] - a[1]), e2 = -band * Math.hypot(c[0] - b[0], c[1] - b[1]), e3 = -band * Math.hypot(a[0] - c[0], a[1] - c[1]);
    for (let j = next[next[i]]; j !== prev[i]; j = next[j]) { const p = q[idx[j]];
      const d1 = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]), d2 = (c[0] - b[0]) * (p[1] - b[1]) - (c[1] - b[1]) * (p[0] - b[0]), d3 = (a[0] - c[0]) * (p[1] - c[1]) - (a[1] - c[1]) * (p[0] - c[0]);
      if (d1 >= e1 && d2 >= e2 && d3 >= e3 && !(band && [a, b, c].some(v => Math.hypot(p[0] - v[0], p[1] - v[1]) <= band))) return -1; }
    return cr / Math.max((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2, (c[0] - b[0]) ** 2 + (c[1] - b[1]) ** 2, (a[0] - c[0]) ** 2 + (a[1] - c[1]) ** 2);
  };
  const Q = best ? Float64Array.from({ length: n }, (_, i) => quality(i)) : null;
  const cut = i => {
    tris.push([idx[prev[i]], idx[i], idx[next[i]]]);
    left--; const p = prev[i], x = next[i]; next[p] = x; prev[x] = p;
    if (head === i) head = x;
    if (Q) { Q[p] = quality(p); Q[x] = quality(x); }
  };
  while (left > 3) {
    let at = -1;
    if (best) {
      for (let pass = 0; pass < 2 && at < 0; pass++) {
        if (pass) for (let i = head, k = 0; k < left; i = next[i], k++) Q[i] = quality(i);
        let top = 0; for (let i = head, k = 0; k < left; i = next[i], k++) if (Q[i] > top) { top = Q[i]; at = i; }
      }
    } else for (let i = head, k = 0; k < left && at < 0; i = next[i], k++) if (quality(i) >= 0) at = i;
    if (at < 0) break;
    cut(at);
  }
  const order = []; for (let i = head, k = 0; k < left; i = next[i], k++) order.push(idx[i]);
  if (left === 3) {   // the last triangle: an ear of no area here means the loop had none to give
    const [ia, ib, ic] = order, a = q[ia], b = q[ib], c = q[ic], cr = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (!best || cr > tol * Math.hypot(c[0] - a[0], c[1] - a[1])) { tris.push(order); return { tris, rest: null }; }
  }
  return { tris, rest: order };
}
// a triangle of q whose middle point is within eps of the line through the other two
const flatQ = (q, [ia, ib, ic], eps) => { const a = q[ia], b = q[ib], c = q[ic]; return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) <= eps * Math.max(Math.hypot(c[0] - a[0], c[1] - a[1]), Math.hypot(b[0] - a[0], b[1] - a[1]), Math.hypot(c[0] - b[0], c[1] - b[1])); };

const volumeOf = (P, tris) => tris.reduce((v, [a, b, c]) => v + dot(P[a], cross(P[b], P[c])) / 6, 0);

// A triangle with no area to speak of: its height over its longest edge is within eps.
const flat = (P, a, b, c, eps) => {
  const ab = sub(P[b], P[a]), ac = sub(P[c], P[a]), bc = sub(P[c], P[b]);
  return Math.hypot(...cross(ab, ac)) <= eps * Math.max(Math.hypot(...ab), Math.hypot(...ac), Math.hypot(...bc));
};
// Each polygon as a fan from its first point (as every op triangulates), or, where that fan has a triangle of no area (a
// point in the middle of a straight run of edges next to the first, as a boolean or a bevel leaves them), from the first
// point that gives none.
function fanOf(P, poly, eps) {
  const n = poly.length;
  for (let s = 0; s < n; s++) {
    let ok = true;
    for (let k = 1; k + 1 < n && ok; k++) ok = !flat(P, poly[s], poly[(s + k) % n], poly[(s + k + 1) % n], eps);
    if (ok) { const t = []; for (let k = 1; k + 1 < n; k++) t.push([poly[s], poly[(s + k) % n], poly[(s + k + 1) % n], 0]); return t; }
  }
  return null;
}

// A part made sound to cut, or null when it already is (it is cut as it came) or could not be made so (likewise). Meshes
// with points in one place (an edge of no length) and faces of no area (every point on one line) are closed by their
// indices, but every such face the planes cut turns into two crossings in one place, which no ear of the cap can be cut
// past; the cap falls back to a fan with more triangles of no area, and every later plane makes it worse. So, before
// cutting: points within eps of each other become one; polygons are triangulated without triangles of no area where they
// can be; a triangle of no area left (three points on a line) goes, the triangle across its long edge split at its middle
// point instead; two triangles on the same three points facing opposite ways (a fin) go. The result is used only if it is
// still closed with every edge between two triangles.
function soundPart(P, polys, eps) {
  // points within eps of each other: one
  const rep = new Int32Array(P.length), grid = new Map(), cell = p => p.map(x => Math.floor(x / eps));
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
    const f = fanOf(P, poly, eps);
    if (f && f[0][0] !== poly[0]) changed = true;
    for (let k = 1; !f && k + 1 < poly.length; k++) tris.push([poly[0], poly[k], poly[k + 1], 0]);
    if (f) tris.push(...f);
  }
  // triangles of no area left, and fins
  const edge = new Map(), ek = (a, b) => `${a},${b}`, alive = tris.map(() => true);
  const link = t => { const [a, b, c] = tris[t]; for (const [u, v] of [[a, b], [b, c], [c, a]]) edge.set(ek(u, v), t); };
  const unlink = t => { const [a, b, c] = tris[t]; for (const [u, v] of [[a, b], [b, c], [c, a]]) if (edge.get(ek(u, v)) === t) edge.delete(ek(u, v)); };
  tris.forEach((t, i) => { if (t[0] === t[1] || t[1] === t[2] || t[2] === t[0]) { alive[i] = false; changed = true; } else link(i); });
  for (let pass = 0; pass < 20; pass++) {
    let fixed = 0;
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
  for (const [a, b, c] of out) for (const [u, v] of [[a, b], [b, c], [c, a]]) { const kk = ek(u, v); if (seen.has(kk)) return null; seen.set(kk, 1); }
  for (const kk of seen.keys()) { const [u, v] = kk.split(','); if (!seen.has(ek(v, u))) return null; }
  // the points the triangles use, in their old order
  const used = new Int32Array(P.length).fill(-1), Q = [];
  for (const t of out) for (let q = 0; q < 3; q++) if (used[t[q]] < 0) used[t[q]] = 1;
  P.forEach((p, i) => { if (used[i] > 0) { used[i] = Q.length; Q.push(p); } });
  return { P: Q, tris: out.map(t => [used[t[0]], used[t[1]], used[t[2]], 0]), welded };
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
  pitfalls: ['The mesh must be closed (watertight): the volume test that places seeds and the caps both need an inside.', 'A cut through a hollow (a ring, a cup) closes each loop of the cut separately; a loop inside another (a hole in the cut) is not supported.'],
  cook(ctx, [src, seeds], s) {
    const g = src;
    if (!g.primCount) ctx.fail('no_polygons', 'fracture needs a closed mesh.');
    // the parts: by attribute, or connected components of the polygons
    const np = g.primCount, partOf = new Int32Array(np);
    if (s.by) {
      if (!g.prims.has(s.by)) ctx.fail('missing_attribute', `There is no prim attribute '${s.by}'.`);
      const a = g.prims.data(s.by), ids = new Map(); for (let p = 0; p < np; p++) { const k = a[p]; if (!ids.has(k)) ids.set(k, ids.size); partOf[p] = ids.get(k); }
    } else {
      const par = Int32Array.from({ length: g.pointCount }, (_, i) => i), find = i => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
      for (let p = 0; p < np; p++) { const a = find(g.vertPoint[g.primStart[p]]); for (let k = g.primStart[p] + 1; k < g.primStart[p + 1]; k++) { const b = find(g.vertPoint[k]); if (a !== b) par[b] = a; } }
      const ids = new Map(); for (let p = 0; p < np; p++) { const r = find(g.vertPoint[g.primStart[p]]); if (!ids.has(r)) ids.set(r, ids.size); partOf[p] = ids.get(r); }
    }
    const nparts = partOf.reduce((m, v) => (v > m ? v : m), -1) + 1,   // (not Math.max(...): a big mesh overflows the stack)
     Pin = g.P, { randf } = codeHelpers(s.seed);
    const outP = [], outT = [], piece = [], inside = [], part = [], centres = [];
    let volIn = 0, volOut = 0, pieces = 0, empty = 0, mended = 0;
    for (let pi = 0; pi < nparts; pi++) {
      // this part's triangles over its own point list
      const map = new Map(), polys = [];
      let P = [], tris = [];
      const at = i => { let k = map.get(i); if (k === undefined) { k = P.length; map.set(i, k); P.push([Pin[i * 3], Pin[i * 3 + 1], Pin[i * 3 + 2]]); } return k; };
      for (let p = 0; p < np; p++) if (partOf[p] === pi && g.primClosed[p]) { const a = g.primStart[p], b = g.primStart[p + 1], poly = []; for (let k = a; k < b; k++) poly.push(at(g.vertPoint[k])); polys.push(poly); for (let k = 1; k + 1 < poly.length; k++) tris.push([poly[0], poly[k], poly[k + 1], 0]); }
      if (!tris.length) continue;
      const vol = volumeOf(P, tris); volIn += Math.abs(vol);
      const eps = onPlaneEps(P), sound = soundPart(P, polys, eps);
      if (sound) { P = sound.P; tris = sound.tris; mended++; }
      if (vol < 0) for (const t of tris) { const x = t[1]; t[1] = t[2]; t[2] = x; }   // wound inward: turn it outward
      // seeds: given points inside this part, or random ones inside it (ray parity against its triangles)
      const lo = [0, 1, 2].map(c => Math.min(...P.map(p => p[c]))), hi = [0, 1, 2].map(c => Math.max(...P.map(p => p[c])));
      const partGeo = Geometry.fromPositions(Float32Array.from(P.flat())); partGeo.setPolys(tris.map(t => t.slice(0, 3)));
      const mq = meshQuery(partGeo);
      const isInside = (x, y, z) => { let n = 0, oy = y; for (let t = 0; t < 64; t++) { const h = mq.intersect(x, oy, z, 0, (hi[1] - lo[1]) * 4 + 1, 0); if (!h) break; n++; oy = h.y + 1e-7; } return n % 2 === 1; };
      let S = [];
      if (seeds?.pointCount) { const Q = seeds.P; for (let i = 0; i < seeds.pointCount; i++) if (isInside(Q[i * 3], Q[i * 3 + 1], Q[i * 3 + 2])) S.push([Q[i * 3], Q[i * 3 + 1], Q[i * 3 + 2]]); }
      else for (let k = 0; k < s.count * 400 && S.length < s.count; k++) { const q = [0, 1, 2].map(c => lo[c] + (hi[c] - lo[c]) * randf(pi * 7919 + k * 3 + c + 0.5)); if (isInside(...q)) S.push(q); }
      if (S.length < 2) {   // one piece: the part itself
        const base = outP.length / 3; P.forEach(p => outP.push(...p)); for (const t of tris) { outT.push([base + t[0], base + t[1], base + t[2]]); piece.push(pieces); inside.push(0); part.push(pi); }
        let cw = 0; const c = [0, 0, 0];
        for (const [a, b, d] of tris) { const w = dot(P[a], cross(P[b], P[d])) / 6; cw += w; for (let q = 0; q < 3; q++) c[q] += w * (P[a][q] + P[b][q] + P[d][q]) / 4; }
        for (let k = 0; k < P.length; k++) centres.push(...c.map(v => v / (cw || 1)));
        volOut += Math.abs(cw); pieces++; continue;
      }
      for (let i = 0; i < S.length; i++) {
        const near = S.map((q, j) => [j, (q[0] - S[i][0]) ** 2 + (q[1] - S[i][1]) ** 2 + (q[2] - S[i][2]) ** 2]).filter(([j]) => j !== i).sort((a, b) => a[1] - b[1]).slice(0, s.neighbours);
        const PP = P.map(p => p.slice()); let T = tris.map(t => t.slice());
        for (const [j] of near) {
          const n = sub(S[j], S[i]), l = Math.hypot(...n), nn = n.map(x => x / l), mid = S[i].map((v, c) => (v + S[j][c]) / 2);
          T = clip(PP, T, nn, dot(nn, mid), eps);
          if (!T.length) break;
        }
        if (!T.length) { empty++; continue; }
        const v = volumeOf(PP, T); volOut += v;
        // keep only the points this piece uses
        const remap = new Map(), base = outP.length / 3; let cx = 0, cy = 0, cz = 0, cw = 0;
        for (const t of T) {
          for (let k = 0; k < 3; k++) if (!remap.has(t[k])) { remap.set(t[k], base + remap.size); outP.push(...PP[t[k]]); }
          const w = dot(PP[t[0]], cross(PP[t[1]], PP[t[2]])) / 6;   // the tetrahedron to the origin: its centre is the mean of the four corners
          cx += w * (PP[t[0]][0] + PP[t[1]][0] + PP[t[2]][0]) / 4; cy += w * (PP[t[0]][1] + PP[t[1]][1] + PP[t[2]][1]) / 4; cz += w * (PP[t[0]][2] + PP[t[1]][2] + PP[t[2]][2]) / 4; cw += w;
        }
        for (const t of T) { outT.push([remap.get(t[0]), remap.get(t[1]), remap.get(t[2])]); piece.push(pieces); inside.push(t[3]); part.push(pi); }
        const c = cw ? [cx / cw, cy / cw, cz / cw] : S[i];
        for (let k = 0; k < remap.size; k++) centres.push(...c);
        pieces++;
      }
    }
    const out = Geometry.fromPositions(Float32Array.from(outP));
    out.setPolys(outT);
    out.prims.add('piece', 'i32', 1).data.set(Int32Array.from(piece));
    out.prims.add('inside', 'i32', 1).data.set(Int32Array.from(inside));
    out.prims.add('part', 'i32', 1).data.set(Int32Array.from(part));
    out.points.set('centre', 'f32', 3, Float32Array.from(centres));
    out.detail = { ...structuredClone(g.detail), fracture: { parts: nparts, pieces, emptyCells: empty, volume: volIn, piecesVolume: volOut, mended } };
    return out;
  },
};

export default [fracture];
