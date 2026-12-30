// A breakable machine body's pieces are what they were on it: a piece broken off falls with its body's gravity scale.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import R from '@dimforge/rapier3d-simd-compat';
import { createMachine } from '../../src/solvers/machine.js';

await R.init();
const dynamicBodies = M => { const out = []; M.world.bodies.forEach(b => { if (b.isDynamic()) out.push(b); }); return out; };

test("a piece broken off keeps its body's gravity scale: a floating tile broken against a wall stays afloat", () => {
  // (a tile with no weight, gravity scale 0, sliding at 1 m/s into a wall: its pieces break off there and nothing pulls
  // them down; one shape a piece, and pieces of shapes grouped by piece:)
  for (const grouped of [false, true]) {
    const shapes = grouped ? [{ box: [0.05, 0.02, 0.05], at: [-0.05, 0, 0], piece: 0 }, { box: [0.05, 0.02, 0.05], at: [0.05, 0, 0], piece: 1 }] : [{ box: [0.05, 0.02, 0.05], at: [-0.05, 0, 0] }, { box: [0.05, 0.02, 0.05], at: [0.05, 0, 0] }];
    const M = createMachine(R, { bodies: [{ name: 'wall', kind: 'fixed', at: [0.3, 0.5, 0], shapes: [{ box: [0.05, 0.5, 0.5] }] }, { name: 'tile', at: [0, 0.5, 0], gravityScale: 0, velocity: [1, 0, 0], breakable: 1, shapes }] });
    M.run(0.6);
    const broke = M.events.filter(e => e.kind === 'break').length, bodies = dynamicBodies(M).map(b => ({ gs: b.gravityScale(), y: b.translation().y }));
    M.free();
    const what = grouped ? 'pieces of shapes' : 'one shape a piece';
    assert.ok(broke >= 1, `${what}: ${broke} broke`);
    // (the strike turns the pieces and sends them off the wall a few centimetres; falling for the half second after it would
    // take one down more than a metre: 0.1 m between them, chosen)
    for (const b of bodies) { assert.equal(b.gs, 0, `${what}: ${JSON.stringify(bodies)}`); assert.ok(Math.abs(b.y - 0.5) < 0.1, `${what}: ${JSON.stringify(bodies)}`); }
  }
});

test('a breakable body given its mass keeps it through its breaks: the whole, a group of its shapes, a shape', () => {
  const floor = { name: 'floor', kind: 'fixed', at: [0, -0.05, 0], shapes: [{ box: [1, 0.05, 1] }] };
  const total = M => dynamicBodies(M).reduce((a, b) => a + b.mass(), 0);
  // (a 5 kg tile of three oak boxes, one a piece, dropped onto a floor: it breaks into all three)
  const tile = [{ box: [0.05, 0.02, 0.05], at: [-0.1, 0, 0] }, { box: [0.05, 0.02, 0.05], at: [0, 0, 0] }, { box: [0.05, 0.02, 0.05], at: [0.1, 0, 0] }];
  // (and one of pieces of shapes: two boxes of a 3 kg group, a plain oak box, a box of 0.5 kg)
  const grouped = [{ box: [0.05, 0.02, 0.05], at: [-0.15, 0, 0], massGroup: 'g', piece: 0 }, { box: [0.05, 0.02, 0.05], at: [-0.05, 0, 0], massGroup: 'g', piece: 1 }, { box: [0.05, 0.02, 0.05], at: [0.05, 0, 0], piece: 2 }, { box: [0.05, 0.02, 0.05], at: [0.15, 0, 0], mass: 0.5, piece: 3 }];
  for (const [what, body] of [['mass 5', { mass: 5, shapes: tile }], ['massGroups', { massGroups: { g: 3 }, shapes: grouped }]]) {
    const M = createMachine(R, { bodies: [floor, { name: 'tile', at: [0, 0.3, 0], breakable: 1, ...body }] });
    M.step(); const m0 = total(M); M.run(1);
    const broke = M.events.filter(e => e.kind === 'break').length, m1 = total(M); M.free();
    assert.ok(broke >= 2, `${what}: ${broke} broke`);
    assert.ok(Math.abs(m1 / m0 - 1) < 1e-5, `${what}: ${m0} kg before it broke, ${m1} kg after ${broke} breaks`);
  }
});

test("a piece broken off is its body in all but its place: damping, the motions it may make, dominance, and whether it may sleep", () => {
  // (a tile damped 0.5 and 0.7, held at its height (y locked), turning only about y, dominance 3, slid at 2 m/s into a wall
  // where a piece breaks off; one shape a piece, and pieces of shapes)
  for (const grouped of [false, true]) {
    const shapes = grouped ? [{ box: [0.05, 0.02, 0.05], at: [-0.05, 0, 0], piece: 0 }, { box: [0.05, 0.02, 0.05], at: [0.05, 0, 0], piece: 1 }] : [{ box: [0.05, 0.02, 0.05], at: [-0.05, 0, 0] }, { box: [0.05, 0.02, 0.05], at: [0.05, 0, 0] }];
    const M = createMachine(R, { bodies: [{ name: 'wall', kind: 'fixed', at: [0.3, 0.5, 0], shapes: [{ box: [0.05, 0.5, 0.5] }] },
      { name: 'tile', at: [0, 0.5, 0], velocity: [2, 0, 0], damping: [0.5, 0.7], translations: [true, false, true], rotations: [false, true, false], breakable: 1, shapes }] });
    M.body('tile').rb.setDominanceGroup(3);
    M.run(1);
    const what = grouped ? 'pieces of shapes' : 'one shape a piece', broke = M.events.filter(e => e.kind === 'break').length;
    const bodies = dynamicBodies(M).filter(b => b.numColliders() > 0).map(b => { const im = b.effectiveInvMass(), ii = b.effectiveWorldInvInertia(); return { ld: b.linearDamping(), ad: b.angularDamping(), dom: b.dominanceGroup(), invMassY: im.y, invInertiaXZ: [ii.m11, ii.m33], y: b.translation().y }; });
    M.free();
    assert.ok(broke >= 1 && bodies.length >= 2, `${what}: ${broke} broke`);
    for (const b of bodies) {
      const s = `${what}: ${JSON.stringify(bodies)}`;
      assert.ok(Math.abs(b.ld - 0.5) < 1e-6 && Math.abs(b.ad - 0.7) < 1e-6 && b.dom === 3, s);
      assert.ok(b.invMassY === 0 && b.invInertiaXZ[0] === 0 && b.invInertiaXZ[1] === 0 && Math.abs(b.y - 0.5) < 1e-4, s);
    }
  }
  // (a tile that may not sleep, dropped onto a floor where both its boxes break off: after 4 s at rest neither sleeps, where a
  // tile that may sleeps)
  for (const canSleep of [true, false]) {
    const M = createMachine(R, { bodies: [{ name: 'floor', kind: 'fixed', at: [0, -0.05, 0], shapes: [{ box: [1, 0.05, 1] }] },
      { name: 'tile', at: [0, 0.3, 0], breakable: 1, canSleep, shapes: [{ box: [0.05, 0.02, 0.05], at: [-0.05, 0, 0] }, { box: [0.05, 0.02, 0.05], at: [0.05, 0, 0] }] }] });
    M.run(4); const broke = M.events.filter(e => e.kind === 'break').length, asleep = dynamicBodies(M).filter(b => b.numColliders() > 0).map(b => b.isSleeping()); M.free();
    assert.equal(broke, 2, `canSleep ${canSleep}: ${broke} broke`);
    assert.deepEqual(asleep, [canSleep, canSleep], `canSleep ${canSleep}: asleep ${asleep}`);
  }
});

test("a body's set mass is spread over its shapes by their own volumes, not by Rapier's: a thin folded plate and a box", () => {
  // (a 0.2 x 0.1 m plate 3 mm thick at its fold and 1.8 mm at its ends, 4.8e-5 m^3, whose fold Rapier merges flat (4.0e-5
  // m^3), beside a box of the same 4.8e-5 m^3: each holds half the body's mass, or of its group's)
  const roof = []; for (const x of [-0.1, 0, 0.1]) for (const z of [-0.05, 0.05]) roof.push(x, 0, z, x, 0.003 - Math.abs(x) * Math.tan(0.012), z);
  const shapes = [{ hull: roof, at: [-0.15, 0, 0], massGroup: 'g' }, { box: [0.05, 0.006, 0.02], at: [0.15, 0, 0], massGroup: 'g' }];
  for (const [what, body, each] of [['mass 1', { mass: 1 }, 0.5], ['massGroups 3', { massGroups: { g: 3 } }, 1.5]]) for (const scale of [1, 100]) {
    const M = createMachine(R, { scale, bodies: [{ name: 'b', at: [0, 1, 0], shapes, ...body }] });
    const rb = M.body('b').rb, m = [rb.collider(0).mass(), rb.collider(1).mass()]; M.free();
    assert.ok(m.every(x => Math.abs(x / each - 1) < 1e-3), `${what} at ${scale}: ${m.join(', ')} kg, ${each} kg each`);
  }
});
