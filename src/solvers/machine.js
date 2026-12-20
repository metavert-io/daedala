// Machines: chain reactions and contraptions on Rapier (WebAssembly). Bodies made of simple shapes and named materials,
// joints (hinges with limits, motors and friction, sliders, ball joints, welds, springs), ropes over pulleys and onto drums,
// gears and racks, fuses that a flame or a focused beam burns through, bellows that blow a jet of air, floating hulls,
// trigger boxes, and rules that say what happens when (release a body, cut a rope, start a motor, light a fuse). Every
// contact that strikes hard enough is recorded as a hit (who struck what, when, where, how hard), and stages are checked in
// order, so a scene can prove its machine works. Plain JavaScript with no three.js: the machine op runs it in Node (with
// the GPU couplings: liquid, sand and cloth) and a page can run one live (pass it the loaded Rapier module).
//
// createMachine(R, spec, { rate, work: { contacts, pieces, steps, shapes }, mem, room, built }) -> machine (work: counters,
// { add(n) }, that the contacts' colliders tried and the broken pieces' pairs and corners, and the planes of the shapes
// they are measured against, are counted on as the run goes, each step the colliders of the bodies awake and not fixed,
// and (shapes) the points made into hulls and the corners tried as hull shapes are cut: geo/limits.js workCounter; mem: an
// account, { reserve(n, what) }, that what the run keeps as it goes is counted on: its hits, events and loads; room():
// how many more colliders the machine may make, the most one hull may be cut into; built(parts, points, hullPoints, who):
// told of each hull cut into several parts, it may refuse them (over_limit)). spec (all optional but bodies):
//   gravity (9.81), rate (steps per second, 600), faceCut ('fixed': a fixed body's hull shapes cut where a face has more than
//   4 corners, as Rapier's contacts take 4 (solvers/colliders.js); 'all': every body's; 'none'), materials: { name: {
//   friction, restitution, rolling, density } } (added to
//   MACHINE_MATERIALS), bodies: [{ name, kind: 'dynamic' | 'fixed' | 'kinematic', at: [x, y, z], rotate: [x, y, z] degrees
//   (applied x, then y, then z, about the world's axes) or quat: [x, y, z, w], material, density, mass (kg: overrides
//   density), ccd (continuous collision, for small fast bodies), damping: [linear, angular], sleep (start asleep), velocity,
//   angular, gravityScale, rolling (rolling resistance coefficient, overriding the material's), radius (rolling radius, m),
//   breakable (N: its shapes are pieces glued together that break off when a contact pushes harder), float: { water }
//   (floats in that water: buoyancy on a grid of points), shapes: [{ box: [hx, hy, hz] | roundBox: [hx, hy, hz, r] (the
//   inner box grown by r; its mass by that whole volume) | sphere: r | cylinder: [halfHeight, r] | capsule: [halfHeight, r]
//   | cone: [halfHeight, r] | hull: [x, y, z, ...] | mesh: { vertices, indices } (fixed bodies), at, rotate | quat (in the
//   body's frame; cylinders, capsules and cones stand along the body's y), material, density, mass (kg: this shape's,
//   whatever its volume), sensor (no mass, unless all its body's shapes are sensors), name }] }]
//   joints: [{ name, kind: 'hinge' | 'slider' | 'ball' | 'weld' | 'spring', a, b (a body, or omitted: the world), at: [x, y, z]
//     (the world point the joint is at, at the start), axis: [x, y, z] (world, at the start), limits: [lo, hi] (degrees for
//     hinges, metres for sliders, from the starting pose), motor: { speed (degrees a second for a hinge, not radians; m/s for
//     a slider), force } | { target (degrees, m), stiffness, damping },
//     friction (N m for a hinge, N for a slider: Coulomb friction in the joint), damping (viscous, N m s per radian: a
//     governor's fly; for springs, the spring's), rest, stiffness }]
//   ropes: [{ name, ends: [end, end], over: [[x, y, z], ...] (fixed pulley points it runs over), length (default: as laid at
//     the start), slack (m added), stiffness (N/m: the rope's stretch; default stiff), strength (N: it snaps past this) }],
//     an end: { body, at: [x, y, z] (a world point at the start, fixed to the body) } | { world: [x, y, z] } |
//     { drum: body, radius, axis: [x, y, z] (world), wrap: 1 | -1 (turning the drum about its axis winds the rope on) }
//   gears: [{ name, a, b, ratio }]: b turns ratio times as fast as a about their hinges' axes (negative: the other way, as
//     two spur wheels in mesh); racks: [{ name, gear, rack, radius, axis: [x, y, z] (the rack's way), sign }]
//   fuses: [{ name, rope, at: [x, y, z] (the point on the string that heats), diameter (m), material: 'cotton' | 'linen' |
//     'hemp' | 'paper', burn (s from ignition to parting), losses (W/m^2 K to the room's air, 25) }]
//   heat: [{ name, kind: 'flame', body, at (world at the start; moves with the body), temperature (K), radius, height } |
//     { name, kind: 'flux', at, flux (W/m^2 at the centre), radius, on (false: off until a rule turns it on) }]
//   bellows: [{ name, joint (the hinge between the boards), length, width (m: the boards), nozzle: { body, at, dir,
//     diameter } }]: closing the boards drives air out of the nozzle (Q = -dV/dt, V = L^2 W sin(theta) / 2), a jet whose
//     back-pressure resists them; jetAt(name, x, y, z) is the air's velocity anywhere (a round turbulent jet)
//   water: [{ name, min, max (the water's box), level, density }]: bodies with float: { water: name } float in it
//   triggers: [{ name, at, box: [hx, hy, hz], body (it moves with that body) }]
//   rules: [{ name, when, do: [action, ...], once (true) }], stages: [{ name, when, done, window: [t0, t1], title, ... }]
//   measures: [{ name, kind: 'height' | 'x' | 'z' | 'moved' | 'turned' | 'speed' | 'angle' | 'turns' (a hinge's whole turns,
//     counted past one) | 'rope' | 'tension', of }]
//   events: { hit (N s: the least impulse recorded as a hit, 1e-4), gap (s a pair must have been apart, 0.05), from (s: none
//     before this, while things set down settle, 0.05) }
// Conditions (when, done): { at: t } | { contact: [a, b | '*'] } | { hit: [a, b | '*'], impulse } | { inside: [trigger, body] }
//   | { below: [body, y] } | { above: [body, y] } | { moved: [body, m] } | { turned: [body, deg] } | { speed: [body, m/s] }
//   | { angle: [joint, '>' | '<', deg] } | { rope: [name, 'cut' | 'taut' | 'slack'] } | { fuse: [name, 'lit' | 'parted'] }
//   | { rule: name } | { stage: name } | { measure: [name, '>' | '<', value] } | { started: coupling } | { all: [...] }
//   | { any: [...] } | { after: [condition, s] } (s seconds after it first held)
// Actions: { release: body | [bodies] } | { fix } | { wake } | { cut: rope | joint } | { move: { body, by, rotate, seconds,
//   ease } } (kinematic) | { motor: { joint, ... } } | { unlock: joint } | { heat: name, on } | { impulse: { body, J, at } }
//   | { start: coupling } | { stop: coupling } | { load: { body, mass, over, at } } (weight added over seconds at a point:
//   a stand-in)
// -> { step(), run(seconds, onFrame), time, steps, bodies, body(name), pose(name) -> { p, q }, parts (what tracks record: a
//   body, or each piece of a breakable one), partPose(k), setLoad(name, { force, torque }, source) (held until changed: the
//   couplings' pushes, one per source),
//   jetAt, ropeGeometry(name), hits, events, couplings, stages, report(), free(), world, near(lo, hi, exclude) and
//   probe(p, radius, near) (the colliders a sphere at p reaches: [{ body, n, depth, at }]: cloth and ropes' contacts),
//   ownerOf(collider) }
// spec.joined: [[a, b] | { a, b }]: pairs of bodies made to touch, which never collide with each other.
// spec.positionPass, fresh, keepMotion, air, checks: rigid-motion.js's options, each off unless given (position-pass.js,
// air-drag.js, bake-checks.js); what they measured is report().options, and frame() closes a frame of the motion measured.
// spec.pieceContacts: a breakable body's pieces, once any has broken off, are also kept out of each other and of what
// they meet by their hulls' own planes (Rapier's contacts between small thin hulls can miss an overlap).
// A shape may carry massGroup (a name) and its body massGroups: { name: kg }: that mass shared among the group's colliders by
// volume (a drawn piece made into several colliders keeps the mass it was given).
import { shapeSdf, surfacePoints } from './shape-sdf.js';
import { colliderPieces, colliderDescs, withDensity, COLLIDER_RULES } from './colliders.js';
import { createRigidOptions } from './rigid-motion.js';
import { hullAreaVectors, DRAG_COEFFICIENTS, AIR } from './air-drag.js';
import { convexHullFaces } from './hull.js';
const DEG = Math.PI / 180;

// ---------------------------------------------------------------- small vector and quaternion helpers ([x, y, z], [x, y, z, w])
export const vadd = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const vsub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const vscale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const vdot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const vcross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const vlen = a => Math.hypot(a[0], a[1], a[2]);
export const vnorm = a => { const l = vlen(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
export const qmul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
export const qinv = q => [-q[0], -q[1], -q[2], q[3]];
export const qrot = (q, v) => { const u = [q[0], q[1], q[2]], t = vscale(vcross(u, v), 2); return vadd(vadd(v, vscale(t, q[3])), vcross(u, t)); };
export const qaxis = (axis, rad) => { const n = vnorm(axis), s = Math.sin(rad / 2); return [n[0] * s, n[1] * s, n[2] * s, Math.cos(rad / 2)]; };
// degrees about the world's x, then y, then z
export const qeuler = ([x = 0, y = 0, z = 0]) => qmul(qaxis([0, 0, 1], z * DEG), qmul(qaxis([0, 1, 0], y * DEG), qaxis([1, 0, 0], x * DEG)));
export const qnorm = q => { const l = Math.hypot(...q) || 1; return q.map(c => c / l); };
const V = o => [o.x, o.y, o.z], Q = o => [o.x, o.y, o.z, o.w], RV = a => ({ x: a[0], y: a[1], z: a[2] }), RQ = a => ({ x: a[0], y: a[1], z: a[2], w: a[3] });

// Materials: Coulomb friction, restitution, rolling resistance (a coefficient: the resisting force over the load, as a wheel
// or a ball on that surface), density (kg/m^3). Invented generic values within the ranges handbooks give.
export const MACHINE_MATERIALS = {
  steel: { friction: 0.35, restitution: 0.55, rolling: 0.0015, density: 7850 },
  iron: { friction: 0.45, restitution: 0.35, rolling: 0.002, density: 7200 },
  brass: { friction: 0.35, restitution: 0.5, rolling: 0.0015, density: 8500 },
  copper: { friction: 0.4, restitution: 0.4, rolling: 0.002, density: 8900 },
  oak: { friction: 0.45, restitution: 0.4, rolling: 0.004, density: 720 },
  pine: { friction: 0.5, restitution: 0.35, rolling: 0.005, density: 480 },
  birch: { friction: 0.45, restitution: 0.45, rolling: 0.004, density: 650 },
  felt: { friction: 0.8, restitution: 0.05, rolling: 0.06, density: 300 },
  cork: { friction: 0.7, restitution: 0.25, rolling: 0.02, density: 240 },
  rubber: { friction: 0.9, restitution: 0.7, rolling: 0.01, density: 1100 },
  ceramic: { friction: 0.45, restitution: 0.35, rolling: 0.003, density: 2300 },
  terracotta: { friction: 0.6, restitution: 0.2, rolling: 0.006, density: 1900 },
  glass: { friction: 0.3, restitution: 0.45, rolling: 0.002, density: 2500 },
  wax: { friction: 0.4, restitution: 0.1, rolling: 0.02, density: 950 },
  paper: { friction: 0.5, restitution: 0.1, rolling: 0.03, density: 800 },
  leather: { friction: 0.6, restitution: 0.1, rolling: 0.03, density: 900 },
  linen: { friction: 0.6, restitution: 0.05, rolling: 0.05, density: 1500 },
};
// String and paper for fuses: density (kg/m^3 of the twisted string), specific heat (J/kg K), ignition temperature (K, piloted:
// a flame nearby), burn (s from ignition to parting for a 1.5 mm string; scales with the diameter)
export const FUSE_MATERIALS = {
  cotton: { density: 800, heat: 1300, ignite: 530, burn: 1.4, absorb: 0.7 },
  linen: { density: 850, heat: 1300, ignite: 540, burn: 1.6, absorb: 0.65 },
  hemp: { density: 750, heat: 1350, ignite: 520, burn: 1.8, absorb: 0.7 },
  paper: { density: 700, heat: 1400, ignite: 506, burn: 0.8, absorb: 0.6 },
};
export const SIGMA = 5.670374e-8;
// A thin string in hot gas or under a beam (lumped: a string a millimetre or two thick heats through in a fraction of a
// second): rho c (pi d^2 / 4) dT/dt = pi d [h (Tg - T) + eps sigma (Tg^4 - T^4)] + d alpha q - pi d h0 (T - T0) per metre,
// so dT/dt = 4 / (rho c d) [h (Tg - T) + eps sigma (Tg^4 - T^4) + alpha q / pi - h0 (T - T0)].
// fuseRate({ T, Tg, h, eps, flux, absorb, h0, T0, density, heat, diameter }) -> dT/dt (K/s)
export function fuseRate({ T, Tg = 0, h = 0, eps = 0, flux = 0, absorb = 0.7, h0 = 25, T0 = 293, density, heat, diameter }) {
  const gas = Tg > 0 ? h * (Tg - T) + eps * SIGMA * (Tg ** 4 - T ** 4) : 0;
  return 4 / (density * heat * diameter) * (gas + absorb * flux / Math.PI - h0 * (T - T0));
}
// The time a string in gas at Tg (convection h only, no losses) takes to reach T1 from T0: tau ln((Tg - T0) / (Tg - T1)),
// tau = rho c d / (4 h): the known answer fuses are checked against.
export const fuseIgnitionTime = ({ Tg, T0 = 293, T1, h, density, heat, diameter }) => (density * heat * diameter / (4 * h)) * Math.log((Tg - T0) / (Tg - T1));

// A round turbulent jet (Pope, Turbulent Flows, ch. 5): the centreline speed falls as u0 B d / x past the potential core
// (B = 5.8; d the nozzle's diameter), and the speed across it is Gaussian with a half-width of 0.094 x.
export function jetVelocity(u0, d, x, r) {
  if (!(u0 > 0) || x <= 0) return 0;
  const B = 5.8, uc = u0 * Math.min(1, B * d / x), half = Math.max(0.094 * x, d / 2);
  return uc * Math.exp(-Math.LN2 * (r / half) ** 2);
}

const fail = (msg, hint) => { const e = new Error(msg); e.code = 'bad_machine'; if (hint) e.hint = hint; throw e; };
const isVec = (v, n = 3) => Array.isArray(v) && v.length === n && v.every(Number.isFinite);

export function createMachine(R, spec, opts = {}) {
  const rate = opts.rate ?? spec.rate ?? 600, dt = 1 / rate, G = spec.gravity ?? 9.81;
  // (scale: Rapier's world in K units a metre (spec.scale, 1): positions, lengths and speeds go in times K and come out over
  // it (PW, PR), forces and impulses times K, torques and turning impulses times K^2 (TR), densities over K^3 so masses stay
  // in kg; a body's inverse inertia comes out times K^2. Rapier's contacts between hulls under about 0.02 of its units
  // across go wrong, and a machine's parts are centimetres)
  const K = spec.scale ?? 1, K2 = K * K;
  const PW = o => (K === 1 ? V(o) : [o.x / K, o.y / K, o.z / K]), PR = a => (K === 1 ? RV(a) : { x: a[0] * K, y: a[1] * K, z: a[2] * K }), TR = a => (K === 1 ? RV(a) : { x: a[0] * K2, y: a[1] * K2, z: a[2] * K2 });
  const world = new R.World({ x: 0, y: -G * K, z: 0 });
  world.timestep = dt;
  // contact tolerances scale with the length unit: a machine's parts are centimetres, not metres
  world.lengthUnit = (spec.lengthUnit ?? 0.05) * K;
  // (predictionDistance, m: how far apart two shapes may be and still get a contact; Rapier's own 0.02 of the length unit
  // when not given)
  if (spec.predictionDistance != null) world.integrationParameters.normalizedPredictionDistance = spec.predictionDistance * K / world.lengthUnit;
  if (spec.iterations) world.numSolverIterations = spec.iterations;
  const mats = { ...MACHINE_MATERIALS, ...(spec.materials ?? {}) };
  const matOf = name => { if (name === undefined) return mats.oak; const m = mats[name]; if (!m) fail(`No material '${name}'.`, `Materials: ${Object.keys(mats).join(', ')}; add your own in spec.materials.`); return m; };
  const queue = new R.EventQueue(true);
  // (the options round each step, rigid-motion.js: off unless the spec asks)
  // (the position pass leaves alone the pairs made to touch, spec.joined, as Rapier's contacts do: a body's name from its
  // first collider's owner, a broken piece's its body's)
  const nameOfRb = rb => { for (let c = 0; c < rb.numColliders(); c++) { const own = colOwner.get(rb.collider(c).handle); if (own) return own.body.name; } return null; };
  const joinedRbs = (a, b) => { if (!joinedPairs.size) return false; const x = nameOfRb(a), y = nameOfRb(b); return !!x && !!y && x !== y && joinedPairs.has(pairKey(x, y)); };
  const X = createRigidOptions(R, world, { K, dt, gravity: G, positionPass: spec.positionPass, fresh: spec.fresh, keepMotion: spec.keepMotion, air: spec.air, checks: spec.checks, skipPair: joinedRbs });
  const evCfg = { hit: spec.events?.hit ?? 1e-4, gap: spec.events?.gap ?? 0.05, from: spec.events?.from ?? 0.05 };

  // ---------------------------------------------------------------- bodies
  const bodies = [], byName = new Map(), colOwner = new Map();   // collider handle -> { body, shape }
  const getBody = (name, what) => { const b = byName.get(name); if (!b) fail(`${what ?? 'A rule'} names a body '${name}' the machine does not have.`, `Bodies: ${[...byName.keys()].slice(0, 40).join(', ')}${byName.size > 40 ? ', ...' : ''}.`); return b; };
  const kinds = { dynamic: () => R.RigidBodyDesc.dynamic(), fixed: () => R.RigidBodyDesc.fixed(), kinematic: () => R.RigidBodyDesc.kinematicPositionBased() };
  const kU = x => x * K;   // (scale: sizes and places in Rapier's units, K a metre)
  // (each hull shape's parts, made once, by its body and index: a piece broken off is made again from them, nothing cut,
  // counted or held to the room left again; two shapes sharing one hull are each made and counted)
  const partsOf = new Map();
  const shapeDesc = (s, bodyKind, who = 'A shape', key = null) => {
    if (s.box) return R.ColliderDesc.cuboid(...s.box.map(kU));
    if (s.roundBox) return R.ColliderDesc.roundCuboid(...s.roundBox.map(kU));
    if (s.sphere !== undefined) return R.ColliderDesc.ball(kU(s.sphere));
    if (s.cylinder) return R.ColliderDesc.cylinder(...s.cylinder.map(kU));
    if (s.capsule) return R.ColliderDesc.capsule(...s.capsule.map(kU));
    if (s.cone) return R.ColliderDesc.cone(...s.cone.map(kU));
    // (a hull as the shared builder makes it (solvers/colliders.js): its own corners, cut where a face has more than 4 corners
    // or it is long and thin, one compound collider of the pieces, in Rapier's units, placed and turned as the shape says)
    if (s.hull) {
      // (a hull flatter than the builder takes, a few micrometres: a piece of a cut mesh lying in the cut; Rapier's hull of it, as
      // before, a collider of next to no volume)
      let pieces;
      // (faces of more than 4 corners cut on fixed bodies' hulls, what things rest on; a moving body's only with faceCut
      // 'all': the pot's shards in a bench machine, cut into compounds of thin parts at 1 unit a metre, struck the bench
      // and went 11.8 mm into it, against 3.7 mm uncut)
      const cut = spec.faceCut ?? 'fixed';
      // (what the builder refuses names the body and shape: over_limit as it is, anything else as bad_machine; only a hull
      // flatter than it takes is given to Rapier's own hull, as the rigid world does)
      // (what cutting it makes is counted as it is made: the work on opts.work.shapes, and the parts and their points told to
      // opts.built, which may refuse them: past the machine's colliders or its memory)
      pieces = key !== null ? partsOf.get(key) : undefined;
      if (pieces === undefined) {
        const most = opts.room ? Math.max(1, Math.min(COLLIDER_RULES.pieces, opts.room())) : COLLIDER_RULES.pieces;
        try { ({ pieces } = colliderPieces({ points: s.hull }, { corners: cut === 'all' || (cut === 'fixed' && bodyKind === 'fixed'), work: opts.work?.shapes, most })); } catch (e) {
          // (a budget the caller counts on, WORK_LIMITS.machineShapes, run out: that error, the shape named; the builder's own
          // limit, its pieces, or the machine's room for colliders where that was what it hit)
          if (e?.name === 'DaedalaError') { e.message = `${who}: ${e.message}`; throw e; }
          if (e?.code === 'over_limit') throw Object.assign(new Error(`${who}: ${e.message}${/makes more than/.test(e.message) && most < COLLIDER_RULES.pieces ? ` The machine has room for ${most} more (MACHINE_LIMITS.colliders).` : ''}`), { code: 'over_limit', hint: e.hint });
          if (!/no convex hull/.test(e?.message ?? '')) return fail(`${who}: ${e?.message ?? e}`, e?.hint);
          pieces = null;
        }
        if (key !== null) partsOf.set(key, pieces);
        if (pieces?.length > 1) opts.built?.(pieces.length, pieces.reduce((t, H) => t + H.V.length, 0), s.hull.length / 3, who);
      }
      if (pieces === null) { const d = R.ColliderDesc.convexHull(Float32Array.from(s.hull, kU)); if (!d) fail(`${who}: a hull shape has no convex hull (flat, or fewer than four points).`); return d; }
      try { return colliderDescs(R, pieces, { place: false, scale: K })[0]; } catch (e) { if (e?.code !== 'bad_geometry') throw e; return fail(`${who}: ${e.message}`, e.hint); }
    }
    // (a triangle mesh in a scaled world with its internal edges fixed, as the rigid world's statics: rigid.js addStatic)
    if (s.mesh) { if (bodyKind !== 'fixed') fail('A mesh shape is for fixed bodies (scenery); give moving bodies boxes, spheres, cylinders, capsules or hulls.'); return K !== 1 ? R.ColliderDesc.trimesh(Float32Array.from(s.mesh.vertices, kU), Uint32Array.from(s.mesh.indices), R.TriMeshFlags.FIX_INTERNAL_EDGES) : R.ColliderDesc.trimesh(Float32Array.from(s.mesh.vertices, kU), Uint32Array.from(s.mesh.indices)); }
    fail(`A shape has none of box, roundBox, sphere, cylinder, capsule, cone, hull or mesh: ${JSON.stringify(Object.keys(s))}.`);
  };
  const pointsOf = flat => { const o = []; for (let i = 0; i < flat.length; i += 3) o.push([flat[i], flat[i + 1], flat[i + 2]]); return o; };
  // a collider's owner: its body, its shape, its reaches, and its shape's own distance function (shape-sdf.js), made the
  // first time a contact or the audit asks for it (a run that never asks makes none: a hull's planes are a quickhull)
  const ownerOf = (body, shape, sh, extra) => { let f; return { body, shape, r: shapeRadius(sh), rs: shapeRadius({ ...sh, at: undefined }), ...extra, get sdf() { return f === undefined ? (f = shapeSdf(sh)) : f; } }; };
  // (the work contacts and broken pieces do as the run goes, each counted: opts.work = { contacts, pieces }, each { add(n) };
  // and what the run keeps as it goes, its hits, events and loads, about 64 values each, on opts.mem)
  const workContacts = opts.work?.contacts ?? null, workPieces = opts.work?.pieces ?? null, workSteps = opts.work?.steps ?? null, keep = opts.mem ? (what => opts.mem.reserve(64, what)) : null;
  // a shape's reach from its body's origin (a bound, for culling)
  const shapeRadius = s => {
    const at = vlen(s.at ?? [0, 0, 0]);
    if (s.box) return at + vlen(s.box);
    if (s.roundBox) return at + vlen(s.roundBox.slice(0, 3)) + s.roundBox[3];
    if (s.sphere !== undefined) return at + s.sphere;
    if (s.cylinder) return at + Math.hypot(...s.cylinder);
    if (s.capsule) return at + s.capsule[0] + s.capsule[1];
    if (s.cone) return at + Math.hypot(...s.cone);
    const v = s.hull ?? s.mesh?.vertices; let r = 0; if (v) for (let i = 0; i < v.length; i += 3) r = Math.max(r, Math.hypot(v[i], v[i + 1], v[i + 2]));
    return r;
  };
  // (a body's shapes that carry its mass: all but its sensors, a trigger volume not being matter; a body that is all sensors
  // carries its mass on them, as before)
  const massive = (b, s) => !s.sensor || b.shapes.every(x => x.sensor);
  // (a rounded box's own volume: its inner box grown by the rounding, as Rapier's round cuboid is (half-extents x, y, z and
  // the radius r), whose mass Rapier takes from the inner box alone, a third of it for a cube rounded by half its size)
  const roundBoxVolume = ([x, y, z, r]) => 8 * x * y * z + 8 * r * (x * y + y * z + z * x) + 2 * Math.PI * r * r * (x + y + z) + 4 / 3 * Math.PI * r ** 3;
  // (a rounded box with a half-extent of 0, a rounded plate, rod or ball: Rapier's inner box has no volume, and its
  // inertia, scaled to any mass, is none, so it would never turn. Its own principal inertias for mass m, in Rapier's units:
  // the second moments of its core, face slabs, edge quarter-cylinders and corner eighth-balls, exactly. One with a radius
  // of 0 as well has no volume at all, so no mass: it is left to Rapier, as any other shape is)
  const flatRoundBox = s => !!s.roundBox && s.roundBox.slice(0, 3).some(v => !(v > 0)) && roundBoxVolume(s.roundBox) > 0;
  const roundBoxInertia = ([x, y, z, r], m) => {
    const h = [x, y, z], A = Math.PI * r * r / 4, V = roundBoxVolume([x, y, z, r]), S = [0, 0, 0];
    if (!(V > 0) || !(m > 0)) return { x: 0, y: 0, z: 0 };
    for (let k = 0; k < 3; k++) {
      const a = h[k], o = h.filter((_, j) => j !== k), [p, q] = o;
      S[k] = 8 / 3 * a ** 3 * p * q                                                     // the core
        + 8 * p * q * ((a + r) ** 3 - a ** 3) / 3                                       // the two slabs across this axis
        + 2 * r * 2 * q * (2 * a ** 3 / 3) + 2 * r * 2 * p * (2 * a ** 3 / 3)           // the four slabs along it
        + 4 * 2 * (p + q) * (a * a * A + 2 * a * r ** 3 / 3 + Math.PI * r ** 4 / 16)    // the edges across it, off its axis
        + 4 * A * (2 * a ** 3 / 3)                                                      // the edges along it
        + 8 * (a * a * Math.PI * r ** 3 / 6 + 2 * a * Math.PI * r ** 4 / 16 + Math.PI * r ** 5 / 30);   // the corners
    }
    return { x: m * (S[1] + S[2]) / V * K * K, y: m * (S[0] + S[2]) / V * K * K, z: m * (S[0] + S[1]) / V * K * K };
  };
  // (a collider's mass set to kg: a flat rounded box's with its own inertia, any other's as Rapier scales its shape's)
  const massTo = (c, s, kg) => { if (flatRoundBox(s)) c.setMassProperties(kg, { x: 0, y: 0, z: 0 }, roundBoxInertia(s.roundBox, kg), { x: 0, y: 0, z: 0, w: 1 }); else c.setMass(kg); };
  const makeCollider = (b, s, rb, offset = null, i = null) => {
    const m = matOf(s.material ?? b.material), d = shapeDesc(s, b.kind, `Body '${b.name}'${i !== null ? ` shape ${i}` : ''}${s.name ? ` ('${s.name}')` : ''}`, i !== null ? `${b.name}\u0000${i}` : null);
    const p = offset ?? s.at ?? [0, 0, 0], q = s.quat ? qnorm(s.quat) : s.rotate ? qeuler(s.rotate) : [0, 0, 0, 1];
    d.setTranslation(...p.map(kU)).setRotation(RQ(q)).setFriction(s.friction ?? b.friction ?? m.friction).setRestitution(s.restitution ?? b.restitution ?? m.restitution);
    // (a hull's mass from its exact volume: the builder's mass guard, and a rounded box's from its own; densities over K^3
    // so masses stay in kg. A sensor of a body with solid shapes has none)
    if (s.roundBox) d.exactVolume = roundBoxVolume(s.roundBox) * K ** 3;
    if (massive(b, s)) withDensity(d, (s.density ?? b.density ?? m.density ?? 1000) / K ** 3); else d.setDensity(0);
    if (massive(b, s) && flatRoundBox(s)) { const kg = (s.density ?? b.density ?? m.density ?? 1000) / K ** 3 * d.exactVolume; d.setMassProperties(kg, { x: 0, y: 0, z: 0 }, roundBoxInertia(s.roundBox, kg), { x: 0, y: 0, z: 0, w: 1 }); }
    if (s.sensor) d.setSensor(true);
    else d.setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS).setContactForceEventThreshold(0);
    return world.createCollider(d, rb);
  };
  for (const b of spec.bodies ?? []) {
    if (!b?.name || byName.has(b.name)) fail(`Every body needs a name of its own (${b?.name ? `'${b.name}' is used twice` : 'one has none'}).`);
    if (!isVec(b.at ?? [0, 0, 0])) fail(`Body '${b.name}': at must be [x, y, z].`);
    const kind = b.kind ?? 'dynamic';
    if (!kinds[kind]) fail(`Body '${b.name}': kind '${kind}' is not dynamic, fixed or kinematic.`);
    const q0 = b.quat ? qnorm(b.quat) : qeuler(b.rotate ?? [0, 0, 0]), p0 = (b.at ?? [0, 0, 0]).slice();
    const desc = kinds[kind]().setTranslation(...p0.map(x => x * K)).setRotation(RQ(q0));
    if (b.ccd) desc.setCcdEnabled(true);
    if (b.damping) desc.setLinearDamping(b.damping[0] ?? 0).setAngularDamping(b.damping[1] ?? 0);
    if (b.gravityScale !== undefined) desc.setGravityScale(b.gravityScale);
    if (b.velocity) desc.setLinvel(...b.velocity.map(x => x * K));
    if (b.angular) desc.setAngvel(RV(b.angular));
    if (b.sleep) desc.setSleeping(true);
    if (b.canSleep === false) desc.setCanSleep(false);
    // (a toy boat on a keel in a slot, a carriage that may only turn about one axis: the motions a body is allowed)
    if (b.rotations) desc.enabledRotations(...b.rotations);
    if (b.translations) desc.enabledTranslations(...b.translations);
    const rb = world.createRigidBody(desc);
    if (!(b.shapes?.length)) fail(`Body '${b.name}' has no shapes.`);
    const entry = { name: b.name, index: bodies.length, kind, spec: b, rb, p0, q0, cols: [], pieces: null, mat: b.material ?? 'oak' };
    // (a shape's mass, kg, sets its density from its volume: a vessel's walls drawn thin but made thick for the water)
    // (the shapes whose mass was set so, not from their density: a piece of them broken off carries the mass it had)
    entry.massSet = new Set();
    // (each collider's volume as its mass was made: its density times the builder's exact volume (the mass guard), so Rapier's
    // own volume, which can lose a thin hull's fold, 17 % of a 3 mm plate's, is not what a set mass is spread by)
    const vols = [];
    // (with density 0, a rounded box's own volume all the same, not Rapier's of its inner box)
    b.shapes.forEach((s, i) => {
      const c = makeCollider(b, s, rb, null, i), rho = (s.density ?? b.density ?? matOf(s.material ?? b.material).density ?? 1000) / K ** 3;
      vols.push(rho > 0 ? c.mass() / rho : s.roundBox ? roundBoxVolume(s.roundBox) * K ** 3 : c.volume());
      if (s.mass > 0 && vols[i] > 0 && massive(b, s)) { massTo(c, s, s.mass); entry.massSet.add(i); }
      entry.cols.push(c); colOwner.set(c.handle, ownerOf(entry, i, s));
    });
    // (a drawn piece's mass shared among the colliders made from it, by volume: shapes with the same massGroup, and the
    // body's massGroups: { group: kg })
    if (b.massGroups) for (const [gname, kg] of Object.entries(b.massGroups)) {
      const is = b.shapes.map((_, i) => i).filter(i => b.shapes[i].massGroup === gname && massive(b, b.shapes[i]) && vols[i] > 0), vol = is.reduce((a, i) => a + vols[i], 0);
      if (vol > 0 && kg > 0) for (const i of is) { massTo(entry.cols[i], b.shapes[i], kg * vols[i] / vol); entry.massSet.add(i); }
    }
    // (whatever kind it starts as: a body fixed or kinematic now may be let go by a rule)
    if (b.mass > 0) {
      const vol = vols.reduce((a, v, i) => a + (massive(b, b.shapes[i]) ? v : 0), 0);
      if (vol > 0) entry.cols.forEach((c, i) => { if (massive(b, b.shapes[i]) && vols[i] > 0) { massTo(c, b.shapes[i], b.mass * vols[i] / vol); entry.massSet.add(i); } });
    }
    const mm = matOf(b.material);
    entry.rolling = b.rolling ?? mm.rolling ?? 0;
    entry.radius = b.radius ?? (b.shapes.length === 1 && b.shapes[0].sphere !== undefined ? b.shapes[0].sphere : 0);
    // (a breakable body's pieces: one a shape, or, when its shapes say which piece they belong to (piece: i, a piece made of
    // several convex parts), one a group of them)
    if (b.breakable > 0) {
      if (b.shapes.some(s => s.piece !== undefined)) {
        const groups = new Map();
        b.shapes.forEach((s, i) => { const k = s.piece ?? `s${i}`; let g = groups.get(k); if (!g) groups.set(k, g = { cols: [], idx: [], name: s.name ?? `${b.name}.${k}` }); g.cols.push(entry.cols[i]); g.idx.push(i); });
        entry.pieces = [...groups.values()].map(g => ({ col: g.cols[0], cols: g.cols, idx: g.idx, rb, free: false, name: g.name }));
      } else entry.pieces = b.shapes.map((s, i) => ({ col: entry.cols[i], rb, free: false, name: s.name ?? `${b.name}.${i}` }));
    }
    bodies.push(entry); byName.set(b.name, entry);
  }
  // ---------------------------------------------------------------- pairs made to touch (spec.joined: a pin in its bracket, a
  // lever hinged in a tap): no contacts between them (a joint holds them), filtered by Rapier's hooks on their colliders only
  const joinedPairs = new Set();
  for (const j of spec.joined ?? []) { const [a, b] = Array.isArray(j) ? j : [j.a, j.b]; if (byName.has(a) && byName.has(b)) joinedPairs.add(a < b ? `${a}|${b}` : `${b}|${a}`); }
  const hooks = joinedPairs.size ? {
    filterContactPair: (c1, c2) => { const a = colOwner.get(c1)?.body.name, b = colOwner.get(c2)?.body.name; return a && b && joinedPairs.has(a < b ? `${a}|${b}` : `${b}|${a}`) ? null : R.SolverFlags.COMPUTE_IMPULSE; },
    filterIntersectionPair: () => true,
  } : null;
  if (hooks) for (const k of joinedPairs) for (const name of k.split('|')) for (const c of byName.get(name).cols) c.setActiveHooks(R.ActiveHooks.FILTER_CONTACT_PAIRS);
  const pose = e => ({ p: PW(e.rb.translation()), q: Q(e.rb.rotation()) });
  // Contacts for things the rigid world does not hold itself (cloth points, a rope's beads). near(lo, hi, exclude): the
  // colliders whose bounds meet the box lo-hi (body names in exclude left out), each with where it is now and how far it
  // reaches (taken once a frame: the bodies stand still between the machine's steps); probe(p, radius, near): those a sphere
  // at p touches, each with the outward normal, how deep the sphere is in it (radius less the distance to its surface; more
  // than the radius when p is inside), the point on its surface and its body.
  const near = (lo, hi, exclude = null) => {
    // (every collider whose reach meets the box: a plain loop, which works before the first step too, when Rapier's own
    // broad phase has not been built)
    const out = [];
    workContacts?.add(colOwner.size);
    for (const [handle, own] of colOwner) {
      if (exclude && exclude.has(own.body.name)) continue;
      const col = world.getCollider(handle); if (!col || col.isSensor()) continue;
      const c = PW(col.translation()), r = own.rs ?? own.r;
      if (c[0] + r < lo[0] || c[0] - r > hi[0] || c[1] + r < lo[1] || c[1] - r > hi[1] || c[2] + r < lo[2] || c[2] - r > hi[2]) continue;
      const sdf = own.sdf ?? null;
      out.push({ col, body: own.body.name, c, qi: qinv(Q(col.rotation())), q: Q(col.rotation()), r, sdf, cost: sdf?.cost ?? 1 });
    }
    return out;
  };
  const probe = (p, radius, cands) => {
    const out = [];
    workContacts?.add(cands.length);
    for (const k of cands) {
      if (Math.hypot(p[0] - k.c[0], p[1] - k.c[1], p[2] - k.c[2]) > k.r + radius) continue;
      // (measured by the shape's own distance function, in its frame (shape-sdf.js): Rapier's point projection goes wrong for
      // some small shapes. Counted before it is: the function once, a hull's over each of its planes, six times more for the
      // normal)
      workContacts?.add(k.cost);
      if (k.sdf) {
        const lp = qrot(k.qi, vsub(p, k.c)), d = k.sdf.d(lp);
        if (d >= radius) continue;
        workContacts?.add(6 * k.cost);
        const n = qrot(k.q, k.sdf.normal(lp));
        out.push({ body: k.body, n, depth: radius - d, at: vsub(p, vscale(n, d)), collider: k.col });
        continue;
      }
      const pr = k.col.projectPoint(PR(p), false); if (!pr) continue;
      const s = PW(pr.point), d = vsub(p, s), l = vlen(d);
      if (!pr.isInside && l >= radius) continue;
      let n = l > 1e-12 ? vscale(d, 1 / l) : vnorm(vsub(p, k.c));
      if (pr.isInside && l > 1e-12) n = vscale(n, -1);
      out.push({ body: k.body, n, depth: pr.isInside ? radius + l : radius - l, at: s, collider: k.col });
    }
    return out;
  };
  const toLocal = (e, w) => qrot(qinv(Q(e.rb.rotation())), vsub(w, PW(e.rb.translation())));
  const toWorld = (e, l) => vadd(qrot(Q(e.rb.rotation()), l), PW(e.rb.translation()));
  const velAt = (e, w) => { const v = PW(e.rb.linvel()), om = V(e.rb.angvel()), c = PW(e.rb.worldCom()); return vadd(v, vcross(om, vsub(w, c))); };
  const invMass = e => (e.rb.isDynamic() ? e.rb.invMass() : 0);
  const invI = (e, n) => { if (!e.rb.isDynamic()) return 0; const M = e.rb.effectiveWorldInvInertia(); const m = [[M.m11, M.m12, M.m13], [M.m12, M.m22, M.m23], [M.m13, M.m23, M.m33]]; const In = m.map(r => vdot(r, n)); return vdot(n, In) * K2; };
  const invIvec = (e, n) => { if (!e.rb.isDynamic()) return [0, 0, 0]; const M = e.rb.effectiveWorldInvInertia(); return [(M.m11 * n[0] + M.m12 * n[1] + M.m13 * n[2]) * K2, (M.m12 * n[0] + M.m22 * n[1] + M.m23 * n[2]) * K2, (M.m13 * n[0] + M.m23 * n[1] + M.m33 * n[2]) * K2]; };

  // ---------------------------------------------------------------- joints
  const ground = new Map();   // a fixed anchor per world joint, turned as its body is (so both see the axis alike)
  const joints = [], jointByName = new Map();
  for (const j of spec.joints ?? []) {
    if (!j?.name || jointByName.has(j.name)) fail(`Every joint needs a name of its own (${j?.name ?? 'one has none'}).`);
    const A = getBody(j.a, `Joint '${j.name}'`), B = j.b ? getBody(j.b, `Joint '${j.name}'`) : null;
    const at = j.at ?? A.p0, axis = vnorm(j.axis ?? [0, 0, 1]);
    let bodyB = B?.rb;
    if (!B) { bodyB = world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(...at.map(x => x * K)).setRotation(RQ(A.q0))); ground.set(j.name, bodyB); }
    const pB = B ? B.p0 : at, qB = B ? B.q0 : A.q0;
    const la = qrot(qinv(A.q0), vsub(at, A.p0)), lb = qrot(qinv(qB), vsub(at, pB)), axA = qrot(qinv(A.q0), axis), axB = qrot(qinv(qB), axis);
    const kind = j.kind ?? 'hinge';
    let data;
    if (kind === 'hinge') data = R.JointData.revoluteWithAxes(PR(la), PR(lb), RV(axA), RV(axB));
    else if (kind === 'slider') { if (vlen(vsub(axA, axB)) > 1e-4) fail(`Slider '${j.name}': its two bodies must start turned alike (Rapier's slider takes one axis for both).`); data = R.JointData.prismatic(PR(la), PR(lb), RV(axA)); }
    else if (kind === 'ball') data = R.JointData.spherical(PR(la), PR(lb));
    else if (kind === 'weld') data = R.JointData.fixed(PR(la), RQ([0, 0, 0, 1]), PR(lb), RQ(qmul(qinv(qB), A.q0)));
    else if (kind === 'spring') { const bAt = j.to ?? at; const lb2 = qrot(qinv(qB), vsub(bAt, pB)); data = R.JointData.spring((j.rest ?? vlen(vsub(bAt, at))) * K, j.stiffness ?? 100, j.damping ?? 1, PR(la), PR(lb2)); }
    else fail(`Joint '${j.name}': kind '${kind}' is not hinge, slider, ball, weld or spring.`);
    const jt = world.createImpulseJoint(data, A.rb, bodyB, true);
    // (Rapier counts a hinge's angle and a slider's travel the other way round from jointValue: B's against A's. Limits,
    // speeds and targets here are in jointValue's sense: A's turn about the axis (or travel along it), from the start)
    // (scale: a slider's lengths and speeds times K, its forces times K and its coefficients (N/m, N s/m) as they are; a
    // hinge's torques and its coefficients (N m per radian, N m s per radian) times K^2)
    const sg = kind === 'hinge' ? -DEG : -K, kF = kind === 'slider' ? K : K2, kC = kind === 'slider' ? 1 : K2;
    if (j.limits && (kind === 'hinge' || kind === 'slider')) { const a = j.limits[0] * sg, b = j.limits[1] * sg; jt.setLimits(Math.min(a, b), Math.max(a, b)); }
    const entry = { name: j.name, kind, spec: j, joint: jt, A, B, axis, axA, axB, alive: true, rel0: qmul(qinv(qB), A.q0), at, la };
    // (springs and motors in physical units: N m per radian and N m s per radian for a hinge, N/m and N s/m for a slider)
    const motor = m => {
      if (!m) return;
      // (a motor that turns or holds a position does work on the bodies: the energy check does not count those steps)
      entry.drives = m.target !== undefined || (m.speed ?? 0) !== 0;
      jt.configureMotorModel(R.MotorModel.ForceBased);
      if (m.target !== undefined) jt.configureMotorPosition(m.target * sg, (m.stiffness ?? 1) * kC, (m.damping ?? 0.1) * kC);
      else jt.configureMotorVelocity((m.speed ?? 0) * sg, (m.factor ?? 1e3) * kC);
      if (m.force !== undefined) jt.setMotorMaxForce(m.force * kF);
    };
    // friction in the joint: a motor holding zero speed with at most that much torque (or force)
    if (j.friction > 0 && !j.motor) { jt.configureMotorModel(R.MotorModel.ForceBased); jt.configureMotorVelocity(0, 1e3 * kC); jt.setMotorMaxForce(j.friction * kF); }
    // viscous damping in the joint (N m s per radian, N s/m): a governor's fly on a gear train, a dashpot
    else if (j.damping > 0 && !j.motor && kind !== 'spring') { jt.configureMotorModel(R.MotorModel.ForceBased); jt.configureMotorVelocity(0, j.damping * kC); }
    motor(j.motor);
    entry.setMotor = motor;
    joints.push(entry); jointByName.set(j.name, entry);
  }
  const getJoint = (name, what) => { const j = jointByName.get(name); if (!j) fail(`${what ?? 'A rule'} names a joint '${name}' the machine does not have.`, `Joints: ${[...jointByName.keys()].join(', ')}.`); return j; };
  // the angle a hinge has turned from its start (radians), or a slider's travel (m)
  const jointValue = j => {
    const qa = Q(j.A.rb.rotation()), qb = j.B ? Q(j.B.rb.rotation()) : j.A.q0;
    if (j.kind === 'slider') { const pa = toWorld(j.A, j.la), pb = j.B ? toWorld(j.B, qrot(qinv(j.B.q0), vsub(j.at, j.B.p0))) : j.at; return vdot(vsub(pa, pb), qrot(qb, j.axB)); }
    const d = qmul(qmul(qinv(qb), qa), qinv(j.rel0));   // A's turn relative to B since the start, in B's frame
    return 2 * Math.atan2(vdot([d[0], d[1], d[2]], j.axB), d[3]);
  };

  // ---------------------------------------------------------------- ropes: over fixed pulleys and onto drums, taut only
  const ropes = [], ropeByName = new Map();
  const endPoint = e => (e.kind === 'body' ? toWorld(e.body, e.local) : e.kind === 'drum' ? PW(e.body.rb.translation()) : e.p);
  const turnOf = new Map();   // body -> accumulated turn about an axis (drums, gears)
  const trackTurn = (e, axis) => { const key = e.name + '|' + axis.join(','); if (!turnOf.has(key)) turnOf.set(key, { e, axis, angle: 0, q: Q(e.rb.rotation()) }); return turnOf.get(key); };
  for (const r of spec.ropes ?? []) {
    if (!r?.name || ropeByName.has(r.name)) fail(`Every rope needs a name of its own (${r?.name ?? 'one has none'}).`);
    if (!Array.isArray(r.ends) || r.ends.length !== 2) fail(`Rope '${r.name}' needs two ends.`);
    const ends = r.ends.map((e, k) => {
      if (e.drum) { const body = getBody(e.drum, `Rope '${r.name}'`); const axis = vnorm(e.axis ?? [0, 0, 1]); return { kind: 'drum', body, radius: e.radius ?? 0.02, axis, wrap: e.wrap ?? 1, turn: trackTurn(body, axis) }; }
      if (e.body) { const body = getBody(e.body, `Rope '${r.name}'`), at = e.at ?? body.p0; return { kind: 'body', body, local: qrot(qinv(body.q0), vsub(at, body.p0)) }; }
      if (isVec(e.world)) return { kind: 'world', p: e.world.slice() };
      fail(`Rope '${r.name}' end ${k}: give { body, at }, { world: [x, y, z] } or { drum, radius, axis }.`);
    });
    const over = (r.over ?? []).map(p => p.slice());
    const entry = { name: r.name, spec: r, ends, over, alive: true, tension: 0, impulse: 0, stiffness: r.stiffness ?? 0, strength: r.strength ?? 0, L0: 0, run: 0 };
    entry.L0 = ropeLength(entry) + (r.slack ?? 0);
    if (r.length !== undefined) entry.L0 = r.length;
    entry.wound0 = ends.map(e => (e.kind === 'drum' ? e.turn.angle : 0));
    ropes.push(entry); ropeByName.set(r.name, entry);
  }
  function ropeLength(r) {
    const pts = [endPoint(r.ends[0]), ...r.over, endPoint(r.ends[1])];
    let L = 0; for (let i = 1; i < pts.length; i++) L += vlen(vsub(pts[i], pts[i - 1]));
    // rope wound onto a drum leaves less free: the free length plus what the drum has wound since the start is fixed
    for (const e of r.ends) if (e.kind === 'drum') L += e.wrap * e.radius * e.turn.angle;
    return L;
  }
  const getRope = (name, what) => { const r = ropeByName.get(name); if (!r) fail(`${what ?? 'A rule'} names a rope '${name}' the machine does not have.`, `Ropes: ${[...ropeByName.keys()].join(', ')}.`); return r; };

  // gears and racks: ratios held at the velocity level each step, with the turn's drift corrected
  // (a gear or rack names bodies; a joint's name there is a common slip, and the error says which bodies that joint joins)
  const meshBody = (name, what) => {
    if (!byName.has(name) && jointByName.has(name)) { const j = jointByName.get(name); fail(`${what} names '${name}', which is a joint, where a body goes: it joins ${j.A.name}${j.B ? ` and ${j.B.name}` : ' to the world'}.`, `Name the body that turns${j.B ? '' : ` ('${j.A.name}')`}; bodies: ${[...byName.keys()].slice(0, 40).join(', ')}.`); }
    return getBody(name, what);
  };
  const gears = (spec.gears ?? []).map(g => {
    const A = meshBody(g.a, `Gear '${g.name}'`), B = meshBody(g.b, `Gear '${g.name}'`);
    const ja = joints.find(j => j.A === A && j.kind === 'hinge'), jb = joints.find(j => j.A === B && j.kind === 'hinge');
    const na = vnorm(g.axisA ?? ja?.axis ?? [0, 0, 1]), nb = vnorm(g.axisB ?? jb?.axis ?? na);
    return { name: g.name, A, B, na, nb, ratio: g.ratio ?? -1, ta: trackTurn(A, na), tb: trackTurn(B, nb), off: 0 };
  });
  const racks = (spec.racks ?? []).map(g => {
    const A = meshBody(g.gear, `Rack '${g.name}'`), B = meshBody(g.rack, `Rack '${g.name}'`), jg = joints.find(j => j.A === A && j.kind === 'hinge');
    return { name: g.name, A, B, n: vnorm(g.gearAxis ?? jg?.axis ?? [0, 0, 1]), d: vnorm(g.axis ?? [1, 0, 0]), r: g.radius ?? 0.02, sign: g.sign ?? 1, ta: trackTurn(A, vnorm(g.gearAxis ?? jg?.axis ?? [0, 0, 1])), x0: B.p0 };
  });

  // ---------------------------------------------------------------- heat, fuses, bellows, water, triggers
  const heats = (spec.heat ?? []).map(h => {
    const body = h.body ? getBody(h.body, `Heat '${h.name}'`) : null, at = h.at ?? body?.p0 ?? [0, 0, 0];
    return { ...h, body, local: body ? qrot(qinv(body.q0), vsub(at, body.p0)) : null, at, on: h.on ?? true, kind: h.kind ?? 'flame' };
  });
  const heatAt = (h, p) => {
    // flame: the gas temperature falls off from the flame's centre, slowly upward in its plume (height) and fast sideways
    // and below (radius); flux: a Gaussian spot
    const c = h.body ? toWorld(h.body, h.local) : h.at, d = vsub(p, c);
    if (h.kind === 'flux') { const r2 = (d[0] ** 2 + d[1] ** 2 + d[2] ** 2) / (h.radius ?? 0.002) ** 2; return { flux: (h.flux ?? 0) * Math.exp(-r2) }; }
    const r = h.radius ?? 0.006, H = h.height ?? 0.04, side = (d[0] ** 2 + d[2] ** 2) / r ** 2, up = d[1] > 0 ? (d[1] / H) ** 2 : (d[1] / r) ** 2;
    const T0 = 293, Tf = h.temperature ?? 1400;
    return { Tg: T0 + (Tf - T0) * Math.exp(-(side + up)), h: h.h ?? 60, eps: h.eps ?? 0.15 };
  };
  const fuses = (spec.fuses ?? []).map(f => {
    const rope = getRope(f.rope, `Fuse '${f.name}'`), m = FUSE_MATERIALS[f.material ?? 'cotton'];
    if (!m) fail(`Fuse '${f.name}': no fuse material '${f.material}' (${Object.keys(FUSE_MATERIALS).join(', ')}).`);
    const d = f.diameter ?? 0.0015;
    // the heated point rides on the rope: its share along the first end's straight run
    const a = endPoint(rope.ends[0]), b = rope.over.length ? rope.over[0] : endPoint(rope.ends[1]), at = f.at ?? vscale(vadd(a, b), 0.5);
    const ab = vsub(b, a), s = Math.min(1, Math.max(0, vdot(vsub(at, a), ab) / Math.max(vdot(ab, ab), 1e-12)));
    return { name: f.name, rope, m, d, s, h0: f.losses ?? 25, T: f.T0 ?? 293, peak: 293, state: 'cold', litAt: null, partedAt: null, burn: f.burn ?? m.burn * d / 0.0015 };
  });
  const fusePoint = f => { const r = f.rope, a = endPoint(r.ends[0]), b = r.over.length ? r.over[0] : endPoint(r.ends[1]); return vadd(a, vscale(vsub(b, a), f.s)); };
  const waters = new Map((spec.water ?? []).map(w => [w.name, { ...w, density: w.density ?? 1000 }]));
  const floaters = [];
  for (const e of bodies) if (e.spec.float) {
    const w = waters.get(e.spec.float.water); if (!w) fail(`Body '${e.name}' floats in water '${e.spec.float.water}', which the machine does not have.`);
    // a 3 x 3 x 3 grid of slabs through the shapes' bounds, the body's volume shared among them
    // (the hull: the shapes float.shapes names, by default the first; their bounds in the body's frame)
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (const i of e.spec.float.shapes ?? [0]) {
      const sh = e.spec.shapes[i], p = sh.at ?? [0, 0, 0];
      const h = sh.box ?? (sh.roundBox ? sh.roundBox.slice(0, 3).map(v => v + sh.roundBox[3]) : sh.sphere !== undefined ? [sh.sphere, sh.sphere, sh.sphere] : sh.cylinder ? [sh.cylinder[1], sh.cylinder[0], sh.cylinder[1]] : sh.capsule ? [sh.capsule[1], sh.capsule[0] + sh.capsule[1], sh.capsule[1]] : [0.01, 0.01, 0.01]);
      for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], p[k] - h[k]); mx[k] = Math.max(mx[k], p[k] + h[k]); }
    }
    const vol = e.spec.float.volume ?? (mx[0] - mn[0]) * (mx[1] - mn[1]) * (mx[2] - mn[2]), pts = [];
    for (const a of [1 / 6, 1 / 2, 5 / 6]) for (const b of [1 / 6, 1 / 2, 5 / 6]) for (const c of [1 / 6, 1 / 2, 5 / 6]) pts.push([mn[0] + (mx[0] - mn[0]) * a, mn[1] + (mx[1] - mn[1]) * b, mn[2] + (mx[2] - mn[2]) * c]);
    floaters.push({ e, w, pts, vol: vol / 27, hgt: (mx[1] - mn[1]) / 3, drag: e.spec.float.drag ?? [2, 4], submerged: 0 });
  }
  const bellows = (spec.bellows ?? []).map(b => {
    const joint = getJoint(b.joint, `Bellows '${b.name}'`), nb = b.nozzle ?? {}, body = nb.body ? getBody(nb.body, `Bellows '${b.name}'`) : joint.B ?? joint.A;
    const at = nb.at ?? body.p0, dir = vnorm(nb.dir ?? [1, 0, 0]);
    return { name: b.name, joint, sign: b.sign ?? 1, L: b.length ?? 0.3, W: b.width ?? 0.15, open0: (b.open ?? 20) * DEG, body, local: qrot(qinv(body.q0), vsub(at, body.p0)), dirLocal: qrot(qinv(body.q0), dir), d: nb.diameter ?? 0.012, rho: b.rho ?? 1.2, loss: b.loss ?? 1.5, u0: 0, Q: 0, hist: [], hist0: 0, last: null, peak: 0, volumeOut: 0 };
  });
  const bellowsAngle = b => b.open0 + jointValue(b.joint) * b.sign;
  const triggers = new Map((spec.triggers ?? []).map(t => { const body = t.body ? getBody(t.body, `Trigger '${t.name}'`) : null; return [t.name, { ...t, body, local: body ? qrot(qinv(body.q0), vsub(t.at, body.p0)) : null }]; }));
  const insideTrigger = (t, p) => { const c = t.body ? toWorld(t.body, t.local) : t.at, q = t.body ? Q(t.body.rb.rotation()) : [0, 0, 0, 1], l = qrot(qinv(q), vsub(p, c)); return Math.abs(l[0]) <= t.box[0] && Math.abs(l[1]) <= t.box[1] && Math.abs(l[2]) <= t.box[2]; };

  // ---------------------------------------------------------------- state: time, contacts, hits, events
  let step = 0, time = 0;
  const events = [], hits = [], touching = new Set(), pairLast = new Map(), open = new Map(), normalForce = new Float64Array(bodies.length + 1024), loads = new Map(), timedLoads = [];
  // (the force on each collider this step, from the contact force events: a breakable body's pieces are judged by it.
  // Rapier reads back no contact impulses for a compound collider of several parts (contactPair gives its contacts with
  // impulse 0), while its force events are right)
  const colForce = new Map();
  const couplings = new Map(), firedRules = new Map(), kinematicMoves = [];
  const log = (kind, data) => { keep?.('the run\'s events'); const ev = { t: +time.toFixed(5), kind, ...data }; events.push(ev); return ev; };
  const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

  // ---------------------------------------------------------------- conditions and actions
  const first = new Map();   // condition object -> time it first held (for 'after')
  const cmp = (v, op, x) => (op === '>' ? v > x : op === '<' ? v < x : op === '>=' ? v >= x : v <= x);
  const stageState = new Map();
  const measures = (spec.measures ?? []).map(m => ({ ...m, min: Infinity, max: -Infinity, final: 0, tMax: 0, tMin: 0, value: 0, series: [] }));
  const measureByName = new Map(measures.map(m => [m.name, m]));
  const extraMeasures = new Map((spec.couplingMeasures ?? []).map(n => [n, 0]));   // couplings' measures: name -> value now (0 until they start)
  function holds(c) {
    if (c === undefined || c === null) return true;
    if (c.all) return c.all.every(holds);
    if (c.any) return c.any.some(holds);
    if (c.after) { const [cond, s] = c.after; if (holds(cond) && !first.has(cond)) first.set(cond, time); return first.has(cond) && time >= first.get(cond) + s; }
    if (c.at !== undefined) return time >= c.at;
    if (c.contact) { const [a, b] = c.contact; return b === '*' ? [...touching].some(k => k.split('|').includes(a)) : touching.has(pairKey(a, b)); }
    if (c.hit) { const [a, b] = c.hit, min = c.impulse ?? 0; return hits.some(h => h.J >= min && ((h.a === a && (b === '*' || h.b === b)) || (h.b === a && (b === '*' || h.a === b)))); }
    if (c.inside) { const t = triggers.get(c.inside[0]); if (!t) fail(`A condition names a trigger '${c.inside[0]}' the machine does not have.`); return insideTrigger(t, PW(getBody(c.inside[1]).rb.translation())); }
    if (c.below) return PW(getBody(c.below[0]).rb.translation())[1] < c.below[1];
    if (c.above) return PW(getBody(c.above[0]).rb.translation())[1] > c.above[1];
    if (c.moved) { const e = getBody(c.moved[0]); return vlen(vsub(PW(e.rb.translation()), e.p0)) > c.moved[1]; }
    if (c.turned) { const e = getBody(c.turned[0]), d = qmul(Q(e.rb.rotation()), qinv(e.q0)); return 2 * Math.acos(Math.min(1, Math.abs(d[3]))) > c.turned[1] * DEG; }
    if (c.speed) return vlen(PW(getBody(c.speed[0]).rb.linvel())) > c.speed[1];
    if (c.angle) { const j = getJoint(c.angle[0]); return cmp(jointValue(j) / (j.kind === 'slider' ? 1 : DEG), c.angle[1], c.angle[2]); }
    if (c.rope) { const r = getRope(c.rope[0]); return c.rope[1] === 'cut' ? !r.alive : c.rope[1] === 'taut' ? r.alive && r.tension > 0 : r.alive && r.tension === 0; }
    if (c.fuse) { const f = fuses.find(x => x.name === c.fuse[0]); if (!f) fail(`A condition names a fuse '${c.fuse[0]}' the machine does not have.`); return c.fuse[1] === 'parted' ? f.state === 'parted' : f.state !== 'cold'; }
    if (c.rule) return firedRules.has(c.rule);
    if (c.stage) return stageState.get(c.stage)?.t !== null && stageState.get(c.stage)?.t !== undefined;
    if (c.measure) { const v = measureByName.get(c.measure[0])?.value ?? extraMeasures.get(c.measure[0]); if (v === undefined) fail(`A condition names a measure '${c.measure[0]}' the machine does not have.`); return cmp(v, c.measure[1], c.measure[2]); }
    if (c.started) return couplings.has(c.started);
    fail(`A condition has nothing this machine knows: ${JSON.stringify(c)}.`, 'Conditions: at, contact, hit, inside, below, above, moved, turned, speed, angle, rope, fuse, rule, stage, measure, started, all, any, after.');
  }
  const list = x => (Array.isArray(x) ? x : [x]);
  const setKind = (e, kind) => { e.rb.setBodyType(kind === 'dynamic' ? R.RigidBodyType.Dynamic : kind === 'fixed' ? R.RigidBodyType.Fixed : R.RigidBodyType.KinematicPositionBased, true); e.kind = kind; if (X.on) X.addBody(e.rb, optionInfo(e)); };
  // ---------------------------------------------------------------- waking what is acted on (spec.wakeOnRule)
  // A body a rule acts on (or a fuse burning through a rope it hangs on, or a coupling starting with it) wakes, and with it
  // everything attached to it through joints, motors, gears, racks and ropes: a part that only moves late in a run, asleep
  // since the start, needs no canSleep: false.
  function wakeAttached(start) {
    const seen = new Set(), queue = start.filter(Boolean);
    while (queue.length) {
      const e = queue.pop(); if (seen.has(e)) continue; seen.add(e);
      if (e.rb.isDynamic()) e.rb.wakeUp();
      for (const j of joints) if (j.alive) { if (j.A === e && j.B) queue.push(j.B); if (j.B === e) queue.push(j.A); }
      for (const g of [...gears, ...racks]) { if (g.A === e) queue.push(g.B); if (g.B === e) queue.push(g.A); }
      for (const r of ropes) if (r.ends.some(x => x.body === e)) for (const x of r.ends) if (x.body) queue.push(x.body);
    }
  }
  const actedOn = a => {
    const out = [], J = name => { const j = getJoint(name); out.push(j.A, j.B); };
    for (const k of ['release', 'fix', 'wake']) if (a[k]) for (const n of list(a[k])) out.push(getBody(n));
    for (const k of ['move', 'impulse', 'load']) if (a[k]?.body) out.push(getBody(a[k].body));
    if (a.motor) J(a.motor.joint);
    if (a.unlock) J(a.unlock);
    if (a.cut) for (const n of list(a.cut)) { const r = ropeByName.get(n); if (r) for (const x of r.ends) out.push(x.body); else if (jointByName.has(n)) J(n); }
    return out;
  };
  function act(a, rule) {
    act0(a, rule);
    if (spec.wakeOnRule) wakeAttached(actedOn(a));
  }
  function act0(a, rule) {
    if (a.release) for (const n of list(a.release)) { const e = getBody(n); setKind(e, 'dynamic'); e.rb.wakeUp(); log('release', { body: n, rule }); }
    else if (a.fix) for (const n of list(a.fix)) { setKind(getBody(n), 'fixed'); log('fix', { body: n, rule }); }
    else if (a.wake) for (const n of list(a.wake)) getBody(n).rb.wakeUp();
    else if (a.cut) for (const n of list(a.cut)) cut(n, rule);
    else if (a.move) { const m = a.move, e = getBody(m.body); if (e.kind !== 'kinematic') setKind(e, 'kinematic'); keep?.('the moves its rules make'); kinematicMoves.push({ e, from: pose(e), by: m.by ?? [0, 0, 0], rot: m.rotate ? qeuler(m.rotate) : [0, 0, 0, 1], pivot: m.pivot ?? null, t0: time, T: m.seconds ?? 0.5, ease: m.ease ?? 'smooth', then: m.then }); log('move', { body: m.body, rule }); }
    else if (a.motor) { const j = getJoint(a.motor.joint); j.setMotor(a.motor); j.A.rb.wakeUp(); log('motor', { joint: a.motor.joint, rule }); }
    else if (a.unlock) { const j = getJoint(a.unlock); j.joint.setLimits(-1e6, 1e6); log('unlock', { joint: a.unlock, rule }); }
    else if (a.heat) { const h = heats.find(x => x.name === a.heat); if (!h) fail(`A rule names a heat source '${a.heat}' the machine does not have.`); h.on = a.on ?? true; log('heat', { heat: a.heat, on: h.on, rule }); }
    else if (a.impulse) { const e = getBody(a.impulse.body); e.rb.wakeUp(); if (a.impulse.at) e.rb.applyImpulseAtPoint(PR(a.impulse.J), PR(a.impulse.at), true); else e.rb.applyImpulse(PR(a.impulse.J), true); log('impulse', { body: a.impulse.body, rule }); }
    else if (a.start) { if (!couplings.has(a.start)) { couplings.set(a.start, { t: time, stopped: null }); log('start', { coupling: a.start, rule }); } }
    else if (a.stop) { const c = couplings.get(a.stop); if (c && c.stopped === null) { c.stopped = time; log('stop', { coupling: a.stop, rule }); } }
    else if (a.load) { const e = getBody(a.load.body); keep?.('the loads its rules put on'); timedLoads.push({ e, mass: a.load.mass, t0: time, T: a.load.over ?? 1, local: a.load.at ? toLocal(e, a.load.at) : null }); e.rb.wakeUp(); log('load', { body: a.load.body, rule }); }
    else fail(`A rule's action has nothing this machine knows: ${JSON.stringify(a)}.`, 'Actions: release, fix, wake, cut, move, motor, unlock, heat, impulse, start, stop, load.');
  }
  function cut(name, rule) {
    const r = ropeByName.get(name);
    if (r) { if (r.alive) { r.alive = false; r.tension = 0; r.cutAt = time; for (const e of r.ends) e.body?.rb.wakeUp(); log('cut', { rope: name, rule }); } return; }
    const j = jointByName.get(name);
    if (j) { if (j.alive) { world.removeImpulseJoint(j.joint, true); j.alive = false; j.A.rb.wakeUp(); log('cut', { joint: name, rule }); } return; }
    fail(`A rule cuts '${name}', which is neither a rope nor a joint here.`);
  }
  const rules = (spec.rules ?? []).map((r, k) => ({ name: r.name ?? `rule${k}`, when: r.when, do: list(r.do ?? []), once: r.once ?? true, fired: 0 }));
  const stages = (spec.stages ?? []).map(s => ({ ...s, t: null, tDone: null }));
  for (const s of stages) stageState.set(s.name, s);

  // ---------------------------------------------------------------- one step
  const solveIters = spec.constraintIterations ?? 6;
  function applyLoads() {
    for (const e of bodies) if (e.rb.isDynamic()) { e.rb.resetForces(false); e.rb.resetTorques(false); }
    for (const [e, bySource] of loads) if (e.rb.isDynamic()) for (const L of bySource.values()) { if (L.force) e.rb.addForce(PR(L.force), true); if (L.torque) e.rb.addTorque(TR(L.torque), true); if (L.at && L.forceAt) e.rb.addForceAtPoint(PR(L.forceAt), PR(L.at), true); }
    for (const l of timedLoads) if (l.e.rb.isDynamic()) { const m = l.mass * Math.min(1, (time - l.t0) / l.T), F = { x: 0, y: -m * G * K, z: 0 }; if (l.local) l.e.rb.addForceAtPoint(F, PR(toWorld(l.e, l.local)), true); else l.e.rb.addForce(F, true); }
    // floating bodies: Archimedes on each slab, drag toward still water
    for (const f of floaters) {
      const e = f.e; if (!e.rb.isDynamic()) continue;
      let sub = 0;
      for (const pl of f.pts) {
        const p = toWorld(e, pl), w = f.w;
        if (p[0] < w.min[0] || p[0] > w.max[0] || p[2] < w.min[2] || p[2] > w.max[2]) continue;
        const frac = Math.min(1, Math.max(0, (w.level - p[1]) / f.hgt + 0.5)); if (frac <= 0) continue;
        const vol = f.vol * frac; sub += vol;
        const v = velAt(e, p), sp = vlen(v), L = Math.cbrt(f.vol), k = w.density * vol * (f.drag[0] + f.drag[1] * sp / L) * 0.1;
        e.rb.addForceAtPoint(PR([-k * v[0], w.density * G * vol - k * v[1], -k * v[2]]), PR(p), true);
      }
      f.submerged = sub;
    }
  }
  function rollingResistance() {
    for (const e of bodies) {
      if (!(e.rolling > 0) || !e.rb.isDynamic() || !(e.radius > 0)) continue;
      const N = normalForce[e.index]; if (!(N > 0)) continue;
      const om = V(e.rb.angvel()), w = vlen(om); if (w < 1e-9) continue;
      // a resisting torque C N r against the turning (Coulomb: it stops the turning, never reverses it)
      const n = vscale(om, 1 / w), k = invI(e, n); if (!(k > 0)) continue;
      const J = Math.min(e.rolling * N * e.radius * dt, w / k);
      e.rb.applyTorqueImpulse(TR(vscale(n, -J)), true);
    }
  }
  // Ropes, gears and racks are solved here on predicted velocities (sequential impulses, a few rounds), and what they need is
  // handed to Rapier as forces held over the step: its substeps then see them alongside gravity, contacts and the joints'
  // friction, so a drum held by friction stays held (impulses applied before the step leaked through its substeps).
  function solveConstraints() {
    const dv = new Map();
    const D = e => { let d = dv.get(e); if (!d) dv.set(e, d = { lin: [0, 0, 0], ang: [0, 0, 0], F: [0, 0, 0], T: [0, 0, 0] }); return d; };
    const lin = e => vadd(PW(e.rb.linvel()), dv.get(e)?.lin ?? [0, 0, 0]), ang = e => vadd(V(e.rb.angvel()), dv.get(e)?.ang ?? [0, 0, 0]);
    const vel = (e, p) => vadd(lin(e), vcross(ang(e), vsub(p, PW(e.rb.worldCom()))));
    const impulse = (e, J, p) => { if (!e.rb.isDynamic()) return; const d = D(e), r = vcross(vsub(p, PW(e.rb.worldCom())), J); d.lin = vadd(d.lin, vscale(J, invMass(e))); d.ang = vadd(d.ang, invIvec(e, r)); d.F = vadd(d.F, J); d.T = vadd(d.T, r); };
    const torque = (e, Jt) => { if (!e.rb.isDynamic()) return; const d = D(e); d.ang = vadd(d.ang, invIvec(e, Jt)); d.T = vadd(d.T, Jt); };
    for (let it = 0; it < solveIters; it++) {
      for (const r of ropes) {
        if (!r.alive) continue;
        const L = ropeLength(r), C = L - r.L0;
        if (C < -1e-5) { if (it === 0) { r.tension = 0; r.impulse = 0; } continue; }
        // J v = dL/dt; an impulse lambda >= 0 pulls each end toward its next point (and turns a drum to pay out: the tension)
        let Jv = 0, K = 0; const parts = [];
        const pts = [endPoint(r.ends[0]), ...r.over, endPoint(r.ends[1])];
        r.ends.forEach((e, k) => {
          if (e.kind === 'world') return;
          if (e.kind === 'drum') { const n = e.axis; Jv += e.wrap * e.radius * vdot(ang(e.body), n); K += e.radius * e.radius * invI(e.body, n); parts.push({ e, drum: true }); return; }
          const p = k === 0 ? pts[0] : pts[pts.length - 1], q = k === 0 ? pts[1] : pts[pts.length - 2], u = vnorm(vsub(q, p));
          Jv += -vdot(vel(e.body, p), u);
          const rr = vsub(p, PW(e.body.rb.worldCom())), ru = vcross(rr, u);
          K += invMass(e.body) + vdot(ru, invIvec(e.body, ru));
          parts.push({ e, p, u });
        });
        if (!(K > 0)) continue;
        const compliance = r.stiffness > 0 ? 1 / (r.stiffness * dt * dt) : 0, beta = 0.2;
        // (an impulse lambda on the ends changes dL/dt by -lambda K: what brings it to -beta C / dt)
        let lam = (Jv + beta * Math.max(C, 0) / dt) / (K + compliance);
        const acc = Math.max(0, r.impulse + lam); lam = acc - r.impulse; r.impulse = acc;
        if (lam === 0) continue;
        for (const pt of parts) {
          if (pt.drum) torque(pt.e.body, vscale(pt.e.axis, -lam * pt.e.wrap * pt.e.radius));
          else impulse(pt.e.body, vscale(pt.u, lam), pt.p);
        }
      }
      for (const g of gears) {
        // b turns ratio times as fast as a: Cv = wb.nb - ratio wa.na
        const wa = vdot(ang(g.A), g.na), wb = vdot(ang(g.B), g.nb), Cv = wb - g.ratio * wa;
        const K = g.ratio * g.ratio * invI(g.A, g.na) + invI(g.B, g.nb); if (!(K > 0)) continue;
        const Cp = g.tb.angle - g.ratio * g.ta.angle - g.off, lam = -(Cv + 0.1 * Cp / dt) / K;
        torque(g.A, vscale(g.na, -g.ratio * lam)); torque(g.B, vscale(g.nb, lam));
      }
      for (const k of racks) {
        // the rack moves r times the gear's turn along its way: Cv = v.d - sign r w.n
        const v = vdot(lin(k.B), k.d), w = vdot(ang(k.A), k.n), Cv = v - k.sign * k.r * w;
        const K = invMass(k.B) + k.r * k.r * invI(k.A, k.n); if (!(K > 0)) continue;
        const Cp = vdot(vsub(PW(k.B.rb.translation()), k.x0), k.d) - k.sign * k.r * k.ta.angle, lam = -(Cv + 0.1 * Cp / dt) / K;
        impulse(k.B, vscale(k.d, lam), PW(k.B.rb.worldCom())); torque(k.A, vscale(k.n, -k.sign * k.r * lam));
      }
    }
    for (const [e, d] of dv) { if (vlen(d.F) > 0) e.rb.addForce(PR(vscale(d.F, 1 / dt)), true); if (vlen(d.T) > 0) e.rb.addTorque(TR(vscale(d.T, 1 / dt)), true); }
    for (const r of ropes) if (r.alive) { r.tension = r.impulse / dt; r.impulse = 0; if (r.strength > 0 && r.tension > r.strength) { cut(r.name, 'snapped'); log('snap', { rope: r.name }); } }
  }
  function updateFuses() {
    for (const f of fuses) {
      if (f.state === 'parted') continue;
      if (!f.rope.alive) { f.state = 'parted'; f.partedAt ??= time; continue; }
      const p = fusePoint(f);
      let rateT = 0, best = { Tg: 0, h: 0, eps: 0, flux: 0 };
      for (const h of heats) {
        if (!h.on) continue;
        const x = heatAt(h, p);
        if (x.flux !== undefined) best.flux += x.flux;
        else if (x.Tg > best.Tg) best = { ...best, Tg: x.Tg, h: x.h, eps: x.eps };
      }
      rateT = fuseRate({ T: f.T, Tg: best.Tg > 293 ? best.Tg : 0, h: best.h, eps: best.eps, flux: best.flux, absorb: f.m.absorb, h0: f.h0, density: f.m.density, heat: f.m.heat, diameter: f.d });
      if (f.state === 'cold') {
        f.T = Math.max(293, f.T + rateT * dt); f.peak = Math.max(f.peak, f.T);
        if (f.T >= f.m.ignite) { f.state = 'lit'; f.litAt = time; log('lit', { fuse: f.name, at: p }); }
      } else if (time >= f.litAt + f.burn) { f.state = 'parted'; f.partedAt = time; cut(f.rope.name, `fuse:${f.name}`); if (spec.wakeOnRule) wakeAttached(f.rope.ends.map(x => x.body)); log('parted', { fuse: f.name, at: p }); }
    }
  }
  // The air's back-pressure on the closing boards (p = rho u0^2 / 2 times a loss factor, over the board: a torque p W L^2 / 2
  // about the hinge) grows as the closing speed squared: it goes into the hinge's motor as a damping that Rapier solves
  // implicitly (re-linearised each step: c |w|), with the hinge's own spring if it has one, so the cushion of air slows a
  // falling weight as it would and never throws the board back open.
  function bellowsDamping(b, w) {
    const th = bellowsAngle(b), A = Math.PI * b.d * b.d / 4, kappa = b.L * b.L * b.W * Math.cos(th) / (2 * A);
    const closing = w * b.sign > 0 ? 1 : 0;   // (w: the hinge's rate in jointValue's sense; closing when it drives theta down)
    const c = closing * 0.5 * b.rho * b.loss * kappa * kappa * Math.abs(w) * b.W * b.L * b.L / 2;
    const m = b.joint.spec.motor ?? {}, jt = b.joint.joint;
    jt.configureMotorModel(R.MotorModel.ForceBased);
    jt.configureMotor((m.target ?? 0) * -DEG, 0, (m.stiffness ?? 0) * K2, ((m.damping ?? 0) + c) * K2);
  }
  function updateBellows() {
    for (const b of bellows) {
      const jv = jointValue(b.joint), wj = (jv - (b.lastJ ?? jv)) / dt; b.lastJ = jv;
      bellowsDamping(b, wj);
      const th = bellowsAngle(b), last = b.last ?? th; b.last = th;
      const w = (th - last) / dt; b.lastRate = w;
      // V = L^2 W sin(theta) / 2: closing drives the air out through the nozzle; opening draws it in by the valve
      const Q = Math.max(0, -0.5 * b.L * b.L * b.W * Math.cos(th) * w), A = Math.PI * b.d * b.d / 4;
      b.Q = Q; b.u0 = Q / A; b.peak = Math.max(b.peak, b.u0); b.volumeOut += Q * dt;
      b.hist.push(b.u0);   // one a step, from step b.hist0
      if (b.hist.length > 8 * rate) { b.hist.splice(0, rate); b.hist0 += rate; }
    }
  }
  // the jet's velocity at a point: what left the nozzle x / (half the centreline speed) ago, as a round turbulent jet
  function jetAt(name, x, y, z) {
    const b = bellows.find(q => q.name === name); if (!b) return [0, 0, 0];
    const o = toWorld(b.body, b.local), dir = qrot(Q(b.body.rb.rotation()), b.dirLocal), d = [x - o[0], y - o[1], z - o[2]], ax = vdot(d, dir);
    if (ax <= 0) return [0, 0, 0];
    const rr = vlen(vsub(d, vscale(dir, ax)));
    // travel time from the nozzle: dx / uc(x) integrated with the peak speed (the front of the puff)
    const uref = Math.max(b.peak, 0.5), core = 5.8 * b.d, tt = ax < core ? ax / uref : core / uref + (ax * ax - core * core) / (2 * uref * core);
    const k = Math.round((time - 2 * tt) / dt) - b.hist0, u0 = k >= 0 && k < b.hist.length ? b.hist[k] : 0;
    const u = jetVelocity(u0, b.d, Math.max(ax, 1e-3), rr);
    return vscale(dir, u);
  }
  function detectHits(dtStep) {
    touching.clear();
    normalForce.fill(0);
    colForce.clear();
    queue.drainContactForceEvents(ev => {
      const o1 = colOwner.get(ev.collider1()), o2 = colOwner.get(ev.collider2());
      const F = ev.totalForceMagnitude() / K;
      for (const h of [ev.collider1(), ev.collider2()]) colForce.set(h, (colForce.get(h) ?? 0) + F);
      const a = o1?.body ?? null, b = o2?.body ?? null;
      if (a) normalForce[a.index] += F;
      if (b) normalForce[b.index] += F;
      const an = a?.name ?? 'scenery', bn = b?.name ?? 'scenery', key = pairKey(an, bn);
      touching.add(key);
      // a hit: the pair struck after being apart (or barely touching) for `gap` seconds; its impulse summed over the first
      // few steps of the strike
      const last = pairLast.get(key) ?? -Infinity;
      if (!open.has(key) && time - last > evCfg.gap + dtStep * 0.5) open.set(key, { a, b, an, bn, c1: ev.collider1(), c2: ev.collider2(), t: time, J: 0, n: 0, dir: V(ev.maxForceDirection()) });
      const o = open.get(key); if (o) { o.J += F * dtStep; o.n++; }
      pairLast.set(key, time);
    });
    for (const [key, o] of open) {
      if (o.n < 4 && time - o.t < 4 * dtStep) continue;
      open.delete(key);
      if (o.J < evCfg.hit || o.t < evCfg.from) continue;   // (not the settling of things set down at the start)
      const ma = o.a && o.a.rb.isDynamic() ? o.a.rb.mass() : Infinity, mb = o.b && o.b.rb.isDynamic() ? o.b.rb.mass() : Infinity, meff = 1 / ((1 / ma) + (1 / mb));
      let at = null;
      try { const c1 = world.getCollider(o.c1), c2 = world.getCollider(o.c2); if (c1 && c2) world.contactPair(c1, c2, m => { if (m.numSolverContacts() > 0) at = PW(m.solverContactPoint(0)); else if (m.numContacts() > 0) at = toWorld(o.a ?? o.b, PW(m.localContactPoint1(0))); }); } catch { /* no manifold */ }
      if (!at) at = o.a ? PW(o.a.rb.translation()) : PW(o.b.rb.translation());
      const sa = colOwner.get(o.c1), sb = colOwner.get(o.c2);
      const h = { t: +o.t.toFixed(5), a: o.an, b: o.bn, J: +o.J.toPrecision(4), speed: +(Number.isFinite(meff) && meff > 0 ? o.J / meff : 0).toPrecision(4), at: at.map(x => +x.toFixed(4)),
        ma: sa ? (sa.body.spec.shapes[sa.shape].material ?? sa.body.mat) : 'oak', mb: sb ? (sb.body.spec.shapes[sb.shape].material ?? sb.body.mat) : (spec.sceneryMaterial ?? 'oak'),
        mass: +(Number.isFinite(meff) ? meff : (Number.isFinite(ma) ? ma : mb)).toPrecision(4) };
      keep?.('the run\'s hits'); hits.push(h);
    }
  }
  // (a piece broken off is a body for the options to check and correct, and the body it left has what is left of it; once
  // none of its solid shapes is left on it, it is no longer one: its mass, now none, its energy with it. A piece broken off
  // a fixed or kinematic body comes into the world with its energy: the checks are told it went in)
  function pieceOff(e, pc, nb) {
    X.addBody(nb, optionInfo(e, pc));
    if (!e.rb.isDynamic()) X.arrive(nb);
    let solid = false; for (let c = 0; c < e.rb.numColliders(); c++) if (!e.rb.collider(c).isSensor()) solid = true;
    e.rb.recomputeMassPropertiesFromColliders();
    if (solid || e.rb.mass() > 0) X.addBody(e.rb, optionInfo(e)); else X.removeBody(e.rb);
  }
  // (once none of a body's solid shapes is left on it, the sensors left carry their own mass again, as a body that is all
  // sensors does: a shape's own mass, else its density's, so what is left falls as it did, not drifting at the speed it
  // had with no mass and no gravity; a mass given the body went with its pieces. Their energy comes into the world with
  // that mass, during the step: the checks are told it went in)
  function sensorsLeft(e) {
    if (e.sensorsMassed) return;
    const b = e.spec, cols = []; for (let c = 0; c < e.rb.numColliders(); c++) cols.push(e.rb.collider(c));
    if (!cols.length || cols.some(c => !c.isSensor())) return;
    e.sensorsMassed = true;
    for (const c of cols) { const own = colOwner.get(c.handle), s = own && b.shapes[own.shape]; if (!s) continue; const kg = s.mass > 0 ? s.mass : (s.density ?? b.density ?? matOf(s.material ?? b.material).density ?? 1000) * shapeVolume(s); if (kg > 0) massTo(c, s, kg); }
    e.rb.recomputeMassPropertiesFromColliders();
    if (X.on) X.arrive(e.rb);
  }
  // (a piece broken off: a body of its own at t, q moving at v, om, as the body it was on in all else: its gravity scale,
  // damping, the motions it is allowed, whether it may sleep, its dominance; always with continuous collision, small and fast)
  function pieceBody(e, t, q, v, om) {
    const b = e.spec, d = R.RigidBodyDesc.dynamic().setTranslation(...t.map(x => x * K)).setRotation(RQ(q)).setLinvel(...v.map(x => x * K)).setAngvel(RV(om)).setCcdEnabled(true)
      .setGravityScale(e.rb.gravityScale()).setLinearDamping(e.rb.linearDamping()).setAngularDamping(e.rb.angularDamping()).setDominanceGroup(e.rb.dominanceGroup());
    if (b.canSleep === false) d.setCanSleep(false);
    if (b.rotations) d.enabledRotations(...b.rotations);
    if (b.translations) d.enabledTranslations(...b.translations);
    return world.createRigidBody(d);
  }
  function breakPieces() {
    for (const e of bodies) {
      if (!e.pieces || !(e.spec.breakable > 0)) continue;
      for (const pc of e.pieces) {
        if (pc.free) continue;
        // the force on this piece this step (its colliders' contacts, from the force events)
        let F = 0;
        for (const col of pc.cols ?? [pc.col]) F += colForce.get(col.handle) ?? 0;
        if (F < e.spec.breakable) continue;
        // (what strikes a piece that breaks off: its contacts go with the piece's colliders, so the checks cannot see them)
        if (X.on) for (const col of pc.cols ?? [pc.col]) world.contactPairsWith(col, other => { const b = other.parent(); if (b) X.external(b); });
        // (a piece of several parts: a body of its own where its body is now, moving as it does there, every part on it as before)
        if (pc.cols) {
          const t = PW(e.rb.translation()), q = Q(e.rb.rotation()), c0 = PW(pc.col.translation()), v = velAt(e, c0), om = V(e.rb.angvel());
          const nb = pieceBody(e, t, q, v, om);
          pc.cols = pc.idx.map((si, j) => {
            const sh = e.spec.shapes[si], c = makeCollider(e.spec, sh, nb, null, si);
            if (e.massSet.has(si)) massTo(c, sh, pc.cols[j].mass());
            colOwner.delete(pc.cols[j].handle); world.removeCollider(pc.cols[j], true);
            colOwner.set(c.handle, ownerOf(e, si, sh, { piece: pc }));
            return c;
          });
          pc.col = pc.cols[0]; pc.rb = nb; pc.free = true;
          sensorsLeft(e); if (X.on) pieceOff(e, pc, nb);
          log('break', { body: e.name, piece: pc.name, F: +F.toPrecision(4) });
          continue;
        }
        // it leaves its body: a body of its own, moving as that point of the old one did
        const t = PW(pc.col.translation()), q = Q(pc.col.rotation()), v = velAt(e, t), om = V(e.rb.angvel());
        const sh = e.spec.shapes[e.pieces.indexOf(pc)];
        const nb = pieceBody(e, t, q, v, om);
        const c = makeCollider(e.spec, { ...sh, at: [0, 0, 0], rotate: undefined, quat: undefined }, nb, [0, 0, 0], e.pieces.indexOf(pc));
        if (e.massSet.has(e.pieces.indexOf(pc))) massTo(c, sh, pc.col.mass());
        colOwner.delete(pc.col.handle); world.removeCollider(pc.col, true);
        pc.col = c; pc.rb = nb; pc.free = true; colOwner.set(c.handle, ownerOf(e, e.pieces.indexOf(pc), sh, { rs: shapeRadius(sh), piece: pc }));
        sensorsLeft(e); if (X.on) pieceOff(e, pc, nb);
        log('break', { body: e.name, piece: pc.name, F: +F.toPrecision(4) });
      }
    }
  }
  // ---------------------------------------------------------------- broken pieces kept out of what they meet (pieceContacts)
  // Rapier's contacts between the small thin hulls a fractured body's pieces collide as can report two of them apart while
  // they overlap, and the pieces settle into each other. With spec.pieceContacts, after every step from the first break,
  // each body that carries pieces (the whole, what is left of it, each piece broken off) is checked against the others near
  // it with the hulls' own planes (shape-sdf.js): the corners of one inside the other's parts, both ways, and against
  // anything else near it, its corners inside that and that one's surface inside its parts. The deepest overlap of each
  // pair is undone: the two are moved apart along the face it went in through, by their inverse masses, and their closing
  // speed along it is taken away.
  const pieceLocal = new Map(), otherLocal = new Map();
  const hullLocal = sh => { let v = pieceLocal.get(sh); if (!v) { v = []; for (let i = 0; i < sh.hull.length; i += 3) v.push([sh.hull[i], sh.hull[i + 1], sh.hull[i + 2]]); pieceLocal.set(sh, v); } return v; };
  const partOf = col => {
    const own = colOwner.get(col.handle), sh = own.body.spec.shapes[own.shape], t = PW(col.translation()), q = Q(col.rotation()), lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    // (its hull's corners placed where it is now: counted)
    workPieces?.add(1 + (sh.hull ? sh.hull.length / 3 : 0));
    const pts = (sh.hull ? hullLocal(sh) : []).map(v => { const w = vadd(qrot(q, v), t); for (let k = 0; k < 3; k++) { if (w[k] < lo[k]) lo[k] = w[k]; if (w[k] > hi[k]) hi[k] = w[k]; } return w; });
    return { t, q, qi: qinv(q), sdf: own.sdf, pts, lo, hi };
  };
  const meets = (a, b, m = 0) => a.lo[0] - m <= b.hi[0] && b.lo[0] - m <= a.hi[0] && a.lo[1] - m <= b.hi[1] && b.lo[1] - m <= a.hi[1] && a.lo[2] - m <= b.hi[2] && b.lo[2] - m <= a.hi[2];
  // the deepest point of `pts` (world) inside a part: { depth, n (the part's outward normal there, world) }
  const deepest = (pts, part, best) => {
    if (!part.sdf) return best;
    const lo = part.lo, hi = part.hi, cost = part.sdf.cost;
    // (only points within the part's bounds can be inside it: those are measured, each over the part's planes, counted
    // before they are; and six times more for each deeper point's normal)
    const inside = p => !lo || !(p[0] < lo[0] || p[0] > hi[0] || p[1] < lo[1] || p[1] > hi[1] || p[2] < lo[2] || p[2] > hi[2]);
    let m = 0; for (const p of pts) if (inside(p)) m++;
    workPieces?.add(pts.length + m * cost);
    for (const p of pts) {
      if (!inside(p)) continue;
      const lp = qrot(part.qi, vsub(p, part.t)), d = part.sdf.d(lp); if (-d > best.depth) { workPieces?.add(6 * cost); best.depth = -d; best.n = qrot(part.q, part.sdf.normal(lp)); best.p = p; }
    }
    return best;
  };
  const rbInvMass = rb => (rb && rb.isDynamic() ? rb.invMass() : 0);
  // (a push comes from outside the step for the checks. The energy it puts into or takes out of each body it moves (m g s
  // dy, s its gravity scale, and 1/2 m dv^2) is known: two pieces of different gravity scales change their m g h when moved
  // apart. A body pushed alone, off something that stays put or is left to its contacts, has a momentum that is not the
  // world's to keep this step; two pieces pushed apart, equal and opposite, keep theirs together, though Rapier may not see
  // them touching: the checks weigh them as one group)
  const motionOf = rb => (X.checks && rb.isDynamic() ? { y: PW(rb.translation())[1], v: PW(rb.linvel()) } : null);
  const pushed = (rb, was, alone) => {
    if (!was) return;
    const y = PW(rb.translation())[1], v = PW(rb.linvel()), m = rb.mass();
    if (alone) X.external(rb);
    X.inject(m * G * rb.gravityScale() * (y - was.y) + 0.5 * m * (vdot(v, v) - vdot(was.v, was.v)), 'pieceContacts');
  };
  // (moveB false: only A, a piece, is moved; B, a body of the machine's own that may hang on a joint or ride a guide with its
  // other axes locked, is left to its contacts, its closing speed still counted)
  const separate = (A, B, depth, n, moveB = true) => {
    const wA = rbInvMass(A), wB = moveB ? rbInvMass(B) : 0, W = wA + wB; if (W <= 0) return;
    const wasA = wA ? motionOf(A) : null, wasB = wB ? motionOf(B) : null;
    const k = depth / W;
    if (wA) A.setTranslation(PR(vadd(PW(A.translation()), vscale(n, k * wA))), true);
    if (wB) B.setTranslation(PR(vsub(PW(B.translation()), vscale(n, k * wB))), true);
    const vA = PW(A.linvel()), vB = B && B.isDynamic() ? PW(B.linvel()) : [0, 0, 0], vn = vdot(vsub(vA, vB), n);
    if (vn < 0) { const j = -vn / W; if (wA) A.setLinvel(PR(vadd(vA, vscale(n, j * wA))), true); if (wB) B.setLinvel(PR(vsub(vB, vscale(n, j * wB))), true); }
    const both = !!(wasA && wasB); pushed(A, wasA, !both); pushed(B, wasB, !both); if (both) X.pair(A, B);
  };
  function pieceUnits() {
    const units = [];
    workPieces?.add(bodies.length);
    for (const e of bodies) {
      if (!e.pieces || !e.pieces.some(pc => pc.free)) continue;
      workPieces?.add(e.pieces.length);
      const byRb = new Map();
      for (const pc of e.pieces) { const rb = pc.free ? pc.rb : e.rb; let u = byRb.get(rb.handle); if (!u) byRb.set(rb.handle, u = { rb, e, parts: [] }); for (const c of pc.cols ?? [pc.col]) u.parts.push(partOf(c)); }
      for (const u of byRb.values()) { u.lo = [0, 1, 2].map(k => Math.min(...u.parts.map(p => p.lo[k]))); u.hi = [0, 1, 2].map(k => Math.max(...u.parts.map(p => p.hi[k]))); units.push(u); }
    }
    return units;
  }
  // one pass: every pair's deepest overlap undone; true if anything moved
  function piecePass(units) {
    const tol = 2e-4; let moved = false;
    for (let i = 0; i < units.length; i++) {
      const A = units[i];
      workPieces?.add(units.length - i);
      // against the other bodies' pieces
      for (let j = i + 1; j < units.length; j++) {
        const B = units[j]; if (!meets(A, B, tol) || (A.rb.isSleeping() && B.rb.isSleeping())) continue;
        if (A.e !== B.e && joinedPairs.has(pairKey(A.e.name, B.e.name))) continue;
        let best = { depth: tol, n: null };
        // (every part of one against every part of the other, both ways: counted before)
        workPieces?.add(2 * A.parts.length * B.parts.length);
        for (const a of A.parts) for (const b of B.parts) if (meets(a, b)) deepest(a.pts, b, best);
        const fromB = { depth: best.depth, n: null };
        for (const a of A.parts) for (const b of B.parts) if (meets(a, b)) deepest(b.pts, a, fromB);
        if (fromB.n) best = { depth: fromB.depth, n: vscale(fromB.n, -1) };
        if (best.n) { separate(A.rb, B.rb, best.depth, best.n); moved = true; }
      }
      // against everything else near it (Rapier's broad phase: not its own body, nothing it is joined to)
      if (A.rb.isSleeping()) continue;
      const c0 = [0, 1, 2].map(k => (A.lo[k] + A.hi[k]) / 2), h0 = [0, 1, 2].map(k => (A.hi[k] - A.lo[k]) / 2 + tol), others = [], hits = [];
      let found = 0;
      world.collidersWithAabbIntersectingAabb(PR(c0), PR(h0), col => { found++; const own = colOwner.get(col.handle); if (own && own.body !== A.e && !own.body.pieces && own.sdf && !col.isSensor() && !joinedPairs.has(pairKey(A.e.name, own.body.name))) others.push({ col, own }); return true; });
      workPieces?.add(found);   // (counted once Rapier's query is done: never thrown from inside it)
      for (const { col, own } of others) {
        const other = own.body, sh = other.spec.shapes?.[own.shape], t = PW(col.translation()), q = Q(col.rotation()), qi = qinv(q), r = own.rs ?? own.r;
        const part = { t, q, qi, sdf: own.sdf, lo: vsub(t, [r, r, r]), hi: vadd(t, [r, r, r]) };
        const best = { depth: tol, n: null };
        workPieces?.add(A.parts.length);
        for (const a of A.parts) if (meets(a, part)) deepest(a.pts, part, best);
        if (sh) {
          // (its surface's points inside the pieces' parts: those within the unit's box, found in the other's own frame; its
          // points spread once, counted as they are)
          let loc = otherLocal.get(sh); if (!loc) otherLocal.set(sh, loc = surfacePoints(sh, 0.002, 400, workPieces));
          workPieces?.add(loc.length);
          const llo = [Infinity, Infinity, Infinity], lhi = [-Infinity, -Infinity, -Infinity];
          for (const sx of [0, 1]) for (const sy of [0, 1]) for (const sz of [0, 1]) { const w = qrot(qi, vsub([sx ? A.hi[0] : A.lo[0], sy ? A.hi[1] : A.lo[1], sz ? A.hi[2] : A.lo[2]], t)); for (let k = 0; k < 3; k++) { if (w[k] < llo[k]) llo[k] = w[k]; if (w[k] > lhi[k]) lhi[k] = w[k]; } }
          const wpts = []; for (const v of loc) if (v[0] >= llo[0] && v[0] <= lhi[0] && v[1] >= llo[1] && v[1] <= lhi[1] && v[2] >= llo[2] && v[2] <= lhi[2]) wpts.push(vadd(qrot(q, v), t));
          if (wpts.length) { const fromB = { depth: best.depth, n: null }; for (const a of A.parts) deepest(wpts, a, fromB); if (fromB.n) { best.depth = fromB.depth; best.n = vscale(fromB.n, -1); best.p = fromB.p; } }
        }
        if (best.n) hits.push({ rb: other.rb, ...best });
      }
      // (held between two moving bodies pressing from either side, an iron ball against a jug say, there is no room for it
      // on that line, and moving it out of one puts it into the other: it slips out sideways, as a seed from between two
      // fingers, and keeps no speed along the squeeze. A piece lying on the bench under another is not this: the bench is
      // fixed)
      let squeezed = null;
      workPieces?.add(hits.length * hits.length);
      for (let x = 0; x < hits.length && !squeezed; x++) for (let y = x + 1; y < hits.length; y++) if (vdot(hits[x].n, hits[y].n) < -0.3 && hits[x].rb.isDynamic() && hits[y].rb.isDynamic()) { squeezed = [hits[x], hits[y]]; break; }
      if (squeezed) {
        const [h1, h2] = squeezed, n = vnorm(vsub(h1.n, h2.n)), off = vsub(c0, vscale(vadd(h1.p, h2.p), 0.5));
        let t = vsub(off, vscale(n, vdot(off, n)));
        if (vlen(t) < 1e-5) { const up = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]; t = vsub(up, vscale(n, vdot(up, n))); }
        t = vnorm(t);
        const was = motionOf(A.rb);
        A.rb.setTranslation(PR(vadd(PW(A.rb.translation()), vscale(t, Math.max(h1.depth, h2.depth)))), true);
        const v = PW(A.rb.linvel()); A.rb.setLinvel(PR(vsub(v, vscale(n, vdot(v, n)))), true);
        pushed(A.rb, was, true);
        moved = true;
      } else for (const h of hits) { separate(A.rb, h.rb, h.depth, h.n, false); moved = true; }
    }
    return moved;
  }
  function pieceContacts() {
    // (every step, a few passes, each from where the last left the pieces: a piece lying under another, or between two
    // things, is moved out of both)
    // (a body moved by setTranslation carries its colliders only at the next step: they are brought along after each pass,
    // or the next pass would find the same overlap where it was and move the piece again)
    for (let pass = 0; pass < 6; pass++) { const units = pieceUnits(); if (!units.length || !piecePass(units)) break; world.propagateModifiedBodyPositionsToColliders(); }
  }
  // (whether a move was applied for this step: its last step too, though the move is done and gone by the step)
  let movedNow = false;
  function updateKinematic() {
    movedNow = kinematicMoves.length > 0;
    for (let i = kinematicMoves.length - 1; i >= 0; i--) {
      const m = kinematicMoves[i], u = Math.min(1, (time + dt - m.t0) / m.T), s = m.ease === 'linear' ? u : u * u * (3 - 2 * u);
      const q = qnorm(qmul(slerpQ([0, 0, 0, 1], m.rot, s), m.from.q));
      let p = vadd(m.from.p, vscale(m.by, s));
      if (m.pivot) { const r0 = vsub(m.from.p, m.pivot); p = vadd(vadd(m.pivot, qrot(slerpQ([0, 0, 0, 1], m.rot, s), r0)), vscale(m.by, s)); }
      m.e.rb.setNextKinematicTranslation(PR(p)); m.e.rb.setNextKinematicRotation(RQ(q));
      if (u >= 1) { kinematicMoves.splice(i, 1); if (m.then === 'release') { setKind(m.e, 'dynamic'); log('release', { body: m.e.name, rule: 'move' }); } }
    }
  }
  // (each body's turn about its axis from its rotation, step to step: the solver's last velocity is not the motion it made)
  function trackTurns() {
    for (const tr of turnOf.values()) {
      const q = Q(tr.e.rb.rotation()), d = qmul(q, qinv(tr.q ?? q)); tr.q = q;
      tr.angle += 2 * Math.atan2(vdot([d[0], d[1], d[2]], tr.axis), d[3] >= 0 ? d[3] : -d[3]) * (d[3] >= 0 ? 1 : -1);
    }
  }
  function checkRulesAndStages() {
    for (const r of rules) {
      if (r.once && r.fired) continue;
      if (!holds(r.when)) continue;
      r.fired++; firedRules.set(r.name, time); log('rule', { rule: r.name });
      for (const a of r.do) act(a, r.name);
    }
    for (const s of stages) {
      if (s.t === null && holds(s.when)) { s.t = time; log('stage', { stage: s.name }); }
      if (s.t !== null && s.tDone === null && (s.done === undefined ? true : holds(s.done))) { s.tDone = time; log('done', { stage: s.name }); }
    }
  }
  function updateMeasures() {
    for (const m of measures) {
      let v;
      if (m.kind === 'angle') v = jointValue(getJoint(m.of)) / (getJoint(m.of).kind === 'slider' ? 1 : DEG);
      else if (m.kind === 'turns') { const j = getJoint(m.of); m.track ??= trackTurn(j.A, j.axis); v = m.track.angle / (2 * Math.PI); }
      else if (m.kind === 'rope') v = getRope(m.of).alive ? ropeLength(getRope(m.of)) : NaN;
      else if (m.kind === 'tension') v = getRope(m.of).tension;
      else {
        const e = getBody(m.of), p = PW(e.rb.translation());
        v = m.kind === 'height' ? p[1] : m.kind === 'x' ? p[0] : m.kind === 'z' ? p[2] : m.kind === 'moved' ? vlen(vsub(p, e.p0)) : m.kind === 'speed' ? vlen(PW(e.rb.linvel())) : m.kind === 'turned' ? 2 * Math.acos(Math.min(1, Math.abs(qmul(Q(e.rb.rotation()), qinv(e.q0))[3]))) / DEG : NaN;
      }
      if (!Number.isFinite(v)) continue;
      m.value = v; m.final = v;
      if (v > m.max) { m.max = v; m.tMax = time; }
      if (v < m.min) { m.min = v; m.tMin = time; }
    }
  }

  function stepOnce() {
    checkRulesAndStages();
    updateKinematic();
    updateFuses();
    updateBellows();
    applyLoads();
    rollingResistance();
    solveConstraints();
    // (the colliders the step moves and solves contacts for: those of the bodies and broken pieces awake and not fixed)
    if (workSteps) {
      let n = 0;
      for (const e of bodies) {
        if (!e.pieces) { if (!e.rb.isFixed() && !e.rb.isSleeping()) n += e.cols.length; continue; }
        for (const pc of e.pieces) { const rb = pc.free ? pc.rb : e.rb; if (!rb.isFixed() && !rb.isSleeping()) n += pc.cols?.length ?? 1; }
      }
      workSteps.add(n);
    }
    if (X.on) {
      // (motors and springs do work on the bodies, and a kinematic body's move drives what it pushes: those steps are not
      // counted by the energy check)
      if (X.checks) { if (joints.some(j => j.alive && (j.drives || j.kind === 'spring'))) X.drive('joint'); if (movedNow) X.drive('kinematic'); }
      X.before();
    }
    if (stepHooks) world.step(queue, stepHooks); else world.step(queue);
    queue.drainCollisionEvents(() => {});
    step++; time = step * dt;
    detectHits(dt);
    breakPieces();
    if (spec.pieceContacts) pieceContacts();
    if (X.on) X.after();
    trackTurns();
    updateMeasures();
  }

  // ---------------------------------------------------------------- the options' records of each body (rigid-motion.js)
  // (a shape's points in its body's frame, enough to make its hull: a box's corners, a rounded box's corners and the
  // points round its rounding, a ball's 64 points on its surface, a cylinder's, cone's or capsule's round in 24, a hull's
  // and a mesh's own points; its volume, m^3: exact for each kind, a hull's from its convex hull, a mesh's none)
  const shapeSamples = s => {
    const P = [], ring = (r, y) => { for (let k = 0; k < 24; k++) { const a = 2 * Math.PI * k / 24; P.push([r * Math.cos(a), y, r * Math.sin(a)]); } };
    const ball = (r, c = [0, 0, 0]) => { for (let k = 0; k < 64; k++) { const y = 1 - 2 * (k + 0.5) / 64, rr = Math.sqrt(1 - y * y), a = k * Math.PI * (3 - Math.sqrt(5)); P.push([c[0] + r * rr * Math.cos(a), c[1] + r * y, c[2] + r * rr * Math.sin(a)]); } };
    if (s.box) for (const a of [-1, 1]) for (const b of [-1, 1]) for (const c of [-1, 1]) P.push([a * s.box[0], b * s.box[1], c * s.box[2]]);
    else if (s.roundBox) { const [hx, hy, hz, r] = s.roundBox; for (const a of [-1, 1]) for (const b of [-1, 1]) for (const c of [-1, 1]) ball(r, [a * hx, b * hy, c * hz]); }
    else if (s.sphere !== undefined) ball(s.sphere);
    else if (s.cylinder) { ring(s.cylinder[1], -s.cylinder[0]); ring(s.cylinder[1], s.cylinder[0]); }
    else if (s.cone) { ring(s.cone[1], -s.cone[0]); P.push([0, s.cone[0], 0]); }
    else if (s.capsule) { ball(s.capsule[1], [0, -s.capsule[0], 0]); ball(s.capsule[1], [0, s.capsule[0], 0]); }
    else { const v = s.hull ?? s.mesh?.vertices ?? []; for (let k = 0; k + 2 < v.length; k += 3) P.push([v[k], v[k + 1], v[k + 2]]); }
    const q = s.quat ? qnorm(s.quat) : s.rotate ? qeuler(s.rotate) : [0, 0, 0, 1], at = s.at ?? [0, 0, 0];
    return P.map(p => vadd(qrot(q, p), at));
  };
  const shapeVolume = s => {
    if (s.box) return 8 * s.box[0] * s.box[1] * s.box[2];
    if (s.roundBox) return roundBoxVolume(s.roundBox);
    if (s.sphere !== undefined) return 4 / 3 * Math.PI * s.sphere ** 3;
    if (s.cylinder) return 2 * Math.PI * s.cylinder[1] ** 2 * s.cylinder[0];
    if (s.cone) return 2 / 3 * Math.PI * s.cone[1] ** 2 * s.cone[0];
    if (s.capsule) return 2 * Math.PI * s.capsule[1] ** 2 * s.capsule[0] + 4 / 3 * Math.PI * s.capsule[1] ** 3;
    if (s.hull) { const f = convexHullFaces(shapeSamples({ hull: s.hull })); let v6 = 0; if (f) for (const [a, b, c] of f) v6 += vdot(a, vcross(b, c)); return Math.abs(v6) / 6; }
    return 0;
  };
  // (a body's record: its hull's area vectors and drag coefficient (a ball's if it is one ball), the mass its shapes'
  // volumes, densities and masses give, as makeCollider sets them, and its farthest point from its centre of mass; a
  // broken piece's (pc) its shapes', the whole's what it has left)
  function optionInfo(e, pc = null) {
    const rb = pc ? pc.rb : e.rb; if (!rb.isDynamic()) return {};
    rb.recomputeMassPropertiesFromColliders();
    const b = e.spec, idx = pc ? (pc.idx ?? [e.pieces.indexOf(pc)]) : b.shapes.map((_, i) => i).filter(i => !e.pieces || !e.pieces.some(p => p.free && (p.idx ? p.idx.includes(i) : e.pieces.indexOf(p) === i)));
    const lc = PW(rb.localCom()), pts = []; let mass = 0, r = 0, solid = 0;
    // (what is left of a body once none of its solid shapes is: its sensors, carrying their own mass: sensorsLeft)
    const leftover = !pc && !b.shapes.every(x => x.sensor) && idx.length > 0 && idx.every(i => b.shapes[i].sensor), counts = s => massive(b, s) || (leftover && s.sensor);
    // (a piece broken off has its shapes about its own origin when it is one shape, at their places in the body when several)
    const own = s => (pc && !pc.idx ? { ...s, at: [0, 0, 0], rotate: undefined, quat: undefined } : s);
    for (const i of idx) { const s = own(b.shapes[i]); if (!counts(b.shapes[i]) || s.mesh) continue; solid++; for (const p of shapeSamples(s)) { pts.push(...p); r = Math.max(r, vlen(vsub(p, lc))); } }
    if (X.checks) {
      // (each shape's share as the body's were set: the body's mass over all its solid shapes by volume, else a group's
      // over all the group's shapes by volume, else the shape's own mass, else its density times its volume; whatever has
      // broken off since)
      const volOf = keep => b.shapes.reduce((a, s) => a + (!massive(b, s) || s.mesh || !keep(s) ? 0 : shapeVolume(s)), 0);
      const all = b.mass > 0 ? volOf(() => true) : 0, groupVol = new Map();
      for (const i of idx) {
        const s = b.shapes[i]; if (!counts(s) || s.mesh) continue;
        const v = shapeVolume(s), gk = s.massGroup && b.massGroups?.[s.massGroup] > 0 ? b.massGroups[s.massGroup] : 0;
        if (leftover) mass += s.mass > 0 ? s.mass : (s.density ?? b.density ?? matOf(s.material ?? b.material).density ?? 1000) * v;
        else if (all > 0) mass += b.mass * v / all;
        else if (gk) { if (!groupVol.has(s.massGroup)) groupVol.set(s.massGroup, volOf(x => x.massGroup === s.massGroup)); mass += gk * v / groupVol.get(s.massGroup); }
        else if (s.mass > 0) mass += s.mass;
        else mass += (s.density ?? b.density ?? matOf(s.material ?? b.material).density ?? 1000) * v;
      }
    }
    const one = idx.length === 1 && b.shapes[idx[0]].sphere !== undefined;
    return { faces: X.on && spec.air ? hullAreaVectors(pts) : null, cd: one ? DRAG_COEFFICIENTS.ball : DRAG_COEFFICIENTS.bluff, mass: solid ? mass : 0, radius: r, name: pc ? pc.name : e.name };
  }
  const stepHooks = X.hooks(hooks);
  if (X.on) {
    let low = Infinity;
    for (const e of bodies) { X.addBody(e.rb, optionInfo(e)); for (const c of e.cols) { const own = colOwner.get(c.handle); if (own) low = Math.min(low, c.translation().y / K - own.r); } }
    if (Number.isFinite(low)) X.datum(low);
  }

  updateMeasures();   // (their values at the start, before any condition reads them)

  // what tracks record: every body, or every piece of a breakable one
  const parts = [];
  for (const e of bodies) {
    if (e.pieces) e.pieces.forEach((pc, i) => parts.push({ name: pc.name, body: e.name, piece: i, pose: () => (pc.cols ? { p: PW(pc.rb.translation()), q: Q(pc.rb.rotation()) } : { p: PW(pc.col.translation()), q: Q(pc.col.rotation()) }) }));
    else parts.push({ name: e.name, body: e.name, piece: -1, pose: () => pose(e) });
  }

  function report() {
    const order = stages.filter(s => s.t !== null);
    let ordered = true, prev = -Infinity, firstFailed = null;
    const out = {};
    for (const s of stages) {
      const inWindow = s.t !== null && (!s.window || (s.t >= s.window[0] && s.t <= s.window[1]));
      const okOrder = s.t !== null && s.t >= prev - 1e-9;
      if (s.t !== null) { if (!okOrder) ordered = false; prev = Math.max(prev, s.t); }
      const ok = s.t !== null && s.tDone !== null && inWindow && okOrder;
      if (!ok && firstFailed === null) firstFailed = s.name;
      out[s.name] = { t: s.t === null ? -1 : +s.t.toFixed(4), done: s.tDone === null ? -1 : +s.tDone.toFixed(4), fired: s.t !== null ? 1 : 0, finished: s.tDone !== null ? 1 : 0, inWindow: inWindow ? 1 : 0, ok: ok ? 1 : 0 };
    }
    return {
      seconds: +time.toFixed(4), steps: step, rate, bodies: bodies.length, parts: parts.length, joints: joints.length, ropes: ropes.length,
      hits: hits.length, events: events.length,
      stages: out,
      sequence: { stages: stages.length, fired: order.length, finished: stages.filter(s => s.tDone !== null).length, ok: stages.filter(s => out[s.name].ok).length, ordered: ordered ? 1 : 0, firstFailed: firstFailed ?? '', complete: firstFailed === null && stages.length > 0 ? 1 : 0 },
      fuses: Object.fromEntries(fuses.map(f => [f.name, { lit: f.litAt ?? -1, parted: f.partedAt ?? -1, peak: +f.peak.toFixed(1) }])),
      bellows: Object.fromEntries(bellows.map(b => [b.name, { peak: +b.peak.toFixed(3), volume: +b.volumeOut.toPrecision(4) }])),
      ropes: Object.fromEntries(ropes.map(r => [r.name, { cut: r.alive ? -1 : +(r.cutAt ?? time).toFixed(4), length: +r.L0.toFixed(4) }])),
      measures: Object.fromEntries(measures.map(m => [m.name, { min: +m.min.toPrecision(6), max: +m.max.toPrecision(6), final: +m.final.toPrecision(6), tMax: +m.tMax.toFixed(4), tMin: +m.tMin.toFixed(4) }])),
      rules: Object.fromEntries(rules.map(r => [r.name, r.fired ? +firedRules.get(r.name).toFixed(4) : -1])),
      couplings: Object.fromEntries([...couplings].map(([k, c]) => [k, { start: +c.t.toFixed(4), stop: c.stopped === null ? -1 : +c.stopped.toFixed(4) }])),
      ...(X.on ? { options: X.report() } : {}),
    };
  }

  // ---------------------------------------------------------------- held off by predicted contacts
  // Bodies at rest (slower than 1 cm/s) held up only by Rapier's predicted contacts: every contact of theirs is a gap,
  // more than `tol` (m), so what holds them is a contact predicted ahead (0.02 lengthUnit, or the predictionDistance
  // given), not one they touch: a 2.55 mm cube held 7.4 mm into a 4.85 mm bore, its walls 0.6-1.2 mm away, in a world
  // whose lengthUnit was a metre (a prediction of 20 mm); with 0.2 mm it fell down the bore. A body on a joint, a rope, a
  // gear or a rack, or floating, is left out (those hold it). -> [{ body, piece, gap (m: its nearest contact's), on: [names] }]
  function restingOnAir(tol = 1e-4) {
    const held = new Set();
    for (const j of joints) if (j.alive) { held.add(j.A); if (j.B) held.add(j.B); }
    for (const g of [...gears, ...racks]) { held.add(g.A); held.add(g.B); }
    for (const r of ropes) if (r.alive) for (const x of r.ends) if (x.body) held.add(x.body);
    for (const f of floaters) held.add(f.e ?? f.body);
    const out = [], pred = world.integrationParameters.normalizedPredictionDistance * world.lengthUnit;
    const look = (e, rb, cols, piece) => {
      if (!rb.isDynamic() || held.has(e)) return;
      const v = rb.linvel(); if (Math.hypot(v.x, v.y, v.z) / K > 0.01) return;
      let gap = Infinity; const on = new Set(), pairs = [];
      for (const c of cols) world.contactPairsWith(c, other => pairs.push([c, other]));
      for (const [c, other] of pairs) {
        // (the pair's gap: the least of the distances its contacts read back and a contact query's now. The first are the
        // ones each point was found at, kept while Rapier keeps the point (it moves under 5 % of the length unit): a cube
        // that settled onto a face from 0.5 mm, its corner 0.08 mm in, read 0.52 mm off it. The second is not exact for
        // shapes under about 0.02 Rapier units across: a 2 mm cube on a 32-sided post at 1 unit a metre, its corner 0.08 mm
        // in, read 0.82 mm off (its contacts 0.05 mm). Each read a gap where there was none, never the other way)
        let n = 0, kept = Infinity; world.contactPair(c, other, m => { for (let i = 0; i < m.numContacts(); i++) { n++; kept = Math.min(kept, m.contactDist(i) / K); } });
        if (!n) continue;
        const sc = c.contactCollider(other, pred);
        gap = Math.min(gap, kept, sc ? sc.distance / K : Infinity);
        on.add(colOwner.get(other.handle)?.body?.name ?? 'scenery');
      }
      if (Number.isFinite(gap) && gap > tol) out.push({ body: e.name, ...(piece !== null ? { piece } : {}), gap: +gap.toFixed(6), on: [...on].sort() });
    };
    for (const e of bodies) {
      if (!e.pieces) { look(e, e.rb, e.cols, null); continue; }
      const whole = e.pieces.filter(pc => !pc.free).flatMap(pc => pc.cols ?? [pc.col]);
      if (whole.length) look(e, e.rb, whole, null);
      e.pieces.forEach(pc => { if (pc.free) look(e, pc.rb, pc.cols ?? [pc.col], pc.name); });
    }
    return out;
  }

  return {
    // (scale: Rapier's units a metre; a position or speed read from Rapier in metres, and one in metres for Rapier)
    scale: K, fromRapier: PW, toRapier: PR,
    world, R, dt, rate, bodies, parts, joints, ropes, gears, racks, fuses, bellows, heats, floaters, triggers, events, hits, couplings,
    get time() { return time; }, get steps() { return step; }, stages,
    body: name => getBody(name), joint: name => getJoint(name), rope: name => getRope(name),
    pose: name => pose(getBody(name)), partPose: k => parts[k].pose(), toWorld: (name, l) => toWorld(getBody(name), l), toLocal: (name, w) => toLocal(getBody(name), w),
    velAt: (name, w) => velAt(getBody(name), w), jointValue: name => jointValue(getJoint(name)), jetAt, holds, restingOnAir,
    // (a part's air drag, with spec.air: its hull's area vectors in its frame, drag coefficient and mass (kg); null without)
    airOf: k => { if (!(X.on && spec.air)) return null; const p = parts[k], e = getBody(p.body), pc = p.piece >= 0 && e.pieces?.[p.piece]?.free ? e.pieces[p.piece] : null, rb = pc ? pc.rb : e.rb; if (!rb.isDynamic()) return null; const info = optionInfo(e, pc); return info.faces ? { faces: info.faces, cd: spec.air?.cd ?? info.cd, rho: spec.air?.rho ?? AIR.rho, mass: rb.mass() } : null; },
    ropeLength, ropePoints: r => (r.alive ? [endPoint(r.ends[0]), ...r.over, endPoint(r.ends[1])] : null), endPoint,
    // contacts for cloth and ropes (probe: see above), and who owns a collider
    near, probe, ownerOf: col => colOwner.get(col.handle) ?? null,
    fusePoint, setMeasure: (name, v) => extraMeasures.set(name, v),
    // a load held on a body until changed (the couplings' forces: water, sand, cloth): force [x, y, z] at the centre of
    // mass, torque, or forceAt + at (a world point)
    // (one load per source: a body pushed by water and pulled by cloth keeps both)
    setLoad(name, L, source = 'load') { const e = getBody(name); let m = loads.get(e); if (!m) loads.set(e, m = new Map()); if (!L) m.delete(source); else { m.set(source, L); const mag = Math.hypot(...(L.force ?? [0, 0, 0]), ...(L.torque ?? [0, 0, 0]), ...(L.forceAt ?? [0, 0, 0])); if (mag > 1e-6 && e.rb.isSleeping()) e.rb.wakeUp(); } },
    log, act: (a, why = 'call') => act(a, why),
    // (wake these bodies and everything attached to them: what a coupling starting with them does at wakeOnRule)
    wakeAttached: names => wakeAttached(names.map(n => getBody(n))),
    step: stepOnce,
    run(seconds, onFrame = null, fps = 60) {
      const n = Math.round(seconds * rate), every = Math.max(1, Math.round(rate / fps));
      if (onFrame) onFrame(0);
      for (let k = 1; k <= n; k++) { stepOnce(); if (k % every === 0) { X.frame(); if (onFrame) onFrame(k / every); } }
    },
    frame: () => X.frame(),
    report,
    free() { world.free(); },
  };
}

export function slerpQ(a, b, t) {
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const bb = d < 0 ? b.map(x => -x) : b; d = Math.abs(d);
  if (d > 0.9995) return qnorm(a.map((x, i) => x + (bb[i] - x) * t));
  const th = Math.acos(d), s = Math.sin(th), wa = Math.sin((1 - t) * th) / s, wb = Math.sin(t * th) / s;
  return a.map((x, i) => x * wa + bb[i] * wb);
}
