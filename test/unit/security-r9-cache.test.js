// Security round 9, cache files and settings: what the follow-up review of round 8 found in how cache files are read and
// settings bounded. Each test here failed before its fix (but the one that shows the preview's triangles are as before).
//
//   - a cache file's header is checked whole (its structure, and the text's size and nesting) before its body is read, and
//     the console's preview reads cache files through that same reader, held to GEO_LIMITS;
//   - a field with no layers counts its cells once;
//   - an op's own check runs on every setting it has one for, and SETTING_LIMITS counts ArrayBuffers, Maps and Sets and the
//     characters of all a setting's strings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { readFileSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { graph, cook, Field, Geometry } from '../../src/index.js';
import { readCacheFile } from '../../src/graph/cook.js';
import { DGEO_LIMITS, decode, dgeoHeader, dgeoShape } from '../../src/geo/geometry.js';
import { GEO_LIMITS, checkGeometry } from '../../src/geo/limits.js';
import { registry } from '../../src/ops/index.js';
import * as G from '../../src/graph/graph.js';
import { tempDir } from './helpers.js';

const fs = createRequire(import.meta.url)('node:fs');
const SETTING_LIMITS = G.SETTING_LIMITS;

// ------------------------------------------------------------------ cache files: the header checked whole first
// A .dgeo file from a header and a payload of `payload` bytes (zeros: the file is sparse, it takes no disk), with some
// bytes of the payload set (poke: [[offset, Buffer]]).
const EMPTY = { count: 0, attribs: [] };
function dgeoFile(header, payload = 0, poke = []) {
  const hj = Buffer.from(JSON.stringify(header)), len = Buffer.alloc(4);
  len.writeUInt32LE(hj.length);
  const head = Buffer.concat([Buffer.from('DGEO1\n'), len, hj]), pad = (8 - (head.length % 8)) % 8;
  const f = join(tempDir(), 'k.dgeo');
  writeFileSync(f, Buffer.concat([head, Buffer.alloc(pad)]));
  if (payload) truncateSync(f, head.length + pad + payload);
  if (poke.length) { const fd = fs.openSync(f, 'r+'); try { for (const [at, b] of poke) fs.writeSync(fd, b, 0, b.length, head.length + pad + at); } finally { fs.closeSync(fd); } }
  return f;
}
const topo = (prims, verts, at = 0) => ({ primStart: { ctor: 'Uint32Array', offset: at, length: prims + 1 }, vertPoint: { ctor: 'Uint32Array', offset: at + 4 * (prims + 1) + ((4 * (prims + 1)) % 8), length: verts }, primClosed: { ctor: 'Uint8Array', offset: at + 4 * (prims + 1) + ((4 * (prims + 1)) % 8) + 4 * verts, length: prims } });

test('a cache file\'s header is checked whole before its body is read: topology that does not agree, counts below zero', () => {
  // a primStart of 16 M entries for no prims: its 64 MB were read (and copied again) before the old check refused them
  const n = 1 << 24;
  const lying = dgeoFile({ points: EMPTY, verts: EMPTY, prims: EMPTY, detail: {}, primStart: { ctor: 'Uint32Array', offset: 0, length: n }, vertPoint: { ctor: 'Uint32Array', offset: 4 * n, length: 0 }, primClosed: { ctor: 'Uint8Array', offset: 4 * n, length: 0 }, fields: [], frames: null }, 4 * n);
  assert.throws(() => readCacheFile(lying, () => {}), e => e.code === 'bad_cache_file');
  const negative = dgeoFile({ points: { count: -5, attribs: [] }, verts: EMPTY, prims: EMPTY, detail: {}, ...topo(0, 0), fields: [], frames: null }, 16);
  assert.throws(() => readCacheFile(negative, () => {}), e => e.code === 'bad_cache_file');
  // a blob whose type is not its attribute's, a field layer that is not floats
  const wrongType = dgeoFile({ points: { count: 1, attribs: [{ name: 'P', type: 'f32', size: 3, blob: { ctor: 'Uint32Array', offset: 0, length: 3 } }] }, verts: EMPTY, prims: EMPTY, detail: {}, ...topo(0, 0, 16), fields: [], frames: null }, 32);
  assert.throws(() => readCacheFile(wrongType, () => {}), e => e.code === 'bad_cache_file');
  const byteLayer = dgeoFile({ points: EMPTY, verts: EMPTY, prims: EMPTY, detail: {}, ...topo(0, 0), fields: [{ name: 'f', kind: 'height', dims: [2, 2], origin: [0, 0, 0], dx: 1, layers: [{ name: 'h', blob: { ctor: 'Uint8Array', offset: 8, length: 4 } }] }], frames: null }, 16);
  assert.throws(() => decode(readFileSync(byteLayer)), e => e.code === 'bad_cache_file');
});

test('a cache file\'s header text is bounded before it is parsed: its bytes, its objects and arrays, how deeply they nest', () => {
  const base = { points: EMPTY, verts: EMPTY, prims: EMPTY, ...topo(0, 0), fields: [], frames: null };
  const many = dgeoFile({ ...base, detail: { x: Array.from({ length: (DGEO_LIMITS.containers ?? 2 ** 20) + 1 }, () => ({})) } }, 16);
  assert.throws(() => readCacheFile(many, () => {}), e => e.code === 'bad_cache_file' && /objects and arrays/.test(e.message));
  let deep = 0; for (let i = 0; i < 300; i++) deep = [deep];
  assert.throws(() => readCacheFile(dgeoFile({ ...base, detail: { deep } }, 16), () => {}), e => e.code === 'bad_cache_file' && /nests/.test(e.message));
  assert.ok(DGEO_LIMITS.header <= 2 ** 25, 'a header of at most 32 MB');
  const big = dgeoFile({ ...base, detail: { s: 'x'.repeat(2 ** 25 + 16) } }, 16);
  assert.throws(() => readCacheFile(big, () => {}), e => e.code === 'bad_cache_file');
  // a string holding brackets is not counted
  const quoted = dgeoFile({ ...base, detail: { s: '[{'.repeat(DGEO_LIMITS.containers ?? 2 ** 20) } }, 16);
  assert.ok(readCacheFile(quoted, () => {}).length > 0);
});

test('a field counts its cells once even with no layers yet: a cache file\'s dims are held to the limits too', () => {
  const huge = { points: EMPTY, verts: EMPTY, prims: EMPTY, detail: {}, ...topo(0, 0), fields: [{ name: 'f', kind: 'height', dims: [1e8, 1e8], origin: [0, 0, 0], dx: 1, layers: [] }], frames: null };
  assert.throws(() => decode(readFileSync(dgeoFile(huge, 16))), e => e.code === 'bad_cache_file');
  const wide = { ...huge, fields: [{ ...huge.fields[0], dims: [1 << 15, 1 << 14] }] };
  const { header } = dgeoHeader(Buffer.from(JSON.stringify(wide)), 1 << 20);
  assert.throws(() => checkGeometry(dgeoShape(header), GEO_LIMITS), e => e.code === 'over_limit');
  const g = new Geometry();
  g.fields.set('f', new Field({ kind: 'height', dims: [1 << 15, 1 << 14] }));
  assert.throws(() => checkGeometry(g, GEO_LIMITS), e => e.code === 'over_limit');
});

// ------------------------------------------------------------------ the console's preview: the same reader, GEO_LIMITS
const previewChild = file => spawnSync(process.execPath, ['--input-type=module', '-e', `import { previewFromFile } from ${JSON.stringify(fileURLToPath(new URL('../../src/console/preview.js', import.meta.url)))};
try { const r = previewFromFile(process.argv[1]); console.log(JSON.stringify({ ok: true, bytes: r.pack.length, rss: process.memoryUsage().rss })); } catch (e) { console.log(JSON.stringify({ ok: false, code: e.code, rss: process.memoryUsage().rss })); }`, file], { encoding: 'utf8', timeout: 120000 });

test('the console\'s preview reads a cache file as a cook does: past GEO_LIMITS it is refused before its body is read', () => {
  // one closed polygon of more corners than a node may have (a sparse file: nothing on the disk)
  const v = GEO_LIMITS.vertices + 1, start = 16, vp = start + 8, closed = vp + 4 * v;
  const f = dgeoFile({ points: { count: 1, attribs: [{ name: 'P', type: 'f32', size: 3, blob: { ctor: 'Float32Array', offset: 0, length: 3 } }] }, verts: { count: v, attribs: [] }, prims: { count: 1, attribs: [] }, detail: {},
    primStart: { ctor: 'Uint32Array', offset: start, length: 2 }, vertPoint: { ctor: 'Uint32Array', offset: vp, length: v }, primClosed: { ctor: 'Uint8Array', offset: closed, length: 1 }, fields: [], frames: null },
  closed + 8, [[start, Buffer.from(new Uint32Array([0, v]).buffer)], [closed, Buffer.from([1])]]);
  const r = previewChild(f);
  const out = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.equal(out.ok, false, `previewed it (peak ${(out.rss / 2 ** 20).toFixed(0)} MB)`);
  assert.equal(out.code, 'over_limit');
});

test('the preview\'s triangles are the same as before: every step-th fan triangle of the closed polygons', async () => {
  const { previewPack } = await import('../../src/console/preview.js');
  const { triangulate } = await import('../../src/geo/geometry.js');
  const { values } = await cook(graph('pv9', g => { g.grid('gr', { size: [10, 10], rows: 160, cols: 160 }); }), { cacheDir: tempDir() });
  const g = values.get('gr');
  const LIGHT = 24000, { tri } = triangulate(g), nt = tri.length / 3, step = Math.ceil(nt / LIGHT), want = [];
  for (let t = 0; t < nt; t += step) want.push(g.vertPoint[tri[t * 3]], g.vertPoint[tri[t * 3 + 1]], g.vertPoint[tri[t * 3 + 2]]);
  const pack = previewPack(g, { tris: LIGHT, points: 20000, lines: 20000, grid: 64 });
  const hl = pack.readUInt32LE(4), header = JSON.parse(pack.subarray(8, 8 + hl).toString()), body = 8 + hl + ((4 - (hl % 4)) % 4);
  const b = header.blocks.tris, got = new Uint32Array(pack.buffer.slice(pack.byteOffset + body + b.offset, pack.byteOffset + body + b.offset + b.length * 4));
  assert.ok(step > 1, 'a geometry with more triangles than the pack keeps');
  assert.deepEqual([...got], want);
});

// ------------------------------------------------------------------ settings: every check runs, every value is counted
test('an op\'s own check runs on every setting it has one for, whatever its type (any, strings)', () => {
  const v = (op, given) => () => G.validateSettings(registry.get(op), given, 'n');
  assert.throws(v('sdf', { sign: 'bogus' }), e => e.code === 'setting_type');
  assert.throws(v('sdf', { use: 42 }), e => e.code === 'setting_type');
  assert.throws(v('fieldwrangle', { writes: ['__proto__x y'], code: () => {} }), e => e.code === 'setting_type');
  // as the docs give them, as before
  v('sdf', { sign: ['parity', 'normals'], use: 'mesh' })();
  v('fieldwrangle', { reads: ['height'], writes: ['river'], code: () => {} })();
});

test('SETTING_LIMITS counts ArrayBuffers, Maps and Sets, and the characters of all a setting\'s strings', () => {
  const op = { name: 'x', settings: { any: { type: 'any', default: null }, words: { type: 'strings', default: [] } } };
  const refused = given => assert.throws(() => G.validateSettings(op, given, 'n'), e => e.code === 'setting_range', Object.keys(given)[0]);
  refused({ any: new ArrayBuffer(SETTING_LIMITS.entries + 1) });
  const s = 'x'.repeat(SETTING_LIMITS.string), many = Math.floor((SETTING_LIMITS.chars ?? 2 ** 26) / s.length) + 1;
  refused({ any: new Map(Array.from({ length: many }, (_, i) => [i, s])) });
  refused({ any: new Set([new Map([[1, new Array(SETTING_LIMITS.entries + 1)]])]) });
  refused({ any: Array.from({ length: many }, () => s) });
  refused({ words: Array.from({ length: many }, () => s) });
  // within them, as before
  G.validateSettings(op, { any: { a: [1, 2, new Map([[1, 'b']])], buf: new ArrayBuffer(16) }, words: ['a', 'b'] }, 'n');
});
