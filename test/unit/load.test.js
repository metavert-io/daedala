// load: glTF meshes in, placed by their nodes, as parts; the file's bytes are in the cache key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { graph, cook } from '../../src/index.js';
import { rejectsWith, tempDir, workInTemp } from './helpers.js';

// (graphs built in code export and load files in temporary folders: from the folder holding them, project/outdir.js)
workInTemp();

// a unit cube (24 corners: split at its edges, as exporters do) as a .glb with two nodes: one moved up 2, one scaled -1 in x
function cubeGlb(file, { second = true } = {}) {
  const P = [], N = [], I = [];
  const faces = [[0, 1], [0, -1], [1, 1], [1, -1], [2, 1], [2, -1]];
  for (const [ax, sg] of faces) {
    const u = (ax + 1) % 3, v = (ax + 2) % 3, base = P.length / 3;
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { const p = [0, 0, 0]; p[ax] = sg * 0.5; p[u] = a * 0.5 * sg; p[v] = b * 0.5; P.push(...p); const n = [0, 0, 0]; n[ax] = sg; N.push(...n); }
    I.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const pos = Buffer.from(new Float32Array(P).buffer), nrm = Buffer.from(new Float32Array(N).buffer), idx = Buffer.from(new Uint16Array(I).buffer);
  const bin = Buffer.concat([pos, nrm, idx, Buffer.alloc((4 - (idx.length % 4)) % 4)]);
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: second ? [0, 1] : [0] }],
    nodes: [{ name: 'block_a', mesh: 0, translation: [0, 2, 0] }, { name: 'block_b', mesh: 0, scale: [-1, 1, 1], translation: [3, 0, 0] }],
    meshes: [{ name: 'cube', primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2 }] }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: pos.length }, { buffer: 0, byteOffset: pos.length, byteLength: nrm.length }, { buffer: 0, byteOffset: pos.length + nrm.length, byteLength: idx.length }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 24, type: 'VEC3', min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] }, { bufferView: 1, componentType: 5126, count: 24, type: 'VEC3' }, { bufferView: 2, componentType: 5123, count: 36, type: 'SCALAR' }],
  };
  let js = Buffer.from(JSON.stringify(json)); js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 0x20)]);
  const head = Buffer.alloc(12), c0 = Buffer.alloc(8), c1 = Buffer.alloc(8);
  head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + js.length + 8 + bin.length, 8);
  c0.writeUInt32LE(js.length, 0); c0.writeUInt32LE(0x4e4f534a, 4); c1.writeUInt32LE(bin.length, 0); c1.writeUInt32LE(0x004e4942, 4);
  writeFileSync(file, Buffer.concat([head, c0, js, c1, bin]));
}

test('load reads a .glb: nodes placed, parts numbered, normals turned, mirrored nodes kept outward', async () => {
  const dir = tempDir(), file = join(dir, 'cubes.glb'); cubeGlb(file);
  const { values } = await cook(graph('t', g => g.load('cubes', { file })), { cacheDir: tempDir() });
  const c = values.get('cubes');
  assert.equal(c.pointCount, 48); assert.equal(c.primCount, 24);
  assert.deepEqual(c.detail.load.parts.map(p => p.name), ['block_a', 'block_b']);
  const part = c.prims.data('part'), P = c.P, N = c.points.data('N');
  assert.equal(part.filter(x => x === 0).length, 12);
  let ymin = Infinity; for (let i = 0; i < 24; i++) ymin = Math.min(ymin, P[i * 3 + 1]);
  assert.equal(ymin, 1.5, 'block_a moved up by 2');
  // every triangle of the mirrored block still faces outward (its normal agrees with its winding)
  for (let t = 12; t < 24; t++) {
    const [a, b, d] = Array.from(c.vertPoint.subarray(c.primStart[t], c.primStart[t + 1])), u = [0, 1, 2].map(q => P[b * 3 + q] - P[a * 3 + q]), v = [0, 1, 2].map(q => P[d * 3 + q] - P[a * 3 + q]);
    const f = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], cx = [0, 1, 2].map(q => (P[a * 3 + q] + P[b * 3 + q] + P[d * 3 + q]) / 3 - [3, 0, 0][q]);
    assert.ok(f[0] * cx[0] + f[1] * cx[1] + f[2] * cx[2] > 0, `triangle ${t} of the mirrored block faces inward`);
    assert.ok(f[0] * N[a * 3] + f[1] * N[a * 3 + 1] + f[2] * N[a * 3 + 2] > 0, `triangle ${t}: normal and winding disagree`);
  }
});

test('load: weld closes each part; parts filters by name; the cache notices a changed file', async () => {
  const dir = tempDir(), file = join(dir, 'cubes.glb'), cacheDir = tempDir(); cubeGlb(file);
  const g = () => graph('t', g => { g.load('welded', { file, weld: true }); g.load('only_b', { file, parts: '_B' }); });
  let { values } = await cook(g(), { cacheDir });
  const w = values.get('welded');
  assert.equal(w.pointCount, 16, 'eight corners a cube'); assert.equal(w.primCount, 24);
  assert.equal(values.get('only_b').primCount, 12);
  cubeGlb(file, { second: false });   // the file changes: the same node must read it again
  ({ values } = await cook(g(), { cacheDir, targets: ['welded'] }));
  assert.equal(values.get('welded').pointCount, 8);
  await rejectsWith('file_not_found', () => cook(graph('t', g => g.load('nope', { file: join(dir, 'missing.glb') })), { cacheDir }));
});
