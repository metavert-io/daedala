// The network: a planar graph that stays planar as segments go in, and whose faces close.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Network, networkDijkstra } from '../../src/city/network.js';
import { signedArea, splitByLine, area, minAreaRect, pointInPolygon } from '../../src/city/geom2.js';
import { rng } from '../../src/rand.js';

// Euler on the sphere, per component: V - E + (face cycles) = 2 for every connected component
function euler(net) {
  const faces = net.faces(), { count } = net.components();
  return { V: net.nodes().length, E: net.edgeCount, F: faces.length, C: count, ok: net.nodes().length - net.edgeCount + faces.length === 2 * count };
}

test('network: two crossing segments make a cross (5 nodes, 4 edges, 1 face cycle)', () => {
  const n = new Network();
  n.addSegment(-10, 0, 10, 0); n.addSegment(0, -10, 0, 10);
  assert.equal(n.nodes().length, 5); assert.equal(n.edgeCount, 4);
  const c = n.nearestNode(0, 0); assert.ok(c >= 0); assert.equal(n.degree(c), 4);
  const e = euler(n); assert.ok(e.ok, JSON.stringify(e)); assert.equal(e.F, 1);
});

test('network: a 4 x 4 street grid has 16 blocks of the right area, and Euler holds', () => {
  const n = new Network();
  for (let i = 0; i <= 4; i++) { n.addSegment(0, i * 100, 400, i * 100, { kind: 2 }); n.addSegment(i * 100, 0, i * 100, 400, { kind: 1 }); }
  assert.equal(n.nodes().length, 25); assert.equal(n.edgeCount, 40);
  const faces = n.faces(), bounded = faces.filter(f => f.area > 0), outer = faces.filter(f => f.area < 0);
  assert.equal(bounded.length, 16); assert.equal(outer.length, 1);
  for (const f of bounded) assert.ok(Math.abs(f.area - 10000) < 1e-6);
  assert.ok(Math.abs(outer[0].area + 160000) < 1e-6, 'the outside goes round the whole grid, clockwise');
  assert.ok(euler(n).ok);
  // every half-edge is in exactly one face: 2E half-edges in all
  assert.equal(faces.reduce((s, f) => s + f.edges.length, 0), 2 * n.edgeCount);
});

test('network: random segments stay planar; faces close; bounded areas add up to the outsides', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const r = rng(seed), n = new Network({ snap: 0.05, cell: 20 });
    for (let k = 0; k < 60; k++) n.addSegment(r() * 200, r() * 200, r() * 200, r() * 200, { kind: k % 3 });
    assert.deepEqual(n.crossings(), [], `seed ${seed}: no two edges cross`);
    const e = euler(n); assert.ok(e.ok, `seed ${seed}: ${JSON.stringify(e)}`);
    const faces = n.faces();
    for (const f of faces) assert.equal(n.other(f.edges[f.edges.length - 1], f.nodes[f.nodes.length - 1]), f.nodes[0], 'each face cycle closes');
    // per component, the bounded faces tile what the outer cycle encloses (no holes in one component's own faces...
    // nested components are separate cycles): total bounded area = - total outer area
    const inner = faces.filter(f => f.area > 0).reduce((s, f) => s + f.area, 0), outer = faces.filter(f => f.area < 0).reduce((s, f) => s + f.area, 0);
    assert.ok(Math.abs(inner + outer) < 1e-6 * Math.max(1, inner), `seed ${seed}: inner ${inner} vs outer ${outer}`);
  }
});

test('network: snapping joins near ends, T-junctions split the edge, overlaps do not duplicate', () => {
  const n = new Network({ snap: 0.5 });
  n.addSegment(0, 0, 100, 0);
  n.addSegment(50, 0.3, 50, 40);           // ends 0.3 m from the first: a T-junction
  assert.equal(n.edgeCount, 3);
  n.addSegment(20, 0, 80, 0);              // along the existing street: nothing new
  assert.equal(n.edgeCount, 5, 'the overlap splits at 20 and 80 but adds no parallel edge');
  n.addSegment(100.2, 0.1, 100, 50);       // starts at the first street's end
  const end = n.nearestNode(100, 0); assert.equal(n.degree(end), 2);
  assert.deepEqual(n.crossings(), []);
  assert.ok(euler(n).ok);
});

test('network: a dead end inside a block is stripped from the block outline', () => {
  const n = new Network();
  n.addPolyline([[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]]);
  n.addSegment(0, 50, 40, 50);   // a cul-de-sac into the block
  const b = n.blocks();
  assert.equal(b.length, 1);
  assert.equal(b[0].nodes.length, 5, 'the four corners and the cul-de-sac mouth');
  assert.ok(Math.abs(b[0].area - 10000) < 1e-9);
  assert.equal(new Set(b[0].edges).size, b[0].edges.length);
});

test('network: chains join edges between junctions; dijkstra finds the grid distance', () => {
  const n = new Network();
  n.addPolyline([[0, 0], [10, 0], [20, 0], [30, 0]], { kind: 1, width: 6 });
  n.addPolyline([[10, 0], [10, 10]], { kind: 1, width: 6 });
  const ch = n.chains();
  assert.equal(ch.length, 3);
  const { dist } = networkDijkstra(n, n.nearestNode(0, 0));
  assert.equal(dist[n.nearestNode(30, 0)], 30); assert.equal(dist[n.nearestNode(10, 10)], 20);
  const j = Network.fromJSON(JSON.parse(JSON.stringify(n.toJSON())));
  assert.equal(j.edgeCount, n.edgeCount); assert.equal(j.nodes().length, n.nodes().length);
});

test('geom2: splitting a concave polygon by a line keeps every bit of its area', () => {
  // a U shape: a line across both arms gives three pieces
  const U = [[0, 0], [30, 0], [30, 30], [20, 30], [20, 10], [10, 10], [10, 30], [0, 30]];
  const { left, right } = splitByLine(U, [0, 20], [1, 0]);
  assert.equal(left.length + right.length, 3);
  const total = [...left, ...right].reduce((s, p) => s + area(p), 0);
  assert.ok(Math.abs(total - area(U)) < 1e-9);
  for (const p of [...left, ...right]) assert.ok(signedArea(p) > 0, 'pieces keep the orientation');
  // a line through vertices
  const sq = [[0, 0], [10, 0], [10, 10], [0, 10]], s = splitByLine(sq, [0, 0], [1, 1]);
  assert.ok(Math.abs(s.left.reduce((a, p) => a + area(p), 0) - 50) < 1e-5 && Math.abs(s.right.reduce((a, p) => a + area(p), 0) - 50) < 1e-5);
  // random points: each is in exactly one piece (or on a cut)
  const r = rng(9);
  for (let k = 0; k < 200; k++) {
    const x = r() * 30, z = r() * 30, inU = pointInPolygon(x, z, U), hits = [...left, ...right].filter(p => pointInPolygon(x, z, p)).length;
    if (Math.abs(z - 20) > 1e-6) assert.equal(hits, inU ? 1 : 0);
  }
});

test('geom2: the smallest box round a rotated rectangle is that rectangle', () => {
  const a = 0.4, c = Math.cos(a), s = Math.sin(a), rect = [[-20, -5], [20, -5], [20, 5], [-20, 5]].map(([x, z]) => [x * c - z * s + 7, x * s + z * c - 3]);
  const m = minAreaRect(rect);
  assert.ok(Math.abs(m.area - 400) < 1e-6); assert.ok(Math.abs(m.hl - 20) < 1e-9 && Math.abs(m.hw - 5) < 1e-9);
  assert.ok(Math.abs(Math.abs(m.ux * c + m.uz * s) - 1) < 1e-9, 'the long axis');
  assert.ok(Math.abs(m.cx - 7) < 1e-9 && Math.abs(m.cz + 3) < 1e-9);
});

test('ops: network and blocks from curves in a graph (a 3 x 3 grid with one diagonal)', async () => {
  const { graph, cook } = await import('../../src/index.js');
  const { tempDir } = await import('./helpers.js');
  const { values } = await cook(graph('t', g => {
    const lines = g.generate('lines', { code: () => {
      const P = [], polys = [];
      for (let i = 0; i <= 3; i++) { const b = P.length / 3; P.push(0, 0, i * 50, 150, 0, i * 50, i * 50, 0, 0, i * 50, 0, 150); polys.push([b, b + 1], [b + 2, b + 3]); }
      const b = P.length / 3; P.push(0, 0, 0, 150, 0, 150); polys.push([b, b + 1]);
      return { P, polys, closed: false };
    } });
    const net = g.network('net', lines, { kind: 1 });
    g.blocks('blocks', net, { minArea: 10 });
  }), { cacheDir: tempDir() });
  const n = values.get('net').detail.network;
  assert.equal(n.euler, 0); assert.equal(n.crossings, 0);
  assert.equal(n.nodes, 16, 'the diagonal passes through the grid nodes'); assert.equal(n.edges, 24 + 3);
  const b = values.get('blocks');
  assert.equal(b.primCount, 9 + 3, 'the diagonal halves the three blocks it crosses');
  assert.ok(Math.abs(b.detail.blocks.area - 22500) < 1e-3);
});
