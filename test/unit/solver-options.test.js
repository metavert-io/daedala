// A solver's options checked by name (src/solvers/options.js): one it does not know, or cannot do as asked, stops the run;
// every option the checked solver reads is one its checker knows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkSWE } from '../../src/solvers/swe.js';
import { checkRide } from '../../src/solvers/surfboard.js';
import { checkPlan } from '../../src/solvers/surfline.js';

const src = f => readFileSync(new URL(`../../src/solvers/${f}.js`, import.meta.url), 'utf8');
const reads = (code, name) => [...new Set([...code.matchAll(new RegExp(`(?<![\\w.])${name}\\??\\.([a-zA-Z]+)`, 'g'))].map(m => m[1]))];
const grid = { nx: 4, nz: 4, dx: 1, bed: new Float32Array(16), water: new Float32Array(16) };

test('checkSWE: an unknown option, dispersion at order 1 and the solver\'s breaking without it stop; what the surf zone asks passes', () => {
  const surf = { ...grid, order: 2, limiter: 'mc', dispersion: { split: true }, manning: 0.03, dry: 1e-4, origin: [0, 0], sea: { weight: new Float32Array(16), mean: 0.2, rate: 6, level: () => 0, velocity: () => 0, seaOnly: true }, surf: { scale: 10, solverBreaking: true } };
  assert.equal(checkSWE(surf), surf);
  assert.throws(() => checkSWE({ ...surf, disperson: true }), /no option 'disperson'/);
  assert.throws(() => checkSWE({ ...surf, dispersion: { spilt: true } }), /dispersion: no option 'spilt'/);
  assert.throws(() => checkSWE({ ...surf, surf: { scal: 10 } }), /surf: no option 'scal'/);
  assert.throws(() => checkSWE({ ...grid, dispersion: true }), /order 2/);
  assert.throws(() => checkSWE({ ...grid, order: 2, surf: { solverBreaking: true } }), /needs dispersion/);
  // (an option left undefined is one not asked for)
  checkSWE({ ...grid, typo: undefined });
});

test('checkRide and checkPlan: an unknown option, phase or phase setting stops', () => {
  checkRide({ t: 0, inertia: true, continuous: true });
  assert.throws(() => checkRide({ inertai: true }), /createRide: no option 'inertai'/);
  const plan = { start: {}, phases: [{ kind: 'station', at: [0, 0], t1: 1 }, { kind: 'turn', dur: 0.7, skipAlong: 40 }], rider: { mass: 75, inertia: true } };
  assert.equal(checkPlan(plan), plan);
  assert.throws(() => checkPlan({ ...plan, phases: [{ kind: 'stand' }] }), /no phase 'stand'/);
  assert.throws(() => checkPlan({ ...plan, phases: [{ kind: 'tube', trimfor: 'drag' }] }), /phase 'tube': no option 'trimfor'/);
  assert.throws(() => checkPlan({ ...plan, rider: { inert: true } }), /rider: no option 'inert'/);
});

test('every option createSWE and createRide read is one their checkers know', () => {
  const swe = src('swe'), body = swe.slice(swe.indexOf('export function createSWE'));
  for (const k of reads(body, 'o')) assert.doesNotThrow(() => checkSWE({ [k]: k === 'dispersion' ? undefined : true }), `createSWE reads o.${k}`);
  for (const k of reads(body, 'dsp')) assert.doesNotThrow(() => checkSWE({ order: 2, dispersion: { [k]: 1 } }), `createSWE reads dispersion.${k}`);
  const ride = src('surfboard'), rb = ride.slice(ride.indexOf('export function createRide'), ride.indexOf('// the board\'s place and turn: its frame'));
  for (const k of reads(rb, 'o')) assert.doesNotThrow(() => checkRide({ [k]: 1 }), `createRide reads o.${k}`);
});
