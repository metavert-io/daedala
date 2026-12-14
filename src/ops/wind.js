// wind: a steady 3D wind over terrain (src/solvers/wind.js on the GPU): faster over crests, channelled along valleys and
// through cols, turning over in the lee of steep crests. Writes the wind near the ground as height-field layers and the
// whole field as a volume, for snow, fire, cloth, ropes and particles to use.
import { Field } from '../geo/geometry.js';
import { pickField } from './code.js';
import { meshQuery } from '../geo/query.js';
import { trapGpuErrors } from '../host/gpu.js';
import { heightSampler, shelterSx, subgridShape } from '../solvers/wind.js';
import { plannedFits, plannedWork, workCounter } from '../geo/limits.js';
import { meshTriangles, meshTreeWords } from './obstacles.js';

// the most cells the wind's box (what it solves, at dx across and dy up) and its volume (what it writes, at dx every way)
// may have: some 400 MB of the box's velocity read back, and as much again for the volume's four layers
const WIND_MAX_CELLS = 24e6;
const cellsText = n => n < 1e12 ? `${(n / 1e6).toFixed(1)} million` : n.toPrecision(3);

// What the wind solver allocates for a box of NX x NY x NZ cells, buffer by buffer, in values (src/solvers/wind.js
// createWind, readback and residualCheck): per cell its type, its velocity (a vec4) and the multigrid's levels (a vec4 a cell
// on the finest; each coarser level halves at least one axis, so all of them together at most as much again); the faces
// twice (the first guess and the solved); per column its ground (copied) and two vec4s; the obstacles' cells (copied) when
// there are any: each on the GPU and in the array three.js keeps of it. The texture pages draw, on the GPU only (half-float
// RGBA: two values a cell; three.js keeps no copy of a storage texture). Read back (readback: the wind op's; the snow ops
// read none): the velocity and the copy sliced from it, the faces and the cell types.
export function windSolverBuffers(NX, NY, NZ, solid, { readback = true } = {}) {
  const NC = NX * NY * NZ, NCOL = NX * NZ, NF = (NX + 1) * NY * NZ + NX * (NY + 1) * NZ + NX * NY * (NZ + 1);
  const both = (v, what) => [[v, `${what} on the GPU`], [v, `${what} (the array three.js keeps of it)`]];
  return [
    ...both(NC, 'cell types'), ...both(4 * NC, 'velocity'), [2 * NC, 'texture'], ...both(4 * NC, 'finest multigrid level'), ...both(4 * NC, 'coarser multigrid levels'),
    ...both(NF, 'first guess on the faces'), ...both(NF, 'faces'), ...both(NCOL, 'ground'), ...both(8 * NCOL, 'columns'), ...(solid ? both(NC, 'obstacles') : []),
    ...(readback ? [[4 * NC, 'velocity read back'], [4 * NC, "velocity's copy"], [NF, 'faces read back'], [NC, 'cell types read back']] : []),
  ];
}

// The wind's work besides its solve (geo/limits.js WORK_LIMITS): the lee's scan on the GPU, every column looking upwind in
// steps of half a cell out to reach (the solver's shelter pass); and Winstral's Sx on the field's own cells, each looking
// upwind a cell at a time out to shelterReach. { lee, shelter }: [units, steps each]
export function windScans(cols, cells, { dx, reach, hdx, shelterReach }) {
  const leeSteps = Math.max(4, Math.ceil(reach / (dx * 0.5))), shelterSteps = Math.max(1, Math.ceil(shelterReach / hdx));
  return { lee: [cols * leeSteps, leeSteps], shelter: [cells * shelterSteps, shelterSteps] };
}

// cells of the wind's box inside the obstacles (closed meshes, an sdf volume), with their own vertical spacing: { solid,
// count }. ctx: the node's account (alloc, reserve); work: its rays, counted as obstacles.js counts them (one up from a
// cell, one more for each crossing, one for each triangle of the meshes' tree), before each is cast
export async function meshSolids(ctx, obstacles, dims, org, dx, dy, work) {
  const [NX, NY, NZ] = dims, solid = ctx.alloc(Float32Array, NX * NY * NZ, "the wind's obstacle cells");
  if (!obstacles) return { solid, count: 0 };
  const vf = [...obstacles.fields.values()].find(f => f.kind === 'volume' && f.layers.has('sdf'));
  const sd = vf ? (await import('../solvers/sdf.js')).createSdf({ data: vf.layer('sdf'), dims: vf.dims, origin: vf.origin, dx: vf.dx }) : null;
  if (obstacles.primCount) { const nt = meshTriangles(obstacles); work.add(nt); ctx.reserve(meshTreeWords(nt), `the obstacles' ray tree (${nt} triangles)`); }
  const meshes = obstacles.primCount ? meshQuery(obstacles) : null;
  // (the ray up from a cell must reach past the meshes' top, as in obstacles.js: 1 km, doubled until it passes their highest
  // point from the box's floor; obstacles within 1 km of the floor keep 1 km exactly)
  let up = 1e3;
  if (meshes) { const P = obstacles.P; let top = -Infinity; for (let i = 1; i < P.length; i += 3) if (P[i] > top) top = P[i]; while (up <= top - org[1] + dy && up < 1e300) up *= 2; }
  const inside = (x, y, z) => { let n = 0, oy = y; for (let t = 0; t < 64; t++) { work.add(1); const h = meshes.intersect(x, oy, z, 0, up, 0); if (!h) break; n++; oy = h.y + 1e-5; } return n % 2 === 1; };
  let count = 0;
  for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
    const x = org[0] + (i + 0.5) * dx, y = org[1] + (j + 0.5) * dy, z = org[2] + (k + 0.5) * dx, id = i + NX * (j + NY * k);
    if ((sd && sd.distanceAt(x, y, z) < 0) || (meshes && inside(x, y, z))) { solid[id] = 1; count++; }
  }
  return { solid, count };
}

const windOp = {
  name: 'wind', version: 1, category: 'simulate',
  summary: "A steady 3D wind over terrain, on the GPU: mass-consistent flow (the free wind with a boundary-layer profile, made divergence-free round the ground by a weighted projection, multigrid) that speeds up over crests, slows at the foot of slopes, goes round and along valleys and through cols in stable air, and turns over in a separation bubble behind crests whose lee is steeper than `separate`. Writes the wind near the ground as height-field layers (windX, windY, windZ, speedup, shelter (Winstral's Sx), sep) and the field as a volume 'wind' (u, v, w, flag). Pages solve the same live with daedala/solvers/wind.",
  inputs: { min: 1, max: 2, doc: "A height field with a 'height' layer; optionally obstacles: closed meshes (rock faces, seracs, buildings) or a volume with an 'sdf' layer." },
  settings: {
    field: { type: 'string', default: '', doc: 'Which field (default: the only one).' },
    toward: { type: 'number', default: 0, doc: 'Direction the wind blows toward, degrees (0 = +x, 90 = +z).' },
    speed: { type: 'number', default: 10, min: 0, doc: 'The free wind above the boundary layer, m/s.' },
    dx: { type: 'number', default: 0, min: 0, doc: "The wind's cell size, m (0: about 128 cells across the field, at least the field's own)." },
    dy: { type: 'number', default: 0, min: 0, doc: 'Vertical cell size, m (0: as dx). Finer near-ground layers for little cost; the volume is written at dx.' },
    top: { type: 'number', default: 0, min: 0, doc: 'Height of the box above the highest ground, m (0: the larger of 400 m and 0.6 of the relief).' },
    stability: { type: 'number', default: 1, min: 0.1, max: 20, doc: 'How much harder air rises than turns (alpha_v / alpha_h): 1 neutral (potential flow over crests), 2 to 5 stable (round hills, along valleys, through cols).' },
    z0: { type: 'number', default: 0.003, min: 1e-6, doc: 'Surface roughness, m (snow 1e-4 to 1e-3, rough snowy ground 0.003, scree 0.03).' },
    depth: { type: 'number', default: 200, min: 0, doc: 'Boundary layer: a log profile from the ground up to this height, the free wind above (0: uniform).' },
    separate: { type: 'number', default: 22, min: 1, max: 90, doc: 'A crest whose lee falls away more steeply than this (deg) sheds a separation bubble (90: none).' },
    descent: { type: 'number', default: 10, min: 1, max: 45, doc: "The dividing streamline's descent from the crest, deg: the bubble reattaches about 1 / tan(descent) crest heights downwind." },
    reverse: { type: 'number', default: 0.3, min: 0, max: 1, doc: 'Speed of the back-flow near the ground in a bubble, as a share of the wind above it.' },
    reach: { type: 'number', default: 1200, min: 0, doc: 'How far upwind a crest can shelter, m (the longest bubble).' },
    probe: { type: 'number', default: 5, min: 0.1, doc: 'Height above the ground of the surface layers, m.' },
    shelterReach: { type: 'number', default: 100, min: 0, doc: "Winstral's Sx is measured over this far upwind, m (100 to 300)." },
    subgrid: { type: 'number', default: 0.5, min: 0, max: 2, doc: "Gain of the terrain's small-scale shape below the wind's cells on the surface layers (MicroMet's curvature term): crests faster, hollows slower." },
    cycles: { type: 'int', default: 16, min: 1, max: 200, doc: 'Multigrid V-cycles (each cuts the divergence about threefold to tenfold, less on grids much finer vertically than across).' },
    gust: { type: 'number', default: 0.2, min: 0, max: 1, doc: 'Gust intensity for pages (written to detail; the layers are the mean wind).' },
    sides: { type: 'enum', values: ['open', 'closed-z'], default: 'open', doc: "The box's sides: 'open' (air flows in and out of all four), 'closed-z' (walls at the z sides: an infinite ridge or valley along z, for checks)." },
  },
  reads: ['field: height'], writes: ['field: windX, windY, windZ, speedup, shelter, sep', "field 'wind' (volume): u, v, w, flag", 'detail.wind'],
  example: "g.wind('air', mountain, { toward: 0, speed: 15, stability: 2 })",
  pitfalls: [
    'The box follows the field: a ridge cut by the field\'s edge is a cliff where the field ends. Leave a margin of flat or falling ground.',
    'Cells are staircase steps: crests lower than a couple of cells barely show in the 3D field; the surface layers add the small-scale shape (subgrid).',
    'The lee bubble is a model, not a resolved eddy: its size follows the crest\'s height and `descent`, its back-flow `reverse`.',
  ],
  cook: async (ctx, [src, obstacles], s) => {
    const g = src.clone();
    const [, f] = pickField(ctx, g, s.field);
    if (f.kind !== 'height' || !f.layers.has('height')) ctx.fail('missing_layer', "wind needs a height field with a 'height' layer.");
    const [hx, hz] = f.dims, hdx = f.dx, ho = f.origin, h = f.layer('height');
    const W = hx * hdx, D = hz * hdx;
    const dx = s.dx > 0 ? s.dx : Math.max(hdx, Math.max(W, D) / 128);
    const dy = s.dy > 0 ? s.dy : dx;
    const even8 = v => Math.max(8, Math.ceil(v / 8) * 8);
    const NX = even8(W / dx), NZ = even8(D / dx);
    let hmin = Infinity, hmax = -Infinity; for (const v of h) { if (v < hmin) hmin = v; if (v > hmax) hmax = v; }
    const top = hmax + (s.top > 0 ? s.top : Math.max(400, 0.6 * (hmax - hmin)));
    const bottom = hmin - dy, NY = even8((top - bottom) / dy);
    // the volume it writes, at dx up the column too (resampled from dy when they differ): counted with the box it solves,
    // before anything is made or the GPU is asked for (a fine dx under a coarse dy is a small box and a vast volume)
    const NYo = dy === dx ? NY : Math.max(2, Math.round(NY * dy / dx)), cells = NX * NY * NZ, volCells = NX * NYo * NZ;
    if (!(cells <= WIND_MAX_CELLS)) ctx.fail('too_big', `The wind's box would have ${cellsText(cells)} cells (${NX} x ${NY} x ${NZ}), more than ${WIND_MAX_CELLS / 1e6} million.`, { hint: 'Give a larger dx (and dy).' });
    if (!(volCells <= WIND_MAX_CELLS)) ctx.fail('too_big', `The wind's volume, written at dx (${dx} m) up the column as well as across, would have ${cellsText(volCells)} cells (${NX} x ${NYo} x ${NZ}), more than ${WIND_MAX_CELLS / 1e6} million.`, { hint: 'Give a dy nearer dx (the volume is resampled from dy to dx), or a larger dx.' });
    // (and what the node comes out with: the field's layers, the ones it has and the six the wind adds, and the volume's four)
    const adds = ['windX', 'windY', 'windZ', 'speedup', 'shelter', 'sep'].filter(k => !f.layers.has(k)).length;
    plannedFits(ctx.limits, { values: (f.layers.size + adds) * hx * hz + 4 * volCells }, `wind (${f.layers.size + adds} layers of ${hx} x ${hz} cells, and a volume of ${NX} x ${NYo} x ${NZ} cells with four layers)`);
    // and what it holds while it cooks, the box's buffers above all (a fine dy under a coarse dx is a vast box and a small
    // volume): the solver's, the obstacles' and the ground's, the surface layers and the volume's, before any is made
    for (const [v, what] of windSolverBuffers(NX, NY, NZ, !!obstacles)) ctx.reserve(v, `the wind solver's ${what} (a box of ${NX} x ${NY} x ${NZ} cells)`);
    ctx.reserve(hx * hz, "the wind's shelter layer");
    if (s.subgrid > 0) { ctx.reserve(hx * hz, "the terrain's small-scale curvature"); ctx.reserve(hx * hz, "the terrain's small-scale slope"); }
    // and the scans whatever the box: the lee's on the GPU, every column upwind to reach in half cells, and the shelter's on
    // the field's cells, upwind to shelterReach a cell at a time (windScans), before anything is made or the GPU is asked for
    const scan = windScans(NX * NZ, hx * hz, { dx, reach: s.reach, hdx, shelterReach: s.shelterReach });
    plannedWork(ctx.limits, 'windLee', scan.lee[0], { where: 'wind', product: `steps of its lee's scan (${NX * NZ} columns x ${scan.lee[1]} steps of half a cell out to ${s.reach} m)`, ask: 'A shorter reach, or a larger dx' });
    plannedWork(ctx.limits, 'windShelter', scan.shelter[0], { where: 'wind', product: `samples of its shelter (${hx * hz} cells x ${scan.shelter[1]} cells upwind out to ${s.shelterReach} m)`, ask: 'A shorter shelterReach, or a coarser field' });
    const org = [ho[0] + W / 2 - NX * dx / 2, bottom, ho[2] + D / 2 - NZ * dx / 2];
    // the ground per column: the mean of the field over the column's square (3 x 3 samples)
    const at = heightSampler(h, hx, hz, hdx, ho[0], ho[2]), ground = ctx.alloc(Float32Array, NX * NZ, "the wind's ground");
    for (let k = 0; k < NZ; k++) for (let i = 0; i < NX; i++) {
      let m = 0; for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) m += at(org[0] + (i + (a + 0.5) / 3) * dx, org[2] + (k + (b + 0.5) / 3) * dx);
      ground[k * NX + i] = m / 9;
    }
    const rays = workCounter(ctx.limits, 'obstacleRays', { where: 'wind', product: "rays cast through its obstacles (one up from each cell, one more for each crossing, and one for each triangle of their tree)", ask: 'A larger dx and dy, or obstacles with fewer triangles' });
    const { solid, count: meshCells } = await meshSolids(ctx, obstacles, [NX, NY, NZ], org, dx, dy, rays);
    const gpu = await ctx.gpu();
    const { createWind } = await import('../solvers/wind.js');
    const t0 = performance.now();
    const wind = createWind(gpu.renderer, { nx: NX, ny: NY, nz: NZ, dx, dy, origin: org, ground, solid: meshCells ? solid : null, stability: s.stability, profile: { z0: s.z0, depth: s.depth }, separate: s.separate, descent: s.descent, reverse: s.reverse, reach: s.reach, cycles: s.cycles, sides: s.sides, speed: s.speed, gust: { intensity: s.gust } });
    let snap, check;
    await trapGpuErrors(gpu, 'the wind solver', async () => { wind.solve({ toward: s.toward }); snap = await wind.readback(); check = await wind.residualCheck(); });
    const ms = performance.now() - t0;
    const V = snap.vel;
    for (let q = 0; q < V.length; q++) if (!Number.isFinite(V[q])) ctx.fail('sim_diverged', `The wind became ${V[q]} at cell ${Math.floor(q / 4)}.`, { hint: 'Try more cycles or a coarser dy.' });

    // surface layers at the height field's own cells
    const n = hx * hz, layer = what => ctx.alloc(Float32Array, n, `the wind's ${what} layer`);
    const wx = layer('windX'), wy = layer('windY'), wz = layer('windZ'), sup = layer('speedup'), sep = layer('sep');
    const free = s.depth > 0 ? Math.min(1, Math.log(s.probe / s.z0 + 1) / Math.log(s.depth / s.z0 + 1)) : 1;
    const sub = s.subgrid > 0 ? subgridShape(h, hx, hz, hdx, ho[0], ho[2], s.toward, dx) : null;
    const tmp = [0, 0, 0, 0];
    let maxUp = 0, reverseCells = 0, a = s.toward * Math.PI / 180;
    const ux = Math.cos(a), uz = Math.sin(a);
    for (let k = 0; k < hz; k++) for (let i = 0; i < hx; i++) {
      const c = k * hx + i, x = ho[0] + (i + 0.5) * hdx, z = ho[2] + (k + 0.5) * hdx;
      const m = wind.sampleMean(snap, x, h[c] + s.probe, z, tmp);
      let fac = 1;
      if (sub) fac = Math.min(1.8, Math.max(0.3, 1 + s.subgrid * Math.max(-0.5, Math.min(0.5, sub.curvature[c] * 2)) + 0.1 * s.subgrid * Math.max(-0.5, Math.min(0.5, sub.slope[c]))));
      wx[c] = m[0] * s.speed * fac; wy[c] = m[1] * s.speed * fac; wz[c] = m[2] * s.speed * fac; sep[c] = m[3] > 0.5 ? 1 : 0;
      sup[c] = Math.hypot(m[0], m[1], m[2]) * fac / free;
      if (sup[c] > maxUp) maxUp = sup[c];
      if (m[0] * ux + m[2] * uz < 0) reverseCells++;
    }
    f.setLayer('windX', wx); f.setLayer('windY', wy); f.setLayer('windZ', wz); f.setLayer('speedup', sup); f.setLayer('sep', sep);
    f.setLayer('shelter', shelterSx(h, hx, hz, hdx, ho[0], ho[2], s.toward, s.shelterReach));

    // the volume, at dx in every direction (resampled up the column when dy differs; NYo counted above)
    const vol = new Field({ kind: 'volume', dims: [NX, NYo, NZ], origin: org, dx });
    const vl = what => ctx.alloc(Float32Array, NX * NYo * NZ, `the wind volume's ${what} layer`);
    const U = vl('u'), Vv = vl('v'), Wv = vl('w'), Fl = vl('flag');
    let bubble = 0;
    for (let k = 0; k < NZ; k++) for (let j = 0; j < NYo; j++) for (let i = 0; i < NX; i++) {
      const id = i + NX * (j + NYo * k);
      const m = dy === dx ? [V[id * 4], V[id * 4 + 1], V[id * 4 + 2], V[id * 4 + 3]] : wind.sampleMean(snap, org[0] + (i + 0.5) * dx, org[1] + (j + 0.5) * dx, org[2] + (k + 0.5) * dx, tmp);
      U[id] = m[0] * s.speed; Vv[id] = m[1] * s.speed; Wv[id] = m[2] * s.speed; Fl[id] = m[3] > 0.5 ? 1 : m[3] < -0.5 ? -1 : 0;
      if (Fl[id] === 1) bubble++;
    }
    vol.setLayer('u', U); vol.setLayer('v', Vv); vol.setLayer('w', Wv); vol.setLayer('flag', Fl);
    g.fields.set('wind', vol);
    g.detail.wind = {
      toward: s.toward, speed: s.speed, stability: s.stability, gust: s.gust, dims: [NX, NY, NZ], dx, dy, origin: org, meshCells,
      maxDivergence: check.maxDiv * s.speed, airCells: check.air, bubbleCells: bubble, maxSpeedup: maxUp, reverseCells, ms: Math.round(ms),
    };
    return g;
  },
};

export default [windOp];
