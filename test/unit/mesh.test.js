// Mesh queries and mesh ops: ray hits, wrangles with extra inputs, smoothing, randf.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook, stats } from '../../src/index.js';
import { meshQuery } from '../../src/geo/query.js';
import { codeHelpers } from '../../src/ops/code.js';
import { rejectsWith, tempDir } from './helpers.js';

const run = (build, targets) => cook(graph('t', build), { cacheDir: tempDir(), ...(targets ? { targets } : {}) });
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b}`);

test('intersect finds the first hit within the ray, from either side', async () => {
  const { values } = await run(g => { g.box('b', { size: [2, 1, 2], center: [0, 0.5, 0] }); g.sphere('s', { radius: 1, rows: 48, cols: 96 }); });
  const b = meshQuery(values.get('b')), s = meshQuery(values.get('s'));
  const down = b.intersect(0.3, 5, 0.2, 0, -10, 0);
  near(down.y, 1, 1e-9); near(down.t, 0.4, 1e-9);
  assert.equal(b.intersect(3, 5, 0, 0, -10, 0), null, 'misses beside the box');
  assert.equal(b.intersect(0, 5, 0, 0, -2, 0), null, 'the direction length bounds the ray');
  near(b.intersect(0, 0.5, 0, 0, -10, 0).y, 0, 1e-9, 'from inside, the far face');
  // a sphere seen along a diagonal, compared with the exact distance to the round surface
  const d = 1 / Math.sqrt(3), hit = s.intersect(-3 * d, -3 * d, -3 * d, 6 * d, 6 * d, 6 * d);
  near(Math.hypot(hit.x, hit.y, hit.z), 1, 2e-3, 'on the faceted unit sphere');
});

test('a wrangle can query its other inputs: nearest, inside, intersect and sample', async () => {
  const { values } = await run(g => {
    const pts = g.points('p', { positions: [[0.5, 0, 0.5], [3, 0, 3]] });
    const loop = g.line('loop', { points: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], closed: true });
    const roof = g.box('roof', { size: [1, 0.1, 1], center: [0.5, 2, 0.5] });
    const field = g.heightfield('f', { size: [8, 8], dx: 0.5, layers: { height: 'x + z' } });
    g.wrangle('q', [pts, loop, roof, field], {
      reads: ['P'], writes: { d: 'f32', inside: 'f32', hit: 'f32', h: 'f32' },
      code: ({ n, P, d, inside, hit, h, input }) => {
        for (let i = 0; i < n; i++) {
          const [x, y, z] = [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
          d[i] = input(1).nearest(x, y, z).dist; inside[i] = input(1).inside(x, z) ? 1 : 0;
          const r = input(2).intersect(x, 5, z, 0, -10, 0); hit[i] = r ? r.y : -1;
          h[i] = input(3).sample('height', x, z);
        }
      },
    });
  });
  const q = values.get('q').points, at = (a, i) => q.data(a)[i];
  near(at('d', 0), 0.5, 1e-6); near(at('d', 1), Math.hypot(2, 2), 1e-6);
  assert.deepEqual([at('inside', 0), at('inside', 1)], [1, 0]);
  near(at('hit', 0), 2.05, 1e-6, 'the roof top'); assert.equal(at('hit', 1), -1);
  near(at('h', 0), 1, 1e-6); near(at('h', 1), 6, 1e-6);
  await rejectsWith('bad_input', () => run(g => g.wrangle('w', g.box('b', {}), { code: ({ input }) => { input(1); } })));
  await rejectsWith('reserved_name', () => run(g => g.wrangle('w', g.box('b', {}), { writes: { input: 'f32' }, code: () => {} })));
});

test('smooth relaxes a noisy sphere toward round and keeps its size', async () => {
  const { values } = await run(g => {
    const rough = g.noise('rough', g.sphere('s', { radius: 1, rows: 32, cols: 64 }), { direction: 'normal', amplitude: 0.2, frequency: 6, seed: 3 });
    g.smooth('kept', rough, { iterations: 20 });
    g.smooth('shrunk', rough, { iterations: 20, keepVolume: false });
  });
  const spread = geo => { const P = geo.P, r = []; for (let i = 0; i < geo.pointCount; i++) r.push(Math.hypot(P[i * 3], P[i * 3 + 1], P[i * 3 + 2])); const m = r.reduce((a, b) => a + b) / r.length; return { m, sd: Math.sqrt(r.reduce((a, b) => a + (b - m) ** 2, 0) / r.length) }; };
  const a = spread(values.get('rough')), b = spread(values.get('kept')), c = spread(values.get('shrunk'));
  assert.ok(b.sd < a.sd * 0.5, `rougher before (${a.sd}) than after (${b.sd})`);
  assert.ok(Math.abs(b.m - a.m) < 0.05, `Taubin keeps the size: ${a.m} -> ${b.m}`);
  assert.ok(c.m < b.m - 0.02, `plain Laplacian shrinks more: ${c.m} vs ${b.m}`);
  assert.equal(stats(values.get('kept')).mesh.openEdges, 0);
});

test('randf hashes any number to [0, 1), the same way every time', () => {
  const h1 = codeHelpers(1), h2 = codeHelpers(2);
  const xs = [0, 1, 1.5, -3.25, 13.1 * 7 + 7.7, 1e9];
  for (const x of xs) { const v = h1.randf(x); assert.ok(v >= 0 && v < 1); assert.equal(v, codeHelpers(1).randf(x)); }
  assert.notEqual(h1.randf(1.5), h1.randf(1.5000001), 'nearby numbers differ');
  assert.notEqual(h1.randf(2), h2.randf(2), 'seeds differ');
});

test('copytopoints with a variant copies only the matching piece of the shape', async () => {
  const { values } = await run(g => {
    const shapes = g.wrangle('shapes', g.merge('two', [g.box('small', { size: [0.2, 0.2, 0.2] }), g.sphere('ball', { radius: 1, rows: 4, cols: 8 })]),
      { reads: ['P'], writes: { variant: 'f32' }, code: ({ n, P, variant }) => { for (let i = 0; i < n; i++) variant[i] = Math.hypot(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]) > 0.5 ? 1 : 0; } });
    const pts = g.points('pts', { positions: [[0, 0, 0], [5, 0, 0], [10, 0, 0]], attribs: { variant: [0, 1, 0] } });
    g.copytopoints('copies', [shapes, pts], { variant: 'variant' });
    g.copytopoints('missing', [shapes, g.points('bad', { positions: [[0, 0, 0]], attribs: { variant: [7] } })], { variant: 'variant' });
  }, ['copies']);
  const c = values.get('copies');
  assert.equal(c.pointCount, 8 + (4 - 1) * 8 + 2 + 8, 'box, sphere, box');
  await rejectsWith('setting_range', () => run(g => g.copytopoints('m', [g.wrangle('s', g.box('b', {}), { writes: { variant: 'f32' }, code: () => {} }), g.points('p', { positions: [[0, 0, 0]], attribs: { variant: [3] } })], { variant: 'variant' })));
});

test('rigid checks its pieces and settings', async () => {
  await rejectsWith('missing_attribute', () => run(g => g.rigid('r', g.box('b', {}), { piece: 'body', seconds: 0 })));
  await rejectsWith('bad_geometry', () => run(g => g.rigid('r', g.grid('flat', { size: [1, 1], rows: 2, cols: 2 }), { seconds: 0.1 })));
  await rejectsWith('setting_range', () => run(g => g.rigid('r', g.box('b', {}), { seconds: 0.1, fps: 60, bakeFps: 7 })));
  const { values } = await run(g => g.rigid('r', g.merge('two', [g.box('a', { center: [0, 0, 0] }), g.box('b', { center: [5, 0, 0] })]), { seconds: 0.2, bakeFps: 30 }));
  const r = values.get('r');
  assert.equal(r.detail.rigid.bodies, 2, 'connected parts are separate bodies');
  assert.equal(r.frames.times.length, 7, 'frames at 0, 1/30 ... 0.2 s');
});

test('extrude turns footprints into closed prisms, cut into storeys, walls facing out', async () => {
  const { values } = await run(g => {
    const cw = g.generate('cw', { code: () => ({ P: [0, 0, 0, 0, 0, 2, 2, 0, 2, 2, 0, 0], polys: [[0, 1, 2, 3]], attribs: {} }) });
    const tall = g.wrangle('tall', cw, { over: 'prim', writes: { height: 'f32', kind: 'f32' }, code: ({ height, kind }) => { height[0] = 9; kind[0] = 3; } });
    g.extrude('tower', tall, { floors: 3 });
  });
  const t = values.get('tower'), st = stats(t);
  assert.equal(st.mesh.openEdges, 0, 'closed (the walls share points between storeys)');
  assert.deepEqual(st.bbox.size, [2, 9, 2]);
  assert.equal(Math.max(...t.prims.data('level')), 3, 'three storeys, the top cap at level 3');
  assert.ok([...t.prims.data('kind')].every(k => k === 3), 'footprint attributes carried');
  // walls face out: a wall's normal points away from the centre
  const P = t.P, wall = [...t.prims.data('part')].indexOf(1), a = t.primStart[wall], ids = [0, 1, 2].map(k => t.vertPoint[a + k]);
  const v = (i, j) => [0, 1, 2].map(c => P[ids[j] * 3 + c] - P[ids[i] * 3 + c]), u = v(0, 1), w = v(0, 2), n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
  const c = [0, 2].map(k => (P[ids[0] * 3 + k] + P[ids[1] * 3 + k]) / 2 - 1);
  assert.ok(n[0] * c[0] + n[2] * c[1] > 0, 'outward');
});
