// Moving solids in the material point method, both ways: rounded boxes (a hopper's walls, a gate sliding out, a bucket on a
// rope) that the sand, snow or mud cannot enter and that take the push of what they stop. In the grid update, every node
// inside a body (its signed distance below zero) has its velocity relative to the body's surface made to stop moving into
// it, with Coulomb friction on the sliding part (at most mu times the speed stopped); the momentum that took (node mass
// times the change) is the push on the body, added up per body with its moment about the body's centre. Over a frame the
// sums are the impulse the material gave each body: readForces() divides by the frame's time (a pile at rest in a bucket
// gives its weight, a stream landing in it its weight plus the momentum it brings).
//
// const col = createMpmColliders({ maxBodies, particleMass (kg per particle: the material's bulk density x dx^3 / 8),
//   floor: { y, friction } (the region's floor, as the default boundary had; null: none), friction (bodies' default) })
// const mpm = createMPM(renderer, { ..., boundary: col.boundary, ghostWalls: true })
// each frame: col.setBodies([{ position, quaternion, halfExtents, radius, velocity, angular, friction }]); col.clear(renderer);
//   mpm.step(dt, substeps); const f = await col.readForces(renderer, dt) -> [{ force: [N], torque: [N m] }] (about each
//   body's position)
import { If, Loop, float, int, vec3, vec4, instancedArray, uniform, atomicAdd, atomicStore, max, min, abs, length, normalize, dot, cross, round, select, sign, Fn, instanceIndex } from 'three/tsl';

const FPS = 4096;   // fixed point for the momentum sums (a frame's sum for a bucket of sand stays far below 2^31)

export function createMpmColliders(o = {}) {
  const MAXB = o.maxBodies ?? 8, mass = o.particleMass ?? 1;
  const bodies = instancedArray(MAXB * 5, 'vec4');   // centre + kind, rotation, half extents + rounding, velocity + bound, angular + friction
  const acc = instancedArray(MAXB * 8, 'int').toAtomic();
  const U = { n: uniform(0, 'int'), floorY: uniform(o.floor?.y ?? -1e9), floorMu: uniform(o.floor?.friction ?? 0.6), floorOn: uniform(o.floor ? 1 : 0) };
  const qrot = (q, v) => { const u = q.xyz, t = cross(u, v).mul(2); return v.add(t.mul(q.w)).add(cross(u, t)); };
  const qinv = q => vec4(q.xyz.negate(), q.w);
  const sdf = (b, p) => {
    const c = bodies.element(b.mul(5)), q = bodies.element(b.mul(5).add(1)), h = bodies.element(b.mul(5).add(2));
    const lp = qrot(qinv(q), p.sub(c.xyz)), d = abs(lp).sub(h.xyz);
    return length(max(d, vec3(0))).add(min(max(d.x, max(d.y, d.z)), 0)).sub(h.w);
  };
  // the outward normal: the box's own (by the face nearest, or the corner's direction when outside), turned to the world
  const normalOf = (b, p) => {
    const c = bodies.element(b.mul(5)), q = bodies.element(b.mul(5).add(1)), h = bodies.element(b.mul(5).add(2));
    const lp = qrot(qinv(q), p.sub(c.xyz)), d = abs(lp).sub(h.xyz), sx = sign(lp.x), sy = sign(lp.y), sz = sign(lp.z);
    const out = max(d, vec3(0)), inside = max(d.x, max(d.y, d.z)).lessThan(0);
    const face = vec3(0).toVar();
    If(d.x.greaterThanEqual(d.y).and(d.x.greaterThanEqual(d.z)), () => { face.assign(vec3(sx, 0, 0)); })
      .ElseIf(d.y.greaterThanEqual(d.z), () => { face.assign(vec3(0, sy, 0)); })
      .Else(() => { face.assign(vec3(0, 0, sz)); });
    const n = select(inside, face, normalize(out.mul(vec3(sx, sy, sz)).add(vec3(0, 1e-9, 0))));
    return qrot(q, n);
  };
  function boundary(X, v, cell, m) {
    // the floor: stops what moves into it, Coulomb friction on the sliding
    If(U.floorOn.greaterThan(0.5).and(X.y.lessThan(U.floorY)).and(v.y.lessThan(0)), () => {
      const vn = v.y.negate().toVar(), vt = length(v.xz).toVar();
      v.y.assign(0);
      v.xz.mulAssign(max(float(0), float(1).sub(U.floorMu.mul(vn).div(max(vt, 1e-6)))));
    });
    Loop({ start: int(0), end: U.n, type: 'int', condition: '<', name: 'bk' }, ({ bk }) => {
      const c = bodies.element(bk.mul(5)), vb4 = bodies.element(bk.mul(5).add(3)), w4 = bodies.element(bk.mul(5).add(4));
      If(length(X.sub(c.xyz)).lessThan(vb4.w), () => {
        If(sdf(bk, X).lessThan(0), () => {
          const n = normalOf(bk, X).toVar(), vb = vb4.xyz.add(cross(w4.xyz, X.sub(c.xyz))).toVar();
          const vr = v.sub(vb).toVar(), vn = dot(vr, n).toVar();
          If(vn.lessThan(0), () => {
            const vt = vr.sub(n.mul(vn)).toVar(), lt = length(vt).toVar();
            const keep = max(float(0), float(1).sub(w4.w.mul(vn.negate()).div(max(lt, 1e-6))));
            const vnew = vb.add(vt.mul(keep)).toVar();
            // the body takes the momentum the node lost (fixed point), and its moment about the body's centre
            const J = v.sub(vnew).mul(m).toVar(), T = cross(X.sub(c.xyz), J).toVar(), base = bk.mul(8);
            atomicAdd(acc.element(base), int(round(J.x.mul(FPS)))); atomicAdd(acc.element(base.add(1)), int(round(J.y.mul(FPS)))); atomicAdd(acc.element(base.add(2)), int(round(J.z.mul(FPS))));
            atomicAdd(acc.element(base.add(3)), int(round(T.x.mul(FPS)))); atomicAdd(acc.element(base.add(4)), int(round(T.y.mul(FPS)))); atomicAdd(acc.element(base.add(5)), int(round(T.z.mul(FPS))));
            v.assign(vnew);
          });
        });
      });
    });
  }
  const clearPass = Fn(() => { atomicStore(acc.element(instanceIndex), int(0)); })().compute(MAXB * 8);
  let count = 0;
  return {
    boundary, U, buffers: { bodies, acc }, maxBodies: MAXB,
    setBodies(list) {
      if (list.length > MAXB) throw new Error(`setBodies: ${list.length} bodies, at most ${MAXB}`);
      const a = bodies.value.array;
      list.forEach((b, k) => {
        const h = b.halfExtents ?? [0, 0, 0], r = b.radius ?? 0;
        a.set([...b.position, 0, ...(b.quaternion ?? [0, 0, 0, 1]), ...h, r, ...(b.velocity ?? [0, 0, 0]), Math.hypot(...h) + r + 1e-3, ...(b.angular ?? [0, 0, 0]), b.friction ?? o.friction ?? 0.4], k * 20);
      });
      bodies.value.needsUpdate = true;
      U.n.value = count = list.length;
    },
    clear(renderer) { renderer.compute(clearPass); },
    // the push on each body over the time since clear(), as an average force and torque (N, N m)
    async readForces(renderer, seconds) {
      if (!count) return [];
      const a = new Int32Array(await renderer.getArrayBufferAsync(acc.value)), k = mass / (FPS * Math.max(seconds, 1e-9));
      return Array.from({ length: count }, (_, b) => ({ force: [0, 1, 2].map(c => a[b * 8 + c] * k), torque: [3, 4, 5].map(c => a[b * 8 + c] * k) }));
    },
  };
}
