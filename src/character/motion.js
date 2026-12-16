// Task-level motion for a humanoid rig (daedala/character/rig): a timeline of actions (walk a path, turn, crouch, kneel
// on one knee, sit in a chair, stand; pick a thing up, carry it in one hand, in an armful or in both hands against the
// body, hand it over, place it at an exact pose; strike a match and shield it, blow, turn a roasting stick, eat, look at
// things) becomes a pose at any time, with the feet planted while they bear weight, the hands on what they hold, the
// head and eyes on what matters, and breathing, blinking and small shifts of weight on top. Plain JavaScript,
// browser-safe; deterministic (a seeded noise, no clocks).
//
//   const P = createPerformer(rig, { actor, actions, ground, objects, seed })
//   P.run({ t0, t1, fps, onFrame(t, pose, info) })     steps through time in order (holds are tracked as it goes:
//                                                      what each hand holds and where) and hands each solved pose out
// actions: [{ t0, t1, kind, target }] for this actor, in order, touching end to end (a schedule's output). kinds: walk
//   { path: [[x, z]], carry }, turn { facing: [x, z] }, crouch | kneel { at, facing, knee }, stand, sit { at, facing,
//   seat }, pick { pieces | prop, hand: 'L' | 'R' | 'both', hold: 'one-hand' | 'armful' | 'two-hands' | 'pinch' |
//   'stick' }, place { piece, hand, pose }, give | take { item, hand }, strike, shield { point }, blow { point },
//   rotate-stick { prop }, skewer, eat, look-at { at }, wait.
// objects: { id: { pose: { pos, quat }, length, diameter, type, profile? } } where things are before anyone moves them; a placed
//   piece stays at its action's pose. Hand-overs between actors: `handoff(item) -> { pose }` gives where another actor
//   holds an item at that moment.
// info per frame: { holds: [{ item, hand, offset: { pos, rot } }] (an item's pose = the hand bone's world pose x offset),
//   feet: { L, R: { planted, pos } }, hands: { L, R: { target, error } } }
// stow: [{ item, t }] things put away (a matchbox into a pocket) rather than set down: the hand holding one takes it to
//   the pocket at the front of its hip over the STOW_IN before t, the hold ends at t (the thing is gone from the scene), and
//   the hand goes back to what it was doing over STOW_OUT.
import { add, sub, scale, dot, cross, normalize, length, dist, lerp, clamp, smooth, smoother, qid, qmul, qconj, qnorm, qrot, qaxis, qslerp, qbetween, qbasis, qframe, yawQ, reject, pmul, pinv, qangle } from './math.js';
import { fk, restPose, fromAngles, limitJoint, tailOf, localQuats, jointAngles } from './rig.js';
import { solveLimb, setChain, lookAt, solveDLS, setTwist } from './ik.js';
import { gripOffset, gripPose, applyGrip, handFrame, turnInPalm } from './hand.js';
import { planGait, gaitAt } from './gait.js';
import * as Seat from './seat.js';
import { breathAt, swayAt, idlePlan, idleAt } from './idle.js';
import { posed, segSeg, radiusAt, radiusToward, pairDepth, massCentre, supportHull, insideHull, worldFromLocal } from './collide.js';
import { farEndGrip, safeRelease, tossArc, tossTime } from './hazard.js';
import { faceAt, applyFace } from './face.js';

// the most frames one run steps through (CLIP_LIMITS.frames: what a clip may hold)
const MOTION_FRAMES = 1 << 24;
// how far a piece may pivot in the fingers as it is set down (a place's settle: a stick held lightly near its end)
const SETTLE_MAX = 35 * Math.PI / 180;
// a piece tossed from further than this (m) is held pointing at the fire as it is thrown, and turns in its flight
const TOSS_TURN_FROM = 0.45;
// kneeling or squatting, a toss is let go this much higher for each metre out from its place (over what it leans on)
const TOSS_RISE = 0.25;
// keeping a limb out of the body: what a turn of the elbow or knee costs per metre it travels in a frame (against 20 per
// metre of overlap cleared), and the overlap below which a limb is let be
const SWIVEL_TRAVEL = 1, SWIVEL_SLACK = 0.003;
// and how far a hand moved off its target to get its arm clear may move from one frame to the next (m; more cleared some
// moments and left more of the evening's arms against the trunk and the thighs)
const CLEAR_PUSH = 0.04;
// clearing a limb: the push easing back to none by this factor a frame, but for a hand at rest only as far (CLEAR_STEPS
// of it) as keeps the limb CLEAR_GAP (m) clear of the body (the capsules it is kept out of are a little smaller than the
// body: at the gap it rests on it): it comes back to rest where it touches; a turn of the elbow back into contact
// (deeper than CLEAR_HOLD) costs CLEAR_BACK a radian
const CLEAR_EASE = 0.9, CLEAR_HOLD = 0.0005, CLEAR_GAP = 0.006, CLEAR_BACK = 0.5, CLEAR_STEPS = [0.98], CLEAR_STILL = 0.01;
// seated, leaning in with the elbows on the thighs, the hands this high over the knees' middle (m; at 0.17 a forearm came
// down 1.5 cm into its thigh, and at 0.18 the upper arm came down into it as the lean began)
const LEAN_UP = 0.216;
// seated, scratching the knee, the wrist this far over the knee joint (m)
const SCRATCH_KNEE = 0.095;
// seated with the ankles crossed, the legs out no further than this short of their full reach (m)
const ANKLES_SPARE = 0.03;
// what may follow sitting down with the body staying as it sat (the settling back runs on into it)
const SEATED_AFTER = new Set(['wait', 'look-at', 'rotate-stick', 'eat']);
// how far an elbow (or a knee) may be turned about its limb's line from where the limb's own solve puts it (rad), and how
// fast a turn kept past that unwinds (rad a frame): the turn is measured from where the elbow was a frame ago, so while the
// hand's target circles slowly the kept turn grew with it; left free, an elbow kept clear of small contacts through minutes
// of crouching wound round 160 degrees and came up beside the neck
export const SWIVEL_LIMIT = { arm: 1.6, leg: 0.6 }, SWIVEL_UNWIND = 0.02, SWIVEL_STEP = 0.2;
// a forearm's (shin's) twist kept on its side from frame to frame: `mem` ({} to start, kept by the caller per limb),
// `asked` the twist (rad) a target asks this frame (daedala/character/ik solveLimb's twistAsked), `t` the time (s); the
// twist asked is followed round past half a turn (never wrapped), held to the limit (`limit`, rad) on the side it is on
// until it asks `hold` past half a turn, then taken over to the other side in `T` + `perRad` per radian s, its speed
// bell-shaped, following the asked twist there as it goes. -> { twist (rad) }
export function twistOnSide(mem, asked, t, { hold = 10 * Math.PI / 180, T = 0.25, perRad = 0.05, limit = 85 * Math.PI / 180 } = {}) {
  const wrap = x => Math.atan2(Math.sin(x), Math.cos(x)), lim = x => clamp(x, -limit, limit);
  const fresh = !(t - mem.t > 0 && t - mem.t < 0.1);
  mem.u = fresh ? asked : mem.u + wrap(asked - mem.u);
  if (fresh) { mem.k = 0; mem.go = null; }
  mem.t = t;
  // (the side: the whole turns taken off the twist followed round)
  let rep = mem.u - 2 * Math.PI * mem.k;
  if (Math.abs(rep) > Math.PI + hold) {
    const from = mem.go ? mem.out : lim(rep);
    mem.k += Math.sign(rep); rep = mem.u - 2 * Math.PI * mem.k;
    mem.go = { t0: t, from, T: T + perRad * Math.abs(lim(rep) - from) };
  }
  let out = lim(rep);
  if (mem.go) { const v = clamp((t - mem.go.t0) / mem.go.T, 0, 1); if (v >= 1) mem.go = null; else { const s = v * v * v * (10 - 15 * v + 6 * v * v); out = mem.go.from + (out - mem.go.from) * s; } }
  mem.out = out;
  return { twist: out };
}

// the least turn about a held thing's own axis (rad, in 24ths of a turn) that keeps the forearm's twist `asked(turn)`
// (rad) asks within `limit`; where none does, the one that asks the least past it
export function rollWithin(asked, limit) {
  let best = { phi: 0, c: Infinity };
  for (let k = -12; k < 12; k++) { const phi = k * Math.PI / 12, c = Math.max(0, Math.abs(asked(phi)) - limit) * 4 + Math.abs(phi) * 0.1; if (c < best.c) best = { phi, c }; }
  return best.phi;
}

// the turns tried for a limb this frame, from the turn it has from this frame's own solve where the elbow was (`prev`,
// rad) and the turn chosen last frame (`last`, from that frame's solve): easing back toward none, a little either side, at
// most SWIVEL_STEP from `prev`, and never past its limit; a turn past the limit comes back to it at SWIVEL_UNWIND a frame
// from the last chosen (counted from `prev` alone, a solve turning away faster than that wound it on regardless)
export function swivelTurns(prev, kind = 'arm', last = prev) {
  const base = prev * 0.93, lim = Math.max(SWIVEL_LIMIT[kind] ?? SWIVEL_LIMIT.arm, Math.min(Math.abs(prev), Math.abs(last)) - SWIVEL_UNWIND);
  const span = kind === 'arm' ? [0.05, 0.1, 0.15, 0.2] : [0.05, 0.1, 0.15];
  return [base, ...span.flatMap(x => [base + x, base - x])].map(a => clamp(a, prev - SWIVEL_STEP, prev + SWIVEL_STEP)).map(a => clamp(a, -lim, lim));
}
// sticks taken in one grab lie this far apart side by side in the hand (m)
const GATHER_GAP = 0.014;
// squatting or kneeling, the first sticks gathered into one hand are handed over this far in front of the knees and this
// far over them (m); the later ones this far to the right of the hand that already holds some, where it rests
const GATHER_MEET = [0.26, 0.1], GATHER_BESIDE = 0.13;
// eating off a fork longer than EAT_SLIDE_FROM (m), the hand slides up its shaft to EAT_GRIP_AT of its length from its
// middle (toward the tip) while the hot dog is taken off
const EAT_SLIDE_FROM = 0.8, EAT_GRIP_AT = 0.03;
// roasting with a fork longer than ROAST_LONG (m), held out to the fire at length, the hand turns its handle diagonally
// across the palm, ROAST_OBLIQUE (radians) off the knuckles' line, the end at the index finger's side toward the fingers
// (the line from the index finger's knuckle to the heel of the hand: on MakeHuman's hands 40 degrees off the knuckles',
// the heel taken at the palm's edge 0.4 of the way from the wrist to the little finger's knuckle), as a stick is held,
// over ROAST_REGRIP (s from the roasting's start), and back to the grip it was carried by as it ends (the same s before
// its end): held along the knuckles, a fork pointing on from the forearm at the fire bends the wrist hard toward the
// little finger (60 degrees and more; a wrist takes about 30-35). (Turned back as the hand slid up the shaft to eat, the
// butt end swung into the forearm.)
export const ROAST_OBLIQUE = 40 * Math.PI / 180, ROAST_REGRIP = [0.1, 0.9], ROAST_LONG = 0.8;
// a meal's food is finished this long before its eat action ends (s): the hand holding it holds nothing from then on
const EAT_DONE = 1.5;
// eating, bite by bite (each bite's cycle 0..1): the hand on its way to the mouth from EAT_RISE[0] to EAT_RISE[1] of it,
// at the mouth until EAT_AWAY[0] (the jaw opens as it arrives and closes on it), and drawn away by EAT_AWAY[1]. The food
// held with its far end (from the wrist) at the lips: that end's tip EAT_LIPS in front of the mouth's point and its line
// EAT_UNDER below it (a thick thing's top just under the upper lip, the lower lip coming down off it as the jaw opens),
// pointing out from the mouth along the face's forward, down by one of EAT_DOWN and out to the hand's side by one of
// EAT_SIDE for each of that (those and its turn about its own line the ones the arm reaches best, the hand and the food
// EAT_FACE off the face's front and EAT_WORN off what is worn on the head, the arm clear of the body, the wrist and the
// forearm's twist EAT_WRIST (rad) inside their limits); the last EAT_IN (m) of the way in along the food's own line
export const EAT_RISE = [0.08, 0.4], EAT_AWAY = [0.48, 0.8];
const EAT_LIPS = 0.005, EAT_UNDER = 0.008, EAT_DOWN = [0.2, 0.5, 0.8, 1.1, 1.4], EAT_SIDE = [0, 0.3, 0.6, 0.9], EAT_IN = 0.08, EAT_FACE = 0.01, EAT_WORN = 0.02, EAT_WRIST = 0.3;
// taking the food off the fork: reached for from 0.06 of the meal, closed on it EAT_HOLD_AT of its length from its middle
// (toward the end deeper on the tines) by 0.18, drawn off along the tines by EAT_PULL (m) by 0.22; the
// fork then brought to where a long thing is carried (seated, from over the thigh, pointing ahead and up) by EAT_CARRY of
// the meal. Both hands are held where the body has them: the trunk does not bend to reach for either (it bent to the
// fork's tip and back by steps, the shoulders jumping several centimetres a frame, and the fork with them)
const EAT_PULL = 0.16, EAT_CARRY = 0.36, EAT_HOLD_AT = -0.25;
// the mouth where a face has no lip bones: in the head's rest frame from the eyes' middle (m)
const MOUTH_FROM_EYES = [0, -0.06, 0.03];
// a seated (or standing) stretch: both hands up over the head and out to the sides, STRETCH_UP and STRETCH_OUT of the arm's
// length over and out from the shoulder (the elbows bent out to the sides), fisted, the palms in toward the head and back;
// on their way up and down bowed out STRETCH_BOW (m) further to the side at the middle, by the shoulders, never across the
// face. (At 0.68 over, the elbows at the shoulders' height and the forearms upright, the arms read as held up, not
// stretched)
export const STRETCH_UP = 0.82, STRETCH_OUT = 0.3, STRETCH_BOW = 0.1;
// seated, a hand resting on a thigh: its wrist this far over the thigh's surface (the wrist's half-thickness over the palm)
const SEAT_WRIST = 0.035;
// loading a fork: the hand slides up its shaft to this share of its length short of its middle toward the tip (a long
// fork's tines come within the other hand's reach), and the food goes on to sit with its middle this far from the tip (m)
const SKEWER_GRIP = 0.03, SKEWER_ON = 0.07;
// a hand going up to the head for a fidget bows out round the side this far (m) at the middle of its way
const IDLE_ROUND = 0.14;
// a hand going across the front of the body bows out this much further in front than the further of its ends (m)
const HAND_ROUND = 0.08;
// (fully so once both its ends are this far (m) to either side of the posture's middle; less, the nearer the middle)
const ROUND_SIDE = 0.06;
// a hand that has set a piece down goes back to rest over this last share of its place (it went in a tenth: 0.2 s for the
// 30-40 cm from the fire to the thigh, a flick at 6 m/s; kept on over the fire for the next piece instead, it kept the
// trunk leaning in, and the other hand's bundle swung out through its own thigh to be held out to it)
const PLACE_BACK = 0.78;
// the fastest a hand doing an action's work moves in the body's own frame (m/s, rad/s): a quick reach (a hand that jumps
// faster takes the arm through whatever lies between, and reads as a pop); with a split or a log in both hands, a
// heavier pace (m/s)
const WORK_SPEED = 2.4, WORK_TURN = 20, WORK_SPEED_HEAVY = 1.5;
// after the last blow the braced hands come up off the ground over this last share of it (they went in its last 15%, 0.4 s:
// the hand off the ground at 3 m/s, the face up from the fire as fast)
const BLOW_OFF = 0.62;
// a long thing carried by its handle (longer than this, m) points this far (rad) above the level, ahead
const STICK_LONG = 0.5, STICK_UP = 0.5;
// seated, a long thing's hand goes this much further along the thigh (of its length) as the trunk leans forward this far
// (radians: the pelvis's tilt and the spine's bend together)
const STICK_LEAN = [0.2, 0.6];
// squatting to reach low (Kingma, Faber, Bakker and van Dieen 2006, Phys Ther 86:1091, fig. 4: a 20 kg box lifted in a squat
// with the back as upright as one can, between the feet: the trunk 42 degrees from vertical with the hands starting 29 cm
// up, 61 with them 5 cm up): the trunk's limit by the hands' height over the ground (rad), what each radian past it costs
// against 5 a metre the hand misses by, setting a thing down (SQUAT_KINDS) under SQUAT_LOW (m); how much lower (m)
// the hips may go than the squat's own, and how far below the level (rad) the head bows over what it looks at
export const squatTrunk = h => (42 + 19 * clamp((0.29 - h) / 0.24, 0, 1)) * Math.PI / 180;
const SQUAT_KINDS = new Set(['place']), SQUAT_TRUNK_W = 3, SQUAT_LOW = 0.35, SQUAT_DROP = 0.14, SQUAT_HEAD_DOWN = 45 * Math.PI / 180;
// a hat set right takes its brim (or a cap's bill) this much toward its side as toward its front: at the side, not before
// the eyes
const HAT_SIDE = 1.6;
// and the head comes level for it, to within this (rad) of the horizontal
const HAT_LEVEL = 0.2;
// and its hand comes in to the edge from this far (m) out beside it
const HAT_IN = 0.12;
// and from there in to the edge without stopping, the finger and thumb closing as it comes onto it: going in this long
// (s) after the reach is all the way up (as the head comes level), taking HAT_CLOSE
const HAT_WAIT = 0.08, HAT_CLOSE = 0.3;
// and the way up to beside the face runs this far forward of straight out to the side (as a share of it): in front of the
// shoulder, at the brim's height
const HAT_FWD = 0.25;
// and this far down (as a share of it): level with the brim, not down onto it from over the head
const HAT_LOW = 0.05;
// a look's distance from the eyes is taken as at least this (m) while the gaze turns to it
const GAZE_NEAR = 0.3;
// seated, with someone passing in front (`makeWay` 0..1 in a frame's extras), the feet are drawn back this far (m)
const MAKE_WAY = 0.2;
// and by angle round the body only while it and the look are within about 60 degrees of the level (the cosine of their
// elevation over this); steeper, as a point
const GAZE_STEEP = 0.5;
// a hand at rest is no further from its shoulder than this share of the arm's length (the elbow bent about 20 degrees)
const REST_REACH = 0.96;
// low down (squatting, kneeling), a thing carried in both hands is held this far past the knees and this far over them (m)
const TWO_LOW_FWD = 0.2, TWO_LOW_UP = 0.14;
// a piece held in both hands, standing: its middle this far in front of the shoulders' line and below it (shares of the
// arm's length): the forearms forward from bent elbows, the piece close in front of the belly, the hands at its ends in
// easy reach
const TWO_CARRY = [0.3, 0.5];
// (low down, its middle this far past the knees and over them (m): the hands under it out past them too, the forearms
// over the thighs, not down between or along them)
const TWO_LOW_MID = [0.26, 0.16];
// (walking with it past someone, a `carryAside` on the walk comes in and goes over this long (s))
const CARRY_ASIDE_EASE = 0.6;
// (and never further below the shoulders' line than this share of the arm's length)
const TWO_REACH = 0.6;
// (each hand carries it this far in from its end (m), its grip going over to that from as it took the piece over this
// share of the lift)
const TWO_END = 0.06, TWO_REGRIP = [0.55, 0.85];
// (and the hands no further than this from its middle (m), a long log held nearer its middle: out at its ends, the elbows
// stood out at the sides, into someone passing)
const TWO_SPREAD = 0.15;
// (and is taken this far in from its ends (m): the hands apart, the arms still inside the knees squatting)
const TWO_TAKE = 0.1;
// (a hand over the piece rather than under it costs this much a metre against a radian of turn)
const TWO_UNDER_W = 20;
// the widest round thing one hand takes in a power grip (m across): maximal power grips are measured on cylinders up to
// 7.6 cm across (Edgren, Radwin & Irwin 2004, Human Factors 46:244-251, 2.5 to 7.6 cm), grip force falling as the
// diameter grows past the hand's own span; a log (10-13 cm) or a split (15-19 cm) is lifted and carried in both hands
export const TWO_HAND_DIAMETER = 0.076;
// going down into a squat or onto a knee, or up again, this slowly or slower (s), a free hand goes to the thigh by the knee
export const SQUAT_HAND_FROM = 1.5;
// (getting up that slowly, the weight first: this share of the time going forward over the feet (the hips RISE_FWD, m)
// before the hips rise)
const RISE_SHIFT = 0.22, RISE_FWD = 0.08;
// blowing on a fire, the head this far back from the point it blows at, across the ground (m): a hat's brim (about 0.2 m)
// clear of a young flame's column; a blow through pursed lips still arrives there (a round jet's speed falls off as about
// 6 nozzle diameters over the distance, Pope 2000, Turbulent Flows, ch. 5: a 1 cm opening, at a third of a metre, a
// fifth of its speed out of the mouth)
export const BLOW_DIST = 0.38;
// (and over to the side of the knee that is down by BLOW_SIDE, and low, BLOW_UP over the point (m): the trunk bent and
// leaning down beside the raised thigh, not folded onto it and not upright over the fire; as far as a kneeling body goes)
export const BLOW_SIDE = 0.1, BLOW_UP = 0.55;
// (the hands braced on the ground for it this much further ahead and out (m))
const BLOW_BRACE = [0.1, 0.05];
// (and on the thigh by the knee where the ground is further from the shoulder than this share of the arm's length, from
// the first to the second)
const BLOW_REACH = [0.9, 1.0];
// low down, an armful is held this far past the knees (m)
const ARMFUL_LOW_FWD = 0.22;
// seated with the hands clasped in the lap, they rest this share of the way from the hips to the knees
const CLASP_AT = 0.62;
// kneeling, a thing carried in the hand on the side of the knee that is down rests this far to its own side of the middle,
// in front of the knees (m)
const KNEEL_CARRY_SIDE = 0.08;
// taking one stick from a bundle in the other hand: the taking hand's grip at least this far along it from the holding
// hand's (m; a hand is about 9 cm across, and at 11 cm the taking hand's wrist and the other's knuckles met as it closed)
const TAKE_GAP = 0.14;
// a bundle held out for the other hand to take from: this far to its own side of the middle, at least this far in front of
// the shoulders, and this much higher (off the thigh it rests along on the raised knee's side) (m)
const PRESENT_SIDE = 0.1, PRESENT_FWD = 0.32, PRESENT_UP = 0.07;
// putting a thing away into a pocket: the hand's way there and its way back (s), and how far (m) its way bows out from the
// thigh, over the pocket's front (it comes down to the pocket from in front of it, not round the side of the hip)
const STOW_IN = 0.65, STOW_OUT = 0.4, STOW_ROUND = 0.08;
// the pocket: its mouth this share of the way down the thigh from the hip joint (the front pocket's opening, below the
// hip's crease: at the hip joint itself, deep in the pelvis, the nearest surface was the side of the hip), the fingers
// tipped into the thigh by this much (of the way along it), and how far (m) the hand slides in over the last share of its
// way there
const POCKET_AT = 0.2, POCKET_TILT = 0.45, POCKET_IN = 0.035, POCKET_SLIDE = 0.35;
// a hand or forearm resting on a leg is kept this far off its (cored) surface (m)
const OFF_LEGS = 0.003;
// bending to reach, what the trunk folding onto the thighs past the soft fold (2.5 cm) costs per metre, against 5 per
// metre a hand misses its target by: the body gives up a little of a low reach rather than fold into its own thighs
const FOLD_W = 8;
// squatting to reach down in front below the knees, how far the knees open outward (the knee's pole turned out by this
// share of the forward direction, beyond the stance's own 0.15)
const CROUCH_SPLAY = 0.15, CROUCH_SPLAY_OWN = 0.25, OWN_SIDE = 0.08;
// a toss: the flights tried (s; the arc's height over the straight line is g T^2 / 8: 6 to 44 cm), the fastest lob a hand
// gives (m/s), the points along a flight checked against what is in the fire, the hand's swing up to the release (s) and its
// follow-through after (s)
const TOSS_FLIGHTS = [0.22, 0.26, 0.3, 0.35, 0.4, 0.46, 0.52, 0.6], TOSS_SPEED_MAX = 4.5, TOSS_SAMPLES = 12, TOSS_SWING = 0.26, TOSS_FOLLOW = 0.12;
// a toss's other release points, round its place to either side of the line to the thrower (rad); and the steepest launch
// an easy underarm lob has (rad): steeper flights are taken only when no flatter one is clear
const TOSS_AZIMUTHS = [0.35, -0.35, 0.7, -0.7], TOSS_LAUNCH = 40 * Math.PI / 180;
// kneeling or squatting, the other heights over its place a toss may be let go from (m; the first is 0.06)
const TOSS_LIFTS = [0.2, 0.34];
// a hand going out to a hand-over rises this much (m) at the middle of its way, over the thigh it rested on; each hand
// holds the thing this far (m) from the meeting point toward its own body
const HANDOVER_RISE = 0.12, HANDOVER_END = 0.035;
// a toss thrown with one hand swings back this far (m) out to that hand's side at its wind-up
const SWING_OUT = 0.07;
// a split or a log tossed in both hands is held by its outer end and this far toward its middle (m, at most; or this share
// of its length): closer together, the upper arms came in against the waist
const BOTH_SPREAD = [0.24, 0.5];
// squatting, a prop put back comes down onto where it rests from this high over it and this far out to its hand's side (m)
const PROP_ABOVE = [0.3, 0.1];
// a forearm's twist kept on its side (twistOnSide): a target asking the twist past the limit stays on this side until
// it asks `hold` (rad) past half a turn, so that the other side is the nearer by twice that; then it goes over, in
// `T` s at least, its speed bell-shaped (`perRad` s more for each radian it goes)
export const TWIST_SIDE = { hold: 10 * Math.PI / 180, T: 0.25, perRad: 0.05 };
const TWIST_LIMIT = 85 * Math.PI / 180;
// (a hand kept on its side that way is turned this much further into the body than the turn over at once would: it
// goes over at once, m)
const TWIST_CLEAR = 0.002;
// (and a hand working with the other, this near it (m), goes over at once: turned over slowly it swept through the other)
const TWIST_NEAR = 0.2;
// warming the hands at a fire, the palms turned this far out to their sides from square to it (as a part of the way to it)
const WARM_TURN = 0.5;
// into or out of a chair, a hand turns from as it was onto the chair's way over this long (s)
const SEAT_TURN_FROM = 0.3;
// a roasting fork being loaded is turned about its shaft so the forearm holding it out is twisted no further than this
// (rad), if it can be, and by the least turn that does
const FORK_TWIST = 60 * Math.PI / 180;

const D2R = Math.PI / 180;
const hash = (n) => { let x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
const noise1 = (t, seed = 0) => { const i = Math.floor(t), f = t - i, u = f * f * (3 - 2 * f); return (hash(i + seed * 101.3) * (1 - u) + hash(i + 1 + seed * 101.3) * u) * 2 - 1; };
const angDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
const yawOf = f => Math.atan2(f[0], f[1]);           // facing [x, z] -> yaw about +y (0 = +z)
const fwdOf = yaw => [Math.sin(yaw), 0, Math.cos(yaw)];
const rightOf = yaw => [-Math.cos(yaw), 0, Math.sin(yaw)];   // the figure's right (its -x turned)
const lerpAng = (a, b, t) => a + angDiff(b, a) * t;

// the figure's measurements, from the rest pose
export function measure(rig) {
  const w = fk(rig, restPose(rig)), R = rig.roles, L = R.sides.L, Rr = R.sides.R;
  const pelvis = w.pos[R.pelvis], hipL = w.pos[L.thigh], knee = w.pos[L.shin], ankle = w.pos[L.foot];
  const toe = L.toes.length ? tailOf(rig, w, L.toes[2] ?? L.toes[0]) : add(ankle, [0, -ankle[1], 0.15]);
  const sh = w.pos[L.upperarm], el = w.pos[L.forearm], wr = w.pos[L.hand];
  const eye = R.eye.L >= 0 ? w.pos[R.eye.L] : w.pos[R.head];
  const tips = L.toes.filter(i => i >= 0).map(i => tailOf(rig, w, i)), toeFwd = tips.length ? Math.max(...tips.map(p => p[2] - ankle[2])) : 0.2;
  const hipOff = sub(hipL, pelvis), thigh = dist(hipL, knee), shin = dist(knee, ankle);
  // standing at ease: the feet about the hips' width apart, the knees soft (4 degrees)
  const stanceSide = Math.abs(hipOff[0]) * 0.95, d4 = Math.sqrt(thigh * thigh + shin * shin + 2 * thigh * shin * Math.cos(4 * D2R));
  const standH = ankle[1] + Math.sqrt(Math.max(0, d4 * d4 - (Math.abs(hipOff[0]) - stanceSide) ** 2 - hipOff[2] ** 2)) - hipOff[1];
  return {
    toeFwd, stanceSide, walkSide: Math.abs(hipOff[0]) * 0.62, standH, forearm: dist(el, wr),
    pelvisH: pelvis[1], hipOff: sub(hipL, pelvis), thigh: dist(hipL, knee), shin: dist(knee, ankle), leg: dist(hipL, knee) + dist(knee, ankle),
    ankleH: ankle[1], ballFwd: Math.max(0.09, (toe[2] - ankle[2]) * 0.7), heelBack: 0.05, footSide: Math.abs(ankle[0]),
    shoulderH: sh[1], shoulderOff: sub(sh, pelvis), arm: dist(sh, el) + dist(el, wr), upperArm: dist(sh, el), eyeH: eye[1], height: eye[1] + 0.11,
    restFoot: { L: w.rot[L.foot], R: w.rot[Rr.foot] }, restHand: { L: w.rot[L.hand], R: w.rot[Rr.hand] },
  };
}

// ---------------------------------------------------------------------------------------------- body states
// A state says where the body is (its ground anchor and facing), its posture's pelvis and spine, the feet, the hands'
// targets and what the head looks at. Postures make states; actions move between them.
function footAt(base, yaw, side, dims, { fwd = 0, out = 0, yawOff = 0, heel = 0, side: lateral = null } = {}) {
  const f = fwdOf(yaw), r = rightOf(yaw), s = side === 'L' ? -1 : 1;
  const p = add(add(base, scale(f, fwd)), scale(r, s * ((lateral ?? dims.footSide * 0.8) + out)));
  return { pos: p, yaw: yaw + s * -0.12 + yawOff, heel, planted: true };
}
export function posture(kind, { base, yaw, dims, opts = {} }) {
  const f = fwdOf(yaw), r = rightOf(yaw);
  const st = { base: base.slice(), yaw, kind, pelvis: null, pelvisPitch: 0, pelvisRoll: 0, spine: { flex: 0, twist: 0, side: 0 }, neckFlex: 0, feet: {}, knees: {}, kneeDown: null };
  if (kind === 'stand') {
    st.pelvis = add(base, [0, dims.standH ?? dims.pelvisH * 0.985, 0]);
    st.feet.L = footAt(base, yaw, 'L', dims, { side: dims.stanceSide }); st.feet.R = footAt(base, yaw, 'R', dims, { side: dims.stanceSide });
  } else if (kind === 'crouch') {
    // a deep squat, heels a little up, the pelvis back over the heels, the back leaning over the knees
    st.pelvis = add(add(base, scale(f, -0.13)), [0, dims.pelvisH * 0.46, 0]);
    // (the feet a little wider than the hips and turned out, so the knees go to either side of the trunk)
    st.pelvisPitch = 20 * D2R; st.spine.flex = 20 * D2R; st.neckFlex = -16 * D2R;
    st.feet.L = footAt(base, yaw, 'L', dims, { fwd: 0.05, out: 0.11, heel: 14 * D2R, yawOff: 0.22 }); st.feet.R = footAt(base, yaw, 'R', dims, { fwd: -0.03, out: 0.11, heel: 18 * D2R, yawOff: -0.22 });
  } else if (kind === 'kneel') {
    // one knee down (the `knee` side), the other foot planted ahead; the down leg's thigh upright, its toes curled under
    const k = opts.knee ?? 'R', o = k === 'L' ? 'R' : 'L', sk = k === 'L' ? -1 : 1;
    const kneePt = add(add(base, scale(f, 0.02)), scale(r, sk * 0.1));
    st.kneeDown = { side: k, pos: kneePt };
    st.pelvis = add(add(base, scale(f, -0.04)), [0, dims.thigh * 0.97 + 0.06, 0]);
    st.pelvisPitch = 8 * D2R; st.spine.flex = 10 * D2R;
    // (the front foot out to the side a little, as at a fire ring: clear of the stones, the knee over it)
    st.feet[o] = footAt(base, yaw, o, dims, { fwd: dims.thigh * 0.2, out: 0.28, yawOff: (o === 'L' ? 1 : -1) * 0.7 });
    // the down foot: behind the knee by the shin's length, its toes on the ground (the heel up)
    const back = sub(kneePt, scale(f, dims.shin * 0.93));
    st.feet[k] = { pos: back, yaw: yaw, heel: 62 * D2R, planted: true, toesDown: true };
  } else if (kind === 'sit') {
    // in a camp chair: the pelvis on the seat, leaning back on it, thighs forward, feet on the ground ahead
    const at = opts.at;
    st.pelvis = add(add(at, [0, 0.06, 0]), scale(f, -0.06));
    st.pelvisPitch = -14 * D2R; st.spine.flex = 4 * D2R; st.neckFlex = 6 * D2R;
    const fb = add(base, scale(f, 0.0));
    st.feet.L = footAt([fb[0], base[1], fb[2]], yaw, 'L', dims, { fwd: 0.46, out: 0.05 }); st.feet.R = footAt([fb[0], base[1], fb[2]], yaw, 'R', dims, { fwd: 0.43, out: 0.06 });
  }
  return st;
}
const cloneState = s => JSON.parse(JSON.stringify(s));
function blendState(a, b, u) {
  const s = cloneState(b);
  s.base = lerp(a.base, b.base, u); s.yaw = lerpAng(a.yaw, b.yaw, u);
  s.pelvis = lerp(a.pelvis, b.pelvis, u); s.pelvisPitch = a.pelvisPitch + (b.pelvisPitch - a.pelvisPitch) * u; s.pelvisRoll = a.pelvisRoll + (b.pelvisRoll - a.pelvisRoll) * u;
  for (const k of ['flex', 'twist', 'side']) s.spine[k] = a.spine[k] + (b.spine[k] - a.spine[k]) * u;
  s.neckFlex = a.neckFlex + (b.neckFlex - a.neckFlex) * u;
  return s;
}

// ---------------------------------------------------------------------------------------------- the performer
export function createPerformer(rig, { actor = 'actor', actions, ground = () => 0, objects = {}, seed = 1, start = null, idle = {}, capsules = null, hazard = null, stow = [] }) {
  const dims = measure(rig), R = rig.roles;
  const acts = actions.slice().sort((a, b) => a.t0 - b.t0);
  const G = (p) => [p[0], ground(p[0], p[2]), p[2]];
  // where each object is when nobody holds it: its rest pose, then wherever it was put down
  const placedAt = new Map();
  const holds = new Map();          // item -> { hand, offset }
  const twoHands = new Map(), twoWay = new Map();       // item held in both hands -> the other hand's { hand, offset, grip }
  // (things put away, in time order; and which hand put each away, once it has)
  const stows = (stow ?? []).filter(x => x && x.item != null && Number.isFinite(x.t)).slice().sort((a, b) => a.t - b.t), stowedBy = new Map();
  // (whether the figure has hair hanging down its back: a capsule of the group 'hair')
  const hairBehind = !!capsules?.caps?.some(c => c.group === 'hair');
  // (where a trouser pocket's mouth faces, in each thigh's own frame: forward and a little out to its side as the figure
  // stands at rest, facing +z with its right toward -x: a front pocket, on the front of the thigh)
  const pocketDir = {};
  { const W0 = fk(rig, restPose(rig)); for (const h of ['L', 'R']) pocketDir[h] = qrot(qconj(W0.rot[R.sides[h].thigh]), normalize([h === 'L' ? 0.3 : -0.3, 0, 0.95])); }
  const objNow = (id) => {
    const h = holds.get(id);
    if (h && handNow[h.hand]) return pmul(handNow[h.hand], h.offset);
    return objPose(id);
  };
  const objPose = (id) => {
    if (placedAt.has(id)) return placedAt.get(id);
    const o = objects[id]; if (o?.pose) return { pos: o.pose.pos, rot: o.pose.quat ?? o.pose.rot };
    return null;
  };

  // ---- each action's start and end states, chained: an action starts where the last one ended
  // where the figure starts: standing at `start` ({ pos: [x, z], facing: [x, z] }), else where its first walk begins
  const first = acts[0];
  const p0 = start?.pos ?? first?.target?.path?.[0] ?? [0, 0], f0 = start?.facing ?? [0, 1];
  let cur = posture('stand', { base: G([p0[0], 0, p0[1]]), yaw: yawOf(f0), dims });
  if (!start && first?.kind === 'sit') cur = posture('sit', { base: G([first.target.at[0], 0, first.target.at[2]]), yaw: yawOf(first.target.facing), dims, opts: { at: first.target.at } });
  // (the armrests' grips under the hands that are free to take them)
  const freeGrips = chair => ['L', 'R'].filter(h => ![...holds.values()].some(v => v.hand === h)).map(h => chair.grips[h]);
  const segs = [];
  for (const [i, a] of acts.entries()) {
    const s = makeSegment(a, cur, acts[i + 1]);
    s.prev = segs[segs.length - 1] ?? null; if (s.prev) s.prev.next = s;
    // (just sat down: the first moments of what follows are the settling back into the chair)
    if (s.prev?.settleUntil > a.t0) { const own = s.at, sat = s.prev; s.settling = sat; s.at = t => (t < sat.settleUntil ? sat.at(t) : own(t)); }
    // (getting ready to stand: the last second seated draws the feet back and the bottom forward)
    if (s.prepared && s.prev) prepareTail(s.prev, s);
    segs.push(s); cur = s.end;
  }
  function prepareTail(p, s) {
    const orig = p.at, T1 = p.a.t1, T0 = Math.max(p.a.t0 + (p.kind === 'sit' && p.chair ? (p.a.t1 - p.a.t0) * 0.9 : 0), T1 - 1.0);
    p.prepT0 = T0; p.prepUseArms = s.useArms; p.prepChair = s.chair;
    p.at = t => {
      const b = orig(t); if (t < T0) return b;
      const u = clamp((t - T0) / Math.max(1e-3, T1 - T0), 0, 1), e = smoother(u), q = cloneState(b), P = s.prepared;
      q.pelvis = lerp(b.pelvis, P.pelvis, e); q.pelvisPitch = b.pelvisPitch + (P.pelvisPitch - b.pelvisPitch) * e;
      for (const k of ['flex', 'twist', 'side']) q.spine[k] = b.spine[k] + (P.spine[k] - b.spine[k]) * e;
      q.neckFlex = b.neckFlex + (P.neckFlex - b.neckFlex) * e;
      // (the feet drawn back one after the other, sliding a little off the ground)
      for (const [h, u0] of [['L', 0.05], ['R', 0.4]]) {
        const w = smooth((u - u0) / 0.45), A = b.feet[h], B = P.feet[h];
        q.feet[h] = { pos: lerp(A.pos, B.pos, w), yaw: lerpAng(A.yaw ?? b.yaw, B.yaw ?? b.yaw, w), heel: 0, lift: Math.sin(Math.PI * clamp((u - u0) / 0.45, 0, 1)) * 0.02, planted: w <= 0 || w >= 1 };
      }
      return q;
    };
  }
  function makeSegment(a, start, next = null) {
    const T = a.target ?? {}, d = a.t1 - a.t0;
    const seg = { a, start, end: start, kind: a.kind };
    switch (a.kind) {
      case 'walk': {
        const path = T.path.map(p => G([p[0], 0, p[1]]));
        // (a walk that sets off in a very different direction turns on the spot first)
        const yaw0 = path.length > 1 ? yawOf([path[1][0] - path[0][0], path[1][2] - path[0][2]]) : start.yaw;
        const dYaw = Math.abs(angDiff(yaw0, start.yaw));
        let from = start, tw = a.t0;
        if (dYaw > 0.7) {
          const turnT = Math.min((a.t1 - a.t0) * 0.35, 0.25 + dYaw * 0.22);
          const pivot = posture('stand', { base: start.base, yaw: yaw0, dims });
          seg.pivot = { from: start, to: pivot, t0: a.t0, t1: a.t0 + turnT };
          from = pivot; tw = a.t0 + turnT;
        }
        // (the steps, the rolling feet, the pelvis and the arms from the gait cycle's curves: daedala/character/gait)
        const plan = planGait(path, from, tw, a.t1, dims, { seed: seed * 7 + Math.round(a.t0 * 10), ground });
        seg.plan = plan;
        const e = gaitAt(plan, a.t1); delete e.arms; delete e.gait; delete e.phase; e.pelvisYaw = 0;
        seg.end = e;
        seg.at = t => (seg.pivot && t < seg.pivot.t1 ? turnState(seg.pivot.from, seg.pivot.to, (t - seg.pivot.t0) / (seg.pivot.t1 - seg.pivot.t0), dims) : gaitAt(plan, t));
        break;
      }
      case 'turn': {
        let yaw1 = yawOf(T.facing);
        // (turning to a chair before sitting in it: half of the way round to the seat's facing here, the rest while
        // stepping back to it, so the sitter backs into the seat)
        if (next?.kind === 'sit' && next.target?.at && next.target?.facing) {
          const sy = yawOf(next.target.facing); let dT = angDiff(sy, start.yaw);
          if (Math.abs(dT) > 2.7) dT = (hash(seed * 5 + a.t0) < 0.5 ? 1 : -1) * Math.abs(dT);
          yaw1 = start.yaw + dT / 2;
        }
        const end = posture('stand', { base: start.base, yaw: yaw1, dims });
        seg.end = end; seg.at = t => turnState(start, end, (t - a.t0) / d, dims);
        break;
      }
      case 'crouch': case 'kneel': case 'sit': {
        // (a sit with no seat is staying seated: a wait in the chair)
        if (a.kind === 'sit' && !T.at) { seg.end = start; seg.at = () => start; break; }
        let end;
        if (a.kind === 'sit') { const base = G([T.at[0] + T.facing[0] * 0.14, 0, T.at[2] + T.facing[1] * 0.14]); end = posture('sit', { base, yaw: yawOf(T.facing), dims, opts: { at: T.at } }); }
        else end = posture(a.kind, { base: start.base, yaw: start.yaw, dims, opts: { knee: T.knee ?? 'R' } });
        if (start.kind === end.kind && a.kind === 'sit') { seg.end = start; seg.at = () => start; break; }
        if (a.kind === 'sit') {
          // sitting down into a chair: a step back, a reach for the armrests, the trunk forward as the hips go down,
          // the seat taken gently, then back into it (daedala/character/seat)
          const chair = Seat.chairOf({ at: T.at, facing: T.facing, armrest: T.armrest ?? null });
          end.chair = chair; end.feet.L.pos[1] = G(end.feet.L.pos)[1]; end.feet.R.pos[1] = G(end.feet.R.pos)[1];
          const prepared = Seat.prepareRise(end, dims, chair);
          for (const h of ['L', 'R']) prepared.feet[h].pos = G(prepared.feet[h].pos);
          seg.chair = chair; seg.useArms = !!chair.grips && hash(seed * 13 + a.t0) < 0.65; seg.end = end;
          // (with an action after it that stays seated where it is, the seat is taken at the end of this one and the
          // settling back runs on into that one: sitting down at a person's pace, 2-3 s, inside a window of 1.5 s)
          const stays = next && Math.abs(next.t0 - a.t1) < 1e-6 && (next.kind === 'sit' ? !next.target?.at : SEATED_AFTER.has(next.kind));
          seg.timing = Seat.sitTiming(d, stays ? (next.t1 - next.t0) * 0.5 : 0);
          seg.settleUntil = a.t0 + seg.timing.end * d;
          seg.at = t => { const u = Math.min((t - a.t0) / d, seg.timing.end), st = Seat.sitState(start, end, u, dims, prepared, seg.timing); if (seg.useArms && smooth((u - seg.timing.reach[0]) / seg.timing.reach[1]) > 0.8 && u < seg.timing.on + 0.05) st.supportHands = freeGrips(chair); return st; };
          break;
        }
        seg.end = end; seg.at = t => transitionState(start, end, (t - a.t0) / d, dims);
        break;
      }
      case 'stand': {
        if (start.kind === 'sit' && start.chair) {
          // standing up out of a chair: prepared in the last moments seated (the feet drawn back, the bottom forward,
          // the hands to the armrests or the thighs), then the four phases (daedala/character/seat)
          const prepared = Seat.prepareRise(start, dims, start.chair);
          for (const h of ['L', 'R']) prepared.feet[h].pos = G(prepared.feet[h].pos);
          const mid = scale(add(prepared.feet.L.pos, prepared.feet.R.pos), 0.5);
          const end = posture('stand', { base: G(mid), yaw: start.yaw, dims });
          end.feet.L = { ...prepared.feet.L }; end.feet.R = { ...prepared.feet.R };
          seg.prepared = prepared; seg.chair = start.chair; seg.useArms = !!start.chair.grips && hash(seed * 17 + a.t0) < 0.6; seg.end = end;
          seg.at = t => { const u = (t - a.t0) / d, st = Seat.riseState(prepared, end, u, dims); if (seg.useArms && u < 0.5) st.supportHands = freeGrips(seg.chair); return st; };
          break;
        }
        let base = start.base;
        if (start.kind === 'sit') base = add(start.base, scale(fwdOf(start.yaw), 0.16));
        const end = posture('stand', { base, yaw: start.yaw, dims });
        seg.end = end; seg.at = t => transitionState(start, end, (t - a.t0) / d, dims, { slow: d >= SQUAT_HAND_FROM });
        break;
      }
      default: seg.end = start; seg.at = () => start;
    }
    // a wait of more than a few seconds (seated, standing or crouched, the hands free) gets its own idle life: shifts
    // on the seat or from foot to foot, the hands to the fire, rubbed, clasped, the hat, a scratch, the ankles crossed
    // (daedala/character/idle; seeded by the actor and the moment)
    const holdKinds = new Set(['wait', 'look-at']);
    if ((holdKinds.has(a.kind) || (a.kind === 'sit' && !T.at)) && d > 6 && idle !== false && ['sit', 'stand', 'crouch'].includes(start.kind)) {
      seg.idle = idlePlan(a.t0, a.t1, seed * 97 + Math.round(a.t0 * 10), { posture: start.kind, warmth: idle.warmthAt?.(a.t0) ?? 0, busy: T.idle ? 0.3 : 0, kinds: idle.kinds?.[start.kind] ?? null });
    }
    return seg;
  }

  // ---- the hands' work over an action: what each hand does as a function of time (u = 0..1 over the action)
  // returns { L, R: { pos, rot, w, grip, gripW } | null } (null: the hand is free: carrying or relaxed decides)
  function handWork(seg, t, frame) {
    const a = seg.a, T = a.target ?? {}, u = clamp((t - a.t0) / (a.t1 - a.t0), 0, 1), out = {};
    if (seg.prepT0 != null && t >= seg.prepT0) {
      // getting ready to stand: the hands go to the armrests (or the thighs) in the last moments seated
      const v = smooth((t - seg.prepT0) / Math.max(1e-3, (a.t1 - seg.prepT0) * 0.8));
      for (const h of ['L', 'R']) {
        if ([...holds.values()].some(v => v.hand === h)) continue;
        const H = Seat.hands(seg.prepChair, 'rise', 0, h, frame, { useArms: seg.prepUseArms, above: thighTop(h, frame) });
        // (from where it rests (an armrest's end) onto a thigh: up first and over the thigh's top, not across its side)
        if (H) out[h] = { pos: seg.prepUseArms ? lerp(frame.restHand[h].pos, H.pos, v) : Seat.liftedWay(frame.restHand[h].pos, H.pos, v), rot: qslerp(frame.restHand[h].rot, gripRot(h, frame, seg.prepUseArms), v), w: 1, grip: gripPose(rig, h, { kind: seg.prepUseArms ? 'power' : 'relaxed', radius: 0.012 }), gripW: v, prep: true, noReach: true };
      }
    }
    const shoulderMid = frame.chest;
    const fwd = fwdOf(frame.state.yaw), right = rightOf(frame.state.yaw);
    const ease = (x, a0, a1) => smoother((x - a0) / (a1 - a0));
    switch (a.kind) {
      case 'pick': {
        // gathering into one hand: the right hand picks, lifts it to the left hand in front of the belly, which takes it
        // (a bundle grows in the left hand); picking with both hands: a split or a log lifted to the body; a prop: the
        // right hand alone
        const ids = T.pieces ?? [T.prop];
        const main = ids[Math.floor(ids.length / 2)], o = objects[main] ?? {}, p = objNow(main);
        if (!p) break;
        const gather = T.hold === 'one-hand' && T.hand === 'L';
        const hands = T.hand === 'both' ? ['L', 'R'] : ['R'];
        // (a piece too big for one hand, lifted and carried in both: TWO_HAND_DIAMETER; an armful of sticks is gathered)
        const lift2 = T.hand === 'both' && T.hold === 'two-hands';
        // (standing, in front of the belly; low down, in front of the knees and a little over them, below the bowed face:
        // squatting, the bundle's hand comes in to it from where it rests, past its own knee)
        const low = frame.state.kind === 'crouch' || frame.state.kind === 'kneel';
        // (squatting with sticks in the left hand already, resting past its knee: the right hand brings the new ones to it
        // where it is, beside it on its right; the left moving out to meet it, under the chest bowed over the ground, laid its
        // forearm against the chest or along its own thigh)
        const heldL = low && gather && [...holds.values()].some(v => v.hand === 'L');
        const restL = heldL ? carryPose('L', 'one-hand', frame, o) : null;
        const meet = heldL ? add(restL.pos, scale(right, GATHER_BESIDE)) : low ? add(add(kneesOf(frame), scale(fwd, GATHER_MEET[0])), [0, GATHER_MEET[1], 0]) : add(add(shoulderMid, scale(fwd, 0.3)), [0, -0.36, 0]);
        hands.forEach((h, k) => {
          // (a roasting fork is held near its handle's end: its local -Y; it is taken where its shaft is easiest to reach
          // (nearest the shoulder, between 9 cm up the handle and just past its middle), and the hand slides down to the
          // handle as it is lifted)
          // (with both hands, each takes the end on its own side: the right hand the end that lies to the right)
          // (squatting, nearer the middle: the arms come down between the knees)
          const spread = frame.state.kind === 'crouch' ? 0.17 : 0.28;
          if (T.hand === 'both' && seg.bothSide == null) { const axp = qrot(p.rot, [0, 1, 0]); seg.bothSide = dot(axp, right) >= 0 ? 1 : -1; }
          // (a piece lifted in both is taken towards its ends, TWO_TAKE in from them: taken near the middle, the hands came
          // up from it side by side and into each other as they went out to where they carry it)
          const along = lift2 ? (h === 'R' ? 1 : -1) * (seg.bothSide ?? 1) * Math.min(TWO_SPREAD, Math.max((o.length ?? 0.4) * spread, (o.length ?? 0.4) / 2 - TWO_TAKE)) : T.hand === 'both' ? (h === 'R' ? 1 : -1) * (seg.bothSide ?? 1) * (o.length ?? 0.4) * spread : T.hold === 'stick' ? -(o.length ?? 0.9) / 2 + 0.09 : 0;
          if (T.hold === 'stick' && seg.takeAt == null) {
            const ax = qrot(p.rot, [0, 1, 0]), sh = frame.shoulder[h], lo = along, hi = 0.05;
            // (the reach measured from a point a little in front of the shoulder and below it: where a crouching hand
            // is comfortable)
            const C = add(add(sh, scale(fwd, 0.15)), [0, -0.3, 0]);
            seg.takeAt = clamp(dot(sub(C, p.pos), ax), lo, hi);
          }
          const takeAt = T.hold === 'stick' ? seg.takeAt : along;
          // (a round stick lying on the ground is taken from above: of the grip's turns about the stick (it looks the
          // same turned) and the two ways along it, the one with the palm most nearly down and the fingers pointing on
          // away from the shoulder; chosen once, as the hand sets off)
          // (and so is a bundle of tinder lying on the ground: a loose ball, the hand closing on it from above)
          const round = (o.type === 'kindling' || o.type === 'stick' || o.type === 'tinder') && T.hold !== 'stick' && T.hand !== 'both';
          if (round && !seg.roundTake?.[h]) (seg.roundTake ??= {})[h] = roundTake(h, p, along, frame.shoulder[h]);
          // (taken in both hands: each from above with its wrist out on its own side, so the hands never cross as they lift)
          if (T.hand === 'both' && !seg.roundTake?.[h]) (seg.roundTake ??= {})[h] = roundTake(h, p, along, frame.shoulder[h], scale(right, h === 'L' ? -1 : 1), lift2);
          const turn = round || T.hand === 'both' ? seg.roundTake[h] : null;
          // (taken end for end, a piece lifted in both is still taken at the hand's own end)
          const atG = lift2 && turn?.flip?.[0] === 1 ? -along : along;
          const grip = gripFor(h, o, { at: atG, twist: turn?.twist ?? 0, both: lift2 }), take = takeAt !== along ? gripFor(h, o, { at: takeAt }) : grip;
          const tgt = pmul({ pos: p.pos, rot: turn ? qmul(p.rot, turn.flip) : p.rot }, pinv(take.offset));
          const above = { pos: add(tgt.pos, [0, 0.12, 0]), rot: tgt.rot };
          const from = seg.handStart?.[h] ?? frame.restHand[h];
          let pose;
          if (u < 0.36) pose = lerpPose(from, above, ease(u, 0, 0.36));
          else if (u < 0.5) pose = lerpPose(above, tgt, ease(u, 0.36, 0.5));
          else {
            // (a log, heavy, is lifted straight to where it is held low, past the knees: lifted to the chest's carry squatting,
            // the trunk folded down onto the thighs under it; a split goes up to the chest's carry, the hands coming together
            // from its ends without crossing however it lay)
            // (in both hands, the piece itself is brought to where both hold it, laid across in front (twoHandCarry): each hand
            // where its own grip has it; carried each to its own place, the piece hung from one of them)
            // (in both hands: once both have it, each hand's grip goes over from where it took the piece to where it carries
            // it (twoHandGrips), as the piece comes up to where both carry it)
            const two = lift2 ? liftInBoth(seg, main, o, frame, u) : null;
            if (two?.second) twoHands.set(main, { ...twoHands.get(main), offset: two.second });
            const dest = gather ? { pos: heldL ? meet : add(meet, scale(right, 0.05)), rot: tgt.rot } : lift2 ? (two ? pmul(two.P, pinv(two.hand === h ? two.first : two.second)) : tgt)
              : carryPose(h, T.hold, frame, o, { lifting: o.type !== 'log', picking: true });
            if (two && two.hand === h) seg.twoRegrip = { id: main, offset: two.first, u0: TWO_REGRIP[0], u1: TWO_REGRIP[1] };
            pose = lerpPose(tgt, dest, ease(u, 0.52, gather ? 0.8 : 0.95));
            if (gather && u > 0.86) pose = lerpPose(dest, frame.restHand[h], ease(u, 0.86, 1));
          }
          // (sliding down the shaft: the grip's offset from the one it was taken by to the handle's, 55% to 90% of the pick)
          // (from the grip it was really taken by)
          const hd = holds.get(main); if (take !== grip && hd?.hand === h && !seg.takenOff) seg.takenOff = hd.offset;
          // (a loose bundle (tinder) is drawn into the closing hand, into the palm as the grip has it, however near the hand
          // came to it: where the reach fell a few centimetres short it hung beside the open fingers the whole way)
          if (o.type === 'tinder' && hd?.hand === h && !seg.bundledOff) seg.bundledOff = hd.offset;
          const regrip = lift2 ? (holds.get(main)?.hand === h && u >= 0.5 ? seg.twoRegrip ?? null : null) : take !== grip && seg.takenOff ? { id: main, offset: lerpPose(seg.takenOff, grip.offset, ease(u, 0.55, 0.9)), u0: 0.55, u1: 0.9 }
            : seg.bundledOff ? { id: main, offset: lerpPose(seg.bundledOff, grip.offset, ease(u, 0.5, 0.64)), u0: 0.5, u1: 0.64 } : null;
          // (several taken in one grab are drawn together in the closing hand as it lifts: each slides to lie along the one
          // taken by the middle, side by side, keeping where along it it was, so none is left hanging off where it lay)
          let together = null;
          if (ids.length > 1 && u >= 0.5) {
            const mh = holds.get(main);
            if (mh?.hand === h) {
              seg.gathered = seg.gathered ?? {};
              const ax = qrot(mh.offset.rot, [0, 1, 0]), across = normalize(reject(qrot(mh.offset.rot, [1, 0, 0]), ax));
              together = ids.filter(id => id !== main && holds.get(id)?.hand === h).map((id, k) => {
                const hd = holds.get(id), base = (seg.gathered[id] ??= hd.offset);
                const along = dot(sub(base.pos, mh.offset.pos), ax), side = (k % 2 ? 1 : -1) * (Math.floor(k / 2) + 1) * GATHER_GAP;
                const packed = { pos: add(mh.offset.pos, add(scale(ax, along), scale(across, side))), rot: mh.offset.rot };
                return { id, offset: lerpPose(base, packed, ease(u, 0.55, 0.8)), u0: 0.55, u1: 0.8 };
              });
            }
          }
          out[h] = { ...pose, w: 1, grip: take.fingers, gripW: gather && u > 0.86 ? 1 - ease(u, 0.86, 0.92) : ease(u, 0.42, 0.5), grasp: u >= 0.5 && u < 0.86 ? ids : null, regrip, regrips: together };
        });
        if (gather) {
          const fromL = seg.handStart?.L ?? frame.restHand.L, carryL = carryPose('L', 'one-hand', frame, o);
          const mL = heldL ? restL : { pos: add(meet, scale(right, -0.05)), rot: handRot('L', normalize(add(fwd, [0, -0.3, 0])), right, frame) };
          let pl;
          if (u < 0.62) pl = fromL; else if (u < 0.82) pl = lerpPose(fromL, mL, ease(u, 0.62, 0.82)); else pl = lerpPose(mL, carryL, ease(u, 0.88, 1));
          out.L = { ...pl, w: 1, grip: gripPose(rig, 'L', { kind: 'power', radius: 0.022 }), gripW: 1, receive: u >= 0.85 ? ids : null };
        }
        break;
      }
      case 'place': {
        // from a bundle in the other hand: the placing hand takes one stick from it first; then in from above the spot,
        // set down exactly, let go (at 72% of the action: the fuel's tPlace), back
        const id = T.piece, hs = T.hand === 'both' ? ['L', 'R'] : [T.hand];
        const fin = { pos: T.pose.pos, rot: T.pose.quat };
        const o = objects[id] ?? {};
        const hold = holds.get(id);
        const fromBundle = hold && T.hand !== 'both' && hold.hand !== T.hand;
        // (into a fire that is burning where it goes: held by the end that stays out of the heat, brought in low from
        // outside, let go from outside the hot zone a little before its time so it slides or drops the rest of the way,
        // the hand pulled back quickly with a flinch; daedala/character/hazard)
        const L_ = o.length ?? 0.3, tPlace = a.t0 + 0.72 * (a.t1 - a.t0);
        if (seg.hot == null) { const mode = hazard?.mode?.(id) ?? 'toss'; seg.hot = !!hazard?.at && mode !== 'none' && hazard.at(fin.pos, tPlace) > (hazard.hot ?? 4); seg.drop = mode === 'drop'; }
        const hot = seg.hot;
        if (hot && !seg.far) {
          seg.far = farEndGrip({ pos: fin.pos, quat: fin.rot }, L_, hazard.at, tPlace, { centre: hazard.centre ?? [0, 0, 0], inset: 0.07 });
          // (a stick taken from a bundle in the other hand is taken by the end that sticks out of it, away from the body,
          // and tossed held by that end: reaching for the end tucked against the body takes the arm into the trunk)
          if (fromBundle) {
            const cur = objNow(id), ax = qrot(cur.rot, [0, 1, 0]), half = L_ / 2;
            const out = dist(add(cur.pos, scale(ax, half)), frame.chest) >= dist(sub(cur.pos, scale(ax, half)), frame.chest) ? 1 : -1;
            seg.far = { ...seg.far, along: out * Math.abs(seg.far.along) };
          }
        }
        // (where it is let go from is chosen for a moment about this long before tPlace; the flight's own time is the toss's)
        const glideT = hot ? Math.min(0.3, 0.12 * (a.t1 - a.t0)) : 0, uRel0 = 0.72 - glideT / (a.t1 - a.t0);
        hs.forEach((hh, k) => {
          // (a stick is held a hand's width from whichever end is nearer the one setting it: the top of one leaning in
          // from across the fire, the foot of one leaning in on this side)
          // (a stick going in is held near its top end, which leans in nearest the middle: its foot is on the ground)
          let at = T.hand === 'both' ? (k ? 1 : -1) * L_ * 0.28 : L_ * 0.5 - 0.05;
          // (careful: by the far end, both hands on the outer half)
          if (hot) at = T.hand === 'both' ? seg.far.along - (k ? 0 : Math.sign(seg.far.along) * Math.min(BOTH_SPREAD[0], L_ * BOTH_SPREAD[1])) : seg.far.along;
          if (hot && !seg.rel) {
            const pickRel = () => {
              // (no nearer than an arm's length in front of where one stands or crouches: tossed from there if the heat allows
              // nearer)
              const C_ = hazard.centre ?? [0, 0, 0], standing = frame.state.kind === 'stand', ax_ = qrot(fin.rot, [0, 1, 0]);
              const gp = add(fin.pos, scale(ax_, seg.far.along)), rG = Math.hypot(gp[0] - C_[0], gp[2] - C_[2]), rS = Math.hypot(frame.state.base[0] - C_[0], frame.state.base[2] - C_[2]);
              // (standing, bent a little at the hips with the arm forward and down: let go from below the hips, the hand no
              // further in front than a standing body reaches without folding over (a lob, not a lunge))
              const reachD = standing ? dims.arm * 0.5 + 0.12 : 0.5;
              const minOut = Math.max(0, rS - reachD - rG);
              // (a stick into a young fire is set down on its place by hand, quickly, and let go there when the heat at the
              // hand there is under what counts as hot (`hazard.hot`); else, where the hand may be for a moment (`limit`), let
              // go straight over its place, as little above it as clears what is already there (`hazard.clear`), to drop
              // onto it; else it is tossed like the rest)
              const relAt = tPlace - glideT;
              let D_ = seg.drop ? safeRelease({ pos: fin.pos, quat: fin.rot }, { along: seg.far.along, at: hazard.at, t: relAt, limit: hazard.limit ?? 9, centre: C_, toward: frame.state.base, min: 0, max: 0, lift: 0 }) : null;
              if (D_ && D_.hazard > (hazard.hot ?? 4)) {
                D_ = null;
                for (let up = 0.03; up <= 0.3 + 1e-9 && !D_; up += 0.03) {
                  const pose = { pos: add(fin.pos, [0, up, 0]), quat: fin.rot };
                  if (hazard.clear && !hazard.clear(id, pose, relAt)) continue;
                  const d = safeRelease({ pos: fin.pos, quat: fin.rot }, { along: seg.far.along, at: hazard.at, t: relAt, limit: hazard.peak ?? hazard.limit ?? 9, centre: C_, toward: frame.state.base, min: 0, max: 0, lift: up });
                  // (a moment's reach over the fire: under the brief peak a hand may take, `hazard.peak`, else the limit)
                  D_ = d.hazard <= (hazard.peak ?? hazard.limit ?? 9) ? { ...d, dropped: true } : null;
                  if (!D_) break;
                }
              }
              const R_ = D_ && (D_.dropped || D_.hazard <= (hazard.hot ?? 4)) ? D_
                : safeRelease({ pos: fin.pos, quat: fin.rot }, { along: seg.far.along, at: hazard.at, t: relAt, limit: hazard.limit ?? 9, centre: C_, toward: frame.state.base, min: minOut, max: Math.max(minOut, hazard.reach ?? 0.32), lift: standing ? Math.max(0.15, dims.pelvisH * 0.95 - (gp[1] - frame.state.base[1])) : 0.06, rise: standing ? 0 : TOSS_RISE });
              // (let go from rest straight over its place, it falls the rest of the way: the fall's own time)
              // (set down on its place by hand where the heat allows it: no flight at all)
              seg.rel = R_ === D_ && D_.dropped && dist(R_.pose.pos, fin.pos) > 0.005 ? { ...R_, T: Math.max(1 / 60, tossTime({ pos: R_.pose.pos }, { pos: fin.pos })), drop: true } : R_;
              if (!(seg.drop && R_ === D_)) {
                // (tossed: from further off, held as a hand holds a thing it is about to lob, pointing from the hand to the
                // fire and a little down, the end it is held by toward oneself, from the same point; it turns to how it lies
                // in its flight. From nearer, let go lying as it will lie. Either way, if `hazard.clear(piece, pose, t)` says
                // the piece would be in what is already in the fire there, held pointing at the fire and tipped up more until
                // it is not)
                // (from a release `Rv`: held pointing at the fire and a little down (tipped up more if need be), or as it is
                // let go; far out, pointing first)
                const posesFrom = (Rv, end) => {
                  const ax0 = qrot(Rv.pose.quat, [0, 1, 0]), gRel = add(Rv.pose.pos, scale(ax0, seg.far.along));
                  const toF = normalize([C_[0] - gRel[0], 0, C_[2] - gRel[2]]);
                  const pointing = tilt => { const axN = scale(normalize(add(toF, [0, tilt, 0])), seg.far.along >= 0 ? -1 : 1); return { pos: sub(gRel, scale(axN, seg.far.along)), quat: qmul(qbetween(ax0, axN), Rv.pose.quat) }; };
                  const far = Math.hypot(Rv.pose.pos[0] - fin.pos[0], Rv.pose.pos[2] - fin.pos[2]) > TOSS_TURN_FROM;
                  // (last, let go already lying as it will lie, from the same point: its flight a pure arc, its ends sweeping
                  // nothing as it comes down)
                  const asLies = { pos: Rv.pose.pos, quat: fin.rot };
                  const more = hazard.clear ? [pointing(-0.12), pointing(0.1), pointing(0.35), pointing(0.7), asLies] : [];
                  return (far ? [pointing(-0.3), ...(hazard.clear ? end : []), ...more] : [...end, Rv.pose, ...more]).map(pose => ({ R: Rv, pose }));
                };
                // (or let go lying as it will lie, drawn back along its own line toward its outer end until the hand is out of
                // the heat: it slides in end first, along itself, past nothing)
                const axOut = scale(qrot(fin.rot, [0, 1, 0]), Math.sign(seg.far.along) || 1), endOn = [];
                // (only when its outer end points back toward the one throwing it, and the hand there is within their reach)
                const B0_ = frame.state.base, toT = normalize([B0_[0] - fin.pos[0], 0, B0_[2] - fin.pos[2]]), hzOut = normalize([axOut[0], 0, axOut[2]]);
                if (hazard.clear && hzOut[0] * toT[0] + hzOut[2] * toT[2] > 0.6) for (let k = 1; k <= 10; k++) {
                  const D = 0.05 * k, pose = { pos: add(fin.pos, scale(axOut, D)), quat: fin.rot }, g = add(pose.pos, scale(axOut, Math.abs(seg.far.along)));
                  if (Math.hypot(g[0] - B0_[0], g[2] - B0_[2]) < reachD - 0.05) break;
                  if (hazard.at(g, tPlace - glideT) <= (hazard.limit ?? 9)) { if (Math.hypot(g[0] - B0_[0], g[2] - B0_[2]) <= reachD + 0.15) endOn.push(pose); break; }
                }
                // (and the same from release points round the place to either side of the line to the thrower (TOSS_AZIMUTHS),
                // where the hand there is within their reach: coming in from the side, past what leans in on the near side)
                const about = a => { const b = sub(B0_, C_), c = Math.cos(a), sn = Math.sin(a); return add(C_, [b[0] * c + b[2] * sn, 0, -b[0] * sn + b[2] * c]); };
                const aside = hazard.clear ? TOSS_AZIMUTHS.map(a => safeRelease({ pos: fin.pos, quat: fin.rot }, { along: seg.far.along, at: hazard.at, t: relAt, limit: hazard.limit ?? 9, centre: C_, toward: about(a), min: minOut, max: Math.max(minOut, hazard.reach ?? 0.32), lift: standing ? Math.max(0.15, dims.pelvisH * 0.95 - (gp[1] - frame.state.base[1])) : 0.06, rise: standing ? 0 : TOSS_RISE }))
                  .filter(Rv => { const g = add(Rv.pose.pos, scale(qrot(Rv.pose.quat, [0, 1, 0]), seg.far.along)); return Rv.hazard <= (hazard.limit ?? 9) && Math.hypot(g[0] - B0_[0], g[2] - B0_[2]) <= reachD + 0.15; }) : [];
                // (and, low down (kneeling, squatting), from higher up, where the heat allows: a lob from the chest clears what
                // stands in the fire with a flatter, quicker flight than one from the knee, which has to go nearly straight up
                // to come down over it; last, so they are taken only when they lower the launch)
                // (as far out as the low release from the line to the thrower is, if that is further: higher up, a kneeling
                // body reaches as far)
                const reachOf = Rv => { const g = add(Rv.pose.pos, scale(qrot(Rv.pose.quat, [0, 1, 0]), seg.far.along)); return Math.hypot(g[0] - B0_[0], g[2] - B0_[2]); };
                const higher = hazard.clear && !standing ? TOSS_LIFTS.flatMap(l => [frame.state.base, ...TOSS_AZIMUTHS.map(about)].map(toward => safeRelease({ pos: fin.pos, quat: fin.rot }, { along: seg.far.along, at: hazard.at, t: relAt, limit: hazard.limit ?? 9, centre: C_, toward, min: minOut, max: Math.max(minOut, hazard.reach ?? 0.32), lift: l, rise: TOSS_RISE })))
                  .filter(Rv => { const g = add(Rv.pose.pos, scale(qrot(Rv.pose.quat, [0, 1, 0]), seg.far.along)); return Rv.hazard <= (hazard.limit ?? 9) && Math.hypot(g[0] - B0_[0], g[2] - B0_[2]) <= Math.max(reachD + 0.15, reachOf(R_) + 0.02); }) : [];
                const tries = [...posesFrom(R_, endOn), ...aside.flatMap(Rv => posesFrom(Rv, [])), ...higher.flatMap(Rv => posesFrom(Rv, []))];
                // (each let go on a free flight that lands it on its place at tPlace (daedala/character/hazard's tossArc:
                // gravity alone, a steady turn), at most what a hand gives a lob, checked clear of what is in the fire all the
                // way down to within its own thickness of its place. Of the clear ones, the nearest an easy underarm lob:
                // launched no steeper than TOSS_LAUNCH if it can be, then the least speed out of the hand, then the
                // candidates' order; if none is clear, the one that passes through least)
                const fails = (p0, T) => {
                  const A = tossArc({ pos: p0.pos, rot: p0.quat }, { pos: fin.pos, rot: fin.rot }, T); if (A.speed > TOSS_SPEED_MAX) return Infinity;
                  let n = 0; const near = Math.max(0.04, o.diameter ?? 0.05);
                  for (let k = 0; k < TOSS_SAMPLES; k++) { const tau = T * k / TOSS_SAMPLES, q = A.at(tau); if (k && dist(q.pos, fin.pos) < near) continue; if (hazard.clear && !hazard.clear(id, { pos: q.pos, quat: q.rot }, tPlace - T + tau)) n++; }
                  return n;
                };
                let best = null;
                tries.forEach((c, k) => {
                  for (const T of TOSS_FLIGHTS) {
                    const A = tossArc({ pos: c.pose.pos, rot: c.pose.quat }, { pos: fin.pos, rot: fin.rot }, T); if (A.speed > TOSS_SPEED_MAX) continue;
                    const n = fails(c.pose, T), cost = n * 100 + Math.max(0, A.launch - TOSS_LAUNCH) * 2 + A.speed * 0.1 + k * 0.02;
                    if (!best || cost < best.cost) best = { ...c, T, n, cost };
                  }
                });
                if (!best) best = { R: R_, pose: tries[0].pose, T: TOSS_FLIGHTS[TOSS_FLIGHTS.length - 1], n: Infinity };
                seg.rel = { ...best.R, pose: best.pose, T: best.T, toss: true, clear: best.n === 0 };
              }
            };
            pickRel();
            // (a stick from a bundle is held by the end that sticks out of it; if from that end it cannot be dropped onto its
            // place, or no flight is clear of what is in the fire, by its other end when that does better: a drop before a
            // clear toss before one that is not)
            const worse = r => (!r?.toss ? 0 : r.clear ? 1 : 2);
            if (fromBundle && worse(seg.rel) > 0) {
              const keep = { far: seg.far, rel: seg.rel };
              seg.far = { ...seg.far, along: -seg.far.along }; seg.rel = null; pickRel();
              if (!(worse(seg.rel) < worse(keep.rel))) { seg.far = keep.far; seg.rel = keep.rel; }
            }
            if (T.hand !== 'both') at = seg.far.along;
          }
          // (the flight: where it leaves the hand, how fast and when; the hand lets go T before tPlace)
          if (hot && seg.rel && seg.rel.T && !seg.rel.arc) { const A = tossArc({ pos: seg.rel.pose.pos, rot: seg.rel.pose.quat }, { pos: fin.pos, rot: fin.rot }, seg.rel.T); seg.rel = { ...seg.rel, arc: A, v0: A.v0, tRel: tPlace - seg.rel.T }; }
          const uRel = hot && seg.rel?.T ? 0.72 - seg.rel.T / (a.t1 - a.t0) : uRel0;
          // (the grip turned about the stick so the hand lies along the forearm's line from the shoulder: the wrist then
          // has the least to do, and the stick ends turned exactly as it should)
          seg.grips = seg.grips ?? {};
          if (!seg.grips[hh]) {
            // (each turn tried on the arm itself: the one whose hand can be turned most nearly as the stick's place
            // needs, within the wrist's and the forearm's range)
            let best = null;
            // (a stick not yet in this hand may also be taken end for end: held at the same point, its top toward the
            // little finger instead of the thumb; a stick carried in it already keeps its way round)
            const flips = hold?.hand === hh || T.hand === 'both' ? [false] : [false, true];
            // (as it is held when it matters: where it is let go to be tossed, else where it is set down)
            const holdAt = seg.rel?.toss ? { pos: seg.rel.pose.pos, rot: seg.rel.pose.quat } : fin;
            for (const flip of flips) for (let tw = -Math.PI; tw < Math.PI - 1e-6; tw += Math.PI / 12) {
              const g0 = gripFor(hh, o, { at: flip ? -at : at, twist: tw });
              const g = flip ? { ...g0, offset: pmul(g0.offset, { pos: [0, 0, 0], rot: [1, 0, 0, 0] }) } : g0, hand = pmul(holdAt, pinv(g.offset));
              let cost;
              if (frame.pose) {
                // (tried with the shoulder where the reach will bring it: no further from the hand than nine tenths of the
                // arm, the body moved toward it; an arm still out of reach turns its hand anyhow, and would choose badly)
                const trial = { root: { pos: frame.pose.root.pos.slice(), rot: frame.pose.root.rot.slice() }, d: frame.pose.d.map(q => q.slice()) };
                const sh = frame.shoulder[hh], toS = sub(sh, hand.pos), dS = length(toS), far = dims.arm * 0.9;
                if (dS > far) trial.root.pos = add(trial.root.pos, sub(add(hand.pos, scale(toS, far / dS)), sh));
                const r = armTo(trial, hh, { pos: hand.pos, rot: hand.rot }, normalize(add([0, -1, 0], scale(right, hh === 'L' ? -0.9 : 0.9))), fk(rig, trial), 4);
                // (and a hand that would have to be further off costs the body the more to reach there)
                cost = r.cost + 3 * Math.max(0, dS - far);
              } else cost = 1 - dot(qrot(hand.rot, [0, 1, 0]), normalize(sub(hand.pos, frame.shoulder[hh])));
              if (!best || cost < best.cost) best = { ...g, cost };
            }
            seg.grips[hh] = best;
          }
          // (a prop put back (a fork to its rest) keeps the grip it is carried by)
          const designed = T.type === 'prop' && hold?.hand === hh ? { offset: hold.offset, fingers: hold.grip ?? seg.grips[hh].fingers } : seg.grips[hh];
          // (carried in this hand already: turned in the fingers on the way in, from the grip it was carried by to the
          // one it is set down with)
          let off = designed.offset, regrip = null;
          if (hold && hold.hand === hh) {
            seg.carried = seg.carried ?? {}; seg.carried[hh] = seg.carried[hh] ?? hold.offset;
            off = lerpPose(seg.carried[hh], designed.offset, ease(u, 0.05, 0.45));
            regrip = { id, offset: off, u0: 0.05, u1: 0.45 };
          }
          const tgt = pmul(fin, pinv(off));
          // (a prop put back from a squat comes down onto its rest from higher and from its own side: from 15 cm over it the
          // forearm came down over the thigh on its way)
          const propBack = T.type === 'prop' && frame.state.kind === 'crouch';
          const above = { pos: add(add(tgt.pos, [0, propBack ? PROP_ABOVE[0] : 0.15, 0]), scale(right, propBack ? (hh === 'L' ? -1 : 1) * PROP_ABOVE[1] : 0)), rot: tgt.rot };
          const now = seg.handStart?.[hh] ?? frame.restHand[hh];
          let pose, receive = null, gw = 1;
          // (a stick taken from the other hand's bundle: the rest of the action from 30% on; to be tossed, also after it has
          // changed hands (the swing's wind-up starts from where it was taken, not part way there))
          const t0p = fromBundle || (seg.bundle && hot) ? 0.3 : 0;
          if (fromBundle && u < 0.3) {
            // (where the stick is in the other hand when the reach for it begins: fixed, so the reach cannot chase it)
            // (where the bundle is held out to it: see `presented` below)
            seg.takeFrom = seg.takeFrom ?? {}; seg.takeFrom[id] = seg.takeFrom[id] ?? pmul(presented(hold, frame, 1), pushedOut(seg, hold, id, at, L_).offset);
            const cur = seg.takeFrom[id];
            const take = pmul(cur, pinv(designed.offset));
            pose = roundFront(now, take, ease(u, 0, 0.24), frame);
            gw = ease(u, 0.16, 0.26); receive = u >= 0.26 ? [id] : null;
            // (taken into the grip chosen for setting it in: what the reach to the bundle missed, the fingers take up)
          } else if (hot) {
            // held out past the ring with the piece pointing in, then in low and quick to where it is let go, released,
            // and the hand snatched back out and up (overshooting a little: a flinch from the heat), then down to rest
            const relT = pmul({ pos: seg.rel.pose.pos, rot: seg.rel.pose.quat }, pinv(off)), d_ = seg.rel.dir;
            // (out toward oneself only as far as there is room in front of the body: never back into one's own lap)
            const B0 = frame.state.base, room = Math.hypot(relT.pos[0] - B0[0], relT.pos[2] - B0[2]), outS = clamp(room - 0.45, 0, 0.3);
            const stage = { pos: add(relT.pos, add(scale(d_, outS), [0, 0.12, 0])), rot: relT.rot };
            const backP = { pos: add(relT.pos, add(scale(d_, outS), [0, 0.14, 0])), rot: relT.rot };
            const flinch = x => { x = clamp(x, 0, 1); const e = 1 - (1 - x) ** 3; return e + 0.12 * Math.sin(Math.PI * x) * (1 - x); };
            const v0 = seg.rel.drop ? null : seg.rel.v0, sp = v0 ? length(v0) : 0, D = a.t1 - a.t0;
            if (sp > 0.3) {
              // a lob: back to a wind-up on the line of the throw, then the hand speeds up along it so it passes the point of
              // release at the piece's own release velocity (TOSS_SWING seconds, from rest, evenly speeding up), lets go,
              // follows through a little along the throw and is snatched back from the heat
              const sw = TOSS_SWING, B0g = ground(relT.pos[0], relT.pos[2]);
              // (the wind-up back along the throw's way over the ground only: a steep lob's would be down through the body)
              const wind = { pos: sub(relT.pos, scale([v0[0], 0, v0[2]], sw / 2)), rot: relT.rot }; wind.pos[1] = Math.max(wind.pos[1], B0g + 0.1);
              const uIn = Math.max(t0p + 0.05, uRel - sw / D), tRel = a.t0 + uRel * D;
              const ft = add(relT.pos, scale(v0, TOSS_FOLLOW / 2));
              // (a hand throwing alone swings back a little out to its own side, clear of the waist, and in onto the throw's
              // line by the release: (1 - g)^2 of it, so it passes the release at the piece's own velocity)
              const outS = T.hand === 'both' ? [0, 0, 0] : scale(right, (hh === 'L' ? -1 : 1) * SWING_OUT), windOut = { ...wind, pos: add(wind.pos, outS) };
              if (u < uIn) pose = roundFront(seg.mark?.[hh] ?? now, windOut, ease(u, t0p, uIn), frame);
              else if (u < uRel) { const g_ = clamp((u - uIn) / (uRel - uIn), 0, 1); pose = { pos: add(lerp(wind.pos, relT.pos, g_ * g_), scale(outS, (1 - g_) ** 2)), rot: relT.rot }; }
              else {
                const f_ = clamp((t - tRel) / TOSS_FOLLOW, 0, 1);
                const follow = add(relT.pos, scale(v0, TOSS_FOLLOW * (2 * f_ - f_ * f_) / 2));
                pose = t - tRel < TOSS_FOLLOW ? { pos: follow, rot: relT.rot } : lerpPose({ pos: ft, rot: relT.rot }, backP, flinch((t - tRel - TOSS_FOLLOW) / 0.3));
              }
              // (where the swing has the hand now, from the point of release: the settle below keeps it)
              seg.swingOff = sub(pose.pos, relT.pos);
              seg.swinging = u >= uIn && t - tRel < TOSS_FOLLOW + 1e-6;
            } else {
              seg.swinging = false;
              const uIn = Math.max(t0p + 0.05, uRel - 0.3 / D);
              if (u < uIn) pose = roundFront(seg.mark?.[hh] ?? now, stage, ease(u, t0p, uIn), frame);
              else if (u < uRel) pose = lerpPose(stage, relT, ease(u, uIn, uRel));
              else pose = lerpPose(relT, backP, flinch((u - uRel) / 0.12));
            }
          } else if (u < 0.5) pose = roundFront(seg.mark?.[hh] ?? now, above, ease(u, t0p, 0.5), frame);
          else if (u < 0.72) pose = lerpPose(above, tgt, ease(u, 0.5, 0.72));
          else pose = lerpPose(tgt, { pos: add(tgt.pos, [0, 0.12, 0]), rot: tgt.rot }, ease(u, 0.76, 1));
          if (u >= uRel) gw = 1 - ease(u, uRel, uRel + (hot ? 0.04 : 0.08));
          // (the last of the way in, the piece pivots in the fingers about where they hold it until it lies exactly as it
          // is let go: what the wrist cannot turn, a light grip on a stick takes up; daedala's `settle`, applied by run()
          // with the hand as it is that frame, at most SETTLE_MAX)
          const sU0 = hot ? Math.max(t0p + 0.05, uRel - 0.3 / (a.t1 - a.t0)) : 0.5;
          const settle = T.hand !== 'both' && u >= sU0 && u < uRel + 1e-9 ? { id, pose: hot ? { pos: seg.rel.pose.pos, rot: seg.rel.pose.quat } : fin, w: ease(u, sU0, uRel), u0: sU0, u1: uRel } : null;
          // (and the hand brought to where, turned as it is, the fingers hold that point of it where it is to be: the wrist's
          // target from the hand's own turn a frame ago, not from the turn asked of it)
          if (settle && handNow[hh]) {
            const ax = qrot(off.rot, [0, 1, 0]), at2 = dot(sub(palmAt[hh], off.pos), ax), gpL = add(off.pos, scale(ax, at2));
            // (in a lob's swing, where the grip point is to be moves with the swing)
            const gpW = add(add(settle.pose.pos, qrot(settle.pose.rot, [0, at2, 0])), hot && seg.swingOff && u < uRel ? seg.swingOff : [0, 0, 0]);
            pose = { ...pose, pos: lerp(pose.pos, sub(gpW, qrot(handNow[hh].rot, gpL)), settle.w) };
          }
          out[hh] = { ...pose, w: u < PLACE_BACK ? 1 : 1 - ease(u, PLACE_BACK, 1), grip: (holds.get(id)?.hand === hh ? holds.get(id).grip : null) ?? designed.fingers, gripW: gw, release: u >= uRel ? id : null, releasePose: fin, receive, receiveOffset: receive ? designed.offset : null, regrip, settle, precise: u >= 0.3 && u < uRel + 0.05, careful: hot, swing: hot && !!seg.swinging };
        });
        // (the hand with the bundle holds it out toward the middle while the other takes a stick from it, pushing that one
        // out along itself first, and goes back with the rest)
        if (fromBundle && !seg.bundle) seg.bundle = { hand: hold.hand, kind: hold.kind, grip: hold.grip };
        if (seg.bundle && seg.bundle.hand !== T.hand && !out[seg.bundle.hand]) {
          const kP = ease(u, 0, 0.12) * (1 - ease(u, 0.27, 0.4)), push = seg.pushed?.[id];
          const regrips = push?.moved && holds.get(id)?.hand === seg.bundle.hand ? [{ id, offset: lerpPose(push.from, push.offset, ease(u, 0.04, 0.2)), u0: 0.04, u1: 0.2 }] : null;
          if (kP > 0) out[seg.bundle.hand] = { ...presented(seg.bundle, frame, kP), w: 1, grip: seg.bundle.grip, gripW: 1, carried: true, regrips };
        }
        break;
      }
      case 'give': case 'take': {
        // a hand-over: the item passes at the meeting point (between the two, at chest height), held there a moment by
        // both; the giver lets go as the taker closes
        const item = T.item, h = a.kind === 'give' ? (holds.get(item)?.hand ?? T.hand ?? 'R') : (T.hand ?? 'L');
        if (T.to === 'dog') {
          // held out low where the dog's muzzle will be (extra.meet; else ahead to the hand's side at 0.6 m), kept
          // there while it takes it, let go, and the hand back
          const p = frame.meet ?? (() => { const q = add(add(shoulderMid, scale(fwd, 0.45)), scale(right, h === 'L' ? -0.15 : 0.15)); q[1] = frame.state.base[1] + 0.6; return q; })();
          const from = seg.handStart?.[h]?.pos ?? frame.restHand[h].pos;
          const pos = u < 0.75 ? lerp(from, p, ease(u, 0, 0.3)) : lerp(p, frame.restHand[h].pos, ease(u, 0.75, 1));
          out[h] = { pos, rot: handRot(h, normalize(add(fwd, [0, -0.4, 0])), [0, 1, 0], frame), w: 1, grip: gripPose(rig, h, { kind: 'pinch' }), gripW: 1 - ease(u, 0.55, 0.62) };
          break;
        }
        // (each hand at the end of the thing nearer its own body, HANDOVER_END out from the meeting point toward it: both
        // pinched at the one point, the two hands were in each other)
        const meet0 = frame.meet ?? add(shoulderMid, add(scale(fwd, 0.45), [0, -0.3, 0]));
        const toMe = normalize([shoulderMid[0] - meet0[0], 0, shoulderMid[2] - meet0[2]]), meetPt = frame.meet ? add(meet0, scale(toMe, HANDOVER_END)) : meet0;
        // (turned the way the hand reaches to it from the body, not the way the body faces: reaching back over a shoulder for
        // it, the hand turned the body's way came at it from the far side, in the giver's hand)
        const meetPose = { pos: meetPt, rot: frame.meet ? yawQ(yawOf([-toMe[0], -toMe[2]])) : yawQ(frame.state.yaw) };
        const hold = holds.get(item);
        const off = hold && hold.hand === h ? hold.offset : gripOffset(rig, h, { kind: 'pinch' });
        const tgt = pmul(meetPose, pinv(off));
        const from = seg.handStart?.[h] ?? frame.restHand[h];
        const go = ease(u, 0, 0.5), back = ease(u, 0.66, 1);
        // (the hand back from the hand-over swings out to its own side and a little up on the way, round its own knee and
        // thigh rather than through them)
        const bow = add(scale(right, h === 'L' ? -0.12 : 0.12), [0, 0.06, 0]);
        // (and on its way out from a rest on or beside a thigh it rises over the thigh first, not through it)
        const rise = [0, HANDOVER_RISE, 0];
        const pose = u < 0.66 ? (p_ => ({ ...p_, pos: add(p_.pos, scale(rise, Math.sin(Math.PI * go))) }))(lerpPose(from, tgt, go)) : (p_ => ({ ...p_, pos: add(p_.pos, scale(bow, Math.sin(Math.PI * back))) }))(lerpPose(tgt, frame.restHand[h], back));
        if (a.kind === 'take') {
          if (u < 0.55 && !holds.has(item)) placedAt.set(item, meetPose);
          // (taken into the fingers as the hand is meant to hold it: from where it happened to be against the hand, a
          // wrist turned short of the hand-over's turn left a matchbox held 14 cm off the hand, beside it, all evening)
          out[h] = { ...pose, w: 1, grip: gripPose(rig, h, { kind: 'pinch' }), gripW: ease(u, 0.45, 0.56), grasp: u >= 0.56 ? [item] : null, graspOffset: off };
        } else {
          out[h] = { ...pose, w: 1, grip: gripPose(rig, h, { kind: 'pinch' }), gripW: u < 0.58 ? 1 : 1 - ease(u, 0.58, 0.66), release: u >= 0.6 ? item : null, releasePose: meetPose };
        }
        break;
      }
      case 'sit': case 'stand': case 'crouch': case 'kneel': {
        // (down onto a knee or into a squat, or up again, at an adult's pace (SQUAT_HAND_FROM s or more): a free hand to the
        // front of the thigh, by the knee, taking some of the weight on the way, there and gone again with the movement;
        // on the side of the knee that stays up (kneeling), else the right)
        // (getting up too, pushing on it, but the trunk not bent further to reach it (noReach) and the elbow out to the side
        // (pole): bent to reach it, the arm came in against the belly and the shirt rode up over the jeans)
        const rise = a.kind === 'stand' && (T.from === 'crouch' || T.from === 'kneel'), squat = rise || a.kind === 'crouch' || a.kind === 'kneel';
        if (squat && a.t1 - a.t0 >= SQUAT_HAND_FROM && frame.state.feet) {
          const kd = frame.state.kneeDown?.side ?? (T.knee ?? null), h = kd === 'R' ? 'L' : 'R';
          if (![...holds.values()].some(v => v.hand === h) && ![...twoHands.values()].some(v => v.hand === h) && !out[h]) {
            const w = Math.sin(Math.PI * clamp(u, 0, 1)) ** 2, p_ = overThigh(h, frame.world, 0.82, 0.015, normalize(add(fwd, [0, 1, 0])));
            const sg = h === 'L' ? -1 : 1, rest = frame.restHand[h];
            out[h] = { pos: lerp(rest.pos, p_, w), rot: qslerp(rest.rot, handRot(h, normalize(add(fwd, [0, -0.5, 0])), normalize(add(scale(right, -sg * 0.4), [0, -1, 0])), frame), w), w: 1, grip: gripPose(rig, h, { kind: 'relaxed' }), gripW: 1, braced: w > 0.5,
              ...(rise ? { noReach: true, pole: normalize(add(scale(right, sg), [0, -0.4, 0])) } : {}) };
          }
        }
        if (a.kind === 'crouch' || a.kind === 'kneel') break;
        // into or out of a chair: the hands on the armrests (or the thighs) while they help carry the weight
        if (!seg.chair || (a.kind === 'sit' && !T.at) || (a.kind === 'stand' && !seg.prepared)) break;
        seatHands(seg, a.kind === 'stand' ? 'rise' : 'sit', a.kind === 'sit' ? (t - a.t0) / (a.t1 - a.t0) : u, frame, out);
        break;
      }
      case 'stretch': {
        // both arms up and out over the head, the elbows bent out to the sides, the hands fisted with the palms in toward the
        // head and back, held a breath, and down again (sitting or standing); on the way the hands go up and down by the
        // sides, out past the shoulders, never across the face, and over a hat's brim. (Straight up from the lap with the
        // palms in, the hands passed open in front of the face and met over it, the palms to the front: a gesture, not a
        // stretch)
        const k = ease(u, 0.05, 0.35) * (1 - ease(u, 0.65, 0.95));
        const seated = frame.state.kind === 'sit';
        for (const h of ['L', 'R']) {
          const sgn = h === 'L' ? -1 : 1, side = scale(right, sgn);
          const top = { pos: add(frame.shoulder[h], add([0, dims.arm * STRETCH_UP, 0], add(scale(side, dims.arm * STRETCH_OUT), scale(fwd, -0.04)))),
            rot: handRot(h, normalize(add([0, 1, 0], add(scale(side, -0.2), scale(fwd, -0.15)))), normalize(add(scale(side, -0.6), scale(fwd, -0.8))), frame) };
          const p = lerpPose(frame.restHand[h], top, k);
          // (the elbow out to its side and a little back, from the arm's own way of hanging)
          const pole0 = normalize(add([0, -1, 0], add(scale(side, seated ? 1.0 : 0.9), scale(fwd, seated ? -0.7 : -0.3))));
          const pole1 = normalize(add(side, add([0, -0.15, 0], scale(fwd, -0.25))));
          // (the trunk does not bend to reach for them: they go where the arms take them)
          out[h] = { pos: add(p.pos, scale(side, STRETCH_BOW * Math.sin(Math.PI * k))), rot: p.rot, w: 1, grip: gripPose(rig, h, { kind: 'power', radius: 0.012 }), gripW: 0.9 * k, pole: normalize(lerp(pole0, pole1, k)), carried: true };
        }
        break;
      }
      case 'strike': {
        // the box in the left hand at the chest, the match struck along its side in the right, away from the body
        const box = add(add(shoulderMid, scale(fwd, 0.3)), add(scale(right, -0.04), [0, -0.28, 0]));
        const stroke = ease(u, 0.45, 0.62);
        const mR = add(add(box, scale(right, 0.06 + 0.12 * stroke)), add(scale(fwd, 0.02 + 0.05 * stroke), [0, 0.02, 0]));
        out.L = { pos: box, rot: handRot('L', [0, 1, 0], scale(right, 1), frame), w: 1, grip: gripPose(rig, 'L', { kind: 'power', radius: 0.018 }), gripW: 1 };
        out.R = { pos: u < 0.3 ? lerp(frame.restHand.R.pos, add(box, scale(right, 0.05)), ease(u, 0, 0.3)) : mR, rot: handRot('R', fwd, [0, -1, 0], frame), w: 1, grip: gripPose(rig, 'R', { kind: 'pinch' }), gripW: 1 };
        break;
      }
      case 'shield': {
        // the lit match lowered through the door to the tinder, the left hand cupped round its flame against the breeze
        const pt = T.point, down = ease(u, 0.05, 0.45), up = ease(u, 0.85, 1);
        const flame = lerp(add(add(shoulderMid, scale(fwd, 0.32)), [0, -0.25, 0]), add(pt, add(scale(fwd, -0.06), [0, 0.03, 0])), down * (1 - up * 0.6));
        out.R = { pos: add(flame, add(scale(fwd, -0.07), [0, 0.02, 0])), rot: handRot('R', normalize(add(fwd, [0, -0.6, 0])), scale(right, -1), frame), w: 1, grip: gripPose(rig, 'R', { kind: 'pinch' }), gripW: 1 };
        out.L = { pos: add(flame, add(scale(right, -0.07), add(scale(fwd, 0.02), [0, 0.03, 0]))), rot: handRot('L', normalize(add(fwd, [0, -0.3, 0])), right, frame), w: 1, grip: gripPose(rig, 'L', { kind: 'cup' }), gripW: 1 };
        break;
      }
      case 'blow': {
        // hands braced on the ground (or a ring stone) either side, the face low to the door
        const base = frame.state.base;
        for (const h of ['L', 'R']) {
          const s = h === 'L' ? -1 : 1;
          // (kneeling, the hand on the side of the raised knee is braced inside it, between the knees: beside it the arm lies
          // along that thigh)
          const inside = frame.state.kind === 'kneel' && frame.state.kneeDown && frame.state.kneeDown.side !== h;
          // (out past where the head comes down, BLOW_BRACE further ahead and out: the head kept back from the fire, the
          // forearms otherwise came up against the chest)
          const p = G(add(add(base, scale(fwd, (inside ? 0.4 : 0.34) + BLOW_BRACE[0])), scale(right, s * ((inside ? 0.12 : 0.26) + BLOW_BRACE[1]))));
          // (blow after blow, the hands stay braced between them)
          const inW = seg.prev?.kind === 'blow' ? 1 : ease(u, 0, 0.2), outW = seg.next?.kind === 'blow' ? 1 : 1 - ease(u, BLOW_OFF, 1);
          // (a hand still holding something is braced on its knuckles, closed on it)
          const held = [...holds.values()].find(v => v.hand === h);
          // (the ground out of the arm's reach from where the head is kept back, the hand braced on its own thigh by the
          // knee instead: held out for the ground, the hands hung short of it for whole blows)
          const ground_ = { pos: add(p, [0, held ? 0.05 : 0.03, 0]), rot: handRot(h, fwd, [0, -1, 0], frame) };
          const far = smooth((dist(frame.shoulder[h], ground_.pos) / dims.arm - BLOW_REACH[0]) / (BLOW_REACH[1] - BLOW_REACH[0]));
          // (on top of the raised knee; on the front of the thigh that is down, a third of the way along it)
          const downH = frame.state.kneeDown?.side === h;
          const knee_ = { pos: downH ? overThigh(h, frame.world, 0.3, 0.01, fwd) : overThigh(h, frame.world, 0.95, 0.02, [0, 1, 0]), rot: handRot(h, normalize(add(fwd, [0, -0.5, 0])), normalize(add(scale(right, -s * 0.4), [0, -1, 0])), frame) };
          const brace = far > 0 ? lerpPose(ground_, knee_, far) : ground_;
          out[h] = { ...brace, w: Math.min(inW, outW), grip: held?.grip ?? gripPose(rig, h, { kind: 'open' }), gripW: 1, braced: Math.min(inW, outW) >= 0.999 };
        }
        break;
      }
      case 'skewer': {
        // loading a roasting fork: the fork's hand slides up its shaft and holds the tines out in front and to the other
        // side, the handle out past its own hip; the other hand takes the food from where it lies (`food`, an object with
        // a pose), brings it to the tines lined up with them, pushes it on (its middle SKEWER_ON from the tip), lets go,
        // and the fork's hand slides back down to the handle as the fork comes back to the side
        const hold = holds.get(T.prop), o = objects[T.prop], food = T.food, fo = objects[food] ?? { diameter: 0.023, length: 0.14 };
        if (!hold || !o?.length) break;
        const fh = hold.hand, lh = fh === 'R' ? 'L' : 'R', sg = fh === 'R' ? 1 : -1, L = o.length;
        seg.forkBase = seg.forkBase ?? hold.offset; seg.forkFrom = seg.forkFrom ?? objNow(T.prop);
        // (the slide: from where it is held to SKEWER_GRIP of its length short of its middle toward the tip, and back)
        const at0 = alongOf(seg.forkBase, fh), at1 = SKEWER_GRIP * L, ax = qrot(seg.forkBase.rot, [0, 1, 0]);
        const slid = { pos: sub(seg.forkBase.pos, scale(ax, at1 - at0)), rot: seg.forkBase.rot };
        const back = u >= 0.5, sw = back ? 1 - ease(u, 0.8, 0.93) : ease(u, 0.04, 0.16);
        const regrip = { id: T.prop, offset: lerpPose(seg.forkBase, slid, sw), u0: back ? 0.8 : 0.04, u1: back ? 0.93 : 0.16, stage: back ? 2 : 1 };
        const grip = gripPose(rig, fh, { kind: 'power', radius: clamp((diameterAt(o, at0) + (diameterAt(o, at1) - diameterAt(o, at0)) * sw) / 2, 0.004, 0.06) });
        // (held out: the grip in front of the fork hand's side at the lap's height, the tines out ahead toward the middle,
        // the handle past that hip)
        const G = add(frame.state.pelvis, add(scale(fwd, 0.34), add(scale(right, sg * 0.16), [0, 0.24, 0])));
        const dir = normalize(add(scale(fwd, 0.8), add(scale(right, -sg * 0.12), [0, 0.15, 0])));
        // (turned from how it was held when the loading began, by the least turn that points it so: its roll in the hand kept)
        const out0 = { pos: sub(G, scale(dir, at1)), rot: qmul(qbetween(qrot(seg.forkFrom.rot, [0, 1, 0]), dir), seg.forkFrom.rot) };
        // (and turned about its shaft, once, by the least that keeps the twist the hand's forearm needs to hold it so inside
        // FORK_TWIST: a fork looks much the same turned, and a forearm asked past its twist's range rolls over)
        if (seg.forkRoll == null && frame.pose) {
          const pole = normalize(add([0, -1, 0], scale(right, sg * 0.9)));
          const asked = phi => { const hand = pmul({ pos: out0.pos, rot: qmul(qaxis(dir, phi), out0.rot) }, pinv(slid)), trial = { root: { pos: frame.pose.root.pos.slice(), rot: frame.pose.root.rot.slice() }, d: frame.pose.d.map(q => q.slice()) }; return armTo(trial, fh, hand, pole, fk(rig, trial), 0).twistAsked ?? 0; };
          seg.forkRoll = rollWithin(asked, FORK_TWIST);
        }
        const out_ = seg.forkRoll ? { ...out0, rot: qmul(qaxis(dir, seg.forkRoll), out0.rot) } : out0;
        // (the hand going from where it held the fork to where it holds it out, and back to rest, the fork turning about the
        // hand that holds it as it slides up the shaft and down again: blended about its middle, 40 cm from the hand, the
        // hand was asked to swing round it, and the drawn fork's ends swept up to a metre in a frame)
        const handOut = pmul(out_, pinv(slid)), handFrom = pmul(seg.forkFrom, pinv(seg.forkBase));
        const handAt = u < 0.18 ? lerpPose(handFrom, handOut, ease(u, 0.02, 0.18)) : u < 0.8 ? handOut : lerpPose(handOut, frame.restHand[fh], ease(u, 0.8, 1));
        const forkAt = pmul(handAt, regrip.offset);
        out[fh] = { ...handAt, w: 1, grip, gripW: 1, regrip };
        // (the food: from where it lies, to just off the tines, then pushed on)
        // (by its +Y half: the end that goes on last, which the hand pushes)
        const g = gripFor(lh, fo, { at: (fo.length ?? 0.14) * 0.3 });
        const forkNow = objNow(T.prop) ?? forkAt, onFork = y => pmul(forkNow, { pos: [0, y, 0], rot: [0, 0, 0, 1] });
        const lies = objPose(food);
        if (u < 0.36 && lies) {
          const tgt = pmul(lies, pinv(g.offset)), above = { pos: add(tgt.pos, [0, 0.1, 0]), rot: tgt.rot };
          const from = seg.handStart?.[lh] ?? frame.restHand[lh];
          const pose = u < 0.28 ? lerpPose(from, above, ease(u, 0.08, 0.28)) : lerpPose(above, tgt, ease(u, 0.28, 0.36));
          out[lh] = { ...pose, w: 1, grip: g.fingers, gripW: ease(u, 0.3, 0.36), grasp: u >= 0.34 ? [food] : null };
        } else if (u < 0.74) {
          const yOff = L / 2 + (fo.length ?? 0.14) / 2 + 0.012, yOn = L / 2 - SKEWER_ON;
          const lifted = holds.get(food)?.hand === lh ? pmul(handNow[lh], holds.get(food).offset) : lies ?? onFork(yOff);
          seg.foodFrom = seg.foodFrom ?? lifted;
          const y = u < 0.56 ? yOff : yOff + (yOn - yOff) * ease(u, 0.56, 0.72);
          const foodAt = u < 0.56 ? lerpPose(seg.foodFrom, onFork(yOff), ease(u, 0.38, 0.56)) : onFork(y);
          out[lh] = { ...pmul(foodAt, pinv(holds.get(food)?.offset ?? g.offset)), w: 1, grip: g.fingers, gripW: u < 0.72 ? 1 : 1 - ease(u, 0.72, 0.74), release: u >= 0.72 ? food : null, releasePose: onFork(yOn) };
        } else out[lh] = { ...lerpPose(handNow[lh] ?? frame.restHand[lh], frame.restHand[lh], ease(u, 0.74, 0.9)), w: 1, grip: gripPose(rig, lh, { kind: 'relaxed' }), gripW: 1 };
        break;
      }
      case 'rotate-stick': case 'eat': {
        // the roasting fork in the right hand where its pose says (extra.forkPose: its tip held over the coals, turned
        // now and then); eating, the left hand pulls the hot dog off the tip and takes it to the mouth, bite by bite
        const hold = holds.get(T.prop);
        if (hold && frame.forkPose) {
          // (eating off a long fork: the hand slides up the shaft as the fork comes up, so its tip is within the other
          // hand's reach, and back down to the handle once the fork is laid to rest: a regrip in two stages)
          let regrip = null, grip = hold.grip;
          const o = objects[T.prop];
          // (roasting with a long fork: its handle turned diagonally across the palm over ROAST_REGRIP from the start, about
          // the point of it the palm holds, and back as the roasting ends; the fist stays as it closed on the fork (closed
          // again on the turned handle, the index finger lay straight along it))
          const dR = a.t1 - a.t0;
          if (a.kind === 'rotate-stick' && !T.stir && o?.length > ROAST_LONG && ROAST_OBLIQUE > 0 && dR >= 2 * ROAST_REGRIP[1]) {
            seg.forkBase = seg.forkBase ?? hold.offset;
            const turned = (seg.forkTurned ??= turnInPalm(rig, hold.hand, seg.forkBase, ROAST_OBLIQUE));
            const back = u > 0.5, u0 = back ? 1 - ROAST_REGRIP[1] / dR : ROAST_REGRIP[0] / dR, u1 = back ? 1 - ROAST_REGRIP[0] / dR : ROAST_REGRIP[1] / dR;
            const w = back ? 1 - ease(u, u0, u1) : ease(u, u0, u1);
            regrip = { id: T.prop, offset: lerpPose(seg.forkBase, turned, w), u0, u1, stage: back ? 2 : 1 };
          }
          if (a.kind === 'eat' && o?.length > EAT_SLIDE_FROM) {
            seg.forkBase = seg.forkBase ?? hold.offset;
            const at0 = alongOf(seg.forkBase, hold.hand), at1 = EAT_GRIP_AT * o.length;
            const ax = qrot(seg.forkBase.rot, [0, 1, 0]), slid = { pos: sub(seg.forkBase.pos, scale(ax, at1 - at0)), rot: seg.forkBase.rot };
            const second = u >= 0.2, w = second ? 1 - ease(u, 0.3, 0.42) : ease(u, 0.02, 0.12);
            regrip = { id: T.prop, offset: lerpPose(seg.forkBase, slid, w), u0: second ? 0.3 : 0.02, u1: second ? 0.42 : 0.12, stage: second ? 2 : 1 };
            grip = gripPose(rig, hold.hand, { kind: 'power', radius: clamp((diameterAt(o, at0) + (diameterAt(o, at1) - diameterAt(o, at0)) * w) / 2, 0.004, 0.06) });
          }
          let fk_ = pmul(frame.forkPose, pinv(regrip?.offset ?? hold.offset));
          // (the food taken off it, the fork is carried as a long thing is: held up by the thigh pointing ahead, where the
          // eating leaves it and the next action takes it up (laid to rest with its tines on the ground, it was swung up in
          // a moment as the next action took it, and the wrist could not take the turn its handle asked of it there))
          if (a.kind === 'eat' && u > 0.22) fk_ = lerpPose(fk_, carryPose(hold.hand, hold.kind, frame, o ?? {}), ease(u, 0.22, EAT_CARRY));
          // (eating, the fork is held where the body has it: the trunk does not bend to reach for it)
          out[hold.hand] = { ...fk_, w: 1, grip, gripW: 1, regrip, carried: a.kind === 'eat' };
        }
        if (a.kind === 'eat' && T.food) {
          const food = T.food, o = objects[food] ?? { diameter: 0.023, length: 0.14 };
          // (taken EAT_HOLD_AT of its length back from its middle, toward the end deeper on the tines, so the end out at the
          // tines' tip is held out from the fingers to be bitten: taken by its middle, the fist came up over the mouth and
          // hid it)
          const g = gripFor('L', o, { at: EAT_HOLD_AT * (o.length ?? 0.14) });
          const mouth = frame.mouth;
          if (u < 0.22 && frame.foodPose) {
            // (the hot dog where the fork really has it: the fork in the right hand as it is, not as it was asked to be)
            const forkNow = hold ? objNow(T.prop) : null;
            const foodAt = forkNow ? pmul(forkNow, { pos: [0, (objects[T.prop]?.length ?? 0.9) / 2 - 0.07, 0], rot: [0, 0, 0, 1] }) : frame.foodPose;
            if (!holds.has(food)) placedAt.set(food, foodAt);
            // (closed on it, then drawn off the tines along them, past their end)
            const tgt = pmul(foodAt, pinv(g.offset)), off_ = scale(qrot(foodAt.rot, [0, 1, 0]), EAT_PULL * ease(u, 0.185, 0.22));
            // (reaching out for it as the fork comes up, not while its tines are still out over the fire, out of reach)
            const p = lerpPose(seg.handStart?.L ?? frame.restHand.L, tgt, ease(u, 0.06, 0.17));
            out.L = { pos: add(p.pos, off_), rot: p.rot, w: 1, grip: g.fingers, gripW: ease(u, 0.12, 0.18), grasp: u >= 0.18 ? [food] : null, carried: true };
          } else if (mouth && frame.face) {
            // four bites: the hand up to the mouth, the food's end to the lips (the jaw opens as it comes and closes on it),
            // and back down to the lap between them, the last bite finishing it; the hand after it to its rest
            const k = Math.min(3, Math.floor((u - 0.22) / 0.19)), v = ((u - 0.22) - k * 0.19) / 0.19;
            const fh = holds.get(food);
            // (from where the hand is as the bite begins: the first from the fork's tip, where it drew the food off)
            if (seg.bite?.k !== k) seg.bite = { k, from: handNow.L ?? frame.restHand.L };
            const lap = k < 3 ? { pos: add(frame.state.pelvis, add(scale(fwd, 0.28), add(scale(right, -0.12), [0, 0.12, 0]))), rot: handRot('L', normalize(add(fwd, [0, 0.5, 0])), right, frame) } : frame.restHand.L;
            if (!fh || fh.hand !== 'L') { out.L = { ...lerpPose(seg.bite.from, lap, ease(v, 0, 0.3)), w: 1, grip: g.fingers, gripW: 1, carried: true }; break; }
            seg.bite.hold = seg.bite.hold ?? biteHold(frame, fh.offset, o, 'L');
            const B = biteHand(frame, fh.offset, o, 'L', seg.bite.hold), n = B.out;
            // (the way in: round to the food's own line out from the mouth, then along it; the way out the same, back)
            const arc = (S_, E_, e, ctl) => ({ pos: add(add(scale(S_.pos, (1 - e) * (1 - e)), scale(ctl, 2 * e * (1 - e))), scale(E_.pos, e * e)), rot: qslerp(S_.rot, E_.rot, e) });
            const ctl = add(B.pos, scale(n, EAT_IN));
            const pose = v < EAT_RISE[1] ? arc(seg.bite.from, B, ease(v, EAT_RISE[0], EAT_RISE[1]), ctl) : v < EAT_AWAY[0] ? B : v < EAT_AWAY[1] ? arc(B, lap, ease(v, EAT_AWAY[0], EAT_AWAY[1]), ctl) : lap;
            out.L = { pos: pose.pos, rot: pose.rot, w: 1, grip: g.fingers, gripW: 1, toFace: true, carried: true };
          }
        }
        break;
      }    }
    // (just sat down: the hands go on with the sitting down's way to where they rest, as the body settles back)
    if (seg.settling && t < seg.settling.settleUntil) { const sat = seg.settling, mine = {}; seatHands(sat, 'sit', (t - sat.a.t0) / (sat.a.t1 - sat.a.t0), frame, mine); for (const h of ['L', 'R']) if (!out[h] && mine[h]) out[h] = mine[h]; }
    return out;
  }
  // into or out of a chair, the hands on the armrests (or the thighs) while they help carry the weight: each free hand (a
  // hand holding something, a roasting fork say, goes on carrying it: on the armrest it swung the fork round behind)
  function seatHands(sg, kind, u, frame, out) {
    for (const h of ['L', 'R']) {
      if ([...holds.values()].some(v => v.hand === h)) continue;
      const H = Seat.hands(sg.chair, kind, u, h, frame, { useArms: sg.useArms, above: thighTop(h, frame), timing: kind === 'sit' ? sg.timing : null });
      // (turned from as the hand was when the action began onto the chair's way, over SEAT_TURN_FROM s: taken at once, a
      // hand that had just held something out turned over in a frame)
      const st = sg.handStart?.[h], k = st && sg.startedAt != null ? smooth(clamp((frame.t - sg.startedAt) / SEAT_TURN_FROM, 0, 1)) : 1;
      const turned = H ? qslerp(frame.restHand[h].rot, gripRot(h, frame, sg.useArms), H.w) : null;
      if (H) out[h] = { pos: H.pos, rot: k < 1 ? qslerp(st.rot, turned, k) : turned, w: 1, grip: gripPose(rig, h, { kind: sg.useArms ? 'power' : 'relaxed', radius: 0.012 }), gripW: H.w, noReach: true, pole: sg.useArms ? null : elbowsOut(h, frame) };
    }
  }

  // a hand on an armrest (palm down round it, fingers forward and a little in) or flat on a thigh
  function gripRot(h, frame, onArm) {
    const f = fwdOf(frame.state.yaw), r = rightOf(frame.state.yaw), sg = h === 'L' ? -1 : 1;
    return handRot(h, normalize(add(f, add(scale(r, -sg * 0.25), [0, onArm ? -0.15 : -0.3, 0]))), [0, -1, 0], frame);
  }
  const gripCache = new Map();
  // (a thing whose thickness changes along it (a fork: a turned wooden handle, then thinner and thinner tubes) gives
  // `profile`: [[along its local Y from its middle, diameter], ...]; the fingers close onto it where they hold it)
  const diameterAt = (o, at) => {
    const P = o.profile; if (!P?.length) return o.diameter ?? 0.03;
    if (at <= P[0][0]) return P[0][1];
    for (let i = 1; i < P.length; i++) if (at <= P[i][0]) { const u = (at - P[i - 1][0]) / ((P[i][0] - P[i - 1][0]) || 1); return P[i - 1][1] + (P[i][1] - P[i - 1][1]) * u; }
    return P[P.length - 1][1];
  };
  // (`both`: one of two hands on a piece too big for one (TWO_HAND_DIAMETER): closed round its own girth, which no single
  // hand wraps, rather than a one-handed bar's, so it sits on the palm at its own radius and the fingers lie round it)
  function gripFor(h, o, { at = 0, twist = 0, both = false } = {}) {
    const r = clamp(diameterAt(o, at) / 2, 0.004, both ? 0.1 : 0.06), kind = 'power';
    const key = `${h}:${r.toFixed(3)}:${at.toFixed(3)}:${twist.toFixed(3)}`;
    if (!gripCache.has(key)) gripCache.set(key, { offset: gripOffset(rig, h, { kind, radius: r, at, twist }), fingers: gripPose(rig, h, { kind, radius: r }) });
    return gripCache.get(key);
  }
  // (the turn of a power grip about a round stick, and which way along it, for taking it from above: { twist, flip } with
  // flip the stick's frame turned end for end or not; scored by the palm facing down and the fingers pointing away from
  // the shoulder)
  const handF = {};
  // (`outboard`: for a hand that shares the piece with the other, the side its wrist should lie on (world): scored by that
  // instead of the fingers pointing away; `keepEnd`: taken end for end, still at the same end of it)
  function roundTake(h, p, at, shoulder, outboard = null, keepEnd = false) {
    const F = (handF[h] ??= handFrame(rig, h)), away = normalize([p.pos[0] - shoulder[0], 0, p.pos[2] - shoulder[2]]);
    let best = null;
    for (const flip of [[0, 0, 0, 1], [1, 0, 0, 0]]) for (let k = 0; k < 16; k++) {
      const twist = k * Math.PI / 8, off = gripOffset(rig, h, { kind: 'power', radius: 0.01, at: keepEnd && flip[0] === 1 ? -at : at, twist });
      const rot = qmul(qmul(p.rot, flip), qconj(off.rot)), palm = qrot(rot, F.palm), fing = qrot(rot, F.along);
      const wrist = outboard ? qrot(rot, scale(off.pos, -1)) : null;
      const score = -palm[1] + (outboard ? 2 * dot(normalize(reject(wrist, qrot(p.rot, [0, 1, 0]))), outboard) : 0.6 * (fing[0] * away[0] + fing[2] * away[2]));
      if (!best || score > best.score) best = { score, twist, flip };
    }
    return best;
  }
  // how far a hand holding a piece in both, low in front, is from the way it takes it most easily (rad, and a radian a
  // metre it is above the piece's middle `c`): under it, palm up, the fingers forward and a little in
  function easyOff(h, frame, hand, c) {
    const fwd = fwdOf(frame.state.yaw), right = rightOf(frame.state.yaw), s_ = h === 'L' ? -1 : 1;
    return qangle(hand.rot, handRot(h, normalize(add(fwd, add(scale(right, -s_ * 0.3), [0, 0.1, 0]))), [0, 1, 0], frame)) + Math.max(0, hand.pos[1] - c[1]) * TWO_UNDER_W;
  }
  // a piece being lifted in both hands (picked with hold 'two-hands'), once both hands have it -> { hand: the holding hand,
  // first: its grip now, second: the other's, P: where the piece is carried (twoHandCarry) }. The grips it is carried by
  // (each at its own end of the piece, TWO_END from it, turned about it as that hand takes most easily) are chosen once;
  // each grip goes over to its own from as the hand really took the piece over TWO_REGRIP of the lift.
  // (carried by the grips as the hands came to it, a hand that closed on it a little off held it on end: the turn it
  // needed was past what the forearm could take)
  function liftInBoth(seg, id, o, frame, u) {
    const A = holds.get(id), B = twoHands.get(id);
    if (!A || !B) return null;
    if (!seg.carry2) {
      // (each at the end it took the piece by: the right hand the end that lay to the right, as the pick chose them)
      const end = Math.max(0.02, Math.min(TWO_SPREAD, (o.length ?? 0.4) / 2 - TWO_END)), at = hh => (hh === 'R' ? 1 : -1) * (seg.bothSide ?? 1) * end;
      // (each grip either way along the piece (`flip`: the piece turned end for end in the hand, the hand where it was on
      // it), and the other hand's turn about it, chosen with the piece's own turn: both hands as easy as they can be.
      // Taken the same way along it, one hand held it with the thumb toward the middle and could not be palm up)
      const gripAt = (hh, tw, flip) => { const g = gripFor(hh, o, { at: (flip ? -1 : 1) * at(hh), twist: tw, both: true }).offset; return flip ? { pos: g.pos, rot: qmul(g.rot, [1, 0, 0, 0]) } : g; };
      // (and the piece's turn about its length and which way along it lies, chosen by trying both arms as the solver takes
      // them, carrying it standing (daedala/character/ik's solveLimb): the turns the wrists and forearms really take, each
      // hand on its own side. Chosen for ease alone, a hand asked past what its forearm takes turned as it could, and the
      // piece hung from it 30-45 degrees on end)
      const fwd = fwdOf(frame.state.yaw), right = rightOf(frame.state.yaw), up = [0, 1, 0], c = carryCentre(frame, 'stand');
      const tryArm = (hh, hand) => { const P_ = { root: frame.pose.root, d: frame.pose.d.slice() }, W_ = { pos: frame.world.pos.slice(), rot: frame.world.rot.slice() }; const r = solveLimb(rig, P_, hh, 'arm', { pos: hand.pos, rot: hand.rot }, W_); return qangle(r.world.rot[R.sides[hh].hand], hand.rot) + r.error * 10; };
      const sA = A.hand === 'L' ? -1 : 1, sB = B.hand === 'L' ? -1 : 1;
      let best = null;
      for (const fA of [false, true]) for (const fB of [false, true]) for (let k2 = 0; k2 < 8; k2++) {
        const g1 = gripAt(A.hand, 0, fA), g2 = gripAt(B.hand, k2 * Math.PI / 4, fB);
        for (const kk of [1, -1]) for (let j = 0; j < 12; j++) {
          const phi = j * Math.PI / 6, P = { pos: c, rot: qframe(scale(right, kk), add(scale(up, Math.cos(phi)), scale(fwd, Math.sin(phi)))) };
          const h1 = pmul(P, pinv(g1)), h2 = pmul(P, pinv(g2));
          if (dot(sub(h1.pos, c), right) * sA < 0 || dot(sub(h2.pos, c), right) * sB < 0) continue;
          const cost = tryArm(A.hand, h1) + tryArm(B.hand, h2);
          if (!best || cost < best.cost) best = { cost, g1, g2, k: kk, phi };
        }
      }
      if (!best) { best = { g1: gripAt(A.hand, 0, false), g2: gripAt(B.hand, 0, false), k: 1, phi: 0 }; }
      twoWay.set(id, { k: best.k, phi: best.phi });
      seg.carry2 = { hand: A.hand, m1: A.offset, m2: B.offset, c1: best.g1, c2: best.g2 };
    }
    // (out along the piece to its end first, then turning under it: turned as they went, the two hands, taken close
    // together, swept through each other)
    const C = seg.carry2, w = k => smoother((u - TWO_REGRIP[0]) / (TWO_REGRIP[1] - TWO_REGRIP[0]) * 1.3 - 0.3 * k);
    const go = (m, c) => { const a = pinv(m), b = pinv(c); return pinv({ pos: lerp(a.pos, b.pos, w(0)), rot: qslerp(a.rot, b.rot, w(1)) }); };
    return { hand: C.hand, first: go(C.m1, C.c1), second: go(C.m2, C.c2), P: twoHandCarry(frame, C.hand, C.c1, frame.state.kind, C.c2, id) };
  }
  // a piece held in both hands, as both carry it -> its pose (world): laid level across the body, low and close in front
  // (standing, in front of the belly with the elbows bent; squatting or kneeling, out over the knees), turned about its own
  // length so the holding hand (`h`, its grip `off`) is palm up under it, the fingers forward; the way along it that puts
  // that hand on its own side and the other hand (its grip `other`) on the other. Each hand then goes where its own grip
  // on the piece has it.
  // (the hand's turn set first and the piece hung from it, a grip taken a little off as the hand came to it held the piece
  // on end, half way up the chest; chosen afresh each frame, the way along it went from the one to the other as the body
  // turned and the arms crossed through each other: chosen once for the piece and kept)
  // where a piece held in both hands has its middle, in a posture (`kind`)
  function carryCentre(frame, kind) {
    const fwd = fwdOf(frame.state.yaw);
    const c0 = kind === 'kneel' || kind === 'crouch' ? add(add(kneesOf(frame), scale(fwd, TWO_LOW_MID[0])), [0, TWO_LOW_MID[1], 0]) : add(add(frame.chest, scale(fwd, TWO_CARRY[0] * dims.arm)), [0, -TWO_CARRY[1] * dims.arm, 0]);
    // (never further below the shoulders than the arms reach it: getting up with it, it comes up with them, not left
    // down at the knees while the body rises)
    c0[1] = Math.max(c0[1], frame.chest[1] - TWO_REACH * dims.arm);
    return c0;
  }
  function twoHandCarry(frame, h, off, kind = frame.state.kind, other = null, id = null) {
    const fwd = fwdOf(frame.state.yaw), right = rightOf(frame.state.yaw), s_ = h === 'L' ? -1 : 1, up = [0, 1, 0];
    const c0 = carryCentre(frame, kind);
    // (walking past someone, held a little to the side away from them: `carryAside` on the walk (m, to the walker's right;
    // eased in and out over the walk's first and last CARRY_ASIDE_EASE s))
    const c = frame.carryAside ? add(c0, scale(right, frame.carryAside)) : c0;
    // (the piece's turn about its length that brings the holding hand nearest the way it takes it most easily (easyOff): a
    // turn the forearm could not take left the hand turned as it could and the piece hanging from it on end)
    const poseOf = (k, phi) => ({ pos: c, rot: qframe(scale(right, k), add(scale(up, Math.cos(phi)), scale(fwd, Math.sin(phi)))) });
    const kept = id != null ? twoWay.get(id) : null;
    if (kept) return poseOf(kept.k, kept.phi);
    let best = null;
    for (const k of [1, -1]) for (let j = 0; j < 24; j++) {
      const phi = j * Math.PI / 12, P = poseOf(k, phi), hand = pmul(P, pinv(off));
      const mine = dot(sub(hand.pos, c), right) * s_, theirs = other ? dot(sub(pmul(P, pinv(other)).pos, c), right) * s_ : -1;
      // (each hand on its own side first: crossed under the piece, the forearms met, however easy each hand alone)
      const score = -easyOff(h, frame, hand, c) + 10 * ((mine >= 0 ? 1 : -1) + (theirs <= 0 ? 1 : -1));
      if (!best || score > best.score) best = { score, k, phi };
    }
    if (id != null && other) twoWay.set(id, { k: best.k, phi: best.phi });
    return poseOf(best.k, best.phi);
  }
  // where hands go when carrying (in the body's frame)
  function carryPose(h, hold, frame, o, { lifting = false, picking = false } = {}) {
    const fwd = fwdOf(frame.state.yaw), right = rightOf(frame.state.yaw), s = h === 'L' ? -1 : 1, sh = frame.shoulder[h];
    // (kneeling or squatting, a bundle rests in front at the lap, the sticks pointing forward, where the other hand can
    // take from it)
    // (kneeling or squatting, a bundle rests on the knee on its side (the raised knee, kneeling), held out past it)
    const knee = k => (frame.state.kind === 'kneel' && frame.state.kneeDown?.side === k ? frame.world.pos[R.sides[k === 'L' ? 'R' : 'L'].shin] : frame.world.pos[R.sides[k].shin]);
    // (squatting, the forearm along the top of the thigh on its side and the hand just past the knee, the sticks pointing
    // forward: out from under the face, which bows over the other hand picking from the ground between the knees)
    if (hold === 'one-hand' && frame.state.kind === 'crouch') {
      let p = add(overThigh(h, frame.world, 1, 0.035, [0, 1, 0]), scale(fwd, 0.07));
      if (hazard?.at && hazard.at(p, frame.t ?? 0) > (hazard.rest ?? 3)) p = add(add(frame.state.pelvis, scale(fwd, 0.3)), add(scale(right, s * 0.16), [0, 0.18, 0]));
      return { pos: p, rot: handRot(h, normalize(add(fwd, [0, -0.2, 0])), scale(right, -s), frame) };
    }
    // (kneeling: in front, between the knees and a little to its side, at the raised knee's height: the other hand takes
    // from it without reaching across the body)
    if (hold === 'one-hand' && frame.state.kind === 'kneel') {
      const kL = frame.world.pos[R.sides.L.shin], kR = frame.world.pos[R.sides.R.shin], c = scale(add(kL, kR), 0.5);
      // (on the raised knee's side, the forearm along the top of that thigh and the hand just past its knee, a little to its
      // inside; on the other, in front of the knees on its own side: the other hand, taking from it, has it held out to it
      // (`presented`), and kept toward the middle it lays its own forearm under the chest leaning over it)
      const raised = frame.state.kneeDown && frame.state.kneeDown.side !== h;
      let p = raised ? add(add(overThigh(h, frame.world, 1, 0.035, [0, 1, 0]), scale(fwd, 0.06)), scale(right, -s * 0.04)) : add(add([c[0], Math.max(kL[1], kR[1]) + 0.16, c[2]], scale(fwd, 0.24)), scale(right, s * KNEEL_CARRY_SIDE));
      // (by a burning fire the bundle is kept back, over the thighs, out of the heat: in front of the belly, a little to its
      // own side, where the other hand takes from it without reaching across the body)
      if (hazard?.at && hazard.at(p, frame.t ?? 0) > (hazard.rest ?? 3)) p = add(add(frame.state.pelvis, scale(fwd, 0.32)), add(scale(right, s * 0.05), [0, 0.2, 0]));
      return { pos: p, rot: bundleForward(h, handRot(h, normalize(add(fwd, [0, -0.2, 0])), scale(right, -s), frame), fwd) };
    }
    if (hold === 'one-hand') return { pos: add(add(sh, [0, -dims.arm * 0.92, 0]), add(scale(fwd, 0.08), scale(right, s * 0.04))), rot: handRot(h, normalize([0, -1, 0]), scale(right, -s), frame) };
    // (low down, an armful rests on the lap: placed from the posture's own pelvis, so leaning to reach does not move it; out
    // past the knees by ARMFUL_LOW_FWD: nearer, the hands lifting it came up past the face bowed over the pile, a cap's bill)
    if (hold === 'armful' && (frame.state.kind === 'kneel' || frame.state.kind === 'crouch')) return { pos: add(add(kneesOf(frame), scale(fwd, ARMFUL_LOW_FWD)), add(scale(right, s * 0.13), [0, 0.12, 0])), rot: handRot(h, fwd, [0, 1, 0], frame) };
    if (hold === 'armful') return { pos: add(add(frame.chest, scale(fwd, 0.3)), add(scale(right, s * 0.13), [0, -0.38, 0])), rot: handRot(h, fwd, [0, 1, 0], frame) };
    // (a split or a log in both hands, squatting or kneeling, is held out past the knees, over them: from the chest's carry
    // the arms ran down the insides of the raised thighs, and rising they pressed into them)
    // (`lifting`: on its way up from the ground, to the chest's carry: brought straight in past the knees from where each
    // hand took it, the two crossed when it lay pointing away)
    if (hold === 'two-hands' && !lifting && (frame.state.kind === 'kneel' || frame.state.kind === 'crouch')) return { pos: add(add(kneesOf(frame), scale(fwd, TWO_LOW_FWD)), add(scale(right, s * 0.17), [0, TWO_LOW_UP, 0])), rot: handRot(h, normalize(add(fwd, scale(right, -s * 0.5))), scale(right, -s), frame) };
    if (hold === 'two-hands') return { pos: add(add(frame.chest, scale(fwd, 0.3)), add(scale(right, s * 0.17), [0, -0.4, 0])), rot: handRot(h, normalize(add(fwd, scale(right, -s * 0.5))), scale(right, -s), frame) };
    // (a long thing held by its handle (a roasting fork, a hot dog on its tines): carried as a person carries one, the hand
    // at the hip a little ahead, the forearm forward, the thing pointing ahead and STICK_UP above the level, out a little to
    // the hand's side, its far end well clear of the ground; seated, from over the thigh (further along it toward the knee
    // as the trunk leans forward over it, STICK_LEAN: sitting down, the chest came down onto the handle's end); low down,
    // from past the knee. Hung from a relaxed hand it pointed down at the ground, the tines and the hot dog dragging there)
    // (not where a pick of it ends: the loading or the putting back that follows takes it from the hand as the pick left it)
    const stick = hold === 'stick' && !picking && [...holds.values()].find(v => v.hand === h && v.kind === 'stick');
    if (stick && (o?.length ?? 0) > STICK_LONG) {
      const k = frame.state.kind, low = k === 'crouch' || k === 'kneel';
      const lean = clamp(((frame.state.pelvisPitch ?? 0) + (frame.state.spine?.flex ?? 0)) / STICK_LEAN[1], 0, 1);
      // (getting into or out of a chair (`carryBlend`), standing, from where the shoulder is over the hips with the trunk
      // upright, as the trunk leans: from the leaning shoulder the hand swung down and forward with it, 5 cm a frame)
      const off = dims.shoulderOff, upright = add(frame.state.pelvis, add(scale(fwd, off[2]), add(scale(right, s * Math.abs(off[0])), [0, off[1], 0])));
      const from = frame.state.carryBlend ? lerp(sh, upright, lean) : sh;
      let p = k === 'sit' ? overThigh(h, frame.world, 0.6 + STICK_LEAN[0] * lean, 0.1)
        : low ? add(add(knee(h), scale(fwd, 0.12)), add(scale(right, s * 0.04), [0, 0.06, 0]))
        : add(add(from, [0, -dims.upperArm - 0.08, 0]), add(scale(fwd, 0.24), scale(right, s * 0.02)));
      // (within an easy reach of the shoulder, as a rest is)
      { const d = sub(p, sh), Ld = length(d), far = dims.arm * 0.9; if (Ld > far) p = add(sh, scale(d, far / Ld)); }
      const dir = normalize(add(add(scale(fwd, Math.cos(STICK_UP)), [0, Math.sin(STICK_UP), 0]), scale(right, s * 0.15)));
      // (a fist round the handle, the knuckles forward and down, turned so the thing points along dir)
      const r0 = handRot(h, normalize(add(fwd, [0, -0.5, 0])), scale(right, -s), frame), along = qrot(qmul(r0, stick.offset.rot), [0, 1, 0]);
      return { pos: p, rot: qmul(qbetween(along, dir), r0) };
    }
    return frame.restHand[h];
  }
  // (a bundle held out by `k` toward the middle in front, for the other hand to take from: PRESENT_SIDE to its own side of
  // the middle, at least PRESENT_FWD in front of the shoulders; it reaching across the body for the bundle where it is
  // carried would lay that arm's forearm over the chest)
  function presented(hold, frame, k) {
    const h = hold.hand, c0 = carryPose(h, hold.kind, frame, {}), f = fwdOf(frame.state.yaw), r = rightOf(frame.state.yaw), c = frame.chest;
    const lat = dot(sub(c0.pos, c), r), fw = dot(sub(c0.pos, c), f), s = h === 'L' ? -1 : 1;
    const want = add(add(c0.pos, add(scale(r, (s * PRESENT_SIDE - lat) * (s * lat > PRESENT_SIDE ? 1 : 0)), scale(f, Math.max(0, PRESENT_FWD - fw)))), [0, PRESENT_UP, 0]);
    return lerpPose(c0, { pos: want, rot: c0.rot }, k);
  }
  // (the stick about to be taken from a bundle pushed out along itself in the bundle's hand (by the thumb), so that where
  // the taking hand closes on it (`at`, along it from its middle) is TAKE_GAP from where the bundle's hand holds it: the
  // two hands side by side on it, not one in the other; worked out once, from its hold as the take begins)
  function pushedOut(seg, hold, id, at, L) {
    seg.pushed = seg.pushed ?? {};
    if (seg.pushed[id]) return seg.pushed[id];
    const from = holds.get(id)?.offset ?? hold.offset, h = holds.get(id)?.hand ?? hold.hand, b = alongOf(from, h), lim = Math.max(0, L / 2 - 0.02);
    if (Math.abs(at - b) >= TAKE_GAP) return (seg.pushed[id] = { from, offset: from, moved: false });
    const b2 = clamp(at - (Math.sign(at - b) || Math.sign(at) || 1) * TAKE_GAP, -lim, lim), ax = qrot(from.rot, [0, 1, 0]);
    return (seg.pushed[id] = { from, offset: { pos: add(from.pos, scale(ax, b - b2)), rot: from.rot }, moved: true });
  }
  const kneesOf = frame => scale(add(frame.world.pos[R.sides.L.shin], frame.world.pos[R.sides.R.shin]), 0.5);
  // (how far over a thigh's line a hand resting on it is: the thigh's flesh and the hand's own thickness; an arm resting a
  // hand on its own thigh with the elbow out to that side)
  // (a point `lift` over a thigh's surface, `k` of the way from the hip to the knee, toward `dir` (by default the thigh's up:
  // the world's up square to it): the surface from the thigh's section where its capsule has one (the front of a thigh
  // lies well out from its bone), else its radius; the capsules' radii are cores, 0.9 of the surface)
  function overThigh(h, world, k, lift = 0, dir = null) {
    const hip = world.pos[R.sides[h].thigh], kn = world.pos[R.sides[h].shin], ax = normalize(sub(kn, hip));
    const up = normalize(reject(dir ?? [0, 1, 0], ax)), on = lerp(hip, kn, k);
    if (!CAPS) return add(on, scale(up, 0.08 + lift));
    const c = posed(CAPS, world)[CAPS.index.get('thigh' + h)];
    return add(on, scale(up, radiusToward(c, k, up) / 0.9 + lift));
  }
  const thighTop = (h, frame) => {
    const hip = frame.world.pos[R.sides[h].thigh], kn = frame.world.pos[R.sides[h].shin];
    return overThigh(h, frame.world, 0.78, 0.045, [0, 1, 0])[1] - lerp(hip, kn, 0.78)[1];
  };
  // (putting a thing away: the weight of the hand's way to the pocket (eased in over STOW_IN while it holds the thing, out
  // over STOW_OUT once it has let go of it there))
  function stowIn(h, t) {
    for (const x of stows) {
      if ((stowedBy.get(x.item)?.hand ?? holds.get(x.item)?.hand) !== h || t < x.t - STOW_IN || t >= x.t + STOW_OUT) continue;
      return t <= x.t ? clamp((t - (x.t - STOW_IN)) / STOW_IN, 0, 1) : 1;
    }
    return 1;
  }
  function stowWeight(h, t) {
    for (const x of stows) {
      if ((stowedBy.get(x.item)?.hand ?? holds.get(x.item)?.hand) !== h || t < x.t - STOW_IN || t >= x.t + STOW_OUT) continue;
      return t <= x.t ? smooth(clamp((t - (x.t - STOW_IN)) / STOW_IN, 0, 1)) : 1 - smooth(clamp((t - x.t) / STOW_OUT, 0, 1));
    }
    return 0;
  }
  // (the pocket: the trousers' front one, on the front of the thigh a little toward its outside below the hip's crease,
  // carried by the thigh as it turns (kneeling with the knee up, it faces up); the hand's fingers down along the thigh into
  // it, the palm on the leg)
  // (the pocket's mouth is POCKET_AT down the thigh from the hip joint: the hand comes to it with
  // its fingers pointing down along the thigh and tipped POCKET_TILT into it, the knuckles just clear of the hip and the
  // thigh (the fingers past them go under the cloth: into the pocket), and in its last POCKET_SLIDE share of the way slides
  // POCKET_IN on down the thigh, into it; `k`: how far along its way there it is, 0 to 1)
  function pocketPose(h, frame, k = 1) {
    const T = R.sides[h].thigh, dir = qrot(frame.world.rot[T], pocketDir[h]);
    const hip = frame.world.pos[T], kn = frame.world.pos[R.sides[h].shin], down = normalize(sub(kn, hip));
    if (!CAPS) return { pos: overThigh(h, frame.world, 0.2, SEAT_WRIST, dir), rot: handRot(h, normalize(sub(down, scale(dir, POCKET_TILT))), scale(dir, -1), frame), facing: dir };
    const mouth = outOfBody(pocketMouth(h, frame.world, dir), frame.world, h);
    // (the fingers point the way the body faces, laid along the thigh's front and tipped into it: standing, where the
    // pocket faces forward, down the thigh; with the knee raised and turned out, forward over its top (down that thigh,
    // out to the side, turned the hand back on its wrist, which could not, and its fingers went 9 cm into the thigh))
    const way = reject(add(scale(down, 2 * Math.max(0, -down[1])), fwdOf(frame.state.yaw)), dir), along = length(way) > 0.2 ? normalize(way) : down;
    const rot = handRot(h, normalize(sub(along, scale(dir, POCKET_TILT))), scale(dir, -1), frame);
    const slide = POCKET_IN * smooth(clamp((k - (1 - POCKET_SLIDE)) / POCKET_SLIDE, 0, 1));
    return { pos: add(sub(mouth, qrot(rot, knuckles[h])), scale(along, slide)), rot, facing: dir };
  }
  // (the pocket's mouth on the thigh's front, POCKET_AT down it or, where the trunk comes down over the hip's crease (a
  // thigh raised, kneeling or sitting), as much further down it as clears the trunk: pushed out of the trunk instead, it
  // went round to the side of the hip)
  function pocketMouth(h, world, dir) {
    const P = posed(CAPS, world), hr = CAPS.caps[CAPS.index.get('hand' + h)]?.r ?? 0.024, trunk = P.filter(c => c.group === 'trunk');
    const inTrunk = q => trunk.some(c => { const ab = sub(c.b, c.a), u = clamp(dot(sub(q, c.a), ab) / (dot(ab, ab) || 1), 0, 1); return dist(q, add(c.a, scale(ab, u))) < radiusAt(c, u) + hr + 0.004; });
    let q = null;
    for (let k = POCKET_AT; k <= POCKET_AT + 0.25 + 1e-9; k += 0.0125) { q = overThigh(h, world, k, hr + 0.004, dir); if (!inTrunk(q)) break; }
    return q;
  }
  const elbowsOut = (h, frame) => normalize(add(scale(rightOf(frame.state.yaw), h === 'L' ? -1 : 1), [0, -0.5, 0]));
  // (a bundle of sticks in one hand, kneeling, held lying forward and a little up, its loose ends out in front where the
  // other hand takes them: the hand turned from its resting turn as little as does that; the sticks' line in the hand is
  // the first held one's)
  function bundleForward(h, rot0, fwd) {
    const held = [...holds.entries()].find(([, v]) => v.hand === h); if (!held) return rot0;
    const axL = qrot(held[1].offset.rot, [0, 1, 0]), cur = qrot(rot0, axL), want0 = normalize(add(fwd, [0, 0.25, 0]));
    const want = dot(cur, want0) >= 0 ? want0 : scale(want0, -1);
    return qnorm(qmul(qbetween(cur, want), rot0));
  }
  // a hand's world rotation from where its fingers point and which way its palm faces
  function handRot(h, alongW, palmW, frame) {
    const Y = normalize(alongW); let Pm = normalize(reject(palmW, Y));
    if (length(Pm) < 0.5) Pm = normalize(reject(rightOf(frame.state.yaw), Y));
    // the hand bone's local palm is +X (left) or -X (right)
    const X = h === 'L' ? Pm : scale(Pm, -1), Z = cross(X, Y);
    return qbasis(X, Y, Z);
  }
  // the face as a world has it: the mouth (the lips' middle: their bones' ends as the rest pose has them, carried with the
  // head, so the jaw opening does not move it; without lip bones, MOUTH_FROM_EYES from the eyes' middle) and the face's
  // own forward, up and left
  const faceRest = (() => {
    const h = R.head; if (h < 0) return null;
    const W0 = fk(rig, restPose(rig)), L = R.lips ?? {}, ids = [L.upper, L.lower, L.cornerL, L.cornerR];
    let m;
    if (ids.every(i => i != null && i >= 0)) m = scale(ids.reduce((s_, i) => add(s_, tailOf(rig, W0, i)), [0, 0, 0]), 1 / ids.length);
    else { const e = R.eye?.L >= 0 && R.eye?.R >= 0 ? scale(add(W0.pos[R.eye.L], W0.pos[R.eye.R]), 0.5) : W0.pos[h]; m = add(e, MOUTH_FROM_EYES); }
    return { mouth: sub(m, W0.pos[h]), rot: W0.rot[h] };
  })();
  function faceOf(world) {
    if (!faceRest) return null;
    const dq = qmul(world.rot[R.head], qconj(faceRest.rot)), fw = qrot(dq, rig.forward ?? [0, 0, 1]), up = qrot(dq, [0, 1, 0]);
    return { mouth: add(world.pos[R.head], qrot(dq, faceRest.mouth)), fwd: fw, up, left: normalize(cross(up, fw)) };
  }
  // the hand holding a thing to be bitten (its hold `off` in the hand's frame, a long thing along its local Y, o.length long)
  // with its end away from the wrist at the lips: the thing pointing out from the mouth along the face's forward, `down` down
  // and `side` out to the hand's side for each of that, turned about its own line so that the wrist lies under it toward
  // the hand's side, and by `roll` more. The hand's pose, and `out`: the thing's line out from the mouth
  function biteHand(frame, off, o, h, { down = EAT_DOWN[0], side = EAT_SIDE[0], roll = 0 } = {}) {
    const F = frame.face, toSide = scale(F.left, h === 'L' ? 1 : -1);
    const out = normalize(add(F.fwd, add(scale(F.up, -down), scale(toSide, side))));
    const ax = qrot(off.rot, [0, 1, 0]), s = dot(ax, off.pos) >= 0 ? 1 : -1, Y = scale(out, -s);
    const c = add(sub(frame.mouth, scale(F.up, EAT_UNDER)), scale(out, EAT_LIPS + (o.length ?? 0.14) / 2));
    const rot0 = qbetween([0, 1, 0], Y), wl = qrot(qconj(off.rot), scale(off.pos, -1));
    const v0 = reject(qrot(rot0, wl), Y), want = reject(add(scale(F.up, -1), scale(toSide, 0.5)), Y);
    const th = (length(v0) > 1e-6 && length(want) > 1e-6 ? Math.atan2(dot(cross(v0, want), Y), dot(v0, want)) : 0) + roll;
    return { ...pmul({ pos: c, rot: qnorm(qmul(qaxis(Y, th), rot0)) }, pinv(off)), out };
  }
  // (how it is held for the bite: of EAT_DOWN's and EAT_SIDE's slopes and the turns about its line, the one the arm reaches
  // best, its hand turned as asked within the wrist's bend, with the wrist and the arm clear of the body, tried by solving
  // the arm as it will be solved; once for each bite, from the face as the bite begins. Held with the turn that put the
  // wrist under it, the hand was asked for more than the wrist gives, and the food came up to the cheek, the nose or the
  // hat's brim instead of the lips)
  function biteHold(frame, off, o, h) {
    const f = fwdOf(frame.state.yaw), r = rightOf(frame.state.yaw), sg = h === 'L' ? -1 : 1, seated = frame.state.kind === 'sit';
    const pole = normalize(add([0, -1, 0], add(scale(r, sg * (seated ? 1.0 : 0.9)), scale(f, seated ? -0.7 : -0.3))));
    // (the face's front, from the chin to the brow a little in front of the skin, and what is worn on the head, as the head
    // was a frame ago: the hand and the food keep EAT_FACE off the one (the food but its bitten end) and EAT_WORN off the
    // other, with the forearm)
    const F = frame.face, m = frame.mouth, hR = CAPS?.caps[CAPS.index.get('hand' + h)]?.r ?? 0.024, L = o.length ?? 0.14, fr = (o.diameter ?? 0.023) / 2;
    const chin = sub(m, add(scale(F.up, 0.04), scale(F.fwd, 0.012))), brow = add(m, scale(F.up, 0.075));
    const Pw = CAPS ? posed(CAPS, frame.faceWorld ?? frame.world) : null, worn = Pw ? CAPS.caps.map((c, i) => (c.group === 'worn' ? Pw[i] : null)).filter(Boolean) : [];
    const ev = q => {
      const B = biteHand(frame, off, o, h, q), P = { root: frame.pose.root, d: frame.pose.d.slice() }, W = { pos: frame.world.pos.slice(), rot: frame.world.rot.slice() };
      const ha = add(B.pos, qrot(B.rot, [0, 0.02, 0])), hb = add(B.pos, qrot(B.rot, knuckles[h] ?? [0, 0.08, 0]));
      const fa = add(m, scale(B.out, EAT_LIPS + 0.03)), fb = add(m, scale(B.out, EAT_LIPS + L - fr));
      let near = Math.max(0, EAT_FACE + hR + 0.012 - segSeg(ha, hb, chin, brow).d, EAT_FACE + fr + 0.012 - segSeg(fa, fb, chin, brow).d);
      const sv = solveLimb(rig, P, h, 'arm', { pos: B.pos, rot: B.rot, pole }, W), hr = W.rot[R.sides[h].hand];
      // (the wrist and the forearm's twist kept EAT_WRIST inside their limits: at the edge of them, the trunk leaning in to
      // meet the bite took the hand past them, and the food tipped up into the nose)
      let edge = 0;
      for (const [i, keys] of [[R.sides[h].hand, ['flex', 'abd']], [R.sides[h].forearmTwist, ['twist']]]) {
        const J = i >= 0 ? rig.joint[i]?.lim : null; if (!J) continue;
        const A = jointAngles(rig, i, P.d[i]);
        for (const k_ of keys) if (J[k_] && J[k_][1] > J[k_][0]) edge += Math.max(0, A[k_] - (J[k_][1] * Math.PI / 180 - EAT_WRIST), (J[k_][0] * Math.PI / 180 + EAT_WRIST) - A[k_]);
      }
      const c = Math.abs(hr[0] * B.rot[0] + hr[1] * B.rot[1] + hr[2] * B.rot[2] + hr[3] * B.rot[3]);
      // (and where it would not be moved: the wrist out of the body (outOfBody), the arm clear of it (clearLimbs))
      const moved = CAPS ? dist(outOfBody(B.pos, frame.world, h), B.pos) + Math.max(0, limbPen(limbIds['arm' + h], W).depth) : 0;
      for (const C of worn) for (const [a_, b_, r_] of [[ha, hb, hR], [fa, fb, fr], [W.pos[R.sides[h].forearm], B.pos, CAPS.caps[CAPS.index.get('forearm' + h)]?.r ?? 0.03]]) { const g = segSeg(a_, b_, C.a, C.b); near = Math.max(near, EAT_WORN + r_ + radiusAt(C, g.t) - g.d); }
      return 2 * Math.acos(Math.min(1, c)) + edge * 2 + sv.error * 10 + moved * 30 + near * 20 + Math.abs(q.roll) * 0.02;
    };
    let best = null;
    for (const down of EAT_DOWN) for (const side of EAT_SIDE) for (let k = -12; k < 12; k++) { const q = { down, side, roll: k * Math.PI / 12 }, c = ev(q); if (!best || c < best.c) best = { q, c }; }
    for (const st of [Math.PI / 24, Math.PI / 48, Math.PI / 96]) for (const sgn of [-1, 1]) { const q = { ...best.q, roll: best.q.roll + sgn * st }, c = ev(q); if (c < best.c) best = { q, c }; }
    return best.q;
  }
  const lerpPose = (a, b, u) => ({ pos: lerp(a.pos, b.pos, u), rot: qslerp(a.rot, b.rot, u) });
  // (a hand's way from one side of the body to the other bows out forward, so that its middle is HAND_ROUND further in
  // front of the chest than the further of its ends: the straight line between the two sides passes close in front of the
  // belly, the forearm trailing back through it)
  // (the sides are the posture's own, about its pelvis, not the chest where the last frame's reach has it: the bow moves the
  // reach, which moved the chest, which turned the bow off again, a hand flicking 30 cm and back every frame; and it comes on
  // by how far the two ends lie to either side, not all at once)
  function roundFront(a, b, g, frame) {
    const p = lerpPose(a, b, g); if (!(g > 0 && g < 1) || !frame.state?.pelvis) return p;
    const f = fwdOf(frame.state.yaw), r = rightOf(frame.state.yaw), c = frame.state.pelvis;
    const lat = q => dot(sub(q, c), r), fw = q => dot(sub(q, c), f);
    const across = clamp(-lat(a.pos) * lat(b.pos) / (ROUND_SIDE * ROUND_SIDE), 0, 1);
    if (!(across > 0)) return p;
    const need = Math.max(fw(a.pos), fw(b.pos)) + HAND_ROUND - fw(lerp(a.pos, b.pos, 0.5));
    return need > 0 ? { ...p, pos: add(p.pos, scale(f, need * across * Math.sin(Math.PI * g))) } : p;
  }
  // an arm hanging and swinging from the shoulder: the upper arm turned forward by the shoulder's flexion and out by its
  // abduction, the forearm bent forward from it by the elbow's; the palm toward the thigh, turned a little back
  function armFK(sh, A, yaw, h) {
    const f = fwdOf(yaw), r = rightOf(yaw), out = h === 'L' ? scale(r, -1) : r;
    const ua = normalize(add(scale([0, -1, 0], Math.cos(A.flex) * Math.cos(A.abd)), add(scale(f, Math.sin(A.flex)), scale(out, Math.cos(A.flex) * Math.sin(A.abd)))));
    const elbow = add(sh, scale(ua, dims.upperArm));
    const fa = qrot(qaxis(normalize(cross(ua, f)), A.elbow), ua);
    return { wrist: add(elbow, scale(fa, dims.forearm)), along: fa, palm: normalize(add(scale(out, -1), scale(f, -0.35))), elbow };
  }
  // an arm to a hand pose. With `n`, the elbow's turn about the line from the shoulder to the hand is tried from the
  // natural one (the pole's) n steps of 22.5 degrees each way, and the turn whose hand comes nearest the asked rotation
  // wins (a little preference for the natural one): an arm has a turn to spare that the wrist has not
  // With `memo` ({ ang, t } kept by the caller, per hand) the turn goes on from the last frame's: tried in sixteenths
  // either side of it, a change paying for the elbow's travel; a fresh search on the coarse steps only when there is
  // none (a turn chosen afresh each frame flips between two near-equal ones, a jump of the elbow of several centimetres)
  function armTo(pose, h, T, pole, world, n = 0, memo = null, tNow = 0) {
    if (!n || !T.rot) { if (memo) memo.t = -Infinity; return { ...solveLimb(rig, pose, h, 'arm', { pos: T.pos, rot: T.rot, pole }, world), d: null }; }
    const axis = normalize(sub(T.pos, world.pos[R.sides[h].upperarm]));
    const fresh = !memo || !(tNow - memo.t > 0 && tNow - memo.t < 0.1);
    const angles = fresh ? Array.from({ length: 2 * n + 1 }, (_, k) => (k - n) * Math.PI / 8) : [-2, -1, 0, 1, 2].map(k => memo.ang + k * Math.PI / 32);
    // (the elbow's distance from the shoulder-to-hand line: what a turn moves it by, per radian)
    const el = sub(world.pos[R.sides[h].forearm], world.pos[R.sides[h].upperarm]), arm = length(sub(el, scale(axis, dot(el, axis))));
    let best = null;
    for (const ang of angles) {
      const d = pose.d.slice(), wv = { pos: world.pos.slice(), rot: world.rot.slice() };
      const r = solveLimb(rig, { root: pose.root, d }, h, 'arm', { pos: T.pos, rot: T.rot, pole: qrot(qaxis(axis, ang), pole) }, wv);
      const hr = r.world.rot[R.sides[h].hand], c = Math.abs(hr[0] * T.rot[0] + hr[1] * T.rot[1] + hr[2] * T.rot[2] + hr[3] * T.rot[3]);
      const cost = 2 * Math.acos(Math.min(1, c)) + 0.08 * Math.abs(ang) + r.error * 10 + (fresh ? 0 : Math.abs(ang - memo.ang) * arm * SWIVEL_TRAVEL);
      if (!best || cost < best.cost) best = { ...r, d, cost, ang, rotError: 2 * Math.acos(Math.min(1, c)) };
    }
    if (memo) { memo.ang = clamp(best.ang, -n * Math.PI / 8, n * Math.PI / 8); memo.t = tNow; }
    return best;
  }
  const preciseTurn = { L: { ang: 0, t: -Infinity }, R: { ang: 0, t: -Infinity } };
  const twistMem = { L: {}, R: {} };

  // ---------------------------------------------------------------------------------------------- self-collision
  const CAPS = capsules, limbIds = {};
  if (CAPS) for (const h of ['L', 'R']) {
    limbIds['arm' + h] = ['upperarm', 'forearm', 'hand'].map(n => CAPS.index.get(n + h)).filter(i => i != null);
    limbIds['leg' + h] = ['thigh', 'shin', 'foot'].map(n => CAPS.index.get(n + h)).filter(i => i != null);
  }
  const pairsOf = new Map();
  // (`floor`: below 0, how far clear the limb is, as the nearest pair's gap)
  function limbPen(ids, world, floor = 0) {
    if (!world) return { depth: 0 };
    const key = ids.join(','); let pairs = pairsOf.get(key);
    // (a leg answers for the trunk and the other leg; an arm in it is the arm's to clear)
    if (!pairs) { const set = new Set(ids), legs = CAPS.caps[ids[0]]?.group === 'leg'; pairs = CAPS.pairs.filter(([i, j]) => (set.has(i) || set.has(j)) && !(legs && (CAPS.caps[i].group === 'arm' || CAPS.caps[j].group === 'arm'))); pairsOf.set(key, pairs); }
    const P = posed(CAPS, world); let worst = { depth: floor };
    for (const [i, j] of pairs) {
      const { depth, normal } = pairDepth(P[i], P[j]);
      if (depth > worst.depth) worst = { depth, i, j, normal, mine: ids.includes(i) ? i : j };
    }
    return worst;
  }
  function outOfBody(p, world, h) {
    const P = posed(CAPS, world), hr = CAPS.caps[CAPS.index.get('hand' + h)]?.r ?? 0.024;
    let q = p.slice();
    for (let it = 0; it < 3; it++) {
      let moved = false;
      for (const c of P) {
        if (c.group === 'arm') continue;
        // (a leg by its section toward the hand: the thigh's front is well out from its bone)
        const ab = sub(c.b, c.a), u = clamp(dot(sub(q, c.a), ab) / (dot(ab, ab) || 1), 0, 1), on = add(c.a, scale(ab, u)), d = dist(q, on);
        const n = d > 1e-6 ? scale(sub(q, on), 1 / d) : [0, 1, 0], need = (c.group === 'leg' ? radiusToward(c, u, n) : radiusAt(c, u)) + hr + 0.004;
        if (d < need) { q = add(on, scale(n, need)); moved = true; }
      }
      if (!moved) break;
    }
    return q;
  }
  // a hand's target moved off the legs (their sections where they have them): the hand's capsule placed at the target with
  // the hand turned as it was a frame ago (what the arm really gives it, not what was asked), and the forearm's wrist half
  // from where the elbow is to the target; moved out along the contact's normal by what overlaps, a few times
  const legIds = CAPS ? CAPS.caps.map((c, i) => (c.group === 'leg' ? i : -1)).filter(i => i >= 0) : [];
  function offLegs(p, world, h) {
    const hn = handNow[h]; if (!hn) return p;
    const hi = CAPS.index.get('hand' + h), fi = CAPS.index.get('forearm' + h); if (hi == null) return p;
    const P = posed(CAPS, world), hc = P[hi], fc = fi != null ? P[fi] : null, elbow = world.pos[R.sides[h].forearm];
    const kn = knuckles[h] ?? [0, 0.08, 0];
    let q = p.slice();
    for (let it = 0; it < 3; it++) {
      let push = null;
      const hand = { ...hc, a: add(q, qrot(hn.rot, [0, 0.02, 0])), b: add(q, qrot(hn.rot, kn)) };
      const fore = fc ? { ...fc, a: elbow, b: q } : null;
      for (const j of legIds) {
        const leg = P[j];
        for (const [cap, wrist] of [[hand, 1], [fore, 0]]) {
          if (!cap) continue;
          const d = pairDepth(cap, leg), need = d.depth + OFF_LEGS;
          if (need <= 0) continue;
          // (a forearm touching near its elbow cannot be lifted off by its wrist: only its wrist half is)
          const k = wrist ? 1 : d.q.s; if (k < 0.45) continue;
          const mv = scale(d.normal, Math.min(0.06, need / k));
          if (!push || length(mv) > length(push)) push = mv;
        }
      }
      if (!push) break;
      q = add(q, push);
    }
    return q;
  }
  // (each limb's turn about its shoulder-to-hand line is kept from frame to frame and changes smoothly, at most a fifth of
  // a radian a frame, easing back to none once the limb is clear; the turn is measured from where the elbow or knee
  // actually was a frame ago (in the trunk's frame), so a solve whose own elbow jumps does not take the arm with it)
  const swivel = {};
  // (the head with what it wears: a hat's brim, a cap's bill, the hair)
  const headIds = CAPS ? CAPS.caps.map((c, i) => (c.name === 'head' || c.name === 'neck' || c.group === 'worn' || c.group === 'hair' ? i : -1)).filter(i => i >= 0) : [];
  let headK = 1;
  // (what the head must stay clear of when it turns: the hands, the arms as their own solve puts them (before they are
  // kept out of the body: that solve follows the hands' targets and the trunk only, so the head never chases where
  // clearing them moved the elbows), the legs; the worst overlap, m)
  const headFixed = CAPS ? CAPS.caps.map((c, i) => (c.group === 'arm' || c.group === 'leg' ? i : -1)).filter(i => i >= 0) : [];
  function headClearOf(world) {
    const P = posed(CAPS, world);
    let worst = 0;
    for (const i of headIds) {
      const A = P[i];
      for (const j of headFixed) { const C = P[j], q = segSeg(A.a, A.b, C.a, C.b); worst = Math.max(worst, radiusAt(A, q.s) + radiusAt(C, q.t) - q.d); }
    }
    return worst;
  }
  // (the head and what it wears against the hands where their targets put them, and against the line each working arm
  // takes from its shoulder to its hand, for the trunk's reach: bent to pick something up, the body stops short of bowing
  // its face, its hat's brim, into the hand that holds a bundle under it; reaching across in front of itself, it turns and
  // straightens until the brim is out of the arm's way. A hand's capsule from its target, the knuckles where the rest pose
  // has them in the hand's frame; a hand meant to come to the face (eating) is left out)
  const knuckles = {};
  if (CAPS) { const W0 = fk(rig, restPose(rig)); for (const h of ['L', 'R']) { const S = R.sides[h], mid = S.fingers.middle?.[0] ?? -1; knuckles[h] = mid >= 0 ? qrot(qconj(W0.rot[S.hand]), sub(W0.pos[mid], W0.pos[S.hand])) : [0, 0.08, 0]; } }
  // (where a pinch holds a thing, in the hand's frame: between the thumb's and the index finger's tips)
  const pinchAt = { L: gripOffset(rig, 'L', { kind: 'pinch' }).pos, R: gripOffset(rig, 'R', { kind: 'pinch' }).pos };
  // (the edge of what is worn on the head toward one side: the end of a brim's or a bill's capsule furthest along the
  // head's forward and toward that side, by `toSide` as much again, out by its radius that way; null with nothing worn)
  function brimEdge(world, hf, side, toSide = 0.5) {
    if (!CAPS) return null;
    const P = posed(CAPS, world), hp = world.pos[R.head];
    let best = null;
    for (const i of headIds) {
      const c = CAPS.caps[i]; if (c.group !== 'worn' || /crown/i.test(c.name)) continue;
      for (const q of [P[i].a, P[i].b]) { const d = sub(q, hp), sc = dot(d, hf) + toSide * dot(d, side); if (!best || sc > best.sc) best = { sc, p: add(q, scale(normalize(add(hf, scale(side, toSide))), c.r)) }; }
    }
    return best?.p ?? null;
  }
  function headOnHands(world, targets) {
    const P = posed(CAPS, world), hr = CAPS.caps[CAPS.index.get('handL')]?.r ?? 0.024;
    let worst = 0;
    for (const h of ['L', 'R']) {
      const T = targets[h];
      if (!T?.rot || T.relaxed || T.noReach || T.toFace || (T.w ?? 1) < 1) continue;
      const a = add(T.pos, qrot(T.rot, [0, 0.02, 0])), b = add(T.pos, qrot(T.rot, knuckles[h]));
      const ua = CAPS.caps[CAPS.index.get('upperarm' + h)]?.r ?? 0.045, sh = world.pos[R.sides[h].upperarm];
      // (the arm's line from a third of the way out from the shoulder, so the shoulder's own place beside the neck is
      // not counted)
      const s0 = lerp(sh, T.pos, 0.33);
      for (const i of headIds) {
        const A = P[i], q = segSeg(A.a, A.b, a, b), qa = segSeg(A.a, A.b, s0, T.pos);
        worst = Math.max(worst, radiusAt(A, q.s) + hr + 0.01 - q.d, radiusAt(A, qa.s) + ua - qa.d);
      }
    }
    return worst;
  }
  // (how far the trunk folds into the thighs: the chest against each whole thigh; the abdomen, which shares the hip with
  // the thigh, only against the thigh beyond the hip's own flesh (from 40% of the way to the knee), so a hip that bends
  // is not counted as the trunk in the thigh)
  const FOLD_FROM = 0.4;
  // (the trunk's inclination from upright: the line from the middle of the hips to the base of the neck, as a squat lift's
  // trunk inclination is measured)
  const neckBase = R.neck.find(i => i >= 0) ?? R.head;
  const trunkIncline = w => { const hm = scale(add(w.pos[R.sides.L.thigh], w.pos[R.sides.R.thigh]), 0.5), d = normalize(sub(w.pos[neckBase], hm)); return Math.acos(clamp(d[1], -1, 1)); };
  function trunkOnThighs(P) {
    let pen = 0;
    for (const tn of ['abdomenL', 'abdomenR', 'chestL', 'chestR']) for (const ln of ['thighL', 'thighR']) {
      const A = P[CAPS.index.get(tn)], B = P[CAPS.index.get(ln)]; if (!A || !B) continue;
      const u0 = tn.startsWith('abdomen') ? FOLD_FROM : 0, b0 = lerp(B.a, B.b, u0), q = segSeg(A.a, A.b, b0, B.b);
      pen = Math.max(pen, radiusAt(A, q.s) + radiusAt(B, u0 + q.t * (1 - u0)) - q.d);
    }
    return pen;
  }
  // (the pose halfway between the last frame's and `pose`, as playback blends two frames: each bone's turn in its parent's
  // frame blended and normalized, the root's place midway; null when there is no last frame just before)
  let lastLocal = null;
  const midWorld = (pose, tNow) => {
    if (!lastLocal || !(tNow - lastLocal.t > 0 && tNow - lastLocal.t < 0.05)) return null;
    const cur = localQuats(rig, pose), q = new Float32Array(rig.count * 4), A = lastLocal.q;
    for (let i = 0; i < rig.count; i++) {
      const b = cur[i]; let s_ = A[i * 4] * b[0] + A[i * 4 + 1] * b[1] + A[i * 4 + 2] * b[2] + A[i * 4 + 3] * b[3] < 0 ? -1 : 1;
      const x = A[i * 4] + s_ * b[0], y = A[i * 4 + 1] + s_ * b[1], z = A[i * 4 + 2] + s_ * b[2], w = A[i * 4 + 3] + s_ * b[3], L = Math.hypot(x, y, z, w) || 1;
      q[i * 4] = x / L; q[i * 4 + 1] = y / L; q[i * 4 + 2] = z / L; q[i * 4 + 3] = w / L;
    }
    return worldFromLocal(rig, q, lerp(lastLocal.root, pose.root.pos, 0.5));
  };
  const deeper = (a, b) => (b && b.depth > a.depth ? b : a);
  const poleOf = (world, root, mid, end) => { const ax = normalize(sub(world.pos[end], world.pos[root])), el = sub(world.pos[mid], world.pos[root]); return normalize(sub(el, scale(ax, dot(el, ax)))); };
  // (each limb's place a frame ago, for whether it is still)
  const placeMem = {};
  function clearLimbs(pose, world, targets, s, tNow) {
    for (const kind of ['leg', 'arm']) for (const h of ['L', 'R']) {
      const ids = limbIds[kind + h]; if (!ids?.length) continue;
      const key = kind + h, S = R.sides[h], root = kind === 'arm' ? S.upperarm : S.thigh, end = kind === 'arm' ? S.hand : S.foot, mid = kind === 'arm' ? S.forearm : S.shin;
      const ref = kind === 'arm' ? R.spine[R.spine.length - 1] : 0;
      const T = kind === 'arm' ? { pos: targets[h].pos, rot: targets[h].rot } : { pos: world.pos[end].slice(), rot: world.rot[end].slice() };
      const axis0 = normalize(sub(T.pos, world.pos[root])), el0 = sub(world.pos[mid], world.pos[root]), pole0 = normalize(sub(el0, scale(axis0, dot(el0, axis0))));
      // (the turn from this frame's own solve to the elbow a frame ago)
      const mem = swivel[key], recent = mem && tNow > mem.t && tNow - mem.t < 0.1;
      let prev = 0;
      if (recent) { const pw = qrot(world.rot[ref], mem.pole), pp = sub(pw, scale(axis0, dot(pw, axis0))), L = length(pp); if (L > 1e-3) { const pn = scale(pp, 1 / L); prev = Math.atan2(dot(cross(pole0, pn), axis0), dot(pole0, pn)); } }
      // (the hand moved off its target to get the arm clear is kept from frame to frame too: easing back to none, changing
      // by at most 4 cm a frame)
      const push0 = recent && mem.push ? mem.push : [0, 0, 0];
      const remember = (w, active, push = [0, 0, 0], ang = 0) => { swivel[key] = { pole: qrot(qconj(w.rot[ref]), poleOf(w, root, mid, end)), t: tNow, active, push, ang, depth: Math.max(0, limbPen(ids, w).depth) }; };
      // (and halfway from the last frame, as a clip's playback blends the two: a limb that is clear at both frames may pass
      // through the body between them; its overlap there counts as much as at the frame)
      // (less what the last frame itself had: half of that is in the blend whatever this frame does)
      const prevD = mem && recent ? (mem.depth ?? 0) : 0, midOf = P => { const m = limbPen(ids, midWorld(P, tNow)); return { ...m, depth: m.depth - prevD }; };
      const pen = deeper(limbPen(ids, world), midOf(pose));
      // (clear, and either easing back already done or the solve's own elbow still where it was: nothing to do)
      if (pen.depth < 0.002 && (recent && mem.active ? Math.abs(prev) < 0.01 && length(push0) < 0.004 : !recent || Math.abs(prev) < 0.25)) { remember(world, false); continue; }
      const Tbase = T.pos.slice(), PUSH = CLEAR_PUSH;
      const pushTo = (p) => { const dp = sub(p, push0), L = length(dp); return L > PUSH ? add(push0, scale(dp, PUSH / L)) : p; };
      // (eased back only as far as it stays clear: eased back into the body and pushed out again, frame after frame, a
      // resting hand crept and snapped back six times a second, a shiver; held where it touches, it rests)
      // (a hand at rest only, seated, its place still or moving slowly (under CLEAR_STILL a frame): one at work (handing a
      // thing over, taking from the other hand), or on its way into or out of a rest, goes on to its mark; eased back
      // slowly, CLEAR_STEPS a frame, so it settles onto where it touches rather than drops onto it)
      let st = placeMem[key];
      if (kind === 'arm' && (!st || tNow > st.t + 1e-9)) st = placeMem[key] = { t: tNow, pos: targets[h].pos.slice(), prev: st && tNow - st.t < 0.1 ? st.pos : null };
      const resting = kind === 'arm' && s.kind === 'sit' && !!(targets[h].idle || targets[h].relaxed) && !!(st?.prev && dist(st.prev, st.pos) < CLEAR_STILL);
      if (kind === 'arm') {
        let back = scale(push0, CLEAR_EASE);
        if (length(push0) > 1e-4 && resting) {
          const clear = k => { const d = pose.d.slice(), wv = { pos: world.pos.slice(), rot: world.rot.slice() }; const r = solveLimb(rig, { root: pose.root, d }, h, kind, { pos: add(Tbase, scale(push0, k)), rot: T.rot, pole: qrot(qaxis(axis0, prev), pole0) }, wv); return limbPen(ids, r.world, -1).depth <= -CLEAR_GAP; };
          const k = resting ? CLEAR_STEPS.find(clear) : CLEAR_EASE; back = scale(push0, k ?? 1);
        }
        T.pos = add(Tbase, pushTo(back));
      }
      // (a turn costs what the elbow or knee travels in the frame, against what it clears: a few millimetres of touching is
      // not worth a flick of the elbow (centimetres a frame), and a contact the turn cannot change (a pinned hand against
      // the head) is not chased from frame to frame)
      const swing = length(sub(el0, scale(axis0, dot(el0, axis0)))) * SWIVEL_TRAVEL;
      const tryAt = (Tp, angles) => {
        const axis = normalize(sub(Tp.pos, world.pos[root]));
        let best = null;
        for (const ang of angles) {
          const d = pose.d.slice(), wv = { pos: world.pos.slice(), rot: world.rot.slice() };
          const r = solveLimb(rig, { root: pose.root, d }, h, kind, { pos: Tp.pos, rot: Tp.rot, pole: qrot(qaxis(axis, ang), pole0) }, wv);
          // (the forearm's twist kept on the side the arm's own solve kept it (twistOnSide), moved by what this turn asks)
          const tm = kind === 'arm' ? twistMem[h] : null;
          if (tm?.out != null && tm.t === tNow && tm.asked != null && r.twistAsked != null && Tp.rot) r.world = setTwist(rig, { root: pose.root, d }, h, 'arm', clamp(tm.out + angDiff(r.twistAsked, tm.asked), -TWIST_LIMIT, TWIST_LIMIT), Tp.rot, r.world);
          const pn = deeper(limbPen(ids, r.world), midOf({ root: pose.root, d }));
          // (a turn back toward the solve's own that brings it into the body costs what it gives up: turned back into
          // contact and out again, the elbow cycled; held at the contact, it rests)
          const cost = Math.max(0, pn.depth - SWIVEL_SLACK) * 20 + Math.abs(ang) * 0.004 + Math.abs(ang - prev) * swing + r.error * 5 + (resting && pn.depth > CLEAR_HOLD && Math.abs(ang) < Math.abs(prev) ? (Math.abs(prev) - Math.abs(ang)) * CLEAR_BACK : 0);
          if (!best || cost < best.cost) best = { d, world: r.world, pen: pn, cost, ang };
          if (pn.depth < 0.0015 && r.error < 0.005 && ang === angles[0]) break;
        }
        return best;
      };
      const A = swivelTurns(prev, kind, recent && mem.active ? mem.ang ?? prev : prev);
      let best = tryAt(T, A);
      // (still in: the hand moved out along the contact's normal (away from what the arm is in), then turned again; a
      // straight arm brushing a hip swings a little wider)
      for (let k = 0; k < 4 && best && best.pen.depth > 0.003 && kind === 'arm'; k++) {
        // (an upper arm against the trunk's side moves its hand out by more than the depth: the elbow follows by less)
        const n = best.pen.mine === best.pen.i ? best.pen.normal : scale(best.pen.normal, -1), up = best.pen.mine === ids[0] ? 2.2 : 1.2;
        const T2 = { pos: add(Tbase, pushTo(sub(add(T.pos, scale(n, best.pen.depth * up + 0.004)), Tbase))), rot: T.rot };
        if (dist(T2.pos, T.pos) < 1e-4) break;
        const b2 = tryAt(T2, A); if (b2 && b2.pen.depth < best.pen.depth) { best = b2; T.pos = T2.pos; } else break;
      }
      const dbg = typeof process !== 'undefined' && process.env?.DEBUG_CLEAR_AT && Math.abs(tNow - +process.env.DEBUG_CLEAR_AT) < 0.02;
      if (dbg) console.log('clear', s.kind, JSON.stringify(targets[h].idle ?? null), kind, h, 'before', pen.depth.toFixed(3), CAPS.caps[pen.i]?.name, CAPS.caps[pen.j]?.name, 'best', best?.pen.depth.toFixed(3), CAPS.caps[best?.pen.i]?.name, CAPS.caps[best?.pen.j]?.name, 'ang', best?.ang.toFixed(2), 'prev', prev.toFixed(2));
      if (best) { for (let i = 0; i < best.d.length; i++) pose.d[i] = best.d[i]; world = best.world; remember(world, true, kind === 'arm' ? sub(T.pos, Tbase) : [0, 0, 0], best.ang); }
    }
    return world;
  }

  // ---------------------------------------------------------------------------------------------- balance
  // a body standing on its feet keeps its centre of mass over them (and over the hands where they lean on something):
  // when a state asks (balanceW), the trunk leans forward or back and the pelvis shifts sideways until the centre of mass
  // (Winter's segment masses, the legs on their feet) is a few centimetres inside the support
  // (the correction is kept from frame to frame and changes no faster than a body shifts its weight; a foot about to lift
  // stops counting as support a quarter second before it does, so the weight is over the other foot in time)
  const bal = { pitch: 0, lat: 0, fwd: 0 };
  function balanced(s0, seg, t, dt) {
    const w = s0.balanceW ?? 0;
    const want = { pitch: 0, lat: 0, fwd: 0 };
    let s = s0;
    if (w > 0) {
      s = cloneState(s0);
      // (when each planted foot next lifts, within a quarter second: the one lifting soonest is not counted, unless both
      // are about to and it is the later of the two)
      const ks = [0.06, 0.12, 0.18, 0.25, 0.32], aheads = ks.map(k => { let sg = seg; while (sg.next && t + k >= sg.a.t1) sg = sg.next; return sg.at(Math.min(t + k, sg.a.t1 - 1e-4)); }), pts = [];
      const liftIn = {};
      for (const h of ['L', 'R']) { const i = aheads.findIndex(A => A?.feet?.[h] && (A.feet[h].planted === false || (A.feet[h].lift ?? 0) > 0.004)); liftIn[h] = i < 0 ? Infinity : ks[i]; }
      const latest = Math.max(liftIn.L, liftIn.R);
      for (const h of ['L', 'R']) {
        const F = s.feet[h]; if (!F || F.planted === false || (F.lift ?? 0) > 0.004) continue;
        if (liftIn[h] < Infinity && liftIn[h] < latest) continue;
        const f = fwdOf(F.yaw ?? s.yaw), r = rightOf(F.yaw ?? s.yaw);
        for (const [x, z] of [[-dims.heelBack, -0.03], [-dims.heelBack, 0.03], [dims.toeFwd * 0.85, -0.04], [dims.toeFwd * 0.85, 0.045]]) pts.push(add(add(F.pos, scale(f, x)), scale(r, z)));
      }
      for (const p of s.supportHands ?? []) pts.push(p);
      if (pts.length >= 2) {
        const hull = supportHull(pts), cen = scale(pts.reduce((x, y) => add(x, y), [0, 0, 0]), 1 / pts.length);
        const f = fwdOf(s.yaw), r = rightOf(s.yaw), probe = cloneState(s);
        for (let it = 0; it < 3; it++) {
          probe.pelvisPitch = s.pelvisPitch + want.pitch; probe.pelvis = add(add(s.pelvis, scale(r, want.lat)), scale(f, want.fwd));
          const com = massCentre(rig, quickPose(probe)), d = insideHull(hull, com), need = 0.03;
          if (d >= need) break;
          const dir = normalize([cen[0] - com[0], 0, cen[2] - com[2]]), e = scale(dir, (need - d) * 1.05);
          // (forward and back: half by leaning the trunk, half by moving the hips over the feet; sideways: the hips)
          want.pitch = clamp(want.pitch + dot(e, f) * 2.2, -0.35, 0.6); want.fwd = clamp(want.fwd + dot(e, f) * 0.55, -0.1, 0.1); want.lat = clamp(want.lat + dot(e, r) / 0.8, -0.14, 0.14);
        }
        want.pitch *= w; want.lat *= w; want.fwd *= w;
      }
    }
    bal.pitch += clamp(want.pitch - bal.pitch, -3 * dt, 3 * dt);
    bal.lat += clamp(want.lat - bal.lat, -0.7 * dt, 0.7 * dt);
    bal.fwd += clamp(want.fwd - bal.fwd, -0.6 * dt, 0.6 * dt);
    if (Math.abs(bal.pitch) < 1e-5 && Math.abs(bal.lat) < 1e-6 && Math.abs(bal.fwd) < 1e-6) return s;
    if (s === s0) s = cloneState(s0);
    s.pelvisPitch += bal.pitch; s.pelvis = add(add(s.pelvis, scale(rightOf(s.yaw), bal.lat)), scale(fwdOf(s.yaw), bal.fwd));
    return s;
  }
  // the body as the state puts it (the legs on their feet, the arms hanging): for the centre of mass
  function quickPose(s) {
    const pose = restPose(rig);
    pose.root.pos = s.pelvis.slice();
    pose.root.rot = qnorm(qmul(yawQ(s.yaw + (s.pelvisYaw ?? 0)), qmul(qaxis([1, 0, 0], s.pelvisPitch), qaxis([0, 0, 1], s.pelvisRoll))));
    setChain(rig, pose, R.spine, { flex: s.spine.flex, twist: s.spine.twist, side: s.spine.side });
    let w = fk(rig, pose);
    for (const h of ['L', 'R']) if (s.feet[h]) { const ft = footTarget(s.feet[h], h, s); w = solveLimb(rig, pose, h, 'leg', { pos: ft.pos, rot: ft.rot, pole: fwdOf(s.yaw) }, w).world; }
    return w;
  }

  // ---------------------------------------------------------------------------------------------- idle life
  // the body's part of a fidget: a shift on the seat, the lean to the fire, the ankles crossed, weight onto one leg
  function idleState(s0, I, t) {
    const s = cloneState(s0), f = fwdOf(s.yaw), r = rightOf(s.yaw);
    const U = I.upper, Lg = I.legs, Wt = I.weight;
    if (U && s.kind === 'sit') {
      const w = U.w * U.amp, sg = U.side === 'L' ? -1 : 1;
      if (U.kind === 'shift') {
        // (up off the seat a little, over to one side and back, settling)
        const b = Math.sin(Math.PI * U.u);
        s.pelvis = add(s.pelvis, add([0, 0.016 * b * U.w, 0], add(scale(r, sg * 0.022 * b * U.w), scale(f, -0.015 * smooth(U.u) * U.w))));
        s.pelvisRoll += sg * 0.05 * b * U.w; s.spine.side -= sg * 0.04 * b * U.w;
      }
      // (leaning in with the elbows on the thighs: the chest comes down over them, not into them)
      if (U.kind === 'lean') { s.pelvisPitch += 0.5 * w; s.spine.flex += 0.26 * w; s.neckFlex -= 0.35 * w; s.pelvis = add(s.pelvis, scale(f, 0.06 * w)); }
      if (U.kind === 'warm') { s.pelvisPitch += 0.14 * w; s.spine.flex += 0.08 * w; s.pelvis = add(s.pelvis, scale(f, 0.025 * w)); }
      if (U.kind === 'rub' || U.kind === 'clasp') s.spine.flex += 0.05 * w;
    }
    if (Lg && Lg.kind === 'ankles' && s.kind === 'sit' && s.feet.L && s.feet.R) {
      // (the legs out, one ankle over the other: the top foot off the ground, resting on the other's ankle)
      const top = Lg.side, low = top === 'L' ? 'R' : 'L', w = Lg.w;
      const L0 = s.feet[low], T0 = s.feet[top], lift = (dims.ankleH * 0.9 + 0.065) * w;
      // (the legs out only as far as they reach from the hips on the seat, with a little to spare: slid on out of reach,
      // the solve brought the hips down through the seat to the feet, 22 cm on a shorter figure)
      const hipOf = h => add(add(s.pelvis, scale(r, (h === 'L' ? -1 : 1) * Math.abs(dims.hipOff[0]))), add([0, dims.hipOff[1], 0], scale(f, dims.hipOff[2])));
      const legMax = Math.sqrt(dims.thigh ** 2 + dims.shin ** 2 + 2 * dims.thigh * dims.shin * Math.cos(4.5 * D2R)) - ANKLES_SPARE;
      const lowAt = k => add(L0.pos, add(scale(f, 0.13 * k), scale(r, (low === 'L' ? 1 : -1) * 0.03 * k)));
      const overAt = k => add(lowAt(k), add(scale(f, 0.02), scale(r, (top === 'L' ? -1 : 1) * 0.015)));
      const fits = k => dist(hipOf(low), add(lowAt(k), [0, dims.ankleH, 0])) <= legMax && dist(hipOf(top), add(lerp(T0.pos, overAt(k), w), [0, dims.ankleH + lift, 0])) <= legMax;
      let k = w;
      if (!fits(k)) { let lo = 0, hi = k; for (let i = 0; i < 12; i++) { const m = (lo + hi) / 2; if (fits(m)) lo = m; else hi = m; } k = lo; }
      const lowPos = lowAt(k);
      s.feet[low] = { ...L0, pos: lowPos, yaw: L0.yaw + (low === 'L' ? -0.15 : 0.15) * w, heel: 0, toeUp: 0.22 * w, planted: true };
      const over = overAt(k);
      s.feet[top] = { ...T0, pos: lerp(T0.pos, over, w), yaw: T0.yaw + (top === 'L' ? -0.35 : 0.35) * w, heel: 0, lift, planted: w < 0.02 };
    }
    if (Wt && s.kind === 'stand' && s.feet.L && s.feet.R) {
      // weight onto one leg: the pelvis over that foot, the other hip dropped, its knee easing
      const on = Wt.side, F = s.feet[on], c = scale(add(s.feet.L.pos, s.feet.R.pos), 0.5), d = sub(F.pos, c);
      s.pelvis = add(s.pelvis, add(scale([d[0], 0, d[2]], 0.6 * Wt.w * Wt.amp), [0, -0.012 * Wt.w, 0]));
      s.pelvisRoll += (on === 'L' ? 1 : -1) * 0.055 * Wt.w * Wt.amp;
      s.spine.side += (on === 'L' ? -1 : 1) * 0.035 * Wt.w;
    }
    return s;
  }
  // the hands' part of a fidget (null: this hand is not in it)
  function idleHands(h, I, frame, t, extra) {
    const U = I.upper; if (!U) return null;
    const s = frame.state, f = fwdOf(s.yaw), r = rightOf(s.yaw), sg = h === 'L' ? -1 : 1, W = frame.world, S = R.sides;
    const relax = gripPose(rig, h, { kind: 'relaxed' }), open = gripPose(rig, h, { kind: 'open' });
    // (as a rest is: within a relaxed arm's reach of its shoulder, which a fidget does not lean the body to make up: hands
    // held out to the fire beyond it stayed 6 cm short of where they were meant to be for whole minutes)
    const inReach = p => { const d = sub(p, frame.shoulder[h]), L = length(d), far = dims.arm * REST_REACH; return L > far ? add(frame.shoulder[h], scale(d, far / L)) : p; };
    const out = (pos, rot, grip = relax, gw = 1) => ({ pos: inReach(pos), rot, w: U.w, grip, gripW: gw, noReach: true, idle: U.kind });
    // (a hand going up to the head goes out round the side on its way, the elbow leading, not straight up the front past
    // the face, the neck or the hair behind: the target swung out from the hand's own side so that, blended from the rest
    // by U.w as every fidget is, its path bows out IDLE_ROUND at the middle of the way)
    const round = p => { const ww = clamp(U.w, 0, 1); if (ww >= 1) return p; const o = normalize(add(scale(r, sg), scale(f, 0.25))); return add(p, scale(o, IDLE_ROUND * Math.sin(Math.PI * ww) / Math.max(ww, 0.15))); };
    // (seated, a hand going from where it rests (an armrest) to the knees or the lap goes up over the thigh on its way, as
    // `round` bows a hand round the side: blended straight from the rest, it brushed the thigh's side)
    const lifted = p => { const ww = clamp(U.w, 0, 1); if (ww >= 1 || s.kind !== 'sit') return p; return add(p, [0, Seat.OFF_LIFT * Math.sin(Math.PI * ww) / Math.max(ww, 0.15), 0]); };
    const fire = extra.fire ?? idle.fire ?? [0, 0.25, 0];
    switch (U.kind) {
      case 'lean': {
        // the elbows on the thighs, the forearms along them, the hands loose together just past the knees (the elbows
        // out over the thighs' outer sides, on them, not sunk into them: the hands LEAN_UP over the knees' middle)
        // (the hands 8 cm apart: at 6 the two came through each other between frames as they met; on their way from where
        // they rest, over the thighs: `lifted`)
        const k = scale(add(W.pos[S.L.shin], W.pos[S.R.shin]), 0.5), p = add(add(k, scale(f, 0.06)), add([0, LEAN_UP, 0], scale(r, sg * 0.04)));
        return { ...out(lifted(p), handRot(h, normalize(add(f, [0, -0.8, 0])), scale(r, -sg), frame)), pole: normalize(add(scale(r, sg), [0, -0.6, 0])) };
      }
      case 'clasp': {
        // hands loosely together in the lap: resting on the tops of the thighs half way along, palms toward each other
        // (between the two thighs' tops, as high as the higher of them: their middle fell in the gap between the thighs, and
        // the hands, kept out of them, rested 7 cm over it and 8 cm back from it, never where they were meant to be)
        const tL = overThigh('L', W, CLASP_AT, 0.045), tR = overThigh('R', W, CLASP_AT, 0.045), top = scale(add(tL, tR), 0.5);
        top[1] = Math.max(tL[1], tR[1]);
        // (side by side, the fingers forward and in, the little fingers' sides together: pointed at each other, the two
        // hands' knuckles crossed and pushed each other up off the lap)
        const p = add(top, scale(r, sg * 0.06));
        return out(lifted(p), handRot(h, normalize(add(scale(r, -sg * 0.45), add(f, [0, -0.35, 0]))), [0, -1, 0], frame));
      }
      case 'warm': {
        // toward the fire at the height of the lap, palms to it, fingers up and a little spread, turning now and then
        const toF = normalize([fire[0] - s.pelvis[0], 0, fire[2] - s.pelvis[2]]);
        const p = add(add(frame.chest, scale(toF, 0.42)), add([0, -0.3 + 0.02 * Math.sin(t * 0.9 + sg), 0], scale(r, sg * (0.13 + 0.02 * Math.sin(t * 0.7)))));
        const tw = 0.25 * Math.sin(t * 0.8 + (h === 'L' ? 0 : 2));
        // (the palms turned WARM_TURN of the way out to the sides: square to the fire, a forearm was asked for half a turn,
        // and as the hand turned now and then it rolled over and back)
        return out(p, handRot(h, normalize(add([0, 1, 0], scale(toF, 0.35 + 0.2 * tw))), normalize(add(scale(toF, -1), scale(r, sg * WARM_TURN))), frame), open, 0.8);
      }
      case 'rub': {
        // palms together in front of the chest, rubbed along the fingers three times a second
        const m = add(add(frame.chest, scale(f, 0.3)), [0, -0.2, 0]), osc = Math.sin(t * 2 * Math.PI * 3.1) * 0.022;
        const p = add(m, add(scale(r, sg * 0.034), scale(normalize(add(f, [0, 0.6, 0])), (h === 'L' ? 1 : -1) * osc)));
        return out(p, handRot(h, normalize(add(f, [0, 0.6, 0])), scale(r, -sg), frame), open, 0.9);
      }
      case 'hat': {
        if (h !== U.side) return null;
        // the brim (or the cap's bill) taken at its edge on the hand's side between the finger and thumb, lifted a touch and
        // set down again: the hand comes up beside the head and takes the edge from its side, the fingers in over the top of
        // it and the thumb under it, the wrist by the temple, the elbow out (taken from in front, the fingers pointing back at the
        // head, the hand and the wrist were before the eyes the while: under a cap's bill, right across them; from above,
        // they were before the eyes of a face turned up to the sky)
        // (the edge where the worn things' capsules have it, the head turned as it is; without them a hand's width in front
        // of the forehead and to its side. It was a point 10 cm over and in front of the head's bone along the world's up:
        // looking up at the sky, that put the hand at arm's length over the head, short of it for over a second)
        const hb = R.head, hq = qmul(W.rot[hb], qconj(rig.bones[hb].restRot)), hf = normalize(qrot(hq, [0, 0, 1])), hu = normalize(qrot(hq, [0, 1, 0]));
        const side = scale(normalize(cross(hf, hu)), sg), lift = Math.sin(Math.PI * smooth((U.u - 0.3) / 0.4)) * 0.015;
        const edge = brimEdge(W, hf, side, HAT_SIDE) ?? add(add(W.pos[hb], scale(hf, 0.16)), add(scale(hu, 0.07), scale(side, 0.07)));
        const rot = handRot(h, normalize(add(add(scale(side, -0.8), scale(hf, 0.3)), scale(hu, -0.45))), scale(hu, -1), frame);
        const pin = add(edge, scale(hu, lift));
        // (on its way from where it rests: up in front of the shoulder and out to its side, at the brim's height beside the
        // face, the palm turned to the head and turning down over the edge as the reach comes up, never across the front of the
        // face nor over the top of the head; then in to the edge from there without stopping, HAT_IN out that way, over
        // HAT_CLOSE as soon as the reach is up, the finger and thumb closing as they come onto it. Out to the side, up and
        // back, the hand rose over the head palm out, as a hand waves; held out beside the brim with the finger and thumb
        // shut, it hovered)
        // (the way's directions level, whatever the head's pitch as it begins: from a face turned up to the sky, out to its
        // side and forward went up over the head)
        const lf = normalize([hf[0], 0, hf[2]]), ls = normalize([side[0], 0, side[2]]);
        const ww = clamp(U.w, 0, 1), o = normalize(add(add(ls, scale(lf, HAT_FWD)), [0, -HAT_LOW, 0])), d_ = Math.max(0.5, (U.t1 ?? 1) - (U.t0 ?? 0));
        const uIn = (Math.min(0.7, d_ * 0.3) + HAT_WAIT) / d_, kIn = smooth((U.u - uIn) / (HAT_CLOSE / d_));
        const rise = handRot(h, normalize(add(scale(lf, 0.25), [0, 0.75, 0])), scale(ls, -1), frame), hand = qslerp(rise, rot, smooth((ww - 0.55) / 0.45));
        // (placed by where its pinch is, turned as it is: the wrist where the finger and thumb, beside the brim, have it; placed
        // as if already turned palm down over the edge, the hand turned up on the way stood a hand's length over the head)
        const stage = sub(add(pin, scale(o, HAT_IN * (1 - kIn))), qrot(hand, pinchAt[h]));
        const bow = ww >= 1 ? stage : add(stage, scale(normalize(add(ls, scale(lf, 0.4))), IDLE_ROUND * Math.sin(Math.PI * ww) / Math.max(ww, 0.15)));
        // (the fingers loosely curled on the way, as a hand rests, then into the pinch as they come onto the edge: open and
        // flat on the way up, the hand read as a wave)
        const kG = smooth((kIn - 0.45) / 0.55), pinch = gripPose(rig, h, { kind: 'pinch' }), fingers = new Map([...pinch].map(([i, q]) => [i, qslerp(relax.get(i) ?? q, q, kG)]));
        return { ...out(bow, hand, fingers, 0.8), pinch: kG, pole: normalize(add(add(side, scale(hu, -0.5)), scale(hf, -0.2))) };
      }
      case 'scratch': {
        if (h !== U.side) return null;
        // (with hair hanging down the back (a ponytail), not the nape but the side of the head: the arm going round behind
        // the head to the nape passed through the hair and the neck)
        const v = U.variant === 0 && hairBehind ? 1 : U.variant, osc = Math.sin(t * 2 * Math.PI * 4.5) * 0.007;
        let p, rot;
        // (at the back of the neck or the side of the head the elbow goes up and out, as an arm does to get there: from
        // the arms' usual down-and-out the forearm would cross the chest)
        let pole = null;
        // (the target is the wrist: the fingers reach the nape or the temple from a hand's length off it)
        if (v === 0) { const nape = add(W.pos[R.head], add(scale(f, -0.08), [0, -0.02, 0])); p = add(nape, add(scale(r, sg * 0.1), [0, 0.04 + osc, 0])); rot = handRot(h, normalize(add(scale(r, -sg), [0, 0.3, 0])), scale(f, 1), frame); pole = normalize(add(scale(r, sg), [0, 0.8, 0])); }
        else if (v === 1) { p = add(add(W.pos[R.head], scale(f, 0.04)), add(scale(r, sg * 0.14), [0, -0.09 + osc, 0])); rot = handRot(h, normalize(add(scale(r, -sg * 0.3), [0, 1, 0])), scale(r, -sg), frame); pole = normalize(add(scale(r, sg), [0, -0.3, 0])); }
        // (seated, the knee: the wrist SCRATCH_KNEE over the knee joint; at 7.5 cm the hand came down into the thigh)
        else if (s.kind === 'sit') { p = add(W.pos[S[h].shin], [osc, SCRATCH_KNEE, 0]); rot = handRot(h, normalize(add(f, [0, -0.5, 0])), [0, -1, 0], frame); }
        // (standing: the outside of the thigh on the hand's own side, a little below the hip)
        else { p = add(overThigh(h, W, 0.3, 0.03, scale(r, sg)), [0, osc, 0]); rot = handRot(h, normalize(add(scale(r, -sg), [0, -0.6, 0])), f, frame); }
        return { ...out(v === 0 || v === 1 ? round(p) : p, rot, gripPose(rig, h, { kind: 'power', radius: 0.03 + 0.012 * Math.sin(t * 2 * Math.PI * 4.5) }), 0.7), pole };
      }
      case 'hips': {
        // hands on the hips: the heel of the hand on the crest, fingers forward and down, the elbows out
        const p = add(add(W.pos[S[h].thigh], [0, 0.11, 0]), add(scale(r, sg * 0.075), scale(f, -0.01)));
        return out(p, handRot(h, normalize(add(f, [0, -0.6, 0])), scale(r, -sg), frame));
      }
      default: return null;
    }
  }

  // ---------------------------------------------------------------------------------------------- the gaze
  // eyes and head chasing what is looked at: the eyes by a fast step (a saccade, about 60 ms), the head by a critically
  // damped spring whose time grows with how far it has to turn; both kept between frames (run() goes in order)
  // (both move by angle about the eyes, the way round the front of the body, and by distance: moved as points, a look that
  // swapped from behind to in front went straight through the body and under the head, the head bowing to the feet half
  // way)
  const gaze = { eye: null, head: null, hv: [0, 0, 0], w: 1, t: -Infinity };
  // (a point's bearing about the body's facing (0 ahead, + to its left), its elevation, and its distance's log, from the eyes)
  const gazeAngles = (p, from, yaw) => { const d = sub(p, from), L = Math.max(GAZE_NEAR, length(d)); return [angDiff(Math.atan2(d[0], d[2]), yaw), Math.asin(clamp(d[1] / L, -1, 1)), Math.log(L)]; };
  const gazePoint = (a, from, yaw) => { const y = yaw + a[0], c = Math.cos(a[1]), L = Math.exp(a[2]); return add(from, scale([Math.sin(y) * c, Math.sin(a[1]), Math.cos(y) * c], L)); };
  function gazeStep(look, w, t, dt, world, yaw = 0) {
    const eyeMid = world.pos[R.head];
    if (!gaze.head || t - gaze.t > 0.5) { gaze.eye = look.slice(); gaze.head = look.slice(); gaze.hv = [0, 0, 0]; gaze.pv = [0, 0, 0]; gaze.w = w; }
    else {
      const to = gazeAngles(look, eyeMid, yaw), e0 = gazeAngles(gaze.eye, eyeMid, yaw), h0 = gazeAngles(gaze.head, eyeMid, yaw);
      // (by angle while both are off the vertical; looking steeply up or down, where a bearing means little and flips, as a
      // point: no way round the body comes into it there)
      const steep = Math.min(Math.cos(to[1]), Math.cos(h0[1]), Math.cos(e0[1])) < GAZE_STEEP;
      const ke = 1 - Math.exp(-dt / 0.03);
      gaze.eye = steep ? lerp(gaze.eye, look, ke) : gazePoint(e0.map((v, i) => v + (to[i] - v) * ke), eyeMid, yaw);
      // (the turn still to go, as an angle from the eyes: a bigger turn is slower)
      const a = Math.acos(clamp(dot(normalize(sub(gaze.head, eyeMid)), normalize(sub(look, eyeMid))), -1, 1));
      const T = 0.16 + 0.22 * Math.min(1, a / 1.5), om = 1 / T;
      // (critically damped: x'' = om^2 (target - x) - 2 om x', in bearing, elevation and distance, or on the point)
      if (steep) {
        gaze.hv = [0, 0, 0];
        const acc = sub(scale(sub(look, gaze.head), om * om), scale(gaze.pv ?? [0, 0, 0], 2 * om));
        gaze.pv = add(gaze.pv ?? [0, 0, 0], scale(acc, dt)); gaze.head = add(gaze.head, scale(gaze.pv, dt));
      } else {
        gaze.pv = [0, 0, 0];
        const h1 = h0.map((x, i) => { const acc = om * om * (to[i] - x) - 2 * om * gaze.hv[i]; gaze.hv[i] += acc * dt; return x + gaze.hv[i] * dt; });
        gaze.head = gazePoint(h1, eyeMid, yaw);
      }
      gaze.w += (w - gaze.w) * (1 - Math.exp(-dt / 0.3));
    }
    gaze.t = t;
    return { eye: gaze.eye, head: gaze.head, w: gaze.w };
  }

  // ---------------------------------------------------------------------------------------------- solving a frame
  let prevSpineAdj = [0, 0, 0, 0, 0, 0];
  // (the last frame's world as it was finished: where the face was)
  let lastFinal = null;
  const splayNow = { L: 0, R: 0 };
  const paceTrack = { early: { L: null, R: null }, late: { L: null, R: null } };
  const handNow = { L: null, R: null };
  function solveFrame(t, seg, extra = {}) {
    const idleNow = seg.idle ? idleAt(seg.idle, t) : null;
    const s0 = balanced(idleNow ? idleState(seg.at(t), idleNow, t) : seg.at(t), seg, t, 1 / (extra.fps ?? 30));
    // (a lean asked for from outside: back from a fire's heat, say)
    const s1 = extra.trunk ? { ...s0, pelvisPitch: s0.pelvisPitch + (extra.trunk.pitch ?? 0), spine: { ...s0.spine, flex: s0.spine.flex + (extra.trunk.flex ?? 0) } } : s0;
    // (seated, someone passing in front: the feet drawn back toward the chair, by MAKE_WAY at most, the knees coming up)
    const mw = s1.kind === 'sit' && !s1.postureBlend ? smooth(clamp(extra.makeWay ?? 0, 0, 1)) : 0;
    const s = mw > 0 ? { ...s1, feet: Object.fromEntries(Object.entries(s1.feet).map(([h, F]) => [h, F ? { ...F, pos: sub(F.pos, scale(fwdOf(s1.yaw), MAKE_WAY * mw)) } : F])) } : s1;
    const pose = restPose(rig);
    // pelvis: its anchor, turned to face the state's yaw, pitched and rolled
    const yawq = yawQ(s.yaw + (s.pelvisYaw ?? 0));
    pose.root.pos = s.pelvis.slice();
    pose.root.rot = qnorm(qmul(yawq, qmul(qaxis([1, 0, 0], s.pelvisPitch), qaxis([0, 0, 1], s.pelvisRoll))));
    // breathing and small shifts of weight (on the spine and the pelvis)
    // (breathing: about 12-16 a minute at rest, quicker after effort, slower and deeper blowing on the fire; the chest
    // lifts and the shoulders rise on the in-breath)
    const effort = seg.plan ? 0.35 : seg.a.kind === 'pick' || seg.a.kind === 'place' ? 0.25 : 0;
    const breath = breathAt(t, seed, { rate: extra.breathPeriod ? 60 / extra.breathPeriod : null, effort });
    const br = breath.v;
    // (a body holding still is never quite still: a slow aperiodic sway, larger standing than seated)
    const sw = seg.plan ? null : swayAt(t, seed, s.kind === 'kneel' ? 'crouch' : s.kind);
    const sway = sw ? sw.side : 0;
    if (sw) pose.root.pos = add(add(pose.root.pos, scale(rightOf(s.yaw), sw.dx)), scale(fwdOf(s.yaw), sw.dz));
    // the spine and the pelvis: the state's bend, the reach's adjustment (from the last frame: spine flex, twist, side
    // bend; the pelvis pitched forward, shifted forward, lowered), breathing
    const spineIdx = R.spine, pelvis0 = pose.root.pos.slice(), rot0 = pose.root.rot.slice(), fwd0 = fwdOf(s.yaw), right0 = rightOf(s.yaw);
    const applySpine = adj => {
      setChain(rig, pose, spineIdx, { flex: s.spine.flex + adj[0] - br * 0.022 + (sw?.flex ?? 0), twist: s.spine.twist + adj[1] + (sw?.twist ?? 0), side: s.spine.side + adj[2] + sway });
      pose.root.rot = qnorm(qmul(qaxis(right0, -adj[3]), rot0));
      pose.root.pos = add(add(pelvis0, scale(fwd0, adj[4])), [0, -adj[5], 0]);
    };
    applySpine(prevSpineAdj);
    setChain(rig, pose, R.neck.filter(i => i >= 0), { flex: s.neckFlex + br * 0.012 });
    for (const h of ['L', 'R']) { const c = R.sides[h].clavicle; if (c >= 0) pose.d[c] = fromAngles(rig, c, { abd: br * 0.045 }); }
    let world = fk(rig, pose);
    const S = R.sides;
    // (the legs set on their feet first, so what the hands do from the knees and thighs (resting on them, holding a bundle
    // in front of them) sees them where they are; they are solved again once the trunk has bent to reach)
    for (const h of ['L', 'R']) if (s.feet[h]) { const ft = footTarget(s.feet[h], h, s); world = solveLimb(rig, pose, h, 'leg', { pos: ft.pos, rot: ft.rot, pole: normalize(add(fwdOf(s.feet[h].yaw ?? s.yaw), [0, s.kneeDown?.side === h ? -1.4 : 0, 0])) }, world).world; }
    // (the face as the head was at the end of the last frame: the head turns after the arms are solved, so a hand brought
    // to the mouth goes where the mouth is, not where it was before the head's turn; the first frame, as it is now)
    const faceWorld = lastFinal && t - lastFinal.t > 1e-6 && t - lastFinal.t < 0.1 ? lastFinal.world : world, face_ = faceOf(faceWorld);
    const frame = {
      state: s, world, roles: R, t, chest: scale(add(world.pos[S.L.upperarm], world.pos[S.R.upperarm]), 0.5),
      shoulder: { L: world.pos[S.L.upperarm], R: world.pos[S.R.upperarm] }, restHand: {}, handNow, pose, forkPose: null, foodPose: null, mouth: extra.mouthAt?.(faceWorld, rig) ?? face_?.mouth ?? null, face: face_, faceWorld, meet: extra.meet,
      // (where along a held thing (its local Y from its middle) the hand holds it now)
      gripAlong: id => { const hd = holds.get(id); return hd ? alongOf(hd.offset, hd.hand) : null; },
    };
    // (squatting, the forearms over the knees with the elbows out beside them: a resting arm's pole)
    const restPole = { L: null, R: null };
    const restOf = (h, s) => {
      const sgn = h === 'L' ? -1 : 1, right = rightOf(s.yaw), fwd = fwdOf(s.yaw);
      // a relaxed hand hangs a little forward of the thigh, palm in; walking swings it with the other leg (the gait's
      // shoulder and elbow angles, in the thorax's frame)
      const swing = 0;
      let p = add(add(frame.shoulder[h], [0, -dims.arm * 0.93, 0]), add(scale(fwd, 0.045 + swing), scale(right, sgn * 0.05)));
      if (s.arms) { const A = armFK(frame.shoulder[h], s.arms[h], s.yaw + (s.pelvisYaw ?? 0) + (s.spine.twist ?? 0), h); return { pos: A.wrist, rot: handRot(h, A.along, A.palm, frame) }; }
      if (s.kind === 'sit' && s.chair?.grips) {
        // (in a chair with arms, the forearms lie along them, the hands over their front ends)
        p = add(add(s.chair.grips[h], scale(s.chair.fwd, 0.05)), [0, 0.03, 0]);
        return { pos: p, rot: handRot(h, normalize(add(s.chair.fwd, [0, -0.35, 0])), [0, -1, 0], frame) };
      }
      // (sitting, the hand lies on top of the thigh: the wrist a thigh's half-thickness and a palm above the hip's line)
      if (s.kind === 'sit') {
        // (on top of the thigh, two thirds of the way to the knee, the palm on the cloth)
        // (the wrist a little over the thigh's own surface there, by its section: its front lies well out from the bone)
        p = overThigh(h, world, 0.68, SEAT_WRIST);
      }
      // (squatting, the forearms on the knees, the hands just past them; kneeling, both on the raised knee)
      // (kneeling, the hand on the raised knee's side rests on it, the other hangs beside the thigh that is down)
      if (s.kind === 'crouch' || (s.kind === 'kneel' && s.kneeDown?.side !== h)) {
        const kn = world.pos[S[h].shin];
        p = add(overThigh(h, world, 1, 0.045, [0, 1, 0]), scale(fwd, 0.06));
        restPole[h] = normalize(add(scale(right, sgn), [0, -0.4, 0]));
        // (by a burning fire, back from the heat: on the thigh nearer the hip)
        if (hazard?.at && hazard.at(p, t) > (hazard.rest ?? 3)) p = add(overThigh(h, world, 0.45, 0.03), scale(right, sgn * 0.02));
      } else if (s.kind === 'kneel') {
        // (beside the thigh that is down, off its own outer surface)
        p = add(overThigh(h, world, 0.45, 0.04, scale(right, sgn)), scale(fwd, 0.04));
      }
      const pole = restPole[h]; restPole[h] = null;
      // (no further from the shoulder than a relaxed arm reaches, its elbow a little bent: a rest out of reach (beside the
      // thigh that is down, kneeling) held the hand stretched 15 cm short of it, the arm straight)
      { const d = sub(p, frame.shoulder[h]), L = length(d), far = dims.arm * REST_REACH; if (L > far) p = add(frame.shoulder[h], scale(d, far / L)); }
      const rot = s.kind === 'sit' ? handRot(h, normalize(add(normalize(sub(world.pos[S[h].shin], world.pos[S[h].thigh])), [0, -0.12, 0])), [0, -1, 0], frame) : s.kind === 'kneel' && s.kneeDown?.side === h ? handRot(h, normalize(add([0, -1, 0], scale(fwd, 0.15))), scale(right, -sgn), frame) : s.kind === 'kneel' || s.kind === 'crouch' ? handRot(h, normalize(add(fwd, [0, -0.6, 0])), [0, -1, 0], frame) : handRot(h, normalize(add([0, -1, 0], scale(fwd, 0.15 + swing))), scale(right, -sgn), frame);
      return { pos: p, rot, pole };
    };
    // (changing posture (squatting, kneeling, standing), the hands' rest goes from the one posture's to the other's with
    // the body, not in a jump half way)
    const pb = s.postureBlend;
    for (const h of ['L', 'R']) frame.restHand[h] = pb ? lerpPose(restOf(h, { ...s, kind: pb.from }), restOf(h, { ...s, kind: pb.to }), pb.w) : restOf(h, s);
    // (a fork's or a hot dog's pose may depend on the body: given as functions of the frame)
    frame.forkPose = typeof extra.forkPose === 'function' ? extra.forkPose(frame) : extra.forkPose ?? null;
    frame.foodPose = typeof extra.foodPose === 'function' ? extra.foodPose(frame) : extra.foodPose ?? null;
    // (a hand's target held to a person's pace from frame to frame: see below; `stage`, which of the two places it is held:
    // before the reach, and again once the target has been moved out of the body and off the legs, which may jump it to
    // the other side of a thigh as its way crosses it)
    const paced = (h, T, isWork, stage) => {
      const dt = 1 / (extra.fps ?? 30), yawQq = yawQ(s.yaw), inv = qconj(yawQq), track = paceTrack[stage];
      // (and a hand an action moves goes no faster than WORK_SPEED and WORK_TURN: an action's own way there is slower, so
      // this only takes the jumps out of it (a phase's target starting somewhere new), but for a toss's swing and
      // follow-through, which pass the point of release at the piece's own speed, a hand setting a piece down (its `settle`: it
      // goes exactly where the piece is to lie), and a hand braced on something (an armrest, the ground), which stays where it
      // is as the body moves. Measured about the posture's own pelvis, which the trunk's
      // reach does not move: about the chest, a hand setting a stick down lagged its place while the trunk leaned in)
      const which = isWork ? 'pelvis' : 'chest', P0 = which === 'chest' ? frame.chest : frame.state.pelvis;
      const loc = P => ({ pos: qrot(inv, sub(T.pos, P)), rot: qmul(inv, T.rot) });
      const local = loc(P0), last = track[h]?.[which];
      // (a split or a log held in both hands moves at a heavier pace: whipped at a light thing's, the upper arms swept in
      // past the waist between frames)
      const heavy = seg.a.target?.hand === 'both' && [...holds.values()].some(v => v.kind === 'two-hands' || v.kind === 'armful');
      const capped = !isWork ? [1.5, 6] : !(T.swing || T.settle || T.noReach || T.braced || T.prep) ? [heavy ? WORK_SPEED_HEAVY : WORK_SPEED, WORK_TURN] : null;
      if (capped && last && t - track[h].t > 0 && t - track[h].t < 0.1) {
        const d = dist(local.pos, last.pos), a = qangle(local.rot, last.rot), fp = Math.min(1, (capped[0] * dt) / Math.max(d, 1e-9)), fr = Math.min(1, (capped[1] * dt) / Math.max(a, 1e-9));
        // (an action's hand: the place and the turn each held to their own pace (one cap for both held a quick reach back while
        // the hand turned); a hand at rest or carrying, both together, as it always was)
        const jp = isWork ? fp : Math.min(fp, fr), jr = isWork ? fr : Math.min(fp, fr);
        if (jp < 1 || jr < 1) {
          local.pos = lerp(last.pos, local.pos, jp); local.rot = qslerp(last.rot, local.rot, jr);
          T = { ...T, pos: add(P0, qrot(yawQq, local.pos)), rot: qmul(yawQq, local.rot) };
        }
      }
      track[h] = { chest: loc(frame.chest), pelvis: loc(frame.state.pelvis), t };
      return T;
    };
    // the hands' targets: the action's work, else carrying what they hold, else relaxed
    // (a carry held to one side, walking past someone)
    { const A_ = seg.a, k = A_.kind === 'walk' && A_.target?.carryAside ? smooth(Math.min(t - A_.t0, A_.t1 - t) / CARRY_ASIDE_EASE) : 0; frame.carryAside = k ? A_.target.carryAside * k : 0; }
    const work = handWork(seg, t, frame);
    const targets = {};
    for (const h of ['L', 'R']) {
      const heldHere = [...holds.entries()].filter(([, v]) => v.hand === h);
      const second = [...twoHands.entries()].find(([id_, v_]) => v_.hand === h && holds.has(id_));
      const idleHand = !work[h] && !heldHere.length && !second && idleNow ? idleHands(h, idleNow, frame, t, extra) : null;
      if (work[h]) targets[h] = work[h];
      else if (idleHand) targets[h] = idleHand;
      // (a piece held in both hands is carried in both, laid across in front (twoHandCarry): the hand that does not hold it
      // as the scene has it keeps its own grip on its other end; let go of, it hung from one hand at the side)
      else if (!heldHere.length && second) {
        const [id, v] = second, hd = holds.get(id), pbc = s.postureBlend ?? s.carryBlend;
        // (the piece where the holding hand carries it, changing posture too)
        const at = kind => pmul(twoHandCarry(frame, hd.hand, hd.offset, kind, v.offset, id), pinv(hd.offset));
        const P = pmul(pbc ? lerpPose(at(pbc.from), at(pbc.to), pbc.w) : at(frame.state.kind), hd.offset);
        targets[h] = { ...pmul(P, pinv(v.offset)), w: 1, grip: v.grip, gripW: 1, carried: true };
      }
      else if (heldHere.length) {
        const hold = heldHere[0][1];
        // (changing posture, or into or out of a chair (`carryBlend`), from the one posture's carry to the other's with the body)
        const o = objects[heldHere[0][0]] ?? {}, pbc = s.postureBlend ?? s.carryBlend;
        const id2 = heldHere[0][0], two = hold.kind === 'two-hands' && twoHands.has(id2) ? pmul(handNow[h] ?? frame.restHand[h], hold.offset) : null;
        const carryOf = kind => two ? pmul(twoHandCarry(frame, h, hold.offset, kind, twoHands.get(id2).offset, id2), pinv(hold.offset)) : carryPose(h, hold.kind, { ...frame, state: { ...frame.state, kind } }, o);
        const carry = pbc ? lerpPose(carryOf(pbc.from), carryOf(pbc.to), pbc.w) : carryOf(frame.state.kind);
        // (where a carried thing is held is the body's own (in front of its chest, at its knee): the body does not bend
        // to reach for it, which would carry the place along and keep the bend for ever)
        targets[h] = { ...carry, w: 1, grip: hold.grip, gripW: 1, carried: true };
      } else targets[h] = { ...frame.restHand[h], w: 1, grip: gripPose(rig, h, { kind: 'relaxed' }), gripW: 1, relaxed: true };
      // blend toward relaxed by w
      if (targets[h].w < 1) { const rh = frame.restHand[h]; targets[h] = { ...targets[h], pos: lerp(rh.pos, targets[h].pos, targets[h].w), rot: qslerp(rh.rot, targets[h].rot, targets[h].w) }; }
      // (a thing being put away: the hand to the pocket and back, over whatever it is doing)
      const kS = stowWeight(h, t);
      // (bowed out over the pocket's front and up on its way, coming down onto it from in front rather than through the thigh)
      if (kS > 0) { const pk = pocketPose(h, frame, stowIn(h, t)), bow = scale(normalize(add(pk.facing, [0, 0.3, 0])), STOW_ROUND); targets[h] = { ...targets[h], pos: add(lerp(targets[h].pos, pk.pos, kS), scale(bow, Math.sin(Math.PI * kS))), rot: qslerp(targets[h].rot, pk.rot, kS), w: 1, stowing: true }; }
      // (a hand that a new action would start somewhere other than where it is goes there over a third of a second,
      // never in a jump)
      const hs = seg.handStart?.[h];
      if (hs && seg.startedAt != null) {
        seg.jump = seg.jump ?? {};
        if (seg.jump[h] == null) seg.jump[h] = t - seg.startedAt < 1e-6 && dist(hs.pos, targets[h].pos) > 0.06;
        const k = seg.jump[h] ? smooth(clamp((t - seg.startedAt) / 0.33, 0, 1)) : 1;
        if (k < 1) targets[h] = { ...targets[h], pos: lerp(hs.pos, targets[h].pos, k), rot: qslerp(hs.rot, targets[h].rot, k) };
      }
      // (a hand at rest, carrying or fidgeting whose place jumps (the arms' swing taking over as a walk sets off, a bundle's
      // place as the body rises) follows it no faster than a hand moves, 1.5 m/s and 6 rad/s, in the body's own frame;
      // what an action does with a hand is its own)
      targets[h] = paced(h, targets[h], !!work[h], 'early');
    }
    // the reach: bend and turn the spine so each target is within the arm's reach (damped least squares, warm-started
    // from the last frame, pulled back toward the state's own bend)
    // (the pelvis may tip and shift forward and drop only when crouching or kneeling; standing, the spine bends)
    // (by posture: kneeling the hips hinge far forward over the knee; squatting they are already folded, so the back
    // bends; standing, a hinge at the hips)
    // (the hands reaching low from a squat: the lowest one's height over the ground sets the trunk's limit)
    let squatCap = null;
    // (setting a thing down low, under SQUAT_LOW over the ground; picking up, the reach is left as it was: held upright,
    // the arms gathering sticks from the ground came in against the trunk)
    if (s.kind === 'crouch' && SQUAT_KINDS.has(seg.a.kind) && !(seg.a.kind === 'pick' && seg.a.target?.prop)) for (const h of ['L', 'R']) { const T = targets[h]; if (T.relaxed || T.noReach || T.carried || (T.w ?? 1) < 1) continue; const hh = T.pos[1] - ground(T.pos[0], T.pos[2]); if (hh > SQUAT_LOW) continue; const c = squatTrunk(hh); squatCap = squatCap == null ? c : Math.max(squatCap, c); }
    // (squatting to set a thing down low, the knees bend further and the hips go down over the heels rather than the back
    // folding: up to SQUAT_DROP lower, against 6 cm otherwise)
    const B_ = { kneel: [0.6, 0.28, 0.15], crouch: [0.25, 0.08, squatCap != null ? SQUAT_DROP : 0.06], stand: [0.4, 0.06, 0.0], sit: [0.55, 0.16, 0.0] }[s.kind] ?? [0.3, 0.05, 0];
    const hiB = [1.1, 0.7, 0.35, ...B_], loB = [-0.35, -0.7, -0.35, -0.1, -0.05, 0];
    // (the feet stay where they stand: a pelvis that would take a hip out of its foot's reach, or crush its knee past
    // its bend, is penalised)
    const ankles = {}; for (const h of ['L', 'R']) if (s.feet[h]) ankles[h] = footTarget(s.feet[h], h, s).pos;
    const maxLeg = Math.sqrt(dims.thigh ** 2 + dims.shin ** 2 + 2 * dims.thigh * dims.shin * Math.cos(4.5 * D2R)), minLeg = Math.sqrt(dims.thigh ** 2 + dims.shin ** 2 - 2 * dims.thigh * dims.shin * Math.cos(32 * D2R)) + 0.02;
    const low = s.kind === 'kneel' || s.kind === 'crouch';
    // (blowing at the base of the fire, or shielding a match at the tinder, the face goes low; otherwise no lower than
    // half a metre)
    const headFloor = seg.a.kind === 'blow' ? 0.22 : seg.a.kind === 'shield' ? 0.3 : (extra.headFloor ?? 0.5);
    // (each try solves the limbs too: a hand that cannot reach, or a foot that would have to leave its place, counts
    // against it; legs heavily, they must not slide)
    // (squatting to reach down in front, below the knees, the knees open outward: the chest goes down between the thighs)
    const kneeY = Math.max(world.pos[S.L.shin][1], world.pos[S.R.shin][1]);
    // (opening and closing at a body's pace, never in a jump: kept from frame to frame)
    // (and the knee on the side of a hand reaching down in front of its own foot opens further: the arm goes down inside it,
    // not along the top of the thigh)
    const low_ = h => !targets[h].relaxed && !targets[h].carried && !targets[h].noReach && (targets[h].w ?? 1) >= 1 && targets[h].pos[1] < kneeY;
    // (in front of its own foot: further to its own side than the knees' middle by OWN_SIDE; between the knees, both open
    // alike, or the trunk would drop to that side onto the other arm)
    // (and still inside that knee: a hand reaching down outside it would only have the thigh opened into its way)
    const latOf = p => dot(sub(p, s.pelvis), rightOf(s.yaw));
    const ownSide = h => { const sg = h === 'L' ? -1 : 1, lat = latOf(targets[h].pos) * sg; return lat > OWN_SIDE && lat < latOf(world.pos[S[h].shin]) * sg - 0.02; };
    const dtS = 1 / (extra.fps ?? 30);
    for (const h of ['L', 'R']) {
      const want = s.kind !== 'crouch' ? 0 : low_(h) ? CROUCH_SPLAY + (ownSide(h) ? CROUCH_SPLAY_OWN : 0) : low_(h === 'L' ? 'R' : 'L') ? CROUCH_SPLAY : 0;
      splayNow[h] += clamp(want - splayNow[h], -0.3 * dtS, 0.3 * dtS);
    }
    const splayOf = h => (s.kind === 'crouch' ? splayNow[h] : 0);
    const legTargets = {}; for (const h of ['L', 'R']) if (s.feet[h]) { const ft = footTarget(s.feet[h], h, s); legTargets[h] = { pos: ft.pos, rot: ft.rot, pole: normalize(add(add(fwdOf(s.yaw), scale(rightOf(s.yaw), (h === 'L' ? -1 : 1) * splayOf(h))), [0, s.kneeDown?.side === h ? -1.4 : 0, 0])) }; }
    const excess = adj => {
      applySpine(adj); let w = fk(rig, pose); const res = [];
      for (const h of ['L', 'R']) {
        const d = dist(w.pos[S[h].upperarm], targets[h].pos) - dims.arm * 0.93;
        if (d > -0.08 && (targets[h].w ?? 1) >= 1 && !targets[h].relaxed && !targets[h].noReach && !targets[h].carried) { const r = solveLimb(rig, pose, h, 'arm', { pos: targets[h].pos }, w); w = r.world; res.push(r.error * 5); }
        else res.push(0);
      }
      // (never down into the fire: kneeling or squatting, the head stays at least 0.5 m over the ground under it)
      if (low) { const hp = w.pos[R.head]; res.push(Math.max(0, headFloor - (hp[1] - ground(hp[0], hp[2]))) * 10); }
      // (blowing on a fire, the head (and its hat) kept BLOW_DIST back from the point it blows at, out of the flames' column
      // and their heat, and low, BLOW_HIGH at most over it: beside the fire rather than over it, the trunk bent and turned)
      if (seg.a.kind === 'blow' && seg.a.target?.point) {
        const hp = w.pos[R.head], q = seg.a.target.point, sideOf = s.kneeDown?.side === 'L' ? -1 : 1;
        const toMe = normalize([s.pelvis[0] - q[0], 0, s.pelvis[2] - q[2]]), Hs = add(add(add(q, scale(toMe, BLOW_DIST)), scale(rightOf(s.yaw), BLOW_SIDE * sideOf)), [0, BLOW_UP, 0]);
        res.push(...sub(hp, Hs).map(v => v * 16), Math.max(0, BLOW_DIST - Math.hypot(hp[0] - q[0], hp[2] - q[2])) * 60);
      }
      for (const h of ['L', 'R']) {
        if (!legTargets[h]) { res.push(0); continue; }
        const d = dist(w.pos[S[h].thigh], ankles[h]);
        const r = solveLimb(rig, pose, h, 'leg', legTargets[h], w); w = r.world;
        res.push(r.error * 12 + (Math.max(0, d - maxLeg) + Math.max(0, minLeg - d)) * 6);
      }
      // (bending over, the trunk never into the thighs past the soft fold of the belly onto them (2.5 cm): it leans between
      // them or stays up; kneeling to reach into a fire ring, it folds onto the raised thigh as far as that)
      if (CAPS) res.push(Math.max(0, trunkOnThighs(posed(CAPS, w)) - 0.025) * FOLD_W);
      // (nor its head, its hat's brim or its hair into a hand where the hand's target holds it)
      if (CAPS && headIds.length) res.push(Math.max(0, headOnHands(w, targets)) * 8);
      // (squatting to reach low, the trunk no further from upright than people hold it in a squat lift: 42 degrees for the
      // hands at 29 cm over the ground, 61 at 5 cm (squatTrunk); past it, the hips drop instead)
      res.push(squatCap != null ? Math.max(0, trunkIncline(w) - squatCap) * SQUAT_TRUNK_W : 0);
      res.push(adj[0] * 0.22, adj[1] * 0.35, adj[2] * 0.5, adj[3] * 0.2, adj[4] * 0.6, adj[5] * 0.6);
      return res;
    };
    // (nothing to reach for: the adjustment eases back to the posture's own, at the body's pace, without a solve)
    // (walking, the legs' own gait sets the pelvis: no bending to reach, a carried load is held where the arms have it)
    const reaching = !s.gait && ['L', 'R'].some(h => !targets[h].relaxed && !targets[h].noReach && !targets[h].carried && (targets[h].w ?? 1) >= 1 && dist(world.pos[S[h].upperarm], targets[h].pos) > dims.arm * 0.8);
    if (!reaching) {
      // (at the body's pace, or slower where the action asks: `extra.easeBack`, rad/s)
      const dt = 1 / (extra.fps ?? 30), e = extra.easeBack ?? 1, lim = [e, e, e, e, 0.3 * e, 0.3 * e].map(v => v * dt);
      prevSpineAdj = prevSpineAdj.map((v, i) => v - clamp(v, -lim[i], lim[i]));
    }
    // (and whenever the head, bowed, is on a hand or a working arm's way: the trunk straightens or turns off it)
    const headHit = CAPS && headIds.length ? headOnHands(world, targets) : 0;
    const need = reaching ? excess(prevSpineAdj) : [0, 0];
    if ((reaching && (need[0] > 0 || need[1] > 0 || prevSpineAdj.some(v => Math.abs(v) > 1e-4))) || headHit > 0.002) {
      const adj = solveDLS(prevSpineAdj, excess, { iters: 4, lo: loB, hi: hiB });
      // (no faster than a body bends: about 2 rad/s, 0.6 m/s)
      const dt = 1 / (extra.fps ?? 30), lim = [2, 2, 2, 2, 0.6, 0.6].map(v => v * dt);
      prevSpineAdj = adj.map((v, i) => prevSpineAdj[i] + clamp(v - prevSpineAdj[i], -lim[i], lim[i]));
    }
    applySpine(prevSpineAdj);
    world = fk(rig, pose);
    // a pelvis too high for a planted foot comes down (the knees bend) until the foot is within reach
    {
      let drop = 0;
      for (const h of ['L', 'R']) {
        if (!ankles[h]) continue;
        const hp = world.pos[S[h].thigh], a = ankles[h], hz = Math.hypot(hp[0] - a[0], hp[2] - a[2]);
        if (dist(hp, a) > maxLeg && hz < maxLeg) drop = Math.max(drop, (hp[1] - a[1]) - Math.sqrt(maxLeg * maxLeg - hz * hz));
      }
      if (drop > 0) { pose.root.pos = add(pose.root.pos, [0, -drop, 0]); world = fk(rig, pose); }
    }
    // legs: the feet where the state puts them (ankle targets from the planted ball and the heel's lift)
    const feetInfo = {};
    for (const h of ['L', 'R']) {
      const F = s.feet[h]; if (!F) continue;
      const { pos: ankle, rot } = footTarget(F, h, s);
      // (a swinging foot turning with a turn: its knee points half way between the foot and the hips, so it does not
      // swing in across the standing leg)
      const kf = F.planted === false && F.yaw != null ? normalize(add(fwdOf(F.yaw), fwdOf(s.yaw))) : fwdOf(F.yaw ?? s.yaw);
      const kneeDir = s.kneeDown?.side === h ? normalize(add(fwdOf(s.yaw), [0, -1.4, 0])) : normalize(add(kf, scale(rightOf(s.yaw), (h === 'L' ? -1 : 1) * (0.15 + splayOf(h)))));
      const r = solveLimb(rig, pose, h, 'leg', { pos: ankle, rot, pole: kneeDir }, world);
      world = r.world;
      feetInfo[h] = { planted: !!F.planted, ankle, error: r.error, contact: F.contact ?? null };
      // toes: bent up when the heel lifts on a planted ball
      if (F.heel > 0) for (const ti of S[h].toes) if (ti >= 0) pose.d[ti] = fromAngles(rig, ti, { flex: -Math.min(F.heel, 55 * D2R) * 0.85 });
      if (F.toeBend > 0) for (const ti of S[h].toes) if (ti >= 0) pose.d[ti] = fromAngles(rig, ti, { flex: -Math.min(F.toeBend, 55 * D2R) });
    }
    // (a hand's target inside the body (the trunk, a thigh, the head) moved out onto its surface first: a hand rests on a
    // thigh, holds a bundle against the belly, never in them)
    if (capsules) for (const h of ['L', 'R']) targets[h] = { ...targets[h], pos: outOfBody(targets[h].pos, world, h) };
    // (and a hand resting on a leg, with its forearm, lies on the leg's surface, not in it: the hand as it was turned a
    // frame ago, its knuckles too)
    if (capsules && legIds.length) for (const h of ['L', 'R']) if (!targets[h].braced) targets[h] = { ...targets[h], pos: offLegs(targets[h].pos, world, h) };
    for (const h of ['L', 'R']) targets[h] = paced(h, targets[h], !!work[h], 'late');
    // arms
    const handsInfo = {};
    for (const h of ['L', 'R']) {
      const T = targets[h];
      const back = s.kind === 'sit' ? -0.7 : -0.3, out = s.kind === 'sit' ? 1.0 : 0.9;
      // (a target may say where its elbow goes: `pole`, blended in with the target's weight)
      const pole0 = normalize(add([0, -1, 0], add(scale(rightOf(s.yaw), (h === 'L' ? -1 : 1) * out), scale(fwdOf(s.yaw), back))));
      const r = armTo(pose, h, T, T.pole ? normalize(lerp(pole0, T.pole, clamp(T.w ?? 1, 0, 1))) : pole0, world, T.precise ? 4 : 0, preciseTurn[h], t);
      if (r.d) for (let i = 0; i < r.d.length; i++) pose.d[i] = r.d[i];
      world = r.world;
      // (the forearm's twist kept on the side it was on (twistOnSide): a target turned past the twist's limit no longer
      // rolls the forearm over to the other side of it in a frame)
      // (unless kept there the hand would be turned into the body or the head where going over at once it is not, or it is
      // working by the other, or holds a long prop or loads a fork (beside another, whose hands it cannot see): then it goes
      // over at once, as it did. A long fork turned over slowly swept its tines through a quarter of a metre)
      if (T.rot && r.twistAsked != null) {
        const m = twistMem[h], tw = twistOnSide(m, r.twistAsked, t, TWIST_SIDE), ti = R.sides[h].forearmTwist;
        m.asked = r.twistAsked;
        const raw = ti >= 0 ? jointAngles(rig, ti, pose.d[ti]).twist : tw.twist;
        if (ti >= 0 && Math.abs(angDiff(raw, tw.twist)) > 1e-6) {
          const d = pose.d.slice(), wk = setTwist(rig, { root: pose.root, d }, h, 'arm', tw.twist, T.rot, { pos: world.pos.slice(), rot: world.rot.slice() });
          const into = w => (CAPS ? Math.max(0, limbPen(limbIds['arm' + h], w).depth) : 0), kept = into(wk);
          const other = world.pos[R.sides[h === 'L' ? 'R' : 'L'].hand], near = dist(other, world.pos[R.sides[h].hand]) < TWIST_NEAR;
          const prop = seg.a.kind === 'skewer' || [...holds.entries()].some(([id, v]) => v.hand === h && objects[id]?.type === 'prop');
          if (near || prop || kept > Math.max(into(world) + TWIST_CLEAR, TWIST_CLEAR)) { m.k = Math.round(m.u / (2 * Math.PI)); m.go = null; m.out = raw; }
          else { for (let i = 0; i < d.length; i++) pose.d[i] = d[i]; world = wk; }
        }
      }
      if (T.grip) applyGrip(rig, pose, h, T.grip, T.gripW ?? 1);
      handsInfo[h] = { target: T, error: r.error };
    }
    // the head: what to look at (the action's object, else the state's), with small saccades; the eyes jump to a new
    // target within a few frames and the head follows it more slowly (it lags the eyes by a quarter second or so, more
    // for a big turn), so a look leads every turn; the eyes blink
    // (the head turns first, giving way to the arms as their own solve puts them and to the legs, and the limbs are kept
    // out of the body after it, with the head where it ends up: the turn of the elbows and knees has one owner,
    // clearLimbs, and the head never reads what clearLimbs did. Turned after the arms were cleared and limited by the
    // cleared arms, the two pulled against each other from frame to frame: an elbow cleared of the head as it was, the
    // head turned into it, the elbow cleared again the next frame, the other way)
    let look = extra.look;
    // (setting a hat or a cap right, the head comes level, the eyes still on what they were on: a face turned up to the sky
    // with a hand at the bill had the hand before its eyes, wherever on the bill it took it)
    // (levelled before the hand gets there: by the time the hand is half way)
    const hatW = idleNow?.upper?.kind === 'hat' ? smooth(clamp(idleNow.upper.w * 2, 0, 1)) : 0;
    if (look && hatW > 0) {
      const e = world.pos[R.head], d = sub(look, e), hz = Math.max(1e-6, Math.hypot(d[0], d[2])), el = Math.atan2(d[1], hz), el1 = el + (clamp(el, -HAT_LEVEL, HAT_LEVEL) - el) * hatW;
      look = add(e, [d[0], Math.tan(el1) * hz, d[2]]);
    }
    if (look) {
      const g = gazeStep(look, extra.lookW ?? 1, t, 1 / (extra.fps ?? 30), world, s.yaw);
      const eyePoint = add(g.eye, [noise1(t * 0.7, seed + 3) * 0.02, noise1(t * 0.6, seed + 4) * 0.015, 0]);
      // (squatting over something low, the head bows no further than SQUAT_HEAD_DOWN below the level: the eyes look the
      // rest of the way down, and the face stays up out of the knees)
      // (at the look's own distance, toward its bearing, or ahead where it is straight below)
      if (s.kind === 'crouch') {
        const e = world.pos[R.head], d = sub(g.head, e), hz = Math.hypot(d[0], d[2]), L = Math.max(GAZE_NEAR, length(d)), el = Math.atan2(d[1], hz);
        if (el < -SQUAT_HEAD_DOWN) { const b = hz > 0.05 * L ? Math.atan2(d[0], d[2]) : s.yaw, c = Math.cos(SQUAT_HEAD_DOWN); g.head = add(e, scale([Math.sin(b) * c, -Math.sin(SQUAT_HEAD_DOWN), Math.cos(b) * c], L)); }
      }
      if (!capsules || !headIds.length) lookAt(rig, pose, g.head, { weight: g.w, eyePoint });
      else {
        // (bent low over a pick, it looks with the eyes more; how far it may turn grows back at most 2/s, and is the
        // furthest that fits, found by halving)
        const keep = pose.d.map(q => q.slice()), pre = headClearOf(world), dt = 1 / (extra.fps ?? 30);
        const fits = k => {
          lookAt(rig, pose, g.head, { weight: g.w * k, eyePoint });
          const d = headClearOf(fk(rig, pose));
          for (let i = 0; i < keep.length; i++) pose.d[i] = keep[i].slice();
          return d <= Math.max(pre + 0.001, 0.003);
        };
        let k = Math.min(1, headK + 2 * dt);
        if (k > 0 && !fits(k)) { let lo = 0, hi = k; for (let i = 0; i < 6; i++) { const m = (lo + hi) / 2; if (fits(m)) lo = m; else hi = m; } k = lo; }
        lookAt(rig, pose, g.head, { weight: g.w * k, eyePoint });
        headK = k;
      }
      world = fk(rig, pose);
    }
    // the body kept out of itself: an arm (or a leg) that passes into the trunk, a thigh, the head or the other limbs
    // turns about the line from its shoulder (hip) to its hand (foot) until it is clear, the hand staying where it is; a
    // hand that is itself inside is moved out onto the surface (daedala/character/collide's capsules)
    if (capsules) world = clearLimbs(pose, world, targets, s, t);
    face(pose, t, extra);
    world = fk(rig, pose);
    lastFinal = { t, world };
    return { pose, world, targets, work, feetInfo, handsInfo, state: s };
  }
  function footTarget(F, h, s) {
    // (a foot whose ankle the gait has placed already: rolling over its heel or ball)
    if (F.ankle) return { pos: F.ankle, rot: F.rot };
    const yq = yawQ(F.yaw ?? s.yaw);
    const rest = dims.restFoot[h];
    if (F.toesDown) {
      // kneeling: the foot behind, on its toes, the sole near vertical
      const rot = qmul(yq, qmul(qaxis([1, 0, 0], -F.heel), qmul(qconj(yawQ(0)), rest)));
      return { pos: add(F.pos, [0, dims.ballFwd * Math.sin(F.heel) + 0.02, 0]), rot };
    }
    // the ball of the foot stays where it is planted; the heel lifts round it
    const ball = add(F.pos, scale(fwdOf(F.yaw ?? s.yaw), dims.ballFwd));
    const pitch = F.heel ?? 0, toeUp = F.toeUp ?? 0;
    const rot = qmul(yq, qmul(qaxis([1, 0, 0], pitch - toeUp), rest));
    if (toeUp > 0) {
      // heel strike: the heel on the ground, the toes up
      const heelPt = add(F.pos, scale(fwdOf(F.yaw ?? s.yaw), -dims.heelBack));
      const ank0 = [0, dims.ankleH, dims.heelBack];
      const a = qrot(yq, qrot(qaxis([1, 0, 0], -toeUp), ank0));
      return { pos: add(heelPt, a), rot };
    }
    const ank0 = [0, dims.ankleH, -dims.ballFwd];
    const a = qrot(yq, qrot(qaxis([1, 0, 0], pitch), ank0));
    return { pos: add(add(ball, a), [0, F.lift ?? 0, 0]), rot };
  }
  // blinks every few seconds, the jaw for eating and blowing
  function face(pose, t, extra) {
    // (cues for the face (talking, listening, chewing, blowing, a yawn, a squint): daedala/character/face's living face)
    if (extra.face) { const c = faceAt(t, seed, extra.face); if ((extra.jaw ?? 0) > 0.1) c.jaw = Math.max(c.jaw, extra.jaw); applyFace(rig, pose, c); return; }
    const blinkT = t + hash(seed) * 4;
    const period = 3.2 + 2.5 * hash(Math.floor(blinkT / 4.4) + seed);
    const ph = (blinkT % period) / 0.16;
    const close = ph < 1 ? Math.sin(ph * Math.PI) : 0;
    for (const s of ['L', 'R']) {
      if (R.lidUpper[s] >= 0) pose.d[R.lidUpper[s]] = fromAngles(rig, R.lidUpper[s], { flex: close * 22 * D2R + (extra.squint ?? 0) * 6 * D2R });
      if (R.lidLower[s] >= 0) pose.d[R.lidLower[s]] = fromAngles(rig, R.lidLower[s], { flex: close * 6 * D2R });
    }
    if (R.jaw >= 0) pose.d[R.jaw] = fromAngles(rig, R.jaw, { flex: (extra.jaw ?? 0.02) });
  }

  // ---------------------------------------------------------------------------------------------- running it
  // before the first action: standing where it starts
  const before = { a: { t0: -Infinity, t1: segs[0]?.a.t0 ?? 0, kind: 'wait', target: {} }, start: segs[0]?.start, end: segs[0]?.start, kind: 'wait', at: () => segs[0].start };
  function segAt(t) {
    let lo = 0, hi = segs.length - 1;
    if (t < segs[0].a.t0) return before;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (segs[m].a.t0 <= t) lo = m; else hi = m - 1; }
    return segs[lo];
  }
  function run({ t0, t1, fps = 30, onFrame, extraAt = () => ({}) }) {
    // (a whole number of frames, at most MOTION_FRAMES: a clip's own limit)
    if (!(Number.isFinite(t0) && Number.isFinite(t1) && t1 >= t0 && Number.isFinite(fps) && fps > 0)) throw new Error(`performer run: t0 <= t1 and fps > 0 must be numbers, got ${t0}, ${t1}, ${fps}`);
    const n = Math.round((t1 - t0) * fps);
    if (n > MOTION_FRAMES) throw new Error(`performer run: ${n} frames is more than ${MOTION_FRAMES}`);
    let lastSeg = null;
    for (let k = 0; k <= n; k++) {
      const t = t0 + k / fps;
      const seg = segAt(t), extra = { fps, ...extraAt(t, seg) };
      // (each action starts its hands from where they were when it began)
      if (seg !== lastSeg) { seg.handStart = { L: handNow.L, R: handNow.R }; seg.startedAt = t; seg.jump = null; seg.mark = {}; lastSeg = seg; }
      const F = solveFrame(t, seg, extra);
      { const lq = localQuats(rig, F.pose), q = new Float32Array(rig.count * 4); lq.forEach((v, i) => q.set(v, i * 4)); lastLocal = { t, q, root: F.pose.root.pos.slice() }; }
      // holds: a hand that closes on something takes it (its offset from the hand as it is now), one that lets go puts it
      // down where its action says
      for (const h of ['L', 'R']) {
        const W = F.targets[h];
        const handW = { pos: F.world.pos[R.sides[h].hand], rot: F.world.rot[R.sides[h].hand] };
        handNow[h] = handW;
        // (the other of two hands closing on a piece already held: its own grip on it, kept while the piece is carried)
        if (W.grasp) for (const id of W.grasp) if (holds.has(id) && holds.get(id).hand !== h && holds.get(id).kind === 'two-hands' && !twoHands.has(id)) twoHands.set(id, { hand: h, offset: W.graspOffset ?? pmul(pinv(handW), pmul(handNowOf(F, holds.get(id).hand), holds.get(id).offset)), grip: W.grip });
        if (W.grasp) for (const id of W.grasp) if (!holds.has(id)) {
          const op = objPose(id); if (!op) continue;
          holds.set(id, { hand: h, offset: W.graspOffset ?? pmul(pinv(handW), op), grip: W.grip, kind: seg.a.target?.hold ?? 'one-hand' });
          placedAt.delete(id);
        }
        if (W.regrip) { const hd = holds.get(W.regrip.id); if (hd && hd.hand === h) holds.set(W.regrip.id, { ...hd, offset: W.regrip.offset }); }
        for (const g of W.regrips ?? []) { const hd = holds.get(g.id); if (hd && hd.hand === h) holds.set(g.id, { ...hd, offset: g.offset }); }
        if (W.settle) { const hd = holds.get(W.settle.id); if (hd && hd.hand === h) holds.set(W.settle.id, { ...hd, offset: settleOffset(W.regrip?.offset ?? hd.offset, handW, W.settle, h) }); }
        if (W.receive) for (const id of W.receive) { const hd = holds.get(id); if (hd && hd.hand !== h) { const op = pmul(handNowOf(F, hd.hand), hd.offset); holds.set(id, { ...hd, hand: h, offset: W.receiveOffset ?? pmul(pinv(handW), op), grip: W.grip }); seg.mark[h] = handW; } }
        if (W.release && holds.has(W.release)) { holds.delete(W.release); twoHands.delete(W.release); twoWay.delete(W.release); placedAt.set(W.release, { pos: W.releasePose.pos, rot: W.releasePose.rot }); }
      }
      // (put away: the hold ends, and the thing is nowhere in the scene)
      for (const x of stows) if (x.t <= t + 1e-9 && holds.has(x.item) && !stowedBy.has(x.item)) { stowedBy.set(x.item, { hand: holds.get(x.item).hand, t: x.t }); holds.delete(x.item); }
      // (eaten: the food's hold ends with the last bite, EAT_DONE before the meal's end; kept, the hand went on carrying it
      // for the rest of the evening, a thing in each hand, and getting up it held it at its knee instead of taking the
      // armrest)
      if (seg.a.kind === 'eat' && seg.a.target?.food && t >= seg.a.t1 - EAT_DONE - 1e-9) holds.delete(seg.a.target.food);
      onFrame?.(t, F.pose, { holds: [...holds.entries()].map(([item, v]) => ({ item, hand: v.hand, offset: v.offset })), feet: F.feetInfo, hands: F.handsInfo, world: F.world, state: F.state, seg });
    }
  }
  // a piece pivoting in the fingers (a place's `settle`): the point of it the hand holds (where its axis passes nearest
  // the palm) stays where it is in the hand; the piece turns about it toward `pose` (world) by `w`, at most SETTLE_MAX
  const palmAt = {};
  { const W0 = fk(rig, restPose(rig)); for (const h of ['L', 'R']) { const S = R.sides[h], mid = S.fingers.middle?.[0] ?? -1; palmAt[h] = mid >= 0 ? scale(qrot(qconj(W0.rot[S.hand]), sub(W0.pos[mid], W0.pos[S.hand])), 0.6) : [0, 0.05, 0]; } }
  // where along a held thing's local Y (from its middle) the palm is, for a hold's offset
  function alongOf(off, h) { return dot(sub(palmAt[h], off.pos), qrot(off.rot, [0, 1, 0])); }
  function settleOffset(base, hand, S, h) {
    const ax = qrot(base.rot, [0, 1, 0]), at = dot(sub(palmAt[h], base.pos), ax), gp = add(base.pos, scale(ax, at));
    let Rw = qmul(qconj(hand.rot), S.pose.rot);
    const ang = qangle(base.rot, Rw); if (ang > SETTLE_MAX) Rw = qslerp(base.rot, Rw, SETTLE_MAX / ang);
    const rot = qslerp(base.rot, Rw, S.w);
    return { pos: sub(gp, qrot(rot, [0, at, 0])), rot };
  }
  const handNowOf = (F, h) => ({ pos: F.world.pos[R.sides[h].hand], rot: F.world.rot[R.sides[h].hand] });
  return { dims, segs, run, solveFrame, segAt, holds, objPose, objNow, faceOf };
}

// ---------------------------------------------------------------------------------------------- turning and changing posture
// turning on the spot: in stages of at most about 70 degrees, each one foot then the other stepping round to the new
// heading (the foot on the side it turns toward first), so the feet never cross; the pelvis turning with them
function turnState(a, b, u, dims) {
  const d = angDiff(b.yaw, a.yaw), n = Math.max(1, Math.ceil(Math.abs(d) / 1.2));
  const k = Math.min(n - 1, Math.floor(clamp(u, 0, 0.9999) * n)), v = clamp(u * n - k, 0, 1);
  const y0 = a.yaw + d * k / n, y1 = a.yaw + d * (k + 1) / n;
  const base = a.base;
  const feetAt = (yaw, prev) => (prev && k === 0 ? prev : posture('stand', { base, yaw, dims }).feet);
  const F0 = k === 0 ? a.feet : posture('stand', { base, yaw: y0, dims }).feet, F1 = k === n - 1 ? b.feet : posture('stand', { base, yaw: y1, dims }).feet;
  const s = blendState(a, b, smooth(u));
  s.yaw = y0 + angDiff(y1, y0) * smooth(v);
  const order = d > 0 ? ['L', 'R'] : ['R', 'L'];
  s.balanceW = 1;
  order.forEach((foot, j) => {
    const u0 = 0.05 + j * 0.45, u1 = u0 + 0.45, w = smooth((v - u0) / (u1 - u0));
    const A = F0[foot], B = F1[foot];
    s.feet[foot] = { pos: lerp(A.pos, B.pos, w), yaw: lerpAng(A.yaw ?? y0, B.yaw ?? y1, w), heel: 0, lift: Math.sin(Math.PI * clamp((v - u0) / (u1 - u0), 0, 1)) * 0.04, planted: v < u0 || v > u1 };
  });
  void feetAt;
  return s;
}
// from one posture to another: the pelvis along an arc (down and back for a crouch, forward then up to stand), feet
// that must move stepping one at a time
function transitionState(a, b, u, dims, { slow = false } = {}) {
  const e = smoother(u);
  const s = blendState(a, b, e);
  // sitting down, the feet settle first and then the body lowers into the chair; getting up, the body comes forward and
  // up over the feet first, and the feet move after
  const sitting = b.kind === 'sit', rising = a.kind === 'sit';
  if (sitting || rising) {
    const pu = sitting ? smoother((u - 0.35) / 0.65) : smoother(u / 0.7);
    s.pelvis = lerp(a.pelvis, b.pelvis, pu); s.pelvisPitch = a.pelvisPitch + (b.pelvisPitch - a.pelvisPitch) * pu;
  }
  // the pelvis leans forward over the feet while rising or lowering (the weight over the base)
  const mid = Math.sin(Math.PI * clamp(u, 0, 1));
  const up = b.kind === 'stand' && (a.kind === 'crouch' || a.kind === 'kneel');
  if (up) {
    // (getting up off the heels or a knee in under a second: the hips rise on an even curve (a cubic ease, its peak speed
    // half again the mean, not nearly twice), the trunk leaning on over the feet through the first half and straightening
    // as the legs finish, so the body comes up hips first rather than unfolding all at once)
    // (getting up slowly (SQUAT_HAND_FROM s or more), the weight goes forward over the feet first, RISE_SHIFT of the way,
    // the hips RISE_FWD forward and the trunk tipped a little, and only then do the hips rise)
    const r0 = slow ? RISE_SHIFT : 0, ur = clamp((u - r0) / (1 - r0), 0, 1), shiftW = slow ? smooth(u / RISE_SHIFT) * (1 - smooth((u - 0.5) / 0.5)) : 0;
    const ev = smooth(ur), lean = smooth((ur - 0.3) / 0.7), bump = Math.sin(Math.PI * clamp(ur / 0.6, 0, 1));
    s.pelvis = add(lerp(a.pelvis, b.pelvis, ev), scale(fwdOf(a.yaw), RISE_FWD * shiftW));
    s.pelvisPitch = a.pelvisPitch + (b.pelvisPitch - a.pelvisPitch) * lean + bump * 0.12 + shiftW * 0.1;
    s.spine.flex = a.spine.flex + (b.spine.flex - a.spine.flex) * lean + bump * 0.18;
    s.neckFlex = a.neckFlex + (b.neckFlex - a.neckFlex) * lean - bump * 0.1;
  } else { s.spine.flex += mid * 0.25; s.pelvisPitch += mid * 0.15; }
  const moving = ['L', 'R'].filter(f => a.feet[f] && b.feet[f] && (dist(a.feet[f].pos, b.feet[f].pos) > 0.03 || Math.abs(angDiff(a.feet[f].yaw ?? 0, b.feet[f].yaw ?? 0)) > 0.1 || !!a.feet[f].toesDown !== !!b.feet[f].toesDown));
  for (const f of ['L', 'R']) {
    const A = a.feet[f], B = b.feet[f]; if (!A || !B) continue;
    const k = moving.indexOf(f);
    if (k < 0) { s.feet[f] = { ...B, heel: (A.heel ?? 0) + ((B.heel ?? 0) - (A.heel ?? 0)) * e }; continue; }
    // the first moving foot steps in the first half, the second in the second (into a chair, both before the body goes
    // down; out of one, both after it is up)
    let u0 = moving.length > 1 ? k * 0.4 : 0.15, u1 = u0 + 0.5;
    if (sitting) { u0 = k * 0.18; u1 = u0 + 0.22; } else if (rising) { u0 = 0.55 + k * 0.2; u1 = u0 + 0.22; }
    const w = smooth((u - u0) / (u1 - u0));
    const toes = (w > 0.5 ? B : A).toesDown;
    s.feet[f] = { pos: lerp(A.pos, B.pos, w), yaw: lerpAng(A.yaw ?? a.yaw, B.yaw ?? b.yaw, w), heel: (A.heel ?? 0) + ((B.heel ?? 0) - (A.heel ?? 0)) * w, lift: Math.sin(Math.PI * clamp((u - u0) / (u1 - u0), 0, 1)) * 0.05, planted: w <= 0 || w >= 1, toesDown: toes };
  }
  s.kneeDown = e > 0.5 ? b.kneeDown : a.kneeDown;
  // (the posture the hands and the rest of the body follow: the one it is leaving until half way; the hands' rest and
  // what they carry blend from the one to the other (postureBlend), except into or out of a chair, which has its own)
  s.kind = e < 0.5 ? a.kind : b.kind;
  if (a.kind !== b.kind && a.kind !== 'sit' && b.kind !== 'sit') s.postureBlend = { from: a.kind, to: b.kind, w: e };
  // (a foot moving only once the weight is off it: balanced over the other, unless a knee is going down or coming up)
  s.balanceW = a.kneeDown || b.kneeDown ? 0 : 1;
  return s;
}
