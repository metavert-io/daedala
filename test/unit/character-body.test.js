// Characters (collide, seat, idle, hazard): the body's capsules and its centre of mass; sitting down in a chair and
// getting up again with the weight kept over the feet; idle life as seeded functions of time; and the heat-aware tools
// (a hazard grid, the far-end grip, a release from outside the hot zone, an exposure against limits).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRig, ROLES_MAKEHUMAN, humanoidSkeleton, fk, restPose, localQuats } from '../../src/character/rig.js';
import { createPerformer } from '../../src/character/motion.js';
import { bodyCapsules, posed, penetrations, segSeg, massCentre, supportHull, insideHull, clipPenetration, worldFromLocal, radiusToward, pairDepth } from '../../src/character/collide.js';
import { chairOf, SEAT_OFF, SEAT_ON_LATE } from '../../src/character/seat.js';
import { breathAt, swayAt, idlePlan, idleAt, FIDGETS } from '../../src/character/idle.js';
import { hazardGrid, farEndGrip, safeRelease, exposure, tossArc, tossTime, GRAVITY } from '../../src/character/hazard.js';
import { clipRecorder, packClip, unpackClip, createSampler } from '../../src/character/clip.js';
import { qaxis, qframe, qrot, qconj, dist, add, sub, scale, normalize, lerp } from '../../src/character/math.js';

const rig = createRig(humanoidSkeleton({ height: 1.75 }), { roles: ROLES_MAKEHUMAN });
const S = rig.roles.sides;

test('collide: segment distances, capsules clear in the rest pose, an arm through the trunk found', () => {
  // two skew segments a known distance apart
  const q = segSeg([0, 0, 0], [1, 0, 0], [0.5, 1, -1], [0.5, 1, 1]);
  assert.ok(Math.abs(q.d - 1) < 1e-12 && Math.abs(q.s - 0.5) < 1e-12 && Math.abs(q.t - 0.5) < 1e-12);
  const C = bodyCapsules(rig);
  assert.ok(C.caps.length >= 19 && C.pairs.length > 100);
  const w = fk(rig, restPose(rig));
  assert.equal(penetrations(C, w, { limit: 0.002 }).length, 0, JSON.stringify(penetrations(C, w, { limit: 0.002 }).map(p => [p.a, p.b, p.depth])));
  // the left forearm swung in across the belly
  const pose = restPose(rig), ua = S.L.upperarm;
  pose.d[ua] = qaxis([0, 0, 1], 1.2); pose.d[S.L.forearm] = qaxis([1, 0, 0], -1.4);
  const hits = penetrations(C, fk(rig, pose), { limit: 0.005 }).map(p => `${p.a}|${p.b}`);
  assert.ok(hits.some(h => /(abdomen|chest|pelvis).*(forearmL|handL)|(forearmL|handL).*(abdomen|chest|pelvis)/.test(h)), hits.join(' '));
});

test('collide: worn things and hair on their bones: tested against the arms only, hair hanging straight down', () => {
  const head = rig.roles.head;
  const C = bodyCapsules(rig, { extra: [
    { name: 'brim0', bone: head, a: [0.16, 0.12, 0], b: [0, 0.12, 0.16], r: 0.01 },
    { name: 'ponytail', bone: rig.bones[head].name, a: [0, 0.1, -0.1], hang: 0.2, r: 0.025 },
  ] });
  const i = C.index.get('ponytail'), j = C.index.get('brim0');
  assert.ok(i != null && j != null, 'both added');
  const paired = k => new Set(C.pairs.filter(([x, y]) => x === k || y === k).map(([x, y]) => C.caps[x === k ? y : x].name));
  const P = paired(i);
  assert.ok(P.has('handL') && P.has('forearmR'), 'against the arms');
  assert.ok(!P.has('head') && !P.has('neck') && !P.has('chestL') && !P.has('brim0'), 'never the head, the neck, the trunk or each other');
  const W = fk(rig, restPose(rig)), pc = posed(C, W).find(c => c.name === 'ponytail');
  assert.ok(Math.abs(pc.a[1] - pc.b[1] - 0.2) < 1e-9 && Math.abs(pc.a[0] - pc.b[0]) < 1e-9 && Math.abs(pc.a[2] - pc.b[2]) < 1e-9, 'hangs 0.2 m straight down');
  assert.equal(penetrations(C, W).filter(p => [p.a, p.b].includes('ponytail') || [p.a, p.b].includes('brim0')).length, 0, 'clear in the rest pose');
  // (hanging down and back from the face's forward: rest forward +z, so the end is behind and below)
  const C2 = bodyCapsules(rig, { extra: [{ name: 'tail', bone: head, a: [0, 0.1, -0.1], hang: 0.27, back: 0.35, fwd: [0, 0, 1], r: 0.03 }] });
  const t2 = posed(C2, W).find(c => c.name === 'tail'), d = [t2.b[0] - t2.a[0], t2.b[1] - t2.a[1], t2.b[2] - t2.a[2]];
  assert.ok(Math.abs(Math.hypot(...d) - 0.27) < 1e-9 && d[1] < -0.25, 'its length, mostly down');
});

test('collide: a worn thing with its far end carried by another bone (a ponytail from the head to the upper back)', () => {
  const head = rig.roles.head, back = rig.roles.spine[rig.roles.spine.length - 1], W = fk(rig, restPose(rig));
  // (the end 4 cm behind the upper spine bone's origin, in its rest frame; the tie 10 cm up the head, 9 cm behind)
  const C = bodyCapsules(rig, { extra: [{ name: 'ponytail', bone: head, a: [0, 0.1, -0.09], b: { bone: rig.bones[back].name, at: [0, 0.02, -0.04] }, r: 0.03, group: 'hair' }] });
  const i = C.index.get('ponytail'), c = C.caps[i];
  assert.equal(c.a.bone, head); assert.equal(c.b.bone, back);
  // (each end where its own bone's rest frame puts it)
  const pc = posed(C, W)[i], at = (b, p) => qrot(W.rot[b], p).map((v, k) => v + W.pos[b][k]);
  assert.ok(dist(pc.a, at(head, [0, 0.1, -0.09])) < 1e-9 && dist(pc.b, at(back, [0, 0.02, -0.04])) < 1e-9, 'the tie on the head, the end on the back');
  // (each end goes with its own bone: the head bowed, the tie moves and the end on the back does not)
  const pose = restPose(rig); pose.d[head] = qaxis([1, 0, 0], 0.6);
  const W2 = fk(rig, pose), p2 = posed(C, W2)[i];
  assert.ok(dist(p2.b, pc.b) < 1e-9, 'the end stays with the back');
  assert.ok(dist(p2.a, pc.a) > 0.02, 'the tie goes with the head');
  // (the spine bent: the end goes with it)
  const pose3 = restPose(rig); pose3.d[back] = qaxis([1, 0, 0], 0.5);
  assert.ok(dist(posed(C, fk(rig, pose3))[i].b, pc.b) > 0.005, 'the end goes with the back');
  // (tested against the arms and legs only, as every worn thing)
  const P = new Set(C.pairs.filter(([x, y]) => x === i || y === i).map(([x, y]) => C.caps[x === i ? y : x].name));
  assert.ok(P.has('handL') && P.has('upperarmR') && !P.has('chestL') && !P.has('neck') && !P.has('head'));
  // (an end on a bone the rig does not have: left out)
  assert.equal(bodyCapsules(rig, { extra: [{ name: 'x', bone: head, a: [0, 0, 0], b: { bone: 'nope', at: [0, 0, 0] }, r: 0.02 }] }).index.get('x'), undefined);
});

test('collide: the centre of mass (Winter) and the support', () => {
  const w = fk(rig, restPose(rig)), c = massCentre(rig, w);
  // standing at rest: midway between the feet, a little over half the height (about 0.55 of it)
  assert.ok(Math.abs(c[0]) < 0.005, `sideways ${c[0]}`);
  assert.ok(c[1] / 1.75 > 0.5 && c[1] / 1.75 < 0.6, `height ${(c[1] / 1.75).toFixed(3)} of the body's`);
  const hull = supportHull([[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1], [0.5, 0, 0.5]]);
  assert.equal(hull.length, 4);
  assert.ok(Math.abs(insideHull(hull, [0.5, 0, 0.5]) - 0.5) < 1e-12 && Math.abs(insideHull(hull, [1.5, 0, 0.5]) + 0.5) < 1e-12);
});

test('collide: a baked clip checked between frames', () => {
  // an arm swung through the trunk over a second, recorded and played back: found, with when
  const rec = clipRecorder(rig.count, 30, 0), C = bodyCapsules(rig);
  for (let k = 0; k <= 30; k++) {
    const pose = restPose(rig); pose.d[S.L.upperarm] = qaxis([0, 0, 1], 1.3 * k / 30); pose.d[S.L.forearm] = qaxis([1, 0, 0], -1.4 * k / 30);
    const lq = localQuats(rig, pose), f = new Float32Array(rig.count * 4); lq.forEach((q, i) => f.set(q, i * 4)); rec.push(f, pose.root.pos);
  }
  const P = packClip(rec.finish()), clip = unpackClip(P.header, n => Object.fromEntries(P.arrays)[n]), sm = createSampler(clip);
  const r = clipPenetration(rig, C, (t, q, rt) => sm.sample(t, q, rt), { t0: 0, t1: 1, step: 1 / 30, limit: 0.005 });
  assert.ok(r.overLimit > 0 && r.worst[0].t > 0.3, JSON.stringify(r.worst[0]));
  // and the playback's world matches forward kinematics
  const q = new Float32Array(rig.count * 4), rt = new Float32Array(3); sm.sample(0, q, rt);
  const w0 = worldFromLocal(rig, q, rt), w1 = fk(rig, restPose(rig));
  for (let i = 0; i < rig.count; i++) assert.ok(dist(w0.pos[i], w1.pos[i]) < 2e-3);
});

test('seat: into a chair and out of it, the weight over the feet while the seat does not carry it', () => {
  const at = [0, 0.44, 0], chair = { at, facing: [0, 1], armrest: { out: 0.3, up: 0.2, fwd: 0.08 } };
  const P = createPerformer(rig, { actions: [
    { t0: 0, t1: 0.6, kind: 'turn', target: { facing: [0, 1] } },
    { t0: 0.6, t1: 2.1, kind: 'sit', target: { at, facing: [0, 1], seat: 'c', armrest: chair.armrest } },
    { t0: 2.1, t1: 4.1, kind: 'sit', target: {} },
    { t0: 4.1, t1: 5.7, kind: 'stand', target: { from: 'sit' } },
  ], start: { pos: [0, 0.42], facing: [0, -1] }, seed: 4 });
  let worst = Infinity, phases = [], seatOff = null, contact = null, lean = 0, sitLean = 0, headDown = 0, stepped = null, settled = null, lastY = null, vPeak = 0, vLate = 0;
  P.run({ t0: 0, t1: 5.7, fps: 30, onFrame: (t, pose, info) => {
    const a = info.seg.a.kind, st = info.state;
    // (standing up: the trunk, from the pelvis to the neck, leans forward from upright no further than about 50 degrees;
    // sitting down, about as far: the same trunk paths both ways)
    const p = info.world.pos[rig.roles.pelvis], n = info.world.pos[rig.roles.neck[0] >= 0 ? rig.roles.neck[0] : rig.roles.head], d = [n[0] - p[0], n[1] - p[1], n[2] - p[2]], ang = Math.acos(d[1] / Math.hypot(...d)) * 180 / Math.PI;
    if (a === 'stand') lean = Math.max(lean, ang);
    if (t < 4.1 && st.phase === 'lowering') sitLean = Math.max(sitLean, ang);
    // (and the head nearly level, still in space (Mourey et al. 1998): its forward no further down than 20 degrees)
    if (t < 4.1 && st.phase === 'lowering') { const hb = rig.roles.head, f = qrot(info.world.rot[hb], qrot(qconj(rig.bones[hb].restRot), [0, 0, 1])); headDown = Math.max(headDown, -Math.asin(Math.max(-1, Math.min(1, f[1]))) * 180 / Math.PI); }
    // (sitting down: from the first step back to settled in the chair, and the hips' speed down: at most, and over the
    // last tenth of a second before the seat)
    if (st.phase === 'step back' && stepped == null) stepped = t;
    if (t < 4.1 && st.phase === 'seated' && settled == null) settled = t;
    if (lastY != null && t < 4.1 && st.phase === 'lowering') { const v = (lastY - p[1]) * 30; vPeak = Math.max(vPeak, v); if (t > 0.6 + SEAT_ON_LATE * 1.5 - 0.1) vLate = Math.max(vLate, v); }
    lastY = p[1];
    if (st.phase && phases[phases.length - 1] !== st.phase) phases.push(st.phase);
    if (a === 'stand' && !st.seated && seatOff == null) seatOff = (t - 4.1) / 1.6;
    if (a === 'sit' && info.seg.chair && st.seated && contact == null) contact = (t - 0.6) / 1.5;
    if (((a === 'sit' && info.seg.chair) || a === 'stand') && !st.seated) {
      const pts = []; for (const s of ['L', 'R']) if (info.feet[s]?.planted !== false) { const f = info.world.pos[S[s].foot]; pts.push([f[0] - 0.06, 0, f[2] - 0.06], [f[0] + 0.06, 0, f[2] - 0.06], [f[0] - 0.06, 0, f[2] + 0.16], [f[0] + 0.06, 0, f[2] + 0.16]); }
      if (info.seg.useArms) for (const g of Object.values(chairOf(chair).grips)) pts.push(g);
      worst = Math.min(worst, insideHull(supportHull(pts), massCentre(rig, info.world)));
    }
  } });
  assert.deepEqual(phases.filter(p => ['step back', 'lowering', 'settling back', 'seated', 'flexion', 'momentum transfer', 'extension', 'stabilisation'].includes(p)),
    ['step back', 'lowering', 'settling back', 'seated', 'flexion', 'momentum transfer', 'extension', 'stabilisation']);
  // (with the wait after it seated, the seat is taken at the end of the sit's window and the settling runs on into the wait)
  assert.ok(Math.abs(seatOff - SEAT_OFF) < 0.05 && Math.abs(contact - SEAT_ON_LATE) < 0.05, `seat off at ${seatOff}, taken at ${contact}`);
  // (sitting down at a person's pace: 2 to 3 s from standing to settled (Kralj et al. 1990; Ashford and De Souza 2000), the
  // hips going down no faster than walking pace and slowing to the seat (Mourey et al. 1998))
  assert.ok(settled - stepped >= 2 && settled - stepped <= 3, `sat down in ${(settled - stepped).toFixed(2)} s`);
  assert.ok(vPeak < 0.8 && vLate < 0.4 * vPeak, `the hips went down at ${vPeak.toFixed(2)} m/s at most, ${vLate.toFixed(2)} m/s just before the seat`);
  assert.ok(sitLean < 50, `sitting down, the trunk leaned ${sitLean.toFixed(0)} degrees from upright (folded over)`);
  assert.ok(headDown < 20, `sitting down, the head bowed ${headDown.toFixed(0)} degrees`);
  assert.ok(worst > -0.03, `the centre of mass ${(-worst * 100).toFixed(1)} cm outside the support`);
  assert.ok(lean < 50, `standing up, the trunk leaned ${lean.toFixed(0)} degrees from upright (folded over)`);
});

test('seat: backing into a chair with one foot nearly there already, that foot turns where it stands and the other steps: the hips never swing from one foot to the other', () => {
  const at = [0, 0.44, 0], chair = { at, facing: [0, 1], armrest: { out: 0.3, up: 0.2, fwd: 0.08 } };
  // (standing with the back half turned to the chair, the left foot 4 cm from where it will be, the right 18 cm)
  const P = createPerformer(rig, { actions: [
    { t0: 0, t1: 0.5, kind: 'wait', target: {} },
    { t0: 0.5, t1: 2.0, kind: 'sit', target: { at, facing: [0, 1], seat: 'c', armrest: chair.armrest } },
    { t0: 2.0, t1: 4.0, kind: 'sit', target: {} },
  ], start: { pos: [0.05, 0.42], facing: [0.7, 0.7] }, seed: 4 });
  const lifts = { L: 0, R: 0 }, wasDown = { L: true, R: true };
  let fastest = 0, last = null, worst = Infinity, landed = null;
  P.run({ t0: 0, t1: 4, fps: 30, onFrame: (t, pose, info) => {
    if (info.seg.a.kind !== 'sit' || !info.seg.chair) return;
    let up = false;
    for (const h of ['L', 'R']) { const down = info.feet[h]?.planted !== false; if (wasDown[h] && !down) lifts[h]++; if (!wasDown[h] && down) landed = t; wasDown[h] = down; up ||= !down; }
    // (the hips across the chair's facing, frame to frame, from the step's lift to a fifth of a second after it lands:
    // crossing from one foot to the other they swung 20 cm across in a tenth of a second)
    const p = info.world.pos[rig.roles.pelvis];
    if (last && (up || (landed != null && t - landed < 0.2))) fastest = Math.max(fastest, Math.abs(p[0] - last[0]) * 30);
    last = p.slice();
    if (!info.state.seated) { const pts = []; for (const s of ['L', 'R']) if (info.feet[s]?.planted !== false) { const f = info.world.pos[S[s].foot]; pts.push([f[0] - 0.06, 0, f[2] - 0.06], [f[0] + 0.06, 0, f[2] - 0.06], [f[0] - 0.06, 0, f[2] + 0.16], [f[0] + 0.06, 0, f[2] + 0.16]); } worst = Math.min(worst, insideHull(supportHull(pts), massCentre(rig, info.world))); }
  } });
  assert.ok(lifts.L + lifts.R === 1, `the feet lifted ${lifts.L} and ${lifts.R} times (one step back, the other foot turning where it stands)`);
  assert.ok(fastest < 0.6, `the hips moved across at ${fastest.toFixed(2)} m/s while stepping`);
  assert.ok(worst > -0.03, `the centre of mass ${(-worst * 100).toFixed(1)} cm outside the support`);
});

test('idle: breathing at a rest rate, a sway, fidgets that vary and never repeat back to back, all functions of t', () => {
  // count breaths over two minutes
  let n = 0, prev = breathAt(0, 5).phase;
  for (let t = 0.05; t <= 120; t += 0.05) { const p = breathAt(t, 5).phase; if (p < prev - 0.5) n++; prev = p; }
  assert.ok(n / 2 >= 11 && n / 2 <= 17, `${n / 2} breaths a minute`);
  assert.deepEqual(breathAt(37.3, 5), breathAt(37.3, 5));
  assert.ok(breathAt(10, 5, { effort: 1 }).rate > breathAt(10, 5).rate * 1.5, 'quicker with effort');
  const sw = swayAt(12.5, 2, 'stand'); assert.ok(Math.abs(sw.dx) < 0.02 && Math.abs(sw.roll) < 0.03);
  const plan = idlePlan(100, 400, 9, { posture: 'sit', warmth: 0.8 });
  assert.ok(plan.upper.length >= 6 && plan.legs.length >= 1, `${plan.upper.length} fidgets, ${plan.legs.length} leg changes`);
  for (const tr of ['upper', 'legs']) for (let i = 1; i < plan[tr].length; i++) {
    assert.notEqual(plan[tr][i].kind, plan[tr][i - 1].kind, 'never the same kind twice running');
    assert.ok(plan[tr][i].t0 > plan[tr][i - 1].t1, 'one after another');
  }
  for (const e of plan.upper) assert.ok(FIDGETS[e.kind].postures.includes('sit') && e.t0 >= 100 && e.t1 <= 400);
  assert.ok(new Set(plan.upper.map(e => e.kind)).size >= 4, 'several kinds');
  const e = plan.upper[0], mid = idleAt(plan, (e.t0 + e.t1) / 2).upper, edge = idleAt(plan, e.t0 + 0.05).upper;
  assert.equal(mid.kind, e.kind); assert.ok(mid.w > 0.99 && edge.w < 0.1, 'eased in');
  assert.deepEqual(idlePlan(100, 400, 9, { posture: 'sit', warmth: 0.8 }), plan, 'the same seed, the same plan');
});

test('idle: standing a while, the weight goes from one foot to the other again and again', () => {
  for (const seed of [3, 7, 11, 693]) {
    const plan = idlePlan(10, 100, seed, { posture: 'stand' }), W = plan.weight;
    // (90 s: whatever the lengths and the pauses, at least three shifts; it was one, and then still)
    assert.ok(W.length >= 3, `seed ${seed}: ${W.length} shifts of the weight in 90 s`);
    for (let i = 1; i < W.length; i++) {
      assert.notEqual(W[i].side, W[i - 1].side, `seed ${seed}: onto the other foot each time`);
      assert.ok(W[i].t0 > W[i - 1].t1, 'one after another');
    }
  }
});

test('hazard: a grid sampled and extrapolated, the far end held, a release outside the hot zone, an exposure', () => {
  // a field linear in x inside the grid: trilinear is exact there; beyond it, 1/d^2 from the centre
  const dims = [5, 4, 5], min = [-1, 0, -1], max = [1, 1, 1], n = 5 * 4 * 5, values = new Float32Array(n * 2);
  for (let f = 0; f < 2; f++) for (let j = 0; j < 4; j++) for (let k = 0; k < 5; k++) for (let i = 0; i < 5; i++) values[f * n + (j * 5 + k) * 5 + i] = (f ? 20 : 10) + 4 * (-1 + i * 0.5);
  const at = hazardGrid({ dims, min, max, every: 10, values, centre: [0, 0, 0] });
  assert.ok(Math.abs(at([0.3, 0.5, 0.2], 0) - (10 + 1.2)) < 1e-5 && Math.abs(at([0.3, 0.5, 0.2], 5) - (15 + 1.2)) < 1e-5);
  assert.ok(Math.abs(at([2, 0, 0], 0) - (10 + 4) * 0.25) < 1e-5, 'twice as far as the grid edge: a quarter');
  // a stick from the middle outward: held by its outer end
  const pose = { pos: [0.2, 0.1, 0], quat: qframe([1, 0, 0], [0, 1, 0]) }, hot = p => 100 / (0.05 + p[0] * p[0] + p[2] * p[2]);
  const g = farEndGrip(pose, 0.4, hot, 0, { centre: [0, 0, 0] });
  assert.ok(g.along > 0.1, `held at ${g.along}`);
  const r = safeRelease(pose, { along: g.along, at: hot, t: 0, limit: 120, centre: [0, 0, 0], max: 1 });
  const grip = [r.pose.pos[0] + g.along, r.pose.pos[1], r.pose.pos[2]];
  assert.ok(hot(grip) <= 120 && hot([grip[0] - 0.03, 0, 0]) > 120 * 0.97, `let go at ${hot(grip).toFixed(1)}`);
  // a known exposure: 5 kW/m^2 for 10 s then nothing: the dose is 5^(4/3) * 10, the 5 s average 5
  const sam = []; for (let t = 0; t <= 20.0001; t += 0.01) sam.push([t, t <= 10 ? 5 : 0]);
  const e = exposure(sam, { peak: 4, peakFor: 1, sustained: 3, window: 5 });
  assert.ok(Math.abs(e.dose - Math.pow(5, 4 / 3) * 10) < 0.1, `dose ${e.dose}`);
  assert.ok(Math.abs(e.sustainedMax - 5) < 0.05 && Math.abs(e.longestOverPeak - 10) < 0.02 && !e.ok);
});

test('hazard: a far field blended in past the grid, continuous and falling with distance at every time', () => {
  // a near field twice a point source's at the grid's edge (a tall flame up close), blended into the point source
  const dims = [5, 4, 5], min = [-0.6, 0, -0.6], max = [0.6, 1, 0.6], n = 100, values = new Float32Array(n * 3);
  const Q = [60, 150, 90], ps = (t, d) => 0.35 * Q[Math.min(2, Math.round(t / 10))] / (4 * Math.PI * d * d);
  for (let f = 0; f < 3; f++) for (let j = 0; j < 4; j++) for (let k = 0; k < 5; k++) for (let i = 0; i < 5; i++) {
    const x = -0.6 + i * 0.3, z = -0.6 + k * 0.3, y = j / 3, d = Math.max(0.15, Math.hypot(x, y - 0.15, z)); values[f * n + (j * 5 + k) * 5 + i] = 2 * ps(f * 10, d);
  }
  const at = hazardGrid({ dims, min, max, every: 10, values, centre: [0, 0.15, 0], far: (p, t, d) => ps(Math.round(t / 10) * 10, d), farFrom: 0.6, farBy: 1.2 });
  for (const t of [0, 10, 20]) {
    let prev = Infinity;
    for (let d = 0.6; d <= 2.0; d += 0.01) {
      const v = at([d, 0.15, 0], t);
      assert.ok(v <= prev + 1e-9, `rises at ${d.toFixed(2)} m, t ${t}`);
      if (d > 0.6 && d < 1.25) assert.ok(prev - v < prev * 0.06, `a jump at ${d.toFixed(2)} m`);
      prev = v;
    }
    assert.ok(Math.abs(at([1.5, 0.15, 0], t) - ps(t, 1.5)) < 1e-9, 'the point source past 1.2 m');
  }
});

test('collide: a limb by its section: a thigh whose flesh lies in front of its bone, a hand resting on its front', () => {
  // a mesh of the two thighs only (the rest keep their default radii): rings of vertices round each thigh bone, their
  // middle 4 cm in front of the bone, 7 cm across; the round capsule about the bone falls short of the front
  const W = fk(rig, restPose(rig)), P = [], SI = [], SW = [];
  for (const h of ['L', 'R']) {
    const a = W.pos[S[h].thigh], b = W.pos[S[h].shin], ax = normalize(sub(b, a)), e1 = normalize(sub([0, 0, 1], scale(ax, ax[2]))), e2 = [ax[1] * e1[2] - ax[2] * e1[1], ax[2] * e1[0] - ax[0] * e1[2], ax[0] * e1[1] - ax[1] * e1[0]];
    for (let i = 1; i < 20; i++) for (let k = 0; k < 24; k++) {
      const g = k / 24 * 2 * Math.PI, c = add(lerp(a, b, i / 20), scale(e1, 0.04));
      P.push(...add(c, add(scale(e1, 0.07 * Math.cos(g)), scale(e2, 0.07 * Math.sin(g))))); SI.push(S[h].thigh, 0, 0, 0); SW.push(1, 0, 0, 0);
    }
  }
  const round = bodyCapsules(rig, { fit: { positions: P, skinIndex: SI, skinWeight: SW } }), cut = bodyCapsules(rig, { fit: { positions: P, skinIndex: SI, skinWeight: SW }, sections: ['thigh'] });
  const w = fk(rig, restPose(rig)), th = posed(cut, w)[cut.index.get('thighL')], th0 = posed(round, w)[round.index.get('thighL')];
  const front = radiusToward(th, 0.5, [0, 0, 1]), back = radiusToward(th, 0.5, [0, 0, -1]);
  // (the outer layer's distance that way: 11 cm in front, 3 cm behind; the round fit sits between)
  assert.ok(Math.abs(front - 0.11) < 0.012 && Math.abs(back - 0.03) < 0.012, `front ${front.toFixed(3)}, back ${back.toFixed(3)}`);
  assert.ok(th0.r < front - 0.02 && radiusToward(th0, 0.5, [0, 0, 1]) === th0.r, 'the round capsule falls short of the front');
  // the section turns with the thigh: raised to sitting (the hip bent 90 degrees), its front faces up
  const pose = restPose(rig); pose.d[S.L.thigh] = qaxis([1, 0, 0], -Math.PI / 2);
  const ws = fk(rig, pose), ts = posed(cut, ws)[cut.index.get('thighL')];
  assert.ok(Math.abs(radiusToward(ts, 0.5, [0, 1, 0]) - front) < 0.01, `seated, the front faces up: ${radiusToward(ts, 0.5, [0, 1, 0]).toFixed(3)}`);
  // a hand (a capsule) laid on the round capsule's top: through the section's front by centimetres, and found where an arm
  // meets a leg; the round measure says it only touches
  const mid = lerp(ts.a, ts.b, 0.5), hand = { name: 'handL', group: 'arm', a: add(mid, [-0.04, th0.r + 0.024, 0]), b: add(mid, [0.04, th0.r + 0.024, 0]), r: 0.024 };
  const roundHit = pairDepth(hand, { ...ts, section: undefined }).depth, cutHit = pairDepth(hand, ts).depth;
  assert.ok(roundHit < 0.001 && cutHit > 0.02, `round ${roundHit.toFixed(3)}, by its section ${cutHit.toFixed(3)}`);
  // a trunk against the same thigh is measured round (sections only where an arm meets a leg)
  assert.ok(pairDepth({ ...hand, group: 'trunk' }, ts).depth < 0.001);
});

test('hazard: a toss is a free flight under gravity alone, landing exactly; a drop from rest falls for its own time', () => {
  const from = { pos: [0.9, 0.95, 0.3], rot: qframe(normalize([-1, -0.2, 0]), [0, 1, 0]) }, to = { pos: [0.05, 0.15, 0.02], quat: qframe(normalize([0.3, 0.6, 0.1]), [0, 1, 0]) };
  const T = 0.4, A = tossArc(from, to, T);
  assert.ok(dist(A.at(0).pos, from.pos) < 1e-12 && dist(A.at(T).pos, to.pos) < 1e-12, 'leaves from its release and lands on its place');
  const q = A.at(T).rot, d = Math.abs(q[0] * to.quat[0] + q[1] * to.quat[1] + q[2] * to.quat[2] + q[3] * to.quat[3]);
  assert.ok(d > 1 - 1e-9, 'lying as it will lie');
  // the acceleration from the second difference: g straight down; the velocity at the start the release velocity
  const h = 1e-3;
  for (const tau of [0.05, 0.2, 0.35]) {
    const acc = [0, 1, 2].map(i => (A.at(tau + h).pos[i] - 2 * A.at(tau).pos[i] + A.at(tau - h).pos[i]) / (h * h));
    assert.ok(Math.abs(acc[0]) < 1e-4 && Math.abs(acc[2]) < 1e-4 && Math.abs(acc[1] + GRAVITY) < 1e-4, `acceleration ${acc.map(v => v.toFixed(4))}`);
  }
  const v = [0, 1, 2].map(i => (A.at(h).pos[i] - A.at(0).pos[i]) / h);
  assert.ok(dist(v, A.v0) < 0.01, 'leaves at its release velocity');
  // the arc's height over the straight line, g T^2 / 8, at the middle of the flight; the turn steady
  const chord = lerp(from.pos, to.pos, 0.5);
  assert.ok(Math.abs(A.at(T / 2).pos[1] - chord[1] - GRAVITY * T * T / 8) < 1e-9 && Math.abs(A.apex - GRAVITY * T * T / 8) < 1e-12);
  const ang = (a, b) => 2 * Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3])));
  assert.ok(Math.abs(ang(A.at(0).rot, A.at(T / 4).rot) - ang(A.at(T / 2).rot, A.at(3 * T / 4).rot)) < 1e-6, 'a steady turn');
  // let go from rest 12 cm straight over its place: it falls for sqrt(2 h / g), leaving the hand at rest
  const over = { pos: [to.pos[0], to.pos[1] + 0.12, to.pos[2]], rot: to.quat }, Td = tossTime(over, to);
  assert.ok(Math.abs(Td - Math.sqrt(2 * 0.12 / GRAVITY)) < 1e-12 && Math.hypot(...tossArc(over, to, Td).v0) < 1e-9);
  assert.throws(() => tossArc(from, to, 0));
});
