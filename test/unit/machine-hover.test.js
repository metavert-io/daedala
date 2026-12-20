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
