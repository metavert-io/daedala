// Curves and field code: resample, nearest-point and inside queries, fieldwrangle, fieldnoise, cellular noise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { curveQuery } from '../../src/geo/query.js';
import { cellular3 } from '../../src/rand.js';
import { rejectsWith, tempDir } from './helpers.js';

const run = (build, targets) => cook(graph('t', build), { cacheDir: tempDir(), ...(targets ? { targets } : {}) });
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b}`);

test('nearest finds the closest point on a polyline and interpolates attributes there', async () => {
  const { values } = await run(g => g.wrangle('c', g.line('l', { points: [[0, 0, 0], [2, 0, 0], [2, 0, 2]] }), { reads: ['P'], writes: { bed: 'f32' }, code: ({ n, P, bed }) => { for (let i = 0; i < n; i++) bed[i] = P[i * 3] + P[i * 3 + 2]; } }));
  const q = curveQuery(values.get('c'));
  const a = q.nearest(1, 0, 0.5);
  near(a.dist, 0.5, 1e-6); near(a.x, 1, 1e-6); near(a.at('bed'), 1, 1e-6, 'bed halfway along the first segment');
  const b = q.nearest(3, 0, 1);
  near(b.dist, 1, 1e-6); near(b.at('bed'), 3, 1e-6);
  const c = q.nearest(-3, 4, 0);   // beyond the end, and above: 3D distance to the end point
  near(c.dist, 5, 1e-6);
});

test('nearest agrees with brute force on a long wiggly curve', async () => {
  const pts = Array.from({ length: 300 }, (_, i) => [i * 0.05, 0, Math.sin(i * 0.2)]);
  const { values } = await run(g => g.line('l', { points: pts }));
  const q = curveQuery(values.get('l'));
  for (let k = 0; k < 200; k++) {
    const x = (k * 0.37) % 16 - 0.5, z = ((k * 0.73) % 5) - 2.5;
    let best = Infinity;
    for (let i = 0; i + 1 < pts.length; i++) {
      const [ax, , az] = pts[i], [bx, , bz] = pts[i + 1], ex = bx - ax, ez = bz - az;
      const t = Math.min(1, Math.max(0, ((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez)));
      best = Math.min(best, Math.hypot(ax + ex * t - x, az + ez * t - z));
    }
    near(q.nearest(x, 0, z).dist, best, 1e-5, `at (${x}, ${z})`);
  }
});

test('inside works on closed lines and closed polygons, not on open curves', async () => {
  const sq = [[0, 0, 0], [2, 0, 0], [2, 0, 2], [0, 0, 2]];
  const { values } = await run(g => { g.line('loop', { points: sq, closed: true }); g.line('open', { points: sq }); });
  const loop = curveQuery(values.get('loop')), open = curveQuery(values.get('open'));
  assert.equal(loop.inside(1, 1), true);
  assert.equal(loop.inside(3, 1), false);
  assert.equal(loop.inside(1, -0.1), false);
  assert.equal(open.inside(1, 1), false);
  near(loop.nearest(1, 0, 1).dist, 1, 1e-6, 'distance to the outline, not to the filled square');
});

test('resample spaces points evenly and keeps loops closed', async () => {
  const { values } = await run(g => {
    g.resample('even', g.line('l', { points: [[0, 0, 0], [1, 0, 0], [1, 0, 3]] }), { length: 0.5 });
    g.resample('ring', g.line('sq', { points: [[0, 0, 0], [2, 0, 0], [2, 0, 2], [0, 0, 2]], closed: true }), { length: 0.1, shape: 'bspline' });
  });
  const even = values.get('even');
  assert.equal(even.pointCount, 9, '4 m in 0.5 m pieces');
  const P = even.P;
  for (let i = 1; i < 9; i++) near(Math.hypot(P[i * 3] - P[i * 3 - 3], P[i * 3 + 2] - P[i * 3 - 1]), 0.5, 0.15, `segment ${i}`);
  const ring = values.get('ring'), q = curveQuery(ring);
  assert.equal(ring.vertPoint[0], ring.vertPoint[ring.vertCount - 1], 'the loop ends on its first point');
  assert.equal(q.inside(1, 1), true);
  // a B-spline of a square passes inside its corners: the corner (0, 0) is outside the smoothed loop
  assert.equal(q.inside(0.05, 0.05), false);
});

test('resample as a B-spline keeps the ends of open curves and carries attributes', async () => {
  const { values } = await run(g => g.resample('r', g.wrangle('w', g.line('l', { points: [[0, 0, 0], [1, 0, 1], [2, 0, 0], [3, 0, 1]] }), { reads: ['P'], writes: { h: 'f32' }, code: ({ n, P, h }) => { for (let i = 0; i < n; i++) h[i] = P[i * 3]; } }), { segments: 30, shape: 'bspline' }));
  const r = values.get('r'), P = r.P, h = r.points.data('h'), last = r.pointCount - 1;
  assert.deepEqual([P[0], P[2]], [0, 0]);
  near(P[last * 3], 3, 1e-5); near(P[last * 3 + 2], 1, 1e-5);
  for (let i = 0; i <= last; i++) near(h[i], P[i * 3], 1e-4, 'h follows x');
});

test('fieldwrangle carves with another input and checks what it writes', async () => {
  const { values } = await run(g => {
    const ground = g.heightfield('f', { size: [4, 4], dx: 0.1, layers: { height: 1 } });
    const river = g.line('river', { points: [[-2, 0, 0], [2, 0, 0]] });
    g.fieldwrangle('carve', [ground, river], { reads: ['height'], writes: ['height', 'dist'], code: ({ n, x, z, height, dist, input, smooth }) => {
      const r = input(1);
      for (let i = 0; i < n; i++) { const q = r.nearest(x[i], 0, z[i]); dist[i] = q.dist; height[i] -= 0.5 * (1 - smooth(0.2, 0.6, q.dist)); }
    } });
  });
  const f = values.get('carve').fields.get('terrain'), h = f.layer('height'), d = f.layer('dist'), [nx] = f.dims;
  const cell = (x, z) => Math.round((z + 2) / 0.1 - 0.5) * nx + Math.round((x + 2) / 0.1 - 0.5);
  near(h[cell(0, 0.05)], 0.5, 1e-6, 'carved on the river');
  near(h[cell(0, 1.55)], 1, 1e-6, 'untouched away from it');
  near(d[cell(1, 1.05)], 1.05, 1e-5);
  assert.equal(values.get('f').fields.get('terrain').layer('height')[0], 1, 'the input is not modified');

  await rejectsWith('undeclared_write', () => run(g => g.fieldwrangle('w', g.heightfield('f', { size: [1, 1], dx: 0.5 }), { reads: ['height'], code: ({ height }) => { height[0] = 5; } })));
  await rejectsWith('nan_written', () => run(g => g.fieldwrangle('w', g.heightfield('f', { size: [1, 1], dx: 0.5 }), { writes: ['height'], code: ({ height }) => { height[2] = NaN; } })));
  await rejectsWith('bad_input', () => run(g => g.fieldwrangle('w', g.heightfield('f', { size: [1, 1], dx: 0.5 }), { code: ({ input }) => { input(1); } })));
  await rejectsWith('reserved_name', () => run(g => g.fieldwrangle('w', g.heightfield('f', { size: [1, 1], dx: 0.5 }), { writes: ['noise'], code: () => {} })));
});

test('fieldnoise adds bounded noise that depends on the seed', async () => {
  const { values } = await run(g => {
    const f = g.heightfield('f', { size: [8, 8], dx: 0.1 });
    g.fieldnoise('a', f, { amplitude: 0.4, size: 2, seed: 1 });
    g.fieldnoise('b', f, { amplitude: 0.4, size: 2, seed: 2 });
  });
  const a = values.get('a').fields.get('terrain').layer('height'), b = values.get('b').fields.get('terrain').layer('height');
  let mx = 0, diff = 0, mean = 0;
  for (let i = 0; i < a.length; i++) { mx = Math.max(mx, Math.abs(a[i])); diff += Math.abs(a[i] - b[i]); mean += a[i]; }
  assert.ok(mx > 0.05 && mx <= 0.2 + 1e-6, `within half the amplitude: ${mx}`);
  assert.ok(diff / a.length > 0.01, 'seeds differ');
  assert.ok(Math.abs(mean / a.length) < 0.05, 'roughly centred on zero');
});

test('cellular noise: d1 <= d2, and deterministic', () => {
  for (let k = 0; k < 500; k++) {
    const p = [k * 0.137, k * 0.071 % 3, k * 0.213 % 5];
    const [d1, d2] = cellular3(...p);
    assert.ok(d1 <= d2 && d1 >= 0);
    assert.deepEqual(cellular3(...p), [d1, d2, cellular3(...p)[2]]);
  }
});

test('sweep: curvev runs around each ring; with seam the first column repeats at 1 and nothing wraps', async () => {
  const line = g => g.line('l', { points: [[0, 0, 0], [0, 1, 0], [0, 2, 0]] });
  const { values } = await run(g => g.sweep('plain', line(g), { divisions: 4, caps: false, radius: 0.1 }));
  const plain = values.get('plain');
  assert.equal(plain.pointCount, 12); assert.equal(plain.primCount, 8);
  assert.deepEqual(Array.from(plain.points.data('curvev').slice(0, 4)), [0, 0.25, 0.5, 0.75]);
  const s = (await run(g => g.sweep('seamed', line(g), { divisions: 4, caps: true, seam: true, radius: 0.1 }))).values.get('seamed');
  assert.equal(s.pointCount, 3 * 5 + 2); assert.equal(s.primCount, 8 + 8);
  const v = s.points.data('curvev'), P = s.P;
  assert.deepEqual(Array.from(v.slice(0, 5)), [0, 0.25, 0.5, 0.75, 1]);
  for (let q = 0; q < 3; q++) near(P[4 * 3 + q], P[q], 1e-7, 'the seam column sits on the first');
  // every quad's corners are on neighbouring columns: no quad jumps from v = 1 back to 0
  for (let p = 0; p < 8; p++) { const ids = Array.from(s.vertPoint.subarray(s.primStart[p], s.primStart[p + 1])), vs = ids.map(i => v[i]); assert.ok(Math.max(...vs) - Math.min(...vs) <= 0.25 + 1e-6, `quad ${p} spans ${vs}`); }
});
