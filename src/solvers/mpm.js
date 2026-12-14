// Origin: the material solver of an earlier standalone WebGPU demo (version of 2026-12-11). Daedala's mpm op
// (src/ops/sim.js) drives it; changes here must be deliberate and covered by test/physics.
// Changes from the original:
//   2026-12-11  fixed point: values are rounded to the nearest step instead of truncated toward zero, and the scale is
//               65536 instead of 8192. Truncation dropped small contributions (one substep of gravity on a low-weight
//               node) and biased mass and momentum differently, so free fall drifted: -8% at 0.1 s, +39% at 0.6 s, worse
//               with more substeps (test/physics/free-fall.ts).
//   2026-12-11  ghost mass: the density gather adds mirror images of the mass across the floor and the walls (pass 1b), so
//               layers next to them no longer pack to twice rest density (test/physics/water-settle.ts).
//   2026-12-12  floor friction is Coulomb, on the grid: a floor node takes at most mu times the speed it stops moving into the
//               floor from its sliding speed (mu from its particles, by mass). It was a per-substep damping of every particle
//               within a cell of the floor (sand 0.7), which glued the foot of a pile and stopped a collapsing column short
//               (test/physics/floor-friction.ts: a sliding sheet slows at mu g).
//   2026-12-12  side walls are mirror planes: nodes beyond a wall take their mirror's velocity (pass 3b), and nodes inside
//               take what their mirrors gathered (pass 3), as ghost particles would. Still water rose up the corners at
//               0.15 to 0.3 m/s; now 0.001 (test/physics/water-at-rest.ts).
//   2026-12-12  sand friction 0.62 (tan 32 deg, quartz sand) instead of 0.75 (37 deg): with the Coulomb floor, the column
//               collapse matches Lube et al.'s runout within 3% at dx 0.05 (test/physics/sand-column.ts).
//   2026-12-13  a custom boundary also gets the node's mass (o.boundary(X, v, cell, m)), so moving bodies can take the
//               momentum they stop (src/solvers/mpm-bodies.js).

// Material solver: MLS-MPM on WebGPU compute. One set of particles, several materials (water, sand, snow, mud, rubble, lava).
//
// All materials are "pressure from density + a stress that can yield":
//   pressure   p = K * max(rho - 1, 0)            rho is gathered from the grid, so it never drifts and nothing pulls in tension
//   shear      s' = 2G dev(D) + W s - s W          kept per particle in rate form (no deformation gradient, no SVD)
//   yield      |s| <= cohesion + friction * p      water: G = 0; sand: friction only; snow and mud: cohesion; lava: viscous
//   viscous    2 nu dev(D)
// Stresses are kinematic (divided by rest density), every particle has mass 1 and eight particles fill a cell at rest.
//
// A substep is four passes: scatter mass + momentum, gather density and scatter stress, update the grid (gravity, ground,
// solids, walls), gather back to the particles. The grid is rebuilt every substep, so its origin can move freely: the window
// follows the action.
import * as THREE from 'three/webgpu';
import {
  Fn, If, Loop, float, int, uint, vec3, vec4, ivec3, mat3, instancedArray, instanceIndex, uniform, uniformArray,
  atomicAdd, atomicLoad, atomicStore, floor, max, min, clamp, select, sqrt, dot, transpose, length, hash, abs, round, smoothstep, exp, mx_noise_vec3,
} from 'three/tsl';

export const MAT = { dead: 0, water: 1, sand: 2, snow: 3, mud: 4, rubble: 5, lava: 6 };
// K bulk, G shear, cohesion, friction | viscosity, floor friction (Coulomb coefficient at the floor), contact density (the
// gathered density, over the nodes the material is at, below which its grains are apart and carry no pressure; 0: none), unused
// (friction is the Drucker-Prager coefficient: |s| = sqrt(J2) <= cohesion + friction p. Matched to Mohr-Coulomb in triaxial
// compression, 6 sin(phi) / (sqrt(3) (3 - sin(phi))), sand's 0.62 is a friction angle of 27 degrees; createMPM's friction
// option sets a material's own, e.g. { sand: 1.0 } for heaps a few cells tall: see test/unit/mpm-bodies.test.js)
const MATERIALS = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [900, 0, 0, 0, 0.02, 0.0, 0, 0],        // water
  [900, 500, 0, 0.62, 0.0, 0.6, 0.62, 0],  // sand (contact density 0.62: grains apart carry nothing)
  [500, 300, 6, 0.45, 0.0, 0.4, 0, 0],    // snow
  [900, 200, 3, 0.10, 0.6, 0.6, 0, 0],    // mud
  [900, 600, 0, 0.95, 0.0, 0.8, 0, 0],    // rubble
  [900, 60, 1, 0.05, 4.0, 0.9, 0, 0],     // lava
];
const FP = 65536;   // fixed point for the atomic grid (headroom: node force sums stay below 2^31 / 10)
const fix = x => int(round(x));   // round to nearest: truncation toward zero biases every sum

export function createMPM(renderer, o = {}) {
  const NP = o.particles ?? 262144;
  const G = o.grid ?? [160, 96, 160], NG = G[0] * G[1] * G[2];
  const dx = o.dx ?? 0.5;
  const U = {
    origin: uniform(new THREE.Vector3(...(o.origin ?? [-G[0] * dx / 2, 0, -G[2] * dx / 2]))),
    dt: uniform(1 / 240), gravity: uniform(9.81), floorY: uniform(o.floorY ?? 0), time: uniform(0),
    // (every solid material's contact density, overriding the table's; -1: the table's own)
    contactDensity: uniform(o.contactDensity ?? -1),
    // wind on released particles (setWind): drag toward wind + turbulence, fading near the floor and outside [t0, t1]
    wind: uniform(new THREE.Vector3()), windOn: uniform(0), windDrag: uniform(2), windTurb: uniform(0), windScale: uniform(1),
    floorMu: uniform(o.floorFriction ?? -1),   // >= 0: the floor's Coulomb friction for every material (else each material's own)
    windFade0: uniform(0), windFade: uniform(0), windT0: uniform(0), windT1: uniform(1e9), windRamp: uniform(0),
  };
  // (o.friction: { material: coefficient }: a material's own internal friction, in place of the table's)
  const own = Object.entries(o.friction ?? {}).map(([k, f]) => { if (!(k in MAT) || !(f >= 0)) throw new Error(`createMPM: friction for ${k}: ${f}`); return [MAT[k], f]; });
  const P1 = uniformArray(MATERIALS.map((m, i) => new THREE.Vector4(m[0], m[1], m[2], own.find(e => e[0] === i)?.[1] ?? m[3])));
  const P2 = uniformArray(MATERIALS.map(m => new THREE.Vector4(m[4], m[5], m[6], m[7])));

  // particles: pos.w = material, vel.w = temperature, C columns with shear stress in the w's (sxx, syy, sxy), S = (sxz, syz, rest timer, pressure)
  const pPos = instancedArray(NP, 'vec4'), pVel = instancedArray(NP, 'vec4');
  const pCS = instancedArray(NP * 4, 'vec4');   // per particle: C column 0, 1, 2 and S (one buffer: a pass may bind only eight)
  const gAcc = instancedArray(NG * 4, 'int').toAtomic();   // momentum xyz, mass (fixed point)
  const gFric = instancedArray(NG, 'int').toAtomic();      // mass-weighted floor friction of the particles at each node (fixed point)
  const gVel = instancedArray(NG, 'vec4');                 // velocity xyz, mass
  const pHold = instancedArray(NP, 'vec2');                 // per particle: held in place until this time (s); its wind drag (1/s, 0: the default)

  const cellIndex = c => c.x.add(c.y.mul(G[0])).add(c.z.mul(G[0] * G[1]));
  const inGrid = c => c.x.greaterThanEqual(0).and(c.y.greaterThanEqual(0)).and(c.z.greaterThanEqual(0))
    .and(c.x.lessThan(G[0])).and(c.y.lessThan(G[1])).and(c.z.lessThan(G[2]));
  // quadratic B-spline weights around the particle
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
            const w = wx.x.mul(wy.y).mul(wz.z);
            const dpos = vec3(gi, gj, gk).sub(st.fx).mul(dx);
            fn(cellIndex(c), w, dpos);
          });
        });
      });
    });
  };

  // ---- pass 1: mass and momentum to the grid
  const p2g1 = Fn(() => {
    const P = pPos.element(instanceIndex);
    If(P.w.greaterThan(0.5), () => {
      const v = pVel.element(instanceIndex).xyz;
      const C = mat3(pCS.element(int(instanceIndex).mul(4)).xyz, pCS.element(int(instanceIndex).mul(4).add(1)).xyz, pCS.element(int(instanceIndex).mul(4).add(2)).xyz);
      const st = stencil(P.xyz), mu = select(U.floorMu.greaterThanEqual(0), U.floorMu, P2.element(int(P.w.add(0.5))).y);
      each27(st, (ci, w, dpos) => {
        const mv = v.add(C.mul(dpos)).mul(w).mul(FP);
        const b = ci.mul(4);
        atomicAdd(gAcc.element(b), fix(mv.x)); atomicAdd(gAcc.element(b.add(1)), fix(mv.y)); atomicAdd(gAcc.element(b.add(2)), fix(mv.z));
        atomicAdd(gAcc.element(b.add(3)), fix(w.mul(FP)));
        atomicAdd(gFric.element(ci), fix(w.mul(mu).mul(FP)));
      });
    });
  })().compute(NP);

  // ---- pass 1b: node mass for the density gather, with mirror images across the floor and the walls ("ghost" mass).
  // A particle within a cell of the floor or a wall sees no mass beyond it, reads a low density and packs until the reading
  // reaches 1: water settled about a cell too shallow (test/physics/water-settle.ts). Each node gets the mass at its mirror
  // nodes too. The mirror planes are where the boundaries hold particles: the floor at node 2 (y = floorY), the side walls at
  // node 1.5 and G - 2.5 (particles are held a quarter cell inside them, in pass 4). The top stays open. Off when a custom boundary is given (o.boundary)
  // unless o.ghostWalls is set.
  const ghostWalls = o.ghostWalls ?? !o.boundary;
  const massAt = c => select(inGrid(c), float(atomicLoad(gAcc.element(cellIndex(clamp(c, ivec3(0), ivec3(G[0] - 1, G[1] - 1, G[2] - 1))).mul(4).add(3)))), float(0));
  const ghostPass = Fn(() => {
    const id = int(instanceIndex);
    const cz = id.div(G[0] * G[1]), cy = id.sub(cz.mul(G[0] * G[1])).div(G[0]), cx = id.sub(cz.mul(G[0] * G[1])).sub(cy.mul(G[0]));
    const m = massAt(ivec3(cx, cy, cz)).toVar();
    if (ghostWalls) {
      const wall = (c, n) => select(c.lessThan(n >> 1), int(3).sub(c), int(2 * n - 5).sub(c));
      const rx = wall(cx, G[0]), rz = wall(cz, G[2]), ry = select(cy.lessThan(G[1] >> 1), int(4).sub(cy), int(-1));
      for (const [ax, ay, az] of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0], [1, 0, 1], [0, 1, 1], [1, 1, 1]]) {
        m.addAssign(massAt(ivec3(ax ? rx : cx, ay ? ry : cy, az ? rz : cz)));
      }
    }
    gVel.element(instanceIndex).w.assign(m.div(FP));
  })().compute(NG);

  // ---- pass 2: density at the particle, stress, force to the grid
  const p2g2 = Fn(() => {
    const P = pPos.element(instanceIndex);
    If(P.w.greaterThan(0.5), () => {
      const mat = int(P.w.add(0.5));
      const m1 = P1.element(mat), m2 = P2.element(mat);
      const c0 = pCS.element(int(instanceIndex).mul(4)), c1 = pCS.element(int(instanceIndex).mul(4).add(1)), c2 = pCS.element(int(instanceIndex).mul(4).add(2)), sv = pCS.element(int(instanceIndex).mul(4).add(3));
      const st = stencil(P.xyz);
      const rho = float(0).toVar(), wocc = float(0).toVar();
      each27(st, (ci, w) => { const nm = gVel.element(ci).w; rho.addAssign(nm.mul(w)); wocc.addAssign(select(nm.greaterThan(0.5), w, 0.0)); });   // node mass with ghosts (pass 1b)
      rho.assign(rho.div(8));
      // (the density over the nodes the material is at: a particle at a free surface reads as dense as the material it is
      // the skin of, while grains strewn apart (a falling stream, a loose heap) read as loose as they are)
      const rhoIn = rho.div(max(wocc, 0.25));
      const C = mat3(c0.xyz, c1.xyz, c2.xyz), Ct = transpose(C);
      const D = C.add(Ct).mul(0.5), W = C.sub(Ct).mul(0.5);
      const trD = c0.x.add(c1.y).add(c2.z);
      const I3 = mat3(1, 0, 0, 0, 1, 0, 0, 0, 1);
      // Fluids (G = 0) take their pressure from the gathered density. Materials that can hold a slope carry it per particle in
      // rate form instead (a density estimate reads low within a cell of any free surface, which would leave the skin of a pile
      // with no strength); the density term only guards against real over-crowding.
      // Grains apart carry no stress: below its contact density (m2.z, 0 for none) a material's pressure is dropped, so a loose
      // heap or a stream landing packs down until its grains touch, instead of the pressure its arrival built holding it up
      // as a sparse foam (a heap of sand poured into a bucket stood at a tenth of its density).
      const contactAt = select(U.contactDensity.greaterThanEqual(0.0), U.contactDensity, m2.z);
      // (and from there to its packed density it stiffens as it packs: a bed settling under its own weight packs down to it
      // rather than standing wherever its grains first met)
      const stiff = select(contactAt.greaterThan(0.0).and(trD.lessThan(0.0)), smoothstep(0.82, 1.0, rhoIn), float(1.0));
      const pRate = select(contactAt.greaterThan(0.0).and(rhoIn.lessThan(contactAt)), float(0.0), max(sv.w.sub(m1.x.mul(trD).mul(U.dt).mul(stiff)), 0.0));
      const solid = m1.y.greaterThan(0.0);
      const p = select(solid, max(pRate, m1.x.mul(max(rho.sub(1.0), 0.0))), m1.x.mul(max(rho.sub(1.0), 0.0))).toVar();
      pCS.element(int(instanceIndex).mul(4).add(3)).w.assign(select(solid, pRate, 0.0));
      const devD = D.sub(I3.mul(trD.div(3.0)));
      const szz = c0.w.add(c1.w).negate();
      const s = mat3(vec3(c0.w, c2.w, sv.x), vec3(c2.w, c1.w, sv.y), vec3(sv.x, sv.y, szz));
      const sn = s.add(devD.mul(m1.y.mul(2.0)).add(W.mul(s)).sub(s.mul(W)).mul(U.dt)).toVar();
      const a0 = sn.element(0), a1 = sn.element(1), a2 = sn.element(2);
      const j2 = sqrt(dot(a0, a0).add(dot(a1, a1)).add(dot(a2, a2)).mul(0.5));
      const tmax = m1.z.add(m1.w.mul(p));
      const k = min(float(1.0), tmax.div(max(j2, 1e-6)));
      sn.assign(sn.mul(k));
      pCS.element(int(instanceIndex).mul(4)).w.assign(sn.element(0).x); pCS.element(int(instanceIndex).mul(4).add(1)).w.assign(sn.element(1).y); pCS.element(int(instanceIndex).mul(4).add(2)).w.assign(sn.element(0).y);
      pCS.element(int(instanceIndex).mul(4).add(3)).x.assign(sn.element(0).z); pCS.element(int(instanceIndex).mul(4).add(3)).y.assign(sn.element(1).z);
      const sigma = sn.add(devD.mul(m2.x.mul(2.0))).sub(I3.mul(p));
      const A = sigma.mul(U.dt.mul(-4.0 / (dx * dx)).div(max(rho, 0.35))).toVar();
      each27(st, (ci, w, dpos) => {
        const f = A.mul(dpos).mul(w).mul(FP);
        const b = ci.mul(4);
        atomicAdd(gAcc.element(b), fix(f.x)); atomicAdd(gAcc.element(b.add(1)), fix(f.y)); atomicAdd(gAcc.element(b.add(2)), fix(f.z));
      });
    });
  })().compute(NP);

  // ---- pass 3: grid velocities, gravity, boundaries; clears the accumulators
  // o.boundary(nodeWorldPos, velocityVar, cellIvec3, nodeMass) may be supplied to add the terrain and solids (daedala/solvers/mpm-bodies:
  // moving bodies that the material pushes on); the default is a floor and walls.
  // With mirror walls (pass 3b), a node within two of a side wall plane also takes what its mirror node beyond the plane
  // gathered (mass, momentum with the normal part reversed, friction weight): what ghost particles would have given it.
  const fold = (c, n) => select(c.equal(2), int(1), select(c.equal(3), int(0), select(c.equal(n - 3), int(n - 2), select(c.equal(n - 4), int(n - 1), int(-1)))));
  const gridUpdate = Fn(() => {
    const b = int(instanceIndex).mul(4);
    const id = int(instanceIndex);
    const cz = id.div(G[0] * G[1]), cy = id.sub(cz.mul(G[0] * G[1])).div(G[0]), cx = id.sub(cz.mul(G[0] * G[1])).sub(cy.mul(G[0]));
    const mRaw = float(atomicLoad(gAcc.element(b.add(3)))).toVar(), momRaw = vec3(float(atomicLoad(gAcc.element(b))), float(atomicLoad(gAcc.element(b.add(1)))), float(atomicLoad(gAcc.element(b.add(2))))).toVar();
    const frRaw = float(atomicLoad(gFric.element(instanceIndex))).toVar();
    if (ghostWalls) {
      const fx = fold(cx, G[0]), fz = fold(cz, G[2]);
      const add = (nx, nz, sx, sz) => {
        const c = cellIndex(ivec3(nx, cy, nz)), bb = c.mul(4);
        mRaw.addAssign(float(atomicLoad(gAcc.element(bb.add(3)))));
        momRaw.addAssign(vec3(float(atomicLoad(gAcc.element(bb))).mul(sx), float(atomicLoad(gAcc.element(bb.add(1)))), float(atomicLoad(gAcc.element(bb.add(2)))).mul(sz)));
        frRaw.addAssign(float(atomicLoad(gFric.element(c))));
      };
      If(fx.greaterThanEqual(0), () => { add(fx, cz, -1, 1); });
      If(fz.greaterThanEqual(0), () => { add(cx, fz, 1, -1); });
      If(fx.greaterThanEqual(0).and(fz.greaterThanEqual(0)), () => { add(fx, fz, -1, -1); });
    }
    const m = mRaw.div(FP);
    const out = vec4(0).toVar();
    If(m.greaterThan(1e-4), () => {
      const mom = momRaw.div(FP);
      const v = mom.div(m).toVar();
      v.y.subAssign(U.gravity.mul(U.dt));
      const X = vec3(cx, cy, cz).mul(dx).add(U.origin);
      If(cx.lessThan(2).and(v.x.lessThan(0)), () => { v.x.assign(0); }); If(cx.greaterThan(G[0] - 3).and(v.x.greaterThan(0)), () => { v.x.assign(0); });
      If(cz.lessThan(2).and(v.z.lessThan(0)), () => { v.z.assign(0); }); If(cz.greaterThan(G[2] - 3).and(v.z.greaterThan(0)), () => { v.z.assign(0); });
      If(cy.greaterThan(G[1] - 3).and(v.y.greaterThan(0)), () => { v.y.assign(0); });
      if (o.boundary) o.boundary(X, v, ivec3(cx, cy, cz), m);
      // the floor: stops what moves into it, and Coulomb friction takes at most mu times that from the sliding speed
      else If(X.y.lessThan(U.floorY.add(dx * 0.5)), () => {
        If(v.y.lessThan(0), () => {
          // (toVar: TSL expressions are lazy, so read the speeds before v.y is zeroed)
          const mu = frRaw.div(FP).div(m).toVar(), vn = v.y.negate().toVar(), vt = length(v.xz).toVar();
          v.y.assign(0);
          v.xz.mulAssign(max(float(0), float(1).sub(mu.mul(vn).div(max(vt, 1e-6)))));
        });
      });
      out.assign(vec4(v, m));
    });
    gVel.element(instanceIndex).assign(out);
    // (nodes beyond a mirror wall are read by their mirrors in this pass: pass 3b clears them)
    const keep = ghostWalls ? cx.lessThan(2).or(cx.greaterThan(G[0] - 3)).or(cz.lessThan(2)).or(cz.greaterThan(G[2] - 3)) : null;
    const clear = () => {
      atomicStore(gAcc.element(b), int(0)); atomicStore(gAcc.element(b.add(1)), int(0)); atomicStore(gAcc.element(b.add(2)), int(0)); atomicStore(gAcc.element(b.add(3)), int(0));
      atomicStore(gFric.element(instanceIndex), int(0));
    };
    if (keep) If(keep.not(), clear); else clear();
  })().compute(NG);

  // ---- pass 3b: side walls as mirror planes. Nodes beyond a wall plane (node 1.5 and G - 2.5) get mass and forces from one side
  // only, so their velocities along the wall were free to run away: still water rose up the corners at 0.3 m/s. Each takes the
  // velocity of its mirror node inside, with the normal part reversed (a free-slip symmetry plane, as the ghost mass assumes).
  const wallMirror = Fn(() => {
    const id = int(instanceIndex);
    const cz = id.div(G[0] * G[1]), cy = id.sub(cz.mul(G[0] * G[1])).div(G[0]), cx = id.sub(cz.mul(G[0] * G[1])).sub(cy.mul(G[0]));
    const outX = cx.lessThan(2).or(cx.greaterThan(G[0] - 3)), outZ = cz.lessThan(2).or(cz.greaterThan(G[2] - 3));
    If(outX.or(outZ), () => {
      const mx = select(outX, select(cx.lessThan(2), int(3).sub(cx), int(2 * G[0] - 5).sub(cx)), cx);
      const mz = select(outZ, select(cz.lessThan(2), int(3).sub(cz), int(2 * G[2] - 5).sub(cz)), cz);
      const src = gVel.element(cellIndex(ivec3(mx, cy, mz))).xyz;
      const v = vec3(select(outX, src.x.negate(), src.x), src.y, select(outZ, src.z.negate(), src.z));
      gVel.element(instanceIndex).xyz.assign(v);
      const b = id.mul(4);
      atomicStore(gAcc.element(b), int(0)); atomicStore(gAcc.element(b.add(1)), int(0)); atomicStore(gAcc.element(b.add(2)), int(0)); atomicStore(gAcc.element(b.add(3)), int(0));
      atomicStore(gFric.element(instanceIndex), int(0));
    });
  })().compute(NG);

  // ---- pass 4: grid back to particles, move
  // o.collide(oldPos, pos, vel) (pos and vel variables) may put the particle back out of solids (daedala/solvers/mpm-bodies);
  // o.afterMove(pos, vel, material, restTimer, lo, hi, extra) (all variables; extra = lava temperature or age) may kill, deposit or edit the particle.
  const g2p = Fn(() => {
    const P = pPos.element(instanceIndex);
    If(P.w.greaterThan(0.5), () => {
      const st = stencil(P.xyz);
      const v = vec3(0).toVar(), b0 = vec3(0).toVar(), b1 = vec3(0).toVar(), b2 = vec3(0).toVar();
      each27(st, (ci, w, dpos) => {
        const gv = gVel.element(ci).xyz.mul(w);
        v.addAssign(gv);
        b0.addAssign(gv.mul(dpos.x)); b1.addAssign(gv.mul(dpos.y)); b2.addAssign(gv.mul(dpos.z));   // columns of sum(w v dpos^T)
      });
      const k = 4.0 / (dx * dx);
      pCS.element(int(instanceIndex).mul(4)).xyz.assign(b0.mul(k)); pCS.element(int(instanceIndex).mul(4).add(1)).xyz.assign(b1.mul(k)); pCS.element(int(instanceIndex).mul(4).add(2)).xyz.assign(b2.mul(k));
      // held particles stay where they are, as solid material the others land on; released ones may be carried by the wind
      const hold = pHold.element(instanceIndex), held = U.time.lessThan(hold.x);
      If(held, () => {
        v.assign(vec3(0));
        pCS.element(int(instanceIndex).mul(4)).xyz.assign(vec3(0)); pCS.element(int(instanceIndex).mul(4).add(1)).xyz.assign(vec3(0)); pCS.element(int(instanceIndex).mul(4).add(2)).xyz.assign(vec3(0));
      });
      If(held.not().and(U.windOn.greaterThan(0.5)), () => {
        // (smoothstep is undefined when its edges meet: no ramp, or an end too far away for float precision)
        const t = U.time, ramped = U.windRamp.greaterThan(0);
        const on = select(ramped, smoothstep(U.windT0, U.windT0.add(U.windRamp), t), select(t.greaterThanEqual(U.windT0), float(1), float(0)));
        const off = select(U.windT1.greaterThan(1e8), float(1), select(ramped, float(1).sub(smoothstep(U.windT1.sub(U.windRamp), U.windT1, t)), select(t.lessThan(U.windT1), float(1), float(0))));
        const env = on.mul(off);
        const air = select(U.windFade.greaterThan(U.windFade0), smoothstep(U.windFade0, U.windFade, P.y.sub(U.floorY)), float(1));
        const w = U.wind.add(mx_noise_vec3(P.xyz.div(U.windScale).add(vec3(t.mul(0.8), 0, t.mul(0.3)))).mul(U.windTurb));
        const k = float(1).sub(exp(select(hold.y.greaterThan(0), hold.y, U.windDrag).mul(U.dt).negate()));
        v.addAssign(w.mul(env).sub(v).mul(k.mul(air).mul(env)));
      });
      const sp = length(v), vmax = float(0.45 * dx).div(U.dt);   // never more than half a cell a substep
      v.assign(v.mul(min(float(1.0), vmax.div(max(sp, 1e-5)))));
      const X = P.xyz.add(v.mul(U.dt)).toVar();
      // With ghost mass, particles stay a quarter cell inside the mirror planes (half the rest spacing), so no particle sits on
      // its own image: one pressed onto a plane would count twice (four times in a corner) and be pushed up the walls.
      const lo = ghostWalls ? U.origin.add(vec3(1.75, 2.25, 1.75).mul(dx)) : U.origin.add(dx * 1.5);
      const hi = U.origin.add(vec3(G[0] - (ghostWalls ? 2.75 : 2.5), G[1] - 2.5, G[2] - (ghostWalls ? 2.75 : 2.5)).mul(dx));
      // solids that keep each particle on its own side (daedala/solvers/mpm-bodies' collide: thin walls), from its old position
      if (o.collide) o.collide(P.xyz, X, v);
      const mat = P.w.toVar();
      const rest = pCS.element(int(instanceIndex).mul(4).add(3)).z.toVar(), tw = pVel.element(instanceIndex).w.toVar();
      if (o.afterMove) o.afterMove(X, v, mat, rest, lo, hi, tw);
      else X.assign(clamp(X, lo, hi));   // (floor friction acts on the grid, pass 3)
      pCS.element(int(instanceIndex).mul(4).add(3)).z.assign(rest);
      pPos.element(instanceIndex).assign(vec4(X, mat));
      pVel.element(instanceIndex).assign(vec4(v, tw));
    });
  })().compute(NP);

  const passes = ghostWalls ? [p2g1, ghostPass, p2g2, gridUpdate, wallMirror, g2p] : [p2g1, ghostPass, p2g2, gridUpdate, g2p];
  function step(dt, substeps = 4) {
    U.dt.value = dt / substeps;
    for (let i = 0; i < substeps; i++) renderer.compute(passes);
    U.time.value += dt;
  }
  // write particles from the CPU (setup and tests); runtime spawning is done on the GPU by the world code
  // per particle: [release time (s), wind drag (1/s; 0: the default)] * n
  function setHolds(list) { pHold.value.array.fill(0); pHold.value.array.set(list); pHold.value.needsUpdate = true; }
  function setWind(w) {
    U.windOn.value = 1; U.wind.value.set(...(w.velocity ?? [0, 0, 0])); U.windDrag.value = w.drag ?? 2; U.windTurb.value = w.turbulence ?? 0; U.windScale.value = w.scale ?? 1;
    const gf = Array.isArray(w.groundFade) ? w.groundFade : [0, w.groundFade ?? 0];
    U.windFade0.value = gf[0]; U.windFade.value = gf[1]; U.windT0.value = w.start ?? 0; U.windT1.value = w.end ?? 1e9; U.windRamp.value = w.ramp ?? 0;
  }
  function setParticles(list) {   // list: Float32Array of [x, y, z, material, vx, vy, vz, temperature] * n, starting at index 0
    const n = list.length / 8, pa = pPos.value.array, va = pVel.value.array;
    pa.fill(0); va.fill(0); pCS.value.array.fill(0);
    for (let i = 0; i < n; i++) {
      pa.set(list.subarray(i * 8, i * 8 + 4), i * 4); va.set(list.subarray(i * 8 + 4, i * 8 + 8), i * 4); 
    }
    for (const b of [pPos, pVel, pCS]) b.value.needsUpdate = true;
  }
  return { NP, G, NG, dx, U, P1, P2, pPos, pVel, pCS, gAcc, gVel, pHold, passes, step, setParticles, setHolds, setWind, cellIndex, stencil, each27 };
}
