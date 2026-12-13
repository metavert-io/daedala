// Sky visibility over a 300 x 300 height field among 60 blocks (2.9 million rays). On one thread: 1340 ms; shared among
// worker threads (the same numbers): 277 ms with the mini's cores. Where there are at least four cores, threads must win
// clearly; everywhere, the job stays under an absolute budget.
import { test } from 'node:test';
import { availableParallelism, cpus } from 'node:os';
import { graph, cook } from '../../src/index.js';
import { best, withinBudget, tempDir } from './helpers.js';

const scene = () => graph('occ', g => {
  const hf = g.heightfield('ground', { size: [30, 30], dx: 0.1, layers: { height: 'sin(x * 0.7) * cos(z * 0.5) * 1.5' } });
  const blocks = g.copytopoints('blocks', [g.box('b', { size: [1, 3, 1] }), g.scatter('spots', g.grid('area', { size: [26, 26], rows: 10, cols: 10 }), { count: 60, seed: 3 })], { align: 'none' });
  g.occlusion('ao', [hf, blocks], { rays: 16, distance: 3, step: 1 });
});

test('occlusion of a height field: worker threads', async t => {
  const run = threads => best(async () => {
    if (threads) process.env.DAEDALA_THREADS = String(threads); else delete process.env.DAEDALA_THREADS;
    try { return await cook(scene(), { cacheDir: tempDir(), targets: ['ao'], force: true }); } finally { delete process.env.DAEDALA_THREADS; }
  }, 2);
  const one = await run(1), many = await run(0);
  withinBudget(t, 'occlusion (threads)', many.ms, 4000);
  const cores = availableParallelism?.() ?? cpus().length;
  if (cores >= 4) withinBudget(t, 'occlusion: threads against one thread', many.ms, Math.round(one.ms * 0.6), `one thread ${one.ms.toFixed(0)} ms, ${cores} cores`, 'ms', { cap: one.ms });
});
