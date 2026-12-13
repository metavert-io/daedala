// Ground materials (src/nodes/ground.js): a texture sampled through untiled() does not repeat at its tile, and keeps its
// contrast; heightBlend's weights sum to one, keep an absent layer absent and let the higher material show; the
// antialiased steps and square waves are box filters (their average is the share they cover); categorical grids give
// smooth shares that match the cells at their centres; the noise texture tiles, is centred and has four independent
// channels.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three/webgpu';
import { Fn, instancedArray, instanceIndex, vec2, vec4, float, int } from 'three/tsl';
import { getGpu, closeGpu } from '../../src/host/gpu.js';
import { untiled, untiledWith, heightBlend, aaStep, aaSquare, categoryWeights, noiseTexture, valueNoise, flattenImage } from '../../src/nodes/ground.js';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

// run fn(vec4 input) -> vec4 over the inputs on the GPU
async function run(inputs, fn) {
  const n = inputs.length / 4, at = instancedArray(Float32Array.from(inputs), 'vec4'), out = instancedArray(n, 'vec4');
  gpu.renderer.compute(Fn(() => { out.element(instanceIndex).assign(fn(at.element(instanceIndex))); })().compute(n));
  return new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value));
}
// a 64 x 64 texture of random greys: every texel its own, so a repeat is easy to find
function randomTexture(N = 64, seed = 3) {
  const d = new Uint8Array(N * N * 4); let s = seed >>> 0;
  const r = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  for (let i = 0; i < N * N; i++) { const v = Math.round(r() * 255); d[i * 4] = v; d[i * 4 + 1] = 255 - v; d[i * 4 + 2] = v; d[i * 4 + 3] = 255; }
  const t = new THREE.DataTexture(d, N, N, THREE.RGBAFormat, THREE.UnsignedByteType); t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.NearestFilter; t.minFilter = THREE.NearestFilter; t.generateMipmaps = false; t.needsUpdate = true; return t;
}
const corr = (x, y) => { const mx = x.reduce((s, v) => s + v, 0) / x.length, my = y.reduce((s, v) => s + v, 0) / y.length; let sxy = 0, sx = 0, sy = 0; for (let i = 0; i < x.length; i++) { sxy += (x[i] - mx) * (y[i] - my); sx += (x[i] - mx) ** 2; sy += (y[i] - my) ** 2; } return sxy / Math.sqrt(sx * sy); };
const variance = a => { const m = a.reduce((s, v) => s + v, 0) / a.length; return a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length; };

gpuTest('an untiled texture does not repeat at its tile, and keeps its contrast', async () => {
  const tex = randomTexture(), N = 64, pts = [], tiles = 12;
  // points over a stretch of tiles, each with its twin one tile further along x
  for (let k = 0; k < 40; k++) for (let i = 0; i < 400; i++) { const u = (i / 400) * tiles + 0.37, v = k * 0.31 + 0.11; pts.push(u, v, u + 1, v); }
  const g = 0;   // (compute: the top mip)
  const plainA = await run(pts, q => vec4(untiled(tex, q.xy, { level: g, cells: 1e-6 }).color.r, 0, 0, 0));
  const plainB = await run(pts, q => vec4(untiled(tex, q.zw, { level: g, cells: 1e-6 }).color.r, 0, 0, 0));
  const a = await run(pts, q => vec4(untiled(tex, q.xy, { level: g }).color.r, 0, 0, 0));
  const b = await run(pts, q => vec4(untiled(tex, q.zw, { level: g }).color.r, 0, 0, 0));
  const pick = r => Array.from({ length: r.length / 4 }, (_, i) => r[i * 4]);
  const cPlain = corr(pick(plainA), pick(plainB)), cUn = corr(pick(a), pick(b));
  assert.ok(cPlain > 0.99, `plain sampling repeats exactly (${cPlain.toFixed(3)})`);
  assert.ok(Math.abs(cUn) < 0.35, `untiled: a tile further on correlates ${cUn.toFixed(3)}`);
  const vRef = variance(Array.from({ length: N * N }, (_, i) => tex.image.data[i * 4] / 255)), vUn = variance(pick(a));
  assert.ok(vUn > 0.7 * vRef, `contrast kept: variance ${vUn.toFixed(4)} vs the texture's ${vRef.toFixed(4)}`);
  // the same picture every time; a second texture through the same taps lines up with the first
  const a2 = await run(pts, q => vec4(untiled(tex, q.xy, { level: g }).color.r, 0, 0, 0));
  assert.deepEqual(Array.from(a), Array.from(a2));
  const w = await run(pts, q => { const t = untiled(tex, q.xy, { level: g }); return vec4(t.color.r, untiledWith(tex, t).r, 0, 0); });
  for (let i = 0; i < w.length; i += 4) assert.ok(Math.abs(w[i] - w[i + 1]) < 1e-5, 'untiledWith follows the same offsets and blend');
});

gpuTest('heightBlend: weights sum to one, an absent layer stays absent, the higher material shows through', async () => {
  const pts = [];
  for (let i = 0; i <= 20; i++) for (const h of [0.1, 0.5, 0.9]) pts.push(i / 20, h, 0.5, 0);   // (weight of A, height of A, height of B, -)
  const r = await run(pts, q => { const [wa, wb, wc] = heightBlend([{ weight: q.x, height: q.y }, { weight: float(1).sub(q.x), height: q.z }, { weight: q.w, height: float(1) }]); return vec4(wa, wb, wc, 0); });
  for (let j = 0; j < r.length; j += 4) {
    const s = r[j] + r[j + 1] + r[j + 2], i = j / 4;
    assert.ok(Math.abs(s - 1) < 1e-4, `sum ${s} at ${pts.slice(i * 4, i * 4 + 4)}: ${Array.from(r.slice(j, j + 4))}`);
    assert.ok(r[j + 2] === 0, 'a layer with no weight stays at none, however high');
    if (pts[i * 4] === 0) assert.ok(r[j] < 1e-6, 'no weight, no share');
  }
  // equal weights: the higher of the two takes most of the pixel
  const at = (wa, ha) => { const i = pts.findIndex((v, k) => k % 4 === 0 && Math.abs(v - wa) < 1e-6 && Math.abs(pts[k + 1] - ha) < 1e-6) / 4; return r[i * 4]; };
  assert.ok(at(0.5, 0.9) > 0.85 && at(0.5, 0.1) < 0.15, `higher shows: ${at(0.5, 0.9).toFixed(2)}, lower hides: ${at(0.5, 0.1).toFixed(2)}`);
  // and a larger weight wins in the end, whatever the heights
  assert.ok(at(1, 0.1) > 0.99, 'all weight, all share');
});

gpuTest('antialiased steps and square waves average to the share they cover', async () => {
  const pts = []; for (let i = 0; i < 200; i++) pts.push(i / 200 * 4 - 2, 0, 0, 0);
  const r = await run(pts, q => vec4(aaStep(0, q.x, 0.5), aaSquare(q.x, 0.3, 4.0), aaSquare(q.x, 0.3, 1e-4), 0));
  for (let j = 0; j < r.length; j += 4) {
    const x = pts[j];
    const want = Math.min(1, Math.max(0, x / 0.5 + 0.5));
    assert.ok(Math.abs(r[j] - want) < 1e-4, `aaStep at ${x}: ${r[j]} (want ${want})`);
    assert.ok(Math.abs(r[j + 1] - 0.3) < 1e-3, `a square wave seen through a footprint of 4 periods is its duty (${r[j + 1]})`);
    const fr = x - Math.floor(x), sharp = fr < 0.3 ? 1 : 0;
    if (Math.abs(fr - 0.3) > 0.01 && fr > 0.01 && fr < 0.99) assert.equal(Math.round(r[j + 2]), sharp, `fine footprint: the wave itself at ${x}`);
  }
});

gpuTest('categoryWeights: smooth shares across a staircase, exact at the cells', async () => {
  // a staircase edge on an 8 x 8 grid: cells with i > k are in the set (code 2), the rest are code 1
  const N = 8, codes = instancedArray(Float32Array.from({ length: N * N }, (_, j) => ((j % N) > Math.floor(j / N) ? 2 : 1)), 'float');
  const codeAt = (i, k) => codes.element(int(k).clamp(0, N - 1).mul(N).add(int(i).clamp(0, N - 1)));
  const pts = []; for (let k = 0; k < 7 * 8; k++) for (let i = 0; i < 7 * 8; i++) pts.push(i / 8, k / 8, 0, 0);
  const r = await run(pts, q => { const w = categoryWeights(codeAt, q.xy, { two: [2], both: [1, 2] }); return vec4(w.two, w.both, 0, 0); });
  let jump = 0;
  for (let k = 0; k < 56; k++) for (let i = 0; i < 56; i++) {
    const j = (k * 56 + i) * 4;
    assert.ok(Math.abs(r[j + 1] - 1) < 1e-5, 'a set of every code is everywhere');
    if (i % 8 === 0 && k % 8 === 0) assert.equal(r[j], (i / 8) > (k / 8) ? 1 : 0, 'at a cell centre, the cell itself');
    if (i) jump = Math.max(jump, Math.abs(r[j] - r[j - 4]));
  }
  assert.ok(jump < 0.2, `no step between neighbours an eighth of a cell apart (largest ${jump.toFixed(3)}; nearest-cell sampling jumps by 1)`);
});

gpuTest('the noise texture tiles, is centred and has four independent channels; value noise is smooth', async () => {
  const t = noiseTexture({ size: 128, cells: 16, seed: 7 }), d = t.image.data, S = 128;
  const ch = c => Array.from({ length: S * S }, (_, j) => d[j * 4 + c] / 255 - 0.5);
  for (let c = 0; c < 4; c++) {
    const v = ch(c), m = v.reduce((s, x) => s + x, 0) / v.length;
    assert.ok(Math.abs(m) < 0.02, `channel ${c} centred (${m.toFixed(4)})`);
    // across the wrap, neighbours differ no more than inside
    let inner = 0, wrap = 0; for (let y = 0; y < S; y++) { inner += Math.abs(v[y * S + 64] - v[y * S + 63]); wrap += Math.abs(v[y * S] - v[y * S + S - 1]); }
    assert.ok(wrap < inner * 1.6 + 1, `channel ${c} tiles (wrap ${wrap.toFixed(2)} vs inner ${inner.toFixed(2)})`);
    for (let c2 = c + 1; c2 < 4; c2++) { const r = corr(v, ch(c2)); assert.ok(Math.abs(r) < 0.2, `channels ${c} and ${c2} correlate ${r.toFixed(3)}`); }
  }
  const again = noiseTexture({ size: 128, cells: 16, seed: 7 }).image.data; assert.deepEqual(Array.from(again), Array.from(d));
  const pts = []; for (let i = 0; i < 400; i++) pts.push(i / 40, 2.5, 0, 0);
  const r = await run(pts, q => vec4(valueNoise(q.xy, 5), 0, 0, 0));
  let jump = 0, lo = 1, hi = 0; for (let j = 4; j < r.length; j += 4) { jump = Math.max(jump, Math.abs(r[j] - r[j - 4])); lo = Math.min(lo, r[j]); hi = Math.max(hi, r[j]); }
  assert.ok(jump < 0.12 && hi - lo > 0.5 && lo >= 0 && hi <= 1, `value noise smooth (largest step ${jump.toFixed(3)}) and spread (${lo.toFixed(2)}..${hi.toFixed(2)})`);
});

test('flattenImage takes out a texture\'s slow brightness changes and keeps its grain and its mean', () => {
  const N = 128, px = new Uint8ClampedArray(N * N * 4);
  // a slow blotch (one period across the tile) times a fine grain
  const slow = (x, y) => 1 + 0.45 * Math.sin(2 * Math.PI * x / N) * Math.cos(2 * Math.PI * y / N), grain = (x, y) => 1 + 0.25 * Math.sin(x * 2.1) * Math.sin(y * 1.7);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const j = (y * N + x) * 4, v = 110 * slow(x, y) * grain(x, y); px[j] = v; px[j + 1] = v * 1.1; px[j + 2] = v * 0.6; px[j + 3] = 255; }
  const out = flattenImage(px, N);
  // the slow part: the mean of each 16 x 16 block, before and after
  const blocks = img => { const m = []; for (let by = 0; by < N; by += 16) for (let bx = 0; bx < N; bx += 16) { let s = 0; for (let y = by; y < by + 16; y++) for (let x = bx; x < bx + 16; x++) s += img[(y * N + x) * 4 + 1]; m.push(s / 256); } return m; };
  const spread = a => Math.max(...a) - Math.min(...a);
  const before = spread(blocks(px)), after = spread(blocks(out));
  assert.ok(after < before * 0.3, `the blotches go: block means spread ${before.toFixed(1)} -> ${after.toFixed(1)}`);
  // the grain stays: neighbouring pixels still differ about as much
  const fine = img => { let s = 0; for (let y = 0; y < N; y++) for (let x = 1; x < N; x++) s += Math.abs(img[(y * N + x) * 4 + 1] - img[(y * N + x - 1) * 4 + 1]); return s / (N * (N - 1)); };
  assert.ok(fine(out) > fine(px) * 0.6, `grain kept: ${fine(px).toFixed(2)} -> ${fine(out).toFixed(2)}`);
  const mean = img => { let s = 0; for (let j = 0; j < N * N; j++) s += img[j * 4 + 1]; return s / (N * N); };
  assert.ok(Math.abs(mean(out) - mean(px)) < 0.04 * mean(px), `mean kept: ${mean(px).toFixed(1)} -> ${mean(out).toFixed(1)}`);
  // hue kept: each pixel scaled, not shifted
  for (let j = 0; j < N * N; j += 97) if (out[j * 4] > 4 && out[j * 4] < 250 && out[j * 4 + 1] < 250) assert.ok(Math.abs(out[j * 4 + 1] / out[j * 4] - 1.1) < 0.05, 'green/red ratio kept');
});
