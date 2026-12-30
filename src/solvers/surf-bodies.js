// Bodies in the surf: pieces of a rigid world (src/solvers/rigid.js, Rapier through Daedala's collider builder) moved by a
// shallow-water run's water (src/solvers/swe.js) with Swash's water forces (src/solvers/water-forces.js, addWaterBody).
// Each frame every body's patch of water is read on the GPU where its centre of mass is (one small read back for all of
// them, as Swash's probes do): on a 3 x 3 grid across the body (r apart, r its size, at least a cell), each point bilinear
// between cell centres: the level (the wet points'), the surface's slope and the bed's, the current, how fast the surface
// rises (minus the discharge's divergence across the patch) and the share of it that is wet (smoothstep 0.4 to 4 mm deep:
// Swash's dry depth to its front's wet depth, chosen). The water is the solver's state after the frame's step; between
// reads the level is carried by its rise. One way: the bodies do not push the water (Swash's bodies also press on it).
//
// createProbes(renderer, sim, count) -> { set([{ x, z, r }]), update(), read() -> [waterPatch] }
// coupleSurf(renderer, sim, world, list: [{ piece, density?, shape? }], { t0 }) -> { bodies: [water body index], sync(),
//   read(t) (after sim.step: the patches for the next frame of rigid steps), step(dt, substeps, bodySubsteps), patch(i) }
// heightfieldMesh(nx, nz, dx, origin: [x, z], height) -> { V: Float32Array, I: Uint32Array }: the bed as static triangles
// (two a cell between cell centres, extended half a cell to the field's edges), for world.addStatic.
import { Fn, float, int, vec2, vec4, instancedArray, instanceIndex, uniformArray, max, clamp, floor, mix, select, smoothstep } from 'three/tsl';
import * as THREE from 'three/webgpu';
import { waterPatch } from './water-forces.js';

export const PROBE_LIMITS = Object.freeze({ bodies: 256 });

export function createProbes(renderer, sim, count = 16) {
  if (!(count >= 1 && count <= PROBE_LIMITS.bodies)) throw new Error(`createProbes: 1 to ${PROBE_LIMITS.bodies} probes, got ${count}.`);
  const { NX, NZ, cell: dx, watA, bed } = sim, origin = sim.origin ?? [0, 0];
  const where = uniformArray(Array.from({ length: count }, () => new THREE.Vector4()), 'vec4');   // x, z (cells), r (cells), on
  const out = instancedArray(count * 3, 'vec4');
  const at = (x, z) => clamp(z, 0, NZ - 1).mul(NX).add(clamp(x, 0, NX - 1));
  // (h, hu, hv, bed) bilinear at (px, pz) in cell units
  const sample = (px, pz) => {
    const fx = px.sub(0.5), fz = pz.sub(0.5), x0 = int(floor(fx)), z0 = int(floor(fz)), tx = fx.sub(floor(fx)), tz = fz.sub(floor(fz));
    const c = (x, z) => { const j = at(x, z), w = watA.element(j); return vec4(w.x, w.y, w.z, bed.element(j)); };
    return mix(mix(c(x0, z0), c(x0.add(1), z0), tx), mix(c(x0, z0.add(1)), c(x0.add(1), z0.add(1)), tx), tz);
  };
  const pass = Fn(() => {
    const p = where.element(instanceIndex), r = max(p.z, 1);
    const S = []; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) S.push(sample(p.x.add(r.mul(i)), p.y.add(r.mul(j))));
    const wetOf = s => smoothstep(0.0004, 0.004, s.x);
    let wsum = float(0), lsum = float(0), usum = vec2(0), wetShare = float(0);
    for (const s of S) { const w = wetOf(s); wetShare = wetShare.add(w); wsum = wsum.add(w); lsum = lsum.add(s.x.add(s.w).mul(w)); usum = usum.add(s.yz.div(max(s.x, 1e-4)).mul(w)); }
    const C = S[4], cw = wetOf(C), anyWet = select(wsum.greaterThan(1e-6), float(1), float(0));
    const level = mix(mix(C.w, lsum.div(max(wsum, 1e-6)), anyWet), C.x.add(C.w), cw);
    const vel = mix(usum.div(max(wsum, 1e-6)), C.yz.div(max(C.x, 1e-4)), cw).mul(anyWet);
    // the slope between wet points (a dry one stands at the level, as the shoreline is no slope), central over 2 r
    const lv = s => mix(level, s.x.add(s.w), wetOf(s)), span = r.mul(2 * dx);
    const gx = lv(S[5]).sub(lv(S[3])).div(span), gz = lv(S[7]).sub(lv(S[1])).div(span);
    const rise = S[5].y.sub(S[3].y).add(S[7].z).sub(S[1].z).div(span).negate();
    const bx = S[5].w.sub(S[3].w).div(span), bz = S[7].w.sub(S[1].w).div(span);
    const o = int(instanceIndex).mul(3);
    out.element(o).assign(vec4(level, gx, gz, wetShare.div(9)));
    out.element(o.add(1)).assign(vec4(vel, rise, C.x));
    out.element(o.add(2)).assign(vec4(C.w, bx, bz, 0));
  })().compute(count);
  let list = [];
  return {
    count,
    set(points) {
      if (points.length > count) throw new Error(`createProbes: ${points.length} probes, more than the ${count} made.`);
      list = points.map(q => ({ ...q }));
      points.forEach((q, i) => where.array[i].set((q.x - origin[0]) / dx, (q.z - origin[1]) / dx, Math.max(q.r ?? dx, dx) / dx, 1));
    },
    update() { renderer.compute(pass); },
    async read(t = 0) {
      const a = new Float32Array(await renderer.getArrayBufferAsync(out.value));
      return list.map((q, i) => {
        const o = i * 12;
        return waterPatch({ level: a[o], gx: a[o + 1], gz: a[o + 2], wet: a[o + 3], u: a[o + 4], v: a[o + 5], rise: a[o + 6], depth: a[o + 7], base: a[o + 8], baseX: a[o + 9], baseZ: a[o + 10], cx: q.x, cz: q.z, t });
      });
    },
  };
}

export function coupleSurf(renderer, sim, world, list, o = {}) {
  const probes = createProbes(renderer, sim, Math.max(1, list.length));
  let patches = list.map(() => waterPatch({ wet: 0 }));
  // each body's water: its patch, read after the frame's step
  const bodies = list.map((b, i) => world.addWaterBody(b.piece, { water: () => patches[i], density: b.density ?? 1025, shape: b.shape ?? 'hull' }));
  return {
    bodies,
    /** before sim.step: each probe where its body's centre of mass is, r its size (a third of its longest reach, at least
     *  a cell) */
    sync() {
      probes.set(list.map((b, i) => {
        const p = world.centreOf(b.piece);
        return { x: p[0], z: p[2], r: world.reachOf(b.piece) / 3 };
      }));
    },
    /** after sim.step: the patches the next rigid steps use, read at time t */
    async read(t) { probes.update(); patches = await probes.read(t); return patches; },
    patch: i => patches[i],
    /** a frame: the water dt on, then the bodies bodySubsteps steps (the world's own dt each) */
    async step(dt, substeps = 4, bodySubsteps = 4) {
      this.sync(); sim.step(dt, substeps); await this.read(world.time + dt);
      for (let s = 0; s < bodySubsteps; s++) world.step();
    },
    probes,
  };
}

export function heightfieldMesh(nx, nz, dx, origin, height) {
  const V = new Float32Array(nx * nz * 3), I = new Uint32Array((nx - 1) * (nz - 1) * 6);
  // cell centres, the outer row and column moved out to the field's edge (so the bed reaches it)
  const px = i => origin[0] + (i === 0 ? 0 : i === nx - 1 ? nx * dx : (i + 0.5) * dx), pz = k => origin[1] + (k === 0 ? 0 : k === nz - 1 ? nz * dx : (k + 0.5) * dx);
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) { const j = k * nx + i; V[j * 3] = px(i); V[j * 3 + 1] = height[j]; V[j * 3 + 2] = pz(k); }
  let t = 0;
  for (let k = 0; k < nz - 1; k++) for (let i = 0; i < nx - 1; i++) {
    const a = k * nx + i, b = a + 1, c = a + nx, d = c + 1;
    // wound so the normals point up (+y): a, c, b and b, c, d
    I[t++] = a; I[t++] = c; I[t++] = b; I[t++] = b; I[t++] = c; I[t++] = d;
  }
  return { V, I };
}
