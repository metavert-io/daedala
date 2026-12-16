// Characters (motion): a piece too big for one hand (a log, a split) picked up in both hands. Squatting, each hand takes
// its own end; as it comes up the grips go over to the ones it is carried by, and it is carried in both, laid level
// across in front of the belly, the hands under it on their own sides, palms up; neither hand lets go of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRig, ROLES_MAKEHUMAN, humanoidSkeleton } from '../../src/character/rig.js';
import { createPerformer } from '../../src/character/motion.js';
import { bodyCapsules } from '../../src/character/collide.js';
import { handFrame } from '../../src/character/hand.js';
import { add, sub, dot, scale, qrot, qmul, qframe, length } from '../../src/character/math.js';

const rig = createRig(humanoidSkeleton({ height: 1.75 }), { roles: ROLES_MAKEHUMAN });
const S = rig.roles.sides, F = { L: handFrame(rig, 'L'), R: handFrame(rig, 'R') };
const fwdOf = yaw => [Math.sin(yaw), 0, Math.cos(yaw)], rightOf = yaw => [-Math.cos(yaw), 0, Math.sin(yaw)];
const palmOf = (w, h) => add(w.pos[S[h].hand], qrot(w.rot[S[h].hand], [0, 0.06, 0]));
const toSeg = (p, a, b) => { const ab = sub(b, a), u = Math.max(0, Math.min(1, dot(sub(p, a), ab) / dot(ab, ab))); return length(sub(p, add(a, scale(ab, u)))); };

test('motion: a log lifted in both hands is carried level across in front, each hand under its own end', () => {
  const D = 0.12, L = 0.45;
  const log = { pose: { pos: [0.02, D / 2, 0.42], quat: qframe([1, 0, 0.1], [0, 1, 0]) }, length: L, diameter: D, type: 'log' };
  const acts = [
    { t0: 0, t1: 0.9, kind: 'crouch', target: { at: [0, 0], facing: [0, 1] } },
    { t0: 0.9, t1: 2.8, kind: 'pick', target: { pieces: ['log'], hand: 'both', hold: 'two-hands' } },
    { t0: 2.8, t1: 4.4, kind: 'stand', target: { from: 'crouch' } },
    { t0: 4.4, t1: 6, kind: 'wait', target: {} },
  ];
  const P = createPerformer(rig, { actions: acts, objects: { log }, start: { pos: [0, 0], facing: [0, 1] }, seed: 5, capsules: bodyCapsules(rig) });
  let n = 0, gap = 0, palmUp = 1, tilt = 0, along = 0, aheadMin = 1, aheadMax = 0, crossed = 0, apart = 0;
  P.run({ t0: 0, t1: 6, fps: 30, onFrame: (t, pose, info) => {
    if (t < 4.6) return;
    const w = info.world, H = info.holds.find(x => x.item === 'log');
    assert.ok(H, `the log was let go of at ${t.toFixed(2)} s`);
    n++;
    const hr = w.rot[S[H.hand].hand], c = add(w.pos[S[H.hand].hand], qrot(hr, H.offset.pos)), ax = qrot(qmul(hr, H.offset.rot), [0, 1, 0]);
    const a = add(c, scale(ax, -L / 2)), b = add(c, scale(ax, L / 2)), fwd = fwdOf(info.state.yaw), right = rightOf(info.state.yaw);
    for (const h of ['L', 'R']) { gap = Math.max(gap, toSeg(palmOf(w, h), a, b) - D / 2); palmUp = Math.min(palmUp, qrot(w.rot[S[h].hand], F[h].palm)[1]); }
    tilt = Math.max(tilt, Math.abs(ax[1])); along = Math.max(along, Math.abs(dot(ax, fwd)));
    const ahead = dot(sub(c, w.pos[rig.roles.pelvis]), fwd); aheadMin = Math.min(aheadMin, ahead); aheadMax = Math.max(aheadMax, ahead);
    if (dot(sub(w.pos[S.R.hand], w.pos[S.L.hand]), right) < 0) crossed++;
    apart = Math.max(apart, Math.abs(w.pos[S.L.hand][1] - w.pos[S.R.hand][1]));
  } });
  assert.ok(n > 30);
  // (hung from one hand and let go of by the other, it hung at the side, the free hand 35 cm from it)
  assert.ok(gap < 0.08, `a palm ${(gap * 100).toFixed(0)} cm from the log`);
  assert.ok(palmUp > 0.3, `a palm turned ${palmUp.toFixed(2)} up: not under the log`);
  // (level: its long axis within 10 degrees of the horizontal (sin 10 = 0.17), the hands at one height; hung from a hand
  // turned as far as its forearm went, it was 30-45 degrees on end)
  assert.ok(tilt < 0.17, `the log ${(Math.asin(tilt) * 180 / Math.PI).toFixed(0)} degrees on end`);
  assert.ok(apart < 0.015, `the hands ${(apart * 100).toFixed(1)} cm apart in height`);
  assert.ok(along < 0.4, `the log ${along.toFixed(2)} pointing ahead: not across`);
  assert.ok(aheadMin > 0.1 && aheadMax < 0.5, `the log ${aheadMin.toFixed(2)}-${aheadMax.toFixed(2)} m in front of the pelvis`);
  assert.equal(crossed, 0, 'the arms crossed under the log');
});

test('motion: walking with a log in both hands, a carryAside on the walk holds it to that side, easing in and out', () => {
  const D = 0.12, L = 0.45;
  // (the log's middle to the walker's right of the pelvis (m), each frame of the walk's middle, with the walk's carryAside)
  const run = aside => {
    const log = { pose: { pos: [0.02, D / 2, 0.42], quat: qframe([1, 0, 0.1], [0, 1, 0]) }, length: L, diameter: D, type: 'log' };
    const acts = [
      { t0: 0, t1: 0.9, kind: 'crouch', target: { at: [0, 0], facing: [0, 1] } },
      { t0: 0.9, t1: 2.8, kind: 'pick', target: { pieces: ['log'], hand: 'both', hold: 'two-hands' } },
      { t0: 2.8, t1: 4.4, kind: 'stand', target: { from: 'crouch' } },
      { t0: 4.4, t1: 8.4, kind: 'walk', target: { path: [[0, 0], [0, 3]], speed: 0.75, carry: ['log'], ...(aside ? { carryAside: aside } : {}) } },
    ];
    const P = createPerformer(rig, { actions: acts, objects: { log }, start: { pos: [0, 0], facing: [0, 1] }, seed: 5, capsules: bodyCapsules(rig) });
    const side = [];
    P.run({ t0: 0, t1: 8.4, fps: 30, onFrame: (t, pose, info) => {
      const w = info.world, H = info.holds.find(x => x.item === 'log'); if (!H) return;
      const c = add(w.pos[S[H.hand].hand], qrot(w.rot[S[H.hand].hand], H.offset.pos));
      if (t > 5.6 && t < 7.2) side.push(dot(sub(c, w.pos[rig.roles.pelvis]), rightOf(info.state.yaw)));
    } });
    return side.reduce((a, b) => a + b, 0) / side.length;
  };
  const plain = run(0), aside = run(0.12);
  assert.ok(aside - plain > 0.08, `held only ${((aside - plain) * 100).toFixed(1)} cm further to the right`);
});
