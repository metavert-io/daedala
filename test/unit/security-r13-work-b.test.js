// Security round 13, work budgets (rope, cables, shallow, strands' record, smoke and its probes): what a scene's settings ask
// these ops to do is counted from the settings and the input before the loop starts, and held to its budget
// (geo/limits.js WORK_LIMITS), so a param an agent sets cannot make a cook run for hours. Each test here failed before the
// budgets (cases that run past them are run in a child process with a timeout, since before they simply ran on).
//
//   - every budget holds at least ten times the largest real use (the tests, the examples, large scenes made with Daedala);
//   - settings past it fail at once with over_limit, naming the product, before the loop (or the GPU) starts;
//   - the count is the op's own, exactly: a budget of exactly that passes, a hair less fails;
//   - cook(g, { limits: { work: 64 } }) lifts a run that fails at work 1, and no further.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { graph, cook } from '../../src/index.js';
import * as L from '../../src/geo/limits.js';
import * as ropeOp from '../../src/ops/rope.js';
import * as cablesOp from '../../src/ops/cables.js';
import * as waterOp from '../../src/ops/water.js';
import * as smokeOp from '../../src/ops/smoke.js';
import * as strandsOp from '../../src/ops/strands.js';
import { tempDir } from './helpers.js';

const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));
const name = () => `w${Math.random().toString(36).slice(2)}`;
// Cook `build` (the body of a graph's function, as text) in a child process with no GPU: { code (the error's, or 'ok'),
// ms, message }. A run that is not refused at once is cut off after `timeout` ms (code null).
function inChild(build, limits = {}, timeout = 30000) {
  const code = `import { graph, cook } from ${JSON.stringify(INDEX)};
const g = graph('child', g => { ${build} });
const t = performance.now();
try { await cook(g, { cacheDir: ${JSON.stringify(tempDir())}, limits: ${JSON.stringify(limits)} }); console.log(JSON.stringify({ code: 'ok', ms: performance.now() - t })); }
catch (e) { console.log(JSON.stringify({ code: e.code ?? String(e), ms: performance.now() - t, message: String(e.message) })); }
process.exit(0);`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout, env: { ...process.env, DAEDALA_NO_GPU: '1' } });
  try { return JSON.parse(r.stdout.trim().split('\n').pop()); } catch { return { code: null, ms: timeout, message: `no answer (${r.signal ?? r.status}): ${r.stderr.slice(-200)}` }; }
}
// a cook's limits whose budget for `key` is `units` times f (f just over 1 passes an exact count, just under fails it)
const workFor = (key, units, f) => ({ work: units / L.WORK_LIMITS[key] * f });

// ------------------------------------------------------------------ the budgets and the largest real uses
test('each budget holds at least ten times the largest real use', () => {
  const W = L.WORK_LIMITS ?? {};
  const uses = {
    // a mountain route's fixed ropes: 2,439 nodes for 6 s at the defaults (60 fps, 24 substeps, 4 iterations)
    rope: ropeOp.ropeWork?.(2439, { seconds: 6, fps: 60, substeps: 24, iterations: 4 }).units,
    // test/physics/cables.ts's catenary: 81 nodes, 30 s, 60 substeps, 10 iterations
    cables: cablesOp.cablesWork?.(81, { seconds: 30, fps: 60, substeps: 60, iterations: 10 }).units,
    // test/physics/flood-obstacles.ts: 64,000 cells, 6,000 frames, 25 substeps
    shallow: waterOp.shallowWork?.(64000, 6000, 25).units,
    // test/physics/strouhal.ts's tunnel: 115,200 cells, 2,400 frames, 200 iterations; and its three probes
    smoke: smokeOp.smokeWork?.(115200, 2400, { substeps: 1, iterations: 200 }).units,
    smokeProbes: smokeOp.probeSearch ? 3 * smokeOp.probeSearch(2400, 60).terms : undefined,
    // test/physics/strands.ts's sway: 840 frames at 30 fps, recorded
    strandsRecord: strandsOp.recordWork?.(840, 30).units,
  };
  for (const [key, units] of Object.entries(uses)) {
    assert.ok(units > 0, `${key}: counted`);
    assert.ok(W[key] >= 10 * units, `${key}: ${W[key]} holds ${units} ten times (${(W[key] / units).toFixed(1)}x)`);
  }
});

// ------------------------------------------------------------------ past a budget: refused at once
const OVER = {
  rope: "g.rope('r', g.line('l', { from: [0, 5, 0], to: [10, 5, 0] }), { seconds: 3600, fps: 10000, substeps: 1000, iterations: 100 });",
  cables: "g.cables('c', g.line('l', { from: [0, 5, 0], to: [10, 5, 0] }), { segments: 1000, seconds: 3600, fps: 1000, substeps: 1000, iterations: 100 });",
  shallow: "g.shallow('w', g.heightfield('h', { size: [10, 10], dx: 0.1, layers: { height: '0', water: '0.1' } }), { seconds: 86400, fps: 1000, substeps: 100 });",
  smoke: "g.smoke('s', [], { min: [0, 0, 0], max: [1, 1, 1], dx: 0.05, seconds: 3600, fps: 10000, iterations: 10000 });",
  smokeProbes: "g.smoke('s', [], { min: [0, 0, 0], max: [1, 1, 1], dx: 0.05, seconds: 2, fps: 10000, iterations: 2, probes: Array.from({ length: 256 }, () => [0.5, 0.5, 0.5]) });",
  strandsRecord: "g.strands('t', g.points('p', { positions: [[0, 0, 0]] }), { seconds: 3600, fps: 1000, record: true });",
};
for (const [key, build] of Object.entries(OVER)) {
  test(`${key}: settings past its budget fail at once with over_limit, naming what they ask, before the work starts`, () => {
    const r = inChild(build);
    assert.equal(r.code, 'over_limit', `${key}: ${r.message}`);
    assert.ok(r.ms < 5000, `${key}: refused in ${r.ms} ms`);
    assert.match(r.message, new RegExp(`WORK_LIMITS\\.${key}\\b`), r.message);
    assert.match(r.message, /\d+ [a-z]+ x /, 'the product with its numbers');
  });
}

// ------------------------------------------------------------------ the count is exact
test('rope and cables: a budget of exactly what they count passes, a hair less fails', async () => {
  const line = g => g.line('l', { from: [0, 5, 0], to: [2, 5, 0] });
  // rope: 2 m at a segment of 0.5 m is 5 nodes; 1 s at 60 fps, 24 substeps, 4 iterations
  const ropeUnits = ropeOp.ropeWork?.(5, { seconds: 1, fps: 60, substeps: 24, iterations: 4 }).units ?? 1;
  const rope = f => cook(graph(name(), g => { g.rope('r', line(g), { segment: 0.5, seconds: 1 }); }), { cacheDir: tempDir(), force: true, limits: workFor('rope', ropeUnits, f) });   // (force: a node served from the cache does no work, so nothing is counted)
  assert.equal(ropeUnits, 5 * 60 * (32 + 24 * 7));
  await rope(1 + 1e-9);
  await assert.rejects(rope(1 - 1e-6), e => e.code === 'over_limit');
  // cables: 10 segments is 11 nodes; 1 s at 60 fps, 20 substeps, 2 iterations
  const cablesUnits = cablesOp.cablesWork?.(11, { seconds: 1, fps: 60, substeps: 20, iterations: 2 }).units ?? 1;
  const cables = f => cook(graph(name(), g => { g.cables('c', line(g), { segments: 10, seconds: 1 }); }), { cacheDir: tempDir(), force: true, limits: workFor('cables', cablesUnits, f) });
  assert.equal(cablesUnits, 11 * 60 * 20 * 5);
  await cables(1 + 1e-9);
  await assert.rejects(cables(1 - 1e-6), e => e.code === 'over_limit');
});

test('shallow, smoke, its probes and strands\' record: a budget of exactly what they count passes its check, a hair less fails', () => {
  const cases = [
    // 40 x 40 cells (counted as the floor), 60 frames, 4 substeps
    ['shallow', "g.shallow('w', g.heightfield('h', { size: [4, 4], dx: 0.1, layers: { height: '0', water: '0.1' } }), { seconds: 1, substeps: 4 });", waterOp.shallowWork?.(1600, 60, 4).units],
    // 20^3 cells (counted as the floor), 30 frames
    ['smoke', "g.smoke('s', [], { min: [0, 0, 0], max: [1, 1, 1], dx: 0.05, seconds: 1, fps: 30 });", smokeOp.smokeWork?.(8000, 30, { substeps: 1, iterations: 40 }).units],
    // (256 probes over 3,000 frames: their search is a larger share of its budget than the run is of smoke's, since one
    // multiplier scales every budget)
    ['smokeProbes', "g.smoke('s', [], { min: [0, 0, 0], max: [1, 1, 1], dx: 0.05, seconds: 3, fps: 1000, iterations: 2, probes: Array.from({ length: 256 }, () => [0.5, 0.5, 0.5]) });", smokeOp.probeSearch ? 256 * smokeOp.probeSearch(3000, 1000).terms : undefined],
    ['strandsRecord', "g.strands('t', g.points('p', { positions: [[0, 0, 0]] }), { seconds: 2, fps: 30, record: true });", strandsOp.recordWork?.(60, 30).units],
  ];
  for (const [key, build, units] of cases) {
    assert.ok(units > 0, `${key}: counted`);
    // (no GPU here: a run that passes its check goes on to ask for one)
    const pass = inChild(build, workFor(key, units, 1 + 1e-9)), fail = inChild(build, workFor(key, units, 1 - 1e-6));
    assert.equal(pass.code, 'gpu_unavailable', `${key} at its count: ${pass.message}`);
    assert.equal(fail.code, 'over_limit', `${key} under its count: ${fail.message}`);
  }
});

// ------------------------------------------------------------------ the one raise
test('cook(g, { limits: { work: 64 } }) lifts a run that fails at work 1, and no further than 64 times', () => {
  // smoke: 20^3 cells (counted as 65,536), 200,000 frames, 40 iterations: past its budget, within 64 times it
  const build = "g.smoke('s', [], { min: [0, 0, 0], max: [1, 1, 1], dx: 0.05, seconds: 20, fps: 10000 });";
  const units = smokeOp.smokeWork?.(8000, 200000, { substeps: 1, iterations: 40 }).units ?? 0;
  assert.ok(units > L.WORK_LIMITS?.smoke && units < 64 * L.WORK_LIMITS?.smoke, String(units));
  assert.equal(inChild(build).code, 'over_limit');
  assert.equal(inChild(build, { work: 64 }).code, 'gpu_unavailable', 'lifted: on to the GPU');
  // past 64 times the budget, a larger multiplier gives no more
  const past = "g.smoke('s', [], { min: [0, 0, 0], max: [1, 1, 1], dx: 0.05, seconds: 1000, fps: 10000 });";
  assert.equal(inChild(past, { work: 1e6 }).code, 'over_limit');
  // shallow the same way: 100 x 100 cells, 1,000 s at 60 fps, 2,000 substeps
  const sh = "g.shallow('w', g.heightfield('h', { size: [10, 10], dx: 0.1, layers: { height: '0', water: '0.1' } }), { seconds: 1000, substeps: 2000 });";
  assert.equal(inChild(sh).code, 'over_limit');
  assert.equal(inChild(sh, { work: 64 }).code, 'gpu_unavailable');
});
