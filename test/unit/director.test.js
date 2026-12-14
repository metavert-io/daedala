// director: a camera that follows a baked run stage by stage.
// - The clock: sim time rises continuously with playback time, runs at the asked speed in a slow stretch, eases in and out
//   of it without jumps, and realAt is simAt's exact inverse.
// - at(r) is pure: the same answer for the same r, in any order (scrubbing, running backwards).
// - Shots: a cut flags its first frame and changes the shot; an ease (cut: false) leaves the eye continuous; a stage that
//   waits keeps the camera until the next one starts; an overlapping stage takes over at its t - lead.
// - Following a moving part: the look target is the part's place averaged over a window, so steady motion has no lag.
// - frameShot keeps every point inside the view; the reveal ends on the overview.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDirector, createTimeline, frameShot } from '../../src/director/index.js';

const near = (a, b, tol, msg) => assert.ok(Math.hypot(...a.map((v, i) => v - b[i])) <= tol, `${msg ?? ''} ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
// a ball rolling along x at 0.1 m/s; a block that falls under gravity from t = 20
const poseOf = (part, s) => (part === 'ball' ? { p: [s * 0.1, 0.2, 0] } : part === 'block' ? { p: [1, Math.max(0, 1 - 4.905 * Math.max(0, s - 20) ** 2), 0] } : { p: [0, 0, 0] });
const stages = [
  { name: 'start', t: 0.5, done: 1, focus: [0, 0.1, 0], shot: { kind: 'static', distance: 0.6 } },
  { name: 'roll', t: 2, done: 8, focus: { part: 'ball' }, shot: { kind: 'track', slow: 0.25, slowAround: [4, 5], distance: 0.5 } },
  { name: 'wait', t: 9, done: 18, focus: [0.5, 0.1, 0], shot: { kind: 'orbit', cut: false } },
  { name: 'fall', t: 20, done: 20.4, focus: { part: 'block' }, shot: { kind: 'push', slow: 0.3, lead: 0.4 } },
  { name: 'late', t: 20.2, done: 22, focus: [2, 0, 0], shot: { kind: 'crane', lead: 0.2 } },
  { name: 'never', t: -1, done: -1, focus: [9, 9, 9] },
];
const overview = { centre: [1, 0.3, 0], radius: 1.5, eye: [1, 2, 4], look: [1, 0.3, 0] };
const make = () => createDirector({ stages, duration: 26, poseOf, overview, options: { intro: 1.5, reveal: 5 } });

test('the clock: continuous and increasing, slow where asked, eased, realAt the inverse of simAt', () => {
  const d = make(), { simAt, realAt } = d.timeline;
  let last = -1, worstJump = 0;
  for (let r = 0; r <= d.realDuration; r += 1 / 240) { const s = simAt(r); assert.ok(s >= last - 1e-12, `sim time went back at ${r}`); if (last >= 0) worstJump = Math.max(worstJump, s - last); last = s; }
  assert.ok(worstJump <= 1 / 240 + 1e-9, `sim time jumped ${worstJump}`);
  // the intro holds sim time at 0
  assert.equal(simAt(1.0), 0);
  assert.ok(Math.abs(realAt(0) - 1.5) < 1e-12);
  // inside the slow stretch the clock runs at a quarter speed, exactly
  const r0 = realAt(4.5), v = (simAt(r0 + 0.1) - simAt(r0 - 0.1)) / 0.2;
  assert.ok(Math.abs(v - 0.25) < 1e-6, `speed ${v}`);
  assert.ok(Math.abs(d.at(r0).speed - 0.25) < 1e-6);
  // and at full speed away from it
  const r1 = realAt(12); assert.ok(Math.abs((simAt(r1 + 0.1) - simAt(r1 - 0.1)) / 0.2 - 1) < 1e-6);
  // eased: the speed changes by little from one frame to the next (between the intro's hold and the run's end)
  let worst = 0; for (let r = 1.5 + 0.05; r < d.timeline.realAt(26) - 0.05; r += 1 / 60) worst = Math.max(worst, Math.abs(d.at(r + 1 / 60).speed - d.at(r).speed));
  assert.ok(worst < 0.08, `speed changes by ${worst} in a frame`);
  // inverse both ways
  for (let s = 0; s <= 26; s += 0.137) assert.ok(Math.abs(simAt(realAt(s)) - s) < 1e-9, `at ${s}`);
  // slowed playback takes longer: 1 s of sim at 0.25 takes 4 s
  assert.ok(Math.abs(realAt(4.75) - realAt(4.25) - 2) < 1e-6);
});

test('a timeline alone: overlapping slow stretches take the slowest', () => {
  const tl = createTimeline({ duration: 10, segments: [{ t0: 3, t1: 6, speed: 0.5 }, { t0: 4, t1: 5, speed: 0.2 }], ease: 0.3 });
  const r = tl.realAt(4.5); assert.ok(Math.abs((tl.simAt(r + 0.05) - tl.simAt(r - 0.05)) / 0.1 - 0.2) < 1e-6);
  const r2 = tl.realAt(5.7); assert.ok(Math.abs((tl.simAt(r2 + 0.05) - tl.simAt(r2 - 0.05)) / 0.1 - 0.5) < 1e-6);
});

test('at(r) is pure: the same answers forwards, backwards and twice', () => {
  const d = make(), rs = []; for (let r = 0; r <= d.realDuration; r += 0.173) rs.push(r);
  const fwd = rs.map(r => d.at(r)), back = rs.slice().reverse().map(r => d.at(r)).reverse();
  assert.deepEqual(back, fwd);
  assert.deepEqual(rs.map(r => d.at(r)), fwd);
  // a fresh director plans the same
  assert.deepEqual(make().at(rs[40]), fwd[40]);
});

test('shots: a cut flags its first frame and changes the shot; an ease keeps the eye continuous', () => {
  const d = make(), sh = d.shots;
  assert.deepEqual(sh.map(s => s.stage), [null, 'start', 'roll', 'wait', 'fall', 'late', null]);
  assert.equal(sh[0].kind, 'overview'); assert.equal(sh.at(-1).kind, 'reveal');
  // 'roll' cuts
  const k = sh.findIndex(s => s.stage === 'roll'), r = sh[k].start;
  assert.equal(d.at(r).cut, true); assert.equal(d.at(r).shot, k); assert.equal(d.at(r - 0.01).shot, k - 1);
  assert.equal(d.at(r + 0.1).cut, false);
  assert.ok(Math.hypot(...d.at(r).eye.map((v, i) => v - d.at(r - 0.01).eye[i])) > 0.05, 'the eye jumps at a cut');
  // 'wait' eases in: no jump in the eye across its start, and no cut flag
  const w = sh.findIndex(s => s.stage === 'wait'), rw = sh[w].start;
  assert.equal(d.at(rw).cut, false);
  near(d.at(rw + 1e-4).eye, d.at(rw - 1e-4).eye, 0.01, 'eased start');
  let worst = 0; for (let x = rw - 0.2; x < rw + 0.9; x += 1 / 120) worst = Math.max(worst, Math.hypot(...d.at(x + 1 / 120).eye.map((v, i) => v - d.at(x).eye[i])));
  assert.ok(worst < 0.05, `the eye moves ${worst} m in a frame while easing`);
});

test('a waiting stage keeps the camera; an overlapping one takes over at its t - lead; the reveal ends on the overview', () => {
  const d = make(), sh = d.shots, w = sh.findIndex(s => s.stage === 'wait');
  // 'wait' finished at 18 and 'fall' starts at 20 (lead 0.4): from 18 to 19.6 the camera is still on 'wait'
  assert.equal(d.at(d.realAt(19)).stage, 'wait');
  assert.ok(Math.abs(sh[w].end - d.realAt(19.6)) < 1e-9);
  // 'late' starts at 20.2 while 'fall' (done 20.4) still runs: it takes over at 20.0 at the earliest, or after minShot
  const f = sh.findIndex(s => s.stage === 'fall');
  assert.ok(Math.abs(sh[f + 1].start - Math.max(d.realAt(20.0), sh[f].start + 1.2)) < 1e-9);
  // 'never' did not fire: no shot
  assert.ok(!sh.some(s => s.stage === 'never'));
  // the active stage by sim time
  assert.equal(d.at(d.realAt(12)).active, 'wait');
  // the reveal: from the last shot to the overview, then held there
  const end = d.at(d.realDuration);
  near(end.eye, overview.eye, 1e-9); near(end.look, overview.look, 1e-9);
  assert.equal(end.kind, 'reveal');
  const rv = sh.at(-1); near(d.at(rv.start).eye, d.at(rv.start - 1e-6).eye, 0.02, 'the reveal starts where the last shot was');
});

test('following a moving part: the look is the window average (no lag on steady motion), the track keeps its offset', () => {
  const d = make(), k = d.shots.findIndex(s => s.stage === 'roll');
  const a = d.shots[k].start + 0.5, b = d.shots[k].end - 0.5;
  let off0 = null;
  for (let r = a; r < b; r += 0.25) {
    const c = d.at(r);
    near(c.look, [c.simTime * 0.1, 0.2, 0], 1e-9, `look at ${r}`);
    const off = c.eye.map((v, i) => v - c.look[i]);
    if (off0) near(off, off0, 1e-9, 'track offset'); else off0 = off;
  }
  // a falling block: the window average sits a little below the true place (s^2 averaged), within a few centimetres
  const fall = make(), r = fall.realAt(20.6), c = fall.at(r), truth = poseOf('block', c.simTime).p;
  assert.ok(Math.abs(c.look[1] - truth[1]) < 0.05, `${c.look[1]} vs ${truth[1]}`);
});

test('frameShot: every point inside the view, for several directions and aspects', () => {
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const pts = Array.from({ length: 60 }, () => [rnd() * 2 - 1 + 3, rnd() * 0.5, rnd() * 1.2 - 2]);
  for (const [dir, aspect, fov] of [[[0, -0.35, -1], 16 / 9, 40], [[1, -0.2, 0], 1, 30], [[0.3, -1, 0.2], 9 / 16, 50], [[-1, -0.5, -1], 2.4, 25]]) {
    const f = frameShot({ points: pts, fov, aspect, direction: dir });
    const fw = f.look.map((v, i) => v - f.eye[i]), l = Math.hypot(...fw), F = fw.map(v => v / l);
    // a right and up for the view (up as near world y as the direction allows)
    const wy = Math.abs(F[1]) > 0.99 ? [0, 0, 1] : [0, 1, 0];
    const Rr = [F[1] * wy[2] - F[2] * wy[1], F[2] * wy[0] - F[0] * wy[2], F[0] * wy[1] - F[1] * wy[0]], rl = Math.hypot(...Rr), R = Rr.map(v => v / rl);
    const U = [R[1] * F[2] - R[2] * F[1], R[2] * F[0] - R[0] * F[2], R[0] * F[1] - R[1] * F[0]];
    const tv = Math.tan(fov * Math.PI / 360), th = tv * aspect;
    for (const p of pts) {
      const q = p.map((v, i) => v - f.eye[i]), z = q[0] * F[0] + q[1] * F[1] + q[2] * F[2], x = q[0] * R[0] + q[1] * R[1] + q[2] * R[2], y = q[0] * U[0] + q[1] * U[1] + q[2] * U[2];
      assert.ok(z > 0 && Math.abs(x / z) <= th && Math.abs(y / z) <= tv, `outside: ${x / z} ${y / z} (${th} ${tv})`);
    }
  }
});

test('shot kinds: static holds its eye, orbit circles at its rate, push closes in, crane rises', () => {
  const d = createDirector({
    stages: [
      { name: 'a', t: 1, done: 3, focus: { part: 'ball' }, shot: { kind: 'static', distance: 0.5 } },
      { name: 'b', t: 5, done: 8, focus: [0, 0, 0], shot: { kind: 'orbit', orbit: 20, distance: 1 } },
      { name: 'c', t: 10, done: 13, focus: [0, 0, 0], shot: { kind: 'push', distance: 1 } },
      { name: 'd', t: 15, done: 18, focus: [0, 0, 0], shot: { kind: 'crane', distance: 1 } },
    ], duration: 22, poseOf, overview, options: { lead: 0 },
  });
  const sh = d.shots, A = sh[1], B = sh[2], Cc = sh[3], Dd = sh[4];
  near(d.at(A.start + 0.2).eye, d.at(A.end - 0.2).eye, 1e-9, 'static eye');
  assert.ok(Math.abs(d.at(A.start + 0.2).look[0] - d.at(A.end - 0.2).look[0]) > 0.1, 'static still turns to follow');
  const e1 = d.at(B.start + 1).eye, e2 = d.at(B.start + 2).eye, ang = Math.atan2(e1[0], e1[2]) - Math.atan2(e2[0], e2[2]);
  assert.ok(Math.abs(Math.abs(ang) - 20 * Math.PI / 180) < 1e-6, `orbit turned ${ang}`);
  assert.ok(Math.hypot(...d.at(Cc.end - 0.01).eye) < Math.hypot(...d.at(Cc.start + 0.01).eye) * 0.7, 'push closes in');
  assert.ok(d.at(Dd.end - 0.01).eye[1] > d.at(Dd.start + 0.01).eye[1] + 0.2, 'crane rises');
});

test('replays: the run waits while a stretch plays again, slower, from another angle, then goes on', async () => {
  const { createDirector } = await import('../../src/director/index.js');
  const stages = [{ name: 'a', t: 1, done: 2, focus: [0, 0, 0], shot: { kind: 'static', distance: 1 } }, { name: 'b', t: 3, done: 4, focus: [1, 0, 0], shot: { kind: 'static', distance: 1 } }];
  const plain = createDirector({ stages, duration: 6, options: { intro: 0, reveal: 1 } });
  const d = createDirector({ stages, duration: 6, options: { intro: 0, reveal: 1, replays: [{ from: 1.2, to: 1.8, at: 2.2, speed: 0.25, shot: { kind: 'static', distance: 0.5, azimuth: 90 }, focus: [0, 0, 0] }] } });
  const rp = d.timeline.replays[0];
  assert.ok(Math.abs((rp.end - rp.start) - 0.6 / 0.25) < 1e-9, JSON.stringify(rp));
  assert.ok(Math.abs(d.realDuration - plain.realDuration - 2.4) < 1e-6, `${d.realDuration} vs ${plain.realDuration}`);
  // before: as without; in it: the earlier moment, a cut, another eye; after: the run goes on from 2.2
  assert.deepEqual(d.at(1.5).eye, plain.at(1.5).eye);
  const mid = d.at(rp.start + 1.2);
  assert.ok(Math.abs(mid.simTime - 1.5) < 1e-9 && mid.replay === 0 && Math.abs(mid.speed - 0.25) < 1e-12, JSON.stringify(mid));
  assert.ok(d.at(rp.start).cut && d.at(rp.end).cut, 'it cuts in and back out');
  assert.ok(Math.abs(d.at(rp.end + 0.01).simTime - plain.at(plain.realAt(2.2) + 0.01).simTime) < 1e-6);
  // realAt gives a moment's first showing; at(r) is pure
  assert.ok(Math.abs(d.realAt(1.5) - plain.realAt(1.5)) < 1e-9 && Math.abs(d.realAt(3.5) - plain.realAt(3.5) - 2.4) < 1e-6);
  assert.deepEqual(d.at(rp.start + 0.7), d.at(rp.start + 0.7));
  assert.equal(plain.at(1.5).replay, -1);
});
