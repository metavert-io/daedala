// The machine at 100 of Rapier's units a metre (spec.scale) is the same physics as at 1: a pendulum's period, an Atwood
// machine's drop and its rope's pull, a ball rolling down a slope, a motor turning a wheel against its friction, a slider
// held by its limit, a spring's bob, a rack driven by a gear, a load and a float, a kinematic move pushing a block, a
// breakable shelf broken by a dropped weight, rolling resistance and an impulse; and a 1 cm cube dropped on a 2 cm hull
// block falls through it at 1 unit a metre in some placements and rests on it at 100.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import R from '@dimforge/rapier3d-simd-compat';
import { createMachine } from '../../src/solvers/machine.js';

await R.init();
const run = (spec, scale, seconds) => { const M = createMachine(R, { ...spec, ...(scale ? { scale } : {}) }); M.run(seconds); const r = { report: M.report(), pose: n => M.pose(n), M }; return r; };
const both = (spec, seconds, look) => { const a = run(spec, 0, seconds), b = run(spec, 100, seconds), out = [look(a), look(b)]; a.M.free(); b.M.free(); return out; };
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} at 1 unit a metre, ${b} at 100`);

test('a pendulum, an Atwood machine and a rolling ball are the same at 100 units a metre', () => {
  const L = 0.5, th = 10 * Math.PI / 180;
  const [p1, p2] = both({ rate: 1200, bodies: [{ name: 'bob', at: [L * Math.sin(th), 1 - L * Math.cos(th), 0], shapes: [{ sphere: 0.01 }], material: 'steel', canSleep: false }],
    ropes: [{ name: 'string', ends: [{ body: 'bob' }, { world: [0, 1, 0] }] }], measures: [{ name: 'x', kind: 'x', of: 'bob' }],
    stages: [{ name: 'first', when: { measure: ['x', '<', 0] } }, { name: 'second', when: { all: [{ stage: 'first' }, { measure: ['x', '>', 0] }] } }, { name: 'third', when: { all: [{ stage: 'second' }, { measure: ['x', '<', 0] }] } }] }, 3, r => r.report.stages.third.t - r.report.stages.first.t);
  near(p1, 1.4212, 0.005, 'period'); near(p2, p1, 0.002, 'period');
  const [a1, a2] = both({ rate: 600, bodies: [{ name: 'heavy', at: [-0.1, 0.5, 0], mass: 0.3, shapes: [{ box: [0.02, 0.02, 0.02] }] }, { name: 'light', at: [0.1, 0.5, 0], mass: 0.2, shapes: [{ box: [0.02, 0.02, 0.02] }] }],
    ropes: [{ name: 'rope', ends: [{ body: 'heavy', at: [-0.1, 0.52, 0] }, { body: 'light', at: [0.1, 0.52, 0] }], over: [[-0.1, 1, 0], [0.1, 1, 0]] }],
    measures: [{ name: 'y', kind: 'height', of: 'heavy' }, { name: 'pull', kind: 'tension', of: 'rope' }] }, 0.5, r => [0.5 - r.report.measures.y.final, r.report.measures.pull.final]);
  near(a1[0], 0.2453, 0.01, 'drop'); near(a2[0], a1[0], 1e-3, 'drop'); near(a2[1], a1[1], 0.01, 'pull');
  const s = Math.sin(10 * Math.PI / 180), c = Math.cos(10 * Math.PI / 180), r = 0.02;
  const [v1, v2] = both({ rate: 600, bodies: [{ name: 'slope', kind: 'fixed', rotate: [0, 0, -10], shapes: [{ box: [2, 0.05, 0.3] }], material: 'oak' }, { name: 'ball', at: [-1.5 * c + (0.05 + r) * s, 1.5 * s + (0.05 + r) * c, 0], shapes: [{ sphere: r }], material: 'steel', rolling: 0 }],
    measures: [{ name: 'v', kind: 'speed', of: 'ball' }] }, 1, x => x.report.measures.v.final);
  near(v1, 1.2168, 0.01, 'rolling'); near(v2, v1, 2e-3, 'rolling');
});

test('motors, friction, limits, springs and racks are the same at 100 units a metre', () => {
  const spec = { rate: 600, gravity: 9.81, bodies: [
    { name: 'wheel', at: [0, 0.5, 0], rotate: [90, 0, 0], shapes: [{ cylinder: [0.01, 0.05] }], canSleep: false },
    { name: 'sled', at: [0.5, 0.5, 0], gravityScale: 0, shapes: [{ box: [0.02, 0.02, 0.02] }], velocity: [0.5, 0, 0], canSleep: false },
    { name: 'bob', at: [1, 0.4, 0], shapes: [{ sphere: 0.02 }], material: 'steel', canSleep: false },
    { name: 'gear', at: [1.5, 0.5, 0], rotate: [90, 0, 0], shapes: [{ cylinder: [0.01, 0.03] }], canSleep: false },
    { name: 'rack', at: [1.5, 0.45, 0], gravityScale: 0, shapes: [{ box: [0.1, 0.01, 0.01] }], canSleep: false }],
  joints: [
    { name: 'axle', kind: 'hinge', a: 'wheel', at: [0, 0.5, 0], axis: [0, 0, 1], motor: { speed: 180, force: 0.5 } },
    { name: 'rail', kind: 'slider', a: 'sled', at: [0.5, 0.5, 0], axis: [1, 0, 0], limits: [-0.05, 0.1], friction: 0.001 },
    { name: 'spring', kind: 'spring', a: 'bob', at: [1, 0.4, 0], to: [1, 0.6, 0], rest: 0.2, stiffness: 20, damping: 0.5 },
    { name: 'pin', kind: 'hinge', a: 'gear', at: [1.5, 0.5, 0], axis: [0, 0, 1], motor: { speed: 90, force: 0.2 } },
    { name: 'guide', kind: 'slider', a: 'rack', at: [1.5, 0.45, 0], axis: [1, 0, 0] }],
  racks: [{ name: 'drive', gear: 'gear', rack: 'rack', radius: 0.03, axis: [1, 0, 0] }],
  measures: [{ name: 'turns', kind: 'turns', of: 'axle' }, { name: 'sx', kind: 'x', of: 'sled' }, { name: 'by', kind: 'height', of: 'bob' }, { name: 'rx', kind: 'x', of: 'rack' }] };
  const [a, b] = both(spec, 1.5, r => ({ turns: r.report.measures.turns.final, sx: r.report.measures.sx.final, by: r.report.measures.by.final, rx: r.report.measures.rx.final }));
  // (the motor at 180 degrees a second turns the wheel 0.75 times in 1.5 s; the sled stops at its limit 0.1 m on; the bob
  // hangs where the spring holds its weight; the gear at 90 degrees a second drives the rack r w t = 0.071 m)
  near(a.turns, 0.75, 0.03, 'turns'); near(b.turns, a.turns, 0.01, 'turns');
  near(a.sx, 0.6, 2e-3, 'sled'); near(b.sx, a.sx, 1e-3, 'sled');
  near(b.by, a.by, 2e-3, 'bob');
  near(a.rx - 1.5, 0.0707, 0.01, 'rack'); near(b.rx, a.rx, 2e-3, 'rack');
});

test('loads, floats, kinematic moves, breaking, rolling resistance and impulses are the same at 100 units a metre', () => {
  const spec = { rate: 600, water: [{ name: 'tank', min: [-0.5, 0, -0.5], max: [0.5, 0.3, 0.5], level: 0.2, density: 1000 }],
    bodies: [
      { name: 'floor', kind: 'fixed', at: [2, -0.05, 0], shapes: [{ box: [3, 0.05, 1] }] },
      { name: 'boat', at: [0, 0.25, 0], material: 'pine', float: { water: 'tank' }, shapes: [{ box: [0.05, 0.02, 0.05] }], canSleep: false },
      { name: 'pusher', kind: 'kinematic', at: [1, 0.03, 0], shapes: [{ box: [0.01, 0.03, 0.05] }] },
      { name: 'block', at: [1.05, 0.02, 0], material: 'oak', shapes: [{ box: [0.02, 0.02, 0.02] }] },
      { name: 'shelf', kind: 'fixed', at: [2, 0.3, 0], breakable: 5, shapes: [{ box: [0.05, 0.005, 0.05], at: [-0.05, 0, 0] }, { box: [0.05, 0.005, 0.05], at: [0.05, 0, 0] }] },
      { name: 'weight', at: [2.05, 0.5, 0], material: 'steel', shapes: [{ box: [0.02, 0.02, 0.02] }] },
      { name: 'marble', at: [3, 0.01, 0], material: 'steel', velocity: [1, 0, 0], shapes: [{ sphere: 0.01 }], rolling: 0.02, radius: 0.01 },
      { name: 'puck', at: [0.3, 0.6, 0.3], gravityScale: 0, shapes: [{ box: [0.01, 0.01, 0.01] }] }],
    rules: [{ name: 'push', when: { at: 0.1 }, do: [{ move: { body: 'pusher', by: [0.1, 0, 0], seconds: 0.5, ease: 'linear' } }, { impulse: { body: 'puck', J: [0.001, 0, 0] } }, { load: { body: 'boat', mass: 0.01, over: 0.2 } }] }],
    measures: [{ name: 'boat', kind: 'height', of: 'boat' }, { name: 'block', kind: 'x', of: 'block' }, { name: 'weight', kind: 'height', of: 'weight' }, { name: 'marble', kind: 'x', of: 'marble' }, { name: 'puck', kind: 'x', of: 'puck' }] };
  const [a, b] = both(spec, 1.5, r => ({ ...Object.fromEntries(Object.entries(r.report.measures).map(([k, v]) => [k, v.final])), breaks: r.M.events.filter(e => e.kind === 'break').length }));
  for (const k of ['boat', 'block', 'weight', 'marble']) near(b[k], a[k], 2e-3, k);
  // (within single precision's rounding of its 3,360 substeps' moves, half a float's spacing each at 0.5 m: 0.1 mm. 4 m
  // out the two were 0.5 mm apart: keepMotion's business)
  near(b.puck, a.puck, 1e-4, 'puck');
  assert.ok(a.breaks > 0 && b.breaks === a.breaks, `breaks ${a.breaks} / ${b.breaks}`);
  // (the puck, in the air with no gravity: 0.001 N s on its 5.76 g of oak moves it at 0.1736 m/s for 1.4 s)
  near(a.puck - 0.3, 0.001 / (720 * 8e-6) * 1.4, 1e-4, 'puck');
});

test("a 1 cm cube dropped on a 2 cm hull block falls through it at 1 unit a metre in some placements, rests on it at 100", () => {
  let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const box = (a, b, c) => { const P = []; for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) P.push(x * a, y * b, z * c); return P; };
  const fell = scale => {
    let n = 0;
    for (let t = 0; t < 20; t++) {
      const M = createMachine(R, { rate: 1000, ...(scale ? { scale } : {}), bodies: [{ name: 'block', kind: 'fixed', shapes: [{ hull: box(0.01, 0.005, 0.01) }] }, { name: 'cube', at: [(rnd() * 2 - 1) * 0.004, 0.0111, (rnd() * 2 - 1) * 0.004], shapes: [{ hull: box(0.005, 0.005, 0.005) }] }] });
      M.run(0.3); if (Math.abs(M.pose('cube').p[1] - 0.01) > 1e-3) n++; M.free();
    }
    return n;
  };
  const one = fell(0), hundred = fell(100);
  assert.ok(one >= 3, `at 1 unit a metre ${one} of 20 fell through`);
  assert.equal(hundred, 0, `at 100 units a metre ${hundred} of 20 fell through`);
});
