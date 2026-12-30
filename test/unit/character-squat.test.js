// Characters (motion): going down into a squat at an adult's pace (SQUAT_HAND_FROM s or more), a free hand goes to the
// front of the thigh by the knee and takes some of the weight on the way; at a quick pace it does not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRig, ROLES_MAKEHUMAN, humanoidSkeleton } from '../../src/character/rig.js';
import * as Motion from '../../src/character/motion.js';
import { bodyCapsules } from '../../src/character/collide.js';
import { add, sub, scale, qrot, length } from '../../src/character/math.js';

const rig = createRig(humanoidSkeleton({ height: 1.75 }), { roles: ROLES_MAKEHUMAN });
const S = rig.roles.sides;
const palmOf = (w, h) => add(w.pos[S[h].hand], qrot(w.rot[S[h].hand], [0, 0.06, 0]));

// (the right palm's nearest to the thigh by the knee, 82% of the way down it, through the middle of going down)
function nearKnee(dur) {
  const acts = [
    { t0: 0, t1: 2.5, kind: 'wait', target: {} },
    { t0: 2.5, t1: 2.5 + dur, kind: 'crouch', target: { at: [0, 0], facing: [0, 1] } },
    { t0: 2.5 + dur, t1: 4 + dur, kind: 'wait', target: {} },
  ];
  const P = Motion.createPerformer(rig, { actions: acts, objects: {}, start: { pos: [0, 0], facing: [0, 1] }, seed: 6, capsules: bodyCapsules(rig) });
  let near = Infinity;
  P.run({ t0: 0, t1: 4 + dur, fps: 30, onFrame: (t, pose, info) => {
    const u = (t - 2.5) / dur; if (u < 0.35 || u > 0.65) return;
    const w = info.world, a = w.pos[S.R.thigh], b = w.pos[S.R.shin];
    near = Math.min(near, length(sub(palmOf(w, 'R'), add(a, scale(sub(b, a), 0.82)))));
  } });
  return near;
}

test('motion: going down slowly into a squat, a hand goes to the thigh by the knee; going down quickly, it does not', () => {
  assert.ok(Motion.SQUAT_HAND_FROM >= 1.2 && Motion.SQUAT_HAND_FROM <= 2);
  // (the thigh's own radius and the hand's thickness are about 11 cm from the bone's axis there)
  const slow = nearKnee(2.1), quick = nearKnee(1.0);
  assert.ok(slow < 0.125, `going down in 2.1 s, the palm ${(slow * 100).toFixed(0)} cm from the thigh's axis by the knee`);
  assert.ok(quick > 0.14, `going down in 1.0 s, the palm ${(quick * 100).toFixed(0)} cm from it: a hand went to it`);
});

test('motion: getting up slowly from a squat, the weight goes forward over the feet before the hips rise, and a hand pushes on the thigh', () => {
  const dur = 2.1, acts = [
    { t0: 0, t1: 0.9, kind: 'crouch', target: { at: [0, 0], facing: [0, 1] } },
    { t0: 0.9, t1: 2.5, kind: 'wait', target: {} },
    { t0: 2.5, t1: 2.5 + dur, kind: 'stand', target: { from: 'crouch' } },
    { t0: 2.5 + dur, t1: 4 + dur, kind: 'wait', target: {} },
  ];
  const P = Motion.createPerformer(rig, { actions: acts, objects: {}, start: { pos: [0, 0], facing: [0, 1] }, seed: 6, capsules: bodyCapsules(rig) });
  let p0 = null, fwdAt = 0, riseAt = 0, near = Infinity;
  P.run({ t0: 0, t1: 4 + dur, fps: 30, onFrame: (t, pose, info) => {
    const u = (t - 2.5) / dur, pel = info.state.pelvis;
    if (u <= 0 && u > -0.05) p0 = pel.slice();
    // (a fifth of the way: the hips forward, not yet up)
    if (p0 && Math.abs(u - 0.18) < 0.02) { fwdAt = pel[2] - p0[2]; riseAt = pel[1] - p0[1]; }
    if (u > 0.2 && u < 0.6) { const w = info.world, a = w.pos[S.R.thigh], b = w.pos[S.R.shin]; near = Math.min(near, length(sub(palmOf(w, 'R'), add(a, scale(sub(b, a), 0.82))))); }
  } });
  assert.ok(fwdAt > 0.02, `the hips ${(fwdAt * 100).toFixed(1)} cm forward a fifth of the way up`);
  assert.ok(riseAt < fwdAt, `the hips already ${(riseAt * 100).toFixed(1)} cm up then`);
  assert.ok(near < 0.125, `getting up in 2.1 s, the palm ${(near * 100).toFixed(0)} cm from the thigh's axis by the knee`);
});
