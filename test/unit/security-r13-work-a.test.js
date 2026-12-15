// Security round 13 (work budgets, part one): the loops a setting drives in snowcover and drift, the streets' walk and
// its worn routes, crag's flows and colonize are counted before they run (colonize as it grows) and held to their budgets
// (geo/limits.js WORK_LIMITS), which a cook's own limits.work multiplies (at most 64) and nothing else raises. Each test here
// failed before its budget (the cases at the largest real use, which show they still run, say so).
//
//   - snowcover and drift: steps x cells (a small field counted as 65,536) within 2^36; on a mesh, points x its settling
//     steps of ten minutes within 2^32;
//   - the walk: walkers x steps within 2^28, cells x steps within 2^36, and the worn routes read after it, routes x cells,
//     within 2^28;
//   - crag: flows x the steps each may take (maxLength / step) within 2^20;
//   - colonize: live attraction points + nodes, summed over its iterations, within 2^25; its setup lists each point's
//     children in one pass (it scanned every pair), and it stops at the first iteration that changes nothing, with the same
//     growth (detail.colonize.iterations: those run; asked: those asked for).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { graph, cook } from '../../src/index.js';
import { wornPaths } from '../../src/city/streets.js';
import { GEO_LIMITS } from '../../src/geo/limits.js';
import * as snow from '../../src/ops/snow.js';
import * as crag from '../../src/solvers/crag.js';
import { rejectsWith, tempDir } from './helpers.js';

const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));
const name = () => `w${Math.random().toString(36).slice(2)}`;
const cookIt = (build, work) => cook(graph(name(), build), { cacheDir: tempDir(), ...(work !== undefined ? { limits: { work } } : {}) });
// (a tight budget: the cook's own work, which multiplies every one; the units asked are then far from the real budget)
const TIGHT = 1 / 1024;
// a budget check that passed: the cook ran (with a GPU), or reached the GPU and found none (without one)
async function passesBudget(build, work) {
  try { await cookIt(build, work); return 'cooked'; } catch (e) { if (e.code === 'gpu_unavailable') return 'reached the GPU'; throw e; }
}

// ------------------------------------------------------------------ snowcover and drift
// a small field (8 x 8 cells, counted as 65,536): steps = hours x 3600 / dt
const field = g => g.heightfield('f', { size: [8, 8], dx: 1, layers: { height: '0.1 * x' } });
test('snowcover and drift: steps x cells within their budget, counted before anything is made or the GPU is asked for', async () => {
  // at work 1/1024 the budget is 2^26 = 1024 steps of a small field: 1025 steps are over, 1024 are not
  for (const op of ['snowcover', 'drift']) {
    const e = await rejectsWith('over_limit', () => cookIt(g => g[op]('s', field(g), { hours: 1.025, dt: 3.6, windSpeed: 0 }), TIGHT));
    assert.match(e.message, /1025 steps/, e.message);
    assert.match(e.message, /WORK_LIMITS\.snowSteps/);
    assert.ok(['cooked', 'reached the GPU'].includes(await passesBudget(g => g[op]('s', field(g), { hours: 1.024, dt: 3.6, windSpeed: 0 }), TIGHT)));
  }
  // the largest real use: a day and a half at five minutes over a 640 x 640 window (432 x 409,600), at work 1
  assert.ok(snow.snowWork(snow.snowSteps({ hours: 36, dt: 300 }), 640 * 640) <= 2 ** 36);
  assert.equal(snow.snowWork(snow.snowSteps({ hours: 36, dt: 300 }), 640 * 640), 432 * 409600);
  // the schema's most (90 days at 0.01 s over a small field) is refused at once at work 1
  await rejectsWith('over_limit', () => cookIt(g => g.drift('s', field(g), { hours: 2160, dt: 0.01, windSpeed: 0 })));
});

test('snowcover on a mesh: points x its settling steps within their budget, before anything is made', async () => {
  // a 1,000-point mesh; at work 1/1024 the budget is 2^22 = 4,194,304: 700 hours (4,200 steps) are over, 699 (4,194) not
  const mesh = g => g.grid('m', { size: [10, 10], rows: 24, cols: 39 });
  const e = await rejectsWith('over_limit', () => cookIt(g => g.snowcover('s', mesh(g), { hours: 700, snowfall: 1, windSpeed: 0, rays: 1 }), TIGHT));
  assert.match(e.message, /1000 points x 4200 steps/, e.message);
  const { values } = await cookIt(g => g.snowcover('s', mesh(g), { hours: 699, snowfall: 1, windSpeed: 0, rays: 1 }), TIGHT);
  assert.equal(values.get('s').detail.snow.points, 1000);
});

// ------------------------------------------------------------------ the walk and its worn routes
const places = n => Array.from({ length: n }, (_, i) => ({ x: 20 + (i * 37) % 260, z: 20 + (i * 53) % 260, weight: 1 }));
test('the walk: walkers x steps, cells x steps and routes x cells within their budgets, before the walk starts', () => {
  const box = [0, 0, 300, 300], tight = { ...GEO_LIMITS, work: TIGHT };   // 75 x 75 cells of 4 m (a node's limits, as a cook gives them)
  // walkers x steps: 40 x 6554 is over 2^18, 40 x 6553 is not
  let e = null;
  try { wornPaths({ places: places(3), box, cell: 4, walkers: 40, steps: 6554, seed: 1, limits: tight }); } catch (x) { e = x; }
  assert.equal(e?.code, 'over_limit'); assert.match(e.message, /40 walkers x 6554 steps/); assert.match(e.message, /WORK_LIMITS\.walkers/);
  assert.ok(wornPaths({ places: places(3), box, cell: 4, walkers: 40, steps: 6553, seed: 1, limits: tight }).wear);
  // cells x steps: 400 x 400 cells of 1 m for 420 steps is over 2^26, 419 is not (two places: one route)
  const wide = [0, 0, 400, 400];
  e = null;
  try { wornPaths({ places: places(2), box: wide, cell: 1, walkers: 4, steps: 420, seed: 1, limits: tight }); } catch (x) { e = x; }
  assert.equal(e?.code, 'over_limit'); assert.match(e.message, /WORK_LIMITS\.walkGrid/);
  assert.ok(wornPaths({ places: places(2), box: wide, cell: 1, walkers: 4, steps: 419, seed: 1, limits: tight }).wear);
  // routes x cells: 47 routes over 75 x 75 cells is over 2^18, 46 are not
  const pl = places(11), pairs = [];
  for (let a = 0; a < 11; a++) for (let b = a + 1; b < 11; b++) pairs.push([a, b]);
  e = null;
  try { wornPaths({ places: pl, routes: pairs.slice(0, 47), box, cell: 4, walkers: 4, steps: 20, seed: 1, limits: tight }); } catch (x) { e = x; }
  assert.equal(e?.code, 'over_limit'); assert.match(e.message, /47 routes/); assert.match(e.message, /WORK_LIMITS\.routes/);
  assert.ok(wornPaths({ places: pl, routes: pairs.slice(0, 46), box, cell: 4, walkers: 4, steps: 20, seed: 1, limits: tight }).paths);
  // the most the schema allows (100,000 walkers for 10 million steps) is refused at once, through the op too
  e = null;
  try { wornPaths({ places: places(3), box, cell: 4, walkers: 100000, steps: 10000000, seed: 1 }); } catch (x) { e = x; }
  assert.equal(e?.code, 'over_limit');
});

test('the walk at its largest real use (a village: 60 walkers for 4,000 steps over 320 x 320 cells, 102 routes) runs', () => {
  let s = 1; const R = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const houses = Array.from({ length: 46 }, () => { const rr = Math.abs((R() + R() + R() - 1.5) / 1.5) * 330, a = R() * 6.283; return { x: Math.cos(a) * rr, z: Math.sin(a) * rr, weight: 1 }; });
  const fields = [0, 1, 2, 3, 4].map(k => ({ x: Math.cos(k) * 600, z: Math.sin(k) * 600, weight: 1 })), exits = [0, 1, 2, 3].map(k => ({ x: Math.cos(k * 1.6) * 560, z: Math.sin(k * 1.6) * 560, weight: 3 }));
  const pl = [...houses, { x: 40, z: 30, weight: 4 }, { x: 0, z: 0, weight: 5 }, ...fields, ...exits], trips = [], routes = [];
  houses.forEach((_, i) => { trips.push([i, 46, 3], [i, 47, 3]); fields.forEach((__, f) => trips.push([i, 48 + f, 1])); exits.forEach((__, x) => trips.push([i, 53 + x, 1])); routes.push([i, 47], [i, 46]); });
  routes.push([46, 47]); fields.forEach((_, f) => routes.push([47, 48 + f])); exits.forEach((_, x) => routes.push([47, 53 + x]));
  const r = wornPaths({ places: pl, trips, routes, box: [-800, -800, 800, 800], cell: 5, walkers: 60, steps: 4000, attraction: 2.2, decay: 4000, seed: 2 });
  assert.equal(r.wear.nx * r.wear.nz, 102400); assert.equal(routes.length, 102);
  assert.ok(r.paths.length > 50);
});

// ------------------------------------------------------------------ crag
const face = g => {
  const f = g.heightfield('face', { size: [60, 60], dx: 2, center: [0, 20], layers: { height: 'clamp(2.75 * z, 0, 110)' } });
  const vol = g.sdf('face_sdf', f, { dx: 2, box: [[-24, -6, -10], [24, 116, 50]], use: 'height' });
  const route = g.generate('route_line', { code: () => { const P = [], ids = []; for (let i = 0; i <= 20; i++) { const t = 4 + i * 1.2; P.push(0, 2.75 * t, t - 0.6); ids.push(i); } return { P, polys: [ids], closed: false }; } });
  return [vol, route];
};
test("crag: its flows' steps within their budget, before any is traced", async () => {
  // at work 1/1024 the budget is 2^10 = 1024: 8 flows of up to ceil(77 / 0.6) = 129 steps are over, ceil(76.6 / 0.6) = 128 not
  const e = await rejectsWith('over_limit', () => cookIt(g => g.crag('c', face(g), { band: [6, 8], lods: [{ dx: 1, reach: 6 }], chunk: 16, flows: { count: 8, maxLength: 77 } }), TIGHT));
  assert.match(e.message, /8 flows x 129 steps/, e.message); assert.match(e.message, /WORK_LIMITS\.crag/);
  await cookIt(g => g.crag('c', face(g), { band: [6, 8], lods: [{ dx: 1, reach: 6 }], chunk: 16, flows: { count: 8, maxLength: 76.6 } }), TIGHT);
  // the largest real use (60 flows of up to 160 m in steps of 0.6 m: 16,020), and the schema's most, at work 1
  assert.equal(crag.flowWork({ count: 60, maxLength: 160 }), 60 * 267);
  assert.ok(crag.flowWork({ count: 60, maxLength: 160 }) <= 2 ** 20);
  await rejectsWith('over_limit', () => cookIt(g => g.crag('c', face(g), { band: [6, 8], lods: [{ dx: 1, reach: 6 }], chunk: 16, flows: { count: 1000, maxLength: 2000, step: 0.1 } })));
});

// ------------------------------------------------------------------ colonize
const tree = (g, iterations, n = 400) => {
  const seed = g.generate('trunk', { code: () => ({ P: [0, 0, 0, 0, 0.1, 0, 0, 0.2, 0], attribs: { parent: { type: 'i32', data: [-1, 0, 1] } } }) });
  const crown = g.generate('crown', { params: { n }, code: ({ randf, params }) => { const P = []; for (let i = 0; i < params.n; i++) P.push((randf(i) - 0.5) * 1.2, 1 + randf(i + 0.5) * 0.6, (randf(i + 0.25) - 0.5) * 1.2); return { P }; } });
  return g.colonize('grown', [seed, crown], { step: 0.05, influence: 1.5, reach: 0.1, iterations, wander: 0 });
};
test('colonize: live attraction points and nodes, summed over its iterations, within its budget as it grows', async () => {
  // the first iteration looks at 400 points and 3 nodes: a budget of 402 stops it before it starts, 403 before the second
  await rejectsWith('over_limit', () => cookIt(g => { tree(g, 80); }, 402 / 2 ** 25));
  const e = await rejectsWith('over_limit', () => cookIt(g => { tree(g, 80); }, 403 / 2 ** 25));
  assert.match(e.message, /WORK_LIMITS\.colonize/);
  // the real uses run at work 1: this tree, and the densest built-in coral
  const { values } = await cookIt(g => { tree(g, 80); g.coral('dense', { form: 'tabular', size: 0.8, seed: 7, density: 8, output: 'graph' }); });
  assert.ok(values.get('grown').pointCount > 400 && values.get('dense').pointCount > 15000);
});

test('colonize stops at the first iteration that changes nothing: the same growth, the iterations it ran', async () => {
  const { values } = await cookIt(g => { const a = tree(g, 80); void a; });
  const long = (await cookIt(g => { tree(g, 4000); })).values.get('grown'), short = values.get('grown');
  assert.deepEqual([...long.P], [...short.P], 'the same nodes');
  assert.deepEqual([...long.points.data('parent')], [...short.points.data('parent')]);
  assert.deepEqual([...long.points.data('age')], [...short.points.data('age')]);
  const d = long.detail.colonize;
  assert.equal(d.asked, 4000); assert.ok(d.iterations < 80, `it ran ${d.iterations}`); assert.equal(d.iterations, short.detail.colonize.iterations);
  assert.equal(d.grewLastIteration, 0);
});

test("colonize's setup lists each point's children in one pass: a long starting graph is set up at once", () => {
  // 250,000 points in a chain and no attraction points: one iteration. (It compared every pair: some 3 * 10^10 steps.)
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import { graph, cook } from ${JSON.stringify(INDEX)};
const g = graph('chain', g => {
  const c = g.generate('c', { code: () => { const n = 250000, P = new Float32Array(n * 3), parent = new Int32Array(n); for (let i = 0; i < n; i++) { P[i * 3 + 1] = i * 0.01; parent[i] = i - 1; } return { P: Array.from(P), attribs: { parent: { type: 'i32', data: Array.from(parent) } } }; } });
  g.colonize('grown', [c, g.points('none', { positions: [[0, 9999, 0]] })], { iterations: 1, reach: 0.001, influence: 0.001 });
});
const t0 = performance.now();
const { values } = await cook(g, { cacheDir: ${JSON.stringify(tempDir())} });
console.log(JSON.stringify({ ms: performance.now() - t0, n: values.get('grown').pointCount }));`], { encoding: 'utf8', timeout: 60000, env: { ...process.env, DAEDALA_NO_GPU: '1' } });
  const out = JSON.parse(r.stdout.trim().split('\n').pop() || '{}');
  assert.equal(out.n, 250000, r.stderr.slice(-300));
  assert.ok(out.ms < 8000, `set up in ${Math.round(out.ms)} ms`);
});

// ------------------------------------------------------------------ the one raise
test("the cook's own limits.work raises every budget (at most 64x); nothing else does", () => {
  // drift over a small field for 90 days in steps of 2^k: 2^21 steps are twice the budget at work 1, 2^27 twice the budget
  // at work 64. Without a GPU, a cook that passes its budget reaches the GPU and stops there, so the check is seen without
  // running the steps.
  const at = (steps, work) => {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import { graph, cook } from ${JSON.stringify(INDEX)};
const g = graph('d', g => { g.drift('s', g.heightfield('f', { size: [8, 8], dx: 1, layers: { height: 'x' } }), { hours: 2160, dt: ${2160 * 3600 / steps}, windSpeed: 0 }); });
try { await cook(g, { cacheDir: ${JSON.stringify(tempDir())}${work === undefined ? '' : `, limits: { work: ${work} }`} }); console.log('cooked'); } catch (e) { console.log(e.code); }`], { encoding: 'utf8', timeout: 60000, env: { ...process.env, DAEDALA_NO_GPU: '1' } });
    return r.stdout.trim().split('\n').pop();
  };
  assert.equal(at(2 ** 21), 'over_limit', 'over its budget at work 1');
  assert.equal(at(2 ** 21, 1.5), 'over_limit', '1.5x is not enough');
  assert.equal(at(2 ** 21, 64), 'gpu_unavailable', 'within it at work 64');
  assert.equal(at(2 ** 27, 64), 'over_limit', 'twice the budget at work 64');
  assert.equal(at(2 ** 27, 1e9), 'over_limit', 'work above 64 is 64');
});
