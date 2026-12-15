// Security round 15 (growth): the ops that grow things (blades, ecoscatter, needles, coral, copytopoints' variants) and the
// solvers that grow and burn them (succession, firespread, lightning) each made something a setting or an input sizes
// before anything counted it: a node's output (plannedFits), the op's own arrays (ctx.alloc) or what its solver holds as it
// runs (ctx.reserve, or the account handed to the solver), or, for firespread's embers, the work (WORK_LIMITS). Each now
// counts it first. Each test here failed before its fix (but the cases in each that show real settings work as before).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { graph, cook } from '../../src/index.js';
import { Geometry } from '../../src/geo/geometry.js';
import { GEO_LIMITS, nodeMemory } from '../../src/geo/limits.js';
import { scatterArea } from '../../src/solvers/ecoscatter.js';
import { createSpread } from '../../src/solvers/firespread.js';
import { createSuccession } from '../../src/solvers/succession.js';
import { rejectsWith, tempDir } from './helpers.js';

const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));
// limits far below the settings' maxima: an op that makes its result before it checks says "has" or "holds" after the fact;
// one that checks first says "would"
const TIGHT = { points: 1000, prims: 1000, vertices: 4000, values: 10000, chars: 10000 };
const name = () => `g${Math.random().toString(36).slice(2)}`;
const cookIt = (build, limits) => cook(graph(name(), build), { cacheDir: tempDir(), ...(limits ? { limits } : {}) });
async function refused(build, limits, pattern = /would/) {
  const e = await rejectsWith('over_limit', () => cookIt(build, limits));
  assert.match(e.message, /would/, e.message);
  assert.match(e.message, pattern, e.message);
  return e;
}
// in a child with a time limit and a small heap (before the fixes these filled memory until the process died): the error's
// code and message, how long it took and the most memory it held, or 'stopped'
const cookChild = (build, { timeout = 60000, heap = 512, limits = null } = {}) => {
  const t = performance.now();
  const r = spawnSync(process.execPath, [`--max-old-space-size=${heap}`, '--input-type=module', '-e', `import { graph, cook } from ${JSON.stringify(INDEX)};
let out = { code: 'cooked' };
try { await cook(graph('big', ${build}), { cacheDir: process.argv[1]${limits ? `, limits: ${JSON.stringify(limits)}` : ''} }); } catch (e) { out = { code: e.code ?? String(e), message: e.message }; }
out.maxRSS = process.resourceUsage().maxRSS * 1024;
console.log(JSON.stringify(out));
process.exit(0);`, tempDir()], { encoding: 'utf8', timeout, env: { ...process.env, DAEDALA_NO_GPU: '1' } });
  const ms = performance.now() - t;
  if (r.status !== 0) return { code: `stopped (${r.signal ?? r.status})`, message: r.stderr.slice(-300), ms };
  return { ...JSON.parse(r.stdout.trim().split('\n').pop()), ms };
};
// an account that records what it is asked for (and holds it to limits, when given)
const spy = limits => { const asked = [], mem = nodeMemory(limits ?? GEO_LIMITS, 'spy'); return { asked, reserve(v, what) { asked.push([v, what]); mem.reserve(v, what); } }; };

// ------------------------------------------------------------------ blades
test('blades holds its blades to the node\'s limits before making them, and lays its quads straight into the topology', async () => {
  // (a hundred roots, blades of 64 rows of 3: 19,200 points; before, made and then found to have too many)
  const roots = (g, count) => g.scatter('roots', g.grid('patch', { size: [2, 2], rows: 2, cols: 2 }), { count, seed: 1 });
  const e = await refused(g => { g.blades('b', roots(g, 100), { rows: 64, cols: 3 }); }, TIGHT, /blades/);
  assert.match(e.message, /19200 points/, e.message);
  // blades as scenes give them: the same points, quads and attributes as before (the quads as setPolys lays them out)
  const { values } = await cookIt(g => { const r = roots(g, 400); g.blades('b3', r, { rows: 6, cols: 3 }); g.blades('b2', r, { rows: 9, cols: 2, profile: 'sword' }); });
  for (const [k, rows, cols] of [['b3', 6, 3], ['b2', 9, 2]]) {
    const b = values.get(k);
    assert.deepEqual([b.pointCount, b.primCount, b.vertCount], [400 * rows * cols, 400 * (rows - 1) * (cols - 1), 4 * 400 * (rows - 1) * (cols - 1)]);
    const quads = [];
    for (let i = 0; i < 400; i++) for (let r = 0; r < rows - 1; r++) for (let j = 0; j < cols - 1; j++) { const a = i * rows * cols + r * cols + j; quads.push([a, a + 1, a + cols + 1, a + cols]); }
    const want = new Geometry().setPolys(quads, true);
    assert.deepEqual([b.primStart, b.vertPoint, b.primClosed], [want.primStart, want.vertPoint, want.primClosed]);
    assert.equal(b.points.names().length, 13);
  }
});

// ------------------------------------------------------------------ ecoscatter
test('ecoscatter keeps no more plants than the node may have: the scatter stops before one more, not after all of them', async () => {
  // (a 100 m square at 1 m spacing, every site kept: 10,000 plants; before, up to SCATTER_MAX_SITES were kept, then found
  // to be too many)
  const land = g => g.heightfield('land', { size: [100, 100], dx: 2, layers: { vegetation: '1', biome: '4' } });
  const e = await refused(g => { g.ecoscatter('trees', land(g), { maxDensity: 1, spacing: 1 }); }, TIGHT, /would keep more than 1000 plants/);
  assert.match(e.message, /ecoscatter/, e.message);
  // the solver stops at what it is given, and a page's call (no most) is as before
  const o = { x0: 0, z0: 0, x1: 300, z1: 300, spacing: 3, seed: 2, density: () => 0.1 };
  const all = scatterArea(o);
  assert.ok(all.count > 2000);
  assert.deepEqual(scatterArea({ ...o, most: all.count }), all);
  await rejectsWith('over_limit', () => scatterArea({ ...o, most: all.count - 1 }));
  // a scatter as scenes give it: as before
  const { values } = await cookIt(g => {
    const l = g.heightfield('l', { size: [600, 400], dx: 4, layers: { height: '20 * sin(x / 60)', vegetation: 'clamp(0.5 + 0.5 * sin(z / 40), 0, 1)', biome: '2 + floor(clamp((x + 300) / 70, 0, 8))' } });
    g.ecoscatter('trees', l, { maxDensity: 0.05, spacing: 4, seed: 2 });
    g.ecoscatter('clumped', l, { maxDensity: 0.08, spacing: 2.5, clump: { size: 30, amount: 0.6 }, area: [-100, -100, 150, 120], seed: 5 });
  });
  assert.deepEqual([values.get('trees').pointCount, values.get('clumped').pointCount], [5972, 2033]);
});

// ------------------------------------------------------------------ needles
test("needles counts its cards as it makes them, before budget thins them, and holds the cards it keeps to the node's limits", async () => {
  // (a shoot of 20,000 points, every one thin: four sprays a point, 80,000 cards of nineteen numbers; before, every card was
  // made in plain arrays, and found too many only in the result, or thinned by budget and never counted at all)
  const shoot = (g, n) => g.generate('shoot', { params: { n }, code: ({ params: p }) => { const P = [], parent = [], pscale = []; for (let i = 0; i < p.n; i++) { P.push(i * 0.5, 1 + 0.1 * Math.sin(i), 0.2 * Math.cos(i * 0.3)); parent.push(i - 1); pscale.push(0.002); } return { P, attribs: { parent: { type: 'i32', data: parent }, pscale: { type: 'f32', data: pscale } } }; } });
  const limits = { points: 1e5, values: 2e5 };
  await refused(g => { g.needles('cards', shoot(g, 20000), { layers: 4, every: 0.01 }); }, limits, /cards/);
  await refused(g => { g.needles('cards', shoot(g, 20000), { layers: 4, every: 0.01, budget: 1000 }); }, limits, /cards/);
  // Polis's conifers (its scenes/trees.ts): the same cards as before
  const { values } = await cookIt(g => {
    for (const v of [{ name: 'spruce_0', species: 'subalpine', height: 21, seed: 3 }, { name: 'spruce_1', species: 'subalpine', height: 17, seed: 9 }, { name: 'fir_0', species: 'douglas', height: 25, seed: 5 }, { name: 'pine_0', species: 'ponderosa', height: 18, seed: 7 }]) {
      const grown = g.conifer(`${v.name}_grown`, [], { species: v.species, height: v.height, seed: v.seed });
      const nodes = g.treeskeleton(`${v.name}_nodes`, grown, { baseRadius: v.height / 85, tipRadius: 0.004, segmentGain: 0.03, rootFlare: 0.3, flareHeight: 0.5, smoothIterations: 2, minBranchRadius: 0.006, segmentPerRadius: 5, minSegment: 0.2, maxSegment: 0.8, collar: 1.25, maxExponent: 2.6, output: 'graph' });
      const style = v.species === 'ponderosa' ? 'tuft' : 'spray';
      g.needles(`${v.name}_cards`, nodes, { style, size: style === 'spray' ? [0.7, 1.1] : [0.5, 0.8], every: style === 'spray' ? 0.38 : 0.5, shoot: 0.014, layers: 1, tuftCards: 3, seed: v.seed });
    }
  });
  assert.deepEqual(['spruce_0', 'spruce_1', 'fir_0', 'pine_0'].map(k => values.get(`${k}_cards`).pointCount), [1918, 1361, 4712, 1992]);
});

// ------------------------------------------------------------------ coral
test("coral holds its colonies together, merged into one output, to the node's limits before it keeps each one", async () => {
  // (four sea whips of some six hundred points each: each fits these limits on its own, three of them do not; before, all
  // were merged, and the merge found to have too many)
  const reef = g => { g.coral('reef', g.points('roots', { positions: [[0, 0, 0], [2, 0, 0], [4, 0, 0], [6, 0, 0]] }), { form: 'whip', size: 0.6, seed: 1 }); };
  const e = await refused(reef, { points: 1500 }, /3 of 4 colonies/);
  assert.match(e.message, /coral/, e.message);
  // (and its colonies grown by colonize, each about a second at full density, counted as each starts against the budget one
  // colonize run has: here a 168th of it, so the fourth of six small colonies is one too many; before, as many as roots)
  const e2 = await rejectsWith('over_limit', () => cookIt(g => { g.coral('reef', g.generate('roots', { code: () => ({ P: [0, 0, 0, 3, 0, 0, 6, 0, 0, 9, 0, 0, 12, 0, 0, 15, 0, 0] }) }), { form: 'bushy', size: 0.4, density: 0.3, seed: 1 }); }, { work: 2e5 / 2 ** 25 }));
  assert.match(e2.message, /coral .*WORK_LIMITS\.colonize/, e2.message);
  // the same reef under the default limits: as before
  const { values } = await cookIt(reef);
  assert.deepEqual([values.get('reef').pointCount, values.get('reef').primCount], [2406, 241]);
});

// ------------------------------------------------------------------ copytopoints' variants
test("copytopoints splits a shape by its variants without a mask the shape's size for each, and counts the copies of its fields", async () => {
  // (a sheet of 40,950 quads, each its own variant; before, a mask of all of its prims for every one of them, 1.7 GB, and a
  // pass over the whole shape for each: ten seconds and 1.2 to 2.5 GB at its peak, for two copies)
  const many = cookChild(`g => {
    const shape = g.wrangle('tagged', g.grid('sheet', { size: [100, 100], rows: 4096, cols: 11 }), { reads: ['P'], writes: { v: 'f32' }, code: ({ n, v }) => { for (let i = 0; i < n; i++) v[i] = i; } });
    g.copytopoints('c', [shape, g.wrangle('t', g.points('p', { positions: [[0, 0, 0], [5, 0, 0]] }), { writes: { v: 'f32' }, code: ({ v }) => { v[0] = 0; v[1] = 4097; } })], { variant: 'v' });
  }`, { timeout: 60000 });
  assert.equal(many.code, 'cooked', JSON.stringify(many));
  assert.ok(many.maxRSS < 500e6, `held ${(many.maxRSS / 1e6).toFixed(0)} MB (about 100 MB now)`);
  // (a shape with a field and sixteen variants, sixteen targets: every variant a target picks gets its own copy of the field,
  // counted before it is made; before, every variant got one, picked or not, and none was counted)
  const grid = (g, kinds) => g.wrangle('gv', g.grid('g2', { size: [4, 4], rows: 9, cols: 9 }), { params: { kinds }, writes: { v: 'f32' }, code: ({ n, v, params }) => { for (let i = 0; i < n; i++) v[i] = (i * 7) % params.kinds; } });
  const targets = (g, n, kinds) => g.wrangle('t', g.points('p', { positions: Array.from({ length: n }, (_, i) => [5 * i, 0, 0]) }), { params: { kinds }, writes: { v: 'f32' }, code: ({ n: m, v, params }) => { for (let i = 0; i < m; i++) v[i] = i % params.kinds; } });
  await refused(g => { g.copytopoints('c', [g.merge('shape', [g.heightfield('hf', { size: [40, 40], dx: 1, layers: { height: 'x * 0.1' } }), grid(g, 16)]), targets(g, 16, 16)], { variant: 'v' }); }, { ...TIGHT, values: 3000 }, /fields/);
  // variants as scenes use them: the same copies as before (each piece what subset made of it)
  const { values } = await cookIt(g => { g.copytopoints('shared', [grid(g, 4), targets(g, 5, 4)], { variant: 'v' }); });
  const c = values.get('shared');
  assert.deepEqual([c.pointCount, c.primCount, c.vertCount], [416, 104, 416]);
});

// ------------------------------------------------------------------ succession
const burn = (g, size = 60) => g.heightfield('burn', { size: [size, size], dx: 1, layers: { height: '0.02 * x', severity: 'clamp((10 - x) / 10, 0, 1)' } });
test("succession counts each species' tables, kernels, seed grids and histories, and takes at most 4,096 species", async () => {
  // (4,097 new species: each looked up among all the others as the list is made, and each with its own tables)
  const species = n => Object.fromEntries(Array.from({ length: n }, (_, k) => [`sp${k}`, { like: k % 2 ? 'grass' : 'douglas' }]));
  await rejectsWith('setting_range', () => graph(name(), g => { g.succession('p', burn(g), { years: 1, species: species(4097) }); }));
  // (300 firs more on a 200 m field: each with its seed kernel's spectrum on a transform of 128 x 128, ten million values in
  // all, which nothing counted)
  const firs = Object.fromEntries(Array.from({ length: 300 }, (_, k) => [`fir${k}`, { like: 'douglas' }]));
  await refused(g => { g.succession('p', g.heightfield('burn', { size: [200, 200], dx: 2, layers: { severity: '0.8' } }), { years: 1, species: firs }); }, { values: 6e6 }, /seed kernel spectrum/);
});

test('succession\'s model counts the records it makes, its snags and morels, its pools and the lists read from them, on the account it is given', async () => {
  const sev = new Float32Array(120 * 120).map((_, c) => Math.min(1, Math.max(0, ((c % 120) - 20) / 40)));
  const before = Array.from({ length: 300 }, (_, k) => ({ x: (k * 37) % 118 + 1, z: (k * 53) % 118 + 1, species: ['douglas', 'ponderosa', 'lodgepole', 'aspen', 'subalpine'][k % 5], height: 6 + (k % 20), alive: true }));
  const make = mem => createSuccession({ nx: 120, nz: 120, dx: 1, severity: sev, before, seed: 3, maxPlants: 20000, ...(mem ? { mem } : {}) });
  // (an account too small for the records' first arrays: refused before they are made)
  const small = nodeMemory({ ...GEO_LIMITS, values: 50000 }, 'succession');
  const e = await rejectsWith('over_limit', () => make(small));
  assert.match(e.message, /records/, e.message);
  // (an account that keeps what it is asked: every kind of record is counted, at least as much as is made)
  const acct = spy(), sim = make(acct).run(30), A = sim.atArrays(20), plants = sim.plants;
  const asked = what => acct.asked.filter(([, w]) => w.includes(what)).reduce((t, [v]) => t + v, 0);
  const woody = plants.filter(p => p.origin !== 'fruit' && sim.species.find(s => s.name === p.species).form !== 'herb').length;
  assert.ok(asked("the woody plants' records") >= 13.5 * woody, `${asked("the woody plants' records")} for ${woody} records`);
  assert.ok(asked('the snags') >= 50 * sim.snags.length && sim.snags.length > 0);
  assert.ok(asked("the herb clumps' records") > 0 && asked("the herb clumps' heights") > 0);
  assert.ok(asked("the plants' arrays") >= 12.5 * plants.length && asked("every plant's record") >= 100 * plants.length);
  assert.ok(A.count > 0);
  // the same run with no account (a page's): the same plants
  const page = make(null).run(30).atArrays(20);
  assert.deepEqual(page, A);
  // regrowth as scenes give it: as before
  const { values } = await cookIt(g => {
    const b = burn(g);
    g.succession('regrowth', b, { years: 12, at: 6 });
    const stand = g.wrangle('stand', g.scatter('sp', g.grid('sg', { size: [55, 55], rows: 2, cols: 2 }), { count: 120, seed: 9 }), { writes: { species: 'i32', height: 'f32' }, code: ({ n, species, height }) => { for (let i = 0; i < n; i++) { species[i] = i % 6; height[i] = 5 + (i % 17); } } });
    g.succession('snags', [b, stand], { years: 30, output: 'snags', seed: 3 });
  });
  const r = values.get('regrowth').detail.succession, s = values.get('snags').detail.succession;
  assert.deepEqual([values.get('regrowth').pointCount, r.records, r.maxLive], [1748, 2911, 2396]);
  assert.deepEqual([values.get('snags').pointCount, s.records, s.maxLive], [368, 4562, 2680]);
});

// ------------------------------------------------------------------ firespread
const forest = g => g.heightfield('forest', { size: [300, 160], dx: 2, layers: { height: '0.03 * x', cbh: '1.5', cbd: '0.3', cov: '0.7', tree: '18' } });
const crowning = { models: ['TU5'], canopyBase: 'cbh', canopyDensity: 'cbd', canopyCover: 'cov', canopyHeight: 'tree', moisture: { d1: 0.04, d10: 0.05, d100: 0.06, herb: 0.4, woody: 0.7, foliar: 0.9 }, wind: { speed: 10, toward: 0 }, windReduction: 0.15, seconds: 900, ignitions: [[-140, 0]], spotting: true, seed: 1 };
test("firespread counts its firebrands before it sends them, and spots each as it is made, keeping none", { timeout: 120000 }, async () => {
  // (a million million brands from each torching cell; before, every one was made, in one list a step, until memory ran out)
  const big = cookChild(`g => { g.firespread('burn', g.heightfield('forest', { size: [300, 160], dx: 2, layers: { height: '0', cbh: '1.5', cbd: '0.3', cov: '0.7', tree: '18' } }), ${JSON.stringify({ ...crowning, brands: 1e12 })}); }`);
  assert.equal(big.code, 'over_limit', JSON.stringify(big));
  assert.match(big.message, /firebrands/, big.message);
  assert.ok(big.ms < 30000, `${big.ms} ms`);
  // (the cook's own budget for its work, cut to a millionth: some two thousand brands; the fire sends forty thousand)
  const e = await rejectsWith('over_limit', () => cookIt(g => { g.firespread('burn', forest(g), { ...crowning, brands: 3 }); }, { work: 1e-6 }));
  assert.match(e.message, /firebrands/, e.message);
  // a fire with embers as scenes give it: the same fire, brands and spot fires as before
  const { values } = await cookIt(g => { g.firespread('burn', forest(g), { ...crowning, brands: 3 }); });
  const d = values.get('burn').detail.firespread;
  // (Node 22 gives 7117 cells, 40179 brands, 181 spots; Node 24's Math differs in the last bits and gives 7120, 40119, 183:
  // the same fire within a fraction of a per cent, so it is held to that, not to one Node's digits)
  const near = (v, want, tol, what) => assert.ok(Math.abs(v - want) <= want * tol, `${what}: ${v}, expected ${want} ± ${tol * 100} %`);
  near(d.cells, 7117, 0.005, 'cells'); near(d.brands, 40179, 0.01, 'brands'); near(d.spots, 181, 0.05, 'spots');
  assert.equal(d.crownCells, d.cells, 'every burnt cell crowned');
});

test("firespread's model keeps no list of what happened when asked not to, and counts a heap's growth past two entries a cell", () => {
  const nx = 100, nz = 100, N = nx * nz;
  const run = o => {
    const sim = createSpread({ nx, nz, dx: 2, models: ['GR2'], wind: { speed: 5, toward: 0.3 }, stencil: 32, ...o });
    // (two thousand ignitions, many on the same cells: each that moves a cell earlier leaves a stale entry in the heap)
    for (let k = 0; k < 2000; k++) { const c = (k * 7919) % N; sim.ignite((c % nx) * 2 + 1, Math.floor(c / nx) * 2 + 1, 0); }
    return { ev: sim.advance(3600), sim };
  };
  const loud = run({}), acct = spy(), quiet = run({ events: false, mem: acct });
  assert.ok(loud.ev.length > N, `${loud.ev.length} events`);
  assert.deepEqual(quiet.ev, []);
  assert.deepEqual(quiet.sim.arrival, loud.sim.arrival);
  assert.deepEqual(quiet.sim.state, loud.sim.state);
  const heap = acct.asked.filter(([, w]) => /heap/.test(w));
  assert.ok(heap.length >= 1 && heap.every(([v]) => v > 6 * N), JSON.stringify(acct.asked));
  // (an account that cannot hold the growth: refused before the heap's new arrays are made)
  assert.throws(() => run({ mem: nodeMemory({ ...GEO_LIMITS, values: 50000 }, 'firespread') }), err => err.code === 'over_limit' && /heap/.test(err.message));
});

// ------------------------------------------------------------------ lightning
test("lightning counts the tree a bolt is assembled from, and its refined points before it makes them", { timeout: 120000 }, async () => {
  const ground = g => g.heightfield('ground', { size: [320, 320], dx: 4, layers: { height: '15 * exp(-(x * x) / 4000)' } });
  // (a coarse lattice of 8 x 12 x 8 sites: the tree it is assembled from, a node for every step the leader may take, is
  // more than these limits; before, never counted)
  await refused(g => { g.lightning('bolt', ground(g), { cloudHeight: 400, radius: 30, seed: 2, cell: 40 }); }, { values: 70000 }, /tree/);
  // (a lattice of 500 km cells, refined into segments of 10 cm: eight million points a segment; before, made in plain arrays
  // until memory ran out, and only then held to the node's limits)
  const big = cookChild(`g => { g.lightning('bolt', g.heightfield('ground', { size: [4e6, 4e6], dx: 1e5 }), { cell: 5e5, radius: 1.5e6, cloudHeight: 3e6, segment: 0.1, seed: 1 }); }`, { limits: { values: 2 ** 22 } });
  assert.equal(big.code, 'over_limit', JSON.stringify(big));
  assert.match(big.message, /refine/, big.message);
  // (and under the default limits, the first segment's points alone, some fifty values each, more than one node may hold)
  const big2 = cookChild(`g => { g.lightning('bolt', g.heightfield('ground', { size: [4e6, 4e6], dx: 1e5 }), { cell: 5e5, radius: 1.5e6, cloudHeight: 3e6, segment: 0.1, seed: 1 }); }`);
  assert.equal(big2.code, 'over_limit', JSON.stringify(big2));
  assert.match(big2.message, /would allocate .* refined bolt/, big2.message);
  // bolts as scenes give them: as before
  const { values } = await cookIt(g => { g.lightning('fine', ground(g), { cloudHeight: 300, radius: 20, seed: 4, segment: 0.5, cell: 6 }); });
  const l = values.get('fine');
  assert.deepEqual([l.pointCount, l.primCount, l.detail.lightning.steps], [857, 3, 49]);
});
