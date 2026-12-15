// Security round 17 (rime): a point whose normal is not a number (a mesh through transform with scale 0) passed rime's lee
// test (NaN <= -0.2 is false), and its ray, from no place, reached the ray tree, where NaN against a slab reads as inside:
// every box was opened and every triangle tested, finding nothing, so a cook within its budget of rays did points x
// triangles work (a million points against a million triangles, some 10^12 tests). rime now casts no ray from a point
// whose facing is not a number or whose start is not finite, and the ray tree answers no hit at once for an origin or a
// direction that is not finite. Each failed before its fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { buildBVH, rayBVH } from '../../src/geo/bvh.js';
import { tempDir } from './helpers.js';

const name = () => `r${Math.random().toString(36).slice(2)}`;
const cookIt = (build, targets) => cook(graph(name(), build), { cacheDir: tempDir(), ...(targets ? { targets } : {}) });

// a flat grid of n x n squares on y = 0, two triangles each, in a ray tree whose triangles count every read
function countedGrid(n) {
  const T = new Float32Array(18 * n * n);
  for (let j = 0, o = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x0 = i / n, x1 = (i + 1) / n, z0 = j / n, z1 = (j + 1) / n;
    T.set([x0, 0, z0, x1, 0, z0, x1, 0, z1, x0, 0, z0, x1, 0, z1, x0, 0, z1], o); o += 18;
  }
  const bvh = buildBVH(T), seen = { reads: 0 };
  const tris = new Proxy(bvh.tris, { get(t, k) { if (typeof k === 'string' && /^\d+$/.test(k)) seen.reads++; return Reflect.get(t, k); } });
  return { tree: { ...bvh, tris }, seen, triangles: 2 * n * n };
}

test('the ray tree answers no hit at once for an origin or a direction that is not finite, testing no triangle', () => {
  const { tree, seen, triangles } = countedGrid(64), hit = { t: 0, k: -1, u: 0, v: 0 };
  // (a ray down onto the grid meets it, testing a few triangles of the 8,192)
  assert.ok(rayBVH(tree, 0.3, 1, 0.3, 0, -2, 0, 0, 1, null, 0, hit) >= 0);
  assert.ok(seen.reads > 0 && seen.reads < 9 * triangles / 100, String(seen.reads));
  // (before, a start that is not a number opened every box and tested all of them, 9 reads a triangle: the first, rime's
  // level ray from a point whose normal is NaN, read all 73,728)
  for (const [o, d] of [[[NaN, NaN, NaN], [-30, 0, 0]], [[NaN, 0.5, 0.5], [1, 0, 0]], [[0.3, NaN, 0.3], [0, -2, 0]], [[0.3, 1, 0.3], [0, NaN, 0]], [[NaN, NaN, NaN], [NaN, NaN, NaN]], [[Infinity, 0, 0.5], [-1, 0, 0]], [[0.3, 1, 0.3], [0, -Infinity, 0]]]) {
    seen.reads = 0;
    assert.equal(rayBVH(tree, ...o, ...d, 0, 1, null, 0, hit), -1, JSON.stringify([o, d]));
    assert.equal(seen.reads, 0, `${JSON.stringify([o, d])}: ${seen.reads} reads of the ${triangles} triangles (${9 * triangles} would be all of them)`);
  }
});

// the review's case, small: a sphere put through transform({ scale: 0 }) (its normals divided by 0: NaN) against a grid
const flat = g => g.transform('flat', g.sphere('ball', { rows: 60, cols: 60 }), { scale: 0 });
const ground = g => g.grid('ground', { size: [10, 10], rows: 200, cols: 200 });

test("rime casts no ray from a point whose normal is not a number: no rime there, and no search of every triangle", async () => {
  // (the same sphere whole, a metre above the grid, its rays cast level: what building the trees and casting from every
  // point takes, to set the time against)
  const t0 = performance.now();
  const whole = (await cookIt(g => { g.rime('rimed', [g.transform('lifted', g.sphere('ball', { rows: 60, cols: 60 }), { translate: [0, 2, 0] }), ground(g)], {}); }, ['rimed'])).values.get('rimed');
  const tWhole = performance.now() - t0;
  assert.ok(whole.detail.rime.rimedShare > 0.2, JSON.stringify(whole.detail.rime));
  const t1 = performance.now();
  const r = (await cookIt(g => { g.rime('rimed', [flat(g), ground(g)], {}); }, ['rimed'])).values.get('rimed');
  const tFlat = performance.now() - t1;
  // (no rime where the normal is not a number: before, every such point cast its ray, met nothing after testing all 80,000
  // triangles, and took NaN rime; some 3,600 x 80,000 tests, seconds where the sphere whole takes a fraction of one)
  const N = r.points.data('N'), rime = r.points.data('rime');
  assert.ok(Number.isNaN(N[0]), 'the normals are not numbers');
  assert.ok(rime.every(v => v === 0), `rime: ${[...rime.slice(0, 4)]}`);
  assert.equal(r.detail.rime.rimedShare, 0);
  assert.ok(tFlat < 2 * tWhole + 500, `the flat sphere took ${tFlat.toFixed(0)} ms, the whole one ${tWhole.toFixed(0)} ms`);
});

test('rime casts no ray from a point that is not a number, its normal a number', async () => {
  // (a sphere scaled past what float32 holds, its points at infinity, then turned: infinities of both signs added are NaN;
  // its normals stay numbers, so most of those points face the wind but start from no place)
  const r = (await cookIt(g => {
    const far = g.transform('far', g.transform('wide', g.sphere('ball', { rows: 60, cols: 60 }), { scale: [1e39, 1, 1e39] }), { rotate: [0, 45, 0] });
    g.rime('rimed', [far, ground(g)], {});
  }, ['rimed'])).values.get('rimed');
  const P = r.P, N = r.points.data('N'), rime = r.points.data('rime');
  let lost = 0, kept = 0;
  for (let i = 0; i < r.pointCount; i++) {
    assert.ok(Number.isFinite(N[i * 3]) && Number.isFinite(N[i * 3 + 1]) && Number.isFinite(N[i * 3 + 2]), `normal ${i}`);
    if (![P[i * 3], P[i * 3 + 1], P[i * 3 + 2]].every(Number.isFinite)) { lost++; assert.equal(rime[i], 0, `point ${i} at ${[...P.slice(i * 3, i * 3 + 3)]}`); }
    else if (rime[i] > 0) kept++;
  }
  // (before, every one of them took rime: a ray from NaN meets nothing)
  assert.ok(lost > r.pointCount / 2 && kept > 0, JSON.stringify({ lost, kept, n: r.pointCount }));
});
