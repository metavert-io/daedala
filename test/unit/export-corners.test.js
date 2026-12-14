// export: per-corner attributes. Bevel and remesh write their normals per corner (vertex N); glTF stores attributes per point.
// The file must carry each corner's own normal exactly (sharp across a chamfer, smooth inside a round bevel), splitting a
// point only where its corners disagree:
// - a chamfered cube: every corner of every face has its own normal (24 points become 6 x 4 + 12 x 4 + 8 x 3 = 96), each
//   the bevel's vertex N; a round bevel shares normals inside its strips, so the file has exactly as many points as there
//   are distinct (point, normal) pairs, fewer than corners;
// - a smooth remeshed sphere is not split at all;
// - parts and materials give the same points; a vertex uv goes out per corner and wins over a point uv of the same name;
// - load reads it back: the same triangles and normals, and weld closes it again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runOp, box, sphere, areaVolume } from './shapes.js';
import { tempDir, workInTemp } from './helpers.js';

// (graphs built in code export and load files in temporary folders: from the folder holding them, project/outdir.js)
workInTemp();

// a .glb read back: every mesh primitive's attributes as typed arrays and its indices
function readGlb(file) {
  const b = readFileSync(file), jn = b.readUInt32LE(12), json = JSON.parse(b.subarray(20, 20 + jn).toString('utf8'));
  const binAt = 20 + jn + 8, W = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }, C = { 5126: Float32Array, 5125: Uint32Array, 5123: Uint16Array };
  const acc = k => { const a = json.accessors[k], v = json.bufferViews[a.bufferView], T = C[a.componentType], n = a.count * W[a.type]; return T.from(new T(b.buffer.slice(b.byteOffset + binAt + v.byteOffset, b.byteOffset + binAt + v.byteOffset + n * T.BYTES_PER_ELEMENT))); };
  return { json, prims: json.meshes.flatMap(m => m.primitives.map(p => ({ attrs: Object.fromEntries(Object.entries(p.attributes).map(([k, i]) => [k, acc(i)])), indices: acc(p.indices), mode: p.mode }))) };
}
// the corners in the order export triangulates them (each polygon as a fan from its first corner)
function fanCorners(g) {
  const out = [];
  for (let p = 0; p < g.primCount; p++) { const a = g.primStart[p], e = g.primStart[p + 1]; for (let k = a + 1; k + 1 < e; k++) out.push(a, k, k + 1); }
  return out;
}
// distinct (point, value) pairs over the corners, within tol
function distinctPairs(g, name, tol = 1e-6) {
  const d = g.verts.data(name), s = g.verts.get(name).size, by = new Map(); let n = 0;
  for (let v = 0; v < g.vertCount; v++) {
    const p = g.vertPoint[v], list = by.get(p) ?? []; by.set(p, list);
    if (!list.some(w => { for (let c = 0; c < s; c++) if (Math.abs(d[v * s + c] - d[w * s + c]) > tol) return false; return true; })) { list.push(v); n++; }
  }
  return n;
}
// every triangle corner in the file has the position and the normal of the source corner it came from
function checkCorners(g, prim, what) {
  const corners = fanCorners(g), N = g.verts.data('N'), P = g.P, fP = prim.attrs.POSITION, fN = prim.attrs.NORMAL;
  assert.equal(prim.indices.length, corners.length, `${what}: triangles`);
  let worstN = 0, worstP = 0;
  corners.forEach((v, t) => {
    const i = prim.indices[t], p = g.vertPoint[v], l = Math.hypot(N[v * 3], N[v * 3 + 1], N[v * 3 + 2]);
    for (let c = 0; c < 3; c++) { worstN = Math.max(worstN, Math.abs(fN[i * 3 + c] - N[v * 3 + c] / l)); worstP = Math.max(worstP, Math.abs(fP[i * 3 + c] - P[p * 3 + c])); }
  });
  assert.ok(worstN < 1e-6, `${what}: a corner's normal differs from the bevel's by ${worstN}`);
  assert.ok(worstP < 1e-6, `${what}: a corner's position differs by ${worstP}`);
}

test('export: a chamfered cube keeps every corner\'s own normal (96 points: no corner shares one)', async () => {
  const dir = tempDir(), file = join(dir, 'chamfer.glb');
  const bev = await runOp('bevel', [box(1, 1, 1)], { width: 0.1, segments: 1 });
  assert.ok(bev.verts.has('N') && !bev.points.has('N'), 'bevel writes corner normals');
  const out = await runOp('export', [bev], { file });
  const f = readGlb(file), prim = f.prims[0];
  checkCorners(bev, prim, 'chamfer');
  assert.equal(prim.attrs.POSITION.length / 3, 96, '6 x 4 + 12 x 4 + 8 x 3 corners, each with a normal of its own');
  assert.deepEqual(out.detail.export.corners, { vertexAttributes: ['N'], points: 24, written: 96 });
  assert.equal(out.pointCount, 24, 'the input passes through unsplit');
});

test('export: a round bevel splits only where normals differ (as many points as distinct point-normal pairs)', async () => {
  const dir = tempDir();
  // all twelve edges rounded: a rounded box is smooth everywhere (its strips meet the faces tangentially), so nothing splits
  const all = await runOp('bevel', [box(1, 1, 1)], { width: 0.1, segments: 4 });
  const ra = await runOp('export', [all], { file: join(dir, 'all.glb') });
  checkCorners(all, readGlb(join(dir, 'all.glb')).prims[0], 'rounded box');
  assert.equal(ra.detail.export.corners.written, all.pointCount, 'a rounded box: no point split');
  // only the four upright edges rounded: the top and bottom rims are sharp (split), the round strips smooth (not split)
  const bev = await runOp('bevel', [box(1, 1, 1, 2)], { width: 0.1, segments: 4, edges: 'angle > 30 && abs(abs(P.x) - 0.5) < 0.01 && abs(abs(P.z) - 0.5) < 0.01' });
  await runOp('export', [bev], { file: join(dir, 'round.glb') });
  const prim = readGlb(join(dir, 'round.glb')).prims[0], written = prim.attrs.POSITION.length / 3, want = distinctPairs(bev, 'N');
  checkCorners(bev, prim, 'round sides');
  assert.equal(written, want, 'minimal: one point per distinct normal at each point');
  assert.ok(written > bev.pointCount, `split along the sharp rims (${written} points for ${bev.pointCount})`);
  assert.ok(written < bev.vertCount, `normals shared inside the round strips (${written} points for ${bev.vertCount} corners)`);
  // a point off the top and bottom faces (inside a strip, on the sides) is never split
  const P = bev.P; let inner = 0, innerSplit = 0; const first = new Map(), N = bev.verts.data('N'), counted = new Set();
  for (let v = 0; v < bev.vertCount; v++) {
    const p = bev.vertPoint[v]; if (Math.abs(Math.abs(P[p * 3 + 1]) - 0.5) < 1e-6) continue;
    const k = first.get(p); if (k === undefined) { first.set(p, v); inner++; continue; }
    if (Math.hypot(N[v * 3] - N[k * 3], N[v * 3 + 1] - N[k * 3 + 1], N[v * 3 + 2] - N[k * 3 + 2]) > 1e-6 && !counted.has(p)) { counted.add(p); innerSplit++; }
  }
  assert.ok(inner > 0); assert.equal(innerSplit, 0, 'no point off the rims is split');
});

test('export: a smooth remeshed sphere is not split; parts and materials give the same points', async () => {
  const dir = tempDir();
  const ball = await runOp('remesh', [sphere(1, 3)], { measure: false });
  assert.ok(ball.verts.has('N'));
  const a = await runOp('export', [ball], { file: join(dir, 'ball.glb') });
  assert.equal(readGlb(join(dir, 'ball.glb')).prims[0].attrs.POSITION.length / 3, ball.pointCount, 'smooth: one point each');
  assert.equal(a.detail.export.corners.written, ball.pointCount);
  // the chamfered cube as parts with two materials (top faces brass, the rest steel)
  const bev = await runOp('bevel', [box(1, 1, 1)], { width: 0.1, segments: 1 }), P = bev.P;
  const part = [], mat = [];
  for (let p = 0; p < bev.primCount; p++) { let y = 0; const s = bev.primStart[p], e = bev.primStart[p + 1]; for (let v = s; v < e; v++) y += P[bev.vertPoint[v] * 3 + 1]; part.push('cube'); mat.push(y / (e - s) > 0.3 ? 'brass' : 'steel'); }
  bev.prims.set('part', 'str', 1, part); bev.prims.set('mat', 'str', 1, mat);
  await runOp('export', [bev], { file: join(dir, 'parts.glb'), parts: 'part', material: 'mat' });
  const f = readGlb(join(dir, 'parts.glb'));
  assert.equal(f.json.materials.length, 2);
  assert.equal(f.prims[0].attrs.POSITION.length / 3, 96, 'parts mode splits the same way');
  // every corner's normal matches, whichever material's primitive holds it
  const N = bev.verts.data('N'), set = new Set();
  for (let v = 0; v < bev.vertCount; v++) { const p = bev.vertPoint[v]; set.add([P[p * 3], P[p * 3 + 1], P[p * 3 + 2], N[v * 3], N[v * 3 + 1], N[v * 3 + 2]].map(x => x.toFixed(5)).join()); }
  for (const pr of f.prims) for (const i of pr.indices) assert.ok(set.has([...pr.attrs.POSITION.subarray(i * 3, i * 3 + 3), ...pr.attrs.NORMAL.subarray(i * 3, i * 3 + 3)].map(x => x.toFixed(5)).join()), 'a corner in the file is one of the bevel\'s corners');
});

test('export: a vertex uv goes out per corner and wins over a point uv of the same name', async () => {
  const dir = tempDir(), file = join(dir, 'uv.glb');
  const g = await runOp('uv', [box(1, 2, 3)], { output: 'vertex', padding: 2 });
  g.points.set('uv', 'f32', 2, new Float32Array(g.pointCount * 2).fill(7));   // a stale point uv that must lose
  const out = await runOp('export', [g], { file });
  const prim = readGlb(file).prims[0], corners = fanCorners(g), U = g.verts.data('uv');
  corners.forEach((v, t) => { const i = prim.indices[t]; for (let c = 0; c < 2; c++) assert.ok(Math.abs(prim.attrs.TEXCOORD_0[i * 2 + c] - U[v * 2 + c]) < 1e-6); });
  assert.equal(prim.attrs.POSITION.length / 3, 24, 'a box\'s six charts: each corner point split three ways');
  assert.equal(out.detail.export.corners.written, 24);
});

test('export then load: the chamfered cube comes back with its normals, and weld closes it again', async () => {
  const dir = tempDir(), file = join(dir, 'chamfer.glb');
  const bev = await runOp('bevel', [box(1, 1, 1)], { width: 0.1, segments: 1 });
  await runOp('export', [bev], { file });
  const back = await runOp('load', [], { file }), welded = await runOp('load', [], { file, weld: true });
  assert.equal(back.pointCount, 96); assert.ok(back.points.has('N'));
  // each loaded triangle is flat-shaded exactly: its three normals equal its face normal
  const P = back.P, N = back.points.data('N');
  for (let p = 0; p < back.primCount; p++) {
    const [a, b, c] = [0, 1, 2].map(k => back.vertPoint[back.primStart[p] + k]);
    const u = [0, 1, 2].map(k => P[b * 3 + k] - P[a * 3 + k]), w = [0, 1, 2].map(k => P[c * 3 + k] - P[a * 3 + k]);
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...n);
    for (const q of [a, b, c]) for (let k = 0; k < 3; k++) assert.ok(Math.abs(N[q * 3 + k] - n[k] / l) < 1e-5, 'a chamfer is flat: every corner has its face\'s normal');
  }
  assert.equal(welded.pointCount, 24);
  const L = 1, w = 0.1, V = L ** 3 - 6 * w * w * (L - 2 * w) - 20 / 3 * w ** 3;
  assert.ok(Math.abs(areaVolume(welded).volume - V) < 1e-5, 'welded back: the chamfered volume');
});
