// fur: strands sampled over any skinned mesh by area and density (a ball with a groom field: as many strands as asked,
// more where denser, lying along the skin, gathered into locks no wider than a lock, the bones of the nearest corner,
// strands placed by hand after the rest); the GPU strands' mesh built (one draw, a level of detail by count).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBody } from '../../src/solvers/body.js';
import { furRoots } from '../../src/geo/fur.js';

const ball = () => {
  const B = buildBody({ parts: [{ bone: 2, kind: 'ellipsoid', c: [0, 0, 0], radii: [0.1, 0.1, 0.1] }], cell: 0.01, blend: 0.01 });
  return { positions: B.positions, normals: B.normals, indices: B.indices, skinIndex: B.skinIndex, skinWeight: B.skinWeight };
};

test('furRoots: by area and density, along the skin, in locks, with the strands placed by hand', () => {
  const pc = ball();
  // a field: hair four times as dense on the top half, combed toward +x, a centimetre long
  const groom = (p, n) => ({ dir: [1, 0, 0], length: 0.01, lift: 0.3, density: p[1] > 0 ? 4 : 1 });
  const F = furRoots([pc], { count: 8000, seed: 2, groom, color: () => [0.4, 0.2, 0.1], extra: [{ p: [0, 0.1, 0], n: [0, 1, 0], d: [1, 0, 0], length: 0.05, root: [0, 0, 0], bones: [2], kind: 1 }] });
  assert.equal(F.hair, 8000); assert.equal(F.count, 8001);
  let top = 0, along = 0, clump = 0;
  for (let i = 0; i < F.hair; i++) {
    if (F.root[i * 4 + 1] > 0) top++;
    const n = [F.normal[i * 4], F.normal[i * 4 + 1], F.normal[i * 4 + 2]], d = [F.dir[i * 4], F.dir[i * 4 + 1], F.dir[i * 4 + 2]];
    along = Math.max(along, Math.abs(n[0] * d[0] + n[1] * d[1] + n[2] * d[2]));
    clump = Math.max(clump, Math.hypot(F.clump[i * 4], F.clump[i * 4 + 1], F.clump[i * 4 + 2]));
    assert.equal(F.skinIndex[i * 4], 2);
  }
  assert.ok(Math.abs(top / F.hair - 0.8) < 0.03, `${top / F.hair} of the strands on the denser half`);
  assert.ok(along < 0.02);
  assert.ok(clump > 0 && clump < 0.009 * 1.8, `locks ${clump}`);
  assert.equal(F.shape[8000 * 4 + 3], 1); assert.ok(Math.abs(F.shape[8000 * 4] - 0.05) < 1e-6);
  // the same seed, the same coat
  const G = furRoots([pc], { count: 8000, seed: 2, groom, color: () => [0.4, 0.2, 0.1] });
  assert.deepEqual(Array.from(G.root.subarray(0, 400)), Array.from(F.root.subarray(0, 400)));
});

test('furRoots: maps per vertex and a hair mask per triangle', () => {
  const pc = ball(), n = pc.positions.length / 3, nt = pc.indices.length / 3;
  pc.groom = new Float32Array(n * 4); pc.color = new Float32Array(n * 3).fill(0.5); pc.hair = new Uint8Array(nt);
  for (let v = 0; v < n; v++) pc.groom.set([0, 0, 1, 0.02], v * 4);
  // hair only on triangles below the equator
  for (let t = 0; t < nt; t++) pc.hair[t] = pc.positions[pc.indices[t * 3] * 3 + 1] < -0.02 ? 1 : 0;
  const F = furRoots([pc], { count: 3000, seed: 4 });
  for (let i = 0; i < F.hair; i++) assert.ok(F.root[i * 4 + 1] < 0.005);
});

test('furStrands: one mesh of instanced ribbons; the level of detail a count, widened as it thins', async () => {
  const THREE = await import('three/webgpu');
  const { furStrands, HairNodeMaterial } = await import('../../src/nodes/fur.js');
  const F = furRoots([ball()], { count: 2000, seed: 1, groom: () => ({ dir: [1, 0, 0], length: 0.01, lift: 0.3, density: 1 }), color: () => [0.4, 0.2, 0.1] });
  const bones = [new THREE.Bone(), new THREE.Bone(), new THREE.Bone()];
  const S = furStrands({ data: F, skeleton: new THREE.Skeleton(bones), segments: 4 });
  assert.equal(S.mesh.geometry.instanceCount, 2000);
  assert.ok(S.material instanceof HairNodeMaterial);
  S.setCount(500);
  assert.equal(S.mesh.geometry.instanceCount, 500);
  assert.ok(S.U.widen.value > 1.5, 'the fewer strands are wider');
});

test('furBaseMaterial: the coat\'s grain under the strands (hairStreaks) in its colour and its sheen; the hair model takes a sheen from the sky', async () => {
  const { furBaseMaterial, hairStreaks, HairLightingModel, HairNodeMaterial } = await import('../../src/nodes/fur.js');
  const plain = furBaseMaterial(), grain = furBaseMaterial({ occlusion: 0.4, streaks: { size: 0.0007, length: 0.004, contrast: 0.4 } });
  assert.ok(plain instanceof HairNodeMaterial && grain instanceof HairNodeMaterial);
  assert.ok(plain.furShade.isNode && grain.furShade.isNode);
  assert.notEqual(grain.hairSpec, plain.hairSpec, 'the grain breaks the sheen');
  assert.ok(hairStreaks({ contrast: 0.3 }).isNode);
  // (the sky's sheen: the model's indirect light adds to the specular as well as the diffuse)
  const added = { d: 0, s: 0 }, acc = k => ({ addAssign: () => { added[k]++; } });
  const { float, vec3 } = await import('three/tsl');
  new HairLightingModel().indirect({ context: { irradiance: vec3(1, 1, 1), reflectedLight: { indirectDiffuse: acc('d'), indirectSpecular: acc('s') } }, material: { hairDepth: float(1), hairSpec: float(1) } });
  assert.deepEqual(added, { d: 1, s: 1 });
});
