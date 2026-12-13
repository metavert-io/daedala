// The sound buffers: thunder late by the distance and longer the more channel there is, duller further off; crackle at its
// rate; a break's crack at once; bird song in its band; all repeatable by seed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { thunder, crackle, woodBreak, birdCall, noise, SPEED_OF_SOUND } from '../../src/sound/synth.js';

const SR = 22050;
// a zig-zag channel from 400 m up to the ground at the origin
const channel = (len = 400) => { const P = []; for (let y = len; y >= 0; y -= 10) P.push(Math.sin(y * 0.07) * 20, y, Math.cos(y * 0.05) * 15); return Float32Array.from(P); };
// share of a signal's energy above f (Hz), by the difference of successive samples (a high-pass of slope 6 dB/octave)
const brightness = a => { let e = 0, d = 0; for (let i = 1; i < a.length; i++) { e += a[i] * a[i]; d += (a[i] - a[i - 1]) ** 2; } return d / Math.max(e, 1e-12); };

test('thunder: late by the distance to the nearest of the channel, longer from a longer channel, duller further away', () => {
  const near = thunder({ sampleRate: SR, points: channel(), listener: [800, 0, 0], seed: 2 });
  const far = thunder({ sampleRate: SR, points: channel(), listener: [4000, 0, 0], seed: 2 });
  assert.ok(Math.abs(near.delay - near.nearest / SPEED_OF_SOUND) < 1e-9 && near.delay > 2.2 && near.delay < 2.5, `delay ${near.delay.toFixed(2)} s`);
  assert.ok(Math.abs(far.delay - 4000 / SPEED_OF_SOUND) < 0.2, `far delay ${far.delay.toFixed(2)} s`);
  // heard from 200 m: a 400 m channel's echoes arrive over about 0.8 s, a 120 m one's over about 0.15 s
  const tall = thunder({ sampleRate: SR, points: channel(), listener: [200, 0, 0], seed: 2 }), short = thunder({ sampleRate: SR, points: channel(120), listener: [200, 0, 0], seed: 2 });
  assert.ok(tall.duration > short.duration + 0.4, `rumble ${tall.duration.toFixed(2)} s vs ${short.duration.toFixed(2)} s`);
  assert.ok(brightness(far.samples) < brightness(near.samples) * 0.8, 'further off, duller');
  const again = thunder({ sampleRate: SR, points: channel(), listener: [800, 0, 0], seed: 2 });
  assert.deepEqual(again.samples.slice(0, 2000), near.samples.slice(0, 2000));
});

test('crackle pops at its rate; a break cracks at once; bird song stays in its band', () => {
  const c = crackle({ sampleRate: SR, seconds: 20, rate: 15, seed: 4 });
  assert.ok(Math.abs(c.pops / 300 - 1) < 0.15, `${c.pops} pops in 20 s at 15/s`);
  const b = woodBreak({ sampleRate: SR, seed: 5, size: 0.8 });
  let peakAt = 0; for (let i = 0; i < b.samples.length; i++) if (Math.abs(b.samples[i]) > Math.abs(b.samples[peakAt])) peakAt = i;
  assert.ok(peakAt / SR < 0.01, `loudest at ${(peakAt / SR * 1000).toFixed(1)} ms`);
  const s = birdCall({ sampleRate: SR, seed: 6, low: 2500, high: 6000 });
  assert.ok(s.range[0] >= 2500 * 0.6 - 400 && s.range[1] <= 6000 * 1.1 + 400, `band ${s.range.map(v => v.toFixed(0))}`);
  // its pitch, from zero crossings, in the band
  let z = 0; for (let i = 1; i < s.samples.length; i++) if ((s.samples[i - 1] < 0) !== (s.samples[i] < 0)) z++;
  const hz = z / 2 / s.duration; assert.ok(hz > 1000 && hz < 8000, `about ${hz.toFixed(0)} Hz`);
});

test('noise: white has a flat spectrum, brown is dark, pink between', () => {
  const w = brightness(noise(SR, 2, 'white', 1)), p = brightness(noise(SR, 2, 'pink', 1)), br = brightness(noise(SR, 2, 'brown', 1));
  assert.ok(w > p && p > br, `white ${w.toFixed(3)}, pink ${p.toFixed(3)}, brown ${br.toFixed(4)}`);
});
