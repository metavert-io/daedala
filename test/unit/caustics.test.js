// caustics: the page's node and the op's checks.
// - node(p) is even light at the surface, averages to 1 over the tile at depth, and follows the slices between them.
// - With dispersion the colours part a little past the focus; without it they are the same.
// - The op refuses depths that are not below the surface and a surface layer that is not there.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook, getGpu, closeGpu } from '../../src/index.js';
import { createCaustics } from '../../src/solvers/caustics.js';
import { rejectsWith, tempDir } from './helpers.js';
import { Fn, instancedArray, instanceIndex, vec4, float, sin } from 'three/tsl';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

gpuTest('node(p): even at the surface, 1 on average at depth; colours part with dispersion', async () => {
  const ripple = xz => sin(xz.x.mul(2 * Math.PI / 1.6)).mul(0.03).add(sin(xz.y.mul(2 * Math.PI / 2)).mul(0.02));
  const c = createCaustics(gpu.renderer, { height: ripple, tile: 16, res: 128, depths: [2, 5, 9], dispersion: 0.01 });
  c.update(); c.update();   // (the second scaled by the first's mean)
  const N = 64 * 64, out = instancedArray(N * 3, 'vec4');
  const pass = Fn(() => {
    const i = float(instanceIndex), x = i.mod(64).add(0.5).div(64).mul(16), z = i.div(64).floor().add(0.5).div(64).mul(16);
    out.element(instanceIndex).assign(vec4(c.node(vec4(x, 0.5, z, 0).xyz), 0));
    out.element(instanceIndex.add(N)).assign(vec4(c.node(vec4(x, -5, z, 0).xyz), 0));
    out.element(instanceIndex.add(2 * N)).assign(vec4(c.node(vec4(x, -9, z, 0).xyz), 0));
  })().compute(N);
  gpu.renderer.compute(pass);
  const r = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value));
  let top = 0, mean5 = 0, rb = 0;
  for (let i = 0; i < N; i++) { top = Math.max(top, Math.abs(r[i * 4 + 1] - 1)); mean5 += r[(N + i) * 4 + 1] / N; rb = Math.max(rb, Math.abs(r[(2 * N + i) * 4] - r[(2 * N + i) * 4 + 2])); }
  assert.ok(top < 1e-3, `above the water: ${top} off 1`);
  assert.ok(Math.abs(mean5 - 1) < 0.02, `mean at 5 m ${mean5}`);
  assert.ok(rb > 0.05, `red and blue part at 9 m: ${rb}`);
  const one = createCaustics(gpu.renderer, { height: ripple, tile: 16, res: 64, depths: [9], dispersion: 0 });
  one.update(); const s = (await one.readback()).slices[0];
  for (let i = 0; i < s.length; i += 3) assert.equal(s[i], s[i + 2]);
});

test('the op refuses depths above the surface and a missing surface layer', async () => {
  const run = build => cook(graph('t', build), { cacheDir: tempDir() });
  await rejectsWith('setting_range', () => run(g => g.caustics('c', { depths: [0, 2] })));
  await rejectsWith('missing_layer', () => run(g => g.caustics('c', g.heightfield('h', { size: [2, 2], dx: 0.5 }), { surface: 'eta' })));
});
