// The GPU paths, headless: TSL kernels, rendering and the material solver. Each test skips itself when the machine has no
// WebGPU adapter (`daedala doctor` says why).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { graph, cook, clearMemo, render, getGpu, closeGpu } from '../../src/index.js';
import { rejectsWith, tempDir } from './helpers.js';

let gpuReason = null;
try { await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

const grid = g => g.grid('ground', { size: [2, 2], rows: 8, cols: 8 });

gpuTest('a kernel computes the same values as the same code on the CPU', async () => {
  const G = graph('t', g => {
    const ground = grid(g);
    g.kernel('gpu', ground, { reads: ['P'], writes: { h: 'f32', Q: 'f32x3' }, uniforms: { k: 3 }, code: (T, a) => {
      a.h.assign(T.sin(a.P.x.mul(a.u.k)).mul(a.P.z).add(a.index.toFloat().mul(0.01)));
      a.Q.assign(a.P.mul(2).add(T.vec3(0, 1, 0)));
    } });
    g.wrangle('cpu', ground, { reads: ['P'], writes: { h: 'f32', Q: 'f32x3' }, code: ({ n, P, h, Q }) => {
      for (let i = 0; i < n; i++) {
        h[i] = Math.sin(P[i * 3] * 3) * P[i * 3 + 2] + i * 0.01;
        Q[i * 3] = P[i * 3] * 2; Q[i * 3 + 1] = P[i * 3 + 1] * 2 + 1; Q[i * 3 + 2] = P[i * 3 + 2] * 2;
      }
    } });
  });
  const { values } = await cook(G, { cacheDir: tempDir() });
  for (const name of ['h', 'Q']) {
    const a = values.get('gpu').points.data(name), b = values.get('cpu').points.data(name);
    assert.equal(a.length, b.length);
    for (let i = 0; i < a.length; i++) assert.ok(Math.abs(a[i] - b[i]) < 1e-5, `${name}[${i}]: gpu ${a[i]} vs cpu ${b[i]}`);
  }
});

gpuTest('a kernel that writes an attribute it only reads is rejected', async () => {
  const G = graph('t', g => g.kernel('k', grid(g), { reads: ['P'], writes: { h: 'f32' }, code: (T, a) => { a.P.y.assign(1); a.h.assign(0); } }));
  const e = await rejectsWith('kernel_failed', () => cook(G, { cacheDir: tempDir() }));
  assert.equal(e.node, 'k');
});

gpuTest('a kernel that writes NaN is rejected', async () => {
  const G = graph('t', g => g.kernel('k', grid(g), { writes: { h: 'f32' }, reads: ['P'], code: (T, a) => { a.h.assign(a.P.y.div(a.P.y)); } }));   // the grid is flat: 0 / 0 at run time (a constant 0 / 0 fails to compile)
  await rejectsWith('nan_written', () => cook(G, { cacheDir: tempDir() }));
});

// PNG width, height and the decoded size of the image data.
const pngInfo = png => {
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20), idat = [];
  for (let o = 8; o < png.length;) { const len = png.readUInt32BE(o), type = png.subarray(o + 4, o + 8).toString(); if (type === 'IDAT') idat.push(png.subarray(o + 8, o + 8 + len)); o += 12 + len; }
  return { w, h, bytes: inflateSync(Buffer.concat(idat)).length };
};

gpuTest('render writes a PNG of the asked size, and a contact sheet of four views', async () => {
  const { values } = await cook(graph('t', g => g.sphere('s', { radius: 1 })), { cacheDir: tempDir() });
  const one = await render(values.get('s'), { view: 'persp', width: 160, height: 120 });
  const p = pngInfo(Buffer.from(one.png));
  assert.deepEqual([p.w, p.h], [160, 120]);
  assert.equal(p.bytes, 120 * (1 + 160 * 4), 'RGBA rows, each with a filter byte');
  const sheet = await render(values.get('s'), { view: 'sheet', width: 160, height: 120 });
  const q = pngInfo(Buffer.from(sheet.png));
  assert.deepEqual([q.w, q.h], [160, 120], 'a sheet fits four views into the asked size');
  assert.deepEqual(sheet.views, ['persp', 'top', 'front', 'side']);
});

const drop = (substeps = 16) => graph('t', g => {
  const block = g.fill('block', { shape: 'box', center: [0, 0.6, 0], size: [0.3, 0.3, 0.3], spacing: 0.05, material: 'water', seed: 1 });
  g.mpm('sim', block, { min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5], dx: 0.1, seconds: 0.5, fps: 60, substeps, bakeFps: 10 });
});

gpuTest('mpm is deterministic: two cooks give the same bits', async () => {
  clearMemo();
  const a = (await cook(drop(), { cacheDir: tempDir(), force: true })).values.get('sim');
  const b = (await cook(drop(), { cacheDir: tempDir(), force: true })).values.get('sim');
  assert.deepEqual(Buffer.from(a.P.buffer), Buffer.from(b.P.buffer));
  assert.equal(a.frames.times.length, 6, 'frames at 0, 0.1 ... 0.5 s');
  assert.equal(a.detail.mpm.alive, a.pointCount);
});

gpuTest('mpm refuses a time step that would blow up, and says how many substeps it needs', async () => {
  const e = await rejectsWith('unstable_settings', () => cook(drop(2), { cacheDir: tempDir() }));
  assert.match(e.hint, /substeps >= \d+/);
  assert.ok(e.details.courant > 0.4);
});

gpuTest('shallow water is deterministic and conserves water', async () => {
  const scene = () => graph('t', g => g.shallow('w', g.heightfield('f', { size: [2, 1], dx: 0.05, layers: { height: '0.1 * sin(3 * z)', water: '0.3 * (x < -0.5)' } }), { seconds: 0.5, manning: 0.02 }));
  const a = (await cook(scene(), { cacheDir: tempDir(), force: true })).values.get('w');
  const b = (await cook(scene(), { cacheDir: tempDir(), force: true })).values.get('w');
  const wa = a.fields.get('terrain').layer('water'), wb = b.fields.get('terrain').layer('water');
  assert.deepEqual(Buffer.from(wa.buffer), Buffer.from(wb.buffer));
  assert.ok(Math.abs(a.detail.shallow.volume - a.detail.shallow.volume0) < 1e-5 * a.detail.shallow.volume0);
  assert.ok(a.fields.get('terrain').layer('speed').some(s => s > 0.1), 'the water moved');
});
