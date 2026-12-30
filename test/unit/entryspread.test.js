// The shaders' own entrySpread mixing (nodes/sdfwater.js), on the GPU, beside the plain rule.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu, closeGpu } from '../../src/host/gpu.js';

let gpu = null, reason = null;
try { gpu = await getGpu(); } catch (e) { reason = `no WebGPU here: ${e.message}`; }
after(closeGpu);
const unit = v => { const l = Math.hypot(...v); return v.map(x => x / l); };

test('entrySpread: four ways mixed at a rippled face, then what is left of them, as mixLevelsJS has it', { skip: reason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl'), { exitTable, exitLevelJS, mixLevelsJS, mixedExit } = await import('../../src/nodes/sdfwater.js'), { SEA_IOR: n } = await import('../../src/nodes/sea.js'), { renderer } = gpu;
  let s = 5; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647 - 0.5, V = 0.0193, M = 40;
  const cases = Array.from({ length: M }, () => { const N = unit([rnd(), rnd(), rnd()]), d = unit(N.map(x => x + 0.8 * rnd())); return { N, ways: Array.from({ length: 4 }, () => ({ d: unit(d.map(x => x + 0.12 * rnd())), w: 0.6 + rnd() })) }; });
  const arr = f => TSL.uniformArray(cases.map(c => new THREE.Vector4(...f(c))), 'vec4'), N = arr(c => [...c.N, 0]), W = [0, 1, 2, 3].map(k => arr(c => [...c.ways[k].d, c.ways[k].w])), out = TSL.instancedArray(M * 2, 'vec4'), at = exitTable(V, n, true);
  await renderer.computeAsync(TSL.Fn(() => {
    const i = TSL.instanceIndex, w = W.map(a => TSL.vec4(a.element(i)).toVar()), e = mixedExit(w, at, N.element(i).xyz, true);
    out.element(i.mul(2)).assign(e.level); out.element(i.mul(2).add(1)).assign(TSL.vec4(e.T, w[0].w.add(w[1].w).add(w[2].w).add(w[3].w), 0, 0));
  })().compute(M));
  const got = new Float32Array(await renderer.getArrayBufferAsync(out.value));
  cases.forEach((c, i) => {
    const all = c.ways.reduce((a, w) => a + w.w, 0), mix = mixLevelsJS(c.ways.map(({ d, w }) => { const e = exitLevelJS(d, c.N, V, n); return { T: e.T * w, level: e.level }; })), T = mix.T * 4 / all;
    assert.ok(Math.abs(got[i * 8 + 4] - T) < 0.01, `case ${i}: lets out ${got[i * 8 + 4]}, ${T}`); assert.ok(Math.abs(got[i * 8 + 5] - all * (1 - T)) < 0.02 * all, `case ${i}: what is left`);
    if (T > 0.05) { assert.ok(Math.abs(got[i * 8] - mix.level[0]) < 0.01, `case ${i}: mean height ${got[i * 8]}, ${mix.level[0]}`); assert.ok(Math.abs(got[i * 8 + 1] / mix.level[1] - 1) < 0.05, `case ${i}: spread ${got[i * 8 + 1]}, ${mix.level[1]}`); }
  });
});
