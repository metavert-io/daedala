// Vertex animation textures (src/ops/vat.js, src/nodes/vat.js): played positions match the source animation at every stored
// frame within the format's precision (cloth: soft, three formats); rigid pieces (fracture + rigid) keep their shape exactly
// at every time, between frames too, and land where the simulation put them; the GPU plays what the CPU decodes; the
// rigid fit (Horn's method) recovers a known rotation; the encodings round-trip; writeVat and the loop modes.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { graph, cook, getGpu, closeGpu, writeVat } from '../../src/index.js';
import { octPack, octUnpack, octPack16, octUnpack16, floatToHalf, halfToFloat, vatFrame, decodeRaw, textureData } from '../../src/nodes/vat-core.js';
import { fitRotation } from '../../src/ops/vat.js';
import { tempDir } from './helpers.js';

let reason = null;
try { await getGpu(); } catch (e) { reason = `no WebGPU here: ${e.message}`; }
after(closeGpu);

let seed = 11; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

test('encodings: octahedral normals within their bits, half floats, frames and loops', () => {
  for (let k = 0; k < 500; k++) {
    const v = [rnd() - 0.5, rnd() - 0.5, rnd() - 0.5], l = Math.hypot(...v), d = v.map(x => x / l);
    for (const [bits, tol] of [[8, 0.02], [4, 0.3]]) { const b = octUnpack(octPack(d, bits), bits); assert.ok(Math.acos(Math.min(1, d[0] * b[0] + d[1] * b[1] + d[2] * b[2])) < tol, `${bits} bits`); }
    // (16 + 16 bits: within 2e-4 radians, about a hundredth of a degree)
    const b16 = octUnpack16(...octPack16(d)); assert.ok(Math.acos(Math.min(1, d[0] * b16[0] + d[1] * b16[1] + d[2] * b16[2])) < 2e-4, '16 bits');
    const x = (rnd() - 0.5) * 20; assert.ok(Math.abs(halfToFloat(floatToHalf(x)) - x) <= Math.abs(x) / 1024);
  }
  const m = { frames: 10, fps: 5 };
  assert.deepEqual(vatFrame(m, 0.3, 'loop').map(v => +v.toFixed(6)), [1, 2, 0.5]);
  assert.deepEqual(vatFrame(m, 2.1, 'loop').map(v => +v.toFixed(6)), [0, 1, 0.5]);     // 10.5 frames: wrapped to 0.5
  assert.deepEqual(vatFrame(m, 1.9, 'loop').map(v => +v.toFixed(6)), [9, 0, 0.5]);     // between the last and the first
  assert.deepEqual(vatFrame(m, 9, 'clamp').map(v => +v.toFixed(6)), [8, 9, 1]);
  assert.deepEqual(vatFrame(m, 2.1, 'pingpong').map(v => +v.toFixed(6)), [7, 8, 0.5]);  // 10.5 frames: on the way back
});

test('Horn\'s fit recovers a rotation from rotated points', () => {
  for (let k = 0; k < 20; k++) {
    const axis = [rnd() - 0.5, rnd() - 0.5, rnd() - 0.5], al = Math.hypot(...axis), ang = rnd() * 3;
    const q = [...axis.map(v => v / al * Math.sin(ang / 2)), Math.cos(ang / 2)];
    const a = [], b = [];
    for (let i = 0; i < 12; i++) {
      const p = [rnd() - 0.5, rnd() - 0.5, rnd() - 0.5], [x, y, z, w] = q, t = [2 * (y * p[2] - z * p[1]), 2 * (z * p[0] - x * p[2]), 2 * (x * p[1] - y * p[0])];
      a.push(...p); b.push(p[0] + w * t[0] + (y * t[2] - z * t[1]), p[1] + w * t[1] + (z * t[0] - x * t[2]), p[2] + w * t[2] + (x * t[1] - y * t[0]));
    }
    const r = fitRotation(Float64Array.from(a), Float64Array.from(b)), dotq = Math.abs(r[0] * q[0] + r[1] * q[1] + r[2] * q[2] + r[3] * q[3]);
    assert.ok(dotq > 1 - 1e-9, `fitted ${r} vs ${q}`);
  }
});

// a banner of cloth tied along its top, blown by a gusty wind, 3 s at 30 frames a second
const banner = g => {
  const sheet = g.grid('sheet', { size: [1.2, 2], rows: 14, cols: 9, center: [0, 0, 0] });
  const up = g.transform('up', sheet, { rotate: [90, 0, 0], translate: [0, 3, 0] });
  const pinned = g.wrangle('pinned', up, { reads: ['P'], writes: { pin: 'f32' }, code: ({ n, P, pin }) => { for (let i = 0; i < n; i++) pin[i] = P[i * 3 + 1] > 3.99 ? 1 : 0; } });
  return g.cloth('cloth', pinned, { seconds: 3, wind: [0, 0, 4], gust: 0.6, bakeFps: 30 });
};

test('soft VAT: a cloth\'s played positions match its simulation at every frame, within each format\'s precision', async () => {
  const { values } = await cook(graph('t', g => {
    const c = banner(g);
    g.vat('u16', c, { format: 'u16' }); g.vat('half', c, { format: 'half' }); g.vat('u8', c, { format: 'u8' }); g.vat('half_every', c, { format: 'u16', every: 3 });
  }), { cacheDir: tempDir() });
  const src = values.get('cloth'), n = src.pointCount, FP = src.frames.attribs.get('P').data, F = FP.length / (n * 3);
  for (const [name, bound] of [['u16', 1e-4], ['half', 2e-3], ['u8', 0.02]]) {
    const r = values.get(name), m = r.detail.vat;
    assert.equal(m.kind, 'soft', 'one connected sheet is soft');
    assert.equal(m.frames, F); assert.equal(m.fps, 30);
    // the op's own measure, and ours: every point at every frame
    const span = Math.max(...m.hi.map((h, c) => h - m.lo[c]));
    assert.ok(m.error.max < bound, `${name}: the playback is ${m.error.max} m from the cloth at worst (span ${span.toFixed(2)} m)`);
    const raw = { manifest: m, data: textureData(m, r.fields.get(m.field)), P: r.P, N: r.points.data('N') };
    let worst = 0;
    for (let f = 0; f < F; f++) for (let i = 0; i < n; i += 7) { const d = decodeRaw(raw, i, f / 30 + 1e-7, { loop: 'clamp' }).P; worst = Math.max(worst, Math.hypot(d[0] - FP[(f * n + i) * 3], d[1] - FP[(f * n + i) * 3 + 1], d[2] - FP[(f * n + i) * 3 + 2])); }
    assert.ok(worst <= m.error.max + 1e-6, `${name}: ${worst} vs reported ${m.error.max}`);
    if (name === 'u16') assert.ok(worst <= span / 65535 + 1e-5, 'u16 within a quantum of its box');
  }
  // every third frame: in between, the playback interpolates (a cloth in a gust moves smoothly: within a few cm)
  const e = values.get('half_every'), me = e.detail.vat, raw = { manifest: me, data: textureData(me, e.fields.get(me.field)), P: e.P, N: e.points.data('N') };
  assert.equal(me.frames, Math.ceil(F / 3)); assert.equal(me.fps, 10);
  let mid = 0; for (let f = 1; f < F - 3; f += 3) for (let i = 0; i < n; i += 5) { const d = decodeRaw(raw, i, f / 30 + 1e-7, { loop: 'clamp' }).P; mid = Math.max(mid, Math.hypot(d[0] - FP[(f * n + i) * 3], d[1] - FP[(f * n + i) * 3 + 1], d[2] - FP[(f * n + i) * 3 + 2])); }
  // (a banner flapping in a gust at a third of the frame rate: the frames it skips are within ten centimetres)
  assert.ok(mid < 0.12, `between stored frames the cloth is ${mid.toFixed(3)} m from the simulation`);
});

test('soft VAT with 16-bit normals: every frame\'s normals within a hundredth of a degree of the cloth\'s own, where 8 bits miss by tenths', async () => {
  const { values } = await cook(graph('t', g => {
    const c = banner(g);
    g.vat('n8', c, { format: 'u16' }); g.vat('n16', c, { format: 'u16', normals: 'oct16' }); g.vat('n16h', c, { format: 'half', normals: 'oct16' });
  }), { cacheDir: tempDir() });
  const n8 = values.get('n8').detail.vat, n16 = values.get('n16').detail.vat, n16h = values.get('n16h').detail.vat;
  assert.equal(n16.stride, 2); assert.equal(n16.normals, 'oct16'); assert.equal(n8.stride, 1);
  // the texture holds a texel more a point; the positions are played exactly as before
  assert.equal(n16.W * n16.rowsPerFrame >= 2 * n16.points, true);
  assert.ok(Math.abs(n16.error.max - n8.error.max) < 1e-6, `positions ${n16.error.max} vs ${n8.error.max}`);
  assert.ok(n16.normalError.max < 0.02 && n16h.normalError.max < 0.02, `16-bit normals miss by ${n16.normalError.max} / ${n16h.normalError.max} degrees`);
  assert.ok(n8.normalError.mean > 0.05 && n8.normalError.mean > 10 * n16.normalError.mean, `8-bit normals miss by ${n8.normalError.mean} degrees on average`);
  // the setting refuses 8-bit texels
  await assert.rejects(cook(graph('t2', g => g.vat('bad', banner(g), { format: 'u8', normals: 'oct16' })), { cacheDir: tempDir() }), /oct16/);
});

test('rigid VAT: fractured pieces keep their shape at every time and land where the simulation put them', async () => {
  const { values } = await cook(graph('t', g => {
    const block = g.box('block', { size: [1, 1, 1], center: [0, 1.6, 0] });
    const pieces = g.fracture('pieces', block, { count: 12, seed: 4 });
    const ground = g.box('ground', { size: [8, 0.2, 8], center: [0, -0.1, 0] });
    const fall = g.rigid('fall', [pieces, ground], { seconds: 2, gap: 0.002, bakeFps: 30, friction: 0.7 });
    g.vat('vat', fall, {});
  }), { cacheDir: tempDir() });
  const src = values.get('fall'), r = values.get('vat'), m = r.detail.vat, n = src.pointCount, FP = src.frames.attribs.get('P').data, F = FP.length / (n * 3);
  assert.equal(m.kind, 'rigid', 'fractured pieces are found rigid'); assert.equal(m.pieces, 12); assert.equal(m.W % 2, 0);
  assert.ok(m.error.max < 2e-3, `the playback is ${m.error.max} m from the simulation at worst`);
  assert.ok(m.bytes < n * F * 8 / 4, `a texel pair per piece (${m.bytes} bytes) instead of a texel per point (${n * F * 8})`);
  const raw = { manifest: m, data: textureData(m, r.fields.get(m.field)), P: r.P, N: r.points.data('N'), piece: r.points.data('vatPiece'), pivot: r.points.data('vatPivot') };
  // the pieces' own distances, at rest and at many times between frames: unchanged
  const piece = raw.piece, members = new Map(); for (let i = 0; i < n; i++) { const k = piece[i]; if (!members.has(k)) members.set(k, []); members.get(k).push(i); }
  let worstShape = 0;
  for (const t of [0.013, 0.31, 0.777, 1.2345, 1.99]) {
    const at = i => decodeRaw(raw, i, t, { loop: 'clamp' }).P;
    for (const idx of members.values()) for (let a = 0; a < Math.min(idx.length, 6); a++) for (let b = a + 1; b < Math.min(idx.length, 6); b++) {
      const i = idx[a], j = idx[b], P = r.P, d0 = Math.hypot(P[i * 3] - P[j * 3], P[i * 3 + 1] - P[j * 3 + 1], P[i * 3 + 2] - P[j * 3 + 2]), pi = at(i), pj = at(j);
      worstShape = Math.max(worstShape, Math.abs(Math.hypot(pi[0] - pj[0], pi[1] - pj[1], pi[2] - pj[2]) - d0));
    }
  }
  assert.ok(worstShape < 1e-5, `a piece's own distances change by ${worstShape} m at most`);
  // the last frame: where the simulation left them
  let last = 0; for (let i = 0; i < n; i++) { const d = decodeRaw(raw, i, (F - 1) / 30, { loop: 'clamp' }).P; last = Math.max(last, Math.hypot(d[0] - FP[((F - 1) * n + i) * 3], d[1] - FP[((F - 1) * n + i) * 3 + 1], d[2] - FP[((F - 1) * n + i) * 3 + 2])); }
  assert.ok(last < 2e-3, `at rest at the end within ${last} m`);
  // and they fell
  assert.ok(Math.max(...Array.from({ length: n }, (_, i) => FP[i * 3 + 1] - FP[((F - 1) * n + i) * 3 + 1])) > 0.5);
});

test('the GPU plays what the CPU decodes (soft and rigid), and writeVat writes what loadVat reads', { skip: reason ?? false }, async () => {
  const { THREE, renderer } = await getGpu();
  const vatMod = await import('../../src/nodes/vat.js');
  const T = await import('three/tsl');
  const dir = tempDir();
  const { values } = await cook(graph('t', g => {
    const b = banner(g);
    g.vat('soft', b, { format: 'half' });
    g.vat('soft16', b, { format: 'u16', normals: 'oct16' });
    const pieces = g.fracture('pieces', g.box('block', { size: [1, 1, 1], center: [0, 1.6, 0] }), { count: 8, seed: 2 });
    g.vat('rigid', g.rigid('fall', [pieces, g.box('ground', { size: [8, 0.2, 8], center: [0, -0.1, 0] })], { seconds: 1.5, gap: 0.002, bakeFps: 30 }), {});
  }), { cacheDir: tempDir() });
  for (const name of ['soft', 'soft16', 'rigid']) {
    const r = values.get(name), vat = vatMod.vatFromBake(r), n = r.pointCount;
    // a compute pass: each point's played position at a time between frames, into a buffer
    // (storage as vec4s: no question of a vec3 array's padding)
    const v4 = a => { const o = new Float32Array(n * 4); for (let i = 0; i < n; i++) o.set(a.subarray(i * 3, i * 3 + 3), i * 4); return T.instancedArray(o, 'vec4'); };
    const t = 0.7377, out = T.instancedArray(n, 'vec4'), restB = v4(Float32Array.from(r.P)), nrmB = v4(Float32Array.from(r.points.data('N')));
    const extra = name === 'rigid' ? { piece: T.instancedArray(Float32Array.from(r.points.data('vatPiece')), 'float').element(T.instanceIndex), pivot: v4(Float32Array.from(r.points.data('vatPivot'))).element(T.instanceIndex).xyz } : {};
    const V = vatMod.vatNodes({ vat, time: T.float(t), index: T.float(T.instanceIndex), rest: restB.element(T.instanceIndex).xyz, restNormal: nrmB.element(T.instanceIndex).xyz, ...extra });
    const outN = T.instancedArray(n, 'vec4');
    const kernel = T.Fn(() => { out.element(T.instanceIndex).assign(T.vec4(V.position, 1)); outN.element(T.instanceIndex).assign(T.vec4(V.normal, 0)); })().compute(n);
    await renderer.computeAsync(kernel);
    const gpu = new Float32Array(await renderer.getArrayBufferAsync(out.value)), gpuN = new Float32Array(await renderer.getArrayBufferAsync(outN.value));
    let worst = 0, worstN = 0;
    const stride = 4;
    for (let i = 0; i < n; i++) {
      const c = vatMod.vatDecode(vat, i, t); worst = Math.max(worst, Math.hypot(gpu[i * stride] - c.P[0], gpu[i * stride + 1] - c.P[1], gpu[i * stride + 2] - c.P[2]));
      worstN = Math.max(worstN, Math.hypot(gpuN[i * stride] - c.N[0], gpuN[i * stride + 1] - c.N[1], gpuN[i * stride + 2] - c.N[2]));
    }
    assert.ok(worst < 1e-4, `${name}: the GPU's playback is ${worst} m from the CPU's`);
    // (drawn as a mesh, the normal is a varying: decoded per vertex, not at each fragment's interpolated point index)
    assert.ok(vatMod.vatNodes({ vat, time: T.float(0) }).normal.isVaryingNode, `${name}: a mesh's normal is passed from the vertex stage`);
    assert.ok(worstN < 1e-3, `${name}: the GPU's normals are ${worstN} from the CPU's`);
    // the files
    const w = writeVat(r, join(dir, name)), man = JSON.parse(readFileSync(join(dir, `${name}.json`), 'utf8')), bin = readFileSync(join(dir, `${name}.bin`));
    assert.equal(man.kind, r.detail.vat.kind); assert.equal(bin.length, w.bytes);
    const b = man.buffers.data, data = new (man.format === 'u8' ? Uint8Array : Uint16Array)(bin.buffer, bin.byteOffset + b.offset, b.length);
    assert.deepEqual(Array.from(data.subarray(0, 64)), Array.from(vat.data.subarray(0, 64)));
  }
});
