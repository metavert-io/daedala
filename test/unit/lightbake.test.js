// The light baker against closed forms: a rectangle's form factor, a room whose every wall glows, an integrating sphere.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu, closeGpu } from '../../src/index.js';
import { createLightBaker, panel } from '../../src/solvers/lightbake.js';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);
const near = (a, b, share, what) => assert.ok(Math.abs(a / b - 1) < share, `${what}: ${a}, should be ${b}`);

gpuTest('straight light from a square panel is its form factor (one with a single leaf for a tree)', async () => {
  const floor = new Float32Array([-9, 0, -9, -9, 0, 9, 9, 0, 9, -9, 0, -9, 9, 0, 9, 9, 0, -9]), light = { corner: [-1, 2, -1], u: [2, 0, 0], v: [0, 0, 2], radiance: [100, 50, 10], group: 'lamp' };
  assert.deepEqual(panel(light).normal, [0, -1, 0]); assert.equal(panel(light).area, 4);
  const b = createLightBaker(gpu, { positions: floor, albedo: [[0, 0, 0]], lights: [light] }), r = await b.bake({ points: [0, 0, 0, 3, 0, 1], normals: [0, 1, 0, 0, 1, 0], samples: 4096, bounces: 0, breathe: 0 }); b.dispose();
  const F = (a, c, h) => { const X = a / h, Y = c / h, p = Math.sqrt(1 + X * X), q = Math.sqrt(1 + Y * Y); return (X / p * Math.atan(Y / p) + Y / q * Math.atan(X / q)) / (2 * Math.PI); };
  near(r.light.lamp[0], 100 * Math.PI * 4 * F(1, 1, 2), 0.005, 'below its middle'); near(r.light.lamp[1], 50 * Math.PI * 4 * F(1, 1, 2), 0.005, 'its green'); near(r.light.lamp[3], 100 * Math.PI * (F(4, 2, 2) - F(2, 2, 2)), 0.01, 'off to one side');
});

gpuTest('a focused panel is as bright straight ahead, and falls as the cosine to its power aside', async () => {
  const floor = new Float32Array([-9, -1, -9, -9, -1, 9, 9, -1, 9, -9, -1, -9, 9, -1, 9, 9, -1, -9]), lamp = focus => ({ corner: [-0.01, 2, -0.01], u: [0.02, 0, 0], v: [0, 0, 0.02], radiance: [1000, 1000, 1000], group: 'lamp', focus });
  const at = [0, 0.4, 0.9, 1.6], points = at.flatMap(x => [x, 0, 0]), normals = at.flatMap(() => [0, 1, 0]), bake = async f => { const b = createLightBaker(gpu, { positions: floor, albedo: [[0, 0, 0]], lights: [lamp(f)] }), r = await b.bake({ points, normals, samples: 1024, bounces: 1, breathe: 0 }); b.dispose(); return r.light.lamp; };
  const even = await bake(undefined), narrow = await bake(12); at.forEach((x, i) => near(narrow[3 * i] / even[3 * i], (2 / Math.hypot(2, x)) ** 12, 0.01, `${x} m aside`));
});

gpuTest('bounced light in an integrating sphere is even: flux / area x (a + a^2 + ...)', async () => {
  const P = [], N = 64, at = (i, j) => { const a = Math.PI * i / N, c = Math.PI * j / N; return [Math.sin(a) * Math.cos(c), Math.cos(a), Math.sin(a) * Math.sin(c)]; };
  for (let i = 0; i < N; i++) for (let j = 0; j < 2 * N; j++) { const a = at(i, j), b = at(i + 1, j), c = at(i + 1, j + 1), d = at(i, j + 1); P.push(...a, ...c, ...b, ...a, ...d, ...c); }
  const w = 0.05, flux = 2 * Math.PI * 1000 * w * w, b = createLightBaker(gpu, { positions: new Float32Array(P), albedo: [[0.8, 0.5, 0.2]], lights: [{ corner: [-w / 2, 0, -w / 2], u: [w, 0, 0], v: [0, 0, w], radiance: [1000, 1000, 1000], group: 'g', twoSided: true }] });
  // (in the panel's own plane no light comes straight from it)
  const r = await b.bake({ points: [0.9985, 0, 0], normals: [-1, 0, 0], samples: 16384, bounces: 3, breathe: 0 }); b.dispose();
  [0.8, 0.5, 0.2].forEach((a, k) => near(r.light.g[k], flux / (4 * Math.PI) * (a + a * a + a ** 3), 0.015, `albedo ${a}`));
});

gpuTest('each group keeps its own light, and a buried point says so', async () => {
  const floor = new Float32Array([-9, 0, -9, -9, 0, 9, 9, 0, 9, -9, 0, -9, 9, 0, 9, 9, 0, -9]), lamp = (x, group) => ({ corner: [x, 2, 0], u: [1, 0, 0], v: [0, 0, 1], radiance: [10, 10, 10], group });
  const b = createLightBaker(gpu, { positions: floor, albedo: [[0.5, 0.5, 0.5]], lights: [lamp(-3, 'left'), lamp(2, 'right')], groups: ['left', 'right'] });
  const r = await b.bake({ points: [-2.5, 0, 0.5, 0, -0.01, 0], normals: [0, 1, 0, 0, 1, 0], samples: 512, bounces: 1, breathe: 0 }); b.dispose();
  assert.ok(r.light.left[0] > 5 * r.light.right[0]); assert.ok(r.covered[0] === 0 && r.covered[1] > 0.4, `${r.covered}`);
  assert.throws(() => createLightBaker(gpu, { positions: floor, albedo: [[0, 0, 0]], lights: [lamp(0, 'a')], groups: ['b'] }), /not in groups/);
});
