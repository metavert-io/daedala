// Smoke, steam and moving air on the GPU: incompressible flow on a staggered (MAC) grid, in three.js TSL so the same code runs
// headless here and live in a page. Stam's stable fluids (MacCormack advection of velocity, smoke and heat, limited; plain
// semi-Lagrangian velocity on request) with buoyancy, a pressure projection by
// Jacobi iterations, and closed walls, an optional open top, and solid cells. As a wind tunnel (inflow > 0), air enters through
// the x-min face at the inflow speed and leaves through the x-max face (pressure 0 beyond it). A current (current: [ux, uz])
// is the same in any horizontal direction: it enters through the upstream x and z faces and leaves through the downstream
// ones, and a sponge along the inlets holds the incoming water to the current; its speed can change while it runs
// (setCurrent). With wallDrag, flow just over the ground runs slower than above it (a boundary layer). Water: buoyancy 0, a closed top (the sea's
// surface as a lid it slips along), solids from the reef: the current round a reef, faster where it is squeezed past a
// corner, eddies behind heads, for everything else to sample (velocityNode).
//
// Layout (cell units, origin at the grid corner): u on x-faces (i, j + .5, k + .5), dims (NX + 1) NY NZ; v on y-faces, NX (NY + 1)
// NZ; w on z-faces, NX NY (NZ + 1); scalars (density, temperature) and pressure at cell centres, NX NY NZ.
//
// createSmoke(renderer, { nx, ny, nz, dx, solid?: Uint8Array (per cell), source?: Float32Array (per cell: density/s,
// temperature/s, upward speed m/s, unused), u?, v?, w? (initial face velocities), buoyancy, weight, ambient, dissipation, cooling,
// wind: [x, y, z], windRate, openTop, inflow, current: [ux, uz], sponge (cells), spongeRate (1/s), wallDrag (1/s), velocityAdvection: 'maccormack' | 'semi-lagrangian', iterations, probes?: [[x, y, z] in cell units], probeFrames }) -> { step(dt, substeps),
// readback(), U, setCurrent([ux, uz]), recordProbe(frame), readProbes(), velocityNode(p), readVelocity(), velocityAt(snapshot, x, y, z),
// inject(burst), reset(), time }
//
// Bursts (inject): smoke, heat and a push put in at once at a point, as dust thrown out where something breaks, a puff
// from a valve: inject({ at: [x, y, z] (world m, with o.origin), radius (m), mass (density x m^3 added: a Gaussian blob of
// that radius whose sum over the cells is mass), temperature (degrees added at the centre), velocity: [vx, vy, vz] (m/s
// added at the centre, falling off as the blob does), axis: [x, y, z] and axisRadius (m): the blob flattened (or drawn
// out) along that unit axis, its radius there axisRadius, across it radius (a sheet of dust on a face), t (s of the
// solver's clock: held until step reaches it; omitted, at once) }). Each burst is one pass of uniforms compiled when the
// solver is made, so a burst costs no shader compile.
// reset(): the fields back to how they were made (o.u, o.v, o.w, o.scalars or zero), the pressure and the deposit to
// zero, the clock to 0 and any held bursts dropped: a page can replay a run from its start (scrubbing back).
import { Fn, If, float, int, vec2, vec4, instancedArray, instanceIndex, uniform, floor, clamp, mix, max, min, select, mx_noise_vec3 } from 'three/tsl';
import * as THREE from 'three/webgpu';

export function createSmoke(renderer, o) {
  const NX = o.nx, NY = o.ny, NZ = o.nz, NC = NX * NY * NZ, dx = o.dx;
  const NU = (NX + 1) * NY * NZ, NV = NX * (NY + 1) * NZ, NW = NX * NY * (NZ + 1);
  const buf = (n, init) => instancedArray(init ? Float32Array.from(init) : n, 'float');
  const uA = buf(NU, o.u), uB = buf(NU), vA = buf(NV, o.v), vB = buf(NV), wA = buf(NW, o.w), wB = buf(NW);
  const sA = instancedArray(o.scalars ? Float32Array.from(o.scalars) : new Float32Array(NC * 2), 'vec2'), sB = instancedArray(NC, 'vec2');
  const pA = buf(NC), pB = buf(NC), div = buf(NC);
  const solid = instancedArray(o.solid ? Float32Array.from(o.solid) : new Float32Array(NC), 'float').toReadOnly();
  const src = instancedArray(o.source ? Float32Array.from(o.source) : new Float32Array(NC * 4), 'vec4').toReadOnly();
  const U = {
    dt: uniform(1 / 60), buoyancy: uniform(o.buoyancy ?? 1), weight: uniform(o.weight ?? 0), ambient: uniform(o.ambient ?? 0),
    dissipation: uniform(o.dissipation ?? 0), cooling: uniform(o.cooling ?? 0), wind: uniform(new THREE.Vector3(...(o.wind ?? [0, 0, 0]))), windRate: uniform(o.windRate ?? 0),
    // turbulence: an animated noise force (m/s^2) with features about turbulenceScale metres across; the projection keeps it
    // divergence-free
    turbulence: uniform(o.turbulence ?? 0), turbulenceScale: uniform(o.turbulenceScale ?? 1), time: uniform(0),
  };
  const openTop = !!o.openTop;
  // the open sides: a wind tunnel along +x, or a current in any horizontal direction. Per axis (x, z): +1 in at the min face
  // and out at the max, -1 the other way, 0 closed walls. The inlet speeds are uniforms (they can change); their signs cannot.
  const cur = o.current ?? [o.inflow ?? 0, 0], sideX = Math.sign(cur[0]), sideZ = Math.sign(cur[1]);
  U.inX = uniform(cur[0]); U.inZ = uniform(cur[1]); U.spongeRate = uniform(o.spongeRate ?? 2); U.wallDrag = uniform(o.wallDrag ?? 0);
  const sponge = o.sponge ?? (o.current ? 3 : 0);
  const sideOf = which => (which === 0 ? sideX : which === 2 ? sideZ : 0);

  // index helpers for a grid of dims (A, B, C): i + A (j + B k)
  const idx3 = (i, j, k, A, B) => i.add(j.mul(A)).add(k.mul(A * B));
  const coords = (A, B) => { const id = int(instanceIndex); const k = id.div(A * B), r = id.sub(k.mul(A * B)); return [r.mod(A), r.div(A), k]; };
  const isSolid = (i, j, k) => {   // outside the grid counts as not solid (walls are handled on faces)
    const inside = i.greaterThanEqual(0).and(i.lessThan(NX)).and(j.greaterThanEqual(0)).and(j.lessThan(NY)).and(k.greaterThanEqual(0)).and(k.lessThan(NZ));
    return inside.and(solid.element(idx3(clamp(i, 0, NX - 1), clamp(j, 0, NY - 1), clamp(k, 0, NZ - 1), NX, NY)).greaterThan(0.5));
  };
  // trilinear sample of a scalar grid (dims A B C, sample point offset off) at p (cell units)
  const sampler = (b, A, B, C, off, comp) => p => {
    const g = p.sub(off), f = floor(g), i0 = clamp(int(f.x), 0, A - 2 > 0 ? A - 2 : 0), j0 = clamp(int(f.y), 0, B - 2 > 0 ? B - 2 : 0), k0 = clamp(int(f.z), 0, C - 2 > 0 ? C - 2 : 0);
    const tx = clamp(g.x.sub(float(i0)), 0, 1), ty = clamp(g.y.sub(float(j0)), 0, 1), tz = clamp(g.z.sub(float(k0)), 0, 1);
    const at = (a, bb, c) => { const e = b.element(idx3(min(i0.add(a), A - 1), min(j0.add(bb), B - 1), min(k0.add(c), C - 1), A, B)); return comp === undefined ? e : e[comp]; };
    const x00 = mix(at(0, 0, 0), at(1, 0, 0), tx), x10 = mix(at(0, 1, 0), at(1, 1, 0), tx), x01 = mix(at(0, 0, 1), at(1, 0, 1), tx), x11 = mix(at(0, 1, 1), at(1, 1, 1), tx);
    return mix(mix(x00, x10, ty), mix(x01, x11, ty), tz);
  };
  const off = (a, b, c) => vec4(a, b, c, 0).xyz;
  const sU = b => sampler(b, NX + 1, NY, NZ, off(0, 0.5, 0.5)), sV = b => sampler(b, NX, NY + 1, NZ, off(0.5, 0, 0.5)), sW = b => sampler(b, NX, NY, NZ + 1, off(0.5, 0.5, 0));
  const velAt = (ub, vb, wb, p) => vec4(sU(ub)(p), sV(vb)(p), sW(wb)(p), 0).xyz;

  // ---- advection (semi-Lagrangian): trace each face or cell back along the velocity and sample there
  const advectFace = (which, srcU, srcV, srcW, dst) => {
    const dims = which === 0 ? [NX + 1, NY, NZ] : which === 1 ? [NX, NY + 1, NZ] : [NX, NY, NZ + 1];
    const o3 = which === 0 ? [0, 0.5, 0.5] : which === 1 ? [0.5, 0, 0.5] : [0.5, 0.5, 0];
    const self = [srcU, srcV, srcW][which], samp = [sU, sV, sW][which](self);
    return Fn(() => {
      const [i, j, k] = coords(dims[0], dims[1]);
      const p = vec4(float(i).add(o3[0]), float(j).add(o3[1]), float(k).add(o3[2]), 0).xyz;
      const back = p.sub(velAt(srcU, srcV, srcW, p).mul(U.dt.div(dx)));
      dst.element(instanceIndex).assign(samp(back));
    })().compute(dims[0] * dims[1] * dims[2]);
  };
  // velocity by MacCormack too (the default; velocityAdvection: 'semi-lagrangian' for the plain scheme): semi-Lagrangian
  // advection smears velocity like a viscosity of about dx^2 / dt, which kept wakes laminar that should be turbulent. Forward,
  // back again, correct by half the round-trip error, clamped to the eight values the forward trace read (stable).
  const maccormack = (o.velocityAdvection ?? 'maccormack') === 'maccormack';
  const faceDims = which => (which === 0 ? [NX + 1, NY, NZ] : which === 1 ? [NX, NY + 1, NZ] : [NX, NY, NZ + 1]);
  const faceOff = which => (which === 0 ? [0, 0.5, 0.5] : which === 1 ? [0.5, 0, 0.5] : [0.5, 0.5, 0]);
  const facePos = which => { const d = faceDims(which), o3 = faceOff(which), [i, j, k] = coords(d[0], d[1]); return vec4(float(i).add(o3[0]), float(j).add(o3[1]), float(k).add(o3[2]), 0).xyz; };
  const mc = maccormack ? [NU, NV, NW].map(n => ({ F: buf(n), R: buf(n), B: instancedArray(n, 'vec2') })) : null;
  const faceForward = (which, srcU, srcV, srcW) => {
    const d = faceDims(which), o3 = faceOff(which), self = [srcU, srcV, srcW][which], { F, B } = mc[which];
    return Fn(() => {
      const p = facePos(which), back = p.sub(velAt(srcU, srcV, srcW, p).mul(U.dt.div(dx)));
      F.element(instanceIndex).assign([sU, sV, sW][which](self)(back));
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
  const faceBack = (which, srcU, srcV, srcW) => {
    const d = faceDims(which), { F, R } = mc[which];
    return Fn(() => { const p = facePos(which); R.element(instanceIndex).assign([sU, sV, sW][which](F)(p.add(velAt(srcU, srcV, srcW, p).mul(U.dt.div(dx))))); })().compute(d[0] * d[1] * d[2]);
  };
  const faceCorrect = (which, self, dst) => {
    const d = faceDims(which), { F, R, B } = mc[which];
    return Fn(() => {
      const b = B.element(instanceIndex);
      dst.element(instanceIndex).assign(clamp(F.element(instanceIndex).add(self.element(instanceIndex).sub(R.element(instanceIndex)).mul(0.5)), b.x, b.y));
    })().compute(d[0] * d[1] * d[2]);
  };
  // scalars by MacCormack (Selle, Fedkiw, Kim, Liu and Rossignac 2008): forward, back again, correct by half the round-trip
  // error, clamped to the values the forward trace read from (sharper and keeps more smoke than plain semi-Lagrangian)
  const centre = () => { const [i, j, k] = coords(NX, NY); return { i, j, k, p: vec4(float(i).add(0.5), float(j).add(0.5), float(k).add(0.5), 0).xyz }; };
  const sampS = b => sampler(b, NX, NY, NZ, off(0.5, 0.5, 0.5));
  const sH = instancedArray(NC, 'vec2'), sT = instancedArray(NC, 'vec2'), sLo = instancedArray(NC, 'vec2'), sHi = instancedArray(NC, 'vec2');
  // forward: the semi-Lagrangian value, and the smallest and largest of the cells it read (the limiter's bounds)
  const scalarForward = (srcU, srcV, srcW, s0) => Fn(() => {
    const { p } = centre();
    const back = p.sub(velAt(srcU, srcV, srcW, p).mul(U.dt.div(dx)));
    sH.element(instanceIndex).assign(sampS(s0)(back));
    const g = back.sub(off(0.5, 0.5, 0.5)), f = floor(g);
    const i0 = clamp(int(f.x), 0, NX - 2), j0 = clamp(int(f.y), 0, NY - 2), k0 = clamp(int(f.z), 0, NZ - 2);
    const lo = vec2(1e30, 1e30).toVar(), hi = vec2(-1e30, -1e30).toVar();
    for (const [a, b, c] of [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]]) {
      const e = s0.element(idx3(min(i0.add(a), NX - 1), min(j0.add(b), NY - 1), min(k0.add(c), NZ - 1), NX, NY));
      lo.assign(min(lo, e)); hi.assign(max(hi, e));
    }
    sLo.element(instanceIndex).assign(lo); sHi.element(instanceIndex).assign(hi);
  })().compute(NC);
  const scalarBack = (srcU, srcV, srcW) => Fn(() => {
    const { p } = centre();
    sT.element(instanceIndex).assign(sampS(sH)(p.add(velAt(srcU, srcV, srcW, p).mul(U.dt.div(dx)))));
  })().compute(NC);
  // correct by half the round-trip error, clamped to the bounds (binds no velocity: a pass may bind only eight buffers)
  const advectScalars = (s0, s1) => Fn(() => {
    const { i, j, k } = centre();
    const v = clamp(sH.element(instanceIndex).add(s0.element(instanceIndex).sub(sT.element(instanceIndex)).mul(0.5)), sLo.element(instanceIndex), sHi.element(instanceIndex)).toVar();
    // sources, dissipation and cooling
    const sc = src.element(instanceIndex);
    v.x.assign(max(v.x.add(sc.x.mul(U.dt)), 0).mul(max(float(1).sub(U.dissipation.mul(U.dt)), 0)));
    v.y.assign(v.y.add(sc.y.mul(U.dt)).sub(v.y.sub(U.ambient).mul(min(U.cooling.mul(U.dt), 1))));
    If(isSolid(i, j, k), () => { v.assign(vec2(0, U.ambient)); });
    s1.element(instanceIndex).assign(v);
  })().compute(NC);

  // ---- forces on the faces: buoyancy and weight (on v), wind, upward source speed; walls and solids zero their faces
  const scal = b => sampler(b, NX, NY, NZ, off(0.5, 0.5, 0.5));
  const forces = (which, sc, vel) => {
    const dims = which === 0 ? [NX + 1, NY, NZ] : which === 1 ? [NX, NY + 1, NZ] : [NX, NY, NZ + 1];
    const o3 = which === 0 ? [0, 0.5, 0.5] : which === 1 ? [0.5, 0, 0.5] : [0.5, 0.5, 0];
    return Fn(() => {
      const [i, j, k] = coords(dims[0], dims[1]);
      const p = vec4(float(i).add(o3[0]), float(j).add(o3[1]), float(k).add(o3[2]), 0).xyz;
      const e = vel.element(instanceIndex), val = e.toVar();
      const wind = which === 0 ? U.wind.x : which === 1 ? U.wind.y : U.wind.z;
      val.addAssign(wind.sub(val).mul(min(U.windRate.mul(U.dt), 1)));
      const nz = mx_noise_vec3(p.mul(dx).div(U.turbulenceScale).add(vec4(0, U.time.mul(0.35), 0, 0).xyz));
      val.addAssign((which === 0 ? nz.x : which === 1 ? nz.y : nz.z).mul(U.turbulence).mul(U.dt));
      if (which === 1) {
        const s = scal(sc)(p);
        val.addAssign(U.buoyancy.mul(s.y.sub(U.ambient)).sub(U.weight.mul(s.x)).mul(U.dt));
        // a source cell blows upward at its speed
        const below = src.element(idx3(clamp(i, 0, NX - 1), clamp(j.sub(1), 0, NY - 1), clamp(k, 0, NZ - 1), NX, NY)).z;
        If(below.greaterThan(0).and(j.greaterThan(0)), () => { val.assign(max(val, below)); });
      }
      // faces on the walls, and faces of solid cells, carry no flow
      const lo = which === 0 ? i : which === 1 ? j : k, n = which === 0 ? NX : which === 1 ? NY : NZ;
      const a = which === 0 ? isSolid(i.sub(1), j, k) : which === 1 ? isSolid(i, j.sub(1), k) : isSolid(i, j, k.sub(1));
      const b = isSolid(i, j, k);
      // the current: near an inlet the water is held to it (a sponge, fading over a few cells), and over the ground it drags
      if (sideX || sideZ) {
        const target = which === 0 ? U.inX : which === 1 ? float(0) : U.inZ;
        const fx = sideX > 0 ? float(i) : sideX < 0 ? float(NX).sub(float(i)) : float(1e9), fz = sideZ > 0 ? float(k) : sideZ < 0 ? float(NZ).sub(float(k)) : float(1e9);
        const near = min(fx, fz), w = float(1).sub(near.div(Math.max(sponge, 1e-3))).clamp(0, 1);
        if (sponge > 0) val.addAssign(target.sub(val).mul(min(U.spongeRate.mul(U.dt), 1)).mul(w));
      }
      // (just over the ground the flow is drawn toward half the speed of the flow a cell above: a boundary layer whose water
      // still exchanges momentum with the stream over it)
      if (which !== 1) {
        const ground = isSolid(i, j.sub(1), k).or(which === 0 ? isSolid(i.sub(1), j.sub(1), k) : isSolid(i, j.sub(1), k.sub(1)));
        const above = vel.element(idx3(i, min(j.add(1), NY - 1), k, which === 0 ? NX + 1 : NX, NY));
        If(ground, () => { val.assign(mix(val, above.mul(0.5), min(U.wallDrag.mul(U.dt), 1))); });
      }
      const side = sideOf(which);
      const wall = openTop && which === 1 ? lo.equal(0) : side !== 0 ? null : lo.equal(0).or(lo.equal(n));
      If(wall ? wall.or(a).or(b) : a.or(b), () => { val.assign(0); });
      // the inlet; the outlet face moves freely
      if (side > 0) If(lo.equal(0), () => { val.assign(which === 0 ? U.inX : U.inZ); });
      if (side < 0) If(lo.equal(n), () => { val.assign(which === 0 ? U.inX : U.inZ); });
      e.assign(val);
    })().compute(dims[0] * dims[1] * dims[2]);
  };

  // ---- projection: divergence, Jacobi iterations for pressure, subtract the gradient
  const divergence = (ub, vb, wb) => Fn(() => {
    const [i, j, k] = coords(NX, NY);
    const d = ub.element(idx3(i.add(1), j, k, NX + 1, NY)).sub(ub.element(idx3(i, j, k, NX + 1, NY)))
      .add(vb.element(idx3(i, j.add(1), k, NX, NY + 1)).sub(vb.element(idx3(i, j, k, NX, NY + 1))))
      .add(wb.element(idx3(i, j, k.add(1), NX, NY)).sub(wb.element(idx3(i, j, k, NX, NY))));
    div.element(instanceIndex).assign(select(isSolid(i, j, k), float(0), d));
  })().compute(NC);
  const jacobi = (p0, p1) => Fn(() => {
    const [i, j, k] = coords(NX, NY);
    const sum = float(0).toVar(), cnt = float(0).toVar();
    const nb = (di, dj, dk) => {
      const ii = i.add(di), jj = j.add(dj), kk = k.add(dk);
      const inside = ii.greaterThanEqual(0).and(ii.lessThan(NX)).and(jj.greaterThanEqual(0)).and(jj.lessThan(NY)).and(kk.greaterThanEqual(0)).and(kk.lessThan(NZ));
      const top = openTop && dj === 1 ? jj.equal(NY) : sideX > 0 && di === 1 ? ii.equal(NX) : sideX < 0 && di === -1 ? ii.equal(-1) : sideZ > 0 && dk === 1 ? kk.equal(NZ) : sideZ < 0 && dk === -1 ? kk.equal(-1) : null;
      If(inside.and(isSolid(ii, jj, kk).not()), () => { sum.addAssign(p0.element(idx3(ii, jj, kk, NX, NY))); cnt.addAssign(1); });
      if (top) If(top, () => { cnt.addAssign(1); });   // open top (or an outlet): pressure 0 beyond
    };
    nb(1, 0, 0); nb(-1, 0, 0); nb(0, 1, 0); nb(0, -1, 0); nb(0, 0, 1); nb(0, 0, -1);
    const pn = sum.sub(div.element(instanceIndex)).div(max(cnt, 1));
    p1.element(instanceIndex).assign(select(isSolid(i, j, k), float(0), pn));
  })().compute(NC);
  const subtract = (which, pb, vel) => {
    const dims = which === 0 ? [NX + 1, NY, NZ] : which === 1 ? [NX, NY + 1, NZ] : [NX, NY, NZ + 1];
    return Fn(() => {
      const [i, j, k] = coords(dims[0], dims[1]);
      const lo = which === 0 ? i : which === 1 ? j : k, n = which === 0 ? NX : which === 1 ? NY : NZ;
      const a = which === 0 ? [i.sub(1), j, k] : which === 1 ? [i, j.sub(1), k] : [i, j, k.sub(1)];
      const pa = pb.element(idx3(clamp(a[0], 0, NX - 1), clamp(a[1], 0, NY - 1), clamp(a[2], 0, NZ - 1), NX, NY));
      const pc = pb.element(idx3(clamp(i, 0, NX - 1), clamp(j, 0, NY - 1), clamp(k, 0, NZ - 1), NX, NY));
      const e = vel.element(instanceIndex);
      const interior = lo.greaterThan(0).and(lo.lessThan(n)).and(isSolid(a[0], a[1], a[2]).not()).and(isSolid(i, j, k).not());
      If(interior, () => { e.assign(e.sub(pc.sub(pa))); });
      // pressure 0 beyond the open top or an outlet
      if ((openTop && which === 1) || sideOf(which) > 0) If(lo.equal(n), () => { e.assign(e.sub(float(0).sub(pa))); });
      if (sideOf(which) < 0) If(lo.equal(0), () => { e.assign(e.sub(pc.sub(0))); });
    })().compute(dims[0] * dims[1] * dims[2]);
  };

  // pressure is in units of velocity x cell (q = p dt / (rho dx)): div u - laplacian q = 0, u -= grad q
  const passes = {
    advect: [
      ...(maccormack
        ? [faceForward(0, uA, vA, wA), faceForward(1, uA, vA, wA), faceForward(2, uA, vA, wA), faceBack(0, uA, vA, wA), faceBack(1, uA, vA, wA), faceBack(2, uA, vA, wA), faceCorrect(0, uA, uB), faceCorrect(1, vA, vB), faceCorrect(2, wA, wB)]
        : [advectFace(0, uA, vA, wA, uB), advectFace(1, uA, vA, wA, vB), advectFace(2, uA, vA, wA, wB)]),
      scalarForward(uA, vA, wA, sA), scalarBack(uA, vA, wA), advectScalars(sA, sB)],
    forces: [forces(0, sB, uB), forces(1, sB, vB), forces(2, sB, wB)],
    divergence: divergence(uB, vB, wB),
    jacobi: [jacobi(pA, pB), jacobi(pB, pA)],
    subtract: [subtract(0, pA, uB), subtract(1, pA, vB), subtract(2, pA, wB)],
    copy: [copy(uB, uA, NU), copy(vB, vA, NV), copy(wB, wA, NW), copy(sB, sA, NC)],
  };
  function copy(a, b, n) { return Fn(() => { b.element(instanceIndex).assign(a.element(instanceIndex)); })().compute(n); }
  // deposit (o.deposit): density x seconds piled up in the fluid cells that touch an obstacle, where smoke would leave soot
  const deposit = o.deposit ? buf(NC) : null;
  const depositPass = deposit ? Fn(() => {
    const [i, j, k] = coords(NX, NY);
    const touch = isSolid(i.add(1), j, k).or(isSolid(i.sub(1), j, k)).or(isSolid(i, j.add(1), k)).or(isSolid(i, j.sub(1), k)).or(isSolid(i, j, k.add(1))).or(isSolid(i, j, k.sub(1)));
    If(touch.and(isSolid(i, j, k).not()), () => { deposit.element(instanceIndex).addAssign(sA.element(instanceIndex).x.mul(U.dt)); });
  })().compute(NC) : null;
  const iterations = Math.max(2, (o.iterations ?? 40) + ((o.iterations ?? 40) % 2));
  const jacobiPasses = []; for (let it = 0; it < iterations / 2; it++) jacobiPasses.push(...passes.jacobi);
  function step(dt, substeps = 1) {
    U.dt.value = dt / substeps;
    for (let s = 0; s < substeps; s++) { renderer.compute([...passes.advect, ...passes.forces, passes.divergence, ...jacobiPasses, ...passes.subtract, ...passes.copy, ...(depositPass ? [depositPass] : [])]); U.time.value += dt / substeps; }
  }
  // only the projection (for tests and for making a starting field divergence-free)
  const projectPasses = [copy(uA, uB, NU), copy(vA, vB, NV), copy(wA, wB, NW), passes.divergence, ...jacobiPasses, ...passes.subtract, ...passes.copy.slice(0, 3)];
  function project() { renderer.compute(projectPasses); }
  async function readback() {
    const get = async b => new Float32Array(await renderer.getArrayBufferAsync(b.value));
    const [u, v, w, s, p, dep] = await Promise.all([get(uA), get(vA), get(wA), get(sA), get(pA), deposit ? get(deposit) : null]);
    return { u: u.slice(0, NU), v: v.slice(0, NV), w: w.slice(0, NW), s: s.slice(0, NC * 2), p: p.slice(0, NC), ...(dep ? { deposit: dep.slice(0, NC) } : {}) };
  }
  // probes: the velocity at a few points (cell units), recorded on the GPU once a frame and read back at the end
  const probes = o.probes ?? [], NPR = probes.length, PF = o.probeFrames ?? 0;
  let recordProbe = () => {}, readProbes = async () => null;
  if (NPR && PF) {
    const at = instancedArray(Float32Array.from(probes.flatMap(p => [p[0], p[1], p[2], 0])), 'vec4').toReadOnly(), rec = instancedArray(NPR * PF, 'vec4'), frame = uniform(0, 'int');
    const pass = Fn(() => { const p = at.element(instanceIndex).xyz; rec.element(frame.mul(NPR).add(int(instanceIndex))).assign(vec4(velAt(uA, vA, wA, p), 0)); })().compute(NPR);
    recordProbe = f => { frame.value = f; renderer.compute(pass); };
    readProbes = async () => new Float32Array(await renderer.getArrayBufferAsync(rec.value)).slice(0, NPR * PF * 4);
  }
  // the buffers, for pages that draw straight from them (density and temperature are sA's x and y, per cell)
  const buffers = { u: uA, v: vA, w: wA, scalars: sA, pressure: pA, solid };
  // the air's velocity anywhere, for other solvers to be blown by it: on the GPU, a TSL node of a world position (with
  // o.origin, the world position of the grid's corner); on the CPU, from a readVelocity() snapshot (trilinear on the
  // staggered faces, as the solver itself samples)
  const origin = o.origin ?? [0, 0, 0];
  const velocityNode = p => velAt(uA, vA, wA, p.sub(vec4(origin[0], origin[1], origin[2], 0).xyz).div(dx));
  async function readVelocity() {
    const get = async b => new Float32Array(await renderer.getArrayBufferAsync(b.value));
    const [u, v, w] = await Promise.all([get(uA), get(vA), get(wA)]);
    return { u: u.slice(0, NU), v: v.slice(0, NV), w: w.slice(0, NW) };
  }
  const tri = (a, A, B, C, x, y, z) => {
    const cl = (q, n) => Math.min(Math.max(q, 0), n - 1.000001), X = cl(x, A), Y = cl(y, B), Z = cl(z, C), i = Math.floor(X), j = Math.floor(Y), k = Math.floor(Z), fx = X - i, fy = Y - j, fz = Z - k;
    const g = (a2, b2, c2) => a[Math.min(i + a2, A - 1) + A * (Math.min(j + b2, B - 1) + B * Math.min(k + c2, C - 1))];
    const l = (b2, c2) => g(0, b2, c2) * (1 - fx) + g(1, b2, c2) * fx;
    return (l(0, 0) * (1 - fy) + l(1, 0) * fy) * (1 - fz) + (l(0, 1) * (1 - fy) + l(1, 1) * fy) * fz;
  };
  const velocityAt = (snap, x, y, z) => {
    const px = (x - origin[0]) / dx, py = (y - origin[1]) / dx, pz = (z - origin[2]) / dx;
    return [tri(snap.u, NX + 1, NY, NZ, px, py - 0.5, pz - 0.5), tri(snap.v, NX, NY + 1, NZ, px - 0.5, py, pz - 0.5), tri(snap.w, NX, NY, NZ + 1, px - 0.5, py - 0.5, pz)];
  };
  // a new current (same directions: a component may go to zero but not change sign). The water already in the box is scaled
  // to it at once (the flow round the reef keeps its shape and takes the new speed), unless rescale is false.
  const scaleU = { x: uniform(1), y: uniform(1), z: uniform(1) };
  const scalePasses = [[uA, NU, scaleU.x], [vA, NV, scaleU.y], [wA, NW, scaleU.z]].map(([b, n, k]) => Fn(() => { b.element(instanceIndex).mulAssign(k); })().compute(n));
  function setCurrent(c, { rescale = true } = {}) {
    if ((sideX && Math.sign(c[0]) === -sideX) || (sideZ && Math.sign(c[1]) === -sideZ) || (!sideX && c[0]) || (!sideZ && c[1])) throw new Error('setCurrent: the current keeps the directions it was made with');
    const ox = U.inX.value, oz = U.inZ.value, om = Math.hypot(ox, oz), nm = Math.hypot(c[0], c[1]);
    U.inX.value = c[0]; U.inZ.value = c[1];
    if (rescale && om > 1e-6) {
      const r = nm / om;
      scaleU.x.value = Math.abs(ox) > 1e-6 ? c[0] / ox : r; scaleU.y.value = r; scaleU.z.value = Math.abs(oz) > 1e-6 ? c[1] / oz : r;
      renderer.compute(scalePasses);
    }
  }
  // ---- bursts and reset (inject, reset): passes made here, driven by uniforms
  const B = { c: uniform(new THREE.Vector3()), r: uniform(1), amp: uniform(0), heat: uniform(0), vel: uniform(new THREE.Vector3()), ax: uniform(new THREE.Vector3()), ra: uniform(1) };
  // the blob's weight at a point (cell units): exp(-|d|^2 / r^2), 1 at the centre; along the axis (when there is one) its
  // own radius: exp(-(|d|^2 - (d.a)^2) / r^2 - (d.a)^2 / ra^2)
  const blob = p => { const d = p.sub(B.c), a = d.dot(B.ax), q = d.dot(d).sub(a.mul(a)); return q.div(B.r.mul(B.r)).add(a.mul(a).div(B.ra.mul(B.ra))).negate().exp(); };
  const injectScalars = Fn(() => {
    const { i, j, k, p } = centre(), w = blob(p), e = sA.element(instanceIndex);
    If(isSolid(i, j, k).not(), () => { e.assign(vec2(e.x.add(B.amp.mul(w)), e.y.add(B.heat.mul(w)))); });
  })().compute(NC);
  const injectFace = (which, b) => Fn(() => {
    const p = facePos(which), comp = which === 0 ? B.vel.x : which === 1 ? B.vel.y : B.vel.z;
    b.element(instanceIndex).addAssign(comp.mul(blob(p)));
  })().compute(faceDims(which).reduce((a, x) => a * x, 1));
  const injectPasses = [injectScalars, injectFace(0, uA), injectFace(1, vA), injectFace(2, wA)];
  const held = [];
  function applyBurst(o2) {
    const rc = Math.max((o2.radius ?? dx) / dx, 0.5), at = o2.at ?? [0, 0, 0];
    B.c.value.set((at[0] - origin[0]) / dx, (at[1] - origin[1]) / dx, (at[2] - origin[2]) / dx);
    const ax = o2.axis && o2.axisRadius ? o2.axis : null, al = ax ? Math.hypot(ax[0], ax[1], ax[2]) || 1 : 1;
    const ra = ax ? Math.max(o2.axisRadius / dx, 0.5) : rc;
    B.r.value = rc; B.ra.value = ra; B.ax.value.set(ax ? ax[0] / al : 0, ax ? ax[1] / al : 0, ax ? ax[2] / al : 0);
    // a Gaussian's sum over a grid of unit cells is pi^(3/2) r^2 ra (r^3 when round): the centre's amplitude that puts
    // `mass` in the box
    B.amp.value = (o2.mass ?? 0) / (dx ** 3) / (Math.PI ** 1.5 * rc * rc * ra);
    B.heat.value = o2.temperature ?? 0;
    const v = o2.velocity ?? [0, 0, 0]; B.vel.value.set(v[0], v[1], v[2]);
    renderer.compute(injectPasses);
  }
  function inject(o2 = {}) {
    if (Number.isFinite(o2.t) && o2.t > U.time.value + 1e-12) { held.push(o2); held.sort((a, b) => a.t - b.t); return; }
    applyBurst(o2);
  }
  // reset: the solver works in place on the GPU and never writes its buffers' arrays here, which still hold the fields
  // as they were made (o.u, o.v, o.w, o.scalars, or zeros): uploading them again is the reset, with nothing allocated
  // (a one-element pass binding each buffer puts the upload through at once, so what is read back after a reset is the
  // reset field)
  const resetBuffers = [uA, vA, wA, sA, pA, pB, ...(deposit ? [deposit] : [])];
  const touch = resetBuffers.map(b => Fn(() => { b.element(0).assign(b.element(0)); })().compute(1));
  function reset() { for (const b of resetBuffers) b.value.needsUpdate = true; renderer.compute(touch); U.time.value = 0; held.length = 0; }
  // step, with the held bursts put in when the clock reaches them (between substeps)
  const stepPlain = step;
  function stepWithBursts(dt, substeps = 1) {
    if (!held.length) return stepPlain(dt, substeps);
    const h = dt / substeps;
    for (let q = 0; q < substeps; q++) { while (held.length && held[0].t <= U.time.value + 1e-12) applyBurst(held.shift()); stepPlain(h, 1); }
    while (held.length && held[0].t <= U.time.value + 1e-12) applyBurst(held.shift());
  }
  return { NX, NY, NZ, NC, NU, NV, NW, dx, U, buffers, step: stepWithBursts, project, setCurrent, readback, recordProbe, readProbes, velocityNode, readVelocity, velocityAt, inject, reset, get time() { return U.time.value; } };
}
