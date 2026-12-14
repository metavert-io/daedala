// sdf: a signed-distance volume from closed meshes and height fields: how far each point of a box is from the nearest
// surface (metres), negative inside the solid. The shape other things keep out of or steer round: boids avoiding the rock,
// strands and particles kept off it, a flow solver's solid cells. Pages read it with daedala/solvers/sdf.
//
// Distances are exact near the surface (each triangle measured against the cells within a band round it) and carried
// outward from there by fast sweeping with the nearest triangle (Bridson's makelevelset3). Inside or out: for a closed mesh,
// the parity of the surface crossings along x from the box's edge; for an open mesh, the side of the nearest triangle its
// winding faces; for a height field, below its ground. Several inputs make their union: each is measured on its own and
// the least distance kept, so a point inside one solid is inside however near another's surface.
import { Geometry, Field, triangulate } from '../geo/geometry.js';
import { fail } from '../errors.js';
import { sampler as fieldSampler } from './code.js';
import { nodeMemory, plannedFits, plannedWork, workCounter } from '../geo/limits.js';

// the point of triangle abc nearest p (Ericson, Real-Time Collision Detection 5.1.5): the squared distance
function triDist2(px, py, pz, T, t) {
  const o = t * 9, ax = T[o], ay = T[o + 1], az = T[o + 2], bx = T[o + 3], by = T[o + 4], bz = T[o + 5], cx = T[o + 6], cy = T[o + 7], cz = T[o + 8];
  const abx = bx - ax, aby = by - ay, abz = bz - az, acx = cx - ax, acy = cy - ay, acz = cz - az, apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  let qx, qy, qz;
  if (d1 <= 0 && d2 <= 0) { qx = ax; qy = ay; qz = az; }
  else {
    const bpx = px - bx, bpy = py - by, bpz = pz - bz, d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) { qx = bx; qy = by; qz = bz; }
    else {
      const vc = d1 * d4 - d3 * d2;
      if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); qx = ax + v * abx; qy = ay + v * aby; qz = az + v * abz; }
      else {
        const cpx = px - cx, cpy = py - cy, cpz = pz - cz, d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
        if (d6 >= 0 && d5 <= d6) { qx = cx; qy = cy; qz = cz; }
        else {
          const vb = d5 * d2 - d1 * d6;
          if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); qx = ax + w * acx; qy = ay + w * acy; qz = az + w * acz; }
          else {
            const va = d3 * d6 - d5 * d4;
            if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / ((d4 - d3) + (d5 - d6)); qx = bx + w * (cx - bx); qy = by + w * (cy - by); qz = bz + w * (cz - bz); }
            else { const den = 1 / (va + vb + vc), v = vb * den, w = vc * den; qx = ax + abx * v + acx * w; qy = ay + aby * v + acy * w; qz = az + abz * v + acz * w; }
          }
        }
      }
    }
  }
  const ex = px - qx, ey = py - qy, ez = pz - qz;
  return ex * ex + ey * ey + ez * ez;
}

// which part of triangle t is nearest p (the same regions as triDist2): 'a', 'b', 'c', the edges 'ab', 'ac', 'bc', or 'f' (inside)
function triRegion(px, py, pz, T, t) {
  const o = t * 9, ax = T[o], ay = T[o + 1], az = T[o + 2], bx = T[o + 3], by = T[o + 4], bz = T[o + 5], cx = T[o + 6], cy = T[o + 7], cz = T[o + 8];
  const abx = bx - ax, aby = by - ay, abz = bz - az, acx = cx - ax, acy = cy - ay, acz = cz - az, apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return 'a';
  const bpx = px - bx, bpy = py - by, bpz = pz - bz, d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return 'b';
  const vc = d1 * d4 - d3 * d2; if (vc <= 0 && d1 >= 0 && d3 <= 0) return 'ab';
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz, d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return 'c';
  const vb = d5 * d2 - d1 * d6; if (vb <= 0 && d2 >= 0 && d6 <= 0) return 'ac';
  const va = d3 * d6 - d5 * d4; if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return 'bc';
  return 'f';
}

// The open border of triangles first..last of T (nine numbers each), its corners matched by their places to a tenth of a
// millimetre: for each triangle's corners whether it is on the border (an end of an edge only one triangle has), and for
// its edges ab, ac and bc whether only one triangle has it. Matched by sorting, in typed arrays made with alloc (the node's:
// some forty values a triangle, counted). -> onBorder(t, region): region as triRegion gives it
function openBorder(T, first, last, alloc) {
  const nt = last - first, nc = 3 * nt;
  // each corner's place, rounded, and the corners in order of it: corners at one place are one point
  const Q = alloc(Float64Array, 3 * nc, "the mesh's corners' places"), ord = alloc(Int32Array, nc, "the mesh's corners in order");
  for (let q = 0; q < nc; q++) { for (let c = 0; c < 3; c++) Q[q * 3 + c] = Math.round(T[first * 9 + q * 3 + c] * 1e4); ord[q] = q; }
  const cmp = (a, b) => Q[a * 3] - Q[b * 3] || Q[a * 3 + 1] - Q[b * 3 + 1] || Q[a * 3 + 2] - Q[b * 3 + 2];
  ord.sort(cmp);
  const id = alloc(Int32Array, nc, "the mesh's corners' points");
  let np = 0;
  for (let r = 0; r < nc; r++) { if (r > 0 && cmp(ord[r - 1], ord[r]) !== 0) np++; id[ord[r]] = np; }
  np++;
  // each triangle's edges ab, ac and bc as one number (its lower point x the points + its higher), and in order, to count
  const E = alloc(Float64Array, nc, "the mesh's edges"), S = alloc(Float64Array, nc, "the mesh's edges in order");
  const key = (a, b) => (a < b ? a * np + b : b * np + a);
  for (let t = 0; t < nt; t++) { const a = id[t * 3], b = id[t * 3 + 1], c = id[t * 3 + 2]; E[t * 3] = key(a, b); E[t * 3 + 1] = key(a, c); E[t * 3 + 2] = key(b, c); }
  S.set(E); S.sort();
  const from = (k, past) => { let lo = 0, hi = nc; while (lo < hi) { const m = (lo + hi) >> 1; if (S[m] < k || (past && S[m] === k)) lo = m + 1; else hi = m; } return lo; };
  const edge = alloc(Uint8Array, nc, "the mesh's border edges"), onPoint = alloc(Uint8Array, np, "the mesh's border points"), ENDS = [[0, 1], [0, 2], [1, 2]];
  for (let e = 0; e < nc; e++) if (from(E[e], true) - from(E[e], false) === 1) { const t = Math.floor(e / 3), [p, q] = ENDS[e % 3]; edge[e] = 1; onPoint[id[t * 3 + p]] = 1; onPoint[id[t * 3 + q]] = 1; }
  const corner = alloc(Uint8Array, nc, "the mesh's border corners");
  for (let q = 0; q < nc; q++) corner[q] = onPoint[id[q]];
  const CORNER = { a: 0, b: 1, c: 2 }, EDGE = { ab: 0, ac: 1, bc: 2 };
  return (t, region) => (region === 'f' ? false : region.length === 1 ? corner[(t - first) * 3 + CORNER[region]] === 1 : edge[(t - first) * 3 + EDGE[region]] === 1);
}

// The work the sdf op does (geo/limits.js WORK_LIMITS.sdf), in distance tests, for each input on its own: every cell its
// triangles' bands reach (each triangle's box of cells widened by the band, an exact distance each: band), 56 a cell for
// each round of sweeping (eight sweeps, seven neighbours each), 8 a cell for its other passes (the roots, inside or out, the
// union), every row of cells along x its triangles cross (parity: rows) and 128 a triangle (its border found, its boxes and
// rows worked out). parts: [{ triangles, band, rows }], one an input. The cells no triangle reached are measured against
// every triangle of their input, counted once they are known. { units, product }
export function sdfWork(cells, sweeps, parts) {
  let band = 0, rows = 0, tris = 0;
  for (const p of parts) { band += p.band; rows += p.rows; tris += p.triangles; }
  return { units: parts.length * cells * (56 * sweeps + 8) + band + rows + 128 * tris,
    product: `distance tests (${parts.length} input${parts.length > 1 ? 's' : ''} x ${cells} cells x (56 x ${sweeps} sweeps + 8) + ${band} in the triangles' bands + ${rows} rows along x + 128 x ${tris} triangles)` };
}
// The cells of a span first..last (none when it is empty, or not a number)
const span = (a, b) => (b >= a ? b - a + 1 : 0);

const sdf = {
  name: 'sdf', version: 4, category: 'fields',
  summary: 'A signed-distance volume: for each cell of a box, the distance (m) to the nearest surface of the inputs (closed meshes and height fields, their union), negative inside the solid. The shared shape boids avoid, particles and strands are kept out of, and a flow solver flows round. Pages read it with daedala/solvers/sdf (distance and normal on the CPU and in TSL).',
  inputs: { min: 1, max: 4, doc: 'Closed meshes (polygons) and/or height fields (their first height field with a height layer: below the ground is inside). The result is their union.' },
  settings: {
    dx: { type: 'number', default: 0.25, min: 1e-4, doc: 'Cell size (m).' },
    box: { type: 'array', default: [], doc: 'The volume\'s extent [[x0, y0, z0], [x1, y1, z1]]; default: the inputs\' bounds and the padding.', check: (v, key, op, node) => {
      if (!v.length) return [];
      if (v.length !== 2 || !v.every(p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite)) || v[0].some((a, c) => !(a < v[1][c]))) fail('setting_type', `box must be [[x0, y0, z0], [x1, y1, z1]] with each min below its max, got ${JSON.stringify(v)}.`, { node, op: op.name });
      return [v[0].slice(), v[1].slice()];
    } },
    padding: { type: 'number', default: -1, doc: 'Room round the inputs\' bounds when there is no box (m); -1: three cells.' },
    band: { type: 'int', default: 2, min: 1, max: 32, doc: 'Cells round each triangle measured exactly before the sweeps carry distances further.' },
    sweeps: { type: 'int', default: 1, min: 0, max: 8, doc: 'Rounds of fast sweeping (eight directions each).' },
    sign: { type: 'any', default: 'parity', doc: "Inside or out for meshes, one for all or a list by input: 'parity' (crossings along x; meshes must be closed) or 'normals' (the side the nearest triangle's winding faces, within normalsBand of it, and outside past the mesh's open border; for open meshes wound outward, such as a cliff face hung in front of a height field).", check: (v, key, op, node) => {
      const ok = x => x === 'parity' || x === 'normals' || x === 'height';
      if (!(ok(v) || (Array.isArray(v) && v.every(ok)))) fail('setting_type', `sign must be 'parity', 'normals' or a list of them by input, got ${JSON.stringify(v)}.`, { node, op: op.name });
      return Array.isArray(v) ? v.slice() : v;
    } },
    use: { type: 'any', default: 'auto', doc: "What to measure of an input that holds both polygons and a height field, one for all or a list by input: 'auto' (the height field), 'mesh' (only its polygons), 'height', 'both'.", check: (v, key, op, node) => { const ok = x => ['auto', 'mesh', 'height', 'both'].includes(x); if (!(ok(v) || (Array.isArray(v) && v.every(ok)))) fail('setting_type', `use must be 'auto', 'mesh', 'height', 'both' or a list of them by input, got ${JSON.stringify(v)}.`, { node, op: op.name }); return v; } },
    normalsBand: { type: 'number', default: -1, doc: "With sign 'normals': further than this (m) from the mesh is outside (an open mesh says nothing about far away); -1: four cells." },
    resample: { type: 'number', default: 0.5, min: 0.05, max: 4, doc: 'Height fields are measured as triangles this many cells apart (in the volume\'s cells; not finer than the field\'s own).' },
    name: { type: 'string', default: 'sdf', doc: 'Name of the volume field (and of its layer).' },
  },
  reads: ['polygons: P', 'height fields: height'], writes: ["volume field (default 'sdf') with layer sdf (m, negative inside)", 'detail.sdf'],
  example: "g.sdf('rock_sdf', [reef, boulder], { dx: 0.5, box: [[-40, -30, -40], [40, 2, 40]] })",
  pitfalls: [
    'Memory and time grow with (size / dx)^3: a 100 m box at 0.5 m is eight million cells.',
    "Parity needs closed meshes: a hole lets the inside leak out along x. Use sign: 'normals' for open, outward-wound meshes.",
    'Detail finer than a cell is smoothed away; distances far from the surface are good to about a cell.',
  ],
  cook(ctx, inputs, s) {
    const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'sdf');
    // what every input gives and how each says what is inside, and the bounds of it all, before a triangle is built: a height
    // field's samples (its triangles are two a cell between them), a mesh's triangles (from its polygons)
    const parts = [], solids = [];
    let NT = 0;
    const bmin = [Infinity, Infinity, Infinity], bmax = [-Infinity, -Infinity, -Infinity];
    const grow = (x, y, z) => { if (x < bmin[0]) bmin[0] = x; if (y < bmin[1]) bmin[1] = y; if (z < bmin[2]) bmin[2] = z; if (x > bmax[0]) bmax[0] = x; if (y > bmax[1]) bmax[1] = y; if (z > bmax[2]) bmax[2] = z; };
    for (const [q, g] of inputs.entries()) {
      const use = Array.isArray(s.use) ? (s.use[q] ?? 'auto') : s.use;
      const hf = use === 'mesh' ? null : [...g.fields.values()].find(f => f.kind === 'height' && f.layers.has('height'));
      if (hf) {
        const H = hf.layer('height'), [fnx, fnz] = hf.dims, at = fieldSampler(hf, { fail: () => null });
        const step = Math.max(hf.dx, s.dx * s.resample), x0 = hf.origin[0] + hf.dx / 2, z0 = hf.origin[2] + hf.dx / 2, x1 = hf.origin[0] + (fnx - 0.5) * hf.dx, z1 = hf.origin[2] + (fnz - 0.5) * hf.dx;
        const nx = Math.max(2, Math.round((x1 - x0) / step) + 1), nz = Math.max(2, Math.round((z1 - z0) / step) + 1), sx = (x1 - x0) / (nx - 1), sz = (z1 - z0) / (nz - 1);
        const Y = mem.alloc(Float32Array, nx * nz, `a height field's samples (${nx} x ${nz})`);
        for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) { const x = x0 + i * sx, z = z0 + k * sz; Y[k * nx + i] = at(x, z)(H); grow(x, Y[k * nx + i], z); }
        let lowest = Infinity; for (let i = 0; i < H.length; i++) lowest = Math.min(lowest, H[i]);
        bmin[1] = Math.min(bmin[1], lowest);
        const first = NT; NT += 2 * (nx - 1) * (nz - 1);
        parts.push({ Y, nx, nz, x0, z0, sx, sz });
        solids.push({ kind: 'height', first, last: NT, below: (x, y, z) => { const cx = Math.min(Math.max(x, x0), x1), cz = Math.min(Math.max(z, z0), z1); return y < at(cx, cz)(H); } });
        if (use !== 'both') continue;
      }
      if (!g.primCount || !g.points.has('P')) ctx.fail('bad_input', `Input ${q} has neither polygons nor a height field.`, { hint: 'Give closed meshes (box, sphere, load, sweep with caps...) or a height field.' });
      const { tri } = triangulate(g), P = g.P, first = NT;
      if (!tri.length) ctx.fail('bad_input', `Input ${q} has no closed polygons to measure.`);
      // (its triangles' corners and polygons, held until the triangles are built)
      mem.reserve(tri.length * 4 / 3, `input ${q}'s triangles (${tri.length / 3})`);
      for (let t = 0; t < tri.length; t++) { const a = g.vertPoint[tri[t]] * 3; grow(P[a], P[a + 1], P[a + 2]); }
      NT += tri.length / 3;
      parts.push({ g, tri });
      solids.push({ kind: 'mesh', first, last: NT, sign: Array.isArray(s.sign) ? (s.sign[q] ?? 'parity') : s.sign });
    }
    // the box
    const pad = s.padding >= 0 ? s.padding : 3 * s.dx;
    const lo = s.box.length ? s.box[0] : bmin.map(v => v - pad), hi = s.box.length ? s.box[1] : bmax.map(v => v + pad);
    const dx = s.dx, dims = [0, 1, 2].map(c => Math.max(2, Math.ceil((hi[c] - lo[c]) / dx - 1e-9)));
    const [NX, NY, NZ] = dims, N = NX * NY * NZ;
    if (!(N <= 32e6)) ctx.fail('too_big', `The volume would have ${(N / 1e6).toFixed(1)} million cells.`, { hint: 'Increase dx or give a smaller box.' });
    // (the volume it makes, one number a cell, held to the node's limits before it and the working arrays are allocated)
    plannedFits(ctx.limits, { values: N }, `sdf (a volume of ${NX} x ${NY} x ${NZ} cells)`);
    // the triangles it measures, nine numbers each, counted with what the node holds before they are built
    const T = mem.alloc(Float64Array, NT * 9, `the triangles it measures (${NT})`);
    let o = 0;
    const pushTri = (ax, ay, az, bx, by, bz, cx, cy, cz) => { T[o] = ax; T[o + 1] = ay; T[o + 2] = az; T[o + 3] = bx; T[o + 4] = by; T[o + 5] = bz; T[o + 6] = cx; T[o + 7] = cy; T[o + 8] = cz; o += 9; };
    for (const p of parts) {
      if (p.Y) {
        const { Y, nx, nz, x0, z0, sx, sz } = p;
        for (let k = 0; k + 1 < nz; k++) for (let i = 0; i + 1 < nx; i++) {
          const xa = x0 + i * sx, xb = xa + sx, za = z0 + k * sz, zb = za + sz, a = Y[k * nx + i], b = Y[k * nx + i + 1], c = Y[(k + 1) * nx + i], d = Y[(k + 1) * nx + i + 1];
          pushTri(xa, a, za, xa, c, zb, xb, b, za); pushTri(xb, b, za, xa, c, zb, xb, d, zb);
        }
      } else {
        const { g, tri } = p, P = g.P;
        for (let t = 0; t < tri.length; t += 3) {
          const a = g.vertPoint[tri[t]] * 3, b = g.vertPoint[tri[t + 1]] * 3, c = g.vertPoint[tri[t + 2]] * 3;
          pushTri(P[a], P[a + 1], P[a + 2], P[b], P[b + 1], P[b + 2], P[c], P[c + 1], P[c + 2]);
        }
      }
    }
    const cxAt = i => lo[0] + (i + 0.5) * dx, cyAt = j => lo[1] + (j + 0.5) * dx, czAt = k => lo[2] + (k + 0.5) * dx;
    // the work (sdfWork), before the volume's arrays are made: each input's triangles' bands and rows, worked out as the
    // loops below work them out
    const B = s.band, plan = solids.map(sol => {
      let band = 0, rows = 0;
      const parity = sol.kind === 'mesh' && sol.sign !== 'normals';
      for (let t = sol.first; t < sol.last; t++) {
        const o = t * 9;
        const mn = [Math.min(T[o], T[o + 3], T[o + 6]), Math.min(T[o + 1], T[o + 4], T[o + 7]), Math.min(T[o + 2], T[o + 5], T[o + 8])];
        const mx = [Math.max(T[o], T[o + 3], T[o + 6]), Math.max(T[o + 1], T[o + 4], T[o + 7]), Math.max(T[o + 2], T[o + 5], T[o + 8])];
        const i0 = Math.max(0, Math.floor((mn[0] - lo[0]) / dx - 0.5) - B), i1 = Math.min(NX - 1, Math.ceil((mx[0] - lo[0]) / dx - 0.5) + B);
        const j0 = Math.max(0, Math.floor((mn[1] - lo[1]) / dx - 0.5) - B), j1 = Math.min(NY - 1, Math.ceil((mx[1] - lo[1]) / dx - 0.5) + B);
        const k0 = Math.max(0, Math.floor((mn[2] - lo[2]) / dx - 0.5) - B), k1 = Math.min(NZ - 1, Math.ceil((mx[2] - lo[2]) / dx - 0.5) + B);
        band += span(i0, i1) * span(j0, j1) * span(k0, k1);
        if (parity) {
          const r0 = Math.max(0, Math.ceil((mn[1] - lo[1]) / dx - 0.5)), r1 = Math.min(NY - 1, Math.floor((mx[1] - lo[1]) / dx - 0.5));
          const l0 = Math.max(0, Math.ceil((mn[2] - lo[2]) / dx - 0.5)), l1 = Math.min(NZ - 1, Math.floor((mx[2] - lo[2]) / dx - 0.5));
          rows += span(r0, r1) * span(l0, l1);
        }
      }
      return { triangles: sol.last - sol.first, band, rows };
    });
    const work = sdfWork(N, s.sweeps, plan), ask = 'A larger dx or a smaller box, fewer sweeps or a narrower band, or fewer triangles';
    plannedWork(ctx.limits, 'sdf', work.units, { where: 'sdf', product: work.product, ask });
    const tests = workCounter(ctx.limits, 'sdf', { where: 'sdf', product: 'distance tests (with the cells no triangle reached, each measured against every triangle)', ask: `${ask} (or give sweeps, so the cells far from every triangle are reached from those near one)` });
    tests.add(work.units);
    // each input on its own (its triangles, its inside), then their union: the least distance (so a point inside one solid is
    // inside, however near another's surface)
    const A = (Type, what) => mem.alloc(Type, N, what);
    const phi = A(Float32Array, 'the volume').fill(Infinity), inside = A(Uint8Array, 'which cells are inside');
    const one = A(Float32Array, "each input's distances"), near = A(Int32Array, 'the nearest triangles'), mine = A(Uint8Array, "each input's inside");
    let count = null;
    for (const sol of solids) {
      one.fill(Infinity); near.fill(-1); mine.fill(0);
      // exact distances in a band round each triangle
      for (let t = sol.first; t < sol.last; t++) {
        const o = t * 9;
        const mn = [Math.min(T[o], T[o + 3], T[o + 6]), Math.min(T[o + 1], T[o + 4], T[o + 7]), Math.min(T[o + 2], T[o + 5], T[o + 8])];
        const mx = [Math.max(T[o], T[o + 3], T[o + 6]), Math.max(T[o + 1], T[o + 4], T[o + 7]), Math.max(T[o + 2], T[o + 5], T[o + 8])];
        const i0 = Math.max(0, Math.floor((mn[0] - lo[0]) / dx - 0.5) - B), i1 = Math.min(NX - 1, Math.ceil((mx[0] - lo[0]) / dx - 0.5) + B);
        const j0 = Math.max(0, Math.floor((mn[1] - lo[1]) / dx - 0.5) - B), j1 = Math.min(NY - 1, Math.ceil((mx[1] - lo[1]) / dx - 0.5) + B);
        const k0 = Math.max(0, Math.floor((mn[2] - lo[2]) / dx - 0.5) - B), k1 = Math.min(NZ - 1, Math.ceil((mx[2] - lo[2]) / dx - 0.5) + B);
        for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
          const c = i + NX * (j + NY * k), d = triDist2(cxAt(i), cyAt(j), czAt(k), T, t);
          if (d < one[c]) { one[c] = d; near[c] = t; }
        }
      }
      for (let c = 0; c < N; c++) one[c] = Math.sqrt(one[c]);
      // fast sweeping: each cell takes its neighbours' nearest triangle if that is nearer
      const check = (c, i, j, k, n) => { const t = near[n]; if (t < 0) return; const d = Math.sqrt(triDist2(cxAt(i), cyAt(j), czAt(k), T, t)); if (d < one[c]) { one[c] = d; near[c] = t; } };
      const sweep = (di, dj, dk) => {
        const [ia, ib] = di > 0 ? [1, NX] : [NX - 2, -1], [ja, jb] = dj > 0 ? [1, NY] : [NY - 2, -1], [ka, kb] = dk > 0 ? [1, NZ] : [NZ - 2, -1];
        for (let k = ka; k !== kb; k += dk) for (let j = ja; j !== jb; j += dj) for (let i = ia; i !== ib; i += di) {
          const c = i + NX * (j + NY * k), sx = -di, sy = -dj * NX, sz = -dk * NX * NY;
          check(c, i, j, k, c + sx); check(c, i, j, k, c + sy); check(c, i, j, k, c + sx + sy); check(c, i, j, k, c + sz);
          check(c, i, j, k, c + sx + sz); check(c, i, j, k, c + sy + sz); check(c, i, j, k, c + sx + sy + sz);
        }
      };
      for (let r = 0; r < s.sweeps; r++) for (const [a, b, c] of [[1, 1, 1], [-1, -1, -1], [1, 1, -1], [-1, -1, 1], [1, -1, 1], [-1, 1, -1], [1, -1, -1], [-1, 1, 1]]) sweep(a, b, c);
      // cells no triangle reached (sweeps: 0, far from everything): the distance to the nearest triangle, the slow way (counted
      // first: each against every triangle of this input)
      let unreached = 0; for (let c = 0; c < N; c++) if (!Number.isFinite(one[c])) unreached++;
      if (unreached) tests.add(unreached * (sol.last - sol.first));
      for (let c = 0; c < N; c++) if (!Number.isFinite(one[c])) {
        const i = c % NX, j = Math.floor(c / NX) % NY, k = Math.floor(c / (NX * NY));
        let best = Infinity, bt = -1; for (let t = sol.first; t < sol.last; t++) { const d = triDist2(cxAt(i), cyAt(j), czAt(k), T, t); if (d < best) { best = d; bt = t; } }
        one[c] = Math.sqrt(best); near[c] = bt;
      }
      // inside or out
      if (sol.kind === 'height') {
        for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) if (sol.below(cxAt(i), cyAt(j), czAt(k))) mine[i + NX * (j + NY * k)] = 1;
      } else if (sol.sign === 'normals') {
        const band = s.normalsBand >= 0 ? s.normalsBand : 4 * dx;
        // the mesh's open border: edges only one triangle has (by their ends' places: openBorder). Where a cell's nearest point
        // is on the border, it lies beyond the sheet's edge, not behind the sheet: outside (above a cliff face's top, past its
        // ends)
        const onBorder = openBorder(T, sol.first, sol.last, mem.alloc);
        for (let c = 0; c < N; c++) {
          const t = near[c]; if (t < 0 || one[c] > band) continue;
          { const i = c % NX, j = Math.floor(c / NX) % NY, k = Math.floor(c / (NX * NY)); if (onBorder(t, triRegion(cxAt(i), cyAt(j), czAt(k), T, t))) continue; }
          const o = t * 9, ux = T[o + 3] - T[o], uy = T[o + 4] - T[o + 1], uz = T[o + 5] - T[o + 2], vx = T[o + 6] - T[o], vy = T[o + 7] - T[o + 1], vz = T[o + 8] - T[o + 2];
          const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
          const i = c % NX, j = Math.floor(c / NX) % NY, k = Math.floor(c / (NX * NY));
          const gx = (T[o] + T[o + 3] + T[o + 6]) / 3, gy = (T[o + 1] + T[o + 4] + T[o + 7]) / 3, gz = (T[o + 2] + T[o + 5] + T[o + 8]) / 3;
          if ((cxAt(i) - gx) * nx + (cyAt(j) - gy) * ny + (czAt(k) - gz) * nz < 0) mine[c] = 1;
        }
      } else {
        // parity: crossings of the line through each row of cell centres along x (nudged off exact vertices and edges)
        count = count ? count.fill(0) : A(Int32Array, 'the crossings along x');
        const ey = dx * 1.234567e-5, ez = dx * 2.345678e-5;
        for (let t = sol.first; t < sol.last; t++) {
          const o = t * 9, ay = T[o + 1], az = T[o + 2], by = T[o + 4], bz = T[o + 5], cy = T[o + 7], cz = T[o + 8];
          const j0 = Math.max(0, Math.ceil((Math.min(ay, by, cy) - lo[1]) / dx - 0.5)), j1 = Math.min(NY - 1, Math.floor((Math.max(ay, by, cy) - lo[1]) / dx - 0.5));
          const k0 = Math.max(0, Math.ceil((Math.min(az, bz, cz) - lo[2]) / dx - 0.5)), k1 = Math.min(NZ - 1, Math.floor((Math.max(az, bz, cz) - lo[2]) / dx - 0.5));
          for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) {
            const py = cyAt(j) + ey, pz = czAt(k) + ez;
            const w0 = (by - py) * (cz - pz) - (bz - pz) * (cy - py), w1 = (cy - py) * (az - pz) - (cz - pz) * (ay - py), w2 = (ay - py) * (bz - pz) - (az - pz) * (by - py);
            if (!((w0 >= 0 && w1 >= 0 && w2 >= 0) || (w0 <= 0 && w1 <= 0 && w2 <= 0))) continue;
            const sum = w0 + w1 + w2; if (sum === 0) continue;
            const x = (w0 * T[o] + w1 * T[o + 3] + w2 * T[o + 6]) / sum;
            const i = Math.ceil((x - lo[0]) / dx - 0.5);
            if (i >= NX) continue;
            count[Math.max(0, i) + NX * (j + NY * k)]++;
          }
        }
        for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) { let n = 0; for (let i = 0; i < NX; i++) { const c = i + NX * (j + NY * k); n += count[c]; if (n & 1) mine[c] = 1; } }
      }
      for (let c = 0; c < N; c++) { const v = mine[c] ? -one[c] : one[c]; if (v < phi[c]) phi[c] = v; if (mine[c]) inside[c] = 1; }
    }
    let ins = 0, mn = Infinity, mx = -Infinity;
    for (let c = 0; c < N; c++) { if (inside[c]) ins++; if (phi[c] < mn) mn = phi[c]; if (phi[c] > mx) mx = phi[c]; }
    const f = new Field({ kind: 'volume', dims, origin: lo.slice(), dx });
    f.setLayer('sdf', phi);
    const g = new Geometry();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(s.name)) ctx.fail('setting_type', `Field names must be identifiers, got '${s.name}'.`);
    g.fields.set(s.name, f);
    g.detail.sdf = { dims, dx, min: lo.slice(), max: [lo[0] + NX * dx, lo[1] + NY * dx, lo[2] + NZ * dx], triangles: NT, insideCells: ins, insideVolume: ins * dx ** 3, nearest: mn, farthest: mx };
    return g;
  },
};

export default [sdf];
