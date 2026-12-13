// The profiling fixes give the same answers as what they replaced: the edge table walks edges in the order a Map keyed by
// edge did, with the same triangles; neighbours are the same sorted, unique lists; settle's overlap bound finds every pair a
// brute-force search finds; occlusion on worker threads gives the very numbers it gives on one thread.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { edgeTable, edgeKey, neighbours } from '../../src/geo/trimesh.js';
import { measure, rotate } from '../../src/solvers/settle.js';
import { graph, cook, encode } from '../../src/index.js';
import { createHash } from 'node:crypto';
import { tempDir } from './helpers.js';

let seed = 11;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

// what trimesh used before: a Map from edge key to the triangles on it
function mapEdges(T) {
  const m = new Map();
  for (let t = 0; t < T.length / 3; t++) for (let k = 0; k < 3; k++) { const key = edgeKey(T[t * 3 + k], T[t * 3 + (k + 1) % 3]), e = m.get(key); if (e) e.push(t); else m.set(key, [t]); }
  return m;
}

test('the edge table matches a Map keyed by edge: order, triangles, membership (degenerate and non-manifold too)', () => {
  for (let trial = 0; trial < 20; trial++) {
    const n = 5 + Math.floor(rnd() * 60), T = [];
    for (let t = 0; t < 40 + trial * 10; t++) T.push(Math.floor(rnd() * n), Math.floor(rnd() * n), rnd() < 0.05 ? T[T.length - 1] ?? 0 : Math.floor(rnd() * n));
    const m = mapEdges(T), et = edgeTable(T), BIG = 67108864;
    assert.equal(et.count, m.size);
    let e = 0;
    for (const [key, tris] of m) {
      const a = Math.floor(key / BIG), b = key - a * BIG;
      assert.deepEqual([et.lo[e], et.hi[e]], [a, b], `edge ${e}`);
      assert.deepEqual(Array.from(et.tris.subarray(et.start[e], et.start[e + 1])), tris);
      assert.ok(et.has(a, b) && et.has(b, a));
      e++;
    }
    for (let i = 0; i < 50; i++) { const a = Math.floor(rnd() * (n + 3)), b = Math.floor(rnd() * (n + 3)); assert.equal(et.has(a, b), m.has(edgeKey(a, b))); }
  }
});

test('neighbours are the sorted, unique points along the edges', () => {
  for (let trial = 0; trial < 10; trial++) {
    const n = 30, T = []; for (let t = 0; t < 80; t++) T.push(Math.floor(rnd() * n), Math.floor(rnd() * n), Math.floor(rnd() * n));
    const sets = Array.from({ length: n }, () => new Set());
    for (let i = 0; i < T.length; i += 3) for (let k = 0; k < 3; k++) { const a = T[i + k], b = T[i + (k + 1) % 3]; sets[a].add(b); sets[b].add(a); }
    const { start, list } = neighbours(n, T);
    for (let i = 0; i < n; i++) assert.deepEqual(Array.from(list.subarray(start[i], start[i + 1])), [...sets[i]].sort((x, y) => x - y), `point ${i}`);
  }
});

// settle's measure as it was before its hash learned the overlap bound: text keys, every candidate tested
function measureBefore(things, shapes, tol) {
  const place = t => shapes[t.shape].spheres.map(([x, y, z, r]) => { const v = rotate(t.q, [x * t.s, y * t.s, z * t.s]); return [t.p[0] + v[0], t.p[1] + v[1], t.p[2] + v[2], r * t.s]; });
  const cell = Math.max(0.05, ...shapes.map(sh => Math.max(...sh.spheres.map(q => q[3])))) * Math.max(1, ...things.map(t => t.s));
  const map = new Map(), key = (a, b, c) => `${a},${b},${c}`, cells = (x, r) => [Math.floor((x - r) / cell), Math.floor((x + r) / cell)];
  const placed = things.map(place);
  placed.forEach((w, i) => { for (const [x, y, z, r] of w) { const [a0, a1] = cells(x, r), [b0, b1] = cells(y, r), [c0, c1] = cells(z, r); for (let a = a0; a <= a1; a++) for (let b = b0; b <= b1; b++) for (let c = c0; c <= c1; c++) { const k = key(a, b, c); if (!map.has(k)) map.set(k, []); map.get(k).push([x, y, z, r, i, 0]); } } });
  const pairs = new Map();
  placed.forEach((w, i) => { for (const [x, y, z, r] of w) {
    let worst = -Infinity, who = -1; const [a0, a1] = cells(x, r), [b0, b1] = cells(y, r), [c0, c1] = cells(z, r);
    for (let a = a0; a <= a1; a++) for (let b = b0; b <= b1; b++) for (let c = c0; c <= c1; c++) for (const o of map.get(key(a, b, c)) ?? []) { if (o[4] === i) continue; const d = r + o[3] - Math.hypot(x - o[0], y - o[1], z - o[2]); if (d > worst) { worst = d; who = o[4]; } }
    if (who >= 0 && worst > tol) { const k = i < who ? `${i},${who}` : `${who},${i}`; pairs.set(k, Math.max(pairs.get(k) ?? 0, worst)); }
  } });
  return pairs;
}

test('settle measures the same overlaps as before its faster hash, with sizes from pebbles to boulders', () => {
  const shapes = [{ spheres: [[0, 0.4, 0, 0.4]], foot: [[0, 0, 0]], radius: 0.4, height: 0.8 }, { spheres: [[0, 0.01, 0, 0.01], [0.012, 0.01, 0, 0.008]], foot: [[0, 0, 0]], radius: 0.02, height: 0.02 }];
  const things = [];
  for (let i = 0; i < 4; i++) things.push({ p: [rnd() * 2, 0, rnd() * 2], q: [0, 0, 0, 1], s: 1, shape: 0 });
  for (let i = 0; i < 1500; i++) things.push({ p: [rnd() * 2, 0, rnd() * 2], q: [0, 0, 0, 1], shape: 1, s: 0.8 + 0.6 * rnd() });
  const tol = 0.002, r = measure(things, shapes, { tol, limit: 1e6 }), before = measureBefore(things, shapes, tol);
  assert.ok(before.size > 100, `${before.size} overlapping pairs to find`);
  assert.equal(r.overlaps, before.size);
  for (const [i, j, d] of r.pairs) assert.equal(before.get(`${i},${j}`), d);
});

test('occlusion on worker threads gives the same numbers, bit for bit, as on one thread', async () => {
  const scene = () => graph('occ', g => {
    const hf = g.heightfield('ground', { size: [12, 12], dx: 0.1, layers: { height: 'sin(x * 0.7) * cos(z * 0.5)' } });
    const blocks = g.copytopoints('blocks', [g.box('b', { size: [1, 2, 1] }), g.scatter('spots', g.grid('area', { size: [10, 10], rows: 6, cols: 6 }), { count: 12, seed: 3 })], { align: 'none' });
    g.occlusion('field', [hf, blocks], { rays: 8, distance: 2 });
    g.occlusion('points', [blocks, hf], { rays: 8, distance: 2 });
  });
  const run = async threads => {
    process.env.DAEDALA_THREADS = String(threads); process.env.DAEDALA_THREADS_MIN = '0';
    try { const r = await cook(scene(), { cacheDir: tempDir(), targets: ['field', 'points'], force: true }); return ['field', 'points'].map(n => createHash('sha256').update(encode(r.values.get(n))).digest('hex')); }
    finally { delete process.env.DAEDALA_THREADS; delete process.env.DAEDALA_THREADS_MIN; }
  };
  assert.deepEqual(await run(3), await run(1));
});
