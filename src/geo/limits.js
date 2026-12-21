// What any one node's geometry may hold, and the guards that keep generators and solvers from looping without end
// (plain JavaScript, browser-safe). The per-input limits (PNG_LIMITS, MAKEHUMAN_LIMITS, CAMPFIRE_LIMITS...) check what a
// file or a setting claims; these are the backstop for whatever one of them misses:
//
//   - cook() checks every op's output against GEO_LIMITS (points, prims, vertices, the numbers it holds: attribute values,
//     field layers and recorded frames; and the characters of its str attributes), or against the cook's own `limits`
//     (tighter or looser, for every node). An op's own settings may raise GEO_LIMITS (op.limits(settings), e.g. scatter's
//     count), never past GEO_CEILING and never past a limit the cook was given: a caller's limits are a ceiling too;
//   - ops that allocate from their settings check what they are about to make against the node's limits (ctx.limits:
//     plannedFits) before they allocate it, so a setting that asks for too much fails at once, not after the memory is gone;
//   - the builders that grow geometry in plain arrays (the twig op's Shape, the desert plants' PlantMesh) check
//     GEO_LIMITS.builder as each point is added, so a runaway generator stops long before memory does;
//   - loopGuard(what, max) is a counter for the step and iteration loops of the solvers and generators: past `max`
//     iterations it throws, naming the loop;
//   - the work an op's loops will do (steps x cells, walkers x steps, nodes x frames x substeps x iterations...) is counted
//     from its settings and input before the loop starts and held to its budget (WORK_LIMITS: plannedWork; workCounter for
//     work only known as it goes), so a setting cannot make a cook run for hours. The counts are the op's own, never a
//     clock: whether a node fits never depends on the machine or its load, and its cache key stays what it was. The one
//     raise is the cook's own `limits.work`, a multiplier for every budget (at most WORK_CEILING), which no scene setting
//     and no param reaches.
//
// All of them throw a DaedalaError with the code 'over_limit'.
import { DaedalaError } from '../errors.js';

export const GEO_LIMITS = Object.freeze({
  points: 1 << 24,       // per node's output
  prims: 1 << 24,
  vertices: 1 << 26,
  values: 1 << 28,       // attribute values in all (points, vertices and prims, every component)
  builder: 1 << 22,      // points a builder holds in plain arrays (about 8 bytes a number: some 1.5 GB at the limit)
  iterations: 1 << 28,   // a guarded loop's default
  chars: 1 << 28,        // characters in all of the str attributes' strings
});
// What no op's own ask raises a limit past (op.limits): scatter's largest count, with room for its attributes
export const GEO_CEILING = Object.freeze({ points: 1 << 26, prims: 1 << 26, vertices: 1 << 28, values: 1 << 30, chars: 1 << 28 });
const KEYS = ['points', 'prims', 'vertices', 'values', 'chars'];

// The work one node may do, in each op's own units, counted from its settings and input. Each is sized so the most it
// allows takes about one to three minutes on an Apple M-series machine, and at least ten times what the largest real use
// asks (the built-in examples, the tests, and large scenes made with Daedala).
export const WORK_LIMITS = Object.freeze({
  snowSteps: 2 ** 36,       // snowcover, drift: steps x max(cells, 65,536)
  snowMesh: 2 ** 32,        // snowcover on a mesh: points x hours x 6 (its settling steps of ten minutes)
  walkers: 2 ** 28,         // streets' walk: walkers x steps
  walkGrid: 2 ** 36,        // streets' walk: cells x steps (the ground's blur and decay)
  routes: 2 ** 28,          // streets' worn paths: routes x cells (each a least-cost route over the ground)
  colonize: 2 ** 25,        // colonize: live attraction points + nodes, summed over its iterations (counted as it grows)
  rope: 2 ** 31,            // rope: node passes, nodes x frames x (32 + substeps x (iterations + 3)) (its weather, steps, passes)
  crag: 2 ** 20,            // crag's flows: count x maxLength / step
  shallow: 1e11,            // shallow: cell substeps, max(cells, 16,384) x frames x substeps
  cables: 2 ** 32,          // cables: node passes, nodes x steps x substeps x (iterations + 3) (each substep's step, its passes)
  strands: 2 ** 37,         // strands: node steps, max(roots x nodes, 65,536) x (frames x substeps + 2)
  strandsRecord: 2 ** 32,   // strands' record: its search's terms (half the frames x frequencies) + frames read x 32,768
  smokeProbes: 2 ** 32,     // smoke's probes: their search's terms, probes x half the frames x frequencies
  smoke: 7e11,              // smoke: cell passes, max(cells, 65,536) x frames x substeps x (iterations + 32)
  liquid: 2.5e11,           // liquid: cell passes, each substep counted as it is taken, (max(cells, 131,072) x (iterations + 16) + particles x 4) a substep, what the jets emit each substep they are on (8,192 a dispatch, 4 a particle), and read-backs, whitewater, the fills' lattices and dispatches, a mesh fill's rays, the sea's search (liquidWork)
  firebrands: 2 ** 31,      // firespread's embers: the firebrands its torching and crowning cells send, each spotted (counted as they come)
  crevasses: 2 ** 33,       // glacier's crevasse lines: cells looked at for their spacing, round each seed and traced point (counted as they go)
  routeLegs: 2 ** 26,       // route's searches: the cells of every leg's box, summed (each an A* over 16 headings)
  occlusion: 2 ** 29,       // occlusion: ray casts, points or cells x rays x occluders, and two a triangle placed in a ray tree
  traffic: 2 ** 24,         // traffic: car-steps, cars x (steps + 1 + streets / 256) + junction tables' arms^4 / 512
  centrality: 2 ** 28,      // centrality: source searches, sources x (nodes + edges)
  economy: 2 ** 30,         // economy: its steps, decades, sites, candidates and pairs costed, searches (city/economy.js ECONOMY_UNITS, counted as they come)
  parcels: 2 ** 30,         // parcels: pairs of corners, lots against their blocks and each other, cuts against pieces (counted as they go)
  grow: 2 ** 33,            // streets' grow: proposals taken (1,024 each) and waiting in the queue each time one is taken (counted as they go)
  skeleton: 2 ** 31,        // the city ops' polygons: pairs of vertices of their straight skeletons (16 a pair in its events), ear clipping and boxes (counted as they go)
  weather: 2 ** 33,         // weather: rivulet steps, the most its drops can run (drip points x drops x rows below them) + texels of openings
  snowRays: 2 ** 29,        // snowcover on a mesh: ray casts, points x rays x occluders, and four a triangle put in a ray tree
  obstacleRays: 2 ** 28,    // smoke's, liquid's and wind's obstacles: rays up from the cells through closed meshes, one more a crossing, and one a triangle of their tree (counted as they go)
  sourceCells: 2 ** 32,     // smoke's and shallow's sources: the cells each looks at, summed (smoke: its box's; shallow: every cell)
  cragField: 2 ** 31,       // crag's field: samples, each meshed chunk's (chunk + 3)^3 and each point made, + chunks looked for / 8, its path's search's cells / 32, its bucket grids' cells / 4 (counted as they go)
  windLee: 2 ** 42,         // wind's lee on the GPU: columns x the steps each scans upwind (reach / half a cell)
  windShelter: 2 ** 35,     // wind's shelter (Sx): the field's cells x the cells each scans upwind (shelterReach / its cell)
  boids: 2 ** 25,           // boids on the GPU: agent steps, frames x substeps x (max(agents, 256) + species + predators x (1 + agents / 16,384))
  boidsStats: 2 ** 32,      // boids' stats after the run: agents x 512 + species x agents / 32 + 4 x agents x predators, and each neighbour measured (counted as they go)
  kernel: 2 ** 33,          // kernel: point runs, max(points, 8,192) x iterations
  cloth: 3e9,               // cloth: point passes, frames x (substeps x (points x (1 + boxes) + 3 x triangles + ties + tethers) + 8 x (points + triangles)), ties x points
  rigid: 8e7,               // rigid: body steps, frames x substeps x (max(bodies, 4) + points / 32 + static triangles / 128 + floating x 4 or 64 + moorings), points + static triangles
  rigidShapes: 2 ** 24,     // rigid: making its pieces' colliders, points made into hulls + corners tried / 512 (the collider builder's, counted as they go)
  sdf: 5e10,                // sdf: distance tests, inputs x cells x (56 x sweeps + 8) + the triangles' bands + rows + 128 a triangle, and each cell no triangle reached x triangles
  fill: 2 ** 31,            // fill: lattice steps, walks x layers x (1 + rows x (1 + sites))
  lightning: 2 ** 34,       // lightning: site visits, its lattices set up and relaxed, and every candidate and site each leader step looks at (counted as they go)
  streampower: 2 ** 39,     // streampower: cell passes, max(cells, 65,536) x steps x passes a step (14 to 26) + 512 a cell after
  erode: 2 ** 36,           // erode: cell steps, max(cells, 65,536) x (iterations + 32)
  pattern: 2 ** 39,         // pattern: cell steps, max(texels or points + neighbours, 65,536, 2,048 x the busiest point's neighbours) x (steps + 64)
  combustion: 2 ** 39,      // combustion: cell passes, max(cells, 131,072) x (frames x substeps x (iterations + 25) + 256) + profiles x max(columns, 16,384) x 512
  particles: 2 ** 38,       // particles: particle passes, frames x (substeps x passes x max(pool, 131,072) + emitters x 64) + emit dispatches x 131,072 + pool x 256
  stone: 5e9,               // stone: point passes, each stone's points placed, weathered, broken, dressed and thinned (stone.js STONE_WORK, counted as each is made)
  smokeInitial: 2 ** 32,    // smoke's starting velocity: each expression's terms x the faces it is evaluated on
  cornice: 1e12,            // cornice: cell steps, its growths (storms x cells x (10 + cells looked up and back), creep, profile), sections' distances, voxels (cornice.js CORNICE_WORK)
  remesh: 4e7,              // remesh: triangle passes, (iterations + 4, + 1 measured) x the larger of the mesh and what it becomes + 8 a triangle the splits add + voxel smoothing / 16
  machineShapes: 2 ** 24,   // machine: making its colliders, points made into hulls + triangles cut / 16 + outline corners tried / 512 (machine-drawn.js SHAPE_WORK, counted as they go)
  machineCloth: 6e9,        // machine's cloths: point passes as cloth's (cloth.js clothWork), every sheet's settling and run, its tethers to its pins with them
  machineRopes: 2 ** 31,    // machine's ropes: bead passes, steps x 6 rounds x rope points x 2 + (chains) beads x 12 iterations x (frames x 8 substeps + 120 to settle)
  machineContacts: 5e10,    // machine's cloth and rope contacts: colliders tried point by point, and their planes measured (counted as they go)
  machinePieces: 2 ** 32,   // machine's broken pieces: pieces placed, pairs and corners tried, and planes measured (counted as they go)
  machineSand: 2 ** 38,     // machine's sand regions: cell and particle substeps (sim.js mpmWork) + 24 a particle read back and gone through (counted as they start and go)
  machineLiquid: 2e11,      // machine's liquid regions: cell passes as liquid's (liquidWork), frame by frame as they take their substeps, + 24 a particle read back (counted as they go)
  machineRegionBodies: 2 ** 46, // machine's liquid and sand regions' boxes: (cells + particles) x boxes, each frame (a sand region's each substep: counted as they go)
  machineAudit: 2 ** 34,    // machine's interpenetration audit: shapes' points spread, poses, pairs tried and points measured over their planes (counted as they go)
  machineAuditParticles: 2 ** 28, // machine's audit of its particles: particles, the colliders round them and their planes (counted as they go)
  machineSteps: 4e10,       // machine: body steps, steps x (max(colliders, 64) + conditions, measures, joints, 6 a gear or rack, fuses x heat, 27 a float...) + 64 a step for each collider awake and moving (counted as it goes)
  mpm: 8e11,                // mpm: cell and particle substeps, frames x substeps x (max(cells, 65,536) + 4 x particles) + 24 a particle read back (sim.js mpmWork)
  expressions: 2 ** 33,     // heightfield's layers, blast's select, shortestpath's from and to: each expression's terms past its first 16 x the elements it is evaluated on
  smooth: 2 ** 36,          // smooth: point reads, passes x (points + two neighbours an edge)
  treeskeleton: 2 ** 29,    // treeskeleton: node moves, smoothIterations x nodes
  ocean: 2 ** 29,           // ocean: wave terms, the grid's points x its waves (components and swell)
  windwaves: 2 ** 36,       // windwaves: texel passes, its steps x texels x cascades x (2 log2 size + 2), and the grid's points x (cascades + its Gerstner waves)
  uplift: 2 ** 33,          // uplift: cell tests, cells x (16 + plates + every spine's segments)
  glacier: 1.2e10,          // glacier: cell steps, its time steps x max(cells, 1,024), every run's (counted as they go)
  settle: 2 ** 35,          // settle: its tries (eight, and one a sphere placed) and looks in its hash (one a cell, one a sphere in it) (counted as they go)
  bake: 2 ** 36,            // bake: samples, the triangles' boxes + cells x (16,384 + 2 x triangles in an atlas) + texels x (channels + 8 + 6 an occlusion look)
  campfire: 2 ** 35,        // campfire: segment pairs, steps x (segments^2 + 64 x segments + 1,024 + wind and blow rows) for the most its fuel makes, + 40 a pair each time its view factors are made, + a falling piece's samples squared each time it is laid on solids (counted as they are)
  gravel: 2 ** 33,          // streambed's gravel: stones looked at round each stone as the stones are moved apart, and nine cells each (counted a round at a time)
  roofs: 2 ** 34,           // facade's roofs: corners looked at in their ear clipping, a pass over the corners and each corner tested inside an ear (counted as they go)
  succession: 2 ** 34,      // succession: patch steps, years x (patches x (species + 16 + species^2 / 8) + 8 a plant + each flying species' seed rain transforms)
  corridor: 2 ** 33,        // seracs' corridors: lane segments, every segment of every lane for each place tested against them (sites, blocks' corners) (counted as they go)
  rimeRays: 2 ** 29,        // rime: ray casts, points x occluders, and four a triangle put in a ray tree
  microrelief: 2 ** 32,     // microrelief: evaluations, each placement try x (1 + routes + sites + features placed) (nine of them a rill's), the field's cells x (1 + mounds, hollows and rills + 2 x sites), 1,764 a mound for its tail, and the maps' boxes' cells (the trampled ground's x (sites + routes)) (counted as they go)
});
// The most the cook's own limits.work may multiply them by
export const WORK_CEILING = 64;

// What one render may draw (render(), `daedala render`, the MCP render tools): its width and height in pixels, the frames of
// a filmstrip, the geometries drawn together, and the pixels drawn in all, width x height x frames x nodes (a sheet's four
// views share the picture, so they count once). 2^26 pixels is 8192 x 8192, or a 1920 x 1080 filmstrip of 16 frames of two
// nodes. Checked before the GPU is asked for anything (renderFits).
export const RENDER_LIMITS = Object.freeze({ width: 8192, height: 8192, frames: 16, nodes: 8, pixels: 1 << 26 });
/** Throws over_limit unless a render of width x height pixels, frames frames and nodes geometries fits RENDER_LIMITS. */
export function renderFits({ width, height, frames = 1, nodes = 1 }) {
  const L = RENDER_LIMITS;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) throw new DaedalaError('bad_size', `A picture's size is whole pixels, at least 1 x 1 (got ${String(width).slice(0, 20)} x ${String(height).slice(0, 20)}).`, { hint: 'e.g. 960x640' });
  if (width > L.width || height > L.height) overLimit(`A picture of ${width} x ${height} pixels is larger than the ${L.width} x ${L.height} a render may be (RENDER_LIMITS.width, height)`, 'Ask for a smaller --size.');
  if (!(Number.isInteger(frames) && frames >= 1 && frames <= L.frames)) overLimit(`A render of ${frames} frames is more than the ${L.frames} a filmstrip may have (RENDER_LIMITS.frames)`, 'Fewer frames.');
  if (!(Number.isInteger(nodes) && nodes >= 1 && nodes <= L.nodes)) overLimit(`A render of ${nodes} nodes is more than the ${L.nodes} drawn together a render may have (RENDER_LIMITS.nodes)`, 'Fewer nodes: render them in groups.');
  const pixels = width * height * frames * nodes;
  if (!(pixels <= L.pixels)) overLimit(`A render of ${width} x ${height} pixels x ${frames} frame${frames > 1 ? 's' : ''} x ${nodes} node${nodes > 1 ? 's' : ''} would draw ${pixels} pixels, more than the ${L.pixels} a render may (RENDER_LIMITS.pixels)`, 'A smaller --size, fewer --frames or fewer nodes.');
}

// What one node may hold while it cooks, in values (4-byte words: a Float32 is one, a Float64 two, a Uint8 a quarter):
// its typed arrays and its GPU buffers together, the op's own through ctx.alloc and what a solver it starts will allocate
// through ctx.reserve, counted before they are made. No one array may be larger than the node's whole output may be
// (limits.values), and all of them together at most MEMORY_FACTOR times that.
export const MEMORY_FACTOR = 4;
/**
 * A node's memory account (cook.js gives one to every op as ctx.alloc and ctx.reserve): alloc(Type, n, what) makes a typed
 * array of n elements once it fits (Type: Float32Array..., or Array for a plain array, counted at 8 bytes an element);
 * reserve(n, what) counts n values a solver or the GPU is about to allocate. Throws over_limit, naming what, before
 * anything is made. Returns { alloc, reserve, get used }.
 */
export function nodeMemory(limits, where = 'this op') {
  const L = limits ?? GEO_LIMITS, cap = L.values * MEMORY_FACTOR;
  let used = 0;
  const take = (words, what) => {
    if (!(words >= 0) || !Number.isFinite(words)) overLimit(`${where}: ${what} asks for ${words} values`);
    if (!(words <= L.values)) overLimit(`${where} would allocate ${big(words)} values for ${what}, more than the ${big(L.values)} one node's output may hold (GEO_LIMITS.values)`, 'Lower the setting that asks for this much (a resolution, a count, a duration).');
    if (!(used + words <= cap)) overLimit(`${where} would hold ${big(used + words)} values while it cooks (${what} the last of them), more than the ${big(cap)} a node may (${MEMORY_FACTOR} x GEO_LIMITS.values)`, 'Lower the settings that size its grids, particles or records.');
    used += words;
  };
  return {
    alloc(Type, n, what = 'an array') {
      if (!Number.isInteger(n) || n < 0) overLimit(`${where}: ${what} asks for ${n} elements`);
      take(Math.ceil(n * (Type.BYTES_PER_ELEMENT ?? 8) / 4), what);
      return Type === Array ? new Array(n) : new Type(n);
    },
    reserve(n, what = "a solver's buffers") { take(Math.ceil(n), what); },
    get used() { return used; },
  };
}
// The multiplier a node's limits give: the cook's own work (a number above zero, at most WORK_CEILING), else 1
export const workOf = limits => { const w = limits?.work; return typeof w === 'number' && w > 0 ? Math.min(w, WORK_CEILING) : 1; };
// The budget for one kind of work under these limits
export const workBudget = (limits, key) => {
  if (!Object.hasOwn(WORK_LIMITS, key)) throw new Error(`workBudget: no WORK_LIMITS.${key}`);
  return WORK_LIMITS[key] * workOf(limits);
};
const workHint = (ask, limits) => `${ask ? `${ask}, or raise` : 'Raise'} every budget for this cook from a script: cook(g, { limits: { work: N } }), at most ${WORK_CEILING} (now ${workOf(limits)}).`;
const big = n => (Number.isFinite(n) ? (n >= 1e6 ? n.toPrecision(3) : String(Math.ceil(n))) : String(n));
/**
 * Throws over_limit unless the work an op is about to do fits its budget: units, counted from its settings and input
 * before the loop starts, as `product` says ('steps x cells', with the numbers), against WORK_LIMITS[key] times the cook's
 * limits.work. where: the op ('rope'); ask: what to lower ('Fewer seconds, a larger dt or fewer substeps').
 */
export function plannedWork(limits, key, units, { where = 'this op', product = 'units of work', ask } = {}) {
  const budget = workBudget(limits, key);
  // (a count that is not a number zero or more, NaN or below zero from settings that made no sense, fits nothing)
  if (!(units >= 0)) overLimit(`${where}: its ${product} come to ${units}, not a count`, 'Check the settings that size this work: a bound given the wrong way round, or a number that is not one.');
  if (!(units <= budget)) overLimit(`${where} would take ${big(units)} ${product}, more than the ${big(budget)} it may (WORK_LIMITS.${key}${workOf(limits) !== 1 ? ` x ${workOf(limits)}` : ''})`, workHint(ask, limits));
}
/**
 * The same for work only known as it goes (how many points are still live, how many nodes have grown): add(n) counts n
 * more units and throws over_limit once the total passes the budget. Deterministic: the same settings and input stop at
 * the same count, whatever the machine. Returns { add, get total }.
 */
export function workCounter(limits, key, { where = 'this op', product = 'units of work', ask } = {}) {
  const budget = workBudget(limits, key);
  let total = 0;
  return {
    add(n) { if (!(n >= 0)) overLimit(`${where}: ${n} more ${product} is not a count`); total += n; if (!(total <= budget)) overLimit(`${where} has taken more than the ${big(budget)} ${product} it may (WORK_LIMITS.${key}${workOf(limits) !== 1 ? ` x ${workOf(limits)}` : ''})`, workHint(ask, limits)); },
    get total() { return total; },
  };
}

export function overLimit(what, hint = 'Lower the setting that asks for this much, or split the work.') {
  throw new DaedalaError('over_limit', what, { hint });
}

/** A counter for a loop: call it once an iteration; past `max` it throws, naming the loop. */
export function loopGuard(what, max = GEO_LIMITS.iterations) {
  let n = 0;
  return () => { if (++n > max) overLimit(`${what}: more than ${max} iterations`, 'A setting or an input asks for far more work than it should; check the values that drive this loop.'); };
}

/**
 * The limits for one node: `base` (a cook's own limits, else GEO_LIMITS), raised (never lowered) by an op's explicit asks,
 * each raise capped: by the cook's own limit for that key when it gave one (a caller's limits are a ceiling no setting
 * lifts), else by GEO_CEILING.
 */
export function limitsFor(base, ...raises) {
  const out = { ...GEO_LIMITS }, cap = { ...GEO_CEILING };
  for (const k of KEYS) { const v = base?.[k]; if (typeof v === 'number' && v >= 0) { out[k] = v; cap[k] = v; } }
  const up = (k, v) => { if (typeof v === 'number' && Number.isFinite(v) && v > out[k]) out[k] = Math.max(out[k], Math.min(v, cap[k])); };
  for (const r of raises) for (const k of KEYS) up(k, r?.[k]);
  // (more points asked for by the op: room for their attributes too, up to 32 components each; more prims, their corners)
  if (raises.some(r => r?.points > (base?.points ?? GEO_LIMITS.points))) up('values', out.points * 32);
  if (raises.some(r => r?.prims > (base?.prims ?? GEO_LIMITS.prims))) up('vertices', out.prims * 4);
  // (the work budgets' multiplier: the cook's own only, at most WORK_CEILING; no op's settings raise it)
  out.work = workOf(base);
  return out;
}

/**
 * Throws over_limit unless what an op is about to make fits `limits` (ctx.limits; GEO_LIMITS when it has none): counts of
 * { points, prims, vertices, values } it has worked out from its settings and inputs, before it allocates them.
 */
export function plannedFits(limits, planned, where = 'this op') {
  const L = limits ?? GEO_LIMITS;
  for (const k of KEYS) {
    const v = planned[k];
    if (v === undefined) continue;
    if (!(v >= 0)) overLimit(`${where}: ${v} ${k} is not a count`, 'Check the settings that size it: a bound given the wrong way round, or a number that is not one.');
    if (!(v <= L[k])) overLimit(`${where} would make ${Number.isFinite(v) ? Math.ceil(v) : v} ${k === 'values' ? 'values' : k}, more than the ${L[k]} a node may have (GEO_LIMITS.${k})`);
  }
}

/**
 * Throws over_limit unless g (a Geometry, or the shape of one: geometry.js dgeoShape) is within `limits`: points, prims,
 * vertices; the numbers it holds (every attribute's values, every field layer's (a field with none, its cells once), and
 * its recorded frames' times and values); and the characters of its str attributes' strings.
 */
export function checkGeometry(g, limits = GEO_LIMITS, where = 'the output') {
  const L = { ...GEO_LIMITS, ...limits };
  if (g.pointCount > L.points) overLimit(`${where} has ${g.pointCount} points, more than the ${L.points} a node may have (GEO_LIMITS.points)`);
  if (g.primCount > L.prims) overLimit(`${where} has ${g.primCount} prims, more than the ${L.prims} a node may have (GEO_LIMITS.prims)`);
  if (g.vertCount > L.vertices) overLimit(`${where} has ${g.vertCount} vertices, more than the ${L.vertices} a node may have (GEO_LIMITS.vertices)`);
  let values = 0, chars = 0;
  for (const t of [g.points, g.verts, g.prims]) for (const a of t.map.values()) {
    values += a.data.length;
    if (a.type === 'str') for (const x of a.data) chars += typeof x === 'string' ? x.length : 0;
  }
  // (a field with no layers yet still counts its cells once: the first layer an op adds is that size)
  for (const f of g.fields?.values() ?? []) { if (!f.layers.size) values += f.count ?? 0; for (const d of f.layers.values()) values += d.length; }
  if (g.frames) { values += g.frames.times?.length ?? 0; for (const a of g.frames.attribs?.values() ?? []) values += a.data.length; }
  if (values > L.values) overLimit(`${where} holds ${values} values (attributes, field layers and frames), more than the ${L.values} a node may have (GEO_LIMITS.values)`);
  if (chars > L.chars) overLimit(`${where} holds ${chars} characters in its str attributes, more than the ${L.chars} a node may have (GEO_LIMITS.chars)`);
}
