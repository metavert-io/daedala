// Ecology and succession after a fire: plants competing, spreading and growing over simulated years. Plain JavaScript (no
// three.js, no Node APIs): it runs the same in an op and live in a page.
//
// An individual-based forest-and-understory model in the spirit of the gap models (JABOWA: Botkin, Janak & Wallis 1972;
// FORET: Shugart 1984; SORTIE: Pacala et al. 1996; FORMIND's crown-space thinning: Köhler & Huth 1998), simplified, in
// yearly steps:
// - Trees and shrubs are records: one plant, or a cohort of seedlings of one species in one cell that thins to one. Height
//   follows a Chapman-Richards curve, H = Hmax (1 - exp(-k a))^p, in an effective age a that advances by the year's growth
//   multiplier: the light at the plant's top (Beer-Lambert through the leaf area above it, on a grid of cells with leaf area
//   in height layers) through JABOWA's light response, blended between its shade-tolerant and shade-intolerant curves by
//   the species' tolerance, times moisture and the nitrogen that fixers leave in the soil. Crown radius grows with height.
// - Mortality as JABOWA's: a background rate that lets 1% reach the species' lifespan (4.605 / lifespan a year), 0.368 a
//   year while suppressed (growing at under a quarter of its potential), extra for seedlings; and crown space as FORMIND's:
//   where the crowns ending in one height layer need more ground than an 8 m cell has, the layer thins (slow growers first).
// - Seed: conifers' crops (per m^2 of crown, with mast years) spread by a dispersal kernel (exponential, or 2Dt: Clark et al.
//   1999) by FFT on a coarse grid; seedlings take root by seedbed (mineral soil after fire, litter later), light, moisture
//   and the free ground. Fire releases lodgepole's serotinous cones; aspen suckers from the roots of burned aspens; heat
//   wakes the soil seed banks of snowbrush and lupine; morels fruit on burned ground the first spring or two.
// - Herbs (fireweed, lupine, grasses and sedges) are cover on the same grid: logistic (Ricker) growth toward a capacity set
//   by light, the ash's nutrient flush (fading after the fire) and moisture, competing for ground, colonising from seed
//   (wind-borne fireweed lands everywhere; most takes root on bare mineral soil) and from surviving roots. They are output
//   as clumps (a count of stems standing in a spread) on a coarser grid so the plants stay within a drawing budget.
// - Snags: every tree killed by the fire, dead before it, or dying later stands until a fall year drawn from a Weibull
//   curve with the species' half-fall time (ponderosa 9.5 years and Douglas-fir 15.5: Russell, Saab, Dudley & Rotella 2006,
//   Forest Ecology and Management 232:179-187, unlogged burns; lodgepole 10: Lyon 1977, USDA FS Research Note INT-219, about
//   half down ten years after the fire, very few in the first two), larger snags standing longer, falling in a direction
//   biased downhill and downwind.
//
// Time: t = 0 is the fire, late in the summer (fireSeason, a share of the calendar year: 0.62 is mid-August); t = 1 a year
// later. Year Y is t in (Y - 1, Y]: its spring is at Y - 1 + about 0.7, and the plants' sizes are kept at whole years (late
// summer, the height of the season), interpolated through the growing season between them. season(t) names the phase.
//
// createSuccession({ nx, nz, dx, origin: [x0, z0], severity: Float32Array (nx * nz, 0 unburned .. 1 stand-replacing),
//   height?: Float32Array (terrain y), wetness?: Float32Array (0..1), before?: [{ x, z, species, height, alive }],
//   species?: { name: { param: value } } (overrides; a new name needs like: 'existing'), seed, maxPlants, cell (m, the model
//   grid: light, herbs and seedlings' sites; default 2), edges: 'none' | 'continue' (seed from beyond the edges as at them),
//   fireSeason, wind: [x, z] (snag falls lean this way), mem (an op's node account, { reserve(values, what) }: what grows past
//   the op's own count of the plants alive at once, the records ever made, the snags and morels, build's pools and the
//   lists read out of them, is counted on it before it is made; default none) }) ->
//   { species, year, run(years), at(t), atArrays(t), plants, sizeAt(plant, t), snags, cover(t, where?), coverHistory,
//     events, season(t), stats }
import { rng, hash01, fbm3 } from '../rand.js';

// ------------------------------------------------------------------ species
// form: tree | shrub | herb | fungus. Heights and crowns in metres, ages in years. Defaults for a western montane conifer
// forest; every value can be overridden.
const BASE = {
  form: 'tree', deciduous: false,
  maxHeight: 20, maxCrown: 3, crownExp: 0.7, crownRatio: 0.5,   // crown radius = maxCrown (h / maxHeight)^crownExp; live crown share of height
  k: 0.02, p: 1.5,                // Chapman-Richards height growth
  lai: 4,                         // leaf area index under a full crown
  shade: 0.5,                     // shade tolerance 0 (intolerant) .. 1 (tolerant)
  lifespan: 300, maturity: 20, juvenile: 0.12,   // years; extra yearly mortality of plants under five
  fecundity: 0, mast: 0,          // seeds a year per m^2 of crown (herbs: per m^2 of cover); mast: year-to-year variation (CV)
  dispersal: null,                // { kernel: 'exp' | '2dt' (mean m, shape) | 'local' | 'wind' (local share, retain share) }
  germination: 0,                 // share of seeds that become first-year plants on ideal ground
  litterBed: 0.3,                 // establishment on litter and duff relative to bare mineral soil
  sunStress: 0, moisture: 0,      // seedlings' trouble in full sun on dry ground; preference for wet ground (-1 .. 1)
  resist: 0.3, resistHeight: 10,  // severity at which half of the large trees die; height at which a tree has its full resistance
  serotiny: 0, serotinousSeeds: 0,   // share of the crop held in closed cones; seeds per m^2 of crown the fire releases
  sucker: null,                   // { reach (m), density (per m^2 at the parent), second (share in the second year) }
  seedBank: 0, bankShare: 1, bankGermination: 0, bankBest: 0.7, bankDecay: 0.01,   // soil seed bank (per m^2), where, heat-woken share, best severity, loss a year
  understory: 0, spread: 0, capacity: 0, stemDensity: 10, flush: 0, background: 0, seedlingCover: 0.01, resprout: 0, compete: 1,   // herbs
  nfix: 0,                        // nitrogen fixed per unit of cover
  bloom: null,                    // [from, to] as shares of the calendar year
  snag: null,                     // { halfFall (years), shape (Weibull), refHeight (m) }
  density: 0, second: 0, minSeverity: 0.25, fruit: null,   // fungi
};

export const SUCCESSION_SPECIES = {
  // Douglas fir: tall, shade tolerant enough to regenerate under its own canopy, thick bark when old.
  douglas: { form: 'tree', maxHeight: 45, maxCrown: 6, crownRatio: 0.6, k: 0.0144, p: 1.5, lai: 6, shade: 0.5, lifespan: 600, maturity: 20,
    fecundity: 40, mast: 0.8, dispersal: { kernel: '2dt', mean: 35, shape: 1.5 }, germination: 0.012, litterBed: 0.3, sunStress: 0.6, moisture: 0.1,
    resist: 0.6, resistHeight: 15, snag: { halfFall: 15.5, shape: 2, refHeight: 28 } },
  // ponderosa pine: thick bark, open crown; large trees survive low severity; heavy seed falls near the tree
  ponderosa: { form: 'tree', maxHeight: 40, maxCrown: 6.5, crownRatio: 0.45, k: 0.0155, p: 1.5, lai: 3, shade: 0.15, lifespan: 600, maturity: 20,
    fecundity: 40, mast: 0.9, dispersal: { kernel: '2dt', mean: 20, shape: 1.5 }, germination: 0.03, litterBed: 0.2, moisture: -0.4,
    resist: 0.75, resistHeight: 12, snag: { halfFall: 9.5, shape: 2, refHeight: 26 } },
  // subalpine fir: a narrow spire, the most shade tolerant, slow, thin bark (dies in almost any fire)
  subalpine: { form: 'tree', maxHeight: 28, maxCrown: 2.8, crownRatio: 0.85, k: 0.0162, p: 2, lai: 7, shade: 0.85, lifespan: 250, maturity: 25,
    fecundity: 100, mast: 0.8, dispersal: { kernel: '2dt', mean: 25, shape: 1.5 }, germination: 0.025, litterBed: 0.5, sunStress: 0.6, moisture: 0.4,
    resist: 0.2, resistHeight: 20, snag: { halfFall: 12, shape: 2, refHeight: 18 } },   // half-fall assumed (no cited figure)
  // lodgepole pine: fast, intolerant; serotinous cones open in the fire and rain seed round the burned trees
  lodgepole: { form: 'tree', maxHeight: 28, maxCrown: 2.6, crownRatio: 0.4, k: 0.0185, p: 1.3, lai: 3.5, shade: 0.1, lifespan: 250, maturity: 8,
    fecundity: 25, mast: 0.5, dispersal: { kernel: 'exp', mean: 15 }, germination: 0.03, litterBed: 0.1,
    resist: 0.3, resistHeight: 15, serotiny: 0.6, serotinousSeeds: 400, snag: { halfFall: 10, shape: 2, refHeight: 18 } },
  // quaking aspen: top-killed by fire, suckers from the surviving roots; fast early, intolerant; deciduous
  aspen: { form: 'tree', deciduous: true, maxHeight: 20, maxCrown: 3, crownRatio: 0.5, k: 0.04, p: 1, lai: 3, shade: 0.05, lifespan: 120, maturity: 15,
    moisture: 0.5, resist: 0.2, resistHeight: 10, sucker: { reach: 15, density: 4, second: 0.3 }, snag: { halfFall: 6, shape: 1.6, refHeight: 12 } },   // half-fall assumed
  // snowbrush (a ceanothus): an evergreen shrub whose long-lived soil seed bank germinates after the fire's heat; fixes nitrogen
  snowbrush: { form: 'shrub', maxHeight: 2, maxCrown: 1.3, crownExp: 0.8, crownRatio: 1, k: 0.18, p: 2, lai: 3.5, shade: 0.1, lifespan: 40, maturity: 5,
    fecundity: 150, dispersal: { kernel: 'local' }, moisture: -0.2, resist: 0.1, resistHeight: 2,
    seedBank: 60, bankShare: 0.45, bankGermination: 0.25, bankBest: 0.7, bankDecay: 0.01, nfix: 0.5, bloom: [0.42, 0.52] },
  // fireweed: wind-borne seed lands everywhere and takes root on bare mineral soil and ash; rhizomes resprout; shaded out later
  fireweed: { form: 'herb', maxHeight: 1.5, lai: 2, shade: 0.1, moisture: 0.2, understory: 0.02, spread: 1.2, capacity: 0.8, stemDensity: 12, flush: 1.5,
    fecundity: 20000, dispersal: { kernel: 'wind', local: 0.05, retain: 0.3 }, background: 40, germination: 0.02, seedlingCover: 0.01, litterBed: 0.03,
    resprout: 0.6, compete: 0.8, bloom: [0.52, 0.70] },
  // lupine: a nitrogen fixer from the soil seed bank (hard seed, woken by heat), seed thrown a short way
  lupine: { form: 'herb', maxHeight: 0.6, lai: 1.5, shade: 0.2, moisture: -0.2, understory: 0.03, spread: 0.5, capacity: 0.35, stemDensity: 6, flush: 0.3,
    fecundity: 400, dispersal: { kernel: 'local' }, germination: 0.03, seedlingCover: 0.02, litterBed: 0.3, resprout: 0.2,
    seedBank: 30, bankGermination: 0.15, bankBest: 0.6, bankDecay: 0.03, nfix: 1, compete: 0.5, bloom: [0.42, 0.55] },
  // grasses and sedges: resprout from root crowns that survive low and moderate severity, and seed in
  grass: { form: 'herb', maxHeight: 0.5, lai: 1.5, shade: 0.6, moisture: 0.2, understory: 0.25, spread: 0.5, capacity: 0.6, stemDensity: 40, flush: 0.5,
    fecundity: 2000, dispersal: { kernel: 'wind', local: 0.5, retain: 0.5 }, background: 5, germination: 0.01, seedlingCover: 0.01, litterBed: 0.3,
    resprout: 0.9, compete: 1, bloom: [0.47, 0.56] },
  // morels: fruit in the spring after the fire (fewer the next) on burned ground, most where conifers died; each lives weeks
  morel: { form: 'fungus', maxHeight: 0.1, density: 0.4, second: 0.15, minSeverity: 0.25, fruit: [0.35, 0.42] },
};
export const SPECIES_ORDER = Object.keys(SUCCESSION_SPECIES);
export const SPECIES_PARAMS = Object.keys(BASE);
export const ORIGINS = ['seed', 'sucker', 'seedbank', 'survivor', 'resprout', 'fruit'];
const FORMS = ['tree', 'shrub', 'herb', 'fungus'];

// The species list: the defaults in order, overridden, then new species (each like an existing one) after them.
export function resolveSpecies(overrides = {}) {
  const out = SPECIES_ORDER.map(name => structuredClone({ name, ...BASE, ...SUCCESSION_SPECIES[name] }));
  const keys = new Set([...Object.keys(BASE), 'like']);
  for (const [name, o] of Object.entries(overrides ?? {})) {
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error(`species override '${name}' must be an object of parameters.`);
    for (const k of Object.keys(o)) if (!keys.has(k)) throw new Error(`species '${name}': unknown parameter '${k}' (parameters: ${[...keys].join(', ')}).`);
    let sp = out.find(s => s.name === name);
    if (!sp) {
      const like = o.like && out.find(s => s.name === o.like);
      if (!like) throw new Error(`species '${name}' is new: give like: one of ${out.map(s => s.name).join(', ')}.`);
      sp = { ...structuredClone(like), name };
      out.push(sp);
    }
    for (const [k, v] of Object.entries(o)) {
      if (k === 'like') continue;
      sp[k] = v && typeof v === 'object' && !Array.isArray(v) && sp[k] && typeof sp[k] === 'object' ? { ...sp[k], ...v } : structuredClone(v);
    }
  }
  out.forEach((s, i) => {
    s.index = i;
    if (!FORMS.includes(s.form)) throw new Error(`species '${s.name}': form must be one of ${FORMS.join(', ')}.`);
    for (const k of ['maxHeight', 'maxCrown', 'k', 'p', 'lai', 'lifespan']) if (!(Number.isFinite(s[k]) && s[k] > 0)) throw new Error(`species '${s.name}': ${k} must be a positive number.`);
    if (s.dispersal && !['exp', '2dt', 'local', 'wind'].includes(s.dispersal.kernel)) throw new Error(`species '${s.name}': dispersal kernel must be exp, 2dt, local or wind.`);
    if ((s.dispersal?.kernel === 'exp' || s.dispersal?.kernel === '2dt') && !(s.dispersal.mean > 0)) throw new Error(`species '${s.name}': a dispersal kernel needs a mean distance > 0.`);
    if (s.dispersal?.kernel === '2dt' && !((s.dispersal.shape ?? 1.5) > 0.5)) throw new Error(`species '${s.name}': a 2Dt kernel's shape must be above 0.5.`);
    if (s.snag && !(s.snag.halfFall > 0)) throw new Error(`species '${s.name}': snag.halfFall must be > 0.`);
  });
  return out;
}

// ------------------------------------------------------------------ the calendar
const frac = t => t - Math.floor(t);
const smooth = (a, b, x) => { const u = Math.min(Math.max((x - a) / (b - a), 0), 1); return u * u * (3 - 2 * u); };
const PHASES = [[0.30, 'greenup'], [0.42, 'flowering'], [0.65, 'seed'], [0.74, 'senescence'], [0.86, 'dormant']];
const herbGreen = c => (c < 0.30 || c >= 0.82 ? 0 : c < 0.42 ? smooth(0.30, 0.42, c) : c < 0.68 ? 1 : 1 - smooth(0.68, 0.82, c));
const leafOn = c => (c < 0.36 || c >= 0.82 ? 0 : c < 0.42 ? smooth(0.36, 0.42, c) : c < 0.76 ? 1 : 1 - smooth(0.76, 0.82, c));
const herbStand = c => (c < 0.30 ? 0.1 : c < 0.50 ? 0.1 + 0.9 * smooth(0.30, 0.50, c) : c < 0.78 ? 1 : c < 0.92 ? 1 - 0.65 * smooth(0.78, 0.92, c) : 0.35 - 0.25 * smooth(0.92, 1, c));
const bell = (c, w) => { if (!w) return 0; const len = ((w[1] - w[0]) % 1 + 1) % 1, u = ((c - w[0]) % 1 + 1) % 1; return u < len ? Math.sin(Math.PI * u / len) : 0; };

// The season at time t: calendar (0 = 1 January), phase, green (herbs' leaves 0..1), leaf (deciduous trees), autumn (colour).
export function season(t, fireSeason = 0.62) {
  const c = frac(fireSeason + t);
  let phase = 'dormant';
  for (const [from, name] of PHASES) if (c >= from) phase = name;
  return { calendar: c, phase, green: herbGreen(c), leaf: leafOn(c), autumn: c >= 0.68 && c < 0.84 ? Math.sin(Math.PI * (c - 0.68) / 0.16) : 0 };
}

// ------------------------------------------------------------------ small numerics
const RT1 = 1 - Math.exp(-4.64 * 0.95), RI1 = 2.24 * (1 - Math.exp(-1.136 * 0.92));
// JABOWA's growth response to light (Botkin et al. 1972), blended by tolerance and scaled to 1 in full light
export function lightResponse(L, tol) {
  const v = tol * (1 - Math.exp(-4.64 * (L - 0.05))) + (1 - tol) * 2.24 * (1 - Math.exp(-1.136 * (L - 0.08)));
  return v > 0 ? v / (tol * RT1 + (1 - tol) * RI1) : 0;
}
const heightOf = (sp, a) => sp.maxHeight * Math.pow(1 - Math.exp(-sp.k * Math.max(a, 0)), sp.p);
const ageOf = (sp, h) => -Math.log(1 - Math.pow(Math.min(h / sp.maxHeight, 0.995), 1 / sp.p)) / sp.k;
export const crownOf = (sp, h) => Math.max(0.02, sp.maxCrown * Math.pow(Math.max(h, 0) / sp.maxHeight, sp.crownExp));
function gammaFn(z) {   // Lanczos
  if (z < 0.5) return Math.PI / (Math.sin(Math.PI * z) * gammaFn(1 - z));
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  z -= 1; let x = c[0];
  for (let i = 1; i < 9; i++) x += c[i] / (z + i);
  const t = z + 7.5;
  return Math.sqrt(2 * Math.PI) * Math.pow(t, z + 0.5) * Math.exp(-t) * x;
}
// dispersal kernels by their mean distance: density (per m^2) at r, and the share of seed within R
export function kernelOf(d) {
  if (d.kernel === 'exp') { const a = d.mean / 2; return { pdf: r => Math.exp(-r / a) / (2 * Math.PI * a * a), cdf: R => 1 - (1 + R / a) * Math.exp(-R / a), radius: q => { let R = a; while (1 - (1 + R / a) * Math.exp(-R / a) < q) R *= 1.05; return R; } }; }
  const p = d.shape ?? 1.5, su = d.mean * gammaFn(p) / (gammaFn(1.5) * gammaFn(p - 0.5)), u = su * su;   // Clark et al. 1999
  return { pdf: r => p / (Math.PI * u) * Math.pow(1 + r * r / u, -(p + 1)), cdf: R => 1 - Math.pow(1 + R * R / u, -p), radius: q => Math.sqrt(u * (Math.pow(1 - q, -1 / p) - 1)) };
}
function normal(r) { const a = Math.max(r(), 1e-12), b = r(); return Math.sqrt(-2 * Math.log(a)) * Math.cos(2 * Math.PI * b); }
function poisson(lam, r) {
  if (!(lam > 0)) return 0;
  if (lam < 30) { const L = Math.exp(-lam); let k = 0, q = 1; do { k++; q *= r(); } while (q > L); return k - 1; }
  return Math.max(0, Math.round(lam + Math.sqrt(lam) * normal(r)));
}
function binomial(n, q, r) {   // survivors of n, each with probability q
  if (n <= 0 || q <= 0) return 0;
  if (q >= 1) return n;
  if (n <= 40) { let k = 0; for (let i = 0; i < n; i++) if (r() < q) k++; return k; }
  return Math.min(n, Math.max(0, Math.round(n * q + Math.sqrt(n * q * (1 - q)) * normal(r))));
}
// radix-2 FFT in place (n a power of two; tw: cos and sin of -2 pi k / n), and in 2D on an M x M grid
function twiddles(n) { const t = new Float64Array(n); for (let k = 0; k < n / 2; k++) { t[2 * k] = Math.cos(-2 * Math.PI * k / n); t[2 * k + 1] = Math.sin(-2 * Math.PI * k / n); } return t; }
function fft(re, im, n, inv, tw) {
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1, stride = n / len, sg = inv ? -1 : 1;
    for (let k = 0; k < half; k++) {
      const wr = tw[2 * k * stride], wi = sg * tw[2 * k * stride + 1];
      for (let i = k; i < n; i += len) {
        const b = i + half, tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
        re[b] = re[i] - tr; im[b] = im[i] - ti; re[i] += tr; im[i] += ti;
      }
    }
  }
  if (inv) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}
function fft2(re, im, M, inv, tr, ti, tw) {
  for (let r = 0; r < M; r++) fft(re.subarray(r * M, r * M + M), im.subarray(r * M, r * M + M), M, inv, tw);
  for (let c = 0; c < M; c++) {
    for (let r = 0; r < M; r++) { tr[r] = re[r * M + c]; ti[r] = im[r * M + c]; }
    fft(tr, ti, M, inv, tw);
    for (let r = 0; r < M; r++) { re[r * M + c] = tr[r]; im[r * M + c] = ti[r]; }
  }
}

// height layers of the canopy (m): leaf area and crown space are kept per layer
const EDGE = [0, 0.25, 0.5, 1, 2, 4, 8, 16, 32, 64], NB = 9;
const binOf = h => (h < 2 ? (h < 0.5 ? (h < 0.25 ? 0 : 1) : h < 1 ? 2 : 3) : h < 16 ? (h < 4 ? 4 : h < 8 ? 5 : 6) : h < 32 ? 7 : 8);
const KEXT = 0.4;          // light extinction per unit of leaf area (Beer-Lambert; conifer foliage is clumped)
const W0 = 0.35;           // wetness where moisture preferences are neutral
const FLUSH_TAU = 4;       // years: the ash's nutrient flush fades
const BARE_TAU = 3;        // years: bare mineral soil is covered by litter
const SNAG_MIN = 4;        // m: dead trees shorter than this leave no snag
const HERB_MIN = 0.03;     // a herb clump lives while it covers at least this share of its ground
const PACKING = 1.3;       // crowns ending in one layer may need this much more ground than there is (they interlock)
const SUPPRESSED = 0.25;   // growing at under this share of potential: suppressed

// ------------------------------------------------------------------ the model
export function createSuccession(o) {
  const nx = o.nx | 0, nz = o.nz | 0, dx = +o.dx, [x0, z0] = o.origin ?? [0, 0];
  if (!(nx > 0 && nz > 0 && dx > 0)) throw new Error('succession needs nx, nz > 0 and dx > 0.');
  const N = nx * nz, sev = o.severity;
  if (!sev || sev.length !== N) throw new Error(`succession needs severity: ${N} values (nx * nz), one per cell.`);
  for (const [name, a] of [['height', o.height], ['wetness', o.wetness]]) if (a && a.length !== N) throw new Error(`${name} must have ${N} values (nx * nz).`);
  const species = resolveSpecies(o.species), NS = species.length, seed = (o.seed ?? 0) | 0;
  const count = o.mem ? (values, what) => o.mem.reserve(values, what) : () => {};
  const maxPlants = Math.floor(o.maxPlants ?? 60000), fireSeason = o.fireSeason ?? 0.62, edges = o.edges ?? 'none', wind = o.wind ?? [0, 0];
  if (!(maxPlants >= 100)) throw new Error('maxPlants must be at least 100.');
  if (!(fireSeason >= 0.58 && fireSeason <= 0.9)) throw new Error('fireSeason must be between 0.58 (late July) and 0.9 (late November): the fire comes after the growing season.');
  const P = Math.max(o.cell ?? 2, dx), W = nx * dx, D = nz * dx;
  const npx = Math.max(1, Math.ceil(W / P - 1e-9)), npz = Math.max(1, Math.ceil(D / P - 1e-9)), NP = npx * npz;
  const sOf = c => frac(c - fireSeason);                    // the share of a year after the fire's date at which calendar c comes
  const SPRING = sOf(0.35), GROW0 = sOf(0.33), GROW1 = sOf(0.58), SEEDFALL = sOf(0.70);
  const growShape = f => smooth(GROW0, GROW1, f);
  const woody = species.filter(s => s.form === 'tree' || s.form === 'shrub'), herbs = species.filter(s => s.form === 'herb'), fungi = species.filter(s => s.form === 'fungus');
  const NH = herbs.length, herbIdx = new Int32Array(NS).fill(-1); herbs.forEach((s, k) => { herbIdx[s.index] = k; });
  const R = (Y, purpose) => rng(Math.floor(hash01(seed, Y, purpose) * 4294967296));

  // the environment on the model's grid: mean severity and wetness of the cells in each patch
  const pSev = new Float32Array(NP), pWet = new Float32Array(NP), pArea = new Float32Array(NP), pRegion = new Uint8Array(NP);   // region: 0 unburned, 1 burned, 2 severe
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
    const p = Math.min(npz - 1, Math.floor((k + 0.5) * dx / P)) * npx + Math.min(npx - 1, Math.floor((i + 0.5) * dx / P)), c = k * nx + i;
    const s = Math.min(Math.max(+sev[c], 0), 1);
    if (!Number.isFinite(+sev[c])) throw new Error(`severity is ${sev[c]} at cell ${c}.`);
    pSev[p] += s; pWet[p] += o.wetness ? Math.min(Math.max(+o.wetness[c], 0), 1) : W0; pArea[p] += dx * dx;
  }
  for (let p = 0; p < NP; p++) {
    const n = pArea[p] / (dx * dx);
    if (n > 0) { pSev[p] /= n; pWet[p] /= n; }
    pRegion[p] = pSev[p] >= 0.7 ? 2 : pSev[p] >= 0.1 ? 1 : 0;
  }
  const cellAt = (x, z) => Math.min(nz - 1, Math.max(0, Math.floor((z - z0) / dx))) * nx + Math.min(nx - 1, Math.max(0, Math.floor((x - x0) / dx)));
  const patchAt = (x, z) => Math.min(npz - 1, Math.max(0, Math.floor((z - z0) / P))) * npx + Math.min(npx - 1, Math.max(0, Math.floor((x - x0) / P)));
  const regionArea = [0, 0, 0]; for (let p = 0; p < NP; p++) regionArea[pRegion[p]] += pArea[p];
  const moistOf = (sp, w) => Math.exp(2 * sp.moisture * (w - W0));
  // per species and patch: moisture's effect on establishment and on growth; the light response as a table
  const moist = new Float32Array(NS * NP), siteF = new Float32Array(NS * NP);
  for (const sp of species) for (let p = 0; p < NP; p++) { moist[sp.index * NP + p] = moistOf(sp, pWet[p]); siteF[sp.index * NP + p] = Math.min(1.5, Math.max(0.3, 1 + sp.moisture * (pWet[p] - W0))); }
  const LR = species.map(sp => { const t = new Float32Array(1026); for (let i = 0; i <= 1025; i++) t[i] = lightResponse(Math.min(i / 1024, 1), sp.shade); return t; });
  const lr = (si, L) => { const x = L * 1024, i = x | 0; if (i >= 1024) return LR[si][1024]; const t = LR[si]; return t[i] + (t[i + 1] - t[i]) * (x - i); };

  // herb clumps: a coarser grid so that every herb, plus morels, fits in a third of the budget
  let q = 1;
  const clumpsFor = q => Math.ceil(npx / q) * Math.ceil(npz / q);
  while ((NH + fungi.length) * clumpsFor(q) > 0.35 * maxPlants && q < Math.max(npx, npz)) q++;
  const ncx = Math.ceil(npx / q), ncz = Math.ceil(npz / q), NCL = ncx * ncz, clumpOf = new Int32Array(NP), clArea = new Float32Array(NCL), clSev = new Float32Array(NCL);
  for (let p = 0; p < NP; p++) { const c = Math.floor(Math.floor(p / npx) / q) * ncx + Math.floor((p % npx) / q); clumpOf[p] = c; clArea[c] += pArea[p]; clSev[c] += pSev[p] * pArea[p]; }
  for (let c = 0; c < NCL; c++) clSev[c] /= Math.max(clArea[c], 1e-9);
  const herbMax = (NH + fungi.length) * NCL, woodyCap = maxPlants - herbMax;
  // seedlings' sites: patches, or blocks of them when the budget is small (each site holds up to two records a species)
  let qw = 1;
  while (2 * Math.ceil(npx / qw) * Math.ceil(npz / qw) > woodyCap && qw < Math.max(npx, npz)) qw++;
  const nwx = Math.ceil(npx / qw), NW = nwx * Math.ceil(npz / qw), siteOf = new Int32Array(NP), SITE = qw * P;
  for (let p = 0; p < NP; p++) siteOf[p] = Math.floor(Math.floor(p / npx) / qw) * nwx + Math.floor((p % npx) / qw);
  // crown space is counted in stand cells of about 8 m
  const sq = Math.max(1, Math.round(8 / P)), nsx = Math.ceil(npx / sq), nsz = Math.ceil(npz / sq), standOf = new Int32Array(NP), standArea = new Float32Array(nsx * nsz);
  for (let p = 0; p < NP; p++) { const c = Math.floor(Math.floor(p / npx) / sq) * nsx + Math.floor((p % npx) / sq); standOf[p] = c; standArea[c] += pArea[p]; }

  // ---- seed rain: crops on a coarse grid, spread by each kernel with an FFT
  const SC = Math.max(4, 2 * P, Math.max(W, D) / 100), gx = Math.ceil(W / SC), gz = Math.ceil(D / SC), GN = Math.max(gx, gz);
  const flying = woody.filter(s => s.dispersal && (s.dispersal.kernel === 'exp' || s.dispersal.kernel === '2dt'));
  let M = 8, Kc = 1;
  if (flying.length) {
    Kc = Math.max(...flying.map(s => Math.ceil(kernelOf(s.dispersal).radius(0.975) / SC)));
    while (M < GN + 2 * Kc && M < 256) M *= 2;
    M = Math.max(M, 8);
  }
  const Rtrunc = Math.max(1, Math.floor((M - GN) / 2)) * SC, TW = twiddles(M);
  const spectra = new Map();
  for (const s of flying) {
    const ker = kernelOf(s.dispersal), re = new Float64Array(M * M), im = new Float64Array(M * M);
    let sum = 0;
    for (let j = 0; j < M; j++) for (let i = 0; i < M; i++) {
      const cx = Math.min(i, M - i), cz = Math.min(j, M - j);
      if (Math.hypot(cx, cz) * SC > Rtrunc + SC) continue;
      const sub = cx <= 2 && cz <= 2 ? 8 : 2;
      let m = 0;
      for (let a = 0; a < sub; a++) for (let b = 0; b < sub; b++) {
        const r = Math.hypot((cx - 0.5 + (a + 0.5) / sub) * SC, (cz - 0.5 + (b + 0.5) / sub) * SC);
        if (r <= Rtrunc) m += ker.pdf(r);
      }
      re[j * M + i] = m * SC * SC / (sub * sub); sum += re[j * M + i];
    }
    const want = ker.cdf(Rtrunc);
    if (sum > 0) for (let k = 0; k < M * M; k++) re[k] *= want / sum; else re[0] = want;
    fft2(re, im, M, false, new Float64Array(M), new Float64Array(M), TW);
    spectra.set(s.index, re);
  }
  const fre = new Float64Array(M * M), fim = new Float64Array(M * M), ore = new Float64Array(M * M), oim = new Float64Array(M * M), t1 = new Float64Array(M), t2 = new Float64Array(M);
  const padIndex = (i, n) => (i < n ? i : edges === 'continue' ? (i < n + (M - n) / 2 ? n - 1 : 0) : -1);
  // seeds (per seed cell) -> seed rain (seeds per m^2) on the seed grid, two species per complex transform
  function spreadSeeds(srcA, sA, srcB, sB) {
    fre.fill(0); fim.fill(0);
    for (let j = 0; j < M; j++) {
      const jj = padIndex(j, gz); if (jj < 0) continue;
      for (let i = 0; i < M; i++) { const ii = padIndex(i, gx); if (ii < 0) continue; fre[j * M + i] = srcA[jj * gx + ii]; if (srcB) fim[j * M + i] = srcB[jj * gx + ii]; }
    }
    fft2(fre, fim, M, false, t1, t2, TW);
    const KA = spectra.get(sA), KB = srcB ? spectra.get(sB) : null;
    for (let v = 0; v < M; v++) for (let u = 0; u < M; u++) {
      const k = v * M + u, mk = ((M - v) % M) * M + ((M - u) % M), zr = fre[k], zi = fim[k], wr = fre[mk], wi = fim[mk];
      const ka = KA[k], kb = KB ? KB[k] : 0;
      ore[k] = ka * (zr + wr) / 2 + kb * (zr - wr) / 2;
      oim[k] = ka * (zi - wi) / 2 + kb * (zi + wi) / 2;
    }
    fft2(ore, oim, M, true, t1, t2, TW);
    const a = new Float32Array(gx * gz), b = srcB ? new Float32Array(gx * gz) : null, inv = 1 / (SC * SC);
    for (let j = 0; j < gz; j++) for (let i = 0; i < gx; i++) { a[j * gx + i] = Math.max(0, ore[j * M + i]) * inv; if (b) b[j * gx + i] = Math.max(0, oim[j * M + i]) * inv; }
    return [a, b];
  }
  const seedCellAt = (x, z) => Math.min(gz - 1, Math.max(0, Math.floor((z - z0) / SC))) * gx + Math.min(gx - 1, Math.max(0, Math.floor((x - x0) / SC)));
  function rainAt(grid, x, z) {   // bilinear between seed-cell centres
    const fx = Math.min(Math.max((x - x0) / SC - 0.5, 0), gx - 1), fz = Math.min(Math.max((z - z0) / SC - 0.5, 0), gz - 1);
    const i0 = Math.min(Math.floor(fx), Math.max(gx - 2, 0)), k0 = Math.min(Math.floor(fz), Math.max(gz - 2, 0)), i1 = Math.min(i0 + 1, gx - 1), k1 = Math.min(k0 + 1, gz - 1), tx = fx - i0, tz = fz - k0;
    return (grid[k0 * gx + i0] * (1 - tx) + grid[k0 * gx + i1] * tx) * (1 - tz) + (grid[k1 * gx + i0] * (1 - tx) + grid[k1 * gx + i1] * tx) * tz;
  }

  // ---- woody records (struct of arrays): counted as they are made, thirteen and a half values a record in typed arrays (new
  // ones each time they double) and its track's own plain array, some eleven
  let cap = 4096, n = 0;
  count(13.5 * cap + 11 * cap, "the woody plants' records");
  let Rsp = new Uint8Array(cap), Rorg = new Uint8Array(cap), Rx = new Float32Array(cap), Rz = new Float32Array(cap), Rborn = new Float32Array(cap), Rdied = new Float32Array(cap),
    Rcount = new Float32Array(cap), Rage = new Float64Array(cap), Rh = new Float32Array(cap), Rvig = new Float32Array(cap), Rown = new Float32Array(cap), Rscorch = new Float32Array(cap),
    Rfrom = new Int32Array(cap), Rpatch = new Int32Array(cap);
  const Rtrack = [];
  function grow() {
    count(13.5 * 2 * cap + 11 * cap, `the woody plants' records (${2 * cap} of them)`);
    cap *= 2;
    const g = (a, C) => { const b = new C(cap); b.set(a); return b; };
    Rsp = g(Rsp, Uint8Array); Rorg = g(Rorg, Uint8Array); Rx = g(Rx, Float32Array); Rz = g(Rz, Float32Array); Rborn = g(Rborn, Float32Array); Rdied = g(Rdied, Float32Array);
    Rcount = g(Rcount, Float32Array); Rage = g(Rage, Float64Array); Rh = g(Rh, Float32Array); Rvig = g(Rvig, Float32Array); Rown = g(Rown, Float32Array); Rscorch = g(Rscorch, Float32Array);
    Rfrom = g(Rfrom, Int32Array); Rpatch = g(Rpatch, Int32Array);
  }
  function addRecord(sp, x, z, born, count, origin, h, age, from) {
    if (n === cap) grow();
    const i = n++;
    Rsp[i] = sp; Rorg[i] = origin; Rx[i] = x; Rz[i] = z; Rborn[i] = born; Rdied[i] = Infinity; Rcount[i] = count; Rage[i] = age; Rh[i] = h; Rvig[i] = 1; Rown[i] = 0; Rscorch[i] = 0;
    Rfrom[i] = from; Rpatch[i] = patchAt(x, z); Rtrack.push([]);
    return i;
  }
  let live = [];

  // ---- grids
  const lai = new Float32Array(NP * NB), laiB = new Float32Array(NP * NB), tmpB = new Float32Array(NP * NB), cum = new Float32Array(NP * (NB + 1)), occ = new Float32Array(NP * NB);
  const spCov = new Float32Array(NS * NP), canopy = new Float32Array(NP), standOcc = new Float32Array(nsx * nsz * NB);
  const herbC = Array.from({ length: NH }, () => new Float32Array(NP)), herbH = Array.from({ length: NH }, () => new Float32Array(NP)), herbV = Array.from({ length: NH }, () => new Float32Array(NP));
  const herbProd = Array.from({ length: NH }, () => new Float32Array(NP));
  const bank = new Map(), bare = new Float32Array(NP), nitro = new Float32Array(NP);
  for (const s of species) if (s.seedBank > 0) bank.set(s.index, new Float32Array(NP));
  let seedSrc = new Map(), seedSrcNext2 = new Map(), rain = new Map();   // species -> grid
  const fireRoots = [];   // burned aspen: [x, z, reach, density, second, species]
  const killedCrown = new Float32Array(NCL);
  const herbHist = [];    // per year: Float32Array(NH * NCL * 3) cover, height, vigor by clump
  const morels = [];      // { sp, x, z, born, died, count, clump }
  const snags = [];
  const hist = { all: species.map(() => []), burned: species.map(() => []), severe: species.map(() => []), unburned: species.map(() => []) };
  const canopyHist = { all: [], burned: [], severe: [], unburned: [] };
  const yearly = [];      // per year: { sprout: [[plants, stems]...], die: [...], seed: [...] } for woody species
  const woodyAtSpring = [];   // per year: the woody records alive from its spring on (a getter while the year runs)
  let maxLive = 0;
  const stats = { get maxLive() { build(); return maxLive; }, woodyCap, herbMax, budget: maxPlants, skipped: 0, clump: q * P, cell: P, site: SITE, seedCell: SC, fft: M };
  let year = 0;

  // ---- noise for patchiness (seed banks, the understory)
  const n01 = (x, z, k) => 0.5 + 0.5 * Math.max(-1, Math.min(1, 1.6 * fbm3(x / 25, z / 25, k * 3.7 + 0.5, { seed, octaves: 3 })));
  const pcx = p => x0 + ((p % npx) + 0.5) * P, pcz = p => z0 + (Math.floor(p / npx) + 0.5) * P;

  // ---- stamping crowns on the grid
  let sIdx = new Int32Array(256), sW = new Float64Array(256);
  function stamp(x, z, rf) {   // fills sIdx/sW with the patches a disk of radius rf (m) covers, weights in patch areas summing to its area
    const cx = (x - x0) / P, cz = (z - z0) / P, r = rf / P;
    if (r < 0.5) { sIdx[0] = Math.min(npz - 1, Math.max(0, Math.floor(cz))) * npx + Math.min(npx - 1, Math.max(0, Math.floor(cx))); sW[0] = Math.PI * r * r; return 1; }
    const i0 = Math.floor(cx - r - 0.5), i1 = Math.floor(cx + r + 0.5), k0 = Math.floor(cz - r - 0.5), k1 = Math.floor(cz + r + 0.5);
    let m = 0, sum = 0;
    for (let k = k0; k <= k1; k++) for (let i = i0; i <= i1; i++) {
      const w = r + 0.5 - Math.hypot(i + 0.5 - cx, k + 0.5 - cz);
      if (w <= 0) continue;
      const ww = w > 1 ? 1 : w;
      sum += ww;
      if (i < 0 || k < 0 || i >= npx || k >= npz) continue;
      if (m === sIdx.length) { const a = new Int32Array(m * 2); a.set(sIdx); sIdx = a; const b = new Float64Array(m * 2); b.set(sW); sW = b; }
      sIdx[m] = k * npx + i; sW[m++] = ww;
    }
    const f = Math.PI * r * r / sum;
    for (let j = 0; j < m; j++) sW[j] *= f;
    return m;
  }
  const footprint = i => { const sp = species[Rsp[i]], R0 = crownOf(sp, Rh[i]); return Rcount[i] > 1 ? Math.sqrt(Rcount[i]) * R0 : R0; };
  const crownBins = new Float64Array(NB);
  // leaf area, crown space and cover of every live woody record, then blurred (light comes in at an angle)
  function raster() {
    lai.fill(0); occ.fill(0); spCov.fill(0); canopy.fill(0);
    for (const i of live) {
      const sp = species[Rsp[i]], h = Math.max(Rh[i], 0.02), base = h * (1 - sp.crownRatio), len = Math.max(h - base, 1e-3), top = binOf(h);
      crownBins.fill(0);
      for (let b = binOf(base); b <= top; b++) crownBins[b] = Math.max(0, Math.min(h, EDGE[b + 1]) - Math.max(base, EDGE[b])) / len;
      const m = stamp(Rx[i], Rz[i], footprint(i)), c0 = Rpatch[i], cx0 = c0 % npx, cz0 = Math.floor(c0 / npx);
      let own = 0;
      for (let j = 0; j < m; j++) {
        const p = sIdx[j], w = sW[j];
        for (let b = binOf(base); b <= top; b++) lai[p * NB + b] += sp.lai * w * crownBins[b];
        occ[p * NB + top] += w;
        spCov[Rsp[i] * NP + p] += w;
        if (sp.form === 'tree' && h >= 5) canopy[p] += w;
        const ax = Math.abs(p % npx - cx0), az = Math.abs(Math.floor(p / npx) - cz0);
        if (ax <= 1 && az <= 1) own += (ax ? 1 : 2) * (az ? 1 : 2) / 16 * w;
      }
      Rown[i] = sp.lai * own * crownBins[top];
    }
    // blur [1 2 1] / 4 along x then z (edges clamped)
    for (let k = 0; k < npz; k++) for (let i = 0; i < npx; i++) {
      const p = k * npx + i, a = k * npx + Math.max(i - 1, 0), c = k * npx + Math.min(i + 1, npx - 1);
      for (let b = 0; b < NB; b++) tmpB[p * NB + b] = 0.25 * lai[a * NB + b] + 0.5 * lai[p * NB + b] + 0.25 * lai[c * NB + b];
    }
    for (let k = 0; k < npz; k++) for (let i = 0; i < npx; i++) {
      const p = k * npx + i, a = Math.max(k - 1, 0) * npx + i, c = Math.min(k + 1, npz - 1) * npx + i;
      let acc = 0;
      for (let b = NB - 1; b >= 0; b--) { const v = 0.25 * tmpB[a * NB + b] + 0.5 * tmpB[p * NB + b] + 0.25 * tmpB[c * NB + b]; laiB[p * NB + b] = v; cum[p * (NB + 1) + b + 1] = acc; acc += v; }
      cum[p * (NB + 1)] = acc;
    }
    standOcc.fill(0);
    for (let p = 0; p < NP; p++) { const s = standOf[p]; for (let b = 0; b < NB; b++) standOcc[s * NB + b] += occ[p * NB + b] * pArea[p]; }
    for (let s = 0; s < nsx * nsz; s++) for (let b = 0; b < NB; b++) standOcc[s * NB + b] /= Math.max(standArea[s], 1e-9);
  }
  function woodyLaiAbove(p, h, own = 0) {
    const b = binOf(h), lo = EDGE[b], hi = EDGE[b + 1], part = Math.min(Math.max((hi - h) / (hi - lo), 0), 1);
    return cum[p * (NB + 1) + b + 1] + Math.max(0, laiB[p * NB + b] - own) * part;
  }
  function herbLaiAbove(p, h) {
    let a = 0;
    for (let k = 0; k < NH; k++) { const hh = herbH[k][p]; if (hh > h && herbC[k][p] > 0) a += herbC[k][p] * herbs[k].lai * (hh - h) / hh; }
    return a;
  }
  const occLowA = new Float32Array(NP), herbTotA = new Float32Array(NP), freeA = new Float32Array(NP), LgA = new Float32Array(NP);
  const lowOcc = p => { let s = 0; for (let b = 0; b < 4; b++) s += occ[p * NB + b]; return Math.min(1, s); };
  const herbCover = p => { let s = 0; for (let k = 0; k < NH; k++) s += herbC[k][p]; return s; };

  // ---- the fire (t = 0)
  const before = o.before ?? [];
  const byName = new Map(species.map(s => [s.name, s]));
  const scorchYears = 3;
  for (let i = 0; i < NP; i++) bare[i] = Math.min(1, Math.max(0, (pSev[i] - 0.15) / 0.7));
  for (const [si, b] of bank) { const sp = species[si]; for (let p = 0; p < NP; p++) { const v = n01(pcx(p), pcz(p), si + 11); b[p] = v > 1 - sp.bankShare ? sp.seedBank * (0.5 + v) : 0; } }
  const herb0 = herbs.map(() => new Float32Array(NP));   // above ground at t = 0
  herbs.forEach((sp, k) => {
    for (let p = 0; p < NP; p++) {
      const c0 = sp.understory * (0.3 + 1.4 * n01(pcx(p), pcz(p), sp.index + 1)), s = pSev[p], burnt = Math.min(1, s * 4);
      herb0[k][p] = c0 * (1 - burnt);
      herbC[k][p] = c0 * (1 - burnt) + c0 * burnt * sp.resprout * (1 - s) * (1 - s);
      herbH[k][p] = sp.maxHeight * 0.6; herbV[k][p] = 0.6;
      herbProd[k][p] = sp.fecundity * herb0[k][p] * 0.5 * pArea[p];   // the unburned understory's seed of the fire's summer
    }
  });
  const fireSeeds = new Map(), fireSeeds2 = new Map(), serotinous = new Float64Array(NS);
  const addSeeds = (map, si, x, z, v) => { if (!map.has(si)) map.set(si, new Float32Array(gx * gz)); map.get(si)[seedCellAt(x, z)] += v; };
  function makeSnag(si, x, z, h, died, cause, plant, r) {
    const sp = species[si];
    if (!sp.snag || h < SNAG_MIN) return;
    const kk = sp.snag.shape ?? 2, half = sp.snag.halfFall * Math.min(1.6, Math.max(0.5, Math.pow(h / (sp.snag.refHeight ?? 20), 0.4))), lam = half / Math.pow(Math.LN2, 1 / kk);
    let fall;
    if (cause === 'before') {   // dead an unknown while already: fall from the time still to run, given it has stood that long
      const a = r() * sp.snag.halfFall;
      fall = lam * Math.pow(Math.pow(a / lam, kk) - Math.log(Math.max(r(), 1e-12)), 1 / kk) - a;
      died = -a;
    } else fall = lam * Math.pow(-Math.log(Math.max(r(), 1e-12)), 1 / kk);
    // the direction: random, leaning downhill and downwind
    const th = r() * 2 * Math.PI;
    let vx = Math.cos(th), vz = Math.sin(th);
    if (o.height) {
      const i = Math.min(nx - 2, Math.max(1, Math.floor((x - x0) / dx))), k = Math.min(nz - 2, Math.max(1, Math.floor((z - z0) / dx)));
      if (nx > 2 && nz > 2) {
        const gxv = (o.height[k * nx + i + 1] - o.height[k * nx + i - 1]) / (2 * dx), gzv = (o.height[(k + 1) * nx + i] - o.height[(k - 1) * nx + i]) / (2 * dx), g = Math.hypot(gxv, gzv);
        if (g > 1e-6) { const b = 1.2 * Math.min(1, g / 0.3); vx -= b * gxv / g; vz -= b * gzv / g; }
      }
    }
    vx += wind[0]; vz += wind[1];
    count(52, 'the snags (plain objects, some fifty values each)');
    snags.push({ x, z, species: sp.name, height: h, died: died, fall: Math.max(died, 0) + Math.max(fall, 0.05), direction: Math.atan2(vz, vx), cause, plant });
  }
  {
    const r = R(0, 1);
    before.forEach((t, k) => {
      const sp = byName.get(t.species);
      if (!sp) throw new Error(`before[${k}]: unknown species '${t.species}' (species: ${species.map(s => s.name).join(', ')}).`);
      if (sp.form !== 'tree' && sp.form !== 'shrub') throw new Error(`before[${k}]: '${sp.name}' is a ${sp.form}; the stand before the fire is trees and shrubs.`);
      if (!(Number.isFinite(t.x) && Number.isFinite(t.z) && t.height > 0)) throw new Error(`before[${k}]: needs finite x, z and a height > 0.`);
      if (t.x < x0 || t.x > x0 + W || t.z < z0 || t.z > z0 + D) throw new Error(`before[${k}] at (${t.x}, ${t.z}) is outside the ground (x ${x0}..${x0 + W}, z ${z0}..${z0 + D}).`);
      const h = Math.min(t.height, sp.maxHeight * 0.995), s = Math.min(Math.max(+sev[cellAt(t.x, t.z)], 0), 1);
      if (t.alive === false || t.alive === 0) { makeSnag(sp.index, t.x, t.z, t.height, 0, 'before', -1, r); return; }
      const rr = sp.resist * Math.min(1, 0.35 + 0.65 * h / sp.resistHeight), pd = smooth(Math.min(rr, 0.75) - 0.2, Math.min(rr, 0.75) + 0.2, s);
      const u = hash01(seed, k, 77);
      const crown = Math.PI * crownOf(sp, h) ** 2;
      if (u < pd) {   // burned
        makeSnag(sp.index, t.x, t.z, t.height, 0, 'fire', -1, r);
        if (sp.sucker) fireRoots.push([t.x, t.z, sp.sucker.reach * Math.min(1, 0.4 + 0.6 * h / sp.resistHeight), sp.sucker.density, sp.sucker.second ?? 0, sp.index, s]);
        if (sp.serotiny > 0 && sp.serotinousSeeds > 0 && h >= 2) { const v = sp.serotinousSeeds * sp.serotiny * crown; addSeeds(fireSeeds, sp.index, t.x, t.z, v * 0.85); addSeeds(fireSeeds2, sp.index, t.x, t.z, v * 0.15); serotinous[sp.index] += v; }
        if (sp.form === 'tree') killedCrown[clumpOf[patchAt(t.x, t.z)]] += crown;
      } else {        // survived, scorched
        const a = ageOf(sp, h), i = addRecord(sp.index, t.x, t.z, -a, 1, 3, h, a, 0);
        Rscorch[i] = s;
      }
    });
    live = Array.from({ length: n }, (_, i) => i);
    woodyAtSpring[0] = n;
    if (n > woodyCap) throw new Error(`${n} trees survive the fire but the budget leaves room for ${woodyCap} trees and shrubs (maxPlants ${maxPlants}, ${herbMax} kept for herbs).`);
    for (const i of live) Rtrack[i].push(Rh[i], 1, 1);
    // the survivors' crop of the fire's year, and the serotinous release
    for (const i of live) {
      const sp = species[Rsp[i]];
      if (sp.fecundity > 0 && spectra.has(sp.index) && Rage[i] >= sp.maturity) addSeeds(fireSeeds, sp.index, Rx[i], Rz[i], sp.fecundity * Math.PI * crownOf(sp, Rh[i]) ** 2 * (1 - Rscorch[i]));
    }
    seedSrc = fireSeeds; seedSrcNext2 = fireSeeds2;
    raster();
    recordYear(0, herb0);
  }

  function recordYear(Y, herbNow) {
    // cover by region: woody crowns per patch (capped at full), herbs' cover
    for (const key of ['all', 'burned', 'severe', 'unburned']) for (let si = 0; si < NS; si++) hist[key][si][Y] = 0;
    const acc = [new Float64Array(NS), new Float64Array(NS), new Float64Array(NS)], can = [0, 0, 0];
    for (let p = 0; p < NP; p++) {
      const r = pRegion[p], a = pArea[p];
      for (let si = 0; si < NS; si++) {
        const h = herbIdx[si];
        const v = h >= 0 ? herbNow[h][p] : Math.min(1, spCov[si * NP + p]);
        acc[r][si] += v * a;
      }
      can[r] += Math.min(1, canopy[p]) * a;
    }
    const tot = regionArea[0] + regionArea[1] + regionArea[2], burnA = regionArea[1] + regionArea[2];
    for (let si = 0; si < NS; si++) {
      hist.all[si][Y] = (acc[0][si] + acc[1][si] + acc[2][si]) / tot;
      hist.unburned[si][Y] = regionArea[0] ? acc[0][si] / regionArea[0] : 0;
      hist.burned[si][Y] = burnA ? (acc[1][si] + acc[2][si]) / burnA : 0;
      hist.severe[si][Y] = regionArea[2] ? acc[2][si] / regionArea[2] : 0;
    }
    canopyHist.all[Y] = (can[0] + can[1] + can[2]) / tot; canopyHist.unburned[Y] = regionArea[0] ? can[0] / regionArea[0] : 0;
    canopyHist.burned[Y] = burnA ? (can[1] + can[2]) / burnA : 0; canopyHist.severe[Y] = regionArea[2] ? can[2] / regionArea[2] : 0;
    // herb clumps
    const snap = new Float32Array(NH * NCL * 3), wsum = new Float32Array(NCL);
    for (let p = 0; p < NP; p++) wsum[clumpOf[p]] += pArea[p];
    for (let k = 0; k < NH; k++) for (let p = 0; p < NP; p++) {
      const c = clumpOf[p], a = pArea[p] / wsum[c], j = (k * NCL + c) * 3;
      snap[j] += herbNow[k][p] * a; snap[j + 1] += herbH[k][p] * a; snap[j + 2] += herbV[k][p] * a;
    }
    herbHist[Y] = snap;
  }

  // ---- one year: spring establishment, growth, death, herbs, seed, the canopy for next year
  function step() {
    const Y = ++year, t0 = Y - 1, ev = { sprout: species.map(() => [0, 0]), die: species.map(() => [0, 0]), seed: species.map(() => 0) };
    yearly[Y] = ev;
    // seed rain this spring: last year's crops through the kernels
    rain = new Map();
    const srcList = [...seedSrc.entries()].filter(([, g]) => g.some(v => v > 0));
    for (let k = 0; k < srcList.length; k += 2) {
      const [a, ga] = srcList[k], [b, gb] = srcList[k + 1] ?? [-1, null];
      const [ra, rb] = spreadSeeds(ga, a, gb, b);
      rain.set(a, ra); if (rb) rain.set(b, rb);
    }
    seedSrc = seedSrcNext2; seedSrcNext2 = new Map();
    // the youngest record of each species in each patch (seedlings join it), and how many there are
    const young = new Int32Array(NW * NS).fill(-1), perSite = new Uint8Array(NW * NS);
    for (const i of live) { const k = siteOf[Rpatch[i]] * NS + Rsp[i]; perSite[k] = Math.min(255, perSite[k] + 1); if (young[k] < 0 || Rborn[i] > Rborn[young[k]]) young[k] = i; }
    let liveN = live.length;
    const spring = t0 + SPRING, r = R(Y, 2);
    const isYoung = y => y >= 0 && (Rh[y] < 1.3 || spring - Rborn[y] < 5);
    // seedlings join the young cohort of their kind in their site, or start one
    const recruit = (si, p, cnt, origin) => {
      if (cnt <= 0) return;
      const k = siteOf[p] * NS + si, y = young[k];
      ev.sprout[si][1] += cnt;
      if (isYoung(y)) { Rcount[y] += cnt; return; }
      if (liveN < woodyCap && perSite[k] < 2) {
        const px = p % npx, pz = Math.floor(p / npx);
        const x = Math.min(x0 + W - 1e-3, x0 + (px + r()) * P), z = Math.min(z0 + D - 1e-3, z0 + (pz + r()) * P);
        const i = addRecord(si, x, z, spring + r() * 0.04, cnt, origin, 0, 0, Y);
        live.push(i); liveN++; young[k] = i; perSite[k]++; ev.sprout[si][0]++;
        return;
      }
      // no room (the budget, or two of their kind here already): they join a young cohort next door, or do not take root
      const sx = siteOf[p] % nwx, sz = Math.floor(siteOf[p] / nwx);
      for (let dz = -1; dz <= 1; dz++) for (let dxp = -1; dxp <= 1; dxp++) {
        const qx = sx + dxp, qz = sz + dz;
        if (qx < 0 || qz < 0 || qx >= nwx || qz * nwx + qx >= NW) continue;
        const yy = young[(qz * nwx + qx) * NS + si];
        if (isYoung(yy)) { Rcount[yy] += cnt; return; }
      }
      stats.skipped += cnt; ev.sprout[si][1] -= cnt;
    };
    // the ground's light at the seedlings and the free ground, per patch
    for (let p = 0; p < NP; p++) {
      occLowA[p] = lowOcc(p); herbTotA[p] = herbCover(p);
      freeA[p] = Math.max(0, 1 - occLowA[p]) * (1 - 0.5 * Math.min(1, herbTotA[p]));
      LgA[p] = Math.exp(-KEXT * (woodyLaiAbove(p, 0.05) + herbLaiAbove(p, 0.05)));
    }
    // aspen suckers within reach of the burned stems' roots
    if (Y <= 2) for (const [ax, az, reach, dens, second, si, s0] of fireRoots) {
      const i0 = Math.max(0, Math.floor((ax - reach - x0) / P)), i1 = Math.min(npx - 1, Math.floor((ax + reach - x0) / P)), k0 = Math.max(0, Math.floor((az - reach - z0) / P)), k1 = Math.min(npz - 1, Math.floor((az + reach - z0) / P));
      for (let k = k0; k <= k1; k++) for (let i = i0; i <= i1; i++) {
        const p = k * npx + i, d = Math.hypot(pcx(p) - ax, pcz(p) - az);
        if (d > reach) continue;
        const lam = dens * pArea[p] * (1 - d / reach) * (1 - 0.6 * pSev[p] * pSev[p]) * (Y === 1 ? 1 : second) * (1 - 0.5 * s0 * s0);
        const cnt = poisson(lam, r);
        if (cnt <= 0) continue;
        // the sucker stands where a root reaches: it joins this patch's young suckers, or stands on its own
        const kk = siteOf[p] * NS + si, y = young[kk];
        if (isYoung(y)) { Rcount[y] += cnt; ev.sprout[si][1] += cnt; continue; }
        if (liveN >= woodyCap || perSite[kk] >= 2) { stats.skipped += cnt; continue; }
        let x = 0, z = 0, ok = false;
        for (let tries = 0; tries < 6 && !ok; tries++) { x = x0 + (i + r()) * P; z = z0 + (k + r()) * P; ok = Math.hypot(x - ax, z - az) <= reach && x < x0 + W && z < z0 + D; }
        if (!ok) continue;
        const rec = addRecord(si, x, z, spring + r() * 0.04, cnt, 1, 0, 0, Y);
        live.push(rec); liveN++; young[kk] = rec; perSite[kk]++; ev.sprout[si][0]++; ev.sprout[si][1] += cnt;
      }
    }
    // the soil's seed banks, then seed rain
    for (const sp of woody) {
      const si = sp.index;
      const b = bank.get(si);
      if (b && Y <= 2) for (let p = 0; p < NP; p++) {   // the fire's heat wakes the seed bank: most the first spring
        if (!(b[p] > 0) || pArea[p] <= 0) continue;
        const s = pSev[p], g2 = sp.bankGermination * (s < sp.bankBest ? (s / sp.bankBest) ** 2 : 1 - 0.5 * ((s - sp.bankBest) / (1 - sp.bankBest)) ** 2) * (Y === 1 ? 0.8 : 0.2);
        const seeds = b[p] * g2;
        b[p] -= seeds;
        recruit(si, p, poisson(seeds * pArea[p] * moist[si * NP + p] * Math.max(freeA[p], 0.3), r), 2);
      }
    }
    for (const sp of woody) {
      const g = rain.get(sp.index), si = sp.index;
      if (g && sp.germination > 0) for (let p = 0; p < NP; p++) {
        if (pArea[p] <= 0 || freeA[p] <= 0) continue;
        const Lg = LgA[p], bed = sp.litterBed + (1 - sp.litterBed) * bare[p], sun = 1 - sp.sunStress * Lg * Lg * (1 - pWet[p]);
        const lam = rainAt(g, pcx(p), pcz(p)) * pArea[p] * sp.germination * bed * lr(si, Lg) * sun * moist[si * NP + p] * freeA[p];
        if (lam > 1e-9) recruit(si, p, poisson(lam, r), 0);
      }
    }
    // morels: the first spring or two, on burned ground, most where conifers died
    if (Y <= 2) for (const sp of fungi) {
      const fr = sp.fruit ?? [0.35, 0.42];
      for (let c = 0; c < NCL; c++) {
        const s = clSev[c];
        if (s < sp.minSeverity) continue;
        const hump = 0.5 + 0.5 * (1 - Math.abs(s - 0.6) / 0.6), killed = 0.4 + 0.6 * Math.min(1, killedCrown[c] / clArea[c]);
        const cnt = poisson(sp.density * clArea[c] * hump * killed * (Y === 1 ? 1 : sp.second), r);
        if (cnt <= 0) continue;
        // they stand on burned ground: a spot in the clump where the fire passed
        const cxp = (c % ncx) * q, czp = Math.floor(c / ncx) * q, wq = Math.min(q, npx - cxp) * P, dq = Math.min(q, npz - czp) * P;
        let x = 0, z = 0, ok = false;
        for (let tries = 0; tries < 8 && !ok; tries++) { x = Math.min(x0 + W - 1e-3, x0 + cxp * P + wq * (0.2 + 0.6 * r())); z = Math.min(z0 + D - 1e-3, z0 + czp * P + dq * (0.2 + 0.6 * r())); ok = sev[cellAt(x, z)] >= 0.1; }
        if (!ok) continue;
        const born = t0 + sOf(fr[0]) + r() * frac(fr[1] - fr[0]) * 0.5;
        count(46, 'the morels (plain objects, some forty-five values each)');
        morels.push({ sp: sp.index, x, z, born, died: born + 0.04 + 0.04 * r(), count: cnt, clump: c, spread: Math.min(Math.sqrt(clArea[c] / Math.PI) * 0.6, 3) });
        ev.sprout[sp.index][0]++; ev.sprout[sp.index][1] += cnt;
      }
    }
    woodyAtSpring[Y] = liveN;
    // growth: light at the top through the leaf area above it, the response by tolerance, moisture, nitrogen, scorch
    const rm = R(Y, 3), BG = species.map(s => Math.exp(-4.605 / s.lifespan)), flushNow = Math.exp(-(Y - 1) / FLUSH_TAU);
    const keep = [];
    for (const i of live) {
      const sp = species[Rsp[i]], p = Rpatch[i], h = Math.max(Rh[i], 0.05);
      const L = Math.exp(-KEXT * (woodyLaiAbove(p, h, Rh[i] > 0 ? Rown[i] : 0) + herbLaiAbove(p, h)));
      let f = lr(sp.index, L) * siteF[sp.index * NP + p] * (1 + 0.3 * Math.min(1, nitro[p]));
      if (Y <= scorchYears && Rscorch[i] > 0) f *= 1 - 0.5 * Rscorch[i];
      const fl = Math.min(f, 1);
      Rage[i] += Math.min(f, 1.3);
      Rh[i] = heightOf(sp, Rage[i]);
      Rvig[i] = fl;
      // mortality: background, suppressed, young, crowded crowns
      const age = Y - Rborn[i];
      let surv = BG[sp.index];
      if (fl < SUPPRESSED) surv *= 1 - 0.368 * (1 - 0.5 * sp.shade);
      if (age < 5) surv *= 1 - sp.juvenile;
      const O = standOcc[standOf[p] * NB + binOf(Rh[i])];
      if (O > PACKING) surv *= 1 - Math.min(0.3, 0.6 * (1 - PACKING / O)) * (1.5 - fl);
      const c0 = Rcount[i], c1 = binomial(c0, surv, rm);
      Rtrack[i].push(Rh[i], c1 > 0 ? c1 : 1, fl);
      if (c1 < c0) { ev.die[Rsp[i]][1] += c0 - c1; }
      if (c1 <= 0) {
        Rdied[i] = Math.max(Rborn[i] + 0.05, t0 + GROW0 + (1 - GROW0) * (0.2 + 0.75 * rm()));
        Rcount[i] = 0; ev.die[Rsp[i]][0]++;
        makeSnag(Rsp[i], Rx[i], Rz[i], Rh[i], Rdied[i], 'mortality', i, rm);
      } else { Rcount[i] = c1; keep.push(i); }
    }
    live = keep;
    // herbs: Ricker growth toward a capacity of light, nutrients and moisture; seed onto free ground; seed banks
    const domainProd = new Float64Array(NH);
    for (let k = 0; k < NH; k++) { let s = 0, a = 0; for (let p = 0; p < NP; p++) { s += herbProd[k][p] * pArea[p]; a += pArea[p]; } domainProd[k] = s / a; }
    const next = herbs.map(() => new Float32Array(NP));
    const H = herbs.map(sp => {
      const d = sp.dispersal ?? { kernel: 'local' }, wind = d.kernel === 'wind', h = sp.maxHeight * 0.5, b = binOf(h);
      return { local: wind ? d.local ?? 0 : 1, far: wind ? (1 - (d.local ?? 0)) * (d.retain ?? 0.5) : 0, bank: bank.get(sp.index), b, part: Math.min(Math.max((EDGE[b + 1] - h) / (EDGE[b + 1] - EDGE[b]), 0), 1) };
    });
    for (let p = 0; p < NP; p++) {
      if (pArea[p] <= 0) continue;
      const occLow = occLowA[p] = lowOcc(p), tot = herbCover(p);
      for (let k = 0; k < NH; k++) {
        const sp = herbs[k], si = sp.index, c = herbC[k][p], hk = H[k], ms = moist[si * NP + p];
        const Lw = Math.exp(-KEXT * (cum[p * (NB + 1) + hk.b + 1] + laiB[p * NB + hk.b] * hk.part)), fL = lr(si, Lw);
        const nutr = (1 + sp.flush * pSev[p] * flushNow) / (1 + sp.flush) * (1 + (sp.nfix > 0 ? 0 : 0.3 * Math.min(1, nitro[p])));
        const K = Math.min(1, sp.capacity * fL * nutr * ms);
        let S = c;
        for (let j = 0; j < NH; j++) if (j !== k) S += herbs[j].compete * herbC[j][p];
        S += 0.5 * occLow;
        let c1 = c > 0 ? c * Math.exp(Math.max(-0.7, Math.min(sp.spread, sp.spread * (1 - S / Math.max(K, 1e-4))))) : 0;
        // seed: wind-borne from afar and from the whole ground, or from the clump itself
        const seeds = sp.background + hk.local * herbProd[k][p] / pArea[p] + hk.far * domainProd[k];
        const free = Math.max(0, 1 - tot - occLow);
        c1 += seeds * sp.germination * (sp.litterBed + (1 - sp.litterBed) * bare[p]) * free * fL * ms * sp.seedlingCover;
        const b = hk.bank;
        if (b && Y <= 2 && b[p] > 0) {
          const s = pSev[p], g2 = sp.bankGermination * (s < sp.bankBest ? (s / sp.bankBest) ** 2 : 1 - 0.5 * ((s - sp.bankBest) / (1 - sp.bankBest)) ** 2) * (Y === 1 ? 0.8 : 0.2);
          c1 += b[p] * g2 * sp.seedlingCover * Math.max(free, 0.3) * ms;
          b[p] *= 1 - g2;
        }
        next[k][p] = Math.min(1, c1);
        const vig = Math.min(1, fL * nutr);
        herbV[k][p] = vig;
        herbH[k][p] = sp.maxHeight * (0.35 + 0.65 * vig);
      }
      let s = 0; for (let k = 0; k < NH; k++) s += next[k][p];
      if (s > 1) for (let k = 0; k < NH; k++) next[k][p] /= s;
    }
    for (let k = 0; k < NH; k++) {
      herbC[k].set(next[k]);
      const sp = herbs[k];
      let total = 0;
      for (let p = 0; p < NP; p++) { herbProd[k][p] = sp.fecundity * herbC[k][p] * herbV[k][p] * pArea[p]; total += herbProd[k][p]; }
      ev.seed[sp.index] = total;
    }
    // soil: litter covers the ash, fixers add nitrogen, banks decay
    const kb = Math.exp(-1 / BARE_TAU), fixers = woody.filter(s => s.nfix > 0);
    for (let p = 0; p < NP; p++) {
      bare[p] *= kb * (1 - 0.3 * Math.min(1, herbCover(p)));
      let fix = 0;
      for (let k = 0; k < NH; k++) fix += herbs[k].nfix * herbC[k][p];
      for (const s of fixers) fix += s.nfix * Math.min(1, spCov[s.index * NP + p]);
      nitro[p] = nitro[p] * 0.92 + 0.1 * fix;
    }
    for (const [si, b] of bank) { const k = 1 - species[si].bankDecay; for (let p = 0; p < NP; p++) b[p] *= k; }
    // this year's crops: kernels for next spring; local seed into the banks
    const mastR = R(Y, 5);
    const mast = species.map(s => { if (!(s.mast > 0)) return 1; const sg2 = Math.log(1 + s.mast * s.mast); return Math.exp(Math.sqrt(sg2) * normal(mastR) - sg2 / 2); });
    for (const i of live) {
      const sp = species[Rsp[i]];
      if (!(sp.fecundity > 0) || Y - Rborn[i] < sp.maturity) continue;
      const crown = Math.PI * crownOf(sp, Rh[i]) ** 2 * Rcount[i], seeds = sp.fecundity * crown * mast[sp.index] * (0.3 + 0.7 * Rvig[i]);
      ev.seed[sp.index] += seeds;
      if (spectra.has(sp.index)) addSeeds(seedSrc, sp.index, Rx[i], Rz[i], seeds);
      else if (bank.has(sp.index)) bank.get(sp.index)[Rpatch[i]] += seeds / Math.max(pArea[Rpatch[i]], 1e-9);
    }
    raster();
    recordYear(Y, herbC);
  }

  // ---- finishing a run: herb clumps as records, tracks pooled, events
  let built = null;
  function build() {
    if (built) return built;
    // woody tracks into pools
    let total = 0;
    for (let i = 0; i < n; i++) total += Rtrack[i].length / 3;
    // (the pools of sizes, total values each, are what the op counts as the woody plants' sizes over the years; their offsets,
    // two values for every record ever made, are counted here)
    count(2 * n, "the woody records' offsets into their sizes");
    const wOff = new Int32Array(n), wLen = new Int32Array(n), wH = new Float32Array(total), wC = new Float32Array(total), wV = new Float32Array(total);
    let o2 = 0;
    for (let i = 0; i < n; i++) {
      const tr = Rtrack[i]; wOff[i] = o2; wLen[i] = tr.length / 3;
      for (let j = 0; j < tr.length; j += 3) { wH[o2] = tr[j]; wC[o2] = tr[j + 1]; wV[o2] = tr[j + 2]; o2++; }
    }
    // herb clumps: runs of years with enough cover
    const hRec = [];
    for (let k = 0; k < NH; k++) for (let c = 0; c < NCL; c++) {
      let start = -1;
      for (let Y = 0; Y <= year + 1; Y++) {
        const v = Y <= year ? herbHist[Y][(k * NCL + c) * 3] : 0;
        if (v >= HERB_MIN && start < 0) start = Y;
        if ((v < HERB_MIN || Y > year) && start >= 0) { count(24, "the herb clumps' runs (plain arrays)"); hRec.push([k, c, start, Y - 1]); start = -1; }
      }
    }
    const nh = hRec.length;
    let htot = 0; for (const r of hRec) htot += r[3] - r[2] + 1;
    // (the herb clumps as records, and the herb history pooled for them: three values a clump and year it lives)
    count(9.5 * nh, "the herb clumps' records");
    for (const what of ['heights', 'stems', 'vigor']) count(htot, `the herb clumps' ${what} over the years (the herb history, pooled)`);
    const hOff = new Int32Array(nh), hLen = new Int32Array(nh), hH = new Float32Array(htot), hC = new Float32Array(htot), hV = new Float32Array(htot);
    const hSp = new Uint8Array(nh), hX = new Float32Array(nh), hZ = new Float32Array(nh), hBorn = new Float32Array(nh), hDied = new Float32Array(nh), hFrom = new Int32Array(nh), hOrg = new Uint8Array(nh), hSpread = new Float32Array(nh), hArea = new Float32Array(nh);
    let o3 = 0;
    hRec.forEach(([k, c, a, b], j) => {
      const sp = herbs[k], cxp = (c % ncx) * q, czp = Math.floor(c / ncx) * q, wq = Math.min(q, npx - cxp) * P, dq = Math.min(q, npz - czp) * P;
      hSp[j] = sp.index; hX[j] = x0 + cxp * P + wq * (0.25 + 0.5 * hash01(seed, c, k, 1)); hZ[j] = z0 + czp * P + dq * (0.25 + 0.5 * hash01(seed, c, k, 2));
      hBorn[j] = a === 0 ? -1 : a - 1 + SPRING; hDied[j] = b >= year ? Infinity : b + SPRING - 0.02; hFrom[j] = a; hArea[j] = clArea[c];
      hOrg[j] = a === 0 ? 4 : a === 1 && sp.seedBank > 0 && clSev[c] > 0.1 ? 2 : a === 1 && sp.resprout > 0 && clSev[c] < 0.9 ? 4 : 0;
      hOff[j] = o3; hLen[j] = b - a + 1;
      for (let Y = a; Y <= b; Y++) { const v = herbHist[Y], i3 = (k * NCL + c) * 3; hH[o3] = v[i3 + 1]; hC[o3] = v[i3] * clArea[c] * sp.stemDensity; hV[o3] = v[i3 + 2]; o3++; }
      hSpread[j] = Math.sqrt(clArea[c] / Math.PI);
    });
    // the most plants alive at once: woody from each spring, herb clumps of that year, its morels
    // (each year's count of herb clumps and morels from where each starts and ends, not every record for every year)
    maxLive = 0;
    const change = new Int32Array(year + 2);
    for (let j = 0; j < nh; j++) { const a = hFrom[j], b = hFrom[j] + hLen[j]; if (a <= year && b > a) { change[Math.max(a, 0)]++; change[Math.min(b, year + 1)]--; } }
    for (const m of morels) { const Y = Math.ceil(m.born); if (Y >= 0 && Y <= year) { change[Y]++; change[Y + 1]--; } }
    for (let Y = 0, h = 0; Y <= year; Y++) { h += change[Y]; maxLive = Math.max(maxLive, woodyAtSpring[Y] + h); }
    built = { wOff, wLen, wH, wC, wV, nh, hSp, hX, hZ, hBorn, hDied, hFrom, hOrg, hOff, hLen, hH, hC, hV, hSpread, hArea };
    return built;
  }

  // ---- reading the result
  // a tracked value at time t, changing through each growing season; before its first whole year it ramps up from birth
  // (ramp) or holds
  const interp = (H, off, len, from, born, t, ramp = false) => {
    if (t < from) {
      if (!ramp) return H[off];
      const g0 = born > from - 1 ? growShape(frac(born)) : 0, g = growShape(frac(t));
      return H[off] * Math.max(0, Math.min(1, (g - g0) / Math.max(1e-6, 1 - g0)));
    }
    const k = Math.floor(t) - from;
    if (k >= len - 1) return H[off + len - 1];
    return H[off + k] + (H[off + k + 1] - H[off + k]) * growShape(frac(t));
  };
  function sample(t, emit) {
    const b = build(), c = frac(fireSeason + t), gr = herbGreen(c), lf = leafOn(c), stand = herbStand(c);
    for (let i = 0; i < n; i++) {
      if (!(Rborn[i] <= t && t < Rdied[i])) continue;
      const sp = species[Rsp[i]], off = b.wOff[i], len = b.wLen[i], from = Rfrom[i];
      const h = interp(b.wH, off, len, from, Rborn[i], t, true), cnt = Math.max(1, Math.round(interp(b.wC, off, len, from, Rborn[i], t))), vig = interp(b.wV, off, len, from, Rborn[i], t);
      const R0 = crownOf(sp, h), age = t - Rborn[i];
      emit(i, sp, Rx[i], Rz[i], h, R0, cnt, cnt > 1 ? Math.min(0.7 * SITE, Math.max(0.3 * P, Math.sqrt(cnt) * R0)) : 0, age, (sp.deciduous ? lf : 1) * vig, age >= sp.maturity ? bell(c, sp.bloom) * vig : 0, Rorg[i], Rborn[i], Rdied[i]);
    }
    const base = n;
    morels.forEach((m, j) => { if (m.born <= t && t < m.died) emit(base + j, species[m.sp], m.x, m.z, species[m.sp].maxHeight * Math.min(1, (t - m.born) / 0.015), 0.03, m.count, m.spread, t - m.born, 1, 0, 5, m.born, m.died); });
    const base2 = base + morels.length;
    for (let j = 0; j < b.nh; j++) {
      if (!(b.hBorn[j] <= t && t < b.hDied[j])) continue;
      const sp = species[b.hSp[j]], off = b.hOff[j], len = b.hLen[j], from = b.hFrom[j];
      const cnt = interp(b.hC, off, len, from, b.hBorn[j], t, true), vig = interp(b.hV, off, len, from, b.hBorn[j], t);
      if (cnt < 0.5) continue;
      const h = interp(b.hH, off, len, from, b.hBorn[j], t) * stand;
      emit(base2 + j, sp, b.hX[j], b.hZ[j], h, Math.min(0.3, 0.12 * sp.maxHeight + 0.05), Math.round(cnt), Math.sqrt(cnt / sp.stemDensity / Math.PI), t - b.hBorn[j], gr * vig, bell(c, sp.bloom) * vig, b.hOrg[j], b.hBorn[j], b.hDied[j]);
    }
  }
  const clampT = t => { if (!Number.isFinite(t)) throw new Error(`at(${t}): a year is a finite number.`); return Math.min(Math.max(t, 0), year); };
  function at(t) {
    t = clampT(t);
    const out = [];
    sample(t, (id, sp, x, z, height, crown, stems, spread, age, vigor, bloom, origin, born, died) => out.push({ id, species: sp.name, kind: sp.index, x, z, height, crown, stems, spread, age, vigor, bloom, origin: ORIGINS[origin], born, died }));
    return out;
  }
  // the same as typed arrays (for instancing): count, id, species (index), x, z, height, crown, stems, spread, age, vigor,
  // bloom, origin (index into ORIGINS), born, died
  function atArrays(t) {
    t = clampT(t);
    const b = build(), cap2 = n + morels.length + b.nh, f32 = () => new Float32Array(cap2);
    count(12.5 * cap2, `the plants' arrays, room for every record ever made (${cap2})`);
    const A = { count: 0, id: new Int32Array(cap2), species: new Uint8Array(cap2), x: f32(), z: f32(), height: f32(), crown: f32(), stems: f32(), spread: f32(), age: f32(), vigor: f32(), bloom: f32(), origin: new Uint8Array(cap2), born: f32(), died: f32() };
    let k = 0;
    sample(t, (id, sp, x, z, h, cr, cnt, spr, age, vig, bl, org, born, died) => { A.id[k] = id; A.species[k] = sp.index; A.x[k] = x; A.z[k] = z; A.height[k] = h; A.crown[k] = cr; A.stems[k] = cnt; A.spread[k] = spr; A.age[k] = age; A.vigor[k] = vig; A.bloom[k] = bl; A.origin[k] = org; A.born[k] = born; A.died[k] = died; k++; });
    for (const key of Object.keys(A)) if (key !== 'count') A[key] = A[key].slice(0, k);
    A.count = k;
    return A;
  }
  // every plant ever: where, when, and its size each whole year (heights; stems; vigor) from year `from`
  function plants() {
    const b = build(), out = [];
    count(120 * (n + morels.length + b.nh), `every plant's record (${n + morels.length + b.nh} plain objects, some 120 values each)`);
    for (let i = 0; i < n; i++) out.push({ id: i, species: species[Rsp[i]].name, x: Rx[i], z: Rz[i], born: Rborn[i], died: Rdied[i], origin: ORIGINS[Rorg[i]], from: Rfrom[i], heights: b.wH.subarray(b.wOff[i], b.wOff[i] + b.wLen[i]), stems: b.wC.subarray(b.wOff[i], b.wOff[i] + b.wLen[i]), vigor: b.wV.subarray(b.wOff[i], b.wOff[i] + b.wLen[i]) });
    morels.forEach((m, j) => out.push({ id: n + j, species: species[m.sp].name, x: m.x, z: m.z, born: m.born, died: m.died, origin: 'fruit', from: Math.ceil(m.born), heights: Float32Array.of(species[m.sp].maxHeight), stems: Float32Array.of(m.count), vigor: Float32Array.of(1), spread: m.spread }));
    for (let j = 0; j < b.nh; j++) out.push({ id: n + morels.length + j, species: species[b.hSp[j]].name, x: b.hX[j], z: b.hZ[j], born: b.hBorn[j], died: b.hDied[j], origin: ORIGINS[b.hOrg[j]], from: b.hFrom[j], heights: b.hH.subarray(b.hOff[j], b.hOff[j] + b.hLen[j]), stems: b.hC.subarray(b.hOff[j], b.hOff[j] + b.hLen[j]), vigor: b.hV.subarray(b.hOff[j], b.hOff[j] + b.hLen[j]), spread: b.hSpread[j] });
    return out;
  }
  // the size of one of plants() at time t, from its whole-year values alone
  function sizeAt(pl, t) {
    const sp = byName.get(pl.species), c = frac(fireSeason + t);
    if (!(pl.born <= t && t < pl.died)) return null;
    if (sp.form === 'fungus') return { height: sp.maxHeight, crown: 0.03, stems: pl.stems[0], spread: pl.spread, vigor: 1, bloom: 0 };
    const H = pl.heights, len = H.length;
    const h = interp(H, 0, len, pl.from, pl.born, t, sp.form !== 'herb'), cnt = interp(pl.stems, 0, len, pl.from, pl.born, t, sp.form === 'herb'), vig = interp(pl.vigor, 0, len, pl.from, pl.born, t);
    if (sp.form === 'herb') return { height: h * herbStand(c), crown: Math.min(0.3, 0.12 * sp.maxHeight + 0.05), stems: Math.round(cnt), spread: Math.sqrt(cnt / sp.stemDensity / Math.PI), vigor: herbGreen(c) * vig, bloom: bell(c, sp.bloom) * vig };
    const stems = Math.max(1, Math.round(cnt)), R0 = crownOf(sp, h);
    return { height: h, crown: R0, stems, spread: stems > 1 ? Math.min(0.7 * SITE, Math.max(0.3 * P, Math.sqrt(stems) * R0)) : 0, vigor: (sp.deciduous ? leafOn(c) : 1) * vig, bloom: t - pl.born >= sp.maturity ? bell(c, sp.bloom) * vig : 0 };
  }
  // cover by species at time t: of all the ground, or a region ('burned' >= 0.1 severity, 'severe' >= 0.7, 'unburned'), or
  // where(x, z) is true (crown areas of the plants standing there, over the ground's area there)
  function cover(t, where = 'all') {
    t = clampT(t);
    const out = {};
    if (typeof where === 'string') {
      const hh = hist[where];
      if (!hh) throw new Error(`cover: where is 'all', 'burned', 'severe', 'unburned' or a function (x, z) => boolean.`);
      const a = Math.floor(t), b2 = Math.min(year, a + 1), f = growShape(frac(t));
      species.forEach((s, si) => { out[s.name] = hh[si][a] + (hh[si][b2] - hh[si][a]) * (b2 > a ? f : 0); });
      return out;
    }
    let area = 0;
    for (let p = 0; p < NP; p++) if (where(pcx(p), pcz(p))) area += pArea[p];
    const acc = new Float64Array(NS);
    sample(t, (id, sp, x, z, h, cr, cnt, spr) => { if (where(x, z)) acc[sp.index] += sp.form === 'herb' || sp.form === 'fungus' ? (sp.form === 'herb' ? Math.PI * spr * spr : 0) : Math.PI * cr * cr * cnt; });
    species.forEach((s, si) => { out[s.name] = area > 0 ? Math.min(1, acc[si] / area) : 0; });
    return out;
  }
  function events() {
    const out = [];
    for (let Y = 1; Y <= year; Y++) {
      const ev = yearly[Y];
      species.forEach((sp, si) => {
        if (sp.form !== 'herb' && ev.sprout[si][1] > 0) out.push({ year: sp.form === 'fungus' ? Y - 1 + sOf(sp.fruit?.[0] ?? 0.35) : Y - 1 + SPRING, kind: 'sprout', species: sp.name, plants: ev.sprout[si][0], stems: ev.sprout[si][1] });
        if (ev.die[si][1] > 0) out.push({ year: Y - 1 + GROW1, kind: 'die', species: sp.name, plants: ev.die[si][0], stems: ev.die[si][1] });
        if (ev.seed[si] > 0) out.push({ year: Y + SEEDFALL, kind: 'seed', species: sp.name, seeds: ev.seed[si] });
      });
    }
    species.forEach((sp, si) => { if (serotinous[si] > 0) out.push({ year: 0.02, kind: 'seed', species: sp.name, seeds: serotinous[si], serotinous: true }); });
    // herbs: new clumps and lost clumps each year; blooming
    const b = build();
    for (let j = 0; j < b.nh; j++) {
      const sp = species[b.hSp[j]];
      if (b.hFrom[j] > 0) out.push({ year: b.hBorn[j], kind: 'sprout', species: sp.name, plants: 1, stems: Math.round(b.hC[b.hOff[j]]), x: b.hX[j], z: b.hZ[j] });
      if (Number.isFinite(b.hDied[j])) out.push({ year: b.hDied[j], kind: 'die', species: sp.name, plants: 1, x: b.hX[j], z: b.hZ[j] });
    }
    species.forEach((sp, si) => {
      if (!sp.bloom) return;
      for (let Y = 1; Y <= year; Y++) {
        let plantsN = 0;
        if (sp.form === 'herb') { for (let j = 0; j < b.nh; j++) if (b.hSp[j] === si && b.hFrom[j] <= Y && Y < b.hFrom[j] + b.hLen[j]) plantsN++; }
        else for (let i = 0; i < n; i++) if (Rsp[i] === si && Rborn[i] <= Y - 1 + sOf(sp.bloom[0]) && Rdied[i] > Y - 1 + sOf(sp.bloom[0]) && Y - Rborn[i] >= sp.maturity) plantsN++;
        if (plantsN) out.push({ year: Y - 1 + sOf(sp.bloom[0]), kind: 'bloom', species: sp.name, until: Y - 1 + sOf(sp.bloom[0]) + frac(sp.bloom[1] - sp.bloom[0]), plants: plantsN });
      }
    });
    snags.forEach((s, k) => { if (s.fall <= year) out.push({ year: s.fall, kind: 'fall', species: s.species, x: s.x, z: s.z, height: s.height, direction: s.direction, snag: k }); });
    out.sort((a, b2) => a.year - b2.year);
    return out;
  }

  let plantsCache = null, eventsCache = null;
  const sim = {
    species: structuredClone(species), stats,
    get year() { return year; },
    run(years) {
      if (!(Number.isInteger(years) && years >= 0)) throw new Error(`run(years): a whole number of years, got ${years}.`);
      for (let k = 0; k < years; k++) step();
      built = null; plantsCache = null; eventsCache = null;
      return sim;
    },
    at, atArrays, sizeAt, cover, season: t => season(t, fireSeason),
    get plants() { return (plantsCache ??= plants()); },
    get snags() { return snags; },
    get events() { return (eventsCache ??= events()); },
    get coverHistory() {
      const o2 = {};
      for (const [key, hh] of Object.entries(hist)) { o2[key] = {}; species.forEach((s, si) => { o2[key][s.name] = Float32Array.from(hh[si]); }); o2[key].canopy = Float32Array.from(canopyHist[key]); }
      return o2;
    },
    regions: { area: { unburned: regionArea[0], burned: regionArea[1] + regionArea[2], severe: regionArea[2], all: regionArea[0] + regionArea[1] + regionArea[2] } },
    get live() { return live.length; },
  };
  return sim;
}
