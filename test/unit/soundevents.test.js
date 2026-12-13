// The solvers' events as sounds: crowns that take fire swell the roar, limbs that break crack by their size, the roar
// follows the heat released and its roughness the change in it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSoundEvents } from '../../src/sound/events.js';

test('events become one-shots of the right kind and size; the roar follows the heat', () => {
  const s = createSoundEvents();
  s.fromSpread([{ kind: 'surface', cell: 1 }, { kind: 'crown', cell: 2 }, { kind: 'torch', cell: 3 }], e => [e.cell, 0, 0], e => e.cell * 2000);
  s.fromBurn([{ kind: 'break', mass: 0.2, centre: [0, 5, 0] }, { kind: 'break', mass: 30, centre: [0, 9, 0] }], () => [0, 0, 0]);
  const { shots } = s.drain();
  assert.deepEqual(shots.map(x => x.kind), ['whoomp', 'whoomp', 'crack', 'crack']);
  assert.ok(shots[0].size > shots[1].size, 'a crown fire is bigger than a torching tree');
  assert.ok(shots[3].size > shots[2].size && shots[3].strength > shots[2].strength, 'a big limb cracks louder');
  assert.equal(s.drain().shots.length, 0, 'drained');
  for (let k = 0; k < 120; k++) s.fromCombustion([{ burn: 30 }], 1 / 60);
  const steady = s.drain();
  assert.ok(steady.roar > 0.6 && steady.roughness < 0.05, `steady fire: roar ${steady.roar.toFixed(2)}, rough ${steady.roughness.toFixed(3)}`);
  for (let k = 0; k < 60; k++) s.fromCombustion([{ burn: k % 2 ? 40 : 10 }], 1 / 60);
  assert.ok(s.drain().roughness > 0.5, 'a flickering fire is rough');
});
