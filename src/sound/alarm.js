// Sounds of a town on fire and of the people answering it (browser-safe: plain JavaScript into Float32Array samples, the
// same seed the same samples):
//   churchBell: a big bronze bell rung as the alarm, its partials in a tuned bell's ratios to the strike note (hum 1/4,
//     prime 1/2, tierce 0.6 (a minor third over the prime), quint 3/4, nominal 1, superquint 1.5, octave nominal 2), the
//     low ones ringing longest (Rossing, The Science of Sound; Hibbert's partial tables);
//   handBell: the bell a parish engine's crew rang through the streets (a small bell's partials, rung back and forth);
//   engineGong: the brass gong of a horse-drawn steam engine, struck by its driver's foot (inharmonic plate modes);
//   steamWhistle: a steam pump's whistle (a pipe's tone with the steam's hiss);
//   siren: 'mechanical' (a rotor spinning up and running down: the pitch follows its speed, a growl of harmonics) or an
//     electronic one, 'wail' | 'yelp' | 'hilo' (a sweep slow or fast, or two tones);
//   collapse: a building falling in: its timbers cracking faster and faster, the crash and the rumble of what comes down,
//     the flames roaring up through the gap, then debris settling; masonry adds the stones' heavier rumble.
const TAU = Math.PI * 2;
const rng = seed => { let s = (seed * 2654435761) >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; };
function peak(out, to = 0.9) { let p = 0; for (const v of out) p = Math.max(p, Math.abs(v)); if (p > 0) for (let i = 0; i < out.length; i++) out[i] *= to / p; return out; }
// a sum of decaying sine partials into out from sample `at`: [Hz, amplitude, seconds to -60 dB]
function ring(out, sampleRate, at, partials, r) {
  for (const [f, amp, dec] of partials) {
    if (f >= sampleRate / 2) continue;
    const ph = r() * TAU, n = Math.min(out.length - at, Math.ceil(dec * sampleRate));
    for (let k = 0; k < n; k++) { const t = k / sampleRate; out[at + k] += amp * Math.sin(ph + TAU * f * t) * Math.exp(-t * 6.9 / dec) * Math.min(1, t / 0.002); }
  }
}
// a strike's noisy tick, from sample at
function tick(out, sampleRate, at, len, gain, r) { const n = Math.round(len * sampleRate); for (let k = 0; k < n && at + k < out.length; k++) out[at + k] += (r() * 2 - 1) * gain * (1 - k / n) ** 2; }

// A tuned church bell's partials as ratios to the nominal, with strengths and decay times (s) for a bell whose nominal
// rings 12 s
export const BELL_PARTIALS = [[0.25, 0.5, 3.6], [0.5, 0.45, 2.4], [0.6, 0.55, 1.6], [0.75, 0.2, 1.1], [1, 1, 1], [1.5, 0.35, 0.55], [2, 0.25, 0.4], [2.5, 0.12, 0.25], [3, 0.08, 0.15]];
/** The alarm bell: strikes at `rate` a second for `seconds`, nominal (Hz; a big bell's strike note 300-600). Returns { samples, partials }. */
export function churchBell({ sampleRate = 44100, nominal = 440, strikes = 6, rate = 1.6, decay = 12, seed = 1 } = {}) {
  const r = rng(seed), seconds = strikes / rate + decay * 0.6, out = new Float32Array(Math.round(sampleRate * seconds));
  const partials = BELL_PARTIALS.map(([q, a, d]) => [nominal * q * (1 + (r() - 0.5) * 0.003), a, decay * d]);
  for (let s = 0; s < strikes; s++) {
    const at = Math.round((s / rate + (r() - 0.5) * 0.04) * sampleRate), str = 0.85 + 0.15 * r();
    ring(out, sampleRate, at, partials.map(([f, a, d]) => [f, a * str, d]), r);
    tick(out, sampleRate, at, 0.004, 0.25, r);
  }
  return { samples: peak(out), partials };
}
/** A hand bell rung back and forth (two strikes a swing): pitch (Hz of its strike note). */
export function handBell({ sampleRate = 44100, pitch = 1400, seconds = 3, rate = 3.2, seed = 1 } = {}) {
  const r = rng(seed), out = new Float32Array(Math.round(sampleRate * (seconds + 1.2)));
  const modes = [[1, 1, 1.0], [2.42, 0.35, 0.5], [3.78, 0.2, 0.3], [5.3, 0.1, 0.18], [0.52, 0.2, 1.4]];
  for (let t = 0; t < seconds; t += 1 / rate) {
    const at = Math.round((t + (r() - 0.5) * 0.03) * sampleRate), str = 0.7 + 0.3 * r();
    ring(out, sampleRate, at, modes.map(([q, a, d]) => [pitch * q * (1 + (r() - 0.5) * 0.002), a * str, d]), r); tick(out, sampleRate, at, 0.002, 0.2, r);
  }
  return { samples: peak(out) };
}
/** A steam engine's brass gong, struck `strikes` times (inharmonic plate modes). */
export function engineGong({ sampleRate = 44100, pitch = 900, strikes = 4, rate = 2.4, seed = 1 } = {}) {
  const r = rng(seed), out = new Float32Array(Math.round(sampleRate * (strikes / rate + 1.6)));
  const modes = [[1, 1, 1.4], [1.59, 0.6, 1.0], [2.14, 0.45, 0.8], [2.65, 0.3, 0.6], [3.16, 0.2, 0.4], [3.65, 0.12, 0.3]];
  for (let s = 0; s < strikes; s++) { const at = Math.round(s / rate * sampleRate); ring(out, sampleRate, at, modes.map(([q, a, d]) => [pitch * q, a, d]), r); tick(out, sampleRate, at, 0.003, 0.4, r); }
  return { samples: peak(out) };
}
/** A steam whistle: a pipe's tone (fundamental and its odd harmonics) and the steam's hiss, with a swell and a fall. */
export function steamWhistle({ sampleRate = 44100, pitch = 520, seconds = 1.6, seed = 1 } = {}) {
  const r = rng(seed), n = Math.round(sampleRate * seconds), out = new Float32Array(n);
  let ph = 0, lp = 0;
  for (let k = 0; k < n; k++) {
    const t = k / sampleRate, env = Math.min(1, t / 0.12) * Math.min(1, (seconds - t) / 0.25), f = pitch * (0.97 + 0.03 * Math.min(1, t / 0.2));
    ph += TAU * f / sampleRate; lp += 0.3 * ((r() * 2 - 1) - lp);
    out[k] = env * (Math.sin(ph) + 0.3 * Math.sin(3 * ph) + 0.12 * Math.sin(5 * ph) + 0.25 * lp * (1 + Math.sin(ph)));
  }
  return { samples: peak(out) };
}
/** A siren. kind: 'mechanical' (rotor: spins up over `rise` s, holds, runs down), 'wail' (sweeps low..high and back every
 * `period` s), 'yelp' (the same, fast), 'hilo' (two tones). Returns { samples, range: [Hz min, Hz max] }. */
export function siren({ sampleRate = 44100, kind = 'wail', low = 650, high = 1450, period = 4.5, rise = 3, seconds = 9, seed = 1 } = {}) {
  const r = rng(seed), n = Math.round(sampleRate * seconds), out = new Float32Array(n);
  let ph = 0, fmin = Infinity, fmax = 0;
  for (let k = 0; k < n; k++) {
    const t = k / sampleRate;
    let f, harm;
    if (kind === 'mechanical') {
      // the rotor's speed: an exponential approach while driven, a slower spin-down after; the ports chop the air into a
      // buzzy tone (odd harmonics), its pitch the rotor's
      const on = seconds * 0.55, w = t < on ? 1 - Math.exp(-t / (rise / 3)) : (1 - Math.exp(-on / (rise / 3))) * Math.exp(-(t - on) / (rise * 0.9));
      f = 90 + (high - 90) * w; harm = 0.55;
    } else if (kind === 'hilo') { f = Math.floor(t / (period / 6)) % 2 ? low : high; harm = 0.3; }
    else { const p = kind === 'yelp' ? period / 12 : period, u = (t % p) / p, tri = u < 0.5 ? u * 2 : 2 - u * 2; f = low + (high - low) * (0.5 - 0.5 * Math.cos(Math.PI * tri)); harm = 0.35; }
    fmin = Math.min(fmin, f); fmax = Math.max(fmax, f);
    ph += TAU * f / sampleRate;
    const env = Math.min(1, t / 0.05) * Math.min(1, (seconds - t) / 0.1);
    out[k] = env * (Math.sin(ph) + harm * Math.sin(3 * ph) / 3 + harm * 0.6 * Math.sin(5 * ph) / 5 + (kind === 'mechanical' ? (r() * 2 - 1) * 0.04 : 0));
  }
  return { samples: peak(out), range: [fmin, fmax] };
}
/** A building falling in: size 0..1 (a cottage .. a warehouse), material 'timber' | 'masonry'. Returns { samples, crashAt (s) }. */
export function collapse({ sampleRate = 44100, size = 0.6, material = 'timber', seed = 1 } = {}) {
  const r = rng(seed), dur = 2.5 + size * 4, out = new Float32Array(Math.round(sampleRate * dur)), crash = 0.6 + size * 0.9;
  // the timbers giving: cracks closer and closer together up to the crash
  for (let t = 0.02; t < crash; ) {
    const at = Math.round(t * sampleRate), len = Math.round(sampleRate * (0.003 + r() * 0.012)), g = 0.25 + 0.75 * (t / crash) ** 2;
    for (let k = 0; k < len && at + k < out.length; k++) out[at + k] += (r() * 2 - 1) * g * Math.exp(-k / (len * 0.3));
    t += 0.02 + (1 - t / crash) * 0.18 * r();
  }
  // the crash: a broadband burst and a low thump (heavier and longer for masonry and big buildings)
  const ca = Math.round(crash * sampleRate), thumpF = material === 'masonry' ? 38 : 52;
  let lp = 0, lp2 = 0;
  for (let k = ca; k < out.length; k++) {
    const t = (k - ca) / sampleRate, w = r() * 2 - 1;
    lp += 0.08 * (w - lp); lp2 += 0.012 * (w - lp2);
    const body = Math.exp(-t * (material === 'masonry' ? 1.1 : 1.8) / (0.5 + size));
    out[k] += 1.6 * w * Math.exp(-t * 14) + 2.2 * lp * body + (material === 'masonry' ? 5 : 3) * lp2 * body * (0.6 + size);
    out[k] += Math.sin(TAU * thumpF * t) * Math.exp(-t * 5) * (0.8 + size);
    // the flames roaring up through the gap
    out[k] += 0.6 * lp * Math.min(1, t / 0.4) * Math.exp(-t / (1.2 + size));
  }
  // debris settling: small knocks and slides after
  for (let t = crash + 0.3; t < dur - 0.2; t += 0.03 + r() * 0.25) {
    const at = Math.round(t * sampleRate), len = Math.round(sampleRate * 0.006), g = 0.4 * Math.exp(-(t - crash) / (1 + size));
    for (let k = 0; k < len && at + k < out.length; k++) out[at + k] += (r() * 2 - 1) * g * Math.exp(-k / (len * 0.4));
  }
  return { samples: peak(out), crashAt: crash };
}
