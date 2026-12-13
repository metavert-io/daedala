// Rivers and lakes (src/nodes/water.js): the ripple tile repeats without a seam and its normals are normals; the flow's
// cross-fade always sums to one and hides each copy's restart; the ripples travel downstream with the water; and the
// surface keeps the same contrast through the cycle (it does not pulse).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { Fn, instancedArray, instanceIndex, vec2, vec4, uniform } from 'three/tsl';
import { getGpu, closeGpu } from '../../src/host/gpu.js';
import { rippleTexture, flowNormal, flowBlendJS } from '../../src/nodes/water.js';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

test('the ripple tile repeats without a seam; its normals are unit and point up on average', () => {
  const S = 128, t = rippleTexture({ size: S, seed: 3 }), d = t.image.data;
  const n = j => { const x = d[j * 4] / 255 * 2 - 1, z = d[j * 4 + 1] / 255 * 2 - 1, y = d[j * 4 + 2] / 255; return [x, y, z]; };
  let mx = 0, mz = 0, inner = 0, wrap = 0;
  for (let j = 0; j < S * S; j++) { const [x, y, z] = n(j); const l = Math.hypot(x, y, z); assert.ok(Math.abs(l - 1) < 0.03, `unit normal (${l.toFixed(3)})`); mx += x; mz += z; }
  assert.ok(Math.abs(mx / (S * S)) < 0.02 && Math.abs(mz / (S * S)) < 0.02, 'level on average');
  for (let y = 0; y < S; y++) { inner += Math.abs(d[(y * S + 64) * 4 + 3] - d[(y * S + 63) * 4 + 3]); wrap += Math.abs(d[(y * S) * 4 + 3] - d[(y * S + S - 1) * 4 + 3]); }
  assert.ok(wrap < inner * 1.5 + 2, `no seam at the wrap (${wrap} vs ${inner} inside)`);
  assert.deepEqual(Array.from(rippleTexture({ size: S, seed: 3 }).image.data), Array.from(d), 'the same tile every time');
});

test('the cross-fade sums to one and hides each restart', () => {
  for (let i = 0; i < 400; i++) {
    const b = flowBlendJS(i * 0.013, 1.3, 0.21);
    assert.ok(Math.abs(b.w0 + b.w1 - 1) < 1e-9, 'weights sum to one');
    if (b.f0 < 0.02) assert.ok(b.w0 < 0.05, 'the first copy restarts while it is faded out');
    if (b.f1 < 0.02) assert.ok(b.w1 < 0.05, 'the second copy restarts while it is faded out');
  }
});

async function sampleNormals(tex, pts, flow, time) {
  const n = pts.length / 4, at = instancedArray(Float32Array.from(pts), 'vec4'), out = instancedArray(n, 'vec4'), T = uniform(time);
  gpu.renderer.compute(Fn(() => { const q = at.element(instanceIndex), f = flowNormal({ tex, pos: q.xy, flow: vec2(flow[0], flow[1]), time: T, level: 0 }); out.element(instanceIndex).assign(vec4(f.normal, f.height)); })().compute(n));
  return new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value));
}
const corr = (x, y) => { const mx = x.reduce((s, v) => s + v, 0) / x.length, my = y.reduce((s, v) => s + v, 0) / y.length; let sxy = 0, sx = 0, sy = 0; for (let i = 0; i < x.length; i++) { sxy += (x[i] - mx) * (y[i] - my); sx += (x[i] - mx) ** 2; sy += (y[i] - my) ** 2; } return sxy / Math.sqrt(sx * sy); };

gpuTest('the ripples travel downstream with the water, and keep their contrast through the cycle', async () => {
  const tex = rippleTexture({ size: 256, seed: 5 }), flow = [1.2, 0.5], dt = 0.08;
  const base = [], down = [], up = [];
  for (let k = 0; k < 64; k++) for (let i = 0; i < 64; i++) { const x = i * 0.37 + 3, z = k * 0.41 - 2; base.push(x, z, 0, 0); down.push(x + flow[0] * dt, z + flow[1] * dt, 0, 0); up.push(x - flow[0] * dt, z - flow[1] * dt, 0, 0); }
  const t0 = 5.3, a = await sampleNormals(tex, base, flow, t0), b = await sampleNormals(tex, down, flow, t0 + dt), c = await sampleNormals(tex, up, flow, t0 + dt);
  const nx = r => Array.from({ length: r.length / 4 }, (_, i) => r[i * 4]);
  const cd = corr(nx(a), nx(b)), cu = corr(nx(a), nx(c));
  assert.ok(cd > 0.75, `a point's ripples are found downstream a moment later (${cd.toFixed(3)})`);
  assert.ok(cd > cu + 0.25, `downstream, not upstream (${cd.toFixed(3)} vs ${cu.toFixed(3)})`);
  // contrast: the spread of the normals' tilt over the river, through a whole cycle
  const spreads = [];
  for (let s = 0; s < 16; s++) { const r = await sampleNormals(tex, base, flow, 11 + s * 0.15), v = nx(r), m = v.reduce((p, q) => p + q, 0) / v.length; spreads.push(Math.sqrt(v.reduce((p, q) => p + (q - m) ** 2, 0) / v.length)); }
  const ratio = Math.max(...spreads) / Math.min(...spreads);
  assert.ok(ratio < 1.2, `the surface does not pulse: its contrast varies by ${((ratio - 1) * 100).toFixed(1)} % through the cycle`);
});

test("a river's water (daedala/solvers/medium's 'river'): olive green and brown, and you see a metre or so into it", async () => {
  const { createMedium } = await import('../../src/solvers/medium.js');
  const m = createMedium({ type: 'river' }), b1 = m.cpu.beam(1), b3 = m.cpu.beam(3), body = m.cpu.body(2);
  assert.ok(b1[1] > 0.25 && b1[1] < 0.7, `a metre down, green light gets through: ${b1[1].toFixed(3)}`);
  assert.ok(b3[1] < 0.15, `three metres down, little does: ${b3[1].toFixed(3)}`);
  assert.ok(b1[2] < b1[1] * 0.7, `blue goes first (dissolved matter): ${b1.map(v => v.toFixed(2))}`);
  assert.ok(body[1] > body[0] && body[0] > body[2] * 3, `its own colour olive: ${body.map(v => v.toFixed(2))}`);
});
