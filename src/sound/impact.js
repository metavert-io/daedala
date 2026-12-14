// Impacts from what strikes what (plain JavaScript writing Float32Array buffers: browser-safe, testable without an audio
// device, the same samples for the same seed): a steel ball dropping onto a rail, a domino tipping onto the next, a weight
// landing on a board, a felt hammer on oak. A contact event (the two bodies' materials, how fast they met, their effective
// mass) becomes a sound in two steps:
//
//   The contact (Hertz): two elastic bodies pressed together touch over a patch that grows with the load, so the contact is
//     a smooth pulse, close to a half-sine, lasting
//       tau = 2.868 (m*^2 / (R* E*^2 v))^(1/5),
//     m* the effective mass (1 / (1/m1 + 1/m2)), R* the effective radius at the contact (1 / (1/R1 + 1/R2): a flat face has
//     1/R = 0), E* = 1 / ((1 - nu1^2) / E1 + (1 - nu2^2) / E2), v the speed of approach (Johnson, Contact Mechanics, 11.1;
//     Goldsmith, Impact). Its peak force is (4/3) E* sqrt(R*) d^(3/2) at the deepest indentation d = (15 m* v^2 /
//     (16 E* sqrt(R*)))^(2/5). Steel on steel lasts tens of microseconds (a broadband click: it rings everything); felt
//     on oak milliseconds (a thud: the highs never start). The half-sine's spectrum, |cos(pi f tau) / (1 - (2 f tau)^2)|
//     (contactSpectrum, shared with the clock), weights every mode it excites: a harder, faster blow is brighter.
//
//   The bodies' modes, from textbook formulas by shape (each mode decays at its loss factor, T60 = 6.91 / (pi f eta), eta
//   rising gently with frequency, so the highs die first):
//     - bar and block (l x w x t, bending across t: a ruler, a rail, a domino): the free-free Euler-Bernoulli beam,
//       f_n = (beta_n l)^2 / (2 pi l^2) sqrt(E I / rho A), (beta l) = 4.730, 7.853, 10.996, 14.137, I / A = t^2 / 12; also
//       its bending across w and the first longitudinal mode c / 2l. A block (thick for its length) is lowered by shear and
//       rotary inertia (Timoshenko): each mode by 1 / sqrt(1 + (beta t)^2 (1 + E / kG) / 12), k = 5/6;
//     - plate (l x w x t, a board, a bench top, a tray): simply supported, f_mn = (pi / 2) sqrt(D / rho t) (m^2 / l^2 +
//       n^2 / w^2), D = E t^3 / 12 (1 - nu^2);
//     - disc (diameter, thickness: a lid, a wheel, a coin): free, f = lambda^2 / (2 pi a^2) sqrt(D / rho t),
//       lambda^2 = 5.253, 9.084, 12.23, 20.52 (Leissa, Vibration of Plates);
//     - shell (diameter, thickness: a cup, a bell, a pot): the hemispherical shell's inextensional modes after Rayleigh
//       (the clock's bellModes), scaled to the material by sqrt(E / rho (1 + nu));
//     - sphere (diameter): Lamb's modes of a solid elastic sphere, omega R / c_s = 2.64 (the lowest spheroidal), 3.42, 3.86,
//       c_s = sqrt(G / rho): a marble rings far above hearing, so its click is what it rings in what it strikes.
//   Small bodies radiate their low modes poorly (a short dipole): modes below about 150 Hz are let through as f^2 /
//   (f^2 + 150^2).
//
//   Loudness: the struck surface's velocity goes with the speed of the blow, and the energy with the mass: the level is
//   0.25 v sqrt(m* / 0.02 kg), softened past 3 (3.5 tanh(level / 3.5)), so louder hits are louder but never clip wildly. A
//   hard pair (tau under 0.2 ms) adds the contact's own click; a soft one (felt, cork, rubber, paper, linen, leather, wax)
//   a dull thud: a burst of noise low-passed at about 1 / tau.
//
//   impactSound({ sampleRate, a, b, speed (m/s), mass (kg, effective), radius (m at the contact; default from the
//     shapes), shape, size (the struck body, a: [l, w, t] m or a diameter), shapeB, sizeB (the other; b 'scenery' is an
//     oak bench top), seconds (cap, 1.2), seed }) -> { samples, modes: [[Hz, amplitude, T60 s, which]], tau, force,
//     duration, peak (the level: samples are not normalised), level }
//   hertzContact({ a, b, speed, mass, radius }) -> { tau, force, depth, Estar, Rstar }
//   strikeModes({ material, shape, size, count }) -> [[Hz, amplitude, T60 s]]
//   createImpactBank({ sampleRate, maxEntries, variants }) -> { get(params) -> { samples, gain, key }, size, clear() }:
//     hits bucketed by material pair, shapes, size (powers of two), mass (powers of two) and speed (six steps a decade),
//     each made once and played with a gain for the exact speed; `variants` seeds per bucket, taken in turn, so a run of
//     dominoes does not click identically.
import { contactSpectrum, bellModes, CLOCK_MATERIALS } from './clock.js';

const TAU = 2 * Math.PI;
const rng = seed => { let s = (seed * 2654435761) >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; };

// Young's modulus (Pa), density (kg/m^3), Poisson's ratio, loss factor: typical handbook values; wood along the grain;
// soft goods as their bulk (felt, cork and rubber compress before they ring, so their contacts are long and dull)
export const IMPACT_MATERIALS = {
  steel: { E: 200e9, rho: 7850, nu: 0.29, eta: 1e-3 },
  iron: { E: 110e9, rho: 7200, nu: 0.26, eta: 4e-3 },       // cast iron: graphite flakes damp it
  brass: { E: 100e9, rho: 8500, nu: 0.34, eta: 1.5e-3 },
  copper: { E: 117e9, rho: 8900, nu: 0.34, eta: 2e-3 },
  oak: { E: 11e9, rho: 720, nu: 0.35, eta: 0.012 },
  pine: { E: 9e9, rho: 480, nu: 0.35, eta: 0.015 },
  birch: { E: 13e9, rho: 650, nu: 0.35, eta: 0.012 },
  felt: { E: 1.5e6, rho: 300, nu: 0.3, eta: 0.6 },
  cork: { E: 2e7, rho: 240, nu: 0.05, eta: 0.25 },
  rubber: { E: 5e6, rho: 1100, nu: 0.49, eta: 0.3 },
  ceramic: { E: 70e9, rho: 2300, nu: 0.22, eta: 2e-3 },      // glazed stoneware
  terracotta: { E: 20e9, rho: 1900, nu: 0.2, eta: 0.02 },    // porous fired clay
  glass: { E: 70e9, rho: 2500, nu: 0.22, eta: 1e-3 },
  wax: { E: 2e8, rho: 950, nu: 0.45, eta: 0.15 },
  paper: { E: 3e9, rho: 800, nu: 0.3, eta: 0.08 },
  leather: { E: 1e8, rho: 900, nu: 0.4, eta: 0.2 },
  linen: { E: 5e7, rho: 1500, nu: 0.3, eta: 0.3 },
};
const SOFT = 5e8;   // below this E a material thuds rather than rings
const matOf = name => IMPACT_MATERIALS[name] ?? IMPACT_MATERIALS.oak;   // (unknown names and 'scenery': oak)
// what an unnamed 'scenery' body is: an oak bench top
const SCENERY = { material: 'oak', shape: 'plate', size: [0.8, 0.5, 0.035] };

/** The Hertzian contact between two bodies: its duration (s), peak force (N) and deepest indentation (m). */
export function hertzContact({ a = 'steel', b = 'steel', speed = 1, mass = 0.01, radius = 0.01 } = {}) {
  const A = matOf(a), B = matOf(b === 'scenery' ? 'oak' : b);
  const Estar = 1 / ((1 - A.nu * A.nu) / A.E + (1 - B.nu * B.nu) / B.E), Rstar = Math.max(radius, 1e-5), v = Math.max(Math.abs(speed), 1e-4), m = Math.max(mass, 1e-6);
  const raw = 2.868 * Math.pow((m * m) / (Rstar * Estar * Estar * v), 0.2);
  const tau = Math.min(0.02, Math.max(1e-5, raw));
  const depth = Math.pow((15 * m * v * v) / (16 * Estar * Math.sqrt(Rstar)), 0.4), force = (4 / 3) * Estar * Math.sqrt(Rstar) * Math.pow(depth, 1.5);
  return { tau, force, depth, Estar, Rstar, raw };
}

const dims = (size, shape) => {
  if (Array.isArray(size)) { const s = [...size].map(Number); while (s.length < 3) s.push(s[s.length - 1] ?? 0.01); return s.map(x => Math.max(x, 1e-4)); }
  const d = Math.max(Number(size) || 0.02, 1e-4);
  return shape === 'shell' || shape === 'disc' ? [d, d, d * 0.04] : [d, d, d];
};
// the loss factor at f: a little more at higher frequencies (radiation and the material's own)
const etaAt = (eta, f) => eta * Math.min(4, Math.max(0.7, Math.pow(f / 1000, 0.3)));
const t60 = (f, eta) => 6.91 / (Math.PI * f * etaAt(eta, f));

/** A body's modes by shape: [[Hz, amplitude, T60 s]], lowest first (amplitudes fall with the mode). */
export function strikeModes({ material = 'oak', shape = 'block', size = 0.05, count = 6 } = {}) {
  const M = matOf(material), [l0, w0, t0] = dims(size, shape), c = Math.sqrt(M.E / M.rho), G = M.E / (2 * (1 + M.nu));
  const out = [];
  const push = (f, amp) => { if (f > 0 && Number.isFinite(f)) out.push([f, amp, t60(f, M.eta)]); };
  if (shape === 'bar' || shape === 'block') {
    // the long way, bending across the thinnest dimension and the other; then the first longitudinal mode
    const [l, w, t] = [l0, w0, t0].sort((x, y) => y - x);
    const BL = [4.730, 7.853, 10.996, 14.137];
    BL.forEach((bl, n) => {
      for (const [h, amp] of [[t, 1], [w, 0.35]]) {
        let f = (bl * bl) / (TAU * l * l) * (h / Math.sqrt(12)) * c;
        if (shape === 'block' || h / l > 0.1) { const beta = bl / l; f /= Math.sqrt(1 + (beta * h) ** 2 * (1 + M.E / ((5 / 6) * G)) / 12); }
        push(f, amp / (1 + n * 0.6));
      }
    });
    push(c / (2 * l), 0.15);
  } else if (shape === 'plate') {
    const [a, b, h] = [l0, w0, t0], D = M.E * h ** 3 / (12 * (1 - M.nu * M.nu)), k = (Math.PI / 2) * Math.sqrt(D / (M.rho * h));
    for (const [m, n, amp] of [[1, 1, 1], [2, 1, 0.6], [1, 2, 0.6], [2, 2, 0.4], [3, 1, 0.35], [1, 3, 0.35], [3, 2, 0.25], [2, 3, 0.25]]) push(k * (m * m / (a * a) + n * n / (b * b)), amp);
  } else if (shape === 'disc') {
    const a = l0 / 2, h = t0, D = M.E * h ** 3 / (12 * (1 - M.nu * M.nu)), k = Math.sqrt(D / (M.rho * h)) / (a * a) / TAU;
    [[5.253, 1], [9.084, 0.7], [12.23, 0.5], [20.52, 0.35], [21.6, 0.25]].forEach(([l2, amp]) => push(l2 * k, amp));
  } else if (shape === 'shell') {
    // the clock bell's shell modes, moved from bell metal to this material
    const ref = CLOCK_MATERIALS['bell-metal'], scale = Math.sqrt(M.E / (M.rho * (1 + M.nu))) / Math.sqrt(ref.E / (ref.rho * (1 + ref.nu)));
    bellModes({ diameter: l0, thickness: t0, material: 'bell-metal', count: Math.max(count, 2) }).forEach((m, k) => push(m.f * scale, 1 / (1 + k * 0.5)));
  } else if (shape === 'sphere') {
    const R = l0 / 2, cs = Math.sqrt(G / M.rho);
    [[2.64, 1], [3.42, 0.5], [3.86, 0.4]].forEach(([k, amp]) => push(k * cs / (TAU * R), amp));
  } else throw new Error(`impact: shape '${shape}' is not bar, block, plate, disc, shell or sphere`);
  out.sort((x, y) => x[0] - y[0]);
  return out.slice(0, count);
}

// the contact radius a body offers: a ball its radius, a corner or edge about half its thickness, a flat face none (1/R = 0)
const contactRadius = (shape, s) => (shape === 'sphere' ? s[0] / 2 : shape === 'plate' ? Infinity : Math.max(Math.min(...s) * 0.5, 0.0015));
function ring(out, sampleRate, modes, r, attack = 0.0001) {
  for (const [f, amp, T] of modes) {
    if (!(f > 0 && f < sampleRate * 0.45) || !amp) continue;
    const ph = r() * TAU, n = Math.min(out.length, Math.ceil(T * 1.2 * sampleRate)), w = TAU * f / sampleRate, d = Math.exp(-6.91 / (T * sampleRate)), na = Math.max(1, attack * sampleRate);
    let e = amp;
    for (let k = 0; k < n; k++) { out[k] += e * Math.sin(ph + w * k) * Math.min(1, k / na); e *= d; if (e < 1e-6 * amp) break; }
  }
}

/** One impact between two bodies: the contact's pulse ringing both bodies' modes, at an absolute level. */
export function impactSound({ sampleRate = 44100, a = 'steel', b = 'scenery', speed = 1, mass = 0.01, radius, shape = 'block', size = 0.05, shapeB, sizeB, seconds = 1.2, seed = 1 } = {}) {
  const r = rng(seed * 17 + 5);
  const scenery = b === 'scenery', matB = scenery ? SCENERY.material : b, shB = shapeB ?? (scenery ? SCENERY.shape : 'plate'), sB = dims(sizeB ?? (scenery ? SCENERY.size : [0.3, 0.2, 0.02]), shB), sA = dims(size, shape);
  const R = radius ?? 1 / (1 / contactRadius(shape, sA) + 1 / contactRadius(shB, sB));
  const hc = hertzContact({ a, b: matB, speed, mass, radius: Number.isFinite(R) ? R : 0.05 });
  const tau = hc.tau, v = Math.abs(speed);
  // both bodies' modes, weighted by the pulse's spectrum and how well they radiate; b a little less (it is often the big one)
  const modes = [];
  const add = (list, share, which) => { for (const [f, amp, T] of list) { const w = share * amp * contactSpectrum(f, tau) * (f * f / (f * f + 150 * 150)); if (w > 1e-5) modes.push([f * (1 + (r() - 0.5) * 0.006), w, T, which]); } };
  add(strikeModes({ material: a, shape, size: sA, count: 8 }), 1, 'a');
  add(strikeModes({ material: matB, shape: shB, size: sB, count: 8 }), 0.8, 'b');
  const soft = Math.min(matOf(a).E, matOf(matB).E) < SOFT, hard = tau < 2e-4;
  // how long: until every mode has fallen 60 dB below the strongest (a mode starting weaker gets there sooner), plus the
  // pulse; at least 30 ms
  const top = modes.reduce((m, x) => Math.max(m, x[1]), 0);
  let dur = 0.03;
  for (const [f, amp, T] of modes) if (amp > top * 1e-3 && f < sampleRate * 0.45) dur = Math.max(dur, T * Math.log10(amp / (top * 1e-3)) / 3);
  dur = Math.min(seconds, dur + 4 * tau + 0.01);
  const out = new Float32Array(Math.max(1, Math.round(dur * sampleRate)));
  ring(out, sampleRate, modes.map(([f, w, T]) => [f, w, T]), r, Math.max(tau, 5e-5));
  // the contact's own sound: a hard pair's click (the pulse itself and a millisecond of hiss), a soft one's thud
  let mp = 0; for (const x of out) mp = Math.max(mp, Math.abs(x));
  const base = Math.max(mp, 1e-6);
  if (hard) {
    const nc = Math.max(2, Math.round(tau * sampleRate)), nn = Math.round(0.0012 * sampleRate);
    for (let k = 0; k < Math.min(nc, out.length); k++) out[k] += Math.sin(Math.PI * k / nc) * base * 0.6;
    for (let k = 0; k < Math.min(nn, out.length); k++) out[k] += (r() * 2 - 1) * base * 0.25 * Math.exp(-k / (nn / 4));
  }
  if (soft) {
    // a burst of noise a few contact times long, low-passed at about 1 / tau (felt, cork: a dull thump)
    const nb = Math.min(out.length, Math.round((4 * tau + 0.006) * sampleRate)), kk = 1 - Math.exp(-TAU * Math.min(4000, 0.6 / tau) / sampleRate);
    let y = 0, y2 = 0;
    for (let k = 0; k < nb; k++) { y += kk * ((r() * 2 - 1) - y); y2 += kk * (y - y2); out[k] += y2 * base * 3 * Math.sin(Math.PI * k / nb); }
  }
  // the absolute level: the blow's speed and mass, softened
  let peak = 0; for (const x of out) peak = Math.max(peak, Math.abs(x));
  const lin = 0.25 * v * Math.sqrt(Math.max(mass, 1e-6) / 0.02), level = 3.5 * Math.tanh(lin / 3.5);
  const k = peak > 0 ? level / peak : 0;
  for (let i = 0; i < out.length; i++) out[i] *= k;
  // a gentle fade over the last 5 ms so a cap never ends on a click
  const nf = Math.min(out.length, Math.round(0.005 * sampleRate)); for (let i = 0; i < nf; i++) out[out.length - 1 - i] *= i / nf;
  return { samples: out, modes: modes.map(([f, w, T, which]) => [+f.toFixed(2), +(w * k).toPrecision(4), +T.toFixed(4), which]), tau, force: hc.force, duration: out.length / sampleRate, peak: level, level, soft, hard };
}

/** Impacts made once per bucket and reused: for pages that play hundreds of hits. */
export function createImpactBank({ sampleRate = 44100, maxEntries = 256, variants = 3 } = {}) {
  const cache = new Map(), turn = new Map();
  const log2b = x => Math.round(Math.log2(Math.max(x, 1e-5)));
  const sizeKey = s => (Array.isArray(s) ? s.map(log2b).join(',') : String(log2b(s ?? 0.05)));
  return {
    get size() { return cache.size; },
    clear() { cache.clear(); turn.clear(); },
    get(p = {}) {
      const speed = Math.max(Math.abs(p.speed ?? 1), 1e-3), sb = Math.round(6 * Math.log10(speed)), sv = Math.pow(10, sb / 6);
      const mass = p.mass ?? 0.01, mb = log2b(mass);
      const base = [p.a ?? 'steel', p.b ?? 'scenery', p.shape ?? 'block', p.shapeB ?? '', sizeKey(p.size), sizeKey(p.sizeB), mb, sb].join('|');
      const vi = turn.get(base) ?? 0; turn.set(base, (vi + 1) % Math.max(1, variants));
      const key = `${base}|${vi}`;
      let e = cache.get(key);
      if (e) { cache.delete(key); cache.set(key, e); }   // most recently used last
      else {
        let h = 0; for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
        e = impactSound({ ...p, sampleRate, speed: sv, mass: Math.pow(2, mb), seed: (h % 100000) + 1 }).samples;
        cache.set(key, e);
        while (cache.size > maxEntries) cache.delete(cache.keys().next().value);
      }
      // the exact speed and mass by gain (the level goes as v sqrt(m), until it softens near the top)
      const gain = (speed / sv) * Math.sqrt(Math.max(mass, 1e-6) / Math.pow(2, mb));
      return { samples: e, gain, key };
    },
  };
}
