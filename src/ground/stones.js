// A tile of packed stones for a ground's close-up relief (plain JavaScript, browser-safe and worker-safe: import from
// 'daedala/ground/stones'; daedala/nodes/ground's pavedGround draws it): stones laid one by one, the largest first, each a
// rounded, angular slab (a convex polygon of `sides`, its corners worn round by `wear`), flat on top and a little tilted,
// its faces uneven, sunk into a fine matrix of silt and sand, until they cover `cover` of the tile or no more fit; the tile
// wraps at its edges. Their sizes follow a power law between radius[0] and radius[1] (number ~ r^-slope).
//
// Each stone keeps a rank (0..1) so a shader can thin the cover anywhere by keeping the stones whose rank is under a
// density, the small ones going first (as sand buries a pavement's fine gravel before its coarse), and a colour from the
// palette: darker where varnish coats its exposed top, speckled where its kind is granite.
//
//   stoneTile({ size, tile, seed, cover, radius, slope, height, grain, palette, sides, wear, proud, varnish, overlap, tries,
//     grainSizes, grainMix, profile, round, facets, bury, lip, occlusion, grit, cluster, jitter, rounded, coat }) -> { data, albedo, size,
//     tile, height, grain, stones, cover, coverAt(density), coverCurve, mean, occlusion, grits }
//   data:   Uint8Array RGBA: R the stone's height over the matrix / height, G its rank (the sand between takes its nearest
//           stone's, so a mip level keeps it), B a hash of the stone (with occlusion: how open the texel is), A the
//           matrix's grain (its height / grain)
//   albedo: Uint8Array RGBA: the stone's colour (sRGB) times its coverage, and its coverage (premultiplied, so a mip level
//           averages the stones' colours over the stones alone: colour = rgb / a)
//   coverAt(d): the share of the tile under kept stones at density d (coverCurve: the same as 65 bins, for a worker to send);
//   mean: the stones' mean colour (linear RGB), for the ground far off where a stone is smaller than a pixel
//   coverTable(tile, n = 16) -> n + 1 numbers: coverAt at 0, 1/n, ..., 1 (pavedGround's `cover`)
//
// A palette is a list of kinds: { share, from: [r, g, b], to: [r, g, b] (sRGB bytes: a stone of the kind takes a colour
// between them), varnish (0..1: how dark its exposed top goes), speckle (true for granite's crystals) }.
// paletteFrom(ground, { varnished, spread, brown, grey, rust, pale, value, greySaturation }) draws one from a ground's own
// colour (value: every kind but the pale darker or lighter by that factor; greySaturation: the greys' share of its colour).
//
// The look, each control off unless given (the tile is then exactly as it always was). A drawn [least, spread] gives
// least + spread x a draw 0..1, the whole of it within the control's range (round 1..16, bury 0..0.95, grit.size 0.3..8,
// grit.rank and coat.strength 0..1):
//   profile 'dome' (with round [least, spread]: its shoulders' exponent, 2 an ellipse's (subrounded), higher a flatter top
//     (subangular); facets 0..1 folding its faces into planes): a rounded stone with thickness instead of a flat slab;
//   bury [least, spread]: the share of a stone's thickness under the sand (it shows a smaller footprint, meeting the sand
//     steeply); lip { share, width }: sand pushed up against it (share of its height, out to width of its radius), drawn as
//     sand with the stone's rank so it thins with it;
//   occlusion { radius (m), depth }: B is then how open each texel is (dark at a stone's foot and lower flanks) instead of
//     the hash, for pavedGround's stones.occlusion; the result's `occlusion` is true;
//   grit { cover, size [least, spread] (texels), height (share of `height`), alpha, rank [least, spread], follow }: grains
//     below the stones in the matrix, their colour partly showing, so the fine fraction goes on into the sand (`grits` counts
//     them); follow 0..1: how much a grain's rank is its nearest stone's (so a stone thinned takes the grit round it along,
//     leaving no ring where it was);
//   cluster { scales: [[size (m), weight], ...], strength, rank }: the stones gathered at several scales (a place must pass
//     a field made of those scales) and the clusters ranked to be thinned last;
//   jitter { value, saturation }: each stone its own value and saturation, either way by up to those shares;
//   rim (texels, 2.6): how far in from its edge a stone's foot is rounded, so a march never meets a cliff a texel wide;
//   rounded { share, round, wear }: that share water-worn (rounder outlines and sections, no facets), the rest as given
//     (angular with a high wear and facets); lip.from (m): only stones of at least that radius have a lip;
//   coat { share, from, to (sRGB bytes), strength [least, spread], top }: desert varnish, a coat on that share's exposed
//     tops (its weight the height's share to the power top), brown to dark brown, as strong as each stone draws.
import { fail } from '../errors.js';
import { overLimit } from '../geo/limits.js';
import { finite, list } from './common.js';

export const STONE_LIMITS = Object.freeze({ size: 4096, draws: 300000, tries: 64, sides: 16, kinds: 64, work: 2 ** 31 });

// Stones of an upland desert's pavement: varnished brown-black (most), dull brown, grey and pink granite, red volcanic,
// basalt, white quartz.
export const STONE_PALETTES = Object.freeze({
  desert: Object.freeze([
    { share: 0.34, from: [0x52, 0x3e, 0x31], to: [0x44, 0x34, 0x2a], varnish: 1, speckle: false },
    { share: 0.2, from: [0x6b, 0x56, 0x45], to: [0x7a, 0x63, 0x50], varnish: 0.8, speckle: false },
    { share: 0.15, from: [0x8a, 0x82, 0x79], to: [0x9d, 0x93, 0x87], varnish: 0.4, speckle: true },
    { share: 0.08, from: [0x9a, 0x85, 0x77], to: [0x8a, 0x75, 0x67], varnish: 0.4, speckle: true },
    { share: 0.07, from: [0x6e, 0x4c, 0x3e], to: [0x5f, 0x42, 0x36], varnish: 0.7, speckle: false },
    { share: 0.12, from: [0x4a, 0x47, 0x44], to: [0x3e, 0x3c, 0x3a], varnish: 0.3, speckle: false },
    { share: 0.04, from: [0xc8, 0xc0, 0xb2], to: [0xb5, 0xab, 0x9b], varnish: 0.1, speckle: false },
  ]),
});

const toLin = c => (c / 255) ** 2.2, toS = v => Math.round(Math.max(0, Math.min(1, v)) ** (1 / 2.2) * 255);
const tri = x => { const f = x / (Math.PI * 2) - Math.floor(x / (Math.PI * 2)); return 4 * Math.abs(f - 0.5) - 1; };   // (a triangle wave in -1..1 of period 2 pi)
const draw2 = ([least, spread], R) => least + spread * R();
// (a whole power by squaring: far quicker than Math.pow in the tile's innermost loop)
const ipow = (x, n) => { let r = 1, b = x; while (n > 0) { if (n & 1) r *= b; b *= b; n >>= 1; } return r; };
function seededFrom(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
// (wrapping value noise of n cells over the unit square, 0..1)
function wrapNoise(n, R) {
  const g = new Float32Array(n * n); for (let i = 0; i < n * n; i++) g[i] = R();
  return (x, z) => { const fx = x * n, fz = z * n, i = Math.floor(fx), j = Math.floor(fz), tx = fx - i, tz = fz - j, u = tx * tx * (3 - 2 * tx), v = tz * tz * (3 - 2 * tz);
    const at = (a, b) => g[(((j + b) % n) + n) % n * n + (((i + a) % n) + n) % n]; return (at(0, 0) * (1 - u) + at(1, 0) * u) * (1 - v) + (at(0, 1) * (1 - u) + at(1, 1) * u) * v; };
}
// (a colour (linear) varied in value and saturation, each by up to its share either way)
function jittered(c, { value = 0, saturation = 0 }, R) {
  const vv = 1 + value * (2 * R() - 1), ss = 1 + saturation * (2 * R() - 1), l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  return c.map(x => Math.max(0, (l + (x - l) * ss) * vv));
}

/**
 * A palette of stones drawn relative to a ground's own colour (sRGB bytes [r, g, b]): mostly tans and browns near it, some
 * greys and rusts, a few pale ones, and dark varnished stones as the share you choose (`varnished`). `spread` widens each
 * kind's range of value; the shares of greys, rusts and pale stones are yours too; tans take what is left.
 */
export function paletteFrom(ground, { varnished = 0.03, spread = 0.25, brown = 0.22, grey = 0.2, rust = 0.14, pale = 0.07, value = 1, greySaturation = [0.2, 0.3] } = {}) {
  const W = 'paletteFrom';
  if (!Array.isArray(ground) || ground.length !== 3) fail('setting_type', `${W}: ground must be [r, g, b] (sRGB bytes)`);
  ground.forEach((c, i) => finite(W, `ground[${i}]`, c, { min: 0, max: 255 }));
  for (const [k, v] of Object.entries({ varnished, spread, brown, grey, rust, pale })) finite(W, k, v, { min: 0, max: 1 });
  finite(W, 'value', value, { min: 0.1, max: 2 });
  if (!Array.isArray(greySaturation) || greySaturation.length !== 2) fail('setting_type', `${W}: greySaturation must be [darkest, lightest] (a share of the ground's own saturation)`);
  greySaturation.forEach((v, i) => finite(W, `greySaturation[${i}]`, v, { min: 0, max: 2 }));
  const tan = 1 - varnished - brown - grey - rust - pale;
  if (tan < 0) fail('setting_range', `${W}: varnished, brown, grey, rust and pale add up to more than the whole (${(1 - tan).toFixed(2)})`);
  const g = ground.map(toLin), l = 0.2126 * g[0] + 0.7152 * g[1] + 0.0722 * g[2];
  const sat = (c, k) => c.map(v => l + (v - l) * k), val = (c, k) => c.map(v => v * k), tint = (c, t) => { const u = c.map((v, i) => v * t[i]), lu = 0.2126 * u[0] + 0.7152 * u[1] + 0.0722 * u[2]; return u.map(v => v * l / Math.max(lu, 1e-6)); };
  // (value scales every kind but the pale ones: 1 leaves them as they are)
  const bytes = c => c.map(v => toS(v)), kind = (share, a, b, varnish, speckle = false, k = value) => ({ share, from: bytes(k === 1 ? a : a.map(x => x * k)), to: bytes(k === 1 ? b : b.map(x => x * k)), varnish, speckle });
  const lo = 1 - spread, hi = 1 + 0.4 * spread;
  return [
    kind(tan, val(g, 0.5 * lo + 0.2), val(g, 0.8), 0.3),
    kind(brown, val(sat(g, 1.25), 0.45 * lo + 0.1), val(sat(g, 1.15), 0.7), 0.6),
    kind(grey, val(sat(g, greySaturation[0]), 0.55 * lo + 0.15), val(sat(g, greySaturation[1]), 0.95 * hi), 0.2, true),
    kind(rust, val(tint(g, [1.13, 0.96, 0.87]), 0.42 * lo + 0.12), val(tint(g, [1.1, 0.97, 0.88]), 0.68), 0.5),
    kind(pale, g.map(v => v + (1 - v) * 0.35), g.map(v => v + (1 - v) * 0.55), 0.05, false, 1),
    kind(varnished, val(sat(g, 0.7), 0.12), val(sat(g, 0.9), 0.22), 1),
  ].filter(k => k.share > 0);
}

/** The palette checked: a list of kinds with shares, sRGB byte colours, varnish 0..1 and speckle. */
export function checkPalette(palette, who = 'stoneTile') {
  list(who, 'palette', palette, STONE_LIMITS.kinds);
  if (!palette.length) fail('setting_range', `${who}: palette needs at least one kind of stone`);
  palette.forEach((p, i) => {
    finite(who, `palette[${i}].share`, p?.share, { min: 0, max: 1e6 });
    for (const k of ['from', 'to']) { if (!Array.isArray(p[k]) || p[k].length !== 3) fail('setting_type', `${who}: palette[${i}].${k} must be [r, g, b] (sRGB bytes)`); p[k].forEach((c, j) => finite(who, `palette[${i}].${k}[${j}]`, c, { min: 0, max: 255 })); }
    finite(who, `palette[${i}].varnish`, p.varnish ?? 0, { min: 0, max: 1 });
  });
  if (!(palette.reduce((s, p) => s + p.share, 0) > 0)) fail('setting_range', `${who}: the palette's shares add up to nothing`);
  return palette;
}

export function stoneTile(o = {}) {
  const W = 'stoneTile';
  const size = finite(W, 'size', o.size ?? 1024, { int: true, min: 16, max: STONE_LIMITS.size }), tile = finite(W, 'tile', o.tile ?? 2, { min: 1e-3, max: 1e3 });
  const seed = finite(W, 'seed', o.seed ?? 1, { int: true, min: 0, max: 0xffffffff }), cover = finite(W, 'cover', o.cover ?? 0.72, { min: 0, max: 1 });
  const radius = o.radius ?? [0.0025, 0.022];
  if (!Array.isArray(radius) || radius.length !== 2) fail('setting_type', `${W}: radius must be [smallest, largest] (m)`);
  finite(W, 'radius[0]', radius[0], { min: tile / size / 4, max: tile / 4 }); finite(W, 'radius[1]', radius[1], { min: radius[0], max: tile / 4 });
  const slope = finite(W, 'slope', o.slope ?? 2.4, { min: 0, max: 8 }), height = finite(W, 'height', o.height ?? 0.024, { min: 1e-5, max: 10 }), grain = finite(W, 'grain', o.grain ?? 0.0015, { min: 0, max: 10 });
  const palette = checkPalette(o.palette ?? STONE_PALETTES.desert);
  const sides = o.sides ?? [5, 8];
  if (!Array.isArray(sides) || sides.length !== 2) fail('setting_type', `${W}: sides must be [fewest, most]`);
  finite(W, 'sides[0]', sides[0], { int: true, min: 3, max: STONE_LIMITS.sides }); finite(W, 'sides[1]', sides[1], { int: true, min: sides[0], max: STONE_LIMITS.sides });
  const wear = list(W, 'wear', o.wear ?? [6, 8, 10], 16);
  if (!wear.length) fail('setting_range', `${W}: wear needs at least one exponent`);
  wear.forEach((x, i) => finite(W, `wear[${i}]`, x, { min: 2, max: 64 }));
  const proud = o.proud ?? [0.16, 0.3];
  if (!Array.isArray(proud) || proud.length !== 2) fail('setting_type', `${W}: proud must be [least, spread] (a share of the stone's radius)`);
  finite(W, 'proud[0]', proud[0], { min: 0, max: 10 }); finite(W, 'proud[1]', proud[1], { min: 0, max: 10 });
  const varnish = finite(W, 'varnish', o.varnish ?? 0.22, { min: 0, max: 1 }), overlap = finite(W, 'overlap', o.overlap ?? 0.12, { min: 0, max: 1 });
  const tries = finite(W, 'tries', o.tries ?? 8, { int: true, min: 1, max: STONE_LIMITS.tries });
  const grainSizes = o.grainSizes ?? [0.006, 0.0025], grainMix = o.grainMix ?? [0.6, 0.4];
  if (!Array.isArray(grainSizes) || grainSizes.length !== 2 || !Array.isArray(grainMix) || grainMix.length !== 2) fail('setting_type', `${W}: grainSizes and grainMix must be two numbers each`);
  grainSizes.forEach((g, i) => finite(W, `grainSizes[${i}]`, g, { min: tile / 4096, max: tile })); grainMix.forEach((g, i) => finite(W, `grainMix[${i}]`, g, { min: 0, max: 1 }));
  // (the look's controls, each off unless given: the tile is then exactly as it always was)
  const profile = o.profile ?? 'slab';
  if (profile !== 'slab' && profile !== 'dome') fail('setting_value', `${W}: profile must be 'slab' or 'dome', got ${JSON.stringify(profile)}`);
  // (a drawn pair: least + spread x a draw 0..1, so least and least + spread both within lo..hi: a burial of a whole stone
  // or more would leave nothing to show, and (1 - bury^2) below zero makes a dome's edge NaN)
  const pair = (k, v, lo, hi) => {
    if (v == null) return null;
    if (!Array.isArray(v) || v.length !== 2) fail('setting_type', `${W}: ${k} must be [least, spread]`);
    finite(W, `${k}[0]`, v[0], { min: lo, max: hi }); finite(W, `${k}[1]`, v[1], { min: 0, max: hi - lo });
    if (v[0] + v[1] > hi + 1e-9 * Math.max(1, Math.abs(hi))) fail('setting_range', `${W}: ${k}[1] takes least + spread past ${hi} (${v[0]} + ${v[1]})`);
    return v;
  };
  const round = pair('round', o.round ?? (profile === 'dome' ? [2, 2.5] : null), 1, 16), bury = pair('bury', o.bury, 0, 0.95);
  const facets = finite(W, 'facets', o.facets ?? 0, { min: 0, max: 1 }), rimPx = finite(W, 'rim', o.rim ?? 2.6, { min: 0.5, max: 64 });
  const lip = o.lip ?? null, occ = o.occlusion ?? null, grit = o.grit ?? null, cluster = o.cluster ?? null, jitter = o.jitter ?? null, lipW = lip ? lip.width : 0;
  const rounded = o.rounded ?? null, coat = o.coat ?? null;
  if (lip) { finite(W, 'lip.share', lip.share, { min: 0, max: 2 }); finite(W, 'lip.width', lip.width, { min: 0.01, max: 2 }); finite(W, 'lip.from', lip.from ?? 0, { min: 0, max: tile }); }
  if (rounded) { finite(W, 'rounded.share', rounded.share, { min: 0, max: 1 }); pair('rounded.round', rounded.round ?? [2, 0.5], 1, 16); finite(W, 'rounded.wear', rounded.wear ?? 4, { min: 2, max: 64 }); }
  if (coat) {
    finite(W, 'coat.share', coat.share, { min: 0, max: 1 }); pair('coat.strength', coat.strength ?? [0.3, 0.6], 0, 1); finite(W, 'coat.top', coat.top ?? 2, { min: 0, max: 16 });
    for (const k of ['from', 'to']) { if (!Array.isArray(coat[k]) || coat[k].length !== 3) fail('setting_type', `${W}: coat.${k} must be [r, g, b] (sRGB bytes)`); coat[k].forEach((c, i) => finite(W, `coat.${k}[${i}]`, c, { min: 0, max: 255 })); }
  }
  if (occ) { finite(W, 'occlusion.radius', occ.radius, { min: tile / size, max: tile / 8 }); finite(W, 'occlusion.depth', occ.depth ?? 0.35, { min: 0.01, max: 10 }); }
  if (grit) { finite(W, 'grit.follow', grit.follow ?? 0, { min: 0, max: 1 }); finite(W, 'grit.cover', grit.cover, { min: 0, max: 0.6 }); pair('grit.size', grit.size ?? [0.6, 0.9], 0.3, 8); finite(W, 'grit.height', grit.height ?? 0.08, { min: 0, max: 1 }); finite(W, 'grit.alpha', grit.alpha ?? 0.7, { min: 0, max: 1 }); pair('grit.rank', grit.rank ?? [0, 1], 0, 1); }
  if (cluster) {
    list(W, 'cluster.scales', cluster.scales, 8).forEach((c, i) => { if (!Array.isArray(c) || c.length !== 2) fail('setting_type', `${W}: cluster.scales[${i}] must be [size (m), weight]`); finite(W, `cluster.scales[${i}][0]`, c[0], { min: 4 * tile / size, max: tile }); finite(W, `cluster.scales[${i}][1]`, c[1], { min: 0, max: 100 }); });
    finite(W, 'cluster.strength', cluster.strength ?? 0.5, { min: 0, max: 1 }); finite(W, 'cluster.rank', cluster.rank ?? 0.5, { min: 0, max: 1 });
  }
  if (jitter) { finite(W, 'jitter.value', jitter.value ?? 0, { min: 0, max: 1 }); finite(W, 'jitter.saturation', jitter.saturation ?? 0, { min: 0, max: 1 }); }

  let s = (seed * 2654435761) >>> 0;
  const rnd = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const N = size, px = tile / N, H = new Float32Array(N * N), rank = new Float32Array(N * N).fill(1), hash = new Float32Array(N * N), owner = new Int32Array(N * N).fill(-1);
  const col = new Float32Array(N * N * 3);
  // sizes: a power law between the two radii, drawn until their discs would cover the tile twice over, laid largest first
  const [r0, r1] = radius, a = 1 - slope, want = cover * tile * tile;
  const draws = []; let area = 0;
  while (area < want * 2.2 && draws.length < STONE_LIMITS.draws) { const u = rnd(), r = a === 0 ? r0 * (r1 / r0) ** u : (r0 ** a + u * (r1 ** a - r0 ** a)) ** (1 / a); draws.push(r); area += Math.PI * r * r * 0.8; }
  draws.sort((x, y) => y - x);
  // (the work it will take: every stone's box, for each try and its drawing; refused past STONE_LIMITS.work)
  { let work = 0; for (const r of draws) { const e = 2 * Math.ceil(r / Math.sqrt(0.55) * (1.45 + lipW) / px) + 3; work += e * e * (1 + tries / 4); } if (work > STONE_LIMITS.work) overLimit(`${W}: about ${work.toExponential(2)} texel visits, more than STONE_LIMITS.work (${STONE_LIMITS.work})`, 'Lower size, or the largest radius against the tile.'); }
  const cum = []; { let c = 0; for (const p of palette) cum.push(c += p.share); }
  const nSides = sides[1] - sides[0] + 1;
  // (clustering: a wrapping field over the tile, from its own draws, that a place must pass and that lowers the rank where
  // it is high, so the stones gather at several scales and the clusters are the last thinned)
  let clusterAt = null;
  if (cluster) {
    const cr = seededFrom(seed ^ 0x5bd1e995), fields = cluster.scales.map(([sz, wgt]) => [wrapNoise(Math.max(1, Math.round(tile / sz)), cr), wgt]), tw = fields.reduce((t, [, wgt]) => t + wgt, 0) || 1;
    clusterAt = (x, z) => { let f = 0; for (const [fn, wgt] of fields) f += fn(x, z) * wgt; return f / tw; };
  }
  const clusterPow = cluster ? (cluster.strength ?? 0.5) * 4 : 0, clusterRank = cluster ? (cluster.rank ?? 0.5) : 0;
  let covered = 0, stones = 0;
  const target = cover * N * N;
  for (const r of draws) {
    if (covered >= target) break;
    // its outline: a convex polygon (edge normals and their distances), stretched and turned, corners worn round (a soft max)
    // (a share of them water-worn, rounder in outline and section, when asked)
    const worn = rounded ? rnd() < rounded.share : false;
    const nk = sides[0] + Math.floor(rnd() * nSides), asp = 0.55 + 0.45 * rnd(), th = rnd() * Math.PI, ct = Math.cos(th), st = Math.sin(th);
    const edges = []; for (let e = 0; e < nk; e++) { const ang = (e + 0.25 + 0.5 * rnd()) / nk * Math.PI * 2; edges.push([Math.cos(ang), Math.sin(ang), 0.72 + 0.28 * rnd()]); }
    const rx = r / Math.sqrt(asp), rz = r * Math.sqrt(asp), w0 = wear[Math.floor(rnd() * wear.length)], w = worn ? Math.min(w0, rounded.wear ?? 4) : w0, inv = 1 / w, wInt = Number.isInteger(w) && w <= 64;
    const E = Float64Array.from(edges.flatMap(([nx, nz, h]) => [nx / h, nz / h]));
    // (the soft max of the edges' distances: the corners worn round; integer powers where they can be, for speed)
    // (past `lim`, known without the powers: the soft max is never under the largest of the distances)
    const gauge = (u, v, lim = Infinity) => {
      let mx = 0;
      for (let e = 0; e < E.length; e += 2) { const d = E[e] * u + E[e + 1] * v; if (d > mx) mx = d; }
      if (mx > lim * (1 + 1e-9)) return mx;
      let acc = 0;
      for (let e = 0; e < E.length; e += 2) { const d = E[e] * u + E[e + 1] * v; if (d > 0) { const d2 = d * d, d4 = d2 * d2, d6 = d4 * d2; acc += w === 6 ? d6 : w === 8 ? d4 * d4 : w === 10 ? d6 * d4 : wInt ? ipow(d, w) : d ** w; } }
      return acc > 0 ? acc ** inv : 0;
    };
    const hv = Math.min(height, r * (proud[0] + proud[1] * rnd())), top = 3 + 4 * rnd(), tu = (rnd() - 0.5) * 0.5, tv = (rnd() - 0.5) * 0.5;
    const p1 = rnd() * 6.3, p2 = rnd() * 6.3, p3 = rnd() * 6.3, rough = 0.04 + 0.06 * rnd();
    const lipHere = lip && r >= (lip.from ?? 0), lw = lipHere ? lipW : 0;
    const ext = Math.ceil(Math.max(rx, rz) * (1.45 + lw) / px) + 1;
    const local = (dx, dz) => { const x = dx * px, z = dz * px; return [(x * ct + z * st) / rx, (-x * st + z * ct) / rz]; };
    // up to `tries` places, the first where it overlaps little of what is there
    let best = null;
    for (let t = 0; t < tries && !best; t++) {
      const cx = rnd() * N, cz = rnd() * N; let hit = 0, tot = 0;
      for (let dz = -ext; dz <= ext; dz += 2) for (let dx = -ext; dx <= ext; dx += 2) {
        const [u, v] = local(dx, dz); if (gauge(u, v, 1) > 1) continue;
        tot++; const i = ((Math.floor(cx + dx) % N) + N) % N, j = ((Math.floor(cz + dz) % N) + N) % N; if (owner[j * N + i] >= 0) hit++;
      }
      if (tot && hit / tot < overlap && (!clusterAt || rnd() < clusterAt(cx / N, cz / N) ** clusterPow)) best = [cx, cz];
    }
    if (!best) continue;
    // (its rank: a draw and its size, smaller ranked higher; with one radius for all, every size the middle's)
    const [cx, cz] = best, k = stones++, rk0 = Math.min(1, Math.max(0, 0.65 * rnd() + 0.35 * (r1 > r0 ? 1 - (r - r0) / (r1 - r0) : 0.5))), hk = rnd();
    const rk = clusterAt ? Math.min(1, Math.max(0, rk0 * (1 - clusterRank) + (1 - clusterAt(cx / N, cz / N)) * clusterRank)) : rk0;
    // its kind and colour
    const pick = rnd() * cum[cum.length - 1], kind = Math.max(0, cum.findIndex(c => pick <= c)), P = palette[kind], ca = P.from, cb = P.to, mixv = rnd();
    const base = jitter ? jittered([0, 1, 2].map(c => toLin(ca[c] * (1 - mixv) + cb[c] * mixv)), jitter, rnd) : [0, 1, 2].map(c => toLin(ca[c] * (1 - mixv) + cb[c] * mixv) * (0.9 + 0.2 * rnd())), vf = (P.varnish ?? 0) * (0.4 + 0.6 * rnd()), speck = !!P.speckle;
    // (a dome: the stone's full thickness, of which bury is under the sand, so hv shows; the gauge where it meets the sand)
    const rd = worn ? draw2(rounded.round ?? [2, 0.5], rnd) : round ? draw2(round, rnd) : 0, bu = bury ? draw2(bury, rnd) : 0, fu = facets && !worn ? [rnd() * 6.3, rnd() * 6.3, rnd() * 6.3] : null;
    // (desert varnish on a share of them: a coat on their exposed tops, brown to dark brown, its strength their own)
    const coated = coat ? rnd() < coat.share : false, cs = coated ? draw2(coat.strength ?? [0.3, 0.6], rnd) : 0, cm = coated ? rnd() : 0;
    const coatLin = coated ? [0, 1, 2].map(c => toLin(coat.from[c] * (1 - cm) + coat.to[c] * cm)) : null, coatTop = coat ? coat.top ?? 2 : 0;
    const dEdge = profile === 'dome' ? (1 - bu * bu) ** (1 / rd) : bu > 0 ? (1 - bu * bu) ** (1 / top) : 1;
    for (let dz = -ext; dz <= ext; dz++) for (let dx = -ext; dx <= ext; dx++) {
      const lim = lipHere ? dEdge + lw : 1, [u, v] = local(dx, dz), d = gauge(u, v, lim);
      if (d >= lim) continue;
      const i = ((Math.floor(cx + dx) % N) + N) % N, j = ((Math.floor(cz + dz) % N) + N) % N, oo = j * N + i;
      // (the sand pushed up against it: a lip from where it meets the sand outward, highest at its foot; drawn in the stones'
      // height, as sand (no colour), with the stone's rank round it, so it is thinned with its stone)
      if (lipHere && d >= dEdge) { if (owner[oo] < 0) { const t = (d - dEdge) / lw, lv = hv * lip.share * (1 - t) * (1 - t); if (lv > H[oo]) { H[oo] = lv; owner[oo] = -3; rank[oo] = rk; } } continue; }
      let h, prof;
      if (profile === 'dome') {
        // (a rounded lens, rd its shoulders' exponent (2 an ellipse, more a flatter top), its foot under the sand; facets
        // fold its faces into a few planes)
        const full = Math.sqrt(Math.max(0, 1 - d ** rd)), vis = Math.max(0, (full - bu) / (1 - bu));
        const lump = Math.sin(u * 2.1 + p1) + Math.sin(v * 1.7 + p2) + Math.sin((u + v) * 1.3 + p3), facet = fu ? facets * 0.25 * (tri(u * 0.9 + fu[0]) + tri(v * 0.8 + fu[1]) + tri((u - v) * 0.7 + fu[2])) / 3 : 0;
        // (its foot rounded over a few texels, so the march never meets a cliff a texel wide and stipples its outline)
        const rimW = Math.min(0.5, rimPx * px / Math.min(rx, rz)), rimT = Math.min(1, (dEdge - d) / rimW), soft = rimT * rimT * (3 - 2 * rimT);
        prof = vis * soft; h = hv * prof * Math.max(0.4, 1 + tu * u + tv * v) * (1 + rough * lump / 3 + facet);
        // (and where it has a lip, the lip runs on under its foot: no groove between the stone and the sand banked on it)
        if (lipHere) h = Math.max(h, hv * lip.share);
      } else {
        // (its faces in a few broad, gentle facets: three low waves across it, not a ripple; its rim sloping over a few texels,
        // so a march through the tile never sees a cliff a texel wide)
        const rimW = Math.min(0.5, rimPx * px / Math.min(rx, rz)), rimT = Math.min(1, (1 - d) / rimW), lump = Math.sin(u * 2.1 + p1) + Math.sin(v * 1.7 + p2) + Math.sin((u + v) * 1.3 + p3);
        prof = Math.sqrt(Math.max(0, 1 - d ** top)) * rimT * rimT * (3 - 2 * rimT); h = hv * prof * Math.max(0.4, 1 + tu * u + tv * v) * (1 + rough * lump / 3);
        if (bu > 0) { h = Math.max(0, (h - hv * bu) / (1 - bu)); prof = h / hv; }
      }
      if (h <= 0) continue;
      if (h > H[oo]) {
        if (owner[oo] < 0) covered++;
        H[oo] = h; owner[oo] = k; rank[oo] = rk; hash[oo] = hk;
        // (varnish darkens the exposed top; the sides, scoured by sand, are paler; granite is speckled with its crystals)
        const shade = (1 - varnish * vf * prof ** 2) * (1 + 0.03 * (1 - prof)), sp = speck ? (rnd() < 0.12 ? 0.35 : rnd() < 0.15 ? 1.6 : 0.9 + 0.2 * rnd()) : 0.93 + 0.14 * rnd();
        for (let c = 0; c < 3; c++) col[oo * 3 + c] = base[c] * shade * sp;
        if (coatLin) { const pc = Math.min(1, prof), k = cs * (Number.isInteger(coatTop) ? ipow(pc, coatTop) : pc ** coatTop); for (let c = 0; c < 3; c++) col[oo * 3 + c] += (coatLin[c] * sp - col[oo * 3 + c]) * k; }
      }
    }
  }
  // grit: the fine fraction below the stones, grains a texel or two across in the stones' colours, their colour partly
  // showing (alpha), low, with ranks of their own, so they fill in between and go on into the sand's own texture
  let grits = 0;
  const gritAlpha = grit ? (grit.alpha ?? 0.7) : 0;
  // (a rank fill from the stones alone, when the grit's ranks are to follow its nearest stone's, so the grit round a
  // stone the density thins goes with it and leaves no ring)
  const fillFrom = (seedOf) => {
    const fr = Float32Array.from(rank), seen = new Uint8Array(N * N); let queue = [];
    for (let oo = 0; oo < N * N; oo++) if (seedOf(oo)) { seen[oo] = 1; queue.push(oo); }
    while (queue.length) {
      const next = [];
      for (const oo of queue) { const i = oo % N, j = (oo - i) / N; for (const q of [j * N + (i + 1) % N, j * N + (i + N - 1) % N, ((j + 1) % N) * N + i, ((j + N - 1) % N) * N + i]) if (!seen[q]) { seen[q] = 1; fr[q] = fr[oo]; next.push(q); } }
      queue = next;
    }
    return fr;
  };
  if (grit) {
    const gr = seededFrom((seed ^ 0x27d4eb2d) >>> 0), [gs0, gs1] = grit.size ?? [0.6, 0.9], gh = (grit.height ?? 0.08) * height, [gk0, gk1] = grit.rank ?? [0, 1];
    const follow = grit.follow ?? 0, near = follow > 0 ? fillFrom(oo => owner[oo] >= 0 || owner[oo] === -3) : null;
    const n = Math.min(STONE_LIMITS.draws, Math.round(grit.cover * N * N / (Math.PI * (gs0 + gs1 / 2) ** 2)));
    for (let k = 0; k < n; k++) {
      const cx = gr() * N, cz = gr() * N, rr = gs0 + gs1 * gr(), rk1 = gk0 + gk1 * gr();
      const rk = near ? follow * near[(((Math.floor(cz) % N) + N) % N) * N + (((Math.floor(cx) % N) + N) % N)] + (1 - follow) * rk1 : rk1;
      const pick = gr() * cum[cum.length - 1], P = palette[Math.max(0, cum.findIndex(c => pick <= c))], mv = gr();
      const c0 = [0, 1, 2].map(c => toLin(P.from[c] * (1 - mv) + P.to[c] * mv)), cc = jitter ? jittered(c0, jitter, gr) : c0.map(x => x * (0.85 + 0.3 * gr()));
      const e = Math.ceil(rr) + 1, i0 = Math.floor(cx), j0 = Math.floor(cz);
      let hit = false;
      for (let dz = -e; dz <= e; dz++) for (let dx = -e; dx <= e; dx++) {
        const d = Math.hypot(i0 + dx + 0.5 - cx, j0 + dz + 0.5 - cz); if (d >= rr) continue;
        const i = (((i0 + dx) % N) + N) % N, j = (((j0 + dz) % N) + N) % N, oo = j * N + i;
        if (owner[oo] >= 0 || owner[oo] === -3) continue;
        const h = gh * (1 - (d / rr) ** 2); if (h <= H[oo] && owner[oo] === -2) continue;
        H[oo] = Math.max(H[oo], h); owner[oo] = -2; rank[oo] = rk; hash[oo] = mv; for (let c = 0; c < 3; c++) col[oo * 3 + c] = cc[c]; hit = true;
      }
      if (hit) grits++;
    }
  }
  // the matrix: silt and sand, a fine grain at two scales (wrapping value noise)
  const vn = n => {
    const g = new Float32Array(n * n); for (let i = 0; i < n * n; i++) g[i] = rnd();
    return (x, z) => { const fx = x * n, fz = z * n, i = Math.floor(fx), j = Math.floor(fz), tx = fx - i, tz = fz - j, u = tx * tx * (3 - 2 * tx), v = tz * tz * (3 - 2 * tz);
      const at = (aa, b) => g[(((j + b) % n) + n) % n * n + (((i + aa) % n) + n) % n]; return (at(0, 0) * (1 - u) + at(1, 0) * u) * (1 - v) + (at(0, 1) * (1 - u) + at(1, 1) * u) * v; };
  };
  const n1 = vn(Math.max(1, Math.round(tile / grainSizes[0]))), n2 = vn(Math.max(1, Math.round(tile / grainSizes[1])));
  // (the sand between takes its nearest stone's rank, so a mip level, averaging a stone and the sand round it, keeps that
  // stone's rank: a breadth-first fill from every stone at once, wrapping)
  // (a lip (-3) keeps its own stone's rank, a grain (-2) its own)
  const fillRank = fillFrom(oo => owner[oo] >= 0 || owner[oo] === -2 || owner[oo] === -3);
  // occlusion: how much of the sky each texel sees past the stones round it (the height blurred over `radius` against its
  // own): dark at a stone's foot and its lower flanks, open on its top and on open sand; written in B instead of the hash
  let ao = null;
  if (occ) {
    const rb = Math.max(1, Math.round(occ.radius / px)), A = Float32Array.from(H), Bf = new Float32Array(N * N), depth = (occ.depth ?? 0.35) * height;
    const box = (src, dst, alongRows) => {
      for (let r = 0; r < N; r++) {
        let acc = 0; const at = c => (alongRows ? src[r * N + (((c % N) + N) % N)] : src[(((c % N) + N) % N) * N + r]);
        for (let c = -rb; c <= rb; c++) acc += at(c);
        for (let c = 0; c < N; c++) { if (alongRows) dst[r * N + c] = acc / (2 * rb + 1); else dst[c * N + r] = acc / (2 * rb + 1); acc += at(c + rb + 1) - at(c - rb); }
      }
    };
    box(A, Bf, true); box(Bf, A, false); box(A, Bf, true); box(Bf, A, false);
    ao = new Float32Array(N * N); for (let oo = 0; oo < N * N; oo++) ao[oo] = 1 - Math.min(1, Math.max(0, (A[oo] - H[oo]) / depth));
  }
  const data = new Uint8Array(N * N * 4), albedo = new Uint8Array(N * N * 4);
  const mean = [0, 0, 0];
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const oo = j * N + i, m = grainMix[0] * n1(i / N, j / N) + grainMix[1] * n2(i / N, j / N);
    data[oo * 4] = Math.round(Math.min(1, H[oo] / height) * 255); data[oo * 4 + 1] = Math.round(fillRank[oo] * 255); data[oo * 4 + 2] = Math.round((ao ? ao[oo] : hash[oo]) * 255); data[oo * 4 + 3] = Math.round(Math.min(1, Math.max(0, m)) * 255);
    if (owner[oo] >= 0) { for (let c = 0; c < 3; c++) { albedo[oo * 4 + c] = toS(col[oo * 3 + c]); mean[c] += col[oo * 3 + c]; } albedo[oo * 4 + 3] = 255; }
    else if (owner[oo] === -2) { for (let c = 0; c < 3; c++) albedo[oo * 4 + c] = Math.round(toS(col[oo * 3 + c]) * gritAlpha); albedo[oo * 4 + 3] = Math.round(255 * gritAlpha); }
  }
  // the cover kept at each density (a stone is kept where its rank is under the density)
  const hist = new Float64Array(65);
  for (let oo = 0; oo < N * N; oo++) if (owner[oo] >= 0) hist[Math.min(64, Math.floor(rank[oo] * 64))]++;
  const coverCurve = new Float64Array(66); for (let b = 0; b < 65; b++) coverCurve[b + 1] = coverCurve[b] + hist[b] / (N * N);
  return { data, albedo, size: N, tile, height, grain, stones, cover: covered / (N * N), coverCurve, coverAt: d => coverAt(coverCurve, d), mean: mean.map(v => v / Math.max(1, covered)), occlusion: !!ao, grits };
}

/** The share of a tile under kept stones at density d, from its coverCurve. */
export function coverAt(curve, d) { const x = Math.max(0, Math.min(1, d)) * 64, b = Math.floor(x); return curve[b] + (curve[Math.min(65, b + 1)] - curve[b]) * (x - b); }
/** coverAt sampled at 0, 1/n, ..., 1: the table pavedGround reads (a tile, or anything with a coverCurve). */
export function coverTable(t, n = 16) { finite('coverTable', 'n', n, { int: true, min: 1, max: 1024 }); return Array.from({ length: n + 1 }, (_, i) => coverAt(t.coverCurve, i / n)); }
