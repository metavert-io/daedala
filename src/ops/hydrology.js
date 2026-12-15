// hydrology: depressions filled to their spill level, flow routed to the sea, discharge, rivers as curves with width and
// depth from their flow, lakes as outlines (src/solvers/hydrology.js).
import { pickField } from './fields.js';
import { Geometry } from '../geo/geometry.js';
import { priorityFlood, routeFlow, findLakes, strahler, traceRivers, hydraulicGeometry } from '../solvers/hydrology.js';
import { channelStats } from './streampower.js';
import { plannedFits } from '../geo/limits.js';
import * as SH from './shapes.js';

const YEAR = 3.15576e7;

// src/solvers/hydrology.js hydrology(), step by step, with the rivers counted before they are traced: each reach of the
// channel cells (from a source or a confluence down to the next confluence or the mouth) has its cells and the confluence
// it ends at, and each round of smoothing doubles its points, so they are at most 2^smooth x (channel cells + reaches). They
// are held to the node's limits with the lakes' outlines, and the tracing's plain arrays to its memory, before any is made.
function hydrology(ctx, o) {
  const { nx, nz, dx } = o, N = nx * nz, origin = o.origin ?? [0, 0], sea = o.seaLevel ?? 0, height = o.height, edges = o.edges ?? true;
  const isSea = i => height[i] < sea;
  const isEdge = i => { const x = i % nx, z = (i - x) / nx; return x === 0 || z === 0 || x === nx - 1 || z === nz - 1; };
  const outlet = i => isSea(i) || (edges && isEdge(i));
  const pf = priorityFlood({ nx, nz, height, outlet, eps: o.eps ?? 1e-4 });
  const runoff = o.runoff ?? 0.5, rainAt = typeof o.rain === 'number' || o.rain == null ? () => (o.rain ?? 1000) : i => o.rain[i];
  const weight = ctx.alloc(Float32Array, N, 'the runoff'); for (let i = 0; i < N; i++) weight[i] = rainAt(i) / 1000 * runoff;   // m/yr of runoff
  const rf = routeFlow({ nx, nz, dx, route: pf.route, order: pf.order, outlet, weight });
  const discharge = ctx.alloc(Float32Array, N, 'the discharge'); for (let i = 0; i < N; i++) discharge[i] = rf.area[i] / YEAR;
  // rivers from beyond the grid: their flow added down their path
  for (const f of o.inflows ?? []) { let c = f.cell, guard = 0; while (c >= 0 && guard++ < N) { discharge[c] += f.Q; c = rf.receiver[c]; } }
  const { lakes, label } = findLakes({ nx, nz, dx, origin, height, filled: pf.filled, sea: isSea, minDepth: o.minLakeDepth ?? 0.25, receiver: rf.receiver });
  const minQ = o.minQ ?? 0.5;
  const channel = i => discharge[i] >= minQ && !isSea(i) && label[i] < 0;
  const so = strahler({ order: pf.order, receiver: rf.receiver, channel });
  const mouthKind = (c, r) => (r < 0 ? 'edge' : isSea(r) ? 'sea' : label[r] >= 0 ? 'lake' : 'edge');
  // (the reaches start where traceRivers starts them: at a channel cell into which not exactly one channel cell drains)
  const donors = ctx.alloc(Uint8Array, N, "the channel cells' donors");
  for (let i = 0; i < N; i++) if (channel(i) && rf.receiver[i] >= 0 && channel(rf.receiver[i])) donors[rf.receiver[i]]++;
  let cells = 0, reaches = 0; for (let i = 0; i < N; i++) if (channel(i)) { cells++; if (donors[i] !== 1) reaches++; }
  const smooth = o.smooth ?? 2, river = 2 ** smooth * (cells + reaches);
  let ring = 0; for (const l of lakes) ring += l.ring.length;
  plannedFits(ctx.limits, { points: river + ring, prims: reaches + lakes.length, vertices: river + ring, values: 6 * (river + ring) + 6 * (reaches + lakes.length) }, `hydrology (${reaches} river reaches over ${cells} channel cells, smoothed ${smooth} times, and ${lakes.length} lakes)`);
  // (each point: three numbers in an array of its own, its flow, the round of smoothing before it, its width and depth; then
  // in the result's plain arrays: four elements and three numbers more)
  for (const [v, what] of [[N, "where the reaches start"], [16 * river, "rivers' points"], [8 * river, "rivers' points (the round before)"], [4 * river, "rivers' widths and depths"], [14 * (river + ring), "result's points (plain arrays)"]]) ctx.reserve(v, `the ${what}`);
  const rivers = traceRivers({ nx, nz, dx, origin, route: pf.route, receiver: rf.receiver, discharge, order: so, channel, mouthKind, smooth });
  const bf = o.bankfull ?? 4;
  for (const r of rivers) { r.width = r.Q.map(q => hydraulicGeometry(q, bf).width); r.depth = r.Q.map(q => hydraulicGeometry(q, bf).depth); }
  return { ...pf, receiver: rf.receiver, area: rf.area, discharge, strahler: so, lakes, lakeLabel: label, rivers, isSea, outlet };
}

const hydrologyOp = {
  name: 'hydrology', version: 1, category: 'fields',
  summary: "Hydrology of a height field: depressions filled to their spill level (priority-flood), flow routed to the sea or the edges, discharge from rain, rivers traced as curves (Strahler order, bankfull width and depth from the flow: Leopold's hydraulic geometry) and lakes as outlines with their level. Writes the layers filled, lake (depth), discharge (m^3/s) and strahler; outputs the rivers (open polylines) and lakes (closed polygons).",
  inputs: { min: 1, max: 1, doc: "A height field with a 'height' layer (m), and a rain layer (mm/yr) if rainLayer names one." },
  settings: {
    field: { type: 'string', default: '', doc: 'Which field (default: the only one).' },
    seaLevel: { type: 'number', default: -1e9, doc: 'Cells below this are sea (outlets). Default: no sea.' },
    edges: { type: 'bool', default: true, doc: "Water leaves at the grid's edges too." },
    rain: { type: 'number', default: 1000, min: 0, doc: 'Rain, mm/yr, where there is no rainLayer.' },
    rainLayer: { type: 'string', default: '', doc: 'Layer of rain in mm/yr.' },
    runoff: { type: 'number', default: 0.5, min: 0, max: 1, doc: 'Share of the rain that runs off (the rest evaporates or is used by plants).' },
    minQ: { type: 'number', default: 0.5, min: 0, doc: 'Mean flow (m^3/s) from which a stream counts as a river.' },
    minLakeDepth: { type: 'number', default: 0.25, min: 0, doc: 'Cells filled deeper than this (m) are lake.' },
    bankfull: { type: 'number', default: 4, min: 1, doc: 'Bankfull flow as a multiple of the mean (sets width and depth).' },
    inflows: { type: 'array', check: SH.shaped(SH.listOf(SH.obj({ at: SH.vec(2), Q: SH.num(0, 1e9) }, { required: ['at'] }), 4096)), default: [], doc: 'Rivers entering from beyond the grid: [{ at: [x, z], Q (m^3/s) }].' },
    smooth: { type: 'int', default: 2, min: 0, max: 6, doc: 'Rounds of Chaikin smoothing of the river curves.' },
  },
  reads: ['field: height, rainLayer?'], writes: ['field: filled, lake, discharge, strahler', 'prims: rivers (open, attribs order, reach, to), lakes (closed, attribs level, area, maxDepth); points: Q, width, depth', 'detail.hydrology'],
  example: "g.hydrology('water', land, { seaLevel: 0, rainLayer: 'rain', minQ: 0.5 })",
  pitfalls: ['Lakes are where the plain fill stands above the ground: their level is exactly their spill point\'s height.', 'River points sit at cell centres, smoothed; their y is the water surface (never rising downstream).'],
  cook(ctx, [src], s) {
    const g0 = src.clone();
    const [, f] = pickField(ctx, g0, s.field);
    if (!f.layers.has('height')) ctx.fail('missing_layer', "hydrology needs the field's 'height' layer.");
    const [nx, nz] = f.dims, dx = f.dx, origin = [f.origin[0], f.origin[2]];
    const cellAt = ([x, z]) => Math.min(nz - 1, Math.max(0, Math.floor((z - origin[1]) / dx))) * nx + Math.min(nx - 1, Math.max(0, Math.floor((x - origin[0]) / dx)));
    // what the field comes out with (the layers it has and the four hydrology adds) and what the cook holds while it works out
    // the routing, the lakes and the channels (src/solvers/hydrology.js: the fill twice (Float64 and Float32), the order,
    // the parents, the seen flags and a heap of every cell (Float64 keys and sequence numbers, Int32 values); the receivers
    // and the drainage area (Float64); the lake labels and their cells (plain); the Strahler orders and their working bytes;
    // the channels' statistics as streampower counts them), before any is made
    const N = nx * nz, adds = ['filled', 'lake', 'discharge', 'strahler'].filter(k => !f.layers.has(k)).length;
    plannedFits(ctx.limits, { values: (f.layers.size + adds) * N }, `hydrology (${f.layers.size + adds} layers of ${nx} x ${nz} cells)`);
    for (const [v, what] of [[2 * N, 'routing surface'], [N, 'filled surface'], [N, 'order'], [N, 'parents'], [N / 4, 'seen flags'], [2 * N, "heap's keys"], [N, "heap's cells"], [2 * N, "heap's sequence"],
      [N, 'receivers'], [2 * N, 'drainage area'], [N, 'lake labels'], [2 * N, "lakes' cells (plain)"], [3 * N / 4, 'Strahler orders'],
      [N / 4, "receivers' directions"], [N, "channels' drainage area"], [N, "channels' receivers"], [N, "channels' donors"], [2 * N, "channels' longest paths"], [2 * N, "channels' queue (plain)"], [6 * N, 'slope-area pairs (plain)'], [6 * N, 'length-area pairs (plain)']]) ctx.reserve(v, `hydrology's ${what} (${nx} x ${nz} cells)`);
    const h = hydrology(ctx, { nx, nz, dx, origin, height: f.layer('height'), seaLevel: s.seaLevel, rain: s.rainLayer ? f.layer(s.rainLayer) : s.rain, runoff: s.runoff, edges: s.edges, minQ: s.minQ, minLakeDepth: s.minLakeDepth, bankfull: s.bankfull, smooth: s.smooth, inflows: s.inflows.map(q => ({ cell: cellAt(q.at), Q: q.Q })) });
    const lake = ctx.alloc(Float32Array, N, "hydrology's lake layer"); for (const l of h.lakes) for (const c of l.cells) lake[c] = l.level - f.layer('height')[c];
    const strahlerLayer = ctx.alloc(Float32Array, N, "hydrology's strahler layer"); strahlerLayer.set(h.strahler);
    f.setLayer('filled', h.filled); f.setLayer('lake', lake); f.setLayer('discharge', h.discharge); f.setLayer('strahler', strahlerLayer);
    // the curves and outlines
    const P = [], Q = [], W = [], D = [], polys = [], closed = [], order = [], reach = [], to = [], level = [], area = [], depth = [];
    for (const r of h.rivers) { const ids = []; r.P.forEach((p, k) => { ids.push(P.length / 3); P.push(p[0], p[1], p[2]); Q.push(r.Q[k]); W.push(r.width[k]); D.push(r.depth[k]); }); polys.push(ids); closed.push(false); order.push(r.order); reach.push(r.id); to.push(r.to); level.push(0); area.push(0); depth.push(0); }
    for (const l of h.lakes) { const ids = []; for (const [x, z] of l.ring) { ids.push(P.length / 3); P.push(x, l.level, z); Q.push(0); W.push(0); D.push(0); } polys.push(ids); closed.push(true); order.push(0); reach.push(-1); to.push(-1); level.push(l.level); area.push(l.area); depth.push(l.maxDepth); }
    const g = Geometry.fromPositions(Float32Array.from(P));
    g.fields = g0.fields; g.detail = g0.detail;
    g.points.set('Q', 'f32', 1, Float32Array.from(Q)); g.points.set('width', 'f32', 1, Float32Array.from(W)); g.points.set('depth', 'f32', 1, Float32Array.from(D));
    g.setPolys(polys, closed);
    g.prims.set('order', 'f32', 1, Float32Array.from(order)); g.prims.set('reach', 'f32', 1, Float32Array.from(reach)); g.prims.set('to', 'f32', 1, Float32Array.from(to));
    g.prims.set('level', 'f32', 1, Float32Array.from(level)); g.prims.set('area', 'f32', 1, Float32Array.from(area)); g.prims.set('maxDepth', 'f32', 1, Float32Array.from(depth));
    const diag = channelStats({ nx, nz, dx, height: h.route, receiver: Int8Array.from(h.receiver, (r, i) => { if (r < 0) return 8; const ddx = (r % nx) - (i % nx), ddz = Math.floor(r / nx) - Math.floor(i / nx); return [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]].findIndex(([a, b]) => a === ddx && b === ddz); }), area: Float32Array.from(h.area), minArea: 100 * dx * dx });
    // (in loops: spread into Math.max, more than about 120,000 rivers overflow the stack)
    let qmax = 0; for (const q of h.discharge) qmax = Math.max(qmax, q);
    let maxOrder = 0; for (const r of h.rivers) maxOrder = Math.max(maxOrder, r.order);
    g.detail.hydrology = { rivers: h.rivers.length, lakeCount: h.lakes.length, lakes: h.lakes.map(l => ({ level: l.level, area: l.area, maxDepth: l.maxDepth, outlet: l.outlet })), maxOrder, maxDischarge: qmax, hack: diag.hack };
    return g;
  },
};

export default [hydrologyOp];
