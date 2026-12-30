// Fracture sounds by material: the contact the same law as impact.js's (Hertz), a glass shard's and an ice bar's first mode
// where the free-free beam formula puts them, a sheet's modes as many as Weyl's law counts; then the materials' character
// as measured on the samples: glass breaking brighter than wood cracking and laminated glass, concrete's crumble carrying a
// low rumble glass lacks, ice snapping a hundred times faster than wood creaks, laminated glass dying within 100 ms where
// annealed shards ring on, tempered glass dicing into thousands of clicks (as many as EN 12150-1's fragment count gives a
// pane), the crumble thinning as its energy decays; levels growing with the blow; clean samples for every material and kind;
// the same seed, the same samples; the bank reusing buckets with a gain for the exact blow.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fractureSound, fractureContact, fractureModes, plateModes, createFractureBank, FRACTURE_MATERIALS, FRACTURE_KINDS, FRACTURE_MIX } from '../../src/sound/fracture.js';
import * as sound from '../../src/sound/index.js';
import { hertzContact } from '../../src/sound/impact.js';

const SR = 44100;
// energy shares above or below fc (a two-pole split)
const split = (x, fc) => { const k = 1 - Math.exp(-2 * Math.PI * fc / SR); let y = 0, z = 0; const lo = new Float32Array(x.length); for (let i = 0; i < x.length; i++) { y += k * (x[i] - y); z += k * (y - z); lo[i] = z; } return lo; };
const above = (x, fc) => { const lo = split(x, fc); let a = 0, t = 0; for (let i = 0; i < x.length; i++) { const h = x[i] - lo[i]; t += x[i] * x[i]; a += h * h; } return a / t; };
const below = (x, fc) => { const lo = split(x, fc); let a = 0, t = 0; for (let i = 0; i < x.length; i++) { t += x[i] * x[i]; a += lo[i] * lo[i]; } return a / t; };
const energy = (x, t0, t1) => { let e = 0; for (let i = Math.round(t0 * SR); i < Math.min(x.length, Math.round(t1 * SR)); i++) e += x[i] * x[i]; return e; };
const riseTo = (x, frac) => { let p = 0; for (const v of x) p = Math.max(p, Math.abs(v)); for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) >= frac * p) return i / SR; return Infinity; };
const maxAbs = a => a.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const make = o => fractureSound({ sampleRate: SR, seed: 3, ...o });

test('the materials the lab breaks are all there, with sane constants; other names map to them; an unknown one is refused', () => {
  for (const name of ['glass', 'annealed glass', 'tempered glass', 'laminated glass', 'wood', 'ceramic', 'ice', 'concrete', 'clay brick', 'brick wall', 'sheet metal', 'steel']) {
    const m = FRACTURE_MATERIALS[name];
    assert.ok(m && m.E > 1e9 && m.rho > 300 && m.nu > 0 && m.nu < 0.5 && m.eta > 0 && m.eta < 0.2, `${name}: ${JSON.stringify(m)}`);
    assert.ok(FRACTURE_MIX[m.tone], `${name}'s tone ${m.tone} has a mix`);
  }
  // the glasses are one glass (Shelby: E about 70 GPa, 2,500 kg/m3); laminated's interlayer damps it far more
  assert.equal(FRACTURE_MATERIALS['tempered glass'].E, FRACTURE_MATERIALS.glass.E);
  assert.ok(FRACTURE_MATERIALS['laminated glass'].eta > 10 * FRACTURE_MATERIALS['annealed glass'].eta);
  // ice is a tenth as stiff as glass and floats
  assert.ok(FRACTURE_MATERIALS.ice.rho < 1000 && FRACTURE_MATERIALS.ice.E < FRACTURE_MATERIALS.glass.E / 5);
  for (const k of ['break', 'crack', 'shatter', 'split', 'hit', 'land', 'crumble', 'creak']) assert.ok(FRACTURE_KINDS.includes(k), k);
  assert.ok(make({ material: 'brick', kind: 'break', speed: 10, mass: 2 }).samples.length > 0, 'brick is clay brick');
  assert.throws(() => make({ material: 'unobtainium' }), /not one of/);
  // daedala/sound carries them too
  assert.equal(sound.fractureSound, fractureSound);
});

test('Hertz: the ball on a pane touches for the time impact.js gives for the same pair, and by the formula worked by hand', () => {
  const m = 0.514, R = 0.025, v = 10;
  const mine = fractureContact({ a: 'steel', b: 'glass', speed: v, mass: m, radius: R }), theirs = hertzContact({ a: 'steel', b: 'glass', speed: v, mass: m, radius: R });
  assert.ok(Math.abs(mine.tau / theirs.tau - 1) < 1e-9 && Math.abs(mine.force / theirs.force - 1) < 1e-9, `${mine.tau} against ${theirs.tau}`);
  const S = FRACTURE_MATERIALS.steel, G = FRACTURE_MATERIALS.glass, Estar = 1 / ((1 - S.nu ** 2) / S.E + (1 - G.nu ** 2) / G.E);
  const want = 2.868 * Math.pow(m * m / (R * Estar * Estar * v), 0.2);
  assert.ok(Math.abs(mine.tau / want - 1) < 1e-9 && mine.tau > 50e-6 && mine.tau < 500e-6, `tau ${(mine.tau * 1e6).toFixed(1)} us`);
});

test('modes: a glass shard and an ice bar where the free-free beam puts them; a sheet has as many modes as Weyl counts', () => {
  // a shard 80 x 20 x 4 mm: f1 = (4.730^2 / 2 pi l^2) (t / sqrt 12) sqrt(E / rho)
  for (const [material, size] of [['annealed glass', [0.08, 0.02, 0.004]], ['ice', [0.2, 0.03, 0.01]]]) {
    const M = FRACTURE_MATERIALS[material], [l, , t] = size;
    const f1 = (4.730 ** 2 / (2 * Math.PI * l * l)) * (t / Math.sqrt(12)) * Math.sqrt(M.E / M.rho);
    const got = fractureModes({ material, shape: 'bar', size, count: 4 });
    assert.ok(Math.abs(got[0][0] / f1 - 1) < 1e-6, `${material}: ${got[0][0].toFixed(1)} Hz against ${f1.toFixed(1)} Hz`);
    for (let k = 1; k < got.length; k++) assert.ok(got[k][0] >= got[k - 1][0] && got[k][2] < got[k - 1][2], 'lowest first, higher modes shorter');
  }
  // a simply supported sheet: f11 = (pi / 2) sqrt(D / rho h) (1 / a^2 + 1 / b^2), and the count of modes under 1 kHz against
  // Weyl's law with its boundary term, N = (S k^2 - P k) / 4 pi, k^2 = omega / sqrt(D / rho h)
  const M = FRACTURE_MATERIALS['sheet metal'], a = 0.5, b = 0.4, h = 0.001, D = M.E * h ** 3 / (12 * (1 - M.nu ** 2)), c = Math.sqrt(D / (M.rho * h));
  const all = plateModes({ material: 'sheet metal', size: [a, b, h], at: [0.37, 0.41], maxF: 1000, count: 10000 });
  assert.ok(Math.abs(all[0][0] / ((Math.PI / 2) * c * (1 / (a * a) + 1 / (b * b))) - 1) < 1e-9, `f11 ${all[0][0].toFixed(2)} Hz`);
  const k2 = 2 * Math.PI * 1000 / c, weyl = (a * b * k2 - 2 * (a + b) * Math.sqrt(k2)) / (4 * Math.PI);
  assert.ok(all.length > 0.85 * weyl && all.length <= weyl * 1.1, `${all.length} modes under 1 kHz, Weyl ${weyl.toFixed(1)}`);
});

test('character: glass breaks brighter than wood cracks; laminated is duller and dies in 100 ms; concrete crumbles low', () => {
  for (const seed of [1, 2, 3]) {
    const annealed = make({ seed, material: 'annealed glass', kind: 'break', speed: 55, mass: 0.5 }).samples;
    const laminated = make({ seed, material: 'laminated glass', kind: 'break', speed: 45, mass: 0.5 }).samples;
    const wood = make({ seed, material: 'wood', kind: 'crack', speed: 40, mass: 0.8 }).samples;
    const concrete = make({ seed, material: 'concrete', kind: 'break', speed: 10, mass: 2 }).samples;
    assert.ok(above(annealed, 2000) > above(wood, 2000) + 0.25, `seed ${seed}: glass ${above(annealed, 2000).toFixed(2)} above 2 kHz, wood ${above(wood, 2000).toFixed(2)}`);
    assert.ok(above(annealed, 2000) > above(laminated, 2000) + 0.25, `seed ${seed}: laminated ${above(laminated, 2000).toFixed(2)}`);
    // annealed shards ring on past 100 ms; laminated, its pieces held and damped by the interlayer, is all but over
    const tailA = energy(annealed, 0.1, 9) / energy(annealed, 0, 9), tailL = energy(laminated, 0.1, 9) / energy(laminated, 0, 9);
    assert.ok(tailA > 0.1 && tailL < 0.02, `seed ${seed}: after 100 ms annealed ${tailA.toFixed(3)}, laminated ${tailL.toFixed(4)}`);
    // the crumble's low rumble (the block and the table and floor under the grains): most of its energy below 500 Hz
    assert.ok(below(concrete, 500) > 0.5 && below(annealed, 500) < 0.1, `seed ${seed}: below 500 Hz concrete ${below(concrete, 500).toFixed(2)}, glass ${below(annealed, 500).toFixed(2)}`);
  }
});

test('character: ice snaps (half its peak within a millisecond), wood creaks over a tenth of a second; a creak is a train', () => {
  for (const seed of [1, 2, 3]) {
    const ice = make({ seed, material: 'ice', kind: 'snap', speed: 30, mass: 2 }), creak = make({ seed, material: 'wood', kind: 'creak', speed: 5, mass: 0.8 });
    const ri = riseTo(ice.samples, 0.5), rc = riseTo(creak.samples, 0.5);
    assert.ok(ri < 1e-3 && rc > 0.05 && rc > 100 * ri, `seed ${seed}: ice ${(ri * 1e3).toFixed(2)} ms, creak ${(rc * 1e3).toFixed(1)} ms`);
    // stick-slip at 25 to 170 releases a second over its length
    const rate = creak.onsets / creak.duration;
    assert.ok(rate > 20 && rate < 170, `seed ${seed}: ${rate.toFixed(0)} releases a second`);
    assert.ok(ice.parts.includes('crack') && creak.parts.includes('stick-slip'));
  }
});

test('character: tempered glass dices into thousands of clicks (EN 12150-1: >= 40 in 50 x 50 mm); a crumble thins out', () => {
  const pane = FRACTURE_MATERIALS['tempered glass'].body.size, area = pane[0] * pane[1];
  assert.ok(FRACTURE_MATERIALS['tempered glass'].shard.count >= 40 * area / (0.05 * 0.05), 'as many dice as the standard asks of the pane');
  const tempered = make({ material: 'tempered glass', kind: 'shatter', speed: 55, mass: 0.5 }), annealed = make({ material: 'annealed glass', kind: 'break', speed: 55, mass: 0.5 });
  assert.ok(tempered.onsets > 2000 && tempered.onsets > 10 * annealed.onsets, `tempered ${tempered.onsets} clicks, annealed ${annealed.onsets} strikes`);
  assert.ok(tempered.parts.includes('shower') && annealed.parts.includes('tinkle'));
  // the crumble's grains (above 2 kHz) far denser early than late, as the energy decays
  const cr = make({ material: 'concrete', kind: 'crumble', speed: 10, mass: 2 }).samples, lo = split(cr, 2000), hi = cr.map((v, i) => v - lo[i]);
  assert.ok(energy(hi, 0.1, 0.4) > 10 * energy(hi, 0.7, 1.0), `early ${energy(hi, 0.1, 0.4).toExponential(2)}, late ${energy(hi, 0.7, 1.0).toExponential(2)}`);
  // a ceramic plate rings, then its pieces clatter
  const plate = make({ material: 'ceramic', kind: 'break', speed: 42, mass: 0.6 });
  assert.ok(plate.parts.includes('body') && plate.parts.includes('clatter') && energy(plate.samples, 0.15, 9) > 0.02 * energy(plate.samples, 0, 9));
});

test('levels: a harder blow (or more energy) is louder until it softens; a fragment landing is quieter than a break', () => {
  const lv = [0.3, 1, 3].map(speed => make({ material: 'annealed glass', kind: 'land', speed, mass: 0.01 }));
  assert.ok(lv[0].level < lv[1].level && lv[1].level < lv[2].level, lv.map(r => r.level.toFixed(3)).join(' < '));
  assert.ok(Math.abs(maxAbs(lv[2].samples) - lv[2].level) < 1e-6 * lv[2].level + 1e-9, 'the samples peak at the level');
  const e = [0.01, 0.1, 1].map(energy => make({ material: 'wood', kind: 'crack', speed: 40, mass: 0.8, energy }).level);
  assert.ok(e[0] < e[1] && e[1] < e[2] && e[2] <= 3.5, e.join(' < '));
  assert.ok(make({ material: 'concrete', kind: 'break', speed: 60, mass: 5 }).level <= 3.5);
});

test('clean samples for every material and kind: finite, at most the level, within the cap; the same seed, the same samples', () => {
  for (const material of Object.keys(FRACTURE_MATERIALS)) {
    for (const kind of FRACTURE_KINDS) {
      const r = fractureSound({ sampleRate: 22050, material, kind, speed: 12, mass: 0.2, seconds: 0.5, seed: 2 });
      assert.ok(r.samples.length > 0 && r.duration <= 0.5 + 1e-9, `${material} ${kind}: ${r.duration} s`);
      let bad = 0; for (const v of r.samples) if (!Number.isFinite(v) || Math.abs(v) > r.level * (1 + 1e-6) + 1e-9) bad++;
      assert.equal(bad, 0, `${material} ${kind}`);
      assert.ok(r.parts.length > 0 && Number.isFinite(r.tau) && r.tau > 0, `${material} ${kind}`);
    }
  }
  // what a page might send by mistake: no numbers, NaN, a body of no known shape, a huge cap: still clean, within 6 s
  for (const bad of [{}, { speed: NaN, mass: -1, size: 'x', count: Infinity }, { body: { shape: 'teapot', size: [NaN] }, seconds: 1e6, sampleRate: 1 }]) {
    const r = fractureSound({ material: 'concrete', kind: 'break', ...bad });
    assert.ok(r.samples.length > 0 && r.duration <= 6 && r.samples.every(Number.isFinite), JSON.stringify(bad));
  }
  const a = make({ material: 'ceramic', kind: 'break', speed: 40, mass: 0.6, seed: 9 }), b = make({ material: 'ceramic', kind: 'break', speed: 40, mass: 0.6, seed: 9 }), c = make({ material: 'ceramic', kind: 'break', speed: 40, mass: 0.6, seed: 10 });
  assert.deepEqual(a.samples, b.samples);
  assert.notDeepEqual(a.samples, c.samples);
});

test('the bank: one sound per bucket and variant, reused; the gain makes up the exact speed or energy; it stays bounded', () => {
  const bank = createFractureBank({ sampleRate: 22050, maxEntries: 8, variants: 2 });
  const e = { material: 'annealed glass', kind: 'land', speed: 2.1, mass: 0.01 };
  const a = bank.get(e), b = bank.get(e), a2 = bank.get(e);
  assert.notEqual(a.key, b.key, 'two variants taken in turn');
  assert.equal(a.samples, a2.samples, 'the first variant again, the same buffer');
  // within one speed bucket the gain is the ratio of the speeds
  const near = bank.get({ ...e, speed: 2.2 });
  assert.equal(near.key.split('|').slice(0, -1).join('|'), a.key.split('|').slice(0, -1).join('|'));
  assert.ok(Math.abs(near.gain / a2.gain - 2.2 / 2.1) < 1e-9, `${near.gain} / ${a2.gain}`);
  const withE = bank.get({ material: 'wood', kind: 'crack', energy: 5, mass: 0.8 }), withE2 = bank.get({ material: 'wood', kind: 'crack', energy: 5.5, mass: 0.8 });
  assert.ok(withE.key.includes('|E') && Math.abs(withE2.gain / withE.gain - Math.sqrt(5.5 / 5)) < 1e-9);
  for (let i = 0; i < 20; i++) bank.get({ material: 'concrete', kind: 'land', speed: 1 + i, mass: 0.05 });
  assert.ok(bank.size <= 8);
  bank.clear(); assert.equal(bank.size, 0);
});

test('the bank knows the other names of the materials too', () => {
  const bank = createFractureBank({ sampleRate: 22050, variants: 1 }), e = { kind: 'break', speed: 10, mass: 0.05 };
  const glass = bank.get({ ...e, material: 'glass' });
  for (const [name, own] of [['oak', 'wood'], ['pine', 'wood'], ['brick', 'clay brick'], ['porcelain', 'ceramic'], ['aluminium', 'sheet metal']]) {
    const s = bank.get({ ...e, material: name });
    assert.equal(s.key, bank.get({ ...e, material: own }).key, `${name} is ${own}`);
    assert.notEqual(s.samples, glass.samples, `${name} does not sound as glass`);
  }
});
