// Security round 15 (scan): the inventory scan reads what sizes each raw allocation in src/ops (alloc-sites.js: fixed,
// part of the output as it is made, or an array the op works in), so an op's working arrays, sized by its input or its
// settings, can no longer pass on a reason alone ("sized by its input": occlusion held some 2 GB that way); and
// the ops whose working arrays rested on that reason now count them on the node's account (ctx.alloc, ctx.reserve) before
// they are made. Each test here failed before (the scan had no sizes, and none of these arrays was counted);
// the first cook of each graph shows real settings work as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { graph, cook } from '../../src/index.js';
import { fail } from '../../src/errors.js';
import { GEO_LIMITS, limitsFor, nodeMemory } from '../../src/geo/limits.js';
import { writeGlb } from '../../src/ops/export.js';
import { RAW, sitesIn } from './alloc-sites.js';
import { rejectsWith, tempDir, workInTemp } from './helpers.js';

workInTemp();   // (export and load: files inside the test's project, its temporary folder)
const name = () => `t${Math.random().toString(36).slice(2)}`;

// ------------------------------------------------------------------ the scan
test('the scan reads what sizes a raw allocation, and finds every working array occlusion held before it counted them', () => {
  // occlusion as it was then: its ray trees' triangles, its results, the shared copies of the trees, queries and results, a view
  // on them, the worker list, and its queries (the share of sky seen, ao, is its output)
  const src = [
    "import { Geometry } from '../geo/geometry.js';",
    'export function meshTree(g) {',
    '  const P = g.P, { tri, prim } = triangulate(g), nt = prim.length, T = new Float32Array(nt * 9);',
    '  return { bvh: buildBVH(T), triangles: nt };',
    '}',
    'async function measureAll(occ, dirs, o, Q, total) {',
    '  const out = new Float64Array(total), n = 4;',
    '  const share = a => { const b = new SharedArrayBuffer(a.byteLength); new a.constructor(b).set(a); return b; };',
    '  const qs = share(Q), res = new SharedArrayBuffer(total * 8), next = new SharedArrayBuffer(4);',
    '  const counts = await Promise.all(Array.from({ length: n }, () => run()));',
    '  out.set(new Float64Array(res));',
    '  return { out };',
    '}',
    'export async function cook(ctx, [g], s) {',
    "  const n = g.pointCount, ao = new Float32Array(n), Q = new Float64Array(n * 7), out = g.clone(); await measureAll(occ, dirs, o, Q, n); out.points.set('ao', 'f32', 1, ao);",
    '  return out;',
    '}',
  ].join('\n');
  const working = sitesIn('x.js', src).filter(x => RAW.includes(x.kind) && !x.size).map(x => `${x.line}:${x.kind}`);
  assert.deepEqual(working, ['3:typed', '7:typed', '8:buffer', '8:dynamic', '9:buffer', '10:array', '11:typed', '15:typed']);
  const kept = sitesIn('x.js', src).filter(x => RAW.includes(x.kind) && x.size).map(x => `${x.line}:${x.kind}:${x.size}`);
  assert.deepEqual(kept, ['9:buffer:fixed', '15:typed:output']);
});

// ------------------------------------------------------------------ the ops: what each counts on the node's account
// The node's account as cook() makes it, watched: every array and buffer counted, with what it is
function watched() {
  const m = nodeMemory(GEO_LIMITS, 'watched'), seen = [];
  return {
    seen,
    alloc(T, n, what) { seen.push([what, Math.ceil(n * (T.BYTES_PER_ELEMENT ?? 8) / 4)]); return m.alloc(T, n, what); },
    reserve(n, what) { seen.push([what, Math.ceil(n)]); m.reserve(n, what); },
    words: re => seen.filter(([w]) => re.test(w)).reduce((a, [, n]) => a + n, 0),
  };
}
// Cook a graph (real settings: it cooks as before), then cook its node `target` again on a watched account
async function counted(build, target) {
  const G = graph(name(), build), r = await cook(G, { cacheDir: tempDir() });
  const n = G.node(target), op = G.ops.get(n.op), acct = watched();
  const ctx = {
    node: target, op: n.op, graph: G, key: 'watched', log() {}, report() {}, output() {}, outDir: join(process.cwd(), 'out'), keepGoing: false,
    fail: (code, message, extra = {}) => fail(code, message, { node: target, op: n.op, ...extra }),
    limits: limitsFor(undefined, op.limits?.(n.settings)), alloc: acct.alloc, reserve: acct.reserve,
  };
  await op.cook(ctx, n.inputs.map(i => r.values.get(i)), n.settings);
  return { acct, values: r.values };
}
const atLeast = (acct, re, words, what) => assert.ok(acct.words(re) >= words, `${what}: ${acct.words(re)} words counted as ${re}, at least ${words} expected (${JSON.stringify(acct.seen.slice(0, 12))})`);
const sphere = g => g.sphere('s', { rows: 40, cols: 80 });

test('modify: smooth, blast, normal and noise count their working arrays (neighbour sets, flags, numbers, normals, displacements)', async () => {
  let { acct, values } = await counted(g => g.smooth('m', sphere(g), { iterations: 2 }), 'm');
  const n = values.get('s').pointCount;
  atLeast(acct, /neighbour/, 4 * n, 'smooth');
  ({ acct } = await counted(g => g.blast('b', sphere(g), { select: 'P.y > 0', class: 'point' }), 'b'));
  atLeast(acct, /points used|kept|new numbers/, 2 * n, 'blast');
  ({ acct } = await counted(g => g.normal('n', sphere(g)), 'n'));
  atLeast(acct, /normals/, 3 * n, 'normal');
  ({ acct } = await counted(g => g.noise('z', sphere(g), { attrib: 'P', amplitude: 0.1, direction: 'xyz' }), 'z'));
  atLeast(acct, /displacements/, n, 'noise');
});

test('shortestpath counts its search (neighbour sets, heap, costs, parents) and its tree', async () => {
  const { acct } = await counted(g => g.shortestpath('p', g.grid('w', { size: [4, 4], cols: 60, rows: 60 }), { from: 'P.x < -1.9 && P.z < -1.9', to: 'P.x > 1.9 && P.z > 1.9', output: 'tree' }), 'p');
  atLeast(acct, /neighbour sets|heap|costs|parents|heirs/, 20 * 61 * 61, 'shortestpath');
});

test('fieldwrangle, scatter, resample and uv count the arrays they work in', async () => {
  let { acct } = await counted(g => g.fieldwrangle('w', g.heightfield('h', { size: [100, 100], dx: 1 }), { reads: [], writes: ['a'], code: ({ n, x, a }) => { for (let i = 0; i < n; i++) a[i] = x[i]; } }), 'w');
  atLeast(acct, /cells' (x|z)/, 2 * 100 * 100, 'fieldwrangle');
  let values;
  ({ acct, values } = await counted(g => g.scatter('sc', sphere(g), { count: 50 }), 'sc'));
  atLeast(acct, /triangles' (running areas|normals)/, 5 * values.get('s').primCount, 'scatter');
  ({ acct } = await counted(g => g.resample('r', g.line('l', { points: [[0, 0, 0], [100, 0, 0]] }), { length: 0.01 }), 'r'));
  atLeast(acct, /stations/, 2 * 10000, 'resample');
  ({ acct, values } = await counted(g => g.uv('u', sphere(g), {}), 'u'));
  atLeast(acct, /points used/, Math.floor(values.get('s').pointCount / 4), 'uv');
});

test('colonize and treeskeleton count the graph they work over', async () => {
  const build = g => {
    const seed = g.generate('trunk', { code: () => ({ P: [0, 0, 0, 0, 0.1, 0, 0, 0.2, 0], attribs: { parent: { type: 'i32', data: [-1, 0, 1] } } }) });
    const crown = g.generate('crown', { code: ({ randf }) => { const P = []; for (let i = 0; i < 400; i++) P.push((randf(i) - 0.5) * 1.2, 1 + randf(i + 0.5) * 0.6, (randf(i + 0.25) - 0.5) * 1.2); return { P }; } });
    g.treeskeleton('k', g.colonize('grown', [seed, crown], { step: 0.05, influence: 1.5, reach: 0.1, iterations: 80, wander: 0 }), { output: 'graph', baseRadius: 0.05 });
  };
  const { acct, values } = await counted(build, 'k'), n = values.get('grown').pointCount;
  atLeast(acct, /places|areas|radii|path lengths/, 18 * n, 'treeskeleton');
  const c = await counted(build, 'grown');
  atLeast(c.acct, /children/, 2 * 3, 'colonize');
});

test('rockface, streambed and route count their grids', async () => {
  let { acct } = await counted(g => g.rockface('face', g.heightfield('ground', { size: [160, 200], dx: 2, layers: { height: '100 + 120 / (1 + exp(-z / 15))' } }), { box: [[-30, 120, -20], [30, 200, 20]], dx: 1, margin: 12 }), 'face');
  atLeast(acct, /box's distances/, 61 * 81 * 41, 'rockface');
  ({ acct } = await counted(g => {
    const cells = g.heightfield('cells', { size: [2, 0.5], dx: 0.0125, layers: { height: 0 } });
    const flow = g.heightfield('flow', { size: [2.2, 0.6], dx: 0.025, name: 'flow', layers: { height: 0, water: 0.05, u: '0.05 + (x + 1.1) * 0.55', v: 0 } });
    g.streambed('bed', [cells, flow], { gravel: 2000, seed: 3 });
  }, 'bed'));
  atLeast(acct, /wet cells|water level|margin|depth/, 4 * 88 * 24, 'streambed');
  ({ acct } = await counted(g => g.route('r', g.heightfield('f', { size: [240, 240], dx: 2, layers: { height: '0.25 * z + 6 * sin(x / 17) * cos(z / 23)' } }), { start: [-20, -20], summit: [20, 20] }), 'r'));
  atLeast(acct, /the ground's|distances|cells' costs|leg's search/, 10 * 120 * 120, 'route');
});

test('fracture counts its parts, its pieces as they grow and one call\'s working arrays at a time', async () => {
  const { acct, values } = await counted(g => g.fracture('f', sphere(g), { count: 8, seed: 4 }), 'f'), s = values.get('s');
  atLeast(acct, /parts|parents/, s.primCount + s.pointCount, 'fracture parts');
  atLeast(acct, /grow/, 1, 'fracture pieces');
  atLeast(acct, /a cut|a cap loop|a part's points/, 1, 'fracture scratch');
});

test('load counts the model file it reads and the numbers it makes; export counts its tables and the file it writes', async () => {
  const dir = tempDir(), file = join(dir, 'm.glb'), n = 20000;
  const P = new Float32Array(n * 3).map((_, i) => Math.sin(i)), idx = new Uint32Array(3 * (n - 2)).map((_, i) => (i % 3) + Math.floor(i / 3));
  writeGlb(file, [{ name: 'm', mode: 4, attributes: { POSITION: { data: P, size: 3 } }, indices: idx }]);
  let { acct } = await counted(g => g.load('m', { file }), 'm');
  atLeast(acct, /model file/, Math.floor((n * 12 + idx.length * 4) / 4), 'load (the file)');
  atLeast(acct, /accessor|primitive/, 2 * 3 * n, 'load (the numbers)');
  let values;
  ({ acct, values } = await counted(g => g.export('x', sphere(g), { file: 'out/sphere.glb' }), 'x'));
  const m = values.get('s').pointCount;
  atLeast(acct, /buffer view|chunks joined|the file/, 3 * 3 * m, 'export (the writer)');
  atLeast(acct, /copy|triangles|points used/, 3 * m, 'export (its tables)');
});

test('needles, coral and polyps count what they work in', async () => {
  const pine = g => {
    const seed = g.generate('trunk', { code: () => ({ P: [0, 0, 0, 0, 0.5, 0, 0, 1, 0], attribs: { parent: { type: 'i32', data: [-1, 0, 1] } } }) });
    const crown = g.generate('crown', { code: ({ randf }) => { const P = []; for (let i = 0; i < 300; i++) P.push((randf(i) - 0.5), 1 + randf(i + 0.5), (randf(i + 0.25) - 0.5)); return { P }; } });
    return g.treeskeleton('k', g.colonize('grown', [seed, crown], { step: 0.05, influence: 1, reach: 0.1, iterations: 60, wander: 0 }), { output: 'graph', baseRadius: 0.05 });
  };
  let { acct, values } = await counted(g => g.needles('nd', pine(g), {}), 'nd');
  atLeast(acct, /children|tips/, 3 * values.get('k').pointCount, 'needles');
  ({ acct } = await counted(g => g.coral('c', g.points('r', { positions: [[0, 0, 0], [1, 0, 0], [2, 0, 0]] }), { form: 'branching', size: 0.3, seed: 1 }), 'c'));
  atLeast(acct, /roots' places/, 3 * 6, 'coral');
  ({ acct, values } = await counted(g => g.polyps('p', g.line('l', { points: [[0, 0, 0], [0, 1, 0]], segments: 50 }), {}), 'p'));
  atLeast(acct, /polyps' order/, 2 * values.get('p').pointCount, 'polyps');
});

test('bake, desertscatter, twig and facade count what they work in', async () => {
  const dome = g => g.sphere('d', { rows: 30, cols: 60 });
  let { acct, values } = await counted(g => g.bake('b', dome(g), { view: 'top', frame: [-1, -1, 1, 1], res: [64, 64], samples: 2, layers: ['alpha', 'normal'], dilate: true }), 'b');
  atLeast(acct, /triangles' corners|normals in view space|weights/, 3 * values.get('d').primCount, 'bake');
  ({ acct } = await counted(g => g.desertscatter('plants', g.heightfield('land', { size: [120, 80], dx: 1, layers: { height: '0.02 * z' } }), { seed: 2 }), 'plants'));
  atLeast(acct, /plants' attributes/, 1, 'desertscatter');
  ({ acct } = await counted(g => g.twig('t', { preset: 'maple', variant: 0, coverage: [0.2, 0.3] }), 't'));
  atLeast(acct, /shape's triangles/, 8, 'twig');
  ({ acct } = await counted(g => {
    const fp = g.generate('fp', { code: () => ({ P: [0, 0, 0, 12, 0, 0, 12, 0, 9, 0, 0, 9], polys: [[0, 1, 2, 3]] }) });
    g.facade('f', g.wrangle('tag', fp, { over: 'prim', writes: { height: 'f32' }, code: ({ n, height }) => { for (let i = 0; i < n; i++) height[i] = 22; } }), { seed: 1 });
  }, 'f'));
  atLeast(acct, /roof's corners/, 8, 'facade');
});

test('a node whose working arrays pass its limits is refused before they are made, where it cooked before', async () => {
  // (the sphere and its smoothed copy fit these limits, 24,000 values; its neighbour sets and lists do not fit four times that)
  const e = await rejectsWith('over_limit', () => cook(graph(name(), g => g.smooth('m', g.sphere('s', { rows: 40, cols: 80 }), { iterations: 1 })), { cacheDir: tempDir(), limits: { values: 24000 } }));
  assert.match(e.message, /would/, e.message);
  // and at the limits a scene has, as before
  await cook(graph(name(), g => g.smooth('m', g.sphere('s', { rows: 40, cols: 80 }), { iterations: 1 })), { cacheDir: tempDir() });
});
