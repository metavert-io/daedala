// The fire's sounds: a bell's partials where a tuned bell has them, the hum ringing longest; sirens sweeping their range;
// a mechanical siren's pitch following its rotor up and down; a collapse that cracks, crashes and settles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { churchBell, handBell, engineGong, steamWhistle, siren, collapse, BELL_PARTIALS } from '../../src/sound/alarm.js';

// the power at one frequency over a window (Goertzel)
function power(x, sr, f, from = 0, len = x.length - from) {
  const w = 2 * Math.PI * f / sr, c = 2 * Math.cos(w); let s1 = 0, s2 = 0;
  for (let k = from; k < from + len && k < x.length; k++) { const s = x[k] + c * s1 - s2; s2 = s1; s1 = s; }
  return (s1 * s1 + s2 * s2 - c * s1 * s2) / (len * len);
}
const rms = (x, a = 0, b = x.length) => { let s = 0; for (let k = a; k < b; k++) s += x[k] * x[k]; return Math.sqrt(s / Math.max(1, b - a)); };

test('the church bell rings its tuned partials: hum, prime, tierce, quint, nominal; off them it is quiet', () => {
  const sr = 22050, b = churchBell({ sampleRate: sr, nominal: 440, strikes: 1, decay: 6 });
  const win = sr;   // the first second
  for (const q of [0.25, 0.5, 0.6, 0.75, 1]) {
    const on = power(b.samples, sr, 440 * q, 0, win), off = power(b.samples, sr, 440 * q * 1.09, 0, win);
    assert.ok(on > 8 * off, `partial ${q}: ${on.toExponential(2)} vs ${off.toExponential(2)} beside it`);
  }
  assert.equal(b.partials.length, BELL_PARTIALS.length);
  // the hum outlasts the nominal: late in the ring the hum carries more of it than at the start
  const early = power(b.samples, sr, 110, 0, win) / power(b.samples, sr, 440, 0, win), late = power(b.samples, sr, 110, 4 * sr, win) / power(b.samples, sr, 440, 4 * sr, win);
  assert.ok(late > 2 * early, `hum to nominal ${early.toFixed(2)} at first, ${late.toFixed(2)} after four seconds`);
});

test('sirens sweep their range; the yelp is the wail made fast; hi-lo has two tones', () => {
  const w = siren({ kind: 'wail', seconds: 9 }), y = siren({ kind: 'yelp', seconds: 3 }), h = siren({ kind: 'hilo', seconds: 3 });
  assert.ok(Math.abs(w.range[0] - 650) < 2 && Math.abs(w.range[1] - 1450) < 2, `${w.range}`);
  assert.ok(Math.abs(y.range[0] - 650) < 5 && Math.abs(y.range[1] - 1450) < 5);
  assert.deepEqual(h.range, [650, 1450]);
});

test('a mechanical siren spins up, holds and runs down: high pitch in the middle, low at the end', () => {
  const sr = 22050, m = siren({ kind: 'mechanical', sampleRate: sr, high: 900, rise: 3, seconds: 10 });
  const at = s => { let best = 0, bf = 0; for (let f = 80; f < 1000; f += 10) { const p = power(m.samples, sr, f, Math.round(s * sr), 2048); if (p > best) { best = p; bf = f; } } return bf; };
  const mid = at(5), end = at(9.4), start = at(0.2);
  assert.ok(mid > 750 && start < mid && end < mid * 0.6, `pitch at 0.2 s ${start}, 5 s ${mid}, 9.4 s ${end}`);
});

test('a collapse cracks, crashes and settles: loudest just after the crash, quieter at the end; masonry lower', () => {
  const sr = 22050, c = collapse({ sampleRate: sr, size: 0.7 }), k = Math.round(c.crashAt * sr);
  const before = rms(c.samples, 0, k), after = rms(c.samples, k, k + sr / 2), tail = rms(c.samples, c.samples.length - sr / 2);
  assert.ok(after > 2 * before && after > 3 * tail, `before ${before.toFixed(3)}, crash ${after.toFixed(3)}, tail ${tail.toFixed(3)}`);
  const m = collapse({ sampleRate: sr, size: 0.7, material: 'masonry' }), km = Math.round(m.crashAt * sr);
  const low = (x, a) => power(x, sr, 38, a, sr) / power(x, sr, 1500, a, sr);
  assert.ok(low(m.samples, km) > low(c.samples, k), 'masonry carries more of the low rumble');
});

test('bells, gong and whistle: same seed same samples, and nothing clips', () => {
  for (const f of [() => handBell({ seed: 3 }), () => engineGong({ seed: 3 }), () => steamWhistle({ seed: 3 }), () => churchBell({ seed: 3, strikes: 2 })]) {
    const a = f().samples, b = f().samples; assert.deepEqual(a, b);
    let p = 0; for (const v of a) p = Math.max(p, Math.abs(v)); assert.ok(p <= 0.9 + 1e-6 && p > 0.5);
  }
});
