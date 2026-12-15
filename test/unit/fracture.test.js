// fracture: Voronoi pieces of closed meshes, closed themselves, volumes adding up, caps marked inside.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { stats } from '../../src/geo/stats.js';
import { tempDir } from './helpers.js';

const run = build => cook(graph('t', build), { cacheDir: tempDir() });
const volumes = g => { const v = new Map(), P = g.P, piece = g.prims.data('piece');
  for (let p = 0; p < g.primCount; p++) { const [a, b, c] = Array.from(g.vertPoint.subarray(g.primStart[p], g.primStart[p] + 3)).map(i => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]);
    const w = (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6; v.set(piece[p], (v.get(piece[p]) ?? 0) + w); }
  return v; };

test('two seeds cut a cube at the plane halfway between them: two closed halves of equal volume', async () => {
  const { values } = await run(g => g.fracture('halves', [g.box('cube', { size: [2, 2, 2] }), g.points('seeds', { positions: [[-0.5, 0.1, 0.2], [0.5, 0.1, 0.2]] })], {}));
  const f = values.get('halves'), v = volumes(f);
  assert.equal(f.detail.fracture.pieces, 2);
  for (const x of v.values()) assert.ok(Math.abs(x - 4) < 1e-5, `half volume ${x}`);
  assert.equal(stats(f).mesh.openEdges, 0);
  // the cap faces (inside = 1) lie on the plane x = 0 and face away from their piece
  const ins = f.prims.data('inside'), P = f.P, piece = f.prims.data('piece');
  let caps = 0;
  for (let p = 0; p < f.primCount; p++) { if (!ins[p]) continue; caps++; for (let k = f.primStart[p]; k < f.primStart[p + 1]; k++) assert.ok(Math.abs(P[f.vertPoint[k] * 3]) < 1e-9); }
  assert.ok(caps >= 4);
});

test('random seeds: every piece closed and positive, volumes add up to the mesh; each part cut on its own', async () => {
  const { values } = await run(g => {
    const two = g.merge('two', [g.box('a', { size: [2, 1, 1] }), g.box('b', { size: [1, 1, 1], center: [5, 0, 0] })]);
    g.fracture('rubble', two, { count: 8, seed: 4 });
  });
  const f = values.get('rubble'), v = volumes(f);
  assert.equal(f.detail.fracture.parts, 2);
  assert.equal(f.detail.fracture.pieces, 16);
  for (const x of v.values()) assert.ok(x > 0, `piece volume ${x}`);
  assert.ok(Math.abs([...v.values()].reduce((a, b) => a + b, 0) - 3) < 1e-5, 'volumes add up (float32 positions)');
  const st = stats(f).mesh; assert.equal(st.openEdges, 0); assert.equal(st.nonManifoldEdges, 0);
  const part = f.prims.data('part'), piece = f.prims.data('piece');
  for (let p = 0; p < f.primCount; p++) assert.equal(part[p], piece[p] < 8 ? 0 : 1, 'pieces 0-7 from the first box, 8-15 from the second');
});

// Within each piece: triangles of no area (height over their longest edge within 1e-9 of it) and pairs of points in the
// same place (two points with the same position, as written)
const defects = g => {
  const P = g.P, piece = g.prims.data('piece'), seen = new Map(), done = new Set();
  let flat = 0, twins = 0;
  for (let p = 0; p < g.primCount; p++) {
    const ids = Array.from(g.vertPoint.subarray(g.primStart[p], g.primStart[p + 1])), V = ids.map(i => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]);
    const u = V[1].map((x, c) => x - V[0][c]), v = V[2].map((x, c) => x - V[0][c]), w = V[2].map((x, c) => x - V[1][c]);
    if (Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) <= 1e-9 * Math.max(Math.hypot(...u), Math.hypot(...v), Math.hypot(...w))) flat++;
    ids.forEach((i, k) => { if (done.has(i)) return; done.add(i); const key = `${piece[p]}:${V[k].join(',')}`; if (seen.has(key)) twins++; else seen.set(key, i); });
  }
  return { flat, twins };
};

test('a plane through the mesh\'s own points: they are the cut, with no second point beside them and no triangle of no area', async () => {
  // the plane halfway between the seeds is x = y, which holds two of the cube's edges and four of its corners
  const { values } = await run(g => g.fracture('halves', [g.box('cube', { size: [2, 2, 2] }), g.points('seeds', { positions: [[0.5, -0.5, 0.1], [-0.5, 0.5, 0.1]] })], {}));
  const f = values.get('halves'), v = volumes(f), st = stats(f).mesh;
  assert.equal(f.detail.fracture.pieces, 2);
  for (const x of v.values()) assert.ok(Math.abs(x - 4) < 1e-5, `half volume ${x}`);
  assert.equal(st.openEdges, 0); assert.equal(st.nonManifoldEdges, 0);
  assert.deepEqual(defects(f), { flat: 0, twins: 0 });
});

test('many seeds in a box: closed pieces with no triangle of no area and no two points in one place', async () => {
  // (each plane cuts the caps the earlier ones made; their edges have many points along one line, which once left slivers,
  // pairs of points in one place, and fans of such triangles that every later plane made worse)
  const { values } = await run(g => g.fracture('rubble', g.box('block', { size: [1, 1, 1], center: [0, 2.5, 0] }), { count: 20, seed: 7 }));
  const f = values.get('rubble'), v = volumes(f), st = stats(f).mesh;
  assert.equal(f.detail.fracture.pieces, 20);
  assert.equal(st.openEdges, 0); assert.equal(st.nonManifoldEdges, 0);
  for (const x of v.values()) assert.ok(x > 0, `piece volume ${x}`);
  assert.ok(Math.abs([...v.values()].reduce((a, b) => a + b, 0) - 1) < 1e-5, 'volumes add up');
  assert.deepEqual(defects(f), { flat: 0, twins: 0 });
});

test('a closed mesh with a face of no area and a point in the middle of an edge (as a bevel or a boolean leaves them) is mended, then cut cleanly', async () => {
  // a 2 m cube whose front top edge has a point in its middle: the front face a five-sided polygon starting at the edge (so a
  // fan from its first point has a triangle of no area), and a triangle of no area joining that point to the top face's edge
  const { values } = await run(g => {
    const cube = g.generate('cube', { code: () => ({
      P: [-1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1, 0, 1, 1],
      polys: [[0, 4, 7, 3], [1, 2, 6, 5], [0, 1, 5, 4], [3, 7, 6, 2], [0, 3, 2, 1], [6, 8, 7, 4, 5], [8, 6, 7]],
    }) });
    g.fracture('rubble', cube, { count: 12, seed: 3 });
  });
  const f = values.get('rubble'), v = volumes(f), st = stats(f).mesh;
  assert.equal(st.openEdges, 0); assert.equal(st.nonManifoldEdges, 0);
  for (const x of v.values()) assert.ok(x > 0, `piece volume ${x}`);
  assert.ok(Math.abs([...v.values()].reduce((a, b) => a + b, 0) - 8) < 1e-4, 'volumes add up');
  assert.deepEqual(defects(f), { flat: 0, twins: 0 });
  assert.equal(f.detail.fracture.mended, 1);
});
