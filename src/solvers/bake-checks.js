// A rigid bake's self-checks: what its own numbers must say whatever the scene, so a run that broke its physics says so
// instead of looking right. Measured as the world steps (createBakeChecks), reported at the end:
//
//   energy: the steps never make energy. Each step's change of the bodies' energy (1/2 m v^2 + 1/2 w.I.w + m g s h, s a
//     body's gravity scale, the bodies that are dynamic), less what is known to go in during it (the position pass's lift, inject()), summed over
//     the run: its most, maxExcessJ, is under `energy` (0.01: chosen) of the most energy the bodies had, scaleJ (a body
//     pulled up by its gravity, gravity scale below 0, counting its m g s h by its size: below zero, and the more so the
//     higher it is, it would leave the bodies' energy at none or less, of which no share is small). What changes the
//     energy between steps (a rule's kick, a body let go or fixed, air drag) is not the steps' doing and is not counted;
//     a step during which something outside drives the bodies (a force a caller put on a body, a moving kinematic body
//     or a driver a caller names: drive()) is not counted either, and says so (drivenSteps).
//   momentum: inside the world it is conserved. Each step, every group of bodies touching only each other (a contact of
//     Rapier's within its prediction distance, or a joint, between them; none on anything fixed or kinematic, no force
//     put on them, no damping, none asleep after the step) changes its momentum by gravity's m g dt alone, along the axes
//     none of them has its translation locked on (a lock holds a body from outside), within
//     `momentum` (1e-3: chosen) of what it had plus that: worstRel. Single precision's own error is near 1e-7.
//   mass: every dynamic body has a finite positive mass, principal inertias that a body can have (not all 0, each no more
//     than the sum of the other two, within 1e-3 of the largest, and no more than m r^2 for r its farthest point from its
//     centre of mass), and the mass it should have (given: density times its shape's own volume) within `mass` (0.01: chosen):
//     Rapier's hull of a sliver can lose corners (a 1 m box 1/1500 as thick held at two thirds of its volume) and set a
//     density 1e11 times too large.
//   motion: what single precision lost of each body's motion over a frame (rigid-motion.js's createMotionKeeper):
//     no frame over its tolerance, 0.1 mm.
//
// createBakeChecks(R, world, { K (Rapier's units a metre, 1; masses in kg), gravity (m/s^2, 9.81), dt (s a step), energy,
//   momentum, mass (the tolerances above), every (steps between momentum checks, 1) })
// -> { add(body, { mass, radius, name }), remove(body) (leaves the world: its energy counted as gone), driver(body) (a
//      kinematic body whose moving drives the step), datum(y) (m, Rapier's frame: the height energies are measured
//      from), inject(J, why), arrive(body) (a body that came into the world during this step from outside it, a piece broken
//      off a fixed body: its energy, as the checks count it, went in), drive(why) (this step is driven), external(body) (this
//      step something outside pushed it), pair(bodyA, bodyB) (this step something outside the world's contacts pushed the two
//      apart, equal and opposite: their momentum is checked together, as if they touched),
//      before(), after(), report(motion) -> { ok, energy, momentum, mass, motion } }
export const CHECK_TOLERANCES = Object.freeze({ energy: 0.01, momentum: 1e-3, mass: 0.01 });

export function createBakeChecks(R, world, o = {}) {
  const K = o.K ?? 1, g = o.gravity ?? 9.81, dt = o.dt, tolE = o.energy ?? CHECK_TOLERANCES.energy, tolP = o.momentum ?? CHECK_TOLERANCES.momentum, tolM = o.mass ?? CHECK_TOLERANCES.mass, every = Math.max(1, o.every ?? 1);
  const recs = new Map(), drivers = new Map();
  let datum = 0, steps = 0, E0 = null, Ebefore = 0, excess = 0, maxExcess = 0, maxAt = 0, injected = 0, stepInjected = 0, gone = 0, peak = 0, drivenSteps = 0, drivenWhy = new Set(), drivenNow = null;
  const P = { steps: 0, groups: 0, bodies: 0, worstRel: 0, worstAt: 0, over: 0 }, massBad = []; let massChecked = 0;
  const outside = new Set(), pairs = [];
  const live = r => world.bodies.get(r.body.handle) === r.body;
  // (a body's energy, J: kinetic, turning, and m g s (y - datum) at its centre of mass, s its gravity scale)
  function energyOf(b) {
    const v = b.linvel(), w = b.angvel(), m = b.mass(), I = b.principalInertia(), f = b.principalInertiaLocalFrame(), r = b.rotation(), c = b.worldCom();
    const q = [r.w * f.x + r.x * f.w + r.y * f.z - r.z * f.y, r.w * f.y - r.x * f.z + r.y * f.w + r.z * f.x, r.w * f.z + r.x * f.y - r.y * f.x + r.z * f.w, r.w * f.w - r.x * f.x - r.y * f.y - r.z * f.z];
    // (w into the principal frame: turned by q's inverse)
    const x = -q[0], y = -q[1], z = -q[2], tx = 2 * (y * w.z - z * w.y), ty = 2 * (z * w.x - x * w.z), tz = 2 * (x * w.y - y * w.x);
    const lx = w.x + q[3] * tx + (y * tz - z * ty), ly = w.y + q[3] * ty + (z * tx - x * tz), lz = w.z + q[3] * tz + (x * ty - y * tx);
    return (0.5 * m * (v.x * v.x + v.y * v.y + v.z * v.z) + 0.5 * (I.x * lx * lx + I.y * ly * ly + I.z * lz * lz)) / (K * K) + m * g * b.gravityScale() * (c.y / K - datum);
  }
  // (the bodies' energy, J, and the energy the excess is a share of: each body's own, a body with a gravity scale below 0
  // its kinetic and turning energy and its m g s h's size)
  let scaleE = 0;
  function total() {
    let E = 0, S = 0;
    for (const r of recs.values()) {
      if (!live(r) || !r.body.isDynamic()) continue;
      const b = r.body, e = energyOf(b), s = b.gravityScale(); E += e;
      if (s < 0) { const h = b.mass() * g * s * (b.worldCom().y / K - datum); S += e - h + Math.abs(h); } else S += e;
    }
    scaleE = Math.max(scaleE, S);
    return E;
  }
  function checkMass(b, inf) {
    if (!b.isDynamic()) return;
    massChecked++;
    const m = b.mass(), I = b.principalInertia(), Iv = [I.x, I.y, I.z], name = inf.name ?? b.handle, bad = why => { if (massBad.length < 20) massBad.push({ body: name, why }); else massBad.push(null); };
    if (!(m > 0) || !Number.isFinite(m)) return bad(`mass ${m}`);
    if (!Iv.every(x => x >= 0 && Number.isFinite(x))) return bad(`inertia ${Iv.map(x => x.toPrecision(3)).join(', ')}`);
    // (a mass with no inertia at all: a body that can never turn, which no solid of that mass is)
    if (Iv.every(x => x === 0)) return bad('inertia 0, 0, 0 for a mass: it can never turn');
    // (a needle's two large inertias are equal and its third near zero: single precision's 1e-4 or so of the largest is
    // allowed, 1e-3 of it: chosen)
    const s = Iv[0] + Iv[1] + Iv[2], big = Math.max(...Iv);
    for (let e = 0; e < 3; e++) if (Iv[e] > s - Iv[e] + 1e-3 * big) return bad(`inertia ${Iv.map(x => x.toPrecision(3)).join(', ')}: one more than the other two`);
    if (inf.radius > 0) { const most = m * (inf.radius * K) ** 2; for (const x of Iv) if (x > most * (1 + 1e-3)) return bad(`inertia ${x.toPrecision(3)} over m r^2 ${most.toPrecision(3)}`); }
    if (inf.mass > 0 && Math.abs(m / inf.mass - 1) > tolM) return bad(`mass ${m.toPrecision(4)} kg, ${inf.mass.toPrecision(4)} kg as its shape and density give`);
  }
  return {
    add(body, inf = {}) { if (!recs.has(body.handle) || recs.get(body.handle).body !== body) recs.set(body.handle, { body, dyn: body.isDynamic() }); if (inf.name !== undefined) recs.get(body.handle).name = inf.name; checkMass(body, inf); },
    remove(body) { const r = recs.get(body.handle); if (r && r.body === body) { if (live(r) && body.isDynamic()) gone += energyOf(body); recs.delete(body.handle); } },
    driver(body) { drivers.set(body.handle, body); },
    datum(y) { datum = y; },
    // (energy known to go in during this step: taken off the step's change, unless the step is driven and not counted)
    inject(J) { injected += J; stepInjected += J; },
    arrive(body) { if (body.isDynamic()) { const E = energyOf(body); injected += E; stepInjected += E; } },
    drive(why) { drivenNow = why ?? 'driven'; },
    external(body) { outside.add(body.handle); },
    pair(a, b) { pairs.push([a.handle, b.handle]); },
    before() {
      // (bodies that became dynamic or stopped being so since the last step: their energy comes in or goes, by the
      // caller's doing, not the step's)
      for (const [h, r] of recs) { if (!live(r)) { recs.delete(h); continue; } r.dyn = r.body.isDynamic(); }
      Ebefore = total(); if (E0 === null) E0 = Ebefore; peak = Math.max(peak, Ebefore); stepInjected = 0; pairs.length = 0;
      if (steps % every === 0) for (const r of recs.values()) {
        const b = r.body; r.p = null;
        if (!b.isDynamic() || b.isSleeping() || b.linearDamping() > 0) continue;
        const v = b.linvel(), m = b.mass(); r.p = [m * v.x / K, m * v.y / K, m * v.z / K]; r.m = m;
      }
    },
    after() {
      // energy: this step's change, unless something outside drove it
      let driven = drivenNow;
      if (!driven) for (const b of drivers.values()) if (world.bodies.get(b.handle) === b && b.isKinematic() && b.isMoving()) { driven = 'kinematic'; break; }
      if (!driven) for (const r of recs.values()) { const b = r.body; if (!live(r) || !b.isDynamic()) continue; const f = b.userForce(), t = b.userTorque(); if (f.x || f.y || f.z || t.x || t.y || t.z) { driven = 'force'; break; } }
      const E1 = total(); peak = Math.max(peak, E1);
      if (driven) { drivenSteps++; drivenWhy.add(driven); }
      else { excess += E1 - Ebefore - stepInjected; if (excess > maxExcess) { maxExcess = excess; maxAt = steps + 1; } }
      stepInjected = 0;
      // momentum: each group of bodies touching only each other
      if (steps % every === 0) {
        const up = new Map(), root = h => { let x = h; while (up.get(x) !== x) { const p = up.get(up.get(x)); up.set(x, p); x = p; } return x; };
        const join = (a, b) => { const x = root(a), y = root(b); if (x !== y) up.set(x, y); };
        const bad = new Set(), ins = [];
        for (const [h, r] of recs) {
          const b = r.body; if (!r.p) continue;
          up.set(h, h); ins.push(r);
          const v = b.linvel(), lu = world.lengthUnit ?? 1;
          if (!b.isDynamic() || b.isSleeping() || outside.has(h) || Math.hypot(v.x, v.y, v.z) > 0.99 * 400 * lu) bad.add(h);
          const f = b.userForce(); if (f.x || f.y || f.z) bad.add(h);
        }
        for (const r of ins) {
          const b = r.body, h = b.handle;
          for (let c = 0; c < b.numColliders(); c++) {
            const col = b.collider(c);
            world.contactPairsWith(col, other => {
              let touch = false; world.contactPair(col, other, m => { if (m.numContacts() > 0 || m.numSolverContacts() > 0) touch = true; }); if (!touch) return;
              const ob = other.parent(); if (!ob || !ob.isDynamic() || !up.has(ob.handle)) bad.add(h); else join(h, ob.handle);
            });
          }
          world.impulseJoints.forEachJointHandleAttachedToRigidBody(h, jh => { const j = world.impulseJoints.get(jh), a = j.body1(), c = j.body2(), ob = a.handle === h ? c : a; if (!ob.isDynamic() || !up.has(ob.handle)) bad.add(h); else join(h, ob.handle); });
          world.multibodyJoints.forEachJointHandleAttachedToRigidBody(h, () => bad.add(h));
        }
        // (two pushed apart this step: one group, or, when one of them is not weighed this step, the other not either)
        for (const [a, b] of pairs) { if (up.has(a) && up.has(b)) join(a, b); else { if (up.has(a)) bad.add(a); if (up.has(b)) bad.add(b); } }
        const groups = new Map(); for (const r of ins) { const k = root(r.body.handle); let gp = groups.get(k); if (!gp) groups.set(k, gp = []); gp.push(r); }
        P.steps++;
        for (const gp of groups.values()) {
          if (gp.some(r => bad.has(r.body.handle))) continue;
          // (an axis a member's translation is locked on: the lock pushes the group from outside along it, whatever
          // gravity and the contacts do, so the group's momentum is checked only along the others)
          const free = [1, 1, 1];
          for (const r of gp) { const b = r.body; if (b.invMass() > 0) { const e = b.effectiveInvMass(); if (!e.x) free[0] = 0; if (!e.y) free[1] = 0; if (!e.z) free[2] = 0; } }
          if (!free[0] && !free[1] && !free[2]) continue;
          const d = [0, 0, 0], p0 = [0, 0, 0]; let mg = 0;
          for (const r of gp) { const b = r.body, v = b.linvel(), gs = b.gravityScale(); d[0] += r.m * v.x / K - r.p[0]; d[1] += r.m * v.y / K - r.p[1]; d[2] += r.m * v.z / K - r.p[2]; for (let e = 0; e < 3; e++) p0[e] += r.p[e]; d[1] += r.m * g * gs * dt; mg += r.m * g * Math.abs(gs) * dt; }
          for (let e = 0; e < 3; e++) if (!free[e]) { d[e] = 0; p0[e] = 0; }
          if (!free[1]) mg = 0;
          const rel = Math.hypot(...d) / (Math.hypot(...p0) + mg + 1e-30);
          P.groups++; P.bodies += gp.length; if (rel > tolP) P.over++;
          if (rel > P.worstRel) { P.worstRel = rel; P.worstAt = steps + 1; P.worstGroup = { bodies: gp.length, momentum: +Math.hypot(...p0).toPrecision(4), change: d.map(x => +x.toPrecision(4)), names: gp.slice(0, 4).map(r => r.name ?? r.body.handle) }; }
        }
      }
      outside.clear(); pairs.length = 0; drivenNow = null; steps++;
    },
    report(motion = null) {
      const scale = Math.max(peak, E0 ?? 0, scaleE, 1e-30), eOk = maxExcess <= tolE * scale, pOk = P.over === 0, mOk = massBad.length === 0, vOk = !motion || motion.over === 0;
      return {
        ok: eOk && pOk && mOk && vOk,
        energy: { ok: eOk, steps, drivenSteps, driven: [...drivenWhy], startJ: +(E0 ?? 0).toPrecision(6), peakJ: +peak.toPrecision(6), maxExcessJ: +maxExcess.toPrecision(4), maxExcessShare: +(maxExcess / scale).toPrecision(4), scaleJ: +scale.toPrecision(4), atStep: maxAt, injectedJ: +injected.toPrecision(4), goneJ: +gone.toPrecision(4), tolerance: tolE },
        momentum: { ok: pOk, steps: P.steps, groups: P.groups, bodies: P.bodies, worstRel: +P.worstRel.toPrecision(4), atStep: P.worstAt, over: P.over, tolerance: tolP, ...(P.worstGroup ? { worstGroup: P.worstGroup } : {}) },
        mass: { ok: mOk, bodies: massChecked, bad: massBad.filter(Boolean), badCount: massBad.length, tolerance: tolM },
        ...(motion ? { motion: { ok: vOk, ...motion } } : {}),
      };
    },
  };
}
