// Desert plants spaced the way they grow (plain JavaScript, browser-safe: import from 'daedala/solvers/desertscatter'):
// where water gathers, plants are many and big; on the dry flats they are few and evenly spaced, because their roots
// compete for the little rain there is (creosote bush is the classic case: a regular, almost lattice-like spacing); young
// saguaros grow in the shade of a nurse tree; teddy-bear cholla spreads by its fallen joints into dense patches on rocky
// slopes; barrels, ocotillo and brittlebush keep to rocky ground and saguaros to the slopes and the bajada.
//
// The model: dart throwing with variable radii (a Poisson disk) over the area, species by species from the biggest down.
// A candidate is kept with the probability its habitat gives it, and only if no plant already standing is closer than
// competition x (its root radius + the other's), the radii scaled by the two plants' sizes (between two species the
// factor is `between`). Nurse plants and colonies are placed by their own rules before the rest.
//
//   desertScatter({ area: [x0, z0, x1, z1], at(x, z) -> { water, rock, wash, slope, exclude, height }, species, seed,
//     density, densities: { species: multiplier }, competition, between, limits }) -> { plants: [{ species, x, z, y, size, scale, yaw, nurse, colony }], counts, stats }
//   nearestNeighbour(plants, species?, area) -> { mean, expected, R (Clark-Evans), n }
import { rng, hash01 } from '../rand.js';

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// The species, biggest first. root: competition radius (m) at size 1; density: plants per square metre where the habitat
// is perfect; habitat(env) -> 0..1. size: [min, max] of the plant's relative size drawn for it (1 the biggest variant).
export const DESERT_SPECIES = {
  mesquite: { root: 4.2, density: 1 / 75, size: [0.4, 1], habitat: e => smooth(0.4, 0.8, e.water) * (1 - e.wash) },
  paloverde: { root: 3.2, density: 1 / 100, size: [0.35, 1], habitat: e => Math.max(smooth(0.3, 0.7, e.water) * (1 - e.wash), 0.22 * smooth(0.2, 0.6, e.rock + e.slope)) * (1 - 0.7 * e.wash) },
  saguaro: { root: 1.6, density: 1 / 160, size: [0.05, 1], habitat: e => (0.35 + 0.65 * smooth(0.05, 0.4, e.slope + 0.5 * e.rock)) * (1 - e.wash) * (1 - smooth(0.65, 0.95, e.water)) },
  ocotillo: { root: 1.3, density: 1 / 90, size: [0.3, 1], habitat: e => smooth(0.25, 0.75, e.rock + e.slope) * (1 - e.wash) * (1 - smooth(0.5, 0.9, e.water)) },
  chainfruit: { root: 1.1, density: 1 / 1300, size: [0.3, 1], habitat: e => (1 - 0.6 * e.rock) * (1 - e.wash) * (1 - 0.7 * smooth(0.5, 0.9, e.water)) },
  creosote: { root: 2.6, density: 1 / 26, size: [0.35, 1], habitat: e => (1 - smooth(0.45, 0.85, e.rock + e.slope * 0.5)) * (1 - e.wash) * (1 - smooth(0.55, 0.85, e.water)) },
  pricklypear: { root: 0.7, density: 1 / 600, size: [0.3, 1], habitat: e => (0.55 + 0.45 * e.rock) * (1 - e.wash) * (1 - 0.6 * smooth(0.6, 0.95, e.water)) },
  barrel: { root: 0.45, density: 1 / 65, size: [0.2, 1], habitat: e => smooth(0.2, 0.65, e.rock + 0.5 * e.slope) * (1 - e.wash) },
  brittlebush: { root: 0.7, density: 1 / 25, size: [0.3, 1], habitat: e => smooth(0.15, 0.6, e.rock + e.slope) * (1 - e.wash) * (1 - 0.5 * smooth(0.6, 0.9, e.water)) },
  teddybear: { root: 0.45, density: 0, size: [0.3, 1], colony: { every: 1 / 9000, radius: [2.5, 7], spacing: 1.1, habitat: e => smooth(0.25, 0.7, e.rock + e.slope) * (1 - e.wash) * (1 - e.water) } },
};
const NURSES = ['mesquite', 'paloverde'];

// What one scatter may cost: darts thrown in all (every species, colonies and nurses included; about 0.15 per square metre
// at full density, so some 25 square kilometres), the density multipliers (density and each of densities), and the
// spacing factors (competition and between: 1 is roots just touching), which set how far each dart looks for neighbours;
// the plants placed, and the neighbour checks in all (about one a square metre at full density, 60 at ten times it).
// A species of your own has a root radius of at most `root` metres.
export const DESERT_SCATTER_LIMITS = Object.freeze({ darts: 1 << 22, multiplier: 10, spacing: 4, plants: 1 << 21, checks: 1 << 28, root: 50 });

export function desertScatter({ area, at, species = DESERT_SPECIES, seed = 1, density = 1, densities = {}, competition = 0.85, between = 0.5, nurse = 0.55, tries = 4, limits = {} }) {
  // (limits: a caller's own, tighter budget; never past DESERT_SCATTER_LIMITS)
  const LIM = Object.fromEntries(Object.entries(DESERT_SCATTER_LIMITS).map(([k, v]) => [k, typeof limits?.[k] === 'number' && limits[k] >= 0 ? Math.min(v, limits[k]) : v]));
  const bad = msg => { throw new Error(`desertScatter: ${msg}`); };
  if (!Array.isArray(area) || area.length !== 4 || !area.every(Number.isFinite) || !(area[2] > area[0] && area[3] > area[1])) bad('area must be [x0, z0, x1, z1] with x1 > x0 and z1 > z0');
  const mult = (x, what) => { if (!(typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= LIM.multiplier)) bad(`${what} must be a number from 0 to DESERT_SCATTER_LIMITS.multiplier (${LIM.multiplier}), got ${x}`); };
  mult(density, 'density');
  for (const [k, x] of Object.entries(densities ?? {})) mult(x, `densities.${k}`);
  for (const [k, x] of [['competition', competition], ['between', between]]) if (!(Number.isFinite(x) && x >= 0 && x <= LIM.spacing)) bad(`${k} must be a number from 0 to DESERT_SCATTER_LIMITS.spacing (${LIM.spacing}), got ${x}`);
  if (!(Number.isFinite(tries) && tries > 0 && tries <= 64)) bad(`tries must be a number from 0 to 64, got ${tries}`);
  // (every dart counts against the budget; past it the scatter is refused, not cut short)
  let darts = 0;
  const dart = () => { if (++darts > LIM.darts) bad(`more than DESERT_SCATTER_LIMITS.darts (${LIM.darts}) darts: lower the density or the area`); };
  const [x0, z0, x1, z1] = area, W = x1 - x0, D = z1 - z0, A = W * D;
  if (!(Number.isFinite(W) && Number.isFinite(D) && Number.isFinite(A) && A > 0)) bad(`area [${area}] is too large to measure`);
  const names = Object.keys(species), idx = Object.fromEntries(names.map((n, i) => [n, i]));
  if (names.length > 64) bad(`${names.length} species: at most 64`);
  const fin = (x, lo, hi) => typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi;
  for (const n of names) {
    const S = species[n];
    if (!S || typeof S !== 'object' || !fin(S.root, 0, LIM.root) || !(S.colony || fin(S.density, 0, Infinity)) || !Array.isArray(S.size) || !fin(S.size[0], 0, 1) || !fin(S.size[1], S.size[0], 1)) bad(`species ${n}: root (0 to ${LIM.root} m), density and size [min, max] (0 to 1) must be numbers`);
    if (S.colony && !(fin(S.colony.every, 0, Infinity) && Array.isArray(S.colony.radius) && fin(S.colony.radius[0], 0, 1000) && fin(S.colony.radius[1], S.colony.radius[0], 1000) && fin(S.colony.spacing, 1e-3, 1000))) bad(`species ${n}: colony needs every, radius [min, max] and spacing`);
  }
  let checks = 0;
  const plants = [], cell = 4, gx = Math.ceil(W / cell), gz = Math.ceil(D / cell), grid = new Map();
  const key = (i, k) => k * gx + i;
  const env = (x, z) => { const e = at(x, z); return { water: e.water ?? 0, rock: e.rock ?? 0, wash: e.wash ?? 0, slope: e.slope ?? 0, exclude: e.exclude ?? 0, height: e.height ?? 0 }; };
  const radiusOf = p => species[names[p.species]].root * (0.35 + 0.65 * p.size);
  const maxR = Math.max(...names.map(n => species[n].root));
  // is (x, z) with root radius r clear of every plant standing (allow: a nurse rule may let it stand under a canopy)?
  const clear = (x, z, r, sp, allow = null) => {
    // (no spacing at all: nothing can stand too close)
    if (competition === 0 && between === 0) return true;
    const reach = (r + maxR) * Math.max(competition, between) + 0.01, i0 = Math.max(0, Math.floor((x - x0 - reach) / cell)), i1 = Math.min(gx - 1, Math.floor((x - x0 + reach) / cell));
    const k0 = Math.max(0, Math.floor((z - z0 - reach) / cell)), k1 = Math.min(gz - 1, Math.floor((z - z0 + reach) / cell));
    const near = q => {
      if (++checks > LIM.checks) bad(`more than DESERT_SCATTER_LIMITS.checks (${LIM.checks}) neighbour checks: lower the density, the spacing or the area`);
      if (q === allow) return false;
      const need = (q.species === sp ? competition : between) * (r + radiusOf(q)), dx = q.x - x, dz = q.z - z;
      return dx * dx + dz * dz < need * need;
    };
    // (the plants themselves when there are fewer of them than cells to look in)
    if ((i1 - i0 + 1) * (k1 - k0 + 1) > plants.length) { for (const q of plants) if (near(q)) return false; return true; }
    for (let k = k0; k <= k1; k++) for (let i = i0; i <= i1; i++) for (const q of grid.get(key(i, k)) ?? []) if (near(q)) return false;
    return true;
  };
  const put = p => { if (plants.length >= LIM.plants) bad(`more than DESERT_SCATTER_LIMITS.plants (${LIM.plants}) plants: lower the density or the area`); p.id = plants.length; plants.push(p); const k = key(Math.min(gx - 1, Math.floor((p.x - x0) / cell)), Math.min(gz - 1, Math.floor((p.z - z0) / cell))); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(p); return p; };
  const counts = Object.fromEntries(names.map(n => [n, 0]));
  const R = rng(Math.floor(hash01(seed, 977) * 4294967296));
  const make = (sp, x, z, e, extra = {}) => {
    const S = species[sp], u = R();
    // most plants are young: sizes skewed small (a desert stand's age structure)
    const size = S.size[0] + (S.size[1] - S.size[0]) * Math.pow(u, 1.6);
    return { species: idx[sp], x, z, y: e.height, size, scale: 0.88 + 0.24 * R(), yaw: R() * Math.PI * 2, nurse: -1, colony: -1, ...extra };
  };
  const inArea = (x, z) => x >= x0 && x <= x1 && z >= z0 && z <= z1;

  for (const sp of names) {
    const S = species[sp];
    // ---- colonies (teddy-bear cholla): patch centres on suitable ground, then plants packed in each patch
    if (S.colony) {
      const C = S.colony, n = Math.round(A * C.every * density * (densities[sp] ?? 1) * tries);
      let c = 0;
      for (let t = 0; t < n; t++) {
        dart();
        const x = x0 + R() * W, z = z0 + R() * D, e = env(x, z);
        if (e.exclude > 0.5 || R() > C.habitat(e)) continue;
        const rad = C.radius[0] + R() * (C.radius[1] - C.radius[0]), m = Math.round(Math.PI * rad * rad / (C.spacing * C.spacing) * 0.3);
        for (let j = 0; j < m * 3; j++) {
          dart();
          const a = R() * Math.PI * 2, rr = rad * Math.sqrt(R()), px = x + Math.cos(a) * rr, pz = z + Math.sin(a) * rr;
          if (!inArea(px, pz)) continue;
          const ee = env(px, pz);
          if (ee.exclude > 0.5 || R() > 0.3 + 0.7 * C.habitat(ee)) continue;
          // older plants toward the patch's middle, where it began
          const p = make(sp, px, pz, ee, { colony: c });
          p.size = Math.min(1, Math.max(S.size[0], p.size * 0.6 + 0.5 * (1 - rr / rad)));
          if (clear(px, pz, radiusOf(p) * (C.spacing / S.root / 1.3), p.species)) { put(p); counts[sp]++; }
        }
        c++;
      }
      continue;
    }
    // ---- everyone else: darts, kept by habitat and competition, until the species has its number: density x the area x
    // the mean habitat (measured on a sample of the area), so density is plants per square metre where the habitat is perfect
    let hab = 0; const M = 3000;
    for (let j = 0; j < M; j++) { const e = env(x0 + R() * W, z0 + R() * D); hab += e.exclude > 0.5 ? 0 : S.habitat(e); }
    hab /= M;
    const target = Math.round(A * S.density * density * (densities[sp] ?? 1) * hab), n = Math.round(target * tries / Math.max(hab, 0.02));
    for (let t = 0, got = 0; t < n && got < target; t++) {
      dart();
      const x = x0 + R() * W, z = z0 + R() * D, e = env(x, z);
      if (e.exclude > 0.5) continue;
      const h = S.habitat(e);
      if (R() > h) continue;
      const p = make(sp, x, z, e);
      if (clear(x, z, radiusOf(p), p.species)) { put(p); counts[sp]++; got++; }
    }
    // ---- nurse plants: after the trees, young saguaros in their shade (inside the canopy, off the trunk)
    if (sp === 'saguaro' && nurse > 0) {
      for (const q of plants.slice()) {
        if (!NURSES.includes(names[q.species]) || R() > nurse) continue;
        dart();
        const canopy = species[names[q.species]].root * (0.35 + 0.65 * q.size) * 0.75;
        const a = R() * Math.PI * 2, rr = canopy * (0.35 + 0.4 * R()), x = q.x + Math.cos(a) * rr, z = q.z + Math.sin(a) * rr;
        if (!inArea(x, z)) continue;
        const e = env(x, z);
        if (e.exclude > 0.5 || e.wash > 0.5) continue;
        const p = make('saguaro', x, z, e, { nurse: q.id }); p.size = 0.02 + 0.2 * R();
        if (clear(x, z, radiusOf(p), p.species, q)) { put(p); counts.saguaro++; }
      }
    }
  }
  return { plants, counts, species: names, stats: { area: A, density: plants.length / A } };
}

// Clark and Evans' ratio: the mean distance to the nearest neighbour over what a random (Poisson) pattern of the same
// density would give, 1 / (2 sqrt(density)). R near 1 is random, below 1 clumped, above 1 regular (competition); 2.15 is
// a perfect hexagonal lattice. Plants within `edge` of the area's border are not measured (they lose neighbours outside it).
export function nearestNeighbour(plants, { species = null, area, edge = 0 } = {}) {
  const P = species === null ? plants : plants.filter(p => p.species === species);
  const [x0, z0, x1, z1] = area, A = (x1 - x0) * (z1 - z0);
  if (P.length < 3) return { n: P.length, mean: NaN, expected: NaN, R: NaN };
  const cell = Math.max(0.5, Math.sqrt(A / P.length)), grid = new Map(), key = (i, k) => i * 73856093 ^ k * 19349663;
  for (const p of P) { const k = key(Math.floor(p.x / cell), Math.floor(p.z / cell)); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(p); }
  let sum = 0, n = 0;
  for (const p of P) {
    if (p.x < x0 + edge || p.x > x1 - edge || p.z < z0 + edge || p.z > z1 - edge) continue;
    let best = Infinity;
    for (let ring = 1; ring < 50 && (best === Infinity || best > (ring - 1) * cell); ring++) {
      const ci = Math.floor(p.x / cell), ck = Math.floor(p.z / cell);
      for (let k = ck - ring; k <= ck + ring; k++) for (let i = ci - ring; i <= ci + ring; i++) {
        if (Math.max(Math.abs(i - ci), Math.abs(k - ck)) !== ring && ring > 1) continue;
        for (const q of grid.get(key(i, k)) ?? []) { if (q === p) continue; const d = Math.hypot(q.x - p.x, q.z - p.z); if (d < best) best = d; }
      }
      if (ring === 1) for (const q of grid.get(key(ci, ck)) ?? []) { if (q === p) continue; const d = Math.hypot(q.x - p.x, q.z - p.z); if (d < best) best = d; }
    }
    if (best < Infinity) { sum += best; n++; }
  }
  const dens = P.length / A, mean = sum / Math.max(1, n), expected = 1 / (2 * Math.sqrt(dens));
  return { n, mean, expected, R: mean / expected };
}
