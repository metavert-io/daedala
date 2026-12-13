// shortestpath: routes over a mesh's edges, as a tree or one polyline per end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { rejectsWith, tempDir } from './helpers.js';

const run = build => cook(graph('t', build), { cacheDir: tempDir() });
// a 4 x 4 m grid of 1 m quads: corner (-2, -2) to corner (2, 2); edges run along x and z only
const grid = g => g.grid('grid', { size: [4, 4], rows: 4, cols: 4 });

test('paths: an edge route between opposite corners is 8 m long; a cost attribute scales it', async () => {
  const { values } = await run(g => {
    const w = g.wrangle('weighted', grid(g), { reads: ['P'], writes: { resistance: 'f32' }, code: ({ n, resistance }) => { for (let i = 0; i < n; i++) resistance[i] = 2; } });
    g.shortestpath('route', w, { from: 'P.x < -1.9 && P.z < -1.9', to: 'P.x > 1.9 && P.z > 1.9', output: 'paths' });
    g.shortestpath('dear', w, { from: 'P.x < -1.9 && P.z < -1.9', to: 'P.x > 1.9 && P.z > 1.9', output: 'paths', cost: 'resistance' });
  });
  const r = values.get('route');
  assert.equal(r.primCount, 1); assert.equal(r.pointCount, 9, 'eight edges, nine points');
  assert.equal(r.detail.shortestpath.maxLength, 8); assert.equal(r.detail.shortestpath.maxCost, 8);
  assert.equal(values.get('dear').detail.shortestpath.maxCost, 16);
  assert.equal(values.get('dear').detail.shortestpath.maxLength, 8);
});

test('tree: one start, the five points of the far edge: flow adds up, branches split off, each end a tip', async () => {
  const { values } = await run(g => g.shortestpath('tree', grid(g), { from: 'P.x < -1.9 && P.z < -1.9', to: 'P.x > 1.9' }));
  const t = values.get('tree'), flow = t.points.data('flow'), parent = t.points.data('parent'), end = t.points.data('end'), tip = t.points.data('tip');
  const root = [...parent].indexOf(-1);
  assert.equal(flow[root], 5, 'all five ends drain to the start');
  assert.equal(end.reduce((a, b) => a + b, 0), 5);
  for (let i = 0; i < t.pointCount; i++) if (tip[i]) assert.equal(end[i], 1, 'a tip is an end');
  for (let i = 0; i < t.pointCount; i++) if (parent[i] >= 0) assert.ok(flow[parent[i]] >= flow[i], 'flow never grows toward the tips');
  // every curve is a chain of parent links
  for (let p = 0; p < t.primCount; p++) { const v = Array.from(t.vertPoint.subarray(t.primStart[p], t.primStart[p + 1])); for (let k = 1; k < v.length; k++) assert.equal(parent[v[k]], v[k - 1]); }
  assert.equal(t.detail.shortestpath.maxLength, 8);
  assert.ok(t.detail.shortestpath.maxDepth >= 1);
});

test('shortestpath counts ends it cannot reach, and fails when there is nothing to route', async () => {
  const { values } = await run(g => {
    const two = g.merge('two', [grid(g), g.grid('far', { size: [1, 1], rows: 1, cols: 1, center: [10, 0, 0] })]);
    g.shortestpath('some', two, { from: 'P.x < -1.9 && P.z < -1.9', to: 'P.x > 1.9' });
  });
  assert.equal(values.get('some').detail.shortestpath.unreached, 4);
  await rejectsWith('no_starts', () => run(g => g.shortestpath('x', grid(g), { from: 'P.y > 1', to: 'P.x > 1.9' })));
});

test('subdivide: four triangles for one, shared edges share their midpoint, attributes interpolated', async () => {
  const { values } = await run(g => {
    const t = g.wrangle('tagged', g.generate('two', { code: () => ({ P: [0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 1], polys: [[0, 1, 2], [1, 3, 2]] }) }), { reads: ['P'], writes: { h: 'f32' }, code: ({ n, P, h }) => { for (let i = 0; i < n; i++) h[i] = P[i * 3] * 10; } });
    g.subdivide('finer', t, { levels: 2 });
  });
  const f = values.get('finer');
  assert.equal(f.primCount, 2 * 16);
  assert.equal(f.pointCount, 25, 'a 2 x 2 quad split twice: a 5 x 5 lattice');
  const P = f.P, h = f.points.data('h');
  for (let i = 0; i < f.pointCount; i++) assert.ok(Math.abs(h[i] - P[i * 3] * 10) < 1e-5, 'h follows x');
});
