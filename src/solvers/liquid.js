// Liquid in 3D on the GPU: particles on a staggered (MAC) grid, FLIP or APIC (Zhu and Bridson 2005; Jiang, Schroeder, Selle,
// Teran and Stomakhin 2015), in three.js TSL so the same code runs headless in Daedala's liquid op and live in a page.
//
// A substep: particles to the grid (momentum and weight on each face, trilinear, fixed-point atomics; the particles' density
// at the cell centres), cells classified (solid: an obstacle or a moving body; liquid: the particles' density above half its
// rest value; else air), gravity and the solid boundaries on the faces, a pressure projection, velocities extended into the
// air, back to the particles, which move through the grid's velocity (midpoint) and are kept out of solids.
//
// The pressure projection converges: conjugate gradients preconditioned by a multigrid V-cycle (McAdams, Sifakis and Teran
// 2010), every scalar kept on the GPU, to a tolerance; or, for pages, a few of those steps warm-started from the last step. The free surface is sub-cell: the density gives a level set and the ghost-fluid method (Gibou et al. 2002) puts the
// zero pressure where the surface is between cells. Where particles crowd above their rest density, the projection spreads
// them again (a divergence target proportional to the excess), so the liquid keeps its volume.
//
// Two-way bodies: up to maxBodies boxes, rounded boxes, spheres and capsules (setBodies each frame, from a rigid solver).
// They are solids in the grid moving at their own velocity; the liquid pushes back on them with the pressure it really has
// (sum over faces of p times the change in the body's smooth occupancy, which is Archimedes in still water and the
// splash's push when they hit it), plus a skin drag. readBodyForces() returns the force and torque on each, averaged over the
// last step's substeps.
//
// createLiquid(renderer, { nx, ny, nz, dx, origin: [x, y, z] (world position of the grid's corner), particles (capacity),
//   perCell (particles per cell at rest, 8), gravity: [x, y, z], density (kg/m^3), transfer: 'apic' | 'flip', flip (FLIP
//   share, 0.97), pressure: 'mgpcg' | 'multigrid', iterations (CG, 16), tolerance (CG, 1e-4), cycles (multigrid: CG steps, 3),
//   correction (volume correction strength, 0.5), viscosity (m^2/s), surfaceTension (N/m), solid: Float32Array per cell (1:
//   solid), sdf (createSdf result: obstacles, also keeps particles out smoothly), sides: { x0, x1, y0, y1, z0, z1 }: 'wall' |
//   'open' | 'flow' (default walls, open top), sided (bodies push a particle back out on the side it came from, so walls
//   thinner than a cell hold; off by default), ground ({ height, nx, nz, dx, origin }: a height field, solid below, particles
//   kept above), maxBodies, cfl, airPressure (opt-in: the air's own pressure, Pa above the ambient, per cell, as the free
//   surface's pressure where that cell is air next to the liquid; set by setAirPressure, e.g. liquid-surf's trappedAir; without
//   it the air is at 0 everywhere and nothing here changes) })
// -> { step(dt, substeps), fill(spec), emit(spec), setBodies(list), readBodyForces(), readback(), readGrid(), stats(),
//      velocityNode(p), densityNode(p), setAirPressure(Float32Array per cell, Pa) (airPressure only), buffers, U, hooks, tsl
//      helpers for coupling (spawn, kill, cell, face, particleId) }
//   (refused before anything is allocated: more particles or faces than one storage buffer of the device holds)
// liquidCapacity(device) -> { particles, faces, whitewater, bytes }: the most one liquid may hold on that device
// liquidValues({ particles, nx, ny, nz, whitewater }): the numbers it holds in all, one copy of each buffer
// fillLattice(spec, spacing, B): the lattice a fill lays and the dispatches it takes, counted without laying it out
import * as THREE from 'three/webgpu';
import {
  Fn, If, Loop, float, int, vec2, vec3, vec4, ivec3, instancedArray, instanceIndex, uniform, uniformArray, atomicAdd, atomicSub, atomicLoad,
  atomicStore, atomicMax, storageBarrier, floor, round, clamp, max, min, abs, select, length, normalize, dot, cross, hash, sqrt, mix,
  floatBitsToUint, uint,
} from 'three/tsl';
import { GEO_LIMITS } from '../geo/limits.js';

const FP = 65536;            // fixed point for the grid's sums (headroom: a face's sums stay below 2^31 / 32)
const FPF = 64;              // fixed point for forces (N) and torques (N m) on bodies
// Particles' ids (tsl.particleId): for draws that must pick the same particles whatever slots they ended up in (the free
// list hands slots out in whatever order the GPU ran the passes that freed and took them)
const ID_RANGE = 1 << 20;
const fix = (x, s = FP) => int(round(x.mul(s)));
const SIDES = ['x0', 'x1', 'y0', 'y1', 'z0', 'z1'];
const AIR = 0, LIQUID = 1, SOLID = 2;

// What one liquid may hold on a device (its limits; WebGPU's defaults when there is none yet): every buffer within what one
// storage binding and one buffer may hold (maxStorageBufferBindingSize, maxBufferSize: 128 and 256 MiB unless the device
// asked for more). The largest are the particles' affine vectors (three vec4s a particle, 48 bytes), the faces' velocities
// (a vec4 a face, 16 bytes; about three faces a cell) and whitewater's positions and velocities (a vec4 each of its pool,
// liquid-whitewater.js). createLiquid refuses more particles or faces before it allocates anything; the liquid op refuses
// a whitewater pool past it.
export function liquidCapacity(device) {
  const L = device?.limits ?? {}, B = Math.min(L.maxStorageBufferBindingSize ?? 2 ** 27, L.maxBufferSize ?? 2 ** 28);
  return { particles: Math.floor(B / 48), faces: Math.floor(B / 16), whitewater: Math.floor(B / 16), bytes: B };
}

// The numbers one liquid holds in all, one copy of each buffer (each is held once on the GPU and once more in the array
// three.js keeps of it: the liquid op counts both, liquidMemory): 21 a particle (position, velocity, the affine vectors, the
// free list), about 14 a face (velocities, sums) and 24 a cell (density, type, solid, pressure, the multigrid's levels), and
// 11 a particle of whitewater's pool when there is one (position and velocity, kind, size, and the merging's gas:
// particles.js). One buffer within the device's limit is not enough on a device that allows large ones.
export function liquidValues({ particles, nx, ny, nz, whitewater = 0, airPressure = false }) {
  const NC = nx * ny * nz, NF = (nx + 1) * ny * nz + nx * (ny + 1) * nz + nx * ny * (nz + 1);
  return particles * 21 + NF * 14 + NC * (airPressure ? 26 : 24) + whitewater * 11;
}

// A fill's lattice as fill() lays it: a box ({ min, max }) or a sphere's box ({ sphere: { centre, radius } }) at the rest
// spacing: its corner, its points along each axis and in all, and the dispatches of at most B points it takes (whole layers,
// rows of a layer or runs of a row; none for a lattice of no points). Counted without laying it out, so the liquid op prices
// a fill of any size before it is made. -> { lo, n: [n0, n1, n2], total, dispatches }
export function fillLattice(spec, spacing, B = 1 << 20) {
  const lo = spec.sphere ? spec.sphere.centre.map(v => v - spec.sphere.radius) : spec.min, hi = spec.sphere ? spec.sphere.centre.map(v => v + spec.sphere.radius) : spec.max;
  const n = [0, 1, 2].map(c => Math.max(0, Math.round((hi[c] - lo[c]) / spacing))), [n0, n1, n2] = n, total = n0 * n1 * n2;
  const dispatches = total === 0 ? 0 : total <= B ? 1 : n0 * n1 <= B ? Math.ceil(n2 / Math.max(1, Math.floor(B / (n0 * n1))))
    : n0 <= B ? n2 * Math.ceil(n1 / Math.max(1, Math.min(n1, Math.floor(B / n0)))) : n2 * n1 * Math.ceil(n0 / Math.min(n0, B));
  return { lo, n, total, dispatches };
}

export function createLiquid(renderer, o) {
  const NX = o.nx, NY = o.ny, NZ = o.nz, NC = NX * NY * NZ, dx = o.dx;
  const origin = o.origin ?? [0, 0, 0];
  const PPC = o.perCell ?? 8, NP = o.particles ?? NC * PPC / 2;
  const spacing = dx / Math.cbrt(PPC), Vp = dx ** 3 / PPC;
  const rho = o.density ?? 1000;
  const sides = Object.fromEntries(SIDES.map(s => [s, (o.sides ?? {})[s] ?? (s === 'y1' ? 'open' : 'wall')]));
  // 'wall': solid; 'open': air beyond (water pours out and is gone); 'flow': a wall to the pressure whose faces move as a hook
  // sets them (a sea, a channel), and water that crosses it is gone
  const sideKind = (axis, dir) => sides[`${'xyz'[axis]}${dir > 0 ? 1 : 0}`];
  const sideType = (axis, dir) => (sideKind(axis, dir) === 'open' ? AIR : SOLID);
  const D = [NX, NY, NZ];
  // faces, packed in one buffer: u (x-faces), v, w
  const FD = [[NX + 1, NY, NZ], [NX, NY + 1, NZ], [NX, NY, NZ + 1]], FN = FD.map(d => d[0] * d[1] * d[2]);
  const FO = [0, FN[0], FN[0] + FN[1]], NF = FN[0] + FN[1] + FN[2];
  const cap = liquidCapacity(renderer?.backend?.device);
  if (!(NP <= cap.particles)) throw new Error(`createLiquid: a capacity of ${NP} particles; this device holds at most ${cap.particles} (${cap.bytes} bytes in one storage buffer, 48 a particle)`);
  if (!(NF <= cap.faces)) throw new Error(`createLiquid: a grid of ${NX} x ${NY} x ${NZ} cells has ${NF} faces; this device holds at most ${cap.faces} (${cap.bytes} bytes in one storage buffer, 16 a face)`);
  // (and all of it within o.maxValues, GEO_LIMITS.values unless given: about 1 GiB of float32)
  const want = liquidValues({ particles: NP, nx: NX, ny: NY, nz: NZ, airPressure: !!o.airPressure }), maxValues = o.maxValues ?? GEO_LIMITS.values;
  if (!(want <= maxValues)) throw new Error(`createLiquid: ${NP} particles and a ${NX} x ${NY} x ${NZ} grid hold ${want} values; at most ${maxValues} (maxValues)`);
  const apic = (o.transfer ?? 'apic') === 'apic';
  const MAXB = o.maxBodies ?? 0;
  const hasSdf = !!o.sdf;

  // ---- state
  const pPos = instancedArray(NP, 'vec4');                 // world position, w: 1 alive, 0 free
  const pVel = instancedArray(NP, 'vec4');                 // velocity, w: age (s)
  // APIC: the affine vectors of u, v and w; the first one's w is the particle's id (ID_RANGE), fixed from where it was made
  const pC = instancedArray(NP * 3, 'vec4');
  const freeIdx = instancedArray(Int32Array.from({ length: NP }, (_, k) => NP - 1 - k), 'int');
  // counters: [0] the free list's top, [1] particles that left through open sides, [2] removed by coupling, [3] spawned,
  // [4] the fastest particle's speed this step (mm/s)
  const ctr = instancedArray(Int32Array.from([NP, 0, 0, 0, 0, 0, 0, 0]), 'int').toAtomic();
  const gAcc = instancedArray(NF * 2, 'int').toAtomic();   // per face: momentum, weight (fixed point)
  const cDen = instancedArray(NC, 'int').toAtomic();       // per cell: the particles' weight (fixed point)
  const gF = instancedArray(NF, 'vec4'), gT = instancedArray(NF, 'vec4');   // per face: velocity, P2G velocity, valid, weight
  const cInfo = instancedArray(NC, 'vec4');                // per cell: density / rest, type, level set, body + 1
  const cSolidV = instancedArray(NC, 'vec4');              // per cell: a solid's velocity
  const staticSolid = new Float32Array(NC);
  if (o.solid) staticSolid.set(o.solid);
  if (hasSdf && !o.solid) {
    for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++)
      staticSolid[i + NX * (j + NY * k)] = o.sdf.distanceAt(origin[0] + (i + 0.5) * dx, origin[1] + (j + 0.5) * dx, origin[2] + (k + 0.5) * dx) < 0 ? 1 : 0;
  }
  // a ground (a height field: { height, nx, nz, dx, origin: [x, y, z] of its corner, values at cell centres }): cells below it
  // are solid, and particles are kept above it
  const gr = o.ground ?? null;
  const groundCPU = gr ? (x, z) => {
    const qx = Math.min(Math.max((x - gr.origin[0]) / gr.dx - 0.5, 0), gr.nx - 1), qz = Math.min(Math.max((z - gr.origin[2]) / gr.dx - 0.5, 0), gr.nz - 1);
    const i = Math.min(Math.floor(qx), gr.nx - 2), k = Math.min(Math.floor(qz), gr.nz - 2), tx = qx - i, tz = qz - k, h = (a, b) => gr.height[(k + b) * gr.nx + i + a];
    return (h(0, 0) * (1 - tx) + h(1, 0) * tx) * (1 - tz) + (h(0, 1) * (1 - tx) + h(1, 1) * tx) * tz;
  } : null;
  if (gr) for (let k = 0; k < NZ; k++) for (let i = 0; i < NX; i++) {
    const gy = groundCPU(origin[0] + (i + 0.5) * dx, origin[2] + (k + 0.5) * dx);
    for (let j = 0; j < NY; j++) if (origin[1] + (j + 0.5) * dx < gy) staticSolid[i + NX * (j + NY * k)] = 1;
  }
  if (gr && hasSdf && MAXB) throw new Error('createLiquid: a ground, an sdf and bodies together would bind more than eight buffers in one pass: give the ground to the sdf');
  const groundBuf = gr ? instancedArray(Float32Array.from(gr.height), 'float').toReadOnly() : null;
  const groundAt = gr ? p => {
    const qx = clamp(p.x.sub(gr.origin[0]).div(gr.dx).sub(0.5), 0, gr.nx - 1), qz = clamp(p.z.sub(gr.origin[2]).div(gr.dx).sub(0.5), 0, gr.nz - 1);
    const i = min(int(floor(qx)), gr.nx - 2), k = min(int(floor(qz)), gr.nz - 2), tx = qx.sub(float(i)), tz = qz.sub(float(k));
    const h = (a, b) => groundBuf.element(k.add(b).mul(gr.nx).add(i.add(a)));
    return mix(mix(h(0, 0), h(1, 0), tx), mix(h(0, 1), h(1, 1), tx), tz);
  } : null;
  const cStatic = instancedArray(staticSolid, 'float').toReadOnly();
  const CG = instancedArray(NC, 'vec4');                   // per cell: pressure (q = p dt / (rho dx)), r, d, q = A d
  const Kc = instancedArray(NC, 'vec2');                   // per cell: the volume correction's potential, its right side
  const bodies = MAXB ? instancedArray(MAXB * 5, 'vec4') : null;
  const bodyAcc = MAXB ? instancedArray(MAXB * 8, 'int').toAtomic() : null;
  // the air's pressure (opt-in): Pa above the ambient, per cell; read only where the cell is air next to the liquid
  const airP = o.airPressure ? instancedArray(NC, 'float') : null;

  const U = {
    dt: uniform(1 / 240), time: uniform(0), gravity: uniform(new THREE.Vector3(...(o.gravity ?? [0, -9.81, 0]))),
    origin: uniform(new THREE.Vector3(...origin)), flip: uniform(o.flip ?? 0.97), correction: uniform(o.correction ?? 0.5),
    viscosity: uniform(o.viscosity ?? 0), surfaceTension: uniform(o.surfaceTension ?? 0), nBodies: uniform(0, 'int'),
    cfl: uniform(o.cfl ?? 1), drag: uniform(o.bodyDrag ?? 0.5),
  };

  // jets' nozzles: a short solid behind each disc moving at the jet's velocity, so the stream is pushed out of it (an inflow
  // boundary, as a hose's water is) rather than pulled at by the still air behind it
  const MAXJ = 8, jetU = uniformArray(Array.from({ length: MAXJ * 2 }, () => new THREE.Vector4()), 'vec4'), nJets = uniform(0, 'int');

  // ---- index helpers
  const cid = (i, j, k) => i.add(j.mul(NX)).add(k.mul(NX * NY));
  const fid = (c, i, j, k) => int(FO[c]).add(i).add(j.mul(FD[c][0])).add(k.mul(FD[c][0] * FD[c][1]));
  const coordsOf = (A, B) => { const id = int(instanceIndex), k = id.div(A * B), r = id.sub(k.mul(A * B)); return [r.mod(A), r.div(A), k]; };
  const inside = (i, j, k) => i.greaterThanEqual(0).and(i.lessThan(NX)).and(j.greaterThanEqual(0)).and(j.lessThan(NY)).and(k.greaterThanEqual(0)).and(k.lessThan(NZ));
  const cl = (i, j, k) => cid(clamp(i, 0, NX - 1), clamp(j, 0, NY - 1), clamp(k, 0, NZ - 1));
  const add3 = (ijk, axis, d) => ijk.map((v, a) => (a === axis ? v.add(d) : v));
  // a cell's type, the domain's sides deciding outside it (walls are solid, open sides air)
  const typeAtNb = (ijk, axis, dir) => {
    const n = add3(ijk, axis, dir), out = dir > 0 ? n[axis].greaterThanEqual(D[axis]) : n[axis].lessThan(0);
    return select(out, float(sideType(axis, dir)), cInfo.element(cl(...n)).y);
  };
  const toCell = p => p.sub(U.origin).div(dx);             // world -> cell units (the grid's corner at 0)

  // ---- bodies: rounded boxes (sphere: half extents 0; capsule: one half extent), each 5 vec4: centre + kind, rotation
  // (quaternion, body to world), half extents + rounding radius, velocity + bounding radius, angular velocity
  const qrot = (q, v) => { const u = q.xyz, t = cross(u, v).mul(2); return v.add(t.mul(q.w)).add(cross(u, t)); };
  const qinv = q => vec4(q.xyz.negate(), q.w);
  const bodySdf = (b, p) => {
    const c = bodies.element(b.mul(5)), q = bodies.element(b.mul(5).add(1)), h = bodies.element(b.mul(5).add(2));
    const lp = qrot(qinv(q), p.sub(c.xyz)), d = abs(lp).sub(h.xyz);
    return length(max(d, vec3(0))).add(min(max(d.x, max(d.y, d.z)), 0)).sub(h.w);
  };
  const bodyVelAt = (b, p) => { const c = bodies.element(b.mul(5)), v = bodies.element(b.mul(5).add(3)), w = bodies.element(b.mul(5).add(4)); return v.xyz.add(cross(w.xyz, p.sub(c.xyz))); };
  const bodyNear = (b, p, margin) => { const c = bodies.element(b.mul(5)), v = bodies.element(b.mul(5).add(3)); return length(p.sub(c.xyz)).lessThan(v.w.add(margin)); };
  const bodyNormal = (b, p) => {
    const e = dx * 0.25;
    return normalize(vec3(bodySdf(b, p.add(vec3(e, 0, 0))).sub(bodySdf(b, p.sub(vec3(e, 0, 0)))), bodySdf(b, p.add(vec3(0, e, 0))).sub(bodySdf(b, p.sub(vec3(0, e, 0)))), bodySdf(b, p.add(vec3(0, 0, e))).sub(bodySdf(b, p.sub(vec3(0, 0, e))))).add(vec3(0, 1e-7, 0)));
  };
  const cellCentre = (i, j, k) => vec3(float(i).add(0.5), float(j).add(0.5), float(k).add(0.5)).mul(dx).add(U.origin);

  // ---- particles to grid: momentum and weight on the faces (APIC adds the affine part), weight at the cell centres for the
  // density (weight that would land in a solid or a wall lands in the particle's own cell instead, so density reads true
  // next to them)
  const FOFF = [[0, 0.5, 0.5], [0.5, 0, 0.5], [0.5, 0.5, 0]];
  const p2g = Fn(() => {
    const P = pPos.element(instanceIndex);
    If(P.w.greaterThan(0.5), () => {
      const x = toCell(P.xyz).toVar(), v = pVel.element(instanceIndex).xyz.toVar();
      for (let c = 0; c < 3; c++) {
        const cc = apic ? pC.element(int(instanceIndex).mul(3).add(c)).xyz.toVar() : null;
        const g = x.sub(vec3(...FOFF[c])), b = floor(g), f = g.sub(b).toVar(), bi = ivec3(b).toVar();
        const vc = c === 0 ? v.x : c === 1 ? v.y : v.z;
        for (const [a, bb, d] of [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]]) {
          const ii = bi.x.add(a), jj = bi.y.add(bb), kk = bi.z.add(d);
          const ok = ii.greaterThanEqual(0).and(ii.lessThan(FD[c][0])).and(jj.greaterThanEqual(0)).and(jj.lessThan(FD[c][1])).and(kk.greaterThanEqual(0)).and(kk.lessThan(FD[c][2]));
          If(ok, () => {
            const w = (a ? f.x : float(1).sub(f.x)).mul(bb ? f.y : float(1).sub(f.y)).mul(d ? f.z : float(1).sub(f.z)).toVar();
            const mv = apic ? vc.add(dot(cc, vec3(a, bb, d).sub(f).mul(dx))).mul(w) : vc.mul(w);
            const e = fid(c, ii, jj, kk).mul(2);
            atomicAdd(gAcc.element(e), fix(mv)); atomicAdd(gAcc.element(e.add(1)), fix(w));
          });
        }
      }
      // density at the cell centres
      const g = x.sub(0.5), b = floor(g), f = g.sub(b).toVar(), bi = ivec3(b).toVar();
      const own = cl(int(floor(x.x)), int(floor(x.y)), int(floor(x.z))).toVar();
      for (const [a, bb, d] of [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]]) {
        const ii = bi.x.add(a), jj = bi.y.add(bb), kk = bi.z.add(d);
        const w = (a ? f.x : float(1).sub(f.x)).mul(bb ? f.y : float(1).sub(f.y)).mul(d ? f.z : float(1).sub(f.z));
        const t = cl(ii, jj, kk), lost = inside(ii, jj, kk).not().or(cStatic.element(t).greaterThan(0.5));
        atomicAdd(cDen.element(select(lost, own, t)), fix(w));
      }
    });
  })().compute(NP);

  // ---- cells: density, type, level set; solids from the obstacles and the bodies, with their velocity
  const classify = Fn(() => {
    const [i, j, k] = coordsOf(NX, NY);
    const den = float(atomicLoad(cDen.element(instanceIndex))).div(FP * PPC).toVar();
    atomicStore(cDen.element(instanceIndex), int(0));
    const type = select(den.greaterThan(0.5), float(LIQUID), float(AIR)).toVar(), sv = vec3(0).toVar(), body = float(0).toVar();
    If(cStatic.element(instanceIndex).greaterThan(0.5), () => { type.assign(float(SOLID)); });
    if (MAXB) {
      const x = cellCentre(i, j, k).toVar();
      Loop({ start: int(0), end: U.nBodies, type: 'int', condition: '<', name: 'bb' }, ({ bb }) => {
        If(bodyNear(bb, x, dx).and(bodySdf(bb, x).lessThan(0)), () => { type.assign(float(SOLID)); sv.assign(bodyVelAt(bb, x)); body.assign(float(bb).add(1)); });
      });
    }
    {
      const x = cellCentre(i, j, k).toVar();
      Loop({ start: int(0), end: nJets, type: 'int', condition: '<', name: 'jj' }, ({ jj }) => {
        const a = jetU.element(jj.mul(2)), b = jetU.element(jj.mul(2).add(1)), ax = normalize(b.xyz), d = x.sub(a.xyz), along = dot(d, ax);
        If(b.w.greaterThan(0.5).and(along.lessThan(0)).and(along.greaterThan(-2.5 * dx)).and(length(d.sub(ax.mul(along))).lessThan(a.w.add(0.5 * dx))), () => { type.assign(float(SOLID)); sv.assign(b.xyz); });
      });
    }
    cInfo.element(instanceIndex).assign(vec4(den, type, float(0.5).sub(den), body));
    cSolidV.element(instanceIndex).assign(vec4(sv, 0));
  })().compute(NC);

  // ---- faces: velocity from the sums, gravity, the solid boundaries (walls stop the normal flow; a solid's face moves with it)
  const gravC = c => (c === 0 ? U.gravity.x : c === 1 ? U.gravity.y : U.gravity.z);
  const normalize3 = c => Fn(() => {
    const [i, j, k] = coordsOf(FD[c][0], FD[c][1]), f = int(instanceIndex).add(FO[c]), e = f.mul(2);
    const m = float(atomicLoad(gAcc.element(e))).div(FP), w = float(atomicLoad(gAcc.element(e.add(1)))).div(FP).toVar();
    atomicStore(gAcc.element(e), int(0)); atomicStore(gAcc.element(e.add(1)), int(0));
    const u0 = select(w.greaterThan(1e-5), m.div(max(w, 1e-5)), float(0)).toVar();
    const u = u0.add(gravC(c).mul(U.dt)).toVar();
    const ijk = [i, j, k], lo = ijk[c];
    const ta = typeAtNb(ijk, c, -1), tb = select(lo.equal(D[c]), float(sideType(c, 1)), cInfo.element(cl(i, j, k)).y);
    const svA = cSolidV.element(cl(...add3(ijk, c, -1))), svB = cSolidV.element(cl(i, j, k));
    const comp = v => (c === 0 ? v.x : c === 1 ? v.y : v.z);
    const aS = ta.equal(SOLID), bS = tb.equal(SOLID);
    If(aS.or(bS), () => { u.assign(select(aS.and(bS), comp(svA).add(comp(svB)).mul(0.5), select(aS, comp(svA), comp(svB)))); });
    // the domain's own faces: walls (zero), open sides (free)
    const wall0 = sideKind(c, -1) === 'wall', wall1 = sideKind(c, 1) === 'wall';   // ('flow' sides keep the particles' velocity for a hook to set)
    if (wall0) If(lo.equal(0), () => { u.assign(0); });
    if (wall1) If(lo.equal(D[c]), () => { u.assign(0); });
    gF.element(f).assign(vec4(u, u0, 0, w));
  })().compute(FN[c]);
  const normalizePasses = [0, 1, 2].map(normalize3);

  // ---- multigrid levels: (x, b, residual, w) per cell; w > 0 liquid (the diagonal), 0 air, -1 solid. Each axis with at
  // least three cells is halved per level (semi-coarsening once an axis is thin); the operator is -dx^2 laplacian on every
  // level, so an axis with spacing h has the coefficient (dx / h)^2, and the right side restricts as an average.
  const L = [{ dims: [NX, NY, NZ], coarse: [false, false, false], coef: [1, 1, 1], buf: instancedArray(NC, 'vec4') }];
  while (true) {
    const d = L[L.length - 1].dims, cz = d.map(v => v >= 3);
    if (!cz.some(Boolean) || d[0] * d[1] * d[2] <= 64 || L.length >= 12) break;
    const nd = d.map((v, a) => (cz[a] ? Math.ceil(v / 2) : v)), coef = L[L.length - 1].coef.map((c, a) => (cz[a] ? c / 4 : c));
    L.push({ dims: nd, coarse: cz, coef, buf: instancedArray(nd[0] * nd[1] * nd[2], 'vec4') });
  }
  const lid = (l, i, j, k) => i.add(j.mul(L[l].dims[0])).add(k.mul(L[l].dims[0] * L[l].dims[1]));
  const lin = (l, i, j, k) => { const [A, B, C] = L[l].dims; return i.greaterThanEqual(0).and(i.lessThan(A)).and(j.greaterThanEqual(0)).and(j.lessThan(B)).and(k.greaterThanEqual(0)).and(k.lessThan(C)); };
  const lcl = (l, i, j, k) => { const [A, B, C] = L[l].dims; return lid(l, clamp(i, 0, A - 1), clamp(j, 0, B - 1), clamp(k, 0, C - 1)); };
  const lcount = l => L[l].dims[0] * L[l].dims[1] * L[l].dims[2];
  const kids = l => { const cz = L[l].coarse; return [cz[0] ? [0, 1] : [0], cz[1] ? [0, 1] : [0], cz[2] ? [0, 1] : [0]]; };
  // a coarse cell's type from its children: liquid if any is, solid if all are, else air
  const coarseType = (l, i, j, k) => {
    const liq = int(0).toVar(), sol = int(0).toVar(), n = int(0).toVar(), cz = L[l].coarse, [KA, KB, KC] = kids(l);
    for (const a of KA) for (const b of KB) for (const c of KC) {
      const ci = cz[0] ? i.mul(2).add(a) : i, cj = cz[1] ? j.mul(2).add(b) : j, ck = cz[2] ? k.mul(2).add(c) : k;
      If(lin(l - 1, ci, cj, ck), () => {
        const w = L[l - 1].buf.element(lid(l - 1, ci, cj, ck)).w;
        n.addAssign(1); If(w.greaterThan(0), () => { liq.addAssign(1); }); If(w.lessThan(0), () => { sol.addAssign(1); });
      });
    }
    return select(liq.greaterThan(0), float(LIQUID), select(sol.equal(n), float(SOLID), float(AIR)));
  };
  const buildLevel = l => Fn(() => {
    const [i, j, k] = coordsOf(L[l].dims[0], L[l].dims[1]), ijk = [i, j, k];
    const t = coarseType(l, i, j, k).toVar(), diag = float(0).toVar();
    If(t.equal(LIQUID), () => {
      for (let a = 0; a < 3; a++) for (const s of [-1, 1]) {
        const n = add3(ijk, a, s), out = s > 0 ? n[a].greaterThanEqual(L[l].dims[a]) : n[a].lessThan(0);
        const tn = select(out, float(sideType(a, s)), coarseType(l, ...n));
        If(tn.notEqual(SOLID), () => { diag.addAssign(L[l].coef[a]); });
      }
    });
    L[l].buf.element(instanceIndex).assign(vec4(0, 0, 0, select(t.equal(LIQUID).and(diag.greaterThan(0)), diag, select(t.equal(SOLID), float(-1), float(0)))));
  })().compute(lcount(l));
  // sum over liquid neighbours of coef * value (value: a component of buf at the neighbour), on level l
  const nbSum = (l, buf, ijk, comp = 'x') => {
    const s = float(0).toVar();
    for (let a = 0; a < 3; a++) for (const d of [-1, 1]) {
      const n = add3(ijk, a, d), id = lcl(l, ...n), cf = L[l].coef[a];
      If(lin(l, ...n).and(L[l].buf.element(id).w.greaterThan(0)), () => { const v = buf.element(id)[comp]; s.addAssign(cf === 1 ? v : v.mul(cf)); });
    }
    return s;
  };
  // red-black Gauss-Seidel, one colour
  const smooth = (l, colour) => Fn(() => {
    const [i, j, k] = coordsOf(L[l].dims[0], L[l].dims[1]);
    const me = L[l].buf.element(instanceIndex);
    If(me.w.greaterThan(0).and(i.add(j).add(k).mod(2).equal(colour)), () => { me.x.assign(me.y.add(nbSum(l, L[l].buf, [i, j, k])).div(me.w)); });
  })().compute(lcount(l));
  // the coarsest level, solved in one dispatch: one workgroup sweeping it (red, black, ... then back) with barriers between
  const CWG = 256, COARSE_SWEEPS = o.coarseSweeps ?? 30;
  const coarsest = l => Fn(() => {
    const [A, B] = L[l].dims, N = lcount(l);
    const sweep = colour => {
      Loop({ start: int(instanceIndex), end: int(N), type: 'int', condition: '<', update: CWG, name: 'ci' }, ({ ci }) => {
        const k = ci.div(A * B), r = ci.sub(k.mul(A * B)), j = r.div(A), i = r.mod(A), me = L[l].buf.element(ci);
        If(me.w.greaterThan(0).and(i.add(j).add(k).mod(2).equal(colour)), () => { me.x.assign(me.y.add(nbSum(l, L[l].buf, [i, j, k])).div(me.w)); });
      });
      storageBarrier();
    };
    Loop({ start: int(0), end: int(COARSE_SWEEPS), type: 'int', condition: '<', name: 'cs' }, () => { sweep(0); sweep(1); });
    Loop({ start: int(0), end: int(COARSE_SWEEPS), type: 'int', condition: '<', name: 'cs2' }, () => { sweep(1); sweep(0); });
  })().compute(CWG, [CWG]);
  const residual = l => Fn(() => {
    const [i, j, k] = coordsOf(L[l].dims[0], L[l].dims[1]);
    const me = L[l].buf.element(instanceIndex);
    me.z.assign(select(me.w.greaterThan(0), me.y.sub(me.w.mul(me.x)).add(nbSum(l, L[l].buf, [i, j, k])), float(0)));
  })().compute(lcount(l));
  // restriction: full weighting (trilinear's transpose: 1/4, 3/4, 3/4, 1/4 along each halved axis), as an average
  const restrict = l => Fn(() => {   // level l - 1 residual -> level l right side
    const [i, j, k] = coordsOf(L[l].dims[0], L[l].dims[1]), cz = L[l].coarse;
    const me = L[l].buf.element(instanceIndex), s = float(0).toVar();
    const span = a => (cz[a] ? [[-1, 0.25], [0, 0.75], [1, 0.75], [2, 0.25]] : [[0, 1]]);
    If(me.w.greaterThan(0), () => {
      for (const [oa, wa] of span(0)) for (const [ob, wb] of span(1)) for (const [oc, wc] of span(2)) {
        const fi = cz[0] ? i.mul(2).add(oa) : i, fj = cz[1] ? j.mul(2).add(ob) : j, fk = cz[2] ? k.mul(2).add(oc) : k;
        If(lin(l - 1, fi, fj, fk), () => { s.addAssign(L[l - 1].buf.element(lid(l - 1, fi, fj, fk)).z.mul(wa * wb * wc)); });
      }
    });
    const norm = 1 / (2 ** cz.filter(Boolean).length);
    me.assign(vec4(0, s.mul(norm), 0, me.w));
  })().compute(lcount(l));
  // prolongation: trilinear from the coarse cells (cell-centred: 3/4 the parent, 1/4 its neighbour on the child's side)
  const prolong = l => Fn(() => {   // level l + 1 correction -> level l
    const [i, j, k] = coordsOf(L[l].dims[0], L[l].dims[1]), cz = L[l + 1].coarse;
    const me = L[l].buf.element(instanceIndex);
    If(me.w.greaterThan(0), () => {
      const ax = [i, j, k].map((v, a) => (cz[a] ? { p: v.div(2), s: v.mod(2).mul(2).sub(1), w: [[0, 0.75], [1, 0.25]] } : { p: v, s: null, w: [[0, 1]] }));
      const s = float(0).toVar();
      for (const [a, wa] of ax[0].w) for (const [b, wb] of ax[1].w) for (const [c, wc] of ax[2].w) {
        const ci = a ? ax[0].p.add(ax[0].s) : ax[0].p, cj = b ? ax[1].p.add(ax[1].s) : ax[1].p, ck = c ? ax[2].p.add(ax[2].s) : ax[2].p;
        If(lin(l + 1, ci, cj, ck), () => { const nb = L[l + 1].buf.element(lid(l + 1, ci, cj, ck)); If(nb.w.greaterThan(0), () => { s.addAssign(nb.x.mul(wa * wb * wc)); }); });
      }
      me.x.addAssign(s);
    });
  })().compute(lcount(l));
  const LAST = L.length - 1;
  const levelPasses = L.map((_, l) => ({ red: smooth(l, 0), black: smooth(l, 1), residual: residual(l), restrict: l > 0 ? restrict(l) : null, prolong: l < LAST ? prolong(l) : null, build: l > 0 ? buildLevel(l) : null, coarsest: l === LAST ? coarsest(l) : null }));
  const vcycle = [];
  (function down(l) {
    const P = levelPasses[l];
    if (l === LAST) { vcycle.push(P.coarsest); return; }
    vcycle.push(P.red, P.black, P.residual, levelPasses[l + 1].restrict);
    down(l + 1);
    vcycle.push(P.prolong, P.black, P.red);
  })(0);
  const buildPasses = levelPasses.slice(1).map(p => p.build);

  // ---- the pressure equation's right side, and the diagonal (the ghost-fluid weights where air is next to liquid)
  // Units: q = p dt / (rho dx), so that the face update is u -= q_b - q_a and A q = -div (in velocity per cell).
  const THETA_MIN = 0.1;
  const thetaOf = (phiL, phiA) => clamp(phiL.div(min(phiL.sub(phiA), -1e-6)), THETA_MIN, 1);   // phiL < 0 <= phiA
  const faceU = (c, i, j, k) => gF.element(fid(c, i, j, k)).x;
  // (airPressure: an air cell's pressure in the solve's units, q = p dt / (rho dx); outside the grid the ambient, 0)
  const airQ = (out, n) => select(out, float(0), airP.element(cl(...n))).mul(U.dt).div(rho * dx);
  const rhs = Fn(() => {
    const [i, j, k] = coordsOf(NX, NY), ijk = [i, j, k];
    const info = cInfo.element(instanceIndex);
    const isL = info.y.equal(LIQUID);
    const b = float(0).toVar(), diag = float(0).toVar(), bc = float(0).toVar(), airB = airP ? float(0).toVar() : null;
    If(isL, () => {
      const div = faceU(0, i.add(1), j, k).sub(faceU(0, i, j, k)).add(faceU(1, i, j.add(1), k)).sub(faceU(1, i, j, k)).add(faceU(2, i, j, k.add(1))).sub(faceU(2, i, j, k));
      const surfaceCell = float(0).toVar();
      for (let a = 0; a < 3; a++) for (const s of [-1, 1]) {
        const n = add3(ijk, a, s), out = s > 0 ? n[a].greaterThanEqual(D[a]) : n[a].lessThan(0);
        const nb = cInfo.element(cl(...n)), t = select(out, float(sideType(a, s)), nb.y), phiN = select(out, float(0.5), nb.z);
        If(t.equal(LIQUID), () => { diag.addAssign(1); });
        // (airPressure: the surface's pressure is the air's there, a Dirichlet value of the ghost fluid: to the right side)
        if (airP) If(t.equal(AIR), () => { const th = thetaOf(info.z, phiN); diag.addAssign(float(1).div(th)); surfaceCell.assign(1); airB.addAssign(airQ(out, n).div(th)); });
        else If(t.equal(AIR), () => { diag.addAssign(float(1).div(thetaOf(info.z, phiN))); surfaceCell.assign(1); });
      }
      // keeping the volume: crowded cells spread, and inside the liquid (away from the surface) thin ones close up, so the
      // density stays at its rest value on average (only spreading would let the liquid swell by its density's noise)
      const excess = (o.twoSided ?? true) ? select(surfaceCell.greaterThan(0.5), max(info.x.sub(1), 0), info.x.sub(1)) : max(info.x.sub(1), 0);
      b.assign(airP ? div.negate().add(airB) : div.negate());
      bc.assign(U.correction.mul(clamp(excess, -0.5, 1)).mul(dx).div(U.dt));
    });
    Kc.element(instanceIndex).assign(vec2(0, bc));
    const w = select(isL.and(diag.greaterThan(0)), diag, select(info.y.equal(SOLID), float(-1), float(0)));
    L[0].buf.element(instanceIndex).assign(vec4(0, b, 0, w));
    const cg = CG.element(instanceIndex);
    cg.assign(vec4(select(w.greaterThan(0), cg.x, float(0)), b, 0, 0));
  })().compute(NC);

  // ---- reductions on the GPU (dot products), and the scalars of conjugate gradients, kept there
  const T1 = 2048, T2 = 32;
  const part1 = instancedArray(T1, 'float'), part2 = instancedArray(T2, 'float');
  const S = instancedArray(16, 'float');   // 0 rz, 1 dq, 2 alpha, 3 beta, 4 rz0, 5 done, 6 iterations, 7 rz (last)
  const reduce = (term, finish) => [
    Fn(() => {
      const s = float(0).toVar();
      Loop({ start: int(instanceIndex), end: int(NC), type: 'int', condition: '<', update: T1, name: 'ri' }, ({ ri }) => { s.addAssign(term(ri)); });
      part1.element(instanceIndex).assign(s);
    })().compute(T1),
    Fn(() => {
      const s = float(0).toVar();
      Loop({ start: int(0), end: int(T1 / T2), type: 'int', condition: '<', name: 'rj' }, ({ rj }) => { s.addAssign(part1.element(int(instanceIndex).mul(T1 / T2).add(rj))); });
      part2.element(instanceIndex).assign(s);
    })().compute(T2),
    Fn(() => {
      const s = float(0).toVar();
      Loop({ start: int(0), end: int(T2), type: 'int', condition: '<', name: 'rk' }, ({ rk }) => { s.addAssign(part2.element(rk)); });
      finish(s);
    })().compute(1),
  ];
  const tol = uniform((o.tolerance ?? 1e-4) ** 2);
  const L0 = L[0].buf;
  const isLiq = id => L0.element(id).w.greaterThan(0);
  // r = b - A p (warm start), and the V-cycle's input
  const cgInit = Fn(() => {
    const [i, j, k] = coordsOf(NX, NY), me = CG.element(instanceIndex), w = L0.element(instanceIndex).w;
    If(w.greaterThan(0), () => {
      const Ap = w.mul(me.x).sub(nbSum(0, CG, [i, j, k], 'x'));
      const r = me.y.sub(Ap);
      me.y.assign(r);
      L0.element(instanceIndex).assign(vec4(0, r, 0, w));
    });
  })().compute(NC);
  const rzFirst = reduce(id => select(isLiq(id), CG.element(id).y.mul(L0.element(id).x), float(0)), s => { S.element(0).assign(s); S.element(4).assign(max(s, 1e-30)); S.element(5).assign(0); S.element(6).assign(0); S.element(7).assign(s); });
  const dFromZ = Fn(() => { const me = CG.element(instanceIndex); me.z.assign(select(isLiq(instanceIndex), L0.element(instanceIndex).x, float(0))); })().compute(NC);
  const Ad = Fn(() => {
    const [i, j, k] = coordsOf(NX, NY), me = CG.element(instanceIndex), w = L0.element(instanceIndex).w;
    me.w.assign(select(w.greaterThan(0), w.mul(me.z).sub(nbSum(0, CG, [i, j, k], 'z')), float(0)));
  })().compute(NC);
  const dq = reduce(id => CG.element(id).z.mul(CG.element(id).w), s => {
    S.element(1).assign(s);
    S.element(2).assign(select(S.element(5).greaterThan(0.5).or(abs(s).lessThan(1e-30)), float(0), S.element(0).div(s)));
  });
  const update = Fn(() => {
    const me = CG.element(instanceIndex), a = S.element(2), w = L0.element(instanceIndex).w;
    If(w.greaterThan(0), () => {
      me.x.addAssign(a.mul(me.z)); me.y.subAssign(a.mul(me.w));
      L0.element(instanceIndex).assign(vec4(0, me.y, 0, w));
    });
  })().compute(NC);
  const rzNext = reduce(id => select(isLiq(id), CG.element(id).y.mul(L0.element(id).x), float(0)), s => {
    const done = S.element(5).greaterThan(0.5).or(s.lessThan(tol.mul(S.element(4)))).toVar();
    S.element(3).assign(select(done, float(0), s.div(max(S.element(0), 1e-30))));
    S.element(0).assign(select(done, S.element(0), s));
    S.element(6).addAssign(select(S.element(5).greaterThan(0.5), float(0), float(1)));
    S.element(7).assign(s);
    S.element(5).assign(select(done, float(1), float(0)));
  });
  const dUpdate = Fn(() => {
    const me = CG.element(instanceIndex);
    If(isLiq(instanceIndex).and(S.element(5).lessThan(0.5)), () => { me.z.assign(L0.element(instanceIndex).x.add(S.element(3).mul(me.z))); });
  })().compute(NC);
  // multigrid as the solver: r = b - A p into the V-cycle, p += its correction
  const mgResidual = Fn(() => {
    const [i, j, k] = coordsOf(NX, NY), me = CG.element(instanceIndex), w = L0.element(instanceIndex).w;
    const r = select(w.greaterThan(0), me.y.sub(w.mul(me.x)).add(nbSum(0, CG, [i, j, k], 'x')), float(0));
    L0.element(instanceIndex).assign(vec4(0, r, 0, w));
  })().compute(NC);
  const mgDamp = uniform(o.damping ?? 0.6);
  const mgCorrect = Fn(() => { const me = CG.element(instanceIndex); If(isLiq(instanceIndex), () => { me.x.addAssign(L0.element(instanceIndex).x.mul(mgDamp)); }); })().compute(NC);
  const method = o.pressure ?? 'mgpcg', ITER = o.iterations ?? 16, CYCLES = o.cycles ?? 3;
  // the volume correction: crowded particles are moved apart (and thin ones inside together) by the gradient of a potential
  // solved like the pressure, which moves them but is never added to their velocity (Kugelstadt et al. 2019 solve for
  // positions; this is the same idea on the grid), so it adds no energy. It is local: a few Gauss-Seidel sweeps from zero
  // (which keep its sign where the right side has one; a coarse-grid correction can overshoot on such a local field).
  const kInit = Fn(() => { const w = L0.element(instanceIndex).w; L0.element(instanceIndex).assign(vec4(0, Kc.element(instanceIndex).y, 0, w)); })().compute(NC);
  const kStore = Fn(() => { Kc.element(instanceIndex).x.assign(select(isLiq(instanceIndex), L0.element(instanceIndex).x, float(0))); })().compute(NC);
  const correctionPasses = [kInit];
  for (let c = 0; c < (o.correctionSweeps ?? 4); c++) correctionPasses.push(levelPasses[0].red, levelPasses[0].black);
  correctionPasses.push(kStore);
  const solvePasses = [];
  // 'multigrid' (for pages): a few of the same conjugate-gradient steps from last step's pressure. (Damped V-cycles on their
  // own, as a stationary iteration, overshoot on some free surfaces and diverge; conjugate gradients never increase the error.)
  const steps = method === 'mgpcg' ? ITER : CYCLES;
  solvePasses.push(cgInit, ...vcycle, ...rzFirst, dFromZ);
  for (let it = 0; it < steps; it++) solvePasses.push(Ad, ...dq, update, ...vcycle, ...rzNext, dUpdate);
  void mgResidual; void mgCorrect;

  // ---- the pressure gradient on the faces (ghost fluid at the surface); faces next to liquid are now valid
  const gradient = c => Fn(() => {
    const [i, j, k] = coordsOf(FD[c][0], FD[c][1]), ijk = [i, j, k], f = int(instanceIndex).add(FO[c]);
    const lo = ijk[c], e = gF.element(f);
    const onEdge = lo.equal(0).or(lo.equal(D[c]));
    const A = cInfo.element(cl(...add3(ijk, c, -1))), B = cInfo.element(cl(i, j, k));
    const ta = typeAtNb(ijk, c, -1), tb = select(lo.equal(D[c]), float(sideType(c, 1)), B.y);
    const phiA = select(lo.equal(0), float(0.5), A.z), phiB = select(lo.equal(D[c]), float(0.5), B.z);
    const qa = select(ta.equal(LIQUID), CG.element(cl(...add3(ijk, c, -1))).x, float(0)), qb = select(tb.equal(LIQUID), CG.element(cl(i, j, k)).x, float(0));
    const fixed = ta.equal(SOLID).or(tb.equal(SOLID));
    const u = e.x.toVar();
    // (airPressure: the air side's pressure at the surface in place of 0)
    const airA = airP ? airQ(lo.equal(0), add3(ijk, c, -1)) : null, airBq = airP ? airQ(lo.equal(D[c]), ijk) : null;
    If(fixed.not(), () => {
      If(ta.equal(LIQUID).and(tb.equal(LIQUID)), () => { u.subAssign(qb.sub(qa)); })
        .ElseIf(ta.equal(LIQUID).and(tb.equal(AIR)), () => { u.subAssign((airP ? airBq.sub(qa) : qa.negate()).div(thetaOf(phiA, phiB))); })
        .ElseIf(ta.equal(AIR).and(tb.equal(LIQUID)), () => { u.subAssign((airP ? qb.sub(airA) : qb).div(thetaOf(phiB, phiA))); });
    });
    void onEdge;
    const valid = ta.equal(LIQUID).or(tb.equal(LIQUID));
    e.assign(vec4(u, e.y, select(valid, float(1), float(0)), e.w));
  })().compute(FN[c]);
  const gradientPasses = [0, 1, 2].map(gradient);

  // ---- extension: faces not next to liquid take the mean of their valid neighbours, layer by layer
  const LAYERS = 2;
  const extend = (c, src, dst) => Fn(() => {
    const [i, j, k] = coordsOf(FD[c][0], FD[c][1]), ijk = [i, j, k], f = int(instanceIndex).add(FO[c]);
    const me = src.element(f).toVar();
    If(me.z.lessThan(0.5), () => {
      const s = float(0).toVar(), n = float(0).toVar();
      for (let a = 0; a < 3; a++) for (const d of [-1, 1]) {
        const nn = add3(ijk, a, d), ok = nn[a].greaterThanEqual(0).and(nn[a].lessThan(FD[c][a]));
        If(ok, () => { const e = src.element(fid(c, ...nn)); If(e.z.greaterThan(0.5), () => { s.addAssign(e.x); n.addAssign(1); }); });
      }
      If(n.greaterThan(0), () => { me.x.assign(s.div(n)); me.z.assign(1); });
    });
    dst.element(f).assign(me);
  })().compute(FN[c]);
  const extendPasses = [];
  for (let l = 0; l < LAYERS; l++) for (let c = 0; c < 3; c++) extendPasses.push(extend(c, l % 2 ? gT : gF, l % 2 ? gF : gT));
  // (an even number of layers ends in gF)
  // the correction's face velocities, into the faces' third slot (the valid flag is not needed after the extension); at most
  // half a cell per substep
  const corrGradient = c => Fn(() => {
    const [i, j, k] = coordsOf(FD[c][0], FD[c][1]), ijk = [i, j, k], f = int(instanceIndex).add(FO[c]), lo = ijk[c];
    const A = cInfo.element(cl(...add3(ijk, c, -1))), B = cInfo.element(cl(i, j, k));
    const ta = typeAtNb(ijk, c, -1), tb = select(lo.equal(D[c]), float(sideType(c, 1)), B.y);
    const phiA = select(lo.equal(0), float(0.5), A.z), phiB = select(lo.equal(D[c]), float(0.5), B.z);
    const qa = select(ta.equal(LIQUID), Kc.element(cl(...add3(ijk, c, -1))).x, float(0)), qb = select(tb.equal(LIQUID), Kc.element(cl(i, j, k)).x, float(0));
    const u = float(0).toVar();
    If(ta.notEqual(SOLID).and(tb.notEqual(SOLID)), () => {
      If(ta.equal(LIQUID).and(tb.equal(LIQUID)), () => { u.assign(qa.sub(qb)); })
        .ElseIf(ta.equal(LIQUID).and(tb.equal(AIR)), () => { u.assign(qa.div(thetaOf(phiA, phiB))); })
        .ElseIf(ta.equal(AIR).and(tb.equal(LIQUID)), () => { u.assign(qb.negate().div(thetaOf(phiB, phiA))); });
    });
    const lim = U.dt.reciprocal().mul(0.5 * dx);
    gF.element(f).z.assign(clamp(u, lim.negate(), lim));
  })().compute(FN[c]);
  const corrGradientPasses = [0, 1, 2].map(corrGradient);

  // ---- viscosity (optional): implicit diffusion of each component over liquid faces, by Jacobi iterations
  const VISC_IT = 8;
  const viscous = (c, src, dst) => Fn(() => {
    const [i, j, k] = coordsOf(FD[c][0], FD[c][1]), ijk = [i, j, k], f = int(instanceIndex).add(FO[c]);
    const me = src.element(f).toVar(), a0 = gF.element(f).x;   // (the right side is the velocity before diffusion, kept in gF)
    const alpha = U.viscosity.mul(U.dt).div(dx * dx);
    const A = cInfo.element(cl(...add3(ijk, c, -1))).y, B = cInfo.element(cl(i, j, k)).y;
    If(A.equal(LIQUID).and(B.equal(LIQUID)), () => {
      const s = float(0).toVar(), n = float(0).toVar();
      for (let a = 0; a < 3; a++) for (const d of [-1, 1]) {
        const nn = add3(ijk, a, d), ok = nn[a].greaterThanEqual(0).and(nn[a].lessThan(FD[c][a]));
        If(ok, () => { s.addAssign(src.element(fid(c, ...nn)).x); n.addAssign(1); });
      }
      me.x.assign(a0.add(alpha.mul(s)).div(float(1).add(alpha.mul(n))));
    });
    dst.element(f).assign(me);
  })().compute(FN[c]);
  let gT2buf = null;
  const viscPasses = [];
  if (o.viscosity > 0) {
    for (let c = 0; c < 3; c++) viscPasses.push(copyFaces(c, gF, gT));
    for (let it = 0; it < VISC_IT; it++) for (let c = 0; c < 3; c++) viscPasses.push(viscous(c, it % 2 ? gT2() : gT, it % 2 ? gT : gT2()));
    for (let c = 0; c < 3; c++) viscPasses.push(copyFacesX(c, gT, gF));
  }
  function gT2() { return gT2buf ??= instancedArray(NF, 'vec4'); }
  function copyFaces(c, a, b) { return Fn(() => { const f = int(instanceIndex).add(FO[c]); b.element(f).assign(a.element(f)); })().compute(FN[c]); }
  function copyFacesX(c, a, b) { return Fn(() => { const f = int(instanceIndex).add(FO[c]); b.element(f).x.assign(a.element(f).x); })().compute(FN[c]); }

  // ---- grid to particles, and moving them
  // trilinear sample of a face component at a cell-units position: value, and for APIC its gradient (world units)
  const sampleFaces = (c, x, which) => {
    const g = x.sub(vec3(...FOFF[c])), b = floor(g), f = g.sub(b).toVar(), bi = ivec3(b).toVar();
    const val = float(0).toVar(), old = float(0).toVar(), grad = vec3(0).toVar(), corr = float(0).toVar();
    for (const [a, bb, d] of [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]]) {
      const ii = clamp(bi.x.add(a), 0, FD[c][0] - 1), jj = clamp(bi.y.add(bb), 0, FD[c][1] - 1), kk = clamp(bi.z.add(d), 0, FD[c][2] - 1);
      const wx = a ? f.x : float(1).sub(f.x), wy = bb ? f.y : float(1).sub(f.y), wz = d ? f.z : float(1).sub(f.z);
      const e = gF.element(fid(c, ii, jj, kk));
      val.addAssign(e.x.mul(wx).mul(wy).mul(wz));
      if (which.old) old.addAssign(e.y.mul(wx).mul(wy).mul(wz));
      if (which.corr) corr.addAssign(e.z.mul(wx).mul(wy).mul(wz));
      if (which.grad) grad.addAssign(vec3(wy.mul(wz).mul(a ? 1 : -1), wx.mul(wz).mul(bb ? 1 : -1), wx.mul(wy).mul(d ? 1 : -1)).mul(e.x.div(dx)));
    }
    return { val, old, grad, corr };
  };
  const velAtCell = x => vec3(sampleFaces(0, x, {}).val, sampleFaces(1, x, {}).val, sampleFaces(2, x, {}).val);
  const R_P = 0.25 * dx;   // particles keep this far from solids
  const g2p = Fn(() => {
    const P = pPos.element(instanceIndex);
    If(P.w.greaterThan(0.5), () => {
      const x = toCell(P.xyz).toVar();
      const su = sampleFaces(0, x, { old: true, grad: apic }), sv = sampleFaces(1, x, { old: true, grad: apic }), sw = sampleFaces(2, x, { old: true, grad: apic });
      const vPic = vec3(su.val, sv.val, sw.val).toVar(), V = pVel.element(instanceIndex);
      const v = vec3(0).toVar();
      if (apic) {
        v.assign(vPic);
        pC.element(int(instanceIndex).mul(3)).assign(vec4(su.grad, pC.element(int(instanceIndex).mul(3)).w)); pC.element(int(instanceIndex).mul(3).add(1)).assign(vec4(sv.grad, 0)); pC.element(int(instanceIndex).mul(3).add(2)).assign(vec4(sw.grad, 0));
      } else {
        const vFlip = V.xyz.add(vPic.sub(vec3(su.old, sv.old, sw.old)));
        v.assign(mix(vPic, vFlip, U.flip));
      }
      // move: through the grid's new velocity at the midpoint, at most cfl cells a substep. A particle that only gravity
      // accelerated this substep (spray, a stream in the air: the grid's change at it is g dt) moves by the mean of its old and
      // new velocity instead, which is exact for constant acceleration (it falls on its parabola); one the pressure holds up
      // keeps the projected velocity, which keeps the liquid incompressible.
      const mid = x.add(vPic.mul(U.dt.mul(0.5).div(dx)));
      const vOld = vec3(su.old, sv.old, sw.old), acc = vPic.sub(vOld).div(U.dt);
      const free = clamp(float(1).sub(length(acc.sub(U.gravity)).div(length(U.gravity).mul(0.2).add(1e-6))), 0, 1);
      const vm = velAtCell(mid).sub(U.gravity.mul(U.dt.mul(0.5).mul(free))).toVar(), sp = length(vm), vmax = U.cfl.mul(dx).div(U.dt);
      vm.mulAssign(min(float(1), vmax.div(max(sp, 1e-6))));
      vm.addAssign(vec3(sampleFaces(0, x, { corr: true }).corr, sampleFaces(1, x, { corr: true }).corr, sampleFaces(2, x, { corr: true }).corr));   // the volume correction moves, never pushes
      const X = P.xyz.add(vm.mul(U.dt)).toVar();
      // obstacles (a signed-distance volume) and bodies push the particle out, and stop its motion into them
      if (hasSdf) {
        const sd = o.sdf.tsl.distance(X);
        If(sd.lessThan(R_P), () => { const n = o.sdf.tsl.normal(X); X.addAssign(n.mul(float(R_P).sub(sd))); v.subAssign(n.mul(min(dot(v, n), 0))); });
      }
      if (MAXB && !o.sided) {
        Loop({ start: int(0), end: U.nBodies, type: 'int', condition: '<', name: 'gb' }, ({ gb }) => {
          If(bodyNear(gb, X, dx), () => {
            const sd = bodySdf(gb, X);
            If(sd.lessThan(R_P), () => {
              const n = bodyNormal(gb, X), vb = bodyVelAt(gb, X), rel = dot(v.sub(vb), n);
              X.addAssign(n.mul(float(R_P).sub(sd))); v.subAssign(n.mul(min(rel, 0)));
            });
          });
        });
      }
      // (o.sided: each particle is put back out on the side of a body it came from, judged from where it was before the move,
      // not through the nearest face: a wall or a shard thinner than a cell can then not be crossed, nor a particle pushed out
      // through its far side)
      if (MAXB && o.sided) {
        Loop({ start: int(0), end: U.nBodies, type: 'int', condition: '<', name: 'gb' }, ({ gb }) => {
          If(bodyNear(gb, X, dx), () => {
            const sd = bodySdf(gb, X);
            If(sd.lessThan(R_P), () => {
              const c = bodies.element(gb.mul(5)), q = bodies.element(gb.mul(5).add(1)), h = bodies.element(gb.mul(5).add(2));
              const lp1 = qrot(qinv(q), X.sub(c.xyz)).toVar(), lp0 = qrot(qinv(q), P.xyz.sub(c.xyz)), d0 = abs(lp0).sub(h.xyz), d1 = abs(lp1).sub(h.xyz);
              const was = max(d0.x, max(d0.y, d0.z)).greaterThan(h.w.negate()), d = select(was, d0, d1), ls = select(was, lp0, lp1);
              const ax = d.x.greaterThanEqual(d.y).and(d.x.greaterThanEqual(d.z)), ay = ax.not().and(d.y.greaterThanEqual(d.z));
              const e = select(ax, vec3(1, 0, 0), select(ay, vec3(0, 1, 0), vec3(0, 0, 1))), side = select(dot(ls, e).greaterThanEqual(0), float(1), float(-1));
              const out = dot(h.xyz, e).add(h.w).add(R_P), now = dot(lp1, e).mul(side);
              If(now.lessThan(out), () => {
                lp1.addAssign(e.mul(side.mul(out.sub(now))));
                X.assign(c.xyz.add(qrot(q, lp1)));
                const n = qrot(q, e.mul(side)), vb = bodyVelAt(gb, X), rel = dot(v.sub(vb), n);
                v.subAssign(n.mul(min(rel, 0)));
              });
            });
          });
        });
      }
      if (gr) { const gy = groundAt(X).add(R_P); If(X.y.lessThan(gy), () => { X.y.assign(gy); v.y.assign(max(v.y, 0)); }); }
      // the domain: walls hold the particle in, open sides let it go
      const lo = U.origin, hi = U.origin.add(vec3(NX * dx, NY * dx, NZ * dx));
      const gone = float(0).toVar();
      for (let a = 0; a < 3; a++) {
        const comp = q => (a === 0 ? q.x : a === 1 ? q.y : q.z);
        const m = R_P * 0.5;
        if (sideKind(a, -1) === 'wall') { If(comp(X).lessThan(comp(lo).add(m)), () => { comp(X).assign(comp(lo).add(m)); If(comp(v).lessThan(0), () => { comp(v).assign(0); }); }); }
        else If(comp(X).lessThan(comp(lo)), () => { gone.assign(1); });
        if (sideKind(a, 1) === 'wall') { If(comp(X).greaterThan(comp(hi).sub(m)), () => { comp(X).assign(comp(hi).sub(m)); If(comp(v).greaterThan(0), () => { comp(v).assign(0); }); }); }
        else If(comp(X).greaterThan(comp(hi)), () => { gone.assign(1); });
      }
      atomicMax(ctr.element(4), int(min(length(v), 1e5).mul(1000)));
      If(gone.greaterThan(0.5), () => {
        const t = atomicAdd(ctr.element(0), int(1));
        freeIdx.element(t).assign(int(instanceIndex));
        atomicAdd(ctr.element(1), int(1));
        P.assign(vec4(0, -1e4, 0, 0));
      }).Else(() => {
        P.assign(vec4(X, 1));
        V.assign(vec4(v, V.w.add(U.dt)));
      });
    });
  })().compute(NP);

  // ---- bodies: the liquid's push. Pressure in each cell (liquid: solved; a body's cell next to liquid: the pressure the
  // boundary condition implies, q_s = q_n +- (u* - u_solid) on each face it shares with liquid, averaged); then over the
  // faces, p times the change in the body's occupancy across the face (theta = clamp(0.5 - sdf / dx, 0, 1)), which sums
  // to the integral of p n over its surface, continuous as it moves
  const pExt = MAXB ? instancedArray(NC, 'vec2') : null;
  const ghostPass = MAXB ? Fn(() => {
    const [i, j, k] = coordsOf(NX, NY), ijk = [i, j, k], me = cInfo.element(instanceIndex);
    const val = float(0).toVar(), has = float(0).toVar();
    If(me.y.equal(LIQUID), () => { val.assign(CG.element(instanceIndex).x); has.assign(1); })
      .ElseIf(me.y.equal(SOLID), () => {
        const s = float(0).toVar(), n = float(0).toVar();
        for (let a = 0; a < 3; a++) for (const d of [-1, 1]) {
          const nn = add3(ijk, a, d);
          If(inside(...nn), () => {
            const id = cid(...nn);
            If(cInfo.element(id).y.equal(LIQUID), () => {
              // the face between this cell and the liquid one: on our + side if d < 0
              const fi = d > 0 ? fid(a, ...nn) : fid(a, ...ijk), e = gF.element(fi);
              const ustar = e.y.add((a === 0 ? U.gravity.x : a === 1 ? U.gravity.y : U.gravity.z).mul(U.dt));
              const jump = select(e.w.greaterThan(1e-5), ustar.sub(e.x), float(0));
              s.addAssign(CG.element(id).x.add(d < 0 ? jump : jump.negate())); n.addAssign(1);
            });
          });
        }
        If(n.greaterThan(0), () => { val.assign(max(s.div(n), 0)); has.assign(1); });
      });
    pExt.element(instanceIndex).assign(vec2(val, has));
  })().compute(NC) : null;
  const forcePass = c => Fn(() => {
    const [i, j, k] = coordsOf(FD[c][0], FD[c][1]), ijk = [i, j, k], lo = ijk[c];
    If(lo.greaterThan(0).and(lo.lessThan(D[c])), () => {
      const a = cid(...add3(ijk, c, -1)), b = cid(i, j, k);
      const xa = cellCentre(...add3(ijk, c, -1)).toVar(), xb = cellCentre(i, j, k).toVar(), xf = xa.add(xb).mul(0.5).toVar();
      const ea = pExt.element(a), eb = pExt.element(b), hasAny = ea.y.add(eb.y);
      If(hasAny.greaterThan(0), () => {
        const pf = ea.x.mul(ea.y).add(eb.x.mul(eb.y)).div(hasAny).mul(rho * dx).div(U.dt).toVar();   // Pa
        Loop({ start: int(0), end: U.nBodies, type: 'int', condition: '<', name: 'fb' }, ({ fb }) => {
          If(bodyNear(fb, xf, dx * 2), () => {
            const ta = clamp(float(0.5).sub(bodySdf(fb, xa).div(dx)), 0, 1), tb = clamp(float(0.5).sub(bodySdf(fb, xb).div(dx)), 0, 1);
            const F = pf.mul(tb.sub(ta)).mul(dx * dx);   // along axis c
            If(abs(F).greaterThan(0), () => {
              const Fv = vec3(c === 0 ? F : 0, c === 1 ? F : 0, c === 2 ? F : 0).toVar();
              const r = xf.sub(bodies.element(fb.mul(5)).xyz), T = cross(r, Fv);
              const base = fb.mul(8);
              atomicAdd(bodyAcc.element(base), fix(Fv.x, FPF)); atomicAdd(bodyAcc.element(base.add(1)), fix(Fv.y, FPF)); atomicAdd(bodyAcc.element(base.add(2)), fix(Fv.z, FPF));
              atomicAdd(bodyAcc.element(base.add(3)), fix(T.x, FPF)); atomicAdd(bodyAcc.element(base.add(4)), fix(T.y, FPF)); atomicAdd(bodyAcc.element(base.add(5)), fix(T.z, FPF));
            });
          });
        });
      });
    });
  })().compute(FN[c]);
  // skin drag: each liquid cell touching a body pulls it toward the liquid's velocity (0.5 rho Cd |u_rel| u_rel per face)
  const dragPass = MAXB ? Fn(() => {
    const [i, j, k] = coordsOf(NX, NY), ijk = [i, j, k], me = cInfo.element(instanceIndex);
    If(me.y.equal(LIQUID), () => {
      const x = cellCentre(i, j, k).toVar();
      Loop({ start: int(0), end: U.nBodies, type: 'int', condition: '<', name: 'db' }, ({ db }) => {
        If(bodyNear(db, x, dx * 2), () => {
          const sd = bodySdf(db, x);
          If(sd.lessThan(dx), () => {
            const ul = vec3(faceU(0, i, j, k).add(faceU(0, i.add(1), j, k)), faceU(1, i, j, k).add(faceU(1, i, j.add(1), k)), faceU(2, i, j, k).add(faceU(2, i, j, k.add(1)))).mul(0.5);
            const rel = ul.sub(bodyVelAt(db, x)), Fv = rel.mul(length(rel)).mul(U.drag.mul(0.5 * rho * dx * dx)).toVar();
            const r = x.sub(bodies.element(db.mul(5)).xyz), T = cross(r, Fv), base = db.mul(8);
            atomicAdd(bodyAcc.element(base), fix(Fv.x, FPF)); atomicAdd(bodyAcc.element(base.add(1)), fix(Fv.y, FPF)); atomicAdd(bodyAcc.element(base.add(2)), fix(Fv.z, FPF));
            atomicAdd(bodyAcc.element(base.add(3)), fix(T.x, FPF)); atomicAdd(bodyAcc.element(base.add(4)), fix(T.y, FPF)); atomicAdd(bodyAcc.element(base.add(5)), fix(T.z, FPF));
          });
        });
      });
    });
    void ijk;
  })().compute(NC) : null;
  const bodyClear = MAXB ? Fn(() => { atomicStore(bodyAcc.element(instanceIndex), int(0)); })().compute(MAXB * 8) : null;
  const bodyPasses = MAXB ? [ghostPass, ...[0, 1, 2].map(forcePass), dragPass] : [];

  // ---- making particles: a lattice filling a shape (box, sphere, or a box clipped by the obstacles), or random points in a
  // box or a disc (a jet's nozzle) at a velocity. Free slots come off the free list on the GPU.
  const E = {
    lo: uniform(new THREE.Vector3()), n: uniform(new THREE.Vector3()), count: uniform(0, 'int'), shape: uniform(0, 'int'),
    centre: uniform(new THREE.Vector3()), radius: uniform(0), half: uniform(new THREE.Vector3()), axis: uniform(new THREE.Vector3(0, 1, 0)),
    vel: uniform(new THREE.Vector3()), velSpread: uniform(0), jitter: uniform(0.5), seed: uniform(0), depth: uniform(0),
  };
  const rnd = j => hash(float(instanceIndex).mul(1.6180339).add(E.seed.mul(97.13)).add(j * 13.37));
  const takeSlot = () => {
    const old = atomicSub(ctr.element(0), int(1)).toVar();
    return { ok: old.greaterThan(0), slot: freeIdx.element(max(old.sub(1), 0)).toVar() };
  };
  // (a particle's id comes from where it is made, which the GPU's order of work never changes, unlike its slot)
  const idOf = p => floor(hash(floatBitsToUint(p.x).bitXor(floatBitsToUint(p.y).mul(uint(0x9e3779b1))).bitXor(floatBitsToUint(p.z).mul(uint(0x85ebca77)))).mul(ID_RANGE));
  const write = (slot, p, v) => {
    pPos.element(slot).assign(vec4(p, 1)); pVel.element(slot).assign(vec4(v, 0));
    const b = slot.mul(3); pC.element(b).assign(vec4(0, 0, 0, idOf(p))); pC.element(b.add(1)).assign(vec4(0)); pC.element(b.add(2)).assign(vec4(0));
    atomicAdd(ctr.element(3), int(1));
  };
  const inDomain = p => { const q = toCell(p); return q.x.greaterThanEqual(0).and(q.y.greaterThanEqual(0)).and(q.z.greaterThanEqual(0)).and(q.x.lessThan(NX)).and(q.y.lessThan(NY)).and(q.z.lessThan(NZ)); };
  const freeOfSolids = p => {
    let ok = cStatic.element(cl(...['x', 'y', 'z'].map(a => int(floor(toCell(p)[a]))))).lessThan(0.5);
    if (MAXB) {
      const clear = float(1).toVar();
      Loop({ start: int(0), end: U.nBodies, type: 'int', condition: '<', name: 'eb' }, ({ eb }) => { If(bodySdf(eb, p).lessThan(R_P), () => { clear.assign(0); }); });
      ok = ok.and(clear.greaterThan(0.5));
    }
    return ok;
  };
  const fillPass = Fn(() => {
    If(int(instanceIndex).lessThan(E.count), () => {
      const id = int(instanceIndex), nx = int(E.n.x), ny = int(E.n.y), k = id.div(nx.mul(ny)), r = id.sub(k.mul(nx.mul(ny))), j = r.div(nx), i = r.mod(nx);
      const jit = vec3(rnd(1), rnd(2), rnd(3)).sub(0.5).mul(E.jitter);
      const p = E.lo.add(vec3(float(i), float(j), float(k)).add(0.5).add(jit).mul(spacing)).toVar();
      const inShape = E.shape.notEqual(1).or(length(p.sub(E.centre)).lessThan(E.radius));
      const inBox = inDomain(p);
      If(inShape.and(inBox).and(freeOfSolids(p)), () => {
        const s = takeSlot();
        If(s.ok, () => { write(s.slot, p, E.vel); });
      });
    });
  })().compute(o.fillBatch ?? 1 << 20);
  // random points: shape 0 a box (centre, half), shape 2 a disc (centre, radius, axis) swept along the axis by depth (a jet:
  // what left the nozzle during the substep, already past it)
  const emitPass = Fn(() => {
    If(int(instanceIndex).lessThan(E.count), () => {
      const p = vec3(0).toVar();
      If(E.shape.equal(2), () => {
        const ax = normalize(E.axis), t1 = normalize(cross(ax, select(abs(ax.y).lessThan(0.9), vec3(0, 1, 0), vec3(1, 0, 0)))), t2 = cross(ax, t1);
        const a = rnd(1).mul(Math.PI * 2), rr = sqrt(rnd(2)).mul(E.radius);
        p.assign(E.centre.add(t1.mul(rr.mul(a.cos()))).add(t2.mul(rr.mul(a.sin()))).add(ax.mul(rnd(3).mul(E.depth))));
      }).Else(() => { p.assign(E.centre.add(vec3(rnd(1), rnd(2), rnd(3)).mul(2).sub(1).mul(E.half))); });
      const inBox = inDomain(p);
      If(inBox.and(freeOfSolids(p)), () => {
        const s = takeSlot();
        If(s.ok, () => { write(s.slot, p, E.vel.add(vec3(rnd(4), rnd(5), rnd(6)).sub(0.5).mul(E.velSpread.mul(2)))); });
      });
    });
  })().compute(o.emitBatch ?? 1 << 16);
  const fixTop = Fn(() => { const t = atomicLoad(ctr.element(0)); If(t.lessThan(0), () => { atomicStore(ctr.element(0), int(0)); }); })().compute(1);

  // ---- hooks: other modules (coupling, whitewater) add passes at these points of a substep
  // (substep: CPU callbacks before each substep; afterForces, afterProject, afterMove: GPU passes)
  const hooks = { substep: [], afterForces: [], afterProject: [], afterMove: [], perStep: [] };
  let substepCount = 0, seed = 0, stepped = false, touched = false;   // (touched: the counters are on the GPU)
  function substepPasses() {
    return [p2g, classify, ...normalizePasses, ...hooks.afterForces, ...viscPasses, rhs, ...buildPasses, ...solvePasses, ...gradientPasses, ...(MAXB ? bodyPasses : []), ...hooks.afterProject, ...extendPasses, ...correctionPasses, ...corrGradientPasses, g2p, ...hooks.afterMove];
  }
  let cached = null, cachedKey = '', lastSpeed = 0, speedPending = false;
  const speedReset = Fn(() => { atomicStore(ctr.element(4), int(0)); })().compute(1);
  // substeps: a number, or 'auto': enough that the fastest particle of the last step moves at most cfl cells per substep
  // (between o.minSubsteps and o.maxSubsteps); the speed is read back without waiting, so it lags a step in a page
  function substepsFor(dt) { return Math.min(o.maxSubsteps ?? 24, Math.max(o.minSubsteps ?? 1, Math.ceil(lastSpeed * 1.1 * dt / ((o.cfl ?? 1) * dx)))); }
  // (more (opt-in): this call goes on with the frame the call before began: the bodies' force sums and the fastest speed are
  // the whole frame's, as if its substeps had been one call's; for who needs the CPU between a frame's substeps)
  function step(dt, substeps = 1, { more = false } = {}) {
    if (substeps === 'auto') substeps = substepsFor(dt);
    const key = `${hooks.afterForces.length},${hooks.afterProject.length},${hooks.afterMove.length}`;
    if (key !== cachedKey) { cached = substepPasses(); cachedKey = key; }
    U.dt.value = dt / substeps;
    if (!more) renderer.compute(MAXB ? [bodyClear, speedReset] : speedReset);
    touched = true;
    for (const fn of hooks.perStep) fn(dt);
    for (let s = 0; s < substeps; s++) {
      for (const fn of hooks.substep) fn(dt / substeps);
      renderer.compute(cached);
      U.time.value += dt / substeps;
    }
    substepCount = more ? substepCount + substeps : substeps; stepped = true;
    if (!speedPending && touched) { speedPending = true; renderer.getArrayBufferAsync(ctr.value).then(b => { lastSpeed = new Int32Array(b)[4] / 1000; speedPending = false; }); }
  }

  // ---- setting up and adding liquid
  function fill(spec) {
    // a box (min, max) or a sphere (centre, radius), filled on the lattice of the rest spacing (jittered), at a velocity
    const B = o.fillBatch ?? 1 << 20, { lo, n, total } = fillLattice(spec, spacing, B);
    E.lo.value.set(...lo); E.n.value.set(n[0], n[1], n[2]); E.shape.value = spec.sphere ? 1 : 0; E.jitter.value = spec.jitter ?? 0.5;
    if (spec.sphere) { E.centre.value.set(...spec.sphere.centre); E.radius.value = spec.sphere.radius; }
    E.vel.value.set(...(spec.velocity ?? [0, 0, 0]));
    // (a fill takes at most the capacity's particles: a lattice of more than eight times that (a sphere's box is under twice
    // its volume) is refused, as is one that is not a count, before anything is dispatched)
    if (!(total <= 8 * NP + B)) throw new Error(`fill: ${total} lattice points, more than eight times the ${NP} particles this liquid may hold (fill a smaller box, or give it a larger capacity)`);
    // (a lattice of no points dispatches nothing; it takes the draw of the seed its dispatch took, so the fills after it are
    // jittered as they were)
    if (total === 0) { seed = (seed + 1) % 100003; return 0; }
    // (a lattice past what one dispatch fills is filled a block at a time: whole layers of it, or rows of a layer, or runs of
    // a row, each block's corner on the same lattice, so every point is where one fill of the whole would put it)
    const blocks = [];
    if (total <= B) blocks.push([[0, 0, 0], n]);
    else {
      const [n0, n1, n2] = n;
      const dz = Math.max(1, Math.floor(B / (n0 * n1))), dy = Math.max(1, Math.min(n1, Math.floor(B / n0))), dX = Math.min(n0, B);
      for (let k = 0; k < n2; k += dz) {
        if (n0 * n1 <= B) { blocks.push([[0, 0, k], [n0, n1, Math.min(dz, n2 - k)]]); continue; }
        for (let j = 0; j < n1; j += dy) {
          if (n0 <= B) { blocks.push([[0, j, k], [n0, Math.min(dy, n1 - j), 1]]); continue; }
          for (let i = 0; i < n0; i += dX) blocks.push([[i, j, k], [Math.min(dX, n0 - i), 1, 1]]);
        }
      }
    }
    for (const [at, size] of blocks) {
      E.lo.value.set(...lo.map((v, c) => v + at[c] * spacing)); E.n.value.set(size[0], size[1], size[2]);
      E.count.value = size[0] * size[1] * size[2]; E.seed.value = (seed = (seed + 1) % 100003) + 0.5;
      renderer.compute([fillPass, fixTop]); touched = true;
    }
    return total;
  }
  function emit(spec) {
    // n particles at random in a box ({ centre, half }) or a disc ({ centre, radius, axis, depth }), at a velocity
    // (never more than the capacity's particles in one call: no more slots than that are ever free)
    let left = Math.min(NP, Math.max(0, Math.floor(spec.n ?? 0)));
    const B = o.emitBatch ?? 1 << 16;
    while (left > 0) {
      const n = Math.min(left, B);
      E.count.value = n; E.seed.value = (seed = (seed + 1) % 100003) + 0.5;
      E.shape.value = spec.radius !== undefined ? 2 : 0;
      E.centre.value.set(...spec.centre); E.half.value.set(...(spec.half ?? [0, 0, 0])); E.radius.value = spec.radius ?? 0;
      E.axis.value.set(...(spec.axis ?? [0, 1, 0])); E.depth.value = spec.depth ?? 0;
      E.vel.value.set(...(spec.velocity ?? [0, 0, 0])); E.velSpread.value = spec.velocitySpread ?? 0;
      renderer.compute([emitPass, fixTop]); touched = true;
      left -= n;
    }
  }
  // particles from the CPU, before anything else has run: pos [x, y, z] * n (world), vel likewise (optional). Replaces all.
  function setParticles(pos, vel = null) {
    if (stepped) throw new Error('setParticles: only before the first step');
    const n = pos.length / 3;
    if (n > NP) throw new Error(`setParticles: ${n} particles, the capacity is ${NP}`);
    const pa = pPos.value.array, va = pVel.value.array, fa = freeIdx.value.array, ca = ctr.value.array;
    pa.fill(0); va.fill(0);
    const Ca = pC.value.array; Ca.fill(0);
    for (let i = 0; i < n; i++) Ca[i * 12 + 3] = i % ID_RANGE;
    for (let i = 0; i < n; i++) { pa.set([pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2], 1], i * 4); if (vel) va.set([vel[i * 3], vel[i * 3 + 1], vel[i * 3 + 2], 0], i * 4); }
    for (let k = 0; k < NP - n; k++) fa[k] = NP - 1 - k;
    ca[0] = NP - n; ca[3] = n;
    for (const b of [pPos, pVel, pC, freeIdx, ctr]) b.value.needsUpdate = true;
  }
  // a jet: a disc of radius r at `centre` pointing along `velocity`; per step it adds the volume that flowed through it
  const jets = [];
  function addJet(spec) {
    const j = { ...spec, carry: 0, on: spec.on ?? true };
    jets.push(j);
    return j;
  }
  hooks.substep.push(h => {
    let nj = 0;
    for (const j of jets) { if (!j.on || nj >= MAXJ) continue; jetU.array[nj * 2].set(...j.centre, j.radius); jetU.array[nj * 2 + 1].set(...j.velocity, 1); nj++; }
    nJets.value = nj;
    for (const j of jets) {
      if (!j.on) continue;
      const v = j.velocity, sp = Math.hypot(...v);
      j.carry += Math.PI * j.radius ** 2 * sp * h / Vp;
      const n = Math.floor(j.carry); j.carry -= n;
      if (n > 0) emit({ centre: j.centre, radius: j.radius, axis: v.map(x => x / sp), depth: sp * h, velocity: v, n });
    }
  });

  // ---- bodies from the CPU (a rigid solver's state), forces back
  const bodyCPU = MAXB ? new Float32Array(MAXB * 20) : null;
  function setBodies(list) {
    if (!MAXB) throw new Error('setBodies: create the liquid with maxBodies > 0');
    if (list.length > MAXB) throw new Error(`setBodies: ${list.length} bodies, at most ${MAXB}`);
    const a = bodies.value.array;
    list.forEach((b, k) => {
      const h = b.halfExtents ?? [0, 0, 0], r = b.radius ?? 0, q = b.quaternion ?? [0, 0, 0, 1], v = b.velocity ?? [0, 0, 0], w = b.angular ?? [0, 0, 0];
      a.set([...b.position, 0, ...q, ...h, r, ...v, Math.hypot(...h) + r, ...w, 0], k * 20);
    });
    bodies.value.needsUpdate = true;
    U.nBodies.value = list.length;
    void bodyCPU;
  }
  async function readBodyForces() {
    if (!MAXB) return [];
    const a = new Int32Array(await renderer.getArrayBufferAsync(bodyAcc.value)), n = U.nBodies.value, k = Math.max(1, substepCount);
    return Array.from({ length: n }, (_, b) => ({ force: [0, 1, 2].map(c => a[b * 8 + c] / FPF / k), torque: [3, 4, 5].map(c => a[b * 8 + c] / FPF / k) }));
  }

  // ---- moving the region: a new corner (its obstacles from the ground or sdf found again there), every particle cleared.
  // For small regions that follow the camera (say, the downspouts nearest it): moving costs no new shaders.
  function relocate(newOrigin) {
    for (let c = 0; c < 3; c++) origin[c] = newOrigin[c];
    U.origin.value.set(...origin);
    const a = cStatic.value.array; a.fill(0);
    if (o.solid) a.set(o.solid);
    for (let k = 0; k < NZ; k++) for (let i = 0; i < NX; i++) {
      const x = origin[0] + (i + 0.5) * dx, z = origin[2] + (k + 0.5) * dx, gy = gr ? groundCPU(x, z) : -Infinity;
      for (let j = 0; j < NY; j++) { const y = origin[1] + (j + 0.5) * dx; if (y < gy || (hasSdf && o.sdf.distanceAt(x, y, z) < 0)) a[i + NX * (j + NY * k)] = 1; }
    }
    cStatic.value.needsUpdate = true;
    const pa = pPos.value.array, fa = freeIdx.value.array, ca = ctr.value.array;
    pa.fill(0); for (let i = 0; i < NP; i++) pa[i * 4 + 1] = -1e4;
    for (let k = 0; k < NP; k++) fa[k] = NP - 1 - k;
    ca.fill(0); ca[0] = NP;
    for (const b of [pPos, freeIdx, ctr]) b.value.needsUpdate = true;
    for (const j of jets) j.carry = 0;
  }

  // ---- reading back
  async function readback() {
    // (before any pass has run the particles are only on the CPU: set by setParticles, nothing on the GPU to read)
    const get = async b => (touched ? new Float32Array(await renderer.getArrayBufferAsync(b.value)) : Float32Array.from(b.value.array));
    const [pos, vel] = await Promise.all([get(pPos), get(pVel)]);
    return { pos, vel };
  }
  async function readGrid() {
    const get = async b => (stepped ? new Float32Array(await renderer.getArrayBufferAsync(b.value)) : new Float32Array(b.value.array.length));
    const [info, cg, faces, l0, kc] = await Promise.all([get(cInfo), get(CG), get(gF), get(L0), get(Kc)]);
    return { info, cg, faces, l0, kc, pressureScale: rho * dx / U.dt.value };
  }
  async function stats() {
    // (the counters are on the GPU once any pass has used them: this module's, or a coupling module's)
    let c; try { c = new Int32Array(await renderer.getArrayBufferAsync(ctr.value)); } catch { c = Int32Array.from(ctr.value.array); }
    const s = stepped ? new Float32Array(await renderer.getArrayBufferAsync(S.value)) : new Float32Array(16);
    lastSpeed = c[4] / 1000;
    return { alive: NP - c[0], free: c[0], left: c[1], removed: c[2], spawned: c[3], volume: (NP - c[0]) * Vp, maxSpeed: c[4] / 1000, substeps: substepCount, cg: { iterations: s[6], rz: s[7], rz0: s[4], done: s[5] } };
  }
  // the liquid's velocity and density anywhere: TSL nodes of a world position, for other solvers and for drawing
  const velocityNode = p => velAtCell(toCell(p));
  const densityNode = p => {
    const g = toCell(p).sub(0.5), b = floor(g), f = g.sub(b), bi = ivec3(b);
    const at = (a, bb, d) => cInfo.element(cl(bi.x.add(a), bi.y.add(bb), bi.z.add(d))).x;
    const x00 = mix(at(0, 0, 0), at(1, 0, 0), f.x), x10 = mix(at(0, 1, 0), at(1, 1, 0), f.x), x01 = mix(at(0, 0, 1), at(1, 0, 1), f.x), x11 = mix(at(0, 1, 1), at(1, 1, 1), f.x);
    return mix(mix(x00, x10, f.y), mix(x01, x11, f.y), f.z);
  };

  // the air's pressure (airPressure): Pa above the ambient per cell (x fastest, then y, then z), held until set again
  function setAirPressure(pa) {
    if (!airP) throw new Error('createLiquid: setAirPressure needs airPressure: true');
    if (pa.length !== NC) throw new Error(`setAirPressure: ${pa.length} values for ${NC} cells`);
    airP.value.array.set(pa); airP.value.needsUpdate = true;
  }

  return {
    NX, NY, NZ, NC, NF, NP, dx, origin, Vp, spacing, perCell: PPC, density: rho, levels: L.map(l => l.dims), U, hooks, sides, sdf: o.sdf ?? null, groundAt: groundCPU,
    buffers: { pos: pPos, vel: pVel, C: pC, cells: cInfo, faces: gF, pressure: CG, counters: ctr, free: freeIdx, solid: cStatic, bodies, bodyForces: bodyAcc, airPressure: airP },
    step, substepsFor, get lastSpeed() { return lastSpeed; }, fill, emit, setParticles, relocate, addJet, jets, setBodies, readBodyForces, readback, readGrid, stats, velocityNode, densityNode, setAirPressure,
    // for coupling modules: making and removing particles inside their own passes, and the grid's layout. A pass that takes
    // slots (takeSlot) runs the free list's top below 0 when the list runs out: run passes.fixTop after it, before any pass
    // that kills (kill pushes the slot at the top, and below 0 it would be written outside the list and lost)
    tsl: { takeSlot, write, particleId: i => pC.element(int(i).mul(3)).w, toCell, cid, cl, fid, inside, cellCentre, velAtCell, kill: (i, counter = 2) => { const t = atomicAdd(ctr.element(0), int(1)); freeIdx.element(t).assign(int(i)); atomicAdd(ctr.element(counter), int(1)); pPos.element(i).assign(vec4(0, -1e4, 0, 0)); } },
    passes: { fixTop },
    faceLayout: { FD, FO, FN },
    // what this module keeps on the CPU from step to step, for daedala/solvers/run-state (settled(): the speed's readback is in)
    runState: {
      settled: async () => { while (speedPending) await new Promise(r => setTimeout(r, 1)); },
      get: () => ({ substepCount, seed, stepped, touched, lastSpeed, carry: jets.map(j => j.carry) }),
      set(v) {
        if (v.carry.length !== jets.length) throw new Error(`runState: the state has ${v.carry.length} jets, this liquid ${jets.length}`);
        ({ substepCount, seed, stepped, touched, lastSpeed } = v); jets.forEach((j, k) => { j.carry = v.carry[k]; });
      },
    },
  };
}
