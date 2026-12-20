// rigid: rigid bodies falling, sliding and settling, with Rapier.
import { Geometry, triangulate } from '../geo/geometry.js';
import { getRapier } from '../host/physics.js';
import { createRigidWorld } from '../solvers/rigid.js';
import { plannedFits, plannedWork, workCounter } from '../geo/limits.js';
import * as SH from './shapes.js';
import { RIGID_OPTION_SETTINGS, rigidOptions, checksReport } from './rigid-options.js';
import { fail } from '../errors.js';
import shallowOps, { cookShallow } from './water.js';

const shallowOp = shallowOps[0];
// a water.shallow setting's type and range as the graph checks a setting's (graph/graph.js checkType, which this module cannot
// import: the graph imports the ops), before the setting's own check reads it
function shallowType(v, spec, key, node) {
  const bad = want => fail('setting_type', `rigid water.shallow's '${key}' must be ${want} (node '${node}'), got ${JSON.stringify(v)?.slice(0, 80) ?? typeof v}.`, { node, op: 'rigid', hint: spec.doc });
  const range = x => { if ((spec.min !== undefined && x < spec.min) || (spec.max !== undefined && x > spec.max)) fail('setting_range', `rigid water.shallow's '${key}' must be from ${spec.min ?? '-inf'} to ${spec.max ?? 'inf'} (node '${node}'), got ${x}.`, { node, op: 'rigid', hint: spec.doc }); };
  switch (spec.type) {
    case 'object': if (!v || typeof v !== 'object' || Array.isArray(v)) bad('an object'); break;
    case 'array': if (!Array.isArray(v)) bad('an array'); break;
    case 'number': if (typeof v !== 'number' || !Number.isFinite(v)) bad('a finite number'); range(v); break;
    case 'int': if (!Number.isInteger(v)) bad('an integer'); range(v); break;
    case 'bool': if (typeof v !== 'boolean') bad('true or false'); break;
    case 'string': if (typeof v !== 'string') bad('a string'); break;
    case 'enum': if (!spec.values.includes(v)) bad(`one of ${spec.values.map(x => JSON.stringify(x)).join(', ')}`); break;
    default: break;
  }
}
// what a field's shallow water takes from the shallow op's settings (seconds and fps are the rigid op's own)
const SHALLOW_KEYS = ['sea', 'surf', 'manning', 'dry', 'order', 'substeps', 'sources', 'rain', 'hold', 'drain', 'foam', 'record', 'gauges', 'field'];

// Connected parts: points joined by polygons (union-find). Loose points are parts of their own.
function connectedParts(g) {
  const n = g.pointCount, up = Int32Array.from({ length: n }, (_, i) => i);
  const root = i => { while (up[i] !== i) { up[i] = up[up[i]]; i = up[i]; } return i; };
  for (let p = 0; p < g.primCount; p++) {
    const a = g.primStart[p], b = g.primStart[p + 1];
    for (let k = a + 1; k < b; k++) { const x = root(g.vertPoint[a]), y = root(g.vertPoint[k]); if (x !== y) up[x] = y; }
  }
  return Int32Array.from({ length: n }, (_, i) => root(i));
}

// The work a rigid run does (geo/limits.js WORK_LIMITS.rigid), in body steps: every substep of every frame, each body (a
// few counted as four: what a world's step costs however few there are), its hull's points (32 a body step: contacts cost
// more on a hull of many points), the static colliders' triangles (128 a body step: those a body rests on), each floating
// piece's 27 samples of the water (4, or 64 with waves to sum) and each mooring; and once, every point (its hull made),
// every static triangle (its tree), each recorded frame's points (128 a body step) and each mooring's search for its
// nearest point (1,024 points a body step). With the world's options: the position pass, a body step for each body and one
// for every 8 of its points (the corners it tries); the checks, a body step for each body. { units, product }
export function rigidWork(points, pieces, statics, { steps, substeps, floaters = 0, waves = false, moorings = 0, frames = 0, pass = false, checks = false }) {
  const float = floaters * (waves ? 64 : 4), per = Math.max(pieces, 4) + points / 32 + statics / 128 + float + moorings + (pass ? pieces + points / 8 : 0) + (checks ? pieces : 0);
  return { units: steps * substeps * per + points + statics + frames * points / 128 + moorings * points / 1024,
    product: `body steps (${steps} frames x ${substeps} substeps x (${pieces} bodies${pieces < 4 ? ', counted as 4,' : ''} + ${points} points / 32 + ${statics} static triangles / 128${floaters ? ` + ${floaters} floating x ${waves ? 64 : 4}` : ''}${moorings ? ` + ${moorings} moorings` : ''}${pass ? ` + the position pass's ${pieces} bodies and ${points} points / 8` : ''}${checks ? ` + the checks' ${pieces} bodies` : ''}) and ${points} points' hulls, ${statics} triangles' tree${frames ? `, ${frames} frames x ${points} points / 128` : ''}${moorings ? `, ${moorings} moorings x ${points} points / 1024` : ''})` };
}

const rigid = {
  name: 'rigid', version: 2, category: 'simulate',
  summary: 'Rigid bodies falling, sliding, tumbling and settling (Rapier). Each piece of the first input becomes a convex body; the second input is static ground and obstacles (any polygons). Outputs the pieces where they ended up.',
  inputs: { min: 1, max: 3, doc: "Pieces (each connected part, or points grouped by an attribute), then optional static colliders, then optional water: a height field (height, water and the shallow op's other layers) whose shallow water moves the pieces (water.shallow). An input you skip: an empty g.points(name, { positions: [] })." },
  settings: {
    piece: { type: 'string', default: '', doc: "Point attribute saying which piece each point belongs to; '' (default): each connected part of the mesh is a piece." },
    seconds: { type: 'number', max: 3600, default: 2, min: 0 },
    fps: { type: 'int', default: 60, min: 1, max: 1000 },
    substeps: { type: 'int', default: 4, min: 1, max: 100 },
    gravity: { type: 'number', default: 9.81 },
    friction: { type: 'number', default: 0.6, min: 0, doc: 'Coulomb friction coefficient for every contact (bodies and colliders).' },
    restitution: { type: 'number', default: 0.1, min: 0, max: 1, doc: 'Bounciness: 0 stops dead, 1 bounces back fully.' },
    density: { type: 'number', default: 2600, min: 1e-6, doc: 'kg/m^3 (stone about 2600).' },
    linearDamping: { type: 'number', default: 0, min: 0, doc: 'Slows every body\'s motion (per second): drag, such as water.' },
    angularDamping: { type: 'number', default: 0, min: 0, doc: 'Slows every body\'s spin (per second): stands in for rolling resistance, which the engine does not have, so rounded stones do not roll far on gentle slopes.' },
    size: { type: 'number', default: 0, min: 0, doc: 'The typical size of the pieces in metres, which sets contact tolerances (0: the median piece size).' },
    glue: { type: 'string', default: '', doc: 'An attribute (point or prim): pieces with the same value start glued into one body. Empty: every piece on its own.' },
    glueStrength: { type: 'number', default: 0, min: 0, doc: 'Newtons: a glued piece breaks free when a contact pushes on it harder than this (a resting body pushes on the ground with its weight, m g). 0: the glue never breaks.' },
    strictColliders: { type: 'bool', editions: { 3: true }, doc: "Edition 3: true. true: a piece the collider builder refuses (one Rapier would take wrongly: its volume off, or too thin for its length) fails the cook. Left out (editions 1 and 2) or false: that piece collides as Rapier's own hull of it, as before the builder, and detail.rigid.colliderFallback lists it ({ count, pieces })." },
    faceCut: { type: 'bool', default: false, doc: "true: a piece's faces of more than 4 corners are cut so none has (daedala/solvers/colliders), each piece one compound collider of its parts: Rapier's contact takes 4 corners of a face. Off by default: on the destruction example's glued, stacked stones it made the temple fall down by itself (1,430 pieces moved, 30 glue bonds broken, against 11 and none)." },
    gap: { type: 'number', default: 0, min: 0, doc: 'Shrink each body\'s collision shape toward its centre by this much (m), so pieces that fit exactly (from fracture) start apart instead of overlapping by rounding and being thrown off. The drawn pieces are not shrunk. A millimetre or two.' },
    bakeFps: { type: 'int', max: 1000, default: 0, min: 0, doc: 'Frames recorded per second (0 = only the final state). Must divide fps.' },
    water: {
      type: 'object', default: {}, doc: "Water the pieces float in: { level: 0, current: [vx, vz], density: 1025, waves: { wind, heading (degrees), fetch, swell: [height, period, heading], seed }, forces: 'samples' | 'hull', shallow: { ... }, bed: true }. Pieces less dense than it float. forces 'samples' (the default): buoyancy on a grid of points through each piece, drag toward the water's motion. forces 'hull' (daedala/solvers/water-forces, ported from Swash): buoyancy of each piece's hull cut by the water's surface (exact for a convex hull), the push of the sloping water, pressure drag on its wet faces against the current slowed toward the bed, added mass, the bobbing it loses to the waves it makes and the blow of going in. shallow: the third input's height field runs the shallow op (its settings here, but for seconds and fps, which are the rigid op's) in step with the pieces, its water moving them with forces 'hull' (daedala/solvers/surf-bodies: each piece's patch of water read on the GPU each frame; one way, the pieces do not push the water); the field's ground is a static collider too unless bed is false; the field comes out with the result (its layers as the shallow op writes them) and detail.rigid.water.shallow is the shallow op's detail.",
      check: (v, key, op, node) => {
        for (const k of Object.keys(v)) if (!['level', 'current', 'density', 'waves', 'forces', 'shallow', 'bed'].includes(k)) fail('setting_type', `rigid water has no '${k}' (node '${node}').`, { node, op: op.name });
        if (v.forces !== undefined && !['samples', 'hull'].includes(v.forces)) fail('setting_type', `rigid water forces must be 'samples' or 'hull' (node '${node}').`, { node, op: op.name });
        if (v.bed !== undefined && typeof v.bed !== 'boolean') fail('setting_type', `rigid water bed must be true or false (node '${node}').`, { node, op: op.name });
        const out = structuredClone(v);
        if (v.shallow !== undefined) {
          if (!v.shallow || typeof v.shallow !== 'object' || Array.isArray(v.shallow)) fail('setting_type', `rigid water shallow must be the shallow op's settings, an object (node '${node}').`, { node, op: op.name });
          if (v.forces === 'samples') fail('setting_type', `rigid water shallow moves the pieces with forces 'hull' (node '${node}').`, { node, op: op.name });
          for (const k of Object.keys(v.shallow)) if (!SHALLOW_KEYS.includes(k)) fail('setting_type', `rigid water shallow takes the shallow op's ${SHALLOW_KEYS.join(', ')}; not '${k}' (seconds and fps are the rigid op's own) (node '${node}').`, { node, op: op.name });
          if (['level', 'current', 'waves'].some(k => v[k] !== undefined)) fail('setting_type', `rigid water: with shallow the water is the field's; level, current and waves are not taken (node '${node}').`, { node, op: op.name });
          // (each shallow setting's own check now, as given; all of them with their types and defaults when it cooks:
          // validateSettings, graph/graph.js)
          for (const [k, x] of Object.entries(v.shallow)) { const spec = shallowOp.settings[k]; if (x === undefined) continue; shallowType(x, spec, k, node); if (spec.check) spec.check(structuredClone(x), k, shallowOp, `${node}.water.shallow`); }
        }
        return out;
      },
    },
    moorings: { type: 'array', check: SH.shaped(SH.listOf(SH.obj({ at: SH.vec(3), anchor: SH.vec(3), length: SH.num(0, 1e6) }, { required: ['at', 'anchor'] }), 4096)), default: [], doc: 'Lines that only pull: [{ at: [x, y, z] (the nearest piece point), anchor: [x, y, z], length }].' },
    // (the world's options, rigid-options.js; and where Rapier's world is about)
    ...RIGID_OPTION_SETTINGS,
    origin: { type: 'enum', values: ['world', 'pieces'], doc: "Where Rapier's world is about (single precision): 'world', the world's origin (as when left out); 'pieces', the middle of the pieces' bounds, so pieces far from the world's origin move as finely as near it (a slow piece 3 km out did not move at all about the world's origin)." },
  },
  // (the world's self-checks, when asked for, as one of the scene's checks: graph/cook.js)
  reports: (g, s) => (s.checks ? checksReport(g.detail?.rigid?.options?.checks) : []),
  reads: ['P', '(piece)', 'N?', 'v? (starting velocity, averaged per piece)', 'density? (per piece)', '(glue attribute)'], writes: ['P', 'N', 'v', 'frames: P', 'detail.rigid'],
  example: "g.rigid('settle', [pebbles, ground], { seconds: 2.5, friction: 0.9, restitution: 0.03 })",
  pitfalls: [
    'Bodies are the convex hulls of their pieces: hollows and concave shapes are filled in.',
    'Static colliders are triangle meshes: thin shells collide from both sides; give a solid ground some extent.',
    'Pieces that start overlapping each other or the colliders are pushed apart violently. Pieces that fit exactly (from fracture) overlap by rounding: give them a gap of a millimetre or two.',
    'There is no rolling resistance: rounded bodies roll on any slope. angularDamping slows them.',
  ],
  cook: async (ctx, [src, statics, beach], s) => {
    const R = await getRapier();
    const n = src.pointCount, P = src.P;
    if (!n) return src.clone();
    if (s.bakeFps && s.fps % s.bakeFps) ctx.fail('setting_range', `bakeFps (${s.bakeFps}) must divide fps (${s.fps}).`);
    // what the node comes out with (the input's attributes, the points' v, and the frames it records, every point's position
    // in each) and what it holds while it cooks (the pieces: each point's piece and the pieces' points about their centres,
    // in plain arrays and typed ones; their colliders, a hull's points copied and in the physics engine, with a body each;
    // the frames as they are made and once more joined into one), before any is made or the world is started
    const steps = Math.round(s.seconds * s.fps), every = s.bakeFps ? s.fps / s.bakeFps : 0, nf = every ? Math.floor(steps / every) + 1 : 0;
    let held = 0; for (const t of [src.points, src.verts, src.prims]) for (const a of t.map.values()) held += a.data.length;
    plannedFits(ctx.limits, { values: held + (src.points.has('v') ? 0 : 3 * n) + (nf ? nf * n * 3 + nf : 0) }, `rigid (${n} points${nf ? `, ${nf} frames of them` : ''})`);
    if (nf) { ctx.reserve(nf * n * 3, `the frames (${nf} of ${n} points)`); ctx.reserve(nf * n * 3, 'the frames joined'); }
    if (!s.piece) ctx.reserve(2 * n, "the connected parts' arrays");
    ctx.reserve(2 * n, "the points' pieces (plain arrays)");
    for (const what of ["the pieces' points about their centres", "the hulls' points", "the hulls' points in the physics engine"]) ctx.reserve(3 * n, what);
    let pid;
    if (s.piece) {
      if (!src.points.has(s.piece)) ctx.fail('missing_attribute', `rigid groups points into pieces by '${s.piece}', which the input does not have.`, { hint: `Point attributes here: ${src.points.names().join(', ')}. Leave piece empty to use each connected part.` });
      pid = src.points.data(s.piece);
    } else pid = connectedParts(src);

    // pieces: their points, centroid and size
    const groups = new Map();
    for (let i = 0; i < n; i++) { const k = pid[i]; let a = groups.get(k); if (!a) groups.set(k, a = []); a.push(i); }
    const pieces = [...groups.values()].map(idx => {
      let cx = 0, cy = 0, cz = 0;
      for (const i of idx) { cx += P[i * 3]; cy += P[i * 3 + 1]; cz += P[i * 3 + 2]; }
      cx /= idx.length; cy /= idx.length; cz /= idx.length;
      const local = new Float32Array(idx.length * 3);
      let r = 0;
      idx.forEach((i, j) => { local[j * 3] = P[i * 3] - cx; local[j * 3 + 1] = P[i * 3 + 1] - cy; local[j * 3 + 2] = P[i * 3 + 2] - cz; r = Math.max(r, Math.hypot(local[j * 3], local[j * 3 + 1], local[j * 3 + 2])); });
      return { idx, c: [cx, cy, cz], local, r };
    });
    const sizes = pieces.map(p => 2 * p.r).sort((a, b) => a - b), size = s.size || sizes[Math.floor(sizes.length / 2)] || 1;
    // the work, before the world is made (rigidWork): the static colliders' triangles counted as triangulate makes them
    let statTris = 0;
    if (statics?.primCount) for (let q = 0; q < statics.primCount; q++) if (statics.primClosed[q]) statTris += Math.max(0, statics.primStart[q + 1] - statics.primStart[q] - 2);
    const floating = s.water && Object.keys(s.water).length ? pieces.length : 0;
    // (the water's forces on hulls: each step every wet face of every piece, counted as a wave's 64 samples)
    const hullForces = !!(floating && (s.water.forces === 'hull' || s.water.shallow));
    if (s.water.shallow && pieces.length > 256) ctx.fail('too_big', `rigid's water.shallow reads each piece's water on the GPU, at most 256 pieces (PROBE_LIMITS.bodies); this has ${pieces.length}.`, { hint: 'Fewer pieces, or water forces on still water, a current or waves.' });
    if (s.water.shallow && !beach?.fields?.size) ctx.fail('missing_input', "rigid's water.shallow runs on a height field, its third input, which is missing or has no field.", { hint: 'Give the beach as the third input (g.heightfield with height and water layers); an input you skip: an empty g.points(name, { positions: [] }).' });
    // (water.shallow: its field, and its ground's triangles as a static collider, two a cell, counted with the others)
    let shallowField = null;
    if (s.water.shallow) {
      const { pickField } = await import('./fields.js');
      [, shallowField] = pickField(ctx, beach, s.water.shallow.field ?? '');
      if (!shallowField.layers.has('height')) ctx.fail('missing_layer', "rigid's water.shallow needs the field's 'height' layer (the ground).");
      const [fx, fz] = shallowField.dims;
      if (s.water.bed !== false && fx >= 2 && fz >= 2) statTris += 2 * (fx - 1) * (fz - 1);
    }
    const work = rigidWork(n, pieces.length, statTris, { steps, substeps: s.substeps, floaters: floating, waves: !!(floating && (s.water.waves || hullForces)), moorings: s.moorings.length, frames: nf, pass: !!s.positionPass, checks: !!s.checks });
    plannedWork(ctx.limits, 'rigid', work.units, { where: 'rigid', product: work.product, ask: 'Fewer seconds or frames per second, fewer substeps, fewer pieces or points in them, or simpler static colliders' });
    // (a body, a collider and their bookkeeping in the physics engine for each piece: some 64 values; and its record here and
    // in the solver, its centre and the lists it is in: some 32)
    ctx.reserve(64 * pieces.length, `the pieces' bodies (${pieces.length} pieces)`);
    ctx.reserve(32 * pieces.length, `the pieces' records (${pieces.length} pieces)`);
    // (the world's options, before it is made: the pieces' points in Rapier's units (scale); the position pass's parts, 16
    // values a hull's point (its corners, face planes and shared faces), and the static colliders' welded corners and
    // closed parts, 8 values a point; the air's area vectors, 6 values a hull's point; the checks' hulls and records and
    // keepMotion's, 16 values a point and 64 a piece)
    if (s.scale !== undefined && s.scale !== 1) ctx.reserve(3 * n, "the pieces' points in Rapier's units");
    if (s.positionPass) { ctx.reserve(16 * n, "the position pass's parts"); if (statics?.pointCount) ctx.reserve(8 * statics.pointCount, "the position pass's static parts"); }
    if (s.air) ctx.reserve(6 * n, "the air's area vectors");
    if (s.checks || s.keepMotion) ctx.reserve(16 * n + 64 * pieces.length, "the checks' hulls and records");

    // the world (src/solvers/rigid.js, shared with pages): static colliders, then the pieces, glued as the glue attribute says
    // (origin 'pieces': the middle of the pieces' bounds)
    let origin = null;
    if (s.origin === 'pieces') { const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < n; i++) for (let e = 0; e < 3; e++) { lo[e] = Math.min(lo[e], P[i * 3 + e]); hi[e] = Math.max(hi[e], P[i * 3 + e]); } origin = lo.map((x, e) => (x + hi[e]) / 2); }
    // (a piece the collider builder cuts into several parts: what Rapier holds of them, 64 values a part and 15 a point beyond
    // the hull's own, and the work of cutting it, WORK_LIMITS.rigidShapes)
    const shapesWork = workCounter(ctx.limits, 'rigidShapes', { where: 'rigid: making its colliders', product: 'points made into hulls and corners tried', ask: 'Fewer pieces, or fewer points in them' });
    let cutParts = 0;
    const built = (parts, points, hullPoints, k) => { cutParts += parts - 1; ctx.reserve(64 * (parts - 1) + 15 * Math.max(0, points - hullPoints), `piece ${k}: its ${parts} cut parts`); };
    const world = createRigidWorld(R, { gravity: s.gravity, size, dt: 1 / (s.fps * s.substeps), friction: s.friction, restitution: s.restitution, linearDamping: s.linearDamping, angularDamping: s.angularDamping, gap: s.gap, faceCut: s.faceCut, fallback: s.strictColliders !== true, work: shapesWork, built, glueStrength: s.glue && s.glueStrength > 0 ? s.glueStrength : 0, ...rigidOptions(s), ...(origin ? { origin } : {}) });
    // (the world is freed however the cook ends: a run that fails or never starts too)
    try {
      if (statics?.primCount) {
        // (the colliders' triangles, their points and corners, here and in the physics engine)
        const { tri } = triangulate(statics);
        ctx.reserve(tri.length * 4 / 3, "the colliders' triangles");
        for (const what of ['', ' in the physics engine']) { ctx.reserve(3 * statics.pointCount, `the colliders' points${what}`); ctx.reserve(tri.length, `the colliders' corners${what}`); }
        const V = Float32Array.from(statics.P), I = new Uint32Array(tri.length);
        for (let k = 0; k < tri.length; k++) I[k] = statics.vertPoint[tri[k]];
        try { world.addStatic(V, I); } catch (e) { ctx.fail('bad_geometry', e.message); }
      }
      const v0 = src.points.has('v') ? src.points.data('v', { type: 'f32', size: 3 }) : null;
      // glue: which pieces start as one body (the glue attribute's value at a piece's first point, or its first polygon)
      const clusterOf = pieces.map((_, k) => k);
      if (s.glue) {
        let val;
        if (src.points.has(s.glue)) { const a = src.points.data(s.glue); val = p => a[p.idx[0]]; }
        else if (src.prims.has(s.glue)) { const a = src.prims.data(s.glue), primOf = ctx.alloc(Int32Array, n, "each point's first polygon").fill(-1); for (let q = 0; q < src.primCount; q++) for (let k = src.primStart[q]; k < src.primStart[q + 1]; k++) if (primOf[src.vertPoint[k]] < 0) primOf[src.vertPoint[k]] = q; val = p => a[primOf[p.idx[0]]]; }
        else ctx.fail('missing_attribute', `glue names '${s.glue}', which is neither a point nor a prim attribute here.`);
        const ids = new Map(); pieces.forEach((p, k) => { const key = val(p); clusterOf[k] = Number.isNaN(key) ? -1 - k : (ids.has(key) ? ids.get(key) : (ids.set(key, ids.size), ids.size - 1)); });
      }
      const dens = src.points.has('density') ? src.points.data('density', { type: 'f32', size: 1 }) : null;   // per piece (its first point), else the setting
      const cluster = ctx.alloc(Int32Array, clusterOf.length, "the pieces' glued bodies"); cluster.set(clusterOf);
      try {
        world.addPieces(pieces.map(p => ({ local: p.local, c: p.c, density: dens ? dens[p.idx[0]] : s.density })), {
          cluster,
          velocity: v0 ? (c, members) => { let vx = 0, vy = 0, vz = 0, cnt = 0; for (const k of members) for (const i of pieces[k].idx) { vx += v0[i * 3]; vy += v0[i * 3 + 1]; vz += v0[i * 3 + 2]; cnt++; } return [vx / cnt, vy / cnt, vz / cnt]; } : null,
        });
      } catch (e) {
        if ((e.code !== 'bad_geometry' && e.code !== 'over_limit') || e.piece === undefined) throw e;
        const p = pieces[e.piece];
        // (the collider builder's own reason, when it is not a flat piece: solvers/colliders.js; with strictColliders, edition
        // 3's)
        if (e.code === 'over_limit' || !/no convex hull/.test(e.message)) ctx.fail(e.code, `Piece ${e.piece}${s.piece ? ` (${s.piece} = ${pid[p.idx[0]]})` : ''}: ${e.message.replace(/^Piece \d+: /, '')}`, { hint: `${e.hint ?? 'A piece too thin or too long for Rapier: drawn thicker, or in shorter pieces.'} strictColliders: false gives it Rapier's own hull, as before the collider builder.` });
        ctx.fail('bad_geometry', `Piece ${e.piece}${s.piece ? ` (${s.piece} = ${pid[p.idx[0]]})` : ''}, ${p.idx.length} points, has no convex hull: it is flat or a single point.`, { hint: 'Rigid bodies need some thickness: remove flat pieces (blast) or extrude them.' });
      }

      // water.shallow: the field's ground as a static collider too (unless bed is false), cell centre to cell centre
      if (shallowField) {
        const [fx, fz] = shallowField.dims;
        if (s.water.bed !== false && fx >= 2 && fz >= 2) {
          const { heightfieldMesh } = await import('../solvers/surf-bodies.js');
          for (const what of ['', ' in the physics engine']) { ctx.reserve(3 * fx * fz, `the bed's points${what}`); ctx.reserve(6 * (fx - 1) * (fz - 1), `the bed's corners${what}`); }
          const { V, I } = heightfieldMesh(fx, fz, shallowField.dx, [shallowField.origin[0], shallowField.origin[2]], shallowField.layer('height'));
          world.addStatic(V, I);
        }
      }
      // water: every piece floats (forces 'samples': a 3 x 3 x 3 grid of slabs through its bounds, its collider's volume shared
      // among them; 'hull' or shallow: Swash's forces on its hull, water-forces.js); lines
      // (each piece's hull as the water forces take it: its corners, their indices and its faces' normals, some 32 values a
      // point of the piece, water-forces.js hullShape)
      if (hullForces) ctx.reserve(32 * n, "the water forces' hull shapes");
      if (hullForces && s.glue) ctx.fail('setting_range', "rigid's water forces 'hull' move single pieces, and glue joins pieces into bodies.", { hint: "Leave glue out, or use forces: 'samples'." });
      if (hullForces && !s.water.shallow) {
        const { waterPatch } = await import('../solvers/water-forces.js');
        let sea = null;
        if (s.water.waves) { const { createOcean } = await import('../solvers/ocean.js'), W = s.water.waves, deg = Math.PI / 180; sea = createOcean({ wind: W.wind ?? 8, heading: (W.heading ?? 0) * deg, fetch: W.fetch ?? 20000, swell: W.swell ? { height: W.swell[0], period: W.swell[1], heading: W.swell[2] * deg } : undefined, seed: W.seed ?? 1 }); }
        const level = s.water.level ?? 0, cur = s.water.current ?? [0, 0];
        // still water, a current, or waves (the surface and its slope there, the orbital velocity at the body's depth, the
        // surface's own rise)
        const patch = sea
          ? (x, z, t, y) => { const eta = sea.heightAt(x, z, t), [sx, sz] = sea.slopeAt(...sea.startOf(x, z, t), t), v = sea.velocityAt(x, Math.min(y ?? 0, level + eta) - level, z, t), up = sea.velocityAt(x, eta, z, t)[1]; return waterPatch({ level: level + eta, gx: sx, gz: sz, u: v[0] + cur[0], v: v[2] + cur[1], rise: up, cx: x, cz: z, t }); }
          : (x, z, t) => waterPatch({ level, u: cur[0], v: cur[1], cx: x, cz: z, t });
        pieces.forEach((p, k) => world.addWaterBody(k, { water: patch, density: s.water.density ?? 1025 }));
      }
      if (s.water && Object.keys(s.water).length && !hullForces) {
        let sea = null;
        if (s.water.waves) { const { createOcean } = await import('../solvers/ocean.js'), W = s.water.waves, deg = Math.PI / 180; sea = createOcean({ wind: W.wind ?? 8, heading: (W.heading ?? 0) * deg, fetch: W.fetch ?? 20000, swell: W.swell ? { height: W.swell[0], period: W.swell[1], heading: W.swell[2] * deg } : undefined, seed: W.seed ?? 1 }); }
        const level = s.water.level ?? 0, cur = s.water.current ?? [0, 0];
        const water = sea ? (x, z, t) => level + sea.heightAt(x, z, t) : () => level;
        const flow = sea ? (x, y, z, t) => { const v = sea.velocityAt(x, y - level, z, t); return [v[0] + cur[0], v[1], v[2] + cur[1]]; } : (cur[0] || cur[1]) ? () => [cur[0], 0, cur[1]] : null;
        pieces.forEach((p, k) => {
          const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
          for (let j = 0; j < p.local.length; j += 3) for (let c = 0; c < 3; c++) { mn[c] = Math.min(mn[c], p.local[j + c]); mx[c] = Math.max(mx[c], p.local[j + c]); }
          const pts = []; for (const a of [1 / 6, 1 / 2, 5 / 6]) for (const b of [1 / 6, 1 / 2, 5 / 6]) for (const c of [1 / 6, 1 / 2, 5 / 6]) pts.push(mn[0] + (mx[0] - mn[0]) * a, mn[1] + (mx[1] - mn[1]) * b, mn[2] + (mx[2] - mn[2]) * c);
          const vol = world.volume(k) || (mx[0] - mn[0]) * (mx[1] - mn[1]) * (mx[2] - mn[2]);
          world.addFloater(k, { points: pts, volumes: vol / 27, heights: (mx[1] - mn[1]) / 3, water, flow, density: s.water.density ?? 1025 });
        });
      }
      for (const m of s.moorings) {
        let best = 0, bd = Infinity; for (let i = 0; i < n; i++) { const d = (P[i * 3] - m.at[0]) ** 2 + (P[i * 3 + 1] - m.at[1]) ** 2 + (P[i * 3 + 2] - m.at[2]) ** 2; if (d < bd) { bd = d; best = i; } }
        const k = pieces.findIndex(p => p.idx.includes(best)), p = pieces[k];
        world.addRope(k, [P[best * 3] - p.c[0], P[best * 3 + 1] - p.c[1], P[best * 3 + 2] - p.c[2]], m.anchor, m.length);
      }

      // place every point of every piece by its collision shape's transform (the body's, with the piece's offset in it)
      const place = (out, normals) => {
        pieces.forEach((p, k) => {
          const { t, q } = world.transform(k);
          const { x, y, z, w } = q;
          const m = [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)];
          p.idx.forEach((i, j) => {
            const lx = p.local[j * 3], ly = p.local[j * 3 + 1], lz = p.local[j * 3 + 2];
            out[i * 3] = m[0] * lx + m[1] * ly + m[2] * lz + t.x; out[i * 3 + 1] = m[3] * lx + m[4] * ly + m[5] * lz + t.y; out[i * 3 + 2] = m[6] * lx + m[7] * ly + m[8] * lz + t.z;
            if (normals) { const [nx, ny, nz] = [normals.src[i * 3], normals.src[i * 3 + 1], normals.src[i * 3 + 2]]; normals.dst[i * 3] = m[0] * nx + m[1] * ny + m[2] * nz; normals.dst[i * 3 + 1] = m[3] * nx + m[4] * ny + m[5] * nz; normals.dst[i * 3 + 2] = m[6] * nx + m[7] * ny + m[8] * nz; }
          });
        });
      };
      const frames = [], times = [];
      if (every) { frames.push(Float32Array.from(P)); times.push(0); }
      const advance = k => {
        for (let j = 0; j < s.substeps; j++) world.step();
        world.frame();
        if (every && k % every === 0) { const f = new Float32Array(n * 3); place(f); frames.push(f); times.push(k / s.fps); }
      };
      let shallowOut = null, coupled = null;
      if (s.water.shallow) {
        // the field's shallow water run in step with the pieces: each frame the water first, then each piece's patch of it
        // read where it is, then the pieces' steps (surf-bodies.js)
        const { validateSettings } = await import('../graph/graph.js'), { coupleSurf } = await import('../solvers/surf-bodies.js');
        const ss = validateSettings(shallowOp, { ...s.water.shallow, seconds: s.seconds, fps: s.fps }, 'water.shallow');
        shallowOut = await cookShallow(ctx, beach, ss, {
          start: (sim, { gpu }) => { coupled = coupleSurf(gpu.renderer, sim, world, pieces.map((_, k) => ({ piece: k, density: s.water.density ?? 1025 }))); },
          frame: async k => { coupled.sync(); await coupled.read((k + 1) / s.fps); advance(k + 1); },
        });
      } else for (let k = 1; k <= steps; k++) advance(k);

      const g = src.clone();
      const N = g.points.has('N') ? { src: src.points.data('N', { type: 'f32', size: 3 }), dst: g.points.data('N') } : null;
      place(g.P, N);
      const v = g.points.has('v') ? g.points.data('v', { type: 'f32', size: 3 }) : g.points.add('v', 'f32', 3).data;
      let maxSpeed = 0, asleep = 0;
      const bodies = world.bodies();
      for (const b of bodies) { const lv = b.linvel(); maxSpeed = Math.max(maxSpeed, Math.hypot(lv.x, lv.y, lv.z) / (s.scale ?? 1)); if (b.isSleeping()) asleep++; }
      pieces.forEach((p, k) => { const lv = world.velocity(k); for (const i of p.idx) { v[i * 3] = lv.x; v[i * 3 + 1] = lv.y; v[i * 3 + 2] = lv.z; } });
      if (every) { const data = new Float32Array(frames.length * n * 3); frames.forEach((f, k) => data.set(f, k * n * 3)); g.frames = { fps: s.bakeFps, times: Float32Array.from(times), attribs: new Map([['P', { size: 3, data }]]) }; }
      const opts = world.options();
      // (bodies at rest held up only by Rapier's predicted contacts: rigid.js restingOnAir, with the prediction it used, m)
      const prediction = world.world.integrationParameters.normalizedPredictionDistance * world.world.lengthUnit / (s.scale ?? 1);
      const hovering = world.restingOnAir(1e-4).map(h => ({ ...h, ...(s.piece && pid ? { id: pid[pieces[h.piece].idx[0]] } : {}) }));
      // (pieces the collider builder refused, given Rapier's own hull of them: listed, by their ids where the node names them)
      ctx.log?.(`${pieces.length} pieces, ${cutParts} parts more from cutting them, ${shapesWork.total} units making their colliders`);
      const fb = world.fallbacks(), colliderFallback = fb.length ? { count: fb.length, pieces: fb.slice(0, 100).map(f => (s.piece && pid ? pid[pieces[f.piece].idx[0]] : f.piece)), why: fb[0].why } : null;
      if (shallowOut) for (const [name, F] of shallowOut.fields) g.fields.set(name, F);
      // (each piece's water: with water.shallow and no frame run, the run never made its water bodies, so it has none)
      const coupledOrFlat = k => (s.water.shallow && !coupled ? { submerged: 0, part: 0, wetness: 0 } : world.waterBody(k));
      const waterDetail = hullForces ? { water: { forces: 'hull', pieces: pieces.slice(0, 64).map((p, k) => { const w = coupledOrFlat(k); return { piece: s.piece && pid ? pid[p.idx[0]] : k, submerged: +w.submerged.toPrecision(5), part: +w.part.toFixed(4), wetness: +w.wetness.toFixed(3) }; }), ...(shallowOut ? { shallow: shallowOut.detail.shallow } : {}) } } : {};
      g.detail.rigid = { ...waterDetail, bodies: bodies.length, pieces: pieces.length, broken: world.broken, seconds: steps / s.fps, substeps: s.substeps, size: +size.toPrecision(4), asleep, maxSpeed: +maxSpeed.toPrecision(4), prediction: +prediction.toPrecision(4), hovering, ...(hovering.length ? { hoveringHint: `held off what they rest on by contacts predicted ${(prediction * 1000).toPrecision(3)} mm ahead (Rapier's 0.02 of the size unless predictionDistance is given): set predictionDistance (m) under the gaps they sit in` } : {}), ...(colliderFallback ? { colliderFallback } : {}), ...(Object.keys(opts).length ? { options: opts } : {}) };
      return g;
    } finally { world.free(); }
  },
};

export default [rigid];
