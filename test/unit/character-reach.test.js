// Characters (motion): reaching low and setting a thing down exactly. Kneeling at a fire ring, sticks taken one by one
// from a bundle in the other hand and leaned into a small teepee 0.75 m ahead: the hand truly arrives (the body hinges
// at the hips to reach: the belly folding onto a thigh is not the hip bending), each stick is held so the arm can turn it
// as it must lie (taken end for end when that suits the arm better), and the last of the way in it pivots in the fingers
// about where they hold it, so it is let go exactly where it was to go: no slide afterwards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRig, ROLES_MAKEHUMAN, humanoidSkeleton } from '../../src/character/rig.js';
import { createPerformer } from '../../src/character/motion.js';
import { bodyCapsules } from '../../src/character/collide.js';
import { dist, pmul, qangle, qframe, normalize, sub, add, scale, length } from '../../src/character/math.js';

const rig = createRig(humanoidSkeleton({ height: 1.8 }), { roles: ROLES_MAKEHUMAN });
const S = rig.roles.sides;
const C = bodyCapsules(rig);

// a teepee round the origin: four sticks, their feet 0.1 m out on the ground, their tops leaning in to 0.24 m up
const teepee = [0, 1, 2, 3].map(k => {
  const a = (k / 4) * 2 * Math.PI + 0.4, foot = [Math.cos(a) * 0.1, 0.006, Math.sin(a) * 0.1], top = [Math.cos(a) * 0.015, 0.24, Math.sin(a) * 0.015];
  const ax = normalize(sub(top, foot)), L = 0.3;
  return { id: `t${k}`, L, pose: { pos: add(foot, scale(ax, L / 2)), quat: qframe(ax, [0, 1, 0]) } };
});
const objects = {};
teepee.forEach((s, k) => { objects[s.id] = { pose: { pos: [1.3 + 0.03 * k, 0.006, 0.1], quat: qframe([0, 0, 1], [0, 1, 0]) }, length: s.L, diameter: 0.012, type: 'kindling' }; });
const actions = [
  { t0: 0, t1: 0.9, kind: 'crouch', target: { at: [1.3, -0.35], facing: [0, 1] } },
  { t0: 0.9, t1: 3.8, kind: 'pick', target: { pieces: teepee.map(s => s.id), hand: 'L', hold: 'one-hand' } },
  { t0: 3.8, t1: 4.7, kind: 'stand', target: {} },
  { t0: 4.7, t1: 7.2, kind: 'walk', target: { path: [[1.3, -0.35], [0.8, -0.8], [0, -0.8]] } },
  { t0: 7.2, t1: 7.8, kind: 'turn', target: { facing: [0, 1] } },
  { t0: 7.8, t1: 9.0, kind: 'kneel', target: { at: [0, -0.8], facing: [0, 1], knee: 'R' } },
  ...teepee.map((s, k) => ({ t0: 9 + 1.9 * k, t1: 9 + 1.9 * (k + 1), kind: 'place', target: { piece: s.id, hand: 'R', pose: s.pose } })),
];
const tEnd = 9 + 1.9 * teepee.length;

test('motion: kneeling, sticks set into a teepee from a bundle arrive exactly where they go, by the hand, with nothing left to slide', () => {
  const P = createPerformer(rig, { actions, objects, start: { pos: [1.3, -0.6], facing: [0, 1] }, seed: 5, capsules: C });
  const worst = { hand: 0, piece: 0, turn: 0, pivot: 0, elbow: 0 }, held = new Map(), got = [];
  let last = null;
  P.run({ t0: 0, t1: tEnd, fps: 30, onFrame: (t, pose, info) => {
    const w = info.world, a = info.seg.a;
    // (the elbow's turn about the line from the shoulder to the hand (how far it travels round it), frame to frame, while
    // the hand's target holds nearly still: no flick)
    const sh = w.pos[S.R.upperarm], ax = normalize(sub(w.pos[S.R.hand], sh)), e = sub(w.pos[S.R.forearm], sh), pl = sub(e, scale(ax, e[0] * ax[0] + e[1] * ax[1] + e[2] * ax[2]));
    const now = { el: pl, tg: info.hands.R.target.pos.slice() };
    if (last && dist(now.tg, last.tg) < 0.01) { const r = Math.min(length(now.el), length(last.el)), c = (now.el[0] * last.el[0] + now.el[1] * last.el[1] + now.el[2] * last.el[2]) / (length(now.el) * length(last.el) || 1); worst.elbow = Math.max(worst.elbow, r * Math.acos(Math.max(-1, Math.min(1, c)))); }
    last = now;
    if (a.kind !== 'place') return;
    const hand = { pos: w.pos[S.R.hand], rot: w.rot[S.R.hand] }, hd = info.holds.find(h => h.item === a.target.piece && h.hand === 'R');
    if (hd) held.set(a.target.piece, { piece: pmul(hand, hd.offset), err: info.hands.R.error, offset: hd.offset });
    else if (held.has(a.target.piece) && !got.includes(a.target.piece)) {
      // (let go this frame: the stick as the hand last held it, against where it was to go)
      const last = held.get(a.target.piece), plan = a.target.pose; got.push(a.target.piece);
      worst.hand = Math.max(worst.hand, last.err); worst.piece = Math.max(worst.piece, dist(last.piece.pos, plan.pos)); worst.turn = Math.max(worst.turn, qangle(last.piece.rot, plan.quat));
    }
  } });
  assert.equal(got.length, teepee.length, `${got.length} of ${teepee.length} sticks let go`);
  assert.ok(worst.hand < 0.01, `the hand ${(worst.hand * 100).toFixed(1)} cm short of where it sets a stick`);
  assert.ok(worst.piece < 0.01, `a stick let go ${(worst.piece * 100).toFixed(1)} cm from its place`);
  assert.ok(worst.turn < 0.06, `a stick let go turned ${(worst.turn * 57.3).toFixed(1)} degrees from how it lies`);
  assert.ok(worst.elbow < 0.02, `the elbow jumped ${(worst.elbow * 100).toFixed(1)} cm in a frame with the hand still`);
});

test('motion: standing, an armful held while waiting does not bend the body over it (a carried thing is held where the body has it)', () => {
  const objects = {};
  for (let k = 0; k < 3; k++) objects[`w${k}`] = { pose: { pos: [0.05 * k - 0.05, 0.03, 0.42], quat: qframe([1, 0, 0], [0, 1, 0]) }, length: 0.5, diameter: 0.04, type: 'stick' };
  const acts = [
    { t0: 0, t1: 0.9, kind: 'crouch', target: { at: [0, 0], facing: [0, 1] } },
    { t0: 0.9, t1: 2.9, kind: 'pick', target: { pieces: ['w0', 'w1', 'w2'], hand: 'both', hold: 'armful' } },
    { t0: 2.9, t1: 3.8, kind: 'stand', target: {} },
    { t0: 3.8, t1: 12, kind: 'wait', target: {} },
  ];
  const P = createPerformer(rig, { actions: acts, objects, start: { pos: [0, -0.1], facing: [0, 1] }, seed: 3, capsules: C, idle: false });
  let low = Infinity, ref = null;
  P.run({ t0: 0, t1: 12, fps: 30, onFrame: (t, pose, info) => {
    const head = info.world.pos[rig.roles.head][1];
    if (t > 4.6 && ref == null) ref = head;
    if (t > 8) low = Math.min(low, head);
  } });
  // (standing upright with the armful in front: the head within a few centimetres of where it was once up)
  assert.ok(ref - low < 0.05, `the head sank ${((ref - low) * 100).toFixed(1)} cm while just holding the armful`);
});

test('motion: standing back from a fire, a stick is lobbed from a standing reach, let go exactly where the toss was planned', () => {
  // (a fire at the origin: 4 kW/m^2 at a metre, falling off as 1/d^2)
  const heat = p => 4 / Math.max(0.01, p[0] * p[0] + (p[1] - 0.15) ** 2 + p[2] * p[2]);
  const ax = normalize([0.6, 0.5, 0.1]), place = { pos: [0.12, 0.13, 0.02], quat: qframe(ax, [0, 1, 0]) };
  const objects = { s: { pose: { pos: [1.35, 0.03, -0.45], quat: qframe([0, 0, 1], [0, 1, 0]) }, length: 0.5, diameter: 0.04, type: 'stick' } };
  const acts = [
    { t0: 0, t1: 0.9, kind: 'crouch', target: { at: [1.35, -0.85], facing: [0, 1] } },
    { t0: 0.9, t1: 2.2, kind: 'pick', target: { pieces: ['s'], hand: 'R', hold: 'one-hand' } },
    { t0: 2.2, t1: 3.1, kind: 'stand', target: {} },
    { t0: 3.1, t1: 4.0, kind: 'turn', target: { facing: [-1, 0.6] } },
    { t0: 4.0, t1: 6.0, kind: 'place', target: { piece: 's', hand: 'R', pose: place } },
  ];
  const P = createPerformer(rig, { actions: acts, objects, start: { pos: [1.35, -1.0], facing: [0, 1] }, seed: 9, capsules: C,
    hazard: { at: heat, hot: 3, limit: 5, rest: 3, centre: [0, 0, 0], reach: 0.5, mode: () => 'toss' } });
  let last = null, rel = null, miss = null;
  P.run({ t0: 0, t1: 6, fps: 30, onFrame: (t, pose, info) => {
    const hd = info.holds.find(h => h.item === 's');
    if (info.seg.a.kind !== 'place') return;
    if (hd) { last = pmul({ pos: info.world.pos[S.R.hand], rot: info.world.rot[S.R.hand] }, hd.offset); rel = info.seg.rel; }
    else if (last && miss == null) miss = dist(last.pos, rel.pose.pos);
  } });
  assert.ok(rel?.pose, 'a toss was planned');
  assert.ok(miss != null && miss < 0.02, `let go ${miss == null ? 'never' : (miss * 100).toFixed(1) + ' cm'} from where the toss was planned`);
});

test('motion: kneeling with a bundle of sticks in one hand, it is held lying forward, its loose ends out in front for the other hand', () => {
  // (the sticks lying across the way the gatherer faces: taken into the bundle across the hand)
  const across = Object.fromEntries(Object.entries(objects).map(([k, o]) => [k, { ...o, pose: { pos: o.pose.pos, quat: qframe([1, 0, 0.1], [0, 1, 0]) } }]));
  const P = createPerformer(rig, { actions: actions.slice(0, 6).concat([{ t0: 9, t1: 11, kind: 'wait', target: {} }]), objects: across, start: { pos: [1.3, -0.6], facing: [0, 1] }, seed: 5, capsules: C, idle: false });
  let worst = 1;
  P.run({ t0: 0, t1: 11, fps: 30, onFrame: (t, pose, info) => {
    if (t < 9.5) return;
    const yaw = info.state.yaw, fwd = [Math.sin(yaw), 0, Math.cos(yaw)], hand = { pos: info.world.pos[S.L.hand], rot: info.world.rot[S.L.hand] };
    for (const h of info.holds.filter(x => x.hand === 'L')) {
      const ax = normalize(sub(pmul(hand, h.offset).pos, pmul(hand, { pos: [h.offset.pos[0], h.offset.pos[1], h.offset.pos[2]], rot: h.offset.rot }).pos));
      const p = pmul(hand, h.offset), tip = pmul(p, { pos: [0, 0.1, 0], rot: [0, 0, 0, 1] }).pos, d = normalize(sub(tip, p.pos));
      worst = Math.min(worst, Math.abs(d[0] * fwd[0] + d[2] * fwd[2]));
      void ax;
    }
  } });
  assert.ok(worst > 0.75, `a stick in the bundle lay ${(Math.acos(Math.min(1, worst)) * 57.3).toFixed(0)} degrees off the forward line`);
});

test('motion: a stick tossed into a fire is let go clear of the pieces already there (hazard.clear)', () => {
  const heat = p => 4 / Math.max(0.01, p[0] * p[0] + (p[1] - 0.15) ** 2 + p[2] * p[2]);
  const ax = normalize([0.6, 0.5, 0.1]), place = { pos: [0.12, 0.13, 0.02], quat: qframe(ax, [0, 1, 0]) };
  const objects2 = { s: { pose: { pos: [1.35, 0.03, -0.45], quat: qframe([0, 0, 1], [0, 1, 0]) }, length: 0.5, diameter: 0.04, type: 'stick' } };
  // (here, whatever is there leaves room only for a stick held nearly level)
  const clear = (id, pose) => Math.abs(qrot2(pose.quat, 1)[1]) < 0.2;
  const qrot2 = (q, h) => { const [x, y, z, w] = q, v = [0, h, 0], ix = w * v[0] + y * v[2] - z * v[1], iy = w * v[1] + z * v[0] - x * v[2], iz = w * v[2] + x * v[1] - y * v[0], iw = -x * v[0] - y * v[1] - z * v[2]; return [ix * w + iw * -x + iy * -z - iz * -y, iy * w + iw * -y + iz * -x - ix * -z, iz * w + iw * -z + ix * -y - iy * -x]; };
  const acts = [
    { t0: 0, t1: 0.9, kind: 'crouch', target: { at: [1.35, -0.85], facing: [0, 1] } },
    { t0: 0.9, t1: 2.2, kind: 'pick', target: { pieces: ['s'], hand: 'R', hold: 'one-hand' } },
    { t0: 2.2, t1: 3.1, kind: 'stand', target: {} },
    { t0: 3.1, t1: 4.0, kind: 'turn', target: { facing: [-1, 0.6] } },
    { t0: 4.0, t1: 6.0, kind: 'place', target: { piece: 's', hand: 'R', pose: place } },
  ];
  let rel = null;
  const P = createPerformer(rig, { actions: acts, objects: objects2, start: { pos: [1.35, -1.0], facing: [0, 1] }, seed: 9, capsules: C,
    hazard: { at: heat, hot: 3, limit: 5, rest: 3, centre: [0, 0, 0], reach: 0.5, mode: () => 'toss', clear } });
  P.run({ t0: 0, t1: 6, fps: 30, onFrame: (t, pose, info) => { if (info.seg.rel) rel = info.seg.rel; } });
  assert.ok(rel?.pose && clear('s', rel.pose), 'let go where the stick would be in what is there');
});

test('motion: kneeling on one knee to blow on a fire, both hands braced on the ground, no arm along the raised thigh', async () => {
  const { penetrations } = await import('../../src/character/collide.js');
  const P = createPerformer(rig, { actions: [
    { t0: 0, t1: 1.2, kind: 'kneel', target: { at: [0, -0.8], facing: [0, 1], knee: 'R' } },
    { t0: 1.2, t1: 3.8, kind: 'blow', target: { point: [0, 0.02, 0] } },
    { t0: 3.8, t1: 6.4, kind: 'blow', target: { point: [0, 0.02, 0] } },
  ], objects: {}, start: { pos: [0, -0.8], facing: [0, 1] }, seed: 2, capsules: C });
  const limbs = new Set(['upperarmL', 'forearmL', 'upperarmR', 'forearmR']), legs = new Set(['thighL', 'thighR', 'shinL', 'shinR']);
  let worst = 0;
  P.run({ t0: 0, t1: 6.4, fps: 30, onFrame: (t, pose, info) => {
    if (t < 2) return;
    for (const p of penetrations(C, info.world)) if ((limbs.has(p.a) && legs.has(p.b)) || (limbs.has(p.b) && legs.has(p.a))) worst = Math.max(worst, p.depth);
  } });
  assert.ok(worst < 0.005, `an arm ${(worst * 100).toFixed(1)} cm into a leg while blowing`);
});

test('motion: sticks taken in one grab are drawn together in the hand, none left hanging where it lay', () => {
  const objs = {
    a: { pose: { pos: [0.02, 0.006, 0.42], quat: qframe([1, 0, 0], [0, 1, 0]) }, length: 0.3, diameter: 0.01, type: 'kindling' },
    b: { pose: { pos: [0.0, 0.006, 0.44], quat: qframe([1, 0, 0], [0, 1, 0]) }, length: 0.3, diameter: 0.01, type: 'kindling' },
    c: { pose: { pos: [0.24, 0.006, 0.36], quat: qframe([1, 0, 0.2], [0, 1, 0]) }, length: 0.3, diameter: 0.01, type: 'kindling' },
  };
  const P = createPerformer(rig, { actions: [
    { t0: 0, t1: 0.9, kind: 'crouch', target: { at: [0, 0], facing: [0, 1] } },
    { t0: 0.9, t1: 3.35, kind: 'pick', target: { pieces: ['a', 'b', 'c'], hand: 'L', hold: 'one-hand' } },
    { t0: 3.35, t1: 5, kind: 'wait', target: {} },
  ], objects: objs, start: { pos: [0, -0.1], facing: [0, 1] }, seed: 4, capsules: C, idle: false });
  let far = 0;
  P.run({ t0: 0, t1: 5, fps: 30, onFrame: (t, pose, info) => {
    if (t < 3.6) return;
    // (how far each stick's middle lies off the line of the one the hand took by the middle: a bundle, not a scatter)
    const W2 = h => pmul({ pos: info.world.pos[S[h.hand].hand], rot: info.world.rot[S[h.hand].hand] }, h.offset);
    const m = info.holds.find(h => h.item === 'b'); if (!m) return;
    const M = W2(m), a = pmul(M, { pos: [0, -0.15, 0], rot: [0, 0, 0, 1] }).pos, ab = sub(pmul(M, { pos: [0, 0.15, 0], rot: [0, 0, 0, 1] }).pos, a);
    for (const h of info.holds) {
      const q = W2(h).pos, u = ((q[0] - a[0]) * ab[0] + (q[1] - a[1]) * ab[1] + (q[2] - a[2]) * ab[2]) / (ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2);
      far = Math.max(far, dist(q, add(a, scale(ab, u))));
    }
  } });
  assert.ok(far < 0.05, `a stick ${(far * 100).toFixed(0)} cm off the bundle's line`);
});
