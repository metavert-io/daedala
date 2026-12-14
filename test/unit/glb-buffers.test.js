// Export, merge and transform with corner normals and many attributes:
//   - a part with no normals merged (or exported together) with a bevelled one keeps real normals, not zeros;
//   - transform turns per-corner normals (vertex N) with the geometry, as it does point normals;
//   - export packs custom float attributes into one interleaved buffer view when a primitive would otherwise need more
//     than WebGPU's 8 vertex buffers, with the same values read back, and says how many buffers it needs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runOp, box } from './shapes.js';
import { tempDir, workInTemp } from './helpers.js';

// (graphs built in code export and load files in temporary folders: from the folder holding them, project/outdir.js)
workInTemp();

function readGlb(file) {
  const b = readFileSync(file), jn = b.readUInt32LE(12), json = JSON.parse(b.subarray(20, 20 + jn).toString('utf8'));
  const binAt = 20 + jn + 8, W = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
  // an accessor's values, interleaved or not (byteStride)
  const acc = k => {
    const a = json.accessors[k], v = json.bufferViews[a.bufferView], w = W[a.type], stride = (v.byteStride ?? w * 4) / 4;
    const f = new Float32Array(b.buffer.slice(b.byteOffset + binAt + v.byteOffset, b.byteOffset + binAt + v.byteOffset + v.byteLength)), off = (a.byteOffset ?? 0) / 4, out = new Float32Array(a.count * w);
    for (let i = 0; i < a.count; i++) for (let c = 0; c < w; c++) out[i * w + c] = f[i * stride + off + c];
    return out;
  };
  return { json, prims: json.meshes.flatMap(m => m.primitives.map(p => ({ attrs: Object.fromEntries(Object.entries(p.attributes).map(([k, i]) => [k, acc(i)])), raw: p.attributes }))) };
}
const zeroRows = (d, n = d.length / 3) => { let z = 0; for (let i = 0; i < n; i++) if (Math.hypot(d[i * 3], d[i * 3 + 1], d[i * 3 + 2]) < 0.5) z++; return z; };

test('merge: a part with no normals keeps real ones next to a bevelled part', async () => {
  const bev = await runOp('bevel', [box(1, 1, 1)], { width: 0.1, segments: 2 });
  const plain = box(1, 1, 1, 1, [3, 0, 0]);
  assert.ok(bev.verts.has('N') && !plain.verts.has('N') && !plain.points.has('N'));
  const m = await runOp('merge', [bev, plain], {});
  assert.equal(zeroRows(m.verts.data('N')), 0, 'no zero corner normal');
  if (m.points.has('N')) assert.equal(zeroRows(m.points.data('N')), 0, 'no zero point normal');
  // the plain box's corners: its point normals (here the box's own smooth normals), each unit length
  const N = m.verts.data('N'), v0 = bev.vertCount;
  for (let v = v0; v < m.vertCount; v++) assert.ok(Math.abs(Math.hypot(N[v * 3], N[v * 3 + 1], N[v * 3 + 2]) - 1) < 1e-5);
});

test('export: a plain part written with a bevelled one has normals (not zeros)', async () => {
  const dir = tempDir('glbbuf');
  const bev = await runOp('bevel', [box(1, 1, 1)], { width: 0.1, segments: 2 });
  const plain = box(1, 1, 1, 1, [3, 0, 0]);
  const file = join(dir, 'two.glb');
  await runOp('export', [bev, plain], { file });
  const { prims } = readGlb(file);
  for (const p of prims) assert.equal(zeroRows(p.attrs.NORMAL), 0, 'every written normal is a real one');
});

test('transform turns corner normals with the geometry', async () => {
  const bev = await runOp('bevel', [box(1, 0.5, 2)], { width: 0.1, segments: 3 });
  const turned = await runOp('transform', [bev], { rotate: [0, 90, 30], translate: [1, 2, 3] });
  // the corner normals must agree with those of the turned geometry bevelled afresh: compare by the faces' own normals
  const N = turned.verts.data('N'), P = turned.P;
  let worst = 0;
  for (let p = 0; p < turned.primCount; p++) {
    if (turned.prims.data('bevel')[p] !== 0) continue;   // flat original faces: corner normal = face normal
    const a = turned.primStart[p], i = turned.vertPoint[a] * 3, j = turned.vertPoint[a + 1] * 3, k = turned.vertPoint[a + 2] * 3;
    const u = [P[j] - P[i], P[j + 1] - P[i + 1], P[j + 2] - P[i + 2]], w = [P[k] - P[i], P[k + 1] - P[i + 1], P[k + 2] - P[i + 2]];
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...n);
    worst = Math.max(worst, 1 - (n[0] * N[a * 3] + n[1] * N[a * 3 + 1] + n[2] * N[a * 3 + 2]) / l);
  }
  assert.ok(worst < 1e-5, `flat faces' corner normals follow the turn (worst 1 - cos ${worst})`);
});

test('export: more than 8 vertex buffers become one interleaved buffer of custom attributes', async () => {
  const dir = tempDir('glbbuf');
  const g = box(1, 1, 1, 2);
  const names = ['ao', 'ga', 'gb', 'gc', 'seed', 'fa', 'fb', 'cut', 'marks'], sizes = [1, 3, 3, 3, 1, 3, 3, 1, 4];
  names.forEach((nm, j) => { const d = new Float32Array(g.pointCount * sizes[j]); for (let i = 0; i < d.length; i++) d[i] = Math.sin(i * 0.37 + j); g.points.set(nm, 'f32', sizes[j], d); });
  g.points.set('uv', 'f32', 2, new Float32Array(g.pointCount * 2).map((_, i) => (i % 7) / 7));
  const auto = await runOp('export', [g], { file: join(dir, 'auto.glb') }), never = await runOp('export', [g], { file: join(dir, 'never.glb'), interleave: 'never' });
  assert.ok(never.detail.export.vertexBuffers > 8, `as separate buffers: ${never.detail.export.vertexBuffers}`);
  assert.ok(auto.detail.export.vertexBuffers <= 8, `interleaved: ${auto.detail.export.vertexBuffers}`);
  assert.equal(auto.detail.export.interleaved, 1);
  const A = readGlb(join(dir, 'auto.glb')), B = readGlb(join(dir, 'never.glb'));
  const views = new Set(names.map(n => A.json.accessors[A.prims[0].raw[`_${n.toUpperCase()}`]].bufferView));
  assert.equal(views.size, 1, 'the custom attributes share one buffer view');
  assert.ok(A.json.bufferViews[[...views][0]].byteStride === sizes.reduce((a, b) => a + b, 0) * 4);
  for (const n of names) assert.deepEqual([...A.prims[0].attrs[`_${n.toUpperCase()}`]], [...B.prims[0].attrs[`_${n.toUpperCase()}`]], `${n} reads back the same`);
  // under the limit nothing changes
  const few = box(1, 1, 1); few.points.set('ao', 'f32', 1, new Float32Array(few.pointCount).fill(0.5));
  const f = await runOp('export', [few], { file: join(dir, 'few.glb') });
  assert.equal(f.detail.export.interleaved, 0);
});
