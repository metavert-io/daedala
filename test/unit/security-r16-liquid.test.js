// Security round 16 (liquid's fills and jets): every number of a fill or a jet is a number (a jet's start that was a word
// made the run's need NaN, which no capacity check refused: a fill of any size or a jet of any flow then ran on a capacity
// of 4,096), a need that is not a count fails closed, and the solver never emits more particles in one call than it may
// hold, nor fills a lattice of more than eight times that. Each failed before its fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { graph, cook } from '../../src/index.js';
import { rejectsWith, tempDir } from './helpers.js';

const GPU = !process.env.DAEDALA_NO_GPU;
const SRC = fileURLToPath(new URL('../../src/', import.meta.url));
const name = () => `l${Math.random().toString(36).slice(2)}`;
const cookIt = build => cook(graph(name(), build), { cacheDir: tempDir() });
const box = { min: [0, 0, 0], max: [0.5, 0.5, 0.5], dx: 0.05, seconds: 1, fps: 30, particles: 4096 };
const poison = { at: [0.25, 0.25, 0.25], velocity: [1, 0, 0], radius: 0.1, start: 'x' };

test("a jet's start, stop and radius, and a fill's radius, must be numbers: a word or NaN is refused before anything is made", async () => {
  // (the review's inputs: a fill 100 km across beside a jet that starts at "x"; and that jet beside one of 1e6 m/s through
  // a 1e6 m nozzle)
  const cases = [
    [{ ...box, fills: [{ min: [0, 0, 0], max: [1e5, 1e5, 1e5] }], jets: [poison] }, /start must be a number/],
    [{ ...box, jets: [poison, { at: [0.25, 0.25, 0.25], velocity: [1e6, 0, 0], radius: 1e6, start: 0, stop: 1 }] }, /start must be a number/],
    [{ ...box, jets: [{ ...poison, start: 0, stop: 'later' }] }, /stop must be a number/],
    [{ ...box, jets: [{ ...poison, start: NaN }] }, /start must be a number/],
    [{ ...box, jets: [{ ...poison, start: 0, radius: Infinity }] }, /radius must be a number/],
    [{ ...box, fills: [{ centre: [0.25, 0.25, 0.25], radius: Infinity }] }, /radius a number/],
  ];
  for (const [settings, want] of cases) {
    const e = await rejectsWith('setting_type', () => cookIt(g => { g.liquid('w', [], settings); }));
    assert.match(e.message, want, e.message);
  }
  // (and the huge jet alone, a need far past the capacity, is refused as it was)
  await rejectsWith('setting_range', () => cookIt(g => { g.liquid('w', [], { ...box, jets: [{ at: [0.25, 0.25, 0.25], velocity: [1e6, 0, 0], radius: 1e6, start: 0, stop: 1 }] }); }));
});

test('the solver emits at most its capacity in one call, and refuses a fill of more than eight times it', { skip: !GPU && 'needs a GPU', timeout: 120000 }, async () => {
  // (in a child with a time limit: before, an emit of 1e15 particles looped some 1.5e10 dispatches, and a fill 100 km
  // across built its blocks for ever)
  const dir = tempDir(), script = join(dir, 'solver.mjs');
  writeFileSync(script, `const { getGpu } = await import(${JSON.stringify(join(SRC, 'index.js'))});
const { createLiquid } = await import(${JSON.stringify(join(SRC, 'solvers/liquid.js'))});
const gpu = await getGpu(), sim = createLiquid(gpu.renderer, { nx: 10, ny: 10, nz: 10, dx: 0.05, origin: [0, 0, 0], particles: 4096 });
const out = {};
sim.emit({ centre: [0.25, 0.25, 0.25], half: [0.1, 0.1, 0.1], n: 1e15 }); await gpu.device.queue.onSubmittedWorkDone();
out.alive = (await sim.stats()).alive;
try { sim.fill({ min: [0, 0, 0], max: [1e5, 1e5, 1e5] }); out.fill = 'filled'; } catch (e) { out.fill = e.message; }
console.log(JSON.stringify(out)); process.exit(0);`);
  const r = spawnSync(process.execPath, [script], { encoding: 'utf8', timeout: 90000 });
  assert.equal(r.status, 0, `${r.signal ?? ''} ${r.stderr.slice(-400)}`);
  const out = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.ok(out.alive > 0 && out.alive <= 4096, JSON.stringify(out));
  assert.match(out.fill, /more than eight times the 4096 particles/, JSON.stringify(out));
});
