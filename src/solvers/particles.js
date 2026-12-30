// Particles on the GPU: spray, splashes, drips, sparks, debris. A fixed pool of particles, each with a position, a velocity,
// an age and a life; emitters fill the pool round-robin (the oldest slots are reused first); every step integrates gravity,
// air drag toward the wind (a constant, or any TSL function of position and time, such as a smoke solver's air), and stops
// them at the ground (a height field, or a TSL function of x and z): they die there, bounce or slide. Written in three.js TSL,
// so it runs headless in Daedala's particles op and live in a web page.
//
// Two more ways to move (mode): 'bubble': gas rising through water at the speed its size gives it (Stokes for the smallest,
// about 24 cm/s for a few millimetres, Davies and Taylor's spherical caps beyond), swelling as the pressure falls (Boyle),
// zigzagging and spiralling once a millimetre or more, merging when two meet (their gas added), carried by the water's flow,
// and popping at the surface (counted, with where); 'tracer': specks carried by a flow field (midpoint steps), sinking slowly
// and jittering (marine snow, silt, plankton).
//
// createParticles(renderer, { count, gravity, drag, bounce (share of the speed kept off the ground), friction (share of the
// sliding speed kept per bounce), onGround: 'die' | 'bounce' | 'slide', ground: { height: Float32Array, nx, nz, dx, origin }
// or groundNode: Fn(p) -> height, wind: [x, y, z] or windNode: Fn(p, t) -> vec3, batch (most particles one emit call adds),
// mode: 'ballistic' | 'bubble' | 'tracer', flowNode: (p, t) -> vec3 (the water's flow), level: (xz) -> TSL water level (bubbles
// pop there), sink (tracers: m/s down), jitter (tracers: m/s of random drift), merge (bubbles), mergeCell (m) })
// -> { emit(spec), step(dt), readback(), readPops(), buffers: { pos, vel, size }, U, count }
// bubbleRise(r) (TSL) and bubbleRiseJS(r): the bubble mode's rise speed (m/s) for a radius (m), for callers that move
// bubbles with forces of their own.
// emit({ at: [x, y, z], spread: [x, y, z] (half sizes of a box around at), velocity: [x, y, z], velocitySpread: [x, y, z],
// life: [min, max] (s), kind, n, onGround: true (drop each new particle onto the ground at its x, z first), size: [min, max]
// (radius, m; a bubble's at the surface's pressure) })
// Optional, per particle: forceNode(p, v, kind) -> vec4(extra acceleration xyz, drag toward the wind) in place of the one drag,
// kindNode(p, v, kind) -> its kind now, and collideNode(p, v, kind) (keeps them out of walls and solids, or slows them in a
// tree's crown: it may assign to p and v; moved below the ground, a particle dies there)
// (all TSL); the whitewater of daedala/solvers/liquid uses them.
// emitter(fn, { tries, life: [min, max], kind }) -> run(): an emitter decided on the GPU, for spray where a simulation says
// so (water hitting rock, a splash where something lands). Each run makes `tries` tries; fn(k, rand) builds, in TSL, try k's
// { chance (0..1), at: vec3, velocity: vec3, kind?, extra?: vec4 } (rand(j) is a fresh number in [0, 1) for each j); a try
// that comes up takes the next slot of the pool (round robin, counted on the GPU), so only the particles made use slots.
//
// Solid shapes, landing in water, and the particles' own data (2026-12-12, from a garden waterfall's page code):
// sdf: { distance(p), normal(p) } (TSL, world points; createSdf(...).tsl from daedala/solvers/sdf, or any lookup of your own,
//   e.g. a baked texture in a turned frame): particles never stay inside it past `skin` (m, default 0.008): they are put back
//   on the skin and lose the speed they had into it. A fresh particle (younger than `settle` s) only slides. Otherwise a
//   strike faster than burst.speed (m/s into the surface) bursts into spray with burst.chance (a number or (p, hit) => TSL):
//   it keeps burst.keep of its sliding speed, is thrown back out along the normal at burst.throw [lo, hi] of the strike's
//   speed, scattered by burst.scatter of it, and takes kind burst.kind. A strike faster than cling.speed that does not burst
//   clings: it runs on along the surface (turned by cling.turn(p) radians about the normal, its speed times cling.vary(p)
//   and less cling.loss per m/s of the strike, at most 60 %) and takes kind cling.kind, which is held to the surface by
//   cling.adhesion (m/s^2, within three skins) and slowed by cling.drag (per second): water running down a stone, round
//   an overhang. Gentler touches slide. onSurface(p, n, hit, kind) (TSL statements) runs at every touch (wet the stone).
// landing: { level: p => TSL (the water's level at p; below -1e8 none), onLand: (p, v, kind) => TSL statements (count it
//   into ripples: ripples.hit), splash: { chance: 0.12 (per m/s), max: 0.55, up: [0.6, 2.2] (m/s), out: 0.75, kind: 1 } }:
//   particles that reach the water die there, or splash back up as spray.
// keep: p => TSL bool: particles outside it die (a box round a waterfall). onStep(p, v, kind, age, extra): TSL statements
//   for every living particle each step (wet the air it passes, count it). extra: true gives every particle a vec4 of the
//   caller's own (buffers.extra), set by emit({ extra }) or an emitter's extra, passed to forceNode(p, v, kind, age, extra),
//   kindNode and onStep. With sdf, buffers.struck keeps each particle's hardest strike (m/s): white water, sounds.
// readStats() -> { emitted, landed, left, expired, burst, splashed, struck } counted on the GPU since the start (with sdf,
//   landing or keep, or stats: true). A compute pass may bind eight storage buffers: the update binds pos, vel, kind, then
//   struck (with sdf), extra, the counts, and whatever your callbacks read (an sdf from a texture, or a level from one, costs
//   none: prefer textures for lookups, buffers for atomics).
import { Fn, If, float, int, uint, vec3, vec4, instancedArray, instanceIndex, uniform, hash, clamp, floor, mix, max, min, select, atomicAdd, atomicMax, atomicStore, atomicLoad, sin, cos, smoothstep, length, dot, cross, exp } from 'three/tsl';
import * as THREE from 'three/webgpu';

/** A bubble's rise through still water (m/s) for its radius r (m, TSL): Stokes while it is tiny, about 24 cm/s for a few
 *  millimetres, then spherical caps (the bubble mode's own law, for callers moving bubbles with forces of their own). */
export const bubbleRise = r => select(r.lessThan(0.003), min(r.mul(r).mul(9.81 * 1000 * 2 / 9 / 1.0e-3), 0.24), max(r.mul(2 * 9.81).sqrt().mul(0.711), 0.24));
/** The same in plain JS. */
export const bubbleRiseJS = r => (r < 0.003 ? Math.min(r * r * 9.81 * 1000 * 2 / 9 / 1.0e-3, 0.24) : Math.max(Math.sqrt(r * 2 * 9.81) * 0.711, 0.24));

export function createParticles(renderer, o) {
  const N = o.count, BATCH = o.batch ?? 4096;
  const parked = new Float32Array(N * 4); for (let i = 0; i < N; i++) { parked[i * 4 + 1] = -1e4; }
  const pos = instancedArray(parked, 'vec4'), vel = instancedArray(new Float32Array(N * 4), 'vec4');   // pos.w: age; vel.w: life (<= 0: dead)
  const kinds = instancedArray(new Float32Array(N), 'float'), size = instancedArray(new Float32Array(N), 'float');
  const struck = o.sdf ? instancedArray(new Float32Array(N), 'float') : null, extra = o.extra ? instancedArray(new Float32Array(N * 4), 'vec4') : null;
  // what became of them (emitted, landed, left, expired, burst, splashed, struck), counted on the GPU: one more storage buffer
  // in every pass (a pass may bind eight: pos, vel, kind, struck, extra, the counts and two of the caller's), so only on request
  // or with sdf, landing or keep
  const counting = o.stats ?? !!(o.sdf || o.landing || o.keep);
  const stats = instancedArray(new Uint32Array(8), 'uint').toAtomic(), stat = k => { if (counting) atomicAdd(stats.element(k), uint(1)); };
  const pmode = { ballistic: 0, bubble: 1, tracer: 2 }[o.mode ?? 'ballistic'] ?? 0, flowAt = o.flowNode ?? (() => vec3(0)), levelAt = o.level ?? (() => float(1e9));
  const U = {
    dt: uniform(1 / 60), time: uniform(0), gravity: uniform(o.gravity ?? 9.81), drag: uniform(o.drag ?? 0), bounce: uniform(o.bounce ?? 0.3), friction: uniform(o.friction ?? 0.6),
    wind: uniform(new THREE.Vector3(...(o.wind ?? [0, 0, 0]))),
    // the batch being emitted
    start: uniform(0, 'int'), n: uniform(0, 'int'), seed: uniform(0), at: uniform(new THREE.Vector3()), spread: uniform(new THREE.Vector3()), v0: uniform(new THREE.Vector3()), vs: uniform(new THREE.Vector3()),
    life0: uniform(1), life1: uniform(1), kind: uniform(0), snap: uniform(0), size0: uniform(0.001), size1: uniform(0.001),
    sink: uniform(o.sink ?? 0), jitter: uniform(o.jitter ?? 0), pressure: uniform(101325), rho: uniform(1025),
    step: uniform(0, 'uint'), extra: uniform(new THREE.Vector4()), skin: uniform(o.skin ?? 0.008),
  };
  const mode = { die: 0, bounce: 1, slide: 2 }[o.onGround ?? 'die'] ?? 0;
  // the ground under a point: a height field (bilinear between cell centres), a function, or none (far below)
  let groundAt = () => float(-1e9);
  if (o.groundNode) groundAt = o.groundNode;
  else if (o.ground) {
    const g = o.ground, hb = instancedArray(Float32Array.from(g.height), 'float').toReadOnly();
    groundAt = p => {
      const qx = p.x.sub(g.origin[0]).div(g.dx).sub(0.5), qz = p.z.sub(g.origin[2]).div(g.dx).sub(0.5), fx = floor(qx), fz = floor(qz), tx = qx.sub(fx), tz = qz.sub(fz);
      const at = (a, b) => hb.element(clamp(int(fz).add(b), 0, g.nz - 1).mul(g.nx).add(clamp(int(fx).add(a), 0, g.nx - 1)));
      return mix(mix(at(0, 0), at(1, 0), tx), mix(at(0, 1), at(1, 1), tx), tz);
    };
  }
  const windAt = o.windNode ?? (() => U.wind);
  const rnd = (i, k) => hash(float(i).mul(1.618).add(U.seed.mul(97.13)).add(k * 13.37));
  const spawn = Fn(() => {
    If(int(instanceIndex).lessThan(U.n), () => {
      const i = U.start.add(int(instanceIndex)).mod(N), e = rnd(instanceIndex, 1).mul(2).sub(1), f = rnd(instanceIndex, 2).mul(2).sub(1), h = rnd(instanceIndex, 3).mul(2).sub(1);
      const p = vec3(U.at.x.add(e.mul(U.spread.x)), U.at.y.add(f.mul(U.spread.y)), U.at.z.add(h.mul(U.spread.z))).toVar();
      If(U.snap.greaterThan(0.5), () => { p.y.assign(groundAt(p).add(0.005)); });
      const v = vec3(U.v0.x.add(rnd(instanceIndex, 4).mul(2).sub(1).mul(U.vs.x)), U.v0.y.add(rnd(instanceIndex, 5).mul(2).sub(1).mul(U.vs.y)), U.v0.z.add(rnd(instanceIndex, 6).mul(2).sub(1).mul(U.vs.z)));
      pos.element(i).assign(vec4(p, 0));
      vel.element(i).assign(vec4(v, mix(U.life0, U.life1, rnd(instanceIndex, 7))));
      kinds.element(i).assign(U.kind);
      size.element(i).assign(mix(U.size0, U.size1, rnd(instanceIndex, 8)));
      if (struck) struck.element(i).assign(0);
      if (extra) extra.element(i).assign(U.extra);
      stat(0);
    });
  });
  const spawnPass = spawn().compute(BATCH);
  // a bubble's rise (m/s) for its radius: Stokes while it is tiny, about 24 cm/s for a few millimetres, then spherical caps
  const riseOf = bubbleRise;
  // the pressure's swelling: radius at depth d from the radius it would have at the surface
  const swollen = (rs, d) => rs.mul(U.pressure.div(U.pressure.add(U.rho.mul(9.81).mul(max(d, 0)))).pow(1 / 3));
  const pops = instancedArray(1, 'uint').toAtomic(), popAt = instancedArray(1024, 'vec4');
  const bubbles = Fn(() => {
    const P = pos.element(instanceIndex), V = vel.element(instanceIndex);
    If(V.w.greaterThan(0), () => {
      const p = P.xyz.toVar(), lv = levelAt(p.xz), rs = size.element(instanceIndex), r = swollen(rs, lv.sub(p.y)), w = riseOf(r);
      // zigzag and spiral once a millimetre or more: a sideways swing at a few hertz, its own phase
      const ph = hash(float(instanceIndex).mul(0.37)).mul(6.28), om = float(30).mul(min(r.mul(400), 1)), wob = smoothstep(0.0006, 0.002, r).mul(w).mul(0.45);
      const side = vec3(sin(U.time.mul(om).add(ph)), 0, sin(U.time.mul(om).add(ph).add(1.3))).mul(wob);
      const v = flowAt(p, U.time).add(vec3(0, w, 0)).add(side);
      p.addAssign(v.mul(U.dt));
      const age = P.w.add(U.dt), life = V.w.toVar();
      // at the surface it pops: counted, and where (a ring of the last 1024 pops)
      If(p.y.greaterThan(lv.sub(r)), () => { life.assign(0); const k = atomicAdd(pops.element(0), uint(1)); popAt.element(int(k.mod(uint(1024)))).assign(vec4(p.x, lv, p.z, rs)); });
      If(age.greaterThan(V.w), () => { life.assign(0); });
      P.assign(vec4(select(life.greaterThan(0), p, vec3(0, -1e4, 0)), age));
      V.assign(vec4(v, life));
    });
  })().compute(N);
  const tracers = Fn(() => {
    const P = pos.element(instanceIndex), V = vel.element(instanceIndex);
    If(V.w.greaterThan(0), () => {
      const p = P.xyz.toVar();
      // a midpoint step through the flow, sinking, jittering
      const v1 = flowAt(p, U.time), mid = p.add(v1.mul(U.dt.mul(0.5))), v2 = flowAt(mid, U.time.add(U.dt.mul(0.5)));
      const j = vec3(hash(float(instanceIndex).add(U.time.mul(13.1))).sub(0.5), hash(float(instanceIndex).add(U.time.mul(7.7)).add(3.3)).sub(0.5), hash(float(instanceIndex).add(U.time.mul(5.3)).add(9.1)).sub(0.5)).mul(U.jitter.mul(2));
      const v = v2.add(vec3(0, U.sink.negate(), 0)).add(j);
      p.addAssign(v.mul(U.dt));
      const age = P.w.add(U.dt), life = V.w.toVar();
      If(age.greaterThan(life), () => { life.assign(0); });
      If(p.y.lessThan(groundAt(p)), () => { life.assign(0); });
      P.assign(vec4(select(life.greaterThan(0), p, vec3(0, -1e4, 0)), age));
      V.assign(vec4(v, life));
    });
  })().compute(N);
  // merging: each bubble claims its cell of a hash (the highest index wins); a bubble finding another in its cell within
  // touching distance gives it its gas (added in fixed point) and is gone; then the gas given is taken up (r^3 adds)
  const H = 65536, owner = instancedArray(H, 'uint').toAtomic(), gas = instancedArray(N, 'uint').toAtomic(), cell = o.mergeCell ?? 0.02, VOL = 1e12;
  const hashOf = p => { const c = floor(p.div(cell)), u = uint(int(c.x).add(1 << 20)), v = uint(int(c.y).add(1 << 20)), w = uint(int(c.z).add(1 << 20)); return u.mul(uint(0x8da6b343)).bitXor(v.mul(uint(0xd8163841))).bitXor(w.mul(uint(0xcb1ab31f))).bitAnd(uint(H - 1)); };
  const clearOwners = Fn(() => { atomicStore(owner.element(instanceIndex), uint(0)); })().compute(H);
  const claim = Fn(() => { If(vel.element(instanceIndex).w.greaterThan(0), () => { atomicMax(owner.element(hashOf(pos.element(instanceIndex).xyz)), uint(instanceIndex).add(1)); }); })().compute(N);
  const give = Fn(() => {
    const V = vel.element(instanceIndex), p = pos.element(instanceIndex).xyz, me = uint(instanceIndex).add(1);
    If(V.w.greaterThan(0), () => {
      const o2 = uint(0).toVar(); o2.assign(atomicLoad(owner.element(hashOf(p))));
      If(o2.greaterThan(0).and(o2.notEqual(me)), () => {
        const j = int(o2.sub(1)), q = pos.element(j).xyz, ri = size.element(instanceIndex), rj = size.element(j), lv = levelAt(p.xz);
        If(length(p.sub(q)).lessThan(swollen(ri, lv.sub(p.y)).add(swollen(rj, lv.sub(q.y)))), () => {
          atomicAdd(gas.element(j), uint(ri.mul(ri).mul(ri).mul(VOL).add(0.5)));
          V.w.assign(0); pos.element(instanceIndex).assign(vec4(0, -1e4, 0, 0));
        });
      });
    });
  })().compute(N);
  const takeUp = Fn(() => {
    const g = uint(0).toVar(); g.assign(atomicLoad(gas.element(instanceIndex)));
    If(g.greaterThan(0), () => { const r = size.element(instanceIndex); size.element(instanceIndex).assign(r.mul(r).mul(r).add(float(g).div(VOL)).pow(1 / 3)); atomicStore(gas.element(instanceIndex), uint(0)); });
  })().compute(N);
  const mergePasses = o.merge ? [clearOwners, claim, give, takeUp] : [];

  // a fresh random number per particle, step and use (k)
  const rs = k => hash(uint(instanceIndex).mul(uint(9781)).add(U.step.mul(uint(6151))).add(uint(k * 7919 + 1)));
  const B = o.burst ?? null, C = o.cling ?? null, SETTLE = o.settle ?? 0;
  const needKind = !!(o.forceNode || o.kindNode || o.sdf || o.landing || o.onStep);
  const update = Fn(() => {
    const P = pos.element(instanceIndex), V = vel.element(instanceIndex);
    If(V.w.greaterThan(0), () => {
      const p = P.xyz.toVar(), v = V.xyz.toVar();
      const kind = needKind ? kinds.element(instanceIndex).toVar() : null, ex = extra ? extra.element(instanceIndex) : null;
      const age = P.w.add(U.dt).toVar(), life = V.w.toVar();
      // gravity, and drag toward the air's velocity; moved by the mean of the old and new velocity (exact for a constant
      // acceleration, so a free fall lands where the formula says)
      const v0 = v.toVar();
      if (o.forceNode) {
        // per-particle forces (o.forceNode(p, v, kind, age, extra) -> vec4(extra acceleration, drag)): another solver's water
        // carrying foam and bubbles; kinds that change as they go (o.kindNode(p, v, kind) -> kind)
        const f = o.forceNode(p, v, kind, age, ex).toVar();
        v.addAssign(vec3(0, U.gravity.negate(), 0).add(f.xyz).add(windAt(p, U.time).sub(v).mul(f.w)).mul(U.dt));
      } else v.addAssign(vec3(0, U.gravity.negate(), 0).add(windAt(p, U.time).sub(v).mul(U.drag)).mul(U.dt));
      p.addAssign(v0.add(v).mul(U.dt.mul(0.5)));
      if (o.collideNode) o.collideNode(p, v, kinds.element(instanceIndex));   // (walls and solids of the caller's, by kind: it may move p and change v)
      if (o.sdf) {
        // ---- solid shapes: back onto the skin; burst, cling or slide
        const S = o.sdf, d = S.distance(p).toVar();
        If(d.lessThan(U.skin.mul(3)), () => {
          const n = S.normal(p).toVar();
          If(d.lessThan(U.skin), () => {
            const vn = dot(v, n).toVar();
            p.addAssign(n.mul(U.skin.sub(d)));
            if (o.onSurface) o.onSurface(p, n, max(vn.negate(), 0), kind);
            If(vn.lessThan(0.0), () => {
              const hit = vn.negate().toVar(), tang = v.sub(n.mul(vn)).toVar(), was = struck.element(instanceIndex).toVar();
              struck.element(instanceIndex).assign(max(was, hit));
              const strike = hit.greaterThan(C ? C.speed ?? 0.4 : 1e9);
              If(age.lessThan(SETTLE), () => { v.assign(tang); }).Else(() => {
                if (C) If(strike.and(kind.notEqual(C.kind ?? 2)).and(B ? kind.notEqual(B.kind ?? 1) : strike), () => { stat(6); });
                const burst = () => {
                  const th = B.throw ?? [0.06, 0.34];
                  v.assign(tang.mul(B.keep ?? 0.55).add(n.mul(hit.mul(mix(th[0], th[1], rs(12).mul(rs(16)))))).add(vec3(rs(13), rs(14), rs(15)).sub(0.5).mul(hit.mul(B.scatter ?? 0.3))));
                  kind.assign(B.kind ?? 1); stat(4);
                };
                const cling = () => {
                  // it stays on the surface and runs off along it, turned a little, slowed by the strike
                  const a = C.turn ? C.turn(p) : float(0), turned = tang.mul(cos(a)).add(cross(n, tang).mul(sin(a)));
                  v.assign(turned.mul(float(1).sub(clamp(hit.mul(C.loss ?? 0.22), 0.0, 0.6))).mul(C.vary ? C.vary(p) : float(1)));
                  if (C.kind !== undefined) kind.assign(C.kind);
                };
                const slide = () => { v.assign(tang); };
                if (B) {
                  const chance = typeof B.chance === 'function' ? B.chance(p, hit) : float(B.chance ?? 0.4);
                  const bursts = kind.notEqual(B.kind ?? 1).and(hit.greaterThan(B.speed ?? 0.9)).and(rs(11).lessThan(chance));
                  if (C) If(bursts, burst).ElseIf(strike, cling).Else(slide); else If(bursts, burst).Else(slide);
                } else if (C) If(strike, cling).Else(slide);
                else slide();
              });
            });
          });
          if (C && C.kind !== undefined) If(kind.equal(C.kind), () => { v.subAssign(n.mul(float(C.adhesion ?? 0).mul(U.dt))); });     // held to the surface
        });
        if (C && C.kind !== undefined && C.drag) If(kind.equal(C.kind), () => { v.mulAssign(exp(U.dt.mul(-C.drag))); });
      }
      if (o.landing) {
        // ---- into the water: counted where it lands, and gone (or thrown back up as spray)
        const L = o.landing, lvl = L.level(p).toVar();
        If(lvl.greaterThan(-1e8).and(p.y.lessThan(lvl)), () => {
          if (L.onLand) L.onLand(p, v, kind);
          const sp = L.splash, speed = length(v);
          if (sp) {
            const up = sp.up ?? [0.6, 2.2];
            If(kind.notEqual(sp.kind ?? 1).and(rs(21).lessThan(clamp(speed.mul(sp.chance ?? 0.12), 0.0, sp.max ?? 0.55))), () => {
              const ang = rs(22).mul(6.2832), out = rs(23).mul(sp.out ?? 0.75);
              v.assign(vec3(cos(ang).mul(out), mix(up[0], up[1], rs(24).mul(rs(25))).mul(clamp(speed.div(4.0), 0.3, 1.0)), sin(ang).mul(out)));
              p.y.assign(lvl.add(0.004)); kind.assign(sp.kind ?? 1); stat(5);
            }).Else(() => { life.assign(0); stat(1); });
          } else { life.assign(0); stat(1); }
        });
      }
      if (o.keep) If(life.greaterThan(0).and(o.keep(p).not()), () => { life.assign(0); stat(2); });
      if (o.onStep) If(life.greaterThan(0), () => { o.onStep(p, v, kind, age, ex); });
      const gy = groundAt(p);
      If(p.y.lessThan(gy), () => {
        if (mode === 0) life.assign(0);
        else {
          p.y.assign(gy);
          v.y.assign(mode === 1 ? max(v.y.negate().mul(U.bounce), 0) : 0);
          v.x.mulAssign(U.friction); v.z.mulAssign(U.friction);
        }
      });
      If(life.greaterThan(0).and(age.greaterThan(life)), () => { life.assign(0); stat(3); });
      if (o.kindNode) kind.assign(o.kindNode(p, v, kind, age, ex));   // its kind where it is now
      if (needKind) kinds.element(instanceIndex).assign(kind);
      P.assign(vec4(select(life.greaterThan(0), p, vec3(0, -1e4, 0)), age));
      V.assign(vec4(v, life));
    });
  })().compute(N);

  let head = 0, seed = 0;
  const next = instancedArray(1, 'uint').toAtomic();   // the emitters' round robin, on the GPU
  function emitter(fn, { tries = 1024, life = [1, 2], kind = 0 } = {}) {
    const S = { seed: uniform(0), run: uniform(0, 'uint'), life0: uniform(life[0]), life1: uniform(life[1]) };
    // (in integers: three's hash takes a uint, so a float seed would be cut to whole numbers and neighbouring tries share draws)
    const rand = j => hash(uint(instanceIndex).mul(uint(9781)).add(S.run.mul(uint(1000003))).add(uint(j * 7919 + 101)));
    const pass = Fn(() => {
      const e = fn(int(instanceIndex), rand);
      If(rand(0).lessThan(e.chance), () => {
        const i = int(atomicAdd(next.element(0), uint(1)).mod(uint(N)));
        pos.element(i).assign(vec4(e.at, 0));
        vel.element(i).assign(vec4(e.velocity, mix(S.life0, S.life1, rand(1))));
        kinds.element(i).assign(e.kind !== undefined ? float(e.kind) : float(kind));
        if (struck) struck.element(i).assign(0);
        if (extra) extra.element(i).assign(e.extra ?? vec4(0));
        stat(0);
      });
    })().compute(tries);
    let runs = 0;
    return Object.assign(() => { S.seed.value = (runs = (runs + 1) % 100003) + 0.5; S.run.value = runs; renderer.compute(pass); }, { U: S, runState: { get: () => ({ runs }), set(v) { runs = v.runs; } } });
  }
  return {
    emitter,
    runState: { get: () => ({ head, seed }), set(v) { head = v.head; seed = v.seed; } },   // (for daedala/solvers/run-state)
    count: N, U, buffers: { pos, vel, kind: kinds, size, struck, extra, stats },
    // adds up to `batch` particles (more are split into several calls), reusing the oldest slots
    emit(spec) {
      let left = Math.max(0, Math.floor(spec.n ?? 1));
      while (left > 0) {
        const n = Math.min(left, BATCH, N);
        U.start.value = head; U.n.value = n; U.seed.value = (seed = (seed + 1) % 100000) + (spec.seed ?? 0) * 0.001;
        U.at.value.set(...(spec.at ?? [0, 0, 0])); U.spread.value.set(...(spec.spread ?? [0, 0, 0]));
        U.v0.value.set(...(spec.velocity ?? [0, 0, 0])); U.vs.value.set(...(spec.velocitySpread ?? [0, 0, 0]));
        const life = spec.life ?? [1, 1]; U.life0.value = life[0]; U.life1.value = life[1]; U.kind.value = spec.kind ?? 0; U.snap.value = spec.onGround ? 1 : 0;
        const sz = spec.size ?? [0.001, 0.001]; U.size0.value = sz[0]; U.size1.value = sz[1];
        if (extra) U.extra.value.set(...(spec.extra ?? [0, 0, 0, 0]));
        renderer.compute(spawnPass);
        head = (head + n) % N; left -= n;
      }
    },
    step(dt) { U.dt.value = dt; U.step.value = (U.step.value + 1) >>> 0; renderer.compute(pmode === 1 ? [...mergePasses, bubbles] : pmode === 2 ? tracers : update); U.time.value += dt; },
    // what has become of the particles since the start, counted on the GPU
    async readStats() { let a; try { a = counting ? new Uint32Array(await renderer.getArrayBufferAsync(stats.value)) : new Uint32Array(8); } catch { a = new Uint32Array(8); }
      return { emitted: a[0], landed: a[1], left: a[2], expired: a[3], burst: a[4], splashed: a[5], struck: a[6] }; },
    // pops at the surface so far, and the last ones (x, level, z, radius at the surface)
    async readPops() { if (pmode !== 1) return { count: 0, at: new Float32Array(0) }; const n = new Uint32Array(await renderer.getArrayBufferAsync(pops.value))[0], at = new Float32Array(await renderer.getArrayBufferAsync(popAt.value)); return { count: n, at: at.slice(0, Math.min(n, 1024) * 4) }; },
    async readback() {
      // (a buffer no pass has touched yet has nothing on the GPU to read: zeros)
      const get = async b => { try { return new Float32Array(await renderer.getArrayBufferAsync(b.value)); } catch { return new Float32Array(N * 4); } };
      const [p, v, k, z] = await Promise.all([pos, vel, kinds, size].map(get));
      const out = { pos: p.slice(0, N * 4), vel: v.slice(0, N * 4), kind: k.slice(0, N), size: z.slice(0, N) };
      if (struck) out.struck = (await get(struck)).slice(0, N);
      if (extra) out.extra = (await get(extra)).slice(0, N * 4);
      return out;
    },
  };
}
