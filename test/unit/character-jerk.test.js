// Characters (motion, ik): no jerks. A pop a viewer sees is a sudden change of velocity, not a speed: on a plain
// humanoid at 30 fps, a forearm asked round past its twist's limit never rolls over to the other side in a frame; a fork
// held out is turned about its shaft so the forearm need not be; hands warming at a fire never turn over; and getting
// up out of a chair the hands turn onto the armrests from as they were.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRig, ROLES_MAKEHUMAN, humanoidSkeleton, jointAngles } from '../../src/character/rig.js';
import * as Motion from '../../src/character/motion.js';
import { qangle } from '../../src/character/math.js';

const { createPerformer, measure } = Motion;
const rig = createRig(humanoidSkeleton({ height: 1.75 }), { roles: ROLES_MAKEHUMAN });
const S = rig.roles.sides, hd = rig.roles.head;
test('motion: a forearm asked round past its twist\'s limit stays on its side, then goes over smoothly, never in a frame', () => {
  const { twistOnSide, TWIST_SIDE } = Motion;
  assert.equal(typeof twistOnSide, 'function');
  // (the asked twist going on round a little a frame, as a solve from rest reports it: within half a turn of none)
  const mem = {}, out = [], lim = 85 * Math.PI / 180;
  for (let k = 0; k <= 90; k++) { const u = k * 0.08, asked = Math.atan2(Math.sin(u), Math.cos(u)); out.push({ u, tw: twistOnSide(mem, asked, k / 30, TWIST_SIDE).twist }); }
  let step = 0, dstep = 0;
  for (let k = 1; k < out.length; k++) { step = Math.max(step, Math.abs(out[k].tw - out[k - 1].tw)); if (k > 1) dstep = Math.max(dstep, Math.abs(out[k].tw - 2 * out[k - 1].tw + out[k - 2].tw)); }
  // (held at the limit past half a turn, not wrapped round to the other side at it)
  for (const o of out) if (o.u > lim && o.u <= Math.PI + TWIST_SIDE.hold - 1e-6) assert.ok(Math.abs(o.tw - lim) < 1e-9, `at ${o.u.toFixed(2)} the twist was ${o.tw.toFixed(2)}`);
  // (and over on the other side in the end, as asked)
  const last = out[out.length - 1];
  assert.ok(Math.abs(last.tw - Math.max(-lim, Math.min(lim, last.u - 2 * Math.PI))) < 1e-6, `ended at ${last.tw}`);
  // (going over: some 3 radians in no fewer than T s, its speed rising and falling; turned over in a step, 3 radians)
  assert.ok(step < 0.75, `the twist jumped ${step.toFixed(2)} rad in a frame`);
  assert.ok(dstep < 0.3, `the twist's turning changed by ${dstep.toFixed(2)} rad a frame in a frame`);
});

test('motion: getting up out of a chair straight after a stretch, the hands turn onto the armrests, never over in a frame', () => {
  const at = [0, 0.44, 0], armrest = { out: 0.3, up: 0.2, fwd: 0.08 }, tS = 5.5;
  const P = createPerformer(rig, { seed: 4, start: { pos: [0, 0.42], facing: [0, -1] }, actions: [
    { t0: 0, t1: 0.6, kind: 'turn', target: { facing: [0, 1] } },
    { t0: 0.6, t1: 2.1, kind: 'sit', target: { at, facing: [0, 1], seat: 'c', armrest } },
    { t0: 2.1, t1: tS, kind: 'stretch', target: { seated: true } },
    { t0: tS, t1: tS + 1.6, kind: 'stand', target: { from: 'sit' } },
  ] });
  const last = {}; let m = 0;
  P.run({ t0: 0, t1: tS + 1.6, fps: 30, onFrame: (t, pose, info) => { for (const h of ['L', 'R']) { const r = info.world.rot[S[h].hand]; if (last[h] && t > tS - 0.05 && t < tS + 0.45) m = Math.max(m, qangle(last[h], r)); last[h] = r; } } });
  // (taken onto the armrests' turn at once, a hand still up from the stretch turned over, some 170 degrees in a frame)
  assert.ok(m < 40 * Math.PI / 180, `a hand turned ${(m * 180 / Math.PI).toFixed(0)} degrees in a frame`);
});

test('motion: a thing held out is turned about its own axis by the least that keeps the forearm\'s twist within the limit', () => {
  const { rollWithin } = Motion;
  assert.equal(typeof rollWithin, 'function');
  const D = Math.PI / 180;
  // (a forearm asked 100 degrees as it is held, a degree less for each degree it is turned: the least turn that asks no
  // more than 60 is 45 degrees, in 15 degree steps)
  assert.ok(Math.abs(rollWithin(phi => 100 * D - phi, 60 * D) - 45 * D) < 1e-9);
  // (already within: not turned)
  assert.equal(rollWithin(phi => 30 * D + phi, 60 * D), 0);
  // (the other way round: turned the other way)
  assert.ok(Math.abs(rollWithin(phi => -100 * D - phi, 60 * D) + 45 * D) < 1e-9);
});

test('motion: seated, hands held to a fire to warm never turn over in a frame', async () => {
  const { bodyCapsules } = await import('../../src/character/collide.js');
  const P = createPerformer(rig, { seed: 11, capsules: bodyCapsules(rig), objects: {}, actions: [
    { t0: 0, t1: 1.5, kind: 'sit', target: { at: [0, 0.45, 0], facing: [0, 1] } },
    { t0: 1.5, t1: 40, kind: 'sit', target: { idle: true } },
  ], idle: { kinds: { sit: ['warm'] }, fire: [0, 0.25, 1.4], warmthAt: () => 1 } });
  const last = {}; let m = 0, n = 0;
  P.run({ t0: 0, t1: 40, fps: 30, onFrame: (t, pose, info) => {
    for (const h of ['L', 'R']) { const tw = jointAngles(rig, S[h].forearmTwist, pose.d[S[h].forearmTwist]).twist; if (last[h] != null && info.hands[h]?.target?.idle === 'warm') { n++; m = Math.max(m, Math.abs(tw - last[h])); } last[h] = tw; }
  } });
  assert.ok(n > 30, 'no warming happened');
  // (palms square to the fire asked the forearm for half a turn: as the hands turned now and then, they rolled over and
  // back, 170 degrees in a frame)
  assert.ok(m < 40 * Math.PI / 180, `a forearm turned ${(m * 180 / Math.PI).toFixed(0)} degrees in a frame`);
});
