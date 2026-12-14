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
//     grainSizes, grainMix }) -> { data, albedo, size, tile, height, grain, stones, cover, coverAt(density), coverCurve, mean }
//   data:   Uint8Array RGBA: R the stone's height over the matrix / height, G its rank (the sand between takes its nearest
//           stone's, so a mip level keeps it), B a hash of the stone, A the matrix's grain (its height / grain)
//   albedo: Uint8Array RGBA: the stone's colour (sRGB) times its coverage, and its coverage (premultiplied, so a mip level
//           averages the stones' colours over the stones alone: colour = rgb / a)
//   coverAt(d): the share of the tile under kept stones at density d (coverCurve: the same as 65 bins, for a worker to send);
//   mean: the stones' mean colour (linear RGB), for the ground far off where a stone is smaller than a pixel
//   coverTable(tile, n = 16) -> n + 1 numbers: coverAt at 0, 1/n, ..., 1 (pavedGround's `cover`)
//
// A palette is a list of kinds: { share, from: [r, g, b], to: [r, g, b] (sRGB bytes: a stone of the kind takes a colour
// between them), varnish (0..1: how dark its exposed top goes), speckle (true for granite's crystals) }.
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
  grainSizes.forEach((g, i) => finite(W, `grainSizes[${i}]`, g, { min: tile / size, max: tile })); grainMix.forEach((g, i) => finite(W, `grainMix[${i}]`, g, { min: 0, max: 1 }));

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
  { let work = 0; for (const r of draws) { const e = 2 * Math.ceil(r / Math.sqrt(0.55) * 1.45 / px) + 3; work += e * e * (1 + tries / 4); } if (work > STONE_LIMITS.work) overLimit(`${W}: about ${work.toExponential(2)} texel visits, more than STONE_LIMITS.work (${STONE_LIMITS.work})`, 'Lower size, or the largest radius against the tile.'); }
  const cum = []; { let c = 0; for (const p of palette) cum.push(c += p.share); }
  const nSides = sides[1] - sides[0] + 1;
  let covered = 0, stones = 0;
  const target = cover * N * N;
  for (const r of draws) {
    if (covered >= target) break;
    // its outline: a convex polygon (edge normals and their distances), stretched and turned, corners worn round (a soft max)
    const nk = sides[0] + Math.floor(rnd() * nSides), asp = 0.55 + 0.45 * rnd(), th = rnd() * Math.PI, ct = Math.cos(th), st = Math.sin(th);
    const edges = []; for (let e = 0; e < nk; e++) { const ang = (e + 0.25 + 0.5 * rnd()) / nk * Math.PI * 2; edges.push([Math.cos(ang), Math.sin(ang), 0.72 + 0.28 * rnd()]); }
    const rx = r / Math.sqrt(asp), rz = r * Math.sqrt(asp), w = wear[Math.floor(rnd() * wear.length)], inv = 1 / w;
    const E = Float64Array.from(edges.flatMap(([nx, nz, h]) => [nx / h, nz / h]));
    // (the soft max of the edges' distances: the corners worn round; integer powers where they can be, for speed)
    const gauge = (u, v) => {
      let acc = 0;
      for (let e = 0; e < E.length; e += 2) { const d = E[e] * u + E[e + 1] * v; if (d > 0) { const d2 = d * d, d4 = d2 * d2, d6 = d4 * d2; acc += w === 6 ? d6 : w === 8 ? d4 * d4 : w === 10 ? d6 * d4 : d ** w; } }
      return acc > 0 ? acc ** inv : 0;
    };
    const hv = Math.min(height, r * (proud[0] + proud[1] * rnd())), top = 3 + 4 * rnd(), tu = (rnd() - 0.5) * 0.5, tv = (rnd() - 0.5) * 0.5;
    const p1 = rnd() * 6.3, p2 = rnd() * 6.3, p3 = rnd() * 6.3, rough = 0.04 + 0.06 * rnd();
    const ext = Math.ceil(Math.max(rx, rz) * 1.45 / px) + 1;
    const local = (dx, dz) => { const x = dx * px, z = dz * px; return [(x * ct + z * st) / rx, (-x * st + z * ct) / rz]; };
    // up to `tries` places, the first where it overlaps little of what is there
    let best = null;
    for (let t = 0; t < tries && !best; t++) {
      const cx = rnd() * N, cz = rnd() * N; let hit = 0, tot = 0;
      for (let dz = -ext; dz <= ext; dz += 2) for (let dx = -ext; dx <= ext; dx += 2) {
        const [u, v] = local(dx, dz); if (gauge(u, v) > 1) continue;
        tot++; const i = ((Math.floor(cx + dx) % N) + N) % N, j = ((Math.floor(cz + dz) % N) + N) % N; if (owner[j * N + i] >= 0) hit++;
      }
      if (tot && hit / tot < overlap) best = [cx, cz];
    }
    if (!best) continue;
    const [cx, cz] = best, k = stones++, rk = Math.min(1, Math.max(0, 0.65 * rnd() + 0.35 * (1 - (r - r0) / (r1 - r0)))), hk = rnd();
    // its kind and colour
    const pick = rnd() * cum[cum.length - 1], kind = Math.max(0, cum.findIndex(c => pick <= c)), P = palette[kind], ca = P.from, cb = P.to, mixv = rnd();
    const base = [0, 1, 2].map(c => toLin(ca[c] * (1 - mixv) + cb[c] * mixv) * (0.9 + 0.2 * rnd())), vf = (P.varnish ?? 0) * (0.4 + 0.6 * rnd()), speck = !!P.speckle;
    for (let dz = -ext; dz <= ext; dz++) for (let dx = -ext; dx <= ext; dx++) {
      const [u, v] = local(dx, dz), d = gauge(u, v);
      if (d >= 1) continue;
      // (its faces in a few broad, gentle facets: three low waves across it, not a ripple; its rim sloping over a few texels,
      // so a march through the tile never sees a cliff a texel wide)
      const rimW = Math.min(0.5, 2.6 * px / Math.min(rx, rz)), rimT = Math.min(1, (1 - d) / rimW), prof = Math.sqrt(Math.max(0, 1 - d ** top)) * rimT * rimT * (3 - 2 * rimT), lump = Math.sin(u * 2.1 + p1) + Math.sin(v * 1.7 + p2) + Math.sin((u + v) * 1.3 + p3), h = hv * prof * Math.max(0.4, 1 + tu * u + tv * v) * (1 + rough * lump / 3);
      const i = ((Math.floor(cx + dx) % N) + N) % N, j = ((Math.floor(cz + dz) % N) + N) % N, oo = j * N + i;
      if (h > H[oo]) {
        if (owner[oo] < 0) covered++;
        H[oo] = h; owner[oo] = k; rank[oo] = rk; hash[oo] = hk;
        // (varnish darkens the exposed top; the sides, scoured by sand, are paler; granite is speckled with its crystals)
        const shade = (1 - varnish * vf * prof ** 2) * (1 + 0.03 * (1 - prof)), sp = speck ? (rnd() < 0.12 ? 0.35 : rnd() < 0.15 ? 1.6 : 0.9 + 0.2 * rnd()) : 0.93 + 0.14 * rnd();
        for (let c = 0; c < 3; c++) col[oo * 3 + c] = base[c] * shade * sp;
      }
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
  const fillRank = Float32Array.from(rank), seen = new Uint8Array(N * N); let queue = [];
  for (let oo = 0; oo < N * N; oo++) if (owner[oo] >= 0) { seen[oo] = 1; queue.push(oo); }
  while (queue.length) {
    const next = [];
    for (const oo of queue) { const i = oo % N, j = (oo - i) / N; for (const q of [j * N + (i + 1) % N, j * N + (i + N - 1) % N, ((j + 1) % N) * N + i, ((j + N - 1) % N) * N + i]) if (!seen[q]) { seen[q] = 1; fillRank[q] = fillRank[oo]; next.push(q); } }
    queue = next;
  }
  const data = new Uint8Array(N * N * 4), albedo = new Uint8Array(N * N * 4);
  const mean = [0, 0, 0];
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const oo = j * N + i, m = grainMix[0] * n1(i / N, j / N) + grainMix[1] * n2(i / N, j / N);
    data[oo * 4] = Math.round(Math.min(1, H[oo] / height) * 255); data[oo * 4 + 1] = Math.round(fillRank[oo] * 255); data[oo * 4 + 2] = Math.round(hash[oo] * 255); data[oo * 4 + 3] = Math.round(Math.min(1, Math.max(0, m)) * 255);
    if (owner[oo] >= 0) { for (let c = 0; c < 3; c++) { albedo[oo * 4 + c] = toS(col[oo * 3 + c]); mean[c] += col[oo * 3 + c]; } albedo[oo * 4 + 3] = 255; }
  }
  // the cover kept at each density (a stone is kept where its rank is under the density)
  const hist = new Float64Array(65);
  for (let oo = 0; oo < N * N; oo++) if (owner[oo] >= 0) hist[Math.min(64, Math.floor(rank[oo] * 64))]++;
  const coverCurve = new Float64Array(66); for (let b = 0; b < 65; b++) coverCurve[b + 1] = coverCurve[b] + hist[b] / (N * N);
  return { data, albedo, size: N, tile, height, grain, stones, cover: covered / (N * N), coverCurve, coverAt: d => coverAt(coverCurve, d), mean: mean.map(v => v / Math.max(1, covered)) };
}

/** The share of a tile under kept stones at density d, from its coverCurve. */
export function coverAt(curve, d) { const x = Math.max(0, Math.min(1, d)) * 64, b = Math.floor(x); return curve[b] + (curve[Math.min(65, b + 1)] - curve[b]) * (x - b); }
/** coverAt sampled at 0, 1/n, ..., 1: the table pavedGround reads (a tile, or anything with a coverCurve). */
export function coverTable(t, n = 16) { finite('coverTable', 'n', n, { int: true, min: 1, max: 1024 }); return Array.from({ length: n + 1 }, (_, i) => coverAt(t.coverCurve, i / n)); }
