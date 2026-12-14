// The hands' work between actions: a thing put away into a pocket, sticks taken one by one from a bundle in the other
// hand (held out to it, the stick pushed out of the bundle, the reach going round in front of the body), a toss that
// starts from where the stick was taken, a lying bundle of tinder taken from above, a toss let go from beside the line to
// the thrower when that line is blocked, and the hands' way to a chair's armrests bowing round the thighs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRig, ROLES_MAKEHUMAN, humanoidSkeleton } from '../../src/character/rig.js';
import { createPerformer } from '../../src/character/motion.js';
import { bodyCapsules, penetrations } from '../../src/character/collide.js';
import { handFrame } from '../../src/character/hand.js';
import * as Seat from '../../src/character/seat.js';
import { dist, sub, add, dot, scale, normalize, qrot, qframe, lerp } from '../../src/character/math.js';

const rig = createRig(humanoidSkeleton({ height: 1.75 }), { roles: ROLES_MAKEHUMAN });
const S = rig.roles.sides;
const C = bodyCapsules(rig);
const trunk = new Set(C.caps.map((c, i) => (c.group === 'trunk' ? i : -1)).filter(i => i >= 0));
const armR = new Set(C.caps.map((c, i) => (c.group === 'arm' && /R$/.test(c.name) ? i : -1)).filter(i => i >= 0));
const rightOf = yaw => [-Math.cos(yaw), 0, Math.sin(yaw)];
const palmOf = (w, h) => add(w.pos[S[h].hand], qrot(w.rot[S[h].hand], [0, 0.06, 0]));

test('motion: a matchbox put away (stow): the hand takes it to the pocket at its hip, the hold ends there, and a hand braced on the ground meanwhile stays closed on it', () => {
  const box = { pose: { pos: [0.25, 0.01, 0.45], quat: [0, 0, 0, 1] }, length: 0.055, diameter: 0.028, type: 'prop' };
  const acts = [
    { t0: 0, t1: 0.9, kind: 'kneel', target: { at: [0, 0], facing: [0, 1], knee: 'R' } },
    { t0: 0.9, t1: 2.2, kind: 'pick', target: { prop: 'box', hand: 'R', hold: 'one-hand' } },
    { t0: 2.2, t1: 4.8, kind: 'blow', target: { point: [0, 0.02, 0.6] } },
    { t0: 4.8, t1: 6.5, kind: 'look-at', target: { at: [0, 0.2, 0.8] } },
  ];
  const P = createPerformer(rig, { actions: acts, objects: { box }, start: { pos: [0, -0.1], facing: [0, 1] }, seed: 3, capsules: C, stow: [{ item: 'box', t: 5.5 }] });
  let heldAfter = false, atPocket = Infinity, closedWhileBraced = true, hipSide = -Infinity;
  P.run({
    t0: 0, t1: 6.5, fps: 30,
    onFrame: (t, pose, info) => {
      const w = info.world, held = info.holds.some(x => x.item === 'box');
      if (t > 5.52) heldAfter ||= held;
      if (Math.abs(t - 5.5) < 0.02) {
        // (at the side of the right hip: out from the pelvis toward the right, near the top of the thigh)
        const hand = w.pos[S.R.hand], hip = w.pos[S.R.thigh], r = rightOf(info.state.yaw);
        atPocket = Math.min(atPocket, dist(hand, hip));
        hipSide = Math.max(hipSide, dot(sub(hand, w.pos[rig.roles.pelvis]), r));
      }
      // (bracing on the ground through the breaths with the box still in the hand: the fingers stay closed on it)
      const T = info.hands.R.target;
      if (info.seg.a.kind === 'blow' && T.braced && held && T.grip && info.holds.find(x => x.item === 'box')) closedWhileBraced &&= T.grip !== null && !T.relaxed && T.gripW === 1;
    },
  });
  assert.equal(heldAfter, false, 'the box is still in the hand after it was put away');
  assert.ok(atPocket < 0.3, `the hand ${(atPocket * 100).toFixed(0)} cm from the hip joint as it lets go`);
  assert.ok(hipSide > 0.08, `the hand only ${(hipSide * 100).toFixed(0)} cm to the side of the pelvis: not at the pocket`);
  assert.ok(closedWhileBraced, 'the braced hand opened while holding the box');
});

// sticks gathered into the left hand while kneeling, then taken one by one by the right and set in front
function bundleScene({ hot = false } = {}) {
  const objects = {};
  for (let k = 0; k < 4; k++) objects[`s${k}`] = { pose: { pos: [-0.1 + 0.06 * k, 0.008, 0.42], quat: qframe([1, 0, 0.15 * (k % 2 ? 1 : -1)], [0, 1, 0]) }, length: 0.4, diameter: 0.02, type: 'stick' };
  const place = k => ({ pos: [0.06 * (k - 1.5), 0.12, 0.95], quat: qframe(normalize([0.2 * (k - 1.5), 1, -0.4]), [1, 0, 0]) });
  const acts = [
    { t0: 0, t1: 0.9, kind: 'kneel', target: { at: [0, 0], facing: [0, 1], knee: 'R' } },
    { t0: 0.9, t1: 3.35, kind: 'pick', target: { pieces: ['s0', 's1', 's2', 's3'], hand: 'L', hold: 'one-hand' } },
    ...[0, 1, 2, 3].map(k => ({ t0: 3.35 + 1.9 * k, t1: 5.25 + 1.9 * k, kind: 'place', target: { piece: `s${k}`, hand: 'R', pose: place(k) } })),
  ];
  // (hot: a fire at the places' middle too hot for a hand within 0.45 m of it; nothing in it to clear)
  const centre = [0, 0.1, 0.95];
  const hazard = hot ? { at: p => (Math.hypot(p[0] - centre[0], p[2] - centre[2]) < 0.45 ? 30 : 1), hot: 3, limit: 5, peak: 8, rest: 3, centre, reach: 0.5, mode: () => 'toss', clear: () => true } : null;
  return createPerformer(rig, { actions: acts, objects, start: { pos: [0, -0.1], facing: [0, 1] }, seed: 5, capsules: C, hazard });
}

test('motion: kneeling, a stick taken from the bundle in the other hand: the bundle is held out to it, the two hands side by side on the stick, the reach going round in front of the body', () => {
  const P = bundleScene();
  let gapMin = Infinity, trunkArm = 0, presentedSide = -Infinity, prevHolds = new Map();
  P.run({
    t0: 0, t1: 3.35 + 1.9 * 4, fps: 30,
    onFrame: (t, pose, info) => {
      const w = info.world, a = info.seg.a;
      if (a.kind === 'place') {
        for (const p of penetrations(C, w, { only: armR })) if (trunk.has(p.i) || trunk.has(p.j)) trunkArm = Math.max(trunkArm, p.depth);
        // (the moment the stick changes hands: the two palms apart along it)
        const now = info.holds.find(x => x.item === a.target.piece);
        if (now?.hand === 'R' && prevHolds.get(a.target.piece) === 'L') gapMin = Math.min(gapMin, dist(palmOf(w, 'L'), palmOf(w, 'R')));
        // (while the right hand reaches for it, the left brings the bundle in toward the middle in front)
        const u = (t - a.t0) / (a.t1 - a.t0);
        if (u > 0.12 && u < 0.24) presentedSide = Math.max(presentedSide, dot(sub(w.pos[S.L.hand], w.pos[rig.roles.pelvis]), rightOf(info.state.yaw)));
      }
      prevHolds = new Map(info.holds.map(x => [x.item, x.hand]));
    },
  });
  assert.ok(gapMin > 0.08, `the palms ${(gapMin * 100).toFixed(1)} cm apart as the stick changed hands`);
  assert.ok(trunkArm < 0.01, `the right arm ${(trunkArm * 100).toFixed(1)} cm into the trunk taking a stick`);
  assert.ok(presentedSide > -0.2, `the bundle stayed ${(-presentedSide * 100).toFixed(0)} cm out on the left while the other hand took from it`);
});

test('motion: a stick taken from the bundle to be tossed: the swing starts from where it was taken, with no jump', () => {
  const P = bundleScene({ hot: true });
  let jump = 0, after = null;
  P.run({
    t0: 0, t1: 3.35 + 1.9 * 4, fps: 30,
    onFrame: (t, pose, info) => {
      const a = info.seg.a, hp = info.world.pos[S.R.hand];
      if (a.kind === 'place' && info.holds.find(x => x.item === a.target.piece)?.hand === 'R') {
        if (after && after.item === a.target.piece && t - after.t0 < 0.1) jump = Math.max(jump, dist(hp, after.last));
        if (!after || after.item !== a.target.piece) after = { item: a.target.piece, t0: t, last: hp };
        else after.last = hp;
      }
    },
  });
  assert.ok(jump < 0.08, `the right hand jumped ${(jump * 100).toFixed(1)} cm in a frame just after taking the stick`);
});

test('motion: kneeling on the right knee with a thing in the right hand: it rests in front on its own side, not across the middle', () => {
  const thing = { pose: { pos: [0.2, 0.03, 0.4], quat: qframe([1, 0, 0], [0, 1, 0]) }, length: 0.16, diameter: 0.1, type: 'tinder' };
  const acts = [
    { t0: 0, t1: 0.9, kind: 'crouch', target: { at: [0, 0], facing: [0, 1] } },
    { t0: 0.9, t1: 2.0, kind: 'pick', target: { pieces: ['tinder'], hand: 'R', hold: 'one-hand' } },
    { t0: 2.0, t1: 2.9, kind: 'stand', target: {} },
    { t0: 2.9, t1: 4.1, kind: 'kneel', target: { at: [0, 0], facing: [0, 1], knee: 'R' } },
    { t0: 4.1, t1: 5.0, kind: 'wait', target: {} },
  ];
  const P = createPerformer(rig, { actions: acts, objects: { tinder: thing }, start: { pos: [0, -0.1], facing: [0, 1] }, seed: 6, capsules: C });
  let side = Infinity, palmDown = Infinity;
  const Fr = handFrame(rig, 'R');
  P.run({
    t0: 0, t1: 5.0, fps: 30,
    onFrame: (t, pose, info) => {
      const w = info.world, a = info.seg.a, u = (t - a.t0) / (a.t1 - a.t0);
      // (a lying bundle is taken from above: the palm down onto it)
      if (a.kind === 'pick' && u > 0.48 && u < 0.52) palmDown = Math.min(palmDown, -qrot(w.rot[S.R.hand], Fr.palm)[1]);
      // (measured from the knees' middle, which the carry is placed from)
      if (a.kind === 'wait') side = Math.min(side, dot(sub(w.pos[S.R.hand], scale(add(w.pos[S.L.shin], w.pos[S.R.shin]), 0.5)), rightOf(info.state.yaw)));
    },
  });
  assert.ok(palmDown > 0.6, `the palm faced down by only ${palmDown.toFixed(2)} taking the bundle`);
  assert.ok(side > 0.04, `the right hand rests ${(side * 100).toFixed(0)} cm right of the knees' middle: across it`);
});

test('motion: a toss whose way in from the thrower is blocked is let go from beside that line, on a clear flight', () => {
  // (squatting 1.3 m south of a fire; a tall thin post stands between the thrower and the place: anything passing within
  // 6 cm of it, at any height a lob reaches, is not clear)
  const stickO = { pose: { pos: [0.35, 0.02, -0.92], quat: qframe([1, 0, 0], [0, 1, 0]) }, length: 0.45, diameter: 0.04, type: 'stick' };
  const place = { pos: [0, 0.1, 0], quat: qframe(normalize([0.25, 0.35, -1]), [0, 1, 0]) };
  const post = [0.117, 0, -0.486];
  const acts = [
    { t0: 0, t1: 0.9, kind: 'crouch', target: { at: [0.3, -1.25], facing: [-0.23, 1] } },
    { t0: 0.9, t1: 2.3, kind: 'pick', target: { pieces: ['stick'], hand: 'R', hold: 'one-hand' } },
    { t0: 2.3, t1: 4.9, kind: 'place', target: { piece: 'stick', hand: 'R', pose: place } },
  ];
  const clear = (id, pose) => { const ax = qrot(pose.quat, [0, 1, 0]); for (const k of [-1, -0.5, 0, 0.5, 1]) { const p = add(pose.pos, scale(ax, k * 0.225)); if (Math.hypot(p[0] - post[0], p[2] - post[2]) < 0.06 && p[1] < 2) return false; } return true; };
  const hazard = { at: p => (Math.hypot(p[0], p[2]) < 0.55 ? 30 : 1), hot: 3, limit: 5, peak: 8, rest: 3, centre: [0, 0, 0], reach: 0.5, mode: () => 'toss', clear };
  const P = createPerformer(rig, { actions: acts, objects: { stick: stickO }, start: { pos: [0.3, -1.25], facing: [0, 1] }, seed: 8, capsules: C, hazard });
  let rel = null;
  P.run({ t0: 0, t1: 4.9, fps: 30, onFrame: (t, pose, info) => { if (info.seg.a.kind === 'place' && info.seg.rel?.arc) rel = info.seg.rel; } });
  assert.ok(rel, 'no toss was planned');
  assert.ok(rel.clear, 'no clear flight was found');
  const fromLine = Math.abs(rel.pose.pos[0] - 0.3 * Math.hypot(rel.pose.pos[0], rel.pose.pos[2]) / 1.28);
  assert.ok(fromLine > 0.05, `let go only ${(fromLine * 100).toFixed(1)} cm off the line to the thrower, through the post`);
});

test('seat: a hand on its way to the armrest bows out round the thigh, not along it', () => {
  const chair = Seat.chairOf({ at: [0, 0.45, 0], facing: [0, 1], armrest: { out: 0.3, up: 0.2, fwd: 0.08 }, yaw: 0 });
  const frame = { state: { yaw: 0 }, restHand: { L: { pos: [0.22, 0.8, 0.02], rot: [0, 0, 0, 1] }, R: { pos: [-0.22, 0.8, 0.02], rot: [0, 0, 0, 1] } } };
  const H0 = Seat.hands(chair, 'sit', 0.3, 'L', frame), H1 = Seat.hands(chair, 'sit', 0.46, 'L', frame);
  // (half way: compare with the straight line from where it hangs to the grip)
  let u = 0.38, H = Seat.hands(chair, 'sit', u, 'L', frame);
  const grip = chair.grips.L, straight = lerp(frame.restHand.L.pos, grip, H.w);
  const out = dot(sub(H.pos, straight), [1, 0, 0]);
  assert.ok(H0 === null || H0.w < 0.05, 'already on the way at the start');
  assert.ok(H1.w > 0.95, 'not on the armrest by the end of the reach');
  assert.ok(out > 0.03, `the hand only ${(out * 100).toFixed(1)} cm out from the straight way to the armrest`);
});
