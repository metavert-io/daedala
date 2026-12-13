// path: a camera path for a tour.
// - Through keys around a rock in the way: it keeps clear of the rock (the room wanted, less a hair), passes near the keys,
//   and its speed is continuous (no jumps from key to key).
// - Its eye's acceleration stays near what turning round the rock takes (no spikes) and its gaze turns smoothly when the
//   look-at jumps.
// - Played, it is at each key's place at the key's time (within the push off the rock), and a hold stands still.
// - A hold at the end of a close approach that leaves the way it came (a hairpin): in, stop, out, with no hook either side.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makePath, playPath, motion, clearanceFromSamples } from '../../src/solvers/path.js';

// a rock 2 m across at the origin, its surface as points with their outward normals
const rock = (() => { const s = []; for (let i = 0; i <= 16; i++) for (let k = 0; k < 32; k++) { const t = i / 16 * Math.PI, a = k / 32 * 2 * Math.PI; const x = Math.sin(t) * Math.cos(a), y = Math.cos(t), z = Math.sin(t) * Math.sin(a); s.push(x, y, z, x, y, z, 0); } return Float32Array.from(s); })();
const keys = [[0, [-10, 0, 0], [0, 0, 0]], [4, [-5, 0.2, 0.3], [0, 0, 0]], [9, [5, -0.1, -0.2], [12, 0, 0]], [12, [8, 0, 0], [12, 0, 0]], [15, [8, 0, 0], [12, 0, 0]], [19, [11, 0, 4], [0, 0, 0]]];

test('around a rock: clear of it, near the keys, the speed continuous', () => {
  const path = makePath({ keys, clearance: clearanceFromSamples({ surface: rock, want: () => 1.5 }), iterations: 300, passes: 120 });
  assert.ok(path.report.clearance.before < -1, JSON.stringify(path.report.clearance));
  assert.ok(path.report.clearance.after > -0.15, JSON.stringify(path.report.clearance));
  const play = playPath(path);
  // every eye position stays out of the rock by most of what was wanted
  for (let T = 0; T <= 19; T += 0.05) { const e = play(T).eye; assert.ok(Math.hypot(...e) > 1 + 1.3, `at ${T}: ${Math.hypot(...e)}`); }
  // the speed: no jump between one sixtieth of a second and the next
  let worst = 0, last = null; for (let T = 0.05; T < 18.9; T += 1 / 60) { const a = play(T).eye, b = play(T + 1 / 60).eye, v = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) * 60; if (last !== null) worst = Math.max(worst, Math.abs(v - last)); last = v; }
  assert.ok(worst < 0.1, `speed jumps by ${worst} m/s in a frame`);
  // the keys away from the rock are kept
  assert.ok(Math.hypot(...play(0).eye.map((v, c) => v - keys[0][1][c])) < 0.05);
  assert.ok(Math.hypot(...play(12).eye.map((v, c) => v - keys[3][1][c])) < 0.5);
});

test('smooth motion: small acceleration, the gaze easing round when the look-at jumps; a hold stands still', () => {
  const path = makePath({ keys, clearance: clearanceFromSamples({ surface: rock, want: () => 1.5 }), iterations: 300, passes: 120 });
  const play = playPath(path), mo = motion(play, 19, 60);
  // (going round a ball 5 m across at 2 to 3 m/s takes about 3 m/s² of turning: no more than that, and no spikes over it)
  assert.ok(path.report.accel.p99 < 5 && path.report.accel.max < 2.5 * path.report.accel.p99, JSON.stringify(path.report.accel));
  // the look-at jumps from the rock to a point beyond at 4-9 s: the gaze's angular acceleration stays bounded
  assert.ok(path.report.gaze.max < 6, JSON.stringify(path.report.gaze));
  // the hold from 12 s to 15 s: the eye barely moves in its middle
  const a = play(13).eye, b = play(14).eye; assert.ok(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) < 0.05, `${a} ${b}`);
  assert.equal(mo.accel.length > 900, true);
});

test('a hold at the end of a close approach, leaving back the way it came: the eye goes in, stops and comes out (no overshoot and back)', () => {
  // in to a point beside the rock, a hold, then out again the way it came (a hairpin, which smoothing rounds off)
  const ks = [[0, [-8, 0.5, 0], [0, 0, 0]], [5, [-2.2, 0.3, 0.1], [0, 0, 0]], [9, [-1.6, 0.2, 0.2], [0, 0, 0], 1], [14, [-1.6, 0.2, 0.2], [0, 0, 0], 1], [18, [-6, 1.5, -1], [0, 0, 0]], [22, [-9, 2, -3], [0, 0, 0]]];
  const share = u => Math.max(0, 1 - Math.min(Math.abs(u - 2), Math.abs(u - 3)) / 1.5);
  const clearance = clearanceFromSamples({ surface: rock, want: () => 0.3 });
  const path = makePath({ keys: ks, clearance, keep: share, spacing: 0.8, iterations: 300, passes: 80 });
  const play = playPath(path), hold = play(11).eye;
  // coming in (from 6 s to the hold at 9 s): every step nearer the hold, never past it and back
  let last = Infinity, back = 0;
  for (let T = 6; T <= 9; T += 1 / 60) { const d = Math.hypot(...play(T).eye.map((v, c) => v - hold[c])); back = Math.max(back, d - last); last = d; }
  assert.ok(back < 2e-4, `the eye turns back before the hold by ${back} m a frame`);
  // going out (from the hold at 14 s): every step farther
  last = 0; let turn = 0;
  for (let T = 14; T <= 17; T += 1 / 60) { const d = Math.hypot(...play(T).eye.map((v, c) => v - hold[c])); turn = Math.max(turn, last - d); last = d; }
  assert.ok(turn < 2e-4, `the eye comes back toward the hold after leaving by ${turn} m a frame`);
  const mo = motion(play, path.end, 60), peak = Math.max(...mo.accel.filter(x => x[0] > 6 && x[0] < 17).map(x => x[1]));
  assert.ok(peak < 2.5, `acceleration round the hold ${peak}`);
});
