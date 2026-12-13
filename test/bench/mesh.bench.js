// Remeshing a star-shaped surface evenly and halving it (what the stone op does for every stone): rebuilt edge lists were
// the stone op's cost. Before the edge table: 1237 ms; after: 453 ms (best of 3, 2026-12-12, on the mini under load).
import { test } from 'node:test';
import { evenMesh, reduceMesh } from '../../src/geo/trimesh.js';
import { best, withinBudget } from './helpers.js';

test('even remesh and reduction of a lumpy ellipsoid (41,528 triangles to half)', async t => {
  const X = (x, y, z) => { const r = 1 + 0.25 * Math.sin(3 * x) * Math.cos(2 * z) + 0.1 * Math.sin(5 * y); return [x * r * 1.3, y * r * 0.8, z * r]; };
  const dirOf = (x, y, z) => { const l = Math.hypot(x / 1.3, y / 0.8, z) || 1; return [x / 1.3 / l, y / 0.8 / l, z / l]; };
  const { ms } = await best(() => { const { P, T } = evenMesh(X, dirOf, 0.035, 3); return reduceMesh(P, T, { target: Math.floor(T.length / 6) }); });
  withinBudget(t, 'evenMesh + reduceMesh', ms, 900, 'was 1237 ms with a Map of edges');
});
