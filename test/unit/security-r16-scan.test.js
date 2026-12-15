// Security round 16 (scan): rime made a ray tree of every height field it was given, whole, and cast a ray from every point
// against each, counting nothing (no plan for its output, no budget for its rays, no account for its trees): fifteen fields
// of 2048 x 2048 were some 125 million triangles and gigabytes. It now cuts the fields to where its rays can reach (which
// changes no result), holds its rays to WORK_LIMITS.rimeRays and reserves its trees before it builds them. And the inventory
// scan finds more: Array.from of anything (not only { length }), Node's Buffer.from and Buffer.concat, WebGPU's
// createTexture, and an op that calls a helper allocating for it (a ray tree, a height field as triangles, normals, a copy)
// while counting nothing in its own file, as rime did. Each test here failed before (but the cases that show real settings
// work as before, and that the cut changes nothing).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { graph, cook } from '../../src/index.js';
import { fail } from '../../src/errors.js';
import { GEO_LIMITS, WORK_LIMITS, limitsFor, nodeMemory } from '../../src/geo/limits.js';
import { meshTree, fieldTriangles, triGeo } from '../../src/ops/occlusion.js';
import { pointNormals } from '../../src/ops/modify.js';
import { seedGrid } from '../../src/ops/fracture.js';
import { rayBVH } from '../../src/geo/bvh.js';
import { COUNTED, RAW, sitesIn } from './alloc-sites.js';
import { rejectsWith, tempDir, workInTemp } from './helpers.js';

workInTemp();   // (export: its file inside the test's project, its temporary folder)
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const name = () => `t${Math.random().toString(36).slice(2)}`;
const cookIt = (build, limits) => cook(graph(name(), build), { cacheDir: tempDir(), ...(limits ? { limits } : {}) });

// ------------------------------------------------------------------ rime: the cut changes nothing
// rime as it was, every height field whole: what the cut must give, number for number
function rimeWhole([target, ...rest], s) {
  const g = target.clone(), n = g.pointCount, P = g.P;
  let N; if (g.points.has('N')) N = g.points.data('N'); else { N = pointNormals(g); g.points.set('N', 'f32', 3, N); }
  const a = s.toward * Math.PI / 180, wx = Math.cos(a), wz = Math.sin(a);
  const K = (1000 * (15e-6) ** 2 * s.windSpeed) / (9 * 1.7e-5 * s.size), E = Math.max(0, Math.min(1, K / (K + 0.5)) - 0.05);
  const occ = [];
  const addGeo = geo => { if (geo.primCount) { const q = meshTree(geo); if (q.triangles) occ.push(q); } for (const [, f] of geo.fields) if (f.kind === 'height' && f.layers.has('height')) { const { P: FP, tris } = fieldTriangles(f, 1, [-1e9, -1e9, -1e9, 1e9, 1e9, 1e9]); if (tris.length) occ.push(meshTree(triGeo(FP, tris))); } };
  addGeo(g); rest.forEach(addGeo);
  const hit = { t: 0, k: -1, u: 0, v: 0 }, rimeA = g.points.add('rime', 'f32', 1).data, dir = g.points.add('rimeDir', 'f32', 3).data;
  const rate = E * s.lwc * 1e-3 * s.windSpeed;
  let maxT = 0, rimed = 0;
  for (let i = 0; i < n; i++) {
    const nx = N[i * 3], ny = N[i * 3 + 1], nz = N[i * 3 + 2], facing = -(nx * wx + nz * wz);
    dir[i * 3] = -wx; dir[i * 3 + 1] = 0; dir[i * 3 + 2] = -wz;
    if (facing <= -0.2) continue;
    const ox = P[i * 3] + nx * 0.02, oy = P[i * 3 + 1] + ny * 0.02, oz = P[i * 3 + 2] + nz * 0.02;
    let open = true; for (const q of occ) if (rayBVH(q.bvh, ox, oy, oz, -wx * s.distance, 0, -wz * s.distance, 0, 1, null, 0, hit) >= 0) { open = false; break; }
    if (!open) continue;
    const t = rate * s.hours * 3600 * Math.max(0.05, facing) / s.density;
    rimeA[i] = t; if (t > maxT) maxT = t; if (t > 1e-3) rimed++;
  }
  g.detail.rime = { efficiency: E, rate, maxThickness: maxT, rimedShare: rimed / Math.max(1, n) };
  return g;
}
// a ridge across the wind, as a scene of a mountain makes one (crest 45 m up, its flanks at 50 degrees, a little rough)
const ridge = (g, k, size = [240, 160], dx = 1, center = [0, 0]) => g.fieldwrangle(`ridge${k}`, g.heightfield(`flat${k}`, { size, dx, center, layers: { height: 0 } }), {
  reads: [], writes: ['height'], params: { k },
  code: ({ n, x, z, height, noise }) => { for (let i = 0; i < n; i++) { const cx = 3 * Math.sin(z[i] / 23) + 1.5 * Math.sin(z[i] / 7.1), d = Math.abs(x[i] - cx); height[i] = Math.max(0, 45 - 1.19 * d) + 1.4 * (noise(x[i] / 9, 0, z[i] / 9) - 0.5) + 0.25 * (noise(x[i] / 2.1, 1, z[i] / 2.1) - 0.5); } },
});
// a fixed line along the crest (a tube of ten sides)
const line = (g, k, x = -3.2, y = 41) => g.generate(`line${k}`, { params: { x, y }, code: ({ kit, params }) => { const path = []; for (let i = 0; i <= 40; i++) { const t = i / 40; path.push([params.x + 0.4 * Math.sin(t * 3), params.y - 1.2 * Math.sin(Math.PI * t) - 0.2, -20 + 40 * t]); } const m = kit.mesh(); m.add(kit.tube(path, path.map(() => 0.0055), { sides: 10 })); return m; } });

test("rime's cut of the height fields changes nothing: the same rime, number for number, as with every field whole", async () => {
  const cases = [];
  const G = graph(name(), g => {
    const rime = (k, inputs, settings) => { g.rime(k, inputs, settings); cases.push(k); };
    const R = ridge(g, 0), rope = line(g, 0);
    // a line on the crest, the wind from every quarter, near and far reaches (and none)
    for (const [toward, distance] of [[0, 30], [90, 60], [180, 30], [270, 12], [45, 30], [200, 0], [0, 400]]) rime(`rope_${toward}_${distance}`, [rope, R], { toward, distance, windSpeed: 15, lwc: 0.15, hours: 18, size: 0.011, density: 250 });
    // a ball on the flank with normals longer than one (their 2 cm offset goes with them), by a block and two more fields
    // of other cells and origins, one beyond its reach
    const ball = g.wrangle('long_n', g.normal('ball_n', g.sphere('ball', { radius: 1.5, rows: 16, cols: 24, center: [-14, 26, 8] })), { reads: ['N'], writes: { N: 'f32x3' }, code: ({ n, N }) => { for (let i = 0; i < n * 3; i++) N[i] *= 7; } });
    const block = g.box('block', { size: [2, 6, 2], center: [-20, 26, 8] });
    const fine = ridge(g, 1, [60, 50], 0.5, [-25, 5]), coarse = ridge(g, 2, [299, 299], 2.3, [-17.3, -21.9]), far = ridge(g, 3, [40, 40], 1, [500, 500]);
    for (const [toward, distance] of [[0, 12], [30, 30], [180, 8], [300, 50]]) rime(`ball_${toward}_${distance}`, [ball, block, fine, coarse, far, R], { toward, distance, size: 0.02, windSpeed: 12 });
    // a field far from what rimes: none of it can shelter it
    rime('away', [line(g, 1, 900, 10), R], { toward: 0, distance: 30 });
  });
  const r = await cook(G, { cacheDir: tempDir() });
  let sheltered = 0, open = 0;
  for (const k of cases) {
    const node = G.node(k), want = rimeWhole(node.inputs.map(i => r.values.get(i)), node.settings), got = r.values.get(k);
    for (const a of ['rime', 'rimeDir', 'N']) assert.deepEqual(Buffer.from(got.points.data(a).buffer), Buffer.from(want.points.data(a).buffer), `${k}: ${a}`);
    assert.deepEqual(got.detail.rime, want.detail.rime, k);
    // (and the rays met things: points facing the wind with no rime were sheltered, by the ridge or the block)
    const N = got.points.data('N'), rime = got.points.data('rime'), a = node.settings.toward * Math.PI / 180;
    for (let i = 0; i < got.pointCount; i++) if (-(N[i * 3] * Math.cos(a) + N[i * 3 + 2] * Math.sin(a)) > -0.2) { if (rime[i] > 0) open++; else sheltered++; }
  }
  assert.ok(sheltered > 100 && open > 100, `${sheltered} points sheltered, ${open} open`);
});

// ------------------------------------------------------------------ rime: counted before it is made
const parseWork = m => { const w = /rime would take (\d+) ray casts \((\d+) points x (\d+) occluders, and four for each of their (\d+) triangles/.exec(m); return w && w.slice(1).map(Number); };

test("rime holds its rays to WORK_LIMITS.rimeRays before it builds a tree or casts one; the fields are cut to the rays' reach", async () => {
  const build = g => { g.rime('r', [g.sphere('ball', { radius: 0.5, rows: 24, cols: 32, center: [0, 1, 0] }), g.heightfield('ground', { size: [200, 200], dx: 1, layers: { height: '0.3 * sin(x / 3) * cos(z / 4)' } })], { distance: 30 }); };
  const e = await rejectsWith('over_limit', () => cookIt(build, { work: 1e-12 }));
  assert.match(e.message, /WORK_LIMITS\.rimeRays/, e.message);
  const w = parseWork(e.message); assert.ok(w, e.message);
  const [units, points, occluders, triangles] = w;
  assert.equal(units, points * occluders + 4 * triangles);
  assert.equal(occluders, 2, e.message);
  // (to the count: just too little budget does not cook it, just enough does; in that order, since a node cooked once is
  // kept in memory by its key, which no budget is part of)
  await rejectsWith('over_limit', () => cookIt(build, { work: units / WORK_LIMITS.rimeRays * (1 - 1e-6) }));
  const r = await cookIt(build, { work: units / WORK_LIMITS.rimeRays * (1 + 1e-9) });
  // (the ball's points, its polygons as triangles, and the field cut to the ball's bounds grown by the distance and two
  // cells: some 67 x 67 cells, not 200 x 200)
  const ball = r.values.get('ball'); let own = 0; for (let p = 0; p < ball.primCount; p++) own += ball.primStart[p + 1] - ball.primStart[p] - 2;
  assert.equal(points, ball.pointCount);
  assert.ok(triangles - own <= 2 * 68 * 68 && triangles - own >= 2 * 60 * 60, `${triangles - own} of the field's triangles`);
});

test('rime reserves its ray trees on the node\'s account before it builds them, and plans what it makes', async () => {
  // (a field of 512 x 512 within these limits, reached whole: a tree of half a million triangles, some 14 million values)
  const TIGHT = { values: 1e6 };
  const field = g => g.heightfield('ground', { size: [512, 512], dx: 1, layers: { height: 0 } });
  let e = await rejectsWith('over_limit', () => cookIt(g => { g.rime('r', [g.sphere('ball', { radius: 0.5, center: [0, 1, 0] }), field(g)], { distance: 1e4 }); }, TIGHT));
  assert.match(e.message, /would/, e.message); assert.match(e.message, /ray tree/, e.message);
  // (its output: a mesh whose numbers fit, with its rime and normals, which do not)
  e = await rejectsWith('over_limit', () => cookIt(g => { g.rime('r', g.sphere('ball', { rows: 100, cols: 100 })); }, { values: 70000 }));
  assert.match(e.message, /^rime \(the mesh's \d+ values with its rime\) would make/, e.message);
  // a ball by the same field at its own reach, at the same limits: as before
  const r = await cookIt(g => { g.rime('r', [g.sphere('ball', { radius: 0.5, center: [0, 1, 0] }), field(g)], { distance: 30 }); }, TIGHT);
  assert.ok(r.values.get('r').detail.rime.rimedShare > 0);
});

test('rime refuses at once what built every field whole before: six fields of 2048 x 2048 round four points (a child process)', () => {
  const dir = tempDir(), script = join(dir, 'rime-big.mjs');
  writeFileSync(script, `
    import { graph, cook } from ${JSON.stringify(join(ROOT, 'src/index.js'))};
    const G = graph('big', g => {
      const pts = g.points('pts', { positions: [[-1000, 1, -1000], [1000, 1, -1000], [-1000, 1, 1000], [1000, 1, 1000]] });
      const fields = []; for (let k = 0; k < 6; k++) fields.push(g.heightfield('f' + k, { size: [2048, 2048], dx: 1, layers: { height: 0 } }));
      g.rime('r', [pts, ...fields], { distance: 30 });
    });
    try { await cook(G, { cacheDir: ${JSON.stringify(join(dir, 'cache'))} }); console.log('cooked'); } catch (e) { console.log(e.code + ': ' + e.message); }
  `);
  const t = Date.now(), out = spawnSync(process.execPath, ['--max-old-space-size=512', script], { encoding: 'utf8', timeout: 90000, env: { ...process.env, DAEDALA_NO_GPU: '1' } });
  assert.equal(out.status, 0, `the child ended with ${out.status ?? out.signal} after ${Date.now() - t} ms: ${out.stderr.slice(-400)}`);
  assert.match(out.stdout, /^over_limit: .*would/m, out.stdout);
});

// ------------------------------------------------------------------ the scan's new kinds and the helpers' rule
test('the scan finds Array.from of anything, Buffer.from and Buffer.concat, createTexture, budgets and the helpers that allocate', () => {
  const src = [
    "import { Geometry } from '../geo/geometry.js';",
    'const NAMES = Object.freeze([1, 2, 3]);',
    'export function op(ctx, g, s) {',
    "  const a = Array.from(g.P), b = Array.from(g.P, v => v * 2), c = Array.from(NAMES), d = Array.from(new Set(s.list)).sort();",
    "  const e = Buffer.from(JSON.stringify(s)), f = Buffer.from(a.buffer, 0, 4), h = Buffer.concat([e, e]), t = device.createTexture({ size: [s.w, s.h] });",
    "  plannedWork(ctx.limits, 'rimeRays', 4); const w = workCounter(ctx.limits, 'rimeRays');",
    '  const q = meshTree(g), tri = triangulate(g), c2 = g.clone(), N = pointNormals(g), fq = meshQuery(g), ft = fieldTriangles(f, 1, box), tg = triGeo(P, tris);',
    "  const out = new Geometry(); out.points.set('names', 'str', 1, Array.from(s.names));",
    '}',
    'function meshTree(g) { return g; }',
  ].join('\n');
  const sites = sitesIn('src/ops/x.js', src), got = sites.map(x => `${x.line}:${x.kind}${RAW.includes(x.kind) ? `:${x.size ?? '-'}` : ''}`);
  assert.deepEqual(got, [
    '4:array:-', '4:array:-', '4:array:fixed', '4:array:-',
    '5:buffer:-', '5:buffer:fixed', '5:buffer:-', '5:texture:-',
    '6:work', '6:work',
    '7:helper', '7:helper', '7:helper', '7:helper', '7:helper', '7:helper', '7:helper',
    '8:array:output',
  ]);
});

// rime at the head this round started from: its own lines that allocate (through its helpers) and count
const RIME_BEFORE = [
  "import { pointNormals } from './modify.js';",
  "import { meshTree, fieldTriangles, triGeo } from './occlusion.js';",
  "import { rayBVH } from '../geo/bvh.js';",
  'const rime = {',
  '  cook(ctx, inputs, s) {',
  '    const [target, ...rest] = inputs;',
  '    const g = target.clone(), n = g.pointCount, P = g.P;',
  "    let N; if (g.points.has('N')) N = g.points.data('N'); else { N = pointNormals(g); g.points.set('N', 'f32', 3, N); }",
  '    const occ = [];',
  "    const addGeo = geo => { if (geo.primCount) { const q = meshTree(geo); if (q.triangles) occ.push(q); } for (const [, f] of geo.fields) if (f.kind === 'height' && f.layers.has('height')) { const { P: FP, tris } = fieldTriangles(f, 1, [-1e9, -1e9, -1e9, 1e9, 1e9, 1e9]); if (tris.length) occ.push(meshTree(triGeo(FP, tris))); } };",
  '    addGeo(g); rest.forEach(addGeo);',
  "    const hit = { t: 0, k: -1, u: 0, v: 0 }, rimeA = g.points.add('rime', 'f32', 1).data, dir = g.points.add('rimeDir', 'f32', 3).data;",
  '    return g;',
  '  },',
  '};',
].join('\n');
const uncounted = sites => sites.some(x => x.kind === 'helper') && !sites.some(x => COUNTED.includes(x.kind));

test('the helpers\' rule: an op that calls a helper that allocates and counts nothing in its file is found (rime as it was), rime now counts', () => {
  const before = sitesIn('src/ops/rime.js', RIME_BEFORE);
  assert.equal(before.filter(x => x.kind === 'helper').length, 6);
  assert.equal(uncounted(before), true);
  const now = sitesIn('src/ops/rime.js', readFileSync(join(ROOT, 'src/ops/rime.js'), 'utf8'));
  assert.equal(uncounted(now), false);
  for (const k of ['fits', 'reserve', 'work']) assert.ok(now.some(x => x.kind === k), `rime calls ${k}`);
});

// ------------------------------------------------------------------ the copies in plain arrays the new kinds found, counted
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
const polyline = (g, k, m) => g.generate(k, { params: { m }, code: ({ params }) => { const P = []; for (let i = 0; i < params.m; i++) P.push(i * 0.1, 5 + Math.sin(i / 5), 0); return { P, polys: [[...Array(params.m).keys()]], closed: false }; } });
const footprint = (g, k, m) => g.generate(k, { params: { m }, code: ({ params }) => { const P = []; for (let i = 0; i < params.m; i++) { const a = -2 * Math.PI * i / params.m; P.push(12 * Math.cos(a), 0, 9 * Math.sin(a)); } return { P, polys: [[...Array(params.m).keys()]] }; } });

test('extrude, facade, resample, sweep, cables, rope and polyps count the polygon or curve they copy into a plain array', async () => {
  let { acct } = await counted(g => g.extrude('e', footprint(g, 'fp', 300), { height: 6 }), 'e');
  atLeast(acct, /footprint's points/, 2 * 300, 'extrude');
  ({ acct } = await counted(g => g.facade('f', g.wrangle('tag', footprint(g, 'fp', 40), { over: 'prim', writes: { height: 'f32' }, code: ({ n, height }) => { for (let i = 0; i < n; i++) height[i] = 22; } }), { seed: 1 }), 'f'));
  atLeast(acct, /footprint points and carried prim attributes/, 2 * 41, 'facade');
  ({ acct } = await counted(g => g.resample('r', polyline(g, 'l', 500), { length: 0.05 }), 'r'));
  atLeast(acct, /a curve's points/, 2 * 500, 'resample');
  ({ acct } = await counted(g => g.sweep('s', polyline(g, 'l', 400), {}), 's'));
  atLeast(acct, /a curve's points/, 2 * 400, 'sweep');
  ({ acct } = await counted(g => g.cables('c', polyline(g, 'l', 200), { seconds: 0.05 }), 'c'));
  atLeast(acct, /a cable's drawn points/, 2 * 200, 'cables');
  ({ acct } = await counted(g => g.rope('r', polyline(g, 'l', 150), { seconds: 0.05 }), 'r'));
  atLeast(acct, /a line's drawn points/, 2 * 150, 'rope');
  ({ acct } = await counted(g => g.polyps('p', polyline(g, 'l', 120), {}), 'p'));
  atLeast(acct, /curves' points and lengths/, 4 * 120, 'polyps');
});

test('reduce, succession and export count their plain copies and the file\'s JSON; fracture\'s seed cells sort on the account', async () => {
  const ball = g => g.sphere('ball', { rows: 30, cols: 40 });
  let { acct, values } = await counted(g => g.reduce('r', ball(g), { keep: 0.5 }), 'r');
  const s = values.get('ball');
  atLeast(acct, /mesh as triangles/, 2 * (3 * s.primCount + 3 * s.pointCount), 'reduce');
  ({ acct } = await counted(g => g.succession('s', g.heightfield('burn', { size: [60, 60], dx: 2, layers: { height: 0, severity: 0.8 } }), { years: 3 }), 's'));
  atLeast(acct, /cover history in detail/, 2 * 4 * 2 * 4, 'succession');
  mkdirSync(join(process.cwd(), 'out'), { recursive: true });
  ({ acct } = await counted(g => g.export('x', ball(g), { file: 'out/r16-ball.glb' }), 'x'));
  atLeast(acct, /JSON chunk/, 2 * 64, 'export');
  // seed points with several in one place: each place once, in order, the cells sorted in one array counted on the account
  const Q = new Float32Array([0, 0, 0, 1, 1, 1, 0, 0, 0, 2, 2, 2, 1, 1, 1, 0, 0, 0, 3, 0, 1, 0.5, 0.5, 0.5]), n = Q.length / 3, acct2 = watched();
  const grid = seedGrid(Q, n, acct2.alloc);
  assert.deepEqual(grid.within([-1, -1, -1], [4, 4, 4]), [0, 1, 3, 6, 7]);
  assert.ok(acct2.seen.some(([w]) => /a cell's seed points, sorted/.test(w)), JSON.stringify(acct2.seen));
});
