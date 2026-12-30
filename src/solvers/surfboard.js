// A surfboard on a wave: the board's shape, its planing (Savitsky's lift and drag), its rails and fins gripping in a turn,
// the spray its bottom throws, and the water it rides on, read from whatever wave there is. Plain JavaScript, browser-safe,
// deterministic (no clocks, no random numbers).
//
// The board planes on the water's surface as a point of the board-and-rider's mass held on that surface (Dally 2001 and
// Hornung and Killen 1976 treat a surfer the same way), with a heading the rider steers and a stance that sets where the
// weight is along the board:
// - Planing (Savitsky 1964, the prismatic planing surface; LCG = LCP, the simplified method): the load the surface carries
//   (the normal force holding the board on it, whatever the wave's curvature and the turn make it), the speed of the bottom
//   through the water (the board's velocity less the water's at the surface) and the stance give the running trim, the
//   wetted length and the drag: pressure drag Delta tan(tau) and friction on the wetted bottom at the mean bottom velocity
//   (ITTC 1957's line). Below planing speed the board and the rider lying on it push water aside (a displacement drag,
//   chosen) and the arms' paddling drives them.
// - Rails and fins: a turn of curvature kappa asks the water for m kappa V^2 across the board; the rider rolls the board
//   onto its inside rail so the planing force, normal to the bottom, tilts to give it (roll = atan(across / load)), and
//   the fins (low-aspect lifting surfaces, Helmbold's lift slope) hold the board from sliding sideways. What a rail can
//   hold is the planing force at the steepest roll a rail keeps its grip (ROLL_MAX, chosen) plus the fins at their stall:
//   asked for more, the board skids, and slides out sideways as far as the excess. So the bottom is rolled for all of the side
//   force. With o.fins the fins hold that share of it and the bottom is rolled for the rest: held between the two, half on each,
//   a board drags least (FIN_SHARE). The ride goes the same way with it and without; how the board lies on the water differs.
// - Heeled: rolled onto its rail the board lies as deep as it takes for its low side to carry what it carried lying flat at
//   the same trim and wetted length. A flat plate heeled to the water planes as half of a hull twice as wide whose dead rise
//   is the heel (Savitsky, Prowse and Lueders 1958, measured to 15 degrees of heel; Chambliss and Boyd 1953 measured that
//   hull at 40 degrees): heeledLift below, and heeledRoot for how the wetted length falls off across the bottom.
// - Off the surface (the face falling away faster than gravity brings the board down, off the lip) it flies until it meets
//   the water again, and the landing's blow is recorded.
// - A hand dragged in the face (the stall that holds a surfer deep in a barrel) is a bluff plate in the water's flow.
// - Spray: the bottom is a planing plate at an angle alpha to the water flowing past it; where that flow first meets the
//   wetted bottom (the spray root: the forward waterline on a straight run, the waterline under the raised rail in a carve)
//   a jet is thrown back along the bottom the way the water came, as thick as linearised planing theory says:
//   delta = pi alpha^2 c / 4 for a wetted chord c (Wagner 1932: the jet carries the leading-edge suction a planing plate
//   cannot have, so its momentum 2 rho V^2 delta is the pressure drag (pi / 2) rho V^2 alpha^2 c), at the flow's speed
//   along the bottom, and no more in all than the load can throw (jetShare); it leaves the board at the rail or the nose it runs to. In a carve that is the fan thrown off the
//   outside of the turn.
//
// References:
//   Savitsky, D. 1964, Hydrodynamic design of planing hulls, Marine Technology 1(1):71-95: C_L0 = tau^1.1 (0.0120 lambda^0.5
//     + 0.0055 lambda^2.5 / Cv^2), C_Lbeta = C_L0 - 0.0065 beta C_L0^0.6, lp / (lambda b) = 0.75 - 1 / (5.21 Cv^2 / lambda^2
//     + 2.39), V1 = V (1 - 0.0120 tau^1.1 / (lambda^0.5 cos tau) (1 - 0.0065 beta C_L0^-0.4) cos beta)^0.5, D = Delta tan tau
//     + Df / cos tau, Df = 0.5 rho V1^2 (lambda b^2 / cos beta) Cf (tau, beta in degrees; Cv = V / sqrt(g b)).
//   ITTC 1957 friction line: Cf = 0.075 / (log10 Re - 2)^2.
//   Helmbold, H.B. 1942: a low-aspect wing's lift slope 2 pi AR / (2 + sqrt(AR^2 + 4)).
//   Savitsky, D., Prowse, R.E. and Lueders, D.H. 1958, High-speed hydrodynamic characteristics of a flat plate and 20 deg
//     dead-rise surface in unsymmetrical planing conditions, NACA TN 4187 (rolled to 15 degrees, trims 6 to 30).
//   Chambliss, D.B. and Boyd, G.M. 1953, The planing characteristics of two V-shaped prismatic surfaces having angles of dead
//     rise of 20 deg and 40 deg, NACA TN 2876 (trims 2 to 30).
//   Wagner, H. 1932, Ueber Stoss- und Gleitvorgaenge an der Oberflaeche von Fluessigkeiten, ZAMM 12:193-215 (planing plates,
//     the spray jet).
//   Dally, W.R. 2001, The maximum speed of surfers, J. Coastal Research SI 29:33-40.
//   Hutt, J.A., Black, K.P. and Mead, S.T. 2001, Classification of surf breaks in relation to surfing skill, J. Coastal
//     Research SI 29:66-81: a surfer keeping pace with a break peeling at angle alpha to the crest travels at c / sin(alpha).
//   Nessler, J.A. et al. 2019 (prone paddling in a flume, 0.8-1.1 m/s at endurance pace); Sci. Rep. 11:3906 (2021) (a 20 m
//     sprint at 1.52 +- 0.28 m/s).
//
//   savitsky({ load, speed, beam, lcg, deadrise, rho, nu, cp }) -> { trim (deg), lambda, cv, clb, cl0, lp, v1, re, cf,
//     pressure, friction, drag (N), wetted (m^2), valid, why }
//   heeledLift({ trim, heel, area, width, speed, rho, g }) -> N across the water; heeledRoot(trim, heel) -> metres of wetted
//     length lost a metre across the bottom from the low edge
//   board(spec | name) -> the board's shape and mass: { length, width, thickness, halfWidth(s), rocker(s), thicknessAt(s),
//     volume, mass, fins, beamOver(s0, s1), ... } (s: metres from the tail along the stringer)
//   boardMesh(board, { stations, around }) -> { positions, normals, uvs, indices, fins: { positions, normals, indices } }
//     in the board's frame: +z from tail to nose, +y up out of the deck, +x to the board's left; y = 0 at the bottom's
//     lowest point
//   Waves: anything with sample(t, x, y, z, out) filling out.d (signed distance to the water's surface, m, + in air),
//     out.n (the surface's normal, out of the water), out.u (the water's velocity at the surface, m/s): planeWave,
//     solitaryWave, heightWave, sweFrames, fieldFrames (a barrel bake's frames), blendWaves below.
//   createRide(board, wave, { t, p, v, heading, mass, lcg, rho, nu, wind, airArea, mode, suit, heave, loose (floated with nobody
//     on it: its own buoyancy and the water it carries), continuous (the pose kept continuous where the lying and standing
//     headings or the water's normal and the shown one differ), attitude: { n, roll, trim } (the pose to start from), inertia
//     (lying, turned to the water's slope by its moment against the rider's and the board's inertia: lyingTurn), patch ([along, across]: at how many points a
//     standing board that planes reads its water over its wetted bottom, PATCH; [0, 0] the one point under its load), fins (the share of the side force the fins
//     hold, FIN_SHARE; without it none, and the bottom is rolled for all of it, by the load of the moment) }) -> ride: ride.step(dt, control), ride.state,
//     ride.pose() (the board's place and turn: { pos, quat } of its frame), ride.deck(s, x) (a point on the deck),
//     ride.spray() (the jets this moment: [{ p, v, rate (kg/s), thick (m), width (m) }]),
//     ride.heel(roll) (how the board would lie standing, rolled that far, deg: { area (m^2 wetted), width, front (m), trim (deg), lift (N), imm (m) }),
//     ride.clone() (a copy to try controls on)
//     control: { curvature (1/m, + to the board's left), lcg (m from the tail: where the weight is), mode: 'prone' |
//       'sit' | 'stand', thrust (N, paddling, prone), stall (0..1: a hand in the face), handAt: [x, y, z] (where that hand is),
//       force: [x, y, z] (N, any other push on board and rider: the legs sculling to hold a place, a leash) }
import { qnorm, smoother } from '../character/math.js';
import { known } from './options.js';

export const G = 9.81;
/** Sea water at 25 degrees C (ITTC 2011, fresh and sea water properties): density kg/m^3, kinematic viscosity m^2/s. */
export const SEA = Object.freeze({ rho: 1023.3, nu: 0.94e-6 });
export const AIR = Object.freeze({ rho: 1.2 });
const DEG = Math.PI / 180;
// the section's shape (chosen: a shortboard's): the rail's roundness across (1 an ellipse, smaller boxier) and the deck's
// dome (1 a straight slope to the rail, smaller fuller)
const RAIL_ROUND = 0.9, DECK_DOME = 0.9;
/** Savitsky's method's range (Savitsky 1964): trim 2 to 15 degrees, wetted length to beam up to 4, speed coefficient 0.6 to
 *  13. Outside it the numbers are extrapolated and `valid` says so. */
export const SAVITSKY_RANGE = Object.freeze({ trim: [2, 15], lambda: [0.3, 4], cv: [0.6, 13] });
/** The steepest trim a planing surface can carry its load at (deg): a flat plate's lift in free-streamline flow,
 *  proportional to sin a cos a / (4 + pi sin a) (Rayleigh 1876, the Kirchhoff plate's normal force 2 pi sin a / (4 + pi
 *  sin a)), is greatest at 39.3 degrees and falls beyond it, so trimming up past it carries no more: there the planing
 *  equations (Savitsky's, fitted from 2 to 15 degrees and extrapolated above) have no solution, as under a slam's load over a
 *  slow run, and the hull's forces are taken at it. */
export const PLANING_TRIM_MAX = 39.3;

// ---- small vector helpers (arrays of three)
const v3 = (x = 0, y = 0, z = 0) => [x, y, z];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = a => Math.hypot(a[0], a[1], a[2]);
const unit = (a, f = [0, 1, 0]) => { const l = len(a); return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : f.slice(); };
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const tangent = (a, n) => sub(a, mul(n, dot(a, n)));
// a heading laid on a surface of normal n keeping its way over the ground (its horizontal direction), when it has one
const onSurfaceKeepingWay = (h, n) => {
  const hh = [h[0], 0, h[2]], l = Math.hypot(hh[0], hh[2]);
  if (l < 1e-6 || n[1] < 0.2) return unit(tangent(h, n), h);
  const g = [hh[0] / l, 0, hh[2] / l], k = (g[0] * n[0] + g[2] * n[2]) / n[1];
  return unit([g[0], -k, g[2]], h);
};
const rotAbout = (v, k, ang) => {   // Rodrigues: v turned by ang about unit k
  const c = Math.cos(ang), s = Math.sin(ang), kv = cross(k, v), kd = dot(k, v);
  return [v[0] * c + kv[0] * s + k[0] * kd * (1 - c), v[1] * c + kv[1] * s + k[1] * kd * (1 - c), v[2] * c + kv[2] * s + k[2] * kd * (1 - c)];
};
// the quaternion of a frame from its axes (columns X, Y, Z)
function quatOfBasis(X, Y, Z) {
  const m00 = X[0], m10 = X[1], m20 = X[2], m01 = Y[0], m11 = Y[1], m21 = Y[2], m02 = Z[0], m12 = Z[1], m22 = Z[2];
  const tr = m00 + m11 + m22;
  let q;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; q = [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, 0.25 * s]; }
  else if (m00 > m11 && m00 > m22) { const s = Math.sqrt(1 + m00 - m11 - m22) * 2; q = [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]; }
  else if (m11 > m22) { const s = Math.sqrt(1 + m11 - m00 - m22) * 2; q = [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s]; }
  else { const s = Math.sqrt(1 + m22 - m00 - m11) * 2; q = [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s]; }
  return qnorm(q);
}

// ---- Savitsky's planing surface

/** The friction coefficient of a smooth flat surface at Reynolds number re: ITTC 1957's line. */
export const ittc57 = re => 0.075 / (Math.log10(Math.max(re, 1e4)) - 2) ** 2;

/** The share of a planing plate's lift that is its speed's, not the water it puts aside (0..1): the two terms of savitskyCL0. */
export const dynamicShare = (lambda, cv) => { const d = 0.012 * Math.sqrt(lambda) * cv * cv; return d > 0 ? d / (d + 0.0055 * lambda ** 2.5) : 0; };
/** Savitsky's lift coefficient of a flat planing surface: C_L0 for trim tau (deg), wetted length over beam lambda, speed
 *  coefficient cv. */
export const savitskyCL0 = (tau, lambda, cv) => Math.max(tau, 0) ** 1.1 * (0.012 * Math.sqrt(lambda) + 0.0055 * lambda ** 2.5 / (cv * cv));
/** The centre of pressure's distance from the transom over the mean wetted length (Savitsky 1964). */
export const savitskyLp = (lambda, cv, cp = SAVITSKY_CP) => 0.75 - 1 / (cp[0] * cv * cv / (lambda * lambda) + cp[1]);
/** The centre of pressure's constants as Savitsky (1964) gives them; some later uses round them to 5.236 and 2.40. */
export const SAVITSKY_CP = Object.freeze([5.21, 2.39]);

/** A planing surface's running trim, wetted length and drag at a load (N), a speed (m/s), a beam (m) and the load's place
 *  lcg (m ahead of the transom), deadrise in degrees: Savitsky's method with the centre of pressure at the load (no thrust or
 *  drag moments: a surfboard has no propeller). */
export function savitsky({ load, speed, beam, lcg, deadrise = 0, rho = SEA.rho, nu = SEA.nu, g = G, cp = SAVITSKY_CP, trimMax = Infinity }) {
  const V = Math.max(speed, 1e-6), b = beam, cv = V / Math.sqrt(g * b);
  const clb = load / (0.5 * rho * V * V * b * b), beta = deadrise;
  // C_L0 from C_Lbeta: C_L0 - 0.0065 beta C_L0^0.6 = C_Lbeta (Newton from C_Lbeta itself)
  let cl0 = Math.max(clb, 1e-9);
  for (let k = 0; k < 30 && beta > 0; k++) {
    const f = cl0 - 0.0065 * beta * cl0 ** 0.6 - clb, df = 1 - 0.0039 * beta * cl0 ** -0.4;
    const next = Math.max(cl0 - f / df, 1e-9);
    if (Math.abs(next - cl0) < 1e-12) { cl0 = next; break; }
    cl0 = next;
  }
  // lambda from the centre of pressure at lcg: lcg / (lambda b) = Lp(lambda); lcg / b - lambda Lp(lambda) rises with lambda
  const target = lcg / b, F = l => l * savitskyLp(l, cv, cp) - target;
  let lo = 1e-3, hi = 12;
  if (F(hi) < 0) lo = hi;
  else for (let k = 0; k < 80; k++) { const m = 0.5 * (lo + hi); if (F(m) > 0) hi = m; else lo = m; }
  const lambda = 0.5 * (lo + hi);
  // (trimMax: past it the equations have no planing solution (the load too great for the run: a slam, a board driven into
  // the water); the forces are taken at trimMax and the surface's push carries the rest; `capped` says so)
  const tauEq = (cl0 / (0.012 * Math.sqrt(lambda) + 0.0055 * lambda ** 2.5 / (cv * cv))) ** (1 / 1.1), tau = Math.min(tauEq, trimMax);
  const t = tau * DEG, cb = Math.cos(beta * DEG);
  const dyn = 0.012 * tau ** 1.1 / (Math.sqrt(lambda) * Math.cos(t)) * (beta > 0 ? 1 - 0.0065 * beta * cl0 ** -0.4 : 1) * cb;
  const v1 = V * Math.sqrt(Math.max(0.05, 1 - dyn));
  const re = v1 * lambda * b / nu, cf = ittc57(re), wetted = lambda * b * b / cb;
  const friction = 0.5 * rho * v1 * v1 * wetted * cf, pressure = load * Math.tan(t);
  const drag = pressure + friction / Math.cos(t);
  const why = [];
  if (tauEq < SAVITSKY_RANGE.trim[0] || tauEq > SAVITSKY_RANGE.trim[1]) why.push(`trim ${tauEq.toFixed(2)} deg`);
  if (lambda > SAVITSKY_RANGE.lambda[1] || lambda < SAVITSKY_RANGE.lambda[0]) why.push(`lambda ${lambda.toFixed(2)}`);
  if (cv < SAVITSKY_RANGE.cv[0] || cv > SAVITSKY_RANGE.cv[1]) why.push(`Cv ${cv.toFixed(2)}`);
  return { trim: tau, lambda, cv, clb, cl0, lp: lcg / (lambda * b), v1, re, cf, pressure, friction, drag, wetted, valid: why.length === 0, why, capped: tauEq > trimMax };
}

/** How much shorter the wetted length of a heeled flat plate gets a metre across its bottom from the low edge: its spray root
 *  lies as on a hull whose dead rise is the heel, 2 sin(heel) / (pi tan(trim)), Wagner's pile-up in it (Savitsky, Prowse and
 *  Lueders 1958, eq. 2 and fig. 23: the measured ones on it at 5 to 15 degrees of heel). Degrees. */
export const heeledRoot = (trim, heel) => 2 * Math.sin(Math.abs(heel) * DEG) / (Math.PI * Math.tan(Math.max(trim, 1e-3) * DEG));
/** The heel (deg) over which a plate goes from planing as a flat plate to planing as half a dead-rise hull: fitted to the 27
 *  runs of NACA TN 4187 at 0 to 15 degrees of heel and trims of 6 and 12 (8 % rms); both ends are published, not fitted. */
export const HEEL_HALF = 10;
/** The share of a planing plate's pressure drag that goes into its spray, by its aspect ratio (across over along the flow): the rest stays in the water behind
 *  it as the swirl a wing of that shape leaves, C_L^2 / (pi AR) of C_L alpha, with Helmbold's lift (a planing plate being half such a wing). All of it for an
 *  endless plate, as Wagner has it; half for a long narrow one. */
export const jetShare = aspect => { const s = Math.sqrt(aspect * aspect + 4); return s / (2 + s); };
/** The lift across the water (N) of a flat plate planing heeled by `heel` (deg) at `trim` (deg, its angle to the flow):
 *  `area` of its bottom wetted (m^2, the pile-up counted), `width` across at the widest. Level it is Savitsky's flat plate;
 *  heeled, half of his hull (1964, with its dead-rise term) twice as wide across the water whose dead rise is the heel. */
export function heeledLift({ trim, heel, area, width, speed, rho = SEA.rho, g = G }) {
  if (!(area > 0 && width > 0 && trim > 0)) return 0;
  const w = width, a = Math.abs(heel), c = Math.cos(a * DEG), v2 = speed * speed, flat = 0.5 * rho * v2 * w * w * savitskyCL0(trim, area / (w * w), speed / Math.sqrt(g * w));
  if (!(a > 0)) return flat;
  // (sqrt(2) cos(heel)^1.5: half of a hull 2 w cos(heel) wide against the plate itself, as C_L0 goes with lambda^0.5)
  const beam = 2 * w * c, hull = savitskyCL0(trim, area / (w * beam), speed / Math.sqrt(g * beam)), half = Math.SQRT2 - (Math.SQRT2 - 1) * Math.exp(-a / HEEL_HALF);
  return flat * half * c ** 1.5 * Math.max(0, 1 - 0.0065 * a * hull ** -0.4);
}

// ---- the board's shape

/** Boards (chosen; typical of the shapes): a 6'2" thruster shortboard and a 6'8" step-up for heavy barrels. Lengths in
 *  metres: width at the wide point, nose and tail widths 12 inches (0.305 m) from each end, the tail block's width,
 *  where the wide point is (share of the length from the tail), the bottom's lift at the tail and the nose over its lowest
 *  point, the tail's vee (deg) and the single concave's depth through the middle (m), its volume comes from the shape. */
export const BOARDS = Object.freeze({
  shortboard: { name: '6\'2" thruster', length: 1.88, width: 0.495, thickness: 0.063, nose: 0.305, tail: 0.375, tailEnd: 0.16, wide: 0.47,
    rocker: [0.05, 0.13], vee: 3, concave: 0.004, mass: 3.2, foam: 33,
    fins: [{ x: 0.0, s: 0.11, base: 0.11, depth: 0.115, rake: 0.6, toe: 0, cant: 0 }, { x: 0.135, s: 0.27, base: 0.11, depth: 0.115, rake: 0.6, toe: 4, cant: 6 }, { x: -0.135, s: 0.27, base: 0.11, depth: 0.115, rake: 0.6, toe: -4, cant: -6 }] },
  stepup: { name: '6\'8" step-up', length: 2.03, width: 0.49, thickness: 0.067, nose: 0.285, tail: 0.335, tailEnd: 0.09, wide: 0.5,
    rocker: [0.06, 0.15], vee: 4, concave: 0.003, mass: 3.6, foam: 33,
    fins: [{ x: 0.0, s: 0.115, base: 0.115, depth: 0.12, rake: 0.55, toe: 0, cant: 0 }, { x: 0.13, s: 0.285, base: 0.115, depth: 0.12, rake: 0.55, toe: 4, cant: 6 }, { x: -0.13, s: 0.285, base: 0.115, depth: 0.12, rake: 0.55, toe: -4, cant: -6 }] },
  // (a semi-gun, a big rider's board for big waves: length, width, thickness and volume a maker's published ones, 7'2" x 19 1/2" x 2 3/4", 39.4 l
  // (Notox's semi-gun chart); the rest chosen, a step-up's drawn out, its nose and tail as wide as give that volume)
  semigun: { name: '7\'2" semi-gun', length: 2.184, width: 0.4953, thickness: 0.0699, nose: 0.3, tail: 0.35, tailEnd: 0.08, wide: 0.51,
    rocker: [0.065, 0.165], vee: 4, concave: 0.003, mass: 4.2, foam: 33,
    fins: [{ x: 0.0, s: 0.12, base: 0.118, depth: 0.123, rake: 0.55, toe: 0, cant: 0 }, { x: 0.132, s: 0.305, base: 0.118, depth: 0.123, rake: 0.55, toe: 4, cant: 6 }, { x: -0.132, s: 0.305, base: 0.118, depth: 0.123, rake: 0.55, toe: -4, cant: -6 }] },
});

// monotone cubic through points (Fritsch and Carlson 1980): no overshoot, flat at an extremum
function monotone(xs, ys) {
  const n = xs.length, d = [], m = new Array(n);
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  return x => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0; while (i < n - 2 && x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}

/** A board from a spec (or the name of one of BOARDS): its outline, rocker, thickness, volume and mass. */
export function board(spec = 'shortboard') {
  const S = typeof spec === 'string' ? BOARDS[spec] : { ...BOARDS.shortboard, ...spec };
  if (!S) throw new Error(`board: no board '${spec}' (${Object.keys(BOARDS).join(', ')})`);
  const L = S.length, W = S.width, k12 = 0.305;
  // the outline: half-widths through the tail block, 12" up, the wide point, 12" down from the nose, near the tip, the tip
  const xs = [0, k12, S.wide * L, L - k12, L - 0.08, L - 0.015, L], ys = [S.tailEnd / 2, S.tail / 2, W / 2, S.nose / 2, S.nose * 0.36, S.nose * 0.12, 0];
  const outline = monotone(xs, ys);
  const halfWidth = s => Math.max(0, outline(clamp(s, 0, L)));
  // the rocker: the bottom's height over its lowest point (at LOW of the length), the tail's lift rising as a square and
  // the nose's as a 2.4 power (the kick in its last third)
  const LOW = 0.42 * L;
  const rocker = s => { s = clamp(s, 0, L); return s < LOW ? S.rocker[0] * ((LOW - s) / LOW) ** 2 : S.rocker[1] * ((s - LOW) / (L - LOW)) ** 2.4; };
  const rockerSlope = s => (rocker(s + 1e-3) - rocker(s - 1e-3)) / 2e-3;
  // thickness along the stringer: fullest a little behind the middle, foiled to a fifth of it at the nose and a third at the tail
  const thicknessAt = s => { const u = clamp(s / L, 0, 1); const a = u < 0.45 ? 0.36 + 0.64 * Math.sin(Math.PI / 2 * u / 0.45) ** 0.8 : 0.2 + 0.8 * Math.cos(Math.PI / 2 * (u - 0.45) / 0.55) ** 0.9; return S.thickness * a; };
  // the bottom across: vee toward the tail (the stringer lower than the rails), a single concave through the middle
  const veeAt = s => Math.tan(S.vee * DEG) * (1 - smoothstep(0.05 * L, 0.35 * L, s));
  const concaveAt = s => S.concave * smoothstep(0.2 * L, 0.45 * L, s) * (1 - smoothstep(0.62 * L, 0.85 * L, s));
  const bottomAt = (s, x) => { const w = Math.max(halfWidth(s), 1e-4), u = clamp(Math.abs(x) / w, 0, 1); return rocker(s) + veeAt(s) * Math.abs(x) + concaveAt(s) * (1 - u * u); };
  // a section's outline (k of `around` points from the bottom's centre round the left rail over the deck and back by the
  // right): the bottom with its vee and concave curving up into the rail, the rail's edge low (tucked) toward the tail and
  // rounder (50/50) toward the nose, the deck domed down to it
  const section = (s, k, around) => {
    const w = Math.max(halfWidth(s), 0.002), t = Math.max(thicknessAt(s), 0.004);
    const a = 2 * Math.PI * k / around, c = Math.cos(a), sn = Math.sin(a);
    const edge = 0.22 + 0.25 * smoothstep(0.3 * L, 0.9 * L, s), x = w * Math.sign(sn) * Math.abs(sn) ** RAIL_ROUND;
    const rail = bottomAt(s, w) + t * edge;
    const y = c >= 0 ? bottomAt(s, x) + (rail - bottomAt(s, w)) * (1 - c) ** 1.6 : rail + t * (1 - edge) * (-c) ** DECK_DOME;
    return [x, y, s];
  };
  // the volume: the sections' areas (shoelace) along the board
  let volume = 0; const N = 160, K = 64;
  for (let i = 0; i < N; i++) {
    const s = (i + 0.5) * L / N; let A = 0;
    for (let k = 0; k < K; k++) { const p = section(s, k, K), q = section(s, (k + 1) % K, K); A += p[0] * q[1] - q[0] * p[1]; }
    volume += Math.abs(A) / 2 * L / N;
  }
  const beamOver = (s0, s1) => { let a = 0; const n = 24; for (let i = 0; i < n; i++) a += 2 * halfWidth(s0 + (i + 0.5) * (s1 - s0) / n); return a / n; };
  return {
    ...S, spec: S, length: L, halfWidth, rocker, rockerSlope, thicknessAt, bottomAt, veeAt, concaveAt, section, volume, beamOver,
    deadrise: S.vee, finArea: S.fins.reduce((a, f) => a + 0.5 * f.base * f.depth * (1 + 0.6 * (1 - f.rake)), 0),
  };
}

/** The board's surface as a mesh in its own frame (see the header): stations along it, points around each section (the
 *  bottom with its vee and concave, the rail rounded and tucked low toward the tail, the deck domed), closed at the nose
 *  and the tail; uv: u across (0..1 round the section), v along (0 tail, 1 nose). The fins as thin foils, their own mesh. */
export function boardMesh(B, { stations = 96, around = 40 } = {}) {
  if (typeof B === 'string' || !B.halfWidth) B = board(B);
  const L = B.length, P = [], U = [], I = [];
  const sect = (s, k) => B.section(s, k, around);
  for (let i = 0; i <= stations; i++) {
    const s = L * (0.5 - 0.5 * Math.cos(Math.PI * i / stations));   // closer stations at the ends
    for (let k = 0; k < around; k++) { const p = sect(s, k); P.push(p[0], p[1], p[2]); U.push(k / around, s / L); }
  }
  for (let i = 0; i < stations; i++) for (let k = 0; k < around; k++) {
    const a = i * around + k, b = i * around + (k + 1) % around, c = (i + 1) * around + k, d = (i + 1) * around + (k + 1) % around;
    I.push(a, b, c, b, d, c);
  }
  // caps at the tail and the nose: a fan from the section's centre
  for (const [i, flip] of [[0, true], [stations, false]]) {
    let cx = 0, cy = 0, cz = 0;
    for (let k = 0; k < around; k++) { const j = (i * around + k) * 3; cx += P[j]; cy += P[j + 1]; cz += P[j + 2]; }
    const ci = P.length / 3; P.push(cx / around, cy / around, cz / around); U.push(0.5, i ? 1 : 0);
    for (let k = 0; k < around; k++) { const a = i * around + k, b = i * around + (k + 1) % around; if (flip) I.push(ci, b, a); else I.push(ci, a, b); }
  }
  const positions = new Float32Array(P), normals = vertexNormals(positions, I);
  return { positions, normals, uvs: new Float32Array(U), indices: new Uint32Array(I), fins: finMesh(B) };
}
function vertexNormals(P, I) {
  const N = new Float32Array(P.length);
  for (let i = 0; i < I.length; i += 3) {
    const a = I[i] * 3, b = I[i + 1] * 3, c = I[i + 2] * 3;
    const e1 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], e2 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]], n = cross(e1, e2);
    for (const j of [a, b, c]) { N[j] += n[0]; N[j + 1] += n[1]; N[j + 2] += n[2]; }
  }
  for (let i = 0; i < N.length; i += 3) { const l = Math.hypot(N[i], N[i + 1], N[i + 2]) || 1; N[i] /= l; N[i + 1] /= l; N[i + 2] /= l; }
  return N;
}
// each fin a foil: its outline a raked template (base along the board, depth down), 7 mm thick at the base tapering out
function finMesh(B) {
  const P = [], I = [];
  for (const f of B.fins) {
    const base0 = P.length / 3, n = 12, toe = (f.toe ?? 0) * DEG, cant = (f.cant ?? 0) * DEG, y0 = B.bottomAt(f.s, f.x);
    // the template: leading edge from the base's front sweeping back to the tip, trailing edge curving back down
    const outline = [];
    for (let i = 0; i <= n; i++) { const u = i / n; outline.push([f.base * (1 - u) + f.rake * f.base * u ** 1.5, f.depth * Math.sin(Math.PI / 2 * u)]); }
    for (let i = n - 1; i >= 1; i--) { const u = i / n; outline.push([f.rake * f.base * u ** 1.5 * 0.92 - 0.012 * (1 - u), f.depth * u ** 0.8 * 0.97]); }
    const ring = outline.length;
    for (const side of [1, -1]) for (const [a, d] of outline) {
      const th = 0.0035 * (1 - d / f.depth) ** 0.7 * side;
      // fin frame: along the board (z), down (y), across (x), toed in about y and canted about z
      let p = [th, -d, a - f.base * 0.5];
      p = [p[0] * Math.cos(toe) + p[2] * Math.sin(toe), p[1], -p[0] * Math.sin(toe) + p[2] * Math.cos(toe)];
      p = [p[0] * Math.cos(cant) - p[1] * Math.sin(cant), p[0] * Math.sin(cant) + p[1] * Math.cos(cant), p[2]];
      P.push(f.x + p[0], y0 + p[1], f.s + p[2]);
    }
    for (let i = 1; i < ring - 1; i++) { I.push(base0, base0 + i, base0 + i + 1); I.push(base0 + ring, base0 + ring + i + 1, base0 + ring + i); }
    for (let i = 0; i < ring; i++) { const j = (i + 1) % ring; I.push(base0 + i, base0 + ring + i, base0 + j, base0 + j, base0 + ring + i, base0 + ring + j); }
  }
  const positions = new Float32Array(P);
  return { positions, normals: vertexNormals(positions, I), indices: new Uint32Array(I) };
}

// ---- waves the board can ride: sample(t, x, y, z, out) -> out { d, n, u }

const outOf = out => out ?? { d: 0, n: [0, 1, 0], u: [0, 0, 0] };
/** A wave's reads for something that moves with its water: where the wave does not know the velocity (out.known false: fieldFrames, deeper than its
 *  fields hold one), out.u is the last one read that it did know, before there is one its surface's over the place, and nought where that is not known
 *  either; out.known stays false. kept: { knownU }, where that last one is held. read(t, x, y, z, out, keep): keep false holds nothing. */
export function readKnown(wave, kept = {}) {
  const up = outOf();
  return (t, x, y, z, out, keep = true) => {
    out.known = true; wave.sample(t, x, y, z, out);
    if (out.known) { if (keep) kept.knownU = out.u.slice(); return out; }
    if (!kept.knownU) {
      const q = [x, y, z]; up.d = out.d; for (let k = 0; k < 3; k++) up.n[k] = out.n[k];
      for (let i = 0; i < 24 && !kept.knownU; i++) { for (let k = 0; k < 3; k++) q[k] -= up.n[k] * up.d; up.known = true; wave.sample(t, q[0], q[1], q[2], up); if (up.known) kept.knownU = up.u.slice(); else if (Math.abs(up.d) < 1e-3) break; }
    }
    for (let k = 0; k < 3; k++) out.u[k] = kept.knownU?.[k] ?? 0;
    return out;
  };
}
/** The velocity of two reads blended into out, b's share w; one that is not known is left out of it. */
const blendU = (out, a, b, w) => {
  const ka = a.known !== false, kb = b.known !== false;
  for (let k = 0; k < 3; k++) out.u[k] = !ka ? b.u[k] : !kb ? a.u[k] : a.u[k] + (b.u[k] - a.u[k]) * w;
  out.known = ka || kb;
};

/** A plane of water through `point` at time 0 with its outward `normal`, travelling at `speed` along the horizontal
 *  `heading` (unit [x, z]); the water at its surface moves with `current` along the plane (m/s) plus the plane's own normal
 *  speed (the kinematic condition: the surface moves with its water). A steady inclined face, for checks. */
export function planeWave({ point = [0, 0, 0], normal = [0, 1, 0], speed = 0, heading = [0, 1], current = [0, 0, 0] } = {}) {
  const n = unit(normal), k = [heading[0], 0, heading[1]], cn = speed * dot(k, n), ut = tangent(current, n), u = add(ut, mul(n, cn));
  return {
    kind: 'plane',
    sample(t, x, y, z, out) {
      out = outOf(out);
      const o = add(point, mul(k, speed * t));
      out.d = (x - o[0]) * n[0] + (y - o[1]) * n[1] + (z - o[2]) * n[2];
      out.n[0] = n[0]; out.n[1] = n[1]; out.n[2] = n[2]; out.u[0] = u[0]; out.u[1] = u[1]; out.u[2] = u[2];
      return out;
    },
  };
}

/** A water surface given as heights: eta(x, z, t) (m), its gradient grad(x, z, t) -> [deta/dx, deta/dz] and the water's
 *  velocity at the surface vel(x, z, t) -> [u, w, v] (x, y, z). The signed distance is the height function's first order
 *  (y - eta) / sqrt(1 + |grad|^2): exact for a plane, close near a gently curved surface. */
export function heightWave({ eta, grad, vel, wet = null }) {
  return {
    kind: 'height',
    sample(t, x, y, z, out) {
      out = outOf(out);
      const e = eta(x, z, t), g = grad(x, z, t), s = Math.sqrt(1 + g[0] * g[0] + g[1] * g[1]);
      out.d = (y - e) / s; out.n[0] = -g[0] / s; out.n[1] = 1 / s; out.n[2] = -g[1] / s;
      const u = vel(x, z, t); out.u[0] = u[0]; out.u[1] = u[1]; out.u[2] = u[2];
      out.wet = wet ? wet(x, z, t) : 1;
      return out;
    },
  };
}

/** A solitary wave (Boussinesq's: eta = H sech^2(K (xi - c t)), K = sqrt(3 H / (4 d^3)), c = sqrt(g (d + H))) of height H on
 *  water d deep, travelling along the horizontal unit `heading` [x, z] from x0 (its crest's distance along the heading at
 *  t = 0), over a flat bed at y = -d: the water at its surface moves with the shallow-water current c eta / (d + eta) and
 *  rises with the surface (w = deta/dt + u deta/dxi). */
export function solitaryWave({ height: H, depth: d, heading = [0, 1], x0 = 0, g = G }) {
  const K = Math.sqrt(3 * H / (4 * d * d * d)), c = Math.sqrt(g * (d + H)), hx = heading[0], hz = heading[1];
  const etaXi = xi => { const s = 1 / Math.cosh(K * xi); return H * s * s; };
  const slopeXi = xi => -2 * H * K * Math.tanh(K * xi) / Math.cosh(K * xi) ** 2;
  return {
    ...heightWave({
      eta: (x, z, t) => etaXi(x * hx + z * hz - x0 - c * t),
      grad: (x, z, t) => { const s = slopeXi(x * hx + z * hz - x0 - c * t); return [s * hx, s * hz]; },
      vel: (x, z, t) => { const xi = x * hx + z * hz - x0 - c * t, e = etaXi(xi), u = c * e / (d + e), w = slopeXi(xi) * (u - c); return [u * hx, w, u * hz]; },
    }),
    kind: 'solitary', celerity: c, K,
  };
}

/** A shallow-water run's frames as a wave: { nx, nz, dx, origin: [x0, z0] (the grid's corner: cell (i, j)'s centre is at
 *  x0 + (i + 0.5) dx), bed: Float32Array (m), frames: [{ t, h, hu, hv }] (depth, discharge along x and z per cell, as
 *  daedala/solvers/swe's state) } in time order. Bilinear between cell centres, linear between frames; the surface
 *  rises with its water (w = deta/dt + u . grad eta); dry cells (shallower than `dry`) are the ground. */
export function sweFrames({ nx, nz, dx, origin = [0, 0], bed, frames, dry = 0.01 }) {
  if (!frames?.length) throw new Error('sweFrames: no frames');
  const at = (A, i, j) => A[clamp(j, 0, nz - 1) * nx + clamp(i, 0, nx - 1)];
  const frameAt = t => {
    let k = 0; while (k < frames.length - 2 && frames[k + 1].t <= t) k++;
    const a = frames[k], b = frames[Math.min(k + 1, frames.length - 1)], w = b.t > a.t ? clamp((t - a.t) / (b.t - a.t), 0, 1) : 0;
    return { a, b, w, dt: Math.max(b.t - a.t, 1e-6) };
  };
  // eta, u, v and wetness of one frame at (x, z), bilinear
  const one = (F, x, z) => {
    const fx = (x - origin[0]) / dx - 0.5, fz = (z - origin[1]) / dx - 0.5, i = Math.floor(fx), j = Math.floor(fz), tx = fx - i, tz = fz - j;
    let eta = 0, u = 0, v = 0, wet = 0, W = 0;
    for (const [di, dj, w] of [[0, 0, (1 - tx) * (1 - tz)], [1, 0, tx * (1 - tz)], [0, 1, (1 - tx) * tz], [1, 1, tx * tz]]) {
      const h = at(F.h, i + di, j + dj), b = at(bed, i + di, j + dj), wt = h > dry ? 1 : 0;
      eta += w * (h + b); wet += w * wt; W += w;
      if (wt) { u += w * at(F.hu, i + di, j + dj) / h; v += w * at(F.hv, i + di, j + dj) / h; }
    }
    return [eta, u / Math.max(wet, 1e-6), v / Math.max(wet, 1e-6), wet];
  };
  const field = (x, z, t) => {
    const { a, b, w } = frameAt(t), A = one(a, x, z), B = one(b, x, z);
    return [A[0] + (B[0] - A[0]) * w, A[1] + (B[1] - A[1]) * w, A[2] + (B[2] - A[2]) * w, A[3] + (B[3] - A[3]) * w];
  };
  const e = dx * 0.5;
  return {
    ...heightWave({
      eta: (x, z, t) => field(x, z, t)[0],
      grad: (x, z, t) => [(field(x + e, z, t)[0] - field(x - e, z, t)[0]) / (2 * e), (field(x, z + e, t)[0] - field(x, z - e, t)[0]) / (2 * e)],
      vel: (x, z, t) => {
        const F = field(x, z, t), { dt } = frameAt(t), h = Math.min(dt, 1 / 30);
        // (within the recording: over its first or last frame there is nothing to look at, and half the interval would give half the rise)
        const t0 = Math.max(t - h / 2, Math.min(t, frames[0].t)), t1 = Math.min(t + h / 2, Math.max(t, frames[frames.length - 1].t));
        const rise = t1 - t0 > h / 4 ? (field(x, z, t1)[0] - field(x, z, t0)[0]) / (t1 - t0) : 0;
        const gx = (field(x + e, z, t)[0] - field(x - e, z, t)[0]) / (2 * e), gz = (field(x, z + e, t)[0] - field(x, z - e, t)[0]) / (2 * e);
        return [F[1], rise + F[1] * gx + F[2] * gz, F[2]];
      },
      wet: (x, z, t) => field(x, z, t)[3],
    }),
    kind: 'swe', t0: frames[0].t, t1: frames[frames.length - 1].t,
    /** How deep the water is at (x, z) (m, at a cell's centre that cell's own): for what fades where it is shallow. */
    depth(x, z, t) {
      const { a, b, w } = frameAt(t), fx = (x - origin[0]) / dx - 0.5, fz = (z - origin[1]) / dx - 0.5, i = Math.floor(fx), j = Math.floor(fz), tx = fx - i, tz = fz - j;
      const of = F => (at(F.h, i, j) * (1 - tx) + at(F.h, i + 1, j) * tx) * (1 - tz) + (at(F.h, i, j + 1) * (1 - tx) + at(F.h, i + 1, j + 1) * tx) * tz, A = of(a);
      return w > 0 ? A + (of(b) - A) * w : A;
    },
  };
}

/** A 3D wave from frames of fields in a region's own frame (a barrel bake's: each frame's field has sample(x, y, z) ->
 *  { d, n, u } in the region's coordinates, as daedala/cache/barrel's barrelField), the region yawed about a pivot into the
 *  world (world_xz = pivot + R(yaw) (local_xz - pivot), y unchanged, R = [[cos, -sin], [sin, cos]]). Between two frames
 *  each is carried to the moment along its own surface velocity (semi-Lagrangian: the earlier frame's distance read where
 *  its water came from, the later's where it will go) and the two blended by time, so a surface moving a voxel or more
 *  between frames is drawn between them rather than as two half-faded copies. frames: [{ t, field }] in time order;
 *  box: the region's box in its own frame [[x, y, z], [x, y, z]] (the blend to the surf zone reads it); load(i) (optional):
 *  a frame's field fetched when first needed; smooth (s, opt-in): read the frames within half of it either side of the
 *  moment, each carried to it, together under a tent, for a solve whose surface comes out in steps from frame to frame.
 *  under(t, x, y, z) (opt-in; region's frame) -> [u, v, w] or null: the water's velocity deeper than the fields store it (barrelField's
 *  `held` says where they do): under UNDER[0] m from the surface it takes over as the stored ones give out, by their share, with no step.
 *  Water whose velocity neither gives is not still water: such a read's u is NaN and its out.known false, and it is counted (the wave's unknown:
 *  { reads, first: { t, p } }, p in the region's frame). */
export const UNDER = Object.freeze([0.3, 0.55]);
export function fieldFrames({ frames, yaw = 0, pivot = [0, 0], box = null, advect = true, smooth = 0, under = null }) {
  if (!frames?.length) throw new Error('fieldFrames: no frames');
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const toLocal = (x, z) => { const dx = x - pivot[0], dz = z - pivot[1]; return [pivot[0] + c * dx + s * dz, pivot[1] - s * dx + c * dz]; };
  const toWorldV = v => [c * v[0] - s * v[2], v[1], s * v[0] + c * v[2]];
  const ts = frames.map(f => f.t);
  const bracket = t => {
    let k = 0; while (k < ts.length - 2 && ts[k + 1] <= t) k++;
    const k1 = Math.min(k + 1, ts.length - 1), w = ts[k1] > ts[k] ? clamp((t - ts[k]) / (ts[k1] - ts[k]), 0, 1) : 0;
    return { a: frames[k], b: frames[k1], w };
  };
  const one = (F, x, y, z, dt) => {
    let o = F.field.sample(x, y, z);
    if (advect && dt) o = F.field.sample(x - o.u[0] * dt, y - o.u[1] * dt, z - o.u[2] * dt);
    return o;
  };
  const unknown = { reads: 0, first: null };
  // the velocity at a point under the surface, where the fields' own share `held` of it runs out
  const deeper = (t, x, y, z, d, u, held, out) => {
    out.known = true; if (!(d < -UNDER[0]) || !(held < 1)) return u;
    const v = under?.(t, x, y, z); if (!v) { if (held <= 0) { unknown.reads++; unknown.first ??= { t, p: [x, y, z] }; out.known = false; return [NaN, NaN, NaN]; } return u; }
    const w = held <= 0 ? 1 : (1 - held) * smoothstep(UNDER[0], UNDER[1], -d);
    return u.map((a, k) => a + (v[k] - a) * w);
  };
  // the region's box in the world (yawed): for blendWaves's sides, the box in the region's own frame is what matters, so
  // the wave reports its own local box and a sampler of where a world point is in it
  return {
    kind: 'fields', box, toLocal, unknown, t0: ts[0], t1: ts[ts.length - 1],
    sample(t, x, y, z, out) {
      out = outOf(out);
      const [lx, lz] = toLocal(x, z);
      // (smooth, s: the frames within half of it either side of t, each carried along its velocity to t, read together
      // under a tent: a solve's surface that comes out in steps finer than its cells, from one frame to the next, read as
      // the water it is, the steps spread over the window; its real motion is the carried frames' own and is kept)
      if (smooth > 0) {
        const h = smooth / 2;
        let lo = 0, hi = ts.length - 1; while (lo < hi) { const mid = (lo + hi) >> 1; if (ts[mid] < t - h) lo = mid + 1; else hi = mid; }
        let sw = 0, su = 0, d = 0, sh = 0; const n = [0, 0, 0], u = [0, 0, 0];
        for (let k = lo; k < ts.length && ts[k] <= t + h; k++) {
          const wk = 1 - Math.abs(ts[k] - t) / h; if (wk <= 0) continue;
          const o = one(frames[k], lx, y, lz, t - ts[k]);
          // (a frame that holds no velocity there says nothing of it: the mean is over those that do)
          const wv = (o.held ?? 1) > 0 ? wk : 0;
          sw += wk; su += wv; d += wk * o.d; sh += wk * (o.held ?? 1); for (let j = 0; j < 3; j++) { n[j] += wk * o.n[j]; u[j] += wv * o.u[j]; }
        }
        if (sw > 0) {
          out.d = d / sw;
          const nw = toWorldV(unit(n)), uw = toWorldV(deeper(t, lx, y, lz, out.d, u.map(v => (su > 0 ? v / su : 0)), sh / sw, out));
          out.n[0] = nw[0]; out.n[1] = nw[1]; out.n[2] = nw[2]; out.u[0] = uw[0]; out.u[1] = uw[1]; out.u[2] = uw[2];
          return out;
        }
      }
      const { a, b, w } = bracket(t);
      const A = one(a, lx, y, lz, t - a.t), Bv = w > 0 && b !== a ? one(b, lx, y, lz, t - b.t) : A;
      out.d = A.d + (Bv.d - A.d) * w;
      const n = unit([A.n[0] + (Bv.n[0] - A.n[0]) * w, A.n[1] + (Bv.n[1] - A.n[1]) * w, A.n[2] + (Bv.n[2] - A.n[2]) * w]), nw = toWorldV(n);
      const hA = A.held ?? 1, hB = Bv.held ?? 1, held = hA + (hB - hA) * w;
      // (one frame's velocity not stored there, the other's: the one that is, not half of it)
      const wu = hA <= 0 && hB > 0 ? 1 : hB <= 0 && hA > 0 ? 0 : w, u = toWorldV(deeper(t, lx, y, lz, out.d, [0, 1, 2].map(k => A.u[k] + (Bv.u[k] - A.u[k]) * wu), held, out));
      out.n[0] = nw[0]; out.n[1] = nw[1]; out.n[2] = nw[2]; out.u[0] = u[0]; out.u[1] = u[1]; out.u[2] = u[2];
      return out;
    },
    // the surface's rise from the field's own water velocity there (the kinematic condition: the surface moves with its
    // water, d eta / dt = (u . n) / n_y), not by differencing frames, whose surface comes out in steps finer than the voxel
    rise(t, x, y, z) {
      const o = this.sample(t, x, y, z, outOf());
      return (o.u[0] * o.n[0] + o.u[1] * o.n[1] + o.u[2] * o.n[2]) / Math.max(o.n[1], 0.05);
    },
  };
}

/** A 3D wave (a barrel's field: sample as above, with a box [[x, y, z], [x, y, z]], in its own frame when it has toLocal,
 *  as fieldFrames does) inside its box and another outside, blended over `band` metres inside the box's sides (not its floor
 *  or top). */
export function blendWaves(inner, outer, { box, band = 2 } = {}) {
  const tmp = { d: 0, n: [0, 1, 0], u: [0, 0, 0] };
  return {
    kind: 'blend', box,
    sample(t, x, y, z, out) {
      out = outOf(out);
      const [bx, bz] = inner.toLocal ? inner.toLocal(x, z) : [x, z];
      const w = Math.min(bx - box[0][0], box[1][0] - bx, bz - box[0][2], box[1][2] - bz);
      const a = clamp(w / band, 0, 1);
      if (out.known === false) out.known = true;
      if (a <= 0) return outer.sample(t, x, y, z, out);
      inner.sample(t, x, y, z, out);
      if (a >= 1) return out;
      tmp.known = true; outer.sample(t, x, y, z, tmp);
      out.d = tmp.d + (out.d - tmp.d) * a;
      const n = unit([tmp.n[0] + (out.n[0] - tmp.n[0]) * a, tmp.n[1] + (out.n[1] - tmp.n[1]) * a, tmp.n[2] + (out.n[2] - tmp.n[2]) * a]);
      out.n[0] = n[0]; out.n[1] = n[1]; out.n[2] = n[2];
      blendU(out, tmp, out, a);
      return out;
    },
    // (its weight is the place's, not the time's: the rise is each wave's, weighted)
    rise(t, x, y, z, dt = RISE_DT) {
      const [bx, bz] = inner.toLocal ? inner.toLocal(x, z) : [x, z];
      const a = clamp(Math.min(bx - box[0][0], box[1][0] - bx, bz - box[0][2], box[1][2] - bz) / band, 0, 1);
      return (a < 1 ? (1 - a) * surfaceRise(outer, t, x, y, z, dt) : 0) + (a > 0 ? a * surfaceRise(inner, t, x, y, z, dt) : 0);
    },
  };
}

/** How fast a wave's surface rises at a place (m/s), as its water moves: the wave's own `rise` when it has one, else the
 *  change of its height across dt centred on t (RISE_DT, chosen: a recorded field's frame interval at 10 a second, so the
 *  rate is read over whole frames, not across the kink where one frame hands on to the next). */
export const RISE_DT = 0.1;
export function surfaceRise(wave, t, x, y, z, dt = RISE_DT) {
  if (wave.rise) return wave.rise(t, x, y, z, dt);
  const a = outOf(), b = outOf();
  wave.sample(t - dt / 2, x, y, z, a); wave.sample(t + dt / 2, x, y, z, b);
  return ((y - b.d / Math.max(b.n[1], 0.05)) - (y - a.d / Math.max(a.n[1], 0.05))) / dt;
}

/** One wave giving way to another over time: `before` until t0, `after` from t0 to t1, `before` again after it, each
 *  hand-over eased over `band` seconds (the weight w rising from 0 at t0 to 1 at t0 + band, falling from 1 at t1 - band to
 *  0 at t1); heights, normals and velocities blended by w. Its rise is each wave's own rise weighted,
 *  (1 - w) rise_before + w rise_after: the blend's own motion of the surface while w changes, (eta_after - eta_before)
 *  dw/dt, is the blend moving it, not water moving, and is left out. */
export function timeBlend(before, after, { t0, t1 = Infinity, band = 0.5 } = {}) {
  const wAt = t => clamp(Math.min((t - t0) / band, (t1 - t) / band), 0, 1), tmp = outOf();
  return {
    kind: 'timeBlend', t0, t1, band, weight: wAt,
    sample(t, x, y, z, out) {
      out = outOf(out);
      const w = wAt(t);
      if (out.known === false) out.known = true;
      if (w <= 0) return before.sample(t, x, y, z, out);
      after.sample(t, x, y, z, out);
      if (w >= 1) return out;
      tmp.known = true; before.sample(t, x, y, z, tmp);
      out.d = tmp.d + (out.d - tmp.d) * w;
      const n = unit([tmp.n[0] + (out.n[0] - tmp.n[0]) * w, tmp.n[1] + (out.n[1] - tmp.n[1]) * w, tmp.n[2] + (out.n[2] - tmp.n[2]) * w]);
      out.n[0] = n[0]; out.n[1] = n[1]; out.n[2] = n[2];
      blendU(out, tmp, out, w);
      return out;
    },
    rise(t, x, y, z, dt = RISE_DT) {
      const w = wAt(t);
      return (w < 1 ? (1 - w) * surfaceRise(before, t, x, y, z, dt) : 0) + (w > 0 ? w * surfaceRise(after, t, x, y, z, dt) : 0);
    },
  };
}

// ---- the ride

// a board's bottom in strips for the heeled board: its edge's height and half-width at `n` places along it, and its planform up to a place
function bottomStrips(B, n = 48) {
  const s = Array.from({ length: n + 1 }, (_, i) => B.length * 0.97 * i / n), half = s.map(v => B.halfWidth(v)), y = s.map((v, i) => B.bottomAt(v, half[i])), sum = [0];
  for (let i = 0; i < n; i++) sum.push(sum[i] + (half[i] + half[i + 1]) * (s[i + 1] - s[i]));
  const over = v => { const i = clamp(Math.floor(v / s[n] * n), 0, n - 1), f = (v - s[i]) / (s[i + 1] - s[i]), w0 = 2 * half[i], w1 = w0 + (2 * half[i + 1] - w0) * f; return sum[i] + (w0 + w1) / 2 * f * (s[i + 1] - s[i]); };
  return { s, half, y, over };
}
/** The steepest a rail keeps its grip (deg, chosen: past it the planing force tilts too far over to hold the board and
 *  the rail lets go); the fins' lift coefficient at their stall (chosen: low-aspect foils stall late) and the fins' lift
 *  slope's efficiency against Helmbold's (chosen). */
export const ROLL_MAX = 62, FIN_CL_MAX = 0.95;
/** The share of a standing board's side force its fins hold (createRide's o.fins), the bottom rolled for the rest. A rider can put it on either; between them
 *  the board drags least where each drags as much for a little more of it. The fins cost S^2 / (q A pi AR), a wing's drag for its lift; the bottom, rolled, is
 *  loaded more and lies on less of its width, so it runs at a steeper trim (heeledLift). Both go with the square of what they hold and fall with the
 *  speed alike, so the best share is much the same at any speed: near a half, and flat about it. Taken as one number, a half (chosen; worked out along a ride in a
 *  barrel, 10 to 16 m/s through the water, a half drags at most 2 % more than the best share nine times in ten; all of it on the bottom 20 %, all of it on the
 *  fins 31 %; the test has it for plane faces). That asks 7.8 kPa of the fins in the barrel in the middle and 20 at the most, 36 in the ride's hardest turn; a side fin
 *  of a board surfed on a standing wave in a river was measured to bear 14 to 20 kPa between its faces at the most (Kniesburges et al. 2025, Sci. Rep. 15:10331). */
export const FIN_SHARE = 0.5;
/** Below planing: the board and the rider lying on it push water aside, as a drag area C_D A (m^2, chosen so that a
 *  paddling thrust of 45 N, about half a sprinting surfer's tethered pull, holds the 1.5 m/s of a sprint (Sci. Rep. 2021)).
 *  A standing rider who has not got up to planing speed sinks the board's tail: the same, doubled. */
export const PRONE_DRAG_AREA = 0.039;
/** Paddling, measured: competitive surfers sprint at 1.6 to 1.77 m/s on average over 15 m in a pool (and 1.89 m/s over
 *  10 s), and paddle for endurance at 0.8 to 1.1 m/s (Nessler, Ponce-Gonzalez, Robles-Rodriguez, Furr, Warner and
 *  Newcomer 2019, J. Strength Cond. Res., from its refs 12, 31 and 32; 1.15 m/s over 6 minutes in Borgonovo-Santos et
 *  al. 2021); held still on a tether, a sprint pulls 76.7 +- 18.7 N on average over 10 s, 163.9 N at its peak
 *  (Borgonovo-Santos, Zacca, Fernandes and Vilas-Boas 2021, Sci. Rep. 11, doi:10.1038/s41598-021-83900-y). A stroke's
 *  push falls off with the board's speed through the water (the hand pushes back on water that comes at it): thrust =
 *  effort * tether * (1 - v / hand), the hand's speed set so that a full sprint holds `sprint` against the lying board's
 *  drag (PRONE_DRAG_AREA) and the endurance effort (`sustainEffort`) so that it holds `sustain`. (sprint chosen 1.7,
 *  sustain 1.0 m/s: within the measured.) */
export const PADDLE = (() => {
  const tether = 76.7, sprint = 1.7, sustain = 1.0, drag = v => 0.5 * SEA.rho * PRONE_DRAG_AREA * v * v;
  const hand = sprint / (1 - drag(sprint) / tether);
  return Object.freeze({ tether, sprint, sustain, hand, sustainEffort: drag(sustain) / (tether * (1 - sustain / hand)) });
})();
/** The paddling stroke's push (N) at an effort (0..1) for the board's speed through the water (m/s): PADDLE. */
export function paddleThrust(v, effort = 1) { return effort * PADDLE.tether * Math.max(0, 1 - v / PADDLE.hand); }
/** Where a sitting surfer's weight comes down on the board: this share of its length from the tail. One place for all of it: the
 *  sitting figure is set so that its weight, less what the water lifts of it, comes down there; a ride's
 *  weight acts there while it sits, whatever lcg it is given; and how deep the board floats is the depth there. (Taken from the
 *  figure: with the hips over 0.38 to 0.39 of the board, the thighs forward along it, the load of four bodies sat on their boards
 *  comes down at 0.40 to 0.42.) */
export const SEAT = 0.41;
/** The seat on a board (m from the tail): SEAT. */
export const seatOf = B => SEAT * B.length;
/** How deep a board and its rider float, lying or sitting, at rest (Archimedes): the board and the rider weigh as much as
 *  the water they put aside, the board's whole volume (it is under) and the part of the body under the surface.
 *  Lying, the body on the deck puts aside its planform (PRONE_AREA, m^2, chosen: an adult lying some 1.7 m long and 0.25 m
 *  wide on average) times the deck's depth; sitting, the legs hanging in the water and the forearms and hands on the
 *  thighs (their shares of the body's mass, BODY_SHARE, measured: Winter 2009's segment table after Dempster, at a limb's
 *  density of LIMB_DENSITY kg/m^3, measured: Dempster's 1.05 to 1.11) and the trunk above the deck its section
 *  (TORSO_AREA, m^2, chosen: the hips and waist, about a 0.33 by 0.25 m ellipse) times the deck's depth.
 *  Sitting, the board tips under the weight until the water lifts it as far back as the weight sits (sitting, below): its nose
 *  comes out, and what is out lifts nothing, so the seat goes deeper by it.
 *  -> { prone, sit }: the depth (m) of the bottom under the load's point below the water's surface; sitPitch (rad): the stringer's
 *  pitch sitting, nose up; sitArea (m^2): what the lift grows by, a metre deeper, over rho g. */
export const BODY_SHARE = Object.freeze({ legs: 2 * (0.1 + 0.0465 + 0.0145), forearmsHands: 2 * (0.016 + 0.006) }), LIMB_DENSITY = 1080;
/** A person's density in the water, as a share of sea water's (0.985, chosen: a person with air in the lungs, in a thin suit, floats with a
 *  little of the head out). */
export const BODY_DENSITY = 0.985;
/** Sitting, the trunk's section is wider at the seat than at the waist: the hips and buttocks with the thighs' roots
 *  (HIP_AREA, m^2, chosen: a hip girth of some 1.0 m with the thighs spread over the rails) up to HIP_HEIGHT above the
 *  deck (m, chosen: about the hip bones' crests; TORSO_AREA above them). */
export const HIP_AREA = 0.09, HIP_HEIGHT = 0.2;
/** A wetsuit's foam (closed-cell neoprene, measured: some 150 to 300 kg/m^3; NEOPRENE_DENSITY chosen 200) floats its
 *  wearer by its volume (its area times its thickness) less its weight; as much of it is under water as SUIT_WET_SHARE
 *  (chosen: the legs and the hips, sitting or lying). Suits (chosen, typical): full 1.9 m^2 of 3.5 mm, spring 1.0 m^2 of
 *  2.5 mm, vest 0.6 m^2 of 1.5 mm. */
export const NEOPRENE_DENSITY = 200, SUIT_WET_SHARE = 0.5;
export const SUITS = Object.freeze({ full: { area: 1.9, thickness: 0.0035 }, spring: { area: 1.0, thickness: 0.0025 }, vest: { area: 0.6, thickness: 0.0015 } });
/** The water a wetsuit puts aside net of its foam's weight (m^3 of water, under water as SUIT_WET_SHARE): suit a SUITS
 *  name or { area, thickness }, or none. */
export function suitLift(suit, rho = SEA.rho) {
  const S = typeof suit === 'string' ? SUITS[suit] : suit;
  return S ? S.area * S.thickness * SUIT_WET_SHARE * (1 - NEOPRENE_DENSITY / rho) : 0;
}
export const PRONE_AREA = 0.42, TORSO_AREA = 0.065;
/** A floating rider's heave: the most the buoyancy grows past rest (m deeper, chosen: the trunk or the back under the
 *  surface to the shoulders), and its damping as a share of critical (chosen: a body with its limbs in the water). */
export const HEAVE_SUB = 0.5, HEAVE_ZETA = 0.5;
/** The board and rider moving up or down through the water drag as a flat plate across the flow (m^2, C_D times area,
 *  chosen: the board's planform, some 0.65 m^2 with the body on it, at a plate's C_D of 1.2, Hoerner). */
export const HEAVE_CDA = 0.8;
/** A plate's drag coefficient across the flow (Hoerner, as HEAVE_CDA takes it), for a board heaving with nobody on it. */
export const PLATE_CD = 1.2;
/** The water a flat plate heaving across its plane carries with it (kg): strip theory, rho pi (w/2)^2 per metre of its
 *  length in open water (a flat plate of width w, Newman 1977, Marine Hydrodynamics, table 4.2), half of it on the free
 *  surface (its high-frequency limit, the image plate missing); for a board, its widths along its length. */
export function plateAddedMass(B, rho = SEA.rho, { surface = true } = {}) {
  if (typeof B === 'string' || !B.halfWidth) B = board(B);
  let ma = 0; const N = 200;
  for (let i = 0; i < N; i++) { const a = B.halfWidth((i + 0.5) / N * B.length); ma += rho * Math.PI * a * a * B.length / N; }
  return surface ? ma / 2 : ma;
}
/** A board's planform (m^2): its outline's area from above. */
export function planform(B) {
  if (typeof B === 'string' || !B.halfWidth) B = board(B);
  let A = 0; const N = 200;
  for (let i = 0; i < N; i++) A += 2 * B.halfWidth((i + 0.5) / N * B.length) * B.length / N;
  return A;
}
// the board's volume in columns from the bottom to the deck (their place along it, their ends' heights and their volume), and its middle
const COLUMNS = new WeakMap();
function columnsOf(B) {
  if (COLUMNS.has(B)) return COLUMNS.get(B);
  const NS = 80, NX = 6, K = 32, C = []; let V = 0;
  for (let i = 0; i < NS; i++) {
    const s = (i + 0.5) * B.length / NS, w = B.halfWidth(s), half = Array.from({ length: K + 1 }, (_, k) => B.section(s, k, 2 * K));
    for (let j = 0; j < NX; j++) {
      const x = (j + 0.5) * w / NX, y = [];
      for (let k = 0; k < K; k++) { const a = half[k], b = half[k + 1]; if ((a[0] - x) * (b[0] - x) <= 0 && a[0] !== b[0]) y.push(a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0])); }
      if (y.length < 2) continue;
      const lo = Math.min(...y), hi = Math.max(...y), v = 2 * w / NX * (hi - lo) * B.length / NS;
      V += v; C.push({ s, lo, hi, v });
    }
  }
  const mid = [0, 0];
  for (const c of C) { c.v *= B.volume / V; mid[0] += c.s * c.v / B.volume; mid[1] += (c.lo + c.hi) / 2 * c.v / B.volume; }
  const out = { C, mid }; COLUMNS.set(B, out); return out;
}
/** How a board lies under a surfer sitting still on still water. Up and down: the board and the rider weigh as much as the water
 *  they put aside (floatDraft's parts, the board's only as far as it is under). About the seat: the rider sits upright, his weight
 *  less his own lift through the seat; the board's weight is at its middle; so the water under the board has to lift it on
 *  balance at the seat, and the board tips, nose out, until it does. The seat behind the board's middle: nose up.
 *  -> { pitch (rad, the stringer's, nose up), depth (m, the bottom under the seat below the surface), waterline (m, the water over
 *  the deck there), area (m^2, what is put aside more for a metre deeper), under (the board's share under water) } */
export function sitting(B, riderMass = 75, rho = SEA.rho, { suit = null, seat = seatOf(B) } = {}) {
  const { C, mid } = columnsOf(B), need = (riderMass + B.mass) / rho - suitLift(suit, rho), limbs = (BODY_SHARE.legs + BODY_SHARE.forearmsHands) * riderMass / LIMB_DENSITY, y0 = B.rocker(seat), t = B.thicknessAt(seat);
  const at = (pitch, depth) => {
    const c = Math.cos(pitch), s = Math.sin(pitch); let V = 0, M = 0;
    for (const q of C) { const h = -depth + (q.s - seat) * s + (q.lo - y0) * c, u = clamp(-h / ((q.hi - q.lo) * c), 0, 1); if (u > 0) { V += u * q.v; M += u * q.v * ((q.s - seat) * c - (q.lo + u / 2 * (q.hi - q.lo) - y0) * s); } }
    const w = Math.max(0, depth - t * c), body = HIP_AREA * Math.min(w, HIP_HEIGHT) + TORSO_AREA * Math.max(0, w - HIP_HEIGHT);
    return { V, moment: M - B.mass / rho * ((mid[0] - seat) * c - (mid[1] - y0) * s), all: V + body + limbs };
  };
  const solve = (lo, hi, low) => { for (let i = 0; i < 32; i++) { const m = (lo + hi) / 2; if (low(m)) lo = m; else hi = m; } return (lo + hi) / 2; };
  const depthAt = pitch => solve(-0.2, 1.2, d => at(pitch, d).all < need);
  const pitch = solve(-0.5, 1.4, p => at(p, depthAt(p)).moment > 0), depth = depthAt(pitch), e = 0.02;
  return { pitch, depth, waterline: depth - t * Math.cos(pitch), area: (at(pitch, depth + e).all - at(pitch, depth - e).all) / (2 * e), under: at(pitch, depth).V / B.volume };
}
const DRAFTS = new WeakMap();
export function floatDraft(B, riderMass = 75, rho = SEA.rho, { suit = null } = {}) {
  if (typeof B === 'string' || !B.halfWidth) B = board(B);
  const done = DRAFTS.get(B) ?? DRAFTS.set(B, new Map()).get(B), key = JSON.stringify([riderMass, rho, suit]);
  if (done.has(key)) return done.get(key);
  const need = (riderMass + B.mass) / rho - suitLift(suit, rho), t = B.thicknessAt(B.length * 0.42);
  // (if the board alone holds them up, it floats partly out: its own draft as a share of its thickness)
  const rest = need - B.volume, deck = rest > 0 ? rest / PRONE_AREA : -t * (1 - need / B.volume), sat = sitting(B, riderMass, rho, { suit });
  const out = Object.freeze({ prone: deck + t, sit: sat.depth, sitPitch: sat.pitch, sitArea: sat.area, waterline: Object.freeze({ prone: deck, sit: sat.waterline }) });
  done.set(key, out); return out;
}
/** How long the rider takes to move between lying and sitting (s, chosen: a surfer swings the legs down and the weight back,
 *  or the chest forward and the legs up, in about half a second to a second). The board's trim, immersion and drag go
 *  from lying's to sitting's over it, a minimum-jerk change, as the weight moves (not the moment the rider decides). */
export const SIT_SHIFT = 0.7;
/** A sitting surfer's legs hanging in the water (chosen: an adult's thigh and shin, some 0.12 m across, 0.85 m below the
 *  deck; a circular cylinder in cross-flow at Re ~1e5 has C_D 1.0 to 1.2, Hoerner). Their drag damps the board's roll and
 *  pitch: an element at depth r of a leg swinging at omega meets 1/2 rho C_D w (omega r)^2 dr, a moment of
 *  1/2 rho C_D w omega^2 L^4 / 4 for each leg (the water round them moving with the swell, not turning: a wave's flow has no
 *  vorticity). */
export const LEG = Object.freeze({ width: 0.12, length: 0.85, cd: 1.1 });
/** The sitting board and rider about the board's long and lateral axes (kg m^2, chosen: a 75 kg rider sat astride, the
 *  trunk's ~45 kg some 0.35 m over the deck, the legs' ~25 kg some 0.4 m under it with the water they carry, the board's
 *  own), and the period at which the rider's balance and the board's buoyancy rock them back to lie with the water
 *  (s, chosen: a sitting surfer rocks with the water at about two seconds). */
export const SIT_INERTIA = Object.freeze({ roll: 13, pitch: 11 }), SIT_PERIOD = 1.8;
/** A hand dragged in the face: a bluff plate (C_D 1.15, Hoerner) of a hand's palm area (0.0145 m^2: an adult's palm and
 *  fingers), a third of it in the water as it skims (chosen). */
export const HAND = Object.freeze({ cd: 1.15, area: 0.0145, wet: 0.33 });
/** The standing rider's drag area in the air (m^2: a crouched person facing the wind, chosen from cyclists' 0.3 to 0.5). */
export const RIDER_AIR_AREA = 0.42;
/** The tightest carve (m: the radius of the board's turn at speed, chosen: a shortboard's rail line). */
export const TURN_RADIUS_MIN = 2.2;
/** Between planing and displacement: planing from Cv 1.0, displacement below 0.6 (Savitsky's range starts at 0.6). */
export const CV_PLANE = [0.6, 1.0];
/** The wetted length over the beam a board lying in the water is shown with (chosen: most of it wet). */
const LIE_LAMBDA = 3;
/** How a paddled board lies (deg, the stringer's pitch, nose up), by its volume: 13.1 - 0.125 a litre, measured (Ekmecic et al.
 *  2017, Ergonomics 60(9): 20 surfers of 75.5 kg, each lying where he chose, on boards of 28.4 to 37.4 L in a flume at a paddling
 *  pace, filmed under water against a level line: 9.55 deg on the smallest, 8.48 on the largest; Nessler et al. 2019 had 12.3
 *  +- 2.3, against the empty board's, the same from 0.6 to 2 m/s). Outside those volumes, their ends' (chosen). */
export const liePitch = B => 13.1 - 0.125 * clamp(B.volume * 1000, 28.4, 37.4);
/** Above the surface by this much (m) the board is in the air (below it its tail is still in the water). */
const AIR_GAP = 0.03;
/** How fast the board's roll and trim follow what the forces ask (s, chosen: a board and a rider rolled rail to rail in about
 *  a third of a second, the nose settling in a fifth). */
export const ROLL_T = 0.12, TRIM_T = 0.07;
/** In the air the rider holds the board's pitching to his feet: its rate dies away over this long (s, chosen). */
export const AIR_PITCH_T = 0.15;
/** How fast the board settles to the surface's turn (s, chosen: it bridges the surface's bumps, so it settles quickly). */
export const NORMAL_T = 0.05;
/** Lying on it, the board and the rider along it turn to the water's slope with their inertia (s): the board's waterplane
 *  gives a pitch stiffness of rho g I_wp, some 1950 N m/rad for a 1.9 m board half a metre wide and two thirds full, against
 *  a lying rider's and the board's ~20 kg m^2 about the middle, a natural rate near 10 rad/s; followed critically damped at
 *  that rate (chosen: the hull's own damping, as a heavily damped float's). */
export const PRONE_NORMAL_T = 0.1;
/** Turned by their own inertia and the water's moment (createRide's inertia), a lying rider and the board under them
 *  about the board's long axis (roll) and across it (pitch), each its own: the rider a uniform elliptic cylinder LIE_BODY
 *  (m: length, width, depth, chosen: an adult lying with the arms at the rails) on the deck, the board a plate, and the
 *  water a flat plate carries turning (Newman 1977, table 4.2: pi/8 rho a^4 a metre about its middle, a its half width, and
 *  its heaving share out along the board for pitch; half of each at the free surface). The water's stiffness is the
 *  waterplane's, rho g I_wp of the board's outline, its damping critical (chosen, as PRONE_NORMAL_T's). Its moment is at
 *  most the load borne at the board's very rail, or its end: past that no water could turn it faster.
 *  -> { inertia, stiffness, rate (rad/s), most (N m, at the weight's load) }, each { roll, pitch }. */
export const LIE_BODY = Object.freeze({ length: 1.7, width: 0.4, depth: 0.24 });
export function lyingTurn(B, riderMass = 75, { lcg = B.length * 0.47, rho = SEA.rho, g = G } = {}) {
  let ip = 0, ir = 0, ap = 0, ar = 0; const N = 200, d = B.length / N, h = LIE_BODY.depth / 2;
  for (let i = 0; i < N; i++) {
    const s = (i + 0.5) * d, a = B.halfWidth(s), z2 = (s - lcg) ** 2;
    ip += 2 * a * z2 * d; ir += 2 / 3 * a ** 3 * d; ap += rho * Math.PI * a * a * z2 * d / 2; ar += rho * Math.PI / 8 * a ** 4 * d / 2;
  }
  const inertia = {
    roll: riderMass * ((LIE_BODY.width / 2) ** 2 / 4 + h * h / 4 + h * h) + B.mass * B.width ** 2 / 12 + ar,
    pitch: riderMass * LIE_BODY.length ** 2 / 12 + B.mass * B.length ** 2 / 12 + ap,
  }, stiffness = { roll: rho * g * ir, pitch: rho * g * ip }, W = (riderMass + B.mass) * g;
  return { inertia, stiffness, rate: { roll: Math.sqrt(stiffness.roll / inertia.roll), pitch: Math.sqrt(stiffness.pitch / inertia.pitch) }, most: { roll: W * B.width / 2, pitch: W * Math.max(lcg, B.length - lcg) } };
}
/** The most the water's support speeds a lying or sitting board's turn to its slope (its load over the weight; landing, the
 *  load is several times the weight for a moment, chosen: a touchdown turns it at most half as fast again). */
export const SUPPORT_MAX = 1.5;
// a critically damped follower of key k on S toward a target (its rate kept in k + 'V'), advanced exactly over dt
function damped(S, k, target, T, dt) {
  const w = 2 / T, ex = Math.exp(-w * dt), e0 = S[k] - target, v0 = S[k + 'V'] ?? 0, b = v0 + w * e0;
  S[k + 'V'] = (v0 - w * b * dt) * ex;
  return target + (e0 + b * dt) * ex;
}
/** Deeper than this under the surface (m) the board is buried (pearled, under a lip): it no longer planes. It goes with
 *  the water, relaxing to its velocity over BURY_T (s, chosen), and floats up or sinks by what it and the rider weigh and put aside.
 *  Lying or sitting they come up so to within BURY_OUT (m) of where they float, not set there from BURY under. */
const BURY = 0.3, BURY_T = 0.15, BURY_OUT = 0.005;
/** The fastest a board meets the water (m/s, chosen: a drop of 5 m): more in one step is a board that has passed into
 *  the water's body between samples, and is held to this. */
const SLAM_MAX = 10;
/** The drag coefficient of a flat hull's section across the flow round its chines (Zarnick 1978: 1 for a flat bottom). */
export const CROSS_CD = 1;
/** A load over this many weights is a blow, not a turn (chosen: a hard carve bears some two to three). */
const STOP_FROM = 3;
/** The flow's share across a swept spray root below which the root counts as swept this far (chosen: the small-angle
 *  theory's thickness grows without bound as the flow runs along the root). */
const SWEEP_MIN = 0.3;

/** Where a standing board that planes reads its water: over its wetted bottom, tail to spray root (lambda b) and rail to rail, at this many Gauss points
 *  along and across (createRide's o.patch: another number, for checks; [0, 0]: the one point under the load). Doubled, both ways, the load and the
 *  slope it rides on change by less than 2 % on swell and on short wind waves (test/unit/surfboard.test.js). */
export const PATCH = Object.freeze([16, 6]);
/** The same for a copy that only looks ahead (surfline's planner, some hundreds of them a tenth of a second, at 60 steps a second): the one point, for its cost
 *  (4 x 2 points took three times as long and held the lines of the stand-in wave no better). The ride itself is never on it. */
export const PATCH_AHEAD = Object.freeze([0, 0]);
/** A point of it counts while its water faces as the water under the load does (the cosine between them) and is no further off the bottom's plane than so much of
 *  its distance from the load (chosen: past some 60 deg, or 40 deg up from the load, it is another fold, a lip, a wall): from none of it to all of it. */
const PATCH_FACING = [0.5, 0.7], PATCH_OFF = [0.9, 0.6], PATCH_STEADY = 0.02;
// Gauss-Legendre's points and weights on 0..1
function gauss(n) {
  return Array.from({ length: n }, (_, i) => {
    let x = Math.cos(Math.PI * (i + 0.75) / (n + 0.5)), dp = 1;
    for (let k = 0; k < 30; k++) { let a = 1, b = 0; for (let j = 1; j <= n; j++) { const c = b; b = a; a = ((2 * j - 1) * x * b - (j - 1) * c) / j; } dp = n * (x * a - b) / (x * x - 1); x -= a / dp; }
    return [(1 - x) / 2, 1 / ((1 - x * x) * dp * dp)];
  });
}

// (m: how far off the water a ride may be put down and be on it after one step)
const SETTLED = 0.3;
// (m: over the water by more than this nothing of a rider or a board is in it, so how much more is not asked)
const OVER_MAX = 2;

/** createRide's options checked by name: one it does not know throws. Returns o. */
export const checkRide = o => known(o, ['t', 'p', 'v', 'heading', 'mass', 'lcg', 'rho', 'nu', 'g', 'wind', 'airArea', 'mode', 'suit', 'heave', 'loose', 'continuous', 'attitude', 'inertia', 'asIs', 'patch', 'fins'], 'createRide');

/** A ride: the board-and-rider on a wave (see the header). */
export function createRide(B, wave, o = {}) {
  if (typeof B === 'string' || !B.halfWidth) B = board(B);
  const rho = o.rho ?? SEA.rho, nu = o.nu ?? SEA.nu, g = o.g ?? G;
  const riderMass = o.mass ?? 75, m = riderMass + B.mass, drafts = floatDraft(B, riderMass, o.rho ?? SEA.rho, { suit: o.suit ?? null });
  // (o.heave: lying or sitting, float on the buoyancy, heaving with the swell, rather than held on the surface as a board
  // under way is; for surfers waiting and paddling about. Without it a lying board is held on the water's surface: so the
  // line's take-off is the board held on the face, not floated there. Floated, a take-off on the stand-in wave catches as
  // well (0.50 s against 0.55 s) but leaves the tube's check at its edge; on a real barrel it waits for a bake with the
  // take-off inside it. The route to a floated take-off: the paddler's thrust and the face's slope bringing the board up to
  // the wave's speed.)
  const heave = !!o.heave;
  // (o.loose, floated: a board with nobody on it, let go in a wipeout: heaved by its own buoyancy, its waterplane its
  // planform and at most its whole volume under, against its mass and the water it carries heaving (plateAddedMass), and
  // dragged across the flow as a plate of its planform (PLATE_CD); rather than as a rider lying on it (PRONE_AREA,
  // HEAVE_SUB, HEAVE_CDA: a light board under those lifted by a rider's buoyancy and flung))
  const loose = heave && !!o.loose, looseA = loose ? planform(B) : 0, looseMa = loose ? plateAddedMass(B, rho) : 0;
  // (o.continuous: the board's heading kept in the plane it is shown lying in (its followed normal), not the water's under
  // it this step: its pose then never jumps where the two differ, as when the rider stands up in the air over a steep face
  // (the lying pose keeps the way over the ground, the standing one the heading projected) or the board lands flat from a
  // steep pitch (the heading laid on the new water at once while the board is still turning to it))
  const continuous = !!o.continuous;
  // (o.inertia: lying, the board and rider turn to the water's slope as their inertia and the water's largest moment
  // allow, about each axis its own (lyingTurn), rather than both at PRONE_NORMAL_T's rate however far off the slope is)
  const turning = o.inertia ? lyingTurn(B, riderMass, { rho, g }) : null;
  // (lying or sitting from the start, the board already lies as they lay it)
  // (sitting: the stringer's pitch as the water balances it (sitting), given as the trim pose() lays it by: the chord's to the root)
  const seat = seatOf(B), sitRoot = clamp(LIE_LAMBDA * B.width * 0.85, 0.2, B.length * 0.85), sitTrim = (drafts.sitPitch + Math.atan2(B.rocker(sitRoot) - B.rocker(0), sitRoot)) / DEG;
  const lieTrim = liePitch(B) + Math.atan2(B.rocker(sitRoot) - B.rocker(0), sitRoot) / DEG;
  const trim0 = o.mode === 'sit' ? sitTrim : o.mode === 'prone' ? lieTrim : 3;
  const S = {
    t: o.t ?? 0, p: (o.p ?? [0, 0, 0]).slice(), v: (o.v ?? [0, 0, 0]).slice(), h: unit(o.heading ?? [0, 0, 1]), n: [0, 1, 0],
    roll: 0, rollTarget: 0, rollV: 0, sit: (o.mode ?? 'stand') === 'sit' ? 1 : 0, sitMove: null, sitUp: null, sitW: [0, 0, 0], trim: trim0, trimShown: trim0, trimShownV: 0, lambda: o.mode === 'sit' ? LIE_LAMBDA : 2, lambdaShown: o.mode === 'sit' ? LIE_LAMBDA : 2, lambdaShownV: 0, beam: B.width * 0.85, load: m * g, loadRaw: m * g, airborne: false, onWater: true, mode: o.mode ?? 'stand',
    speed: 0, drag: 0, lateral: 0, grip: 0, skid: 0, slam: 0, buried: false, savitsky: null, relative: [0, 0, 0], water: [0, 0, 0], depthBelow: 0,
    lcg: o.mode === 'sit' ? seat : o.lcg ?? 0.6, curvature: 0, yawRate: 0, stall: 0, handForce: [0, 0, 0], immersion: 0.02, airTime: 0, cv: 0,
  };
  const smp = { d: 0, n: [0, 1, 0], u: [0, 0, 0] }, read = readKnown(wave, S);   // (dug in deeper than the wave holds a velocity, it goes on with the last it knew)
  const wind = o.wind ?? [0, 0, 0], airArea = o.airArea ?? RIDER_AIR_AREA;
  // settle onto the surface at the start (o.asIs: not, it goes on from another ride, wherever that is: afloat a little off the surface, in the air
  // under a lip, dug in)
  read(S.t, S.p[0], S.p[1], S.p[2], smp);
  if (!o.asIs) {
    S.p = sub(S.p, mul(smp.n, smp.d));
    // (a wave may tell its distance only so far from its surface (a 3D run's fields, 0.6 m): put down further off, the board is brought on until
    // it is on the water, straight down or up, or it would start in the air over a trough and fall)
    if (Math.abs(smp.d) > SETTLED) for (let i = 0; i < 60; i++) { read(S.t, S.p[0], S.p[1], S.p[2], smp); if (!(Math.abs(smp.d) > 0.02)) break; S.p[1] -= smp.d; }
    if (!(Math.abs(smp.d) <= SETTLED)) throw new Error(`createRide: no water found to start on at ${S.t} s, ${S.p.map(v => +v.toFixed(2)).join(', ')} (still ${smp.d} m off it)`);
  }
  S.n = smp.n.slice(); S.h = unit(tangent(S.h, S.n));
  // (o.attitude: { n, roll, trim }: the board's shown normal, roll (deg) and trim (deg) to start from, as another ride
  // left it (a board let go in a wipeout goes on from the pose it had), its heading laid in that plane)
  if (o.attitude) {
    const A = o.attitude;
    if (A.n) { S.nShown = unit(A.n); S.nF = S.nShown.slice(); S.nShownV = [0, 0, 0]; S.nFV = [0, 0, 0]; S.h = unit(tangent(o.heading ?? S.h, S.nShown), S.h); }
    if (A.roll != null) { S.roll = A.roll; S.rollTarget = A.roll; }
    if (A.trim != null) { S.trimShown = A.trim; }
  }
  if (!o.v) S.v = smp.u.slice();

  // ---- the water under a planing board, read over its wetted bottom and not at the one point under its load: height, slope and velocity the means over the same
  // points, so waves shorter than the wetted length are bridged and a plane or a long swell is read as it is. The weight along it goes as a power of the
  // distance from the tail (or, the load further aft than the middle, from the root), the power that puts its middle at the load, where the lift's is.
  // S.wetted (0..1): how much of lambda b is wetted: as the lift has it (C_L ~ lambda^0.5: 1 + e / h of it, e how deep it is in), as far as it planes; it shrinks as
  // the board leaves the water and grows no faster than the water runs along it. At nought, off the water and touching down, this is the one point.
  if (o.patch && !(o.patch.length === 2 && o.patch.every(v => Number.isInteger(v) && v >= 0 && v <= 64))) throw new Error(`createRide: patch must be two whole numbers from 0 to 64, got ${o.patch}`);
  const [along, across] = o.patch ?? PATCH, gs = along ? gauss(along) : [], gw = across ? gauss(across) : [], pt = outOf();
  const wets = cv => clamp(1 - smp.d / planeImm(), 0, 1) * smoothstep(CV_PLANE[0], CV_PLANE[1], cv);
  function overPatch(t, p) {
    if (S.mode !== 'stand' || !along) return;
    S.wetted ??= wets(len(tangent(sub(S.v, smp.u), smp.n)) / Math.sqrt(g * S.beam));
    if (!(S.wetted > 0)) return;
    const d0 = smp.d, n0 = smp.n.slice(), u0 = smp.u.slice(), q = sub(p, mul(n0, d0)), up = S.nShown ?? n0, h = unit(tangent(S.h, up), S.h), l = cross(up, h);
    const L = clamp(S.lambda * S.beam, 0.05, B.length * 0.9), at = clamp(S.lcg / L, 0.2, 0.85), aft = at < 0.5, a = aft ? 1 - at : at, e = (2 * a - 1) / (1 - a);
    // The slope's mean is taken from heights and not from the normals: ripples of a few centimetres, steep and hardly high, would need hundreds of points to go
    // out of the normals' mean. First a parabola each way through the heights, least squares (a plane would not do: the points lie to one side of the load, and on
    // curved water it takes the slope there), steadied by the normals' mean and no curve as much as heights PATCH_STEADY apart would tell; then what of the slope's
    // mean it leaves out, by parts: integral w dr/ds = [w r] - integral w' r, r the heights over it, along (w nought at the tail) and across (w the same)
    let all = 0, sum = 0, z1 = 0; const n = [0, 0, 0], u = [0, 0, 0], mean = [0, 0, 0, 0, 0], rows = [], len1 = L * S.wetted, wide = S.beam * S.wetted;
    const look = (x, z, w0) => {
      const s = ((aft ? 1 - x : x) * L - S.lcg) * S.wetted, c = (z - 0.5) * wide;
      read(t, q[0] + h[0] * s + l[0] * c, q[1] + h[1] * s + l[1] * c, q[2] + h[2] * s + l[2] * c, pt, false);
      const w = w0 * smoothstep(PATCH_FACING[0], PATCH_FACING[1], dot(pt.n, n0)) * smoothstep(-PATCH_OFF[0], -PATCH_OFF[1], -Math.abs(pt.d) / (Math.hypot(s, c) + 0.02));
      return [w, -pt.d / Math.max(dot(pt.n, up), 0.3), [s, c, s * s / 2, s * c, c * c / 2]];
    };
    for (const [x, wx] of gs) for (const [z, wz] of gw) {
      const w0 = wx * wz * x ** e, r = look(x, z, w0), [w, y, f] = r; r.push(w / w0 * wx * wz * e * x ** (e - 1));
      all += w0; rows.push(r); if (!(w > 0)) continue;
      sum += w; z1 += w * y; for (let k = 0; k < 5; k++) mean[k] += w * f[k];
      for (let k = 0; k < 3; k++) { n[k] += w * pt.n[k]; u[k] += w * pt.u[k]; }
    }
    if (!(sum > 0)) return;
    z1 /= sum; for (let k = 0; k < 5; k++) mean[k] /= sum;
    const M = unit(n, n0), mu = Math.max(dot(M, up), 0.3), k2 = PATCH_STEADY * PATCH_STEADY, A = mean.map((_, k) => mean.map((__, j) => (j !== k ? 0 : k < 2 ? k2 : k2 * k2 / 4))), Y = [-dot(M, h) / mu * k2, -dot(M, l) / mu * k2, 0, 0, 0];
    for (const [w, y, f] of rows) for (let k = 0; k < 5; k++) { const g1 = w / sum * (f[k] - mean[k]); Y[k] += g1 * (y - z1); for (let j = 0; j < 5; j++) A[k][j] += g1 * (f[j] - mean[j]); }
    for (let k = 0; k < 5; k++) for (let i = k + 1; i < 5; i++) { const g1 = A[i][k] / A[k][k]; for (let j = k; j < 5; j++) A[i][j] -= g1 * A[k][j]; Y[i] -= g1 * Y[k]; }
    for (let k = 4; k >= 0; k--) { for (let j = k + 1; j < 5; j++) Y[k] -= A[k][j] * Y[j]; Y[k] /= A[k][k]; }
    const over = ([w, y, f], W) => W * (y - z1 - f.reduce((a, v, k) => a + Y[k] * (v - mean[k]), 0)), wd = gs.reduce((a, [x, wx]) => a + wx * e * x ** (e - 1), 0) || 1;
    let R0 = 0, R1 = 0;
    for (const v of rows) R0 -= over(v, v[3] / (e > 0 ? wd : 1));
    for (const [z, wz] of gw) { const v = look(1, z, wz); R0 += over(v, v[0]); }
    for (const [x, wx] of gs) for (const side of [0, 1]) { const v = look(x, side, wx * x ** e); R1 += (side ? 1 : -1) * over(v, v[0]); }
    // (all of w along x: 1 / (e + 1); with no peak (e nought) the tail's end counts as the root's)
    if (!(e > 0)) for (const [z, wz] of gw) { const v = look(0, z, wz); R0 -= over(v, v[0]); }
    const bs = Y[0] + (aft ? -1 : 1) * R0 * (e + 1) * len1 / (len1 * len1 + k2), bc = Y[1] + R1 * (e + 1) * wide / (wide * wide + k2), N = unit(sub(sub(up, mul(h, bs)), mul(l, bc)), n0);
    // (the height: the points' mean, their middle brought to the load along the slope. A plane is read exactly, whichever points are left; with hardly any, the one point)
    const D = d0 * dot(n0, N) - (z1 - bs * mean[0] - bc * mean[1]) * dot(N, up), m1 = smoothstep(0, 0.25, sum / all), N1 = unit(add(mul(n0, 1 - m1), mul(N, m1)), n0);
    smp.d = d0 + (D - d0) * m1;
    for (let k = 0; k < 3; k++) { smp.n[k] = N1[k]; smp.u[k] = u0[k] + (u[k] / sum - u0[k]) * m1; }
  }

  // what the water resists a standing board's sinking into it with, N s/m of it (w, m/s, into the water; V its speed along it): strip by strip as a planing
  // hull's (Zarnick 1978, DTNSRDC-78/032; von Karman 1929 and Wagner 1932 for the added mass): each strip of water the flat bottom meets is set going down with
  // it, rho pi b^2 / 8 a metre (one side of a plate b wide), at V sin(trim) + w; it is left behind at the tail with that (V of it a second), new water is met as the
  // wetted length grows (by 1 / sin(trim) of what it sinks, to the whole board; the trim the board has, held in the air), and round the rails it drags as a plate across a flow, CROSS_CD. The water already
  // carried along takes its share of that last (von Karman's momentum, m / (m + a L)); its inertia otherwise is left out, and water over the deck. What is there with no sinking is the lift.
  function entering(e, h, V, w) {
    const b = S.beam, a = rho * Math.PI * b * b / 8, L0 = S.lambda * b, full = B.length * 0.95, L1 = L0 * Math.max(0, 1 + e / h), L = Math.min(full, L1), st = Math.max(Math.sin(S.trimShown * DEG), AIR_GAP / L0), vt = V * st, s = Math.max(0, w);
    return a * V + rho * CROSS_CD * b * L * (vt + s / 2) + (L1 < full && s > 0 ? a * (vt + s) / st * m / (m + a * L) : 0);
  }

  // the board's drag this moment: planing (Savitsky) or displacement, blended by Cv
  // the planing hull's transom's immersion under the surface's reference (lambda b sin(trim), m; a hair, AIR_GAP, at least)
  // (by the trim it has, which is held in the air and follows the load over TRIM_T, not the one it would come to: off the water that is next to none, and the
  // touchdown would come and go)
  const planeImm = () => Math.max(AIR_GAP, Math.min(0.15, S.lambda * S.beam * Math.sin(S.trimShown * DEG)));
  // how far it planes at its speed (0..1): standing or lying; sitting, the legs in the water hold it to displacement
  const planes = (cv, prone) => smoothstep(CV_PLANE[0], CV_PLANE[1], cv) * (prone ? 1 - S.sit : 1);
  function hullDrag(V, load, lcg) {
    let b = S.beam;
    const prone = S.mode === 'prone' || S.mode === 'sit';
    const disp = 0.5 * rho * V * V * PRONE_DRAG_AREA * (prone ? 1 + 2 * S.sit : 2);
    const cv = V / Math.sqrt(g * b);
    S.cv = cv;
    // (sitting, the legs in the water hold it to displacement; lying, carried fast enough it planes, as standing does)
    const trim0 = prone ? lieTrim + (sitTrim - lieTrim) * S.sit : 8, lambda0 = LIE_LAMBDA;
    if ((prone && S.sit >= 1) || cv <= CV_PLANE[0] || load <= 1) { S.savitsky = null; S.trim = trim0; S.lambda = lambda0; S.lies = { trim: trim0, lambda: lambda0, beam: B.width * 0.85 }; return disp; }
    // the beam over the wetted part (from the tail to the spray root, lambda b), twice round
    let sv = null;
    // (past the steepest trim a planing surface can carry its load at there is no planing solution: the forces are taken
    // there, PLANING_TRIM_MAX)
    const trimMax = PLANING_TRIM_MAX;
    for (let k = 0; k < 2; k++) { sv = savitsky({ load, speed: V, beam: b, lcg, deadrise: B.deadrise, rho, nu, g, trimMax }); b = B.beamOver(0, clamp(sv.lambda * b, 0.15, B.length * 0.9)); }
    sv = savitsky({ load, speed: V, beam: b, lcg, deadrise: B.deadrise, rho, nu, g, trimMax });
    S.beam = b; S.savitsky = sv; S.trim = clamp(sv.trim, 0.5, 20); S.lambda = sv.lambda;
    // (as far as he is lying: sitting down or lying down at speed, it comes off or onto the plane with his legs)
    const a = planes(cv, prone), up = Math.min(a, dynamicShare(sv.lambda, cv)), over = (p, q) => p + (q - p) * up;
    // (how a lying board lies comes over from floating to planing with the share of its lift that is its speed's: a paddler's 2 m/s does
    // not flatten it, measured, liePitch. The forces are not taken from it)
    S.lies = prone ? { trim: over(trim0, S.trim), lambda: over(lambda0, sv.lambda), beam: over(B.width * 0.85, b) } : { trim: S.trim, lambda: sv.lambda, beam: b };
    return disp * (1 - a) + sv.drag * a;
  }

  // the board put as it lies at the speed it has through the water now (out of a duck-dive, which it went into at another): the shown trim and wetted length at
  // rest there; what the forces go on from is left as it was
  function layDown() {
    const { beam, trim, lambda, savitsky: sv } = S;
    read(S.t, S.p[0], S.p[1], S.p[2], smp);
    hullDrag(Math.hypot(...tangent(sub(S.v, smp.u), smp.n)), Math.max(Math.hypot(S.load, S.lateral), 1), S.lcg);
    Object.assign(S, { beam, trim, lambda, savitsky: sv, trimShown: S.lies.trim, trimShownV: 0, lambdaShown: S.lies.lambda, lambdaShownV: 0 });
  }

  // what the board and the rider put aside more than they weigh (kg) with the reference e (m) under the surface: lying or sitting, their waterplane's
  // water for every metre under where they float (the reference then on the surface: floatDraft); standing, the board's and as much of the rider as is
  // under, the legs as far as they stand in it, the hips' and the trunk's sections over them: a board does not carry him, he goes down to the chest.
  // At most all of both.
  const spareAll = rho * (B.volume + riderMass / (BODY_DENSITY * SEA.rho) + suitLift(o.suit ?? null, rho)) - m;
  function spare(e) {
    if (S.mode !== 'stand') return Math.min(rho * (PRONE_AREA + (drafts.sitArea - PRONE_AREA) * S.sit) * e, spareAll);
    const w = e - B.thicknessAt(S.lcg), hips = LEG.length, legs = BODY_SHARE.legs * riderMass / LIMB_DENSITY * clamp(w / hips, 0, 1);
    return Math.min(rho * (B.volume + legs + HIP_AREA * clamp(w - hips, 0, HIP_HEIGHT) + TORSO_AREA * Math.max(0, w - hips - HIP_HEIGHT)) - m, spareAll);
  }

  // the water a standing board has dug into, read at its surface: smp's normal and velocity the nearest surface point's, its
  // distance the way there. A field's own distance is right at the surface and only roughly told under it (a solve's level
  // set, 0.3 m under it, read up to 0.5 m), and the water some way under does not move as the surface does.
  function toSurface(t, p) {
    let q = p;
    for (let i = 0; i < 8 && Math.abs(smp.d) > 0.005; i++) { q = sub(q, mul(smp.n, smp.d)); read(t, q[0], q[1], q[2], smp); }
    if (q === p) return;
    if (Math.abs(smp.d) <= 0.02) smp.d = -len(sub(p, q)); else read(t, p[0], p[1], p[2], smp);
  }

  function step(dt, c = {}) {
    let rolled = false;
    S.mode = c.mode ?? S.mode;
    const wasOnWater = S.onWater;
    // the rider's weight moving between lying and sitting (SIT_SHIFT, minimum-jerk; a change of mind midway starts from
    // where the weight is)
    const sitWant = S.mode === 'sit' ? 1 : 0;
    if (S.mode !== 'prone' && S.mode !== 'sit') { S.sit = sitWant; S.sitMove = null; }
    else if (!S.sitMove ? S.sit !== sitWant : S.sitMove.to !== sitWant) S.sitMove = { from: S.sit, to: sitWant, t0: S.t, lcg: S.lcg };
    // (sitting, it is at the seat, whatever c.lcg says.)
    // (his weight's place on the board goes with it: the board slides under him over the same time, not half a metre in one step)
    const lcgWant = S.mode === 'sit' ? seat : c.lcg ?? S.lcg;
    if (S.sitMove) { const M = S.sitMove, u = (S.t + dt - M.t0) / SIT_SHIFT, a = smoother(u); S.sit = M.from + (M.to - M.from) * a; S.lcg = M.lcg + (lcgWant - M.lcg) * a; if (u >= 1) S.sitMove = null; }
    else S.lcg = lcgWant;
    S.curvature = clamp(c.curvature ?? 0, -1 / TURN_RADIUS_MIN, 1 / TURN_RADIUS_MIN);
    S.stall = clamp(c.stall ?? 0, 0, 1);
    const t = S.t;
    read(t, S.p[0], S.p[1], S.p[2], smp);
    // (the step before read this water over the bottom where it ended, but for what the water's push moved the board since: millimetres along the normal, to the
    // same places of the surface. Not read twice)
    const had = S.wetted > 0 && S.mode === 'stand' ? S.under : null;
    if (had && had.t === t && len(sub(had.p, S.p)) < 0.02) { smp.n = had.n.slice(); smp.u = had.u.slice(); } else overPatch(t, S.p);
    const F = [0, -m * g, 0];
    // an extra force on the board and rider (N): the legs sculling to hold a place, a leash
    if (c.force) for (let k = 0; k < 3; k++) F[k] += c.force[k];
    let n = S.onWater ? smp.n.slice() : S.n;
    // air drag on the rider (standing) against the wind
    if (S.mode === 'stand' && airArea > 0) { const a = sub(S.v, wind), sa = len(a); for (let k = 0; k < 3; k++) F[k] -= 0.5 * AIR.rho * airArea * sa * a[k]; }
    S.handForce = [0, 0, 0];
    if (S.onWater) {
      S.water = smp.u.slice();
      const h = unit(tangent(S.h, n), S.h), l = cross(n, h);
      const w = sub(S.v, smp.u), wt = tangent(w, n), V = len(wt);
      S.relative = wt; S.speed = V;
      const wh = dot(wt, h), wl = dot(wt, l);
      // the hull's drag along the relative velocity: the planing force normal to the bottom carries the surface's support
      // and, rolled onto the rail, the side force of the turn too (the turn's cost)
      // (stepped implicitly, as backward Euler steps a drag of that size at that speed: D / (1 + D dt / (m V)); it slows the
      // board through the water and never reverses it within a step, however stiff a slam's load makes it)
      const D0 = hullDrag(V, Math.max(Math.hypot(S.load, S.lateral), 1), S.lcg), D = V > 1e-6 ? D0 / (1 + D0 * dt / (m * V)) : 0;
      S.drag = D;
      if (V > 1e-6) for (let k = 0; k < 3; k++) F[k] -= D * wt[k] / V;
      // a hand in the face
      if (S.stall > 0) {
        const hu = c.handWater ?? smp.u, hv = c.handVel ?? S.v, rel = sub(hv, hu), sr = len(rel);
        const f = 0.5 * rho * HAND.cd * HAND.area * HAND.wet * S.stall * sr;
        S.handForce = mul(rel, -f);
        for (let k = 0; k < 3; k++) F[k] += S.handForce[k];
      }
      // paddling (prone): along the heading
      // (c.effort, 0..1: the stroke's push at that effort for the speed through the water, PADDLE; c.thrust: a push in N)
      const push = S.mode !== 'prone' ? 0 : c.effort != null ? paddleThrust(Math.max(0, wh), c.effort) : c.thrust ?? 0;
      S.paddle = push;
      if (push) for (let k = 0; k < 3; k++) F[k] += push * h[k];
      // across: the rails and the fins hold the board on its line and give the turn
      const Fn = F.slice(), along = dot(Fn, l);   // what else pushes across the board (gravity, drag)
      const want = m * S.curvature * wh * Math.abs(wh) - along;
      const finSlope = 2 * Math.PI * 1.4 / (2 + Math.sqrt(1.4 * 1.4 + 4));      // Helmbold, a thruster's fins' aspect ~1.4
      const finCap = 0.5 * rho * V * V * B.finArea * FIN_CL_MAX, slip = Math.atan2(wl, Math.max(Math.abs(wh), 1e-3));
      const finHold = -0.5 * rho * V * V * B.finArea * finSlope * slip;            // the fins' lift against the slip
      const want2 = want + clamp(finHold, -finCap, finCap);
      const cap = Math.max(S.load, 0) * Math.tan(ROLL_MAX * DEG) + finCap;
      const Fl = clamp(want2, -cap, cap);
      S.finCap = finCap; S.lateral = Fl; S.grip = Math.abs(want2) / Math.max(cap, 1e-6); S.skid = Math.max(0, Math.abs(want2) - cap);
      for (let k = 0; k < 3; k++) F[k] += Fl * l[k];
      // (standing, the rider rolls the board onto the rail the turn needs; lying or sitting on its middle, nobody does: the
      // rails and fins still hold it, level)
      rolled = true;
      // the heading turns with the rail's line
      S.yawRate = S.curvature * wh;
      // (continuous: the heading turned in the plane it is shown in, about its normal, not laid on this step's water first:
      // laid on one plane here and on the other at the step's end, it would creep toward where the two planes meet)
      S.h = continuous && S.nShown ? unit(rotAbout(S.h, S.nShown, S.yawRate * dt), S.h) : unit(rotAbout(h, n, S.yawRate * dt), h);
    } else {
      S.airTime += dt; S.yawRate = 0;
    }
    // move
    const v1 = add(S.v, mul(F, dt / m)), p1 = add(S.p, mul(v1, dt));
    read(t + dt, p1[0], p1[1], p1[2], smp);
    if (S.mode === 'stand' && smp.d < 0) toSurface(t + dt, p1);
    overPatch(t + dt, p1);
    // (what of the bottom is wetted next)
    const under = S.wetted > 0 ? { t: t + dt, p: p1, n: smp.n.slice(), u: smp.u.slice() } : null;
    const wetNext = S.mode === 'stand' && along ? Math.min(wets(S.cv), (S.wetted ?? 0) + S.speed * dt / Math.max(S.lambda * S.beam, 0.05)) : 0;
    S.slam = 0;
    if (heave && (S.mode === 'prone' || S.mode === 'sit')) {
      // lying or sitting (o.heave), the board and rider float: not held on the surface but heaved by their buoyancy, which grows by
      // rho g A a metre deeper (A the waterplane: the body's planform lying, the trunk's section and the board's where it comes out, sitting) and is all of
      // them at rest with the reference on the surface (the shown draft is under it), nought once they are out of the
      // water, at most HEAVE_SUB deeper's worth; damped critically by HEAVE_ZETA against the water's own rise and fall.
      // A steep front lifts them over HEAVE's period, not in a step, and a crest falling away is followed, not flown off.
      const A = loose ? looseA : PRONE_AREA + (drafts.sitArea - PRONE_AREA) * S.sit, k = rho * g * A, draft = drafts.prone + (drafts.sit - drafts.prone) * S.sit;
      // (loose: the inertia across the surface the board's and the water's it carries, mh; its lift at most its volume's)
      // (how far over the water it is, where the wave tells its distance only near its surface: a clamped 0.6 m would hold a
      // sitting rider up at any height by the lift he has there)
      let over = smp.d;
      if (over > SETTLED) { const q = p1.slice(), far = outOf(); q[1] -= over; for (let i = 0; i < 8 && over < OVER_MAX; i++) { wave.sample(t + dt, q[0], q[1], q[2], far); if (!(far.d > 0.02)) break; over += far.d; q[1] -= far.d; } }
      // (out of the water the board carries none of it: it falls as it is)
      const e = -over, mh = m + (e > -draft ? looseMa : 0), lift = clamp(m * g + k * e, 0, loose ? B.volume * rho * g : m * g + k * HEAVE_SUB), c = 2 * HEAVE_ZETA * Math.sqrt(k * mh);
      // (the water's push is along its surface's normal: on a face it pushes the board down the slope as well as up)
      // (in the water, the board flat across the flow drags too: HEAVE_CDA)
      // (the damping and the drag on the velocity as it was, not on gravity's step of it: at rest they are nought)
      // (the damping and the drag at most stop the motion through the water within the step, never reverse it: a light
      // board, let go, is not flung back by its own drag)
      const n1 = smp.n, wn = dot(sub(S.v, smp.u), n1), damp = e > -draft ? c * wn + 0.5 * rho * (loose ? PLATE_CD * looseA : HEAVE_CDA) * Math.abs(wn) * wn : 0;
      const fn = lift - (Math.abs(damp) * dt / mh > Math.abs(wn) ? wn * mh / dt : damp);
      // (loose: across the surface the forces move the board and the water it carries, along it the board alone)
      const v2 = loose ? add(add(S.v, mul(sub(F, mul(n1, dot(F, n1))), dt / m)), mul(n1, (dot(F, n1) + fn) * dt / mh)) : add(v1, mul(n1, fn * dt / m));
      S.v = v2; S.p = add(S.p, mul(v2, dt)); S.n = smp.n.slice();
      const wasOn = S.onWater;
      S.onWater = e > -draft; S.airborne = !S.onWater; S.buried = false; S.loadRaw = lift;
      if (S.onWater && !wasOn) { S.slam = Math.max(0, -dot(sub(v1, smp.u), n1)); S.airTime = 0; }
    } else if (smp.d < -BURY || (S.buried && smp.d < -BURY_OUT && S.mode !== 'stand')) {
      // under the water (pearled, under a lip, held down): no planing; it goes with the water (its velocity relaxing to the
      // water's over BURY_T) and floats up through it, or sinks, by what the board and the rider put aside more than they weigh (spare)
      S.buried = true; S.onWater = false; S.airborne = false; S.loadRaw = 0; const deep = -smp.d;
      read(t + dt, p1[0], p1[1], p1[2], smp);   // (the water about it, not the surface's)
      const a = Math.min(1, dt / BURY_T), lift = S.mode === 'off' ? B.volume * rho * g / m : g * spare(deep) / m;
      S.v = add(add(S.v, mul(sub(smp.u, S.v), a)), mul(smp.n, lift * dt));
      S.p = add(S.p, mul(S.v, dt)); S.n = smp.n.slice();
    } else if (S.mode === 'stand' && -smp.d > -planeImm()) {
      S.buried = false;
      // standing and planing, the hull answers its water as a planing hull does, not in a step: its lift grows with its
      // immersion as the square root of its wetted length (Savitsky's lift at planing speeds, C_L ~ lambda^0.5), from nought
      // with its transom out of the water (the reference h = lambda b sin(trim) over the surface) to what holds it on a plane
      // at the reference (its weight across the face) and on as it goes deeper (a turn's or a landing's extra load);
      // and against its sinking by the water it has to set going (entering, below). A ripple quicker than its heave (some 0.1 s) is bridged
      // rather than slammed into. However deep, it is stopped by those forces alone, over the time the water takes to give way, and comes
      // back up by that lift, never set back on the surface.
      const n1 = smp.n, h = planeImm(), e = -smp.d, ny = Math.max(n1[1], 0.05), lift = m * g * ny * Math.sqrt(Math.max(0, 1 + e / h));
      const wn = dot(sub(v1, smp.u), n1);
      // (taken at the step's end, backward Euler: it slows the board through the surface and never turns it back, however short the step)
      const c = entering(e, h, len(tangent(sub(S.v, smp.u), n1)), -wn), dv = Math.max(0, (lift - c * wn) * dt / (m + c * dt));
      if (!S.onWater) { S.slam = Math.max(0, -wn); S.airTime = 0; S.landing = true; }
      if (wn + dv >= 0) S.landing = false;
      S.onWater = true; S.airborne = false; S.loadRaw = dv * m / dt;
      S.v = add(v1, mul(n1, dv)); S.p = add(S.p, mul(S.v, dt)); S.n = n1.slice();
    } else if (smp.d <= 0) {
      S.buried = false;
      // on the water: held on its surface; the velocity into it (relative to the water's) taken away by the surface's push
      // (it only pushes: a board leaving the water is let go)
      const n1 = smp.n, vin = Math.max(Math.min(dot(sub(v1, smp.u), n1), 0), -SLAM_MAX);
      if (!S.onWater) { S.slam = -vin; S.airTime = 0; }
      S.onWater = true; S.airborne = false;
      S.loadRaw = -m * vin / dt;
      S.v = add(v1, mul(n1, -vin)); S.p = sub(p1, mul(n1, smp.d)); S.n = n1.slice();
    } else if (S.onWater && smp.d < AIR_GAP) {
      S.buried = false;
      // a hair above the surface (its tail still in: the contact sits a few centimetres under the surface's reference):
      // still riding, but nothing holds it down; gravity brings it back
      S.loadRaw = 0; S.v = v1; S.p = p1; S.n = smp.n.slice();
    } else {
      S.onWater = false; S.airborne = true; S.loadRaw = 0; S.buried = false;
      S.v = v1; S.p = p1;
    }
    S.wetted = S.onWater ? wetNext : 0; S.under = under;
    // the load the bottom carries, smoothed over 50 ms (the projection's impulses are step by step)
    S.load += (S.loadRaw - S.load) * Math.min(1, dt / 0.05);
    // (how hard he is being stopped: the speed the water's push has taken from him, over his weight's, while it bears more
    // than STOP_FROM weights, or, touching down, from then until he sinks no further, m/s; let go once it bears less. A landing's; a turn's steady load is under it)
    { const borne = S.loadRaw / m; S.stopped = borne > STOP_FROM * g || (S.landing && S.onWater && borne > g) ? (S.stopped ?? 0) + (borne - g) * dt : (S.stopped ?? 0) * Math.exp(-dt / 0.05); }
    // (the roll the turn asks, from the side force the rails gave and the load as it now is)
    // (o.fins: less the share of it the fins hold, as far as they can; and against the weight across the face, not the load of the moment, as heeled() has it:
    // nobody rolls their board further because a trough has made it light)
    if (rolled) S.rollTarget = S.mode !== 'stand' ? 0 : clamp((o.fins == null ? Math.atan2(S.lateral, Math.max(S.load, 1))
      : Math.atan2(S.lateral - clamp(o.fins * S.lateral, -S.finCap, S.finCap), m * g * Math.max((S.nShown ?? S.n)[1], 0.05))) / DEG, -ROLL_MAX, ROLL_MAX);
    // the board's roll and trim as it really turns: the board and the rider on it have inertia, so the rail is rolled and the
    // nose lifted toward what the forces ask over ROLL_T and TRIM_T (critically damped, advanced exactly)
    S.roll = damped(S, 'roll', S.rollTarget ?? S.roll, ROLL_T, dt);
    // (the trim, as the slope: the planing moment turns the board to its running trim as far as the water holds it; in the
    // air nothing does, and a standing or lying rider holds the board's pitching to his feet, its rate dying away over
    // AIR_PITCH_T; landing, it is turned through the touchdown)
    { const sup = S.onWater ? clamp(S.load / (m * g), 0, SUPPORT_MAX) : 0, w = 2 / TRIM_T;
      S.trimShownV = (S.trimShownV ?? 0) + sup * (-w * w * (S.trimShown - (S.lies?.trim ?? S.trim)) - 2 * w * (S.trimShownV ?? 0)) * dt;
      if (!S.onWater) S.trimShownV *= Math.exp(-dt / AIR_PITCH_T);
      S.trimShown += S.trimShownV * dt; }
    S.lambdaShown = damped(S, 'lambdaShown', S.lies?.lambda ?? S.lambda, TRIM_T, dt);
    // the surface the board lies on, as the board feels it: the normal averaged along its length (it bridges bumps and
    // creases shorter than itself) and followed over NORMAL_T
    // What turns a lying or sitting board to the water's slope is the hull's contact: the turn goes with the support the
    // water gives (its load over the weight, at most SUPPORT_MAX): nought in the air, where the board keeps the turn it
    // had, and rising through a landing's touchdown. Standing, the board is laid on the slope over NORMAL_T.
    const lying = S.mode === 'prone' || S.mode === 'sit';
    if (S.onWater || !S.nShown || lying) {
      let want = S.nF ?? S.nShown ?? S.n;
      if (S.onWater || !S.nShown) {
        const h0 = unit(tangent(S.h, S.n), S.h), nb = [0, 0, 0];
        for (const off of [-0.45, 0, 0.45]) { wave.sample(S.t, S.p[0] + h0[0] * off * B.length, S.p[1] + h0[1] * off * B.length, S.p[2] + h0[2] * off * B.length, smp); for (let k = 0; k < 3; k++) nb[k] += smp.n[k]; }
        want = unit(nb, S.n);
      }
      if (!S.nShown) { S.nShown = want.slice(); S.nShownV = [0, 0, 0]; }
      if (!S.nF) { S.nF = S.nShown.slice(); S.nFV = (S.nShownV ?? [0, 0, 0]).slice(); }
      // (standing as lying: turned toward the slope critically damped, at NORMAL_T's rate standing and PRONE_NORMAL_T's
      // lying, as far as the water holds it: in the air the board keeps its turn, landing it is turned through the
      // touchdown, not laid on the slope at once)
      const sup = S.onWater ? clamp(S.load / (m * g), 0, SUPPORT_MAX) : 0, w = 2 / (lying ? PRONE_NORMAL_T : NORMAL_T);
      if (turning && lying) {
        const hh = unit(tangent(S.h, S.nF), S.h), ll = cross(S.nF, hh), e = cross(S.nF, want), om = cross(S.nF, S.nFV);
        let W = [0, 0, 0];
        for (const [ax, k] of [[hh, 'roll'], [ll, 'pitch']]) {
          const wa = dot(om, ax), moment = clamp(turning.stiffness[k] * dot(e, ax), -turning.most[k], turning.most[k]);
          W = add(W, mul(ax, wa + sup * (moment / turning.inertia[k] - 2 * turning.rate[k] * wa) * dt));
        }
        S.nFV = cross(W, S.nF);
      } else for (let k = 0; k < 3; k++) S.nFV[k] += sup * (-w * w * (S.nF[k] - want[k]) - 2 * w * S.nFV[k]) * dt;
      S.nF = unit(add(S.nF, mul(S.nFV, dt)), S.nF); S.nFV = tangent(S.nFV, S.nF);
      if (S.sit > 0) {
        // sitting (or moving to sit): the board and rider rock back toward the water's slope (the balance and the buoyancy,
        // SIT_PERIOD) with their inertia (SIT_INERTIA), damped by the legs' drag (LEG), as far as the water holds them
        if (!S.sitUp) { S.sitUp = S.nF.slice(); S.sitW = cross(S.nF, S.nFV); }
        const hh = unit(tangent(S.h, S.sitUp), S.h), ll = cross(S.sitUp, hh), e = cross(S.sitUp, want), wn = 2 * Math.PI / SIT_PERIOD;
        const cLeg = 2 * 0.5 * rho * LEG.cd * LEG.width * LEG.length ** 4 / 4;
        let W = [0, 0, 0];
        for (const [ax, I] of [[hh, SIT_INERTIA.roll], [ll, SIT_INERTIA.pitch]]) {
          const wa = dot(S.sitW, ax), torque = sup * I * wn * wn * dot(e, ax) - Math.min(sup, 1) * cLeg * Math.abs(wa) * wa;
          W = add(W, mul(ax, wa + torque / I * dt));
        }
        S.sitW = W;
        const ang = len(W) * dt;
        if (ang > 1e-12) S.sitUp = unit(rotAbout(S.sitUp, mul(W, 1 / len(W)), ang), S.sitUp);
        // blended with the lying board as the weight moves (all of it sat)
        S.nShown = unit(add(mul(S.nF, 1 - S.sit), mul(S.sitUp, S.sit)), S.nF);
      } else {
        S.sitUp = null;
        S.nShown = S.nF.slice();
      }
      S.nShownV = S.nFV.slice();
    }
    S.t = t + dt;
    // (sitting, the surface tilting under the board does not turn it over the ground: the legs hold its way, so its heading
    // is laid on the surface keeping its way (a steep front's normal swings through tens of degrees in a few steps, and the
    // plain projection would swing the heading with it); lying or riding, it is projected as it lies)
    // (and lying, landing back on the water: its way kept through the landing, whatever the surface's slope there)
    // (continuous: laid in the plane the board is shown in, its followed normal)
    const nH = continuous ? (S.nShown ?? S.n) : S.n;
    S.h = S.mode === 'sit' || (S.mode === 'prone' && S.onWater && !wasOnWater) ? onSurfaceKeepingWay(S.h, nH) : unit(tangent(S.h, nH), S.h);
    return S;
  }

  // How a heeled board lies. Running steadily, rolled by `roll`, it is as deep as makes the lift of its wetted bottom (heeledLift) carry what the same
  // bottom carries lying flat: its weight across the face, at the trim that takes with the side force the roll is for (N = weight / cos(roll), Savitsky's
  // C_L0 at the wetted length shown), less the share the heel turns across (cos(roll)). Level water, each strip of the bottom wetted from its low edge to
  // its still waterline and the pile-up past it (pi / 2, Wagner; heeledRoot says the same along the board), from rail to rail at most; the trim is that of the
  // chord under the wetted length, longer than lying flat. From there the pitch it is shown at swings it about the front of what is wetted, as the flat
  // board swings about its spray root. Nothing in it steps: the roll, the wetted length and the trim are the shown ones.
  // CHOSEN: the depth is the one for the weight across the face, not for the load of the moment. That load swings some sixfold with the chop (230 to 1400 N in a
  // barrel), and a board that followed it would shake with its rider by centimetres many times a second; its coming and going is taken up by the trim and
  // by the ride's own height over the water. The law is measured to 15 degrees of heel on a plate and to 40 on a hull; past that it is carried on.
  // The pitch is the ride's own, not balanced again for the heel: heeled, the lift acts some 10 to 20 cm farther forward than lying flat.
  // tr: the stringer's pitch to the water shown (rad); sr: the wetted length lying flat; onChord: the load's point on the bottom there
  // -> { x: the middle of the wetted bottom across the board (m, + left), imm: how deep the load's point there lies (m); running steadily: area (m^2), width,
  //      front (m from the tail), lift, target (N), trim (deg) }
  function heeled(tr, sr, onChord, roll = S.roll) {
    const T = strips ??= bottomStrips(B), n = T.s.length - 1, z = new Float64Array(n + 1), side = Math.sign(roll) || 1, V = Math.max(S.speed, 1), phi = Math.abs(roll) * DEG, cosr = Math.cos(phi);
    const beam = T.over(sr) / sr, lam = sr / beam, cv = V / Math.sqrt(g * beam), across = m * g * Math.max((S.nShown ?? S.n)[1], 0.05);
    const steady = clamp((across / cosr / (0.5 * rho * V * V * beam * beam * savitskyCL0(1, lam, cv))) ** (1 / 1.1), 0.5, PLANING_TRIM_MAX), ts = steady * DEG - chordOf(sr), st = Math.sin(ts), ct = Math.cos(ts);
    // (heights over the water along its normal, the frame's origin at a: a - x sin(roll) + (y cos(pitch) + s sin(pitch)) cos(roll))
    const wetted = (a, f) => {
      const sf = Math.sin(f), cf = Math.cos(f), k = sf > 1e-6 ? Math.PI / 2 / sf : Infinity; let area = 0, width = 0, x = 0, front = 0;
      for (let i = 0; i <= n; i++) z[i] = a - T.half[i] * sf + (T.y[i] * ct + T.s[i] * st) * cf;
      for (let i = 0; i < n; i++) {
        const z0 = z[i], z1 = z[i + 1]; if (z0 >= 0 && z1 >= 0) continue;
        const cut = z0 < 0 && z1 < 0 ? 1 : Math.min(z0, z1) / -Math.abs(z0 - z1), deep = cut === 1 ? -(z0 + z1) / 2 : -Math.min(z0, z1) * cut / 2, W = T.half[i] + T.half[i + 1];
        const w = Math.min(W, k * deep / cut), l = T.s[i + 1] - T.s[i], A = w * l * cut; area += A; width = Math.max(width, w); x += (W - w) / 2 * A; front = T.s[i] + l * (z0 < 0 ? cut : 1);
      }
      if (!(area > 0)) return { area: 0, width: 0, x: 0, front: 0, lift: 0 };
      const w = Math.min(T.over(front) / front, width);
      return { area, width: w, x: x / area, front, lift: heeledLift({ trim: (ts + chordOf(front)) / DEG, heel: f / DEG, area, width: w, speed: V, rho, g }) };
    };
    // (the flat board's own height at a pitch t: its load's point on the chord as deep as pose() has it)
    const level = t => -Math.max(sr - S.lcg, 0) * Math.sin(t + chordOf(sr)) - onChord * Math.cos(t) - S.lcg * Math.sin(t), on = (s, t) => B.rocker(s) * Math.cos(t) + s * Math.sin(t);
    const root = -level(ts), flat = wetted(-root, 0), target = flat.lift * cosr;
    let top = -Infinity; for (let i = 0; i <= n; i++) top = Math.max(top, T.half[i] * Math.sin(phi) - (T.y[i] * ct + T.s[i] * st) * cosr);
    // (at the load no deeper than where the pile-up reaches the high rail, or than it lies there flat: past it the bottom is wet from rail to rail and lifts
    // hardly more. Only slow, at some 5 m/s and less, does it come to that)
    const edge = B.halfWidth(S.lcg), there = B.bottomAt(S.lcg, edge) * ct + S.lcg * st, most = Math.max(root - there, 4 / Math.PI * edge * Math.sin(phi));
    // (found between the two by the Illinois rule: some eight readings to a thousandth of a millimetre)
    let lo = Math.min(top, edge * Math.sin(phi) - there * cosr - most), hi = top, flo = wetted(lo, phi).lift - target, fhi = -target, a = lo, w;
    if (flo > 0) for (let i = 0, was = 0; i < 40 && hi - lo > 1e-6; i++) { a = (lo * fhi - hi * flo) / (fhi - flo); const v = wetted(a, phi).lift - target; if (Math.abs(v) < 1e-4) break; if (v > 0) { lo = a; flo = v; if (was > 0) fhi /= 2; was = 1; } else { hi = a; fhi = v; if (was < 0) flo /= 2; was = -1; } }
    w = wetted(a, phi); const f = clamp(sr + w.front - flat.front, 0, B.length), x = side * w.x, y = onChord + B.bottomAt(S.lcg, x) - B.bottomAt(S.lcg, 0);
    const now = a + level(tr) - level(ts) - (on(f, tr) - on(f, ts)) * cosr + (on(sr, tr) - on(sr, ts));
    return { ...w, x, imm: -(now - Math.abs(x) * Math.sin(phi) + (y * Math.cos(tr) + S.lcg * Math.sin(tr)) * cosr), target, trim: steady };
  }
  // the pitch on the stringer of the chord from the tail to l metres up it
  const chordOf = l => Math.atan2(B.rocker(l) - B.rocker(0), l);
  let strips = null;
  // as shown: the wetted length from the tail (m), the stringer's pitch to the water (rad; the chord's own is down to the root: < 0) and the load's point on
  // the chord (m up the frame)
  const chordNow = () => { const sr = clamp((S.lambdaShown ?? S.lambda) * (S.lies?.beam ?? S.beam), 0.2, B.length * 0.85); return { sr, tr: (S.trimShown ?? S.trim) * DEG - chordOf(sr), onChord: B.rocker(0) + (B.rocker(sr) - B.rocker(0)) * clamp(S.lcg / sr, 0, 1.5) }; };
  const heel = roll => { const { sr, tr, onChord } = chordNow(); return heeled(tr, sr, onChord, Math.abs(roll) < 1e-3 ? 1e-3 : roll); };

  // the board's place and turn: its frame (x left, y up out of the deck, z to the nose) in the world; the bottom at the
  // load's place lies on the water, the bottom pitched up by the trim to the flow and rolled onto its rail
  // The wetted bottom is the planing plate: the chord from the tail to the spray root, lambda b up the board (the rocker
  // lifts the bottom between them, but at speed the water leaves the tail and meets the bottom at the root, as on a
  // prismatic hull's keel); that chord runs at the trim to the water, the root on the surface, the tail lambda b sin(trim)
  // under it. The load's point on the chord sits on the surface's point the ride follows (S.p), pressed in as far.
  function pose() {
    // (lying or sitting, the board's heading over the ground is its own; laid in its plane keeping that way)
    const n = S.nShown ?? S.n, h = S.mode === 'prone' || S.mode === 'sit' ? onSurfaceKeepingWay(S.h, n) : unit(tangent(S.h, n), S.h), left = cross(n, h);
    const { sr, tr, onChord } = chordNow();
    // rolled about its line of travel first (+ roll: turning left, left rail down), then trimmed nose up about its own
    // rolled lateral axis, so the water meets the rolled bottom along the board at the trim
    const roll = S.roll * DEG, Y1 = rotAbout(n, h, -roll), X = cross(Y1, h);
    const Z = rotAbout(h, X, -tr), Y = rotAbout(Y1, X, -tr);
    // (sitting, it floats: the depth is the bottom's own under the seat, not the planing chord's)
    const local = [0, onChord + (B.rocker(S.lcg) - onChord) * S.sit, S.lcg];
    // (lying or sitting, at rest the board floats as deep as Archimedes says; lying, carried fast, as by a wave, it comes up by the share of its weight the
    // speed lifts (dynamicShare): little at a paddle, most of it at a take-off)
    const up = dynamicShare(S.lambdaShown ?? S.lambda, S.cv ?? 0) * (1 - S.sit);
    let imm = S.mode === 'prone' || S.mode === 'sit' ? (drafts.prone + (drafts.sit - drafts.prone) * S.sit) * (1 - up) + 0.035 * up : Math.max(sr - S.lcg, 0) * Math.sin((S.trimShown ?? S.trim) * DEG);
    // (standing on a rail: as deep as that side carries the board, the load's point over the middle of what is wetted)
    if (S.mode === 'stand' && S.roll !== 0) { const H = heeled(tr, sr, local[1]); local[1] += B.bottomAt(S.lcg, H.x) - B.bottomAt(S.lcg, 0); local[0] = H.x; imm = H.imm; }
    S.immersion = imm;
    const contact = sub(S.p, mul(n, imm));
    const pos = sub(contact, add(add(mul(X, local[0]), mul(Y, local[1])), mul(Z, local[2])));
    return { pos, quat: quatOfBasis(X, Y, Z), X, Y, Z };
  }
  // a point on the deck s metres from the tail, x across (+ left), in the world
  function deck(s, x = 0, P = pose()) {
    const y = B.rocker(s) + B.thicknessAt(s) * (0.96 - 0.3 * (x / Math.max(B.halfWidth(s), 1e-3)) ** 2);
    return add(P.pos, add(add(mul(P.X, x), mul(P.Y, y)), mul(P.Z, s)));
  }

  // The spray this moment. The wetted bottom (below the water's plane through the ride's surface point) on a grid of cells;
  // at each, the water's velocity past the board there (the water's less the board's, which turns at the yaw rate: in a
  // turn the tail swings out and the nose in), its part along the planing plate and the angle alpha it comes up into it
  // at. A wet cell whose upstream side is dry is on the spray root: its jet is as thick as Wagner's delta = pi alpha^2 c / 4
  // for the wetted chord c downstream of it, carries rho V_n delta of water per metre of root (V_n the flow across the
  // root), and leaves the root as the flow mirrored in it (a swept leading edge's jet: the flow's part along the root kept,
  // the part across it turned back), running along the bottom to the board's edge and leaving tangent to the bottom there.
  // (A rail leading under water has no free surface at it and throws no jet.) -> [{ p, v (world: the board's own velocity there plus the jet's), rate (kg/s), thick (m), width (m), chord (m),
  // alpha (deg), root (world) }]
  // All of them together take no more along the flow than the load leaves them: its part along the flow is the pressure drag, and jetShare of that goes into the
  // spray. Strip by strip the bottom counts as an endless plate, and one as long and narrow as a board's lifts a fifth of that: held to nothing, the jets of a hard
  // turn were given 16 times the push there was. (endless: true, the strips' own, as Wagner has them. pose: the board as it is drawn, if that is not pose()'s own.)
  function spray({ along = 28, across = 12, pose: P = pose(), endless = false } = {}) {
    if (!S.onWater || S.speed < 1.5) return [];
    const L = B.length, W = B.width;
    const toB = a => [dot(a, P.X), dot(a, P.Y), dot(a, P.Z)], toW = a => add(add(mul(P.X, a[0]), mul(P.Y, a[1])), mul(P.Z, a[2]));
    const nb = toB(S.n), c0 = toB(sub(S.p, P.pos));
    const depthAt = (s, x) => -(nb[0] * (x - c0[0]) + nb[1] * (B.bottomAt(s, x) - c0[1]) + nb[2] * (s - c0[2]));   // > 0 under water
    const inside = (s, x) => s >= 0 && s <= L && Math.abs(x) <= B.halfWidth(s);
    const wetAt = (s, x) => inside(s, x) && depthAt(s, x) > 0;
    // the plate: the chord from the tail to the root (pose's), its normal in the board's frame
    const sr = clamp(S.lambda * S.beam, 0.2, L * 0.85), ch = Math.atan2(B.rocker(sr) - B.rocker(0), sr), np = [0, Math.cos(ch), -Math.sin(ch)];
    const qw = toB(sub(S.water, S.v)), wb = toB(mul(S.n, S.yawRate)), cg = [0, B.rocker(S.lcg), S.lcg];
    const flowAt = (s, x) => { const r = sub([x, B.bottomAt(s, x), s], cg); return sub(qw, cross(wb, r)); };
    const ds = L / along, dx = W / across, cell = Math.max(ds, dx), out = [];
    let slope = 0, wet = 0, taken = 0;
    for (let i = 0; i < along; i++) for (let j = 0; j < across; j++) {
      const s = (i + 0.5) * ds, x = -W / 2 + (j + 0.5) * dx;
      if (!wetAt(s, x)) continue;
      const q = flowAt(s, x), qn = dot(q, np), qt = sub(q, mul(np, qn)), V = len(qt);
      slope += Math.max(qn, 0) / Math.max(Math.hypot(qn, V), 1e-9); wet++;
      if (V < 1) continue;
      const f = mul(qt, 1 / V), us = s - f[2] * cell, ux = x - f[0] * cell;
      if (wetAt(us, ux)) continue;                                                   // not the root: water reaches it from upstream
      if (!inside(us, ux)) continue;                                                 // a rail leading under water: no free surface, no jet
      // the root line's normal (into the wet bottom): the waterline's, from the depth's gradient across the bottom
      const gx = (depthAt(s, x + 0.005) - depthAt(s, x - 0.005)) / 0.01, gs = (depthAt(s + 0.005, x) - depthAt(s - 0.005, x)) / 0.01, gl = Math.hypot(gx, gs);
      if (gl < 1e-9) continue;
      const mx = gx / gl, ms = gs / gl, fm = f[0] * mx + f[2] * ms;
      if (fm <= 0) continue;
      // the jet: the flow mirrored in the root line (its part along the line kept, the part into the wet bottom turned back)
      const jx = f[0] - 2 * fm * mx, js = f[2] - 2 * fm * ms;
      let c = 0; for (let k = 1; k < 400; k++) { const r = k * 0.01; if (!wetAt(s + f[2] * r, x + f[0] * r)) break; c = r; }
      c += 0.5 * cell;
      // Wagner's 2D problem posed across the root (a swept root: the flow across it and its angle in that plane, the chord
      // across it; the part along the root rides along); per width across the flow, what reaches the root is rho V delta_n
      // (the root's length per width across the flow is 1 / fm), the width a cell stands for its extent across the flow
      const fn = Math.max(fm, SWEEP_MIN), an = Math.atan2(Math.max(qn, 0), V * fn), cn = c * fn;
      const width = ds * Math.abs(f[0]) + dx * Math.abs(f[2]), thick = Math.PI * an * an * cn / 4, rate = rho * V * thick * width;
      if (rate <= 0) continue;
      taken += rate * V * 2 * fm * fm;   // (N, back along the flow: the jet's way is the flow's mirrored in the root line)
      // the jet runs along the bottom to the edge
      let ls = s, lx = x;
      for (let k = 0; k < 400; k++) { const s2 = ls + js * 0.01, x2 = lx + jx * 0.01; if (!inside(s2, x2)) break; ls = s2; lx = x2; }
      const e = 0.02, sb = clamp(ls - js * e, 0, L), xb = clamp(lx - jx * e, -B.halfWidth(sb), B.halfWidth(sb));
      const rise = (B.bottomAt(ls, lx) - B.bottomAt(sb, xb)) / e;
      const launch = [lx, B.bottomAt(ls, lx), ls], boardVel = add(S.v, toW(cross(wb, sub(launch, cg))));
      const jet = [jx * V, rise * V, js * V];
      out.push({ p: add(P.pos, toW(launch)), v: add(boardVel, toW(jet)), rate, thick, width, chord: c, alpha: an / DEG, root: add(P.pos, toW([x, B.bottomAt(s, x), s])) });
    }
    const most = jetShare(1 / Math.max(S.lambda, 1e-3)) * Math.max(S.load, 0) * slope / Math.max(wet, 1);
    if (!endless && taken > most) for (const e of out) { e.rate *= most / taken; e.thick *= most / taken; }
    return out;
  }

  // a copy of this ride as it is now, to try controls on (the planner's rollouts)
  // (its water over fewer points, { patch }: for looking ahead over many copies)
  function clone(wave2 = wave, { patch = o.patch } = {}) {
    const R2 = createRide(B, wave2, { ...o, patch, asIs: true, t: S.t, p: S.p, v: S.v, heading: S.h, mode: S.mode, lcg: S.lcg });
    const T = R2.state;
    for (const [k, v] of Object.entries(S)) T[k] = Array.isArray(v) ? v.slice() : v;
    return R2;
  }

  return { board: B, wave, state: S, step, layDown, pose, heel, deck, spray, clone, mass: m, drafts, suit: o.suit ?? null };
}
