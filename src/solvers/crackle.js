// Crackle: the net of cracks in a thin brittle coat that shrinks more than what it sits on. A glaze on a cooling pot (crazing, raku and ge ware), and, with
// the shrinkage given, a varnish, a paint layer or a skin of clay as it dries.
//
// - The pull. Once a glaze has set, glaze and body shrink by different amounts, and the body holds the glaze: its strain is
//   (a_glaze - a_body) (sets - skin) + a_body (mean - skin), skin the glaze's temperature and mean the wall's, and its stress E strain / (1 - nu) in every
//   direction. A glaze that shrinks less than its body is pressed, and never cracks.
// - A crack begins where the pull passes the strength of the spot (small flaws: uneven strength), and runs only if that pays for its surface: a crack
//   through a film of thickness h on a body as stiff as itself frees l s^2 / E' for each unit of its area (E' = E / (1 - nu^2), l = 1.98 h: Beuth 1992; Xia
//   and Hutchinson, "Crack patterns in thin films", J. Mech. Phys. Solids 48, 2000, eqs. 1, 10 and 12), so it runs while s >= K_Ic / sqrt(l). A coat
//   thinner than (K_Ic / s)^2 / 1.98 therefore does not crack, however many flaws it has.
// - It runs across the strongest pull, both ways from where it began, until it meets an older crack, an edge, or too little pull; then it waits there, and runs on
//   when the pull has grown enough.
// - It lets go of the pull across itself, and that comes back as 1 - exp(-d / l) with the distance d (their eq. 9), and along itself by nu times as much. So a
//   later crack turns to meet an older one at a right angle, and the gaps are halved and halved again as the pull grows. A place feels the cracks
//   it sees, not those behind them, each taking its share of what the others leave. Midway between two cracks 2 H apart that gives (1 - exp(-H / l))^4 of the
//   energy a lone crack frees; their eq. 30 is 2 tanh(H / 2l) - tanh(H / l): the same within 0.5 % of a lone crack's, for every H.
// Not in it: cracks that go on into the body or lift the coat off it, a coat's bending, water in the air that lets cracks creep for years, the speed of a crack.
//
// Plain JavaScript with no GPU, and the same bits on every machine for the same settings: only + - * / and square roots are used (radius and thickness too, if yours do). Metres, seconds, degrees C, pascals.
//
// crackle({
//   width, height       of a flat piece; wrap: true joins its left and right edges. Or a turned one (a bowl, a vase): height is the length of its
//   radius              profile, and radius(v) its radius there, v from 0 to 1; its width is then once round.
//   thickness           of the coat: a number or (u, v) => metres (default 0.0005); under 0.02 mm counts as bare.
//   course              what it goes through, in order of time: [{ t, skin, mean }] (coolWall makes one), or [{ t, strain }] with the coat's shrinkage less the
//                       body's given outright. Default: slowly from where the glaze sets to 20 C. Only a pull greater than before makes cracks.
//   coat: { expansion (1/K, 9.3e-6), sets (C, 560), strength (Pa, 48e6), toughness (Pa m^0.5, 0.75e6), E (Pa, 70e9), nu (0.22), reach (l / h, 1.98) },
//   body: { expansion (1/K, 6e-6) }      (expansions, setting point and strength: typical of such glazes and clays; toughness, E and nu: of soda-lime glass)
//   pull: [x, y]        more or less of the pull along the width and the height (default [1, 1]),
//   uneven (0.3), patch (m, 0.013): how unevenly it is pulled, and over what distance; flaws (0.4): how much weaker than the rest its weakest spots are;
//   wander (0.35): how crooked cracks run (these four: chosen), seed,
//   cell (m)            the grid the pull is kept on; default a sixth of l, at most CRACKLE_MOST cells. Later cracks
//                       meet older ones at 72 degrees at a third of l, 80 at a sixth, 82 at a tenth (the median; 90 by theory) })
// -> { cracks: [{ points: [u, v, ...] (0 to 1 across the width and the height; u runs on past 0 and 1 where a crack goes round), times: [t, ...] (when it came to
//      each point), long (m), t, skin (when it began: of
//      the course), stress (Pa, of an even coat then), open (m: how far it stands open at the end if it were alone; what dirt, ink or smoke stains is much wider),
//      ends: [a, b] (the number of the crack each end stopped at, -1: an edge or bare body, -2: the pull gave out) }], oldest first,
//      stress (Pa: the greatest), width, height, wrap, radius }
// crackleJob(o): the same as a generator that yields after every crack, to spread it over a page's frames; its return value is the result.
// crackleField(result, { nx, ny, far (m, 0.003) }) -> { distance: Float32Array (m to the nearest crack, `far` at most), nearest: Int32Array (its number, or -1) },
//   nx by ny, for a texture: rows from v = 0.
// coolWall({ thickness, from, stages: [{ seconds, air, h (W/m^2 K), emissivity }], k, rho, c, every }) -> a course: a wall cooled alike from both sides, in six
//   layers from its skin to its middle. Cooling in air is some h 10, emissivity 0.9; in water some h 1800, emissivity 0.
import { refuse } from './options.js';

export const CRACKLE_MOST = 1048576;
export const GLAZE = { expansion: 9.3e-6, sets: 560, strength: 48e6, toughness: 0.75e6, E: 70e9, nu: 0.22, reach: 1.98 };
const SEEN = 4, BARE = 2e-5, TAU = 6.283185307179586;
const above = (what, name, v) => { if (!(v > 0) || !Number.isFinite(v)) throw new Error(`${what}: ${name} must be a number above 0, not ${v}`); return v; };
const least0 = (what, name, v) => { if (!(v >= 0) || !Number.isFinite(v)) throw new Error(`${what}: ${name} must be a number of 0 or more, not ${v}`); return v; };
const clamp = (x, a, b) => Math.max(a, Math.min(b, x)), mix = (a, b, k) => a + (b - a) * k;
const round = x => x - Math.floor(x + 0.5); // the short way round
// e to the minus x, the same bits everywhere (Math.exp is each browser's own)
function fall(x) { if (x > 60) return 0; let n = 0; while (x > 0.25) { x /= 2; n++; } let s = 1; for (let i = 10; i > 0; i--) s = 1 - x / i * s; while (n--) s *= s; return s; }
// a number from 0 to 1 that belongs to four whole numbers
function chance(a, b, c, seed) {
  let h = Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca77) ^ Math.imul(c | 0, 0xc2b2ae3d) ^ Math.imul(seed | 0, 0x27d4eb2f);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); h = Math.imul(h ^ (h >>> 12), 0x297a2d39); return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}
// soft unevenness, -1 to 1, in patches one unit across; `round_` of them make a full turn (0: it does not close)
function soft(x, y, round_, which, seed) {
  const X = Math.floor(x), Y = Math.floor(y), f = v => v * v * v * (10 + v * (6 * v - 15)), a = f(x - X), b = f(y - Y), at = (i, j) => chance(round_ ? (X + i + round_) % round_ : X + i, Y + j, which, seed);
  return 2 * mix(mix(at(0, 0), at(1, 0), a), mix(at(0, 1), at(1, 1), a), b) - 1;
}

export function crackle(o) { const job = crackleJob(o); for (;;) { const r = job.next(); if (r.done) return r.value; } }

export function* crackleJob({ width = null, height, radius = null, wrap = false, thickness = 0.0005, coat = {}, body = {}, course = null, pull = [1, 1], uneven = 0.3, patch = 0.013, flaws = 0.4, wander = 0.35, seed = 1, cell = null, ...rest } = {}) {
  const me = 'crackle'; refuse(me, rest); refuse(`${me}: coat`, coat, Object.keys(GLAZE)); refuse(`${me}: body`, body, ['expansion']);
  const G = { ...GLAZE, ...coat }, B = body.expansion ?? 6e-6; above(me, 'height', height); above(me, 'patch', patch); for (const k of ['strength', 'toughness', 'E', 'reach']) above(me, `coat.${k}`, G[k]); for (const [k, v] of [['uneven', uneven], ['flaws', flaws], ['wander', wander]]) least0(me, k, v);
  if (uneven >= 0.5 || flaws >= 1) throw new Error(`${me}: uneven must be under 0.5 and flaws under 1`); if (!(G.nu >= 0 && G.nu < 0.5)) throw new Error(`${me}: coat.nu must be from 0 to 0.5, not ${G.nu}`);
  for (const [k, v] of [['coat.expansion', G.expansion], ['body.expansion', B], ['coat.sets', G.sets], ['seed', seed]]) if (!Number.isFinite(v)) throw new Error(`${me}: ${k} must be a number, not ${v}`);
  if (!Array.isArray(pull) || pull.length !== 2) throw new Error(`${me}: pull must be two numbers, [x, y]`); least0(me, 'pull', pull[0]); least0(me, 'pull', pull[1]);
  // the piece: how wide it is at each height
  const wideAt = radius ? v => { const r = radius(v); if (!(r >= 0) || !Number.isFinite(r)) throw new Error(`${me}: radius(${v}) must be 0 or more, not ${r}`); return TAU * r; } : () => width;
  if (radius) { wrap = true; width = 0; for (let i = 0; i <= 256; i++) width = Math.max(width, wideAt(i / 256)); } above(me, radius ? 'the greatest radius' : 'width', width);
  const thickAt = typeof thickness === 'function' ? thickness : () => thickness; if (typeof thickness !== 'function') above(me, 'thickness', thickness);
  if (cell === null) { let sum = 0, n = 0; for (let i = 0; i < 24; i++) for (let j = 0; j < 24; j++) { const h = thickAt((j + 0.5) / 24, (i + 0.5) / 24); if (h > BARE) { sum += h; n++; } } cell = Math.max(G.reach * (n ? sum / n : 0.0005) / 6, Math.sqrt(width * height / CRACKLE_MOST) * 1.001); } else above(me, 'cell', cell);
  const NX = Math.max(4, Math.round(width / cell)), NY = Math.max(4, Math.round(height / cell)), n = NX * NY; if (n > CRACKLE_MOST) throw new Error(`${me}: ${NX} x ${NY} cells are more than ${CRACKLE_MOST}: give a larger cell than ${cell}`);
  const dy = height / NY, W = new Float64Array(NY), bend = new Float64Array(NY), least = width * 1e-3; for (let j = 0; j < NY; j++) { W[j] = Math.max(least, wideAt((j + 0.5) / NY)); } for (let j = 0; j < NY; j++) { const a = Math.max(0, j - 1), b = Math.min(NY - 1, j + 1); bend[j] = (W[b] - W[a]) / ((b - a) * dy); }

  // the pull at each place, as shares of what an even coat bears: along x, along y, and askew; the coat there; what it can bear
  const xx = new Float32Array(n), yy = new Float32Array(n), xy = new Float32Array(n), thick = new Float32Array(n), weak = new Float32Array(n), turns = wrap ? Math.max(1, Math.round(width / patch)) : 0;
  for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
    const k = j * NX + i, u = (i + 0.5) / NX, v = (j + 0.5) / NY, h = thickAt(u, v); if (!(h >= 0) || !Number.isFinite(h)) throw new Error(`${me}: thickness(${u}, ${v}) must be 0 or more, not ${h}`); thick[k] = h;
    const x = u * (wrap ? turns : width / patch), y = v * height / patch; xx[k] = pull[0] * (1 + uneven * soft(x, y, turns, 1, seed)); yy[k] = pull[1] * (1 + uneven * soft(x, y, turns, 2, seed)); xy[k] = Math.sqrt(pull[0] * pull[1]) * uneven * soft(x, y, turns, 3, seed);
    let r = chance(i, j, 5, seed); r *= r; r *= r; r *= r; weak[k] = 1 - flaws * r * r * r * r; } // (most of it near full strength, a few spots much weaker)
  const E1 = G.E / (1 - G.nu * G.nu), strainOf = c => c.strain ?? (c.skin < G.sets ? (G.expansion - B) * (G.sets - c.skin) + B * ((c.mean ?? c.skin) - c.skin) : 0);
  if (!course) course = Array.from({ length: 2 }, (_, i) => { const T = i ? 20 : G.sets; return { t: i, skin: T, mean: T }; });
  if (!Array.isArray(course) || !course.length || !course.every(c => Number.isFinite(c?.strain ?? c?.skin) && Number.isFinite(strainOf(c)))) throw new Error(`${me}: course must be a list of { t, skin, mean } or { t, strain }`);

  const cracks = [], mark = new Int32Array(n), which = new Int32Array(n), PU = [], PV = [], own = new Int32Array(n), when = new Int32Array(n), stamp = new Int32Array(n), piece = new Int32Array(n), near = new Float32Array(n), near1 = new Float32Array(n * 6);
  // what each place sees: at most SEEN cracks, each [its normal there x, y, the way to it x, y, how far, how much of the pull across it is gone], and the pull as it was before any
  const seen = new Float32Array(n * SEEN * 6), count = new Uint8Array(n), x0 = xx.slice(), y0_ = yy.slice(), s0 = xy.slice();
  const hides = (a, A, b, B_) => { const c = a[A + 2] * b[B_ + 2] + a[A + 3] * b[B_ + 3]; return c > 0.5 && b[B_ + 4] * c > a[A + 4]; }; // is b behind a, as seen from here? (a taken as straight, and as reaching that far: so only within 60 degrees of the way to it)
  const hidden = k => { const at = k * SEEN * 6; for (let i = 0; i < count[k]; i++) if (seen[at + i * 6 + 5] > 0 && hides(seen, at + i * 6, near1, k * 6)) return true; return false; }; // (a tip, marked by a minus, hides nothing)
  function see(k) { // the crack in near1 is new to this place
    const o = k * 6, side = near1[o + 5] < 0, at = k * SEEN * 6; let m = count[k];
    if (!side) { let w = 0; for (let i = 0; i < m; i++) { if (hides(near1, o, seen, at + i * 6)) continue; if (w !== i) seen.copyWithin(at + w * 6, at + i * 6, at + i * 6 + 6); w++; } m = w; }
    if (m === SEEN) { let w = 0; for (let i = 1; i < m; i++) if (seen[at + i * 6 + 4] > seen[at + w * 6 + 4]) w = i; if (seen[at + w * 6 + 4] <= near1[o + 4]) return; seen.copyWithin(at + w * 6, at + (w + 1) * 6, at + m * 6); m--; }
    for (let i = 0; i < 6; i++) seen[at + m * 6 + i] = near1[o + i]; count[k] = ++m;
    let A = x0[k], C = y0_[k], B_ = s0[k]; for (let i = 0; i < m; i++) { const q = at + i * 6, a = seen[q], b = seen[q + 1], f = Math.abs(seen[q + 5]), NN = A * a * a + 2 * B_ * a * b + C * b * b, TT = A * b * b - 2 * B_ * a * b + C * a * a, NT = (C - A) * a * b + B_ * (a * a - b * b), n2 = NN * (1 - f), t2 = TT - G.nu * NN * f, s2 = NT * (1 - f); A = n2 * a * a + t2 * b * b - 2 * s2 * a * b; C = n2 * b * b + t2 * a * a + 2 * s2 * a * b; B_ = (n2 - t2) * a * b + s2 * (a * a - b * b); }
    xx[k] = A; yy[k] = C; xy[k] = B_;
  }
  const FALL = Float64Array.from({ length: 1025 }, (_, i) => fall(i / 128)), falls = x => x >= 8 ? 0 : mix(FALL[Math.floor(x * 128)], FALL[Math.floor(x * 128) + 1], x * 128 - Math.floor(x * 128));
  const reachOf = h => G.reach * Math.max(h, BARE), STEP = cell * 0.6, row = y => clamp(Math.floor(y / dy), 0, NY - 1), LONGEST = Math.ceil(6 * (width + height) / STEP), TRACK = Math.ceil(2.5 * cell / STEP) * 2;
  const cellOf = (u, y) => { const j = Math.floor(y / dy); if (j < 0 || j >= NY) return -1; if (wrap) u -= Math.floor(u); else if (u < 0 || u >= 1) return -1; return j * NX + Math.min(NX - 1, Math.floor(u * NX)); };
  const spot = { xx: 0, yy: 0, xy: 0, h: 0 };
  const look = (u, y) => { const q = clamp(y / dy - 0.5, 0, NY - 1), j = Math.min(NY - 2, Math.floor(q)), b = q - j; let p = (wrap ? u - Math.floor(u) : u) * NX - 0.5; if (!wrap) p = clamp(p, 0, NX - 1); let i = Math.floor(p), a = p - i; if (!wrap && i > NX - 2) { i = NX - 2; a = 1; } const i0 = (i + NX) % NX, i1 = (i + 1) % NX, A = j * NX + i0, B_ = j * NX + i1, C = A + NX, D = B_ + NX, m = f => mix(mix(f[A], f[B_], a), mix(f[C], f[D], a), b); spot.xx = m(xx); spot.yy = m(yy); spot.xy = m(xy); spot.h = m(thick); return spot; };
  const strongest = k => { const m = (xx[k] + yy[k]) / 2, d = (xx[k] - yy[k]) / 2; return m + Math.sqrt(d * d + xy[k] * xy[k]); };
  const ready = (k, s) => { const v = strongest(k) * s; return thick[k] > BARE && !mark[k] && v > weak[k] * G.strength && v * Math.sqrt(reachOf(thick[k])) > G.toughness ? v / weak[k] : 0; };
  let stress = 0, runs = 0;

  // one end of a crack, from (u, y) in the direction (tx, ty): where it runs, and what it stops at
  function run(u, y, tx, ty, id, side) {
    const path = []; for (let s = 0; s < LONGEST; s++) {
      const j = row(y), w = W[j], c = bend[j] / w * tx * STEP; const tx0 = tx; tx -= c * ty; ty += c * tx0; // (straight on a curved skin)
      const q = look(u, y), d = (q.xx - q.yy) / 2, h = Math.sqrt(d * d + q.xy * q.xy), lean = h / ((q.xx + q.yy) / 2 + 0.05), l = reachOf(q.h); // it goes across the strongest pull (px, py), the more surely the stronger that is than the other
      if (h > 1e-9) { const e = d / h; const px = Math.sqrt(Math.max(0, (1 + e) / 2)), py = Math.sqrt(Math.max(0, (1 - e) / 2)) * (q.xy < 0 ? -1 : 1); let gx = -py, gy = px; if (gx * tx + gy * ty < 0) { gx = -gx; gy = -gy; } const k = Math.min(0.5, lean * STEP / (0.3 * l)); tx += gx * k; ty += gy * k; } // (how sharply it turns: chosen)
      const r = (chance(s, id, side > 0 ? 6 : 7, seed) - 0.5) * wander * Math.sqrt(STEP / l), t0 = tx; tx -= ty * r; ty += t0 * r; const long = Math.sqrt(tx * tx + ty * ty); tx /= long; ty /= long;
      const across = q.xx * ty * ty - 2 * q.xy * tx * ty + q.yy * tx * tx; if (stress * across * Math.sqrt(l) < G.toughness) return { path, end: -2 };
      u += tx * STEP / w; y += ty * STEP; const k = cellOf(u, y); if (k < 0) { path.push(wrap ? u : clamp(u, 0, 1), clamp(y, 0, height)); return { path, end: -1 }; } path.push(u, y); if (thick[k] <= BARE) return { path, end: -1 };
      if (mark[k] && (mark[k] !== id + 1 || s > TRACK)) { const p = which[k]; path.push(wrap ? u + round(PU[p] - u) : PU[p], PV[p]); return { path, end: mark[k] - 1 }; }
      if (own[k] === runs && Math.abs((s + 1) * side - when[k]) > TRACK) return { path, end: id }; // (come back to itself)
      const J = Math.floor(k / NX), I = k % NX; for (let b = Math.max(0, J - 1); b <= Math.min(NY - 1, J + 1); b++) for (let a = -1; a <= 1; a++) { const i = wrap ? (I + a + NX) % NX : I + a; if (i < 0 || i >= NX) continue; const K = b * NX + i; if (own[K] !== runs) { own[K] = runs; when[K] = (s + 1) * side; } }
    } return { path, end: -2 };
  }

  function tear(k0, c) {
    runs++; const id = cracks.length, u0 = (k0 % NX + 0.5) / NX, y0 = (Math.floor(k0 / NX) + 0.5) * dy, d = (xx[k0] - yy[k0]) / 2, h = Math.sqrt(d * d + xy[k0] * xy[k0]), turn = chance(k0, 0, 8, seed) * 2 - 1;
    let px, py; if (h > 1e-9) { const e = d / h; px = Math.sqrt(Math.max(0, (1 + e) / 2)); py = Math.sqrt(Math.max(0, (1 - e) / 2)) * (xy[k0] < 0 ? -1 : 1); } else { px = turn; py = Math.sqrt(1 - turn * turn); } // (pulled alike every way: any direction)
    const one = run(u0, y0, -py, px, id, 1), two = one.end === id ? { path: [], end: id } : run(u0, y0, py, -px, id, -1), U = [], V = []; for (let i = two.path.length - 2; i >= 0; i -= 2) { U.push(two.path[i]); V.push(two.path[i + 1]); } U.push(u0); V.push(y0); for (let i = 0; i < one.path.length; i += 2) { U.push(one.path[i]); V.push(one.path[i + 1]); }
    const m = U.length; if (m < 6) { weak[k0] = weak[k0] * 1.1 + 1e-6; return false; } // (it did not get away from its flaw)
    cracks.push({ points: [], times: [], long: 0, t: c.t, skin: c.skin, stress, open: 2 * reachOf(thick[k0]) / E1, ends: [two.end, one.end], U, V }); cracks[id].long = opened(id, U, V, false); for (let i = 0; i < m; i++) cracks[id].times.push(c.t); return true;
  }
  // a tip that stopped for want of pull runs on once there is more
  function resume(id, side, c) {
    runs++; const q = cracks[id], { U, V } = q, m = U.length, [a, b] = side ? [m - 1, m - 3] : [0, 2], x = (U[a] - U[b]) * W[row(V[a])], y = V[a] - V[b], L = Math.sqrt(x * x + y * y); if (!(L > 0)) return false;
    const { path, end } = run(U[a], V[a], x / L, y / L, id, side ? 1 : -1); if (path.length < 6) return false; const u = [U[a]], v = [V[a]]; for (let i = 0; i < path.length; i += 2) { u.push(path[i]); v.push(path[i + 1]); } q.long += opened(id, u, v, true); q.ends[side] = end; u.shift(); v.shift(); const t = u.map(() => c.t);
    if (side) { for (let i = 0; i < u.length; i++) { U.push(u[i]); V.push(v[i]); q.times.push(c.t); } } else { q.U = u.reverse().concat(U); q.V = v.reverse().concat(V); q.times = t.concat(q.times); } return true;
  }
  // a piece of crack (U, V) is there: its cells are its own, and what lies near lets go. Gives its length. `on`: it goes on from a tip, which has let go of what lies nearest to it already
  let told = 0; function opened(id, U, V, on) {
    const m = U.length; told++; let long = 0; for (let i = 0; i < m; i++) { const k = cellOf(U[i], V[i]); PU.push(U[i]); PV.push(V[i]); if (k >= 0 && !mark[k]) { mark[k] = id + 1; which[k] = PU.length - 1; } if (i) { const x = (U[i] - U[i - 1]) * W[row(V[i])], y = V[i] - V[i - 1]; long += Math.sqrt(x * x + y * y); } }
    // the nearest piece of the crack for each cell near it: spread from the crack's own cells outward, each asking about the piece its neighbour has, and those beside that
    const hit = []; let du = 0, dv = 0, along = 0; const off = (k, i) => { const r = Math.floor(k / NX), w = W[r]; let x = (k - r * NX + 0.5) / NX - U[i]; if (wrap) x = round(x); x *= w; const y = (r + 0.5) * dy - V[i], X = (U[i + 1] - U[i]) * w, Y = V[i + 1] - V[i], LL = X * X + Y * Y; along = LL > 1e-24 ? clamp((x * X + y * Y) / LL, 0, 1) : 0; du = x - along * X; dv = y - along * Y; return du * du + dv * dv; };
    const ask = (k, i) => { const l = reachOf(thick[k]); let D = off(k, i), at = i, D2; while (at > 0 && (D2 = off(k, at - 1)) < D) { D = D2; at--; } if (at === i) while (at < m - 2 && (D2 = off(k, at + 1)) < D) { D = D2; at++; } D = Math.fround(D); if (D > 36 * l * l) return; if (stamp[k] !== told) { stamp[k] = told; near[k] = Infinity; } if (D < near[k]) { near[k] = D; piece[k] = at; hit.push(k); } };
    const weigh = k => { const i = piece[k], o = k * 6, r = Math.sqrt(off(k, i)), w = W[Math.floor(k / NX)], X = (U[i + 1] - U[i]) * w, Y = V[i + 1] - V[i], L = Math.sqrt(X * X + Y * Y) || 1, nx = -Y / L, ny = X / L, c = r > 1e-7 ? Math.min(1, Math.abs(du * nx + dv * ny) / r) : 1; // (past its tip it frees the less, the further ahead a place lies: chosen)
      near1[o] = nx; near1[o + 1] = ny; near1[o + 2] = r > 1e-7 ? -du / r : nx; near1[o + 3] = r > 1e-7 ? -dv / r : ny; near1[o + 4] = r; near1[o + 5] = on && i === 0 && along === 0 ? 0 : (c < 0.9 ? -c : c) * falls(r / reachOf(thick[k])); };
    for (let i = 0; i < m - 1; i++) { const k = cellOf(U[i], V[i]); if (k >= 0) ask(k, i); }
    for (let q = 0; q < hit.length; q++) { const k = hit[q], r = Math.floor(k / NX), c = k - r * NX, i = piece[k], D = near[k]; weigh(k); if (hidden(k)) continue; // (an older crack stands between: it is not felt there, nor beyond)
      for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { if ((!a && !b) || r + b < 0 || r + b >= NY) continue; let e = c + a; if (wrap) e = (e + NX) % NX; else if (e < 0 || e >= NX) continue; const K = (r + b) * NX + e; if (stamp[K] !== told || near[K] > D) ask(K, i); } }
    for (const k of hit) if (stamp[k] === told) { stamp[k] = -told; if (near1[k * 6 + 5] !== 0 && !hidden(k)) see(k); }
    return long;
  }

  // the pull grows, by 2 % of the strength at a time
  const toStress = G.E / (1 - G.nu), peak = course.reduce((a, c) => Math.max(a, strainOf(c)), 0); let most = 0, was = course[0], e0 = Math.max(0, strainOf(was)); for (const c of course) {
    const e1 = strainOf(c); if (e1 < peak && e1 * toStress < most + 0.02 * G.strength) { was = c; e0 = e1; continue; } // (too little more to look again)
    const from = Math.max(most, e0 * toStress), to = e1 * toStress, steps = to > most ? Math.max(1, Math.ceil((to - from) / (0.02 * G.strength))) : 0; if (steps > 100000) throw new Error(`${me}: a strain of ${e1} is ${Math.round(to / G.strength)} times what the coat can bear`);
    for (let s = 1; s <= steps; s++) { stress = most = mix(from, to, s / steps); if (stress * (1 + uneven * 2) * Math.max(pull[0], pull[1]) < G.strength * (1 - flaws)) continue; const q = (e1 - e0) ? clamp((stress / toStress - e0) / (e1 - e0), 0, 1) : 1, now = { t: mix(was.t ?? 0, c.t ?? 0, q), skin: c.skin === undefined ? undefined : mix(was.skin ?? c.skin, c.skin, q) };
      for (let id = 0; id < cracks.length; id++) for (const side of [0, 1]) if (cracks[id].ends[side] === -2) resume(id, side, now);
      const go = []; for (let k = 0; k < n; k++) { const v = ready(k, stress); if (v) go.push([v, k]); } go.sort((a, b) => b[0] - a[0] || a[1] - b[1]); for (const [, k] of go) if (ready(k, stress) && tear(k, now)) yield cracks.length; }
    was = c; e0 = e1; }
  for (const c of cracks) { c.open *= most; c.points = new Array(c.U.length * 2); for (let i = 0; i < c.U.length; i++) { c.points[i * 2] = c.U[i]; c.points[i * 2 + 1] = c.V[i] / height; } delete c.U; delete c.V; }
  return { cracks, stress: most, width, height, wrap, radius };
}

export function crackleField(result, { nx, ny, far = 0.003, ...rest } = {}) {
  refuse('crackleField', rest); above('crackleField', 'far', far); for (const [k, v] of [['nx', nx], ['ny', ny]]) if (!Number.isInteger(v) || v < 1) throw new Error(`crackleField: ${k} must be a whole number above 0, not ${v}`); if (nx * ny > 67108864) throw new Error('crackleField: at most 67,108,864 places');
  const { cracks, width, height, wrap, radius } = result, distance = new Float32Array(nx * ny).fill(far), nearest = new Int32Array(nx * ny).fill(-1), least = width * 1e-3, wide = Float64Array.from({ length: ny }, (_, j) => radius ? Math.max(least, TAU * radius((j + 0.5) / ny)) : width);
  cracks.forEach(({ points: P }, id) => { for (let i = 0; i + 3 < P.length; i += 2) { const y0 = P[i + 1] * height, y1 = P[i + 3] * height, a = Math.max(0, Math.floor((Math.min(y0, y1) - far) / height * ny)), b = Math.min(ny - 1, Math.ceil((Math.max(y0, y1) + far) / height * ny));
    for (let j = a; j <= b; j++) { const w = wide[j], X = (P[i + 2] - P[i]) * w, Y = y1 - y0, LL = X * X + Y * Y || 1e-30, y = (j + 0.5) / ny * height - y0; let lo = Math.floor((Math.min(P[i], P[i + 2]) - far / w) * nx), hi = Math.ceil((Math.max(P[i], P[i + 2]) + far / w) * nx); if (!wrap) { lo = Math.max(0, lo); hi = Math.min(nx - 1, hi); } else if (hi - lo >= nx) hi = lo + nx - 1;
      for (let q = lo; q <= hi; q++) { let du = (q + 0.5) / nx - P[i]; if (wrap) du = round(du); const x = du * w, s = clamp((x * X + y * Y) / LL, 0, 1), D = Math.sqrt((x - s * X) ** 2 + (y - s * Y) ** 2), k = j * nx + ((q % nx) + nx) % nx; if (D < distance[k]) { distance[k] = D; nearest[k] = id; } } } } });
  return { distance, nearest };
}

export function coolWall({ thickness, from, stages, k = 1, rho = 1900, c = 1000, every = 0.25, ...rest } = {}) {
  const me = 'coolWall'; refuse(me, rest); for (const [name, v] of [['thickness', thickness], ['k', k], ['rho', rho], ['c', c], ['every', every]]) above(me, name, v); if (!Number.isFinite(from)) throw new Error(`${me}: from must be a temperature, not ${from}`); if (!Array.isArray(stages) || !stages.length) throw new Error(`${me}: stages must be a list of { seconds, air, h, emissivity }`);
  const n = 6, d = thickness / 2 / n, T = new Array(n).fill(from), toSkin = 2 * k / d; let skin = from; const out = [{ t: 0, skin: from, mean: from }]; let t = 0, next = every;
  for (const s of stages) { refuse(`${me}: a stage`, s, ['seconds', 'air', 'h', 'emissivity']); const { seconds, air = 20, h = 10, emissivity = 0.9 } = s; above(me, 'seconds', seconds); least0(me, 'h', h); least0(me, 'emissivity', emissivity);
    const A = air + 273.15, hot = Math.max(from, air) + 273.15, most = h + emissivity * 5.67e-8 * 4 * hot * hot * hot, dt0 = 0.4 * rho * c * d / (3 * k / d + most), steps = Math.ceil(seconds / dt0), dt = seconds / steps; if (steps > 2e7) throw new Error(`${me}: ${seconds} s are ${steps} steps, more than 20,000,000`);
    for (let i = 0; i < steps; i++) { const K = skin + 273.15, lose = h + emissivity * 5.67e-8 * (K * K + A * A) * (K + A), q = lose * toSkin / (lose + toSkin) * (T[0] - air); skin = T[0] - q / toSkin; let up = -q; for (let j = 0; j < n; j++) { const down = j < n - 1 ? k * (T[j + 1] - T[j]) / d : 0; const flow = up + down; if (j < n - 1) up = -down; T[j] += dt * flow / (rho * c * d); } t += dt;
      if (t >= next || i === steps - 1) { let m = 0; for (const x of T) m += x / n; out.push({ t, skin, mean: m }); next = t + Math.max(every, t * 0.004); } } }
  return out;
}
