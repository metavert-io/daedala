// bake-checks: a clean run passes all four (boxes dropped on a floor, colliding in the air on the way); a step that makes
// energy, or momentum that comes from nowhere inside the world, is caught; a box 1/1500 as thick as it is long, whose
// hull Rapier holds at two thirds of its volume, fails the mass check; a step driven from outside (a force on a body, a
// moving kinematic body) is not counted against the energy; a machine reports its checks with its run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import R from '@dimforge/rapier3d-simd-compat';
import { createBakeChecks } from '../../src/solvers/bake-checks.js';
import { createRigidWorld } from '../../src/solvers/rigid.js';
import { createMachine } from '../../src/solvers/machine.js';

await R.init();
const box = (x, y = x, z = x) => { const L = []; for (const a of [-1, 1]) for (const b of [-1, 1]) for (const c of [-1, 1]) L.push(a * x, b * y, c * z); return Float32Array.from(L); };
const ground = W => {
  const V = [], I = []; for (const a of [-1, 1]) for (const b of [-1, 1]) for (const d of [-1, 1]) V.push(a * 4, -0.25 + b * 0.25, d * 4);
  for (const [a, b, c, d] of [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]]) I.push(a, b, c, a, c, d);
  W.addStatic(Float32Array.from(V), Uint32Array.from(I));
};

test('a clean run passes: boxes thrown at each other collide in the air and land on the floor', () => {
  const W = createRigidWorld(R, { gravity: 9.81, size: 0.1, dt: 1 / 480, checks: true }); ground(W);
  W.addPieces([{ local: box(0.05), c: [-0.5, 1, 0], density: 800 }, { local: box(0.04), c: [0.5, 1.05, 0.01], density: 2600 }], { velocity: (c) => (c === -1 ? [3, 1, 0] : [-3, 1, 0]) });
  for (let k = 0; k < 960; k++) { W.step(); if (k % 8 === 7) W.frame(); }
  const C = W.options().checks; W.free();
  assert.ok(C.ok, JSON.stringify(C));
  assert.ok(C.momentum.groups > 100 && C.momentum.worstRel < 1e-5, JSON.stringify(C.momentum));
  assert.equal(C.mass.bodies, 2); assert.ok(C.energy.steps === 960 && C.energy.drivenSteps === 0, JSON.stringify(C.energy));
});

test('a step that makes energy, or momentum from nowhere inside the world, is caught', () => {
  const w = new R.World({ x: 0, y: -9.81, z: 0 }); w.timestep = 1 / 240;
  const b = w.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(0, 1, 0)); w.createCollider(R.ColliderDesc.cuboid(0.05, 0.05, 0.05).setDensity(1000), b);
  const C = createBakeChecks(R, w, { dt: 1 / 240 }); C.add(b, { mass: 1, radius: Math.sqrt(3) * 0.05 });
  for (let k = 0; k < 10; k++) { C.before(); w.step(); C.after(); }
  assert.ok(C.report().ok, JSON.stringify(C.report()));
  // (as if a contact had thrown it sideways at 2 m/s within a step)
  C.before(); w.step(); const v = b.linvel(); b.setLinvel({ x: v.x + 2, y: v.y, z: v.z }, true); C.after();
  const r = C.report();
  assert.equal(r.energy.ok, false); assert.ok(Math.abs(r.energy.maxExcessJ - 2) < 0.01, JSON.stringify(r.energy));
  assert.equal(r.momentum.ok, false); assert.equal(r.momentum.over, 1);
  // (the same kick between steps, a rule's doing, is not the steps')
  const C2 = createBakeChecks(R, w, { dt: 1 / 240 }); C2.add(b, {});
  C2.before(); w.step(); C2.after(); b.setLinvel({ x: 5, y: 0, z: 0 }, true); C2.before(); w.step(); C2.after();
  assert.ok(C2.report().ok, JSON.stringify(C2.report()));
  w.free();
});

test("a box 1/1500 as thick as it is long fails the mass check: Rapier's hull of it holds two thirds of its volume", () => {
  // (Rapier's own hull, in a world of its own: the rigid world's colliders come from the collider builder, whose pieces
  // keep their corners (cut across at 100 times their thickness) and whose masses are set from the exact volume, so a
  // rigid world no longer makes such a body; the check is for any collider that does)
  const mass = asp => {
    const w = new R.World({ x: 0, y: 0, z: 0 }), b = w.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(0, 1, 0));
    w.createCollider(R.ColliderDesc.convexHull(box(0.5, 0.5 / asp, 0.5 / asp)).setDensity(1000), b);
    const X = createBakeChecks(R, w, { dt: 1 / 240 }); X.add(b, { mass: 1000 * 1 * (1 / asp) ** 2, radius: Math.hypot(0.5, 0.5 / asp, 0.5 / asp) });
    const m = X.report().mass; w.free(); return m;
  };
  assert.ok(mass(100).ok && mass(1000).ok, JSON.stringify(mass(1000)));
  const m = mass(1500); assert.equal(m.ok, false); assert.match(m.bad[0].why, /mass 0\.000296\d* kg, 0\.000444\d* kg/);
  // (and the rigid world's own, from the builder: right)
  const W = createRigidWorld(R, { gravity: 0, size: 0.1, dt: 1 / 240, checks: true });
  W.addPieces([{ local: box(0.5, 0.5 / 1500, 0.5 / 1500), c: [0, 1, 0], density: 1000 }]); W.step();
  const own = W.options().checks.mass; W.free();
  assert.ok(own.ok, JSON.stringify(own));
});

test("a step driven from outside is not counted against the energy: a force on a body, a kinematic body's move", () => {
  const W = createRigidWorld(R, { gravity: 9.81, size: 0.1, dt: 1 / 240, checks: true });
  W.addPieces([{ local: box(0.05), c: [0, 1, 0], density: 900 }]);
  const k = W.addKinematic([{ local: box(0.1, 0.01, 0.1), c: [0, 0, 0] }])[0];
  // (pushed up by a force (a stand-in for water) for half a second: it gains height the steps did not make by themselves)
  const b = W.bodies().find(x => x.isDynamic());
  for (let s = 0; s < 120; s++) { b.resetForces(true); b.addForce({ x: 0, y: 20, z: 0 }, true); W.step(); }
  b.resetForces(true);
  for (let s = 0; s < 60; s++) { W.moveKinematic(k, [0, 0.001 * s, 0]); W.step(); }
  const C = W.options().checks; W.free();
  assert.ok(C.energy.ok && C.energy.drivenSteps >= 120 + 59, JSON.stringify(C.energy));
  assert.deepEqual(C.energy.driven.sort(), ['force', 'kinematic']);
});

test('a machine reports its checks with its run: a ball rolling off a ramp, a motor turning a wheel (driven)', () => {
  const M = createMachine(R, { checks: true, bodies: [
    { name: 'floor', kind: 'fixed', at: [0, -0.05, 0], shapes: [{ box: [1, 0.05, 1] }] },
    { name: 'ramp', kind: 'fixed', at: [0, 0.1, 0], rotate: [0, 0, -20], shapes: [{ box: [0.2, 0.01, 0.1] }] },
    { name: 'ball', at: [-0.15, 0.2, 0], material: 'steel', shapes: [{ sphere: 0.02 }] },
    { name: 'wheel', at: [0.5, 0.2, 0], shapes: [{ cylinder: [0.01, 0.05] }], rotate: [90, 0, 0] }],
  joints: [{ name: 'axle', kind: 'hinge', a: 'wheel', at: [0.5, 0.2, 0], axis: [0, 0, 1], motor: { speed: 90, force: 1 } }] });
  M.run(1.5);
  const C = M.report().options.checks; M.free();
  assert.ok(C.ok, JSON.stringify(C));
  assert.ok(C.energy.drivenSteps === C.energy.steps && C.energy.driven.includes('joint'), JSON.stringify(C.energy));
  assert.equal(C.mass.bodies, 2);
});

test("masses as the colliders give them now: a machine's body given its mass, and what is left of a glued body a piece broke off", () => {
  // (Rapier brings a body's mass up to date only at its next step: read before it, a body given 0.3 kg read 0.046 kg, and
  // the energy check saw the step that changed it as one that made energy)
  const M = createMachine(R, { checks: true, bodies: [{ name: 'heavy', at: [0, 0.5, 0], mass: 0.3, shapes: [{ box: [0.02, 0.02, 0.02] }] }, { name: 'floor', kind: 'fixed', at: [0, -0.05, 0], shapes: [{ box: [1, 0.05, 1] }] }] });
  M.run(0.5); const C = M.report().options.checks; M.free();
  assert.ok(C.mass.ok && C.energy.ok, JSON.stringify(C));
  const W = createRigidWorld(R, { gravity: 9.81, size: 0.2, dt: 1 / 240, glueStrength: 500, checks: true }); ground(W);
  W.addPieces([0, 1, 2].map(i => ({ local: box(0.1), c: [3 + 0.2 * i, 1.1, 0], density: 2600 })), { cluster: [0, 0, 0] });
  for (let s = 0; s < 480; s++) W.step();
  const B = W.broken, D = W.options().checks; W.free();
  assert.ok(B > 0, `${B} broke off`); assert.ok(D.mass.ok && D.mass.bodies >= 2, JSON.stringify(D.mass));
});

test("a body's own gravity scale: one with none rising at a steady speed makes no energy", () => {
  // (gravity scale 0: nothing pulls it down, so it keeps its speed and its height's m g h is not its energy)
  const M = createMachine(R, { checks: true, bodies: [{ name: 'balloon', at: [0, 1, 0], gravityScale: 0, velocity: [0, 1, 0], canSleep: false, shapes: [{ box: [0.05, 0.05, 0.05] }] }] });
  M.run(1); const C = M.report().options.checks; M.free();
  assert.ok(C.energy.ok, JSON.stringify(C.energy));
});

test('a body whose translation is locked on an axis is not a group free of outside forces: its lock holds it', () => {
  // (a puck that may move only in x and z, sliding along x: gravity cannot change its speed in y, its lock takes the weight)
  const M = createMachine(R, { checks: true, bodies: [{ name: 'puck', at: [0, 1, 0], translations: [true, false, true], velocity: [0.5, 0, 0], canSleep: false, shapes: [{ box: [0.02, 0.01, 0.02] }] }] });
  M.run(1); const C = M.report().options.checks; M.free();
  // (and it is still checked along the axes it may move on)
  assert.ok(C.momentum.ok && C.momentum.over === 0 && C.momentum.groups > 0, JSON.stringify(C.momentum));
});

test('energy known to go in during a driven step is not taken off a later step that made energy', () => {
  const w = new R.World({ x: 0, y: -9.81, z: 0 }); w.timestep = 1 / 240;
  const b = w.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(0, 1, 0)); w.createCollider(R.ColliderDesc.cuboid(0.05, 0.05, 0.05).setDensity(1000), b);
  const C = createBakeChecks(R, w, { dt: 1 / 240 }); C.add(b, {});
  // (a driven step: its change is not counted, and neither is what was injected in it)
  C.before(); C.drive('test'); w.step(); C.inject(10); C.after();
  // (then a step that makes 0.5 J of its own: a kick inside the step)
  C.before(); w.step(); const v = b.linvel(), m = b.mass(); b.setLinvel({ x: Math.sqrt(2 * 0.5 / m), y: v.y, z: v.z }, true); C.after();
  const r = C.report();
  assert.equal(r.energy.ok, false, JSON.stringify(r.energy)); assert.ok(Math.abs(r.energy.maxExcessJ - 0.5) < 0.01, JSON.stringify(r.energy));
  w.free();
});

test('a body given its mass keeps that mass when a rule lets it go: one that starts fixed or kinematic', () => {
  for (const kind of ['fixed', 'kinematic']) {
    const M = createMachine(R, { checks: true, bodies: [{ name: 'weight', kind, at: [0, 1, 0], mass: 2, shapes: [{ box: [0.05, 0.05, 0.05] }] }], rules: [{ name: 'go', when: { at: 0.1 }, do: [{ release: 'weight' }] }] });
    M.run(0.3); const mass = M.body('weight').rb.mass(), C = M.report().options.checks; M.free();
    assert.ok(Math.abs(mass - 2) < 1e-6, `${kind}: ${mass} kg`);
    assert.ok(C.mass.ok, JSON.stringify(C.mass));
  }
});

test('a breakable body broken into all its pieces leaves no empty body in the checks', () => {
  // (two pieces glued with 1 N, dropped onto a floor: both break off, and the body they were is no longer a body to check)
  for (const several of [false, true]) {
    const shapes = several ? [{ box: [0.05, 0.02, 0.05], at: [-0.05, 0, 0], piece: 0 }, { box: [0.05, 0.02, 0.05], at: [0.05, 0, 0], piece: 1 }] : [{ box: [0.05, 0.02, 0.05], at: [-0.05, 0, 0] }, { box: [0.05, 0.02, 0.05], at: [0.05, 0, 0] }];
    const M = createMachine(R, { checks: true, bodies: [{ name: 'floor', kind: 'fixed', at: [0, -0.05, 0], shapes: [{ box: [1, 0.05, 1] }] }, { name: 'tile', at: [0, 0.3, 0], breakable: 1, shapes }] });
    M.run(0.6); const broke = M.events.filter(e => e.kind === 'break').length, C = M.report().options.checks; M.free();
    assert.equal(broke, 2, `${several ? 'pieces of parts' : 'one shape a piece'}: ${broke} broke`);
    assert.ok(C.mass.ok, JSON.stringify(C.mass));
  }
});

test("what the pieces' own contacts do to one piece alone is not counted as the step's: the lift out of a bench", () => {
  // (two glued slabs 2 cm thick set 1 cm into a fixed bench, breaking at the first touch: the pieces' own contacts lift them
  // out, m g h that the step did not make)
  const slab = (x0, t) => { const h = []; for (const x of [x0, x0 + 0.03]) for (const y of [0, t]) for (const z of [-0.015, 0.015]) h.push(x, y, z); return h; };
  const M = createMachine(R, { rate: 600, pieceContacts: true, checks: true, bodies: [
    { name: 'bench', kind: 'fixed', at: [0, -0.05, 0], shapes: [{ box: [0.2, 0.05, 0.2] }] },
    { name: 'tile', at: [0, -0.01, 0], breakable: 1e-9, shapes: [{ hull: slab(-0.03, 0.02), name: 'tile.0' }, { hull: slab(0, 0.02), name: 'tile.1' }] }] }, { rate: 600 });
  M.run(0.5); const E = M.report().options.checks.energy; M.free();
  assert.ok(E.ok && E.injectedJ > 0, JSON.stringify(E));
});

test("what the pieces' own contacts do to one piece alone is not counted as the step's: the push off a body", () => {
  // (a chip of two slabs between two blocks driven together in no gravity: pushed off them and squeezed out sideways, its
  // pieces' momentum changes by what the blocks do not lose)
  const chip = (x0, y0) => { const h = []; for (const x of [x0, x0 + 0.006]) for (const y of [y0, y0 + 0.02]) for (const z of [-0.01, 0.01]) h.push(x, y, z); return h; };
  const S = createMachine(R, { rate: 960, gravity: 0, pieceContacts: true, checks: true, bodies: [
    { name: 'left', at: [-0.022, 0, 0], velocity: [0.3, 0, 0], shapes: [{ box: [0.02, 0.02, 0.02] }], density: 8000 },
    { name: 'right', at: [0.024, 0, 0], velocity: [-0.3, 0, 0], shapes: [{ box: [0.02, 0.02, 0.02] }], density: 8000 },
    { name: 'chip', breakable: 1e-9, shapes: [{ hull: chip(-0.003, -0.01), name: 'chip.0' }, { hull: chip(-0.003, 0.0105), name: 'chip.1' }] }] }, { rate: 960 });
  for (let k = 0; k < 200; k++) S.step();
  const P = S.report().options.checks.momentum; S.free();
  assert.ok(P.ok && P.groups > 0, JSON.stringify(P));
});

test('a breakable body given its mass: after its breaks, each piece and what is left are checked against their share of it', () => {
  const floor = { name: 'floor', kind: 'fixed', at: [0, -0.05, 0], shapes: [{ box: [1, 0.05, 1] }] };
  // (a 5 kg tile of three oak boxes, one a piece; and one of pieces of shapes: two boxes of a 3 kg group, a plain oak box, a
  // box of 0.5 kg; each dropped onto a floor, where it breaks)
  const tile = [{ box: [0.05, 0.02, 0.05], at: [-0.1, 0, 0] }, { box: [0.05, 0.02, 0.05], at: [0, 0, 0] }, { box: [0.05, 0.02, 0.05], at: [0.1, 0, 0] }];
  const grouped = [{ box: [0.05, 0.02, 0.05], at: [-0.15, 0, 0], massGroup: 'g', piece: 0 }, { box: [0.05, 0.02, 0.05], at: [-0.05, 0, 0], massGroup: 'g', piece: 1 }, { box: [0.05, 0.02, 0.05], at: [0.05, 0, 0], piece: 2 }, { box: [0.05, 0.02, 0.05], at: [0.15, 0, 0], mass: 0.5, piece: 3 }];
  for (const [what, body] of [['mass 5', { mass: 5, shapes: tile }], ['massGroups', { massGroups: { g: 3 }, shapes: grouped }]]) {
    const M = createMachine(R, { checks: true, bodies: [floor, { name: 'tile', at: [0, 0.3, 0], breakable: 1, ...body }] });
    M.run(1); const broke = M.events.filter(e => e.kind === 'break').length, C = M.report().options.checks; M.free();
    assert.ok(broke >= 2, `${what}: ${broke} broke`);
    assert.ok(C.mass.ok, `${what}: ${JSON.stringify(C.mass)}`);
  }
});

test("a kinematic move's last step is driven: a bat moved in one step strikes a ball", () => {
  // (a bat touching a ball, in no gravity, moved 1 mm in a single step by a rule: the step it moves in gives the ball its
  // speed, from outside the world)
  const M = createMachine(R, { rate: 600, gravity: 0, checks: true, bodies: [{ name: 'bat', kind: 'kinematic', at: [-0.04, 0, 0], shapes: [{ box: [0.02, 0.05, 0.05] }] }, { name: 'ball', at: [0, 0, 0], canSleep: false, shapes: [{ sphere: 0.02 }] }],
    rules: [{ name: 'swing', when: { at: 0.01 }, do: [{ move: { body: 'bat', by: [0.001, 0, 0], seconds: 1 / 600, ease: 'linear' } }] }] });
  M.run(0.1); const E = M.report().options.checks.energy, v = M.body('ball').rb.linvel().x; M.free();
  assert.ok(v > 0.1, `the ball was struck: ${v} m/s`);
  assert.ok(E.ok && E.drivenSteps === 1, JSON.stringify(E));
});

test("what the pieces' own contacts do to two pieces at once is not counted as the step's: two blocks shattering on a bench", () => {
  // (two glued 2 x 2 x 2 blocks of 3 cm hull cubes dropped onto a bench and onto each other: their pieces are pushed apart
  // in pairs, pieces Rapier may not see touching, whose momenta the checks would weigh apart)
  const cube = (x0, y0, z0, s) => { const h = []; for (const x of [x0, x0 + s]) for (const y of [y0, y0 + s]) for (const z of [z0, z0 + s]) h.push(x, y, z); return h; };
  const shapes = []; let i = 0;
  for (const a of [0, 1]) for (const b of [0, 1]) for (const c of [0, 1]) shapes.push({ hull: cube(-0.03 + 0.03 * a, 0.03 * b, -0.03 + 0.03 * c, 0.03), name: `blk.${i++}` });
  const M = createMachine(R, { rate: 600, pieceContacts: true, checks: true, bodies: [
    { name: 'bench', kind: 'fixed', at: [0, -0.05, 0], shapes: [{ box: [0.4, 0.05, 0.4] }] },
    { name: 'blk', at: [0, 0.25, 0], quat: [0.1, 0.2, 0.05, 0.97], breakable: 2, shapes },
    { name: 'blk2', at: [0.02, 0.45, 0.01], quat: [-0.1, 0.3, 0.1, 0.94], velocity: [0, -1, 0], breakable: 2, shapes: shapes.map((s, k) => ({ ...s, name: `blk2.${k}` })) }] }, { rate: 600 });
  M.run(1); const P = M.report().options.checks.momentum; M.free();
  assert.ok(P.ok && P.groups > 0, JSON.stringify(P));
});

test("what the pieces' own contacts do to two pieces at once is not counted as the step's: two pieces of different gravity scales", () => {
  // (a slab 4 cm square with gravity scale 1 set 1 cm into one 6 cm square with none, both breaking at the first touch: the
  // two are pushed apart by their inverse masses, which lifts the one that has weight and lowers the one that has none)
  const slab = w => { const h = []; for (const x of [-w, w]) for (const y of [0, 0.02]) for (const z of [-w, w]) h.push(x, y, z); return h; };
  const M = createMachine(R, { rate: 600, pieceContacts: true, checks: true, bodies: [
    { name: 'low', at: [0, 0, 0], gravityScale: 0, breakable: 1e-9, shapes: [{ hull: slab(0.03), name: 'low.0' }] },
    { name: 'up', at: [0, 0.01, 0], breakable: 1e-9, shapes: [{ hull: slab(0.02), name: 'up.0' }] }] }, { rate: 600 });
  M.run(0.05); const E = M.report().options.checks.energy; M.free();
  assert.ok(E.ok && E.injectedJ > 0, JSON.stringify(E));
});

test('a piece broken off a fixed or kinematic body comes in with its energy: a shelf broken by a dropped ball', () => {
  // (a shelf of two oak boxes 1 m over a floor, glued with 5 N, a steel ball dropped 0.3 m onto it: both boxes break off and
  // fall, their m g h brought into the world by the break, not made by the step; at 1 and 100 units a metre)
  for (const kind of ['fixed', 'kinematic']) for (const scale of [1, 100]) {
    const M = createMachine(R, { checks: true, scale, bodies: [
      { name: 'floor', kind: 'fixed', at: [0, -0.05, 0], shapes: [{ box: [1, 0.05, 1] }] },
      { name: 'shelf', kind, at: [0, 1, 0], breakable: 5, shapes: [{ box: [0.05, 0.01, 0.05], at: [-0.05, 0, 0] }, { box: [0.05, 0.01, 0.05], at: [0.05, 0, 0] }] },
      { name: 'ball', at: [0, 1.3, 0], material: 'steel', shapes: [{ sphere: 0.02 }] }] });
    M.run(1); const E = M.report().options.checks.energy, broke = M.events.filter(e => e.kind === 'break').length; M.free();
    assert.equal(broke, 2, `${kind} at ${scale}: ${broke} broke`);
    assert.ok(E.ok && E.injectedJ > 0, `${kind} at ${scale}: ${JSON.stringify(E)}`);
  }
});

test('bodies pulled up by their gravity: the energy check weighs an excess against their energy by its size, and still catches one', () => {
  // (a slab with gravity scale -1 and one with 1 set 1 cm into each other, breaking at the first touch: their energy is below
  // zero, and Rapier's own 25 uJ was a share of none)
  const slab = w => { const h = []; for (const x of [-w, w]) for (const y of [0, 0.02]) for (const z of [-w, w]) h.push(x, y, z); return h; };
  const M = createMachine(R, { rate: 600, pieceContacts: true, checks: true, bodies: [
    { name: 'low', at: [0, 0, 0], gravityScale: -1, breakable: 1e-9, shapes: [{ hull: slab(0.03), name: 'low.0' }] },
    { name: 'up', at: [0, 0.01, 0], breakable: 1e-9, shapes: [{ hull: slab(0.02), name: 'up.0' }] }] }, { rate: 600 });
  M.run(0.05); const E = M.report().options.checks.energy; M.free();
  assert.ok(E.startJ < 0 && E.ok, JSON.stringify(E));
  // (a box with gravity scale -1 kicked by 0.5 J inside a step: caught)
  const w = new R.World({ x: 0, y: -9.81, z: 0 }); w.timestep = 1 / 240;
  const b = w.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(0, 1, 0).setGravityScale(-1)); w.createCollider(R.ColliderDesc.cuboid(0.05, 0.05, 0.05).setDensity(1000), b);
  const C = createBakeChecks(R, w, { dt: 1 / 240 }); C.add(b, {});
  C.before(); w.step(); C.after();
  C.before(); w.step(); const v = b.linvel(), m = b.mass(); b.setLinvel({ x: Math.sqrt(2 * 0.5 / m), y: v.y, z: v.z }, true); C.after();
  const r = C.report(); w.free();
  assert.equal(r.energy.ok, false, JSON.stringify(r.energy)); assert.ok(Math.abs(r.energy.maxExcessJ - 0.5) < 0.01, JSON.stringify(r.energy));
});

test('two bodies pushed apart from outside the contacts are weighed as one group: an equal and opposite push passes, an unequal one is caught', () => {
  // (two boxes 1 m apart in no gravity, Rapier seeing no contact between them, pushed apart by 0.2 N s each, then by
  // 0.2 and 0.1)
  const w = new R.World({ x: 0, y: 0, z: 0 }); w.timestep = 1 / 240;
  const mk = x => { const b = w.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(x, 1, 0).setCanSleep(false)); w.createCollider(R.ColliderDesc.cuboid(0.05, 0.05, 0.05).setDensity(1000), b); return b; };
  const A = mk(-0.5), B = mk(0.5), C = createBakeChecks(R, w, { dt: 1 / 240, gravity: 0 }); C.add(A, {}); C.add(B, {});
  const kick = (b, J) => { const v = b.linvel(); b.setLinvel({ x: v.x + J / b.mass(), y: v.y, z: v.z }, true); };
  C.before(); w.step(); kick(A, -0.2); kick(B, 0.2); C.pair(A, B); C.after();
  let r = C.report().momentum;
  assert.ok(r.ok && r.groups === 1 && r.bodies === 2, JSON.stringify(r));
  C.before(); w.step(); kick(A, -0.2); kick(B, 0.1); C.pair(A, B); C.after();
  r = C.report().momentum; w.free();
  assert.ok(!r.ok && r.over === 1 && r.groups === 2 && r.bodies === 4, JSON.stringify(r));
});

test('a body given its mass, a thin folded plate and a box, broken apart: each piece holds the share its own volume gives', () => {
  // (the plate's fold, which Rapier merges flat, would give it 9 % less than its share were the mass spread by Rapier's volume)
  const roof = []; for (const x of [-0.1, 0, 0.1]) for (const z of [-0.05, 0.05]) roof.push(x, 0, z, x, 0.003 - Math.abs(x) * Math.tan(0.012), z);
  const M = createMachine(R, { checks: true, bodies: [{ name: 'floor', kind: 'fixed', at: [0, -0.05, 0], shapes: [{ box: [1, 0.05, 1] }] },
    { name: 'b', at: [0, 0.3, 0], mass: 1, breakable: 1, shapes: [{ hull: roof, at: [-0.15, 0, 0] }, { box: [0.05, 0.006, 0.02], at: [0.15, 0, 0] }] }] });
  M.run(1); const broke = M.events.filter(e => e.kind === 'break').length, C = M.report().options.checks; M.free();
  assert.ok(broke >= 1, `${broke} broke`);
  assert.ok(C.mass.ok, JSON.stringify(C.mass));
});

// (a machine body of each kind dropped onto a floor with its checks, at 1 and 100 units a metre: its mass, and the check's)
const weighed = async (body, scale) => {
  const { getRapier } = await import('../../src/host/physics.js'), Rp = await getRapier();
  const M = createMachine(Rp, { scale, checks: true, bodies: [{ name: 'floor', kind: 'fixed', shapes: [{ box: [1, 0.01, 1] }] }, { name: 'b', at: [0, 1, 0], ...body }] });
  M.run(0.2);
  const mass = M.body('b').rb.mass(), C = M.report().options.checks; M.free();
  return { mass, C };
};

test("a machine's rounded box weighs its own volume, and the mass check agrees", async () => {
  // (oak, 720 kg/m^3; a cube 4 cm inside rounded by 1 cm: Rapier's round cuboid took its mass from the inner box, 0.04608 kg,
  // a third of the 0.1454 kg of its rounded volume)
  const kg = 720 * (6.4e-5 + 8 * 0.01 * 3 * 4e-4 + 2 * Math.PI * 1e-4 * 0.06 + 4 / 3 * Math.PI * 1e-6);
  for (const scale of [1, 100]) {
    const { mass, C } = await weighed({ shapes: [{ roundBox: [0.02, 0.02, 0.02, 0.01] }] }, scale);
    assert.ok(Math.abs(mass - kg) < 1e-4 * kg, `at ${scale}: ${mass} kg against ${kg}`);
    assert.equal(C.mass.ok, true, `at ${scale}: ${JSON.stringify(C.mass.bad)}`);
  }
});

test("a machine's sensor weighs nothing on a body with solid shapes; a body all sensors carries its mass on them; the mass check agrees", async () => {
  // (a 3 cm sensor ball on a 4 cm oak box added 0.0814 kg to it, given a mass or not)
  const boxKg = 720 * 6.4e-5, ballKg = 720 * 4 / 3 * Math.PI * 0.03 ** 3;
  const cases = [
    ['sensor', { shapes: [{ box: [0.02, 0.02, 0.02] }, { sphere: 0.03, sensor: true }] }, boxKg],
    ['sensor, mass given', { mass: 0.5, shapes: [{ box: [0.02, 0.02, 0.02] }, { sphere: 0.03, sensor: true }] }, 0.5],
    ['sensor, a group', { massGroups: { g: 0.3 }, shapes: [{ box: [0.02, 0.02, 0.02], massGroup: 'g' }, { sphere: 0.03, sensor: true, massGroup: 'g' }] }, 0.3],
    // (a body all sensors carries its mass on them, as before: their density's, or the mass given it)
    ['all sensors', { shapes: [{ sphere: 0.03, sensor: true }] }, ballKg],
    ['all sensors, mass given', { mass: 0.2, shapes: [{ sphere: 0.03, sensor: true }] }, 0.2],
  ];
  for (const scale of [1, 100]) for (const [what, body, kg] of cases) {
    const { mass, C } = await weighed(body, scale);
    assert.ok(Math.abs(mass - kg) < 1e-4 * kg, `${what} at ${scale}: ${mass} kg against ${kg}`);
    assert.equal(C.mass.ok, true, `${what} at ${scale}: ${JSON.stringify(C.mass.bad)}`);
  }
});

test("what is left of a breakable machine body once its solid pieces are all off, a sensor, keeps its mass and falls", async () => {
  // (two 2 cm boxes glued as a breakable body with a 5 cm sensor ball, dropped from 0.3 m: both boxes break off on the
  // floor; the sensor left, with no mass, went on at the speed it had, up to 0.749 m, and no gravity. It now carries its
  // own mass, 0.377 kg of oak, and falls, the checks on or off; the energy that mass brings in mid-step is told to the
  // checks, which counted it as made, 5.44 J, 0.97 of the run's)
  const { getRapier } = await import('../../src/host/physics.js'), Rp = await getRapier();
  const kg = 720 * 4 / 3 * Math.PI * 0.05 ** 3;
  for (const checks of [true, false]) {
    const M = createMachine(Rp, { checks, bodies: [{ name: 'floor', kind: 'fixed', shapes: [{ box: [1, 0.01, 1] }] }, { name: 'b', at: [0, 0.3, 0], breakable: 0.001, shapes: [{ box: [0.01, 0.01, 0.01], at: [-0.015, 0, 0] }, { box: [0.01, 0.01, 0.01], at: [0.015, 0, 0] }, { sphere: 0.05, sensor: true }] }] });
    M.run(1);
    const mass = M.body('b').rb.mass(), y = M.pose('b').p[1], C = checks ? M.report().options.checks : null; M.free();
    assert.ok(Math.abs(mass - kg) < 1e-4 * kg, `checks ${checks}: ${mass} kg against ${kg}`);
    assert.ok(y < -1, `checks ${checks}: it fell (a sensor, through the floor): ${y}`);
    if (checks) {
      assert.equal(C.mass.ok, true, JSON.stringify(C.mass.bad));
      assert.equal(C.energy.ok, true, JSON.stringify(C.energy));
      assert.equal(C.ok, true, JSON.stringify(C));
    }
  }
});

test("a rounded box with a half-extent and a radius of 0 has no volume: no mass, a finite inertia, nothing NaN after a step", async () => {
  // (a flat square of no thickness, [0.1, 0, 0.1, 0]: its own inertia divided by its volume, 0, and set NaN on the body;
  // on its own the body read NaN, and with a 4 cm box it stood still in the air, its inertia read 0, 0, 0)
  const { getRapier } = await import('../../src/host/physics.js'), Rp = await getRapier();
  const finite = v => [v.x, v.y, v.z].every(Number.isFinite);
  for (const scale of [1, 100]) for (const [what, shapes] of [['alone', [{ roundBox: [0.1, 0, 0.1, 0] }]], ['with a box', [{ roundBox: [0.1, 0, 0.1, 0] }, { box: [0.02, 0.02, 0.02], at: [0.2, 0, 0] }]]]) {
    const M = createMachine(Rp, { scale, checks: true, bodies: [{ name: 'floor', kind: 'fixed', shapes: [{ box: [1, 0.01, 1] }] }, { name: 'b', at: [0, 0.3, 0], shapes }] });
    const rb = M.body('b').rb, J0 = rb.principalInertia(), m = rb.mass();
    M.run(0.25);
    const J = rb.principalInertia(), all = [J0, J, rb.invPrincipalInertia(), rb.translation(), rb.linvel(), rb.angvel()], y = M.pose('b').p[1], C = M.report().options.checks; M.free();
    assert.ok(all.every(finite), `${what} at ${scale}: ${JSON.stringify(all)}`);
    if (what === 'alone') assert.equal(m, 0, `${what} at ${scale}: ${m} kg`);
    else {
      assert.ok(Math.abs(m - 720 * 6.4e-5) < 1e-6 && J.x > 0, `${what} at ${scale}: ${m} kg, inertia ${JSON.stringify(J)}`);
      assert.ok(y < 0.1, `${what} at ${scale}: it fell to the floor: ${y}`);
      assert.equal(C.mass.ok, true, JSON.stringify(C.mass.bad));
    }
  }
});

test("a rounded plate, rod or ball (a half-extent of 0) turns as its own shape does; a body with a mass and no inertia is flagged", async () => {
  // (Rapier's inner box has no volume, so a mass set on it had no inertia: the rod landed upright and never tipped)
  const kg = r => 720 * (8 * r[0] * r[1] * r[2] + 8 * r[3] * (r[0] * r[1] + r[1] * r[2] + r[2] * r[0]) + 2 * Math.PI * r[3] ** 2 * (r[0] + r[1] + r[2]) + 4 / 3 * Math.PI * r[3] ** 3);
  // (the ball's is a ball's, 2/5 m r^2; the plate's about its normal the sum of its others', as a thin plate's is; the rod's
  // about its length far less than across it)
  for (const scale of [1, 100]) {
    const { getRapier } = await import('../../src/host/physics.js'), Rp = await getRapier();
    const inertia = rb => { const M = createMachine(Rp, { scale, checks: true, bodies: [{ name: 'b', at: [0, 1, 0], shapes: [{ roundBox: rb }] }] }); const e = M.body('b'), J = e.rb.principalInertia(), m = e.rb.mass(), ok = M.report().options.checks.mass.ok; M.free(); return { m, J: [J.x, J.y, J.z].map(v => v / scale ** 2), ok }; };
    const b = inertia([0, 0, 0, 0.02]), p = inertia([0.1, 0, 0.1, 0.005]), rod = inertia([0, 0.1, 0, 0.01]);
    assert.ok(Math.abs(b.m - kg([0, 0, 0, 0.02])) < 1e-6 && b.J.every(x => Math.abs(x - 0.4 * b.m * 0.02 ** 2) < 1e-3 * x), `ball at ${scale}: ${JSON.stringify(b)}`);
    assert.ok(Math.abs(p.J[1] - (p.J[0] + p.J[2])) < 0.01 * p.J[1] && p.J[0] > 0, `plate at ${scale}: ${JSON.stringify(p)}`);
    assert.ok(rod.J[1] > 0 && rod.J[0] > 30 * rod.J[1], `rod at ${scale}: ${JSON.stringify(rod)}`);
    assert.ok(b.ok && p.ok && rod.ok);
  }
  // (and the check: a body given a mass with no inertia)
  const w = new R.World({ x: 0, y: -9.81, z: 0 }), body = w.createRigidBody(R.RigidBodyDesc.dynamic());
  w.createCollider(R.ColliderDesc.ball(0.1).setMassProperties(1, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }), body);
  const C = createBakeChecks(R, w, { dt: 1 / 240 }); C.add(body, {});
  const r = C.report(); w.free();
  assert.equal(r.mass.ok, false); assert.match(JSON.stringify(r.mass.bad), /can never turn/);
});

test("with density 0, a mass given a body is shared by its rounded boxes' own volumes", async () => {
  // (a 4 cm box and a 4 cm cube rounded by 1 cm, both of density 0, the body given 1 kg: Rapier's inner box made them
  // equal, 0.5 kg each; by their volumes 6.4e-5 and 2.02e-4 m^3, 0.241 and 0.759 kg)
  const vb = 6.4e-5, vr = 6.4e-5 + 8 * 0.01 * 3 * 4e-4 + 2 * Math.PI * 1e-4 * 0.06 + 4 / 3 * Math.PI * 1e-6;
  for (const scale of [1, 100]) {
    const { getRapier } = await import('../../src/host/physics.js'), Rp = await getRapier();
    const M = createMachine(Rp, { scale, checks: true, bodies: [{ name: 'b', at: [0, 1, 0], mass: 1, shapes: [{ box: [0.02, 0.02, 0.02], density: 0 }, { roundBox: [0.02, 0.02, 0.02, 0.01], density: 0, at: [0.1, 0, 0] }] }] });
    const ms = M.body('b').cols.map(c => c.mass()), ok = M.report().options.checks.mass.ok; M.free();
    assert.ok(Math.abs(ms[0] - vb / (vb + vr)) < 1e-4 && Math.abs(ms[1] - vr / (vb + vr)) < 1e-4, `at ${scale}: ${ms}`);
    assert.equal(ok, true);
  }
});

test("a sensor's own mass on a body with solid shapes is not given it, whatever the densities", async () => {
  // (density 0 on the body: the sensor's own 0.2 kg was set on it, 0.7 kg in all against the 0.5 the check expects)
  for (const body of [{ density: 0, shapes: [{ box: [0.02, 0.02, 0.02], mass: 0.5 }, { sphere: 0.03, sensor: true, mass: 0.2 }] }, { shapes: [{ box: [0.02, 0.02, 0.02], mass: 0.5 }, { sphere: 0.03, sensor: true, mass: 0.2, density: 0 }] }]) {
    const { mass, C } = await weighed(body, 1);
    assert.ok(Math.abs(mass - 0.5) < 1e-6, `${mass} kg`);
    assert.equal(C.mass.ok, true, JSON.stringify(C.mass.bad));
  }
});
