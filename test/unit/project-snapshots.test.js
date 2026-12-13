// Graph snapshots: written when a graph's keys change, with the history of what changed and why; `daedala history`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, trusted } from './helpers.js';
import { capture } from '../../src/cli/main.js';
import { readSnapshot, currentKeys, diffNodes, snapshotGraph } from '../../src/project/snapshots.js';
import { graph } from '../../src/index.js';

const sceneText = (h, extra = '') => `import { graph } from 'daedala';\nexport default graph('snap', g => {\n  const b = g.box('b', { size: [1, ${h}, 1] });\n  const t = g.transform('t', b, { translate: [0, 1, 0] });\n${extra}  g.output(t);\n});\n`;
function project() {
  const dir = tempDir();
  mkdirSync(join(dir, 'scenes'));
  writeFileSync(join(dir, 'daedala.json'), '{"name": "snaptest"}');
  return trusted(dir);
}
let n = 0;
const cookScene = async (dir, text) => { const f = join(dir, 'scenes', `v${++n}.ts`); writeFileSync(f, text); const r = await capture(['cook', f]); assert.equal(r.code, 0, JSON.stringify(r.result)); return r.result; };

test('a cook snapshots its graph once per version; history says what changed and why', async () => {
  const dir = project(), state = join(dir, '.daedala');
  const r1 = await cookScene(dir, sceneText(1.5));
  const file = join(state, 'graphs', 'snap.json'), m0 = statSync(file).mtimeMs;
  let s = readSnapshot(state, 'snap');
  assert.equal(s.graph, 'snap'); assert.equal(s.hash.length, 16); assert.equal(s.nodes.length, 2); assert.deepEqual(s.outputs, ['t']); assert.equal(s.source, 'cli');
  assert.equal(s.nodes[0].key.length, 64); assert.ok(s.nodes[0].key.startsWith(r1.nodes[0].key)); assert.deepEqual(s.nodes[0].settings.size, [1, 1.5, 1]);
  assert.deepEqual(s.history[0].added, ['b', 't']);
  await cookScene(dir, sceneText(1.5));
  assert.equal(statSync(file).mtimeMs, m0, 'the same graph again writes nothing');
  await cookScene(dir, sceneText(1.75));
  s = readSnapshot(state, 'snap');
  assert.equal(s.history.length, 2);
  assert.deepEqual(s.history[0].changed.map(c => [c.node, c.why, c.settings]), [['b', 'settings', ['size']], ['t', 'inputs', undefined]]);
  await cookScene(dir, sceneText(1.75, "  g.grid('extra', {});\n"));
  s = readSnapshot(state, 'snap');
  assert.deepEqual(s.history[0].added, ['extra']); assert.deepEqual(s.history[0].changed, []);
  const old = readSnapshot(state, 'snap', s.history[2].hash.slice(0, 6));
  assert.deepEqual(old.nodes[0].settings.size, [1, 1.5, 1]);
  assert.equal(readdirSync(join(state, 'graphs', 'snap')).length, 3);
  assert.ok(currentKeys(state).has(s.nodes[0].key));
  assert.ok(!currentKeys(state).has(old.nodes[0].key));
});

test('daedala history lists graphs, shows one, finds which version made a key; --unused keeps current keys', async () => {
  const dir = project();
  const r1 = await cookScene(dir, sceneText(2.5));
  await cookScene(dir, sceneText(2.75));
  const l = (await capture(['history', '--project', dir])).result;
  assert.deepEqual(l.graphs.map(g => [g.graph, g.versions]), [['snap', 2]]);
  const one = (await capture(['history', 'snap', '--project', dir])).result.snapshot;
  assert.equal(one.nodes.length, 2);
  const k = (await capture(['history', '--project', dir, '--key', r1.nodes[0].key])).result.found;
  assert.equal(k.length, 1); assert.equal(k[0].node, 'b'); assert.equal(k[0].current, false); assert.deepEqual(k[0].settings.size, [1, 2.5, 1]);
  assert.equal((await capture(['history', 'nope', '--project', dir])).result.error.code, 'no_snapshot');
  const pr = (await capture(['cache', '--project', dir, '--prune', '--unused', '--keep-recent', '0s'])).result;
  assert.equal(pr.removed, 2); assert.equal(pr.kept, 2);
});

test('why a key changed: op, version, inputs or the engine', () => {
  const a = { nodes: [{ name: 'x', op: 'box', version: 1, inputs: [], settings: { s: 1 }, key: 'a'.repeat(64) }, { name: 'y', op: 'box', version: 1, inputs: [], settings: {}, key: 'b'.repeat(64) }] };
  const b = { nodes: [{ name: 'x', op: 'box', version: 2, inputs: [], settings: { s: 1 }, key: 'c'.repeat(64) }, { name: 'y', op: 'box', version: 1, inputs: [], settings: {}, key: 'd'.repeat(64) }] };
  assert.deepEqual(diffNodes(a, b).changed.map(c => c.why), ['version', 'engine']);
  const dir = tempDir(), g = graph('in-code', gg => { gg.box('b', {}); });
  const h = snapshotGraph(dir, g, g.keys());
  assert.equal(snapshotGraph(dir, g, g.keys()), h);
  assert.ok(existsSync(join(dir, 'graphs', 'in-code.json')));
});
