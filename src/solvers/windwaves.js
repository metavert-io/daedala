// Origin: Swash (https://github.com/Zicore/swash, MIT, Copyright (c) 2026 Zicore; see THIRD_PARTY_NOTICES.md), version of
// 2026-12-20 (commit 339d120): src/ocean/WindWaves.ts and src/ocean/windwaves.wgsl. Taken from it: the cascades (periodic
// tiles of non-commensurate size, each turned, each carrying its own band of wavenumbers, split where both neighbours
// resolve it: layoutBands, PATCHES, TURNS, FINEST), the packing of eight real fields into four complex transforms, the
// Hermitian time step (waves run along +k), the finite-depth stretch of the horizontal displacement, whole numbers of
// cycles a loop, the fold of the displaced surface, the slope with respect to the displaced position, the mix of fixed and
// Rayleigh amplitudes, and the whitecaps (Monahan and O'Muircheartaigh 1980 cover, the crest threshold placed from the
// band's elevation and compression statistics, foam decaying over 3.85 s).
// Changes from the original:
//   2026-12-20  three.js TSL instead of raw WGSL; a radix-2 Stockham FFT, one dispatch a stage (Govindaraju et al. 2008),
//               instead of the radix-4 transform in workgroup memory; the initial amplitudes are made on the CPU, so a CPU
//               direct sum of the same modes (heightAt, displacementAt) gives the GPU's answer for checks; no mip chains
//               or gusts. The spectrum is Daedala's own (ocean.js): JONSWAP in frequency for the wind and fetch, spread as
//               cos^2 about the wind, scaled to JONSWAP's growth law for Hs, instead of Elfouhaily's wavenumber spectrum
//               fitted to Cox and Munk; so the cascades carry exactly what ocean.js's Gerstner waves leave out above its
//               `cutoff`, and the two together are one sea.
//
// Wind waves shorter than a cutoff (default 8 m), as an inverse FFT over a few periodic tiles each frame, beside the Gerstner
// sea of ocean.js (createOcean({ cutoff }) keeps the waves longer than the cutoff and the swell). Every mode obeys the
// dispersion relation of gravity-capillary waves at the depth, w^2 = (g k + (sigma / rho) k^3) tanh(k d) (sigma / rho for
// sea water: 7.1e-5 m^3/s^2, the slowest wave 1.7 cm long), rounded to a whole number of cycles in `loop` seconds so the sea
// repeats exactly and its phases never lose precision.
//
// createWindWaves(renderer, { wind (m/s at 10 m), heading (radians, the way it blows: 0 = +x, pi/2 = +z), fetch (m),
//   depth (m; Infinity deep), cutoff (m), size (256 or 512 texels a tile), cascades (3 or 4), choppiness (1: physical
//   horizontal displacement), seed, rayleigh (0..1, how much of each amplitude is drawn from Rayleigh's distribution, the
//   rest fixed at its mean: 0.4), whitecaps (a multiple of the cover for the wind, 1), loop (s, 1024), gravity,
//   slopes ('measured-tail': the growth law's height and long waves kept, only the shorter ones as steep, and as spread, as Elfouhaily
//   et al. 1997 have them; without it the growth law's own, which at 7 m/s over 2 km is steeper than the measured sea),
//   confused (0..1, 0): this share of every wave's energy runs in all directions alike instead of with the wind, as off a rocky shore that
//   throws waves back: short crests in place of long ones; the height and the summed slopes stay) })
// -> { stats, bands, modes, setWind(speed, heading?), step(t), textures: [{ displacement, slope }] per cascade,
//      tsl: { displacement(xz), slope(xz), foam(xz) } (summed over the cascades at the last step's time, from the textures),
//      readback() -> { at(x, z) -> [dx, dy, dz], fields per cascade }, heightAt(x, z, t), displacementAt(x, z, t) (CPU direct
//      sums, slow: checks only), variance(t) (Parseval: the exact spatial variance of each cascade at t) }
// Textures per cascade (half float, repeat; tile coordinates uv = R(-turn) (x, z) / patch):
//   displacement  x, y, z offset in metres (world axes), fold (1 undisturbed, < 0 overturned)
//   slope         dh/dx, dh/dz (world axes, at the displaced point), foam (0..1), height
import * as THREE from 'three/webgpu';
import { Fn, float, int, vec2, vec4, instancedArray, instanceIndex, uniform, uniformArray, cos, sin, max, min, smoothstep, sqrt, textureStore, texture, ivec2 } from 'three/tsl';
import { jonswap } from './ocean.js';
import { measuredSpectrum } from './slopes.js';

const TAU = Math.PI * 2;
/** Surface tension over density of sea water, m^3/s^2 (0.073 N/m over 1025 kg/m^3). */
export const SIGMA_RHO = 7.1e-5;
/** Tile edges in metres (Swash): ratios deliberately odd, so the tiles never line up. */
export const PATCHES = { 3: [61.7, 10.13, 1.637], 4: [61.7, 17.93, 5.231, 1.517] };
/** Each tile's turn in radians (Swash): keeps the tile grids off the axes and off each other. */
export const TURNS = [0.37, -0.61, 1.12, -1.43];
/** Pixels a wavelength at the short end of the last cascade (Swash). */
const FINEST = 3;
/** Foam a breaking crest leaves fades by e in this many seconds (Swash: 3.85 s in salt water, after Monahan). */
const FOAM_LIFE = 3.85;
/** Share of the wanted whitecap cover breaking at any moment, the rest foam left behind (Swash, calibrated by reading back
 *  its cover). */
const ACTIVE_SHARE = 0.12;

/** Angular frequency of a free wave of wavenumber k (rad/m) at depth d, with surface tension. */
export function dispersion(k, d = Infinity, g = 9.81) {
  const t = Number.isFinite(d) ? Math.tanh(Math.min(k * d, 20)) : 1;
  return Math.sqrt((g * k + SIGMA_RHO * k * k * k) * t);
}
/** dw/dk, the group velocity, of the same waves. */
export function groupVelocity(k, d = Infinity, g = 9.81) {
  const kd = Number.isFinite(d) ? Math.min(k * d, 20) : 20, t = Math.tanh(kd), w = dispersion(k, d, g);
  const dt = Number.isFinite(d) && kd < 20 ? d * (1 - t * t) : 0;
  return ((g + 3 * SIGMA_RHO * k * k) * t + (g * k + SIGMA_RHO * k ** 3) * dt) / (2 * w);
}

// JONSWAP's growth law for the significant height (as ocean.js scales its sea): g Hs / U^2 = 0.0016 (g F / U^2)^(1/2)
export const growthHs = (U, F, g = 9.81) => 0.0016 * Math.sqrt(g * F / (U * U)) * U * U / g;

/** The integral of a JONSWAP spectrum S(w) from w0 to w1 (rad/s; w1 Infinity: the whole tail), m^2. */
export function spectrumIntegral(S, wp, w0 = 0, w1 = Infinity) {
  // log-spaced midpoints from 0.3 wp (the spectrum is under 1e-20 of its peak below it) to 60 wp, then the w^-5 tail exactly
  const a = Math.max(w0, 0.3 * wp), top = 60 * wp, b = Math.min(w1, top);
  let sum = 0;
  if (b > a) { const n = 4000, r = Math.log(b / a) / n; for (let i = 0; i < n; i++) { const w = a * Math.exp((i + 0.5) * r); sum += S(w) * w * r; } }
  if (w1 > top) { const lo = Math.max(top, w0), s = S(lo) * lo ** 5; sum += Number.isFinite(w1) ? s / 4 * (lo ** -4 - w1 ** -4) : s / 4 * lo ** -4; }
  return sum;
}

/** The sea's frequency spectrum, scaled to the growth law: { S(w) (m^2 s), wp, Hs, norm }. The shape is JONSWAP's for the wind
 *  and fetch (Hasselmann et al. 1973; ocean.js jonswap), its integral scaled so 4 sqrt(m0) is the growth law's Hs. */
export function seaSpectrum(wind, fetch, g = 9.81) {
  const U = Math.max(wind, 0.5), J = jonswap(U, fetch, g), Hs = growthHs(U, fetch, g), m0 = spectrumIntegral(J.S, J.wp);
  const norm = (Hs / 4) ** 2 / m0;
  return { S: w => norm * J.S(w), wp: J.wp, Tp: TAU / J.wp, Hs, norm };
}

/** Bands of the cascades (Swash's layoutBands): [{ patch (m), turn, from, to (rad/m) }]. Every band is cut to the waves
 *  shorter than the cutoff (k >= 2 pi / cutoff); a band the cutoff leaves nothing of has from = to: no modes, no energy. */
export function layoutBands(size, cascades, cutoff) {
  const patches = PATCHES[cascades];
  if (!patches) throw new Error(`windwaves: cascades must be 3 or 4, got ${cascades}`);
  const kc = TAU / cutoff;
  let edge = kc;
  return patches.map((patch, i) => {
    const next = patches[i + 1];
    // split where both neighbours do equally well: enough pixels a wave here, enough waves a tile there
    const pixels = next ? Math.sqrt(size / (2.6 * (patch / next))) : FINEST;
    const to = TAU * size / (pixels * patch), from = Math.min(Math.max(edge, kc), to), band = { patch, turn: TURNS[i], from, to };
    edge = to;
    return band;
  });
}

// a lower quantile of the standard normal (Swash: Abramowitz and Stegun 26.2.23, tails only)
function lowerQuantile(p) {
  const q = Math.sqrt(-2 * Math.log(Math.min(Math.max(p, 1e-12), 0.5)));
  return -(q - (2.515517 + 0.802853 * q + 0.010328 * q * q) / (1 + 1.432788 * q + 0.189269 * q * q + 0.001308 * q ** 3));
}
/** Whitecap cover (a share of the sea's area) for a wind speed (Monahan and O'Muircheartaigh 1980): all foam, and active crests. */
export const whitecapCover = U => ({ total: 3.84e-6 * U ** 3.41, active: 2.98e-7 * U ** 4.04 });
function rng(seed) { let a = (seed >>> 0) ^ 0x51ed270b; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/** The wind sea's modes on the cascades' lattices, made on the CPU (createWindWaves uses them; tests read them).
 *  { bands, size, kx, kz, w, stretch, h0 (re, im of h0(k), then re, im of conj(h0(-k)), 4 a texel), expected (variance per
 *  band, m^2: the spectrum's integral over it), lattice (the sum of the modes' mean variance per band, m^2) } */
export function windModes(o = {}) {
  const g = o.gravity ?? 9.81, N = o.size ?? 256, C = o.cascades ?? 3, d = o.depth ?? Infinity, cutoff = o.cutoff ?? 8;
  if (N !== 256 && N !== 512 && N !== 128) throw new Error(`windwaves: size must be 128, 256 or 512, got ${N}`);
  const bands = layoutBands(N, C, cutoff), heading = o.heading ?? 0, loop = o.loop ?? 1024, mix = o.rayleigh ?? 0.4;
  const sea = seaSpectrum(o.wind ?? 8, o.fetch ?? 20000, g), r = rng(o.seed ?? 1);
  const M = N * N * C, kx = new Float32Array(M), kz = new Float32Array(M), w = new Float32Array(M), stretch = new Float32Array(M);
  const amp = new Float32Array(M * 2);   // h0(k): re, im
  const expected = [], lattice = [];
  // the directional variance spectrum per unit area of wavenumber: Psi(k) = S(w) D(theta) (dw/dk) / k, D = (2 / pi) cos^2 about
  // the wind (as ocean.js spreads its sea), nothing against it
  // (slopes 'measured-tail': the growth law as it is about the peak, where it was measured, so the sea's height is its own; the shorter waves
  // by the spectrum of Elfouhaily et al. 1997 for this wind and fetch, its steepness and its spread about the wind, all of them from a quarter
  // of the peak's length down; between, one handed to the other over the log of the wavenumber (chosen: twice the peak's frequency, up to where
  // JONSWAP's shape is commonly fitted). Its spread is even both ways along the wind: all of it is put downwind, which has the same slopes)
  const tail = o.slopes === 'measured-tail' ? measuredSpectrum(o.wind ?? 8, o.fetch ?? 20000) : null, kPeak = sea.wp * sea.wp / g;
  const short = k => { const u = Math.min(1, Math.max(0, Math.log(k / kPeak) / Math.log(4))); return u * u * (3 - 2 * u); };
  const blown = (k, th) => {
    const c = Math.cos(th - heading); if (c <= 0) return 0;
    const own = sea.S(dispersion(k, d, g)) * (2 / Math.PI) * c * c * groupVelocity(k, d, g) / k, w = tail ? short(k) : 0; if (!w) return own;
    const { B, spread } = tail.at(k); return own * (1 - w) + w * B / k ** 4 * (1 + spread * (2 * c * c - 1)) / Math.PI;
  };
  // (a confused sea: the energy of all directions together, shared out evenly)
  const confused = Math.min(1, Math.max(0, o.confused ?? 0));
  const all = k => { const w = tail ? short(k) : 0; return sea.S(dispersion(k, d, g)) * groupVelocity(k, d, g) / k * (1 - w) + (w ? w * tail.at(k).B / k ** 4 : 0); };
  const psi = confused ? (k, th) => blown(k, th) * (1 - confused) + all(k) * confused / TAU : blown;
  bands.forEach((b, c) => {
    const dk = TAU / b.patch, cr = Math.cos(b.turn), sr = Math.sin(b.turn);
    let sumL = 0;
    for (let z = 0; z < N; z++) for (let x = 0; x < N; x++) {
      const e = (c * N + z) * N + x, nx = x < N / 2 ? x : x - N, nz = z < N / 2 ? z : z - N;
      const KX = (nx * cr - nz * sr) * dk, KZ = (nx * sr + nz * cr) * dk, k = Math.hypot(KX, KZ);
      kx[e] = KX; kz[e] = KZ;
      const u1 = r(), u2 = r();   // (drawn for every texel, in order, so a seed gives the same sea whatever the wind)
      if (!(k >= b.from && k < b.to)) continue;
      const om = dispersion(k, d, g), cycles = Math.round(om * loop / TAU);
      w[e] = cycles * TAU / loop;
      stretch[e] = 1 / (k * (Number.isFinite(d) ? Math.tanh(Math.min(k * d, 20)) : 1));
      const P = psi(k, Math.atan2(KZ, KX)) * dk * dk;   // the mode's mean variance
      sumL += P;
      const ray = (1 - mix) + mix * -Math.log(Math.max(u2, 1e-4)), a = Math.sqrt(0.5 * P * ray);
      amp[e * 2] = a * Math.cos(TAU * u1); amp[e * 2 + 1] = a * Math.sin(TAU * u1);
    }
    lattice.push(sumL);
    // the continuous integral over the band's annulus (all directions): the shape, before the lattice samples it
    const n = 600, lr = Math.log(b.to / b.from) / n; let sumC = 0;
    for (let i = 0; i < n; i++) { const k = b.from * Math.exp((i + 0.5) * lr); const w = tail ? short(k) : 0; sumC += (sea.S(dispersion(k, d, g)) * groupVelocity(k, d, g) * (1 - w) + (w ? w * tail.at(k).B / k ** 3 : 0)) * k * lr; }
    expected.push(sumC);
  });
  const slopes = tail ? { tail: true, from: TAU / kPeak, whole: TAU / kPeak / 4 } : null;
  if (o.slopes && !tail) throw new Error(`windwaves: slopes must be 'measured-tail' or left out, got ${o.slopes}`);
  const h0 = new Float32Array(M * 4);
  for (let c = 0; c < C; c++) for (let z = 0; z < N; z++) for (let x = 0; x < N; x++) {
    const e = (c * N + z) * N + x, m = (c * N + (N - z) % N) * N + (N - x) % N;
    h0[e * 4] = amp[e * 2]; h0[e * 4 + 1] = amp[e * 2 + 1]; h0[e * 4 + 2] = amp[m * 2]; h0[e * 4 + 3] = -amp[m * 2 + 1];
  }
  return { bands, size: N, cascades: C, depth: d, loop, kx, kz, w, stretch, h0, sea, expected, lattice, heading, cutoff, wind: o.wind ?? 8, slopes };
}

// h~(k, t) = h0(k) e^{-i w t} + conj(h0(-k)) e^{i w t}, given the phase w t: [re, im]
function tilde(h0, e, ph) {
  const c = Math.cos(ph), s = Math.sin(ph);
  return [(h0[e * 4] + h0[e * 4 + 2]) * c + (h0[e * 4 + 1] - h0[e * 4 + 3]) * s, (h0[e * 4 + 1] + h0[e * 4 + 3]) * c + (h0[e * 4 + 2] - h0[e * 4]) * s];
}

export function createWindWaves(renderer, o = {}) {
  const g = o.gravity ?? 9.81, N = o.size ?? 256, C = o.cascades ?? 3, M = N * N * C, H = N / 2, LOG = Math.log2(N);
  let modes = windModes(o), chop = o.choppiness ?? 1, whitecaps = o.whitecaps ?? 1;
  const { bands, loop } = modes;
  // (the tile whose waves entrain air: the one whose modes carry the most of the cascades' variance, as they are made: the
  // largest, Swash's, unless the cutoff has left it a sliver with few waves or none)
  const bandVariance = bands.map((_, c) => { let v = 0; for (let e = c * N * N; e < (c + 1) * N * N; e++) v += 2 * (modes.h0[e * 4] ** 2 + modes.h0[e * 4 + 1] ** 2); return v; });
  const foamBand = bandVariance.reduce((best, v, c) => (v > bandVariance[best] ? c : best), 0);
  const stats = {};

  // ---- buffers: the modes (kx, kz, w, stretch) and h0, two ping-pong pairs of four complex numbers a texel, the foam
  const KW = instancedArray(new Float32Array(M * 4), 'vec4').toReadOnly(), H0 = instancedArray(new Float32Array(M * 4), 'vec4').toReadOnly();
  const A = [instancedArray(M, 'vec4'), instancedArray(M, 'vec4')], B = [instancedArray(M, 'vec4'), instancedArray(M, 'vec4')];
  const FOAM = instancedArray(M, 'float');
  const U = { turns: uniform(0), chop: uniform(chop), decay: uniform(1) };
  const CREST = uniformArray(bands.map(() => new THREE.Vector4(0, 0, 1000, 0)), 'vec4');

  function upload() {
    const kw = KW.value.array, h = H0.value.array;
    for (let e = 0; e < M; e++) { kw[e * 4] = modes.kx[e]; kw[e * 4 + 1] = modes.kz[e]; kw[e * 4 + 2] = modes.w[e]; kw[e * 4 + 3] = modes.stretch[e]; }
    h.set(modes.h0);
    KW.value.needsUpdate = true; H0.value.needsUpdate = true;
    // statistics: per band its variance and the elevation/compression statistics a crest is judged by (from the modes' mean
    // variances, so they hold for this sea: Swash integrates its spectrum instead)
    const per = bands.map(() => ({ elevation: 0, compression: 0, peaking: 0 }));
    for (let e = 0; e < M; e++) {
      const P = 2 * (modes.h0[e * 4] ** 2 + modes.h0[e * 4 + 1] ** 2); if (!P) continue;
      const c = Math.floor(e / (N * N)), k = Math.hypot(modes.kx[e], modes.kz[e]), s = modes.stretch[e] * k;
      per[c].elevation += P; per[c].compression += P * (k * s) ** 2; per[c].peaking += P * k * s;
    }
    const U10 = Math.max(o.wind ?? 8, 0.5);
    // the share of the cover breaking at any moment (Swash's 0.12, read back on the largest tile of the default 8 m cutoff), for
    // another band: the foam left behind is what breaking crests stamp over their foam's life, and a crest dwells over a point
    // for about its wave's period, so with W the cover, active = 1 / (1 + (1 / 0.12 - 1) p), p the reference band's mean period
    // over this one's (energy-weighted, from the spectrum; 1 for that band itself)
    const meanW = (from, to) => { if (!(to > from)) return 0; const n = 400, lr = Math.log(to / from) / n; let a = 0, b = 0; for (let j = 0; j < n; j++) { const k = from * Math.exp((j + 0.5) * lr), w = dispersion(k, modes.depth, g), e = modes.sea.S(w) * groupVelocity(k, modes.depth, g) * k * lr; a += e; b += e * w; } return a > 0 ? b / a : 0; };
    const ref = layoutBands(N, C, 8)[0], wRef = meanW(ref.from, ref.to);
    const activeShare = b => { const wb = meanW(b.from, b.to), p = wRef > 0 && wb > 0 ? wb / wRef : 1; return 1 / (1 + (1 / ACTIVE_SHARE - 1) * p); };
    const onset = Math.min(Math.max((U10 - 5) / 3, 0), 1), cover = whitecapCover(U10).total * whitecaps * onset * onset * (3 - 2 * onset);
    // a crest breaks where it is both high and compressed (Swash): both are normal with known variances, so the threshold sits
    // where the wanted share of the surface passes it; only one tile's waves entrain air (foamBand: the one carrying the most)
    bands.forEach((b, i) => {
      const p = per[i];
      if (i !== foamBand || cover <= 0 || !(p.elevation > 0)) { CREST.array[i].set(0, 0, 1000, 0); return; }
      const height = Math.sqrt(p.elevation), squeeze = Math.sqrt(p.compression), both = Math.sqrt(2 + 2 * p.peaking / (height * squeeze));
      CREST.array[i].set(1 / (height * both), 1 / (squeeze * both), -lowerQuantile(cover * activeShare(b)), 1);
    });
    const variance = per.reduce((t, p) => t + p.elevation, 0);
    Object.assign(stats, {
      Hs: 4 * Math.sqrt(variance), HsSea: modes.sea.Hs, Tp: modes.sea.Tp, cutoff: modes.cutoff, whitecaps: cover,
      share: variance / (modes.sea.Hs / 4) ** 2,
      bands: bands.map((b, i) => ({ patch: b.patch, longest: TAU / b.from, shortest: TAU / b.to, variance: per[i].elevation, expected: modes.expected[i] })),
    });
  }
  upload();

  // ---- pass 1: every wave at the time, the eight fields packed into four complex numbers (two vec4s)
  // a = (Dx + i Dz, h + i dDx/dz), b = (dh/dx + i dh/dz, dDx/dx + i dDz/dz)
  const spectral = Fn(() => {
    const e = instanceIndex, kw = KW.element(e), h0 = H0.element(e);
    // whole numbers of cycles a loop: phase = 2 pi fract(cycles * turns), cycles = w loop / 2 pi
    const cyc = kw.z.mul(loop / TAU), ph = cyc.mul(U.turns).fract().mul(TAU), c = cos(ph), s = sin(ph);
    const h = vec2(h0.x.add(h0.z).mul(c).add(h0.y.sub(h0.w).mul(s)), h0.y.add(h0.w).mul(c).add(h0.z.sub(h0.x).mul(s)));
    const ih = vec2(h.y.negate(), h.x), kx = kw.x, kz = kw.y, st = kw.w;
    // D~ = i k / (k tanh kd) h~; slope~ = i k h~; dD/dx~ = - kx kx stretch h~ (and so on)
    const Dx = ih.mul(kx).mul(st), Dz = ih.mul(kz).mul(st), Dxz = h.mul(kx.mul(kz).mul(st).negate());
    const Sx = ih.mul(kx), Sz = ih.mul(kz), Dxx = h.mul(kx.mul(kx).mul(st).negate()), Dzz = h.mul(kz.mul(kz).mul(st).negate());
    // p + i q for two real fields p, q (their spectra P, Q): (P.re - Q.im, P.im + Q.re)
    const pack = (P, Q) => vec2(P.x.sub(Q.y), P.y.add(Q.x));
    A[0].element(e).assign(vec4(pack(Dx, Dz), pack(h, Dxz)));
    B[0].element(e).assign(vec4(pack(Sx, Sz), pack(Dxx, Dzz)));
  })().compute(M);

  // ---- the inverse FFT: radix-2 Stockham stages, along x then along z, each one dispatch over every cascade
  // stage with span Ns: j in [0, N/2), k = j mod Ns, v0 = in[j], v1 = in[j + N/2] e^{+i pi k / Ns}; out[(j / Ns) 2 Ns + k] = v0 + v1,
  // out[that + Ns] = v0 - v1. After log2 N stages the line is in natural order (no 1/N: the synthesis sum).
  const spin = (v, cw, sw) => vec4(v.x.mul(cw).sub(v.y.mul(sw)), v.x.mul(sw).add(v.y.mul(cw)), v.z.mul(cw).sub(v.w.mul(sw)), v.z.mul(sw).add(v.w.mul(cw)));
  const stage = (src, dst, Ns, alongX) => Fn(() => {
    const q = int(instanceIndex), j = q.mod(H), line = q.div(H), c = line.div(N), l = line.mod(N);
    const base = alongX ? c.mul(N).add(l).mul(N) : c.mul(N * N).add(l), stride = alongX ? 1 : N;
    const k = j.mod(Ns), ang = float(k).mul(Math.PI / Ns), cw = cos(ang), sw = sin(ang);
    const i0 = base.add(j.mul(stride)), i1 = base.add(j.add(H).mul(stride));
    const o0 = base.add(j.div(Ns).mul(2 * Ns).add(k).mul(stride)), o1 = o0.add(Ns * stride);
    const a0 = src[0].element(i0), a1 = spin(src[0].element(i1), cw, sw), b0 = src[1].element(i0), b1 = spin(src[1].element(i1), cw, sw);
    dst[0].element(o0).assign(a0.add(a1)); dst[0].element(o1).assign(a0.sub(a1));
    dst[1].element(o0).assign(b0.add(b1)); dst[1].element(o1).assign(b0.sub(b1));
  })().compute(M / 2);
  const passes = [spectral];
  let cur = 0;
  for (const alongX of [true, false]) for (let s = 0; s < LOG; s++) { passes.push(stage([A[cur], B[cur]], [A[1 - cur], B[1 - cur]], 1 << s, alongX)); cur = 1 - cur; }
  const OUT = [A[cur], B[cur]];

  // ---- assemble: displacement, fold, slope at the displaced point, foam; one pass a cascade (a texture each)
  const textures = bands.map(() => {
    const t = { displacement: new THREE.StorageTexture(N, N), slope: new THREE.StorageTexture(N, N) };
    for (const tx of [t.displacement, t.slope]) { tx.type = THREE.HalfFloatType; tx.wrapS = tx.wrapT = THREE.RepeatWrapping; tx.magFilter = tx.minFilter = THREE.LinearFilter; tx.generateMipmaps = false; }   // (every read is at level 0: three would build a mip chain nothing reads, 8 passes a texture a frame)
    return t;
  });
  const assemble = bands.map((b, c) => Fn(() => {
    const t = int(instanceIndex), e = t.add(c * N * N), x = t.mod(N), z = t.div(N), a = OUT[0].element(e), bb = OUT[1].element(e), ch = U.chop;
    // the deformation of the surface by the horizontal displacement, and its fold (the Jacobian: 1 flat, < 0 overturned)
    const gx = float(1).add(ch.mul(bb.z)), gz = float(1).add(ch.mul(bb.w)), shear = ch.mul(a.w), fold = gx.mul(gz).sub(shear.mul(shear));
    // the gradient with respect to the displaced position, kept finite where the surface folds (Swash)
    const sl = vec2(gz.mul(bb.x).sub(shear.mul(bb.y)), gx.mul(bb.y).sub(shear.mul(bb.x))).div(max(fold, 0.3)).toVar();
    sl.divAssign(sqrt(float(1).add(sl.dot(sl).mul(0.35))));
    // high and compressed at once, in standard deviations: breaking; the foam it leaves fades
    const cr = CREST.element(c), breaking = cr.w.mul(smoothstep(cr.z, cr.z.add(0.5), cr.x.mul(a.z).sub(cr.y.mul(bb.z.add(bb.w)))));
    const cover = max(FOAM.element(e).mul(U.decay), breaking);
    FOAM.element(e).assign(cover);
    textureStore(textures[c].displacement, ivec2(x, z), vec4(ch.mul(a.x), a.z, ch.mul(a.y), fold));
    textureStore(textures[c].slope, ivec2(x, z), vec4(sl, min(cover, 1), a.z));
  })().compute(N * N));
  passes.push(...assemble);

  let last = NaN, time = 0;
  // tile coordinates of a world point for cascade c (the tile turned by its turn, in periods): texel i holds the point i patch
  // / N, and a filtered read finds texel i's centre at (i + 0.5) / N
  const uvOf = (xz, b) => vec2(xz.x.mul(Math.cos(b.turn)).add(xz.y.mul(Math.sin(b.turn))), xz.y.mul(Math.cos(b.turn)).sub(xz.x.mul(Math.sin(b.turn)))).div(b.patch).add(0.5 / N);

  // CPU direct sums over the same modes (for checks: every mode, every call)
  function directSum(x, z, t, fields, only = -1) {
    const turns = t / loop - Math.floor(t / loop), out = new Float64Array(fields.length);
    for (let e = only < 0 ? 0 : only * N * N; e < (only < 0 ? M : (only + 1) * N * N); e++) {
      const W = modes.w[e]; if (!W) continue;
      const cyc = W * loop / TAU, ph = TAU * ((cyc * turns) % 1), [hr, hi] = tilde(modes.h0, e, ph), th = modes.kx[e] * x + modes.kz[e] * z, c = Math.cos(th), s = Math.sin(th);
      // Re(F e^{i k.x}) for each field's coefficient F
      const re = (fr, fi) => fr * c - fi * s;
      fields.forEach((f, i) => {
        if (f === 'h') out[i] += re(hr, hi);
        else { const kk = f === 'dx' ? modes.kx[e] : modes.kz[e], st = modes.stretch[e]; out[i] += re(-hi * kk * st, hr * kk * st); }   // i k stretch h~
      });
    }
    return Array.from(out);
  }
  return {
    stats, get bands() { return bands; }, get modes() { return modes; }, textures, size: N, cascades: C, loop, U,
    /** The cascade that makes the whitecaps (its slope texture's z, its readback's foam). */
    foamBand,
    get time() { return time; },
    /** A new wind (and heading): the same phases, new amplitudes; takes effect at the next step. */
    setWind(speed, heading) { o = { ...o, wind: speed, ...(heading !== undefined ? { heading } : {}) }; modes = windModes(o); upload(); },
    setChoppiness(c) { chop = c; U.chop.value = c; },
    /** The sea at time t (s): every cascade's fields into its textures. */
    step(t) {
      const dt = Number.isFinite(last) ? Math.min(Math.max(t - last, 0), 0.1) : 0; last = t; time = t;
      const turns = t / loop; U.turns.value = turns - Math.floor(turns); U.decay.value = Math.exp(-dt / FOAM_LIFE);
      renderer.compute(passes);
    },
    tsl: {
      /** TSL: the displacement (dx, dy, dz) at a world point (x, z), summed over the cascades. */
      displacement: xz => { let s = null; bands.forEach((b, c) => { const v = texture(textures[c].displacement, uvOf(xz, b)).level(0).xyz; s = s ? s.add(v) : v; }); return s; },
      /** TSL: the slope (dh/dx, dh/dz) at a world point, summed over the cascades. */
      slope: xz => { let s = null; bands.forEach((b, c) => { const v = texture(textures[c].slope, uvOf(xz, b)).level(0).xy; s = s ? s.add(v) : v; }); return s; },
      /** TSL: whitecaps at a world point (0..1, the largest cascade's). */
      foam: xz => texture(textures[foamBand].slope, uvOf(xz, bands[foamBand])).level(0).z,
      uvOf,
    },
    /** The fields read back from the GPU: per cascade { dx, dy, dz, fold, sx, sz, foam } (N x N each, index z * N + x), and
     *  at(x, z): the displacement summed over the cascades at the texel nearest a world point. */
    async readback() {
      const [a, b, f] = await Promise.all([OUT[0], OUT[1], FOAM].map(buf => renderer.getArrayBufferAsync(buf.value).then(x => new Float32Array(x))));
      const fields = bands.map((band, c) => {
        const n = N * N, r = { dx: new Float32Array(n), dy: new Float32Array(n), dz: new Float32Array(n), fold: new Float32Array(n), sx: new Float32Array(n), sz: new Float32Array(n), foam: new Float32Array(n) };
        for (let t = 0; t < n; t++) {
          const e = c * n + t, gx = 1 + chop * b[e * 4 + 2], gz = 1 + chop * b[e * 4 + 3], sh = chop * a[e * 4 + 3];
          r.dx[t] = chop * a[e * 4]; r.dz[t] = chop * a[e * 4 + 1]; r.dy[t] = a[e * 4 + 2]; r.fold[t] = gx * gz - sh * sh; r.sx[t] = b[e * 4]; r.sz[t] = b[e * 4 + 1]; r.foam[t] = f[e];
        }
        return r;
      });
      const at = (x, z) => {
        const out = [0, 0, 0];
        bands.forEach((band, c) => {
          const cr = Math.cos(band.turn), sr = Math.sin(band.turn), u = (x * cr + z * sr) / band.patch, v = (z * cr - x * sr) / band.patch;
          const i = ((Math.round(u * N) % N) + N) % N, j = ((Math.round(v * N) % N) + N) % N, t = j * N + i;
          out[0] += fields[c].dx[t]; out[1] += fields[c].dy[t]; out[2] += fields[c].dz[t];
        });
        return out;
      };
      return { fields, at };
    },
    /** The height of the wind waves at the point that started at (x, z), at time t: a CPU sum over every mode (slow); cascade:
     *  one cascade's modes only. */
    heightAt: (x, z, t, cascade = -1) => directSum(x, z, t, ['h'], cascade)[0],
    /** [dx, dy, dz] of the point that started at (x, z), at time t: a CPU sum over every mode (slow); cascade: one only. */
    displacementAt(x, z, t, cascade = -1) { const [h, dx, dz] = directSum(x, z, t, ['h', 'dx', 'dz'], cascade); return [chop * dx, h, chop * dz]; },
    /** The world point at the centre of texel (i, j) of cascade c (where its fields are exact). */
    texelPoint(c, i, j) { const b = bands[c], u = i / N * b.patch, v = j / N * b.patch, cr = Math.cos(b.turn), sr = Math.sin(b.turn); return [u * cr - v * sr, u * sr + v * cr]; },
    /** The exact spatial variance of each cascade's height at time t (Parseval over its tile), m^2. */
    variance(t) {
      const turns = t / loop - Math.floor(t / loop), out = bands.map(() => 0);
      for (let e = 0; e < M; e++) { const W = modes.w[e]; if (!W) continue; const [hr, hi] = tilde(modes.h0, e, TAU * ((W * loop / TAU * turns) % 1)); out[Math.floor(e / (N * N))] += hr * hr + hi * hi; }
      return out;
    },
  };
}
