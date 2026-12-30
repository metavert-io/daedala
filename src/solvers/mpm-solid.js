// Solids that crack: elastoplastic MLS-MPM with continuum damage on WebGPU compute (CD-MPM, Wolper, Fang, Li, Lu, Gao & Jiang,
// SIGGRAPH 2019; AnisoMPM, Wolper, Chen, Li, Fang, Qu, Lu, Cheng & Jiang, SIGGRAPH 2020). The materials and where their
// constants come from: daedala/solvers/mpm-solid-materials.
//
// Each particle carries a deformation gradient F (stored as F - I, so the small strains of a stiff solid keep their digits),
// its affine velocity C (APIC), a damage d in [0, 1], the history of its driving force, its plastic strain, a strength factor
// (Weibull scatter), and for wood its grain direction a (in the rest shape; the current one is F a).
//   elasticity  fixed-corotated: tau = 2 mu (F - R) F^T + lambda (J - 1) J I, from the singular values of F (Jacobi on
//               F^T F - I); wood adds kf (|F a|^2 - 1) (F a)(F a)^T along the grain
//   damage      the tensile part of the matrix stress (Amor's split: the deviatoric part and a volumetric expansion) is
//               scaled by g(d) = (1 - d)^2 (1 - r) + r; compression always carries, so broken faces still push on each other.
//               d follows AnisoMPM's phase field, eta dd/dt = <(1 - d) D - (d - l0^2 lap d)>, D from the history of the
//               driving force (Phi = (A s+ : s+ A) / sigma_c^2, a Drucker-Prager branch for compression, plastic strain
//               for clay; wood's matrix by Hashin's criterion, its fibres a damage of their own) through the crack band's
//               linear softening, so a crack takes G_c per area. lap d is
//               the grid's: d is spread to the grid with the mass, and (d_grid - d) 4 / dx^2 read back.
//   plasticity  von Mises on the Hencky strain with tau_y = tau0 + (rate / A)^(1/n) (clay, ice)
// Contact: colliders in the grid update, capsules (a ball is one with both ends together) and planes, kinematic (a press, a
// support) or free (the ball: its velocity and place are updated on the GPU from the push it takes, every substep); every
// collider adds up the impulse it has given, so the momentum the material took can be checked against it.
//
// Cells: a thin target needs at least three through its thickness to break as a plate does. A 9 mm porcelain plate hit by
// a 0.51 kg ball at 40 m/s was only punched through at two cells (3 pieces) and broke across at three (17); a 30 mm
// concrete paver came apart at 3.75 cells as at 7.5, in more small pieces the finer the cells.
//
// Units: SI. Mass on the grid is in units of rho_ref (1000 kg/m3) times a particle's volume; fixed point for the atomics.
// A stiff solid's substep is so short (0.1 to 0.3 us) that what gravity adds in one, 3e-6 m/s, is about the smallest step
// of that fixed point, and the way it goes in one is under the smallest step of a 32-bit position. Rounded to the nearest,
// both would be lost for good every time, and a solid at rest would hardly start to fall. So every such rounding is offset
// by a hash of the particle (or node) and the substep: what is less than a step is given in full, in that share of the
// substeps, and on average nothing is lost however small it is. One offset serves all the nodes a particle gives to, each
// taking over what the one before left, so together they get what the particle has to within one unit: momentum changes
// by less than a rounding per particle and substep, up as often as down. The hash is of whole numbers: a run repeats bit for
// bit. This solver is for the milliseconds of a break; the pieces after it are for rigid bodies.
//
// const s = createSolidMPM(renderer, { particles, grid: [nx, ny, nz], dx, origin, spacing (particle spacing, dx / 2),
//   materials: ['concrete', ...] (the materials used, by name; their ids are their places in this list + 1), gravity,
//   colliders (max, 8), eta (damage mobility, s), l0 (damage length, dx / 2) })
// s.setParticles({ pos: Float32Array 3n, mat: Int32Array n (index into materials, from 0), vel, grain: Float32Array 3n,
//   strength: Float32Array n })
// s.setColliders([{ kind: 'capsule'|'plane'|'box', p0, p1 | normal | halfExtents, radius, velocity, mass (0 or missing: kinematic), friction,
//   sticky, gravity }])
// s.step(dt, substeps)  s.dtMax(cfl) (the largest stable substep)  await s.read() -> Float32Array (10 vec4 per particle)
// await s.readColliders() -> [{ p0, p1, velocity, impulse (total N s given to the material) }]
import * as THREE from 'three/webgpu';
import {
  Fn, If, Loop, float, int, uint, vec3, vec4, ivec3, uvec4, instancedArray, instanceIndex, uniform, uniformArray, floatBitsToUint, uintBitsToFloat,
  atomicAdd, atomicLoad, atomicStore, floor, max, min, clamp, select, sqrt, dot, cross, length, normalize, abs, log, exp, pow,
} from 'three/tsl';
import { solidParams, SOLIDS } from './mpm-solid-materials.js';

export const ROW = 10;          // vec4 per particle
// what one solid may hold, checked before anything sized by a caller's numbers is made: its particles (ROW vec4 each on the
// GPU, 160 bytes, and as many on the CPU), its grid's nodes (36 bytes each), colliders and materials (createSolidMPM), the
// lattice fillSolid walks and mpm-fragments meshes (a few Int32 a cell), and the per-particle fields. Chosen: three times
// the largest solid baked (655,000 particles on 7.4 M nodes) and room for the lattice round it; 2 M particles hold 320 MB
// on the GPU, 16 M nodes 576 MB
export const SOLID_LIMITS = Object.freeze({ particles: 2_000_000, gridNodes: 16_000_000, lattice: 16_000_000, colliders: 64, materials: 16 });
export function checkSolidSize(what, n, limit) {
  if (!(n >= 0) || n > SOLID_LIMITS[limit]) throw new Error(`${what}: ${n} ${limit}, at most ${SOLID_LIMITS[limit]} (SOLID_LIMITS.${limit})`);
}
const RHO_REF = 1000;
const FP = 524288;              // 2^19: grid momentum and mass (node mass <= ~22 units at 2650 kg/m3, 8 per cell)
const FPC = 4096;               // collider impulses
const R0 = 1e-3;                // residual stiffness of broken material (CD-MPM's r)
const MATW = 6;                 // vec4 per material

// four offsets in (0, 1), evenly spread and independent from one substep to the next: pcg4d (Jarzynski & Olano 2020, Hash
// functions for GPU rendering, JCGT 9(3)) of an index, the substep, what they are for and a second index
const offsets = (id, step, use, k = 0) => {
  const h = uvec4(uint(id), step, uint(use), uint(k)).mul(uvec4(1664525)).add(uvec4(1013904223)).toVar();
  const mix = () => { h.x.addAssign(h.y.mul(h.w)); h.y.addAssign(h.z.mul(h.x)); h.z.addAssign(h.x.mul(h.y)); h.w.addAssign(h.y.mul(h.z)); };
  mix(); h.assign(h.bitXor(h.shiftRight(uvec4(16)))); mix();
  return vec4(h.shiftRight(uvec4(9))).add(0.5).mul(2 ** -23);
};
const FOR_GRID = 1, FOR_PUSH = 2, FOR_MOVE = 3, FOR_DUST = 4, FOR_COLLIDER = 5;
// p + d, d rounded with the offset u to whole steps of the larger one's 32 bits, so a way shorter than half such a step is not
// lost. (Counted in steps: with the offset added to d instead, the graphics driver, free to regroup a sum, added d to p first
// and lost it.) What does not move stays where it is to the bit
const moved = (p, d, u) => {
  const ulp = uintBitsToFloat(floatBitsToUint(max(max(abs(p), abs(d)), vec3(1e-20))).bitAnd(uint(0x7f800000))).mul(2 ** -23).toVar();
  return p.add(floor(d.div(ulp).add(u)).mul(ulp));
};

// symmetric 3x3 eigen-decomposition by cyclic Jacobi (TSL, unrolled): a = [a00, a11, a22, a01, a02, a12] (vars), V = 9 vars
// (row-major, V[r * 3 + c]: column c is an eigenvector); sweeps of three rotations
function jacobi(a, V, sweeps = 4) {
  const A = { '00': a[0], '11': a[1], '22': a[2], '01': a[3], '02': a[4], '12': a[5] };
  const g = (i, j) => A[i < j ? `${i}${j}` : `${j}${i}`];
  for (let s = 0; s < sweeps; s++) {
    for (const [p, q, r] of [[0, 1, 2], [0, 2, 1], [1, 2, 0]]) {
      const apq = g(p, q), app = g(p, p), aqq = g(q, q), arp = g(r, p), arq = g(r, q);
      const diff = aqq.sub(app).toVar();
      const sg = select(diff.greaterThanEqual(0), float(1), float(-1));
      const t = apq.mul(2).mul(sg).div(abs(diff).add(sqrt(diff.mul(diff).add(apq.mul(apq).mul(4)))).add(1e-37)).toVar();
      const c = float(1).div(sqrt(t.mul(t).add(1))).toVar(), sn = t.mul(c).toVar();
      const nrp = c.mul(arp).sub(sn.mul(arq)).toVar(), nrq = sn.mul(arp).add(c.mul(arq)).toVar();
      app.assign(app.sub(t.mul(apq))); aqq.assign(aqq.add(t.mul(apq)));
      apq.assign(0); arp.assign(nrp); arq.assign(nrq);
      for (let k = 0; k < 3; k++) {
        const vp = V[k * 3 + p], vq = V[k * 3 + q];
        const np = c.mul(vp).sub(sn.mul(vq)).toVar();
        vq.assign(sn.mul(vp).add(c.mul(vq))); vp.assign(np);
      }
    }
  }
}
const log1p = x => select(abs(x).lessThan(1e-3), x.sub(x.mul(x).mul(0.5)).add(x.mul(x).mul(x).div(3)), log(float(1).add(x)));
const expm1 = x => select(abs(x).lessThan(1e-3), x.add(x.mul(x).mul(0.5)).add(x.mul(x).mul(x).div(6)), exp(x).sub(1));

export function createSolidMPM(renderer, o = {}) {
  const NP = o.particles, G = o.grid, NG = G[0] * G[1] * G[2], dx = o.dx;
  if (!(NP > 0) || !G || !(dx > 0)) throw new Error('createSolidMPM: particles, grid and dx are required');
  checkSolidSize('createSolidMPM', NP, 'particles'); checkSolidSize('createSolidMPM', NG, 'gridNodes');
  checkSolidSize('createSolidMPM', o.colliders ?? 8, 'colliders'); checkSolidSize('createSolidMPM', (o.materials ?? ['concrete']).length, 'materials');
  const spacing = o.spacing ?? dx / 2, Vp = spacing ** 3, MU = RHO_REF * Vp;   // kg per mass unit
  const names = o.materials ?? ['concrete'];
  const params = names.map(n => solidParams(n, dx));
  // the phase field's length: half a cell for wood (AnisoMPM's l0), with its spread along the grain `grainSpread` times
  // stronger than across (the structural tensor in the crack's surface energy, as in anisotropic phase fields: Teichtmeister
  // et al. 2017): that is what makes a crack run along the grain rather than straight across a sloping one. Brittle
  // isotropic solids default to none (each crack one band wide; spread widened porcelain's cracks into dust).
  const eta = o.eta ?? 1e-6, grainSpread = o.grainSpread ?? 12;
  const lwOf = p => { const l0 = o.l0 ?? (p.kind === 1 ? dx / 2 : 0); return 4 * (l0 / dx) ** 2; };
  const MAXC = o.colliders ?? 8;
  const U = {
    origin: uniform(new THREE.Vector3(...(o.origin ?? [0, 0, 0]))), dt: uniform(1e-6), gravity: uniform(o.gravity ?? 9.81),
    nc: uniform(0, 'int'), time: uniform(0), erode: uniform(o.erode ?? 0.99), erodeOpen: uniform(o.erodeOpen ?? 0.02), viscosity: uniform(o.viscosity ?? 0.06),
  };
  // the material table: per material five vec4 (see solidParams)
  const table = [new Array(MATW).fill(0).map(() => new THREE.Vector4())].flat();
  for (const p of params) {
    table.push(new THREE.Vector4(p.mu, p.lambda, p.rho / RHO_REF, p.kind));
    table.push(new THREE.Vector4(p.sc, p.alpha, p.xf, p.kf));
    table.push(new THREE.Vector4(p.dpC, p.dpF, p.Xc, p.Yc));
    table.push(new THREE.Vector4(p.tau0, p.A, 1 / p.n, p.epf));
    table.push(new THREE.Vector4(eta, lwOf(p), p.kind === 1 ? grainSpread : 0, p.kind === 1 ? (p.Xt ?? 0) : (p.scatterC ?? 0)));
    table.push(new THREE.Vector4(p.dif?.delta ?? 0, p.dif?.beta ?? p.xfFibre ?? 0, p.dif?.alpha ?? 0, p.dif?.gamma ?? 0));
  }
  const MT = uniformArray(table);
  const mrow = (mat, k) => MT.element(mat.mul(MATW).add(k));

  const S = instancedArray(NP * ROW, 'vec4');
  const gAcc = instancedArray(NG * 5, 'int').toAtomic();     // momentum xyz, mass, mass x damage
  const gVel = instancedArray(NG, 'vec4');                   // velocity, damage
  const cols = instancedArray(MAXC * 5, 'vec4');             // p0 + r, p1 | normal + kind, v + 1/mass, (friction, sticky, gravity, 0), impulse
  const cAcc = instancedArray(MAXC * 4, 'int').toAtomic();   // the push each has taken this substep; the first one's w counts the substeps
  const substep = () => uint(atomicLoad(cAcc.element(int(3))));

  const row = k => S.element(int(instanceIndex).mul(ROW).add(k));
  // a collider's signed distance and outward normal at X: capsule (kind 0: p0, p1, radius), plane (1: point, normal), box
  // (2: centre, half extents; axis-aligned)
  const colliderAt = (r0, r1, X, sd, n) => {
    If(r1.w.lessThan(0.5), () => {
      const ab = r1.xyz.sub(r0.xyz), t = clamp(dot(X.sub(r0.xyz), ab).div(max(dot(ab, ab), 1e-12)), 0, 1);
      const d = X.sub(r0.xyz.add(ab.mul(t))), l = length(d);
      sd.assign(l.sub(r0.w)); n.assign(d.div(max(l, 1e-9)));
    }).ElseIf(r1.w.lessThan(1.5), () => {
      sd.assign(dot(X.sub(r0.xyz), r1.xyz)); n.assign(r1.xyz);
    }).Else(() => {
      const lp = X.sub(r0.xyz), q = abs(lp).sub(r1.xyz), qo = max(q, vec3(0)), inside = max(q.x, max(q.y, q.z));
      sd.assign(length(qo).add(min(inside, 0)));
      const sx = select(lp.x.greaterThanEqual(0), float(1), float(-1)), sy = select(lp.y.greaterThanEqual(0), float(1), float(-1)), sz = select(lp.z.greaterThanEqual(0), float(1), float(-1));
      const face = select(q.x.greaterThanEqual(q.y).and(q.x.greaterThanEqual(q.z)), vec3(sx, 0, 0), select(q.y.greaterThanEqual(q.z), vec3(0, sy, 0), vec3(0, 0, sz)));
      n.assign(select(inside.lessThanEqual(0), face, normalize(qo.mul(vec3(sx, sy, sz)).add(vec3(0, 1e-9, 0)))));
    });
  };
  const cellIndex = c => c.x.add(c.y.mul(G[0])).add(c.z.mul(G[0] * G[1]));
  const inGrid = c => c.x.greaterThanEqual(0).and(c.y.greaterThanEqual(0)).and(c.z.greaterThanEqual(0))
    .and(c.x.lessThan(G[0])).and(c.y.lessThan(G[1])).and(c.z.lessThan(G[2]));
  const stencil = pos => {
    const xg = pos.sub(U.origin).div(dx);
    const base = floor(xg.sub(0.5)), fx = xg.sub(base);
    const w0 = float(0.5).mul(float(1.5).sub(fx).mul(float(1.5).sub(fx)));
    const w1 = float(0.75).sub(fx.sub(1.0).mul(fx.sub(1.0)));
    const w2 = float(0.5).mul(fx.sub(0.5).mul(fx.sub(0.5)));
    return { base: ivec3(base).toVar(), fx: fx.toVar(), w: [w0.toVar(), w1.toVar(), w2.toVar()] };
  };
  const pick = (w, i) => select(i.equal(0), w[0], select(i.equal(1), w[1], w[2]));
  const each27 = (st, fn) => {
    Loop({ start: int(0), end: int(3), type: 'int', condition: '<', name: 'gi' }, ({ gi }) => {
      Loop({ start: int(0), end: int(3), type: 'int', condition: '<', name: 'gj' }, ({ gj }) => {
        Loop({ start: int(0), end: int(3), type: 'int', condition: '<', name: 'gk' }, ({ gk }) => {
          const c = st.base.add(ivec3(gi, gj, gk));
          If(inGrid(c), () => {
            const wx = pick(st.w, gi), wy = pick(st.w, gj), wz = pick(st.w, gk);
            fn(cellIndex(c), wx.x.mul(wy.y).mul(wz.z), vec3(gi, gj, gk).sub(st.fx).mul(dx));
          });
        });
      });
    });
  };

  // ---- P2G: mass, momentum, the stress's impulse (from the Kirchhoff stress stored by the last G2P), damage
  const p2g = Fn(() => {
    const P = row(0);
    If(P.w.greaterThan(0.5).and(P.w.lessThan(50)), () => {
      const mat = int(P.w.add(0.5)), mp = mrow(mat, 0).z;
      const V = row(1), c0 = row(2).xyz, c1 = row(3).xyz, c2 = row(4).xyz;
      const r5 = row(5), r6 = row(6), r7 = row(7), r8 = row(8), r9 = row(9);
      const k = U.dt.mul(-4 / (dx * dx * RHO_REF)).toVar();
      // tau rows (symmetric): xx yy zz in r5.w r6.w r7.w, xy r8.w, xz r9.x, yz r9.y
      const t0 = vec3(r5.w, r8.w, r9.x).mul(k).toVar(), t1 = vec3(r8.w, r6.w, r9.y).mul(k).toVar(), t2 = vec3(r9.x, r9.y, r7.w).mul(k).toVar();
      const st = stencil(P.xyz), v = V.xyz.toVar(), md = mp.mul(V.w).toVar();
      // (left: what the nodes so far were not given of the momentum and the mass, leftD of the mass x damage)
      const left = offsets(instanceIndex, substep(), FOR_GRID).toVar(), leftD = left.w.toVar();
      each27(st, (ci, w, dp) => {
        // C dp (columns c0 c1 c2) and tau dp (rows t0 t1 t2)
        const cdp = c0.mul(dp.x).add(c1.mul(dp.y)).add(c2.mul(dp.z));
        const tdp = vec3(dot(t0, dp), dot(t1, dp), dot(t2, dp));
        const give = vec4(v.add(cdp).mul(mp).add(tdp), mp).mul(w).mul(FP).add(left).toVar(), q = floor(give).toVar();
        const giveD = w.mul(md).mul(FP).add(leftD).toVar(), qD = floor(giveD).toVar();
        left.assign(give.sub(q)); leftD.assign(giveD.sub(qD));
        const b = ci.mul(5);
        atomicAdd(gAcc.element(b), int(q.x)); atomicAdd(gAcc.element(b.add(1)), int(q.y)); atomicAdd(gAcc.element(b.add(2)), int(q.z));
        atomicAdd(gAcc.element(b.add(3)), int(q.w)); atomicAdd(gAcc.element(b.add(4)), int(qD));
      });
    });
  })().compute(NP);

  // ---- grid: velocities, gravity, colliders (and the push they take), the edge of the domain
  // (a push onto collider ck, J in mass units x m/s, rounded with the offsets u)
  const pushed = (ck, J, u) => {
    const q = floor(J.mul(FPC).add(u.xyz)).toVar(), cb = ck.mul(4);
    atomicAdd(cAcc.element(cb), int(q.x)); atomicAdd(cAcc.element(cb.add(1)), int(q.y)); atomicAdd(cAcc.element(cb.add(2)), int(q.z));
  };
  const gridPass = Fn(() => {
    const id = int(instanceIndex), b = id.mul(5);
    const cz = id.div(G[0] * G[1]), cy = id.sub(cz.mul(G[0] * G[1])).div(G[0]), cx = id.sub(cz.mul(G[0] * G[1])).sub(cy.mul(G[0]));
    const mRaw = float(atomicLoad(gAcc.element(b.add(3))));
    const out = vec4(0).toVar();
    If(mRaw.greaterThan(1e-6 * FP), () => {
      const m = mRaw.div(FP).toVar();
      const v = vec3(float(atomicLoad(gAcc.element(b))), float(atomicLoad(gAcc.element(b.add(1)))), float(atomicLoad(gAcc.element(b.add(2))))).div(mRaw).toVar();
      const dmg = float(atomicLoad(gAcc.element(b.add(4)))).div(mRaw);
      v.y.subAssign(U.gravity.mul(U.dt));
      const X = vec3(cx, cy, cz).mul(dx).add(U.origin).toVar();
      Loop({ start: int(0), end: U.nc, type: 'int', condition: '<', name: 'ck' }, ({ ck }) => {
        const r0 = cols.element(ck.mul(5)), r1 = cols.element(ck.mul(5).add(1)), r2 = cols.element(ck.mul(5).add(2)), r3 = cols.element(ck.mul(5).add(3));
        const sd = float(0).toVar(), n = vec3(0, 1, 0).toVar();
        colliderAt(r0, r1, X, sd, n);
        // (a node within a quarter cell of the surface counts as at it: a node exactly on a floor's plane would otherwise be
        // free, and the layer of particles resting on it, which takes most of its velocity from it, sank into the floor)
        If(sd.lessThan(dx * 0.25), () => {
          const vc = r2.xyz, vr = v.sub(vc).toVar(), vn = dot(vr, n).toVar();
          const vnew = v.toVar();
          If(r3.y.greaterThan(0.5), () => { vnew.assign(vc); }).ElseIf(vn.lessThan(0), () => {
            // a compliant contact (r3.w = tau > 0): the speed into it is taken away over tau rather than in one substep, as
            // a Hertzian contact's force rises over its contact time; the rest stays rigid (stopped at once)
            const keepN = select(r3.w.greaterThan(0), exp(U.dt.negate().div(max(r3.w, 1e-12))), float(0));
            const vt = vr.sub(n.mul(vn)).toVar(), lt = length(vt), dvn = vn.negate().mul(float(1).sub(keepN));
            vnew.assign(vc.add(n.mul(vn.mul(keepN))).add(vt.mul(max(float(0), float(1).sub(r3.x.mul(dvn).div(max(lt, 1e-9)))))));
          });
          pushed(ck, v.sub(vnew).mul(m), offsets(id, substep(), FOR_PUSH, ck));
          v.assign(vnew);
        });
      });
      // the domain's edge: nodes in its outer two layers stand still (particles that reach them leave the simulation)
      const edge = cx.lessThan(2).or(cy.lessThan(2)).or(cz.lessThan(2)).or(cx.greaterThan(G[0] - 3)).or(cy.greaterThan(G[1] - 3)).or(cz.greaterThan(G[2] - 3));
      If(edge, () => { v.assign(vec3(0)); });
      out.assign(vec4(v, dmg));
    });
    gVel.element(instanceIndex).assign(out);
    for (let k = 0; k < 5; k++) atomicStore(gAcc.element(b.add(k)), int(0));
  })().compute(NG);

  // ---- colliders: the free ones take the push the grid gave them (one thread)
  const colPass = Fn(() => {
    const at = substep().toVar();
    atomicAdd(cAcc.element(int(3)), int(1));
    Loop({ start: int(0), end: U.nc, type: 'int', condition: '<', name: 'cj' }, ({ cj }) => {
      const b = cj.mul(5), cb = cj.mul(4);
      const J = vec3(float(atomicLoad(cAcc.element(cb))), float(atomicLoad(cAcc.element(cb.add(1)))), float(atomicLoad(cAcc.element(cb.add(2))))).mul(MU / FPC).toVar();
      atomicStore(cAcc.element(cb), int(0)); atomicStore(cAcc.element(cb.add(1)), int(0)); atomicStore(cAcc.element(cb.add(2)), int(0));
      const r2 = cols.element(b.add(2)), r3 = cols.element(b.add(3));
      cols.element(b.add(4)).xyz.addAssign(J);
      const v = r2.xyz.add(J.mul(r2.w)).toVar();
      If(r2.w.greaterThan(0).and(r3.z.greaterThan(0.5)), () => { v.y.subAssign(U.gravity.mul(U.dt)); });
      cols.element(b.add(2)).xyz.assign(v);
      const way = v.mul(U.dt).toVar(), u = offsets(cj, at, FOR_COLLIDER).xyz.toVar();
      cols.element(b).xyz.assign(moved(cols.element(b).xyz, way, u));
      If(cols.element(b.add(1)).w.lessThan(0.5), () => { cols.element(b.add(1)).xyz.assign(moved(cols.element(b.add(1)).xyz, way, u)); });   // (a capsule's other end; a plane's normal and a box's size stay)
    });
  })().compute(1);

  // ---- G2P: velocity and C back, F updated, singular values, plasticity, damage, the stress for the next P2G
  const g2p = Fn(() => {
    const P = row(0);
    // dust: broken material that has left the solid (eroded, below) flies on its own, off the grid; it still lands on the
    // colliders and pushes them (so the momentum stays counted)
    If(P.w.greaterThan(99.5), () => {
      const mat = int(P.w.sub(100).add(0.5)), mp = mrow(mat, 0).z;
      const v = row(1).xyz.toVar();
      v.y.subAssign(U.gravity.mul(U.dt));
      const X = moved(P.xyz, v.mul(U.dt), offsets(instanceIndex, substep(), FOR_MOVE).xyz).toVar();
      Loop({ start: int(0), end: U.nc, type: 'int', condition: '<', name: 'dk' }, ({ dk }) => {
        const r0 = cols.element(dk.mul(5)), r1 = cols.element(dk.mul(5).add(1)), r2 = cols.element(dk.mul(5).add(2)), r3 = cols.element(dk.mul(5).add(3));
        const sd = float(0).toVar(), n = vec3(0, 1, 0).toVar();
        colliderAt(r0, r1, X, sd, n);
        If(sd.lessThan(0), () => {
          X.subAssign(n.mul(sd));
          const vc = r2.xyz, vr = v.sub(vc).toVar(), vn = dot(vr, n).toVar();
          If(vn.lessThan(0), () => {
            const vt = vr.sub(n.mul(vn)).toVar(), lt = length(vt);
            const vnew = vc.add(vt.mul(max(float(0), float(1).sub(r3.x.mul(vn.negate()).div(max(lt, 1e-9)))))).toVar();
            pushed(dk, v.sub(vnew).mul(mp), offsets(instanceIndex, substep(), FOR_DUST, dk));
            v.assign(vnew);
          });
        });
      });
      const lo = U.origin.add(dx * 2), hi = U.origin.add(vec3(G[0] - 3, G[1] - 3, G[2] - 3).mul(dx));
      const out = X.x.lessThan(lo.x).or(X.y.lessThan(lo.y)).or(X.z.lessThan(lo.z)).or(X.x.greaterThan(hi.x)).or(X.y.greaterThan(hi.y)).or(X.z.greaterThan(hi.z));
      row(0).assign(vec4(select(out, P.xyz, X), select(out, P.w.negate(), P.w)));
      row(1).xyz.assign(v);
    });
    If(P.w.greaterThan(0.5).and(P.w.lessThan(50)), () => {
      const mat = int(P.w.add(0.5));
      const q0 = mrow(mat, 0), q1 = mrow(mat, 1), q2 = mrow(mat, 2), q3 = mrow(mat, 3), q4 = mrow(mat, 4);
      const mu = q0.x, lam = q0.y, kind = q0.w;
      const st = stencil(P.xyz);
      const v = vec3(0).toVar(), b0 = vec3(0).toVar(), b1 = vec3(0).toVar(), b2 = vec3(0).toVar(), dbar = float(0).toVar(), wd = float(0).toVar();
      const ga = row(8).xyz, beta = q4.z;
      each27(st, (ci, w, dp) => {
        const g = gVel.element(ci), gv = g.xyz.mul(w);
        // (damage read from the grid weighted toward the nodes along the grain: 1 + beta cos^2)
        const ca = dot(dp, ga), wa = w.mul(float(1).add(beta.mul(ca.mul(ca)).div(max(dot(dp, dp), 1e-12))));
        v.addAssign(gv); dbar.addAssign(g.w.mul(wa)); wd.addAssign(wa);
        b0.addAssign(gv.mul(dp.x)); b1.addAssign(gv.mul(dp.y)); b2.addAssign(gv.mul(dp.z));
      });
      dbar.assign(dbar.div(max(wd, 1e-9)));
      const kC = 4.0 / (dx * dx);
      const c0 = b0.mul(kC).toVar(), c1 = b1.mul(kC).toVar(), c2 = b2.mul(kC).toVar();   // C columns
      // F - I: H' = H + dt C (I + H)
      const h0 = row(5).xyz.toVar(), h1 = row(6).xyz.toVar(), h2 = row(7).xyz.toVar();   // H columns
      const dt = U.dt;
      const Cmul = x => c0.mul(x.x).add(c1.mul(x.y)).add(c2.mul(x.z));
      const n0 = h0.add(c0.add(Cmul(h0)).mul(dt)), n1 = h1.add(c1.add(Cmul(h1)).mul(dt)), n2 = h2.add(c2.add(Cmul(h2)).mul(dt));
      h0.assign(n0); h1.assign(n1); h2.assign(n2);
      // E2 = F^T F - I = H + H^T + H^T H (H columns h0 h1 h2: (H^T H)_ij = hi . hj; H_ij = h_j[i])
      const a = [
        h0.x.mul(2).add(dot(h0, h0)).toVar(), h1.y.mul(2).add(dot(h1, h1)).toVar(), h2.z.mul(2).add(dot(h2, h2)).toVar(),
        h1.x.add(h0.y).add(dot(h0, h1)).toVar(), h2.x.add(h0.z).add(dot(h0, h2)).toVar(), h2.y.add(h1.z).add(dot(h1, h2)).toVar(),
      ];
      const Vm = [1, 0, 0, 0, 1, 0, 0, 0, 1].map(x => float(x).toVar());
      jacobi(a, Vm);
      const vcol = j => vec3(Vm[j], Vm[3 + j], Vm[6 + j]);
      const Hmul = x => h0.mul(x.x).add(h1.mul(x.y)).add(h2.mul(x.z));
      const e = [a[0], a[1], a[2]].map(x => max(x, -0.9999));
      const sig = e.map(x => sqrt(float(1).add(x)).toVar());
      const s = e.map((x, i) => x.div(float(1).add(sig[i])).toVar());   // sigma - 1, to full precision
      const vv = [0, 1, 2].map(j => vcol(j).toVar());
      const u = [0, 1, 2].map(j => vv[j].add(Hmul(vv[j])).div(max(sig[j], 1e-4)).toVar());
      // inverted (det F < 0): the smallest singular value takes the sign
      const F0 = h0.add(vec3(1, 0, 0)), F1 = h1.add(vec3(0, 1, 0)), F2 = h2.add(vec3(0, 0, 1));
      const detF = dot(F0, cross(F1, F2));
      If(detF.lessThan(0), () => {
        const k01 = sig[0].lessThanEqual(sig[1]), k0 = k01.and(sig[0].lessThanEqual(sig[2])), k1 = k01.not().and(sig[1].lessThanEqual(sig[2]));
        If(k0, () => { sig[0].assign(sig[0].negate()); s[0].assign(sig[0].sub(1)); u[0].assign(u[0].negate()); })
          .ElseIf(k1, () => { sig[1].assign(sig[1].negate()); s[1].assign(sig[1].sub(1)); u[1].assign(u[1].negate()); })
          .Else(() => { sig[2].assign(sig[2].negate()); s[2].assign(sig[2].sub(1)); u[2].assign(u[2].negate()); });
      });
      // ---- plasticity (kind 2): von Mises on the Hencky strain, tau_y = tau0 + (rate / A)^(1/n)
      const ep = row(3).w.toVar(), sf = row(4).w;
      // (only unbroken material flows: in a crack band the strain is the crack's opening, not a stress the solid carries)
      If(kind.greaterThan(1.5).and(row(1).w.lessThan(0.5)), () => {
        const D00 = c0.x, D11 = c1.y, D22 = c2.z, D01 = c1.x.add(c0.y).mul(0.5), D02 = c2.x.add(c0.z).mul(0.5), D12 = c2.y.add(c1.z).mul(0.5);
        const tr3 = D00.add(D11).add(D22).div(3);
        const rate = sqrt(D00.sub(tr3).mul(D00.sub(tr3)).add(D11.sub(tr3).mul(D11.sub(tr3))).add(D22.sub(tr3).mul(D22.sub(tr3)))
          .add(D01.mul(D01).add(D02.mul(D02)).add(D12.mul(D12)).mul(2)).mul(0.5));
        const tauY = q3.x.add(select(q3.y.greaterThan(0), pow(rate.div(q3.y).add(1e-30), q3.z), float(0)));
        const eps = s.map(x => log1p(x).toVar());
        const m3 = eps[0].add(eps[1]).add(eps[2]).div(3);
        const dv = eps.map(x => x.sub(m3).toVar());
        const nd = sqrt(dv[0].mul(dv[0]).add(dv[1].mul(dv[1])).add(dv[2].mul(dv[2]))).toVar();
        const j2 = nd.mul(mu).mul(Math.SQRT2);   // sqrt(J2) of the Hencky Kirchhoff stress 2 mu dev(eps)
        If(j2.greaterThan(tauY), () => {
          const k = tauY.div(j2);
          ep.addAssign(nd.mul(float(1).sub(k)).mul(Math.sqrt(2 / 3)));
          for (let i = 0; i < 3; i++) { const ne = m3.add(dv[i].mul(k)); s[i].assign(expm1(ne)); sig[i].assign(s[i].add(1)); }
          // F = U diag(sig) V^T
          const cmp = (w, j) => (j === 0 ? w.x : j === 1 ? w.y : w.z);
          const col = j => u[0].mul(sig[0].mul(cmp(vv[0], j))).add(u[1].mul(sig[1].mul(cmp(vv[1], j)))).add(u[2].mul(sig[2].mul(cmp(vv[2], j))));
          h0.assign(col(0).sub(vec3(1, 0, 0))); h1.assign(col(1).sub(vec3(0, 1, 0))); h2.assign(col(2).sub(vec3(0, 0, 1)));
        });
      });
      // ---- elastic stress (Kirchhoff, principal), J
      const Jm1 = s[0].add(s[1]).add(s[2]).add(s[0].mul(s[1])).add(s[0].mul(s[2])).add(s[1].mul(s[2])).add(s[0].mul(s[1]).mul(s[2])).toVar();
      const J = Jm1.add(1).toVar();
      const ti = [0, 1, 2].map(i => mu.mul(2).mul(s[i]).mul(sig[i]).add(lam.mul(Jm1).mul(J)).toVar());
      // wood: the fibre along the grain
      const a0 = row(8).xyz, Ha = Hmul(a0), Fa = a0.add(Ha).toVar();
      const I4m1 = dot(a0, Ha).mul(2).add(dot(Ha, Ha)).toVar();
      // (crushed along the grain, wood's fibres buckle and it carries on at its compressive strength X_c: the fibre term's
      // compression is capped at the share of X_c the fibres carry, (E_L - E_perp) / E_L. That plateau is why a beam's modulus
      // of rupture is about twice X_c: the compressed side yields and the neutral axis moves down)
      const Eperp = mu.mul(lam.mul(3).add(mu.mul(2))).div(lam.add(mu));
      const capC = q2.z.mul(row(4).w).mul(q1.w.mul(2)).div(q1.w.mul(2).add(Eperp));
      // (past the cap the fibres still stiffen a little, 5% of their modulus (chosen): crushed wood densifies rather than
      // giving way at once, and with a flat plateau a beam's compressed flange kinked as soon as it reached X_c)
      const kfI = q1.w.mul(I4m1), capN = select(q2.z.greaterThan(0), capC.negate(), float(-1e30));
      const kf = select(kfI.lessThan(capN), capN.add(kfI.sub(capN).mul(0.05)), kfI).toVar();
      // full effective Cauchy stress (symmetric): sum ti ui ui^T / J + kf Fa Fa^T / J
      const sym = (fn) => {
        const r = [fn(0, 0), fn(1, 1), fn(2, 2), fn(0, 1), fn(0, 2), fn(1, 2)];
        return r;
      };
      const comp = (vec, i) => (i === 0 ? vec.x : i === 1 ? vec.y : vec.z);
      const sigEff = sym((i, j) => ti[0].mul(comp(u[0], i)).mul(comp(u[0], j)).add(ti[1].mul(comp(u[1], i)).mul(comp(u[1], j))).add(ti[2].mul(comp(u[2], i)).mul(comp(u[2], j)))
        .add(kf.mul(comp(Fa, i)).mul(comp(Fa, j))).div(J).toVar());
      // ---- damage driving force: principal stresses of the effective stress (wood: Jacobi on it; else the u's and ti / J)
      const ps = [0, 1, 2].map(i => ti[i].div(J).toVar());
      const pn = [0, 1, 2].map(i => u[i].toVar());
      If(kind.greaterThan(0.5).and(kind.lessThan(1.5)), () => {
        const b = sigEff.map(x => x.toVar());
        const W = [1, 0, 0, 0, 1, 0, 0, 0, 1].map(x => float(x).toVar());
        jacobi(b, W, 3);
        for (let i = 0; i < 3; i++) { ps[i].assign(b[i]); pn[i].assign(vec3(W[i], W[3 + i], W[6 + i])); }
      });
      const an = normalize(Fa.add(vec3(0, 1e-12, 0)));
      // strain-rate effects (concrete): the dynamic increase factors of Malvar & Ross (1998) in tension and CEB-FIP (1990) in
      // compression, from the strain rate the material is loaded at: the particle's rates averaged over the last 20 us
      // (running means kept in row 3's w and row 8's y, which concrete does not use for plastic strain or grain), so a crack front passing,
      // or the grid's noise, does not read as the loading rate (it doubled the factor in a split cylinder); frozen once it
      // starts to break (its crack band would read its own opening as a rate)
      const q5 = mrow(mat, 5), difT = float(1).toVar(), difC = float(1).toVar();
      If(q5.x.greaterThan(0), () => {
        // (tension: the stretching rate along the most tensile principal direction; compression: the shortening rate along
        // the most compressive. The norm of the whole rate counted a Brazilian disc's squeeze as its pull.)
        const D01 = c1.x.add(c0.y).mul(0.5), D02 = c2.x.add(c0.z).mul(0.5), D12 = c2.y.add(c1.z).mul(0.5);
        const Dn = nn => vec3(c0.x.mul(nn.x).add(D01.mul(nn.y)).add(D02.mul(nn.z)), D01.mul(nn.x).add(c1.y.mul(nn.y)).add(D12.mul(nn.z)), D02.mul(nn.x).add(D12.mul(nn.y)).add(c2.z.mul(nn.z)));
        const i0 = ps[0].greaterThanEqual(ps[1]).and(ps[0].greaterThanEqual(ps[2])), i1 = ps[1].greaterThanEqual(ps[2]);
        const j0 = ps[0].lessThanEqual(ps[1]).and(ps[0].lessThanEqual(ps[2])), j1 = ps[1].lessThanEqual(ps[2]);
        const n1 = select(i0, pn[0], select(i1, pn[1], pn[2])), n3 = select(j0, pn[0], select(j1, pn[1], pn[2]));
        const et = max(dot(n1, Dn(n1)), 0), ec = max(dot(n3, Dn(n3)).negate(), 0), kE = float(1).sub(exp(dt.div(-20e-6)));
        const emaT = row(8).y.toVar();
        emaT.assign(emaT.add(et.sub(emaT).mul(kE))); ep.assign(ep.add(ec.sub(ep).mul(kE)));
        row(8).y.assign(emaT);
        const rt = max(emaT.div(1e-6), 1), rc = max(ep.div(30e-6), 1);
        difT.assign(select(emaT.lessThanEqual(1), pow(rt, q5.x), q5.y.mul(pow(rt, 1 / 3))));
        difC.assign(select(ep.lessThanEqual(30), pow(rc, q5.z.mul(1.026)), q5.w.mul(pow(rc, 1 / 3))));
        const frozen = row(9).z;
        If(frozen.greaterThan(0), () => { difT.assign(frozen); difC.assign(row(9).w); });
      });
      const sc = q1.x.mul(sf).mul(difT), alpha = q1.y;
      // Phi sigma_c^2 = |s+|^2 + 2 alpha |s+ a|^2 + alpha^2 (a . s+ a)^2, s+ = sum <s_i> n_i n_i^T
      const pp = ps.map(x => max(x, 0));
      const ca = pn.map(x => dot(x, an));
      const sp2 = pp[0].mul(pp[0]).add(pp[1].mul(pp[1])).add(pp[2].mul(pp[2]));
      const spa2 = pp[0].mul(pp[0]).mul(ca[0].mul(ca[0])).add(pp[1].mul(pp[1]).mul(ca[1].mul(ca[1]))).add(pp[2].mul(pp[2]).mul(ca[2].mul(ca[2])));
      const asa = pp[0].mul(ca[0].mul(ca[0])).add(pp[1].mul(ca[1].mul(ca[1]))).add(pp[2].mul(ca[2].mul(ca[2])));
      const phi = sp2.add(spa2.mul(alpha.mul(2))).add(alpha.mul(alpha).mul(asa.mul(asa))).div(sc.mul(sc));
      const x = sqrt(max(phi, 0)).toVar();
      // Drucker-Prager branch (compression): sqrt(J2) / (c + f p)
      If(q2.x.greaterThan(0), () => {
        const pr = ps[0].add(ps[1]).add(ps[2]).div(-3);
        const d0 = ps[0].add(pr), d1 = ps[1].add(pr), d2 = ps[2].add(pr);
        const qj = sqrt(d0.mul(d0).add(d1.mul(d1)).add(d2.mul(d2)).mul(0.5));
        // (compressive strength scatters less than tensile: sf^(m_t / m_c), EN 1992-1-1's fractiles)
        const sfc = select(q4.w.greaterThan(0), pow(sf, q4.w), sf);
        const cap = q2.x.mul(sfc).mul(difC).add(q2.y.mul(pr));
        x.assign(max(x, select(cap.greaterThan(0), qj.div(max(cap, 1)), float(0))));
      });
      // wood's matrix (between the fibres): Hashin's (1980) matrix criterion in the grain's own frame, in place of the
      // principal-stress form above: x = sqrt((<s_T> / Y_t)^2 + (tau_L / S)^2), s_T the largest normal stress across the
      // grain, tau_L the shear along it, S the measured shear strength parallel to the grain. With alpha near -1 the
      // principal form is so sensitive to the principal direction that a few degrees of tilt in a beam's tension (the
      // grid's own noise) broke the matrix at a third of X_t; the fibres' own failure is the fibre damage below.
      If(kind.greaterThan(0.5).and(kind.lessThan(1.5)), () => {
        const r0 = vec3(sigEff[0], sigEff[3], sigEff[4]), r1 = vec3(sigEff[3], sigEff[1], sigEff[5]), r2 = vec3(sigEff[4], sigEff[5], sigEff[2]);
        const tr = vec3(dot(r0, an), dot(r1, an), dot(r2, an)), saa = dot(an, tr);
        const tauL = length(tr.sub(an.mul(saa)));
        // (two directions across the grain, and the 2x2 block of the stress in them)
        const up = select(abs(an.y).lessThan(0.9), vec3(0, 1, 0), vec3(1, 0, 0));
        const b1 = normalize(cross(an, up)), b2 = cross(an, b1);
        const sb = vec3(dot(r0, b1), dot(r1, b1), dot(r2, b1)), sc2 = vec3(dot(r0, b2), dot(r1, b2), dot(r2, b2));
        const s11 = dot(b1, sb), s22 = dot(b2, sc2), s12 = dot(b2, sb);
        const sT = s11.add(s22).mul(0.5).add(sqrt(s11.sub(s22).mul(s11.sub(s22)).mul(0.25).add(s12.mul(s12))));
        // (pressed across the grain, the matrix resists shear the more for it: S + mu <-s_n>, the friction Puck's criterion gives
        // a fibre composite's matrix (Puck & Schuermann 1998; mu 0.3, chosen in its 0.2-0.35 range), with s_n the smallest
        // normal stress across the grain. Without it a loading nose's pressure let shear crush a beam's top at 60% of its MOR)
        const sTmin = s11.add(s22).mul(0.5).sub(sqrt(s11.sub(s22).mul(s11.sub(s22)).mul(0.25).add(s12.mul(s12))));
        const yt = q1.x.mul(sf), S = q2.w.mul(sf).add(max(sTmin.negate(), 0).mul(0.3));
        const xm = sqrt(max(sT, 0).div(yt).mul(max(sT, 0).div(yt)).add(tauL.div(S).mul(tauL.div(S))));
        x.assign(xm);
      });
      // ductile tearing: plastic strain against its limit
      If(q3.w.greaterThan(0), () => { x.assign(max(x, ep.div(q3.w))); });
      // history, the crack band's softening, AnisoMPM's phase field (backward Euler in d, the Laplacian from the grid)
      const kap = max(row(2).w, x).toVar();
      const xf = q1.z;
      const dl = select(kap.lessThanEqual(1), float(0), select(kap.greaterThanEqual(xf), float(1),
        float(1).sub(sqrt(max(xf.sub(kap), 0).div(kap.mul(xf.sub(1))))))).toVar();
      const Dd = min(dl.div(max(float(1).sub(dl), 1e-6)), 1e6);
      const d = row(1).w;
      const r = dt.div(q4.x), lw = q4.y;
      const dn = d.add(r.mul(Dd.add(lw.mul(dbar)))).div(float(1).add(r.mul(float(1).add(Dd).add(lw))));
      const dnew = clamp(max(d, dn), 0, 1).toVar();
      // ---- wood's fibres break on their own (their own damage, in row 9's z, history in w): driven by the stress along the
      // grain against X_t, softening by their own (much larger) fracture energy. The matrix's damage does not slacken the
      // fibres, so a crack that cut across the grain would have to break them too and is held shut by them; one that runs
      // along the grain stretches none: that is why wood splits along its grain (Ashby et al. 1985).
      const df = float(0).toVar();
      If(kind.greaterThan(0.5).and(kind.lessThan(1.5)), () => {
        const saaF = dot(an, vec3(dot(vec3(sigEff[0], sigEff[3], sigEff[4]), an), dot(vec3(sigEff[3], sigEff[1], sigEff[5]), an), dot(vec3(sigEff[4], sigEff[5], sigEff[2]), an)));
        const kfib = max(row(9).w, max(saaF, 0).div(q4.w.mul(sf))).toVar();
        const xff = q5.y;
        const dlf = select(kfib.lessThanEqual(1), float(0), select(kfib.greaterThanEqual(xff), float(1), float(1).sub(sqrt(max(xff.sub(kfib), 0).div(kfib.mul(xff.sub(1)))))));
        const Df = min(dlf.div(max(float(1).sub(dlf), 1e-6)), 1e6);
        const d0f = row(9).z;
        df.assign(clamp(max(d0f, d0f.add(r.mul(Df)).div(float(1).add(r.mul(float(1).add(Df))))), 0, 1));
        row(9).z.assign(df); row(9).w.assign(kfib);
      });
      // ---- degraded stress (Amor's split), Kirchhoff, stored for the next P2G
      const g = float(1).sub(dnew).mul(float(1).sub(dnew)).mul(1 - R0).add(R0);
      const gf = select(kind.greaterThan(0.5).and(kind.lessThan(1.5)), float(1).sub(df).mul(float(1).sub(df)).mul(1 - R0).add(R0), g);
      const tv = ti[0].add(ti[1]).add(ti[2]).div(3).toVar();
      const gv = select(tv.greaterThan(0), g, float(1));
      // (broken brittle material is rubble, not a liquid: under pressure it keeps the shear its friction gives, sqrt(J2) up to
      // f p (its own Drucker-Prager friction, no cohesion), as concrete and ceramic damage models keep a fractured strength
      // that grows with pressure (Holmquist, Johnson & Cook 1993; Johnson & Holmquist 1994). Without it a crushed grain pushed
      // out sideways with the full axial pressure and split a cylinder through its neighbours at 0.7 of f_c)
      const pc = max(tv.negate(), 0), d0 = ti[0].sub(tv), d1 = ti[1].sub(tv), d2 = ti[2].sub(tv);
      const qd = sqrt(d0.mul(d0).add(d1.mul(d1)).add(d2.mul(d2)).mul(0.5));
      const gfr = select(q2.y.greaterThan(0).and(kind.lessThan(0.5)), min(float(1), q2.y.mul(pc).div(max(qd, 1))), float(0));
      const gdev = max(g, gfr);
      const td = ti.map(t => t.sub(tv).mul(gdev).add(tv.mul(gv)).toVar());
      const kfd = kf.mul(select(I4m1.greaterThan(0), gf, float(1)));
      // (a linear artificial viscosity, as explicit impact codes add (LS-DYNA's linear bulk viscosity, 0.06 rho c l), here on
      // the whole rate: it damps the grid-scale ringing a loading starts, which otherwise rode on the slow stress of a cylinder
      // test and let the weakest grains crack early; it takes nothing from motions longer than a few cells)
      const rhoK = q0.z.mul(RHO_REF), cw = sqrt(lam.add(mu.mul(2)).div(rhoK)), kv = U.viscosity.mul(rhoK).mul(cw).mul(dx);
      const Dv = [c0.x, c1.y, c2.z, c1.x.add(c0.y).mul(0.5), c2.x.add(c0.z).mul(0.5), c2.y.add(c1.z).mul(0.5)];
      const tau = sym((i, j) => td[0].mul(comp(u[0], i)).mul(comp(u[0], j)).add(td[1].mul(comp(u[1], i)).mul(comp(u[1], j))).add(td[2].mul(comp(u[2], i)).mul(comp(u[2], j)))
        .add(kfd.mul(comp(Fa, i)).mul(comp(Fa, j)))).map((x, k) => x.add(kv.mul(Dv[k])));
      // ---- move; particles that reach the edge of the domain (or go wrong) leave it
      const Xn = moved(P.xyz, v.mul(dt), offsets(instanceIndex, substep(), FOR_MOVE).xyz).toVar();
      const lo = U.origin.add(dx * 2), hi = U.origin.add(vec3(G[0] - 3, G[1] - 3, G[2] - 3).mul(dx));
      const bad = Xn.x.lessThan(lo.x).or(Xn.y.lessThan(lo.y)).or(Xn.z.lessThan(lo.z)).or(Xn.x.greaterThan(hi.x)).or(Xn.y.greaterThan(hi.y)).or(Xn.z.greaterThan(hi.z))
        .or(J.lessThan(0.05)).or(J.greaterThan(20)).or(Xn.x.equal(Xn.x).not());
      // fully broken material leaves the solid as dust (erosion, as impact codes do: Johnson & Holmquist 1994): on the one
      // velocity field of the grid it would otherwise keep dragging on the unbroken material beside it, and the drag broke it
      // in turn (a ball pushing a growing disc of crushed porcelain ahead of it, instead of punching through)
      // (only once it has opened up, J above 1 + erodeOpen: crushed material that is still packed under the ball goes on
      // carrying its pressure, as comminuted ceramic does, and pushes outward on what is round it)
      // (wood: only where its fibres are broken too, or slack: fibres bridging a crack hold it)
      const isWood = kind.greaterThan(0.5).and(kind.lessThan(1.5));
      const erode = dnew.greaterThanEqual(U.erode).and(J.greaterThan(U.erodeOpen.add(1)))
        .and(isWood.not().or(df.greaterThanEqual(U.erode)).or(abs(I4m1).lessThan(0.002)));
      const matOut = select(bad, P.w.negate(), select(erode, P.w.add(100), P.w));
      row(0).assign(vec4(select(bad, P.xyz, Xn), matOut));
      row(1).assign(vec4(v, dnew));
      row(2).assign(vec4(c0, kap)); row(3).assign(vec4(c1, ep)); row(4).xyz.assign(c2);
      row(5).assign(vec4(h0, tau[0])); row(6).assign(vec4(h1, tau[1])); row(7).assign(vec4(h2, tau[2]));
      row(8).w.assign(tau[3]); row(9).x.assign(tau[4]); row(9).y.assign(tau[5]);
      If(q5.x.greaterThan(0).and(row(9).z.lessThanEqual(0)).and(dnew.greaterThan(0.01)), () => { row(9).z.assign(difT); row(9).w.assign(difC); });
    });
  })().compute(NP);

  const passes = [p2g, gridPass, colPass, g2p];
  const BATCH = 32, batches = new Map();
  const batchOf = k => { if (!batches.has(k)) batches.set(k, Array.from({ length: k }, () => passes).flat()); return batches.get(k); };
  let nCol = 0, computed = false;
  const api = {
    NP, G, NG, dx, spacing, Vp, massUnit: MU, params, names, U, S, gVel, cols, passes,
    // the largest stable substep: the fastest wave crosses `cfl` of a cell (the ball's speed added)
    dtMax(cfl = 0.3, extraSpeed = 0) { return cfl * dx / (Math.max(...params.map(p => p.wave)) + extraSpeed); },
    step(dt, substeps = 1) {
      U.dt.value = dt / substeps;
      // (several substeps to one compute call: three.js encodes them in one pass, far less overhead per substep)
      for (let i = 0; i < substeps; i += BATCH) renderer.compute(batchOf(Math.min(BATCH, substeps - i)));
      computed = true;
      U.time.value += dt;
    },
    setParticles(p) {
      const n = p.mat.length; if (n > NP) throw new Error(`setParticles: ${n} particles, room for ${NP}`);
      const A = S.value.array; A.fill(0);
      for (let i = 0; i < n; i++) {
        const o4 = i * ROW * 4;
        A[o4] = p.pos[i * 3]; A[o4 + 1] = p.pos[i * 3 + 1]; A[o4 + 2] = p.pos[i * 3 + 2]; A[o4 + 3] = p.mat[i] + 1;
        if (p.vel) { A[o4 + 4] = p.vel[i * 3]; A[o4 + 5] = p.vel[i * 3 + 1]; A[o4 + 6] = p.vel[i * 3 + 2]; }
        A[o4 + 4 * 4 + 3] = p.strength ? p.strength[i] : 1;
        const g = p.grain ? [p.grain[i * 3], p.grain[i * 3 + 1], p.grain[i * 3 + 2]] : [1, 0, 0];
        A[o4 + 8 * 4] = g[0]; A[o4 + 8 * 4 + 1] = g[1]; A[o4 + 8 * 4 + 2] = g[2];
      }
      S.value.needsUpdate = true; computed = false;
      cAcc.value.array.fill(0); cAcc.value.needsUpdate = true;   // (the substeps count from nothing again: the same run, the same bits)
      api.count = n;
    },
    setColliders(list) {
      if (list.length > MAXC) throw new Error(`setColliders: ${list.length}, at most ${MAXC}`);
      const A = cols.value.array; A.fill(0);
      list.forEach((c, k) => {
        const o = k * 20, plane = c.kind === 'plane', box = c.kind === 'box';
        const p0 = c.p0 ?? c.position ?? c.centre, p1 = plane ? c.normal : box ? c.halfExtents : (c.p1 ?? p0);
        A.set([...p0, plane || box ? 0 : c.radius, ...p1, plane ? 1 : box ? 2 : 0, ...(c.velocity ?? [0, 0, 0]), c.mass > 0 ? 1 / c.mass : 0,
          c.friction ?? 0.3, c.sticky ? 1 : 0, c.gravity === false ? 0 : 1, c.compliance ?? 0, 0, 0, 0, 0], o);
      });
      cols.value.needsUpdate = true;
      U.nc.value = nCol = list.length;
    },
    // push a kinematic collider's velocity (e.g. a press that stops) without touching what the GPU has integrated:
    // a full setColliders replaces positions too
    // (before the first step the buffers are not on the GPU yet: what was set)
    async read() { return computed ? new Float32Array(await renderer.getArrayBufferAsync(S.value)) : Float32Array.from(S.value.array); },
    async readColliders() {
      const a = computed ? new Float32Array(await renderer.getArrayBufferAsync(cols.value)) : Float32Array.from(cols.value.array);
      return Array.from({ length: nCol }, (_, k) => {
        const o = k * 20;
        return { p0: [a[o], a[o + 1], a[o + 2]], radius: a[o + 3], p1: [a[o + 4], a[o + 5], a[o + 6]], velocity: [a[o + 8], a[o + 9], a[o + 10]], impulse: [a[o + 16], a[o + 17], a[o + 18]] };
      });
    },
    count: 0,
  };
  return api;
}

// ---- CPU helpers: filling shapes, grain fields, strength scatter, measurements --------------------------------------------

// a seeded generator (mulberry32), so a bake is the same every time
export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// Particles on a lattice of `spacing` inside `inside(x, y, z)` (true or false) within [min, max], jittered by a fraction
// of the spacing; mat (index into the solver's materials) per point by mat(x, y, z) or a number.
export function fillSolid({ min, max, spacing, inside, mat = 0, jitter = 0.1, seed = 1 }) {
  const R = rng(seed), pos = [], mats = [];
  const n = [0, 1, 2].map(c => Math.floor((max[c] - min[c]) / spacing));
  checkSolidSize('fillSolid', n[0] * n[1] * n[2], 'lattice');
  for (let k = 0; k < n[2]; k++) for (let j = 0; j < n[1]; j++) for (let i = 0; i < n[0]; i++) {
    const x = min[0] + (i + 0.5) * spacing, y = min[1] + (j + 0.5) * spacing, z = min[2] + (k + 0.5) * spacing;
    if (!inside(x, y, z)) continue;
    const jx = (R() - 0.5) * jitter * spacing, jy = (R() - 0.5) * jitter * spacing, jz = (R() - 0.5) * jitter * spacing;
    pos.push(x + jx, y + jy, z + jz); mats.push(typeof mat === 'function' ? mat(x, y, z) : mat);
  }
  return { pos: Float32Array.from(pos), mat: Int32Array.from(mats), lattice: { min, spacing, n } };
}

// Weibull strength factors with modulus m about a mean of 1 (0: all 1). Scatter per particle: each is a small volume of
// the material, and its weakest flaw sets where a crack starts.
export function weibullStrength(n, m, seed = 7) {
  checkSolidSize('weibullStrength', n, 'particles');
  const R = rng(seed), out = new Float32Array(n);
  if (!(m > 0)) return out.fill(1);
  // mean of Weibull(scale 1, m) is Gamma(1 + 1/m): divide it out
  const g = gammaFn(1 + 1 / m);
  for (let i = 0; i < n; i++) out[i] = Math.max(0.2, (-Math.log(1 - R() * 0.999999)) ** (1 / m) / g);
  return out;
}
function gammaFn(z) {   // Lanczos
  const p = [676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (z < 0.5) return Math.PI / (Math.sin(Math.PI * z) * gammaFn(1 - z));
  z -= 1; let x = 0.99999999999980993; for (let i = 0; i < 8; i++) x += p[i] / (z + i + 1);
  const t = z + 7.5; return Math.sqrt(2 * Math.PI) * t ** (z + 0.5) * Math.exp(-t) * x;
}

// Weibull strength factors that vary from grain to grain rather than from particle to particle: each particle takes the
// factor of the nearest of a set of seed points, one jittered into each cube of side `grain` (m): the scale over which the
// material's strength actually varies (concrete: its aggregate; ice: its crystals; wood: its fibre bundles and growth
// rings). Independent factors per particle would put a weak spot in every few cubic millimetres, and a specimen of any size
// would then fail at the strength of its weakest few, well below the strength measured on it.
export function weibullField(pos, m, grain, seed = 7) {
  checkSolidSize('weibullField', pos.length / 3, 'particles');
  const n = pos.length / 3, out = new Float32Array(n);
  if (!(m > 0)) return out.fill(1);
  if (!(grain > 0)) return weibullStrength(n, m, seed);
  const g = gammaFn(1 + 1 / m), cellHash = (a, b, c, k) => { let h = (Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(c, 83492791) ^ Math.imul(seed + k, 2654435761)) >>> 0; h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0; h = Math.imul(h ^ (h >>> 13), 3266489917) >>> 0; return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
  for (let i = 0; i < n; i++) {
    const x = pos[i * 3] / grain, y = pos[i * 3 + 1] / grain, z = pos[i * 3 + 2] / grain, a0 = Math.floor(x), b0 = Math.floor(y), c0 = Math.floor(z);
    let best = 1e9, u = 0.5;
    for (let a = a0 - 1; a <= a0 + 1; a++) for (let b = b0 - 1; b <= b0 + 1; b++) for (let c = c0 - 1; c <= c0 + 1; c++) {
      const px = a + cellHash(a, b, c, 1), py = b + cellHash(a, b, c, 2), pz = c + cellHash(a, b, c, 3), d = (x - px) ** 2 + (y - py) ** 2 + (z - pz) ** 2;
      if (d < best) { best = d; u = cellHash(a, b, c, 4); }
    }
    out[i] = Math.max(0.2, (-Math.log(1 - u * 0.999999)) ** (1 / m) / g);
  }
  return out;
}

// Grain directions for wood: a board's grain along `axis` with a slope (radians, about `tilt`), turned round knots by the
// flow-grain analogy (Phillips, Bodig & Goodman 1981, Wood Science 14(2):55-64; Goodman & Bodig 1978): the grain follows
// the streamlines of potential flow past each knot, a cylinder through the board along `knot.axis` of radius `knot.r`. Inside
// a knot the grain runs along the knot (its branch). Returns { grain: Float32Array 3n, knot: Uint8Array n }.
export function grainField(pos, { axis = [1, 0, 0], slope = 0, tilt = [0, 1, 0], knots = [] } = {}) {
  checkSolidSize('grainField', pos.length / 3, 'particles');
  const n = pos.length / 3, grain = new Float32Array(n * 3), knot = new Uint8Array(n);
  const nrm = v => { const l = Math.hypot(...v) || 1; return v.map(x => x / l); };
  const ax = nrm(axis), cs = Math.cos(slope), sn = Math.sin(slope), tl = nrm(tilt);
  const base = nrm([ax[0] * cs + tl[0] * sn, ax[1] * cs + tl[1] * sn, ax[2] * cs + tl[2] * sn]);
  for (let i = 0; i < n; i++) {
    let g = base.slice(); let inKnot = false;
    for (const k of knots) {
      const ka = nrm(k.axis), c = k.center;
      const d = [pos[i * 3] - c[0], pos[i * 3 + 1] - c[1], pos[i * 3 + 2] - c[2]];
      const along = d[0] * ka[0] + d[1] * ka[1] + d[2] * ka[2];
      const rad = [d[0] - along * ka[0], d[1] - along * ka[1], d[2] - along * ka[2]], r = Math.hypot(...rad);
      if (r < k.r) { g = ka; inKnot = true; break; }
      // potential flow past a cylinder, flow along the base grain projected off the knot's axis: u = U (1 - R^2/r^2 cos2t, -R^2/r^2 sin2t)
      const ex = nrm([base[0] - (base[0] * ka[0] + base[1] * ka[1] + base[2] * ka[2]) * ka[0], base[1] - (base[0] * ka[0] + base[1] * ka[1] + base[2] * ka[2]) * ka[1], base[2] - (base[0] * ka[0] + base[1] * ka[1] + base[2] * ka[2]) * ka[2]]);
      const ey = [ka[1] * ex[2] - ka[2] * ex[1], ka[2] * ex[0] - ka[0] * ex[2], ka[0] * ex[1] - ka[1] * ex[0]];
      const px = rad[0] * ex[0] + rad[1] * ex[1] + rad[2] * ex[2], py = rad[0] * ey[0] + rad[1] * ey[1] + rad[2] * ey[2];
      const R2 = (k.r * k.r) / (r * r), c2 = (px * px - py * py) / (r * r), s2 = 2 * px * py / (r * r);
      const ux = 1 - R2 * c2, uy = -R2 * s2;
      // the flow's turn, applied to this point's grain (knots compound)
      const along2 = g[0] * ex[0] + g[1] * ex[1] + g[2] * ex[2], gy = g[0] * ey[0] + g[1] * ey[1] + g[2] * ey[2];
      const rest = [g[0] - along2 * ex[0] - gy * ey[0], g[1] - along2 * ex[1] - gy * ey[1], g[2] - along2 * ex[2] - gy * ey[2]];
      const nx = along2 * ux - gy * uy, ny = along2 * uy + gy * ux;
      g = nrm([nx * ex[0] + ny * ey[0] + rest[0], nx * ex[1] + ny * ey[1] + rest[1], nx * ex[2] + ny * ey[2] + rest[2]]);
    }
    grain.set(g, i * 3); knot[i] = inKnot ? 1 : 0;
  }
  return { grain, knot };
}

// Hertz's contact time for a sphere (mass m, radius R, E1, nu1) striking a flat of (E2, nu2) at speed v (Johnson, Contact
// Mechanics, 1985, 11.2): t = 2.87 (m^2 / (R E*^2 v))^(1/5), 1/E* = (1 - nu1^2)/E1 + (1 - nu2^2)/E2. The grid stops a node
// in one substep, which makes a ball's push rise as a step and sends a spall pulse through a thin target that a real
// contact's rise over tens of microseconds does not: a collider's `compliance` (tau, s) spreads it, e.g. hertzTime / 4.
export function hertzTime({ m, R, E1, nu1 = 0.29, E2, nu2, v }) {
  const Es = 1 / ((1 - nu1 * nu1) / E1 + (1 - nu2 * nu2) / E2);
  return 2.87 * (m * m / (R * Es * Es * Math.max(v, 1e-6))) ** 0.2;
}

// Kinetic energy and momentum of the live particles (kg units from the solver), from a read() buffer
export function particleTotals(buf, solver) {
  let ke = 0, px = 0, py = 0, pz = 0, m = 0, alive = 0;
  for (let i = 0; i < solver.count; i++) {
    const o = i * ROW * 4, raw = buf[o + 3], mat = raw > 99.5 ? raw - 100 : raw;
    if (!(raw > 0.5)) continue;
    const mi = solver.params[Math.round(mat) - 1].rho * solver.Vp, vx = buf[o + 4], vy = buf[o + 5], vz = buf[o + 6];
    ke += 0.5 * mi * (vx * vx + vy * vy + vz * vz); px += mi * vx; py += mi * vy; pz += mi * vz; m += mi; alive++;
  }
  return { ke, p: [px, py, pz], mass: m, alive };
}
// the material index (from 0) of particle i in a read() buffer, and whether it is solid, dust or gone
export function particleState(buf, i) {
  const raw = buf[i * ROW * 4 + 3];
  if (raw > 99.5) return { mat: Math.round(raw - 100) - 1, state: 'dust' };
  if (raw > 0.5) return { mat: Math.round(raw) - 1, state: 'solid' };
  return { mat: Math.round(-raw > 99.5 ? -raw - 100 : -raw) - 1, state: 'gone' };
}

export { SOLIDS };
