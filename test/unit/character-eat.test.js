// Characters (motion): eating bite by bite and a stretch with a yawn. Each bite brings the food's end to the lips (the jaw
// opens and closes on it there), the hand and the food clear of the face and of a cap's bill; the fork the food came off
// is carried on at a hand's pace, its tines never flicking. A stretch takes the arms up and out by the sides of the head,
// the elbows bent out, fisted, the palms in: never across the face, not palms to the front. The trunk eases back from a
// reach no faster than an action asks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRig, ROLES_MAKEHUMAN, humanoidSkeleton, fk, restPose } from '../../src/character/rig.js';
import { createPerformer } from '../../src/character/motion.js';
import { bodyCapsules, posed, segSeg } from '../../src/character/collide.js';
import { dist, sub, add, scale, dot, normalize, pmul, qrot, qconj, qmul, qframe, lerp } from '../../src/character/math.js';

const rig = createRig(humanoidSkeleton({ height: 1.75 }), { roles: ROLES_MAKEHUMAN });
const R = rig.roles, S = R.sides, head = R.head;
const restQ = fk(rig, restPose(rig)).rot[head];
// (the head's own axes as it is turned now: its rest frame turned with it)
const headAxes = w => { const dq = qmul(w.rot[head], qconj(restQ)); return { x: qrot(dq, [1, 0, 0]), y: qrot(dq, [0, 1, 0]), z: qrot(dq, [0, 0, 1]) }; };
const tipOf = (w, i) => add(w.pos[i], qrot(w.rot[i], [0, Math.hypot(...sub(rig.bones[i].tail, rig.bones[i].head)), 0]));
// (a cap: its crown over the head, its bill across the front of the forehead a little over the eyes)
const C = bodyCapsules(rig, { extra: [{ name: 'crown', bone: head, a: [0, 0.12, 0.01], b: [0, 0.13, 0.0], r: 0.08 }, { name: 'bill', bone: head, a: [-0.06, 0.1, 0.13], b: [0.06, 0.1, 0.13], r: 0.013 }] });
const capOf = (w, name) => posed(C, w)[C.index.get(name)];

test('motion: eating, each bite brings the food\'s end to the lips, the hand and the food clear of the face and the cap; the fork is carried on without a flick', () => {
  // (a fork and a frank lying on a low table in front; taken up, the fork in the right hand and the frank in the left, then
  // eaten standing in four bites, the fork held where it was meanwhile, the trunk easing back slowly from the reach)
  const L = 0.7, fork = { pose: { pos: [0.12, 0.45, 0.42], quat: qframe([1, 0, 0.2], [0, 1, 0]) }, length: L, diameter: 0.0094, type: 'prop' };
  const frank = { pose: { pos: [-0.12, 0.46, 0.42], quat: qframe([1, 0, -0.1], [0, 1, 0]) }, length: 0.14, diameter: 0.023, type: 'food' };
  const acts = [
    { t0: 0, t1: 1.6, kind: 'pick', target: { prop: 'fork', hand: 'R', hold: 'stick' } },
    { t0: 1.6, t1: 3.2, kind: 'pick', target: { prop: 'frank', hand: 'L', hold: 'one-hand' } },
    { t0: 3.2, t1: 33.2, kind: 'eat', target: { food: 'frank', prop: 'fork', bites: 4 } },
    { t0: 33.2, t1: 35, kind: 'wait', target: {} },
  ];
  const P = createPerformer(rig, { actions: acts, objects: { fork, frank }, start: { pos: [0, 0], facing: [0, 1] }, seed: 5, capsules: C, idle: false });
  let held = null;
  const e = acts[2], d = e.t1 - e.t0, closes = [0, 1, 2, 3].map(k => e.t0 + d * (0.22 + 0.19 * k + 0.19 * 0.47));
  const near = [], faceIn = [], billGap = [];
  let lastTip = null, flick = 0, flickAt = 0, upAtEnd = null;
  P.run({ t0: 0, t1: 35, fps: 30, extraAt: t => (t >= e.t0 && t < e.t1 ? { forkPose: () => (held ??= P.objNow('fork')), easeBack: 0.12 } : {}), onFrame: (t, pose, info) => {
    const w = info.world;
    // the fork's tines, frame to frame, from the meal on
    const k = info.holds.find(x => x.item === 'fork');
    if (k && t >= e.t0) {
      const f = pmul({ pos: w.pos[S.R.hand], rot: w.rot[S.R.hand] }, k.offset), tip = pmul(f, { pos: [0, L / 2, 0], rot: [0, 0, 0, 1] }).pos;
      if (lastTip) { const s = dist(tip, lastTip); if (s > flick) { flick = s; flickAt = t; } }
      lastTip = tip;
      if (Math.abs(t - (e.t1 - 1 / 30)) < 1e-6) upAtEnd = tip[1] - w.pos[S.R.hand][1];
    }
    const c = closes.findIndex(tc => Math.abs(t - tc) < 0.5 / 30); if (c < 0) return;
    // at each bite's close: the frank's surface from the mouth (MOUTH_FROM_EYES from the eyes' middle, with the head), the
    // hand and the frank against the head's capsule, the hand and the frank against the cap's bill
    const fh = info.holds.find(x => x.item === 'frank'); if (!fh) { near.push(Infinity); return; }
    const F = pmul({ pos: w.pos[S[fh.hand].hand], rot: w.rot[S[fh.hand].hand] }, fh.offset), a = pmul(F, { pos: [0, -0.0585, 0], rot: [0, 0, 0, 1] }).pos, b = pmul(F, { pos: [0, 0.0585, 0], rot: [0, 0, 0, 1] }).pos;
    const ax = headAxes(w), eyes = scale(add(w.pos[R.eye.L], w.pos[R.eye.R]), 0.5), mouth = add(eyes, add(scale(ax.y, -0.06), scale(ax.z, 0.03)));
    const ab = sub(b, a), u = Math.max(0, Math.min(1, dot(sub(mouth, a), ab) / dot(ab, ab)));
    near.push(dist(mouth, add(a, scale(ab, u))) - 0.0115);
    const P_ = posed(C, w), hc = P_[C.index.get('hand' + fh.hand)], hd = P_[C.index.get('head')], bill = capOf(w, 'bill');
    faceIn.push(Math.max(hd.r + hc.r - segSeg(hd.a, hd.b, hc.a, hc.b).d, hd.r + 0.0115 - segSeg(hd.a, hd.b, a, b).d));
    billGap.push(Math.min(segSeg(bill.a, bill.b, hc.a, hc.b).d - bill.r - hc.r, segSeg(bill.a, bill.b, a, b).d - bill.r - 0.0115));
  } });
  assert.equal(near.length, 4, 'four bites');
  near.forEach((v, k) => assert.ok(v < 0.015, `bite ${k + 1}: the frank ${(v * 100).toFixed(1)} cm from the mouth as the jaw closes on it`));
  faceIn.forEach((v, k) => assert.ok(v < 0.003, `bite ${k + 1}: the hand or the frank ${(v * 100).toFixed(1)} cm into the head`));
  billGap.forEach((v, k) => assert.ok(v > 0.01, `bite ${k + 1}: the hand or the frank ${(v * 100).toFixed(1)} cm from the cap's bill`));
  assert.ok(flick < 0.02, `the fork's tines moved ${(flick * 100).toFixed(1)} cm in a frame at ${flickAt.toFixed(2)} s`);
  assert.ok(upAtEnd > 0.1, 'carried by the end of the meal, its tines up ahead');
});

test('motion: a stretch, sitting, takes the arms up and out by the sides of the head, the elbows out, fisted: never across the face, the palms not to the front', () => {
  const P = createPerformer(rig, { actions: [
    { t0: 0, t1: 1.5, kind: 'sit', target: { at: [0, 0.45, 0], facing: [0, 1] } },
    { t0: 1.5, t1: 7.5, kind: 'stretch', target: { seated: true } },
    { t0: 7.5, t1: 9, kind: 'sit', target: { idle: true } },
  ], objects: {}, seed: 1, capsules: C, idle: false });
  let before = 0, at = '', palmsFwd = 0, palmsN = 0, out = Infinity, over = Infinity, billGap = Infinity;
  P.run({ t0: 0, t1: 9, fps: 30, extraAt: t => ({ look: [0, 2.5, 3] }), onFrame: (t, pose, info) => {
    if (t < 1.5 || t > 7.5) return;
    const w = info.world, ax = headAxes(w), eye = scale(add(w.pos[R.eye.L], w.pos[R.eye.R]), 0.5), u = (t - 1.5) / 6;
    const right = normalize(sub(w.pos[S.R.thigh], w.pos[S.L.thigh])), fwd = normalize([right[2], 0, -right[0]]);
    for (const h of ['L', 'R']) {
      const el = w.pos[S[h].forearm], wr = w.pos[S[h].hand], fi = tipOf(w, S[h].fingers.index[2]), th = tipOf(w, S[h].fingers.thumb[2]);
      // (in the line of sight: in front of the eyes, within 6 cm of their middle sideways and between 7 cm below and 3 cm
      // above them)
      for (let k = 0; k <= 8; k++) for (const p of [lerp(el, wr, k / 8), lerp(wr, fi, k / 8), lerp(wr, th, k / 8)]) {
        const d = sub(p, eye), lx = dot(d, ax.x), ly = dot(d, ax.y), lz = dot(d, ax.z);
        if (lz > 0 && lz < 0.3 && Math.abs(lx) < 0.06 && ly > -0.07 && ly < 0.03) { before++; at = `${t.toFixed(2)} s`; }
      }
      // (held up: the palm (the hand bone's +X on the left, -X on the right) against the body's forward)
      if (u > 0.35 && u < 0.65) {
        palmsN++; if (dot(qrot(w.rot[S[h].hand], [h === 'L' ? 1 : -1, 0, 0]), fwd) > 0.5) palmsFwd++;
        out = Math.min(out, dot(sub(el, w.pos[S[h].upperarm]), scale(right, h === 'L' ? -1 : 1)));
        over = Math.min(over, wr[1] - w.pos[head][1]);
      }
      const bill = capOf(w, 'bill'), hc = posed(C, w)[C.index.get('hand' + h)];
      billGap = Math.min(billGap, segSeg(bill.a, bill.b, hc.a, hc.b).d - bill.r - hc.r);
    }
  } });
  assert.equal(before, 0, `a hand or forearm before the eyes ${before} times (${at})`);
  assert.ok(palmsN > 0 && palmsFwd / palmsN < 0.2, `the palms to the front ${palmsFwd} of ${palmsN} times`);
  assert.ok(out > 0.1, `an elbow only ${(out * 100).toFixed(1)} cm out from its shoulder`);
  assert.ok(over > 0.1, `held up, the lower hand only ${(over * 100).toFixed(0)} cm over the head`);
  assert.ok(billGap > 0.02, `a hand ${(billGap * 100).toFixed(1)} cm from the cap's bill`);
});

test('motion: the trunk eases back from a reach no faster than the action asks (extra.easeBack)', () => {
  // (a stick picked up off the ground ahead standing: the trunk bends to it; carried, the trunk comes back up)
  const stk = { pose: { pos: [0.05, 0.02, 0.5], quat: qframe([1, 0, 0], [0, 1, 0]) }, length: 0.3, diameter: 0.02, type: 'stick' };
  const acts = [
    { t0: 0, t1: 1.8, kind: 'pick', target: { pieces: ['stk'], hand: 'R', hold: 'one-hand' } },
    { t0: 1.8, t1: 5, kind: 'wait', target: {} },
  ];
  const fastest = easeBack => {
    const P = createPerformer(rig, { actions: acts, objects: { stk }, start: { pos: [0, 0], facing: [0, 1] }, seed: 4, idle: false });
    let last = null, top = 0;
    P.run({ t0: 0, t1: 5, fps: 30, extraAt: t => (t > 1.8 ? { easeBack } : {}), onFrame: (t, pose, info) => {
      const n = info.world.pos[R.neck.find(i => i >= 0)];
      if (last && t > 1.85) top = Math.max(top, dist(n, last));
      last = n;
    } });
    return top;
  };
  const brisk = fastest(1), slow = fastest(0.2);
  assert.ok(brisk > 0.01, `the trunk came back up by at most ${(brisk * 100).toFixed(1)} cm a frame at the body's own pace`);
  assert.ok(slow < brisk * 0.4, `asked to ease back at 0.2 rad/s, the neck still moved ${(slow * 100).toFixed(1)} cm a frame (${(brisk * 100).toFixed(1)} at the body's pace)`);
});
