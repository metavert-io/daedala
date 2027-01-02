// Pattern-welded steel (daedala/solvers/weldedsteel), each check with an answer known beforehand.
// - layers: n folded are 2 n - 1, cut in k and stacked k n or k (n - 1) + 1, counted across the bar; five folded twice are 17; the faces that meet in a fold are the same iron.
// - the iron keeps its volume: a bar's own through every step, and each small piece of it followed back through all of them at once.
// - a twist: a quarter turn turns the section by a quarter, right-handed, a whole one brings every point back; at the skin the stripes run as straight as on a turned square's outline, and the middle stays.
// - bars side by side each keep their own; the share of a steel in a stretch of layers against a count; the shader against the plain walk.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu, closeGpu } from '../../src/index.js';
import { createBar, packSteel, steelShare, steelWhence, weldBars, weldedSteelWGSL } from '../../src/solvers/weldedsteel.js';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);
const show = (...a) => { if (process.env.SHOW) console.log(...a); };
let seed = 7; const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
const near = (a, b, e, what = '') => assert.ok(Math.abs(a - b) <= e, `${what} ${a} for ${b}`);
const stack = (layers = 5) => createBar({ layers, width: 0.03, height: 0.025, length: 0.11 });
// how many layers a cut across shows: the steel changes once at each weld between unlike faces
const counted = bar => { const p = packSteel([bar]), n = 20000; let last = -1, layers = 0; for (let i = 0; i < n; i++) { const { steel } = steelWhence(p, 0, bar.length * 0.31, ((i + 0.5) / n - 0.5) * bar.height, bar.width * 0.13); if (steel !== last) layers++; last = steel; } return layers; };
// a core as for a sword: four twisted bars between two plain ones, forged to a blade
const sword = () => { const core = weldBars([null, 0, 1, 2, 3, null].map(k => k === null ? createBar({ layers: 1, width: 0.006, height: 0.006, length: 0.13 }) : stack().draw(0.03, 0.0125).fold().draw(0.02, 0.01).cut(2).draw(0.006, 0.006).twist(k % 2 ? -6 : 6, { from: 0.012, to: 0.1 }))); return core.forge([[0, 0.012, 0.003], [0.2, 0.034, 0.004], [0.8, 0.042, 0.006], [1, 0.02, 0.005]]); };

test('layers are counted as smiths count them', () => {
  assert.equal(counted(stack()), 5); for (const [bar, n] of [[stack().fold(), 9], [stack().fold().draw(0.03, 0.025).fold(), 17], [stack(4).cut(3), 12], [stack(5).cut(3), 13], [stack(4).fold(), 7], [createBar({ layers: 1, width: 1, height: 1, length: 1 }).fold(), 1]]) { assert.equal(bar.layers, n); assert.equal(counted(bar), n); }
  const bar = stack().fold(), p = packSteel([bar]), a = steelWhence(p, 0, 0.02, 1e-7, 0.004), b = steelWhence(p, 0, 0.02, -1e-7, 0.004); assert.equal(a.layer, 4); assert.equal(b.layer, 4); near(a.at[0], 0.11 - 0.02, 1e-7); near(b.at[0], 0.02, 1e-7); near(a.at[2], b.at[2], 1e-9); // (the far half comes over onto the near one)
  assert.equal(steelWhence(packSteel([createBar({ layers: 3, width: 1, height: 1, length: 1, first: 1 })]), 0, 0.5, -0.4, 0).steel, 1);
});

test('the iron keeps its volume, as a whole and piece by piece', () => {
  const volume = b => b.width * b.height * b.length, b = stack(), v = volume(b); for (const step of [b => b.draw(0.03, 0.012), b => b.fold(), b => b.cut(3), b => b.twist(2), b => b.draw(0.01, 0.01)]) near(volume(step(b)) / v, 1, 1e-12);
  const list = [[0, 0.004, 0.002], [0.3, 0.02, 0.006], [1, 0.03, 0.004]]; b.forge(list); let sum = 0; const n = 4000; for (let i = 0; i < n; i++) { const [w, h] = b.sizeAt((i + 0.5) / n * b.length); sum += w * h * b.length / n; } near(sum / v, 1, 1e-6);
  // a small box anywhere in the finished blade, followed back to the stack: as much iron
  const blade = sword(), p = packSteel([blade]), e = 2e-6, off = []; let sumJ = 0; for (let i = 0; i < 1500; i++) { const x = (0.02 + 0.96 * rnd()) * blade.length, [w, h] = blade.sizeAt(x), y = (rnd() - 0.5) * 0.98 * h, z = (rnd() - 0.5) * 0.98 * w, D = [[e, 0, 0], [0, e, 0], [0, 0, e]].map(d => { const a = steelWhence(p, 0, x + d[0], y + d[1], z + d[2]), b = steelWhence(p, 0, x - d[0], y - d[1], z - d[2]); return a.bar === b.bar ? a.at.map((q, k) => (q - b.at[k]) / (2 * e)) : null; }); if (D.includes(null)) continue;
    const [a, c, d] = D, J = a[0] * (c[1] * d[2] - c[2] * d[1]) - a[1] * (c[0] * d[2] - c[2] * d[0]) + a[2] * (c[0] * d[1] - c[1] * d[0]); if (Math.abs(J) > 3) continue; /* (the box lies across a weld) */ off.push(Math.abs(J - 1)); sumJ += J; }
  off.sort((a, b) => a - b); show('volume of a small piece: mean', sumJ / off.length, 'off at most, 99 of 100', off[Math.floor(off.length * 0.99)], 'of', off.length); assert.ok(off.length > 1300); near(sumJ / off.length, 1, 0.005); assert.ok(off[Math.floor(off.length * 0.99)] < 0.06); // (the curves of a twist are read from a grid of 65 x 65)
});

test('a quarter turn, a whole turn, the skin and the middle of a twisted bar', () => {
  const S = 0.012, bar = turns => packSteel([createBar({ layers: 9, width: S, height: S, length: 0.1 }).twist(turns, { from: 0.02, to: 0.08 })]), quarter = bar(0.25), back = bar(-0.25), whole = bar(3); let worst = 0;
  for (let i = 0; i < 2000; i++) { const y = (rnd() - 0.5) * S, z = (rnd() - 0.5) * S, q = steelWhence(quarter, 0, 0.09, y, z).at, r = steelWhence(back, 0, 0.09, y, z).at, w = steelWhence(whole, 0, 0.09, y, z).at, before = steelWhence(whole, 0, 0.01, y, z).at; worst = Math.max(worst, Math.hypot(q[1] - z, q[2] + y), Math.hypot(r[1] + z, r[2] - y), Math.hypot(w[1] - y, w[2] - z)); near(before[1], y, 1e-8); near(before[2], z, 1e-8); } // right-handed about +x: what was up (+y) is at +z, so what is at +z was up
  show('whole and quarter turns off by, of the side', worst / S); assert.ok(worst < 0.003 * S);
  // one turn in 40 mm: in a quarter turn the iron at the skin goes round by one side's length, evenly, over the corner too; the axis keeps its layer
  const long = packSteel([createBar({ layers: 9, width: S, height: S, length: 0.1 }).twist(2.5, { from: 0, to: 0.1, ease: 0 })]), side = S / 2; for (let i = 1; i < 10; i++) { const q = steelWhence(long, 0, i / 10 * 0.01, side, 0).at, round = i / 10 * S; near(q[2], -Math.min(side, round), 0.002 * S, 'across'); near(q[1], side - Math.max(0, round - side), 0.002 * S, 'up'); } for (let i = 0; i <= 20; i++) { const q = steelWhence(long, 0, i * 0.005 * 0.999, 0, 0); assert.equal(q.layer, 4); }
});

test('bars side by side each keep their own, and a blade is no wider than it is', () => {
  const p = packSteel([weldBars([createBar({ layers: 1, width: 0.01, height: 0.006, length: 0.1, first: 1 }), createBar({ layers: 3, width: 0.006, height: 0.006, length: 0.12 })]), createBar({ layers: 2, width: 0.01, height: 0.01, length: 0.05 })]), at = z => steelWhence(p, 0, 0.05, 0.0015, z);
  assert.equal(at(-0.007).bar, 0); assert.equal(at(0.0019).bar, 0); assert.equal(at(0.0021).bar, 1); near(at(0.005).at[2], 0, 1e-8); assert.equal(at(-0.004).steel, 1); assert.equal(at(0.0081).steel, -1); assert.equal(steelWhence(p, 0, 0.101, 0, 0).steel, -1); assert.equal(steelWhence(p, 1, 0.02, 0.002, 0).bar, 2);
  const blade = sword(), q = packSteel([blade]); for (const s of [0.05, 0.5, 0.95]) { const x = s * blade.length, [w, h] = blade.sizeAt(x); assert.ok(steelWhence(q, 0, x, h * 0.499, w * 0.499).steel >= 0); assert.equal(steelWhence(q, 0, x, h * 0.51, 0).steel, -1); assert.equal(steelWhence(q, 0, x, 0, w * 0.51).steel, -1); }
});

test('the share of a steel in a stretch of layers, against a count', () => {
  for (const [q, w, first] of [[2.25, 0.1, 0], [3.5, 0.3, 0], [4, 1, 0], [5.3, 2.7, 1], [7.9, 11, 0]]) { let n = 0; const N = 100000; for (let i = 0; i < N; i++) n += (Math.floor(q + w * ((i + 0.5) / N - 0.5) + 100) + first) % 2; near(steelShare(q, w, first), n / N, 2e-4, `${q}, ${w}, ${first}:`); }
});

gpuTest('the shader finds what the plain walk finds', async () => {
  const bars = [sword(), stack().fold().draw(0.012, 0.012).twist(3).twist(-1, { from: 0.1, to: 0.15 }), stack(4).cut(3)], p = packSteel(bars), d = gpu.device, n = 6000, ask = new Float32Array(n * 4); for (let i = 0; i < n; i++) { const b = bars[i % 3], x = rnd() * b.length, [w, h] = b.sizeAt(x); ask.set([x, (rnd() - 0.5) * h * 1.02, (rnd() - 0.5) * w * 1.02, i % 3], i * 4); }
  const module = d.createShaderModule({ code: `${weldedSteelWGSL()}
@group(0) @binding(1) var<storage, read> ask: array<vec4f>; @group(0) @binding(2) var<storage, read_write> said: array<vec4f>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) { let i = id.x; if (i >= arrayLength(&ask)) { return; } let h = steel_whence(ask[i].xyz, u32(ask[i].w)); said[i * 2u] = vec4f(h.at, h.through); said[i * 2u + 1u] = vec4f(f32(h.steel), f32(h.layer), f32(h.bar), steel_share(h.through, .7, h.first)); }` }); assert.deepEqual((await module.getCompilationInfo()).messages.filter(m => m.type === 'error').map(m => `${m.lineNum}: ${m.message}`), []);
  const make = (data, usage) => { const b = d.createBuffer({ size: data.byteLength, usage: usage | 8 }); d.queue.writeBuffer(b, 0, data); return b; }, list = make(p.data, 128), points = make(ask, 128), out = d.createBuffer({ size: n * 32, usage: 128 | 4 }), read = d.createBuffer({ size: n * 32, usage: 1 | 8 }), pipeline = d.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } });
  const e = d.createCommandEncoder(), c = e.beginComputePass(); c.setPipeline(pipeline); c.setBindGroup(0, d.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [list, points, out].map((buffer, binding) => ({ binding, resource: { buffer } })) })); c.dispatchWorkgroups(Math.ceil(n / 64)); c.end(); e.copyBufferToBuffer(out, 0, read, 0, n * 32); d.queue.submit([e.finish()]); await read.mapAsync(1); const A = new Float32Array(read.getMappedRange()).slice(); [list, points, out, read].forEach(b => b.destroy());
  let other = 0, worst = 0, inside = 0; for (let i = 0; i < n; i++) { const q = steelWhence(p, ask[i * 4 + 3], ask[i * 4], ask[i * 4 + 1], ask[i * 4 + 2]), g = A.subarray(i * 8, i * 8 + 8); if (q.steel !== g[4] || q.layer !== g[5] || q.bar !== g[6]) { other++; continue; } if (q.steel < 0) continue; inside++; const far = Math.hypot(q.at[1] - g[1], q.at[2] - g[2]); worst = Math.max(worst, far); near(g[7], steelShare(g[3], 0.7, q.first), 2e-4); }
  show('points', n, 'inside', inside, 'another layer', other, 'off at most (m)', worst); assert.ok(inside > 5000); assert.ok(other <= n * 0.002, `${other} of ${n}`); assert.ok(worst < 3e-5, `${worst}`); // (single precision: a point at the edge of a layer may fall on its other side)
});

test('what cannot be done stops it, by name', () => {
  assert.throws(() => createBar({ layers: 2.5, width: 1, height: 1, length: 1 }), /layers/); assert.throws(() => createBar({ layer: 2 }), /no option 'layer'/); assert.throws(() => stack().twist(1, { pitch: 3 }), /no option 'pitch'/); assert.throws(() => stack().twist(1, { from: 0.1, to: 0.05 }), /beyond from/); assert.throws(() => sword().fold(), /before forge/); assert.throws(() => stack().forge([[0, 1, 1]]), /sections/); assert.throws(() => weldBars([stack(), stack().fold()]), /equally high/);
  const b = stack(); assert.throws(() => { for (let i = 0; i < 30; i++) b.fold(); }, /more than/); assert.throws(() => packSteel([{}]), /list of bars/); assert.throws(() => steelWhence(packSteel([stack()]), 1, 0, 0, 0), /index/); assert.throws(() => weldedSteelWGSL({ groups: 1 }), /no option/);
});
