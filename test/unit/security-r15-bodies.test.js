// Security round 15 (bodies): the solvers of ropes, cables and sand, and the ops that start them (cables, rope, mpm), the
// kernel op's GPU buffers and export's morph targets, allocated what their settings asked for with nothing counting it
// first. Each now counts what it is about to hold against the node's limits (its output with
// plannedFits; its own arrays and its solvers' and the GPU's with ctx.reserve) before any of it is made or the GPU is asked
// for. Each test here failed before its fix (but the cases showing real settings work as before).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { graph, cook } from '../../src/index.js';
import { rejectsWith, tempDir, workInTemp } from './helpers.js';

// (export writes its file in a temporary folder: from the folder holding them, project/outdir.js)
workInTemp();

// limits far below the settings' maxima: an op that allocates before it counts runs on (or says the GPU is not there, or
// says "has" or "holds" after the fact); one that counts first says "would"
const TIGHT = { points: 1000, prims: 1000, vertices: 4000, values: 10000, chars: 10000 };
const name = () => `t${Math.random().toString(36).slice(2)}`;
const cookIt = (build, limits) => cook(graph(name(), build), { cacheDir: tempDir(), ...(limits ? { limits } : {}) });
async function refusedFirst(build, what, limits = TIGHT) {
  const e = await rejectsWith('over_limit', () => cookIt(build, limits));
  assert.match(e.message, /would/, `${what}: ${e.message}`);
  return e;
}
// cooked, or the GPU is not here: what an op that runs on the GPU does with settings it takes
const cookedOrNoGpu = async (build, limits) => { try { await cookIt(build, limits); return 'cooked'; } catch (e) { return `${e.code}: ${e.message}`; } };
const okOrNoGpu = r => r === 'cooked' || r.startsWith('gpu_unavailable');

// ------------------------------------------------------------------ cables
test("cables count the nodes as they are built and the solver's arrays, not only the output, before a node is made", async () => {
  // (one cable of 900 nodes: its output, 7 values a node, fits these limits; the nodes as they are built and the solver's
  // arrays, some 60 values a node, do not)
  const e = await refusedFirst(g => { g.cables('c', g.line('l', { from: [0, 1, 0], to: [10, 1, 0] }), { segments: 899, seconds: 0.05 }); }, 'cables');
  assert.match(e.message, /cables solver|cables' nodes/, e.message);
  // the catenary of test/physics/cables.ts, shorter: as before
  const { values } = await cookIt(g => { g.cables('chain', g.line('span', { from: [-5, 10, 0], to: [5, 10, 0] }), { segments: 80, slack: 0.2, damping: 2, seconds: 1, substeps: 60, iterations: 10, bakeFps: 30 }); });
  const chain = values.get('chain');
  assert.equal(chain.pointCount, 81);
  assert.equal(chain.frames.times.length, 31);
  assert.ok(chain.detail.cables.maxStretch < 1e-3, JSON.stringify(chain.detail.cables));
});

// ------------------------------------------------------------------ rope
test("rope counts its arrays, each line's cables, the air at each node and the ground's plane cache before the rope is made", async () => {
  // (a line 300 m long at a segment of 0.5 m: 601 nodes, their 15 values each fit these limits; the rope's own, about 90
  // values a node, do not)
  const line = g => g.line('l', { from: [0, 10, 0], to: [300, 10, 0] });
  const e = await refusedFirst(g => { g.rope('r', line(g), { seconds: 0.1 }); }, 'rope');
  assert.match(e.message, /the rope's/, e.message);
  // (at these limits the rope fits on its own; on a ground, with its plane cache (18 values a node), it does not)
  const ground = g => g.heightfield('h', { size: [320, 20], dx: 10, layers: { height: '0' } });
  const limits = { ...TIGHT, values: 15000 };
  const g2 = await refusedFirst(g => { g.rope('r', [line(g), ground(g)], { seconds: 0.1 }); }, 'rope on a ground', limits);
  assert.match(g2.message, /plane cache/, g2.message);
  await cookIt(g => { g.rope('r', line(g), { seconds: 0.1 }); }, limits);
  // a fixed line as Icefall settles its route's lines (seconds 6, damping 1.5, segment 0.5), shorter, on a ground: as before
  const { values } = await cookIt(g => { g.rope('ropes', [g.line('fixed', { from: [0, 12, 0], to: [40, 4, 6] }), ground(g)], { seconds: 2, damping: 1.5, segment: 0.5 }); });
  const r = values.get('ropes');
  assert.equal(r.detail.rope.lines, 1);
  assert.ok(r.detail.rope.peakTension > 0 && r.detail.rope.peakTension < r.detail.rope.limit, JSON.stringify(r.detail.rope));
});

// ------------------------------------------------------------------ mpm: both copies of the solver's buffers
test("mpm counts both copies of the solver's buffers (the GPU's and the array three.js keeps of each) before the GPU is asked for", async () => {
  // (512 particles in a grid of 15 x 15 x 15: one copy of the solver's buffers fits these limits with the rest, both do not)
  const limits = { ...TIGHT, values: 20000 };
  const block = g => g.fill('block', { shape: 'box', center: [0, 0.3, 0], size: [0.4, 0.4, 0.4], spacing: 0.05, material: 'sand', seed: 1 });
  const e = await refusedFirst(g => { g.mpm('m', block(g), { min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5], dx: 0.1, seconds: 0.1, substeps: 20, bakeFps: 0 }); }, 'mpm', limits);
  assert.match(e.message, /three\.js keeps/, e.message);
  // free fall as test/physics/free-fall.ts drops it: as before
  const r = await cookedOrNoGpu(g => { g.mpm('fall', g.fill('b', { shape: 'box', center: [0, 3, 0], size: [0.4, 0.4, 0.4], spacing: 0.05, material: 'water', seed: 2 }), { min: [-1, 0, -1], max: [1, 4, 1], dx: 0.1, seconds: 0.3, fps: 60, substeps: 16, bakeFps: 0 }); });
  assert.ok(okOrNoGpu(r), r);
});

// ------------------------------------------------------------------ kernel
test("kernel counts every bound attribute's copy and GPU buffer, the read-back and the attributes it adds, before the GPU is asked for", async () => {
  const grid = g => g.grid('g', { size: [1, 1], rows: 10, cols: 10 });
  // (a read listed 60 times: a copy and a GPU buffer of four values a point each time)
  const e1 = await refusedFirst(g => { g.kernel('k', grid(g), { reads: Array(60).fill('P'), code: () => {} }); }, 'kernel reads');
  assert.match(e1.message, /'P' on the GPU/, e1.message);
  // (30 attributes of four values a point added: more than the node may have)
  const writes = Object.fromEntries(Array.from({ length: 30 }, (_, k) => [`a${k}`, 'f32x4']));
  const e2 = await refusedFirst(g => { g.kernel('k', grid(g), { writes, code: () => {} }); }, 'kernel writes');
  assert.match(e2.message, /kernel \(/, e2.message);
  // the wave of the kernel's example: as before
  const r = await cookedOrNoGpu(g => { g.kernel('wave', grid(g), { reads: ['P'], writes: { h: 'f32' }, uniforms: { k: 2 }, code: (T, a) => { a.h.assign(T.sin(a.P.x.mul(a.u.k)).mul(0.3)); } }); });
  assert.ok(okOrNoGpu(r), r);
});

// ------------------------------------------------------------------ export: morph targets
const strip = g => g.generate('strip', { code: () => {
  const P = [], polys = [], lift = [];
  for (let k = 0; k <= 8; k++) { const z = k / 4; for (const x of [-0.1, 0.1]) { P.push(x, 0, z); lift.push(0, 0.5 * Math.max(0, z - 1), 0); } if (k) polys.push([(k - 1) * 2, (k - 1) * 2 + 1, k * 2 + 1, k * 2]); }
  return { P, polys, attribs: { lift: { type: 'f32x3', data: lift }, N: { type: 'f32x3', data: P.map((_, i) => (i % 3 === 1 ? 1 : 0)) } }, primAttribs: { part: { type: 'str', data: polys.map(() => 'worm') } } };
} });
test('export counts its morph targets, their normals and the copies the file takes, before it makes them', async () => {
  // (200 targets all reading one attribute of offsets: each 6 values a point with its normals' change, and twice more in the
  // file; the strip's 18 points fit these limits, its targets do not)
  const morphs = Object.fromEntries(Array.from({ length: 200 }, (_, k) => [`t${k}`, 'lift']));
  const e = await refusedFirst(g => { g.export('out', strip(g), { file: join(tempDir(), 'm.glb'), parts: 'part', morphs }); }, 'export morphs');
  assert.match(e.message, /morph target/, e.message);
  // one target, as a rig gives it: as before
  const file = join(tempDir(), 'one.glb');
  const { values } = await cookIt(g => { g.export('out', strip(g), { file, parts: 'part', morphs: { lift: 'lift' } }); });
  assert.deepEqual(values.get('out').detail.export.morphs, ['lift']);
});
