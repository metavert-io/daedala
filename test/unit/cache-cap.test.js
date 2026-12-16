// The cache's cap: 5 GB by default, DAEDALA_CACHE_MAX or daedala.json's cache.maxSize to change it; after a cook that writes,
// the least recently used entries go until the cache fits (nothing used in the last half hour); `daedala cache` shows it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, existsSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './helpers.js';
import { loadGraph, cook } from '../../src/index.js';
import { capture } from '../../src/cli/main.js';
import { cacheCap, parseSize, IndexUpdate, readIndex, DEFAULT_CACHE_MAX } from '../../src/project/cacheindex.js';
import { keepUnderCap } from '../../src/project/track.js';
import { validateManifest } from '../../src/project/manifest.js';
import { readLog, flushLogs } from '../../src/project/log.js';

test('the cap: 5 GB by default; daedala.json cache.maxSize changes it; DAEDALA_CACHE_MAX wins; off means no cap', () => {
  assert.equal(DEFAULT_CACHE_MAX, '5G');
  assert.deepEqual(cacheCap({ env: {} }), { bytes: 5e9, from: 'default', setting: '5G' });
  assert.deepEqual(cacheCap({ env: {}, manifest: { cache: { maxSize: '800M' } } }), { bytes: 8e8, from: 'manifest', setting: '800M' });
  assert.deepEqual(cacheCap({ env: { DAEDALA_CACHE_MAX: '20G' }, manifest: { cache: { maxSize: '800M' } } }), { bytes: 2e10, from: 'env', setting: '20G' });
  assert.equal(cacheCap({ env: { DAEDALA_CACHE_MAX: 'off' } }).bytes, null);
  assert.equal(cacheCap({ env: {}, manifest: { cache: { maxSize: '0' } } }).bytes, null);
  const bad = cacheCap({ env: { DAEDALA_CACHE_MAX: 'lots' } });
  assert.equal(bad.bytes, 5e9); assert.match(bad.problem, /DAEDALA_CACHE_MAX is "lots"/);
  assert.equal(parseSize('1.5 GB'), 1.5e9); assert.equal(parseSize('500m'), 5e8); assert.equal(parseSize('nope'), null);
  assert.deepEqual(validateManifest({ name: 'a', cache: { maxSize: '10G' } }), []);
  assert.equal(validateManifest({ name: 'a', cache: { maxSize: 'big' } })[0].path, 'cache.maxSize');
  assert.equal(validateManifest({ name: 'a', cache: { size: '1G' } })[0].path, 'cache.size');
});

// a cache folder with entries of the given sizes, each last used `ago` ms before now
function fakeCache(entries) {
  const root = tempDir(), state = join(root, '.daedala'), dir = join(state, 'cache'), index = join(state, 'index.json');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(root, 'daedala.json'), '{"name": "captest"}');
  const u = new IndexUpdate(index);
  for (const [key, bytes, ago] of entries) {
    const f = join(dir, `${key}.dgeo`), t = new Date(Date.now() - ago);
    writeFileSync(f, Buffer.alloc(bytes)); utimesSync(f, t, t);
    u.made(key, { graph: 'g', node: key, op: 'box', bytes, ms: 1 });
    u.changes.get(key).made = u.changes.get(key).lastUsed = t.toISOString();
  }
  u.flush();
  return { root, state, dir, index };
}

test('over the cap, the least recently used entries go until it fits; what was used in the last half hour stays', () => {
  const h = 3.6e6;
  const c = fakeCache([['a'.repeat(64), 4000, 5 * h], ['b'.repeat(64), 4000, 3 * h], ['c'.repeat(64), 4000, 2 * h], ['d'.repeat(64), 4000, 60e3]]);
  const prev = process.env.DAEDALA_CACHE_MAX;
  process.env.DAEDALA_CACHE_MAX = '9k';
  try {
    const r = keepUnderCap({ root: c.root, state: c.state }, c.dir, 4000, { force: true });
    assert.equal(r.removed, 2);
    assert.ok(!existsSync(join(c.dir, `${'a'.repeat(64)}.dgeo`)) && !existsSync(join(c.dir, `${'b'.repeat(64)}.dgeo`)), 'the two least recently used went');
    assert.ok(existsSync(join(c.dir, `${'c'.repeat(64)}.dgeo`)) && existsSync(join(c.dir, `${'d'.repeat(64)}.dgeo`)));
    assert.deepEqual(Object.keys(readIndex(c.index).entries).sort(), ['c'.repeat(64), 'd'.repeat(64)]);
    flushLogs();
    const ev = readLog(c.state, { type: 'cache.prune' });
    assert.equal(ev.length, 1); assert.match(ev[0].why, /over its cap of 9k/);
    // under the cap, and within a minute of the last check: nothing to do
    assert.equal(keepUnderCap({ root: c.root, state: c.state }, c.dir, 10), null);
    // a cap below what was used recently: those stay, over the cap
    process.env.DAEDALA_CACHE_MAX = '1k';
    const r2 = keepUnderCap({ root: c.root, state: c.state }, c.dir, 0, { force: true });
    assert.equal(r2.removed, 1, 'only the entry used two hours ago goes');
    assert.ok(existsSync(join(c.dir, `${'d'.repeat(64)}.dgeo`)), 'the one used a minute ago stays');
    process.env.DAEDALA_CACHE_MAX = 'off';
    assert.equal(keepUnderCap({ root: c.root, state: c.state }, c.dir, 0, { force: true }), null);
  } finally { if (prev === undefined) delete process.env.DAEDALA_CACHE_MAX; else process.env.DAEDALA_CACHE_MAX = prev; }
});

test('a cook that writes keeps its project under the cap from daedala.json; `daedala cache` shows the cap', async () => {
  // The cap alone must take both old entries (either is over 5k), and the stale-engine prune after a cook is off: entries
  // with no engine are stale when they are older than the newest change to Daedala's src, so with it on the test passed
  // on a fresh checkout whatever the cap did, and on a checkout more than three hours old the cap left one (7k held the
  // second entry and the small one the cook wrote).
  const h = 3.6e6;
  const c = fakeCache([['e'.repeat(64), 6000, 4 * h], ['f'.repeat(64), 6000, 3 * h]]);
  writeFileSync(join(c.root, 'daedala.json'), JSON.stringify({ name: 'captest', cache: { maxSize: '5k' } }));
  mkdirSync(join(c.root, 'scenes'));
  writeFileSync(join(c.root, 'scenes', 's.ts'), "import { graph } from 'daedala';\nexport default graph('s', g => { g.box('b', { size: [1, 1.75, 1] }); });\n");
  const prev = process.env.DAEDALA_CACHE_MAX, prevAuto = process.env.DAEDALA_AUTO_PRUNE;
  delete process.env.DAEDALA_CACHE_MAX;
  process.env.DAEDALA_AUTO_PRUNE = '0';
  try {
    await cook(await loadGraph(join(c.root, 'scenes', 's.ts')));
    assert.ok(!existsSync(join(c.dir, `${'e'.repeat(64)}.dgeo`)) && !existsSync(join(c.dir, `${'f'.repeat(64)}.dgeo`)), 'the old entries went');
    assert.equal(Object.values(readIndex(c.index).entries).filter(e => e.node === 'b').length, 1, 'what the cook wrote stays');
    const rep = (await capture(['cache', '--project', c.root])).result;
    assert.deepEqual(rep.cap, { bytes: 5000, from: 'manifest', setting: '5k' });
    process.env.DAEDALA_CACHE_MAX = 'off';
    assert.equal((await capture(['cache', '--project', c.root])).result.cap.bytes, null);
  } finally {
    if (prev === undefined) delete process.env.DAEDALA_CACHE_MAX; else process.env.DAEDALA_CACHE_MAX = prev;
    if (prevAuto === undefined) delete process.env.DAEDALA_AUTO_PRUNE; else process.env.DAEDALA_AUTO_PRUNE = prevAuto;
  }
});
