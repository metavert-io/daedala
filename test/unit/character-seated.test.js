// Characters (motion): seated fidgets keep the arms out of the legs. Leaning in with the elbows on the thighs, the hands
// are held high enough over the knees that the upper arms come down onto the thighs, not into them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRig, ROLES_MAKEHUMAN, humanoidSkeleton } from '../../src/character/rig.js';
import { createPerformer } from '../../src/character/motion.js';
import { bodyCapsules } from '../../src/character/collide.js';

const rig = createRig(humanoidSkeleton({ height: 1.8 }), { roles: ROLES_MAKEHUMAN });
const S = rig.roles.sides, C = bodyCapsules(rig);

// (each frame of the fidget `kind`, seated: `at(world, hand, its target)`, m, where it gives one)
function over(kind, at) {
  const ys = [];
  for (const seed of [3, 7, 11]) {
    const acts = [{ t0: 0, t1: 1.5, kind: 'sit', target: { at: [0, 0.45, 0], facing: [0, 1] } }, { t0: 1.5, t1: 60, kind: 'sit', target: { idle: true } }];
    const P = createPerformer(rig, { actions: acts, objects: {}, start: { pos: [0, -0.2], facing: [0, 1] }, seed, capsules: C, idle: { kinds: { sit: [kind] }, fire: [0, 0.25, 1.4], warmthAt: () => 0.3 } });
    P.run({ t0: 0, t1: 60, fps: 30, onFrame: (t, pose, info) => {
      for (const h of ['L', 'R']) { const T = info.hands[h]?.target; if (T?.idle === kind && (T.w ?? 1) >= 1) { const y = at(info.world, h, T.pos); if (y != null) ys.push(y); } }
    } });
  }
  return ys;
}

test('motion: seated, leaning in, the hands are held high enough over the knees for the upper arms to rest on the thighs', () => {
  const ys = over('lean', (w, h, p) => p[1] - (w.pos[S.L.shin][1] + w.pos[S.R.shin][1]) / 2);
  assert.ok(ys.length > 30, 'no lean happened');
  // (at 0.18 m the upper arm came down into the thigh as the lean began)
  const lo = Math.min(...ys); assert.ok(lo > 0.19, `the hands ${(lo * 100).toFixed(1)} cm over the knees`);
});
