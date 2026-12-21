// The sea: wind waves and swell as a sum of Gerstner waves (Tessendorf 2001; Fournier and Reeves 1986) drawn from a JONSWAP
// spectrum (Hasselmann et al. 1973) for the wind's speed and fetch, plus a narrow swell from far away. Each wave obeys the
// dispersion relation w^2 = g k tanh(k d); the wave vectors are rounded to a square tile's lattice, so the whole sea repeats
// exactly every `tile` metres and can be baked into textures on the GPU. The same waves are evaluated on the CPU (heights,
// orbital velocities, for floating bodies and tests) and in three.js TSL (for shaders and other solvers' compute passes).
//
// createOcean({ wind (m/s), heading (radians: the way the wind blows, 0 = +x, pi/2 = +z), fetch (m), depth (m; Infinity: deep),
// swell: { height (m, significant), period (s), heading }, components, swellComponents, seed, choppiness (0..1: how far the
// crests lean, and how much of the most a sea can take without folding), tile (m), gravity, cutoff (m: the wind sea's waves
// only longer than this, carrying the share of JONSWAP's energy below its frequency; the shorter ones are windwaves.js's FFT
// cascades, so the two make one sea; the tile grows to 16 cutoffs if it is smaller. Left out: every wind-sea wave, as
// before) })
// -> { waves, stats: { Hs, Tp, ... }, setWind(speed, heading?), setSwell(height), setScale(s),
//      displacement(x, z, t), heightAt(x, z, t), velocityAt(x, y, z, t), slopeAt(x, z, t), foamAt(x, z, t),
//      floatPose(x, z, yaw, t, { length, beam, samples }) (a hull's heave, pitch and roll on it: floatPose below),
//      tsl: { uniforms, displacement(xz, t), height(xz, t), velocity(p, t) }, bake(renderer, resolution) -> { texture: displacement+fold,
//      normals, step(t) } }
import * as THREE from 'three/webgpu';
import { Fn, Loop, uniformArray, uniform, vec2, vec3, vec4, float, int, ivec2, sin, cos, clamp, textureStore, instanceIndex, normalize } from 'three/tsl';

const TAU = Math.PI * 2;
function rng(seed) { let a = (seed >>> 0) ^ 0x9e3779b9; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// JONSWAP, fetch-limited: the peak frequency and Phillips' constant from the wind speed U10 and the fetch F
export function jonswap(U, F, g = 9.81) {
  const wp = 22 * Math.cbrt(g * g / (U * F)), alpha = 0.076 * Math.pow(U * U / (F * g), 0.22), gamma = 3.3;
  const S = w => { if (w <= 0) return 0; const s = w <= wp ? 0.07 : 0.09, r = Math.exp(-((w - wp) ** 2) / (2 * s * s * wp * wp)); return alpha * g * g * w ** -5 * Math.exp(-1.25 * (wp / w) ** 4) * gamma ** r; };
  return { wp, alpha, S };
}
// the share of a JONSWAP spectrum's energy below the frequency w1 (log-spaced midpoints from 0.3 wp, where it is under 1e-20
// of its peak, to 60 wp, and the w^-5 tail beyond exactly)
export function jonswapShare(J, w1) {
  const part = (a, b) => { let s = 0; const n = 4000, r = Math.log(b / a) / n; for (let i = 0; i < n; i++) { const w = a * Math.exp((i + 0.5) * r); s += J.S(w) * w * r; } return s; };
  const lo = 0.3 * J.wp, hi = 60 * J.wp, tail = J.S(hi) * hi / 4, all = part(lo, hi) + tail;
  if (w1 <= lo) return 0;
  return w1 >= hi ? 1 - J.S(hi) * hi ** 5 / 4 * w1 ** -4 / all : part(lo, w1) / all;
}
// wavenumber for a frequency: w^2 = g k tanh(k d), by Newton's method
export function wavenumber(w, d = Infinity, g = 9.81) {
  if (!Number.isFinite(d)) return w * w / g;
  let k = w * w / g;
  for (let i = 0; i < 40; i++) { const t = Math.tanh(k * d), f = g * k * t - w * w, df = g * t + g * k * d * (1 - t * t); const dk = f / df; k -= dk; if (Math.abs(dk) < 1e-12 * k) break; }
  return k;
}

// How a floating hull sits on a surface: the plane through the surface's heights over its waterplane (an ellipse length x
// beam, sampled on a grid along and across it, least squares), so waves shorter than the hull average out and long ones lift
// and tilt it. heightAt(x, z) is any surface (an ocean's at a time, or one faded in shallow water). Returns { y: the
// waterline's height at (x, z) (heave; the mean surface under the hull), pitch (radians, bow up), roll (radians, the
// starboard side, +z at yaw 0, down), residual (rms of the surface about the plane, m) }. yaw: the bow's direction, radians
// from +x toward +z.
export function floatPose(heightAt, x, z, yaw, { length = 20, beam = 6, samples = [5, 3] } = {}) {
  const [na, nb] = samples, cx = Math.cos(yaw), sz = Math.sin(yaw);
  let n = 0, su = 0, sv = 0, sh = 0, suu = 0, svv = 0, suv = 0, suh = 0, svh = 0; const pts = [];
  for (let i = 0; i < na; i++) for (let j = 0; j < nb; j++) {
    const u = na > 1 ? (i / (na - 1) - 0.5) * length * 0.9 : 0, v0 = nb > 1 ? (j / (nb - 1) - 0.5) * beam * 0.9 : 0;
    // (inside the waterplane's ellipse: the ends are narrow)
    const v = v0 * Math.sqrt(Math.max(0, 1 - (2 * u / length) ** 2));
    const px = x + cx * u - sz * v, pz = z + sz * u + cx * v, h = heightAt(px, pz);
    pts.push([u, v, h]); n++; su += u; sv += v; sh += h; suu += u * u; svv += v * v; suv += u * v; suh += u * h; svh += v * h;
  }
  // centred normal equations: h - mean = b (u - ubar) + c (v - vbar)
  const ub = su / n, vb = sv / n, hb = sh / n, Suu = suu - n * ub * ub, Svv = svv - n * vb * vb, Suv = suv - n * ub * vb, Suh = suh - n * ub * hb, Svh = svh - n * vb * hb;
  const det = Suu * Svv - Suv * Suv;
  const b = det > 1e-12 ? (Suh * Svv - Svh * Suv) / det : Suu > 1e-12 ? Suh / Suu : 0, c = det > 1e-12 ? (Svh * Suu - Suh * Suv) / det : Svv > 1e-12 ? Svh / Svv : 0;
  const y = hb - b * ub - c * vb;
  let r2 = 0; for (const [u, v, h] of pts) r2 += (h - (y + b * u + c * v)) ** 2;
  return { y, pitch: Math.atan(b), roll: -Math.atan(c), residual: Math.sqrt(r2 / n) };
}

export function createOcean(o = {}) {
  // (with a cutoff, the wind sea's waves are all longer than it: the tile at least 16 cutoffs (chosen), so its lattice has room
  // for them under the cutoff's wavenumber; a 256 m tile has only three for a 200 m cutoff)
  const kmax = o.cutoff > 0 ? TAU / o.cutoff : Infinity;
  const g = o.gravity ?? 9.81, d = o.depth ?? Infinity, L = Math.max(o.tile ?? 256, o.cutoff > 0 ? 16 * o.cutoff : 0), dk = TAU / L, Nw = o.components ?? 48, Ns = o.swellComponents ?? 8;
  const r = rng(o.seed ?? 1);
  // fixed wave vectors and phases (chosen once, so the sea changes smoothly when the wind does): wind-sea waves spread across
  // the frequencies a calm to a gale makes (log-spaced) and around the wind's heading; swell narrow, from its own heading
  let heading = o.heading ?? 0, swellHeading = o.swell?.heading ?? heading;
  const waves = [];
  const used = new Set();
  const addWave = (w0, theta, kind, band) => {
    const k0 = wavenumber(w0, d, g);
    let m = Math.round(k0 * Math.cos(theta) / dk), n = Math.round(k0 * Math.sin(theta) / dk);
    if (m === 0 && n === 0) m = 1;
    for (let tries = 0; used.has(`${m},${n}`) && tries < 8; tries++) { if (tries % 2) m += Math.sign(Math.cos(theta)) || 1; else n += Math.sign(Math.sin(theta)) || 1; }
    // (a wind-sea wave under a cutoff: where that left it shorter than the cutoff, or on a point taken, the free lattice point
    // nearest the wave's own wave vector among those no shorter)
    if (kind === 'sea' && Number.isFinite(kmax) && (Math.hypot(m, n) * dk > kmax * (1 + 1e-9) || used.has(`${m},${n}`))) {
      const tx = k0 * Math.cos(theta) / dk, tz = k0 * Math.sin(theta) / dk, R = Math.floor(kmax / dk);
      let best = null, bd = Infinity;
      for (let a = -R; a <= R; a++) for (let b = -R; b <= R; b++) {
        if ((a === 0 && b === 0) || Math.hypot(a, b) > R + 1e-9 || used.has(`${a},${b}`)) continue;
        const dd = (a - tx) ** 2 + (b - tz) ** 2; if (dd < bd) { bd = dd; best = [a, b]; }
      }
      if (!best) throw new Error(`createOcean: no room under the cutoff (${o.cutoff} m) for the wind sea's ${Nw} waves on a ${L} m tile; fewer components or a larger tile.`);
      [m, n] = best;
    }
    used.add(`${m},${n}`);
    const kx = m * dk, kz = n * dk, k = Math.hypot(kx, kz), w = Math.sqrt(g * k * (Number.isFinite(d) ? Math.tanh(k * d) : 1));
    waves.push({ kind, kx, kz, k, dir: [kx / k, kz / k], w, phase: r() * TAU, a: 0, band, theta: Math.atan2(kz, kx) });
  };
  // wind sea: frequencies from 0.75 to 9 rad/s (periods 8.4 s to 0.7 s), directions cos^2-spread about the heading
  // (with a cutoff, up to the frequency of a wave cutoff metres long: shallow-water theory's w^2 = g k tanh(k d))
  // (a cutoff whose frequency falls under 1.5 rad/s, a wave longer than about 27 m in deep water: from half its frequency, so
  // the long waves it keeps carry their share where the spectrum has it. Measured on JONSWAP's energy below the cutoff, for a
  // 15 m/s wind over 200 km (its peak at 0.70 rad/s), eight seeds: from 0.75 rad/s the waves' energy-weighted mean frequency
  // came out 19, 16 and 11 % high at cutoffs of 40, 60 and 100 m; from half the cutoff's, 4.9, 0.4 and 0.1 %; within 2.3 %
  // either way for seas peaking above 0.75)
  const w1 = o.cutoff > 0 ? Math.sqrt(g * (TAU / o.cutoff) * (Number.isFinite(d) ? Math.tanh(TAU / o.cutoff * d) : 1)) : 9, w0 = Math.min(0.75, 0.5 * w1);
  for (let i = 0; i < Nw; i++) {
    const t = (i + r()) / Nw, w = w0 * Math.pow(w1 / w0, t), band = (w1 / w0) ** (1 / Nw);
    const spread = (r() + r() + r() - 1.5) * 1.1;   // about +-60 degrees, most near the wind
    addWave(w, heading + spread, 'sea', w * (band - 1));
  }
  const sw = o.swell ?? { height: 0, period: 10 };
  for (let i = 0; i < Ns; i++) { const w = TAU / (sw.period ?? 10) * (0.85 + 0.3 * (i + r()) / Ns); addWave(w, swellHeading + (r() - 0.5) * 0.25, 'swell', 0); }

  let wind = o.wind ?? 8, fetch = o.fetch ?? 20000, swellH = sw.height ?? 0, scale = 1, chop = o.choppiness ?? 0.8, lambda = 0;
  const stats = {};
  function amplitudes() {
    const J = jonswap(Math.max(wind, 0.5), fetch, g);
    // each wind-sea wave carries its band's share of the spectrum (energy 2 S dw split among the waves in it), weighted by a
    // directional spreading normalised over the waves that share a band
    const sea = waves.filter(v => v.kind === 'sea');
    let m0 = 0;
    for (const v of sea) {
      const dth = v.theta - heading, wrapped = Math.atan2(Math.sin(dth), Math.cos(dth)), spread = Math.max(0, Math.cos(wrapped)) ** 2;
      v.a = Math.sqrt(Math.max(0, 2 * J.S(v.w) * v.band * spread));
      m0 += v.a * v.a / 2;
    }
    // renormalise so the sea's significant height is JONSWAP's growth law, g Hs / U^2 = 0.0016 (g F / U^2)^(1/2) (the
    // spectrum's shape sets how the energy spreads over the waves; its integral and the growth law disagree by 10 to 30 %)
    const HsLaw = 0.0016 * Math.sqrt(g * fetch / (Math.max(wind, 0.5) ** 2)) * Math.max(wind, 0.5) ** 2 / g, share = o.cutoff > 0 ? jonswapShare(J, w1) : 1, target = share * (HsLaw / 4) ** 2;
    const f = m0 > 0 ? Math.sqrt(target / m0) : 0; for (const v of sea) v.a *= f * scale;
    const swl = waves.filter(v => v.kind === 'swell'), each = swellH > 0 ? (swellH / 4) * Math.sqrt(2 / swl.length) : 0;
    for (const v of swl) v.a = each * scale;
    // how far crests lean: the choppiness share of the most the sea can take without folding (sum of k a <= 1)
    const ka = waves.reduce((t, v) => t + v.k * v.a, 0); lambda = ka > 0 ? Math.min(1, chop / ka) : 0;
    const var_ = waves.reduce((t, v) => t + v.a * v.a / 2, 0);
    Object.assign(stats, { Hs: 4 * Math.sqrt(var_), HsSea: HsLaw * scale, HsJonswap: HsLaw * scale, Tp: TAU / J.wp, wp: J.wp, lambda, foldMargin: 1 - lambda * ka, wind, fetch, swell: swellH, ...(o.cutoff > 0 ? { cutoff: o.cutoff, share } : {}) });
    writeUniforms();
  }
  // ---- CPU evaluation
  // the point that started at (x, z) at time t: horizontal displacement (leaning crests) and height
  function displacement(x, z, t) {
    let dx = 0, dy = 0, dz = 0;
    for (const v of waves) { if (!v.a) continue; const th = v.kx * x + v.kz * z - v.w * t + v.phase, s = Math.sin(th), c = Math.cos(th); dx -= lambda * v.a * v.dir[0] * s; dz -= lambda * v.a * v.dir[1] * s; dy += v.a * c; }
    return [dx, dy, dz];
  }
  // the surface's height above the world point (x, z): find the point whose displaced position lands there (fixed point)
  function heightAt(x, z, t) { const [px, pz] = startOf(x, z, t); return displacement(px, pz, t)[1]; }
  // the start point whose displaced position is above (x, z) (the crests lean, so it is not (x, z) itself)
  function startOf(x, z, t) { let px = x, pz = z; for (let i = 0; i < 4; i++) { const [dx, , dz] = displacement(px, pz, t); px = x - dx; pz = z - dz; } return [px, pz]; }
  // water velocity at (x, y, z): linear theory's orbital motion (a w, the same along and up), fading with depth below the
  // surface (deep water: e^{k (y - eta)}; a finite depth d: cosh k (z + d) / sinh k d along, sinh / sinh up, so the water
  // the surface needs is there to move); its vertical part is the surface's own rise and fall
  function velocityAt(x, y, z, t) {
    const [px, pz] = startOf(x, z, t), eta = displacement(px, pz, t)[1], below = Math.min(0, y - eta);
    let u = 0, vv = 0, w = 0;
    for (const v of waves) {
      if (!v.a) continue;
      const th = v.kx * px + v.kz * pz - v.w * t + v.phase;
      // deep water: e^{k z}; at a finite depth d, linear theory's cosh k (z + d) / sinh k d along and sinh / sinh up
      const zz = Math.max(below, -d), fh = Number.isFinite(d) ? Math.cosh(v.k * (zz + d)) / Math.sinh(v.k * d) : Math.exp(v.k * below), fv = Number.isFinite(d) ? Math.sinh(v.k * (zz + d)) / Math.sinh(v.k * d) : fh;
      u += fh * v.w * v.a * v.dir[0] * Math.cos(th); w += fh * v.w * v.a * v.dir[1] * Math.cos(th); vv += fv * v.w * v.a * Math.sin(th);
    }
    return [u, vv, w];
  }
  // the surface's slope (d eta / dx, d eta / dz) at the start point (x, z), ignoring the lean
  function slopeAt(x, z, t) { let sx = 0, sz = 0; for (const v of waves) { if (!v.a) continue; const s = Math.sin(v.kx * x + v.kz * z - v.w * t + v.phase); sx -= v.a * v.kx * s; sz -= v.a * v.kz * s; } return [sx, sz]; }
  // whitecaps where the leaning crests crowd together: the Jacobian of the horizontal map below 1 (foam where it drops low)
  function jacobian(x, z, t) {
    let jxx = 1, jzz = 1, jxz = 0;
    for (const v of waves) { if (!v.a) continue; const c = Math.cos(v.kx * x + v.kz * z - v.w * t + v.phase), q = lambda * v.a * v.k * c; jxx -= q * v.dir[0] * v.dir[0]; jzz -= q * v.dir[1] * v.dir[1]; jxz -= q * v.dir[0] * v.dir[1]; }
    return jxx * jzz - jxz * jxz;
  }

  // ---- GPU: the waves as uniform arrays (kx, kz, w, phase) and (a, dirx, dirz, k)
  const N = waves.length;
  const A = uniformArray(waves.map(() => new THREE.Vector4()), 'vec4'), B = uniformArray(waves.map(() => new THREE.Vector4()), 'vec4');
  const U = { lambda: uniform(0), time: uniform(0) };
  function writeUniforms() {
    if (!A) return;
    waves.forEach((v, i) => { A.array[i].set(v.kx, v.kz, v.w, v.phase); B.array[i].set(v.a, v.dir[0], v.dir[1], v.k); });
    U.lambda.value = lambda;
  }
  // displacement of the start point xz at time t (TSL): vec4(dx, dy, dz, jacobian)
  const tslDisplacement = Fn(([xz, t]) => {
    const acc = vec4(0, 0, 0, 0).toVar(), jxx = float(1).toVar(), jzz = float(1).toVar(), jxz = float(0).toVar();
    Loop(N, ({ i }) => {
      const a4 = A.element(i), b4 = B.element(i), th = a4.x.mul(xz.x).add(a4.y.mul(xz.y)).sub(a4.z.mul(t)).add(a4.w), s = sin(th), c = cos(th), la = U.lambda.mul(b4.x);
      acc.addAssign(vec4(la.mul(b4.y).mul(s).negate(), b4.x.mul(c), la.mul(b4.z).mul(s).negate(), 0));
      const q = la.mul(b4.w).mul(c);
      jxx.subAssign(q.mul(b4.y).mul(b4.y)); jzz.subAssign(q.mul(b4.z).mul(b4.z)); jxz.subAssign(q.mul(b4.y).mul(b4.z));
    });
    return vec4(acc.xyz, jxx.mul(jzz).sub(jxz.mul(jxz)));
  });
  // the height above a world point (TSL): three fixed-point steps back to the start point
  const tslHeight = Fn(([xz, t]) => {
    const p = vec2(xz).toVar();
    for (let k = 0; k < 3; k++) { const dsp = tslDisplacement(p, t); p.assign(vec2(xz.x.sub(dsp.x), xz.y.sub(dsp.z))); }
    return tslDisplacement(p, t).y;
  });

  // the water's velocity at a world point (TSL): linear theory's orbital motion, fading with depth below the surface (as
  // velocityAt on the CPU); y is measured from the sea's mean level
  const tslVelocity = Fn(([p, t]) => {
    const xz = vec2(p.x, p.z), s0 = vec2(xz).toVar();
    for (let k = 0; k < 3; k++) { const dsp = tslDisplacement(s0, t); s0.assign(vec2(xz.x.sub(dsp.x), xz.y.sub(dsp.z))); }
    const eta = tslDisplacement(s0, t).y, below = p.y.sub(eta).min(0);
    const v = vec3(0).toVar();
    Loop(N, ({ i }) => {
      const a4 = A.element(i), b4 = B.element(i), th = a4.x.mul(s0.x).add(a4.y.mul(s0.y)).sub(a4.z.mul(t)).add(a4.w);
      const amp = a4.z.mul(b4.x);
      if (Number.isFinite(d)) {
        const kz = b4.w.mul(below.max(-d).add(d)), kd = b4.w.mul(d), sh = kd.exp().sub(kd.negate().exp()).mul(0.5);
        const fh = kz.exp().add(kz.negate().exp()).mul(0.5).div(sh).mul(amp), fv = kz.exp().sub(kz.negate().exp()).mul(0.5).div(sh).mul(amp);
        v.addAssign(vec3(fh.mul(b4.y).mul(cos(th)), fv.mul(sin(th)), fh.mul(b4.z).mul(cos(th))));
      } else {
        const f = b4.w.mul(below).exp().mul(amp);
        v.addAssign(vec3(f.mul(b4.y).mul(cos(th)), f.mul(sin(th)), f.mul(b4.z).mul(cos(th))));
      }
    });
    return v;
  });
  amplitudes();
  return {
    waves, stats, tile: L, depth: d, gravity: g,
    setWind(speed, h) { wind = speed; if (h !== undefined) heading = h; amplitudes(); },
    setSwell(h) { swellH = h; amplitudes(); },
    setScale(s) { scale = s; amplitudes(); },
    setChoppiness(c) { chop = c; amplitudes(); },
    displacement, heightAt, velocityAt, slopeAt, jacobian, startOf, get lambda() { return lambda; },
    // a hull floating on this sea at time t (floatPose over heightAt)
    floatPose: (x, z, yaw, t, opts) => floatPose((px, pz) => heightAt(px, pz, t), x, z, yaw, opts),
    tsl: { uniforms: U, A, B, displacement: tslDisplacement, height: tslHeight, velocity: tslVelocity },
    // bake the sea over its tile into textures each frame (for drawing): displacement (xyz) and fold (w), and the normal
    bake(renderer, res = 256) {
      const disp = new THREE.StorageTexture(res, res), norm = new THREE.StorageTexture(res, res);
      for (const tx of [disp, norm]) { tx.type = THREE.HalfFloatType; tx.wrapS = tx.wrapT = THREE.RepeatWrapping; tx.magFilter = tx.minFilter = THREE.LinearFilter; }
      const cell = L / res;
      const pass = Fn(() => {
        const ix = int(instanceIndex).mod(res), iz = int(instanceIndex).div(res), xz = vec2(float(ix).add(0.5).mul(cell), float(iz).add(0.5).mul(cell));
        const D = tslDisplacement(xz, U.time);
        textureStore(disp, ivec2(ix, iz), D);
        // the normal from the displaced surface's tangents (finite differences of the displacement, one texel apart)
        const Dx = tslDisplacement(xz.add(vec2(cell, 0)), U.time), Dz = tslDisplacement(xz.add(vec2(0, cell)), U.time);
        const tx = vec3(float(cell).add(Dx.x).sub(D.x), Dx.y.sub(D.y), Dx.z.sub(D.z)), tz = vec3(Dz.x.sub(D.x), Dz.y.sub(D.y), float(cell).add(Dz.z).sub(D.z));
        textureStore(norm, ivec2(ix, iz), vec4(normalize(tz.cross(tx)), clamp(D.w, -1, 2)));
      })().compute(res * res);
      return { displacement: disp, normal: norm, res, cell, step(t) { U.time.value = t; renderer.compute(pass); } };
    },
  };
}
