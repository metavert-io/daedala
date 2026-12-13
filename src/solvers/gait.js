// Gait and foot IK for legged animals: four legs or two, any size. Browser-safe plain JavaScript.
//
// A gait is a cycle: every leg has its phase in it (where in the cycle it lifts) and a duty factor (the share of the cycle
// it is on the ground). The cycle advances by distance, not time: one cycle is one stride, its length chosen from the speed
// (longer strides when faster, as animals do), so feet never slide. A leg on the ground keeps its foot where it was put
// down, fixed in the world, until its phase says lift; then the foot swings in an arc to where it will land: under its hip
// half a stride ahead (where the body will be when the foot is at mid-stance), on the ground there.
// Gaits (Hildebrand's diagrams):
//   walk: a four-beat lateral sequence (left hind, left fore, right hind, right fore, a quarter cycle apart), duty 0.65-0.75;
//   trot: diagonal pairs together, duty about 0.5;
//   bound: both hinds, then both fores (a suspended phase between), duty about 0.3;
//   biped walk: alternate, duty 0.6.
// The body: it rises and falls twice a stride at a walk (lowest at double support), once at a bound; it pitches toward the
// feet on the ground; the head bobs with the forelegs (counter to the withers at a walk, as horses and deer nod).
//
//   wade (a heron's or a crane's careful walk): biped, duty 0.66, each foot lifted out, carried and set down while the other stands.
// Stopping: when the speed falls to nothing, a foot that is in the air is carried on to where it lands (the cycle runs on at
// the last speed until every foot stands), never frozen in the air or moved without a step.
//
// createGait({ legs: [{ hip: [x, y, z] (in the body's frame: x right, y up, z forward), lengths: [upper, lower] or [upper,
//   middle, lower], bend: +1 (knee forward, as a hind leg's stifle and a foreleg's elbow fold) or -1 (backward), fore: bool,
//   side: -1 | 1 }], ground: (x, z) => y, gait: 'walk' (or your own { duty, offsets, bobs, bob, pitch }), stride: speed =>
//   metres, lift: metres, height (the hips' standing height above the feet),
//   foothold: (leg, [x, y, z], { yaw, others }) => [x, y, z] | null (optional: where a foot may land, asked once as it lifts
//   with the place it would land; the answer is kept for the whole swing. Use it to keep feet off stones, out of deep water),
//   swing: 'arc' (default: forward and up together) | 'step' (up first, carried, then straight down: wading),
//   clear: (x, z) => y (optional: a surface a swinging foot is carried over by at least lift, e.g. the water),
//   snap: true (a standing foot far off its hip is put under it at once; false: never moved but by a step),
//   turnCycle: cycles of the gait a radian of turn is worth (default 0.6: turning on the spot, every foot steps about once
//   in 95 degrees) })
// -> { step(dt, { position: [x, y, z] (the body's origin on the ground), yaw (radians, the way it faces: forward = (sin yaw,
//      0, cos yaw)), speed }), setGait(name or object), reset(feet, cycle), legs (each: foot [x, y, z] world, stance bool,
//      phase, swing (0..1 through its swing, 0 standing), landed (true on the step it lands), yaw (the heading it was set down
//      with), from and to (a swing's ends), joints: [hip, knee, (ankle), foot] world points), body: { lift, pitch, bob } }
// solveTwoBone(a, target, l1, l2, pole) and solveThreeBone(a, target, [l1, l2, l3], pole, ratio): joints on the plane through
// the root, the target and the pole direction; the three-bone leg keeps its lowest bone at a fixed share of the bend.
// solveBirdLeg(hip, foot, [thigh, shank, tarsus], lateral, { phi0, ratio0, gain }): a bird's leg (heron, crane, songbird): the
// thigh swings forward from the hip-foot line as the leg folds (phi0 at the rest share ratio0 of full length), then the shank
// and tarsus are two bones from the knee to the foot with the ankle bending backward; all in the plane across `lateral`.

export const GAITS = {
  walk: { duty: 0.7, offsets: { LH: 0, LF: 0.25, RH: 0.5, RF: 0.75 }, bobs: 2, bob: 0.025, pitch: 0.02 },
  trot: { duty: 0.48, offsets: { LH: 0, RF: 0, RH: 0.5, LF: 0.5 }, bobs: 2, bob: 0.04, pitch: 0.03 },
  bound: { duty: 0.3, offsets: { LH: 0, RH: 0.04, LF: 0.5, RF: 0.56 }, bobs: 1, bob: 0.18, pitch: 0.16 },
  biped: { duty: 0.6, offsets: { L: 0, R: 0.5 }, bobs: 2, bob: 0.03, pitch: 0.01 },
  wade: { duty: 0.66, offsets: { L: 0, R: 0.5 }, bobs: 2, bob: 0.006, pitch: 0 },
};
const gaitOf = g => (typeof g === 'string' ? GAITS[g] : g && typeof g === 'object' && g.duty > 0 && g.duty < 1 && g.offsets ? { bobs: 2, bob: 0, pitch: 0, ...g } : null);
const smooth01 = t => { t = Math.min(1, Math.max(0, t)); return t * t * (3 - 2 * t); };

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], len = a => Math.hypot(a[0], a[1], a[2]), norm = a => { const l = len(a) || 1; return mul(a, 1 / l); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

// two bones from a to the target; the knee on the side the pole points to (law of cosines); the target pulled in if out
// of reach
export function solveTwoBone(a, target, l1, l2, pole) {
  const d = sub(target, a), dist = Math.max(Math.min(len(d), (l1 + l2) * 0.9999), Math.abs(l1 - l2) * 1.0001, 1e-6);
  const dir = norm(d), end = add(a, mul(dir, dist));
  const along = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist), h = Math.sqrt(Math.max(0, l1 * l1 - along * along));
  let side = sub(pole, mul(dir, dot(pole, dir))); if (len(side) < 1e-6) side = Math.abs(dir[1]) < 0.9 ? cross(dir, [0, 1, 0]) : cross(dir, [1, 0, 0]);
  const knee = add(add(a, mul(dir, along)), mul(norm(side), h));
  return { knee, end };
}
// three bones: the middle joint placed by a two-bone solve to a virtual target that keeps the lowest bone at an angle set
// by `ratio` of the bend (a hind leg's hock and a foreleg's knee fold with the stifle and elbow, not independently)
export function solveThreeBone(a, target, [l1, l2, l3], pole, ratio = 0.5) {
  const reach = len(sub(target, a)), max = l1 + l2 + l3, bend = 1 - Math.min(1, reach / max);
  // the lowest bone leans back from vertical in proportion to the bend
  const fwd = norm([pole[0], 0, pole[2]]), lean = 0.25 + ratio * bend * 2.2;
  const ankle = add(target, add(mul(fwd, -Math.sin(lean) * l3), [0, Math.cos(lean) * l3, 0]));
  const { knee } = solveTwoBone(a, ankle, l1, l2, pole);
  return { knee, ankle, end: target };
}

// a bird's leg: hip -> knee (thigh, hidden in the body's feathers) -> ankle (the "backward knee") -> foot joint. The thigh's
// angle off the hip-foot line follows how folded the leg is (phi0 when the hip-foot distance is ratio0 of the leg's full
// length; gain radians more for every unit of fold), held to what the lower two bones can still reach; the shank and the
// tarsus are then two bones with the ankle behind. A foot beyond reach is brought in along the line (stretch says how far).
export function solveBirdLeg(hip, foot, [a, b, c], lateral, { phi0 = 0.6, ratio0 = 0.9, gain = 1.9 } = {}) {
  const total = a + b + c, e = sub(foot, hip); let d = len(e), stretch = 0, end = foot.slice();
  if (d > total * 0.985) { stretch = d - total * 0.985; d = total * 0.985; end = add(hip, mul(norm(e), d)); }
  if (d < 0.1 * total) { d = 0.1 * total; end = add(hip, mul(len(e) > 1e-9 ? norm(e) : [0, -1, 0], d)); }
  const e1 = norm(sub(end, hip)), nn = sub(lateral, mul(e1, dot(lateral, e1))), n = len(nn) > 1e-6 ? norm(nn) : norm(cross(e1, Math.abs(e1[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
  const e2 = cross(e1, n), clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const bc = (b + c) * 0.996, phiMax = Math.acos(clamp((a * a + d * d - bc * bc) / (2 * a * d), -1, 1)), lo = Math.abs(b - c) + 0.01 * total / 0.48;
  const phiMin = d < a + lo ? Math.acos(clamp((a * a + d * d - lo * lo) / (2 * a * d), -1, 1)) : 0;
  const phi = clamp(phi0 + (ratio0 - d / total) * gain, Math.min(phiMin + 0.02, phiMax), phiMax);
  const knee = add(add(hip, mul(e1, a * Math.cos(phi))), mul(e2, a * Math.sin(phi)));
  const f = sub(end, knee), dk = len(f), f1 = mul(f, 1 / dk), f2 = cross(f1, n);
  const ca = clamp((b * b + dk * dk - c * c) / (2 * b * dk), -1, 1), sa = Math.sqrt(1 - ca * ca);
  const ankle = add(add(knee, mul(f1, b * ca)), mul(f2, -b * sa));
  return { knee, ankle, end, stretch };
}

export function createGait(o) {
  const legs = o.legs.map((l, i) => ({ ...l, name: l.name ?? (o.legs.length === 2 ? ['L', 'R'][i] : `${l.side < 0 ? 'L' : 'R'}${l.fore ? 'F' : 'H'}`), foot: null, planted: null, from: null, to: null, stance: true, phase: 0, swing: 0, landed: false, yaw: 0, joints: [] }));
  const ground = o.ground ?? (() => 0), lift = o.lift ?? 0.12, height = o.height ?? 0.9, swingKind = o.swing ?? 'arc', clear = o.clear ?? null, snap = o.snap ?? true;
  const strideFor = o.stride ?? (v => 0.6 + 0.45 * v);
  let gait = gaitOf(o.gait ?? (legs.length === 2 ? 'biped' : 'walk')), cycle = 0, bodyLift = 0, pitch = 0, bob = 0, blend = 0, lastSpeed = 0, lastYaw = null;
  const turnCycle = o.turnCycle ?? 0.6;
  if (!gait) throw new Error(`gait: no gait ${JSON.stringify(o.gait)} (names: ${Object.keys(GAITS).join(', ')}, or { duty, offsets })`);
  const body = { lift: 0, pitch: 0, bob: 0, cycle: 0 };
  // a leg's hip in the world, for the body at p facing yaw
  const toWorld = (p, yaw, v) => { const c = Math.cos(yaw), s = Math.sin(yaw); return [p[0] + v[0] * c + v[2] * s, p[1] + v[1], p[2] - v[0] * s + v[2] * c]; };
  function step(dt, { position, yaw, speed = 0 }) {
    // turning counts as walking: a radian of turn is worth turnCycle cycles, so an animal turning on the spot steps
    const turn = lastYaw === null || !(dt > 0) ? 0 : Math.abs(Math.atan2(Math.sin(yaw - lastYaw), Math.cos(yaw - lastYaw))) / dt * turnCycle * strideFor(Math.abs(speed));
    const travel = Math.abs(speed); lastYaw = yaw; speed = travel + turn;
    const reach = speed > 1e-6 ? travel / speed : 1;     // the share of it that goes somewhere (feet land ahead of the hips only for that)
    // standing still: a foot still in the air is carried on (the cycle runs on at the last speed until every foot stands);
    // then the cycle holds and the feet stay put
    const swinging = legs.some(l => !l.stance) && blend > 0.01;
    let v = speed;
    if (speed <= 0.02 && swinging) v = Math.max(lastSpeed, 0.05);
    const stride = strideFor(v), dist = v * dt, fwd = [Math.sin(yaw), 0, Math.cos(yaw)];
    if (v > 0.02) { cycle = (cycle + dist / stride) % 1; blend = Math.min(1, blend + dt * 3); lastSpeed = v; } else blend = Math.max(0, blend - dt * 2);
    const stopping = speed <= 0.02;
    let down = 0;
    for (const l of legs) {
      const off = gait.offsets[l.name] ?? 0, ph = ((cycle - off) % 1 + 1) % 1;
      const hipW = toWorld(position, yaw, [l.hip[0], 0, l.hip[2]]);
      // where this foot should land: under the hip, half a stride ahead (it is under the hip at mid-stance), on the ground
      const ahead = add(hipW, mul(fwd, stride * gait.duty * 0.5 * blend * reach)); ahead[1] = ground(ahead[0], ahead[2]);
      if (!l.foot) { l.foot = [hipW[0], ground(hipW[0], hipW[2]), hipW[2]]; l.planted = l.foot.slice(); l.yaw = yaw; }
      // a foot lifts only while walking (stopping, the ones already up are set down, no new ones lift)
      const stance = blend < 0.01 || ph < gait.duty || (l.stance && stopping);
      l.landed = false;
      if (stance) {
        if (!l.stance) { l.planted = l.to ? l.to.slice() : l.foot.slice(); l.planted[1] = ground(l.planted[0], l.planted[2]); l.landed = true; l.yaw = l.toYaw ?? yaw; }
        // planted: fixed where it was put down (with snap, a foot that is far off its hip when the animal stands is put under it)
        if (snap && blend < 0.01 && len(sub([l.planted[0], 0, l.planted[2]], [hipW[0], 0, hipW[2]])) > stride * 0.45) l.planted = [hipW[0], ground(hipW[0], hipW[2]), hipW[2]];
        l.foot = l.planted.slice(); l.from = null; l.swing = 0; down++;
      } else {
        const t = (ph - gait.duty) / (1 - gait.duty);
        if (l.stance || !l.from) {
          l.from = l.foot.slice(); l.fromYaw = l.yaw; l.chosen = null;
          // with a foothold rule, the landing is chosen once, now: where this foot would land when the body has walked the
          // rest of the swing, moved to where the rule allows, and kept for the whole swing
          if (o.foothold) {
            const go = stride * (1 - gait.duty) * (1 - t) * reach, at = add(ahead, mul(fwd, go)); at[1] = ground(at[0], at[2]);
            const ok = o.foothold(l, at, { yaw, others: legs.filter(q => q !== l) });
            l.chosen = ok ? [ok[0], ok[1] ?? ground(ok[0], ok[2]), ok[2]] : at;
          }
        }
        l.to = l.chosen ?? ahead; l.toYaw = yaw;
        l.swing = t;
        if (swingKind === 'step') {        // up out of the water first, carried over it, then straight down
          const h = smooth01(smooth01((t - 0.14) / 0.72)), up = smooth01(t / 0.34) * smooth01((1 - t) / 0.34);
          l.foot = add(l.from, mul(sub(l.to, l.from), h));
          const base = l.from[1] + (l.to[1] - l.from[1]) * h, top = Math.max(clear ? clear(l.foot[0], l.foot[2]) : -Infinity, l.from[1], l.to[1]) + lift;
          l.foot[1] = base + (top - base) * up;
        } else {
          const e = t * t * (3 - 2 * t);
          l.foot = add(l.from, mul(sub(l.to, l.from), e));
          const floor = Math.max(l.foot[1], ground(l.foot[0], l.foot[2]), clear ? clear(l.foot[0], l.foot[2]) : -Infinity);
          l.foot[1] = floor + Math.sin(Math.PI * t) * lift * (0.6 + 0.4 * Math.min(1, v / 3));
        }
      }
      l.stance = stance; l.phase = ph;
    }
    // the body: up and down with the stride, pitched toward the ground under its legs
    const bobT = Math.sin(cycle * Math.PI * 2 * gait.bobs);
    bodyLift = gait.bob * bobT * blend;
    const fore = legs.filter(l => l.fore), hind = legs.filter(l => !l.fore);
    if (fore.length && hind.length) {
      const fy = fore.reduce((s, l) => s + l.foot[1], 0) / fore.length, hy = hind.reduce((s, l) => s + l.foot[1], 0) / hind.length;
      const span = Math.max(0.1, fore[0].hip[2] - hind[0].hip[2]);
      pitch = Math.atan2(fy - hy, span) + gait.pitch * Math.cos(cycle * Math.PI * 2) * blend;
    }
    bob = Math.sin(cycle * Math.PI * 2 * gait.bobs + Math.PI / 2) * blend;
    Object.assign(body, { lift: bodyLift, pitch, bob, cycle, down });
    // joints: each leg from its hip (on the moving body) to its foot
    for (const l of legs) {
      const hip = toWorld([position[0], position[1] + height + bodyLift, position[2]], yaw, [l.hip[0], l.hip[1] - height, l.hip[2]]);
      const pole = mul(fwd, l.bend ?? 1);
      if (l.lengths.length === 3) { const r = solveThreeBone(hip, l.foot, l.lengths, pole, l.ratio ?? 0.5); l.joints = [hip, r.knee, r.ankle, l.foot]; }
      else { const r = solveTwoBone(hip, l.foot, l.lengths[0], l.lengths[1], pole); l.joints = [hip, r.knee, r.end]; }
    }
    return { legs, body };
  }
  /** Stand the feet where you say (after a landing, a jump, a teleport): every foot down at its point (y from the ground if
   *  left out), the cycle at `cycle` (choose it so every foot is in its stance: for two legs, 0 or 0.5 with offsets 0 and 0.5). */
  function reset(feet, c = 0, yaw = 0) {
    legs.forEach((l, i) => { const f = feet[i]; if (!f) return; l.foot = [f[0], f[1] ?? ground(f[0], f[2]), f[2]]; l.planted = l.foot.slice(); l.stance = true; l.from = null; l.to = null; l.chosen = null; l.swing = 0; l.landed = false; l.yaw = yaw; });
    cycle = ((c % 1) + 1) % 1; blend = 0; lastSpeed = 0; lastYaw = null;
  }
  return { step, legs, body, reset, setGait(g) { const x = gaitOf(g); if (x) gait = x; }, get gait() { return gait; }, get cycle() { return cycle; }, set cycle(c) { cycle = ((c % 1) + 1) % 1; }, strideFor };
}
