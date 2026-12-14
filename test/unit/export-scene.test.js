// export with parts: named nodes in a hierarchy, materials by name, empties, extras, skins and morph targets. Each file is
// read back three ways: its JSON and buffers parsed here, Daedala's own load, and three.js's GLTFLoader (what a page uses).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { graph, cook } from '../../src/index.js';
import { rejectsWith, tempDir, workInTemp } from './helpers.js';

// (graphs built in code export and load files in temporary folders: from the folder holding them, project/outdir.js)
workInTemp();

// the file's JSON and a reader for its accessors
function readGlb(file) {
  const b = readFileSync(file), jl = b.readUInt32LE(12), json = JSON.parse(b.subarray(20, 20 + jl).toString('utf8'));
  const bin = b.subarray(20 + jl + 8), W = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
  const C = { 5126: Float32Array, 5125: Uint32Array, 5123: Uint16Array, 5121: Uint8Array };
  const acc = k => { const a = json.accessors[k], v = json.bufferViews[a.bufferView], T = C[a.componentType]; return new T(bin.buffer.slice(bin.byteOffset + (v.byteOffset ?? 0), bin.byteOffset + (v.byteOffset ?? 0) + a.count * W[a.type] * T.BYTES_PER_ELEMENT)); };
  const node = name => json.nodes.find(n => n.name === name);
  return { json, acc, node, bytes: b };
}
// three.js's loader, as a page would use it (Node has no fetch for files: parse the bytes)
async function threeLoad(bytes) {
  const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return new Promise((ok, no) => new GLTFLoader().parse(ab, '', ok, no));
}
const close = (a, b, eps = 1e-5) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < eps);

// a little machine: a base block (granite) with an arm (wood, a cord band) that swings about a pin, and two marked places
const machine = ({ params }) => {
  const P = [], polys = [], part = [], mat = [], fin = [];
  const box = (x0, y0, z0, x1, y1, z1, name, m, f = 0) => {
    const b = P.length / 3;
    for (const [x, y, z] of [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]) { P.push(x, y, z); fin.push(f); }
    for (const q of [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [2, 3, 7, 6], [1, 2, 6, 5], [0, 4, 7, 3]]) { polys.push(q.map(i => b + i)); part.push(name); mat.push(typeof m === 'function' ? m(polys.length) : m); }
  };
  box(-0.5, 0, -0.5, 0.5, 1, 0.5, 'base', 'granite');
  // the arm at its rest pose: turned about the pin at (0, 1.2, 0) by params.rest about x
  const c = Math.cos(params.rest), s = Math.sin(params.rest), b0 = P.length / 3;
  box(-0.05, -0.05, -0.6, 0.05, 0.05, 0.4, 'arm', k => (k % 6 === 0 ? 'cord' : 'wood'), 1);
  for (let i = b0; i < P.length / 3; i++) { const y = P[i * 3 + 1], z = P[i * 3 + 2]; P[i * 3 + 1] = 1.2 + y * c - z * s; P[i * 3 + 2] = y * s + z * c; }
  // two loose points: the arm's mouth (on the arm) and a place on the base
  const names = new Array(P.length / 3).fill(''), owner = new Array(P.length / 3).fill('');
  P.push(0, 1.2 + 0.4 * -s, 0.4 * c); names.push('mouth'); owner.push('arm'); fin.push(0);
  P.push(0.3, 1.0, 0.3); names.push('spot'); owner.push(''); fin.push(0);
  return { P, polys, attribs: { fin: { type: 'f32', data: fin }, name: { type: 'str', data: names }, part: { type: 'str', data: owner } }, primAttribs: { part: { type: 'str', data: part }, mat: { type: 'str', data: mat } } };
};

test('export parts: named nodes, a pivot with a rest rotation, materials by name, empties, extras', async () => {
  const dir = tempDir(), file = join(dir, 'machine.glb'), rest = 0.6;
  const { values } = await cook(graph('t', g => {
    const m = g.generate('machine', { params: { rest }, code: machine });
    g.export('out', m, {
      file, parts: 'part', material: 'mat', empties: 'name', attributes: ['fin'],
      materials: { wood: { color: [0.4, 0.3, 0.2], roughness: 0.7, doubleSided: true } },
      nodes: { arm: { parent: 'base', translation: [0, 1.2, 0], rotation: [rest, 0, 0], extras: { hinge: [0, 1.2, 0] } }, spot: { parent: 'base', extras: { note: 'a place' } }, base: { extras: { kind: 'block' } } },
    });
  }), { cacheDir: tempDir() });
  const { json, acc, node, bytes } = readGlb(file), src = values.get('machine');
  // nodes and the hierarchy
  assert.deepEqual(json.scenes[0].nodes.map(k => json.nodes[k].name), ['base']);
  const base = node('base'), arm = node('arm');
  assert.deepEqual(base.children.map(k => json.nodes[k].name).sort(), ['arm', 'spot']);
  assert.deepEqual(arm.children.map(k => json.nodes[k].name), ['mouth'], 'the arm\'s empty is its child (from the point\'s own part)');
  assert.deepEqual(arm.translation, [0, 1.2, 0]);
  assert.ok(close(arm.rotation, [Math.sin(rest / 2), 0, 0, Math.cos(rest / 2)]));
  assert.deepEqual(arm.extras, { hinge: [0, 1.2, 0] }); assert.deepEqual(base.extras, { kind: 'block' });
  // the arm is written level about its pivot: in its own frame it lies along z from -0.6 to 0.4
  const am = json.meshes[arm.mesh], Pa = acc(am.primitives[0].attributes.POSITION);
  let zmin = Infinity, zmax = -Infinity, ymax = -Infinity; for (let i = 0; i < Pa.length; i += 3) { zmin = Math.min(zmin, Pa[i + 2]); zmax = Math.max(zmax, Pa[i + 2]); ymax = Math.max(ymax, Math.abs(Pa[i + 1])); }
  assert.ok(Math.abs(zmin + 0.6) < 1e-5 && Math.abs(zmax - 0.4) < 1e-5 && Math.abs(ymax - 0.05) < 1e-5, `${zmin} ${zmax} ${ymax}`);
  // materials: by name, the arm has two (a primitive each), the factors given
  assert.deepEqual(json.materials.map(m => m.name).sort(), ['cord', 'granite', 'wood']);
  assert.equal(am.primitives.length, 2);
  assert.equal(am.primitives[0].attributes.POSITION, am.primitives[1].attributes.POSITION, 'a part\'s primitives share its vertex table');
  const wood = json.materials.find(m => m.name === 'wood');
  assert.deepEqual(wood.pbrMetallicRoughness.baseColorFactor, [0.4, 0.3, 0.2, 1]); assert.equal(wood.doubleSided, true);
  // a custom attribute is written only where it is not all zero
  assert.ok(am.primitives[0].attributes._FIN !== undefined);
  assert.equal(json.meshes[base.mesh].primitives[0].attributes._FIN, undefined);
  // empties land where their points are
  assert.ok(close(node('mouth').translation, [0, 0, 0.4]), JSON.stringify(node('mouth').translation));
  assert.ok(close(node('spot').translation, [0.3, 1.0, 0.3]));
  // three.js: every name found, the arm at its rest rotation, world positions the same as the graph's
  const gltf = await threeLoad(bytes);
  gltf.scene.updateMatrixWorld(true);
  const names = []; gltf.scene.traverse(o => o.name && names.push(o.name));
  for (const n of ['base', 'arm', 'mouth', 'spot']) assert.ok(names.includes(n), `${n} in ${names}`);
  const armObj = gltf.scene.getObjectByName('arm');
  assert.ok(Math.abs(armObj.rotation.x - rest) < 1e-6);
  assert.equal(gltf.scene.getObjectByName('spot').userData.note, 'a place');
  const { Vector3 } = await import('three');
  const mouth = gltf.scene.getObjectByName('mouth').getWorldPosition(new Vector3()), sp = src.P, mi = src.pointCount - 2;
  assert.ok(close(mouth.toArray(), [sp[mi * 3], sp[mi * 3 + 1], sp[mi * 3 + 2]]), mouth.toArray().join(','));
  // and Daedala's own load puts every triangle back where it was
  const { values: v2 } = await cook(graph('t2', g => { g.load('back', { file }); }), { cacheDir: tempDir() });
  const back = v2.get('back'), want = [...src.P].slice(0, (src.pointCount - 2) * 3);
  const key = (P, i) => [0, 1, 2].map(c => Math.round(P[i * 3 + c] * 1e4)).join(',');
  const have = new Set(); for (let i = 0; i < back.pointCount; i++) have.add(key(back.P, i));
  for (let i = 0; i < want.length / 3; i++) assert.ok(have.has(key(want, i)), `point ${i} of the graph is in the loaded file`);
});

test('export parts: a skin (bones, joints, weights scaled to sum to 1, inverse bind matrices) and a morph target', async () => {
  const dir = tempDir(), file = join(dir, 'worm.glb');
  // a strip along z from 0 to 2, bent by three bones; weights given unnormalised; a morph that lifts its far end
  await cook(graph('t', g => {
    const strip = g.generate('strip', { code: () => {
      const P = [], polys = [], joints = [], weights = [], lift = [];
      for (let k = 0; k <= 8; k++) {
        const z = k / 4; for (const x of [-0.1, 0.1]) { P.push(x, 0, z); const t = z; const w0 = Math.max(0, 1 - t), w1 = Math.max(0, 1 - Math.abs(t - 1)), w2 = Math.max(0, t - 1); joints.push(0, 1, 2, 0); weights.push(w0 * 3, w1 * 3, w2 * 3, 0); lift.push(0, 0.5 * Math.max(0, z - 1), 0); }
        if (k) polys.push([(k - 1) * 2, (k - 1) * 2 + 1, k * 2 + 1, k * 2]);
      }
      return { P, polys, attribs: { joints: { type: 'f32x4', data: joints }, weights: { type: 'f32x4', data: weights }, lift: { type: 'f32x3', data: lift }, N: { type: 'f32x3', data: P.map((_, i) => (i % 3 === 1 ? 1 : 0)) } }, primAttribs: { part: { type: 'str', data: polys.map(() => 'worm') } } };
    } });
    g.export('out', strip, { file, parts: 'part', morphs: { lift: 'lift' }, nodes: { worm: { extras: { rig: JSON.stringify({ segs: 3 }) } } },
      skin: { skeleton: [{ name: 'root', head: [0, 0, 0] }, { name: 'mid', parent: 'root', head: [0, 0, 1] }, { name: 'tip', parent: 'mid', head: [0, 0, 2] }] } });
  }), { cacheDir: tempDir() });
  const { json, acc, node, bytes } = readGlb(file);
  const worm = node('worm'), skin = json.skins[worm.skin], prim = json.meshes[worm.mesh].primitives[0];
  assert.deepEqual(skin.joints.map(k => json.nodes[k].name), ['root', 'mid', 'tip']);
  assert.deepEqual(node('mid').translation, [0, 0, 1], 'bones placed relative to their parents');
  assert.deepEqual(node('root').children.map(k => json.nodes[k].name), ['mid']);
  const W = acc(prim.attributes.WEIGHTS_0), Jn = acc(prim.attributes.JOINTS_0), ibm = acc(skin.inverseBindMatrices);
  for (let i = 0; i < W.length; i += 4) assert.ok(Math.abs(W[i] + W[i + 1] + W[i + 2] + W[i + 3] - 1) < 1e-6, `weights of point ${i / 4} sum to 1`);
  assert.ok(Jn.every(j => j < 3));
  assert.ok(close([...ibm.subarray(16 + 12, 16 + 15)], [0, 0, -1]), 'the inverse bind matrix of mid moves its head to the origin');
  assert.deepEqual(json.meshes[worm.mesh].extras.targetNames, ['lift']);
  const T = acc(prim.targets[0].POSITION); assert.ok(Math.abs(T[T.length - 2] - 0.5) < 1e-6, 'the far end lifts by 0.5');
  assert.ok(prim.targets[0].NORMAL !== undefined, 'with normals: how they change');
  assert.equal(prim.attributes._LIFT, undefined, 'a morph attribute is not also a custom attribute');
  // three.js: a SkinnedMesh with its bones and its rig notes; at rest, skinning puts every vertex where it was
  const gltf = await threeLoad(bytes);
  let mesh = null; gltf.scene.traverse(o => { if (o.isSkinnedMesh && !mesh) mesh = o; });
  assert.ok(mesh, 'a skinned mesh');
  assert.deepEqual(JSON.parse(mesh.userData.rig), { segs: 3 });
  assert.deepEqual(mesh.skeleton.bones.map(b => b.name), ['root', 'mid', 'tip']);
  assert.equal(mesh.morphTargetDictionary.lift, 0);
  gltf.scene.updateMatrixWorld(true); mesh.skeleton.update();
  const { Vector3 } = await import('three'), v = new Vector3(), pos = mesh.geometry.attributes.position;
  for (let i = 0; i < pos.count; i++) { v.fromBufferAttribute(pos, i); const a = v.toArray(); mesh.applyBoneTransform(i, v); assert.ok(close(v.toArray(), a, 1e-5), `vertex ${i} at rest`); }
  // and a bone that turns takes its vertices with it: mid turned 90 degrees about x lifts the far end (on tip, its child) to y = 1
  mesh.skeleton.bones[1].rotation.x = -Math.PI / 2; gltf.scene.updateMatrixWorld(true); mesh.skeleton.update();
  let far = 0; for (let i = 0; i < pos.count; i++) if (pos.getZ(i) > pos.getZ(far)) far = i;
  v.fromBufferAttribute(pos, far); const x0 = v.x; mesh.applyBoneTransform(far, v);
  assert.ok(close(v.toArray(), [x0, 1, 1], 1e-5), `the far end at ${v.toArray()}`);
});

test('export parts: mistakes are loud (no such part attribute, a parent that is not there, a skinned point without weight)', async () => {
  const dir = tempDir();
  const box = g => g.generate('b', { code: () => ({ P: [0, 0, 0, 1, 0, 0, 0, 1, 0], polys: [[0, 1, 2]], primAttribs: { part: { type: 'str', data: ['tri'] } }, attribs: { joints: { type: 'f32x4', data: Array(12).fill(0) }, weights: { type: 'f32x4', data: [1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0] } } }) });
  await rejectsWith('missing_attribute', () => cook(graph('a', g => { g.export('o', box(g), { file: join(dir, 'a.glb'), parts: 'piece' }); }), { cacheDir: tempDir() }));
  await rejectsWith('unknown_parent', () => cook(graph('b', g => { g.export('o', box(g), { file: join(dir, 'b.glb'), parts: 'part', nodes: { tri: { parent: 'nowhere' } } }); }), { cacheDir: tempDir() }));
  await rejectsWith('bad_weights', () => cook(graph('c', g => { g.export('o', box(g), { file: join(dir, 'c.glb'), parts: 'part', skin: { skeleton: [{ name: 'b0', head: [0, 0, 0] }] } }); }), { cacheDir: tempDir() }));
});

test('export: several inputs go into one file, their detail.gltf nodes merged', async () => {
  const dir = tempDir(), file = join(dir, 'two.glb');
  const tri = (name, x, extra) => ({ params }) => ({ P: [params.x, 0, 0, params.x + 1, 0, 0, params.x, 1, 0], polys: [[0, 1, 2]], primAttribs: { part: { type: 'str', data: [params.name] } } });
  await cook(graph('t', g => {
    const a = g.generate('a', { params: { x: 0, name: 'left' }, code: tri() });
    const b = g.generate('b', { params: { x: 3, name: 'right' }, code: tri() });
    const an = g.wrangle('a_notes', a, { reads: [], writes: {}, code: ({ detail }) => { detail.gltf = { nodes: { left: { extras: { side: 'L' } } } }; } });
    const bn = g.wrangle('b_notes', b, { reads: [], writes: {}, code: ({ detail }) => { detail.gltf = { nodes: { right: { extras: { side: 'R' } } } }; } });
    g.export('out', [an, bn], { file, parts: 'part' });
  }), { cacheDir: tempDir() });
  const { node } = readGlb(file);
  assert.equal(node('left').extras.side, 'L'); assert.equal(node('right').extras.side, 'R');
});

test('generate: str attributes on points and polygons (names), checked for length and type', async () => {
  const { values } = await cook(graph('t', g => { g.generate('named', { code: () => ({ P: [0, 0, 0, 1, 0, 0, 0, 1, 0], polys: [[0, 1, 2]], attribs: { tag: { type: 'str', data: ['a', 'b', ''] } }, primAttribs: { part: { type: 'str', data: ['lid'] }, id: { type: 'i32', data: [7] } } }) }); }), { cacheDir: tempDir() });
  const g = values.get('named');
  assert.deepEqual(g.points.data('tag'), ['a', 'b', '']); assert.deepEqual(g.prims.data('part'), ['lid']); assert.equal(g.prims.data('id')[0], 7);
  await rejectsWith('attribute_length', () => cook(graph('u', g => { g.generate('bad', { code: () => ({ P: [0, 0, 0, 1, 0, 0, 0, 1, 0], polys: [[0, 1, 2]], primAttribs: { part: { type: 'str', data: ['a', 'b'] } } }) }); }), { cacheDir: tempDir() }));
  await rejectsWith('attribute_type', () => cook(graph('v', g => { g.generate('bad', { code: () => ({ P: [0, 0, 0], attribs: { tag: { type: 'str', data: [3] } } }) }); }), { cacheDir: tempDir() }));
});

test('export morphs: the normals\' change is the turned shape\'s own normals less the first (a square turned a quarter turn: +y to +z)', async () => {
  const dir = tempDir(), file = join(dir, 'flap.glb');
  // a square in the xz plane facing up; the morph stands it up in the xy plane facing +z (z -> y)
  await cook(graph('t', g => { g.export('o', g.generate('flap', { code: () => {
    const P = [0, 0, 0, 1, 0, 0, 1, 0, -1, 0, 0, -1], up = [], N = [];
    for (let i = 0; i < 4; i++) { const z = P[i * 3 + 2]; up.push(0, -z, -z); N.push(0, 1, 0); }
    return { P, polys: [[0, 1, 2, 3]], attribs: { N: { type: 'f32x3', data: N }, stand: { type: 'f32x3', data: up } }, primAttribs: { part: { type: 'str', data: ['flap'] } } };
  } }), { file, parts: 'part', morphs: { stand: 'stand' } }); }), { cacheDir: tempDir() });
  const { json, acc } = readGlb(file), prim = json.meshes[0].primitives[0], dn = acc(prim.targets[0].NORMAL);
  for (let i = 0; i < 4; i++) assert.ok(close([...dn.subarray(i * 3, i * 3 + 3)], [0, -1, 1], 1e-6), `point ${i}: ${[...dn.subarray(i * 3, i * 3 + 3)]}`);
});
