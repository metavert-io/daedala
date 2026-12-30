// Fragments from a cracked MPM solid (daedala/solvers/mpm-solid), on the CPU: plain JS on typed arrays, so it runs in Node
// (bakes), in a page, or in a worker.
//
// The particles were laid on a lattice (mpm-solid's fillSolid), so every particle owns a cell of its rest shape. A fragment is
// a connected region of material that has not broken: cells whose damage is under `broken` (0.5), joined across faces unless
// the two particles have pulled apart (stretched past `separate`, 25%). The broken cells of a crack band one or two cells
// wide are given to the nearest fragment, so the pieces tile the solid and their faces meet where the crack ran; wider
// broken regions (crushed under the ball) are dust. Pieces under `minCells` are grit (drawn as points by the page).
//
// Each fragment's surface is extracted in the rest shape by surface nets (Gibson 1998) on its cells: the faces it shares
// with the outside of the object are its outer skin (snapped onto the object's shape when `sdf` is given), the rest are
// fracture faces, marked per vertex (crack, 0..1) for the shader to draw as the inside of the material. Vertices are skinned
// to up to four unbroken particles of their own fragment: x = sum w (x_p + F_p (X - X_p)) / sum w.
//
// fragments({ rest: Float32Array 3n, lattice: { min, spacing, n: [nx, ny, nz] }, damage: Float32Array n, current (3n, for
//   separation), broken, separate, minCells, sdf(x, y, z) }) -> { label: Int32Array n (fragment, -1 dust, -2 grit),
//   pieces: [{ id, cells, particles: Int32Array }], mesh: { position (rest), normal, crack: Float32Array, piece: Uint16Array,
//   index: Uint32Array, skin: Int32Array 4 per vertex, weight: Float32Array 4 per vertex }, grit: Int32Array }
//   (gone: Uint8Array n, the particles that eroded away, never part of a fragment; dustPieces: the crushed regions left over
//   meshed as pieces of their own, after the fragments; erodedLayer: Int32Array n, for each eroded particle the layer it
//   goes with (a bake's: neighbours that went within the same short time, small ones merged into the nearest in time), -1
//   for the rest: an eroded particle is then never taken into a fragment's crack band, and the dust pieces are grown
//   within one layer each, so a page can draw what eroded where it was until it went, the crater deepening as it goes;
//   apart (needs current; 2.5 say): a broken particle that is this many times its rest distance from half of its
//   neighbours or more has flown off as dust: it counts as grit from then on, so what is crushed and thrown out is not
//   drawn as a sheet stretched between its grains; loose: Uint8Array n, those that have, made if not given and returned:
//   hand it to the next cut, and they stay away)
// skinVertices(mesh, buffer (mpm-solid read()), out) -> out (current positions, 3 per vertex)
// rigidFit(particles, rest, buffer) -> { R: 3x3 (row-major), t, rms }
import { ROW, checkSolidSize } from './mpm-solid.js';

export function fragments(o) {
  const { rest, lattice, damage } = o, n = damage.length;
  const [nx, ny, nz] = lattice.n, sp = lattice.spacing, mn = lattice.min, NC = nx * ny * nz;
  // (what it allocates is sized by these two: the lattice's cells (a few Int32 a cell; each piece's sample box within it,
  // its mesh at most a vertex a dual cell), its particles (the labels, lists and parents))
  checkSolidSize('fragments', n, 'particles'); checkSolidSize('fragments', NC, 'lattice');
  if (rest.length < n * 3) throw new Error(`fragments: ${rest.length / 3} rest positions for ${n} particles`);
  const broken = o.broken ?? 0.5, sep = o.separate ?? 0.25, minCells = o.minCells ?? 6;
  const cellOf = new Int32Array(n), owner = new Int32Array(NC).fill(-1);
  for (let i = 0; i < n; i++) {
    const a = Math.floor((rest[i * 3] - mn[0]) / sp), b = Math.floor((rest[i * 3 + 1] - mn[1]) / sp), c = Math.floor((rest[i * 3 + 2] - mn[2]) / sp);
    const ci = a + nx * (b + ny * c); cellOf[i] = ci; owner[ci] = i;
  }
  // Wood (o.fibre: each particle's fibre damage, o.grain: its grain in the rest shape): a particle is whole while its fibres
  // are, and two are joined along the grain by their fibres, across it only by the matrix between them, so material whose
  // matrix has split between unbroken fibres comes apart into splinters: bundles of fibre joined end to end.
  const fib = o.fibre, gr = o.grain, gone = o.gone, EL = o.erodedLayer ?? null;
  const intact = new Uint8Array(n);
  for (let i = 0; i < n; i++) intact[i] = (gone && gone[i]) ? 0 : fib ? (fib[i] < broken ? 1 : 0) : (damage[i] < broken ? 1 : 0);
  // union-find over intact face neighbours
  const par = new Int32Array(n); for (let i = 0; i < n; i++) par[i] = i;
  const find = x => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
  const cur = o.current;
  const apart = (i, j) => {
    if (!cur) return false;
    const d0 = Math.hypot(rest[i * 3] - rest[j * 3], rest[i * 3 + 1] - rest[j * 3 + 1], rest[i * 3 + 2] - rest[j * 3 + 2]);
    const d1 = Math.hypot(cur[i * 3] - cur[j * 3], cur[i * 3 + 1] - cur[j * 3 + 1], cur[i * 3 + 2] - cur[j * 3 + 2]);
    return d1 > d0 * (1 + sep);
  };
  const strides = [1, nx, nx * ny];
  const loose = o.loose ?? (o.apart ? new Uint8Array(n) : null);
  if (o.apart && cur) for (let i = 0; i < n; i++) {
    if (intact[i] || loose[i]) continue;
    const ci = cellOf[i], pos = [ci % nx, Math.floor(ci / nx) % ny, Math.floor(ci / (nx * ny))], lim = [nx, ny, nz]; let near = 0, far = 0;
    for (let ax = 0; ax < 3; ax++) for (const way of [-1, 1]) {
      if (pos[ax] + way < 0 || pos[ax] + way >= lim[ax]) continue;
      const j = owner[ci + way * strides[ax]]; if (j < 0) continue;
      near++; if (Math.hypot(cur[i * 3] - cur[j * 3], cur[i * 3 + 1] - cur[j * 3 + 1], cur[i * 3 + 2] - cur[j * 3 + 2]) > o.apart * Math.hypot(rest[i * 3] - rest[j * 3], rest[i * 3 + 1] - rest[j * 3 + 1], rest[i * 3 + 2] - rest[j * 3 + 2])) far++;
    }
    if (near && far * 2 >= near) loose[i] = 1;
  }
  for (let i = 0; i < n; i++) {
    if (!intact[i]) continue;
    const ci = cellOf[i], a = ci % nx, b = Math.floor(ci / nx) % ny, c = Math.floor(ci / (nx * ny));
    const pos = [a, b, c], lim = [nx, ny, nz];
    for (let ax = 0; ax < 3; ax++) {
      if (pos[ax] + 1 >= lim[ax]) continue;
      const j = owner[ci + strides[ax]]; if (j < 0 || !intact[j] || apart(i, j)) continue;
      // (wood, across the grain: the matrix must hold on both sides)
      if (fib && Math.abs(gr[i * 3 + ax]) < 0.7 && (damage[i] >= broken || damage[j] >= broken)) continue;
      const ri = find(i), rj = find(j); if (ri !== rj) par[ri] = rj;
    }
  }
  // components and their sizes
  const label = new Int32Array(n).fill(-1), size = new Map();
  for (let i = 0; i < n; i++) if (intact[i]) { const r = find(i); size.set(r, (size.get(r) ?? 0) + 1); }
  const idOf = new Map(); let next = 0;
  // (largest first, so piece 0 is the main body)
  for (const [r] of [...size.entries()].sort((p, q) => q[1] - p[1])) if (size.get(r) >= minCells) idOf.set(r, next++);
  for (let i = 0; i < n; i++) if (intact[i]) { const id = idOf.get(find(i)); label[i] = id ?? -2; } else if (loose && loose[i]) label[i] = -2;
  // broken cells within two cells of a fragment join the nearest (breadth-first from every fragment at once)
  const cellLabel = new Int32Array(NC).fill(-3);   // -3: no material
  for (let i = 0; i < n; i++) cellLabel[cellOf[i]] = label[i];
  let front = []; for (let i = 0; i < n; i++) if (label[i] >= 0) front.push(cellOf[i]);
  for (let ring = 0; ring < (o.band ?? 2) && front.length; ring++) {
    const nf = [];
    for (const ci of front) {
      const a = ci % nx, b = Math.floor(ci / nx) % ny, c = Math.floor(ci / (nx * ny)), L = cellLabel[ci];
      for (const [da, db, dc] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
        const A = a + da, B = b + db, C = c + dc; if (A < 0 || B < 0 || C < 0 || A >= nx || B >= ny || C >= nz) continue;
        const cj = A + nx * (B + ny * C), p = owner[cj];
        if (p < 0 || label[p] !== -1 || cellLabel[cj] !== -1 || (EL && EL[p] >= 0)) continue;
        cellLabel[cj] = L; nf.push(cj);
      }
    }
    for (const cj of nf) label[owner[cj]] = cellLabel[cj];
    front = nf;
  }
  // (dustPieces: the crushed regions left over are pieces too, flagged dust: a page draws them as solid until their particles
  // fly apart, so nothing shows where a crack will be before it opens; with erodedLayer, what eroded in one layer is grown
  // into pieces of its own, apart from the rest, so a page draws each layer until it went)
  const solidCount = next;
  if (o.dustPieces) {
    for (let i = 0; i < n; i++) {
      if (label[i] !== -1) continue;
      const id = next++, stack = [cellOf[i]], key = EL ? EL[i] : -1; label[i] = id; cellLabel[cellOf[i]] = id;
      while (stack.length) {
        const ci = stack.pop(), a = ci % nx, b = Math.floor(ci / nx) % ny, c = Math.floor(ci / (nx * ny));
        for (const [da, db, dc] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
          const A = a + da, B = b + db, Cc = c + dc; if (A < 0 || B < 0 || Cc < 0 || A >= nx || B >= ny || Cc >= nz) continue;
          const cj = A + nx * (B + ny * Cc), p = owner[cj]; if (p < 0 || label[p] !== -1 || (EL && EL[p] !== key)) continue;
          label[p] = id; cellLabel[cj] = id; stack.push(cj);
        }
      }
    }
  }
  const pieces = Array.from({ length: next }, (_, id) => ({ id, cells: 0, particles: null, dust: id >= solidCount }));
  const lists = Array.from({ length: next }, () => []);
  for (let i = 0; i < n; i++) if (label[i] >= 0) lists[label[i]].push(i);
  lists.forEach((l, k) => { pieces[k].cells = l.length; pieces[k].particles = Int32Array.from(l); });
  const grit = []; for (let i = 0; i < n; i++) if (label[i] === -2) grit.push(i);
  let mesh = o.mesh === false ? null : surfaceNets({ lists, cellOf, cellLabel, owner, intact, rest, lattice, sdf: o.sdf, smooth: o.smooth ?? 6 });
  if (mesh && (o.decimate ?? 2) > 1) mesh = decimateOuter(mesh, lattice.spacing * (o.decimate ?? 2));
  if (mesh) mesh.rest = rest;
  let dust = 0; for (let i = 0; i < n; i++) if (label[i] === -1 || label[i] >= solidCount) dust++;
  return { label, pieces, solidCount, mesh, grit: Int32Array.from(grit), dust, ...(loose ? { loose } : {}) };
}

// surface nets per fragment on the rest lattice
function surfaceNets({ lists, cellOf, cellLabel, owner, intact, rest, lattice, sdf, smooth }) {
  const [nx, ny, nz] = lattice.n, sp = lattice.spacing, mn = lattice.min;
  const P = [], CR = [], PC = [], IDX = [], SK = [], WT = [];
  const cellAt = (a, b, c) => (a < 0 || b < 0 || c < 0 || a >= nx || b >= ny || c >= nz) ? -1 : a + nx * (b + ny * c);
  lists.forEach((list, id) => {
    if (!list.length) return;
    let lo = [1e9, 1e9, 1e9], hi = [-1, -1, -1];
    for (const i of list) { const ci = cellOf[i], a = ci % nx, b = Math.floor(ci / nx) % ny, c = Math.floor(ci / (nx * ny)); lo = [Math.min(lo[0], a), Math.min(lo[1], b), Math.min(lo[2], c)]; hi = [Math.max(hi[0], a), Math.max(hi[1], b), Math.max(hi[2], c)]; }
    // samples over the bbox + 1 each side
    const ox = lo[0] - 1, oy = lo[1] - 1, oz = lo[2] - 1, sx = hi[0] - lo[0] + 3, sy = hi[1] - lo[1] + 3, sz = hi[2] - lo[2] + 3;
    const S = new Uint8Array(sx * sy * sz);   // 1 inside this fragment
    const sIdx = (a, b, c) => a + sx * (b + sy * c);
    for (const i of list) { const ci = cellOf[i], a = ci % nx, b = Math.floor(ci / nx) % ny, c = Math.floor(ci / (nx * ny)); S[sIdx(a - ox, b - oy, c - oz)] = 1; }
    const inside = (a, b, c) => (a < 0 || b < 0 || c < 0 || a >= sx || b >= sy || c >= sz) ? 0 : S[sIdx(a, b, c)];
    // outside the object (no material there at all) or another piece / dust: a fracture face
    const material = (a, b, c) => { const ci = cellAt(a + ox, b + oy, c + oz); return ci >= 0 && cellLabel[ci] !== -3; };
    // one vertex per dual cube (corner samples a..a+1) that the surface crosses
    const vmap = new Int32Array((sx - 1) * (sy - 1) * (sz - 1)).fill(-1), vIdx = (a, b, c) => a + (sx - 1) * (b + (sy - 1) * c);
    const base = P.length / 3, box = [], triStart = IDX.length;
    for (let c = 0; c < sz - 1; c++) for (let b = 0; b < sy - 1; b++) for (let a = 0; a < sx - 1; a++) {
      let m = 0; for (let k = 0; k < 8; k++) m |= inside(a + (k & 1), b + ((k >> 1) & 1), c + ((k >> 2) & 1)) << k;
      if (m === 0 || m === 255) continue;
      // edge crossings' mean
      let px = 0, py = 0, pz = 0, cnt = 0, out = 0, crackOut = 0;
      for (const [e0, e1] of EDGES) {
        const i0 = (m >> e0) & 1, i1 = (m >> e1) & 1; if (i0 === i1) continue;
        px += ((e0 & 1) + (e1 & 1)) / 2; py += (((e0 >> 1) & 1) + ((e1 >> 1) & 1)) / 2; pz += (((e0 >> 2) & 1) + ((e1 >> 2) & 1)) / 2; cnt++;
      }
      for (let k = 0; k < 8; k++) if (!((m >> k) & 1)) { out++; if (material(a + (k & 1), b + ((k >> 1) & 1), c + ((k >> 2) & 1))) crackOut++; }
      vmap[vIdx(a, b, c)] = P.length / 3;
      // sample (a, b, c) sits at the centre of lattice cell (a + ox, ...)
      P.push(mn[0] + (a + ox + 0.5 + px / cnt) * sp, mn[1] + (b + oy + 0.5 + py / cnt) * sp, mn[2] + (c + oz + 0.5 + pz / cnt) * sp);
      box.push(mn[0] + (a + ox + 0.5) * sp, mn[1] + (b + oy + 0.5) * sp, mn[2] + (c + oz + 0.5) * sp);
      CR.push(crackOut / out); PC.push(id);
    }
    // quads across every sample edge where inside changes
    const quad = (v0, v1, v2, v3, flip) => { if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) return; if (flip) IDX.push(v0, v2, v1, v0, v3, v2); else IDX.push(v0, v1, v2, v0, v2, v3); };
    for (let c = 1; c < sz - 1; c++) for (let b = 1; b < sy - 1; b++) for (let a = 0; a < sx - 1; a++) {
      const s0 = inside(a, b, c), s1 = inside(a + 1, b, c); if (s0 === s1) continue;
      quad(vmap[vIdx(a, b - 1, c - 1)], vmap[vIdx(a, b, c - 1)], vmap[vIdx(a, b, c)], vmap[vIdx(a, b - 1, c)], s1 > s0);
    }
    for (let c = 1; c < sz - 1; c++) for (let b = 0; b < sy - 1; b++) for (let a = 1; a < sx - 1; a++) {
      const s0 = inside(a, b, c), s1 = inside(a, b + 1, c); if (s0 === s1) continue;
      quad(vmap[vIdx(a - 1, b, c - 1)], vmap[vIdx(a - 1, b, c)], vmap[vIdx(a, b, c)], vmap[vIdx(a, b, c - 1)], s1 > s0);
    }
    for (let c = 0; c < sz - 1; c++) for (let b = 1; b < sy - 1; b++) for (let a = 1; a < sx - 1; a++) {
      const s0 = inside(a, b, c), s1 = inside(a, b, c + 1); if (s0 === s1) continue;
      quad(vmap[vIdx(a - 1, b - 1, c)], vmap[vIdx(a, b - 1, c)], vmap[vIdx(a, b, c)], vmap[vIdx(a - 1, b, c)], s1 > s0);
    }
    // smoothing (each vertex kept in its dual cube), then outer skin snapped onto the object's shape
    const nv = P.length / 3 - base;
    if (nv && smooth > 0) {
      const nb = Array.from({ length: nv }, () => new Set());
      for (let t = triStart; t < IDX.length; t += 3) for (let e = 0; e < 3; e++) { const p = IDX[t + e] - base, q = IDX[t + (e + 1) % 3] - base; nb[p].add(q); nb[q].add(p); }
      const tmp = new Float64Array(nv * 3);
      for (let it = 0; it < smooth; it++) {
        for (let v = 0; v < nv; v++) {
          let x = 0, y = 0, z = 0; for (const q of nb[v]) { x += P[(base + q) * 3]; y += P[(base + q) * 3 + 1]; z += P[(base + q) * 3 + 2]; }
          const k = nb[v].size || 1, w = 0.5;
          tmp[v * 3] = P[(base + v) * 3] * (1 - w) + w * x / k; tmp[v * 3 + 1] = P[(base + v) * 3 + 1] * (1 - w) + w * y / k; tmp[v * 3 + 2] = P[(base + v) * 3 + 2] * (1 - w) + w * z / k;
        }
        for (let v = 0; v < nv; v++) for (let e = 0; e < 3; e++) {
          const c0 = box[v * 3 + e]; P[(base + v) * 3 + e] = Math.min(c0 + sp, Math.max(c0, tmp[v * 3 + e]));
        }
      }
    }
    if (sdf) for (let v = 0; v < nv; v++) {
      if (CR[base + v] > 0) continue;
      const k = (base + v) * 3; let x = P[k], y = P[k + 1], z = P[k + 2];
      for (let it = 0; it < 3; it++) {
        const d = sdf(x, y, z), h = sp * 0.05;
        const gx = (sdf(x + h, y, z) - sdf(x - h, y, z)) / (2 * h), gy = (sdf(x, y + h, z) - sdf(x, y - h, z)) / (2 * h), gz = (sdf(x, y, z + h) - sdf(x, y, z - h)) / (2 * h);
        const gl = Math.hypot(gx, gy, gz) || 1; x -= d * gx / gl; y -= d * gy / gl; z -= d * gz / gl;
      }
      // (only a short way: a vertex the shape is far from is on a crack's edge, and stays)
      if (Math.hypot(x - P[k], y - P[k + 1], z - P[k + 2]) < sp * 1.2) { P[k] = x; P[k + 1] = y; P[k + 2] = z; }
    }
    // skin: up to four unbroken particles of this piece near the vertex (searching +-2 cells)
    for (let v = 0; v < nv; v++) {
      const k = (base + v) * 3, X = P[k], Y = P[k + 1], Z = P[k + 2];
      const a0 = Math.floor((X - mn[0]) / sp), b0 = Math.floor((Y - mn[1]) / sp), c0 = Math.floor((Z - mn[2]) / sp);
      const best = [];
      for (let pass = 0; pass < 2 && best.length === 0; pass++) {
        for (let dc = -2; dc <= 2; dc++) for (let db = -2; db <= 2; db++) for (let da = -2; da <= 2; da++) {
          const ci = cellAt(a0 + da, b0 + db, c0 + dc); if (ci < 0) continue;
          const p = owner[ci]; if (p < 0 || cellLabel[ci] !== id || (pass === 0 && !intact[p])) continue;
          const d = Math.hypot(rest[p * 3] - X, rest[p * 3 + 1] - Y, rest[p * 3 + 2] - Z);
          best.push([d, p]);
        }
      }
      best.sort((p, q) => p[0] - q[0]);
      let ws = 0; const ww = [];
      for (let j = 0; j < 4; j++) { if (j < best.length) { const w = 1 / (best[j][0] + 0.3 * sp) ** 2; ww.push(w); ws += w; } else ww.push(0); }
      for (let j = 0; j < 4; j++) { SK.push(j < best.length ? best[j][1] : (best[0]?.[1] ?? 0)); WT.push(ws > 0 ? ww[j] / ws : (j === 0 ? 1 : 0)); }
    }
  });
  const position = Float32Array.from(P), index = Uint32Array.from(IDX);
  // (surface nets put a face halfway between a cell in and one out: two pieces that meet along a crack would stand a cell
  // apart, and the crack would show as a groove before it opened. Fracture faces move out half a cell, so neighbours meet.)
  const n0 = vertexNormals(position, index);
  for (let v = 0; v < CR.length; v++) { const k = CR[v] * sp * 0.5; position[v * 3] += n0[v * 3] * k; position[v * 3 + 1] += n0[v * 3 + 1] * k; position[v * 3 + 2] += n0[v * 3 + 2] * k; }
  return { position, normal: vertexNormals(position, index), crack: Float32Array.from(CR), piece: Uint16Array.from(PC), index, skin: Int32Array.from(SK), weight: Float32Array.from(WT) };
}
// the 12 edges of a cube by corner bits (x = 1, y = 2, z = 4)
const EDGES = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];

// Fewer triangles where it does not show: the outer skin's vertices (crack 0) merged, piece by piece, by a grid `cell` across
// (vertex clustering: each cluster becomes one vertex at its mean, triangles that collapse are dropped); fracture faces and the
// vertices where they meet the skin keep every vertex. An intact flat face needs no more than its outline.
export function decimateOuter(mesh, cell) {
  const V = mesh.position.length / 3, P = mesh.position, rep = new Int32Array(V).fill(-1), sum = new Map(), key = new Map();
  for (let v = 0; v < V; v++) {
    if (mesh.crack[v] > 0) { rep[v] = v; continue; }
    const k = `${mesh.piece[v]}:${Math.floor(P[v * 3] / cell)}:${Math.floor(P[v * 3 + 1] / cell)}:${Math.floor(P[v * 3 + 2] / cell)}`;
    let r = key.get(k); if (r === undefined) { key.set(k, r = v); sum.set(r, [0, 0, 0, 0]); }
    rep[v] = r; const a = sum.get(r); a[0] += P[v * 3]; a[1] += P[v * 3 + 1]; a[2] += P[v * 3 + 2]; a[3]++;
  }
  const keep = new Int32Array(V).fill(-1); let nv = 0;
  for (let v = 0; v < V; v++) if (rep[v] === v) keep[v] = nv++;
  const pos = new Float32Array(nv * 3), crack = new Float32Array(nv), piece = new Uint16Array(nv), skin = new Int32Array(nv * 4), weight = new Float32Array(nv * 4);
  for (let v = 0; v < V; v++) {
    const j = keep[v]; if (j < 0) continue;
    const a = sum.get(v);
    if (a) { pos[j * 3] = a[0] / a[3]; pos[j * 3 + 1] = a[1] / a[3]; pos[j * 3 + 2] = a[2] / a[3]; } else pos.set(P.subarray(v * 3, v * 3 + 3), j * 3);
    crack[j] = mesh.crack[v]; piece[j] = mesh.piece[v]; skin.set(mesh.skin.subarray(v * 4, v * 4 + 4), j * 4); weight.set(mesh.weight.subarray(v * 4, v * 4 + 4), j * 4);
  }
  const I = [];
  for (let t = 0; t < mesh.index.length; t += 3) {
    const a = keep[rep[mesh.index[t]]], b = keep[rep[mesh.index[t + 1]]], c = keep[rep[mesh.index[t + 2]]];
    if (a !== b && b !== c && a !== c) I.push(a, b, c);
  }
  const index = Uint32Array.from(I);
  return { position: pos, normal: vertexNormals(pos, index), crack, piece, index, skin, weight };
}

export function vertexNormals(position, index, out) {
  const N = out ?? new Float32Array(position.length); N.fill(0);
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t] * 3, b = index[t + 1] * 3, c = index[t + 2] * 3;
    const ux = position[b] - position[a], uy = position[b + 1] - position[a + 1], uz = position[b + 2] - position[a + 2];
    const vx = position[c] - position[a], vy = position[c + 1] - position[a + 1], vz = position[c + 2] - position[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const k of [a, b, c]) { N[k] += nx; N[k + 1] += ny; N[k + 2] += nz; }
  }
  for (let i = 0; i < N.length; i += 3) { const l = Math.hypot(N[i], N[i + 1], N[i + 2]) || 1; N[i] /= l; N[i + 1] /= l; N[i + 2] /= l; }
  return N;
}

// current vertex positions from a solver buffer (read()): each vertex follows its particles' positions and deformation
export function skinVertices(mesh, buf, out) {
  const nv = mesh.position.length / 3, X = mesh.position, o = out ?? new Float32Array(nv * 3), R4 = ROW * 4;
  for (let v = 0; v < nv; v++) {
    let x = 0, y = 0, z = 0;
    for (let j = 0; j < 4; j++) {
      const w = mesh.weight[v * 4 + j]; if (!w) continue;
      const p = mesh.skin[v * 4 + j], b = p * R4;
      // X - X_p in the rest shape (the particle's rest position: the caller's rest array, kept on the mesh)
      const dX = mesh.rest[p * 3] - X[v * 3], dY = mesh.rest[p * 3 + 1] - X[v * 3 + 1], dZ = mesh.rest[p * 3 + 2] - X[v * 3 + 2];
      const ex = -dX, ey = -dY, ez = -dZ;
      // F = I + H, H columns in rows 5, 6, 7 (xyz)
      const fx = ex + buf[b + 20] * ex + buf[b + 24] * ey + buf[b + 28] * ez;
      const fy = ey + buf[b + 21] * ex + buf[b + 25] * ey + buf[b + 29] * ez;
      const fz = ez + buf[b + 22] * ex + buf[b + 26] * ey + buf[b + 30] * ez;
      x += w * (buf[b] + fx); y += w * (buf[b + 1] + fy); z += w * (buf[b + 2] + fz);
    }
    o[v * 3] = x; o[v * 3 + 1] = y; o[v * 3 + 2] = z;
  }
  return o;
}

// best rigid motion of a set of particles from the rest shape to now (Kabsch: the rotation nearest their covariance)
export function rigidFit(list, rest, buf) {
  const R4 = ROW * 4; let n = 0; const X = [0, 0, 0], x = [0, 0, 0];
  for (const p of list) { const b = p * R4; if (!(Math.abs(buf[b + 3]) > 0.5)) continue; n++; for (let e = 0; e < 3; e++) { X[e] += rest[p * 3 + e]; x[e] += buf[b + e]; } }
  if (!n) return null;
  for (let e = 0; e < 3; e++) { X[e] /= n; x[e] /= n; }
  const A = new Float64Array(9);   // sum (x - xc)(X - Xc)^T
  for (const p of list) {
    const b = p * R4; if (!(Math.abs(buf[b + 3]) > 0.5)) continue;
    const q = [buf[b] - x[0], buf[b + 1] - x[1], buf[b + 2] - x[2]], Q = [rest[p * 3] - X[0], rest[p * 3 + 1] - X[1], rest[p * 3 + 2] - X[2]];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) A[i * 3 + j] += q[i] * Q[j];
  }
  const R = polar(A);
  let rms = 0;
  for (const p of list) {
    const b = p * R4; if (!(Math.abs(buf[b + 3]) > 0.5)) continue;
    const Q = [rest[p * 3] - X[0], rest[p * 3 + 1] - X[1], rest[p * 3 + 2] - X[2]];
    for (let i = 0; i < 3; i++) { const e = buf[b + i] - x[i] - (R[i * 3] * Q[0] + R[i * 3 + 1] * Q[1] + R[i * 3 + 2] * Q[2]); rms += e * e; }
  }
  const t = [0, 1, 2].map(i => x[i] - (R[i * 3] * X[0] + R[i * 3 + 1] * X[1] + R[i * 3 + 2] * X[2]));
  return { R, t, rms: Math.sqrt(rms / n), com: x, restCom: X, n };
}

// the rotation nearest a 3x3 (row-major): the R that makes tr(R^T A) greatest, never a reflection. It is the eigenvector of
// the greatest eigenvalue of Horn's symmetric 4x4 (Horn 1987, Closed-form solution of absolute orientation using unit
// quaternions), found by Jacobi rotations, so a flat piece's matrix of rank two gives its rotation as well as any other's
export function polar(A) {
  let size = 0; for (const x of A) size = Math.max(size, Math.abs(x));
  if (!(size > 0)) return Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1);
  const [a, b, c, d, e, f, g, h, i] = Array.from(A, x => x / size);
  const M = [[a + e + i, h - f, c - g, d - b], [h - f, a - e - i, b + d, c + g], [c - g, b + d, e - a - i, f + h], [d - b, c + g, f + h, i - a - e]];
  const E = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
  for (let sweep = 0; sweep < 30; sweep++) {
    let off = 0; for (let p = 0; p < 3; p++) for (let q = p + 1; q < 4; q++) off += M[p][q] * M[p][q];
    if (off < 1e-32) break;
    for (let p = 0; p < 3; p++) for (let q = p + 1; q < 4; q++) {
      if (M[p][q] === 0) continue;
      const th = (M[q][q] - M[p][p]) / (2 * M[p][q]), t = (th < 0 ? -1 : 1) / (Math.abs(th) + Math.sqrt(th * th + 1)), cs = 1 / Math.sqrt(t * t + 1), sn = t * cs;
      for (let k = 0; k < 4; k++) { const x = M[k][p], y = M[k][q]; M[k][p] = cs * x - sn * y; M[k][q] = sn * x + cs * y; }
      for (let k = 0; k < 4; k++) { const x = M[p][k], y = M[q][k]; M[p][k] = cs * x - sn * y; M[q][k] = sn * x + cs * y; }
      for (let k = 0; k < 4; k++) { const x = E[k][p], y = E[k][q]; E[k][p] = cs * x - sn * y; E[k][q] = sn * x + cs * y; }
    }
  }
  let m = 0; for (let k = 1; k < 4; k++) if (M[k][k] > M[m][m]) m = k;
  const l = Math.hypot(E[0][m], E[1][m], E[2][m], E[3][m]), w = E[0][m] / l, x = E[1][m] / l, y = E[2][m] / l, z = E[3][m] / l;
  return Float64Array.of(1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y), 2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x), 2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y));
}
function inverse3(m) {
  const [a, b, c, d, e, f, g, h, i] = m, A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g, det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-300) return null;
  return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, -(a * f - c * d) / det, C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
}

// Rigid hand-off: each fragment's mass, centre, velocity and spin from its particles (kg, from the solver's densities)
export function pieceMotion(list, buf, solver) {
  const R4 = ROW * 4; let m = 0; const c = [0, 0, 0], p = [0, 0, 0];
  for (const i of list) { const b = i * R4, raw = Math.abs(buf[b + 3]), mat = raw > 99.5 ? raw - 100 : raw; if (!(mat > 0.5)) continue; const mi = solver.params[Math.round(mat) - 1].rho * solver.Vp; m += mi; for (let e = 0; e < 3; e++) { c[e] += mi * buf[b + e]; p[e] += mi * buf[b + 4 + e]; } }
  if (!(m > 0)) return null;
  for (let e = 0; e < 3; e++) c[e] /= m;
  const v = p.map(x => x / m), L = [0, 0, 0], I = new Float64Array(9);
  for (const i of list) {
    const b = i * R4, raw = Math.abs(buf[b + 3]), mat = raw > 99.5 ? raw - 100 : raw; if (!(mat > 0.5)) continue; const mi = solver.params[Math.round(mat) - 1].rho * solver.Vp;
    const r = [buf[b] - c[0], buf[b + 1] - c[1], buf[b + 2] - c[2]], u = [buf[b + 4] - v[0], buf[b + 5] - v[1], buf[b + 6] - v[2]];
    L[0] += mi * (r[1] * u[2] - r[2] * u[1]); L[1] += mi * (r[2] * u[0] - r[0] * u[2]); L[2] += mi * (r[0] * u[1] - r[1] * u[0]);
    const rr = r[0] * r[0] + r[1] * r[1] + r[2] * r[2];
    for (let a = 0; a < 3; a++) for (let bb = 0; bb < 3; bb++) I[a * 3 + bb] += mi * ((a === bb ? rr : 0) - r[a] * r[bb]);
  }
  // (a point-like piece has no inertia to speak of: a sixth of a cell's own, so its spin stays finite)
  const s = solver.spacing ** 2 * m / 6; I[0] += s; I[4] += s; I[8] += s;
  const Ii = inverse3(I), w = Ii ? [0, 1, 2].map(a => Ii[a * 3] * L[0] + Ii[a * 3 + 1] * L[1] + Ii[a * 3 + 2] * L[2]) : [0, 0, 0];
  return { mass: m, com: c, velocity: v, angular: w };
}

// a power law N(> m) ~ m^-alpha fitted to fragment masses over [lo, hi] (log-spaced), with its R^2
export function powerLawFit(masses, lo, hi, bins = 12) {
  const s = masses.filter(m => m >= lo && m <= hi).sort((a, b) => a - b);
  const pts = [];
  for (let k = 0; k < bins; k++) {
    const m = lo * (hi / lo) ** (k / (bins - 1));
    const N = masses.filter(x => x >= m).length; if (N > 0) pts.push([Math.log(m), Math.log(N)]);
  }
  const n = pts.length, mx = pts.reduce((a, p) => a + p[0], 0) / n, my = pts.reduce((a, p) => a + p[1], 0) / n;
  let sxy = 0, sxx = 0, syy = 0; for (const [x, y] of pts) { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; syy += (y - my) ** 2; }
  const slope = sxy / sxx;
  return { alpha: -slope, r2: (sxy * sxy) / (sxx * syy), points: pts.length, used: s.length };
}
