// smoke: smoke, steam and moving air in a box (src/solvers/smoke.js), with sources, obstacles and wind.
import { Geometry, Field, AttribTable } from '../geo/geometry.js';
import { parse, compileElement } from '../expr.js';
import { fail } from '../errors.js';
import { solidCells } from './obstacles.js';
import { trapGpuErrors } from '../host/gpu.js';
import { nodeMemory, plannedFits, plannedWork, workCounter } from '../geo/limits.js';
import * as SH from './shapes.js';

// The work a smoke run does (geo/limits.js WORK_LIMITS.smoke), in cell passes: every cell, every substep of every frame,
// its pressure iterations and the rest of its step (SMOKE_STEP passes' worth); a small grid counts as SMOKE_FLOOR cells.
// { units, product }
const SMOKE_FLOOR = 1 << 16, SMOKE_STEP = 32;
export function smokeWork(cells, frames, { substeps, iterations }) {
  return { units: Math.max(cells, SMOKE_FLOOR) * frames * substeps * (iterations + SMOKE_STEP), product: `cell passes (${cells} cells${cells < SMOKE_FLOOR ? `, counted as ${SMOKE_FLOOR},` : ''} x ${frames} frames x ${substeps} substeps x (${iterations} iterations + ${SMOKE_STEP}))` };
}
// The cells its sources look at (geo/limits.js WORK_LIMITS.sourceCells, whatever the run's length): each source's box of
// cells in the grid, as the op walks it (at least one a source). sources: [{ at, radius }] and/or points with a radius
// attribute; { units, count }
export function sourceWork(sources, points, { dims, min, dx }) {
  const span = (v, r, c) => { const lo = Math.max(0, Math.floor((v - r - min[c]) / dx)), hi = Math.min(dims[c] - 1, Math.floor((v + r - min[c]) / dx)); return hi >= lo ? hi - lo + 1 : 0; };
  const box = (x, y, z, r) => Math.max(1, span(x, r, 0) * span(y, r, 1) * span(z, r, 2));
  let units = 0, count = 0;
  for (const e of sources) { units += box(e.at[0], e.at[1], e.at[2], e.radius); count++; }
  const R = points?.pointCount && points.points.has('radius') ? points.points.data('radius') : null;
  if (R) { const P = points.P; for (let i = 0; i < points.pointCount; i++) { units += box(P[i * 3], P[i * 3 + 1], P[i * 3 + 2], R[i]); count++; } }
  return { units, count };
}
// what a source in the op's list holds (its place, radius and rates, in a plain object): in values
const SOURCE_WORDS = 24;
// The starting velocity's work (WORK_LIMITS.smokeInitial, whatever the run's length): each expression's terms (the nodes of
// its parse) x the faces it is evaluated on. initial: three expressions, or none; { units, terms }
const termsOf = ast => {
  let n = 0;
  for (const stack = [ast]; stack.length;) {
    const a = stack.pop();
    if (Array.isArray(a)) { for (const x of a) stack.push(x); continue; }
    if (!a || typeof a !== 'object') continue;
    if (a.k) n++;
    for (const v of Object.values(a)) if (v && typeof v === 'object') stack.push(v);
  }
  return n;
};
export function initialWork(initial, [NX, NY, NZ]) {
  if (initial.length !== 3) return { units: 0, terms: [] };
  const terms = initial.map(e => { try { return termsOf(parse(e)); } catch { return 0; } });
  return { units: (NX + 1) * NY * NZ * terms[0] + NX * (NY + 1) * NZ * terms[1] + NX * NY * (NZ + 1) * terms[2], terms };
}
// The probes' search, as it runs below: over the second half of the frames, frequencies from two cycles per half up to a
// quarter of the frame rate in steps of a quarter cycle per half: { half, freqs, terms } (terms: what one probe's sums take)
export function probeSearch(frames, fps) {
  const h0 = Math.floor(frames / 2), half = frames - h0, dur = half / fps;
  let freqs = 0;
  if (half > 0) for (let fq = 2 / dur; fq <= fps / 4; fq += 1 / (4 * dur)) freqs++;
  return { half, freqs, terms: half * freqs };
}
// What the smoke solver allocates for a box of NX x NY x NZ cells, buffer by buffer, in values (src/solvers/smoke.js
// createSmoke as the op makes it, readback): on each set of faces the velocity twice and, for its MacCormack advection,
// forward, back and the bounds (a vec2); per cell the scalars (density and temperature: a vec2) twice and four more for their
// advection (ahead, back and both bounds), the pressure twice, the divergence, the solid cells (copied), with deposit its
// record, the sources (copied: a vec4), and the probes' places: each on the GPU and in the array three.js keeps of it. Read
// back: the faces, the scalars, the pressure and the deposit, and the copies sliced from them. (The probes' record is
// counted with the probes.)
export function smokeBuffers(NX, NY, NZ, { deposit = false, probes = 0 } = {}) {
  const NC = NX * NY * NZ, faces = [['x', (NX + 1) * NY * NZ], ['y', NX * (NY + 1) * NZ], ['z', NX * NY * (NZ + 1)]];
  const both = (v, what) => [[v, `${what} on the GPU`], [v, `${what} (the array three.js keeps of it)`]];
  const out = [];
  for (const [a, n] of faces) out.push(...both(n, `${a} velocity`), ...both(n, `${a} velocity's second buffer`), ...both(n, `${a} velocity forward`), ...both(n, `${a} velocity back`), ...both(2 * n, `${a} velocity's bounds`));
  for (const what of ['scalars', "scalars' second buffer", 'scalars ahead', 'scalars back', "scalars' lower bound", "scalars' upper bound"]) out.push(...both(2 * NC, what));
  for (const what of ['pressure', "pressure's second buffer", 'divergence', 'solid cells', ...(deposit ? ['deposit'] : [])]) out.push(...both(NC, what));
  out.push(...both(4 * NC, 'sources'), ...(probes ? both(4 * probes, "probes' places") : []));
  for (const [a, n] of faces) out.push([n, `${a} velocity read back`], [n, `${a} velocity's copy`]);
  out.push([2 * NC, 'scalars read back'], [2 * NC, "scalars' copy"]);
  for (const what of ['pressure', ...(deposit ? ['deposit'] : [])]) out.push([NC, `${what} read back`], [NC, `${what}'s copy`]);
  return out;
}

const smoke = {
  name: 'smoke', version: 4, category: 'simulate',
  summary: 'Smoke, steam and moving air in a box on the GPU (stable fluids on a staggered grid): sources that add smoke, heat and upward speed; buoyancy, wind, dissipation and cooling; obstacles from closed meshes, a height field or a signed-distance volume. In water: a current through the box round a reef (faster where squeezed, eddies behind heads, slowed over the ground). Outputs a volume field with density, temperature and velocity.',
  inputs: { min: 0, max: 2, doc: 'Optional source points (attributes radius, density, temperature, speed: per-second rates and upward m/s), then optional obstacles (closed meshes, and/or a height field whose cells below its height layer are solid, and/or a volume field from sdf whose cells it puts inside are solid).' },
  settings: {
    min: { type: 'vec3', required: true, doc: 'Lower corner of the box (m).' },
    max: { type: 'vec3', required: true, doc: 'Upper corner of the box (m).' },
    dx: { type: 'number', default: 0.1, min: 1e-4, doc: 'Cell size (m).' },
    seconds: { type: 'number', max: 3600, default: 2, min: 0 },
    fps: { type: 'int', default: 30, min: 1, max: 10000 },
    substeps: { type: 'int', default: 1, min: 1, max: 100 },
    iterations: { type: 'int', default: 40, min: 2, max: 10000, doc: 'Pressure (Jacobi) iterations per substep: more keeps the flow closer to incompressible.' },
    sources: {
      type: 'array', default: [], doc: 'Spheres that add smoke: [{ at: [x, y, z], radius, density, temperature, speed }] (density and temperature per second; speed: upward m/s).',
      check: (v, key, op, node) => v.map(e => {
        if (!e || !Array.isArray(e.at) || e.at.length !== 3 || !e.at.every(Number.isFinite) || !(e.radius > 0)) fail('setting_type', `each source needs at: [x, y, z] and radius > 0, got ${JSON.stringify(e)}.`, { node, op: op.name });
        return { at: e.at.slice(), radius: e.radius, density: e.density ?? 1, temperature: e.temperature ?? 0, speed: e.speed ?? 0 };
      }),
    },
    buoyancy: { type: 'number', default: 1, doc: 'Upward acceleration per degree above ambient (m/s^2 per unit temperature).' },
    weight: { type: 'number', default: 0, doc: 'Downward acceleration per unit density (heavy smoke sinks).' },
    ambient: { type: 'number', default: 0, doc: 'The surrounding air temperature.' },
    dissipation: { type: 'number', default: 0, min: 0, doc: 'Share of the smoke that thins out per second.' },
    cooling: { type: 'number', default: 0, min: 0, doc: 'How fast temperature returns to ambient (per second).' },
    wind: { type: 'vec3', default: [0, 0, 0], doc: 'Wind velocity (m/s) the air is pulled toward at windRate.' },
    windRate: { type: 'number', default: 0, min: 0, doc: 'How fast the air takes the wind (per second); 0: no wind.' },
    turbulence: { type: 'number', default: 0, min: 0, doc: 'An animated noise force (m/s^2) that breaks plumes into eddies; 0: none.' },
    turbulenceScale: { type: 'number', default: 1, min: 1e-3, doc: 'Size of the turbulent eddies (m).' },
    openTop: { type: 'bool', default: true, doc: 'Let air and smoke leave through the top (otherwise the box is closed).' },
    initial: { type: 'strings', default: [], doc: "Starting velocity as three expressions in x, y, z (world m): ['sin(x) * cos(y)', '-cos(x) * sin(y)', '0']; projected to be incompressible." },
    inflow: { type: 'number', default: 0, min: 0, doc: 'A wind tunnel: air enters through the x-min face at this speed (m/s) and leaves through the x-max face; it starts moving at this speed everywhere. 0: no tunnel.' },
    current: { type: 'vec2', default: [0, 0], doc: 'A current [ux, uz] (m/s): water (or air) enters through the upstream x and z faces at this velocity and leaves through the downstream ones; it starts moving at it everywhere. [0, 0]: none.' },
    water: { type: 'bool', default: false, doc: 'Water: no buoyancy or weight, and a closed top (the sea surface as a lid the current slips along).' },
    wallDrag: { type: 'number', default: 0, min: 0, doc: 'How fast flow just over the ground is drawn toward half the speed of the flow above it (per second): a boundary layer, slower near the bottom.' },
    sponge: { type: 'number', default: 3, min: 0, doc: 'Cells along each inlet where the water is held to the current (so a current at an angle comes in whole).' },
    deposit: { type: 'bool', default: false, doc: "Record where the smoke touches obstacles: a 'deposit' layer (density x seconds in the fluid cells next to them), for soot and stains (weather's second input)." },
    probes: { type: 'array', check: SH.shaped(SH.listOf(SH.vec(3), 256)), default: [], doc: 'Points [x, y, z] (world m) where the velocity is recorded every frame: detail.smoke.probes gives each one\'s series, and over the second half of the run its mean, spread and dominant frequency (spectral peak).' },
  },
  reads: ['sources: P, radius, density?, temperature?, speed?', 'obstacles: closed polygons, height field (height)'], writes: ["field 'smoke': density, temperature, speed, vx, vy, vz", 'detail.smoke'],
  example: "g.smoke('steam', [vents, city], { min: [-10, 0, -10], max: [10, 12, 10], dx: 0.2, seconds: 8, buoyancy: 2, dissipation: 0.2, cooling: 0.3, wind: [1.5, 0, 0], windRate: 0.5 })",
  pitfalls: [
    'Memory and time grow with (size / dx)^3: a 20 m box at 0.2 m is a million cells.',
    'Semi-Lagrangian advection smooths and slowly loses fine detail; the total amount of smoke is not kept exactly (detail.smoke.mass shows it).',
  ],
  cook: async (ctx, inputs, s) => {
    const [srcPts, obstacles] = inputs;
    const dims = s.max.map((v, c) => Math.round((v - s.min[c]) / s.dx));
    if (dims.some(d => d < 2)) ctx.fail('setting_range', 'The box must be at least two cells along each axis.');
    const [NX, NY, NZ] = dims, NC = NX * NY * NZ;
    if (!(NC <= 16e6)) ctx.fail('too_big', `The grid would have ${(NC / 1e6).toFixed(1)} million cells.`, { hint: 'Increase dx or shrink the box.' });
    // what it makes, held to the node's limits before anything is made or the GPU is asked for: the field's eight layers
    // (nine with deposit), and the probes' record, every probe's velocity every frame (on the GPU, then in detail.smoke)
    const layers = 8 + (s.deposit ? 1 : 0), NPR = s.probes.length, frames = Math.round(s.seconds * s.fps);
    plannedFits(ctx.limits, { values: layers * NC + 4 * NPR * frames }, `smoke (${layers} layers of ${NX} x ${NY} x ${NZ} cells${NPR ? `, and ${NPR} probes recorded over ${frames} frames` : ''})`);
    // and the work, before anything is made or the GPU is asked for (smokeWork), and the probes' search over the second
    // half of their series (probeSearch: the terms it sums)
    const work = smokeWork(NC, frames, s);
    plannedWork(ctx.limits, 'smoke', work.units, { where: 'smoke', product: work.product, ask: 'Fewer seconds or frames per second, fewer substeps or iterations, or fewer cells (a larger dx or a smaller box)' });
    if (NPR) { const q = probeSearch(frames, s.fps); plannedWork(ctx.limits, 'smokeProbes', NPR * q.terms, { where: 'smoke\'s probes', product: `terms of their search (${NPR} probes x ${q.half} frames x ${q.freqs} frequencies)`, ask: 'Fewer probes, or fewer seconds or frames per second' }); }
    // and the cells its sources look at, however short the run (a source with a vast radius looks at every cell of the box,
    // and every source point is a source): each one's box of cells, summed (sourceWork)
    const sw = sourceWork(s.sources, srcPts, { dims, min: s.min, dx: s.dx });
    plannedWork(ctx.limits, 'sourceCells', sw.units, { where: 'smoke', product: `cells looked at for its sources (${sw.count} sources, the cells of each one's box summed)`, ask: 'Fewer sources or source points, or smaller radii' });
    // and its starting velocity's expressions, each on every face of its axis (initialWork)
    const ini = initialWork(s.initial, dims);
    plannedWork(ctx.limits, 'smokeInitial', ini.units, { where: 'smoke', product: `terms of its starting velocity (expressions of ${ini.terms.join(', ')} terms, each on the faces of its axis of ${NX} x ${NY} x ${NZ} cells)`, ask: 'Shorter expressions in initial, or fewer cells' });
    // and what holds the probes' record while it cooks, counted with the rest of the node's memory before the GPU is asked
    // for: every probe every frame on the GPU, in the array three.js keeps of it, as it is read back and copied; one probe's
    // series at a time, in a typed array; every probe's series in detail.smoke (three plain arrays a probe)
    const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'smoke');
    let probeSeries = null;
    if (NPR && frames) {
      for (const what of ["the probes' record on the GPU", 'the array three.js keeps of it', 'the record read back', 'its copy']) mem.reserve(4 * NPR * frames, what);
      probeSeries = mem.alloc(Float32Array, 3 * frames, "a probe's series");
      for (let q = 0; q < 3 * NPR; q++) mem.reserve(2 * frames, "the probes' series in detail.smoke");
    }
    // and the solver's own buffers, the arrays three.js keeps of them and what is read back (smokeBuffers)
    for (const [v, what] of smokeBuffers(NX, NY, NZ, { deposit: s.deposit, probes: NPR })) mem.reserve(v, `the smoke solver's ${what} (a box of ${NX} x ${NY} x ${NZ} cells)`);
    // and the source points as the op lists them (a plain object each)
    if (srcPts?.pointCount) mem.reserve(srcPts.pointCount * SOURCE_WORDS, `the ${srcPts.pointCount} source points' list`);
    const o = s.min, dx = s.dx, cell = (i, j, k) => [o[0] + (i + 0.5) * dx, o[1] + (j + 0.5) * dx, o[2] + (k + 0.5) * dx];
    // solids: cells under a height field's ground, and cells inside closed meshes (ray parity)
    const vf = obstacles ? [...obstacles.fields.values()].find(f => f.kind === 'volume' && f.layers.has('sdf')) : null;
    const sd = vf ? (await import('../solvers/sdf.js')).createSdf({ data: vf.layer('sdf'), dims: vf.dims, origin: vf.origin, dx: vf.dx }) : null;
    // (the rays it casts through the obstacles' meshes, counted as they are cast, however short the run: obstacles.js)
    const rays = workCounter(ctx.limits, 'obstacleRays', { where: 'smoke', product: "rays cast through its obstacles (one up from each cell, one more for each crossing, and one for each triangle of their tree)", ask: 'Fewer cells (a larger dx or a smaller box), or obstacles with fewer triangles' });
    const solid = solidCells(obstacles, { dims, min: s.min, dx, sdf: sd, work: rays, mem });
    // sources: per-second density and temperature, upward speed
    const source = mem.alloc(Float32Array, NC * 4, 'the sources, per cell');
    const list = s.sources.slice();
    if (srcPts?.pointCount) {
      const P = srcPts.P, A = n => srcPts.points.has(n) ? srcPts.points.data(n) : null, r = A('radius'), d = A('density'), t = A('temperature'), sp = A('speed');
      if (!r) ctx.fail('missing_attribute', 'Source points need a radius attribute (m).');
      for (let i = 0; i < srcPts.pointCount; i++) list.push({ at: [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]], radius: r[i], density: d ? d[i] : 1, temperature: t ? t[i] : 0, speed: sp ? sp[i] : 0 });
    }
    let srcCells = 0;
    for (const e of list) {
      const lo = e.at.map((v, c) => Math.max(0, Math.floor((v - e.radius - o[c]) / dx))), hi = e.at.map((v, c) => Math.min(dims[c] - 1, Math.floor((v + e.radius - o[c]) / dx)));
      for (let k = lo[2]; k <= hi[2]; k++) for (let j = lo[1]; j <= hi[1]; j++) for (let i = lo[0]; i <= hi[0]; i++) {
        const [x, y, z] = cell(i, j, k);
        if (Math.hypot(x - e.at[0], y - e.at[1], z - e.at[2]) > e.radius) continue;
        const id = (i + NX * (j + NY * k)) * 4;
        source[id] += e.density; source[id + 1] += e.temperature; source[id + 2] = Math.max(source[id + 2], e.speed); srcCells++;
      }
    }
    if (list.length && !srcCells) ctx.fail('setting_range', 'The sources cover no cell centre of the box.', { hint: `Cells are ${dx} m: give each source a radius of at least ${(dx * 0.75).toFixed(3)} m, inside the box.` });
    // initial velocity from expressions, on the faces
    let u0 = null, v0 = null, w0 = null;
    if (s.initial.length) {
      if (s.initial.length !== 3) ctx.fail('setting_type', 'initial needs three expressions: [vx, vy, vz].');
      // (each set of faces' places, three numbers a face, and the velocity on them, counted with the node's memory first)
      const faces = (A, B, C, off) => { mem.reserve(3 * A * B * C, "the faces' places"); const t = new AttribTable('face', A * B * C), X = t.add('x').data, Y = t.add('y').data, Z = t.add('z').data; let q = 0; for (let k = 0; k < C; k++) for (let j = 0; j < B; j++) for (let i = 0; i < A; i++, q++) { X[q] = o[0] + (i + off[0]) * dx; Y[q] = o[1] + (j + off[1]) * dx; Z[q] = o[2] + (k + off[2]) * dx; } return t; };
      const evalOn = (expr, t) => { const f = compileElement(parse(expr), t), a = mem.alloc(Float32Array, t.count, 'the starting velocity'); for (let q = 0; q < t.count; q++) a[q] = +f(q); return a; };
      u0 = evalOn(s.initial[0], faces(NX + 1, NY, NZ, [0, 0.5, 0.5])); v0 = evalOn(s.initial[1], faces(NX, NY + 1, NZ, [0.5, 0, 0.5])); w0 = evalOn(s.initial[2], faces(NX, NY, NZ + 1, [0.5, 0.5, 0]));
    }
    const hasCurrent = s.current[0] !== 0 || s.current[1] !== 0;
    if (hasCurrent && s.inflow > 0) ctx.fail('setting_range', 'Give a wind tunnel (inflow) or a current, not both.', { hint: 'A current [u, 0] along +x is a wind tunnel with a sponge at its inlet.' });
    if (s.inflow > 0 && !u0) u0 = mem.alloc(Float32Array, (NX + 1) * NY * NZ, 'the starting velocity').fill(s.inflow);
    if (hasCurrent && !u0) { u0 = mem.alloc(Float32Array, (NX + 1) * NY * NZ, 'the starting velocity').fill(s.current[0]); w0 = mem.alloc(Float32Array, NX * NY * (NZ + 1), 'the starting velocity').fill(s.current[1]); v0 = mem.alloc(Float32Array, NX * (NY + 1) * NZ, 'the starting velocity'); }
    for (const p of s.probes) if (!Array.isArray(p) || p.length !== 3 || p.some((v, c) => !(v >= s.min[c] && v <= s.max[c]))) ctx.fail('setting_range', `Probe ${JSON.stringify(p)} is not a point [x, y, z] inside the box.`);
    const scalars = mem.alloc(Float32Array, NC * 2, 'the starting density and temperature'); for (let c = 0; c < NC; c++) scalars[c * 2 + 1] = s.ambient;

    const gpu = await ctx.gpu();
    const { createSmoke } = await import('../solvers/smoke.js');
    const steps = Math.round(s.seconds * s.fps);
    const sim = createSmoke(gpu.renderer, { deposit: s.deposit, inflow: s.inflow, ...(hasCurrent ? { current: s.current, sponge: s.sponge } : {}), wallDrag: s.wallDrag, probes: s.probes.map(p => p.map((v, c) => (v - o[c]) / dx)), probeFrames: s.probes.length ? steps : 0, nx: NX, ny: NY, nz: NZ, dx, solid, source, u: u0, v: v0, w: w0, scalars, buoyancy: s.water ? 0 : s.buoyancy, weight: s.water ? 0 : s.weight, ambient: s.ambient, dissipation: s.dissipation, cooling: s.cooling, wind: s.wind, windRate: s.windRate, turbulence: s.turbulence, turbulenceScale: s.turbulenceScale, openTop: s.water ? false : s.openTop, iterations: s.iterations });
    let state, rec = null;
    await trapGpuErrors(gpu, 'the smoke solver', async () => {
      if (s.initial.length) sim.project();
      for (let k = 0; k < steps; k++) { sim.step(1 / s.fps, s.substeps); sim.recordProbe(k); if (k % 10 === 9) await gpu.device.queue.onSubmittedWorkDone(); }
      state = await sim.readback();
      rec = await sim.readProbes();
    });
    // the result at cell centres
    const f = new Field({ kind: 'volume', dims: [NX, NY, NZ], origin: s.min, dx });
    const layer = what => mem.alloc(Float32Array, NC, `the ${what} layer`);
    const den = layer('density'), tem = layer('temperature'), vx = layer('vx'), vy = layer('vy'), vz = layer('vz'), sp = layer('speed');
    const iu = (i, j, k) => i + (NX + 1) * (j + NY * k), iv = (i, j, k) => i + NX * (j + (NY + 1) * k), iw = (i, j, k) => i + NX * (j + NY * k);
    let mass = 0, energy = 0, maxDiv = 0, maxSpeed = 0; const cen = [0, 0, 0];
    for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
      const c = i + NX * (j + NY * k);
      den[c] = state.s[c * 2]; tem[c] = state.s[c * 2 + 1];
      vx[c] = (state.u[iu(i, j, k)] + state.u[iu(i + 1, j, k)]) / 2; vy[c] = (state.v[iv(i, j, k)] + state.v[iv(i, j + 1, k)]) / 2; vz[c] = (state.w[iw(i, j, k)] + state.w[iw(i, j, k + 1)]) / 2;
      sp[c] = Math.hypot(vx[c], vy[c], vz[c]); maxSpeed = Math.max(maxSpeed, sp[c]); mass += den[c] * dx ** 3; energy += 0.5 * sp[c] ** 2 * dx ** 3;
      { const [x, y, z] = cell(i, j, k); cen[0] += den[c] * x; cen[1] += den[c] * y; cen[2] += den[c] * z; }
      if (!solid[c]) { const d = (state.u[iu(i + 1, j, k)] - state.u[iu(i, j, k)] + state.v[iv(i, j + 1, k)] - state.v[iv(i, j, k)] + state.w[iw(i, j, k + 1)] - state.w[iw(i, j, k)]) / dx; maxDiv = Math.max(maxDiv, Math.abs(d)); }
      if (!Number.isFinite(den[c]) || !Number.isFinite(sp[c])) ctx.fail('sim_diverged', `The smoke became ${den[c]} / ${sp[c]} at cell (${i}, ${j}, ${k}).`, { hint: 'Use more substeps or smaller sources.' });
    }
    // vorticity: the length of the curl, central differences between cell centres (one-sided at the walls)
    const vort = layer('vorticity'), at = (a, i, j, k) => a[Math.min(NX - 1, Math.max(0, i)) + NX * (Math.min(NY - 1, Math.max(0, j)) + NY * Math.min(NZ - 1, Math.max(0, k)))];
    const d = (a, i, j, k, ax) => { const [di, dj, dk] = [ax === 0 ? 1 : 0, ax === 1 ? 1 : 0, ax === 2 ? 1 : 0], lo = [i - di, j - dj, k - dk], hi = [i + di, j + dj, k + dk], n = [NX, NY, NZ][ax], c = [i, j, k][ax];
      const span = (Math.min(n - 1, c + 1) - Math.max(0, c - 1)) * dx; return span > 0 ? (at(a, ...hi) - at(a, ...lo)) / span : 0; };
    for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
      const c = i + NX * (j + NY * k);
      if (solid[c]) continue;
      vort[c] = Math.hypot(d(vz, i, j, k, 1) - d(vy, i, j, k, 2), d(vx, i, j, k, 2) - d(vz, i, j, k, 0), d(vy, i, j, k, 0) - d(vx, i, j, k, 1));
    }
    for (const [name, d] of [['density', den], ['temperature', tem], ['speed', sp], ['vx', vx], ['vy', vy], ['vz', vz], ['vorticity', vort], ['solid', solid]]) f.setLayer(name, d);
    if (state.deposit) f.setLayer('deposit', Float32Array.from(state.deposit));
    const g = new Geometry();
    g.fields.set('smoke', f);
    const total = mass / dx ** 3, centroid = total > 0 ? cen.map(v => v / total) : null;
    const injected = list.length ? source.reduce((t, v, q) => q % 4 === 0 ? t + v : t, 0) * dx ** 3 * steps / s.fps : 0;
    const mv = [0, 0, 0]; let fluid = 0;
    for (let c = 0; c < NC; c++) if (!solid[c]) { mv[0] += vx[c]; mv[1] += vy[c]; mv[2] += vz[c]; fluid++; }
    g.detail.smoke = { meanVelocity: mv.map(v => +(v / Math.max(fluid, 1)).toPrecision(6)), dims, cells: NC, solid: solid.reduce((a, b) => a + b, 0), seconds: steps / s.fps, mass, injected, centroid, kineticEnergy: energy, maxSpeed, maxDivergence: maxDiv };
    if (rec) {
      // per probe: the series (every frame), and over its second half each component's mean and spread, and the dominant
      // frequency of the component that varies most: the peak of its spectrum (a direct Fourier sum, steps of a quarter of
      // 1 / the half's duration, from two cycles per half up to a quarter of the frame rate)
      const NPR = s.probes.length, h0 = Math.floor(steps / 2), dur = (steps - h0) / s.fps;
      g.detail.smoke.probes = s.probes.map((at, q) => {
        for (let c = 0; c < 3; c++) for (let t = 0; t < steps; t++) probeSeries[c * steps + t] = rec[(t * NPR + q) * 4 + c];
        const series = [0, 1, 2].map(c => probeSeries.subarray(c * steps, (c + 1) * steps));
        const half = series.map(a => a.subarray(h0)), mean = half.map(a => a.reduce((x, y) => x + y, 0) / a.length);
        const std = half.map((a, c) => Math.sqrt(a.reduce((x, y) => x + (y - mean[c]) ** 2, 0) / a.length)), c = std.indexOf(Math.max(...std));
        let best = 0, peak = 0;
        for (let fq = 2 / dur; fq <= s.fps / 4; fq += 1 / (4 * dur)) {
          let re = 0, im = 0; half[c].forEach((v, t) => { const ph = 2 * Math.PI * fq * t / s.fps; re += (v - mean[c]) * Math.cos(ph); im += (v - mean[c]) * Math.sin(ph); });
          const amp = Math.hypot(re, im); if (amp > peak) { peak = amp; best = fq; }
        }
        return { at, mean, std, component: 'xyz'[c], frequency: best, series: series.map(a => Array.from(a, v => +v.toFixed(4))) };
      });
    }
    return g;
  },
};

export default [smoke];
