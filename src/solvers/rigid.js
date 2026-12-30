// Rigid bodies (Rapier, WebAssembly): pieces that fall, slide, tumble and settle, each the convex hull of its points; pieces
// glued into one body break free when something pushes on them harder than the glue holds; static colliders are triangle
// meshes. The same module runs in Daedala's rigid op and live in a web page (pass it the loaded Rapier module).
//
// createRigidWorld(R, { gravity, size (typical piece size, m), dt (s per step), friction, restitution, linearDamping,
// angularDamping, glueStrength (N; 0: glue never breaks), gap (m the shapes are shrunk by), faceCut (true: a piece's faces
// of more than 4 corners cut so none is, as Rapier's contacts take 4; off: each piece one convex mesh of its own faces),
// fallback (true, the default: a piece the collider builder refuses collides as Rapier's own hull of it, as before the
// builder, and is listed, fallbacks(); false: the builder's error stands, code bad_geometry and the piece's index), work (a counter, { add(n) }: what making the colliders takes),
// built(parts, points, hullPoints, piece) (told of each piece cut into several parts; it may refuse them), and,
// each Rapier's own or off unless given (rigid-motion.js): scale (Rapier's units a metre, 1: its contacts between hulls
// under about 0.02 of its units across go wrong, so centimetre pieces want 100), predictionDistance (m: how far apart two
// shapes may be and still get a contact, Rapier's 0.02 of the size), origin ([x, y, z]: Rapier's world about that point,
// for pieces far from the world's origin), positionPass (true or position-pass.js's options), fresh, keepMotion, air
// (true, or { rho, cd }: air-drag.js), checks (true or bake-checks.js's options), maxSpeed (m/s: Rapier holds every body
// under 400 of the pieces' size a second, 20 m/s for 5 cm pieces; given, no body is held below it and the contact
// tolerances stay the size's), contactHz (the contacts' stiffness as a natural frequency, Rapier's own 30) })
// -> { addStatic(V: Float32Array, I: Uint32Array), addPieces(pieces, { cluster, velocity, angular }), addFloater, addWaterBody
//      (Swash's water forces on a piece: water-forces.js), waterBody(i), step(), transform(k),
//      velocity(k), bodyCount(), asleep(), broken, events (pieces that broke free on the last step), frame() (a frame is
//      kept: the motion over it measured), options() (what the options measured: { positionPass, motion, checks }),
//      fallbacks() ([{ piece, why }]: the pieces given Rapier's own hull, with fallback), free(), world, body(k),
//      addSphere(c, radius, { density, velocity, groups, ccd, friction, restitution }) (a ball, a piece of its own: a
//      projectile), addBonds(specs, { damping, soften, groupOf }) (pieces that are each their own body joined by a network of
//      bonds that carry stress and break or, for steel, yield: bonds.js), bonds (that network: broken, events, state(i) ...) }
// pieces: [{ local: Float32Array (points about c), c: [x, y, z], density, and if they differ from the world's friction,
// restitution, groups (Rapier's collision groups) }]; cluster: per piece, pieces with the same value
// start glued into one body (null: every piece its own); velocity [x, y, z] for all of them (or per cluster: a function).
import { colliderPieces, colliderDescs, withDensity } from './colliders.js';
import { originFrame, createRigidOptions } from './rigid-motion.js';
import { meshParts } from './position-pass.js';
import { hullAreaVectors } from './air-drag.js';
import { convexHullFaces } from './hull.js';
import { feelWater, waterStep, hullShape, ballShape } from './water-forces.js';
import { createBondNetwork } from './bonds.js';

// rigidThickness(L: x y z ... about the piece's centre) -> m: how far its points stand off a plane through three of them
// far apart (0 for a flat or straight piece: it has no convex hull)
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
  // (scale: Rapier's world in K units a metre, about o.origin: positions and lengths go in times K less the origin and
  // come out over K plus it, velocities and forces times K, densities over K^3 so masses stay in kg)
  const K = o.scale ?? 1;
  const world = new R.World({ x: 0, y: -(o.gravity ?? 9.81) * K, z: 0 });
  world.lengthUnit = (o.size ?? 1) * K;
  // (maxSpeed: where the size holds bodies below it, the length unit is raised to maxSpeed / 400 and the contact tolerances
  // scaled back by size / unit, so they stay what the size gives. What else goes with the unit, Rapier's sleep threshold,
  // rises with it: small pieces fall asleep a little sooner)
  if (o.maxSpeed > 0 && o.maxSpeed * K / 400 > world.lengthUnit) {
    const ip = world.integrationParameters, back = world.lengthUnit / (o.maxSpeed * K / 400);
    world.lengthUnit = o.maxSpeed * K / 400; ip.normalizedAllowedLinearError *= back; ip.normalizedPredictionDistance *= back;
  }
  world.timestep = o.dt ?? 1 / 240;
  if (o.predictionDistance != null) world.integrationParameters.normalizedPredictionDistance = o.predictionDistance * K / world.lengthUnit;
  // (contactHz: under a heavy steady load, a wall's weight on pieces whose bonds have gone, Rapier's 30 Hz lets them sink
  // millimetres into each other a joint; stiffer contacts want a step well under 1 / contactHz)
  if (o.contactHz > 0) world.integrationParameters.contact_natural_frequency = o.contactHz;
  // (the options: Rapier's world about o.origin, positions in less it and out plus it; the rest round each step)
  const F = originFrame(o.origin ?? null, K), X = createRigidOptions(R, world, { K, dt: o.dt ?? 1 / 240, gravity: o.gravity ?? 9.81, origin: F.O, positionPass: o.positionPass, fresh: o.fresh, keepMotion: o.keepMotion, air: o.air, checks: o.checks });
  const stepHooks = X.hooks(null);
  // (the lowest point of the statics and pieces, Rapier's frame: the height the options' energies are measured from)
  let low = Infinity, started = false;
  const friction = o.friction ?? 0.6, restitution = o.restitution ?? 0.1, lin = o.linearDamping ?? 0, ang = o.angularDamping ?? 0, gap = (o.gap ?? 0) * K, strength = (o.glueStrength ?? 0) * K;
  // (faceCut: a piece's faces of more than 4 corners cut so none is (solvers/colliders.js cutCorners), one compound of the
  // parts. Off unless asked for: on the destruction example's glued, stacked stones it made the temple fall down by itself
  // (1,430 pieces moved, 30 glue bonds broken, against 11 and none), the parts' shared faces catching what rests on them)
  const faceCut = o.faceCut === true, fallback = o.fallback !== false, fellBack = new Map(), counted = new Set();
  const pieces = [], bodyOf = [], colOf = [], pieceOfHandle = new Map(), originOf = [], roped = new Set();
  // floating pieces (buoyancy and drag on sample points against a water function), and the world's clock for the water
  const floaters = [], G = o.gravity ?? 9.81, DT = o.dt ?? 1 / 240;
  // pieces in water that feel Swash's water forces (addWaterBody: water-forces.js)
  const waterBodies = [];
  let clock = 0;
  let broken = 0, events = null, lastBroken = [], bondNet = null;
  // (a piece's hull's points, shrunk by the gap: in Rapier's units, or in metres, from the points it was given)
  const hullOf = (p, metres = false) => {
    const L = metres ? p.metres ?? p.local : p.local, gp = metres ? gap / K : gap;
    if (!(gp > 0)) return L;
    const h = Float32Array.from(L);
    for (let j = 0; j < h.length; j += 3) { const l = Math.hypot(h[j], h[j + 1], h[j + 2]), k = l > 0 ? Math.max(1 - gp / l, 0.5) : 1; h[j] *= k; h[j + 1] *= k; h[j + 2] *= k; }
    return h;
  };
  // (a piece's collider: the hull of its points as the shared builder makes it (solvers/colliders.js): its own corners, cut
  // where a face has more than 4 corners or it is long and thin, one compound collider of the pieces)
  const colliderFor = (k, body, offset) => {
    const p = pieces[k], hull = hullOf(p), flat = !(rigidThickness(hull) > 1e-6 * Math.max(p.r, 1e-9));
    let shape = null;
    // (a piece flatter than the builder takes, a few micrometres, Rapier's hull of it as before)
    // (one the builder refuses: an error, or with fallback Rapier's own hull of it, listed)
    // (what cutting it makes is counted: the work on o.work, and the parts and their points told to o.built, which may refuse
    // them, over_limit, when they are past what the caller holds)
    let parts = null;
    // (the builder takes metres, its tolerances being in metres, and makes Rapier's shapes K units a metre, as the machine's)
    if (!flat) try { parts = colliderPieces({ points: K === 1 ? hull : hullOf(p, true) }, { corners: faceCut, work: o.work }).pieces; shape = colliderDescs(R, parts, { place: false, scale: K })[0]; } catch (e) {
      if (e?.name === 'DaedalaError') throw e;   // (a budget of the caller's, o.work, run out: not the piece's doing)
      const flatToo = e?.code !== 'over_limit' && /no convex hull/.test(e?.message);
      if (!flatToo && !fallback) { e.message = `Piece ${k}: ${e.message}`; e.piece = k; throw e; }
      if (!flatToo && !fellBack.has(k)) fellBack.set(k, { piece: k, why: String(e?.message ?? e) });
      shape = R.ColliderDesc.convexHull(hull); parts = null;
    }
    if (parts?.length > 1 && !counted.has(k)) { counted.add(k); o.built?.(parts.length, parts.reduce((t, H) => t + H.V.length, 0), hull.length / 3, k); }
    if (!shape) { const e = new Error(`Piece ${k}, ${hull.length / 3} points, has no convex hull: it is flat or a single point.`); e.code = 'bad_geometry'; e.piece = k; throw e; }
    withDensity(shape, p.density ?? 1000).setFriction(p.friction ?? friction).setRestitution(p.restitution ?? restitution);
    if (p.groups !== undefined) shape.setCollisionGroups(p.groups);
    if (offset) shape.setTranslation(offset[0], offset[1], offset[2]);
    if (strength > 0) shape.setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS).setContactForceEventThreshold(strength);
    return world.createCollider(shape, body);
  };
  // (a piece in Rapier's units: its points times K, its density over K^3; r its farthest point from its centre)
  const inUnits = p => {
    const local = K === 1 ? p.local : Float32Array.from(p.local, x => x * K); let r = 0;
    for (let j = 0; j < local.length; j += 3) r = Math.max(r, Math.hypot(local[j], local[j + 1], local[j + 2]));
    return { ...p, local, metres: p.local, r, ...(K === 1 ? {} : { density: (p.density ?? 1000) / K ** 3 }) };
  };
  // (what the options keep of a body: its hull's area vectors for the air, the mass its pieces' hulls and densities give,
  // its farthest point from its centre of mass; ks its pieces)
  const membersOf = new Map();
  const infoOf = (body, ks) => {
    membersOf.set(body, ks); body.recomputeMassPropertiesFromColliders();
    const lc = body.localCom(), pts = []; let mass = 0, r = 0;
    for (const k of ks) {
      const col = colOf[k], t = col.translationWrtParent() ?? { x: 0, y: 0, z: 0 }, h = hullOf(pieces[k]);
      for (let j = 0; j < h.length; j += 3) { const x = h[j] + t.x, y = h[j + 1] + t.y, z = h[j + 2] + t.z; pts.push(x, y, z); r = Math.max(r, Math.hypot(x - lc.x, y - lc.y, z - lc.z)); }
      if (o.checks) { const f = convexHullFaces(Array.from({ length: h.length / 3 }, (_, j) => [h[j * 3], h[j * 3 + 1], h[j * 3 + 2]])); let v6 = 0; if (f) for (const [a, b, c] of f) v6 += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]); mass += (pieces[k].density ?? 1000) * Math.abs(v6) / 6; }
    }
    // (the faces in square metres, as the options take them: the points are in Rapier's units)
    return { faces: o.air ? hullAreaVectors(K === 1 ? pts : pts.map(x => x / K)) : null, mass: o.checks ? mass : 0, radius: r / K, name: `piece ${ks[0]}` };
  };
  const lowest = V => { for (let j = 1; j < V.length; j += 3) low = Math.min(low, V[j] / K); };
  // (a static mesh into Rapier's frame; with the position pass, its closed convex parts on a fixed body of their own)
  const staticIn = (V, I) => {
    const S = F.shift(V); lowest(S);
    if (X.pass) { const { parts } = meshParts(S, I); if (parts.length) X.addFixed(world.createRigidBody(R.RigidBodyDesc.fixed()), parts); }
    return S;
  };
  // a glued piece pushed harder than the glue holds leaves its body: a body of its own, moving as that point of the old one did
  const breakFree = k => {
    const body = bodyOf[k], col = colOf[k]; if (body.numColliders() < 2) return;
    const t = col.translation(), q = col.rotation(), lv = body.linvel(), av = body.angvel(), com = body.worldCom ? body.worldCom() : body.translation();
    const r = [t.x - com.x, t.y - com.y, t.z - com.z], vel = [lv.x + av.y * r[2] - av.z * r[1], lv.y + av.z * r[0] - av.x * r[2], lv.z + av.x * r[1] - av.y * r[0]];
    // (what touches a piece that breaks off: its contacts go with the piece's collider, so the checks cannot see them)
    if (X.on) world.contactPairsWith(col, other => { const b = other.parent(); if (b) X.external(b); });
    pieceOfHandle.delete(col.handle); world.removeCollider(col, true);
    const nb = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(t.x, t.y, t.z).setRotation(q).setLinvel(vel[0], vel[1], vel[2]).setAngvel(av).setLinearDamping(lin).setAngularDamping(ang));
    bodyOf[k] = nb; colOf[k] = colliderFor(k, nb, null); pieceOfHandle.set(colOf[k].handle, k); broken++; lastBroken.push(k);
    if (X.on) { X.addBody(nb, infoOf(nb, [k])); X.addBody(body, infoOf(body, (membersOf.get(body) ?? []).filter(j => j !== k))); }
  };
  return {
    world,
    addStatic(V, I) {
      V = staticIn(V, I);
      // (in a scaled world, Rapier's contacts along a triangle mesh's internal edges fixed (TriMeshFlags.FIX_INTERNAL_EDGES):
      // at 100 units a metre a block sliding over the diagonal of a slope's top face slid at 0.616 m/s, 0.640 with every
      // edition-3 option, against 0.590 known; fixed, 0.592. Not in an unscaled world, where it moves results a little)
      const desc = K !== 1 ? R.ColliderDesc.trimesh(V, I, R.TriMeshFlags.FIX_INTERNAL_EDGES) : R.ColliderDesc.trimesh(V, I);
      if (!desc) { const e = new Error('The static colliders could not be made into a triangle mesh.'); e.code = 'bad_geometry'; throw e; }
      return world.createCollider(desc.setFriction(friction).setRestitution(restitution));
    },
    // returns the new pieces' indices
    addPieces(list, { cluster = null, velocity = null, angular = null } = {}) {
      const first = pieces.length;
      for (const p of list) pieces.push(inUnits(p));
      const groups = new Map();
      list.forEach((_, j) => { const c = cluster ? cluster[j] : -1 - j; let a = groups.get(c); if (!a) groups.set(c, a = []); a.push(first + j); });
      for (const [c, members] of groups) {
        const o3 = [0, 1, 2].map(q => members.reduce((t, k) => t + pieces[k].c[q], 0) / members.length);
        const r3 = F.toR(o3), desc = R.RigidBodyDesc.dynamic().setTranslation(r3.x, r3.y, r3.z).setLinearDamping(lin).setAngularDamping(ang);
        const v = typeof velocity === 'function' ? velocity(c, members) : velocity;
        if (v) desc.setLinvel(v[0] * K, v[1] * K, v[2] * K);
        if (angular) desc.setAngvel({ x: angular[0], y: angular[1], z: angular[2] });
        const body = world.createRigidBody(desc);
        for (const k of members) { const p = pieces[k]; bodyOf[k] = body; originOf[k] = o3; colOf[k] = colliderFor(k, body, members.length > 1 ? p.c.map((x, q) => (x - o3[q]) * K) : null); pieceOfHandle.set(colOf[k].handle, k); for (let j = 1; j < p.local.length; j += 3) low = Math.min(low, p.local[j] / K + p.c[1] - F.O[1]); }
        if (X.on) X.addBody(body, infoOf(body, members));
      }
      if (strength > 0 && !events) events = new R.EventQueue(true);
      return Array.from({ length: list.length }, (_, j) => first + j);
    },
    // a ball (a projectile): a body of its own with a sphere for its collider; returns its piece index. ccd: its path between
    // steps is swept, so a fast one does not pass through a thin piece
    addSphere(c, radius, { density = 7850, velocity = null, groups, ccd = true, friction: f, restitution: e } = {}) {
      if (X.on) throw new Error('addSphere: not in a world with positionPass, fresh, keepMotion, air or checks, which take pieces with flat faces.');
      const k = pieces.length, r3 = F.toR(c);
      pieces.push({ local: new Float32Array(3), metres: new Float32Array(3), c: [...c], density: density / K ** 3, r: radius * K });
      const desc = R.RigidBodyDesc.dynamic().setTranslation(r3.x, r3.y, r3.z).setLinearDamping(lin).setAngularDamping(ang).setCcdEnabled(!!ccd).setCanSleep(false);
      if (velocity) desc.setLinvel(velocity[0] * K, velocity[1] * K, velocity[2] * K);
      const body = world.createRigidBody(desc), shape = R.ColliderDesc.ball(radius * K).setDensity(density / K ** 3).setFriction(f ?? friction).setRestitution(e ?? restitution);
      if (groups !== undefined) shape.setCollisionGroups(groups);
      bodyOf[k] = body; originOf[k] = [...c]; colOf[k] = world.createCollider(shape, body); pieceOfHandle.set(colOf[k].handle, k);
      return k;
    },
    // bonds between pieces, each its own body (bonds.js); each step their forces go on before the world steps. Returns the network
    addBonds(list, { damping, soften, groupOf } = {}) {
      if (K !== 1 || o.origin || X.on) throw new Error('addBonds: bonds work in metres about the world\'s origin, so not with scale or origin, nor with positionPass, fresh, keepMotion, air or checks.');
      if (bondNet) throw new Error('addBonds: this world has its bonds already; give them all in one list.');
      return bondNet = createBondNetwork(R, world, { bodyOf: k => bodyOf[k], colliderOf: k => colOf[k], groupOf, list, damping, soften });
    },
    get bonds() { return bondNet; },
    /** Rapier's body of piece k. */
    body(k) { return bodyOf[k]; },
    // pieces moved by hand (a dock's float that rides the tide): one kinematic body; returns their indices
    addKinematic(list) {
      const first = pieces.length;
      for (const p of list) pieces.push(inUnits(p));
      const ks = list.map((_, j) => first + j), o3 = [0, 1, 2].map(q => ks.reduce((t, k) => t + pieces[k].c[q], 0) / ks.length);
      const r3 = F.toR(o3), body = world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(r3.x, r3.y, r3.z));
      for (const k of ks) { bodyOf[k] = body; originOf[k] = o3; colOf[k] = colliderFor(k, body, pieces[k].c.map((x, q) => (x - o3[q]) * K)); pieceOfHandle.set(colOf[k].handle, k); }
      if (X.on) { X.addFixed(body); X.checks?.driver(body); }
      return ks;
    },
    // where a kinematic body should be by the next step (its origin is where its pieces' centres averaged when added)
    moveKinematic(k, position, rotation = null) { const b = bodyOf[k]; b.setNextKinematicTranslation(F.toR(position)); if (rotation) b.setNextKinematicRotation(rotation); },
    // a floating piece: sample points (in the piece's frame, about its centre), each standing for a slab of `volume` m^3 and
    // `height` m; water(x, z, t) gives the surface's height, flow(x, y, z, t) the water's velocity (optional). Each step every
    // point pushes up with the weight of the water its submerged share displaces (Archimedes) and drags toward the water's
    // velocity (linear and quadratic), applied where the point is, so the body also rolls and pitches.
    addFloater(k, { points, volumes, heights, water, flow = null, density = 1025, linearDrag = 0.8, quadraticDrag = 0.5 }) {
      const n = points.length / 3, V = typeof volumes === 'number' ? new Float32Array(n).fill(volumes) : Float32Array.from(volumes), Hh = typeof heights === 'number' ? new Float32Array(n).fill(heights) : Float32Array.from(heights);
      floaters.push({ k, P: Float32Array.from(points), V, H: Hh, water, flow, density, linearDrag, quadraticDrag, submerged: 0 });
      return floaters.length - 1;
    },
    // a piece in water that feels it as Swash does (water-forces.js): buoyancy of its hull cut by the surface, the slope's
    // push, pressure drag on its wet faces, added mass, the bobbing it loses, the blow of going in. water(x, z, t, y) gives the
    // water there (a waterPatch: level, slope, current, rise, bed, wet share); shape: 'hull' (its piece's convex hull, the
    // default) or { ball: radius }. A piece glued to others is refused (its body is several pieces). Returns its index.
    addWaterBody(k, { water, density = 1025, shape = 'hull' }) {
      const body = bodyOf[k]; if (body.numColliders() > 1) throw new Error(`addWaterBody: piece ${k} is glued to others; water bodies are single pieces.`);
      let sh;
      if (shape && shape.ball > 0) sh = ballShape(shape.ball);
      else {
        const L = hullOf(pieces[k], true), pts = []; for (let j = 0; j < L.length; j += 3) pts.push([L[j], L[j + 1], L[j + 2]]);
        const faces = convexHullFaces(pts); if (!faces) throw new Error(`addWaterBody: piece ${k} has no convex hull.`);
        sh = hullShape(faces);
      }
      // (submerged: null until the first step measures it, so a body that starts in the water is not slammed into it)
      waterBodies.push({ k, water, density, shape: sh, kind: shape?.ball > 0 ? 'ball' : 'hull', submerged: null, last: null });
      return waterBodies.length - 1;
    },
    /** Piece k's body's centre of mass now (m). */
    centreOf(k) { return F.fromR(bodyOf[k].worldCom()); },
    /** How far piece k's points reach from its centre (m). */
    reachOf(k) { return pieces[k].r / K; },
    /** What the water did to water body i on the last step: { submerged (m^3), part (0..1), wetness, lift, drag (N) }. */
    waterBody(i) {
      const b = waterBodies[i]; if (!b) throw new Error(`waterBody: no water body ${i} (there are ${waterBodies.length}).`);
      return { submerged: b.submerged ?? 0, part: b.last?.part ?? 0, wetness: b.last?.wetness ?? 0, lift: b.last?.lift ?? [0, 0, 0], drag: b.last?.drag ?? [0, 0, 0] };
    },
    /** How many water bodies there are. */
    get waterBodyCount() { return waterBodies.length; },
    // a line that only pulls (a mooring, a painter): from a point on piece k (in its frame, about its centre) to a fixed point in
    // the world (to: [x, y, z]) or to a point on another piece ({ piece, at }), no longer than `length`
    addRope(k, at, to, length) {
      const anchor1 = { x: (pieces[k].c[0] + at[0] - originOf[k][0]) * K, y: (pieces[k].c[1] + at[1] - originOf[k][1]) * K, z: (pieces[k].c[2] + at[2] - originOf[k][2]) * K };
      let body2, anchor2;
      if (Array.isArray(to)) { const r3 = F.toR(to); body2 = world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(r3.x, r3.y, r3.z)); anchor2 = { x: 0, y: 0, z: 0 }; }
      else { const j = to.piece; body2 = bodyOf[j]; anchor2 = { x: (pieces[j].c[0] + to.at[0] - originOf[j][0]) * K, y: (pieces[j].c[1] + to.at[1] - originOf[j][1]) * K, z: (pieces[j].c[2] + to.at[2] - originOf[j][2]) * K }; }
      roped.add(bodyOf[k]); if (!Array.isArray(to)) roped.add(body2);
      return world.createImpulseJoint(R.JointData.rope(length * K, anchor1, anchor2), bodyOf[k], body2, true);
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
        const lr = body.linvel(), lv = { x: lr.x / K, y: lr.y / K, z: lr.z / K }, av = body.angvel(), cr = body.worldCom ? body.worldCom() : body.translation(), cw = F.fromR(cr), com = { x: cw[0], y: cw[1], z: cw[2] };
        let sub = 0;
        for (let j = 0; j < f.V.length; j++) {
          const [x, y, z] = this.pointOf(f.k, [f.P[j * 3], f.P[j * 3 + 1], f.P[j * 3 + 2]]), level = f.water(x, z, clock);
          const frac = Math.min(1, Math.max(0, (level - y) / f.H[j] + 0.5));
          if (frac <= 0) continue;
          const vol = f.V[j] * frac; sub += vol;
          const r = [x - com.x, y - com.y, z - com.z], vp = [lv.x + av.y * r[2] - av.z * r[1], lv.y + av.z * r[0] - av.x * r[2], lv.z + av.x * r[1] - av.y * r[0]];
          const w = f.flow ? f.flow(x, y, z, clock) : [0, 0, 0], vr = [w[0] - vp[0], w[1] - vp[1], w[2] - vp[2]], sp = Math.hypot(...vr), L = Math.cbrt(f.V[j]);
          const k = f.density * vol * (f.linearDrag + f.quadraticDrag * sp / L);
          body.addForceAtPoint({ x: k * vr[0] * K, y: (f.density * G * vol + k * vr[1]) * K, z: k * vr[2] * K }, F.toR([x, y, z]), true);
        }
        f.submerged = sub;
      }
      // Swash's water forces on the water bodies, at their centres of mass now (metres, kg; Rapier's units K a metre)
      for (const b of waterBodies) {
        const body = bodyOf[b.k]; body.resetForces(true); body.resetTorques(true);
        const c = F.fromR(body.worldCom()), q = body.rotation(), lr = body.linvel(), av = body.angvel(), m = body.mass(), PI = body.principalInertia();
        const { x, y, z, w } = q, R = [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)];
        // (feelWater uses the inverse inertia's trace alone: the principal one, in kg m^2)
        const inv = [K * K / Math.max(PI.x, 1e-12), 0, 0, 0, K * K / Math.max(PI.y, 1e-12), 0, 0, 0, K * K / Math.max(PI.z, 1e-12)];
        const state = { p: c, R, v: [lr.x / K, lr.y / K, lr.z / K], w: [av.x, av.y, av.z], mass: m, invInertia: inv, kind: b.kind };
        const patch = b.water(c[0], c[2], clock, c[1]), f = feelWater(state, b.shape, patch, clock, b.density, G), st = waterStep(state, f, DT, b.submerged ?? f.submerged, patch, b.density, G);
        if (st.slam[0] || st.slam[1] || st.slam[2]) body.setLinvel({ x: lr.x + st.slam[0] * K, y: lr.y + st.slam[1] * K, z: lr.z + st.slam[2] * K }, true);
        if (st.angularKeep < 1) body.setAngvel({ x: av.x * st.angularKeep, y: av.y * st.angularKeep, z: av.z * st.angularKeep }, true);
        if (f.submerged > 0 || (b.submerged ?? 0) > 0) { body.addForce({ x: st.force[0] * K, y: st.force[1] * K, z: st.force[2] * K }, true); body.addTorque({ x: st.torque[0] * K * K, y: st.torque[1] * K * K, z: st.torque[2] * K * K }, true); }
        b.submerged = f.submerged; b.last = f;
      }
      clock += DT;
      if (bondNet) bondNet.apply(DT);
      if (!X.on && !events) { world.step(); return; }
      if (!started) { started = true; if (Number.isFinite(low)) X.datum(low); }
      X.before();
      world.step(events ?? undefined, stepHooks ?? undefined);
      if (events) {
        const hit = new Set();
        events.drainContactForceEvents(e => { if (e.totalForceMagnitude() < strength) return; for (const h of [e.collider1(), e.collider2()]) { const k = pieceOfHandle.get(h); if (k !== undefined) hit.add(k); } });
        for (const k of hit) breakFree(k);
      }
      X.after();
    },
    frame() { X.frame(); },
    options() { return X.report(); },
    // a piece's place: its collision shape's translation and rotation (the body's, with the piece's offset in it)
    transform(k) { const col = colOf[k], t = F.fromR(col.translation()); return { t: { x: t[0], y: t[1], z: t[2] }, q: col.rotation() }; },
    velocity(k) { const v = bodyOf[k].linvel(); return K === 1 ? v : { x: v.x / K, y: v.y / K, z: v.z / K }; },
    volume(k) { return colOf[k].volume ? colOf[k].volume() / K ** 3 : 0; },
    bodies() { return [...new Set(bodyOf)]; },
    // bodies at rest (slower than 1 cm/s) held up only by Rapier's predicted contacts, every contact of theirs a gap more
    // than tol (m): what holds them is a contact predicted ahead (0.02 of the size, or predictionDistance), not one they
    // touch. Bodies on a rope, kinematic or floating are left out. -> [{ piece (the first of the body's), gap (m), pieces }]
    restingOnAir(tol = 1e-4) {
      const out = [], by = new Map();
      bodyOf.forEach((b, k) => { let l = by.get(b); if (!l) by.set(b, l = []); l.push(k); });
      const floating = new Set([...floaters, ...waterBodies].map(f => bodyOf[f.k]));
      for (const [b, ks] of by) {
        if (!b.isDynamic() || roped.has(b) || floating.has(b)) continue;
        const v = b.linvel(); if (Math.hypot(v.x, v.y, v.z) / K > 0.01) continue;
        // (each pair's gap: the least of the distances its contacts read back, found when their points were and kept with
        // them, and a contact query's now, not exact for small shapes: machine.js restingOnAir)
        let gap = Infinity; const pairs = [], pred = world.integrationParameters.normalizedPredictionDistance * world.lengthUnit;
        for (const k of ks) world.contactPairsWith(colOf[k], other => pairs.push([colOf[k], other]));
        for (const [c, other] of pairs) {
          let n = 0, kept = Infinity; world.contactPair(c, other, m => { for (let i = 0; i < m.numContacts(); i++) { n++; kept = Math.min(kept, m.contactDist(i) / K); } });
          if (!n) continue;
          const sc = c.contactCollider(other, pred);
          gap = Math.min(gap, kept, sc ? sc.distance / K : Infinity);
        }
        if (Number.isFinite(gap) && gap > tol) out.push({ piece: ks[0], gap: +gap.toFixed(6), pieces: ks.length });
      }
      return out;
    },
    bodyCount() { return new Set(bodyOf).size; },
    asleep() { return this.bodies().filter(b => b.isSleeping()).length; },
    pieceCount: () => pieces.length,
    fallbacks: () => [...fellBack.values()],
    get broken() { return broken; }, get events() { return lastBroken; },
    free() { world.free(); },
  };
}
