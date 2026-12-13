// The cache index (.daedala/index.json) kept by cooks, and `daedala cache`: the report and pruning.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, statSync, existsSync, readdirSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, trusted } from './helpers.js';
import { loadGraph, cook, clearMemo } from '../../src/index.js';
import { capture } from '../../src/cli/main.js';
import { IndexUpdate, readIndex, superseded } from '../../src/project/cacheindex.js';

const sceneText = h => `import { graph } from 'daedala';\nexport default graph('c', g => {\n  const b = g.box('b', { size: [1, ${h}, 1] });\n  const t = g.transform('t', b, { translate: [0, 1, 0] });\n  g.output(t);\n});\n`;
function project(h = 2) {
  const dir = tempDir();
  mkdirSync(join(dir, 'scenes'));
  writeFileSync(join(dir, 'daedala.json'), '{"name": "cachetest"}');
  writeFileSync(join(dir, 'scenes', 'c.ts'), sceneText(h));
  return trusted(dir);
}

test('cooks write index entries for what they store; a cached cook does not rewrite the index', async () => {
  const dir = project();
  const r = await cook(await loadGraph(join(dir, 'scenes', 'c.ts')));
  const file = join(dir, '.daedala', 'index.json'), idx = readIndex(file);
  const keys = Object.keys(idx.entries);
  assert.equal(keys.length, 2);
  for (const k of keys) {
    const e = idx.entries[k];
    assert.equal(e.graph, 'c'); assert.ok(['b', 't'].includes(e.node)); assert.ok(e.bytes > 0); assert.ok(e.made); assert.equal(e.made, e.lastUsed); assert.equal(typeof e.ms, 'number');
    assert.ok(existsSync(join(dir, '.daedala', 'cache', `${k}.dgeo`)));
    assert.ok(r.nodes.some(n => k.startsWith(n.key)));
  }
  const m0 = statSync(file).mtimeMs;
  clearMemo();
  await cook(await loadGraph(join(dir, 'scenes', 'c.ts')));
  assert.equal(statSync(file).mtimeMs, m0, 'hits within ten minutes leave lastUsed alone');
});

test('index updates from two cooks merge; entries without a file are dropped when pruning', () => {
  const dir = tempDir(), file = join(dir, 'index.json');
  const a = new IndexUpdate(file), b = new IndexUpdate(file);
  a.made('k1', { graph: 'g', node: 'n1', op: 'box', bytes: 10, ms: 1 });
  b.made('k2', { graph: 'g', node: 'n2', op: 'box', bytes: 20, ms: 2 });
  a.flush(); b.flush();
  assert.deepEqual(Object.keys(readIndex(file).entries).sort(), ['k1', 'k2']);
  b.used('k3', { graph: 'g', node: 'n3', op: 'grid', bytes: 5 }); b.flush();
  assert.equal(readIndex(file).entries.k3.made, null);
  assert.deepEqual([...superseded([{ key: 'a', graph: 'g', node: 'n', mtime: '2026-01-01T00:00:00Z', made: '2026-01-01T00:00:00Z' }, { key: 'b', graph: 'g', node: 'n', made: '2026-02-01T00:00:00Z' }, { key: 'c', graph: null, node: null, mtime: '2020-01-01T00:00:00Z' }])], ['a']);
});

test('daedala cache reports by graph and op; --prune --unused removes what an edit superseded, --older-than and --all the rest', async () => {
  const dir = project(2.25);   // sizes no other test uses: the process-wide memory cache would answer for them otherwise
  await capture(['cook', join(dir, 'scenes', 'c.ts')]);
  const r2 = await capture(['cook', join(dir, 'scenes', 'c2.ts')]);
  assert.equal(r2.code, 1);
  writeFileSync(join(dir, 'scenes', 'c2.ts'), sceneText(3.25));   // the box changes, so both nodes cook again under new keys
  assert.equal((await capture(['cook', join(dir, 'scenes', 'c2.ts')])).code, 0);
  const cache = join(dir, '.daedala', 'cache');
  writeFileSync(join(cache, 'leftover.dgeo.123.tmp'), 'x'); utimesSync(join(cache, 'leftover.dgeo.123.tmp'), new Date(Date.now() - 7.2e6), new Date(Date.now() - 7.2e6));
  writeFileSync(join(cache, 'f'.repeat(64) + '.dgeo'), 'from before the index');
  const rep = (await capture(['cache', '--project', dir])).result;
  assert.equal(rep.entries, 5); assert.equal(rep.unindexed, 1); assert.equal(rep.superseded.entries, 2); assert.equal(rep.tmp, 1);
  assert.deepEqual(rep.byGraph.map(g => g.graph).sort(), ['(unknown)', 'c']);
  assert.deepEqual(rep.byOp.map(g => g.op).sort(), ['(unknown)', 'box', 'transform']);
  assert.equal(rep.largest.length, 5);
  const dry = (await capture(['cache', '--project', dir, '--prune', '--unused', '--keep-recent', '0s', '--dry-run'])).result;
  // superseded by the edit (2), and in no graph's latest snapshot (the file from before the index)
  assert.equal(dry.removed, 3); assert.equal(dry.dryRun, true); assert.equal(readdirSync(cache).length, 6);
  const pr = (await capture(['cache', '--project', dir, '--prune', '--unused', '--keep-recent', '0s'])).result;
  assert.equal(pr.removed, 3); assert.equal(pr.tmp, 1); assert.equal(readdirSync(cache).length, 2);
  assert.equal(Object.keys(readIndex(join(dir, '.daedala', 'index.json')).entries).length, 2);
  assert.equal((await capture(['cache', '--project', dir, '--prune'])).code, 2);
  assert.equal((await capture(['cache', '--project', dir, '--prune', '--older-than', 'soon'])).code, 2);
  const old = (await capture(['cache', '--project', dir, '--prune', '--keep-recent', '0s', '--older-than', new Date(Date.now() + 6e4).toISOString()])).result;
  assert.equal(old.removed, 2); assert.equal(readdirSync(cache).length, 0);
  assert.equal((await capture(['cache', '--project', dir])).result.entries, 0);
});

test('pruning stale engines, unreferenced keys and a size cap; nothing recent goes; cooks prune stale entries on their own', async () => {
  const { pruneCache } = await import('../../src/project/cacheindex.js');
  const dir = tempDir(), cache = join(dir, 'cache'), index = join(dir, 'index.json'), old = new Date('2020-01-01T00:00:00Z');
  mkdirSync(cache);
  const put = (k, bytes, when, entry) => { writeFileSync(join(cache, `${k}.dgeo`), 'x'.repeat(bytes)); if (when) utimesSync(join(cache, `${k}.dgeo`), when, when); return entry ? [k, entry] : null; };
  const idx = Object.fromEntries([put('a', 10, old, { graph: 'g', node: 'a', engine: 'e-old', made: old.toISOString() }), put('b', 20, old, { graph: 'g', node: 'b', engine: 'e-now', made: old.toISOString() }), put('c', 30, null, { graph: 'g', node: 'c', engine: 'e-old' })].filter(Boolean));
  put('d', 40, old); put('e', 50, old);
  writeFileSync(index, JSON.stringify({ version: 1, entries: idx }));
  const stale = { hash: 'e-now', birth: Date.parse('2021-01-01T00:00:00Z') };
  const dry = pruneCache(cache, index, { stale, dryRun: true });
  // a: another engine; d, e: no record, written before the engine's last change; c: another engine but just written; b: this engine
  assert.deepEqual(dry.entries.map(e => [e.key, e.why]).sort(), [['a', 'stale'], ['d', 'stale'], ['e', 'stale']]);
  assert.equal(dry.byReason.stale, 100);
  assert.deepEqual(pruneCache(cache, index, { stale, keepRecent: 0, dryRun: true }).entries.map(e => e.key).sort(), ['a', 'c', 'd', 'e']);
  assert.deepEqual(pruneCache(cache, index, { unused: true, keep: new Set(['b', 'c']), dryRun: true }).entries.map(e => e.key).sort(), ['a', 'd', 'e']);
  const cap = pruneCache(cache, index, { maxBytes: 70, dryRun: true });   // the least recently used first until at most 70 bytes are left (c, recent, stays)
  assert.deepEqual(cap.entries.map(e => [e.key, e.why]), [['a', 'size'], ['b', 'size'], ['d', 'size'], ['e', 'size']]);
  pruneCache(cache, index, { stale });
  assert.deepEqual(readdirSync(cache).sort(), ['b.dgeo', 'c.dgeo']);

  // a cook in a project removes entries an older engine made, once per process
  const p = project(4.5), pc = join(p, '.daedala', 'cache');
  mkdirSync(pc, { recursive: true });
  writeFileSync(join(pc, 'f'.repeat(64) + '.dgeo'), 'old'); utimesSync(join(pc, 'f'.repeat(64) + '.dgeo'), old, old);
  process.env.DAEDALA_AUTO_PRUNE = '0';
  try { await cook(await loadGraph(join(p, 'scenes', 'c.ts'))); } finally { delete process.env.DAEDALA_AUTO_PRUNE; }
  assert.ok(existsSync(join(pc, 'f'.repeat(64) + '.dgeo')), 'kept while auto-pruning is off');
  const p2 = project(4.75), pc2 = join(p2, '.daedala', 'cache');
  mkdirSync(pc2, { recursive: true });
  writeFileSync(join(pc2, 'e'.repeat(64) + '.dgeo'), 'old'); utimesSync(join(pc2, 'e'.repeat(64) + '.dgeo'), old, old);
  await cook(await loadGraph(join(p2, 'scenes', 'c.ts')));
  assert.ok(!existsSync(join(pc2, 'e'.repeat(64) + '.dgeo')), 'an older engine\'s entry is gone after the cook');
  assert.equal(readdirSync(pc2).length, 2);
  const r = (await capture(['cache', '--project', p, '--prune', '--stale', '--dry-run'])).result;
  assert.equal(r.removed, 1); assert.equal(r.engine.hash.length, 16);
  assert.equal((await capture(['cache', '--project', p, '--prune', '--max-size', 'lots'])).code, 2);
});
