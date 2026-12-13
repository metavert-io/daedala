// Bake the destruction for the page: cook the scenes (the temple, its pieces, the run, the weathering) and write
// web/public/data/ in the formats the page reads:
//   mesh_pos  f32 x3   each vertex in its piece's frame (about the piece's pivot)
//   mesh_nrm  i8 x4    normal, flags (bit 0: a cut face; bits 1-2: 0 marble, 1 the boulder, 2 the platform)
//   mesh_col  u8 x4    ambient occlusion, grime, the stone's tint, 0
//   mesh_piece u16, mesh_idx u32, pivot f32 x3 per piece
//   xf_disp   f16 x4 [frame][piece]  the pivot's displacement from rest, its speed
//   xf_quat   f16 x4 [frame][piece]  the piece's rotation from rest
//   dust      f16 x8                 emitters: position, start time, velocity, size (where glue broke, and hard hits)
//   field_pos f32 x3, field_nrm i8 x4, field_idx u16   the desert's loose stones: eight shapes (meta.field)
// Piece 0 is the platform (it never moves), then the temple's pieces, then the boulder.
//
//   node bake.mjs          (or `daedala bake`; the first run cooks everything, about a minute; later runs reuse the cache)
import { mkdirSync, writeFileSync, statSync } from 'node:fs';
import { graph, cook, recordOutput, closeGpu } from 'daedala';
import { buildPieces, buildBoulder, buildCollapse } from './scenes/collapse.ts';
import { buildWeather } from './scenes/weather.ts';
import { buildFieldStones } from './scenes/field.ts';
import * as L from './scenes/lib.ts';

const ROOT = new URL('.', import.meta.url).pathname, DATA = ROOT + 'web/public/data/', CACHE = ROOT + '.daedala/cache/';
const T0 = performance.now(), secs = t => ((performance.now() - t) / 1000).toFixed(1) + ' s';
let graphRef = null;
async function cooked(name, build, targets) {
  const outs = [];
  const G = graph(name, g => { const r = build(g); for (const n of Object.values(r)) if (n?.name) outs.push(n); g.output(...outs); });
  G.file = ROOT + 'scenes/collapse.ts';
  const t = performance.now();
  const { values } = await cook(G, { cacheDir: CACHE, targets, log: m => process.env.VERBOSE && console.log(m) });
  console.log(`  cooked ${name} in ${secs(t)}`);
  graphRef = G;
  return values;
}

// ---------------------------------------------------------------- cook
const V = await cooked('bake-destruction', g => {
  const p = buildPieces(g), b = buildBoulder(g), c = buildCollapse(g), w = buildWeather(g), f = buildFieldStones(g);
  return { pieces: p.pieces, hull: p.hull, platform: p.platform, boulder: b.boulder, collapse: c.collapse, weathered: w.weathered, platformWeathered: w.platformWeathered, field: f.stones };
}, ['pieces', 'hull_points', 'platform', 'boulder', 'collapse', 'pieces_sky', 'platform_sky', 'field_stones']);
const pieces = V.get('pieces'), hull = V.get('hull_points'), platform = V.get('platform'), boulder = V.get('boulder'), run = V.get('collapse');
const weathered = V.get('pieces_sky'), platformW = V.get('platform_sky');
const params = Object.fromEntries([...graphRef.params.entries()].map(([k, p]) => [k, p.value]));
const t1 = performance.now();

// ---------------------------------------------------------------- helpers
const f16 = (() => { const f = new Float32Array(1), u = new Uint32Array(f.buffer); return x => {
  f[0] = x; const b = u[0], s = (b >>> 16) & 0x8000, e = ((b >>> 23) & 255) - 112, m = b & 0x7fffff;
  if (e <= 0) return e < -10 ? s : s | ((m | 0x800000) >> (1 - e + 13));
  if (e >= 31) return s | 0x7c00;
  const r = s | (e << 10) | (m >> 13); return (m & 0x1000) ? r + 1 : r; }; })();
let seed = 12345; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const hash = n => { let x = Math.imul(n | 0, 0x9e3779b1) ^ 0x85ebca6b; x = Math.imul(x ^ (x >>> 15), 0x2c1b3c6d); x = Math.imul(x ^ (x >>> 12), 0x297a2d39); return ((x ^ (x >>> 15)) >>> 0) / 4294967296; };
// smooth value noise in 3D, -1..1 (for the grime's blotches)
const vnoise = (x, y, z) => {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z), fx = x - xi, fy = y - yi, fz = z - zi, s = t => t * t * (3 - 2 * t);
  const h = (a, b, c) => hash((a * 73856093) ^ (b * 19349663) ^ (c * 83492791)) * 2 - 1, L = (a, b, t) => a + (b - a) * t;
  return L(L(L(h(xi, yi, zi), h(xi + 1, yi, zi), s(fx)), L(h(xi, yi + 1, zi), h(xi + 1, yi + 1, zi), s(fx)), s(fy)),
           L(L(h(xi, yi, zi + 1), h(xi + 1, yi, zi + 1), s(fx)), L(h(xi, yi + 1, zi + 1), h(xi + 1, yi + 1, zi + 1), s(fx)), s(fy)), s(fz));
};
const blotch = (x, y, z) => 0.5 + 0.5 * (0.65 * vnoise(x * 0.55, y * 0.55, z * 0.55) + 0.35 * vnoise(x * 1.3 + 7, y * 1.3, z * 1.3));
// triangles of a geometry (polygons fanned: every polygon here is convex)
function trianglesOf(geo) {
  const out = [], prim = [];
  for (let q = 0; q < geo.primCount; q++) { const a = geo.primStart[q], b = geo.primStart[q + 1]; for (let k = a + 1; k + 1 < b; k++) { out.push(geo.vertPoint[a], geo.vertPoint[k], geo.vertPoint[k + 1]); prim.push(q); } }
  return { tri: Uint32Array.from(out), prim: Int32Array.from(prim) };
}
// A normal per triangle corner. Triangles that lie in one plane and touch form a region. A wide region (a block's face, a
// drum's end, a cut face) is shaded flat; a narrow one (a bevel's strip, a flute's facet, a band of the echinus) takes the
// mean of the distinct planes round each point that turn less than `cusp` from it, each plane once (not by area: the cuts
// leave triangles of every size, and an area weighting would change the normal along one edge). Cut faces never blend
// into the stone's own faces (group).
function cornerNormals(P, tri, group, cusp = 40) {
  const nt = tri.length / 3, un = new Float64Array(nt * 3), area = new Float64Array(nt), np = P.length / 3, cos = Math.cos(cusp * Math.PI / 180), same = Math.cos(0.5 * Math.PI / 180);
  for (let t = 0; t < nt; t++) {
    const a = tri[t * 3] * 3, b = tri[t * 3 + 1] * 3, c = tri[t * 3 + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, l = Math.hypot(x, y, z);
    area[t] = l / 2; if (l > 0) { un[t * 3] = x / l; un[t * 3 + 1] = y / l; un[t * 3 + 2] = z / l; }
  }
  const start = new Int32Array(np + 1); for (const i of tri) start[i + 1]++; for (let i = 0; i < np; i++) start[i + 1] += start[i];
  const fill = start.slice(0, np), inc = new Int32Array(tri.length); for (let k = 0; k < tri.length; k++) inc[fill[tri[k]]++] = (k / 3) | 0;
  // flat regions (through shared edges), widest triangles first
  const edges = new Map(); for (let t = 0; t < nt; t++) for (let e = 0; e < 3; e++) { const a = tri[t * 3 + e], b = tri[t * 3 + (e + 1) % 3], k = a < b ? a * np + b : b * np + a; let l = edges.get(k); if (!l) edges.set(k, l = []); l.push(t); }
  const region = new Int32Array(nt).fill(-1), order = Array.from({ length: nt }, (_, i) => i).sort((x, y) => area[y] - area[x]), wide = [], rn = [];
  for (const t0 of order) {
    if (region[t0] >= 0) continue;
    const r = wide.length, n = [un[t0 * 3], un[t0 * 3 + 1], un[t0 * 3 + 2]], lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    let A = 0; const queue = [t0]; region[t0] = r;
    while (queue.length) {
      const t = queue.pop(); A += area[t];
      for (let e = 0; e < 3; e++) {
        const a = tri[t * 3 + e]; for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], P[a * 3 + c]); hi[c] = Math.max(hi[c], P[a * 3 + c]); }
        const b = tri[t * 3 + (e + 1) % 3], k = a < b ? a * np + b : b * np + a;
        for (const u of edges.get(k)) if (region[u] < 0 && group[u] === group[t0] && area[u] > 0 && n[0] * un[u * 3] + n[1] * un[u * 3 + 1] + n[2] * un[u * 3 + 2] > same) { region[u] = r; queue.push(u); }
      }
    }
    const diag = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1;
    wide.push(A / diag > 0.05); rn.push(n);
  }
  const out = new Float32Array(tri.length * 3);
  for (let k = 0; k < tri.length; k++) {
    const t = (k / 3) | 0, i = tri[k], r = region[t];
    let x = rn[r][0], y = rn[r][1], z = rn[r][2];
    if (!wide[r]) {
      const planes = [];
      for (let j = start[i]; j < start[i + 1]; j++) {
        const u = inc[j]; if (group[u] !== group[t] || area[u] === 0) continue;
        if (un[t * 3] * un[u * 3] + un[t * 3 + 1] * un[u * 3 + 1] + un[t * 3 + 2] * un[u * 3 + 2] < cos) continue;
        if (!planes.some(p => p[0] * un[u * 3] + p[1] * un[u * 3 + 1] + p[2] * un[u * 3 + 2] > same)) planes.push([un[u * 3], un[u * 3 + 1], un[u * 3 + 2]]);
      }
      if (planes.length) { x = 0; y = 0; z = 0; for (const p of planes) { x += p[0]; y += p[1]; z += p[2]; } }
    }
    const l = Math.hypot(x, y, z) || 1; out[k * 3] = x / l; out[k * 3 + 1] = y / l; out[k * 3 + 2] = z / l;
  }
  return out;
}

// ---------------------------------------------------------------- pieces: which are simulated, their page index and pivot
const hullPiece = hull.points.data('piece'), simulated = [...new Set(hullPiece)].sort((a, b) => a - b);
const pageOf = new Map(simulated.map((k, i) => [k, i + 1]));         // 0 is the platform
const NP = simulated.length + 2, BOULDER = NP - 1, KIND = new Uint8Array(NP); KIND[0] = 2; KIND[BOULDER] = 1;
const pivots = new Float32Array(NP * 3), counts = new Float64Array(NP);
const pc = pieces.prims.data('piece'), insideOf = pieces.prims.data('inside'), partOf = pieces.prims.data('part');
const { tri: ptri, prim: pprim } = trianglesOf(pieces);
const ptPage = new Int32Array(pieces.pointCount).fill(-1);
for (let t = 0; t < ptri.length; t++) { const pg = pageOf.get(pc[pprim[(t / 3) | 0]]); if (pg !== undefined) ptPage[ptri[t]] = pg; }
for (let i = 0; i < pieces.pointCount; i++) { const k = ptPage[i]; if (k < 0) continue; for (let c = 0; c < 3; c++) pivots[k * 3 + c] += pieces.P[i * 3 + c]; counts[k]++; }
for (let i = 0; i < boulder.pointCount; i++) { for (let c = 0; c < 3; c++) pivots[BOULDER * 3 + c] += boulder.P[i * 3 + c]; counts[BOULDER]++; }
for (let k = 1; k < NP; k++) for (let c = 0; c < 3; c++) pivots[k * 3 + c] /= counts[k] || 1;

// ---------------------------------------------------------------- the mesh: one vertex per point and normal and flags
const pos = [], nrm = [], col = [], vpiece = [], idx = [], vkey = new Map();
const tintOf = s => hash(s * 31 + 7);
function addMesh(P, tri, nrmOf, colourOf, pageOfPoint, flagsOf) {
  for (let k = 0; k < tri.length; k++) {
    const i = tri[k], t = (k / 3) | 0, pg = pageOfPoint(i), n = nrmOf(k), f = flagsOf(t);
    const nq = [Math.round(n[0] * 127), Math.round(n[1] * 127), Math.round(n[2] * 127)];
    const key = `${pg}:${i}:${nq}:${f}`;
    let v = vkey.get(key);
    if (v === undefined) {
      v = vpiece.length; vkey.set(key, v);
      for (let c = 0; c < 3; c++) pos.push(P[i * 3 + c] - pivots[pg * 3 + c]);
      nrm.push(nq[0], nq[1], nq[2], f); col.push(...colourOf(i, n, f, t)); vpiece.push(pg);
    }
    idx.push(v);
  }
}
const b8 = x => Math.max(0, Math.min(255, Math.round(x * 255)));
const grime = (x, y, z, ny, ao, sky) => Math.min(1, Math.max(0, 0.62 * (1 - sky) * (1 - 0.6 * Math.max(0, ny)) + 0.42 * (blotch(x, y, z) - 0.35) + 0.5 * Math.max(0, 1 - y / 1.6) ** 2 + 0.25 * (1 - ao)));
// weathering of the pieces' outer points (by their number before the cut faces went)
const aoOf = new Float32Array(pieces.pointCount).fill(1), skyOf = new Float32Array(pieces.pointCount).fill(1);
{ const pid = weathered.points.data('pid'), ao = weathered.points.data('ao'), sky = weathered.points.data('sky'); for (let i = 0; i < weathered.pointCount; i++) { aoOf[pid[i]] = ao[i]; skyOf[pid[i]] = sky[i]; } }
{ // the platform
  const { tri, prim } = trianglesOf(platform), N = cornerNormals(platform.P, tri, new Int32Array(tri.length / 3)), st = platform.prims.data('stone');
  const ao = platformW.points.data('ao'), sky = platformW.points.data('sky'), P = platform.P;
  addMesh(P, tri, k => [N[k * 3], N[k * 3 + 1], N[k * 3 + 2]], (i, n, f, t) => [b8(ao[i]), b8(grime(P[i * 3], P[i * 3 + 1], P[i * 3 + 2], n[1], ao[i], sky[i])), b8(tintOf(st[prim[t]])), 0], () => 0, () => 4);
}
{ // the temple's pieces
  const keep = [], kprim = [];
  for (let t = 0; t < ptri.length / 3; t++) if (pageOf.has(pc[pprim[t]])) { keep.push(ptri[t * 3], ptri[t * 3 + 1], ptri[t * 3 + 2]); kprim.push(pprim[t]); }
  const tri = Uint32Array.from(keep), N = cornerNormals(pieces.P, tri, Int32Array.from(kprim, q => insideOf[q])), P = pieces.P;
  addMesh(P, tri, k => [N[k * 3], N[k * 3 + 1], N[k * 3 + 2]], (i, n, f, t) => f & 1 ? [255, 0, 128, 0] : [b8(aoOf[i]), b8(grime(P[i * 3], P[i * 3 + 1], P[i * 3 + 2], n[1], aoOf[i], skyOf[i])), b8(tintOf(partOf[kprim[t]])), 0], i => ptPage[i], t => insideOf[kprim[t]]);
}
{ // the boulder: the stone op's own normals (its points are split along sharp edges)
  const { tri } = trianglesOf(boulder), BN = boulder.points.data('N');
  addMesh(boulder.P, tri, k => [BN[tri[k] * 3], BN[tri[k] * 3 + 1], BN[tri[k] * 3 + 2]], () => [255, 0, 128, 0], () => BOULDER, () => 2);
}
const NV = vpiece.length, NT = idx.length / 3;
console.log(`  mesh: ${NV} vertices, ${NT} triangles, ${NP} pieces (${simulated.length} of the temple)  ${secs(t1)}`);

// ---------------------------------------------------------------- motion: each piece's rotation and displacement per frame
const fr = run.frames, FR = fr.times.length, FPS = fr.fps, F = fr.attribs.get('P').data, nRun = run.pointCount;
const rest = new Float32Array(nRun * 3); rest.set(hull.P); rest.set(boulder.P, hull.pointCount * 3);
const ptsOf = new Map(); for (let i = 0; i < hull.pointCount; i++) { const pg = pageOf.get(hullPiece[i]); let a = ptsOf.get(pg); if (!a) ptsOf.set(pg, a = []); a.push(i); }
ptsOf.set(BOULDER, Array.from({ length: boulder.pointCount }, (_, j) => hull.pointCount + j));
// three points of each piece far apart: a frame at rest and in every frame gives the rotation exactly
const tripod = new Map();
for (const [pg, ids] of ptsOf) {
  const at = i => [rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2]], d2 = (p, q) => (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;
  const c = [pivots[pg * 3], pivots[pg * 3 + 1], pivots[pg * 3 + 2]];
  const a = ids.reduce((m, i) => (d2(at(i), c) > d2(at(m), c) ? i : m), ids[0]), b = ids.reduce((m, i) => (d2(at(i), at(a)) > d2(at(m), at(a)) ? i : m), ids[0]);
  const area = i => { const u = at(b).map((v, q) => v - at(a)[q]), w = at(i).map((v, q) => v - at(a)[q]); return Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]); };
  tripod.set(pg, [a, b, ids.reduce((m, i) => (area(i) > area(m) ? i : m), ids[0])]);
}
const frameOf = (get, [a, b, c]) => {
  const A = get(a), B = get(b), C = get(c), e1 = B.map((v, q) => v - A[q]), l1 = Math.hypot(...e1); e1.forEach((v, q) => { e1[q] = v / l1; });
  const w = C.map((v, q) => v - A[q]), d = w[0] * e1[0] + w[1] * e1[1] + w[2] * e1[2], e2 = w.map((v, q) => v - d * e1[q]), l2 = Math.hypot(...e2); e2.forEach((v, q) => { e2[q] = v / l2; });
  return [e1, e2, [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]], A];
};
const quatOf = m => {   // rotation matrix (rows) to quaternion [x, y, z, w]
  const [[a, b, c], [d, e, f], [g, h, i]] = m, tr = a + e + i;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; return [(h - f) / s, (c - g) / s, (d - b) / s, s / 4]; }
  if (a > e && a > i) { const s = Math.sqrt(1 + a - e - i) * 2; return [s / 4, (b + d) / s, (c + g) / s, (h - f) / s]; }
  if (e > i) { const s = Math.sqrt(1 + e - a - i) * 2; return [(b + d) / s, s / 4, (f + h) / s, (c - g) / s]; }
  const s = Math.sqrt(1 + i - a - e) * 2; return [(c + g) / s, (f + h) / s, s / 4, (d - b) / s];
};
const DISP = new Float32Array(FR * NP * 3), QUAT = new Float32Array(FR * NP * 4), RM = new Float32Array(FR * NP * 9);
for (let k = 0; k < NP; k++) for (let f = 0; f < FR; f++) { QUAT[(f * NP + k) * 4 + 3] = 1; RM.set([1, 0, 0, 0, 1, 0, 0, 0, 1], (f * NP + k) * 9); }
for (const [pg, tp] of tripod) {
  const r = frameOf(i => [rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2]], tp), piv = [pivots[pg * 3], pivots[pg * 3 + 1], pivots[pg * 3 + 2]];
  let prev = null;
  for (let f = 0; f < FR; f++) {
    const o = f * nRun * 3, m = frameOf(i => [F[o + i * 3], F[o + i * 3 + 1], F[o + i * 3 + 2]], tp);
    // R = M * Rest^T (columns e1 e2 e3 in each)
    const R = [0, 1, 2].map(row => [0, 1, 2].map(col => m[0][row] * r[0][col] + m[1][row] * r[1][col] + m[2][row] * r[2][col]));
    const rel = piv.map((v, q) => v - r[3][q]), at = [0, 1, 2].map(q => m[3][q] + R[q][0] * rel[0] + R[q][1] * rel[1] + R[q][2] * rel[2]);
    let q = quatOf(R); const ql = Math.hypot(...q); q = q.map(v => v / ql);
    if (prev && prev[0] * q[0] + prev[1] * q[1] + prev[2] * q[2] + prev[3] * q[3] < 0) q = q.map(v => -v);   // one hemisphere frame to frame
    prev = q;
    for (let c = 0; c < 3; c++) DISP[(f * NP + pg) * 3 + c] = at[c] - piv[c];
    QUAT.set(q, (f * NP + pg) * 4); RM.set(R.flat(), (f * NP + pg) * 9);
  }
}
const place = (f, k, p) => { const m = RM.subarray((f * NP + k) * 9, (f * NP + k) * 9 + 9), l = [p[0] - pivots[k * 3], p[1] - pivots[k * 3 + 1], p[2] - pivots[k * 3 + 2]]; return [0, 1, 2].map(q => pivots[k * 3 + q] + DISP[(f * NP + k) * 3 + q] + m[q * 3] * l[0] + m[q * 3 + 1] * l[1] + m[q * 3 + 2] * l[2]); };
const speedAt = (f, k) => f === 0 ? 0 : Math.hypot(...[0, 1, 2].map(c => DISP[(f * NP + k) * 3 + c] - DISP[((f - 1) * NP + k) * 3 + c])) * FPS;
const velAt = (f, k) => f === 0 ? [0, 0, 0] : [0, 1, 2].map(c => (DISP[(f * NP + k) * 3 + c] - DISP[((f - 1) * NP + k) * 3 + c]) * FPS);
const xfDisp = new Uint16Array(FR * NP * 4), xfQuat = new Uint16Array(FR * NP * 4);
for (let f = 0; f < FR; f++) for (let k = 0; k < NP; k++) {
  const o = (f * NP + k);
  for (let c = 0; c < 3; c++) xfDisp[o * 4 + c] = f16(DISP[o * 3 + c]);
  xfDisp[o * 4 + 3] = f16(speedAt(f, k));
  for (let c = 0; c < 4; c++) xfQuat[o * 4 + c] = f16(QUAT[o * 4 + c]);
}
console.log(`  motion: ${FR} frames at ${FPS} fps  ${secs(t1)}`);

// ---------------------------------------------------------------- dust: where glue broke (fresh faces opening) and hard hits
// A piece has broken off when it no longer moves with any other piece of its stone (same rotation, and where that rotation
// takes it). Its cut faces then shed dust: emitters over them, by area, moving with the piece and puffing out along their
// normals. A hit is a jump in a piece's velocity between frames (more than 2.5 m/s, beyond what gravity adds): a ring of
// emitters round the piece's foot, thrown out along the ground, more for harder hits and bigger pieces.
const stoneOfPage = new Int32Array(NP).fill(-1);
for (let t = 0; t < pprim.length; t++) { const pg = pageOf.get(pc[pprim[t]]); if (pg !== undefined) stoneOfPage[pg] = partOf[pprim[t]]; }
const byStone = new Map(); for (let k = 1; k < BOULDER; k++) { let a = byStone.get(stoneOfPage[k]); if (!a) byStone.set(stoneOfPage[k], a = []); a.push(k); }
const together = (f, j, k) => {
  const o = (f * NP + j) * 4, p = (f * NP + k) * 4, dq = Math.abs(QUAT[o] * QUAT[p] + QUAT[o + 1] * QUAT[p + 1] + QUAT[o + 2] * QUAT[p + 2] + QUAT[o + 3] * QUAT[p + 3]);
  if (dq < 0.99995) return false;
  const pj = place(f, j, [pivots[k * 3], pivots[k * 3 + 1], pivots[k * 3 + 2]]);
  return Math.hypot(...[0, 1, 2].map(q => pj[q] - pivots[k * 3 + q] - DISP[(f * NP + k) * 3 + q])) < 0.01;
};
const breakFrame = new Int32Array(NP).fill(-1);
for (const ks of byStone.values()) {
  if (ks.length < 2) continue;
  for (const k of ks) for (let f = 1; f < FR; f++) { if (!ks.some(j => j !== k && together(f, j, k))) { breakFrame[k] = f; break; } }
}
// cut-face triangles of each piece (for the release emitters)
const cutTris = new Map();
for (let t = 0; t < ptri.length / 3; t++) { if (!insideOf[pprim[t]]) continue; const pg = pageOf.get(pc[pprim[t]]); if (pg === undefined) continue; let a = cutTris.get(pg); if (!a) cutTris.set(pg, a = []); a.push(t); }
const E = [];
const DENS = 30, MAXP = 24;
let released = 0;
for (let k = 1; k < BOULDER; k++) {
  const f = breakFrame[k]; if (f < 0) continue;
  const list = cutTris.get(k) ?? [], areas = list.map(t => { const a = ptri[t * 3] * 3, b = ptri[t * 3 + 1] * 3, c = ptri[t * 3 + 2] * 3, P = pieces.P; const u = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], v = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]]; return Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2; });
  const total = areas.reduce((a, b) => a + b, 0), n = Math.min(MAXP, Math.round(total * DENS + rnd()));
  const vel = velAt(Math.min(f + 1, FR - 1), k), m = RM.subarray((f * NP + k) * 9, (f * NP + k) * 9 + 9);
  for (let e = 0; e < n; e++) {
    let x = rnd() * total, j = 0; while (j < areas.length - 1 && x > areas[j]) { x -= areas[j]; j++; }
    const t = list[j], P = pieces.P, a = ptri[t * 3] * 3, b = ptri[t * 3 + 1] * 3, c = ptri[t * 3 + 2] * 3;
    let r1 = rnd(), r2 = rnd(); if (r1 + r2 > 1) { r1 = 1 - r1; r2 = 1 - r2; }
    const p = [0, 1, 2].map(q => P[a + q] + (P[b + q] - P[a + q]) * r1 + (P[c + q] - P[a + q]) * r2);
    const u = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], v = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
    const nn = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], nl = Math.hypot(...nn) || 1;
    const wn = [0, 1, 2].map(q => (m[q * 3] * nn[0] + m[q * 3 + 1] * nn[1] + m[q * 3 + 2] * nn[2]) / nl), puff = 0.3 + 1.3 * rnd();
    const wp = place(f, k, p);
    E.push([wp[0], wp[1], wp[2], fr.times[f], vel[0] * 0.35 + wn[0] * puff, vel[1] * 0.35 + wn[1] * puff, vel[2] * 0.35 + wn[2] * puff, 0.35 + 0.45 * rnd()]);
    released++;
  }
}
// hits
const sizeOf = new Float32Array(NP);
for (const [pg, ids] of ptsOf) { let r = 0; for (const i of ids) r = Math.max(r, Math.hypot(rest[i * 3] - pivots[pg * 3], rest[i * 3 + 1] - pivots[pg * 3 + 1], rest[i * 3 + 2] - pivots[pg * 3 + 2])); sizeOf[pg] = 2 * r; }
let hits = 0;
for (let k = 1; k < BOULDER; k++) for (let f = 1; f < FR - 1; f++) {
  const v0 = velAt(f, k), v1 = velAt(f + 1, k), dv = Math.hypot(v1[0] - v0[0], v1[1] - v0[1] + 9.81 / FPS, v1[2] - v0[2]);
  if (dv < 2.5) continue;
  hits++;
  const w = Math.min(1, Math.max(0.1, dv / 12)) * Math.min(1.3, Math.max(0.25, sizeOf[k] / 1.2)), reps = Math.max(1, Math.min(12, Math.round(w * 10)));
  const c = [0, 1, 2].map(q => pivots[k * 3 + q] + DISP[(f * NP + k) * 3 + q]);
  for (let e = 0; e < reps; e++) {
    let sx = rnd() * 2 - 1, sy = Math.abs(rnd() * 2 - 1) * 0.3, sz = rnd() * 2 - 1; const sl = Math.hypot(sx, sy, sz) || 1; sx /= sl; sy /= sl; sz /= sl;
    const s = (1 + 3.5 * w) * (0.4 + 0.9 * rnd());
    E.push([c[0] + sx * sizeOf[k] * 0.45, Math.max(c[1] - sizeOf[k] * 0.35, 0.08), c[2] + sz * sizeOf[k] * 0.45, fr.times[f] + rnd() / FPS, sx * s + v1[0] * 0.15, sy * s + v1[1] * 0.15, sz * s + v1[2] * 0.15, 0.8 + w]);
  }
}
E.sort((a, b) => a[3] - b[3]);
const dust = new Uint16Array(E.length * 8); E.forEach((e, i) => e.forEach((v, c) => { dust[i * 8 + c] = f16(v); }));
console.log(`  dust: ${E.length} emitters (${released} where glue broke, ${E.length - released} from ${hits} hits), ${breakFrame.filter(f => f >= 0).length} pieces broke off  ${secs(t1)}`);

// ---------------------------------------------------------------- the desert's loose stones: eight shapes, each about its own point
const field = V.get('field_stones'), fieldMeta = [];
const fPos = [], fNrm = [], fIdx = [];
{
  const st = field.points.data('stone'), S = field.points.data('S'), place = field.points.data('place'), FN = field.points.data('N'), { tri } = trianglesOf(field);
  const kinds = Math.max(...st) + 1;
  for (let k = 0; k < kinds; k++) {
    const map = new Map(), v0 = fPos.length / 3, i0 = fIdx.length;
    let h = 0;
    for (let t = 0; t < tri.length; t += 3) {
      if (st[tri[t]] !== k) continue;
      for (let c = 0; c < 3; c++) {
        const i = tri[t + c];
        if (!map.has(i)) { map.set(i, map.size); for (let q = 0; q < 3; q++) fPos.push(field.P[i * 3 + q] - place[i * 3 + q]); fNrm.push(Math.round(FN[i * 3] * 127), Math.round(FN[i * 3 + 1] * 127), Math.round(FN[i * 3 + 2] * 127), 0); h = S[i * 3 + 1]; }
        fIdx.push(map.get(i));
      }
    }
    fieldMeta.push({ vertex: v0, vertices: map.size, index: i0, indices: fIdx.length - i0, halfHeight: +h.toFixed(3) });
  }
}

// ---------------------------------------------------------------- write
mkdirSync(DATA, { recursive: true });
const files = {
  'mesh_pos.bin': Float32Array.from(pos), 'mesh_nrm.bin': Int8Array.from(nrm), 'mesh_col.bin': Uint8Array.from(col), 'mesh_piece.bin': Uint16Array.from(vpiece),
  'mesh_idx.bin': Uint32Array.from(idx), 'pivot.bin': pivots, 'xf_disp.bin': xfDisp, 'xf_quat.bin': xfQuat, 'dust.bin': dust,
  'field_pos.bin': Float32Array.from(fPos), 'field_nrm.bin': Int8Array.from(fNrm), 'field_idx.bin': Uint16Array.from(fIdx),
};
const from = { graph: graphRef, nodes: ['pieces', 'hull_points', 'platform', 'boulder', 'collapse', 'pieces_sky', 'platform_sky', 'field_stones'] };
let bytes = 0;
for (const [name, a] of Object.entries(files)) { writeFileSync(DATA + name, new Uint8Array(a.buffer, a.byteOffset, a.byteLength)); recordOutput(DATA + name, from); bytes += a.byteLength; }
const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
for (let i = 0; i < pieces.pointCount; i++) for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], pieces.P[i * 3 + c]); hi[c] = Math.max(hi[c], pieces.P[i * 3 + c]); }
const dir = L.BOULDER.dir, dl = Math.hypot(...dir);
const meta = {
  made: 'Daedala (scenes/temple.ts, collapse.ts, weather.ts; bake.mjs)', fps: FPS, frames: FR, pieces: NP, verts: NV, tris: NT, dust: E.length, dust_release: released, dust_impact: E.length - released,
  params, boulder: { piece: BOULDER, start: L.BOULDER.start, velocity: dir.map(c => +(c / dl * params.boulderSpeed).toFixed(3)), radius: +(sizeOf[BOULDER] / 2).toFixed(3), tonnes: +((boulder.detail.stone?.perStone?.[0]?.volume ?? 0) * L.BOULDER.density / 1000).toFixed(1) },
  temple: { width: L.W, depth: L.D, apex: +L.APEX.toFixed(3), columns: L.columns().length, stones: byStone.size },
  bounds: [lo, hi], broken: run.detail.rigid.broken, field: fieldMeta,
  files: { mesh_pos: 'f32 x3 piece-local', mesh_nrm: 'i8 x4 (normal, flags: bit0 inside, bits1-2 kind: 0 marble, 1 boulder, 2 platform)', mesh_col: 'u8 x4 (ao, grime, tint, 0)', mesh_piece: 'u16', mesh_idx: 'u32', pivot: 'f32 x3 per piece', xf_disp: 'f16 x4 [frame][piece] (dx,dy,dz,speed)', xf_quat: 'f16 x4 [frame][piece]', dust: 'f16 x8 (pos, t0, vel, size)', field_pos: 'f32 x3 about each stone\'s middle', field_nrm: 'i8 x4', field_idx: 'u16 per stone (meta.field)' },
};
meta.bytes = bytes + 1200;   // the files and this one, for the loading bar
writeFileSync(DATA + 'meta.json', JSON.stringify(meta, null, 1));
recordOutput(DATA + 'meta.json', from);
console.log(`destruction: ${(bytes / 1e6).toFixed(1)} MB in web/public/data/ (${NP} pieces, ${NV} vertices, ${NT} triangles, ${FR} frames, ${E.length} dust emitters) in ${secs(T0)}`);
await closeGpu?.();
