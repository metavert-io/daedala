// Benchmarks with budgets: each times its work a few times and keeps the best run (the least disturbed by the other work a
// shared machine is doing), and fails when that is over budget. Budgets sit well above the time measured after a fix and
// below the time before it, so the old way of doing it fails them.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const tempDir = () => mkdtempSync(join(tmpdir(), 'daedala-bench-'));
if (!process.env.DAEDALA_HOME) process.env.DAEDALA_HOME = tempDir();

export async function best(fn, runs = 3) {
  let min = Infinity, out;
  for (let i = 0; i < runs; i++) { const t0 = performance.now(); out = await fn(); min = Math.min(min, performance.now() - t0); }
  return { ms: min, out };
}

// The budgets are set on an Apple Silicon Mac. DAEDALA_BENCH_SLACK (a multiplier, default 1) widens them on slower or shared
// machines such as CI runners, where they still catch a slow path coming back; `cap` bounds a widened budget (a job on
// threads may never be slower than on one).
export const SLACK = Math.max(1, Number(process.env.DAEDALA_BENCH_SLACK) || 1);
export function withinBudget(t, name, value, budget, note = '', unit = 'ms', { cap = Infinity } = {}) {
  const b = Math.min(budget * SLACK, Math.max(budget, cap));
  t.diagnostic(`${name}: ${value.toFixed(1)} ${unit} (budget ${+b.toFixed(1)} ${unit}${SLACK > 1 ? `, ${budget} times ${SLACK}` : ''})${note ? `; ${note}` : ''}`);
  assert.ok(value <= b, `${name}: ${value.toFixed(1)} ${unit}, over its budget of ${+b.toFixed(1)} ${unit}${note ? ` (${note})` : ''}`);
}
