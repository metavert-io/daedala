// Security round 14 (what ops hold while they cook): caustics, liquid, remesh, sdf, smoke and strands allocated what their
// settings asked for before checking it, or held it in plain arrays nothing counted. Each test here failed before its fix
// (but the cases at the end of each, which show real settings work as before).
//
//   - caustics takes at most 64 depths, and counts what it makes and what its solver allocates (its buffers on the GPU, the
//     arrays three.js keeps of them, what is read back) before anything is made or the GPU is asked for;
//   - liquid fills a mesh into typed arrays, never past the most particles a run may have or the node's limits, and counts
//     what it makes (its particles at capacity, whitewater's, the grid's layers) and what its solver allocates before the
//     GPU is asked for;
//   - remesh refuses an edge length that would make more triangles than a node may have (about area / (0.43 L^2)) before it
//     starts, and its splitting stops at the node's limits;
//   - sdf works out its volume from the inputs' bounds and checks it before it builds a triangle, and counts the triangles
//     it measures;
//   - smoke and strands keep the series they record in typed arrays, counted with the rest of what the node holds; strands'
//     run is held to a work budget (WORK_LIMITS.strands: node steps).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { graph, cook } from '../../src/index.js';
import * as L from '../../src/geo/limits.js';
import { isotropic } from '../../src/geo/remesh.js';
import * as strandsOp from '../../src/ops/strands.js';
import { rejectsWith, tempDir } from './helpers.js';

const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));
// limits far below the settings' maxima: an op that allocates before it checks says "has" or "holds" after the fact (or,
// with no GPU here, that the GPU is not there); one that checks first says "would"
const TIGHT = { points: 1000, prims: 1000, vertices: 4000, values: 10000, chars: 10000 };
const name = () => `a${Math.random().toString(36).slice(2)}`;
const cookIt = (build, limits) => cook(graph(name(), build), { cacheDir: tempDir(), ...(limits ? { limits } : {}) });
async function refused(build, limits, pattern = /would/) {
  const e = await rejectsWith('over_limit', () => cookIt(build, limits));
  assert.match(e.message, pattern, e.message);
  return e;
}
// in a child with a time limit, a small heap and no GPU (before the fixes these filled plain arrays until memory ran out, or
// would have asked the GPU for gigabytes): the error's code and message, how long it took, or 'stopped'
const cookChild = (build, { timeout = 60000, heap = 512, limits = null } = {}) => {
  const t = performance.now();
  const r = spawnSync(process.execPath, [`--max-old-space-size=${heap}`, '--input-type=module', '-e', `import { graph, cook } from ${JSON.stringify(INDEX)};
let out = { code: 'cooked' };
try { await cook(graph('big', ${build}), { cacheDir: process.argv[1]${limits ? `, limits: ${JSON.stringify(limits)}` : ''} }); } catch (e) { out = { code: e.code ?? String(e), message: e.message }; }
console.log(JSON.stringify(out));
process.exit(0);`, tempDir()], { encoding: 'utf8', timeout, env: { ...process.env, DAEDALA_NO_GPU: '1' } });
  const ms = performance.now() - t;
  if (r.status !== 0) return { code: `stopped (${r.signal ?? r.status})`, message: r.stderr.slice(-300), ms };
  return { ...JSON.parse(r.stdout.trim().split('\n').pop()), ms };
};
// cooked, or the GPU is not here: what an op that runs on the GPU does with settings it takes
const cookedOrNoGpu = async (build, limits) => { try { await cookIt(build, limits); return 'cooked'; } catch (e) { return `${e.code}: ${e.message}`; } };
const okOrNoGpu = r => r === 'cooked' || r.startsWith('gpu_unavailable');

// ------------------------------------------------------------------ caustics
test('caustics takes at most 64 depths, and counts what it makes and what its solver allocates before the GPU is asked for', { timeout: 120000 }, async () => {
  // (a hundred depths: a hundred slices of the light, each three layers of res x res, and its own pass in the shaders)
  await rejectsWith('setting_range', () => cookIt(g => { g.caustics('c', { depths: Array.from({ length: 100 }, (_, i) => i + 1) }); }));
  // (64 depths at res 2048: 805 million values in the result, 3.2 GB, and several times that in the solver's buffers)
  const big = cookChild("g => { g.caustics('c', { res: 2048, depths: Array.from({ length: 64 }, (_, i) => i + 1) }); }");
  assert.equal(big.code, 'over_limit', JSON.stringify(big));
  assert.match(big.message, /would make/, big.message);
  // (res 64 at two depths: 24,576 values in the result, more than these limits hold)
  await refused(g => { g.caustics('c', { res: 64, depths: [1, 2] }); }, TIGHT, /would make/);
  // (res 32 with 8 rays a texel a side: the result's 3,072 values fit, the 65,536 rays' heights the solver holds do not)
  const e = await refused(g => { g.caustics('c', { res: 32, rays: 8, depths: [1] }); }, TIGHT, /would allocate/);
  assert.match(e.message, /rays/, e.message);
  // the sea's caustics as scenes give them: as before
  const r = await cookedOrNoGpu(g => { g.caustics('sea', { res: 256, depths: [1, 5], time: 2 }); });
  assert.ok(okOrNoGpu(r), r);
});

// ------------------------------------------------------------------ liquid
test('liquid fills a mesh within the limits, and counts what it makes and what its solver allocates before the GPU is asked for', { timeout: 180000 }, async () => {
  // (a closed box of 2.4 m filled at dx 0.01: 110 million sites on the rest lattice, every one inside, each three numbers in a
  // plain array before: some 2.6 GB, past this child's heap; here no more than the 100,000 points these limits allow)
  const fill = cookChild("g => { g.liquid('l', [g.box('b', { size: [2.4, 2.4, 2.4], center: [1.2, 1.2, 1.2] })], { min: [0, 0, 0], max: [2.4, 2.4, 2.4], dx: 0.01 }); }", { limits: { points: 100000 }, timeout: 90000 });
  assert.equal(fill.code, 'over_limit', JSON.stringify(fill));
  assert.match(fill.message, /would/, fill.message);
  // (the same within these limits: 125,000 sites of a 1 m box at dx 0.04, every one inside; its grid of 15,625 cells fits)
  await refused(g => { g.liquid('l', [g.box('b', { size: [1, 1, 1], center: [0.5, 0.5, 0.5] })], { min: [0, 0, 0], max: [1, 1, 1], dx: 0.04 }); }, { ...TIGHT, values: 1e6 }, /would/);
  // (a 1 m box at dx 0.1 with an eighth of it filled: a capacity of 4,096 particles, its result past these 1,000 points)
  await refused(g => { g.liquid('l', [], { min: [0, 0, 0], max: [1, 1, 1], dx: 0.1, fills: [{ min: [0, 0, 0], max: [0.5, 0.5, 0.5] }] }); }, { ...TIGHT, values: 1e6 }, /would make/);
  // (8 million cells: the solver's buffers, the arrays three.js keeps of them and what is read back come to some 1.3
  // billion values, past the four times 268 million a node may hold while it cooks)
  const grid = cookChild("g => { g.liquid('l', [], { min: [0, 0, 0], max: [2, 1, 0.5], dx: 0.005 }); }");
  assert.equal(grid.code, 'over_limit', JSON.stringify(grid));
  assert.match(grid.message, /would (hold|make)/, grid.message);   // (the memory account, or the particles-and-grid count before it)
  // a dam break and a mesh filled as scenes give them: as before
  for (const build of [
    g => { g.liquid('dam', [], { min: [0, 0, 0], max: [1.6, 1.8, 0.4], dx: 0.05, seconds: 0.1, fills: [{ min: [0, 0, 0], max: [0.4, 0.6, 0.4] }], track: true }); },
    g => { g.liquid('blob', [g.sphere('s', { radius: 0.2, center: [0.5, 0.5, 0.5] })], { min: [0, 0, 0], max: [1, 1, 1], dx: 0.05, seconds: 0.1, whitewater: true }); },
  ]) { const r = await cookedOrNoGpu(build); assert.ok(okOrNoGpu(r), r); }
});

// ------------------------------------------------------------------ remesh
const unitBox = () => {
  const P = Float64Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]);
  const T = Int32Array.from([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5]);
  return { P, T };
};
test('remesh refuses an edge length that would make more triangles than a node may have, and its splitting stops at the limits', { timeout: 120000 }, async () => {
  // (a unit box at a micrometre: some 14 trillion triangles; before, each pass split every edge until memory ran out)
  const r = cookChild("g => { g.remesh('r', g.box('b', { size: [1, 1, 1] }), { edgeLength: 1e-6 }); }");
  assert.equal(r.code, 'over_limit', JSON.stringify(r));
  assert.match(r.message, /would make/, r.message);
  // (a unit box at 5 cm: about 5,500 triangles, more than these 1,000; in voxel mode, the surface marching tetrahedra make
  // of it at 2 cm, about 35,000, more than 10,000)
  await refused(g => { g.remesh('r', g.box('b', { size: [1, 1, 1] }), { edgeLength: 0.05 }); }, TIGHT, /would make/);
  await refused(g => { g.remesh('r', g.box('b', { size: [1, 1, 1] }), { mode: 'voxel', voxel: 0.1, edgeLength: 0.02, measure: false }); }, { points: 1e4, prims: 1e4, vertices: 4e4, values: 1e5 }, /would make/);
  // the splitting itself: held to the limits it is given (a box's 12 triangles split toward 1 cm, some 140,000)
  const { P, T } = unitBox();
  assert.throws(() => isotropic(P, T, { L: 0.01, iterations: 1, featureAngle: 40, limits: { points: 500, prims: 1000 } }), e => e.code === 'over_limit' && /would make/.test(e.message));
  // a box remeshed as scenes do: as before
  const { values } = await cookIt(g => { g.remesh('r', g.box('b', { size: [1, 1, 1] }), { edgeLength: 0.1, measure: false }); });
  assert.ok(values.get('r').primCount > 500);
});

// ------------------------------------------------------------------ sdf
test('sdf works out its volume from the inputs\' bounds and checks it before it builds a triangle, and counts the triangles it measures', { timeout: 120000 }, async () => {
  // (a height field of 2,000 x 2,000 cells measured at 2 cm: its 8 million triangles were built in a plain array, some 580
  // MB, before the volume, 8 billion cells, was found too big)
  const r = cookChild("g => { g.sdf('v', g.heightfield('h', { size: [40, 40], dx: 0.02, layers: { height: 'x' } }), { dx: 0.02 }); }", { heap: 384 });
  assert.equal(r.code, 'too_big', JSON.stringify(r));
  assert.ok(r.ms < 20000, `refused in ${r.ms} ms`);
  // (a 100 x 100 field measured at 0.5 m: 800 triangles of nine doubles each, 14,400 values, more than these limits hold;
  // the volume, 10 x 10 x 10 cells, fits)
  const e = await refused(g => { g.sdf('v', g.heightfield('h', { size: [10, 10], dx: 0.1 }), { dx: 1, box: [[-5, -5, -5], [5, 5, 5]] }); }, TIGHT, /would allocate/);
  assert.match(e.message, /triangles/, e.message);
  // a rock's volume and a ground's as scenes make them: as before
  const { values } = await cookIt(g => {
    g.sdf('rock', g.sphere('s', { radius: 1, rows: 16, cols: 32 }), { dx: 0.25 });
    g.sdf('ground', [g.heightfield('h', { size: [4, 4], dx: 0.1, layers: { height: '0.2 * sin(x)' } }), g.box('b', { size: [1, 1, 1] })], { dx: 0.2, sign: ['parity', 'normals'], use: ['height', 'mesh'] });
  });
  assert.ok(values.get('rock').fields.get('sdf').count > 500);
  assert.ok(values.get('ground').detail.sdf.triangles > 1000);
});

// ------------------------------------------------------------------ smoke
test('smoke keeps its probes\' series in typed arrays, counted with what the node holds, before the GPU is asked for', async () => {
  // (a probe over 100,000 frames in a box of 2 x 2 x 2 cells: its record and the grid fit these limits' values; the record
  // on the GPU, the array three.js keeps of it, read back, its series and the series in detail.smoke do not fit four times
  // them)
  const F = 100000, limits = { values: 4 * F + 8 * 8 + 64 };
  await refused(g => { g.smoke('s', [], { min: [0, 0, 0], max: [1, 1, 1], dx: 0.5, seconds: F / 10000, fps: 10000, iterations: 2, probes: [[0.5, 0.5, 0.5]] }); }, limits, /would hold/);
  // a plume as scenes give one, with a probe: as before
  const r = await cookedOrNoGpu(g => { g.smoke('plume', [], { min: [-1, 0, -1], max: [1, 2, 1], dx: 0.1, seconds: 0.2, sources: [{ at: [0, 0.2, 0], radius: 0.2, density: 1, temperature: 5 }], probes: [[0, 1, 0]] }); });
  assert.ok(okOrNoGpu(r), r);
});

// ------------------------------------------------------------------ strands
test('strands keep their record in a typed array, counted with what the node holds, before the GPU is asked for', async () => {
  // (one root recorded over 6,000 frames: 18,000 numbers, more than these limits' 10,000 values)
  const e = await refused(g => { g.strands('s', g.points('p', { positions: [[0, 0, 0]] }), { seconds: 100, fps: 60, record: true }); }, TIGHT, /would allocate/);
  assert.match(e.message, /record/, e.message);
  // a recorded sway as scenes give it: as before
  const r = await cookedOrNoGpu(g => { g.strands('sway', g.points('p', { positions: [[0, 0, 0], [0.3, 0, 0]] }), { level: 2, seconds: 1, fps: 30, record: true }); });
  assert.ok(okOrNoGpu(r), r);
});

test('strands hold their run to a work budget: node steps, counted before the GPU is asked for', () => {
  const W = L.WORK_LIMITS.strands, work = strandsOp.strandsWork;
  assert.ok(W > 0 && typeof work === 'function', 'WORK_LIMITS.strands and strandsWork');
  // ten times the largest real use: test/physics/strands.ts's sway (36 roots of 6 nodes, 840 frames, 2 substeps)
  const real = work(36 * 6, 840, 2).units;
  assert.ok(W >= 10 * real, `${W} holds ${real} ten times (${(W / real).toFixed(1)}x)`);
  // (2,000 roots of 64 nodes for an hour at 1,000 frames a second, 100 substeps each: 46 quadrillion node steps)
  const big = cookChild("g => { g.strands('s', g.grid('roots', { size: [10, 10], rows: 40, cols: 50 }), { nodes: 64, seconds: 3600, fps: 1000, substeps: 100 }); }");
  assert.equal(big.code, 'over_limit', JSON.stringify(big));
  assert.match(big.message, /WORK_LIMITS\.strands\b/, big.message);
  assert.match(big.message, /\d+ [a-z]+ x /, 'the product with its numbers');
  // the count is exact: a budget of exactly it passes its check (no GPU here: on to ask for one), a hair less fails
  const units = work(2 * 6, 60, 2).units, build = "g => { g.strands('s', g.points('p', { positions: [[0, 0, 0], [1, 0, 0]] }), { seconds: 1, fps: 60 }); }";
  assert.equal(cookChild(build, { limits: { work: units / W * (1 + 1e-9) } }).code, 'gpu_unavailable');
  assert.equal(cookChild(build, { limits: { work: units / W * (1 - 1e-6) } }).code, 'over_limit');
});
