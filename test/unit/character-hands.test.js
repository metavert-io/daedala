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
import { dist, sub, add, dot, scale, normalize, qrot, qframe, qconj, lerp } from '../../src/character/math.js';
import { fk, restPose } from '../../src/character/rig.js';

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
  // (10 cm out at the middle of its way: at 6 cm a hand still passed through the side of the thigh rising under it)
  assert.ok(out > 0.08, `the hand only ${(out * 100).toFixed(1)} cm out from the straight way to the armrest`);
});

// ---- the hands' pace, their rests, their way into a pocket, a split held low, tosses from a kneel, gathering squatting
const speedOf = (a, b, dt) => dist(a, b) / dt;

test('motion: kneeling, sticks set in one by one from a bundle: the setting hand never flicks (no faster than a quick reach) and goes back to rest over a while', () => {
  const P = bundleScene();
  let fastest = 0, at = 0, last = null;
  P.run({
    t0: 0, t1: 3.35 + 1.9 * 4, fps: 30,
    onFrame: (t, pose, info) => {
      const hp = info.world.pos[S.R.hand], pel = info.world.pos[rig.roles.pelvis];
      // (in the body's own frame: from the pelvis)
      const rel = sub(hp, pel);
      if (last && info.seg.a.kind === 'place') { const v = speedOf(rel, last, 1 / 30); if (v > fastest) { fastest = v; at = t; } }
      last = rel;
    },
  });
  assert.ok(fastest < 3.5, `the setting hand moved ${fastest.toFixed(1)} m/s at ${at.toFixed(2)} s`);
});

test('motion: after the last blow on a fire, the braced hands come up off the ground at a person\'s pace', () => {
  const acts = [
    { t0: 0, t1: 0.9, kind: 'kneel', target: { at: [0, 0], facing: [0, 1], knee: 'R' } },
    { t0: 0.9, t1: 3.5, kind: 'blow', target: { point: [0, 0.02, 0.6] } },
    { t0: 3.5, t1: 6.1, kind: 'blow', target: { point: [0, 0.02, 0.6] } },
    { t0: 6.1, t1: 7.5, kind: 'look-at', target: { at: [0, 0.2, 0.8] } },
  ];
  const P = createPerformer(rig, { actions: acts, objects: {}, start: { pos: [0, -0.1], facing: [0, 1] }, seed: 4, capsules: C });
  let fastest = 0, at = 0, last = null;
  P.run({ t0: 0, t1: 7.5, fps: 30, onFrame: (t, pose, info) => {
    const hs = ['L', 'R'].map(h => info.world.pos[S[h].hand]);
    if (last && t > 5.2) for (let k = 0; k < 2; k++) { const v = speedOf(hs[k], last[k], 1 / 30); if (v > fastest) { fastest = v; at = t; } }
    last = hs;
  } });
  assert.ok(fastest < 2, `a hand left the ground at ${fastest.toFixed(1)} m/s (${at.toFixed(2)} s)`);
});

test('motion: a matchbox put away goes into the front pocket\'s mouth below the hip\'s crease, on the thigh\'s front, the fingers pointing down the thigh and into it', () => {
  const box = { pose: { pos: [0.25, 0.01, 0.45], quat: [0, 0, 0, 1] }, length: 0.055, diameter: 0.028, type: 'prop' };
  // (kneeling on either knee: the pocket on the thigh that is down, and on the one raised, its front facing up)
  for (const knee of ['R', 'L']) {
    const acts = [
      { t0: 0, t1: 0.9, kind: 'kneel', target: { at: [0, 0], facing: [0, 1], knee } },
      { t0: 0.9, t1: 2.2, kind: 'pick', target: { prop: 'box', hand: 'R', hold: 'one-hand' } },
      { t0: 2.2, t1: 4.0, kind: 'wait', target: {} },
    ];
    const P = createPerformer(rig, { actions: acts, objects: { box }, start: { pos: [0, -0.1], facing: [0, 1] }, seed: 3, capsules: C, stow: [{ item: 'box', t: 3.2 }] });
    const mid = S.R.fingers.middle[0], W0 = fk(rig, restPose(rig)), restT = W0.rot[S.R.thigh];
    let knuckles = Infinity, along = -Infinity, into = -Infinity, front = -Infinity, side = Infinity;
    P.run({ t0: 0, t1: 4.0, fps: 30, onFrame: (t, pose, info) => {
      if (Math.abs(t - 3.2) > 0.02) return;
      const w = info.world, hip = w.pos[S.R.thigh], knee_ = w.pos[S.R.shin], down = normalize(sub(knee_, hip));
      knuckles = dist(w.pos[mid], hip);
      // (on the thigh's front, not its side: the knuckles out from the thigh's line toward the thigh's own front (as it
      // stands at rest, turned with it) further than toward its outside (the side of the hip, under a jacket's hem,
      // read as a hand at the hip, not into a pocket))
      const toT = v => qrot(w.rot[S.R.thigh], qrot(qconj(restT), v)), kd = sub(w.pos[mid], hip), perp = sub(kd, scale(down, dot(kd, down)));
      front = dot(perp, toT([0, 0, 1])); side = Math.abs(dot(perp, toT([-1, 0, 0])));
      // (the fingers: from the hand's root to its knuckles, pointing down along the thigh, and tipped into it: the
      // knuckles nearer the thigh's line than the wrist)
      const fing = normalize(sub(w.pos[mid], w.pos[S.R.hand]));
      along = dot(fing, down);
      const off = p => { const d = sub(p, hip); return dist(d, scale(down, dot(d, down))); };
      into = off(w.pos[S.R.hand]) - off(w.pos[mid]);
    } });
    assert.ok(knuckles < 0.22, `${knee} knee down: the knuckles ${(knuckles * 100).toFixed(0)} cm from the hip joint: not at the pocket's mouth`);
    assert.ok(front > 0.05 && front > side, `${knee} knee down: the knuckles ${(front * 100).toFixed(0)} cm toward the thigh's front and ${(side * 100).toFixed(0)} cm toward its side: not on its front`);
    assert.ok(along > 0.5, `${knee} knee down: the fingers point only ${along.toFixed(2)} down the thigh`);
    assert.ok(into > 0.005, `${knee} knee down: the fingers tipped ${(into * 100).toFixed(1)} cm into the thigh: lying on top of it`);
  }
});

test('motion: kneeling, a hand resting by the thigh that is down is where it rests: no arm held straight and short of a rest out of its reach', () => {
  const acts = [
    { t0: 0, t1: 0.9, kind: 'kneel', target: { at: [0, 0], facing: [0, 1], knee: 'R' } },
    { t0: 0.9, t1: 3.0, kind: 'wait', target: {} },
  ];
  const P = createPerformer(rig, { actions: acts, objects: {}, start: { pos: [0, -0.1], facing: [0, 1] }, seed: 2, capsules: C });
  let worst = 0;
  P.run({ t0: 0, t1: 3.0, fps: 30, onFrame: (t, pose, info) => { if (t > 1.5) for (const h of ['L', 'R']) if (info.hands[h]?.target?.w >= 1) worst = Math.max(worst, info.hands[h].error); } });
  assert.ok(worst < 0.03, `a resting hand ${(worst * 100).toFixed(0)} cm from where it rests`);
});

test('motion: seated, hands clasped in the lap and held to the fire are where they are meant to be', () => {
  for (const kind of ['clasp', 'warm']) {
    let worst = 0, n = 0;
    const P = createPerformer(rig, { actions: [
      { t0: 0, t1: 1.5, kind: 'sit', target: { at: [0, 0.45, 0], facing: [0, 1] } },
      { t0: 1.5, t1: 40, kind: 'sit', target: { idle: true } },
    ], objects: {}, seed: 11, capsules: C, idle: { kinds: { sit: [kind] }, fire: [0, 0.25, 1.4], warmthAt: () => 1 } });
    P.run({ t0: 0, t1: 40, fps: 30, onFrame: (t, pose, info) => {
      for (const h of ['L', 'R']) { const T = info.hands[h]?.target; if (T?.idle === kind && T.w >= 1) { n++; worst = Math.max(worst, info.hands[h].error); } }
    } });
    assert.ok(n > 30, `no ${kind} happened`);
    assert.ok(worst < 0.04, `${kind}: a hand ${(worst * 100).toFixed(0)} cm from where it was meant to be`);
  }
});

test('motion: a lying tinder bundle is drawn into the palm as the hand closes on it, however near the reach came', () => {
  // (a little further out than the squat reaches comfortably: the hand comes 2 to 3 cm short of it)
  const thing = { pose: { pos: [0.25, 0.03, 0.5], quat: qframe([1, 0, 0], [0, 1, 0]) }, length: 0.16, diameter: 0.1, type: 'tinder' };
  const acts = [
    { t0: 0, t1: 0.9, kind: 'crouch', target: { at: [0, 0], facing: [0, 1] } },
    { t0: 0.9, t1: 2.0, kind: 'pick', target: { pieces: ['tinder'], hand: 'R', hold: 'one-hand' } },
    { t0: 2.0, t1: 2.9, kind: 'stand', target: {} },
  ];
  const P = createPerformer(rig, { actions: acts, objects: { tinder: thing }, start: { pos: [0, -0.1], facing: [0, 1] }, seed: 6, capsules: C });
  const Fr = handFrame(rig, 'R');
  let off = null;
  P.run({ t0: 0, t1: 2.9, fps: 30, onFrame: (t, pose, info) => { const hd = info.holds.find(x => x.item === 'tinder'); if (hd) off = hd.offset; } });
  assert.ok(off, 'the bundle was never taken');
  // (its middle off the palm's centre on the palm's side by about the bundle's own radius, not beside or behind the hand)
  const d = sub(off.pos, Fr.centre), onPalm = dot(d, Fr.palm), aside = length3(sub(d, scale(Fr.palm, onPalm)));
  // (the grip's: the palm's thickness and the bundle's radius out from the palm's centre)
  assert.ok(Math.abs(onPalm - 0.066) < 0.01, `the bundle's middle ${(onPalm * 100).toFixed(1)} cm out from the palm`);
  assert.ok(aside < 0.01, `the bundle's middle ${(aside * 100).toFixed(1)} cm aside from the palm's centre`);
});

test('motion: squatting, a hand reaching down in front of its own foot opens that knee further out than a reach between the knees does', () => {
  // (how much further out from the pelvis's middle the right knee is than the left, picking a stick up in front of the right
  // foot and one between the feet)
  const wider = x => {
    const stick = { pose: { pos: [x, 0.03, 0.28], quat: qframe([0, 0, 1], [0, 1, 0]) }, length: 0.4, diameter: 0.025, type: 'stick' };
    const P = createPerformer(rig, { actions: [
      { t0: 0, t1: 0.9, kind: 'crouch', target: { at: [0, 0], facing: [0, 1] } },
      { t0: 0.9, t1: 2.6, kind: 'pick', target: { pieces: ['stick'], hand: 'R', hold: 'one-hand' } },
    ], objects: { stick }, start: { pos: [0, -0.1], facing: [0, 1] }, seed: 12, capsules: C });
    let most = -Infinity;
    P.run({ t0: 0, t1: 2.6, fps: 30, onFrame: (t, pose, info) => {
      const a = info.seg.a, u = (t - a.t0) / (a.t1 - a.t0);
      if (a.kind !== 'pick' || u < 0.3 || u > 0.5) return;
      const w = info.world, r = rightOf(info.state.yaw), pel = w.pos[rig.roles.pelvis];
      most = Math.max(most, dot(sub(w.pos[S.R.shin], pel), r) - dot(sub(pel, w.pos[S.L.shin]), r));
    } });
    return most;
  };
  const own = wider(-0.16), between = wider(0);
  assert.ok(own - between > 0.006, `the right knee opened ${((own - between) * 100).toFixed(1)} cm more for the reach in front of its own foot`);
});
test('motion: kneeling, a toss over something tall in the way is let go from higher up on an easy lob, not flicked nearly straight up from the knee', () => {
  // (kneeling 0.85 m south of a fire too hot within 0.32 m; a post 0.5 m tall stands between the thrower and the place)
  const stickO = { pose: { pos: [0.3, 0.02, -0.55], quat: qframe([1, 0, 0], [0, 1, 0]) }, length: 0.4, diameter: 0.025, type: 'stick' };
  const place = { pos: [0, 0.16, 0.03], quat: qframe(normalize([0, 1, 0.35]), [1, 0, 0]) };
  const acts = [
    { t0: 0, t1: 0.9, kind: 'kneel', target: { at: [0, -0.85], facing: [0, 1], knee: 'R' } },
    { t0: 0.9, t1: 2.3, kind: 'pick', target: { pieces: ['stick'], hand: 'R', hold: 'one-hand' } },
    { t0: 2.3, t1: 4.2, kind: 'place', target: { piece: 'stick', hand: 'R', pose: place } },
  ];
  const clear = (id, pose) => { const ax = qrot(pose.quat, [0, 1, 0]); for (const k of [-1, -0.5, 0, 0.5, 1]) { const p = add(pose.pos, scale(ax, k * 0.2)); if (Math.hypot(p[0], p[2] + 0.12) < 0.06 && p[1] < 0.5) return false; } return true; };
  const hazard = { at: p => (Math.hypot(p[0], p[2]) < 0.32 ? 30 : 1), hot: 3, limit: 5, peak: 8, rest: 3, centre: [0, 0, 0], reach: 0.5, mode: () => 'toss', clear };
  const P = createPerformer(rig, { actions: acts, objects: { stick: stickO }, start: { pos: [0, -0.95], facing: [0, 1] }, seed: 8, capsules: C, hazard });
  let rel = null;
  P.run({ t0: 0, t1: 4.2, fps: 30, onFrame: (t, pose, info) => { if (info.seg.a.kind === 'place' && info.seg.rel?.arc) rel = info.seg.rel; } });
  assert.ok(rel?.clear, 'no clear flight was found');
  const launch = rel.arc.launch * 180 / Math.PI;
  assert.ok(launch <= 45, `launched at ${launch.toFixed(0)} degrees from ${(rel.pose.pos[1] * 100).toFixed(0)} cm up`);
});
test('motion: seated, a figure with hair hanging down its back scratches the side of its head, not the nape through its hair', () => {
  const rig2 = createRig(humanoidSkeleton({ height: 1.7 }), { roles: ROLES_MAKEHUMAN });
  const head = rig2.roles.head, back = rig2.roles.spine[rig2.roles.spine.length - 1], S2 = rig2.roles.sides;
  const C2 = bodyCapsules(rig2, { extra: [{ name: 'ponytail', bone: head, a: [0, 0.1, -0.09], b: { bone: rig2.bones[back].name, at: [0, 0.02, -0.06] }, r: 0.03, group: 'hair' }] });
  let behind = -Infinity, n = 0;
  for (const seed of [23, 31, 43]) {
    const P = createPerformer(rig2, { actions: [
      { t0: 0, t1: 1.5, kind: 'sit', target: { at: [0, 0.45, 0], facing: [0, 1] } },
      { t0: 1.5, t1: 60, kind: 'sit', target: { idle: true } },
    ], objects: {}, seed, capsules: C2, idle: { kinds: { sit: ['scratch'] } } });
    P.run({ t0: 0, t1: 60, fps: 30, onFrame: (t, pose, info) => {
      for (const h of ['L', 'R']) {
        const T = info.hands[h]?.target; if (T?.idle !== 'scratch' || T.w < 0.95) continue;
        // (how far behind the head's middle the hand is, along the way the body faces)
        const f = [Math.sin(info.state.yaw), 0, Math.cos(info.state.yaw)], d = sub(info.world.pos[S2[h].hand], info.world.pos[head]);
        if (d[1] > -0.15) { n++; behind = Math.max(behind, -dot(d, f)); }
      }
    } });
  }
  assert.ok(n > 30, 'no scratch at the head happened');
  assert.ok(behind < 0.04, `a hand ${(behind * 100).toFixed(0)} cm behind the head's middle: at the nape, through the hair`);
});
test('motion: kneeling, sticks taken and set from a bundle: halfway between frames, as playback blends them, no limb is further into the body than at either frame', async () => {
  const { localQuats } = await import('../../src/character/rig.js');
  const { worldFromLocal } = await import('../../src/character/collide.js');
  const P = bundleScene();
  let prev = null, worst = 0, at = '';
  const depths = w => { const o = new Map(); for (const p of penetrations(C, w, { limit: -1 })) o.set(p.a + '|' + p.b, p.depth); return o; };
  P.run({ t0: 0, t1: 3.35 + 1.9 * 4, fps: 30, onFrame: (t, pose) => {
    const q = new Float32Array(rig.count * 4); localQuats(rig, pose).forEach((v, i) => q.set(v, i * 4)); const root = pose.root.pos.slice();
    if (prev) {
      const m = new Float32Array(q.length);
      for (let i = 0; i < rig.count; i++) { const a = prev.q.subarray(i * 4, i * 4 + 4), b = q.subarray(i * 4, i * 4 + 4), sg = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0 ? -1 : 1; const x = a[0] + sg * b[0], y = a[1] + sg * b[1], z = a[2] + sg * b[2], w = a[3] + sg * b[3], L = Math.hypot(x, y, z, w); m.set([x / L, y / L, z / L, w / L], i * 4); }
      const A = depths(worldFromLocal(rig, prev.q, prev.root)), B = depths(worldFromLocal(rig, q, root));
      for (const p of penetrations(C, worldFromLocal(rig, m, lerp(prev.root, root, 0.5)), { limit: 0.005 })) {
        const k = p.a + '|' + p.b, ex = p.depth - Math.max(A.get(k) ?? -1, B.get(k) ?? -1);
        if (ex > worst) { worst = ex; at = `${k} ${(t - 1 / 60).toFixed(2)} s`; }
      }
    }
    prev = { q, root };
  } });
  assert.ok(worst < 0.004, `halfway ${(worst * 100).toFixed(1)} cm further in than at either frame (${at})`);
});

test('motion: a hand going out to a hand-over rises over its way, not straight through the thigh it rested on', () => {
  const P = createPerformer(rig, { actions: [
    { t0: 0, t1: 0.9, kind: 'kneel', target: { at: [0, 0], facing: [0, 1], knee: 'R' } },
    { t0: 0.9, t1: 2.5, kind: 'wait', target: {} },
    { t0: 2.5, t1: 3.9, kind: 'take', target: { item: 'box', hand: 'L' } },
  ], objects: {}, start: { pos: [0, -0.1], facing: [0, 1] }, seed: 3, capsules: C });
  const meet = [0.3, 0.62, 0.5];
  let from = null, mid = null;
  P.run({ t0: 0, t1: 3.9, fps: 30, extraAt: () => ({ meet }), onFrame: (t, pose, info) => {
    if (Math.abs(t - 2.5) < 0.017) from = info.world.pos[S.L.hand].slice();
    // (at a quarter of the hand-over, half way out to the meeting point)
    if (Math.abs(t - (2.5 + 0.25 * 1.4)) < 0.017) mid = info.hands.L.target.pos.slice();
  } });
  const straight = lerp(from, [meet[0], meet[1], meet[2]], 0.5);
  assert.ok(mid[1] - straight[1] > 0.04, `the hand only ${((mid[1] - straight[1]) * 100).toFixed(0)} cm over the straight way out`);
});

test('motion: squatting, sticks gathered into a hand that already holds some are brought to it where it rests; it does not reach out under the chest for them', () => {
  const objects = {};
  for (let k = 0; k < 4; k++) objects[`g${k}`] = { pose: { pos: [-0.1 + 0.06 * k, 0.008, 0.42], quat: qframe([1, 0, 0.15 * (k % 2 ? 1 : -1)], [0, 1, 0]) }, length: 0.4, diameter: 0.02, type: 'stick' };
  const P = createPerformer(rig, { actions: [
    { t0: 0, t1: 0.9, kind: 'crouch', target: { at: [0, 0], facing: [0, 1] } },
    { t0: 0.9, t1: 3.35, kind: 'pick', target: { pieces: ['g0', 'g1'], hand: 'L', hold: 'one-hand' } },
    { t0: 3.35, t1: 5.8, kind: 'pick', target: { pieces: ['g2', 'g3'], hand: 'L', hold: 'one-hand' } },
  ], objects, start: { pos: [0, -0.1], facing: [0, 1] }, seed: 7, capsules: C });
  let lo = null, travel = 0;
  P.run({ t0: 0, t1: 5.8, fps: 30, onFrame: (t, pose, info) => {
    if (t < 3.35) return;
    const pel = info.world.pos[rig.roles.pelvis], hp = sub(info.world.pos[S.L.hand], pel);
    if (!lo) lo = hp; travel = Math.max(travel, dist(hp, lo));
  } });
  assert.ok(travel < 0.14, `the holding hand went ${(travel * 100).toFixed(0)} cm out to meet the other`);
});

test('motion: squatting, a split in both hands is held out past the knees and an armful further out, not down between the thighs', () => {
  for (const [hold, past] of [['two-hands', 0.2], ['armful', 0.2]]) {
    const split = { pose: { pos: [0, 0.05, 0.45], quat: qframe([1, 0, 0], [0, 1, 0]) }, length: 0.45, diameter: 0.14, type: 'split' };
    const P = createPerformer(rig, { actions: [
      { t0: 0, t1: 0.9, kind: 'crouch', target: { at: [0, 0], facing: [0, 1] } },
      { t0: 0.9, t1: 2.4, kind: 'pick', target: { pieces: ['split'], hand: 'both', hold } },
      { t0: 2.4, t1: 3.4, kind: 'wait', target: {} },
    ], objects: { split }, start: { pos: [0, -0.1], facing: [0, 1] }, seed: 9, capsules: C });
    let least = Infinity;
    P.run({ t0: 0, t1: 3.4, fps: 30, onFrame: (t, pose, info) => {
      if (t < 2.5) return;
      const w = info.world, f = [Math.sin(info.state.yaw), 0, Math.cos(info.state.yaw)], knees = scale(add(w.pos[S.L.shin], w.pos[S.R.shin]), 0.5);
      for (const x of info.holds) if (x.item === 'split') least = Math.min(least, dot(sub(info.hands[x.hand].target.pos, knees), f));
    } });
    assert.ok(least > past, `${hold}: held only ${(least * 100).toFixed(0)} cm past the knees`);
  }
});
test('seat: sitting down into a chair with arms, the hands stay on the armrests to the end; without arms they come off the thighs', () => {
  const frame = { state: { yaw: 0 }, restHand: { L: { pos: [0.22, 0.8, 0.02], rot: [0, 0, 0, 1] }, R: { pos: [-0.22, 0.8, 0.02], rot: [0, 0, 0, 1] } },
    roles: rig.roles, world: { pos: Array.from({ length: rig.count }, () => [0, 0.5, 0.2]) } };
  const withArms = Seat.chairOf({ at: [0, 0.45, 0], facing: [0, 1], armrest: { out: 0.3, up: 0.2, fwd: 0.08 }, yaw: 0 });
  const bare = Seat.chairOf({ at: [0, 0.45, 0], facing: [0, 1], yaw: 0 });
  // (going back to rest over the settling, a hand passed over the thigh rising under it as the body sat back)
  assert.ok(Seat.hands(withArms, 'sit', 0.93, 'L', frame).w > 0.99, 'the hand left the armrest as the body settled back');
  const H = Seat.hands(bare, 'sit', 0.97, 'L', frame, { useArms: false });
  assert.ok(!H || H.w < 0.1, 'without armrests the hand stayed on the thigh');
});
test('seat: sitting down, a hand rests a little over an armrest\'s strap and a little over a thigh, and comes off the thigh up over it', () => {
  const frame = { state: { yaw: 0 }, restHand: { L: { pos: [0.3, 0.62, 0.05], rot: [0, 0, 0, 1] }, R: { pos: [-0.3, 0.62, 0.05], rot: [0, 0, 0, 1] } },
    roles: rig.roles, world: { pos: Array.from({ length: rig.count }, () => [0, 0.5, 0.2]) } };
  const withArms = Seat.chairOf({ at: [0, 0.45, 0], facing: [0, 1], armrest: { out: 0.3, up: 0.2, fwd: 0.08 }, yaw: 0 });
  const bare = Seat.chairOf({ at: [0, 0.45, 0], facing: [0, 1], yaw: 0 });
  // (on the strap: its root this much over it)
  const G = Seat.hands(withArms, 'sit', 0.6, 'L', frame);
  assert.ok(Math.abs(G.pos[1] - withArms.grips.L[1] - 0.015) < 1e-6, `the hand ${((G.pos[1] - withArms.grips.L[1]) * 100).toFixed(1)} cm over the strap`);
  // (on a thigh: `above` and 2 cm more over its line, sitting down)
  const T = Seat.hands(bare, 'sit', 0.6, 'L', frame, { useArms: false, above: 0.07 });
  assert.ok(Math.abs(T.pos[1] - (0.5 + 0.07 + 0.02)) < 1e-6, `the hand ${(T.pos[1] - 0.5).toFixed(3)} m over the thigh's line`);
  // (coming off the thigh toward where it rests after, up over the straight way)
  const u = 0.875, H = Seat.hands(bare, 'sit', u, 'L', frame, { useArms: false, above: 0.07 }), straight = lerp(frame.restHand.L.pos, [0, 0.59, 0], H.w);
  assert.ok(H.pos[1] - straight[1] > 0.04, `coming off the thigh only ${((H.pos[1] - straight[1]) * 100).toFixed(1)} cm over the straight way`);
});

test('seat: sitting down slowly, the hands reach the armrests as the hips go down, not before; off a thigh a hand lifts first, then goes over', () => {
  const frame = { state: { yaw: 0 }, restHand: { L: { pos: [0.3, 0.66, 0.05], rot: [0, 0, 0, 1] }, R: { pos: [-0.3, 0.66, 0.05], rot: [0, 0, 0, 1] } },
    roles: rig.roles, world: { pos: Array.from({ length: rig.count }, () => [0, 0.5, 0.2]) } };
  const withArms = Seat.chairOf({ at: [0, 0.45, 0], facing: [0, 1], armrest: { out: 0.3, up: 0.2, fwd: 0.08 }, yaw: 0 });
  const bare = Seat.chairOf({ at: [0, 0.45, 0], facing: [0, 1], yaw: 0 });
  // (a sit-down of 1.5 s with a second seated after it: the seat taken at the window's end, the settling after it)
  const T = Seat.sitTiming(1.5, 2);
  assert.ok(T.late && T.on > 0.9 && T.end > 1.5, JSON.stringify(T));
  // (the reach to the armrests: not there yet when the steps back end, there by the time the hips are half way down)
  const hy = u => (u - T.hips0) / (T.on - T.hips0);
  assert.ok((Seat.hands(withArms, 'sit', T.stepR[1], 'L', frame, { timing: T })?.w ?? 0) < 0.2, 'the hand on its way to the armrest before the feet have stepped back');
  const uOn = T.reach[0] + T.reach[1];
  assert.ok(Seat.hands(withArms, 'sit', uOn, 'L', frame, { timing: T }).w > 0.95 && hy(uOn) > 0.4 && hy(uOn) < 0.7, `on the armrest at u ${uOn}, the hips ${(hy(uOn) * 100).toFixed(0)}% of the way down`);
  // (off the thigh after the seat is taken: the first part of the way straight up off it, then over to where it rests)
  const p0 = Seat.hands(bare, 'sit', T.thighsOff[0] - 1e-6, 'L', frame, { useArms: false, above: 0.07, timing: T }).pos;
  const uEarly = T.thighsOff[0] + 0.25 * T.thighsOff[1], H = Seat.hands(bare, 'sit', uEarly, 'L', frame, { useArms: false, above: 0.07, timing: T });
  const across = Math.hypot(H.pos[0] - p0[0], H.pos[2] - p0[2]), up = H.pos[1] - p0[1];
  assert.ok(across < 0.005 && up > 0.02, `coming off the thigh ${(across * 100).toFixed(1)} cm across it and ${(up * 100).toFixed(1)} cm up`);
  // (and it ends where it rests)
  const last = Seat.hands(bare, 'sit', T.thighsOff[0] + T.thighsOff[1] - 1e-4, 'L', frame, { useArms: false, above: 0.07, timing: T });
  assert.ok(!last || dist(last.pos, frame.restHand.L.pos) < 0.005, 'not at its rest by the end of its way');
});

test('motion: a toss thrown with one hand swings back out to that hand\'s side, clear of the waist, and through the release on the throw\'s line', () => {
  const stickO = { pose: { pos: [0.35, 0.02, -0.92], quat: qframe([1, 0, 0], [0, 1, 0]) }, length: 0.45, diameter: 0.04, type: 'stick' };
  const place = { pos: [0, 0.1, 0], quat: qframe(normalize([0.25, 0.35, -1]), [0, 1, 0]) };
  const acts = [
    { t0: 0, t1: 0.9, kind: 'crouch', target: { at: [0.3, -1.25], facing: [-0.23, 1] } },
    { t0: 0.9, t1: 2.3, kind: 'pick', target: { pieces: ['stick'], hand: 'R', hold: 'one-hand' } },
    { t0: 2.3, t1: 3.2, kind: 'stand', target: {} },
    { t0: 3.2, t1: 5.8, kind: 'place', target: { piece: 'stick', hand: 'R', pose: place } },
  ];
  const hazard = { at: p => (Math.hypot(p[0], p[2]) < 0.55 ? 30 : 1), hot: 3, limit: 5, peak: 8, rest: 3, centre: [0, 0, 0], reach: 0.5, mode: () => 'toss', clear: () => true };
  const P = createPerformer(rig, { actions: acts, objects: { stick: stickO }, start: { pos: [0.3, -1.25], facing: [0, 1] }, seed: 8, capsules: C, hazard });
  let rel = null, wide = 0;
  P.run({ t0: 0, t1: 5.8, fps: 30, onFrame: (t, pose, info) => {
    if (info.seg.a.kind !== 'place' || !info.seg.rel?.arc) return;
    rel = info.seg.rel;
    // (the hand's target off the throw's line, to the right, while it swings)
    const T = info.hands.R.target; if (!T.swing) return;
    const v = normalize([rel.v0[0], 0, rel.v0[2]]), d = sub(T.pos, rel.pose.pos), side = [v[2], 0, -v[0]];
    wide = Math.max(wide, Math.abs(dot(d, side)));
  } });
  assert.ok(rel, 'no toss was planned');
  assert.ok(wide > 0.03, `the swing only ${(wide * 100).toFixed(1)} cm off the throw's line`);
});
const length3 = v => Math.hypot(v[0], v[1], v[2]);

test('motion: food eaten is gone from the hand once the meal is finished, not carried for the rest of the evening', () => {
  const frank = { pose: { pos: [0.25, 0.45, 0.45], quat: [0, 0, 0, 1] }, length: 0.14, diameter: 0.023, type: 'food' };
  const P = createPerformer(rig, { actions: [
    { t0: 0, t1: 1.6, kind: 'pick', target: { prop: 'frank', hand: 'R', hold: 'one-hand' } },
    { t0: 1.6, t1: 9.6, kind: 'eat', target: { food: 'frank', bites: 4 } },
    { t0: 9.6, t1: 11, kind: 'wait', target: {} },
  ], objects: { frank }, start: { pos: [0, 0], facing: [0, 1] }, seed: 5 });
  let heldWhileEating = false, heldAfter = false;
  P.run({ t0: 0, t1: 11, fps: 30, onFrame: (t, pose, info) => {
    const held = info.holds.some(x => x.item === 'frank');
    if (t > 2 && t < 7) heldWhileEating ||= held;
    if (t > 9.6 - 1.5 + 0.02) heldAfter ||= held;
  } });
  assert.ok(heldWhileEating, 'the food was never in the hand while eating');
  assert.ok(!heldAfter, 'the food is still in the hand after the last bite');
});

test('motion: a split held in both hands moves at a heavier pace than a light thing: its hands no faster than WORK_SPEED_HEAVY about the body', () => {
  const split = { pose: { pos: [0.1, 0.05, 0.5], quat: qframe([1, 0, 0], [0, 1, 0]) }, length: 0.45, diameter: 0.14, type: 'split' };
  const place = { pos: [-0.9, 0.45, 0.7], quat: qframe([0, 0, 1], [0, 1, 0]) };
  const P = createPerformer(rig, { actions: [
    { t0: 0, t1: 0.9, kind: 'crouch', target: { at: [0, 0], facing: [0, 1] } },
    { t0: 0.9, t1: 2.4, kind: 'pick', target: { pieces: ['split'], hand: 'both', hold: 'two-hands' } },
    { t0: 2.4, t1: 3.3, kind: 'stand', target: {} },
    { t0: 3.3, t1: 4.0, kind: 'turn', target: { facing: [-1, 0.3] } },
    { t0: 4.0, t1: 6.0, kind: 'place', target: { piece: 'split', hand: 'both', pose: place } },
  ], objects: { split }, start: { pos: [0, -0.1], facing: [0, 1] }, seed: 9, capsules: C });
  let last = null, fastest = 0, at = 0;
  P.run({ t0: 0, t1: 6, fps: 30, onFrame: (t, pose, info) => {
    // (each hand from the pelvis, while the split is held and neither hand is setting it down)
    const pel = info.world.pos[rig.roles.pelvis], rel = ['L', 'R'].map(h => sub(info.world.pos[S[h].hand], pel));
    const held = info.holds.some(x => x.item === 'split'), settling = info.hands.L.target.settle || info.hands.R.target.settle;
    if (last && held && !settling && (info.seg.a.kind === 'place' || info.seg.a.kind === 'pick')) for (let k = 0; k < 2; k++) { const v = speedOf(rel[k], last[k], 1 / 30); if (v > fastest) { fastest = v; at = t; } }
    last = rel;
  } });
  // (1.5 m/s about the posture's own pelvis; measured about the pelvis bone, which the trunk's reach moves, a little more)
  assert.ok(fastest < 1.7, `a hand holding the split moved ${fastest.toFixed(2)} m/s at ${at.toFixed(2)} s`);
});

test('motion: seated, a hand setting a cap right comes up beside the head and takes the bill at its side, never before the eyes', () => {
  const rig2 = createRig(humanoidSkeleton({ height: 1.7 }), { roles: ROLES_MAKEHUMAN });
  const R2 = rig2.roles, head = R2.head, S2 = R2.sides;
  // (a cap: its crown over the head, its bill across the front of the forehead a little over the eyes)
  const C2 = bodyCapsules(rig2, { extra: [{ name: 'crown', bone: head, a: [0, 0.12, 0.01], b: [0, 0.13, 0.0], r: 0.08 }, { name: 'bill', bone: head, a: [-0.06, 0.1, 0.13], b: [0.06, 0.1, 0.13], r: 0.013 }] });
  const W0 = fk(rig2, restPose(rig2)), restQ = W0.rot[head];
  const tip = (w, i) => add(w.pos[i], qrot(w.rot[i], [0, Math.hypot(...sub(rig2.bones[i].tail, rig2.bones[i].head)), 0]));
  let before = 0, n = 0, nearest = Infinity, at = '';
  for (const seed of [23, 31, 43, 57]) {
    const P = createPerformer(rig2, { actions: [
      { t0: 0, t1: 1.5, kind: 'sit', target: { at: [0, 0.45, 0], facing: [0, 1] } },
      { t0: 1.5, t1: 60, kind: 'sit', target: { idle: true } },
    ], objects: {}, seed, capsules: C2, idle: { kinds: { sit: ['hat'] } } });
    // (looking now up at the sky, now at the fire ahead, now aside at someone)
    const lookAt = t => [[Math.sin(t * 0.1) * 3, 8, 6], [0, 0.25, 1.6], [1.6, 1.1, 0.9]][Math.floor(t / 7) % 3];
    P.run({ t0: 0, t1: 60, fps: 30, extraAt: t => ({ look: lookAt(t) }), onFrame: (t, pose, info) => {
      const w = info.world, eye = scale(add(w.pos[R2.eye.L], w.pos[R2.eye.R]), 0.5), q = [w.rot[head][0], w.rot[head][1], w.rot[head][2], w.rot[head][3]];
      // (the head's own axes: its rest frame turned as it is)
      const turn = v => qrot(q, qrot(qconj(restQ), v)), x = turn([1, 0, 0]), y = turn([0, 1, 0]), z = turn([0, 0, 1]);
      for (const h of ['L', 'R']) {
        const T = info.hands[h]?.target; if (T?.idle !== 'hat') continue;
        n++;
        const el = w.pos[S2[h].forearm], wr = w.pos[S2[h].hand], fi = tip(w, S2[h].fingers.index[2]), th = tip(w, S2[h].fingers.thumb[2]);
        for (let k = 0; k <= 8; k++) for (const p of [lerp(el, wr, k / 8), lerp(wr, fi, k / 8), lerp(wr, th, k / 8)]) {
          const d = sub(p, eye), lx = dot(d, x), ly = dot(d, y), lz = dot(d, z);
          // (in the line of sight: in front of the eyes, within 6 cm of their middle sideways and between 7 cm below and
          // 3 cm above them)
          if (lz > 0 && lz < 0.3 && Math.abs(lx) < 0.06 && ly > -0.07 && ly < 0.03) { before++; at = `seed ${seed}, ${t.toFixed(2)} s`; }
        }
        // (the pinch, between the thumb's and the finger's tips, against the bill's edge on that side)
        if (T.w > 0.95) { const bill = add(w.pos[head], turn([h === 'L' ? 0.073 : -0.073, 0.1, 0.13])); nearest = Math.min(nearest, dist(scale(add(fi, th), 0.5), bill)); }
      }
    } });
  }
  assert.ok(n > 100, 'no hand went to the cap');
  assert.ok(before === 0, `a hand or forearm before the eyes ${before} times (${at})`);
  assert.ok(nearest < 0.035, `the pinch came no nearer than ${(nearest * 100).toFixed(1)} cm to the bill's side`);
});

test('motion: a hand going up to set a cap right goes up beside the face at the brim, not over the head as a hand waves', () => {
  const rig2 = createRig(humanoidSkeleton({ height: 1.7 }), { roles: ROLES_MAKEHUMAN });
  const R2 = rig2.roles, head = R2.head, S2 = R2.sides;
  const C2 = bodyCapsules(rig2, { extra: [{ name: 'crown', bone: head, a: [0, 0.12, 0.01], b: [0, 0.13, 0.0], r: 0.08 }, { name: 'bill', bone: head, a: [-0.06, 0.1, 0.13], b: [0.06, 0.1, 0.13], r: 0.013 }] });
  const restQ = fk(rig2, restPose(rig2)).rot[head];
  const tip = (w, i) => add(w.pos[i], qrot(w.rot[i], [0, Math.hypot(...sub(rig2.bones[i].tail, rig2.bones[i].head)), 0]));
  let over = -1, at = '', n = 0;
  for (const seed of [23, 31, 43, 57]) {
    const P = createPerformer(rig2, { actions: [
      { t0: 0, t1: 1.5, kind: 'sit', target: { at: [0, 0.45, 0], facing: [0, 1] } },
      { t0: 1.5, t1: 60, kind: 'sit', target: { idle: true } },
    ], objects: {}, seed, capsules: C2, idle: { kinds: { sit: ['hat'] } } });
    // (looking now up at the sky, now at the fire ahead, now aside at someone)
    const lookAt = t => [[Math.sin(t * 0.1) * 3, 8, 6], [0, 0.25, 1.6], [1.6, 1.1, 0.9]][Math.floor(t / 7) % 3];
    P.run({ t0: 0, t1: 60, fps: 30, extraAt: t => ({ look: lookAt(t) }), onFrame: (t, pose, info) => {
      const w = info.world, q = w.rot[head], bill = add(w.pos[head], qrot(q, qrot(qconj(restQ), [0, 0.1, 0.13])));
      for (const h of ['L', 'R']) {
        const T = info.hands[h]?.target; if (T?.idle !== 'hat' || T.w <= 0.05 || T.w >= 0.99) continue;
        n++;
        // (the wrist and the finger tips, over the bill's height, on the way up)
        for (const p of [w.pos[S2[h].hand], tip(w, S2[h].fingers.index[2])]) if (p[1] - bill[1] > over) { over = p[1] - bill[1]; at = `seed ${seed}, ${t.toFixed(2)} s`; }
      }
    } });
  }
  assert.ok(n > 30, 'no hand went up to the cap');
  // (out to its side, up and back, and placed as if already palm down over the edge, it rose 22 cm over the bill, over a
  // face turned up to the sky)
  assert.ok(over < 0.16, `on its way up the hand rose ${(over * 100).toFixed(1)} cm over the bill (${at})`);
});

test('motion: a hand setting a cap right closes on the bill as it arrives, never hovering over it with the fingers shut', () => {
  const rig2 = createRig(humanoidSkeleton({ height: 1.7 }), { roles: ROLES_MAKEHUMAN });
  const R2 = rig2.roles, head = R2.head, S2 = R2.sides;
  const C2 = bodyCapsules(rig2, { extra: [{ name: 'crown', bone: head, a: [0, 0.12, 0.01], b: [0, 0.13, 0.0], r: 0.08 }, { name: 'bill', bone: head, a: [-0.06, 0.1, 0.13], b: [0.06, 0.1, 0.13], r: 0.013 }] });
  const restQ = fk(rig2, restPose(rig2)).rot[head];
  let worst = 0, at = '', n = 0;
  for (const seed of [23, 31, 43, 57]) {
    const P = createPerformer(rig2, { actions: [
      { t0: 0, t1: 1.5, kind: 'sit', target: { at: [0, 0.45, 0], facing: [0, 1] } },
      { t0: 1.5, t1: 60, kind: 'sit', target: { idle: true } },
    ], objects: {}, seed, capsules: C2, idle: { kinds: { sit: ['hat'] } } });
    const lookAt = t => [[Math.sin(t * 0.1) * 3, 8, 6], [0, 0.25, 1.6], [1.6, 1.1, 0.9]][Math.floor(t / 7) % 3];
    // (per fidget: the wrist's distances from the bill's side while the reach is full and the finger and thumb are shut)
    let shut = [];
    const done = () => { if (shut.length) { const near = Math.min(...shut.map(x => x.d)); for (const x of shut) if (x.d - near > worst) { worst = x.d - near; at = `seed ${seed}, ${x.t.toFixed(2)} s`; } } shut = []; };
    P.run({ t0: 0, t1: 60, fps: 30, extraAt: t => ({ look: lookAt(t) }), onFrame: (t, pose, info) => {
      const w = info.world, q = w.rot[head], turn = v => qrot(q, qrot(qconj(restQ), v));
      let on = false;
      for (const h of ['L', 'R']) {
        const T = info.hands[h]?.target; if (T?.idle !== 'hat') continue;
        on = true;
        // (shut: the pinch closed (the fingers otherwise loosely curled on the way))
        if (T.w < 0.99 || (T.pinch ?? T.gripW ?? 0) < 0.6) continue;
        n++;
        shut.push({ t, d: dist(w.pos[S2[h].hand], add(w.pos[head], turn([h === 'L' ? 0.073 : -0.073, 0.1, 0.13]))) });
      }
      if (!on) done();
    } });
    done();
  }
  assert.ok(n > 30, 'no hand closed on the cap');
  // (held out beside the brim with the finger and thumb already shut, the wrist was 10-17 cm further off than when it took
  // it; the head turning up or aside as it is held moves the bill several cm)
  assert.ok(worst < 0.08, `with the fingers shut the hand was ${(worst * 100).toFixed(1)} cm further off the bill than when it took it (${at})`);
});
