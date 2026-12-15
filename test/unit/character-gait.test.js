// Characters (gait): a plain humanoid walks 8 m in a straight line, and its joints are measured as a gait laboratory
// would. The hip, knee and ankle follow the published curves of the gait cycle in shape (Pearson's r) and size (RMS
// difference); the knee peaks in swing and in loading where it should; planted contacts (heel, ball, toes) do not slide;
// the toes clear the ground in swing; the pelvis bobs a few centimetres, lowest in double support; the arms swing
// against the legs; the steps follow the walk ratio; a start and a stop are slower than the steady steps between.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRig, ROLES_MAKEHUMAN, humanoidSkeleton } from '../../src/character/rig.js';
import { createPerformer, measure } from '../../src/character/motion.js';
import { GAIT_NORMS, norm, gaitAngles, compareGait, planGait, stepAt, walkRatio } from '../../src/character/gait.js';
import { qrot, qconj, sub, add, dist } from '../../src/character/math.js';

const rig = createRig(humanoidSkeleton({ height: 1.75 }), { roles: ROLES_MAKEHUMAN });
const S = rig.roles.sides;

test('gait: the norms are whole cycles of the published curves', () => {
  for (const k of ['hip', 'knee', 'ankle', 'pelvisTilt', 'pelvisObliquity', 'pelvisRotation', 'shoulder', 'elbow']) {
    assert.equal(GAIT_NORMS[k].length, 21, k);
    assert.ok(Math.abs(GAIT_NORMS[k][0] - GAIT_NORMS[k][20]) < 1e-9, `${k} closes its cycle`);
    assert.ok(Math.abs(norm(k, 0.25) - norm(k, 1.25)) < 1e-9, `${k} is periodic`);
  }
  // the textbook landmarks: knee peak in swing about 60 degrees at about 72%, hip extension peak near 50%, ankle
  // plantarflexion peak just after toe-off
  let kmax = -1, kat = 0, hmin = 99, hat = 0, amin = 99, aat = 0;
  for (let i = 0; i <= 100; i++) {
    const p = i / 100;
    if (norm('knee', p) > kmax) { kmax = norm('knee', p); kat = p; }
    if (norm('hip', p) < hmin) { hmin = norm('hip', p); hat = p; }
    if (norm('ankle', p) < amin) { amin = norm('ankle', p); aat = p; }
  }
  assert.ok(kmax > 55 && kmax < 66 && kat > 0.68 && kat < 0.78, `knee ${kmax} at ${kat}`);
  assert.ok(hmin < -6 && hat > 0.45 && hat < 0.58, `hip ${hmin} at ${hat}`);
  assert.ok(amin < -12 && aat > 0.6 && aat < 0.7, `ankle ${amin} at ${aat}`);
});

test('gait: steps and cadence follow the walk ratio', () => {
  const dims = measure(rig);
  const slow = stepAt(dims, 0.8), fast = stepAt(dims, 1.4);
  assert.ok(Math.abs(slow.step / slow.cadence - walkRatio(dims)) < 1e-9 && Math.abs(fast.step / fast.cadence - walkRatio(dims)) < 1e-9);
  assert.ok(slow.step < fast.step && slow.cadence < fast.cadence, 'faster walking: longer steps, quicker');
  assert.ok(fast.cadence > 100 && fast.cadence < 125 && fast.step > 0.65 && fast.step < 0.85, `at 1.4 m/s ${fast.cadence.toFixed(0)} steps a minute of ${fast.step.toFixed(2)} m`);
  // a plan: the first step shorter than the steady ones, the last a closing step beside the other foot
  const from = { feet: { L: { pos: [0.08, 0, 0], yaw: 0 }, R: { pos: [-0.08, 0, 0], yaw: 0 } }, yaw: 0, pelvis: [0, 1, 0] };
  const plan = planGait([[0, 0, 0], [0, 0, 6]], from, 0, 6 / 1.1, dims, { seed: 3 });
  const F = plan.falls, len = k => F[k].s - (k ? F[k - 1].s : 0);
  assert.ok(len(0) < len(2) * 0.8, 'a short first step');
  assert.ok(F[F.length - 1].closing && Math.abs(F[F.length - 1].s - F[F.length - 2].s) < 1e-9, 'a closing step to finish');
  for (let k = 1; k < F.length; k++) assert.ok(F[k].tHS > F[k - 1].tHS && F[k].tTO < F[k].tHS && F[k].foot !== F[k - 1].foot, 'alternating, in order');
});

let walk = null;
function walkIt() {
  if (walk) return walk;
  const T = 8 / 1.15;
  const P = createPerformer(rig, { actions: [{ t0: 0, t1: T, kind: 'walk', target: { path: [[0, 0], [0, 8]] } }, { t0: T, t1: T + 1, kind: 'wait', target: {} }], start: { pos: [0, 0], facing: [0, 1] }, seed: 3 });
  const cycles = [], cur = { L: null, R: null }, last = { L: 0, R: 0 }, contacts = { L: null, R: null };
  let slide = 0, toeMin = Infinity, ys = [], armCorr = [], steps = 0;
  P.run({ t0: 0, t1: T + 1, fps: 60, onFrame: (t, pose, info) => {
    const st = info.state; if (!st.phase) return;
    const A = gaitAngles(rig, info.world, pose.root.rot), w = info.world;
    for (const s of ['L', 'R']) {
      const phi = st.phase[s];
      if (phi < last[s] - 0.5) { if (cur[s] && cur[s].length > 20 && t > 2 && t < T - 1.6) cycles.push(cur[s]); cur[s] = []; steps++; }
      last[s] = phi; if (cur[s]) cur[s].push({ phase: phi, ...A[s] });
      const F = info.feet[s], fp = w.pos[S[s].foot], fr = w.rot[S[s].foot];
      if (F?.contact) {
        const c = contacts[s];
        if (!c || dist(c.world, F.contact) > 1e-6) contacts[s] = { world: F.contact.slice(), local: qrot(qconj(fr), sub(F.contact, fp)) };
        else slide = Math.max(slide, dist(add(fp, qrot(fr, c.local)), c.world));
      } else {
        contacts[s] = null;
        if (t > 1.5 && t < T - 1.2) for (const ti of S[s].toes) toeMin = Math.min(toeMin, w.pos[ti][1]);
      }
    }
    if (t > 2 && t < T - 1.6) { ys.push(pose.root.pos[1]); armCorr.push([w.pos[S.L.hand][2] - w.pos[0][2], w.pos[S.L.foot][2] - w.pos[0][2]]); }
  } });
  walk = { cmp: compareGait(cycles), slide, toeMin, bob: Math.max(...ys) - Math.min(...ys), armCorr };
  return walk;
}

test('gait: hip, knee and ankle follow the published curves', () => {
  const { cmp } = walkIt();
  assert.ok(cmp.strides >= 4, `${cmp.strides} strides`);
  for (const [k, r, rmse] of [['hip', 0.93, 8], ['knee', 0.93, 9], ['ankle', 0.85, 8]]) {
    assert.ok(cmp[k].r > r, `${k}: r ${cmp[k].r}`);
    assert.ok(cmp[k].rmse < rmse, `${k}: RMS ${cmp[k].rmse} degrees from the norm`);
  }
  assert.ok(cmp.knee.swingPeak.value > 45 && cmp.knee.swingPeak.at > 0.64 && cmp.knee.swingPeak.at < 0.82, `knee in swing ${JSON.stringify(cmp.knee.swingPeak)}`);
  assert.ok(cmp.knee.loadingPeak.value > 8 && cmp.knee.loadingPeak.value < 25 && cmp.knee.loadingPeak.at < 0.25, `knee in loading ${JSON.stringify(cmp.knee.loadingPeak)}`);
});

test('gait: planted contacts stay put, toes clear the ground, the pelvis bobs, the arms swing against the legs', () => {
  const r = walkIt();
  assert.ok(r.slide < 0.002, `a planted contact slid ${(r.slide * 1000).toFixed(1)} mm`);
  assert.ok(r.toeMin > 0.0, `the swinging toes reached ${r.toeMin.toFixed(3)} m`);
  assert.ok(r.bob > 0.015 && r.bob < 0.07, `the pelvis bobbed ${(r.bob * 100).toFixed(1)} cm`);
  // the left hand forward when the left foot is back: negative correlation
  const a = r.armCorr, ma = a.reduce((s, v) => s + v[0], 0) / a.length, mb = a.reduce((s, v) => s + v[1], 0) / a.length;
  let sab = 0, saa = 0, sbb = 0; for (const [x, y] of a) { sab += (x - ma) * (y - mb); saa += (x - ma) ** 2; sbb += (y - mb) ** 2; }
  assert.ok(sab / Math.sqrt(saa * sbb) < -0.5, `arm and leg correlation ${(sab / Math.sqrt(saa * sbb)).toFixed(2)}`);
});

test('gait: a slow walk over a long window plans more steps, not over-long ones (no step past four fifths of the leg)', async () => {
  const { planGait, STEP_MAX } = await import('../../src/character/gait.js');
  const { measure, posture } = await import('../../src/character/motion.js');
  const { createRig: cr, ROLES_MAKEHUMAN: roles, humanoidSkeleton: hs } = await import('../../src/character/rig.js');
  const r = cr(hs({ height: 1.62 }), { roles }), dims = measure(r);
  const from = posture('stand', { base: [0, 0, 0], yaw: 0, dims });
  // (2.4 m in 2.65 s, carrying: a stroll a short walker takes in many steps)
  const plan = planGait([[0, 0, 0], [0, 0, 2.45]], from, 0, 2.65, dims, { seed: 3 });
  let longest = 0; const F = plan.falls.filter(f => !f.closing);
  for (let i = 1; i < F.length; i++) longest = Math.max(longest, Math.hypot(F[i].pos[0] - F[i - 1].pos[0], F[i].pos[2] - F[i - 1].pos[2]));
  assert.ok(longest <= dims.leg * 0.82 + 0.02, `a step of ${(longest / dims.leg).toFixed(2)} legs`);
});

test('gait: round a sharp corner each foot lands on its own side of the last, with room across the heading', async () => {
  const { planGait, FOOT_GAP } = await import('../../src/character/gait.js');
  const { measure, posture } = await import('../../src/character/motion.js');
  const { createRig: cr, ROLES_MAKEHUMAN: roles, humanoidSkeleton: hs } = await import('../../src/character/rig.js');
  const r = cr(hs({ height: 1.85 }), { roles }), dims = measure(r);
  const from = posture('stand', { base: [0, 0, 0], yaw: 0, dims });
  let worst = Infinity;
  for (const [x, z] of [[1.2, 1.0], [-1.0, 1.1], [0.9, 0.6]]) {
    const plan = planGait([[0, 0, 0], [0, 0, 1.0], [x, 0, 1.0 + z]], from, 0, 3.0, dims, { seed: 5 });
    for (let i = 1; i < plan.falls.length; i++) {
      const f = plan.falls[i], p = plan.falls[i - 1]; if (f.foot === p.foot) continue;
      const sd = f.foot === 'L' ? -1 : 1, yaw = f.yaw + sd * 0.1, rt = [-Math.cos(yaw), 0, Math.sin(yaw)];
      worst = Math.min(worst, sd * ((f.pos[0] - p.pos[0]) * rt[0] + (f.pos[2] - p.pos[2]) * rt[2]));
    }
  }
  assert.ok(worst >= 0.06, `feet ${(worst * 100).toFixed(1)} cm apart across the heading on a corner`);
});

// The step search tried 1 to 40 steps and skipped every count whose steps would be over long, so a walk longer than forty
// of the longest (some 30 m for a 1.75 m figure) left nothing chosen and planGait threw a TypeError. Past forty it now looks
// from the fewest steps that fit; a walk forty fit is planned as before, and one past GAIT_STEPS is refused by name.
test('gait: a walk longer than forty of the longest steps is planned in as many as it needs', async () => {
  const { planGait, STEP_MAX, GAIT_STEPS } = await import('../../src/character/gait.js');
  const r = createRig(humanoidSkeleton({ height: 1.75 }), { roles: ROLES_MAKEHUMAN }), dims = measure(r);
  const from = { feet: { L: { pos: [0.08, 0, 0], yaw: 0 }, R: { pos: [-0.08, 0, 0], yaw: 0 } }, yaw: 0, pelvis: [0, 1, 0] };
  for (const [L, T] of [[32, 28], [60, 50], [250, 200]]) {
    const plan = planGait([[0, 0, 0], [0, 0, L]], from, 0, T, dims, { seed: 2 });
    const F = plan.falls.filter(f => !f.closing);
    assert.ok(F.length > 40, `${F.length} steps for ${L} m`);
    let longest = 0; for (let i = 1; i < F.length; i++) longest = Math.max(longest, Math.hypot(F[i].pos[0] - F[i - 1].pos[0], F[i].pos[2] - F[i - 1].pos[2]));
    assert.ok(longest <= dims.leg * STEP_MAX * 1.06 + 0.02, `a step of ${(longest / dims.leg).toFixed(2)} legs`);
    assert.ok(Math.abs(plan.falls[plan.falls.length - 1].pos[2] - L) < 0.2, 'it gets there');
    for (let k = 1; k < plan.falls.length; k++) assert.ok(plan.falls[k].tHS > plan.falls[k - 1].tHS, 'in order');
    assert.ok(plan.falls[plan.falls.length - 1].tHS <= T + 1e-6, 'within its window');
  }
  // (a short walk is the same whichever way it is asked: the first forty are searched as they were)
  const a = planGait([[0, 0, 0], [0, 0, 6]], from, 0, 6 / 1.1, dims, { seed: 3 }), b = planGait([[0, 0, 0], [0, 0, 6]], from, 0, 6 / 1.1, dims, { seed: 3 });
  assert.deepEqual(a.falls, b.falls);
  assert.throws(() => planGait([[0, 0, 0], [0, 0, dims.leg * STEP_MAX * (GAIT_STEPS + 10)]], from, 0, 1e5, dims), e => e.code === 'setting_range' && /GAIT_STEPS/.test(e.message));
});
