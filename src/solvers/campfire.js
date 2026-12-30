// A campfire at the scale of its pieces: a tinder bundle, kindling, sticks, splits and logs laid by hand, each heated,
// dried, charred and burned through, the fire's draft feeding it air, its flames, glowing embers and ember bed, smoke,
// sparks and light, and the heat it gives at any point (for roasting). Plain JavaScript (browser-safe:
// daedala/solvers/campfire), deterministic by seed: an op or a bake runs a whole evening in seconds, and a page plays the
// result back as a function of time.
//
// Fuel: each piece is cut into segments along its length (about 8 cm each). A segment of a stick, split or log has a
// surface layer and a core: the surface takes in radiation from the flames, from every other glowing segment (view
// factors between cylinders, by reciprocity) and from the ember bed, and convection from the hot gas round it (a cylinder
// in cross-flow, Churchill and Bernstein), and loses its own radiation. Water dries off first: a node holds at 373 K until
// its water is gone. Hotter than the char line (573 K) a char front moves in: the heat conducted through the char layer
// (whose conductivity rises with temperature, radiation across its pores) beyond what soaks into the wood ahead heats and
// pyrolyses the wood at the front, so the front runs fast at first and settles to the 0.5 to 1 mm/min of burning wood as
// the char thickens and its outside burns away. A quarter of the wood is left as char (charYield); the rest leaves as
// pyrolysis gas. Thin twigs (radius under 2.5 mm) are one node whose wood pyrolyses at an Arrhenius rate (E 125 kJ/mol).
// The tinder bundle is fine fibres in a loose bundle: lit by a pilot (the match) or a flame reaching it, fire runs through
// it at the spread rate of a fine fuel bed, q / (rho_b Q_ig) (Rothermel's heat of preignition), and the fibres burn out in
// seconds, leaving glowing threads and ash.
//
// Gas and flame: pyrolysis gas flames where its mass flux is above the critical flux for a flame (2.5 g/m^2/s, held down
// to 1.5) and a pilot is there (a flame touching it, a surface hot enough to autoignite, the match); otherwise it leaves
// as white smoke. A flaming segment releases its gas's heat of combustion (14 MJ/kg) times the combustion efficiency.
// The hot gas over the fire is McCaffrey's plume (continuous flame, intermittent flame, plume) from every flaming segment,
// merged as one plume of their summed heat, leaning with the wind (Thomas's tilt): this is the gas round every segment
// and heatAt(). Flame height is Heskestad's, 0.235 Q^0.4 - 1.02 D, over the burning area; each segment's own flame is
// where the merged plume stays above a 500 K rise over it.
//
// Air: the draft is the hot column in the structure (its height, its gas temperature) drawing air through the open share
// of its sides and its base, Cd A sqrt(2 rho dp), plus what the wind drives in; heat release inside is limited to 3 MJ per
// kilogram of that air (Thornton). A tight teepee chimneys; a heap smothers. Each segment's own air is how open the sky
// round it is (one less the view factors to the pieces round it): char deep in a pile glows less.
//
// Embers: char burns at its surface at the lesser of an Arrhenius rate (E 130 kJ/mol) and the rate oxygen diffuses to it
// (the heat transfer coefficient by the Lewis analogy), slowed by its ash; about half its heat (30 MJ/kg) stays in the
// surface and keeps it glowing, the rest burns above it as the small blue flames over coals. So embers glow brighter in a
// gust (breathing) and go out alone. Pieces break where their sound wood has burned through, and fall: a piece whose
// supports broke settles onto what is under it; small pieces that have burned down crumble into the ember bed, a mound of
// coals and ash at the bottom of the ring with its own temperature, air and burning.
//
// Smoke: its rate and colour from what is burning how: steam and pyrolysis gas without a flame are thick white smoke
// (the damp, cool start), soot from flames short of air darkens it, a hot clean fire leaves a thin blue-grey haze. Sparks
// pop where water and resin boil out of heating wood and fly when pieces are laid on or fall.
//
// createCampfire({ fuel: [{ id, type: tinder|kindling|stick|split|log, length, diameter, tPlace, pose: { pos, quat } }],
//   ignition: { t, point }, blow: [[t0, t1, point, speed?, mouth?]] (with a mouth: a breath's jet from it, see below), wind: (t) => [vx, vz] (m/s at 2 m) | [vx, vz], groundAt: (x, z) => y,
//   ring: { centre, innerRadius }, solids?: (x, z) => y, ambient: 300, seed: 0, dt: 0.1, exposure?: { flux (kW/m^2), flames: false },
//   burner?: { hrr (kW), diameter (m), at: [x, y, z], until (s) }, bed?: { mass (kg of coals), T }, work?: an op's count of
//   its work (geo/limits.js workCounter: told 40 a pair of segments each time the view factors are worked out; a page passes none) })
// -> { step(), advance(t), lay(pieces) (more fuel while it burns), t, pieces, segments (S), state, bed, events (since the last step), series(), heatAt(p),
//   sources(), snapshot() }. runCampfire(options, { until, every }) runs it and records frames (see its own note).
// solids: fixed things the wood can fall against but not into (the ring's stones, a rock), as the height of their top
// surface at (x, z), -Infinity where there are none. A piece that falls rests on them (a ball of the piece's radius along
// its axis, out to its ends, clear of their surface), slid back toward the fire's middle where it would have to rise or
// stand too steep to lie there; without solids, or where they are not under a falling piece, the falls are as before.
// restLine(us, ys) -> { c, m } | null: the lowest line a piece can lie along over the heights ys at us (below).
import { rng } from '../rand.js';
import { loopGuard } from '../geo/limits.js';

export const SIGMA = 5.670374419e-8;
const RG = 8.314, G = 9.81;

// the pieces' woods: density (kg/m^3, dry), moisture (share of dry mass), resin (how much it pops), and for the tinder
// bundle its fibres and how loosely they are packed
export const WOOD_TYPES = Object.freeze({
  tinder: Object.freeze({ shape: 'bundle', density: 360, moisture: 0.05, resin: 0.4, packing: 0.06, fibre: 0.0003, ash: 0.05 }),
  kindling: Object.freeze({ shape: 'round', density: 520, moisture: 0.07, resin: 0.7, ash: 0.012 }),
  stick: Object.freeze({ shape: 'round', density: 660, moisture: 0.08, resin: 0.35, ash: 0.012 }),
  split: Object.freeze({ shape: 'split', density: 760, moisture: 0.10, resin: 0.2, ash: 0.012 }),
  log: Object.freeze({ shape: 'round', density: 800, moisture: 0.12, resin: 0.15, ash: 0.012 }),
});

// What one fire may hold, so its work stays bounded: pieces in all (laid at the start and with lay()), each piece's
// length and diameter (m), a tinder bundle's segments, the time it starts at (s, either side of 0) and its time step (s).
// Every step costs about the square of the segments (a piece is at most 8, a bundle at most `bundleSegments`).
// runCampfire records at most `recorded` values a field (frames x segments); a fire, or a hot dog, takes at most `steps`
// time steps in all (the op's longest run, 36000 s at 0.01 s, is 3.6 million).
export const CAMPFIRE_LIMITS = Object.freeze({ pieces: 256, length: 5, diameter: 1, bundleSegments: 16, time: 1e6, dt: [1e-3, 1], recorded: 1 << 24, steps: 1 << 23 });

/** Throws unless f is a piece a fire can lay: a known type, a length and diameter within CAMPFIRE_LIMITS, a pose. */
/**
 * The lowest line through two of the points (us[i], ys[i]) that every point lies under (within 1e-6), its slope at most
 * 0.9 either way: { c (its height at u = 0), m (its slope) }, or null for none. Of lines equally low, the first pair in
 * order (i < j) wins. Every pair is a candidate, as it always was (each pair's c and m worked out the same way, and a pair
 * whose c is no lower than the best so far skipped, as it could not win); whether a candidate is above every point is
 * read from the upper hull of the points (its envelope F(m) = max (y - 1e-6 - m u) over the hull's corners): a candidate
 * a corner rises over fails at that corner exactly as it would in a pass over every point, one clear of the corners by
 * a margin above every rounding the reading can make passes, and only one within that margin is checked point by point.
 * So the line is the one the plain search over every pair and point (cubic in the points: a 5 m stick on a solid takes
 * some 1,700) finds, to the bit, in about the square of the points. tally (optional): its `looks` counts the points
 * looked at.
 */
export function restLine(us, ys, tally = null) {
  const N = us.length;
  // (each pair's line as the plain search works it out; and that search, which every case the hull cannot read goes to)
  const lineOf = (i, j) => { const m = (ys[j] - ys[i]) / (us[j] - us[i]); return { m, c: ys[i] - m * us[i] }; };
  const under = (c, m, k) => !(c + m * us[k] < ys[k] - 1e-6);
  const plain = () => {
    let best = null;
    for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) {
      if (Math.abs(us[j] - us[i]) < 1e-9) continue;
      const { m, c } = lineOf(i, j);
      if (Math.abs(m) > 0.9) continue;
      let ok = true; for (let k = 0; k < N; k++) if (!under(c, m, k)) { ok = false; break; }
      if (ok && (!best || c < best.c)) best = { c, m };
    }
    return best;
  };
  // (every number the reading below forms is a difference of two of these, a product of a slope with one, or a sum of two
  // such, each at most twice the largest in size: past an eighth of the largest double they could overflow, Infinity -
  // Infinity, so such points, and any not finite, go to the plain search)
  const BIG = Number.MAX_VALUE / 8;
  let scale = 1;
  for (let k = 0; k < N; k++) { if (!(Math.abs(us[k]) <= BIG && Math.abs(ys[k]) <= BIG)) return plain(); scale = Math.max(scale, 1 + Math.abs(us[k]) + Math.abs(ys[k])); }
  // the upper hull of (u, y - 1e-6) left to right (of points at one u, the highest), each edge's slope kept beside it: a
  // corner goes while the edge from it to the new point does not fall below the edge before it, so the slopes fall strictly
  // by construction (one definition for the hull and its slopes: the corner found for a slope is the one it reads)
  const yp = k => ys[k] - 1e-6;
  const order = Array.from({ length: N }, (_, k) => k).sort((a, b) => us[a] - us[b] || ys[b] - ys[a]);
  const hull = [], slope = [];
  for (const k of order) {
    const H0 = hull.length;
    if (H0 && us[hull[H0 - 1]] === us[k]) continue;
    let sk = H0 ? (yp(k) - yp(hull[H0 - 1])) / (us[k] - us[hull[H0 - 1]]) : 0;
    while (hull.length >= 2 && !(sk < slope[slope.length - 1])) {
      hull.pop(); slope.pop();
      sk = (yp(k) - yp(hull[hull.length - 1])) / (us[k] - us[hull[hull.length - 1]]);
    }
    if (hull.length) slope.push(sk);
    hull.push(k);
  }
  const H = hull.length;
  for (let t = 0; t < slope.length; t++) if (!Number.isFinite(slope[t]) || (t && !(slope[t] < slope[t - 1]))) return plain();
  // how far any point stands over the hull's edges, as read here (a corner dropped is under the edge that replaced it but
  // for rounding, and those roundings can add up along a run of near-straight corners): the margin takes it in
  let over = 0;
  if (H >= 2) for (let q = 0, t = 0; q < N; q++) {
    const k = order[q];
    while (t < H - 2 && us[hull[t + 1]] <= us[k]) t++;
    const a = hull[t], e = yp(k) - (yp(a) + slope[t] * (us[k] - us[a]));
    if (e > over) over = e;
  }
  // (the margin: what points stand over the edges, and far more than the rounding of the slopes, the corners' values, the
  // edges' heights and a candidate's own check can add, some 60 units in the last place of the scale)
  const margin = Math.max(1e-12 * scale, over + 256 * Number.EPSILON * scale);
  // (the corner a line of slope m first touches from above: the first whose edge on to the right falls at m or more)
  const corner = m => { let lo = 0, hi = H - 1; while (lo < hi) { const mid = (lo + hi) >> 1; if (slope[mid] <= m) hi = mid; else lo = mid + 1; } return lo; };
  let best = null;
  for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) {
    if (Math.abs(us[j] - us[i]) < 1e-9) continue;
    const { m, c } = lineOf(i, j);
    if (Math.abs(m) > 0.9) continue;
    if (best && !(c < best.c)) continue;
    const v = corner(m);
    let ok = true, top = -Infinity;
    for (let t = Math.max(0, v - 1); t <= Math.min(H - 1, v + 1); t++) { const k = hull[t]; if (!under(c, m, k)) { ok = false; break; } top = Math.max(top, yp(k) - m * us[k]); }
    if (tally) tally.looks += 3;
    if (!ok) continue;
    if (!(c - top >= margin)) { if (tally) tally.looks += N; for (let k = 0; k < N; k++) if (!under(c, m, k)) { ok = false; break; } }
    if (ok) best = { c, m };
  }
  return best;
}

export function checkPiece(f, where = 'fuel') {
  const L = CAMPFIRE_LIMITS, bad = msg => { throw new Error(`campfire: ${where}: ${msg}`); };
  if (!f || typeof f !== 'object') bad('not a piece');
  if (typeof f.type !== 'string' || !Object.hasOwn(WOOD_TYPES, f.type)) bad(`type '${f.type}' is not one of ${Object.keys(WOOD_TYPES).join(', ')}`);
  if (!(Number.isFinite(f.length) && f.length > 0 && f.length <= L.length)) bad(`length must be more than 0 and at most CAMPFIRE_LIMITS.length (${L.length} m), got ${f.length}`);
  if (!(Number.isFinite(f.diameter) && f.diameter > 0 && f.diameter <= L.diameter)) bad(`diameter must be more than 0 and at most CAMPFIRE_LIMITS.diameter (${L.diameter} m), got ${f.diameter}`);
  if (f.tPlace !== undefined && !Number.isFinite(f.tPlace)) bad('tPlace must be a number');
  const p = f.pose?.pos, q = f.pose?.quat;
  if (!Array.isArray(p) || p.length !== 3 || !p.every(Number.isFinite) || !Array.isArray(q) || q.length !== 4 || !q.every(Number.isFinite)) bad('pose needs pos [x, y, z] and quat [x, y, z, w]');
}

export const CAMPFIRE = Object.freeze({
  ambient: 300, emissivity: 0.9, cWood: 1500, cChar: 1100, kWood: 0.16, charYield: 0.25,
  Tp: 573, Lp: 3e5, Lv: 2.26e6, cWater: 4186,
  dHv: 14e6, dHc: 30e6, surfaceShare: 0.55, bedShare: 0.35,
  pyroA: 1e8, pyroE: 125e3,
  oxA: 7e4, oxE: 130e3, sO2: 1.33, yO2: 0.233,
  critFlux: 2.5e-3, extFlux: 1.5e-3, autoIgnition: 870, pilotRise: 300,
  radiantFraction: 0.3, flameKappa: 1.2, chi: 0.95, selfFlux: 12e3, charK: [0.08, 1.2e-10],
  layer: 0.002, thin: 0.0025, segment: 0.08, frontCap: 1.5,
  shelter: 0.55, airPerMJ: 1 / 3.0,
  bedBulk: 130, ashBulk: 90, spreadFlux: 60e3, fibreBurn: 6,
});

// ---- correlations, each checked against its source in the tests
// Heskestad's mean flame height (m) for Q kW over a fire D m across
export const heskestad = (Q, D) => Math.max(0, 0.235 * Math.pow(Math.max(Q, 0), 0.4) - 1.02 * D);
// McCaffrey's (1979) plume on its axis: excess temperature (K) and upward speed (m/s) at z m above a fire of Q kW
// (continuous flame below z/Q^0.4 = 0.08 m/kW^0.4, intermittent to 0.2, plume above)
export function mccaffrey(z, Q, Tamb = 300) {
  const q = Math.max(Q, 1e-6), zs = Math.max(z, 1e-5) / Math.pow(q, 0.4);
  const [k, e] = zs < 0.08 ? [6.8, 0.5] : zs < 0.2 ? [1.9, 0] : [1.1, -1 / 3];
  const c = k / (0.9 * Math.sqrt(2 * G));
  return { dT: Tamb * c * c * Math.pow(zs, 2 * e - 1), u: k * Math.pow(zs, e) * Math.pow(q, 0.2), region: zs < 0.08 ? 'flame' : zs < 0.2 ? 'intermittent' : 'plume' };
}
// the flames' puffing frequency (Hz) for a fire D m across (Pagni; Cetegen and Ahmed: about 1.5 / sqrt(D))
export const puffing = D => 1.5 / Math.sqrt(Math.max(D, 0.02));
// the tilt of the flames from the vertical (radians) in a wind u (m/s), the American Gas Association's form of Thomas's
// correlation: cos = 1 for u* <= 1, else u*^-0.5, u* = u / (g m'' D / rho)^(1/3), m'' the fuel's mass flux over the fire
export function flameTilt(Q, D, u, dH = 14000) {
  if (u <= 0 || Q <= 0) return 0;
  const area = Math.PI * D * D / 4, m = Q / (dH * Math.max(area, 1e-4)), uc = Math.cbrt(G * m * D / 1.16), us = u / Math.max(uc, 1e-6);
  return us <= 1 ? 0 : Math.acos(Math.pow(us, -0.5));
}
// the heat of preignition of fine fuel (kJ/kg), Rothermel (1972)
export const preignition = M => 250 + 1116 * M;
// a cylinder's convective heat transfer coefficient (W/m^2/K): Churchill and Bernstein in cross-flow, or free convection
// (Churchill and Chu) when that is larger; air properties at the film temperature
export function hCylinder(V, D, Ts, Tg) {
  const Tf = Math.max(250, (Ts + Tg) / 2), nu = 1.57e-5 * Math.pow(Tf / 300, 1.7), k = 0.0263 * Math.pow(Tf / 300, 0.8), Pr = 0.7;
  const Re = Math.max(V, 0) * D / nu;
  const forced = 0.3 + 0.62 * Math.sqrt(Re) * Math.cbrt(Pr) / Math.pow(1 + Math.pow(0.4 / Pr, 2 / 3), 0.25) * Math.pow(1 + Math.pow(Re / 282000, 5 / 8), 0.8);
  const Ra = G * Math.abs(Tg - Ts) / Tf * D * D * D / (nu * nu / Pr);
  const free = Math.pow(0.6 + 0.387 * Math.pow(Ra, 1 / 6) / Math.pow(1 + Math.pow(0.559 / Pr, 9 / 16), 8 / 27), 2);
  return Math.max(forced, free) * k / D;
}
// the share of a blackbody's power in the visible (380 to 760 nm) at T, and Planck's spectral radiance
const C1 = 1.191042972e-16, C2 = 0.014387769;
export const planck = (lambda, T) => C1 / (Math.pow(lambda, 5) * (Math.exp(C2 / (lambda * T)) - 1));
// CIE 1931 2-degree colour matching functions (the multi-lobe fit of Wyman, Sloan and Shirley 2013)
const g3 = (x, mu, s1, s2) => { const t = (x - mu) / (x < mu ? s1 : s2); return Math.exp(-0.5 * t * t); };
export const cie = l => {   // l in nm
  const x = 1.056 * g3(l, 599.8, 37.9, 31.0) + 0.362 * g3(l, 442.0, 16.0, 26.7) - 0.065 * g3(l, 501.1, 20.4, 26.2);
  const y = 0.821 * g3(l, 568.8, 46.9, 40.5) + 0.286 * g3(l, 530.9, 16.3, 31.1);
  const z = 1.217 * g3(l, 437.0, 11.8, 36.0) + 0.681 * g3(l, 459.0, 26.0, 13.8);
  return [x, y, z];
};
// a blackbody's colour at T K as linear sRGB, its largest channel 1 (and its luminous efficacy, lm per W emitted)
export function blackbody(T) {
  let X = 0, Y = 0, Z = 0;
  for (let l = 380; l <= 780; l += 5) { const p = planck(l * 1e-9, T), c = cie(l); X += p * c[0]; Y += p * c[1]; Z += p * c[2]; }
  const r = 3.2406 * X - 1.5372 * Y - 0.4986 * Z, g = -0.9689 * X + 1.8758 * Y + 0.0415 * Z, b = 0.0557 * X - 0.2040 * Y + 1.0570 * Z;
  const m = Math.max(r, g, b, 1e-30);
  const lum = 683 * Y * 5e-9 * Math.PI, total = SIGMA * T ** 4;   // (radiance x pi = exitance)
  return { rgb: [Math.max(r, 0) / m, Math.max(g, 0) / m, Math.max(b, 0) / m], efficacy: lum / total };
}
// a table of blackbody colours for a page: n entries from T0 to T1 (linear sRGB, max 1), for a lookup in a shader
export function blackbodyTable(T0 = 500, T1 = 2500, n = 64) {
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) out.set(blackbody(T0 + (T1 - T0) * i / (n - 1)).rgb, i * 3);
  return { T0, T1, n, rgb: out };
}
// the average view factor from a cylinder segment (radius ri, length li, axis ai) to another (rj, lj, aj) d away along
// unit e: its projected area seen from the first, over pi^2 d^2, times the share of the first's surface facing that way
export function cylinderView(li, ai, rj, lj, aj, e, d) {
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const si = Math.sqrt(Math.max(0, 1 - dot(ai, e) ** 2)), sj = Math.sqrt(Math.max(0, 1 - dot(aj, e) ** 2));
  const proj = 2 * rj * lj * sj;
  return proj * si / (Math.PI * Math.PI * d * d);
}

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const qrot = (q, v) => {   // rotate v by the unit quaternion q = [x, y, z, w]
  const [x, y, z, w] = q, [vx, vy, vz] = v;
  const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)];
};
const qmul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
// the shortest rotation taking unit a to unit b
function qFromTo(a, b) {
  const d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  if (d < -0.999999) { const ax = Math.abs(a[0]) < 0.9 ? [0, -a[2], a[1]] : [a[2], 0, -a[0]]; const l = Math.hypot(...ax); return [ax[0] / l, ax[1] / l, ax[2] / l, 0]; }
  const c = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], w = 1 + d, l = Math.hypot(c[0], c[1], c[2], w);
  return [c[0] / l, c[1] / l, c[2] / l, w / l];
}
const qdot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
const norm = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };

export function createCampfire(o = {}) {
  const P = { ...CAMPFIRE, ...(o.constants ?? {}) };
  const Ta = o.ambient ?? P.ambient, eps = P.emissivity, dt = o.dt ?? 0.1;
  const groundAt = o.groundAt ?? (() => 0);
  if (o.solids != null && typeof o.solids !== 'function') throw new Error('campfire: solids must be a function (x, z) => the top of the solids there, or -Infinity');
  const solidTop = o.solids ?? null;
  const ringC = o.ring?.centre ?? [0, 0, 0], ringR = o.ring?.innerRadius ?? 0.45;
  const windFn = typeof o.wind === 'function' ? o.wind : (() => o.wind ?? [0, 0]);
  const rand = rng(o.seed ?? 0);
  const LIM = CAMPFIRE_LIMITS, t0 = o.t0 ?? 0;
  if (!(Number.isFinite(t0) && Math.abs(t0) <= LIM.time)) throw new Error(`campfire: t0 must be a time within CAMPFIRE_LIMITS.time (${LIM.time} s) of 0, got ${t0}`);
  if (!(Number.isFinite(dt) && dt >= LIM.dt[0] && dt <= LIM.dt[1])) throw new Error(`campfire: dt must be from ${LIM.dt[0]} to ${LIM.dt[1]} s, got ${dt}`);
  if (!Array.isArray(o.fuel ?? [])) throw new Error('campfire: fuel must be a list of pieces');
  if ((o.fuel ?? []).length > LIM.pieces) throw new Error(`campfire: more than CAMPFIRE_LIMITS.pieces (${LIM.pieces}) pieces of fuel`);
  (o.fuel ?? []).forEach((f, i) => { checkPiece(f, `fuel[${i}]`); if (!Number.isFinite(f.tPlace)) throw new Error(`campfire: fuel[${i}]: tPlace must be a number`); });
  const fuel = (o.fuel ?? []).map((f, i) => ({ ...f, index: i })).sort((a, b) => a.tPlace - b.tPlace || a.index - b.index);
  const exposure = o.exposure ?? null, flamesOn = !exposure || exposure.flames !== false;
  const Tsky = 0.0552 * Math.pow(Ta, 1.5);   // a clear night sky's radiating temperature (Swinbank 1963)

  // ---- segments (structure of arrays, grown as pieces are laid)
  let cap = 64, S = 0;
  const F = {};
  const fields = ['cx', 'cy', 'cz', 'ax', 'ay', 'az', 'len', 'r0', 'r', 'rv', 'kP', 'rho', 'mV0', 'mV', 'mC', 'mAsh', 'mWs', 'mWc', 'Ts', 'Tc',
    'mdotV', 'mdotOx', 'evap', 'dTb', 'Q', 'flame', 'flaming', 'open', 'Fbed', 'gasT', 'gasV', 'kind', 'piece', 'alive', 'f', 'mB', 'Tg', 'fibre',
    'packing', 'resin', 'ashFrac', 'y0', 'y1', 'qin', 'smoke', 'steam', 'pop', 'mW0', 'lean', 'qPieces', 'qGas', 'qConv', 'tq'];
  for (const k of fields) F[k] = new Float64Array(cap);
  const grow = () => { cap *= 2; for (const k of fields) { const a = new Float64Array(cap); a.set(F[k]); F[k] = a; } };
  // kinds: 0 two-node wood, 1 thin twig, 2 tinder bundle
  const pieces = [];
  let t = t0, events = [], allEvents = [], nextFuel = 0, geomDirty = true;
  let view = [];   // per segment: [[j, F], ...]
  const bed = { mC: 0, mV: 0, mdotV: 0, Qflame: 0, mAsh: 0, T: Ta, x: ringC[0], z: ringC[2], R: 0.1, h: 0, y: groundAt(ringC[0], ringC[2]), mdotOx: 0, Q: 0, Qgas: 0, open: 1, fromPieces: 0 };
  if (o.bed) { bed.mC = o.bed.mass ?? 0; bed.T = o.bed.T ?? 1100; bed.mAsh = o.bed.ash ?? 0; }   // (a bed of coals to start on)
  const totals = { energy: 0, energyFlame: 0, energyGlow: 0, volatiles: 0, volatilesBurned: 0, charBurned: 0, dryLost: 0, smoke: 0, steam: 0, water: 0 };
  const glob = { Q: 0, Qflame: 0, Qglow: 0, D: 0.1, tilt: 0, blow: 0, blowDir: [0, 0], lean: [0, 1, 0], phi: 1, yO2: 1, base: 0, height: 0, flameTop: 0, draft: 0, air: 0, wind: [0, 0], U: 0, Tin: Ta, porosity: 1, structure: { x: ringC[0], z: ringC[2], R: 0.1, H: 0, y: 0 } };
  let srcs = [], match = null;
  const ign = o.ignition ? { t: o.ignition.t, point: o.ignition.point, until: o.ignition.t + (o.ignition.burn ?? 9), Q: o.ignition.hrr ?? 0.06 } : null;
  // someone blowing on the fire: [t0, t1, at, speed, mouth]: a stream of `speed` (2 m/s) within 15 cm of `at` that fans
  // the fuel (more air past it). With a mouth, each [t0, t1] is a breath: an in-breath (no flow, the first 38 %), then an
  // out-breath that rises at once and tails off; its jet strikes the fuel at `at` and spreads over it as a wall jet does,
  // some 15 cm round, more on the side it runs toward (by its horizontal share), keeping the stream's speed on average. The
  // fire's course follows that average (when things catch is not a matter of which half-second a breath falls in); each
  // breath's own quick response is worked out on top and recorded, not fed back: the extra air at the char's surface
  // speeds its oxidation (diffusion-limited, as the square root of the air's speed), which heats the surface until
  // radiation and convection carry the extra away (dTb, K, at the out-breath's height); its momentum leans the flames away
  // from the mouth (series blow: its speed at the fire, blowDir: its way); and each out-breath lifts sparks.
  const breathOf = (b, t) => {
    if (!b.from) return 1;
    const u = (t - b.t0) / Math.max(b.t1 - b.t0, 1e-3);
    if (u < 0.38 || u > 1) return 0;
    const v = (u - 0.38) / 0.62;
    return Math.min(1, v / 0.12) * (1 - 0.55 * v);
  };
  let EBAR = 0; for (let k = 0; k < 2000; k++) EBAR += breathOf({ t0: 0, t1: 1, from: true }, (k + 0.5) / 2000) / 2000;
  const blows = (o.blow ?? []).map(b => {
    const at = b[2] ?? o.ignition?.point ?? [0, 0, 0], from = Array.isArray(b[4]) ? b[4] : null;
    const d = from ? [at[0] - from[0], at[1] - from[1], at[2] - from[2]] : [0, 0, 0], L = Math.hypot(d[0], d[1], d[2]) || 1, hl = Math.hypot(d[0], d[2]) / L;
    return { t0: b[0], t1: b[1], at, speed: b[3] ?? 2, from, dir: [d[0] / L, d[1] / L, d[2] / L], hl, sparked: false };
  });
  const jetAt = (b, t, x, y, z) => {
    const e = breathOf(b, t);
    if (e <= 0) return 0;
    const dx = x - b.at[0], dz = z - b.at[2], g = Math.exp(-((Math.hypot(dx, y - b.at[1], dz) / 0.15) ** 2));
    if (!b.from) return b.speed * g;
    const rl = Math.hypot(dx, dz), hx = b.hl > 1e-3 ? (dx * b.dir[0] + dz * b.dir[2]) / (rl || 1) / Math.hypot(b.dir[0], b.dir[2]) : 0;
    return b.speed / EBAR * e * g * (1 + 0.5 * b.hl * (rl > 1e-4 ? hx : 0));
  };
  const burner0 = o.burner ?? null;
  let burner = null;

  const emit = e => { e.t = +t.toFixed(3); events.push(e); allEvents.push(e); };
  const stepGuard = loopGuard('campfire: time steps', LIM.steps);

  // ---- laying a piece: cut it into segments along its axis (local +Y), in the world by its pose
  function addPiece(f) {
    const W = Object.hasOwn(WOOD_TYPES, f.type) ? WOOD_TYPES[f.type] : null;
    if (!W) throw new Error(`fuel ${f.id}: unknown type '${f.type}' (tinder, kindling, stick, split, log)`);
    const L = f.length, d = f.diameter, shape = W.shape;
    const n = shape === 'bundle' ? clamp(Math.round(L / 0.04), 2, LIM.bundleSegments) : clamp(Math.round(L / P.segment), 1, 8);
    const pi = pieces.length;
    const piece = { index: pi, id: f.id, type: f.type, shape, length: L, diameter: d, density: f.density ?? W.density, born: t, died: Infinity, parent: -1,
      segs: [], pos: [...f.pose.pos], quat: norm4(f.pose.quat), poses: [{ t, pos: [...f.pose.pos], quat: norm4(f.pose.quat), fall: 0 }], supports: [], y0: -L / 2, y1: L / 2,
      fuel: f.id, settledAt: t, mass0: 0, dirty: false, rested: true, settles: 0 };   // (laid by hand: it stands as laid)
    pieces.push(piece);
    const moisture = f.moisture ?? W.moisture;
    for (let k = 0; k < n; k++) {
      if (S >= cap) grow();
      const s = S++;
      const y0 = -L / 2 + L * k / n, y1 = -L / 2 + L * (k + 1) / n, len = (y1 - y0);
      F.piece[s] = pi; F.alive[s] = 1; F.y0[s] = y0; F.y1[s] = y1; F.len[s] = len;
      F.rho[s] = piece.density; F.resin[s] = W.resin; F.ashFrac[s] = W.ash;
      F.Ts[s] = Ta; F.Tc[s] = Ta; F.Tg[s] = Ta; F.open[s] = 1;
      if (shape === 'bundle') {
        // a loose bundle of fibres: its outline for radiation, its fibres for heat and mass
        const R = d / 2, mass = W.packing * piece.density * Math.PI * R * R * len;
        F.kind[s] = 2; F.r0[s] = R; F.r[s] = R; F.rv[s] = R; F.kP[s] = 1; F.fibre[s] = W.fibre; F.packing[s] = W.packing;
        F.mV0[s] = F.mV[s] = mass; F.mWs[s] = mass * moisture; F.mWc[s] = 0;
      } else {
        // a split is a quarter round: the same area as a round of half its radius, and 1.137 times that round's perimeter
        const R = shape === 'split' ? d / 4 : d / 2;
        F.kind[s] = R < P.thin ? 1 : 0; F.r0[s] = R; F.r[s] = R; F.rv[s] = R; F.kP[s] = shape === 'split' ? (2 + Math.PI / 2) / Math.PI : 1;
        const mass = piece.density * Math.PI * R * R * len;
        F.mV0[s] = F.mV[s] = mass;
        const layer = Math.min(1, F.kind[s] === 1 ? 1 : (1 - ((R - P.layer) / R) ** 2));
        F.mWs[s] = mass * moisture * layer; F.mWc[s] = mass * moisture * (1 - layer);
      }
      F.mW0[s] = F.mWs[s] + F.mWc[s];
      piece.segs.push(s);
      piece.mass0 += F.mV0[s];
    }
    placeSegments(piece);
    // what everything leans on, now that this piece is there too; a piece laid with nothing under it or beside it falls
    for (const q of pieces) if (q.died === Infinity) q.supports = findSupports(q);
    if (!piece.supports.length && shape !== 'bundle') { piece.rested = false; piece.dirty = true; piece.settledAt = t - 10; }
    emit({ kind: 'place', piece: pi, id: f.id });
    // laid on a hot fire, it throws sparks
    const hot = Math.max(0, (bed.T - 700) / 400) * Math.min(1, bed.mC / 0.3) + Math.min(1, glob.Qflame / 20);
    if (hot > 0.05) emit({ kind: 'sparks', piece: pi, at: [...piece.pos], n: Math.round(clamp(hot * 25 * Math.sqrt(piece.mass0 / 0.3), 3, 90)), speed: 1.5 + hot });
    geomDirty = true;
    return piece;
  }
  function norm4(q) { const l = Math.hypot(...q) || 1; return q.map(v => v / l); }
  // the world centres and axes of a piece's segments from its pose (a split's centroid lies 0.6 R toward local +Z)
  function placeSegments(p) {
    const axis = norm(qrot(p.quat, [0, 1, 0]));
    const off = p.shape === 'split' ? qrot(p.quat, [0, 0, 0.6 * p.diameter / 2]) : [0, 0, 0];
    for (const s of p.segs) {
      const ym = (F.y0[s] + F.y1[s]) / 2 - (p.y0 + p.y1) / 2;
      F.cx[s] = p.pos[0] + axis[0] * ym + off[0]; F.cy[s] = p.pos[1] + axis[1] * ym + off[1]; F.cz[s] = p.pos[2] + axis[2] * ym + off[2];
      F.ax[s] = axis[0]; F.ay[s] = axis[1]; F.az[s] = axis[2];
    }
  }

  // ---- the view factors between live segments, and each one's open sky (its air); when pieces move
  function rebuildGeometry() {
    if (o.work) o.work.add(40 * S * S);   // (an op's count of its work: every pair, a view factor each as much as forty steps' looks)
    view = new Array(S);
    for (let i = 0; i < S; i++) {
      view[i] = [];
      if (!F.alive[i]) continue;
      const ai = [F.ax[i], F.ay[i], F.az[i]];
      let sum = 0;
      for (let j = 0; j < S; j++) {
        if (j === i || !F.alive[j]) continue;
        const ex = F.cx[j] - F.cx[i], ey = F.cy[j] - F.cy[i], ez = F.cz[j] - F.cz[i];
        let d = Math.hypot(ex, ey, ez);
        if (d > 1.6) continue;
        const e = [ex / d, ey / d, ez / d];
        // (never closer than the two surfaces' centres can be, and half a segment: the formula is for small far patches)
        d = Math.max(d, F.r[i] + F.r[j] + 0.5 * Math.min(F.len[i], F.len[j]));
        const v = cylinderView(F.len[i], ai, F.r[j], F.len[j], [F.ax[j], F.ay[j], F.az[j]], e, d);
        if (v > 2e-4) { view[i].push([j, v]); sum += v; }
      }
      // (a ring of pieces cannot see more than the whole sphere round it; neighbours hide each other)
      if (sum > 0.85) { const k = 0.85 / sum; for (const e of view[i]) e[1] *= k; sum = 0.85; }
      F.open[i] = 1 - sum;
    }
    geomDirty = false;
  }
  function bedTop(x, z) {
    const g = groundAt(x, z), r = Math.hypot(x - bed.x, z - bed.z);
    return g + (bed.h > 0 && r < bed.R ? bed.h * (1 - (r / bed.R) ** 2) : 0);
  }
  // where a ball of radius r over (x, z) comes to rest on the solids (the highest of their surface under it, each point of
  // it a ball's height lower the further it is from the middle), -Infinity where there are none
  // (the middle, then eight round at half the radius and eight near its edge)
  const DISC = [[0, 0]];
  for (const k of [0.5, 0.95]) for (let i = 0; i < 8; i++) DISC.push([k * Math.cos(i * Math.PI / 4), k * Math.sin(i * Math.PI / 4)]);
  function solidRest(x, z, r) {
    if (!solidTop) return -Infinity;
    let best = -Infinity;
    for (const [fx, fz] of DISC) { const h = solidTop(x + fx * r, z + fz * r); if (Number.isFinite(h)) best = Math.max(best, h + r * Math.sqrt(Math.max(0, 1 - fx * fx - fz * fz))); }
    return best;
  }
  // the ends of a piece's axis, and its radius for contacts
  function ends(p) {
    const axis = qrot(p.quat, [0, 1, 0]), h = (p.y1 - p.y0) / 2;
    return [[p.pos[0] - axis[0] * h, p.pos[1] - axis[1] * h, p.pos[2] - axis[2] * h], [p.pos[0] + axis[0] * h, p.pos[1] + axis[1] * h, p.pos[2] + axis[2] * h]];
  }
  const pieceRadius = p => { let r = 0; for (const s of p.segs) if (F.alive[s]) r = Math.max(r, F.r[s]); return p.shape === 'split' ? r * 2 : r; };
  function segSegDist(a0, a1, b0, b1) {   // closest points of two segments: [distance, s on a, t on b]
    const d1 = sub(a1, a0), d2 = sub(b1, b0), r = sub(a0, b0), a = dot3(d1, d1), e = dot3(d2, d2), f = dot3(d2, r);
    let s, u;
    if (a < 1e-12 && e < 1e-12) return [Math.hypot(...r), 0, 0];
    if (a < 1e-12) { s = 0; u = clamp(f / e, 0, 1); }
    else {
      const c = dot3(d1, r);
      if (e < 1e-12) { u = 0; s = clamp(-c / a, 0, 1); }
      else { const b = dot3(d1, d2), den = a * e - b * b; s = den > 1e-12 ? clamp((b * f - c * e) / den, 0, 1) : 0; u = (b * s + f) / e; if (u < 0) { u = 0; s = clamp(-c / a, 0, 1); } else if (u > 1) { u = 1; s = clamp((b - c) / a, 0, 1); } }
    }
    const pa = [a0[0] + d1[0] * s, a0[1] + d1[1] * s, a0[2] + d1[2] * s], pb = [b0[0] + d2[0] * u, b0[1] + d2[1] * u, b0[2] + d2[2] * u];
    return [Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]), s, u, pa, pb];
  }
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  function findSupports(p) {
    const [a0, a1] = ends(p), rp = pieceRadius(p), out = [];
    for (const q of pieces) {
      if (q === p || q.died !== Infinity) continue;
      const [b0, b1] = ends(q), rq = pieceRadius(q);
      const [d, s, , pa, pb] = segSegDist(a0, a1, b0, b1);
      // (in contact, and not lying on top of it: a piece leans on another beside it or rests on one under it)
      if (d < rp + rq + 0.02 && pb[1] < pa[1] + 0.7 * (rp + rq)) out.push({ piece: q.index, s });
    }
    for (const [k, e] of [[0, a0], [1, a1]]) if (e[1] - rp < bedTop(e[0], e[2]) + 0.025) out.push({ piece: -1, s: k });
    // (resting on a solid, anywhere along it)
    if (solidTop) for (let k = 0; k <= 4; k++) { const s = k / 4, e = [a0[0] + (a1[0] - a0[0]) * s, a0[1] + (a1[1] - a0[1]) * s, a0[2] + (a1[2] - a0[2]) * s]; if (e[1] < solidRest(e[0], e[2], rp) + 0.025) out.push({ piece: -1, s }); }
    return out;
  }
  // stable while it rests on something either side of its middle (or lies on the ground or bed along its length)
  function stable(p) {
    let lo = false, hi = false;
    for (const sp of p.supports) {
      if (sp.piece >= 0 && pieces[sp.piece].died !== Infinity) { if (sp.s <= 0.55) lo = true; if (sp.s >= 0.45) hi = true; }
      if (sp.piece === -1) { if (sp.s <= 0.55) lo = true; if (sp.s >= 0.45) hi = true; }
    }
    return lo && hi;
  }
  // settle a piece onto what is under it: lay it along its horizontal heading on the highest supports there (the line
  // resting on the top of the supports' outline that spans its middle), a little toward the fire's middle
  function settle(p) {
    const L = p.y1 - p.y0, rp = pieceRadius(p) * (p.shape === 'split' ? 0.5 : 1);
    let axis = qrot(p.quat, [0, 1, 0]), hx = axis[0], hz = axis[2], hl = Math.hypot(hx, hz);
    if (hl < 0.2) { hx = p.pos[0] - bed.x; hz = p.pos[2] - bed.z; hl = Math.hypot(hx, hz); if (hl < 1e-3) { hx = 1; hz = 0; hl = 1; } const a = rand() * 0.6 - 0.3; [hx, hz] = [hx * Math.cos(a) - hz * Math.sin(a), hx * Math.sin(a) + hz * Math.cos(a)]; hl = Math.hypot(hx, hz); }
    hx /= hl; hz /= hl;
    const pull = p.settles ? 0 : 0.08 + 0.1 * rand();   // (a piece that falls the first time falls inward a little)
    p.settles++; p.rested = true;
    const below = p.pos[1] + 0.01;   // (it falls: it lands only on what is below its middle)
    // (where it can lie with its middle at (cx, cz): the heights its axis must clear along it, and the lowest line over them)
    const lineAt = (cx, cz) => {
      const K = 7, xs = [], ys = [];
      let onSolid = false;
      for (let k = 0; k < K; k++) {
        const u = (k / (K - 1) - 0.5) * L * 0.92, x = cx + hx * u, z = cz + hz * u;
        let top = bedTop(x, z);
        for (const q of pieces) {
          if (q === p || q.died !== Infinity || q.index === p.parent) continue;
          const [b0, b1] = ends(q), rq = pieceRadius(q);
          // the highest point of q's capsule over (x, z), if q passes under it
          const dx = b1[0] - b0[0], dz = b1[2] - b0[2], l2 = dx * dx + dz * dz;
          const s = l2 > 1e-9 ? clamp(((x - b0[0]) * dx + (z - b0[2]) * dz) / l2, 0, 1) : 0;
          const px = b0[0] + dx * s, pz = b0[2] + dz * s, py = b0[1] + (b1[1] - b0[1]) * s, hd = Math.hypot(x - px, z - pz);
          if (hd < rq && py + rq < below) top = Math.max(top, py + Math.sqrt(rq * rq - hd * hd));
        }
        const sr = solidRest(x, z, rp);
        if (sr > top + rp) onSolid = true;
        xs.push(u); ys.push(Math.max(top + rp, sr));
      }
      // (on the solids, finely along it and out to its very ends, so it clears their edges between the samples above)
      if (solidTop) {
        const du = Math.max(0.003, rp * 0.5), n = Math.ceil(L / du);
        for (let k = 0; k <= n; k++) { const u = -L / 2 + L * k / n, x = cx + hx * u, z = cz + hz * u, sr = solidRest(x, z, rp); if (sr > bedTop(x, z) + rp) { onSolid = true; xs.push(u); ys.push(sr); } }
      }
      // the lowest line above every (u, y) that passes over u = 0 (the upper hull's edge spanning the middle), its slope held
      // (an op's count told every pair of samples, on the solids: the samples squared)
      if (o.work && solidTop) o.work.add(xs.length * xs.length);
      return { best: restLine(xs, ys), ys, onSolid };
    };
    let cx = p.pos[0] + (bed.x - p.pos[0]) * pull, cz = p.pos[2] + (bed.z - p.pos[2]) * pull;
    let fit = lineAt(cx, cz);
    // (against a solid it would have to rise, or lie steeper than it can: it slides back toward the fire's middle, a
    // centimetre at a time, until it can lie there)
    if (fit.onSolid) {
      const tx = bed.x - cx, tz = bed.z - cz, tl = Math.hypot(tx, tz) || 1;
      for (let k = 1; k <= 25 && (!fit.best || fit.best.c > p.pos[1] + 1e-3); k++) { const nx = cx + tx / tl * 0.01, nz = cz + tz / tl * 0.01; if (Math.hypot(bed.x - nx, bed.z - nz) < 0.01) break; cx = nx; cz = nz; fit = lineAt(cx, cz); }
    }
    let best = fit.best;
    if (!best) { const top = Math.max(...fit.ys); best = { c: top, m: 0 }; }
    const dir = norm([hx, best.m, hz]);
    const newPos = [cx, Math.min(best.c, p.pos[1]), cz];   // (a fall never lifts a piece)
    // keep its roll about its own axis (a split stays a split) by turning its old axis onto the new one
    const q = qmul(qFromTo(norm(axis), dir), p.quat);
    const drop = Math.max(0, p.pos[1] - newPos[1]);
    const moved = Math.hypot(newPos[0] - p.pos[0], newPos[1] - p.pos[1], newPos[2] - p.pos[2]), turned = 2 * Math.acos(Math.min(1, Math.abs(qdot(q, p.quat))));
    if (moved < 0.01 && turned < 0.087) { p.settledAt = t; return 0; }   // (it has hardly moved: it stays as it was)
    p.pos = newPos; p.quat = norm4(q);
    p.poses.push({ t, pos: [...newPos], quat: [...p.quat], fall: +(Math.sqrt(2 * Math.max(drop, 0.005) / G) + 0.15).toFixed(3) });
    p.settledAt = t;
    placeSegments(p);
    geomDirty = true;
    disturb(p.index);
    return drop;
  }
  // break a piece where its sound wood is thinnest: the segment there crumbles into the bed, the two sides fall as pieces
  function breakPiece(p, k) {
    const segs = p.segs.filter(s => F.alive[s]), at = segs.indexOf(k);
    const sides = [segs.slice(0, at), segs.slice(at + 1)];
    crumble(k);
    p.died = t;
    const where = [F.cx[k], F.cy[k], F.cz[k]];
    const kids = [];
    for (const side of sides) {
      if (!side.length) continue;
      const y0 = F.y0[side[0]], y1 = F.y1[side[side.length - 1]];
      const axis = qrot(p.quat, [0, 1, 0]), mid = (y0 + y1) / 2 - (p.y0 + p.y1) / 2;
      const child = { index: pieces.length, id: `${p.id}.${kids.length + 1}`, type: p.type, shape: p.shape, length: y1 - y0, diameter: p.diameter, density: p.density, born: t, died: Infinity, parent: p.index,
        segs: side, pos: [p.pos[0] + axis[0] * mid, p.pos[1] + axis[1] * mid, p.pos[2] + axis[2] * mid], quat: [...p.quat], poses: [], supports: [], y0, y1, fuel: p.fuel, settledAt: t,
        mass0: side.reduce((a, s) => a + F.mV0[s], 0), root: p.root ?? p.index, dirty: false, rested: false, settles: 0 };
      child.poses.push({ t, pos: [...child.pos], quat: [...child.quat], fall: 0 });
      for (const s of side) F.piece[s] = child.index;
      pieces.push(child); kids.push(child);
    }
    emit({ kind: 'break', piece: p.index, at: where, children: kids.map(c => c.index) });
    disturb(p.index);
    emit({ kind: 'sparks', piece: p.index, at: where, n: Math.round(clamp(20 + 60 * Math.sqrt(p.mass0), 10, 120)), speed: 2.2 });
    for (const c of kids) { geomDirty = true; settle(c); c.supports = findSupports(c); c.dirty = false; emit({ kind: 'fall', piece: c.index }); }
  }
  // a segment's char and ash go to the bed
  // what rests on piece q must be looked at again (q broke, fell or burned away)
  function disturb(q) { for (const p of pieces) if (p.died === Infinity && p.supports.some(sp => sp.piece === q)) p.dirty = true; }
  function crumble(s) {
    // (its char joins the bed's coals, bringing its heat; any sound wood left burns on in the bed)
    const add = F.mC[s] + 0.3 * F.mV[s], Tin = F.kind[s] === 2 ? Math.max(F.Tg[s], F.Tc[s]) : 0.7 * F.Ts[s] + 0.3 * F.Tc[s];
    if (add > 0) bed.T = (bed.T * bed.mC + Tin * add) / (bed.mC + add + 1e-12);
    bed.mC += F.mC[s]; bed.mV += F.mV[s]; bed.mAsh += F.mAsh[s];
    F.alive[s] = 0; F.mC[s] = 0; F.mV[s] = 0; F.mB[s] = 0; F.mAsh[s] = 0; F.Q[s] = 0; F.flame[s] = 0; F.flaming[s] = 0;
    bed.fromPieces++;
  }
  function merge(p) {
    for (const s of p.segs) if (F.alive[s]) crumble(s);
    p.died = t;
    emit({ kind: 'merge', piece: p.index });
    disturb(p.index);
    geomDirty = true;
  }

  // ---- the gas over the fire: McCaffrey's plume from each source, merged; the lean from the wind
  // a source: { x, y, z, Q (kW), D (m) }
  function gasAt(x, y, z, list = srcs, skip = -1) {
    let s15 = 0, v3 = 0;
    const [lx, ly, lz] = glob.lean;
    for (const s of list) {
      if (s.seg === skip) continue;
      const ex = x - s.x, ey = y - s.y, ez = z - s.z;
      const along = ex * lx + ey * ly + ez * lz, rx = ex - lx * along, ry = ey - ly * along, rz = ez - lz * along;
      const rho2 = rx * rx + ry * ry + rz * rz;
      const ze = Math.max(along, 0) + 0.25 * s.D, b = 0.5 * s.D + 0.13 * ze;
      let g = Math.exp(-rho2 / (b * b));
      if (along < 0) g *= Math.exp(-((along / (0.3 * s.D + 0.01)) ** 2));
      if (g < 1e-4) continue;
      const m = mccaffrey(ze, s.Q, Ta);
      const dT = m.dT * g, u = m.u * g;
      s15 += dT * Math.sqrt(dT); v3 += u * u * u;
    }
    let dT = Math.pow(s15, 2 / 3), V = Math.cbrt(v3), wholeDT = 0;
    // the fire as a whole: its flames merge into one flame zone over the burning area (McCaffrey's plume of the summed heat
    // from the flames' base, as wide as the burning area low down): a piece is bathed in the other pieces' flames
    const W = whole, Qw = W.Q - (skip >= 0 ? pieceQ[F.piece[skip]] ?? 0 : 0);
    if (Qw > 0.05 && list === srcs) {
      const ex = x - W.x, ey = y - W.y, ez = z - W.z;
      const along = ex * lx + ey * ly + ez * lz, rx = ex - lx * along, ry = ey - ly * along, rz = ez - lz * along;
      // (heights from Heskestad's virtual origin, z0 = 0.083 Q^0.4 - 1.02 D: so the mean flame tip, a 500 K rise, stands at
      // Heskestad's flame height)
      const z0 = 0.083 * Math.pow(Qw, 0.4) - 1.02 * W.D;
      const ze = Math.max(Math.max(along, 0) - z0, 0.02), b = 0.5 * W.D + 0.13 * Math.max(along, 0), q = (rx * rx + ry * ry + rz * rz) / (b * b);
      let g = Math.exp(-q * q);
      if (along < 0) g *= Math.exp(-((along / 0.06) ** 2));
      if (g > 1e-4) { const m = mccaffrey(ze, Qw, Ta); wholeDT = m.dT * g; V = Math.max(V, m.u * g); }
    }
    // (merging widens the flame's hot core, it does not make it hotter: the time-averaged continuous flame is its ceiling)
    const cap = 2.91 * Ta;
    return { dT: Math.min(Math.max(dT, wholeDT), cap), local: Math.min(dT, cap), whole: Math.min(wholeDT, cap), V };
  }
  const whole = { x: 0, y: 0, z: 0, Q: 0, D: 0.1 };
  let pieceQ = [];
  // the radiation from the flames on a small sphere at a point (W/m^2 of its cross-section), point sources outside the
  // flames, the flames' own gas inside
  function flameRadiation(x, y, z, immersion) {
    let q = 0;
    for (const s of srcs) {
      const ex = x - s.cx, ey = y - s.cy, ez = z - s.cz, d2 = ex * ex + ey * ey + ez * ez + s.b * s.b;
      q += P.radiantFraction * s.Q * 1000 / (4 * Math.PI * d2);
    }
    return q * (1 - immersion);
  }

  // ---- one step
  function step() {
    stepGuard();
    events = [];
    const h = dt;
    // lay what is laid now
    while (nextFuel < fuel.length && fuel[nextFuel].tPlace <= t + 1e-9) addPiece(fuel[nextFuel++]);
    if (geomDirty) rebuildGeometry();
    // the breeze at the fire (sheltered by the ring and the ground)
    const w = windFn(t), wv = Array.isArray(w) ? w : (w.vec ? [w.vec[0], w.vec[2]] : [0, 0]);
    const U = Math.hypot(wv[0], wv[1]) * P.shelter;
    glob.wind = wv; glob.U = U;
    const tilt = flameTilt(Math.max(glob.Qflame, 0.05), glob.D, U * (glob.Qflame > 0 ? 0.8 : 1));   // (the structure shelters its own flames a little)
    glob.tilt = tilt;
    glob.lean = U > 1e-3 ? norm([Math.sin(tilt) * wv[0] / (U / P.shelter), Math.cos(tilt), Math.sin(tilt) * wv[1] / (U / P.shelter)]) : [0, 1, 0];
    // blowing on the tinder: the breath now; its jet at the fire leans the flames away from the mouth, and each out-breath
    // lifts sparks from what glows there
    let blowB = null;
    for (const b of blows) if (t >= b.t0 && t <= b.t1) blowB = b;
    glob.blow = 0;
    if (blowB && blowB.from) {
      const uf = jetAt(blowB, t, blowB.at[0], blowB.at[1] + 0.03, blowB.at[2]), hx = blowB.dir[0], hz = blowB.dir[2], hl = Math.hypot(hx, hz) || 1, k = 1.4 * uf / (uf + 1.2);
      glob.blow = uf; glob.blowDir = [hx / hl, hz / hl]; void k;
      if (uf > 0.3 && !blowB.sparked) {
        blowB.sparked = true;
        let hot = 0; for (let i = 0; i < S; i++) if (F.alive[i] && Math.hypot(F.cx[i] - blowB.at[0], F.cz[i] - blowB.at[2]) < 0.12) hot = Math.max(hot, clamp((F.Ts[i] - 700) / 400, 0, 1));
        if (hot > 0.05) emit({ kind: 'sparks', piece: -1, at: [...blowB.at], n: Math.round(4 + 18 * hot), speed: 0.8 + 0.5 * uf });
      }
    }
    match = ign && t >= ign.t && t <= ign.until ? ign : null;
    burner = burner0 && t >= (burner0.from ?? -Infinity) && t < (burner0.until ?? Infinity) ? burner0 : null;
    if (match && match.seg === undefined) {
      // the match is held to the piece nearest its point (the tinder, normally)
      let best = -1, bd = Infinity;
      for (let i = 0; i < S; i++) if (F.alive[i]) { const d = Math.hypot(F.cx[i] - match.point[0], F.cy[i] - match.point[1], F.cz[i] - match.point[2]) - F.r[i]; if (d < bd) { bd = d; best = i; } }
      match.seg = bd < 0.06 ? best : -1;
    }
    const ox = glob.yO2;

    let Qflame = 0, Qglow = 0, mdotSmoke = 0, mdotSteam = 0, mdotSoot = 0, demand = 0;
    for (let i = 0; i < S; i++) {
      if (!F.alive[i]) continue;
      const kind = F.kind[i], x = F.cx[i], y = F.cy[i], z = F.cz[i];
      // the gas round it, its speed, the radiation reaching it
      // (a segment's own flame stands off its surface: it is not in its own plume, it takes the flame's feedback below)
      const g = gasAt(x, y, z, srcs, kind === 2 ? -1 : i);
      let V = Math.max(g.V, 0.25) + U * (0.4 + 0.6 * F.open[i]) + glob.draft * (1 - F.open[i] * 0.5);
      let pilot = false, dTg = g.dT;
      if (match && i === match.seg) { pilot = true; dTg = Math.max(dTg, 900); }
      // (the stream: its average; a breath's own response is worked out below, after the step)
      const blow = blowB ? blowB.speed * Math.exp(-((Math.hypot(x - blowB.at[0], y - blowB.at[1], z - blowB.at[2]) / 0.15) ** 2)) : 0;
      V += blow;
      const oxi = ox;
      if (exposure) { dTg = 0; V = 0.3; }
      // (the fire's merged flame zone wraps a thin stick all round, but bathes only the half of a thick piece that faces into
      // the fire; its own and its neighbours' flames lick all round it)
      if (!pilot && !exposure && kind !== 2) { const half = 0.5 * clamp((2 * F.r0[i] * F.kP[i] - 0.02) / 0.06, 0, 1); dTg = Math.max(g.local, (1 - half) * g.whole + half * g.local); }
      const Tg = Ta + dTg; F.gasT[i] = Tg; F.gasV[i] = V;
      const immersion = clamp((dTg - 150) / 500, 0, 1);
      const epsG = 1 - Math.exp(-P.flameKappa * Math.max(glob.D, 0.05));
      let qin = 0;   // absorbed radiation (W/m^2 of surface)
      let sumF = 0, inc = 0;
      for (const [j, v] of view[i]) { const T = F.Ts[j]; inc += v * T * T * T * T; sumF += v; }
      const Fb = F.Fbed[i], Tb = bed.T;
      inc += Fb * Tb * Tb * Tb * Tb;
      const rest = Math.max(0, 1 - sumF - Fb);
      inc += rest * (0.5 * Ta ** 4 + 0.5 * Tsky ** 4);
      qin = eps * SIGMA * inc;
      F.qPieces[i] = qin;
      // the flames: their gas round it, and their light from further off (a cylinder's surface takes 1/pi of the flux on its
      // cross-section, averaged)
      // (the flame gas fills what it sees of the open air round it; toward its neighbours it sees their surfaces through a
      // few centimetres of gas)
      const epsGap = 1 - Math.exp(-P.flameKappa * 0.04);
      qin += eps * immersion * SIGMA * (Tg ** 4 - Ta ** 4) * (epsG * rest + epsGap * (1 - rest)) + eps * flameRadiation(x, y, z, immersion) / Math.PI * rest;
      // its own flame's feedback to its surface (Quintiere: some 10 to 25 kW/m^2 from wood's flames), as its gas flux grows
      if (F.flaming[i] && kind !== 2) qin += P.selfFlux * Math.min(1, F.mdotV[i] / Math.max(F.kP[i] * 2 * Math.PI * F.r[i] * F.len[i], 1e-6) / (2 * P.critFlux));
      if (exposure) qin = eps * exposure.flux * 1000 + eps * SIGMA * Ta ** 4;
      F.qin[i] = qin; F.qGas[i] = qin - F.qPieces[i];
      const Dh = 2 * F.r[i];
      const hc = hCylinder(V, kind === 2 ? 2 * F.fibre[i] : Dh, F.Ts[i], Tg);
      F.qConv[i] = hc * (Tg - F.Ts[i]);

      if (kind === 2) stepBundle(i, h, Tg, hc, qin, pilot, dTg, oxi, blow);
      else if (kind === 1) stepThin(i, h, Tg, hc, qin, oxi, V);
      else stepThick(i, h, Tg, hc, qin, oxi, V);
      // a breath's quick response at its height (recorded, not fed back): the jet's air past the char speeds its oxidation as
      // the square root of the air's speed; the surface heats until radiation and convection carry the extra heat away
      F.dTb[i] = 0;
      if (blowB && blowB.from && F.alive[i] && F.mdotOx[i] > 0) {
        const tp = blowB.t0 + (0.38 + 0.62 * 0.12) * (blowB.t1 - blowB.t0), u = jetAt(blowB, tp, x, y, z);
        const area = Math.max(F.kP[i] * 2 * Math.PI * Math.max(F.r[i], 1e-4) * F.len[i], 1e-6), qox = F.mdotOx[i] * P.dHc / area;
        const Ts = F.Ts[i], extra = qox * (Math.sqrt((V + u) / Math.max(V, 0.05)) - 1);
        F.dTb[i] = clamp(extra / (4 * eps * SIGMA * Ts * Ts * Ts + hc), 0, 400);
      }

      // flaming: pyrolysis gas above the critical flux with a pilot (held down to the extinction flux)
      const area = Math.max(F.kP[i] * 2 * Math.PI * F.r[i] * F.len[i], 1e-6);
      const flux = F.mdotV[i] / area;
      const hasPilot = pilot || dTg > P.pilotRise || F.Ts[i] > P.autoIgnition || (F.flaming[i] && flux > P.extFlux);
      const was = F.flaming[i];
      F.flaming[i] = flamesOn && F.mdotV[i] > 0 && hasPilot && (flux > (was ? P.extFlux : P.critFlux) || (kind === 2 && F.mdotV[i] > 1e-5)) ? 1 : 0;
      if (F.flaming[i] && !was) emit({ kind: 'catch', piece: F.piece[i], seg: i });
      const chi = P.chi * clamp(0.55 + 0.45 * glob.phi, 0.4, 1);
      if (F.flaming[i]) {
        F.Q[i] = chi * F.mdotV[i] * P.dHv / 1000;
        Qflame += F.Q[i];
        mdotSmoke += (1 - chi) * F.mdotV[i];
        mdotSoot += F.mdotV[i] * 0.012 * (1 + 4 * (1 - clamp(glob.phi, 0, 1)));
        totals.volatilesBurned += chi * F.mdotV[i] * h;
        totals.smoke += (1 - chi) * F.mdotV[i] * h;
      } else {
        F.Q[i] = 0;
        mdotSmoke += F.mdotV[i];
        totals.smoke += F.mdotV[i] * h;
      }
      totals.volatiles += F.mdotV[i] * h;
      const qGlow = F.mdotOx[i] * P.dHc / 1000;
      Qglow += qGlow;
      totals.charBurned += F.mdotOx[i] * h;
      mdotSteam += F.evap[i];
      totals.steam += F.evap[i] * h;
      demand += F.Q[i] + qGlow;
      // pops: water and resin boiling out of wood that is heating through
      F.pop[i] += h * F.evap[i] * 2.5e3 * (0.3 + F.resin[i]) * (F.Ts[i] > 400 ? 1 : 0.2) + h * F.mdotOx[i] * 40;
    }
    // the bed
    stepBed(h, ox, U);
    Qflame += bed.Qflame;
    mdotSmoke += bed.mdotV * (bed.Qflame > 0 ? 1 - P.chi : 1);
    Qglow += bed.mdotOx * P.dHc / 1000;
    demand += bed.mdotOx * P.dHc / 1000;
    totals.charBurned += bed.mdotOx * h;
    if (burner) Qflame += burner.hrr;
    glob.Qflame = Qflame; glob.Qglow = Qglow; glob.Q = Qflame + Qglow;
    const dE = (Qflame - (burner ? burner.hrr : 0) + Qglow) * 1000 * h;
    totals.energy += dE; totals.energyFlame += (Qflame - (burner ? burner.hrr : 0)) * 1000 * h; totals.energyGlow += Qglow * 1000 * h;
    totals.dryLost += 0;   // (counted where it happens)
    glob.smoke = { tar: mdotSmoke, steam: mdotSteam, soot: mdotSoot };
    // the sources for the next step's gas; the burning area and the flames' base; the draft
    srcs = [];
    let ax = 0, az = 0, aw = 0, ymin = Infinity, xs = [], zs = [];
    for (let i = 0; i < S; i++) {
      if (!F.alive[i] || F.Q[i] <= 0.002) continue;
      const D = Math.max(2 * F.r[i] * F.kP[i], 0.02) + 0.3 * F.len[i];
      srcs.push({ seg: i, x: F.cx[i], y: F.cy[i] + F.r[i] * 0.5, z: F.cz[i], Q: F.Q[i], D, cx: F.cx[i], cy: F.cy[i] + 0.3 * heskestad(F.Q[i], D) + 0.05, cz: F.cz[i], b: 0.5 * D + 0.06 });
      ax += F.cx[i] * F.Q[i]; az += F.cz[i] * F.Q[i]; aw += F.Q[i]; ymin = Math.min(ymin, F.cy[i] - F.r[i]); xs.push(F.cx[i]); zs.push(F.cz[i]);
    }
    if (bed.Qgas + bed.Qflame > 0.01) srcs.push({ x: bed.x, y: bed.y + bed.h, z: bed.z, Q: bed.Qgas + bed.Qflame, D: 2 * bed.R, cx: bed.x, cy: bed.y + bed.h + 0.05, cz: bed.z, b: bed.R, bed: true });
    if (match) srcs.push({ x: match.point[0], y: match.point[1], z: match.point[2], Q: match.Q, D: 0.015, cx: match.point[0], cy: match.point[1] + 0.03, cz: match.point[2], b: 0.03 });
    if (burner) {
      // a gas burner: a disc of sources
      const n = 12, R = burner.diameter / 2, at = burner.at ?? ringC;
      srcs.push({ x: at[0], y: at[1], z: at[2], Q: burner.hrr / (n + 1), D: burner.diameter / 3, cx: at[0], cy: at[1] + 0.3 * heskestad(burner.hrr, burner.diameter), cz: at[2], b: R });
      for (let k = 0; k < n; k++) { const a = 2 * Math.PI * k / n; srcs.push({ x: at[0] + 0.65 * R * Math.cos(a), y: at[1], z: at[2] + 0.65 * R * Math.sin(a), Q: burner.hrr / (n + 1), D: burner.diameter / 3, cx: at[0], cy: at[1], cz: at[2], b: R }); }
      ymin = Math.min(ymin, at[1]); aw += burner.hrr; ax += at[0] * burner.hrr; az += at[2] * burner.hrr; xs.push(at[0] - R, at[0] + R); zs.push(at[2] - R, at[2] + R);
    }
    if (aw > 0) {
      const mx = ax / aw, mz = az / aw;
      let r2 = 0; for (let k = 0; k < xs.length; k++) r2 = Math.max(r2, (xs[k] - mx) ** 2 + (zs[k] - mz) ** 2);
      glob.D = Math.max(0.08, 2 * Math.sqrt(r2) + 0.06);
      if (burner) glob.D = burner.diameter;
      glob.base = ymin; glob.cx = mx; glob.cz = mz;
    } else if (bed.Qgas + bed.Qflame > 0.01) { glob.D = 2 * bed.R; glob.base = bed.y + bed.h; glob.cx = bed.x; glob.cz = bed.z; }
    const Qf = Qflame + bed.Qgas;   // (bed.Qflame is in Qflame)
    pieceQ = new Array(pieces.length).fill(0);
    for (let i = 0; i < S; i++) if (F.alive[i] && F.Q[i] > 0) pieceQ[F.piece[i]] += F.Q[i];
    Object.assign(whole, { x: glob.cx ?? ringC[0], y: glob.base, z: glob.cz ?? ringC[2], Q: aw > 0 || bed.Qgas + bed.Qflame > 0.01 ? Qf : 0, D: glob.D });
    glob.height = heskestad(Qf, glob.D);
    glob.flameTop = glob.base + glob.height * Math.cos(glob.tilt);
    draft(demand, U);
    // sparks: whole pops, by chance
    for (let i = 0; i < S; i++) {
      if (!F.alive[i] || F.pop[i] < 1e-3) continue;
      if (F.pop[i] >= 1) {
        const u = rand() - 0.5, s = i;
        emit({ kind: 'pop', piece: F.piece[s], seg: s, at: [F.cx[s] + F.ax[s] * u * F.len[s], F.cy[s] + F.ay[s] * u * F.len[s] + F.r[s], F.cz[s] + F.az[s] * u * F.len[s]], n: 1 + Math.floor(rand() * 5), speed: +(1.2 + rand() * 2.2).toFixed(2) });
        F.pop[i] -= 0.4 + 1.2 * rand();
      }
    }
    // the structure: breaks, falls, crumbling into the bed (every half second)
    if (Math.floor((t + h) * 2) !== Math.floor(t * 2)) structure();
    // (t is kept within CAMPFIRE_LIMITS.time and h at least dt's least, so a step always moves it on: an endless run
    // of steps that never reach a time is refused rather than looped)
    const t1 = t + h;
    if (!(t1 > t)) throw new Error(`campfire: the time no longer advances at t = ${t} s with steps of ${h} s`);
    t = t1;
    return events;
  }

  // two nodes: the surface layer and the core; the char front between them
  function stepThick(i, h, Tg, hc, qin, ox, V) {
    const r = F.r[i], rv = F.rv[i], len = F.len[i], kP = F.kP[i], rho = F.rho[i];
    const A = kP * 2 * Math.PI * r * len, Af = kP * 2 * Math.PI * Math.max(rv, 1e-4) * len;
    const delta = r - rv, charred = delta > 1e-5;
    const e = Math.min(Math.max(P.layer, 0.5 * delta), r), fch = clamp(delta / e, 0, 1);   // (the hot half of the char stores heat with the surface)
    const rhoC = P.charYield * rho;
    // the surface layer's heat capacity per area (its water while it has any)
    const Cs = e * (fch * rhoC * P.cChar + (1 - fch) * rho * P.cWood) + (F.mWs[i] / A) * P.cWater;
    // char oxidation at the surface: the lesser of its kinetics and oxygen's diffusion, slowed by ash and by a flame
    const Ts = F.Ts[i];
    let mox = 0;
    const charOnSurface = F.mC[i] > 1e-9 && charred;
    const flux = F.mdotV[i] / A;
    if (charOnSurface && Ts > 550) {
      const hm = hc / ((353 / ((Ts + Tg) / 2)) * 1100), rhoF = 353 / ((Ts + Tg) / 2);
      const ash = F.mAsh[i] / (P.ashBulk * A);
      const yO2 = P.yO2 * (0.3 + 0.7 * F.open[i]) * ox / (1 + flux / P.critFlux * 0.5);
      const kin = P.oxA * Math.exp(-P.oxE / (RG * Ts)) * yO2 / P.yO2, dif = hm * rhoF * yO2 / P.sO2 / (1 + ash / 0.0008);
      mox = 1 / (1 / Math.max(kin, 1e-12) + 1 / Math.max(dif, 1e-12));   // kg/m^2/s
    }
    const qox = mox * P.dHc * P.surfaceShare;
    // conduction inward: through the char to the front (k rises with T: radiation across the pores), or into the wood
    const kc = P.charK[0] + P.charK[1] * Ts * Ts * Ts;
    // (the heat soaks into the wood ahead through a layer that thickens as sqrt(pi alpha t), not at once into its middle)
    if (Ts > Ta + 20) F.tq[i] += h;
    const pen = Math.min(Math.max(rv - e, 1e-4) / 2, Math.sqrt(Math.PI * P.kWood / (rho * P.cWood) * Math.max(F.tq[i], 1)) + 5e-4);
    let G, Tin;
    if (charred) { G = 1 / (Math.max(delta, e * 0.5) / kc); Tin = P.Tp; }
    else { G = 1 / (e / (2 * P.kWood) + pen / P.kWood); Tin = F.Tc[i]; }
    // implicit in Ts: Cs dTs/dt = qin + h (Tg - Ts) - eps sigma Ts^4 + qox - G (Ts - Tin)
    const T3 = Ts * Ts * Ts, a = qin + hc * Tg + 3 * eps * SIGMA * T3 * Ts + qox + G * Tin, b = hc + 4 * eps * SIGMA * T3 + G;
    let Tn = (Cs * Ts + h * a) / (Cs + h * b);
    let evap = 0;
    if (F.mWs[i] > 0 && Tn > 373) {
      const E = Cs * A * (Tn - 373), w = Math.min(F.mWs[i], E / P.Lv);
      F.mWs[i] -= w; evap += w; Tn = 373 + (E - w * P.Lv) / (Cs * A);
    }
    F.Ts[i] = Tn;
    // the heat that went inward this step
    const qcond = G * (Tn - Tin) * A * h;   // J
    let dV = 0;
    const Vcore = Math.PI * rv * rv * len * (kP > 1 ? 1 : 1);
    if (!charred && Tn >= P.Tp && F.mWs[i] <= 0) { F.rv[i] = Math.max(0, rv - 1e-5); }   // the front starts
    if (charred && rv > 0) {
      // at the front: what soaks into the wood ahead heats the core; the rest pyrolyses wood
      const toCore = rv > 5e-4 ? Math.min(Math.max(qcond, 0), P.kWood * (P.Tp - F.Tc[i]) / Math.max(pen, 1e-4) * Af * h) : 0;
      const left = Math.max(0, qcond - Math.max(toCore, 0));
      const water = Vcore > 1e-12 ? F.mWc[i] / Vcore : 0;   // kg of water per m^3 of core
      const Hv = rho * (P.cWood * Math.max(P.Tp - F.Tc[i], 0) + P.Lp) + water * (P.Lv + P.cWater * Math.max(0, 373 - F.Tc[i]));
      // (pyrolysis takes time: wood heated right through does not gas all at once. The front goes no faster than a small
      // multiple of the regression of burning wood that thick, 2.2e-6 b^-0.6 m/s, Block's and Heskestad's crib rate)
      const bMax = P.frontCap * 2.2e-6 * Math.pow(Math.max(2 * F.r0[i] * kP, 0.004), -0.6) * h;
      dV = Math.min(left / Hv, Vcore, Math.max(0, Vcore - Math.PI * Math.max(rv - bMax, 0) ** 2 * len));
      evap += heatCore(i, toCore, Vcore);
      if (dV > 0) {
        const dm = rho * dV, dw = water * dV;
        F.mV[i] = Math.max(0, F.mV[i] - dm); F.mC[i] += P.charYield * dm;
        F.mWc[i] = Math.max(0, F.mWc[i] - dw); evap += dw;
        F.mdotV[i] = (1 - P.charYield) * dm / h;
        totals.dryLost += (1 - P.charYield) * dm;
        F.rv[i] = Math.sqrt(Math.max(0, rv * rv - dV / (Math.PI * len)));
      } else F.mdotV[i] = 0;
    } else {
      F.mdotV[i] = 0;
      evap += heatCore(i, Math.max(qcond, 0), Vcore);
    }
    // the char's outside burns away
    if (mox > 0) {
      const dmo = Math.min(F.mC[i], mox * A * h), ashed = dmo * F.ashFrac[i] / P.charYield;
      F.mC[i] -= dmo; F.mAsh[i] += ashed;
      F.mdotOx[i] = (dmo - ashed) / h;
      totals.dryLost += dmo - ashed;
      const dVc = dmo / rhoC;
      F.r[i] = Math.sqrt(Math.max(F.rv[i] * F.rv[i], r * r - dVc / (Math.PI * len)));
      // ash beyond a millimetre or so falls off into the bed
      const keep = P.ashBulk * A * 0.0012;
      if (F.mAsh[i] > keep) { bed.mAsh += F.mAsh[i] - keep; F.mAsh[i] = keep; }
    } else F.mdotOx[i] = 0;
    F.evap[i] = evap / h;
  }
  // the core takes Q joules; returns the water it boiled off
  function heatCore(i, Q, Vcore) {
    if (Vcore < 1e-12) return 0;
    const C = F.rho[i] * P.cWood * Vcore + F.mWc[i] * P.cWater;
    let Tc = F.Tc[i] + Q / C, w = 0;
    if (F.mWc[i] > 0 && Tc > 373) { const E = C * (Tc - 373); w = Math.min(F.mWc[i], E / P.Lv); F.mWc[i] -= w; Tc = 373 + (E - w * P.Lv) / C; }
    F.Tc[i] = Math.min(Tc, P.Tp);
    return w;
  }
  // one node: a thin twig heats through at once and its wood pyrolyses at an Arrhenius rate
  function stepThin(i, h, Tg, hc, qin, ox, V) {
    const len = F.len[i], r = Math.max(F.r[i], 1e-4), A = F.kP[i] * 2 * Math.PI * r * len;
    const C = F.mV[i] * P.cWood + F.mC[i] * P.cChar + (F.mWs[i] + F.mWc[i]) * P.cWater + 1e-9;
    const Ts = F.Ts[i];
    let mox = 0;
    if (F.mC[i] > 1e-9 && Ts > 550) {
      const rhoF = 353 / ((Ts + Tg) / 2), hm = hc / (rhoF * 1100), ash = F.mAsh[i] / (P.ashBulk * A);
      const flux = F.mdotV[i] / A, yO2 = P.yO2 * (0.2 + 0.8 * F.open[i]) * ox / (1 + flux / P.critFlux * 1.5);
      const kin = P.oxA * Math.exp(-P.oxE / (RG * Ts)) * yO2 / P.yO2, dif = hm * rhoF * yO2 / P.sO2 / (1 + ash / 0.0008);
      mox = 1 / (1 / Math.max(kin, 1e-12) + 1 / Math.max(dif, 1e-12)) * Math.min(1, F.mC[i] / Math.max(F.mV0[i] * 0.05, 1e-9) + 0.2);
    }
    const qox = mox * P.dHc * P.surfaceShare;
    const T3 = Ts * Ts * Ts, a = qin + hc * Tg + 3 * eps * SIGMA * T3 * Ts + qox, b = hc + 4 * eps * SIGMA * T3;
    let Tn = (C * Ts + h * A * a) / (C + h * A * b);
    let evap = 0;
    const water = F.mWs[i] + F.mWc[i];
    if (water > 0 && Tn > 373) { const E = C * (Tn - 373), w = Math.min(water, E / P.Lv); const k = water > 0 ? w / water : 0; F.mWs[i] *= 1 - k; F.mWc[i] *= 1 - k; evap = w; Tn = 373 + (E - w * P.Lv) / C; }
    // pyrolysis
    let dm = 0;
    if (Tn > 450 && F.mV[i] > 0) {
      const k = P.pyroA * Math.exp(-P.pyroE / (RG * Tn));
      dm = F.mV[i] * (1 - Math.exp(-k * h));
      Tn -= dm * P.Lp / C;
      F.mV[i] -= dm; F.mC[i] += P.charYield * dm;
      totals.dryLost += (1 - P.charYield) * dm;
    }
    F.mdotV[i] = (1 - P.charYield) * dm / h;
    F.Ts[i] = Tn; F.Tc[i] = Tn;
    if (mox > 0) {
      const dmo = Math.min(F.mC[i], mox * A * h), ashed = dmo * F.ashFrac[i] / P.charYield;
      F.mC[i] -= dmo; F.mAsh[i] += ashed; F.mdotOx[i] = (dmo - ashed) / h; totals.dryLost += dmo - ashed;
    } else F.mdotOx[i] = 0;
    // its radius: the sound wood and the char it keeps
    const vol = F.mV[i] / F.rho[i] + F.mC[i] / (P.charYield * F.rho[i]);
    F.r[i] = Math.sqrt(Math.max(vol, 0) / (Math.PI * len)); F.rv[i] = Math.sqrt(Math.max(F.mV[i] / F.rho[i], 0) / (Math.PI * len));
    F.evap[i] = evap / h;
  }
  // the tinder bundle: the fire runs through it; its fibres burn out in seconds; its char glows and goes to ash
  function stepBundle(i, h, Tg, hc, qin, pilot, dTg, ox, blow) {
    const len = F.len[i], R = F.r0[i], Ag = 2 * Math.PI * R * len, rf = F.fibre[i], rhoF = F.rho[i];
    const m0 = F.mV0[i], unburnt = F.mV[i] - F.mB[i];
    // the fibres not yet alight preheat (their own heat capacity, fibre area by the gas, the outline by radiation)
    const Af = 2 * Math.max(unburnt, 0) / (rhoF * rf);
    const C = Math.max(unburnt, 1e-9) * P.cWood + F.mWs[i] * P.cWater;
    const Ts = F.Tc[i];
    const T3 = Ts * Ts * Ts, Arad = Ag * (1 - F.f[i]);
    const conv = hc * Af * 0.15;
    let Tn = (C * Ts + h * (Arad * (qin + 3 * eps * SIGMA * T3 * Ts) + conv * Tg)) / (C + h * (Arad * 4 * eps * SIGMA * T3 + conv));
    let evap = 0;
    if (F.mWs[i] > 0 && Tn > 373) { const E = C * (Tn - 373), w = Math.min(F.mWs[i], E / P.Lv); F.mWs[i] -= w; evap += w; Tn = 373 + (E - w * P.Lv) / C; }
    F.Tc[i] = Math.min(Tn, 700);
    // catching: a pilot at it, a flame engulfing it, or hot enough
    if (F.f[i] === 0 && (pilot || F.Tc[i] > 600)) { F.f[i] = 0.02; }
    if (F.f[i] > 0 && F.f[i] < 1) {
      const M = F.mW0[i] > 0 ? F.mWs[i] / Math.max(unburnt, 1e-9) : 0;
      const Qig = P.cWood * Math.max(600 - F.Tc[i], 0) + M * (P.Lv + P.cWater * Math.max(0, 373 - F.Tc[i])) + 1e4;
      const v = P.spreadFlux * (1 + blow / 1.2 + glob.U / 3) / (F.packing[i] * rhoF * Qig);
      const df = Math.min(1 - F.f[i], v * h / len);
      const caught = df * m0;
      F.f[i] += df;
      F.mB[i] += Math.min(caught, unburnt);
      const w = F.mWs[i] * Math.min(1, df / Math.max(1 - F.f[i] + df, 1e-9)); F.mWs[i] -= w; evap += w;
    }
    // the burning fibres give their gas within seconds
    let dm = 0;
    if (F.mB[i] > 0) { dm = F.mB[i] * (1 - Math.exp(-h / P.fibreBurn)); F.mB[i] -= dm; F.mV[i] -= dm; F.mC[i] += P.charYield * dm; totals.dryLost += (1 - P.charYield) * dm; }
    F.mdotV[i] = (1 - P.charYield) * dm / h;
    // the char threads glow: heated by the flames round them and their own burning, losing their light
    let mox = 0;
    if (F.mC[i] > 1e-9) {
      const Tgl = Math.max(F.Tg[i], F.Tc[i]);
      const Ac = 2 * F.mC[i] / (P.charYield * rhoF * rf), rho2 = 353 / ((Tgl + Tg) / 2), hcf = hCylinder(Math.max(F.gasV[i], 0.3), 2 * rf, Tgl, Tg), hm = hcf / (rho2 * 1100);
      const yO2 = P.yO2 * (0.3 + 0.7 * F.open[i]) * ox * (F.mB[i] > 1e-6 ? 0.35 : 1);
      const kin = P.oxA * Math.exp(-P.oxE / (RG * Tgl)) * yO2 / P.yO2, dif = hm * rho2 * yO2 / P.sO2;
      mox = Tgl > 550 ? 1 / (1 / Math.max(kin, 1e-12) + 1 / Math.max(dif, 1e-12)) : 0;
      // (a thread's glow is quick: its temperature is where heat in balances heat out; the bundle's outline radiates)
      const Aout = Math.min(Ac, Ag * 1.2), qo = mox * P.dHc * P.surfaceShare * Ac, hconv = hcf * Ac * 0.2;
      let T = Tgl;
      for (let it = 0; it < 4; it++) { const T3b = T * T * T; T = (qo + qin * Aout + hconv * Tg + 3 * eps * SIGMA * T3b * T * Aout) / (hconv + 4 * eps * SIGMA * T3b * Aout); }
      F.Tg[i] = clamp(T, Ta, 1400);
      const dmo = Math.min(F.mC[i], mox * Ac * h), ashed = dmo * F.ashFrac[i] / P.charYield;
      F.mC[i] -= dmo; F.mAsh[i] += ashed; F.mdotOx[i] = (dmo - ashed) / h; totals.dryLost += dmo - ashed;
    } else { F.mdotOx[i] = 0; F.Tg[i] = Ta; }
    // what the bundle shows: its glowing threads where they are
    F.Ts[i] = F.mC[i] > 0.02 * m0 * P.charYield ? Math.max(F.Tc[i], F.Tg[i]) : F.Tc[i];
    F.evap[i] = evap / h;
  }

  // the ember bed: coals and ash; heated by what is over it, burning where air reaches it, radiating to the sky
  function stepBed(h, ox, U) {
    const V = bed.mC / P.bedBulk + bed.mV / 500 + bed.mAsh / P.ashBulk;
    if (V < 1e-7) { bed.T = Math.max(Ta, bed.T - 2 * h); bed.mdotOx = 0; bed.Qgas = 0; bed.mdotV = 0; bed.Qflame = 0; return; }
    bed.R = clamp(Math.cbrt(V / 0.55), 0.06, ringR * 0.9);
    bed.h = Math.min(2 * V / (Math.PI * bed.R * bed.R), 0.22);
    bed.y = groundAt(bed.x, bed.z);
    const Ab = Math.PI * bed.R * bed.R * 1.15;
    // what over it radiates down on it, by reciprocity; the rest of its sky
    let down = 0, seen = 0;
    // (the face of a piece toward the coals heats within seconds to near their temperature, whatever its average)
    for (let i = 0; i < S; i++) if (F.alive[i] && F.Fbed[i] > 0) { const A = F.kP[i] * 2 * Math.PI * F.r[i] * F.len[i], f = F.Fbed[i] * A / Ab, Tf = Math.max(F.Ts[i], Math.min(0.85 * bed.T, 1050)); down += f * Tf ** 4; seen += f; }
    seen = Math.min(seen, 0.9);
    bed.open = 1 - seen;
    const g = gasAt(bed.x, bed.y + bed.h + 0.02, bed.z, srcs.filter(s => !s.bed));
    const Tg = Ta + g.dT, immersion = clamp((g.dT - 150) / 500, 0, 1), epsG = 1 - Math.exp(-P.flameKappa * Math.max(glob.D, 0.05));
    const qin = eps * SIGMA * (down + (1 - seen) * Tsky ** 4) + eps * epsG * immersion * SIGMA * (Tg ** 4 - Ta ** 4) + eps * flameRadiation(bed.x, bed.y + bed.h, bed.z, immersion);
    const Vel = 0.4 + U * 0.6 + g.V * 0.3 + glob.draft * 0.5;
    const hc = hCylinder(Vel, 0.03, bed.T, Tg);
    // coals: the surface share that burns is the coal surface the air reaches; the bed's air from the draft and the breeze
    const T = bed.T, rhoF = 353 / ((T + Tg) / 2), hm = hc / (rhoF * 1100);
    const coal = clamp(bed.mC / (P.bedBulk * Ab * 0.02), 0, 1);   // (a layer 2 cm deep covers the bed)
    const ashCover = bed.mAsh / (P.ashBulk * Ab);
    const yO2 = P.yO2 * ox * (0.35 + 0.4 * bed.open);
    const kin = P.oxA * Math.exp(-P.oxE / (RG * T)) * yO2 / P.yO2, dif = hm * rhoF * yO2 / P.sO2 / (1 + ashCover / 0.004);
    // (a bed of coals burns through its depth where the draft draws air in: 2 cm coals packed half solid have some 150
    // m^2 of surface per m^3, and air reaches the top 3 cm or so; it radiates only from its top)
    const depthArea = 1.3 + 100 * Math.min(bed.h, 0.02);
    const mox = T > 550 ? coal * 1 / (1 / Math.max(kin, 1e-12) + 1 / Math.max(dif, 1e-12)) * depthArea : 0;
    // (hot coals burn mostly to CO at their surface, which burns above them in small blue flames)
    const qox = mox * P.dHc * P.bedShare;
    const C = Math.max(bed.mC * P.cChar * 0.4, 0.05) / Ab;   // (the coals near the top respond within a minute)
    const T3 = T * T * T, Gg = 4;   // W/m^2/K into the ground under it
    const a = qin + hc * Tg + 3 * eps * SIGMA * T3 * T + qox + Gg * Ta, b = hc + 4 * eps * SIGMA * T3 + Gg;
    bed.T = clamp((C * T + h * a) / (C + h * b), Ta, 1400);   // (campfire coals measure up to about 1400 K)
    const dmo = Math.min(bed.mC, mox * Ab * h), ashed = dmo * 0.05;
    bed.mC -= dmo; bed.mAsh += ashed; bed.mdotOx = (dmo - ashed) / h;
    totals.dryLost += dmo - ashed;
    bed.Q = bed.mdotOx * P.dHc / 1000;
    bed.Qgas = bed.Q * (1 - P.bedShare);
    // broken wood in the bed: it pyrolyses at the bed's heat (an Arrhenius rate, no faster than a minute's burning) and its
    // gas flames over the coals while they are hot
    if (bed.mV > 1e-7) {
      const k = Math.min(P.pyroA * Math.exp(-P.pyroE / (RG * Math.max(bed.T, 300))), 1 / 60);
      const dm = bed.mV * (1 - Math.exp(-k * h));
      bed.mV -= dm; bed.mC += P.charYield * dm;
      const gas = (1 - P.charYield) * dm / h, chi = bed.T > 700 ? P.chi : 0;
      bed.mdotV = gas; bed.Qflame = chi * gas * P.dHv / 1000;
      totals.volatiles += gas * h; totals.volatilesBurned += chi * gas * h; totals.smoke += (1 - chi) * gas * h; totals.dryLost += gas * h;
    } else { bed.mdotV = 0; bed.Qflame = 0; }
  }

  // the draft: air drawn into the structure by its hot column, and driven in by the wind; heat release inside limited by it
  function draft(demand, U) {
    let n = 0, sx = 0, sz = 0, ymin = Infinity, ymax = -Infinity, proj = 0, Tsum = 0;
    for (let i = 0; i < S; i++) {
      if (!F.alive[i]) continue;
      n++; sx += F.cx[i]; sz += F.cz[i]; ymin = Math.min(ymin, F.cy[i] - F.r[i]); ymax = Math.max(ymax, F.cy[i] + F.r[i] + Math.abs(F.ay[i]) * F.len[i] / 2);
      proj += 2 * F.r[i] * F.kP[i] * F.len[i]; Tsum += F.gasT[i];
    }
    if (!n) { glob.phi = 1; glob.yO2 = 1; glob.draft = 0; glob.air = 0; return; }
    const mx = sx / n, mz = sz / n;
    let R = 0; for (let i = 0; i < S; i++) if (F.alive[i]) R = Math.max(R, Math.hypot(F.cx[i] - mx, F.cz[i] - mz) + F.r[i]);
    R = Math.max(R, 0.05);
    const H = Math.max(ymax - Math.min(ymin, bed.y + bed.h), 0.03);
    const Aenv = 2 * Math.PI * R * H + Math.PI * R * R;
    const porosity = Math.exp(-proj / Aenv * 1.3);
    const Tin = Math.max(Ta + 1, Tsum / n);
    const rho = 353 / Ta, dp = rho * G * (H + 0.5 * glob.height) * (1 - Ta / Tin);
    const v = Math.sqrt(2 * Math.max(dp, 0) / rho);
    const Aopen = porosity * 2 * Math.PI * R * H * 0.6 + 0.15 * porosity * Math.PI * R * R;
    const air = 0.6 * Aopen * rho * v + 0.25 * rho * U * porosity * 2 * R * H;   // kg/s
    const supply = air * 3000;                                                     // kW the air can burn (3 MJ/kg)
    glob.air = air; glob.draft = v; glob.porosity = porosity; glob.Tin = Tin;
    glob.structure = { x: mx, z: mz, R, H, y: ymin };
    const need = Math.max(demand * 0.6, 1e-6);   // (about 0.4 of the flames burn above the structure, in air they entrain there)
    glob.phi = clamp(supply / need, 0, 10);
    glob.yO2 = clamp(0.25 + 0.75 * Math.min(1, glob.phi), 0.25, 1);
  }

  // every half second: bed view factors, broken pieces, falls, crumbling
  function structure() {
    let changed = false;
    for (const p of pieces) {
      if (p.died !== Infinity) continue;
      const live = p.segs.filter(s => F.alive[s]);
      if (!live.length) { p.died = t; emit({ kind: 'out', piece: p.index }); changed = true; continue; }
      if (p.shape === 'bundle') {
        // burned out: its ash and threads drop into the bed
        if (live.every(s => F.f[s] >= 0.999 && F.mB[s] < 1e-6 && F.mC[s] < 0.15 * F.mV0[s] * P.charYield)) { merge(p); changed = true; }
        continue;
      }
      // its sound wood: where it is thinnest
      let weakest = -1, wv = Infinity, sound = 0, total = 0;
      for (const s of live) {
        const integ = (F.rv[s] / F.r0[s]) ** 2;
        if (integ < wv) { wv = integ; weakest = s; }
        sound += F.mV[s]; total += F.mV0[s];
      }
      const thin = p.diameter < 0.03;
      const breakAt = thin ? 0.12 : 0.1;
      const lying = p.supports.some(sp => sp.piece === -1 && sp.s === 0) && p.supports.some(sp => sp.piece === -1 && sp.s === 1);
      // burned down: a small piece lying in the bed crumbles into it
      const left = live.reduce((a, s) => a + F.mV[s] + F.mC[s], 0);
      if ((thin && sound < 0.15 * total && (lying || p.parent >= 0)) || left < 0.003) { merge(p); changed = true; continue; }
      if (wv < breakAt && live.length >= 2 && !(lying && p.parent >= 0 && live.length < 3)) { breakPiece(p, weakest); changed = true; continue; }
      if (wv < breakAt * 0.5 && live.length === 1 && thin) { merge(p); changed = true; continue; }
    }
    if (changed || geomDirty) rebuildGeometry();
    // what lost its support falls (and what rested on that is looked at in turn)
    for (let pass = 0; pass < 6; pass++) {
      let fell = false;
      for (const p of pieces) {
        if (p.died !== Infinity || !p.dirty || p.shape === 'bundle' || t - p.settledAt < 3) continue;   // (a fallen piece lies a moment before it can fall again)
        p.dirty = false;
        const was = p.supports, now = findSupports(p);
        // (a piece laid by hand falls if it is not held either side of its middle; one that has settled falls again only
        // when something it rested on has gone from under it)
        const lost = was.some(sp => sp.piece >= 0 && (pieces[sp.piece].died !== Infinity || !now.some(n => n.piece === sp.piece)));
        p.supports = now;
        if (p.rested ? lost && !stable(p) : !stable(p)) { const d = settle(p); p.supports = findSupports(p); if (d > 0.003) emit({ kind: 'fall', piece: p.index, drop: +d.toFixed(3) }); fell = true; }
      }
      if (!fell) break;
      rebuildGeometry();
    }
    // the bed's view from each segment
    for (let i = 0; i < S; i++) {
      if (!F.alive[i] || bed.R < 0.05 || (bed.mC + bed.mAsh) < 1e-5) { F.Fbed[i] = 0; continue; }
      const top = bed.y + bed.h * 0.6, dx = bed.x - F.cx[i], dy = top - F.cy[i], dz = bed.z - F.cz[i];
      const rho = Math.hypot(dx, dz), room = Math.max(0, 0.95 - (1 - F.open[i]));
      if (rho < bed.R && F.cy[i] - F.r[i] < bed.y + bed.h + 0.02) { F.Fbed[i] = Math.min(0.45, room); continue; }   // (lying in the coals)
      const d2 = dx * dx + dy * dy + dz * dz, d = Math.sqrt(d2), cosB = clamp(Math.max(-dy / Math.max(d, 1e-6), 0.2), 0, 1);   // (beside the mound it sees its side)
      const e = [dx / d, dy / d, dz / d], si = Math.sqrt(Math.max(0, 1 - (e[0] * F.ax[i] + e[1] * F.ay[i] + e[2] * F.az[i]) ** 2));
      const omega = Math.PI * bed.R * bed.R * cosB / (d2 + bed.R * bed.R);
      F.Fbed[i] = clamp(Math.max(omega * si / (Math.PI * Math.PI), rho < bed.R + 0.08 && F.cy[i] < top + 0.05 ? 0.25 : 0), 0, room);
    }
  }

  // ---- what the fire gives at a point: the gas there (K, m/s) and the radiation on a small body facing the fire
  // (kW/m^2: from the flames, the glowing wood and the bed), for roasting and for anything near the fire
  function heatAt(p) {
    const [x, y, z] = p;
    const g = gasAt(x, y, z), immersion = clamp((g.dT - 150) / 500, 0, 1), epsG = 1 - Math.exp(-P.flameKappa * Math.max(glob.D, 0.05));
    let rad = flameRadiation(x, y, z, immersion) + epsG * immersion * SIGMA * ((Ta + g.dT) ** 4 - Ta ** 4);
    for (let i = 0; i < S; i++) {
      if (!F.alive[i] || F.Ts[i] < 500) continue;
      const ex = F.cx[i] - x, ey = F.cy[i] - y, ez = F.cz[i] - z, d2 = Math.max(ex * ex + ey * ey + ez * ez, (F.r[i] + 0.02) ** 2), d = Math.sqrt(d2);
      const s = Math.sqrt(Math.max(0, 1 - ((ex * F.ax[i] + ey * F.ay[i] + ez * F.az[i]) / d) ** 2));
      rad += eps * SIGMA * (F.Ts[i] ** 4 - Ta ** 4) / Math.PI * (2 * F.r[i] * F.kP[i] * F.len[i] * s) / d2;
    }
    if (bed.mC > 1e-4) {
      const ex = bed.x - x, ey = bed.y + bed.h - y, ez = bed.z - z, d2 = ex * ex + ey * ey + ez * ez + 1e-6, cosB = clamp(-ey / Math.sqrt(d2), 0, 1);
      rad += eps * SIGMA * (bed.T ** 4 - Ta ** 4) / Math.PI * Math.PI * bed.R * bed.R * cosB / (d2 + bed.R * bed.R) * clamp(bed.mC / 0.05, 0, 1);
    }
    return { gas: Ta + g.dT, velocity: g.V + glob.U, radiation: rad / 1000 };
  }

  // the record of the fire as a whole now
  function series() {
    const sm = glob.smoke ?? { tar: 0, steam: 0, soot: 0 };
    // smoke's colour: steam and tar white, soot dark, a hot clean fire's fine haze blue-grey
    const haze = (glob.Q) * 1.2e-5;
    const wW = sm.steam * 0.6 + sm.tar, wS = sm.soot * 6, wB = haze;
    const tot = wW + wS + wB + 1e-12;
    const rgb = [0, 1, 2].map(c => (wW * [0.86, 0.86, 0.85][c] + wS * [0.16, 0.15, 0.15][c] + wB * [0.52, 0.58, 0.68][c]) / tot);
    // light: the flames' soot glowing at about 1300 K and more as the fire grows, the embers at their own temperatures
    const Tsoot = 1150 + 220 * clamp(glob.Qflame / 40, 0, 1);
    const flameW = P.radiantFraction * glob.Qflame * 1000;
    const bb = T => blackbodyCached(T);
    let glowW = 0, glowLm = 0, glowT = 0;
    for (let i = 0; i < S; i++) {
      if (!F.alive[i] || F.Ts[i] < 700) continue;
      const A = F.kP[i] * 2 * Math.PI * F.r[i] * F.len[i] * F.open[i] * 0.7 + 1e-9, W = eps * SIGMA * (F.Ts[i] ** 4 - Ta ** 4) * A;
      const lm = W * bb(F.Ts[i]).efficacy; glowW += W; glowLm += lm; glowT += lm * F.Ts[i];
    }
    if (bed.mC > 1e-4 && bed.T > 700) { const W = eps * SIGMA * (bed.T ** 4 - Ta ** 4) * Math.PI * bed.R * bed.R * bed.open; const lm = W * bb(bed.T).efficacy; glowW += W; glowLm += lm; glowT += lm * bed.T; }
    // (soot's emissivity falls as 1/lambda^1.4: its colour reads hotter than its temperature, about 1.2 times)
    const flameLm = flameW * bb(Tsoot * 1.2).efficacy;
    const lm = flameLm + glowLm;
    const colourTemp = lm > 0 ? (flameLm * Tsoot * 1.2 + glowT) / lm : 1000;
    return {
      t, hrr: glob.Q, hrrFlame: glob.Qflame, hrrGlow: glob.Qglow, flameHeight: glob.height, flameTop: glob.flameTop, flameBase: glob.base, tilt: glob.tilt, lean: [...glob.lean], D: glob.D, blow: glob.blow, blowDir: [...glob.blowDir],
      flameTemp: Tsoot, colourTemp, light: { lumens: lm, flameLumens: flameLm, glowLumens: glowLm, watts: flameW + glowW }, flicker: { freq: puffing(glob.D), amp: clamp(0.12 + 0.2 * clamp(glob.Qflame / 30, 0, 1), 0, 0.35) * (glob.Qflame > 0.2 ? 1 : 0.3) },
      smoke: { rate: sm.tar + sm.steam + sm.soot, tar: sm.tar, steam: sm.steam, soot: sm.soot, rgb, opacity: clamp((sm.tar + sm.steam * 0.6 + sm.soot * 6) / 0.002, 0, 1) },
      air: { phi: glob.phi, draft: glob.draft, porosity: glob.porosity, kgPerS: glob.air }, wind: glob.U,
      bed: { mass: bed.mC, wood: bed.mV, ash: bed.mAsh, T: bed.T, R: bed.R, h: bed.h, x: bed.x, y: bed.y, z: bed.z, Qgas: bed.Qgas },
    };
  }
  const bbCache = new Map();
  function blackbodyCached(T) { const k = Math.round(T / 10); let v = bbCache.get(k); if (!v) { v = blackbody(k * 10); bbCache.set(k, v); } return v; }

  // where the light comes from: the flames' middle and the glow's middle (three points with shares)
  function lightPoints() {
    let fx = 0, fy = 0, fz = 0, fw = 0, gx = 0, gy = 0, gz = 0, gw = 0;
    for (let i = 0; i < S; i++) {
      if (!F.alive[i]) continue;
      if (F.Q[i] > 0) { const L = F.flame[i] || heskestad(F.Q[i], 0.05), w = F.Q[i]; fx += w * (F.cx[i] + glob.lean[0] * L * 0.4); fy += w * (F.cy[i] + glob.lean[1] * L * 0.4); fz += w * (F.cz[i] + glob.lean[2] * L * 0.4); fw += w; }
      if (F.Ts[i] > 750) { const w = (F.Ts[i] / 1000) ** 8 * F.r[i] * F.len[i]; gx += w * F.cx[i]; gy += w * F.cy[i]; gz += w * F.cz[i]; gw += w; }
    }
    if (bed.mC > 1e-3) { const w = (bed.T / 1000) ** 8 * bed.R * bed.R * 3; gx += w * bed.x; gy += w * (bed.y + bed.h + 0.03); gz += w * bed.z; gw += w; }
    const f = fw > 0 ? [fx / fw, fy / fw, fz / fw] : [ringC[0], (glob.base || 0) + 0.15, ringC[2]];
    const gl = gw > 0 ? [gx / gw, gy / gw, gz / gw] : [bed.x, bed.y + 0.05, bed.z];
    const top = [f[0] + glob.lean[0] * glob.height * 0.35, f[1] + glob.lean[1] * glob.height * 0.35, f[2] + glob.lean[2] * glob.height * 0.35];
    return { flame: f, glow: gl, top };
  }

  // the merged flame over each flaming segment: how high the plume stays 500 K above the air (local flame height)
  function segmentFlames() {
    for (let i = 0; i < S; i++) {
      if (!F.alive[i] || F.Q[i] <= 0) { F.flame[i] = 0; continue; }
      const own = heskestad(F.Q[i], Math.max(2 * F.r[i], 0.02));
      let lo = 0, hi = 2.0;
      const x = F.cx[i], y = F.cy[i] + F.r[i], z = F.cz[i], [lx, ly, lz] = glob.lean;
      if (gasAt(x + lx * 0.01, y + ly * 0.01, z + lz * 0.01).dT < 500) { F.flame[i] = own; continue; }
      for (let it = 0; it < 12; it++) { const m = (lo + hi) / 2; if (gasAt(x + lx * m, y + ly * m, z + lz * m).dT >= 500) lo = m; else hi = m; }
      F.flame[i] = Math.max(own, lo);
    }
  }

  return {
    step, get t() { return t; }, set t(v) { t = v; }, get S() { return S; }, F, pieces, bed, glob, totals,
    get events() { return events; }, get allEvents() { return allEvents; }, series, heatAt, lightPoints, segmentFlames,
    gasAt: (x, y, z) => gasAt(x, y, z), sources: () => srcs.map(s => ({ ...s })),
    // how high the gas on the fire's axis stays 500 K above the air (the mean flame tip), above the flames' base
    plumeFlameHeight() {
      const [lx, ly, lz] = glob.lean, x0 = whole.x, y0 = whole.y, z0 = whole.z;
      let lo = 0, hi = 6;
      if (gasAt(x0 + lx * 0.01, y0 + ly * 0.01, z0 + lz * 0.01).dT < 500) return 0;
      for (let it = 0; it < 30; it++) { const m = (lo + hi) / 2; if (gasAt(x0 + lx * m, y0 + ly * m, z0 + lz * m).dT >= 500) lo = m; else hi = m; }
      return lo;
    },
    advance(until) {
      if (!(Number.isFinite(until) && until - t0 <= LIM.time)) throw new Error(`campfire: advance to ${until} s: at most CAMPFIRE_LIMITS.time (${LIM.time} s) after the start`);
      while (t < until - 1e-9) step();
      return events;
    },
    // lay more pieces as the fire burns (a camper tending it): each at its tPlace, or now if that has passed
    lay(more) {
      const list = [].concat(more);
      if (fuel.length + list.length > LIM.pieces) throw new Error(`campfire: more than CAMPFIRE_LIMITS.pieces (${LIM.pieces}) pieces of fuel`);
      list.forEach((f, i) => checkPiece(f, `lay[${i}]`));
      for (const f of list) fuel.push({ ...f, tPlace: Math.max(f.tPlace ?? t, t), index: fuel.length });
      const tail = fuel.splice(nextFuel).sort((a, b) => a.tPlace - b.tPlace || a.index - b.index);
      fuel.push(...tail);
    },
    rebuild: rebuildGeometry, constants: P,
  };
}

// runCampfire(options, { until, every }): the fire from options.t0 (default 0) to `until` s, recorded every `every` s (0.5):
// -> { frames, every, t0, segments: { count, piece, y0, y1, r0, kind }, pieces (with poses, born, died, parent),
//   seg: { Ts, Tc, char (char depth over the radius), mass (share of dry mass left), r (outer radius / first), flame (m),
//   Q (kW), ash (0..1), wet (share of water left), dTb (K: a breath's quick heating of the char, at its height) } as Float32Array frames x S, series (per frame), events, totals, lights }
export function runCampfire(o, { until = 1500, every = 0.5, onFrame } = {}) {
  const fire = createCampfire(o);
  if (!(Number.isFinite(every) && every > 0)) throw new Error(`runCampfire: every must be a positive number of seconds, got ${every}`);
  if (!(Number.isFinite(until) && until - fire.t <= CAMPFIRE_LIMITS.time)) throw new Error(`runCampfire: until must be at most CAMPFIRE_LIMITS.time (${CAMPFIRE_LIMITS.time} s) after the start, got ${until}`);
  const t0 = fire.t, frames = Math.max(1, Math.floor((until - t0) / every + 1e-9) + 1);
  // (what the frames hold: at most CAMPFIRE_LIMITS.recorded values per field)
  if (frames > CAMPFIRE_LIMITS.recorded / 64) throw new Error(`runCampfire: ${frames} frames is more than CAMPFIRE_LIMITS allows (every ${every} s from ${t0} to ${until} s)`);
  const rec = { every, t0, frames, series: [], lights: [], fields: {} };
  const keys = ['Ts', 'Tc', 'char', 'mass', 'r', 'flame', 'Q', 'ash', 'wet', 'open', 'dTb'];
  let cap = 0, cols = 0;
  const store = {};
  const ensure = S => {
    if (S <= cols) return;
    const nc = Math.max(S, cols * 2, 64);
    if (frames * nc > CAMPFIRE_LIMITS.recorded) throw new Error(`runCampfire: ${frames} frames of ${nc} segments is more than CAMPFIRE_LIMITS.recorded (${CAMPFIRE_LIMITS.recorded}) values a field`);
    for (const k of keys) { const a = new Float32Array(frames * nc); if (store[k]) for (let f = 0; f < frames; f++) a.set(store[k].subarray(f * cols, f * cols + cols), f * nc); store[k] = a; }
    cols = nc;
  };
  const F = fire.F;
  const record = f => {
    fire.segmentFlames();
    ensure(fire.S);
    for (let s = 0; s < fire.S; s++) {
      const o2 = f * cols + s, alive = F.alive[s];
      store.Ts[o2] = alive ? (F.kind[s] === 2 ? Math.max(F.Ts[s], F.Tg[s] * (F.mC[s] > 0 ? 1 : 0)) : F.Ts[s]) : 0;
      store.Tc[o2] = alive ? F.Tc[s] : 0;
      store.char[o2] = F.kind[s] === 2 ? F.f[s] : F.kind[s] === 1 ? (F.mV0[s] > 0 ? 1 - F.mV[s] / F.mV0[s] : 0) : clamp((F.r0[s] - F.rv[s]) / F.r0[s], 0, 1);
      store.mass[o2] = alive ? (F.mV[s] + F.mC[s]) / F.mV0[s] : 0;
      store.r[o2] = alive ? (F.kind[s] === 2 ? clamp(1 - 0.6 * F.f[s] + 0.6 * (F.mC[s] + F.mAsh[s] * 3) / (F.mV0[s] * 0.25 + 1e-9) * 0.5, 0.15, 1) : F.r[s] / F.r0[s]) : 0;
      store.flame[o2] = alive ? F.flame[s] : 0;
      store.Q[o2] = alive ? F.Q[s] : 0;
      const A = F.kP[s] * 2 * Math.PI * Math.max(F.r[s], 1e-4) * F.len[s];
      store.ash[o2] = alive ? clamp(F.mAsh[s] / (90 * A * 0.0006), 0, 1) : 0;
      store.wet[o2] = F.mW0[s] > 0 ? (F.mWs[s] + F.mWc[s]) / F.mW0[s] : 0;
      store.open[o2] = F.open[s];
      store.dTb[o2] = F.alive[s] ? F.dTb[s] : 0;
    }
    rec.series.push(fire.series());
    rec.lights.push(fire.lightPoints());
    onFrame?.(fire, f);
  };
  record(0);
  for (let f = 1; f < frames; f++) { fire.advance(t0 + f * every); record(f); }
  const S = fire.S;
  rec.S = S;
  for (const k of keys) { const a = new Float32Array(frames * S); for (let f = 0; f < frames; f++) a.set(store[k].subarray(f * cols, f * cols + S), f * S); rec.fields[k] = a; }
  rec.segments = { count: S, piece: Float32Array.from(F.piece.subarray(0, S)), y0: Float32Array.from(F.y0.subarray(0, S)), y1: Float32Array.from(F.y1.subarray(0, S)), r0: Float32Array.from(F.r0.subarray(0, S)), kind: Float32Array.from(F.kind.subarray(0, S)) };
  rec.pieces = fire.pieces.map(p => ({ index: p.index, id: p.id, fuel: p.fuel, type: p.type, shape: p.shape, length: +(p.y1 - p.y0).toFixed(4), diameter: p.diameter, born: p.born, died: p.died === Infinity ? null : p.died,
    parent: p.parent, root: p.root ?? p.index, y0: p.y0, y1: p.y1, segs: [...p.segs], poses: p.poses, mass0: p.mass0 }));
  rec.events = fire.allEvents;
  rec.totals = { ...fire.totals };
  rec.fire = fire;
  return rec;
}

// A hot dog roasting at a stick's tip: its skin dries, then browns by the Maillard reaction (an Arrhenius rate, E 110
// kJ/mol: about two minutes at 160 C, ten seconds at 200 C) and blackens past 250 C; turned as it roasts, so its skin takes
// on average a third of the fire-facing radiation and the hot gas all round. Inside it warms by conduction (two nodes).
// roastHotdog({ heat: (t, [x, y, z]) => { gas, velocity, radiation (kW/m^2) }, path: [[t, x, y, z], ...], diameter: 0.024,
//   start: 278 (K, from a cooler), ambient: 300, dt: 0.1, turned: true }) -> [[t, Tskin, Tcore, browning 0..1, char 0..1], ...]
export function roastHotdog(o) {
  const path = o.path, D = o.diameter ?? 0.024, R = D / 2, Ta = o.ambient ?? 300, dt = o.dt ?? 0.1, every = o.every ?? 1;
  if (!Array.isArray(path) || !path.length || path.length > 1 << 16) throw new Error('roastHotdog: path must be a list of 1 to 65536 [t, x, y, z]');
  path.forEach((p, i) => { if (!Array.isArray(p) || p.length < 4 || !p.slice(0, 4).every(Number.isFinite) || (i && p[0] < path[i - 1][0])) throw new Error(`roastHotdog: path[${i}] must be [t, x, y, z] in time order`); });
  if (!(Number.isFinite(every) && every > 0)) throw new Error(`roastHotdog: every must be a positive number of seconds, got ${every}`);
  const rho = 1050, c = 3300, k = 0.45, e = 0.0015;
  const Cs = rho * c * e, Cc = rho * c * (R - e) / 2;   // per area (the core: its volume over the surface, R/2 - e)
  let Ts = o.start ?? 278, Tc = o.start ?? 278, wet = 0.08, brown = 0, char = 0;   // wet: kg/m^2 of water on and in the skin
  const out = [];
  // (the path's segment found from the last one: the times only go forward)
  let pi = 0;
  const at = tt => {
    while (pi < path.length - 2 && path[pi + 1][0] < tt) pi++;
    const i = pi, a = path[i], b = path[Math.min(i + 1, path.length - 1)], f = b[0] > a[0] ? clamp((tt - a[0]) / (b[0] - a[0]), 0, 1) : 0;
    return [a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, a[3] + (b[3] - a[3]) * f];
  };
  const t0 = path[0][0], t1 = path[path.length - 1][0];
  if (!(Number.isFinite(dt) && dt >= CAMPFIRE_LIMITS.dt[0] && dt <= CAMPFIRE_LIMITS.dt[1])) throw new Error(`roastHotdog: dt must be from ${CAMPFIRE_LIMITS.dt[0]} to ${CAMPFIRE_LIMITS.dt[1]} s, got ${dt}`);
  if (!(Number.isFinite(t0) && Number.isFinite(t1) && Math.abs(t0) <= CAMPFIRE_LIMITS.time && t1 - t0 <= CAMPFIRE_LIMITS.time)) throw new Error(`roastHotdog: the path's times must be within CAMPFIRE_LIMITS.time (${CAMPFIRE_LIMITS.time} s)`);
  if ((t1 - t0) / dt > CAMPFIRE_LIMITS.steps) throw new Error(`roastHotdog: ${Math.ceil((t1 - t0) / dt)} steps is more than CAMPFIRE_LIMITS.steps (${CAMPFIRE_LIMITS.steps})`);
  if ((t1 - t0) / every + 1 > CAMPFIRE_LIMITS.recorded / 64) throw new Error(`roastHotdog: a sample every ${every} s over ${t1 - t0} s is more than ${CAMPFIRE_LIMITS.recorded / 64} samples`);
  let next = t0;
  const guard = loopGuard('roastHotdog: time steps', CAMPFIRE_LIMITS.steps + 2);
  for (let t = t0; t <= t1 + 1e-9; t += dt) {
    guard();
    const q = o.heat(t, at(t));
    const h = hCylinder(Math.max(q.velocity, 0.3), D, Ts, q.gas);
    const share = o.turned === false ? 1 : 1 / Math.PI;
    const qin = 0.9 * q.radiation * 1000 * share + 0.9 * SIGMA * Ta ** 4 * (1 - share);
    const G = k / (e / 2 + (R - e) / 2);
    const T3 = Ts ** 3, a = qin + h * q.gas + 3 * 0.9 * SIGMA * T3 * Ts + G * Tc, b = h + 4 * 0.9 * SIGMA * T3 + G;
    let Tn = (Cs * Ts + dt * a) / (Cs + dt * b);
    if (wet > 0 && Tn > 373) { const E = Cs * (Tn - 373), w = Math.min(wet, E / 2.26e6); wet -= w; Tn = 373 + (E - w * 2.26e6) / Cs; }
    Tc += dt * G * (Tn - Tc) / Cc;
    Ts = Tn;
    brown += dt * 1.5e11 * Math.exp(-110e3 / (RG * Ts)) * (1 - brown);
    char += dt * 3.2e12 * Math.exp(-150e3 / (RG * Ts)) * (1 - char);
    if (t >= next - 1e-9) { out.push([+t.toFixed(2), +Ts.toFixed(1), +Tc.toFixed(1), +clamp(brown, 0, 1).toFixed(4), +clamp(char, 0, 1).toFixed(4)]); next += every; }
  }
  return out;
}
