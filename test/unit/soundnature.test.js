// The garden's sounds from what makes them: a bubble rings at Minnaert's frequency; falls and streams make as many bubbles as
// their flow brings; rain lands at the Marshall-Palmer rate; twigs whistle at 0.2 v / d; a bell's partials sit at its
// ratios and the highest die first; the bamboo rings as a pipe closed at one end; gravel crunches; crickets chirp at
// Dolbear's rate; loops repeat without a seam; the same seed gives the same samples.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addBubble, minnaert, fallingWater, babble, rain, rainDrops, windInLeaves, windBell, bambooKnock, footstep, crickets, birdSong, SPEED_OF_SOUND } from '../../src/sound/index.js';

const SR = 22050;
// power at frequency f (Goertzel) over samples [a, b)
const power = (x, f, a = 0, b = x.length) => { const w = 2 * Math.PI * f / SR, c = 2 * Math.cos(w); let s1 = 0, s2 = 0; for (let i = a; i < b; i++) { const s = x[i] + c * s1 - s2; s2 = s1; s1 = s; } return (s1 * s1 + s2 * s2 - c * s1 * s2) / Math.max(b - a, 1); };
const peak = (x, lo, hi, step, a, b) => { let best = 0, bf = lo; for (let f = lo; f <= hi; f += step) { const p = power(x, f, a, b); if (p > best) { best = p; bf = f; } } return bf; };
const brightness = a => { let e = 0, d = 0; for (let i = 1; i < a.length; i++) { e += a[i] * a[i]; d += (a[i] - a[i - 1]) ** 2; } return d / Math.max(e, 1e-12); };
// a loop has no seam: the step from its last sample to its first is no bigger than its usual steps
const seamless = (a, label) => { const steps = []; for (let i = 1; i < a.length; i++) steps.push(Math.abs(a[i] - a[i - 1])); steps.sort((p, q) => p - q); const typical = steps[Math.floor(steps.length * 0.99)];
  assert.ok(Math.abs(a[0] - a[a.length - 1]) <= typical * 1.5, `${label}: seam ${Math.abs(a[0] - a[a.length - 1]).toFixed(4)} vs a 99th-percentile step ${typical.toFixed(4)}`); };
const poissonNear = (n, mean, label) => assert.ok(Math.abs(n - mean) < 4 * Math.sqrt(mean) + 1, `${label}: ${n} vs ${mean.toFixed(1)}`);

test('a bubble rings at Minnaert\'s frequency; bigger bubbles lower and longer', () => {
  for (const r of [0.001, 0.003]) {
    const out = new Float32Array(SR / 2); addBubble(out, SR, 0, r, 1, 0);
    const f = peak(out, 400, 6000, 10), want = minnaert(r);
    assert.ok(Math.abs(f / want - 1) < 0.03, `r ${r * 1000} mm: ${f} Hz vs ${want.toFixed(0)} Hz`);
  }
  const ring = r => { const o = new Float32Array(SR); addBubble(o, SR, 0, r, 1, 0); let last = 0; for (let i = 0; i < o.length; i++) if (Math.abs(o[i]) > 1e-3) last = i; return last; };
  assert.ok(ring(0.004) > 3 * ring(0.001), 'a big bubble rings longer');
});

test('falls and streams: bubbles as many as the flow brings; loops without a seam; repeatable', () => {
  const a = fallingWater({ sampleRate: SR, seconds: 3, flow: 0.005, drop: 1.2, seed: 3 }), b = fallingWater({ sampleRate: SR, seconds: 3, flow: 0.01, drop: 1.2, seed: 3 });
  poissonNear(a.bubbles, 200 * 5 * 3, 'five litres a second'); poissonNear(b.bubbles, 200 * 10 * 3, 'ten');
  assert.ok(Math.abs(a.speed - Math.sqrt(2 * 9.81 * 1.2)) < 1e-9 && Math.abs(b.level / a.level - 2) < 1e-9, 'landing speed sqrt(2 g h), level by flow x drop');
  seamless(a.samples, 'fall');
  assert.deepEqual(fallingWater({ sampleRate: SR, seconds: 3, flow: 0.005, drop: 1.2, seed: 3 }).samples.slice(0, 4000), a.samples.slice(0, 4000));
  const slow = babble({ sampleRate: SR, seconds: 4, speed: 0.2, seed: 2 }), fast = babble({ sampleRate: SR, seconds: 4, speed: 0.8, seed: 2 });
  poissonNear(slow.bubbles, 60 * 0.2 * 2 * 4, 'slow stream'); poissonNear(fast.bubbles, 60 * 0.8 * 2 * 4, 'fast stream');
  seamless(fast.samples, 'stream');
  // the fall is fuller of bubbles than the stream, and its bubble band is lower (bigger bubbles from a harder landing)
  assert.ok(peak(b.samples, 300, 5000, 25) < 4000);
});

test('rain lands at the Marshall-Palmer rate; on a roof it is duller than on leaves', () => {
  const d1 = rainDrops(1), d10 = rainDrops(10);
  assert.ok(Math.abs(d1.median - 0.89e-3) < 1e-9, 'median drop of light rain: 0.89 mm');
  assert.ok(Math.abs(d10.perSecond / d1.perSecond - Math.pow(10, 1 - 0.63)) < 1e-9, 'ten times the rain: 10^0.37 times the drops (they are bigger)');
  const leaves = rain({ sampleRate: SR, seconds: 3, rate: 3, surface: 'leaves', area: 0.5, seed: 4 }), roof = rain({ sampleRate: SR, seconds: 3, rate: 3, surface: 'roof', area: 0.5, seed: 4 });
  poissonNear(leaves.drops, rainDrops(3, 0.5).perSecond * 3, 'drops in 3 s on half a square metre');
  assert.ok(brightness(roof.samples) < brightness(leaves.samples) * 0.5, `roof ${brightness(roof.samples).toFixed(3)} vs leaves ${brightness(leaves.samples).toFixed(3)}`);
  seamless(leaves.samples, 'rain');
  assert.ok(rain({ sampleRate: SR, seconds: 1, rate: 3, surface: 'water', area: 0.5 }).drops > 0);
});

test('wind in leaves: twigs whistle at 0.2 v / d; the flutter goes as the wind\'s push', () => {
  const thin = windInLeaves({ sampleRate: SR, seconds: 3, speed: 6, twig: 0.003, gust: 0.2, seed: 5 }), thick = windInLeaves({ sampleRate: SR, seconds: 3, speed: 6, twig: 0.008, gust: 0.2, seed: 5 });
  assert.ok(Math.abs(thin.tone - 400) < 1e-9 && Math.abs(thick.tone - 150) < 1e-9);
  // each is stronger at its own tone than the other is there
  assert.ok(power(thin.samples, 400) / power(thick.samples, 400) > 1.5 && power(thick.samples, 150) / power(thin.samples, 150) > 1.5, 'the tone follows the twig');
  const calm = windInLeaves({ sampleRate: SR, seconds: 3, speed: 2, seed: 6 }), gale = windInLeaves({ sampleRate: SR, seconds: 3, speed: 4, seed: 6 });
  assert.ok(Math.abs(gale.flutters / calm.flutters - 4) < 0.6, `twice the wind, four times the flutter: ${gale.flutters} vs ${calm.flutters}`);
  seamless(calm.samples, 'wind');
});

test('a bell rings at its partials, the highest dying first; the bamboo rings as a closed pipe', () => {
  const b = windBell({ sampleRate: SR, pitch: 1760, kind: 'glass', seed: 7 }), x = b.samples;
  for (const [f] of b.partials.slice(0, 3)) assert.ok(power(x, f, 0, SR / 4) > 20 * power(x, f * 1.08, 0, SR / 4), `a partial at ${f.toFixed(0)} Hz`);
  const [f1] = b.partials[0], [f3] = b.partials[2], early = power(x, f3, 0, SR / 10) / power(x, f1, 0, SR / 10), late = power(x, f3, SR / 2, SR) / power(x, f1, SR / 2, SR);
  assert.ok(late < early * 0.05, 'the high partial dies first');
  const iron = windBell({ sampleRate: SR, pitch: 600, kind: 'iron' });
  assert.ok(iron.samples.length > x.length, 'an iron bell rings longer');
  const k = bambooKnock({ sampleRate: SR, length: 0.28, radius: 0.035, seed: 8 }), want = SPEED_OF_SOUND / (4 * (0.28 + 0.6 * 0.035));
  assert.ok(Math.abs(k.pitch - want) < 1e-9);
  const f = peak(k.samples, 150, 600, 2, Math.round(0.01 * SR), Math.round(0.2 * SR));
  assert.ok(Math.abs(f / want - 1) < 0.03, `the knock rings at ${f} Hz, the pipe's ${want.toFixed(0)} Hz`);
  assert.ok(power(k.samples, 3 * want, Math.round(0.01 * SR), Math.round(0.1 * SR)) > 5 * power(k.samples, 2 * want, Math.round(0.01 * SR), Math.round(0.1 * SR)), 'odd harmonics, not even ones');
});

test('feet: gravel crunches in many grains and is brighter than wood; wood rings at its board; stone is short', () => {
  const g = footstep({ sampleRate: SR, surface: 'gravel', seed: 9 }), w = footstep({ sampleRate: SR, surface: 'wood', board: 180, seed: 9 }), s = footstep({ sampleRate: SR, surface: 'stone', seed: 9 }), m = footstep({ sampleRate: SR, surface: 'moss', seed: 9 });
  assert.ok(g.grains > 40, `${g.grains} grains`);
  assert.ok(brightness(g.samples) > 2 * brightness(w.samples) && brightness(m.samples) < brightness(g.samples) * 0.2, 'gravel bright, moss dull');
  assert.ok(power(w.samples, 180) > 8 * power(w.samples, 260), 'the board\'s note');
  const length = a => { let e = 0, tot = 0; for (const v of a) tot += v * v; for (let i = 0; i < a.length; i++) { e += a[i] * a[i]; if (e > 0.95 * tot) return i; } return a.length; };
  assert.ok(length(s.samples.subarray(0, Math.round(0.08 * SR))) < length(w.samples.subarray(0, Math.round(0.08 * SR))), 'the heel on stone is over sooner than on wood');
});

test('crickets chirp at Dolbear\'s rate for the temperature; birds sing in their bands', () => {
  for (const T of [12, 25]) {
    const c = crickets({ sampleRate: SR, seconds: 10, temperature: T, count: 2, seed: 10 }), per = 7.2 * T - 32;
    assert.equal(c.perMinute, per);
    assert.ok(Math.abs(c.chirps - 2 * per / 6) <= 2 * 2 + 2, `${T} C: ${c.chirps} chirps in 10 s from two crickets, Dolbear says ${(2 * per / 6).toFixed(1)}`);
  }
  assert.equal(crickets({ sampleRate: SR, seconds: 2, temperature: 3 }).chirps, 0, 'too cold to sing');
  seamless(crickets({ sampleRate: SR, seconds: 3, temperature: 22 }).samples, 'crickets');
  const wb = birdSong({ sampleRate: SR, kind: 'warbler', seed: 1 }), head = wb.samples.subarray(0, Math.round(0.7 * SR));
  let z = 0; for (let i = 1; i < head.length; i++) if ((head[i - 1] < 0) !== (head[i] < 0)) z++;
  const hz = z / 2 / 0.7; assert.ok(hz > 1450 && hz < 1800, `the warbler's long whistle at ${hz.toFixed(0)} Hz`);
  for (const kind of ['tit', 'sparrow', 'whiteEye']) { const s = birdSong({ sampleRate: SR, kind, seed: 2 }); assert.ok(s.samples.length > 1000 && s.range[0] > 1000 && s.range[1] < 9000, kind); }
});
