// Climate over terrain, plain JavaScript (Node and pages): orographic rain from a prevailing wind, air temperature from
// latitude and the lapse rate, the snowline, and biomes from temperature and rain (after Whittaker's diagram).
//
// Rain: the linear theory of orographic precipitation of Smith and Barstad (2004), "A linear theory of orographic
// precipitation", J. Atmos. Sci. 61. In Fourier space,
//   P^(k, l) = Cw i sigma h^(k, l) / ((1 - i m Hw) (1 + i sigma tauC) (1 + i sigma tauF)),   sigma = U k + V l,
//   m = sqrt((N^2 - sigma^2) / sigma^2 (k^2 + l^2)) (sign of sigma; imaginary where sigma^2 > N^2: evanescent),
// then P = max(P + background, 0). Air forced up the windward slopes condenses (Cw, the uplift sensitivity); the
// condensed water takes tauC to become hydrometeors and tauF to fall, so rain falls past the crest and the lee side, where
// the air sinks, dries out: the rain shadow. With tauC = tauF = 0 and Hw = 0 it reduces to the upslope model Cw U . grad h.
//
// orographicRain({ nx, nz, dx, height (m, below 0 counts as 0), wind: [u, v] (m/s, along x and z), Cw (kg m^-3; 0.004),
//   Hw (m; 2500), tauC (s; 1000), tauF (s; 1000), N (1/s; 0.005), background (mm/h), pad (cells; default nx / 2) })
//   -> Float32Array of rain in mm/h (the rate while the wind blows moist)
// climate({ ...the above, latitude (deg), seaTemp (C at sea level; default from latitude), lapse (C/km; 6.5), annual (mm/yr
//   of background rain), wetFraction (share of the year the moist wind blows; 0.35) })
//   -> { rain (mm/yr): (max(P_orographic + background rate, 0)) x hours a year x wetFraction, temperature (C), snowline (m) }
export const BIOMES = ['water', 'beach', 'marsh', 'grassland', 'broadleaf forest', 'mixed forest', 'conifer forest', 'rainforest', 'heath and scrub', 'steppe', 'alpine meadow', 'bare rock and scree', 'snow and ice'];

// in-place radix-2 FFT of n complex values (re, im), n a power of two; inverse when inv
function fft1(re, im, n, inv) {
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (inv ? 2 : -2) * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let j = 0; j < len / 2; j++) {
        const a = i + j, b = a + len / 2, xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
  if (inv) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}
export function fft2(re, im, nx, nz, inv = false) {
  const rr = new Float64Array(Math.max(nx, nz)), ii = new Float64Array(Math.max(nx, nz));
  for (let k = 0; k < nz; k++) { const o = k * nx; fft1(re.subarray(o, o + nx), im.subarray(o, o + nx), nx, inv); }
  for (let i = 0; i < nx; i++) {
    for (let k = 0; k < nz; k++) { rr[k] = re[k * nx + i]; ii[k] = im[k * nx + i]; }
    fft1(rr, ii, nz, inv);
    for (let k = 0; k < nz; k++) { re[k * nx + i] = rr[k]; im[k * nx + i] = ii[k]; }
  }
}
const pow2 = n => 1 << Math.ceil(Math.log2(n));

export function orographicRain(o) {
  const { nx, nz, dx } = o, [U, V] = o.wind ?? [10, 0];
  const Cw = o.Cw ?? 0.004, Hw = o.Hw ?? 2500, tauC = o.tauC ?? 1000, tauF = o.tauF ?? 1000, Nm = o.N ?? 0.005, bg = o.background ?? 0;
  // padded with flat ground (the field's edge value fading to zero over the pad) so the periodic transform does not wrap
  // the far side's mountains onto this one
  const pad = o.pad ?? Math.floor(Math.max(nx, nz) / 2), PX = pow2(nx + 2 * pad), PZ = pow2(nz + 2 * pad), ox = Math.floor((PX - nx) / 2), oz = Math.floor((PZ - nz) / 2);
  const re = new Float64Array(PX * PZ), im = new Float64Array(PX * PZ);
  for (let k = 0; k < PZ; k++) for (let i = 0; i < PX; i++) {
    const ci = Math.min(nx - 1, Math.max(0, i - ox)), ck = Math.min(nz - 1, Math.max(0, k - oz));
    const out = Math.max(Math.abs(i - ox - ci), Math.abs(k - oz - ck)), fade = out > 0 ? Math.max(0, 1 - out / Math.max(1, pad * 0.8)) : 1;
    re[k * PX + i] = Math.max(0, o.height[ck * nx + ci]) * fade * fade * (3 - 2 * fade);
  }
  fft2(re, im, PX, PZ);
  for (let b = 0; b < PZ; b++) for (let a = 0; a < PX; a++) {
    const kx = 2 * Math.PI * (a <= PX / 2 ? a : a - PX) / (PX * dx), kz = 2 * Math.PI * (b <= PZ / 2 ? b : b - PZ) / (PZ * dx), c = b * PX + a;
    const sigma = U * kx + V * kz, k2 = kx * kx + kz * kz;
    if (k2 === 0 || Math.abs(sigma) < 1e-12) { re[c] = 0; im[c] = 0; continue; }
    // m: vertical wavenumber, real (sign of sigma) where sigma^2 < N^2, imaginary (decaying) otherwise
    const q = (Nm * Nm - sigma * sigma) / (sigma * sigma) * k2;
    let mr = 0, mi = 0; if (q >= 0) mr = Math.sign(sigma) * Math.sqrt(q); else mi = Math.sqrt(-q);
    // denominator (1 - i m Hw)(1 + i sigma tauC)(1 + i sigma tauF); with m = mr + i mi: 1 - i m Hw = (1 + mi Hw) - i mr Hw
    let dr = 1 + mi * Hw, di = -mr * Hw;
    const mul = (ar, ai) => { const t = dr * ar - di * ai; di = dr * ai + di * ar; dr = t; };
    mul(1, sigma * tauC); mul(1, sigma * tauF);
    // numerator Cw i sigma h^
    const nr = -Cw * sigma * im[c], ni = Cw * sigma * re[c], den = dr * dr + di * di;
    re[c] = (nr * dr + ni * di) / den; im[c] = (ni * dr - nr * di) / den;
  }
  fft2(re, im, PX, PZ, true);
  // kg m^-2 s^-1 -> mm/h, plus the background, never below zero
  const out = new Float32Array(nx * nz);
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) out[k * nx + i] = Math.max(0, re[(k + oz) * PX + i + ox] * 3600 + bg);
  return out;
}

// sea-level mean annual temperature (C) at a latitude, for a temperate ocean coast
export const seaTempAt = lat => 34 - 0.55 * Math.abs(lat);

export function climate(o) {
  const { nx, nz, dx } = o, N = nx * nz, lat = o.latitude ?? 45, T0 = o.seaTemp ?? seaTempAt(lat), lapse = o.lapse ?? 6.5, sea = o.seaLevel ?? 0;
  const annual = o.annual ?? 900, wet = o.wetFraction ?? 0.35;
  const rel = o.height.map(h => h - sea);
  // the background rain is added before the clip at zero: sinking air in the lee takes rain away from it (the shadow)
  const rate = orographicRain({ ...o, height: rel, background: annual / (8766 * wet) });
  const rain = new Float32Array(N), temperature = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    rain[i] = rate[i] * 8766 * wet;
    temperature[i] = T0 - lapse * Math.max(0, rel[i]) / 1000;
  }
  // the snowline: where the mean annual temperature is -4 C (about where snow lasts the summer on a temperate coast)
  const snowline = sea + Math.max(0, (T0 + 4) / lapse * 1000);
  return { rain, temperature, snowline, rate };
}

// Biomes from temperature (C), rain (mm/yr), slope (m/m), height above the sea (m), and optional water (0 land, else water),
// beach (0..1) and wet (0..1, marsh) masks, after Whittaker's diagram with mountain and shore classes
export function biomes({ temperature, rain, slope, height, water = null, beach = null, wet = null, seaLevel = 0 }) {
  const N = temperature.length, out = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const T = temperature[i], P = rain[i], S = slope[i], h = height[i] - seaLevel;
    let b;
    if (water?.[i]) b = 0;
    else if (T < -6) b = 12;
    else if (S > 1.1) b = 11;
    else if (beach?.[i] > 0.5) b = 1;
    else if (wet?.[i] > 0.5) b = 2;
    else if (T < -1) b = S > 0.7 ? 11 : 10;
    else if (P < 300) b = 9;
    else if (T < 3) b = P > 500 ? 6 : 8;
    else if (P < 550) b = T > 8 ? 3 : 8;
    else if (P > 1900 && T > 6) b = 7;
    else if (T < 7) b = 6;
    else if (T < 9.5) b = 5;
    else b = P < 800 ? 3 : 4;
    out[i] = b;
  }
  return out;
}

// (for the climate op's checks)
climate.helpers = { orographicRain };
