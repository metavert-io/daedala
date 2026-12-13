// hydrology (src/solvers/hydrology.js): priority-flood, routing, Strahler orders, contours, distances.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { priorityFlood, routeFlow, strahler, contours, distance, hydraulicGeometry } from '../../src/solvers/hydrology.js';

test('priority-flood fills a pit to its rim and routes every cell out', () => {
  // 5 x 5, rim 10, pit 1 in the middle, outlet at the corner (h 0); the lowest way out of the pit's ring is 4 (a notch)
  const nx = 5, nz = 5, h = new Float32Array(25).fill(10);
  for (let k = 1; k < 4; k++) for (let i = 1; i < 4; i++) h[k * nx + i] = 5;
  h[12] = 1; h[0] = 0; h[1] = 4;
  const pf = priorityFlood({ nx, nz, height: h, outlet: i => i === 0 });
  assert.equal(pf.filled[12], 5); assert.equal(pf.filled[6], 5);
  assert.equal(pf.filled[1], 4);
  const rf = routeFlow({ nx, nz, dx: 1, route: pf.route, order: pf.order, outlet: i => i === 0 });
  for (let i = 1; i < 25; i++) { let c = i, n = 0; while (c !== 0 && n++ < 30) c = rf.receiver[c]; assert.equal(c, 0, `cell ${i} drains out`); }
  assert.equal(rf.area[0], 25);
});

test('Strahler orders: two first-order streams make a second', () => {
  // a Y: 0 <- 1 <- 2 and 1 <- 3 (cells in a row; receivers given)
  const receiver = Int32Array.from([-1, 0, 1, 1]), order = Int32Array.from([0, 1, 2, 3]);
  const so = strahler({ order, receiver, channel: () => true });
  assert.deepEqual(Array.from(so), [2, 2, 1, 1]);
});

test('contours close round a hill and stay open across the edge; distances are Euclidean', () => {
  const nx = 40, nz = 40, v = new Float32Array(nx * nz);
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) v[k * nx + i] = 10 - Math.hypot(i - 20, k - 20);
  const lines = contours({ nx, nz, dx: 1, values: v, level: 5 });
  assert.equal(lines.length, 1); assert.ok(lines[0].closed);
  for (const [x, z] of lines[0].points) assert.ok(Math.abs(Math.hypot(x - 20.5, z - 20.5) - 5) < 0.15);
  const ramp = new Float32Array(nx * nz); for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) ramp[k * nx + i] = i;
  const open = contours({ nx, nz, dx: 1, values: ramp, level: 9.5 });
  assert.equal(open.length, 1); assert.ok(!open[0].closed); assert.equal(open[0].points.length, nz);
  const mask = new Uint8Array(nx * nz); mask[20 * nx + 20] = 1;
  const d = distance({ nx, nz, dx: 2, mask });
  assert.ok(Math.abs(d[23 * nx + 24] - 2 * 5) < 1e-5);
  assert.equal(hydraulicGeometry(25, 4).width, 40);
});

test('a lake against the grid edge still gets a closed outline', async () => {
  const { findLakes } = await import('../../src/solvers/hydrology.js');
  const nx = 20, nz = 20, height = new Float32Array(nx * nz).fill(5), filled = new Float32Array(nx * nz).fill(5);
  for (let k = 0; k < 8; k++) for (let i = 0; i < 6; i++) { height[k * nx + i] = 1; filled[k * nx + i] = 4; }
  const { lakes } = findLakes({ nx, nz, dx: 10, height, filled, sea: () => false });
  assert.equal(lakes.length, 1); assert.ok(lakes[0].ring.length > 8, 'an outline');
  const xs = lakes[0].ring.map(p => p[0]); assert.ok(Math.min(...xs) < 5, 'reaching to the edge');
});
