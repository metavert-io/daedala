// Security round 13 (ops): ops that still allocated from their settings or inputs before checking what they would make, or
// ran a loop a setting could make endless. Each test here failed before its fix (but the cases at the end of each, which
// show real settings work as before).
//
//   - wind counts the volume it writes at dx up the column (resampled from dy) as well as the box it solves: at most the
//     same 24 million cells, and both held to the node's limits, before anything is made or the GPU is asked for;
//   - cables count every cable's nodes (the drawn points, or segments + 1) before any is made: to the node's limits and,
//     since they are built in plain arrays, to the builder's;
//   - strands count their nodes (each root's chain) before anything is made or the GPU is asked for;
//   - shallow picks at most as many substeps a frame as a person may give (100,000), and settles the GPU as the substeps
//     add up, not only every 30 frames; the field it comes out with is held to the node's limits before the run;
//   - sdf and smoke hold the volume they make to the node's limits before they allocate it (and smoke the probes' record,
//     every probe every frame, on the GPU and in the result).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { graph, cook } from '../../src/index.js';
import { rejectsWith, tempDir } from './helpers.js';

const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));
// limits far below the settings' maxima: an op that allocates before it checks says "has" or "holds" after the fact (or,
// with no GPU here, that the GPU is not there); one that checks first says "would make"
const TIGHT = { points: 1000, prims: 1000, vertices: 4000, values: 10000, chars: 10000 };
const name = () => `t${Math.random().toString(36).slice(2)}`;
const cookIt = (build, limits) => cook(graph(name(), build), { cacheDir: tempDir(), ...(limits ? { limits } : {}) });
async function refusedBeforeMaking(build, what, limits = TIGHT) {
  const e = await rejectsWith('over_limit', () => cookIt(build, limits));
  assert.match(e.message, /would make/, `${what}: ${e.message}`);
  return e;
}
// in a child with a time limit, a small heap and no GPU (before the fix each of these filled plain arrays until memory ran
// out, or asked the GPU for more than it has, or for billions of dispatches): the error's code and message, or 'stopped'
const cookChild = (build, { timeout = 60000, heap = 384 } = {}) => {
  const r = spawnSync(process.execPath, [`--max-old-space-size=${heap}`, '--input-type=module', '-e', `import { graph, cook } from ${JSON.stringify(INDEX)};
let out = { code: 'cooked' };
try { await cook(graph('big', ${build}), { cacheDir: process.argv[1] }); } catch (e) { out = { code: e.code ?? String(e), message: e.message }; }
console.log(JSON.stringify(out));`, tempDir()], { encoding: 'utf8', timeout, env: { ...process.env, DAEDALA_NO_GPU: '1' } });
  if (r.status !== 0) return { code: `stopped (${r.signal ?? r.status})`, message: r.stderr.slice(-200) };
  return JSON.parse(r.stdout.trim().split('\n').pop());
};
// cooked, or the GPU is not here: what an op that runs on the GPU does with settings it takes
const cookedOrNoGpu = async build => { try { await cookIt(build); return 'cooked'; } catch (e) { return `${e.code}: ${e.message}`; } };
const okOrNoGpu = r => r === 'cooked' || r.startsWith('gpu_unavailable');

// ------------------------------------------------------------------ wind
test('wind counts the volume it writes at dx (resampled up the column from dy) before anything is made or the GPU is asked for', async () => {
  // (a 100 m field at dx 0.25 m and dy 5 km: a box of 400 x 8 x 400 cells, within its 24 million; the volume at dx up the
  // column, 400 x 160,000 x 400, is 25.6 billion cells, four layers of them: some 400 GB)
  const e = await rejectsWith('too_big', () => cookIt(g => { g.wind('w', g.heightfield('h', { size: [100, 100], dx: 1 }), { dx: 0.25, dy: 5000 }); }));
  assert.match(e.message, /volume/, e.message);
  // the box and the volume, held to the node's limits before anything is made
  await refusedBeforeMaking(g => { g.wind('w', g.heightfield('h', { size: [64, 64], dx: 4 }), {}); }, 'wind');
  // a field as scenes give it, the wind's cells chosen for it, finer near the ground, or coarser up the column: as before
  for (const settings of [{ speed: 10 }, { dx: 8, dy: 4 }, { dx: 8, dy: 16 }]) {
    const r = await cookedOrNoGpu(g => { g.wind('w', g.heightfield('hill', { size: [256, 256], dx: 4, layers: { height: '40 * exp(-(x * x + z * z) / 2000)' } }), settings); });
    assert.ok(okOrNoGpu(r), `${JSON.stringify(settings)}: ${r}`);
  }
});

// ------------------------------------------------------------------ cables
const wires = (n, len = 10) => `g.generate('l', { code: () => { const P = [], polys = []; for (let i = 0; i < ${n}; i++) { P.push(i, 10, 0, i, 10, ${len}); polys.push([2 * i, 2 * i + 1]); } return { P, polys, closed: false }; } })`;
test('cables count every cable\'s nodes before any is made: a thousand cables cut into 100,000 segments each', { timeout: 120000 }, async () => {
  // (a hundred million nodes, pushed into plain arrays three numbers at a time)
  const r = cookChild(`g => { g.cables('c', ${wires(1000)}, { segments: 100000, seconds: 0 }); }`);
  assert.equal(r.code, 'over_limit', JSON.stringify(r));
  assert.match(r.message, /would make/);
  // (ten cables of 201 nodes: more points than the node may have; before, counted only after the run, and only its frames)
  await refusedBeforeMaking(g => { g.cables('c', g.generate('l', { code: () => { const P = [], polys = []; for (let i = 0; i < 10; i++) { P.push(i, 10, 0, i, 10, 10); polys.push([2 * i, 2 * i + 1]); } return { P, polys, closed: false }; } }), { segments: 200, seconds: 0 }); }, 'cables');
  // cables as scenes give them: as before
  const { values } = await cookIt(g => {
    const anchors = g.generate('a', { code: () => ({ P: [0, 10, 0, 12, 9, 0, 0, 8, 5, 12, 7, 5], polys: [[0, 1], [2, 3]], closed: false }) });
    g.cables('wires', anchors, { segments: 30, slack: 0.04, wind: [3, 0, 1], drag: 0.8, gust: 0.5, seconds: 1, bakeFps: 30 });
  });
  const c = values.get('wires');
  assert.deepEqual([c.pointCount, c.primCount, c.frames.times.length], [62, 2, 31]);
});

// ------------------------------------------------------------------ strands
test('strands count their nodes before anything is made or the GPU is asked for', async () => {
  // (360,000 roots of 64 nodes: 23 million nodes, more than the 16.7 million points a node may have)
  const e = await rejectsWith('over_limit', () => cookIt(g => { g.strands('s', g.grid('roots', { size: [100, 100], rows: 600, cols: 600 }), { nodes: 64 }); }));
  assert.match(e.message, /would make/, e.message);
  // (2,000 roots of 6 nodes, within the default limits, not within these)
  await refusedBeforeMaking(g => { g.strands('s', g.grid('roots', { size: [10, 10], rows: 40, cols: 50 }), {}); }, 'strands');
  // a bed of weed as scenes give it: as before
  const r = await cookedOrNoGpu(g => { g.strands('weed', g.grid('roots', { size: [2, 2], rows: 6, cols: 6 }), { level: 0.4, flow: [0.3, 0, 0], buoyancy: 3, seconds: 0.5 }); });
  assert.ok(okOrNoGpu(r), r);
});

// ------------------------------------------------------------------ shallow
test('shallow picks at most as many substeps a frame as a person may give, and holds the field it makes to the node\'s limits first', { timeout: 120000 }, async () => {
  // (cells of 0.1 mm on a slope that falls a thousand kilometres: billions of substeps a frame, each a GPU dispatch)
  const r = cookChild("g => { g.shallow('w', g.heightfield('h', { size: [0.001, 0.001], dx: 1e-4, layers: { height: 'x * 1e9', water: '0.01' } }), { seconds: 1 }); }");
  assert.equal(r.code, 'too_big', JSON.stringify(r));
  assert.match(r.message, /substeps/, r.message);
  // (a 50 x 50 field gains u, v and speed: 12,500 values, more than these limits)
  await refusedBeforeMaking(g => { g.shallow('w', g.heightfield('h', { size: [5, 5], dx: 0.1, layers: { height: '0', water: '0.1' } }), { seconds: 0.1 }); }, 'shallow');
  // a dam break as scenes give it, substeps chosen or given: as before
  for (const settings of [{ seconds: 0.2 }, { seconds: 0.2, substeps: 16 }]) {
    const res = await cookedOrNoGpu(g => { g.shallow('flood', g.heightfield('lake', { size: [4, 1], dx: 0.05, layers: { height: '0', water: 'x < 0' } }), settings); });
    assert.ok(okOrNoGpu(res), `${JSON.stringify(settings)}: ${res}`);
  }
});

// ------------------------------------------------------------------ sdf
test('sdf holds the volume it makes to the node\'s limits before it allocates it', async () => {
  // (a box of 30 x 30 x 30 cells: 27,000 values)
  await refusedBeforeMaking(g => { g.sdf('v', g.box('b', { size: [1, 1, 1] }), { dx: 0.1, box: [[-1.5, -1.5, -1.5], [1.5, 1.5, 1.5]] }); }, 'sdf');
  // a rock's volume as scenes make one: as before
  const { values } = await cookIt(g => { g.sdf('v', g.sphere('s', { radius: 1, rows: 16, cols: 32 }), { dx: 0.25 }); });
  assert.ok(values.get('v').fields.get('sdf').count > 500);
});

// ------------------------------------------------------------------ smoke
test('smoke holds its grid, and the probes\' record of every frame, to the node\'s limits before anything is made or the GPU is asked for', async () => {
  // (a box of 30 x 30 x 30 cells: some eight layers of 27,000)
  await refusedBeforeMaking(g => { g.smoke('s', [], { min: [0, 0, 0], max: [3, 3, 3], dx: 0.1, seconds: 0.1 }); }, 'smoke');
  // (256 probes recorded every frame of an hour at 10,000 frames a second: 37 billion numbers on the GPU)
  const probes = Array.from({ length: 256 }, (_, i) => [0.1 + (i % 16) * 0.05, 0.5, 0.1 + Math.floor(i / 16) * 0.05]);
  const e = await rejectsWith('over_limit', () => cookIt(g => { g.smoke('s', [], { min: [0, 0, 0], max: [1, 1, 1], dx: 0.25, seconds: 3600, fps: 10000, probes }); }));
  assert.match(e.message, /would make/, e.message);
  // a plume as scenes give one, with a probe: as before
  const r = await cookedOrNoGpu(g => { g.smoke('plume', [], { min: [-1, 0, -1], max: [1, 2, 1], dx: 0.1, seconds: 0.2, sources: [{ at: [0, 0.2, 0], radius: 0.2, density: 1, temperature: 5 }], probes: [[0, 1, 0]] }); });
  assert.ok(okOrNoGpu(r), r);
});
