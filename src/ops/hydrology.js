// hydrology: depressions filled to their spill level, flow routed to the sea, discharge, rivers as curves with width and
// depth from their flow, lakes as outlines (src/solvers/hydrology.js).
import { pickField } from './fields.js';
import { Geometry } from '../geo/geometry.js';
import { hydrology as run } from '../solvers/hydrology.js';
import { channelStats } from './streampower.js';
import * as SH from './shapes.js';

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
    const h = run({ nx, nz, dx, origin, height: f.layer('height'), seaLevel: s.seaLevel, rain: s.rainLayer ? f.layer(s.rainLayer) : s.rain, runoff: s.runoff, edges: s.edges, minQ: s.minQ, minLakeDepth: s.minLakeDepth, bankfull: s.bankfull, smooth: s.smooth, inflows: s.inflows.map(q => ({ cell: cellAt(q.at), Q: q.Q })) });
    const lake = new Float32Array(nx * nz); for (const l of h.lakes) for (const c of l.cells) lake[c] = l.level - f.layer('height')[c];
    f.setLayer('filled', h.filled); f.setLayer('lake', lake); f.setLayer('discharge', h.discharge); f.setLayer('strahler', Float32Array.from(h.strahler));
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
    let qmax = 0; for (const q of h.discharge) qmax = Math.max(qmax, q);
    g.detail.hydrology = { rivers: h.rivers.length, lakeCount: h.lakes.length, lakes: h.lakes.map(l => ({ level: l.level, area: l.area, maxDepth: l.maxDepth, outlet: l.outlet })), maxOrder: Math.max(0, ...h.rivers.map(r => r.order)), maxDischarge: qmax, hack: diag.hack };
    return g;
  },
};

export default [hydrologyOp];
