// A clock's sounds from what makes them: the bell's partials at Rayleigh's inextensional modes of a hemispherical shell (the
// note against the formula, the ratios as stated, the highest dying first, a harder hammer brighter); the hour struck as N
// blows at the strike train's interval; the escapement's beat as a release, a drop and a lock, its pallet arm ringing at the
// cantilever's frequency, tick brighter and louder than tock, the trunk's air at c / 2h, decaying; the same seed, the same
// samples.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clockTick, bellStrike, bellModes, hourStrike, contactSpectrum, CLOCK_MATERIALS } from '../../src/sound/index.js';

const SR = 22050;
const power = (x, f, a = 0, b = x.length) => { const w = 2 * Math.PI * f / SR, c = 2 * Math.cos(w); let s1 = 0, s2 = 0; for (let i = a; i < b; i++) { const s = x[i] + c * s1 - s2; s2 = s1; s1 = s; } return (s1 * s1 + s2 * s2 - c * s1 * s2) / Math.max(b - a, 1); };
const peak = (x, lo, hi, step, a, b) => { let best = 0, bf = lo; for (let f = lo; f <= hi; f += step) { const p = power(x, f, a, b); if (p > best) { best = p; bf = f; } } return bf; };
const energy = (x, a, b) => { let e = 0; for (let i = Math.max(0, Math.round(a)); i < Math.min(Math.round(b), x.length); i++) e += x[i] * x[i]; return e; };
const brightness = a => { let e = 0, d = 0; for (let i = 1; i < a.length; i++) { e += a[i] * a[i]; d += (a[i] - a[i - 1]) ** 2; } return d / Math.max(e, 1e-12); };
const maxAbs = a => a.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

// the formula, worked out here independently (midpoint rule, not the module's Simpson): f_2 of a hemispherical shell
function rayleighF(n, { diameter, thickness, E, rho, nu }) {
  const N = 20000, h = Math.PI / 2 / N; let I1 = 0, I2 = 0;
  for (let i = 0; i < N; i++) { const t = (i + 0.5) * h, s = Math.sin(t), tn = Math.tan(t / 2) ** (2 * n); I1 += tn / s ** 3 * h; I2 += tn * (2 * s * s + (n + Math.cos(t)) ** 2) * s * h; }
  const a = diameter / 2;
  return (1 / (2 * Math.PI)) * (thickness / (a * a)) * Math.sqrt(E / (3 * rho * (1 + nu))) * n * (n * n - 1) * Math.sqrt(I1 / I2);
}

test('a clock bell: its note is the hemispherical shell\'s n = 2 mode, its partials at Rayleigh\'s ratios', () => {
  const bell = { diameter: 0.11, thickness: 0.0025 }, M = CLOCK_MATERIALS['bell-metal'];
  const modes = bellModes({ ...bell, count: 4 }), want = rayleighF(2, { ...bell, ...M });
  assert.ok(Math.abs(modes[0].f / want - 1) < 1e-3, `the module's f_2 ${modes[0].f.toFixed(2)} Hz against the formula ${want.toFixed(2)} Hz`);
  const ratios = [1, 2.810, 5.432, 8.839];
  modes.forEach((m, k) => assert.ok(Math.abs(m.ratio - ratios[k]) < 0.002 * ratios[k], `n = ${m.n}: ratio ${m.ratio.toFixed(4)}, stated ${ratios[k]}`));
  for (let n = 3; n <= 5; n++) assert.ok(Math.abs(modes[n - 2].f / rayleighF(n, { ...bell, ...M }) - 1) < 2e-3);
  // in the samples: the lowest peak within 2 % of the formula, the next two partials where they should be
  const b = bellStrike({ sampleRate: SR, ...bell, seconds: 3, seed: 2 });
  const f0 = peak(b.samples, want * 0.9, want * 1.1, 0.5, 0, SR * 2);
  assert.ok(Math.abs(f0 / want - 1) < 0.02, `heard note ${f0} Hz against ${want.toFixed(1)} Hz`);
  for (const k of [1, 2]) { const fk = peak(b.samples, want * ratios[k] * 0.95, want * ratios[k] * 1.05, 1, 0, SR); assert.ok(Math.abs(fk / (want * ratios[k]) - 1) < 0.02, `partial ${k + 2}: ${fk} Hz`); }
  // frequency goes as thickness over the radius squared
  assert.ok(Math.abs(bellModes({ diameter: 0.22, thickness: 0.005 })[0].f / modes[0].f - 0.5) < 1e-9);
  assert.ok(Math.abs(maxAbs(b.samples) - 0.9) < 1e-6, 'peak normalised');
});

test('a clock bell: higher partials die first, its ring decays, a shorter hammer contact is brighter, the split modes beat', () => {
  const b = bellStrike({ sampleRate: SR, seconds: 6, seed: 3 });
  const main = b.partials.filter((_, k) => k % 2 === 0);   // the stronger of each split pair
  for (let k = 1; k < main.length; k++) assert.ok(main[k][2] < main[k - 1][2], `T60 falls with the mode: ${main.map(p => p[2]).join(', ')}`);
  const e = [[0.05, 1.05], [2, 3], [4, 5]].map(([a, c]) => energy(b.samples, a * SR, c * SR));
  assert.ok(e[0] > e[1] && e[1] > e[2], `ringing down: ${e.map(x => x.toExponential(2)).join(' > ')}`);
  const hard = bellStrike({ sampleRate: SR, seconds: 1, hammer: { contact: 0.0001 }, seed: 1 }), soft = bellStrike({ sampleRate: SR, seconds: 1, hammer: { contact: 0.0012 }, seed: 1 });
  assert.ok(brightness(hard.samples) > 1.3 * brightness(soft.samples), `hard hammer ${brightness(hard.samples).toFixed(4)} vs soft ${brightness(soft.samples).toFixed(4)}`);
  assert.ok(contactSpectrum(0, 3e-4) === 1 && contactSpectrum(5000, 3e-4) < contactSpectrum(500, 3e-4));
  // each partial is a pair a part in a thousand or so apart: the note beats at that difference
  const [p0, p1] = b.partials; const beat = Math.abs(p1[0] - p0[0]);
  assert.ok(beat > 0.0005 * b.fundamental && beat < 0.003 * b.fundamental, `beat ${beat.toFixed(3)} Hz`);
  assert.deepEqual(bellStrike({ sampleRate: SR, seconds: 1, seed: 5 }).samples.slice(0, 3000), bellStrike({ sampleRate: SR, seconds: 1, seed: 5 }).samples.slice(0, 3000), 'the same seed, the same samples');
});

test('the hour: N blows at the strike train\'s interval', () => {
  for (const [count, interval] of [[3, 2], [7, 1.6]]) {
    const h = hourStrike(count, { sampleRate: SR, interval, seconds: 2.5, seed: count });
    assert.equal(h.onsets.length, count);
    h.onsets.forEach((t, k) => assert.ok(Math.abs(t - k * interval) <= 0.006 * interval * (k + 1), `blow ${k} at ${t} s`));
    // in the samples: an onset (energy jumps tenfold within 10 ms) at each blow and nowhere else
    const win = Math.round(0.01 * SR), found = [];
    for (let i = 0; i + win < h.samples.length; i += win) { const before = i ? energy(h.samples, i - win, i) : 0, after = energy(h.samples, i, i + win); if (after > 4 * before + 1e-6 && after > 0.01) found.push(i / SR); }
    const merged = found.filter((t, k) => k === 0 || t - found[k - 1] > 0.1);
    assert.equal(merged.length, count, `onsets found at ${merged.map(t => t.toFixed(2)).join(', ')}`);
    merged.forEach((t, k) => assert.ok(Math.abs(t - h.onsets[k]) < 0.02, `onset ${k}: ${t} against ${h.onsets[k]}`));
    assert.ok(Math.abs(maxAbs(h.samples) - 0.9) < 1e-6);
  }
});

test('the escapement\'s beat: release, drop, lock; the pallet arm at its cantilever frequency; tick brighter and louder than tock', () => {
  const tick = clockTick({ sampleRate: SR, kind: 'tick', seed: 4 }), tock = clockTick({ sampleRate: SR, kind: 'tock', seed: 4 });
  // silence, a faint release, the drop, then the lock: the loud onset (and the loudest moment within 3 ms of it)
  for (const b of [tick, tock]) {
    const ms = t => t * SR, rel = b.events.release, lock = b.events.lock;
    assert.equal(energy(b.samples, 0, ms(rel)), 0, 'nothing before the release');
    const faint = energy(b.samples, ms(rel), ms(lock)), loud = energy(b.samples, ms(lock), ms(lock + 0.003));
    assert.ok(faint > 0 && faint < 0.05 * loud, `${b.kind}: release ${faint.toExponential(2)} against lock ${loud.toExponential(2)}`);
    let im = 0; for (let i = 0; i < b.samples.length; i++) if (Math.abs(b.samples[i]) > Math.abs(b.samples[im])) im = i;
    assert.ok(im / SR >= lock - 1 / SR && im / SR - lock < 0.003, `${b.kind}: loudest at ${(im / SR * 1000).toFixed(2)} ms, lock at ${(lock * 1000).toFixed(2)} ms`);
    assert.ok(b.events.lock - b.events.release > 0.002 && b.events.lock - b.events.release < 0.005, 'a drop of a few milliseconds');
  }
  assert.ok(tock.events.lock - tock.events.release > tick.events.lock - tick.events.release, 'the exit side drops a little longer');
  // the arm: 1.875^2 / (2 pi l^2) * t / sqrt 12 * sqrt(E / rho), l 28 mm (entry) and 31 mm (exit)
  const steel = CLOCK_MATERIALS.steel, arm = l => 1.875 ** 2 / (2 * Math.PI * l * l) * 0.003 / Math.sqrt(12) * Math.sqrt(steel.E / steel.rho);
  for (const [b, l] of [[tick, 0.028], [tock, 0.031]]) {
    const listed = b.modes.find(m => m[3] === 'pallet arm')[0];
    assert.ok(Math.abs(listed / arm(l) - 1) < 1e-3, `${b.kind}: arm mode ${listed} against ${arm(l).toFixed(1)}`);
    const heard = peak(b.samples, arm(l) * 0.97, arm(l) * 1.03, 2, Math.round(b.events.lock * SR), b.samples.length);
    assert.ok(Math.abs(heard / arm(l) - 1) < 0.01, `${b.kind}: heard ${heard} Hz`);
  }
  assert.ok(brightness(tick.samples) > 1.05 * brightness(tock.samples), `tick ${brightness(tick.samples).toFixed(4)} brighter than tock ${brightness(tock.samples).toFixed(4)}`);
  assert.ok(Math.abs(maxAbs(tick.samples) - 0.9) < 1e-6 && Math.abs(maxAbs(tock.samples) - 0.9 * 0.82) < 1e-6, 'tick louder than tock');
  // the spectra differ: the energy near each arm's mode
  const at = (b, f) => power(b.samples, f, Math.round(b.events.lock * SR), b.samples.length);
  assert.ok(at(tick, arm(0.028)) / at(tick, arm(0.031)) > 2 && at(tock, arm(0.031)) / at(tock, arm(0.028)) > 2, 'each rings at its own arm');
});

test('the escapement\'s beat through the case: the trunk\'s air at c / 2h, decaying after the lock; repeatable', () => {
  for (const h of [0.9, 1.3]) {
    const b = clockTick({ sampleRate: SR, case: { size: [0.3, h, 0.2] }, seed: 1 });
    const air = b.modes.find(m => m[3] === 'trunk air')[0];
    assert.ok(Math.abs(air - 343 / (2 * h)) < 0.01, `trunk ${h} m: ${air} Hz`);
  }
  const b = clockTick({ sampleRate: SR, seed: 2 }), i0 = Math.round((b.events.lock + 0.002) * SR), w = Math.round(0.01 * SR), e = [];
  for (let k = 0; k < 12; k++) e.push(energy(b.samples, i0 + k * w, i0 + (k + 1) * w));
  for (let k = 1; k < e.length; k++) assert.ok(e[k] <= e[k - 1] * 1.05, `decaying: window ${k} ${e[k].toExponential(2)} after ${e[k - 1].toExponential(2)}`);
  assert.ok(e[11] < e[0] * 0.05, 'mostly gone within 0.12 s');
  assert.deepEqual(clockTick({ sampleRate: SR, seed: 2 }).samples, b.samples, 'the same seed, the same samples');
  assert.notDeepEqual(clockTick({ sampleRate: SR, seed: 3 }).samples, b.samples);
  // a bigger case: its panels ring lower
  const small = clockTick({ sampleRate: SR, case: { size: [0.25, 0.9, 0.17] } }).modes.find(m => m[3] === 'case panel')[0], big = clockTick({ sampleRate: SR, case: { size: [0.35, 1.3, 0.22] } }).modes.find(m => m[3] === 'case panel')[0];
  assert.ok(big < small, `panels: ${big} < ${small} Hz`);
});
