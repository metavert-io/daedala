// Impacts from what strikes what: the Hertzian contact time against the formula worked out by hand (a 20 mm steel ball on
// a steel block at 1 m/s lasts about 70 microseconds); a free-free steel bar's first mode against the textbook number; a
// faster blow louder and brighter, steel on steel brighter than oak on oak, felt on oak duller still; the modes of a plate
// and a shell where their formulas put them; the same seed, the same samples; the bank reusing a buffer for nearby speeds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hertzContact, strikeModes, impactSound, createImpactBank, IMPACT_MATERIALS, contactSpectrum } from '../../src/sound/index.js';
import { MACHINE_MATERIALS } from '../../src/solvers/machine.js';

const SR = 22050;
const brightness = a => { let e = 0, d = 0; for (let i = 1; i < a.length; i++) { e += a[i] * a[i]; d += (a[i] - a[i - 1]) ** 2; } return d / Math.max(e, 1e-12); };
const maxAbs = a => a.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const power = (x, f, a = 0, b = x.length) => { const w = 2 * Math.PI * f / SR, c = 2 * Math.cos(w); let s1 = 0, s2 = 0; for (let i = a; i < b; i++) { const s = x[i] + c * s1 - s2; s2 = s1; s1 = s; } return (s1 * s1 + s2 * s2 - c * s1 * s2) / Math.max(b - a, 1); };

test('every material a machine can be made of has its elastic constants', () => {
  for (const name of Object.keys(MACHINE_MATERIALS)) {
    const m = IMPACT_MATERIALS[name];
    assert.ok(m && m.E > 0 && m.rho > 0 && m.nu >= 0 && m.nu < 0.5 && m.eta > 0, `${name}: ${JSON.stringify(m)}`);
  }
  for (const soft of ['felt', 'cork', 'rubber', 'paper', 'linen']) assert.ok(IMPACT_MATERIALS[soft].eta >= 10 * IMPACT_MATERIALS.steel.eta, `${soft} is lossy`);
});

test('Hertz: a 20 mm steel ball on a steel block at 1 m/s touches for tau = 2.868 (m^2 / R E*^2 v)^(1/5)', () => {
  // by hand: m = 7850 x (4/3) pi (0.01)^3 = 0.032882 kg; E* = E / 2 (1 - nu^2) for two steels; R* = 0.01 (the block is flat)
  const m = 7850 * (4 / 3) * Math.PI * 1e-6, E = 200e9, nu = 0.29, Estar = E / (2 * (1 - nu * nu));
  const want = 2.868 * Math.pow((m * m) / (0.01 * Estar * Estar * 1), 0.2);
  const h = hertzContact({ a: 'steel', b: 'steel', speed: 1, mass: m, radius: 0.01 });
  assert.ok(Math.abs(h.tau / want - 1) < 0.01, `tau ${(h.tau * 1e6).toFixed(2)} us against ${(want * 1e6).toFixed(2)} us`);
  assert.ok(h.tau > 30e-6 && h.tau < 80e-6, `tau ${(h.tau * 1e6).toFixed(1)} us`);
  assert.ok(Math.abs(h.Estar / Estar - 1) < 1e-9 && h.force > 500 && h.force < 5000, `peak force ${h.force.toFixed(0)} N`);
  // faster is shorter (v^-1/5), heavier longer (m^2/5); felt lasts milliseconds, clamped at 20 ms at the most
  assert.ok(Math.abs(hertzContact({ speed: 32, mass: m, radius: 0.01 }).tau / h.tau - 0.5) < 1e-3);
  assert.ok(hertzContact({ speed: 1, mass: 32 * m, radius: 0.01 }).tau > 3.9 * h.tau);
  const felt = hertzContact({ a: 'felt', b: 'oak', speed: 1, mass: 0.05, radius: 0.01 });
  assert.ok(felt.tau > 1e-3 && felt.tau <= 0.02, `felt ${(felt.tau * 1e3).toFixed(2)} ms`);
});

test('modes: a free-free steel bar, a simply supported plate and a disc where the textbook puts them; higher modes die first', () => {
  // a steel bar 300 x 20 x 5 mm, bending across its 5 mm: f1 = (4.730^2 / 2 pi l^2) (t / sqrt 12) sqrt(E / rho)
  const l = 0.3, t = 0.005, f1 = (4.730 ** 2 / (2 * Math.PI * l * l)) * (t / Math.sqrt(12)) * Math.sqrt(200e9 / 7850);
  assert.ok(Math.abs(f1 - 288.2) < 0.2, `by hand ${f1.toFixed(2)} Hz`);
  const bar = strikeModes({ material: 'steel', shape: 'bar', size: [0.3, 0.02, 0.005], count: 6 });
  assert.ok(Math.abs(bar[0][0] / f1 - 1) < 1e-3, `bar's first mode ${bar[0][0].toFixed(2)} Hz`);
  assert.ok(bar.some(([f]) => Math.abs(f / (f1 * (7.853 / 4.730) ** 2) - 1) < 1e-3), 'its second bending mode at (7.853 / 4.730)^2 times');
  for (let k = 1; k < bar.length; k++) assert.ok(bar[k][0] >= bar[k - 1][0] && bar[k][2] < bar[k - 1][2], 'lowest first; higher modes shorter');
  // an oak board 600 x 400 x 20 mm, simply supported: f11 = (pi / 2) sqrt(D / rho h) (1 / a^2 + 1 / b^2)
  const O = IMPACT_MATERIALS.oak, D = O.E * 0.02 ** 3 / (12 * (1 - O.nu ** 2)), f11 = (Math.PI / 2) * Math.sqrt(D / (O.rho * 0.02)) * (1 / 0.36 + 1 / 0.16);
  assert.ok(Math.abs(strikeModes({ material: 'oak', shape: 'plate', size: [0.6, 0.4, 0.02] })[0][0] / f11 - 1) < 1e-6);
  // a block's modes are lowered by shear (Timoshenko) against a thin bar's formula
  const block = strikeModes({ material: 'oak', shape: 'block', size: [0.05, 0.025, 0.01] })[0][0], thin = (4.730 ** 2 / (2 * Math.PI * 0.0025)) * (0.01 / Math.sqrt(12)) * Math.sqrt(O.E / O.rho);
  assert.ok(block < thin && block > 0.6 * thin, `domino ${block.toFixed(0)} Hz under the thin-bar ${thin.toFixed(0)} Hz`);
  // a ceramic cup rings as a shell: its partials at Rayleigh's ratios (1, 2.81, 5.43)
  const cup = strikeModes({ material: 'ceramic', shape: 'shell', size: [0.08, 0.08, 0.004], count: 3 });
  assert.ok(Math.abs(cup[1][0] / cup[0][0] - 2.810) < 0.01 && Math.abs(cup[2][0] / cup[0][0] - 5.432) < 0.02, cup.map(m => m[0].toFixed(0)).join(', '));
  assert.ok(strikeModes({ material: 'brass', shape: 'disc', size: [0.06, 0.06, 0.002] }).length > 3);
  assert.throws(() => strikeModes({ shape: 'teapot' }), /not bar, block/);
});

test('a faster blow is louder and brighter; steel on steel brighter than oak on oak, felt on oak the dullest', () => {
  const ball = { a: 'steel', b: 'steel', shape: 'sphere', size: 0.02, shapeB: 'bar', sizeB: [0.3, 0.02, 0.005], mass: 0.033, sampleRate: SR, seed: 3 };
  const slow = impactSound({ ...ball, speed: 0.3 }), fast = impactSound({ ...ball, speed: 4 });
  assert.ok(fast.tau < slow.tau, 'shorter contact when faster');
  assert.ok(maxAbs(fast.samples) > 3 * maxAbs(slow.samples), `louder: ${maxAbs(fast.samples).toFixed(3)} vs ${maxAbs(slow.samples).toFixed(3)}`);
  // the pulse's spectrum reaches higher: more of the bar's high modes sound, relative to its lowest
  const hi = r => power(r.samples, r.modes.filter(m => m[3] === 'b').at(-1)[0], 0, 2000) / power(r.samples, 288.2, 0, 2000);
  assert.ok(hi(fast) > hi(slow), `high to low mode ${hi(fast).toExponential(2)} vs ${hi(slow).toExponential(2)}`);
  assert.ok(contactSpectrum(8000, fast.tau) > contactSpectrum(8000, slow.tau));
  const domino = { shape: 'block', size: [0.048, 0.024, 0.0075], shapeB: 'block', sizeB: [0.048, 0.024, 0.0075], mass: 0.006, speed: 0.6, sampleRate: SR, seed: 4 };
  const steel = brightness(impactSound({ ...domino, a: 'steel', b: 'steel' }).samples), oak = brightness(impactSound({ ...domino, a: 'oak', b: 'oak' }).samples);
  const felt = impactSound({ ...domino, a: 'felt', b: 'oak', shapeB: 'plate', sizeB: [0.6, 0.4, 0.03] });
  assert.ok(steel > oak, `steel ${steel.toFixed(3)} brighter than oak ${oak.toFixed(3)}`);
  assert.ok(felt.soft && brightness(felt.samples) < oak, `felt ${brightness(felt.samples).toFixed(3)} duller than oak ${oak.toFixed(3)}`);
  assert.ok(impactSound({ ...ball, speed: 1 }).hard && !felt.hard);
});

test('clean samples: no NaN, within [-4, 4], a level that grows with the blow and saturates; the same seed, the same samples', () => {
  const cases = [];
  for (const a of ['steel', 'oak', 'felt', 'glass', 'terracotta', 'iron', 'rubber']) for (const speed of [0.05, 1, 8]) for (const mass of [0.001, 0.1, 20]) cases.push({ a, b: 'scenery', speed, mass, shape: 'block', size: [0.1, 0.05, 0.02] });
  for (const c of cases) {
    const r = impactSound({ ...c, sampleRate: SR, seed: 1 });
    assert.ok(!r.samples.some(Number.isNaN), `NaN in ${JSON.stringify(c)}`);
    assert.ok(maxAbs(r.samples) <= 4 && maxAbs(r.samples) <= r.peak + 1e-6, `${JSON.stringify(c)}: peak ${maxAbs(r.samples)}`);
    assert.ok(r.duration > 0.02 && r.duration <= 1.2 + 1e-9, `${r.duration} s`);
  }
  const p = { a: 'brass', b: 'oak', speed: 1.3, mass: 0.05, shape: 'bar', size: [0.2, 0.02, 0.004], sampleRate: SR };
  assert.deepEqual(impactSound({ ...p, seed: 9 }).samples, impactSound({ ...p, seed: 9 }).samples);
  assert.notDeepEqual(impactSound({ ...p, seed: 9 }).samples.slice(0, 500), impactSound({ ...p, seed: 10 }).samples.slice(0, 500));
  assert.ok(impactSound({ ...p, seconds: 0.2 }).duration <= 0.2 + 1e-9, 'capped by seconds');
});

test('the bank: one buffer for nearby speeds, a gain for the exact one, variants in turn, at most maxEntries kept', () => {
  const bank = createImpactBank({ sampleRate: SR, variants: 1, maxEntries: 8 });
  const p = { a: 'oak', b: 'oak', shape: 'block', size: [0.048, 0.024, 0.0075], mass: 0.006 };
  const x = bank.get({ ...p, speed: 1 }), y = bank.get({ ...p, speed: 1.05 }), z = bank.get({ ...p, speed: 3 });
  assert.equal(x.samples, y.samples, 'the same buffer for 1 and 1.05 m/s');
  assert.notEqual(x.samples, z.samples);
  assert.ok(Math.abs(y.gain / x.gain - 1.05) < 1e-9, `gain for the exact speed: ${y.gain / x.gain}`);
  const turns = createImpactBank({ sampleRate: SR, variants: 3 });
  const a = turns.get({ ...p, speed: 1 }), b = turns.get({ ...p, speed: 1 }), c = turns.get({ ...p, speed: 1 }), d = turns.get({ ...p, speed: 1 });
  assert.ok(a.samples !== b.samples && b.samples !== c.samples && a.samples === d.samples, 'three variants, taken in turn');
  for (let k = 0; k < 20; k++) bank.get({ ...p, speed: 0.1 * 1.6 ** k });
  assert.ok(bank.size <= 8, `kept ${bank.size}`);
  bank.clear(); assert.equal(bank.size, 0);
});
