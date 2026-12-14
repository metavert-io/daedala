// The machine op: a small machine cooked in a graph reports its stages in order with their times and its measures; written
// out, its tracks and machine.json load back; without a GPU a liquid region's stand-in loads its vessel and ramps its
// measure; cloth pinned to a body hangs its weight on it, and pleated cloth hangs gathered; settings it does not know are
// errors.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { graph, cook } from '../../src/index.js';
import { loadTracks } from '../../src/tracks/player.js';
import { tempDir, rejectsWith } from './helpers.js';

const g0 = 9.81;
const run = async settings => (await cook(graph('t', g => g.machine('run', [], settings)), { cacheDir: tempDir() })).values.get('run');
const near = (a, b, rel, what) => assert.ok(Math.abs(a - b) <= rel * Math.abs(b), `${what}: ${a} vs ${b}`);
// a graph with no scene file writes inside the working folder (its project): these tests run in a folder of their own
async function inDir(dir, fn) { const prev = process.cwd(); process.chdir(dir); try { return await fn(); } finally { process.chdir(prev); } }
const loadDir = dir => loadTracks({ load: async f => { const b = readFileSync(join(dir, f)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); } });

// a ball let go above the long arm of a lever on a bench: it lands, the lever tips
const lever = extra => ({ seconds: 1.5, rate: 960, events: { hit: 1e-4 }, bodies: [
  { name: 'bench', kind: 'fixed', at: [0, -0.05, 0], shapes: [{ box: [0.5, 0.05, 0.2] }] },
  { name: 'arm', at: [0, 0.1, 0], shapes: [{ box: [0.2, 0.005, 0.02] }], material: 'birch', canSleep: false },
  { name: 'ball', kind: 'fixed', at: [0.15, 0.3, 0], shapes: [{ sphere: 0.015 }], material: 'steel', ccd: true }],
  joints: [{ name: 'pivot', a: 'arm', axis: [0, 0, 1], limits: [-25, 25] }],
  rules: [{ name: 'let_go', when: { at: 0.2 }, do: [{ release: 'ball' }] }],
  stages: [
    { name: 'drop', when: { rule: 'let_go' }, done: { hit: ['ball', 'arm'] }, caption: 'The ball falls' },
    { name: 'tip', when: { angle: ['pivot', '<', -2] }, done: { angle: ['pivot', '<', -20] } }],
  measures: [{ name: 'tilt', kind: 'angle', of: 'pivot' }, { name: 'drop', kind: 'height', of: 'ball' }], ...extra });

test('a small machine in a graph: stages in order, their times, measures, a point per part', async () => {
  const out = await run(lever());
  const d = out.detail.machine;
  assert.equal(d.stages.drop.ok, 1); assert.equal(d.stages.tip.ok, 1);
  near(d.stages.drop.t, 0.2, 0.01, 'the rule fired at 0.2 s');
  assert.ok(d.stages.tip.t > d.stages.drop.t && d.stages.tip.done > d.stages.tip.t, JSON.stringify(d.stages));
  assert.deepEqual([d.sequence.ordered, d.sequence.complete, d.sequence.firstFailed], [1, 1, '']);
  assert.ok(d.measures.tilt.min < -20 && d.measures.tilt.min >= -25.5, `tipped to ${d.measures.tilt.min} degrees (its limit -25)`);
  assert.ok(d.measures.drop.final < 0.2, JSON.stringify(d.measures.drop));
  const names = out.points.data('name');
  assert.deepEqual([...names].sort(), ['arm', 'ball', 'bench']);
});

test('written out: tracks and machine.json that load back', async () => {
  const dir = tempDir();
  const out = await inDir(dir, () => run(lever({ out: 'run', fps: 60 })));
  for (const f of ['tracks/tracks.json', 'tracks/tracks.bin', 'machine.json']) assert.ok(existsSync(join(dir, 'run', f)), f);
  assert.equal(out.detail.machine.out.dir, join(dir, 'run'));
  const doc = JSON.parse(readFileSync(join(dir, 'run', 'machine.json'), 'utf8'));
  assert.equal(doc.format, 'daedala-machine'); assert.equal(doc.fps, 60); assert.equal(doc.frames, 91);
  assert.deepEqual(doc.bodies.map(b => b.name), ['bench', 'arm', 'ball']);
  assert.equal(doc.stages.find(s => s.name === 'drop').caption, 'The ball falls', 'a stage keeps what the page wants');
  assert.ok(doc.hits.some(h => (h.a === 'ball' && h.b === 'arm') || (h.a === 'arm' && h.b === 'ball')));
  const T = await loadDir(join(dir, 'run', 'tracks'));
  assert.equal(T.frames, 91); assert.ok(T.parts.includes('ball'));
  // the ball hangs where it starts until it is let go, then falls
  near(T.pose('ball', 0.1).p[1], 0.3, 1e-4, 'held');
  assert.ok(T.pose('ball', 1.4).p[1] < 0.2, `fallen to ${T.pose('ball', 1.4).p[1]}`);
  assert.equal(T.moving('bench', 1), false);
});

test('couple: false runs a liquid region\'s stand-in: it loads the vessel and ramps the measure, no GPU', async () => {
  // a balance: a beam on a pivot with a pan at either end; a rule starts the water into the right-hand one at 0.2 s
  const d = (await run({ seconds: 1.2, couple: false, bodies: [
    { name: 'beam', at: [0, 0.2, 0], shapes: [{ box: [0.15, 0.005, 0.02] }, { box: [0.03, 0.002, 0.03], at: [0.12, 0.007, 0], name: 'cup' }, { box: [0.03, 0.002, 0.03], at: [-0.12, 0.007, 0] }], canSleep: false }],
    joints: [{ name: 'pivot', a: 'beam', axis: [0, 0, 1], limits: [-15, 15] }],
    rules: [{ name: 'pour', when: { at: 0.2 }, do: [{ start: 'water' }] }],
    liquids: [{ name: 'water', min: [0, 0.2, -0.05], max: [0.2, 0.4, 0.05], walls: ['beam'], measures: [{ name: 'held', body: 'beam', box: [[0.09, 0, -0.03], [0.15, 0.05, 0.03]] }],
      standin: [{ load: { body: 'beam', mass: 0.2, over: 0.4, at: [0.12, 0.21, 0] } }, { measure: ['held', 0.2, 0.4] }] }],
    stages: [{ name: 'fills', when: { started: 'water' }, done: { measure: ['held', '>', 0.15] } }, { name: 'tips', when: { angle: ['pivot', '<', -5] } }] })).detail.machine;
  assert.equal(d.regions.water.state, 'standin'); near(d.regions.water.start, 0.2, 0.02, 'started by the rule');
  assert.equal(d.stages.fills.ok, 1);
  // the measure reaches 0.15 of 0.2 three quarters of the way through its 0.4 s ramp
  near(d.stages.fills.done, 0.2 + 0.75 * 0.4, 0.05, 'filled');
  assert.equal(d.stages.tips.ok, 1, `the load tips the beam: ${JSON.stringify(d.stages.tips)}`);
  assert.ok(d.stages.tips.t > 0.2, 'not before the water starts');
});

test('cloth pinned to a body hangs its weight on it; pleated cloth hangs gathered', async () => {
  const dir = tempDir();
  const hung = pleats => run({ seconds: 3, bodies: [{ name: 'rod', at: [0, 0.5, 0], mass: 0.1, shapes: [{ box: [0.22, 0.005, 0.005] }], canSleep: false, rotations: [false, false, false] }],
    ropes: [{ name: 'r', ends: [{ body: 'rod', at: [0, 0.505, 0] }, { world: [0, 0.8, 0] }] }],
    measures: [{ name: 'pull', kind: 'tension', of: 'r' }],
    cloths: [{ name: 'sheet', size: [0.4, 0.3], cells: [16, 12], at: [-0.2, 0.495, 0], pins: [{ edge: 'top', body: 'rod' }], damping: 1, ...(pleats ? { pleats: { depth: 0.01, width: 0.1 } } : {}) }],
    out: pleats ? 'pleated' : 'flat' });
  const flat = (await inDir(dir, () => hung(false))).detail.machine, pleated = (await inDir(dir, () => hung(true))).detail.machine;
  // the rope holds the rod and the sheet hanging from it: 0.1 kg, and 0.4 x 0.3 m of 0.15 kg/m^2
  near(flat.measures.pull.final, (0.1 + 0.4 * 0.3 * 0.15) * g0, 0.01, 'rope tension');
  assert.equal(flat.cloths.sheet.points, 17 * 13); assert.ok(flat.cloths.sheet.stretch < 0.02);
  // pleated, there is more cloth in the same width (each 0.025 m across is sqrt(0.025^2 + 0.01^2) of cloth)
  near(pleated.measures.pull.final, (0.1 + 0.4 * Math.sqrt(1 + 0.16) * 0.3 * 0.15) * g0, 0.01, 'rope tension, pleated');
  const spread = async name => { const T = await loadDir(join(dir, name, 'tracks')), p = T.pointsAt('cloth:sheet', T.duration); let lo = Infinity, hi = -Infinity; for (let i = 2; i < p.length; i += 3) { lo = Math.min(lo, p[i]); hi = Math.max(hi, p[i]); } return hi - lo; };
  assert.ok(await spread('flat') < 0.002, 'the flat sheet hangs flat');
  assert.ok(await spread('pleated') > 0.015, 'the pleated one keeps its folds');
});

test('a setting the machine does not know is an error', async () => {
  await rejectsWith('unknown_setting', () => graph('t', g => g.machine('run', [], { second: 3, bodies: [] })));
});

// A coupled liquid region (needs WebGPU): water in a tank; `keep` boxes say where it belongs, and the report gives the share
// outside them all, at its worst and at the end; a measure gives the share of all the water it holds.
let gpuReason = null;
try { const { getGpu } = await import('../../src/index.js'); await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
test('keep and a measure\'s fraction: water in a tank is all where it belongs, and none in a box beside it', { skip: gpuReason ?? false }, async () => {
  // (walls two cells thick: water leaks through one)
  const tank = [{ box: [0.076, 0.008, 0.076], at: [0, -0.008, 0] }, { box: [0.008, 0.05, 0.076], at: [-0.068, 0.05, 0] }, { box: [0.008, 0.05, 0.076], at: [0.068, 0.05, 0] }, { box: [0.06, 0.05, 0.008], at: [0, 0.05, -0.068] }, { box: [0.06, 0.05, 0.008], at: [0, 0.05, 0.068] }];
  const region = keep => ({ name: 'w', min: [-0.1, -0.02, -0.1], max: [0.1, 0.12, 0.1], dx: 0.008, seconds: 0.4, walls: ['tank'], fill: [{ body: 'tank', box: [[-0.05, 0.002, -0.05], [0.05, 0.04, 0.05]] }], keep, measures: [{ name: 'held', body: 'tank', box: [[-0.06, 0, -0.06], [0.06, 0.1, 0.06]] }] });
  const machine = keep => ({ seconds: 0.5, rate: 240, fps: 30, bodies: [{ name: 'tank', kind: 'fixed', at: [0, 0.01, 0], shapes: tank }], liquids: [region(keep)], rules: [{ name: 'go', when: { at: 0.02 }, do: [{ start: 'w' }] }] });
  const inTank = (await run(machine([{ body: 'tank', box: [[-0.068, -0.008, -0.068], [0.068, 0.1, 0.068]] }]))).detail.machine;
  assert.ok(inTank.regions.w.outsideMax <= 0.01, JSON.stringify(inTank.regions.w));
  assert.ok(inTank.measures.held.fraction > 0.98, JSON.stringify(inTank.measures.held));
  const beside = (await run(machine([{ box: [[0.2, 0, 0.2], [0.3, 0.1, 0.3]] }, { body: 'tank', cyl: { r: [0.001, 0.001], y: [0, 0.001] } }]))).detail.machine;
  assert.ok(beside.regions.w.outsideFinal > 0.99, JSON.stringify(beside.regions.w));
});
