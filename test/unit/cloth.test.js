// cloth: a banner hangs straight without stretching; the wind blows it downwind; rain fills a tarp tied at its corners until
// a weak tie gives and the water pours out; dropped on the ground it lies on it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { tempDir } from './helpers.js';

const run = build => cook(graph('t', build), { cacheDir: tempDir() });
// a sheet of nx x ny points: upright in xy (a banner, its top row pinned) or flat in xz (a tarp)
const sheet = (g, name, { w = 1, h = 2, nx = 9, ny = 17, flat = false, y = 3 } = {}) => g.generate(name, { params: { w, h, nx, ny, flat, y }, code: ({ params: { w, h, nx, ny, flat, y } }) => {
  const P = [], pin = [], polys = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const u = i / (nx - 1) * w - w / 2, v = j / (ny - 1) * h; if (flat) P.push(u, y, v - h / 2); else P.push(u, y - v, 0); pin.push(!flat && j === 0 ? 1 : 0); }
  for (let j = 0; j + 1 < ny; j++) for (let i = 0; i + 1 < nx; i++) { const a = j * nx + i; polys.push([a, a + 1, a + nx + 1, a + nx]); }
  return { P, polys, attribs: { pin } };
} });

test('a banner pinned along its top hangs straight down, unstretched', async () => {
  const b = (await run(g => g.cloth('hang', sheet(g, 'banner'), { seconds: 3, damping: 2 }))).values.get('hang');
  const P = b.P; let ymin = Infinity, xmax = 0; for (let i = 0; i < b.pointCount; i++) { ymin = Math.min(ymin, P[i * 3 + 1]); xmax = Math.max(xmax, Math.abs(P[i * 3 + 2])); }
  assert.ok(Math.abs(ymin - 1) < 0.03, `bottom at ${ymin}`);
  assert.ok(xmax < 0.02, `swings out ${xmax}`);
  assert.ok(b.detail.cloth.stretch < 0.02, `stretch ${b.detail.cloth.stretch}`);
});

test('the wind blows a hanging banner downwind', async () => {
  const b = (await run(g => g.cloth('blown', sheet(g, 'banner'), { seconds: 3, wind: [0, 0, 6], damping: 1 }))).values.get('blown');
  let z = 0; for (let i = 0; i < b.pointCount; i++) z += b.P[i * 3 + 2];
  assert.ok(z / b.pointCount > 0.25, `mean downwind ${z / b.pointCount}`);
});

test('rain fills a tarp tied at its corners; a weak tie gives and the water pours out', async () => {
  const tarp = g => sheet(g, 'tarp', { w: 2, h: 2, nx: 13, ny: 13, flat: true });
  const corners = [[-1, 3, -1], [1, 3, -1], [-1, 3, 1], [1, 3, 1]];
  const ties = strength => corners.map((c, k) => ({ at: c, anchor: [c[0], 3.1, c[2]], length: 0.1, strength: k === 3 ? strength : 0 }));
  const holds = (await run(g => g.cloth('holds', tarp(g), { seconds: 20, rain: 540, damping: 1.5, ties: ties(0) }))).values.get('holds');
  assert.equal(holds.detail.cloth.broken, 0);
  assert.ok(holds.detail.cloth.water > 8, `water ${holds.detail.cloth.water}`);
  let mid = Infinity; for (let i = 0; i < holds.pointCount; i++) mid = Math.min(mid, holds.P[i * 3 + 1]);
  assert.ok(mid < 2.7, `sags to ${mid}`);
  const gives = (await run(g => g.cloth('gives', tarp(g), { seconds: 30, rain: 540, damping: 1.5, ties: ties(45) }))).values.get('gives');
  assert.equal(gives.detail.cloth.broken, 1);
  assert.ok(gives.detail.cloth.spilled > gives.detail.cloth.waterMax * 0.8, `spilled ${gives.detail.cloth.spilled} of ${gives.detail.cloth.waterMax}`);
});

test('dropped on the ground it lies on it', async () => {
  const g0 = g => g.heightfield('floor', { size: [6, 6], dx: 0.25, layers: { height: 0.2 } });
  const d = (await run(g => g.cloth('dropped', [sheet(g, 'loose', { w: 1.5, h: 1.5, nx: 9, ny: 9, flat: true, y: 1 }), g0(g)], { seconds: 2, thickness: 0.01 }))).values.get('dropped');
  let ymin = Infinity, ymax = -Infinity; for (let i = 0; i < d.pointCount; i++) { ymin = Math.min(ymin, d.P[i * 3 + 1]); ymax = Math.max(ymax, d.P[i * 3 + 1]); }
  assert.ok(ymin >= 0.2 && ymax < 0.25, `y ${ymin} .. ${ymax}`);
});

test('a sheet dropped on a box drapes over it, never through it', async () => {
  const box = { min: [-0.4, 0, -0.4], max: [0.4, 0.8, 0.4] };
  const d = (await run(g => g.cloth('draped', sheet(g, 'drape', { w: 2, h: 2, nx: 15, ny: 15, flat: true, y: 1.2 }), { seconds: 2.5, obstacles: [box], thickness: 0.01, damping: 1 }))).values.get('draped');
  let inside = 0, top = -Infinity, low = Infinity;
  for (let i = 0; i < d.pointCount; i++) {
    const x = d.P[i * 3], y = d.P[i * 3 + 1], z = d.P[i * 3 + 2];
    if (x > box.min[0] && x < box.max[0] && y > box.min[1] && y < box.max[1] && z > box.min[2] && z < box.max[2]) inside++;
    if (Math.abs(x) < 0.3 && Math.abs(z) < 0.3) top = Math.max(top, y);
    low = Math.min(low, y);
  }
  assert.equal(inside, 0);
  assert.ok(top > 0.8 && top < 0.85, `rests on the box at ${top}`);
  assert.ok(low < 0.5, `hangs down its sides to ${low}`);
});
