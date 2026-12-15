// route: a climbing route over a mountain with its anchors and fixed lines (src/solvers/route.js).
import { Geometry } from '../geo/geometry.js';
import { nodeMemory, plannedFits } from '../geo/limits.js';
import { makeGround, planRoute, climbKeys, packRoute, DEFAULTS, SECTIONS, ANCHOR_KINDS } from '../solvers/route.js';
import { ROPE_MODELS } from '../solvers/rope.js';
import * as SH from './shapes.js';

const ROLES = ['belay', 'protection', 'fixed', 'handline', 'marker'];
const LAYERS = ['surface', 'glacier', 'icefall', 'crevasse', 'bridge', 'schrund', 'serac', 'cornice', 'blocked', 'snowDepth', 'ledge', 'weakness'];
const num = (doc, min = 0) => ({ type: 'number', min, doc });
const withDefaults = settings => { for (const [k, v] of Object.entries(settings)) if (v.type === 'number' && v.default === undefined && typeof DEFAULTS[k] === 'number') v.default = DEFAULTS[k]; return settings; };

const route = {
  name: 'route', version: 1, category: 'grow',
  summary: 'A climbing route planned as a guidebook line goes, over a height field and what lies on it (rock, ice, firn, snow, glacier, crevasses and snowbridges, the bergschrund, seracs, a cornice): hiking sections, a glacier crossing round crevasses and over snowbridges, a line through an icefall, the bergschrund, pitches up a headwall along its weaknesses with belays at ledges, a ridge kept below its cornice, the summit; each section graded. Then the anchors a climber would need, by rule (belay stations, protection before hard or exposed moves, fixed lines and handlines, wands and cairns), and the fixed lines themselves for the rope op.',
  inputs: { min: 1, max: 1, doc: `A height field (layer height) with optional layers ${LAYERS.join(', ')} (names can be changed with the layers setting). surface: 0 rock, 1 ice, 2 firn, 3 snow, 4 glacier ice, 5 moraine.` },
  settings: withDefaults({
    start: { type: 'vec2', required: true, doc: 'Where the route starts (x, z).' },
    summit: { type: 'vec2', required: true, doc: 'The summit (x, z).' },
    via: { type: 'array', default: [], doc: 'Waypoints between, in order: [[x, z], ...] (the guidebook\'s line: the glacier\'s entry, the icefall\'s corridor, the bergschrund\'s plug, the foot of the headwall...).', check: v => { if (!v.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))) throw Object.assign(new Error('via must be [[x, z], ...]'), { code: 'setting_type' }); return v.map(p => p.slice()); } },
    output: { type: 'enum', values: ['route', 'anchors', 'lines'], default: 'route', doc: "route: one polyline per section; anchors: one point per anchor; lines: the fixed lines and handlines (polylines with pin at their anchors and a prim model for the rope op)." },
    layer: { type: 'string', default: 'height' },
    layers: { type: 'object', check: SH.shaped(SH.record(SH.str(128), 64)), default: {}, doc: `Layer names when they differ: { surface: 'ground', crevasse: 'crev', ... } (roles: ${LAYERS.join(', ')}).` },
    maxPitch: num('Most rope between belays (m).', 10), minPitch: num('Least, except at the top (m).', 5),
    pitchAngle: num('Snow and firn this steep (deg) are climbed in pitches.'), rockPitchAngle: num('Rock and ice this steep (deg) are pitches.'), snowAngle: num('Snow this steep (deg) is a snow slope.'),
    wandEvery: num('Metres between wands on the glacier.', 2), cairnEvery: num('Metres between cairns on the moraine path.', 2),
    crevasseMargin: num('Berth from open crevasses (m).'), seracMargin: num('Berth from serac walls (m).'), icefallReach: num('Glacier this near seracs is the icefall (m).'),
    exposedDrop: num('A move above this drop is exposed (m).'), bridgeMin: num('Snowbridges this strong (0..1) can be crossed.'), bridgeCost: num('Cost factor on a snowbridge.', 1),
    descentCost: num('Extra cost on climbing down steep ground: a move down ground steeper than 45 deg costs up to 1 + descentCost times as much (at 70 deg): the line traverses below a hump rather than over it and down its far side. 0: off.'),
    margin: num('How far the line may stray from the box round its waypoints (m).', 1), smooth: { type: 'int', default: DEFAULTS.smooth, min: 0, max: 100 }, step: num('Metres between samples.', 0.1),
    eyeHeight: num('Eye height for the guided climb (m).'), climbSeconds: { type: 'number', default: 240, min: 10, doc: 'Length of the guided climb (s), its holds included.' },
    climb: { type: 'object', check: SH.shaped(SH.obj({ bridge: SH.plain({ max: 4096 }), views: SH.listOf(SH.plain({ max: 4096 }), 256), panorama: SH.plain({ max: 4096 }) })), default: {}, doc: "Moments in the guided climb to take in (see climbKeys): { bridge: { at: [x, z], pace, look, down, card } (a snowbridge crossed slowly, a pause in its middle to look along the crevasse and down into it both ways), views: [{ look: [x, y, z], along: [x, z], away: [x, z], dist: [near, far], hold, title, caption, rows, note }] (a hold on the approach framed on a feature, with a card), panorama: { seconds, down, out, at: [x, z] (where to stand for it), floor (the height stood on there), toward: [x, z], radius, marks: [{ at: [x, y, z], title, text }], card } (a slow full turn at the top, a caption at each mark) }." },
  }),
  reads: ['the height field\'s layers'], writes: ['route: P, s, N, slope, exposure, surface; prim section, grade, ground', 'anchors: P, N, kind, role, s, pitch, station, fixed', 'lines: P, pin; prim kind, model, length', 'detail.route'],
  example: "g.route('line', mountain, { start: [0, -600], via: [[40, -200], [60, 120]], summit: [10, 480], output: 'route' })",
  pitfalls: ['Give waypoints at the features the line must take in order (the glacier\'s snowbridge, the bergschrund\'s plug, the foot of the headwall): between them the planner finds the line itself.', 'Without a surface layer, ground steeper than 40 degrees is taken as rock and the rest as snow.', 'A height field cannot overhang: a vertical headwall needs cells fine enough that its slope is resolved (a metre or less).'],
  cook(ctx, [terrain], s) {
    const F = [...terrain.fields.values()].find(f => f.kind === 'height' && f.layers.has(s.layer));
    if (!F) ctx.fail('missing_layer', `The input has no height field with a '${s.layer}' layer.`);
    const layers = {};
    for (const role of LAYERS) { const name = s.layers[role] ?? role; if (F.layers.has(name)) layers[role] = F.layer(name); else if (s.layers[role]) ctx.fail('missing_layer', `The height field has no layer '${name}' (for ${role}).`, { hint: `Layers: ${[...F.layers.keys()].join(', ')}` }); }
    // (the ground's grids, a few a cell of the field, made on the node's account: solvers/route.js makeGround)
    const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'route');
    const G = makeGround({ nx: F.dims[0], nz: F.dims[1], dx: F.dx, origin: [F.origin[0] + F.dx / 2, F.origin[2] + F.dx / 2], height: F.layer(s.layer), layers, mem });
    const o = { waypoints: [s.start, ...s.via, s.summit] };
    for (const k of Object.keys(DEFAULTS)) if (s[k] !== undefined) o[k] = s[k];
    // (its searches held to a work budget, and its line and samples, one every step metres of the way through every
    // waypoint, counted against the node's account before they are made: solvers/route.js planRoute)
    o.limits = ctx.limits; o.mem = mem;
    const plan = planRoute(G, o);
    if (!plan.ok) ctx.fail('no_route', `No way from waypoint ${plan.failedLeg} (${plan.from.join(', ')}) to the next (${plan.to.join(', ')}): open crevasses, seracs or the cornice close it off.`, { hint: 'Move the waypoint, give the crevasse a snowbridge (bridge layer), or widen margin.' });
    plan.step = o.step ?? DEFAULTS.step;
    const climb = climbKeys(plan, { ...s.climb, eyeHeight: s.eyeHeight ?? DEFAULTS.eyeHeight, duration: s.climbSeconds ?? 240, ground: G });
    const detail = packRoute(plan, climb);
    let g;
    // (what the output holds, from the plan's own counts, before it is made)
    const n = plan.samples.length, linePoints = plan.lines.reduce((t, L) => t + L.points.length, 0);
    let routePoints = 0; for (const sec of plan.sections) routePoints += Math.min(sec.to + 1, n - 1) - sec.from + 1;
    const planned = s.output === 'route' ? { points: routePoints, prims: plan.sections.length, vertices: routePoints, values: 10 * routePoints + 3 * plan.sections.length }
      : s.output === 'anchors' ? { points: plan.anchors.length, values: 12 * plan.anchors.length }
        : { points: linePoints, prims: plan.lines.length, vertices: linePoints, values: 4 * linePoints + 3 * plan.lines.length };
    plannedFits(ctx.limits, planned, `route (${s.output}: ${planned.points} points)`);
    if (s.output === 'route') {
      const P = [], polys = [], sA = [], N = [], sl = [], ex = [], su = [];
      for (const sec of plan.sections) {
        const poly = [];
        // sections share their end points so the line is unbroken
        for (let k = sec.from; k <= Math.min(sec.to + 1, plan.samples.length - 1); k++) { const sm = plan.samples[k]; poly.push(P.length / 3); P.push(...sm.p); sA.push(sm.s); N.push(...sm.N); sl.push(sm.slope); ex.push(sm.exposure); su.push(sm.surface); }
        polys.push(poly);
      }
      g = Geometry.fromPositions(Float32Array.from(P)); g.setPolys(polys, false);
      g.points.set('s', 'f32', 1, Float32Array.from(sA)); g.points.set('N', 'f32', 3, Float32Array.from(N)); g.points.set('slope', 'f32', 1, Float32Array.from(sl)); g.points.set('exposure', 'f32', 1, Float32Array.from(ex)); g.points.set('surface', 'f32', 1, Float32Array.from(su));
      g.prims.set('section', 'f32', 1, Float32Array.from(plan.sections.map(x => SECTIONS.indexOf(x.kind))));
      g.prims.set('grade', 'f32', 1, Float32Array.from(plan.sections.map(x => x.gradeIndex)));
      g.prims.set('ground', 'f32', 1, Float32Array.from(plan.sections.map(x => x.ground)));
    } else if (s.output === 'anchors') {
      const A = plan.anchors;
      g = Geometry.fromPositions(Float32Array.from(A.flatMap(a => a.at)));
      g.points.set('N', 'f32', 3, Float32Array.from(A.flatMap(a => a.normal)));
      g.points.set('kind', 'f32', 1, Float32Array.from(A.map(a => ANCHOR_KINDS.indexOf(a.kind))));
      g.points.set('role', 'f32', 1, Float32Array.from(A.map(a => ROLES.indexOf(a.role))));
      g.points.set('s', 'f32', 1, Float32Array.from(A.map(a => a.s)));
      g.points.set('pitch', 'f32', 1, Float32Array.from(A.map(a => a.pitch ?? -1)));
      g.points.set('station', 'f32', 1, Float32Array.from(A.map(a => a.station ?? -1)));
      g.points.set('fixed', 'f32', 1, Float32Array.from(A.map(a => (a.fixed ? 1 : 0))));
    } else {
      const P = [], pin = [], polys = [], models = Object.keys(ROPE_MODELS);
      for (const L of plan.lines) { const base = P.length / 3, poly = []; L.points.forEach((p, k) => { poly.push(base + k); P.push(...p); pin.push(L.pins.includes(k) ? 1 : 0); }); polys.push(poly); }
      g = Geometry.fromPositions(Float32Array.from(P)); g.setPolys(polys, false);
      g.points.set('pin', 'f32', 1, Float32Array.from(pin));
      g.prims.set('kind', 'f32', 1, Float32Array.from(plan.lines.map(L => (L.kind === 'handline' ? 1 : 0))));
      g.prims.set('model', 'f32', 1, Float32Array.from(plan.lines.map(L => models.indexOf(L.model))));
      g.prims.set('length', 'f32', 1, Float32Array.from(plan.lines.map(L => L.length)));
    }
    g.detail.route = detail;
    return g;
  },
};

export default [route];
