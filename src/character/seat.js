// Sitting down and standing up as people do it (daedala/character/motion uses these; any performer may), with or
// without armrests. Plain JavaScript, browser-safe, deterministic.
//
// Standing up (after Schenkman et al. 1990's four phases): the feet are drawn back under the knees and the bottom
// shifted to the front of the seat first (prepareRise); then the trunk swings forward until the nose is over the toes
// (flexion momentum), the seat is left as the weight comes over the feet (momentum transfer), the hips and knees extend
// together while the trunk comes upright a little behind them (extension), and the body settles (stabilisation). The
// hands push on the armrests or on the thighs until the legs have the weight.
// Sitting down is the same in reverse, with control: a step back until the calves are near the seat, a reach back for
// the armrests (or the hands to the thighs), the trunk leaning forward to keep the weight over the feet while the hips go
// back and down, the seat taken gently, then the trunk settling back and the feet sliding forward. It takes longer than
// standing up, about 2 to 3 s from standing to settled (Kralj et al. 1990; Ashford and De Souza 2000), the descent slowing
// as the seat nears (Mourey et al. 1998), the trunk leaning about as far as it does rising (Mourey et al. 1998: the
// same trunk and shoulder paths both ways in young adults). Given the time after it seated (`tail`), the seat is taken at
// the end of the sit's own window and the settling back runs on into what follows (sitTiming).
//
//   chairOf({ at, facing, armrest }) -> chair     at: the seat's point [x, y, z]; facing [x, z]; armrest { out, up, fwd }
//     (m: half the arms' spacing, their height over `at`, how far forward of `at` the hands grip them) or null
//   prepareRise(sit, dims, chair) -> state          the seated state with the feet drawn back and the bottom forward
//   riseState(from, to, u, dims)                    the body's state standing up (u 0..1); this and sitState carry
//                                                   `carryBlend` { from, to, w }: how far what a hand carries has gone
//                                                   from where it is carried in the one posture to the other's
//   sitTiming(d, tail) -> timing                    a sit-down's phases (shares of its window of d s; past 1 into `tail`
//                                                   s seated after it, at most SIT_SETTLE)
//   sitState(from, to, u, dims, prepared, timing)   the body's state sitting down (u from 0 to timing.end)
//   hands(chair, kind, u, h, frame, opts) -> { pos, rot } | null  where a hand is over the move (the armrest's grip, or
//                                                                 the thigh above the knee); null when free
//   phasesOf(kind, u, timing) -> { name, seatOff, contact }       the phase at u (for checks)
import { add, sub, scale, normalize, lerp, clamp, smooth, smoother, dist } from './math.js';

const D2R = Math.PI / 180;
const fwdOf = yaw => [Math.sin(yaw), 0, Math.cos(yaw)];
const rightOf = yaw => [-Math.cos(yaw), 0, Math.sin(yaw)];
const angDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
const lerpAng = (a, b, t) => a + angDiff(b, a) * t;

// when the seat is left (standing up) and taken (sitting down), as fractions of the move
export const SEAT_OFF = 0.34, SEAT_ON = 0.72;
// sitting down slowly, a foot with no further than this to go to where the seat is taken turns on its ball where it stands
// while the other steps back (m)
export const PIVOT_MAX = 0.09;
// sitting down with time after it seated: the seat taken at this share of the sit's window, and the settling back into the
// chair (the trunk back, the feet forward, the hands to where they rest) over at most SIT_SETTLE s after it
export const SEAT_ON_LATE = 0.95, SIT_SETTLE = 1.1;
// the trunk's lean sitting down at its most (degrees): the pelvis tipped forward and the spine bent on it, as standing up
export const SIT_PITCH = 30, SIT_FLEX = 16;
// sitting down slowly, the share of the trunk's lean the neck takes back, keeping the head nearly level
export const SIT_HEAD = 0.7;
// a sit-down's phases as shares of its window of d s, with `tail` s seated after it to settle in (0: all within the window,
// the seat taken at SEAT_ON). Sitting down slowly: the feet step back one then the other, the trunk leans and the hips go
// back and down over most of the window, the hands reach the armrests (or the thighs) by about half way down, the seat is
// taken at the window's end and the body settles back after it
export function sitTiming(d = 1.5, tail = 0) {
  const settle = Math.min(SIT_SETTLE, Math.max(0, tail));
  if (!(settle > 0.3) || !(d > 0)) return { on: SEAT_ON, end: 1, stepL: [0.05, 0.18], stepR: [0.24, 0.35], lean0: 0.31, leanTop: 0.5, hips0: 0.26, back: [SEAT_ON, 0.22], leanBack: 0.26, phases: [0.12, 0.9], shift: [0.06, 0.06], feetL: [0.8, 0.92], feetR: [0.88, 1.0], neck: [0.85, 1.0], reach: [0.3, 0.16], thighsOff: [0.8, 0.15], late: false };
  const on = SEAT_ON_LATE, S = settle / d;
  return {
    on, end: on + S, late: true, phases: [0.32, on + S * 0.9],
    // (each step back a short step's swing, about 0.22 s at a 1.5 s window, the weight onto the other foot before each
    // lifts and a moment on both feet between them: stepping straight from one to the other, the weight was still over
    // the first as it lifted)
    stepL: [0.06, 0.19], stepR: [0.31, 0.44], shift: [0.06, 0.12],
    // (or one step, about 0.4 s at a 1.5 s window, the other foot turning on its ball meanwhile, the weight going over
    // that foot before it and back to the middle after it over `oneShift` each)
    one: [0.12, 0.38], oneShift: [0.12, 0.2], turn: [0.04, 0.52],
    // (the lean as the second step ends, at its most a little past half way down; the hips from the second step's start,
    // the descent easing in and slowing to the seat: its peak speed about 0.7 m/s at a 1.5 s window)
    lean0: 0.4, leanTop: 0.66, hips0: 0.27,
    // (after the seat: back into the chair over most of the settling, the trunk up off its lean a little quicker)
    back: [on, S * 0.85], leanBack: S * 0.7,
    feetL: [on + S * 0.3, on + S * 0.68], feetR: [on + S * 0.42, on + S * 0.85], neck: [on + S * 0.5, on + S],
    // (the hands from the step's end to the armrests (or thighs) over a third of the window; off the thighs to the armrests
    // after the seat is taken: a lift, over and down onto the strap)
    reach: [0.36, 0.3], thighsOff: [on + S * 0.15, S * 0.75],
  };
}

export function chairOf({ at, facing, armrest = null, yaw = null }) {
  const y = yaw ?? Math.atan2(facing[0], facing[facing.length - 1]), f = fwdOf(y), r = rightOf(y);
  const grips = armrest ? { L: add(add(at, scale(r, -armrest.out)), add(scale(f, armrest.fwd), [0, armrest.up, 0])), R: add(add(at, scale(r, armrest.out)), add(scale(f, armrest.fwd), [0, armrest.up, 0])) } : null;
  return { at: at.slice(), yaw: y, fwd: f, right: r, grips };
}

const clone = s => JSON.parse(JSON.stringify(s));
// the feet drawn back to just behind the knees (the ankles about 0.32 m ahead of the seat's point), hip-width apart,
// the bottom forward to the front of the seat, sitting up straight
export function prepareRise(sit, dims, chair) {
  const s = clone(sit), f = chair ? chair.fwd : fwdOf(s.yaw), r = chair ? chair.right : rightOf(s.yaw), at = chair ? chair.at : s.pelvis;
  const ahead = 0.32 * dims.leg / 0.92, side = dims.stanceSide ?? 0.1;
  const g = s.base[1];
  for (const [h, sg] of [['L', -1], ['R', 1]]) {
    const p = add(add(at, scale(f, ahead)), scale(r, sg * side));
    s.feet[h] = { pos: [p[0], g, p[2]], yaw: s.yaw + sg * -0.08, heel: 0, planted: true };
  }
  s.pelvis = add(s.pelvis, add(scale(f, 0.075), [0, 0.008, 0]));
  s.pelvisPitch = -2 * D2R; s.spine.flex = 6 * D2R; s.neckFlex = 2 * D2R;
  s.prepared = true;
  return s;
}
// a foot stepping from A to B over [u0, u1] of the move: lifted a few centimetres, planted outside it
function stepFoot(A, B, u, u0, u1, lift = 0.04) {
  const moving = dist(A.pos, B.pos) > 0.02 || Math.abs(angDiff(A.yaw ?? 0, B.yaw ?? 0)) > 0.08;
  if (!moving) return { ...B, planted: true };
  const w = smooth((u - u0) / (u1 - u0));
  return { pos: lerp(A.pos, B.pos, w), yaw: lerpAng(A.yaw ?? 0, B.yaw ?? 0, w), heel: 0, lift: Math.sin(Math.PI * clamp((u - u0) / (u1 - u0), 0, 1)) * lift, planted: w <= 0 || w >= 1 };
}
// (the weight moves onto the other foot before one lifts: the pelvis shifts toward the standing foot)
function shiftOver(s, foot, other, w, k = 0.22) { if (!other) return; const d = sub(other.pos, foot.pos); s.pelvis = add(s.pelvis, scale([d[0], 0, d[2]], k * w)); }

// standing up from a prepared seat: from (a prepared sit) to (a stand over the drawn-back feet)
// the stand's lean at its most (degrees): the pelvis tipped forward and the spine bent on it
export const RISE_PITCH = 30, RISE_FLEX = 10;
export function riseState(from, to, u, dims) {
  const s = clone(to);
  s.kind = u < SEAT_OFF ? 'sit' : 'stand';
  // the trunk: forward until the nose is over the toes, held through the lift-off, upright behind the legs (about 45
  // degrees from upright at its most, hips and back together: Schenkman et al. 1990; more folds the chest onto the thighs
  // and reads as a struggle; the feet drawn back and the momentum do the rest)
  s.pelvisPitch = (-2 + RISE_PITCH * smooth(u / 0.32) - (RISE_PITCH - 2) * smooth((u - 0.4) / 0.45)) * D2R;
  s.spine = { flex: (6 + RISE_FLEX * smooth(u / 0.3) - (RISE_FLEX + 6) * smooth((u - 0.42) / 0.45)) * D2R, twist: 0, side: 0 };
  s.neckFlex = -0.35 * (s.pelvisPitch + s.spine.flex) + 2 * D2R * (1 - u);
  // the hips: a little forward on the seat, then forward over the feet as the seat is left, then up
  const hx = 0.16 * smooth(u / SEAT_OFF) + 0.84 * smoother((u - SEAT_OFF + 0.04) / 0.28);
  const hy = smoother((u - SEAT_OFF) / 0.54);
  const P = lerp(from.pelvis, to.pelvis, hx);
  P[1] = from.pelvis[1] + (to.pelvis[1] - from.pelvis[1]) * hy;
  s.pelvis = P; s.base = lerp(from.base, to.base, hx); s.yaw = lerpAng(from.yaw, to.yaw, u);
  for (const h of ['L', 'R']) s.feet[h] = { ...to.feet[h], planted: true, heel: 0 };
  s.phase = u < 0.3 ? 'flexion' : u < 0.42 ? 'momentum transfer' : u < 0.88 ? 'extension' : 'stabilisation';
  s.seated = u < SEAT_OFF;
  // (what a hand carries goes from where it is carried seated to where it is carried standing as the hips rise, not in a
  // jump as the seat is left)
  s.carryBlend = { from: 'sit', to: 'stand', w: hy };
  // (the weight must be over the feet from the moment the seat is left: the performer leans the trunk to keep it there)
  s.balanceW = smooth((u - SEAT_OFF + 0.1) / 0.1);
  return s;
}
// sitting down: from a stand in front of the chair, its back to it, to the sit (the feet relaxed forward); u over the sit's
// window, past 1 into the settling after it when its timing has one
export function sitState(from, to, u, dims, prepared, T = sitTiming()) {
  const s = clone(to);
  // the feet step back to where the seat can be taken (one then the other, the weight over the standing one), and slide
  // forward to the relaxed sit once the trunk is back
  // (each foot lifts only once the weight is over the other)
  // (sitting down slowly, when one foot has only a little way to go (PIVOT_MAX), one step back with the other while that
  // one turns on its ball where it stands: the weight over it the while, never crossing from one foot to the other)
  const far = h => dist(from.feet[h].pos, prepared.feet[h].pos), single = T.late && Math.min(far('L'), far('R')) <= PIVOT_MAX;
  const stepper = far('L') >= far('R') ? 'L' : 'R', pivot = stepper === 'L' ? 'R' : 'L';
  const STEP = single ? { [stepper]: T.one, [pivot]: T.one } : { L: T.stepL, R: T.stepR }, ON = T.on;
  for (const h of ['L', 'R']) {
    if (u < ON && single && h === pivot) { const w = smooth((u - STEP[h][0]) / (STEP[h][1] - STEP[h][0])), A = from.feet[h], B = prepared.feet[h]; s.feet[h] = { pos: lerp(A.pos, B.pos, w), yaw: lerpAng(A.yaw ?? 0, B.yaw ?? 0, w), heel: 0, lift: 0, planted: true }; }
    else if (u < ON) s.feet[h] = stepFoot(from.feet[h], prepared.feet[h], u, STEP[h][0], STEP[h][1]);
    else { const F = h === 'L' ? T.feetL : T.feetR; s.feet[h] = stepFoot(prepared.feet[h], to.feet[h], u, F[0], F[1], 0.025); }
  }
  // the trunk forward to keep the weight over the feet while the hips go back and down, then back into the chair (not
  // while a foot is stepping back: on one foot, turned out the old way, a lean along the new facing goes off its edge)
  const lean0 = T.late ? T.lean0 : STEP.R[1] - 0.04, P_ = T.late ? SIT_PITCH : 38, F_ = T.late ? SIT_FLEX : 20;
  const up = smooth((u - lean0) / (T.leanTop - lean0)), down = smooth((u - ON) / T.leanBack);
  s.pelvisPitch = (P_ * up - (P_ + 14) * down) * D2R;
  s.spine = { flex: (F_ * up - (F_ - 4) * down) * D2R, twist: 0, side: 0 };
  // (the head held level, as it stays nearly still in space sitting down (Mourey et al. 1998): the neck takes back most of
  // the trunk's lean (sitting down slowly; a third of it otherwise), the head bowing toward the knees no more than that)
  s.neckFlex = -(T.late ? SIT_HEAD : 0.35) * (s.pelvisPitch + s.spine.flex) + 6 * D2R * smooth((u - T.neck[0]) / (T.neck[1] - T.neck[0]));
  // the hips: back and down onto the front of the seat (the descent slowing near it: eased), then back into the chair
  const ease = T.late ? smooth : smoother, hx = ease((u - T.hips0) / (ON - T.hips0)), hy = ease((u - T.hips0 - 0.01) / (ON - T.hips0 - 0.01));
  // (the hips go with the feet as they step back, each foot counted where it stands: a foot in the air where it lifted
  // from, easing to where it landed just after it has; the weight stays over the feet that carry it)
  const mid = F => scale(add(F.L.pos, F.R.pos), 0.5), m0 = mid(from.feet);
  const bearing = h => (single && h === pivot ? s.feet[h].pos : lerp(from.feet[h].pos, prepared.feet[h].pos, smooth((u - STEP[h][1]) / (single ? T.oneShift[1] : T.late ? 0.1 : 0.06))));
  const mNow = u < ON ? scale(add(bearing('L'), bearing('R')), 0.5) : mid(prepared.feet);
  const P0 = add(from.pelvis, [mNow[0] - m0[0], 0, mNow[2] - m0[2]]);
  const P = lerp(P0, prepared.pelvis, hx);
  P[1] = from.pelvis[1] + (prepared.pelvis[1] - from.pelvis[1]) * hy;
  const back = smoother((u - T.back[0]) / T.back[1]);
  s.pelvis = lerp(P, to.pelvis, back);
  // (before each foot lifts, the weight onto the other, held there until it is down again; `shift`: how long before the
  // first foot lifts the weight starts over, and before the second (from one foot to the other across the time on both
  // between them: at a tenth of a second the hips swung 20 cm across in it)
  for (const k of ['L', 'R']) {
    const o = k === 'L' ? 'R' : 'L', [a, b] = STEP[k];
    if (single && k === pivot) continue;
    const lead = single ? T.oneShift[0] : T.shift[k === 'L' ? 0 : 1], off = single ? T.oneShift[1] : k === 'L' && T.late ? STEP.R[0] - STEP.L[1] : 0.05;
    if (dist(from.feet[k].pos, prepared.feet[k].pos) <= 0.02) continue;
    const w = smooth((u - (a - lead)) / lead) * (1 - smooth((u - b) / off));
    // (most of the way over the standing foot: backing in and turning as it steps, there is little margin)
    if (w > 0) shiftOver(s, from.feet[k], single ? s.feet[o] : k === 'L' ? from.feet[o] : prepared.feet[o], w, 0.5);
  }
  // (the body turns round with the feet as they step, a little with the first and the rest with the second: on one
  // foot it stays over that foot, turned as it is)
  const stepW = h => smooth((u - STEP[h][0]) / (STEP[h][1] - STEP[h][0]));
  // (one step: the body turns over the whole of it and a little after, at a turn's pace (turning with the step alone, the
  // arms swept round at 1.8 m/s and brushed the hat's brim between frames))
  const turnW = single ? smooth((u - T.turn[0]) / (T.turn[1] - T.turn[0])) : 0.3 * stepW('L') + 0.7 * stepW('R');
  s.base = lerp(from.base, to.base, hx); s.yaw = lerpAng(from.yaw, to.yaw, turnW);
  s.kind = u < ON ? 'stand' : 'sit';
  // (what a hand carries goes from where it is carried standing to where it is carried seated over the second half of the
  // way down, as the thighs come forward under it, not in a jump as the seat is taken)
  if (u < ON) s.carryBlend = { from: 'stand', to: 'sit', w: smooth((u - ON / 2) / (ON / 2)) };
  s.phase = u < T.phases[0] ? 'step back' : u < ON ? 'lowering' : u < T.phases[1] ? 'settling back' : 'seated';
  s.seated = u >= ON;
  // (until the seat is taken the weight stays over the feet: over one of them while the other steps)
  s.balanceW = 1 - smooth((u - ON + 0.06) / 0.06);
  return s;
}
// the hands while rising or sitting: on the armrests' grips (or the thighs above the knees) while they help carry the
// weight, else free
export function hands(chair, kind, u, h, frame, { useArms = true, above = 0.075, timing = null } = {}) {
  const grips = useArms ? chair?.grips : null, T = timing ?? sitTiming();
  // (sitting down into a chair with arms the hands stay on them to the end, where they rest; without arms they come off the
  // thighs again as the body settles back)
  const on = kind === 'rise' ? 1 - smooth((u - 0.48) / 0.16) : smooth((u - T.reach[0]) / T.reach[1]) * (grips ? 1 : 1 - smooth((u - T.thighsOff[0]) / T.thighsOff[1]));
  if (on <= 0) return null;
  const R = frame.restHand[h];
  let p;
  // (the hand's root a little over the strap: on it, the knuckles came down onto the thigh beside it as the body sat back)
  if (grips) p = add(grips[h], [0, GRIP_LIFT, 0]);
  else {
    // on the thigh a hand's width above the knee, from the pose as it is (`above`: how far over the thigh's line, its
    // flesh and the hand's own thickness)
    const S = frame.roles.sides[h], hip = frame.world.pos[S.thigh], knee = frame.world.pos[S.shin];
    p = add(lerp(hip, knee, 0.78), [0, above + (kind === 'sit' ? SIT_HAND_LIFT : 0), 0]);
  }
  // (on its way between hanging at the side and the armrest, the hand bows out round the thigh's side and a little up:
  // the straight way runs along the thigh as the hips bend)
  // (and on and off the thighs too, where there are no armrests: going from the thigh to where it rests after (an armrest
  // of the chair, say) the hand went straight across the thigh's top and into its side)
  const out = scale(rightOf(frame.state?.yaw ?? 0), h === 'L' ? -1 : 1), k = Math.sin(Math.PI * on) * HAND_ROUND;
  // (off a thigh to where it rests after, sitting down: up off it first, over at that height, then down onto the rest; a
  // bow growing from nothing as it went still took the hand back along the thigh's top and into its side)
  if (kind === 'sit' && !grips && u > T.thighsOff[0]) return { pos: liftedWay(p, R.pos, 1 - on), w: on, onGrip: false };
  // (off a thigh, up more than out: over the thigh's top)
  return { pos: add(lerp(R.pos, p, on), scale(grips ? add(out, [0, 0.4, 0]) : add(scale(out, 0.5), [0, 1, 0]), k)), w: on, onGrip: on > 0.95 };
}
// how high a hand lifts off a thigh on its way to where it rests (m, over the straight way at its middle)
export const OFF_LIFT = 0.08;
// a hand's way from `a` to `b` (e 0..1) over a thigh: up off the one first, across at that height, down onto the other
// (the way across starts a fifth of the way along, the rise at once)
export function liftedWay(a, b, e) {
  const q = lerp(a, b, smooth((e - 0.2) / 0.8));
  q[1] = a[1] + (b[1] - a[1]) * smooth(e) + OFF_LIFT * Math.sin(Math.PI * clamp(e, 0, 1));
  return q;
}
// how far out the hands bow on their way to and from the armrests (m; at 6 cm a hand still passed through the side of
// the thigh rising under it as the hips went down)
export const HAND_ROUND = 0.1;
// how far over an armrest's strap the hand's root is held (m)
export const GRIP_LIFT = 0.015;
// sitting down without armrests the hands rest on the thighs this much higher (m): the thighs rise under them as the hips
// go down, and the forearms lay along them into their tops
export const SIT_HAND_LIFT = 0.02;
export function phasesOf(kind, u, T = sitTiming()) {
  if (kind === 'rise') return { name: u < 0.3 ? 'flexion' : u < 0.42 ? 'momentum transfer' : u < 0.88 ? 'extension' : 'stabilisation', seatOff: u >= SEAT_OFF, contact: u < SEAT_OFF };
  return { name: u < T.phases[0] ? 'step back' : u < T.on ? 'lowering' : u < T.phases[1] ? 'settling back' : 'seated', contact: u >= T.on };
}
