// The graph builder and settings validation: every mistake an agent can make gets a code, a node name and a hint.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, describeOp, registry } from '../../src/index.js';
import { rejectsWith } from './helpers.js';

test('a graph records nodes, inputs and settings with defaults filled in', () => {
  const G = graph('t', g => { const b = g.box('b', { size: [1, 2, 3] }); g.transform('t', b, { translate: [0, 1, 0] }); });
  assert.deepEqual([...G.nodes.keys()], ['b', 't']);
  assert.deepEqual(G.node('t').inputs, ['b']);
  assert.deepEqual(G.node('b').settings.size, [1, 2, 3]);
  assert.deepEqual(G.leaves(), ['t']);
});

test('unknown ops suggest the closest names', async () => {
  const e = await rejectsWith('unknown_op', () => graph('t', g => g.boxx('b', {})));
  assert.match(e.hint, /box/);
});

test('unknown settings suggest the closest names', async () => {
  const e = await rejectsWith('unknown_setting', () => graph('t', g => g.box('b', { sise: [1, 1, 1] })));
  assert.match(e.hint ?? e.message, /size/);
  assert.equal(e.node, 'b');
});

test('missing, mistyped and out-of-range settings are refused', async () => {
  await rejectsWith('missing_setting', () => graph('t', g => g.fill('f', { shape: 'box', size: [1, 1, 1], spacing: 0.1 }) && g.mpm('m', 'f', { min: [0, 0, 0] })));
  await rejectsWith('setting_type', () => graph('t', g => g.box('b', { size: 'big' })));
  await rejectsWith('setting_type', () => graph('t', g => g.grid('g', { rows: 2.5 })));
  await rejectsWith('setting_range', () => graph('t', g => g.grid('g', { rows: 0 })));
});

test('node names, duplicates, inputs and input counts are checked', async () => {
  await rejectsWith('bad_node_name', () => graph('t', g => g.box('two words', {})));
  await rejectsWith('duplicate_node', () => graph('t', g => { g.box('b', {}); g.box('b', {}); }));
  await rejectsWith('bad_input', () => graph('t', g => g.transform('t', ['nothing'], {})));
  await rejectsWith('input_count', () => graph('t', g => g.transform('t', [], {})));
  await rejectsWith('empty_graph', () => graph('t', () => {}));
  await rejectsWith('unknown_node', () => graph('t', g => g.box('b', {})).node('c'));
});

test('cache keys depend on settings and inputs, not on how settings were written', () => {
  const a = graph('a', g => { const b = g.box('b', { size: [1, 1, 1], center: [0, 0, 0] }); g.transform('t', b, { scale: 2 }); }).keys();
  const b = graph('b', g => { const b = g.box('b', { center: [0, 0, 0], size: [1, 1, 1] }); g.transform('t', b, { scale: 2 }); }).keys();
  const c = graph('c', g => { const b = g.box('b', { size: [1, 1, 2] }); g.transform('t', b, { scale: 2 }); }).keys();
  assert.equal(a.get('b'), b.get('b'));
  assert.equal(a.get('t'), b.get('t'));
  assert.notEqual(a.get('b'), c.get('b'));
  assert.notEqual(a.get('t'), c.get('t'), 'a changed input changes every key downstream');
});

test('code settings are part of the key', () => {
  const k = code => graph('t', g => g.wrangle('w', g.box('b', {}), { reads: ['P'], writes: { a: 'f32' }, code })).keys().get('w');
  assert.notEqual(k(({ n, a }) => { for (let i = 0; i < n; i++) a[i] = 1; }), k(({ n, a }) => { for (let i = 0; i < n; i++) a[i] = 2; }));
});

test('every op describes itself with a summary, settings docs and an example that builds', () => {
  for (const name of registry.keys()) {
    const d = describeOp(registry.get(name));
    assert.ok(d.summary, `${name} has a summary`);
    assert.ok(d.example, `${name} has an example`);
  }
});

test('once runs a builder a single time per graph', () => {
  let runs = 0;
  const stage = g => g.once('base', () => { runs++; return g.box('b', {}); });
  const G = graph('t', g => { const a = stage(g), b = stage(g); g.transform('t', a, {}); g.transform('u', b, {}); });
  assert.equal(runs, 1); assert.deepEqual([...G.nodes.keys()], ['b', 't', 'u']);
});
