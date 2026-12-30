// Characters (motion): kneeling to blow on a fire, the head (and a hat's brim) stays back from the point blown at, low
// and over to the side of the knee that is down, not over the fire; the mouth blows at the point.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRig, ROLES_MAKEHUMAN, humanoidSkeleton } from '../../src/character/rig.js';
import * as Motion from '../../src/character/motion.js';
import { bodyCapsules } from '../../src/character/collide.js';

const rig = createRig(humanoidSkeleton({ height: 1.75 }), { roles: ROLES_MAKEHUMAN });

test('motion: blowing on a fire, the head is kept back from it, low and to the side, not over it', () => {
  const { BLOW_DIST } = Motion, pt = [0, 0.02, 0.6];
  assert.ok(BLOW_DIST >= 0.3 && BLOW_DIST <= 0.5);
  const acts = [
    { t0: 0, t1: 0.9, kind: 'kneel', target: { at: [0, 0], facing: [0, 1], knee: 'R' } },
    { t0: 0.9, t1: 3.5, kind: 'blow', target: { point: pt } },
    { t0: 3.5, t1: 6.1, kind: 'blow', target: { point: pt } },
  ];
  const P = Motion.createPerformer(rig, { actions: acts, objects: {}, start: { pos: [0, -0.1], facing: [0, 1] }, seed: 4, capsules: bodyCapsules(rig) });
  let back = Infinity, up = 0, side = Infinity;
  P.run({ t0: 0, t1: 6.1, fps: 30, onFrame: (t, pose, info) => {
    if (t < 2.2 || t > 5) return;
    const hp = info.world.pos[rig.roles.head];
    back = Math.min(back, Math.hypot(hp[0] - pt[0], hp[2] - pt[2])); up = Math.max(up, hp[1] - pt[1]);
    // (the right knee down: its side is the figure's right, -x facing +z)
    side = Math.min(side, info.state.pelvis[0] - hp[0]);
  } });
  // (bowed straight over it, the head was 9 cm from the point across the ground: the hat's brim over the flames)
  assert.ok(back > BLOW_DIST - 0.05, `the head ${(back * 100).toFixed(0)} cm from the point across the ground`);
  assert.ok(up < 0.75, `the head ${(up * 100).toFixed(0)} cm over the point: upright, not bent to blow`);
  assert.ok(side > 0.08, `the head ${(side * 100).toFixed(0)} cm to the down knee's side`);
});
