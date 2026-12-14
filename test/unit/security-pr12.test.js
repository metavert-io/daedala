// The audit of the machine, tracks and director (PR #12): the machine op's files stay inside the scene's project (and an
// MCP root), a region's name never leaves its folder, a cache folder is never deleted wholesale, files are never written
// through a link, a pipe or a device; tracks from elsewhere cannot name a file outside their folder, unpack to more than
// their manifest says, or make a player allocate more than its limits; a director's clock cannot be made to sample without
// bound. Each test here failed before its fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, lstatSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { graph, cook } from '../../src/index.js';
import { createCacheWriter, writeFileExclusive } from '../../src/cache/writer.js';
import { writeTracks, loadTracksIn } from '../../src/tracks/writer.js';
import { loadTracks, tracksFrom, gunzipBounded } from '../../src/tracks/player.js';
import { checkTracks, TRACKS_LIMITS } from '../../src/tracks/format.js';
import { createTimeline, createDirector, TIMELINE_LIMITS } from '../../src/director/index.js';
import { withRunContext } from '../../src/project/context.js';
import { tempDir, rejectsWith } from './helpers.js';

async function inDir(dir, fn) { const prev = process.cwd(); process.chdir(dir); try { return await fn(); } finally { process.chdir(prev); } }
const machine = extra => ({ seconds: 0.05, rate: 240, fps: 30, bodies: [{ name: 'box', at: [0, 0.1, 0], shapes: [{ box: [0.02, 0.02, 0.02] }] }], ...extra });
const runIn = (dir, settings) => inDir(dir, () => cook(graph('t', g => g.machine('run', [], settings)), { cacheDir: join(dir, '.daedala', 'cache') }));

test("the machine op writes only inside its scene's project: not outside, not through .., not through a link out", async () => {
  const proj = tempDir(), elsewhere = tempDir();
  writeFileSync(join(proj, 'daedala.json'), JSON.stringify({ name: 'p' }));
  await rejectsWith('outside_project', () => runIn(proj, machine({ out: elsewhere })));
  await rejectsWith('outside_project', () => runIn(proj, machine({ out: '../escape' })));
  symlinkSync(elsewhere, join(proj, 'link'));
  await rejectsWith('outside_project', () => runIn(proj, machine({ out: 'link/run' })));
  assert.equal(existsSync(join(elsewhere, 'run')), false, 'nothing was written through the link');
  // inside the project: written, and machine.json is a plain file even where a link to a file outside stood
  mkdirSync(join(proj, 'out'));
  writeFileSync(join(elsewhere, 'victim.json'), 'keep');
  symlinkSync(join(elsewhere, 'victim.json'), join(proj, 'out', 'machine.json'));
  await runIn(proj, machine({ out: 'out' }));
  assert.equal(readFileSync(join(elsewhere, 'victim.json'), 'utf8'), 'keep', 'the file the link led to is untouched');
  assert.ok(lstatSync(join(proj, 'out', 'machine.json')).isFile(), 'machine.json is a plain file');
  assert.ok(existsSync(join(proj, 'out', 'tracks', 'tracks.json')));
});

test('through MCP the machine op writes nothing outside the server root, even inside its project', async () => {
  const box = tempDir(), proj = tempDir();
  writeFileSync(join(proj, 'daedala.json'), JSON.stringify({ name: 'p' }));
  // (a setting of its own, so the run is not the one an earlier test left in memory)
  await rejectsWith('outside_root', () => withRunContext({ source: 'mcp', box }, () => runIn(proj, machine({ out: 'out', seconds: 0.04 }))));
  assert.equal(existsSync(join(proj, 'out')), false);
});

test("a liquid's or sand's name is one plain name: '..', slashes and the like are refused before anything runs", async () => {
  const proj = tempDir();
  writeFileSync(join(proj, 'daedala.json'), JSON.stringify({ name: 'p' }));
  for (const name of ['../../outside', '..', '.', 'a/b', 'a\\b', '', 'x'.repeat(200)]) {
    await rejectsWith('setting_type', () => runIn(proj, machine({ out: 'out', liquids: [{ name, min: [0, 0, 0], max: [0.1, 0.1, 0.1] }] })));
    await rejectsWith('setting_type', () => runIn(proj, machine({ out: 'out', sands: [{ name, min: [0, 0, 0], max: [0.1, 0.1, 0.1] }] })));
  }
  await rejectsWith('setting_range', () => runIn(proj, machine({ out: 'out', liquids: [{ name: 'w', min: [0, 0, 0], max: [0.1, 0.1, 0.1] }], sands: [{ name: 'w', min: [0, 0, 0], max: [0.1, 0.1, 0.1] }] })));
});

test("createCacheWriter: a root is required, the folder stays in it, and only a cache's own files are removed", async () => {
  const root = tempDir(), elsewhere = tempDir(), dir = join(root, 'c');
  assert.throws(() => createCacheWriter(dir, { kind: 'points', fps: 1, box: [[0, 0, 0], [1, 1, 1]] }), /root/);
  await rejectsWith('outside_project', () => createCacheWriter(elsewhere, { root, kind: 'points', fps: 1, box: [[0, 0, 0], [1, 1, 1]] }));
  await rejectsWith('outside_project', () => createCacheWriter(join(root, '..', 'x'), { root, kind: 'points', fps: 1, box: [[0, 0, 0], [1, 1, 1]] }));
  mkdirSync(join(dir, 'sub'), { recursive: true });
  writeFileSync(join(dir, 'keep.txt'), 'mine'); writeFileSync(join(dir, 'sub', 'also.txt'), 'mine'); writeFileSync(join(dir, 'c00007.bin.gz'), 'old');
  writeFileSync(join(elsewhere, 'victim'), 'keep');
  symlinkSync(join(elsewhere, 'victim'), join(dir, 'cache.json'));
  const w = createCacheWriter(dir, { root, kind: 'points', fps: 1, box: [[0, 0, 0], [1, 1, 1]] });
  w.add({ P: new Float32Array([0.5, 0.5, 0.5]) }); w.close();
  assert.equal(readFileSync(join(dir, 'keep.txt'), 'utf8'), 'mine', 'a file that is not the cache\'s own stays');
  assert.ok(existsSync(join(dir, 'sub', 'also.txt')), 'a folder in it stays');
  assert.equal(existsSync(join(dir, 'c00007.bin.gz')), false, 'an old chunk is removed');
  assert.equal(readFileSync(join(elsewhere, 'victim'), 'utf8'), 'keep', 'nothing written through a link');
  assert.ok(lstatSync(join(dir, 'cache.json')).isFile());
});

test('writeFileExclusive replaces a pipe at the path instead of waiting on it', { skip: process.platform === 'win32' }, () => {
  const dir = tempDir(), fifo = join(dir, 'f');
  try { execFileSync('mkfifo', [fifo]); } catch { return; }
  writeFileExclusive(fifo, 'data');
  assert.ok(lstatSync(fifo).isFile());
  assert.equal(readFileSync(fifo, 'utf8'), 'data');
});

test('writeTracks stays in its root and never writes through a link', async () => {
  const root = tempDir(), elsewhere = tempDir(), data = { fps: 10, frames: 2, parts: [{ name: 'a', data: new Float32Array([0, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 1]) }] };
  await rejectsWith('outside_project', () => writeTracks(elsewhere, data, { root }));
  mkdirSync(join(root, 't'));
  writeFileSync(join(elsewhere, 'victim'), 'keep');
  symlinkSync(join(elsewhere, 'victim'), join(root, 't', 'tracks.bin'));
  writeTracks(join(root, 't'), data, { root });
  assert.equal(readFileSync(join(elsewhere, 'victim'), 'utf8'), 'keep');
  assert.ok(lstatSync(join(root, 't', 'tracks.bin')).isFile());
});

// a small valid manifest (one part of 10 frames: 200 bytes) and its binary
const okManifest = () => ({ format: 'daedala-tracks', version: 1, fps: 30, frames: 10, file: 'tracks.bin', parts: [{ name: 'a', first: 0, count: 10, offset: 0 }], points: [] });
const loader = files => { const asked = []; return { asked, load: async f => { asked.push(f); const b = files[f]; if (!b) throw new Error(`no ${f}`); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); } }; };
const json = M => Buffer.from(JSON.stringify(M));

test("tracks.json cannot name a file outside its folder: it is refused before anything but tracks.json is asked for", async () => {
  for (const file of ['../../secret', '/etc/passwd', '//evil.example/x', '..', '.', 'a/b', 'a\\b']) {
    const L = loader({ 'tracks.json': json({ ...okManifest(), file }) });
    await assert.rejects(loadTracks(L), /file/);
    assert.deepEqual(L.asked, ['tracks.json'], `only tracks.json was asked for (${file})`);
  }
});

test('a gzip bomb, a too-large binary or a too-large tracks.json is refused, not unpacked or parsed', async () => {
  const bomb = gzipSync(Buffer.alloc(64 << 20));
  await assert.rejects(loadTracks(loader({ 'tracks.json': json(okManifest()), 'tracks.bin': bomb })), /unpacks to more than/);
  await assert.rejects(loadTracks(loader({ 'tracks.json': json(okManifest()), 'tracks.bin': Buffer.alloc(1 << 20) })), /more than/);
  await assert.rejects(loadTracks({ load: async () => new ArrayBuffer(TRACKS_LIMITS.json + 1) }), /more than/);
});

// Second audit of PR #12: the three ways a small tracks folder could still make a player allocate far more than its manifest
// allows.
test('on Node a gzip bomb stops at its limit inside zlib (maxOutputLength), never in a stream that unpacks a whole chunk first', async () => {
  const member = gzipSync(Buffer.alloc(1 << 20)), bomb = Buffer.concat(Array.from({ length: 1024 }, () => member));
  // on Node the stream path must not be taken at all: a stand-in DecompressionStream that refuses proves it
  const real = globalThis.DecompressionStream;
  globalThis.DecompressionStream = class { constructor() { throw new Error('the stream path was taken on Node'); } };
  try {
    const t0 = Date.now();
    await assert.rejects(gunzipBounded(bomb, 1 << 20), /unpacks to more than/);
    assert.ok(Date.now() - t0 < 3000, `refused in ${Date.now() - t0} ms`);
    assert.equal((await gunzipBounded(member, 1 << 20)).byteLength, 1 << 20);
  } finally { globalThis.DecompressionStream = real; }
});

test("loadTracksIn reads a binary only up to what its manifest needs, not the general limit", async () => {
  const dir = tempDir();
  writeFileSync(join(dir, 'tracks.json'), JSON.stringify({ ...okManifest(), frames: 1, parts: [{ name: 'a', first: 0, count: 1, offset: 0 }] }));
  writeFileSync(join(dir, 'tracks.bin'), Buffer.alloc(2 << 20));
  await assert.rejects(loadTracksIn(dir), /this file may be/);  // the read itself is capped, not just the unpacking
  // and through a custom loader that ignores its limit, the player itself refuses what came back
  const big = Buffer.alloc(2 << 20);
  const tiny = json({ ...okManifest(), frames: 1, parts: [{ name: 'a', first: 0, count: 1, offset: 0 }] });
  await assert.rejects(loadTracks({ load: async f => { const b = f === 'tracks.json' ? tiny : big; return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); } }), /tracks\.bin is more than/);
});

test('a manifest with gaps (an entry far out in an otherwise empty binary) is refused, and the binary cap fits the decoded cap', () => {
  assert.throws(() => checkTracks({ ...okManifest(), frames: 1, parts: [{ name: 'a', first: 0, count: 1, offset: 1 << 20 }] }), /gaps/);
  assert.throws(() => checkTracks({ ...okManifest(), frames: 1, parts: [{ name: 'a', first: 0, count: 1, offset: TRACKS_LIMITS.bytes - 20 }] }), /gaps/);
  assert.ok(TRACKS_LIMITS.bytes <= Math.ceil(TRACKS_LIMITS.decoded * 20 / 28), 'packed bytes never exceed what the decoded cap allows');
  assert.equal(checkTracks(okManifest()), 200);
});

test('checkTracks caps what entries decode to all together, the number of point sets, and checks every entry', () => {
  const aliased = { ...okManifest(), frames: 50000, parts: Array.from({ length: 1 << 16 }, (_, i) => ({ name: `p${i}`, first: 0, count: 50000, offset: 0 })) };
  assert.throws(() => checkTracks(aliased, 1e6), /decoded/);
  const sets = { ...okManifest(), parts: [], points: Array.from({ length: 100000 }, () => ({ name: 'x', n: 1, first: 0, count: 1, offset: 0, box: [[0, 0, 0], [1, 1, 1]] })) };
  assert.throws(() => checkTracks(sets, 1e6), /points/);
  const P = { name: 'p', n: 2, first: 0, count: 10, offset: 0, box: [[0, 0, 0], [1, 1, 1]] };
  const bad = [
    { ...okManifest(), fps: Infinity }, { ...okManifest(), fps: NaN }, { ...okManifest(), frames: 0 },
    { ...okManifest(), parts: [null] }, { ...okManifest(), parts: [{ name: 'a', first: 0, count: 0, offset: 0 }] },
    { ...okManifest(), parts: [{ name: 'a', first: 5, count: 6, offset: 0 }] },
    { ...okManifest(), parts: [], points: [{ ...P, box: [[0, 0], [1, 1, 1]] }] }, { ...okManifest(), parts: [], points: [{ ...P, box: [[0, 0, NaN], [1, 1, 1]] }] },
    { ...okManifest(), parts: [], points: [{ ...P, n: 0 }] }, { ...okManifest(), parts: [], points: [null] },
  ];
  for (const M of bad) assert.throws(() => checkTracks(M, 1e6), /not readable/, JSON.stringify(M).slice(0, 120));
  // tracksFrom checks too (it is exported, and may be handed a manifest directly)
  assert.throws(() => tracksFrom(aliased, new Uint8Array(1e6)), /decoded/);
  assert.throws(() => tracksFrom({ ...okManifest(), parts: [{ name: 'a', first: 0, count: 10, offset: 0 }] }, new Uint8Array(10)), /past the end/);
});

test("a director's clock samples within its limits, whatever the duration, step and segments", () => {
  for (const bad of [{ duration: Infinity }, { duration: NaN }, { duration: -1 }, { duration: 10, step: 0 }, { duration: 10, step: NaN }, { duration: 10, step: -1 }, { duration: 10, intro: NaN }])
    assert.throws(() => createTimeline(bad), /createTimeline/, JSON.stringify(bad));
  assert.throws(() => createTimeline({ duration: 10, segments: Array.from({ length: TIMELINE_LIMITS.segments + 1 }, () => ({ t0: 1, t1: 2, speed: 0.5 })) }), /segments/);
  let t0 = performance.now();
  const T = createTimeline({ duration: 1e6 });
  assert.ok(Number.isFinite(T.realDuration) && performance.now() - t0 < 5000, 'a very long run is sampled coarsely, not without bound');
  t0 = performance.now();
  const segs = Array.from({ length: TIMELINE_LIMITS.segments }, (_, i) => ({ t0: i, t1: i + 0.5, speed: 0.5 }));
  createTimeline({ duration: 1e4, segments: segs });
  assert.ok(performance.now() - t0 < 10000, 'many slow segments: bounded work');
  // a director handed a stage far in the future builds in bounded time
  t0 = performance.now();
  const D = createDirector({ stages: [{ name: 'far', t: 1e6, focus: [0, 0, 0], shot: { hold: 1e6 } }] });
  assert.ok(Number.isFinite(D.realDuration) && performance.now() - t0 < 5000);
  assert.throws(() => createDirector({ stages: Array.from({ length: TIMELINE_LIMITS.segments + 1 }, (_, i) => ({ name: `s${i}`, t: i })) }), /stages/);
});
