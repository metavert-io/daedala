// Security round 15, wave 2 (boids, kernel, cloth, rigid, sdf and fill): what a scene's settings ask these ops to do is
// counted from the settings and the input before the work starts, and held to its budget (geo/limits.js WORK_LIMITS), so a
// param an agent sets cannot make a cook run for hours: boids' agent steps on the GPU and its stats after the run (the
// nearest neighbours counted as they are measured: agents crowded into one cell are every one against every other), a
// kernel's point runs, cloth's point passes, rigid's body steps, sdf's distance tests (the cells no triangle reached counted
// once they are known) and fill's lattice steps (a shape with an empty axis is still walked along the others). And the
// working arrays these ops held without counting them are counted with the node's memory: cloth's step arrays and pin flags,
// rigid's piece records, glue map and glued bodies, sdf's input triangles, boids' species lists, and mpm's set of the
// materials used (it no longer holds every distinct value of its input before it checks them).
//
// Each test here failed before its fix (cases that run past a budget for hours there run in a child process with a time
// limit), but the cases that show real settings work as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { graph, cook, registry, getGpu, DaedalaError } from '../../src/index.js';
import * as L from '../../src/geo/limits.js';
import * as boidsOp from '../../src/ops/boids.js';
import * as kernelOp from '../../src/ops/gpu.js';
import * as clothOp from '../../src/ops/cloth.js';
import * as rigidOp from '../../src/ops/rigid.js';
import * as sdfOp from '../../src/ops/sdf.js';
import * as simOp from '../../src/ops/sim.js';
import { rejectsWith, tempDir } from './helpers.js';

const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));
const name = () => `s${Math.random().toString(36).slice(2)}`;
const cookIt = (build, limits) => cook(graph(name(), build), { cacheDir: tempDir(), force: true, ...(limits ? { limits } : {}) });
// cooked, or the GPU is not here: what an op that runs on the GPU does with settings it takes
const cookedOrNoGpu = async (build, limits) => { try { await cookIt(build, limits); return 'cooked'; } catch (e) { return `${e.code}: ${e.message}`; } };
const okOrNoGpu = r => r === 'cooked' || r.startsWith('gpu_unavailable');
// Cook `build` (a graph's function, as text) in a child process with no GPU and a small heap: { code (the error's, or
// 'cooked'), ms, message }. A run not refused at once is cut off after `timeout` ms (code null).
function inChild(build, { limits = {}, timeout = 20000, heap = 512 } = {}) {
  const code = `import { graph, cook } from ${JSON.stringify(INDEX)};
const g = graph('child', ${build});
const t = performance.now();
try { await cook(g, { cacheDir: process.argv[1], limits: ${JSON.stringify(limits)} }); console.log(JSON.stringify({ code: 'cooked', ms: performance.now() - t })); }
catch (e) { console.log(JSON.stringify({ code: e.code ?? String(e), ms: performance.now() - t, message: String(e.message) })); }
process.exit(0);`;
  const r = spawnSync(process.execPath, [`--max-old-space-size=${heap}`, '--input-type=module', '-e', code, tempDir()], { encoding: 'utf8', timeout, env: { ...process.env, DAEDALA_NO_GPU: '1' } });
  try { return JSON.parse(r.stdout.trim().split('\n').pop()); } catch { return { code: null, ms: timeout, message: `no answer (${r.signal ?? r.status}): ${r.stderr.slice(-300)}` }; }
}
// a cook's limits whose budget for `key` is `units` times f (f just over 1 passes an exact count, just under fails it)
const workFor = (key, units, f) => ({ work: units / (L.WORK_LIMITS[key] ?? NaN) * f });
// What an op counts with the node's memory as it cooks (the `what` of every ctx.alloc and ctx.reserve), its inputs cooked
// first; the GPU is not asked for (an op that wants it stops there): { seen, error }
async function accountOf(build, node) {
  const g = graph(name(), build), n = g.nodes.get(node);
  const { values } = n.inputs.length ? await cook(g, { targets: n.inputs.filter(Boolean), cacheDir: tempDir() }) : { values: new Map() };
  const seen = [], limits = L.limitsFor(undefined), mem = L.nodeMemory(limits, node);
  const ctx = {
    node, op: n.op, graph: g, key: name(), limits, keepGoing: false, log() {}, report() {}, output() {}, outDir: tempDir(),
    fail: (code, message) => { throw new DaedalaError(code, message); },
    gpu: async () => { throw new DaedalaError('gpu_unavailable', 'not asked for here'); },
    alloc: (T, k, what) => { seen.push(what); return mem.alloc(T, k, what); },
    reserve: (k, what) => { seen.push(what); mem.reserve(k, what); },
  };
  let error = null;
  try { await registry.get(n.op).cook(ctx, n.inputs.map(i => values.get(i)), n.settings); } catch (e) { error = e; }
  return { seen, error };
}
let gpu = null;
try { if (!process.env.DAEDALA_NO_GPU) gpu = await getGpu(); } catch { gpu = null; }
// a sheet of nx x ny points hung from its top row (each pinned)
const sheet = (g, nx = 9, ny = 17) => g.generate('sheet', { params: { nx, ny }, code: ({ params: { nx, ny } }) => {
  const P = [], pin = [], polys = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { P.push(i * 0.1, 3 - j * 0.1, 0); pin.push(j === 0 ? 1 : 0); }
  for (let j = 0; j + 1 < ny; j++) for (let i = 0; i + 1 < nx; i++) { const a = j * nx + i; polys.push([a, a + 1, a + nx + 1, a + nx]); }
  return { P, polys, attribs: { pin } };
} });

// ------------------------------------------------------------------ the budgets and the largest real uses
test('each budget holds at least ten times the largest real use', () => {
  const W = L.WORK_LIMITS ?? {};
  const uses = {
    // test/physics/boids.ts's column mill: 600 fish for 30 s at 60 fps
    boids: boidsOp.boidsWork?.(600, 1, 0, 1800, 1).units,
    // ...and its stats after the run, every fish measured against every other (at most)
    boidsStats: boidsOp.boidsStatsWork ? boidsOp.boidsStatsWork(600, 1, 0).units + 600 * 600 : undefined,
    // examples/hello's pond ripple: 4,225 points, once
    kernel: kernelOp.kernelWork?.(4225, 1).units,
    // Ember Wash's tent fly: 2,025 points, 3,716 triangles, 298 of them pinned, 6 s at 60 fps and 30 substeps
    cloth: clothOp.clothWork?.(2025, 3716, { steps: 360, substeps: 30, holds: 298, ties: 0, boxes: 0 }).units,
    // examples/destruction's collapse: 1,808 bodies of 37,545 points on 16,860 static triangles, 8 s at 30 fps and 10
    // substeps, 121 frames recorded
    rigid: rigidOp.rigidWork?.(37545, 1808, 16860, { steps: 240, substeps: 10, frames: 121 }).units,
    // Icefall's headwall: 27,983,655 cells (185 x 441 x 343 at 1.84 m), its ground as a height field (some 110,000 triangles)
    // and its rock face (637,938 triangles), one round of sweeps; the bands a generous 2.8e8 (seven cells a side round each
    // face triangle, seven by seven by eleven round each of the ground's on the steepest of the wall)
    sdf: sdfOp.sdfWork?.(27983655, 1, [{ triangles: 110000, band: 6e7, rows: 0 }, { triangles: 637938, band: 2.2e8, rows: 0 }]).units,
    // test/physics/sand-column.ts: a cylinder of 80 x 60 x 80 sites, walked twice
    fill: simOp.fillWork?.([80, 60, 80], 'cylinder').units,
  };
  for (const [key, units] of Object.entries(uses)) {
    assert.ok(units > 0, `${key}: counted`);
    assert.ok(W[key] >= 10 * units, `${key}: ${W[key]} holds ${units} ten times (${(W[key] / units).toFixed(1)}x)`);
  }
});

// ------------------------------------------------------------------ past a budget: refused at once
// (each ran on before: for hours, or until it asked for the GPU, which is not here)
const OVER = {
  // an hour at 1,000 frames a second and 32 substeps: 115 million substeps of the flock
  boids: ["g => { g.boids('b', g.points('p', { positions: [[0, 0, 0]] }), { seconds: 3600, fps: 1000, substeps: 32 }); }", /agent steps/],
  // 10,000 fish and 200,000 predators: every fish's distance to every predator after the run
  boidsStats: ["g => { g.boids('b', g.grid('p', { size: [10, 10], rows: 99, cols: 99 }), { seconds: 0, predators: Array.from({ length: 200000 }, (_, i) => ({ at: [i, 0, 0] })) }); }", /checks/],
  // 90,601 points, 100,000 times
  kernel: ["g => { g.kernel('k', g.grid('p', { size: [1, 1], rows: 300, cols: 300 }), { writes: { h: 'f32' }, iterations: 100000, code: (T, a) => { a.h.assign(1); } }); }", /point runs/],
  // a small sheet for an hour at 1,000 frames a second and 1,000 substeps
  cloth: ["g => { g.cloth('c', g.grid('s', { size: [1, 1], rows: 4, cols: 4 }), { seconds: 3600, fps: 1000, substeps: 1000 }); }", /point passes/],
  // no time at all, but 400,000 ties each looking for its nearest point among 40,000
  clothTies: ["g => { g.cloth('c', g.grid('s', { size: [1, 1], rows: 199, cols: 199 }), { seconds: 0, ties: Array.from({ length: 400000 }, (_, i) => ({ at: [i % 7, 0, 0], anchor: [0, 1, 0] })) }); }", /ties x 40000 points/],
  // a block for an hour at 1,000 frames a second and 100 substeps
  rigid: ["g => { g.rigid('r', g.box('b', { center: [0, 1, 0] }), { seconds: 3600, fps: 1000, substeps: 100 }); }", /body steps/],
  // no sweeps and a box away from the mesh: 8 million cells, each measured against every one of 16,128 triangles
  sdf: ["g => { g.sdf('d', g.sphere('s', { radius: 0.3, rows: 64, cols: 128 }), { dx: 0.02, box: [[2, 2, 2], [6, 6, 6]], sweeps: 0 }); }", /distance tests/],
  // a box with no width at 0.1 mm: no particles, but 10^10 layers of 10^10 empty rows
  fill: ["g => { g.fill('f', { shape: 'box', size: [0, 1e6, 1e6], spacing: 1e-4 }); }", /lattice steps/],
};
for (const [label, [build, product]] of Object.entries(OVER)) {
  test(`${label}: settings past its budget fail at once with over_limit, naming what they ask`, () => {
    const key = label === 'clothTies' ? 'cloth' : label;
    const r = inChild(build, { timeout: 30000 });
    assert.equal(r.code, 'over_limit', `${label}: ${r.message}`);
    assert.ok(r.ms < 10000, `${label}: refused in ${r.ms} ms`);
    assert.match(r.message, new RegExp(`WORK_LIMITS\\.${key}\\b`), r.message);
    assert.match(r.message, product, r.message);
  });
}

test("sdf counts its sweeps, bands and passes before the volume's arrays are made (a vanishing budget refuses at once)", async () => {
  const e = await rejectsWith('over_limit', () => cookIt(g => { g.sdf('d', g.sphere('s', { radius: 1, rows: 16, cols: 32 }), { dx: 0.25 }); }, { work: 1e-9 }));
  assert.match(e.message, /sdf would take \d+ distance tests \(1 input x \d+ cells x \(56 x 1 sweeps \+ 8\)/, e.message);
});

// ------------------------------------------------------------------ the count is exact
test('cloth, rigid and fill: a budget of exactly what they count passes, a hair less fails', async () => {
  // cloth: 9 x 17 points (153), 8 x 16 quads (256 triangles), its top row of 9 pinned (9 holds: a tether from each point to
  // each); 0.1 s at 60 fps (6 frames) and 16 substeps
  const clothUnits = clothOp.clothWork?.(153, 256, { steps: 6, substeps: 16, holds: 9, ties: 0, boxes: 0 }).units ?? NaN;
  assert.ok(clothUnits > 0, 'cloth: counted');
  const cloth = f => cookIt(g => { g.cloth('c', sheet(g), { seconds: 0.1 }); }, workFor('cloth', clothUnits, f));
  await cloth(1 + 1e-9);
  await rejectsWith('over_limit', () => cloth(1 - 1e-6));
  // rigid: a block (8 points, one body) for 0.1 s at 60 fps and 4 substeps, on 12 static triangles
  const rigidUnits = rigidOp.rigidWork?.(8, 1, 12, { steps: 6, substeps: 4 }).units ?? NaN;
  assert.equal(rigidUnits, 6 * 4 * (4 + 8 / 32 + 12 / 128) + 8 + 12);
  const rigid = f => cookIt(g => { g.rigid('r', [g.box('b', { center: [0, 1, 0] }), g.box('floor', { size: [10, 1, 10], center: [0, -0.5, 0] })], { seconds: 0.1 }); }, workFor('rigid', rigidUnits, f));
  await rigid(1 + 1e-9);
  await rejectsWith('over_limit', () => rigid(1 - 1e-6));
  // fill: a box of 10 x 10 x 10 sites, walked once
  const fillUnits = simOp.fillWork?.([10, 10, 10], 'box').units ?? NaN;
  assert.equal(fillUnits, 10 * (1 + 10 * 11));
  const fill = f => cookIt(g => { g.fill('f', { size: [1, 1, 1], spacing: 0.1 }); }, workFor('fill', fillUnits, f));
  await fill(1 + 1e-9);
  await rejectsWith('over_limit', () => fill(1 - 1e-6));
});

test('kernel and boids: a budget of exactly what they count passes its check, a hair less fails', async () => {
  // kernel: 121 points (counted as 8,192), 1,000 times
  const kernelUnits = kernelOp.kernelWork?.(121, 1000).units ?? NaN;
  assert.equal(kernelUnits, 8192 * 1000);
  const kernel = f => cookedOrNoGpu(g => { g.kernel('k', g.grid('p', { size: [1, 1], rows: 10, cols: 10 }), { writes: { h: 'f32' }, iterations: 1000, code: (T, a) => { a.h.assign(1); } }); }, workFor('kernel', kernelUnits, f));
  const kPass = await kernel(1 + 1e-9);
  assert.ok(okOrNoGpu(kPass), kPass);
  assert.match(await kernel(1 - 1e-6), /^over_limit/);
  // boids: 10 fish (counted as 256), one species, no predators (one slot), 0.1 s at 60 fps
  const boidsUnits = boidsOp.boidsWork?.(10, 1, 0, 6, 1).units ?? NaN;
  assert.equal(boidsUnits, 6 * (256 + 1 + 1 + 10 / 16384));
  const fish = g => g.points('p', { positions: Array.from({ length: 10 }, (_, i) => [i * 3, 0, 0]) });
  const boids = f => cookedOrNoGpu(g => { g.boids('b', fish(g), { seconds: 0.1 }); }, workFor('boids', boidsUnits, f));
  const bPass = await boids(1 + 1e-9);
  assert.ok(okOrNoGpu(bPass), bPass);
  assert.match(await boids(1 - 1e-6), /^over_limit: boids would take/);
});

test('boids counts its stats\' neighbour checks as it measures them: fish crowded into one cell are every one against every other', { skip: gpu ? false : 'no GPU here' }, async () => {
  // 2,000 fish in one cell (2 m, the radius) for one step: 1,024,063 checks known before the run, then 4,000,000
  // neighbours measured; a budget of 2,000,000 lets the run go and stops its stats as they pass it
  const crowd = g => g.scatter('crowd', g.box('ball', { size: [1, 1, 1], center: [1, 1, 1] }), { count: 2000, seed: 3 });
  const planned = boidsOp.boidsStatsWork?.(2000, 1, 0).units ?? NaN;
  assert.equal(planned, 2000 * 512 + 63);
  const e = await rejectsWith('over_limit', () => cookIt(g => { g.boids('b', crowd(g), { seconds: 1 / 60 }); }, { work: 2e6 / L.WORK_LIMITS.boidsStats }));
  assert.match(e.message, /boids \(its stats after the run\) has taken more than .* checks \(the nearest neighbours/, e.message);
  // spread out, the same fish measure few neighbours each: as before
  const spread = g => g.scatter('spread', g.box('wide', { size: [200, 200, 200] }), { count: 2000, seed: 3 });
  await cookIt(g => { g.boids('b', spread(g), { seconds: 1 / 60 }); }, { work: 2e6 / L.WORK_LIMITS.boidsStats });
});

test("boids counts a milling species' column slices with its stats as it makes them", { skip: gpu ? false : 'no GPU here' }, async () => {
  // 20 fish strung along the mill's axis over 10,000 km: its column is some 9e6 slices of 1 m, 1.1e6 checks, past a budget
  // of 100,000 that its 10,241 checks known before the run and its neighbours fit
  const string = g => g.points('p', { positions: Array.from({ length: 20 }, (_, i) => [0, i * 5e5, 0]) });
  const e = await rejectsWith('over_limit', () => cookIt(g => { g.boids('b', string(g), { species: [{ vortexWeight: 1, vortex: [0, 0, 0], vortexRadius: 2 }], seconds: 1 / 60 }); }, { work: 1e5 / L.WORK_LIMITS.boidsStats }));
  assert.match(e.message, /boids \(its stats after the run\) has taken more than/, e.message);
  // the same fish milling round a column of a few metres: as before
  const ring = g => g.points('p', { positions: Array.from({ length: 20 }, (_, i) => [2 * Math.cos(i), i * 0.2, 2 * Math.sin(i)]) });
  await cookIt(g => { g.boids('b', ring(g), { species: [{ vortexWeight: 1, vortex: [0, 0, 0], vortexRadius: 2 }], seconds: 1 / 60 }); }, { work: 1e5 / L.WORK_LIMITS.boidsStats });
});

// ------------------------------------------------------------------ what they hold while they cook
test("cloth counts a step's own arrays and its pin flags with the node's memory", async () => {
  for (const rain of [0, 100]) {
    const { seen, error } = await accountOf(g => { g.cloth('c', sheet(g), { seconds: 0.05, rain }); }, 'c');
    assert.equal(error, null, String(error));
    assert.ok(seen.some(w => /a cloth step's arrays/.test(w)), seen.join('; '));
    assert.ok(seen.some(w => /the cloth's pinned points/.test(w)), seen.join('; '));
  }
});

test("rigid counts its pieces' records, and with glue on polygons its glue map and glued bodies, with the node's memory", async () => {
  // (a block cut into 12 pieces, glued by the prim attribute fracture writes: each point's first polygon is found)
  const { seen, error } = await accountOf(g => { g.rigid('r', g.fracture('f', g.box('b0', { size: [2, 2, 2], center: [0, 1.2, 0] }), { count: 12, seed: 1 }), { seconds: 0.05, gap: 0.002, glue: 'part' }); }, 'r');
  assert.equal(error, null, String(error));
  for (const what of [/the pieces' records \(\d+ pieces\)/, /each point's first polygon/, /the pieces' glued bodies/]) assert.ok(seen.some(w => what.test(w)), `${what}: ${seen.join('; ')}`);
});

test("sdf counts each mesh input's triangles with the node's memory", async () => {
  const { seen, error } = await accountOf(g => { g.sdf('d', [g.sphere('s', { radius: 1, rows: 16, cols: 32 }), g.box('b', { size: [1, 1, 1] })], { dx: 0.25 }); }, 'd');
  assert.equal(error, null, String(error));
  assert.ok(seen.some(w => /input 0's triangles \(960\)/.test(w)), seen.join('; '));
  assert.ok(seen.some(w => /input 1's triangles \(12\)/.test(w)), seen.join('; '));
});

test("boids counts a species' lists for its stats with the node's memory, before the GPU is asked for", async () => {
  const { seen, error } = await accountOf(g => { g.boids('b', g.points('p', { positions: Array.from({ length: 50 }, (_, i) => [i, 0, 0]) }), { seconds: 0.1 }); }, 'b');
  assert.equal(error?.code, 'gpu_unavailable', String(error));
  assert.ok(seen.some(w => /a species' agents for its stats/.test(w)), seen.join('; '));
});

test('mpm finds the first material that is none of its six before it holds a set of every value its input has', () => {
  // 4,000,000 particles each with a material of its own: the set of them was some 100 MB of the heap, built before any was
  // checked; now the first one fails
  const r = inChild("g => { g.mpm('sim', g.wrangle('mat', g.fill('p', { shape: 'box', center: [0, 0, 0], size: [8, 0.5, 8], spacing: 0.02 }), { writes: { material: 'i32' }, code: ({ n, material }) => { for (let i = 0; i < n; i++) material[i] = 100 + i; } }), { min: [-6, -1, -6], max: [6, 1, 6], dx: 0.5, seconds: 0.01 }); }", { heap: 80, timeout: 60000 });
  assert.equal(r.code, 'bad_material', JSON.stringify(r));
  assert.match(r.message, /Particle material 100 is not one of/, r.message);
});

// ------------------------------------------------------------------ real settings: as before
test('boids, kernel, cloth, rigid, sdf and fill as scenes give them still cook', async () => {
  await cookIt(g => { g.cloth('awning', sheet(g), { seconds: 0.5, wind: [3, 0, 0], gust: 0.5, rain: 200, obstacles: [{ min: [0.2, 1, -0.5], max: [0.4, 2, 0.5] }] }); });
  await cookIt(g => { g.rigid('settle', [g.fracture('f', g.box('b0', { size: [2, 2, 2], center: [0, 1.2, 0] }), { count: 12, seed: 1 }), g.box('floor', { size: [10, 1, 10], center: [0, -0.5, 0] })], { seconds: 0.5, gap: 0.002, water: { level: 0.5 }, moorings: [{ at: [0, 1, 0], anchor: [3, 0, 0], length: 2 }] }); });
  await cookIt(g => { g.sdf('rock', [g.sphere('s', { radius: 1, rows: 16, cols: 32 }), g.heightfield('ground', { size: [6, 6], dx: 0.25, layers: { height: '0.2 * sin(x)' } })], { dx: 0.1, sign: ['normals', 'height'] }); });
  await cookIt(g => { g.sdf('far', g.box('b', { size: [0.5, 0.5, 0.5] }), { dx: 0.1, box: [[1, 1, 1], [2, 2, 2]], sweeps: 0 }); });
  await cookIt(g => { g.fill('column', { shape: 'cylinder', center: [0, 0, 0], radius: 0.5, height: 1, spacing: 0.05 }); });
  for (const build of [
    g => { g.boids('school', g.scatter('spawn', g.box('ball', { size: [6, 6, 6] }), { count: 300, seed: 2 }), { species: [{ maxSpeed: 1.2, cruise: 0.8, radius: 1.5, separation: 0.35, vortexWeight: 1, vortex: [0, 0, 0], vortexRadius: 2 }], predators: [{ at: [-6, 0, 0], velocity: [3, 0, 0], radius: 4 }], seconds: 0.5 }); },
    g => { g.kernel('wave', g.grid('p', { size: [4, 4], rows: 64, cols: 64 }), { reads: ['P'], writes: { h: 'f32' }, uniforms: { k: 2 }, iterations: 4, code: (T, a) => { a.h.assign(T.sin(a.P.x.mul(a.u.k)).mul(0.3)); } }); },
  ]) {
    const r = await cookedOrNoGpu(build);
    assert.ok(okOrNoGpu(r), r);
  }
});
