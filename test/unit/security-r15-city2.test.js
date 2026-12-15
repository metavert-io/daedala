// Security round 15 (city, the work budgets): loops of the city ops that a setting or an input could make run for hours
// had no work budget. Each now counts its work in its own units against WORK_LIMITS (geo/limits.js), before the loop
// starts where the settings say how much (plannedWork) or as it goes where only the run does (workCounter), so too much
// fails with over_limit instead of running on; and what they hold besides is counted against the node's memory account.
// Each test here failed before its fix (but the cases at the end of each, which show real settings work as before).
//
//   - traffic: every car every step, placing the cars and the junctions' tables (cars x steps up to 1e6 x 8.64e6 before);
//     its cars and junction tables (a byte for every pair of movements: arms^4) against the node's account;
//   - centrality: a search from every source (with samples 0, every node: nodes x (nodes + edges)), and what they hold;
//   - economy: its decades, sites, candidates, pairs of makers and users and the searches over its roads, as they come; its
//     balance no longer spreads every decade into Math.max's arguments (past some 125,000 decades the stack overflowed);
//   - parcels: the cutting and the merging of small lots (every small lot against every other), pairs of corners;
//   - streets (grow): each proposal taken and the queue it is picked from (the queue is scanned for each);
//   - skeleton, inset, roofs, parcels and buildings: their polygons' straight skeletons (a reflex vertex's next event looks
//     at every edge, the arcs' network checks each segment against the others), ear clipping and smallest boxes; and a
//     degenerate polygon whose skeleton left a vertex in no list fails (ok 0) instead of crashing; and what skeleton, roofs
//     and buildings make is held to the node's limits as each polygon or building is added.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { graph, cook } from '../../src/index.js';
import { straightSkeleton, roof } from '../../src/city/skeleton.js';
import { rejectsWith, tempDir } from './helpers.js';

const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));
const name = () => `c${Math.random().toString(36).slice(2)}`;
const build = src => new Function('g', src);
const cookIt = (b, limits) => cook(graph(name(), typeof b === 'string' ? build(b) : b), { cacheDir: tempDir(), ...(limits ? { limits } : {}) });
// a vanishing work multiplier: a loop that counts its work is refused once it passes a budget this small; before, nothing
// counted, and the same graph cooked
async function overBudget(b, pattern, work = 1e-3) {
  const e = await rejectsWith('over_limit', () => cookIt(b, { work }));
  assert.match(e.message, pattern, e.message);
  return e;
}
// in a child with a time limit, a small heap and no GPU (before the fixes these ran for minutes or hours): the error's code
// and message and how long it took, or 'stopped'
const cookChild = (src, { timeout = 30000, heap = 512, limits = null } = {}) => {
  const t = performance.now();
  const r = spawnSync(process.execPath, [`--max-old-space-size=${heap}`, '--input-type=module', '-e', `import { graph, cook } from ${JSON.stringify(INDEX)};
let out = { code: 'cooked' };
try { await cook(graph('big', g => { ${src} }), { cacheDir: process.argv[1]${limits ? `, limits: ${JSON.stringify(limits)}` : ''} }); } catch (e) { out = { code: e.code ?? String(e), message: e.message }; }
console.log(JSON.stringify(out));
process.exit(0);`, tempDir()], { encoding: 'utf8', timeout, env: { ...process.env, DAEDALA_NO_GPU: '1' } });
  const ms = performance.now() - t;
  if (r.status !== 0) return { code: `stopped (${r.signal ?? r.status})`, message: r.stderr.slice(-300), ms };
  return { ...JSON.parse(r.stdout.trim().split('\n').pop()), ms };
};
const refusedInChild = (src, pattern, options) => {
  const r = cookChild(src, options);
  assert.equal(r.code, 'over_limit', JSON.stringify(r));
  assert.match(r.message, pattern, r.message);
  assert.ok(r.ms < 20000, `${Math.round(r.ms)} ms`);
  return r;
};

// n lines along x and n along z, L metres long, all crossing (as the first city test's)
const crossing = (n, L, node = 'lines') => `g.generate('${node}', { code: () => { const P = [], polys = []; for (let i = 0; i < ${n}; i++) { const b = P.length / 3, d = i * ${L / n}; P.push(0, 0, d + 1, ${L}, 0, d + 2, d + 3, 0, 0, d + 4, 0, ${L}); polys.push([b, b + 1], [b + 2, b + 3]); } return { P, polys, closed: false }; } })`;
// n straight streets from one point, r metres long: one junction of n arms
const star = (n, r) => `g.generate('star', { code: () => { const P = [0, 0, 0], polys = []; for (let i = 0; i < ${n}; i++) { const a = i / ${n} * Math.PI * 2; P.push(Math.cos(a) * ${r}, 0, Math.sin(a) * ${r}); polys.push([0, i + 1]); } return { P, polys, closed: false }; } })`;
// a closed polygon of n corners round a wavy circle (its skeleton has some n/2 reflex corners)
const wavy = (n, node = 'poly') => `g.generate('${node}', { code: () => { const P = [], poly = []; for (let i = 0; i < ${n}; i++) { const t = i / ${n} * Math.PI * 2, r = 400 * (1 + 0.08 * Math.sin(40 * t)); P.push(Math.cos(t) * r, 0, Math.sin(t) * r); poly.push(${n} - 1 - i); } return { P, polys: [poly] }; } })`;
const block = (w, d) => `g.generate('block', { code: () => ({ P: [0, 0, 0, ${w}, 0, 0, ${w}, 0, ${d}, 0, 0, ${d}], polys: [[0, 3, 2, 1]] }) })`;

// ------------------------------------------------------------------ traffic
test('traffic counts its car-steps before any car is placed, and its cars and junction tables against the node\'s account', { timeout: 180000 }, async () => {
  // (a million cars for a day at 0.01 s: 8.64e12 car-steps; before, they drove on for years)
  refusedInChild(`g.traffic('t', g.network('n', ${crossing(4, 400)}), { cars: 1000000, seconds: 86400, dt: 0.01 });`, /traffic would take .* car-steps \(1000000 cars x 8640000 steps/);
  // (no time at all, but a million cars to place along 20,000 streets, each drawn along all of them)
  refusedInChild(`g.traffic('t', g.network('n', ${crossing(100, 5000)}), { cars: 1000000, seconds: 0 });`, /traffic would take .* car-steps \(1000000 cars x 0 steps, and placing them on 20200 streets/);
  // (one junction of 240 arms: a table of a byte for every pair of movements, 240^4, some 3.3 GB, filled in one by one)
  refusedInChild(`g.traffic('t', g.network('n', ${star(240, 400)}), { cars: 10, seconds: 1 });`, /traffic 't' would allocate .* values for the junctions' tables/);
  // (300 cars on a small grid, each counted as it is placed, against limits that hold the grid and some 200 cars)
  const e = await rejectsWith('over_limit', () => cookIt(`g.traffic('t', g.network('n', ${crossing(6, 600)}), { cars: 300, seconds: 1 });`, { values: 6e4 }));
  assert.match(e.message, /traffic 't' would hold .* \(the cars the last of them\)/, e.message);
  // the traffic test's rush hour; 260 cars for four minutes (Polis's transport check) within a tenth of the budget; and
  // the cars of the first city test's grid: as before
  const { values } = await cookIt(g => {
    g.traffic('rush', g.streets('grown', { method: 'grow', rule: 'grid', box: [-300, -300, 300, 300], segment: 40, blockLength: 120, maxSegments: 300 }), { cars: 80, seconds: 120 });
    g.traffic('cars', g.network('big', build(`return ${crossing(40, 1480)};`)(g), { kind: 2 }), { cars: 150, seconds: 30, output: 'cars' });
  });
  assert.ok(values.get('rush').detail.traffic.cars > 50 && values.get('rush').primCount > 100);
  assert.equal(values.get('cars').pointCount, 149);
  const polis = await cookIt(`g.traffic('t', g.network('n', ${crossing(30, 1500)}), { cars: 260, seconds: 240, dt: 0.1 });`, { work: 0.1 });
  assert.ok(polis.values.get('t').detail.traffic.cars > 250, JSON.stringify(polis.values.get('t').detail));
});

// ------------------------------------------------------------------ centrality
test('centrality counts its searches (every source over the network) before it starts, and what they hold', { timeout: 180000 }, async () => {
  // (every one of 10,400 junctions and ends a source: some 3e8 source-searches; before, a minute and a half)
  refusedInChild(`g.centrality('c', g.network('n', ${crossing(100, 5000)}), { samples: 0 });`, /centrality would take .* source-searches \(10400 sources, each over 10400 nodes and 20200 edges\)/);
  // (its searches' distances, paths and counts, about half as much again as the network: more than these limits hold)
  const e = await rejectsWith('over_limit', () => cookIt(`g.centrality('c', ${crossing(20, 400)}, { samples: 8 });`, { values: 2e4 }));
  assert.match(e.message, /the centrality's searches/, e.message);
  // 64 samples of the same network, and every source of the landuse test's comb: as before
  const { values } = await cookIt(`g.centrality('c', g.network('n', ${crossing(100, 5000)}), { samples: 64 }); g.centrality('all', g.network('m', ${crossing(12, 300, 'comb')}));`);
  assert.equal(values.get('c').primCount, 20200); assert.equal(values.get('all').pointCount, 192);
});

// ------------------------------------------------------------------ economy
const places = n => `g.generate('p', { code: () => { const P = [], tag = []; for (let i = 0; i < ${n}; i++) { P.push((i * 37) % 1000, 0, Math.floor(i / 30) * 7); tag.push(i % 2 ? 'A' : 'B'); } return { P, attribs: { tag: { type: 'str', data: tag } } }; } })`;
const chain = { a: { make: 'x', cap: 1, place: 'A', weights: {} }, b: { make: 'y', cap: 1, use: { x: 1 }, place: 'B', weights: {} } };
test('economy holds its run to a work budget as it goes, and adds up its balance over any number of decades', { timeout: 180000 }, async () => {
  // (every year for 200,000 years: before, the balance spread every decade into Math.max's arguments and overflowed the stack)
  const { values } = await cookIt(g => { g.economy('e', g.generate('p', { code: () => ({ P: [0, 0, 0, 10, 0, 0] }) }), { kinds: { mill: { make: 'flour', cap: 4, weights: {} } }, demand: { flour: [[0, 2]] }, start: -100000, end: 100000, step: 1 }); });
  const d = values.get('e').detail.economy;
  assert.deepEqual([d.decades, d.sites, d.balance], [200001, 1, 0]);
  // (200 makers and 200 users for 20 years: 40,000 pairs costed and sorted a year, the run counted as it goes)
  await overBudget(`g.economy('e', ${places(400)}, { kinds: ${JSON.stringify(chain)}, demand: { y: [[0, 200]] }, start: 0, end: 19, step: 1 });`, /economy has taken more than .* steps \(its decades, sites, candidates and pairs/);
  // (the same over roads: a search from every maker's end of the road)
  const roads = `g.generate('roads', { code: () => { const P = [], polys = []; for (let i = 0; i < 30; i++) { const b = P.length / 3; P.push(0, 0, i * 7 - 1, 1000, 0, i * 7 - 1, i * 34, 0, 0, i * 34, 0, 210); polys.push([b, b + 1], [b + 2, b + 3]); } return { P, polys, closed: false }; } })`;
  await overBudget(`g.economy('e', [${places(400)}, ${roads}], { kinds: ${JSON.stringify(chain)}, demand: { y: [[0, 200]] }, start: 0, end: 1, step: 1 });`, /economy has taken more than/, 1e-4);
  // the economy test's mills and three chains over a road every ten years, within a hundredth of the budget: as before
  const r = await cookIt(g => {
    const pl = g.generate('places', { code: () => { const P = [], power = [], tag = []; for (let i = 0; i < 40; i++) { P.push(i * 50, 0, 0); power.push(Math.exp(-Math.abs(i - 30) / 3)); tag.push(i % 2 ? 'river' : 'town'); } return { P, attribs: { power: { type: 'f32', data: power }, tag: { type: 'str', data: tag } } }; } });
    g.economy('works', pl, { kinds: { mill: { make: 'flour', cap: 4, use: { grain: 1.3 }, from: 1100, place: 'river', weights: { power: 3 } } }, demand: { flour: [[1100, 2], [1800, 20]] }, imports: { grain: 1100 }, start: 1100, end: 1800, step: 50 });
    const rd = g.generate('roads', { code: () => ({ P: [0, 0, -10, 2000, 0, -10, 1000, 0, -500, 1000, 0, 500], polys: [[0, 1], [2, 3]], closed: false }) });
    g.economy('chains', [pl, rd], { kinds: { farm: { make: 'grain', cap: 3, from: 1000, place: 'town', weights: { power: -1 } }, mill: { make: 'flour', cap: 4, use: { grain: 1.3 }, from: 1100, to: 1700, place: 'river', weights: { power: 3 }, idle: 10 }, bakery: { make: 'bread', cap: 2, use: { flour: 1 }, from: 1300, weights: {} } }, demand: { bread: [[1300, 1], [1900, 12]], flour: [[1100, 2], [1800, 5]] }, imports: { grain: 1500 }, start: 1000, end: 2000, step: 10 });
  }, { work: 0.01 });
  const w = r.values.get('works').detail.economy, c = r.values.get('chains').detail.economy;
  assert.ok(w.sites >= 5 && w.balance < 1e-6, JSON.stringify(w));
  assert.equal(c.decades, 101); assert.ok(c.sites >= 5 && c.balance < 1e-6, JSON.stringify(c));
});

// ------------------------------------------------------------------ parcels
test('parcels hold their cutting and merging to a work budget as they go (pairs of corners)', { timeout: 180000 }, async () => {
  // (a 3 km block in 1 m lots 2 m deep, every one too small and merged into a neighbour: each looks along all the others)
  await overBudget(`g.parcels('l', ${block(3000, 60)}, { depth: 2, width: [1, 1], simplify: 0 });`, /parcels has taken more than .* pairs of corners/);
  // (a round block of 2,000 corners cut into 300 m^2 boxes: each box's frontage against every corner of the block)
  await overBudget(`g.parcels('l', ${wavy(2000)}, { method: 'obb', maxArea: 300, minWidth: 2 });`, /parcels has taken more than .* pairs of corners/);
  // the parcels tests' blocks, insides and buildings, within a hundredth of the budget: as before
  const { values } = await cookIt(g => {
    const kerb = g.inset('kerb', build(`return ${block(100, 60)};`)(g), { distance: 3 });
    g.parcels('lots', kerb, { depth: 15, width: [6, 9], inner: true, seed: 1 }); g.parcels('obb', kerb, { method: 'obb', maxArea: 300, minWidth: 6, seed: 4 });
    const l2 = g.parcels('lots2', g.generate('b', { code: () => ({ P: [0, 0, 0, 0, 0, 60, 90, 0, 60, 90, 0, 0], polys: [[0, 1, 2, 3]] }) }), { depth: 14, width: [6, 9], seed: 2 });
    g.buildings('town', l2, { type: 'row' });
  }, { work: 0.01 });
  const lots = values.get('lots').detail.parcels;
  assert.ok(lots.lots > 20 && lots.insides === 1, JSON.stringify(lots));
  assert.ok(values.get('obb').primCount > 10 && values.get('town').detail.buildings.buildings > 20);
});

// ------------------------------------------------------------------ streets (grow)
test('streets (grow) counts each proposal it takes and the queue it is picked from', { timeout: 180000 }, async () => {
  // (20,000 segments of organic streets in a 6 km box; maxSegments goes to a million)
  await overBudget("g.streets('s', [], { method: 'grow', rule: 'organic', box: [-3000, -3000, 3000, 3000], segment: 20, blockLength: 40, maxSegments: 20000 });", /streets \(grow\) has taken more than .* units of growing/);
  // the traffic test's grown grid, and 2,600 suburban segments (Polis's) within a tenth of the budget: as before
  const { values } = await cookIt(g => {
    g.streets('grid', { method: 'grow', rule: 'grid', box: [-300, -300, 300, 300], segment: 40, blockLength: 120, maxSegments: 300 });
    g.streets('suburb', [], { method: 'grow', rule: 'suburb', box: [-3000, -3000, 3000, 3000], segment: 42, blockLength: 115, maxSegments: 2600, seed: 3 });
  }, { work: 0.1 });
  assert.ok(values.get('grid').detail.streets.added > 100);
  assert.ok(values.get('suburb').detail.streets.added > 1000, JSON.stringify(values.get('suburb').detail.streets));
});

// ------------------------------------------------------------------ skeleton, inset, roofs, buildings
test("skeleton, inset, roofs and buildings hold their polygons' skeletons, triangles and boxes to a work budget as they go", { timeout: 180000 }, async () => {
  // (one polygon of 40,000 corners, half of them reflex: each of those looks along every edge for its first event, some
  // 1e10 vertex-edge pairs, before its arcs' network checks each segment against the others; before, minutes)
  const comb = "g.generate('comb', { code: () => { const P = [], poly = []; for (let i = 0; i < 40000; i++) { const t = i / 40000 * Math.PI * 2, r = i % 2 ? 399 : 400; P.push(Math.cos(t) * r, 0, Math.sin(t) * r); poly.push(39999 - i); } return { P, polys: [poly] }; } })";
  refusedInChild(`g.skeleton('s', ${comb});`, /skeleton has taken more than .* pairs of vertices/);
  // (the same at 2,000 corners as insets and hip roofs, a flat roof over a spiral of 3,000 (ear clipping), and a building on
  // a round lot of 4,000 corners (its smallest box))
  await overBudget(`g.inset('i', ${wavy(2000)}, { distance: 5 });`, /inset has taken more than .* pairs of vertices/);
  await overBudget(`g.roofs('r', ${wavy(2000)}, { kind: 'hip' });`, /roofs has taken more than .* pairs of vertices/);
  const spiral = "g.generate('spiral', { code: () => { const P = [], poly = []; for (let i = 0; i < 1500; i++) { const a = i * 0.02, r = 10 + i * 0.5; P.push(Math.cos(a) * r, 0, Math.sin(a) * r); } for (let i = 1499; i >= 0; i--) { const a = i * 0.02, r = 14 + i * 0.5; P.push(Math.cos(a) * r, 0, Math.sin(a) * r); } for (let i = 2999; i >= 0; i--) poly.push(i); return { P, polys: [poly] }; } })";
  await overBudget(`g.roofs('r', ${spiral}, { kind: 'flat' });`, /roofs has taken more than .* pairs of vertices/);
  const round = "g.generate('lot', { code: () => { const P = [], poly = []; for (let i = 0; i < 4000; i++) { const t = i / 4000 * Math.PI * 2; P.push(Math.cos(t) * 60, 0, Math.sin(t) * 60); poly.push(3999 - i); } return { P, polys: [poly] }; } })";
  await overBudget(`g.buildings('b', ${round}, { type: 'row' });`, /buildings has taken more than .* pairs of vertices/, 1e-5);
  // (and what they make, held to the node's limits as each polygon's skeleton or roof, or each building, is added: 200
  // rectangles' skeletons, roofs and buildings make more points than these limits hold; before, made in full and then found
  // to have too many)
  const TIGHT = { points: 1000, prims: 1000, vertices: 4000, values: 10000, chars: 10000 };
  const rects = "g.generate('rects', { code: () => { const P = [], polys = []; for (let i = 0; i < 200; i++) { const x = (i % 20) * 30, z = Math.floor(i / 20) * 30, b = P.length / 3; P.push(x, 0, z, x, 0, z + 12, x + 20, 0, z + 12, x + 20, 0, z); polys.push([b, b + 1, b + 2, b + 3]); } return { P, polys }; } })";
  for (const [op, set] of [['skeleton', ''], ['roofs', ", { kind: 'hip' }"], ['buildings', ", { type: 'row' }"]]) {
    const e = await rejectsWith('over_limit', () => cookIt(`g.${op}('o', ${rects}${set});`, TIGHT));
    assert.match(e.message, new RegExp(`^${op} \\(.* so far\\) would make`), e.message);
  }
  // (a 48-pointed star whose skeleton's split leaves a vertex in no list: before, straightSkeleton threw, for a page's plan or
  // an op given such a polygon; now it fails (ok false), as a degenerate polygon's does, and a roof over it falls back to flat)
  const star48 = Array.from({ length: 48 }, (_, i) => [Math.cos(i / 48 * 2 * Math.PI) * 21 * (i % 2 ? 0.6 : 1), Math.sin(i / 48 * 2 * Math.PI) * 21 * (i % 2 ? 0.6 : 1)]);
  assert.equal(straightSkeleton(star48).ok, false); assert.equal(roof(star48, { kind: 'hip' }).kind, 'flat');
  // the parcels test's insets, roofs and skeletons, and a row of buildings, within a hundredth of the budget: as before
  const { values } = await cookIt(g => {
    const kerb = g.inset('kerb', build(`return ${block(100, 60)};`)(g), { distance: 3 });
    const lots = g.parcels('lots', kerb, { depth: 15, width: [6, 9], inner: true, seed: 1 });
    const fp = g.inset('fp', g.blast('lotsonly', lots, { select: 'lot < 0', class: 'prim' }), { distance: 0.5 });
    g.roofs('roofs', fp, { kind: 'gable', pitch: 40, height: 7 }); g.skeleton('sk', kerb);
    g.buildings('town', lots, { type: 'row' });
  }, { work: 0.01 });
  assert.equal(values.get('sk').detail.skeleton.failed, 0);
  assert.ok(values.get('roofs').primCount > 0 && values.get('town').detail.buildings.buildings > 10);
});
