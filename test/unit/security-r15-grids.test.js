// Security round 15 (grids and pools on the GPU): smoke, shallow, snowcover and drift, wind, strands, particles and boids
// made their solvers' buffers with nothing counting them first, or counted the GPU's copy of a buffer and not the array
// three.js keeps of it (instancedArray, StorageBufferAttribute: one on the GPU, one on the CPU), as combustion, erode,
// streampower and pattern did too. Each now counts, before the solver is made or the GPU is asked for, every buffer twice
// (on the GPU and in the array three.js keeps), what it reads back, and the arrays the op fills from it (geo/limits.js
// nodeMemory: ctx.reserve), so a setting or an input that asks for too much fails at once with "would". Each test here
// failed before its fix (but the cases that show real settings work as before).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { graph, cook } from '../../src/index.js';
import { rejectsWith, tempDir } from './helpers.js';

const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));
const name = () => `g${Math.random().toString(36).slice(2)}`;
const cookIt = (build, limits) => cook(graph(name(), build), { cacheDir: tempDir(), ...(limits ? { limits } : {}) });
// refused before anything is made: over_limit, saying "would" and naming the solver
async function refusedFirst(build, limits, solver) {
  const e = await rejectsWith('over_limit', () => cookIt(build, limits));
  assert.match(e.message, /would/, e.message);
  if (solver) assert.match(e.message, solver, e.message);
  return e;
}
// cooked, or the GPU is not here: what an op that runs on the GPU does with settings it takes
const cookedOrNoGpu = async (build, limits) => { try { await cookIt(build, limits); return 'cooked'; } catch (e) { return `${e.code}: ${e.message}`; } };
const okOrNoGpu = r => r === 'cooked' || r.startsWith('gpu_unavailable');
// in a child with a time limit, a small heap and no GPU, at the default limits: the error's code and message
const cookChild = (build, { timeout = 60000, heap = 512 } = {}) => {
  const r = spawnSync(process.execPath, [`--max-old-space-size=${heap}`, '--input-type=module', '-e', `import { graph, cook } from ${JSON.stringify(INDEX)};
let out = { code: 'cooked' };
try { await cook(graph('big', ${build}), { cacheDir: process.argv[1] }); } catch (e) { out = { code: e.code ?? String(e), message: e.message }; }
console.log(JSON.stringify(out));
process.exit(0);`, tempDir()], { encoding: 'utf8', timeout, env: { ...process.env, DAEDALA_NO_GPU: '1' } });
  if (r.status !== 0) return { code: `stopped (${r.signal ?? r.status})`, message: r.stderr.slice(-300) };
  return JSON.parse(r.stdout.trim().split('\n').pop());
};
const hill = (g, size = 128, dx = 2) => g.heightfield('hill', { size: [size, size], dx, layers: { height: '20 * exp(-(x * x + z * z) / 800)' } });

// ------------------------------------------------------------------ smoke
test("smoke counts its solver's buffers, the arrays three.js keeps of them and what it reads back before the GPU is asked for", async () => {
  // (a box of 10 x 10 x 10 cells: its eight layers fit these limits; the solver's buffers, some 88 values a cell, do not
  // fit four times them)
  await refusedFirst(g => { g.smoke('s', [], { min: [0, 0, 0], max: [1, 1, 1], dx: 0.1, seconds: 0.1 }); }, { values: 8000 }, /smoke solver/);
  // (at the default limits: a box of 251 x 251 x 251 cells, under the 16 million cells smoke takes, would hold some 1.4e9
  // values, 5.6 GB, more than a node may)
  const big = cookChild("g => { g.smoke('s', [], { min: [0, 0, 0], max: [25.1, 25.1, 25.1], dx: 0.1, seconds: 0.1 }); }");
  assert.equal(big.code, 'over_limit', JSON.stringify(big));
  assert.match(big.message, /would hold .*smoke solver/, big.message);
  // a plume and a current as scenes give them: as before
  for (const build of [g => { g.smoke('plume', [], { min: [-1, 0, -1], max: [1, 2, 1], dx: 0.1, seconds: 0.2, deposit: true, sources: [{ at: [0, 0.2, 0], radius: 0.2, density: 1, temperature: 5 }], probes: [[0, 1, 0]] }); },
    g => { g.smoke('reef', [], { min: [0, 0, 0], max: [4, 1, 2], dx: 0.1, seconds: 0.2, water: true, current: [0.3, 0.1], wallDrag: 1 }); }]) {
    const r = await cookedOrNoGpu(build);
    assert.ok(okOrNoGpu(r), r);
  }
});

// ------------------------------------------------------------------ shallow
test("shallow counts its solver's buffers, the arrays three.js keeps of them and what it reads back before the GPU is asked for", async () => {
  // (32 x 32 cells: the field's five layers fit these limits; the solver's buffers, some 57 values a cell at order 2, do not
  // fit four times them)
  const lake = g => g.heightfield('h', { size: [32, 32], dx: 1, layers: { height: '0', water: '0.1' } });
  await refusedFirst(g => { g.shallow('w', lake(g), { seconds: 0.05 }); }, { values: 5200 }, /shallow-water solver/);
  // (order 1, and with record: as many layers more)
  await refusedFirst(g => { g.shallow('w', lake(g), { seconds: 0.05, order: 1, substeps: 2, record: true }); }, { values: 7200 }, /shallow-water solver/);
  // a dam break and a flood as scenes give them: as before
  for (const build of [g => { g.shallow('dam', g.heightfield('h', { size: [20, 0.2], dx: 0.05, layers: { height: 0, water: 'x < 0' } }), { seconds: 0.3 }); },
    g => { g.shallow('flood', g.heightfield('h', { size: [40, 40], dx: 0.5, layers: { height: '0.02 * x', water: '0', pond: 'x > 18' } }), { seconds: 0.5, sources: [{ at: [-15, 0], radius: 2, flow: 0.5 }], hold: { layer: 'pond', level: 0.2 }, record: true, foam: { make: 1 } }); }]) {
    const r = await cookedOrNoGpu(build);
    assert.ok(okOrNoGpu(r), r);
  }
});

// ------------------------------------------------------------------ snowcover, drift
test("snowcover and drift count the snowpack's buffers and the wind solver's before the GPU is asked for", async () => {
  // (a field of 32 x 32 cells and no wind: its eleven layers fit these limits; the snowpack's buffers and read-backs, some
  // 118 values a cell, do not fit four times them)
  await refusedFirst(g => { g.snowcover('s', g.heightfield('h', { size: [32, 32], dx: 1 }), { hours: 0.1, windSpeed: 0 }); }, { values: 11300 }, /snowpack/);
  // (the same field drifted by a wind solved at 1 m: a box of 32 x 608 x 32 cells under the 24 million drift takes, its
  // cell types alone 622,592 values; before, nothing counted the wind's box at all)
  await refusedFirst(g => { g.drift('d', g.heightfield('h', { size: [32, 32], dx: 1 }), { hours: 0.1, windDx: 1 }); }, { values: 400000 }, /wind solver/);
  // snow on a ridge, and a drift, as scenes give them: as before
  for (const build of [g => { g.snowcover('snowed', hill(g), { hours: 2, snowfall: 2, windSpeed: 6, toward: 0 }); }, g => { g.drift('blown', hill(g), { hours: 1, dt: 300, windSpeed: 16, initial: 0.3, age: 6, density: 150 }); }]) {
    const r = await cookedOrNoGpu(build);
    assert.ok(okOrNoGpu(r), r);
  }
});

// ------------------------------------------------------------------ wind
test('wind counts the arrays three.js keeps of its buffers, not only the buffers on the GPU', async () => {
  // (a box of 32 x 56 x 32 cells over a 256 m field: everything the node held before, buffers counted once, came to
  // 2,236,928 values, within these limits; with the arrays three.js keeps, more than four times them)
  await refusedFirst(g => { g.wind('w', g.heightfield('h', { size: [256, 256], dx: 4 }), { dx: 8 }); }, { values: 640000 }, /wind solver/);
  // a hill's wind as scenes give it, and with an obstacle: as before
  for (const build of [g => { g.wind('w', hill(g, 256, 4), { speed: 10, stability: 2 }); }, g => { g.wind('w', [hill(g, 128, 4), g.box('rock', { size: [10, 30, 10] })], { dx: 4 }); }]) {
    const r = await cookedOrNoGpu(build);
    assert.ok(okOrNoGpu(r), r);
  }
});

// ------------------------------------------------------------------ strands
test("strands count the solver's buffers and the end's read-backs before the GPU is asked for", async () => {
  // (200 strands of 64 nodes: their points and polylines fit these limits; the solver's buffers and the three read-backs
  // at the end, some 40 values a node, do not fit four times them)
  const roots = g => g.points('p', { positions: Array.from({ length: 200 }, (_, i) => [i * 0.1, 0, 0]) });
  await refusedFirst(g => { g.strands('s', roots(g), { nodes: 64, seconds: 0.1 }); }, { points: 20000, prims: 1000, vertices: 20000, values: 60000 }, /strand solver/);
  // kelp over a ground, and with a record, as scenes give them: as before
  for (const build of [g => { g.strands('weed', g.scatter('r', g.grid('bed', { size: [2, 2], rows: 4, cols: 4 }), { count: 40, seed: 1 }), { level: 0.4, flow: [0.3, 0, 0], seconds: 0.5 }); },
    g => { g.strands('sway', [g.points('p', { positions: [[0, 0.1, 0], [0.3, 0.1, 0]] }), g.heightfield('ground', { size: [4, 4], dx: 0.25 })], { level: 2, seconds: 1, fps: 30, record: true }); }]) {
    const r = await cookedOrNoGpu(build);
    assert.ok(okOrNoGpu(r), r);
  }
});

// ------------------------------------------------------------------ particles
test('particles count the pool, its read-backs and the living particles\' arrays before the GPU is asked for', async () => {
  // (a pool of 5,000: twelve numbers a particle fit these limits; the pool on the GPU and in the arrays three.js keeps, read
  // back, and the living particles' plain arrays and attributes, some 74 values a particle, do not fit four times them)
  await refusedFirst(g => { g.particles('p', { count: 5000, seconds: 0.1, emitters: [{ at: [0, 1, 0], burst: 100 }] }); }, { points: 6000, values: 64000 }, /particle solver/);
  // (at the default limits: the largest pool the setting takes, 16,777,216 particles, would hold some 1.24e9 values, 5 GB)
  const big = cookChild("g => { g.particles('p', { count: 16777216, seconds: 0.1, emitters: [{ at: [0, 1, 0], burst: 100 }] }); }");
  assert.equal(big.code, 'over_limit', JSON.stringify(big));
  assert.match(big.message, /would hold .*particle solver/, big.message);
  // spray over a ground and bubbles as scenes give them, and the default pool: as before
  for (const build of [g => { g.particles('spray', g.heightfield('ground', { size: [10, 10], dx: 0.5 }), { seconds: 0.5, onGround: 'bounce', emitters: [{ at: [0, 1, 0], velocity: [0, 4, 0], velocitySpread: [1, 1, 1], burst: 500 }] }); },
    g => { g.particles('fizz', { count: 4096, seconds: 0.5, mode: 'bubble', merge: true, level: 1, emitters: [{ at: [0, 0, 0], rate: 400, size: [0.001, 0.003] }] }); },
    g => { g.particles('drips', { seconds: 0.2, emitters: [{ at: [0, 2, 0], rate: 1000 }] }); }]) {
    const r = await cookedOrNoGpu(build);
    assert.ok(okOrNoGpu(r), r);
  }
});

// ------------------------------------------------------------------ boids
test("boids count the species' and predators' uniforms, and the arrays three.js keeps of the solver's buffers", async () => {
  const spawn = (g, count, size = [4, 4, 4]) => g.scatter('spawn', g.box('vol', { size }), { count, seed: 2 });
  // (1,000 species and 5,000 predators: lists with no maximum, twelve vec4s a species and two a predator, each a three.js
  // Vector4 of some 128 bytes in a plain array, made before the GPU is asked for)
  const species = await refusedFirst(g => { g.boids('b', spawn(g, 10), { species: Array.from({ length: 1000 }, () => ({})), seconds: 0.1 }); }, { values: 100000 }, /boids solver/);
  assert.match(species.message, /species' parameters/, species.message);
  const predators = await refusedFirst(g => { g.boids('b', spawn(g, 10), { predators: Array.from({ length: 5000 }, (_, i) => ({ at: [i, 0, 0] })), seconds: 0.1 }); }, { values: 100000 }, /boids solver/);
  assert.match(predators.message, /predators' places/, predators.message);
  // (1,000 agents: everything the node held before, the solver's buffers counted once, came to 108,832 values, within these
  // limits; with the arrays three.js keeps of the next velocities, the extra state, the buckets and the sort, more than
  // four times them)
  await refusedFirst(g => { g.boids('b', spawn(g, 1000, [10, 4, 10]), { seconds: 0.1 }); }, { points: 2000, values: 30000 }, /boids solver/);
  // a school with two species and a predator, as scenes give it: as before
  const r = await cookedOrNoGpu(g => { g.boids('school', spawn(g, 300, [10, 4, 10]), { species: [{ maxSpeed: 1.2, cruise: 0.8, radius: 1.5, separation: 0.35 }, { maxSpeed: 2, cruise: 1.2 }], predators: [{ at: [0, 0, 0], radius: 4, velocity: [1, 0, 0] }], seconds: 0.5 }); });
  assert.ok(okOrNoGpu(r), r);
});

// ------------------------------------------------------------------ the arrays three.js keeps: combustion, erode, streampower, pattern
test('combustion, erode, streampower and pattern count the array three.js keeps of each GPU buffer, not only the buffer', async () => {
  // (each fits these limits as the node was counted before, every buffer once: combustion's box of 12 x 12 x 12 cells
  // 131,064 values in all, erode's 64 x 64 cells 147,456, streampower's 64 x 64 cells 382,976, pattern's 64 x 64 texels
  // 49,152; with the arrays three.js keeps, each is more than four times them)
  await refusedFirst(g => { g.combustion('fire', [], { min: [0, 0, 0], max: [1.2, 1.2, 1.2], dx: 0.1, seconds: 0.1 }); }, { values: 42000 }, /fire solver/);
  await refusedFirst(g => { g.erode('e', g.heightfield('h', { size: [64, 64], dx: 1, layers: { height: 'sin(x * 0.2) * 3' } }), { iterations: 50 }); }, { values: 47000 }, /erosion solver/);
  await refusedFirst(g => { g.streampower('sp', g.heightfield('h', { size: [640, 640], dx: 10, layers: { height: 'sin(x * 0.02) * 30' } }), { years: 50000, dt: 5000 }); }, { values: 117000 }, /stream-power solver/);
  await refusedFirst(g => { g.pattern('p', { res: 64, steps: 100 }); }, { values: 13000 }, /pattern/);
  // each as scenes give it: as before
  for (const build of [g => { g.combustion('pool', [], { min: [-1, 0, -1], max: [1, 2.5, 1], dx: 0.1, seconds: 0.2, emitters: [{ a: [0, 0.05, 0], radius: 0.4, fuel: 4, heat: 2000 }] }); },
    g => { g.erode('worn', hill(g), { iterations: 100, seaLevel: 1 }); },
    g => { g.streampower('carved', g.heightfield('land', { size: [2560, 2560], dx: 20, layers: { height: '0', uplift: '1e-3' } }), { years: 1e5, dt: 5000, seaLevel: -1 }); },
    g => { g.pattern('grooves', { res: 128, steps: 200 }); }]) {
    const r = await cookedOrNoGpu(build);
    assert.ok(okOrNoGpu(r), r);
  }
});
