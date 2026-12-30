// Characters (gait, motion): no single-frame jumps. On a plain humanoid at 30 fps: a walk's hips come down into each
// landing rather than dropping as the landing foot takes the weight; and a roasting fork being loaded is swung out
// turning about the hand that holds it, the hand going the short way there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRig, ROLES_MAKEHUMAN, humanoidSkeleton } from '../../src/character/rig.js';
import { createPerformer } from '../../src/character/motion.js';
import { dist, add, lerp, qrot, qframe } from '../../src/character/math.js';

const rig = createRig(humanoidSkeleton({ height: 1.75 }), { roles: ROLES_MAKEHUMAN });
const S = rig.roles.sides, hd = rig.roles.head;
// each part's largest step in a frame (cm) between `from` and `to`, and the pelvis's largest vertical step
function steps(opts, t1, from, to) {
  const P = createPerformer(rig, { seed: 2, ...opts });
  const parts = w => ({ pelvis: w.pos[0], head: add(w.pos[hd], qrot(w.rot[hd], [0, rig.bones[hd].length / 2, 0])), handL: lerp(w.pos[S.L.hand], w.pos[S.L.fingers.middle[0]], 0.5), handR: lerp(w.pos[S.R.hand], w.pos[S.R.fingers.middle[0]], 0.5) });
  let prev = null; const max = {}; let pelvisY = 0;
  P.run({ t0: 0, t1, fps: 30, onFrame: (t, pose, info) => {
    const p = parts(info.world);
    if (prev && t > from && t <= to) { for (const k in p) max[k] = Math.max(max[k] ?? 0, dist(p[k], prev[k]) * 100); pelvisY = Math.max(pelvisY, Math.abs(p.pelvis[1] - prev.pelvis[1]) * 100); }
    prev = p;
  } });
  return { ...max, pelvisY };
}

test('motion: walking, the hips come down into each landing rather than dropping as the foot lands', () => {
  const r = steps({ actions: [{ t0: 0, t1: 4, kind: 'walk', target: { path: [[0, 0], [0, 4]], speed: 1.2 } }], start: { pos: [0, 0], facing: [0, 1] } }, 4, 0.8, 3.2);
  assert.ok(r.pelvisY < 1.7, `the hips dropped ${r.pelvisY.toFixed(2)} cm in a frame`);
});

test('motion: loading a roasting fork, it swings out about the hand that holds it, the hand going the short way', () => {
  const fork = { pose: { pos: [0.35, 0.02, 0.45], quat: qframe([1, 0, 0], [0, 1, 0]) }, length: 0.95, diameter: 0.0094, type: 'prop' };
  const food = { pose: { pos: [-0.3, 0.05, 0.5], quat: qframe([1, 0, 0], [0, 1, 0]) }, length: 0.14, diameter: 0.023, type: 'food' };
  const acts = [{ t0: 0, t1: 0.9, kind: 'crouch', target: { at: [0, 0], facing: [0, 1] } }, { t0: 0.9, t1: 2.3, kind: 'pick', target: { prop: 'fork', hand: 'R', hold: 'stick' } }, { t0: 2.3, t1: 6.8, kind: 'skewer', target: { prop: 'fork', food: 'hotdog', from: 'pack', hand: 'L' } }, { t0: 6.8, t1: 7.7, kind: 'stand', target: {} }];
  const P = createPerformer(rig, { seed: 2, actions: acts, objects: { fork, hotdog: food }, start: { pos: [0, 0], facing: [0, 1] } });
  // (the fork's hand on its way out, while the fork is swung from where it was taken to where it is held out)
  let prev = null, step = 0, path = 0, a = null, b = null;
  P.run({ t0: 0, t1: 7.7, fps: 30, onFrame: (t, pose, info) => {
    const T = info.hands.R.target.pos.slice();
    if (prev && t > 2.35 && t < 3.15) { step = Math.max(step, dist(T, prev)); path += dist(T, prev); a ??= prev; b = T; }
    prev = T;
  } });
  assert.ok(step < 0.029, `the hand stepped ${(step * 100).toFixed(1)} cm in a frame`);
  assert.ok(path < 1.25 * dist(a, b), `the hand went ${(path * 100).toFixed(1)} cm for ${(dist(a, b) * 100).toFixed(1)} cm`);
});
