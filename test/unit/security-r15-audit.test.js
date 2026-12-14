// Security round 15 (audit): the loops in ops no earlier budget reached whose length a setting, or a setting times the
// input, could make run for hours: expressions evaluated cell by cell or point by point (heightfield's layers, blast's
// select, shortestpath's from and to), smooth's and treeskeleton's passes, ocean's waves, uplift's spines, glacier's time
// steps, settle's tries (a point's minScale of 0 shrank it without end), bake's samples and occlusion, campfire's steps,
// streambed's gravel moved apart, facade's roofs, succession's years; and an L-system rule's choices. Each now counts its
// work against WORK_LIMITS (before the loop where its settings and input tell it, as it goes where only the run does), or
// is held to a maximum. Each test here failed before its fix (but the cases that show real settings work as before: each
// cooks with a tenth of its budget, so it uses less than a tenth).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { graph, cook } from '../../src/index.js';
import { rejectsWith, tempDir } from './helpers.js';

const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));
const name = () => `a${Math.random().toString(36).slice(2)}`;
const cookIt = (build, limits) => cook(graph(name(), build), { cacheDir: tempDir(), ...(limits ? { limits } : {}) });
// a vanishing budget: an op that counts its work stops at its first count; one that does not cooks on
const TINY = { work: 1e-6 };
// a tenth of every budget: real settings use less than that
const TENTH = { work: 0.1 };
const refusedTiny = async (build, pattern) => { const e = await rejectsWith('over_limit', () => cookIt(build, TINY)); assert.match(e.message, pattern, e.message); return e; };
// in a child with a time limit (before the fixes these ran on for minutes or hours, or for ever): the error's code and
// message and how long it took, or 'stopped'
const cookChild = (build, { timeout = 20000, heap = 2048, limits = null } = {}) => {
  const t = performance.now();
  const r = spawnSync(process.execPath, [`--max-old-space-size=${heap}`, '--input-type=module', '-e', `import { graph, cook } from ${JSON.stringify(INDEX)};
let out = { code: 'cooked' };
try { await cook(graph('big', ${build}), { cacheDir: process.argv[1]${limits ? `, limits: ${JSON.stringify(limits)}` : ''} }); } catch (e) { out = { code: e.code ?? String(e), message: e.message }; }
console.log(JSON.stringify(out));
process.exit(0);`, tempDir()], { encoding: 'utf8', timeout, env: { ...process.env, DAEDALA_NO_GPU: '1' } });
  const ms = performance.now() - t;
  if (r.status !== 0) return { code: `stopped (${r.signal ?? r.status})`, message: r.stderr.slice(-300), ms };
  return { ...JSON.parse(r.stdout.trim().split('\n').pop()), ms };
};
const refusedInChild = (build, pattern, opts = {}) => {
  const r = cookChild(build, opts);
  assert.equal(r.code, 'over_limit', JSON.stringify(r));
  assert.match(r.message, pattern, r.message);
  assert.ok(r.ms < (opts.within ?? 15000), `took ${r.ms} ms`);
};

// ------------------------------------------------------------------ expressions
test("heightfield's layers, blast's select and shortestpath's from and to count their terms on every element first", async () => {
  // (16 million cells, each evaluating an expression of 4,001 terms: some five minutes before; refused before the first)
  const long = Array.from({ length: 2001 }, () => 'x').join(' + ');
  refusedInChild(`g => { g.heightfield('h', { size: [4000, 4000], dx: 1, layers: { height: ${JSON.stringify(long)} } }); }`, /heightfield would take 6\.38e\+10 terms evaluated past each expression's first 16 \(4001 terms on 16000000 cells \(height\)\)/);
  // (the first 16 terms of each are held by the output's own limits: short expressions count nothing; 41 terms, 25 each)
  const x41 = Array.from({ length: 21 }, () => 'x').join(' + ');
  await refusedTiny(g => { g.heightfield('h', { size: [100, 100], dx: 1, layers: { height: x41, water: 'max(0.2 - height, 0)' } }); }, /heightfield would take 250000 terms evaluated past each expression's first 16 \(41 terms on 10000 cells \(height\), 5 terms on 10000 cells \(water\)\)/);
  await refusedTiny(g => { g.blast('b', g.sphere('s', { rows: 64, cols: 128 }), { select: `${x41} < 0` }); }, /blast would take \d+ terms evaluated past each expression's first 16 \(43 terms on \d+ points\)/);
  await refusedTiny(g => { g.shortestpath('p', g.grid('m', { rows: 64, cols: 64 }), { from: `index == 0 && ${x41} > -1000`, to: 'index == 80' }); }, /shortestpath would take 270400 terms evaluated past each expression's first 16 \(48 terms on 8450 points \(from\), 3 terms on 4225 points \(to\)\)/);
  // as scenes give them: as before
  const { values } = await cookIt(g => {
    g.heightfield('bed', { size: [2400, 6000], dx: 20, layers: { height: '2300 + 0.11 * (z + 3000) + 0.0005 * x * x + 160 / (1 + exp(-(z - 0) / 50)) + 900 / (1 + exp(-(z - 2300) / 200))' } });
    g.blast('lower', g.sphere('s', { rows: 64, cols: 128 }), { select: 'P.y < 0.2 && P.x > -0.5' });
    g.shortestpath('path', g.grid('m', { rows: 32, cols: 32 }), { from: 'index == 0', to: 'index == 1088' });
  }, TENTH);
  assert.equal(values.get('bed').fields.get('terrain').dims.join('x'), '120x300');
  assert.ok(values.get('lower').pointCount > 0 && values.get('path').pointCount > 0);
});

// ------------------------------------------------------------------ smooth, treeskeleton
test("smooth and treeskeleton count their passes over every point before the first", async () => {
  // (half a million points, 20,000 passes: minutes before)
  refusedInChild("g => { g.smooth('s', g.sphere('b', { rows: 512, cols: 1024 }), { iterations: 10000 }); }", /smooth would take 9\.43e\+10 point reads \(20000 passes over 523266 points/);
  // (600,000 nodes, 1,000 passes: some 45 seconds before, then a crash)
  refusedInChild(`g => { g.treeskeleton('t', g.generate('c', { params: { n: 600000 }, code: ({ params }) => { const n = params.n, P = new Float32Array(n * 3), par = new Float32Array(n); for (let i = 0; i < n; i++) { P[i * 3] = Math.sin(i) * 0.01; P[i * 3 + 1] = i * 0.001; par[i] = i % 50 === 0 ? Math.max(-1, i - 25) : i - 1; } par[0] = -1; return { P, attribs: { parent: par } }; } }), { baseRadius: 0.2, smoothIterations: 1000 }); }`, /treeskeleton would take 6\.00e\+8 node moves \(1000 smoothing passes over 600000 nodes\)/);
  // as scenes give them (the growth example's veins, a skeleton's default passes): as before
  const { values } = await cookIt(g => {
    g.smooth('relaxed', g.sphere('b', { rows: 128, cols: 256 }), { iterations: 14, strength: 0.5, keepVolume: false });
    const tree = g.generate('c', { code: () => { const n = 2000, P = new Float32Array(n * 3), par = new Float32Array(n); for (let i = 0; i < n; i++) { P[i * 3 + 1] = i * 0.01; par[i] = i - 1; } return { P, attribs: { parent: par } }; } });
    g.treeskeleton('wood', tree, { baseRadius: 0.1 });
  }, TENTH);
  assert.ok(values.get('relaxed').pointCount > 0 && values.get('wood').pointCount > 0);
});

// ------------------------------------------------------------------ ocean, uplift
test("ocean counts its points' wave terms, and uplift its spines' segments, before the first point or cell", async () => {
  // (four million points each summing 512 waves several times over: some seven minutes before)
  refusedInChild("g => { g.ocean('o', { size: [999.5, 999.5], dx: 0.5, components: 512 }); }", /ocean would take .* wave terms \(4000000 points x \d+ waves\)/);
  // (a spine of a million points over 262,144 cells: hours before)
  refusedInChild("g => { const pts = Array.from({ length: 1000000 }, (_, k) => [-4000 + k * 0.008, Math.sin(k) * 500]); g.uplift('u', g.heightfield('h', { size: [8192, 8192], dx: 16 }), { spines: [{ points: pts, width: 800 }] }); }", /uplift would take .* cell tests \(262144 cells x \(16 \+ 8 plates \+ 999999 spine segments\)\)/);
  // as scenes give them: as before
  const { values } = await cookIt(g => {
    g.ocean('sea', { size: [40, 30], dx: 0.5, wind: 12, time: 3 });
    g.uplift('rise', g.heightfield('land', { size: [8192, 8192], dx: 16 }), { seed: 2, plates: 2, rift: 0, edge: 700, spines: [{ points: [[-2000, 0], [0, 500], [2000, 0]], height: 0.25, width: 700 }] });
  }, TENTH);
  assert.equal(values.get('sea').pointCount, 81 * 61);
  assert.ok(values.get('rise').fields.get('terrain').layers.has('uplift'));
});

// ------------------------------------------------------------------ glacier
test('glacier counts the cells of every time step, and refuses at once a run whose first years alone are too many', async () => {
  // (262,144 cells for 100,000 years at steps of at most half a year: hours before)
  refusedInChild("g => { g.glacier('ice', g.heightfield('bed', { size: [8192, 8192], dx: 16, layers: { height: '3000 - 0.1 * z' } }), { years: 100000, steady: 0, crevasses: { off: true }, schrund: { off: true } }); }", /glacier would take 5\.24e\+10 cell steps \(at least 200000 steps of at most 0\.5 yr over 512 x 512 cells\)/);
  // counted as they go: a cook that may do only a little stops at its first steps
  const e = await rejectsWith('over_limit', () => cookIt(g => { g.glacier('ice', g.heightfield('bed', { size: [2400, 6000], dx: 20, layers: { height: '2300 + 0.11 * (z + 3000) + 0.0005 * x * x' } }), { ela: 3000, years: 50, minYears: 0 }); }, { work: 1e-4 }));
  assert.match(e.message, /glacier has taken more than .* cell steps \(120 x 300 cells a step\)/, e.message);
});

test("seracs count the lane segments each place is tested against as they go", async () => {
  // (four lanes of 4,096 points through an icefall: some two minutes before; a cook that may do a hundredth stops early)
  const build = "g => { const ice = g.heightfield('ice', { size: [1000, 1000], dx: 10, layers: { height: '-0.5 * z', bed: '-0.5 * z', ice: '40', surface: 'bed + ice', ux: '0', uz: '50' } }); const corridor = Array.from({ length: 4 }, (_, c) => ({ points: Array.from({ length: 4096 }, (_, k) => [-500 + c * 15, -500 + k * 0.24]), width: 0.5 })); g.seracs('s', ice, { corridor }); }";
  refusedInChild(build, /seracs has taken more than .* lane segments tested \(16380 a place\)/, { limits: { work: 0.01 } });
  // an icefall with one short lane, as Icefall draws its route: as before
  const { values } = await cookIt(g => { const ice = g.heightfield('ice', { size: [1000, 1000], dx: 10, layers: { height: '-0.5 * z', bed: '-0.5 * z', ice: '40', surface: 'bed + ice', ux: '0', uz: '50' } }); g.seracs('s', ice, { corridor: [{ points: [[0, -400], [20, 0], [0, 400]], width: 30 }] }); }, TENTH);
  assert.ok(values.get('s').detail.seracs.count > 0);
});

// ------------------------------------------------------------------ settle
test("settle counts its tries and looks as it goes: a point's least scale of 0 no longer shrinks it for ever", async () => {
  // (two things in one place, each one sphere round its middle, the second's minScale 0: before, its size went to 0 and it
  // kept trying there for ever)
  const build = "g => { const c = g.generate('c', { code: () => ({ P: [0, 0, 0, 0, 0, 0], attribs: { minScale: new Float32Array([0, 0]) } }) }); g.settle('s', [c, g.box('t', { size: [1, 1, 1] })], { jitter: 0, cells: 1 }); }";
  refusedInChild(build, /settle has taken more than .* tries and looks among the settled \(2 candidates\)/, { limits: { work: 1e-3 } });
  // a reef's candidates on the ground: as before
  const { values } = await cookIt(g => {
    const ground = g.heightfield('ground', { size: [20, 20], dx: 0.5, layers: { height: '0.05 * x' } });
    const cands = g.scatter('cands', g.grid('patch', { size: [16, 16], rows: 4, cols: 4 }), { count: 200, seed: 2 });
    g.settle('placed', [cands, ground, g.sphere('coral', { radius: 0.4 }), g.box('rock', { size: [0.6, 0.5, 0.6] })], { tol: 0.01 });
  }, TENTH);
  assert.ok(values.get('placed').pointCount > 20);
});

// ------------------------------------------------------------------ bake
test("bake counts its samples, cells, texels and occlusion's looks before the first cell is drawn", async () => {
  // (four million texels, each looking along 256 directions at 65 elevations: hours before)
  refusedInChild("g => { g.bake('b', g.sphere('s', { rows: 64, cols: 128 }), { view: 'top', frame: [-1, -1, 1, 1], res: [2048, 2048], samples: 1, layers: ['alpha', 'occlusion'], occlusion: { dirs: 256, elevations: 64, slab: 0.1 } }); }", /bake would take 4\.19e\+11 samples \(.* 2048 x 2048 texels of 2 channels, 16640 occlusion looks a texel\)/);
  // (2,000 triangles, each over the whole frame at 64 samples a texel: some five minutes before)
  refusedInChild("g => { g.bake('b', g.generate('q', { params: { n: 1000 }, code: ({ params }) => { const P = [], polys = []; for (let k = 0; k < params.n; k++) { const b = P.length / 3; P.push(-1, k * 0.001, -1, 1, k * 0.001, -1, 1, k * 0.001, 1, -1, k * 0.001, 1); polys.push([b, b + 1, b + 2, b + 3]); } return { P, polys }; } }), { view: 'top', frame: [-1, -1, 1, 1], res: [1024, 1024], samples: 8, layers: ['alpha', 'height'] }); }", /bake would take 1\.34e\+11 samples \(134217728000 in the triangles' boxes at 8 x 8 a texel/);
  // an atlas of leaves as the leaf example bakes one: as before
  const { values } = await cookIt(g => { g.bake('atlas', g.sphere('s', { radius: 0.1 }), { view: 'front', frame: [-0.15, -0.15, 0.15, 0.15], res: [512, 512], layers: ['alpha', 'normal', 'height', 'occlusion'] }); }, TENTH);
  assert.ok(values.get('atlas').fields.size === 1);
});

// ------------------------------------------------------------------ campfire
const tinder = n => `Array.from({ length: ${n} }, (_, k) => ({ id: 't' + k, type: 'tinder', length: 0.64, diameter: 0.05, tPlace: 0, pose: { pos: [(k % 16) * 0.05 - 0.4, 0.025 + Math.floor(k / 16) * 0.05, 0], quat: [0, 0, 0.7071, 0.7071] } }))`;
test('campfire counts its steps over the segments its fuel makes before the fire is made, and its view factors as it goes', async () => {
  // (256 bundles of 16 segments, ten hours at a hundredth of a second: days before)
  refusedInChild(`g => { g.campfire('f', { fuel: ${tinder(256)}, ignition: { t: 0, point: [0, 0.02, 0] }, seconds: 36000, dt: 0.01 }); }`, /campfire would take .* segment pairs \(3600000 steps over up to 4096 segments\)/);
  // a fire of a few pieces for a few minutes: as before
  const { values } = await cookIt(g => { g.campfire('fire', { fuel: [{ id: 't', type: 'tinder', length: 0.15, diameter: 0.1, tPlace: 0, pose: { pos: [0, 0.05, 0], quat: [0, 0, 0.7071, 0.7071] } }, { id: 'k', type: 'kindling', length: 0.4, diameter: 0.02, tPlace: 0, pose: { pos: [0, 0.12, 0], quat: [0, 0, 0.7071, 0.7071] } }], ignition: { t: 1, point: [0, 0.05, 0] }, seconds: 120 }); }, TENTH);
  assert.ok(values.get('fire').detail.campfire);
});

// ------------------------------------------------------------------ streambed
const heaped = n => `g => { const cells = g.heightfield('cells', { size: [2, 0.5], dx: 0.0125, layers: { height: 0, cover: 'max(0, 1 - 1000 * ((x + 0.5)^2 + z^2))' } }); const flow = g.heightfield('flow', { size: [2.2, 0.6], dx: 0.025, name: 'flow', layers: { height: 0, water: 0.05, u: '0.5', v: 0 } }); g.streambed('bed', [cells, flow], { gravel: ${n}, seed: 3 }); }`;
test("streambed counts the stones each one looks at as they are moved apart, a round at a time before it looks", async () => {
  // (two million stones heaped where only a few cells take gravel: each looked at nearly all the others, hours before)
  refusedInChild(heaped(2000000), /streambed has taken more than .* stones looked at round each of 2000000 as it is moved apart/, { heap: 4096, within: 30000, timeout: 40000 });
  // gravel spread as the flume test spreads it: as before
  const { values } = await cookIt(g => {
    const cells = g.heightfield('cells', { size: [2, 0.5], dx: 0.0125, layers: { height: 0 } });
    const flow = g.heightfield('flow', { size: [2.2, 0.6], dx: 0.025, name: 'flow', layers: { height: 0, water: 0.05, u: '0.05 + (x + 1.1) * 0.55', v: 0 } });
    g.streambed('bed', [cells, flow], { gravel: 20000, seed: 3 });
  }, TENTH);
  assert.ok(values.get('bed').pointCount > 10000);
});

// ------------------------------------------------------------------ facade's roofs
test("facade counts the corners its roofs' ear clipping looks at as it goes", async () => {
  // (a footprint of 4,000 corners in a line, with no ear to cut: some five minutes before)
  const line = "g => { const fp = g.generate('fp', { params: { n: 4000 }, code: ({ params }) => { const P = [], poly = []; for (let k = 0; k < params.n; k++) { const t = k < params.n / 2 ? k : params.n - k; P.push(t * 0.05, 0, t * 0.025 + (k < params.n / 2 ? 0 : 1e-9)); poly.push(k); } return { P, polys: [poly] }; } }); g.facade('b', g.wrangle('tag', fp, { over: 'prim', writes: { height: 'f32' }, code: ({ n, height }) => { for (let i = 0; i < n; i++) height[i] = 10; } }), { seed: 1 }); }";
  refusedInChild(line, /facade has taken more than .* corners looked at in its roofs' ear clipping/, { limits: { work: 0.01 } });
});

// ------------------------------------------------------------------ L-system rules
test("an L-system rule has at most 64 choices: each symbol it rewrites looks through them", async () => {
  const choices = Array.from({ length: 65 }, (_, k) => [k === 64 ? 1 : 0, 'F']);
  const e = await rejectsWith('setting_range', () => cookIt(g => { g.lsystem('l', { axiom: 'F', rules: { F: choices }, iterations: 2 }); }));
  assert.match(e.message, /Rule 'F' has 65 choices, more than the 64 a rule may have/);
  const { values } = await cookIt(g => { g.lsystem('l', { axiom: 'F', rules: { F: [[0.5, 'F[&F]F'], [0.5, 'F[^F]F']] }, iterations: 3 }); });
  assert.ok(values.get('l').pointCount > 4);
});

// ------------------------------------------------------------------ succession
test("succession counts its years over its patches and species before the model is made", async () => {
  // (a thousand species on a 200 m field for 400 years: some six hours before, a minute a year)
  refusedInChild("g => { const sp = {}; for (let k = 0; k < 1000; k++) sp['x' + k] = { like: (k % 2) ? 'fireweed' : 'lodgepole' }; g.succession('s', [g.heightfield('burn', { size: [200, 200], dx: 1, layers: { height: '0.04 * x', severity: '1', wetness: '0.5' } })], { years: 400, maxPlants: 100000, dx: 1, species: sp }); }", /succession would take 2\.15e\+12 patch steps \(400 years of 40000 patches and 1010 species, up to 100000 plants\)/);
  // a burn as the physics scene gives it: as before
  const { values } = await cookIt(g => { g.succession('regrowth', [g.heightfield('burn', { size: [160, 160], dx: 1, layers: { height: '0.04 * x', severity: 'clamp((40 - x) / 15, 0, 1)' } })], { years: 60, at: 20, seed: 1 }); }, TENTH);
  assert.ok(values.get('regrowth').pointCount > 0);
});
