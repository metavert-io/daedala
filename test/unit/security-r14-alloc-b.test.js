// Security round 14 (memory, b): ops that allocated their working buffers (typed arrays, a solver's, the GPU's) from their
// settings or inputs before anything counted them, or counted their output only after the solver was made. Each now
// counts what it is about to hold against the node's limits (its output with plannedFits; its own arrays and its solver's
// buffers with ctx.alloc and ctx.reserve) before any of it is made or the GPU is asked for. Each test here failed before its
// fix (but the cases at the end of each, which show real settings work as before).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { rejectsWith, tempDir } from './helpers.js';

// limits far below the settings' maxima: an op that allocates before it checks runs on (and, with no GPU here, says the GPU
// is not there), or says "has" or "holds" after the fact; one that counts first says "would"
const TIGHT = { points: 1000, prims: 1000, vertices: 4000, values: 10000, chars: 10000 };
const name = () => `t${Math.random().toString(36).slice(2)}`;
const cookIt = (build, limits) => cook(graph(name(), build), { cacheDir: tempDir(), ...(limits ? { limits } : {}) });
async function refusedFirst(build, what, limits = TIGHT) {
  const e = await rejectsWith('over_limit', () => cookIt(build, limits));
  assert.match(e.message, /would/, `${what}: ${e.message}`);
  return e;
}
// cooked, or the GPU is not here: what an op that runs on the GPU does with settings it takes
const cookedOrNoGpu = async (build, limits) => { try { await cookIt(build, limits); return 'cooked'; } catch (e) { return `${e.code}: ${e.message}`; } };
const okOrNoGpu = r => r === 'cooked' || r.startsWith('gpu_unavailable');

// ------------------------------------------------------------------ wind
test('wind counts the box it solves, not only the volume it writes, before anything is made or the GPU is asked for', async () => {
  // (a 128 m field at dx 16 m and dy 0.1 m, 300 m up: a box of 8 x 3008 x 8 cells, its velocity alone 770,000 values, while
  // the volume it writes at dx is 8 x 19 x 8 and the node's output fits these limits)
  const e = await refusedFirst(g => { g.wind('w', g.heightfield('h', { size: [128, 128], dx: 16 }), { dx: 16, dy: 0.1, top: 300 }); }, 'wind');
  assert.match(e.message, /wind solver/, e.message);
  // a field as scenes give it, finer near the ground, or coarser up the column, with obstacles: as before
  for (const settings of [{ speed: 10 }, { dx: 8, dy: 4 }, { dx: 8, dy: 16 }]) {
    const r = await cookedOrNoGpu(g => { g.wind('w', g.heightfield('hill', { size: [256, 256], dx: 4, layers: { height: '40 * exp(-(x * x + z * z) / 2000)' } }), settings); });
    assert.ok(okOrNoGpu(r), `${JSON.stringify(settings)}: ${r}`);
  }
  const r = await cookedOrNoGpu(g => { g.wind('w', [g.heightfield('hill', { size: [128, 128], dx: 4 }), g.box('rock', { size: [10, 30, 10] })], { dx: 4 }); });
  assert.ok(okOrNoGpu(r), r);
});

// ------------------------------------------------------------------ combustion
test("combustion holds the volume it makes, and the solver's buffers, to the node's limits before the GPU is asked for", async () => {
  // (a box of 12 x 12 x 12 cells: its five layers fit these limits, the solver's buffers, some 70 values a cell, do not)
  const e = await refusedFirst(g => { g.combustion('fire', [], { min: [0, 0, 0], max: [1.2, 1.2, 1.2], dx: 0.1, seconds: 0.1 }); }, 'combustion');
  assert.match(e.message, /fire solver/, e.message);
  // (a box of 30 x 30 x 30 cells: 135,000 values in its five layers)
  await refusedFirst(g => { g.combustion('fire', [], { min: [0, 0, 0], max: [3, 3, 3], dx: 0.1, seconds: 0.1 }); }, 'combustion');
  // a pool fire as scenes give one: as before
  const r = await cookedOrNoGpu(g => { g.combustion('pool', [], { min: [-1, 0, -1], max: [1, 2.5, 1], dx: 0.1, seconds: 0.2, emitters: [{ a: [0, 0.05, 0], radius: 0.4, fuel: 4, heat: 2000 }] }); });
  assert.ok(okOrNoGpu(r), r);
});

// ------------------------------------------------------------------ boids
test("boids count the agents they make and the solver's buffers before the GPU is asked for", async () => {
  const spawn = (g, count) => g.scatter('spawn', g.box('vol', { size: [10, 4, 10] }), { count, seed: 2 });
  // (500 agents: their eleven numbers each fit these limits, the solver's hash of 16,384 buckets does not)
  const e = await refusedFirst(g => { g.boids('school', spawn(g, 500), { seconds: 0.1 }); }, 'boids');
  assert.match(e.message, /boids solver/, e.message);
  // (1,000 agents: 11,000 numbers)
  await refusedFirst(g => { g.boids('school', spawn(g, 1000), { seconds: 0.1 }); }, 'boids', { ...TIGHT, points: 2000 });
  // a school as scenes give one: as before
  const r = await cookedOrNoGpu(g => { g.boids('school', spawn(g, 300), { species: [{ maxSpeed: 1.2, cruise: 0.8, radius: 1.5, separation: 0.35 }], seconds: 0.5 }); });
  assert.ok(okOrNoGpu(r), r);
});

// ------------------------------------------------------------------ ocean
test('ocean holds its grid to the node\'s limits before it is made, and builds its quads straight into the topology', async () => {
  // (41 x 41 points: more than these limits; before, made and then found to have too many)
  await refusedFirst(g => { g.ocean('sea', { size: [40, 40], dx: 1 }); }, 'ocean');
  // the sea as scenes give it: the same grid, quads and attributes as before
  const { values } = await cookIt(g => { g.ocean('sea', { size: [40, 30], dx: 0.5, wind: 12, time: 3 }); });
  const sea = values.get('sea');
  assert.deepEqual([sea.pointCount, sea.primCount, sea.vertCount], [81 * 61, 80 * 60, 4 * 80 * 60]);
  assert.deepEqual(Array.from(sea.vertPoint.subarray(0, 8)), [0, 81, 82, 1, 1, 82, 83, 2]);
  assert.ok(sea.points.has('fold') && sea.points.has('foam') && sea.points.has('N') && sea.points.has('v'));
});

// ------------------------------------------------------------------ vat
const flapping = (g, seconds) => {
  const sheet = g.transform('up', g.grid('sheet', { size: [1, 1], rows: 4, cols: 4 }), { rotate: [90, 0, 0], translate: [0, 3, 0] });
  const pinned = g.wrangle('pinned', sheet, { reads: ['P'], writes: { pin: 'f32' }, code: ({ n, P, pin }) => { for (let i = 0; i < n; i++) pin[i] = P[i * 3 + 1] > 3.49 ? 1 : 0; } });
  return g.cloth('cloth', pinned, { seconds, wind: [0, 0, 4], bakeFps: 30 });
};
test('vat holds its texture to the node\'s limits before it makes it', async () => {
  // (a cloth of 25 points over 108 frames fits these limits; its texture, 25 x 108 texels of four channels, does not)
  const e = await refusedFirst(g => { g.vat('vat', flapping(g, 3.6), {}); }, 'vat');
  assert.match(e.message, /texture/, e.message);
  // a banner's VAT as scenes make one: as before
  const { values } = await cookIt(g => { g.vat('vat', flapping(g, 1), {}); });
  assert.deepEqual([values.get('vat').detail.vat.W, values.get('vat').detail.vat.H], [25, 30]);
});

// ------------------------------------------------------------------ pattern
test("pattern holds what it makes, and the solver's buffers, to the node's limits before the GPU is asked for", async () => {
  // (a texture of 64 x 64: u and v fit these limits, the start and the solver's buffers do not)
  const e = await refusedFirst(g => { g.pattern('p', { res: 64, steps: 10 }); }, 'pattern');
  assert.match(e.message, /pattern/, e.message);
  // (256 x 256: 131,072 values; over a mesh, the neighbours' lists of a sphere of 1,000 points)
  await refusedFirst(g => { g.pattern('p', { res: 256, steps: 10 }); }, 'pattern');
  await refusedFirst(g => { g.pattern('p', g.sphere('s', { radius: 1, rows: 20, cols: 40 }), { steps: 10 }); }, 'pattern', { ...TIGHT, vertices: 4000, values: 6000 });
  // markings as scenes give them: as before
  for (const build of [g => { g.pattern('p', { res: 64, steps: 200 }); }, g => { g.pattern('p', g.sphere('s', { radius: 1, rows: 24, cols: 48 }), { steps: 200, preset: 'spots' }); }]) {
    const r = await cookedOrNoGpu(build);
    assert.ok(okOrNoGpu(r), r);
  }
});

// ------------------------------------------------------------------ lightning
test("lightning counts a bolt's lattice before it is made, and the bolts' points before they are kept", async () => {
  const ground = g => g.heightfield('ground', { size: [320, 320], dx: 4, layers: { height: '15 * exp(-(x * x) / 4000)' } });
  // (a lattice of 80 x 102 x 80 sites: its potential alone 1.3 million values)
  const e = await refusedFirst(g => { g.lightning('bolt', ground(g), { cloudHeight: 400, radius: 30, seed: 2 }); }, 'lightning');
  assert.match(e.message, /lattice/, e.message);
  // bolts as scenes give them: as before
  const { values } = await cookIt(g => { const gr = ground(g); g.lightning('one', gr, { cloudHeight: 400, radius: 30, seed: 2 }); g.lightning('many', gr, { cloudHeight: 400, radius: 30, seed: 1, count: 6 }); });
  assert.ok(values.get('one').pointCount > 10 && values.get('many').detail.lightning.bolts === 6);
});

// ------------------------------------------------------------------ succession
const burn = (g, size = 60) => g.heightfield('burn', { size: [size, size], dx: 1, layers: { height: '0.02 * x', severity: 'clamp((10 - x) / 10, 0, 1)' } });
test('succession counts the model\'s grids, its yearly records and the plants it may make before it runs', async () => {
  // (a field of 60 x 60 m in patches of 2 m, at most a hundred plants: the model's grids, some 130 values a patch, are over
  // these limits)
  const e = await refusedFirst(g => { g.succession('plants', burn(g), { years: 5, maxPlants: 100 }); }, 'succession');
  assert.match(e.message, /succession/, e.message);
  // (the plants it may make: 10,000 alive at once with fifteen numbers each)
  await refusedFirst(g => { g.succession('plants', burn(g), { years: 5, maxPlants: 10000 }); }, 'succession', { ...TIGHT, points: 1e5, values: 1e5 });
  // regrowth as scenes give it: as before
  const { values } = await cookIt(g => { g.succession('plants', burn(g), { years: 12, at: 6 }); });
  assert.ok(values.get('plants').pointCount > 0);
});

// ------------------------------------------------------------------ mpm
test('mpm holds the particles it makes, its frames and the solver\'s grid to the node\'s limits before the GPU is asked for, with or without frames', async () => {
  const sand = (g, spacing) => g.fill('column', { shape: 'box', center: [0, 0.3, 0], size: [0.4, 0.6, 0.4], spacing, material: 'sand' });
  // (768 particles: not recorded, the solver's buffers for them are more than one array may hold here; recorded, their
  // frames are more values than these limits)
  for (const bakeFps of [0, 30]) await refusedFirst(g => { g.mpm('m', sand(g, 0.05), { min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5], dx: 0.05, seconds: 0.1, substeps: 40, bakeFps }); }, 'mpm', { ...TIGHT, points: 2000, values: 12000 });
  // (192 particles in a grid of 25 x 25 x 25 nodes: its momentum alone 62,500 values)
  const e = await refusedFirst(g => { g.mpm('m', sand(g, 0.1), { min: [-1, 0, -1], max: [1, 2, 1], dx: 0.1, seconds: 0.1, substeps: 20, bakeFps: 0 }); }, 'mpm');
  assert.match(e.message, /material solver/, e.message);
  // a sand column as scenes give it: as before
  const r = await cookedOrNoGpu(g => { g.mpm('collapse', sand(g, 0.05), { min: [-1, 0, -1], max: [1, 1, 1], dx: 0.05, seconds: 0.1, substeps: 40, bakeFps: 30 }); });
  assert.ok(okOrNoGpu(r), r);
});

// ------------------------------------------------------------------ cloth
test("cloth counts its solver's arrays (a tether from every point to every pin) before the solver is made, with or without frames", async () => {
  // (a sheet of 64 points pinned along its top two rows, 16 pins: 1,024 tethers of seven numbers in plain arrays)
  const sheet = g => g.wrangle('pinned', g.transform('up', g.grid('sheet', { size: [2, 2], rows: 7, cols: 7 }), { rotate: [90, 0, 0], translate: [0, 3, 0] }), { reads: ['P'], writes: { pin: 'f32' }, code: ({ n, P, pin }) => { for (let i = 0; i < n; i++) pin[i] = P[i * 3 + 1] > 3.7 ? 1 : 0; } });
  const e = await refusedFirst(g => { g.cloth('c', sheet(g), { seconds: 0.1 }); }, 'cloth');
  assert.match(e.message, /tethers/, e.message);
  // a banner as scenes give it: as before
  const { values } = await cookIt(g => { flapping(g, 1); });
  assert.equal(values.get('cloth').frames.times.length, 30);
});

// ------------------------------------------------------------------ rigid
test('rigid holds what it makes to the node\'s limits before the world is made, with or without frames', async () => {
  // (a flat piece the world cannot take, recording more frames than these limits: before, the world was made first and
  // refused the piece; now the frames are counted first)
  const flat = g => g.grid('plate', { size: [1, 1], rows: 1, cols: 1, center: [0, 1, 0] });
  await refusedFirst(g => { g.rigid('r', flat(g), { seconds: 20, fps: 60, bakeFps: 60 }); }, 'rigid');
  // (a ball of 1,452 points: its P and N fit these limits, with the v it gains they do not; no frames)
  const L = { points: 2000, prims: 2000, vertices: 8000, values: 10000, chars: 10000 };
  await refusedFirst(g => { g.rigid('r', g.sphere('ball', { radius: 0.5, rows: 30, cols: 50, center: [0, 1, 0] }), { seconds: 0.1 }); }, 'rigid', L);
  // a fall as scenes give it: as before
  const { values } = await cookIt(g => { g.rigid('fall', g.box('b', { size: [0.2, 0.2, 0.2], center: [0, 1, 0] }), { seconds: 1, fps: 60, bakeFps: 30 }); });
  assert.equal(values.get('fall').frames.times.length, 31);
});

// ------------------------------------------------------------------ the field simulations
const field = (g, n, dx = 10, height = '20 * exp(-(x * x + z * z) / (40000 * dx * dx / 100))') => g.heightfield('land', { size: [n * dx, n * dx], dx, layers: { height: height.replaceAll('dx', String(dx)) } });
test("erode and streampower hold the layers they add, and their solvers' buffers, to the node's limits before the GPU is asked for", async () => {
  // (48 x 48 cells: five layers, 11,520 values; 40 x 40: the layers fit, the solver's buffers, some 40 values a cell, do not)
  await refusedFirst(g => { g.erode('e', field(g, 48), { iterations: 10 }); }, 'erode');
  const e = await refusedFirst(g => { g.erode('e', field(g, 40), { iterations: 10 }); }, 'erode');
  assert.match(e.message, /erosion solver/, e.message);
  // (30 x 30 cells: ten layers fit, the stream-power solver's buffers do not)
  const f = await refusedFirst(g => { g.streampower('s', field(g, 30, 100), { years: 1e4, dt: 1000 }); }, 'streampower');
  assert.match(f.message, /stream-power solver/, f.message);
  // as scenes give them: as before
  for (const build of [g => { g.erode('e', field(g, 64), { iterations: 50, seaLevel: 0 }); }, g => { g.streampower('s', field(g, 64, 100), { years: 1e5, dt: 5000 }); }]) {
    const r = await cookedOrNoGpu(build);
    assert.ok(okOrNoGpu(r), r);
  }
});

test('climate counts its padded transform before it makes it: a thin field pads to a vast square', async () => {
  // (a field of 64 x 1 cells pads to a transform of 128 x 128, 32,768 values in each part)
  const e = await refusedFirst(g => { g.climate('c', g.heightfield('strip', { size: [6400, 100], dx: 100, layers: { height: '100' } }), {}); }, 'climate');
  assert.match(e.message, /transform/, e.message);
  // (and the layers it adds: 50 x 50 cells, five layers)
  await refusedFirst(g => { g.climate('c', field(g, 50, 200), {}); }, 'climate');
  // weather as scenes give it: as before
  const { values } = await cookIt(g => { g.climate('weather', field(g, 64, 200, '1500 * exp(-(x * x + z * z) / 2e7)'), { wind: 0, windSpeed: 12, upslope: true }); });
  assert.ok(values.get('weather').fields.get('terrain').layers.has('rainRate'));
});

test('hydrology counts its routing arrays, and its rivers before it traces them', async () => {
  // (40 x 40 cells: its four layers fit these limits, the routing's arrays, some 40 values a cell, do not)
  const e = await refusedFirst(g => { g.hydrology('h', field(g, 40), {}); }, 'hydrology');
  assert.match(e.message, /hydrology/, e.message);
  // (every cell a channel, smoothed six times: 64 points a cell, more than these limits)
  const L = { points: 4000, prims: 4000, vertices: 16000, values: 2e5, chars: 10000 };
  const r = await refusedFirst(g => { g.hydrology('h', field(g, 40, 10, '0.01 * x + 0.02 * abs(z)'), { minQ: 0, smooth: 6, edges: false, seaLevel: -1e9 }); }, 'hydrology', L);
  assert.match(r.message, /river reaches/, r.message);
  // rivers and lakes as scenes give them: as before
  const { values } = await cookIt(g => { g.hydrology('river', g.heightfield('valley', { size: [4000, 2000], dx: 20, layers: { height: '0.01 * (x + 2000) + 0.05 * abs(z)' } }), { rain: 1500, runoff: 0.6, minQ: 0.05, edges: false, seaLevel: 0.5 }); });
  assert.ok(values.get('river').detail.hydrology.rivers > 0);
});

test("uplift, firespread and glacier hold the layers they add, and their models' arrays, to the node's limits before they run", async () => {
  // (50 x 50 cells, four layers added; 40 x 40, seven; 26 x 26, fourteen)
  await refusedFirst(g => { g.uplift('u', field(g, 50, 100), {}); }, 'uplift');
  await refusedFirst(g => { g.firespread('f', field(g, 40, 2), { models: ['GR2'], ignitions: [[0, 0]], seconds: 60 }); }, 'firespread');
  await refusedFirst(g => { g.glacier('i', field(g, 26, 40, '3000 + 0.1 * z'), { ela: 3000, years: 50 }); }, 'glacier');
  // (30 x 30 cells: firespread's layers fit, its model's arrays, some forty values a cell, do not)
  const e = await refusedFirst(g => { g.firespread('f', field(g, 30, 2), { models: ['GR2'], ignitions: [[0, 0]], seconds: 60 }); }, 'firespread');
  assert.match(e.message, /fire model/, e.message);
  // as scenes give them: as before
  const { values } = await cookIt(g => {
    g.uplift('u', g.heightfield('f', { size: [8000, 8000], dx: 100 }), { seed: 3, plates: 6, rate: 2e-3, width: 1500 });
    g.firespread('burn', g.heightfield('ground', { size: [200, 100], dx: 2, layers: { height: '0.05 * x' } }), { models: ['GR2'], wind: { speed: 6, toward: 0 }, seconds: 300, ignitions: [[-80, 0]] });
  });
  assert.ok(values.get('burn').detail.firespread.cells > 0 && values.get('u').detail.uplift.plates === 6);
});

// ------------------------------------------------------------------ under the default limits
// (settings that asked for gigabytes before anything counted them: not run against an unfixed copy)
test('under the default limits: a thin field\'s climate, rivers on every cell, and a model of many species are refused at once', async () => {
  const t0 = Date.now();
  // (16,384 x 1 cells: a transform of 32,768 x 32,768, 8 GB in each part)
  const e = await rejectsWith('over_limit', () => cookIt(g => { g.climate('c', g.heightfield('strip', { size: [16384, 1], dx: 1 }), {}); }));
  assert.match(e.message, /would allocate/, e.message);
  // (1,024 x 1,024 cells, every one a channel, smoothed six times: 67 million points)
  const r = await rejectsWith('over_limit', () => cookIt(g => { g.hydrology('h', g.heightfield('slope', { size: [1024, 1024], dx: 1, layers: { height: '0.01 * x + 0.02 * abs(z)' } }), { minQ: 0, smooth: 6 }); }));
  assert.match(r.message, /would make/, r.message);
  // (300 species on a field of 2 km in patches of 1 m: each of three layers by species and patch, 1.2 billion values)
  const species = Object.fromEntries(Array.from({ length: 300 }, (_, k) => [`grass${k}`, { like: 'grass' }]));
  const s = await rejectsWith('over_limit', () => cookIt(g => { g.succession('p', g.heightfield('burn', { size: [2000, 2000], dx: 1, layers: { severity: '1' } }), { dx: 1, years: 2, species }); }));
  assert.match(s.message, /would/, s.message);
  assert.ok(Date.now() - t0 < 60000, 'refused at once');
});
