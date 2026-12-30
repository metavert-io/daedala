// The bubble mode's rise law, exported for callers that move bubbles with forces of their own (bubbleRiseJS): Stokes's
// terminal speed for the smallest (2 g r^2 / 9 nu), about 24 cm/s for a few millimetres, spherical caps beyond, and never
// slower as a bubble grows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bubbleRiseJS } from '../../src/solvers/particles.js';

test('bubble rise: Stokes when tiny, about 24 cm/s at millimetres, caps beyond, never slower as it grows', () => {
  const r = 50e-6, stokes = 2 * 9.81 * r * r / (9 * 1.0e-6);
  assert.ok(Math.abs(bubbleRiseJS(r) - stokes) / stokes < 1e-9, `${bubbleRiseJS(r)} vs ${stokes}`);
  for (const a of [0.001, 0.002]) assert.equal(bubbleRiseJS(a), 0.24);
  assert.ok(Math.abs(bubbleRiseJS(0.01) - 0.711 * Math.sqrt(2 * 9.81 * 0.01)) < 1e-9);
  let prev = 0;
  for (let a = 1e-5; a < 0.02; a *= 1.05) { const w = bubbleRiseJS(a); assert.ok(w >= prev - 1e-12, `slower at ${a}`); prev = w; }
});
