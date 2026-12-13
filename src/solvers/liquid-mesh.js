// A mesh of the liquid's surface on the GPU, for close-ups: the particles' density (share of rest) at the cell centres,
// smoothed over each cell's neighbours, cut at a half by marching tetrahedra (each cell between eight centres split into six
// tetrahedra round its diagonal; a tetrahedron the surface passes through gives one triangle or two). Only cells the surface
// crosses make triangles, appended through a counter; the mesh draws them straight from the buffers (vertices past the count
// collapse), with normals from the density's slope.
//
// createLiquidMesh(renderer, liquid, { maxTriangles (200000), iso (0.5), material }) -> { mesh, update(), readCount() }
import * as THREE from 'three/webgpu';
import { Fn, If, float, int, vec3, vec4, instancedArray, instanceIndex, vertexIndex, atomicAdd, atomicStore, atomicLoad, select, normalize, mix, clamp, uniform, storage, varying, cameraViewMatrix } from 'three/tsl';

export function createLiquidMesh(renderer, liquid, o = {}) {
  const { NX, NY, NZ, dx, origin } = liquid, NC = NX * NY * NZ;
  const MAXT = o.maxTriangles ?? 200000, MAXV = MAXT * 3, iso = uniform(o.iso ?? 0.5);
  const cells = liquid.buffers.cells;
  const field = instancedArray(NC, 'float');
  const vpos = instancedArray(MAXV, 'vec4'), vnor = instancedArray(MAXV, 'vec4'), count = instancedArray(1, 'int').toAtomic();
  const at = (i, j, k) => field.element(i.clamp(0, NX - 1).add(j.clamp(0, NY - 1).mul(NX)).add(k.clamp(0, NZ - 1).mul(NX * NY)));
  // the density, smoothed over the 27 cells round each (mirrored at the box's sides); solids read as empty
  const smooth = Fn(() => {
    const id = int(instanceIndex), k = id.div(NX * NY), r = id.sub(k.mul(NX * NY)), j = r.div(NX), i = r.mod(NX);
    const s = float(0).toVar();
    for (let c = -1; c <= 1; c++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
      const e = cells.element(i.add(a).clamp(0, NX - 1).add(j.add(b).clamp(0, NY - 1).mul(NX)).add(k.add(c).clamp(0, NZ - 1).mul(NX * NY)));
      s.addAssign(select(e.y.equal(2), float(0), e.x));
    }
    field.element(id).assign(s.div(27));
  })().compute(NC);
  const reset = Fn(() => { atomicStore(count.element(0), int(0)); })().compute(1);
  const countRO = instancedArray(1, 'int');   // (vertex shaders may only read plain storage)
  const copyCount = Fn(() => { countRO.element(0).assign(atomicLoad(count.element(0)).min(MAXV)); })().compute(1);
  // the field's slope at a point (cell units), for normals: central differences of the trilinear field
  const sampleF = p => {
    const b = p.floor(), f = p.sub(b), i = int(b.x), j = int(b.y), k = int(b.z);
    const c = (a, bb, cc) => at(i.add(a), j.add(bb), k.add(cc));
    return mix(mix(mix(c(0, 0, 0), c(1, 0, 0), f.x), mix(c(0, 1, 0), c(1, 1, 0), f.x), f.y), mix(mix(c(0, 0, 1), c(1, 0, 1), f.x), mix(c(0, 1, 1), c(1, 1, 1), f.x), f.y), f.z);
  };
  const normalAt = p => normalize(vec3(sampleF(p.add(vec3(0.5, 0, 0))).sub(sampleF(p.sub(vec3(0.5, 0, 0)))), sampleF(p.add(vec3(0, 0.5, 0))).sub(sampleF(p.sub(vec3(0, 0.5, 0)))), sampleF(p.add(vec3(0, 0, 0.5))).sub(sampleF(p.sub(vec3(0, 0, 0.5))))).negate().add(vec3(0, 1e-6, 0)));
  const CORNER = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
  const TETS = [[0, 5, 1, 6], [0, 1, 2, 6], [0, 2, 3, 6], [0, 3, 7, 6], [0, 7, 4, 6], [0, 4, 5, 6]];
  const NCube = (NX - 1) * (NY - 1) * (NZ - 1);
  const march = Fn(() => {
    const id = int(instanceIndex), A = NX - 1, B = NY - 1, k = id.div(A * B), r = id.sub(k.mul(A * B)), j = r.div(A), i = r.mod(A);
    const v = CORNER.map(([a, b, c]) => at(i.add(a), j.add(b), k.add(c)).toVar());
    const lo = v.reduce((m, x) => m.min(x)), hi = v.reduce((m, x) => m.max(x));
    If(lo.lessThan(iso).and(hi.greaterThanEqual(iso)), () => {
      const base = vec3(float(i).add(0.5), float(j).add(0.5), float(k).add(0.5));   // cell units: centres
      const P = CORNER.map(([a, b, c]) => base.add(vec3(a, b, c)));
      const cross = (pa, pb, va, vb) => mix(pa, pb, clamp(iso.sub(va).div(vb.sub(va).add(1e-9)), 0, 1));
      const emit = (p0, p1, p2) => {
        const s = atomicAdd(count.element(0), int(3)).toVar();
        If(s.add(3).lessThanEqual(MAXV), () => {
          // wound to face out of the liquid (down the density's slope), so the mesh can cull its back faces
          const n0 = normalAt(p0.sub(0.5)).toVar(), flip = p1.sub(p0).cross(p2.sub(p0)).dot(n0).lessThan(0);
          const q1 = select(flip, p2, p1), q2 = select(flip, p1, p2);
          for (const [q, p] of [[0, p0], [1, q1], [2, q2]]) {
            vpos.element(s.add(q)).assign(vec4(p.mul(dx).add(vec3(...origin)), 1));
            vnor.element(s.add(q)).assign(vec4(q === 0 ? n0 : normalAt(p.sub(0.5)), 0));
          }
        });
      };
      for (const t of TETS) {
        const tv = t.map(c => v[c]), tp = t.map(c => P[c]);
        const ins = tv.map(x => x.greaterThanEqual(iso));
        const n = ins.reduce((m, x) => m.add(select(x, int(1), int(0))), int(0)).toVar();
        // one in (or one out): a triangle round that corner; two in: a quad between the pairs
        for (let a = 0; a < 4; a++) {
          const others = [0, 1, 2, 3].filter(x => x !== a);
          const lone = n.equal(1).and(ins[a]).or(n.equal(3).and(ins[a].not()));
          If(lone, () => { emit(...others.map(b => cross(tp[a], tp[b], tv[a], tv[b]))); });
        }
        for (const [a, b] of [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]]) {
          const [c, d] = [0, 1, 2, 3].filter(x => x !== a && x !== b);
          If(n.equal(2).and(ins[a]).and(ins[b]), () => {
            const ac = cross(tp[a], tp[c], tv[a], tv[c]), ad = cross(tp[a], tp[d], tv[a], tv[d]), bd = cross(tp[b], tp[d], tv[b], tv[d]), bc = cross(tp[b], tp[c], tv[b], tv[c]);
            emit(ac, ad, bd); emit(ac, bd, bc);
          });
        }
      }
    });
  })().compute(NCube);
  // the mesh: MAXV vertices, read from the buffers; those past the count collapse
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAXV * 3), 3));
  geo.setDrawRange(0, MAXV);
  const mat = o.material ?? new THREE.MeshPhysicalNodeMaterial({ color: 0x2a7f96, roughness: 0.05, metalness: 0, transmission: 0.8, thickness: 0.3, ior: 1.33 });
  const posRO = storage(vpos.value, 'vec4', MAXV).toReadOnly(), norRO = storage(vnor.value, 'vec4', MAXV).toReadOnly(), nRO = storage(countRO.value, 'int', 1).toReadOnly();
  mat.positionNode = select(int(vertexIndex).lessThan(nRO.element(0)), posRO.element(vertexIndex).xyz, vec3(0, -1e5, 0));
  mat.normalNode = normalize(cameraViewMatrix.mul(vec4(varying(norRO.element(vertexIndex).xyz), 0)).xyz);
  const mesh = new THREE.Mesh(geo, mat); mesh.frustumCulled = false; mesh.name = 'liquid_mesh';
  return {
    mesh, count, buffers: { positions: vpos, normals: vnor },
    update() { renderer.compute([reset, smooth, march, copyCount]); },
    async readCount() { return new Int32Array(await renderer.getArrayBufferAsync(count.value))[0]; },
  };
}
