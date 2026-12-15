// Living stillness for a figure that is not doing anything in particular (seated, standing or crouched between
// tasks): breathing, a body that is never quite still, shifts of weight, and a library of small fidgets, varied and
// never repeated mechanically. Every function is of time and a seed (no state), so any moment can be posed out of order.
// Plain JavaScript, browser-safe. daedala/character/motion applies these to its waits; a page can call them too.
//
//   breathAt(t, seed, { rate, effort }) -> { v, phase, rate }   v 0..1 (0 out, 1 in): breaths at `rate` a minute (about
//     12-16 at rest; a person's own, drifting slowly), quicker with effort; the in-breath shorter than the out-breath
//     and a pause after it
//   swayAt(t, seed, posture) -> { dx, dz, roll, flex, side, twist }   the small sway of a body holding a posture (m,
//     radians), slow and aperiodic (summed noise)
//   idlePlan(t0, t1, seed, { posture, warmth, busy, kinds }) -> plan  a sequence of fidgets and shifts for a stretch of
//     waiting: the kinds a posture allows, chosen with weights that change with the evening (warmth 0..1 favours
//     warming the hands), spaced by a few to twenty seconds, each with its own length, side and size; never the same
//     kind twice running
//   idleAt(plan, t) -> { upper: { kind, u, w, side, amp } | null, legs: { kind, u, w, side } | null, weight: { side,
//     w } | null }   what is under way at t and how far into it (w: the ease in and out)
//   FIDGETS                                                      the library: { kind: { postures, len, weight } }
const hash = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
const smooth = x => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };
const noise1 = (t, seed = 0) => { const i = Math.floor(t), f = t - i, u = f * f * (3 - 2 * f); return (hash(i + seed * 101.3) * (1 - u) + hash(i + 1 + seed * 101.3) * u) * 2 - 1; };
// (three octaves of value noise: a sway with no period)
const fbm = (t, seed) => noise1(t, seed) * 0.6 + noise1(t * 2.3, seed + 7) * 0.28 + noise1(t * 5.1, seed + 13) * 0.12;

export function breathAt(t, seed = 1, { rate = null, effort = 0 } = {}) {
  const base = rate ?? (12.5 + 3 * hash(seed * 3.7)), r = base * (1 + 0.9 * Math.min(1, Math.max(0, effort)));
  // (the phase runs at the rate, drifting by a slow noise: no two breaths alike)
  const phase = t * r / 60 + 0.35 * fbm(t * 0.05, seed + 2) + hash(seed);
  const p = phase - Math.floor(phase);
  const v = p < 0.38 ? smooth(p / 0.38) : p < 0.85 ? 1 - smooth((p - 0.38) / 0.47) : 0;
  // (each breath a little deeper or shallower)
  const depth = 0.75 + 0.5 * hash(Math.floor(phase) + seed * 17);
  return { v: v * depth, phase: p, rate: r };
}

export function swayAt(t, seed = 1, posture = 'stand') {
  const k = posture === 'stand' ? 1 : posture === 'sit' ? 0.35 : 0.6;
  return {
    dx: fbm(t * 0.21, seed + 1) * 0.011 * k, dz: fbm(t * 0.17, seed + 2) * 0.008 * k,
    roll: fbm(t * 0.19, seed + 3) * 0.012 * k, flex: fbm(t * 0.15, seed + 4) * 0.014 * k,
    side: fbm(t * 0.23, seed + 5) * 0.012 * k, twist: fbm(t * 0.13, seed + 6) * 0.02 * k,
  };
}

// the fidgets: which postures they happen in, their length range (s), how often (relative), and their track (upper:
// the arms and trunk; legs; weight: a standing shift from foot to foot)
export const FIDGETS = {
  shift: { postures: ['sit'], len: [1.8, 3.2], weight: 1.2, track: 'upper' },        // a shift on the seat
  lean: { postures: ['sit'], len: [9, 32], weight: 1.0, track: 'upper' },            // forearms on the knees, toward the fire
  warm: { postures: ['sit', 'crouch'], len: [5, 13], weight: 0.9, track: 'upper', warm: true },   // hands out to the fire
  rub: { postures: ['sit', 'stand', 'crouch'], len: [2.2, 4], weight: 0.8, track: 'upper', warm: true },   // hands rubbed together
  hat: { postures: ['sit', 'stand'], len: [1.8, 2.8], weight: 0.5, track: 'upper' },              // the hat (or cap) set right
  scratch: { postures: ['sit', 'stand'], len: [1.4, 2.6], weight: 0.7, track: 'upper' },          // the neck, the jaw or a knee
  clasp: { postures: ['sit'], len: [8, 25], weight: 0.7, track: 'upper' },           // hands clasped in the lap
  hips: { postures: ['stand'], len: [4, 10], weight: 0.6, track: 'upper' },          // hands on the hips
  ankles: { postures: ['sit'], len: [20, 70], weight: 1.0, track: 'legs' },          // the ankles crossed, legs out
  weight: { postures: ['stand'], len: [4, 9], weight: 1.5, track: 'weight' },        // weight onto one leg
};
export function idlePlan(t0, t1, seed = 1, { posture = 'sit', warmth = 0, busy = 0, kinds = null, margin = 1.5 } = {}) {
  const out = { upper: [], legs: [], weight: [], t0, t1 };
  const allowed = Object.entries(FIDGETS).filter(([k, f]) => f.postures.includes(posture) && (!kinds || kinds.includes(k)));
  for (const track of ['upper', 'legs', 'weight']) {
    const list = allowed.filter(([, f]) => f.track === track); if (!list.length) continue;
    let t = t0 + margin + 1 + 6 * hash(seed * 7 + t0 + track.length), last = null, n = 0;
    while (t < t1 - margin - 1) {
      const r = hash(seed * 31 + t * 1.7 + n * 3.1);
      // (weights: warming the hands more as it gets colder, nothing twice running; but the weight going from one foot to
      // the other again and again, standing a while (once only, a figure stood waiting half a minute and more as still as
      // a post))
      const ws = list.map(([k, f]) => (k === last && track !== 'weight' ? 0 : f.weight * (f.warm ? 0.3 + 1.4 * warmth : 1)));
      const tot = ws.reduce((a, b) => a + b, 0); if (tot <= 0) break;
      let acc = 0, pick = list[0];
      for (let i = 0; i < list.length; i++) { acc += ws[i] / tot; if (r <= acc) { pick = list[i]; break; } }
      const [kind, f] = pick, h2 = hash(seed * 13 + t * 0.7 + n);
      const len = Math.min(f.len[0] + (f.len[1] - f.len[0]) * h2, t1 - margin - t);
      if (len < f.len[0] * 0.6) break;
      // (a shift of the weight onto the other foot from the last)
      const prev = out[track][out[track].length - 1], side = track === 'weight' && prev ? (prev.side === 'R' ? 'L' : 'R') : hash(seed * 5 + t) < 0.55 ? 'R' : 'L';
      out[track].push({ kind, t0: t, t1: t + len, side, amp: 0.75 + 0.5 * hash(seed * 11 + t), variant: Math.floor(hash(seed * 19 + t) * 3) });
      last = kind; n++;
      // the pause before the next: a few seconds to twenty, longer when busy (talking, watching)
      const gap = (track === 'legs' ? 8 : track === 'weight' ? 2 : 3) + (track === 'legs' ? 40 : 14) * hash(seed * 23 + t) * (1 + busy);
      t += len + gap;
    }
  }
  return out;
}
export function idleAt(plan, t) {
  const find = (list, ease) => {
    for (const e of list) if (t >= e.t0 && t < e.t1) {
      const u = (t - e.t0) / (e.t1 - e.t0), d = e.t1 - e.t0, k = Math.min(ease, d * 0.3);
      return { ...e, u, w: smooth((t - e.t0) / k) * smooth((e.t1 - t) / k) };
    }
    return null;
  };
  return { upper: find(plan.upper, 0.7), legs: find(plan.legs, 1.1), weight: find(plan.weight, 0.9) };
}
