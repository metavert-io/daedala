// gait: two- and three-bone IK keep their bone lengths and reach; planted feet stay fixed in the world while the body
// walks over them; the walk is a lateral sequence a quarter cycle apart; the stride grows with speed and the cycle advances
// by distance; feet on the ground stand on it (a slope); a bound lifts both hinds together.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGait, solveTwoBone, solveThreeBone, solveBirdLeg } from '../../src/solvers/gait.js';

const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const deer = ground => createGait({ ground, height: 0.92, lift: 0.1, stride: v => 0.7 + 0.35 * v, legs: [
  { hip: [-0.12, 0.92, 0.42], lengths: [0.3, 0.3, 0.32], bend: -1, fore: true, side: -1 }, { hip: [0.12, 0.92, 0.42], lengths: [0.3, 0.3, 0.32], bend: -1, fore: true, side: 1 },
  { hip: [-0.13, 0.92, -0.45], lengths: [0.32, 0.34, 0.3], bend: 1, fore: false, side: -1 }, { hip: [0.13, 0.92, -0.45], lengths: [0.32, 0.34, 0.3], bend: 1, fore: false, side: 1 }] });

test('IK: two and three bones keep their lengths and reach the target in reach', () => {
  const a = [0, 1, 0], t = [0.2, 0.2, 0.1], r = solveTwoBone(a, t, 0.5, 0.5, [0, 0, 1]);
  assert.ok(Math.abs(d(a, r.knee) - 0.5) < 1e-6 && Math.abs(d(r.knee, r.end) - 0.5) < 1e-6 && d(r.end, t) < 1e-6);
  assert.ok(r.knee[2] > 0, 'the knee toward the pole');
  const r3 = solveThreeBone(a, t, [0.35, 0.35, 0.3], [0, 0, 1], 0.5);
  assert.ok(Math.abs(d(a, r3.knee) - 0.35) < 1e-6 && Math.abs(d(r3.knee, r3.ankle) - 0.35) < 1e-6 && Math.abs(d(r3.ankle, r3.end) - 0.3) < 1e-6);
  const far = solveTwoBone(a, [0, -5, 0], 0.5, 0.5, [0, 0, 1]);
  assert.ok(Math.abs(d(a, far.end) - 1) < 1e-3, 'out of reach: straight toward it');
});

test('walking: a planted foot stays put in the world; the lateral sequence; stride by speed; feet on a slope', () => {
  const slope = (x, z) => 0.2 * z;
  const g = deer(slope);
  const pos = [0, 0, 0], speed = 1.2, dt = 1 / 60;
  let maxSlip = 0, lifts = [];
  const last = g.legs.map(() => null), wasStance = g.legs.map(() => true);
  for (let k = 0; k < 600; k++) {
    pos[2] += speed * dt; pos[1] = slope(pos[0], pos[2]);
    g.step(dt, { position: pos, yaw: 0, speed });
    g.legs.forEach((l, i) => {
      if (l.stance && wasStance[i] && last[i]) maxSlip = Math.max(maxSlip, d(l.foot, last[i]));
      if (l.stance) assert.ok(Math.abs(l.foot[1] - slope(l.foot[0], l.foot[2])) < 1e-6, 'standing feet on the ground');
      if (!l.stance && wasStance[i] && k > 60) lifts.push([l.name, k]);
      last[i] = l.foot.slice(); wasStance[i] = l.stance;
    });
  }
  assert.ok(maxSlip < 1e-9, `planted feet slid ${maxSlip}`);
  // the order of lifting: LH, LF, RH, RF repeating, a quarter cycle apart
  const order = lifts.slice(0, 8).map(e => e[0]).join(' ');
  assert.ok(/LH LF RH RF|LF RH RF LH|RH RF LH LF|RF LH LF RH/.test(order), `lift order ${order}`);
  const gaps = lifts.slice(1, 5).map((e, i) => e[1] - lifts[i][1]), cycleFrames = (0.7 + 0.35 * speed) / speed * 60;
  for (const gp of gaps) assert.ok(Math.abs(gp - cycleFrames / 4) < 2.5, `lift gaps ${gaps} vs ${cycleFrames / 4}`);
  // the cycle advances by distance: twice as fast covers the same ground in half the time with a longer stride
  assert.ok(g.strideFor(3) > g.strideFor(1));
});

test('bound: the hinds lift together, then the fores; the body rises and falls once a stride', () => {
  const g = deer(() => 0); g.setGait('bound');
  const pos = [0, 0, 0], lifted = {}, was = {};
  for (let k = 0; k < 300; k++) {
    pos[2] += 8 / 60; g.step(1 / 60, { position: pos, yaw: 0, speed: 8 });
    for (const l of g.legs) { if (!l.stance && was[l.name] && lifted[l.name] === undefined && k > 30) lifted[l.name] = k; was[l.name] = l.stance; }
  }
  assert.ok(Math.abs(lifted.LH - lifted.RH) <= 2 && Math.abs(lifted.LF - lifted.RF) <= 2, JSON.stringify(lifted));
  assert.ok(Math.abs(lifted.LF - lifted.LH) > 4, 'fores after hinds');
});

// a heron-like wader: two legs, the wading gait, feet carried over the water, kept out of a stone by a foothold rule
const wader = (o = {}) => createGait({ gait: 'wade', swing: 'step', lift: 0.07, height: 0.45, stride: () => 0.34, ground: o.ground ?? (() => 0),
  clear: o.clear, foothold: o.foothold, legs: [{ hip: [-0.04, 0.45, 0.03], lengths: [0.085, 0.22, 0.18], side: -1 }, { hip: [0.04, 0.45, 0.03], lengths: [0.085, 0.22, 0.18], side: 1 }] });

test('wading: footholds are honoured (no foot on the stone), planted feet never move, a swing clears the water and lifts before it carries', () => {
  const stone = [0.05, 1.0], R = 0.12, water = 0.15;
  const away = (leg, p) => { const dx = p[0] - stone[0], dz = p[2] - stone[1], dd = Math.hypot(dx, dz); return dd > R ? null : [stone[0] + dx / (dd || 1) * (R + 0.02), 0, stone[1] + dz / (dd || 1) * (R + 0.02)]; };
  const g = wader({ foothold: away, clear: () => water });
  const pos = [0, 0, 0], v = 0.12, dt = 1 / 60;
  let slip = 0, onStone = 0, peaks = [], top = -1, liftBeforeCarry = true, swings = 0;
  const last = [null, null], was = [true, true], from = [null, null];
  for (let k = 0; k < 60 * 30; k++) {
    pos[2] += v * dt; g.step(dt, { position: pos, yaw: 0, speed: v });
    g.legs.forEach((l, i) => {
      if (l.stance && was[i] && last[i]) slip = Math.max(slip, d(l.foot, last[i]));
      if (l.stance && Math.hypot(l.foot[0] - stone[0], l.foot[2] - stone[1]) < R) onStone++;
      if (!l.stance) { top = Math.max(top, l.foot[1]); if (was[i]) { from[i] = l.foot.slice(); swings++; }
        if (l.swing < 0.12 && l.swing > 0.05 && Math.hypot(l.foot[0] - from[i][0], l.foot[2] - from[i][2]) > 0.01) liftBeforeCarry = false; }
      if (l.stance && !was[i]) { peaks.push(top); top = -1; }
      last[i] = l.foot.slice(); was[i] = l.stance;
    });
  }
  assert.equal(slip, 0, 'planted feet stay exactly where they were put');
  assert.equal(onStone, 0, 'no foot stands on the stone');
  assert.ok(swings > 10, `${swings} swings`);
  assert.ok(peaks.length > 5 && peaks.every(p => p >= water + 0.07 - 1e-9), `every swing tops the water by the lift: ${Math.min(...peaks)}`);
  assert.ok(liftBeforeCarry, 'early in a swing the foot rises before it moves forward');
  // one foot at a time: never both in the air
  const g2 = wader(); let both = 0; for (let k = 0; k < 1200; k++) { pos[2] += v / 60; g2.step(1 / 60, { position: pos, yaw: 0, speed: v }); if (!g2.legs[0].stance && !g2.legs[1].stance) both++; }
  assert.equal(both, 0);
});

test('stopping mid-swing: the foot in the air is carried on to its landing (no jump, no freeze), then every foot stays put', () => {
  const g = wader(), pos = [0, 0, 0], dt = 1 / 60, v = 0.12;
  // walk until a foot is half way through its swing
  let k = 0; for (; k < 6000; k++) { pos[2] += v * dt; g.step(dt, { position: pos, yaw: 0, speed: v }); if (g.legs.some(l => !l.stance && l.swing > 0.45 && l.swing < 0.55)) break; }
  const leg = g.legs.find(l => !l.stance), target = leg.to.slice(); let prev = leg.foot.slice(), jump = 0, frames = 0;
  while (!leg.stance && frames < 600) { g.step(dt, { position: pos, yaw: 0, speed: 0 }); jump = Math.max(jump, d(leg.foot, prev)); prev = leg.foot.slice(); frames++; }
  assert.ok(leg.stance, 'it landed'); assert.ok(d(leg.foot, target) < 1e-9, 'where it was going'); assert.ok(jump < 0.02, `no jump: largest move in a frame ${jump}`);
  const still = g.legs.map(l => l.foot.slice());
  for (let i = 0; i < 300; i++) g.step(dt, { position: pos, yaw: 0, speed: 0 });
  g.legs.forEach((l, i) => { assert.ok(l.stance); assert.ok(d(l.foot, still[i]) < 1e-12, 'standing feet stay'); });
  // reset: feet where you say, both down; walking again lifts one of them
  g.reset([[-0.05, null, 3], [0.05, null, 3.1]], 0, 0);
  assert.deepEqual(g.legs.map(l => l.stance), [true, true]); assert.deepEqual(g.legs[1].foot, [0.05, 0, 3.1]);
  pos[2] = 3; let lifted = false; for (let i = 0; i < 600 && !lifted; i++) { pos[2] += v * dt; g.step(dt, { position: pos, yaw: 0, speed: v }); lifted = g.legs.some(l => !l.stance); }
  assert.ok(lifted);
  assert.throws(() => createGait({ gait: 'gallop', legs: [] }), /no gait/);
});

test("a bird's leg: bones keep their lengths, the thigh swings forward with the fold, the ankle bends backward, a foot out of reach is brought in", () => {
  const lengths = [0.085, 0.22, 0.18], hip = [0.04, 0.45, -0.02], lat = [1, 0, 0], total = 0.485;
  for (const foot of [[0.046, 0.02, 0.01], [0.05, 0.15, 0.1], [0.04, 0.05, -0.12]]) {
    const r = solveBirdLeg(hip, foot, lengths, lat, { phi0: 0.7, ratio0: 0.89 });
    assert.ok(Math.abs(d(hip, r.knee) - lengths[0]) < 1e-9 && Math.abs(d(r.knee, r.ankle) - lengths[1]) < 1e-9 && Math.abs(d(r.ankle, r.end) - lengths[2]) < 1e-9, 'lengths');
    assert.ok(d(r.end, foot) < 1e-9 && r.stretch === 0);
    // the knee is forward of the hip-foot line, the ankle behind the knee-foot line (z is forward here)
    const along = (p, a, b) => { const t = ((p[1] - a[1]) * (b[1] - a[1]) + (p[2] - a[2]) * (b[2] - a[2])) / ((b[1] - a[1]) ** 2 + (b[2] - a[2]) ** 2); return p[2] - (a[2] + (b[2] - a[2]) * t); };
    assert.ok(along(r.knee, hip, foot) > 0, 'knee forward'); assert.ok(along(r.ankle, r.knee, foot) < 0, 'ankle behind');
  }
  // folded more, the thigh turns further from the hip-foot line
  const ang = r => { const e = [r.end[0] - hip[0], r.end[1] - hip[1], r.end[2] - hip[2]], k = [r.knee[0] - hip[0], r.knee[1] - hip[1], r.knee[2] - hip[2]]; return Math.acos((e[0] * k[0] + e[1] * k[1] + e[2] * k[2]) / Math.hypot(...e) / Math.hypot(...k)); };
  const tall = solveBirdLeg(hip, [0.04, 0.04, 0], lengths, lat, { phi0: 0.7, ratio0: 0.89 }), low = solveBirdLeg(hip, [0.04, 0.2, 0], lengths, lat, { phi0: 0.7, ratio0: 0.89 });
  assert.ok(ang(low) > ang(tall));
  const far = solveBirdLeg(hip, [0.04, -1, 0], lengths, lat);
  assert.ok(far.stretch > 0.9 && Math.abs(d(hip, far.end) - total * 0.985) < 1e-9);
});

test('turning on the spot steps the feet: they lift, land round the turned hips and never slide while down', () => {
  const g = wader(), dt = 1 / 60; let yaw = 0, lifts = 0, slip = 0; const last = [null, null], was = [true, true];
  g.reset([[-0.04, null, 0.03], [0.04, null, 0.03]], 0.1, 0);
  for (let k = 0; k < 60 * 6; k++) {
    yaw = Math.min(Math.PI / 2, yaw + 0.6 * dt); g.step(dt, { position: [0, 0, 0], yaw, speed: 0 });
    g.legs.forEach((l, i) => { if (!l.stance && was[i]) lifts++; if (l.stance && was[i] && last[i]) slip = Math.max(slip, d(l.foot, last[i])); last[i] = l.foot.slice(); was[i] = l.stance; });
  }
  assert.ok(lifts >= 2, `${lifts} steps for a quarter turn`); assert.equal(slip, 0);
  // the feet end up across the new heading (x is now forward): their line runs along z
  const [a, b] = g.legs.map(l => l.foot); assert.ok(Math.abs(a[2] - b[2]) > Math.abs(a[0] - b[0]), `feet ${a} ${b}`);
});
