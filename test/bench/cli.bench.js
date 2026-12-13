// The command line's cold start: `daedala version` in a new process, which loads every op. Measured 2026-12-12: 150 ms,
// 130 ms with Node's compile cache.
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { best, withinBudget } from './helpers.js';

test('daedala starts quickly', async t => {
  const bin = new URL('../../bin/daedala.js', import.meta.url).pathname;
  execFileSync(process.execPath, [bin, 'version']);
  const { ms } = await best(() => execFileSync(process.execPath, [bin, 'version']), 5);
  withinBudget(t, 'daedala version (cold process)', ms, 1000);
});
