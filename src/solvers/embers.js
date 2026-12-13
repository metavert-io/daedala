// Embers on the GPU: burning bark flakes, needle clusters and twigs lifted by a fire's updraft, carried by its wind, glowing
// and cooling as they fly, and landing. Each is a small body with its own size and mass: gravity pulls it, the air's drag
// pulls it toward the air's own velocity (quadratic drag, so each falls at its terminal speed sqrt(2 m g / (rho Cd A)) in
// still air and rides an updraft faster than that), and it spins down a gentle flutter. Its temperature: it glows while it
// burns (its char oxidising, hotter in a faster airflow: more air reaches it) and cools toward the air by its surface
// (Newton's law with a time constant that grows with its size). Where one lands still hot (above ignitionK) it is counted
// as a landing, with where and how hot, for the fire's spread to decide whether it starts a spot fire. Written in three.js TSL,
// so it runs headless and live in a page (daedala/solvers/embers).
//
// createEmbers(renderer, { count, flow: (p) => vec3 (the air's velocity, m/s; TSL, e.g. a combustion grid's velocityNode),
// heat?: (p) => float (the air's temperature above ambient, K; embers in hot gas keep hot), ground: (p) => float (TSL: the
// ground's height under p), gravity: 9.81, rho: 1.2, cd: 1.0, burnRate: 0.08 (1/s, the glow's own heating), ignitionK: 600
// (K above ambient a landing must be to count), maxLandings: 256 })
// -> { emit({ at, spread, velocity, velocitySpread, size: [min, max] (m), temperature (K above ambient), life: [min, max], n }),
// step(dt), landings() (async: the landings since the last call, [{ x, y, z, temperature }]), readback(), buffers: { pos
// (x, y, z, temperature), vel (x, y, z, life left), body (size, mass, age, seed) }, U, count }
import { Fn, If, float, int, uint, vec3, vec4, instancedArray, instanceIndex, uniform, hash, mix, max, min, select, length, exp, sqrt, sin, cos, atomicAdd, atomicStore, atomicLoad, mx_noise_vec3 } from 'three/tsl';
import * as THREE from 'three/webgpu';

export function createEmbers(renderer, o) {
  const N = o.count, BATCH = o.batch ?? 4096, ML = o.maxLandings ?? 256;
  const parked = new Float32Array(N * 4); for (let i = 0; i < N; i++) parked[i * 4 + 1] = -1e4;
  const pos = instancedArray(parked, 'vec4'), vel = instancedArray(new Float32Array(N * 4), 'vec4'), body = instancedArray(new Float32Array(N * 4), 'vec4');
  const land = instancedArray(new Float32Array(ML * 4), 'vec4'), landCount = instancedArray(1, 'uint').toAtomic();
  const U = {
    dt: uniform(1 / 60), time: uniform(0), gravity: uniform(o.gravity ?? 9.81), rho: uniform(o.rho ?? 1.2), cd: uniform(o.cd ?? 1.0),
    burnRate: uniform(o.burnRate ?? 0.08), ignitionK: uniform(o.ignitionK ?? 600), flutter: uniform(o.flutter ?? 0.6),
    start: uniform(0, 'int'), n: uniform(0, 'int'), seed: uniform(0), at: uniform(new THREE.Vector3()), spread: uniform(new THREE.Vector3()), v0: uniform(new THREE.Vector3()), vs: uniform(new THREE.Vector3()),
    size0: uniform(0.01), size1: uniform(0.03), temp: uniform(900), life0: uniform(4), life1: uniform(10),
  };
  const flow = o.flow ?? (() => vec3(0)), heat = o.heat ?? null, groundAt = o.ground ?? (() => float(-1e9));
  const rnd = (i, k) => hash(float(i).mul(1.618).add(U.seed.mul(97.13)).add(k * 13.37));
  const spawn = Fn(() => {
    If(int(instanceIndex).lessThan(U.n), () => {
      const i = U.start.add(int(instanceIndex)).mod(N);
      const r = k => rnd(instanceIndex, k).mul(2).sub(1);
      const p = vec3(U.at.x.add(r(1).mul(U.spread.x)), U.at.y.add(r(2).mul(U.spread.y)), U.at.z.add(r(3).mul(U.spread.z)));
      const v = vec3(U.v0.x.add(r(4).mul(U.vs.x)), U.v0.y.add(r(5).mul(U.vs.y)), U.v0.z.add(r(6).mul(U.vs.z)));
      // a flake: its size (thickness a twentieth of it), its mass (charred wood, 300 kg/m^3)
      const size = mix(U.size0, U.size1, rnd(instanceIndex, 7).pow(2.0)), mass = size.mul(size).mul(size.mul(0.05)).mul(300.0);
      pos.element(i).assign(vec4(p, U.temp.mul(rnd(instanceIndex, 8).mul(0.3).add(0.85))));
      vel.element(i).assign(vec4(v, mix(U.life0, U.life1, rnd(instanceIndex, 9))));
      body.element(i).assign(vec4(size, mass, 0, rnd(instanceIndex, 10)));
    });
  });
  const spawnPass = spawn().compute(BATCH);
  const update = Fn(() => {
    const P = pos.element(instanceIndex), V = vel.element(instanceIndex), B = body.element(instanceIndex);
    If(V.w.greaterThan(0), () => {
      const p = P.xyz.toVar(), v = V.xyz.toVar(), T = P.w.toVar(), life = V.w.sub(U.dt).toVar();
      const size = B.x, mass = B.y, area = size.mul(size);
      // the air here, and a flutter: a flake tumbles, so its drag swings about
      const air = flow(p).toVar();
      const wob = mx_noise_vec3(p.mul(0.7).add(vec3(B.w.mul(50.0), U.time.mul(1.3), 0))).mul(U.flutter);
      const rel = air.sub(v), sp = length(rel);
      const k = U.rho.mul(U.cd).mul(area).div(mass.mul(2.0));   // quadratic drag per unit speed
      // implicit in the drag (stable for the smallest flakes): v' = (v + dt (g + k |rel| air)) / (1 + dt k |rel|)
      const kd = k.mul(sp).mul(U.dt);
      v.assign(v.add(vec3(0, U.gravity.negate(), 0).mul(U.dt)).add(air.add(wob).mul(kd)).div(kd.add(1)));
      p.addAssign(v.mul(U.dt));
      // its temperature: glowing (more in a fast airflow) and cooling by its surface toward the air (and the hot gas round it)
      const ambient = heat ? max(heat(p), 0) : float(0);
      const tau = size.mul(1200.0).add(1.0);   // s: a 1 cm flake about 13 s
      T.addAssign(T.mul(U.burnRate).mul(min(sp.div(5.0), 1.0).mul(0.6).add(0.4)).mul(exp(B.z.negate().div(tau))).mul(U.dt).sub(T.sub(ambient).mul(U.dt.div(tau))));
      const gy = groundAt(p);
      If(p.y.lessThan(gy), () => {
        If(T.greaterThan(U.ignitionK), () => {
          const slot = atomicAdd(landCount.element(0), uint(1));
          If(slot.lessThan(uint(ML)), () => { land.element(int(slot)).assign(vec4(p.x, gy, p.z, T)); });
        });
        life.assign(0);
      });
      If(life.lessThanEqual(0).or(T.lessThan(80)), () => { life.assign(0); });
      P.assign(vec4(select(life.greaterThan(0), p, vec3(0, -1e4, 0)), T));
      V.assign(vec4(v, life));
      B.z.addAssign(U.dt);
    });
  })().compute(N);
  const clearLand = Fn(() => { atomicStore(landCount.element(0), uint(0)); })().compute(1);
  const countOut = instancedArray(1, 'uint');
  const copyCount = Fn(() => { countOut.element(0).assign(atomicLoad(landCount.element(0))); })().compute(1);
  let head = 0, seed = 0;
  return {
    count: N, U, buffers: { pos, vel, body },
    emit(spec) {
      let left = Math.max(0, Math.floor(spec.n ?? 1));
      while (left > 0) {
        const n = Math.min(left, BATCH, N);
        U.start.value = head; U.n.value = n; U.seed.value = (seed = (seed + 1) % 100000) + 0.5;
        U.at.value.set(...(spec.at ?? [0, 0, 0])); U.spread.value.set(...(spec.spread ?? [0, 0, 0]));
        U.v0.value.set(...(spec.velocity ?? [0, 0, 0])); U.vs.value.set(...(spec.velocitySpread ?? [0, 0, 0]));
        const sz = spec.size ?? [0.006, 0.03], life = spec.life ?? [4, 12];
        U.size0.value = sz[0]; U.size1.value = sz[1]; U.temp.value = spec.temperature ?? 900; U.life0.value = life[0]; U.life1.value = life[1];
        renderer.compute(spawnPass);
        head = (head + n) % N; left -= n;
      }
    },
    step(dt) { U.dt.value = dt; renderer.compute(update); U.time.value += dt; },
    // the hot landings since the last call (and clears them)
    async landings() {
      renderer.compute(copyCount);
      const [c, l] = await Promise.all([renderer.getArrayBufferAsync(countOut.value), renderer.getArrayBufferAsync(land.value)]);
      renderer.compute(clearLand);
      const n = Math.min(new Uint32Array(c)[0], ML), d = new Float32Array(l), out = [];
      for (let i = 0; i < n; i++) out.push({ x: d[i * 4], y: d[i * 4 + 1], z: d[i * 4 + 2], temperature: d[i * 4 + 3] });
      return out;
    },
    async readback() {
      const [p, v, b] = await Promise.all([pos, vel, body].map(async x => new Float32Array(await renderer.getArrayBufferAsync(x.value))));
      return { pos: p.slice(0, N * 4), vel: v.slice(0, N * 4), body: b.slice(0, N * 4) };
    },
  };
}
