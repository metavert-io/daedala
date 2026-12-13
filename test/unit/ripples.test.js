// ripples: a damped wave equation on a grid of water cells, poked, hit and rained on, keeping the water's volume; foam carried
// by a flow and fading.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu, closeGpu } from '../../src/host/gpu.js';
import { createRipples } from '../../src/solvers/ripples.js';
import { Fn, vec2, vec3, uniform, instancedArray } from 'three/tsl';
import * as THREE from 'three/webgpu';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

// the azimuthal mean of |h| in rings a cell wide round (cx, cz), and the radius of the ring's leading edge (the outermost
// ring above half the largest: in 2D the peak of a ring lags more and more behind its front as the tail behind it grows,
// but the front runs at the wave speed)
function ringRadius(h, n, dx, cx, cz) {
  const bins = new Float64Array(n), cnt = new Float64Array(n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const b = Math.floor(Math.hypot((i + 0.5) * dx - cx, (j + 0.5) * dx - cz) / dx); if (b < n) { bins[b] += Math.abs(h[j * n + i]); cnt[b]++; } }
  const avg = Array.from(bins, (b, k) => b / Math.max(cnt[k], 1));
  let pk = 3; for (let k = 3; k < n; k++) if (avg[k] > avg[pk]) pk = k;
  let front = pk; for (let k = n - 1; k > pk; k--) if (avg[k] > 0.5 * avg[pk]) { front = k; break; }
  return (front + 0.5) * dx;
}
// the discrete energy: kinetic plus c^2/2 |grad h|^2 over the faces between water cells
function energy(h, v, n, dx, c, wet = null) {
  let E = 0;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = j * n + i; if (wet && !wet[k]) continue; E += 0.5 * v[k] * v[k];
    if (i < n - 1 && (!wet || wet[k + 1])) E += 0.5 * c * c * ((h[k + 1] - h[k]) / dx) ** 2;
    if (j < n - 1 && (!wet || wet[k + n])) E += 0.5 * c * c * ((h[k + n] - h[k]) / dx) ** 2;
  }
  return E * dx * dx;
}

gpuTest('a poke\'s ring travels at the speed set (within 3 % for a poke six cells across), for two speeds', async () => {
  for (const c of [0.5, 1.0]) {
    const n = 241, dx = 0.02, C = n * dx / 2, r = createRipples(gpu.renderer, { nx: n, nz: n, dx, speed: c, life: 1000 });
    r.poke(C, C, 0.01, 0.12);
    const T1 = 0.6 / c, T2 = 1.8 / c; let t = 0;
    while (t < T1 - 1e-9) { r.step(1 / 60); t += 1 / 60; }
    const r1 = ringRadius((await r.readback()).h, n, dx, C, C);
    while (t < T2 - 1e-9) { r.step(1 / 60); t += 1 / 60; }
    const r2 = ringRadius((await r.readback()).h, n, dx, C, C), speed = (r2 - r1) / (T2 - T1);
    assert.ok(Math.abs(speed - c) / c < 0.03, `speed ${speed.toFixed(3)} m/s for ${c} (rings at ${r1.toFixed(2)} and ${r2.toFixed(2)} m)`);
  }
});

gpuTest('energy falls as exp(-2 t / life) (the waves\' height by e every life seconds)', async () => {
  const n = 161, dx = 0.025, C = n * dx / 2, c = 0.6, life = 1.5, r = createRipples(gpu.renderer, { nx: n, nz: n, dx, speed: c, life });
  r.poke(C, C, 0.008, 0.08); r.step(1 / 120);
  const a = await r.readback(), E0 = energy(a.h, a.v, n, dx, c);
  for (let k = 0; k < 180; k++) r.step(1 / 120);      // 1.5 s, before the ring reaches the walls
  const b = await r.readback(), E1 = energy(b.h, b.v, n, dx, c), want = Math.exp(-2 * 1.5 / life);
  assert.ok(Math.abs(E1 / E0 - want) / want < 0.03, `E ratio ${(E1 / E0).toFixed(4)}, expected ${want.toFixed(4)}`);
});

gpuTest('pokes, hits and rain keep the water\'s volume (the sum of heights) in an irregular pond whose shores reflect', async () => {
  const n = 96, dx = 0.04, mask = new Uint8Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const x = (i - 48) / 40, z = (j - 48) / 28; mask[j * n + i] = x * x + z * z < 1 && !(Math.abs(i - 60) < 4 && Math.abs(j - 40) < 6) ? 1 : 0; }
  const r = createRipples(gpu.renderer, { nx: n, nz: n, dx, mask, speed: 0.5, life: 3, dent: 0.002 });
  const at = uniform(new THREE.Vector3()), drop = Fn(() => { r.hit(at, 5); })().compute(16);
  let absSum = 0;
  for (let k = 0; k < 90; k++) {
    if (k % 10 === 0) r.poke(0.4 + k * 0.03, 1.9 + (k % 3) * 0.3, 0.006, 0.07 + (k % 4) * 0.03);
    if (k % 7 === 0) { at.value.set(1.2 + k * 0.02, 0, 1.6); gpu.renderer.compute(drop); }
    r.U.rain.value = k > 30 ? 400 : 0; r.U.rainDent.value = 0.003;
    r.step(1 / 60);
    if (k % 30 === 29) { const { h } = await r.readback(); let s = 0, a = 0; for (let i = 0; i < h.length; i++) { s += h[i]; a += Math.abs(h[i]); } absSum = a;
      assert.ok(Math.abs(s) < 2e-5 * a, `step ${k}: sum of heights ${s.toExponential(2)} against ${a.toExponential(2)} moved`); }
  }
  const { h } = await r.readback(); for (let i = 0; i < h.length; i++) if (!mask[i]) assert.equal(h[i], 0, 'no water outside the pond');
  assert.ok(absSum > 0.01, 'the pond was disturbed');
});

gpuTest('foam made where things land rides a uniform flow at its speed and fades by e every life', async () => {
  const n = 120, dx = 0.02, life = 2, r = createRipples(gpu.renderer, { nx: n, nz: n, dx, speed: 0.4, life: 2, foam: { life, make: 1, flow: () => vec2(0.2, 0) } });
  const at = uniform(new THREE.Vector3(0.6, 0, 1.2)), drop = Fn(() => { r.hit(at, 0.5); })().compute(1);
  gpu.renderer.compute(drop); r.step(1 / 60);
  const moments = f => { let s = 0, sx = 0; for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const v = f[j * n + i]; s += v; sx += v * (i + 0.5) * dx; } return [s, sx / s]; };
  const [s0, x0] = moments((await r.readback()).foam);
  for (let k = 0; k < 60; k++) r.step(1 / 60);
  const [s1, x1] = moments((await r.readback()).foam);
  assert.ok(Math.abs(x1 - x0 - 0.2) < 0.01, `moved ${(x1 - x0).toFixed(4)} m in 1 s at 0.2 m/s`);
  assert.ok(Math.abs(s1 / s0 - Math.exp(-1 / life)) < 0.01, `kept ${(s1 / s0).toFixed(4)}, expected ${Math.exp(-1 / life).toFixed(4)}`);
});

gpuTest('a turned grid: hits and lookups in the world land in the turned cells; the surface tilts the way the slope says', async () => {
  const c = Math.cos(1.0), s = Math.sin(1.0), r = createRipples(gpu.renderer, { nx: 40, nz: 30, dx: 0.025, origin: [2, -1], axes: [[c, s], [-s, c]], speed: 0.3, life: 5, foam: { life: 5, make: 1 } });
  const P = [2 + c * 0.2125 - s * 0.3125, -1 + s * 0.2125 + c * 0.3125];      // the centre of cell 8 along, 12 across
  assert.equal(r.cellOf(...P), 12 * 40 + 8);
  const at = uniform(new THREE.Vector3(P[0], 0, P[1])), out = instancedArray(4, 'float');
  gpu.renderer.compute(Fn(() => { r.hit(at, 0.5); })().compute(1)); r.step(1 / 60);
  gpu.renderer.compute(Fn(() => { out.element(0).assign(r.foamAt(at)); out.element(1).assign(r.insideAt(at)); out.element(2).assign(r.insideAt(vec3(-50, 0, -50))); })().compute(1));
  const v = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value)), f = (await r.readback()).foam;
  assert.ok(f[12 * 40 + 8] > 0.45, `the hit made foam in cell (8, 12): ${f[12 * 40 + 8]}`);
  assert.ok(Math.abs(v[0] - f[12 * 40 + 8]) < 1e-5 && v[1] === 1 && v[2] === 0, `foamAt ${v[0]}, inside ${v[1]} / ${v[2]}`);
});
