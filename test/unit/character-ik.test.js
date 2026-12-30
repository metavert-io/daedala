// Characters (rig, ik, hand): on a plain humanoid skeleton with MakeHuman's bone names, the joints' anatomical signs come
// out right (a knee bends the foot back, an elbow brings the wrist toward the shoulder); the two-bone limb solve puts a
// hand exactly on every reachable target, turned as asked, with every joint inside its limits; the legs reach planted
// feet; the look puts the eyes' gaze on the point; a power grip closes the fingers onto a cylinder of any radius until
// they touch it and no further; damped least squares finds a known minimum.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRig, ROLES_MAKEHUMAN, humanoidSkeleton, restPose, fk, tailOf, limitExcess, fromAngles, jointAngles, localQuats, skinMatrices } from '../../src/character/rig.js';
import { solveLimb, lookAt, solveDLS, setChain } from '../../src/character/ik.js';
import { gripPose, gripContact, gripOffset, handFrame, turnInPalm, palmPoint } from '../../src/character/hand.js';
import { qaxis, qrot, qangle, qmul, sub, dist, dot, normalize, length } from '../../src/character/math.js';

const rig = createRig(humanoidSkeleton({ height: 1.75 }), { roles: ROLES_MAKEHUMAN });
const S = rig.roles.sides;
// a deterministic random
let seed = 12345; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

test('rig: forward kinematics of the rest pose puts every bone at its head; skinning is the identity at rest', () => {
  const w = fk(rig, restPose(rig));
  for (let i = 0; i < rig.count; i++) assert.ok(dist(w.pos[i], rig.bones[i].head) < 1e-9, rig.bones[i].name);
  const M = skinMatrices(rig, w);
  for (let i = 0; i < rig.count; i++) for (let k = 0; k < 16; k++) assert.ok(Math.abs(M[i * 16 + k] - (k % 5 === 0 ? 1 : 0)) < 1e-9);
  // local quaternions rebuild the same world rotations (what a three.js skeleton holds)
  const lq = localQuats(rig, restPose(rig));
  assert.equal(lq.length, rig.count);
});

test('rig: anatomical signs: flexion bends a knee back, an elbow toward the shoulder, a finger toward the palm', () => {
  const bend = (i, deg) => { const p = restPose(rig); p.d[i] = fromAngles(rig, i, { flex: deg * Math.PI / 180 }); return fk(rig, p); };
  const w0 = fk(rig, restPose(rig));
  const knee = S.L.shin, w1 = bend(knee, 60);
  assert.ok(tailOf(rig, w1, knee)[2] < tailOf(rig, w0, knee)[2] - 0.1, 'the foot goes back');
  const elbow = S.R.forearm, w2 = bend(elbow, 90);
  assert.ok(dist(tailOf(rig, w2, elbow), w0.pos[S.R.upperarm]) < dist(tailOf(rig, w0, elbow), w0.pos[S.R.upperarm]) - 0.05, 'the forearm comes toward the shoulder');
  for (const s of ['L', 'R']) {
    const f = S[s].fingers.middle[1], w3 = bend(f, 70);
    assert.ok(dot(sub(tailOf(rig, w3, f), tailOf(rig, w0, f)), rig.palm[s]) > 0.005, `${s} finger curls toward the palm`);
  }
  // (and a joint's angles read back what made them, within its limits)
  const q = fromAngles(rig, S.L.thigh, { flex: 0.6, abd: 0.2, twist: -0.3 }), a = jointAngles(rig, S.L.thigh, q);
  assert.ok(Math.abs(a.flex - 0.6) < 1e-6 && Math.abs(a.abd - 0.2) < 1e-6 && Math.abs(a.twist + 0.3) < 1e-6, JSON.stringify(a));
});

test('ik: a hand reaches every reachable target within a millimetre, turned as asked, inside its joints\' limits', () => {
  let n = 0, worst = 0, worstRot = 0, worstLimit = 0;
  for (let k = 0; k < 300; k++) {
    const side = k % 2 ? 'L' : 'R', sg = side === 'L' ? 1 : -1, pose = restPose(rig);
    // targets in front of and beside the body, from the hips to above the head, 0.25 to 0.6 m from the shoulder
    const sh = fk(rig, pose).pos[S[side].upperarm];
    // (within 95% of the arm's full reach: the elbow cannot lock straight)
    const w0 = fk(rig, pose), reach = dist(w0.pos[S[side].upperarm], w0.pos[S[side].forearm]) + dist(w0.pos[S[side].forearm], w0.pos[S[side].hand]);
    const dir = normalize([sg * (0.2 + rnd() * 0.8), -0.9 + rnd() * 1.6, 0.1 + rnd() * 1.0]), r = 0.22 + rnd() * (reach * 0.95 - 0.22);
    const T = [sh[0] + dir[0] * r, sh[1] + dir[1] * r, sh[2] + dir[2] * r];
    // the hand turned up to 25 degrees from how it lies on its forearm there (well within the wrist's and the forearm's
    // range)
    const probe = restPose(rig); solveLimb(rig, probe, side, 'arm', { pos: T, pole: [sg * 0.6, -1, -0.3] });
    const rot = qmul(qaxis([rnd() - 0.5, rnd() - 0.5, rnd() - 0.5], rnd() * 0.44), fk(rig, probe).rot[S[side].hand]);
    const res = solveLimb(rig, pose, side, 'arm', { pos: T, rot, pole: [sg * 0.6, -1, -0.3] });
    n++; worst = Math.max(worst, res.error);
    for (const i of [S[side].upperarm, S[side].forearm, S[side].forearmTwist, S[side].hand]) worstLimit = Math.max(worstLimit, limitExcess(rig, i, pose.d[i]));
    worstRot = Math.max(worstRot, qangle(res.world.rot[S[side].hand], rot));
  }
  assert.ok(worst < 0.001, `the worst miss ${worst.toFixed(4)} m over ${n} targets`);
  assert.ok(worstLimit < 1e-6, `a joint past its limits by ${worstLimit} rad`);
  assert.ok(worstRot < 0.035, `a hand turned ${(worstRot * 57.3).toFixed(1)} degrees off what was asked`);
});

test('ik: legs put the feet exactly on planted targets with the pelvis lowered, knees forward', () => {
  let worst = 0;
  for (let k = 0; k < 100; k++) {
    const pose = restPose(rig); pose.root.pos = [0, 0.78 + rnd() * 0.15, rnd() * 0.1];
    for (const side of ['L', 'R']) {
      const sg = side === 'L' ? 1 : -1, T = [sg * (0.08 + rnd() * 0.08), 0.08, -0.15 + rnd() * 0.35];
      const r = solveLimb(rig, pose, side, 'leg', { pos: T, rot: fk(rig, restPose(rig)).rot[S[side].foot], pole: [0, 0, 1] });
      worst = Math.max(worst, r.error);
      const w = r.world;
      assert.ok(w.pos[S[side].shin][2] > Math.min(w.pos[S[side].thigh][2], T[2]) - 0.02, 'the knee points forward');
    }
  }
  assert.ok(worst < 0.001, `the worst foot miss ${worst.toFixed(4)} m`);
});

test('ik: looking at a point turns the head and puts both eyes\' gaze on it', () => {
  for (const T of [[1, 1.6, 2], [-1.2, 1.2, 1], [0.3, 2.5, 1.5], [0, 0.3, 1.2], [0.8, 1.5, 0.4]]) {
    const pose = restPose(rig); lookAt(rig, pose, T);
    const w = fk(rig, pose);
    for (const s of ['L', 'R']) {
      const e = rig.roles.eye[s], g = qrot(w.rot[e], [0, 1, 0]), want = normalize(sub(T, w.pos[e]));
      const err = Math.acos(Math.min(1, dot(g, want))) * 180 / Math.PI;
      assert.ok(err < 1.5, `eye ${s} off by ${err.toFixed(2)} degrees looking at ${T}`);
    }
    for (const i of [...rig.roles.neck, rig.roles.head]) assert.ok(limitExcess(rig, i, pose.d[i]) < 1e-6);
  }
});

test('ik: a bend spread over the spine stays within each vertebra\'s limits; damped least squares finds a minimum', () => {
  const pose = restPose(rig), left = setChain(rig, pose, rig.roles.spine, { flex: 2.5, twist: 0.3 }).left;
  for (const i of rig.roles.spine) assert.ok(limitExcess(rig, i, pose.d[i]) < 1e-9);
  assert.ok(left.flex > 0, 'more than the spine can take is left over');
  const x = solveDLS([0, 0], v => [v[0] - 3, (v[1] + 1) * 2, (v[0] + v[1] - 2) * 0.1], { iters: 30 });
  assert.ok(Math.abs(x[0] - 3) < 0.05 && Math.abs(x[1] + 1) < 0.05, `${x}`);
});

test('hand: a power grip closes every finger onto the cylinder until it touches it, for thin and thick things', () => {
  for (const s of ['L', 'R']) {
    const F = handFrame(rig, s);
    assert.ok(length(F.palm) > 0.99 && Math.abs(dot(F.palm, F.along)) < 0.2);
    for (const radius of [0.005, 0.012, 0.025, 0.045]) {
      const g = gripPose(rig, s, { kind: 'power', radius }), c = gripContact(rig, s, g, { radius });
      // a finger is about 9 mm in radius round its bones: touching, its bones' tips lie 5 to 14 mm off the surface
      for (const d of c.tips) assert.ok(d > 0.004 && d < 0.02, `${s} r ${radius}: a fingertip ${(d * 1000).toFixed(1)} mm off`);
      assert.ok(c.minAll > 0.004, `${s} r ${radius}: a finger inside the object (${(c.minAll * 1000).toFixed(1)} mm)`);
    }
    // a pinch holds a thing between the thumb's and the index finger's tips
    const off = gripOffset(rig, s, { kind: 'pinch' });
    assert.ok(off.pos.every(Number.isFinite));
  }
});

test('hand: a handle held diagonally across the palm (oblique): turned about the palm\'s normal, its index end toward the fingers, about where the palm holds it', () => {
  const D = Math.PI / 180;
  for (const s of ['L', 'R']) {
    const F = handFrame(rig, s), radius = 0.012;
    for (const deg of [25, 40]) {
      const off = gripOffset(rig, s, { kind: 'power', radius, oblique: deg * D }), Y = qrot(off.rot, [0, 1, 0]);
      // (the axis in the palm's plane, `deg` off the knuckles' line, its index end nearer the fingers than the line's)
      assert.ok(Math.abs(Math.acos(Math.min(1, dot(Y, F.across))) / D - deg) < 0.5, `${s} ${deg}: ${(Math.acos(Math.min(1, dot(Y, F.across))) / D).toFixed(1)} degrees off the knuckles`);
      assert.ok(Math.abs(dot(Y, F.palm)) < 1e-6 && dot(Y, F.along) > dot(F.across, F.along) + 0.2, `${s} ${deg}: not turned toward the fingers in the palm's plane`);
      // (a hold along the knuckles turned in the palm by as much lies the same way)
      const turned = turnInPalm(rig, s, gripOffset(rig, s, { kind: 'power', radius }), deg * D);
      assert.ok(dot(qrot(turned.rot, [0, 1, 0]), Y) > 1 - 1e-9, `${s} ${deg}: turnInPalm and the oblique grip disagree`);
      // (turned about the point of it the palm holds: that point, the handle's nearest the palm's point, is on it still)
      const base = gripOffset(rig, s, { kind: 'power', radius }), bx = qrot(base.rot, [0, 1, 0]), gp = base.pos.map((v, i) => v + bx[i] * dot(sub(palmPoint(rig, s), base.pos), bx));
      const v = sub(gp, turned.pos), k = dot(v, Y);
      assert.ok(length(sub(v, [Y[0] * k, Y[1] * k, Y[2] * k])) < 1e-9, `${s} ${deg}: turned off the point the palm holds`);
    }
  }
});

test('hand: an open hand lies flat: the fingers not spread past their rest and all but straight', () => {
  for (const s of ['L', 'R']) {
    const F = rig.roles.sides[s].fingers, names = Object.keys(F).filter(f => f !== 'thumb' && F[f]?.length);
    const tips = grip => {
      const p = restPose(rig); if (grip) for (const [i, q] of grip) p.d[i] = q;
      const w = fk(rig, p);
      return Object.fromEntries(names.map(f => [f, { tip: tailOf(rig, w, F[f][F[f].length - 1]), base: w.pos[F[f][0]] }]));
    };
    const rest = tips(null), open = tips(gripPose(rig, s, { kind: 'open' }));
    const spread = T => dist(T[names[0]].tip, T[names[names.length - 1]].tip);
    assert.ok(spread(open) <= spread(rest) + 3e-3, `${s}: fingertips ${(spread(open) * 1000).toFixed(0)} mm apart, ${(spread(rest) * 1000).toFixed(0)} at rest`);
    for (const f of names) {
      const k = dist(open[f].tip, open[f].base) / dist(rest[f].tip, rest[f].base);
      assert.ok(k > 0.93, `${s} ${f}: curled to ${(k * 100).toFixed(0)}% of its straight length`);
    }
  }
});

test('hand: loose, or open and beside: the fingers side by side, the thumb along the index finger; loose, each bent most at its middle joint, the more the nearer the little finger', () => {
  // (how far a point lies from a finger's line: across the hand (`ax`), or in all)
  const names = ['index', 'middle', 'ring', 'little'], off = (p, line, ax) => { let near = null; line.slice(1).forEach((b, i) => { const a = line[i], v = sub(b, a), u = Math.min(1, Math.max(0, dot(sub(p, a), v) / dot(v, v))), d = sub(p, a.map((x, k) => x + u * v[k])); if (!near || length(d) < length(near)) near = d; }); return ax ? Math.abs(dot(near, ax)) : length(near); };
  for (const s of ['L', 'R']) {
    const F = S[s].fingers, lines = grip => { const p = restPose(rig); for (const [i, q] of grip) p.d[i] = q; const w = fk(rig, p); return { ax: qrot(w.rot[S[s].hand], handFrame(rig, s).across), ...Object.fromEntries([...names, 'thumb'].map(f => [f, [...F[f].map(b => w.pos[b]), tailOf(rig, w, F[f].at(-1))]])) }; };
    // (each finger's middle joint, last joint and tip from the finger before, and the thumb's tip from the index finger, in knuckles' spacings)
    const apart = J => { const gap = names.slice(1).reduce((q, f, k) => q + dist(J[f][0], J[names[k]][0]), 0) / 3; return { by: names.slice(1).flatMap((f, k) => [1, 2, 3].map(j => off(J[f][j], J[names[k]], J.ax) / gap)), thumb: off(J.thumb.at(-1), J.index) / gap }; };
    for (const o of [{ kind: 'loose' }, { kind: 'open', beside: true }]) {
      const grip = gripPose(rig, s, o), A = apart(lines(grip)); assert.ok(Math.min(...A.by) > 0.7 && Math.max(...A.by) < 1, `${s} ${o.kind}: ${Math.min(...A.by).toFixed(2)} to ${Math.max(...A.by).toFixed(2)} of a knuckle's spacing apart`); assert.ok(A.thumb < 1.5, `${s} ${o.kind}: the thumb's tip ${A.thumb.toFixed(2)} spacings off the index finger`);
      for (const [i, q] of grip) assert.ok(limitExcess(rig, i, q) < 1e-6, `${s} ${o.kind}: ${rig.bones[i].name} past its limits`);
    }
    const was = apart(lines(gripPose(rig, s, { kind: 'relaxed' }))); assert.ok(Math.max(...was.by) > 1, 'a relaxed hand\'s fingers lie as close: no test of anything');
    const loose = gripPose(rig, s, { kind: 'loose' }), bend = names.map(f => F[f].map(b => jointAngles(rig, b, loose.get(b)).flex * 180 / Math.PI));
    bend.forEach((b, k) => { assert.ok(b[1] > b[0] && b[1] > b[2] && b[0] > 10 && b[2] > 5, `${s} ${names[k]}: ${b.map(v => v.toFixed(0))}`); if (k) assert.ok(b[1] > bend[k - 1][1]); });
  }
});

test('ik: damped least squares holds a variable at its bound when the step would push it out, and solves the rest', async () => {
  const { solveDLS } = await import('../../src/character/ik.js');
  // (a stiff valley x0 = x1 and a wish x0 + x1 = 4, with x1 at most 0.5: the bound's answer is x0 = 53.5/101)
  const r = x => [10 * (x[0] - x[1]), x[0] + x[1] - 4];
  const x = solveDLS([0.3, 0.5], r, { iters: 4, lo: [-10, -10], hi: [10, 0.5] });
  assert.ok(Math.abs(x[1] - 0.5) < 1e-9 && Math.abs(x[0] - 53.5 / 101) < 0.01, `stalled at ${x.map(v => v.toFixed(3))}`);
});
