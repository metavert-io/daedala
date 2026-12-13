// Sound from the simulation, the sample-making half: plain JavaScript that writes Float32Array buffers (browser-safe, and
// testable without an audio device). Each sound is built from what makes it physically, kept simple:
//   thunder: every few metres of the bolt's channel sends out a shock that becomes an N-wave; they reach the listener spread
//     out by their different distances (the rumble is the channel's shape heard in time, Few 1969), lower and softer the
//     further they travelled (air takes the highs: absorption rising with the square of frequency);
//   crackle: burning wood's pops, each a short burst of a resonance (steam and gas escaping), at random times at a rate;
//   woodBreak: a limb or trunk failing: a hard crack, splintering after it, and a thump for a big one;
//   birdCall: frequency-modulated whistles, phrased as a song (rising and falling notes, trills);
//   noise: white, pink (Voss-McCartney) and brown, for the continuous sounds the page shapes live (fire roar, wind, water).
// All take a seed and give the same samples for it.

const rng = seed => { let s = (seed * 2654435761) >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; };
export const SPEED_OF_SOUND = 343;

export function noise(sampleRate, seconds, colour = 'white', seed = 1) {
  const n = Math.round(sampleRate * seconds), out = new Float32Array(n), r = rng(seed);
  if (colour === 'white') { for (let i = 0; i < n; i++) out[i] = r() * 2 - 1; return out; }
  if (colour === 'brown') { let v = 0; for (let i = 0; i < n; i++) { v = (v + (r() * 2 - 1) * 0.02) * 0.998; out[i] = v * 3.5; } return out; }
  // pink: Paul Kellet's filter
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < n; i++) {
    const w = r() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852; b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898; out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11; b6 = w * 0.115926;
  }
  return out;
}

// a one-pole low-pass at cutoff (Hz), in place
function lowpass(a, sampleRate, cutoff) { const k = 1 - Math.exp(-2 * Math.PI * cutoff / sampleRate); let y = 0; for (let i = 0; i < a.length; i++) { y += k * (a[i] - y); a[i] = y; } return a; }
// a two-pole resonator (band-pass) at f with quality q, applied to x, into out (added)
function resonate(x, sampleRate, f, q, out, at, gain) {
  const w = 2 * Math.PI * f / sampleRate, r = Math.exp(-w / (2 * q)), a1 = -2 * r * Math.cos(w), a2 = r * r;
  let y1 = 0, y2 = 0;
  for (let i = 0; i < x.length && at + i < out.length; i++) { const y = x[i] - a1 * y1 - a2 * y2; y2 = y1; y1 = y; out[at + i] += y * gain * (1 - r); }
}

// thunder heard at the listener: points (Float32Array x, y, z) of the channel (the main channel, in order), the listener's
// position; returns { samples, delay (s until it starts), duration }
export function thunder({ sampleRate = 44100, points, listener, seed = 1, segment = 8 }) {
  const r = rng(seed), np = points.length / 3, arrivals = [];
  let acc = 0;
  for (let i = 1; i < np; i++) {
    const dx = points[i * 3] - points[i * 3 - 3], dy = points[i * 3 + 1] - points[i * 3 - 2], dz = points[i * 3 + 2] - points[i * 3 - 1];
    acc += Math.hypot(dx, dy, dz);
    if (acc < segment) continue;
    acc = 0;
    const d = Math.hypot(points[i * 3] - listener[0], points[i * 3 + 1] - listener[1], points[i * 3 + 2] - listener[2]);
    // a segment broadside to the listener is loudest (its N-waves arrive together); along the line of sight, smeared out
    const seg = Math.hypot(dx, dy, dz) || 1, ux = (points[i * 3] - listener[0]) / d, uy = (points[i * 3 + 1] - listener[1]) / d, uz = (points[i * 3 + 2] - listener[2]) / d;
    const broadside = 1 - Math.abs((dx * ux + dy * uy + dz * uz) / seg);
    arrivals.push({ t: d / SPEED_OF_SOUND, d, w: 0.3 + 0.7 * broadside });
  }
  if (!arrivals.length) return { samples: new Float32Array(0), delay: 0, duration: 0 };
  const t0 = Math.min(...arrivals.map(a => a.t)), t1 = Math.max(...arrivals.map(a => a.t)), dur = t1 - t0 + 2.5;
  const out = new Float32Array(Math.round(dur * sampleRate));
  for (const a of arrivals) {
    // an N-wave a few milliseconds long, stretched and softened by distance
    const len = Math.round(sampleRate * (0.006 + a.d / 1e5)), at = Math.round((a.t - t0) * sampleRate + r() * sampleRate * 0.02), amp = a.w * 60 / Math.max(a.d, 20);
    for (let k = 0; k < len && at + k < out.length; k++) out[at + k] += amp * (1 - 2 * k / len);
  }
  // the air's absorption: the further, the lower
  const far = Math.min(...arrivals.map(a => a.d));
  lowpass(out, sampleRate, Math.max(120, 4000 * Math.exp(-far / 1200)));
  lowpass(out, sampleRate, Math.max(80, 2500 * Math.exp(-far / 1500)));
  // the rumble's tail: echoes off the valley's sides, a reverberation of the whole
  const tail = Math.round(sampleRate * 0.09);
  for (let i = tail; i < out.length; i++) out[i] += out[i - tail] * 0.45;
  let peak = 0; for (const v of out) peak = Math.max(peak, Math.abs(v)); if (peak > 0) for (let i = 0; i < out.length; i++) out[i] /= peak;
  return { samples: out, delay: t0, duration: dur, nearest: far };
}

// burning wood's crackle: pops at `rate` a second (Poisson), each a few milliseconds of resonance between 1 and 5 kHz
export function crackle({ sampleRate = 44100, seconds = 2, rate = 12, seed = 1, size = 1 }) {
  const r = rng(seed), out = new Float32Array(Math.round(sampleRate * seconds));
  let t = 0, pops = 0;
  for (;;) {
    t += -Math.log(1 - r()) / rate;
    if (t >= seconds) break;
    pops++;
    const at = Math.round(t * sampleRate), len = Math.round(sampleRate * (0.002 + r() * 0.01) * size), x = new Float32Array(len);
    for (let k = 0; k < len; k++) x[k] = (r() * 2 - 1) * Math.exp(-k / (len * 0.25));
    resonate(x, sampleRate, 900 + r() * 4200 / size, 3 + r() * 8, out, at, (0.3 + r() * 0.7) * 6);
  }
  let peak = 0; for (const v of out) peak = Math.max(peak, Math.abs(v)); if (peak > 0) for (let i = 0; i < out.length; i++) out[i] /= peak;
  return { samples: out, pops };
}

// a limb or trunk breaking: size 0.2 (a twig) .. 1 (a trunk)
export function woodBreak({ sampleRate = 44100, seed = 1, size = 0.5 }) {
  const r = rng(seed), dur = 0.4 + size * 1.6, out = new Float32Array(Math.round(sampleRate * dur));
  // the crack: a sharp broadband transient
  const crackLen = Math.round(sampleRate * 0.012);
  for (let k = 0; k < crackLen; k++) out[k] += (r() * 2 - 1) * Math.exp(-k / (crackLen * 0.2)) * 1.0;
  // splintering: a run of small cracks
  let t = 0.015;
  while (t < dur * 0.6) { const at = Math.round(t * sampleRate), len = Math.round(sampleRate * 0.004), x = new Float32Array(len); for (let k = 0; k < len; k++) x[k] = (r() * 2 - 1) * Math.exp(-k / (len * 0.3)); resonate(x, sampleRate, 1500 + r() * 3000, 4, out, at, 2.5 * Math.exp(-t * 4)); t += 0.004 + r() * 0.03; }
  // the thump of something heavy coming down (a big one)
  if (size > 0.5) for (let k = 0; k < out.length; k++) { const tt = k / sampleRate - dur * 0.55; if (tt > 0) out[k] += Math.sin(2 * Math.PI * 55 * tt) * Math.exp(-tt * 7) * (size - 0.5) * 1.6; }
  let peak = 0; for (const v of out) peak = Math.max(peak, Math.abs(v)); if (peak > 0) for (let i = 0; i < out.length; i++) out[i] /= peak;
  return { samples: out };
}

// a songbird's phrase: notes that sweep (frequency-modulated whistles with a little second harmonic), some trilled
export function birdCall({ sampleRate = 44100, seed = 1, notes = 6, low = 2200, high = 5600 }) {
  const r = rng(seed), parts = [];
  let total = 0;
  for (let k = 0; k < notes; k++) {
    const len = 0.05 + r() * 0.16, f0 = low + r() * (high - low), f1 = Math.max(low * 0.8, Math.min(high * 1.1, f0 * (0.6 + r() * 0.9))), trill = r() < 0.3 ? 20 + r() * 30 : 0, gap = 0.03 + r() * 0.09;
    parts.push({ at: total, len, f0, f1, trill }); total += len + gap;
  }
  const out = new Float32Array(Math.round(sampleRate * (total + 0.05)));
  let fmin = Infinity, fmax = 0;
  for (const p of parts) {
    let ph = 0;
    const n = Math.round(p.len * sampleRate), at = Math.round(p.at * sampleRate);
    for (let k = 0; k < n; k++) {
      const u = k / n, f = p.f0 + (p.f1 - p.f0) * u + (p.trill ? Math.sin(2 * Math.PI * p.trill * k / sampleRate) * 350 : 0);
      fmin = Math.min(fmin, f); fmax = Math.max(fmax, f);
      ph += 2 * Math.PI * f / sampleRate;
      const env = Math.sin(Math.PI * u) ** 0.6;
      out[at + k] += (Math.sin(ph) + 0.18 * Math.sin(2 * ph)) * env * 0.8;
    }
  }
  return { samples: out, range: [fmin, fmax], duration: total };
}
