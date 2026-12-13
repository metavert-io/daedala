// Cooking: the memory and disk caches, forced cooks, and assertions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { graph, cook, clearMemo } from '../../src/index.js';
import { rejectsWith, tempDir } from './helpers.js';

const scene = (size = 1) => graph('t', g => {
  const b = g.box('b', { size: [size, size, size] });
  const t = g.transform('t', b, { translate: [0, 1, 0] });
  g.assert('closed', t, { expect: 'mesh.openEdges == 0' });
});

test('a second cook comes from memory, a fresh process from disk, and force cooks everything', async () => {
  const cacheDir = tempDir();
  clearMemo();
  const first = await cook(scene(), { cacheDir });
  assert.deepEqual(first.nodes.map(n => n.cached), [false, false, false]);
  assert.equal(readdirSync(cacheDir).filter(f => f.endsWith('.dgeo')).length, 2, 'assertions are not cached');

  const second = await cook(scene(), { cacheDir });
  assert.deepEqual(second.nodes.map(n => n.cached), ['memory', 'memory', false]);

  clearMemo();
  const third = await cook(scene(), { cacheDir });
  assert.deepEqual(third.nodes.map(n => n.cached), ['disk', 'disk', false]);
  assert.deepEqual([...third.values.get('t').P], [...first.values.get('t').P]);

  const forced = await cook(scene(), { cacheDir, force: true });
  assert.deepEqual(forced.nodes.map(n => n.cached), [false, false, false]);
});

test('changing a setting recooks that node and everything below it', async () => {
  const cacheDir = tempDir();
  clearMemo();
  await cook(scene(1), { cacheDir });
  const r = await cook(scene(2), { cacheDir });
  assert.deepEqual(r.nodes.map(n => n.cached), [false, false, false]);
  assert.equal(r.values.get('t').points.count, 8);
});

test('targets cook only what they need', async () => {
  const r = await cook(scene(), { cacheDir: tempDir(), targets: ['b'] });
  assert.deepEqual(r.nodes.map(n => n.name), ['b']);
});

test('a failed assertion stops the cook with the node, the check and the values', async () => {
  const G = graph('t', g => g.assert('flat', g.box('b', {}), { expect: ['bbox.size.y == 0', 'points == 8'], values: ['bbox.size.y'] }));
  const e = await rejectsWith('assert_failed', () => cook(G, { cacheDir: tempDir() }));
  assert.equal(e.node, 'flat');
  assert.match(e.message, /bbox\.size\.y == 0/);
  assert.doesNotMatch(e.message, /points == 8/, 'only the failing check is named');
  assert.equal(e.details.values['bbox.size.y'], 1);
});

test('keepGoing records failures instead of stopping; known failures never stop a cook', async () => {
  const G = graph('t', g => {
    const b = g.box('b', {});
    g.assert('bad', b, { expect: 'points == 9' });
    g.assert('known_bad', b, { expect: 'points == 10', known: '2026-12-11: a reason' });
  });
  const r = await cook(G, { cacheDir: tempDir(), keepGoing: true });
  assert.deepEqual(r.asserts.map(a => [a.node, a.ok, a.known ?? null]), [['bad', false, null], ['known_bad', false, '2026-12-11: a reason']]);
  await rejectsWith('assert_failed', () => cook(G, { cacheDir: tempDir(), targets: ['bad'] }));
  const k = await cook(G, { cacheDir: tempDir(), targets: ['known_bad'] });
  assert.equal(k.asserts[0].ok, false);
});

test('errors inside an op carry the node and op names', async () => {
  const G = graph('t', g => g.wrangle('w', g.box('b', {}), { writes: { a: 'f32' }, code: () => { throw new Error('boom'); } }));
  const e = await rejectsWith('op_crashed', () => cook(G, { cacheDir: tempDir() }));
  assert.equal(e.node, 'w');
  assert.equal(e.op, 'wrangle');
  assert.match(e.message, /boom/);
});
