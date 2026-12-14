// Waking what a rule acts on (wakeOnRule, edition 2's default): a body asleep since the start wakes when a rule acts on it
// or on a joint, gear, rack or rope attached to it, so a part that moves only late needs no canSleep: false; with it off
// (edition 1) only the body an action names wakes, as before. And a gear naming a joint where a body goes says which bodies
// that joint joins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { createMachine } from '../../src/solvers/machine.js';
import { getRapier } from '../../src/host/physics.js';
import { tempDir } from './helpers.js';

const run = async settings => {
  const r = await cook(graph('t', g => g.machine('run', [], settings)), { cacheDir: tempDir(), keepGoing: true });
  if (!r.values.get('run')) throw r.errors?.[0] ?? new Error('no result');
  return r.values.get('run').detail.machine;
};

// a cord, slack, from a latch (fixed until a rule releases it) to a weight lying asleep on the floor; a second weight asleep
// on a hinge whose other body is the first; at 2 s a rule releases the latch
const tied = wakeOnRule => ({ rate: 300, wakeOnRule,
  bodies: [{ name: 'floor', kind: 'fixed', at: [0, -0.05, 0], shapes: [{ box: [2, 0.05, 2] }] },
    { name: 'latch', kind: 'fixed', at: [0, 0.5, 0], shapes: [{ box: [0.02, 0.02, 0.02] }] },
    { name: 'weight', at: [0.3, 0.02, 0], shapes: [{ box: [0.02, 0.02, 0.02] }] },
    { name: 'tag', at: [0.36, 0.02, 0], shapes: [{ box: [0.02, 0.02, 0.02] }] }],
  joints: [{ name: 'link', kind: 'ball', a: 'tag', b: 'weight', at: [0.33, 0.02, 0] }],
  ropes: [{ name: 'cord', ends: [{ body: 'latch' }, { body: 'weight' }], slack: 0.3 }],
  rules: [{ name: 'go', when: { at: 2 }, do: [{ release: 'latch' }] }] });
const asleepAfter = async wakeOnRule => {
  const M = createMachine(await getRapier(), tied(wakeOnRule), { rate: 300 }), at = {};
  for (let k = 1; k <= 300 * 2.05; k++) { M.step(); if (k === 300 * 1.9) at.before = ['weight', 'tag'].map(n => M.body(n).rb.isSleeping()); }
  at.after = ['weight', 'tag'].map(n => M.body(n).rb.isSleeping()); M.free();
  return at;
};

test('a rule acting on a body wakes what is tied to it (wakeOnRule): a weight on a slack cord, and what is jointed to that', async () => {
  const on = await asleepAfter(true), off = await asleepAfter(false);
  assert.deepEqual(on.before, [true, true], 'both lie asleep before the rule');
  assert.deepEqual(on.after, [false, false], 'with wakeOnRule the rule wakes the weight on the cord and the tag jointed to it');
  assert.deepEqual(off.after, [true, true], 'without, a slack cord wakes nothing until it pulls (edition 1, as before)');
});

test('waking spreads to what is attached: a gear train asleep turns when a rule sets a motor on its first wheel\'s axle', async () => {
  const d = await run({ seconds: 0.5, rate: 600, wakeOnRule: true,
    bodies: [{ name: 'w1', at: [0, 0.3, 0], sleep: true, shapes: [{ cylinder: [0.005, 0.02], rotate: [90, 0, 0] }] },
      { name: 'w2', at: [0.06, 0.3, 0], sleep: true, shapes: [{ cylinder: [0.005, 0.04], rotate: [90, 0, 0] }] }],
    joints: [{ name: 'a1', kind: 'hinge', a: 'w1', axis: [0, 0, 1] }, { name: 'a2', kind: 'hinge', a: 'w2', axis: [0, 0, 1] }],
    gears: [{ name: 'mesh', a: 'w1', b: 'w2', ratio: -0.5 }],
    rules: [{ name: 'go', when: { at: 0.1 }, do: [{ motor: { joint: 'a1', speed: 180, force: 1 } }] }],
    measures: [{ name: 'w2', kind: 'angle', of: 'a2' }] });
  assert.ok(Math.abs(d.measures.w2.min) + Math.abs(d.measures.w2.max) > 20, `the second wheel turned: ${d.measures.w2.min}..${d.measures.w2.max} deg`);
});

test('a gear that names a joint where a body goes says which bodies that joint joins', async () => {
  await assert.rejects(run({ seconds: 0.1, bodies: [{ name: 'w1', shapes: [{ sphere: 0.01 }] }, { name: 'w2', at: [0.1, 0, 0], shapes: [{ sphere: 0.01 }] }],
    joints: [{ name: 'axle1', kind: 'hinge', a: 'w1' }], gears: [{ name: 'mesh', a: 'axle1', b: 'w2' }] }),
  e => /axle1.*joint.*joins w1 to the world/.test(e.message) || (console.log(e.message), false));
});
