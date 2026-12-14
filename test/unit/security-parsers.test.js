// Files from elsewhere are parsed safely: cache files (.dgeo), streamed caches, glTF models, graph names and expressions
// never reach past their bounds, allocate what a small file claims, follow the prototype chain or leave their folders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Geometry, Field, encode, decode, graph, cook } from '../../src/index.js';
import { previewPack } from '../../src/console/preview.js';
import { decodePoints, decodeVolume, encodePoints } from '../../src/cache/format.js';
import { readSnapshot, safeName, snapshotGraph } from '../../src/project/snapshots.js';
import { parse, evaluate, compileElement } from '../../src/expr.js';
import { inTemp, rejectsWith, tempDir } from './helpers.js';

// ------------------------------------------------------------------ .dgeo
const MAGIC = Buffer.from('DGEO1\n');
// a cache file with this header and payload, laid out as encode lays it out
function craft(header, payload = Buffer.alloc(0)) {
  const hj = Buffer.from(JSON.stringify(header)), len = Buffer.alloc(4);
  len.writeUInt32LE(hj.length);
  const head = Buffer.concat([MAGIC, len, hj]), pad = (8 - (head.length % 8)) % 8;
  return Buffer.concat([head, Buffer.alloc(pad), payload]);
}
const emptyTable = { count: 0, attribs: [] };
const topo = (n = 0) => ({ primStart: { ctor: 'Uint32Array', offset: 0, length: 1 }, vertPoint: { ctor: 'Uint32Array', offset: 8, length: n }, primClosed: { ctor: 'Uint8Array', offset: 8, length: 0 } });
const base = (extra = {}) => ({ points: emptyTable, verts: emptyTable, prims: emptyTable, detail: {}, ...topo(), fields: [], frames: null, ...extra });

test('dgeo: a file shorter than its header, or with a header past its end, is bad_cache_file (not a crash)', async () => {
  await rejectsWith('bad_cache_file', () => decode(Buffer.concat([MAGIC, Buffer.from([1, 0])])));
  const len = Buffer.alloc(4); len.writeUInt32LE(1e6);
  await rejectsWith('bad_cache_file', () => decode(Buffer.concat([MAGIC, len, Buffer.from('{"points":')])));
});

test("dgeo: a blob's array type is looked up as an own name only ('constructor', 'toString' are refused)", async () => {
  for (const ctor of ['constructor', 'toString', '__proto__', 'Float64Array']) {
    const h = base({ primStart: { ctor, offset: 0, length: 1 } });
    await rejectsWith('bad_cache_file', () => decode(craft(h, Buffer.alloc(16))));
  }
});

test('dgeo: offsets and lengths must be whole, aligned and inside the payload', async () => {
  for (const r of [{ offset: -8, length: 1 }, { offset: 0, length: 1e9 }, { offset: 2, length: 1 }, { offset: 0.5, length: 1 }, { offset: 64, length: 1 }]) {
    await rejectsWith('bad_cache_file', () => decode(craft(base({ primStart: { ctor: 'Uint32Array', ...r } }), Buffer.alloc(16))));
  }
});

test('dgeo: blobs that overlap to claim more than the file holds are refused (a small file cannot allocate gigabytes)', async () => {
  // 4 points' P (48 bytes) referenced by 64 attributes: 3 KB decoded from a 48-byte payload
  const P = Buffer.from(new Float32Array(12).buffer);
  const attribs = [{ name: 'P', type: 'f32', size: 3, blob: { ctor: 'Float32Array', offset: 0, length: 12 } }];
  for (let i = 0; i < 63; i++) attribs.push({ name: `a${i}`, type: 'f32', size: 3, blob: { ctor: 'Float32Array', offset: 0, length: 12 } });
  const h = base({ points: { count: 4, attribs }, primStart: { ctor: 'Uint32Array', offset: 48, length: 1 }, vertPoint: { ctor: 'Uint32Array', offset: 56, length: 0 }, primClosed: { ctor: 'Uint8Array', offset: 56, length: 0 } });
  await rejectsWith('bad_cache_file', () => decode(craft(h, Buffer.concat([P, Buffer.alloc(16)]))));
});

test('dgeo: prims must start in order and end at the last vertex (else triangulate sizes its arrays from them)', async () => {
  // primClosed [1], primStart [0, 500000000], no vertices: decoded as it was, the preview's triangulate asked for 6 GB
  const payload = Buffer.alloc(16); payload.writeUInt32LE(0, 0); payload.writeUInt32LE(500000000, 4); payload[8] = 1;
  const h = base({ primStart: { ctor: 'Uint32Array', offset: 0, length: 2 }, vertPoint: { ctor: 'Uint32Array', offset: 8, length: 0 }, primClosed: { ctor: 'Uint8Array', offset: 8, length: 1 } });
  await rejectsWith('bad_cache_file', () => decode(craft(h, payload)));
});

test("dgeo: attribute data must be the type its header says, and a field layer the field's size", async () => {
  const g = Geometry.fromPositions(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])).setPolys([[0, 1, 2]]);
  const good = encode(g);
  assert.equal(decode(good).pointCount, 3, 'a sound file still reads');
  // the same file with P's type changed in the header (the bytes are Float32)
  const hl = good.readUInt32LE(6), h = JSON.parse(good.subarray(10, 10 + hl).toString());
  h.points.attribs[0].type = 'i32';
  const off = 10 + hl + ((8 - ((10 + hl) % 8)) % 8);
  await rejectsWith('bad_cache_file', () => decode(craft(h, good.subarray(off))));
  // a heightfield whose layer is shorter than its dims
  const f = new Field({ kind: 'height', dims: [4, 4] }); f.addLayer('height');
  const gf = new Geometry(); gf.fields.set('t', f);
  const bf = encode(gf), hl2 = bf.readUInt32LE(6), h2 = JSON.parse(bf.subarray(10, 10 + hl2).toString());
  h2.fields[0].dims = [400, 400];
  const off2 = 10 + hl2 + ((8 - ((10 + hl2) % 8)) % 8);
  await rejectsWith('bad_cache_file', () => decode(craft(h2, bf.subarray(off2))));
});

test('preview: at most 16 heightfields are drawn, with a note (a cache file may hold any number)', () => {
  const g = new Geometry();
  for (let i = 0; i < 40; i++) { const f = new Field({ kind: 'height', dims: [8, 8] }); f.addLayer('height'); g.fields.set(`f${i}`, f); }
  const pack = previewPack(g), hl = pack.readUInt32LE(4), header = JSON.parse(pack.subarray(8, 8 + hl).toString());
  assert.equal(header.points, 16 * 64);
  assert.equal(header.fields.length, 40, 'every field is still listed');
  assert.ok(header.notes.some(n => /24 more heightfields not drawn/.test(n)), header.notes.join('; '));
});

// ------------------------------------------------------------------ streamed caches
test('cache format: a points frame that claims more points than it holds is refused before allocating', () => {
  const b = new Uint8Array(12); new DataView(b.buffer).setUint32(0, 1000, true);
  assert.throws(() => decodePoints(b, [[0, 0, 0], [1, 1, 1]], [], true), /says 1000 points but holds 12 bytes/);
  assert.throws(() => decodePoints(new Uint8Array(4), [[0, 0, 0], [1, 1, 1]], [], false), /too short/);
  assert.throws(() => decodeVolume(new Uint8Array(8), 1e6, 0, 1, 8), /holds 8 bytes/);
  // a sound frame still reads
  const e = encodePoints(new Float32Array([0, 0, 0, 1, 1, 1]), new Float32Array([1, 0, 0, 0, 1, 0]), [], [[0, 0, 0], [1, 1, 1]], []);
  const d = decodePoints(e.bytes, [[0, 0, 0], [1, 1, 1]], [], true);
  assert.equal(d.count, 2); assert.ok(Math.abs(d.P[3] - 1) < 1e-4);
});

test('cache player: a chunk unpacks to no more than its frames add up to (a gzip bomb is refused)', async () => {
  const { gunzip, CACHE_LIMITS } = await import('../../src/cache/player.js');
  const bomb = gzipSync(Buffer.alloc(8 << 20));   // 8 MB of zeros in a few KB
  assert.ok(bomb.length < 64 << 10);
  await assert.rejects(gunzip(bomb, 1 << 20), /unpacks to more than 1048576 bytes/);
  assert.equal((await gunzip(bomb, 8 << 20)).byteLength, 8 << 20, 'exactly its size is fine');
  assert.ok(CACHE_LIMITS.chunk >= 1 << 20);
});

test("cache player: a manifest's chunk files, counts and dims are checked before anything is fetched or allocated", async () => {
  const { createCachePlayer } = await import('../../src/cache/player.js');
  const asked = [];
  const play = M => { const p = createCachePlayer(null, { load: async f => { asked.push(f); if (f === 'cache.json') return new TextEncoder().encode(JSON.stringify(M)).buffer; throw new Error('no'); }, loop: false }); return p.ready; };
  const points = { format: 'daedala-cache', version: 1, kind: 'points', fps: 30, frames: 1, box: [[0, 0, 0], [1, 1, 1]], maxCount: 10, attributes: [], velocity: true, chunks: [{ file: 'c00000.bin.gz', first: 0, count: 1, bytes: 10 }], frameIndex: [{ chunk: 0, offset: 0, bytes: 98, count: 10, vmax: 0 }] };
  await play(points);   // a sound one plays
  for (const file of ['../../etc/passwd', '/etc/passwd', '..', 'a/b.bin.gz']) await assert.rejects(play({ ...points, chunks: [{ ...points.chunks[0], file }] }), /chunk file/);
  await assert.rejects(play({ ...points, maxCount: 1e12 }), /maxCount/);
  await assert.rejects(play({ ...points, frameIndex: [{ chunk: 3, offset: 0, bytes: 98 }] }), /bad chunk/);
  await assert.rejects(play({ format: 'daedala-cache', version: 1, kind: 'volume', fps: 30, frames: 0, dims: [4096, 4096, 4096], chunks: [], frameIndex: [] }), /dims/);
  assert.deepEqual([...new Set(asked)], ['cache.json'], 'nothing but the manifest was read');
});

// ------------------------------------------------------------------ glTF
// a one-triangle .gltf whose buffer is the given URI
function triangleGltf(file, uri, { count = 3 } = {}) {
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: 'tri', mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: 36, uri }], bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
    accessors: [{ bufferView: 0, componentType: 5126, count, type: 'VEC3' }],
  };
  writeFileSync(file, JSON.stringify(json));
}
const triangleBin = () => Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]).buffer);

test('glTF: external buffers are read only from the model\'s own folder (no .., absolute paths, schemes or links out)', async () => {
  const root = tempDir(), dir = join(root, 'model'), outside = join(root, 'secret.bin');
  mkdirSync(dir); writeFileSync(outside, triangleBin()); writeFileSync(join(dir, 'tri.bin'), triangleBin());
  symlinkSync(outside, join(dir, 'link.bin'));
  const ok = join(dir, 'ok.gltf'); triangleGltf(ok, 'tri.bin');
  const { values } = await inTemp(() => cook(graph('t', g => g.load('m', { file: ok })), { cacheDir: tempDir() }));
  assert.equal(values.get('m').pointCount, 3, 'a buffer beside the model still loads');
  for (const uri of ['../secret.bin', encodeURIComponent('../secret.bin'), outside, `file://${outside}`, 'link.bin']) {
    const f = join(dir, `bad-${Math.random().toString(36).slice(2)}.gltf`); triangleGltf(f, uri);
    const e = await rejectsWith('bad_file', () => inTemp(() => cook(graph('t', g => g.load('m', { file: f })), { cacheDir: tempDir() })));
    assert.match(e.message, /only data: URIs|leads outside its folder/);
  }
});

test("glTF: an accessor's count is checked against its buffer before allocating", async () => {
  const dir = tempDir(); writeFileSync(join(dir, 'tri.bin'), triangleBin());
  for (const count of [1000, 500000000, -1, 1.5]) {
    const f = join(dir, `c${String(count).replace(/\W/g, '_')}.gltf`); triangleGltf(f, 'tri.bin', { count });
    const e = await rejectsWith('bad_file', () => inTemp(() => cook(graph('t', g => g.load('m', { file: f })), { cacheDir: tempDir() })));
    assert.match(e.message, /runs past the end|elements|numbers from its accessors|numbers for its points/);
  }
});

// ------------------------------------------------------------------ graph snapshots
test("snapshots: a graph named '..' or '.' stays inside .daedala/graphs and prunes nothing else", () => {
  for (const n of ['..', '.', '.hidden', '...']) { const s = safeName(n); assert.ok(!s.startsWith('.'), `${n} -> ${s}`); }
  assert.equal(safeName('snap'), 'snap'); assert.equal(safeName('a.b-c_d'), 'a.b-c_d');
  const state = join(tempDir(), '.daedala');
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, 'index.json'), '{"keep":true}'); writeFileSync(join(state, 'outputs.json'), '{}');
  for (const name of ['..', '.']) {
    const g = graph(name, x => { x.box('b', { size: [1, 1, 1] }); });
    snapshotGraph(state, g, new Map([['b', 'a'.repeat(64)]]));
  }
  assert.ok(existsSync(join(state, 'index.json')) && existsSync(join(state, 'outputs.json')), '.daedala/ keeps its files');
  assert.deepEqual(JSON.parse(readFileSync(join(state, 'index.json'), 'utf8')), { keep: true });
  assert.equal(readSnapshot(state, '..').graph, '..', 'and it reads back');
  assert.equal(readSnapshot(state, '..', 'index'), null, 'a version must be hex: --at index reads nothing');
  assert.equal(readSnapshot(state, '..', '../../x'), null);
});

// ------------------------------------------------------------------ expressions
test("expressions: no prototype-chain lookups ('constructor', '__proto__', 'hasOwnProperty' are not functions or names)", async () => {
  await rejectsWith('bad_expression', () => parse('constructor(1)'));
  await rejectsWith('bad_expression', () => parse('toString()'));
  await rejectsWith('bad_expression', () => parse('__proto__(1)'));
  for (const e of ['bbox.constructor', 'bbox.__proto__', 'bbox.hasOwnProperty', 'constructor', 'size.constructor']) {
    await rejectsWith('unknown_name', () => evaluate(parse(e), { bbox: { min: [0, 1, 2] }, size: [1, 2, 3] }));
  }
  assert.equal(evaluate(parse('size["constructor"]'), { size: [1, 2, 3] }), undefined, 'indexing an array takes whole numbers only');
  assert.equal(evaluate(parse('bbox.min.y + size[2] + len(size) > 0'), { bbox: { min: [0, 1, 2] }, size: [1, 2, 3] }), true, 'ordinary names still work');
  const g = Geometry.fromPositions(new Float32Array([0, 1, 2, 3, 4, 5]));
  await rejectsWith('unknown_name', () => compileElement(parse('constructor'), g.points));
  await rejectsWith('unknown_name', () => compileElement(parse('P.constructor'), g.points));
  await rejectsWith('unknown_name', () => compileElement(parse('(P).constructor'), g.points));
  assert.equal(compileElement(parse('P.y'), g.points)(1), 4);
  assert.equal(compileElement(parse('P["constructor"]'), g.points)(0), undefined);
});
