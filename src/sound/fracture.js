// Fracture sounds from the simulation's events (plain JavaScript writing Float32Array buffers: browser-safe, testable without
// an audio device, the same samples for the same seed): glass ringing and its shards tinkling, tempered glass dicing into a
// shower, laminated glass cracking dully in its interlayer, wood cracking, splintering and creaking, concrete and brick
// crumbling, a ceramic plate ringing then clattering apart, ice snapping, sheet metal ringing and tearing, and a fragment
// of any of them landing on a concrete floor. Each is built from what makes it:
//
//   Contacts (Hertz): a blow is a half-sine force pulse lasting tau = 2.868 (m*^2 / (R* E*^2 v))^(1/5) (Johnson, Contact
//     Mechanics, 11.1; the same law as impact.js's hertzContact, here for any material in FRACTURE_MATERIALS). Its spectrum
//     |cos(pi f tau) / (1 - (2 f tau)^2)| (contactSpectrum) weights every mode it excites: a small hard grain clicks
//     brightly, a heavy chunk thuds.
//   Modes: the struck body and its fragments ring at their textbook modes: impact.js's strikeModes (free-free beams with
//     Timoshenko's correction for shards, splinters and chunks, free discs for a dinner plate, Lamb's sphere) moved from the
//     reference material to this one by the ratio of sqrt(E / rho) (with Poisson's share for plates and spheres), and for
//     panes, boards and sheets a simply supported plate's whole grid of modes up to 9 kHz, each weighted by its shape at the
//     struck point (plateModes; Leissa, Vibration of Plates): a 1 mm sheet has dozens a kHz, its clank. Each mode decays at
//     its loss factor, T60 = 6.91 / (pi f eta), eta rising gently with frequency. A body much smaller than the wavelength
//     radiates as a dipole, its efficiency going as (ka)^2 below ka = 1 (Morse and Ingard, Theoretical Acoustics): modes
//     below c / (pi a) are let through as f^2 / (f^2 + fc^2). A shard's modes sound as a cloud of short modal strikes (van den
//     Doel and Pai, The sounds of physical shapes, Presence 7(4), 1998; for fracture debris, Zheng and James, Rigid-body
//     fracture sound with precomputed soundbanks, SIGGRAPH 2010). A broken body rings only until it is in pieces, a flying
//     fragment until it lands (a metre's fall: 0.45 s).
//   The crack: a running crack releases its strain energy as acoustic emission, a broadband burst as short as the crack's
//     run (Grosse and Ohtsu, Acoustic Emission Testing, 2008): the burst lasts the crack's length over its speed (soda-lime
//     glass's terminal crack speed about 1,500 m/s, Schardin's high-speed photographs, 1959; the other materials' speeds
//     are chosen, slower for tougher, fibrous or granular ones), its attack in 40 microseconds.
//   Granular crumbling and dicing (PhISEM: Cook, Physically Informed Sonic Modeling, Computer Music Journal 21(3), 1997;
//     Real Sound Synthesis for Interactive Applications, 2002): grains colliding at a Poisson rate set by the system's
//     energy, which decays exponentially, each grain's mass drawn log-uniformly between grit and a chunk. A grain's click is
//     its acceleration noise: the far field of a small body under a contact force goes as dF/dt (a compact dipole: Curle,
//     Proc. R. Soc. A 231, 1955; Akay, A review of impact noise, J. Acoust. Soc. Am. 64(4), 1978), so its half-sine pulse
//     is heard as one cycle of a cosine over its contact time, at a peak going as m v / tau^2: a small hard grain clicks
//     brightly, a chunk lower and louder. The clicks also strike what they fall on (PhISEM's resonators): the block's own
//     modes and the table and floor under it, the crumble's low rumble. Concrete and brick crumble; tempered glass, which its
//     standard breaks into at least 40 particles in any 50 x 50 mm square (EN 12150-1), showers: thousands of dice whose own
//     modes lie far above hearing, heard as a dense hiss of bright clicks.
//   Stick-slip (a creak): wood fibres or a split rubbing catch and release at a rate that rises and falls with the load, each
//     release an impulse ringing the board's modes (Akay, Acoustics of friction, J. Acoust. Soc. Am. 111(4), 2002).
//   Parts are made on their own tracks (body, crack, shards, tail, ticks, grains, rumble, tear) and mixed by FRACTURE_MIX:
//     each part's sound comes from its physics, how loud the parts are against each other is chosen by ear against the
//     character the materials are known for (a pane's bang and tinkle, a plate's ring then clatter, a slab's crumble).
//
//   Materials (FRACTURE_MATERIALS): elastic constants are handbook values (glass: Shelby, Introduction to Glass Science and
//   Technology; wood: USDA Wood Handbook, pine along the grain; ice: Petrovic, Review: Mechanical properties of ice and snow,
//   J. Mater. Sci. 38, 2003; concrete: Neville, Properties of Concrete; fired clay brick, aluminium, steel: typical values).
//   Loss factors are typical for each class (Cremer and Heckl, Structure-Borne Sound, its table of loss factors), except
//   where marked chosen: laminated glass's composite loss factor (PVB's shear damping; ISO 16940 is how it is measured; 0.05
//   is chosen in the range such measurements give at room temperature), ice's, a cracking concrete block's and a clamped
//   sheet's. Names the page may use instead: brick, stoneware, porcelain, pine, oak, aluminium, metal.
//
//   Level: as impact.js, the radiated level goes as the blow's velocity times the square root of its mass, which is
//   sqrt(2 E): level = 3.5 tanh(2.5 sqrt(E) / 3.5), E the energy given (J), else 1/2 m v^2. Samples are not normalised.
//
//   fractureSound({ sampleRate = 44100, material, kind = 'break' | 'crack' | 'shatter' | 'split' | 'hit' | 'land' | 'crumble'
//     | 'creak' | 'snap' | 'tear' | 'dent', speed (m/s of the blow), energy (J, optional), mass (kg of what broke or landed),
//     size (m, a typical fragment), count (fragments, optional), body: { shape, size } (the struck body; else the material's
//     usual target), tail (true: the debris' tinkle or clatter after a break), seconds (cap), seed })
//     -> { samples, duration, level, parts: [what it is made of], modes: [[Hz, amplitude, T60 s, part]], onsets (strikes
//        and clicks made), tau (the blow's contact, s), material, kind }
//     'land' is a fragment of the material landing on a concrete floor; 'hit' and 'dent' a blow that does not break
//     the body (a sheet's dent rings it); 'crack' a crack alone (in wood, with its splintering); 'crumble' the grains alone.
//   createFractureBank({ sampleRate, maxEntries = 192, variants = 3 }) -> { get(event) -> { samples, gain, key }, size,
//     clear() }: sounds bucketed by material, kind, size, mass and count (powers of two) and speed (six steps a decade) or
//     energy (three a decade), each made once and played with a gain for the exact speed (or energy); `variants` seeds per
//     bucket, taken in turn, so a run of shards does not tinkle identically.
//   fractureContact({ a, b, speed, mass, radius }) -> { tau, force, depth, Estar, Rstar } (materials by FRACTURE_MATERIALS name)
//   fractureModes({ material, shape, size, count }) -> [[Hz, amplitude, T60 s]]
//   plateModes({ material, size: [a, b, h], at: [x0, y0], maxF, count, maxT }) -> [[Hz, amplitude, T60 s]]
//   FRACTURE_MATERIALS, FRACTURE_KINDS, FRACTURE_MIX
import { strikeModes, IMPACT_MATERIALS } from './impact.js';
import { contactSpectrum } from './clock.js';

const TAU = 2 * Math.PI, C_AIR = 343;
const rng = seed => { let s = (seed * 2654435761) >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; };

// E (Pa), rho (kg/m^3), nu, eta (loss factor); crack: its speed (m/s) and the run heard (m); grain: the crumble's or the
// shower's grains (mass: their range, kg; decay: the energy's time constant, s; speed: the scale of their speeds); shard:
// the debris (shape, typical size m, count); body: the usual struck target; tone: what a break is made of (FRACTURE_MIX)
export const FRACTURE_MATERIALS = {
  glass: { E: 70e9, rho: 2500, nu: 0.22, eta: 1.5e-3, crack: { speed: 1500, run: 0.25 }, shard: { shape: 'bar', size: [0.08, 0.02, 0.004], count: 36 }, body: { shape: 'plate', size: [0.5, 0.5, 0.004] }, tone: 'shards' },
  'annealed glass': { like: 'glass' },
  // fully tempered: dice of 6 to 9 mm (EN 12150-1: >= 40 in 50 x 50 mm), thousands from a pane
  'tempered glass': { like: 'glass', shard: { shape: 'block', size: [0.008, 0.008, 0.006], count: 4000 }, body: { shape: 'plate', size: [0.5, 0.5, 0.006] }, grain: { mass: [2e-4, 1.5e-3], decay: 0.16, speed: 1.6 }, tone: 'shower' },
  // two plies on PVB: the interlayer holds the pieces and damps the pane (eta chosen: see the header)
  'laminated glass': { like: 'glass', eta: 0.05, crack: { speed: 1500, run: 0.12 }, shard: { shape: 'block', size: [0.006, 0.005, 0.003], count: 10 }, body: { shape: 'plate', size: [0.5, 0.5, 0.00676] }, tone: 'dull' },
  wood: { E: 9.5e9, rho: 480, nu: 0.35, eta: 0.015, crack: { speed: 400, run: 0.15 }, shard: { shape: 'bar', size: [0.12, 0.008, 0.004], count: 14 }, body: { shape: 'bar', size: [0.6, 0.14, 0.019] }, tone: 'splinters' },
  ceramic: { E: 70e9, rho: 2300, nu: 0.22, eta: 2e-3, crack: { speed: 1200, run: 0.2 }, shard: { shape: 'plate', size: [0.06, 0.04, 0.005], count: 9 }, body: { shape: 'disc', size: [0.27, 0.27, 0.005] }, tone: 'clatter' },
  // polycrystalline ice near -10 C: E the low end of Petrovic's dynamic 9.7 to 11.2 GPa; eta chosen
  ice: { E: 9.7e9, rho: 917, nu: 0.33, eta: 4e-3, crack: { speed: 600, run: 0.2 }, shard: { shape: 'block', size: [0.03, 0.02, 0.015], count: 12 }, body: { shape: 'block', size: [0.25, 0.25, 0.08] }, tone: 'snap' },
  // eta chosen: a block full of cracks loses more than sound concrete
  concrete: { E: 30e9, rho: 2400, nu: 0.2, eta: 0.02, crack: { speed: 500, run: 0.2 }, shard: { shape: 'block', size: [0.04, 0.03, 0.025], count: 20 }, body: { shape: 'block', size: [0.3, 0.3, 0.05] }, grain: { mass: [2e-5, 0.08], decay: 0.35, speed: 0.6 }, tone: 'crumble' },
  'clay brick': { E: 14e9, rho: 1900, nu: 0.2, eta: 0.015, crack: { speed: 450, run: 0.15 }, shard: { shape: 'block', size: [0.05, 0.03, 0.03], count: 12 }, body: { shape: 'block', size: [0.215, 0.1025, 0.065] }, grain: { mass: [2e-5, 0.1], decay: 0.3, speed: 0.6 }, tone: 'crumble' },
  'brick wall': { like: 'clay brick', eta: 0.03, body: { shape: 'plate', size: [1.2, 1.0, 0.1025] }, grain: { mass: [3e-5, 0.4], decay: 0.6, speed: 0.7 } },
  // eta chosen: a clamped sheet loses more at its clamps than the alloy does
  'sheet metal': { E: 69e9, rho: 2700, nu: 0.33, eta: 2e-3, crack: { speed: 300, run: 0.05 }, shard: { shape: 'plate', size: [0.05, 0.03, 0.001], count: 3 }, body: { shape: 'plate', size: [0.5, 0.5, 0.001] }, tone: 'metal' },
  steel: { E: 200e9, rho: 7850, nu: 0.29, eta: 1e-3, crack: { speed: 1000, run: 0.02 }, shard: { shape: 'sphere', size: [0.05, 0.05, 0.05], count: 1 }, body: { shape: 'sphere', size: [0.05, 0.05, 0.05] }, tone: 'metal' },
  // what fragments land on: a polished concrete floor, a thick slab
  floor: { like: 'concrete', body: { shape: 'plate', size: [3, 3, 0.15] } },
};
for (const [k, v] of Object.entries(FRACTURE_MATERIALS)) if (v.like) FRACTURE_MATERIALS[k] = { ...FRACTURE_MATERIALS[v.like], ...v, like: v.like };
export const FRACTURE_KINDS = Object.freeze(['break', 'crack', 'shatter', 'split', 'hit', 'land', 'crumble', 'creak', 'snap', 'tear', 'dent']);
// other names the page may use for these
const ALIASES = { brick: 'clay brick', stoneware: 'ceramic', porcelain: 'ceramic', pine: 'wood', oak: 'wood', aluminium: 'sheet metal', aluminum: 'sheet metal', metal: 'sheet metal' };
const matOf = name => {
  const m = FRACTURE_MATERIALS[name] ?? FRACTURE_MATERIALS[ALIASES[name]];
  if (!m) throw new Error(`fracture sound: material '${name}' is not one of ${Object.keys(FRACTURE_MATERIALS).join(', ')}`);
  return m;
};

/** The Hertzian contact of two FRACTURE_MATERIALS bodies: duration (s), peak force (N), deepest indentation (m). */
export function fractureContact({ a = 'steel', b = 'glass', speed = 1, mass = 0.01, radius = 0.01 } = {}) {
  const A = matOf(a), B = matOf(b);
  const Estar = 1 / ((1 - A.nu * A.nu) / A.E + (1 - B.nu * B.nu) / B.E), Rstar = Math.max(radius, 1e-5), v = Math.max(Math.abs(speed), 1e-4), m = Math.max(mass, 1e-7);
  const tau = Math.min(0.02, Math.max(2e-6, 2.868 * Math.pow((m * m) / (Rstar * Estar * Estar * v), 0.2)));
  const depth = Math.pow((15 * m * v * v) / (16 * Estar * Math.sqrt(Rstar)), 0.4), force = (4 / 3) * Estar * Math.sqrt(Rstar) * Math.pow(depth, 1.5);
  return { tau, force, depth, Estar, Rstar };
}

// the loss factor at f: a little more at higher frequencies (impact.js's law)
const etaAt = (eta, f) => eta * Math.min(4, Math.max(0.7, Math.pow(f / 1000, 0.3)));
const t60 = (f, eta) => 6.91 / (Math.PI * f * etaAt(eta, f));
const REF = IMPACT_MATERIALS.glass;
const dims = s => { const a = (Array.isArray(s) ? s.slice(0, 3) : [s, s, s]).map(Number); while (a.length < 3) a.push(a[a.length - 1] ?? 0.01); return a.map(x => (Number.isFinite(x) ? Math.min(Math.max(x, 1e-4), 20) : 0.05)); };

/** A body's modes: impact.js's strikeModes for the shape, moved to this material's stiffness, density and loss. */
export function fractureModes({ material = 'glass', shape = 'block', size = 0.05, count = 6 } = {}) {
  const M = matOf(material), s = dims(size);
  const plate = shape === 'plate' || shape === 'disc';
  const k = Math.sqrt((M.E / M.rho) / (REF.E / REF.rho)) * (plate ? Math.sqrt((1 - REF.nu * REF.nu) / (1 - M.nu * M.nu)) : shape === 'sphere' ? Math.sqrt((1 + REF.nu) / (1 + M.nu)) : 1);
  return strikeModes({ material: 'glass', shape, size: shape === 'sphere' ? s[0] : s, count }).map(([f, amp]) => [f * k, amp, t60(f * k, M.eta)]);
}

/** A simply supported plate's modes up to maxF (Leissa), each weighted by its shape at the struck point (x0, y0: shares of
 * the sides): f_mn = (pi / 2) sqrt(D / rho h) (m^2 / a^2 + n^2 / b^2), D = E h^3 / 12 (1 - nu^2); amplitude |sin(m pi x0)
 * sin(n pi y0)| / (m n)^0.5; T60 at most maxT (s: a clamped sheet loses to its clamps and radiates; 1.2 s chosen for
 * a panel). A thin sheet has many: S sqrt(3) / (c_L h) a hertz (Cremer and Heckl), a 0.5 m, 1 mm aluminium sheet
 * about 80 a kHz: its clank. */
export function plateModes({ material = 'sheet metal', size = [0.5, 0.5, 0.001], at = [0.47, 0.53], maxF = 9000, count = 48, maxT = 8 } = {}) {
  const M = matOf(material), [a, b, h] = dims(size), D = M.E * h ** 3 / (12 * (1 - M.nu * M.nu)), k = (Math.PI / 2) * Math.sqrt(D / (M.rho * h));
  const out = [];
  for (let m = 1; m < 200; m++) {
    if (k * (m * m) / (a * a) > maxF) break;
    for (let n = 1; n < 200; n++) {
      const f = k * (m * m / (a * a) + n * n / (b * b));
      if (f > maxF) break;
      const amp = Math.abs(Math.sin(m * Math.PI * at[0]) * Math.sin(n * Math.PI * at[1])) / Math.sqrt(m * n);
      if (amp > 0.02) out.push([f, amp, Math.min(maxT, t60(f, M.eta))]);
    }
  }
  out.sort((x, y) => y[1] - x[1]);
  return out.slice(0, count).sort((x, y) => x[0] - y[0]);
}

// ---------------------------------------------------------------- the pieces of a sound
// a decaying sinusoid added at `at` (samples): exact by recursion, y[n] = 2 r cos w y[n-1] - r^2 y[n-2], from sin(0) = 0 (no
// click), until it has fallen 66 dB (or reached FLOOR) or the buffer ends
// (a weak mode stops sooner: when it reaches FLOOR, 70 dB under a mode of amplitude 1)
const FLOOR = 3e-4;
function mode(out, at, f, amp, T, sr) {
  if (!(f > 20 && f < sr * 0.45) || !(amp > FLOOR) || !(T > 0) || at >= out.length) return 0;
  const w = TAU * f / sr, r = Math.exp(-6.91 / (T * sr)), c = 2 * r * Math.cos(w), r2 = r * r;
  const n = Math.min(out.length - at, Math.ceil(T * 1.1 * sr), Math.ceil(T * sr * Math.log10(amp / FLOOR) / 3));
  let y1 = 0, y2 = -amp * r * Math.sin(w);   // so that y[0] = 0 and y[1] = amp r sin w
  for (let k = 0; k < n; k++) { const y = c * y1 - r2 * y2; out[at + k] += y; y2 = y1; y1 = y; }
  return n;
}
// a half-sine force pulse of tau seconds (one sample if shorter), of peak `amp`, at `at`
function pulse(out, at, tau, amp, sr) {
  const n = Math.max(1, Math.round(tau * sr));
  for (let k = 0; k < n && at + k < out.length; k++) out[at + k] += amp * (n === 1 ? 1 : Math.sin(Math.PI * (k + 0.5) / n));
}
// dipole radiation of a body of size a (m): f^2 / (f^2 + fc^2), fc = c / (2 pi a/2)
const radiation = (f, a) => { const fc = C_AIR / (Math.PI * Math.max(a, 1e-3)); return (f * f) / (f * f + fc * fc); };
// a body struck once: its modes weighted by the pulse's spectrum and how it radiates
function strike(out, at, list, tau, amp, a, sr, r, detune = 0.01, Tscale = 1) {
  let n = 0;
  for (const [f, w, T] of list) { const ff = f * (1 + (r() - 0.5) * detune), g = amp * w * contactSpectrum(ff, tau) * radiation(ff, a); if (g > 1e-6 * amp) { mode(out, at, ff, g, T * Tscale, sr); n++; } }
  return n;
}
// a body driven by many small blows (PhISEM's resonators): the blows written into an excitation track `exc` (impulses), then
// each mode run once over it as a two-pole resonator whose impulse response is mode()'s decaying sinusoid; its gain weighted
// by a typical blow's spectrum (tau) and how the body radiates; the `most` strongest modes, each run until it has died
// after the last blow. Cost: modes x samples, however many blows.
function resonate(out, exc, list, tau, a, sr, r, from = 0, most = 16) {
  let last = from; for (let k = exc.length - 1; k >= from; k--) if (exc[k] !== 0) { last = k; break; }
  const strongest = [...list].sort((x, y) => y[1] - x[1]).slice(0, most);
  for (const [f0, w, T] of strongest) {
    const f = f0 * (1 + (r() - 0.5) * 0.004), g = w * contactSpectrum(f, tau) * radiation(f, a);
    if (!(f > 20 && f < sr * 0.45) || !(g > 1e-6) || !(T > 0)) continue;
    const ww = TAU * f / sr, rr = Math.exp(-6.91 / (T * sr)), c = 2 * rr * Math.cos(ww), r2 = rr * rr, gi = g * Math.sin(ww);
    let y1 = 0, y2 = 0;
    const end = Math.min(out.length, last + Math.ceil(T * 1.1 * sr));
    for (let k = from; k < end; k++) { const y = c * y1 - r2 * y2 + exc[k] * gi; out[k] += y; y2 = y1; y1 = y; }
  }
}
// a crack's acoustic emission: a burst of noise lasting the run over the crack's speed (at least 0.2 ms), its attack in
// 40 us; `bright` mixes white noise (1: its first difference, brighter still) with noise low-passed at 3 kHz (0)
function crackBurst(out, at, run, speed, amp, sr, r, bright = 1) {
  const len = Math.max(run / speed, 2e-4), n = Math.max(4, Math.round(len * sr * 4)), rise = Math.max(1, Math.round(sr * 4e-5));
  const kl = 1 - Math.exp(-TAU * 3000 / sr);
  let prev = 0, lp = 0;
  for (let k = 0; k < n && at + k < out.length; k++) {
    const x = r() * 2 - 1; lp += kl * (x - lp);
    const y = bright * (x - prev) * 0.7 + (1 - bright) * lp * 2.2; prev = x;
    out[at + k] += amp * y * Math.min(1, (k + 1) / rise) * Math.exp(-k / (len * sr));
  }
}
// a compact body's sound under a contact force: the far field of a small body goes as dF/dt (a compact dipole: Curle,
// The influence of solid boundaries upon aerodynamic sound, Proc. R. Soc. A 231, 1955), so a half-sine pulse of tau is heard
// as its derivative, one cycle of a cosine (two samples of opposite sign when tau is under a sample): shorter, brighter
function click(out, at, tau, amp, sr) {
  const n = Math.max(2, Math.round(tau * sr));
  for (let k = 0; k < n && at + k < out.length; k++) out[at + k] += amp * Math.cos(Math.PI * (k + 0.5) / n);
}
// a Poisson run of grain clicks over `dur` s with rate(t) (per s); each grain's mass log-uniform in [m0, m1]; returns count
function grains(out, at, dur, rate0, decay, M, floorM, massRange, vScale, sr, r, exc, bodyGain) {
  const [m0, m1] = massRange, lm0 = Math.log(m0), lm1 = Math.log(m1);
  const rc = contactOf(M, M, 1, 1e-3, Math.cbrt(1e-3 / M.rho) / 2), refGrain = 1e-3 / (rc.tau * rc.tau);
  let t = 0, count = 0;
  const rmax = rate0;
  for (;;) {
    // thinning: candidate times at the top rate, kept with the energy's share then
    t += -Math.log(1 - r() * 0.999999) / rmax;
    if (t >= dur || count > 60000) break;
    if (r() > Math.exp(-t / decay)) continue;
    const m = Math.exp(lm0 + (lm1 - lm0) * r()), a = Math.cbrt(m / M.rho), v = vScale * (0.3 + 1.4 * r()) * Math.exp(-t / (decay * 2));
    const hc = contactOf(M, r() < 0.6 ? M : floorM, v, m, a / 2);
    // the click's peak pressure goes as dF/dt ~ m v / tau^2 (the impulse m v over tau, its rise over tau again), relative
    // to a reference grain of 1 g at 1 m/s on itself
    const amp = (m * v / (hc.tau * hc.tau)) / refGrain;
    const at2 = at + Math.round(t * sr);
    click(out, at2, hc.tau, amp, sr);
    if (exc && at2 < exc.length) exc[at2] += amp * bodyGain;
    count++;
  }
  return count;
}
const contactOf = (A, B, speed, mass, radius) => {
  const Estar = 1 / ((1 - A.nu * A.nu) / A.E + (1 - B.nu * B.nu) / B.E), R = Math.max(radius, 1e-5), v = Math.max(Math.abs(speed), 1e-4), m = Math.max(mass, 1e-7);
  return { tau: Math.min(0.02, Math.max(2e-6, 2.868 * Math.pow((m * m) / (R * Estar * Estar * v), 0.2))), Estar };
};
// a one-pole low-pass of the whole buffer at fc (laminated glass's dull crack)
const lowpass = (a, sr, fc) => { const k = 1 - Math.exp(-TAU * fc / sr); let y = 0; for (let i = 0; i < a.length; i++) { y += k * (a[i] - y); a[i] = y; } };

// how loud each part is against the others, by what the material does (chosen; see fractureSound): body (the struck target
// ringing until it is in pieces), crack (the crack's burst), shards (fragments ringing as they break free), tail (their
// tinkle or clatter), ticks (fibres giving way), grains (the crumble's or shower's clicks), rumble (what the grains, ticks or
// tear ring: the block, the board, the sheet, the table and floor), tear
export const FRACTURE_MIX = {
  shards: { body: 0.75, crack: 1, shards: 0.8, tail: 0.5 },
  shower: { body: 0.8, crack: 1, grains: 0.75, rumble: 0.15 },
  dull: { body: 1, crack: 0.75, ticks: 0.55, shards: 0.25, tail: 0.15 },
  splinters: { body: 0.8, crack: 1, shards: 0.45, ticks: 0.6, rumble: 0.6 },
  clatter: { body: 1, crack: 0.35, shards: 0.55, tail: 0.5 },
  snap: { body: 0.55, crack: 1, shards: 0.5, tail: 0.3 },
  crumble: { body: 0.9, crack: 0.55, grains: 0.6, rumble: 0.75 },
  metal: { body: 1, crack: 0.35, shards: 0.3, tear: 0.6, rumble: 0.5 },
};
const MIX = FRACTURE_MIX;
const DEFAULT_SECONDS = { shards: 1.6, shower: 1.3, dull: 0.9, splinters: 1.0, clatter: 1.5, snap: 1.1, crumble: 1.8, metal: 1.6 };

/** One fracture event's sound, from the material and what happened, at an absolute level. */
export function fractureSound(o = {}) {
  // (what a page sends is checked: a missing or non-finite number takes its default, a cap stays within 6 s)
  const num = (x, d) => (Number.isFinite(+x) && x !== null && x !== '' ? +x : d);
  const sr = Math.min(Math.max(num(o.sampleRate, 44100), 8000), 192000), name = FRACTURE_MATERIALS[o.material] ? o.material : ALIASES[o.material] ?? o.material ?? 'glass', M = matOf(name), floorM = FRACTURE_MATERIALS.floor;
  const kind = FRACTURE_KINDS.includes(o.kind) ? o.kind : 'break', r = rng(Math.round(num(o.seed, 1)) * 31 + 7);
  const speed = Math.min(Math.max(Math.abs(num(o.speed, 10)), 1e-3), 2000), mass = Math.min(Math.max(num(o.mass, 0.05), 1e-6), 1e4);
  const energy = num(o.energy, 0) > 0 ? num(o.energy, 0) : 0.5 * mass * speed * speed;
  const level = 3.5 * Math.tanh(2.5 * Math.sqrt(energy) / 3.5);
  const SHAPES = ['bar', 'block', 'plate', 'disc', 'shell', 'sphere'];
  const tone = M.tone ?? 'shards', body = o.body && SHAPES.includes(o.body.shape) && o.body.size !== undefined ? o.body : M.body, bs = dims(body.size), shard = M.shard;
  const fragSize = Math.min(Math.max(num(o.size, Math.max(...shard.size)), 1e-3), 2), fscale = fragSize / Math.max(...shard.size);
  const count = Math.min(Math.max(1, Math.round(num(o.count, shard.count))), 100000);
  const cap = o.seconds !== undefined ? Math.min(Math.max(num(o.seconds, 1), 0.02), 6) : (kind === 'land' || kind === 'hit' ? 0.8 : kind === 'creak' ? 1.6 : DEFAULT_SECONDS[tone] ?? 1.4);
  const out = new Float32Array(Math.max(1, Math.round(cap * sr)));
  const parts = [], modesOut = [];
  let onsets = 0;
  // the struck body's modes, and the blow: the ball (or what lands) on it
  // (a plate's many modes from its grid, struck a little off centre; other shapes' few from strikeModes)
  const bodyModes = body.shape === 'plate' ? plateModes({ material: name, size: bs, at: [0.5 + (r() - 0.5) * 0.12, 0.5 + (r() - 0.5) * 0.12], count: tone === 'metal' ? 48 : 32, maxT: tone === 'metal' ? 1.2 : 8 }) : fractureModes({ material: name, shape: body.shape, size: bs, count: 6 });
  const blow = contactOf(FRACTURE_MATERIALS.steel, M, speed, Math.min(mass, 0.6), 0.025);
  const keep = (list, part, gain = 1) => { for (const [f, a, T] of list) modesOut.push([+f.toFixed(1), +(a * gain).toPrecision(3), +T.toFixed(4), part]); };
  const tail = o.tail ?? true;

  if (kind === 'land' || kind === 'hit' || kind === 'dent') {
    // a fragment (or the ball) landing on the floor, or a blow that does not break: the fragment's modes and the floor's
    const fsz = kind === 'land' ? shard.size.map(x => x * fscale) : bs, fshape = kind === 'land' ? shard.shape : body.shape;
    const fm = fshape === 'plate' ? plateModes({ material: name, size: fsz, at: [0.5 + (r() - 0.5) * 0.12, 0.5 + (r() - 0.5) * 0.12], count: tone === 'metal' ? 48 : 32, maxT: tone === 'metal' ? 1.2 : 8 }) : fractureModes({ material: name, shape: fshape, size: fsz, count: 6 });
    const on = kind === 'land' ? floorM : FRACTURE_MATERIALS.steel;
    // (a fragment touches the floor at an edge or corner, about half its thickness; the ball touches with its own radius)
    const hc = contactOf(M, on, speed, mass, kind === 'land' ? Math.max(Math.min(...fsz) * 0.5, 0.002) : 0.025);
    const a = Math.max(...fsz);
    strike(out, 0, fm, hc.tau, 1, a, sr, r, 0.006); keep(fm, 'fragment');
    const floorModes = fractureModes({ material: 'floor', shape: 'plate', size: floorM.body.size, count: 4 });
    // (the floor is a slab on grade: the ground under it damps its modes; their ring capped at 0.25 s, chosen)
    const slab = floorModes.map(([f, a, T]) => [f, a, Math.min(T, 0.25)]);
    if (kind === 'land') { strike(out, 0, slab, hc.tau, 0.35, 3, sr, r, 0.004); keep(slab, 'floor', 0.35); }
    if (hc.tau < 2e-4) pulse(out, 0, hc.tau, 0.5, sr);
    parts.push(kind === 'land' ? 'fragment' : 'body', kind === 'land' ? 'floor' : 'contact');
    onsets = 1;
    return finish(out, sr, level, parts, modesOut, onsets, hc.tau, name, kind);
  }

  const A = Math.max(...bs);
  const floorModes = fractureModes({ material: 'floor', shape: 'plate', size: floorM.body.size, count: 4 });
  // many small blows on the body (stick-slip, splintering, tearing, grains) go into one excitation track, rung once at the end
  let exc = null, excTau = 4e-4, excModes = bodyModes;
  const excite = (at, amp) => { if (!exc) exc = new Float32Array(out.length); if (at < exc.length) exc[at] += amp; };

  if (kind === 'creak') {
    // stick-slip: releases at a rate that rises and falls with the load, each an impulse ringing the board
    const dur = Math.min(cap * 0.85, 0.4 + 0.6 * Math.min(1, energy / 20)), f0 = 25 + 15 * r(), f1 = 90 + 80 * r();
    let t = 0.01;
    excModes = bodyModes.map(([f, a, T]) => [f, a, T * 0.6]); excTau = 4e-4;
    while (t < dur) {
      const u = t / dur, rate = f0 + (f1 - f0) * Math.sin(Math.PI * u), env = Math.sin(Math.PI * Math.min(1, u * 1.1)) ** 0.7;
      const at = Math.round(t * sr);
      pulse(out, at, 6e-4, 0.35 * env, sr);
      excite(at, 0.5 * env * (0.7 + 0.6 * r()));
      onsets++;
      t += (1 / rate) * (0.85 + 0.3 * r());
    }
    parts.push('stick-slip', 'board');
    keep(excModes, 'board', 0.5);
    resonate(out, exc, excModes, excTau, A, sr, r);
    return finish(out, sr, level, parts, modesOut, onsets, 6e-4, name, kind);
  }

  // a break of some kind: the blow on the body, its crack, then what the material does. Each part is made on its own track
  // and the tracks are mixed by MIX (chosen: each part's own sound comes from its physics; how loud the parts are against
  // each other is set by ear against the character recordings have)
  const tracks = {}, T = part => (tracks[part] ??= new Float32Array(out.length));
  const crack = M.crack ?? { speed: 500, run: 0.1 };
  const brittle = tone === 'shards' || tone === 'shower' || tone === 'clatter' || tone === 'snap';
  // the body rings only until it is in pieces: a brittle one's modes for at most 60 ms (a plate's 300 ms: its pieces fly
  // apart still ringing), a laminated pane's (held by its interlayer) 150 ms, a crumbling block's 120 ms; a sheet's is kept
  const bodyT = T => (tone === 'metal' ? T : Math.min(T, tone === 'clatter' ? 0.3 : brittle ? 0.06 : tone === 'dull' ? 0.15 : tone === 'splinters' ? 0.25 : 0.12));
  const broken = bodyModes.map(([f, a, T]) => [f, a, bodyT(T)]);
  if (kind !== 'crumble') {
    onsets += strike(T('body'), 0, broken, blow.tau, 1, A, sr, r, 0.003);
    keep(broken, 'body', 0.8);
    parts.push('body');
  }
  if (kind !== 'dent' && kind !== 'crumble') {
    const bright = tone === 'dull' ? 0.35 : tone === 'crumble' ? 0.55 : tone === 'snap' ? 1 : 0.85;
    crackBurst(T('crack'), 0, crack.run, crack.speed, 1, sr, r, bright);
    parts.push('crack');
  }
  // (a flying fragment rings until it lands: a fall from the line's height, about a metre, takes sqrt(2 h / g) = 0.45 s)
  const LAND = 0.45;
  const shardModes = (s, n = 4) => fractureModes({ material: name, shape: shard.shape, size: s, count: n }).map(([f, a, T]) => [f, a, Math.min(T, LAND)]);
  const fragments = kind !== 'crack' || tone === 'splinters';
  if (fragments && (tone === 'shards' || tone === 'snap' || tone === 'clatter' || tone === 'dull' || tone === 'splinters' || tone === 'metal')) {
    // the fragments: each rings at its own modes as it breaks free (sizes spread round the typical one), then, with tail,
    // strikes again as they hit each other and the stand, at a rate falling over the first few hundred ms
    const n = Math.min(count, tone === 'shards' ? 64 : 40), spread = tone === 'splinters' ? 0.8 : 0.6;
    const lists = [];
    for (let i = 0; i < n; i++) {
      const k = Math.exp((r() - 0.5) * 2 * spread) * fscale, s = shard.size.map((x, j) => x * k * (j === 0 ? 1 + (r() - 0.5) * 0.6 : 1));
      lists.push({ modes: shardModes(s, tone === 'shards' ? 4 : 3), a: Math.max(...s), m: s[0] * s[1] * s[2] * M.rho });
    }
    if (lists.length) keep(lists[0].modes, 'shard');
    const release = tone === 'snap' ? 0.004 : tone === 'splinters' ? 0.06 : 0.012;
    for (const L of lists) {
      const at = Math.round(r() * release * sr);
      const hc = contactOf(M, M, 2 + r() * 4, L.m, L.a * 0.2);
      onsets += strike(T('shards'), at, L.modes, hc.tau, 1, L.a, sr, r, 0.01);
    }
    parts.push(tone === 'splinters' ? 'splinters' : 'shards');
    if (tone === 'splinters') {
      // fibres giving way one after another: ticks through the board, densest at once, thinning over ~150 ms
      let t = 0.002;
      excModes = bodyModes.map(([f, a, T]) => [f, a, Math.min(T, 0.25)]); excTau = 3e-4;
      while (t < 0.18 * (1 + Math.min(2, energy / 50))) {
        const at = Math.round(t * sr), g = Math.exp(-t / 0.06);
        crackBurst(T('ticks'), at, 0.004, 400, g, sr, r, 0.9);
        excite(at, 0.25 * g);
        onsets++;
        t += 0.002 + r() * 0.012 / Math.max(g, 0.2);
      }
      if (kind === 'split') parts.push('split');
    }
    if (tail && tone !== 'splinters' && tone !== 'metal') {
      // the tinkle (glass, ice) or clatter (ceramic): fragments striking each other, the stand and the floor
      const dur = Math.min(cap * 0.8, tone === 'clatter' ? 0.9 : tone === 'dull' ? 0.25 : 0.7), rate = (tone === 'clatter' ? 22 : tone === 'dull' ? 8 : 40) * Math.min(2, 0.5 + energy / 40);
      let t = 0.02;
      while (t < dur && lists.length) {
        const L = lists[Math.floor(r() * lists.length)], at = Math.round(t * sr), v = (1 + 3 * r()) * Math.exp(-t / (dur * 0.6));
        const hc = contactOf(M, r() < 0.5 ? M : floorM, v, L.m, L.a * 0.2);
        // (a later knock rings a fragment's lowest three modes: the higher ones it barely excites, and they are short)
        onsets += strike(T('tail'), at, L.modes.slice(0, 3), hc.tau, v / 4, L.a, sr, r, 0.02);
        t += -Math.log(1 - r() * 0.999) / (rate * Math.exp(-t / dur));
      }
      parts.push(tone === 'clatter' ? 'clatter' : 'tinkle');
    }
    if (tone === 'dull') {
      // the plies' own cracks: radial and ring cracks running out through both plies over the first ~40 ms, each a short
      // burst (the interlayer then holds the pieces: little tinkle follows)
      let t = 0.0005;
      while (t < 0.04) { const at = Math.round(t * sr); crackBurst(T('ticks'), at, 0.05, 1500, Math.exp(-t / 0.02), sr, r, 0.6); onsets++; t += 0.001 + r() * 0.004; }
      parts.push('crackle');
    }
    if (tone === 'metal' && kind === 'tear') {
      // a tear: a run of small ruptures along it, each a tick through the sheet
      let t = 0.003;
      excModes = bodyModes.map(([f, a, T]) => [f, a, T * 0.5]); excTau = 1e-4;
      while (t < 0.12) { const at = Math.round(t * sr); crackBurst(T('tear'), at, 0.003, 300, 1, sr, r, 0.9); excite(at, 0.4); onsets++; t += 0.003 + r() * 0.006; }
      parts.push('tear');
    }
  }
  if (fragments && (tone === 'crumble' || tone === 'shower')) {
    // grains (PhISEM): concrete and brick crumbling, tempered glass dicing
    // (run until the rate is down to e^-6 of its start, so the shower thins away rather than stops)
    const G = M.grain, dur = Math.min(cap * 0.95, G.decay * 6);
    const total = tone === 'shower' ? Math.max(count, 200) : Math.max(150, Math.min(2500, Math.round(200 + energy * 25)));
    // the top rate so that the expected number of grains over the decay is `total` (integral of exp(-t / decay))
    const rate0 = total / (G.decay * (1 - Math.exp(-dur / G.decay)));
    // the grains also strike what they fall on: the block's own modes (crumble) and the table and floor under it (both)
    exc = exc ?? new Float32Array(out.length); excTau = 2e-4;
    excModes = [...(tone === 'crumble' ? bodyModes.map(([f, a, T]) => [f, a, Math.min(T, 0.12)]) : []), ...floorModes.map(([f, a, T]) => [f, a, Math.min(T, tone === 'shower' ? 0.15 : 0.4)])];
    const g = grains(T('grains'), Math.round((tone === 'shower' ? 0.0005 : 0.002) * sr), dur, Math.min(rate0, 40000), G.decay, M, floorM, G.mass, G.speed * Math.sqrt(speed), sr, r, exc, 1);
    onsets += g;
    parts.push(tone === 'shower' ? 'shower' : 'crumble');
    if (tone === 'crumble') parts.push('grains');
  }
  if (exc) resonate(T('rumble'), exc, excModes, excTau, tone === 'crumble' || tone === 'shower' ? 3 : A, sr, r);
  // the mix: each track to its own peak, then weighted
  const mix = MIX[tone] ?? MIX.shards;
  for (const [part, x] of Object.entries(tracks)) {
    let p = 0; for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > p) p = a; }
    const g = (mix[part] ?? 0.5) / (p || 1);
    if (p > 0) for (let i = 0; i < x.length; i++) out[i] += x[i] * g;
  }
  if (tone === 'dull') lowpass(out, sr, 2500);
  return finish(out, sr, level, parts, modesOut, onsets, blow.tau, name, kind);
}

// set the absolute level (the peak), fade the last 5 ms, trim trailing silence
function finish(out, sr, level, parts, modes, onsets, tau, material, kind) {
  let peak = 0, last = 0;
  for (let i = 0; i < out.length; i++) { const a = Math.abs(out[i]); if (a > peak) peak = a; }
  const k = peak > 0 && Number.isFinite(peak) ? level / peak : 0;
  const floor = peak * 1e-4;
  for (let i = 0; i < out.length; i++) { out[i] *= k; if (Math.abs(out[i]) > floor * k) last = i; }
  const n = Math.min(out.length, Math.max(Math.round(0.02 * sr), last + Math.round(0.006 * sr)));
  const s = n < out.length ? out.slice(0, n) : out;
  const nf = Math.min(s.length, Math.round(0.005 * sr)); for (let i = 0; i < nf; i++) s[s.length - 1 - i] *= i / nf;
  return { samples: s, duration: s.length / sr, level, peak: level, parts, modes: modes.slice(0, 64), onsets, tau, material, kind };
}

/** Fracture sounds made once per bucket and reused: for pages that play hundreds of events. */
export function createFractureBank({ sampleRate = 44100, maxEntries = 192, variants = 3 } = {}) {
  const cache = new Map(), turn = new Map();
  const log2b = x => Math.round(Math.log2(Math.max(x, 1e-6)));
  return {
    get size() { return cache.size; },
    clear() { cache.clear(); turn.clear(); },
    get(e = {}) {
      const material = FRACTURE_MATERIALS[e.material] ? e.material : ALIASES[e.material] ?? 'glass', kind = FRACTURE_KINDS.includes(e.kind) ? e.kind : 'break';
      const speed = Math.max(Math.abs(e.speed ?? 10), 1e-3), mass = Math.max(e.mass ?? 0.05, 1e-6), hasE = Number.isFinite(e.energy) && e.energy > 0;
      const sb = Math.round(6 * Math.log10(speed)), sv = Math.pow(10, sb / 6), mb = log2b(mass), eb = hasE ? Math.round(3 * Math.log10(e.energy)) : null, ev = hasE ? Math.pow(10, eb / 3) : null;
      const size = e.size ?? null, zb = size ? log2b(size) : 'd', cb = e.count ? log2b(e.count) : 'd';
      const base = [material, kind, zb, cb, mb, hasE ? `E${eb}` : `v${sb}`].join('|');
      const vi = turn.get(base) ?? 0; turn.set(base, (vi + 1) % Math.max(1, variants));
      const key = `${base}|${vi}`;
      let s = cache.get(key);
      if (s) { cache.delete(key); cache.set(key, s); }
      else {
        let h = 0; for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
        s = fractureSound({ sampleRate, material, kind, speed: sv, mass: Math.pow(2, mb), energy: hasE ? ev : undefined, size: size ? Math.pow(2, zb) : undefined, count: e.count ? Math.pow(2, cb) : undefined, seed: (h % 100000) + 1 }).samples;
        cache.set(key, s);
        while (cache.size > maxEntries) cache.delete(cache.keys().next().value);
      }
      // the exact blow by gain: the level goes as sqrt(E) (v sqrt(m)) until it softens near the top
      const gain = hasE ? Math.sqrt(e.energy / ev) : (speed / sv) * Math.sqrt(mass / Math.pow(2, mb));
      return { samples: s, gain, key };
    },
  };
}
