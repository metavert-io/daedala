// glass-laminate: laminated glass (3 mm + 0.76 mm PVB + 3 mm) against what was measured. It holds UN ECE R43's 2.26 kg ball
// dropped 4 m (88.7 J) onto a 300 mm square; struck by Kida et al.'s 2.257 kg, 80.2 mm ball on a 300 mm square held on its
// edges it lets the ball through at the energy they measured (90-144 J for 0.5-1.0 mm of PVB, about 113 J interpolated
// for 0.76 mm: Materials System 9, 83, 1990); PVB's loss factor is what Trosifol's measured Prony series gives (Hana et al.,
// Materials 12, 2241, 2019: 0.90 at 50 Hz, 0.47 at 500 Hz) and its damping brings a held ball's rebound well down from an
// elastic sheet's; the ball loses exactly the momentum it gives the sheet.
// (No measured rebound of a ball off laminated glass was found: a single spring with that loss factor would give back
// almost nothing, exp(-pi zeta / (1 - zeta^2)^1/2) with zeta = eta / 2; the sheet gives back more than that, through its
// own modes, and the test says so rather than pinning it.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLaminate, createLaminateJob, pvbLossFactor, restitutionFromLoss } from '../../src/solvers/glass-laminate.js';

const frame = { origin: [0, 1.5, 0], U: [0, 0, -1], V: [0, 1, 0], N: [1, 0, 0] };
const strike = ({ W = 0.3, H = 0.3, mass = 2.257, R = 0.0401, v, T = 0.06, extra = {} }) => {
  const L = createLaminate({ width: W, height: H, frame, impact: [0, 0], ball: { p: [-R - 0.004, 1.5, 0], v: [v, 0, 0], mass, radius: R }, spacing: 0.01, ...extra });
  for (let t = 0; t < T; t += 0.002) L.step(0.002);
  return L;
};

test('PVB\'s loss factor is what its measured Prony series gives', () => {
  assert.ok(Math.abs(pvbLossFactor(50) - 0.90) < 0.05, `${pvbLossFactor(50)} at 50 Hz`);
  assert.ok(Math.abs(pvbLossFactor(500) - 0.47) < 0.05, `${pvbLossFactor(500)} at 500 Hz`);
  assert.ok(pvbLossFactor(12) > pvbLossFactor(100), 'the loss rises toward the transition at lower rates');
  assert.ok(restitutionFromLoss(0) === 1 && restitutionFromLoss(0.9) < 0.25);
});

test('UN ECE R43: the 2.26 kg ball dropped 4 m is held', () => {
  const L = strike({ mass: 2.26, R: 0.041, v: Math.sqrt(2 * 9.81 * 4) });
  assert.ok(!L.torn && L.held, `torn ${L.torn} held ${L.held}`);
});

test('Kida et al.\'s ball goes through at the energy they measured', () => {
  // the lowest speed that tears it, to within a few per cent
  let lo = 6, hi = 14;
  for (let k = 0; k < 6; k++) { const m = (lo + hi) / 2; if (strike({ v: m, T: 0.05 }).torn) hi = m; else lo = m; }
  const E = 0.5 * 2.257 * ((lo + hi) / 2) ** 2;
  assert.ok(E > 90 && E < 144, `penetration energy ${E} J`);
  assert.ok(Math.abs(E - 113) / 113 < 0.15, `${E} J against 113 J for 0.76 mm of PVB`);
});

test('PVB\'s damping brings a held ball\'s rebound well down', () => {
  const v = 6, damped = strike({ v, T: 0.1 }), elastic = strike({ v, T: 0.1, extra: { loss: 0 } });
  assert.ok(damped.held && elastic.held);
  const eD = -damped.ball.vOut[0] / v, eE = -elastic.ball.vOut[0] / v;
  assert.ok(eE > 0.8, `an elastic sheet gives back most: ${eE}`);
  assert.ok(eD < 0.6 * eE && eD < 0.55, `damped ${eD}, elastic ${eE}`);
  assert.ok(eD > restitutionFromLoss(damped.eta), 'more than a single spring with that loss would');
});

test('the ball loses exactly the momentum it gives the sheet, held or through', () => {
  for (const [mass, R, v] of [[2.26, 0.041, 8.86], [0.5138, 0.025, 55]]) {
    const L = strike({ W: 0.5, H: 0.5, mass, R, v, T: 0.03 });
    const vb = L.ball.vThrough ?? L.ball.v, t = L.ball.tThrough ?? L.time, J = L.ball.impulseThrough ?? L.impulse;
    const lost = [v - vb[0], -vb[1] - 9.81 * t, -vb[2]].map(x => x * mass);
    assert.ok(Math.hypot(...lost.map((x, k) => x - J[k])) < 1e-6 * mass * v, `${lost} vs ${J}`);
  }
});

test('the laminate can be built a slice at a time', () => {
  const o = { width: 0.3, height: 0.3, frame, impact: [0, 0], ball: { p: [-0.045, 1.5, 0], v: [8, 0, 0], mass: 2.26, radius: 0.041 }, spacing: 0.01 };
  const it = createLaminateJob(o); let r = it.next(), slices = 0;
  while (!r.done) { r = it.next(); slices++; }
  assert.ok(slices >= 4 && r.value.pieces.length > 100, `${slices} slices, ${r.value.pieces.length} pieces`);
});

test('the ball flies on once the sheet has come to rest, and one that comes late still strikes it', () => {
  // off the sheet within 0.1 s; the sheet (its points 20 mm apart) at rest at 0.17 s; from there the ball is in free fall
  const L = strike({ mass: 1, R: 0.04, v: 4, T: 0.2, extra: { spacing: 0.02 } });
  assert.ok(L.settled && L.ball.left, 'the sheet is at rest and the ball off it');
  const p = L.ball.p.slice(), v = L.ball.v.slice(), t0 = L.time;
  for (let k = 0; k < 50; k++) L.step(0.002);
  const t = L.time - t0;
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(L.ball.p[k] - (p[k] + v[k] * t - (k === 1 ? 9.81 * t * t / 2 : 0))) < 2e-3, `axis ${k}: ${L.ball.p[k]} after ${t} s from ${p[k]} at ${v[k]} m/s`);
  // a ball 0.6 m off at 2 m/s: 0.29 s on its way, longer than a sheet nothing touches takes to come to rest
  const late = createLaminate({ width: 0.3, height: 0.3, frame, impact: [0, 0], ball: { p: [-0.62, 1.94, 0], v: [2, 0, 0], mass: 1, radius: 0.02 }, spacing: 0.02 });
  for (let k = 0; k < 250; k++) late.step(0.002);
  assert.ok(late.contactTime > 0 && late.held, `touched for ${late.contactTime} s`);
  assert.ok(late.ball.vOut[0] < 0, `thrown back at ${late.ball.vOut[0]} m/s`);
});
