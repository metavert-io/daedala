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
