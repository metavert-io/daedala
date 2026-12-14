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
// back and down, the seat taken gently, then the trunk settling back and the feet sliding forward.
//
//   chairOf({ at, facing, armrest }) -> chair     at: the seat's point [x, y, z]; facing [x, z]; armrest { out, up, fwd }
//     (m: half the arms' spacing, their height over `at`, how far forward of `at` the hands grip them) or null
//   prepareRise(sit, dims, chair) -> state          the seated state with the feet drawn back and the bottom forward
//   riseState(from, to, u, dims), sitState(from, to, u, dims)   the body's state over the move (u 0..1)
//   hands(chair, kind, u, h, frame) -> { pos, rot } | null       where a hand is over the move (the armrest's grip, or
//                                                                 the thigh above the knee); null when free
//   phasesOf(kind, u) -> { name, seatOff, contact }               the phase at u (for checks)
import { add, sub, scale, normalize, lerp, clamp, smooth, smoother, dist } from './math.js';

const D2R = Math.PI / 180;
const fwdOf = yaw => [Math.sin(yaw), 0, Math.cos(yaw)];
const rightOf = yaw => [-Math.cos(yaw), 0, Math.sin(yaw)];
const angDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
const lerpAng = (a, b, t) => a + angDiff(b, a) * t;

// when the seat is left (standing up) and taken (sitting down), as fractions of the move
export const SEAT_OFF = 0.34, SEAT_ON = 0.72;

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
  // (the weight must be over the feet from the moment the seat is left: the performer leans the trunk to keep it there)
  s.balanceW = smooth((u - SEAT_OFF + 0.1) / 0.1);
  return s;
}
// sitting down: from a stand in front of the chair, its back to it, to the sit (the feet relaxed forward)
export function sitState(from, to, u, dims, prepared) {
  const s = clone(to);
  // the feet step back to where the seat can be taken (one then the other, the weight over the standing one), and slide
  // forward to the relaxed sit once the trunk is back
  // (each foot lifts only once the weight is over the other: the left steps over u 0.05-0.18, the right 0.24-0.35)
  const STEP = { L: [0.05, 0.18], R: [0.24, 0.35] };
  for (const h of ['L', 'R']) {
    if (u < SEAT_ON) s.feet[h] = stepFoot(from.feet[h], prepared.feet[h], u, STEP[h][0], STEP[h][1]);
    else s.feet[h] = stepFoot(prepared.feet[h], to.feet[h], u, 0.8 + (h === 'L' ? 0 : 0.08), 0.92 + (h === 'L' ? 0 : 0.08), 0.025);
  }
  // the trunk forward to keep the weight over the feet while the hips go back and down, then back into the chair (not
  // while a foot is stepping back: on one foot, turned out the old way, a lean along the new facing goes off its edge)
  const lean0 = STEP.R[1] - 0.04;
  s.pelvisPitch = (38 * smooth((u - lean0) / (0.5 - lean0)) - 52 * smooth((u - SEAT_ON) / 0.26)) * D2R;
  s.spine = { flex: (20 * smooth((u - lean0) / (0.5 - lean0)) - 16 * smooth((u - SEAT_ON) / 0.26)) * D2R, twist: 0, side: 0 };
  s.neckFlex = -0.35 * (s.pelvisPitch + s.spine.flex) + 6 * D2R * smooth((u - 0.85) / 0.15);
  // the hips: back and down onto the front of the seat (the descent slowing near it: eased), then back into the chair
  const hx = smoother((u - 0.26) / (SEAT_ON - 0.26)), hy = smoother((u - 0.27) / (SEAT_ON - 0.27));
  // (the hips go with the feet as they step back, each foot counted where it stands: a foot in the air where it lifted
  // from, easing to where it landed just after it has; the weight stays over the feet that carry it)
  const mid = F => scale(add(F.L.pos, F.R.pos), 0.5), m0 = mid(from.feet);
  const bearing = h => lerp(from.feet[h].pos, prepared.feet[h].pos, smooth((u - STEP[h][1]) / 0.06));
  const mNow = u < SEAT_ON ? scale(add(bearing('L'), bearing('R')), 0.5) : mid(prepared.feet);
  const P0 = add(from.pelvis, [mNow[0] - m0[0], 0, mNow[2] - m0[2]]);
  const P = lerp(P0, prepared.pelvis, hx);
  P[1] = from.pelvis[1] + (prepared.pelvis[1] - from.pelvis[1]) * hy;
  const back = smoother((u - SEAT_ON) / 0.22);
  s.pelvis = lerp(P, to.pelvis, back);
  // (before each foot lifts, the weight onto the other, held there until it is down again)
  for (const k of ['L', 'R']) {
    const o = k === 'L' ? 'R' : 'L', [a, b] = STEP[k];
    if (dist(from.feet[k].pos, prepared.feet[k].pos) <= 0.02) continue;
    const w = smooth((u - (a - 0.06)) / 0.06) * (1 - smooth((u - b) / 0.05));
    // (most of the way over the standing foot: backing in and turning as it steps, there is little margin)
    if (w > 0) shiftOver(s, from.feet[k], k === 'L' ? from.feet[o] : prepared.feet[o], w, 0.5);
  }
  // (the body turns round with the feet as they step, a little with the first and the rest with the second: on one
  // foot it stays over that foot, turned as it is)
  const stepW = h => smooth((u - STEP[h][0]) / (STEP[h][1] - STEP[h][0]));
  s.base = lerp(from.base, to.base, hx); s.yaw = lerpAng(from.yaw, to.yaw, 0.3 * stepW('L') + 0.7 * stepW('R'));
  s.kind = u < SEAT_ON ? 'stand' : 'sit';
  s.phase = u < 0.12 ? 'step back' : u < SEAT_ON ? 'lowering' : u < 0.9 ? 'settling back' : 'seated';
  s.seated = u >= SEAT_ON;
  // (until the seat is taken the weight stays over the feet: over one of them while the other steps)
  s.balanceW = 1 - smooth((u - SEAT_ON + 0.06) / 0.06);
  return s;
}
// the hands while rising or sitting: on the armrests' grips (or the thighs above the knees) while they help carry the
// weight, else free
export function hands(chair, kind, u, h, frame, { useArms = true, above = 0.075 } = {}) {
  const grips = useArms ? chair?.grips : null;
  // (sitting down into a chair with arms the hands stay on them to the end, where they rest; without arms they come off the
  // thighs again as the body settles back)
  const on = kind === 'rise' ? 1 - smooth((u - 0.48) / 0.16) : smooth((u - 0.3) / 0.16) * (grips ? 1 : 1 - smooth((u - 0.8) / 0.15));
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
  // (off a thigh, up more than out: over the thigh's top)
  return { pos: add(lerp(R.pos, p, on), scale(grips ? add(out, [0, 0.4, 0]) : add(scale(out, 0.5), [0, 1, 0]), k)), w: on, onGrip: on > 0.95 };
}
// how far out the hands bow on their way to and from the armrests (m; at 6 cm a hand still passed through the side of
// the thigh rising under it as the hips went down)
export const HAND_ROUND = 0.1;
// how far over an armrest's strap the hand's root is held (m)
export const GRIP_LIFT = 0.015;
// sitting down without armrests the hands rest on the thighs this much higher (m): the thighs rise under them as the hips
// go down, and the forearms lay along them into their tops
export const SIT_HAND_LIFT = 0.02;
export function phasesOf(kind, u) {
  if (kind === 'rise') return { name: u < 0.3 ? 'flexion' : u < 0.42 ? 'momentum transfer' : u < 0.88 ? 'extension' : 'stabilisation', seatOff: u >= SEAT_OFF, contact: u < SEAT_OFF };
  return { name: u < 0.12 ? 'step back' : u < SEAT_ON ? 'lowering' : u < 0.9 ? 'settling back' : 'seated', contact: u >= SEAT_ON };
}
