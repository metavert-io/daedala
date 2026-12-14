// Security round 15 (fields: work budgets): loops a setting or an input could make long in ops that had budgets, or none:
// each is now counted before it runs (or, for work only known as it goes, as it goes) and held to a budget no run of no
// length zeroes (geo/limits.js WORK_LIMITS), with what it holds counted against the node's memory. Each test here failed
// before its fix (but the cases that show real settings work as before).
//
//   - snowcover on a mesh: its rays (points x rays x occluders) and the occluders' ray trees (snowRays), whatever the hours;
//     the attributes it adds, held to the node's limits, and the trees, to its memory, before any is made;
//   - smoke: the cells its sources look at (sourceCells), before any is, its starting velocity's expressions on every face
//     (smokeInitial), and the rays its obstacles cast (obstacleRays, as they are cast), whatever the seconds;
//   - shallow: the cells its sources look at (sourceCells), counted with its run before the sources are looked at;
//   - crag: its field's samples as it meshes (cragField): every chunk's, every point's, the chunks looked for, the path's
//     search and the bucket grids;
//   - solidCells counts its rays for the op that calls it (work.add before each is cast) and the tree it builds;
//   - wind: its obstacles' ray up reaches past the meshes' top (it stopped at 1 km), counted as it is cast; its lee's scan
//     (windLee) and its shelter (windShelter) are counted before they run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { graph, cook } from '../../src/index.js';
import { WORK_LIMITS, nodeMemory } from '../../src/geo/limits.js';
import { solidCells } from '../../src/ops/obstacles.js';
import * as snowOp from '../../src/ops/snow.js';
import * as smokeOp from '../../src/ops/smoke.js';
import * as windOp from '../../src/ops/wind.js';
import { rejectsWith, tempDir } from './helpers.js';

const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));
const name = () => `f${Math.random().toString(36).slice(2)}`;
const cookIt = (build, limits) => cook(graph(name(), build), { cacheDir: tempDir(), force: true, ...(limits ? { limits } : {}) });
// the node `node` cooked with these limits, its inputs first as usual (their own budgets are not this test's)
async function cookNode(build, node, limits) {
  const g = graph(name(), build), cacheDir = tempDir();
  await cook(g, { cacheDir, targets: g.node(node).inputs });
  return cook(g, { cacheDir, targets: [node], limits });
}
// (a vanishing work multiplier: every budget is a few units, so whatever an op counts is refused; one that does not count
// runs on)
const PROBE = { work: 1e-9 };
// cooked, or the GPU is not here: what a run that passed its checks does
const cookedOrNoGpu = async (build, limits) => { try { await cookIt(build, limits); return 'cooked'; } catch (e) { return `${e.code}: ${e.message}`; } };
const okOrNoGpu = r => r === 'cooked' || r.startsWith('gpu_unavailable');
// Cook `build` (a graph function's body, as text) in a child process with no GPU: { code (the error's, or 'ok'), ms,
// message }. A run that is not refused at once is cut off after `timeout` ms (code null).
function inChild(build, limits = {}, timeout = 20000) {
  const code = `import { graph, cook } from ${JSON.stringify(INDEX)};
const g = graph('child', g => { ${build} });
const t = performance.now();
try { await cook(g, { cacheDir: ${JSON.stringify(tempDir())}, limits: ${JSON.stringify(limits)} }); console.log(JSON.stringify({ code: 'ok', ms: performance.now() - t })); }
catch (e) { console.log(JSON.stringify({ code: e.code ?? String(e), ms: performance.now() - t, message: String(e.message) })); }
process.exit(0);`;
  const r = spawnSync(process.execPath, ['--max-old-space-size=2048', '--input-type=module', '-e', code], { encoding: 'utf8', timeout, env: { ...process.env, DAEDALA_NO_GPU: '1' } });
  try { return JSON.parse(r.stdout.trim().split('\n').pop()); } catch { return { code: null, ms: timeout, message: `no answer (${r.signal ?? r.status}): ${r.stderr.slice(-200)}` }; }
}
const refusedAtOnce = (r, key, what) => {
  assert.equal(r.code, 'over_limit', `${what}: ${r.message}`);
  assert.ok(r.ms < 8000, `${what}: refused in ${r.ms} ms`);
  assert.match(r.message, new RegExp(`WORK_LIMITS\\.${key}\\b`), r.message);
};

// ------------------------------------------------------------------ snowcover on a mesh
const grid = (g, rows) => g.grid('m', { size: [10, 10], rows, cols: rows });
test('snowcover on a mesh counts its rays and its trees whatever the hours, before any tree is built', async () => {
  // (hours 0: no settling steps, but 484 points x 64 rays x 1 occluder, and the mesh's 882 triangles in its tree)
  const e = await rejectsWith('over_limit', () => cookIt(g => { g.snowcover('s', grid(g, 21), { hours: 0, rays: 64 }); }, PROBE));
  assert.match(e.message, /WORK_LIMITS\.snowRays/, e.message);
  assert.match(e.message, /484 points x 64 rays x 1 occluders/, e.message);
  // the count is exactly that: a budget of it passes, a hair less does not
  const units = snowOp.snowRayWork(484, 64, [{ nt: 882 }]);
  assert.equal(units, 484 * 64 + 4 * 882);
  await cookIt(g => { g.snowcover('s', grid(g, 21), { hours: 0, rays: 64 }); }, { work: units / WORK_LIMITS.snowRays * (1 + 1e-9) });
  await rejectsWith('over_limit', () => cookIt(g => { g.snowcover('s', grid(g, 21), { hours: 0, rays: 64 }); }, { work: units / WORK_LIMITS.snowRays * (1 - 1e-6) }));
  // (a million points, 64 rays and nine occluders, no hours: some 600 million rays, refused at once; before, they were cast)
  const r = inChild("const m = g.grid('m', { size: [100, 100], rows: 999, cols: 999 }); const b = k => g.box(`b${k}`, { size: [1, 1, 1], center: [0, 20 + k, 0] }); g.snowcover('s', [m, ...Array.from({ length: 8 }, (_, k) => b(k))], { hours: 0, rays: 64 });");
  refusedAtOnce(r, 'snowRays', 'a million points');
  // the largest real use: test/physics/snow.ts's box under a roof (16 rays), well within it
  const { values } = await cookIt(g => {
    const box = g.box('block', { size: [4, 4, 4], center: [0, 2, 0], divisions: 8 }), roof = g.box('roof', { size: [3, 0.2, 6], center: [-1.6, 6, 0] });
    g.snowcover('box_snow', [box, roof], { hours: 10, snowfall: 2, windSpeed: 0, temperature: -8, turbulence: 0.05, rays: 16 });
  });
  assert.ok(values.get('box_snow').detail.snow.points > 0);
});

test('snowcover on a mesh holds the attributes it adds, and its trees, to the node\'s limits before it makes them', async () => {
  // (484 points: their places, uvs, normals and four attributes are 5,808 values, more than these limits; before, made and
  // then found to hold too many)
  const e = await rejectsWith('over_limit', () => cookIt(g => { g.snowcover('s', grid(g, 21), { hours: 1, rays: 1 }); }, { values: 5000 }));
  assert.match(e.message, /would make 5808 values/, e.message);
  // (the same mesh fits 6,000 values, but its ray tree, some 56,000 as it is built, does not fit the node's memory of four
  // times that)
  const t = await rejectsWith('over_limit', () => cookIt(g => { g.snowcover('s', grid(g, 21), { hours: 1, rays: 1 }); }, { values: 6000 }));
  assert.match(t.message, /would (allocate|hold) .*ray tree/, t.message);
  // as before at the node's own limits
  const { values } = await cookIt(g => { g.snowcover('s', grid(g, 21), { hours: 1, rays: 1 }); });
  assert.equal(values.get('s').points.data('snow').length, 484);
});

// ------------------------------------------------------------------ smoke
test('smoke counts the cells its sources look at before any is looked at, whatever the seconds', async () => {
  // (one source as wide as the box: its box of 8,000 cells; seconds 0)
  const e = await rejectsWith('over_limit', () => cookIt(g => { g.smoke('s', [], { min: [0, 0, 0], max: [2, 2, 2], dx: 0.1, seconds: 0, sources: [{ at: [1, 1, 1], radius: 50 }] }); }, PROBE));
  assert.match(e.message, /WORK_LIMITS\.sourceCells/, e.message);
  assert.equal(smokeOp.sourceWork([{ at: [1, 1, 1], radius: 50 }], null, { dims: [20, 20, 20], min: [0, 0, 0], dx: 0.1 }).units, 8000);
  // source points too, each its own box
  const p = await rejectsWith('over_limit', () => cookIt(g => { g.smoke('s', g.points('src', { positions: Array.from({ length: 300 }, (_, i) => [1, 1, i / 150]), attribs: { radius: Array(300).fill(0.25) } }), { min: [0, 0, 0], max: [2, 2, 2], dx: 0.1, seconds: 0 }); }, PROBE));
  assert.match(p.message, /300 sources/, p.message);
  // (2,000 sources over a box of 8 million cells, no seconds: 16 billion cells looked at, refused at once; before, they were)
  const r = inChild("g.smoke('s', [], { min: [0, 0, 0], max: [20, 20, 20], dx: 0.1, seconds: 0, sources: Array.from({ length: 2000 }, () => ({ at: [10, 10, 10], radius: 1e9 })) });");
  refusedAtOnce(r, 'sourceCells', 'sources over every cell');
  // a vortex street's nine streaks (examples/wind/scenes/vortex.ts): their boxes of cells, far within the budget
  const streaks = Array.from({ length: 9 }, (_, k) => ({ at: [-0.9, (k - 4) * 0.22, 0.025], radius: 0.03 }));
  assert.ok(smokeOp.sourceWork(streaks, null, { dims: [240, 120, 2], min: [-1, -1.5, 0], dx: 0.025 }).units * 10 <= WORK_LIMITS.sourceCells);
});

test('smoke counts the rays its obstacles cast as they are cast, whatever the seconds, and the tree they are cast through', async () => {
  // (a box in a grid of 20 x 20 x 20 cells: 8,000 rays at least and its 12 triangles; seconds 0)
  const e = await rejectsWith('over_limit', () => cookIt(g => { g.smoke('s', [g.points('none', { positions: [] }), g.box('b', { size: [1, 1, 1] })], { min: [-1, -1, -1], max: [1, 1, 1], dx: 0.1, seconds: 0 }); }, PROBE));
  assert.match(e.message, /WORK_LIMITS\.obstacleRays/, e.message);
  // obstacles as scenes give them: as before
  const ok = await cookedOrNoGpu(g => { g.smoke('s', [g.points('none', { positions: [] }), g.box('b', { size: [1, 1, 1] })], { min: [-1, -1, -1], max: [1, 1, 1], dx: 0.1, seconds: 0.1 }); });
  assert.ok(okOrNoGpu(ok), ok);
});

test("smoke counts its starting velocity's expressions, each on every face of its axis, before they are evaluated", async () => {
  // (a Taylor-Green vortex's three expressions on a box of 20 x 20 x 2 cells; seconds 0)
  const initial = ['sin(x) * cos(y)', '-cos(x) * sin(y)', '0'];
  const e = await rejectsWith('over_limit', () => cookIt(g => { g.smoke('s', [], { min: [0, 0, 0], max: [2, 2, 0.2], dx: 0.1, seconds: 0, initial }); }, PROBE));
  assert.match(e.message, /WORK_LIMITS\.smokeInitial/, e.message);
  const w = smokeOp.initialWork(initial, [20, 20, 2]);
  assert.equal(w.units, 21 * 20 * 2 * w.terms[0] + 20 * 21 * 2 * w.terms[1] + 20 * 20 * 3 * w.terms[2]);
  // (a sum of 50,000 terms, some 100,000 nodes, on every face of a box of 50^3 cells: more than ten billion, refused at once;
  // before, they were evaluated)
  const r = inChild("const sum = n => (n === 1 ? 'x' : `(${sum(n >> 1)} + ${sum(n - (n >> 1))})`); g.smoke('s', [], { min: [0, 0, 0], max: [5, 5, 5], dx: 0.1, seconds: 0, initial: [sum(50000), '0', '0'] });");
  refusedAtOnce(r, 'smokeInitial', 'a long expression');
  // the largest real use (test/physics/smoke.ts's Taylor-Green vortex, 64 x 64 x 4 cells) far within it
  assert.ok(smokeOp.initialWork(initial, [64, 64, 4]).units * 10 <= WORK_LIMITS.smokeInitial);
});

// ------------------------------------------------------------------ shallow
const pond = "g.heightfield('h', { size: [100, 100], dx: 0.1, layers: { height: '0', water: '0.01' } })";
test('shallow counts the cells its sources look at, with its run, before any source is looked at', async () => {
  // (a source that covers no cell: refused for the work first, then for the source; before, the sources were looked at first)
  const e = await rejectsWith('over_limit', () => cookIt(g => { g.shallow('w', g.heightfield('h', { size: [4, 4], dx: 0.1, layers: { height: '0', water: '0.1' } }), { seconds: 0, sources: [{ at: [50, 50], radius: 0.01, flow: 1 }] }); }, PROBE));
  assert.match(e.message, /WORK_LIMITS\.sourceCells/, e.message);
  assert.match(e.message, /1 sources x 1600 cells/, e.message);
  // (5,000 sources over a million cells, no seconds: five billion cells looked at, refused at once; before, they were)
  const r = inChild(`g.shallow('w', ${pond}, { seconds: 0, sources: Array.from({ length: 5000 }, () => ({ at: [0, 0], radius: 1e9, flow: 0 })) });`);
  refusedAtOnce(r, 'sourceCells', 'sources over every cell');
  // the largest real use (a monsoon storm's ten downspouts over 288 x 288 cells) far within it, and as before
  assert.ok(10 * 288 * 288 * 10 <= WORK_LIMITS.sourceCells);
  const ok = await cookedOrNoGpu(g => { g.shallow('w', g.heightfield('h', { size: [4, 4], dx: 0.1, layers: { height: '0', water: '0.1' } }), { seconds: 0.1, sources: [{ at: [0, 0], radius: 0.3, flow: 0.01 }] }); });
  assert.ok(okOrNoGpu(ok), ok);
});

// ------------------------------------------------------------------ crag
const face = g => {
  const f = g.heightfield('face', { size: [60, 60], dx: 2, center: [0, 20], layers: { height: 'clamp(2.75 * z, 0, 110)' } });
  const vol = g.sdf('face_sdf', f, { dx: 2, box: [[-24, -6, -10], [24, 116, 50]], use: 'height' });
  const route = g.generate('route_line', { code: () => { const P = [], ids = []; for (let i = 0; i <= 20; i++) { const t = 4 + i * 1.2; P.push(0, 2.75 * t, t - 0.6); ids.push(i); } return { P, polys: [ids], closed: false }; } });
  return [vol, route];
};
// (the same, as text for a child process)
const FACE = "const f = g.heightfield('face', { size: [60, 60], dx: 2, center: [0, 20], layers: { height: 'clamp(2.75 * z, 0, 110)' } }); const vol = g.sdf('face_sdf', f, { dx: 2, box: [[-24, -6, -10], [24, 116, 50]], use: 'height' }); const route = g.generate('route_line', { code: () => { const P = [], ids = []; for (let i = 0; i <= 20; i++) { const t = 4 + i * 1.2; P.push(0, 2.75 * t, t - 0.6); ids.push(i); } return { P, polys: [ids], closed: false }; } });";
test("crag counts its field's samples as it meshes, beside its flows' steps", async () => {
  // (no flows: none of their steps, but the mesh's chunks, points and the path's search)
  const e = await rejectsWith('over_limit', () => cookNode(g => { g.crag('c', face(g), { band: [6, 8], lods: [{ dx: 1, reach: 6 }], chunk: 16, flows: { count: 0 } }); }, 'c', PROBE));
  assert.match(e.message, /WORK_LIMITS\.cragField/, e.message);
  // (a fine level, 131^3 samples a chunk: refused at the first chunk at work 1/1024; before, every chunk was sampled)
  const r = inChild(`${FACE} g.crag('c', [vol, route], { band: [6, 8], lods: [{ dx: 0.04, reach: 6 }], chunk: 128, flows: { count: 0 } });`, { work: 1 / 1024 });
  refusedAtOnce(r, 'cragField', 'a fine level');
  // (flows as wide as they may be: each segment put in some 700,000 cells of their bucket grid, counted first; before, put in)
  const w = inChild(`${FACE} g.crag('c', [vol, route], { band: [6, 8], lods: [{ dx: 1, reach: 6 }], chunk: 16, flows: { count: 8, width: [100, 100] } });`);
  assert.equal(w.code, 'over_limit', w.message);
  assert.ok(w.ms < 8000, `refused in ${w.ms} ms`);
  assert.match(w.message, /cragField|bucket grid/, w.message);
  // the largest real uses: test/physics/crag.ts measured 11.7 million samples, a stand-in for Icefall's headwall (its route
  // of 914 m and its levels) 147.5 million: within the budget, the larger fourteen times over
  assert.ok(10 * 147.5e6 <= WORK_LIMITS.cragField);
  const { values } = await cookIt(g => { g.crag('c', face(g), { band: [6, 8], lods: [{ dx: 1, reach: 6 }], chunk: 16, flows: { count: 8 } }); });
  assert.ok(values.get('c').primCount > 0);
});

// ------------------------------------------------------------------ solidCells
const boxGeo = async (h, y) => (await cookIt(g => { g.box('b', { size: [2, h, 2], center: [0, y, 0] }); })).values.get('b');
test('solidCells counts the rays it casts for the op that calls it, before each is cast, and the tree it builds', async () => {
  const small = await boxGeo(1, 0.5), opts = { dims: [6, 6, 6], min: [-1.3, -0.7, -1.3], dx: 0.4 };
  let total = 0;
  const cells = solidCells(small, { ...opts, work: { add(n) { total += n; } } });
  // the same cells as with no counter
  assert.deepEqual([...cells], [...solidCells(small, opts)]);
  // 12 triangles; a ray up from every cell, one more for each face it crosses: 25 columns over the box (two cells under it
  // three rays each, two in it two, two above it one) and 11 beside it (one each)
  assert.equal(total, 12 + 25 * (2 * 3 + 2 * 2 + 2 * 1) + 11 * 6);
  // a counter that stops it stops it before the next ray is cast
  let cast = 0;
  assert.throws(() => solidCells(small, { ...opts, work: { add(n) { if ((cast += n) > 100) throw new Error('enough'); } } }), /enough/);
  assert.equal(cast, 101);
  // and the tree it builds is held to the node's memory first
  assert.throws(() => solidCells(small, { ...opts, mem: nodeMemory({ values: 300 }, 'test') }), e => e.code === 'over_limit' && /ray tree/.test(e.message));
});

// ------------------------------------------------------------------ wind
test("wind's obstacle cells: the ray up reaches past a mesh taller than a kilometre, and its rays are counted", async () => {
  const { meshSolids } = windOp;
  assert.equal(typeof meshSolids, 'function');
  const tall = await boxGeo(3000, 1500), ctx = nodeMemory(null, 'wind');
  let rays = 0;
  const work = { add(n) { rays += n; } };
  // (a box of 4 x 4 x 4 cells, 1 m across and 500 m up, at the tall box's foot: the four columns inside it, every cell of
  // them solid; before, a cell's ray ended a kilometre up, inside the box, and read it as outside)
  const { solid, count } = await meshSolids(ctx, tall, [4, 4, 4], [-2, 0, -2], 1, 500, work);
  assert.equal(count, 16, 'inside the tall box');
  assert.equal(solid.reduce((a, b) => a + b, 0), 16);
  assert.ok(rays >= 12 + 64, `rays counted: ${rays}`);
  // obstacles within a kilometre: as before (a box 1 m tall: the cells of its four columns below a metre)
  const low = await boxGeo(1, 0.5), r2 = await meshSolids(ctx, low, [4, 4, 4], [-2, 0, -2], 1, 0.3, work);
  assert.equal(r2.count, 4 * 3);
});

test("wind counts its lee's scan and its shelter's before they run, and its obstacles' rays", () => {
  const hill = "g.heightfield('hill', { size: [128, 128], dx: 4, layers: { height: '40 * exp(-(x * x + z * z) / 2000)' } })";
  // (a reach of a billion kilometres: every column scans it upwind in half cells, on the GPU; before, it was asked to)
  refusedAtOnce(inChild(`g.wind('w', ${hill}, { reach: 1e12 });`), 'windLee', 'a vast reach');
  // (a shelterReach of a million kilometres: every cell of the field scans it upwind, a cell at a time)
  refusedAtOnce(inChild(`g.wind('w', ${hill}, { shelterReach: 1e9 });`), 'windShelter', 'a vast shelterReach');
  // (obstacles: their rays, counted as they are cast)
  refusedAtOnce(inChild(`g.wind('w', [${hill}, g.box('rock', { size: [10, 30, 10] })], { dx: 4 });`, { work: 1e-4 }), 'obstacleRays', 'obstacles');
  // the largest real use (test/physics/wind-terrain.ts: 6.1 million steps of the lee's scan, 256,000 shelter samples) far within
  const scan = windOp.windScans(32 * 32, 32 * 32, { dx: 4, reach: 1200, hdx: 4, shelterReach: 100 });
  assert.deepEqual(scan, { lee: [32 * 32 * 600, 600], shelter: [32 * 32 * 25, 25] });
  assert.ok(6.144e6 * 10 <= WORK_LIMITS.windLee && 256000 * 10 <= WORK_LIMITS.windShelter);
  // and as before with the default reaches
  const r = inChild(`g.wind('w', ${hill}, {});`);
  assert.equal(r.code, 'gpu_unavailable', r.message);
});
