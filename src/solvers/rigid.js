// Rigid bodies (Rapier, WebAssembly): pieces that fall, slide, tumble and settle, each the convex hull of its points; pieces
// glued into one body break free when something pushes on them harder than the glue holds; static colliders are triangle
// meshes. The same module runs in Daedala's rigid op and live in a web page (pass it the loaded Rapier module).
//
// createRigidWorld(R, { gravity, size (typical piece size, m), dt (s per step), friction, restitution, linearDamping,
// angularDamping, glueStrength (N; 0: glue never breaks), gap (m the shapes are shrunk by), faceCut (true: a piece's faces
// of more than 4 corners cut so none is, as Rapier's contacts take 4; off: each piece one convex mesh of its own faces) })
// -> { addStatic(V: Float32Array, I: Uint32Array), addPieces(pieces, { cluster, velocity, angular }), step(), transform(k),
//      velocity(k), bodyCount(), asleep(), broken, events (pieces that broke free on the last step), free(), world }
// pieces: [{ local: Float32Array (points about c), c: [x, y, z], density }]; cluster: per piece, pieces with the same value
// start glued into one body (null: every piece its own); velocity [x, y, z] for all of them (or per cluster: a function).
import { colliderPieces, colliderDescs, withDensity } from './colliders.js';

export function rigidThickness(L) {
  // how far the points stand off the plane through three of them that are far apart: zero for a flat or straight piece
  const n = L.length / 3, at = i => [L[i * 3], L[i * 3 + 1], L[i * 3 + 2]], sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const far = (from, score) => { let best = 0, bi = 0; for (let i = 0; i < n; i++) { const d = score(at(i), from); if (d > best) { best = d; bi = i; } } return bi; };
  const len = v => Math.hypot(v[0], v[1], v[2]), cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const a = at(far([0, 0, 0], (p, o) => len(sub(p, o)))), b = at(far(a, (p, o) => len(sub(p, o))));
  const ab = sub(b, a), c = at(far(a, p => len(cross(ab, sub(p, a))))), nrm = cross(ab, sub(c, a)), nl = len(nrm);
  if (nl < 1e-12) return 0;
  let t = 0;
  for (let i = 0; i < n; i++) { const d = sub(at(i), a); t = Math.max(t, Math.abs((d[0] * nrm[0] + d[1] * nrm[1] + d[2] * nrm[2]) / nl)); }
  return t;
}

export function createRigidWorld(R, o) {
  const world = new R.World({ x: 0, y: -(o.gravity ?? 9.81), z: 0 });
  world.lengthUnit = o.size ?? 1;
  world.timestep = o.dt ?? 1 / 240;
  const friction = o.friction ?? 0.6, restitution = o.restitution ?? 0.1, lin = o.linearDamping ?? 0, ang = o.angularDamping ?? 0, gap = o.gap ?? 0, strength = o.glueStrength ?? 0;
  // (faceCut: a piece's faces of more than 4 corners cut so none is (solvers/colliders.js cutCorners), one compound of the
  // parts. Off unless asked for: on the destruction example's glued, stacked stones it made the temple fall down by itself
  // (1,430 pieces moved, 30 glue bonds broken, against 11 and none), the parts' shared faces catching what rests on them)
  const faceCut = o.faceCut === true;
  const pieces = [], bodyOf = [], colOf = [], pieceOfHandle = new Map(), originOf = [];
  // floating pieces (buoyancy and drag on sample points against a water function), and the world's clock for the water
  const floaters = [], G = o.gravity ?? 9.81, DT = o.dt ?? 1 / 240;
  let clock = 0;
  let broken = 0, events = null, lastBroken = [];
  const hullOf = p => {
    if (!(gap > 0)) return p.local;
    const h = Float32Array.from(p.local);
    for (let j = 0; j < h.length; j += 3) { const l = Math.hypot(h[j], h[j + 1], h[j + 2]), k = l > 0 ? Math.max(1 - gap / l, 0.5) : 1; h[j] *= k; h[j + 1] *= k; h[j + 2] *= k; }
    return h;
  };
  // (a piece's collider: the hull of its points as the shared builder makes it (solvers/colliders.js): its own corners, cut
  // where a face has more than 4 corners or it is long and thin, one compound collider of the pieces)
  const colliderFor = (k, body, offset) => {
    const p = pieces[k], hull = hullOf(p), flat = !(rigidThickness(hull) > 1e-6 * Math.max(p.r, 1e-9));
    let shape = null;
    // (a piece flatter than the builder takes, a few micrometres, Rapier's hull of it as before)
    if (!flat) try { shape = colliderDescs(R, colliderPieces({ points: hull }, { corners: faceCut }).pieces, { place: false })[0]; } catch (e) { if (e?.code === 'over_limit' || !/no convex hull/.test(e?.message)) { e.message = `Piece ${k}: ${e.message}`; e.piece = k; throw e; } shape = R.ColliderDesc.convexHull(hull); }
    if (!shape) { const e = new Error(`Piece ${k}, ${hull.length / 3} points, has no convex hull: it is flat or a single point.`); e.code = 'bad_geometry'; e.piece = k; throw e; }
    withDensity(shape, p.density ?? 1000).setFriction(friction).setRestitution(restitution);
    if (offset) shape.setTranslation(offset[0], offset[1], offset[2]);
    if (strength > 0) shape.setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS).setContactForceEventThreshold(strength);
    return world.createCollider(shape, body);
  };
  // a glued piece pushed harder than the glue holds leaves its body: a body of its own, moving as that point of the old one did
  const breakFree = k => {
    const body = bodyOf[k], col = colOf[k]; if (body.numColliders() < 2) return;
    const t = col.translation(), q = col.rotation(), lv = body.linvel(), av = body.angvel(), com = body.worldCom ? body.worldCom() : body.translation();
    const r = [t.x - com.x, t.y - com.y, t.z - com.z], vel = [lv.x + av.y * r[2] - av.z * r[1], lv.y + av.z * r[0] - av.x * r[2], lv.z + av.x * r[1] - av.y * r[0]];
    pieceOfHandle.delete(col.handle); world.removeCollider(col, true);
    const nb = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(t.x, t.y, t.z).setRotation(q).setLinvel(vel[0], vel[1], vel[2]).setAngvel(av).setLinearDamping(lin).setAngularDamping(ang));
    bodyOf[k] = nb; colOf[k] = colliderFor(k, nb, null); pieceOfHandle.set(colOf[k].handle, k); broken++; lastBroken.push(k);
  };
  return {
    world,
    addStatic(V, I) {
      const desc = R.ColliderDesc.trimesh(V, I);
      if (!desc) { const e = new Error('The static colliders could not be made into a triangle mesh.'); e.code = 'bad_geometry'; throw e; }
      return world.createCollider(desc.setFriction(friction).setRestitution(restitution));
    },
    // returns the new pieces' indices
    addPieces(list, { cluster = null, velocity = null, angular = null } = {}) {
      const first = pieces.length;
      for (const p of list) { let r = 0; for (let j = 0; j < p.local.length; j += 3) r = Math.max(r, Math.hypot(p.local[j], p.local[j + 1], p.local[j + 2])); pieces.push({ ...p, r }); }
      const groups = new Map();
      list.forEach((_, j) => { const c = cluster ? cluster[j] : -1 - j; let a = groups.get(c); if (!a) groups.set(c, a = []); a.push(first + j); });
      for (const [c, members] of groups) {
        const o3 = [0, 1, 2].map(q => members.reduce((t, k) => t + pieces[k].c[q], 0) / members.length);
        const desc = R.RigidBodyDesc.dynamic().setTranslation(o3[0], o3[1], o3[2]).setLinearDamping(lin).setAngularDamping(ang);
        const v = typeof velocity === 'function' ? velocity(c, members) : velocity;
        if (v) desc.setLinvel(v[0], v[1], v[2]);
        if (angular) desc.setAngvel({ x: angular[0], y: angular[1], z: angular[2] });
        const body = world.createRigidBody(desc);
        for (const k of members) { const p = pieces[k]; bodyOf[k] = body; originOf[k] = o3; colOf[k] = colliderFor(k, body, members.length > 1 ? p.c.map((x, q) => x - o3[q]) : null); pieceOfHandle.set(colOf[k].handle, k); }
      }
      if (strength > 0 && !events) events = new R.EventQueue(true);
      return Array.from({ length: list.length }, (_, j) => first + j);
    },
    // pieces moved by hand (a dock's float that rides the tide): one kinematic body; returns their indices
    addKinematic(list) {
      const first = pieces.length;
      for (const p of list) { let r = 0; for (let j = 0; j < p.local.length; j += 3) r = Math.max(r, Math.hypot(p.local[j], p.local[j + 1], p.local[j + 2])); pieces.push({ ...p, r }); }
      const ks = list.map((_, j) => first + j), o3 = [0, 1, 2].map(q => ks.reduce((t, k) => t + pieces[k].c[q], 0) / ks.length);
      const body = world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(o3[0], o3[1], o3[2]));
      for (const k of ks) { bodyOf[k] = body; originOf[k] = o3; colOf[k] = colliderFor(k, body, pieces[k].c.map((x, q) => x - o3[q])); pieceOfHandle.set(colOf[k].handle, k); }
      return ks;
    },
    // where a kinematic body should be by the next step (its origin is where its pieces' centres averaged when added)
    moveKinematic(k, position, rotation = null) { const b = bodyOf[k]; b.setNextKinematicTranslation({ x: position[0], y: position[1], z: position[2] }); if (rotation) b.setNextKinematicRotation(rotation); },
    // a floating piece: sample points (in the piece's frame, about its centre), each standing for a slab of `volume` m^3 and
    // `height` m; water(x, z, t) gives the surface's height, flow(x, y, z, t) the water's velocity (optional). Each step every
    // point pushes up with the weight of the water its submerged share displaces (Archimedes) and drags toward the water's
    // velocity (linear and quadratic), applied where the point is, so the body also rolls and pitches.
    addFloater(k, { points, volumes, heights, water, flow = null, density = 1025, linearDrag = 0.8, quadraticDrag = 0.5 }) {
      const n = points.length / 3, V = typeof volumes === 'number' ? new Float32Array(n).fill(volumes) : Float32Array.from(volumes), Hh = typeof heights === 'number' ? new Float32Array(n).fill(heights) : Float32Array.from(heights);
      floaters.push({ k, P: Float32Array.from(points), V, H: Hh, water, flow, density, linearDrag, quadraticDrag, submerged: 0 });
      return floaters.length - 1;
    },
    // a line that only pulls (a mooring, a painter): from a point on piece k (in its frame, about its centre) to a fixed point in
    // the world (to: [x, y, z]) or to a point on another piece ({ piece, at }), no longer than `length`
    addRope(k, at, to, length) {
      const anchor1 = { x: pieces[k].c[0] + at[0] - originOf[k][0], y: pieces[k].c[1] + at[1] - originOf[k][1], z: pieces[k].c[2] + at[2] - originOf[k][2] };
      let body2, anchor2;
      if (Array.isArray(to)) { body2 = world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(to[0], to[1], to[2])); anchor2 = { x: 0, y: 0, z: 0 }; }
      else { const j = to.piece; body2 = bodyOf[j]; anchor2 = { x: pieces[j].c[0] + to.at[0] - originOf[j][0], y: pieces[j].c[1] + to.at[1] - originOf[j][1], z: pieces[j].c[2] + to.at[2] - originOf[j][2] }; }
      return world.createImpulseJoint(R.JointData.rope(length, anchor1, anchor2), bodyOf[k], body2, true);
    },
    // where a point of a piece is now (its frame, about its centre)
    pointOf(k, at) {
      const { t, q } = this.transform(k), [x, y, z] = at, ix = q.w * x + q.y * z - q.z * y, iy = q.w * y + q.z * x - q.x * z, iz = q.w * z + q.x * y - q.y * x, iw = -q.x * x - q.y * y - q.z * z;
      return [ix * q.w + iw * -q.x + iy * -q.z - iz * -q.y + t.x, iy * q.w + iw * -q.y + iz * -q.x - ix * -q.z + t.y, iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x + t.z];
    },
    get time() { return clock; },
    floaterSubmerged(i) { return floaters[i].submerged; },
    step() {
      lastBroken = [];
      // the water's push on every floating piece, recomputed each step at the points' current places
      for (const f of floaters) {
        const body = bodyOf[f.k]; body.resetForces(true); body.resetTorques(true);
        const lv = body.linvel(), av = body.angvel(), com = body.worldCom ? body.worldCom() : body.translation();
        let sub = 0;
        for (let j = 0; j < f.V.length; j++) {
          const [x, y, z] = this.pointOf(f.k, [f.P[j * 3], f.P[j * 3 + 1], f.P[j * 3 + 2]]), level = f.water(x, z, clock);
          const frac = Math.min(1, Math.max(0, (level - y) / f.H[j] + 0.5));
          if (frac <= 0) continue;
          const vol = f.V[j] * frac; sub += vol;
          const r = [x - com.x, y - com.y, z - com.z], vp = [lv.x + av.y * r[2] - av.z * r[1], lv.y + av.z * r[0] - av.x * r[2], lv.z + av.x * r[1] - av.y * r[0]];
          const w = f.flow ? f.flow(x, y, z, clock) : [0, 0, 0], vr = [w[0] - vp[0], w[1] - vp[1], w[2] - vp[2]], sp = Math.hypot(...vr), L = Math.cbrt(f.V[j]);
          const k = f.density * vol * (f.linearDrag + f.quadraticDrag * sp / L);
          body.addForceAtPoint({ x: k * vr[0], y: f.density * G * vol + k * vr[1], z: k * vr[2] }, { x, y, z }, true);
        }
        f.submerged = sub;
      }
      clock += DT;
      if (!events) { world.step(); return; }
      world.step(events);
      const hit = new Set();
      events.drainContactForceEvents(e => { if (e.totalForceMagnitude() < strength) return; for (const h of [e.collider1(), e.collider2()]) { const k = pieceOfHandle.get(h); if (k !== undefined) hit.add(k); } });
      for (const k of hit) breakFree(k);
    },
    // a piece's place: its collision shape's translation and rotation (the body's, with the piece's offset in it)
    transform(k) { const col = colOf[k]; return { t: col.translation(), q: col.rotation() }; },
    velocity(k) { return bodyOf[k].linvel(); },
    volume(k) { return colOf[k].volume ? colOf[k].volume() : 0; },
    bodies() { return [...new Set(bodyOf)]; },
    bodyCount() { return new Set(bodyOf).size; },
    asleep() { return this.bodies().filter(b => b.isSleeping()).length; },
    pieceCount: () => pieces.length,
    get broken() { return broken; }, get events() { return lastBroken; },
    free() { world.free(); },
  };
}
