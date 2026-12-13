// Roads: least-cost routes against brute force, grade-limited profiles, tensor-field streets, rule-grown streets and
// walker-worn paths.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { leastCostRoute, edgeCost, mask, profile, ROUTE_DEFAULTS } from '../../src/city/route.js';
import { TensorField, traceStreamlines } from '../../src/city/tensor.js';
import { growStreets, wornPaths, tidyNetwork } from '../../src/city/streets.js';
import { Network } from '../../src/city/network.js';
import { polylineLength } from '../../src/city/geom2.js';
import { rng } from '../../src/rand.js';

const gridOf = (nx, nz, dx, f) => { const data = new Float32Array(nx * nz); for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) data[k * nx + i] = f(i, k); return { nx, nz, dx, origin: [0, 0], data }; };

test('route: the least cost over random small grids equals exhaustive search (every simple path) and Bellman-Ford', () => {
  const r = rng(3);
  for (let trial = 0; trial < 6; trial++) {
    const H = gridOf(4, 4, 10, () => r() * 6), W = gridOf(4, 4, 10, () => (r() < 0.2 ? 1 : 0));
    const o = { ...ROUTE_DEFAULTS, reach: 1, water: W }, res = leastCostRoute(H, [5, 5], [35, 35], o);
    // exhaustive: depth-first over every simple path of the same moves
    const M = mask(1); let best = Infinity; const seen = new Uint8Array(16);
    const dfs = (i, k, c) => {
      if (c >= best) return;
      if (i === 3 && k === 3) { best = c; return; }
      for (const [a, b] of M) { const vi = i + a, vk = k + b; if (vi < 0 || vk < 0 || vi > 3 || vk > 3 || seen[vk * 4 + vi]) continue; seen[vk * 4 + vi] = 1; dfs(vi, vk, c + edgeCost(H, i, k, a, b, o)); seen[vk * 4 + vi] = 0; }
    };
    seen[0] = 1; dfs(0, 0, 0);
    assert.ok(Math.abs(res.cost - best) < 1e-9, `trial ${trial}: ${res.cost} vs ${best}`);
  }
  // a bigger neighbourhood on 7 x 6: Bellman-Ford over every move
  for (let trial = 0; trial < 4; trial++) {
    const H = gridOf(7, 6, 20, () => r() * 15), o = { ...ROUTE_DEFAULTS, reach: 3 }, res = leastCostRoute(H, [10, 10], [130, 110], o);
    const N = 42, d = new Float64Array(N).fill(Infinity); d[0] = 0;
    for (let it = 0; it < N; it++) for (let u = 0; u < N; u++) { if (!Number.isFinite(d[u])) continue; const i = u % 7, k = Math.floor(u / 7); for (const [a, b] of mask(3)) { const vi = i + a, vk = k + b; if (vi < 0 || vk < 0 || vi > 6 || vk > 5) continue; const v = vk * 7 + vi, c = d[u] + edgeCost(H, i, k, a, b, o); if (c < d[v]) d[v] = c; } }
    assert.ok(Math.abs(res.cost - d[5 * 7 + 6]) < 1e-9, `reach 3, trial ${trial}`);
  }
});

test('route: on flat ground the route is within 1.5% of the straight line; it goes round a lake unless bridging is cheap', () => {
  const H = gridOf(100, 100, 10, () => 0);
  for (const [a, b] of [[[5, 5], [995, 405]], [[5, 995], [705, 5]], [[105, 55], [905, 955]]]) {
    const res = leastCostRoute(H, a, b, { reach: 3 });
    const straight = Math.hypot(b[0] - a[0], b[1] - a[1]);
    assert.ok(res.length / straight < 1.015, `${res.length} vs ${straight}`);
  }
  const lake = gridOf(100, 100, 10, (i, k) => (Math.hypot(i - 50, k - 50) < 20 ? 1 : 0));
  const round = leastCostRoute(H, [5, 505], [995, 505], { water: lake, bridgeCost: 50 });
  const across = leastCostRoute(H, [5, 505], [995, 505], { water: lake, bridgeCost: 0.1 });
  assert.ok(round.length > 1040, `goes round: ${round.length}`); assert.ok(across.length < 1000, `bridges: ${across.length}`);
});

test('profile: a road over a ridge keeps to its grade, tunnels the top and bridges a river', () => {
  const pts = Array.from({ length: 201 }, (_, i) => [i * 10, 0]);
  const ridge = (x, z) => Math.max(0, 120 - Math.abs(x - 600) * 0.4);        // 40% sides, 120 m high
  const pr = profile(pts, ridge, { maxGrade: 0.05, tunnelDepth: 14, waterLevel: (x) => (Math.abs(x - 1500) < 40 ? 2 : null), clearance: 8 });
  assert.ok(pr.maxGrade <= 0.05 + 1e-9, `grade ${pr.maxGrade}`);
  const at = x => Math.round(x / 10);
  assert.equal(pr.kind[at(600)], 2, 'a tunnel under the crest'); assert.equal(pr.kind[at(1500)], 1, 'a bridge over the river');
  assert.ok(pr.road[at(1500)] >= 10 - 1e-9, 'deck at clearance over the water');
  assert.equal(pr.kind[at(100)], 0); assert.ok(Math.abs(pr.road[at(100)] - 0) < 1e-6, 'on the ground away from both');
});

test('tensor field: a grid field gives straight streets at its angle, both families, spaced at least dtest apart', () => {
  const ang = 0.3, f = new TensorField().grid({ angle: ang });
  const { lines } = traceStreamlines(f, { seeds: [[0, 0]], dsep: 60, domain: (x, z) => Math.abs(x) < 300 && Math.abs(z) < 300 });
  const maj = lines.filter(l => l.family === 0), min = lines.filter(l => l.family === 1);
  assert.ok(maj.length >= 6 && min.length >= 6, `${maj.length} major, ${min.length} minor`);
  for (const l of lines) {
    const a = l.points[0], b = l.points[l.points.length - 1], t = Math.atan2(b[1] - a[1], b[0] - a[0]) - ang - (l.family ? Math.PI / 2 : 0);
    assert.ok(Math.abs(Math.sin(t)) < 1e-3, 'straight and at the field angle');
  }
  // spacing: the midpoints of parallel major lines are at least dtest (30 m) apart across
  const offs = maj.map(l => { const p = l.points[Math.floor(l.points.length / 2)]; return -p[0] * Math.sin(ang) + p[1] * Math.cos(ang); }).sort((a, b) => a - b);
  for (let i = 1; i < offs.length; i++) assert.ok(offs[i] - offs[i - 1] > 30 - 1e-6, `gap ${offs[i] - offs[i - 1]}`);
  // into a network: planar, with rectangular blocks
  const net = new Network({ snap: 1 }); for (const l of lines) net.addPolyline(l.points, { kind: l.family + 1 });
  assert.deepEqual(net.crossings(), []);
  assert.ok(net.blocks({ minArea: 100 }).length >= 20);
});

test('tensor field: near a river line the streets turn to run along it; a radial field makes rings', () => {
  const river = [[-500, 0], [500, 0]];
  const f = new TensorField().grid({ angle: Math.PI / 4, weight: 0.3 }).line({ points: river, size: 80, weight: 3 });
  const [ex, ez] = f.dir(0, 10, 0); assert.ok(Math.abs(ez) < 0.07, 'along the river close to it');
  const [fx, fz] = f.dir(0, 400, 0); assert.ok(Math.abs(Math.abs(fx) - Math.SQRT1_2) < 0.01 && Math.abs(Math.abs(fz) - Math.SQRT1_2) < 0.01, 'the grid far from it');
  const rad = new TensorField().radial({ center: [0, 0], size: 1e9 });
  const [mx, mz] = rad.dir(100, 0, 1); assert.ok(Math.abs(mx) < 1e-9 && Math.abs(Math.abs(mz) - 1) < 1e-9, 'minor lines circle the centre');
});

test('rule-grown streets: a grid rule fills its domain with a planar network of right-angle junctions', () => {
  const net = new Network({ snap: 0.5 });
  growStreets(net, { seeds: [{ x: 0, z: 0, angle: 0 }, { x: 0, z: 0, angle: Math.PI }], rule: 'grid', segment: 30, blockLength: 90, domain: (x, z) => Math.abs(x) < 400 && Math.abs(z) < 300, maxSegments: 1500, seed: 2 });
  assert.deepEqual(net.crossings(), []);
  assert.ok(net.edgeCount > 200, `${net.edgeCount} edges`);
  for (const n of net.nodes()) { assert.ok(Math.abs(net.x[n]) <= 400 && Math.abs(net.z[n]) <= 300); }
  // junction angles: multiples of 90 degrees
  let off = 0, total = 0;
  for (const n of net.nodes()) for (const e of net.adj[n]) { const m = net.other(e, n), a = Math.atan2(net.z[m] - net.z[n], net.x[m] - net.x[n]); total++; if (Math.abs(Math.sin(2 * a)) > 0.05) off++; }
  assert.ok(off / total < 0.02, `${off} of ${total} edge ends off the grid`);
  assert.ok(net.blocks({ minArea: 1000 }).length > 20);
  const organic = new Network({ snap: 0.5 });
  growStreets(organic, { seeds: [{ x: 0, z: 0, angle: 0.4 }], rule: 'organic', segment: 25, blockLength: 60, domain: (x, z) => Math.hypot(x, z) < 300, maxSegments: 600, seed: 5 });
  assert.deepEqual(organic.crossings(), []); assert.ok(organic.edgeCount > 100);
  tidyNetwork(organic, { reach: 30, spur: 8 }); assert.deepEqual(organic.crossings(), []);
});

test('worn paths: walkers between three houses bundle their trails (shorter than the three direct paths); with no pull they walk straight', () => {
  const places = [{ x: 0, z: 0, weight: 1 }, { x: 120, z: 0, weight: 1 }, { x: 60, z: 104, weight: 1 }];
  const trips = [[0, 1, 1], [1, 2, 1], [2, 0, 1], [1, 0, 1], [2, 1, 1], [0, 2, 1]];
  const box = [-20, -20, 140, 124];
  const run = attraction => wornPaths({ places, trips, box, cell: 2, walkers: 30, steps: 7000, attraction, decay: 5000, seed: 4 });
  const length = res => { let L = 0; for (const e of res.network.edges()) L += res.network.length(e); return L; };
  const perimeter = 360, steiner = 120 * Math.sqrt(3);   // the triangle's sides vs the shortest network joining its corners
  const straight = run(0), bundled = run(2.5);
  assert.ok(Math.abs(length(straight) - perimeter) / perimeter < 0.06, `no pull: ${length(straight)} vs ${perimeter}`);
  assert.ok(length(bundled) < perimeter * 0.92, `bundled: ${length(bundled)} (direct ${perimeter})`);
  assert.ok(length(bundled) > steiner * 0.98, `never shorter than the Steiner tree ${steiner}`);
});

test('ops: a highway over a ridge (shortestpath over a field), tensor streets and worn paths in a graph', async () => {
  const { graph, cook } = await import('../../src/index.js');
  const { tempDir } = await import('./helpers.js');
  const { values } = await cook(graph('t', g => {
    const land = g.heightfield('land', { size: [2000, 1000], dx: 20, layers: { height: 'max(0, 150 - abs(x) * 0.5)', water: 'clamp((30 - abs(x - 700)) * 100, 0, 1)' } });
    const ends = g.generate('ends', { code: () => ({ P: [-950, 0, 0, 950, 0, 100], attribs: { start: { type: 'f32', data: [1, 0] } } }) });
    g.shortestpath('highway', [ends, land], { over: 'field', from: 'start > 0.5', to: 'start < 0.5', water: 'water', maxGrade: 0.05, bridgeCost: 1 });
    g.streets('grid', land, { method: 'tensor', box: [-950, -450, -350, 450], spacing: [100, 70], angle: 10, contours: 0, above: -1 });
    const homes = g.generate('homes', { code: () => ({ P: [-100, 0, -100, 100, 0, -100, 0, 0, 80], attribs: { weight: { type: 'f32', data: [1, 1, 1] } } }) });
    g.streets('paths', [land, homes], { method: 'walk', box: [-150, -150, 150, 150], cell: 4, steps: 3000 });
  }), { cacheDir: tempDir() });
  const hw = values.get('highway'), d = hw.detail.shortestpath;
  assert.equal(d.routes, 1); assert.ok(d.maxGrade <= 0.05 + 1e-9); assert.ok(d.tunnels > 0, 'it tunnels the 150 m ridge'); assert.ok(d.bridges > 0, 'and bridges the river');
  const st = values.get('grid'); assert.equal(st.detail.network.crossings, 0); assert.ok(st.detail.network.blocks > 20);
  const wp = values.get('paths'); assert.ok(wp.primCount > 3);
});
