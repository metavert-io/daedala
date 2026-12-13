// Terrain LOD (src/nodes/terrain.js): the quadtree's nodes tile the ground exactly, shrink toward the camera, never differ
// by more than one level from a neighbour (so the morph can close every seam), and the morph puts a node's edge vertices on
// its parent's grid; the tile cache keeps what is wanted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectNodes, morphFactor, morphOffset, patchGeometry, createTileCache, createHeightBounds } from '../../src/nodes/terrain.js';

const ROOT = [-16384, -16384, 32768], LEAF = 64;
const nodesOf = a => Array.from({ length: a.length / 4 }, (_, i) => ({ x: a[i * 4], z: a[i * 4 + 1], s: a[i * 4 + 2], l: a[i * 4 + 3] }));

test('nodes tile the root exactly, leaves under the camera, bigger farther out', () => {
  for (const cam of [[0, 300, 0], [5000, 40, -7000], [-16000, 2000, 16000], [0, 30000, 0]]) {
    const n = nodesOf(selectNodes({ root: ROOT, leaf: LEAF, camera: cam }));
    const area = n.reduce((a, q) => a + q.s * q.s, 0); assert.equal(area, ROOT[2] * ROOT[2]);
    // no overlaps: sort by position and check pairwise for the leaves' neighbourhood (cheap: count cells of 64 m covered once)
    const seen = new Map(); for (const q of n) for (let z = q.z; z < q.z + q.s; z += Math.max(LEAF, q.s)) for (let x = q.x; x < q.x + q.s; x += Math.max(LEAF, q.s)) { const k = `${x},${z},${q.s}`; assert.ok(!seen.has(k)); seen.set(k, 1); }
    const under = n.find(q => cam[0] >= q.x && cam[0] < q.x + q.s && cam[2] >= q.z && cam[2] < q.z + q.s);
    if (cam[1] < 2.2 * LEAF) assert.equal(under.s, LEAF, 'a leaf under a low camera');
    for (const q of n) { const d = Math.hypot(Math.max(q.x - cam[0], 0, cam[0] - q.x - q.s), Math.max(q.z - cam[2], 0, cam[2] - q.z - q.s), cam[1]); if (q.s > LEAF) assert.ok(d >= 2.2 * q.s - 1e-6, 'split while within K sizes'); }
  }
});

test('neighbours differ by one level at most', () => {
  const n = nodesOf(selectNodes({ root: ROOT, leaf: LEAF, camera: [1234, 60, -2345] }));
  const at = (x, z) => n.find(q => x >= q.x && x < q.x + q.s && z >= q.z && z < q.z + q.s);
  for (const q of n) for (const [dx, dz] of [[q.s + 1, q.s / 2], [-1, q.s / 2], [q.s / 2, q.s + 1], [q.s / 2, -1]]) {
    const o = at(q.x + dx, q.z + dz); if (o) assert.ok(Math.abs(o.l - q.l) <= 1, `levels ${q.l} and ${o.l}`);
  }
});

test('the morph: none near, full at the range edge, odd vertices onto the parent grid', () => {
  assert.equal(morphFactor(100, 64), 0); assert.ok(Math.abs(morphFactor(2 * 2.2 * 64, 64) - 1) < 1e-12);
  const P = 64, s = 128;
  for (const i of [1, 3, 63]) { const [ox] = morphOffset(i, 0, P, s, 1), x = i / P * s - ox; assert.ok(Math.abs(x / (2 * s / P) - Math.round(x / (2 * s / P))) < 1e-9, 'on the parent grid'); }
  const g = patchGeometry(8); assert.equal(g.position.length / 3, 81 + 32); assert.equal(g.index.length, 8 * 8 * 6 + 32 * 6);
});

test('the tile cache makes what is wanted a few at a time and drops the stale', async () => {
  let made = 0; const c = createTileCache({ produce: k => { made++; return `tile ${k}`; }, capacity: 5, perCall: 2 });
  c.want(['a', 'b', 'c']); assert.equal(c.size, 2); c.want(['a', 'b', 'c']); assert.equal(c.size, 3); assert.equal(made, 3);
  c.want(['d', 'e', 'f']); c.want(['d', 'e', 'f']); assert.equal(c.size, 5); assert.ok(!c.has('a') || !c.has('b'));
  const a = createTileCache({ produce: k => Promise.resolve(k + '!'), perCall: 1 });
  a.want(['x']); assert.equal(a.pending, 1); await new Promise(r => setTimeout(r, 0)); assert.equal(a.get('x'), 'x!');
});

test('culling: nodes the camera cannot see are left out with their children, the rest are as before', () => {
  const cam = [100, 50, -300];
  // a half-space "frustum": only what lies east of x = 0 (the box touches it)
  const all = nodesOf(selectNodes({ root: ROOT, leaf: LEAF, camera: cam }));
  const seen = nodesOf(selectNodes({ root: ROOT, leaf: LEAF, camera: cam, visible: (x0, z0, x1) => x1 > 0 }));
  assert.ok(seen.length < all.length * 0.75, `fewer nodes (${seen.length} of ${all.length})`);
  const key = q => `${q.x},${q.z},${q.s}`, set = new Set(all.map(key));
  for (const q of seen) { assert.ok(q.x + q.s > 0, 'only visible nodes'); assert.ok(set.has(key(q)), 'the same node as without culling'); }
  // every visible node of the full selection is still there
  for (const q of all) if (q.x + q.s > 0) assert.ok(seen.some(o => key(o) === key(q)), `${key(q)} kept`);
});

test('height bounds: the range holds every cell in it', () => {
  const nx = 37, nz = 29, h = Float32Array.from({ length: nx * nz }, (_, i) => Math.sin(i * 0.37) * 50 + (i % nx));
  const b = createHeightBounds(h, nx, nz);
  for (const [i0, k0, i1, k1] of [[0, 0, 36, 28], [3, 4, 9, 7], [20, 10, 21, 11], [30, 20, 40, 40], [5, 5, 5, 5]]) {
    let mn = Infinity, mx = -Infinity; for (let k = Math.max(0, k0); k <= Math.min(nz - 1, k1); k++) for (let i = Math.max(0, i0); i <= Math.min(nx - 1, i1); i++) { mn = Math.min(mn, h[k * nx + i]); mx = Math.max(mx, h[k * nx + i]); }
    const [a, c] = b.range(i0, k0, i1, k1); assert.ok(a <= mn && c >= mx, `[${a}, ${c}] holds [${mn}, ${mx}]`);
  }
});
