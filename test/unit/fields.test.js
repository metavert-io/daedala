// Height fields: layers from expressions, sampling, and the shallow op's checks that run before the GPU.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { rejectsWith, tempDir } from './helpers.js';

const run = (build, targets) => cook(graph('t', build), { cacheDir: tempDir(), ...(targets ? { targets } : {}) });

test('layers are computed in order from x, z and the layers before them', async () => {
  const { values } = await run(g => g.heightfield('f', { size: [1, 0.5], dx: 0.25, center: [1, 0], layers: { height: 'x + 10 * z', water: 'max(1.2 - height, 0)' } }));
  const f = values.get('f').fields.get('terrain');
  assert.deepEqual(f.dims, [4, 2]);
  assert.deepEqual(f.origin, [0.5, 0, -0.25]);
  const h = f.layer('height'), w = f.layer('water');
  assert.ok(Math.abs(h[0] - (0.625 + 10 * -0.125)) < 1e-6, 'cell centres: x 0.625, z -0.125');
  for (let i = 0; i < h.length; i++) assert.ok(Math.abs(w[i] - Math.max(1.2 - h[i], 0)) < 1e-6);
});

test('heightfield refuses sizes that are not whole cells, NaN layers and bad names', async () => {
  const e = await rejectsWith('setting_range', () => run(g => g.heightfield('f', { size: [1.03, 1], dx: 0.1 })));
  assert.match(e.hint, /1\b|multiple/);
  await rejectsWith('nan_written', () => run(g => g.heightfield('f', { size: [1, 1], dx: 0.5, layers: { height: 'sqrt(x)' } })));
  await rejectsWith('setting_type', () => graph('t', g => g.heightfield('f', { size: [1, 1], layers: { 'two words': 0 } })));
  await rejectsWith('bad_expression', () => graph('t', g => g.heightfield('f', { size: [1, 1], layers: { height: 'x +' } })));
  await rejectsWith('unknown_name', () => run(g => g.heightfield('f', { size: [1, 1], dx: 0.5, layers: { height: 'y' } })));
});

test('sample interpolates between cell centres and puts P on the height layer', async () => {
  const { values } = await run(g => g.sample('s', g.heightfield('f', { size: [2, 2], dx: 0.5, layers: { height: '2 * x + z' } }), { positions: [[0, 0], [0.3, -0.2]] }));
  const s = values.get('s'), h = s.points.data('height'), P = s.P;
  assert.ok(Math.abs(h[0]) < 1e-6);
  assert.ok(Math.abs(h[1] - (0.6 - 0.2)) < 1e-6, 'a linear layer is reproduced exactly inside the field');
  assert.ok(Math.abs(P[4] - h[1]) < 1e-6);
});

test('sample along a line spaces points evenly', async () => {
  const { values } = await run(g => g.sample('s', g.heightfield('f', { size: [2, 2], dx: 0.5 }), { line: { from: [-1, 0], to: [1, 0], count: 5 } }));
  assert.deepEqual([...values.get('s').P].filter((_, i) => i % 3 === 0), [-1, -0.5, 0, 0.5, 1]);
});

test('sample checks its settings and the positions', async () => {
  await rejectsWith('missing_setting', () => graph('t', g => g.sample('s', g.heightfield('f', { size: [1, 1] }), {})));
  await rejectsWith('setting_type', () => graph('t', g => g.sample('s', g.heightfield('f', { size: [1, 1] }), { positions: [[0, 0, 0]] })));
  await rejectsWith('outside_field', () => run(g => g.sample('s', g.heightfield('f', { size: [1, 1] }), { positions: [[2, 0]] })));
  await rejectsWith('missing_field', () => run(g => g.sample('s', g.box('b', {}), { positions: [[0, 0]] })));
  await rejectsWith('missing_layer', () => run(g => g.sample('s', g.heightfield('f', { size: [1, 1] }), { positions: [[0, 0]], layers: ['water'] })));
});

test('shallow needs height and water, even substeps at order 1, and a stable step', async () => {
  const field = (g, layers) => g.heightfield('f', { size: [2, 2], dx: 0.1, layers });
  await rejectsWith('missing_layer', () => run(g => g.shallow('w', field(g, { water: 0 }), {})));
  await rejectsWith('setting_range', () => run(g => g.shallow('w', field(g, { height: 0, water: 'x < 0' }), { substeps: 3, order: 1 })));
  const e = await rejectsWith('unstable_settings', () => run(g => g.shallow('w', field(g, { height: 0, water: '2 * (x < 0)' }), { substeps: 2 })));
  assert.match(e.hint, /substeps >= \d+/);
  await rejectsWith('setting_range', () => run(g => g.shallow('w', field(g, { height: 0, water: '-0.1' }), {})));
});

test('shallow with no time passed adds velocity layers without the GPU', async () => {
  const { values } = await run(g => g.shallow('w', g.heightfield('f', { size: [1, 1], dx: 0.5, layers: { height: 0, water: 0.5 } }), { seconds: 0 }));
  const f = values.get('w').fields.get('terrain');
  assert.deepEqual([...f.layers.keys()].sort(), ['height', 'speed', 'u', 'v', 'water']);
  assert.equal(values.get('w').detail.shallow.volume, 0.5);
});

test('shallow checks its sources and held cells', async () => {
  const field = (g, layers) => g.heightfield('f', { size: [2, 2], dx: 0.1, layers });
  await rejectsWith('setting_type', () => graph('t', g => g.shallow('w', field(g, { height: 0, water: 0 }), { sources: [{ at: [0, 0], flow: 0.1 }] })));
  await rejectsWith('setting_range', () => run(g => g.shallow('w', field(g, { height: 0, water: 0 }), { seconds: 0, sources: [{ at: [5, 5], radius: 0.01, flow: 0.1 }] })));
  await rejectsWith('setting_type', () => graph('t', g => g.shallow('w', field(g, { height: 0, water: 0 }), { hold: { layer: 'sea' } })));
  await rejectsWith('missing_layer', () => run(g => g.shallow('w', field(g, { height: 0, water: 0 }), { seconds: 0, hold: { layer: 'sea', level: 0 } })));
  const { values } = await run(g => g.shallow('w', field(g, { height: '-0.1 * x', water: 0, sea: 'x > 0.5' }), { seconds: 0, hold: { layer: 'sea', level: 0 } }));
  assert.equal(values.get('w').detail.shallow.held, 100, 'five columns of twenty cells');
});
