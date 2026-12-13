// ocean: the sea's height follows JONSWAP's growth law and the surface samples to it; every wave obeys the dispersion
// relation and fits the tile; the water's orbital velocity is the surface's own motion; heightAt finds the surface above a
// point; the GPU's waves are the CPU's; the op's grid carries normals, velocity and whitecaps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook, getGpu } from '../../src/index.js';
import { createOcean, wavenumber, floatPose } from '../../src/solvers/ocean.js';
import { tempDir } from './helpers.js';

let gpuReason = null;
try { await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }

test('significant wave height: JONSWAP growth law, and four standard deviations of the sampled surface', () => {
  for (const [U, F] of [[5, 5000], [10, 20000], [18, 50000]]) {
    const sea = createOcean({ wind: U, fetch: F, seed: 2 }), law = 0.0016 * Math.sqrt(9.81 * F / (U * U)) * U * U / 9.81;
    assert.ok(Math.abs(sea.stats.Hs / law - 1) < 0.01, `U ${U}: Hs ${sea.stats.Hs} vs law ${law}`);
    let s = 0, s2 = 0; const n = 6000;
    for (let i = 0; i < n; i++) { const h = sea.displacement((i * 37.13) % 256, (i * 91.7) % 256, i * 0.731)[1]; s += h; s2 += h * h; }
    const sd = Math.sqrt(s2 / n - (s / n) ** 2);
    assert.ok(Math.abs(4 * sd / sea.stats.Hs - 1) < 0.1, `U ${U}: sampled ${4 * sd} vs ${sea.stats.Hs}`);
  }
  // swell adds its own height: total variance is the sum
  const a = createOcean({ wind: 8, seed: 5 }), b = createOcean({ wind: 8, seed: 5, swell: { height: 1, period: 11 } });
  assert.ok(Math.abs(b.stats.Hs ** 2 - a.stats.Hs ** 2 - 1) < 0.02);
});

test('every wave obeys w^2 = g k tanh(k d) and fits the tile', () => {
  for (const depth of [Infinity, 4]) {
    const sea = createOcean({ wind: 10, depth, tile: 128, seed: 7 });
    for (const v of sea.waves) {
      assert.ok(Math.abs(v.w * v.w - 9.81 * v.k * (Number.isFinite(depth) ? Math.tanh(v.k * depth) : 1)) < 1e-9 * v.w * v.w);
      for (const c of [v.kx, v.kz]) assert.ok(Math.abs(c * 128 / (2 * Math.PI) - Math.round(c * 128 / (2 * Math.PI))) < 1e-9);
    }
    // so the sea repeats every tile
    const p = sea.displacement(3.1, 7.7, 4.2), q = sea.displacement(3.1 + 128, 7.7 - 128, 4.2);
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(p[c] - q[c]) < 1e-6);
  }
  // long waves in shallow water travel at sqrt(g d): k -> w / sqrt(g d)
  assert.ok(Math.abs(wavenumber(0.05, 2) / (0.05 / Math.sqrt(9.81 * 2)) - 1) < 0.005);
});

test("the water's velocity at the surface is the surface's own motion", () => {
  const sea = createOcean({ wind: 12, seed: 4 }), dt = 1e-4;
  for (const [x, z, t] of [[1, 2, 3], [40, 7, 11], [100, 200, 0.5]]) {
    const a = sea.displacement(x, z, t - dt), b = sea.displacement(x, z, t + dt), p = sea.displacement(x, z, t);
    const v = sea.velocityAt(x + p[0], p[1], z + p[2], t);
    // up and down: the surface's own motion; along: the lean's motion is the orbit's scaled by lambda
    const rate = c => (b[c] - a[c]) / (2 * dt);
    assert.ok(Math.abs(rate(1) - v[1]) < 1e-3 + 1e-3 * Math.abs(v[1]), `vertical ${rate(1)} vs ${v[1]}`);
    for (const c of [0, 2]) assert.ok(Math.abs(rate(c) - sea.lambda * v[c]) < 1e-3 + 1e-3 * Math.abs(v[c]), `component ${c}: ${rate(c)} vs ${sea.lambda * v[c]}`);
  }
});

test('heightAt finds the surface above a point, though the crests lean', () => {
  const sea = createOcean({ wind: 14, seed: 9, choppiness: 0.9 });
  for (let i = 0; i < 50; i++) {
    const x0 = i * 5.3, z0 = i * 2.9, t = i * 0.37, [dx, dy, dz] = sea.displacement(x0, z0, t);
    assert.ok(Math.abs(sea.heightAt(x0 + dx, z0 + dz, t) - dy) < 0.01, `point ${i}`);
  }
});

test('the GPU waves are the CPU waves', { skip: gpuReason ?? false }, async () => {
  const { Fn, instancedArray, instanceIndex, vec4, float } = await import('three/tsl');
  const gpu = await getGpu(), sea = createOcean({ wind: 11, seed: 6, swell: { height: 0.6, period: 9, heading: 1 } }), pts = [[3, 4, 1.5], [70, -20, 9], [-5, 33, 30]];
  const at = instancedArray(Float32Array.from(pts.flatMap(p => [...p, 0])), 'vec4').toReadOnly(), out = instancedArray(pts.length * 2, 'vec4');
  gpu.renderer.compute(Fn(() => {
    const p = at.element(instanceIndex), d = sea.tsl.displacement(p.xy, p.z), h = sea.tsl.height(p.xy, p.z);
    out.element(instanceIndex.mul(2)).assign(d); out.element(instanceIndex.mul(2).add(1)).assign(vec4(h, 0, 0, 0));
  })().compute(pts.length));
  const got = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value));
  pts.forEach(([x, z, t], q) => {
    const d = sea.displacement(x, z, t), J = sea.jacobian(x, z, t), h = sea.heightAt(x, z, t);
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(got[q * 8 + c] - d[c]) < 2e-3, `point ${q} component ${c}`);
    assert.ok(Math.abs(got[q * 8 + 3] - J) < 2e-3); assert.ok(Math.abs(got[q * 8 + 4] - h) < 5e-3, `height ${got[q * 8 + 4]} vs ${h}`);
  });
});

test('the op: a displaced grid with normals, velocity and whitecaps; stronger wind, higher sea', async () => {
  const run = s => cook(graph('t', g => g.ocean('sea', s)), { cacheDir: tempDir() }).then(r => r.values.get('sea'));
  const calm = await run({ size: [32, 32], dx: 1, wind: 4 }), gale = await run({ size: [32, 32], dx: 1, wind: 20 });
  assert.ok(gale.detail.ocean.Hs > calm.detail.ocean.Hs * 3);
  assert.equal(calm.pointCount, 33 * 33);
  const N = gale.points.data('N'); for (let i = 0; i < gale.pointCount; i++) assert.ok(N[i * 3 + 1] > 0.2);
  assert.ok(gale.points.data('foam').some(f => f > 0) || gale.points.data('fold').every(f => f > 0.6));
});

test('floatPose: a hull sits at the mean surface under it, tilted with the surface; long waves lift it, short ones average out', () => {
  // a flat sea at 0.4 m: no tilt
  const flat = floatPose(() => 0.4, 10, -5, 1.1, { length: 30, beam: 8 });
  assert.ok(Math.abs(flat.y - 0.4) < 1e-12 && Math.abs(flat.pitch) < 1e-12 && Math.abs(flat.roll) < 1e-12 && flat.residual < 1e-12);
  // a tilted plane: pitch and roll are its slopes along and across the heading (starboard down is +roll)
  const gx = 0.05, gz = -0.02, yaw = 0.5, plane = (x, z) => 0.3 + gx * x + gz * z;
  const p = floatPose(plane, 4, 7, yaw, { length: 40, beam: 10, samples: [7, 5] });
  const along = gx * Math.cos(yaw) + gz * Math.sin(yaw), across = -gx * Math.sin(yaw) + gz * Math.cos(yaw);
  assert.ok(Math.abs(p.y - plane(4, 7)) < 1e-9, `heave ${p.y}`);
  assert.ok(Math.abs(Math.tan(p.pitch) - along) < 1e-9 && Math.abs(Math.tan(-p.roll) - across) < 1e-9, `pitch ${p.pitch} roll ${p.roll}`);
  // one wave along the hull's heading: a long one (ten hulls) lifts it by nearly its whole height; a short one (a third of
  // the hull) hardly at all
  const L = 50, amp = 1, wave = lam => (x) => amp * Math.cos(2 * Math.PI * x / lam);
  const heave = lam => { let m = 0; for (let k = 0; k < 64; k++) { const x0 = lam * k / 64; m = Math.max(m, Math.abs(floatPose((x) => wave(lam)(x), x0, 0, 0, { length: L, beam: 12, samples: [15, 3] }).y)); } return m; };
  assert.ok(heave(10 * L) > 0.95 * amp, `long wave: ${heave(10 * L)}`);
  assert.ok(heave(L / 3) < 0.2 * amp, `short wave: ${heave(L / 3)}`);
  // on a real sea: a dinghy's waterline is the surface at its middle; a ship's averages over its length, and over time it
  // sits at the sea's mean level
  const sea = createOcean({ wind: 9, fetch: 30000, swell: { height: 1, period: 10 }, seed: 4 });
  let dmax = 0, mean = 0, n = 0;
  for (let i = 0; i < 200; i++) {
    const t = i * 0.37, x = (i * 13.7) % 200, z = (i * 29.3) % 200;
    dmax = Math.max(dmax, Math.abs(sea.floatPose(x, z, 0.3, t, { length: 0.4, beam: 0.2 }).y - sea.heightAt(x, z, t)));
    mean += sea.floatPose(x, z, 0.3, t, { length: 60, beam: 12 }).y; n++;
  }
  assert.ok(dmax < 0.03, `dinghy off the surface by ${dmax} m`);
  assert.ok(Math.abs(mean / n) < 0.1 * sea.stats.Hs, `a ship's mean level ${mean / n} (Hs ${sea.stats.Hs})`);
});
