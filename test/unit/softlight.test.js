// Path-traced light smoothed as it comes in (daedala/solvers/softlight), each check with an answer known beforehand: a wall and a square plate in front of it, whose bounced light is a formula
// of the place, handed over as one very noisy sample a pixel (its mean is the truth, its spread as large as itself). What comes out is held against the formula.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu, closeGpu } from '../../src/index.js';
import { createSoftLight } from '../../src/solvers/softlight.js';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

const W = 192, H = 128, FOV = 0.4, WALL = -3, PLATE = -2, HALF = 0.4, COLOUR = 0.5;
let seed = 11; const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed + 0.5) / 2 ** 32; };
const camera = (x = 0) => ({ eye: [x, 0, 0], look: [x, 0, -1], fov: FOV }), plate = x => new Float32Array([x, 0, PLATE, 0, 0, 0, 1, 0, 1, 0, 0, 0]);

// what a ray through (px, py) meets: { t, id, u } (u: across the wall, or across the plate in its own coordinates)
function meet(px, py, eye, at) { const x = (px * 2 - W) / H * FOV, y = -(py * 2 - H) / H * FOV, l = Math.hypot(x, y, 1), a = eye - x * PLATE, b = -y * PLATE; if (at !== null && Math.abs(a - at) < HALF && Math.abs(b) < HALF) return { t: -PLATE * l, id: 1, u: a - at }; return { t: -WALL * l, id: 0, u: eye - x * WALL }; }
// one frame handed over: bounced(hit) the true light there, noisy(true) what a single path brings
function frame(soft, { eye = 0, at = null, bounced, noise = true, jitter = [0.5, 0.5] }) {
  const q = gpu.device.queue, put = (name, w, h, f) => { const a = new Float32Array(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) a.set(f(x, y), (y * w + x) * 4); q.writeBuffer(soft.buffers[name], 0, a); }, full = (x, y) => meet(x + jitter[0], y + jitter[1], eye, at), half = (x, y) => meet(2 * x + 0.5 + jitter[0], 2 * y + 0.5 + jitter[1], eye, at);
  put('light', W, H, (x, y) => [0, 0, 0, full(x, y).t]); put('colour', W, H, (x, y) => [COLOUR, COLOUR, COLOUR, full(x, y).id]); put('facing', W, H, () => [0, 0, 1, 0]);
  put('light2', W / 2, H / 2, (x, y) => { const h = half(x, y), v = bounced(h) * (noise ? -Math.log(rnd()) : 1); return [v, v, v, h.t]; }); put('colour2', W / 2, H / 2, (x, y) => [COLOUR, COLOUR, COLOUR, half(x, y).id]); put('facing2', W / 2, H / 2, () => [0, 0, 1, 0]);
}
const step = (soft, o) => { const e = gpu.device.createCommandEncoder(); soft.run(e, o); gpu.device.queue.submit([e.finish()]); };
async function picture(soft) { const d = gpu.device, size = W * H * 16, out = d.createBuffer({ size, usage: 9 }), e = d.createCommandEncoder(); e.copyBufferToBuffer(soft.picture, 0, out, 0, size); d.queue.submit([e.finish()]); await out.mapAsync(1); const a = new Float32Array(out.getMappedRange()).slice(); out.destroy(); return a; }
// the picture against the truth: how far off on average (with its sign), root mean square, and at worst, as shares of the light's mean; edge: pixels this near to the plate's outline are left out
function against(a, { eye = 0, at = null, bounced, id = null, edge = 3 }) { let n = 0, all = 0, sum = 0, square = 0, worst = 0; for (let y = 6; y < H - 6; y++) for (let x = 6; x < W - 6; x++) { const h = meet(x + 0.5, y + 0.5, eye, at); if (id !== null && h.id !== id) continue; if (at !== null && [[edge, 0], [-edge, 0], [0, edge], [0, -edge]].some(([i, j]) => meet(x + 0.5 + i, y + 0.5 + j, eye, at).id !== h.id)) continue;
  const e = a[(y * W + x) * 4] / COLOUR - bounced(h); n++; all += bounced(h); sum += e; square += e * e; worst = Math.max(worst, Math.abs(e)); } assert.ok(n > 1000, `${n} pixels`); const m = all / n; return { mean: sum / n / m, rms: Math.sqrt(square / n) / m, worst: worst / m }; }
const say = (...x) => { if (process.env.SHOW) console.log(...x); };

gpuTest('at rest: the mean is the true light, and the noise goes on falling as frames are added', async () => {
  const soft = createSoftLight(gpu.device), bounced = () => 0.7, seen = {}; soft.size(W, H);
  for (let k = 1; k <= 256; k++) { frame(soft, { bounced }); step(soft, { camera: camera(), still: k > 1 }); if (k === 1 || k === 16 || k === 256) seen[k] = against(await picture(soft), { bounced }); } say('at rest', seen); assert.equal(soft.count, 255);
  // (n paths averaged and no more are off by 1 / sqrt(n) of the light)
  for (const n of [1, 16, 256]) assert.ok(seen[n].rms < 0.5 / Math.sqrt(n), `${n} frames: ${seen[n].rms}`); assert.ok(seen[16].rms < seen[1].rms * 0.5 && seen[256].rms < seen[16].rms); assert.ok(Math.abs(seen[256].mean) < 0.004, `the mean is off by ${seen[256].mean}`); soft.destroy();
});

gpuTest('at rest, what is fine in the light comes back: stripes narrower than the spreading', async () => {
  const soft = createSoftLight(gpu.device), bounced = h => 1 + 0.6 * Math.sin(h.u * 14), seen = {}; soft.size(W, H); frame(soft, { bounced, noise: false }); // (a stripe is 24 pixels wide; the first frames spread over 30 and more)
  for (let k = 1; k <= 1200; k++) { step(soft, { camera: camera(), still: k > 1 }); if (k === 1 || k === 1200) seen[k] = against(await picture(soft), { bounced }); } say('stripes', seen); assert.ok(seen[1].rms > 0.2, 'the first frame has lost them: the check can tell'); assert.ok(seen[1200].rms < 0.05, `off by ${seen[1200].rms}`); soft.destroy();
});

gpuTest('no light runs over an edge: a bright plate before a dark wall, and the other way round', async () => {
  for (const [on, off] of [[2, 0.02], [0.02, 2]]) { const soft = createSoftLight(gpu.device), bounced = h => (h.id ? on : off); soft.size(W, H); frame(soft, { at: 0, bounced, noise: false }); step(soft, { camera: camera(), parts: plate(0) }); const a = await picture(soft);
    for (const id of [0, 1]) { const r = against(a, { at: 0, bounced, id, edge: 1 }); say('edge', on, id, r); assert.ok(r.worst < 0.02, `part ${id}: ${r.worst}`); } soft.destroy(); }
});

gpuTest('a plate slides by: the light on it goes with it, the wall it uncovers is right at once, and both are quieter than one frame could be', async () => {
  const bounced = h => (h.id ? 1 + 0.5 * Math.sin(h.u * 16) : 0.3), go = async (told, memory) => { const soft = createSoftLight(gpu.device, { memory, spread: 1 }); soft.size(W, H); let x = -0.35; for (let k = 0; k < 30; k++) { const last = x; x += 0.02; frame(soft, { at: x, bounced }); step(soft, { camera: camera(), parts: plate(x), partsBefore: plate(k && told ? last : x) }); } const a = await picture(soft); soft.destroy(); return [1, 0].map(id => against(a, { at: x, bounced, id })); };
  const told = await go(true, 12), not = await go(false, 12), none = await go(true, 1); say('plate', { told, not, none });
  assert.ok(Math.abs(told[1].mean) < 0.03, `the wall: ${told[1].mean}`); assert.ok(Math.abs(told[0].mean) < 0.05, `the plate: ${told[0].mean}`); assert.ok(told[0].rms < not[0].rms * 0.8, 'not told that it moves, its light lags behind: the check can tell'); assert.ok(told[1].rms < none[1].rms * 0.7, 'what is remembered is of use');
});

gpuTest('the camera slides: light on the wall stays where it lies', async () => {
  const bounced = h => 1 + 0.5 * Math.sin(h.u * 6), go = async told => { const soft = createSoftLight(gpu.device, { spread: 1 }); soft.size(W, H); let eye = -0.3; for (let k = 0; k < 30; k++) { const last = eye; eye += 0.02; frame(soft, { eye, bounced }); step(soft, { camera: camera(eye), before: camera(k && told ? last : eye) }); } const a = await picture(soft); soft.destroy(); return against(a, { eye, bounced }); };
  const told = await go(true), not = await go(false); say('camera', { told, not }); assert.ok(Math.abs(told.mean) < 0.03); assert.ok(told.rms < 0.12 && told.rms < not.rms * 0.6, `${told.rms}, and ${not.rms} if it is not told`);
});

gpuTest('sky passes through untouched, a cut forgets, and what it cannot do it says', async () => {
  const soft = createSoftLight(gpu.device, { mostParts: 2 }), bounced = () => 1; assert.throws(() => step(soft, { camera: camera() }), /size/); soft.size(W, H); const sky = new Float32Array(W * H * 4); for (let i = 0; i < W * H; i++) sky.set([3, 2, 1, 50], i * 4);
  frame(soft, { bounced }); gpu.device.queue.writeBuffer(soft.buffers.light, 0, sky); step(soft, { camera: camera() }); const a = await picture(soft); assert.ok(Math.abs(a[4 * (W * 40 + 90)] - 3) < 1e-5 && Math.abs(a[4 * (W * 40 + 90) + 2] - 1) < 1e-5);
  frame(soft, { bounced, noise: false }); soft.forget(); step(soft, { camera: camera(), still: true }); assert.equal(soft.count, 0); const r = against(await picture(soft), { bounced }); assert.ok(r.worst < 1e-3, `after a cut: ${r.worst}`);
  assert.throws(() => step(soft, { camera: camera(), parts: new Float32Array(36) }), /at most 2/); assert.throws(() => step(soft, { camera: camera(), parts: plate(0), partsBefore: new Float32Array(24) }), /same parts/); assert.throws(() => step(soft, { camera: camera(), jiter: [0, 0] }), /jiter/); assert.throws(() => createSoftLight(gpu.device, { spread: 9 }), /spread/); assert.throws(() => soft.size(1, 5), /width/); soft.destroy();
});
