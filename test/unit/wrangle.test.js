// Wrangles: user JavaScript over attribute arrays, with declared reads and writes enforced.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { rejectsWith, tempDir } from './helpers.js';

const run = (settings, target = 'w') => cook(graph('t', g => g.wrangle('w', g.box('b', {}), settings)), { cacheDir: tempDir(), targets: [target] });

test('writes create typed attributes and leave the input untouched', async () => {
  const r = await run({ reads: ['P'], writes: { h: 'f32', id: 'i32' }, code: ({ n, P, h, id }) => { for (let i = 0; i < n; i++) { h[i] = P[i * 3 + 1]; id[i] = i; } } });
  const w = r.values.get('w'), b = r.values.get('b');
  assert.deepEqual([...w.points.data('id')], [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.ok(w.points.get('h', { type: 'f32', size: 1 }));
  assert.equal(b.points.has('h'), false, 'the input geometry is not modified');
});

test('changing an attribute declared only in reads is an error', async () => {
  const e = await rejectsWith('undeclared_write', () => run({ reads: ['P'], code: ({ P }) => { P[4] += 1; } }));
  assert.equal(e.node, 'w');
  assert.match(e.message, /element 1/);
  assert.match(e.hint, /writes: \{ P: 'f32x3' \}/);
});

test('writing NaN or Infinity names the element', async () => {
  const e = await rejectsWith('nan_written', () => run({ writes: { h: 'f32' }, code: ({ n, h }) => { for (let i = 0; i < n; i++) h[i] = i === 5 ? 0 / 0 : 1; } }));
  assert.match(e.message, /point 5/);
  await rejectsWith('nan_written', () => run({ writes: { h: 'f32' }, code: ({ h }) => { h[0] = Infinity; } }));
});

test('reserved argument names and bad type specs are refused', async () => {
  await rejectsWith('reserved_name', () => run({ writes: { n: 'f32' }, code: () => {} }));
  await rejectsWith('setting_type', () => run({ writes: { h: 'float' }, code: () => {} }));
});

test('reading a missing attribute suggests the ones that exist', async () => {
  const e = await rejectsWith('missing_attribute', () => run({ reads: ['p'], code: () => {} }));
  assert.match(e.hint, /P/);
});

test('rand is deterministic for a seed and differs between seeds', async () => {
  const vals = async seed => [...(await run({ seed, writes: { r: 'f32' }, code: ({ n, r, rand }) => { for (let i = 0; i < n; i++) r[i] = rand(i); } })).values.get('w').points.data('r')];
  const a = await vals(1), b = await vals(1), c = await vals(2);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
  assert.ok(a.every(x => x >= 0 && x < 1));
});
