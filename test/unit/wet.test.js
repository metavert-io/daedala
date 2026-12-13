// wet: wetness on the GPU over a box or a height field: touched from compute passes, creeping, drying, held under water,
// freezing in the cold.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu, closeGpu } from '../../src/host/gpu.js';
import { createWet } from '../../src/solvers/wet.js';
import { Fn, float, vec3, instanceIndex, instancedArray, hash, uniform } from 'three/tsl';
import * as THREE from 'three/webgpu';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

// a compute pass touching one world point (set before each run) by an amount
function toucher(wet, amount = 1) {
  const at = uniform(new THREE.Vector3()), pass = Fn(() => { wet.touch(at, amount); })().compute(1);
  return (x, y, z) => { at.value.set(x, y, z); gpu.renderer.compute(pass); };
}
const near = (a, b, eps, what) => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} vs ${b}`);

gpuTest('a touched cell dries by e every `dry` seconds', async () => {
  const wet = createWet(gpu.renderer, { dims: [8, 8, 8], dx: 0.1, dry: 2 });
  const t = toucher(wet); t(0.45, 0.45, 0.45);
  for (let k = 0; k < 40; k++) wet.step(0.05);
  const r = await wet.readback(), w = r.at(0.45, 0.45, 0.45);
  near(w, Math.exp(-1), 1e-4, 'after 2 s');
  assert.equal(r.at(0.25, 0.45, 0.45), 0, 'no creep with reach 0');
  for (let k = 0; k < 40; k++) wet.step(0.05);
  near((await wet.readback()).at(0.45, 0.45, 0.45), Math.exp(-2), 1e-4, 'after 4 s');
});

gpuTest('wetness creeps a cell a step, falling by e every `reach` metres, and stays within 0..1', async () => {
  const wet = createWet(gpu.renderer, { dims: [9, 9, 9], dx: 0.1, dry: Infinity, reach: 0.1 });
  const t = toucher(wet, 3); t(0.45, 0.45, 0.45);       // (touched three times over: still no wetter than 1)
  wet.step(0.02); wet.step(0.02); wet.step(0.02);     // (the first step takes the touch up; then one cell a step)
  const r = await wet.readback(), k = Math.exp(-1);
  near(r.at(0.45, 0.45, 0.45), 1, 1e-6, 'the touched cell');
  near(r.at(0.55, 0.45, 0.45), k, 1e-5, 'one cell east');
  near(r.at(0.45, 0.35, 0.45), k, 1e-5, 'one cell down');
  near(r.at(0.65, 0.45, 0.45), k * k, 1e-5, 'two cells east');
  near(r.at(0.55, 0.55, 0.45), k * k, 1e-5, 'one east, one up (two steps round)');
  assert.equal(r.at(0.75, 0.45, 0.45), 0, 'three cells away: not reached yet');
  for (let s = 0; s < 30; s++) wet.step(0.02);
  const r2 = await wet.readback();
  let lo = Infinity, hi = -Infinity; for (const v of r2.wet) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  assert.ok(lo >= 0 && hi <= 1 + 1e-6, `range ${lo}..${hi}`);
  near(r2.at(0.85, 0.45, 0.45), k ** 4, 1e-5, 'the far side settles at k^distance');
});

gpuTest('cells under a water level stay wet; above it they dry', async () => {
  const levels = new Float32Array(8 * 8).fill(-1e9); for (let j = 0; j < 8; j++) for (let i = 0; i < 4; i++) levels[j * 8 + i] = 0.35;   // water over the western half
  const wet = createWet(gpu.renderer, { dims: [8, 8, 8], dx: 0.1, dry: 0.1, levels, margin: 0 });
  for (let k = 0; k < 30; k++) wet.step(0.05);
  const r = await wet.readback();
  for (const y of [0.05, 0.15, 0.25]) near(r.at(0.15, y, 0.5), 1, 0, `under the water at y ${y}`);
  for (const y of [0.35, 0.45, 0.75]) assert.ok(r.at(0.15, y, 0.5) < 1e-3, `above the water at y ${y}: ${r.at(0.15, y, 0.5)}`);
  assert.ok(r.at(0.65, 0.05, 0.5) < 1e-3, 'no water over the eastern half');
});

gpuTest('a box turned round the vertical: touches land in the turned cells, wetAt reads them back in TSL', async () => {
  const c = Math.cos(0.5), s = Math.sin(0.5), axes = [[c, 0, s], [-s, 0, c], [0, 1, 0]], origin = [1, 2, 3];
  const wet = createWet(gpu.renderer, { dims: [10, 6, 4], dx: 0.05, dry: Infinity, axes, origin });
  // the centre of cell (7, 2, 1) in the world
  const g = [7.5 * 0.05, 2.5 * 0.05, 1.5 * 0.05], P = [origin[0] + axes[0][0] * g[0] + axes[1][0] * g[1], origin[1] + g[2], origin[2] + axes[0][2] * g[0] + axes[1][2] * g[1]];
  assert.equal(wet.cellOf(...P), (1 * 6 + 2) * 10 + 7);
  toucher(wet)(...P); wet.step(0.01);
  const r = await wet.readback();
  near(r.wet[(1 * 6 + 2) * 10 + 7], 1, 1e-6, 'the turned cell'); assert.equal(r.wet.reduce((a, v) => a + v, 0), 1, 'only that cell');
  // wetAt at the cell's centre (trilinear: exactly the cell) and at a point far outside (0)
  const out = instancedArray(2, 'float'), q = uniform(new THREE.Vector3(...P));
  gpu.renderer.compute(Fn(() => { out.element(0).assign(wet.wetAt(q)); out.element(1).assign(wet.wetAt(vec3(50, 50, 50))); })().compute(1));
  const v = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value));
  assert.ok(v[0] > 0.95, `wetAt at the cell: ${v[0]} (8-bit texture)`); assert.equal(v[1], 0);
});

gpuTest('many touches from many threads at once give the same field every run (fixed-point atomics)', async () => {
  const run = async () => {
    const wet = createWet(gpu.renderer, { dims: [16, 16, 16], dx: 0.0625, dry: 3, reach: 0.05 });
    const seed = uniform(0);
    const pass = Fn(() => { const i = float(instanceIndex); wet.touch(vec3(hash(i.add(seed)), hash(i.add(seed).add(0.37)), hash(i.add(seed).add(0.71))), hash(i.add(9.1)).mul(0.07)); })().compute(20000);
    for (let k = 0; k < 12; k++) { seed.value = k * 17.3; gpu.renderer.compute(pass); wet.step(1 / 60); }
    return (await wet.readback()).wet;
  };
  const a = await run(), b = await run();
  assert.deepEqual(Array.from(a), Array.from(b));
  assert.ok(a.some(v => v > 0.3) && a.every(v => v >= 0 && v <= 1));
});

gpuTest('rime: wet cells freeze in the cold (1 - 1/e of the way in `freeze` seconds) and thaw by e every `melt` seconds in the warm', async () => {
  const levels = new Float32Array(4 * 4).fill(10);   // everything under water: always wet
  const wet = createWet(gpu.renderer, { dims: [4, 4, 4], dx: 0.1, levels, rime: { freeze: 2, melt: 3 } });
  wet.U.cold.value = 1;
  for (let k = 0; k < 40; k++) wet.step(0.05);
  near((await wet.readback()).ice[21], 1 - Math.exp(-1), 1e-4, 'frozen after 2 s');
  wet.U.cold.value = 0; const before = (await wet.readback()).ice[21];
  for (let k = 0; k < 60; k++) wet.step(0.05);
  near((await wet.readback()).ice[21], before * Math.exp(-1), 1e-4, 'thawed after 3 s');
});

gpuTest('a height field: touches by x and z, ground under the level held wet, rain wets the rest', async () => {
  const nx = 6, nz = 5, ground = new Float32Array(nx * nz).map((_, i) => (i % nx) * 0.1 - 0.25);   // sloping up to the east: x 0..0.5 m
  const wet = createWet(gpu.renderer, { dims: [nx, nz], dx: 0.1, origin: [0, 0], dry: 1, ground, level: () => float(0), margin: 0 });
  toucher(wet)(0.55, 99, 0.25); wet.step(0.01);
  let r = await wet.readback();
  for (let i = 0; i < nx; i++) near(r.wet[2 * nx + i], i <= 2 ? 1 : i === 5 ? Math.exp(-0.01) : 0, 1e-5, `column ${i}`);
  wet.U.rain.value = 0.5; for (let k = 0; k < 100; k++) wet.step(0.02);
  r = await wet.readback();
  const k0 = 0.5 * 0.02, d = Math.exp(-0.02), eq = k0 * d / (1 - (1 - k0) * d);    // the balance of rain and drying
  near(r.wet[1 * nx + 4], eq, 0.02, 'rain on the dry ground');
});
