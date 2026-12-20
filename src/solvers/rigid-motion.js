// Options for any Rapier world that moves bodies (solvers/rigid.js's and solvers/machine.js's), each off unless asked for,
// so a world without them steps exactly as it did:
//
// Floating origin (originFrame): Rapier integrates positions in single precision, so a body slower than half the spacing
//   of single floats at its distance from Rapier's origin, times its substeps a second, does not move at all (0.625 m/s
//   at 6.9 m at 16,000 substeps a second): the world is kept about a point near where the bodies move, and positions go in
//   less it and come out plus it, in double precision.
//
// Fresh contacts (freshHooks, markFresh): Rapier keeps a pair's contact points, and their normal, while the two have
//   moved less than 5 % of lengthUnit relative to each other (measured: 12.5 mm at 0.25 m kept, 13 mm found again), so a
//   long piece spinning past another slides through it on contacts a step old. A contact filter on a pair (Rapier's
//   FILTER_CONTACT_PAIRS hook, letting every pair through) makes Rapier find them again once they have moved 1e-3 of its
//   units (1 mm in metres; measured: 0.1 mm kept, 1 mm found again). A turn about the contact's normal counts by how far
//   it moves the points (a bar turned 5 degrees on a rail kept its points either way, 8 degrees found them again).
//
// keepMotion, and the motion lost to rounding (createMotionKeeper): a substep moves a body by v h rounded to the floats'
//   spacing where it is, out by up to half that every substep at any speed. Each step whose motion was its velocity's (to
//   rounding, its velocity changing evenly over the step) is summed in double precision, and with keep the body is put
//   where that sum takes it, so single precision's rounding does not add up over the steps (it stays within half a
//   float's spacing). A numerical fix, not physics: it puts back only what the velocity already moved the body. With or
//   without keep it measures, frame by frame, what single precision lost of each body's motion.
//
// createRigidOptions(R, world, o) puts them together with the position pass (position-pass.js), air drag (air-drag.js)
// and the bake's self-checks (bake-checks.js) around a world's step: see below.
import { createPositionPass } from './position-pass.js';
import { areaAlong, dragFactor, AIR, DRAG_COEFFICIENTS } from './air-drag.js';
import { createBakeChecks } from './bake-checks.js';

// originFrame(origin [x, y, z] | null, K (Rapier's units a metre, 1)) -> { O, K, toR([x, y, z]) -> { x, y, z } (Rapier's),
//   fromR({ x, y, z }) -> [x, y, z] (the world's), shift(V: x y z ...) -> Float32Array (Rapier's, each point less O, in
//   double precision before it is rounded) }
export function originFrame(origin = null, K = 1) {
  const O = origin ? [+origin[0], +origin[1], +origin[2]] : [0, 0, 0];
  if (!O.every(Number.isFinite)) throw new Error(`originFrame: the origin must be three finite numbers, not ${JSON.stringify(origin)}`);
  return {
    O, K,
    toR: p => ({ x: (p[0] - O[0]) * K, y: (p[1] - O[1]) * K, z: (p[2] - O[2]) * K }),
    fromR: t => [t.x / K + O[0], t.y / K + O[1], t.z / K + O[2]],
    shift(V) {
      if (!O[0] && !O[1] && !O[2] && K === 1) return V instanceof Float32Array ? V : Float32Array.from(V);
      const out = new Float32Array(V.length); for (let k = 0; k < V.length; k++) out[k] = (V[k] - O[k % 3]) * K; return out;
    },
  };
}

// freshHooks(R, base) -> Rapier's physics hooks: every pair let through (its solver flags COMPUTE_IMPULSE), or as base's
// filterContactPair says when there is one; markFresh(R, collider) asks Rapier to call them for that collider's pairs (a
// pair is filtered when either of its colliders asks: a moving body's colliders are enough)
export function freshHooks(R, base = null) {
  return {
    filterContactPair: base?.filterContactPair ? (c1, c2, b1, b2) => base.filterContactPair(c1, c2, b1, b2) : () => R.SolverFlags.COMPUTE_IMPULSE,
    filterIntersectionPair: base?.filterIntersectionPair ? (c1, c2, b1, b2) => base.filterIntersectionPair(c1, c2, b1, b2) : () => true,
  };
}
export const markFresh = (R, col) => col.setActiveHooks(col.activeHooks() | R.ActiveHooks.FILTER_CONTACT_PAIRS);

// (the lost motion a frame may have, 0.1 mm; a frame is measured when its velocities say where the body went within a
// tenth of that; keepMotion keeps a step's motion when they say it within 0.1 micrometres, or within the floats' spacing
// where the body is if that is more: all chosen)
export const MOTION_TOL = 1e-4, MOTION_SURE = 1e-5, KEEP_SURE = 1e-7;
// (the spacing of single floats at magnitude a)
export const floatSpacing = a => (a > 0 ? 2 ** (Math.floor(Math.log2(a)) - 23) : 2 ** -149);

// createMotionKeeper(world, { K (1), origin ([x, y, z] of the world at Rapier's origin), gravity (m/s^2, 9.81), dt (s a
//   step), keep (true: keepMotion; false: measure only) })
// -> { add(body), remove(body), before() (each step, just before world.step, after anything that sets velocities),
//      after() (just after the step and any position pass), moved(body, dCom (m)) (a move not from its velocity: not
//      lost), frame() (a frame ends: each body's motion over it measured), report() }
// Rapier integrates each of its n substeps x += v h with the substep's new velocity, so over a step whose velocity went
// from v0 to v1 evenly (gravity, a steady contact) the centre of mass moved dt (v0 + (v1 - v0) (n + 1) / 2n). Where the
// change of velocity not from gravity changed from one step to the next (a contact began, ended or struck) the
// substeps' velocities are not known, and that is out by up to half the change times dt: summed over the frame, the
// frame is measured only when that is under MOTION_SURE. A step whose centre moved otherwise than that by more than
// single precision's rounding can (n + 4 spacings where it is: its substeps' sums and the reads) was moved by something
// else (continuous collision holding it at a strike, a contact pushing it out), and its frame is not measured either.
// report(): { tolMm, sureMm, frames (measured), unsure, worstMm, over (frames that lost more than MOTION_TOL), rapierWorstMm
//   and rapierOver (what Rapier alone lost, before keep put it back), kept, worst: { at (m from Rapier's origin), speed } }
export function createMotionKeeper(world, { K = 1, origin = null, gravity = 9.81, dt, keep = false } = {}) {
  const O = origin ?? [0, 0, 0], recs = new Map();
  const M = { frames: 0, unsure: 0, worst: 0, over: 0, raw: 0, rawOver: 0, at: null };
  const comOf = b => { const c = b.worldCom(); return [c.x / K + O[0], c.y / K + O[1], c.z / K + O[2]]; };
  const add = body => { if (!recs.has(body.handle)) recs.set(body.handle, { body, mx: null }); };
  const remove = body => { const r = recs.get(body.handle); if (r && r.body === body) recs.delete(body.handle); };
  const live = r => world.bodies.get(r.body.handle) === r.body && r.body.isDynamic() && !r.body.isSleeping();
  function before() {
    for (const [h, r] of recs) {
      if (world.bodies.get(h) !== r.body) { recs.delete(h); continue; }
      if (!live(r)) { r.mx = null; r.mv = null; continue; }
      const b = r.body;
      if (!r.mx) { const x = comOf(b); r.mx = x; r.ml = x.slice(); r.mxe = x.slice(); r.mp = [0, 0, 0]; r.mr = [0, 0, 0]; r.me = 0; r.mbad = false; r.mvc = [0, 0, 0]; }
      const v = b.linvel(); r.mv = [v.x / K, v.y / K, v.z / K];
    }
  }
  function after() {
    const n = world.integrationParameters.numSolverIterations, a = (n + 1) / (2 * n);
    for (const r of recs.values()) {
      if (!r.mx || !r.mv) continue;
      const b = r.body; if (!live(r)) { r.mx = null; r.mv = null; continue; }
      let x = comOf(b); const v = b.linvel(), v1 = [v.x / K, v.y / K, v.z / K], v0 = r.mv, gs = b.gravityScale(), st = [0, 0, 0];
      let ch = 0, clean = true, sp = 0;
      for (let k = 0; k < 3; k++) {
        st[k] = dt * (v0[k] + (v1[k] - v0[k]) * a); r.mp[k] += st[k];
        const res = x[k] - r.ml[k] - st[k], far = Math.max(Math.abs(x[k] - O[k]), Math.abs(r.ml[k] - O[k])) * K; r.mr[k] += res;
        sp = Math.max(sp, floatSpacing(far) / K); if (Math.abs(res) > (n + 4) * floatSpacing(far) / K) clean = false;
        const dvc = v1[k] - v0[k] - (k === 1 ? -gravity * gs * dt : 0); ch += (dvc - r.mvc[k]) ** 2; r.mvc[k] = dvc;
      }
      const sure = Math.sqrt(ch) * dt / 2; r.me += sure; if (!clean) r.mbad = true;
      if (keep) {
        if (clean && sure < Math.max(KEEP_SURE, sp)) {
          const d = [0, 1, 2].map(k => (r.mxe[k] += st[k]) - x[k]);
          if (d[0] || d[1] || d[2]) { const t = b.translation(); b.setTranslation({ x: t.x + d[0] * K, y: t.y + d[1] * K, z: t.z + d[2] * K }, false); x = comOf(b); }
        } else r.mxe = x.slice();
      }
      r.mv = null; r.ml = x;
    }
  }
  // (a move the velocity did not make, the position pass's: added to where the body was, so it is not counted as lost)
  function moved(body, d) {
    const r = recs.get(body.handle); if (!r || r.body !== body || !r.mx) return;
    for (let k = 0; k < 3; k++) { r.ml[k] += d[k]; r.mxe[k] += d[k]; r.mp[k] += d[k]; }
  }
  function frame() {
    for (const r of recs.values()) {
      if (!r.mx) continue;
      if (!live(r)) { r.mx = null; continue; }
      const x = r.ml;
      if (r.me < MOTION_SURE && !r.mbad) {
        const lost = Math.hypot(x[0] - r.mx[0] - r.mp[0], x[1] - r.mx[1] - r.mp[1], x[2] - r.mx[2] - r.mp[2]), raw = Math.hypot(...r.mr);
        M.raw = Math.max(M.raw, raw); if (raw > MOTION_TOL) M.rawOver++;
        M.frames++; if (lost > MOTION_TOL) M.over++;
        if (lost > M.worst) { const v = r.body.linvel(); M.worst = lost; M.at = { fromOriginM: +Math.hypot(x[0] - O[0], x[1] - O[1], x[2] - O[2]).toFixed(3), speedMs: +(Math.hypot(v.x, v.y, v.z) / K).toPrecision(3) }; }
      } else M.unsure++;
      r.mx = x.slice(); r.mp = [0, 0, 0]; r.mr = [0, 0, 0]; r.me = 0; r.mbad = false;
    }
  }
  const mm = x => +(x * 1000).toFixed(4);
  const report = () => ({ tolMm: mm(MOTION_TOL), sureMm: mm(MOTION_SURE), frames: M.frames, unsure: M.unsure, worstMm: mm(M.worst), over: M.over, rapierWorstMm: mm(M.raw), rapierOver: M.rawOver, kept: !!keep, worst: M.at });
  return { add, remove, before, after, moved, frame, report };
}

// The position pass as the worlds run it (positionPass: true, or these under the options given): a body moved out of one
// that does not move loses its velocity into it, and a body resting within 1 mm of one stands on it for shock
// propagation (both chosen 2026-12-20: a pane's 300 shards falling on a floor and two bars at 1/8000 s x 16, seeds 1, 4
// and 5, had a floor up to 30 mm deep without them and none over 1 mm with them; with neither, the deep correction held a
// shard pressed down by a neighbour crossing it edge to edge while its speed into the floor grew, until it sank)
export const PASS_DEFAULTS = Object.freeze({ stopInto: true, groundMargin: 1e-3 });

// createRigidOptions(R, world, { dt (s a step), gravity (m/s^2), K (1), origin ([x, y, z] of the world at Rapier's origin),
//   positionPass (true or position-pass.js's options), fresh, keepMotion, air (true: AIR, each body's drag coefficient its
//   shape's; or { rho, cd }: that cd for every body), checks (true or bake-checks.js's options), skipPair(bodyA, bodyB) (two
//   bodies the world's own contacts leave out, for the position pass to leave too) })
// -> { hooks(base) (the hooks to step with: base, or fresh's round it), on (any option asked for), addBody(body, info),
//      removeBody(body), addFixed(body, parts?) (a fixed body the pass pushes out of: its colliders' parts, or parts given),
//      datum(y) (m, Rapier's frame: the lowest the bodies can go, for the energies measured), before(), after(), frame(),
//      inject(J), arrive(body), drive(why), external(body), pair(bodyA, bodyB), report() -> { positionPass, motion, checks } }
// info for a dynamic body, in metres and kilograms whatever the scale: { faces (air-drag.js area vectors in its frame,
//   m^2), cd, mass (kg it should have), radius (m: its farthest point from its centre of mass) }. Each step: before() just before world.step (air drag slows each body
//   awake and moving, then the motion and momentum are taken), after() just after it (the position pass, keepMotion,
//   the checks); frame() as each frame is recorded.
export function createRigidOptions(R, world, o = {}) {
  const K = o.K ?? 1, dt = o.dt, g = o.gravity ?? 9.81, origin = o.origin ?? [0, 0, 0];
  const air = o.air ? (o.air === true ? { rho: AIR.rho } : { rho: o.air.rho ?? AIR.rho, cd: o.air.cd }) : null;
  const measure = !!(o.keepMotion || o.checks), checks = o.checks ? createBakeChecks(R, world, { K, origin, gravity: g, dt, ...(o.checks === true ? {} : o.checks) }) : null;
  const keeper = measure ? createMotionKeeper(world, { K, origin, gravity: g, dt, keep: !!o.keepMotion }) : null;
  const pass = o.positionPass ? createPositionPass(R, world, { K, gravity: g, ...PASS_DEFAULTS, ...(o.positionPass === true ? {} : o.positionPass), ...(o.skipPair ? { skipPair: o.skipPair } : {}), onMoved: (b, d) => keeper?.moved(b, d) }) : null;
  const info = new Map();
  return {
    on: !!(air || measure || pass || o.fresh),
    hooks: base => (o.fresh ? freshHooks(R, base) : base),
    addBody(body, inf = {}) {
      // (its mass and inertia as its colliders give them now: Rapier brings them up to date only at its next step, and a
      // collider just added, removed or given a density or mass would read as it was)
      if (body.isDynamic()) body.recomputeMassPropertiesFromColliders();
      info.set(body.handle, { body, ...inf });
      if (o.fresh) for (let c = 0; c < body.numColliders(); c++) markFresh(R, body.collider(c));
      if (pass) { pass.remove(body); pass.add(body); }
      // (a body made or changed mid-run, a piece broken off and what it left: its momentum changed outside the step)
      keeper?.add(body); checks?.add(body, inf); checks?.external(body);
    },
    removeBody(body) { const r = info.get(body.handle); if (r && r.body === body) info.delete(body.handle); pass?.remove(body); keeper?.remove(body); checks?.remove(body); },
    addFixed(body, parts = null) { pass?.add(body, parts); },
    datum(y) { if (pass) pass.datum = y; checks?.datum(y); },
    before() {
      if (air) for (const [h, r] of info) {
        const b = r.body; if (world.bodies.get(h) !== b) { info.delete(h); continue; }
        if (!r.faces || !b.isDynamic() || b.isSleeping()) continue;
        const v = b.linvel(), sp = Math.hypot(v.x, v.y, v.z) / K; if (!(sp > 1e-3)) continue;
        const q = b.rotation(), A = areaAlong(r.faces, [q.x, q.y, q.z, q.w], [v.x, v.y, v.z]), f = dragFactor(sp, A, b.mass(), dt, { rho: air.rho, cd: air.cd ?? r.cd ?? DRAG_COEFFICIENTS.bluff });
        if (f < 1) b.setLinvel({ x: v.x * f, y: v.y * f, z: v.z * f }, true);
      }
      keeper?.before(); checks?.before();
    },
    after() {
      if (pass) { const S = pass.run(dt); if (S.potential) checks?.inject(S.potential, 'positionPass'); }
      keeper?.after(); checks?.after();
    },
    frame() { keeper?.frame(); },
    inject: (J, why) => checks?.inject(J, why), arrive: b => checks?.arrive(b), drive: why => checks?.drive(why), external: b => checks?.external(b), pair: (a, b) => checks?.pair(a, b),
    report: () => ({ ...(pass ? { positionPass: pass.stats() } : {}), ...(keeper ? { motion: keeper.report() } : {}), ...(checks ? { checks: checks.report(keeper?.report()) } : {}) }),
    pass, keeper, checks,
  };
}
