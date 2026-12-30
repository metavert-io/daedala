// windwaves: FFT cascades of the wind sea shorter than a cutoff (ported from Swash). The dispersion of gravity-capillary waves;
// every mode on its tile's lattice within its band; the GPU's inverse FFT is the CPU's direct sum over the same modes, at any
// time (so the waves move as the dispersion relation says); Parseval; ocean's Gerstner sea with the same cutoff carries the
// rest of the spectrum; a new wind keeps the phases.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu, closeGpu } from '../../src/host/gpu.js';
import { createWindWaves, windModes, dispersion, groupVelocity, seaSpectrum, spectrumIntegral, layoutBands } from '../../src/solvers/windwaves.js';
import { createOcean, jonswap } from '../../src/solvers/ocean.js';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

test('dispersion: gravity waves, and the slowest capillary-gravity wave (23 cm/s at 1.7 cm)', () => {
  // deep water, long waves: w^2 = g k
  for (const k of [0.1, 1, 5]) assert.ok(Math.abs(dispersion(k) / Math.sqrt(9.81 * k) - 1) < 0.005 * k / 5 + 1e-4, `k ${k}`);
  // shallow water: c -> sqrt(g d)
  assert.ok(Math.abs(dispersion(0.01, 2) / 0.01 / Math.sqrt(9.81 * 2) - 1) < 1e-3);
  // the minimum phase speed of waves on sea water (Lamb 1932; measured 23.1 cm/s at a wavelength of 1.71 cm)
  let best = Infinity, at = 0;
  for (let k = 100; k < 1000; k += 0.5) { const c = dispersion(k) / k; if (c < best) { best = c; at = k; } }
  assert.ok(Math.abs(best - 0.231) < 0.004, `slowest ${best} m/s`);
  assert.ok(Math.abs(2 * Math.PI / at - 0.0171) < 0.0004, `at ${2 * Math.PI / at} m`);
  // the group velocity is dw/dk
  for (const [k, d] of [[0.5, Infinity], [2, 3], [300, Infinity]]) { const h = k * 1e-5; assert.ok(Math.abs(groupVelocity(k, d) / ((dispersion(k + h, d) - dispersion(k - h, d)) / (2 * h)) - 1) < 1e-5); }
});

test('the spectrum: scaled to the growth law, and its integral by parts adds up', () => {
  const sea = seaSpectrum(9, 20000), law = 0.0016 * Math.sqrt(9.81 * 20000 / 81) * 81 / 9.81;
  assert.ok(Math.abs(sea.Hs - law) < 1e-12);
  assert.ok(Math.abs(4 * Math.sqrt(spectrumIntegral(sea.S, sea.wp)) / law - 1) < 1e-6);
  const mid = 2.5 * sea.wp, a = spectrumIntegral(sea.S, sea.wp, 0, mid), b = spectrumIntegral(sea.S, sea.wp, mid);
  assert.ok(Math.abs((a + b) / (law / 4) ** 2 - 1) < 1e-6);
  // ocean's Gerstner sea with a cutoff carries the share below it, the cascades the rest
  const J = jonswap(9, 20000), oc = createOcean({ wind: 9, fetch: 20000, cutoff: 8, seed: 3 }), m = windModes({ wind: 9, fetch: 20000, cutoff: 8 });
  const wc = Math.sqrt(9.81 * 2 * Math.PI / 8);
  assert.ok(Math.abs(oc.stats.share - spectrumIntegral(J.S, J.wp, 0, wc) / spectrumIntegral(J.S, J.wp)) < 1e-6);
  assert.ok(Math.abs(oc.stats.Hs / (law * Math.sqrt(oc.stats.share)) - 1) < 1e-6, `Gerstner part ${oc.stats.Hs}`);
  assert.ok(oc.waves.filter(v => v.kind === 'sea').every(v => v.k < 2 * Math.PI / 8 * 1.06), 'no Gerstner wave much shorter than the cutoff (the lattice rounds k)');
  const cascades = m.expected.reduce((t, v) => t + v, 0);
  assert.ok(Math.abs((oc.stats.Hs / 4) ** 2 + cascades - (law / 4) ** 2) / (law / 4) ** 2 < 0.005, 'together, one sea');
  // left without a cutoff, ocean is as it was: every wind-sea wave, the whole growth law
  const plain = createOcean({ wind: 9, fetch: 20000, seed: 3 });
  assert.equal(plain.stats.share, undefined);
  assert.ok(Math.abs(plain.stats.Hs - law) < 1e-9);
});

test('the modes: one band a cascade, each on its lattice, each obeying the dispersion relation to a whole number of cycles a loop', () => {
  const m = windModes({ wind: 8, fetch: 10000, depth: 4, size: 128, seed: 2 }), N = 128, bands = layoutBands(128, 3, 8);
  assert.deepEqual(m.bands, bands);
  let count = 0;
  for (let e = 0; e < m.w.length; e++) {
    const c = Math.floor(e / (N * N)), k = Math.hypot(m.kx[e], m.kz[e]);
    if (!m.w[e]) { assert.ok(!(k >= bands[c].from && k < bands[c].to) || (m.h0[e * 4] === 0 && m.h0[e * 4 + 1] === 0), 'a mode outside its band'); continue; }
    count++;
    assert.ok(k >= bands[c].from && k < bands[c].to);
    assert.ok(Math.abs(m.w[e] - dispersion(k, 4)) <= Math.PI / m.loop + 1e-9, `w ${m.w[e]} vs ${dispersion(k, 4)}`);
    assert.ok(Math.abs(m.w[e] * m.loop / (2 * Math.PI) - Math.round(m.w[e] * m.loop / (2 * Math.PI))) < 1e-3);
  }
  assert.ok(count > 1000, `${count} modes`);
  // nothing blows against the wind
  for (let e = 0; e < m.w.length; e++) if (m.h0[e * 4] || m.h0[e * 4 + 1]) assert.ok(m.kx[e] * Math.cos(m.heading) + m.kz[e] * Math.sin(m.heading) > -1e-6);
  // a seed is a sea
  const again = windModes({ wind: 8, fetch: 10000, depth: 4, size: 128, seed: 2 });
  assert.deepEqual(again.h0, m.h0);
});

test('a confused sea: the same height and summed slopes, spread over all directions', () => {
  const o = { wind: 6.5, fetch: 9000, cutoff: 14, seed: 4, slopes: 'measured-tail' }, sum = m => { let h = 0, up = 0, cross = 0, against = 0; const c = Math.cos(m.heading), s = Math.sin(m.heading); for (let e = 0; e < m.w.length; e++) { const P = 2 * (m.h0[e * 4] ** 2 + m.h0[e * 4 + 1] ** 2), a = m.kx[e] * c + m.kz[e] * s, b = m.kz[e] * c - m.kx[e] * s; h += P; up += P * a * a; cross += P * b * b; if (a < 0) against += P; } return { h, up, cross, against: against / h }; };
  const plain = windModes(o), none = windModes({ ...o, confused: 0 }); assert.deepEqual(none.h0, plain.h0);
  const a = sum(plain), b = sum(windModes({ ...o, confused: 1 })), half = sum(windModes({ ...o, confused: 0.5 }));
  assert.equal(a.against, 0); assert.ok(Math.abs(b.against - 0.5) < 0.05, `against the wind ${b.against}`); assert.ok(Math.abs(half.against - 0.25) < 0.04, `half: ${half.against}`);
  assert.ok(Math.abs((b.up + b.cross) / (a.up + a.cross) - 1) < 0.05, `summed slopes ${(b.up + b.cross) / (a.up + a.cross)}`); assert.ok(Math.abs(b.up / b.cross - 1) < 0.1 && a.up / a.cross > 1.4, `along over across: ${a.up / a.cross} -> ${b.up / b.cross}`);
  assert.ok(Math.abs(Math.sqrt(b.h / a.h) - 1) < 0.12, `height ${Math.sqrt(b.h / a.h)}`);
});

gpuTest("the GPU's inverse FFT is the CPU's direct sum over the same modes, at any time", async () => {
  const ww = createWindWaves(gpu.renderer, { wind: 9, fetch: 20000, heading: 0.4, depth: 6, seed: 3 });
  // (every reader samples level 0: a mip chain would be made each frame and read by nothing)
  for (const t of ww.textures) for (const x of [t.displacement, t.slope]) assert.equal(x.generateMipmaps, false);
  for (const t of [0, 37.3, 412.75]) {
    ww.step(t);
    const r = await ww.readback();
    for (let c = 0; c < 3; c++) {
      let err = 0, scale = 0;
      for (const [i, j] of [[0, 0], [17, 200], [133, 9], [255, 128], [64, 64]]) {
        const [x, z] = ww.texelPoint(c, i, j), cpu = ww.displacementAt(x, z, t, c), k = j * 256 + i, f = r.fields[c];
        err = Math.max(err, Math.abs(cpu[0] - f.dx[k]), Math.abs(cpu[1] - f.dy[k]), Math.abs(cpu[2] - f.dz[k]));
        scale = Math.max(scale, Math.sqrt(ww.stats.bands[c].variance));
      }
      // (single precision: phases are taken as whole cycles in a loop, a few 1e-4 of the band's spread after minutes)
      assert.ok(err < 2e-3 * scale, `t ${t} cascade ${c}: ${err} against ${scale}`);
    }
    // Parseval: the variance over each tile is the sum of the modes' squared amplitudes
    const v = ww.variance(t);
    r.fields.forEach((f, c) => { let a = 0, b = 0; for (const h of f.dy) { a += h; b += h * h; } const meas = b / f.dy.length - (a / f.dy.length) ** 2; assert.ok(Math.abs(meas / v[c] - 1) < 1e-3, `cascade ${c}: ${meas} vs ${v[c]}`); });
  }
});

gpuTest('a new wind keeps the phases and changes the heights; the fold stays near 1 on a calm sea', async () => {
  const ww = createWindWaves(gpu.renderer, { wind: 4, fetch: 5000, seed: 9, size: 128 });
  ww.step(10);
  const calm = await ww.readback();
  let lo = Infinity; for (const v of calm.fields[0].fold) lo = Math.min(lo, v);
  assert.ok(lo > 0.5, `calm: the surface never folds (${lo})`);
  const before = ww.modes.h0.slice(), e = before.findIndex((v, i) => i % 4 === 0 && Math.abs(v) > 0) / 4;
  ww.setWind(12);
  const after = ww.modes.h0;
  assert.ok(Math.abs(Math.atan2(after[e * 4 + 1], after[e * 4]) - Math.atan2(before[e * 4 + 1], before[e * 4])) < 1e-5, 'same phase');
  assert.ok(Math.hypot(after[e * 4], after[e * 4 + 1]) > Math.hypot(before[e * 4], before[e * 4 + 1]), 'a higher sea');
  ww.step(10);
  const rough = await ww.readback();
  let sd = 0; for (const v of rough.fields[0].dy) sd += v * v;
  let sd0 = 0; for (const v of calm.fields[0].dy) sd0 += v * v;
  assert.ok(sd > sd0);
});
