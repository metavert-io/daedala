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
