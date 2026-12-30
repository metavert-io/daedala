// SOLID_LIMITS (daedala/solvers/mpm-solid): a solid's sizes are checked before anything they size is made: the solver's
// particles, grid, colliders and materials, the lattice fillSolid walks and mpm-fragments meshes, the per-particle fields.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SOLID_LIMITS, createSolidMPM, fillSolid, weibullStrength, weibullField, grainField } from '../../src/solvers/mpm-solid.js';
import { fragments } from '../../src/solvers/mpm-fragments.js';

const L = SOLID_LIMITS;

test('the solver refuses a solid past SOLID_LIMITS before it makes a buffer', () => {
  // (no renderer: it must refuse before it would need one)
  assert.throws(() => createSolidMPM(null, { particles: L.particles + 1, grid: [8, 8, 8], dx: 0.01 }), /SOLID_LIMITS\.particles/);
  assert.throws(() => createSolidMPM(null, { particles: 1000, grid: [400, 400, 101], dx: 0.01 }), /SOLID_LIMITS\.gridNodes/);
  assert.throws(() => createSolidMPM(null, { particles: 1000, grid: [8, 8, 8], dx: 0.01, colliders: L.colliders + 1 }), /SOLID_LIMITS\.colliders/);
  assert.throws(() => createSolidMPM(null, { particles: 1000, grid: [8, 8, 8], dx: 0.01, materials: Array(L.materials + 1).fill('concrete') }), /SOLID_LIMITS\.materials/);
});

test('fillSolid refuses a lattice past SOLID_LIMITS before it walks it', () => {
  let asked = 0;
  assert.throws(() => fillSolid({ min: [0, 0, 0], max: [1, 1, 1], spacing: 0.001, inside: () => { asked++; return false; } }), /SOLID_LIMITS\.lattice/);
  assert.equal(asked, 0);
  // (a small one is filled as before)
  const f = fillSolid({ min: [0, 0, 0], max: [0.01, 0.01, 0.01], spacing: 0.002, inside: () => true });
  assert.equal(f.pos.length, 3 * 125);
});

test('the per-particle fields and fragments refuse sizes past SOLID_LIMITS', () => {
  assert.throws(() => weibullStrength(L.particles + 1, 6), /SOLID_LIMITS\.particles/);
  const big = { length: 3 * (L.particles + 1) };
  assert.throws(() => weibullField(big, 6, 0.01), /SOLID_LIMITS\.particles/);
  assert.throws(() => grainField(big), /SOLID_LIMITS\.particles/);
  assert.throws(() => fragments({ rest: new Float32Array(3), lattice: { min: [0, 0, 0], spacing: 0.001, n: [300, 300, 300] }, damage: new Float32Array(1) }), /SOLID_LIMITS\.lattice/);
  assert.throws(() => fragments({ rest: { length: 3 * (L.particles + 1) }, lattice: { min: [0, 0, 0], spacing: 0.001, n: [8, 8, 8] }, damage: { length: L.particles + 1 } }), /SOLID_LIMITS\.particles/);
});
