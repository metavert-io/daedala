// campfire: the correlations against their sources, then pieces of wood: drying holds at the boil, thin wood catches before
// thick, a lone log goes out where three together keep burning, the bookkeeping holds, the same seed gives the same fire,
// heat falls off with distance, and a hot dog browns faster nearer the fire.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCampfire, mccaffrey, heskestad, flameTilt, cylinderView, blackbody, roastHotdog, hCylinder, preignition, runCampfire } from '../../src/solvers/campfire.js';

const lying = (pos, axis = 'x') => ({ pos, quat: axis === 'x' ? [0, 0, Math.SQRT1_2, Math.SQRT1_2] : [Math.SQRT1_2, 0, 0, Math.SQRT1_2] });

test("McCaffrey's plume: 873 K above 300 K air in the continuous flame, continuous between regions, falling as z^-5/3 above", () => {
  assert.ok(Math.abs(mccaffrey(0.05, 100).dT - 872.7) < 1);
  for (const zs of [0.08, 0.2]) { const z = zs * Math.pow(50, 0.4); const a = mccaffrey(z * 0.999, 50).dT, b = mccaffrey(z * 1.001, 50).dT; assert.ok(Math.abs(a / b - 1) < 0.05, `${zs}: ${a} vs ${b}`); }
  const r = mccaffrey(2, 30).dT / mccaffrey(4, 30).dT; assert.ok(Math.abs(r - Math.pow(2, 5 / 3)) < 1e-6);
});

test("Heskestad's flame height, and no tilt in still air, more in a stronger breeze", () => {
  assert.ok(Math.abs(heskestad(1000, 1) - (0.235 * Math.pow(1000, 0.4) - 1.02)) < 1e-12);
  assert.equal(heskestad(1, 1), 0);
  assert.equal(flameTilt(40, 0.5, 0), 0);
  assert.ok(flameTilt(40, 0.5, 3) > flameTilt(40, 0.5, 1));
  assert.equal(preignition(0), 250);
});

test('view factors: a cylinder at the middle of a sphere of patches sees all of it once', () => {
  // each patch stands as a thin cylinder broadside to the centre, its projected area the patch's area
  let sum = 0; const R = 2, n = 120;
  for (let i = 0; i < n; i++) for (let j = 0; j < 2 * n; j++) {
    const th = (i + 0.5) * Math.PI / n, ph = (j + 0.5) * Math.PI / n, e = [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)];
    const dA = R * R * Math.sin(th) * (Math.PI / n) * (Math.PI / n);
    const perp = Math.abs(e[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], d = perp[0] * e[0] + perp[1] * e[1] + perp[2] * e[2], a = [perp[0] - d * e[0], perp[1] - d * e[1], perp[2] - d * e[2]], l = Math.hypot(...a);
    sum += cylinderView(0.1, [0, 1, 0], dA / 2, 1, a.map(v => v / l), e, R);
  }
  assert.ok(Math.abs(sum - 1) < 0.01, `sum ${sum}`);
});

test('a convection coefficient: a thin stick takes heat faster than a log, and a breeze faster than still air', () => {
  assert.ok(hCylinder(1, 0.01, 600, 1000) > hCylinder(1, 0.1, 600, 1000));
  assert.ok(hCylinder(2, 0.05, 600, 1000) > hCylinder(0, 0.05, 600, 1000));
});

test('blackbody colours: red at 1000 K, warmer and whiter as it heats; efficacy rises steeply', () => {
  const a = blackbody(1000).rgb, b = blackbody(1500).rgb, c = blackbody(3000).rgb;
  assert.equal(Math.max(...a), 1);
  assert.ok(a[1] < b[1] && b[1] < c[1] && a[2] <= b[2] && b[2] < c[2]);
  assert.ok(blackbody(1300).efficacy > 10 * blackbody(1000).efficacy);
});

test('drying: wet wood under a flux holds at the boil until its water is gone, then heats on', () => {
  const f = createCampfire({ fuel: [{ id: 'w', type: 'stick', length: 0.3, diameter: 0.02, tPlace: 0, moisture: 0.4, pose: lying([0, 0.3, 0]) }], exposure: { flux: 25, flames: false } });
  const s = 1; let held = 0;
  for (let k = 0; k < 400; k++) { f.step(); if (Math.abs(f.F.Ts[s] - 373) < 0.5 && f.F.mWs[s] > 0) held++; }
  assert.ok(held > 20, `held at 373 K for ${held} steps`);
  f.advance(200);
  assert.ok(f.F.mWs[s] === 0 && f.F.Ts[s] > 450, `dry and hotter: ${f.F.Ts[s]}`);
});

test('thin wood catches before thick in the same exposure, and chars through sooner', () => {
  const f = createCampfire({ fuel: [
    { id: 'thin', type: 'kindling', length: 0.3, diameter: 0.009, tPlace: 0, pose: lying([0, 0.3, 0]) },
    { id: 'thick', type: 'log', length: 0.3, diameter: 0.1, tPlace: 0, pose: lying([0, 0.3, 1]) },
  ], exposure: { flux: 40, flames: false } });
  const charStart = { thin: Infinity, thick: Infinity };
  for (let k = 0; k < 3000; k++) { f.step(); for (const p of f.pieces) { const s = p.segs[1]; if (charStart[p.id] === Infinity && f.F.rv[s] < f.F.r0[s]) charStart[p.id] = f.t; } }
  assert.ok(charStart.thin < charStart.thick, JSON.stringify(charStart));
  const thin = f.pieces.find(p => p.id === 'thin'), thick = f.pieces.find(p => p.id === 'thick');
  const frac = p => p.segs.reduce((a, s) => a + (f.F.alive[s] ? f.F.mV[s] : 0), 0) / p.mass0;
  assert.ok(frac(thin) < frac(thick), `${frac(thin)} < ${frac(thick)}`);
});

test('the bookkeeping: heat is what burned times its heat of combustion; mass is kept; the same seed gives the same fire', () => {
  const fuel = [{ id: 't', type: 'tinder', length: 0.15, diameter: 0.09, tPlace: 0, pose: lying([0, 0.045, 0]) }];
  for (let k = 0; k < 6; k++) { const a = Math.PI * 2 * k / 6, u = [Math.cos(a) * -0.4, 0.92, Math.sin(a) * -0.4], l = Math.hypot(...u); const c = [0.12 * Math.cos(a) + u[0] / l * 0.15, 0.15, 0.12 * Math.sin(a) + u[2] / l * 0.15];
    const w = 1 + u[1] / l, cr = [u[2] / l, 0, -u[0] / l], n = Math.hypot(...cr, w); fuel.push({ id: `k${k}`, type: 'kindling', length: 0.3, diameter: 0.009, tPlace: 1, pose: { pos: c, quat: [cr[0] / n, 0, cr[2] / n, w / n] } }); }
  const run = () => runCampfire({ fuel, ignition: { t: 3, point: [0.07, 0.045, 0] }, seed: 4 }, { until: 150, every: 1 });
  const a = run(), b = run(), T = a.totals;
  assert.ok(T.energy > 0);
  assert.ok(Math.abs(T.energy / (T.volatilesBurned * 14e6 + T.charBurned * 30e6) - 1) < 1e-9);
  assert.deepEqual(a.totals, b.totals);
  assert.deepEqual(a.events.length, b.events.length);
  const m0 = a.pieces.filter(p => p.parent < 0).reduce((s, p) => s + p.mass0, 0), F = a.fire.F, bed = a.fire.bed;
  let left = bed.mC + bed.mV + bed.mAsh; for (let i = 0; i < a.S; i++) if (F.alive[i]) left += F.mV[i] + F.mC[i] + F.mAsh[i];
  assert.ok(Math.abs((left + T.dryLost) / m0 - 1) < 1e-6, `${left + T.dryLost} vs ${m0}`);
  // mass only goes down, piece by piece, frame by frame
  for (let s = 0; s < a.S; s++) { let last = Infinity; for (let fr = 0; fr < a.frames; fr++) { const m = a.fields.mass[fr * a.S + s]; if (m > 0) { assert.ok(m <= last + 1e-5); last = m; } } }
});

test('logs together burn faster than a log alone on the same coals (they warm each other)', () => {
  const lit = ids => ids.map((id, k) => ({ id, type: 'log', length: 0.4, diameter: 0.1, tPlace: 0, pose: lying([0, 0.05, (k - (ids.length - 1) / 2) * 0.11]) }));
  const perLog = n => {
    const f = createCampfire({ fuel: lit(['a', 'b', 'c'].slice(0, n)), bed: { mass: 0.4, T: 1150 } });
    f.advance(600);
    const left = f.pieces.reduce((a, p) => a + p.segs.reduce((b, s) => b + (f.F.alive[s] ? f.F.mV[s] + f.F.mC[s] : 0), 0), 0);
    return (f.pieces.filter(p => p.parent < 0).reduce((a, p) => a + p.mass0, 0) - left) / n;
  };
  const one = perLog(1), three = perLog(3);
  assert.ok(three > 1.2 * one, `per log in 10 min: alone ${one.toFixed(3)} kg, with two others ${three.toFixed(3)} kg`);
});

test('heat at a point falls with distance from the fire, and a hot dog nearer it roasts faster', () => {
  const f = createCampfire({ burner: { hrr: 60, diameter: 0.4, at: [0, 0, 0] }, bed: { mass: 0.5, T: 1200 } });
  f.advance(2);
  const q = d => f.heatAt([d, 0.25, 0]).radiation;
  assert.ok(q(0.3) > q(0.6) && q(0.6) > q(1.2), `${q(0.3)} ${q(0.6)} ${q(1.2)}`);
  const heat = (t, p) => f.heatAt(p), path = x => [[0, x, 0.25, 0], [300, x, 0.25, 0]];
  const near = roastHotdog({ heat, path: path(0.3) }), far = roastHotdog({ heat, path: path(0.6) });
  const end = r => r[r.length - 1];
  assert.ok(end(near)[1] > end(far)[1] + 10 && end(near)[3] >= end(far)[3], `skin ${end(near)[1]} vs ${end(far)[1]} K, browning ${end(near)[3]} vs ${end(far)[3]}`);
  assert.ok(near.some(r => Math.abs(r[1] - 373) < 1 && r[0] > 5), 'its wet skin holds at the boil a while');
});
