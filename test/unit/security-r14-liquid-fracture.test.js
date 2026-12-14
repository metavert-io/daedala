// Security round 14 (liquid and fracture): liquid counted part of what a run holds after making it, or not at all, and had
// no bound on its time; fracture's given seeds were matched part by part and its rays undercharged; and both worked out
// volumes and centres about points far from them. Each test here failed before its fix (but the cases at the end of each,
// which show real settings work as before).
//
//   - liquid counts whitewater's pool in what a run holds (liquidValues) and in what one GPU buffer holds (liquidCapacity);
//     checks what the grid and the pool hold against the node's values before it makes its obstacles or fills a mesh;
//     fills a mesh only on the lattice inside the box (the jitter each site always had), with rays that reach past the
//     mesh's top however tall it is, never past what the GPU holds; and holds a run's work to a budget
//     (WORK_LIMITS.liquid: cell passes, liquidWork) before anything is made, a mesh's rays counted as they are cast;
//   - fracture sorts the seeds given into cells once (seedGrid): each part looks only at the seeds near it, each place
//     once, inside the mesh or not; each ray it casts is counted; its budget follows the cook's limits.work;
//   - fracture's volumes and centres are worked out about a point near what they measure: a piece far from the origin, or
//     from its part's first point, keeps its digits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { graph, cook, getGpu } from '../../src/index.js';
import { WORK_LIMITS } from '../../src/geo/limits.js';
import { rejectsWith, tempDir } from './helpers.js';

const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));
let gpuReason = null;
try { await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const name = () => `a${Math.random().toString(36).slice(2)}`;
const cookIt = (build, limits) => cook(graph(name(), build), { cacheDir: tempDir(), ...(limits ? { limits } : {}) });
async function refused(build, limits, pattern = /would/) {
  const e = await rejectsWith('over_limit', () => cookIt(build, limits));
  assert.match(e.message, pattern, e.message);
  return e;
}
// in a child with a time limit, a small heap and no GPU (before the fixes these ran for minutes or hours, or would have
// started a run of hours on the GPU): the error's code and message, how long the cook took, or 'stopped'
const cookChild = (build, { timeout = 60000, heap = 1024, limits = null } = {}) => {
  const r = spawnSync(process.execPath, [`--max-old-space-size=${heap}`, '--input-type=module', '-e', `import { graph, cook } from ${JSON.stringify(INDEX)};
let out = { code: 'cooked' };
const t = performance.now();
try { const r = await cook(graph('big', ${build}), { cacheDir: process.argv[1]${limits ? `, limits: ${JSON.stringify(limits)}` : ''} }); out.points = [...r.values.values()].at(-1)?.pointCount; } catch (e) { out = { code: e.code ?? String(e), message: e.message }; }
out.ms = performance.now() - t;
console.log(JSON.stringify(out));
process.exit(0);`, tempDir()], { encoding: 'utf8', timeout, env: { ...process.env, DAEDALA_NO_GPU: '1' } });
  if (r.status !== 0) return { code: `stopped (${r.signal ?? r.status})`, message: r.stderr.slice(-300) };
  return JSON.parse(r.stdout.trim().split('\n').pop());
};
// cooked, or the GPU is not here: what an op that runs on the GPU does with settings it takes
const cookedOrNoGpu = async (build, limits) => { try { await cookIt(build, limits); return 'cooked'; } catch (e) { return `${e.code}: ${e.message}`; } };
const okOrNoGpu = r => r === 'cooked' || r.startsWith('gpu_unavailable');

// ------------------------------------------------------------------ liquid: whitewater
test("liquid counts whitewater's pool in what a run holds and in what one GPU buffer holds, before anything is made", async () => {
  // (a 0.4 m box at dx 0.1 with its 4,096 particles fits in 1.05 million values; with a pool of 100,000 it does not. Before,
  // the pool was left out and the run went on to the GPU)
  const box = { min: [0, 0, 0], max: [0.4, 0.4, 0.4], dx: 0.1, seconds: 0.1, fills: [{ min: [0, 0, 0], max: [0.4, 0.1, 0.4] }] };
  await refused(g => { g.liquid('l', [], { ...box, whitewater: true, whitewaterOptions: { count: 100000 } }); }, { values: 1.05e6 }, /particles and grid/);
  // (eleven values a particle of the pool: position and velocity, kind, size, the merging's gas; vec4s, 16 bytes, a buffer)
  const { liquidValues, liquidCapacity } = await import('../../src/solvers/liquid.js');
  const run = { particles: 4096, nx: 4, ny: 4, nz: 4 };
  assert.equal(liquidValues({ ...run, whitewater: 100000 }) - liquidValues(run), 1100000);
  assert.equal(liquidCapacity(null).whitewater, 2 ** 27 / 16);
  // a run with whitewater as scenes give it: as before
  const r = await cookedOrNoGpu(g => { g.liquid('l', [], { ...box, whitewater: true }); }, { values: 1.05e6 });
  assert.ok(okOrNoGpu(r), r);
});

test('a whitewater pool past what one GPU buffer holds is refused before it is allocated', { skip: gpuReason ?? false, timeout: 120000 }, async () => {
  const { liquidCapacity } = await import('../../src/solvers/liquid.js');
  const cap = liquidCapacity((await getGpu()).device), rss0 = process.memoryUsage().rss;
  // (one more than a buffer holds, 16 bytes a particle of the pool: before, some 370 MB of arrays and two buffers past the
  // device's binding size were made)
  const e = await rejectsWith('too_big', () => cookIt(g => { g.liquid('l', [], { min: [0, 0, 0], max: [0.4, 0.4, 0.4], dx: 0.1, seconds: 0.05, fills: [{ min: [0, 0, 0], max: [0.4, 0.1, 0.4] }], whitewater: true, whitewaterOptions: { count: cap.bytes / 16 + 1 } }); }));
  assert.match(e.message, /whitewater/, e.message);
  assert.ok(process.memoryUsage().rss - rss0 < 250e6, 'nothing large was allocated');
});

// ------------------------------------------------------------------ liquid: counted before it is made
test("liquid checks what its grid holds before it makes its obstacles or fills a mesh", { timeout: 120000 }, async () => {
  // (a 1 m box at dx 0.05: its grid, 544,800 values, is more than these 160,000. Before, the mesh's fill came first and was
  // refused for its own array, 192,000 values for its particles)
  await refused(g => { g.liquid('l', [g.box('b', { size: [1, 1, 1], center: [0.5, 0.5, 0.5] })], { min: [0, 0, 0], max: [1, 1, 1], dx: 0.05 }); }, { values: 160000 }, /particles and grid/);
  // (a 2.4 m box at dx 0.01 round a block: 13.8 million cells, their grid some 900 million values, past the node's 268
  // million. Before, the block's solid cells were found, a ray cast from each, and their distances worked out (some 220 MB
  // in four arrays nothing counted) first)
  const r = cookChild("g => { g.liquid('l', [g.points('none', { positions: [] }), g.box('rock', { size: [1, 1, 1], center: [1.2, 0.5, 1.2] })], { min: [0, 0, 0], max: [2.4, 2.4, 2.4], dx: 0.01 }); }");
  assert.equal(r.code, 'over_limit', JSON.stringify(r));
  assert.match(r.message, /particles and grid/, r.message);
  assert.ok(r.ms < 1500, `refused after ${r.ms} ms`);
  // a block in a tank as scenes give it: as before
  const ok = await cookedOrNoGpu(g => { g.liquid('l', [g.points('none', { positions: [] }), g.box('rock', { size: [0.2, 0.3, 0.2], center: [0.5, 0.15, 0.3] })], { min: [0, 0, 0], max: [1, 0.6, 0.6], dx: 0.05, seconds: 0.05, fills: [{ min: [0, 0, 0], max: [0.3, 0.3, 0.6] }] }); });
  assert.ok(okOrNoGpu(ok), ok);
});

test("a mesh is filled only on the lattice inside the box, with rays past its top however tall it is", { timeout: 180000 }, async () => {
  // (a 100 m box of water for a 0.6 m box at 4 cm cells: before, its lattice of 125 billion sites was refused as too many to
  // test, though fewer than 20,000 of them are in the box)
  const r = await cookedOrNoGpu(g => { g.liquid('l', g.box('huge', { size: [100, 100, 100], center: [50, 50, 50] }), { min: [0, 0, 0], max: [0.6, 0.6, 0.4], dx: 0.04, seconds: 0 }); });
  assert.ok(okOrNoGpu(r), r);
  if (gpuReason) return;
  // (a column 3 km tall standing in a 0.4 m box: before, the rays stopped at a kilometre and found no surface above, so no
  // site was inside and nothing was filled; the same as a column 1 m tall, which the box cuts the same)
  const fill = async h => (await cookIt(g => { g.liquid('l', g.box('col', { size: [0.2, h, 0.2], center: [0.2, h / 2 + 0.1, 0.2] }), { min: [0, 0, 0], max: [0.4, 0.4, 0.4], dx: 0.05, seconds: 0 }); })).values.get('l');
  const tall = (await fill(3000)).pointCount, short = (await fill(1)).pointCount;
  assert.ok(short > 500 && Math.abs(tall - short) < 0.05 * short, `${tall} particles in the tall column's part of the box, ${short} in the short one's`);
});

test('a mesh fill stops at what the GPU holds', { skip: gpuReason ?? false, timeout: 180000 }, async () => {
  const { liquidCapacity } = await import('../../src/solvers/liquid.js');
  const cap = liquidCapacity((await getGpu()).device);
  // (a 1.6 m box at dx 0.02 filled from a mesh as large: 4.1 million particles, more than the 2.8 million one buffer holds.
  // Before, all of them were found and held first, then the run refused)
  const e = await rejectsWith('too_big', () => cookIt(g => { g.liquid('l', g.box('b', { size: [1.6, 1.6, 1.6], center: [0.8, 0.8, 0.8] }), { min: [0, 0, 0], max: [1.6, 1.6, 1.6], dx: 0.02, seconds: 0 }); }));
  assert.match(e.message, new RegExp(`Filling the first input makes more than ${cap.particles} particles`), e.message);
});

// ------------------------------------------------------------------ liquid: its time
test("liquid's run is held to a work budget before anything is made (WORK_LIMITS.liquid), and real runs are far within it", { timeout: 120000 }, async () => {
  // (an hour at 10,000 frames a second, a small box: 36 million frames, some 5 ms each; before, nothing bounded it and it
  // ran for days)
  const hour = cookChild("g => { g.liquid('l', [], { min: [0, 0, 0], max: [0.4, 0.4, 0.4], dx: 0.1, seconds: 3600, fps: 10000, fills: [{ min: [0, 0, 0], max: [0.4, 0.1, 0.4] }] }); }");
  assert.equal(hour.code, 'over_limit', JSON.stringify(hour));
  assert.match(hour.message, /would take .* cell passes .*WORK_LIMITS\.liquid/, hour.message);
  // (1.25 million cells at 500 pressure iterations for a minute at 60 frames a second: before, some fifty days at its fewest
  // substeps)
  const deep = cookChild("g => { g.liquid('l', [], { min: [0, 0, 0], max: [2, 2, 2.5], dx: 0.02, seconds: 60, fps: 60, iterations: 500, fills: [{ min: [0, 0, 0], max: [2, 0.2, 2.5] }] }); }");
  assert.equal(deep.code, 'over_limit', JSON.stringify(deep));
  // (the cook's own limits.work raises it: a run of about twice the budget passes the check, then finds no GPU here)
  const twice = "g => { g.liquid('l', [], { min: [0, 0, 0], max: [3.2, 1.6, 3.2], dx: 0.025, seconds: 200, fps: 60, substeps: 1, maxSubsteps: 4, fills: [{ min: [0, 0, 0], max: [0.4, 0.4, 0.4] }] }); }";
  assert.equal(cookChild(twice).code, 'over_limit');
  assert.equal(cookChild(twice, { limits: { work: 4 } }).code, 'gpu_unavailable');
  // the largest real run takes a tenth of it or less, its substeps counted as they are taken: liquid-lab's notch (its params'
  // defaults: 3,840 frames at 1.05 substeps a frame on average (measured), 59,280 cells, 514,642 particles, the sea measured
  // twenty times a second); and a Daedala-made scene at sea (448,875 cells, 1.5 million particles, 510 frames, whitewater
  // and a cache) fits even at the most substeps it lets a frame take, four
  const { liquidWork } = await import('../../src/ops/liquid.js');
  const notch = liquidWork({ cells: 59280, particles: 514642, frames: 3840, substeps: 1.05, iterations: 3, readParticles: 2, readGrid: 1281 });
  assert.ok(10 * notch.units <= WORK_LIMITS.liquid, notch.product);
  const sets = liquidWork({ cells: 448875, particles: 1.5e6, frames: 510, substeps: 4, iterations: 16, whitewater: 98192, readParticles: 85, readGrid: 171 });
  assert.ok(sets.units <= WORK_LIMITS.liquid, sets.product);
});

test("a mesh fill's rays are counted with the run's work", { skip: gpuReason ?? false, timeout: 120000 }, async () => {
  // (a ball filled at dx 0.1 casts some 3,500 rays, 512 cell passes each, more than these 800,000; before, uncounted)
  const ball = g => { g.liquid('l', g.sphere('s', { radius: 0.3, center: [0.5, 0.5, 0.5] }), { min: [0, 0, 0], max: [1, 1, 1], dx: 0.1, seconds: 0 }); };
  const e = await rejectsWith('over_limit', () => cookIt(ball, { work: 1e-6 }));
  assert.match(e.message, /liquid has taken more than .* cell passes/, e.message);
  // the same within the budget: as before
  assert.ok((await cookIt(ball)).values.get('l').pointCount > 100);
});

// ------------------------------------------------------------------ fracture: the seeds given
test("fracture sorts the seeds given once: each part looks only at the seeds near it, and one place is tested once", { timeout: 300000 }, async () => {
  // (5,000 small boxes, each a part, and 2.25 million seeds a kilometre above them: before, every part looked at every seed,
  // 11 billion looks, and the cut was refused for its work after some 50 s)
  const many = cookChild(`g => { const parts = g.generate('parts', { code: () => { const P = [], polys = []; for (let i = 0; i < 5000; i++) { const x = (i % 100) * 2, z = Math.floor(i / 100) * 2, b = P.length / 3; for (let k = 0; k < 8; k++) P.push(x + (k & 1) * 0.5, (k & 2) * 0.25, z + (k & 4) * 0.125); for (const f of [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]]) polys.push(f.map(v => v + b)); } return { P, polys }; } });
    const seeds = g.generate('seeds', { code: () => { const P = new Float32Array(1500 * 1500 * 3); for (let i = 0; i < 1500 * 1500; i++) { P[i * 3] = (i % 1500) * 0.1; P[i * 3 + 1] = 1000; P[i * 3 + 2] = Math.floor(i / 1500) * 0.1; } return { P }; } });
    g.fracture('cut', [parts, seeds], {}); }`, { timeout: 120000, heap: 2048 });
  assert.equal(many.code, 'cooked', JSON.stringify(many));
  assert.equal(many.points, 40000);
  // (200 L-shaped parts in one place, and 200,000 seeds given in their notch, inside their bounds but outside them: before,
  // each part tested every one of them with a ray, 40 million rays, some 9 s; now the place once a part, a fifth of a
  // second. Two seeds in the arms cut each part in two)
  const notch = cookChild(`g => { const parts = g.generate('ells', { code: () => { const o = [[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]], P = [], polys = []; for (let c = 0; c < 200; c++) { const b = P.length / 3; for (const z of [0, 1]) for (const [x, y] of o) P.push(x, y, z); polys.push([5, 4, 3, 2, 1, 0].map(v => v + b), [6, 7, 8, 9, 10, 11].map(v => v + b)); for (let i = 0; i < 6; i++) polys.push([i, (i + 1) % 6, (i + 1) % 6 + 6, i + 6].map(v => v + b)); } return { P, polys }; } });
    const seeds = g.generate('seeds', { code: () => { const P = [1.8, 0.5, 0.5, 0.5, 1.8, 0.5]; for (let i = 0; i < 200000; i++) P.push(1.5, 1.5, 0.5); return { P }; } });
    g.fracture('cut', [parts, seeds], {}); }`, { timeout: 20000, heap: 2048 });
  assert.equal(notch.code, 'cooked', JSON.stringify(notch));
  assert.ok(notch.points === 4000 && notch.ms < 3000, JSON.stringify(notch));
  const { seedGrid } = await import('../../src/ops/fracture.js');
  // (one place given many times, and others: each place once, the first of it, in the order given; the bounds inclusive)
  const Q = Float32Array.from([1, 1, 1, 0, 0, 0, 1, 1, 1, 2, 2, 2, 0, 0, 0, 1, 1, 1, 5, 5, 5, 1, 1, 1.0000001]);
  let work = 0;
  const grid = seedGrid(Q, Q.length / 3, undefined, k => { work += k; });
  assert.deepEqual(grid.within([0, 0, 0], [2, 2, 2]), [0, 1, 3, 7]);
  assert.deepEqual(grid.within([3, 3, 3], [9, 9, 9]), [6]);
  assert.deepEqual(grid.within([10, 10, 10], [11, 11, 11]), []);
  assert.ok(work > 0 && work < 1000, `${work} units counted`);
  // two seeds in a box: the cut as before
  const { values } = await cookIt(g => { g.fracture('halves', [g.box('cube', { size: [2, 2, 2] }), g.points('seeds', { positions: [[-0.5, 0.1, 0.2], [0.5, 0.1, 0.2], [0.5, 0.1, 0.2]] })], {}); });
  assert.equal(values.get('halves').detail.fracture.pieces, 2);
});

test('fracture counts each ray it casts, and its budget follows the cook\'s limits.work', { timeout: 120000 }, async () => {
  // (one part of 30 thin slabs stacked a hand apart, and 1,000 seeds between its two lowest: each seed's ray crosses 58 of
  // their faces before it leaves, 59 rays, 944,000 units at 16 a ray; before, each seed was counted as one ray, 16,000 in
  // all, and the cut went on)
  const stack = g => g.generate('stack', { code: () => {
    const P = [], polys = [], stone = [];
    for (let s = 0; s < 30; s++) { const b = P.length / 3; for (let k = 0; k < 8; k++) P.push(k & 1, s * 0.2 + (k & 2) * 0.025, (k & 4) / 4); for (const f of [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]]) { polys.push(f.map(v => v + b)); stone.push(0); } }
    return { P, polys, primAttribs: { stone: { type: 'i32', data: stone } } };
  } });
  const seeds = g => g.generate('seeds', { code: () => { const P = []; for (let i = 0; i < 1000; i++) P.push(0.1 + 0.8 * ((i * 0.618034) % 1), 0.12, 0.1 + 0.8 * ((i * 0.754878) % 1)); return { P }; } });
  // (the budget times 1e-4: 859,000 units)
  const e = await rejectsWith('over_limit', () => cookIt(g => { g.fracture('cut', [stack(g), seeds(g)], { by: 'stone' }); }, { work: 1e-4 }));
  assert.match(e.message, /fracture: more than 858993\.\d+ units of work/, e.message);
  // the same at the budget: as before, one piece (no seed inside the part)
  const { values } = await cookIt(g => { g.fracture('cut', [stack(g), seeds(g)], { by: 'stone' }); });
  assert.equal(values.get('cut').detail.fracture.pieces, 1);
});

// ------------------------------------------------------------------ fracture: volumes and centres
// a box of size s, turned (its corners on no grid): centred at `at`, or with end, from `at` along its turned x axis
const turned = ({ params: p }) => {
  const [a, b, c] = [17, 23, 31].map(d => d * Math.PI / 180);
  const R = ([x, y, z]) => { [y, z] = [y * Math.cos(a) - z * Math.sin(a), y * Math.sin(a) + z * Math.cos(a)]; [x, z] = [x * Math.cos(b) + z * Math.sin(b), -x * Math.sin(b) + z * Math.cos(b)]; [x, y] = [x * Math.cos(c) - y * Math.sin(c), x * Math.sin(c) + y * Math.cos(c)]; return [x, y, z]; };
  const P = [];
  for (let k = 0; k < 8; k++) P.push(...R([k & 1 ? p.s[0] / 2 : -p.s[0] / 2, k & 2 ? p.s[1] / 2 : -p.s[1] / 2, k & 4 ? p.s[2] / 2 : -p.s[2] / 2].map((v, q) => v + (p.end && !q ? p.s[0] / 2 : 0))).map((v, q) => v + p.at[q]));
  return { P, polys: [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]] };
};
test("fracture's volumes and centres are worked out about a point near what they measure", async () => {
  // each piece's centre against the mean of its corners (a little apart for a piece not symmetric, never metres)
  const centres = f => {
    const c = f.points.data('centre'), piece = f.prims.data('piece'), mean = new Map(), at = new Map();
    for (let p = 0; p < f.primCount; p++) for (let k = f.primStart[p]; k < f.primStart[p + 1]; k++) {
      const i = f.vertPoint[k], m = mean.get(piece[p]) ?? [0, 0, 0, 0];
      for (let q = 0; q < 3; q++) m[q] += f.P[i * 3 + q];
      m[3]++; mean.set(piece[p], m); at.set(piece[p], [c[i * 3], c[i * 3 + 1], c[i * 3 + 2]]);
    }
    return Math.max(...[...mean].map(([k, m]) => Math.max(...[0, 1, 2].map(q => Math.abs(at.get(k)[q] - m[q] / m[3])))));
  };
  // (a 3 x 2 x 1 m box, turned, 100 km out, cut in two and whole: before, each piece's centre was a sum about the origin,
  // each term some 1e15, and was hundreds of metres off)
  const far = 1e5, box = g => g.once('b', () => g.generate('b', { params: { s: [3, 2, 1], at: [far, far, far] }, code: turned }));
  const { values } = await cookIt(g => { g.fracture('two', [box(g), g.points('s', { positions: [[far - 0.3, far, far], [far + 0.3, far, far]] })], {}); g.fracture('one', box(g), { count: 1 }); });
  assert.equal(values.get('two').detail.fracture.pieces, 2);
  for (const n of ['two', 'one']) assert.ok(centres(values.get(n)) < 0.5, `${n}: a centre ${centres(values.get(n))} m from its corners' mean`);
  // (a rod 20 km long and 10 cm square, turned, whole and cut near its far end: its volume and its pieces' were sums about
  // its first corner, 20 km from the far end, and agreed only to a few parts in ten million)
  const rod = g => g.once('r', () => g.generate('r', { params: { s: [20000, 0.1, 0.1], at: [0, 0, 0], end: true }, code: turned }));
  const [a, b, c] = [17, 23, 31].map(d => d * Math.PI / 180);
  const R = ([x, y, z]) => { [y, z] = [y * Math.cos(a) - z * Math.sin(a), y * Math.sin(a) + z * Math.cos(a)]; [x, z] = [x * Math.cos(b) + z * Math.sin(b), -x * Math.sin(b) + z * Math.cos(b)]; [x, y] = [x * Math.cos(c) - y * Math.sin(c), x * Math.sin(c) + y * Math.cos(c)]; return [x, y, z]; };
  const { values: v2 } = await cookIt(g => { g.fracture('whole', rod(g), { count: 1 }); g.fracture('cut', [rod(g), g.points('s', { positions: [R([19990, 0, 0]), R([19996, 0, 0])] })], {}); });
  for (const n of ['whole', 'cut']) {
    const d = v2.get(n).detail.fracture;
    assert.ok(Math.abs(d.piecesVolume - d.volume) < 1e-10 * d.volume, `${n}: pieces ${d.piecesVolume} m^3, the rod ${d.volume}`);
  }
  assert.equal(v2.get('cut').detail.fracture.pieces, 2);
});
