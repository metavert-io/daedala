// Moving solids in the material point method, both ways: rounded boxes (a hopper's walls, a gate sliding out, a bucket on a
// rope) that the sand, snow or mud cannot enter and that take the push of what they stop. In the grid update, every node
// inside a body (its signed distance below zero) has its velocity relative to the body's surface made to stop moving into
// it, with Coulomb friction on the sliding part (at most mu times the speed stopped); the momentum that took (node mass
// times the change) is the push on the body, added up per body with its moment about the body's centre. Over a frame the
// sums are the impulse the material gave each body: readForces() divides by the frame's time (a pile at rest in a bucket
// gives its weight, a stream landing in it its weight plus the momentum it brings).
//
// Thin walls (given the grid's cell size, dx): a plate thinner than two and a half cells holds few nodes or none, so the grid
// alone let the material through it (a bucket's walls two cells thick leaked under the weight of the sand). For such a plate
// the nodes within half a cell of either face count as at its surface on their own side (stopped from moving into it), and
// every particle is kept on the side of each body it came from: in the move (collide, called by the solver with the
// particle's old and new positions), one that would end within `margin` of a body is put back at that distance from the
// face it came through, its speed into the body stopped (Coulomb friction on the sliding part), and the momentum that took
// goes to the body as the grid's does. So a bucket or a hopper can be as thin as it is drawn (half a cell, a third), and
// still feels the weight of what it holds.
//
// const col = createMpmColliders({ maxBodies, particleMass (kg per particle: the material's bulk density x dx^3 / 8),
//   floor: { y, friction } (the region's floor, as the default boundary had; null: none), friction (bodies' default),
//   dx (the grid's cell size: thin walls held, as above; omitted: the grid's nodes alone), margin (m a particle is kept off
//   a body's surface, 0.4 dx) })
// const mpm = createMPM(renderer, { ..., boundary: col.boundary, collide: col.collide, ghostWalls: true })
// each frame: col.setBodies([{ position, quaternion, halfExtents, radius, velocity, angular, friction }]); col.clear(renderer);
//   mpm.step(dt, substeps); const f = await col.readForces(renderer, dt) -> [{ force: [N], torque: [N m] }] (about each
//   body's position)
import { If, Loop, float, int, vec3, vec4, instancedArray, uniform, atomicAdd, atomicStore, max, min, abs, length, normalize, dot, cross, floor, round, hash, select, sign, Fn, instanceIndex } from 'three/tsl';

const FPS = 4096;   // fixed point for the momentum sums (a frame's sum for a bucket of sand stays far below 2^31)

export function createMpmColliders(o = {}) {
  const MAXB = o.maxBodies ?? 8, mass = o.particleMass ?? 1;
  const bodies = instancedArray(MAXB * 5, 'vec4');   // centre + kind, rotation, half extents + rounding, velocity + bound, angular + friction
  const acc = instancedArray(MAXB * 8, 'int').toAtomic();
  const dx = o.dx ?? 0, thinWalls = dx > 0;
  const U = {
    n: uniform(0, 'int'), floorY: uniform(o.floor?.y ?? -1e9), floorMu: uniform(o.floor?.friction ?? 0.6), floorOn: uniform(o.floor ? 1 : 0),
    // (a plate thinner than this is thin; nodes within `band` of a thin plate's faces are at its surface; particles are kept `margin` off)
    thin: uniform(2.5 * dx), band: uniform(0.5 * dx), margin: uniform(o.margin ?? 0.4 * dx),
  };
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
  // a thin plate's own axis (its thinnest), as a unit vector in its frame, and the point's distance along it (signed) and
  // whether the point is within the plate's extent along the other two
  const thinAxis = (h, lp) => {
    const ax = h.x.lessThanEqual(h.y).and(h.x.lessThanEqual(h.z)), ay = ax.not().and(h.y.lessThanEqual(h.z));
    const e = select(ax, vec3(1, 0, 0), select(ay, vec3(0, 1, 0), vec3(0, 0, 1)));
    const along = dot(lp, e), half = dot(h.xyz, e), ex = abs(lp).sub(h.xyz), lat = ex.sub(e.mul(ex.add(1e3)));   // (the other two axes' excess past the box; its own left out)
    return { e, along, half, within: max(lat.x, max(lat.y, lat.z)).lessThan(h.w) };
  };
  // the body's velocity at a world point
  const velAt = (bk, X) => { const c = bodies.element(bk.mul(5)), vb4 = bodies.element(bk.mul(5).add(3)), w4 = bodies.element(bk.mul(5).add(4)); return vb4.xyz.add(cross(w4.xyz, X.sub(c.xyz))); };
  // the push on body bk: momentum J (particle-mass units) taken at X, and its moment about the body's centre
  // (rounded to the fixed point by a dither, not to the nearest: a grain resting on a plate gives the same few units each
  // substep, and rounded the same way every time they would not add up to its weight)
  const push = (bk, X, J) => {
    // (without dx, as before: to the nearest, so scenes that do not ask for thin walls come out exactly as they did)
    const c = bodies.element(bk.mul(5)), T = cross(X.sub(c.xyz), J).toVar(), base = bk.mul(8), d = thinWalls ? hash(instanceIndex.add(bk.mul(7919))) : null;
    const q = x => int(d ? floor(x.mul(FPS).add(d)) : round(x.mul(FPS)));
    atomicAdd(acc.element(base), q(J.x)); atomicAdd(acc.element(base.add(1)), q(J.y)); atomicAdd(acc.element(base.add(2)), q(J.z));
    atomicAdd(acc.element(base.add(3)), q(T.x)); atomicAdd(acc.element(base.add(4)), q(T.y)); atomicAdd(acc.element(base.add(5)), q(T.z));
  };
  function boundary(X, v, cell, m) {
    // the floor: stops what moves into it, Coulomb friction on the sliding
    If(U.floorOn.greaterThan(0.5).and(X.y.lessThan(U.floorY)).and(v.y.lessThan(0)), () => {
      const vn = v.y.negate().toVar(), vt = length(v.xz).toVar();
      v.y.assign(0);
      v.xz.mulAssign(max(float(0), float(1).sub(U.floorMu.mul(vn).div(max(vt, 1e-6)))));
    });
    Loop({ start: int(0), end: U.n, type: 'int', condition: '<', name: 'bk' }, ({ bk }) => {
      const c = bodies.element(bk.mul(5)), q = bodies.element(bk.mul(5).add(1)), h = bodies.element(bk.mul(5).add(2)), vb4 = bodies.element(bk.mul(5).add(3)), w4 = bodies.element(bk.mul(5).add(4));
      If(length(X.sub(c.xyz)).lessThan(vb4.w.add(U.band)), () => {
        // inside the body; or, for a thin plate, within half a cell of either face (and over the plate): at its surface on the
        // node's own side
        const lp = qrot(qinv(q), X.sub(c.xyz)), T = thinAxis(h, lp);
        // (thin: under two and a half cells through, and a plate: its next axis at least twice as wide; rods and small balls are
        // left to their nodes and the particles' collisions)
        const mid = h.x.add(h.y).add(h.z).sub(min(h.x, min(h.y, h.z))).sub(max(h.x, max(h.y, h.z)));
        const thin = T.half.add(h.w).mul(2).lessThan(U.thin).and(mid.add(h.w).greaterThan(T.half.add(h.w).mul(2)));
        const atThin = thin.and(T.within).and(abs(T.along).lessThan(T.half.add(h.w).add(U.band)));
        If(atThin.or(sdf(bk, X).lessThan(0)), () => {
          const n = select(atThin, qrot(q, T.e.mul(select(T.along.greaterThanEqual(0), float(1), float(-1)))), normalOf(bk, X)).toVar(), vb = vb4.xyz.add(cross(w4.xyz, X.sub(c.xyz))).toVar();
          const vr = v.sub(vb).toVar(), vn = dot(vr, n).toVar();
          If(vn.lessThan(0), () => {
            const vt = vr.sub(n.mul(vn)).toVar(), lt = length(vt).toVar();
            const keep = max(float(0), float(1).sub(w4.w.mul(vn.negate()).div(max(lt, 1e-6))));
            const vnew = vb.add(vt.mul(keep)).toVar();
            // the body takes the momentum the node lost (fixed point), and its moment about the body's centre
            push(bk, X, v.sub(vnew).mul(m));
            v.assign(vnew);
          });
        });
      });
    });
  }
  // A particle's move from P0 to X (variables X and v, changed in place): kept `margin` off every body, on the side it came
  // from. The face it is put back on is the one its old position faced (the axis it stood furthest past the box along), so a
  // grain cannot cross a plate however thin, nor be pushed out through the far side of one; a grain already inside (a body
  // moved onto it) leaves by the nearest face.
  function collide(P0, X, v) {
    if (!thinWalls) return;
    Loop({ start: int(0), end: U.n, type: 'int', condition: '<', name: 'pk' }, ({ pk }) => {
      const c = bodies.element(pk.mul(5)), q = bodies.element(pk.mul(5).add(1)), h = bodies.element(pk.mul(5).add(2)), vb4 = bodies.element(pk.mul(5).add(3)), w4 = bodies.element(pk.mul(5).add(4));
      If(length(X.sub(c.xyz)).lessThan(vb4.w.add(U.margin)), () => {
        const lp1 = qrot(qinv(q), X.sub(c.xyz)).toVar();
        const d1 = abs(lp1).sub(h.xyz), sd1 = length(max(d1, vec3(0))).add(min(max(d1.x, max(d1.y, d1.z)), 0)).sub(h.w);
        If(sd1.lessThan(U.margin), () => {
          const lp0 = qrot(qinv(q), P0.sub(c.xyz)), d0 = abs(lp0).sub(h.xyz), was = max(d0.x, max(d0.y, d0.z)).greaterThan(h.w.mul(-1).add(1e-6));
          // the axis to leave by: where the old position stood furthest out (or, from inside, the new one is nearest a face)
          const d = select(was, d0, d1), lpS = select(was, lp0, lp1);
          const ax = d.x.greaterThanEqual(d.y).and(d.x.greaterThanEqual(d.z)), ay = ax.not().and(d.y.greaterThanEqual(d.z));
          const e = select(ax, vec3(1, 0, 0), select(ay, vec3(0, 1, 0), vec3(0, 0, 1))), side = select(dot(lpS, e).greaterThanEqual(0), float(1), float(-1));
          const out = dot(h.xyz, e).add(h.w).add(U.margin), now = dot(lp1, e).mul(side);
          If(now.lessThan(out), () => {
            lp1.addAssign(e.mul(side.mul(out.sub(now))));
            X.assign(c.xyz.add(qrot(q, lp1)));
            const n = qrot(q, e.mul(side)).toVar(), vb = velAt(pk, X).toVar(), vr = v.sub(vb).toVar(), vn = dot(vr, n).toVar();
            If(vn.lessThan(0), () => {
              const vt = vr.sub(n.mul(vn)).toVar(), lt = length(vt).toVar();
              const vnew = vb.add(vt.mul(max(float(0), float(1).sub(w4.w.mul(vn.negate()).div(max(lt, 1e-6)))))).toVar();
              push(pk, X, v.sub(vnew));   // (a particle's mass is one: readForces scales by particleMass)
              v.assign(vnew);
            });
          });
        });
      });
    });
  }
  const clearPass = Fn(() => { atomicStore(acc.element(instanceIndex), int(0)); })().compute(MAXB * 8);
  let count = 0;
  return {
    boundary, collide: thinWalls ? collide : null, U, buffers: { bodies, acc }, maxBodies: MAXB,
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
