// erode: hydraulic and thermal erosion of a height field on the GPU (src/solvers/erode.js): rain carves channels and drops
// sediment in fans and basins; slopes steeper than the talus angle slump back to it.
import { pickField } from './fields.js';
import { settle, trapGpuErrors } from '../host/gpu.js';
import { plannedFits, plannedWork } from '../geo/limits.js';

// The work an erosion run does (geo/limits.js WORK_LIMITS.erode), in cell steps: every cell, every iteration (its seven
// passes), and ERODE_AFTER steps' worth for the start, the read-back and the layers after it; a small field counts as
// ERODE_FLOOR cells (each iteration's dispatches take their time whatever the grid). { units, product }
const ERODE_FLOOR = 1 << 16, ERODE_AFTER = 32;
export function erodeWork(cells, iterations) {
  return { units: Math.max(cells, ERODE_FLOOR) * (iterations + ERODE_AFTER), product: `cell steps (${cells} cells${cells < ERODE_FLOOR ? `, counted as ${ERODE_FLOOR},` : ''} x (${iterations} iterations + ${ERODE_AFTER}))` };
}

// What the erosion solver allocates for n cells, buffer by buffer, in values (src/solvers/erode.js createErode, readback):
// the bed, water and sediment twice each and the discharge (one a cell, copied or new), the outflow, and its two halves
// (vec4s), the velocity (a vec2), each cell's softness and rain (a vec2): each on the GPU and in the array three.js keeps of
// it; read back, the bed, water, sediment and discharge, and the copies sliced from them.
function erodeBuffers(n) {
  const both = (v, what) => [[v, `${what} on the GPU`], [v, `${what} (the array three.js keeps of it)`]];
  const out = [];
  for (const what of ['bed', "bed's second buffer", 'water', "water's second buffer", 'sediment', "sediment's second buffer", 'discharge']) out.push(...both(n, what));
  out.push(...both(4 * n, 'outflow'), ...both(4 * n, 'outflow (first half)'), ...both(4 * n, 'outflow (second half)'), ...both(2 * n, 'velocity'), ...both(2 * n, "cells' softness and rain"));
  for (const what of ['bed', 'water', 'sediment', 'discharge']) out.push([n, `${what} read back`], [n, `${what}'s copy`]);
  return out;
}

const erode = {
  name: 'erode', version: 1, category: 'fields',
  summary: "Erode a height field's ground: rain carves channels and leaves fans and filled basins (hydraulic, the pipe model), steep slopes slump to the talus angle (thermal). Adds water, sediment, discharge (rivers) and erosion layers.",
  inputs: { min: 1, max: 1, doc: "A height field with a 'height' layer." },
  settings: {
    field: { type: 'string', default: '', doc: 'Which field (default: the only one).' },
    iterations: { type: 'int', default: 400, min: 1, max: 200000, doc: 'Steps of the erosion (each: rain, flow, dissolve/deposit, carry, slump).' },
    dt: { type: 'number', default: 0.05, min: 1e-4, max: 1, doc: 'Seconds a step (the water flow uses it; the dissolve, deposit and slump rates are per step).' },
    rain: { type: 'number', default: 0.01, min: 0, doc: 'Rain, m/s of simulated time (geologic: time is compressed).' },
    rainLayer: { type: 'string', default: '', doc: 'A layer that multiplies the rain per cell (0..1).' },
    capacity: { type: 'number', default: 1, min: 0, doc: 'Kc: sediment the water can carry per unit of speed and slope.' },
    dissolve: { type: 'number', default: 0.3, min: 0, max: 1, doc: 'Ks: share of the missing capacity taken from the bed a step.' },
    deposit: { type: 'number', default: 0.3, min: 0, max: 1, doc: 'Kd: share of the excess sediment dropped a step.' },
    evaporation: { type: 'number', default: 0.3, min: 0, doc: 'Ke: share of the water that evaporates per second.' },
    minSlope: { type: 'number', default: 0.05, min: 0, max: 1, doc: 'Flat ground still carries this much (as a sine of the slope).' },
    maxDepth: { type: 'number', default: 1, min: 0, doc: 'Water deeper than this (m) carries no more than at this depth (keeps pools from digging themselves deeper).' },
    talus: { type: 'number', default: 35, min: 1, max: 89, doc: 'Degrees: thermal erosion cuts slopes back to this angle.' },
    thermalRate: { type: 'number', default: 0.3, min: 0, max: 1, doc: 'Share of the excess over the talus slope that slides down a step. 0: no thermal erosion.' },
    softnessLayer: { type: 'string', default: '', doc: 'A layer that multiplies how easily the bed dissolves (hard rock 0.2, loose soil 2).' },
    seaLevel: { type: 'number', default: -1e9, doc: 'Cells whose ground is below this keep their water surface at it: rivers end there. Default: no sea.' },
  },
  reads: ['field: height, rainLayer?, softnessLayer?'], writes: ['field: height (eroded), water, sediment, discharge, erosion (ground removed, negative where deposited)', 'detail.erode'],
  example: "g.erode('weathered', hills, { iterations: 600, talus: 34, seaLevel: 0 })",
  pitfalls: [
    'Erosion time is not physical: rain and rates are per step; compare settings by their results (detail.erode shows how much moved).',
    'The edges of the field are walls: water collects against them unless there is a sea (seaLevel) or the ground slopes away from them.',
    'Ground plus sediment is conserved exactly (detail.erode.mass0 and mass); the sea does not take sediment away.',
    'Uniform rain wears highs down and fills lows more than it cuts sharp valley networks: for deeper channels raise capacity, lower thermalRate and evaporation, and run longer.',
  ],
  cook: async (ctx, [src], s) => {
    const g = src.clone();
    const [, f] = pickField(ctx, g, s.field);
    if (!f.layers.has('height')) ctx.fail('missing_layer', "erode needs the field's 'height' layer.", { hint: `Layers here: ${[...f.layers.keys()].join(', ')}.` });
    const layer = (what, name) => (f.layers.has(name) ? f.layer(name) : ctx.fail('missing_layer', `${what} names the layer '${name}', which the field does not have.`, { hint: `Layers here: ${[...f.layers.keys()].join(', ')}.` }));
    const [nx, nz] = f.dims, n = nx * nz, dx = f.dx;
    // the work, before anything is made or the GPU is asked for (erodeWork)
    const work = erodeWork(n, s.iterations);
    plannedWork(ctx.limits, 'erode', work.units, { where: 'erode', product: work.product, ask: 'Fewer iterations, or a coarser field' });
    // what the field comes out with (the layers it has and the ones erosion adds) and what the cook holds while it runs (the
    // solver's buffers on the GPU and read back, the start's layers and the erosion layer), before any is made or the GPU is
    // asked for
    const adds = ['water', 'sediment', 'discharge', 'erosion'].filter(k => !f.layers.has(k)).length;
    plannedFits(ctx.limits, { values: (f.layers.size + adds) * n }, `erode (${f.layers.size + adds} layers of ${nx} x ${nz} cells)`);
    for (const [v, what] of erodeBuffers(n)) ctx.reserve(v, `the erosion solver's ${what} (${nx} x ${nz} cells)`);
    const cellLayer = (what, src, fn) => { const a = ctx.alloc(Float32Array, n, `erode's ${what}`); if (src) for (let i = 0; i < n; i++) a[i] = fn(src[i]); return a; };
    const bed0 = cellLayer('starting bed', f.layer('height'), v => v);
    const rainMap = s.rainLayer ? cellLayer('rain', layer('rainLayer', s.rainLayer), v => Math.max(v, 0) * s.rain) : null;
    const softness = s.softnessLayer ? cellLayer('softness', layer('softnessLayer', s.softnessLayer), v => Math.max(v, 0)) : null;
    const water0 = cellLayer('starting water');
    for (let i = 0; i < n; i++) if (bed0[i] < s.seaLevel) water0[i] = s.seaLevel - bed0[i];
    const gpu = await ctx.gpu();
    const { createErode } = await import('../solvers/erode.js');
    const sim = createErode(gpu.renderer, { nx, nz, dx, bed: bed0, water: water0, rain: s.rain, rainMap, softness, Kc: s.capacity, Ks: s.dissolve, Kd: s.deposit, Ke: s.evaporation, minSlope: s.minSlope, maxDepth: s.maxDepth, talus: s.talus * Math.PI / 180, thermalRate: s.thermalRate, sea: s.seaLevel > -1e8 ? s.seaLevel : null });
    let r;
    await trapGpuErrors(gpu, 'the erosion solver', async () => {
      for (let k = 0; k < s.iterations; k += 50) { sim.step(s.dt, Math.min(50, s.iterations - k)); await settle(gpu); }
      r = await sim.readback();
    });
    let mass0 = 0, mass = 0, eroded = 0, deposited = 0, maxSlope = 0;
    const erosion = cellLayer('erosion layer');
    for (let i = 0; i < n; i++) {
      if (!Number.isFinite(r.bed[i]) || !Number.isFinite(r.water[i])) ctx.fail('sim_diverged', `The erosion became ${r.bed[i]} / ${r.water[i]} at cell ${i}.`, { hint: 'Use a smaller dt, or lower dissolve and deposit.' });
      mass0 += bed0[i]; mass += r.bed[i] + r.sediment[i];
      erosion[i] = bed0[i] - r.bed[i]; if (erosion[i] > 0) eroded += erosion[i]; else deposited -= erosion[i];
    }
    for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
      const i = z * nx + x, h = r.bed[i];
      if (x + 1 < nx) maxSlope = Math.max(maxSlope, Math.abs(r.bed[i + 1] - h) / dx);
      if (z + 1 < nz) maxSlope = Math.max(maxSlope, Math.abs(r.bed[i + nx] - h) / dx);
    }
    const cell = dx * dx;
    f.setLayer('height', r.bed); f.setLayer('water', r.water); f.setLayer('sediment', r.sediment); f.setLayer('discharge', r.discharge); f.setLayer('erosion', erosion);
    g.detail.erode = { iterations: s.iterations, mass0: mass0 * cell, mass: mass * cell, eroded: eroded * cell, deposited: deposited * cell, suspended: r.sediment.reduce((a, b) => a + b, 0) * cell, maxSlopeDeg: Math.atan(maxSlope) * 180 / Math.PI };
    return g;
  },
};

export default [erode];
