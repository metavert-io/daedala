// Liquid and shallow water together: a 3D liquid region (createLiquid) set into a shallow-water grid (createSWE), the water
// handed back and forth across the region's sides so that the total is kept exactly.
//
// The region's footprint (its box in x and z, on whole shallow-water cells) belongs to the liquid while it is active: the
// shallow solver sees those cells as a wall (their bed is raised out of reach) and the water that was in them becomes
// particles (claim). Each frame, across every face between a footprint column and a shallow cell outside it, the flux is
// the shallow solver's own (HLL, Toro 2001) between the column (its depth from the particles in it, its mean velocity) and
// the cell: water leaving the region goes onto the cell, water arriving is taken off it. What the columns gain or lose is
// kept as a budget per column (m^3, water in transit, counted as the region's), paid in whole particles: new ones at the
// side the water came in by, at its velocity; or particles in that column taken away. retire() turns every particle back
// into depth in the column under it and gives the footprint back to the shallow solver.
//
// Kept: shallow water outside the footprint + particles x particle volume + the budgets, to float rounding. (The liquid's
// own box sides stay walls: water reaches the shallow grid only through the exchange.)
//
// coupleShallow(renderer, liquid, swe, { origin: [x, z] (the shallow grid's corner), bed: Float32Array (its bed heights, as
// given to createSWE), maxSpawn (particles per column per frame, 256) })
// -> { claim(), exchange(dt), retire(), active, columns, readBudget(), volumes() (async: { shallow, liquid, budget, total }) }
import { Fn, If, Loop, float, int, vec2, vec3, vec4, instancedArray, instanceIndex, uniform, atomicAdd, atomicSub, atomicLoad, atomicStore, storage, max, min, sqrt, abs, select, hash, floor, clamp, round } from 'three/tsl';

const G = 9.81, WALL = 1000, FPV = 4096;

export function coupleShallow(renderer, liquid, swe, o) {
  const dxs = swe.cell, [ox, oz] = o.origin, SNX = swe.NX, SNZ = swe.NZ;
  const lo = liquid.origin, ext = [liquid.NX * liquid.dx, liquid.NZ * liquid.dx];
  const i0 = Math.round((lo[0] - ox) / dxs), k0 = Math.round((lo[2] - oz) / dxs), FW = Math.round(ext[0] / dxs), FD = Math.round(ext[1] / dxs);
  const aligned = Math.abs(ox + i0 * dxs - lo[0]) < 1e-4 * dxs && Math.abs(oz + k0 * dxs - lo[2]) < 1e-4 * dxs && Math.abs(FW * dxs - ext[0]) < 1e-4 * dxs && Math.abs(FD * dxs - ext[1]) < 1e-4 * dxs;
  if (!aligned) throw new Error('coupleShallow: the liquid box must start and end on shallow-water cell edges in x and z');
  if (i0 < 1 || k0 < 1 || i0 + FW > SNX - 1 || k0 + FD > SNZ - 1) throw new Error('coupleShallow: the liquid box must lie inside the shallow grid, a cell in from its edges');
  const NK = FW * FD, A = dxs * dxs, Vp = liquid.Vp, bedCPU = Float32Array.from(o.bed);
  const colBed = new Float32Array(NK);
  for (let k = 0; k < FD; k++) for (let i = 0; i < FW; i++) colBed[k * FW + i] = bedCPU[(k0 + k) * SNX + i0 + i];
  const bedRW = storage(swe.bed.value, 'float', SNX * SNZ);   // the same buffer as the shallow solver's bed, writable here
  const colBedB = instancedArray(colBed, 'float').toReadOnly();
  const acc = instancedArray(NK * 3, 'int').toAtomic();        // per column: particles, momentum x, momentum z (fixed point)
  const budget = instancedArray(NK, 'float');                  // per column: water in transit (m^3)
  const inflow = instancedArray(NK, 'vec4');                   // per column: where water came in: u, w, level, side (0..3; -1 none)
  const need = instancedArray(NK * 2, 'int').toAtomic();       // per column: particles to take away, taken
  const colDepth = instancedArray(NK, 'float');                // per column: the region's water depth (m), for drawing
  const U = { dt: uniform(1 / 60), seed: uniform(0), maxSpawn: uniform(o.maxSpawn ?? 256, 'int') };
  const { pos: pPos, vel: pVel } = liquid.buffers, T = liquid.tsl;
  const colOf = p => {   // footprint column of a world position, -1 outside
    const ci = int(floor(p.x.sub(ox).div(dxs))).sub(i0), ck = int(floor(p.z.sub(oz).div(dxs))).sub(k0);
    return select(ci.greaterThanEqual(0).and(ci.lessThan(FW)).and(ck.greaterThanEqual(0)).and(ck.lessThan(FD)), ck.mul(FW).add(ci), int(-1));
  };
  const swIdx = (ci, ck) => ck.add(k0).mul(SNX).add(ci.add(i0));

  // ---- particles counted into their columns
  const bin = Fn(() => {
    const P = pPos.element(instanceIndex);
    If(P.w.greaterThan(0.5), () => {
      const c = colOf(P.xyz).toVar();
      If(c.greaterThanEqual(0), () => {
        const v = pVel.element(instanceIndex);
        atomicAdd(acc.element(c.mul(3)), int(1)); atomicAdd(acc.element(c.mul(3).add(1)), int(round(v.x.mul(FPV)))); atomicAdd(acc.element(c.mul(3).add(2)), int(round(v.z.mul(FPV))));
      });
    });
  })().compute(liquid.NP);

  // ---- HLL flux between two shallow states along the normal: (mass, normal momentum, tangential momentum) per unit width
  const hll = (hL, unL, utL, zL, hR, unR, utR, zR) => {
    const zs = max(zL, zR), a = max(hL.add(zL).sub(zs), 0), b = max(hR.add(zR).sub(zs), 0);
    const ca = sqrt(a.mul(G)), cb = sqrt(b.mul(G));
    const SL = min(unL.sub(ca), unR.sub(cb)), SR = max(unL.add(ca), unR.add(cb));
    const FL = vec2(a.mul(unL), a.mul(unL).mul(unL).add(a.mul(a).mul(G * 0.5))), FR = vec2(b.mul(unR), b.mul(unR).mul(unR).add(b.mul(b).mul(G * 0.5)));
    const mid = FL.mul(SR).sub(FR.mul(SL)).add(vec2(b.sub(a), b.mul(unR).sub(a.mul(unL))).mul(SL.mul(SR))).div(max(SR.sub(SL), 1e-9));
    const F = select(SL.greaterThanEqual(0), FL, select(SR.lessThanEqual(0), FR, mid)).toVar();
    If(a.lessThanEqual(1e-5).and(b.lessThanEqual(1e-5)), () => { F.assign(vec2(0)); });
    return vec4(F.x, F.y, F.x.mul(select(F.x.greaterThan(0), utL, utR)), b);
  };

  const b2 = F => F.w.mul(F.w);
  // ---- the exchange: each footprint column with the shallow cells beside it
  const exchange = Fn(() => {
    const c = int(instanceIndex), ci = c.mod(FW), ck = c.div(FW);
    const n = float(atomicLoad(acc.element(c.mul(3)))), mx = float(atomicLoad(acc.element(c.mul(3).add(1)))).div(FPV), mz = float(atomicLoad(acc.element(c.mul(3).add(2)))).div(FPV);
    atomicStore(acc.element(c.mul(3)), int(0)); atomicStore(acc.element(c.mul(3).add(1)), int(0)); atomicStore(acc.element(c.mul(3).add(2)), int(0));
    const bud = budget.element(c).toVar();
    const h3 = max(n.mul(Vp).add(bud), 0).div(A).toVar(), u3 = select(n.greaterThan(0), mx.div(max(n, 1)), float(0)), w3 = select(n.greaterThan(0), mz.div(max(n, 1)), float(0));
    const zb = colBedB.element(c), avail = h3.mul(A).toVar();
    const inflowBest = vec4(0, 0, 0, -1).toVar(), bestQ = float(0).toVar();
    for (const [di, dk, side] of [[1, 0, 0], [-1, 0, 1], [0, 1, 2], [0, -1, 3]]) {
      const ni = ci.add(di), nk = ck.add(dk);
      const outside = di > 0 ? ni.equal(FW) : di < 0 ? ni.equal(-1) : dk > 0 ? nk.equal(FD) : nk.equal(-1);
      If(outside, () => {
        const s = swIdx(ni, nk), W = swe.watA.element(s), hs = W.x, zs = bedRW.element(s);
        const us = select(hs.greaterThan(1e-4), W.y.div(max(hs, 1e-4)), float(0)), ws = select(hs.greaterThan(1e-4), W.z.div(max(hs, 1e-4)), float(0));
        // the normal points from the column to the cell
        const unL = di !== 0 ? u3.mul(di) : w3.mul(dk), utL = di !== 0 ? w3 : u3, unR = di !== 0 ? us.mul(di) : ws.mul(dk), utR = di !== 0 ? ws : us;
        const F = hll(h3, unL, utL, zb, hs, unR, utR, zs);
        // volume through the face this frame (+: out of the region), limited to what either side has
        const V = clamp(F.x.mul(U.dt).mul(dxs), hs.mul(A).mul(-0.5), avail.mul(0.5)).toVar();
        const k = select(abs(F.x).greaterThan(1e-9), V.div(F.x.mul(U.dt).mul(dxs)), float(0));   // the share of the flux allowed
        // momentum per area: the flux's, less the wall's push the shallow solver already gave the cell on this face (g b^2 / 2,
        // b its depth reconstructed against the column's bed): still water level with the region feels nothing
        const dn = F.y.mul(k).sub(b2(F).mul(G * 0.5)).mul(U.dt).mul(dxs).div(A), dt2 = F.z.mul(U.dt).mul(dxs).mul(k).div(A);
        const hn = max(hs.add(V.div(A)), 0);
        const qn = di !== 0 ? vec2(W.y.add(dn.mul(di)), W.z.add(dt2)) : vec2(W.y.add(dt2), W.z.add(dn.mul(dk)));
        W.assign(vec4(hn, select(hn.greaterThan(1e-5), qn, vec2(0)), W.w));
        bud.subAssign(V); avail.subAssign(max(V, 0));
        // remember the strongest inflow: its velocity (world), level and side, for the new particles
        If(V.negate().greaterThan(bestQ), () => { bestQ.assign(V.negate()); inflowBest.assign(vec4(us, ws, zs.add(hs), float(side))); });
      });
    }
    budget.element(c).assign(bud);
    inflow.element(c).assign(inflowBest);
    colDepth.element(c).assign(h3);
    // particles to take away for a negative budget
    atomicStore(need.element(c.mul(2)), int(max(floor(bud.negate().div(Vp)), 0))); atomicStore(need.element(c.mul(2).add(1)), int(0));
  })().compute(NK);

  // ---- paying the budgets: new particles for water that came in (at the side it came by, at its velocity, up to its level)
  const rnd = j => hash(float(instanceIndex).mul(0.7548).add(U.seed.mul(41.3)).add(j * 7.71));
  const spawn = Fn(() => {
    const c = int(instanceIndex), ci = c.mod(FW), ck = c.div(FW), bud = budget.element(c).toVar(), info = inflow.element(c);
    const n = min(int(max(floor(bud.div(Vp)), 0)), U.maxSpawn).toVar();
    If(n.greaterThan(0), () => {
      const zb = colBedB.element(c), top = max(info.z, zb.add(liquid.dx)), side = int(info.w);
      const x0 = float(ox + i0 * dxs).add(float(ci).mul(dxs)), z0 = float(oz + k0 * dxs).add(float(ck).mul(dxs)), m = liquid.dx * 0.3;
      Loop({ start: int(0), end: n, type: 'int', condition: '<', name: 'q' }, ({ q }) => {
        const r1 = hash(float(q).mul(3.17).add(float(c).mul(0.131)).add(U.seed.mul(17.3))), r2 = hash(float(q).mul(5.91).add(float(c).mul(0.377)).add(U.seed.mul(29.1))), r3 = hash(float(q).mul(2.03).add(float(c).mul(0.713)).add(U.seed.mul(11.9)));
        // across the column, nearer the side the water came in by (the outer half)
        const fx = select(side.equal(0), mix01(r1, 0.5, 1), select(side.equal(1), mix01(r1, 0, 0.5), r1)), fz = select(side.equal(2), mix01(r2, 0.5, 1), select(side.equal(3), mix01(r2, 0, 0.5), r2));
        const p = vec3(clamp(x0.add(fx.mul(dxs)), lo[0] + m, lo[0] + ext[0] - m), zb.add(liquid.dx * 0.3).add(r3.mul(max(top.sub(zb).sub(liquid.dx * 0.3), liquid.dx * 0.2))), clamp(z0.add(fz.mul(dxs)), lo[2] + m, lo[2] + ext[1] - m));
        const s = T.takeSlot();
        If(s.ok, () => { T.write(s.slot, p, vec3(info.x, 0, info.y)); bud.subAssign(Vp); });
      });
    });
    budget.element(c).assign(bud);
  })().compute(NK);
  function mix01(r, a, b) { return r.mul(b - a).add(a); }
  // ... and particles taken away for water that left (any in the column, up to its need)
  const remove = Fn(() => {
    const P = pPos.element(instanceIndex);
    If(P.w.greaterThan(0.5), () => {
      const c = colOf(P.xyz).toVar();
      If(c.greaterThanEqual(0), () => {
        If(atomicLoad(need.element(c.mul(2))).greaterThan(0), () => {
          const old = atomicSub(need.element(c.mul(2)), int(1)).toVar();
          If(old.greaterThan(0), () => { T.kill(int(instanceIndex)); atomicAdd(need.element(c.mul(2).add(1)), int(1)); });
        });
      });
    });
  })().compute(liquid.NP);
  const settle = Fn(() => { const c = int(instanceIndex); budget.element(c).addAssign(float(atomicLoad(need.element(c.mul(2).add(1)))).mul(Vp)); })().compute(NK);

  // ---- claiming the footprint (its water becomes particles; its bed a wall) and giving it back
  const claimPass = Fn(() => {
    const c = int(instanceIndex), ci = c.mod(FW), ck = c.div(FW), s = swIdx(ci, ck), W = swe.watA.element(s);
    const vol = max(W.x, 0).mul(A), n = min(int(floor(vol.div(Vp))), 4096).toVar(), zb = bedRW.element(s).toVar();   // (not yet raised; a pass may bind only eight buffers)
    const u = select(W.x.greaterThan(1e-4), W.y.div(max(W.x, 1e-4)), float(0)), w = select(W.x.greaterThan(1e-4), W.z.div(max(W.x, 1e-4)), float(0)), h = W.x.toVar();
    const x0 = float(ox + i0 * dxs).add(float(ci).mul(dxs)), z0 = float(oz + k0 * dxs).add(float(ck).mul(dxs)), m = liquid.dx * 0.3;
    const made = int(0).toVar();
    Loop({ start: int(0), end: n, type: 'int', condition: '<', name: 'q' }, ({ q }) => {
      const r1 = hash(float(q).mul(3.17).add(float(c).mul(0.131)).add(0.5)), r2 = hash(float(q).mul(5.91).add(float(c).mul(0.377)).add(1.5));
      // stratified in height so the column starts near its rest density
      const fy = float(q).add(0.5).div(float(n));
      const p = vec3(clamp(x0.add(r1.mul(dxs)), lo[0] + m, lo[0] + ext[0] - m), zb.add(fy.mul(h)), clamp(z0.add(r2.mul(dxs)), lo[2] + m, lo[2] + ext[1] - m));
      const sl = T.takeSlot();
      If(sl.ok, () => { T.write(sl.slot, p, vec3(u, 0, w)); made.addAssign(1); });
    });
    budget.element(c).assign(vol.sub(float(made).mul(Vp)));
    W.assign(vec4(0, 0, 0, 0));
    bedRW.element(s).addAssign(WALL);
  })().compute(NK);
  const retireBin = Fn(() => {
    const P = pPos.element(instanceIndex);
    If(P.w.greaterThan(0.5), () => {
      const c = colOf(P.xyz).toVar();
      If(c.greaterThanEqual(0), () => {
        const v = pVel.element(instanceIndex);
        atomicAdd(acc.element(c.mul(3)), int(1)); atomicAdd(acc.element(c.mul(3).add(1)), int(round(v.x.mul(FPV)))); atomicAdd(acc.element(c.mul(3).add(2)), int(round(v.z.mul(FPV))));
        T.kill(int(instanceIndex));
      });
    });
  })().compute(liquid.NP);
  const retirePass = Fn(() => {
    const c = int(instanceIndex), ci = c.mod(FW), ck = c.div(FW), s = swIdx(ci, ck);
    const n = float(atomicLoad(acc.element(c.mul(3)))), mx = float(atomicLoad(acc.element(c.mul(3).add(1)))).div(FPV), mz = float(atomicLoad(acc.element(c.mul(3).add(2)))).div(FPV);
    atomicStore(acc.element(c.mul(3)), int(0)); atomicStore(acc.element(c.mul(3).add(1)), int(0)); atomicStore(acc.element(c.mul(3).add(2)), int(0));
    const vol = n.mul(Vp).add(budget.element(c)), h = max(vol, 0).div(A);
    swe.watA.element(s).assign(vec4(h, mx.mul(Vp).div(A), mz.mul(Vp).div(A), 0));
    budget.element(c).assign(0);
    bedRW.element(s).subAssign(WALL);
  })().compute(NK);

  let active = false, seed = 0;
  return {
    // columns: the footprint on the shallow grid; depth: per column (i0 + i, k0 + k at k * width + i) the region's water
    // depth at the last exchange (a page draws its shallow water there from it, so one surface runs round and under the region)
    columns: { i0, k0, width: FW, depth: FD }, depth: colDepth, get active() { return active; },
    // the footprint's water into particles; the footprint a wall for the shallow solver
    claim() { if (active) return; renderer.compute([claimPass, liquid.passes.fixTop]); active = true; },
    // once a frame (after liquid.step, before swe.step): the flux across the footprint's edges, paid in particles
    exchange(dt) {
      if (!active) return;
      U.dt.value = dt; U.seed.value = (seed = (seed + 1) % 100003) + 0.5;
      renderer.compute([bin, exchange, spawn, liquid.passes.fixTop, remove, settle]);
    },
    // every particle back into depth, the footprint back to the shallow solver
    retire() { if (!active) return; renderer.compute([retireBin, retirePass]); active = false; },
    async readBudget() { return new Float32Array(await renderer.getArrayBufferAsync(budget.value)).slice(0, NK); },
    // the water, everywhere: on the shallow grid outside the footprint, in particles, in transit
    async volumes() {
      const [w, st, b] = await Promise.all([swe.readback(), liquid.stats(), this.readBudget()]);
      let shallow = 0;
      for (let k = 0; k < SNZ; k++) for (let i = 0; i < SNX; i++) { const inF = active && i >= i0 && i < i0 + FW && k >= k0 && k < k0 + FD; if (!inF) shallow += w.h[k * SNX + i] * A; }
      const budgetSum = active ? b.reduce((x, y) => x + y, 0) : 0, liq = st.alive * Vp;
      return { shallow, liquid: liq, budget: budgetSum, total: shallow + liq + budgetSum };
    },
  };
}
