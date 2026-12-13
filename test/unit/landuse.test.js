// Land value and growth: betweenness against exact counts, and growth that meets demand on the best lots first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { betweenness, growLandUse, valueOf } from '../../src/city/landuse.js';
import { Network } from '../../src/city/network.js';

test('betweenness: a path of n nodes gives i (n - 1 - i) per node and (i + 1)(n - 1 - i) per edge', () => {
  const n = 7, net = new Network();
  for (let i = 0; i + 1 < n; i++) net.addSegment(i * 10, 0, (i + 1) * 10, 0);
  const b = betweenness(net);
  for (let i = 0; i < n; i++) assert.ok(Math.abs(b.node[net.nearestNode(i * 10, 0)] - i * (n - 1 - i)) < 1e-9);
  for (const e of net.edges()) { const i = Math.min(net.x[net.a[e]], net.x[net.b[e]]) / 10; assert.ok(Math.abs(b.edge[e] - (i + 1) * (n - 1 - i)) < 1e-9); }
});

test('betweenness: a star (centre (n-1)(n-2)/2, each spoke n-1) and a square (each node 1/2, each edge 2)', () => {
  const star = new Network(), n = 6;
  for (let k = 0; k < n - 1; k++) star.addSegment(0, 0, 10 * Math.cos(k), 10 * Math.sin(k));
  const b = betweenness(star);
  assert.ok(Math.abs(b.node[star.nearestNode(0, 0)] - (n - 1) * (n - 2) / 2) < 1e-9);
  for (const e of star.edges()) assert.ok(Math.abs(b.edge[e] - (n - 1)) < 1e-9);
  const sq = new Network(); sq.addPolyline([[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]);
  const c = betweenness(sq);
  for (const v of sq.nodes()) assert.ok(Math.abs(c.node[v] - 0.5) < 1e-9);
  for (const e of sq.edges()) assert.ok(Math.abs(c.edge[e] - 2) < 1e-9);
  // sampling every source is the exact answer
  const d = betweenness(sq, { samples: 4 }); for (const v of sq.nodes()) assert.ok(Math.abs(d.node[v] - 0.5) < 1e-9);
});

test('value: goods average, nuisances subtract, clamped to 0..1', () => {
  assert.equal(valueOf({}, [{ f: () => 1, w: 2 }, { f: () => 0, w: 2 }]), 0.5);
  assert.equal(valueOf({}, [{ f: () => 1, w: 1 }, { f: () => 0.5, w: -1 }]), 0.5);
  assert.equal(valueOf({}, [{ f: () => 0.2, w: 1 }, { f: () => 1, w: -1 }]), 0);
});

test('growth: demand is met each step, best lots first, zones kept, and valuable lots are rebuilt denser', () => {
  // a row of lots, more valuable toward x = 0 and growing more so over time
  const lots = Array.from({ length: 200 }, (_, i) => ({ id: i, x: i, area: 400, from: 1800, ...(i % 20 === 7 ? { zone: 'none' } : i >= 180 ? { zone: 'industry' } : {}) }));
  const score = (l, u, y) => (u === 'industry' ? 0.5 : Math.max(0, 1 - l.x / 200)) * (y >= 1950 ? 1.5 : 1);
  const demand = (u, y) => (u === 'home' ? 20000 + (y - 1800) * 300 : u === 'industry' ? 4000 : 0);
  const storeys = (l, u, v) => (u === 'home' ? 1 + Math.floor(v * 4) : 1);
  const res = growLandUse({ lots, uses: ['home', 'industry'], score, demand, storeys, start: 1800, end: 2000, step: 10, minAge: 30 });
  for (const b of res.built) {
    const target = demand('home', b.year);
    assert.ok(b.floor.home >= target - 1e-6, `home floor ${b.floor.home} vs ${target} in ${b.year}`);
    assert.ok(b.floor.home < target + 400 * 0.6 * 6, 'not more than one building over');
  }
  // never built where zoned none; industry only on industry lots
  lots.forEach((l, i) => { if (l.zone === 'none') assert.equal(res.history[i].length, 0); if (l.zone === 'industry') assert.ok(res.history[i].every(h => h.use === 'industry')); });
  // the first homes went up on the most valuable lots
  const first = lots.map((l, i) => [l.x, res.history[i].find(h => h.use === 'home')?.year ?? Infinity]).filter(p => p[1] === 1800).map(p => p[0]);
  assert.ok(Math.max(...first) < 80, `first homes at x <= ${Math.max(...first)}`);
  // some of the best lots were rebuilt taller after the value rose
  const rebuilt = res.history.filter(h => h.length > 1 && h[h.length - 1].storeys > h[0].storeys).length;
  assert.ok(rebuilt > 5, `${rebuilt} lots rebuilt denser`);
});

test('ops: centrality marks the through street of a comb as the busiest', async () => {
  const { graph, cook } = await import('../../src/index.js');
  const { tempDir } = await import('./helpers.js');
  const { values } = await cook(graph('t', g => {
    const comb = g.generate('comb', { code: () => { const P = [0, 0, 0, 400, 0, 0], polys = [[0, 1]]; for (let i = 0; i <= 4; i++) { const b = P.length / 3; P.push(i * 100, 0, 0, i * 100, 0, 80); polys.push([b, b + 1]); } return { P, polys, closed: false }; } });
    g.centrality('c', g.network('n', comb));
  }), { cacheDir: tempDir() });
  const c = values.get('c'), share = c.prims.data('share'), P = c.P;
  for (let p = 0; p < c.primCount; p++) {
    const a = c.vertPoint[c.primStart[p]], b = c.vertPoint[c.primStart[p] + 1];
    const along = Math.abs(P[a * 3 + 2]) < 1e-6 && Math.abs(P[b * 3 + 2]) < 1e-6, mid = Math.min(P[a * 3], P[b * 3]) === 100 || Math.min(P[a * 3], P[b * 3]) === 200;
    if (along && mid) assert.equal(share[p], 1, 'the middle of the spine carries the most');
  }
});
