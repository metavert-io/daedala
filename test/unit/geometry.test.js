// Geometry: strict attributes, the binary cache format, topology checks and the stats agents read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Geometry, Field, encode, decode, triangulate, stats, graph, cook } from '../../src/index.js';
import { rejectsWith, tempDir } from './helpers.js';

const quad = () => {
  const g = Geometry.fromPositions(new Float32Array([0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1]));
  return g.setPolys([[0, 1, 2, 3]]);
};

test('attributes are strict about names, types and sizes', async () => {
  const g = quad();
  g.points.add('foam', 'f32', 1);
  const e = await rejectsWith('missing_attribute', () => g.points.get('fome'));
  assert.match(e.hint, /foam/);
  await rejectsWith('attribute_type', () => g.points.get('foam', { type: 'i32' }));
  await rejectsWith('attribute_size', () => g.points.get('P', { size: 4 }));
  await rejectsWith('attribute_conflict', () => g.points.add('foam', 'f32', 3));
  assert.equal(g.points.add('foam', 'f32', 1), g.points.get('foam'), 'adding the same attribute again returns it');
});

test('encode and decode round-trip every part of a geometry', () => {
  const g = quad();
  g.points.add('id', 'i32', 1).data.set([1, -2, 3, -4]);
  g.points.add('mask', 'u32', 1).data.set([0, 1, 2, 4294967295]);
  g.points.add('name', 'str', 1).data.splice(0, 4, 'a', 'b', 'c', 'd');
  g.prims.add('Cd', 'f32', 3).data.set([0.1, 0.2, 0.3]);
  g.verts.add('uv', 'f32', 2).data.set([0, 0, 1, 0, 1, 1, 0, 1]);
  g.detail = { mpm: { dx: 0.1 }, note: 'x' };
  const f = new Field({ kind: 'height', dims: [3, 2], origin: [0, 0, 0], dx: 0.5 });
  f.addLayer('height').set([1, 2, 3, 4, 5, 6]);
  g.fields.set('terrain', f);
  g.frames = { fps: 10, times: new Float32Array([0, 0.1]), attribs: new Map([['P', { size: 3, data: new Float32Array(24).fill(7) }]]) };

  const h = decode(encode(g));
  h.validate();
  assert.deepEqual([...h.P], [...g.P]);
  assert.deepEqual([...h.points.data('id')], [1, -2, 3, -4]);
  assert.deepEqual([...h.points.data('mask')], [0, 1, 2, 4294967295]);
  assert.deepEqual(h.points.data('name'), ['a', 'b', 'c', 'd']);
  assert.deepEqual([...h.prims.data('Cd')], [...g.prims.data('Cd')]);
  assert.deepEqual([...h.verts.data('uv')], [0, 0, 1, 0, 1, 1, 0, 1]);
  assert.deepEqual([...h.vertPoint], [0, 1, 2, 3]);
  assert.deepEqual([...h.primClosed], [1]);
  assert.deepEqual(h.detail, g.detail);
  assert.deepEqual([...h.fields.get('terrain').layer('height')], [1, 2, 3, 4, 5, 6]);
  assert.equal(h.fields.get('terrain').dx, 0.5);
  assert.equal(h.frames.fps, 10);
  assert.deepEqual([...h.frames.attribs.get('P').data], [...g.frames.attribs.get('P').data]);
});

test('decode refuses files that are not geometry', async () => {
  await rejectsWith('bad_cache_file', () => decode(Buffer.from('not a geometry file at all')));
});

test('validate catches topology that points past the end', async () => {
  const g = quad();
  g.vertPoint[3] = 9;
  await rejectsWith('bad_geometry', () => g.validate());
});

test('triangulate fans each closed polygon', () => {
  const { tri, prim } = triangulate(quad());
  assert.deepEqual([...tri], [0, 1, 2, 0, 2, 3]);
  assert.deepEqual([...prim], [0, 0]);
});

test('box and sphere are closed meshes with no stray edges', async () => {
  const G = graph('t', g => { g.box('b', { size: [2, 1, 3] }); g.sphere('s', { radius: 0.5, rows: 12, cols: 24 }); });
  const { values } = await cook(G, { cacheDir: tempDir() });
  for (const name of ['b', 's']) {
    const m = stats(values.get(name)).mesh;
    assert.equal(m.openEdges, 0, `${name} has no open edges`);
    assert.equal(m.nonManifoldEdges, 0, `${name} has no non-manifold edges`);
    assert.equal(m.degenerate, 0, `${name} has no degenerate polygons`);
  }
  const b = stats(values.get('b'));
  assert.deepEqual(b.bbox.size, [2, 1, 3]);
  assert.equal(b.points, 8);
  assert.equal(b.prims, 6);
});

test('stats summarise attributes, including NaNs', () => {
  const g = quad();
  g.points.add('h', 'f32', 1).data.set([1, 2, 3, NaN]);
  const s = stats(g).point.h;
  assert.equal(s.min, 1);
  assert.equal(s.max, 3);
  assert.equal(s.nan, 1);
});
