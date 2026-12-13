// Parcels: lots (and the block's inside) cover their block exactly, without overlap, and front the street.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripParcels, obbParcels, union2 } from '../../src/city/parcels.js';
import { area, signedArea, pointInPolygon } from '../../src/city/geom2.js';
import { rng } from '../../src/rand.js';

// every sample point of the block is in exactly one piece
function coversOnce(block, pieces, seed = 1, n = 3000) {
  const r = rng(seed); let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const p of block) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]); }
  let bad = 0;
  for (let k = 0; k < n; k++) {
    const x = x0 + (x1 - x0) * r(), z = z0 + (z1 - z0) * r();
    const inB = pointInPolygon(x, z, block), hits = pieces.filter(p => pointInPolygon(x, z, p)).length;
    if (hits !== (inB ? 1 : 0)) bad++;
  }
  return bad;
}
const BLOCKS = {
  rect: [[0, 0], [100, 0], [100, 60], [0, 60]],
  skew: [[0, 0], [120, 10], [110, 80], [-10, 70]],
  ell: [[0, 0], [90, 0], [90, 40], [45, 40], [45, 90], [0, 90]],
  pent: [[0, 0], [80, -10], [120, 40], [60, 100], [-20, 60]],
};

test('strip parcels: lots plus the inside add up to the block, each point in one piece, every lot on the street', () => {
  for (const [name, b] of Object.entries(BLOCKS)) {
    const res = stripParcels(b, { depth: 18, width: [7, 12], seed: 3, simplify: 0 });
    assert.ok(res.ok, name);
    const pieces = [...res.lots.map(l => l.poly), ...res.inner];
    const total = pieces.reduce((s, p) => s + signedArea(p), 0);
    assert.ok(Math.abs(total - area(b)) < 1e-6 * area(b), `${name}: ${total} vs ${area(b)}`);
    assert.equal(coversOnce(res.block, pieces), 0, `${name}: overlaps or gaps`);
    for (const l of res.lots) { assert.ok(l.front, `${name}: a lot without frontage`); assert.ok(signedArea(l.poly) > 0); }
    assert.ok(res.lots.length > 10, `${name}: ${res.lots.length} lots`);
  }
});

test('strip parcels: a 100 x 60 block 18 m deep leaves a 64 x 24 inside', () => {
  const res = stripParcels(BLOCKS.rect, { depth: 18, seed: 1, simplify: 0 });
  assert.equal(res.inner.length, 1); assert.ok(Math.abs(area(res.inner[0]) - 64 * 24) < 1e-6);
  // a shallow block (depth past the inradius) is all lots
  const thin = stripParcels([[0, 0], [100, 0], [100, 20], [0, 20]], { depth: 18, seed: 1, simplify: 0 });
  assert.equal(thin.inner.length, 0); assert.ok(Math.abs(thin.lots.reduce((s, l) => s + l.area, 0) - 2000) < 1e-6);
});

test('obb parcels: lots tile the block, each with street frontage, mostly within the area asked', () => {
  for (const [name, b] of Object.entries(BLOCKS)) {
    const res = obbParcels(b, { maxArea: 500, minWidth: 7, seed: 2 });
    const total = res.lots.reduce((s, l) => s + l.area, 0);
    assert.ok(Math.abs(total - area(b)) < 1e-6 * area(b), `${name}: ${total} vs ${area(b)}`);
    assert.equal(coversOnce(res.block, res.lots.map(l => l.poly), 5), 0, `${name}: overlaps or gaps`);
    // the area limit gives way to frontage: a deep strip whose every cut would strand a piece behind it stays whole
    assert.ok(res.lots.every(l => l.area <= 3 * 500), `${name}: a lot over three times the limit`);
    assert.ok(res.lots.filter(l => l.area > 500).length <= res.lots.length * 0.25, `${name}: too many lots over the limit`);
    assert.ok(res.lots.every(l => l.front), `${name}: every lot reaches the street`);
  }
});

test('union2: two squares sharing an edge make a rectangle; with a T-junction too', () => {
  const u = union2([[0, 0], [10, 0], [10, 10], [0, 10]], [[10, 0], [20, 0], [20, 10], [10, 10]]);
  assert.ok(u); assert.ok(Math.abs(area(u) - 200) < 1e-9); assert.equal(u.length, 4);
  const v = union2([[0, 0], [10, 0], [10, 20], [0, 20]], [[10, 5], [20, 5], [20, 15], [10, 15]]);
  assert.ok(v); assert.ok(Math.abs(area(v) - 300) < 1e-9);
});

test('ops: blocks -> inset -> parcels -> roofs in a graph', async () => {
  const { graph, cook } = await import('../../src/index.js');
  const { tempDir } = await import('./helpers.js');
  const { values } = await cook(graph('t', g => {
    const b = g.generate('block', { code: () => ({ P: [0, 0, 0, 100, 0, 0, 100, 0, 60, 0, 0, 60], polys: [[0, 3, 2, 1]] }) });
    const kerb = g.inset('kerb', b, { distance: 3 });
    const lots = g.parcels('lots', kerb, { depth: 15, width: [6, 9], inner: true, seed: 1 });
    const fp = g.inset('fp', g.blast('lotsonly', lots, { select: 'lot < 0', class: 'prim' }), { distance: 0.5 });
    g.roofs('roofs', fp, { kind: 'gable', pitch: 40, height: 7 });
  }), { cacheDir: tempDir() });
  const k = values.get('kerb'); assert.equal(k.primCount, 1);
  const lots = values.get('lots'), A = lots.prims.data('area'), lot = lots.prims.data('lot');
  let sum = 0; for (let i = 0; i < lots.primCount; i++) sum += A[i];
  assert.ok(Math.abs(sum - 94 * 54) < 1e-3, `lots and the inside cover the kerb line: ${sum}`);
  assert.ok([...lot].filter(v => v < 0).length === 1);
  const r = values.get('roofs'); assert.equal(r.detail.roofs.flat, 0); assert.ok(r.primCount > 50);
});
