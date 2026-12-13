// A clock's sounds from what makes them (plain JavaScript writing Float32Array buffers: browser-safe, testable without an audio
// device, the same samples for the same seed):
//
//   clockTick: one beat of an anchor escapement. The escape-wheel tooth slides off the impulse face of one pallet (the
//     release: a faint click), the wheel turns free for a few milliseconds (the drop), and the next tooth strikes the other
//     pallet's face (the lock: the loud click). The strike is a short Hertzian contact (tens of microseconds: brass tooth on
//     hardened steel), so it is broadband; it rings what it touches, each at its own modes:
//       - the anchor's arm, a small steel cantilever: f = (1.875^2 / 2 pi l^2) r sqrt(E / rho), r = t / sqrt(12);
//       - the escape wheel, a thin brass disc with a free rim: f = (lambda^2 / 2 pi a^2) sqrt(D / rho h), lambda^2 = 5.25, 9.08,
//         12.2 for its (2,0), (0,1) and (3,0) modes (Leissa, Vibration of Plates), D = E h^3 / 12 (1 - nu^2);
//       - the movement's plates, brass on four pillars: a simply supported plate's (1,1), (2,1), (1,2) modes,
//         f = (pi / 2) sqrt(D / rho h) (m^2 / a^2 + n^2 / b^2);
//       - carried down the seatboard into the case: its wooden panels (the same plate formula, wood across the grain is
//         the stiffness that matters least: E along it is used, a jointed panel's loss factor 0.04), the air in the trunk
//         (a closed pipe: c / 2 h and 2 c / 2 h) and the trunk as a Helmholtz resonator through its throat into the hood
//         (c / 2 pi sqrt(A / V L'), L' the board's thickness plus 1.7 r of end correction).
//     The contact's force is a half-sine of duration tau, whose spectrum |cos(pi f tau) / (1 - (2 f tau)^2)| weights every
//     mode (a shorter contact is brighter). Each mode decays at its loss factor: T60 = 6.91 / (pi f eta).
//     Tick and tock are the two pallets: the entry pallet's arm is a little shorter and strikes harder and quicker than the
//     exit pallet's, so the tick is brighter and louder and its arm rings higher.
//     clockTick({ sampleRate, kind: 'tick' | 'tock', strength 0..1, case: { size: [w, h, d] (the trunk inside, m), wood:
//       'oak' | 'mahogany' | 'pine', thickness (m), opening (m^2, the throat into the hood) }, wheel: { diameter, thickness },
//       plate: { size: [w, h], thickness }, seed }) -> { samples, modes: [[Hz, amplitude, T60 s, what]], events: { release,
//       lock } (s), duration }
//
//   bellStrike: a hemispherical clock bell struck at its rim by the hammer. Its partials are the inextensional bending modes of
//     a thin hemispherical shell (Rayleigh, Theory of Sound, vol. 1, ch. X: displacements u = sin t tan^n(t/2), v likewise,
//     w = (n + cos t) tan^n(t/2), changes of curvature (n^3 - n) tan^n(t/2) / a^2 sin^2 t), whose energy balance gives
//       f_n = (1 / 2 pi) (h / a^2) sqrt(E / 3 rho (1 + nu)) n (n^2 - 1) sqrt(I1 / I2),
//       I1 = int_0^(pi/2) tan^2n(t/2) / sin^3 t dt,  I2 = int_0^(pi/2) tan^2n(t/2) (2 sin^2 t + (n + cos t)^2) sin t dt:
//     the n = 2 mode (four nodes round the rim) is the note; the ratios n = 2..7 come out 1 : 2.810 : 5.432 : 8.839 : 13.02 :
//     17.97 (computed here by Simpson's rule; a real bell, thicker at the rim, sits a few per cent off). Frequency goes as
//     thickness over the radius squared. Each mode is two degenerate shapes (cos n phi, sin n phi) that a real casting splits a
//     little (a part in a thousand or so): heard as a slow beat, the bell's warble. Decay by mode: T60 = 6.91 / (pi f eta),
//     eta rising as sqrt(f) (radiation), so the higher partials die first. The hammer's contact time sets how bright the blow
//     is (the half-sine's spectrum again); its click is in the first millisecond.
//     bellModes({ diameter, thickness, material, count }) -> [{ n, f, ratio }]
//     bellStrike({ sampleRate, diameter (m), thickness (m), material: 'bell-metal' | 'bronze' | 'brass', hammer: { contact (s),
//       strength 0..1 }, seconds, seed }) -> { samples, partials: [[Hz, amplitude, T60 s]], fundamental }
//     hourStrike(count, { interval (s between blows: the strike train's fly), ...bellStrike's }) -> { samples, onsets (s), blow }
const TAU = 2 * Math.PI, C_AIR = 343;
const rng = seed => { let s = (seed * 2654435761) >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; };
const peakNormalise = (out, to = 1) => { let p = 0; for (const v of out) p = Math.max(p, Math.abs(v)); if (p > 0) for (let i = 0; i < out.length; i++) out[i] *= to / p; return out; };

// materials: Young's modulus (Pa), density (kg/m^3), Poisson's ratio, loss factor (typical values)
export const CLOCK_MATERIALS = {
  'bell-metal': { E: 104e9, rho: 8600, nu: 0.33, eta: 4e-4 },     // 78 % copper, 22 % tin
  bronze: { E: 110e9, rho: 8800, nu: 0.34, eta: 7e-4 },
  brass: { E: 100e9, rho: 8500, nu: 0.34, eta: 1.5e-3 },
  steel: { E: 200e9, rho: 7850, nu: 0.29, eta: 1e-3 },
  oak: { E: 11e9, rho: 700, nu: 0.35, eta: 0.04 },                // a jointed panel: its joints damp it
  mahogany: { E: 10e9, rho: 600, nu: 0.35, eta: 0.035 },
  pine: { E: 9e9, rho: 500, nu: 0.35, eta: 0.045 },
};
const mat = (name, fallback) => CLOCK_MATERIALS[name] ?? CLOCK_MATERIALS[fallback];

// the half-sine contact's spectrum at f, for contact time tau (1 at f = 0)
export const contactSpectrum = (f, tau) => { const x = 2 * f * tau; return Math.abs(x - 1) < 1e-6 ? Math.PI / 4 : Math.abs(Math.cos(Math.PI * f * tau) / (1 - x * x)); };
const t60 = (f, eta) => 6.91 / (Math.PI * f * eta);

// simple plate: (pi/2) sqrt(D / rho h) (m^2/a^2 + n^2/b^2)
const plateMode = (E, rho, nu, h, a, b, i, j) => (Math.PI / 2) * h * Math.sqrt(E / (12 * rho * (1 - nu * nu))) * (i * i / (a * a) + j * j / (b * b));

/** The partials of a hemispherical bell: [{ n, f (Hz), ratio }], from Rayleigh's inextensional modes. */
export function bellModes({ diameter = 0.1, thickness = 0.0025, material = 'bell-metal', count = 6 } = {}) {
  const M = mat(material, 'bell-metal'), a = diameter / 2, base = (thickness / (a * a)) * Math.sqrt(M.E / (3 * M.rho * (1 + M.nu))) / TAU;
  const out = [];
  for (let n = 2; n < 2 + count; n++) out.push({ n, f: base * rayleigh(n) });
  return out.map(m => ({ ...m, ratio: m.f / out[0].f }));
}
// n (n^2 - 1) sqrt(I1 / I2), by Simpson's rule (the integrands vanish at t = 0 like t^(2n - 3) and t^(2n + 1))
const RAYLEIGH = new Map();
function rayleigh(n) {
  if (RAYLEIGH.has(n)) return RAYLEIGH.get(n);
  const N = 4000, h = (Math.PI / 2) / N;
  let I1 = 0, I2 = 0;
  for (let i = 0; i <= N; i++) {
    const t = i * h, w = i === 0 || i === N ? 1 : i % 2 ? 4 : 2, s = Math.sin(t), tn = Math.tan(t / 2) ** (2 * n);
    if (i > 0) I1 += w * tn / (s * s * s);
    I2 += w * tn * (2 * s * s + (n + Math.cos(t)) ** 2) * s;
  }
  const k = n * (n * n - 1) * Math.sqrt(I1 / I2);
  RAYLEIGH.set(n, k);
  return k;
}

// a bank of decaying sines into out from sample `at`: modes [[f, amp, T60]], a short attack, random phases
function ring(out, sampleRate, at, modes, r, attack = 0.0001) {
  for (const [f, amp, T] of modes) {
    if (!(f > 0 && f < sampleRate / 2) || !amp) continue;
    const ph = r() * TAU, k1 = Math.min(out.length - at, Math.ceil(T * 1.1 * sampleRate)), w = TAU * f / sampleRate, d = Math.exp(-6.91 / (T * sampleRate)), na = Math.max(1, attack * sampleRate);
    let e = amp;
    for (let k = 0; k < k1; k++) { out[at + k] += e * Math.sin(ph + w * k) * Math.min(1, k / na); e *= d; }
  }
}

/** One beat of an anchor escapement, heard through the movement and the case. */
export function clockTick({ sampleRate = 44100, kind = 'tick', strength = 1, case: box = {}, wheel = {}, plate = {}, seed = 1 } = {}) {
  const r = rng(seed * 7 + (kind === 'tock' ? 3 : 0)), entry = kind !== 'tock';
  const brass = CLOCK_MATERIALS.brass, steel = CLOCK_MATERIALS.steel;
  // the two pallets: the entry's arm shorter, its strike quicker and harder; the drop a little longer on the exit side
  const arm = entry ? 0.028 : 0.031, tau = entry ? 25e-6 : 34e-6, level = (entry ? 1 : 0.82) * strength, drop = entry ? 0.0030 : 0.0036;
  const modes = [];
  const add = (f, amp, T, what) => modes.push([f, amp * contactSpectrum(f, tau), T, what]);
  // the anchor's arm (cantilever, 3 mm thick) and its second mode (6.27 times the first)
  const fArm = (1.875 ** 2 / (TAU * arm * arm)) * (0.003 / Math.sqrt(12)) * Math.sqrt(steel.E / steel.rho);
  add(fArm, 1.0, 0.06, 'pallet arm'); add(fArm * 6.267, 0.35, 0.025, 'pallet arm, second mode');
  // the escape wheel: a free brass disc
  const wd = wheel.diameter ?? 0.052, wh = wheel.thickness ?? 0.0012, wa = wd / 2, plateK = wh * Math.sqrt(brass.E / (12 * brass.rho * (1 - brass.nu ** 2))) / (wa * wa);
  for (const [l2, amp] of [[5.253, 0.6], [9.084, 0.45], [12.23, 0.3]]) { const f = l2 * plateK / TAU; add(f, amp, Math.min(0.15, t60(f, 0.006)), 'escape wheel'); }
  // the movement's plates on their pillars
  const [pw, ph] = plate.size ?? [0.13, 0.165], pt = plate.thickness ?? 0.003;
  for (const [i, j, amp] of [[1, 1, 0.45], [2, 1, 0.3], [1, 2, 0.3]]) { const f = plateMode(brass.E, brass.rho, brass.nu, pt, pw, ph, i, j); add(f, amp, Math.min(0.2, t60(f, 0.012)), 'plates'); }
  // the case: its panels, the trunk's air and its throat
  const [cw, chh, cd] = box.size ?? [0.3, 1.1, 0.19], wood = mat(box.wood ?? 'oak', 'oak'), ct = box.thickness ?? 0.009, A = box.opening ?? 0.004;
  for (const [pa, pb, amp] of [[cw, chh, 0.3], [cd, chh, 0.2]]) for (const [i, j, k] of [[1, 1, 1], [1, 2, 0.6], [1, 3, 0.4], [2, 1, 0.35]]) {
    const f = plateMode(wood.E, wood.rho, wood.nu, ct, pa, pb, i, j); add(f, amp * k, t60(f, wood.eta), 'case panel');
  }
  add(C_AIR / (2 * chh), 0.12, 0.12, 'trunk air'); add(C_AIR / chh, 0.07, 0.08, 'trunk air');
  const V = cw * chh * cd, L = ct + 1.7 * Math.sqrt(A / Math.PI), fH = (C_AIR / TAU) * Math.sqrt(A / (V * L));
  add(fH, 0.08, 0.1, 'trunk Helmholtz');
  const duration = drop + 0.25, out = new Float32Array(Math.round(duration * sampleRate));
  const iRel = Math.round(0.001 * sampleRate), iLock = iRel + Math.round(drop * sampleRate);
  // the release: a faint scrape-click (a few modes at a tenth)
  ring(out, sampleRate, iRel, modes.filter(m => m[3] !== 'case panel').map(([f, a, T]) => [f * (1 + (r() - 0.5) * 0.004), a * 0.1, T * 0.5]), r);
  // the lock: the impact itself (the contact pulse, broadband) and everything it rings
  const nc = Math.max(2, Math.round(tau * 4 * sampleRate));
  for (let k = 0; k < nc + 24; k++) out[iLock + k] += (k < nc ? Math.sin(Math.PI * k / nc) * 0.8 : 0) + (r() * 2 - 1) * 0.25 * Math.exp(-k / 6);
  ring(out, sampleRate, iLock, modes.map(([f, a, T]) => [f * (1 + (r() - 0.5) * 0.004), a, T]), r, 0.00005);
  peakNormalise(out, 0.9 * level);
  return { samples: out, modes: modes.map(([f, a, T, what]) => [+f.toFixed(2), +a.toFixed(4), +T.toFixed(4), what]), events: { release: iRel / sampleRate, lock: iLock / sampleRate }, duration, kind: entry ? 'tick' : 'tock' };
}

/** A hemispherical clock bell struck once at its rim. */
export function bellStrike({ sampleRate = 44100, diameter = 0.11, thickness = 0.0025, material = 'bell-metal', hammer = {}, seconds = 6, split = 0.0015, seed = 1 } = {}) {
  const r = rng(seed * 13 + 1), M = mat(material, 'bell-metal'), contact = hammer.contact ?? 0.0003, strength = hammer.strength ?? 1;
  const modes = bellModes({ diameter, thickness, material, count: 6 }), f0 = modes[0].f;
  const partials = [];
  for (const m of modes) {
    // struck at the rim, where w = (n + cos t) tan^n(t/2) = n; heard as acceleration over the modal mass's square root
    const amp = contactSpectrum(m.f, contact) * m.n / 2 * Math.pow(f0 / m.f, 0.5), T = Math.min(seconds * 0.9, t60(m.f, M.eta * Math.sqrt(m.f / f0)));
    // the two degenerate shapes, split by the casting's imperfection: a beat of split x f
    const d = split * (0.6 + r() * 0.8), wB = 0.15 + r() * 0.3;
    partials.push([m.f * (1 - d / 2), amp * (1 - wB), T], [m.f * (1 + d / 2), amp * wB, T * (0.92 + r() * 0.16)]);
  }
  const out = new Float32Array(Math.round(seconds * sampleRate));
  ring(out, sampleRate, 0, partials, r, 0.0004);
  // the hammer's click: a millisecond of steel on bell metal
  const nc = Math.round(0.001 * sampleRate); for (let k = 0; k < nc; k++) out[k] += (r() * 2 - 1) * 0.12 * strength * (1 - k / nc) * Math.min(1, 0.0003 / contact);
  peakNormalise(out, 0.9 * strength);
  return { samples: out, partials: partials.map(([f, a, T]) => [+f.toFixed(3), +a.toFixed(5), +T.toFixed(3)]), fundamental: f0, modes };
}

/** The hour: `count` blows of the bell at the strike train's rhythm (its fly keeps the interval; a little play in it). */
export function hourStrike(count, { sampleRate = 44100, interval = 2.0, seconds = 5, seed = 1, ...bell } = {}) {
  const r = rng(seed * 31 + 7), blow = bellStrike({ sampleRate, seconds, seed, ...bell }), onsets = [];
  let t = 0;
  for (let k = 0; k < count; k++) { onsets.push(+t.toFixed(5)); t += interval * (1 + (r() - 0.5) * 0.01); }
  const n = Math.round(((onsets.at(-1) ?? 0) + seconds) * sampleRate), out = new Float32Array(Math.max(n, 1)), b = blow.samples;
  for (const [k, o] of onsets.entries()) {
    const at = Math.round(o * sampleRate), g = 1 - 0.06 * (k % 2) - r() * 0.04;   // the hammer's lift varies a little blow to blow
    for (let i = 0; i < b.length && at + i < out.length; i++) out[at + i] += b[i] * g;
  }
  peakNormalise(out, 0.9 * (bell.hammer?.strength ?? 1));
  return { samples: out, onsets, blow: { partials: blow.partials, fundamental: blow.fundamental } };
}
