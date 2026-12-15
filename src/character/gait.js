// Walking as people walk, for a humanoid rig (daedala/character/rig): driven by the joint-angle curves of the gait cycle
// that gait laboratories publish for healthy adults (hip, knee and ankle in the sagittal plane, the pelvis's tilt,
// obliquity and rotation, the arm's swing), not by hand-tuned sines. Plain JavaScript, browser-safe, deterministic.
//
// The plan (planGait) lays footsteps along a path with a step length and cadence from the walk ratio (step length over
// cadence, nearly constant across speeds for a person), a shorter first step from standstill after the anticipatory
// shift of weight onto the standing foot, shorter steps as the walker slows, and a closing step that brings the feet
// together; each step a little different (seeded). gaitAt(plan, t) then gives the body's state:
//   - a planted foot rolls over the heel, lies flat, rises onto the ball and pushes off its toes (heel, ankle and forefoot
//     rockers), its contact point never sliding; its pitch comes from the curves;
//   - a swinging foot follows the path the curves' hip and knee give it, bent through swing, its toes clearing the
//     ground, landing heel first exactly on its footstep;
//   - the pelvis goes forward along the path, lowest in double support and highest over the standing foot (the height
//     at which the standing knee bends as the curves say: about 15 degrees as the weight comes on, nearly straight in
//     midstance), sways over the standing foot, tilts, drops on the swinging side and turns with the stepping leg; the
//     thorax turns against it; the arms swing with the opposite leg, the elbows relaxed.
//
//   GAIT_NORMS                                  the curves (degrees, 0..100% of the cycle from heel strike, 5% steps)
//   norm(name, phase) -> degrees                periodic cubic interpolation of a curve
//   planGait(path, from, t0, t1, dims, { seed, ground, side, stanceSide }) -> plan
//   gaitAt(plan, t) -> state                    { base, yaw, pelvis, pelvisPitch, pelvisRoll, pelvisYaw, spine,
//                                                 neckFlex, feet: { L, R: { pos, yaw, ankle, rot, planted, contact,
//                                                 toeBend } }, arms: { L, R: { flex, elbow, abd } }, phase: { L, R } }
//   gaitAngles(rig, world, rootRot) -> { L, R: { hip, knee, ankle } }   sagittal angles (degrees) as a lab measures them
//   compareGait(cycles) -> { hip, knee, ankle: { r, rmse, peaks } }      a walk's mean curves against the norms
import { add, sub, scale, dot, cross, normalize, length, dist, lerp, clamp, smooth, smoother, qmul, qaxis, qrot, yawQ, qnorm, qconj } from './math.js';
import { fk, restPose } from './rig.js';
import { fail } from '../errors.js';

const D2R = Math.PI / 180;
const hash = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };

// Means of adult walking at a self-selected speed (about 1.3 m/s), read from the published normative curves (Perry and
// Burnfield, Gait Analysis, 2010; Winter, Biomechanics and Motor Control of Human Movement, 2009; Kadaba et al., J Orthop
// Res 1990), to within about 3 degrees. Sagittal angles: hip flexion (thigh to pelvis), knee flexion, ankle dorsiflexion;
// the pelvis: anterior tilt (about its standing tilt), obliquity (this side up), rotation (this side forward); the arm:
// shoulder flexion (forward) and elbow flexion. Toe-off at 62%.
export const GAIT_NORMS = {
  source: 'approximate means read from Perry & Burnfield 2010, Winter 2009, Kadaba et al. 1990 (adults, self-selected speed)',
  speed: 1.3, toeOff: 0.62, step: 5,
  hip: [30, 29, 26, 22, 18, 13, 8, 3, -2, -6, -9, -8, -2, 7, 15, 22, 28, 32, 33, 31, 30],
  knee: [5, 12, 17, 18, 16, 12, 8, 5, 4, 6, 11, 21, 35, 49, 59, 61, 55, 41, 24, 9, 5],
  ankle: [0, -5, -4, 0, 3, 5, 7, 8, 10, 10, 7, -1, -13, -16, -10, -4, -1, 1, 1, 0, 0],
  pelvisTilt: [2.0, 1.4, 0.6, 0.0, -0.2, 0.0, 0.6, 1.4, 2.0, 2.2, 2.0, 1.4, 0.6, 0.0, -0.2, 0.0, 0.6, 1.4, 2.0, 2.2, 2.0],
  pelvisObliquity: [2.5, 3.8, 4.5, 4.6, 4.0, 3.0, 1.8, 0.8, 0.0, -0.6, -2.0, -3.6, -4.5, -4.6, -4.0, -3.0, -1.8, -0.8, 0.0, 0.8, 2.5],
  pelvisRotation: [3.9, 4.0, 3.6, 2.9, 1.9, 0.8, -0.5, -1.7, -2.7, -3.5, -3.9, -4.0, -3.6, -2.9, -1.9, -0.8, 0.5, 1.7, 2.7, 3.5, 3.9],
  shoulder: [-21.3, -22, -21.3, -19.3, -16.2, -12.3, -8, -3.7, 0.2, 3.3, 5.3, 6, 5.3, 3.3, 0.2, -3.7, -8, -12.3, -16.2, -19.3, -21.3],
  elbow: [13.9, 12.5, 12, 12.5, 13.9, 16.1, 18.9, 22, 25.1, 27.9, 30.1, 31.5, 32, 31.5, 30.1, 27.9, 25.1, 22, 18.9, 16.1, 13.9],
};
// a curve at a phase (periodic Catmull-Rom over its 20 intervals)
export function norm(name, phase) {
  const c = GAIT_NORMS[name], n = c.length - 1, x = (((phase % 1) + 1) % 1) * n, i = Math.floor(x), u = x - i;
  const at = k => c[((k % n) + n) % n];
  const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
  return 0.5 * ((2 * p1) + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u * u + (-p0 + 3 * p1 - 3 * p2 + p3) * u * u * u);
}
const NORM_TO = GAIT_NORMS.toeOff;
// the pelvis's forward tilt in standing that the hip angle is measured from (the thigh's angle from vertical is the hip
// flexion less this)
const TILT0 = 9;
// how far the toes bend up before the foot rolls onto their tips (degrees)
const TOE_MAX = 32;

const fwdOf = yaw => [Math.sin(yaw), 0, Math.cos(yaw)];
const rightOf = yaw => [-Math.cos(yaw), 0, Math.sin(yaw)];
const angDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
const lerpAng = (a, b, t) => a + angDiff(b, a) * t;

// a person's walk ratio (step length over cadence, m per step/min): about 0.0068 for a man with a 0.92 m leg, nearly
// the same at every speed (Sekiya and Nagasaki 1998); step length and cadence at a speed follow from it
// the longest step a walk plans, as a fraction of the leg (hip to ankle)
export const STEP_MAX = 0.82;
// the least room across the heading between one footfall and the next (m)
export const FOOT_GAP = 0.07;
// the most steps one walk plans (16,384 of the longest step: some ten kilometres)
export const GAIT_STEPS = 1 << 14;
export function walkRatio(dims) { return 0.0068 * dims.leg / 0.92; }
export function stepAt(dims, speed) { const C = Math.sqrt(Math.max(0.05, speed) * 60 / walkRatio(dims)); return { cadence: C, step: walkRatio(dims) * C, time: 60 / C }; }

// ---------------------------------------------------------------------------------------------- the plan
export function planGait(path0, from, t0, t1, dims, { seed = 1, ground = () => 0, side = null, stanceSide = null } = {}) {
  // (a path's corners cut twice (Chaikin), as a walker rounds them: the ends kept)
  let path = path0;
  for (let it = 0; it < 2 && path.length > 2; it++) {
    const out = [path[0]];
    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i], b = path[i + 1], q = [a[0] * 0.75 + b[0] * 0.25, 0, a[2] * 0.75 + b[2] * 0.25], r = [a[0] * 0.25 + b[0] * 0.75, 0, a[2] * 0.25 + b[2] * 0.75];
      if (i > 0) out.push(q); if (i < path.length - 2) out.push(r);
    }
    out.push(path[path.length - 1]); path = out.map(p => [p[0], ground(p[0], p[2]), p[2]]);
  }
  const segL = path.slice(1).map((p, i) => Math.hypot(p[0] - path[i][0], p[2] - path[i][2])), L = Math.max(1e-4, segL.reduce((a, b) => a + b, 0));
  const at = s => {
    let acc = 0;
    for (let i = 0; i < segL.length; i++) {
      if (s <= acc + segL[i] || i === segL.length - 1) { const u = clamp((s - acc) / (segL[i] || 1), 0, 1), a = path[i], b = path[i + 1]; return { p: [a[0] + (b[0] - a[0]) * u, 0, a[2] + (b[2] - a[2]) * u], dir: normalize([b[0] - a[0], 0, b[2] - a[2]]) }; }
      acc += segL[i];
    }
    return { p: path[0].slice(), dir: [0, 0, 1] };
  };
  // the heading: the path's direction, its corners rounded over about a step
  const yawAtRaw = s => { const d = at(clamp(s, 0, L - 1e-4)).dir; return Math.atan2(d[0], d[2]); };
  // (rounded at the corners, the start and the end facing exactly along the first and last stretches)
  const yawAt = s => { const r = 0.25, a = yawAtRaw(s - r), b = yawAtRaw(s), c = yawAtRaw(s + r), k = smooth(Math.min(s, L - s) / 0.3); return b + k * (angDiff(a, b) + angDiff(c, b)) / 4; };
  const D = Math.max(0.2, t1 - t0);
  const wSide = side ?? dims.walkSide ?? dims.hipOff[0] * 0.62, sSide = stanceSide ?? dims.stanceSide ?? Math.abs(dims.hipOff[0]) * 0.95;
  // how many steps, how long: the walk ratio's step for the speed the window allows, a first step from standstill
  // shorter than the rest, the last progress step shorter again, then a closing step beside it
  const WR = walkRatio(dims), tAPA = 0.3, settle = 0.3;
  const prof = n => (n === 1 ? [1] : n === 2 ? [0.72, 1] : [0.68, 0.92, ...Array(n - 3).fill(1), 0.85]);
  let best = null;
  const consider = n => {
    const m = prof(n), sum = m.reduce((a, b) => a + b, 0), l = L / sum;
    // (no step longer than about four fifths of the leg: a longer one at a slow cadence leaves the trailing leg short of
    // its foot as it pushes off)
    if (l > dims.leg * STEP_MAX) return;
    const tau = clamp(60 * WR / Math.max(0.05, l), 0.42, 1.05), beta = 0.62, ds = (2 * beta - 1) * tau, sw = 2 * (1 - beta) * tau;
    const pred = tAPA + sw * m[0] ** 0.3 + tau * Math.max(0, n - 1) + ds + sw * 0.8 + settle;
    const cost = Math.abs(Math.log(pred / D)) + (l < 0.22 * dims.leg ? 2 : 0);
    if (!best || cost < best.cost) best = { n, l, tau, pred, cost };
  };
  for (let n = 1; n <= 40; n++) consider(n);
  // (a walk longer than forty of the longest steps: forty more counts from the fewest that fit (n - 0.55 steps' worth for
  // n of three or more); looked at only when none of the first forty fit, so a walk they fit is planned as before)
  if (!best) {
    const nMin = Math.max(41, Math.ceil(L / (dims.leg * STEP_MAX) + 0.55));
    if (!(nMin <= GAIT_STEPS)) fail('setting_range', `planGait: a walk of ${L.toFixed(1)} m takes more than GAIT_STEPS (${GAIT_STEPS}) steps of at most ${(dims.leg * STEP_MAX).toFixed(2)} m`, { hint: 'Split it into walks of a few kilometres at most.' });
    for (let n = nMin; n <= Math.min(GAIT_STEPS, nMin + 40); n++) consider(n);
  }
  if (!best) fail('setting_value', `planGait: no steps fit a walk of ${L} m for a leg of ${dims.leg} m`);
  const n = best.n, mult = prof(n).map((v, k) => (k > 0 && k < n - 1 ? v * (1 + 0.06 * (hash(seed * 31 + k) - 0.5)) : v));
  const sumM = mult.reduce((a, b) => a + b, 0), lens = mult.map(v => v * L / sumM);
  const k_ = D / best.pred;                        // the whole walk's timing stretched to its window
  const vAvg = L / D, beta = clamp(0.6 + 0.06 * clamp((1.3 - vAvg) / 0.8, 0, 1), 0.6, 0.67);
  const tau = best.tau * k_, ds = (2 * beta - 1) * tau, swing = 2 * (1 - beta) * tau;
  // the feet: which goes first (the one behind, or the one on the side the path turns away from)
  const dir0 = at(0).dir;
  const first = dot(sub(from.feet.L.pos, from.feet.R.pos), dir0) < -0.02 ? 'L' : dot(sub(from.feet.L.pos, from.feet.R.pos), dir0) > 0.02 ? 'R' : (hash(seed) < 0.5 ? 'R' : 'L');
  const other = first === 'L' ? 'R' : 'L';
  // footfalls: k = 1..n progress steps (alternating, first foot first), then the closing step
  const falls = [];
  let s = 0;
  for (let k = 1; k <= n + 1; k++) {
    const foot = k % 2 === 1 ? first : other;
    const closing = k === n + 1, last = k >= n;
    if (!closing) s += lens[k - 1];
    const sp = at(closing ? L : s), yaw = yawAt(closing || last ? L - 1e-3 : s), r = rightOf(yaw), sd = foot === 'L' ? -1 : 1;
    const off = last ? sSide : wSide;
    const p = add(sp.p, scale(r, sd * off));
    p[1] = ground(p[0], p[2]);
    // (on a turn, each foot lands on its own side of the one before it by at least FOOT_GAP, measured across the way the
    // walker is now heading: offsets taken across each footfall's own heading alone can bring the feet in line)
    const prev = falls[falls.length - 1];
    if (prev && prev.foot !== foot) { const sep = sd * ((p[0] - prev.pos[0]) * r[0] + (p[2] - prev.pos[2]) * r[2]); if (sep < FOOT_GAP) { const q = add(p, scale(r, sd * (FOOT_GAP - sep))); p[0] = q[0]; p[2] = q[2]; p[1] = ground(p[0], p[2]); } }
    falls.push({ k, foot, pos: p, yaw: yaw + sd * -0.1, s: closing ? L : s, closing });
  }
  // times: the first foot rises onto its ball and pushes off after the weight has gone onto the other (the anticipatory
  // shift); each next landing a step's time after the last; the closing step a short swing
  const tStart = t0;
  let tTO = t0 + tAPA * k_;
  for (let i = 0; i < falls.length; i++) {
    const f = falls[i];
    if (i === 0) { f.tTO = tTO; f.tHS = tTO + swing * (lens[0] / (best.l)) ** 0.3; }
    else if (f.closing) { f.tTO = falls[i - 1].tHS + ds; f.tHS = f.tTO + swing * 0.8; }
    else { f.tTO = falls[i - 1].tHS + ds; f.tHS = falls[i - 1].tHS + tau * (1 + 0.04 * (hash(seed * 17 + i) - 0.5)); }
  }
  // (stretched so the closing step lands a settle before the window's end)
  const endHS = falls[falls.length - 1].tHS, want = t1 - settle * k_;
  const st = (want - tStart) / Math.max(1e-3, endHS - tStart);
  for (const f of falls) { f.tTO = tStart + (f.tTO - tStart) * st; f.tHS = tStart + (f.tHS - tStart) * st; }
  // each swing: from where the foot was to its footfall
  const lastAt = { L: { pos: from.feet.L.pos.slice(), yaw: from.feet.L.yaw ?? from.yaw }, R: { pos: from.feet.R.pos.slice(), yaw: from.feet.R.yaw ?? from.yaw } };
  for (const f of falls) { f.from = lastAt[f.foot]; f.dist = Math.hypot(f.pos[0] - f.from.pos[0], f.pos[2] - f.from.pos[2]); lastAt[f.foot] = { pos: f.pos, yaw: f.yaw }; }
  const stepNorm = stepAt(dims, GAIT_NORMS.speed * Math.sqrt(dims.leg / 0.92)).step;
  for (const f of falls) f.amp = clamp(f.dist / (2 * stepNorm), 0.15, 1.2);
  // the pelvis along the path: at each landing a little ahead of the middle between the feet, eased in and out
  const keys = [[tStart, 0]];
  for (let i = 0; i < falls.length; i++) {
    const f = falls[i];
    if (f.closing) keys.push([f.tHS, L]);
    else { const back = i === 0 ? 0 : falls[i - 1].s; keys.push([f.tHS, Math.min(L, back + (i < 2 ? 0.47 : 0.55) * (f.s - back))]); }
  }
  keys.push([t1, L]);
  const sAt = monotone(keys);
  const vRel = vAvg / (GAIT_NORMS.speed * Math.sqrt(dims.leg / 0.92));
  const plan = {
    path, L, at, yawAt, sAt, falls, first, other, t0, t1, tau, ds, swing, beta, vAvg, vRel, dims, ground, seed, wSide, sSide,
    from, settle: settle * k_,
    latA: (0.02 + 0.012 * clamp(1 - vRel, 0, 1)) * dims.leg / 0.92,
    kS: clamp(0.45 + 0.55 * vRel, 0.45, 1.05), aA: clamp(0.55 + 0.45 * vRel, 0.55, 1.05), armA: clamp(0.35 + 0.65 * vRel, 0.35, 1.1),
  };
  plan.byFoot = { L: falls.filter(f => f.foot === 'L'), R: falls.filter(f => f.foot === 'R') };
  plan.end = { feet: { L: { ...lastAt.L }, R: { ...lastAt.R } }, base: [path[path.length - 1][0], ground(path[path.length - 1][0], path[path.length - 1][2]), path[path.length - 1][2]], yaw: yawAt(L - 1e-3) };
  return plan;
}
// a monotone cubic through [t, s] keys (Fritsch-Carlson), flat at both ends
function monotone(keys) {
  const n = keys.length, t = keys.map(k => k[0]), y = keys.map(k => k[1]), d = [], m = new Array(n).fill(0);
  for (let i = 0; i < n - 1; i++) d.push((y[i + 1] - y[i]) / Math.max(1e-6, t[i + 1] - t[i]));
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], h = Math.hypot(a, b);
    if (h > 3) { m[i] = 3 * a / h * d[i]; m[i + 1] = 3 * b / h * d[i]; }
  }
  return x => {
    if (x <= t[0]) return y[0]; if (x >= t[n - 1]) return y[n - 1];
    let i = 0; while (i < n - 2 && x > t[i + 1]) i++;
    const h = t[i + 1] - t[i], u = (x - t[i]) / h, u2 = u * u, u3 = u2 * u;
    return (2 * u3 - 3 * u2 + 1) * y[i] + (u3 - 2 * u2 + u) * h * m[i] + (-2 * u3 + 3 * u2) * y[i + 1] + (u3 - u2) * h * m[i + 1];
  };
}

// ---------------------------------------------------------------------------------------------- the curves, scaled
// a phase in the walk's own cycle (toe-off at beta) to the norms' (toe-off at 62%)
const toNorm = (phi, beta) => (phi < beta ? phi * NORM_TO / beta : NORM_TO + (phi - beta) * (1 - NORM_TO) / (1 - beta));
function kneeCurve(plan, phi, amp = 1) {
  const p = toNorm(phi, plan.beta), k0 = norm('knee', p);
  const kSw = clamp(0.55 + 0.45 * amp, 0.55, 1.05);
  const w = smooth((p - 0.45) / 0.2);
  return 4 + (k0 - 4) * (plan.kS * (1 - w) + kSw * w);
}
const HIP_MEAN = 11.5;
// a swinging leg's reach limits the hips' height over the first and the last CAP_EASE of its swing, from CAP_SLACK (m) over
// it to none at the lift-off and the landing, evenly (the hips come down into the landing over its last part)
const CAP_EASE = 0.6, CAP_SLACK = 0.08;
const hipCurve = (plan, phi, amp = 1) => HIP_MEAN + (norm('hip', toNorm(phi, plan.beta)) - HIP_MEAN) * amp;
const ankleCurve = (plan, phi) => norm('ankle', toNorm(phi, plan.beta)) * plan.aA;
// the foot's pitch over the ground (toes up +), degrees: the ankle's dorsiflexion less the shank's forward lean
function pitchCurve(plan, phi, amp = 1) {
  const thigh = hipCurve(plan, phi, amp) - TILT0, knee = kneeCurve(plan, phi, amp);
  return ankleCurve(plan, phi) - (knee - thigh);
}

// ---------------------------------------------------------------------------------------------- the state at t
// each foot's phase (0 heel strike .. beta toe-off .. 1 the next), how much it is walking (0 standing .. 1), its
// current swing (if any) and its last landing
function footPhase(plan, foot, t) {
  const list = plan.byFoot[foot], firstF = plan.falls[0], beta = plan.beta;
  if (!list.length) return { phi: 0.2, g: 0, stance: true, land: null };
  // before its first lift: standing; the first foot rises onto its ball toward its toe-off, the other rolls on from
  // flat over the first swing and into its own push-off
  if (t < list[0].tTO) {
    if (foot === plan.first) { const u = clamp((t - plan.t0) / (list[0].tTO - plan.t0), 0, 1); return { phi: 0.2 + (beta - 0.2) * smooth(u), g: smooth(u), stance: true, land: null }; }
    const a = firstF.tTO, b = firstF.tHS, c = list[0].tTO;
    if (t < a) return { phi: 0.2, g: smooth((t - plan.t0) / Math.max(1e-3, a - plan.t0)) * 0.6, stance: true, land: null };
    if (t < b) return { phi: 0.2 + 0.3 * (t - a) / (b - a), g: 1, stance: true, land: null };
    return { phi: 0.5 + (beta - 0.5) * (t - b) / Math.max(1e-3, c - b), g: 1, stance: true, land: null };
  }
  for (let i = 0; i < list.length; i++) {
    const f = list[i], nx = list[i + 1];
    if (t < f.tHS) return { phi: beta + (1 - beta) * (t - f.tTO) / (f.tHS - f.tTO), g: 1, stance: false, swing: f };
    if (!nx || t < nx.tTO) {
      if (nx) return { phi: beta * (t - f.tHS) / (nx.tTO - f.tHS), g: 1, stance: true, land: f };
      // its last landing: rolls onto the flat foot and stays
      const lastAll = plan.falls[plan.falls.length - 1];
      const tEnd = Math.max(f.tHS + 0.25, lastAll.tHS + 0.05);
      const u = clamp((t - f.tHS) / (tEnd - f.tHS), 0, 1);
      return { phi: 0.24 * u, g: 1 - smooth((t - lastAll.tHS) / Math.max(0.1, plan.t1 - lastAll.tHS)), stance: true, land: f, final: true };
    }
  }
  return { phi: 0.2, g: 0, stance: true, land: list[list.length - 1] };
}
// where the pelvis is along and across the path, and its turn
function pelvisXZ(plan, t) {
  const s = plan.sAt(t), sp = plan.at(s), yaw = plan.yawAt(s);
  // the sway over the standing foot: a half wave toward each standing foot between the middles of the double supports
  const F = plan.falls, mids = [plan.t0, ...F.slice(0, -1).map(f => f.tHS + plan.ds / 2), plan.t1];
  let lat = 0;
  for (let i = 0; i < mids.length - 1; i++) {
    if (t >= mids[i] && t < mids[i + 1]) {
      const stanceFoot = F[i] ? (F[i].foot === 'L' ? 'R' : 'L') : null;
      if (stanceFoot) { const u = (t - mids[i]) / (mids[i + 1] - mids[i]); lat = plan.latA * (stanceFoot === 'L' ? -1 : 1) * Math.sin(Math.PI * u) * (i === mids.length - 2 ? 0.7 : 1); }
      break;
    }
  }
  // (the hips, not the pelvis bone's head behind them, are what the steps are spaced about)
  const back = scale(fwdOf(yaw), -plan.dims.hipOff[2] * envelope(plan, t));
  return { s, p: add(add(sp.p, scale(rightOf(yaw), lat)), back), yaw, lat };
}
function envelope(plan, t) { return smooth((t - plan.t0) / 0.45) * (1 - smooth((t - (plan.t1 - 0.35)) / 0.35)); }

// a stance foot: its contact (heel, flat, ball) and the ankle over it, from its landing and the phase's pitch
function stanceFoot(plan, foot, ph, startFoot) {
  const dims = plan.dims, G = plan.ground;
  const land = ph.land ?? { pos: startFoot.pos, yaw: startFoot.yaw };
  const yaw = land.yaw, f = fwdOf(yaw);
  const heel = sub(land.pos, scale(f, dims.heelBack)), ball = add(land.pos, scale(f, dims.ballFwd));
  heel[1] = G(heel[0], heel[2]); ball[1] = G(ball[0], ball[2]);
  // the ground's own slope under the foot (toes up +)
  const slope = Math.atan2(ball[1] - heel[1], dims.heelBack + dims.ballFwd) / D2R;
  let p = pitchCurve(plan, ph.phi, land.amp ?? 1) * ph.g;
  // the rockers: on the heel while the toes are up (the first tenth), flat through midstance, then onto the ball
  if (ph.phi < 0.15) p = Math.max(0, p) * (1 - smooth((ph.phi - 0.1) / 0.05));
  else if (ph.phi < 0.3) p = Math.min(0, p) * smooth((ph.phi - 0.22) / 0.08);
  else p = Math.min(0, p);
  if (ph.final) p = Math.max(0, p) * (1 - smooth(ph.phi / 0.12));
  const pitch = (p + slope) * D2R;
  const yq = yawQ(yaw), Rp = qaxis([1, 0, 0], -pitch);
  let ankle, contact, toeBend = 0;
  if (p >= 0) { contact = heel; ankle = add(heel, qrot(yq, qrot(Rp, [0, dims.ankleH, dims.heelBack]))); }
  else if (p >= -TOE_MAX) { contact = ball; ankle = add(ball, qrot(yq, qrot(Rp, [0, dims.ankleH, -dims.ballFwd]))); toeBend = -p * D2R; }
  else {
    // the toe rocker: past the toes' bend the foot turns on the tips of its toes (the ball rising off the ground)
    const lt = Math.max(0.03, dims.toeFwd - dims.ballFwd), tip = add(ball, scale(f, lt)); tip[1] = G(tip[0], tip[2]);
    const pt = (p + TOE_MAX + slope) * D2R;
    const b2 = add(tip, qrot(yq, qrot(qaxis([1, 0, 0], -pt), [0, 0, -lt])));
    contact = tip; ankle = add(b2, qrot(yq, qrot(Rp, [0, dims.ankleH, -dims.ballFwd]))); toeBend = TOE_MAX * D2R;
  }
  const rot = qnorm(qmul(yq, qmul(Rp, dims.restFoot[foot])));
  return { pos: land.pos, yaw, ankle, rot, planted: true, contact, toeBend, pitch };
}
// the hips' height that gives the standing knees the curve's bend, weighted by how much each foot carries
function pelvisHeight(plan, t, rootXZ, rot, feetSt, ph = null) {
  const dims = plan.dims, l1 = dims.thigh, l2 = dims.shin;
  let ys = 0, ws = 0, cap = Infinity;
  // (a swinging foot's reach too, near its lift-off and its landing, eased in and out (CAP_EASE of the swing): counted
  // only once it stood, the leg's reach from the landing foot took the hips down 4 cm in the frame it landed)
  const dMaxAll = Math.sqrt(l1 * l1 + l2 * l2 + 2 * l1 * l2 * Math.cos(4.5 * D2R));
  for (const foot of ['L', 'R']) {
    const p = ph?.[foot]; if (!p || p.stance || !p.swing) continue;
    // (the most the hips' height can be at the lift-off and at the landing, the hip where the path has it then)
    const f = p.swing, w = clamp((t - f.tTO) / (f.tHS - f.tTO), 0, 1), ends = landing(plan, foot, f);
    for (const [A, tt, k] of [[ends.liftAnkle, f.tTO, clamp(w / CAP_EASE, 0, 1)], [ends.landAnkle, f.tHS, clamp((1 - w) / CAP_EASE, 0, 1)]]) {
      if (k >= 1) continue;
      const P = pelvisXZ(plan, tt), hipOff = qrot(yawQ(P.yaw), foot === 'L' ? dims.hipOff : [-dims.hipOff[0], dims.hipOff[1], dims.hipOff[2]]);
      const h = Math.hypot(P.p[0] + hipOff[0] - A[0], P.p[2] + hipOff[2] - A[2]), yMax = A[1] + Math.sqrt(Math.max(0, dMaxAll * dMaxAll - h * h)) - hipOff[1];
      cap = Math.min(cap, yMax + k * CAP_SLACK);
    }
  }
  for (const foot of ['L', 'R']) {
    const F = feetSt[foot]; if (!F || !F.stance) continue;
    const hipOff = qrot(rot, foot === 'L' ? dims.hipOff : [-dims.hipOff[0], dims.hipOff[1], dims.hipOff[2]]);
    const hip = add(rootXZ, hipOff), h = Math.hypot(hip[0] - F.ankle[0], hip[2] - F.ankle[2]);
    const k = (4 + (F.knee - 4) * F.g) * D2R, d = Math.sqrt(l1 * l1 + l2 * l2 + 2 * l1 * l2 * Math.cos(k));
    const y = F.ankle[1] + Math.sqrt(Math.max(0, d * d - h * h)) - hipOff[1];
    const dMax = Math.sqrt(l1 * l1 + l2 * l2 + 2 * l1 * l2 * Math.cos(4.5 * D2R)), yMax = F.ankle[1] + Math.sqrt(Math.max(0, dMax * dMax - h * h)) - hipOff[1];
    cap = Math.min(cap, yMax);
    const wt = Math.sqrt(F.load); ys += y * wt; ws += wt;
  }
  return Math.min(ws > 0 ? ys / ws : rootXZ[1], cap);
}
// each foot's share of the weight: the standing foot all of it, handed over through each double support
function loads(plan, t) {
  const F = plan.falls;
  let wL = 0.5;
  // before the first lift the weight moves onto the other foot
  if (t < F[0].tTO) { const u = smooth((t - plan.t0) / (F[0].tTO - plan.t0)); wL = 0.5 + (plan.first === 'L' ? -0.5 : 0.5) * u; }
  else {
    for (let i = 0; i < F.length; i++) {
      const f = F[i], nx = F[i + 1];
      if (t < f.tHS) { wL = f.foot === 'L' ? 0 : 1; break; }                       // f swinging: the other carries
      const end = nx ? nx.tTO : f.tHS + 0.3;
      if (t < end || !nx) {
        // double support after f's landing: the weight from the other foot onto f's (all of it, or half after the
        // closing step)
        const u = smooth((t - f.tHS) / Math.max(1e-3, end - f.tHS)), wf = nx ? u : 0.5 * u;
        wL = f.foot === 'L' ? wf : 1 - wf;
        break;
      }
    }
  }
  return { L: clamp(wL, 0, 1), R: clamp(1 - wL, 0, 1) };
}

// the pelvis at t: along and across the path, turned, and at the height the standing legs give it (the same for the
// state and for a swing's ends, so a foot lands exactly where it was meant to)
function rootAt(plan, t) {
  const env = envelope(plan, t), P = pelvisXZ(plan, t), yaw = P.yaw;
  const phL = footPhase(plan, 'L', t), phR = footPhase(plan, 'R', t), ph = { L: phL, R: phR };
  // the pelvis's turns from the left leg's phase (the right's is the same half a cycle on), less at slow speed
  const pa = env * clamp(0.5 + 0.5 * plan.vRel, 0.5, 1), phiL = toNorm(phL.phi, plan.beta);
  const rotL = norm('pelvisRotation', phiL) * pa, obL = norm('pelvisObliquity', phiL) * pa, tilt = norm('pelvisTilt', phiL) * pa;
  const pelvisYaw = -rotL * D2R, pelvisRoll = obL * D2R, pelvisPitch = (2 + tilt) * D2R * env;
  const rot = qnorm(qmul(yawQ(yaw + pelvisYaw), qmul(qaxis([1, 0, 0], pelvisPitch), qaxis([0, 0, 1], pelvisRoll))));
  const ld = loads(plan, t), st = {};
  for (const foot of ['L', 'R']) {
    const p = ph[foot]; if (!p.stance) continue;
    const F = stanceFoot(plan, foot, p, plan.from.feet[foot]);
    F.knee = kneeCurve(plan, p.phi, p.land?.amp ?? 1); F.g = p.g; F.stance = true; F.load = ld[foot] + 1e-3;
    st[foot] = F;
  }
  const xz = [P.p[0], 0, P.p[2]];
  xz[1] = pelvisHeight(plan, t, xz, rot, st, ph);
  // (from the posture it stood in: eased over the first moments)
  const u0 = smooth((t - plan.t0) / Math.max(0.05, (plan.falls[0].tTO - plan.t0) * 0.9));
  const root = plan.from.pelvis ? lerp(plan.from.pelvis, xz, u0) : xz;
  return { root, rot, yaw, P, ph, st, env, rotL, obL, pelvisYaw, pelvisRoll, pelvisPitch };
}

export function gaitAt(plan, t) {
  const R = rootAt(plan, t), { root, rot, yaw, P, ph, env, rotL, obL } = R, feet = { ...R.st };
  // the swinging foot: the curves' hip and knee about the real hip, eased onto its lift-off and its footfall
  for (const foot of ['L', 'R']) if (!ph[foot].stance) feet[foot] = swingFoot(plan, foot, ph[foot].swing, t, root, rot, yaw);
  // the thorax turns against the pelvis; the trunk leans a little into the walk, and back as it stops
  const fwdLean = 0.035 * env + 0.03 * Math.sin(Math.PI * clamp((t - plan.t0) / 0.6, 0, 1)) - 0.025 * Math.sin(Math.PI * clamp((t - (plan.t1 - 0.55)) / 0.55, 0, 1));
  const spine = { flex: fwdLean, twist: rotL * D2R * 1.55, side: -obL * D2R * 0.6 };
  // the arms swing with the opposite leg: the shoulder's and the elbow's flexion from the curves, by this arm's own leg
  const arms = {};
  for (const h of ['L', 'R']) {
    const phi = toNorm(ph[h].phi, plan.beta), a = plan.armA * env;
    arms[h] = { flex: (-4 + (norm('shoulder', phi) + 8) * a) * D2R, elbow: (14 + (norm('elbow', phi) - 14) * a) * D2R, abd: 9 * D2R };
  }
  const base = [P.p[0], plan.ground(P.p[0], P.p[2]), P.p[2]];
  return { kind: 'stand', gait: true, base, yaw, pelvis: root, pelvisPitch: R.pelvisPitch, pelvisRoll: R.pelvisRoll, pelvisYaw: R.pelvisYaw, spine, neckFlex: 0, feet, knees: {}, kneeDown: null, arms, phase: { L: ph.L.phi, R: ph.R.phi } };
}

function swingFoot(plan, foot, f, t, root, rot, yaw) {
  const dims = plan.dims;
  const ends = f.ends ?? (f.ends = swingEnds(plan, foot, f));
  const w = clamp((t - f.tTO) / (f.tHS - f.tTO), 0, 1), phi = plan.beta + (1 - plan.beta) * w;
  const fk_ = swingFK(plan, foot, phi, root, rot, yaw, f.amp);
  const e = lerp(ends.e0, ends.e1, smoother(w));
  let ankle = add(fk_, e);
  const fy = lerpAng(f.from.yaw, f.yaw, smooth(w));
  // the pitch: from the curves, from the lift-off's to the landing's
  let p = pitchCurve(plan, phi, f.amp);
  if (w < 0.15) p = lerp1(ends.p0, p, smooth(w / 0.15));
  const yq = yawQ(fy), Rp = qaxis([1, 0, 0], -p * D2R);
  // the toes and the heel clear the ground (a centimetre at least)
  const ff = fwdOf(fy), toe = add(ankle, qrot(yq, qrot(Rp, [0, -dims.ankleH + 0.012, dims.toeFwd]))), heel = add(ankle, qrot(yq, qrot(Rp, [0, -dims.ankleH + 0.01, -dims.heelBack])));
  const clr = Math.max(plan.ground(toe[0], toe[2]) + 0.012 - toe[1], plan.ground(heel[0], heel[2]) + 0.006 - heel[1]) * (w > 0.04 && w < 0.97 ? 1 : 0);
  if (clr > 0) ankle = add(ankle, [0, clr, 0]);
  void ff;
  // (the swinging foot passes the standing one with room between them: never across it)
  {
    const o = foot === 'L' ? 'R' : 'L', ph = footPhase(plan, o, t), op = ph.land?.pos ?? plan.from.feet[o].pos, r = rightOf(yaw), sg = foot === 'L' ? -1 : 1;
    // (a step that turns passes wider: the knees come together as the foot swings round)
    const turn = Math.abs(Math.atan2(Math.sin(f.yaw - f.from.yaw), Math.cos(f.yaw - f.from.yaw)));
    const sep = sg * ((ankle[0] - op[0]) * r[0] + (ankle[2] - op[2]) * r[2]), minW = Math.min(plan.wSide * 1.5, 0.1) + 0.05 * clamp(turn / 0.6, 0, 1);
    if (sep < minW) ankle = add(ankle, scale(r, sg * (minW - sep)));
  }
  const rot_ = qnorm(qmul(yq, qmul(Rp, dims.restFoot[foot])));
  const pos = [ankle[0], plan.ground(ankle[0], ankle[2]), ankle[2]];
  return { pos, yaw: fy, ankle, rot: rot_, planted: false, contact: null, toeBend: 0, pitch: p * D2R };
}
const lerp1 = (a, b, u) => a + (b - a) * u;
// the curves' ankle for a swinging leg: the thigh from vertical (the hip's flexion less the pelvis's tilt), the shank
// bent back from it by the knee, in the plane of the heading through the real hip
function swingFK(plan, foot, phi, root, rot, yaw, amp) {
  const dims = plan.dims, hipOff = qrot(rot, foot === 'L' ? dims.hipOff : [-dims.hipOff[0], dims.hipOff[1], dims.hipOff[2]]);
  const hip = add(root, hipOff), f = fwdOf(yaw);
  const th = (hipCurve(plan, phi, amp) - TILT0) * D2R, k = kneeCurve(plan, phi, amp) * D2R;
  const knee = add(hip, add(scale(f, dims.thigh * Math.sin(th)), [0, -dims.thigh * Math.cos(th), 0]));
  return add(knee, add(scale(f, dims.shin * Math.sin(th - k)), [0, -dims.shin * Math.cos(th - k), 0]));
}
// a swing's two ends: where the stance left the ankle at lift-off and where the landing puts it, each against the curves'
function swingEnds(plan, foot, f) {
  // the lift-off: the foot as the stance had it at toe-off
  const before = gaitStanceAt(plan, foot, f.tTO - 1e-4);
  // the landing: heel first on the footfall, toes up as the curves say
  const dims = plan.dims, fy = f.yaw, ff = fwdOf(fy), heel = sub(f.pos, scale(ff, dims.heelBack)); heel[1] = plan.ground(heel[0], heel[2]);
  const p1 = Math.max(0, pitchCurve(plan, 0, f.amp));
  const landAnkle = add(heel, qrot(yawQ(fy), qrot(qaxis([1, 0, 0], -p1 * D2R), [0, dims.ankleH, dims.heelBack])));
  const at = (tt) => rootAt(plan, tt);
  const A = at(f.tTO), B = at(f.tHS);
  const e0 = sub(before.ankle, swingFK(plan, foot, plan.beta, A.root, A.rot, A.yaw, f.amp));
  const e1 = sub(landAnkle, swingFK(plan, foot, 1, B.root, B.rot, B.yaw, f.amp));
  return { e0, e1, p0: before.pitch / D2R };
}
// a swing's lift-off ankle (where the stance left it) and its landing ankle (heel first on the footfall), kept on the swing
function landing(plan, foot, f) {
  if (f.capEnds) return f.capEnds;
  const before = gaitStanceAt(plan, foot, f.tTO - 1e-4), dims = plan.dims, fy = f.yaw, ff = fwdOf(fy), heel = sub(f.pos, scale(ff, dims.heelBack)); heel[1] = plan.ground(heel[0], heel[2]);
  const p1 = Math.max(0, pitchCurve(plan, 0, f.amp));
  return (f.capEnds = { liftAnkle: before.ankle, landAnkle: add(heel, qrot(yawQ(fy), qrot(qaxis([1, 0, 0], -p1 * D2R), [0, dims.ankleH, dims.heelBack]))) });
}
function gaitStanceAt(plan, foot, t) { const ph = footPhase(plan, foot, t); return stanceFoot(plan, foot, { ...ph, stance: true }, plan.from.feet[foot]); }

// ---------------------------------------------------------------------------------------------- measuring a walk
// the sagittal angles a gait lab reports, from a posed rig: hip flexion (the thigh against the pelvis), knee flexion,
// ankle dorsiflexion (the foot against the shank), each less its value in the rest pose
const restCache = new WeakMap();
function rawAngles(rig, world, rootRot) {
  const R = rig.roles, out = {};
  // (the heading's frame: the thigh's angle from the vertical, as the gait's own model has it; the hip angle is that
  // plus the pelvis's standing tilt)
  const f0 = qrot(rootRot, [0, 0, 1]), fwd = normalize([f0[0], 0, f0[2]]), up = [0, 1, 0], lat = cross(up, fwd);
  const proj = v => normalize(sub(v, scale(lat, dot(v, lat))));
  for (const s of ['L', 'R']) {
    const S = R.sides[s], hip = world.pos[S.thigh], knee = world.pos[S.shin], ankle = world.pos[S.foot];
    const toes = S.toes.filter(i => i >= 0).map(i => world.pos[i]);
    const ball = toes.length ? scale(toes.reduce((a, b) => add(a, b), [0, 0, 0]), 1 / toes.length) : add(ankle, fwd);
    const th = proj(sub(knee, hip)), sh = proj(sub(ankle, knee)), ft = proj(sub(ball, ankle));
    const ang = (a, b) => Math.atan2(dot(cross(a, b), lat), dot(a, b)) / D2R;
    // (the knee's flexion from straight, in three dimensions: a hinge's angle, as the gait's legs are bent)
    const kn = Math.acos(clamp(dot(normalize(sub(knee, hip)), normalize(sub(ankle, knee))), -1, 1)) / D2R;
    out[s] = { hip: Math.atan2(dot(th, fwd), -dot(th, up)) / D2R + TILT0, knee: kn, ankle: ang(sh, ft) };
  }
  return out;
}
export function gaitAngles(rig, world, rootRot) {
  let r0 = restCache.get(rig);
  if (!r0) { const p = restPose(rig); r0 = rawAngles(rig, fk(rig, p), p.root.rot); restCache.set(rig, r0); }
  const a = rawAngles(rig, world, rootRot), out = {};
  for (const s of ['L', 'R']) out[s] = { hip: a[s].hip, knee: a[s].knee, ankle: -(a[s].ankle - r0[s].ankle) };
  return out;
}
// mean curves of a walk's strides (each [{ phase, hip, knee, ankle }] sampled through one heel strike to the next)
// against the norms: Pearson's r for the shape, the RMS difference, and where the peaks are
export function compareGait(cycles, { bins = 50 } = {}) {
  const sum = { hip: new Float64Array(bins), knee: new Float64Array(bins), ankle: new Float64Array(bins) }, cnt = new Float64Array(bins);
  for (const c of cycles) for (const s of c) { const b = Math.min(bins - 1, Math.floor(s.phase * bins)); for (const k of ['hip', 'knee', 'ankle']) sum[k][b] += s[k]; cnt[b]++; }
  const out = { strides: cycles.length };
  for (const k of ['hip', 'knee', 'ankle']) {
    const m = [], nrm = [];
    for (let b = 0; b < bins; b++) { if (!cnt[b]) continue; m.push(sum[k][b] / cnt[b]); nrm.push(norm(k, (b + 0.5) / bins)); }
    const mean = a => a.reduce((x, y) => x + y, 0) / (a.length || 1), ma = mean(m), mb = mean(nrm);
    let sab = 0, saa = 0, sbb = 0, se = 0; for (let i = 0; i < m.length; i++) { sab += (m[i] - ma) * (nrm[i] - mb); saa += (m[i] - ma) ** 2; sbb += (nrm[i] - mb) ** 2; se += (m[i] - nrm[i]) ** 2; }
    const curve = Array.from({ length: bins }, (_, b) => (cnt[b] ? +(sum[k][b] / cnt[b]).toFixed(2) : null));
    const argmax = (a, lo, hi, sgn) => { let bi = -1, bv = -Infinity; for (let b = Math.floor(lo * bins); b < Math.ceil(hi * bins); b++) if (a[b] != null && sgn * a[b] > bv) { bv = sgn * a[b]; bi = b; } return bi < 0 ? null : { at: +((bi + 0.5) / bins).toFixed(3), value: +(sgn * bv).toFixed(2) }; };
    out[k] = { r: +(sab / Math.sqrt(saa * sbb || 1)).toFixed(3), rmse: +Math.sqrt(se / (m.length || 1)).toFixed(2), range: [+Math.min(...m).toFixed(1), +Math.max(...m).toFixed(1)], curve };
    if (k === 'knee') { out[k].swingPeak = argmax(curve, 0.55, 0.9, 1); out[k].loadingPeak = argmax(curve, 0.02, 0.3, 1); }
    if (k === 'hip') { out[k].extension = argmax(curve, 0.3, 0.7, -1); out[k].flexion = argmax(curve, 0.7, 1, 1); }
    if (k === 'ankle') { out[k].pushOff = argmax(curve, 0.5, 0.8, -1); out[k].dorsi = argmax(curve, 0.2, 0.6, 1); }
  }
  return out;
}
