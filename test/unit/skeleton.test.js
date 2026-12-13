// The straight skeleton against known answers: rectangles, squares, regular polygons, an L, a T; hip-roof volumes; insets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { straightSkeleton, inset, roof } from '../../src/city/skeleton.js';
import { area, signedArea, pointInPolygon, convexHull } from '../../src/city/geom2.js';
import { rng } from '../../src/rand.js';

const close = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
const interior = sk => sk.nodes.filter(p => p[2] > 1e-9);
// the volume under a roof's triangles (y = height): projected area x mean height per triangle
const volume = r => r.tris.reduce((s, [a, b, c]) => s + Math.abs((b[0] - a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (b[2] - a[2])) / 2 * (a[1] + b[1] + c[1]) / 3, 0);
const projected = r => r.tris.reduce((s, [a, b, c]) => s + Math.abs((b[0] - a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (b[2] - a[2])) / 2, 0);

test('skeleton: a 20 x 10 rectangle has a 10 m ridge at height 5 from (5, 5) to (15, 5)', () => {
  for (const poly of [[[0, 0], [20, 0], [20, 10], [0, 10]], [[0, 10], [20, 10], [20, 0], [0, 0]]]) {
    const sk = straightSkeleton(poly);
    assert.ok(sk.ok); assert.equal(sk.faces.length, 4);
    const inn = interior(sk).sort((a, b) => a[0] - b[0]);
    assert.equal(inn.length, 2);
    assert.ok(close(inn[0][0], 5) && close(inn[0][1], 5) && close(inn[0][2], 5));
    assert.ok(close(inn[1][0], 15) && close(inn[1][1], 5) && close(inn[1][2], 5));
    // the long sides' faces are trapezoids, the ends triangles
    assert.deepEqual(sk.faces.map(f => f.nodes.length).sort(), [3, 3, 4, 4]);
  }
});

test('skeleton: a square and a regular hexagon each meet at one apex, at the inradius', () => {
  const sq = straightSkeleton([[0, 0], [8, 0], [8, 8], [0, 8]]);
  assert.ok(sq.ok); const a = interior(sq); assert.ok(a.every(p => close(p[0], 4) && close(p[1], 4) && close(p[2], 4)));
  const hex = Array.from({ length: 6 }, (_, k) => [10 * Math.cos(k * Math.PI / 3), 10 * Math.sin(k * Math.PI / 3)]);
  const h = straightSkeleton(hex); assert.ok(h.ok);
  for (const p of interior(h)) { assert.ok(close(p[0], 0, 1e-6) && close(p[1], 0, 1e-6)); assert.ok(close(p[2], 10 * Math.cos(Math.PI / 6), 1e-6)); }
});

test('skeleton: an L of 10 m arms (a reflex corner) has its three nodes at (5, 5), (15, 5), (5, 15), all at 5 m', () => {
  const L = [[0, 0], [20, 0], [20, 10], [10, 10], [10, 20], [0, 20]];
  const sk = straightSkeleton(L);
  assert.ok(sk.ok); assert.equal(sk.faces.length, 6);
  const want = [[5, 5], [15, 5], [5, 15]];
  const got = interior(sk);
  for (const w of want) assert.ok(got.some(p => close(p[0], w[0]) && close(p[1], w[1]) && close(p[2], 5)), `node at ${w}`);
  for (const p of got) assert.ok(want.some(w => close(p[0], w[0]) && close(p[1], w[1])), `no other node (${p})`);
});

test('skeleton: a T and a U (split events) tile the polygon one face per edge', () => {
  const T = [[0, 0], [30, 0], [30, 8], [19, 8], [19, 30], [11, 30], [11, 8], [0, 8]];
  const U = [[0, 0], [30, 0], [30, 30], [20, 30], [20, 10], [10, 10], [10, 30], [0, 30]];
  for (const poly of [T, U]) {
    const sk = straightSkeleton(poly);
    assert.ok(sk.ok, JSON.stringify(poly)); assert.equal(sk.faces.length, poly.length);
    // every point's roof height is its distance to its face's edge line, and no more than its distance to the outline
    for (const f of sk.faces) {
      const a = sk.poly[f.edge], b = sk.poly[(f.edge + 1) % sk.poly.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      for (const i of f.nodes) { const p = sk.nodes[i], d = Math.abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / L; assert.ok(close(d, p[2], 1e-6), `face ${f.edge} node ${p}: ${d} vs ${p[2]}`); }
    }
  }
});

test('hip roof: volume over a rectangle is W^2 L / 4 - W^3 / 12 (times the pitch), covering the footprint exactly', () => {
  const L = 23, W = 9, r = roof([[0, 0], [L, 0], [L, W], [0, W]], { kind: 'hip', pitch: 45 });
  assert.ok(r.ok); assert.ok(close(projected(r), L * W, 1e-6));
  assert.ok(close(volume(r), W * W * L / 4 - W ** 3 / 12, 1e-6));
  assert.ok(close(r.ridge, W / 2, 1e-9));
  const g = roof([[0, 0], [L, 0], [L, W], [0, W]], { kind: 'gable', pitch: 45 });
  assert.equal(g.gables.length, 2, 'two gable ends'); assert.ok(close(projected(g), L * W, 1e-6));
  assert.ok(close(volume(g), L * W * W / 4, 1e-6), 'a gable roof is a prism: L x W x (W / 2) / 2');
});

test('hip roof over random convex polygons: the volume is the integral of the distance to the outline', () => {
  const r = rng(4);
  for (let k = 0; k < 6; k++) {
    const n = 4 + Math.floor(r() * 5), pts = [];
    for (let i = 0; i < n; i++) { const a = (i + 0.3 * r()) / n * Math.PI * 2, rad = 10 + 6 * r(); pts.push([rad * Math.cos(a), rad * Math.sin(a)]); }
    const sk = straightSkeleton(convexHull(pts)); assert.ok(sk.ok, `polygon ${k}`);
    const ro = roof(sk.poly, { pitch: 45, sk });
    // midpoint integral of min distance to the edge lines on a fine grid
    let sum = 0; const h = 0.1, P = sk.poly;
    for (let x = -16; x < 16; x += h) for (let z = -16; z < 16; z += h) {
      const cx = x + h / 2, cz = z + h / 2; if (!pointInPolygon(cx, cz, P)) continue;
      let d = Infinity; for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]); d = Math.min(d, Math.abs((b[0] - a[0]) * (cz - a[1]) - (b[1] - a[1]) * (cx - a[0])) / L); }
      sum += d * h * h;
    }
    assert.ok(Math.abs(volume(ro) - sum) / sum < 0.01, `polygon ${k}: ${volume(ro)} vs ${sum}`);
  }
});

test('inset: a rectangle shrinks by d on every side; an L keeps its shape; past the inradius nothing is left', () => {
  const R = inset([[0, 0], [20, 0], [20, 10], [0, 10]], 2);
  assert.equal(R.length, 1); assert.ok(close(area(R[0]), 16 * 6)); assert.ok(signedArea(R[0]) > 0);
  const L = inset([[0, 0], [20, 0], [20, 10], [10, 10], [10, 20], [0, 20]], 2);
  assert.equal(L.length, 1); assert.ok(close(area(L[0]), 156));
  assert.deepEqual(inset([[0, 0], [20, 0], [20, 10], [0, 10]], 6), []);
  // a dumbbell splits in two when its neck closes
  const D = [[0, 0], [10, 0], [10, 4], [20, 4], [20, 0], [30, 0], [30, 10], [20, 10], [20, 6], [10, 6], [10, 10], [0, 10]];
  const parts = inset(D, 1.5);
  assert.equal(parts.length, 2); for (const p of parts) assert.ok(close(area(p), 7 * 7));
});
