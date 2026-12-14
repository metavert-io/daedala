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
