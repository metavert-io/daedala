// Edges of a polygon mesh, for ops that select or cut along them (uv seams, bevel). Daedala stores polygons, not edges: an
// edge is a pair of points joined by a side of one or more closed polygons, and a half-edge is one polygon's side, named by
// the vertex it starts from (vertex v of prim p runs from vertPoint[v] to the point of the next corner of p). So an "edge
// attribute" a user sets is a vertex attribute: a value on vertex v marks the side that starts at v.
//
// meshEdges(g) -> {
//   count                       number of edges
//   a, b       Int32Array       the two points of each edge (a < b)
//   heStart, he                 edge -> its half-edges (vertex numbers), CSR
//   edgeOf     Int32Array       vertex -> the edge its side lies on (-1: an open polyline's vertex or a side of no length)
//   next, prev Int32Array       vertex -> the next and previous corner of its polygon (-1 outside closed polygons)
//   primOf     Int32Array       vertex -> its prim
//   normal, area, centre        per prim: unit Newell normal, area, centroid of its corners (Float64Array)
// }
// edgeAngles(g, E) -> { angle (degrees an edge turns between its two faces; 0 when open or shared by more than two), convex
//   (+1 convex, -1 concave, 0 flat, open or non-manifold) }
// edgeTable(g, E) -> AttribTable 'edge': P (midpoint), angle, convex, length, open (1 on one face), faces (how many sides lie
//   on it), the point attributes (the mean of the two ends) and the vertex attributes (the largest over its half-edges)
// selectEdges(g, E, expr, { node, op }) -> Uint8Array per edge: where the expression over edgeTable is true
import { AttribTable } from './geometry.js';
import { parse, compileElement } from '../expr.js';
import { fail } from '../errors.js';

// ------------------------------------------------------------------ a hash map from point pairs to numbers
// Open addressing over (a, b) with a < b; much quicker than a Map of float keys for millions of edges.
export class PairMap {
  constructor(expected = 16) {
    let cap = 16; while (cap < expected * 2) cap *= 2;
    this.mask = cap - 1; this.ka = new Int32Array(cap).fill(-1); this.kb = new Int32Array(cap); this.val = new Int32Array(cap); this.size = 0;
  }
  slot(a, b) {
    let h = (Math.imul(a, 0x9E3779B1) ^ Math.imul(b + 0x7F4A7C15, 0x85EBCA77)) >>> 0;
    h ^= h >>> 15;
    const m = this.mask, ka = this.ka, kb = this.kb;
    for (let i = h & m; ; i = (i + 1) & m) if (ka[i] === -1 || (ka[i] === a && kb[i] === b)) return i;
  }
  get(a, b) { if (a > b) { const t = a; a = b; b = t; } const i = this.slot(a, b); return this.ka[i] === -1 ? -1 : this.val[i]; }
  // the value for (a, b), or `v` stored as its value when there is none yet
  getOrSet(a, b, v) {
    if (a > b) { const t = a; a = b; b = t; }
    const i = this.slot(a, b);
    if (this.ka[i] !== -1) return this.val[i];
    if (++this.size * 2 > this.mask) { this.grow(); return this.getOrSet(a, b, v); }
    this.ka[i] = a; this.kb[i] = b; this.val[i] = v;
    return v;
  }
  set(a, b, v) {
    if (a > b) { const t = a; a = b; b = t; }
    const i = this.slot(a, b);
    if (this.ka[i] === -1) { if (++this.size * 2 > this.mask) { this.grow(); this.set(a, b, v); return; } this.ka[i] = a; this.kb[i] = b; }
    this.val[i] = v;
  }
  grow() {
    const { ka, kb, val } = this, cap = (this.mask + 1) * 2;
    this.mask = cap - 1; this.ka = new Int32Array(cap).fill(-1); this.kb = new Int32Array(cap); this.val = new Int32Array(cap); this.size = 0;
    for (let i = 0; i < ka.length; i++) if (ka[i] !== -1) this.set(ka[i], kb[i], val[i]);
  }
}

// ------------------------------------------------------------------ edges
export function meshEdges(g) {
  const nv = g.vertCount, np = g.primCount, P = g.pointCount ? g.P : new Float32Array(0), vp = g.vertPoint, st = g.primStart;
  const next = new Int32Array(nv).fill(-1), prev = new Int32Array(nv).fill(-1), primOf = new Int32Array(nv), edgeOf = new Int32Array(nv).fill(-1);
  const normal = new Float64Array(np * 3), area = new Float64Array(np), centre = new Float64Array(np * 3);
  const map = new PairMap(nv), ea = [], eb = [], cnt = [];
  for (let p = 0; p < np; p++) {
    const s = st[p], e = st[p + 1];
    for (let v = s; v < e; v++) primOf[v] = p;
    if (!g.primClosed[p] || e - s < 3) continue;
    let nx = 0, ny = 0, nz = 0, cx = 0, cy = 0, cz = 0;
    for (let v = s; v < e; v++) {
      const w = v + 1 < e ? v + 1 : s, i = vp[v] * 3, j = vp[w] * 3;
      next[v] = w; prev[w] = v;
      nx += (P[i + 1] - P[j + 1]) * (P[i + 2] + P[j + 2]); ny += (P[i + 2] - P[j + 2]) * (P[i] + P[j]); nz += (P[i] - P[j]) * (P[i + 1] + P[j + 1]);
      cx += P[i]; cy += P[i + 1]; cz += P[i + 2];
      const a = vp[v], b = vp[w];
      if (a === b) continue;
      const k = map.getOrSet(a, b, ea.length);
      if (k === ea.length) { ea.push(Math.min(a, b)); eb.push(Math.max(a, b)); cnt.push(0); }
      edgeOf[v] = k; cnt[k]++;
    }
    const l = Math.hypot(nx, ny, nz), m = e - s;
    area[p] = l / 2;
    if (l > 0) { normal[p * 3] = nx / l; normal[p * 3 + 1] = ny / l; normal[p * 3 + 2] = nz / l; }
    centre[p * 3] = cx / m; centre[p * 3 + 1] = cy / m; centre[p * 3 + 2] = cz / m;
  }
  const count = ea.length, heStart = new Int32Array(count + 1);
  for (let k = 0; k < count; k++) heStart[k + 1] = heStart[k] + cnt[k];
  const fill = heStart.slice(0, count), he = new Int32Array(heStart[count]);
  for (let v = 0; v < nv; v++) if (edgeOf[v] >= 0) he[fill[edgeOf[v]]++] = v;
  return { count, a: Int32Array.from(ea), b: Int32Array.from(eb), heStart, he, edgeOf, next, prev, primOf, normal, area, centre };
}

/** The angle (degrees) each edge turns between its two faces, and whether it is convex. */
export function edgeAngles(g, E) {
  const angle = new Float32Array(E.count), convex = new Int8Array(E.count), N = E.normal, C = E.centre;
  for (let k = 0; k < E.count; k++) {
    if (E.heStart[k + 1] - E.heStart[k] !== 2) continue;
    const p1 = E.primOf[E.he[E.heStart[k]]], p2 = E.primOf[E.he[E.heStart[k] + 1]];
    const d = N[p1 * 3] * N[p2 * 3] + N[p1 * 3 + 1] * N[p2 * 3 + 1] + N[p1 * 3 + 2] * N[p2 * 3 + 2];
    const a = Math.acos(Math.max(-1, Math.min(1, d))) * 180 / Math.PI;
    angle[k] = a;
    if (a > 1e-4) {
      // convex when each face's middle lies behind the other's plane
      const s = (C[p2 * 3] - C[p1 * 3]) * N[p1 * 3] + (C[p2 * 3 + 1] - C[p1 * 3 + 1]) * N[p1 * 3 + 1] + (C[p2 * 3 + 2] - C[p1 * 3 + 2]) * N[p1 * 3 + 2];
      convex[k] = s < 0 ? 1 : -1;
    }
  }
  return { angle, convex };
}

const STANDARD = ['P', 'angle', 'convex', 'length', 'open', 'faces'];

/** The edges as a table of attributes, for expressions (seams, bevel groups). */
export function edgeTable(g, E, angles = edgeAngles(g, E)) {
  const n = E.count, t = new AttribTable('edge', n), P = g.P;
  const mid = new Float32Array(n * 3), len = new Float32Array(n), open = new Int32Array(n), faces = new Int32Array(n);
  for (let k = 0; k < n; k++) {
    const a = E.a[k] * 3, b = E.b[k] * 3;
    mid[k * 3] = (P[a] + P[b]) / 2; mid[k * 3 + 1] = (P[a + 1] + P[b + 1]) / 2; mid[k * 3 + 2] = (P[a + 2] + P[b + 2]) / 2;
    len[k] = Math.hypot(P[a] - P[b], P[a + 1] - P[b + 1], P[a + 2] - P[b + 2]);
    faces[k] = E.heStart[k + 1] - E.heStart[k]; open[k] = faces[k] === 1 ? 1 : 0;
  }
  t.set('P', 'f32', 3, mid); t.set('angle', 'f32', 1, angles.angle); t.set('convex', 'i32', 1, Int32Array.from(angles.convex));
  t.set('length', 'f32', 1, len); t.set('open', 'i32', 1, open); t.set('faces', 'i32', 1, faces);
  // point attributes: the mean of the two ends
  for (const a of g.points.map.values()) {
    if (a.type === 'str' || STANDARD.includes(a.name)) continue;
    const s = a.size, d = new Float32Array(n * s);
    for (let k = 0; k < n; k++) for (let c = 0; c < s; c++) d[k * s + c] = (a.data[E.a[k] * s + c] + a.data[E.b[k] * s + c]) / 2;
    t.set(a.name, 'f32', s, d);
  }
  // vertex attributes (half-edges): the largest over the edge's sides, so marking either side marks the edge
  for (const a of g.verts.map.values()) {
    if (a.type === 'str' || STANDARD.includes(a.name)) continue;
    const s = a.size, d = new Float32Array(n * s).fill(-Infinity);
    for (let k = 0; k < n; k++) for (let q = E.heStart[k]; q < E.heStart[k + 1]; q++) for (let c = 0; c < s; c++) d[k * s + c] = Math.max(d[k * s + c], a.data[E.he[q] * s + c]);
    for (let i = 0; i < d.length; i++) if (d[i] === -Infinity) d[i] = 0;
    t.delete(a.name);
    t.set(a.name, 'f32', s, d);
  }
  return t;
}

/** The edges an expression selects (over edgeTable's attributes). */
export function selectEdges(g, E, expr, where = {}, angles) {
  let ast;
  try { ast = parse(expr); } catch (e) { e.node ??= where.node; e.op ??= where.op; throw e; }
  const table = edgeTable(g, E, angles), out = new Uint8Array(E.count);
  let f;
  try { f = compileElement(ast, table); } catch (e) {
    if (e.code === 'unknown_name') fail('unknown_name', e.message, { ...where, hint: `Edge attributes: ${table.names().join(', ')} (P is the midpoint, angle the turn between the faces in degrees, convex +1/-1/0, open 1 on a border; point attributes are the mean of the two ends, vertex attributes mark the side that starts at the vertex). Also: index, count.` });
    throw e;
  }
  for (let k = 0; k < E.count; k++) { const v = f(k); out[k] = (Array.isArray(v) ? v.some(x => x) : !!v) ? 1 : 0; }
  return out;
}

/** Fan triangles of every closed polygon, as vertex numbers: { tri (3 per triangle), prim }. Polygons that are not convex
 *  in their own plane are cut by ear clipping instead, so a fan never folds over. */
export function polyTriangles(g, E) {
  const P = g.P, vp = g.vertPoint, st = g.primStart, tri = [], prim = [];
  for (let p = 0; p < g.primCount; p++) {
    if (!g.primClosed[p]) continue;
    const s = st[p], e = st[p + 1], m = e - s;
    if (m < 3) continue;
    if (m === 3) { tri.push(s, s + 1, s + 2); prim.push(p); continue; }
    if (convexPoly(P, vp, s, e, E.normal, p)) { for (let v = s + 1; v + 1 < e; v++) { tri.push(s, v, v + 1); prim.push(p); } continue; }
    for (const t of earClip(P, vp, s, e, E.normal, p)) { tri.push(t[0], t[1], t[2]); prim.push(p); }
  }
  return { tri: Int32Array.from(tri), prim: Int32Array.from(prim) };
}

function convexPoly(P, vp, s, e, N, p) {
  const nx = N[p * 3], ny = N[p * 3 + 1], nz = N[p * 3 + 2], m = e - s;
  for (let k = 0; k < m; k++) {
    const a = vp[s + k] * 3, b = vp[s + (k + 1) % m] * 3, c = vp[s + (k + 2) % m] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], wx = P[c] - P[b], wy = P[c + 1] - P[b + 1], wz = P[c + 2] - P[b + 2];
    if ((uy * wz - uz * wy) * nx + (uz * wx - ux * wz) * ny + (ux * wy - uy * wx) * nz < -1e-12) return false;
  }
  return true;
}

/** Ear clipping in the polygon's plane: triangles as vertex numbers. */
export function earClip(P, vp, s, e, N, p) {
  const nx = N[p * 3], ny = N[p * 3 + 1], nz = N[p * 3 + 2];
  // a frame in the plane
  const ax = Math.abs(nx) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  let ux = ny * ax[2] - nz * ax[1], uy = nz * ax[0] - nx * ax[2], uz = nx * ax[1] - ny * ax[0]; const ul = Math.hypot(ux, uy, uz) || 1; ux /= ul; uy /= ul; uz /= ul;
  const wx = ny * uz - nz * uy, wy = nz * ux - nx * uz, wz = nx * uy - ny * ux;
  const idx = [], X = [], Y = [];
  for (let v = s; v < e; v++) { const i = vp[v] * 3; idx.push(v); X.push(P[i] * ux + P[i + 1] * uy + P[i + 2] * uz); Y.push(P[i] * wx + P[i + 1] * wy + P[i + 2] * wz); }
  const out = [], live = idx.map((_, k) => k);
  const cross = (a, b, c) => (X[b] - X[a]) * (Y[c] - Y[a]) - (Y[b] - Y[a]) * (X[c] - X[a]);
  let guard = 0;
  while (live.length > 3 && guard++ < 10000) {
    let cut = false;
    for (let k = 0; k < live.length; k++) {
      const a = live[(k + live.length - 1) % live.length], b = live[k], c = live[(k + 1) % live.length];
      if (cross(a, b, c) <= 1e-15) continue;
      let inside = false;
      for (const q of live) {
        if (q === a || q === b || q === c) continue;
        if (cross(a, b, q) >= 0 && cross(b, c, q) >= 0 && cross(c, a, q) >= 0) { inside = true; break; }
      }
      if (inside) continue;
      out.push([idx[a], idx[b], idx[c]]); live.splice(k, 1); cut = true; break;
    }
    if (!cut) { const a = live[0]; for (let k = 1; k + 1 < live.length; k++) out.push([idx[a], idx[live[k]], idx[live[k + 1]]]); return out; }
  }
  if (live.length === 3) out.push([idx[live[0]], idx[live[1]], idx[live[2]]]);
  return out;
}
