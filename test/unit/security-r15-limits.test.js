// Security round 15 (the limit helpers): a count below zero or not a number fits nothing. Before, plannedFits, plannedWork
// and a work counter compared only against the top (!(x <= limit)), so a product with a factor below zero (a bound given
// the wrong way round) passed every check, and a counter given a negative amount ran backwards. Each failed before its fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plannedFits, plannedWork, workCounter, GEO_LIMITS } from '../../src/geo/limits.js';

const overLimit = (fn, what) => assert.throws(fn, e => e.code === 'over_limit', what);

test('plannedFits refuses a count below zero or not a number', () => {
  for (const v of [-1, -1e9, NaN, -Infinity]) for (const k of ['points', 'prims', 'vertices', 'values']) overLimit(() => plannedFits(GEO_LIMITS, { [k]: v }), `${k} ${v}`);
  plannedFits(GEO_LIMITS, { points: 0, prims: 10, values: 100 });
  plannedFits(GEO_LIMITS, { points: undefined });
});

test('plannedWork refuses work below zero or not a number', () => {
  for (const v of [-1, -5e12, NaN]) overLimit(() => plannedWork(null, 'crag', v), String(v));
  plannedWork(null, 'crag', 0);
  plannedWork(null, 'crag', 1000);
});

test('a work counter never runs backwards: an amount below zero or not a number is refused', () => {
  const w = workCounter(null, 'crag');
  w.add(2 ** 20);
  overLimit(() => w.add(-(2 ** 20)), 'a negative amount');
  overLimit(() => w.add(NaN), 'NaN');
  assert.equal(w.total, 2 ** 20);
  overLimit(() => w.add(1), 'past the budget');
});
