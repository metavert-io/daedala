// Weathering six towers (30 to 60 m, 24 walls): every rivulet a random walk down its wall. Version 1 ran the walls one
// after another on one stream: 4.0 s. Version 2 gives each wall its own stream, so walls run on worker threads: 3.9 s on
// one thread, 1.6 s on eight (2026-12-12). Where there are at least four cores, threads must win clearly.
import { test } from 'node:test';
import { availableParallelism, cpus } from 'node:os';
import { graph, cook } from '../../src/index.js';
import { best, withinBudget, tempDir } from './helpers.js';

const scene = () => graph('wb', g => {
  const fp = g.generate('fp', { code: () => { const P = [], polys = []; for (let i = 0; i < 6; i++) { const x = i * 16; P.push(x, 0, 0, x + 12, 0, 0, x + 12, 0, 10, x, 0, 10); polys.push([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 3]); } return { P, polys }; } });
  const t = g.wrangle('tag', fp, { over: 'prim', writes: { height: 'f32' }, code: ({ n, height }) => { for (let i = 0; i < n; i++) height[i] = 30 + 6 * i; } });
  g.weather('w', g.facade('b', t, { seed: 4, shopfronts: 'none', units: 0 }), { seed: 1 });
});

test('weathering six towers: walls on worker threads', async t => {
  const time = threads => best(async () => {
    if (threads) process.env.DAEDALA_THREADS = String(threads); else delete process.env.DAEDALA_THREADS;
    try { return (await cook(scene(), { cacheDir: tempDir(), targets: ['w'], force: true })).nodes.find(n => n.name === 'w').ms; } finally { delete process.env.DAEDALA_THREADS; }
  }, 2);
  const one = await time(1), many = await time(0);
  withinBudget(t, 'weather (threads)', many.ms, 6000);
  const cores = availableParallelism?.() ?? cpus().length;
  if (cores >= 4) withinBudget(t, 'weather: threads against one thread', many.ms, Math.round(one.ms * 0.6), `one thread ${one.ms.toFixed(0)} ms, ${cores} cores`, 'ms', { cap: one.ms });
});
