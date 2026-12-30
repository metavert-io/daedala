// Characters (motion, clip): a performer walks a plain humanoid round a corner, squats, picks a stick up, carries it,
// kneels and sets it down at an exact pose. Planted feet do not slide; the feet never cross and the knees never pass
// through each other while standing or walking; the hand is on the stick all the while it is carried; the stick ends
// where it was to go; no hand or forearm passes into the trunk. Baked as a clip, the playback stays within its
// tolerance of what was performed, and sampling any time out of order gives what sampling in order gave.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRig, ROLES_MAKEHUMAN, humanoidSkeleton, localQuats } from '../../src/character/rig.js';
import { createPerformer, swivelTurns, SWIVEL_LIMIT, SWIVEL_UNWIND } from '../../src/character/motion.js';
import { clipRecorder, packClip, unpackClip, createSampler } from '../../src/character/clip.js';
import { dist, sub, dot, normalize, pmul, qangle, qframe } from '../../src/character/math.js';

const rig = createRig(humanoidSkeleton({ height: 1.75 }), { roles: ROLES_MAKEHUMAN });
const S = rig.roles.sides;
const stick = { pose: { pos: [1.6, 0.015, 1.2], quat: qframe([1, 0, 0], [0, 1, 0]) }, length: 0.5, diameter: 0.025, type: 'stick' };
const placeAt = { pos: [0.4, 0.2, 2.3], quat: qframe(normalize([0.3, 1, 0.2]), [1, 0, 0]) };
const actions = [
  { t0: 0, t1: 3.2, kind: 'walk', target: { path: [[0, 0], [0.8, 0.6], [1.5, 0.75]] } },
  { t0: 3.2, t1: 4.2, kind: 'crouch', target: { at: [1.5, 0.75], facing: [0.2, 1] } },
  { t0: 4.2, t1: 5.6, kind: 'pick', target: { pieces: ['stick'], hand: 'R', hold: 'two-hands' } },
  { t0: 5.6, t1: 6.6, kind: 'stand', target: {} },
  { t0: 6.6, t1: 9.0, kind: 'walk', target: { path: [[1.5, 0.75], [1.0, 1.4], [0.55, 1.75]] } },
  { t0: 9.0, t1: 10.2, kind: 'kneel', target: { at: [0.55, 1.75], facing: [-0.2, 1], knee: 'R' } },
  { t0: 10.2, t1: 13.0, kind: 'place', target: { piece: 'stick', hand: 'R', pose: placeAt } },
  { t0: 13.0, t1: 14.3, kind: 'stand', target: {} },
];

let run = null;
function perform() {
  if (run) return run;
  const P = createPerformer(rig, { actions, objects: { stick }, start: { pos: [0, 0], facing: [1, 0.6] }, seed: 2 });
  const frames = [], rec = clipRecorder(rig.count, 30, 0);
  let slide = 0, crossed = 0, kneeMin = Infinity, trunkMin = Infinity, carryMax = 0, placed = null, prev = { L: null, R: null }, setRot = 0, setPos = 0;
  P.run({
    t0: 0, t1: 14.3, fps: 30,
    onFrame: (t, pose, info) => {
      const w = info.world, lq = localQuats(rig, pose), flat = new Float32Array(rig.count * 4);
      lq.forEach((q, i) => flat.set(q, i * 4)); rec.push(flat, pose.root.pos); frames.push({ t, flat: flat.slice(), root: pose.root.pos.slice() });
      for (const h of ['L', 'R']) {
        const F = info.feet[h], foot = w.pos[S[h].foot];
        if (F?.planted && prev[h] && dist(prev[h].target, F.ankle) < 1e-6) slide = Math.max(slide, dist(prev[h].pos, foot));
        prev[h] = F?.planted ? { target: F.ankle, pos: foot } : null;
      }
      if (info.state.kind === 'stand') {
        const yaw = info.state.yaw, right = [-Math.cos(yaw), 0, Math.sin(yaw)];
        const width = -dot(sub(w.pos[S.L.foot], w.pos[S.R.foot]), right);
        if (width < 0.06) crossed++;
        kneeMin = Math.min(kneeMin, dist(w.pos[S.L.shin], w.pos[S.R.shin]));
        // no hand or forearm in the trunk: their points stay outside a 0.1 m capsule from the pelvis to the chest
        const a = w.pos[rig.roles.pelvis], b = w.pos[rig.roles.spine[rig.roles.spine.length - 1]];
        for (const s of ['L', 'R']) for (const i of [S[s].hand, S[s].forearmTwist]) {
          const p = w.pos[i], ab = sub(b, a), u = Math.max(0, Math.min(1, dot(sub(p, a), ab) / dot(ab, ab)));
          trunkMin = Math.min(trunkMin, dist(p, [a[0] + ab[0] * u, a[1] + ab[1] * u, a[2] + ab[2] * u]));
        }
      }
      // carried: the hand that holds it is within a grip of the stick's axis
      for (const h of info.holds) {
        const hand = { pos: w.pos[S[h.hand].hand], rot: w.rot[S[h.hand].hand] }, sp = pmul(hand, h.offset);
        carryMax = Math.max(carryMax, dist(hand.pos, sp.pos));
        if (t > 12.0 && t < 12.03) placed = sp;
      }
      if (!info.holds.length && t > 12.2 && !placed) placed = P.objPose('stick');
      // setting it in (the last fifth of the way down to the release): the hand where and turned as the stick's place
      // needs (the elbow's swing chosen for it)
      if (t > 10.2 + 0.55 * 2.8 && t < 10.2 + 0.72 * 2.8) {
        const T = info.hands.R.target, hr = w.rot[S.R.hand];
        setRot = Math.max(setRot, qangle(hr, T.rot)); setPos = Math.max(setPos, dist(w.pos[S.R.hand], T.pos));
      }
    },
  });
  run = { frames, rec, slide, crossed, kneeMin, trunkMin, carryMax, placed: P.objPose('stick'), P, setRot, setPos };
  return run;
}

test('motion: planted feet stay put, the feet never cross, the knees never touch, the arms keep out of the trunk', () => {
  const r = perform();
  assert.ok(r.slide < 0.003, `a planted foot slid ${r.slide.toFixed(4)} m`);
  assert.equal(r.crossed, 0, `${r.crossed} frames with the feet crossed or closer than 6 cm`);
  assert.ok(r.kneeMin > 0.08, `knees ${r.kneeMin.toFixed(3)} m apart`);
  assert.ok(r.trunkMin > 0.1, `a hand or forearm came within ${r.trunkMin.toFixed(3)} m of the spine`);
});

test('motion: the hand stays on the stick while it is carried, and the stick ends at its pose', () => {
  const r = perform();
  // the hand bone's head is the wrist: a grip is about a hand's length (0.12 m) from it
  assert.ok(r.carryMax < 0.3, `the stick ${r.carryMax.toFixed(3)} m from the hand`);
  assert.ok(dist(r.placed.pos, placeAt.pos) < 1e-6 && qangle(r.placed.rot, placeAt.quat) < 1e-6, 'put down exactly where it was to go');
  assert.ok(r.setPos < 0.02 && r.setRot < 0.2, `setting it in, the hand ${(r.setPos * 1000).toFixed(0)} mm and ${(r.setRot * 57.3).toFixed(0)} degrees off its target`);
});

test('motion: a treat held out to a dog, sitting: the hand comes to where its muzzle will be, stays, and lets go', () => {
  const meet = [-0.12, 0.6, 0.5];
  const P = createPerformer(rig, { actions: [
    { t0: 0, t1: 1.5, kind: 'sit', target: { at: [0, 0, 0], facing: [0, 1] } },
    { t0: 1.5, t1: 7.5, kind: 'give', target: { item: 'treat', to: 'dog', hand: 'L' } },
  ], objects: {}, seed: 1 });
  let worst = 0, gripAtEnd = null;
  P.run({ t0: 0, t1: 7.5, fps: 30, extraAt: (t) => (t >= 1.5 ? { meet } : {}), onFrame: (t, pose, info) => {
    const u = (t - 1.5) / 6;
    if (u > 0.32 && u < 0.72) worst = Math.max(worst, dist(info.world.pos[S.L.hand], meet));
    if (u > 0.7 && u < 0.72) gripAtEnd = info.hands.L.target.gripW;
  } });
  assert.ok(worst < 0.03, `the hand ${(worst * 1000).toFixed(0)} mm from where the treat is taken`);
  assert.ok(gripAtEnd != null && gripAtEnd < 0.05, 'let go before the hand goes back');
});

test('clip: the baked keyframes play back within tolerance, in any order', () => {
  const r = perform();
  const clip = r.rec.finish({ tolerance: 0.004 });
  assert.ok(clip.error.max <= 0.0041, `played back ${clip.error.max} rad off`);
  const keys = clip.keys.reduce((s, k) => s + k.frames.length, 0);
  assert.ok(keys < r.frames.length * rig.count * 0.5, `${keys} keys for ${r.frames.length * rig.count} bone-frames`);
  const packed = packClip(clip), byName = Object.fromEntries(packed.arrays);
  const back = unpackClip(packed.header, n => byName[n]);
  const A = createSampler(back), B = createSampler(back), qa = new Float32Array(rig.count * 4), qb = new Float32Array(rig.count * 4), ra = new Float32Array(3), rb = new Float32Array(3);
  let worst = 0, at = null;
  for (let k = 0; k < r.frames.length; k++) {
    const f = r.frames[k]; A.sample(f.t, qa, ra);
    for (let b = 0; b < rig.count; b++) { const e = qangle([qa[b * 4], qa[b * 4 + 1], qa[b * 4 + 2], qa[b * 4 + 3]], [f.flat[b * 4], f.flat[b * 4 + 1], f.flat[b * 4 + 2], f.flat[b * 4 + 3]]); if (e > worst) { worst = e; at = [k, rig.bones[b].name, f.t]; } }
    assert.ok(dist(ra, f.root) < 0.0036, 'the root within its tolerance (2 mm an axis)');
  }
  assert.ok(worst < 0.0045, `sampled ${worst} rad off what was performed (${at})`);
  // out of order: jumping back and forth gives the same as in order
  for (const t of [13, 0.5, 7.7, 2, 14, 6.6, 0]) {
    A.sample(t, qa, ra); B.sample(t + 1e-9, qb, rb);
    for (let i = 0; i < qa.length; i++) assert.ok(Math.abs(qa[i] - qb[i]) < 1e-4);
  }
});

test('motion: a stretch, sitting: both hands come up over the head, and back down to rest', () => {
  const P = createPerformer(rig, { actions: [
    { t0: 0, t1: 1.5, kind: 'sit', target: { at: [0, 0, 0], facing: [0, 1] } },
    { t0: 1.5, t1: 7.5, kind: 'stretch', target: { seated: true } },
    { t0: 7.5, t1: 9, kind: 'sit', target: { idle: true } },
  ], objects: {}, seed: 1 });
  let over = Infinity, after = -Infinity;
  P.run({ t0: 0, t1: 9, fps: 30, onFrame: (t, pose, info) => {
    const w = info.world, head = w.pos[rig.roles.head][1];
    if (t > 1.5 + 6 * 0.4 && t < 1.5 + 6 * 0.6) over = Math.min(over, w.pos[S.L.hand][1] - head, w.pos[S.R.hand][1] - head);
    if (t > 8.5) after = Math.max(after, w.pos[S.L.hand][1] - head, w.pos[S.R.hand][1] - head);
  } });
  assert.ok(over > 0.1, `held up, the lower hand only ${(over * 100).toFixed(0)} cm over the head`);
  assert.ok(after < -0.25, 'back down at rest afterwards');
});

test('motion: squatting and gathering sticks into one hand under a wide brim: the head gives way, the elbows never pop, sticks taken from above', async () => {
  const { bodyCapsules, penetrations } = await import('../../src/character/collide.js');
  const { handFrame } = await import('../../src/character/hand.js');
  const { qrot } = await import('../../src/character/math.js');
  // (a wide brim as eight capsules round the head bone, 0.17 m out; the body's own default capsules)
  const head = rig.roles.head, ring = [];
  for (let k = 0; k < 8; k++) { const a = (k / 8) * 2 * Math.PI; ring.push([Math.sin(a) * 0.17, 0.09, Math.cos(a) * 0.17]); }
  const C = bodyCapsules(rig, { extra: ring.map((p, k) => ({ name: `brim${k}`, bone: head, a: p, b: ring[(k + 1) % 8], r: 0.012 })) });
  // (pencil sticks lying on the ground 0.35-0.45 m in front of the squat, along the facing)
  const objects = {};
  for (let k = 0; k < 6; k++) objects[`p${k}`] = { pose: { pos: [-0.12 + 0.05 * k, 0.006, 0.36 + 0.02 * (k % 3)], quat: qframe([1, 0, 0.2 * (k % 2 ? 1 : -1)], [0, 1, 0]) }, length: 0.3, diameter: 0.01, type: 'kindling' };
  const acts = [
    { t0: 0, t1: 0.9, kind: 'crouch', target: { at: [0, 0], facing: [0, 1] } },
    { t0: 0.9, t1: 3.35, kind: 'pick', target: { pieces: ['p0', 'p1'], hand: 'L', hold: 'one-hand' } },
    { t0: 3.35, t1: 5.8, kind: 'pick', target: { pieces: ['p2', 'p3'], hand: 'L', hold: 'one-hand' } },
    { t0: 5.8, t1: 8.25, kind: 'pick', target: { pieces: ['p4', 'p5'], hand: 'L', hold: 'one-hand' } },
  ];
  const P = createPerformer(rig, { actions: acts, objects, start: { pos: [0, -0.1], facing: [0, 1] }, seed: 4, capsules: C });
  const headish = new Set(C.caps.map((c, i) => (c.group === 'head' || c.group === 'worn' ? i : -1)).filter(i => i >= 0));
  let headArm = 0, pop = 0, turn = 0, palmDown = Infinity, kneeOff = 0, lastElbow = null, lastTarget = null, lastPole = null;
  const Fr = handFrame(rig, 'R');
  P.run({
    t0: 0, t1: 8.25, fps: 30,
    onFrame: (t, pose, info) => {
      const w = info.world;
      for (const p of penetrations(C, w, { only: headish })) if (C.caps[p.i].group === 'arm' || C.caps[p.j].group === 'arm') headArm = Math.max(headArm, p.depth);
      // (the left elbow, while its hand's target holds still, moves no more than a body moves it)
      const el = w.pos[S.L.forearm], tg = info.hands.L.target.pos;
      if (lastElbow && lastTarget && dist(tg, lastTarget) < 1e-4) pop = Math.max(pop, dist(el, lastElbow));
      // (and its turn about the line from the shoulder to the hand: how far round it the elbow travels in a frame)
      const sh = w.pos[S.L.upperarm], ax = normalize(sub(w.pos[S.L.hand], sh)), e0 = sub(el, sh), pl = sub(e0, ax.map(v => v * dot(e0, ax)));
      if (lastPole && lastTarget && dist(tg, lastTarget) < 1e-4) { const r = Math.min(Math.hypot(...pl), Math.hypot(...lastPole)), c = dot(pl, lastPole) / (Math.hypot(...pl) * Math.hypot(...lastPole) || 1); turn = Math.max(turn, r * Math.acos(Math.max(-1, Math.min(1, c)))); }
      lastElbow = el; lastTarget = tg; lastPole = pl;
      const a = info.seg.a, u = (t - a.t0) / (a.t1 - a.t0);
      if (a.kind === 'pick') {
        // (taking each stick: the right palm faces down)
        if (u > 0.48 && u < 0.52) palmDown = Math.min(palmDown, -qrot(w.rot[S.R.hand], Fr.palm)[1]);
        // (while the right hand reaches, the bundle rests by the left knee)
        if (t > 3.35 && u > 0.1 && u < 0.5) kneeOff = Math.max(kneeOff, Math.hypot(w.pos[S.L.hand][0] - w.pos[S.L.shin][0], w.pos[S.L.hand][2] - w.pos[S.L.shin][2]));
      }
    },
  });
  assert.ok(headArm < 0.005, `the head, the brim or the neck ${(headArm * 100).toFixed(1)} cm into an arm`);
  assert.ok(pop < 0.04, `the left elbow moved ${(pop * 100).toFixed(1)} cm in a frame with its hand held still`);
  assert.ok(turn < 0.025, `the left elbow swung ${(turn * 100).toFixed(1)} cm round the arm's line in a frame with its hand held still`);
  assert.ok(palmDown > 0.6, `the right palm faced down by only ${palmDown.toFixed(2)} taking a stick`);
  assert.ok(kneeOff < 0.16, `the bundle ${(kneeOff * 100).toFixed(1)} cm from the left knee while the other hand reaches`);
});

test('motion: up from a squat in under a second, hips first: an even rise (peak speed about one and a half times the mean), the trunk over the feet until the legs finish', () => {
  const P = createPerformer(rig, { actions: [
    { t0: 0, t1: 0.9, kind: 'crouch', target: { at: [0, 0], facing: [0, 1] } },
    { t0: 0.9, t1: 2.0, kind: 'wait', target: {} },
    { t0: 2.0, t1: 2.9, kind: 'stand', target: {} },
  ], objects: {}, start: { pos: [0, 0], facing: [0, 1] }, seed: 6, idle: false });
  const ys = [], trunk = [];
  P.run({ t0: 0, t1: 2.9, fps: 60, onFrame: (t, pose, info) => {
    if (t < 2.0 - 1e-9) return;
    const p = info.world.pos[rig.roles.pelvis], n = info.world.pos[rig.roles.neck[0] >= 0 ? rig.roles.neck[0] : rig.roles.head];
    ys.push([t, p[1]]); trunk.push([t, Math.atan2(Math.hypot(n[0] - p[0], n[2] - p[2]), n[1] - p[1])]);
  } });
  let peak = 0; for (let i = 1; i < ys.length; i++) peak = Math.max(peak, (ys[i][1] - ys[i - 1][1]) / (ys[i][0] - ys[i - 1][0]));
  const mean = (ys[ys.length - 1][1] - ys[0][1]) / (ys[ys.length - 1][0] - ys[0][0]);
  assert.ok(peak < 1.65 * mean, `the hips' peak rise ${(peak / mean).toFixed(2)} times their mean`);
  const at = u => trunk.reduce((b, x) => (Math.abs(x[0] - (2.0 + 0.9 * u)) < Math.abs(b[0] - (2.0 + 0.9 * u)) ? x : b));
  assert.ok(at(0.5)[1] > 0.6 * at(0)[1], `half way up the trunk had straightened to ${(at(0.5)[1] * 57.3).toFixed(0)} of ${(at(0)[1] * 57.3).toFixed(0)} degrees`);
});

test('motion: a roasting fork loaded crouched: the other hand takes the frank from where it lies, lines it up with the tines and pushes it on', async () => {
  const { bodyCapsules } = await import('../../src/character/collide.js');
  const L = 1.1, fork = { pose: { pos: [0.25, 0.3, 0.75], quat: qframe(normalize([0.3, 0.55, 0.8]), [0, 1, 0]) }, length: L, diameter: 0.0094, type: 'prop' };
  const frank = { pose: { pos: [-0.05, 0.4, 0.62], quat: qframe([1, 0, 0], [0, 1, 0]) }, length: 0.14, diameter: 0.023, type: 'food' };
  const acts = [
    { t0: 0, t1: 0.9, kind: 'crouch', target: { at: [0, 0], facing: [0, 1] } },
    { t0: 0.9, t1: 2.3, kind: 'pick', target: { prop: 'fork', hand: 'R', hold: 'stick' } },
    { t0: 2.3, t1: 6.8, kind: 'skewer', target: { prop: 'fork', food: 'frank', hand: 'L' } },
  ];
  const P = createPerformer(rig, { actions: acts, objects: { fork, frank }, start: { pos: [0, 0], facing: [0, 1] }, seed: 3, capsules: bodyCapsules(rig), idle: false });
  let taken = null, onTip = null, slid = 0, gripBack = null;
  P.run({ t0: 0, t1: 6.8, fps: 30, onFrame: (t, pose, info) => {
    const hand = h => ({ pos: info.world.pos[S[h].hand], rot: info.world.rot[S[h].hand] });
    const f = info.holds.find(x => x.item === 'frank'), k = info.holds.find(x => x.item === 'fork');
    if (f && taken == null) taken = { t, at: dist(pmul(hand('L'), f.offset).pos, frank.pose.pos) };
    if (k && info.seg.a.kind === 'skewer') {
      // (how far along the fork, toward its tip from its middle, the fork's hand holds it: slid up and back down)
      const fk_ = pmul(hand('R'), k.offset), along = dot(sub(info.world.pos[S.R.hand], fk_.pos), normalize(sub(pmul(fk_, { pos: [0, 1, 0], rot: [0, 0, 0, 1] }).pos, fk_.pos)));
      slid = Math.max(slid, along); if (t > 6.7) gripBack = along;
      // (the frank's last moment in the hand: where it is against where it rides on the fork, 7 cm from the tip)
      if (f) { const on = pmul(fk_, { pos: [0, L / 2 - 0.07, 0], rot: [0, 0, 0, 1] }), fr = pmul(hand('L'), f.offset); onTip = { d: dist(fr.pos, on.pos), turn: qangle(fr.rot, on.rot) }; }
    }
  } });
  assert.ok(taken && taken.at < 0.01, `the frank taken ${taken ? (taken.at * 1000).toFixed(0) + ' mm off where it lay' : 'never'}`);
  assert.ok(taken.t > 2.3 && taken.t < 2.3 + 0.4 * 4.5, 'taken in the first part of the loading');
  assert.ok(onTip && onTip.d < 0.015 && onTip.turn < 0.15, `let go ${onTip ? (onTip.d * 1000).toFixed(0) + ' mm and ' + (onTip.turn * 57.3).toFixed(0) + ' degrees' : 'never'} off where it rides on the fork`);
  // (the fork's hand slid most of the way up to the middle to bring the tines near, and back down to the handle)
  assert.ok(slid > -0.1 && gripBack < -0.4, `held ${slid.toFixed(2)} m from the middle at most, ${gripBack?.toFixed(2)} at the end`);
  assert.ok(!P.holds.has('frank'), 'the frank is on the fork, not in the hand');
});

test('motion: seated, a hand going up to the back of the neck goes out round the side, not through the neck or the hair', async () => {
  const { bodyCapsules, penetrations } = await import('../../src/character/collide.js');
  const rig2 = createRig(humanoidSkeleton({ height: 1.7 }), { roles: ROLES_MAKEHUMAN });
  const head = rig2.roles.head, back = rig2.roles.spine[rig2.roles.spine.length - 1];
  // (a ponytail from the back of the head to the upper back)
  const C = bodyCapsules(rig2, { extra: [{ name: 'ponytail', bone: head, a: [0, 0.1, -0.09], b: { bone: rig2.bones[back].name, at: [0, 0.02, -0.06] }, r: 0.03, group: 'hair' }] });
  let worst = 0, at = '', n = 0;
  for (const seed of [23, 31, 43]) {
    const P = createPerformer(rig2, { actions: [
      { t0: 0, t1: 1.5, kind: 'sit', target: { at: [0, 0.45, 0], facing: [0, 1] } },
      { t0: 1.5, t1: 60, kind: 'sit', target: { idle: true } },
    ], objects: {}, seed, capsules: C, idle: { kinds: { sit: ['scratch'] } } });
    P.run({ t0: 0, t1: 60, fps: 30, onFrame: (t, pose, info) => {
      if (!(info.hands.L.target.idle ?? info.hands.R.target.idle)) return;
      n++;
      for (const p of penetrations(C, info.world, { limit: 0 })) if (/arm/.test(p.a + p.b) && /neck|head|ponytail/.test(p.a + p.b) && p.depth > worst) { worst = p.depth; at = `seed ${seed}, ${t.toFixed(2)} s`; }
    } });
  }
  assert.ok(n > 100, 'fidgets at the head happened');
  assert.ok(worst < 0.003, `an arm ${(worst * 100).toFixed(1)} cm into the neck, the head or the hair (${at})`);
});

test('motion: an elbow kept clear of the body never winds round its arm: the kept turn is bounded, and a turn past the bound unwinds', () => {
  // a synthetic winding: each frame the limb's own solve turns 0.03 rad further from where the elbow was kept (a hand's
  // target circling slowly round the shoulder), and the turn chosen is the one nearest where the elbow was (holding it
  // still is what a contact rewards); over ten seconds the kept turn may not pass the arm's limit
  let kept = 1.2, most = 0;
  for (let k = 0; k < 300; k++) {
    const prev = kept + 0.03, turns = swivelTurns(prev, 'arm', kept);
    kept = turns.reduce((b, a) => (Math.abs(a - prev) < Math.abs(b - prev) ? a : b));
    most = Math.max(most, Math.abs(kept));
  }
  assert.ok(most <= SWIVEL_LIMIT.arm + 1e-9, `the kept turn wound to ${most.toFixed(2)} rad (limit ${SWIVEL_LIMIT.arm})`);
  // wound 160 degrees round (as a crouch with small contacts held for minutes left it), it comes back to the limit at
  // SWIVEL_UNWIND a frame though the solve goes on turning away, held as still as it may be all the way
  kept = 160 * Math.PI / 180; const kept0 = kept;
  let frames = 0;
  while (kept > SWIVEL_LIMIT.arm + 1e-9 && frames < 200) {
    const turns = swivelTurns(kept + 0.03, 'arm', kept);
    const next = turns.reduce((b, a) => (Math.abs(a - kept - 0.03) < Math.abs(b - kept - 0.03) ? a : b));
    assert.ok(kept - next <= SWIVEL_UNWIND + 1e-9, `unwound ${(kept - next).toFixed(3)} rad in one frame (a jump of the elbow)`);
    kept = next; frames++;
  }
  assert.ok(frames <= Math.ceil((kept0 - SWIVEL_LIMIT.arm) / SWIVEL_UNWIND) + 1, `still wound past the limit after ${frames} frames`);
  // the other way round too, and a leg's knee by its own limit
  assert.ok(Math.min(...swivelTurns(-2.5, 'arm')) >= -2.5 + SWIVEL_UNWIND - 1e-9);
  assert.ok(Math.max(...swivelTurns(0.6, 'leg').map(Math.abs)) <= SWIVEL_LIMIT.leg + 1e-9);
});

test('motion: a look that swaps from behind to in front turns the head round the side, not down past the feet on the way', async () => {
  const { qrot } = await import('../../src/character/math.js');
  // standing facing +z; looking at a point 2.5 m behind (a little to the left), then at one 2.5 m ahead, both 0.9 m up:
  // the eyes are about 1.6 m up, so each look is about 16 degrees down
  const P = createPerformer(rig, { actions: [{ t0: 0, t1: 4, kind: 'wait', target: {} }], objects: {}, start: { pos: [0, 0], facing: [0, 1] }, seed: 5, idle: false });
  const head = rig.roles.head, faceLocal = qrot([-rig.bones[head].restRot[0], -rig.bones[head].restRot[1], -rig.bones[head].restRot[2], rig.bones[head].restRot[3]], [0, 0, 1]);
  let lowest = Infinity, side = 0;
  P.run({ t0: 0, t1: 4, fps: 30, extraAt: t => ({ look: t < 1.5 ? [0.6, 0.9, -2.5] : [0, 0.9, 2.5] }), onFrame: (t, pose, info) => {
    if (t < 1.5) return;
    const f = qrot(info.world.rot[head], faceLocal);
    lowest = Math.min(lowest, Math.asin(Math.max(-1, Math.min(1, f[1]))) * 180 / Math.PI);
    side = Math.max(side, Math.abs(f[0]));
  } });
  assert.ok(lowest > -32, `the face pitched ${lowest.toFixed(0)} degrees down on its way round`);
  assert.ok(side > 0.5, `the face turned no further than ${side.toFixed(2)} to the side on its way round`);
});

test('motion: a roasting fork carried by its handle points ahead and up, its tines well off the ground, walking and sitting down with it', () => {
  const L = 1.1, fork = { pose: { pos: [0.25, 0.3, 0.75], quat: qframe(normalize([0.3, 0.55, 0.8]), [0, 1, 0]) }, length: L, diameter: 0.0094, type: 'prop' };
  const acts = [
    { t0: 0, t1: 0.9, kind: 'crouch', target: { at: [0, 0], facing: [0, 1] } },
    { t0: 0.9, t1: 2.3, kind: 'pick', target: { prop: 'fork', hand: 'R', hold: 'stick' } },
    { t0: 2.3, t1: 3.2, kind: 'stand', target: {} },
    { t0: 3.2, t1: 5.6, kind: 'walk', target: { path: [[0, 0], [0, -1.2], [-0.4, -1.8]] } },
    { t0: 5.6, t1: 6.4, kind: 'turn', target: { facing: [0, 1] } },
    { t0: 6.4, t1: 7.9, kind: 'sit', target: { at: [-0.4, 0.44, -1.95], facing: [0, 1] } },
    { t0: 7.9, t1: 9.5, kind: 'sit', target: {} },
  ];
  const P = createPerformer(rig, { actions: acts, objects: { fork }, start: { pos: [0, 0], facing: [0, 1] }, seed: 3, idle: false });
  let lowest = Infinity, at = 0, down = 0;
  P.run({ t0: 0, t1: 9.5, fps: 30, onFrame: (t, pose, info) => {
    if (t < 3.2) return;
    const k = info.holds.find(x => x.item === 'fork'); if (!k) return;
    const hand = { pos: info.world.pos[S.R.hand], rot: info.world.rot[S.R.hand] }, f = pmul(hand, k.offset);
    // (its far end, the tines: half its length along its local Y from its middle)
    const tip = pmul(f, { pos: [0, L / 2, 0], rot: [0, 0, 0, 1] }).pos, axis = normalize(sub(tip, f.pos));
    if (tip[1] < lowest) { lowest = tip[1]; at = t; }
    down = Math.max(down, -axis[1]);
  } });
  assert.ok(lowest > 0.6, `the tines came down to ${lowest.toFixed(2)} m over the ground at ${at.toFixed(2)} s`);
  assert.ok(down < 0.05, `the fork pointed down by ${down.toFixed(2)} while carried`);
});

// a fork carried into a chair, roasted with, eaten from and carried out of the chair again (the tines held on a point
// ahead and below, from a grip by the right knee)
function forkInChair() {
  const L = 1.1, fork = { pose: { pos: [0.25, 0.3, 0.75], quat: qframe(normalize([0.3, 0.55, 0.8]), [0, 1, 0]) }, length: L, diameter: 0.0094, type: 'prop' };
  const acts = [
    { t0: 0, t1: 0.9, kind: 'crouch', target: { at: [0, 0], facing: [0, 1] } },
    { t0: 0.9, t1: 2.3, kind: 'pick', target: { prop: 'fork', hand: 'R', hold: 'stick' } },
    { t0: 2.3, t1: 3.2, kind: 'stand', target: {} },
    { t0: 3.2, t1: 5.6, kind: 'walk', target: { path: [[0, 0], [0, -1.2], [-0.4, -1.8]] } },
    { t0: 5.6, t1: 6.4, kind: 'turn', target: { facing: [0, 1] } },
    { t0: 6.4, t1: 7.9, kind: 'sit', target: { at: [-0.4, 0.44, -1.95], facing: [0, 1] } },
    { t0: 7.9, t1: 12, kind: 'rotate-stick', target: { prop: 'fork', hand: 'R' } },
    { t0: 12, t1: 20, kind: 'eat', target: { prop: 'fork', hand: 'R' } },
    { t0: 20, t1: 21.6, kind: 'stand', target: {} },
  ];
  const tip = [-0.3, 0.25, -0.95];
  const forkPose = frame => {
    const f = [Math.sin(frame.state.yaw), 0, Math.cos(frame.state.yaw)], r = [-Math.cos(frame.state.yaw), 0, Math.sin(frame.state.yaw)];
    const g = [0, 1, 2].map(i => frame.state.pelvis[i] + f[i] * 0.4 + r[i] * 0.14 + (i === 1 ? 0.1 : 0)), d = normalize(sub(tip, g));
    return { pos: [0, 1, 2].map(i => tip[i] - d[i] * L / 2), rot: qframe(d, [0, 1, 0]) };
  };
  const P = createPerformer(rig, { actions: acts, objects: { fork }, start: { pos: [0, 0], facing: [0, 1] }, seed: 3, idle: false });
  const frames = [];
  P.run({ t0: 0, t1: 21.6, fps: 30, extraAt: (t, seg) => (seg.a.kind === 'rotate-stick' || seg.a.kind === 'eat' ? { forkPose } : {}), onFrame: (t, pose, info) => {
    const k = info.holds.find(x => x.item === 'fork');
    frames.push({ t, hand: info.world.pos[S.R.hand].slice(), pelvis: info.world.pos[rig.roles.pelvis].slice(), offset: k ? { pos: k.offset.pos.slice(), rot: k.offset.rot.slice() } : null });
  } });
  return frames;
}

test('motion: roasting with a long fork, the hand turns its handle diagonally across the palm (ROAST_OBLIQUE) about where the palm holds it, and back to the grip it was carried by as the roasting ends', async () => {
  const { qrot } = await import('../../src/character/math.js');
  const { palmPoint } = await import('../../src/character/hand.js');
  const { ROAST_OBLIQUE, ROAST_REGRIP } = await import('../../src/character/motion.js');
  const frames = forkInChair(), at = t => frames.reduce((b, x) => (Math.abs(x.t - t) < Math.abs(b.t - t) ? x : b));
  const carried = at(7.88).offset, roasting = at(7.9 + ROAST_REGRIP[1] + 0.5).offset, ended = at(12 - ROAST_REGRIP[0] / 2).offset, after = at(19.9).offset;
  const axis = o => qrot(o.rot, [0, 1, 0]), turn = (a, b) => Math.acos(Math.min(1, dot(axis(a), axis(b)))) * 180 / Math.PI;
  // (the hand turns the handle about where it holds it: the handle's point nearest the palm's point, carried, is on it
  // still)
  const gp = (() => { const ax = axis(carried), k = dot(sub(palmPoint(rig, 'R'), carried.pos), ax); return carried.pos.map((v, i) => v + ax[i] * k); })();
  const offAxis = o => { const v = sub(gp, o.pos), ax = axis(o), k = dot(v, ax); return Math.hypot(v[0] - ax[0] * k, v[1] - ax[1] * k, v[2] - ax[2] * k); };
  assert.ok(Math.abs(turn(carried, roasting) - ROAST_OBLIQUE * 180 / Math.PI) < 1, `the handle turned ${turn(carried, roasting).toFixed(1)} degrees in the palm while roasting`);
  assert.ok(offAxis(roasting) < 0.001, `the handle moved ${(offAxis(roasting) * 1000).toFixed(1)} mm off where the palm holds it, turning`);
  for (const [when, o] of [['as the roasting ends', ended], ['after eating', after]]) assert.ok(turn(carried, o) < 0.5 && dist(carried.pos, o.pos) < 0.001, `${when} the grip is ${turn(carried, o).toFixed(1)} degrees and ${(dist(carried.pos, o.pos) * 1000).toFixed(1)} mm from the one it was carried by`);
  // (turned in the palm over its time, not in a jump)
  let most = 0; for (let i = 1; i < frames.length; i++) if (frames[i].offset && frames[i - 1].offset) most = Math.max(most, turn(frames[i - 1].offset, frames[i].offset));
  assert.ok(most < 4, `the handle turned ${most.toFixed(1)} degrees in the palm in one frame`);
});

test('motion: a fork carried into a chair and out of it goes from the standing carry to the seated one with the hips, not in a jump as the seat is taken or left', () => {
  const frames = forkInChair();
  // (the hand's step a frame beyond the hips' own, sitting down and standing up: at the seat's take the hand jumped 37 cm
  // to where it is carried seated and closed it at a hand's pace, 5 cm a frame, the hips still)
  const over = (a, b) => { let m = 0, at = 0; for (let i = 1; i < frames.length; i++) { const f = frames[i], g = frames[i - 1]; if (f.t <= a || f.t > b || !f.offset) continue; const x = (dist(f.hand, g.hand) - dist(f.pelvis, g.pelvis)) * 100; if (x > m) { m = x; at = f.t; } } return [m, at]; };
  const [sitting, sAt] = over(6.4, 7.9), [rising, rAt] = over(20.3, 21.0);
  assert.ok(sitting < 4.5, `sitting down, the hand ${sitting.toFixed(1)} cm a frame faster than the hips at ${sAt.toFixed(2)} s`);
  assert.ok(rising < 3, `standing up, the hand ${rising.toFixed(1)} cm a frame faster than the hips at ${rAt.toFixed(2)} s`);
});

test('motion: squatting to set a thing down on the ground, the knees bend and the back stays as upright as a squat lift keeps it, the head up', async () => {
  const { qrot } = await import('../../src/character/math.js');
  // (Kingma et al. 2006: 42 degrees with the hands 29 cm up, 61 with them 5 cm up)
  const squatTrunk = h => (42 + 19 * Math.max(0, Math.min(1, (0.29 - h) / 0.24))) * Math.PI / 180;
  // (a stick taken off a box's lid 0.4 m up 0.5 m ahead, set down on the ground 0.3 m ahead of the squat)
  const objects = { stk: { pose: { pos: [0.08, 0.4, 0.5], quat: qframe([1, 0, 0], [0, 1, 0]) }, length: 0.3, diameter: 0.02, type: 'stick' } };
  const down = { pos: [0.05, 0.012, 0.3], quat: qframe([1, 0, 0.2], [0, 1, 0]) };
  const acts = [
    { t0: 0, t1: 0.9, kind: 'crouch', target: { at: [0, 0], facing: [0, 1] } },
    { t0: 0.9, t1: 2.3, kind: 'pick', target: { pieces: ['stk'], hand: 'R', hold: 'one-hand' } },
    { t0: 2.3, t1: 4.9, kind: 'place', target: { piece: 'stk', hand: 'R', pose: down } },
  ];
  const P = createPerformer(rig, { actions: acts, objects, start: { pos: [0, 0], facing: [0, 1] }, seed: 2, idle: false });
  const R = rig.roles, head = R.head, faceLocal = qrot([-rig.bones[head].restRot[0], -rig.bones[head].restRot[1], -rig.bones[head].restRot[2], rig.bones[head].restRot[3]], [0, 0, 1]);
  const neck = R.neck.find(i => i >= 0);
  let trunk = 0, face = 0;
  // (looking at where it goes, as a camper does)
  P.run({ t0: 0, t1: 4.9, fps: 30, extraAt: (t, seg) => ({ look: seg.a.kind === 'place' ? down.pos : objects.stk.pose.pos }), onFrame: (t, pose, info) => {
    if (info.seg.a.kind !== 'place') return;
    const w = info.world, hm = [0, 1, 2].map(i => (w.pos[S.L.thigh][i] + w.pos[S.R.thigh][i]) / 2), d = normalize(sub(w.pos[neck], hm));
    trunk = Math.max(trunk, Math.acos(d[1]) * 180 / Math.PI);
    face = Math.max(face, -Math.asin(Math.max(-1, Math.min(1, qrot(w.rot[head], faceLocal)[1]))) * 180 / Math.PI);
  } });
  const cap = squatTrunk(0.012) * 180 / Math.PI;
  assert.ok(trunk < cap + 4, `setting it down the trunk leant ${trunk.toFixed(0)} degrees (a squat lift: ${cap.toFixed(0)})`);
  assert.ok(face < 58, `setting it down the face bowed ${face.toFixed(0)} degrees below the level`);
  const end = P.objPose('stk');
  assert.ok(end && dist(end.pos, down.pos) < 0.03, `set down ${end ? (dist(end.pos, down.pos) * 100).toFixed(1) + ' cm' : 'never'} from its place`);
});

test('motion: seated, someone passing in front: the feet drawn back toward the chair and out again (makeWay)', () => {
  const acts = [
    { t0: 0, t1: 1.5, kind: 'sit', target: { at: [0, 0.44, 0], facing: [0, 1] } },
    { t0: 1.5, t1: 8, kind: 'sit', target: {} },
  ];
  const P = createPerformer(rig, { actions: acts, objects: {}, start: { pos: [0, -0.42], facing: [0, 1] }, seed: 4, idle: false });
  const toes = {};
  P.run({ t0: 0, t1: 8, fps: 30, extraAt: t => ({ makeWay: t > 3 && t < 6 ? Math.min(1, (t - 3) / 0.6, (6 - t) / 0.6) : 0 }), onFrame: (t, pose, info) => {
    for (const at of [2.5, 4.5, 7.5]) if (Math.abs(t - at) < 0.017) toes[at] = Math.max(info.world.pos[S.L.foot][2], info.world.pos[S.R.foot][2]);
  } });
  assert.ok(toes[2.5] - toes[4.5] > 0.15, `the feet came back only ${((toes[2.5] - toes[4.5]) * 100).toFixed(0)} cm as someone passed`);
  assert.ok(Math.abs(toes[7.5] - toes[2.5]) < 0.02, 'and went out again after');
});

test('motion: a hand-over taken from behind: the hand comes to the thing from its own side, the wrist toward the body, not past it', () => {
  // kneeling facing +z, taking a thing held out from behind and to the left (where a giver stands behind the free side)
  const meet = [0.2, 0.9, -0.42];
  const P = createPerformer(rig, { actions: [
    { t0: 0, t1: 1.2, kind: 'kneel', target: { at: [0, 0], facing: [0, 1], knee: 'R' } },
    { t0: 1.2, t1: 2.6, kind: 'take', target: { item: 'box', from: 'giver', hand: 'L' } },
  ], objects: { box: { pose: { pos: meet, quat: [0, 0, 0, 1] }, length: 0.055, diameter: 0.03, type: 'prop' } }, start: { pos: [0, 0], facing: [0, 1] }, seed: 2, idle: false });
  let side = Infinity;
  P.run({ t0: 0, t1: 2.6, fps: 30, extraAt: () => ({ meet }), onFrame: (t, pose, info) => {
    const u = (t - 1.2) / 1.4; if (u < 0.4 || u > 0.6) return;
    const w = info.world, sh = [0, 1, 2].map(i => (w.pos[S.L.upperarm][i] + w.pos[S.R.upperarm][i]) / 2), toMe = normalize([sh[0] - meet[0], 0, sh[2] - meet[2]]);
    side = Math.min(side, dot(sub(w.pos[S.L.hand], meet), toMe));
  } });
  assert.ok(side > 0.03, `the wrist came ${(side * 100).toFixed(0)} cm toward the body from the thing (past it: negative)`);
});
