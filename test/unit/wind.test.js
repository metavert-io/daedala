// wind (src/solvers/wind.js): the free wind over flat ground, the multigrid's convergence, the lee model, and the CPU twin of
// the gusts against the GPU's.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu, closeGpu } from '../../src/host/gpu.js';
import { createWind, shelterSx, gustPhases } from '../../src/solvers/wind.js';
import { Fn, instancedArray, instanceIndex, vec3, vec4, float } from 'three/tsl';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

const flat = (nx, nz, h = 0) => new Float32Array(nx * nz).fill(h);

gpuTest('over flat ground the wind is the free wind, in any direction', async () => {
  const w = createWind(gpu.renderer, { nx: 16, ny: 16, nz: 16, dx: 10, origin: [-80, -5, -80], ground: flat(16, 16), profile: { depth: 0 }, cycles: 4 });
  for (const toward of [0, 90, 210]) {
    w.solve({ toward });
    const s = await w.readback(), v = w.sampleMean(s, 3, 60, -7), a = toward * Math.PI / 180;
    assert.ok(Math.abs(v[0] - Math.cos(a)) < 1e-3 && Math.abs(v[2] - Math.sin(a)) < 1e-3 && Math.abs(v[1]) < 1e-3, `toward ${toward}: ${v}`);
  }
});

gpuTest('a log profile under the boundary layer, the free wind above it', async () => {
  const w = createWind(gpu.renderer, { nx: 8, ny: 64, nz: 8, dx: 10, dy: 5, origin: [-40, 0, -40], ground: flat(8, 8), profile: { z0: 0.01, depth: 200 }, cycles: 2 });
  w.solve({ toward: 0 });
  const s = await w.readback(), at = z => w.sampleMean(s, 0, z, 0)[0];
  const law = z => Math.log(z / 0.01 + 1) / Math.log(200 / 0.01 + 1);
  for (const z of [12.5, 52.5, 102.5]) assert.ok(Math.abs(at(z) - law(z)) < 0.02, `at ${z} m: ${at(z)} vs ${law(z)}`);
  assert.ok(Math.abs(at(282.5) - 1) < 1e-3);
});

gpuTest('the multigrid drives the divergence down cycle by cycle over a 3D hill', async () => {
  const nx = 64, nz = 64, ground = new Float32Array(nx * nz);
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) { const x = (i - 31.5) * 10, z = (k - 31.5) * 10; ground[k * nx + i] = 120 * Math.exp(-(x * x + z * z) / (2 * 90 * 90)); }
  const div = [];
  for (const cycles of [2, 8]) {
    const w = createWind(gpu.renderer, { nx, ny: 48, nz, dx: 10, dy: 5, origin: [-320, -5, -320], ground, profile: { depth: 0 }, separate: 90, cycles });
    w.solve({ toward: 30 });
    div.push((await w.residualCheck()).maxDiv);
  }
  assert.ok(div[1] < div[0] / 20, `divergence ${div}`);
  assert.ok(div[1] < 2e-3, `after 8 cycles ${div[1]}`);
});

test("Winstral's Sx: sheltered behind a wall, exposed on its windward side", () => {
  const nx = 40, nz = 4, h = new Float32Array(nx * nz);
  for (let k = 0; k < nz; k++) for (let i = 18; i < 20; i++) h[k * nx + i] = 10;   // a 10 m wall across x = 180..200
  const sx = shelterSx(h, nx, nz, 10, 0, 0, 0, 100);
  assert.ok(Math.abs(sx[1 * nx + 22] - Math.atan(10 / 30) * 180 / Math.PI) < 0.5, `in the lee (10 m up, 30 m away) ${sx[1 * nx + 22]}`);
  assert.ok(sx[1 * nx + 10] <= 0, `upwind ${sx[1 * nx + 10]}`);
});

gpuTest('the gusts on the CPU are the GPU\'s', async () => {
  const w = createWind(gpu.renderer, { nx: 16, ny: 16, nz: 16, dx: 10, origin: [-80, -5, -80], ground: flat(16, 16), profile: { depth: 0 }, cycles: 2, gust: { intensity: 0.4, scale: 60 }, speed: 12 });
  w.solve({ toward: 40 });
  w.setSnapshot(await w.readback());
  const pts = [[0, 50, 0], [33, 40, -21], [-60, 70, 55]];
  for (const t of [0, 17.3, 5000.25]) {
    w.setTime(t);
    const out = instancedArray(pts.length, 'vec4'), P = instancedArray(Float32Array.from(pts.flatMap(p => [...p, 0])), 'vec4');
    gpu.renderer.compute(Fn(() => { out.element(instanceIndex).assign(vec4(w.windNode(P.element(instanceIndex).xyz), float(0))); })().compute(pts.length));
    const g = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value));
    pts.forEach((p, q) => {
      const c = w.windAt(p[0], p[1], p[2], t);
      for (let a = 0; a < 3; a++) assert.ok(Math.abs(c[a] - g[q * 4 + a]) < 0.02 * 12, `t ${t} point ${q} axis ${a}: cpu ${c[a]} gpu ${g[q * 4 + a]}`);
    });
  }
  // the phases stay bounded however late it is
  const ph = gustPhases(40, 12, 60, 1e7);
  for (let q = 0; q < 3; q++) assert.ok(ph[q * 3 + 2] >= 0 && ph[q * 3 + 2] < 2 * Math.PI);
  void vec3;
});
