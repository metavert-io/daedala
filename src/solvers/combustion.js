// Fire on the GPU: the smoke solver's stable fluids extended with combustion. Each cell carries fuel gas (pyrolysis gas from
// burning solids), temperature (degrees above the surrounding air), soot and spent air (the share of its oxygen used up).
// Fuel burns where it is hot enough and there is oxygen: it heats the gas, makes soot, uses up oxygen and makes the gas
// expand (the burning sheet pushes outward, which is what makes flames lick). Soot burns away again where it is hot and
// meets fresh air (a flame's luminous tips end where its soot is used up); what escapes is smoke. Hot gas rises (buoyancy),
// cools by radiating (fast when hot: T^4) and by mixing; vorticity confinement keeps the small curls that the grid would
// smooth away. Sources: up to 64 capsules (burning limbs, a crown, a log) with their own rates, and a ground layer (a fire on
// the surface, per column). The box is open (air flows in and out of its sides and top), its floor follows the terrain.
// It can be moved: recenter() shifts everything by whole cells to follow the action, and a coarser grid of the same solver
// carries the smoke column above.
//
// Layout as the smoke solver: velocity on cell faces (MAC), u on x faces (NX + 1) NY NZ, v on y faces, w on z faces; scalars
// at cell centres as vec4 (fuel, temperature, soot, spent).
//
// createCombustion(renderer, { nx, ny, nz, dx, origin: [x, y, z] (world position of the grid's corner), ground: Float32Array
// (NX NZ: terrain height, world y, per column; optional), buoyancy (m/s^2 per kelvin, default g / 290), ignition (K above air:
// fuel burns above it), burnRate (1/s), heat (K per unit of fuel burned), sootYield, sootBurn (1/s), expansion (1/s per unit
// of fuel burned per s), cooling (K/s at the reference temperature), coolingRef (K), mixing (1/s: relaxation to the air),
// drag (1/s: the air's pull toward the wind everywhere, standing in for entrainment), airReturn (1/s: spent air refreshed),
// vorticity (confinement strength), wind: [x, y, z] (m/s), windRate (1/s, at the sides), iterations, emitters: 64,
// velocityAdvection: 'maccormack' | 'semi-lagrangian', texture: true (a 3D texture for drawing) })
// -> { step(dt, substeps), setEmitter(k, { a, b, radius, fuel, heat, soot, speed }), clearEmitters(), groundSource (a
// storage buffer NX NZ vec4: fuel/s, heat K/s, soot/s, upward m/s; write it with your own compute pass, or setGroundSource
// (Float32Array)), recenter(origin), reset(), texture (Storage3DTexture: r temperature / 1000, g soot, b burn rate, a fuel),
// buffers, U, readback(), velocityNode(p), stats() }
import { Fn, If, Loop, float, int, vec2, vec3, vec4, instancedArray, instanceIndex, uniform, uniformArray, floor, clamp, mix, max, min, select, abs, length, normalize, cross, dot, exp, pow, smoothstep, textureStore, ivec3, uvec3, mx_noise_vec3, hash } from 'three/tsl';
import * as THREE from 'three/webgpu';

export const COMBUSTION = {
  buoyancy: 0.014, ignition: 380, burnRate: 40, heat: 900, sootYield: 0.12, sootBurn: 3.5, expansion: 1.6,
  cooling: 2000, coolingRef: 1000, mixing: 1.2, vorticity: 0.6, windRate: 1.5, smokeLoss: 0.02, drag: 0, airReturn: 3.5, maxSpeed: 20,
  turbulence: 30, turbulenceScale: 1.6, disturbance: 25, stoich: 3, entrain: 0,
};

export function createCombustion(renderer, o) {
  const NX = o.nx, NY = o.ny, NZ = o.nz, NC = NX * NY * NZ, dx = o.dx, NG = NX * NZ;
  const NU = (NX + 1) * NY * NZ, NV = NX * (NY + 1) * NZ, NW = NX * NY * (NZ + 1);
  const P = { ...COMBUSTION, ...o };
  const buf = (n, type = 'float') => instancedArray(n, type);
  const uA = buf(NU), uB = buf(NU), vA = buf(NV), vB = buf(NV), wA = buf(NW), wB = buf(NW);
  const sA = buf(NC, 'vec4'), sB = buf(NC, 'vec4');
  const pA = buf(NC), pB = buf(NC), div = buf(NC), vort = buf(NC, 'vec4');
  const groundH = instancedArray(o.ground ? Float32Array.from(o.ground) : new Float32Array(NG).fill(-1e9), 'float');
  const groundSource = buf(NG, 'vec4');
  const origin = uniform(new THREE.Vector3(...(o.origin ?? [0, 0, 0])));
  const ME = o.emitters ?? 64;
  const emA = uniformArray(Array.from({ length: ME }, () => new THREE.Vector4(0, -1e9, 0, 0)), 'vec4');   // a, radius
  const emB = uniformArray(Array.from({ length: ME }, () => new THREE.Vector4(0, -1e9, 0, 0)), 'vec4');   // b, unused
  const emR = uniformArray(Array.from({ length: ME }, () => new THREE.Vector4()), 'vec4');                // fuel/s, heat K/s, soot/s, speed m/s
  const U = {
    dt: uniform(1 / 60), time: uniform(0), emitters: uniform(0, 'int'),
    buoyancy: uniform(P.buoyancy), ignition: uniform(P.ignition), burnRate: uniform(P.burnRate), heat: uniform(P.heat), sootYield: uniform(P.sootYield),
    sootBurn: uniform(P.sootBurn), expansion: uniform(P.expansion), cooling: uniform(P.cooling), coolingRef: uniform(P.coolingRef), mixing: uniform(P.mixing),
    vorticity: uniform(P.vorticity), wind: uniform(new THREE.Vector3(...(o.wind ?? [0, 0, 0]))), windRate: uniform(P.windRate), smokeLoss: uniform(P.smokeLoss),
    drag: uniform(P.drag), airReturn: uniform(P.airReturn), maxSpeed: uniform(P.maxSpeed), stoich: uniform(P.stoich), entrain: uniform(P.entrain),
    // turbulence: an animated noise force (m/s^2) where the gas is hot, eddies about turbulenceScale m across; disturbance:
    // random kicks cell by cell where it burns (breaks a flame's sheet into tongues). The projection keeps both
    // divergence-free.
    turbulence: uniform(P.turbulence), turbulenceScale: uniform(P.turbulenceScale), disturbance: uniform(P.disturbance),
    groundDepth: uniform(o.groundDepth ?? 1.5),   // cells above the ground the ground source fills
  };
  const maccormack = (o.velocityAdvection ?? 'maccormack') === 'maccormack';

  const idx3 = (i, j, k, A, B) => i.add(j.mul(A)).add(k.mul(A * B));
  const coords = (A, B) => { const id = int(instanceIndex); const k = id.div(A * B), r = id.sub(k.mul(A * B)); return [r.mod(A), r.div(A), k]; };
  // world y of a cell row's centre, and whether a cell is under the ground (solid)
  const cellY = j => origin.y.add(float(j).add(0.5).mul(dx));
  const groundAt = (i, k) => groundH.element(clamp(k, 0, NZ - 1).mul(NX).add(clamp(i, 0, NX - 1)));
  const isSolid = (i, j, k) => {
    const inside = i.greaterThanEqual(0).and(i.lessThan(NX)).and(k.greaterThanEqual(0)).and(k.lessThan(NZ)).and(j.greaterThanEqual(0)).and(j.lessThan(NY));
    return inside.and(cellY(j).lessThan(groundAt(i, k))).or(j.lessThan(0));
  };
  const sampler = (b, A, B, C, off) => p => {
    const g = p.sub(off), f = floor(g), i0 = clamp(int(f.x), 0, A - 2), j0 = clamp(int(f.y), 0, B - 2), k0 = clamp(int(f.z), 0, C - 2);
    const tx = clamp(g.x.sub(float(i0)), 0, 1), ty = clamp(g.y.sub(float(j0)), 0, 1), tz = clamp(g.z.sub(float(k0)), 0, 1);
    const at = (a, bb, c) => b.element(idx3(min(i0.add(a), A - 1), min(j0.add(bb), B - 1), min(k0.add(c), C - 1), A, B));
    const x00 = mix(at(0, 0, 0), at(1, 0, 0), tx), x10 = mix(at(0, 1, 0), at(1, 1, 0), tx), x01 = mix(at(0, 0, 1), at(1, 0, 1), tx), x11 = mix(at(0, 1, 1), at(1, 1, 1), tx);
    return mix(mix(x00, x10, ty), mix(x01, x11, ty), tz);
  };
  const off = (a, b, c) => vec3(a, b, c);
  const sU = b => sampler(b, NX + 1, NY, NZ, off(0, 0.5, 0.5)), sV = b => sampler(b, NX, NY + 1, NZ, off(0.5, 0, 0.5)), sW = b => sampler(b, NX, NY, NZ + 1, off(0.5, 0.5, 0));
  const sS = b => sampler(b, NX, NY, NZ, off(0.5, 0.5, 0.5));
  const velAt = (ub, vb, wb, p) => vec3(sU(ub)(p), sV(vb)(p), sW(wb)(p));
  const faceDims = w => (w === 0 ? [NX + 1, NY, NZ] : w === 1 ? [NX, NY + 1, NZ] : [NX, NY, NZ + 1]);
  const faceOff = w => (w === 0 ? [0, 0.5, 0.5] : w === 1 ? [0.5, 0, 0.5] : [0.5, 0.5, 0]);
  const facePos = w => { const d = faceDims(w), o3 = faceOff(w), [i, j, k] = coords(d[0], d[1]); return vec3(float(i).add(o3[0]), float(j).add(o3[1]), float(k).add(o3[2])); };
  const faceSamp = [sU, sV, sW];

  // ---- velocity advection: MacCormack (forward, back, correct, clamped) or plain semi-Lagrangian
  const mc = maccormack ? [NU, NV, NW].map(n => ({ F: buf(n), R: buf(n), B: buf(n, 'vec2') })) : null;
  const advectFace = (w, dst) => Fn(() => {
    const p = facePos(w), back = p.sub(velAt(uA, vA, wA, p).mul(U.dt.div(dx)));
    dst.element(instanceIndex).assign(faceSamp[w]([uA, vA, wA][w])(back));
  })().compute(faceDims(w).reduce((a, b) => a * b));
  const faceForward = w => {
    const d = faceDims(w), o3 = faceOff(w), self = [uA, vA, wA][w], { F, B } = mc[w];
    return Fn(() => {
      const p = facePos(w), back = p.sub(velAt(uA, vA, wA, p).mul(U.dt.div(dx)));
      F.element(instanceIndex).assign(faceSamp[w](self)(back));
      const g = back.sub(off(...o3)), f = floor(g);
      const i0 = clamp(int(f.x), 0, d[0] - 2), j0 = clamp(int(f.y), 0, d[1] - 2), k0 = clamp(int(f.z), 0, d[2] - 2);
      const lo = float(1e30).toVar(), hi = float(-1e30).toVar();
      for (const [a, b, c] of [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]]) {
        const e = self.element(idx3(min(i0.add(a), d[0] - 1), min(j0.add(b), d[1] - 1), min(k0.add(c), d[2] - 1), d[0], d[1]));
        lo.assign(min(lo, e)); hi.assign(max(hi, e));
      }
      B.element(instanceIndex).assign(vec2(lo, hi));
    })().compute(d[0] * d[1] * d[2]);
  };
  const faceBack = w => { const d = faceDims(w), { F, R } = mc[w]; return Fn(() => { const p = facePos(w); R.element(instanceIndex).assign(faceSamp[w](F)(p.add(velAt(uA, vA, wA, p).mul(U.dt.div(dx))))); })().compute(d[0] * d[1] * d[2]); };
  const faceCorrect = (w, dst) => { const d = faceDims(w), self = [uA, vA, wA][w], { F, R, B } = mc[w]; return Fn(() => { const b = B.element(instanceIndex); dst.element(instanceIndex).assign(clamp(F.element(instanceIndex).add(self.element(instanceIndex).sub(R.element(instanceIndex)).mul(0.5)), b.x, b.y)); })().compute(d[0] * d[1] * d[2]); };

  // ---- scalar advection by MacCormack, clamped
  const sH = buf(NC, 'vec4'), sT = buf(NC, 'vec4'), sLo = buf(NC, 'vec4'), sHi = buf(NC, 'vec4');
  const centre = () => { const [i, j, k] = coords(NX, NY); return { i, j, k, p: vec3(float(i).add(0.5), float(j).add(0.5), float(k).add(0.5)) }; };
  const scalarForward = Fn(() => {
    const { p } = centre(), back = p.sub(velAt(uA, vA, wA, p).mul(U.dt.div(dx)));
    sH.element(instanceIndex).assign(sS(sA)(back));
    const g = back.sub(off(0.5, 0.5, 0.5)), f = floor(g);
    const i0 = clamp(int(f.x), 0, NX - 2), j0 = clamp(int(f.y), 0, NY - 2), k0 = clamp(int(f.z), 0, NZ - 2);
    const lo = vec4(1e30).toVar(), hi = vec4(-1e30).toVar();
    for (const [a, b, c] of [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]]) {
      const e = sA.element(idx3(min(i0.add(a), NX - 1), min(j0.add(b), NY - 1), min(k0.add(c), NZ - 1), NX, NY));
      lo.assign(min(lo, e)); hi.assign(max(hi, e));
    }
    // air coming in from outside the box is clean and at ambient
    const outside = back.x.lessThan(0).or(back.x.greaterThan(NX)).or(back.z.lessThan(0)).or(back.z.greaterThan(NZ)).or(back.y.greaterThan(NY));
    If(outside, () => { sH.element(instanceIndex).assign(vec4(0)); lo.assign(vec4(0)); });
    sLo.element(instanceIndex).assign(lo); sHi.element(instanceIndex).assign(hi);
  })().compute(NC);
  const scalarBack = Fn(() => { const { p } = centre(); sT.element(instanceIndex).assign(sS(sH)(p.add(velAt(uA, vA, wA, p).mul(U.dt.div(dx))))); })().compute(NC);
  const scalarCorrect = Fn(() => {
    const v = clamp(sH.element(instanceIndex).add(sA.element(instanceIndex).sub(sT.element(instanceIndex)).mul(0.5)), sLo.element(instanceIndex), sHi.element(instanceIndex));
    sB.element(instanceIndex).assign(v);
  })().compute(NC);

  // ---- sources and the reaction (per cell): emitters, the ground layer, burning, soot, cooling; the expansion goes to div
  const expand = buf(NC), upSpeed = buf(NC), flame = buf(NC);   // (upSpeed: source cells that blow upward, a vent)
  const react = Fn(() => {
    const { i, j, k } = centre();
    const s = sB.element(instanceIndex).toVar();
    const pw = origin.add(vec3(float(i).add(0.5), float(j).add(0.5), float(k).add(0.5)).mul(dx));
    const add = vec4(0).toVar(), up = float(0).toVar();
    // capsule emitters
    Loop(U.emitters, ({ i: q }) => {
      const a = emA.element(q), b = emB.element(q), r = emR.element(q);
      const ab = b.xyz.sub(a.xyz), t = clamp(dot(pw.sub(a.xyz), ab).div(max(dot(ab, ab), 1e-6)), 0, 1);
      const d = length(pw.sub(a.xyz.add(ab.mul(t))));
      const wgt = smoothstep(a.w, a.w.mul(0.4), d);
      add.addAssign(vec4(r.x, r.y, r.z, 0).mul(wgt)); up.assign(max(up, r.w.mul(wgt)));
    });
    // the ground layer: the first cells above the terrain in this column
    const gh = groundAt(i, k), above = cellY(j).sub(gh).div(dx);
    If(above.greaterThanEqual(0).and(above.lessThan(U.groundDepth)), () => {
      const gs = groundSource.element(k.mul(NX).add(i));
      add.addAssign(vec4(gs.x, gs.y, gs.z, 0).div(U.groundDepth)); up.assign(max(up, gs.w));
    });
    s.addAssign(add.mul(U.dt));
    // burning: fuel above ignition temperature with oxygen left
    const T = s.y, O2 = clamp(float(1).sub(s.w), 0, 1);
    const ign = smoothstep(U.ignition.mul(0.8), U.ignition.mul(1.2), T);
    // fast where it is hot, limited by the fuel there and by the air: each unit of fuel uses stoich of the cell's oxygen
    const rate = min(min(U.burnRate.mul(s.x).mul(ign), s.x.div(U.dt)), O2.div(U.stoich.mul(U.dt)));
    const burned = rate.mul(U.dt);
    s.x.subAssign(burned);
    s.y.addAssign(burned.mul(U.heat));
    s.z.addAssign(burned.mul(U.sootYield));
    s.w.addAssign(burned.mul(U.stoich));
    // soot burns where it is hot and meets air; the rest drifts as smoke and slowly thins
    const sootOx = U.sootBurn.mul(smoothstep(700.0, 1100.0, s.y)).mul(O2);
    s.z.assign(s.z.mul(exp(sootOx.add(U.smokeLoss).mul(U.dt).negate())));
    // cooling: radiation (fourth power: hot gas loses its heat fast) and mixing with the air; spent air recovers
    const tr = max(s.y, 0).div(U.coolingRef);
    s.y.subAssign(min(U.cooling.mul(tr.mul(tr).mul(tr).mul(tr)).add(s.y.mul(U.mixing)).mul(U.dt), max(s.y, 0)));
    // fresh air mixes back in, faster where the gas is churning (entrainment by the eddies)
    s.w.assign(s.w.mul(exp(U.airReturn.add(vort.element(instanceIndex).w.mul(U.entrain)).negate().mul(U.dt))));
    s.assign(max(s, vec4(0)));
    If(isSolid(i, j, k), () => { s.assign(vec4(0)); });
    sB.element(instanceIndex).assign(s);
    expand.element(instanceIndex).assign(rate.mul(U.expansion));
    flame.element(instanceIndex).assign(rate);
    upSpeed.element(instanceIndex).assign(up);
  })().compute(NC);
  // ---- vorticity at cell centres (from cell-centred velocity), |w| in .w
  const cellVel = (i, j, k) => {
    const ii = clamp(i, 0, NX - 1), jj = clamp(j, 0, NY - 1), kk = clamp(k, 0, NZ - 1);
    return vec3(uB.element(idx3(ii, jj, kk, NX + 1, NY)).add(uB.element(idx3(ii.add(1), jj, kk, NX + 1, NY))),
      vB.element(idx3(ii, jj, kk, NX, NY + 1)).add(vB.element(idx3(ii, jj.add(1), kk, NX, NY + 1))),
      wB.element(idx3(ii, jj, kk, NX, NY)).add(wB.element(idx3(ii, jj, kk.add(1), NX, NY)))).mul(0.5);
  };
  const vortPass = Fn(() => {
    const [i, j, k] = coords(NX, NY);
    const xp = cellVel(i.add(1), j, k), xm = cellVel(i.sub(1), j, k), yp = cellVel(i, j.add(1), k), ym = cellVel(i, j.sub(1), k), zp = cellVel(i, j, k.add(1)), zm = cellVel(i, j, k.sub(1));
    const h = float(0.5 / dx);
    const wv = vec3(yp.z.sub(ym.z).sub(zp.y.sub(zm.y)), zp.x.sub(zm.x).sub(xp.z.sub(xm.z)), xp.y.sub(xm.y).sub(yp.x.sub(ym.x))).mul(h);
    vort.element(instanceIndex).assign(vec4(wv, length(wv)));
  })().compute(NC);
  // the confinement force at a cell: eps dx (N x w), N toward stronger vorticity
  const confine = (i, j, k) => {
    const ii = clamp(i, 1, NX - 2), jj = clamp(j, 1, NY - 2), kk = clamp(k, 1, NZ - 2);
    const m = (a, b, c) => vort.element(idx3(ii.add(a), jj.add(b), kk.add(c), NX, NY)).w;
    const g = vec3(m(1, 0, 0).sub(m(-1, 0, 0)), m(0, 1, 0).sub(m(0, -1, 0)), m(0, 0, 1).sub(m(0, 0, -1)));
    const N = g.div(max(length(g), 1e-5));
    return cross(N, vort.element(idx3(ii, jj, kk, NX, NY)).xyz).mul(U.vorticity.mul(dx));
  };

  // ---- forces on the faces: buoyancy, confinement, vents, wind at the sides; ground faces carry no flow
  const forces = (w, vel) => {
    const d = faceDims(w);
    return Fn(() => {
      const [i, j, k] = coords(d[0], d[1]);
      const e = vel.element(instanceIndex), val = e.toVar();
      // the two cells either side of this face
      const a = w === 0 ? [i.sub(1), j, k] : w === 1 ? [i, j.sub(1), k] : [i, j, k.sub(1)];
      const fc = confine(...a).add(confine(i, j, k)).mul(0.5);
      val.addAssign((w === 0 ? fc.x : w === 1 ? fc.y : fc.z).mul(U.dt));
      // the gas either side of the face: how hot, how much burning
      const ga = sB.element(idx3(clamp(a[0], 0, NX - 1), clamp(a[1], 0, NY - 1), clamp(a[2], 0, NZ - 1), NX, NY)), gb = sB.element(idx3(clamp(i, 0, NX - 1), clamp(j, 0, NY - 1), clamp(k, 0, NZ - 1), NX, NY));
      const Tf = ga.y.add(gb.y).mul(0.5);
      const pw = origin.add(vec3(float(i).add(faceOff(w)[0]), float(j).add(faceOff(w)[1]), float(k).add(faceOff(w)[2])).mul(dx));
      const hotMask = smoothstep(40.0, 400.0, Tf);
      const nz = mx_noise_vec3(pw.div(U.turbulenceScale).add(vec3(0, U.time.mul(-1.1), U.time.mul(0.3))));
      const kick = hash(float(i).mul(0.37).add(float(j).mul(1.91)).add(float(k).mul(3.17)).add(floor(U.time.mul(12.0)).mul(7.13)).add(w * 0.71)).sub(0.5);
      val.addAssign((w === 0 ? nz.x : w === 1 ? nz.y : nz.z).mul(U.turbulence).mul(hotMask).mul(U.dt));
      val.addAssign(kick.mul(U.disturbance).mul(smoothstep(200.0, 700.0, Tf)).mul(U.dt));
      if (w === 1) {
        const T = Tf;
        val.addAssign(U.buoyancy.mul(T).mul(U.dt));
        const vent = upSpeed.element(idx3(clamp(i, 0, NX - 1), clamp(j.sub(1), 0, NY - 1), clamp(k, 0, NZ - 1), NX, NY));
        val.assign(max(val, vent));
      }
      // wind: the air near the sides (four cells in) is pulled toward the wind; inside a little everywhere
      const edge = min(min(min(float(i), float(NX - 1).sub(float(i))), min(float(k), float(NZ - 1).sub(float(k)))), float(NY - 1).sub(float(j)));
      const pull = select(edge.lessThan(4.0), U.windRate, U.windRate.mul(0.04)).add(U.drag);
      const wind = w === 0 ? U.wind.x : w === 1 ? U.wind.y : U.wind.z;
      val.addAssign(wind.sub(val).mul(min(pull.mul(U.dt), 1)));
      val.assign(clamp(val, U.maxSpeed.negate(), U.maxSpeed));
      const solidA = isSolid(...a), solidB = isSolid(i, j, k);
      If(solidA.or(solidB), () => { val.assign(0); });
      e.assign(val);
    })().compute(d[0] * d[1] * d[2]);
  };

  // ---- projection: open sides and top (pressure 0 beyond), the ground closed; divergence less the expansion
  const divergence = Fn(() => {
    const [i, j, k] = coords(NX, NY);
    const d = uB.element(idx3(i.add(1), j, k, NX + 1, NY)).sub(uB.element(idx3(i, j, k, NX + 1, NY)))
      .add(vB.element(idx3(i, j.add(1), k, NX, NY + 1)).sub(vB.element(idx3(i, j, k, NX, NY + 1))))
      .add(wB.element(idx3(i, j, k.add(1), NX, NY)).sub(wB.element(idx3(i, j, k, NX, NY))));
    div.element(instanceIndex).assign(select(isSolid(i, j, k), float(0), d.sub(expand.element(instanceIndex).mul(U.dt))));
  })().compute(NC);
  const jacobi = (p0, p1) => Fn(() => {
    const [i, j, k] = coords(NX, NY);
    const sum = float(0).toVar(), cnt = float(0).toVar();
    const nb = (di, dj, dk) => {
      const ii = i.add(di), jj = j.add(dj), kk = k.add(dk);
      const inside = ii.greaterThanEqual(0).and(ii.lessThan(NX)).and(jj.greaterThanEqual(0)).and(jj.lessThan(NY)).and(kk.greaterThanEqual(0)).and(kk.lessThan(NZ));
      If(inside, () => { If(isSolid(ii, jj, kk).not(), () => { sum.addAssign(p0.element(idx3(ii, jj, kk, NX, NY))); cnt.addAssign(1); }); }).Else(() => {
        if (dj !== -1) cnt.addAssign(1);   // open: pressure 0 beyond (the floor of the box is closed)
      });
    };
    nb(1, 0, 0); nb(-1, 0, 0); nb(0, 1, 0); nb(0, -1, 0); nb(0, 0, 1); nb(0, 0, -1);
    p1.element(instanceIndex).assign(select(isSolid(i, j, k), float(0), sum.sub(div.element(instanceIndex)).div(max(cnt, 1))));
  })().compute(NC);
  const subtract = (w, vel) => {
    const d = faceDims(w), n = w === 0 ? NX : w === 1 ? NY : NZ;
    return Fn(() => {
      const [i, j, k] = coords(d[0], d[1]);
      const lo = w === 0 ? i : w === 1 ? j : k;
      const a = w === 0 ? [i.sub(1), j, k] : w === 1 ? [i, j.sub(1), k] : [i, j, k.sub(1)];
      const inA = lo.greaterThan(0), inB = lo.lessThan(n);
      const pa = select(inA, pA.element(idx3(clamp(a[0], 0, NX - 1), clamp(a[1], 0, NY - 1), clamp(a[2], 0, NZ - 1), NX, NY)), float(0));
      const pc = select(inB, pA.element(idx3(clamp(i, 0, NX - 1), clamp(j, 0, NY - 1), clamp(k, 0, NZ - 1), NX, NY)), float(0));
      const e = vel.element(instanceIndex);
      const solid = isSolid(...a).or(isSolid(i, j, k)).or(w === 1 ? lo.equal(0) : lo.lessThan(0));
      If(solid.not(), () => { e.assign(e.sub(pc.sub(pa))); });
    })().compute(d[0] * d[1] * d[2]);
  };
  const copy = (a, b, n) => Fn(() => { b.element(instanceIndex).assign(a.element(instanceIndex)); })().compute(n);

  // ---- the 3D texture for drawing: r temperature / 1000, g soot, b fuel, a spent
  let tex = null, texPass = null;
  if (o.texture !== false) {
    tex = new THREE.Storage3DTexture(NX, NY, NZ);
    tex.type = THREE.HalfFloatType; tex.format = THREE.RGBAFormat; tex.magFilter = tex.minFilter = THREE.LinearFilter;
    tex.wrapS = tex.wrapT = tex.wrapR = THREE.ClampToEdgeWrapping;
    texPass = Fn(() => {
      const [i, j, k] = coords(NX, NY), s = sA.element(instanceIndex);
      textureStore(tex, uvec3(i, j, k), vec4(s.y.div(1000.0), s.z, flame.element(instanceIndex), s.x)).toWriteOnly();
    })().compute(NC);
  }

  const iterations = Math.max(2, (o.iterations ?? 30) + ((o.iterations ?? 30) % 2));
  const jac = []; for (let it = 0; it < iterations / 2; it++) jac.push(jacobi(pA, pB), jacobi(pB, pA));
  const advect = maccormack
    ? [0, 1, 2].map(faceForward).concat([0, 1, 2].map(faceBack), [faceCorrect(0, uB), faceCorrect(1, vB), faceCorrect(2, wB)])
    : [advectFace(0, uB), advectFace(1, vB), advectFace(2, wB)];
  const passes = [...advect, scalarForward, scalarBack, scalarCorrect, react, vortPass, forces(0, uB), forces(1, vB), forces(2, wB), divergence, ...jac,
    subtract(0, uB), subtract(1, vB), subtract(2, wB), copy(uB, uA, NU), copy(vB, vA, NV), copy(wB, wA, NW), copy(sB, sA, NC)];
  function step(dt, substeps = 1) {
    U.dt.value = dt / substeps;
    for (let s = 0; s < substeps; s++) { renderer.compute(passes); U.time.value += dt / substeps; }
    if (texPass) renderer.compute(texPass);
  }

  // ---- emitters
  const live = new Array(ME).fill(false);
  function setEmitter(k, e) {
    if (k < 0 || k >= ME) throw new Error(`emitter ${k}: 0..${ME - 1}`);
    if (!e) { emA.array[k].set(0, -1e9, 0, 0); emR.array[k].set(0, 0, 0, 0); live[k] = false; }
    else {
      const a = e.a, b = e.b ?? e.a;
      emA.array[k].set(a[0], a[1], a[2], e.radius ?? 0.5); emB.array[k].set(b[0], b[1], b[2], 0); emR.array[k].set(e.fuel ?? 0, e.heat ?? 0, e.soot ?? 0, e.speed ?? 0); live[k] = true;
    }
    let n = 0; for (let q = 0; q < ME; q++) if (live[q]) n = q + 1;
    U.emitters.value = n;
  }
  const clearEmitters = () => { for (let k = 0; k < ME; k++) setEmitter(k, null); };

  // ---- moving the box: shift every field by whole cells (what slides out is lost, what slides in is clean air)
  const shift = [uniform(0, 'int'), uniform(0, 'int'), uniform(0, 'int')];
  const shiftPass = (src, dst, A, B, C, empty) => Fn(() => {
    const [i, j, k] = coords(A, B), si = i.add(shift[0]), sj = j.add(shift[1]), sk = k.add(shift[2]);
    const ok = si.greaterThanEqual(0).and(si.lessThan(A)).and(sj.greaterThanEqual(0)).and(sj.lessThan(B)).and(sk.greaterThanEqual(0)).and(sk.lessThan(C));
    dst.element(instanceIndex).assign(select(ok, src.element(idx3(clamp(si, 0, A - 1), clamp(sj, 0, B - 1), clamp(sk, 0, C - 1), A, B)), empty));
  })().compute(A * B * C);
  const shifts = [shiftPass(uA, uB, NX + 1, NY, NZ, float(0)), shiftPass(vA, vB, NX, NY + 1, NZ, float(0)), shiftPass(wA, wB, NX, NY, NZ + 1, float(0)), shiftPass(sA, sB, NX, NY, NZ, vec4(0)),
    copy(uB, uA, NU), copy(vB, vA, NV), copy(wB, wA, NW), copy(sB, sA, NC)];
  // recenter([x, y, z]): move the grid's corner there (rounded to whole cells from where it is); ground: the new terrain heights
  function recenter(o2, ground) {
    const d = [0, 1, 2].map(c => Math.round((o2[c] - origin.value.getComponent(c)) / dx));
    if (d.every(v => v === 0)) { if (ground) setGround(ground); return d; }
    shift.forEach((u, c) => { u.value = d[c]; });
    renderer.compute(shifts);
    origin.value.set(origin.value.x + d[0] * dx, origin.value.y + d[1] * dx, origin.value.z + d[2] * dx);
    if (ground) setGround(ground);
    return d;
  }
  function setGround(heights) { groundH.value.array.set(heights); groundH.value.needsUpdate = true; }
  function setGroundSource(a) { groundSource.value.array.set(a); groundSource.value.needsUpdate = true; }
  const zero = [Fn(() => { uA.element(instanceIndex).assign(0); })().compute(NU), Fn(() => { vA.element(instanceIndex).assign(0); })().compute(NV), Fn(() => { wA.element(instanceIndex).assign(0); })().compute(NW), Fn(() => { sA.element(instanceIndex).assign(vec4(0)); pA.element(instanceIndex).assign(0); })().compute(NC)];
  function reset(o2) { if (o2) origin.value.set(...o2); renderer.compute(zero); }

  async function readback() {
    const get = async b => new Float32Array(await renderer.getArrayBufferAsync(b.value));
    const [u, v, w, s] = await Promise.all([get(uA), get(vA), get(wA), get(sA)]);
    return { u: u.slice(0, NU), v: v.slice(0, NV), w: w.slice(0, NW), s: s.slice(0, NC * 4), flame: new Float32Array(await renderer.getArrayBufferAsync(flame.value)).slice(0, NC) };
  }
  // numbers to check a run by: total fuel, heat (K m^3), soot; the hottest cell; the highest cell above 600 K; fastest speed
  async function stats() {
    const r = await readback();
    let fuel = 0, heat = 0, soot = 0, maxT = 0, top = -Infinity, maxV = 0;
    const cv = dx ** 3;
    for (let c = 0; c < NC; c++) {
      const T = r.s[c * 4 + 1]; fuel += r.s[c * 4] * cv; heat += T * cv; soot += r.s[c * 4 + 2] * cv;
      if (T > maxT) maxT = T;
      if (T > 600) { const j = Math.floor(c / NX) % NY; top = Math.max(top, origin.value.y + (j + 1) * dx); }
    }
    for (const a of [r.u, r.v, r.w]) for (let c = 0; c < a.length; c++) maxV = Math.max(maxV, Math.abs(a[c]));
    return { fuel, heat, soot, maxT, flameTop: top, maxSpeed: maxV };
  }
  // ---- what the fire is doing, summed on the GPU and read back without stalling a frame:
  // profile(): per layer of cells, the burning (fuel burned per second, summed) and the heat (K m^3), bottom to top;
  // lights(): the fire as up to four lights, one per quadrant of the box seen from above: where its burning is centred and
  // how much burns there (fuel units per second), for point lights that light the scene around it
  const prof = buf(NY, 'vec2');
  const profPass = Fn(() => {
    const j = int(instanceIndex), b = float(0).toVar(), h = float(0).toVar();
    Loop(NZ, ({ i: k }) => { Loop(NX, ({ i }) => { const c = idx3(i, j, k, NX, NY); b.addAssign(flame.element(c)); h.addAssign(max(sA.element(c).y, 0)); }); });
    prof.element(j).assign(vec2(b, h).mul(dx * dx * dx));
  })().compute(NY);
  const col = buf(NX * NZ, 'vec4'), lightBuf = buf(4, 'vec4');
  const colPass = Fn(() => {
    const id = int(instanceIndex), k = id.div(NX), i = id.sub(k.mul(NX)), a = vec4(0).toVar();
    Loop(NY, ({ i: j }) => { const w = flame.element(idx3(i, j, k, NX, NY)); a.addAssign(vec4(w, w.mul(float(i).add(0.5)), w.mul(float(j).add(0.5)), w.mul(float(k).add(0.5)))); });
    col.element(id).assign(a);
  })().compute(NX * NZ);
  const binPass = Fn(() => {
    const q = int(instanceIndex), qi = q.mod(2), qk = q.div(2), a = vec4(0).toVar();
    const hx = Math.floor(NX / 2), hz = Math.floor(NZ / 2);
    Loop(hz, ({ i: kk }) => { Loop(hx, ({ i: ii }) => { a.addAssign(col.element(qk.mul(hz).add(kk).mul(NX).add(qi.mul(hx).add(ii)))); }); });
    const w = max(a.x, 1e-9);
    lightBuf.element(q).assign(vec4(origin.add(vec3(a.y, a.z, a.w).div(w).mul(dx)), a.x.mul(dx * dx * dx)));
  })().compute(4);
  async function profile() {
    renderer.compute(profPass);
    const d = new Float32Array(await renderer.getArrayBufferAsync(prof.value));
    return { burn: Array.from({ length: NY }, (_, j) => d[j * 2]), heat: Array.from({ length: NY }, (_, j) => d[j * 2 + 1]), y: Array.from({ length: NY }, (_, j) => origin.value.y + (j + 0.5) * dx) };
  }
  let lightsBusy = false, lastLights = [];
  // returns the latest lights read back (a frame or two old) and starts the next read
  function lights() {
    if (!lightsBusy) {
      lightsBusy = true;
      renderer.compute([colPass, binPass]);
      renderer.getArrayBufferAsync(lightBuf.value).then(b => { const d = new Float32Array(b); lastLights = [0, 1, 2, 3].map(q => ({ x: d[q * 4], y: d[q * 4 + 1], z: d[q * 4 + 2], burn: d[q * 4 + 3] })); lightsBusy = false; });
    }
    return lastLights;
  }
  const velocityNode = p => velAt(uA, vA, wA, p.sub(origin).div(dx));
  const buffers = { u: uA, v: vA, w: wA, scalars: sA, flame, ground: groundH, groundSource, vorticity: vort };
  return { NX, NY, NZ, NC, dx, U, origin, buffers, groundSource, texture: tex, step, setEmitter, clearEmitters, recenter, reset, setGround, setGroundSource, readback, stats, profile, lights, velocityNode };
}

// Two grids, one fire: a fine grid round the flames inside a coarse one for the smoke column above. Each step the coarse
// cells that lie inside the fine box take the fine grid's gas (its heat, soot and fuel averaged over the coarse cell, and its
// velocity), so the plume rises out of the fine box into the coarse one and carries on; the fine box's wind is the coarse
// flow round it (wind()). createNest(renderer, fine, coarse) -> { step(dt), wind() }
export function createNest(renderer, fine, coarse) {
  const F = fine, C = coarse, fs = vec3(F.NX * F.dx, F.NY * F.dx, F.NZ * F.dx);
  const fS = F.buffers.scalars, cS = C.buffers.scalars;
  const fineAt = p => {   // trilinear on the fine scalars at a world point
    const g = p.sub(F.origin).div(F.dx).sub(0.5), f = floor(g);
    const i0 = clamp(int(f.x), 0, F.NX - 2), j0 = clamp(int(f.y), 0, F.NY - 2), k0 = clamp(int(f.z), 0, F.NZ - 2);
    const t = clamp(g.sub(vec3(float(i0), float(j0), float(k0))), 0, 1);
    const at = (a, b, c) => fS.element(i0.add(a).add(j0.add(b).mul(F.NX)).add(k0.add(c).mul(F.NX * F.NY)));
    return mix(mix(mix(at(0, 0, 0), at(1, 0, 0), t.x), mix(at(0, 1, 0), at(1, 1, 0), t.x), t.y), mix(mix(at(0, 0, 1), at(1, 0, 1), t.x), mix(at(0, 1, 1), at(1, 1, 1), t.x), t.y), t.z);
  };
  const imprint = Fn(() => {
    const id = int(instanceIndex), k = id.div(C.NX * C.NY), rem = id.sub(k.mul(C.NX * C.NY)), j = rem.div(C.NX), i = rem.mod(C.NX);
    const p = C.origin.add(vec3(float(i).add(0.5), float(j).add(0.5), float(k).add(0.5)).mul(C.dx));
    const rel = p.sub(F.origin), inside = rel.x.greaterThan(C.dx * 0.5).and(rel.y.greaterThan(C.dx * 0.5)).and(rel.z.greaterThan(C.dx * 0.5)).and(rel.x.lessThan(fs.x.sub(C.dx * 0.5))).and(rel.y.lessThan(fs.y.sub(C.dx * 0.5))).and(rel.z.lessThan(fs.z.sub(C.dx * 0.5)));
    If(inside, () => {
      const a = vec4(0).toVar(), h = C.dx * 0.25;
      for (const [x, y, z] of [[-1, -1, -1], [1, -1, -1], [-1, 1, -1], [1, 1, -1], [-1, -1, 1], [1, -1, 1], [-1, 1, 1], [1, 1, 1]]) a.addAssign(fineAt(p.add(vec3(x * h, y * h, z * h))));
      cS.element(id).assign(a.mul(0.125));
    });
  })().compute(C.NC);
  return {
    step(dt) { F.step(dt); renderer.compute(imprint); C.step(dt); },
    // the coarse air's velocity at the fine box's middle (for its wind), from a CPU snapshot (refresh it now and then)
    async wind() {
      const v = await C.readback(), c = [F.origin.value.x + F.NX * F.dx / 2, F.origin.value.y + F.NY * F.dx / 2, F.origin.value.z + F.NZ * F.dx / 2];
      const gi = (x, A) => Math.min(A - 1, Math.max(0, Math.floor(x))), I = gi((c[0] - C.origin.value.x) / C.dx, C.NX), J = gi((c[1] - C.origin.value.y) / C.dx, C.NY), K = gi((c[2] - C.origin.value.z) / C.dx, C.NZ);
      return [v.u[I + (C.NX + 1) * (J + C.NY * K)], v.v[I + C.NX * (J + (C.NY + 1) * K)], v.w[I + C.NX * (J + C.NY * K)]];
    },
  };
}
