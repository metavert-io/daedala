// A surfer's line on a breaking wave: where to be on the face from the take-off to the kick-out, and the board's controls
// that get it there (daedala/solvers/surfboard rides them). Plain JavaScript, browser-safe, deterministic.
//
// The wave is anything a board can ride (sample(t, x, y, z, out) -> { d, n, u }, see surfboard) together with its pocket
// at each moment, pocket(t) -> { along (unit [x, 0, z]: the way the break peels), onshore (unit: the way the wave
// travels), curl ([x, y, z]: where the lip is starting to pitch, at the foot of the face), height (m: crest over trough),
// base (m: the trough's height), crest ([x, y, z]: the crest's top at the curl), peel (m/s: the curl's speed along the
// crest), tube: null | { open, axis: [[x, y, z], ...] (the air pocket's centre line from deep inside to the mouth),
// size: [[w, h], ...], mouth: { c, n, w, h } } } (the form of a barrel bake's tube.json).
//
// The plan (planRide) is a schedule of phases the surfer does, each with where on the wave it aims:
//   paddle (prone, driving at a thrust straight onshore down the face until the wave takes the board: the board moving
//     with the wave on a face steep enough; or, until 'planing', sliding down the face and planing in Savitsky's regime; or,
//     until 'waveframe', moving down the face in the wave's frame and speeding up that way; or, until 'kk', Kimura and
//     Kakinuma's two requirements: his ground speed at the wave's, the net force along the face down it, the sprint once
//     the water under him moves within his sprint of the wave's speed), popup (getting up: still prone for the first part, then standing; the board
//     runs straight), drop (down the face, ahead of the curl), turn (the bottom turn: back up toward the pocket; keepClear, on it or the drop: the path kept with the body's column clear of the water), pocket
//     (high in the pocket, just ahead of the curl), tube (inside the air pocket, `depth` metres behind its mouth (behind: 'progress': fallen behind, the most progress along the crest
//     with the body clear, no height aimed at), the
//     board on the pocket's floor, a hand in the face to stall when it runs ahead (gated, `fit` or `enterAt`: in only once
//     the pocket fits his crouched body and the time has come, high ahead of the curl till then), fallen behind, trimming high on the
//     face's steepest point with room over it (highLine: 'tracked': that height read at the moment, on the steep part he holds, and followed
//     in time, HIGH_TAU, held to his body's scale, HOLD); clipped, the lip or its water over his
//     chest or head, the line gives up and the phases give way to a fall), exit (out through the mouth), kickout
//     (up and over the back of the wave), ride (trim along the face) and fall (the wipeout: no control; the surfboard op
//     leaves the rest to the rider's own motion).
// Through the riding phases a receding-horizon search picks the controls: every `replan` seconds, candidates (a curvature
// held for half the horizon then changed, a stance, a stall) are tried on a copy of the ride for `horizon` seconds and
// scored: the distance from the phase's aim (along the crest from the curl, and up the face), the body kept out of the
// water (a column of balls from the board up along the deck's normal, crouched in the tube: every one clear of the water's
// surface by its radius), the board kept on the water, speed kept, the rail's grip not exceeded, and changes kept small.
// The curvature the board is given then follows the chosen one as a rail is changed (KAPPA_T: critically damped).
//
//   planRide({ board, wave, pocket, start: { t, p, v, heading, attitude }, phases: [{ kind, t1 (its end, s) or dur (s), ... }], rider: { mass,
//     suit (a wetsuit: surfboard's SUITS), heave (float the lying board; default not: the take-off
//     is the board held on the face, not floated there: see surfboard's createRide), continuous (the board's pose kept
//     continuous through standing up and landings: surfboard's createRide continuous), inertia (lying, turned by the
//     water's moment against his inertia: createRide inertia), body (his own room in the water, measured from the figure drawn:
//     bodyColumn's body), landing (true, or m/s: the hardest he lands and stands, LANDING_MOST; he falls past it,
//     and foresees it) }, dt, replan, horizon, wind, onPaddle (called
//     each step of the paddle with what the catch reads), stop (called with each frame as it is made: true ends the ride
//     there, its phases' times unchanged, so a ride stopped is the first part of the same ride not stopped), durAhead (true: a look
//     ahead goes on into the phase after one given by its length, dur, as it does after one given by its end, t1; default false: it takes
//     that phase to go on to its horizon, the lines this planner's costs were weighed on), highLineAt ('first', as
//     before: the tube's high line read across from where he was when a moment was first asked for; 'place': across from
//     where the board asking is), clearFrom (ride => pose: what the line reads the board's and his body's clearance of the water from
//     instead of the ride's own pose(), so that a ride steered by another reading of how the board lies is ridden again on
//     its own line; its frames have the ride's own pose) }) -> { frames: [{ t, p, v, h, n, roll, trim, lambda, beam, load,
//     speed, lcg, curvature, stall, mode, airborne, phase, pose: { pos, quat }, clearance }], events: [{ kind, t, at }],
//     report: { ... } }
//   peelingWave({ height, depth, peel, heading, origin, tube (m: from where the lip pitches to where it lands), throwBy (the
//     share of that by which the lip is thrown over), ... }) -> a wave and its pocket: a kinematic stand-in
//     drawn from a few shapes (a steepening face, a lip thrown forward over an air pocket that closes behind the curl,
//     the curl moving along the crest at c / tan(peel)), for checks and for previews before a solved wave exists. It is
//     not a solution of anything.
//   tubePocket(tube.json, { celerity, height, base }) -> pocket(t) from a barrel bake's record of its tube; eventPocket({ peel,
//     along, onshore, height, crest, celerity }) -> pocket(t) of a wave with no barrel bake, from where it breaks over time.
//   duckDive(ride, { dur, depth, pitch }) -> frames: the board pushed under a wave and up behind it (scripted against the water).
//   steepestFace(wave, t, p, { across, base, height }) -> the face's steepest point across from p with room over it for a
//     crouched rider (the tube's line when he has fallen behind).
//   bodyColumn(pose, { crouch }) -> [[x, y, z, r], ...]: the balls standing for the rider over the board; lyingColumn(pose,
//     { at }) -> the points of a lying rider that stay out of the water (the back, the head last).
import { readKnown, createRide, board as makeBoard, G, PRONE_NORMAL_T, PADDLE, CV_PLANE, surfaceRise, RISE_DT, savitsky, PLANING_TRIM_MAX, PRONE_DRAG_AREA, SEA, lyingTurn, PATCH_AHEAD } from './surfboard.js';
import { qnorm, qbasis, qmul, qconj, qaxis, qlog, qexp, qrot, qangle, smoother } from '../character/math.js';
import { known } from './options.js';

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = a => Math.hypot(a[0], a[1], a[2]);
const unit = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const DEG = Math.PI / 180;

/** How the board's curvature follows what the line asks (s: a critically damped follower's time constant, chosen: from one
 *  rail's tightest carve to the other's in about 0.4 s, its rate changing smoothly, so the rail is rolled without a jolt). */
export const KAPPA_T = 0.14;
/** Where the weight sits along the board (m from the tail, chosen for a 6'-7' board): lying to paddle, standing to trim
 *  (front foot weighted), centred, back over the fins to turn, and on the tail to stall (sinking it). */
export const STANCE = Object.freeze({ prone: 0.95, trim: 0.72, centre: 0.62, back: 0.5, stall: 0.38 });
/** How long a pop-up takes (s), measured: 1.20 +- 0.19 s, the push-up 0.71 s and the reaching for the stance 0.48 s
 *  (Borgonovo-Santos, Telles, Nessler, Castro, Fernandes and Vilas-Boas 2021, Sensors 21: 1783, on force plates on land). */
export const POPUP_TIME = 1.2;
/** The last strokes are a sprint: once the wave's front reaches the paddler (the water under him rising faster than
 *  SPRINT_RISE m/s, or its slope past SPRINT_SLOPE degrees; both chosen: the toe of the face), he paddles flat out
 *  (surfboard's PADDLE: a sprint is held for under 10 s); before it, at the endurance effort. */
export const SPRINT_RISE = 0.3, SPRINT_SLOPE = 3;
/** The face of the wave at a place: its slope (deg), how fast the water there rises (m/s), and how fast and which way the
 *  face travels (the rise over the steepness, along the slope's fall: horizontal). */
export function faceAt(wave, t, p, dt = RISE_DT, { heading = null, length = 0 } = {}) {
  // (along a board's length, when given one: the slope and the rise averaged at its middle and 0.45 of its length either
  // side, as the ride reads the water's normal under it, a board bridging what is shorter than itself)
  const offs = heading && length ? [-0.45, 0, 0.45] : [0], a = { d: 0, n: [0, 1, 0], u: [0, 0, 0] };
  let nx = 0, ny = 0, nz = 0, rise = 0, u = [0, 0, 0];
  for (const o of offs) {
    const q = heading && length ? [p[0] + heading[0] * o * length, p[1] + heading[1] * o * length, p[2] + heading[2] * o * length] : p;
    wave.sample(t, q[0], q[1], q[2], a);
    nx += a.n[0]; ny += a.n[1]; nz += a.n[2]; rise += surfaceRise(wave, t, q[0], q[1], q[2], dt);
    for (let k = 0; k < 3; k++) u[k] += a.u[k] / offs.length;
  }
  const L = Math.hypot(nx, ny, nz) || 1; nx /= L; ny = Math.max(ny / L, 0.05); nz /= L; rise /= offs.length;
  const gx = -nx / ny, gz = -nz / ny, g = Math.hypot(gx, gz);
  return { slope: Math.atan(g) / DEG, rise, speed: g > 1e-3 ? rise / g : 0, dir: g > 1e-3 ? [-gx / g, 0, -gz / g] : [0, 0, 0], water: u };
}
/** The rider's balls over the board (m above the deck, radius), standing and crouched in the tube (chosen from a 1.75 m
 *  adult's proportions: ankles, knees, hips, chest, head; crouched, the knees deep and the trunk folded over them). */
export const BODY = Object.freeze({
  stand: [[0.1, 0.07], [0.48, 0.08], [0.86, 0.15], [1.22, 0.17], [1.56, 0.12]],
  crouch: [[0.1, 0.07], [0.36, 0.09], [0.55, 0.16], [0.82, 0.18], [1.06, 0.12]],
});

/** The balls standing for the rider over the board: up the deck's normal from the stance's middle (m from the tail),
 *  crouch 0 (standing) to 1 (the barrel's crouch). */
export function bodyColumn(P, { crouch = 0, at = STANCE.centre, B = null, body = null } = {}) {
  const base = add(P.pos, add(mul(P.Y, B ? B.rocker(at) + B.thicknessAt(at) : 0.08), mul(P.Z, at)));
  // (body: the rider's own, measured from the figure that is drawn: { stand, crouch }, each (and mid, at crouch midAt, if given) a list of the same parts, [m over
  // the deck, m to the board's left, m toward the nose from his weight's place, radius, name]; else the column above)
  // (body.mid, at crouch body.midAt: measured between them too, as he does not go down in a straight line)
  if (body) return body.stand.map((a0, i) => { const m = body.mid?.[i], u = m ? body.midAt : 1, low = m && crouch > u, a = low ? m : a0, b = low || !m ? body.crouch[i] : m, w = low ? (crouch - u) / (1 - u) : crouch / u, k = j => a[j] + (b[j] - a[j]) * w, q = add(base, add(add(mul(P.Y, k(0)), mul(P.X, k(1))), mul(P.Z, k(2)))); return [q[0], q[1], q[2], k(3), a[4]]; });
  return BODY.stand.map(([h, r], i) => { const [hc, rc] = BODY.crouch[i], hh = h + (hc - h) * crouch, rr = r + (rc - r) * crouch, q = add(base, mul(P.Y, hh)); return [q[0], q[1], q[2], rr]; });
}

/** Lying (prone), what of the rider must stay out of the water: his back, LYING.back over the deck (chosen: 0.2 m, a lying
 *  adult's back), from above the pelvis to the shoulders, and, paddling chest up, his head LYING.head[1] over the deck
 *  (chosen: 0.35 m); along the board from where he lies, his centre of mass (some 0.56 of the height up a standing person),
 *  by an adult 1.75 m tall's proportions (Drillis and Contini 1966: the shoulders at 0.818 of the height, the eyes at 0.936):
 *  the shoulders 0.45 m ahead of it, the head 0.65 m, the back's lowest point 0.1 m (chosen: above the pelvis). His hips
 *  and legs are in the water as a matter of course. */
export const LYING = Object.freeze({ back: 0.2, span: Object.freeze([0.1, 0.27, 0.45]), head: Object.freeze([0.65, 0.35]) });
/** The points (balls of no size, [x, y, z, 0]) standing for a lying rider over the board, the head last: `at` where he lies (m
 *  from the tail). */
export function lyingColumn(P, { at = STANCE.prone, B = null } = {}) {
  const deck = s => (B ? B.rocker(Math.min(Math.max(s, 0), B.length)) + B.thicknessAt(Math.min(Math.max(s, 0), B.length)) : 0.08);
  const pt = (s, up) => { const q = add(P.pos, add(mul(P.Y, deck(s) + up), mul(P.Z, s))); return [q[0], q[1], q[2], 0]; };
  return [...LYING.span.map(a => pt(at + a, LYING.back)), pt(at + LYING.head[0], LYING.head[1])];
}

/** How fast the face moves where a place is, along a horizontal direction (the wave's travel; m/s): for the water's surface
 *  as the zero of its distance phi(x, t), -phi_t / (grad phi . dir), phi_t by central differences over `dt` s at the place and
 *  the gradient along dir over as far either side as the face moves in half that time (a first estimate from `e` m): for a
 *  face moving at v the two differences then take the same span of its profile and their errors cancel. null where the
 *  surface hardly changes along dir (no face). */
export function faceSpeed(wave, t, p, dir, { dt = 0.1, e = 0.3 } = {}) {
  const o = { d: 0, n: [0, 1, 0], u: [0, 0, 0] }, d = (tt, s) => (wave.sample(tt, p[0] + dir[0] * s, p[1], p[2] + dir[2] * s, o), o.d);
  const phiT = (d(t + dt / 2, 0) - d(t - dt / 2, 0)) / dt;
  const speed = h => { const g = (d(t, h) - d(t, -h)) / (2 * h); return Math.abs(g) < 0.05 ? null : -phiT / g; };
  const v0 = speed(e);
  return v0 == null ? null : speed(Math.min(2, Math.max(0.05, Math.abs(v0) * dt / 2)));
}

/** Where a standing rider puts his weight (lcg, m from the tail) for the least planing drag at a load (N) and a speed through the
 *  water (m/s): Savitsky's equations (surfboard's savitsky, the wetted beam iterated as the ride does) over the stances from
 *  `from` to `to`, every `step`: { lcg, trim, drag }, or null where the hull does not plane (Savitsky's range starts at Cv 0.6). */
export function leastDragStance(Bspec, load, speed, { from = STANCE.stall, to = STANCE.prone, step = 0.02 } = {}) {
  const B = typeof Bspec === 'string' || !Bspec.halfWidth ? makeBoard(Bspec) : Bspec;
  if (speed / Math.sqrt(G * B.width * 0.85) < 0.6) return null;
  let best = null;
  for (let lcg = from; lcg <= to + 1e-9; lcg += step) {
    let b = B.width * 0.85, sv = null;
    for (let k = 0; k < 3; k++) { sv = savitsky({ load, speed, beam: b, lcg, deadrise: B.deadrise, trimMax: PLANING_TRIM_MAX }); b = B.beamOver(0, Math.min(Math.max(sv.lambda * b, 0.15), B.length * 0.9)); }
    if (!best || sv.drag < best.drag) best = { lcg: +lcg.toFixed(3), trim: sv.trim, drag: sv.drag };
  }
  return best;
}

/** The water's surface between two heights on a vertical (one in the water, one in the air), found by bisecting on the
 *  sign of the distance (to 1 mm): exact whatever the field's slope, which a solve's distance need not have at 1 (a
 *  level set rebuilt from particles may read 1.6 above its surface and 2 below), where stepping by the distance along its
 *  normal would misplace it. */
export function zeroCrossing(wave, t, x, z, yWater, yAir, o = { d: 0, n: [0, 1, 0], u: [0, 0, 0] }) {
  let a = yWater, b = yAir;
  for (let k = 0; k < 40 && Math.abs(b - a) > 1e-3; k++) { const m = 0.5 * (a + b); wave.sample(t, x, m, z, o); if (o.d < 0) a = m; else b = m; }
  return 0.5 * (a + b);
}

/** The face's steepest point across from a place (along `across`, unit [x, 0, z], within `span` m either side, every `step` m)
 *  with room over it for a crouched rider (the water's surface read upward from under the trough, then air above it for
 *  at least `room` m: by default the crouched column's head and its lean, BODY and LEAN_PAD): { y, slope (deg), at: [x, z] }, or
 *  null (the slope read across its open neighbours). Where gravity pulls a board down the face hardest (g sin(slope)), a
 *  surfer trims high in a tube. With `near` (m along `across` from p): of the face's steep points (the slope's local
 *  maxima with room), the one nearest there, as a surfer holding a line on the face holds it on the same steep part of it
 *  rather than jumping to another that has just become a little steeper; the steepest of all where there is none. The
 *  point's place across from p (m) is returned as s. With `covered`, only points with the lip over them count (the
 *  surface met again going up, past the room, within the wave's height and 3 m: the tube's face, not the crest's top or
 *  the wave's back, where there is air over the surface too). */
export function steepestFace(wave, t, p, { across, base, height, room = BODY.crouch[4][0] + BODY.crouch[4][1] + LEAN_PAD, span = 6, step = 0.5, dy = 0.1, near = null, covered = false }) {
  const o = { d: 0, n: [0, 1, 0], u: [0, 0, 0] }, pts = [];
  for (let s = -span; s <= span + 1e-9; s += step) {
    const x = p[0] + across[0] * s, z = p[2] + across[2] * s;
    let top = null;
    for (let y = base - 3; y < base + height + 3; y += dy) { wave.sample(t, x, y, z, o); if (o.d > 0) { top = zeroCrossing(wave, t, x, z, y - dy, y, o); break; } }
    if (top == null) { pts.push(null); continue; }
    let gap = 0; for (let y = top + dy; y < top + room + dy; y += dy) { wave.sample(t, x, y, z, o); if (o.d < 0) break; gap = y - top; }
    let over = !covered; if (covered && gap >= room - dy) for (let y = top + room; y < base + height + 3; y += dy) { wave.sample(t, x, y, z, o); if (o.d < 0) { over = true; break; } }
    pts.push({ x, z, top, roomy: gap >= room - dy && over, s });
  }
  let best = null; const sl = pts.map(() => null);
  for (let i = 1; i < pts.length - 1; i++) {
    // (the slope read between open points either side too: next to a lip closed down on the face, the first air from
    // below is over the lip, not the face)
    const a = pts[i - 1], b = pts[i + 1], q = pts[i]; if (!a?.roomy || !b?.roomy || !q?.roomy) continue;
    const slope = Math.atan2(Math.abs(b.top - a.top), 2 * step) / DEG;
    sl[i] = { y: q.top, slope, at: [q.x, q.z], s: q.s };
    if (!best || slope > best.slope) best = sl[i];
  }
  if (near == null || !best) return best;
  // (near: the local maxima of the slope, each at least as steep as the open points beside it, the nearest to `near`)
  let pick = null;
  for (let i = 0; i < sl.length; i++) {
    const q = sl[i]; if (!q || (sl[i - 1] && sl[i - 1].slope > q.slope) || (sl[i + 1] && sl[i + 1].slope > q.slope)) continue;
    if (!pick || Math.abs(q.s - near) < Math.abs(pick.s - near)) pick = q;
  }
  return pick ?? best;
}

// ---- a kinematic stand-in for a peeling, plunging wave (see the header)

export function peelingWave({ height: H = 4, depth: D = 3, peel = 50, heading = [0, 1], origin = [0, 0, 0], tube = 12, throwBy = 0.6, t0 = 0, foam = 0.6, g = G } = {}) {
  const k = unit([heading[0], 0, heading[1]]), al = [k[2], 0, -k[0]];   // along the crest: the onshore direction turned right
  const c = Math.sqrt(g * (D + H)), Vp = c / Math.tan(peel * DEG);
  // The cross-section in (zeta across from the crest, y up) at phase phi along the crest (< 0 the shoulder ahead of the
  // curl, 0..1 the barrel, > 1 closed behind it): the back a Gaussian; the face concave from the crest down to its toe,
  // y = H (1 - zeta / toe)^p, steepening toward the curl (p 1.6 -> 3, the toe 1.8 H -> H); the lip an elliptical arc
  // from the crest's top thrown forward (semi-axes 0.8 H across, 0.45 H up, its centre 0.55 H up) by Th up to 150 degrees,
  // where it lands on the lower face; behind the barrel the whitewater fills it (a mound over the pocket by 1 + foam).
  const ax = 0.8 * H, ay = 0.45 * H, yc = 0.55 * H, e0 = 0.12 * H, wb = 1.8 * H;
  const shape = phi => {
    const st = smoothstep(-3, 0, phi);
    return { p: 1.6 + 1.4 * st, toe: H * (1.8 - 0.8 * st), Th: 150 * DEG * smoothstep(0, throwBy, phi) ** 0.8, fill: smoothstep(1, 1 + foam, phi) };
  };
  const eta = (z, S) => {
    if (z <= 0) return H * Math.exp(-((z / wb) ** 2));
    const u = Math.min(z / S.toe, 1), f = H * (1 - u) ** S.p, trough = -0.1 * H * smoothstep(0.6 * S.toe, 1.4 * S.toe, z) * Math.exp(-(((z - 1.4 * S.toe) / S.toe) ** 2));
    return f + trough;
  };
  const sdf2 = (z, y, phi) => {
    const S = shape(phi), sl = (eta(z + 1e-3, S) - eta(z - 1e-3, S)) / 2e-3;
    let d = (y - eta(z, S)) / Math.sqrt(1 + sl * sl);
    // the whitewater filling the closed barrel
    if (S.fill > 0) { const m = S.fill * (0.75 * H) * Math.exp(-(((z - 0.4 * H) / (0.7 * H)) ** 2)); d = Math.min(d, y - m); }
    if (S.Th > 1e-3) {
      const qz = z / ax, qy = (y - yc) / ay, r = Math.hypot(qz, qy), ang = Math.atan2(qy, qz), from = Math.PI / 2, to = from - S.Th;
      const rad = (ax * ay) / Math.hypot(ay * Math.cos(ang), ax * Math.sin(ang)), e = e0 * (1 - 0.5 * clamp(phi, 0, 1));
      let dl;
      if (ang <= from && ang >= to) dl = Math.abs(r - 1) * rad - e / 2;
      else { const tip = [ax * Math.cos(to), yc + ay * Math.sin(to)]; dl = Math.min(Math.hypot(z - tip[0], y - tip[1]), Math.hypot(z, y - H)) - e / 2; }
      d = Math.min(d, dl);
    }
    return d;
  };
  const local = (t, x, y, z) => {
    const r = [x - origin[0], y - origin[1], z - origin[2]], tt = t - t0;
    return { a: dot(r, al) - Vp * tt, zeta: dot(r, k) - c * tt, y: r[1] };
  };
  const sampleD = (t, x, y, z) => { const L = local(t, x, y, z); return sdf2(L.zeta, L.y, -L.a / tube); };
  const wave = {
    kind: 'peeling', celerity: c, peelSpeed: Vp, along: al, onshore: k, origin: origin.slice(), t0, height: H,
    /** The signed distance alone (m, + in air). */
    distance: sampleD,
    sample(t, x, y, z, out) {
      out = out ?? { d: 0, n: [0, 1, 0], u: [0, 0, 0] };
      const h = 0.01, d = sampleD(t, x, y, z);
      const n = unit([sampleD(t, x + h, y, z) - sampleD(t, x - h, y, z), sampleD(t, x, y + h, z) - sampleD(t, x, y - h, z), sampleD(t, x, y, z + h) - sampleD(t, x, y, z - h)]);
      out.d = d; out.n[0] = n[0]; out.n[1] = n[1]; out.n[2] = n[2];
      // the water at the surface: forward with the wave as it rises (to 0.9 c at the crest, chosen), and through the surface
      // at the surface's own speed (the kinematic condition)
      const s = 0.9 * clamp((y - origin[1]) / H, 0, 1.1), kn = dot(k, n), beta = c * kn * (1 - s);
      out.u[0] = c * s * k[0] + beta * n[0]; out.u[1] = beta * n[1]; out.u[2] = c * s * k[2] + beta * n[2];
      return out;
    },
  };
  // the pocket: the curl (the face's foot where the lip starts to pitch), the crest there, and the air pocket between the
  // face and the lip: its middle (half way from the face to the lip's inside at the lip centre's height) and size
  wave.pocket = t => {
    const tt = t - t0, base = add(origin, add(mul(al, Vp * tt), mul(k, c * tt)));
    const at = (a, zeta, y) => add(base, add(mul(al, a), add(mul(k, zeta), [0, y, 0])));
    const axis = [], size = [];
    for (let i = 0; i <= 24; i++) {
      const phi = 1.0 - 0.9 * i / 24, S = shape(phi);
      if (S.Th < 95 * DEG || S.fill > 0.3) continue;                    // the lip not yet over (or filled in): no pocket
      const face = S.toe * (1 - (yc / H) ** (1 / S.p)), inner = ax - e0 / 2, top = yc + ay - e0 / 2, bottom = H * (1 - Math.min(inner, S.toe) / S.toe) ** S.p;
      axis.push(at(-phi * tube, (face + inner) / 2, (top + Math.max(bottom, 0.12 * H)) / 2)); size.push([inner - face, top - Math.max(bottom, 0.12 * H)]);
    }
    const S0 = shape(0);
    return {
      along: al, onshore: k, curl: at(0, S0.toe * 0.6, 0), crest: at(0, 0, H), height: H, base: -0.1 * H, peel: Vp, celerity: c,
      tube: axis.length ? { open: true, axis, size, mouth: { c: axis[axis.length - 1], n: al, w: size[size.length - 1][0], h: size[size.length - 1][1] } } : null,
    };
  };
  return wave;
}

// ---- the pocket from a barrel bake's tube.json

/** The pocket (see the header) from a barrel bake's tube record (tube.json: { along, onshore, frames: [{ t, open, axis,
 *  size, mouth: { c, n, w, h } | null, lip, peel: [x, z] | null, sections }] }) and what the wave event says of it
 *  ({ celerity (m/s, onshore), height (m, crest over trough), base (m, the trough's height) }). Between frames: the mouth
 *  (the curl's reference: where the covered pocket opens) linear in time, the pocket's axis and sizes from the nearer frame;
 *  the peel speed from the mouth's own advance along the crest between frames (steadier than a fitted peel point). Before
 *  the first open frame, the first open frame's mouth carried back at that speed; after the last, carried on. celerity,
 *  height and base may each be a function of time (a wave whose trough rises or whose height grows as it breaks). */
export function tubePocket(tube, { celerity = 9, height = 5, base = -0.5 } = {}) {
  const at = (v, t) => (typeof v === 'function' ? v(t) : v);
  const along = unit(tube.along), onshore = unit(tube.onshore), F = tube.frames.filter(f => f.open && f.mouth);
  if (!F.length) throw new Error('tubePocket: no frame with an open pocket and a mouth');
  const aOf = p => dot(p, along);
  const speeds = F.slice(1).map((f, i) => (aOf(f.mouth.c) - aOf(F[i].mouth.c)) / Math.max(f.t - F[i].t, 1e-6));
  const peelOf = k => (speeds.length ? speeds[Math.max(0, Math.min(speeds.length - 1, k))] : 0);
  return t => {
    let k = 0; while (k < F.length - 2 && F[k + 1].t <= t) k++;
    const a = F[k], b = F[Math.min(k + 1, F.length - 1)];
    let mouth, near, peel;
    if (t <= F[0].t) { peel = peelOf(0); mouth = add(F[0].mouth.c, mul(along, peel * (t - F[0].t))); near = F[0]; }
    else if (t >= F[F.length - 1].t) { peel = peelOf(speeds.length - 1); mouth = add(F[F.length - 1].mouth.c, mul(along, peel * (t - F[F.length - 1].t))); near = F[F.length - 1]; }
    else { const w = (t - a.t) / Math.max(b.t - a.t, 1e-6); mouth = add(a.mouth.c, mul(sub(b.mouth.c, a.mouth.c), w)); near = w < 0.5 ? a : b; peel = peelOf(k); }
    const shift = sub(mouth, near.mouth.c);   // the nearer frame's pocket carried with the mouth to this moment
    const axis = (near.axis ?? []).map(p => add(p, shift)), size = (near.size ?? []).map(s => s.slice());
    const H = at(height, t), base0 = at(base, t), curl = [mouth[0], base0, mouth[2]];
    return { along, onshore, curl, crest: add(curl, [0, H, 0]), height: H, base: base0, peel, celerity: at(celerity, t),
      tube: axis.length ? { open: true, axis, size, mouth: { ...near.mouth, c: mouth } } : null };
  };
}

/** The pocket (see the header) of a wave with no barrel bake, from its event: where it breaks along the crest over time
 *  (peel: [[x, z, t], ...], at least one point), the crest's direction there (along: unit [x, 0, z], the way it peels),
 *  the onshore way (onshore), its height (crest over trough, m) and its crest's height (m), its celerity (m/s). The curl
 *  moves between the peel points, before and after them at the speed of the nearest pair (or `peel`, m/s, with a single
 *  point); no tube. */
export function eventPocket({ peel, along, onshore, height, crest, celerity, peelSpeed = null }) {
  const al = unit(along), on = unit(onshore), P = peel.slice().sort((a, b) => a[2] - b[2]);
  const speedOf = k => (P.length > 1 ? Math.hypot(P[k + 1][0] - P[k][0], P[k + 1][1] - P[k][1]) / Math.max(P[k + 1][2] - P[k][2], 1e-6) : peelSpeed ?? 0);
  const base = crest - height;
  return t => {
    let x, z, sp;
    if (P.length === 1 || t <= P[0][2]) { sp = speedOf(0); x = P[0][0] + al[0] * sp * (t - P[0][2]); z = P[0][1] + al[2] * sp * (t - P[0][2]); }
    else if (t >= P[P.length - 1][2]) { const L = P[P.length - 1]; sp = speedOf(P.length - 2); x = L[0] + al[0] * sp * (t - L[2]); z = L[1] + al[2] * sp * (t - L[2]); }
    else { let k = 0; while (P[k + 1][2] < t) k++; const w = (t - P[k][2]) / Math.max(P[k + 1][2] - P[k][2], 1e-6); x = P[k][0] + (P[k + 1][0] - P[k][0]) * w; z = P[k][1] + (P[k + 1][1] - P[k][1]) * w; sp = speedOf(k); }
    const curl = [x, base, z];
    return { along: al, onshore: on, curl, crest: [x, crest, z], height, base, peel: sp, celerity, tube: null };
  };
}

// ---- a duck-dive: the board pushed under a wave by its rider

/** The board's track through a duck-dive, from where a ride is now (lying, paddling): over `dur` seconds (1.8, chosen: a
 *  duck-dive takes one and a half to two) the nose pushed down to `pitch` degrees and under, the tail driven after it until
 *  the deck lies `depth` metres under the water's surface above it (0.75 m, chosen: under the whitewater's churn), held
 *  while the wave passes over, then nose up and rising behind it. Scripted against the water as it is (the surface above
 *  the board read each step), not planed: the board drifts on with what way it had, slowed by the water (a rate of 1.2 a
 *  second, chosen), and with the water's own motion there. Returns frames as planRide's ({ t, p, v, pose, phase:
 *  'duck-dive', u, mode: 'prone' }), and leaves the ride where it came up. */
export function duckDive(R, { dur = 1.8, depth = 0.75, pitch = 32, dt = 1 / 240 } = {}) {
  const wave = R.wave, S = R.state, B = R.board, t0 = S.t, frames = [], smp = { d: 0, n: [0, 1, 0], u: [0, 0, 0] }, P0 = R.pose();
  const h = unit([S.h[0], 0, S.h[2]]), ns = (S.nShown ?? S.n).slice(), nsV = [0, 0, 0];
  // (the board starts and ends as deep as it floats lying: its draft under the load's point)
  const float0 = R.drafts?.prone ?? 0.035;
  let p = S.p.slice(), v = [S.v[0], 0, S.v[2]];
  // the surface's height above a point (from its signed distance along the vertical, step by step until
  // there: a field may give a distance no longer than some bound (the drawn water's 0.6 m), and a wave be metres up)
  const surfaceAbove = (t, q) => { let y = q[1]; for (let k = 0; k < 24; k++) { wave.sample(t, q[0], y, q[2], smp); y -= smp.d / Math.max(smp.n[1], 0.3); if (k >= 2 && Math.abs(smp.d) < 0.02) break; } return y; };
  // (the hardest the water turns the two of them, rad/s^2)
  const L0 = lyingTurn(B, S.mass ?? R.mass - B.mass), least = Math.min(L0.most.pitch / L0.inertia.pitch, L0.most.roll / L0.inertia.roll);
  // how the board is turned and placed at a share u of the dive, its load's point at q and the water's slope there ns
  const mj = (a, b, x) => smoother((x - a) / (b - a)), at = B.length * 0.45, deep = u => mj(0.12, 0.5, u) * (1 - mj(0.72, 1, u));
  const laid = (u, q) => {
    // how deep the deck is pushed and its pitch (nose down + into it, level under, nose up - rising and settling onto the
    // water over the last sixth, some 0.3 s), each change a minimum-jerk one (its acceleration starting and ending at nought)
    const down = deep(u), nose = mj(0.1, 0.32, u) * (1 - mj(0.38, 0.55, u)) - 0.6 * mj(0.66, 0.8, u) * (1 - mj(0.84, 1, u));
    // the board lies on the water's slope at the surface and level at the dive's deepest
    const Yb = unit(add(mul([0, 1, 0], down), mul(unit(ns), 1 - down))), Zb = unit(sub(h, mul(Yb, dot(h, Yb)))), X = [Yb[1] * Zb[2] - Yb[2] * Zb[1], Yb[2] * Zb[0] - Yb[0] * Zb[2], Yb[0] * Zb[1] - Yb[1] * Zb[0]];
    const a = -pitch * DEG * nose, Z = add(mul(Zb, Math.cos(a)), mul(Yb, Math.sin(a))), Y = sub(mul(Yb, Math.cos(a)), mul(Zb, Math.sin(a)));
    // (the board's origin is its tail at the bottom's lowest point: the load's point, a little behind the middle, at q)
    return { pos: [q[0] - Z[0] * at - Y[0] * B.rocker(at), q[1] - Z[1] * at - Y[1] * B.rocker(at), q[2] - Z[2] * at - Y[2] * B.rocker(at)], quat: qnorm(qbasis(X, Y, Z)) };
  };
  p[1] = surfaceAbove(t0, [p[0], p[1] + 1, p[2]]) - float0;
  const D0 = laid(0, p), E0 = moving(R);
  // (his own rise, and where the dive would have him: he is there while the water over him rises and falls no faster than he can
  // follow; when a lip comes over, he stays under it and comes up through it)
  let rise = S.v[1], goal = p[1];
  const read = readKnown(wave);
  // (and he is up only once he is at the surface: a lip's water over him makes it longer, DUCK_LONGEST at most)
  for (let t = t0; t < t0 + dur - 1e-9 || (goal - p[1] > 0.05 && t < t0 + dur + DUCK_LONGEST); t += dt) {
    const u = Math.min((t + dt - t0) / dur, 1);
    read(t, p[0], p[1], p[2], smp);   // (under the water a recorded wave may not hold its velocity: then the last it did)
    const uy = smp.u[1];
    const k = Math.exp(-1.2 * dt);
    v = [smp.u[0] + (v[0] - smp.u[0]) * k, 0, smp.u[2] + (v[2] - smp.u[2]) * k];
    p = [p[0] + v[0] * dt, p[1], p[2] + v[2] * dt];
    const was = goal, most = x => clamp(x, uy - DUCK_RISE, uy + DUCK_RISE); goal = surfaceAbove(t + dt, [p[0], p[1] + 1, p[2]]) - float0 - depth * deep(u);
    rise += (most(most((goal - was) / dt) + (goal - p[1]) / DUCK_FOLLOW) - rise) * (1 - Math.exp(-dt / DUCK_FOLLOW * 2));
    p[1] += rise * dt;
    // the water's slope at the surface over the board (followed as the ride follows it under a lying rider, over
    // PRONE_NORMAL_T)
    // (no harder than the water turns him and the board: under an overturning face the slope swings round in a moment)
    const an = [0, 1, 2].map(k => -(ns[k] - smp.n[k]) / PRONE_NORMAL_T ** 2 - 2 * nsV[k] / PRONE_NORMAL_T), held = Math.min(1, least / Math.max(Math.hypot(...an), 1e-9));
    for (let k = 0; k < 3; k++) { nsV[k] += an[k] * held * dt; ns[k] += nsV[k] * dt; }
    frames.push({ t: t + dt, p: p.slice(), v: v.slice(), h, n: [0, 1, 0], roll: 0, trim: 0, load: 0, speed: Math.hypot(v[0], v[2]), lcg: STANCE.prone, curvature: 0, stall: 0, mode: 'prone', phase: 'duck-dive', u, airborne: false, crouch: 0, water: smp.u.slice(), pose: laid(u, p) });
  }
  // back on the surface: the ride carries on from here, lying on the water's own slope (its normal averaged along the board,
  // as the ride feels it)
  const nb = [0, 0, 0], t1 = frames[frames.length - 1].t;
  for (const off of [-0.45, 0, 0.45]) { const q = [p[0] + h[0] * off * B.length, p[1], p[2] + h[2] * off * B.length]; wave.sample(t1, q[0], surfaceAbove(t1, [q[0], p[1] + 1, q[2]]), q[2], smp); for (let k = 0; k < 3; k++) nb[k] += smp.n[k]; }
  const up = unit(nb);
  // (his way laid on that slope, still pointing where it did: a level one would be turned as the ride drops it square onto a slope across it)
  const hs = unit([h[0], -(up[0] * h[0] + up[2] * h[2]) / Math.max(up[1], 0.2), h[2]]);
  // (and carried with the surface as it rises and falls there: across it he moves as its water does)
  const y1 = surfaceAbove(t1, [p[0], p[1] + 1, p[2]]); wave.sample(t1, p[0], y1, p[2], smp);
  const vs = [v[0], smp.u[1] + ((smp.u[0] - v[0]) * smp.n[0] + (smp.u[2] - v[2]) * smp.n[2]) / Math.max(smp.n[1], 0.2), v[2]];
  Object.assign(S, { t: t1, p: [p[0], y1, p[2]], v: vs, h: hs, yawRate: 0, mode: 'prone', n: up.slice(), nShown: up.slice(), nShownV: [0, 0, 0], nF: up.slice(), nFV: [0, 0, 0], sitUp: null, roll: 0, trim: 1.5, trimShown: 1.5, trimShownV: 0 });
  R.layDown();
  // the board goes from how it lay and moved going in to the dive's own way over DUCK_EASE at the start, and into how it
  // lies and moves on the water coming out over DUCK_EASE at the end: what lies between them, in place and turn, and
  // between their speeds is eased off (minimum jerk), so neither its place nor its turning steps
  // (or as long as it takes: he and the board turn no faster than the water's largest moment turns their inertia (lyingTurn),
  // through the angle between them, 5.77 angle / T^2 at its hardest, and out of the rate between them, 3.94 rate / T,
  // about whichever axis is the slower)
  const P1 = R.pose(), E1 = moving(R), last = frames.length - 1;
  const raw = frames.map(f => f.pose), turn = (a, b) => qlog(qnorm(qmul(b, qconj(a)))), per = (a, b) => ({ v: mul(sub(b.pos, a.pos), 1 / dt), w: mul(turn(a.quat, b.quat), 1 / dt) });
  const V0 = per(D0, raw[0]), V1 = per(raw[last - 1], raw[last]), gap = (P, E, D, V) => ({ pos: sub(P.pos, D.pos), v: sub(E.v, V.v), turn: turn(D.quat, P.quat), w: sub(E.w, V.w) });
  const G0 = gap(P0, E0, D0, V0), G1 = gap(P1, E1, raw[last], V1);
  const time = (g, left) => { const w = 3.94 * Math.hypot(...g.w); let T = DUCK_EASE; for (let k = 0; k < 8; k++) T = clamp((w + Math.sqrt(w * w + 4 * least * 5.77 * Math.max(left(T), Math.hypot(...g.turn)))) / (2 * least), DUCK_EASE, dur * 0.3); return T; };
  const Tin = time(G0, T => qangle(P0.quat, raw[Math.min(last, Math.round(T / dt))].quat)), Tout = time(G1, T => qangle(P1.quat, raw[Math.max(0, last - Math.round(T / dt))].quat));
  // (a rate's share at x, 0..1: starting at that rate, with neither speed nor acceleration left at 1)
  const run = x => (x >= 1 ? 0 : x - 6 * x ** 3 + 8 * x ** 4 - 3 * x ** 5);
  frames.forEach((f, i) => {
    let { pos, quat: q } = raw[i];
    for (const [g, x, T] of [[G0, (f.t - t0) / Tin, Tin], [G1, (t1 - f.t) / Tout, -Tout]]) {
      if (x >= 1) continue;
      const c = 1 - smoother(x), r = T * run(x);
      pos = add(pos, add(mul(g.pos, c), mul(g.v, r))); q = qmul(qexp(add(mul(g.turn, c), mul(g.w, r))), q);
    }
    q = qnorm(q); f.pose = { pos, quat: q, X: qrot(q, [1, 0, 0]), Y: qrot(q, [0, 1, 0]), Z: qrot(q, [0, 0, 1]) };
  });
  return frames;
}
// how a ride's board moves now: its origin's velocity (m/s) and its turning (rad/s about a world vector), from its followed
// slope's, way's and trim's own rates (its pose now and a moment on)
function moving(R, e = 1e-4) {
  const S = R.state, was = { ...S }, a = R.pose(), n = S.nShown ?? S.n;
  const on = { p: add(S.p, mul(S.v, e)), h: S.onWater ? qrot(qaxis(n, (S.yawRate ?? 0) * e), S.h) : S.h, trimShown: S.trimShown + (S.trimShownV ?? 0) * e, lambdaShown: S.lambdaShown + (S.lambdaShownV ?? 0) * e };
  if (S.nShown) on.nShown = unit(add(S.nShown, mul(S.nShownV ?? [0, 0, 0], e)));
  Object.assign(S, on); const b = R.pose(); Object.assign(S, was);
  return { v: mul(sub(b.pos, a.pos), 1 / e), w: mul(qlog(qnorm(qmul(b.quat, qconj(a.quat)))), 1 / e) };
}
/** The least time a duck-dive's board eases from the way it lay into the dive, and out of it onto the water (s, chosen: a
 *  quarter of a second, the time a surfer takes to grab the rails and push). */
export const DUCK_EASE = 0.25;
/** The fastest a duck-diving surfer goes up or down through the water round him (m/s, chosen: a little over the 2 m/s the dive's own push takes at
 *  its hardest), over how long he follows it (s, chosen), and the longest a dive goes on past its `dur` while there is still
 *  water over him (s, chosen: held under by a lip). */
export const DUCK_RISE = 2.5, DUCK_FOLLOW = 0.1, DUCK_LONGEST = 2;

// ---- the plan

/** Over how long the board's speed down the face must rise for it to count as sliding down it (s, chosen: a tenth of a
 *  second, a few of the ride's steps, longer than the water's flicker). */
export const ACCEL_DT = 0.1;
/** Over how long the surface water under him is followed to read its acceleration for the take-off's force requirement
 *  (s, chosen: a twentieth of a second, under a 30 fps field's frame and a half). */
export const KK_DT = 0.05;
/** The least slope (deg, chosen) the board's water may have and count as the wave's face (less is the flat ahead of it). */
const FACE_MIN = 10;
/** The weight of the horizon's end speed along the crest against the curl's (per (m/s)^2, chosen). */
const TERM = 4;
/** Ahead of the aim along the crest costs this share of being as far behind it (chosen: a surfer waits for the curl). */
const AHEAD = 0.3;
/** How much slower than the curl along the crest (m/s, chosen) a surfer settles back into the tube: stalling on the face
 *  (the hand, the weight back), not leaving it. */
export const STALL_DV = 3;
/** The planner's margin round the chest and the head (m, chosen): the body leans toward the face in the tube and the arms
 *  reach out of the column the balls stand for. */
export const LEAN_PAD = 0.05;
/** A tracked tube aim (the tube's highLine: 'tracked'): the height it aims the board at, followed in time with this time
 *  constant (s) rather than read afresh at each replan: a person's closed-loop steering delay, about 0.2 s in models of
 *  routine driving (Ploechl and Edelmann 2007, as Markkula 2014 sums them up: continuous steering limited by a constant
 *  neuromuscular delay of about 0.2 s); the delay taken as the follower's time constant (chosen). */
export const HIGH_TAU = 0.2;
/** The scale (m) a tracked tube aim's height is held to: the body's own, the crouched column's widest ball (BODY: its
 *  hips and chest); within it the cost of a height error grows as its square, beyond it linearly. */
export const HOLD = 0.18;
/** The tracked aim's height weight: an error of HOLD costs what an error of 0.5 m cost the untracked aim (its weight 2 at
 *  its own scale, 0.5 m, chosen), so the same cost is reached at the body's own scale. */
export const HOLD_W = 2 * (0.5 / HOLD) ** 2;
const RIDING = new Set(['drop', 'turn', 'pocket', 'tube', 'exit', 'kickout', 'ride']);
/** The hardest landing he stands (rider.landing: true): the speed taken from him in one blow, m/s. People have been measured
 *  landing on their feet from up to 1.28 m, at up to 11 times their weight (McNitt-Gray 1991, as Frontiers in Sports and
 *  Active Living 2024, doi:10.3389/fspor.2024.1419783, gives it; the original not seen): arriving at sqrt(2 g h) = 5.0 m/s.
 *  Stopped harder, his legs give and he falls. */
export const LANDING_MOST = Math.sqrt(2 * G * 1.28);
/** The longest a paddler sprints before he must ease to his endurance pace (s): the 10 s over which a sprinting surfer's
 *  tethered pull and his sprint speed were measured (Borgonovo-Santos, Zacca, Fernandes and Vilas-Boas 2021; Nessler et al.
 *  2019: 15 m, some 9 s); a station kept longer than that is kept at the endurance pace (PADDLE.sustainEffort). */
export const SPRINT_MAX = 10;

/** planRide's options checked by name, its rider's and its phases' too: one it does not know throws. Returns o. */
export function checkPlan(o) {
  known(o, ['board', 'wave', 'pocket', 'start', 'phases', 'rider', 'dt', 'replan', 'horizon', 'predict', 'wind', 'trace', 'onPaddle', 'stop', 'durAhead', 'highLineAt', 'onRide', 'clearFrom'], 'planRide');
  known(o.rider, ['mass', 'suit', 'heave', 'continuous', 'inertia', 'body', 'landing'], 'planRide rider');
  const kinds = ['station', 'paddle', 'popup', 'drop', 'turn', 'pocket', 'tube', 'exit', 'kickout', 'ride', 'fall'];
  for (const ph of o.phases ?? []) {
    if (!kinds.includes(ph.kind)) throw new Error(`planRide: no phase '${ph.kind}' (it knows ${kinds.join(', ')})`);
    known(ph, ['kind', 't1', 'dur', 'until', 'after', 'c', 'angle', 'at', 'lead', 'high', 'depth', 'fit', 'enterAt', 'skipAlong', 'trimFor', 'highLine', 'behind', 'keepClear', 'boost'], `planRide phase '${ph.kind}'`);
  }
  return o;
}

export function planRide({ board: Bspec = 'shortboard', wave, pocket = wave.pocket, start, phases, rider = {}, dt = 1 / 240, replan = 0.1, horizon = 1.0, predict = 1 / 60, wind = [0, 0, 0], trace = null, onPaddle = null, stop = null, durAhead = false, highLineAt = 'first', onRide = null, clearFrom = null }) {
  const B = typeof Bspec === 'string' || !Bspec.halfWidth ? makeBoard(Bspec) : Bspec;
  if (!phases?.length) throw new Error('planRide: no phases');
  const t0 = start.t ?? 0, t1 = phases[phases.length - 1].t1 ?? Infinity;
  if (!Number.isFinite(t1)) throw new Error('planRide: the last phase needs an end time t1');
  const R = createRide(B, wave, { t: t0, p: start.p, v: start.v, heading: start.heading, mass: rider.mass ?? 75, suit: rider.suit ?? null, heave: !!rider.heave, mode: 'prone', lcg: STANCE.prone, wind, ...(rider.continuous ? { continuous: true } : {}), ...(rider.inertia ? { inertia: true } : {}), ...(start.attitude ? { attitude: start.attitude, asIs: true } : {}) });   // (attitude: how the board lay as the ride before left it, createRide's: it goes on from its place too, not put down on the water)
  // (onRide(ride): the ride the plan goes on, handed out before its first step, for whoever drives it to act on it at a moment (a recorded sea that
  // starts again at a cut, and he with it); the looks ahead are clones without it)
  onRide?.(R);
  // the phases run in order: each ends at its own t1 (an absolute time), after dur seconds, or (paddle) once the wave has
  // taken the board and `after` seconds more; the phase in force is held in `cur`
  let cur = 0, curStart = t0;
  const PH = phases.map(p => ({ ...p }));
  // (clipped in the tube, the lip on him: no more line; the phases give way to a fall, the ride carried by the water)
  let clipped = null, entered = null;
  const landing = rider.landing ? (rider.landing === true ? LANDING_MOST : rider.landing) : Infinity;
  // (a tube with highLine: 'tracked': its aim's height followed in time, { y, t, raw }: see HIGH_TAU)
  let aimTrack = null, frameAim = null;
  // (a gated tube's entry: the pocket where he is along it, from the tube record (its section's width and height there)
  // and from the field (air over where he is for the crouch's height), larger than his crouched body with its pads: as tall
  // as the crouched column's head and its lean (BODY, LEAN_PAD), as wide as its widest ball and its lean either side)
  const own = rider.body ?? null, ROOM = own ? Math.max(...own.crouch.map(b => b[0] + b[3])) + LEAN_PAD : BODY.crouch[4][0] + BODY.crouch[4][1] + LEAN_PAD, WIDE = own ? Math.max(...own.crouch.map(b => b[1] + b[3])) - Math.min(...own.crouch.map(b => b[1] - b[3])) + 2 * LEAN_PAD : 2 * Math.max(...BODY.crouch.map(b => b[1])) + 2 * LEAN_PAD, fitSmp = { d: 0, n: [0, 1, 0], u: [0, 0, 0] };
  const fits = (t, p) => {
    const K = pocket(t), T = K.tube; if (!T?.axis?.length) return false;
    const here = dot(sub(p, K.curl), K.along); let best = 0, bd = Infinity;
    T.axis.forEach((q, i) => { const e = Math.abs(dot(sub(q, K.curl), K.along) - here); if (e < bd) { bd = e; best = i; } });
    const [w, h] = T.size[best]; if (!(w >= WIDE && h >= ROOM)) return false;
    for (let y = 0.1; y < ROOM; y += 0.1) { wave.sample(t, p[0], p[1] + y, p[2], fitSmp); if (fitSmp.d < 0) return false; }
    return true;
  };
  const FALL = { kind: 'fall' };
  // the angle (deg) between the board's heading and the way the wave peels, across the water
  const alongAngle = t => { const K = pocket(t), h = R.state.h, l = Math.hypot(h[0], h[2]) || 1; return Math.acos(clamp((h[0] * K.along[0] + h[2] * K.along[2]) / l, -1, 1)) / DEG; };
  const phaseAt = t => {
    if (clipped != null) return FALL;
    for (;;) {
      const p = PH[cur]; if (cur === PH.length - 1) return p;
      // (paddling ends, and the pop-up starts, once the wave has taken the board, `after` seconds have gone since, and the board planes)
      const taken = caught != null && t >= caught + (p.after ?? 0);
      // (a turn with skipAlong (deg): skipped when it begins with the board already pointing down the line, its heading within
      // that of the way the wave peels: a take-off angled down the line sets its line without a full bottom turn)
      const skip = p.kind === 'turn' && p.skipAlong != null && t === curStart && alongAngle(t) <= p.skipAlong;
      if (skip) events.push({ kind: 'turn-skipped', t, at: R.state.p.slice() });
      const done = skip || (p.t1 != null ? t >= p.t1 : p.dur != null ? t >= curStart + p.dur : p.until === 'caught' ? taken && (R.state.cv ?? 0) >= CV_PLANE[1] : p.until === 'planing' || p.until === 'waveframe' || p.until === 'kk' ? taken : false);
      if (!done) return p;
      cur++; curStart = t;
    }
  };
  // in a rollout the phase is what it would be then (the next phase's aims count once its start time passes: at the t1 of the one
  // before it, with durAhead at its dur after it began too; one that waits for the wave goes on)
  const phaseFor = t => { let from = curStart; for (let i = cur; i < PH.length; i++) { const p = PH[i], end = p.t1 ?? (durAhead && p.dur != null ? from + p.dur : Infinity); if (t < end) return p; from = Math.max(from, end); } return PH[PH.length - 1]; };
  const frames = [], events = [];
  let stationSprint = 0, kv = 0, ctl = { curvature: 0, lcg: STANCE.prone, stall: 0, mode: 'prone', thrust: 0 }, plan = null, nextPlan = -Infinity, caught = null, popT = null, lastKind = null, sprintT = null;
  const alongLog = [], kkSmp = { d: 0, n: [0, 1, 0], u: [0, 0, 0] };
  const smp = { d: 0, n: [0, 1, 0], u: [0, 0, 0] };
  let nowP = start.p.slice();
  // a point in the wave's frame at its curl (along the crest, onshore, up) and back
  const toLocal = (K, p) => { const r = sub(p, K.curl); return [dot(r, K.along), dot(r, K.onshore), r[1]]; };
  const toWorld = (K, l) => add(K.curl, add(mul(K.along, l[0]), add(mul(K.onshore, l[1]), [0, l[2], 0])));
  // the pose the clearances are read from (clearFrom: another than the ride's own)
  const lies = ride => (clearFrom ? clearFrom(ride) : ride.pose());
  // the deck's clearance of the water: its tail, middle and nose
  const deckClearance = ride => { const P = lies(ride); let worst = Infinity; for (const u of [0.15, 0.5, 0.85]) { const p = ride.deck(u * B.length, 0, P); wave.sample(ride.state.t, p[0], p[1], p[2], smp); worst = Math.min(worst, smp.d); } return worst; };
  // the body's clearance of the water: the knees and up (the ankles stand on the board)
  const clearanceOf = (ride, crouch) => {
    const P = lies(ride); let worst = Infinity;
    // (the chest's and the head's balls padded by LEAN_PAD: the body leans toward the face and the arms reach out of the column)
    bodyColumn(P, { crouch, B, at: ride.state.lcg, body: own }).forEach(([x, y, z, r, part], i) => { if (own ? part === 'foot' : i === 0) return; wave.sample(ride.state.t, x, y, z, smp); worst = Math.min(worst, smp.d - r - ((own ? part === 'head' || part === 'chest' : i >= 3) ? LEAN_PAD : 0)); });
    return worst;
  };
  // the standing column's clearance of the water as rideReport counts it: every ball, the ankles' too, its distance less
  // its radius (no pad)
  const columnClearance = (ride, crouch) => {
    const P = lies(ride); let worst = Infinity;
    for (const [x, y, z, r] of bodyColumn(P, { crouch, B, at: ride.state.lcg, body: own })) { wave.sample(ride.state.t, x, y, z, smp); worst = Math.min(worst, smp.d - r); }
    return worst;
  };
  // the face's steepest point across from where he is now (steepestFace), once a replan
  const steepMemo = new Map();
  // (highLineAt: 'first', as it was: read once a replan's moment, across from where he was when that moment was first asked
  // for, a rollout's moment up to a horizon ahead, so up to a horizon's travel behind where the board is then; 'place':
  // read across from where the board asking is, the cache keyed by its place as well, to the read's own step (0.5 m))
  // (peek: the cache's reading if it has one, else read now and not kept: what is recorded on a frame changes no rollout)
  const steepAt = (t, p = nowP, peek = false) => {
    const slot = Math.round(t / replan), k = highLineAt === 'place' ? `${slot}:${Math.round(p[0] / 0.5)}:${Math.round(p[2] / 0.5)}` : slot;
    if (peek && !steepMemo.has(k)) { const K = pocket(t); return steepestFace(wave, t, highLineAt === 'place' ? p : nowP, { across: K.onshore, base: K.base, height: K.height }); }
    if (!steepMemo.has(k)) {
      if (highLineAt === 'place' && steepMemo.size > 4096) for (const key of steepMemo.keys()) if (+String(key).split(':')[0] < Math.round(R.state.t / replan)) steepMemo.delete(key);
      const K = pocket(t); steepMemo.set(k, steepestFace(wave, t, highLineAt === 'place' ? p : nowP, { across: K.onshore, base: K.base, height: K.height }));
    }
    return steepMemo.get(k);
  };
  // where a phase aims at time t, in the pocket's frame: a (m along the crest from the curl: + ahead of it), y (height of the
  // board), w (weights)
  const aimOf = (ph, t, ride = null, raw = false, peek = false) => {
    const K = pocket(t), H = K.height, base = K.base;
    switch (ph.kind) {
      case 'drop': return { K, a: ph.lead ?? 4, y: base + 0.15 * H, wa: 0.3, wy: 1.5 };
      case 'turn': return { K, a: ph.lead ?? 3, y: base + 0.45 * H, wa: 0.4, wy: 1.5 };
      case 'pocket': return { K, a: ph.lead ?? 1.5, y: base + (ph.high ?? 0.55) * H, wa: 1, wy: 1.5 };
      case 'tube': {
        // (gated, ph.fit or ph.enterAt: not yet in until the pocket fits his crouch and the time has come: until then the
        // line stays high on the face just ahead of the curl, as in the pocket phase)
        if (entered == null && (ph.fit || ph.enterAt != null)) return { K, a: ph.lead ?? 1.5, y: base + (ph.high ?? 0.55) * H, wa: 1, wy: 1.5 };
        // Inside: the board on the pocket's floor where the surfer is along it (the floor: half the pocket's height down
        // from its axis, less a little, as the floor is the face curving up into the pocket's back; ahead of the pocket,
        // its mouth's), and a speed along the crest: the curl's less a stall (STALL_DV) until `depth` behind the mouth, then
        // the curl's own (the curl overtaking a surfer who stalls on the face, then holding them there)
        const T = K.tube, here = toLocal(K, ride ? ride.state.p : nowP)[0], mouthA = T?.mouth ? toLocal(K, T.mouth.c)[0] : 0, want = mouthA - (ph.depth ?? 2);
        const va = K.peel - STALL_DV * smoothstep(want - 1, want + 1, here);
        // (highLine: 'tracked': the height the rule reads at each replan of the ride itself, at that moment and across from
        // where he is then, followed with HIGH_TAU (aimTrack); the rollouts aim at the followed height, held to the body's
        // own scale (HOLD, HOLD_W))
        if (ph.highLine === 'tracked' && !raw && aimTrack) return { K, y: aimTrack.y, va, wy: HOLD_W, dy: HOLD, wv: 1, crouch: 1 };
        let y = base + 0.2 * H;
        if (T?.axis?.length) {
          let best = 0, bd = Infinity;
          T.axis.forEach((q, i) => { const e = Math.abs(dot(sub(q, K.curl), K.along) - here); if (e < bd) { bd = e; best = i; } });
          y = T.axis[best][1] - 0.42 * T.size[best][1];
        }
        // (fallen more than a metre behind where he wants to be, he trims high: on the face's steepest point across from him
        // with room over it for his crouch, where gravity pulls him down the face hardest; read once a replan, across from
        // where he was when the moment was first asked for (a rollout's moment up to a horizon ahead); raw, the tracked
        // aim's reading: at the moment itself, across from where he is now)
        // (raw, the steep part he was holding kept: the steep point nearest the last one read, carried with the pocket
        // (its place onshore of the curl), aimTrack.o)
        if (here < want - 1) {
          const near = raw && aimTrack?.o != null ? aimTrack.o - dot(sub(nowP, K.curl), K.onshore) : null;
          const f = raw ? steepestFace(wave, t, nowP, { across: K.onshore, base: K.base, height: K.height, near, covered: true }) : steepAt(t, ride ? ride.state.p : nowP, peek);
          if (f) return { K, y: f.y, va, wy: 2, wv: 1, crouch: 1, o: dot(sub([f.at[0], 0, f.at[1]], K.curl), K.onshore) };
        }
        return { K, y, va, wy: 2, wv: 1, crouch: 1 };
      }
      case 'exit': return { K, y: base + 0.3 * H, va: K.peel + (ph.boost ?? 2.5), wy: 0.6, wv: 1, crouch: 0.6 };
      case 'kickout': return { K, a: ph.lead ?? 6, y: base + 1.05 * H, wa: 0.2, wy: 1, over: true };
      default: return { K, a: ph.lead ?? 2, y: base + 0.5 * H, wa: 0.5, wy: 0.5 };
    }
  };
  // A rollout's cost at a moment: the height on the face against the aim, the place along the crest against it (ahead of
  // it costs little, as a surfer waits for the curl by stalling high on the face, behind it a lot: the lip falls there; in
  // the tube both ways, as too far ahead is out of the tube), the board on the wave's face (flat water ahead of the wave is
  // off it), in the air, slow, skidding, and the body into the water.
  const huber = (e, d) => { const a = Math.abs(e); return a <= d ? e * e : d * (2 * a - d); };
  const costOf = (ride, ph, crouch, parts = null) => {
    const t = ride.state.t, A = aimOf(ph, t, ride), S = ride.state, r = sub(S.p, A.K.curl);
    const a = dot(r, A.K.along), ey = S.p[1] - A.y, P = {};
    P.height = A.wy * huber(ey, A.dy ?? 0.5);
    if (A.a != null) { const ea = a - A.a; P.along = A.wa * huber(ea, 1) * (ea > 0 ? AHEAD : 1); }
    if (A.va != null) P.speed = A.wv * huber(dot(S.v, A.K.along) - A.va, 1);
    if (A.p) P.aim = A.wp * huber(len(sub(S.p, A.p)), 0.5);
    if (!A.over && S.onWater) { const slope = Math.acos(clamp(S.n[1], -1, 1)) / DEG; if (slope < FACE_MIN) P.flat = 10 + 3 * (FACE_MIN - slope); }
    if (S.airborne && !A.over) P.air = 40;
    if (S.speed < 4) P.slow = 3 * (4 - S.speed) ** 2;
    if (S.skid > 0) P.skid = S.skid / 100;
    const cl = clearanceOf(ride, A.crouch ?? crouch);
    if (cl < 0.04) P.body = 400 * (0.04 - cl) ** 2 + (cl < 0 ? 200 : 0);
    // the deck out of the water (the bottom planes in it; a deck under it is a board buried under a lip or a closing face)
    const dk = deckClearance(ride);
    if (dk < 0.02) P.deck = 400 * (0.02 - dk) ** 2 + (dk < -0.03 ? 200 : 0);
    // behind the curl outside a tube phase: the falling lip
    if (ph.kind !== 'tube' && a < -0.5) P.lip = 30 * (a + 0.5) ** 2;
    let c = 0; for (const [k, v] of Object.entries(P)) { c += v; if (parts) parts[k] = (parts[k] ?? 0) + v; }
    return c;
  };
  // the curvature's follower (critically damped, advanced exactly): { k, v } toward a target over h
  const kFollow = (st, to, h) => { const w = 2 / KAPPA_T, ex = Math.exp(-w * h), e0 = st.k - to, b = st.v + w * e0; return { k: to + (e0 + b * h) * ex, v: (st.v - w * b * h) * ex }; };
  let squat = 0;   // the crouch he wants, moving at the most 1.5 a second
  function search(ph) {
    let kinds = ph.kind === 'tube' || ph.kind === 'pocket' ? [0, 1] : [0], tried = [];
    const K1 = [-0.4, -0.25, -0.12, -0.05, 0, 0.05, 0.12, 0.25, 0.4], D2 = [-0.15, 0, 0.15];
    let lcgs = ph.kind === 'tube' || ph.kind === 'pocket' ? [STANCE.stall, STANCE.back, STANCE.centre, STANCE.trim] : [STANCE.back, STANCE.centre, STANCE.trim];
    // (ph.trimFor === 'drag': fallen behind where he wants to be in the tube, his weight where the hull's drag is least for his
    // load and speed through the water (leastDragStance, Savitsky's own equations), and no stall; ahead, as before)
    const K0 = pocket(R.state.t), behindNow = ph.kind === 'tube' && (() => { const T = K0.tube, here = dot(sub(R.state.p, K0.curl), K0.along), mouthA = T?.mouth ? dot(sub(T.mouth.c, K0.curl), K0.along) : 0; return here < mouthA - (ph.depth ?? 2) - 1; })();
    if (ph.trimFor === 'drag' && behindNow) { const S = R.state, best = leastDragStance(B, Math.max(Math.hypot(S.load, S.lateral ?? 0), 1), Math.max(S.speed, 1)); if (best) { lcgs = [best.lcg]; kinds = [0]; } }
    // (ph.behind === 'progress': fallen behind in the tube, no height to aim at: of the candidates whose body stays clear of
    // the water through the horizon (the rollout's own clearance, as its cost reads it: the knees and up, crouched), the one
    // that gets furthest along the crest; when none stays clear, the one whose body goes least far in)
    // ('run': the same, but by where he will be a horizon later still at the speed along the crest he leaves with: a line that
    // gets further in its second and ends stopped at the foot of the face is no further on)
    const progress = (ph.behind === 'progress' || ph.behind === 'run') && behindNow, carry = ph.behind === 'run' ? horizon : 0;
    // (a drop or a turn with keepClear: the body column's clearance of the water, every ball as rideReport counts them, a
    // constraint on its path: of the candidates, those whose column stays clear through the rest of the phases that keep
    // clear win over those whose does not, whatever their cost; when none does, the one whose column goes least far in)
    const keep = (ph.kind === 'turn' || ph.kind === 'drop') && !!ph.keepClear;
    const better = (a, b) => {
      if (!b) return true;
      if (keep) { const fa = a.least >= 0, fb = b.least >= 0; if (fa !== fb) return fa; if (!fa && a.least !== b.least) return a.least > b.least; }
      if (progress) { const fa = a.body >= 0, fb = b.body >= 0; if (fa !== fb) return fa; if (!fa) return a.body !== b.body ? a.body > b.body : a.cost < b.cost; if (a.prog !== b.prog) return a.prog > b.prog; }
      return a.cost < b.cost;
    };
    let best = null;
    for (const k1 of K1) for (const d2 of D2) for (const lcg of lcgs) for (const stall of kinds) {
      const rr = R.clone(undefined, { patch: PATCH_AHEAD }), parts = trace ? {} : null; let kap = { k: ctl.curvature, v: kv }, cost = 0, n = Math.round(horizon / predict), least = Infinity, body = Infinity;
      for (let i = 0; i < n; i++) {
        const want = i < n / 2 ? k1 : k1 + d2;
        kap = kFollow(kap, want, predict);
        rr.step(predict, { mode: 'stand', curvature: kap.k, lcg, stall, crouch: squat });
        if (keep) { const pf = phaseFor(rr.state.t); if ((pf.kind === 'turn' || pf.kind === 'drop') && pf.keepClear) least = Math.min(least, columnClearance(rr, squat)); }
        if (progress) body = Math.min(body, clearanceOf(rr, 1));
        if (i % 6 === 5) cost += costOf(rr, phaseFor(rr.state.t), stall ? 1 : 0.3, parts);
        if (rr.state.buried || rr.state.stopped > landing) { cost += 1e4; if (parts) parts.buried = 1e4; if (progress) body = Math.min(body, -1); break; }
      }
      // at the horizon's end, the speed along the crest against the curl's: a surfer slower than the peel will be overtaken
      // after the horizon even if not yet within it (in the tube, either way: faster runs out of the tube)
      if (!rr.state.buried) {
        const phE = phaseFor(rr.state.t), K = pocket(rr.state.t), va = dot(rr.state.v, K.along), A = aimOf(phE, rr.state.t, rr);
        const term = A.va != null ? (va - A.va) ** 2 : ['drop', 'turn', 'pocket', 'ride'].includes(phE.kind) ? Math.max(0, K.peel - va) ** 2 : 0;
        cost += TERM * term; if (parts) parts.term = TERM * term;
      }
      cost += 0.4 * (k1 - ctl.curvature) ** 2 + 0.5 * (lcg - ctl.lcg) ** 2 + 0.3 * stall;
      const cand = { cost, k1, d2, lcg, stall, least, ...(progress ? { body, prog: dot(sub(rr.state.p, R.state.p), K0.along) + (rr.state.buried || rr.state.stopped > landing ? 0 : carry * dot(rr.state.v, K0.along)) } : {}) };
      if (better(cand, best)) best = cand;
      if (trace) tried.push({ ...cand, parts, end: rr.state.p.slice() });
    }
    if (trace) trace.push({ t: R.state.t, phase: ph.kind, best, tried: tried.sort((a, b) => a.cost - b.cost) });
    return best;
  }
  for (let t = t0; t < t1 - 1e-9; t = R.state.t) {
    const ph = phaseAt(t), S = R.state;
    nowP = S.p.slice();
    if (ph.kind !== lastKind) {
      events.push({ kind: ph.kind, t, at: S.p.slice() }); lastKind = ph.kind;
    }
    if (ph.kind === 'tube' && entered == null && (!(ph.fit || ph.enterAt != null) || (t >= (ph.enterAt ?? -Infinity) && (!ph.fit || fits(t, S.p))))) { entered = t; if (ph.fit || ph.enterAt != null) events.push({ kind: 'enter', t, at: S.p.slice() }); }
    if (ph.kind === 'station') {
      // (a station kept, prone: paddling to reach or hold a place (ph.at, [x, z] or [x, y, z]) against the water's flow, at
      // the endurance pace, sprinting while he is off it by more than his board's length and the water carries him further
      // off (no more than SPRINT_MAX s in all); on it, facing into the flow, at the pace that holds him there, no more than
      // the endurance's unless sprinting. The heading turns as the paddle phase's does)
      wave.sample(t, S.p[0], S.p[1], S.p[2], smp);
      const at = ph.at.length === 2 ? [ph.at[0], 0, ph.at[1]] : ph.at, d = [at[0] - S.p[0], 0, at[2] - S.p[2]], off = Math.hypot(d[0], d[2]);
      const flow = [smp.u[0], 0, smp.u[2]], away = off > 1e-6 ? -(flow[0] * d[0] + flow[2] * d[2]) / off : 0;
      const want = off > B.length ? unit(d) : (Math.hypot(flow[0], flow[2]) > 0.05 ? unit(mul(flow, -1)) : unit(d.some(v => v) ? d : S.h));
      const h = S.h, side = dot([h[1] * want[2] - h[2] * want[1], h[2] * want[0] - h[0] * want[2], h[0] * want[1] - h[1] * want[0]], S.n);
      const sprinting = off > B.length && away > 0 && stationSprint + dt <= SPRINT_MAX;
      if (sprinting) stationSprint += dt;
      // (on the station, the effort that holds him there: the stroke's push against the flow's drag on the lying board, at
      // most the endurance's)
      const hold = Math.hypot(flow[0], flow[2]), effortHold = Math.min(PADDLE.sustainEffort, 0.5 * SEA.rho * PRONE_DRAG_AREA * hold * hold / Math.max(PADDLE.tether * Math.max(1e-3, 1 - hold / PADDLE.hand), 1e-6));
      ctl = { mode: 'prone', effort: sprinting ? 1 : off > B.length ? PADDLE.sustainEffort : effortHold, curvature: clamp(side * 0.6, -0.1, 0.1), lcg: STANCE.prone, stall: 0 };
      if (onPaddle) onPaddle({ t, p: S.p.slice(), station: true, off, away, sprinting, effort: ctl.effort, flow: hold });
    } else if (ph.kind === 'paddle') {
      // prone, onshore (angled `angle` degrees toward the peel), driving: at the endurance effort until the wave's front
      // reaches him, then flat out; caught once the board moves along the face's way at the face's own speed, the forces
      // (the strokes, gravity down the face, the hull planing or not, the water's drag) having brought it there
      wave.sample(t, S.p[0], S.p[1], S.p[2], smp);
      const K = pocket(t), an = (ph.angle ?? 0) * DEG, want = unit(add(mul(K.onshore, Math.cos(an)), mul(K.along, Math.sin(an)))), h = S.h;
      const side = dot([h[1] * want[2] - h[2] * want[1], h[2] * want[0] - h[0] * want[2], h[0] * want[1] - h[1] * want[0]], S.n);
      const F = faceAt(wave, t, S.p, RISE_DT, { heading: S.h, length: B.length });
      // (until 'kk', the take-off by Kimura and Kakinuma's two requirements (Coastal Engineering 2016): the surface water
      // under him, its horizontal speed along the wave's travel and its acceleration (followed with the water over KK_DT);
      // the sprint once that water moves within his sprint of the wave's speed, so that paddling can make up the rest)
      let kk = null;
      if (ph.until === 'kk') {
        const c = ph.c === 'local' ? (faceSpeed(wave, t, S.p, F.dir) ?? Infinity) : (K.celerity ?? 0), d = F.dir, u0 = smp.u.slice(), q = [S.p[0] + u0[0] * KK_DT, S.p[1] + u0[1] * KK_DT, S.p[2] + u0[2] * KK_DT];
        wave.sample(t + KK_DT, q[0], q[1], q[2], kkSmp);
        const vSurf = u0[0] * d[0] + u0[2] * d[2], ah = ((kkSmp.u[0] - u0[0]) * d[0] + (kkSmp.u[2] - u0[2]) * d[2]) / KK_DT, av = (kkSmp.u[1] - u0[1]) / KK_DT;
        const th = F.slope * DEG, ground = S.v[0] * d[0] + S.v[2] * d[2], down = (G + av) * Math.sin(th) - ah * Math.cos(th);
        kk = { c, vSurf, ground, speedOK: ground >= c, down, forceOK: down >= 0, reachable: vSurf >= c - PADDLE.sprint };
      }
      const sprint = ph.until === 'kk' ? kk.reachable : F.rise > SPRINT_RISE || F.slope > SPRINT_SLOPE;
      if (sprint && sprintT == null) { sprintT = t; events.push({ kind: 'sprint', t, at: S.p.slice() }); }
      ctl = { mode: 'prone', effort: sprintT != null ? 1 : PADDLE.sustainEffort, curvature: clamp(side * 0.6, -0.1, 0.1), lcg: STANCE.prone, stall: 0 };
      const along = S.v[0] * F.dir[0] + S.v[2] * F.dir[2];
      // (until 'planing': caught once the board slides down the face (its speed down it rising over the last ACCEL_DT) and
      // planes in Savitsky's own regime (his equations' bounds: trim, wetted length and speed coefficient, SAVITSKY_RANGE),
      // rather than once it matches the water's speed where it is, which on a face standing up in place is little)
      // (until 'waveframe': caught once the board moves down the face in the wave's own frame, faster down it than the
      // wave travels (the pocket's celerity), and is speeding up that way over ACCEL_DT: a board carried up the face, or
      // sliding slowly down a face that stands up in place, is not yet caught)
      // (ph.c === 'local': the wave's speed where he is, the face's own motion there (faceSpeed), in place of the pocket's
      // constant celerity, for the catch in the wave's frame and the take-off's speed requirement)
      const cHere = ph.c === 'local' ? faceSpeed(wave, t, S.p, F.dir) : null, cUse = ph.c === 'local' ? (cHere ?? Infinity) : (K.celerity ?? 0);
      const rel = along - cUse;
      alongLog.push([t, along, rel]); while (alongLog.length > 1 && alongLog[1][0] <= t - ACCEL_DT) alongLog.shift();
      const long = t - alongLog[0][0] >= ACCEL_DT - 1e-9, planing = !!S.savitsky?.valid, sliding = along > 0 && long && along > alongLog[0][1];
      const inWaveFrame = rel > 0 && long && rel > alongLog[0][2];
      // ('kk': his ground speed along the wave's travel at its speed, and the net force on him along the face, in the surface
      // water's own accelerating frame, pointing down it: (g + a_v) sin(slope) >= a_h cos(slope))
      const catchNow = ph.until === 'planing' ? sliding && planing : ph.until === 'waveframe' ? inWaveFrame : ph.until === 'kk' ? kk.speedOK && kk.forceOK : F.speed > 0 && along >= F.speed;
      if (!caught && F.slope > FACE_MIN && catchNow) { caught = t; events.push({ kind: 'caught', t, at: S.p.slice() }); }
      if (onPaddle) onPaddle({ t, p: S.p.slice(), slope: F.slope, rise: F.rise, faceSpeed: F.speed, along, speed: Math.hypot(...S.v), cv: S.cv, paddle: S.paddle, sprint: sprintT != null, caught: caught != null, planing, sliding, waveFrame: rel, cHere, dir: F.dir.slice(), kk, lambda: S.savitsky?.lambda ?? null, trim: S.savitsky?.trim ?? null });
    } else if (ph.kind === 'popup') {
      if (popT == null) popT = t;
      const u = (t - popT) / POPUP_TIME;
      const kf = kFollow({ k: ctl.curvature, v: kv }, 0, dt); kv = kf.v;
      ctl = { mode: u < 0.55 ? 'prone' : 'stand', thrust: 0, curvature: kf.k, lcg: STANCE.prone + (STANCE.centre - STANCE.prone) * smoothstep(0.2, 1, u), stall: 0 };
    } else if (ph.kind === 'fall') {
      const kf = kFollow({ k: ctl.curvature, v: kv }, 0, dt); kv = kf.v;
      ctl = { ...ctl, curvature: kf.k, stall: 0 };
    } else if (RIDING.has(ph.kind)) {
      if (t >= nextPlan) {
        // (a tracked tube aim: the height the rule reads now, from where he is, and the followed height moved toward it)
        if (ph.kind === 'tube' && ph.highLine === 'tracked') { const A = aimOf(ph, t, R, true), y = A.y; aimTrack = aimTrack == null ? { y, t, raw: y, o: A.o ?? null } : { y: y + (aimTrack.y - y) * Math.exp(-(t - aimTrack.t) / HIGH_TAU), t, raw: y, o: A.o ?? null }; }
        plan = search(ph); plan.t = t; nextPlan = t + replan;
      }
      const want = t - plan.t < horizon / 2 ? plan.k1 : plan.k1 + plan.d2;
      const kf = kFollow({ k: ctl.curvature, v: kv }, want, dt); kv = kf.v;
      // the stall eased in and out (the hand to the face and the weight to the tail take a moment: 0.25 s, chosen)
      ctl = { mode: 'stand', thrust: 0, curvature: kf.k, lcg: ctl.lcg + clamp(plan.lcg - ctl.lcg, -0.8 * dt, 0.8 * dt), stall: ctl.stall + clamp(plan.stall - ctl.stall, -4 * dt, 4 * dt) };
    }
    const wantCrouch = ph.kind === 'tube' ? 1 : ph.kind === 'exit' ? 0.6 : 0.25;
    squat += clamp(wantCrouch - squat, -1.5 * dt, 1.5 * dt);
    R.step(dt, { ...ctl, crouch: squat });
    const P = R.pose(), S2 = R.state, crouch = squat;
    // the tube lost: the lip or its water over his chest or head (their balls' centres under the surface) and he is
    // clipped, the line given up
    // (landed harder than legs can take: he falls)
    if (clipped == null && S2.mode === 'stand' && S2.stopped > landing) { clipped = S2.t; events.push({ kind: 'thrown', t: S2.t, at: S2.p.slice(), stopped: S2.stopped }); }
    if (ph.kind === 'tube' && clipped == null) {
      const col = bodyColumn(clearFrom ? lies(R) : P, { crouch, B, at: S2.lcg, body: own }), over = own ? col.map((c, i) => (c[4] === 'head' || c[4] === 'chest' ? i : -1)).filter(i => i >= 0) : [3, 4];
      if (over.some(i => (wave.sample(S2.t, col[i][0], col[i][1], col[i][2], smp), smp.d < 0))) { clipped = S2.t; events.push({ kind: 'clipped', t: S2.t, at: S2.p.slice() }); }
    }
    frames.push({
      t: S2.t, p: S2.p.slice(), v: S2.v.slice(), h: S2.h.slice(), n: S2.n.slice(), roll: S2.roll, trim: S2.trim, lambda: S2.lambda, beam: S2.beam,
      load: S2.load, speed: S2.speed, lcg: S2.lcg, curvature: ctl.curvature, stall: ctl.stall, mode: S2.mode, airborne: S2.airborne, slam: S2.slam,
      phase: ph.kind, crouch: squat, stopped: S2.stopped, pose: { pos: P.pos, quat: P.quat, X: P.X, Y: P.Y, Z: P.Z }, water: S2.water.slice(), yawRate: S2.yawRate,
      fit: S2.savitsky ? S2.savitsky.valid : null, nShown: (S2.nShown ?? S2.n).slice(), trimShown: S2.trimShown,
    });
    // (a tracked tube aim: the followed height and the rule's own reading, on the frame)
    if (ph.kind === 'tube' && ph.highLine === 'tracked' && aimTrack) { const f = frames[frames.length - 1]; f.aim = aimTrack.y; f.aimRaw = aimTrack.raw; }
    // (untracked, the height the tube's rule gives the board where it is, as the rollouts read it: its cache's reading, read
    // at 60 Hz and kept on the frames between)
    else if (ph.kind === 'tube' && ph.highLine !== 'tracked' && (entered != null || !(ph.fit || ph.enterAt != null))) {
      if (frameAim == null || Math.round(S2.t * 60) !== Math.round((S2.t - dt) * 60)) frameAim = aimOf(ph, S2.t, R, false, true).y;
      frames[frames.length - 1].aim = frameAim;
    }
    if (stop?.(frames[frames.length - 1])) break;
  }
  return { board: B, frames, events, caught, clipped, ride: R };
}

/** What a planned ride did against its wave: per phase, the along-crest place relative to the curl, the speed, and the
 *  body's clearance of the water (and whether water was overhead: inside the tube). Standing (or sitting), the body's
 *  column (bodyColumn); lying, the lying rider's back and head (lyingColumn): a lying body is partly in the water as a matter
 *  of course, a standing column on a lying board measured nothing. */
export function rideReport({ frames, wave, pocket = wave.pocket, board: B, body = null }) {
  const smp = { d: 0, n: [0, 1, 0], u: [0, 0, 0] }, by = {};
  for (const f of frames) {
    const K = pocket(f.t), a = dot(sub(f.p, K.curl), K.along);
    const P = f.pose;
    // (lying, the lying rider's back and head (lyingColumn); else the column standing over the board)
    const col = f.mode === 'prone' ? lyingColumn(P, { at: f.lcg ?? STANCE.prone, B }) : bodyColumn(P, { crouch: f.crouch ?? 0, B, at: f.lcg, body });
    let cl = Infinity; for (const [x, y, z, r] of col) { wave.sample(f.t, x, y, z, smp); cl = Math.min(cl, smp.d - r); }
    // water overhead: straight up from the head (along the world's up) the surface is crossed again
    const head = (body && f.mode !== 'prone' && col.find(c => c[4] === 'head')) || col[col.length - 1];
    let covered = false; for (let h = 0.3; h < 6; h += 0.25) { wave.sample(f.t, head[0], head[1] + h, head[2], smp); if (smp.d < 0) { covered = true; break; } }
    const R = (by[f.phase] ??= { frames: 0, a: [Infinity, -Infinity], aMean: 0, speed: 0, clearance: Infinity, covered: 0, along: 0, alongV: 0 });
    R.frames++; R.a[0] = Math.min(R.a[0], a); R.a[1] = Math.max(R.a[1], a); R.aMean += a; R.speed += Math.hypot(f.v[0], f.v[2]); R.clearance = Math.min(R.clearance, cl); if (covered) R.covered++;
    R.alongV += dot(f.v, K.along);
  }
  for (const R of Object.values(by)) { R.aMean /= R.frames; R.speed /= R.frames; R.alongV /= R.frames; }
  return by;
}
