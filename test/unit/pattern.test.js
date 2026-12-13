// pattern: reaction and diffusion.
// - With nothing to start from it stays as it is (u 1, v 0: the trivial steady state).
// - The presets make their patterns: a maze covers about half, spots a fifth; stripes' spacing grows with the square root
//   of the diffusion (a quarter of it: half the spacing).
// - The texture repeats: its last column runs on into its first as any two neighbouring columns do.
// - Stretched along x, the pattern is longer along x than across it.
// - Over a mesh: the pattern lies on its points, within 0 and 1.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook, getGpu, closeGpu } from '../../src/index.js';
import { rejectsWith, tempDir } from './helpers.js';

let gpuReason = null;
try { await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);
const run = async build => (await cook(graph('t', build), { cacheDir: tempDir() })).values;

gpuTest('steady with nothing to start from; the presets make their patterns; spacing grows as the square root of diffusion', async () => {
  const v = await run(g => {
    g.pattern('none', { res: 64, steps: 2000, seeds: 0, noise: 0 });
    g.pattern('maze', { preset: 'maze', res: 192, steps: 8000, seed: 1 });
    g.pattern('spots', { preset: 'spots', res: 192, steps: 8000, seed: 1 });
    g.pattern('fine', { preset: 'maze', res: 192, steps: 12000, seed: 1, scale: 0.25, seedSize: 2 });
  });
  const none = v.get('none').fields.get('pattern');
  assert.equal(Math.max(...none.layer('v')), 0); assert.equal(Math.min(...none.layer('u')), 1);
  const m = v.get('maze').detail.pattern, s = v.get('spots').detail.pattern, f = v.get('fine').detail.pattern;
  assert.ok(m.coverage > 0.3 && m.coverage < 0.7 && m.contrast > 0.07, JSON.stringify(m));
  assert.ok(s.coverage < 0.3 && s.contrast > 0.07, JSON.stringify(s));
  assert.ok(Math.abs(m.spacing / f.spacing - 2) < 0.5, `spacing ${m.spacing} vs ${f.spacing}`);
});

gpuTest('the texture repeats; stretched along x it runs longer along x', async () => {
  const v = await run(g => { g.pattern('p', { preset: 'worms', res: 128, steps: 6000, seed: 3 }); g.pattern('s', { preset: 'worms', res: 128, steps: 6000, seed: 3, stretch: [1, 0, 0, 4] }); });
  const W = 128, p = v.get('p').fields.get('pattern').layer('v');
  const colDiff = (a, b) => { let d = 0; for (let y = 0; y < W; y++) d += Math.abs(p[y * W + a] - p[y * W + b]); return d / W; };
  let inner = 0; for (let x = 0; x < W - 1; x++) inner += colDiff(x, x + 1) / (W - 1);
  assert.ok(colDiff(W - 1, 0) < inner * 1.6, `wrap ${colDiff(W - 1, 0)} vs neighbours ${inner}`);
  const st = v.get('s').fields.get('pattern').layer('v'), mean = st.reduce((a, b) => a + b, 0) / st.length;
  let cx = 0, cy = 0; for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) { const a = st[y * W + x] > mean; if (a !== (st[y * W + (x + 1) % W] > mean)) cx++; if (a !== (st[((y + 1) % W) * W + x] > mean)) cy++; }
  assert.ok(cx < cy * 0.85, `crossings along x ${cx}, along y ${cy}`);
});

gpuTest('over a mesh: on its points, within 0 and 1', async () => {
  const v = await run(g => g.pattern('skin', g.sphere('ball', { radius: 1, rows: 96, cols: 192 }), { preset: 'spots', steps: 6000, seeds: 30, seedSize: 3, seed: 2 }));
  const k = v.get('skin'), vv = k.points.data('v');
  assert.equal(vv.length, k.pointCount);
  assert.ok(Math.min(...vv) >= 0 && Math.max(...vv) <= 1);
  assert.ok(k.detail.pattern.coverage > 0.05 && k.detail.pattern.coverage < 0.5 && k.detail.pattern.contrast > 0.05, JSON.stringify(k.detail.pattern));
  await rejectsWith('bad_input', () => run(g => g.pattern('x', g.points('pp', { positions: [[0, 0, 0]] }), {})));
});
