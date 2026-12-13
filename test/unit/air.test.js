// airfields: runway siting, obstacle surfaces, flight tracks and noise, against known answers.
//   - the wind: a rose sums to one; a runway along a steady wind has all of it within limits, one across it only the calm
//     and the light airs (the Weibull share below the limit); the best heading lies along the wind;
//   - grades: a gentle plane needs no earth moved; a steep one is graded within the effective limit; swells within the
//     local one;
//   - surfaces: heights by ICAO's slopes at known points, nothing outside them; a hill and a tower through them are found
//     and measured; siting avoids a hill in line and a lake;
//   - flight: the glide slope at 3 degrees, the threshold crossed at its height, touchdown in the touchdown zone at a gentle
//     sink rate, braking within the type's limit to the exit, never below the runway; the take-off roll as long as
//     integrating a = a0 - k v^2 says, the climb at the type's gradient, the turn at its bank and rate (g tan(bank) / v);
//   - noise: a level flyover's exposure is Lw - 10 log10(4 h v); a night pass weighs 10 dB more; doubling passes adds 3 dB.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { windRose, crosswindCoverage, bestHeading, runwayProfile, gradesOf, surfaceLimit, surfaceClearance, siteRunway, approachTrack, departureTrack, sampleTrack, trackExposure, ldenOf, noiseGrid, lateralAttenuation, headingOf, dirOf, designator, TRACK_STRIDE, PHASE } from '../../src/city/air.js';

const DEG = Math.PI / 180;
const near = (a, b, tol, msg = '') => assert.ok(Math.abs(a - b) <= tol, `${msg} ${a} vs ${b} (tol ${tol})`);

test('headings and designators', () => {
  near(headingOf(0, -1), 0, 1e-12); near(headingOf(1, 0), Math.PI / 2, 1e-12); near(headingOf(0, 1), Math.PI, 1e-12);
  const d = dirOf(Math.PI / 2); near(d[0], 1, 1e-12); near(d[1], 0, 1e-12);
  assert.equal(designator(Math.PI / 2), '09'); assert.equal(designator(3 * Math.PI / 2), '27'); assert.equal(designator(0.01), '36');
});

test('the wind rose and crosswind coverage', () => {
  const rose = windRose({ toward: [1, 0], speed: 8, spread: 0.05, uniform: 0, calm: 0.1 });
  near(rose.reduce((s, b) => s + b.p, 0), 1, 1e-9, 'sums to one');
  // a runway along the wind (east-west): all of it usable
  near(crosswindCoverage(Math.PI / 2, rose, 6.7), 1, 1e-6, 'along');
  // across it (north-south): the calm and the winds lighter than the limit (Weibull k = 2, mean 8)
  const c = 8 / 0.886226925, F = v => 1 - Math.exp(-((v / c) ** 2));
  near(crosswindCoverage(0, rose, 6.7), 0.1 + 0.9 * F(6.7), 0.035, 'across');
  // the best heading lies along the wind
  const b = bestHeading(windRose({ toward: [Math.cos(0.3), Math.sin(0.3)], speed: 7, spread: 0.5 }), 6.7);
  const dd = (((b.heading - (Math.PI / 2 + 0.3)) % Math.PI) + Math.PI) % Math.PI; near(Math.min(dd, Math.PI - dd), 0, 2 * DEG, 'best heading');
});

test('runway grades and earthworks', () => {
  const flat = (x, z) => 0.005 * x + 3;
  const P = runwayProfile(flat, [0, 0], [2000, 0], { effective: 0.01, local: 0.0125 });
  near(P.effective, 0.005, 1e-4); assert.ok(P.cut + P.fill < 50, `earth ${P.cut + P.fill}`);
  const steep = (x, z) => 0.03 * x;
  const S = runwayProfile(steep, [0, 0], [2000, 0], { effective: 0.01, local: 0.0125 });
  assert.ok(S.effective <= 0.01 + 1e-9 && S.local <= 0.0125 + 1e-9, JSON.stringify([S.effective, S.local]));
  assert.ok(S.cut > 1e5 && S.fill > 1e5, 'a steep site takes cut and fill');
  const swell = (x, z) => 6 * Math.sin(x / 1500 * 2 * Math.PI);
  const W = runwayProfile(swell, [0, 0], [3000, 0], { effective: 0.01, local: 0.0125 });
  const g = gradesOf(W.level, W.step);
  assert.ok(g.effective <= 0.01 + 1e-9 && g.local <= 0.0125 + 1e-9);
});

test('obstacle limitation surfaces: heights at known points', () => {
  const rw = { a: [0, 0], b: [3000, 0], ya: 10, yb: 10, code: 4 };
  // 1000 m past the approach's inner edge beyond end b: approach 2.5% -> 25 m, take-off 2% from 60 m past the end -> 20 m
  near(surfaceLimit(rw, 3060 + 1000, 0), 10 + 20, 1e-9);
  near(surfaceLimit(rw, 3060 + 1000, 170), 10 + 20, 1e-9, 'within both');
  assert.equal(surfaceLimit(rw, 3060 + 1000, 400), Infinity, 'outside both');
  assert.equal(surfaceLimit(rw, 3030, 0), Infinity, 'before the inner edge');
  near(surfaceLimit(rw, -60 - 500, 0), 10 + 10, 1e-9, 'the other end: take-off 2% of 500');
  const c1 = { a: [0, 0], b: [600, 0], ya: 0, yb: 0, code: 1 };
  near(surfaceLimit(c1, 630 + 1000, 0), 50, 1e-9, 'code 1: 5%');
  const pr = { ...rw, precision: true };
  near(surfaceLimit(pr, 3060 + 1000, 250), 10 + 20, 1e-9, 'precision: wider, 2%');
  // a precision approach on one end only: wide over end b, the non-instrument one over end a
  const pb = { ...rw, precision: 'b' };
  near(surfaceLimit(pb, 3060 + 1000, 250), 10 + 20, 1e-9, 'precision over b');
  assert.equal(surfaceLimit(pb, -60 - 1000, 250), Infinity, 'non-instrument over a: narrower');
});

test('terrain and obstacles through the surfaces', () => {
  const rw = { a: [0, 0], b: [2000, 0], ya: 0, yb: 0, code: 4 };
  assert.ok(surfaceClearance(rw, { ground: () => 0 }).clear, 'flat ground is clear');
  const hill = (x, z) => 80 * Math.exp(-(((x - 4000) ** 2 + z * z) / (2 * 200 * 200)));
  const r = surfaceClearance(rw, { ground: hill });
  assert.equal(r.clear, false); assert.equal(r.worst.kind, 'terrain'); near(r.worst.x, 4000, 300);
  const o = surfaceClearance(rw, { ground: () => 0, obstacles: [{ x: 2500, z: 0, top: 30 }] });
  assert.equal(o.clear, false); near(o.worst.by, 30 - (500 - 60) * 0.02, 1e-6);
  assert.ok(surfaceClearance(rw, { ground: () => 0, obstacles: [{ poly: [[2500, 600], [2520, 600], [2520, 620]], top: 30 }] }).clear, 'off to the side');
});

test('siting: into the wind, clear of a hill in line and off a lake', () => {
  const rose = windRose({ toward: [0, 1], speed: 7, spread: 0.3, uniform: 0.05 });
  const hill = (x, z) => 150 * Math.exp(-((x * x + (z + 3500) ** 2) / (2 * 300 * 300)));
  const lake = (x, z) => Math.hypot(x - 900, z) < 350;
  const res = siteRunway({ ground: hill, length: 1600, rose, box: [-1500, -1500, 1500, 1500], step: 150, allowed: (x, z) => !lake(x, z), distance: (x, z) => Math.hypot(x, z) * 0.5, check: 400, keep: 1 });
  const s = res.sites[0]; assert.ok(s, 'a site');
  // within the crosswind coverage (95%), not far off the wind
  assert.ok(s.coverage >= 0.95);
  const h = ((s.heading % Math.PI) + Math.PI) % Math.PI; assert.ok(Math.min(h, Math.PI - h) < 45 * DEG, `heading ${h / DEG}`);
  assert.ok(s.clearance.clear);
  // the one straight down the middle would fly into the hill
  const mid = { a: [0, -800], b: [0, 800], ya: 0, yb: 0, code: 3 };
  assert.equal(surfaceClearance(mid, { ground: hill }).clear, false);
  // and its strip keeps off the lake
  for (let t = 0; t <= 1; t += 0.02) assert.ok(!lake(s.a[0] + (s.b[0] - s.a[0]) * t, s.a[1] + (s.b[1] - s.a[1]) * t));
});

const RW = { a: [0, 0], b: [3000, 0], ya: 0, yb: 0, code: 4 };
const JET = { vApp: 70, glide: 3, tch: 15, flareH: 9, sinkTD: 0.9, decel: 2.0, vExit: 15 };

test('an arrival: glide slope, flare, touchdown, rollout, exit', () => {
  const exits = [900, 1500, 2100, 2700];
  const T = approachTrack(RW, JET, { land: 'a', final: 6000, exits, taxi: s => [[s, 0], [s + 60, 80], [s + 60, 300]], dt: 0.25 });
  const D = T.data, S = TRACK_STRIDE, P = i => ({ x: D[i * S], y: D[i * S + 1], z: D[i * S + 2], v: D[i * S + 6], ph: D[i * S + 7] });
  // the final: 3 degrees
  for (let i = 1; i < T.n; i++) { const a = P(i - 1), b = P(i); if (a.ph !== PHASE.final || b.ph !== PHASE.final) continue; near(Math.atan2(a.y - b.y, Math.hypot(b.x - a.x, b.z - a.z)) / DEG, 3, 0.02, 'glide'); }
  // the threshold crossed at the threshold crossing height
  const iT = Math.round(T.events.threshold / T.dt); near(P(iT).y, 15, 1.5, 'tch');
  // touchdown in the touchdown zone, gently
  const iD = Math.round(T.events.touchdown / T.dt);
  assert.ok(T.touchdownS > 150 && T.touchdownS < 900, `touchdown at ${T.touchdownS}`);
  const sink = (P(iD - 2).y - P(iD - 1).y) / T.dt; assert.ok(sink <= 0.9 + 0.25, `sink ${sink}`);
  // never below the runway; braking within the limit; slowed to the exit speed at an exit
  for (let i = 0; i < T.n; i++) assert.ok(P(i).y >= -1e-6);
  for (let i = iD + 1; i < T.n; i++) { if (P(i).ph !== PHASE.rollout || P(i - 1).ph !== PHASE.rollout) continue; assert.ok((P(i - 1).v - P(i).v) / T.dt <= 2.0 + 1e-6); }
  assert.ok(exits.includes(T.exit));
  const iV = Math.round(T.events.vacate / T.dt); near(P(iV).v, 15, 0.6, 'exit speed');
  near(P(T.n - 1).v, 0, 1e-6, 'at rest at the stand');
  // sampling between samples
  const q = sampleTrack(T, T.events.touchdown + 0.1); assert.ok(q.y >= 0 && q.phase === 'rollout');
});

test('a departure: the roll, rotation, climb and the turn on course', () => {
  const ac = { a0: 2.3, k: 6e-5, vR: 75, vLOF: 80, climb: 0.09, vClimb: 90, turnAlt: 150, bank: 20 };
  const T = departureTrack(RW, ac, { from: 'a', course: Math.PI, until: 8000, dt: 0.1, hold: 0 });
  const D = T.data, S = TRACK_STRIDE, P = i => ({ x: D[i * S], y: D[i * S + 1], z: D[i * S + 2], h: D[i * S + 3], roll: D[i * S + 5], v: D[i * S + 6], ph: D[i * S + 7] });
  // the ground roll to vR: s = ln(a0 / (a0 - k vR^2)) / (2k)
  const iR = Math.round(T.events.rotate / T.dt), sR = P(iR).x, exact = Math.log(ac.a0 / (ac.a0 - ac.k * ac.vR ** 2)) / (2 * ac.k);
  near(sR, exact, exact * 0.02, 'ground roll');
  // the climb gradient once established (before the turn)
  let got = null; for (let i = 1; i < T.n; i++) { const a = P(i - 1), b = P(i); if (a.ph === PHASE.climb && b.ph === PHASE.climb && b.y - P(Math.round(T.events.liftoff / T.dt)).y > 60 && b.y < 140) { got = (b.y - a.y) / Math.hypot(b.x - a.x, b.z - a.z); break; } }
  near(got, 0.09, 0.004, 'climb gradient');
  // the turn: at the bank, at g tan(bank) / v; ends on the course
  let turnSamples = 0;
  for (let i = 1; i < T.n; i++) { const a = P(i - 1), b = P(i); if (a.ph !== PHASE.turn || b.ph !== PHASE.turn) continue; turnSamples++; near(Math.abs(b.roll) / DEG, 20, 0.01); const rate = Math.abs(((b.h - a.h + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) / T.dt; near(rate, 9.81 * Math.tan(20 * DEG) / a.v, 0.002); }
  assert.ok(turnSamples > 10);
  near(P(T.n - 1).h, Math.PI, 1e-6, 'on course');
  for (let i = 0; i < T.n; i++) assert.ok(P(i).y >= -1e-6);
});

test('noise: a level flyover, Lden weights and the grid', () => {
  // a straight level pass at 300 m and 80 m/s, Lw 150 dB, from -40 km to +40 km
  const h = 300, v = 80, n = 8001, dt = 80000 / v / (n - 1), data = new Float32Array(n * TRACK_STRIDE);
  for (let i = 0; i < n; i++) { const o = i * TRACK_STRIDE; data[o] = -40000 + i * v * dt; data[o + 1] = h; data[o + 6] = v; data[o + 7] = PHASE.cruise; }
  const T = { dt, n, data };
  near(trackExposure(T, 0, 0, 0, { lw: 150, absorption: 0, lateral: false }), 150 - 10 * Math.log10(4 * h * v), 0.05, 'analytic SEL');
  near(ldenOf([{ sel: 90, night: 1 }]) - ldenOf([{ sel: 90, day: 1 }]), 10, 1e-9);
  near(ldenOf([{ sel: 90, day: 2 }]) - ldenOf([{ sel: 90, day: 1 }]), 10 * Math.log10(2), 1e-9);
  near(lateralAttenuation(0), 10.857, 1e-3); assert.equal(lateralAttenuation(60), 0);
  // the grid: right under the track equals the pass's own exposure as Lden, and falls away from it
  const grid = { nx: 3, nz: 9, dx: 250, origin: [-375, -125] };
  const N = noiseGrid({ grid, movements: [{ track: T, lw: 150, day: 100 }], height: 0, every: 1, cutoff: 1e6 });
  const under = N.data[0 * 3 + 1], sel = trackExposure(T, 0, 0, 0, { lw: 150 });
  near(under, ldenOf([{ sel, day: 100 }]), 0.05);
  for (let k = 1; k < 9; k++) assert.ok(N.data[k * 3 + 1] < N.data[(k - 1) * 3 + 1]);
});
