// Origin: Swash (https://github.com/Zicore/swash, MIT, Copyright (c) 2026 Zicore; see THIRD_PARTY_NOTICES.md), version of
// 2026-12-19: the swell of src/ocean/longwaves.ts (two systems from two storms, their components, the cnoidal profile,
// jonswap, Mitsuyasu's spreading, equal-energy frequencies) and sea_at() of src/ocean/seaSample.ts (the components summed
// into one wave with a local amplitude and phase, given that profile; its velocity; beyond the rim, the same sea shoaled
// to deeper water). Daedala's shallow op forces its sea band with it (src/ops/water.js, sea.swell); a page draws the open
// sea beyond the grid with open(), so both agree at the seam.
// Changes from the original:
//   2026-12-20  plain JavaScript and three.js TSL instead of TypeScript and WGSL; the beach faces any way (normal: the way
//               onshore, radians; Swash's is +z) and the shelf depth is a setting (depth: the water's depth at the rim);
//               the phases are formed on the GPU from the time (Swash forms them on the CPU in double precision: over an
//               hour of simulated time the f32 time costs about a millimetre of crest position at these periods); a
//               gain (setGain) ramps the swell in; the footprint filter for drawing far away is kept, the cay's shelter
//               (scene_shelter) is not; beyond the rim the depth and the phase stretch follow the distance seaward from
//               the rim's line (Swash: from the simulated square, the stretch in front of the beach only).
//   2026-12-20  (review) beyond the rim the velocity takes the depth and wavenumber there (each component's eta omega / (k h)
//               at the shoaled depth, Swash's keeps the rim's), and the CPU's lost slope variance is scaled by the first
//               harmonic's weight squared, as the GPU's is (Swash's).
//
// The swell, as Swash makes it: a groundswell from far away, one long-crested component at the peak period carrying most
// of the energy (regular, 0.9), and a younger swell from a nearer storm, weaker and a little shorter: a narrow JONSWAP
// (peakedness 7, 0.85 to 1.25 of its own peak) peaking at youngPeak (1.15) times the groundswell's frequency, spread in
// direction by cos^2s((theta - mean) / 2) with Mitsuyasu's s(f) (spreading 25 at its peak; Goda: 10 a wind sea, 25 young
// swell, 75 old swell), as eleven components of equal energy. The two cross at `crossing` (45 degrees), one each side of
// `heading`, which stays their mean weighted by energy; no component comes in more than 45 degrees off the normal. Where
// the younger swell's crests meet the groundswell's a crest stands about a third higher, where they miss a third lower,
// so the breakers rise and fall along the beach. height is the significant height at the rim (4 standard deviations).
// In water this shallow a swell is cnoidal (narrow peaked crests, long flat troughs): the components are summed into one
// wave with a local amplitude A and phase, and that wave gets the cnoidal profile its Ursell number asks for (nome capped
// at 0.15: the solver has no dispersion to keep a more peaked wave steady, and it would break too far out). Its velocity:
// each component's depth-mean velocity eta c / h along its direction, and the bound harmonics' along the local phase.
//
// createSwell({ height (m, Hs at the rim), period (s, the groundswell's peak), heading (radians, the way it travels; 0 = +x,
// pi/2 = +z), normal (radians, the way onshore; default heading), spreading, peakedness, regular, crossing, youngPeak,
// depth (m, the water's depth at the rim), farDepth (m, the open sea far out), shoal (m, over which it deepens beyond the
// rim), rim: [x, z] (a point on the rim's line, for open()), gravity })
// -> { components, stats: { Hs, Tp, L (at the rim), Ursell }, elevation(x, z, t), velocity(x, z, t) (the sea anywhere on
//      the CPU: as at the rim on the beach's side of the rim's line, shoaled beyond it), open(x, z, t, footprint) ({ height,
//      slope: [x, z], lost, velocity: [x, z] }), setGain(g), tsl: { gain, level(xz, t), velocity(xz, t) (the solver's band:
//      the sea as at the rim, wherever it is asked), open(xz, t, footprint) -> vec4(height, slope x, slope z, lost slope
//      variance) and openVelocity(xz, t, footprint) (the sea anywhere, shoaled beyond the rim: to draw it) } }
import * as THREE from 'three/webgpu';
import { Fn, Loop, uniformArray, uniform, vec2, vec3, vec4, float, sin, cos, sqrt, max, min, mix, exp, tanh, sinh, pow, length, select, smoothstep, If } from 'three/tsl';

export const SWELL_COUNT = 12;
/** Frequencies of the younger swell, in units of its own peak frequency: the narrow core of its spectrum. */
export const SWELL_BAND = [0.85, 1.25];
/** No component comes in further than this off the normal of the beach (radians). */
const LIMIT = Math.PI / 4;
/** Within this of the normal (radians) the two systems close up and change sides. */
const SIDE_BLEND = 0.05;
/** Harmonics of the cnoidal profile: six carry the crest up to q = 0.45 within a few per cent. */
export const SWELL_HARMONICS = 6;
/** Highest nome q of the profile (Swash's SWELL_PEAK): about the usual wave on a 2.2 m shelf (H 0.3 m, q 0.14). */
export const SWELL_PEAK = 0.15;

/** Linear dispersion w^2 = g k tanh(k d), by Newton's method from Eckart's estimate. */
export function wavenumber(omega, depth, g = 9.81) {
  const deep = omega * omega / g;
  if (!Number.isFinite(depth)) return deep;
  let k = deep / Math.sqrt(Math.tanh(Math.max(deep * depth, 1e-6)));
  for (let i = 0; i < 8; i++) { const t = Math.tanh(k * depth), f = g * k * t - omega * omega, df = g * (t + k * depth * (1 - t * t)); k -= f / df; }
  return k;
}

/** The cnoidal profile's harmonic weights for crest-to-trough height H, wavenumber k, depth d: cn^2's Fourier series, harmonic
 *  n weighing n q^(n-1) (1 - q^2) / (1 - q^2n), the nome q from the Ursell number U = H L^2 / d^3, scaled so the odd ones sum to
 *  1 (crest minus trough stays H). Small U gives a sine wave. */
export function swellShape(height, k, depth) {
  const L = 2 * Math.PI / k, U = height * L * L / (depth * depth * depth);
  const t = Math.min(Math.max((U - 10) / 30, 0), 1), blend = t * t * (3 - 2 * t);
  const q = Math.min(U / 210 * (1 - blend) + Math.exp(-2 * Math.PI * Math.PI / Math.sqrt(3 * Math.max(U, 1e-6))) * blend, SWELL_PEAK);
  const r = [];
  for (let n = 1; n <= SWELL_HARMONICS; n++) r.push(n * q ** (n - 1) * (1 - q * q) / (1 - q ** (2 * n)));
  const odd = r.reduce((s, v, i) => (i % 2 === 0 ? s + v : s), 0);
  return r.map(v => v / odd);
}

/** JONSWAP up to a constant, at f in units of the peak frequency, peak enhancement gamma. */
export function jonswapShape(f, gamma) {
  if (f <= 0) return 0;
  const sigma = f <= 1 ? 0.07 : 0.09;
  return f ** -5 * Math.exp(-1.25 * f ** -4) * gamma ** Math.exp(-((f - 1) ** 2) / (2 * sigma * sigma));
}
/** Mitsuyasu's spreading exponent at f (units of the peak frequency): sMax at the peak, less on both sides. */
export function spreadingAt(f, sMax) { return sMax * (f <= 1 ? f ** 5 : f ** -2.5); }
/** The angle below which a share u of cos^2s(theta / 2) lies, theta from -pi to pi. */
export function spreadQuantile(s, u) {
  const n = 720, density = i => Math.cos((-Math.PI + 2 * Math.PI * i / n) / 2) ** (2 * s), cdf = new Float64Array(n + 1);
  for (let i = 1; i <= n; i++) cdf[i] = cdf[i - 1] + 0.5 * (density(i - 1) + density(i));
  const target = u * cdf[n]; let i = 1;
  while (i < n && cdf[i] < target) i++;
  const t = (target - cdf[i - 1]) / Math.max(cdf[i] - cdf[i - 1], 1e-300);
  return -Math.PI + 2 * Math.PI / n * (i - 1 + t);
}
/** Frequencies that split the JONSWAP between band into count parts of equal energy, at their middles. */
export function equalEnergyFrequencies(gamma, count, band = SWELL_BAND) {
  const n = 400, [lo, hi] = band, step = (hi - lo) / n, cdf = new Float64Array(n + 1), out = [];
  for (let i = 1; i <= n; i++) cdf[i] = cdf[i - 1] + 0.5 * (jonswapShape(lo + (i - 1) * step, gamma) + jonswapShape(lo + i * step, gamma)) * step;
  for (let j = 0, i = 1; j < count; j++) {
    const target = (j + 0.5) / count * cdf[n];
    while (i < n && cdf[i] < target) i++;
    out.push(lo + step * (i - 1 + (target - cdf[i - 1]) / Math.max(cdf[i] - cdf[i - 1], 1e-300)));
  }
  return out;
}

export function createSwell(o = {}) {
  const g = o.gravity ?? 9.81;
  const height = o.height ?? 0.42, period = o.period ?? 7.7, heading = o.heading ?? Math.PI / 2, normal = o.normal ?? heading;
  const spreading = o.spreading ?? 25, peakedness = o.peakedness ?? 7, regular = o.regular ?? 0.9, crossing = o.crossing ?? Math.PI / 4, youngPeak = o.youngPeak ?? 1.15;
  const depth = o.depth ?? 2.2, farDepth = Math.max(o.farDepth ?? Math.max(depth, 11.2), depth), shoal = o.shoal ?? 150, rim = o.rim ?? [0, 0];
  if (!(height >= 0) || !(period > 0) || !(depth > 0)) throw new Error(`createSwell: height >= 0, period > 0 and depth > 0, got ${height}, ${period}, ${depth}.`);
  if (!(regular >= 0 && regular <= 1)) throw new Error(`createSwell: regular is a share, 0..1, got ${regular}.`);
  // Directions (in the frame of the beach: relative to the normal), as Swash's LongWaves.set(): the groundswell turned away
  // from the normal, the younger swell the other way, so the heading stays their mean weighted by energy.
  const wrap = a => Math.atan2(Math.sin(a), Math.cos(a)), clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const rel = wrap(heading - normal), young = SWELL_COUNT - 1;
  const side = clamp(rel / SIDE_BLEND, -1, 1);
  const core = clamp(rel + side * (1 - regular) * crossing, -LIMIT, LIMIT), mean = clamp(rel - side * regular * crossing, -LIMIT, LIMIT);
  const stepG = Math.round(young * 0.61803398875), own = equalEnergyFrequencies(peakedness, young);
  const off = own.map((f, j) => spreadQuantile(spreadingAt(f, spreading), (((j * stepG) % young) + 0.5) / young));
  const narrow = clamp(Math.min((LIMIT - mean) / Math.max(...off, 1e-9), (LIMIT + mean) / Math.max(...off.map(v => -v), 1e-9)), 0, 1);
  const waves = [[1, core], ...own.map((f, j) => [f * youngPeak, mean + narrow * off[j]])];
  // [kx, kz, omega, phase at t = 0, amplitude, velocity factor c / h, dir x, dir z]: the first is the carrying wave
  const components = waves.map(([f, dir], i) => {
    const omega = 2 * Math.PI * f / period, k = wavenumber(omega, depth, g), th = normal + dir, dx = Math.cos(th), dz = Math.sin(th);
    const share = i === 0 ? regular : (1 - regular) / young, amp = height / 4 * Math.sqrt(2 * share);
    return [k * dx, k * dz, omega, 2 * Math.PI * ((i * 0.5698402909 + 0.17) % 1), amp, omega / (k * depth), dx, dz];
  });
  const k0 = Math.hypot(components[0][0], components[0][1]);
  let gain = 1;
  // beyond the rim: how deep, and the ratio of the carrying wave's wavenumber there to the rim's
  const n0 = 0.5 + k0 * depth / Math.sinh(2 * k0 * depth);
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const depthOut = out => depth + (farDepth - depth) * smooth(0, shoal, out);
  const onX = Math.cos(normal), onZ = Math.sin(normal);
  const outOf = (x, z) => Math.max(-((x - rim[0]) * onX + (z - rim[1]) * onZ), 0);

  // the sea at (x, z) and time t, seen with a footprint (m; 0 for the solver): Swash's sea_at
  function sample(x, z, t, footprint = 0) {
    let gn = gain, d = depth, ratio = 1, rho = 1, stretch = 0, vs = 1;
    const out = outOf(x, z);
    if (out > 0) {
      // deeper water: the carrying wave's wavenumber falls, its height with the group velocity (the energy flux stays)
      const w0 = components[0][2]; d = depthOut(out);
      const kd = wavenumber(w0, d, g), nd = 0.5 + kd * d / Math.sinh(2 * kd * d);
      gn *= Math.sqrt(kd * n0 / (k0 * nd)); ratio = kd / k0;
      // (a wave's depth-mean velocity is eta omega / (k h): at the depth here and its wavenumber, not the rim's)
      vs = depth / (ratio * d);
      // the way onshore stretched into a phase coordinate (WKB): the phase runs as the integral of k
      const span = Math.min(out, shoal);
      for (let j = 0; j < 8; j++) stretch += 1 - wavenumber(w0, depthOut((j + 0.5) * span / 8), g) / k0;
      rho = wavenumber(w0, depthOut(out), g) / k0;
      stretch = stretch * span / 8 + (out - span) * (1 - rho);
    }
    const px = x + onX * stretch, pz = z + onZ * stretch, f2 = footprint * footprint;
    let zr = 0, zi = 0, zxr = 0, zxi = 0, zzr = 0, zzi = 0, lin = [0, 0, 0], lost = 0, vx = 0, vz = 0;
    for (const c of components) {
      // the wave vector, its onshore part stretched by rho
      const along = c[0] * onX + c[1] * onZ, kvx = c[0] + (rho - 1) * along * onX, kvz = c[1] + (rho - 1) * along * onZ;
      const k2 = kvx * kvx + kvz * kvz, keep = Math.exp(-0.5 * k2 * f2), ph = c[0] * px + c[1] * pz - c[2] * t + c[3];
      const er = c[4] * Math.cos(ph), ei = c[4] * Math.sin(ph);
      zr += er; zi += ei; zxr += -kvx * ei; zxi += kvx * er; zzr += -kvz * ei; zzi += kvz * er;
      lin[0] += er * keep; lin[1] += -ei * kvx * keep; lin[2] += -ei * kvz * keep;
      lost += 0.5 * c[4] * c[4] * k2 * (1 - keep * keep);
      vx += er * keep * c[5] * vs * c[6]; vz += er * keep * c[5] * vs * c[7];
    }
    const A = Math.hypot(zr, zi);
    if (A < 1e-9) return { height: lin[0] * gn, slope: [lin[1] * gn, lin[2] * gn], lost: lost * gn * gn, velocity: [vx * gn, vz * gn] };
    const w = swellShape(2 * A * gn, k0 * ratio, d), cr = zr / A, ci = zi / A;
    const dA = [cr * zxr + ci * zxi, cr * zzr + ci * zzi], dP = [(cr * zxi - ci * zxr) / A, (cr * zzi - ci * zzr) / A];
    let s = [lin[0] * w[0], lin[1] * w[0], lin[2] * w[0], lost * w[0] * w[0]];
    const c0 = components[0], al0 = c0[0] * onX + c0[1] * onZ, kcx = c0[0] + (rho - 1) * al0 * onX, kcz = c0[1] + (rho - 1) * al0 * onZ;
    const kc2 = kcx * kcx + kcz * kcz, e1 = Math.exp(-0.5 * kc2 * f2), e2 = e1 * e1;
    let keep = e2 * e2, rise = keep * e1, hr = cr * cr - ci * ci, hi = 2 * cr * ci;
    for (let j = 0; j < 5; j++) {
      const n = j + 2, wn = w[j + 1];
      s[0] += A * hr * wn * keep; s[1] += (dA[0] * hr - n * A * hi * dP[0]) * wn * keep; s[2] += (dA[1] * hr - n * A * hi * dP[1]) * wn * keep;
      s[3] += 0.5 * (A * wn) ** 2 * n * n * kc2 * (1 - keep * keep);
      const nr = hr * cr - hi * ci, ni = hi * cr + hr * ci; hr = nr; hi = ni; keep *= rise; rise *= e2;
    }
    // bound harmonics travel with the local wave, their water along the local phase's gradient (where the components all
    // but cancel that has no clear direction: the heading)
    const kdl = Math.hypot(dP[0], dP[1]), kcl = Math.sqrt(kc2), ok = kdl > 0.5 * kcl && kdl < 2 * kcl;
    const ax = ok ? dP[0] / kdl : Math.cos(heading), az = ok ? dP[1] / kdl : Math.sin(heading), bound = (s[0] - w[0] * lin[0]) * c0[5] * vs;
    return { height: s[0] * gn, slope: [s[1] * gn, s[2] * gn], lost: s[3] * gn * gn, velocity: [(w[0] * vx + bound * ax) * gn, (w[0] * vz + bound * az) * gn] };
  }

  // ---- GPU: (kx, kz, omega, phase) and (amplitude, c / h, dir x, dir z) per component
  const A4 = uniformArray(components.map(c => new THREE.Vector4(c[0], c[1], c[2], c[3])), 'vec4');
  const B4 = uniformArray(components.map(c => new THREE.Vector4(c[4], c[5], c[6], c[7])), 'vec4');
  const U = { gain: uniform(gain), k0: uniform(k0), depth: uniform(depth), farDepth: uniform(farDepth), shoal: uniform(shoal), n0: uniform(n0), rim: uniform(new THREE.Vector2(rim[0], rim[1])), on: uniform(new THREE.Vector2(onX, onZ)), heading: uniform(new THREE.Vector2(Math.cos(heading), Math.sin(heading))) };
  // the wavenumber for a frequency and depth: Fenton and McKee's estimate (within 1.6 %), two steps of Newton's method
  const kOf = (w, d) => {
    const w2 = w.mul(w), deep = w2.div(g), k = deep.div(pow(tanh(pow(deep.mul(d), 0.75)), 0.6666667)).toVar();
    for (let i = 0; i < 2; i++) { const t = tanh(k.mul(d)); k.subAssign(k.mul(t).mul(g).sub(w2).div(t.add(k.mul(d).mul(float(1).sub(t.mul(t)))).mul(g))); }
    return k;
  };
  const depthOutT = out => U.depth.add(U.farDepth.sub(U.depth).mul(smoothstep(0, U.shoal, out)));
  // the cnoidal weights (as swellShape): vec3 a = harmonics 1..3, vec3 b = 4..6
  const shapeT = (H, k, d) => {
    const L = float(2 * Math.PI).div(k), ursell = H.mul(L).mul(L).div(d.mul(d).mul(d));
    const q = min(mix(ursell.div(210), exp(float(-2 * Math.PI * Math.PI).div(sqrt(ursell.mul(3).max(1e-6)))), smoothstep(10, 40, ursell)), SWELL_PEAK);
    const q2 = q.mul(q), q3 = q2.mul(q), q4 = q2.mul(q2), q5 = q4.mul(q), q6 = q3.mul(q3), s = float(1).sub(q2);
    const a = vec3(1, q.mul(2).mul(s).div(float(1).sub(q4)), q2.mul(3).mul(s).div(float(1).sub(q6)));
    const b = vec3(q3.mul(4).mul(s).div(float(1).sub(q4.mul(q4))), q4.mul(5).mul(s).div(float(1).sub(q5.mul(q5))), q5.mul(6).mul(s).div(float(1).sub(q6.mul(q6))));
    const odd = a.x.add(a.z).add(b.y);
    return { a: a.div(odd), b: b.div(odd) };
  };
  // sea_at in TSL: returns { s: vec4(height, slope x, slope z, lost), v: vec2 velocity }
  const seaT = (xz, t, footprint, outside) => {
    const gn = U.gain.toVar(), d = U.depth.toVar(), ratio = float(1).toVar(), rho = float(1).toVar(), stretch = float(0).toVar(), vs = float(1).toVar();
    if (outside) {
      const out = max(xz.sub(U.rim).dot(U.on).negate(), 0);
      If(out.greaterThan(0), () => {
        const w0 = A4.element(0).z;
        d.assign(depthOutT(out));
        const kd = kOf(w0, d), kdd = kd.mul(d).min(20), nd = float(0.5).add(kdd.div(sinh(kdd.mul(2))));   // (past 20, 0.5 to within 1e-16)
        gn.mulAssign(sqrt(kd.mul(U.n0).div(U.k0.mul(nd))));
        ratio.assign(kd.div(U.k0));
        vs.assign(U.depth.div(ratio.mul(d)));
        const span = min(out, U.shoal), acc = float(0).toVar();
        for (let j = 0; j < 8; j++) acc.addAssign(float(1).sub(kOf(w0, depthOutT(span.mul((j + 0.5) / 8))).div(U.k0)));
        rho.assign(kOf(w0, depthOutT(out)).div(U.k0));
        stretch.assign(acc.mul(span).div(8).add(out.sub(span).mul(float(1).sub(rho))));
      });
    }
    const p = xz.add(U.on.mul(stretch)), f2 = float(footprint).mul(footprint);
    const z = vec2(0).toVar(), zx = vec2(0).toVar(), zz = vec2(0).toVar(), lin = vec3(0).toVar(), lost = float(0).toVar(), vel = vec2(0).toVar();
    Loop(SWELL_COUNT, ({ i }) => {
      const w = A4.element(i), a = B4.element(i), along = w.xy.dot(U.on), kv = w.xy.add(U.on.mul(rho.sub(1).mul(along)));
      const k2 = kv.dot(kv), keep = exp(k2.mul(f2).mul(-0.5)), ph = w.xy.dot(p).sub(w.z.mul(t)).add(w.w);
      const e = vec2(cos(ph), sin(ph)).mul(a.x);
      z.addAssign(e); zx.addAssign(vec2(e.y.negate(), e.x).mul(kv.x)); zz.addAssign(vec2(e.y.negate(), e.x).mul(kv.y));
      lin.addAssign(vec3(e.x, e.y.negate().mul(kv.x), e.y.negate().mul(kv.y)).mul(keep));
      lost.addAssign(a.x.mul(a.x).mul(0.5).mul(k2).mul(float(1).sub(keep.mul(keep))));
      vel.addAssign(a.zw.mul(e.x.mul(keep).mul(a.y).mul(vs)));
    });
    const Aa = length(z), res = vec4(lin.x, lin.y, lin.z, lost).mul(vec4(gn, gn, gn, gn.mul(gn))).toVar(), resV = vel.mul(gn).toVar();
    If(Aa.greaterThan(1e-6), () => {
      const w0 = A4.element(0), a0 = B4.element(0), sh = shapeT(Aa.mul(2).mul(gn), U.k0.mul(ratio), d), c = z.div(Aa);
      const dA = vec2(c.dot(zx), c.dot(zz)), dP = vec2(c.x.mul(zx.y).sub(c.y.mul(zx.x)), c.x.mul(zz.y).sub(c.y.mul(zz.x))).div(Aa);
      const s = vec4(lin, lost.mul(sh.a.x)).mul(sh.a.x).toVar();
      const kc = length(w0.xy.add(U.on.mul(rho.sub(1).mul(w0.xy.dot(U.on))))), e1 = exp(kc.mul(kc).mul(f2).mul(-0.5)), e2 = e1.mul(e1);
      const keep = e2.mul(e2).toVar(), rise = keep.mul(e1).toVar(), h = vec2(c.x.mul(c.x).sub(c.y.mul(c.y)), c.x.mul(c.y).mul(2)).toVar();
      const weight = [sh.a.y, sh.a.z, sh.b.x, sh.b.y, sh.b.z];
      for (let j = 0; j < 5; j++) {
        const n = j + 2, wn = weight[j];
        s.addAssign(vec4(Aa.mul(h.x), dA.mul(h.x).sub(dP.mul(Aa.mul(h.y).mul(n))), 0).mul(wn.mul(keep)));
        s.w.addAssign(Aa.mul(wn).mul(Aa.mul(wn)).mul(0.5 * n * n).mul(kc.mul(kc)).mul(float(1).sub(keep.mul(keep))));
        h.assign(vec2(h.x.mul(c.x).sub(h.y.mul(c.y)), h.y.mul(c.x).add(h.x.mul(c.y))));
        keep.mulAssign(rise); rise.mulAssign(e2);
      }
      const kd = length(dP), along = select(kd.greaterThan(kc.mul(0.5)).and(kd.lessThan(kc.mul(2))), dP.div(max(kd, 1e-6)), U.heading);
      res.assign(vec4(s.x.mul(gn), s.y.mul(gn), s.z.mul(gn), s.w.mul(gn).mul(gn)));
      resV.assign(vel.mul(sh.a.x).add(along.mul(s.x.sub(sh.a.x.mul(lin.x)).mul(a0.y).mul(vs))).mul(gn));
    });
    return { s: res, v: resV };
  };
  // (the solver's rim: inside the grid, no footprint)
  const tslLevel = Fn(([xz, t]) => seaT(xz, t, 0, false).s.x);
  const tslVelocity = Fn(([xz, t]) => seaT(xz, t, 0, false).v);
  const tslOpen = (xz, t, footprint = 0) => Fn(([p, tt]) => seaT(p, tt, footprint, true).s)(xz, t);
  const tslOpenVelocity = (xz, t, footprint = 0) => Fn(([p, tt]) => seaT(p, tt, footprint, true).v)(xz, t);

  // statistics at the rim: Hs as set, the carrying wave's length and Ursell number
  const L = 2 * Math.PI / k0;
  const stats = { Hs: height, Tp: period, L: +L.toFixed(4), Ursell: +(height * L * L / depth ** 3).toFixed(3), depth, components: SWELL_COUNT };
  return {
    components, stats, depth, normal, heading,
    elevation: (x, z, t) => sample(x, z, t, 0).height,
    velocity: (x, z, t) => sample(x, z, t, 0).velocity,
    open: (x, z, t, footprint = 0) => sample(x, z, t, footprint),
    setGain(v) { gain = v; U.gain.value = v; },
    get gain() { return gain; },
    tsl: { uniforms: U, A: A4, B: B4, gain: U.gain, level: (xz, t) => tslLevel(xz, t), velocity: (xz, t) => tslVelocity(xz, t), open: tslOpen, openVelocity: tslOpenVelocity },
  };
}
