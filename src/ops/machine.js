// machine: a chain-reaction machine (src/solvers/machine.js on Rapier) run from start to end, with the other solvers coupled
// to it frame by frame: cloth pinned to its bodies (sails, curtains, flags: their pull back on the bodies), liquid regions
// whose walls are its bodies (water poured from one vessel into another, its weight and push back on them: GPU), and sand
// regions likewise (the material point method with moving colliders: GPU). Records where every part was at every frame
// (daedala/tracks), every hit, rule, fuse and stage, the cloth's and the ropes' points, and the liquid's and sand's
// particles (daedala/cache), so a page can play the run back and scrub it; and reports every stage, in order, for checks.
import { join } from 'node:path';
import { getRapier } from '../host/physics.js';
import { triangulate } from '../geo/geometry.js';
import { createMachine, qrot, qmul, qinv, vsub, vadd, vcross, vlen, vnorm, vscale, vdot, qnorm, qeuler } from '../solvers/machine.js';
import { createCloth } from '../solvers/cloth.js';
import { writeTracks } from '../tracks/writer.js';
import { createCacheWriter, writeFileExclusive } from '../cache/writer.js';
import { opOutDir, isSafeSegment } from '../project/outdir.js';
import { confine, fileIn, makeFolder } from '../project/confine.js';
import { Geometry } from '../geo/geometry.js';
import { fail } from '../errors.js';
import { GEO_LIMITS, nodeMemory, overLimit, plannedFits, plannedWork, workCounter } from '../geo/limits.js';
import { MACHINE_LIMITS, checkPiece } from '../solvers/machine-limits.js';
import { clothArrays, clothWork } from './cloth.js';
import { LIQUID_READ, jetFrame, liquidMemory, liquidWork } from './liquid.js';
import { mpmBuffers, mpmWork } from './sim.js';
import * as SH from './shapes.js';
import { RIGID_OPTION_SETTINGS, rigidOptions, checksReport } from './rigid-options.js';
import { geoToDrawPieces } from '../geo/pieces.js';

const list = (name, doc) => ({ type: 'array', default: [], doc, check: (v, key, op, node) => { v.forEach((x, k) => { if (!x || typeof x !== 'object' || Array.isArray(x)) fail('setting_type', `${op.name} ${key}[${k}] (node '${node}') must be an object.`, { node, op: op.name }); }); return structuredClone(v); } });
const SHAPES = 'shapes: [{ box: [hx, hy, hz] | roundBox: [hx, hy, hz, r] | sphere: r | cylinder: [halfHeight, r] | capsule: [halfHeight, r] | cone: [halfHeight, r] | hull: [x, y, z, ...], at, rotate (degrees) | quat, material, density, name }]';
// The inputs a machine takes: pieces (0), scenery (1), then models and cooked nodes for its bodies' drawFrom (2 onward)
const MACHINE_INPUTS = 16;
// A body's drawFrom: the input it draws from (a number), or { input, by, only, pivot, collide, look }
const DRAW_FROM = SH.either(SH.int(0, MACHINE_INPUTS - 1), SH.obj({ input: SH.int(0, MACHINE_INPUTS - 1), by: SH.str(256), only: SH.either(SH.str(4096), SH.listOf(SH.str(4096), MACHINE_LIMITS.pieces)), pivot: SH.str(256), collide: SH.either(SH.bool, SH.oneOf('hull', 'decompose', 'trimesh')), look: SH.str(256) }, { required: ['input'] }));

// The cloth, liquid and sand regions: every key the op reads, each held to a range, so a value nested in one (a pin every
// 0 points, a sheet of a million cells, a settle of years, a fill box far bigger than its region) is refused when the graph
// is built rather than looping or allocating without end. A sheet is at most CLOTH_MAX_CELLS cells a side; a region's
// grid at most what the liquid op (16 million cells) and the mpm op (24 million) allow, and its fill at most
// GEO_LIMITS.builder points (they are made in plain arrays): op.check.
const CLOTH_MAX_CELLS = 512, LIQUID_MAX_CELLS = 16e6, SAND_MAX_CELLS = 24e6, REGION_MAX_PARTICLES = 16e6;
// the most cloth a run steps, point by point and substep by substep, settling and running (some tens of millions in a real
// machine): each sheet's settings within range could still ask for years of it together
const CLOTH_MAX_WORK = 2 ** 34;
const NAME = SH.str(128), V3 = SH.vec(3), BOX = SH.listOf(V3, 2, 2);
const CLOTH = SH.obj({
  name: NAME, size: SH.vec(2, 0, 1e4), cells: SH.listOf(SH.int(1, CLOTH_MAX_CELLS), 2, 2), at: V3, rotate: V3, quat: SH.vec(4),
  pins: SH.listOf(SH.obj({ edge: SH.oneOf('top', 'bottom', 'left', 'right'), every: SH.int(1, CLOTH_MAX_CELLS), body: NAME,
    points: SH.listOf(SH.listOf(SH.int(0, CLOTH_MAX_CELLS), 2, 2), (CLOTH_MAX_CELLS + 1) ** 2), near: V3, radius: SH.num(0, 1e4) }), 256),
  density: SH.num(0, 1e6), stretch: SH.num(0, 1e6), bend: SH.num(0, 1e6), damping: SH.num(0, 1e6), drag: SH.num(0, 1e6), thickness: SH.num(0, 1e3),
  substeps: SH.int(1, 1000), settle: SH.num(0, 60), smooth: SH.num(0, 1e4), couple: SH.num(0, 100),
  pleats: SH.obj({ depth: SH.num(0, 1e3), width: SH.num(1e-6, 1e4) }, { required: ['depth', 'width'] }),
  obstacles: SH.listOf(SH.obj({ min: V3, max: V3 }, { required: ['min', 'max'] }), 1024),
  wind: SH.either(V3, SH.obj({ jet: NAME }, { required: ['jet'] }), SH.obj({ breeze: V3, gust: SH.num(0, 100) }, { required: ['breeze'] })),
});
const FILL = SH.obj({ body: NAME, box: BOX }, { required: ['box'] });
const MEASURE = SH.obj({ name: NAME, body: NAME, box: BOX, weigh: SH.bool }, { required: ['name', 'box'] });
const KEEP = SH.obj({ body: NAME, box: BOX, cyl: SH.obj({ r: SH.vec(2, 0, 1e4), y: SH.vec(2) }, { required: ['r', 'y'] }) });
// (a stand-in's actions are the machine's own: { load: { body, mass, over } }, { measure: [name, value, over] }, ...)
const STANDIN = SH.listOf(SH.plain({ max: 64, word: 128 }), 256);
// (a region's name is checked as one plain name when it cooks, as it names a folder: here only its length)
const REGION = {
  name: SH.str(1024), min: V3, max: V3, dx: SH.num(1e-4, 10), start: NAME, seconds: SH.num(0, 3600), fill: SH.listOf(FILL, 256), walls: SH.listOf(NAME, 1024),
  measures: SH.listOf(MEASURE, 256), keep: SH.listOf(KEEP, 256), particles: SH.int(0, REGION_MAX_PARTICLES), standin: STANDIN, density: SH.num(1, 1e5),
};
const LIQUID = SH.obj({ ...REGION, iterations: SH.int(1, 500), transfer: SH.oneOf('apic', 'flip'),
  jets: SH.listOf(SH.obj({ at: V3, dir: V3, radius: SH.num(0, 100), head: SH.obj({ height: SH.num(0, 1e4), area: SH.num(0, 1e9), volume: SH.num(0, 1e9) }) }, { required: ['at'] }), 64),
  cache: SH.either(SH.oneOf(false), SH.obj({ fps: SH.num(1e-3, 1000), surface: SH.num(0, 1e4) })) }, { required: ['min', 'max'] });
const SAND = SH.obj({ ...REGION, floor: SH.num(), friction: SH.num(0, 100), floorFriction: SH.num(0, 100), grainFriction: SH.num(0, 5), margin: SH.num(0, 10),
  cache: SH.either(SH.oneOf(false), SH.obj({ fps: SH.num(1e-3, 1000) })) }, { required: ['min', 'max'] });
// (one point of a rope in one round of the machine's rope constraints, in bead passes: it is measured from its end's body
// each time, about as long as two beads' passes take, contacts and all)
const ROPE_POINT = 2;
// (a step's work, in a fixed collider's: a collider of a body awake and moving, its contacts solved each step, STEP_MOVING
// more; the step's own work however few colliders the machine has, STEP_FLOOR)
const STEP_MOVING = 64, STEP_FLOOR = 64;
// a condition's size: itself and every condition inside it (all, any, after), each checked every step
const conditionSize = c => (c && typeof c === 'object' ? 1 + [...(Array.isArray(c.all) ? c.all : []), ...(Array.isArray(c.any) ? c.any : []), ...(Array.isArray(c.after) ? [c.after[0]] : [])].reduce((t, x) => t + conditionSize(x), 0) : 1);
const regions = (doc, shape) => ({ type: 'array', default: [], doc, check: SH.shaped(SH.listOf(shape, 16)) });
// the cells of a region's grid (as startRegion makes it) and the points its fill boxes make at half a cell apart (at most)
const regionCells = (r, type) => { const dx = r.dx ?? 0.006; return [0, 1, 2].reduce((t, c) => t * (type === 'liquid' ? Math.max(4, Math.ceil((r.max[c] - r.min[c]) / dx)) : Math.ceil((r.max[c] - r.min[c]) / dx) + 6), 1); };
const fillCount = r => { const sp = (r.dx ?? 0.006) / 2; return (r.fill ?? []).reduce((t, f) => t + [0, 1, 2].reduce((m, c) => m * Math.max(0, Math.ceil((f.box[1][c] - f.box[0][c]) / sp)), 1), 0); };
// a fill box an axis of which fillPoints takes no step along: it makes no points
const emptyFill = (box, spacing) => [0, 1, 2].some(c => !(box[0][c] + spacing / 2 < box[1][c]));
// The points a region's fill makes (fillPoints), exactly: each box's axes walked as fillPoints walks them, before any point
// is made. A box so far from the origin that a step of the spacing is lost to rounding would walk without end: refused.
function fillExact(r, spacing) {
  let total = 0;
  for (const f of r.fill ?? []) {
    if (emptyFill(f.box, spacing)) continue;
    const [lo, hi] = f.box, most = [0, 1, 2].map(c => Math.ceil((hi[c] - lo[c]) / spacing));
    if (!(most[0] * most[1] * most[2] <= GEO_LIMITS.builder)) overLimit(`machine: a fill box would make about ${most[0] * most[1] * most[2]} particles, more than ${GEO_LIMITS.builder} (GEO_LIMITS.builder)`, 'A larger dx, or a smaller fill.');
    let k = 1;
    for (let c = 0; c < 3; c++) {
      let m = 0;
      for (let x = lo[c] + spacing / 2; x < hi[c]; x += spacing) if (++m > 2 * most[c] + 2) overLimit(`machine: a fill box at ${JSON.stringify(f.box)} would never be filled: so far from the origin, a step of ${spacing} m is lost to rounding`, 'Place the fill nearer the origin, or use a larger dx.');
      k *= m;
    }
    total += k;
  }
  return total;
}
// a wall's shape as the box the liquid and sand solvers take ({ half, rad }), or null for one they take only as its hull's
// box (a hull, a cone) or not at all (a mesh): boxes as they are; a cylinder (a cup's floor, a disc) as the rounded box that
// fits it: flat sides at its radius, rounded by the lesser of its half-height and radius; a capsule as a rounded box too
function wallShape(sh) {
  let half = sh.box ?? (sh.roundBox ? sh.roundBox.slice(0, 3) : sh.sphere !== undefined ? [0, 0, 0] : null), rad = sh.roundBox ? sh.roundBox[3] : sh.sphere ?? 0;
  if (sh.cylinder) { const [hh, r] = sh.cylinder, q = Math.min(hh, r); half = [r - q, hh - q, r - q]; rad = q; }
  if (sh.capsule) { const [hh, r] = sh.capsule; half = [0, hh, 0]; rad = r; }
  return half ? { half, rad } : null;
}
// What the machine's liquid regions never make of what liquidMemory counts for the liquid op: its result (the particles and
// the grid's layers) and the grid read back (the machine reads only the particles)
const NOT_IN_A_REGION = /^(the result's|the cells' info read back|the pressure read back|the faces read back|the multigrid's first level read back|the correction read back)/;
// What a liquid or sand region holds once it starts (startRegion and stepRegion), in values: [[values, what], ...], for the
// op to reserve before the run (a rule may start any region; boxes: the most it may be given, at least one). Its solver
// (liquidMemory but what a region never makes; mpmBuffers, both copies of each buffer); its boxes on the GPU (both copies of
// five vec4s and eight sums a box, the sums read back, and a liquid's own copy of the five: 84 values a box, sand's 64), and
// as plain lists each frame (a box's place, turn, size and velocities, and its push read back: about 64); its fill as it is
// made (plain lists of points, flattened, then copied: a liquid's 17 values a point, sand's 32 with each point's material and
// velocity); sand's particles read back each frame for the measures, keep and the cache (a liquid's are in liquidMemory);
// and with a cache, a frame's particles kept and their list, and the frames its writer holds until it writes them (15 of 9
// bytes a particle), joined and compressed.
function regionMemory(r, { boxes, fill, cached }) {
  const dx = r.dx ?? 0.006, B = Math.max(1, boxes), reads = cached || r.measures?.length || r.keep?.length;
  let NP, own;
  if (r.type === 'liquid') {
    const dims = [0, 1, 2].map(c => Math.max(4, Math.ceil((r.max[c] - r.min[c]) / dx)));
    NP = r.particles ?? Math.max(20000, fill * 2);
    own = [...liquidMemory(dims, NP, 0, { bodies: true, cache: cached ? {} : null }).filter(([, what]) => !NOT_IN_A_REGION.test(what)), [84 * B, `its ${B} boxes on the GPU`], [17 * fill, `its fill as it is made (${fill} points)`]];
  } else {
    const G = [0, 1, 2].map(c => Math.ceil((r.max[c] - r.min[c]) / dx) + 6);
    NP = r.particles ?? Math.max(20000, fill + 1024);
    own = [...mpmBuffers(NP, G[0] * G[1] * G[2]).map(([v, what]) => [v, `the material solver's ${what}`]), [64 * B, `its ${B} boxes on the GPU`], [32 * fill, `its fill as it is made (${fill} points)`],
      ...(reads ? [[8 * NP, 'the particles read back each frame']] : []), ...(cached ? [[6 * NP, "a cache frame's particles"]] : [])];
  }
  return [...own, [64 * B, `its ${B} boxes listed each frame, and their pushes`],
    ...(cached ? [[2 * NP, "a cache frame's list"], [45 * (9 * NP + 8) / 4, "its cache's frames held until written (15, 9 bytes a particle), joined and compressed"]] : [])];
}
// the values one more box of a region holds (its share of regionMemory), for the boxes a region is given past those counted
// before the run (contain: what its box meets when it starts)
const boxValues = type => (type === 'liquid' ? 84 : 64) + 64;

const machineOp = {
  name: 'machine', version: 1, category: 'simulate',
  summary: 'A chain-reaction machine run from start to end on Rapier: bodies of simple shapes and named materials, hinges, sliders and springs, ropes over pulleys and onto drums, gears and racks, fuses a flame or a focused beam burns through, bellows, floating hulls, triggers and rules (when this, do that); cloth, liquid (GPU) and sand (GPU) coupled to its bodies frame by frame, both ways. Records every hit, rule and stage, writes tracks and caches for pages, and reports the stages in order for checks.',
  inputs: { min: 0, max: MACHINE_INPUTS, doc: "Optional pieces for bodies that take them (a body's piecesFrom: 0: each piece of the input, by its prim attribute 'piece' (fracture's), becomes one of its hull shapes, at the start where it is), then optional scenery (polygons: a fixed triangle-mesh collider, unless a body takes it), then up to 14 more: models (g.load) and cooked nodes a body draws from (its drawFrom names the input)." },
  settings: {
    seconds: { type: 'number', max: 3600, default: 10, min: 0, doc: 'How long to run (s).' },
    rate: { type: 'int', default: 600, min: 60, max: 20000, doc: 'Physics steps per second. Small fast things (a marble on a rail) want 600 or more.' },
    fps: { type: 'int', default: 60, min: 1, max: 1000, doc: 'Frames recorded per second (tracks, caches, couplings). Must divide rate.' },
    trackFps: { type: 'int', min: 1, max: 20000, doc: "The parts' poses recorded per second in the tracks (default: fps): a multiple of fps that divides rate. A page blends a part's pose between two recorded ones, and a small part spinning fast (a shard off a smashed pot) cuts a chord through its arc between them: at twice the frames it follows its real path, in slow motion too. The cloth and the ropes are recorded at fps and blended to it." },
    gravity: { type: 'number', default: 9.81 },
    iterations: { type: 'int', default: 8, min: 1, max: 64, doc: "Rapier's solver iterations a step." },
    materials: { type: 'object', check: SH.shaped(SH.record(SH.obj({ friction: SH.num(0, 100), restitution: SH.num(0, 10), rolling: SH.num(0, 100), density: SH.num(0, 1e6) }), 256)), default: {}, doc: 'Materials of your own, added to the built-in ones (steel, iron, brass, copper, oak, pine, birch, felt, cork, rubber, ceramic, terracotta, glass, wax, paper, leather, linen): { name: { friction, restitution, rolling, density } }.' },
    bodies: list('bodies', `[{ name, kind: 'dynamic' | 'fixed' | 'kinematic', at: [x, y, z], rotate: [x, y, z] (degrees, about the world's x then y then z) | quat, material, density, mass (kg), ccd, damping: [linear, angular], sleep, canSleep, velocity, angular, gravityScale, rolling (rolling resistance coefficient), radius (rolling radius), breakable (N: its shapes are glued pieces that break off past this), float: { water }, piecesFrom (an input: its pieces become hull shapes), drawFrom (an input, or { input, by, only, pivot, collide, look }: its draw pieces are that input's polygons where they are, a piece a group of its prims by \`by\` (mat, else part, else one): a loaded model or any cooked node (daedala/pieces geoToDrawPieces); only: the groups to take; pivot: a glTF empty of that model (detail.load.empties) that places the body when it gives no at, rotate or quat; with collideAsDrawn it collides as drawn, collide 'decompose' unless said), ${SHAPES} }]`),
    surroundings: list('surroundings', "[draw piece, ...]: the room the machine stands in (a floor, walls, a bench and its legs, a backdrop), given once: in the world's frame (each piece's at and rotate), as a body's draw pieces are (daedala/solvers/machine-drawn: box, roundBox, extrude, mesh, ...; material, look), fixed. They collide as drawn at every edition, through the collider builder (a mesh as a triangle mesh), and machine.json gives them (surroundings) for the page to draw from the same numbers: a room the page draws by itself is not there for the machine, and what falls off the bench falls through its floor. Empty: no room (a part that falls past every fixed body is reported: detail.machine.fell)."),
    joints: list('joints', "[{ name, kind: 'hinge' | 'slider' | 'ball' | 'weld' | 'spring', a, b (omit: the world), at: [x, y, z] (world, at the start), axis: [x, y, z], limits: [lo, hi] (degrees or m, from the start), motor: { speed (a hinge's in degrees a second, not radians; a slider's in m/s), force } | { target (degrees or m), stiffness, damping }, friction (N m or N in the joint), rest, stiffness, damping, to (a spring's other end) }]"),
    ropes: list('ropes', "[{ name, ends: [end, end], over: [[x, y, z], ...] (fixed pulleys it runs over), length, slack, stiffness (N/m), strength (N) }]; an end: { body, at } | { world: [x, y, z] } | { drum: body, radius, axis, wrap: 1 | -1 }. Taut only (they never push)."),
    gears: list('gears', '[{ name, a, b, ratio }]: b turns ratio times as fast as a about their hinges (negative for two wheels in mesh).'),
    racks: list('racks', '[{ name, gear, rack, radius, axis: [x, y, z] (the way the rack slides), sign }]'),
    fuses: list('fuses', "[{ name, rope, at: [x, y, z], diameter (m), material: 'cotton' | 'linen' | 'hemp' | 'paper', burn (s from lit to parted), losses }]: a string heated by the heat sources until it lights, then burns through and the rope is cut."),
    heat: list('heat', "[{ name, kind: 'flame', body, at, temperature (K), radius, height, h, eps } | { name, kind: 'flux', at, flux (W/m^2), radius, on }]"),
    bellows: list('bellows', '[{ name, joint (the hinge between the boards), length, width, open (degrees at the start), sign, nozzle: { body, at, dir, diameter } }]: closing the boards blows a jet (Q = -dV/dt) that cloth feels with wind: { jet: name }.'),
    water: list('water', '[{ name, min, max, level, density }]: still water bodies with float: { water } float in.'),
    triggers: list('triggers', '[{ name, at, box: [hx, hy, hz], body }]'),
    rules: list('rules', '[{ name, when: condition, do: [action, ...], once }] (conditions and actions: see `daedala catalog solvers/machine`).'),
    stages: list('stages', '[{ name, when: condition, done: condition, window: [t0, t1], ...anything for pages (title, caption, focus, shot) }]: checked in order; detail.machine.stages.<name>.t, .done, .ok.'),
    measures: list('measures', "[{ name, kind: 'height' | 'x' | 'z' | 'moved' | 'turned' | 'speed' | 'angle' | 'rope' | 'tension', of }]"),
    events: { type: 'object', check: SH.shaped(SH.obj({ hit: SH.num(0, 1e9), gap: SH.num(0, 1e9), from: SH.num(0, 3600) })), default: {}, doc: '{ hit (N s: the least impulse recorded as a hit, 1e-4), gap (s a pair must have been apart, 0.05), from (s: no hits recorded before this, while things set down settle, 0.05) }' },
    cloths: { type: 'array', default: [], check: SH.shaped(SH.listOf(CLOTH, 64)), doc: "[{ name, size: [w, h], cells: [nx, ny], at, rotate | quat (the sheet is made in its own x (across) and -y (down) from its corner, then turned and placed), pins: [{ edge: 'top' | 'bottom' | 'left' | 'right', every, body } | { points: [[i, j], ...], body } | { near: [x, y, z], radius, body }], density, stretch, bend, damping, drag, substeps, pleats: { depth, width } (made folded: a curtain's gathers), settle (s it hangs before the run, 1.5), smooth (frames its pull is smoothed over, 4), couple (share of its pull the bodies feel, 1), thickness (m it keeps off what it meets, 0.004), obstacles: [{ min, max }] (boxes it cannot pass through), wind: [x, y, z] | { jet: bellows } | { breeze: [x, y, z], gust } }]: stepped each frame, its pinned points carried by their bodies, its pull back on them. At most 64 sheets, each at most 512 cells a side, settle at most 60 s; at most 2^34 point-substeps in all." },
    liquids: regions("[{ name, min, max, dx, start (a coupling a rule starts: { start: name }; default its name), seconds, fill: [{ body, box: [[x, y, z], [x, y, z]] (in that body's frame) }], jets: [{ at, dir, radius, head: { height, area, volume } }] (a tap: the speed a head of water gives, v = sqrt(2 g h), the head falling as it drains), walls: [bodies] (their shapes are solids the water moves with and pushes on: boxes as they are, cylinders and capsules as the rounded boxes that fit them), measures: [{ name, body, box, weigh }] (litres held, and the fraction of all the water that is; weigh: that water's weight on the body, as a vessel carries it), keep: [{ body, box } or { body, cyl: { r: [r0, r1], y: [y0, y1] } }] (where the water belongs: its vessels and the way between them, boxes or round vessels in a body's frame; the report's regions.<name>.outsideMax and outsideFinal are the share outside them all), cache: { fps, surface } (or false: none), particles, iterations, transfer ('apic' | 'flip'), density (kg/m^3 a weigh counts, 1000), standin: [actions] (when couple is false) }]. At most 16 regions; a grid of at most 16 million cells; a fill of at most GEO_LIMITS.builder points (half a cell apart).", LIQUID),
    sands: regions("[{ name, min, max, dx, start, seconds, fill: [{ body, box }], walls: [bodies] (as thin as they are drawn: a plate half a cell thick holds sand; grains are kept margin off them, 0.4 dx), density (bulk kg/m^3, 1550), floor (y), friction (of the walls), grainFriction (the sand's own internal friction, a Drucker-Prager coefficient: 0.62 by default, which matches granular collapses at a metre's scale; about 1.0 for heaps a few cells tall to stand at 30 to 35 degrees), margin (m), measures: [{ name, body, box }] (kg held, and the fraction of all the sand that is), keep: [{ body, box }] (where the sand belongs; outsideMax/outsideFinal as for liquids), cache: { fps }, particles, standin }]", SAND),
    couple: { type: 'bool', default: true, doc: "Run the liquid and sand regions (GPU). false: their stand-ins instead (each region's standin actions when it starts: { load: { body, mass, over } }), for quick runs without a GPU." },
    out: { type: 'string', default: '', doc: 'A folder (relative to the scene file) to write the run into: tracks/ (every part, cloth and rope, daedala/tracks), machine.json (bodies, stages, hits, events, couplings), liquid/<name>/ and sand/<name>/ (daedala/cache). Written when the node cooks.' },
    // ---- edition 2's defaults (src/project/edition.js): collisions and containment on. At edition 1 they are left out, and
    // the machine runs as Daedala 0.1's did.
    faceCut: { type: 'enum', values: ['fixed', 'all', 'none'], default: 'fixed', doc: "Hull shapes whose faces have more than 4 corners are cut so none has (daedala/solvers/colliders): Rapier's contact takes 4 corners of a face, and a cube resting on a 6- to 24-sided post sank 19-41 % of its size into it. 'fixed': a fixed body's (the posts, rails and stands things rest on); 'all': every body's (a moving piece becomes one compound collider of the parts; a pot's shards so cut, at 1 unit a metre, struck a bench 11.8 mm deep, against 3.7 mm uncut); 'none': none." },
    collideAsDrawn: { type: 'bool', editions: { 2: true }, doc: "A body with `draw` (what it looks like: pieces in its frame, see daedala/solvers/machine-drawn) collides as it is drawn: its colliders are made from those pieces (primitives exactly, rings and tubes as capsules, lathes and meshes as convex pieces), so what is seen is what collides; a fractured body's pieces, once broken, are also kept out of each other and of what they meet by their hulls' own planes. A piece with collide: false is drawn only; a body may not give both draw and shapes. Edition 2: true. false: a body's shapes are its colliders, and its draw is only drawn (written to machine.json for the page). Left out (edition 1): as Daedala 0.1, shapes only, and machine.json as it was." },
    clothContacts: { type: 'bool', editions: { 2: true }, doc: 'Cloth collides with the bodies (all but those it is pinned to), both ways: its points are kept its thickness off every collider, sliding with friction, and the bodies take the push. Edition 2: true.' },
    ropeContacts: { type: 'bool', editions: { 2: true }, doc: "Ropes hang as chains of beads as long as the rope: straight when taut, sagging when slack, wrapping their pulleys' wheels and going round what lies in their way (pushing on it); after a cut, their halves fall and dangle. tracks' rope:<name> points are the beads. Edition 2: true; edition 1: a rope's points are its ends and pulleys." },
    contain: { type: 'bool', editions: { 2: true }, doc: "Liquid and sand are kept out of every body whose bounds meet their region's box at its start, not only the walls listed. Edition 2: true." },
    ccd: { type: 'enum', values: ['listed', 'auto'], editions: { 2: 'auto' }, doc: "Continuous collision: 'listed', the bodies that say ccd: true; 'auto', those and every small dynamic body (its colliders within 15 mm of its centre), which can move further than its own size in a step. Edition 2: 'auto'." },
    audit: { type: 'object', editions: { 2: { limit: 0.003 } }, check: SH.shaped(SH.obj({ limit: SH.num(0, 1), impact: SH.vec(2, 0, 1e4), particles: SH.bool, every: SH.int(1, 1e4) })), doc: "The interpenetration audit, reported as detail.machine.penetration (each finding { pair, depth, at, point: the world point of its deepest overlap, from, to, fails }) and checked with the scene's checks: over every frame and halfway between, every part against every other (their colliders: with collideAsDrawn, what is drawn), cloth and ropes against the bodies, and the liquid's and sand's particles inside bodies. { limit (m: deeper fails, 0.003), impact: [m, frames] (a hard strike may dent this deep for at most this many frames, [0.004, 3]), particles (true), every (frames between particle checks, 3) }. Pairs made to touch are left out: those in `joined`, two bodies a joint joins, and gears and racks in mesh. Edition 2: { limit: 0.003 }." },
    wakeOnRule: { type: 'bool', editions: { 2: true }, doc: "A body a rule acts on (release, fix, wake, move, impulse, load, cut, a motor or unlock on its joint), a fuse burning through a rope it hangs on, or a coupling starting with it (its walls, fills, measures and keeps) wakes, and with it everything attached to it through joints, gears, racks and ropes: a part that only moves late in a run needs no canSleep: false. Edition 2: true; edition 1: only the body an action names wakes." },
    // (the world's options, rigid-options.js)
    ...RIGID_OPTION_SETTINGS,
    joined: { type: 'array', check: SH.shaped(SH.listOf(SH.either(SH.listOf(NAME, 2, 2), SH.obj({ a: NAME, b: NAME, why: SH.str(4096) }, { required: ['a', 'b'] })), 4096)), doc: "Pairs of bodies made to touch: they never collide with each other, and the audit leaves them out: [[a, b], ...] or [{ a, b, why }] (a pin in its bracket, a lever hinged in a tap, wheels in mesh). Name a body and every piece of it is meant." },
  },
  reads: ['pieces: P, prim piece', 'scenery: polygons'], writes: ['points: one per part, where it ended (name, body)', 'detail.machine', '(files in out)'],
  example: "g.machine('run', [], { seconds: 4, bodies: [{ name: 'ball', at: [0, 0.3, 0], shapes: [{ sphere: 0.01 }], material: 'steel', ccd: true }, { name: 'bench', kind: 'fixed', shapes: [{ box: [1, 0.02, 0.3] }] }], stages: [{ name: 'lands', when: { hit: ['ball', 'bench'] } }] })",
  pitfalls: [
    "Joints to the world need no b. A hinge's limits and angle are counted from the starting pose; a slider's two bodies must start turned alike.",
    'Ropes only pull. A rope wound on a drum: wrap 1 means turning the drum about +axis winds it on (the load lifts).',
    'Small fast bodies (a marble) want ccd: true and a rate of 600 or more, or they pass through thin rails.',
    'Liquid walls must be at least two cells thick (dx) or they leak; sand walls may be as thin as they are drawn (half a cell) with mpm-bodies\' thin walls.',
    'At edition 2 (collideAsDrawn) a body collides as it draws: give draw, not shapes; a decoration piece says collide: false. Parts made to touch go in joined (they never collide), or the audit fails.',
    'A small part that spins fast (a shard off a smashed pot) wants trackFps: 2 * fps or more: between recorded poses a page (and the audit, halfway) blends it along a chord of its arc, through what it passes close to.',
    'Stage conditions are checked every step: a stage needs a when and (to be ok) its done; window bounds the time it may start.',
  ],
  // the cloths' work, a region's grid and its fill, and the size of what the bodies' shapes and draw pieces ask for (their
  // segments and outlines, a hull's points, a mesh's triangles: MACHINE_LIMITS), from the settings alone: refused when the
  // graph is built (before a GPU is asked for)
  check(s, node) {
    const bad = (what, hint) => fail('setting_range', `machine (node '${node}'): ${what}.`, { node, op: 'machine', hint });
    // (bodies, whatever they collide as: one drawn only, collide: false, still is a body the run steps and records)
    if (!(s.bodies.length <= MACHINE_LIMITS.bodies)) bad(`${s.bodies.length} bodies, more than the ${MACHINE_LIMITS.bodies} a machine may have (MACHINE_LIMITS.bodies)`, 'Fewer bodies: things that never move apart can be one body of several pieces.');
    if (!(s.ropes.length <= MACHINE_LIMITS.ropes)) bad(`${s.ropes.length} ropes, more than the ${MACHINE_LIMITS.ropes} a machine may have (MACHINE_LIMITS.ropes)`);
    // (a rope's pulleys: every step's constraint goes over each of them)
    for (const [i, r] of s.ropes.entries()) if (r.over !== undefined && !(Array.isArray(r.over) && r.over.length <= MACHINE_LIMITS.pulleys)) bad(`ropes[${i}].over must be a list of at most ${MACHINE_LIMITS.pulleys} points (MACHINE_LIMITS.pulleys)${Array.isArray(r.over) ? `: it has ${r.over.length}` : ''}`, 'A rope runs over a few pulleys: give their points.');
    let shapes = 0, hullPoints = 0;
    for (const [i, b] of s.bodies.entries()) {
      const who = `bodies[${i}]${typeof b.name === 'string' ? ` ('${b.name.slice(0, 64)}')` : ''}`;
      for (const k of ['shapes', 'draw']) if (b[k] !== undefined && !Array.isArray(b[k])) bad(`${who}.${k} must be a list`);
      if (b.drawFrom !== undefined) {
        SH.shaped(DRAW_FROM)(b.drawFrom, `bodies[${i}].drawFrom`, { name: 'machine', settings: {} }, node);
        if (b.piecesFrom !== undefined) bad(`${who} gives both piecesFrom and drawFrom`, 'A body takes its pieces from one input: fracture pieces (piecesFrom) or a model\'s or a node\'s polygons (drawFrom).');
      }
      for (const [j, sh] of (b.shapes ?? []).entries()) {
        if (!sh || typeof sh !== 'object') continue;
        const n = sh.hull?.length ?? 0, nt = sh.mesh?.indices?.length ?? 0;
        if (n / 3 > MACHINE_LIMITS.hullPoints) bad(`${who}.shapes[${j}] is a hull of ${Math.ceil(n / 3)} points, more than the ${MACHINE_LIMITS.hullPoints} a hull may have (MACHINE_LIMITS.hullPoints)`, 'A hull is one convex piece: give its corners.');
        hullPoints += Math.ceil(n / 3);
        if (nt / 3 > MACHINE_LIMITS.meshTriangles) bad(`${who}.shapes[${j}] is a mesh of ${Math.ceil(nt / 3)} triangles, more than the ${MACHINE_LIMITS.meshTriangles} a mesh may have (MACHINE_LIMITS.meshTriangles)`);
      }
      shapes += b.shapes?.length ?? 0;
      for (const [j, pc] of (b.draw ?? []).entries()) { const m = checkPiece(pc, { collides: !!s.collideAsDrawn }); if (m) bad(`${who}.draw[${j}]: ${m}`, 'Fewer segments or points: what a piece draws is what it collides as, and a page draws it too.'); }
    }
    if (!(s.surroundings.length <= MACHINE_LIMITS.pieces)) bad(`surroundings has ${s.surroundings.length} pieces, more than the ${MACHINE_LIMITS.pieces} a body may draw (MACHINE_LIMITS.pieces)`, 'Fewer, larger pieces: a wall is one box.');
    for (const [j, pc] of s.surroundings.entries()) { const m = checkPiece(pc, { collides: true }); if (m) bad(`surroundings[${j}]: ${m}`, 'Fewer segments or points: the surroundings collide as they are drawn.'); }
    if (!(shapes <= MACHINE_LIMITS.colliders)) bad(`its bodies have ${shapes} shapes, more than the ${MACHINE_LIMITS.colliders} colliders a machine may have (MACHINE_LIMITS.colliders)`);
    if (!(hullPoints <= MACHINE_LIMITS.hullPointsTotal)) bad(`its bodies' hull shapes have ${hullPoints} points, more than the ${MACHINE_LIMITS.hullPointsTotal} a machine's hulls may have in all (MACHINE_LIMITS.hullPointsTotal)`, 'Fewer or simpler hulls: give each its corners.');
    const frames = Math.round(s.seconds * s.fps) + 1;
    const work = s.cloths.reduce((t, c) => { const [nx, ny] = c.cells ?? [12, 8]; return t + (nx + 1) * (ny + 1) * (c.substeps ?? 16) * (Math.round((c.settle ?? 1.5) * s.fps) + frames); }, 0);
    if (!(work <= CLOTH_MAX_WORK)) fail('setting_range', `machine (node '${node}'): its cloths would take ${work} point-substeps, settling and running, more than ${CLOTH_MAX_WORK}.`, { node, op: 'machine', hint: 'Coarser sheets (cells), fewer substeps, a shorter settle or run, or a lower fps.' });
    for (const [kind, type, most] of [['liquids', 'liquid', LIQUID_MAX_CELLS], ['sands', 'sand', SAND_MAX_CELLS]]) for (const [k, r] of s[kind].entries()) {
      // (every bound the right way round, the region's and each fill box's: a box turned inside out on one axis made its
      // grid's cells a count below zero, which no cap held)
      if (![0, 1, 2].every(c => r.min[c] < r.max[c])) fail('setting_range', `machine ${kind}[${k}] (node '${node}'): its box from ${JSON.stringify(r.min)} to ${JSON.stringify(r.max)} is empty or turned inside out: each of max's coordinates must be above min's.`, { node, op: 'machine', hint: 'Give min, the least corner, then max, the greatest.' });
      // (a jet's radius above nothing and its direction a direction: every other number of it is held finite by its shape)
      for (const [j, jet] of (r.jets ?? []).entries()) if ((jet.radius !== undefined && !(jet.radius > 0)) || (jet.dir && !(Math.hypot(...jet.dir) > 0))) fail('setting_range', `machine ${kind}[${k}] (node '${node}'): jets[${j}] needs a radius above 0 and a direction that is not [0, 0, 0].`, { node, op: 'machine' });
      for (const [j, f] of (r.fill ?? []).entries()) if (![0, 1, 2].every(c => f.box[0][c] <= f.box[1][c])) fail('setting_range', `machine ${kind}[${k}] (node '${node}'): fill[${j}].box ${JSON.stringify(f.box)} is turned inside out: its first corner must be the least, its second the greatest.`, { node, op: 'machine', hint: 'Give [x, y, z] of the least corner first.' });
      const cells = regionCells(r, type), pts = fillCount(r), hint = 'A larger dx, or a smaller box or fill.';
      if (!(cells > 0 && cells <= most)) fail('setting_range', `machine ${kind}[${k}] (node '${node}'): its grid would have ${cells} cells, more than ${most}.`, { node, op: 'machine', hint });
      if (!(pts <= GEO_LIMITS.builder)) fail('setting_range', `machine ${kind}[${k}] (node '${node}'): its fill would make about ${pts} particles, more than ${GEO_LIMITS.builder} (GEO_LIMITS.builder).`, { node, op: 'machine', hint });
    }
  },
  // The interpenetration audit as one of the scene's checks: given for every result, cooked now or read from the cache
  // (graph/cook.js), so a run whose audit failed fails every `daedala test` that reads it, not only the one that cooked it.
  reports(g, s) {
    const A = g.detail?.machine?.penetration;
    // (the world's self-checks, when asked for)
    const C = s.checks ? checksReport(g.detail?.machine?.options?.checks) : [];
    if (!s.audit || !A) return C;
    const limit = A.limit ?? s.audit.limit ?? 0.003;
    return [...C, { ok: !!A.ok, checks: [{ expect: `nothing passes through anything by more than ${limit * 1000} mm (detail.machine.penetration)${A.stopped ? `: the audit stopped (${A.stopped})` : ''}`, ok: !!A.ok }], values: { worst: A.worst, failing: A.failing, ...(A.stopped ? { stopped: A.stopped } : {}) } }];
  },
  async cook(ctx, inputs, s) {
    const [piecesGeo, scenery] = inputs;
    if (s.rate % s.fps) ctx.fail('setting_range', `fps (${s.fps}) must divide rate (${s.rate}).`);
    // a liquid's or sand's name names its cache folder: one plain name, and no two the same
    const regionNames = new Set();
    for (const [kind, list] of [['liquids', s.liquids], ['sands', s.sands]]) for (const r of list) {
      if (!isSafeSegment(r?.name)) ctx.fail('setting_type', `${kind}: the name ${JSON.stringify(r?.name)} must be one plain name (letters, digits, '.', '_' or '-'; not '.' or '..'): it names the region's cache folder.`);
      if (regionNames.has(r.name)) ctx.fail('setting_range', `${kind}: two regions are named ${JSON.stringify(r.name)}.`);
      regionNames.add(r.name);
      for (const k of kind === 'sands' ? ['grainFriction', 'margin'] : []) if (r[k] !== undefined && !(Number.isFinite(r[k]) && r[k] >= 0 && r[k] <= (k === 'margin' ? (r.dx ?? 0.006) : 5))) ctx.fail('setting_range', `sands: ${r.name}.${k} is ${JSON.stringify(r[k])}: ${k === 'margin' ? 'metres, from 0 to one cell (dx)' : 'a coefficient from 0 to 5'}.`);
    }
    const R = await getRapier();
    // (what the machine holds while it cooks, counted on the node's account before it is made: its colliders and their hulls,
    // its records, cloths, ropes' chains, regions and audit)
    // (held: the values counted so far, for the log)
    const account = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'machine'), where = `machine (node '${ctx.node}')`;
    let held = 0;
    const mem = { alloc(T, n, what) { const a = account.alloc(T, n, what); held += Math.ceil(n * (T.BYTES_PER_ELEMENT ?? 8) / 4); return a; }, reserve(n, what) { account.reserve(n, what); held += Math.ceil(n); } };
    // (the colliders and the points of their hulls, counted as they are made: MACHINE_LIMITS.colliders and hullPointsTotal;
    // and the work of making them, points made into hulls, triangles cut and outline corners tried, every piece's together)
    const shapesWork = workCounter(ctx.limits, 'machineShapes', { where: `${where}: making its colliders`, product: 'points made into hulls, triangles cut and corners tried', ask: 'Fewer or simpler draw pieces (segments, profiles, meshes, decompose.maxHulls) or fewer pieces' });
    let hullTotal = 0, fromPieces = 0;
    const hulls = (n, what) => { hullTotal += n; if (!(hullTotal <= MACHINE_LIMITS.hullPointsTotal)) ctx.fail('over_limit', `The machine's colliders' hulls have more than ${MACHINE_LIMITS.hullPointsTotal} points in all (MACHINE_LIMITS.hullPointsTotal): ${what}.`, { hint: 'Fewer or simpler pieces: fewer segments, simpler profiles and meshes, fewer pieces from an input, or collide: false on decoration.' }); };
    for (const b of s.bodies) for (const sh of b.shapes ?? []) if (sh?.hull) hulls(Math.ceil(sh.hull.length / 3), `body '${b.name}'`);
    // (an input's triangles, worked out once for every body that takes its pieces from it)
    const tris = new Map(), trianglesOf = src => { let t = tris.get(src); if (!t) { mem.reserve(4 * src.vertCount, `the triangles of input ${src === piecesGeo ? 0 : 1}`); tris.set(src, t = triangulate(src)); } return t; };
    // bodies whose shapes come from an input's pieces (fracture's prim attribute 'piece'): a hull a piece, in the body's frame
    const bodies = s.bodies.map(b => {
      if (b.piecesFrom === undefined) return b;
      const src = b.piecesFrom === 0 ? piecesGeo : b.piecesFrom === 1 ? scenery : null;
      if (!src?.primCount) ctx.fail('missing_input', `Body '${b.name}' takes its pieces from input ${b.piecesFrom}, which has no polygons.`);
      const pc = src.prims.has('piece') ? src.prims.data('piece') : null;
      // (each piece's points, a set of them: a few values a corner of the input's polygons)
      mem.reserve(6 * src.vertCount, `body '${b.name}': the points of the pieces of input ${b.piecesFrom}`);
      const groups = new Map();
      for (let p = 0; p < src.primCount; p++) {
        const k = pc ? pc[p] : 0; let set = groups.get(k);
        if (!set) { if (groups.size >= MACHINE_LIMITS.pieces) ctx.fail('over_limit', `Body '${b.name}' takes more than ${MACHINE_LIMITS.pieces} pieces from input ${b.piecesFrom} (MACHINE_LIMITS.pieces).`, { hint: 'Fewer pieces (fracture count), or several bodies.' }); groups.set(k, set = new Set()); }
        for (let v = src.primStart[p]; v < src.primStart[p + 1]; v++) set.add(src.vertPoint[v]);
      }
      // (its pieces' hulls, counted before they are made: the colliders they are, their points in all, and their lists, six
      // values a point)
      fromPieces += groups.size;
      if (!(fromPieces <= MACHINE_LIMITS.colliders)) ctx.fail('over_limit', `The machine's bodies take more than ${MACHINE_LIMITS.colliders} pieces from their inputs, past the colliders a machine may have (MACHINE_LIMITS.colliders).`, { hint: 'Fewer pieces (fracture count), or fewer bodies taking them.' });
      let points = 0;
      for (const [k, set] of groups) { if (set.size > MACHINE_LIMITS.hullPoints) ctx.fail('over_limit', `Body '${b.name}': piece ${k} of input ${b.piecesFrom} has ${set.size} points, more than the ${MACHINE_LIMITS.hullPoints} a hull may have (MACHINE_LIMITS.hullPoints).`); points += set.size; }
      hulls(points, `body '${b.name}' takes ${points} points from the pieces of input ${b.piecesFrom}`);
      mem.reserve(6 * points + 16 * groups.size, `body '${b.name}': its ${groups.size} pieces' hulls (${points} points)`);
      const q0 = b.quat ? qnorm(b.quat) : qeuler(b.rotate ?? [0, 0, 0]), at = b.at ?? [0, 0, 0], qi = qinv(q0);
      const shapes = [...groups.entries()].sort((x, y) => x[0] - y[0]).map(([k, set]) => {
        const hull = []; for (const i of set) hull.push(...qrot(qi, vsub([src.P[i * 3], src.P[i * 3 + 1], src.P[i * 3 + 2]], at)));
        return { hull, material: b.material, name: `${b.name}.${k}` };
      });
      // (collideAsDrawn: each piece's own surface too, its fracture faces and all, to draw it by and to collide as: in the
      // body's frame, one mesh a piece. Not at edition 1, where its hulls are its shapes, as they were)
      if (!s.collideAsDrawn) return { ...b, shapes: [...(b.shapes ?? []), ...shapes] };
      const { tri, prim } = trianglesOf(src), meshes = new Map();
      if (tri.length / 3 > MACHINE_LIMITS.meshTriangles) ctx.fail('over_limit', `Body '${b.name}': the pieces of input ${b.piecesFrom} have ${tri.length / 3} triangles, more than the ${MACHINE_LIMITS.meshTriangles} they may have (MACHINE_LIMITS.meshTriangles).`);
      // (its pieces' meshes: every corner's index, and each piece's points once, with the map to them: 2 values a corner and
      // 12 a point at most)
      mem.reserve(2 * tri.length + 12 * points, `body '${b.name}': its ${groups.size} pieces' meshes`);
      for (let t = 0; t < tri.length; t += 3) {
        const k = pc ? pc[prim[t / 3]] : 0;
        let m = meshes.get(k); if (!m) meshes.set(k, m = { map: new Map(), vertices: [], indices: [] });
        for (let c = 0; c < 3; c++) {
          const pt = src.vertPoint[tri[t + c]];
          let j = m.map.get(pt); if (j === undefined) { j = m.vertices.length / 3; m.map.set(pt, j); m.vertices.push(...qrot(qi, vsub([src.P[pt * 3], src.P[pt * 3 + 1], src.P[pt * 3 + 2]], at)).map(v => +v.toFixed(6))); }
          m.indices.push(j);
        }
      }
      const pieceDraw = [...groups.keys()].sort((x, y) => x - y).map(k => ({ mesh: { vertices: meshes.get(k)?.vertices ?? [], indices: meshes.get(k)?.indices ?? [] }, material: b.material, name: `${b.name}.${k}`, collide: 'hull', piece: k }));
      return { ...b, shapes: [...(b.shapes ?? []), ...shapes], ...(pieceDraw.every(d => d.mesh.indices.length) ? { draw: [...(b.draw ?? []), ...pieceDraw], drawFromPieces: true } : {}) };
    });
    // ---- bodies drawn from an input (drawFrom): a loaded model's or a cooked node's polygons as the body's draw pieces, one
    // a group of its prims (daedala/pieces), in the body's frame where the input has them; the body placed by a glTF empty
    // (pivot) when it gives no pose of its own. What making them holds is counted first, and the work on the colliders'
    // counter; each piece is held to MACHINE_LIMITS as a draw piece written in the scene is (checkPiece).
    const drawInput = b => (b.drawFrom === undefined ? null : typeof b.drawFrom === 'number' ? b.drawFrom : b.drawFrom.input);
    // (an input's empties by name, made once for every body that is placed by one: a Map, so a name is only ever its own
    // entry (never __proto__'s setter, never an inherited toString), each entry its place and turn only (the extras stay
    // where they are, not copied); the scan and the map counted before they are made)
    const pivotsOf = new Map(), pivots = k => {
      if (pivotsOf.has(k)) return pivotsOf.get(k);
      const list = inputs[k]?.detail?.load?.empties, n = Array.isArray(list) ? list.length : 0;
      mem.reserve(24 * n + 16, `the empties of input ${k}, by name`);
      shapesWork.add(n / 16);
      const map = new Map();
      for (let e = 0; e < n; e++) { const x = list[e]; if (x && typeof x.name === 'string' && !map.has(x.name)) map.set(x.name, { position: x.position, quat: x.quat }); }
      pivotsOf.set(k, map);
      return map;
    };
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i], k = drawInput(b);
      if (k === null) continue;
      const o = typeof b.drawFrom === 'object' ? b.drawFrom : {}, src = inputs[k];
      if (!src?.primCount) ctx.fail('missing_input', `Body '${b.name}' draws from input ${k}, which has no polygons.`, { hint: `Give the machine that input: g.machine('${ctx.node}', [pieces, scenery, model, ...], ...), an empty input for one it skips.` });
      let pose = null;
      if (o.pivot !== undefined) {
        const map = pivots(k);
        pose = map.get(o.pivot) ?? null;
        const ok = v => Array.isArray(v) && v.every(Number.isFinite);
        if (!pose || !ok(pose.position) || pose.position.length !== 3 || !ok(pose.quat) || pose.quat.length !== 4) ctx.fail('bad_machine', `Body '${b.name}': input ${k} has no empty named '${String(o.pivot).slice(0, 256)}' (detail.load.empties).`, { hint: `Its empties: ${[...map.keys()].slice(0, 20).map(x => x.slice(0, 64)).join(', ') || '(none)'}.` });
      }
      const at = b.at ?? pose?.position ?? [0, 0, 0], q0 = b.quat ? qnorm(b.quat) : b.rotate ? qeuler(b.rotate) : pose?.quat ? qnorm(pose.quat) : [0, 0, 0, 1];
      // (the triangles, the groups' corners, each piece's points, indices and uvs as plain lists and the map that shares
      // them, and their text in machine.json: at most three corners a vertex of the input, some 40 values each)
      mem.reserve(4 * src.vertCount + 120 * src.vertCount, `body '${b.name}': the draw pieces of input ${k}`);
      shapesWork.add(src.vertCount / 16);
      let pieces;
      try { pieces = geoToDrawPieces(src, { by: o.by, only: o.only, frame: { at, quat: q0 }, collide: o.collide ?? 'decompose', ...(o.look !== undefined ? { look: o.look } : {}), ...(b.material !== undefined ? { material: b.material } : {}) }); } catch (e) { ctx.fail('bad_machine', `Body '${b.name}' drawFrom input ${k}: ${e.message}.`); }
      if (!pieces.length) ctx.fail('bad_machine', `Body '${b.name}' draws nothing from input ${k}${o.only !== undefined ? ` (no group of it is in only: ${JSON.stringify(o.only).slice(0, 200)})` : ''}.`, { hint: '`daedala inspect <scene> <node> --by mat` (or --by part) lists the groups of an input.' });
      if (pieces.length > MACHINE_LIMITS.pieces) ctx.fail('over_limit', `Body '${b.name}' would draw ${pieces.length} pieces from input ${k}, more than the ${MACHINE_LIMITS.pieces} a body takes from an input (MACHINE_LIMITS.pieces).`, { hint: 'Fewer groups: only, or a coarser by.' });
      for (const [j, pc] of pieces.entries()) { const m = checkPiece(pc, { collides: !!s.collideAsDrawn }); if (m) ctx.fail('over_limit', `Body '${b.name}' drawFrom input ${k}, piece '${pc.name ?? j}': ${m}.`, { hint: 'A simpler model (decimate it), fewer groups, or collide: false on a piece only drawn.' }); }
      // (its pose as a quaternion: the one the pieces were put in the frame of)
      const { drawFrom, rotate, ...rest } = b;
      bodies[i] = { ...rest, at, quat: q0, draw: [...(b.draw ?? []), ...pieces] };
    }
    // (the surroundings: one fixed body that draws them, in the world's frame, made into colliders at every edition below)
    if (s.surroundings.length) {
      if (bodies.some(b => b.name === '__surroundings')) ctx.fail('bad_machine', "A body is named '__surroundings': that name is the surroundings'.");
      bodies.push({ name: '__surroundings', kind: 'fixed', at: [0, 0, 0], draw: s.surroundings, surroundings: true });
    }
    const takenFrom = new Set(bodies.map(drawInput).filter(k => k !== null));
    if (scenery?.primCount && !s.bodies.some(b => b.piecesFrom === 1) && !takenFrom.has(1)) {
      // (the scenery's points and triangles as plain lists, two values a number)
      mem.reserve(2 * (3 * scenery.pointCount + 3 * scenery.vertCount), 'the scenery as a mesh');
      const { tri } = trianglesOf(scenery), V = Array.from(scenery.P), I = Array.from(tri, v => scenery.vertPoint[v]);
      bodies.push({ name: '__scenery', kind: 'fixed', shapes: [{ mesh: { vertices: V, indices: I } }] });
    }
    // ---- one source of shape: a body's draw pieces make its colliders (collideAsDrawn), primitives exactly and the rest as
    // convex pieces (solvers/machine-drawn); a piece's mass is shared among the colliders made from it
    // (every collider the machine will make, counted as they are made: MACHINE_LIMITS.colliders in all; and what each made
    // holds, its shape and its hull's points or its mesh, six values a point)
    let colliders = bodies.reduce((t, b) => t + (b.draw && s.collideAsDrawn ? 0 : b.shapes?.length ?? 0), 0);
    const room = what => { if (!(colliders <= MACHINE_LIMITS.colliders)) ctx.fail('over_limit', `The machine's bodies make more than ${MACHINE_LIMITS.colliders} colliders (MACHINE_LIMITS.colliders): ${what}.`, { hint: 'Fewer or simpler pieces: fewer segments (colliderSegments), simpler profiles, or collide: false on decoration.' }); return MACHINE_LIMITS.colliders - colliders; };
    const made = (shapes, what) => { let pts = 0, mesh = 0; for (const sh of shapes) { if (sh.hull) pts += sh.hull.length / 3; if (sh.mesh) mesh += sh.mesh.vertices.length + sh.mesh.indices.length; } if (pts) hulls(pts, what); mem.reserve(16 * shapes.length + 6 * pts + 2 * mesh, `${what}: its ${shapes.length} colliders`); };
    room('their shapes');
    const MD = (s.collideAsDrawn && bodies.some(b => b.draw)) || s.surroundings.length ? await import('../solvers/machine-drawn.js') : null;
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      if (!s.collideAsDrawn && !b.surroundings) continue;
      // (a fractured body's pieces: each its own surface cut into nearly convex parts, so the hulls hug its curve and pieces
      // never overlap by a hull's bulge; the parts of one piece break off together)
      if (b.drawFromPieces) {
        const shapes = [];
        b.draw.forEach((pc, k) => {
          const parts = pc.mesh.indices.length ? MD.decomposeMesh(pc.mesh.vertices, pc.mesh.indices, { tolerance: 0.05, maxHulls: Math.min(10, room(`body '${b.name}'`)), work: shapesWork }) : [];
          colliders += parts.length; room(`body '${b.name}'`);
          const pts = parts.reduce((t, h) => t + h.length, 0); hulls(pts, `body '${b.name}' piece ${k}`); mem.reserve(16 * parts.length + 6 * pts, `body '${b.name}' piece ${k}: its ${parts.length} colliders`);
          for (const pp of parts) { const flat = []; for (const v of pp) flat.push(...v.map(x => +x.toFixed(6))); shapes.push({ hull: flat, material: b.material, name: pc.name, piece: k }); }
        });
        if (shapes.length) bodies[i] = { ...b, shapes }; else { colliders += b.shapes?.length ?? 0; room(`body '${b.name}'`); }
        continue;
      }
      if (!b.draw) continue;
      if (b.shapes?.length) ctx.fail('bad_machine', `Body '${b.name}' gives both draw and shapes: with collideAsDrawn its colliders are made from what it draws.`, { hint: 'Leave out shapes (a piece that should not collide says collide: false), or set collideAsDrawn: false for the whole machine.' });
      const shapes = [], groups = {};
      b.draw.forEach((pc, k) => {
        let made1;
        try { made1 = MD.drawnColliders(pc, b.kind ?? 'dynamic', { most: room(`body '${b.name}' draw[${k}]`), work: shapesWork }); } catch (e) { if (e?.code === 'over_limit') throw e; ctx.fail('bad_machine', `Body '${b.name}' draw[${k}]: ${e.message}`); }
        colliders += made1.length; room(`body '${b.name}' draw[${k}]`);
        made(made1, `body '${b.name}' draw[${k}]`);
        if (pc.mass > 0 && made1.length) { groups[`d${k}`] = pc.mass; made1 = made1.map(sh => ({ ...sh, massGroup: `d${k}` })); }
        if (pc.name && made1.length === 1) made1[0].name = pc.name;
        shapes.push(...made1);
      });
      if (!shapes.length) ctx.fail('bad_machine', `Body '${b.name}' draws nothing that collides (every piece says collide: false).`, { hint: 'A body must collide somewhere; a decoration belongs to the body it sits on.' });
      bodies[i] = { ...b, shapes, ...(Object.keys(groups).length ? { massGroups: { ...(b.massGroups ?? {}), ...groups } } : {}) };
    }
    // (what Rapier makes of every collider: its own copy of a hull's points and the polyhedron it builds of them, 15 values a
    // point; a mesh's points and triangles copied and its tree, 3 values a point and 12 a triangle; the collider and its
    // owner's record, 64 values)
    {
      let n = 0, words = 0;
      for (const b of bodies) for (const sh of b.shapes ?? []) { n++; words += 64 + (sh.hull ? 15 * sh.hull.length / 3 : 0) + (sh.mesh ? 3 * sh.mesh.vertices.length / 3 + 12 * sh.mesh.indices.length / 3 : 0); }
      mem.reserve(words, `the ${n} colliders in the physics world`);
      // (the world's options: the position pass's parts, 16 values a hull's point and 64 a collider (a primitive's corners
      // and planes); the air's area vectors, 6 values a hull's point and 64 a collider's samples a body; the checks' and
      // keepMotion's records, 64 values a body)
      let pts = 0; for (const b of bodies) for (const sh of b.shapes ?? []) pts += (sh.hull?.length ?? 0) / 3;
      if (s.positionPass) mem.reserve(16 * pts + 64 * n, "the position pass's parts");
      if (s.air) mem.reserve(6 * pts + 64 * n, "the air's area vectors");
      if (s.checks || s.keepMotion) mem.reserve(64 * bodies.length, "the checks' records");
    }
    // ---- continuous collision for small dynamic bodies (ccd: 'auto')
    const reach = sh => { const a = vlen(sh.at ?? [0, 0, 0]); if (sh.box) return a + vlen(sh.box); if (sh.roundBox) return a + vlen(sh.roundBox.slice(0, 3)) + sh.roundBox[3]; if (sh.sphere !== undefined) return a + sh.sphere; if (sh.cylinder) return a + Math.hypot(...sh.cylinder); if (sh.capsule) return a + sh.capsule[0] + sh.capsule[1]; if (sh.cone) return a + Math.hypot(...sh.cone); const v = sh.hull ?? sh.mesh?.vertices ?? []; let r = 0; for (let k = 0; k < v.length; k += 3) r = Math.max(r, Math.hypot(v[k], v[k + 1], v[k + 2])); return r; };
    if (s.ccd === 'auto') for (let i = 0; i < bodies.length; i++) { const b = bodies[i]; if ((b.kind ?? 'dynamic') === 'dynamic' && !b.ccd && (b.shapes ?? []).length && Math.max(...b.shapes.map(reach)) <= 0.015) bodies[i] = { ...b, ccd: true }; }
    const spec = { faceCut: s.faceCut, joined: s.joined, ...rigidOptions(s), ...(s.collideAsDrawn ? { pieceContacts: true } : {}), ...(s.wakeOnRule ? { wakeOnRule: true } : {}), gravity: s.gravity, rate: s.rate, iterations: s.iterations, materials: s.materials, bodies, joints: s.joints, ropes: s.ropes, gears: s.gears, racks: s.racks, fuses: s.fuses, heat: s.heat, bellows: s.bellows, water: s.water, triggers: s.triggers, rules: s.rules, stages: s.stages, measures: s.measures, events: s.events,
      couplingMeasures: [...s.liquids, ...s.sands].flatMap(r => (r.measures ?? []).map(m => m.name)) };
    // (the run's steps, every one of them: before the machine is made, what every step does whatever moves, Rapier's over every
    // collider (at least STEP_FLOOR), the rules' and stages' conditions, the measures, joints, gears and racks, fuses against
    // every heat source, floating bodies' 27 slabs, bellows and triggers checked; and each step as it goes, STEP_MOVING more
    // for each collider of a body awake and not fixed, whose contacts it solves: WORK_LIMITS.machineSteps. The ropes are
    // machineRopes')
    const stepsCount = workCounter(ctx.limits, 'machineSteps', { where, product: 'body steps', ask: 'A shorter run (seconds), fewer steps a second (rate), or fewer colliders' });
    {
      const steps = Math.round(s.seconds * s.rate), conditions = s.rules.reduce((t, r) => t + conditionSize(r.when), 0) + s.stages.reduce((t, st) => t + conditionSize(st.when) + conditionSize(st.done), 0);
      const rest = conditions + s.measures.length + s.joints.length + 6 * (s.gears.length + s.racks.length) + s.fuses.length * (1 + s.heat.length) + 27 * bodies.filter(b => b.float).length + s.bellows.length + s.triggers.length;
      const units = steps * (Math.max(colliders, STEP_FLOOR) + rest);
      plannedWork(ctx.limits, 'machineSteps', units, { where, product: `body steps (${steps} steps x (${colliders} colliders${colliders < STEP_FLOOR ? `, counted as ${STEP_FLOOR},` : ''} + ${rest} conditions, measures, joints, gears, fuses and the rest), before ${STEP_MOVING} more a step for each collider awake and moving)`, ask: 'A shorter run (seconds), fewer steps a second (rate), or fewer colliders' });
      stepsCount.add(units);
    }
    // (the work the contacts and the broken pieces do as the run goes, counted: WORK_LIMITS.machineContacts and machinePieces)
    const work = {
      steps: { add: n => stepsCount.add(STEP_MOVING * n) },
      contacts: workCounter(ctx.limits, 'machineContacts', { where: `${where}: its cloth and rope contacts`, product: 'colliders tried and their planes measured', ask: 'Coarser cloth (cells), fewer substeps, a shorter run, or clothContacts / ropeContacts: false' }),
      pieces: workCounter(ctx.limits, 'machinePieces', { where: `${where}: its broken pieces' contacts`, product: 'pieces, corners and planes tried', ask: 'Fewer pieces, a shorter run, or collideAsDrawn: false' }),
    };
    // (`daedala check colliders`: the machine as it would run, its bodies' colliders made, handed to the check instead of run)
    if (typeof ctx.collidersOnly === 'function') { await ctx.collidersOnly(R, spec, s); return new Geometry(); }
    let M;
    // (a hull shape the collider builder cuts into several parts: each part a collider more, against
    // MACHINE_LIMITS.colliders, and what Rapier holds of it, 64 values a part and 15 a point beyond the hull's own)
    const built = (parts, points, hullPoints, who) => { colliders += parts - 1; room(`${who}: cut into ${parts} parts`); mem.reserve(64 * (parts - 1) + 15 * Math.max(0, points - hullPoints), `${who}: its ${parts} cut parts`); };
    try { M = createMachine(R, spec, { rate: s.rate, work: { ...work, shapes: shapesWork }, mem, room: () => MACHINE_LIMITS.colliders - colliders + 1, built }); } catch (e) { if (e.code === 'bad_machine' || e.code === 'over_limit') ctx.fail(e.code, e.message, { hint: e.hint ?? 'See `daedala describe machine` and `daedala catalog solvers/machine`.' }); throw e; }
    ctx.log?.(`${colliders} colliders, ${M.parts.length} parts, ${hullTotal} hull points, ${shapesWork.total} units making them`);
    const fps = s.fps, every = s.rate / fps, frames = Math.round(s.seconds * fps) + 1, dtf = 1 / fps;
    // (trackFps: the parts' poses recorded sub times a frame)
    const sub = s.trackFps ? s.trackFps / fps : 1, trackFrames = (frames - 1) * sub + 1;
    if (!Number.isInteger(sub) || sub < 1 || !Number.isInteger(every / sub)) { M.free(); ctx.fail('setting_range', `trackFps ${s.trackFps} must be a multiple of fps (${fps}) that divides rate (${s.rate}).`); }
    // (what the run records every frame, each part's pose and each cloth's and rope's points, held to the node's limits
    // before any of it is allocated)
    // (ropeContacts: a rope's points are its chain's beads, up to 400 a rope, counted as createRopeChains makes them; and the
    // chains' own work, bead passes over the run and their first settling, held to WORK_LIMITS.machineRopes)
    const RC = s.ropeContacts && M.ropes.length ? await import('../solvers/machine-ropes.js') : null;
    const beads = RC ? RC.ropeBeads(M) : null;
    const clothCount = s.cloths.reduce((t, c) => { const [nx, ny] = c.cells ?? [12, 8]; return t + (nx + 1) * (ny + 1); }, 0), ropeCount = M.ropes.reduce((t, r, k) => t + (beads ? beads[k] : 2 + r.over.length), 0);
    let tracks, ropeData, sheets;
    const counted = new Map();
    try {
      plannedFits(ctx.limits, { points: M.parts.length, values: trackFrames * 7 * M.parts.length + (frames + (sub > 1 ? trackFrames : 0)) * 3 * (clothCount + ropeCount) + 4 * M.parts.length }, `machine (${frames} frames of ${M.parts.length} parts${sub > 1 ? ` at ${sub} poses a frame` : ''}, ${clothCount} cloth and ${ropeCount} rope points)`);
      // (the ropes' work: each step, six rounds of their constraints, each over every point of each rope (its ends and
      // pulleys), ROPE_POINT bead passes a point; with ropeContacts, their chains' bead passes over the run and their first
      // settling)
      if (M.ropes.length) {
        const steps = Math.round(s.seconds * s.rate), ropePoints = M.ropes.reduce((t, r) => t + 2 + r.over.length, 0), chain = beads ? ropeCount * 12 * ((frames - 1) * 8 + RC.ROPE_SETTLE) : 0;
        plannedWork(ctx.limits, 'machineRopes', chain + steps * 6 * ropePoints * ROPE_POINT, { where: `${where}: its ropes`, product: `bead passes (${beads ? `${ropeCount} beads x 12 iterations x (${frames - 1} frames x 8 substeps + ${RC.ROPE_SETTLE} to settle) + ` : ''}${steps} steps x 6 rounds x ${ropePoints} rope points x ${ROPE_POINT})`, ask: `Fewer or shorter ropes, fewer pulleys, a shorter run or a lower rate${beads ? ', or ropeContacts: false' : ''}` });
      }
      // (the parts' tracks, and the ropes' points each frame; the chains' beads, where they were and are, and their pushes)
      tracks = M.parts.map(p => mem.alloc(Float32Array, trackFrames * 7, `the track of '${p.name}' (${trackFrames} poses)`));
      ropeData = M.ropes.map((r, k) => mem.alloc(Float32Array, frames * (beads ? beads[k] : 2 + r.over.length) * 3, `rope '${r.name}''s points (${frames} frames)`));
      if (beads) mem.reserve(12 * ropeCount + 64 * M.ropes.length, `the ropes' chains (${ropeCount} beads)`);
      sheets = layCloths();
      // (what the liquid and sand regions hold once they start, counted before the run (regionMemory: a rule may start any of
      // them): the boxes of the walls they list (every shape of those bodies, a wall named twice twice) and their fills)
      if (s.couple) {
        const byName = new Map(M.bodies.map(e => [e.name, e]));
        for (const [kind, type] of [['liquids', 'liquid'], ['sands', 'sand']]) for (const [k, r] of s[kind].entries()) {
          const boxes = (r.walls ?? []).reduce((t, name) => t + (byName.get(name)?.spec.shapes.length ?? 0), 0), fill = fillExact(r, (r.dx ?? 0.006) / 2);
          for (const [v, what] of regionMemory({ ...r, type }, { boxes, fill, cached: !!s.out && r.cache !== false })) mem.reserve(v, `${kind}[${k}] '${r.name}': ${what}`);
          counted.set(r.name, Math.max(1, boxes));
        }
      }
    } catch (e) { M.free(); throw e; }
    // (the output folder inside the scene's project, links followed, and through MCP inside the server's root)
    const { root: outRoot, dir: out } = s.out ? opOutDir(ctx, s.out, 'The machine output folder') : { root: null, dir: null };

    // ---------------------------------------------------------------- cloth: made, pinned to bodies, stepped each frame
    // (every sheet laid out and pinned first, its points, triangles, pins and frames counted before they are made, and what
    // its solver will hold (clothArrays, with the pull on its pins, and a step's air forces) counted before any solver is
    // made or settles; and the work every sheet's settling and run will take, its tethers from every point to every pin
    // with them (clothWork, as the cloth op counts it), held to WORK_LIMITS.machineCloth)
    function layCloths() {
      const work = [];
      const laid = s.cloths.map(c => {
        const [w, h] = c.size ?? [0.3, 0.2], [nx, ny] = c.cells ?? [12, 8], q = c.quat ? qnorm(c.quat) : qeuler(c.rotate ?? [0, 0, 0]), at = c.at ?? [0, 0, 0];
        const n = (nx + 1) * (ny + 1), nt = 2 * nx * ny;
        // (its triangles' corners in a plain list, and each pinned point's place in its body: two values a number)
        mem.reserve(6 * nt + 8 * n, `cloth '${c.name}': its triangles and pins (${n} points)`);
        const P = mem.alloc(Float32Array, n * 3, `cloth '${c.name}''s points`), tris = [];
        // (pleats: the sheet made folded, its rest lengths taken from the folds, so it hangs gathered as a curtain does)
        const pl = c.pleats ?? null, fold = x => (pl ? pl.depth * Math.sin(2 * Math.PI * x / pl.width) : 0);
        for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) { const x = i / nx * w, p = vadd(qrot(q, [x, -j / ny * h, fold(x)]), at); P.set(p, (j * (nx + 1) + i) * 3); }
        for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const a = j * (nx + 1) + i, b = a + 1, d = a + nx + 1, e = d + 1; if ((i + j) % 2) tris.push(a, b, d, b, e, d); else tris.push(a, b, e, a, e, d); }
        const pinned = mem.alloc(Uint8Array, n, `cloth '${c.name}''s pin flags`), pinBody = mem.alloc(Array, n, `cloth '${c.name}''s pins' bodies`).fill(null), pinLocal = mem.alloc(Array, n, `cloth '${c.name}''s pins' places`).fill(null);
        const pinTo = (i, body) => { const e = M.body(body); pinned[i] = 1; pinBody[i] = body; pinLocal[i] = M.toLocal(body, [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]); void e; };
        for (const p of c.pins ?? []) {
          if (p.edge) { const ev = p.every ?? 1; for (let k = 0; k <= (p.edge === 'top' || p.edge === 'bottom' ? nx : ny); k += ev) { const [i, j] = p.edge === 'top' ? [k, 0] : p.edge === 'bottom' ? [k, ny] : p.edge === 'left' ? [0, k] : [nx, k]; pinTo(j * (nx + 1) + i, p.body); } }
          else if (p.points) for (const [i, j] of p.points) pinTo(j * (nx + 1) + i, p.body);
          else if (p.near) for (let i = 0; i < n; i++) if (Math.hypot(P[i * 3] - p.near[0], P[i * 3 + 1] - p.near[1], P[i * 3 + 2] - p.near[2]) <= (p.radius ?? 0.01)) pinTo(i, p.body);
        }
        if (!pinned.some(x => x)) ctx.fail('bad_machine', `Cloth '${c.name}' has no pins: give pins: [{ edge: 'top', body }] or points.`);
        let holds = 0; for (let i = 0; i < n; i++) holds += pinned[i];
        for (const [v, what] of clothArrays(n, nt, holds, { reactions: true })) mem.reserve(v, `cloth '${c.name}': its solver's ${what} (${n} points, ${nt} triangles)`);
        mem.reserve(6 * n, `cloth '${c.name}': a step's air forces`);
        work.push([c.name, clothWork(n, nt, { steps: Math.round((c.settle ?? 1.5) * fps) + frames - 1, substeps: c.substeps ?? 16, holds, ties: 0, boxes: (c.obstacles ?? []).length })]);
        const record = mem.alloc(Float32Array, frames * n * 3, `cloth '${c.name}''s frames (${frames} of ${n} points)`);
        return { c, nx, ny, n, P, tris, pinned, pinBody, pinLocal, record };
      });
      if (work.length) plannedWork(ctx.limits, 'machineCloth', work.reduce((t, [, w]) => t + w.units, 0), { where: `${where}: its cloths`, product: `point passes (${work.map(([name, w]) => `cloth '${name}': ${w.product.replace(/^point passes \((.*)\)$/, '$1')}`).join('; ')})`, ask: 'Coarser sheets (cells), fewer substeps, a shorter settle or run, a lower fps, or fewer pins (64 or fewer each tether every point)' });
      return laid;
    }
    const cloths = sheets.map(({ c, nx, ny, n, P, tris, pinned, pinBody, pinLocal, record }) => {
      // (clothContacts: the bodies it is not pinned to are solids it cannot enter, kept its thickness off them; what that takes
      // pushes on them. The colliders near it are taken once a frame, in stepCloths)
      const touch = s.clothContacts ? { exclude: new Set(pinBody.filter(Boolean)), cands: [], th: c.thickness ?? 0.002, mu: c.friction ?? 0.4, push: new Map(), steps: 0 } : null;
      const contact = touch ? (Pp, prev, h, mass, pin) => {
        touch.steps++;
        for (let i = 0; i < n; i++) {
          if (pin[i]) continue;
          const p = [Pp[i * 3], Pp[i * 3 + 1], Pp[i * 3 + 2]];
          for (const k of M.probe(p, touch.th, touch.cands)) {
            if (k.depth <= 0) continue;
            const mv = vscale(k.n, k.depth);
            Pp[i * 3] += mv[0]; Pp[i * 3 + 1] += mv[1]; Pp[i * 3 + 2] += mv[2];
            // friction: its sliding this substep, relative to the body, slowed by mu times how far it was pushed out
            const step = [Pp[i * 3] - prev[i * 3], Pp[i * 3 + 1] - prev[i * 3 + 1], Pp[i * 3 + 2] - prev[i * 3 + 2]], vb = vscale(M.velAt(k.body, k.at), h), rel = vsub(step, vb);
            const vn = vdot(rel, k.n), vt = vsub(rel, vscale(k.n, vn)), lt = vlen(vt);
            if (lt > 1e-12) { const cut = Math.min(1, touch.mu * k.depth / lt); Pp[i * 3] -= vt[0] * cut; Pp[i * 3 + 1] -= vt[1] * cut; Pp[i * 3 + 2] -= vt[2] * cut; }
            // the body takes the point's push: its mass times the change in its velocity, the other way
            const a = touch.push.get(k.body) ?? { force: [0, 0, 0], torque: [0, 0, 0] }, F = vscale(mv, -mass(i) / (h * h));
            const com = M.fromRapier(M.body(k.body).rb.worldCom());
            a.force = vadd(a.force, F); a.torque = vadd(a.torque, vcross(vsub(k.at, com), F));
            touch.push.set(k.body, a);
          }
        }
      } : null;
      const sim = createCloth({ P, tris, density: c.density ?? 0.15, pinned, stretch: c.stretch ?? 0, bend: c.bend ?? 0.01, damping: c.damping ?? 0.4, drag: c.drag ?? 0.6, reactions: true, thickness: c.thickness ?? 0.004, boxes: c.obstacles ?? [], ...(contact ? { contact } : {}) });
      const wind = c.wind;
      const windFn = Array.isArray(wind) ? () => wind : wind?.jet ? (x, y, z) => M.jetAt(wind.jet, x, y, z) : wind?.breeze ? (x, y, z, t) => { const g = 1 + (wind.gust ?? 0.3) * (Math.sin(t * 1.7 + x * 3) * 0.6 + Math.sin(t * 3.9 + z * 5.3) * 0.4); return wind.breeze.map(v => v * g); } : null;
      // (settled first, its pins held where they start: a sheet laid out flat would otherwise drop and jerk its pins)
      const nearCloth = () => { if (!touch) return; const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < n; i++) for (let q = 0; q < 3; q++) { lo[q] = Math.min(lo[q], sim.P[i * 3 + q]); hi[q] = Math.max(hi[q], sim.P[i * 3 + q]); } touch.cands = M.near(lo.map(v => v - 0.05), hi.map(v => v + 0.05), touch.exclude); };
      nearCloth();
      for (let k = 0, ns = Math.round((c.settle ?? 1.5) * fps); k < ns; k++) { if (k % 15 === 0) nearCloth(); sim.step(dtf, c.substeps ?? 16, null, 0); }
      for (let i = 0; i < sim.V.length; i++) sim.V[i] = 0;
      if (touch) touch.push.clear();
      return { name: c.name, spec: c, nx, ny, n, tris, sim, pinBody, pinLocal, windFn, frames: record, substeps: c.substeps ?? 16, touch, nearCloth };
    });
    const stepCloths = t => {
      for (const c of cloths) {
        for (let i = 0; i < c.n; i++) if (c.pinBody[i]) c.sim.setPin(i, M.toWorld(c.pinBody[i], c.pinLocal[i]));
        if (c.touch) { c.nearCloth(); c.touch.push.clear(); c.touch.steps = 0; }
        c.sim.step(dtf, c.substeps, c.windFn, t);
        // (clothContacts: the push its points gave the bodies over the frame, an average force)
        if (c.touch) {
          for (const [body, L] of c.touch.push) if (M.body(body).rb.isDynamic()) M.setLoad(body, { force: vscale(L.force, 1 / Math.max(1, c.touch.steps)), torque: vscale(L.torque, 1 / Math.max(1, c.touch.steps)) }, `cloth-contact:${c.name}`);
          for (const e of M.bodies) if (!c.touch.push.has(e.name) && e.rb.isDynamic()) M.setLoad(e.name, null, `cloth-contact:${c.name}`);
        }
        if (!Number.isFinite(c.sim.P[0])) ctx.fail('sim_diverged', `Cloth '${c.name}' blew up.`, { hint: 'More substeps, a coarser sheet, or less wind.' });
        // its pull on each body: the pinned points' reactions, as a force and a moment about the body's centre of mass
        const per = new Map();
        for (let i = 0; i < c.n; i++) {
          if (!c.pinBody[i]) continue;
          const F = [c.sim.reactions[i * 3], c.sim.reactions[i * 3 + 1], c.sim.reactions[i * 3 + 2]], p = [c.sim.P[i * 3], c.sim.P[i * 3 + 1], c.sim.P[i * 3 + 2]];
          let a = per.get(c.pinBody[i]); if (!a) per.set(c.pinBody[i], a = { force: [0, 0, 0], torque: [0, 0, 0] });
          const com = M.fromRapier(M.body(c.pinBody[i]).rb.worldCom());
          a.force = vadd(a.force, F); a.torque = vadd(a.torque, vcross(vsub(p, com), F));
        }
        // (smoothed over a few frames: the cloth's pull is a stiff spring handed over a frame late, which a light body such as
        // a curtain ring would otherwise feed back into until it blew up; scale: how much of it the bodies feel)
        const k = 1 / Math.max(1, c.spec.smooth ?? 4), sc = c.spec.couple ?? 1;
        c.loads ??= new Map();
        for (const [body, L] of per) {
          const prev = c.loads.get(body) ?? { force: [0, 0, 0], torque: [0, 0, 0] };
          const next = { force: prev.force.map((v, q) => v + k * (L.force[q] * sc - v)), torque: prev.torque.map((v, q) => v + k * (L.torque[q] * sc - v)) };
          c.loads.set(body, next);
          if (M.body(body).rb.isDynamic()) M.setLoad(body, next, `cloth:${c.name}`);
        }
      }
    };

    // ---------------------------------------------------------------- the GPU regions: liquid and sand
    const audit = s.audit ? { limit: s.audit.limit ?? 0.003, impact: s.audit.impact ?? [0.004, 3], particles: s.audit.particles ?? true, every: s.audit.every ?? 3 } : null;
    const regionWork = workCounter(ctx.limits, 'machineRegionBodies', { where: `${where}: its liquid and sand regions' boxes`, product: 'cell and particle tests of boxes', ask: 'Fewer walls, walls of fewer pieces, smaller region boxes, a coarser dx, or contain: false' });
    // (the regions' own work on the GPU and their particles read back and gone through: a liquid's cell passes as the liquid
    // op counts them (liquidWork), frame by frame as it takes its substeps; a sand region's cell and particle substeps (mpmWork)
    // over the frames it has left, before it starts)
    const liquidCount = workCounter(ctx.limits, 'machineLiquid', { where: `${where}: its liquid regions`, product: 'cell passes', ask: 'A coarser dx, a smaller region box, fewer particles or iterations, or a shorter seconds' });
    const sandCount = workCounter(ctx.limits, 'machineSand', { where: `${where}: its sand regions`, product: 'cell and particle substeps', ask: 'A coarser dx, a smaller box, fewer particles, or a shorter seconds' });
    const particleAudit = audit ? { work: workCounter(ctx.limits, 'machineAuditParticles', { where: "the machine's interpenetration audit of its particles", product: 'particles, the colliders round them and their planes checked', ask: 'A larger audit.every, fewer particles, or audit.particles: false' }), stopped: null } : null;
    const regions = [...s.liquids.map(l => ({ ...l, type: 'liquid' })), ...s.sands.map(l => ({ ...l, type: 'sand' }))].map(r => ({ ...r, startName: r.start ?? r.name, state: 'waiting', measuresNow: {} }));
    // (a hull's or a cone's box, in its body's frame, made once: solvers/machine-drawn's boxOfPoints)
    const hullBox = sh => {
      if (sh.__box) return sh.__box;
      const pts = []; if (sh.hull) for (let i = 0; i < sh.hull.length; i += 3) pts.push([sh.hull[i], sh.hull[i + 1], sh.hull[i + 2]]);
      else if (sh.cone) { const [hh, r] = sh.cone, q = sh.quat ? qnorm(sh.quat) : sh.rotate ? qeuler(sh.rotate) : [0, 0, 0, 1], at = sh.at ?? [0, 0, 0]; pts.push(vadd(qrot(q, [0, hh, 0]), at)); for (let k = 0; k < 16; k++) pts.push(vadd(qrot(q, [r * Math.cos(k / 8 * Math.PI), -hh, r * Math.sin(k / 8 * Math.PI)]), at)); }
      const b = pts.length >= 4 ? boxOfPoints(pts) : null;
      Object.defineProperty(sh, '__box', { value: b, enumerable: false });
      return b;
    };
    let boxOfPoints = null;
    // (how many boxes a region may ever be given: every shape of its walls, near it or not; a frame's are those near it. At
    // most MACHINE_LIMITS.regionBodies: every particle and cell tries every box, every substep)
    const wallCapacity = r => [...new Set([...(r.walls ?? []), ...(r.autoWalls ?? [])])].reduce((a, name) => a + M.body(name).spec.shapes.length, 0);
    const regionBodies = (r, n) => { if (!(n <= MACHINE_LIMITS.regionBodies)) ctx.fail('over_limit', `The ${r.type} region '${r.name}' would be given ${n} boxes, more than the ${MACHINE_LIMITS.regionBodies} a region may have (MACHINE_LIMITS.regionBodies): every particle and cell tries every box, every substep.`, { hint: 'Fewer walls, walls of fewer pieces, a smaller region box, or contain: false (only the walls listed).' }); return n; };
    const wallBoxes = r => {
      const out = [];
      // (contain: every body whose bounds met the region's box when it started, as well as those it lists, each once; else the
      // walls listed, as they are listed)
      for (const name of s.contain ? [...new Set([...(r.walls ?? []), ...(r.autoWalls ?? [])])] : (r.walls ?? [])) {
        const e = M.body(name), bp = M.pose(name);
        e.spec.shapes.forEach((sh, si) => {
          // (contain: a breakable body's pieces, once broken off, are where they are, not where the body was)
          const pc = s.contain && e.pieces ? (e.pieces.find(x => x.idx?.includes(si)) ?? e.pieces[si]) : null, { p, q } = pc?.free ? { p: M.fromRapier(pc.rb.translation()), q: [pc.rb.rotation().x, pc.rb.rotation().y, pc.rb.rotation().z, pc.rb.rotation().w] } : bp;
          // (contain: a body's shapes that do not come within two cells of the region's box are left out: the region never sees
          // them, and a turned urn has hundreds)
          if (s.contain && r.autoWalls?.includes(name)) { const c0 = vadd(qrot(q, sh.hull || sh.mesh ? [0, 0, 0] : (sh.at ?? [0, 0, 0])), p), rr = reach({ ...sh, at: undefined }) + 2 * (r.dx ?? 0.006); if (c0[0] + rr < r.min[0] || c0[0] - rr > r.max[0] || c0[1] + rr < r.min[1] || c0[1] - rr > r.max[1] || c0[2] + rr < r.min[2] || c0[2] - rr > r.max[2]) return; }
          if ((sh.hull || sh.cone) && boxOfPoints) {
            const b = hullBox(sh); if (!b) return;
            const c = vadd(qrot(q, b.centre), p), rb = pc?.free ? pc.rb : e.rb, w = rb.angvel(), [vx, vy, vz] = M.fromRapier(rb.linvel()), [mx, my, mz] = M.fromRapier(rb.worldCom()), vel = [vx + w.y * (c[2] - mz) - w.z * (c[1] - my), vy + w.z * (c[0] - mx) - w.x * (c[2] - mz), vz + w.x * (c[1] - my) - w.y * (c[0] - mx)];
            out.push({ body: name, position: c, quaternion: qmul(q, b.quat), halfExtents: b.half, radius: 0, velocity: vel, angular: [w.x, w.y, w.z] });
            return;
          }
          // (a shape as the box the solvers take: wallShape)
          const box = wallShape(sh);
          if (!box) return;
          const { half, rad } = box;
          const lq = sh.quat ? qnorm(sh.quat) : sh.rotate ? qeuler(sh.rotate) : [0, 0, 0, 1];
          const c = vadd(qrot(q, sh.at ?? [0, 0, 0]), p), qq = qmul(q, lq), v = M.velAt(name, c), w = e.rb.angvel();
          out.push({ body: name, position: c, quaternion: qq, halfExtents: half, radius: rad, velocity: v, angular: [w.x, w.y, w.z] });
        });
      }
      return out;
    };
    const fillPoints = (r, spacing) => {
      const pts = [];
      let seed = 12345; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
      for (const f of r.fill ?? []) {
        // (a box with an axis it takes no step along makes nothing: not walked along the others)
        if (emptyFill(f.box, spacing)) continue;
        const { p, q } = M.pose(f.body), [lo, hi] = f.box;
        for (let x = lo[0] + spacing / 2; x < hi[0]; x += spacing) for (let y = lo[1] + spacing / 2; y < hi[1]; y += spacing) for (let z = lo[2] + spacing / 2; z < hi[2]; z += spacing) {
          const j = [x + (rnd() - 0.5) * spacing * 0.4, y + (rnd() - 0.5) * spacing * 0.4, z + (rnd() - 0.5) * spacing * 0.4];
          pts.push(vadd(qrot(q, j), p));
        }
      }
      return pts;
    };
    // (a box in a body's frame, or in the world's when it names no body)
    const frameOf = boxSpec => (boxSpec.body ? M.pose(boxSpec.body) : { p: [0, 0, 0], q: [0, 0, 0, 1] });
    const countIn = (P, stride, alive, boxSpec) => {
      const { p, q } = frameOf(boxSpec), qi = qinv(q), [lo, hi] = boxSpec.box; let n = 0;
      for (let i = 0; i < P.length / stride; i++) {
        if (!alive(P, i)) continue;
        const l = qrot(qi, [P[i * stride] - p[0], P[i * stride + 1] - p[1], P[i * stride + 2] - p[2]]);
        if (l[0] >= lo[0] && l[0] <= hi[0] && l[1] >= lo[1] && l[1] <= hi[1] && l[2] >= lo[2] && l[2] <= hi[2]) n++;
      }
      return n;
    };
    let gpu = null;
    const applyForces = (r, boxes, forces, source) => {
      const per = new Map();
      boxes.forEach((b, k) => {
        const f = forces[k]; if (!f) return;
        const e = M.body(b.body), com = M.fromRapier(e.rb.worldCom());
        let a = per.get(b.body); if (!a) per.set(b.body, a = { force: [0, 0, 0], torque: [0, 0, 0] });
        a.force = vadd(a.force, f.force); a.torque = vadd(a.torque, vadd(f.torque, vcross(vsub(b.position, com), f.force)));
      });
      for (const [body, L] of per) if (M.body(body).rb.isDynamic()) M.setLoad(body, L, source);
    };
    async function startRegion(r) {
      r.t0 = M.time; r.state = 'running';
      // (wakeOnRule: what the coupling's material meets, and what is attached to it, wakes as it starts)
      if (s.wakeOnRule) M.wakeAttached([...new Set([...(r.walls ?? []), ...(r.fill ?? []).map(f => f.body), ...(r.measures ?? []).map(m => m.body), ...(r.keep ?? []).map(k => k.body)].filter(n => n && M.bodies.some(e => e.name === n)))]);
      if (s.contain || s.collideAsDrawn) ({ boxOfPoints } = await import('../solvers/machine-drawn.js'));
      if (s.contain) {
        // (not a fixed body that lies wholly under the region's floor: the bench it stands on is its floor already)
        const floorY = r.type === 'sand' ? (r.floor ?? r.min[1]) : r.min[1], under = new Map();
        for (const k of M.near(r.min, r.max)) { const e = M.body(k.body), top = k.c[1] + k.r; under.set(k.body, (under.get(k.body) ?? true) && e.kind === 'fixed' && top <= floorY + 1e-4); }
        r.autoWalls = [...under.keys()].filter(name => !under.get(name) && !(r.walls ?? []).includes(name));
        if (r.autoWalls.length) M.log('contain', { region: r.name, bodies: r.autoWalls });
      }
      if (!s.couple) {
        M.log('standin', { region: r.name }); r.state = 'standin';
        // (a stand-in's measure: { measure: [name, value, over] } ramps that measure as if the region had made it)
        for (const a of r.standin ?? []) if (a.measure) (r.ramps ??= []).push(a.measure); else M.act(a, `standin:${r.name}`);
        return;
      }
      // (what the region will hold and do, counted before a GPU is asked for: its boxes a frame, at most
      // MACHINE_LIMITS.regionBodies, each past those counted before the run on the node's account; a sand region's substeps a
      // frame, from its cell size (the material's sound speed's CFL), at most MACHINE_LIMITS.sandSubsteps, and its cells' and
      // particles' substeps over the frames it has left, WORK_LIMITS.machineSand; a liquid's, at one substep a frame at least,
      // within WORK_LIMITS.machineLiquid. What its boxes cost, every cell and particle trying each, and the substeps a liquid
      // takes are counted frame by frame as it runs: stepRegion)
      const dx = r.dx ?? 0.006, boxes = wallBoxes(r), maxBodies = regionBodies(r, Math.max(1, boxes.length, s.contain ? wallCapacity(r) : 0));
      if (maxBodies > (counted.get(r.name) ?? 1)) mem.reserve((maxBodies - (counted.get(r.name) ?? 1)) * boxValues(r.type), `the ${r.type} region '${r.name}': ${maxBodies} boxes, ${maxBodies - (counted.get(r.name) ?? 1)} past those its walls list`);
      const pts = fillPoints(r, dx / 2);
      const left = Math.round(Math.min(r.seconds ?? Infinity, s.seconds - M.time) * fps);
      let dims, G, particles;
      ctx.log?.(`${r.type} '${r.name}': ${maxBodies} boxes at most, ${left} frames left`);
      if (r.type === 'liquid') {
        dims = [0, 1, 2].map(c => Math.max(4, Math.ceil((r.max[c] - r.min[c]) / dx))); particles = r.particles ?? Math.max(20000, pts.length * 2);
        // (its jets as they start, at the speed the head of each gives: what they emit in a frame within its particles, and
        // their first frame's work with the grid's least)
        const jets0 = jetFrame((r.jets ?? []).map(j => { const v = Math.sqrt(2 * s.gravity * Math.max(j.head?.height ?? 0.1, 0)); return { radius: j.radius ?? 0.003, v, on: v > 0.05 && (j.head?.volume === undefined || j.head.volume > 0) }; }), { dtf, k: 1, Vp: dx ** 3 / 8, np: particles });
        if (!(jets0.particles <= particles)) ctx.fail('over_limit', `The liquid region '${r.name}' would emit ${jets0.particles.toPrecision(3)} particles a frame from its jets, more than the ${particles} it may hold (its particles).`, { hint: 'A smaller jet radius or head, more particles, a coarser dx, or a higher fps.' });
        const least = liquidWork({ cells: dims[0] * dims[1] * dims[2], particles, frames: left, substeps: 1, iterations: r.iterations ?? 16 });
        least.units += jets0.units;
        plannedWork(ctx.limits, 'machineLiquid', liquidCount.total + least.units, { where: `${where}: its liquid region '${r.name}'`, product: `${least.product} at the least, after the ${liquidCount.total} its regions have taken`, ask: 'A coarser dx, a smaller region box, fewer particles or iterations, or a shorter seconds' });
      } else {
        G = [0, 1, 2].map(c => Math.ceil((r.max[c] - r.min[c]) / dx) + 6); particles = r.particles ?? Math.max(20000, pts.length + 1024);
        r.substeps = Math.ceil(2.5 * Math.sqrt(900 + 4 * 500 / 3) / dx / fps);
        if (!(r.substeps <= MACHINE_LIMITS.sandSubsteps)) ctx.fail('over_limit', `The sand region '${r.name}' would take ${r.substeps} substeps a frame at dx ${dx} and ${fps} fps, more than the ${MACHINE_LIMITS.sandSubsteps} it may (MACHINE_LIMITS.sandSubsteps).`, { hint: 'A coarser dx or a higher fps.' });
        const steps = mpmWork({ cells: G[0] * G[1] * G[2], particles, frames: left, substeps: r.substeps });
        plannedWork(ctx.limits, 'machineSand', sandCount.total + steps.units, { where: `${where}: its sand region '${r.name}'`, product: `${steps.product}${sandCount.total ? `, after the ${sandCount.total} its regions have taken` : ''}`, ask: 'A coarser dx, a smaller box, fewer particles, or a shorter seconds' });
        sandCount.add(steps.units);
      }
      r.cells = dims ? dims[0] * dims[1] * dims[2] : G[0] * G[1] * G[2]; r.np = particles; r.tests = r.cells + particles;
      if (!gpu) { const { getGpu } = await import('../host/gpu.js'); gpu = await getGpu(); }
      const renderer = gpu.renderer;
      if (r.type === 'liquid') {
        const { createLiquid } = await import('../solvers/liquid.js');
        // (contain: bodies put each particle back on the side it came from, so a thin wall or a shard holds the water)
        r.sim = createLiquid(renderer, { nx: dims[0], ny: dims[1], nz: dims[2], dx, origin: r.min, particles, maxBodies, iterations: r.iterations ?? 16, transfer: r.transfer ?? 'apic', ...(s.contain ? { sided: true } : {}) });
        if (pts.length) r.sim.setParticles(Float32Array.from(pts.flat()));
        r.vp = r.sim.Vp; r.count0 = pts.length;
        // jets from a vessel's tap: the speed its head of water gives (Torricelli, v = sqrt(2 g h)), falling as it drains
        r.jetState = (r.jets ?? []).map(j => { const d = vnorm(j.dir ?? [0, -1, 0]), h = j.head?.height ?? 0.1; return { spec: j, d, out: 0, handle: r.sim.addJet({ centre: j.at, radius: j.radius ?? 0.003, velocity: vscale(d, Math.sqrt(2 * s.gravity * h)) }) }; });
      } else {
        const { createMPM } = await import('../solvers/mpm.js'), { createMpmColliders } = await import('../solvers/mpm-bodies.js');
        const pm = (r.density ?? 1550) * dx ** 3 / 8, origin = r.min.map(v => v - 3 * dx);
        // (contain (edition 2), or a margin given: the walls as thin as they are. Given the cell size, plates under two and a half
        // cells thick are held at the grid and every grain is kept on its own side of every wall, `margin` off it (0.4 dx unless
        // the region says). Else the walls through the grid's nodes only, as Daedala 0.1 had them)
        const thin = s.contain || r.margin !== undefined;
        r.col = createMpmColliders({ maxBodies, particleMass: pm, floor: { y: r.floor ?? r.min[1], friction: r.floorFriction ?? 0.6 }, friction: r.friction ?? 0.45, ...(thin ? { dx } : {}), ...(r.margin !== undefined ? { margin: r.margin } : {}) });
        r.sim = createMPM(renderer, { particles, grid: G, dx, origin, floorY: r.floor ?? r.min[1], boundary: r.col.boundary, ...(r.col.collide ? { collide: r.col.collide } : {}), ghostWalls: true, ...(r.grainFriction !== undefined ? { friction: { sand: r.grainFriction } } : {}) });
        r.sim.setParticles(Float32Array.from(pts.flatMap(p => [p[0], p[1], p[2], 2, 0, 0, 0, 0])));
        r.pm = pm; r.count0 = pts.length;
      }
      if (out && r.cache !== false) {
        r.writer = createCacheWriter(confine(outRoot, join(out, r.type, r.name), { what: `The ${r.type} region's cache folder` }), { root: outRoot, kind: 'points', fps: r.cache?.fps ?? fps, box: [r.min, r.max], velocity: true, meta: { start: +M.time.toFixed(5), dx, type: r.type } });
        r.cacheEvery = Math.max(1, Math.round(fps / (r.cache?.fps ?? fps)));
      }
      r.frame = 0;
      M.log('region', { region: r.name, type: r.type, particles: r.count0 });
    }
    async function stepRegion(r) {
      const renderer = gpu.renderer, boxes = wallBoxes(r);
      // (every cell and particle tries every box, every substep: counted, WORK_LIMITS.machineRegionBodies; a liquid's substeps
      // are its own, counted as one)
      regionWork.add(r.tests * boxes.length * (r.type === 'sand' ? r.substeps : 1));
      if (r.type === 'liquid') {
        for (const j of r.jetState ?? []) {
          const H = j.spec.head ?? {}, h = (H.height ?? 0.1) - j.out / (H.area ?? 1e9), v = Math.sqrt(2 * s.gravity * Math.max(h, 0));
          j.handle.velocity = vscale(j.d, v); j.handle.on = v > 0.05 && (H.volume === undefined || j.out < H.volume);
          if (j.handle.on) j.out += Math.PI * (j.spec.radius ?? 0.003) ** 2 * v * dtf;
        }
        // (a liquid's frame, as many substeps as it takes (as many as step's 'auto' will take now), and what its jets emit in
        // it, within its particles: counted before it runs)
        const k = r.sim.substepsFor(dtf), jets = jetFrame((r.jetState ?? []).map(j => ({ radius: j.spec.radius ?? 0.003, v: Math.hypot(...j.handle.velocity), on: j.handle.on })), { dtf, k, Vp: r.sim.Vp, np: r.np });
        if (!(jets.particles <= r.np)) ctx.fail('over_limit', `The liquid region '${r.name}' would emit ${jets.particles.toPrecision(3)} particles in a frame from its jets, more than the ${r.np} it may hold (its particles).`, { hint: 'A smaller jet radius or head, more particles, a coarser dx, or a higher fps.' });
        liquidCount.add(liquidWork({ cells: r.cells, particles: r.np, frames: 1, substeps: k, iterations: r.iterations ?? 16 }).units + jets.units);
        if (boxes.length) r.sim.setBodies(boxes);
        r.sim.step(dtf, 'auto');
        if (boxes.length) applyForces(r, boxes, await r.sim.readBodyForces(), `liquid:${r.name}`);
      } else {
        r.col.setBodies(boxes); r.col.clear(renderer);
        r.sim.step(dtf, r.substeps);
        let F = await r.col.readForces(renderer, dtf);
        // (contain: the push the sand gives a body in a frame is at most four times the weight of all of it, so a body that
        // lands on a heap a frame late is not flung off it)
        if (s.contain) { const cap = 4 * r.count0 * r.pm * s.gravity; F = F.map(f => { const m = vlen(f.force); return m > cap ? { force: vscale(f.force, cap / m), torque: vscale(f.torque, cap / m) } : f; }); }
        applyForces(r, boxes, F, `sand:${r.name}`);
      }
      r.frame++;
      const wantPoints = (r.writer && r.frame % r.cacheEvery === 0) || ((r.measures?.length || r.keep?.length) && r.frame % 3 === 0);
      if (wantPoints) {
        // (the particles read back and gone through: counted, as the liquid op counts a read (LIQUID_READ a particle), once
        // for the count, once a keep box and a measure, once for the cache)
        const reads = 1 + (r.keep?.length ?? 0) + (r.measures?.length ?? 0) + (r.writer && r.frame % r.cacheEvery === 0 ? 1 : 0);
        (r.type === 'liquid' ? liquidCount : sandCount).add(LIQUID_READ * reads * r.np);
        let P, alive, stride = 4, V = null;
        if (r.type === 'liquid') { const rb = await r.sim.readback(); P = rb.pos; V = rb.vel; alive = (a, i) => a[i * 4 + 3] > 0.5; }
        else { P = new Float32Array(await renderer.getArrayBufferAsync(r.sim.pPos.value)); V = new Float32Array(await renderer.getArrayBufferAsync(r.sim.pVel.value)); alive = (a, i) => a[i * 4 + 3] > 0.5; }
        let count = 0; for (let i = 0; i < P.length / stride; i++) if (alive(P, i)) count++;
        // keep: where the material belongs (its vessels and the way between them); what is outside all of them has spilled
        if (r.keep?.length && count) {
          // (a box, or a round vessel: cyl { r: [at y0, at y1], y: [y0, y1] }, its axis the body's y)
          const K = r.keep.map(k => { const { p, q } = frameOf(k); return k.cyl ? { p, qi: qinv(q), cyl: k.cyl } : { p, qi: qinv(q), lo: k.box[0], hi: k.box[1] }; });
          const inK = (k, l) => {
            if (!k.cyl) return l[0] >= k.lo[0] && l[0] <= k.hi[0] && l[1] >= k.lo[1] && l[1] <= k.hi[1] && l[2] >= k.lo[2] && l[2] <= k.hi[2];
            const [y0, y1] = k.cyl.y, [r0, r1] = k.cyl.r; if (l[1] < y0 || l[1] > y1) return false;
            return Math.hypot(l[0], l[2]) <= r0 + (r1 - r0) * (l[1] - y0) / Math.max(y1 - y0, 1e-9);
          };
          let out = 0;
          for (let i = 0; i < P.length / stride; i++) {
            if (!alive(P, i)) continue;
            let inAny = false;
            for (const k of K) { if (inK(k, qrot(k.qi, [P[i * stride] - k.p[0], P[i * stride + 1] - k.p[1], P[i * stride + 2] - k.p[2]]))) { inAny = true; break; } }
            if (!inAny) out++;
          }
          const fr = out / count, o = (r.outside ??= { max: 0, final: 0, tMax: 0 });
          if (fr > o.max) { o.max = fr; o.tMax = M.time; } o.final = fr;
        }
        r.count = count;
        // (the audit: particles inside a body, deeper than they may be; every few checked frames)
        // (counted, particles, the colliders found round them and the planes of each measured: past
        // WORK_LIMITS.machineAuditParticles the particles' audit stops there, and says so)
        if (audit?.particles !== false && audit && !particleAudit.stopped && (r.audited = (r.audited ?? 0) + 1) % (audit.every ?? 3) === 0) try {
          const per = (r.inside ??= new Map()), tiny = { x: 1e-5, y: 1e-5, z: 1e-5 }, near = [];
          for (let i = 0; i < P.length / stride; i++) {
            if (!alive(P, i)) continue;
            particleAudit.work.add(1);
            // (the colliders whose bounds hold the particle, by Rapier's broad phase, taken in its order; counted, with what
            // measuring each will take, once the query is done (never thrown from inside it); then how deep it is, by the
            // shape's own distance function: Rapier's point queries go wrong for some small hulls)
            const pt = { x: P[i * stride], y: P[i * stride + 1], z: P[i * stride + 2] };
            near.length = 0;
            M.world.collidersWithAabbIntersectingAabb(M.scale === 1 ? pt : M.toRapier([pt.x, pt.y, pt.z]), M.scale === 1 ? tiny : M.toRapier([tiny.x, tiny.y, tiny.z]), col => { near.push(col); return true; });
            particleAudit.work.add(near.length);
            for (const col of near) {
              const own = M.ownerOf(col); if (!own?.sdf) continue;
              particleAudit.work.add(own.sdf.cost);
              const [cx, cy, cz] = M.fromRapier(col.translation()), q = col.rotation(), lp = qrot([-q.x, -q.y, -q.z, q.w], [pt.x - cx, pt.y - cy, pt.z - cz]), sd = own.sdf.d(lp);
              if (sd >= 0) continue;
              const d = -sd, name = own.body.name;
              const w = per.get(name) ?? { depth: 0, t: M.time, count: 0, over: 0 };
              w.count++; if (d > audit.limit) w.over++;
              if (d > w.depth) { w.depth = d; w.t = M.time; }
              per.set(name, w);
            }
          }
        } catch (e) { if (e?.code !== 'over_limit') throw e; particleAudit.stopped = e.message; }
        for (const m of r.measures ?? []) {
          const n = countIn(P, stride, alive, m), v = r.type === 'liquid' ? n * r.vp * 1000 : n * r.pm;
          // weigh: what the vessel holds pressing down on it (its weight at the box's middle), which a container's walls carry
          if (m.weigh) { const kg = r.type === 'liquid' ? n * r.vp * (r.density ?? 1000) : n * r.pm, at = M.toWorld(m.body, m.box[0].map((lo, c) => (lo + m.box[1][c]) / 2)); M.setLoad(m.body, kg > 0 ? { forceAt: [0, -kg * s.gravity, 0], at } : null, `weigh:${m.name}`); }
          r.measuresNow[m.name] = v; M.setMeasure(m.name, v);
          const acc = (r.mstats ??= {})[m.name] ??= { max: -Infinity, final: 0, tMax: 0, fraction: 0 };
          if (v > acc.max) { acc.max = v; acc.tMax = M.time; } acc.final = v; acc.fraction = count ? n / count : 0;
        }
        if (r.writer && r.frame % r.cacheEvery === 0) {
          const keep = []; for (let i = 0; i < P.length / 4; i++) if (alive(P, i)) keep.push(i);
          const pp = new Float32Array(keep.length * 3), vv = new Float32Array(keep.length * 3);
          keep.forEach((i, k) => { for (let c = 0; c < 3; c++) { pp[k * 3 + c] = P[i * 4 + c]; vv[k * 3 + c] = V ? V[i * 4 + c] : 0; } });
          r.writer.add({ P: pp, v: vv });
          r.alive = keep.length;
        }
      }
      if (r.seconds !== undefined && M.time >= r.t0 + r.seconds) stopRegion(r);
    }
    function stopRegion(r) {
      if (r.state !== 'running') return;
      r.state = 'stopped'; r.t1 = M.time;
      if (r.writer) { r.manifest = r.writer.close(); r.writer = null; }
      // (its push on its walls ends with it: those it listed and those contain gave it)
      for (const b of new Set([...(r.walls ?? []), ...(r.autoWalls ?? [])])) M.setLoad(b, null, `${r.type}:${r.name}`);
      // (what the vessels hold at the end stays in them: their weight is kept, at the middle of each measure's box)
      for (const m of r.measures ?? []) {
        if (m.weigh || !(r.measuresNow[m.name] > 0)) continue;
        const kg = r.type === 'liquid' ? r.measuresNow[m.name] / 1000 * (r.density ?? 1000) : r.measuresNow[m.name];
        M.setLoad(m.body, { forceAt: [0, -kg * s.gravity, 0], at: M.toWorld(m.body, m.box[0].map((lo, c) => (lo + m.box[1][c]) / 2)) }, `weigh:${m.name}`);
      }
      M.log('region-stop', { region: r.name });
    }

    // ---------------------------------------------------------------- the run, frame by frame
    const parts = M.parts;
    // (ropeContacts: each rope a chain of beads, its shape; else its ends and pulleys)
    const chains = RC ? RC.createRopeChains(M, {}) : null;
    const ropePts = M.ropes.map((r, k) => { const n = chains ? chains.chains[k].n : 2 + r.over.length; return { r, n, data: ropeData[k].length === frames * n * 3 ? ropeData[k] : mem.alloc(Float32Array, frames * n * 3, `rope '${r.name}''s points (${frames} frames)`), chain: chains?.chains[k] ?? null }; });
    const recordParts = i => parts.forEach((p, k) => { const { p: x, q } = p.pose(); tracks[k].set([x[0], x[1], x[2], q[0], q[1], q[2], q[3]], i * 7); });
    const record = f => {
      recordParts(f * sub);
      for (const c of cloths) c.frames.set(c.sim.P, f * c.n * 3);
      for (const rp of ropePts) {
        if (rp.chain) { rp.data.set(rp.chain.P, f * rp.n * 3); continue; }
        const pts = M.ropePoints(rp.r);
        if (pts) pts.forEach((p, k) => rp.data.set(p, (f * rp.n + k) * 3));
        else rp.data.copyWithin(f * rp.n * 3, (f - 1) * rp.n * 3, f * rp.n * 3);   // (cut: held where it was)
      }
    };
    // the chains' push on what they wrap or lie across
    const stepChains = () => {
      if (!chains) return;
      chains.step(dtf);
      for (const c of chains.chains) {
        for (const [body, L] of c.loads) if (M.body(body).rb.isDynamic()) M.setLoad(body, { forceAt: L.force, at: L.at }, `rope-contact:${c.name}`);
        for (const e of M.bodies) if (!c.loads.has(e.name) && e.rb.isDynamic()) M.setLoad(e.name, null, `rope-contact:${c.name}`);
      }
    };
    const t0 = Date.now();
    record(0);
    // (what the machine refuses as it runs, a rule naming a body it does not have or a limit reached, is reported as the
    // machine's own error, not as a crash)
    try {
    for (let f = 1; f < frames; f++) {
      stepCloths(M.time);
      for (const r of regions) if (r.state === 'running') await stepRegion(r); else if (r.state === 'standin') for (const [name, v, over] of r.ramps ?? []) M.setMeasure(name, v * Math.min(1, (M.time - r.t0) / over));
      for (let k = 0; k < every; k++) {
        M.step();
        if (sub > 1 && k + 1 < every && (k + 1) % (every / sub) === 0) recordParts((f - 1) * sub + (k + 1) / (every / sub));
        for (const r of regions) if (r.state === 'waiting' && M.couplings.has(r.startName)) await startRegion(r);
      }
      stepChains();
      M.frame();
      record(f);
      if (ctx.progress && f % 60 === 0) ctx.progress(f / frames);
    }
    } catch (e) { if (e?.name !== 'DaedalaError' && (e?.code === 'bad_machine' || e?.code === 'over_limit')) ctx.fail(e.code, `${e.message} (at ${+M.time.toFixed(4)} s)`, { hint: e.hint ?? 'See `daedala describe machine` and `daedala catalog solvers/machine`.' }); throw e; }
    for (const r of regions) stopRegion(r);
    const ms = Date.now() - t0;

    // ---------------------------------------------------------------- what it made
    const report = M.report();
    for (const r of regions) for (const [k, v] of Object.entries(r.mstats ?? {})) report.measures[k] = { min: 0, max: +v.max.toPrecision(6), final: +v.final.toPrecision(6), tMax: +v.tMax.toFixed(4), tMin: 0, fraction: +v.fraction.toFixed(5) };
    // (outside: the largest and last share of the material outside every `keep` box, -1 with none given)
    report.regions = Object.fromEntries(regions.map(r => [r.name, { type: r.type, state: r.state, start: r.t0 === undefined ? -1 : +r.t0.toFixed(4), stop: r.t1 === undefined ? -1 : +r.t1.toFixed(4), particles: r.count0 ?? 0, count: r.count ?? 0, frames: r.frame ?? 0,
      outsideMax: r.keep?.length ? +(r.outside?.max ?? 0).toFixed(5) : -1, outsideFinal: r.keep?.length ? +(r.outside?.final ?? 0).toFixed(5) : -1, outsideAt: r.keep?.length ? +(r.outside?.tMax ?? 0).toFixed(4) : -1 }]));
    report.cloths = Object.fromEntries(cloths.map(c => [c.name, { points: c.n, stretch: +c.sim.stretch().toFixed(4) }]));
    report.ms = ms;
    // (bodies at rest held up only by contacts Rapier predicted ahead, every one a gap: machine.js restingOnAir)
    {
      const p = M.world.integrationParameters.normalizedPredictionDistance * M.world.lengthUnit / (M.scale ?? 1);
      report.hovering = M.restingOnAir(1e-4).map(h => ({ ...h, at: +M.time.toFixed(4) }));
      report.prediction = +p.toPrecision(4);
      if (report.hovering.length) report.hoveringHint = `held off what they rest on by contacts predicted ${(p * 1000).toPrecision(3)} mm ahead (Rapier's 0.02 lengthUnit unless predictionDistance is given): set predictionDistance (m) under the gaps they sit in, as daedala check colliders --prediction <m> shows`;
    }
    // (parts that fell away: below the lowest point of every fixed body, or still falling at the end, each from when it was
    // free to fall as the run went (released by a rule, broken off its body, its last joint or rope to something fixed cut):
    // machine-audit.js fallen and fallFrom. The lowest point is of the bodies fixed throughout, less pieces that broke off)
    {
      const { fallen, fallFrom, lowestFixed } = await import('../solvers/machine-audit.js');
      const { from, anchors } = fallFrom({
        parts, bodies, events: M.events,
        joints: M.joints.map(j => ({ name: j.name, a: j.A.name, b: j.B?.name ?? null, kind: j.kind, axis: j.axis, limits: j.spec.limits ?? null, motor: !!j.spec.motor, friction: j.spec.friction ?? 0 })),
        ropes: M.ropes.map(r => ({ name: r.name, ends: [...r.ends.map(e => (e.kind === 'drum' || e.kind === 'body' ? e.body.name : null)), ...(r.over?.length ? [null] : [])] })),
      });
      const byName = new Map(M.bodies.map(e => [e.name, e]));
      const stay = bodies.filter(b => anchors.has(b.name)).map(b => {
        const e = byName.get(b.name), off = new Set();
        (e?.pieces ?? []).forEach((pc, i) => { if (pc.free) for (const si of pc.idx ?? [i]) off.add(si); });
        return off.size ? { ...b, shapes: (b.shapes ?? []).filter((_, si) => !off.has(si)) } : b;
      });
      const lowest = lowestFixed(stay);
      report.fell = fallen({ parts: parts.map((p, k) => ({ name: p.name, body: p.body, from: from[k], data: tracks[k] })), fps: fps * sub, lowest });
      report.lowestFixed = lowest === null ? null : +lowest.toFixed(5);
    }
    // ---- the interpenetration audit (audit): every part against every other, cloth and ropes against the parts, and the
    // particles found inside bodies during the run
    if (audit) {
      const t0a = Date.now(), { auditRun } = await import('../solvers/machine-audit.js');
      const pair = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`), joined = new Set();
      for (const j of s.joined ?? []) { const [a, b] = Array.isArray(j) ? j : [j.a, j.b]; joined.add(pair(a, b)); }
      for (const j of s.joints) if (j.b) joined.add(pair(j.a, j.b));
      for (const g2 of s.gears) joined.add(pair(g2.a, g2.b));
      for (const g2 of s.racks) joined.add(pair(g2.gear, g2.rack));
      const bodyOf = new Map(M.bodies.map(e => [e.name, e]));
      const auditParts = parts.map((p, k) => { const e = bodyOf.get(p.body), pc = p.piece >= 0 ? e.pieces?.[p.piece] : null, shapes = pc ? (pc.idx ? pc.idx.map(i => e.spec.shapes[i]) : [e.spec.shapes[p.piece]]) : e.spec.shapes; return { name: p.name, body: p.body, piece: p.piece, shapes, data: tracks[k] }; });
      const freeAt = new Map(M.events.filter(e => e.kind === 'break').map(e => [e.piece, e.t]));
      const A = auditRun(R, {
        limits: ctx.limits, mem, parts: auditParts, frames, fps, partFrames: trackFrames, partFps: fps * sub, joined, limit: audit.limit, impact: audit.impact, freeAt,
        cloths: cloths.map(c => ({ name: c.name, n: c.n, data: c.frames, exclude: new Set(c.pinBody.filter(Boolean)), radius: 0 })),
        ropes: ropePts.filter(rp => rp.chain).map(rp => ({ name: rp.r.name, n: rp.n, data: rp.data, exclude: rp.chain.exclude, radius: 0 })),
      });
      const particles = [];
      for (const r of regions) for (const [body, w] of r.inside ?? []) particles.push({ region: r.name, body, depth: +w.depth.toFixed(5), at: +w.t.toFixed(3), inside: w.count, deeper: w.over, fails: w.depth > audit.limit });
      particles.sort((a, b) => b.depth - a.depth);
      A.particles = particles.slice(0, 40);
      if (particles.some(x => x.fails)) { A.ok = 0; A.failing += particles.filter(x => x.fails).length; }
      // (an audit that stopped at its budget is not ok: it says where, and holds what it had found)
      if (particleAudit.stopped) { A.ok = 0; A.stopped = A.stopped ? `${A.stopped}; ${particleAudit.stopped}` : particleAudit.stopped; }
      A.joined = [...joined].sort();
      A.ms = Date.now() - t0a;
      ctx.log?.(`work: steps ${stepsCount.total}, contacts ${work.contacts.total}, pieces ${work.pieces.total}, region boxes ${regionWork.total}, liquid ${liquidCount.total}, sand ${sandCount.total}, audit ${A.work ?? '?'}, its particles ${particleAudit.work.total}; held ${held} values`);
      report.penetration = A;
      // (the audit is one of the scene's checks, `reports` below: past the limit it fails `daedala test`, but the run is
      // written either way)
    } else ctx.log?.(`work: steps ${stepsCount.total}, contacts ${work.contacts.total}, pieces ${work.pieces.total}, region boxes ${regionWork.total}, liquid ${liquidCount.total}, sand ${sandCount.total}; held ${held} values`);
    if (out) {
      // (made where opOutDir put it before the run, each missing folder in its real parent: a link come onto its path since,
      // the run's length later, is refused, never made through)
      makeFolder(out, { what: 'The machine output folder', code: 'bad_out' });
      // (the tracks as they are written: each part's pose 20 bytes a frame and each point 6, encoded, joined and compressed;
      // machine.json's copies of the hulls' points, rounded, and their text)
      mem.reserve(3 * (5 * trackFrames * parts.length + 1.5 * trackFrames * (clothCount + ropePts.reduce((t, rp) => t + rp.n, 0))) + 24 * hullTotal, 'the tracks and machine.json as they are written');
      // (at trackFps the cloth's and the ropes' frames are blended to the parts' rate: one rate for the whole file)
      const toSub = (data, n) => { if (sub === 1) return data; const out = mem.alloc(Float32Array, trackFrames * n * 3, `points blended to ${fps * sub} a second`), w = n * 3; for (let f = 0; f < frames; f++) { out.set(data.subarray(f * w, (f + 1) * w), f * sub * w); if (f + 1 < frames) for (let j = 1; j < sub; j++) { const a = j / sub, o = (f * sub + j) * w; for (let i = 0; i < w; i++) out[o + i] = data[f * w + i] * (1 - a) + data[(f + 1) * w + i] * a; } } return out; };
      const tm = writeTracks(confine(outRoot, join(out, 'tracks'), { what: 'The tracks folder' }), {
        fps: fps * sub, frames: trackFrames,
        parts: parts.map((p, k) => ({ name: p.name, body: p.body, piece: p.piece, data: tracks[k] })),
        points: [...cloths.map(c => ({ name: `cloth:${c.name}`, n: c.n, data: toSub(c.frames, c.n), cells: [c.nx, c.ny], tris: c.tris })), ...ropePts.map(rp => ({ name: `rope:${rp.r.name}`, n: rp.n, data: toSub(rp.data, rp.n) }))],
      }, { root: outRoot });
      const doc = {
        format: 'daedala-machine', version: 1, fps, frames, seconds: (frames - 1) / fps, rate: s.rate,
        // (a body's draw, for the page to draw it by, with collideAsDrawn given (edition 2's default, or the scene's own): at
        // edition 1 machine.json is as Daedala 0.1 wrote it. The surroundings' body, __surroundings, is marked so and gives
        // no draw: the page draws the room once, from `surroundings`)
        bodies: M.bodies.map(e => ({ name: e.name, kind: e.spec.kind ?? 'dynamic', material: e.mat, at: e.p0, quat: e.q0, mass: e.rb.mass(), ...(e.spec.surroundings ? { surroundings: true } : {}), ...(e.spec.look ? { look: e.spec.look } : {}), ...(e.spec.draw && s.collideAsDrawn !== undefined && !e.spec.surroundings ? { draw: e.spec.draw } : {}), shapes: e.spec.shapes.map(sh => { const { hull, mesh, massGroup, ...rest } = sh; return hull ? { ...rest, hull: Array.from(hull, v => +v.toFixed(5)) } : mesh ? { ...rest, mesh: true } : rest; }) })),
        ropes: M.ropes.map((r, k) => ({ name: r.name, over: r.over, ends: r.ends.map(e => (e.kind === 'drum' ? { drum: e.body.name, radius: e.radius, axis: e.axis, wrap: e.wrap } : e.kind === 'body' ? { body: e.body.name } : { world: e.p })), cut: r.alive ? -1 : r.cutAt, ...(ropePts[k].chain ? { beads: ropePts[k].n, radius: ropePts[k].chain.radius, cutBead: ropePts[k].chain.cut, ...(r.spec.look ? { look: r.spec.look } : {}) } : {}) })),
        ...(s.collideAsDrawn !== undefined ? { contacts: { collideAsDrawn: !!s.collideAsDrawn, clothContacts: !!s.clothContacts, ropeContacts: !!s.ropeContacts, contain: !!s.contain, ccd: s.ccd ?? 'listed' } } : {}),
        ...(s.surroundings.length ? { surroundings: s.surroundings } : {}),
        joints: M.joints.map(j => ({ name: j.name, kind: j.kind, a: j.A.name, b: j.B?.name ?? null, at: j.at, axis: j.axis })),
        stages: s.stages.map(st => ({ ...st, ...report.stages[st.name] })),
        regions: regions.map(r => ({ name: r.name, type: r.type, start: r.t0 ?? -1, stop: r.t1 ?? -1, dir: r.manifest ? `${r.type}/${r.name}` : null, dx: r.dx ?? 0.006, fill: r.fill, walls: r.walls, measures: r.measures ?? [], held: r.measuresNow })),
        cloths: cloths.map(c => ({ name: c.name, cells: [c.nx, c.ny], points: `cloth:${c.name}` })),
        fuses: report.fuses, hits: M.hits, events: M.events, report,
      };
      // (out is the real folder; whatever stands at machine.json, a link included, is replaced by the rename, not followed)
      writeFileExclusive(fileIn(out, 'machine.json', { what: 'machine.json', real: true }), JSON.stringify(doc), { real: true });
      ctx.output?.(join(out, 'machine.json')); ctx.output?.(join(out, 'tracks', 'tracks.json'));
      report.out = { dir: out, tracks: tm.stored, parts: tm.parts.length };
    }

    // the result: a point per part where it ended
    const P = mem.alloc(Float32Array, parts.length * 3, "the result's points"); parts.forEach((p, k) => P.set(tracks[k].subarray((trackFrames - 1) * 7, (trackFrames - 1) * 7 + 3), k * 3));
    const g = Geometry.fromPositions(P);
    g.points.set('name', 'str', 1, parts.map(p => p.name));
    g.detail.machine = report;
    M.free();
    return g;
  },
};

export default [machineOp];
