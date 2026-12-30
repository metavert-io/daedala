// character/quadruped: Dubins routes (the shortest turning no tighter than a radius: a straight line where it can, a half
// circle to turn about to a point beside it); a trot over a straight course whose stride is its speed over its rate and
// whose duty is the gait's, the feet fixed while planted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dubins, poseFromFrames, frameXY } from '../../src/character/quadruped.js';
import { dogSkeleton, createDogMotion } from '../../src/character/dog.js';
import { createRig, fk, restPose } from '../../src/character/rig.js';

const lengthOf = P => { let s = 0; for (let i = 1; i < P.length; i++) s += Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]); return s; };

test('dubins: a straight line ahead; a half circle to turn about; ends where and as asked', () => {
  const S = dubins([0, 0], 0, [0, 2], 0, 0.3);
  assert.ok(Math.abs(lengthOf(S) - 2) < 1e-6);
  // heading +z (h = 0), back the other way (h = pi) 0.6 m to its left (+x): a half circle of radius 0.3
  const U = dubins([0, 0], 0, [0.6, 0], Math.PI, 0.3);
  assert.ok(Math.abs(lengthOf(U) - Math.PI * 0.3) < 0.01, `${lengthOf(U)}`);
  for (let k = 0; k < 50; k++) {
    const p0 = [Math.sin(k) * 2, Math.cos(k * 1.3)], p1 = [Math.cos(k * 0.7), Math.sin(k * 2.1) * 2], h0 = k * 0.9, h1 = k * 1.7;
    const P = dubins(p0, h0, p1, h1, 0.25), e = P[P.length - 1];
    assert.ok(Math.hypot(e[0] - p1[0], e[1] - p1[1]) < 0.01);
    // never sharper than the radius: the turn between samples 2 cm apart at most 2 / 25 radians (with a little slack)
    for (let i = 2; i < P.length; i++) {
      const a = Math.atan2(P[i - 1][0] - P[i - 2][0], P[i - 1][1] - P[i - 2][1]), b = Math.atan2(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]);
      const d = Math.abs(((b - a + 3 * Math.PI) % (2 * Math.PI)) - Math.PI), seg = Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]);
      if (seg > 0.005) assert.ok(d <= seg / 0.25 * 1.05 + 1e-6, `turned ${d} over ${seg}`);
    }
  }
});

test('a trot on the flat: the stride is the speed over the rate, the duty is the gait\'s, planted feet do not move', () => {
  const rig = createRig(dogSkeleton()), Q = createDogMotion(rig);
  const plan = Q.plan([{ t: 0, kind: 'stand', at: [0, 0], facing: [0, 1], mood: 'eager' }, { t: 10, kind: 'go', to: [0, 8], facing: [0, 1], gait: 'trot', speed: 1.5 }], { ground: () => 0, seed: 1 });
  const mv = plan.segs.find(s => s.kind === 'move');
  // in the steady middle: the LF's touchdowns a stride apart
  const td = Q.footfalls(plan, mv).filter(f => f.leg === 'LF' && f.t - mv.t0 > 1.5 && f.t - mv.t0 < mv.tMove - 1.5);
  assert.ok(td.length >= 4);
  const stride = Math.hypot(td[2].at[0] - td[1].at[0], td[2].at[2] - td[1].at[2]), want = 1.5 / Q.spec.gaits.trot.freq(1.5);
  assert.ok(Math.abs(stride - want) / want < 0.03, `stride ${stride} vs ${want}`);
  assert.ok(Math.abs(mv.legs.LF.duty - Q.spec.gaits.trot.duty(1.5)) < 1e-9);
  let slide = 0; const prev = {};
  for (let k = 0; k < 6 * 60; k++) {
    const t = mv.t0 + k / 60, r = Q.pose(plan, t, {}), W = fk(rig, r.pose);
    for (const f of r.feet) { const p = W.pos[Q.legInfo[f.leg].foot]; if (f.planted && prev[f.leg]?.planted) slide = Math.max(slide, Math.hypot(p[0] - prev[f.leg].p[0], p[2] - prev[f.leg].p[2])); prev[f.leg] = { p, planted: f.planted }; }
  }
  assert.ok(slide < 0.004, `slid ${slide}`);
});

test('poseFromFrames gives back the frames it was given', () => {
  const rig = createRig(dogSkeleton()), W0 = fk(rig, restPose(rig));
  const rot = W0.rot.map((q, i) => (i % 3 ? frameXY([1, 0.2 * i, 0], [0.1, 1, 0.3 * (i % 5)]) : q));
  const pose = poseFromFrames(rig, rot, [0, 0.5, 0]), W = fk(rig, pose);
  W.rot.forEach((q, i) => { const d = Math.abs(q[0] * rot[i][0] + q[1] * rot[i][1] + q[2] * rot[i][2] + q[3] * rot[i][3]); assert.ok(d > 1 - 1e-9); });
});

// ---- the head and the body as the eye follows them: at 60 frames a second, no frame where a velocity jumps (a pop is a
// sudden change of velocity, not a fast turn). Ceilings: the head's angular acceleration 160 rad/s^2 (a bell-shaped turn
// reaching 450 deg/s in 0.15 s), a frame's step at most half as far again from its neighbours' mean as that mean (or a
// floor: 0.004 rad, 1 mm), the nose's acceleration 40 m/s^2.
const rng = seed => { let a = seed >>> 0 || 1; return () => { a = (a + 0x6d2b79f5) >>> 0; let x = a; x = Math.imul(x ^ (x >>> 15), x | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296; }; };
const qmulT = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const rotvecT = (a, b) => { let d = qmulT(b, [-a[0], -a[1], -a[2], a[3]]); if (d[3] < 0) d = d.map(x => -x); const s = Math.hypot(d[0], d[1], d[2]); if (s < 1e-12) return [0, 0, 0]; const g = 2 * Math.atan2(s, d[3]); return [d[0] / s * g, d[1] / s * g, d[2] / s * g]; };
const qrotT = (q, v) => { const [x, y, z, w] = q, tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]); return [v[0] + w * tx + y * tz - z * ty, v[1] + w * ty + z * tx - x * tz, v[2] + w * tz + x * ty - y * tx]; };
// the worst of a track's frames: angular acceleration, step ratio (rotations); linear acceleration, step ratio (points)
function jerks(rot, pts, dt) {
  const mag = v => Math.hypot(v[0], v[1], v[2]), out = { alpha: 0, ratio: 0, accel: 0, pratio: 0, at: {} };
  const w = rot.map((q, k) => (k ? rotvecT(rot[k - 1], q) : [0, 0, 0]));
  const st = pts.map((p, k) => (k ? [p[0] - pts[k - 1][0], p[1] - pts[k - 1][1], p[2] - pts[k - 1][2]] : [0, 0, 0]));
  const against = (a, b, c, fl) => { const m = [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2, (a[2] + c[2]) / 2]; return mag([b[0] - m[0], b[1] - m[1], b[2] - m[2]]) / Math.max(mag(m), fl); };
  for (let k = 2; k < rot.length - 1; k++) {
    const al = mag([w[k][0] - w[k - 1][0], w[k][1] - w[k - 1][1], w[k][2] - w[k - 1][2]]) / dt / dt, ac = mag([st[k][0] - st[k - 1][0], st[k][1] - st[k - 1][1], st[k][2] - st[k - 1][2]]) / dt / dt;
    const r = against(w[k - 1], w[k], w[k + 1], 0.004), pr = against(st[k - 1], st[k], st[k + 1], 0.001);
    if (al > out.alpha) { out.alpha = al; out.at.alpha = k; } if (r > out.ratio) { out.ratio = r; out.at.ratio = k; }
    if (ac > out.accel) { out.accel = ac; out.at.accel = k; } if (pr > out.pratio) { out.pratio = pr; out.at.pratio = k; }
  }
  return out;
}
// the worst of a scalar's frames (the jaw's angle): its second difference over dt^2, and its step against its neighbours'
function jerks1(xs, dt, floor) {
  let alpha = 0, ratio = 0, at = 0;
  for (let k = 1; k < xs.length - 2; k++) {
    const s0 = xs[k] - xs[k - 1], s1 = xs[k + 1] - xs[k], s2 = xs[k + 2] - xs[k + 1], m = (s0 + s2) / 2;
    alpha = Math.max(alpha, Math.abs(s1 - s0) / dt / dt);
    const r = Math.abs(s1 - m) / Math.max(Math.abs(m), floor); if (r > ratio) { ratio = r; at = k; }
  }
  return { alpha, ratio, at };
}
const tailTip = (rig, W) => { const i = rig.index.get('tail5'), d = qrotT(W.rot[i], [0, 1, 0]), L = rig.bones[i].length; return [W.pos[i][0] + d[0] * L, W.pos[i][1] + d[1] * L, W.pos[i][2] + d[2] * L]; };

// a dog sitting at the origin facing +z, offered things to look at that come and go, move about (round behind it, jiggling,
// jumping a little now and then) and sounds from all round
function lookScene(seed) {
  const rig = createRig(dogSkeleton()), Q = createDogMotion(rig), R = rng(seed);
  const plan = Q.plan([{ t: -10, kind: 'sit', at: [0, 0], facing: [0, 1], mood: 'eager' }], { ground: () => 0, seed });
  const things = Array.from({ length: 6 }, (_, i) => ({ a0: R() * 2 * Math.PI, r: 0.8 + R() * 1.5, y: 0.2 + R() * 1.2, spin: i < 3 ? (R() - 0.5) * 2.4 : 0, jig: R() * 0.06, f: 3 + R() * 5, hop: R() * 60 }));
  const at = (h, t) => { const a = h.a0 + h.spin * t, j = h.jig * Math.sin(t * h.f * 2 * Math.PI) + (t > h.hop ? 0.08 : 0); return [Math.sin(a) * h.r + j, h.y + j * 0.5, Math.cos(a) * h.r]; };
  const sets = Array.from({ length: 40 }, () => things.filter(() => R() < 0.6).map(h => ({ h, w: 0.3 + R() * 3 })));
  const attention = t => (sets[Math.max(0, Math.min(sets.length - 1, Math.floor(t / 1.7)))] ?? []).map(c => ({ point: at(c.h, t), weight: c.w }));
  const evs = Array.from({ length: 25 }, (_, i) => { const h = things[Math.floor(R() * things.length)]; return { t: i * 2.4 + R() * 1.5, point: R() < 0.5 ? at(h, i * 2.4) : tt => at(h, tt), strength: 0.5 + R() }; });
  // (the last seconds' events: at a rate R, the look reaches back 0.75 R s of the story, an event held up to 3 s)
  const events = (t, R = 1) => evs.filter(e => e.t <= t && e.t > t - 0.75 * R - 4);
  return { rig, Q, plan, attention, events };
}

test('the head follows what it is offered without a jump: quick turns and pursuit in bells, never a flip', () => {
  for (const seed of [3, 17, 29]) {
    const { rig, Q, plan, attention, events } = lookScene(seed), h = rig.index.get('head');
    const rot = [], nose = [], yaw = [];
    for (let k = 0; k < 55 * 60; k++) {
      const t = 2 + k / 60, r = Q.pose(plan, t, { attention, events: events(t) }), W = fk(rig, r.pose), d = qrotT(W.rot[h], [0, 1, 0]);
      rot.push(W.rot[h]); nose.push([W.pos[h][0] + d[0] * rig.bones[h].length, W.pos[h][1] + d[1] * rig.bones[h].length, W.pos[h][2] + d[2] * rig.bones[h].length]); yaw.push(Math.atan2(d[0], d[2]));
    }
    const J = jerks(rot, nose, 1 / 60);
    assert.ok(J.alpha < 160, `seed ${seed}: the head's angular acceleration ${J.alpha.toFixed(0)} rad/s^2 at ${(2 + J.at.alpha / 60).toFixed(2)} s`);
    assert.ok(J.ratio < 1.5, `seed ${seed}: a step ${J.ratio.toFixed(2)} x off its neighbours' at ${(2 + J.at.ratio / 60).toFixed(2)} s`);
    assert.ok(J.accel < 40 && J.pratio < 1.5, `seed ${seed}: the nose ${J.accel.toFixed(1)} m/s^2, ${J.pratio.toFixed(2)} x`);
    // never a flip (a look passing behind the dog throwing the head from one side to the other): the muzzle's heading
    // moves less than a quarter of a radian in a frame (a quick turn of a bell 130 degrees across reaches about 0.2)
    let flip = 0; for (let k = 1; k < yaw.length; k++) flip = Math.max(flip, Math.abs(Math.atan2(Math.sin(yaw[k] - yaw[k - 1]), Math.cos(yaw[k] - yaw[k - 1]))));
    assert.ok(flip < 0.25, `seed ${seed}: the head turned ${flip.toFixed(3)} rad in a frame`);
  }
});

test('the head: a moment reached by seeking is the moment reached by playing', () => {
  const { Q, plan, attention, events } = lookScene(7), ts = Array.from({ length: 120 }, (_, i) => 3 + i * 0.37);
  const played = ts.map(t => Q.pose(plan, t, { attention, events: events(t) }).pose.d);
  const order = ts.map((_, i) => i).sort((a, b) => ((a * 7919) % 120) - ((b * 7919) % 120));
  for (const i of order) { const d = Q.pose(plan, ts[i], { attention, events: events(ts[i]) }).pose.d; d.forEach((q, k) => q.forEach((x, c) => assert.ok(Math.abs(x - played[i][k][c]) < 1e-12, `${ts[i]}`))); }
});

test('the body and face across its changes (getting up, a trot out and back, sitting, lying down, dropping off): no jumps', () => {
  const rig = createRig(dogSkeleton()), Q = createDogMotion(rig);
  const plan = Q.plan([
    { t: 0, kind: 'sit', at: [0, 0], facing: [0, 1], mood: 'eager' }, { t: 8, kind: 'sit', mood: 'begging' },
    { t: 20, kind: 'visit', to: [0.9, 0.5, 1.7], arrive: 22.5, leave: 25, back: true, gait: 'trot' },
    { t: 40, kind: 'lie', at: [1.6, -0.9], facing: [1, 0], mood: 'sleepy', circle: 1, circleDir: 1, doze: true },
  ], { ground: () => 0, seed: 4 });
  const h = rig.index.get('head'), c = rig.index.get('chest'), ear = rig.index.get('earL');
  const rot = [], nose = [], chest = [], earRel = [], lids = [], breath = [], tail = [], jaw = [];
  for (let k = 0; k < 95 * 60; k++) {
    const t = 2 + k / 60, r = Q.pose(plan, t, {}), W = fk(rig, r.pose), d = qrotT(W.rot[h], [0, 1, 0]);
    rot.push(W.rot[h]); chest.push(W.pos[c]); nose.push([W.pos[h][0] + d[0] * 0.2, W.pos[h][1] + d[1] * 0.2, W.pos[h][2] + d[2] * 0.2]);
    earRel.push(qmulT([-W.rot[h][0], -W.rot[h][1], -W.rot[h][2], W.rot[h][3]], W.rot[ear])); lids.push(r.face.lids.L); breath.push(r.breath);
    tail.push(tailTip(rig, W)); jaw.push(r.face.jaw);
  }
  const J = jerks(rot, nose, 1 / 60), C = jerks(rot, chest, 1 / 60), TJ = jerks(rot, tail, 1 / 60), JJ = jerks1(jaw, 1 / 60, 0.002);
  // the tail's tip (getting up from a sit, its wag through the changes of mood, lying down) and the jaw (panting in bouts,
  // licking, across the moods): no jumps
  assert.ok(TJ.accel < 660 && TJ.pratio < 1.5, `the tail: ${TJ.accel.toFixed(0)} m/s^2 at ${(2 + TJ.at.accel / 60).toFixed(2)} s, ${TJ.pratio.toFixed(2)} x at ${(2 + TJ.at.pratio / 60).toFixed(2)} s`);
  assert.ok(JJ.alpha < 170 && JJ.ratio < 1.5, `the jaw: ${JJ.alpha.toFixed(0)} rad/s^2, ${JJ.ratio.toFixed(2)} x at ${(2 + JJ.at / 60).toFixed(2)} s`);
  assert.ok(J.alpha < 160 && J.ratio < 1.5, `the head: ${J.alpha.toFixed(0)} rad/s^2, ${J.ratio.toFixed(2)} x at ${(2 + (J.at.ratio ?? 0) / 60).toFixed(2)} s`);
  assert.ok(J.accel < 40 && J.pratio < 1.5, `the nose: ${J.accel.toFixed(1)} m/s^2 at ${(2 + J.at.accel / 60).toFixed(2)} s, ${J.pratio.toFixed(2)} x at ${(2 + J.at.pratio / 60).toFixed(2)} s`);
  assert.ok(C.accel < 40 && C.pratio < 1.5, `the chest: ${C.accel.toFixed(1)} m/s^2 at ${(2 + C.at.accel / 60).toFixed(2)} s, ${C.pratio.toFixed(2)} x at ${(2 + C.at.pratio / 60).toFixed(2)} s`);
  // as it drops off and as its mood changes: the lids, the ears and the breath carried over, not switched
  const lie = plan.segs.find(s => s.kind === 'hold' && s.posture === 'lie'), on = (lie.since ?? lie.t0) + Q.spec.habits.settle;
  for (const tc of [on, 8]) {
    const k = Math.round((tc - 2) * 60);
    for (let j = k - 3; j <= k + 3; j++) {
      assert.ok(Math.abs(lids[j + 1] - lids[j]) < 0.03, `the lids at ${(2 + j / 60).toFixed(2)} s: ${lids[j]} to ${lids[j + 1]}`);
      assert.ok(Math.abs(breath[j + 1] - breath[j]) < 0.002, `the chest at ${(2 + j / 60).toFixed(2)} s`);
      const e = Math.hypot(...rotvecT(earRel[j], earRel[j + 1]));
      assert.ok(e < 0.03, `the ear at ${(2 + j / 60).toFixed(2)} s turned ${e.toFixed(3)} rad in a frame`);
    }
  }
});

test('glances: as often as the mood has it, never sooner than the least hold after the last', () => {
  const rig = createRig(dogSkeleton()), Q = createDogMotion(rig, { habits: { glanceEvery: { eager: 2, content: 10 }, glanceMin: 1 } });
  const plan = Q.plan([{ t: 0, kind: 'sit', at: [0, 0], facing: [0, 1], mood: 'eager' }, { t: 1000, kind: 'sit', mood: 'content' }], { ground: () => 0, seed: 9 });
  const G = plan.sched.glance, inE = G.filter(g => g.t > 0 && g.t < 1000).length, inC = G.filter(g => g.t > 1000 && g.t < 2000).length;
  for (let i = 1; i < G.length; i++) assert.ok(G[i].t - G[i - 1].t >= 1 - 1e-9);
  // (eager about one in 2 s past the least hold, content about one in 10 s)
  assert.ok(inE > 250 && inE < 450, `eager ${inE}`);
  assert.ok(inC > 60 && inC < 140, `content ${inC}`);
});

test('at a rate faster than life its habits and its looks keep to the viewer\'s time: no flicker at 60 frames a second', () => {
  // (a time-lapse: 18 story seconds a real second, a frame every 18 / 60 s of the story; its mood changing on the way)
  for (const seed of [5, 23]) {
    const S = lookScene(seed), { rig, Q, attention, events } = S, R = 18;
    const plan = Q.plan([{ t: -10, kind: 'sit', at: [0, 0], facing: [0, 1], mood: 'eager' }, { t: 400, kind: 'sit', mood: 'begging' }, { t: 800, kind: 'sit', mood: 'content' }], { ground: () => 0, seed });
    const h = rig.index.get('head'), rot = [], nose = [], tail = [], jaw = [];
    for (let k = 0; k < 60 * 60; k++) {
      const t = 2 + k * R / 60, r = Q.pose(plan, t, { attention, events: events(t, R), rate: R }), W = fk(rig, r.pose), d = qrotT(W.rot[h], [0, 1, 0]);
      rot.push(W.rot[h]); nose.push([W.pos[h][0] + d[0] * 0.2, W.pos[h][1] + d[1] * 0.2, W.pos[h][2] + d[2] * 0.2]); tail.push(tailTip(rig, W)); jaw.push(r.face.jaw);
    }
    const J = jerks(rot, nose, 1 / 60), T = jerks(rot, tail, 1 / 60), JJ = jerks1(jaw, 1 / 60, 0.002);
    assert.ok(J.alpha < 160 && J.ratio < 1.5, `seed ${seed}: the head ${J.alpha.toFixed(0)} rad/s^2, ${J.ratio.toFixed(2)} x`);
    assert.ok(J.accel < 40 && J.pratio < 1.5, `seed ${seed}: the nose ${J.accel.toFixed(1)} m/s^2, ${J.pratio.toFixed(2)} x`);
    assert.ok(T.accel < 660 && T.pratio < 1.5, `seed ${seed}: the tail ${T.accel.toFixed(0)} m/s^2, ${T.pratio.toFixed(2)} x`);
    assert.ok(JJ.alpha < 170 && JJ.ratio < 1.5, `seed ${seed}: the jaw ${JJ.alpha.toFixed(0)} rad/s^2, ${JJ.ratio.toFixed(2)} x`);
  }
});

test('at a rate, a moment reached by seeking is the moment reached by playing', () => {
  const { Q, plan, attention, events } = lookScene(11), R = 18, ts = Array.from({ length: 80 }, (_, i) => 5 + i * 3.7);
  const played = ts.map(t => Q.pose(plan, t, { attention, events: events(t, R), rate: R }).pose.d);
  // (the plan's caches for that rate dropped first: what was worked out once is worked out again the same)
  plan.perRate?.clear();
  const order = ts.map((_, i) => i).sort((a, b) => ((a * 7919) % 80) - ((b * 7919) % 80));
  for (const i of order) { const d = Q.pose(plan, ts[i], { attention, events: events(ts[i], R), rate: R }).pose.d; d.forEach((q, k) => q.forEach((x, c) => assert.ok(Math.abs(x - played[i][k][c]) < 1e-12, `${ts[i]}`))); }
});
