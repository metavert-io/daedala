// combustion: fire in a box (src/solvers/combustion.js): fuel gas from burning things, burning where it is hot and has air,
// heat, soot, smoke; the box open to the air, its floor the terrain.
import { Geometry, Field } from '../geo/geometry.js';
import { sampler as fieldSampler } from './code.js';
import { trapGpuErrors } from '../host/gpu.js';
import { COMBUSTION } from '../solvers/combustion.js';
import { fail } from '../errors.js';
import { plannedFits, plannedWork } from '../geo/limits.js';

// The work a fire run does (geo/limits.js WORK_LIMITS.combustion), in cell passes: every cell, every substep of every frame,
// its pressure iterations (rounded up to even, as the solver runs them in pairs) and the rest of its step (COMBUSTION_STEP
// passes: advection, the reaction, vorticity, forces, divergence, the projection's subtraction and the copies), and
// COMBUSTION_AFTER passes' worth for the start, the read-back and the layers after it; a small box counts as
// COMBUSTION_FLOOR cells. Each profile read over the second half (every third frame) sums its layers' cells one column cell
// after another on the GPU, then waits for its read-back: COMBUSTION_PROFILE cell passes a column cell, a box's floor of at
// least COMBUSTION_COLUMNS of them. { units, product }
const COMBUSTION_FLOOR = 1 << 17, COMBUSTION_STEP = 25, COMBUSTION_AFTER = 256, COMBUSTION_PROFILE = 512, COMBUSTION_COLUMNS = 1 << 14;
export function combustionWork([NX, NY, NZ], frames, { substeps, iterations }) {
  const cells = NX * NY * NZ, its = Math.max(2, iterations + iterations % 2), h0 = Math.floor(frames / 2), profiles = frames > h0 ? Math.ceil((frames - h0) / 3) : 0;
  const columns = Math.max(NX * NZ, COMBUSTION_COLUMNS);
  return {
    units: Math.max(cells, COMBUSTION_FLOOR) * (frames * substeps * (its + COMBUSTION_STEP) + COMBUSTION_AFTER) + profiles * columns * COMBUSTION_PROFILE,
    product: `cell passes (${cells} cells${cells < COMBUSTION_FLOOR ? `, counted as ${COMBUSTION_FLOOR},` : ''} x (${frames} frames x ${substeps} substeps x (${its} iterations + ${COMBUSTION_STEP}) + ${COMBUSTION_AFTER}), and ${profiles} profiles x ${NX * NZ} columns${NX * NZ < COMBUSTION_COLUMNS ? `, counted as ${COMBUSTION_COLUMNS},` : ''} x ${COMBUSTION_PROFILE})`,
    profiles,
  };
}

// What the fire solver allocates for a box of NX x NY x NZ cells, buffer by buffer, in values (src/solvers/combustion.js
// createCombustion with no texture, readback): the velocity on the faces twice over, and three more of each for its
// MacCormack advection (forward, back, and the bounds: a vec2); per cell the scalars (fuel, temperature, soot, spent air: a
// vec4) twice and four times more for their advection, the vorticity (a vec4), the pressure twice, the divergence, the
// expansion, the vents' speed and the burning rate; per column the ground (copied), its source and the lights' sums (vec4s);
// per layer the profile (a vec2): each on the GPU and in the array three.js keeps of it. Read back: each face set, the
// scalars and the burning rate, and the copies sliced from them.
function combustionBuffers(NX, NY, NZ) {
  const NC = NX * NY * NZ, NG = NX * NZ, faces = [['x', (NX + 1) * NY * NZ], ['y', NX * (NY + 1) * NZ], ['z', NX * NY * (NZ + 1)]];
  const both = (v, what) => [[v, `${what} on the GPU`], [v, `${what} (the array three.js keeps of it)`]];
  const out = [];
  for (const [a, n] of faces) out.push(...both(n, `${a} velocity`), ...both(n, `${a} velocity's second buffer`), ...both(n, `${a} velocity forward`), ...both(n, `${a} velocity back`), ...both(2 * n, `${a} velocity's bounds`), [n, `${a} velocity read back`], [n, `${a} velocity's copy`]);
  for (const what of ['scalars', "scalars' second buffer", 'scalars ahead', 'scalars back', "scalars' lower bound", "scalars' upper bound", 'vorticity']) out.push(...both(4 * NC, what));
  out.push([4 * NC, 'scalars read back'], [4 * NC, "scalars' copy"]);
  for (const what of ['pressure', "pressure's second buffer", 'divergence', 'expansion', "vents' speed", 'burning rate']) out.push(...both(NC, what));
  out.push([NC, 'burning rate read back'], [NC, "burning rate's copy"]);
  out.push(...both(NG, 'ground'), ...both(4 * NG, 'ground source'), ...both(4 * NG, "columns' sums"), ...both(2 * NY, 'profile'));
  return out;
}

const num = (doc, def, min) => ({ type: 'number', default: def, ...(min !== undefined ? { min } : {}), doc });
const combustion = {
  name: 'combustion', version: 1, category: 'simulate',
  summary: 'Fire on the GPU: fuel gas released by burning things burns where it is hot and meets air, heating the gas (which rises and cools by radiating), making soot that glows while hot and becomes smoke, using up oxygen and expanding; vorticity confinement and turbulence keep it ragged. Sources are capsules (a burning limb, a crown, a log) and a layer on the ground; the box is open to the air and its floor follows a height field. Outputs a volume with fuel, temperature, soot, burning rate and speed, and the time-averaged flame height and heat release.',
  inputs: { min: 0, max: 1, doc: 'Optional terrain (a height field): cells under its height layer are ground.' },
  settings: {
    min: { type: 'vec3', required: true, doc: 'Lower corner of the box (m).' },
    max: { type: 'vec3', required: true, doc: 'Upper corner of the box (m).' },
    dx: num('Cell size (m).', 0.1, 1e-3),
    seconds: { ...num('How long to run (s), at most an hour.', 3, 0), max: 3600 },
    fps: { type: 'int', default: 60, min: 1, max: 1000 },
    substeps: { type: 'int', default: 1, min: 1, max: 20 },
    iterations: { type: 'int', default: 30, min: 2, max: 2000, doc: 'Pressure iterations per substep.' },
    emitters: {
      type: 'array', default: [], doc: 'Burning things: [{ a: [x, y, z], b: [x, y, z] (a capsule from a to b; b defaults to a), radius, fuel (fuel units per m^3 per s), heat (K per s, what lights it), soot (per s), speed (m/s upward) }], at most 64.',
      check: (v, key, op, node) => v.map(e => {
        if (!e || !Array.isArray(e.a) || e.a.length !== 3 || !(e.radius > 0)) fail('setting_type', `each emitter needs a: [x, y, z] and radius > 0, got ${JSON.stringify(e)}.`, { node, op: op.name });
        return { a: e.a.slice(), b: (e.b ?? e.a).slice(), radius: e.radius, fuel: e.fuel ?? 1, heat: e.heat ?? 0, soot: e.soot ?? 0, speed: e.speed ?? 0 };
      }),
    },
    wind: { type: 'vec3', default: [0, 0, 0], doc: 'Wind (m/s) the air takes at the sides of the box.' },
    buoyancy: num('Upward acceleration per kelvin above the air (m/s^2 per K); g / 290 is the physical value, smaller calms a fire for drawing.', COMBUSTION.buoyancy, 0),
    ignition: num('Fuel burns above this temperature (K above the air).', COMBUSTION.ignition, 0),
    burnRate: num('How fast fuel with air and heat burns (per second).', COMBUSTION.burnRate, 0),
    heat: num('Temperature rise per unit of fuel burned (K).', COMBUSTION.heat, 0),
    sootYield: num('Soot made per unit of fuel burned.', COMBUSTION.sootYield, 0),
    sootBurn: num('How fast hot soot burns away where there is air (per second).', COMBUSTION.sootBurn, 0),
    expansion: num('Gas expansion per unit of fuel burned per second (1/s): what makes flames push outward.', COMBUSTION.expansion, 0),
    cooling: num('Radiative cooling (K/s) at the reference temperature; it goes with the fourth power.', COMBUSTION.cooling, 0),
    coolingRef: num('The reference temperature (K above the air).', COMBUSTION.coolingRef, 1),
    mixing: num('Cooling by mixing with the air (per second).', COMBUSTION.mixing, 0),
    airReturn: num('How fast spent air is refreshed (per second): sets how far fuel travels before it finds air to burn in.', COMBUSTION.airReturn, 0),
    stoich: num("Oxygen used per unit of fuel burned (as a share of a cell's air).", COMBUSTION.stoich, 1e-3),
    entrain: num('Extra fresh air per unit of vorticity (s): eddies mixing air into the flame.', COMBUSTION.entrain, 0),
    vorticity: num('Vorticity confinement.', COMBUSTION.vorticity, 0),
    turbulence: num('Noise force (m/s^2) where it is hot.', COMBUSTION.turbulence, 0),
    turbulenceScale: num('Size of the turbulent eddies (m).', COMBUSTION.turbulenceScale, 1e-3),
    disturbance: num('Random kicks (m/s^2) cell by cell where it burns.', COMBUSTION.disturbance, 0),
    maxSpeed: num('Speed limit (m/s).', COMBUSTION.maxSpeed, 0),
  },
  reads: ['terrain: height field (height)'], writes: ["field 'fire': fuel, temperature, soot, burn, speed", 'detail.combustion'],
  example: "g.combustion('pool', [], { min: [-1.5, 0, -1.5], max: [1.5, 4, 1.5], dx: 0.1, seconds: 6, emitters: [{ a: [0, 0.05, 0], radius: 0.5, fuel: 4, heat: 2000 }] })",
  pitfalls: [
    'An emitter with fuel but no heat never lights unless something hot reaches it.',
    'The defaults are tuned for drawing (buoyancy below g / 290, a speed limit, turbulence); for measurements use the physical buoyancy and no limit.',
    'Memory and time grow with (size / dx)^3.',
  ],
  cook: async (ctx, inputs, s) => {
    const dims = s.max.map((v, c) => Math.round((v - s.min[c]) / s.dx));
    if (dims.some(d => d < 4)) ctx.fail('setting_range', 'The box must be at least four cells along each axis.');
    const [NX, NY, NZ] = dims, NC = NX * NY * NZ;
    if (NC > 8e6) ctx.fail('too_big', `The grid would have ${(NC / 1e6).toFixed(1)} million cells.`, { hint: 'Increase dx or shrink the box.' });
    if (s.emitters.length > 64) ctx.fail('setting_range', `At most 64 emitters, got ${s.emitters.length}.`);
    // the work, before anything is made or the GPU is asked for (combustionWork: the run's passes and its profiles)
    const steps = Math.round(s.seconds * s.fps), work = combustionWork(dims, steps, s);
    plannedWork(ctx.limits, 'combustion', work.units, { where: 'combustion', product: work.product, ask: 'Fewer seconds or frames per second, fewer substeps or iterations, or fewer cells (a larger dx or a smaller box)' });
    // what the node comes out with (the volume's five layers) and what it holds while it cooks (the solver's buffers on the
    // GPU and read back, the ground; and the profiles: each layer's burning summed, the flames' top of each profile and
    // those sorted, in plain arrays, and the profile read back, three plain arrays of its layers at a time), before any is
    // made or the GPU is asked for
    plannedFits(ctx.limits, { values: 5 * NC }, `combustion (five layers of ${NX} x ${NY} x ${NZ} cells)`);
    for (const [v, what] of combustionBuffers(NX, NY, NZ)) ctx.reserve(v, `the fire solver's ${what} (a box of ${NX} x ${NY} x ${NZ} cells)`);
    ctx.reserve(4 * work.profiles, `the flames' tops of ${work.profiles} profiles and their sorted copy (plain arrays)`);
    ctx.reserve(6 * NY, `a profile read back (three plain arrays of ${NY} layers)`);
    let ground = null;
    const terrain = inputs[0];
    if (terrain) {
      const hf = [...terrain.fields.values()].find(f => f.kind === 'height' && f.layers.has('height'));
      if (!hf) ctx.fail('missing_field', 'The terrain input needs a height field with a height layer.');
      const at = fieldSampler(hf, ctx), H = hf.layer('height'), [ox, , oz] = hf.origin;
      ground = ctx.alloc(Float32Array, NX * NZ, "the fire's ground");
      for (let k = 0; k < NZ; k++) for (let i = 0; i < NX; i++) {
        const x = Math.min(Math.max(s.min[0] + (i + 0.5) * s.dx, ox), ox + hf.dims[0] * hf.dx), z = Math.min(Math.max(s.min[2] + (k + 0.5) * s.dx, oz), oz + hf.dims[1] * hf.dx);
        ground[k * NX + i] = at(x, z)(H);
      }
    }
    const gpu = await ctx.gpu();
    const { createCombustion } = await import('../solvers/combustion.js');
    const P = Object.fromEntries(['buoyancy', 'ignition', 'burnRate', 'heat', 'sootYield', 'sootBurn', 'expansion', 'cooling', 'coolingRef', 'mixing', 'airReturn', 'stoich', 'entrain', 'vorticity', 'turbulence', 'turbulenceScale', 'disturbance', 'maxSpeed'].map(k => [k, s[k]]));
    const sim = createCombustion(gpu.renderer, { nx: NX, ny: NY, nz: NZ, dx: s.dx, origin: s.min, ground, wind: s.wind, iterations: s.iterations, texture: false, ...P });
    s.emitters.forEach((e, k) => sim.setEmitter(k, e));
    const h0 = Math.floor(steps / 2);
    const tops = [], burnSum = ctx.alloc(Float64Array, NY, "the fire's burning summed a layer");
    let heatRel = 0, frames = 0, state;
    await trapGpuErrors(gpu, 'the combustion solver', async () => {
      for (let k = 0; k < steps; k++) {
        sim.step(1 / s.fps, s.substeps);
        // over the second half, every few frames: where the flames reach (the highest layer burning at 5 % of the busiest
        // layer's rate) and the heat released
        if (k >= h0 && (k - h0) % 3 === 0) {
          const p = await sim.profile(), mx = Math.max(...p.burn);
          let top = -Infinity; for (let j = 0; j < NY; j++) { burnSum[j] += p.burn[j]; if (mx > 0 && p.burn[j] > 0.05 * mx) top = p.y[j] + s.dx / 2; }
          tops.push(top); heatRel += p.burn.reduce((a, b) => a + b, 0); frames++;
        } else if (k % 10 === 9) await gpu.device.queue.onSubmittedWorkDone();
      }
      state = await sim.readback();
    });
    const f = new Field({ kind: 'volume', dims, origin: s.min, dx: s.dx });
    const L = what => ctx.alloc(Float32Array, NC, `the fire's ${what} layer`), fuel = L('fuel'), tem = L('temperature'), soot = L('soot'), burn = L('burn'), sp = L('speed');
    const iu = (i, j, k) => i + (NX + 1) * (j + NY * k), iv = (i, j, k) => i + NX * (j + (NY + 1) * k), iw = (i, j, k) => i + NX * (j + NY * k);
    let maxT = 0, fuelLeft = 0, sootT = 0, maxSpeed = 0;
    for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
      const c = i + NX * (j + NY * k);
      fuel[c] = state.s[c * 4]; tem[c] = state.s[c * 4 + 1]; soot[c] = state.s[c * 4 + 2]; burn[c] = state.flame[c];
      sp[c] = Math.hypot((state.u[iu(i, j, k)] + state.u[iu(i + 1, j, k)]) / 2, (state.v[iv(i, j, k)] + state.v[iv(i, j + 1, k)]) / 2, (state.w[iw(i, j, k)] + state.w[iw(i, j, k + 1)]) / 2);
      if (!Number.isFinite(tem[c]) || !Number.isFinite(sp[c])) ctx.fail('sim_diverged', `The fire became ${tem[c]} K / ${sp[c]} m/s at cell (${i}, ${j}, ${k}).`, { hint: 'Use more substeps, a lower speed limit or smaller emitters.' });
      maxT = Math.max(maxT, tem[c]); maxSpeed = Math.max(maxSpeed, sp[c]); fuelLeft += fuel[c] * s.dx ** 3; sootT += soot[c] * s.dx ** 3;
    }
    for (const [name, d] of [['fuel', fuel], ['temperature', tem], ['soot', soot], ['burn', burn], ['speed', sp]]) f.setLayer(name, d);
    const g = new Geometry();
    g.fields.set('fire', f);
    // flame height: the height the flames reach half the time (50 % intermittency), above the lowest burning layer
    const fin = tops.filter(Number.isFinite).sort((a, b) => a - b);
    let base = Infinity; const mxB = Math.max(...burnSum); for (let j = 0; j < NY; j++) if (burnSum[j] > 0.05 * mxB) { base = s.min[1] + j * s.dx; break; }
    const median = fin.length ? fin[Math.floor(fin.length / 2)] : null;
    // heat release: rho cp (1.2 kg/m^3 x 1.005 kJ/kg K) x heat x fuel burned per second
    const Q = frames ? 1.2 * 1.005 * s.heat * heatRel / frames : 0;
    g.detail.combustion = { dims, cells: NC, seconds: steps / s.fps, heatRelease: +Q.toFixed(2), flameHeight: median !== null && Number.isFinite(base) ? +(median - base).toFixed(4) : 0, flameBase: Number.isFinite(base) ? base : null, maxTemperature: maxT, maxSpeed, fuelLeft, soot: sootT, samples: frames };
    return g;
  },
};

export default [combustion];
