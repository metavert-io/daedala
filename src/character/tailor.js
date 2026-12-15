// The seams a garment really has, drawn on its mesh: lines on its surface (along a limb on one side of it, round a limb
// or the trunk, or through points on its front or back), and for each vertex the signed distance to the nearest one, how
// far along it, and how its seam is stitched, so a material stitches real seams only (not every border of the mesh's uv
// islands). Plain JavaScript, browser-safe, deterministic.
//
//   lineAlong(positions, { axis, dir, from, to, samples, slab, keep, index }) -> points
//     the surface's outermost point in `dir` at each step along a polyline axis ([p0, p1, ...], e.g. a leg's hip, knee
//     and ankle): an outer leg seam (dir: away from the body's middle), an inseam (toward it), a sleeve's underarm seam
//     dir: [x, y, z] or (t, centre) => [x, y, z]; from, to: the fraction of the axis covered; keep(i): which vertices count
//     With `index` (the triangles; kept where all three corners are) each point is where the surface is first met going
//     out from the axis along `dir`, exact on a coarse mesh (else the outermost vertices in a slab `slab` thick, which
//     wander from side to side where the vertices are centimetres apart)
//   lineAround(positions, { at, axis, samples, slab, keep, index }) -> points (closed): the surface's outline round an
//     axis through `at`: a waistband's seam, a cuff, a yoke round the back (with `index`: exact, as lineAlong)
//   lineThrough(positions, { points, side, samples, radius, keep, index }) -> points: through [x, y] points on the front
//     (side 'front': the surface's front-most points there) or the back, or [x, z] points on the top ('top': the highest),
//     the curve between them sampled and put onto the surface likewise: a front pocket's scoop, a back yoke's V, a centre
//     back seam, a shoulder seam. With `index` (the triangles) each sample is put exactly where the surface is first met
//     (else from the vertices within `radius`, which on a coarse mesh can jump to another part of it)
//   smoothLine(points, passes) -> points          (a vertex-snapped line made smooth; ends kept)
//   seamField(positions, normals, seams, { reach, keep, edge }) -> Float32Array(n * 4), per vertex
//     [signed distance to the nearest seam (m; + on its stitched side), how far along that seam (m), the distance to the
//     nearest open edge (`edge[i]` when given, else reach), the seam's rows]; reach where no seam is within reach.
//     seams: [{ points, closed, rows, flip, keep }]: rows 1 or 2 (rows of topstitching on the + side), -1 or -2 (on
//     each side), 0 (a plain seam, no topstitching); the + side is to the left walking along the line with the surface's
//     normal up (flip: true turns it); keep(i): the vertices this seam is on (a garment's own)
//   seamMap(mesh, { size, lines, borders, ... }) -> a texture of the seams' and open edges' distances over the uv layout,
//     for a material to read at the pixel (below: a garment's triangles are much wider than its seams)
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = a => Math.hypot(a[0], a[1], a[2]);
const nrm = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const P = (positions, i) => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];

// a point at fraction t along a polyline, and the polyline's direction there
function alongPolyline(axis, t) {
  const L = []; let tot = 0;
  for (let i = 0; i < axis.length - 1; i++) { const l = len(sub(axis[i + 1], axis[i])); L.push(l); tot += l; }
  let d = Math.max(0, Math.min(1, t)) * tot;
  for (let i = 0; i < L.length; i++) {
    if (d <= L[i] || i === L.length - 1) { const u = L[i] > 0 ? Math.min(1, d / L[i]) : 0; return { c: add(axis[i], sub(axis[i + 1], axis[i]), u), a: nrm(sub(axis[i + 1], axis[i])) }; }
    d -= L[i];
  }
  return { c: axis[0], a: [0, 1, 0] };
}
// the surface's point furthest along d among the vertices in a slab across axis a at c (the three furthest, weighted, so
// the line is not stepped by the mesh's edges)
function outermost(positions, keep, c, a, d, slab) {
  const n = positions.length / 3, top = [];
  for (let i = 0; i < n; i++) {
    if (keep && !keep(i)) continue;
    const r = sub(P(positions, i), c);
    if (Math.abs(dot(r, a)) > slab) continue;
    const s = dot(r, d);
    if (top.length < 3 || s > top[2].s) { top.push({ s, i }); top.sort((x, y) => y.s - x.s); if (top.length > 3) top.pop(); }
  }
  if (!top.length) return null;
  let w = 0, p = [0, 0, 0];
  for (const { s, i } of top) { const k = Math.exp((s - top[0].s) / 0.002); w += k; p = add(p, P(positions, i), k); }
  return p.map(x => x / w);
}

// the kept triangles (all three corners kept), and the surface's first point out from c along d among them
function keptTriangles(index, keep) {
  const out = [];
  for (let t = 0; t < index.length; t += 3) if (!keep || (keep(index[t]) && keep(index[t + 1]) && keep(index[t + 2]))) out.push(t);
  return out;
}
function firstOut(positions, index, tris, c, d) {
  let best = Infinity;
  for (const t of tris) {
    const A = P(positions, index[t]), e1 = sub(P(positions, index[t + 1]), A), e2 = sub(P(positions, index[t + 2]), A);
    const p = cross(d, e2), det = dot(e1, p); if (Math.abs(det) < 1e-14) continue;
    const s = sub(c, A), u = dot(s, p) / det; if (u < -1e-6 || u > 1 + 1e-6) continue;
    const q = cross(s, e1), v = dot(d, q) / det; if (v < -1e-6 || u + v > 1 + 1e-6) continue;
    const h = dot(e2, q) / det; if (h > 0 && h < best) best = h;
  }
  return best < Infinity ? add(c, d, best) : null;
}

export function lineAlong(positions, { axis, dir, from = 0, to = 1, samples = 48, slab = 0.012, keep = null, index = null } = {}) {
  const out = [], tris = index ? keptTriangles(index, keep) : null;
  for (let s = 0; s <= samples; s++) {
    const t = from + (to - from) * s / samples, { c, a } = alongPolyline(axis, t);
    let d = typeof dir === 'function' ? dir(t, c) : dir; d = nrm(add(d, a, -dot(d, a)));
    const p = tris ? firstOut(positions, index, tris, c, d) : outermost(positions, keep, c, a, d, slab);
    if (p) out.push(p);
  }
  return smoothLine(out, 3);
}

export function lineAround(positions, { at, axis = [0, 1, 0], samples = 72, slab = 0.008, keep = null, up = null, index = null } = {}) {
  const a = nrm(axis), ref = up ?? (Math.abs(a[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]);
  const u = nrm(add(ref, a, -dot(ref, a))), w = cross(a, u), out = [], tris = index ? keptTriangles(index, keep) : null;
  for (let s = 0; s < samples; s++) {
    const th = s / samples * Math.PI * 2, d = add(u.map(x => x * Math.cos(th)), w, Math.sin(th));
    const p = tris ? firstOut(positions, index, tris, at, d) : outermost(positions, keep, at, a, d, slab);
    if (p) out.push(p);
  }
  return smoothLine(out, 2, true);
}

export function lineThrough(positions, { points, side = 'front', samples = 40, radius = 0.012, keep = null, index = null } = {}) {
  // (the curve through the given [x, y] points: a Catmull-Rom spline in x and y, each sample pushed onto the surface)
  const pts = points.map(p => [p[0], p[1]]), out = [], n = positions.length / 3, sg = side === 'back' ? -1 : 1;
  // (the two coordinates given, and the one found: depth for the front and back, height for the top)
  const [ia, ib, ic] = side === 'top' ? [0, 2, 1] : [0, 1, 2];
  const cr = (p0, p1, p2, p3, t) => [0, 1].map(k => 0.5 * (2 * p1[k] + (-p0[k] + p2[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t * t + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t * t * t));
  const segs = Math.max(1, pts.length - 1), per = Math.max(2, Math.round(samples / segs));
  // (with the triangles: each sample's point where the surface is first met coming in from the front, the back or above,
  // exact however far apart the vertices are)
  const tris = index ? keptTriangles(index, keep) : null;
  const firstHit = (q) => {
    let best = -Infinity;
    for (const t of tris) {
      const A = P(positions, index[t]), B = P(positions, index[t + 1]), C = P(positions, index[t + 2]);
      // (the triangle seen along the found axis: the point (q) inside it, and its depth there)
      const ax = [A[ia], A[ib]], bx = [B[ia], B[ib]], cx = [C[ia], C[ib]];
      const d = (bx[1] - cx[1]) * (ax[0] - cx[0]) + (cx[0] - bx[0]) * (ax[1] - cx[1]); if (Math.abs(d) < 1e-14) continue;
      const l0 = ((bx[1] - cx[1]) * (q[0] - cx[0]) + (cx[0] - bx[0]) * (q[1] - cx[1])) / d, l1 = ((cx[1] - ax[1]) * (q[0] - cx[0]) + (ax[0] - cx[0]) * (q[1] - cx[1])) / d, l2 = 1 - l0 - l1;
      if (l0 < -1e-9 || l1 < -1e-9 || l2 < -1e-9) continue;
      const h = (l0 * A[ic] + l1 * B[ic] + l2 * C[ic]) * sg; if (h > best) best = h;
    }
    return best;
  };
  for (let i = 0; i < segs; i++) for (let k = 0; k < per + (i === segs - 1 ? 1 : 0); k++) {
    const t = k / per, q = pts.length === 1 ? pts[0] : cr(pts[Math.max(0, i - 1)], pts[i], pts[Math.min(pts.length - 1, i + 1)], pts[Math.min(pts.length - 1, i + 2)], t);
    if (tris) { const h = firstHit(q); if (h > -Infinity) { const o = []; o[ia] = q[0]; o[ib] = q[1]; o[ic] = h * sg; out.push(o); } continue; }
    let best = null, z = -Infinity, wsum = 0, acc = [0, 0, 0];
    for (let j = 0; j < n; j++) {
      if (keep && !keep(j)) continue;
      const x = positions[j * 3 + ia], y = positions[j * 3 + ib], dz = positions[j * 3 + ic] * sg;
      const d = Math.hypot(x - q[0], y - q[1]); if (d > radius) continue;
      if (dz > z) { z = dz; best = j; }
    }
    if (best == null) continue;
    // (the front-most vertices near it, weighted toward the nearest in x, y: the surface's depth there)
    for (let j = 0; j < n; j++) {
      if (keep && !keep(j)) continue;
      const x = positions[j * 3 + ia], y = positions[j * 3 + ib], dz = positions[j * 3 + ic] * sg;
      const d = Math.hypot(x - q[0], y - q[1]); if (d > radius || dz < z - 0.03) continue;
      const w = Math.exp(-((d / (radius * 0.4)) ** 2)) * Math.exp((dz - z) / 0.004); wsum += w; acc[2] += dz * w;
    }
    const o = []; o[ia] = q[0]; o[ib] = q[1]; o[ic] = (wsum > 0 ? acc[2] / wsum : z) * sg; out.push(o);
  }
  return out;
}

export function smoothLine(points, passes = 2, closed = false) {
  let p = points.map(x => x.slice());
  for (let k = 0; k < passes; k++) {
    const q = p.map(x => x.slice()), n = p.length;
    for (let i = 0; i < n; i++) {
      if (!closed && (i === 0 || i === n - 1)) continue;
      const a = p[(i - 1 + n) % n], b = p[(i + 1) % n];
      for (let c = 0; c < 3; c++) q[i][c] = p[i][c] * 0.5 + (a[c] + b[c]) * 0.25;
    }
    p = q;
  }
  return p;
}

export function seamField(positions, normals, seams, { reach = 0.05, keep = null, edge = null } = {}) {
  const n = positions.length / 3, out = new Float32Array(n * 4);
  // the seams' segments, each with its arc length at its start, in a grid of cells `reach` wide
  const segs = [], cell = reach, grid = new Map(), key = (x, y, z) => `${x},${y},${z}`;
  seams.forEach((S, si) => {
    const pts = S.points; if (!pts || pts.length < 2) return;
    let arc = 0;
    const m = S.closed ? pts.length : pts.length - 1;
    for (let i = 0; i < m; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length], l = len(sub(b, a)); if (l < 1e-6) continue;
      const g = { a, b, l, arc, si, t: nrm(sub(b, a)) };
      segs.push(g); arc += l;
      const lo = [0, 1, 2].map(c => Math.floor((Math.min(a[c], b[c]) - reach) / cell)), hi = [0, 1, 2].map(c => Math.floor((Math.max(a[c], b[c]) + reach) / cell));
      for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) { const k = key(x, y, z); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(segs.length - 1); }
    }
  });
  for (let i = 0; i < n; i++) {
    out[i * 4] = reach; out[i * 4 + 1] = 0; out[i * 4 + 2] = edge ? edge[i] : reach; out[i * 4 + 3] = 0;
    if (keep && !keep(i)) continue;
    const p = P(positions, i), list = grid.get(key(Math.floor(p[0] / cell), Math.floor(p[1] / cell), Math.floor(p[2] / cell)));
    if (!list) continue;
    let best = null;
    for (const k of list) {
      const g = segs[k], S = seams[g.si]; if (S.keep && !S.keep(i)) continue;
      const u = Math.max(0, Math.min(g.l, dot(sub(p, g.a), g.t))), q = add(g.a, g.t, u), d = len(sub(p, q));
      if (d < reach && (!best || d < best.d)) best = { d, g, u, q };
    }
    if (!best) continue;
    const N = nrm([normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2]]), side = cross(N, best.g.t), S = seams[best.g.si];
    const sgn = (dot(sub(p, best.q), side) >= 0 ? 1 : -1) * (S.flip ? -1 : 1);
    out[i * 4] = best.d * sgn; out[i * 4 + 1] = best.g.arc + best.u; out[i * 4 + 3] = S.rows ?? 1;
  }
  return out;
}

// A garment's seams and edges as a texture (its uv layout), so a material draws them at the pixel, not from values at
// the vertices: a garment's triangles are centimetres across while a seam's groove, its ridge and its rows of stitching
// are millimetres wide, and a field interpolated between vertices whose nearest seams differ crosses zero inside a
// triangle, where it draws a seam that is not there (a straight-edged patch of ridge, groove and stitching).
//   seamMap({ positions, normals, uvs, index }, { size, lines, borders, reach, seam, edge, below, angle, dilate })
//     -> { width, height, data (Uint8Array RGBA), seam, edge, below, texel, covered, overlap }
//   mesh: the garment in its rest pose; uvs as the material samples them (u across, v down from the top row)
//   lines: designed seams, as seamField takes them ({ points, closed, rows, flip, keep(vertex) }); a pixel takes a line
//     only where the surface faces the same way as at the line (within `angle` degrees), so a seam on one limb does not
//     reach across to the body or the other limb
//   borders(vertex) -> rows | null: the uv islands' borders that are seams, for the island the vertex is on: rows > 0
//     stitched on one side (the lower numbered island's; for an island meeting itself, the side lower in its uv layout),
//     the other side a plain seam; < 0 stitched each side; 0 plain both sides; null not drawn (a garment whose seams are
//     designed lines). Each pixel measures only its own island's borders and open edges
//   Each pixel: red the signed distance to the nearest seam (+ on its stitched side; 0.5 + d / 2 seam), green the same
//   distance unsigned (d / seam), blue the distance to the nearest open edge of its own island ((d + below) / (edge +
//   below)), alpha 255. Where two seams' sides meet, the red changes sign between pixels far from both; green says so
//   (|red| well under green: not a seam). Pixels round each island (`dilate` of them) carry its field on outward (the
//   borders' and edges' distances negative there), so a filtered lookup at an island's edge is exact. `texel`: metres of
//   cloth per pixel (the larger ones); `overlap`: pixels two islands claim.
export function seamMap(mesh, { size = 1024, width = size, height = size, lines = [], borders = null, reach = 0.05, seam = 0.02, edge = 0.032, below = 0.004, angle = 75, dilate = 8 } = {}) {
  const { positions: Pp, normals: Nn, uvs: U, index: I } = mesh, n = Pp.length / 3, nT = I.length / 3, W = width, H = height;
  const cosA = Math.cos(angle * Math.PI / 180);
  // vertices at one place with one uv are one (a mesh may be split where its uvs are not: that is no seam), then the uv
  // islands, each numbered by its lowest vertex
  const key = i => `${Math.round(Pp[i * 3] * 1e5)},${Math.round(Pp[i * 3 + 1] * 1e5)},${Math.round(Pp[i * 3 + 2] * 1e5)}`;
  const welds = new Map(), wid = new Int32Array(n);
  for (let i = 0; i < n; i++) { const k = `${key(i)}|${Math.round(U[i * 2] * 1e5)},${Math.round(U[i * 2 + 1] * 1e5)}`; if (!welds.has(k)) welds.set(k, i); wid[i] = welds.get(k); }
  const par = Int32Array.from({ length: n }, (_, i) => i), find = x => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
  for (let i = 0; i < n; i++) par[find(i)] = find(wid[i]);
  for (let t = 0; t < nT; t++) { const a = find(I[t * 3]); par[find(I[t * 3 + 1])] = a; par[find(I[t * 3 + 2])] = a; }
  const low = new Int32Array(n).fill(n); for (let i = 0; i < n; i++) { const r = find(i); if (i < low[r]) low[r] = i; }
  const island = Int32Array.from({ length: n }, (_, i) => low[find(i)]);
  // the islands' borders: edges used by one triangle; a seam where another border lies at the same place, else open
  const edges = new Map();
  for (let t = 0; t < nT; t++) for (let e = 0; e < 3; e++) {
    const a = wid[I[t * 3 + e]], b = wid[I[t * 3 + (e + 1) % 3]], c = I[t * 3 + (e + 2) % 3], k = a < b ? `${a}_${b}` : `${b}_${a}`;
    const r = edges.get(k); if (r) r.n++; else edges.set(k, { a, b, c, n: 1 });
  }
  const bnd = [...edges.values()].filter(e => e.n === 1), byPlace = new Map();
  for (const e of bnd) { const k = [key(e.a), key(e.b)].sort().join('|'); e.place = k; if (!byPlace.has(k)) byPlace.set(k, []); byPlace.get(k).push(e); }
  const uvMid = e => [(U[e.a * 2] + U[e.b * 2]) / 2, (U[e.a * 2 + 1] + U[e.b * 2 + 1]) / 2];
  const seg = (A, B, extra) => { const l = len(sub(B, A)); return l < 1e-7 ? null : { a: A, b: B, l, t: nrm(sub(B, A)), ...extra }; };
  // (a border's way into its island: from the edge toward its triangle's third corner, across the edge)
  const inward = (A, t, C) => { const v = sub(C, A); return nrm(add(v, t, -dot(v, t))); };
  const borderSegs = [], openSegs = [];
  for (const e of bnd) {
    const A = P(Pp, e.a), B = P(Pp, e.b), other = byPlace.get(e.place).find(x => x !== e), isl = island[e.a];
    const w = inward(A, nrm(sub(B, A)), P(Pp, e.c));
    if (!other) { const s = seg(A, B, { island: isl, w }); if (s) openSegs.push(s); continue; }
    const rows = borders ? borders(e.a) : null; if (rows == null) continue;
    const oi = island[other.a];
    let mine;
    if (oi !== isl) mine = isl < oi;
    else { const m0 = uvMid(e), m1 = uvMid(other); mine = m0[0] < m1[0] - 1e-9 || (Math.abs(m0[0] - m1[0]) <= 1e-9 && m0[1] < m1[1]); }
    const s = seg(A, B, { island: isl, w, sign: rows < 0 ? 1 : rows > 0 && mine ? 1 : -1 }); if (s) borderSegs.push(s);
  }
  // the designed lines' segments, each with the surface's normal under it (its nearest kept vertex's)
  const vcell = 0.02, vgrid = new Map(), vk = (x, y, z) => `${Math.floor(x / vcell)},${Math.floor(y / vcell)},${Math.floor(z / vcell)}`;
  for (let i = 0; i < n; i++) { const k = vk(Pp[i * 3], Pp[i * 3 + 1], Pp[i * 3 + 2]); if (!vgrid.has(k)) vgrid.set(k, []); vgrid.get(k).push(i); }
  const normalAt = (p, keep) => {
    let best = -1, bd = Infinity; const c = p.map(x => Math.floor(x / vcell));
    for (let r = 1; r <= 3 && best < 0; r++) for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) for (let k = -r; k <= r; k++) for (const v of vgrid.get(`${c[0] + i},${c[1] + j},${c[2] + k}`) ?? []) {
      if (keep && !keep(v)) continue; const d = len(sub(P(Pp, v), p)); if (d < bd) { bd = d; best = v; }
    }
    return best < 0 ? null : nrm(P(Nn, best));
  };
  const lineSegs = [];
  lines.forEach((S, li) => {
    const pts = S.points; if (!pts || pts.length < 2) return;
    const ns = pts.map(p => normalAt(p, S.keep));
    const m = S.closed ? pts.length : pts.length - 1;
    for (let i = 0; i < m; i++) {
      const j = (i + 1) % pts.length, na = ns[i], nb = ns[j];
      const s = seg(pts[i], pts[j], { line: li, flip: S.flip ? -1 : 1, n: na && nb ? nrm(add(na, nb)) : na ?? nb }); if (s) lineSegs.push(s);
    }
  });
  // (each kind of segment in a grid of cells `reach` wide)
  const gridOf = list => {
    const g = new Map();
    list.forEach((s, k) => {
      const lo = [0, 1, 2].map(c => Math.floor((Math.min(s.a[c], s.b[c]) - reach) / reach)), hi = [0, 1, 2].map(c => Math.floor((Math.max(s.a[c], s.b[c]) + reach) / reach));
      for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) { const q = `${x},${y},${z}`; if (!g.has(q)) g.set(q, []); g.get(q).push(k); }
    });
    return g;
  };
  const gLines = gridOf(lineSegs), gBorders = gridOf(borderSegs), gOpen = gridOf(openSegs);
  const near = (s, p) => { const u = Math.max(0, Math.min(s.l, dot(sub(p, s.a), s.t))), q = add(s.a, s.t, u); return { d: len(sub(p, q)), q }; };
  // which lines each triangle takes (its first vertex's garment)
  const keepT = new Uint8Array(nT * Math.max(1, lines.length));
  for (let t = 0; t < nT; t++) lines.forEach((S, li) => { keepT[t * lines.length + li] = !S.keep || S.keep(I[t * 3]) ? 1 : 0; });
  // the triangles in the uv layout, each pixel's centre: which triangle, where in it
  const tri = new Int32Array(W * H).fill(-1), B0 = new Float32Array(W * H), B1 = new Float32Array(W * H);
  const uvT = t => [0, 1, 2].map(c => [U[I[t * 3 + c] * 2] * W - 0.5, U[I[t * 3 + c] * 2 + 1] * H - 0.5]);
  const baryOf = (q, x, y) => {
    const [a, b, c] = q, d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]); if (Math.abs(d) < 1e-12) return null;
    const l0 = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / d, l1 = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / d;
    return [l0, l1, 1 - l0 - l1];
  };
  let overlap = 0, covered = 0;
  const texM = [];
  for (let t = 0; t < nT; t++) {
    const q = uvT(t), x0 = Math.max(0, Math.ceil(Math.min(q[0][0], q[1][0], q[2][0]))), x1 = Math.min(W - 1, Math.floor(Math.max(q[0][0], q[1][0], q[2][0])));
    const y0 = Math.max(0, Math.ceil(Math.min(q[0][1], q[1][1], q[2][1]))), y1 = Math.min(H - 1, Math.floor(Math.max(q[0][1], q[1][1], q[2][1])));
    const areaUV = Math.abs((q[1][0] - q[0][0]) * (q[2][1] - q[0][1]) - (q[2][0] - q[0][0]) * (q[1][1] - q[0][1])) / 2;
    const A3 = len(cross(sub(P(Pp, I[t * 3 + 1]), P(Pp, I[t * 3])), sub(P(Pp, I[t * 3 + 2]), P(Pp, I[t * 3])))) / 2;
    if (areaUV > 1e-9) texM.push([Math.sqrt(A3 / areaUV), A3]);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const b = baryOf(q, x, y); if (!b || b[0] < -1e-6 || b[1] < -1e-6 || b[2] < -1e-6) continue;
      const k = y * W + x;
      if (tri[k] < 0) covered++; else if (island[I[tri[k] * 3]] !== island[I[t * 3]]) overlap++;
      tri[k] = t; B0[k] = b[0]; B1[k] = b[1];
    }
  }
  // (the pixels round each island: their triangle the nearest covered pixel's, their place carried on out of it)
  const inside = new Uint8Array(W * H); for (let k = 0; k < W * H; k++) if (tri[k] >= 0) inside[k] = 1;
  let front = []; for (let k = 0; k < W * H; k++) if (inside[k]) front.push(k);
  for (let r = 0; r < dilate && front.length; r++) {
    const next = [];
    for (const k of front) {
      const x = k % W, y = (k - x) / W;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]]) {
        const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= W || Y >= H) continue;
        const k2 = Y * W + X; if (tri[k2] >= 0) continue;
        const t = tri[k], b = baryOf(uvT(t), X, Y); if (!b) continue;
        tri[k2] = t; B0[k2] = b[0]; B1[k2] = b[1]; next.push(k2);
      }
    }
    front = next;
  }
  // each pixel's distances
  const data = new Uint8Array(W * H * 4), enc = v => Math.max(0, Math.min(255, Math.round(v * 255)));
  const cellOf = p => p.map(x => Math.floor(x / reach));
  for (let k = 0; k < W * H; k++) {
    data[k * 4 + 3] = 255;
    const t = tri[k];
    if (t < 0) { data[k * 4] = 255; data[k * 4 + 1] = 255; data[k * 4 + 2] = 255; continue; }
    const b = [B0[k], B1[k], 1 - B0[k] - B1[k]], i3 = [I[t * 3], I[t * 3 + 1], I[t * 3 + 2]];
    const p = [0, 1, 2].map(c => b[0] * Pp[i3[0] * 3 + c] + b[1] * Pp[i3[1] * 3 + c] + b[2] * Pp[i3[2] * 3 + c]);
    const N = nrm([0, 1, 2].map(c => b[0] * Nn[i3[0] * 3 + c] + b[1] * Nn[i3[1] * 3 + c] + b[2] * Nn[i3[2] * 3 + c]));
    const isl = island[i3[0]], out = !inside[k], c0 = cellOf(p);
    let bestD = reach, sd = null, ed = null;
    const cell = `${c0[0]},${c0[1]},${c0[2]}`;
    // (a designed line is a chain of points on the surface, a little off it between them where the cloth curves: its
    // distance is measured across the surface (the part along the normal left out), so the seam is a line, not dashes)
    for (const j of gLines.get(cell) ?? []) {
      const s = lineSegs[j]; if (!keepT[t * lines.length + s.line] || (s.n && dot(s.n, N) < cosA)) continue;
      const { d, q } = near(s, p); if (d >= bestD) continue;
      const v = sub(p, q), across = len(add(v, N, -dot(v, N)));
      bestD = d; sd = across * (dot(v, cross(N, s.t)) >= 0 ? 1 : -1) * s.flip;
    }
    // (an island's own borders, from their own side: an island that meets itself has its seam twice in one place)
    const io = out ? -1 : 1;
    for (const j of gBorders.get(cell) ?? []) {
      const s = borderSegs[j]; if (s.island !== isl) continue;
      const { d, q } = near(s, p); if (d >= bestD || io * dot(sub(p, q), s.w) < -1e-5) continue;
      bestD = d; sd = d * s.sign * io;
    }
    let eD = reach;
    for (const j of gOpen.get(cell) ?? []) {
      const s = openSegs[j]; if (s.island !== isl) continue;
      const { d, q } = near(s, p); if (d < eD && io * dot(sub(p, q), s.w) >= -1e-5) { eD = d; ed = io * d; }
    }
    data[k * 4] = sd == null ? 255 : enc(0.5 + Math.max(-1, Math.min(1, sd / seam)) * 0.5);
    data[k * 4 + 1] = sd == null ? 255 : enc(Math.min(1, Math.abs(sd) / seam));
    data[k * 4 + 2] = ed == null ? 255 : enc((Math.max(-below, Math.min(edge, ed)) + below) / (edge + below));
  }
  // (metres per pixel: the larger triangles' by area, 90th percentile)
  texM.sort((a, b) => a[0] - b[0]);
  const tot = texM.reduce((s, x) => s + x[1], 0); let acc = 0, texel = texM.length ? texM[texM.length - 1][0] : 0;
  for (const [m, a] of texM) { acc += a; if (acc >= tot * 0.9) { texel = m; break; } }
  return { width: W, height: H, data, seam, edge, below, texel, covered, overlap };
}
