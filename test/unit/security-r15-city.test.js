// Security round 15 (city): the city ops, extrude, facade, shortestpath and route made what an input or a setting asked
// for in plain arrays (or searched for as long as it asked) before anything counted it. Each now counts it first: what an
// op holds while it cooks against the node's memory account (geo/limits.js nodeMemory: ctx.reserve), what it returns with
// plannedFits, and its searches with a work budget (WORK_LIMITS), so too much fails at once with over_limit ("would"), not
// after the memory is gone or an hour has passed. Each test here failed before its fix (but the cases at the end of each,
// which show real settings work as before).
//
//   - network, blocks, streets, traffic, centrality and economy: the network they build from curves (a node at every
//     crossing, the cells of its hash every segment covers) is counted as it grows; blocks count its faces and the blocks
//     they make; streets' streamlines are counted as each is kept; network and blocks take a snap of at most 1,000 m;
//   - parcels counts its lots as it cuts them (as many as each street edge's frontage over the narrowest lot, or as many
//     as oriented-box splitting makes), and the economy its sites, decades, flows and the pairs its flows are drawn from;
//   - extrude counts the prim attributes it carries onto every storey, facade the values every point holds (17 and each
//     carried prim attribute's);
//   - shortestpath counts its paths (a route to each end: about n^2 / 2 points on a chain) before it builds them, and holds
//     its routes over a field to a work budget (WORK_LIMITS.routes) and the node's limits as each is kept;
//   - route counts its line and its samples (one every step metres of its 3D length, with what follows them) before they
//     are made, and holds its legs' searches to a work budget (WORK_LIMITS.routeLegs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { graph, cook } from '../../src/index.js';
import { rejectsWith, tempDir } from './helpers.js';

const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));
// limits far below the settings' maxima: an op that makes what it is asked for before it counts it says "has" or "holds"
// after the fact; one that counts first says "would"
const TIGHT = { points: 1000, prims: 1000, vertices: 4000, values: 10000, chars: 10000 };
const name = () => `c${Math.random().toString(36).slice(2)}`;
const cookIt = (build, limits) => cook(graph(name(), build), { cacheDir: tempDir(), ...(limits ? { limits } : {}) });
async function refused(build, limits = TIGHT, pattern = /would/) {
  const e = await rejectsWith('over_limit', () => cookIt(build, limits));
  assert.match(e.message, pattern, e.message);
  return e;
}
// in a child with a time limit, a small heap and no GPU (before the fixes these filled plain arrays until memory ran out, or
// searched for minutes): the error's code and message and how long it took, or 'stopped'
const cookChild = (build, { timeout = 20000, heap = 512, limits = null } = {}) => {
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
// refused in the child, with "would", well before its time limit
const refusedInChild = (build, pattern, options) => {
  const r = cookChild(build, options);
  assert.equal(r.code, 'over_limit', JSON.stringify(r));
  assert.match(r.message, pattern, r.message);
  assert.ok(r.ms < 15000, `${Math.round(r.ms)} ms`);
  return r;
};

// n lines along x and n along z, L metres long, all crossing: n^2 crossings (a node at each)
const crossing = (n, L, node = 'lines') => `g.generate('${node}', { code: () => { const P = [], polys = []; for (let i = 0; i < ${n}; i++) { const b = P.length / 3, d = i * ${L / n}; P.push(0, 0, d + 1, ${L}, 0, d + 2, d + 3, 0, 0, d + 4, 0, ${L}); polys.push([b, b + 1], [b + 2, b + 3]); } return { P, polys, closed: false }; } })`;
const build = src => new Function('g', src);

// ------------------------------------------------------------------ network and blocks
test('network and blocks count the network they build as it grows (a node at every crossing, the cells of its hash) and the blocks they make', { timeout: 120000 }, async () => {
  // (60 lines each way, 600 m: 3,600 crossings; before, made and then found to have too many points)
  const e = await refused(build(`g.network('n', ${crossing(60, 600)});`));
  assert.match(e.message, /network's/, e.message);
  // (30 each way: 841 blocks of 4 corners, more points than these limits; the network itself fits)
  await refused(build(`g.blocks('b', ${crossing(30, 600)});`), { points: 1000, prims: 1e5, vertices: 1e6, values: 1e6 }, /blocks \(841 blocks, 3364 corners\) would make/);
  // (one segment 2,800 km long on the diagonal: before, its edge was listed in each of the 2.5 billion cells of the hash its
  // box covers, after a scan of them all)
  refusedInChild("g => { g.network('n', g.generate('l', { code: () => ({ P: [-1e6, 0, -1e6, 1e6, 0, 1e6], polys: [[0, 1]], closed: false }) })); }", /would allocate .* values for the cells of the network's hash/);
  // (1,500 lines each way: 2.25 million crossings, a node at each and four edges round it)
  refusedInChild(`g => { g.network('n', ${crossing(1500, 6000)}); }`, /would hold/, { limits: { values: 1e6 } });
  // a snap of more than 1,000 m: every point would look that far round it, cell by cell of the hash
  await rejectsWith('setting_range', () => cookIt(build(`g.network('n', ${crossing(2, 100)}, { snap: 1e6 });`)));
  await rejectsWith('setting_range', () => cookIt(build(`g.blocks('b', ${crossing(2, 100)}, { snap: 2000 });`)));
  // a grid with one diagonal, and a larger one with its blocks, centrality and traffic: as before
  const { values } = await cookIt(g => {
    const lines = g.generate('lines', { code: () => { const P = [], polys = []; for (let i = 0; i <= 3; i++) { const b = P.length / 3; P.push(0, 0, i * 50, 150, 0, i * 50, i * 50, 0, 0, i * 50, 0, 150); polys.push([b, b + 1], [b + 2, b + 3]); } const b = P.length / 3; P.push(0, 0, 0, 150, 0, 150); polys.push([b, b + 1]); return { P, polys, closed: false }; } });
    const net = g.network('net', lines, { kind: 1 }); g.blocks('blocks', net, { minArea: 10 });
    const big = g.network('big', build(`return ${crossing(40, 1480, 'grid40')};`)(g), { kind: 2 });
    g.blocks('bigblocks', big, { minArea: 50 }); g.centrality('c', big, { samples: 64 }); g.traffic('t', big, { cars: 150, seconds: 30 });
  });
  assert.deepEqual(values.get('net').detail.network, { nodes: 16, edges: 27, components: 1, faceCycles: 13, blocks: 12, euler: 0, crossings: 0 });
  assert.equal(values.get('blocks').primCount, 12);
  assert.deepEqual([values.get('big').pointCount, values.get('big').primCount, values.get('bigblocks').primCount], [1760, 3280, 1521]);
  assert.equal(values.get('c').primCount, 3280); assert.equal(values.get('t').detail.traffic.cars, 149);
});

// ------------------------------------------------------------------ streets
test("streets count the tensor's streamlines as each is kept, and the network they join", { timeout: 120000 }, async () => {
  // (a 2 km box at 40 m: before, some 48,000 points of streets made and then found to be too many)
  const e = await refused(g => { g.streets('s', [], { method: 'tensor', box: [-1000, -1000, 1000, 1000], spacing: [40, 40] }); });
  assert.match(e.message, /streamlines/, e.message);
  // (a 200 km box at 5 m, up to a million streamlines)
  refusedInChild("g => { g.streets('s', [], { method: 'tensor', box: [-1e5, -1e5, 1e5, 1e5], spacing: [5, 5], maxSegments: 1000000 }); }", /would hold/, { limits: { values: 1e6 } });
  // the roads test's tensor streets, grown streets with their traffic: as before
  const { values } = await cookIt(g => {
    const land = g.heightfield('land', { size: [2000, 1000], dx: 20, layers: { height: 'max(0, 150 - abs(x) * 0.5)' } });
    g.streets('grid', land, { method: 'tensor', box: [-950, -450, -350, 450], spacing: [100, 70], angle: 10, contours: 0, above: -1 });
    g.traffic('rush', g.streets('grown', { method: 'grow', rule: 'grid', box: [-300, -300, 300, 300], segment: 40, blockLength: 120, maxSegments: 300 }), { cars: 80, seconds: 60 });
  });
  const grid = values.get('grid').detail.network;
  assert.equal(grid.crossings, 0); assert.ok(grid.blocks > 20, JSON.stringify(grid));
  assert.ok(values.get('rush').detail.traffic.cars > 50 && values.get('rush').primCount > 100);
});

// ------------------------------------------------------------------ parcels
test('parcels count their lots as they cut them: frontage strips and oriented-box splits', { timeout: 120000 }, async () => {
  const block = (w, d) => `g.generate('block', { code: () => ({ P: [0, 0, 0, ${w}, 0, 0, ${w}, 0, ${d}, 0, 0, ${d}], polys: [[0, 3, 2, 1]] }) })`;
  // (a 400 x 300 m block cut into 3 m lots along every street, then into lots of 20 m^2)
  const e = await refused(build(`g.parcels('l', ${block(400, 300)}, { depth: 10, width: [3, 3] });`));
  assert.match(e.message, /lots/, e.message);
  await refused(build(`g.parcels('l', ${block(400, 300)}, { method: 'obb', maxArea: 20, minWidth: 1 });`), TIGHT, /lots/);
  // (a block 1,000 km a side in 1 m lots: four million of them)
  refusedInChild(`g => { g.parcels('l', ${block(1e6, 1e6)}, { depth: 1, width: [1, 1], simplify: 0 }); }`, /would allocate .* for the lots/, { limits: { values: 1e6 } });
  // the parcels tests' blocks, insides, roofs and buildings: as before
  const { values } = await cookIt(g => {
    const kerb = g.inset('kerb', build(`return ${block(100, 60)};`)(g), { distance: 3 });
    g.parcels('lots', kerb, { depth: 15, width: [6, 9], inner: true, seed: 1 }); g.parcels('obb', kerb, { method: 'obb', maxArea: 300, minWidth: 6, seed: 4 });
    const l2 = g.parcels('lots2', g.generate('b', { code: () => ({ P: [0, 0, 0, 0, 0, 60, 90, 0, 60, 90, 0, 0], polys: [[0, 1, 2, 3]] }) }), { depth: 14, width: [6, 9], seed: 2 });
    g.buildings('town', l2, { type: 'row' }); g.buildings('fp', l2, { type: 'row', output: 'footprints' });
  });
  const lots = values.get('lots').detail.parcels;
  assert.ok(lots.lots > 20 && lots.insides === 1, JSON.stringify(lots));
  assert.ok(values.get('obb').primCount > 10);
  assert.ok(values.get('town').detail.buildings.buildings > 20);
  assert.equal(values.get('fp').primCount, values.get('town').detail.buildings.parts);
});

// ------------------------------------------------------------------ economy
test('economy counts its sites, decades and flows as it runs, and the pairs a flow is drawn from', { timeout: 120000 }, async () => {
  // (every year for 200,000 years: before, ran until the end and then failed adding up its balance)
  const e = await refused(g => { g.economy('e', g.generate('p', { code: () => ({ P: [0, 0, 0, 10, 0, 0] }) }), { kinds: { mill: { make: 'flour', cap: 4, weights: {} } }, demand: { flour: [[0, 2]] }, start: -100000, end: 100000, step: 1 }); });
  assert.match(e.message, /economy's/, e.message);
  // (10,000 makers and 10,000 users of one good: a hundred million pairs its flows are drawn from)
  refusedInChild("g => { const p = g.generate('p', { code: () => { const P = []; for (let i = 0; i < 20000; i++) P.push(i, 0, 0); return { P }; } }); g.economy('e', p, { kinds: { a: { make: 'x', cap: 1, weights: {} }, b: { make: 'y', cap: 1, use: { x: 1 }, weights: {} } }, demand: { y: [[0, 10000]] }, start: 0, end: 0, step: 1 }); }", /pairs/);
  // the economy test's mills, and three chains over a road every ten years: as before
  const { values } = await cookIt(g => {
    const places = g.generate('places', { code: () => { const P = [], power = [], tag = []; for (let i = 0; i < 40; i++) { P.push(i * 50, 0, 0); power.push(Math.exp(-Math.abs(i - 30) / 3)); tag.push(i % 2 ? 'river' : 'town'); } return { P, attribs: { power: { type: 'f32', data: power }, tag: { type: 'str', data: tag } } }; } });
    g.economy('works', places, { kinds: { mill: { make: 'flour', cap: 4, use: { grain: 1.3 }, from: 1100, place: 'river', weights: { power: 3 } } }, demand: { flour: [[1100, 2], [1800, 20]] }, imports: { grain: 1100 }, start: 1100, end: 1800, step: 50 });
    const roads = g.generate('roads', { code: () => ({ P: [0, 0, -10, 2000, 0, -10, 1000, 0, -500, 1000, 0, 500], polys: [[0, 1], [2, 3]], closed: false }) });
    g.economy('chains', [places, roads], { kinds: { farm: { make: 'grain', cap: 3, from: 1000, place: 'town', weights: { power: -1 } }, mill: { make: 'flour', cap: 4, use: { grain: 1.3 }, from: 1100, to: 1700, place: 'river', weights: { power: 3 }, idle: 10 }, bakery: { make: 'bread', cap: 2, use: { flour: 1 }, from: 1300, weights: {} } }, demand: { bread: [[1300, 1], [1900, 12]], flour: [[1100, 2], [1800, 5]] }, imports: { grain: 1500 }, start: 1000, end: 2000, step: 10 });
  });
  const w = values.get('works').detail.economy, c = values.get('chains').detail.economy;
  assert.ok(w.sites >= 5 && w.balance < 1e-6, JSON.stringify(w));
  assert.equal(c.decades, 101); assert.ok(c.sites >= 5 && c.balance < 1e-6, JSON.stringify(c));
});

// ------------------------------------------------------------------ extrude and facade
test('extrude counts the prim attributes it carries onto every storey, facade the values every point holds', { timeout: 60000 }, async () => {
  // (one square footprint with two 16-number prim attributes, cut into 100 storeys: 15,282 values)
  await refused(g => { g.extrude('e', g.wrangle('t', g.generate('c', { code: () => ({ P: [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1], polys: [[0, 1, 2, 3]] }) }), { over: 'prim', writes: { a: 'f32x16', b: 'f32x16' }, code: () => {} }), { height: 100, floors: 1 }); }, TIGHT, /extrude .* would make 15282 values/);
  // (a 40 m building: more than the 588 points of 17 values these limits hold)
  await refused(g => { g.facade('f', g.generate('fp', { code: () => ({ P: [0, 0, 0, 12, 0, 0, 12, 0, 9, 0, 0, 9], polys: [[0, 1, 2, 3]] }) }), { height: 40, shopfronts: 'none', units: 0, roof: { tanks: 0, plant: 0, hut: 0, mast: 0 }, ledge: { every: 0, depth: 0.1, height: 0.1 }, parapet: [0, 0.2], sill: [0, 0.06], window: { width: 0.5, height: 0.5, sill: 0.9, recess: 0.1, frame: 0 } }); }, TIGHT, /facade would make more than 588 points of 17 values/);
  // the mesh test's tower, and two buildings carrying their prim attributes: as before
  const { values } = await cookIt(g => {
    const cw = g.generate('cw', { code: () => ({ P: [0, 0, 0, 0, 0, 2, 2, 0, 2, 2, 0, 0], polys: [[0, 1, 2, 3]] }) });
    g.extrude('tower', g.wrangle('tall', cw, { over: 'prim', writes: { height: 'f32', kind: 'f32', tint: 'f32x3' }, code: ({ height, kind }) => { height[0] = 9; kind[0] = 3; } }), { floors: 3 });
    const fp = g.generate('fp', { code: () => ({ P: [0, 0, 0, 12, 0, 0, 12, 0, 9, 0, 0, 9, 20, 0, 0, 32, 0, 0, 32, 0, 9, 20, 0, 9], polys: [[0, 1, 2, 3], [4, 5, 6, 7]] }) });
    g.facade('b', g.wrangle('tag', fp, { over: 'prim', writes: { height: 'f32', front: 'f32x3', colour: 'f32x3' }, code: ({ n, height, front }) => { for (let i = 0; i < n; i++) { height[i] = 22 + 9 * i; front.set([0, 0, 1], i * 3); } } }), { seed: 1, units: 0.5 });
  });
  const t = values.get('tower');
  assert.deepEqual([t.pointCount, t.primCount], [16, 14]); assert.equal(t.prims.get('tint').data.length, 42);
  const b = values.get('b');
  assert.ok(b.detail.facade.windows > 50 && b.points.get('colour').data.length === 3 * b.pointCount);
});

// ------------------------------------------------------------------ shortestpath
test("shortestpath counts its paths before it builds them, and holds its routes over a field to a work budget and the node's limits", { timeout: 120000 }, async () => {
  const chain = n => `g.generate('chain', { code: () => { const P = []; for (let i = 0; i < ${n}; i++) P.push(i, 0, 0); return { P, polys: [Array.from({ length: ${n} }, (_, i) => i)], closed: false }; } })`;
  // (a chain of 60 points, a path from its first to each other: 1,829 points)
  await refused(build(`g.shortestpath('p', ${chain(60)}, { from: 'P.x < 0.5', to: 'P.x > 0.5', output: 'paths' });`), TIGHT, /shortestpath \(59 paths, 1829 points in all\) would make/);
  // (10,000: fifty million points)
  refusedInChild(`g => { g.shortestpath('p', ${chain(10000)}, { from: 'P.x < 0.5', to: 'P.x > 0.5', output: 'paths' }); }`, /would make 50004999 points/);
  // (200 routes, each a search over a million cells)
  refusedInChild("g => { const f = g.heightfield('f', { size: [1000, 1000], dx: 1, layers: { height: '10 * sin(x / 30) * cos(z / 40)' } }); const e = g.generate('e', { code: () => { const P = [-499, 0, -499], s = [1]; for (let i = 0; i < 200; i++) { P.push(499 - (i % 20), 0, 499 - Math.floor(i / 20)); s.push(0); } return { P, attribs: { start: { type: 'f32', data: s } } }; } }); g.shortestpath('p', [e, f], { over: 'field', from: 'start > 0.5', to: 'start < 0.5' }); }", /would take .* route-cells .*WORK_LIMITS\.routes/);
  // (one route 3 km long over a 1 m field: some 3,000 points)
  await refused(g => { const f = g.heightfield('f', { size: [3000, 20], dx: 1 }); g.shortestpath('p', [g.generate('e', { code: () => ({ P: [-1490, 0, 0, 1490, 0, 0], attribs: { start: { type: 'f32', data: [1, 0] } } }) }), f], { over: 'field', from: 'start > 0.5', to: 'start < 0.5' }); }, { ...TIGHT, values: 1e5 }, /shortestpath \(1 routes over the field, \d+ points\) would make/);
  // the paths tests' routes and tree, and the roads test's highway over a ridge: as before
  const { values } = await cookIt(g => {
    const grid = g.grid('grid', { size: [4, 4], rows: 4, cols: 4 });
    g.shortestpath('route', grid, { from: 'P.x < -1.9 && P.z < -1.9', to: 'P.x > 1.9 && P.z > 1.9', output: 'paths' });
    g.shortestpath('all', grid, { from: 'P.x < -1.9 && P.z < -1.9', to: 'P.x > 1.9', output: 'paths' });
    const land = g.heightfield('land', { size: [2000, 1000], dx: 20, layers: { height: 'max(0, 150 - abs(x) * 0.5)', water: 'clamp((30 - abs(x - 700)) * 100, 0, 1)' } });
    const ends = g.generate('ends', { code: () => ({ P: [-950, 0, 0, 950, 0, 100], attribs: { start: { type: 'f32', data: [1, 0] } } }) });
    g.shortestpath('highway', [ends, land], { over: 'field', from: 'start > 0.5', to: 'start < 0.5', water: 'water', maxGrade: 0.05, bridgeCost: 1 });
  });
  assert.deepEqual([values.get('route').pointCount, values.get('route').detail.shortestpath.maxLength], [9, 8]);
  assert.equal(values.get('all').primCount, 5);
  const hw = values.get('highway').detail.shortestpath;
  assert.equal(hw.routes, 1); assert.ok(hw.tunnels > 0 && hw.bridges > 0, JSON.stringify(hw));
});

// ------------------------------------------------------------------ route
// the route test's headwall: an approach, a 70 degree face with a ledge, snow above (80 x 200 cells of 1 m)
const wall = g => g.fieldwrangle('wall', g.heightfield('f', { size: [80, 200], dx: 1, layers: { height: '0' } }), { writes: ['height', 'surface', 'snowDepth'], code: ({ n, z, height, surface, snowDepth }) => {
  const t = d => Math.tan(d * Math.PI / 180);
  for (let i = 0; i < n; i++) {
    const zz = z[i] + 100;
    let h = zz * t(12);
    if (zz > 80) h = 80 * t(12) + Math.min(zz - 80, 18) * t(72);
    if (zz > 98) h = 80 * t(12) + 18 * t(72) + Math.min(zz - 98, 3) * t(15);
    if (zz > 101) h = 80 * t(12) + 18 * t(72) + 3 * t(15) + Math.min(zz - 101, 16) * t(70);
    if (zz > 117) h = 80 * t(12) + 18 * t(72) + 3 * t(15) + 16 * t(70) + (zz - 117) * t(14);
    height[i] = h; const steep = zz > 80 && zz < 118;
    surface[i] = steep ? 0 : 3; snowDepth[i] = steep ? (zz > 98 && zz < 101 ? 0.1 : 0) : 1.6;
  }
} });
test('route counts its line and its samples (one every step metres) before they are made, and holds its searches to a work budget', { timeout: 120000 }, async () => {
  // (a sample every 0.1 m of the climb, some 2,000: their records, anchors and lines, even when only the anchors are wanted;
  // values 70,000, since the ground's grids are on the node's account too, some 230,000 values for its 80 x 200 cells: at
  // 60,000 the node's four times that is used up before the samples, and the dense line is what is refused)
  await refused(g => { g.route('r', wall(g), { start: [0, -90], summit: [0, 90], step: 0.1, output: 'anchors' }); }, { ...TIGHT, values: 70000 }, /route's samples \(one every 0\.1 m of its/);
  // (heights of ten thousand kilometres up and down every few metres: a line billions of metres long)
  refusedInChild("g => { const f = g.heightfield('f', { size: [64, 64], dx: 1, layers: { height: '1e7 * sin(x * 1.3) * cos(z * 0.7)' } }); g.route('r', f, { start: [-20, -20], summit: [20, 20], output: 'anchors' }); }", /route's samples/);
  // (300 waypoints back and forth across a 512 x 512 field, each leg's search over all of it)
  refusedInChild("g => { const f = g.heightfield('f', { size: [512, 512], dx: 1, layers: { height: '5 * sin(x / 20) + z * 0.01' } }); g.route('r', f, { start: [-250, -250], via: Array.from({ length: 300 }, (_, i) => (i % 2 ? [-250, -250] : [250, 250])), summit: [250, 250], margin: 1000, output: 'anchors' }); }", /would take .* cells searched .*WORK_LIMITS\.routeLegs/);
  // the route test's line, anchors and lines; a sample every 0.1 m with waypoints and a wide margin: as before
  const { values } = await cookIt(g => {
    const w = wall(g), opts = { start: [0, -90], summit: [0, 90] }, fine = { ...opts, via: [[20, -40], [-10, 60]], step: 0.1, margin: 300, descentCost: 3 };
    g.route('line', w, { ...opts, output: 'route' }); g.route('anchors', w, { ...opts, output: 'anchors' }); g.route('lines', w, { ...opts, output: 'lines' });
    g.route('fine', w, { ...fine, output: 'route' }); g.route('fineLines', w, { ...fine, output: 'lines' });
  });
  const line = values.get('line'), fine = values.get('fine');
  assert.deepEqual([line.pointCount, line.primCount], [258, 4]);
  assert.ok(values.get('anchors').pointCount > 10 && values.get('lines').primCount >= 1);
  assert.ok(fine.pointCount > 2000 && fine.detail.route.report.unprotectedMoves === 0, `${fine.pointCount}`);
  assert.ok(values.get('fineLines').pointCount > 500);
});
