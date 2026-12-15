// Micro-relief for the ground round a camp, a trailhead or any patch people use (plain JavaScript, browser-safe: import
// from 'daedala/ground/relief'; the microrelief op runs it over a height field): the centimetre-to-decimetre shapes a
// terrain's grid is too coarse for, and the flat places people chose to set things down.
//
//   - swells: gradient noise at three scales, turned to each other so no grid shows, lowest near the centre (where people
//     settled: `swells.calm`) and growing outward;
//   - coppice mounds: sand caught round a shrub's base, lobed and lumpy, its tail trailing downwind;
//   - hollows: shallow dishes where fine silt settles and crusts;
//   - rills: the runoff's little channels, meandering down the fall the caller gives, starting and ending shallow;
//   - sites: flat places (a fire ring, a tent's pad, a seat) where the ground is the caller's settled ground exactly, the
//     relief fading in over `siteFade` beyond them; routes (paths between them) are kept clear of mounds, hollows and rills.
//
//   const relief = microRelief({ seed, centre, settled(x, z), sites: [{ id, at: [x, z], r }], routes: [[[x, z], [x, z]]],
//     downwind: [x, z], clear, bounds: [inner, outer], swells, mounds, hollows, rills, extra(x, z), noise })
//   relief.heightAt(x, z)   the ground: settled on the sites, settled + relief beyond them
//   relief.reliefAt(x, z)   the relief alone (swells, extra, features); relief.settledAt(x, z) 0..1 how settled
//   relief.mounds, .hollows, .rills: the features (plain data: { x, z, radius, height, tail, size, bare }, { x, z, rx, rz,
//     yaw, depth }, { a, b, width, depth, meander, wave, phase }), placed by one seeded draw clear of the sites and routes
//
//   reliefMaps(relief, { origin, size, n, trample, litter, exposure }) -> { features, litter, exposure }: the relief's surface
//     as maps for a material (RGBA bytes): features R windblown sand (on the mounds, trailing downwind), G a rill's washed
//     floor, B the crust of a hollow, A how trampled the ground is (round the sites and along the routes); litter R leaves and
//     twig bits under each shrub (its mound's upwind head), G the canopy's shade over the years; exposure (when asked:
//     { n, scale, depth }) R how far the ground stands above a ring `scale` m round it (a crest: depth m above is 1), G how far
//     below (a hollow)
//   gradientNoise(seed) -> (x, z) => -1..1 (mostly within +-0.7): 2-D gradient noise (quintic fade, eight gradients)
//   braidedBed({ noise, flow, ... }) -> (x, z) => height: a dry wash's bed, bars of sand and gravel drawn out along the flow
//     and the last flood's low-water threads between them
//
// Drawn settings are [least, spread] or [least, spread, power]; rings { inner, width, bias } (src/ground/common.js).
// Everything is bounded by RELIEF_LIMITS; every loop that searches for a place by RELIEF_LIMITS.tries. The work microRelief's
// placement and reliefMaps' passes take is counted before it is done: on `work` when given (geo/limits.js workCounter: the
// microrelief op's), else on a count of its own held to RELIEF_LIMITS.work (each call its own).
import { fail } from '../errors.js';
import { overLimit } from '../geo/limits.js';
import { seeded, smooth, segmentDistance, draw, ringDistance, finite, point, drawn, ring, list } from './common.js';

export const RELIEF_LIMITS = Object.freeze({ features: 4096, tries: 1 << 20, sites: 4096, routes: 4096, extent: 1e5, texels: 1 << 24, work: 2 ** 32 });

// the count work goes on: the caller's (anything with add(n), such as geo/limits.js workCounter), or one of its own held to
// RELIEF_LIMITS.work
function workOf(who, work) {
  if (work != null) { if (typeof work.add !== 'function') fail('setting_type', `${who}: work must be a count with add(n) (geo/limits.js workCounter), or left out`); return work; }
  let total = 0;
  return { add(n) { total += n; if (!(total <= RELIEF_LIMITS.work)) overLimit(`${who}: more than RELIEF_LIMITS.work (${RELIEF_LIMITS.work}) evaluations`, 'Use fewer tries, features, sites or routes, or a smaller map.'); } };
}

// ---------------------------------------------------------------------------------------------------- gradient noise
const GX = [1, -1, 1, -1, 1.414, -1.414, 0, 0], GZ = [1, 1, -1, -1, 0, 0, 1.414, -1.414];
/** 2-D gradient noise with a permutation shuffled by the seed: (x, z) => -1..1 (mostly within +-0.7), 0 at whole coordinates. */
export function gradientNoise(seed = 9137) {
  finite('gradientNoise', 'seed', seed, { int: true, min: 0, max: 0xffffffff });
  const r = seeded(seed), p = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
  const PERM = Uint8Array.from([...p, ...p]);
  return (x, z) => {
    const xi = Math.floor(x), zi = Math.floor(z), xf = x - xi, zf = z - zi, X = xi & 255, Z = zi & 255;
    const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10), v = zf * zf * zf * (zf * (zf * 6 - 15) + 10);
    const g = (h, dx, dz) => GX[h & 7] * dx + GZ[h & 7] * dz;
    const a = g(PERM[PERM[X] + Z], xf, zf), b = g(PERM[PERM[X + 1] + Z], xf - 1, zf), c = g(PERM[PERM[X] + Z + 1], xf, zf - 1), d = g(PERM[PERM[X + 1] + Z + 1], xf - 1, zf - 1);
    return (a + (b - a) * u) + ((c + (d - c) * u) - (a + (b - a) * u)) * v;
  };
}

// ---------------------------------------------------------------------------------------------------- defaults
export const RELIEF_DEFAULTS = Object.freeze({
  seed: 1, centre: [0, 0], siteFade: 0.7, clear: 5.5, bounds: [5, 25], siteMargin: 1.2, routeMargin: 1.3,
  swells: { heights: [0.085, 0.03, 0.009], scale: 1, calm: 0.45, grow: [[2.5, 10, 0.55], [10, 20, 0.3]] },
  mounds: { count: 66, tries: 8000, ring: { inner: 6, width: 17, bias: 0.5 }, size: [0.25, 0.75, 1.6], radius: [0.5, 0.75], height: [0.07, 0.17], tail: [1.3, 0.6], gap: 0.9, bare: [9, 4] },
  hollows: { count: 9, tries: 2000, ring: { inner: 6.5, width: 16, bias: 1 }, rx: [0.7, 1.1], rz: [0.5, 0.8], depth: [0.025, 0.035], gap: 1, moundGap: 0.4 },
  rills: { count: 11, tries: 3000, ring: { inner: 7, width: 15, bias: 1 }, length: [4, 7], width: [0.14, 0.16], depth: [0.018, 0.022], meander: [0.2, 0.35], wave: [1.6, 2.2], phase: [0, 6.28], margin: 0.6, moundGap: 0.5, gap: 2.2, reach: 23.5, downhill: null },
});

// ---------------------------------------------------------------------------------------------------- the relief
export function microRelief(o = {}) {
  const W = 'microRelief', D = RELIEF_DEFAULTS, X = RELIEF_LIMITS.extent;
  const seed = finite(W, 'seed', o.seed ?? D.seed, { int: true, min: 0, max: 0xffffffff });
  const centre = point(W, 'centre', o.centre ?? D.centre, X);
  const siteFade = finite(W, 'siteFade', o.siteFade ?? D.siteFade, { min: 1e-4, max: X });
  const clear = finite(W, 'clear', o.clear ?? D.clear, { min: 0, max: X });
  const bounds = o.bounds ?? D.bounds;
  if (!Array.isArray(bounds) || bounds.length !== 2) fail('setting_type', `${W}: bounds must be [inner, outer], got ${JSON.stringify(bounds)?.slice(0, 60)}`);
  finite(W, 'bounds[0]', bounds[0], { min: 0, max: X }); finite(W, 'bounds[1]', bounds[1], { min: bounds[0], max: X });
  const siteMargin = finite(W, 'siteMargin', o.siteMargin ?? D.siteMargin, { min: 0, max: X }), routeMargin = finite(W, 'routeMargin', o.routeMargin ?? D.routeMargin, { min: 0, max: X });
  const sites = list(W, 'sites', o.sites ?? [], RELIEF_LIMITS.sites);
  sites.forEach((S, i) => { point(W, `sites[${i}].at`, S?.at, X); finite(W, `sites[${i}].r`, S.r, { min: 0, max: X }); });
  const routes = list(W, 'routes', o.routes ?? [], RELIEF_LIMITS.routes);
  routes.forEach((r, i) => { if (!Array.isArray(r) || r.length !== 2) fail('setting_type', `${W}: routes[${i}] must be [[x, z], [x, z]]`); point(W, `routes[${i}][0]`, r[0], X); point(W, `routes[${i}][1]`, r[1], X); });
  const dw0 = point(W, 'downwind', o.downwind ?? [0, 1], 1e3), dwl = Math.hypot(dw0[0], dw0[1]);
  if (!(dwl > 1e-9)) fail('setting_range', `${W}: downwind must be a direction, got ${JSON.stringify(dw0)}`);
  // (a unit direction as given is kept to the bit; any other is made one)
  const downwind = Math.abs(dwl - 1) < 1e-9 ? dw0 : [dw0[0] / dwl, dw0[1] / dwl];
  const settled = o.settled ?? (() => 0), extra = o.extra ?? null;
  if (typeof settled !== 'function') fail('setting_type', `${W}: settled must be a function (x, z) -> height`);
  if (extra !== null && typeof extra !== 'function') fail('setting_type', `${W}: extra must be a function (x, z) -> height, or null`);
  const noise = typeof o.noise === 'function' ? o.noise : gradientNoise(o.noise ?? 9137);
  const sw = { ...D.swells, ...(o.swells ?? {}) };
  if (!Array.isArray(sw.heights) || sw.heights.length !== 3) fail('setting_type', `${W}: swells.heights must be three heights (m), large to small`);
  sw.heights.forEach((h, i) => finite(W, `swells.heights[${i}]`, h, { min: 0, max: 100 }));
  finite(W, 'swells.scale', sw.scale, { min: 1e-4, max: 1e4 }); finite(W, 'swells.calm', sw.calm, { min: 0, max: 100 });
  list(W, 'swells.grow', sw.grow, 16).forEach((g, i) => { if (!Array.isArray(g) || g.length !== 3) fail('setting_type', `${W}: swells.grow[${i}] must be [from, to, amount]`); g.forEach((v, k) => finite(W, `swells.grow[${i}][${k}]`, v, { min: -X, max: X })); });
  // (a size that divides is drawn from a least above zero, so no feature is made with none: a mound's radius and tail (kept
  // to 3 and 2 places), a hollow's radii, a rill's length (its ends kept to 3 places), width and wave)
  const feature = (name, keys, least = {}) => {
    const f = { ...D[name], ...(o[name] ?? {}) };
    finite(W, `${name}.count`, f.count, { int: true, min: 0, max: RELIEF_LIMITS.features });
    finite(W, `${name}.tries`, f.tries, { int: true, min: 0, max: RELIEF_LIMITS.tries });
    ring(W, `${name}.ring`, f.ring, X);
    for (const k of keys) { drawn(W, `${name}.${k}`, f[k], { min: -X, max: X }); if (least[k] !== undefined) finite(W, `${name}.${k}[0]`, f[k][0], { min: least[k], max: X }); }
    return f;
  };
  const M = feature('mounds', ['size', 'tail'], { size: 0, tail: 0.01 }), H = feature('hollows', ['rx', 'rz', 'depth'], { rx: 1e-3, rz: 1e-3 });
  const K = feature('rills', ['length', 'width', 'depth', 'meander', 'wave', 'phase'], { length: 0.01, width: 1e-3, wave: 1e-3 });
  for (const k of ['radius', 'height']) { if (!Array.isArray(M[k]) || M[k].length !== 2) fail('setting_type', `${W}: mounds.${k} must be [at size 0, per unit of size]`); M[k].forEach((v, i) => finite(W, `mounds.${k}[${i}]`, v, { min: i === 0 && k === 'radius' ? 1e-3 : 0, max: X })); }
  finite(W, 'mounds.gap', M.gap, { min: 0, max: X });
  if (M.bare !== null && (!Array.isArray(M.bare) || M.bare.length !== 2)) fail('setting_type', `${W}: mounds.bare must be [every, from] (every n-th mound has no shrub, starting at the from-th), or null`);
  if (M.bare) { finite(W, 'mounds.bare[0]', M.bare[0], { int: true, min: 1, max: RELIEF_LIMITS.features }); finite(W, 'mounds.bare[1]', M.bare[1], { int: true, min: 0, max: RELIEF_LIMITS.features }); }
  for (const k of ['gap', 'moundGap']) finite(W, `hollows.${k}`, H[k], { min: 0, max: X });
  for (const k of ['margin', 'moundGap', 'gap', 'reach']) finite(W, `rills.${k}`, K[k], { min: 0, max: X });
  if (K.downhill !== null && typeof K.downhill !== 'function') fail('setting_type', `${W}: rills.downhill must be a function (x, z, random) -> the bearing the ground falls toward (degrees clockwise from -z), or null (straight away from the centre)`);
  const work = workOf(W, o.work);
  const [cx, cz] = centre;
  const dist = (x, z) => Math.hypot(x - cx, z - cz);

  // ---- where a feature of radius m may go: off the centre's clearing, the routes and the sites
  const clearOf = (x, z, m) => dist(x, z) > clear + m && routes.every(([a, b]) => segmentDistance(x, z, a, b) > routeMargin + m) && sites.every(S => Math.hypot(x - S.at[0], z - S.at[1]) > S.r + siteMargin + m);
  const R = seeded(seed), mounds = [], hollows = [], rills = [];
  const onRing = rg => { const a = R() * Math.PI * 2, r = ringDistance(rg, R()); return [cx + Math.cos(a) * r, cz + Math.sin(a) * r]; };
  // (each try counted before it is made: the clearing, every route and site, every feature placed so far)
  for (let tries = 0; tries < M.tries && mounds.length < M.count; tries++) {
    work.add(1 + routes.length + sites.length + mounds.length);
    const [x, z] = onRing(M.ring);
    const size = draw(M.size, R), radius = M.radius[0] + M.radius[1] * size, height = M.height[0] + M.height[1] * size;
    if (!clearOf(x, z, radius) || mounds.some(m => Math.hypot(m.x - x, m.z - z) < m.radius + radius + M.gap)) continue;
    mounds.push({ x: +x.toFixed(3), z: +z.toFixed(3), radius: +radius.toFixed(3), height: +height.toFixed(3), tail: +draw(M.tail, R).toFixed(2), size: +size.toFixed(3), bare: !!M.bare && mounds.length % M.bare[0] === M.bare[1] });
  }
  for (let tries = 0; tries < H.tries && hollows.length < H.count; tries++) {
    work.add(1 + routes.length + sites.length + mounds.length + hollows.length);
    const [x, z] = onRing(H.ring);
    const rx = draw(H.rx, R), rz = draw(H.rz, R), depth = draw(H.depth, R), yaw = R() * Math.PI, e = Math.max(rx, rz);
    if (!clearOf(x, z, e) || mounds.some(m => Math.hypot(m.x - x, m.z - z) < m.radius * m.tail + e + H.moundGap) || hollows.some(h => Math.hypot(h.x - x, h.z - z) < h.rx + rx + H.gap)) continue;
    hollows.push({ x: +x.toFixed(3), z: +z.toFixed(3), rx: +rx.toFixed(3), rz: +rz.toFixed(3), yaw: +yaw.toFixed(3), depth: +depth.toFixed(3) });
  }
  // (a rill runs down the fall the caller gives at its middle, or straight away from the centre)
  const downhill = K.downhill ?? ((x, z) => Math.atan2(x - cx, -(z - cz)) * 180 / Math.PI);
  for (let tries = 0; tries < K.tries && rills.length < K.count; tries++) {
    work.add(9 * (1 + routes.length + sites.length + mounds.length) + rills.length + 1);
    const [x, z] = onRing(K.ring);
    const bearing = downhill(x, z, R);
    if (!Number.isFinite(bearing)) fail('setting_type', `${W}: rills.downhill returned ${bearing} at (${x.toFixed(2)}, ${z.toFixed(2)})`);
    const dir = bearing * Math.PI / 180, len = draw(K.length, R);
    const d = [Math.sin(dir), -Math.cos(dir)], half = len / 2;
    const ends = [[x - d[0] * half, z - d[1] * half], [x + d[0] * half, z + d[1] * half]];
    let ok = true;
    for (let k = 0; k <= 8 && ok; k++) { const u = k / 8, px = ends[0][0] + (ends[1][0] - ends[0][0]) * u, pz = ends[0][1] + (ends[1][1] - ends[0][1]) * u; if (!clearOf(px, pz, K.margin) || dist(px, pz) > K.reach || mounds.some(m => Math.hypot(m.x - px, m.z - pz) < m.radius + K.moundGap)) ok = false; }
    if (!ok || rills.some(q => segmentDistance(x, z, q.a, q.b) < K.gap)) continue;
    rills.push({ a: ends[0].map(v => +v.toFixed(3)), b: ends[1].map(v => +v.toFixed(3)), width: +draw(K.width, R).toFixed(3), depth: +draw(K.depth, R).toFixed(3), meander: +draw(K.meander, R).toFixed(3), wave: +draw(K.wave, R).toFixed(3), phase: +draw(K.phase, R).toFixed(3) });
  }

  // ---- one feature's height at (x, z)
  const [wx, wz] = downwind;
  const moundAt = (m, x, z) => {
    const dx = x - m.x, dz = z - m.z, along = dx * wx + dz * wz, across = -dx * wz + dz * wx;
    // (its outline lobed and its top lumpy, as sand caught by a shrub's stems is)
    const th = Math.atan2(across, along), f = 1 + 0.14 * Math.sin(2 * th + m.x) + 0.09 * Math.sin(3 * th + m.z) + 0.12 * noise(x * 1.7 + m.z, z * 1.7 - m.x);
    const ra = (along > 0 ? m.radius * m.tail : m.radius * 0.85) * f, q = (along / ra) ** 2 + (across / (m.radius * f)) ** 2;
    return q < 1 ? m.height * (1 - q) * (1 - q) * (1 + 0.14 * noise(x * 2.3 + m.x, z * 2.3) + 0.06 * noise(x * 6.1 - m.z, z * 6.1 + m.x)) : 0;
  };
  const hollowAt = (h, x, z) => {
    const c = Math.cos(h.yaw), s = Math.sin(h.yaw), u = (x - h.x) * c + (z - h.z) * s, v = -(x - h.x) * s + (z - h.z) * c, q = (u / h.rx) ** 2 + (v / h.rz) ** 2;
    return q < 1 ? -h.depth * (1 - q) * (1 - q) : 0;
  };
  const rillAt = (k, x, z) => {
    const [ax, az] = k.a, [bx, bz] = k.b, dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz), tx = dx / L, tz = dz / L;
    if (L === 0 || k.width === 0 || k.wave === 0) return 0;   // (one with no length, width or wave has no channel)
    const s = (x - ax) * tx + (z - az) * tz; if (s < -0.5 || s > L + 0.5) return 0;
    const off = (x - ax) * -tz + (z - az) * tx - k.meander * Math.sin(s / k.wave * 2 * Math.PI / 2.4 + k.phase) * Math.sin(Math.PI * Math.max(0, Math.min(1, s / L))) ** 0.5;
    const w = k.width, e = Math.abs(off) / w; if (e >= 1) return 0;
    const taper = Math.sin(Math.PI * Math.max(0, Math.min(1, s / L))) ** 0.7;
    return -k.depth * taper * (1 - e * e) * (1 - e * e);
  };

  // ---- the relief: swells (three scales, turned to each other so no grid shows; calm near the centre), the caller's
  // extra, and the features within bounds
  const [hs1, hs2, hs3] = sw.heights, sc = sw.scale, grow = sw.grow;
  const reliefAt = (x, z) => {
    const r = dist(x, z);
    let wild = sw.calm; for (const [a, b, k] of grow) wild += k * smooth(a, b, r);
    const X1 = x * sc, Z1 = z * sc;
    const u1 = noise(X1 * 0.11 + 3.1, Z1 * 0.11 - 1.7) + 0.5 * noise(X1 * 0.23 - Z1 * 0.05 + 7.7, Z1 * 0.23 + X1 * 0.05);
    const u2 = noise(0.8 * (X1 * 0.31 + Z1 * 0.2) + 11.3, 0.8 * (Z1 * 0.31 - X1 * 0.2) + 2.9);
    const u3 = noise(1.1 * (X1 * 0.83 - Z1 * 0.33) + 5.5, 1.1 * (Z1 * 0.83 + X1 * 0.33) - 8.1);
    let h = wild * (hs1 * u1 + hs2 * u2 + hs3 * u3);
    if (extra) h += extra(x, z);
    if (r > bounds[0] && r < bounds[1]) {
      for (const m of mounds) if (Math.abs(x - m.x) < m.radius * m.tail * 1.4 + 0.1 && Math.abs(z - m.z) < m.radius * m.tail * 1.4 + 0.1) h += moundAt(m, x, z);
      for (const q of hollows) if (Math.abs(x - q.x) < Math.max(q.rx, q.rz) && Math.abs(z - q.z) < Math.max(q.rx, q.rz)) h += hollowAt(q, x, z);
      for (const k of rills) h += rillAt(k, x, z);
    }
    return h;
  };
  const zero = o.zero === false ? 0 : reliefAt(cx, cz);
  const settledAt = (x, z) => {
    let s = 0;
    for (const S of sites) { const d = Math.hypot(x - S.at[0], z - S.at[1]) - S.r; if (d < siteFade) s = Math.max(s, 1 - smooth(0, siteFade, d)); }
    return s;
  };
  const heightAt = (x, z) => {
    const s = settledAt(x, z), f = settled(x, z);
    return s >= 1 ? f : f + (reliefAt(x, z) - zero) * (1 - s);
  };
  return { heightAt, reliefAt, settledAt, settled, zero, mounds, hollows, rills, sites, routes, downwind, centre, bounds, noise, moundAt, hollowAt, rillAt };
}

// ---------------------------------------------------------------------------------------------------- the maps
export const MAPS_DEFAULTS = Object.freeze({
  sand: { tail: 1.25, width: 1.1, edge: [0.55, 1.05], pad: 0.6 },
  rill: { edge: [0.6, 1.4], pad: 0.2 },
  crust: { edge: [0.7, 1.05], pad: 0.3 },
  trample: { weight: 0.75, reach: 0.9, inner: 0.3, routeWeight: 0.85, routeEdge: [0.25, 1.1], bySite: {} },
  litter: { n: 0, upwind: 0.18, spread: 1.1, leaves: [0.35, 0.85], shade: [0.2, 1] },
});
/**
 * The relief's surface as two maps over the square origin..origin + size (n x n texels, RGBA bytes), or a rectangle (size
 * [w, d], n [nx, nz]): features (R sand, G rill floor, B crust, A trampled) and, over a square, litter (R leaves and twigs, G
 * canopy shade; litter.n texels a side, 0 for none).
 * trample.routes: the paths trodden (default the relief's routes); trample.bySite: { [site id]: [weight, reach] }.
 */
export function reliefMaps(relief, o = {}) {
  const W = 'reliefMaps', origin = point(W, 'origin', o.origin, RELIEF_LIMITS.extent);
  // (a square: size and n single numbers; a rectangle: size [w, d] and n [nx, nz])
  const sizes = Array.isArray(o.size) ? o.size : [o.size, o.size], ns = Array.isArray(o.n) ? o.n : [o.n, o.n];
  if (sizes.length !== 2 || ns.length !== 2) fail('setting_type', `${W}: size and n are single numbers (a square) or two each, [w, d] and [nx, nz] (a rectangle), got size ${JSON.stringify(o.size)?.slice(0, 40)} and n ${JSON.stringify(o.n)?.slice(0, 40)}`);
  sizes.forEach((v, i) => finite(W, `size[${i}]`, v, { min: 1e-3, max: RELIEF_LIMITS.extent })); ns.forEach((v, i) => finite(W, `n[${i}]`, v, { int: true, min: 1, max: 1 << 14 }));
  const size = o.size, [nx, nz] = ns;
  const D = MAPS_DEFAULTS, sand = { ...D.sand, ...(o.sand ?? {}) }, rill = { ...D.rill, ...(o.rill ?? {}) }, crust = { ...D.crust, ...(o.crust ?? {}) };
  const tr = { ...D.trample, ...(o.trample ?? {}) }, lt = { ...D.litter, ...(o.litter ?? {}) };
  // (the maps' own settings: finite, and what divides above zero)
  const two = (k, v, min, max) => { if (!Array.isArray(v) || v.length !== 2) fail('setting_type', `${W}: ${k} must be two numbers`); v.forEach((x, i) => finite(W, `${k}[${i}]`, x, { min, max })); };
  const X = RELIEF_LIMITS.extent;
  finite(W, 'sand.tail', sand.tail, { min: 1e-3, max: 1e3 }); finite(W, 'sand.width', sand.width, { min: 1e-3, max: 1e3 }); two('sand.edge', sand.edge, 0, 1e3); finite(W, 'sand.pad', sand.pad, { min: 0, max: X });
  two('rill.edge', rill.edge, 0, 1e3); finite(W, 'rill.pad', rill.pad, { min: 0, max: X }); two('crust.edge', crust.edge, 0, 1e3); finite(W, 'crust.pad', crust.pad, { min: 0, max: X });
  for (const k of ['weight', 'routeWeight']) finite(W, `trample.${k}`, tr[k], { min: 0, max: 1e3 });
  finite(W, 'trample.reach', tr.reach, { min: 0, max: X }); finite(W, 'trample.inner', tr.inner, { min: 0, max: 1e3 }); two('trample.routeEdge', tr.routeEdge, 0, X);
  if (!tr.bySite || typeof tr.bySite !== 'object') fail('setting_type', `${W}: trample.bySite must be { [site id]: [weight, reach] }`);
  for (const [id, v] of Object.entries(tr.bySite)) two(`trample.bySite.${id}`, v, 0, X);
  finite(W, 'litter.n', lt.n, { int: true, min: 0, max: 1 << 14 });
  if (lt.n) { finite(W, 'litter.upwind', lt.upwind, { min: -1e3, max: 1e3 }); finite(W, 'litter.spread', lt.spread, { min: 1e-3, max: 1e3 }); two('litter.leaves', lt.leaves, 0, 1e3); two('litter.shade', lt.shade, 0, 1e3); }
  const work = workOf(W, o.work);
  if (Array.isArray(o.n) && lt.n) fail('setting_value', `${W}: a litter map is made over a square only (size and n single numbers)`);
  if (nx * nz > RELIEF_LIMITS.texels || lt.n * lt.n > RELIEF_LIMITS.texels) overLimit(`${W}: more than RELIEF_LIMITS.texels (${RELIEF_LIMITS.texels}) texels in a map`, 'Lower n (or litter.n), or cover a smaller area.');
  const routes = list(W, 'trample.routes', tr.routes ?? relief.routes, RELIEF_LIMITS.routes);
  routes.forEach((r, i) => { if (!Array.isArray(r) || r.length !== 2) fail('setting_type', `${W}: trample.routes[${i}] must be [[x, z], [x, z]]`); point(W, `trample.routes[${i}][0]`, r[0], X); point(W, `trample.routes[${i}][1]`, r[1], X); });
  const [wx, wz] = relief.downwind, bo = origin, bdx = sizes[0] / nx, bdz = sizes[1] / nz, data = new Uint8Array(nx * nz * 4);
  // (each pass over a box counted before it runs: its cells x what each looks at)
  const box = (x0, z0, x1, z1, f, per = 1) => {
    const i0 = Math.max(0, Math.floor((x0 - bo[0]) / bdx)), i1 = Math.min(nx - 1, Math.ceil((x1 - bo[0]) / bdx)), j0 = Math.max(0, Math.floor((z0 - bo[1]) / bdz)), j1 = Math.min(nz - 1, Math.ceil((z1 - bo[1]) / bdz));
    work.add(i1 >= i0 && j1 >= j0 ? (i1 - i0 + 1) * (j1 - j0 + 1) * per : 0);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) f(bo[0] + (i + 0.5) * bdx, bo[1] + (j + 0.5) * bdz, (j * nx + i) * 4);
  };
  const put = (o2, c, v) => { data[o2 + c] = Math.max(data[o2 + c], Math.round(Math.max(0, Math.min(1, v)) * 255)); };
  // sand on the mounds and trailing downwind of them
  for (const m of relief.mounds) {
    if (m.radius === 0) continue;   // (one with no radius has no sand: its sums would be 0 / 0 at its middle)
    const Rr = m.radius * m.tail + sand.pad;
    box(m.x - Rr, m.z - Rr, m.x + Rr, m.z + Rr, (x, z, o2) => {
      const dx = x - m.x, dz = z - m.z, al = dx * wx + dz * wz, ac = -dx * wz + dz * wx;
      const ra = al > 0 ? m.radius * m.tail * sand.tail : m.radius, q = Math.hypot(al / ra, ac / (m.radius * sand.width));
      put(o2, 0, 1 - smooth(sand.edge[0], sand.edge[1], q));
    });
  }
  // the rills' floors (washed sand), a little wider than the channel
  for (const k of relief.rills) {
    const [ax, az] = k.a, [bx, bz] = k.b, L = Math.hypot(bx - ax, bz - az), tx = (bx - ax) / L, tz = (bz - az) / L, pad = k.meander + k.width + rill.pad;
    if (L === 0 || k.width === 0 || k.wave === 0) continue;   // (one with no length, width or wave has no floor)
    box(Math.min(ax, bx) - pad, Math.min(az, bz) - pad, Math.max(ax, bx) + pad, Math.max(az, bz) + pad, (x, z, o2) => {
      const s = (x - ax) * tx + (z - az) * tz; if (s < -0.3 || s > L + 0.3) return;
      const off = (x - ax) * -tz + (z - az) * tx - k.meander * Math.sin(s / k.wave * 2 * Math.PI / 2.4 + k.phase) * Math.sin(Math.PI * Math.max(0, Math.min(1, s / L))) ** 0.5;
      const taper = Math.sin(Math.PI * Math.max(0, Math.min(1, s / L))) ** 0.5;
      put(o2, 1, (1 - smooth(rill.edge[0], rill.edge[1], Math.abs(off) / k.width)) * taper);
    });
  }
  // the hollows' crust
  for (const h of relief.hollows) {
    if (h.rx === 0 || h.rz === 0) continue;   // (one with no breadth has no crust)
    const Rr = Math.max(h.rx, h.rz) + crust.pad, c = Math.cos(h.yaw), s = Math.sin(h.yaw);
    box(h.x - Rr, h.z - Rr, h.x + Rr, h.z + Rr, (x, z, o2) => { const u = (x - h.x) * c + (z - h.z) * s, v = -(x - h.x) * s + (z - h.z) * c; put(o2, 2, 1 - smooth(crust.edge[0], crust.edge[1], Math.hypot(u / h.rx, v / h.rz))); });
  }
  // trampled: round the sites and along the routes (over the box that holds them all)
  const tw = S => tr.bySite[S.id] ?? [tr.weight, tr.reach];
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  const grow = (x, z, r) => { x0 = Math.min(x0, x - r); z0 = Math.min(z0, z - r); x1 = Math.max(x1, x + r); z1 = Math.max(z1, z + r); };
  for (const S of relief.sites) grow(S.at[0], S.at[1], S.r + tw(S)[1]);
  for (const [a, b] of routes) { grow(a[0], a[1], tr.routeEdge[1]); grow(b[0], b[1], tr.routeEdge[1]); }
  if (x1 > x0) box(x0, z0, x1, z1, (x, z, o2) => {
    let t = 0;
    for (const S of relief.sites) { const [w, reach] = tw(S); t = Math.max(t, w * (1 - smooth(S.r * tr.inner, S.r + reach, Math.hypot(x - S.at[0], z - S.at[1])))); }
    for (const [a, b] of routes) t = Math.max(t, tr.routeWeight * (1 - smooth(tr.routeEdge[0], tr.routeEdge[1], segmentDistance(x, z, a, b))));
    put(o2, 3, t);
  }, relief.sites.length + routes.length);
  const features = Array.isArray(o.n) ? { data, origin: bo, size: sizes, nx, nz } : { data, origin: bo, size, n: nx };
  // ---- the litter under the shrubs (the mounds that have one), centred a little upwind on the mound's head
  let litter = null;
  if (lt.n > 0) {
    const ln = lt.n, ldx = sizes[0] / ln, L = new Uint8Array(ln * ln * 4), up = [-wx, -wz];
    for (const m of relief.mounds) {
      if (m.bare || m.radius === 0) continue;
      const xm = m.x + up[0] * m.radius * lt.upwind, zm = m.z + up[1] * m.radius * lt.upwind, Rr = m.radius * lt.spread;
      { const i0 = Math.max(0, Math.floor((xm - Rr - bo[0]) / ldx)), i1 = Math.min(ln - 1, Math.ceil((xm + Rr - bo[0]) / ldx)), j0 = Math.max(0, Math.floor((zm - Rr - bo[1]) / ldx)), j1 = Math.min(ln - 1, Math.ceil((zm + Rr - bo[1]) / ldx)); work.add(i1 >= i0 && j1 >= j0 ? (i1 - i0 + 1) * (j1 - j0 + 1) : 0); }
      for (let j = Math.max(0, Math.floor((zm - Rr - bo[1]) / ldx)); j <= Math.min(ln - 1, Math.ceil((zm + Rr - bo[1]) / ldx)); j++) for (let i = Math.max(0, Math.floor((xm - Rr - bo[0]) / ldx)); i <= Math.min(ln - 1, Math.ceil((xm + Rr - bo[0]) / ldx)); i++) {
        const x = bo[0] + (i + 0.5) * ldx, z = bo[1] + (j + 0.5) * ldx, d = Math.hypot(x - xm, z - zm) / Rr, o2 = (j * ln + i) * 4;
        L[o2] = Math.max(L[o2], Math.round((1 - smooth(lt.leaves[0], lt.leaves[1], d)) * 255)); L[o2 + 1] = Math.max(L[o2 + 1], Math.round((1 - smooth(lt.shade[0], lt.shade[1], d)) * 255));
      }
    }
    litter = { data: L, origin: bo, size, n: ln };
  }
  // ---- exposure: where the ground stands above its surroundings (crests, where the wind takes the sand and leaves the
  // stones) and below them (hollows, where sand gathers): the height against the mean of a ring `scale` m round it
  let exposure = null;
  if (o.exposure) {
    const ex = { scale: 1.2, depth: 0.03, ...o.exposure };
    if (Array.isArray(o.n)) fail('setting_value', `${W}: an exposure map is made over a square only (size and n single numbers)`);
    const en = finite(W, 'exposure.n', ex.n, { int: true, min: 1, max: 1 << 13 }), edx = sizes[0] / en;
    finite(W, 'exposure.scale', ex.scale, { min: edx, max: sizes[0] / 2 }); finite(W, 'exposure.depth', ex.depth, { min: 1e-5, max: 100 });
    const m = Math.ceil(ex.scale / edx), w2 = en + 2 * m;
    if (w2 * w2 > RELIEF_LIMITS.texels) overLimit(`${W}: an exposure map of ${w2} x ${w2} samples, more than RELIEF_LIMITS.texels (${RELIEF_LIMITS.texels})`, 'Lower exposure.n or its scale.');
    // (each sample a height: the relief's swells and every feature and site; then nine looks a texel)
    work.add(w2 * w2 * (1 + relief.mounds.length + relief.hollows.length + relief.rills.length + relief.sites.length) + en * en * 9);
    const Hg = new Float64Array(w2 * w2);
    for (let j = 0; j < w2; j++) for (let i = 0; i < w2; i++) Hg[j * w2 + i] = relief.heightAt(bo[0] + (i - m + 0.5) * edx, bo[1] + (j - m + 0.5) * edx);
    const ring = Array.from({ length: 8 }, (_, k) => [Math.round(Math.cos(k * Math.PI / 4) * ex.scale / edx), Math.round(Math.sin(k * Math.PI / 4) * ex.scale / edx)]);
    const E = new Uint8Array(en * en * 4);
    for (let j = 0; j < en; j++) for (let i = 0; i < en; i++) {
      const c = (j + m) * w2 + i + m; let mean = 0; for (const [a, b] of ring) mean += Hg[c + b * w2 + a]; mean /= 8;
      const d = (Hg[c] - mean) / ex.depth, o2 = (j * en + i) * 4;
      E[o2] = Math.round(Math.max(0, Math.min(1, d)) * 255); E[o2 + 1] = Math.round(Math.max(0, Math.min(1, -d)) * 255);
    }
    exposure = { data: E, origin: bo, size, n: en };
  }
  return exposure ? { features, litter, exposure } : { features, litter };
}

// ---------------------------------------------------------------------------------------------------- a wash's bed
export const BED_DEFAULTS = Object.freeze({ flow: 0, bars: [[9, 3.6, 0.6], [3.8, 1.7, 0.4]], barHeight: 0.2, thread: [16, 4.2], threadDepth: 0.11, threadSharpness: 3.2, rough: [0.9, 0.7], roughHeight: 0.03 });
/**
 * A dry wash's bed (x, z) => height (m, about +-0.25): low bars of sand and gravel drawn out along the flow, the last
 * flood's low-water threads between them, and a fine roughness. flow: the direction the water ran, radians from +x toward
 * +z (0: along x). bars: [[length along the flow, width across, weight], ...] (two scales); thread: [length, width];
 * rough: [length, width].
 */
export function braidedBed(o = {}) {
  const W = 'braidedBed', B = { ...BED_DEFAULTS, ...o }, noise = typeof o.noise === 'function' ? o.noise : gradientNoise(o.noise ?? 9137);
  finite(W, 'flow', B.flow, { min: -100, max: 100 });
  const pair = (k, v, n) => { if (!Array.isArray(v) || v.length !== n) fail('setting_type', `${W}: ${k} must be ${n} numbers`); v.forEach((x, i) => finite(W, `${k}[${i}]`, x, { min: i < 2 ? 1e-3 : -100, max: 1e5 })); };
  if (!Array.isArray(B.bars) || B.bars.length !== 2) fail('setting_type', `${W}: bars must be two scales [[length, width, weight], [length, width, weight]]`);
  B.bars.forEach((b, i) => pair(`bars[${i}]`, b, 3)); pair('thread', B.thread, 2); pair('rough', B.rough, 2);
  for (const k of ['barHeight', 'threadDepth', 'threadSharpness', 'roughHeight']) finite(W, k, B[k], { min: 0, max: 1e3 });
  const c = Math.cos(B.flow), s = Math.sin(B.flow), turned = B.flow !== 0;
  const [[l1, w1, k1], [l2, w2, k2]] = B.bars, [tl, tw] = B.thread, [rl, rw] = B.rough;
  return (x0, z0) => {
    const x = turned ? x0 * c + z0 * s : x0, z = turned ? -x0 * s + z0 * c : z0;
    const bars = k1 * noise(x / l1 + 3.3, z / w1) + k2 * noise(x / l2 + 11.1, z / w2 - 2.2);
    const thread = Math.pow(Math.max(0, 1 - Math.abs(noise(x / tl - 5.1, z / tw + 7.7)) * B.threadSharpness), 3);
    return B.barHeight * bars - B.threadDepth * thread + B.roughHeight * noise(x / rl, z / rw);
  };
}
