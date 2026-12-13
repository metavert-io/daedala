// Sound from the simulation: water, rain, wind, bells, bamboo, feet and small animals (plain JavaScript that writes
// Float32Array buffers: browser-safe, and testable without an audio device). Each is built from what makes the sound, kept
// simple, with the simulation's own numbers as its settings:
//   bubble: the sound of water is mostly its bubbles. A bubble of radius r rings at Minnaert's frequency (3.26 m/s / r: 3.3 kHz
//     for a millimetre), damped (van den Doel 2005: d = 0.043 f + 0.0014 f^1.5 per second) and rising in pitch as it rises.
//   fallingWater: a fall into a pool: bubbles by the thousand, as many as the flow (m^3/s) brings down, bigger the harder it
//     lands (speed from the drop, sqrt(2 g h)), over the hiss of the splash. Loops seamlessly.
//   babble: a stream over stones: fewer, bigger bubbles and gurgles, as many as its speed and width make; loops.
//   rain: drops by the Marshall-Palmer spectrum for the rate (mm/h): how many land on the area you hear, on leaves (a light
//     tick and the leaf's flutter), on a roof (a dull drum), on water (a tick and, for drops near a millimetre, a bubble's
//     ring), or on the ground (a soft pat); loops.
//   windInLeaves: wind through a tree: leaves fluttering against each other (clicks, more and louder the faster the wind) and
//     the twigs' Aeolian tone (vortices shed at a Strouhal number of 0.2: f = 0.2 v / d), with the gusts; loops.
//   windBell: a small bell (glass or iron): its modes at their ratios to the first, each decaying at its own rate.
//   bambooKnock: the deer scarer's knock: the stone's click and the tube ringing as a pipe closed at the node
//     (f = c / 4 (L + 0.6 r)), with its odd harmonics.
//   footstep: a step on gravel (a crunch of grains, PhISEM-like), stone (a hard click), wood (a hollow thump at the board's
//     own note), moss or earth (a soft thud); heel then toe.
//   crickets: chirps at the rate the air's temperature sets (Dolbear 1897), each a few pulses of the song's carrier; loops.
//   birdSong: a few garden birds' songs as presets of birdCall's whistles (warbler, tit, sparrow, white-eye).
// All take a seed and give the same samples for it; loops are made to repeat without a seam.
import { SPEED_OF_SOUND, birdCall } from './synth.js';

const rng = seed => { let s = (seed * 2654435761) >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; };
const G = 9.81, TAU = 2 * Math.PI;
const peakNormalise = (out, to = 1) => { let p = 0; for (const v of out) p = Math.max(p, Math.abs(v)); if (p > 0) for (let i = 0; i < out.length; i++) out[i] *= to / p; return out; };
const rmsNormalise = (out, to) => { let e = 0; for (const v of out) e += v * v; const r = Math.sqrt(e / Math.max(out.length, 1)); if (r > 0) for (let i = 0; i < out.length; i++) out[i] *= to / r; return out; };
// Poisson arrival times at `rate` per second over [0, seconds)
const arrivals = (r, rate, seconds) => { const t = []; if (!(rate > 0)) return t; for (let x = -Math.log(1 - r()) / rate; x < seconds; x += -Math.log(1 - r()) / rate) t.push(x); return t; };
// a radius from a power law p(r) ~ r^-beta between r0 and r1 (inverse of its distribution)
const powerLaw = (r, r0, r1, beta) => { const u = r(), a = 1 - beta; return Math.abs(a) < 1e-6 ? r0 * Math.pow(r1 / r0, u) : Math.pow(r0 ** a + u * (r1 ** a - r0 ** a), 1 / a); };
// write into out at sample `at`, wrapping round the end when the buffer is a loop
const put = (out, i, v, wrap) => { if (i < out.length) out[i] += v; else if (wrap) out[i % out.length] += v; };

export const minnaert = radius => 3.26 / radius;                        // Hz, for air bubbles in water near the surface
export const bubbleDamping = f => 0.043 * f + 0.0014 * Math.pow(f, 1.5);   // per second (van den Doel 2005)

/** One bubble's ring added into out at sample `at`: radius (m), amplitude, rise (how fast the pitch climbs, 0.1 typical). */
export function addBubble(out, sampleRate, at, radius, amp = 1, rise = 0.1, wrap = false) {
  const f0 = minnaert(radius), d = bubbleDamping(f0), n = Math.min(Math.ceil(sampleRate * Math.log(1000) / d), sampleRate);
  let ph = 0;
  for (let k = 0; k < n; k++) {
    const t = k / sampleRate, f = f0 * (1 + rise * d * t);
    ph += TAU * f / sampleRate;
    put(out, at + k, amp * Math.sin(ph) * Math.exp(-d * t), wrap);
  }
  return f0;
}
// a short burst of noise, shaped by a decaying envelope, through a two-pole resonator at f with quality q (added into out)
function ping(out, sampleRate, at, f, q, amp, decay, r, wrap = false) {
  const w = TAU * f / sampleRate, rr = Math.exp(-w / (2 * q)), a1 = -2 * rr * Math.cos(w), a2 = rr * rr, n = Math.min(Math.ceil(decay * 7 * sampleRate), sampleRate);
  let y1 = 0, y2 = 0;
  for (let k = 0; k < n; k++) {
    const x = (k < decay * sampleRate * 0.6 ? (r() * 2 - 1) * Math.exp(-k / (decay * sampleRate * 0.25)) : 0);
    const y = x - a1 * y1 - a2 * y2; y2 = y1; y1 = y;
    put(out, at + k, y * amp * (1 - rr) * 4, wrap);
  }
}
// one-pole filters in place (loops: run twice so the state at the seam is the steady one)
function lowpass(a, sampleRate, cutoff, loop = false) { const k = 1 - Math.exp(-TAU * cutoff / sampleRate); let y = 0; for (let pass = loop ? 2 : 1; pass > 0; pass--) for (let i = 0; i < a.length; i++) { y += k * (a[i] - y); if (pass === 1) a[i] = y; } return a; }
function highpass(a, sampleRate, cutoff, loop = false) { const k = 1 - Math.exp(-TAU * cutoff / sampleRate); let y = 0; for (let pass = loop ? 2 : 1; pass > 0; pass--) for (let i = 0; i < a.length; i++) { y += k * (a[i] - y); if (pass === 1) a[i] -= y; } return a; }
function whiteLoop(n, r) { const o = new Float32Array(n); for (let i = 0; i < n; i++) o[i] = r() * 2 - 1; return o; }

/** A waterfall landing in a pool. flow: m^3/s over the lip; drop: m it falls; width: m of the lip (wider spreads the
 *  bubbles in time); seconds of loop. Returns { samples, bubbles (count), speed (m/s at the landing), level (relative
 *  acoustic power, flow x drop: what a page scales the loudness by) }. */
export function fallingWater({ sampleRate = 44100, seconds = 4, flow = 0.01, drop = 1, width = 1, seed = 1 } = {}) {
  const r = rng(seed), n = Math.round(sampleRate * seconds), out = new Float32Array(n), speed = Math.sqrt(2 * G * Math.max(drop, 0.01));
  // bubbles: about 200 a second for each litre a second, up to where they merge into a roar; the harder the landing, the
  // deeper the plunge and the bigger the bubbles it can carry down
  const rate = Math.min(9000, 200 * flow * 1000 * Math.sqrt(Math.max(width, 0.1))), rMax = Math.min(0.012, 0.003 + 0.0012 * speed), times = arrivals(r, rate, seconds);
  for (const t of times) { const rad = powerLaw(r, 0.0005, rMax, 2.6); addBubble(out, sampleRate, Math.floor(t * sampleRate), rad, 0.4 * (rad / 0.002), 0.08 + r() * 0.1, true); }
  // the splash: broadband hiss, brighter the faster it lands
  const hiss = highpass(lowpass(whiteLoop(n, r), sampleRate, 2500 + 900 * speed, true), sampleRate, 250, true);
  rmsNormalise(out, 1); rmsNormalise(hiss, 0.55);
  for (let i = 0; i < n; i++) out[i] += hiss[i];
  peakNormalise(out, 0.95);
  return { samples: out, bubbles: times.length, speed, level: flow * drop };
}

/** A stream running over stones: speed (m/s), width (m), depth (m: shallow water makes smaller, quicker bubbles). Returns
 *  { samples, bubbles, level }. */
export function babble({ sampleRate = 44100, seconds = 4, speed = 0.4, width = 0.8, depth = 0.1, seed = 1 } = {}) {
  const r = rng(seed), n = Math.round(sampleRate * seconds), out = new Float32Array(n);
  const rate = 60 * speed * width / 0.4, rMax = Math.min(0.01, 0.002 + depth * 0.04), times = arrivals(r, rate, seconds);
  for (const t of times) {
    const at = Math.floor(t * sampleRate), rad = powerLaw(r, 0.0008, rMax, 1.8);
    addBubble(out, sampleRate, at, rad, rad / 0.002, 0.2 + r() * 0.4, true);
    if (r() < 0.25) addBubble(out, sampleRate, at + Math.floor(r() * 0.03 * sampleRate), rad * (0.6 + r() * 0.3), 0.5 * rad / 0.002, 0.3, true);   // a gurgle: a second bubble at once
  }
  const wash = lowpass(highpass(whiteLoop(n, r), sampleRate, 400, true), sampleRate, 3000, true);
  rmsNormalise(out, 1); rmsNormalise(wash, 0.25 + 0.3 * Math.min(1, speed));
  for (let i = 0; i < n; i++) out[i] += wash[i];
  peakNormalise(out, 0.95);
  return { samples: out, bubbles: times.length, level: speed * width };
}

/** Drops landing per second on `area` m^2 in rain of `rate` mm/h (Marshall-Palmer: the median drop of the rain's volume
 *  is 0.89 R^0.21 mm across; the water arrives at R mm an hour). Returns { perSecond, median (m) }. */
export function rainDrops(rate, area = 1) {
  const D0 = 0.89e-3 * Math.pow(Math.max(rate, 1e-6), 0.21), vol = Math.PI / 6 * D0 ** 3, flux = rate / 3.6e6;   // m^3 of water a second on a m^2
  return { perSecond: flux / vol * area, median: D0 };
}

/** Rain on a surface ('leaves', 'roof', 'water', 'ground'): rate mm/h, the area heard (m^2). Returns { samples, drops, perSecond }. */
export function rain({ sampleRate = 44100, seconds = 4, rate = 4, surface = 'leaves', area = 2, seed = 1 } = {}) {
  const r = rng(seed), n = Math.round(sampleRate * seconds), out = new Float32Array(n), { perSecond, median } = rainDrops(rate, area);
  const times = arrivals(r, perSecond, seconds);
  for (const t of times) {
    const at = Math.floor(t * sampleRate), D = median * (0.4 + r() * 1.3), e = (D / median) ** 1.5;          // a bigger drop lands harder
    if (surface === 'leaves') { ping(out, sampleRate, at, 2500 + r() * 3500, 3 + r() * 4, 0.6 * e, 0.0025, r, true); if (r() < 0.3) ping(out, sampleRate, at + 30, 700 + r() * 600, 6, 0.2 * e, 0.012, r, true); }
    else if (surface === 'roof') ping(out, sampleRate, at, 260 + r() * 380, 5 + r() * 5, 0.8 * e, 0.01, r, true);
    else if (surface === 'water') { ping(out, sampleRate, at, 3000 + r() * 4000, 2, 0.3 * e, 0.001, r, true); if (D > 0.8e-3 && D < 1.2e-3) addBubble(out, sampleRate, at + 20, 0.00022 + r() * 0.0002, 0.5, 0.1, true); }
    else ping(out, sampleRate, at, 500 + r() * 900, 1.5, 0.5 * e, 0.003, r, true);
  }
  peakNormalise(out, 0.9);
  return { samples: out, drops: times.length, perSecond };
}

/** Wind through leaves: speed (m/s), gust (0..1: how much it rises and falls), twig (m across: its Aeolian tone at
 *  0.2 v / d). Returns { samples, flutters, tone (Hz) }. */
export function windInLeaves({ sampleRate = 44100, seconds = 6, speed = 3, gust = 0.5, twig = 0.006, seed = 1 } = {}) {
  const r = rng(seed), n = Math.round(sampleRate * seconds), out = new Float32Array(n), tone = 0.2 * speed / twig;
  // the gusts: a slow wobble that repeats in the loop (whole cycles)
  const cycles = Math.max(1, Math.round(seconds / 2.5)), env = i => 1 - gust * 0.5 * (1 - Math.cos(TAU * cycles * i / n + 1.3 * Math.sin(TAU * i / n)));
  // flutter: leaves knocking against each other, as many as the wind's push (it goes as speed squared) can make
  const rate = 40 * speed * speed, times = arrivals(r, rate, seconds);
  for (const t of times) { const at = Math.floor(t * sampleRate); ping(out, sampleRate, at, 1800 + r() * 4500, 1.2 + r() * 2, env(at) * (0.4 + r() * 0.6), 0.0015 + r() * 0.002, r, true); }
  rmsNormalise(out, 0.6);
  // the rush of air and the twigs' tone: noise through a resonance at the Strouhal frequency, swelling with the gusts
  const air = lowpass(whiteLoop(n, r), sampleRate, 300 + 140 * speed, true), tw = whiteLoop(n, r);
  { const w = TAU * tone / sampleRate, q = 6, rr = Math.exp(-w / (2 * q)), a1 = -2 * rr * Math.cos(w), a2 = rr * rr; let y1 = 0, y2 = 0;
    for (let pass = 2; pass > 0; pass--) for (let i = 0; i < n; i++) { const y = tw[i] - a1 * y1 - a2 * y2; y2 = y1; y1 = y; if (pass === 1) tw[i] = y * (1 - rr); } }
  rmsNormalise(air, 0.5); rmsNormalise(tw, 0.18);
  for (let i = 0; i < n; i++) out[i] = (out[i] + air[i] + tw[i]) * env(i);
  peakNormalise(out, 0.9);
  return { samples: out, flutters: times.length, tone };
}

// a small bell's modes, as ratios to the first, with their relative strengths and decay times (s): a glass wind bell
// (a thin shell, its first modes nearly in the bar's ratios) and an iron one (heavier, longer, lower partials)
const BELLS = { glass: [[1, 1, 2.6], [2.76, 0.28, 1.1], [5.4, 0.08, 0.5], [8.93, 0.03, 0.25]], iron: [[1, 1, 6], [2.03, 0.5, 4], [3.01, 0.35, 2.4], [4.4, 0.2, 1.2], [5.9, 0.1, 0.6]] };
/** A bell struck once: pitch (Hz of its first mode), kind 'glass' | 'iron', strike 0..1. Returns { samples, partials: [[Hz, amp, decay s]] }. */
export function windBell({ sampleRate = 44100, pitch = 1760, kind = 'glass', strike = 1, seed = 1 } = {}) {
  const r = rng(seed), modes = BELLS[kind] ?? BELLS.glass, long = Math.max(...modes.map(m => m[2])), n = Math.round(sampleRate * (long * 1.2 + 0.05)), out = new Float32Array(n);
  const partials = modes.map(([ratio, amp, dec]) => [pitch * ratio * (1 + (r() - 0.5) * 0.004), amp * (0.6 + 0.4 * strike) ** (ratio > 1 ? 2 : 1), dec]);
  for (const [f, amp, dec] of partials) {
    const ph = r() * TAU, k1 = Math.min(n, Math.ceil(dec * 1.2 * sampleRate));
    for (let k = 0; k < k1; k++) { const t = k / sampleRate; out[k] += amp * Math.sin(ph + TAU * f * t) * Math.exp(-t * 6.9 / dec) * Math.min(1, t / 0.0015); }   // decay: -60 dB in dec seconds
  }
  // the clapper's tick
  for (let k = 0; k < Math.round(0.002 * sampleRate); k++) out[k] += (r() * 2 - 1) * 0.15 * strike * (1 - k / (0.002 * sampleRate));
  peakNormalise(out, 0.9 * (0.4 + 0.6 * strike));
  return { samples: out, partials };
}

/** The deer scarer's knock: length (m) of the tube's ringing section, radius (m). Returns { samples, pitch (Hz) }. */
export function bambooKnock({ sampleRate = 44100, length = 0.28, radius = 0.035, strength = 1, seed = 1 } = {}) {
  const r = rng(seed), n = Math.round(sampleRate * 0.35), out = new Float32Array(n), pitch = SPEED_OF_SOUND / (4 * (length + 0.6 * radius));
  // the tube: odd harmonics of a pipe closed at one end, the higher ones dying first
  for (const [h, amp, dec] of [[1, 1, 0.09], [3, 0.35, 0.05], [5, 0.15, 0.03]]) {
    const f = pitch * h * (1 + (r() - 0.5) * 0.01);
    for (let k = 0; k < n; k++) { const t = k / sampleRate; out[k] += amp * Math.sin(TAU * f * t) * Math.exp(-t / dec) * Math.min(1, t / 0.0008); }
  }
  // the hard click of bamboo on stone, and the wall's own ring (a stiff, high mode)
  ping(out, sampleRate, 0, 1400 + r() * 500, 4, 1.4, 0.004, r);
  ping(out, sampleRate, 0, 3200 + r() * 800, 9, 0.5, 0.01, r);
  peakNormalise(out, 0.95 * strength);
  return { samples: out, pitch };
}

/** One step: surface 'gravel' | 'stone' | 'wood' | 'moss' | 'earth', weight 0..1 (a light step or a heavy one); board (Hz,
 *  wood's own note). Returns { samples, grains (gravel's contacts), surface }. */
export function footstep({ sampleRate = 44100, surface = 'gravel', weight = 0.7, board = 180, seed = 1 } = {}) {
  const r = rng(seed), n = Math.round(sampleRate * 0.35), out = new Float32Array(n);
  let grains = 0;
  for (const [at0, share] of [[0, 1], [0.09 + r() * 0.04, 0.6]]) {                 // heel, then toe
    const at = Math.floor(at0 * sampleRate), w = weight * share;
    if (surface === 'gravel') {
      // the crunch: grains shifting against each other, a burst of tiny contacts that thins out
      const times = arrivals(r, 900 * (0.5 + w), 0.1);
      for (const t of times) { ping(out, sampleRate, at + Math.floor(t * sampleRate), 1800 + r() * 5000, 2 + r() * 3, w * Math.exp(-t * 25) * (0.5 + r()), 0.0012, r); grains++; }
    } else if (surface === 'stone') { ping(out, sampleRate, at, 2600 + r() * 1200, 3, 0.7 * w, 0.0015, r); ping(out, sampleRate, at, 140, 1.2, 0.6 * w, 0.012, r); }
    else if (surface === 'wood') { ping(out, sampleRate, at, 1500 + r() * 700, 2.5, 0.35 * w, 0.002, r); ping(out, sampleRate, at, board * (0.95 + r() * 0.1), 12, 1.2 * w, 0.05, r); }
    else { ping(out, sampleRate, at, surface === 'moss' ? 180 : 260, 0.9, 0.8 * w, 0.02, r); ping(out, sampleRate, at, 900, 1, 0.08 * w, 0.004, r); }   // moss, earth: a soft thud
  }
  peakNormalise(out, 0.9 * (0.4 + 0.6 * weight));
  return { samples: out, grains, surface };
}

/** Crickets: chirps a minute from the temperature (Dolbear's law, in Celsius: N = 7.2 T - 32), each chirp a few pulses of a
 *  carrier near 4 kHz; `count` crickets slightly out of step. Returns { samples, chirps, perMinute }. */
export function crickets({ sampleRate = 44100, seconds = 6, temperature = 22, count = 3, carrier = 4300, seed = 1 } = {}) {
  const r = rng(seed), n = Math.round(sampleRate * seconds), out = new Float32Array(n), perMinute = Math.max(0, 7.2 * temperature - 32);
  let chirps = 0;
  if (perMinute > 0) for (let c = 0; c < count; c++) {
    const period = 60 / (perMinute * (1 + (r() - 0.5) * 0.04)), f = carrier * (0.94 + r() * 0.12), amp = 0.4 + r() * 0.6, pan = r() * period;
    for (let t = pan; t < seconds; t += period) {
      chirps++;
      for (let p = 0; p < 3; p++) {                                       // three pulses a chirp, a few milliseconds each
        const at = Math.floor((t + p * 0.022) * sampleRate), len = Math.floor(0.012 * sampleRate);
        for (let k = 0; k < len; k++) put(out, at + k, amp * Math.sin(TAU * f * k / sampleRate) * Math.sin(Math.PI * k / len), true);
      }
    }
  }
  peakNormalise(out, 0.8);
  return { samples: out, chirps, perMinute };
}

// garden birds' songs as birdCall settings (pitch band and number of notes), plus the shape some of them need
const SONGS = { warbler: { low: 1300, high: 3600, notes: 5 }, tit: { low: 2900, high: 4800, notes: 6 }, sparrow: { low: 2800, high: 5200, notes: 7 }, whiteEye: { low: 3200, high: 6500, notes: 9 } };
/** A garden bird's song: kind 'warbler' (a long rising whistle, then a flourish), 'tit' (two notes, repeated), 'sparrow'
 *  (chatter), 'whiteEye' (a fast high warble). Returns birdCall's { samples, range, duration }. */
export function birdSong({ sampleRate = 44100, kind = 'tit', seed = 1 } = {}) {
  const s = SONGS[kind] ?? SONGS.tit;
  if (kind === 'warbler') {
    // the long whistle: one rising note of three quarters of a second, then the flourish
    const head = Math.round(sampleRate * 0.78), flourish = birdCall({ sampleRate, seed, notes: 3, low: 2300, high: 3600 }), out = new Float32Array(head + flourish.samples.length);
    let ph = 0; for (let k = 0; k < head; k++) { const u = k / head, f = 1500 + 250 * u; ph += TAU * f / sampleRate; out[k] = Math.sin(ph) * Math.sin(Math.PI * Math.min(1, u * 1.1)) ** 0.5 * 0.8; }
    out.set(flourish.samples, head);
    return { samples: out, range: [1500, flourish.range[1]], duration: out.length / sampleRate };
  }
  if (kind === 'tit') {
    // two notes, high then lower, said two to four times
    const r = rng(seed), reps = 2 + Math.floor(r() * 3), f = 3600 + r() * 900, step = Math.round(0.32 * sampleRate), out = new Float32Array(step * reps + sampleRate * 0.05 | 0);
    for (let k = 0; k < reps; k++) for (const [at, f0, f1] of [[0, f, f * 0.98], [0.14, f * 0.78, f * 0.76]]) {
      const len = Math.round(0.11 * sampleRate), o = k * step + Math.round(at * sampleRate); let ph = 0;
      for (let j = 0; j < len; j++) { const u = j / len; ph += TAU * (f0 + (f1 - f0) * u) / sampleRate; out[o + j] += Math.sin(ph) * Math.sin(Math.PI * u) ** 0.6 * 0.8; }
    }
    return { samples: out, range: [f * 0.76, f], duration: out.length / sampleRate };
  }
  return birdCall({ sampleRate, seed, ...s });
}
