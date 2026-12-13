// Deterministic math: the same bits in every engine (only +, -, *, / and sqrt, which IEEE 754 makes exact), accurate to a
// couple of units in the last place against the engine's own, and installable on Math and back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dmath, installDeterministicMath } from '../../src/math/dmath.js';

const ulps = (a, b) => (a === b ? 0 : Math.abs(a - b) / Math.max(Math.abs(b), 2.2e-308) / 2.220446049250313e-16);
let s = 99; const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };

test('dmath agrees with the engine to within a couple of ulps (pow within 10), and with known values exactly', () => {
  const cases = { sin: () => [(rnd() - 0.5) * 2e5], cos: () => [(rnd() - 0.5) * 2e5], tan: () => [(rnd() - 0.5) * 3], atan: () => [(rnd() - 0.5) * 50], atan2: () => [(rnd() - 0.5) * 2e4, (rnd() - 0.5) * 2e4], exp: () => [(rnd() - 0.5) * 60], log: () => [rnd() * 1e6 + 1e-9], pow: () => [rnd() * 50, (rnd() - 0.5) * 8], asin: () => [rnd() * 2 - 1], acos: () => [rnd() * 2 - 1], cbrt: () => [(rnd() - 0.5) * 1e4] };
  for (const [k, gen] of Object.entries(cases)) {
    let worst = 0; for (let i = 0; i < 50000; i++) { const a = gen(); worst = Math.max(worst, ulps(dmath[k](...a), Math[k](...a))); }
    assert.ok(worst <= (k === 'pow' ? 10 : 2.5), `${k}: worst ${worst.toFixed(2)} ulp`);
  }
  assert.equal(dmath.sin(0), 0); assert.equal(dmath.cos(0), 1); assert.equal(dmath.exp(0), 1); assert.equal(dmath.log(1), 0);
  assert.equal(dmath.atan2(0, -1), Math.PI); assert.equal(dmath.atan2(1, 0), Math.PI / 2); assert.equal(dmath.pow(2, 10), 1024); assert.equal(dmath.pow(9, 0.5), 3);
  assert.ok(Number.isNaN(dmath.log(-1)) && Number.isNaN(dmath.sin(Infinity)) && dmath.exp(-1000) === 0 && dmath.exp(1000) === Infinity);
});

test('installDeterministicMath puts dmath on a Math and takes it off again', () => {
  const target = { sin: Math.sin, cos: Math.cos, floor: Math.floor };
  const restore = installDeterministicMath(target);
  assert.equal(target.sin, dmath.sin); assert.equal(target.floor, Math.floor);
  restore(); assert.equal(target.sin, Math.sin); assert.equal(target.cos, Math.cos);
});
