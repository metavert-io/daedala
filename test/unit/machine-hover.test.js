// A body held up only by contacts Rapier predicted ahead: a 2.55 mm cube over a 4.85 mm bore, in a world whose prediction
// distance (0.02 of a lengthUnit of a metre: 20 mm) reaches every wall, stops a few millimetres in with a gap to all of them; with
// a prediction of 0.2 mm it falls down the bore. The machine reports such a body (detail.machine.hovering, with the gap
// and the predictionDistance to try), and `daedala check colliders` shows the same case, a cube down a drawn bore.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { getRapier } from '../../src/host/physics.js';
import { createMachine } from '../../src/solvers/machine.js';
import { checkMachineColliders } from '../../src/solvers/colliders-check.js';
import { drawnColliders } from '../../src/solvers/machine-drawn.js';
import { tempDir } from './helpers.js';

const R0 = 0.00255, T = 0.003, L = 0.1, n = 10;
// (the bore's ten walls, each a prism standing along y between radius R0 and R0 + T)
const walls = Array.from({ length: n }, (_, i) => {
  const a0 = 2 * Math.PI * i / n, a1 = 2 * Math.PI * (i + 1) / n, sec = [[R0, a0], [R0 + T, a0], [R0 + T, a1], [R0, a1]].map(([r, a]) => [r * Math.cos(a), r * Math.sin(a)]), hull = [];
  for (const y of [-L / 2, L / 2]) for (const [x, z] of sec) hull.push(x, y, z);
  return { hull };
});
const cube = { name: 'cube', at: [0, L / 2 + 0.001275 + 5e-5, 0], canSleep: false, shapes: [{ box: [0.001275, 0.001275, 0.001275], density: 1000 }] };
const world = predictionDistance => ({ rate: 2000, iterations: 8, scale: 100, lengthUnit: 1, ...(predictionDistance ? { predictionDistance } : {}), bodies: [{ name: 'post', kind: 'fixed', shapes: walls }, cube] });

test('a cube held over a bore by predicted contacts is found, with its gap; with a short prediction it falls in', async () => {
  const R = await getRapier();
  const M = createMachine(R, world(null)); M.run(0.3);
  const held = M.restingOnAir(1e-4), y = M.pose('cube').p[1]; M.free();
  // (it slows to a stop a few millimetres in, 7.4 mm measured 2026-12-20, its walls 0.6-1.2 mm away all round)
  assert.ok(y > L / 2 - 0.02, `held near the mouth: ${y}`);
  assert.equal(held.length, 1, JSON.stringify(held)); assert.equal(held[0].body, 'cube'); assert.ok(held[0].gap > 1e-4, `gap ${held[0].gap}`);
  assert.deepEqual(held[0].on, ['post']);
  const F = createMachine(R, world(0.0002)); F.run(0.3);
  const fell = F.restingOnAir(1e-4), y2 = F.pose('cube').p[1]; F.free();
  assert.ok(y2 < L / 2 - 0.2 * 0.3, `fell down the bore: ${y2}`);
  assert.equal(fell.length, 0);
});

test('the machine op says which prediction distance it ran with, and lists bodies so held (none here)', async () => {
  // (a machine's lengthUnit is 0.05 m: its own prediction is 1 mm, and the cube falls down the bore; held cases are the
  // solver's above and the check's below)
  const d = (await cook(graph('t', g => g.machine('run', [], { seconds: 0.3, rate: 2400, iterations: 8, scale: 100, bodies: [{ name: 'post', kind: 'fixed', shapes: walls }, cube] })), { cacheDir: tempDir(), keepGoing: true })).values.get('run').detail.machine;
  assert.equal(d.prediction, 0.001);
  assert.deepEqual(d.hovering, []); assert.equal(d.hoveringHint, undefined);
});

test('the rigid world finds the same: a cube over a bore of convex walls, held at a prediction of 20 mm, falling at 0.2 mm', async () => {
  const R = await getRapier(), { createRigidWorld } = await import('../../src/solvers/rigid.js');
  const box = []; for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) box.push(x * 0.001275, y * 0.001275, z * 0.001275);
  const run = pd => {
    const W = createRigidWorld(R, { gravity: 9.81, size: 1, dt: 1 / 2000, scale: 100, ...(pd ? { predictionDistance: pd } : {}) });
    // (the walls as a body that never moves: kinematic pieces, each its convex prism)
    W.addKinematic(walls.map(w => ({ local: Float32Array.from(w.hull), c: [0, 0, 0] })));
    const [k] = W.addPieces([{ local: Float32Array.from(box), c: cube.at, density: 1000 }]);
    for (let i = 0; i < 600; i++) W.step();
    const r = { y: W.transform(k).t.y, held: W.restingOnAir(1e-4) }; W.free(); return r;
  };
  const a = run(null), b = run(0.0002);
  assert.ok(a.held.length === 1 && a.held[0].gap > 1e-4, `held: ${JSON.stringify(a)}`);
  assert.ok(b.held.length === 0, `fell: ${JSON.stringify(b)}`);
  // (measured 2026-12-20: held 7.8 mm in, at 0.0422 m; at 0.2 mm, down the bore and out of it to -0.39 m in 0.3 s)
  assert.ok(a.y > L / 2 - 0.02 && b.y < -0.3, `held ${a.y}, fell ${b.y}`);
});

test('daedala check colliders shows it: a cube down a drawn bore stays at the mouth on predicted contacts', async () => {
  const R = await getRapier();
  // (a 30 mm square post 0.1 m long, drawn as an extrusion with the decagonal bore, standing along y)
  const hole = Array.from({ length: n }, (_, i) => [R0 * Math.cos(2 * Math.PI * (i + 0.5) / n), R0 * Math.sin(2 * Math.PI * (i + 0.5) / n)]).reverse();
  const pc = { extrude: { outline: [[-0.015, -0.015], [0.015, -0.015], [0.015, 0.015], [-0.015, 0.015]], holes: [hole], depth: L }, rotate: [90, 0, 0] };
  const body = { name: 'post', kind: 'fixed', at: [0, L / 2, 0], draw: [pc], shapes: drawnColliders(pc, 'fixed') };
  const spec = { rate: 2000, iterations: 8, scale: 100, lengthUnit: 1, bodies: [body] };
  const held = checkMachineColliders(R, spec, { cells: [{ rate: 2000, iterations: 8 }], cube: 0.008 });
  assert.equal(held.hollows.length, 2, 'the bore, flat and tipped');
  assert.ok(held.hovering.some(h => h.hole === 0 && h.predicted), JSON.stringify(held.hovering.slice(0, 2)));
  assert.match(held.hint, /--prediction/);
  const clear = checkMachineColliders(R, spec, { cells: [{ rate: 2000, iterations: 8 }], cube: 0.008, prediction: 0.0002 });
  assert.ok(clear.hollows.every(h => h.in > 0.05), JSON.stringify(clear.hollows));
  assert.equal(clear.hovering.filter(h => h.hole === 0).length, 0);
});

// (an 8 mm cube turned 0.3 rad about the vertical and tipped 1.5 degrees, its lowest corner 0.5 mm over a fixed 4 cm box)
const h = 0.004, tip = 0.026;
const qmul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const tipped = qmul([Math.sin(tip / 2), 0, 0, Math.cos(tip / 2)], [0, Math.sin(0.15), 0, Math.cos(0.15)]), lift = 0.02 + h * (Math.cos(tip) + Math.sin(tip) * Math.SQRT2) + 5e-4;

test('a body that settled onto what it rests on is not held off: a tipped cube dropped 0.5 mm onto a box', async () => {
  // Rapier keeps a contact's point, and the distance it was found at, while the bodies move under 5 % of the length unit:
  // the cube's contacts were found 0.52 mm off the box and read so after it had settled with a corner 0.08 mm in. The gap
  // is the least of those and a contact query's now.
  const R = await getRapier();
  for (const scale of [1, 100]) {
    const M = createMachine(R, { rate: 600, scale, bodies: [{ name: 'box', kind: 'fixed', shapes: [{ box: [0.02, 0.02, 0.02] }] }, { name: 'cube', at: [0, lift, 0], quat: tipped, canSleep: false, shapes: [{ box: [h, h, h], density: 1000, friction: 0.6, restitution: 0.15 }] }] });
    M.run(0.3);
    const held = M.restingOnAir(1e-4), y = M.pose('cube').p[1]; M.free();
    assert.ok(y < lift - 4e-4, `${scale}: it came down onto the box: ${y}`);
    assert.deepEqual(held, [], `${scale} units a metre`);
  }
  // (the rigid world: the box a kinematic piece, the cube a piece turned so)
  const { createRigidWorld } = await import('../../src/solvers/rigid.js');
  const pts = (half, q) => { const o = []; for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) { const v = [x * half[0], y * half[1], z * half[2]]; if (q) { const u = [q[0], q[1], q[2]], t = [2 * (u[1] * v[2] - u[2] * v[1]), 2 * (u[2] * v[0] - u[0] * v[2]), 2 * (u[0] * v[1] - u[1] * v[0])], w = [u[1] * t[2] - u[2] * t[1], u[2] * t[0] - u[0] * t[2], u[0] * t[1] - u[1] * t[0]]; o.push(v[0] + q[3] * t[0] + w[0], v[1] + q[3] * t[1] + w[1], v[2] + q[3] * t[2] + w[2]); } else o.push(...v); } return Float32Array.from(o); };
  for (const scale of [1, 100]) {
    const W = createRigidWorld(R, { gravity: 9.81, size: 0.05, dt: 1 / 600, scale });
    W.addKinematic([{ local: pts([0.02, 0.02, 0.02]), c: [0, 0, 0] }]);
    const [k] = W.addPieces([{ local: pts([h, h, h], tipped), c: [0, lift, 0], density: 1000 }]);
    for (let i = 0; i < 180; i++) W.step();
    const held = W.restingOnAir(1e-4), y = W.transform(k).t.y; W.free();
    assert.ok(y < lift - 4e-4, `rigid ${scale}: it came down onto the box: ${y}`);
    assert.deepEqual(held, [], `rigid, ${scale} units a metre`);
  }
  // (and the check: cubes dropped flat and tipped on every face of a box, none held off)
  const r = checkMachineColliders(R, { rate: 600, scale: 100, bodies: [{ name: 'box', kind: 'fixed', shapes: [{ box: [0.02, 0.02, 0.02] }] }] }, { cube: 0.008 });
  assert.equal(r.drops, 24); assert.equal(r.moving, 0);
  assert.deepEqual(r.hovering, []);
});

test('daedala check colliders: a sensor in a bore is nothing the cube meets', async () => {
  // (the drawn bore of the test above, its colliders as the body's own shapes, and a sensor (a trigger) in the bore half way
  // down: the cube dropped at a short prediction distance goes down the bore past it)
  const R = await getRapier();
  const hole = Array.from({ length: n }, (_, i) => [R0 * Math.cos(2 * Math.PI * (i + 0.5) / n), R0 * Math.sin(2 * Math.PI * (i + 0.5) / n)]).reverse();
  const pc = { extrude: { outline: [[-0.015, -0.015], [0.015, -0.015], [0.015, 0.015], [-0.015, 0.015]], holes: [hole], depth: L }, rotate: [90, 0, 0] };
  const body = { name: 'post', kind: 'fixed', at: [0, L / 2, 0], draw: [pc], shapes: [...drawnColliders(pc, 'fixed'), { cylinder: [0.005, 0.002], sensor: true }] };
  const r = checkMachineColliders(R, { rate: 2000, iterations: 8, scale: 100, lengthUnit: 1, bodies: [body] }, { cells: [{ rate: 2000, iterations: 8 }], cube: 0.008, prediction: 0.0002 });
  assert.equal(r.hollows.length, 2);
  assert.ok(r.hollows.every(h => h.in > 0.05), JSON.stringify(r.hollows));
});
