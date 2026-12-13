// woodGrain (daedala/nodes/wood): wood grain by board, on the GPU.
// - The grain runs along the board: over a centimetre the wood changes several times more across the board than along it.
// - No two boards repeat: two seeds give patterns that hardly correlate; one seed gives the same picture every time.
// - Rings: latewood is a minority of the face, but present on every board; knots on some boards, not on all.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu, closeGpu } from '../../src/host/gpu.js';
import { woodGrain } from '../../src/nodes/wood.js';
import { Fn, instancedArray, instanceIndex, vec3, vec4 } from 'three/tsl';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

// (along, across, depth, seed) per sample -> (luminance, latewood, knot, 0)
async function sample(pts) {
  const n = pts.length / 4, at = instancedArray(Float32Array.from(pts), 'vec4'), out = instancedArray(n, 'vec4');
  const pass = Fn(() => { const q = at.element(instanceIndex), w = woodGrain({ along: q.x, across: q.y, depth: q.z, seed: q.w });
    out.element(instanceIndex).assign(vec4(w.color.dot(vec3(0.2126, 0.7152, 0.0722)), w.latewood, w.knot, 0)); })().compute(n);
  gpu.renderer.compute(pass);
  return new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value));
}
const grid = (seed, NA = 100, NC = 32, L = 1.0, W = 0.16) => { const p = []; for (let a = 0; a < NA; a++) for (let c = 0; c < NC; c++) p.push(a / NA * L, (c / (NC - 1) - 0.5) * W, 0, seed); return p; };

gpuTest('the grain runs along the board', async () => {
  let along = 0, across = 0, na = 0, nc = 0;
  for (const seed of [0.11, 0.37, 0.64, 0.9]) {
    const NA = 100, NC = 32, r = await sample(grid(seed, NA, NC, 1.0, 0.16)), L = (a, c) => r[(a * NC + c) * 4];
    // one centimetre each way: along (100 samples over 1 m) and across (32 over 16 cm: two samples)
    for (let a = 0; a + 1 < NA; a++) for (let c = 0; c + 2 < NC; c++) { along += Math.abs(L(a + 1, c) - L(a, c)); na++; across += Math.abs(L(a, c + 2) - L(a, c)) * 1.0; nc++; }
  }
  const ratio = (across / nc) / (along / na);
  assert.ok(ratio > 2.5, `a centimetre across changes the wood ${ratio.toFixed(2)} times as much as a centimetre along`);
});

gpuTest('no two boards repeat; one board is the same every time', async () => {
  const a = await sample(grid(0.13)), b = await sample(grid(0.71)), a2 = await sample(grid(0.13));
  const lum = r => Array.from({ length: r.length / 4 }, (_, i) => r[i * 4]);
  const corr = (x, y) => { const mx = x.reduce((s, v) => s + v, 0) / x.length, my = y.reduce((s, v) => s + v, 0) / y.length; let sxy = 0, sx = 0, sy = 0; for (let i = 0; i < x.length; i++) { sxy += (x[i] - mx) * (y[i] - my); sx += (x[i] - mx) ** 2; sy += (y[i] - my) ** 2; } return sxy / Math.sqrt(sx * sy); };
  const c = corr(lum(a), lum(b));
  assert.ok(Math.abs(c) < 0.35, `two boards correlate ${c.toFixed(3)}`);
  assert.deepEqual(Array.from(a), Array.from(a2));
});

gpuTest('rings on every board, knots on some', async () => {
  let knotted = 0;
  for (let k = 0; k < 24; k++) {
    const seed = (k + 0.5) / 24, r = await sample(grid(seed, 60, 16, 1.0, 0.16));
    let late = 0, knot = 0; for (let i = 0; i < r.length; i += 4) { late += r[i + 1] > 0.5 ? 1 : 0; knot = Math.max(knot, r[i + 2]); }
    const share = late / (r.length / 4);
    assert.ok(share > 0.03 && share < 0.6, `board ${k}: latewood on ${(share * 100).toFixed(1)}% of its face`);
    if (knot > 0.5) knotted++;
  }
  assert.ok(knotted >= 2 && knotted <= 18, `${knotted} of 24 boards have a knot in their first metre`);
});
