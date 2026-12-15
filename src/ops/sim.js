// Simulation ops: fill (particles inside a shape) and mpm (the material point solver on the GPU).
import { Geometry } from '../geo/geometry.js';
import { rng } from '../rand.js';
import { settle, trapGpuErrors } from '../host/gpu.js';
import { plannedFits, plannedWork } from '../geo/limits.js';
import * as SH from './shapes.js';

export const MATERIALS = { water: 1, sand: 2, snow: 3, mud: 4, rubble: 5, lava: 6 };
// bulk modulus K and shear modulus G per material (kinematic units, m^2/s^2), mirrored from the solver's table, for the
// stability check: the fastest wave travels at sqrt(K + 4G/3).
const STIFF = { 1: [900, 0], 2: [900, 500], 3: [500, 300], 4: [900, 200], 5: [900, 600], 6: [900, 60] };

// The work fill's walk does (geo/limits.js WORK_LIMITS.fill), in lattice steps: every site of the lattice and every row
// and layer it steps through (a shape with an empty axis has no sites but is still walked along the others), once for a
// box, twice for a sphere or a cylinder (counting the particles inside, then placing them). { units, product }
export function fillWork(count, shape) {
  const [nx, ny, nz] = count, walks = shape === 'box' ? 1 : 2;
  return { units: walks * nz * (1 + ny * (1 + nx)), product: `lattice steps (${walks} walk${walks > 1 ? 's' : ''} x ${nz} layers x (1 + ${ny} rows x (1 + ${nx} sites)))` };
}

const fill = {
  name: 'fill', version: 1, category: 'simulate',
  summary: 'Particles filling a box, sphere or cylinder on a jittered lattice, with a material and a starting velocity (input for mpm).',
  inputs: { min: 0, max: 0 },
  settings: {
    shape: { type: 'enum', values: ['box', 'sphere', 'cylinder'], default: 'box' },
    center: { type: 'vec3', default: [0, 0.5, 0], doc: 'Centre of the shape. A cylinder stands on its centre: it runs from center.y to center.y + height.' },
    size: { type: 'vec3', default: [1, 1, 1], min: 0, doc: 'Box size.' },
    radius: { type: 'number', default: 0.5, min: 0, doc: 'Sphere and cylinder radius.' },
    height: { type: 'number', default: 1, min: 0, doc: 'Cylinder height.' },
    spacing: { type: 'number', default: 0.05, min: 1e-4, doc: 'Distance between particles. For mpm use half the cell size (dx / 2): eight particles per cell.' },
    jitter: { type: 'number', default: 0.3, min: 0, max: 1, doc: 'Random offset as a fraction of the spacing, so the lattice does not show.' },
    material: { type: 'enum', values: Object.keys(MATERIALS), default: 'sand' },
    velocity: { type: 'vec3', default: [0, 0, 0] },
    seed: { type: 'int', default: 0 },
  },
  writes: ['P', 'v', 'material'],
  example: "g.fill('column', { shape: 'cylinder', center: [0, 0, 0], radius: 1, height: 1.5, spacing: 0.05, material: 'sand' })",
  cook(ctx, _, s) {
    const h = s.spacing;
    let lo, hi;
    if (s.shape === 'box') { lo = s.center.map((c, i) => c - s.size[i] / 2); hi = s.center.map((c, i) => c + s.size[i] / 2); }
    else if (s.shape === 'sphere') { lo = s.center.map(c => c - s.radius); hi = s.center.map(c => c + s.radius); }
    else { lo = [s.center[0] - s.radius, s.center[1], s.center[2] - s.radius]; hi = [s.center[0] + s.radius, s.center[1] + s.height, s.center[2] + s.radius]; }
    const count = lo.map((l, i) => Math.max(0, Math.floor((hi[i] - l) / h + 1e-9)));
    if (count[0] * count[1] * count[2] > 20e6) ctx.fail('too_many_particles', `fill would make about ${(count[0] * count[1] * count[2] / 1e6).toFixed(1)} million particles.`, { hint: 'Increase spacing or shrink the shape.' });
    // (the walk, before it starts: a shape with an empty axis makes no particles but is still walked along the others)
    const work = fillWork(count, s.shape);
    plannedWork(ctx.limits, 'fill', work.units, { where: 'fill', product: work.product, ask: 'A larger spacing, or a smaller shape' });
    // (the lattice walked twice, with the same draws: counting the particles inside the shape, held to the node's limits
    // with their v and material, then placing them)
    const walk = at => {
      const r = rng(s.seed);
      let n = 0;
      for (let k = 0; k < count[2]; k++) for (let j = 0; j < count[1]; j++) for (let i = 0; i < count[0]; i++) {
        const x = lo[0] + (i + 0.5) * h + (r() - 0.5) * s.jitter * h, y = lo[1] + (j + 0.5) * h + (r() - 0.5) * s.jitter * h, z = lo[2] + (k + 0.5) * h + (r() - 0.5) * s.jitter * h;
        if (s.shape === 'sphere' && (x - s.center[0]) ** 2 + (y - s.center[1]) ** 2 + (z - s.center[2]) ** 2 > s.radius ** 2) continue;
        if (s.shape === 'cylinder' && (x - s.center[0]) ** 2 + (z - s.center[2]) ** 2 > s.radius ** 2) continue;
        if (at) { at[n * 3] = x; at[n * 3 + 1] = y; at[n * 3 + 2] = z; }
        n++;
      }
      return n;
    };
    const inside = s.shape === 'box' ? count[0] * count[1] * count[2] : walk(null);
    plannedFits(ctx.limits, { points: inside, values: 7 * inside }, `fill (${inside} particles)`);
    const pts = new Float32Array(inside * 3); walk(pts);
    const g = Geometry.fromPositions(pts), n = g.pointCount;
    const v = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) v.set(s.velocity, i * 3);
    g.points.set('v', 'f32', 3, v);
    g.points.set('material', 'i32', 1, new Int32Array(n).fill(MATERIALS[s.material]));
    return g;
  },
};

// What the material point solver allocates, buffer by buffer, in values (src/solvers/mpm.js createMPM): per particle its
// position and velocity (vec4s), its C matrix and stress (four vec4s) and its hold (a vec2); per grid node its momentum and
// mass (four ints), its floor friction (an int) and its velocity (a vec4). Each twice: on the GPU, and the array three.js
// keeps of it (instancedArray). The mpm op's, and the machine op's sand regions'.
export const mpmBuffers = (n, NG) => [[4 * n, 'positions'], [4 * n, 'velocities'], [16 * n, 'C matrices and stresses'], [2 * n, 'holds'], [4 * NG, "grid's momentum"], [NG, "grid's friction"], [4 * NG, "grid's velocity"]]
  .flatMap(([v, what]) => [[v, `${what} on the GPU`], [v, `${what} (the array three.js keeps of it)`]]);
// The work the material point solver does (src/solvers/mpm.js), in cell and particle substeps: every substep of every frame,
// each grid node once (cleared, updated: a small grid counted as MPM_FLOOR nodes, what a substep's dispatches cost however
// small it is) and each particle MPM_PARTICLE times (its 27 nodes scattered to twice and gathered from, and moved); and
// each time the particles are read back and gone through (reads), each MPM_READ times. The mpm op's (WORK_LIMITS.mpm) and
// the machine op's sand regions' (machineSand). { units, product }
export const MPM_FLOOR = 1 << 16, MPM_PARTICLE = 4, MPM_READ = 24;
export function mpmWork({ cells, particles, frames, substeps, reads = 0 }) {
  return { units: frames * substeps * (Math.max(cells, MPM_FLOOR) + MPM_PARTICLE * particles) + reads * particles * MPM_READ,
    product: `cell and particle substeps (${frames} frames x ${substeps} substeps x (${cells} cells${cells < MPM_FLOOR ? `, counted as ${MPM_FLOOR},` : ''} + ${particles} particles x ${MPM_PARTICLE})${reads ? ` + ${reads} reads x ${particles} particles x ${MPM_READ}` : ''})` };
}

const mpm = {
  name: 'mpm', version: 4, category: 'simulate',
  summary: 'Simulate particles of water, sand, snow, mud, rubble or lava with the material point method on the GPU, inside a box with a floor. Records frames.',
  inputs: { min: 1, max: 1, doc: 'Points with P, material (i32: water 1, sand 2, snow 3, mud 4, rubble 5, lava 6) and optionally v, release (s: held in place as solid until then) and drag (1/s, toward the wind).' },
  settings: {
    min: { type: 'vec3', required: true, doc: 'Lower corner of the container. The floor is at min.y.' },
    max: { type: 'vec3', required: true, doc: 'Upper corner of the container.' },
    dx: { type: 'number', default: 0.1, min: 1e-3, doc: 'Grid cell size in metres. Particles should be about dx / 2 apart.' },
    seconds: { type: 'number', max: 3600, default: 2, min: 0 },
    fps: { type: 'int', default: 60, min: 1, max: 1000, doc: 'Steps per second (each split into substeps).' },
    substeps: { type: 'int', default: 8, min: 1, max: 256 },
    bakeFps: { type: 'int', max: 1000, default: 30, min: 0, doc: 'Frames recorded per second (0 = only the final state). Must divide fps.' },
    gravity: { type: 'number', default: 9.81 },
    floorFriction: { type: 'number', default: -1, doc: "The floor's Coulomb friction for every material (1: grains stop where they land). -1: each material's own (water 0, sand 0.6...)." },
    wind: { type: 'object', check: SH.shaped(SH.obj({ velocity: SH.vec(3), drag: SH.num(0, 1e6), turbulence: SH.num(0, 1e4), scale: SH.num(0, 1e6), groundFade: SH.either(SH.num(), SH.vec(2)), start: SH.num(), end: SH.num(), ramp: SH.num(0, 1e9) })), default: {}, doc: "Wind on released particles: { velocity: [x, y, z] (m/s), drag (1/s, how fast they take it; a particle's drag attribute overrides), turbulence (m/s), scale (m, eddy size), groundFade (m above the floor: none below, full above; or [from, to]), start, end, ramp (s: when it blows, fading in and out) }. Empty: no wind." },
  },
  reads: ['P', 'material', 'v?', 'release?', 'drag?'], writes: ['P', 'v', 'frames: P'],
  example: "g.mpm('collapse', column, { min: [-4, 0, -4], max: [4, 3, 4], dx: 0.1, seconds: 4, substeps: 20 })",
  pitfalls: [
    'The step must be small enough for the stiffest material: fps * substeps >= 2.5 * sqrt(K + 4G/3) / dx (about 100 / dx for sand). The op refuses unstable settings and says how many substeps are needed.',
    'The walls sit half a cell outside min..max on the sides; particles rest a quarter cell inside them and a quarter cell above the floor (min.y). Memory grows with (size / dx)^3.',
  ],
  cook: async (ctx, [src], s) => {
    const n = src.pointCount;
    if (!n) ctx.fail('no_particles', 'mpm needs particles; the input has no points.', { hint: "Make them with g.fill(...)." });
    const P = src.P, mat = src.points.data('material', { type: 'i32', size: 1 });
    const v = src.points.has('v') ? src.points.data('v', { type: 'f32', size: 3 }) : null;
    // (the materials used, in the order they first appear; the first that is none of them fails before the set grows past six)
    const used = new Set();
    for (const m of mat) if (!used.has(m)) { if (!STIFF[m]) ctx.fail('bad_material', `Particle material ${m} is not one of ${Object.entries(MATERIALS).map(([k, x]) => `${k} ${x}`).join(', ')}.`); used.add(m); }
    // stability: the fastest wave must cross less than 0.4 of a cell per substep
    const c = Math.max(...[...used].map(m => Math.sqrt(STIFF[m][0] + 4 * STIFF[m][1] / 3)));
    const dtSub = 1 / (s.fps * s.substeps), courant = c * dtSub / s.dx;
    if (courant > 0.4) {
      const need = Math.ceil(c / (0.4 * s.dx * s.fps));
      ctx.fail('unstable_settings', `The time step is too long for dx = ${s.dx}: a wave moving at ${c.toFixed(0)} m/s crosses ${courant.toFixed(2)} of a cell per substep (limit 0.4).`, { hint: `Use substeps >= ${need} at fps ${s.fps} (or a larger dx).`, details: { courant: +courant.toFixed(3), waveSpeed: +c.toFixed(1), substepsNeeded: need } });
    }
    if (s.bakeFps && s.fps % s.bakeFps) ctx.fail('setting_range', `bakeFps (${s.bakeFps}) must divide fps (${s.fps}).`);
    // Grid nodes sit at origin + k * dx. The solver stops outward flow at its two outermost node layers and clamps particles
    // 1.5 cells inside the grid edge, so with two cells of padding below and three above, particles stay within half a cell
    // of min..max on every side.
    const dx = s.dx, origin = s.min.map(m => m - 2 * dx);
    const dims = s.max.map((m, i) => Math.ceil((m - s.min[i]) / dx - 1e-9) + 5);
    if (dims.some(d => d < 6)) ctx.fail('setting_range', 'The container is smaller than a few cells; make max - min larger or dx smaller.');
    const cells = dims[0] * dims[1] * dims[2];
    if (cells > 24e6) ctx.fail('too_big', `The grid would have ${(cells / 1e6).toFixed(1)} million cells.`, { hint: 'Increase dx or shrink the container.' });
    const m = s.dx / 2;   // the walls hold particles within half a cell of min..max
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) if (P[i * 3 + k] < s.min[k] - m || P[i * 3 + k] > s.max[k] + m) ctx.fail('outside_container', `Particle ${i} at (${[0, 1, 2].map(q => P[i * 3 + q].toFixed(3)).join(', ')}) is outside the container (min..max plus half a cell).`, { hint: 'Make min/max enclose the particles.' });
    // what the node comes out with (the particles' P, v and material, and the frames it records, every particle's position in
    // each) and what it holds while it cooks (the solver's buffers; the particles' list and holds sent to it; the frames as
    // they are read, and once more joined into one; the last state read back and its attributes), before any is made or the
    // GPU is asked for
    const steps = Math.round(s.seconds * s.fps), every = s.bakeFps ? s.fps / s.bakeFps : 0, nf = every ? Math.floor(steps / every) + 1 : 0;
    plannedFits(ctx.limits, { points: n, values: 7 * n + nf * n * 3 + nf }, `mpm (${n} particles${nf ? `, ${nf} frames of them` : ''})`);
    // (and the work its steps will do, every substep's grid and particles, and the frames and the end read back: before
    // anything is made or the GPU is asked for)
    const work = mpmWork({ cells, particles: n, frames: steps, substeps: s.substeps, reads: nf + 2 });
    plannedWork(ctx.limits, 'mpm', work.units, { where: 'mpm', product: work.product, ask: 'Fewer seconds or steps a second (fps), fewer substeps, a larger dx or a smaller box, or fewer particles' });
    for (const [v, what] of mpmBuffers(n, cells)) ctx.reserve(v, `the material solver's ${what} (${n} particles, a grid of ${dims.join(' x ')})`);
    if (nf) { ctx.reserve(nf * n * 3, `the frames (${nf} of ${n} particles)`); ctx.reserve(nf * n * 3, 'the frames joined'); ctx.reserve(4 * n, 'a frame read back'); }
    for (const what of ['positions read back', 'velocities read back']) ctx.reserve(4 * n, `the particles' ${what}`);

    const gpu = await ctx.gpu();
    const { createMPM } = await import('../solvers/mpm.js');
    const sim = createMPM(gpu.renderer, { particles: n, grid: dims, dx, origin, floorY: s.min[1], floorFriction: s.floorFriction });
    sim.U.gravity.value = s.gravity;
    const list = ctx.alloc(Float32Array, n * 8, "the particles' list");
    for (let i = 0; i < n; i++) {
      list[i * 8] = P[i * 3]; list[i * 8 + 1] = P[i * 3 + 1]; list[i * 8 + 2] = P[i * 3 + 2]; list[i * 8 + 3] = mat[i];
      if (v) { list[i * 8 + 4] = v[i * 3]; list[i * 8 + 5] = v[i * 3 + 1]; list[i * 8 + 6] = v[i * 3 + 2]; }
    }
    sim.setParticles(list);
    const rel = src.points.has('release') ? src.points.data('release', { type: 'f32', size: 1 }) : null, drg = src.points.has('drag') ? src.points.data('drag', { type: 'f32', size: 1 }) : null;
    if (rel || drg) { const h = ctx.alloc(Float32Array, n * 2, "the particles' holds"); for (let i = 0; i < n; i++) { h[i * 2] = rel ? rel[i] : 0; h[i * 2 + 1] = drg ? drg[i] : 0; } sim.setHolds(h); }
    if (Object.keys(s.wind).length) {
      const bad = Object.keys(s.wind).filter(k => !['velocity', 'drag', 'turbulence', 'scale', 'groundFade', 'start', 'end', 'ramp'].includes(k));
      if (bad.length) ctx.fail('setting_type', `wind has unknown keys: ${bad.join(', ')}.`, { hint: 'Keys: velocity, drag, turbulence, scale, groundFade, start, end, ramp.' });
      sim.setWind(s.wind);
    }
    const read = async () => new Float32Array(await gpu.renderer.getArrayBufferAsync(sim.pPos.value));
    const frames = [], times = [];
    const grab = async t => { const a = await read(), f = new Float32Array(n * 3); for (let i = 0; i < n; i++) { f[i * 3] = a[i * 4]; f[i * 3 + 1] = a[i * 4 + 1]; f[i * 3 + 2] = a[i * 4 + 2]; } frames.push(f); times.push(t); };
    const t0 = performance.now();
    if (every) { frames.push(Float32Array.from(P)); times.push(0); }   // frame 0 is the input (the GPU buffers do not exist until the first step)
    await trapGpuErrors(gpu, 'the material solver', async () => {
      for (let k = 1; k <= steps; k++) {
        sim.step(1 / s.fps, s.substeps);
        if (every && k % every === 0) await grab(k / s.fps);
        else if (k % 16 === 0) await settle(gpu);
      }
    });
    ctx.log(`${steps} steps x ${s.substeps} substeps, ${n} particles, grid ${dims.join('x')}: ${(performance.now() - t0).toFixed(0)} ms`);
    const pos = await read(), vel = new Float32Array(await gpu.renderer.getArrayBufferAsync(sim.pVel.value));
    const out = new Geometry();
    out.points.count = n;
    const Pf = ctx.alloc(Float32Array, n * 3, "the particles' positions"), Vf = ctx.alloc(Float32Array, n * 3, "the particles' velocities"), alive = ctx.alloc(Int32Array, n, "the particles' alive flags");
    for (let i = 0; i < n; i++) { for (let q = 0; q < 3; q++) { Pf[i * 3 + q] = pos[i * 4 + q]; Vf[i * 3 + q] = vel[i * 4 + q]; } alive[i] = pos[i * 4 + 3] > 0.5 ? 1 : 0; }
    out.points.set('P', 'f32', 3, Pf);
    out.points.set('v', 'f32', 3, Vf);
    const mt = ctx.alloc(Int32Array, n, "the particles' materials"); mt.set(mat);
    out.points.set('material', 'i32', 1, mt);
    out.detail = { ...structuredClone(src.detail), mpm: { seconds: s.seconds, dx, grid: dims, substeps: s.substeps, fps: s.fps, courant: +courant.toFixed(3), alive: alive.reduce((a, b) => a + b, 0) } };
    if (frames.length) {
      const data = new Float32Array(frames.length * n * 3);
      frames.forEach((f, k) => data.set(f, k * n * 3));
      out.frames = { fps: s.bakeFps, times: Float32Array.from(times), attribs: new Map([['P', { size: 3, data }]]) };
    }
    return out;
  },
};

export default [fill, mpm];
