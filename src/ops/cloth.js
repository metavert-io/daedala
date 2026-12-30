// cloth: awnings, tarps, banners, flags and laundry (src/solvers/cloth.js): a triangle mesh held by its edges and bending,
// pushed by the wind, tied to anchors that can break, stopped by the ground, and filling with rain that spills off its edges.
import { triangulate, Geometry } from '../geo/geometry.js';
import { fail } from '../errors.js';
import { createCloth, tearMaterial, edgesAlong, tornFrames, TEAR_MATERIALS } from '../solvers/cloth.js';
import { plannedFits, plannedWork } from '../geo/limits.js';

const checkTies = (v, key, op, node) => v.map((t, k) => {
  const bad = m => fail('setting_type', `${op.name} tie ${k} (node '${node}'): ${m}`, { node, op: op.name });
  if (!t || !Array.isArray(t.at) || t.at.length !== 3 || !t.at.every(Number.isFinite)) bad('at must be [x, y, z] (the cloth point nearest it is tied).');
  if (!Array.isArray(t.anchor) || t.anchor.length !== 3 || !t.anchor.every(Number.isFinite)) bad('anchor must be [x, y, z].');
  for (const name of Object.keys(t)) if (!['at', 'anchor', 'length', 'strength'].includes(name)) bad(`unknown key '${name}'.`);
  return { at: t.at, anchor: t.anchor, length: t.length ?? 0, strength: t.strength ?? 0 };
});

// What the cloth solver holds, array by array, in values (src/solvers/cloth.js createCloth, for n points and nt triangles,
// held by `holds` pins and ties): the triangles copied, the points' positions, velocities, previous positions, areas and
// water (Float64), their pinned and edge flags (bytes), each triangle's normal (Float64); in plain arrays and objects
// (counted at 8 bytes an element) the edges, at most three a triangle, each with its two points and the triangles on it
// (twelve values an edge), the constraints along and across them (five elements each: fourteen values with the array), and
// with 64 holds or fewer a tether from every point to every hold (seven elements: eighteen values); with reactions (the
// machine op's cloths) the pull on each pinned point (Float64 xyz).
export function clothArrays(n, nt, holds, { reactions = false } = {}) {
  return [
    [3 * nt, 'triangles'], [6 * n, 'positions'], [6 * n, 'velocities'], [6 * n, 'previous positions'], [2 * n, 'areas'], [2 * n, 'water'], [n / 2, 'flags'], [6 * nt, "triangles' normals"],
    [36 * nt, 'edges'], [63 * nt, 'constraints'], [holds <= 64 ? 18 * holds * n : 0, `tethers (${holds} holds)`],
    ...(reactions ? [[6 * n, 'reactions']] : []),
  ];
}

// The work a cloth run does (geo/limits.js WORK_LIMITS.cloth), in point passes (src/solvers/cloth.js as it is): every
// substep of every frame, each point (and once more for each obstacle box), three a triangle (the constraints along and
// across its edges), each tie and each tether (with 64 holds or fewer, one from every point to every hold); every frame,
// eight a point and a triangle (the air on each triangle, the rain and the water, the frame recorded); and once, eight a
// triangle (its edges and constraints made), two a tether and every point for each tie (the nearest point found).
// { units, product }
export function clothWork(points, triangles, { steps, substeps, holds, ties, boxes }) {
  const tethers = holds <= 64 ? holds * points : 0, pass = points * (1 + boxes) + 3 * triangles + ties + tethers;
  return { units: steps * (substeps * pass + 8 * (points + triangles)) + 8 * triangles + 2 * tethers + ties * points,
    product: `point passes (${steps} frames x (${substeps} substeps x (${points} points x (1 + ${boxes} boxes) + 3 x ${triangles} triangles + ${ties} ties + ${tethers} tethers) + 8 x (${points} points + ${triangles} triangles)) and ${ties} ties x ${points} points to find)` };
}

const checkTear = (v, key, op, node) => {
  const bad = m => fail('setting_type', `${op.name} tear (node '${node}'): ${m}`, { node, op: op.name });
  for (const k of Object.keys(v)) if (!['material', 'strength', 'stiffness', 'strain', 'energy', 'grain', 'weave', 'cut', 'tip', 'every', 'perCheck', 'density', 'bend'].includes(k)) bad(`unknown key '${k}'.`);
  if (v.material !== undefined && !Object.hasOwn(TEAR_MATERIALS, v.material)) bad(`material must be one of ${Object.keys(TEAR_MATERIALS).join(', ')}.`);
  const num = x => typeof x === 'number' && Number.isFinite(x) && x > 0, pair = x => num(x) || (Array.isArray(x) && x.length === 2 && x.every(num));
  for (const k of ['strength', 'stiffness', 'strain']) if (v[k] !== undefined && !pair(v[k])) bad(`${k} must be a number above 0 or two of them [along, across].`);
  if (v.energy !== undefined && !(pair(v.energy))) bad('energy must be a number above 0 (J/m) or two of them.');
  if (Object.keys(v).length && v.material === undefined && v.strain === undefined) bad('give a material or a strain at break.');
  if (v.grain !== undefined && !(Array.isArray(v.grain) && v.grain.length === 3 && v.grain.every(Number.isFinite) && v.grain.some(x => x !== 0))) bad('grain must be [x, y, z], not zero.');
  if (v.cut !== undefined && !(Array.isArray(v.cut) && v.cut.length <= 256 && v.cut.every(c => Array.isArray(c) && c.length === 2 && c.every(p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite))))) bad('cut must be [[[x, y, z], [x, y, z]], ...] (at most 256).');
  for (const k of ['density', 'bend']) if (v[k] !== undefined && !num(v[k])) bad(`${k} must be a number above 0.`);
  for (const k of ['tip', 'every', 'perCheck']) if (v[k] !== undefined && !(num(v[k]) && v[k] <= 1000)) bad(`${k} must be a number above 0.`);
  return structuredClone(v);
};

const cloth = {
  name: 'cloth', version: 4, category: 'simulate',
  summary: 'Cloth (awnings, tarps, banners, flags, laundry): a mesh held along its edges and against bending (XPBD), pushed by the wind across each triangle, pinned or tied to anchors that break past their strength, stopped by the ground, and filling with rain that runs downhill and pours off a free edge once it drops below the pool. Outputs the mesh where it ended (water per point) and optionally its frames.',
  inputs: { min: 1, max: 2, doc: "The cloth (polygons; a point attribute 'pin' > 0 holds a point still), then an optional ground (its first height field)." },
  settings: {
    seconds: { type: 'number', max: 3600, default: 3, min: 0 },
    fps: { type: 'int', default: 60, min: 1, max: 1000 },
    substeps: { type: 'int', default: 16, min: 1, max: 1000 },
    density: { type: 'number', default: 0.25, min: 1e-4, doc: 'kg/m^2 (canvas 0.3 to 0.5, plastic sheet 0.1).' },
    stretch: { type: 'number', default: 0, min: 0, doc: 'Compliance along the edges (m/N); 0: as stiff as the steps allow.' },
    tension: { type: 'number', default: 0, min: 0, max: 0.3, doc: "Pre-tension: the cloth's rest lengths shortened by this share, so a sheet pinned where it was laid out pulls taut between its holds (a tent's fly over its poles, a sail, a drum skin): flat panels, crisp creases from the pins, a little sag only where it is free. 0.01 to 0.04 for a pitched fly." },
    bend: { type: 'number', default: 0.01, min: 0, doc: 'Compliance against bending: larger folds more easily.' },
    damping: { type: 'number', default: 0.5, min: 0, doc: 'Per second.' },
    drag: { type: 'number', default: 0.6, min: 0, doc: 'How hard the air pushes across the cloth: N per m^2 per (m/s)^2 of wind across the face (about half the air density times a drag coefficient).' },
    wind: { type: 'vec3', default: [0, 0, 0] },
    gust: { type: 'number', default: 0, min: 0, doc: 'Gusts: the wind varies by up to this share, over seconds and metres.' },
    rain: { type: 'number', default: 0, min: 0, doc: 'Rain landing on the cloth, mm per hour (it collects where the cloth faces up and makes it heavier).' },
    capacity: { type: 'number', default: 2, min: 0, doc: 'Water (kg/m^2) an edge point holds before the excess runs off.' },
    ties: { type: 'array', default: [], check: checkTies, doc: '[{ at: [x, y, z] (the nearest cloth point is tied), anchor: [x, y, z], length (m), strength (N; 0: unbreakable) }]' },
    obstacles: { type: 'array', default: [], check: (v, key, op, node) => v.map((b, k) => { const ok = q => Array.isArray(q) && q.length === 3 && q.every(Number.isFinite); if (!b || !ok(b.min) || !ok(b.max) || b.min.some((x, c) => x > b.max[c])) fail('setting_type', `${op.name} obstacle ${k} (node '${node}') must be { min: [x, y, z], max: [x, y, z] } with min <= max.`, { node, op: op.name }); return { min: b.min.slice(), max: b.max.slice() }; }), doc: 'Boxes the cloth cannot pass through: [{ min: [x, y, z], max: [x, y, z] }] (signs, poles, crates).' },
    thickness: { type: 'number', default: 0.01, min: 0, doc: 'How far off the ground and the obstacles the cloth stops (m).' },
    bakeFps: { type: 'int', max: 1000, default: 0, min: 0, doc: 'Frames recorded per second (0: only the end). Must divide fps.' },
    tear: {
      type: 'object', default: {}, check: checkTear,
      doc: "Tearing: { material: 'paper' | 'cardboard' | 'fabric', strength: [u, v] (N/m), strain: [u, v] (strain at break), energy (tear energy, J/m), grain: [x, y, z] (machine direction or warp), weave (tears only along threads), cut: [[[x, y, z], [x, y, z]], ...] (starter cuts along the mesh's edges between two points), density (kg/m^2), bend }. A material brings its own density and bend where the node's are left at their defaults. The sheet parts where it is strained past what the material holds; the output has a point for each copy made where it parted (its attributes from the point it was copied from), and frames of every point (each copy where its point was until it parted). {} (default): no tearing.",
    },
  },
  reads: ['P', 'pin?', 'height fields (second input)'], writes: ['P', 'v', 'water', 'frames: P', 'detail.cloth'],
  example: "g.cloth('awning', sheet, { seconds: 4, wind: [3, 0, 0], gust: 0.5, ties: [{ at: [0, 3, 0], anchor: [0, 3.2, 0], length: 0.2 }] })",
  pitfalls: ['Coarse meshes (a few hundred points) are enough for awnings and tarps, and fast; fine ones need more substeps to stay unstretched.', 'A point needs a pin or a tie somewhere, or the cloth just falls.'],
  cook(ctx, [src, groundGeo], s) {
    const { tri, prim } = triangulate(src);
    if (!tri.length) ctx.fail('nothing_to_simulate', 'The cloth input has no polygons.');
    ctx.reserve(tri.length * 4 / 3, "the cloth's triangles");
    if (s.bakeFps && s.fps % s.bakeFps) ctx.fail('setting_range', `bakeFps (${s.bakeFps}) must divide fps (${s.fps}).`);
    const P = src.P, n = src.pointCount, pin = src.points.has('pin') ? src.points.data('pin') : null, nt = tri.length / 3;
    // what the node comes out with (the input's attributes, the points' v and water, and the frames it records, every point's
    // position in each) and what it holds while it cooks (the solver's arrays, the frames as they are made and once more
    // joined into one, the last state's attributes), before any is made or the solver is started
    // (a sheet that tears has room for twice its points and 64 more, the copies made where it parts: its output, frames and
    // solver are planned for that many)
    const steps = Math.round(s.seconds * s.fps), every = s.bakeFps ? s.fps / s.bakeFps : 0, nf = every ? Math.floor(steps / every) : 0;
    const tearing = Object.keys(s.tear).length ? s.tear : null, room = tearing ? 2 * n + 64 : n;
    let held = 0; for (const t of [src.points, src.verts, src.prims]) for (const a of t.map.values()) held += a.data.length;
    plannedFits(ctx.limits, { values: held * room / n + (src.points.has('v') ? 0 : 3 * room) + (src.points.has('water') ? 0 : room) + (nf ? nf * room * 3 + nf : 0) }, `cloth (${room} points${nf ? `, ${nf} frames of them` : ''})`);
    let holds = s.ties.length; if (pin) for (let i = 0; i < n; i++) if (pin[i] > 0) holds++;
    // the work, before the solver is made (clothWork)
    const work = clothWork(n, nt, { steps, substeps: s.substeps, holds, ties: s.ties.length, boxes: s.obstacles.length });
    plannedWork(ctx.limits, 'cloth', work.units, { where: 'cloth', product: work.product, ask: 'Fewer seconds or frames per second, fewer substeps, a coarser mesh, or fewer ties or obstacles' });
    for (const [v, what] of clothArrays(n, nt, holds)) ctx.reserve(v, `the cloth solver's ${what} (${n} points, ${nt} triangles)`);
    // (and a step's own arrays, made each frame: the air's push on every point, with rain the water's moves and catch)
    ctx.reserve((s.rain ? 10 : 6) * n, `a cloth step's arrays (${n} points)`);
    if (nf) { ctx.reserve(nf * room * 3, `the frames (${nf} of ${room} points)`); ctx.reserve(nf * room * 3, 'the frames joined'); }
    // (tearing: the room for copies in every point array, about 40 values a point; each triangle's rest shape and its edges'
    // records, about 90 values a triangle; and the starter cuts' search, a set of neighbours a point)
    if (tearing) ctx.reserve(40 * room + 90 * nt + (tearing.cut?.length ? 16 * n : 0), `a tearing cloth's room for copies and its triangles' rest shapes (${room} points, ${nt} triangles)`);
    const tris = ctx.alloc(Int32Array, tri.length, "the cloth's triangles' points");
    for (let k = 0; k < tri.length; k++) tris[k] = src.vertPoint[tri[k]];
    const nearest = at => { let best = 0, d = Infinity; for (let i = 0; i < n; i++) { const e = (P[i * 3] - at[0]) ** 2 + (P[i * 3 + 1] - at[1]) ** 2 + (P[i * 3 + 2] - at[2]) ** 2; if (e < d) { d = e; best = i; } } return best; };
    const hf = groundGeo ? [...groundGeo.fields.values()].find(f => f.kind === 'height' && f.layers.has('height')) : null;
    if (groundGeo && !hf) ctx.fail('missing_layer', 'The ground input has no height field with a height layer.');
    const ground = hf ? (() => { const h = hf.layer('height'), [nx, nz] = hf.dims; return (x, z) => { const qx = (x - hf.origin[0]) / hf.dx - 0.5, qz = (z - hf.origin[2]) / hf.dx - 0.5, i = Math.floor(qx), k = Math.floor(qz), tx = qx - i, tz = qz - k; const at = (a, b) => h[Math.min(nz - 1, Math.max(0, k + b)) * nx + Math.min(nx - 1, Math.max(0, i + a))]; return (at(0, 0) * (1 - tx) + at(1, 0) * tx) * (1 - tz) + (at(0, 1) * (1 - tx) + at(1, 1) * tx) * tz; }; })() : null;
    const pinned = pin ? ctx.alloc(Uint8Array, pin.length, "the cloth's pinned points") : null;
    if (pin) for (let i = 0; i < pin.length; i++) pinned[i] = pin[i] > 0 ? 1 : 0;
    const tear = tearing ? tearMaterial({ ...tearing, cut: (tearing.cut ?? []).flatMap(([a, b]) => edgesAlong(P, tris, a, b)), capacity: 2 * n + 64 }) : null;
    if (tear) ctx.reserve(24 * (n + 64), "a tearing cloth's room for copies and its triangles' rest shapes");
    // (a material that tears brings its own weight and bending with it, unless the node's density or bend are set to
    // something else than their defaults; tear's own density and bend say either outright)
    const own = key => (tear?.[key] !== undefined && (tearing[key] !== undefined || s[key] === cloth.settings[key].default) ? tear[key] : s[key]);
    const sim = createCloth({ P, tris, density: own('density'), pinned, tear, ties: s.ties.map(t => ({ point: nearest(t.at), anchor: t.anchor, length: t.length, strength: t.strength })),
      stretch: s.stretch, tension: s.tension, bend: own('bend'), damping: s.damping, drag: s.drag, ground, boxes: s.obstacles, thickness: s.thickness, rain: s.rain / 3600, capacity: s.capacity });
    const base = s.wind, gust = s.gust;
    const wind = (base[0] || base[1] || base[2]) ? (x, y, z, t) => { const f = 1 + gust * (Math.sin(t * 1.3 + x * 0.2) * 0.6 + Math.sin(t * 3.1 + z * 0.37) * 0.4); return [base[0] * f, base[1] * f, base[2] * f]; } : null;
    const frames = [];
    let spilled = 0, waterMax = 0;
    for (let k = 0; k < steps; k++) {
      sim.step(1 / s.fps, s.substeps, wind, k / s.fps);
      for (const e of sim.spills) spilled += e.mass;
      waterMax = Math.max(waterMax, sim.waterTotal());
      if (every && (k + 1) % every === 0) frames.push(Float32Array.from(sim.P.subarray(0, sim.n * 3)));
      if (!Number.isFinite(sim.P[0])) ctx.fail('sim_diverged', 'The cloth blew up.', { hint: 'Use more substeps, or less drag or wind.' });
    }
    if (sim.n !== n) return tornOutput(ctx, src, { tri, prim }, sim, frames, s, { spilled, waterMax, steps });
    // (a sheet that may tear and did not has its room for copies still empty behind its points: left out)
    const out = src.clone(), f32 = (a, size, what) => { const c = ctx.alloc(Float32Array, n * size, `the cloth's ${what}`); c.set(a.subarray(0, n * size)); return c; };
    out.points.set('P', 'f32', 3, f32(sim.P, 3, 'positions'));
    out.points.set('v', 'f32', 3, f32(sim.V, 3, 'velocities'));
    out.points.set('water', 'f32', 1, f32(sim.water, 1, 'water'));
    if (frames.length) { const data = new Float32Array(frames.length * n * 3); frames.forEach((f, q) => data.set(f, q * n * 3)); out.frames = { fps: s.bakeFps, times: Float32Array.from(frames, (_, q) => (q + 1) / s.bakeFps), attribs: new Map([['P', { size: 3, data }]]) }; }
    out.detail.cloth = { points: n, triangles: tris.length / 3, seconds: steps / s.fps, broken: sim.broken, spilled, waterMax, water: sim.waterTotal(), stretch: sim.stretch(), ...(tear ? { torn: 0, cuts: sim.cuts } : {}) };
    return out;
  },
};

// A torn sheet's output: a point for every point the solver has (copies where it parted take the attributes of the input point
// they come from), its triangles as the solver has them now (each corner with the attributes of the input vertex it was cut
// from, each triangle with its polygon's), and frames of every point (a copy where its point was until it
// parted: the solver's root and the time it parted say which and when).
function tornOutput(ctx, src, cut, sim, frames, s, { spilled, waterMax, steps }) {
  const N = sim.n, root = sim.root, parent = sim.parent, g = new Geometry();
  const carry = (table, from, what) => { let v = 0; for (const a of table.map.values()) v += a.size * from.length; if (v) ctx.reserve(v, `the torn cloth's ${what} attributes`); return table.select(from); };
  const f32 = (a, size, what) => { const c = ctx.alloc(Float32Array, N * size, `the torn cloth's ${what}`); c.set(a.subarray(0, N * size)); return c; };
  g.points = carry(src.points, root.subarray(0, N), 'point');
  g.points.set('P', 'f32', 3, f32(sim.P, 3, 'positions'));
  g.points.set('v', 'f32', 3, f32(sim.V, 3, 'velocities'));
  g.points.set('water', 'f32', 1, f32(sim.water, 1, 'water'));
  const tri = sim.tris, polys = []; for (let t = 0; t < tri.length; t += 3) polys.push([tri[t], tri[t + 1], tri[t + 2]]);
  g.setPolys(polys, true);
  g.verts = carry(src.verts, cut.tri, 'vertex'); g.prims = carry(src.prims, cut.prim, 'primitive');
  for (const [k, f] of src.fields) g.fields.set(k, f.clone());
  if (frames.length) {
    const data = tornFrames(frames, parent, N);
    g.frames = { fps: s.bakeFps, times: Float32Array.from(frames, (_, q) => (q + 1) / s.bakeFps), attribs: new Map([['P', { size: 3, data }]]) };
  }
  g.detail = { ...src.detail, cloth: { points: N, input: src.pointCount, triangles: tri.length / 3, seconds: steps / s.fps, broken: sim.broken, spilled, waterMax, water: sim.waterTotal(), stretch: sim.stretch(), torn: N - src.pointCount, cuts: sim.cuts, full: N >= sim.capacity } };
  return g;
}

export default [cloth];
