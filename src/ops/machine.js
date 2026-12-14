// machine: a chain-reaction machine (src/solvers/machine.js on Rapier) run from start to end, with the other solvers coupled
// to it frame by frame: cloth pinned to its bodies (sails, curtains, flags: their pull back on the bodies), liquid regions
// whose walls are its bodies (water poured from one vessel into another, its weight and push back on them: GPU), and sand
// regions likewise (the material point method with moving colliders: GPU). Records where every part was at every frame
// (daedala/tracks), every hit, rule, fuse and stage, the cloth's and the ropes' points, and the liquid's and sand's
// particles (daedala/cache), so a page can play the run back and scrub it; and reports every stage, in order, for checks.
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { getRapier } from '../host/physics.js';
import { triangulate } from '../geo/geometry.js';
import { createMachine, qrot, qmul, qinv, vsub, vadd, vcross, vlen, vnorm, vscale, vdot, qnorm, qeuler } from '../solvers/machine.js';
import { createCloth } from '../solvers/cloth.js';
import { writeTracks } from '../tracks/writer.js';
import { createCacheWriter, writeFileExclusive } from '../cache/writer.js';
import { opOutDir, isSafeSegment } from '../project/outdir.js';
import { fileIn } from '../project/confine.js';
import { confine } from '../project/confine.js';
import { Geometry } from '../geo/geometry.js';
import { fail } from '../errors.js';
import { GEO_LIMITS, plannedFits } from '../geo/limits.js';
import * as SH from './shapes.js';

const list = (name, doc) => ({ type: 'array', default: [], doc, check: (v, key, op, node) => { v.forEach((x, k) => { if (!x || typeof x !== 'object' || Array.isArray(x)) fail('setting_type', `${op.name} ${key}[${k}] (node '${node}') must be an object.`, { node, op: op.name }); }); return structuredClone(v); } });
const SHAPES = 'shapes: [{ box: [hx, hy, hz] | roundBox: [hx, hy, hz, r] | sphere: r | cylinder: [halfHeight, r] | capsule: [halfHeight, r] | cone: [halfHeight, r] | hull: [x, y, z, ...], at, rotate (degrees) | quat, material, density, name }]';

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
const SAND = SH.obj({ ...REGION, floor: SH.num(), friction: SH.num(0, 100), floorFriction: SH.num(0, 100),
  cache: SH.either(SH.oneOf(false), SH.obj({ fps: SH.num(1e-3, 1000) })) }, { required: ['min', 'max'] });
const regions = (doc, shape) => ({ type: 'array', default: [], doc, check: SH.shaped(SH.listOf(shape, 16)) });
// the cells of a region's grid (as startRegion makes it) and the points its fill boxes make at half a cell apart (at most)
const regionCells = (r, type) => { const dx = r.dx ?? 0.006; return [0, 1, 2].reduce((t, c) => t * (type === 'liquid' ? Math.max(4, Math.ceil((r.max[c] - r.min[c]) / dx)) : Math.ceil((r.max[c] - r.min[c]) / dx) + 6), 1); };
const fillCount = r => { const sp = (r.dx ?? 0.006) / 2; return (r.fill ?? []).reduce((t, f) => t + [0, 1, 2].reduce((m, c) => m * Math.max(0, Math.ceil((f.box[1][c] - f.box[0][c]) / sp)), 1), 0); };

const machineOp = {
  name: 'machine', version: 1, category: 'simulate',
  summary: 'A chain-reaction machine run from start to end on Rapier: bodies of simple shapes and named materials, hinges, sliders and springs, ropes over pulleys and onto drums, gears and racks, fuses a flame or a focused beam burns through, bellows, floating hulls, triggers and rules (when this, do that); cloth, liquid (GPU) and sand (GPU) coupled to its bodies frame by frame, both ways. Records every hit, rule and stage, writes tracks and caches for pages, and reports the stages in order for checks.',
  inputs: { min: 0, max: 2, doc: "Optional pieces for bodies that take them (a body's piecesFrom: 0: each piece of the input, by its prim attribute 'piece' (fracture's), becomes one of its hull shapes, at the start where it is), then optional scenery (polygons: a fixed triangle-mesh collider)." },
  settings: {
    seconds: { type: 'number', max: 3600, default: 10, min: 0, doc: 'How long to run (s).' },
    rate: { type: 'int', default: 600, min: 60, max: 20000, doc: 'Physics steps per second. Small fast things (a marble on a rail) want 600 or more.' },
    fps: { type: 'int', default: 60, min: 1, max: 1000, doc: 'Frames recorded per second (tracks, caches, couplings). Must divide rate.' },
    gravity: { type: 'number', default: 9.81 },
    iterations: { type: 'int', default: 8, min: 1, max: 64, doc: "Rapier's solver iterations a step." },
    materials: { type: 'object', check: SH.shaped(SH.record(SH.obj({ friction: SH.num(0, 100), restitution: SH.num(0, 10), rolling: SH.num(0, 100), density: SH.num(0, 1e6) }), 256)), default: {}, doc: 'Materials of your own, added to the built-in ones (steel, iron, brass, copper, oak, pine, birch, felt, cork, rubber, ceramic, terracotta, glass, wax, paper, leather, linen): { name: { friction, restitution, rolling, density } }.' },
    bodies: list('bodies', `[{ name, kind: 'dynamic' | 'fixed' | 'kinematic', at: [x, y, z], rotate: [x, y, z] (degrees, about the world's x then y then z) | quat, material, density, mass (kg), ccd, damping: [linear, angular], sleep, canSleep, velocity, angular, gravityScale, rolling (rolling resistance coefficient), radius (rolling radius), breakable (N: its shapes are glued pieces that break off past this), float: { water }, piecesFrom (an input: its pieces become hull shapes), ${SHAPES} }]`),
    joints: list('joints', "[{ name, kind: 'hinge' | 'slider' | 'ball' | 'weld' | 'spring', a, b (omit: the world), at: [x, y, z] (world, at the start), axis: [x, y, z], limits: [lo, hi] (degrees or m, from the start), motor: { speed, force } | { target, stiffness, damping }, friction (N m or N in the joint), rest, stiffness, damping, to (a spring's other end) }]"),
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
    sands: regions("[{ name, min, max, dx, start, seconds, fill: [{ body, box }], walls: [bodies], density (bulk kg/m^3, 1550), floor (y), friction (on the walls, 0.45), floorFriction (0.6), measures: [{ name, body, box }] (kg held, and the fraction of all the sand that is), keep: [{ body, box }] (where the sand belongs; outsideMax/outsideFinal as for liquids), cache: { fps }, particles, standin }]. At most 16 regions; a grid of at most 24 million cells; a fill as for liquids.", SAND),
    couple: { type: 'bool', default: true, doc: "Run the liquid and sand regions (GPU). false: their stand-ins instead (each region's standin actions when it starts: { load: { body, mass, over } }), for quick runs without a GPU." },
    out: { type: 'string', default: '', doc: 'A folder (relative to the scene file) to write the run into: tracks/ (every part, cloth and rope, daedala/tracks), machine.json (bodies, stages, hits, events, couplings), liquid/<name>/ and sand/<name>/ (daedala/cache). Written when the node cooks.' },
  },
  reads: ['pieces: P, prim piece', 'scenery: polygons'], writes: ['points: one per part, where it ended (name, body)', 'detail.machine', '(files in out)'],
  example: "g.machine('run', [], { seconds: 4, bodies: [{ name: 'ball', at: [0, 0.3, 0], shapes: [{ sphere: 0.01 }], material: 'steel', ccd: true }, { name: 'bench', kind: 'fixed', shapes: [{ box: [1, 0.02, 0.3] }] }], stages: [{ name: 'lands', when: { hit: ['ball', 'bench'] } }] })",
  pitfalls: [
    "Joints to the world need no b. A hinge's limits and angle are counted from the starting pose; a slider's two bodies must start turned alike.",
    'Ropes only pull. A rope wound on a drum: wrap 1 means turning the drum about +axis winds it on (the load lifts).',
    'Small fast bodies (a marble) want ccd: true and a rate of 600 or more, or they pass through thin rails.',
    'Liquid and sand walls must be at least two cells thick (dx) or they leak; draw them thinner in the page, outward.',
    'Stage conditions are checked every step: a stage needs a when and (to be ok) its done; window bounds the time it may start.',
  ],
  // the cloths' work, and a region's grid and its fill, from the settings alone: refused when the graph is built (before a
  // GPU is asked for)
  check(s, node) {
    const frames = Math.round(s.seconds * s.fps) + 1;
    const work = s.cloths.reduce((t, c) => { const [nx, ny] = c.cells ?? [12, 8]; return t + (nx + 1) * (ny + 1) * (c.substeps ?? 16) * (Math.round((c.settle ?? 1.5) * s.fps) + frames); }, 0);
    if (!(work <= CLOTH_MAX_WORK)) fail('setting_range', `machine (node '${node}'): its cloths would take ${work} point-substeps, settling and running, more than ${CLOTH_MAX_WORK}.`, { node, op: 'machine', hint: 'Coarser sheets (cells), fewer substeps, a shorter settle or run, or a lower fps.' });
    for (const [kind, type, most] of [['liquids', 'liquid', LIQUID_MAX_CELLS], ['sands', 'sand', SAND_MAX_CELLS]]) for (const [k, r] of s[kind].entries()) {
      const cells = regionCells(r, type), pts = fillCount(r), hint = 'A larger dx, or a smaller box or fill.';
      if (!(cells <= most)) fail('setting_range', `machine ${kind}[${k}] (node '${node}'): its grid would have ${cells} cells, more than ${most}.`, { node, op: 'machine', hint });
      if (!(pts <= GEO_LIMITS.builder)) fail('setting_range', `machine ${kind}[${k}] (node '${node}'): its fill would make about ${pts} particles, more than ${GEO_LIMITS.builder} (GEO_LIMITS.builder).`, { node, op: 'machine', hint });
    }
  },
  async cook(ctx, [piecesGeo, scenery], s) {
    if (s.rate % s.fps) ctx.fail('setting_range', `fps (${s.fps}) must divide rate (${s.rate}).`);
    // a liquid's or sand's name names its cache folder: one plain name, and no two the same
    const regionNames = new Set();
    for (const [kind, list] of [['liquids', s.liquids], ['sands', s.sands]]) for (const r of list) {
      if (!isSafeSegment(r?.name)) ctx.fail('setting_type', `${kind}: the name ${JSON.stringify(r?.name)} must be one plain name (letters, digits, '.', '_' or '-'; not '.' or '..'): it names the region's cache folder.`);
      if (regionNames.has(r.name)) ctx.fail('setting_range', `${kind}: two regions are named ${JSON.stringify(r.name)}.`);
      regionNames.add(r.name);
    }
    const R = await getRapier();
    // bodies whose shapes come from an input's pieces (fracture's prim attribute 'piece'): a hull a piece, in the body's frame
    const bodies = s.bodies.map(b => {
      if (b.piecesFrom === undefined) return b;
      const src = b.piecesFrom === 0 ? piecesGeo : b.piecesFrom === 1 ? scenery : null;
      if (!src?.primCount) ctx.fail('missing_input', `Body '${b.name}' takes its pieces from input ${b.piecesFrom}, which has no polygons.`);
      const pc = src.prims.has('piece') ? src.prims.data('piece') : null;
      const groups = new Map();
      for (let p = 0; p < src.primCount; p++) { const k = pc ? pc[p] : 0; let set = groups.get(k); if (!set) groups.set(k, set = new Set()); for (let v = src.primStart[p]; v < src.primStart[p + 1]; v++) set.add(src.vertPoint[v]); }
      const q0 = b.quat ? qnorm(b.quat) : qeuler(b.rotate ?? [0, 0, 0]), at = b.at ?? [0, 0, 0], qi = qinv(q0);
      const shapes = [...groups.entries()].sort((x, y) => x[0] - y[0]).map(([k, set]) => {
        const hull = []; for (const i of set) hull.push(...qrot(qi, vsub([src.P[i * 3], src.P[i * 3 + 1], src.P[i * 3 + 2]], at)));
        return { hull, material: b.material, name: `${b.name}.${k}` };
      });
      return { ...b, shapes: [...(b.shapes ?? []), ...shapes] };
    });
    if (scenery?.primCount && !s.bodies.some(b => b.piecesFrom === 1)) {
      const { tri } = triangulate(scenery), V = Array.from(scenery.P), I = Array.from(tri, v => scenery.vertPoint[v]);
      bodies.push({ name: '__scenery', kind: 'fixed', shapes: [{ mesh: { vertices: V, indices: I } }] });
    }
    const spec = { gravity: s.gravity, rate: s.rate, iterations: s.iterations, materials: s.materials, bodies, joints: s.joints, ropes: s.ropes, gears: s.gears, racks: s.racks, fuses: s.fuses, heat: s.heat, bellows: s.bellows, water: s.water, triggers: s.triggers, rules: s.rules, stages: s.stages, measures: s.measures, events: s.events,
      couplingMeasures: [...s.liquids, ...s.sands].flatMap(r => (r.measures ?? []).map(m => m.name)) };
    let M;
    try { M = createMachine(R, spec, { rate: s.rate }); } catch (e) { if (e.code === 'bad_machine') ctx.fail('bad_machine', e.message, { hint: e.hint ?? 'See `daedala describe machine` and `daedala catalog solvers/machine`.' }); throw e; }
    const fps = s.fps, every = s.rate / fps, frames = Math.round(s.seconds * fps) + 1, dtf = 1 / fps;
    // (what the run records every frame, each part's pose and each cloth's and rope's points, held to the node's limits
    // before any of it is allocated)
    const clothCount = s.cloths.reduce((t, c) => { const [nx, ny] = c.cells ?? [12, 8]; return t + (nx + 1) * (ny + 1); }, 0), ropeCount = M.ropes.reduce((t, r) => t + 2 + r.over.length, 0);
    try { plannedFits(ctx.limits, { values: frames * (7 * M.parts.length + 3 * (clothCount + ropeCount)) }, `machine (${frames} frames of ${M.parts.length} parts, ${clothCount} cloth and ${ropeCount} rope points)`); } catch (e) { M.free(); throw e; }
    // (the output folder inside the scene's project, links followed, and through MCP inside the server's root)
    const { root: outRoot, dir: out } = s.out ? opOutDir(ctx, s.out, 'The machine output folder') : { root: null, dir: null };

    // ---------------------------------------------------------------- cloth: made, pinned to bodies, stepped each frame
    const cloths = s.cloths.map(c => {
      const [w, h] = c.size ?? [0.3, 0.2], [nx, ny] = c.cells ?? [12, 8], q = c.quat ? qnorm(c.quat) : qeuler(c.rotate ?? [0, 0, 0]), at = c.at ?? [0, 0, 0];
      const P = new Float32Array((nx + 1) * (ny + 1) * 3), tris = [];
      // (pleats: the sheet made folded, its rest lengths taken from the folds, so it hangs gathered as a curtain does)
      const pl = c.pleats ?? null, fold = x => (pl ? pl.depth * Math.sin(2 * Math.PI * x / pl.width) : 0);
      for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) { const x = i / nx * w, p = vadd(qrot(q, [x, -j / ny * h, fold(x)]), at); P.set(p, (j * (nx + 1) + i) * 3); }
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const a = j * (nx + 1) + i, b = a + 1, d = a + nx + 1, e = d + 1; if ((i + j) % 2) tris.push(a, b, d, b, e, d); else tris.push(a, b, e, a, e, d); }
      const n = (nx + 1) * (ny + 1), pinned = new Uint8Array(n), pinBody = new Array(n).fill(null), pinLocal = new Array(n).fill(null);
      const pinTo = (i, body) => { const e = M.body(body); pinned[i] = 1; pinBody[i] = body; pinLocal[i] = M.toLocal(body, [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]); void e; };
      for (const p of c.pins ?? []) {
        if (p.edge) { const ev = p.every ?? 1; for (let k = 0; k <= (p.edge === 'top' || p.edge === 'bottom' ? nx : ny); k += ev) { const [i, j] = p.edge === 'top' ? [k, 0] : p.edge === 'bottom' ? [k, ny] : p.edge === 'left' ? [0, k] : [nx, k]; pinTo(j * (nx + 1) + i, p.body); } }
        else if (p.points) for (const [i, j] of p.points) pinTo(j * (nx + 1) + i, p.body);
        else if (p.near) for (let i = 0; i < n; i++) if (Math.hypot(P[i * 3] - p.near[0], P[i * 3 + 1] - p.near[1], P[i * 3 + 2] - p.near[2]) <= (p.radius ?? 0.01)) pinTo(i, p.body);
      }
      if (!pinned.some(x => x)) ctx.fail('bad_machine', `Cloth '${c.name}' has no pins: give pins: [{ edge: 'top', body }] or points.`);
      const sim = createCloth({ P, tris, density: c.density ?? 0.15, pinned, stretch: c.stretch ?? 0, bend: c.bend ?? 0.01, damping: c.damping ?? 0.4, drag: c.drag ?? 0.6, reactions: true, thickness: c.thickness ?? 0.004, boxes: c.obstacles ?? [] });
      const wind = c.wind;
      const windFn = Array.isArray(wind) ? () => wind : wind?.jet ? (x, y, z) => M.jetAt(wind.jet, x, y, z) : wind?.breeze ? (x, y, z, t) => { const g = 1 + (wind.gust ?? 0.3) * (Math.sin(t * 1.7 + x * 3) * 0.6 + Math.sin(t * 3.9 + z * 5.3) * 0.4); return wind.breeze.map(v => v * g); } : null;
      // (settled first, its pins held where they start: a sheet laid out flat would otherwise drop and jerk its pins)
      for (let k = 0, ns = Math.round((c.settle ?? 1.5) * fps); k < ns; k++) sim.step(dtf, c.substeps ?? 16, null, 0);
      for (let i = 0; i < sim.V.length; i++) sim.V[i] = 0;
      return { name: c.name, spec: c, nx, ny, n, tris, sim, pinBody, pinLocal, windFn, frames: new Float32Array(frames * n * 3), substeps: c.substeps ?? 16 };
    });
    const stepCloths = t => {
      for (const c of cloths) {
        for (let i = 0; i < c.n; i++) if (c.pinBody[i]) c.sim.setPin(i, M.toWorld(c.pinBody[i], c.pinLocal[i]));
        c.sim.step(dtf, c.substeps, c.windFn, t);
        if (!Number.isFinite(c.sim.P[0])) ctx.fail('sim_diverged', `Cloth '${c.name}' blew up.`, { hint: 'More substeps, a coarser sheet, or less wind.' });
        // its pull on each body: the pinned points' reactions, as a force and a moment about the body's centre of mass
        const per = new Map();
        for (let i = 0; i < c.n; i++) {
          if (!c.pinBody[i]) continue;
          const F = [c.sim.reactions[i * 3], c.sim.reactions[i * 3 + 1], c.sim.reactions[i * 3 + 2]], p = [c.sim.P[i * 3], c.sim.P[i * 3 + 1], c.sim.P[i * 3 + 2]];
          let a = per.get(c.pinBody[i]); if (!a) per.set(c.pinBody[i], a = { force: [0, 0, 0], torque: [0, 0, 0] });
          const com = (() => { const w = M.body(c.pinBody[i]).rb.worldCom(); return [w.x, w.y, w.z]; })();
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
    const regions = [...s.liquids.map(l => ({ ...l, type: 'liquid' })), ...s.sands.map(l => ({ ...l, type: 'sand' }))].map(r => ({ ...r, startName: r.start ?? r.name, state: 'waiting', measuresNow: {} }));
    const wallBoxes = r => {
      const out = [];
      for (const name of r.walls ?? []) {
        const e = M.body(name), { p, q } = M.pose(name);
        e.spec.shapes.forEach(sh => {
          // (boxes as they are; a cylinder (a cup's floor, a disc) as the rounded box that fits it: flat sides at its radius,
          // rounded by the lesser of its half-height and radius; a capsule as a rounded box too)
          let half = sh.box ?? (sh.roundBox ? sh.roundBox.slice(0, 3) : sh.sphere !== undefined ? [0, 0, 0] : null), rad = sh.roundBox ? sh.roundBox[3] : sh.sphere ?? 0;
          if (sh.cylinder) { const [hh, r] = sh.cylinder, q = Math.min(hh, r); half = [r - q, hh - q, r - q]; rad = q; }
          if (sh.capsule) { const [hh, r] = sh.capsule; half = [0, hh, 0]; rad = r; }
          if (!half) return;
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
        const e = M.body(b.body), w = e.rb.worldCom(), com = [w.x, w.y, w.z];
        let a = per.get(b.body); if (!a) per.set(b.body, a = { force: [0, 0, 0], torque: [0, 0, 0] });
        a.force = vadd(a.force, f.force); a.torque = vadd(a.torque, vadd(f.torque, vcross(vsub(b.position, com), f.force)));
      });
      for (const [body, L] of per) if (M.body(body).rb.isDynamic()) M.setLoad(body, L, source);
    };
    async function startRegion(r) {
      r.t0 = M.time; r.state = 'running';
      if (!s.couple) {
        M.log('standin', { region: r.name }); r.state = 'standin';
        // (a stand-in's measure: { measure: [name, value, over] } ramps that measure as if the region had made it)
        for (const a of r.standin ?? []) if (a.measure) (r.ramps ??= []).push(a.measure); else M.act(a, `standin:${r.name}`);
        return;
      }
      if (!gpu) { const { getGpu } = await import('../host/gpu.js'); gpu = await getGpu(); }
      const renderer = gpu.renderer, dx = r.dx ?? 0.006;
      if (r.type === 'liquid') {
        const { createLiquid } = await import('../solvers/liquid.js');
        const dims = [0, 1, 2].map(c => Math.max(4, Math.ceil((r.max[c] - r.min[c]) / dx)));
        const boxes = wallBoxes(r), pts = fillPoints(r, dx / 2);
        r.sim = createLiquid(renderer, { nx: dims[0], ny: dims[1], nz: dims[2], dx, origin: r.min, particles: r.particles ?? Math.max(20000, pts.length * 2), maxBodies: Math.max(1, boxes.length), iterations: r.iterations ?? 16, transfer: r.transfer ?? 'apic' });
        if (pts.length) r.sim.setParticles(Float32Array.from(pts.flat()));
        r.vp = r.sim.Vp; r.count0 = pts.length;
        // jets from a vessel's tap: the speed its head of water gives (Torricelli, v = sqrt(2 g h)), falling as it drains
        r.jetState = (r.jets ?? []).map(j => { const d = vnorm(j.dir ?? [0, -1, 0]), h = j.head?.height ?? 0.1; return { spec: j, d, out: 0, handle: r.sim.addJet({ centre: j.at, radius: j.radius ?? 0.003, velocity: vscale(d, Math.sqrt(2 * s.gravity * h)) }) }; });
      } else {
        const { createMPM } = await import('../solvers/mpm.js'), { createMpmColliders } = await import('../solvers/mpm-bodies.js');
        const pm = (r.density ?? 1550) * dx ** 3 / 8, G = [0, 1, 2].map(c => Math.ceil((r.max[c] - r.min[c]) / dx) + 6), origin = r.min.map(v => v - 3 * dx);
        const boxes = wallBoxes(r), pts = fillPoints(r, dx / 2);
        r.col = createMpmColliders({ maxBodies: Math.max(1, boxes.length), particleMass: pm, floor: { y: r.floor ?? r.min[1], friction: r.floorFriction ?? 0.6 }, friction: r.friction ?? 0.45 });
        r.sim = createMPM(renderer, { particles: r.particles ?? Math.max(20000, pts.length + 1024), grid: G, dx, origin, floorY: r.floor ?? r.min[1], boundary: r.col.boundary, ghostWalls: true });
        r.sim.setParticles(Float32Array.from(pts.flatMap(p => [p[0], p[1], p[2], 2, 0, 0, 0, 0])));
        r.pm = pm; r.count0 = pts.length;
        r.substeps = Math.ceil(2.5 * Math.sqrt(900 + 4 * 500 / 3) / dx / fps);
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
      if (r.type === 'liquid') {
        for (const j of r.jetState ?? []) {
          const H = j.spec.head ?? {}, h = (H.height ?? 0.1) - j.out / (H.area ?? 1e9), v = Math.sqrt(2 * s.gravity * Math.max(h, 0));
          j.handle.velocity = vscale(j.d, v); j.handle.on = v > 0.05 && (H.volume === undefined || j.out < H.volume);
          if (j.handle.on) j.out += Math.PI * (j.spec.radius ?? 0.003) ** 2 * v * dtf;
        }
        if (boxes.length) r.sim.setBodies(boxes);
        r.sim.step(dtf, 'auto');
        if (boxes.length) applyForces(r, boxes, await r.sim.readBodyForces(), `liquid:${r.name}`);
      } else {
        r.col.setBodies(boxes); r.col.clear(renderer);
        r.sim.step(dtf, r.substeps);
        applyForces(r, boxes, await r.col.readForces(renderer, dtf), `sand:${r.name}`);
      }
      r.frame++;
      const wantPoints = (r.writer && r.frame % r.cacheEvery === 0) || ((r.measures?.length || r.keep?.length) && r.frame % 3 === 0);
      if (wantPoints) {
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
      for (const b of r.walls ?? []) M.setLoad(b, null, `${r.type}:${r.name}`);
      // (what the vessels hold at the end stays in them: their weight is kept, at the middle of each measure's box)
      for (const m of r.measures ?? []) {
        if (m.weigh || !(r.measuresNow[m.name] > 0)) continue;
        const kg = r.type === 'liquid' ? r.measuresNow[m.name] / 1000 * (r.density ?? 1000) : r.measuresNow[m.name];
        M.setLoad(m.body, { forceAt: [0, -kg * s.gravity, 0], at: M.toWorld(m.body, m.box[0].map((lo, c) => (lo + m.box[1][c]) / 2)) }, `weigh:${m.name}`);
      }
      M.log('region-stop', { region: r.name });
    }

    // ---------------------------------------------------------------- the run, frame by frame
    const parts = M.parts, tracks = parts.map(() => new Float32Array(frames * 7));
    const ropePts = M.ropes.map(r => ({ r, n: 2 + r.over.length, data: new Float32Array(frames * (2 + r.over.length) * 3) }));
    const record = f => {
      parts.forEach((p, k) => { const { p: x, q } = p.pose(); tracks[k].set([x[0], x[1], x[2], q[0], q[1], q[2], q[3]], f * 7); });
      for (const c of cloths) c.frames.set(c.sim.P, f * c.n * 3);
      for (const rp of ropePts) {
        const pts = M.ropePoints(rp.r);
        if (pts) pts.forEach((p, k) => rp.data.set(p, (f * rp.n + k) * 3));
        else rp.data.copyWithin(f * rp.n * 3, (f - 1) * rp.n * 3, f * rp.n * 3);   // (cut: held where it was)
      }
    };
    const t0 = Date.now();
    record(0);
    for (let f = 1; f < frames; f++) {
      stepCloths(M.time);
      for (const r of regions) if (r.state === 'running') await stepRegion(r); else if (r.state === 'standin') for (const [name, v, over] of r.ramps ?? []) M.setMeasure(name, v * Math.min(1, (M.time - r.t0) / over));
      for (let k = 0; k < every; k++) {
        M.step();
        for (const r of regions) if (r.state === 'waiting' && M.couplings.has(r.startName)) await startRegion(r);
      }
      record(f);
      if (ctx.progress && f % 60 === 0) ctx.progress(f / frames);
    }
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
    if (out) {
      mkdirSync(out, { recursive: true });
      const tm = writeTracks(confine(outRoot, join(out, 'tracks'), { what: 'The tracks folder' }), {
        fps, frames,
        parts: parts.map((p, k) => ({ name: p.name, body: p.body, piece: p.piece, data: tracks[k] })),
        points: [...cloths.map(c => ({ name: `cloth:${c.name}`, n: c.n, data: c.frames, cells: [c.nx, c.ny], tris: c.tris })), ...ropePts.map(rp => ({ name: `rope:${rp.r.name}`, n: rp.n, data: rp.data }))],
      }, { root: outRoot });
      const doc = {
        format: 'daedala-machine', version: 1, fps, frames, seconds: (frames - 1) / fps, rate: s.rate,
        bodies: M.bodies.map(e => ({ name: e.name, kind: e.spec.kind ?? 'dynamic', material: e.mat, at: e.p0, quat: e.q0, mass: e.rb.mass(), ...(e.spec.look ? { look: e.spec.look } : {}), shapes: e.spec.shapes.map(sh => { const { hull, mesh, ...rest } = sh; return hull ? { ...rest, hull: Array.from(hull, v => +v.toFixed(5)) } : mesh ? { ...rest, mesh: true } : rest; }) })),
        ropes: M.ropes.map(r => ({ name: r.name, over: r.over, ends: r.ends.map(e => (e.kind === 'drum' ? { drum: e.body.name, radius: e.radius, axis: e.axis, wrap: e.wrap } : e.kind === 'body' ? { body: e.body.name } : { world: e.p })), cut: r.alive ? -1 : r.cutAt })),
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
    const P = new Float32Array(parts.length * 3); parts.forEach((p, k) => P.set(tracks[k].subarray((frames - 1) * 7, (frames - 1) * 7 + 3), k * 3));
    const g = Geometry.fromPositions(P);
    g.points.set('name', 'str', 1, parts.map(p => p.name));
    g.detail.machine = report;
    M.free();
    return g;
  },
};

export default [machineOp];
