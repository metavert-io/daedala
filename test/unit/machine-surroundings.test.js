// A machine's surroundings (the room it stands in, given once): they collide as drawn at every edition, and machine.json
// gives them to the page; a part that falls past every fixed body, or is still falling at the end, is reported
// (detail.machine.fell) with the time it went.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { graph, cook } from '../../src/index.js';
import { fallen } from '../../src/solvers/machine-audit.js';
import { tempDir } from './helpers.js';

const run = async (settings, out = null) => (await cook(graph('t', g => g.machine('run', [], { seconds: 1.2, rate: 600, ...(out ? { out } : {}), ...settings })), { cacheDir: tempDir(), keepGoing: true })).values.get('run').detail.machine;
// a steel ball rolled off a bench 0.4 m up; a floor and a wall as the surroundings
const bench = { name: 'bench', kind: 'fixed', at: [0, 0.4, 0], shapes: [{ box: [0.3, 0.02, 0.2] }] };
const ball = { name: 'ball', at: [0.25, 0.45, 0], velocity: [1.5, 0, 0], shapes: [{ sphere: 0.02 }], material: 'steel' };
const room = [{ box: [2, 0.05, 2], at: [0, -0.05, 0], material: 'pine', look: 'floor' }, { box: [0.05, 1, 2], at: [1.2, 1, 0], look: 'wall' }];

test('without surroundings, the ball rolled off the bench falls past every fixed body: reported, with when', async () => {
  const d = await run({ bodies: [bench, ball], measures: [{ name: 'y', kind: 'height', of: 'ball' }] });
  assert.ok(d.measures.y.final < -1, `it fell on: ${d.measures.y.final}`);
  assert.equal(d.lowestFixed, 0.38);
  assert.equal(d.fell.length, 1);
  assert.equal(d.fell[0].part, 'ball'); assert.equal(d.fell[0].why, 'below');
  // (off the bench's edge at 0.05 m at 1.5 m/s, then 0.07 m of fall below its top: 0.033 + 0.12 s)
  assert.ok(d.fell[0].t > 0.1 && d.fell[0].t < 0.2, `went below at ${d.fell[0].t} s`);
});

test('with surroundings it lands on the floor, at edition 1 and with collideAsDrawn; machine.json gives the room to the page', async () => {
  for (const ed2 of [false, true]) {
    // (a graph built in code writes inside the working folder's project, or the working folder: a temporary one)
    const dir = tempDir(), prev = process.cwd();
    process.chdir(dir);
    let d; try { d = await run({ ...(ed2 ? { collideAsDrawn: true } : {}), surroundings: room, bodies: [bench, ball], measures: [{ name: 'y', kind: 'height', of: 'ball' }] }, 'out'); } finally { process.chdir(prev); }
    assert.ok(Math.abs(d.measures.y.final - 0.02) < 0.002, `rests on the floor: ${d.measures.y.final}`);
    assert.equal(d.fell.length, 0, JSON.stringify(d.fell));
    const doc = JSON.parse(readFileSync(join(dir, 'out', 'machine.json'), 'utf8'));
    assert.deepEqual(doc.surroundings.map(p => p.look), ['floor', 'wall']);
    // (given once: the surroundings' body is marked so, and gives no draw of its own)
    const its = doc.bodies.find(b => b.name === '__surroundings');
    assert.equal(its.surroundings, true); assert.equal(its.draw, undefined, `${ed2 ? 'collideAsDrawn' : 'edition 1'}: the room drawn twice`);
    assert.equal(doc.bodies.filter(b => b.draw).length, 0);
  }
});

test('a part still falling at the end of the run is reported as falling', () => {
  // (a part in free fall over its last frames, never below the lowest fixed point; one at rest)
  const fps = 60, n = 10, falling = new Float32Array(n * 7), still = new Float32Array(n * 7);
  for (let f = 0; f < n; f++) { falling[f * 7 + 1] = 5 - 0.5 * 9.81 * (f / fps) ** 2; still[f * 7 + 1] = 1; }
  const r = fallen({ parts: [{ name: 'a', body: 'a', kind: 'dynamic', data: falling }, { name: 'b', body: 'b', kind: 'dynamic', data: still }, { name: 'c', body: 'c', kind: 'fixed', data: falling }], fps, lowest: 0 });
  assert.equal(r.length, 1); assert.equal(r[0].part, 'a'); assert.equal(r[0].why, 'falling');
  assert.ok(r[0].vy < -1.3 && r[0].vy > -1.6, `${r[0].vy}`);
});

test('a part hanging on a rope or a hinge from something fixed has not fallen; once its rope is cut, it has', async () => {
  // (a bob on a string from a beam 1 m up, a rod on a hinge to the world, both below the beam's lowest point, 0.98 m)
  const beam = { name: 'beam', kind: 'fixed', at: [0, 1, 0], shapes: [{ box: [0.2, 0.02, 0.02] }] };
  const bob = { name: 'bob', at: [0, 0.6, 0], velocity: [0.3, 0, 0], shapes: [{ sphere: 0.03 }], material: 'steel' };
  const rod = { name: 'rod', at: [0.5, 0.72, 0], shapes: [{ box: [0.01, 0.25, 0.01] }] };
  const ropes = [{ name: 'string', ends: [{ body: 'beam', at: [0, 0.98, 0] }, { body: 'bob', at: [0, 0.63, 0] }] }], joints = [{ name: 'pivot', kind: 'hinge', a: 'rod', at: [0.5, 0.97, 0], axis: [0, 0, 1] }];
  const hung = await run({ bodies: [beam, bob, rod], ropes, joints });
  assert.equal(hung.lowestFixed, 0.98);
  assert.deepEqual(hung.fell, []);
  const cut = await run({ bodies: [beam, bob, rod], ropes, joints, rules: [{ name: 'snip', when: { at: 0.3 }, do: [{ cut: 'string' }] }] });
  assert.equal(cut.fell.length, 1, JSON.stringify(cut.fell));
  // (its motion shows the fall from the first frame after the cut, 1/60 s on)
  assert.equal(cut.fell[0].part, 'bob'); assert.equal(cut.fell[0].why, 'below'); assert.ok(cut.fell[0].t >= 0.3 && cut.fell[0].t <= 0.3 + 1 / 60 + 1e-4, `${cut.fell[0].t}`);
});

test('a fixed body a rule releases, and a piece broken off a fixed body, are reported when they fall away', async () => {
  // (a crate fixed 1 m up beside the bench, released at 0.1 s; a fixed shelf of two glued boards beside it, one struck
  // off by a steel ball: each falls past the bench, the lowest point fixed for the whole run)
  const crate = { name: 'crate', kind: 'fixed', at: [1, 1, 0], shapes: [{ box: [0.05, 0.05, 0.05] }] };
  const released = await run({ bodies: [bench, crate], rules: [{ name: 'drop', when: { at: 0.1 }, do: [{ release: 'crate' }] }] });
  assert.equal(released.lowestFixed, 0.38);
  assert.equal(released.fell.length, 1, JSON.stringify(released.fell));
  assert.equal(released.fell[0].part, 'crate');
  // (released at 0.1 s, its bottom 0.95 m up: its centre passes 0.38 m 0.36 s later)
  assert.ok(released.fell[0].t > 0.4 && released.fell[0].t < 0.5, `went below at ${released.fell[0].t} s`);
  const shelf = { name: 'shelf', kind: 'fixed', at: [1, 1, 0], breakable: 5, shapes: [{ box: [0.05, 0.01, 0.05], at: [-0.05, 0, 0] }, { box: [0.05, 0.01, 0.05], at: [0.05, 0, 0] }] };
  const steel = { name: 'steel', at: [1.05, 1.3, 0], shapes: [{ sphere: 0.03 }], material: 'steel' };
  const broken = await run({ bodies: [bench, shelf, steel] });
  assert.deepEqual(broken.fell.map(f => f.part).sort(), ['shelf.1', 'steel']);
});

test('a part hanging from a body fixed until a rule releases it is held until then', async () => {
  // (a bob on a string from a hook fixed 1 m up, beside the bench and below its lowest point, 0.38 m; the hook released at
  // 0.5 s: the bob is looked at from then, not from the start)
  const hook = { name: 'hook', kind: 'fixed', at: [1, 1, 0], shapes: [{ box: [0.02, 0.02, 0.02] }] };
  const bob = { name: 'bob', at: [1, 0.2, 0], shapes: [{ sphere: 0.03 }], material: 'steel' };
  const ropes = [{ name: 'string', ends: [{ body: 'hook', at: [1, 0.98, 0] }, { body: 'bob', at: [1, 0.23, 0] }] }];
  const held = await run({ bodies: [bench, hook, bob], ropes });
  assert.deepEqual(held.fell, []);
  const let_go = await run({ bodies: [bench, hook, bob], ropes, rules: [{ name: 'let', when: { at: 0.5 }, do: [{ release: 'hook' }] }] });
  const b = let_go.fell.find(f => f.part === 'bob');
  assert.ok(b && b.why === 'below' && b.t >= 0.5 && b.t <= 0.5 + 1 / 60 + 1e-4, JSON.stringify(let_go.fell));   // (the frame after)
});

test('a part on a slider that is not level, with no limits, has nothing holding it up; on a level one it hangs', async () => {
  // (a weight beside the bench on a slider to the world along y, free: it falls past the bench; along x, below the bench's
  // lowest point, it hangs where it is)
  const weight = { name: 'weight', at: [1, 1, 0], shapes: [{ box: [0.05, 0.05, 0.05] }] };
  const rail = axis => [{ name: 'rail', kind: 'slider', a: 'weight', at: [1, 1, 0], axis }];
  const down = await run({ bodies: [bench, weight], joints: rail([0, 1, 0]) });
  assert.equal(down.fell.length, 1, JSON.stringify(down.fell)); assert.equal(down.fell[0].part, 'weight');
  // (from 1 m: its centre passes 0.38 m after 0.36 s)
  assert.ok(down.fell[0].t > 0.3 && down.fell[0].t < 0.4, `${down.fell[0].t}`);
  const level = await run({ bodies: [bench, { ...weight, at: [1, 0.2, 0] }], joints: [{ name: 'rail', kind: 'slider', a: 'weight', at: [1, 0.2, 0], axis: [1, 0, 0] }] });
  assert.deepEqual(level.fell, []);
  // (limited along y it is held, until a rule unlocks it)
  const limited = await run({ bodies: [bench, weight], joints: [{ ...rail([0, 1, 0])[0], limits: [-0.05, 0.05] }] });
  assert.deepEqual(limited.fell, []);
  const unlocked = await run({ bodies: [bench, weight], joints: [{ ...rail([0, 1, 0])[0], limits: [-0.05, 0.05] }], rules: [{ name: 'free', when: { at: 0.4 }, do: [{ unlock: 'rail' }] }] });
  assert.equal(unlocked.fell.length, 1, JSON.stringify(unlocked.fell)); assert.ok(unlocked.fell[0].t > 0.4, `${unlocked.fell[0].t}`);
});

const weight = { name: 'weight', at: [1, 0.2, 0], shapes: [{ box: [0.05, 0.05, 0.05] }] };
const rail = { name: 'rail', kind: 'slider', a: 'weight', at: [1, 0.2, 0], axis: [0, 1, 0] };

test('the fall report reads the motion: a weight held by a slider motor a rule switches on has not fallen', async () => {
  // (below the bench on a free vertical slider whose motor a rule switches on at the start, holding it still)
  const d = await run({ bodies: [bench, weight], joints: [rail], rules: [{ name: 'hold', when: { at: 0 }, do: [{ motor: { joint: 'rail', speed: 0, force: 1000 } }] }], measures: [{ name: 'y', kind: 'height', of: 'weight' }] });
  assert.ok(Math.abs(d.measures.y.final - 0.2) < 0.01, `held at ${d.measures.y.final}`);
  assert.deepEqual(d.fell, []);
});

test('the fall report reads the motion: a kinematic lift taken down past the bench, and a lamp hung from it, have not fallen', async () => {
  const lift = { name: 'lift', kind: 'kinematic', at: [1, 0.5, 0], shapes: [{ box: [0.1, 0.01, 0.1] }] }, lamp = { name: 'lamp', at: [1, 0.35, 0], shapes: [{ sphere: 0.03 }] };
  const d = await run({ bodies: [bench, lift, lamp], joints: [{ name: 'hook', kind: 'hinge', a: 'lamp', b: 'lift', at: [1, 0.49, 0], axis: [0, 0, 1] }], rules: [{ name: 'lower', when: { at: 0.1 }, do: [{ move: { body: 'lift', by: [0, -1, 0], seconds: 1 } }] }], measures: [{ name: 'y', kind: 'height', of: 'lift' }] });
  assert.ok(d.measures.y.final < -0.3, `the lift went down to ${d.measures.y.final}`);
  assert.deepEqual(d.fell, []);
});

test('the fall report reads the motion: a ball rolling down a ramp when the run ends is not falling', async () => {
  // (a 30-degree ramp, the ball 1.5 m/s and more down it at the end)
  const ramp = { name: 'ramp', kind: 'fixed', at: [0, 0.5, 0], rotate: [0, 0, -30], shapes: [{ box: [1, 0.02, 0.2] }] };
  const d = await run({ seconds: 0.6, bodies: [ramp, { name: 'ball', at: [-0.7, 0.92, 0], shapes: [{ sphere: 0.03 }], material: 'steel' }], measures: [{ name: 'v', kind: 'speed', of: 'ball' }] });
  assert.ok(d.measures.v.final > 1.5, `rolling at ${d.measures.v.final} m/s`);
  assert.deepEqual(d.fell, []);
});

test('the fall report reads the motion: a weight on a slider whose friction holds a tenth of its weight falls past the bench', async () => {
  const m = 0.1 ** 3 * 720, d = await run({ bodies: [bench, { ...weight, at: [1, 1, 0] }], joints: [{ ...rail, at: [1, 1, 0], friction: 0.1 * m * 9.81 }] });
  assert.equal(d.fell.length, 1, JSON.stringify(d.fell)); assert.equal(d.fell[0].part, 'weight'); assert.equal(d.fell[0].why, 'below');
});

test('the fall report reads the motion with the air: a foam cube falling at its terminal speed is still falling', async () => {
  // (a 10 cm foam cube of 30 g dropped from 200 m with air drag, past 6.8 m/s, its terminal speed, within a second or two:
  // its acceleration near 0, free fall's with its drag at that speed)
  const d = await run({ seconds: 3, rate: 240, air: true, bodies: [{ name: 'foam', at: [0, 200, 0], canSleep: false, shapes: [{ box: [0.05, 0.05, 0.05], mass: 0.03 }] }], measures: [{ name: 'v', kind: 'speed', of: 'foam' }] });
  assert.ok(Math.abs(d.measures.v.final - 6.82) < 0.1, `at ${d.measures.v.final} m/s`);
  assert.equal(d.fell.length, 1, JSON.stringify(d.fell)); assert.equal(d.fell[0].why, 'falling'); assert.ok(d.fell[0].from < 0.05, `${d.fell[0].from}`);
});
