// The marks people, animals and things leave on soft ground, baked into a map (plain JavaScript, browser-safe and
// worker-safe: import from 'daedala/ground/marks'; daedala/nodes/ground's pavedGround reads it for the surface's height,
// normal, occlusion and colour): boot prints along every walk (heel and forefoot pressed in, lugs across the sole, the sand
// pushed up round it and kicked back from the toe), toes dug in at a crouch and a knee's oval at a kneel, paw prints (four
// toes and a pad), where an animal lay, the dents of a chair's or a table's feet and the scrapes where it was shifted, a
// box's footprint, a floor pressed flat, tent stakes driven in through a heap of loosened sand, a log's drag furrow, scuffs,
// and a fire pit's ash, spilled between its stones and blown downwind, with the sand round it scorched.
//
//   const m = createMarks({ origin: [x, z], size: [w, d], cell = 0.01, step = 0.00015, seed = 1, time = false })
//   m.walk(path, { speed, depth | weight, fresh, start, gauge, toeOut, stride, boot })   prints along a path, oriented by
//     its heading, alternating feet; m.boot(x, z, yaw, side, { depth | weight, fresh, length, width, lugs, rim })
//   m.crouch(at, facing, opts), m.kneel(at, facing, { knee: 'L' | 'R' }), m.paw(x, z, yaw, opts), m.lie(x, z, yaw, opts),
//   m.dent(x, z, opts), m.scrape(x, z, yaw, opts), m.footprint(x, z, yaw, opts), m.press(x, z, yaw, opts),
//   m.stake(x, z, opts), m.drag(a, b, opts), m.scuff(x, z, opts), m.fire(at, opts), m.stamp(x, z, yaw, half, f)
//   m.when(t): the story time (s) of the marks that follow (default -Infinity: always there); with `time`, each cell keeps
//   the time it was first marked, and walk(path, { t0, t1 }) times each print by its distance along the path
//   m.random(): the map's own seeded draws (what it uses for a print's depth, a stake's turn...); m.heights: the height
//   change in each cell so far (m, row by row from origin)
//   m.bake() -> { data (Uint8Array RGBA), origin, size, nx, nz, cell, step, time? (Float32Array: each cell's first mark's
//     time; 3.4e38 never marked, -3.4e38 always there) }
//     R the ground's height change: 128 none, a step `step` m (prints, dents, furrows below; the sand pushed up above)
//     G loose sand (scuffed, kicked, dragged), B ash, A scorch and soot
//   bakeMarks({ origin, size, cell, step, seed, walks: [{ path, ...walk opts }], marks: [{ kind, ...args }] }) -> the same,
//     from data: kind is one of the methods above, its arguments named (at, facing, yaw, a, b...)
//   sinkage(pressure (Pa), { soil = SOILS.drySand, width (m) }) -> how far a plate sinks (m), Bekker's pressure-sinkage
//     relation (kc / b + kphi) z^n = p; a print's depth from a weight on its area when `weight` (kg) is given
//
// Where a mark is pressed into one already there it takes the deeper; sand pushed up raises the ground unless it lands in a
// hollow, which it fills a little. Every stamp, print and map is bounded by MARKS_LIMITS: each mark (a fire pit's too) to
// stampTexels cells, and the cells all of a map's marks look at to MARKS_LIMITS.work, counted before each is drawn (on
// `work` when given: anything with add(n), such as geo/limits.js workCounter). A mark's sizes are above zero.
import { fail } from '../errors.js';
import { overLimit, loopGuard } from '../geo/limits.js';
import { seeded, smooth, finite, point, list } from './common.js';

export const MARKS_LIMITS = Object.freeze({ texels: 1 << 25, stampTexels: 1 << 22, marks: 1 << 20, prints: 1 << 16, pathPoints: 1 << 16, extent: 1e5, work: 2 ** 31 });

// Soils as Bekker's pressure-sinkage parameters (n; kc in kN/m^(n+1); kphi in kN/m^(n+2)), as Wong tabulates them
// (Theory of Ground Vehicles): dry sand, a sandy loam, a clayey soil and fresh snow. Desert pavement's silt with its crust is
// firmer than any of them: give your own, or a depth.
export const SOILS = Object.freeze({
  drySand: Object.freeze({ n: 1.1, kc: 0.99, kphi: 1528.43 }),
  sandyLoam: Object.freeze({ n: 0.7, kc: 5.27, kphi: 1515.04 }),
  clayeySoil: Object.freeze({ n: 0.5, kc: 13.19, kphi: 692.15 }),
  snow: Object.freeze({ n: 1.6, kc: 4.37, kphi: 196.72 }),
});
export const G = 9.81;
/** How far a plate `width` m across (its smaller side) sinks under `pressure` Pa: Bekker, z = (p / (kc / b + kphi))^(1 / n). */
export function sinkage(pressure, { soil = SOILS.drySand, width } = {}) {
  finite('sinkage', 'pressure', pressure, { min: 0, max: 1e9 }); finite('sinkage', 'width', width, { min: 1e-4, max: 100 });
  for (const k of ['n', 'kc', 'kphi']) finite('sinkage', `soil.${k}`, soil?.[k], { min: k === 'n' ? 0.05 : 0, max: 1e7 });
  const k = soil.kc / width + soil.kphi;   // kN/m^(n+2)
  if (!(k > 0)) fail('setting_range', 'sinkage: the soil has no stiffness (kc / width + kphi is 0)');
  return (pressure / 1000 / k) ** (1 / soil.n);
}

// the boot's sole: length and width (m), its area pressed (the outline below covers about this share of the box)
const BOOT = Object.freeze({ length: 0.29, width: 0.105, lugs: 0.017, rim: 0.025, lift: 0.0022 });
// (the sole's outline: its half-width as a share of half the width, along it from the heel (a = -1) to the toe (a = 1);
// BOOT_AREA its area as a share of length x width)
const BOOT_SHAPE = a => (a < -0.45 ? 0.78 * Math.sqrt(Math.max(0, 1 - ((a + 0.45) / 0.55) ** 2 * 0.55)) : a < 0.15 ? 0.72 + 0.1 * (a + 0.45) / 0.6 : Math.sqrt(Math.max(0, 1 - ((a - 0.15) / 0.85) ** 2)) * 1.0);
export const BOOT_AREA = (() => { let s = 0; for (let i = 0; i < 2000; i++) s += BOOT_SHAPE(-1 + (i + 0.5) / 1000); return s / 2000; })();
const PAW = Object.freeze({ size: 1, depth: 0.006 });

export function createMarks(o = {}) {
  const W = 'createMarks', X = MARKS_LIMITS.extent;
  const origin = point(W, 'origin', o.origin, X);
  if (!Array.isArray(o.size) || o.size.length !== 2) fail('setting_type', `${W}: size must be [width, depth] (m)`);
  finite(W, 'size[0]', o.size[0], { min: 1e-3, max: X }); finite(W, 'size[1]', o.size[1], { min: 1e-3, max: X });
  const cell = finite(W, 'cell', o.cell ?? 0.01, { min: 1e-4, max: 100 }), step = finite(W, 'step', o.step ?? 0.00015, { min: 1e-7, max: 1 });
  const seed = finite(W, 'seed', o.seed ?? 1, { int: true, min: 0, max: 0xffffffff });
  const co = origin, [cw, cd] = o.size, cdx = cell, nx = Math.round(cw / cdx), nz = Math.round(cd / cdx);
  if (!(nx >= 1 && nz >= 1)) fail('setting_range', `${W}: size ${cw} x ${cd} m at ${cell} m is less than one cell`);
  if (nx * nz > MARKS_LIMITS.texels) overLimit(`${W}: ${nx} x ${nz} cells, more than MARKS_LIMITS.texels (${MARKS_LIMITS.texels})`, 'Use a larger cell, or a smaller area.');
  const H = new Float32Array(nx * nz), loose = new Float32Array(nx * nz), ash = new Float32Array(nx * nz), soot = new Float32Array(nx * nz);
  // (with time: the story time each cell was first marked, so a page can show only what has been made by now; a mark made
  // without a time has always been there)
  const T = o.time ? new Float32Array(nx * nz).fill(Infinity) : null; let now = -Infinity;
  const when = t => { if (t !== null && t !== undefined && !Number.isFinite(t) && t !== -Infinity) fail('setting_type', `marks: when(t) needs a finite time (s) or -Infinity, got ${t}`); now = t ?? -Infinity; return now; };
  const R = seeded(seed), marksGuard = loopGuard(`${W}: marks`, MARKS_LIMITS.marks);
  const num = (who, k, v, lim = {}) => finite(who, k, v, { min: -X, max: X, ...lim });
  // (a size: above zero, as what divides by it must be)
  const size = (who, k, v) => finite(who, k, v, { min: 1e-4, max: X });
  // the cells every mark looks at, counted before it looks: the caller's count, or one of its own held to MARKS_LIMITS.work
  if (o.work != null && typeof o.work.add !== 'function') fail('setting_type', `${W}: work must be a count with add(n) (geo/limits.js workCounter), or left out`);
  let looked = 0;
  const work = o.work ?? { add(n) { looked += n; if (!(looked <= MARKS_LIMITS.work)) overLimit(`${W}: its marks look at more than MARKS_LIMITS.work (${MARKS_LIMITS.work}) cells`, 'Use fewer or smaller marks, or a larger cell.'); } };
  // a mark's cells: at most stampTexels, and counted
  const cellsOf = (i0, i1, j0, j1) => {
    const n = (i1 - i0 + 1) * (j1 - j0 + 1);
    if (n > MARKS_LIMITS.stampTexels) overLimit(`marks: one mark over ${n} cells, more than MARKS_LIMITS.stampTexels (${MARKS_LIMITS.stampTexels})`, 'A mark this big is not a mark: draw it as relief, or use a larger cell.');
    work.add(n);
  };

  // stamp f(u, v) over a patch: u along `dir` (m from the centre), v across; f returns [dh (m), loose 0..1] or null
  const stamp = (cx, cz, dir, half, f) => {
    marksGuard();
    if (!Number.isFinite(cx) || !Number.isFinite(cz) || !Number.isFinite(dir)) fail('setting_type', `marks: a mark at (${cx}, ${cz}) turned ${dir}: each must be a finite number`);
    if (!(half?.[0] >= 0 && half?.[1] >= 0 && half[0] <= X && half[1] <= X)) fail('setting_range', `marks: a mark's half-size must be two lengths from 0 to ${X} m, got ${JSON.stringify(half)}`);
    const c = Math.cos(dir), s = Math.sin(dir), r = Math.hypot(half[0], half[1]);
    const i0 = Math.max(0, Math.floor((cx - r - co[0]) / cdx)), i1 = Math.min(nx - 1, Math.ceil((cx + r - co[0]) / cdx)), j0 = Math.max(0, Math.floor((cz - r - co[1]) / cdx)), j1 = Math.min(nz - 1, Math.ceil((cz + r - co[1]) / cdx));
    if (i1 < i0 || j1 < j0) return;
    cellsOf(i0, i1, j0, j1);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const x = co[0] + (i + 0.5) * cdx - cx, z = co[1] + (j + 0.5) * cdx - cz, u = x * c + z * s, v = -x * s + z * c;
      if (Math.abs(u) > half[0] || Math.abs(v) > half[1]) continue;
      const out = f(u, v); if (!out) continue;
      const k = j * nx + i, [dh, l] = out;
      H[k] = dh < 0 ? Math.min(H[k], dh) : (H[k] >= 0 ? Math.max(H[k], dh) : H[k] + dh * 0.3);
      loose[k] = Math.max(loose[k], l);
      if (T && (dh !== 0 || l > 0)) T[k] = Math.min(T[k], now);
    }
  };
  const reachOf = (reach, hu, hv) => (reach == null ? [hu, hv] : typeof reach === 'number' ? [reach, reach] : reach);
  const depthFrom = (who, opts, area, narrow, fallback) => {
    if (opts.depth !== undefined) return num(who, 'depth', opts.depth, { min: 0, max: 10 });
    if (opts.weight !== undefined) { num(who, 'weight', opts.weight, { min: 0, max: 1e6 }); return sinkage(opts.weight * G / area, { soil: opts.soil ?? SOILS.drySand, width: narrow }); }
    return fallback;
  };

  // ---- a boot print: heel and forefoot pressed in, the arch less, lugs across the sole, the sand pushed up round it and
  // kicked back from the toe. side +1 a right foot, -1 a left; yaw the way it points (radians from +x toward +z)
  const boot = (x, z, yaw, side, opts = {}) => {
    const L = opts.length ?? BOOT.length, Wd = opts.width ?? BOOT.width, lugs = opts.lugs ?? BOOT.lugs, rim = opts.rim ?? BOOT.rim, lift = opts.lift ?? BOOT.lift;
    for (const [k, v] of [['length', L], ['width', Wd], ['lugs', lugs], ['rim', rim], ['lift', lift]]) num('boot', k, v, { min: k === 'length' || k === 'width' ? 1e-3 : 0, max: 10 });
    const depth = depthFrom('boot', opts, L * Wd * BOOT_AREA, Wd, 0.008), fresh = num('boot', 'fresh', opts.fresh ?? 1, { min: 0, max: 10 });
    stamp(x, z, yaw, [L * 0.62, Wd * 0.95], (u, v) => {
      const a = u / (L / 2);   // -1 heel .. 1 toe
      const w = Wd / 2 * BOOT_SHAPE(a);
      const e = Math.abs(v + side * 0.006 * a) / Math.max(1e-4, w), ein = Math.abs(a) <= 1 ? e : 9;
      if (ein < 1) {
        const press = (a < -0.4 ? 1.0 : a > 0.2 ? 0.95 : 0.62) * (1 - 0.35 * ein ** 4);
        const lug = lugs > 0 ? (Math.sin(u * 2 * Math.PI / lugs) > 0.3 ? 1 : 0) * (Math.abs(v) < w * 0.85 ? 1 : 0) : 1;
        return [-depth * press * (0.82 + 0.18 * lug) * fresh, 0.8 * fresh];
      }
      // the rim: sand pushed out, most at the toe (kicked back) and the heel
      const d = Math.abs(a) <= 1 ? (e - 1) * w : Math.hypot(Math.max(0, Math.abs(a) - 1) * L / 2, Math.max(0, Math.abs(v) - w * 0.7));
      if (d < rim) return [lift * (1 - d / rim) * (a > 0.6 ? 1.6 : 1) * fresh, 0.6 * fresh * (1 - d / rim)];
      return null;
    });
  };
  // prints along a path at a stride that grows with speed, alternating feet `gauge` either side of the line, toes out
  // `toeOut`; each print's depth varies a little (the map's own draws)
  const walk = (path, opts = {}) => {
    list('walk', 'path', path, MARKS_LIMITS.pathPoints);
    path.forEach((p, i) => point('walk', `path[${i}]`, p, X));
    const speed = num('walk', 'speed', opts.speed ?? 0.8, { min: 0, max: 20 }), gauge = opts.gauge ?? 0.085, toeOut = opts.toeOut ?? 0.09;
    let side = opts.start ?? (R() < 0.5 ? 1 : -1);
    const stride = opts.stride ?? 0.52 + 0.28 * Math.min(1.2, speed);
    num('walk', 'stride', stride, { min: 0.05, max: 10 });
    const depth = opts.depth ?? (opts.weight === undefined ? 0.008 : undefined), printGuard = loopGuard('walk: prints', MARKS_LIMITS.prints);
    let carry = stride * R();
    // (timed: each print when the foot came down, by its distance along the path from t0 to t1)
    const timed = opts.t0 !== undefined && opts.t1 !== undefined, was = now;
    if (timed) { num('walk', 't0', opts.t0); num('walk', 't1', opts.t1); }
    let total = 0, gone = 0; if (timed) for (let k = 1; k < path.length; k++) total += Math.hypot(path[k][0] - path[k - 1][0], path[k][1] - path[k - 1][1]);
    for (let k = 1; k < path.length; k++) {
      const [ax, az] = path[k - 1], [bx, bz] = path[k], L = Math.hypot(bx - ax, bz - az); if (L < 1e-3) continue;
      const dx = (bx - ax) / L, dz = (bz - az) / L, yaw = Math.atan2(dz, dx);
      for (let s = carry; s < L; s += stride) {
        printGuard();
        if (timed) now = opts.t0 + (opts.t1 - opts.t0) * Math.min(1, (gone + s) / Math.max(1e-6, total));
        const x = ax + dx * s - dz * side * gauge, z = az + dz * s + dx * side * gauge;
        if (depth !== undefined) boot(x, z, yaw + side * toeOut, side, { ...opts.boot, depth: depth * (0.85 + 0.3 * R()), fresh: opts.fresh ?? 1 });
        else boot(x, z, yaw + side * toeOut, side, { ...opts.boot, weight: opts.weight * (0.85 + 0.3 * R()), soil: opts.soil, fresh: opts.fresh ?? 1 });
        side = -side;
      }
      carry = (carry - L % stride + stride) % stride; gone += L;
    }
    if (timed) now = was;
  };
  // a crouch: both feet's toes dug in, `stance` apart, a little behind the point; facing [x, z] the way the body faces
  const crouch = (at, facing = [0, 1], opts = {}) => {
    point('crouch', 'at', at, X); point('crouch', 'facing', facing, 2);
    const [x, z] = at, f = facing, yaw = Math.atan2(f[1], f[0]), back = num('crouch', 'back', opts.back ?? 0.05), stance = num('crouch', 'stance', opts.stance ?? 0.13), turn = num('crouch', 'turn', opts.turn ?? 0.25);
    const depth = opts.depth ?? (opts.weight === undefined ? 0.011 : undefined);
    for (const sd of [1, -1]) boot(x - f[0] * back - f[1] * sd * stance, z - f[1] * back + f[0] * sd * stance, yaw + sd * turn, sd, { ...opts.boot, depth, weight: opts.weight, soil: opts.soil, fresh: opts.fresh ?? 1 });
  };
  // a kneel: the crouch's feet and a knee's oval ahead and to the side of the kneeling leg
  const kneel = (at, facing = [0, 1], opts = {}) => {
    crouch(at, facing, opts);
    const [x, z] = at, f = facing, yaw = Math.atan2(f[1], f[0]), sd = opts.knee === 'L' ? -1 : 1, ahead = num('kneel', 'ahead', opts.ahead ?? 0.12), aside = num('kneel', 'aside', opts.aside ?? 0.12), kd = num('kneel', 'kneeDepth', opts.kneeDepth ?? 0.009, { min: -10, max: 10 });
    stamp(x + f[0] * ahead - f[1] * sd * aside, z + f[1] * ahead + f[0] * sd * aside, yaw, [0.07, 0.06], (u, v) => { const e = Math.hypot(u / 0.055, v / 0.045); return e < 1 ? [-kd * (1 - e * e), 0.9] : e < 1.35 ? [0.0015, 0.5] : null; });
  };
  // a paw print: a pad and four toes ahead of it (a medium dog's at size 1), yaw the way it points
  const paw = (x, z, yaw, opts = {}) => {
    const k = num('paw', 'size', opts.size ?? PAW.size, { min: 0.05, max: 20 });
    const depth = depthFrom('paw', opts, 0.0032 * k * k, 0.034 * k, PAW.depth);
    const toes = [[0.02, -0.016], [0.028, -0.005], [0.028, 0.006], [0.02, 0.017]].map(([tu, tv]) => [tu * k, tv * k]);
    stamp(x, z, yaw, [0.045 * k, 0.04 * k], (u, v) => {
      const pad = Math.hypot((u + 0.008 * k) / (0.017 * k), v / (0.02 * k)), t = toes.map(([tu, tv]) => Math.hypot((u - tu) / (0.008 * k), (v - tv) / (0.007 * k)));
      const m = Math.min(pad, ...t); return m < 1 ? [-depth * (1 - m * m), 0.7] : m < 1.5 ? [0.001, 0.4] : null;
    });
  };
  // where an animal lay: a shallow, smoothed oval hollow
  const lie = (x, z, yaw, opts = {}) => {
    const L = size('lie', 'length', opts.length ?? 0.42), Wd = size('lie', 'width', opts.width ?? 0.24), depth = num('lie', 'depth', opts.depth ?? 0.006, { min: -10, max: 10 }), loose = num('lie', 'loose', opts.loose ?? 0.6), [hu, hv] = reachOf(opts.reach, L, Wd);
    stamp(x, z, yaw, [hu, hv], (u, v) => { const e = Math.hypot(u / L, v / Wd); return e < 1 ? [-depth * (1 - e * e) ** 1.5, loose] : null; });
  };
  // a foot's dent (a chair's, a table's): pressed in, the sand pushed up round it out to rim x its radius
  const dent = (x, z, opts = {}) => {
    const r = size('dent', 'radius', opts.radius ?? 0.022), rim = num('dent', 'rim', opts.rim ?? 1.4, { min: 0, max: 1e3 }), lift = num('dent', 'lift', opts.lift ?? 0.002, { min: -10, max: 10 }), depth = depthFrom('dent', opts, Math.PI * r * r, 2 * r, 0.008), [hu, hv] = reachOf(opts.reach, r * rim, r * rim);
    stamp(x, z, opts.yaw ?? 0, [hu, hv], (u, v) => { const e = Math.hypot(u, v) / r; return e < 1 ? [-depth * (1 - e * e), 0.8] : e < rim ? [lift, 0.6] : null; });
  };
  // a scrape (a foot dragged as the thing was shifted): length and width are half-sizes, deepest in its middle
  const scrape = (x, z, yaw, opts = {}) => {
    const L = size('scrape', 'length', opts.length ?? 0.14), Wd = size('scrape', 'width', opts.width ?? 0.008), depth = num('scrape', 'depth', opts.depth ?? 0.003, { min: -10, max: 10 }), loose = num('scrape', 'loose', opts.loose ?? 0.7);
    stamp(x, z, yaw, [L, Wd], (u, v) => { const e = Math.abs(v) / Wd; return e < 1 ? [-depth * (1 - e * e) * (1 - Math.abs(u) / L), loose] : null; });
  };
  // a flat-bottomed box set down (a cooler): pressed `depth` over half, the sand pushed up a rim's share beyond
  const footprint = (x, z, yaw, opts = {}) => {
    const half = opts.half ?? [0.3, 0.2];
    if (!Array.isArray(half) || half.length !== 2) fail('setting_type', 'footprint: half must be [a, b] (m)');
    const [a, b] = [size('footprint', 'half[0]', half[0]), size('footprint', 'half[1]', half[1])], depth = depthFrom('footprint', opts, 4 * a * b, 2 * Math.min(a, b), 0.004), rim = num('footprint', 'rim', opts.rim ?? 0.12, { min: 0, max: 1e3 }), lift = num('footprint', 'lift', opts.lift ?? 0.003, { min: -10, max: 10 });
    const [hu, hv] = reachOf(opts.reach, a * (1 + rim), b * (1 + rim)), edge = 1 + rim;
    stamp(x, z, yaw, [hu, hv], (u, v) => { const e = Math.max(Math.abs(u) / a, Math.abs(v) / b); return e < 1 ? [-depth, 0.5] : e < edge ? [lift * (edge - e) / rim, 0.7] : null; });
  };
  // a floor pressed flat (a tent's): a little lower, the sand a little loosened
  const press = (x, z, yaw, opts = {}) => {
    const half = opts.half ?? [1, 1];
    if (!Array.isArray(half) || half.length !== 2) fail('setting_type', 'press: half must be [a, b] (m)');
    const [a, b] = [size('press', 'half[0]', half[0]), size('press', 'half[1]', half[1])], depth = num('press', 'depth', opts.depth ?? 0.001, { min: -10, max: 10 }), l = num('press', 'loose', opts.loose ?? 0.3), [hu, hv] = reachOf(opts.reach, a, b);
    stamp(x, z, yaw, [hu, hv], (u, v) => (Math.abs(u) < a && Math.abs(v) < b ? [-depth, l] : null));
  };
  // a stake driven in: a dimple where it went in, a heap of loosened sand round it (five lobes, turned by yaw)
  const stake = (x, z, opts = {}) => {
    const yaw = opts.yaw ?? R() * Math.PI * 2, hole = num('stake', 'hole', opts.hole ?? 0.012, { min: 0 }), heap = num('stake', 'heap', opts.heap ?? 0.07, { min: 0 }), depth = num('stake', 'depth', opts.depth ?? 0.006, { min: -10, max: 10 }), lift = num('stake', 'lift', opts.lift ?? 0.0035, { min: -10, max: 10 });
    stamp(x, z, yaw, [heap, heap], (u, v) => { const d = Math.hypot(u, v); return d < hole ? [-depth, 1] : d < heap ? [lift * (1 - (d - hole) / (heap - hole)) * (0.7 + 0.3 * Math.sin(Math.atan2(v, u) * 5)), 1] : null; });
  };
  // a log dragged from a to b: a furrow `width` either side of its wavering line, its edges raised
  const drag = (a, b, opts = {}) => {
    point('drag', 'a', a, X); point('drag', 'b', b, X);
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]), yaw = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const w0 = size('drag', 'width', opts.width ?? 0.04), wob = num('drag', 'wobble', opts.wobble ?? 0.01, { min: 0 }), wander = num('drag', 'wander', opts.wander ?? 0.012), depth = num('drag', 'depth', opts.depth ?? 0.007, { min: -10, max: 10 }), rim = num('drag', 'rim', opts.rim ?? 0.6, { min: 0, max: 1e3 }), lift = num('drag', 'lift', opts.lift ?? 0.0025, { min: -10, max: 10 }), edge = 1 + rim;
    // (its width wavers by wobble either way, and stays above zero)
    if (!(wob < w0)) fail('setting_range', `drag: wobble (${wob}) must be less than width (${w0}), or the furrow's width goes through zero`);
    const [hu, hv] = reachOf(opts.reach, L / 2 + w0, (w0 + wob) * edge + wander);
    stamp((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, yaw, [hu, hv], (u, v) => { const w = w0 + wob * Math.sin(u * 7), e = Math.abs(v + wander * Math.sin(u * 2.3)) / w; return e < 1 ? [-depth * (1 - e * e), 0.9] : e < edge ? [lift * (edge - e) / rim, 0.8] : null; });
  };
  // a scuff: an oval of kicked sand, a little lower (length and width are half-sizes)
  const scuff = (x, z, opts = {}) => {
    const yaw = opts.yaw ?? R() * Math.PI * 2, L = size('scuff', 'length', opts.length ?? 0.08), Wd = size('scuff', 'width', opts.width ?? 0.04), depth = num('scuff', 'depth', opts.depth ?? 0.003, { min: -10, max: 10 }), loose = num('scuff', 'loose', opts.loose ?? 0.9), [hu, hv] = reachOf(opts.reach, L, Wd);
    stamp(x, z, yaw, [hu, hv], (u, v) => { const e = Math.hypot(u / L, v / Wd); return e < 1 ? [-depth * (1 - e), loose] : null; });
  };
  // a fire pit at `at`: ash on its floor (to floor[0] fading by floor[1] from its middle), spilling between the stones in
  // patches (spill), blown downwind in a fading streak; the sand round it scorched and sooted, most just outside the
  // stones; loosened where people sat and raked it
  const fire = (at, opts = {}) => {
    point('fire', 'at', at, X); marksGuard();
    const dw = point('fire', 'downwind', opts.downwind ?? [0, 1], 1.01), reach = opts.reach ?? 2.6;
    const floor = opts.floor ?? [0.42, 0.6], spill = opts.spill ?? [0.55, 0.95, 0.55], streak = opts.streak ?? [0.35, 0.25, 1.1, 0.55], scorch = opts.scorch ?? [0.5, 1.0, 0.85, 0.9, 0.25], raked = opts.raked ?? [0.6, 1.3];
    num('fire', 'reach', reach, { min: 0, max: 1e3 });
    for (const [k, v, n] of [['floor', floor, 2], ['spill', spill, 3], ['streak', streak, 4], ['scorch', scorch, 5], ['raked', raked, 2]]) { if (!Array.isArray(v) || v.length !== n) fail('setting_type', `fire: ${k} must be ${n} numbers`); v.forEach((x, i) => num('fire', `${k}[${i}]`, x, { min: -1e3, max: 1e3 })); }
    // (the streak: its width at the pit and its fade downwind divide, so above zero; it widens downwind, never narrows)
    num('fire', 'streak[0]', streak[0], { min: 1e-6, max: 1e3 }); num('fire', 'streak[1]', streak[1], { min: 0, max: 1e3 }); num('fire', 'streak[2]', streak[2], { min: 1e-6, max: 1e3 });
    const i0 = Math.max(0, Math.floor((at[0] - reach - co[0]) / cdx)), i1 = Math.min(nx - 1, Math.ceil((at[0] + reach - co[0]) / cdx)), j0 = Math.max(0, Math.floor((at[1] - reach - co[1]) / cdx)), j1 = Math.min(nz - 1, Math.ceil((at[1] + reach - co[1]) / cdx));
    if (i1 >= i0 && j1 >= j0) cellsOf(i0, i1, j0, j1);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const x = co[0] + (i + 0.5) * cdx - at[0], z = co[1] + (j + 0.5) * cdx - at[1], r = Math.hypot(x, z); if (r > reach) continue;
      const k = j * nx + i, al = x * dw[0] + z * dw[1], ac = -x * dw[1] + z * dw[0];
      const st = al > 0 ? Math.exp(-((ac / (streak[0] + al * streak[1])) ** 2)) * Math.exp(-al / streak[2]) : 0;
      const n = 0.5 + 0.5 * Math.sin(x * 31.3 + Math.sin(z * 17.1) * 2) * Math.sin(z * 27.7 - Math.sin(x * 13.3) * 2);
      ash[k] = Math.max(ash[k], 1 - smooth(floor[0], floor[1], r), (1 - smooth(spill[0], spill[1], r)) * spill[2] * n, st * streak[3] * (0.6 + 0.4 * n));
      soot[k] = Math.max(soot[k], Math.max(1 - smooth(scorch[0], scorch[1], r) * scorch[2], 0) * (r < scorch[1] ? 1 : 0) * scorch[3] + st * scorch[4]);
      loose[k] = Math.max(loose[k], 1 - smooth(raked[0], raked[1], r));
    }
  };
  const bake = () => {
    const data = new Uint8Array(nx * nz * 4);
    for (let k = 0; k < nx * nz; k++) {
      data[k * 4] = Math.max(0, Math.min(255, Math.round(128 + H[k] / step)));
      data[k * 4 + 1] = Math.round(Math.min(1, loose[k]) * 255); data[k * 4 + 2] = Math.round(Math.min(1, ash[k]) * 255); data[k * 4 + 3] = Math.round(Math.min(1, soot[k]) * 255);
    }
    return { data, origin: co, size: [cw, cd], nx, nz, cell, step, ...(T ? { time: T.map(v => (v === Infinity ? 3.4e38 : v === -Infinity ? -3.4e38 : v)) } : {}) };
  };
  return { random: R, when, stamp, boot, walk, crouch, kneel, paw, lie, dent, scrape, footprint, press, stake, drag, scuff, fire, bake, nx, nz, origin: co, size: [cw, cd], cell, step, heights: H };
}

// ---- the same from data
const at = a => point('bakeMarks', 'at', a.at, MARKS_LIMITS.extent);
const KINDS = {
  boot: (m, a) => m.boot(...at(a), a.yaw ?? 0, a.side ?? 1, a),
  crouch: (m, a) => m.crouch(at(a), a.facing, a), kneel: (m, a) => m.kneel(at(a), a.facing, a),
  paw: (m, a) => m.paw(...at(a), a.yaw ?? 0, a), lie: (m, a) => m.lie(...at(a), a.yaw ?? 0, a),
  dent: (m, a) => m.dent(...at(a), a), scrape: (m, a) => m.scrape(...at(a), a.yaw ?? 0, a),
  footprint: (m, a) => m.footprint(...at(a), a.yaw ?? 0, a), press: (m, a) => m.press(...at(a), a.yaw ?? 0, a),
  stake: (m, a) => m.stake(...at(a), a), drag: (m, a) => m.drag(a.a, a.b, a),
  scuff: (m, a) => m.scuff(...at(a), a), fire: (m, a) => m.fire(at(a), a),
};
export const MARK_KINDS = Object.freeze(Object.keys(KINDS));
/** A marks map from data: walks first (in order), then each mark { kind, ...its arguments } in order. */
export function bakeMarks(spec = {}) {
  const m = createMarks(spec);
  for (const [i, w] of list('bakeMarks', 'walks', spec.walks ?? [], MARKS_LIMITS.marks).entries()) { if (!w || !Array.isArray(w.path)) fail('setting_type', `bakeMarks: walks[${i}] needs a path [[x, z], ...]`); m.walk(w.path, w); }
  for (const [i, a] of list('bakeMarks', 'marks', spec.marks ?? [], MARKS_LIMITS.marks).entries()) {
    const f = Object.hasOwn(KINDS, a?.kind) ? KINDS[a.kind] : null;
    if (!f) fail('setting_value', `bakeMarks: marks[${i}].kind must be one of ${MARK_KINDS.join(', ')}, got ${JSON.stringify(a?.kind)}`);
    f(m, a);
  }
  return m.bake();
}
