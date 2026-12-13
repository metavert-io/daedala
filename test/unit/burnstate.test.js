// burnstate: thin fuel catches and burns first, dry before wet, char left and glowing away, limbs breaking where they hang.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBurnState, preignition } from '../../src/solvers/burnstate.js';

const run = (b, flux, seconds, dt = 0.05) => { const ev = []; for (let t = 0; t < seconds; t += dt) ev.push(...b.step(flux, dt).map(e => ({ ...e, t }))); return ev; };

test('the heat of preignition is Rothermel\'s', () => {
  assert.equal(preignition(0), 250);
  assert.ok(Math.abs(preignition(1) - 1366) < 1e-9);
});

test('in the same flame a needle catches in seconds, a twig later, a limb much later, the bole only chars its skin', () => {
  // a needle (r 0.5 mm), a twig (3 mm), a limb (2 cm), the bole (30 cm), each 1 kg, 10 % moisture, in a 100 kW/m^2 flame
  const r = [0.0005, 0.003, 0.02, 0.3];
  const b = createBurnState({ mass: [1, 1, 1, 1], sav: r.map(v => 2 / v), moisture: [0.1, 0.1, 0.1, 0.1] });
  const ev = run(b, 100, 300), when = i => ev.find(e => e.kind === 'catch' && e.element === i)?.t ?? Infinity;
  assert.ok(when(0) < 1, `needle catches at ${when(0).toFixed(2)} s`);
  assert.ok(when(0) < when(1) && when(1) < when(2) && when(2) < when(3), `in order: ${[0, 1, 2, 3].map(when).map(v => v.toFixed(1))}`);
  // the needle is gone; the bole has lost only its outer shell
  assert.equal(b.state[0], 4);
  assert.ok(b.mass[3] > 0.9, `bole keeps ${b.mass[3].toFixed(3)} of its mass`);
});

test('wet fuel takes longer to catch, in proportion to its heat of preignition', () => {
  const b = createBurnState({ mass: [1, 1], sav: [4000, 4000], moisture: [0.05, 1.2] });
  const ev = run(b, 50, 30, 0.01), t = i => ev.find(e => e.kind === 'catch' && e.element === i).t;
  const ratio = t(1) / t(0), expect = preignition(1.2) / preignition(0.05);
  assert.ok(Math.abs(ratio / expect - 1) < 0.05, `ratio ${ratio.toFixed(2)} vs ${expect.toFixed(2)}`);
});

test('burning leaves char that glows away; mass only goes down', () => {
  const b = createBurnState({ mass: [2], sav: [600], moisture: [0.1], charYield: 0.25 });
  let last = 2, peakChar = 0;
  for (let k = 0; k < 4000; k++) { b.step(80, 0.25); assert.ok(b.mass[0] <= last + 1e-6, 'mass never rises'); last = b.mass[0]; peakChar = Math.max(peakChar, b.charLeft()); }
  assert.ok(peakChar > 0.3 && peakChar <= 0.5 + 1e-6, `char peaked at ${peakChar.toFixed(3)} kg (a quarter of 2 kg at most)`);
  assert.ok(b.charLeft() < peakChar, 'and then glows away');
});

test('a limb breaks off once the wood it hangs from has burned through; a thick one holds', () => {
  // two limbs on a bole: a thin one (1 cm at its base) and a thick one (8 cm); each three segments
  const sav = [2 / 0.3, 2 / 0.01, 2 / 0.008, 2 / 0.006, 2 / 0.08, 2 / 0.07, 2 / 0.06];
  const b = createBurnState({ mass: [50, 0.2, 0.15, 0.1, 6, 5, 4], sav, moisture: sav.map(() => 0.15), parent: [-1, 0, 1, 2, 0, 4, 5], limb: [-1, 1, 1, 1, 2, 2, 2], P: new Float32Array(21) });
  const ev = run(b, 90, 240);
  const br = ev.filter(e => e.kind === 'break');
  assert.ok(br.some(e => e.limb === 1), 'the thin limb fell');
  assert.ok(!br.some(e => e.limb === 2), 'the thick limb held');
  const e = br.find(x => x.limb === 1); assert.deepEqual(e.elements, [1, 2, 3]);
});
