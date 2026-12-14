// particles: spray, splashes, drips, sparks and debris on the GPU (src/solvers/particles.js): emitters that add particles at
// a rate or in bursts, gravity, drag toward the wind, and a ground (a height field input) where they die, bounce or slide.
import { Geometry } from '../geo/geometry.js';
import { fail } from '../errors.js';
import { trapGpuErrors } from '../host/gpu.js';
import { nodeMemory, plannedFits, plannedWork } from '../geo/limits.js';
import * as SH from './shapes.js';

const vec = (v, n) => Array.isArray(v) && v.length === n && v.every(Number.isFinite);
// the most particles a pool holds or a burst adds at once, and the fastest an emitter adds them (per second); the most
// emitters (each is visited every frame), and the most particles they may add over a run in all (op.check: each frame an
// emitter adds at most a poolful, the rest would only overwrite it)
const PARTICLES_MAX = 1 << 24, PARTICLES_MAX_RATE = 1e8, PARTICLES_MAX_EMITTERS = 256, PARTICLES_MAX_EMITTED = 2 ** 32;
const checkEmitters = (v, key, op, node) => {
  if (v.length > PARTICLES_MAX_EMITTERS) fail('setting_type', `${op.name} setting 'emitters' (node '${node}'): at most ${PARTICLES_MAX_EMITTERS} emitters, got ${v.length}.`, { node, op: op.name });
  return v.map((e, k) => checkEmitter(e, k, op, node));
};
const checkEmitter = (e, k, op, node) => {
  const bad = m => fail('setting_type', `${op.name} emitter ${k} (node '${node}'): ${m}`, { node, op: op.name });
  if (!e || typeof e !== 'object') bad('each emitter is an object.');
  for (const name of Object.keys(e)) if (!['at', 'spread', 'velocity', 'velocitySpread', 'life', 'rate', 'burst', 'time', 'kind', 'onGround', 'until', 'size'].includes(name)) bad(`unknown key '${name}'.`);
  if (e.size !== undefined && !(vec(e.size, 2) && e.size[0] > 0 && e.size[1] >= e.size[0])) bad('size must be [min, max] radius (m), min > 0.');
  if (!vec(e.at, 3)) bad('at must be [x, y, z].');
  for (const name of ['spread', 'velocity', 'velocitySpread']) if (e[name] !== undefined && !vec(e[name], 3)) bad(`${name} must be [x, y, z].`);
  if (e.life !== undefined && !(vec(e.life, 2) && e.life[0] > 0 && e.life[1] >= e.life[0])) bad('life must be [min, max] seconds, min > 0.');
  if ((e.rate === undefined) === (e.burst === undefined)) bad('give a rate (per second) or a burst (a count), one of them.');
  // (every particle a burst or a rate adds is worked through one by one as it is emitted: counts within a pool's reach)
  if (e.burst !== undefined && !(Number.isInteger(e.burst) && e.burst >= 0 && e.burst <= PARTICLES_MAX)) bad(`burst must be a whole number from 0 to ${PARTICLES_MAX}.`);
  if (e.rate !== undefined && !(typeof e.rate === 'number' && e.rate >= 0 && e.rate <= PARTICLES_MAX_RATE)) bad(`rate must be a number from 0 to ${PARTICLES_MAX_RATE} a second.`);
  return { at: e.at, spread: e.spread ?? [0, 0, 0], velocity: e.velocity ?? [0, 0, 0], velocitySpread: e.velocitySpread ?? [0, 0, 0], life: e.life ?? [2, 2], rate: e.rate ?? 0, burst: e.burst ?? 0, time: e.time ?? 0, until: e.until ?? Infinity, kind: e.kind ?? 0, onGround: !!e.onGround, size: e.size ?? [0.001, 0.001] };
};
// What the particle solver allocates for a pool of n, buffer by buffer, in values (src/solvers/particles.js createParticles
// as the op makes it, readback), and what the op holds after it: per particle its place and velocity (vec4s), its kind and
// size, with an sdf its hardest strike, and its gas for merging (on the GPU only when merging): each on the GPU and in the
// array three.js keeps of it; a ground's heights (copied, ground cells of them), and a solid's distances on the GPU (sdf
// cells: three.js keeps the input's own array). Read back: the pool's four (five) buffers and the copies sliced from them.
// Then the living particles (at most the pool) in eleven (twelve) plain arrays, two values an element, and in the result's
// typed arrays. (The stats, the pops and the merging's hash are fixed in size.)
function particlesBuffers(n, { ground = 0, sdf = 0, merge = false } = {}) {
  const both = (v, what) => [[v, `${what} on the GPU`], [v, `${what} (the array three.js keeps of it)`]];
  const pool = [[4 * n, 'places'], [4 * n, 'velocities'], [n, 'kinds'], [n, 'sizes'], ...(sdf ? [[n, 'strikes']] : [])];
  const living = [[3 * n, 'places'], [3 * n, 'velocities'], ...['ages', 'lives', 'kinds', 'sizes', 'radii', ...(sdf ? ['strikes'] : [])].map(k => [n, k])];
  return [
    ...pool.flatMap(([v, k]) => both(v, `particles' ${k}`)), ...(merge ? both(n, "bubbles' gas") : [[n, "bubbles' gas (the array three.js keeps of it)"]]),
    ...(ground ? both(ground, "ground's heights") : []), ...(sdf ? [[sdf, "solid's distances on the GPU"]] : []),
    ...pool.flatMap(([v, k]) => [[v, `particles' ${k} read back`], [v, `the copy of the particles' ${k} read back`]]),
    ...living.flatMap(([v, k]) => [[2 * v, `living particles' ${k} (a plain array)`], [v, `living particles' ${k}`]]),
  ];
}

// the particles the emitters add over a run, at most (each frame at most a poolful an emitter)
const plannedEmissions = s => {
  const frames = Math.round(s.seconds * s.fps);
  return s.emitters.reduce((t, e) => {
    const burst = e.burst > 0 && e.time <= s.seconds ? Math.min(e.burst, s.count) : 0;
    const active = e.rate > 0 ? Math.min(frames, Math.ceil(Math.max(0, Math.min(e.until, s.seconds) - e.time) * s.fps) + 1) : 0;
    return t + burst + active * Math.min(s.count, Math.ceil(e.rate / s.fps));
  }, 0);
};
// The emit dispatches the emitters make over a run, at most: a burst's particles (a poolful at most) in batches of
// PARTICLES_BATCH (the solver's; the pool's size if smaller), and a rate's each frame it adds any (at most rate / fps of
// the frames it is on), as many batches as it adds then
const PARTICLES_BATCH = 4096;
export const plannedDispatches = s => {
  const frames = Math.round(s.seconds * s.fps), batch = Math.min(PARTICLES_BATCH, s.count);
  return s.emitters.reduce((t, e) => {
    const burst = e.burst > 0 && e.time <= s.seconds ? Math.ceil(Math.min(e.burst, s.count) / batch) : 0;
    const active = e.rate > 0 ? Math.min(frames, Math.ceil(Math.max(0, Math.min(e.until, s.seconds) - e.time) * s.fps) + 1) : 0;
    const calls = e.rate > 0 ? Math.min(active, Math.ceil(e.rate * active / s.fps)) : 0;
    return t + burst + (calls > 0 ? calls * Math.ceil(Math.min(s.count, Math.ceil(e.rate / s.fps)) / batch) : calls);
  }, 0);
};
// The work a particle run does (geo/limits.js WORK_LIMITS.particles), in particle passes: every particle of the pool, every
// pass of every substep of every frame (one; four more for merging bubbles: their hash cleared, claimed, given, taken up),
// each emitter looked at every frame (PARTICLES_VISIT passes' worth), each emit dispatch (as a pass over the floor), and
// PARTICLES_AFTER passes' worth a particle for the read-back and the living particles gathered after it; a small pool
// counts as PARTICLES_FLOOR particles (each substep's dispatch takes its time however few there are). { units, product }
const PARTICLES_FLOOR = 1 << 17, PARTICLES_VISIT = 64, PARTICLES_AFTER = 256;
export function particlesWork(s) {
  const frames = Math.round(s.seconds * s.fps), passes = s.mode === 'bubble' && s.merge ? 5 : 1, pool = Math.max(s.count, PARTICLES_FLOOR);
  const emitters = s.emitters.length, dispatches = plannedDispatches(s);
  return {
    units: frames * (s.substeps * passes * pool + emitters * PARTICLES_VISIT) + dispatches * PARTICLES_FLOOR + s.count * PARTICLES_AFTER,
    product: `particle passes (${frames} frames x (${s.substeps} substeps x ${passes} passes x ${s.count} particles${s.count < PARTICLES_FLOOR ? `, counted as ${PARTICLES_FLOOR},` : ''} + ${emitters} emitters x ${PARTICLES_VISIT}), ${dispatches} emit dispatches x ${PARTICLES_FLOOR}, and ${s.count} particles x ${PARTICLES_AFTER} after the run)`,
  };
}

const particles = {
  name: 'particles', version: 3, category: 'simulate',
  summary: 'Spray, splashes, drips, sparks and debris on the GPU: emitters add particles at a rate or in bursts; gravity and drag toward the wind move them; a height field input is the ground, where they die, bounce or slide; a signed-distance volume input (the sdf op) is solid rock they never enter past a skin, where they burst into spray, cling and run down, or slide. Outputs the living particles (v, age, life, kind, struck).',
  inputs: { min: 0, max: 2, doc: 'Optional: a height field (its height layer) is the ground; a volume with an sdf layer (the sdf op) is solid.' },
  settings: {
    count: { type: 'int', default: 65536, min: 1, max: PARTICLES_MAX, doc: `The pool: the most particles alive at once, at most ${PARTICLES_MAX} (the oldest slots are reused).` },
    seconds: { type: 'number', max: 3600, default: 2, min: 0 },
    fps: { type: 'int', default: 60, min: 1, max: 10000 },
    substeps: { type: 'int', default: 2, min: 1, max: 100 },
    gravity: { type: 'number', default: 9.81 },
    drag: { type: 'number', default: 0, min: 0, doc: 'Pull toward the wind (per second): terminal speed in still air is gravity / drag.' },
    wind: { type: 'vec3', default: [0, 0, 0] },
    onGround: { type: 'enum', values: ['die', 'bounce', 'slide'], default: 'die' },
    bounce: { type: 'number', default: 0.3, min: 0, max: 1, doc: 'Share of the downward speed kept when bouncing.' },
    friction: { type: 'number', default: 0.6, min: 0, max: 1, doc: 'Share of the sliding speed kept at each touch of the ground.' },
    mode: { type: 'enum', values: ['ballistic', 'bubble', 'tracer'], default: 'ballistic', doc: "'bubble': gas rising through water by its size, swelling as it rises, wobbling, merging, popping at level; 'tracer': specks carried by the flow, sinking (marine snow)." },
    flow: { type: 'vec3', default: [0, 0, 0], doc: "The water's flow (m/s) that carries bubbles and tracers." },
    level: { type: 'number', default: 0, doc: "Bubbles: the water's surface (y) where they pop." },
    sink: { type: 'number', default: 0, min: 0, doc: 'Tracers: how fast they settle (m/s).' },
    jitter: { type: 'number', default: 0, min: 0, doc: 'Tracers: random drift (m/s).' },
    merge: { type: 'bool', default: false, doc: 'Bubbles: two that touch become one (their gas added).' },
    skin: { type: 'number', default: 0.008, min: 0, doc: 'With an sdf input: how far off the solid particles are kept (m).' },
    burst: { type: 'object', check: SH.shaped(SH.obj({ speed: SH.num(0, 1e6), chance: SH.num(0, 1), kind: SH.int(0, 255), keep: SH.num(0, 10), throw: SH.vec(2, 0, 10), scatter: SH.num(0, 10) })), default: {}, doc: "With an sdf input: strikes faster than speed (m/s into the surface) burst into spray at chance: { speed: 0.9, chance: 0.4, kind: 1, keep: 0.55 (sliding speed kept), throw: [0.06, 0.34] (share of the strike thrown back out), scatter: 0.3 }. {} never." },
    cling: { type: 'object', check: SH.shaped(SH.obj({ speed: SH.num(0, 1e6), kind: SH.int(0, 255), loss: SH.num(0, 1e3), adhesion: SH.num(-1e6, 1e6), drag: SH.num(0, 1e6) })), default: {}, doc: "With an sdf input: strikes faster than speed that do not burst cling and run on along the surface: { speed: 0.4, kind: 2, loss: 0.22 (speed lost per m/s of strike), adhesion: 0 (m/s^2 toward the surface), drag: 0 (per second) }. {}: they only slide." },
    emitters: { type: 'array', required: true, check: checkEmitters, doc: `[{ at: [x, y, z], spread: [x, y, z] (half sizes), velocity, velocitySpread, life: [min, max], rate (per s, at most ${PARTICLES_MAX_RATE}) or burst (a count, at time), until (s), kind, onGround (start on the ground) }]: at most ${PARTICLES_MAX_EMITTERS} emitters, adding at most ${PARTICLES_MAX_EMITTED} particles over the run in all (each frame at most a poolful each).` },
  },
  check(s, node) {
    const n = plannedEmissions(s);
    if (!(n <= PARTICLES_MAX_EMITTED)) fail('setting_range', `particles (node '${node}'): the emitters would add about ${n} particles over the run, more than ${PARTICLES_MAX_EMITTED}.`, { node, op: 'particles', hint: 'Lower rates, fewer seconds, or a smaller pool (count): each frame an emitter adds at most a poolful.' });
  },
  reads: ['height fields (ground)', 'volume fields: sdf (solid)'], writes: ['points: P, v, age, life, kind, struck (with an sdf)', 'detail.particles'],
  example: "g.particles('spray', { seconds: 1, emitters: [{ at: [0, 1, 0], velocity: [0, 4, 0], velocitySpread: [1, 1, 1], burst: 500 }] })",
  pitfalls: ['Emitters with a rate add their particles once per frame (rate / fps each frame, the remainder carried).', 'Dead particles are not in the output; detail.particles.emitted counts all of them.',
    'Solids: the sdf volume must reach a few cells beyond every surface the particles meet; outside its box the distance is only to the box. Particles faster than a skin per substep can tunnel through thin walls: add substeps.'],
  cook: async (ctx, inputs, s) => {
    const fieldsOf = g => g ? [...g.fields.values()] : [];
    const hf = inputs.flatMap(fieldsOf).find(f => f.kind === 'height' && f.layers.has('height')) ?? null;
    const vol = inputs.flatMap(fieldsOf).find(f => f.kind === 'volume' && f.layers.has('sdf')) ?? null;
    if (inputs.length && !hf && !vol) fail('missing_layer', 'The inputs have no height field with a height layer (ground) and no volume with an sdf layer (solid).');
    // (the work, before anything is made or the GPU is asked for: particlesWork)
    const work = particlesWork(s);
    plannedWork(ctx.limits, 'particles', work.units, { where: 'particles', product: work.product, ask: 'Fewer seconds or frames per second, fewer substeps, a smaller pool (count), or fewer emitters or lower rates' });
    // (the pool, read back whole at the end, and the output's points and attributes: held to the node's limits first)
    plannedFits(ctx.limits, { points: s.count, values: s.count * 12 }, `particles (a pool of ${s.count})`);
    // (and what the pool holds while it cooks, on the GPU, in the arrays three.js keeps and read back, and the living
    // particles' arrays after it: particlesBuffers, counted with the rest of the node's memory before the GPU is asked for)
    const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'particles');
    for (const [v, what] of particlesBuffers(s.count, { ground: hf ? hf.layer('height').length : 0, sdf: vol ? vol.layer('sdf').length : 0, merge: s.merge && s.mode === 'bubble' })) mem.reserve(v, `the particle solver's ${what} (a pool of ${s.count})`);
    const gpu = await ctx.gpu();
    const { createParticles } = await import('../solvers/particles.js');
    const T = await import('three/tsl');
    const solid = vol ? (await import('../solvers/sdf.js')).fromField(vol) : null;
    const withKeys = (v, keys) => Object.keys(v).length ? Object.fromEntries(Object.entries(v).filter(([k]) => keys.includes(k))) : null;
    const sim = createParticles(gpu.renderer, { count: s.count, gravity: s.gravity, drag: s.drag, wind: s.wind, onGround: s.onGround, bounce: s.bounce, friction: s.friction,
      ...(solid ? { sdf: solid.tsl, skin: s.skin, burst: withKeys(s.burst, ['speed', 'chance', 'kind', 'keep', 'throw', 'scatter']), cling: withKeys(s.cling, ['speed', 'kind', 'loss', 'adhesion', 'drag']) } : {}),
      mode: s.mode, flowNode: () => T.vec3(...s.flow), level: () => T.float(s.level), sink: s.sink, jitter: s.jitter, merge: s.merge,
      ground: hf ? { height: hf.layer('height'), nx: hf.dims[0], nz: hf.dims[1], dx: hf.dx, origin: hf.origin } : null });
    const steps = Math.round(s.seconds * s.fps), dt = 1 / s.fps, carry = s.emitters.map(() => 0), fired = s.emitters.map(() => false);
    let emitted = 0, state, pops = { count: 0 }, gasEmitted = 0;
    await trapGpuErrors(gpu, 'the particle solver', async () => {
      for (let k = 0; k < steps; k++) {
        const t = k * dt;
        s.emitters.forEach((e, q) => {
          let n = 0;
          if (e.burst > 0 && !fired[q] && t >= e.time) { n = e.burst; fired[q] = true; }
          if (e.rate > 0 && t >= e.time && t < e.until) { carry[q] += e.rate * dt; n = Math.floor(carry[q]); carry[q] -= n; }
          // (past a poolful the oldest of them would only be overwritten by the rest: a poolful is added, all are counted)
          if (n > 0) { sim.emit({ ...e, n: Math.min(n, s.count), seed: q }); emitted += n; gasEmitted += n * (4 / 3 * Math.PI * ((e.size[0] + e.size[1]) / 2) ** 3); }
        });
        for (let sub = 0; sub < s.substeps; sub++) sim.step(dt / s.substeps);
        if (k % 30 === 29) await gpu.device.queue.onSubmittedWorkDone();
      }
      state = await sim.readback(); pops = await sim.readPops(); state.stats = await sim.readStats();
    });
    const P = [], v = [], age = [], life = [], kind = [], size = [], rad = [], hit = [];
    for (let i = 0; i < s.count; i++) {
      if (!(state.vel[i * 4 + 3] > 0)) continue;
      P.push(state.pos[i * 4], state.pos[i * 4 + 1], state.pos[i * 4 + 2]); v.push(state.vel[i * 4], state.vel[i * 4 + 1], state.vel[i * 4 + 2]);
      age.push(state.pos[i * 4 + 3]); life.push(state.vel[i * 4 + 3]); kind.push(state.kind[i]); size.push(state.size[i]); if (state.struck) hit.push(state.struck[i]);
      rad.push(s.mode === 'bubble' ? state.size[i] * Math.cbrt(101325 / (101325 + 1025 * 9.81 * Math.max(0, s.level - state.pos[i * 4 + 1]))) : state.size[i]);
    }
    const g = Geometry.fromPositions(Float32Array.from(P));
    g.points.set('v', 'f32', 3, Float32Array.from(v)); g.points.set('age', 'f32', 1, Float32Array.from(age)); g.points.set('life', 'f32', 1, Float32Array.from(life)); g.points.set('kind', 'f32', 1, Float32Array.from(kind)); g.points.set('size', 'f32', 1, Float32Array.from(size)); g.points.set('radius', 'f32', 1, Float32Array.from(rad));
    if (state.struck) g.points.set('struck', 'f32', 1, Float32Array.from(hit));
    let gasAlive = 0; for (const r of size) gasAlive += 4 / 3 * Math.PI * r ** 3;
    g.detail.particles = { emitted, alive: P.length / 3, seconds: steps / s.fps, overflow: emitted > s.count, popped: pops.count, ...(s.mode === 'bubble' ? { gasAlive, gasEmitted } : {}),
      ...(solid ? { burst: state.stats.burst, struck: state.stats.struck } : {}) };
    return g;
  },
};

export default [particles];
