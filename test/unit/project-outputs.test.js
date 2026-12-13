// Output provenance: recordOutput from bake scripts, files written by ops (export) recorded on their own, `daedala outputs`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, unlinkSync, utimesSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tempDir } from './helpers.js';
import { loadGraph, cook, recordOutput, graph } from '../../src/index.js';
import { capture } from '../../src/cli/main.js';
import { readOutputs } from '../../src/project/outputs.js';
import { readSnapshot } from '../../src/project/snapshots.js';
import { readLog } from '../../src/project/log.js';
import { flushLogs } from '../../src/project/log.js';

function project() {
  const dir = tempDir();
  mkdirSync(join(dir, 'scenes'));
  writeFileSync(join(dir, 'daedala.json'), JSON.stringify({ name: 'outtest', outputs: ['data/**', 'out/**'] }));
  writeFileSync(join(dir, 'scenes', 'o.ts'), `import { graph } from 'daedala';\nexport default graph('o', g => {\n  const b = g.box('b', { size: [1, 1.125, 1] });\n  const s = g.sphere('s', { radius: 0.5 });\n  g.export('glb', b, { file: '../out/box.glb' });\n  g.output(b, s);\n});\n`);
  return dir;
}
const sha = f => createHash('sha256').update(readFileSync(f)).digest('hex');

test('recordOutput names the nodes and keys a file came from, hashes it, and logs it', async () => {
  const dir = project(), state = join(dir, '.daedala');
  const g = await loadGraph(join(dir, 'scenes', 'o.ts'));
  await cook(g, { targets: ['b', 's'] });
  mkdirSync(join(dir, 'data'));
  const a = join(dir, 'data', 'a.bin'), b = join(dir, 'data', 'b.bin'), c = join(dir, 'data', 'c.bin');
  writeFileSync(a, 'aaaa'); writeFileSync(b, 'bbbbbb'); writeFileSync(c, 'c');
  const ra = recordOutput(a, { graph: g, node: 'b' });
  recordOutput(b, { graph: g, nodes: ['b', 's'] });
  recordOutput(c, g, { hash: false });
  const o = readOutputs(state).files, snap = readSnapshot(state, 'o');
  assert.equal(ra.file, 'data/a.bin');
  assert.equal(o['data/a.bin'].graph, 'o'); assert.deepEqual(o['data/a.bin'].nodes.map(n => n.node), ['b']);
  assert.equal(o['data/a.bin'].nodes[0].key, snap.nodes.find(n => n.name === 'b').key);
  assert.equal(o['data/a.bin'].sha256, sha(a)); assert.equal(o['data/a.bin'].bytes, 4); assert.equal(o['data/a.bin'].source, 'script');
  assert.deepEqual(o['data/b.bin'].nodes.map(n => n.node), ['b', 's']);
  assert.deepEqual(o['data/c.bin'].nodes.map(n => n.node), ['b', 's']); assert.equal(o['data/c.bin'].sha256, undefined);
  flushLogs();
  assert.equal(readLog(state, { type: 'output' }).length, 3);
  assert.equal(recordOutput(join(tempDir(), 'elsewhere.bin'), g), null, 'a file that does not exist is not recorded');
  const out = join(tempDir(), 'x.bin'); writeFileSync(out, 'x');
  assert.equal(recordOutput(out, 'f'.repeat(64)), null, 'outside any project, and no graph to place it: not recorded');
});

test('an export op records its file by itself', async () => {
  const dir = project();
  await cook(await loadGraph(join(dir, 'scenes', 'o.ts')), { targets: ['glb'] });
  const o = readOutputs(join(dir, '.daedala')).files['out/box.glb'];
  assert.ok(o, 'recorded'); assert.equal(o.graph, 'o'); assert.equal(o.nodes[0].node, 'glb'); assert.equal(o.nodes[0].key.length, 64);
  assert.equal(o.sha256, sha(join(dir, 'out', 'box.glb')));
});

test('daedala outputs: ok, changed, missing, --verify by hash, unrecorded files, and one file with what made it', async () => {
  const dir = project();
  const g = await loadGraph(join(dir, 'scenes', 'o.ts'));
  await cook(g, { targets: ['glb', 's'] });
  mkdirSync(join(dir, 'data'));
  for (const f of ['a', 'b', 'c']) { writeFileSync(join(dir, 'data', `${f}.bin`), f); recordOutput(join(dir, 'data', `${f}.bin`), { graph: g, node: 's' }); }
  writeFileSync(join(dir, 'data', 'loose.bin'), 'nobody recorded me');
  writeFileSync(join(dir, 'data', 'b.bin'), 'b');                    // the same bytes, written again
  utimesSync(join(dir, 'data', 'b.bin'), new Date(), new Date(Date.now() + 5000));
  writeFileSync(join(dir, 'data', 'c.bin'), 'changed!');
  unlinkSync(join(dir, 'data', 'a.bin'));
  const r = (await capture(['outputs', '--project', dir])).result;
  const st = Object.fromEntries(r.files.map(f => [f.file, f.status]));
  assert.deepEqual(st, { 'data/a.bin': 'missing', 'data/b.bin': 'changed', 'data/c.bin': 'changed', 'out/box.glb': 'ok' });
  assert.deepEqual(r.unrecorded, ['data/loose.bin']);
  const v = (await capture(['outputs', '--project', dir, '--verify'])).result;
  assert.deepEqual(Object.fromEntries(v.files.map(f => [f.file, f.status])), { 'data/a.bin': 'missing', 'data/b.bin': 'ok', 'data/c.bin': 'modified', 'out/box.glb': 'ok' });
  const one = (await capture(['outputs', 'box.glb', '--project', dir])).result.output;
  assert.equal(one.nodes[0].by.node, 'glb'); assert.equal(one.nodes[0].by.current, true); assert.equal(one.nodes[0].by.op, 'export');
  assert.equal((await capture(['outputs', 'nope.bin', '--project', dir])).result.error.code, 'no_output');
});

test('node references from the builder work too', async () => {
  const dir = project();
  let ref;
  const g = graph('refs', gg => { ref = gg.grid('ground', { size: [2, 2] }); });
  g.file = join(dir, 'scenes', 'refs.ts');
  await cook(g);
  writeFileSync(join(dir, 'ground.bin'), 'g');
  const r = recordOutput(join(dir, 'ground.bin'), [ref]);
  assert.equal(r.graph, 'refs'); assert.equal(r.nodes[0].node, 'ground'); assert.equal(r.nodes[0].key, g.lastKeys.get('ground'));
});
