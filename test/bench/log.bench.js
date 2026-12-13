// What the run log, the cache index and the snapshots cost a cook: a 1,500-node graph cooked again from memory (the
// cheapest cook there is, so the bookkeeping shows most). Measured 2026-12-12: 2.7 microseconds a node.
import { test } from 'node:test';
import { join } from 'node:path';
import { graph, cook } from '../../src/index.js';
import { best, withinBudget, tempDir } from './helpers.js';

test('the run log costs a cook a few microseconds a node', async t => {
  const N = 1500;
  const G = graph('many', g => { let p = g.grid('n0', { size: [1, 1], rows: 2, cols: 2 }); for (let i = 1; i < N; i++) p = g.transform(`n${i}`, p, { translate: [0, 0.001 * i, 0] }); g.output(p); });
  const cacheDir = join(tempDir(), '.daedala', 'cache');
  await cook(G, { cacheDir });
  process.env.DAEDALA_NO_LOG = '1';
  const off = await best(() => cook(G, { cacheDir }), 7);
  delete process.env.DAEDALA_NO_LOG;
  const on = await best(() => cook(G, { cacheDir }), 7);
  withinBudget(t, 'logging, per node', (on.ms - off.ms) / N * 1000, 15, `${on.ms.toFixed(1)} ms logged, ${off.ms.toFixed(1)} ms not`, 'µs');
});
