// City ops: networks (planar graphs of roads, rail, rivers, power lines) and the blocks between them. The work is done by
// the browser-safe modules in src/city/, which pages import directly (daedala/city).
import { Geometry } from '../geo/geometry.js';
import { GEO_LIMITS, loopGuard, overLimit, nodeMemory, plannedFits, plannedWork, workCounter } from '../geo/limits.js';
import { Network } from '../city/network.js';
import { straightSkeleton, inset as insetPoly, roof as roofOf } from '../city/skeleton.js';
import { stripParcels, obbParcels } from '../city/parcels.js';
import { TensorField, traceStreamlines } from '../city/tensor.js';
import { growStreets, wornPaths, tidyNetwork } from '../city/streets.js';
import { bilinear } from '../city/route.js';
import { createTraffic } from '../city/traffic.js';
import { betweenness as betweennessOf, betweennessWords } from '../city/landuse.js';
import { buildBuildings, TYPOLOGIES, styleOf } from '../city/buildings.js';
import { runEconomy, flowBalance, networkCost, ECONOMY_UNITS } from '../city/economy.js';
import { withPolygonWork } from '../city/geom2.js';
import * as SH from './shapes.js';

// What a city op holds while it cooks (its networks as they grow: a node at every crossing of the curves it is given; the
// faces traced round them; the tensor's streamlines, parcels' lots, the economy's sites and decades) is counted against the
// node's memory account before it is made (geo/limits.js nodeMemory: ctx.reserve), so an input or a setting that asks for
// too much fails at once with over_limit; what each op returns is held to the node's limits (plannedFits) before it is made.
// The loops a setting or an input can make long (traffic's car-steps, centrality's searches, the economy's decades and
// pairs, parcels' cutting, streets' growing, the polygons' skeletons and triangles) are held to their work budgets
// (WORK_LIMITS: plannedWork before they start, workCounter as they go).
const memoryOf = (ctx, where) => (ctx.alloc ? ctx : nodeMemory(ctx.limits, where));
// the faces of a network, traced (Network.faces): about 64 words an edge (both its half-edges: their place in a face's
// lists and outline, and in the set of those walked) and 16 a node (its edges in angular order)
const facesWords = net => 64 * net.edgeCount + 16 * net.nodeCount;
// the counter one cook's polygon work (straight skeletons, ear clipping, smallest boxes: city/geom2.js withPolygonWork) is
// held to, counted as it goes: a polygon of very many corners would take hours
const polygonCounter = (ctx, where) => workCounter(ctx.limits, 'skeleton', { where, product: 'pairs of vertices (the straight skeletons, triangles and boxes of its polygons)', ask: 'Fewer or simpler polygons (fewer corners each)' });

// a Network from a geometry's open polylines (and closed polygons, as loops); number prim attributes become edge attributes.
// mem: the node's account, every node and edge counted against it as the network grows (none: nothing counted)
export function networkFromGeometry(g, { snap = 0.5, cell = 40, defaults = {}, mem = null } = {}) {
  const net = new Network({ snap, cell, mem }), P = g.P;
  const nums = g.prims.names().map(n => g.prims.get(n)).filter(a => a.type !== 'str' && a.size === 1);
  for (let p = 0; p < g.primCount; p++) {
    const a = g.primStart[p], b = g.primStart[p + 1];
    const pts = []; for (let v = a; v < b; v++) { const i = g.vertPoint[v]; pts.push([P[i * 3], P[i * 3 + 2]]); }
    if (g.primClosed[p] && pts.length > 2) pts.push(pts[0]);
    const attr = { ...defaults }; for (const at of nums) attr[at.name] = at.data[p];
    net.addPolyline(pts, attr);
  }
  return net;
}

// a Network as geometry: points are the nodes (y 0), each edge a two-point open prim with the edges' number attributes.
// limits (a node's): what it makes is held to them first; mem: the node's account, the faces traced for detail.network
// counted against it first
export function networkToGeometry(net, { limits = null, mem = null, where = 'network' } = {}) {
  const ids = new Map(), P = [];
  for (const n of net.nodes()) { ids.set(n, ids.size); P.push(net.x[n], 0, net.z[n]); }
  const edges = net.edges(), keys = new Set(); for (const e of edges) for (const [k, v] of Object.entries(net.attr[e])) if (typeof v === 'number') keys.add(k);
  if (limits) plannedFits(limits, { points: ids.size, prims: edges.length, vertices: 2 * edges.length, values: 4 * ids.size + edges.length * keys.size }, `${where} (a network of ${ids.size} nodes and ${edges.length} edges)`);
  const g = Geometry.fromPositions(Float32Array.from(P));
  g.setPolys(edges.map(e => [ids.get(net.a[e]), ids.get(net.b[e])]), false);
  for (const k of keys) { const d = g.prims.add(k, 'f32', 1).data; edges.forEach((e, i) => { d[i] = net.attr[e][k] ?? 0; }); }
  const deg = g.points.add('degree', 'i32', 1).data; for (const [n, i] of ids) deg[i] = net.degree(n);
  mem?.reserve(facesWords(net), "the network's faces");
  const { count } = net.components(), faces = net.faces();
  g.detail.network = { nodes: ids.size, edges: edges.length, components: count, faceCycles: faces.length, blocks: faces.filter(f => f.area > 0).length, euler: ids.size - edges.length + faces.length - 2 * count, crossings: net.crossings().length };
  return g;
}

const network = {
  name: 'network', version: 1, category: 'city',
  summary: 'A planar network (roads, rail, rivers, power lines) from curves: ends snap together, crossings become junctions, overlaps merge. Points are the nodes, each edge a two-point curve carrying the curves\' number attributes.',
  inputs: { min: 1, max: 1, doc: 'Curves (open polylines; closed polygons are taken as loops). Number prim attributes (kind, width, year...) go onto every edge cut from that curve.' },
  settings: {
    snap: { type: 'number', default: 0.5, min: 0, max: 1000, doc: 'Points closer than this (m) are one node; an end this close to an edge joins it (a T-junction). At most 1,000 m (every point looks this far round it).' },
    kind: { type: 'number', default: 0, doc: 'The kind given to edges whose curve has no kind attribute (e.g. 0 path, 1 local street, 2 main street, 3 highway, 4 rail, 5 river, 6 power).' },
  },
  reads: ['P', '(number prim attribs)'], writes: ['points: degree', 'prims: kind and the carried attribs', 'detail.network (nodes, edges, components, faceCycles, blocks, euler (0 when V - E + F = 2C), crossings (0))'],
  example: "g.network('streets', curves, { snap: 0.5 })",
  pitfalls: ['A curve drawn twice over the same line makes no second edge: overlaps merge.', 'Bridges and tunnels that cross without meeting belong in their own network (a planar graph has a junction at every crossing).'],
  cook(ctx, [src], s) {
    const mem = memoryOf(ctx, 'network'), net = networkFromGeometry(src, { snap: s.snap, defaults: { kind: s.kind }, mem });
    if (!net.edgeCount) ctx.fail('no_edges', 'network found no curves with length in its input.', { hint: 'Give it open polylines (e.g. from line, resample or shortestpath).' });
    return networkToGeometry(net, { limits: ctx.limits, mem, where: 'network' });
  },
};

const blocks = {
  name: 'blocks', version: 1, category: 'city',
  summary: 'The blocks of a network: its bounded faces as closed polygons, dead ends taken out of their outlines.',
  inputs: { min: 1, max: 1, doc: 'A network (two-point edges, as the network op makes; any curves are joined into one first).' },
  settings: {
    snap: { type: 'number', default: 0.5, min: 0, max: 1000, doc: 'Joining distance when the input is not yet a network (m), at most 1,000 m.' },
    minArea: { type: 'number', default: 1, min: 0, doc: 'Faces smaller than this (m²) are dropped.' },
  },
  reads: ['P', '(edge attribs)'], writes: ['prims: area (m²), block (index)', 'detail.blocks (count, area)'],
  example: "g.blocks('blocks', streets, { minArea: 200 })",
  cook(ctx, [src], s) {
    const mem = memoryOf(ctx, 'blocks'), net = networkFromGeometry(src, { snap: s.snap, mem });
    // (its faces, then each one's outline with its dead ends taken out: about as much again)
    mem.reserve(2 * facesWords(net), "the network's faces and the blocks' outlines");
    const list = net.blocks({ minArea: s.minArea });
    if (!list.length) ctx.fail('no_blocks', 'The network encloses no faces.', { hint: 'Blocks need loops: streets that meet up again.' });
    let corners = 0; for (const b of list) corners += b.poly.length;
    plannedFits(ctx.limits, { points: corners, prims: list.length, vertices: corners, values: 3 * corners + 2 * list.length }, `blocks (${list.length} blocks, ${corners} corners)`);
    const P = [], polys = [];
    for (const b of list) { const base = P.length / 3; b.poly.forEach(([x, z]) => P.push(x, 0, z)); polys.push(b.poly.map((_, i) => base + i)); }
    const g = Geometry.fromPositions(Float32Array.from(P)); g.setPolys(polys, true);
    g.prims.set('area', 'f32', 1, Float32Array.from(list.map(b => b.area)));
    g.prims.set('block', 'i32', 1, Int32Array.from(list.map((_, i) => i)));
    g.detail.blocks = { count: list.length, area: list.reduce((a, b) => a + b.area, 0) };
    return g;
  },
};

// the closed polygons of a geometry as [x, z] lists, with each one's prim index
export function polygonsOf(g) {
  const P = g.P, out = [];
  for (let p = 0; p < g.primCount; p++) {
    if (!g.primClosed[p]) continue;
    const pts = []; let y = 0;
    for (let v = g.primStart[p]; v < g.primStart[p + 1]; v++) { const i = g.vertPoint[v]; pts.push([P[i * 3], P[i * 3 + 2]]); y += P[i * 3 + 1]; }
    if (pts.length >= 3) out.push({ prim: p, pts, y: y / pts.length });
  }
  return out;
}
// polygons back into geometry (y given per polygon), with prim attributes from a list of objects of numbers / vectors;
// limits (a node's): what it makes is held to them first
function polygonsToGeometry(list, limits = null, where = 'this op') {
  if (limits) {
    let corners = 0, values = 0; const sizes = new Map();
    for (const it of list) { corners += it.pts.length; for (const [k, v] of Object.entries(it.attr ?? {})) if (!sizes.has(k)) sizes.set(k, Array.isArray(v) ? v.length : 1); }
    for (const size of sizes.values()) values += size * list.length;
    plannedFits(limits, { points: corners, prims: list.length, vertices: corners, values: 3 * corners + values }, `${where} (${list.length} polygons, ${corners} corners)`);
  }
  const P = [], polys = [];
  for (const it of list) { const base = P.length / 3; it.pts.forEach(([x, z]) => P.push(x, it.y ?? 0, z)); polys.push(it.pts.map((_, i) => base + i)); }
  const g = Geometry.fromPositions(Float32Array.from(P)); g.setPolys(polys, true);
  const keys = new Map();
  for (const it of list) for (const [k, v] of Object.entries(it.attr ?? {})) if (!keys.has(k)) keys.set(k, Array.isArray(v) ? v.length : 1);
  for (const [k, size] of keys) { const d = g.prims.add(k, 'f32', size).data; list.forEach((it, i) => { const v = it.attr?.[k] ?? 0; if (size === 1) d[i] = v; else for (let c = 0; c < size; c++) d[i * size + c] = v[c] ?? 0; }); }
  return g;
}

const skeleton = {
  name: 'skeleton', version: 1, category: 'city',
  summary: 'The straight skeleton of each closed polygon (the lines its corners trace as every edge moves inward at the same speed): arcs as curves, each point with its height h (the distance it formed at).',
  inputs: { min: 1, max: 1, doc: 'Closed polygons on the ground (x, z); holes are not taken.' },
  settings: {},
  reads: ['P'], writes: ['points: h (m)', 'prims: source (the polygon), ok (1 when the faces tile the polygon)', 'detail.skeleton (polygons, failed)'],
  example: "g.skeleton('ridges', footprints)",
  pitfalls: ['A degenerate polygon (near-zero edges, touching itself) may fail: its ok is 0 and roofs over it fall back to flat.'],
  cook(ctx, [src]) {
    const P = [], h = [], polys = [], source = [], oks = [], work = polygonCounter(ctx, 'skeleton'); let failed = 0, points = 0, arcs = 0;
    for (const { prim, pts, y } of polygonsOf(src)) {
      const sk = withPolygonWork(work, () => straightSkeleton(pts)); if (!sk.ok) failed++;
      // (what it makes, held to the node's limits as each polygon's skeleton is added)
      points += sk.nodes.length; arcs += sk.arcs.length;
      plannedFits(ctx.limits, { points, prims: arcs, vertices: 2 * arcs, values: 4 * points + 2 * arcs }, `skeleton (${points} points and ${arcs} arcs so far)`);
      const base = P.length / 3; sk.nodes.forEach(([x, z, hh]) => { P.push(x, y, z); h.push(hh); });
      for (const [i, j] of sk.arcs) { polys.push([base + i, base + j]); source.push(prim); oks.push(sk.ok ? 1 : 0); }
    }
    const g = Geometry.fromPositions(Float32Array.from(P)); g.setPolys(polys, false);
    g.points.set('h', 'f32', 1, Float32Array.from(h)); g.prims.set('source', 'i32', 1, Int32Array.from(source)); g.prims.set('ok', 'i32', 1, Int32Array.from(oks));
    g.detail.skeleton = { polygons: polygonsOf(src).length, failed };
    return g;
  },
};

const inset = {
  name: 'inset', version: 1, category: 'city',
  summary: 'Each closed polygon moved inward by a distance (the straight skeleton\'s contour): pavements inside blocks, courtyards inside perimeter blocks. A polygon that pinches off gives several; one too thin gives none.',
  inputs: { min: 1, max: 1, doc: 'Closed polygons on the ground. Prim attribute inset (m), if present, overrides the setting per polygon.' },
  settings: { distance: { type: 'number', default: 2, doc: 'How far inward (m).' } },
  reads: ['P', 'prims: inset?'], writes: ['prims: source', 'detail.inset (in, out)'],
  example: "g.inset('kerbs', blocks, { distance: 4 })",
  cook(ctx, [src], s) {
    const per = src.prims.has('inset') ? src.prims.data('inset') : null, list = [], work = polygonCounter(ctx, 'inset');
    for (const { prim, pts, y } of polygonsOf(src)) for (const q of withPolygonWork(work, () => insetPoly(pts, per ? per[prim] : s.distance))) list.push({ pts: q, y, attr: { source: prim } });
    const g = polygonsToGeometry(list, ctx.limits, 'inset'); g.detail.inset = { in: polygonsOf(src).length, out: list.length };
    return g;
  },
};

const roofs = {
  name: 'roofs', version: 1, category: 'city',
  summary: 'Roofs over footprints from their straight skeletons: hip (every side sloping), gable (the short ends stand up as walls) or flat, at a pitch, set on top of each footprint\'s height.',
  inputs: { min: 1, max: 1, doc: 'Closed footprints. Prim attributes used if present: height (m, the eaves above the footprint), pitch (degrees), roof (0 flat, 1 hip, 2 gable).' },
  settings: {
    kind: { type: 'enum', values: ['hip', 'gable', 'flat'], default: 'hip', doc: 'Where a footprint has no roof attribute.' },
    pitch: { type: 'number', default: 35, min: 0, max: 75, doc: 'Degrees, where a footprint has no pitch attribute.' },
    height: { type: 'number', default: 6, min: 0, doc: 'Eaves height (m) where a footprint has no height attribute.' },
  },
  reads: ['P', 'prims: height?, pitch?, roof?'], writes: ['points: N', 'prims: source, gable (1 on gable-end walls)', 'detail.roofs (footprints, flat (fell back), ridge max)'],
  example: "g.roofs('roofs', footprints, { kind: 'gable', pitch: 40 })",
  pitfalls: ['A footprint whose skeleton fails gets a flat roof (counted in detail.roofs.flat).'],
  cook(ctx, [src], s) {
    const H = src.prims.has('height') ? src.prims.data('height') : null, PI = src.prims.has('pitch') ? src.prims.data('pitch') : null, K = src.prims.has('roof') ? src.prims.data('roof') : null;
    const P = [], N = [], polys = [], source = [], gable = [], work = polygonCounter(ctx, 'roofs'); let fell = 0, ridge = 0, tris = 0;
    const tri = (t, prim, y0, isGable) => {
      const [a, b, c] = t, u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      let order = [a, b, c];
      if (!isGable && n[1] < 0) { order = [a, c, b]; n = n.map(x => -x); }
      const l = Math.hypot(...n) || 1, base = P.length / 3;
      for (const p of order) { P.push(p[0], p[1] + y0, p[2]); N.push(n[0] / l, n[1] / l, n[2] / l); }
      polys.push([base, base + 1, base + 2]); source.push(prim); gable.push(isGable ? 1 : 0);
    };
    for (const { prim, pts, y } of polygonsOf(src)) {
      const kind = K ? ['flat', 'hip', 'gable'][Math.round(K[prim])] ?? s.kind : s.kind;
      const r = withPolygonWork(work, () => roofOf(pts, { kind, pitch: PI ? PI[prim] : s.pitch }));
      // (its triangles, three points each, held to the node's limits as each roof is added)
      tris += r.tris.length + r.gables.length;
      plannedFits(ctx.limits, { points: 3 * tris, prims: tris, vertices: 3 * tris, values: 20 * tris }, `roofs (${tris} triangles so far)`);
      if (kind !== 'flat' && r.kind === 'flat') fell++;
      ridge = Math.max(ridge, r.ridge);
      const y0 = y + (H ? H[prim] : s.height);
      for (const t of r.tris) tri(t, prim, y0, false);
      for (const t of r.gables) tri(t, prim, y0, true);
    }
    const g = Geometry.fromPositions(Float32Array.from(P)); g.setPolys(polys, true);
    g.points.set('N', 'f32', 3, Float32Array.from(N)); g.prims.set('source', 'i32', 1, Int32Array.from(source)); g.prims.set('gable', 'i32', 1, Int32Array.from(gable));
    g.detail.roofs = { footprints: polygonsOf(src).length, flat: fell, ridge };
    return g;
  },
};

const parcels = {
  name: 'parcels', version: 1, category: 'city',
  summary: 'Blocks cut into lots: frontage strips from the straight skeleton (Vanegas et al. 2012; lots a set depth deep along every street, the rest the block\'s inside) or oriented-box splitting (cut across the long axis until small enough, every lot keeping street frontage). Each lot knows which way its street is.',
  inputs: { min: 1, max: 1, doc: 'Closed polygons (blocks), e.g. from blocks or inset.' },
  settings: {
    method: { type: 'enum', values: ['strip', 'obb'], default: 'strip', doc: 'strip: frontage strips; obb: oriented-box splitting.' },
    depth: { type: 'number', default: 20, min: 1, doc: 'strip: lot depth from the street (m).' },
    width: { type: 'vec2', default: [6, 12], min: 1, doc: 'strip: range of lot frontages (m).' },
    maxArea: { type: 'number', default: 600, min: 1, doc: 'obb: lots larger than this (m²) are split.' },
    minWidth: { type: 'number', default: 8, min: 0.5, doc: 'obb: no cut makes a lot narrower than this (m).' },
    simplify: { type: 'number', default: 1, min: 0, doc: 'strip: the block outline is straightened to this tolerance first (m), so curved streets give whole lots.' },
    inner: { type: 'bool', default: false, doc: 'strip: also output the block insides (gardens, courtyards), with lot = -1.' },
    seed: { type: 'int', default: 0 },
  },
  reads: ['P', 'prims: block?'], writes: ['prims: lot (index; -1 an inside), block, area (m²), front (vec3: the way to the street), frontage (m), corner (1 at a corner)', 'detail.parcels (lots, insides, area)'],
  example: "g.parcels('lots', blocks, { method: 'strip', depth: 18, width: [5, 9] })",
  pitfalls: ['The front attribute is the direction facade reads to put shopfronts on street walls.'],
  cook(ctx, [src], s) {
    // (the lots are counted against the node's account as each block is cut: as many as its frontage or its splits give;
    // the cutting and merging, and each block's straight skeleton, against their work budgets as they go)
    const list = [], mem = memoryOf(ctx, 'parcels'); let lotsN = 0, inn = 0, A = 0;
    const tally = workCounter(ctx.limits, 'parcels', { where: 'parcels', product: 'pairs of corners (lots against their blocks and each other)', ask: 'Fewer or simpler blocks, wider lots (width, minWidth) or a larger maxArea' });
    const work = polygonCounter(ctx, 'parcels');
    for (const { prim, pts, y } of polygonsOf(src)) {
      const seed = s.seed * 7919 + prim;
      const res = withPolygonWork(work, () => (s.method === 'obb' ? obbParcels(pts, { maxArea: s.maxArea, minWidth: s.minWidth, seed, mem, tally }) : stripParcels(pts, { depth: s.depth, width: s.width, seed, simplify: s.simplify, mem, tally })));
      for (const l of res.lots) {
        let front = [0, 0, 0], fl = 0;
        if (l.front) { const [a, b] = l.front, dx = b[0] - a[0], dz = b[1] - a[1]; fl = Math.hypot(dx, dz); if (fl > 0) front = [dz / fl, 0, -dx / fl]; }   // outward: right of the ccw edge
        list.push({ pts: l.poly, y, attr: { lot: lotsN++, block: prim, area: l.area, front, frontage: fl, corner: l.corner ? 1 : 0 } }); A += l.area;
      }
      if (s.inner && s.method === 'strip') for (const q of res.inner) { list.push({ pts: q, y, attr: { lot: -1, block: prim, area: Math.abs(q.reduce((a, p, i) => a + p[0] * q[(i + 1) % q.length][1] - q[(i + 1) % q.length][0] * p[1], 0) / 2), front: [0, 0, 0], frontage: 0, corner: 0 } }); inn++; }
    }
    if (!list.length) ctx.fail('no_lots', 'No lots came out of the blocks.', { hint: 'Check the blocks are closed polygons larger than a lot.' });
    const g = polygonsToGeometry(list, ctx.limits, 'parcels'); g.detail.parcels = { lots: lotsN, insides: inn, area: A };
    return g;
  },
};

const streets = {
  name: 'streets', version: 1, category: 'city',
  summary: 'Streets, three ways: tensor (streamlines of a field of street directions, Chen et al. 2008: a grid at an angle, rings round a centre, following guide lines such as a coast or river, and the ground\'s contours), grow (rule-grown from seeds, Parish & Mueller 2001: grid, organic, radial or suburb patterns that stop at streets they meet), or walk (paths worn by walkers between places, the active-walker model).',
  inputs: { min: 0, max: 3, doc: 'Optional: (1) a height field (contours, slope, and where streets may go), (2) guide curves (coast, river, drawn lines: tensor) or places as points (walk: weight attribute), (3) existing streets to grow from or keep away from.' },
  settings: {
    method: { type: 'enum', values: ['tensor', 'grow', 'walk'], default: 'tensor' },
    box: { type: 'vec4', default: [-500, -500, 500, 500], doc: 'Where streets may go: [x0, z0, x1, z1] (m).' },
    maxSlope: { type: 'number', default: 0.25, min: 0, doc: 'No streets on ground steeper than this (m/m), with a height field.' },
    above: { type: 'number', default: 0.5, doc: 'No streets on ground lower than this (m: keep out of the sea), with a height field.' },
    angle: { type: 'number', default: 0, doc: 'tensor/grow: the grid\'s angle (degrees).' },
    radial: { type: 'vec3', default: [0, 0, 0], doc: 'tensor: rings and spokes round [x, z] reaching size (m); size 0: none.' },
    guide: { type: 'vec2', default: [150, 2], doc: 'tensor: guide curves pull within [reach (m), weight].' },
    contours: { type: 'number', default: 1, min: 0, doc: 'tensor: weight of the ground\'s contours.' },
    spacing: { type: 'vec2', default: [120, 80], min: 5, doc: 'tensor: spacing of major and minor streets (m).' },
    rule: { type: 'enum', values: ['grid', 'organic', 'radial', 'suburb'], default: 'grid', doc: 'grow: the pattern.' },
    segment: { type: 'number', default: 35, min: 2, doc: 'grow: segment length (m).' },
    blockLength: { type: 'number', default: 100, min: 5, doc: 'grow: distance between branches (m).' },
    maxSegments: { type: 'int', max: 1000000, default: 2000, min: 1 },
    walkers: { type: 'int', max: 100000, default: 40, min: 1, doc: 'walk: walkers at once.' },
    steps: { type: 'int', max: 10000000, default: 6000, min: 10, doc: 'walk: ticks.' },
    attraction: { type: 'number', default: 2, min: 0, doc: 'walk: how strongly trodden ground pulls walkers (0: they walk straight).' },
    cell: { type: 'number', default: 3, min: 0.5, doc: 'walk: ground cell (m).' },
    kind: { type: 'number', default: 1, doc: 'Edge kind (0 path, 1 local street, 2 main street, 3 highway).' },
    width: { type: 'number', default: 8, min: 0.5, doc: 'Edge width (m).' },
    seed: { type: 'int', default: 0 },
  },
  reads: ['field height (input 1)', 'curves or points (input 2)', 'network (input 3)'], writes: ['a network: points degree; prims kind, width', 'detail.network, detail.streets'],
  example: "g.streets('grid', [terrain, coast], { method: 'tensor', angle: 20, spacing: [140, 70] })",
  pitfalls: ['tensor streamlines need seeds inside the box: the box centre is used, and the existing streets\' points if given.'],
  cook(ctx, [ter, guide, existing], s) {
    const F = ter ? [...ter.fields.values()].find(f => f.kind === 'height' && f.layers.has('height')) : null;
    const H = F ? { nx: F.dims[0], nz: F.dims[1], dx: F.dx, origin: [F.origin[0], F.origin[2]], data: F.layer('height') } : null;
    const [x0, z0, x1, z1] = s.box, slopeAt = (x, z) => { const e = H.dx; return Math.hypot(bilinear(H, x + e, z) - bilinear(H, x - e, z), bilinear(H, x, z + e) - bilinear(H, x, z - e)) / (2 * e); };
    const domain = (x, z) => x >= x0 && x <= x1 && z >= z0 && z <= z1 && (!H || (bilinear(H, x, z) >= s.above && slopeAt(x, z) <= s.maxSlope));
    // (its network counted as it grows: the existing streets, the streamlines and every crossing among them, what grows)
    const mem = memoryOf(ctx, 'streets'), net = existing ? networkFromGeometry(existing, { snap: 0.5, mem }) : new Network({ snap: 0.5, mem });
    const attr = { kind: s.kind, width: s.width }, curves = [];
    if (guide && s.method !== 'walk') for (let p = 0; p < guide.primCount; p++) { const pts = []; for (let v = guide.primStart[p]; v < guide.primStart[p + 1]; v++) { const i = guide.vertPoint[v]; pts.push([guide.P[i * 3], guide.P[i * 3 + 2]]); } if (pts.length > 1) curves.push({ pts, closed: !!guide.primClosed[p] }); }
    let info = {};
    if (s.method === 'tensor') {
      const f = new TensorField().grid({ angle: s.angle * Math.PI / 180, weight: 0.5 });
      if (s.radial[2] > 0) f.radial({ center: [s.radial[0], s.radial[1]], size: s.radial[2], weight: 1.5 });
      for (const c of curves) f.line({ points: c.pts, closed: c.closed, size: s.guide[0], weight: s.guide[1] });
      if (H && s.contours > 0) f.contours({ height: H, weight: s.contours });
      const seeds = [[(x0 + x1) / 2, (z0 + z1) / 2]];
      for (const n of net.nodes()) seeds.push([net.x[n], net.z[n]]);
      const existingLines = net.chains().map(c => ({ points: c.pts, family: 0, both: true }));
      const { lines } = traceStreamlines(f, { seeds, dsep: s.spacing, domain, existing: existingLines, maxLines: s.maxSegments, mem });
      for (const l of lines) net.addPolyline(l.points, attr);
      const t = tidyNetwork(net, { reach: Math.min(...s.spacing) * 0.6, spur: Math.min(...s.spacing) * 0.15, attr });
      info = { lines: lines.length, ...t };
    } else if (s.method === 'grow') {
      const seeds = net.edgeCount ? undefined : [{ x: (x0 + x1) / 2, z: (z0 + z1) / 2, angle: s.angle * Math.PI / 180 }, { x: (x0 + x1) / 2, z: (z0 + z1) / 2, angle: s.angle * Math.PI / 180 + Math.PI }];
      // (each proposal counted as it is taken, with the queue it is picked from)
      const tally = workCounter(ctx.limits, 'grow', { where: 'streets (grow)', product: 'units of growing (1,024 a proposal taken, and one for each waiting in the queue then)', ask: 'Fewer maxSegments, a longer segment or a smaller box' });
      const r = growStreets(net, { seeds, rule: s.rule, segment: s.segment, blockLength: s.blockLength, domain, maxSegments: s.maxSegments, seed: s.seed, kind: s.kind, width: s.width, center: [(x0 + x1) / 2, (z0 + z1) / 2], tally });
      info = { added: r.added.length };
    } else {
      if (!guide || !guide.pointCount) ctx.fail('missing_input', "method 'walk' needs places: points as the second input (a weight attribute ranks them).");
      // (every place walks to every other: no more trips than the walk may hold (wornPaths), counted before the places are read)
      const np = guide.pointCount;
      if (!(np * (np - 1) <= GEO_LIMITS.builder)) overLimit(`streets: ${np} places walking to each other, ${np * (np - 1)} trips, more than GEO_LIMITS.builder (${GEO_LIMITS.builder})`, 'Fewer places.');
      const W = guide.points.has('weight') ? guide.points.data('weight') : null, places = [];
      for (let i = 0; i < guide.pointCount; i++) places.push({ x: guide.P[i * 3], z: guide.P[i * 3 + 2], weight: W ? W[i] : 1 });
      // (the walk's ground grid is held to this node's limits before it is made)
      const r = wornPaths({ places, box: s.box, cell: s.cell, walkers: s.walkers, steps: s.steps, attraction: s.attraction, seed: s.seed, ground: H ? (x, z) => bilinear(H, x, z) : null, limits: ctx.limits });
      for (const e of r.network.edges()) net.addSegment(r.network.x[r.network.a[e]], r.network.z[r.network.a[e]], r.network.x[r.network.b[e]], r.network.z[r.network.b[e]], attr);
      info = { paths: r.paths.length };
    }
    if (!net.edgeCount) ctx.fail('no_edges', 'No streets came out.', { hint: 'Check the box and that the ground in it is buildable (maxSlope, above).' });
    const g = networkToGeometry(net, { limits: ctx.limits, mem, where: 'streets' }); g.detail.streets = { method: s.method, ...info };
    return g;
  },
};

const traffic = {
  name: 'traffic', version: 2, category: 'city',
  summary: 'Cars driving a network for a while by the Intelligent Driver Model (each follows the one ahead; no two conflicting movements in a junction at once, first come first served at uncontrolled junctions; busier streets draw more turns). Returns the network with how many cars used each street, and the cars where they ended.',
  inputs: { min: 1, max: 1, doc: 'A network (kind sets the speed limit: 0 path 8 m/s, 1 local 11, 2 main 14, 3 highway 25; 4 rail and 5 river carry no cars).' },
  settings: {
    cars: { type: 'int', max: 1000000, default: 200, min: 1 },
    seconds: { type: 'number', default: 300, min: 0, max: 86400, doc: 'How long the cars drive (s), at most a day.' },
    dt: { type: 'number', default: 0.2, min: 0.01, max: 1 },
    seed: { type: 'int', default: 3 },
    output: { type: 'enum', values: ['network', 'cars'], default: 'network', doc: 'network: the streets with a traffic attribute (cars per hour that entered); cars: one point per car (v, yaw).' },
  },
  reads: ['P', 'prims: kind'], writes: ['network: prims traffic (cars/h)', 'cars: points v, yaw', 'detail.traffic (cars, meanSpeed)'],
  example: "g.traffic('rush', streets, { cars: 400, seconds: 600 })",
  cook(ctx, [src], s) {
    const mem = memoryOf(ctx, 'traffic'), net = networkFromGeometry(src, { snap: 0.5, mem });
    // (every car every step; placing them, each drawn along the edges; and the junctions' tables, every pair of movements
    // at a node of three streets or more: counted before any car is placed. The cars and tables are counted against the
    // node's account as each is made)
    const steps = Math.ceil(s.seconds / s.dt);
    let tables = 0; for (const n of net.nodes()) { const k = net.degree(n); if (k >= 3) tables += k ** 4; }
    plannedWork(ctx.limits, 'traffic', s.cars * (steps + 1 + net.edgeCount / 256) + tables / 512, { where: 'traffic', product: `car-steps (${s.cars} cars x ${steps} steps, and placing them on ${net.edgeCount} streets)`, ask: 'Fewer cars, fewer seconds or a larger dt' });
    const tr = createTraffic(net, { cars: s.cars, seed: s.seed, mem });
    // (seconds and dt are bounded, so t always moves on; the steps are counted all the same)
    const guard = loopGuard('traffic: steps', Math.ceil(s.seconds / s.dt) + 2);
    for (let t = 0; t < s.seconds; t += s.dt) { guard(); tr.step(s.dt); }
    const meanSpeed = tr.cars.reduce((a, c) => a + c.v, 0) / Math.max(1, tr.cars.length);
    if (s.output === 'cars') {
      const g = Geometry.fromPositions(Float32Array.from(tr.cars.flatMap(c => [c.x, 0, c.z])));
      g.points.set('v', 'f32', 1, Float32Array.from(tr.cars.map(c => c.v))); g.points.set('yaw', 'f32', 1, Float32Array.from(tr.cars.map(c => c.yaw)));
      g.detail.traffic = { cars: tr.cars.length, meanSpeed };
      return g;
    }
    for (const e of net.edges()) net.attr[e].traffic = tr.counts[e] * 3600 / Math.max(1, s.seconds);
    const g = networkToGeometry(net, { limits: ctx.limits, mem, where: 'traffic' }); g.detail.traffic = { cars: tr.cars.length, meanSpeed };
    return g;
  },
};

const centrality = {
  name: 'centrality', version: 1, category: 'city',
  summary: 'Betweenness of a network\'s streets and junctions (Brandes 2001): how many shortest trips between all pairs of junctions pass along each. Access for land value, the busy streets of a plan.',
  inputs: { min: 1, max: 1, doc: 'A network.' },
  settings: {
    samples: { type: 'int', max: 1000000, default: 0, min: 0, doc: 'Random sources to use (scaled to all); 0 for every source (exact, slower on big networks).' },
    seed: { type: 'int', default: 1 },
  },
  reads: ['P', '(edge attribs)'], writes: ['points: betweenness', 'prims: betweenness (pairs of junctions whose shortest route uses the street), share (0..1 of the largest)'],
  example: "g.centrality('busy', streets, { samples: 64 })",
  cook(ctx, [src], s) {
    const mem = memoryOf(ctx, 'centrality'), net = networkFromGeometry(src, { snap: 0.5, mem });
    // (a search from every source over the network, counted first; and what the searches hold: landuse.js betweennessWords)
    const V = net.nodes().length, E = net.edgeCount, sources = s.samples > 0 && s.samples < V ? s.samples : V;
    plannedWork(ctx.limits, 'centrality', sources * (V + E + net.x.length / 4096), { where: 'centrality', product: `source-searches (${sources} sources, each over ${V} nodes and ${E} edges)`, ask: 'Fewer samples (random sources), or a smaller network' });
    mem.reserve(betweennessWords(net), "the centrality's searches (each node's distance, paths, their counts and its trips)");
    const b = betweennessOf(net, { samples: s.samples, seed: s.seed });
    let mx = 0; for (const e of net.edges()) mx = Math.max(mx, b.edge[e]);
    for (const e of net.edges()) { net.attr[e].betweenness = b.edge[e]; net.attr[e].share = mx > 0 ? b.edge[e] / mx : 0; }
    const g = networkToGeometry(net, { limits: ctx.limits, mem, where: 'centrality' }), ids = net.nodes(), d = g.points.add('betweenness', 'f32', 1).data;
    ids.forEach((n, i) => { d[i] = b.node[n]; });
    return g;
  },
};

// a MeshBuilder's arrays as a Geometry: triangles, with N, uv, mat, id and life (born, died, style, floor) on the points
export function meshToGeometry(m) {
  const g = Geometry.fromPositions(m.position), n = m.index.length / 3, start = new Uint32Array(n + 1);
  for (let i = 0; i <= n; i++) start[i] = i * 3;
  g.setTopology(start, Uint32Array.from(m.index), new Uint8Array(n).fill(1));
  g.points.set('N', 'f32', 3, m.normal); g.points.set('uv', 'f32', 2, m.uv); g.points.set('mat', 'f32', 1, m.mat); g.points.set('id', 'f32', 1, m.id); g.points.set('life', 'f32', 4, m.extra);
  return g;
}

const TYPES = Object.keys(TYPOLOGIES);
const buildings = {
  name: 'buildings', version: 1, category: 'city',
  summary: `Buildings on lots by typology: ${TYPES.join(', ')}. Each decides its footprint within its lot (set back in a garden, the lot's front wall to wall, a tower stepped back from its podium), its storeys and its roof (gable, gable-fronted, hip, mansard, flat behind a parapet, sawtooth) from the straight skeleton.`,
  inputs: { min: 1, max: 2, doc: 'Lots (closed polygons, as parcels makes: prim front (vec3, the way to the street) and frontage; type (index into the typologies), storeys, floor, seed, born, died, style if present). Optional second input: a height field the buildings stand on.' },
  settings: {
    type: { type: 'enum', values: TYPES, default: 'row', doc: 'Where a lot has no type attribute.' },
    storeys: { type: 'int', max: 500, default: 0, min: 0, doc: 'Storeys where a lot has none (0: the typology decides).' },
    output: { type: 'enum', values: ['mesh', 'footprints'], default: 'mesh', doc: 'mesh: the buildings; footprints: one closed polygon per building part with height (for facade, obstacles, the flood).' },
  },
  reads: ['P', 'prims: front, type?, storeys?, floor?, seed?, born?, died?, style?'], writes: ['mesh: points N, uv (m: along the wall, above the street), mat, id, life (born, died, style, storey height)', 'footprints: prims height, base, id', 'detail.buildings (buildings, parts, triangles)'],
  example: "g.buildings('town', lots, { type: 'row' })",
  pitfalls: ['A lot too small for its typology gets nothing (counted: detail.buildings.skipped).'],
  cook(ctx, [lots, ter], s) {
    const F = ter ? [...ter.fields.values()].find(f => f.kind === 'height' && f.layers.has('height')) : null;
    const H = F ? { nx: F.dims[0], nz: F.dims[1], dx: F.dx, origin: [F.origin[0], F.origin[2]], data: F.layer('height') } : null;
    const ground = H ? (x, z) => bilinear(H, x, z) : () => 0;
    const A = n => (lots.prims.has(n) ? lots.prims.get(n) : null), front = A('front'), type = A('type'), st = A('storeys'), fl = A('floor'), sd = A('seed'), bo = A('born'), di = A('died'), sty = A('style');
    const list = [];
    for (const { prim, pts } of polygonsOf(lots)) {
      let fr = null;
      if (front) { const fx = front.data[prim * 3], fz = front.data[prim * 3 + 2]; if (fx || fz) { // the street edge: the lot edge whose outward normal is closest to front
        let best = -2; const p = pts[0] && (signedAreaOf(pts) < 0 ? pts.slice().reverse() : pts);
        for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]); if (L < 0.5) continue; const d = ((b[1] - a[1]) / L) * fx + (-(b[0] - a[0]) / L) * fz; if (d > best) { best = d; fr = [a, b]; } }
      } }
      const t = type ? TYPES[Math.round(type.data[prim])] ?? s.type : s.type;
      list.push({ type: t, lot: pts, front: fr, ...(st && st.data[prim] > 0 ? { storeys: st.data[prim] } : s.storeys ? { storeys: s.storeys } : {}), ...(fl ? { floor: fl.data[prim] } : {}), seed: sd ? sd.data[prim] : prim, born: bo ? bo.data[prim] : -1e9, died: di ? di.data[prim] : 1e9, style: sty ? sty.data[prim] : styleOf(2, 1, 1) });
    }
    // (each typology's skeletons, roofs and boxes held to the polygon work's budget as they go; the mesh and footprints, to
    // the node's limits as each building is added: N, uv, mat, id and life a point, and the footprints' corners)
    let seen = 0, corners = 0;
    const each = (m, fps) => {
      for (; seen < fps.length; seen++) corners += fps[seen].poly.length;
      plannedFits(ctx.limits, { points: m.vertexCount + corners, prims: m.triangleCount + fps.length, vertices: 3 * m.triangleCount + corners, values: 14 * m.vertexCount + 3 * corners + 3 * fps.length }, `buildings (${m.vertexCount} points and ${m.triangleCount} triangles so far)`);
    };
    const { mb, footprints } = withPolygonWork(polygonCounter(ctx, 'buildings'), () => buildBuildings(list, { ground, each }));
    const skipped = list.length - new Set(footprints.map(f => f.id)).size;
    if (s.output === 'footprints') {
      const g = polygonsToGeometry(footprints.map(f => ({ pts: f.poly, y: f.base, attr: { height: f.height, base: f.base, id: f.id } })), ctx.limits, 'buildings');
      g.detail.buildings = { buildings: list.length - skipped, parts: footprints.length, skipped };
      return g;
    }
    const g = meshToGeometry(mb.arrays());
    g.detail.buildings = { buildings: list.length - skipped, parts: footprints.length, skipped, triangles: mb.triangleCount };
    return g;
  },
};
const signedAreaOf = p => p.reduce((a, q, i) => a + q[0] * p[(i + 1) % p.length][1] - p[(i + 1) % p.length][0] * q[1], 0) / 2;

// demand given as a table { good: [[year, t/day], ...] } (piecewise linear, flat beyond its ends)
const tableDemand = T => (g, y) => { const r = T[g]; if (!r || !r.length) return 0; if (y <= r[0][0]) return r[0][1]; for (let i = 1; i < r.length; i++) if (y <= r[i][0]) { const [y0, v0] = r[i - 1], [y1, v1] = r[i]; return v0 + (v1 - v0) * (y - y0) / ((y1 - y0) || 1); } return r[r.length - 1][1]; };
const economy = {
  name: 'economy', version: 1, category: 'city',
  summary: 'Production chains on a land over time (resource -> processing -> goods -> market): sites of each kind chosen by access from candidate places, opened decade by decade as demand grows, closed when their era passes or their resource is worked out; goods flow between them over the network (or straight across), balanced. Points are the sites.',
  inputs: { min: 1, max: 2, doc: 'Candidate places (points). Their number attributes are access values and resources (0..1, by name: timber, rail, port, labour...); a str attribute tag (comma separated) says which kinds may stand there; from / until (years) when they are free. Optional: a network (curves) the goods go by.' },
  settings: {
    kinds: { type: 'object', check: SH.shaped(SH.record(SH.plain({ max: 4096, lo: -1e15, hi: 1e15, word: 128, depth: 4 }), 256)), default: {}, doc: '{ name: { make: good, cap (t/day), use: { good: t per t made }, from, to, jobs, resource?, reserve? (t per unit of resource), place? (tag), weights: { access: w }, minScore?, spacing?, maxSites?, idle? } }' },
    demand: { type: 'object', check: SH.shaped(SH.record(SH.listOf(SH.vec(2), 4096), 256)), default: {}, doc: '{ good: [[year, t/day], ...] }: what the market takes (piecewise linear).' },
    imports: { type: 'object', check: SH.shaped(SH.record(SH.num(-1e6, 1e6), 256)), default: {}, doc: '{ good: first year }: goods that may come from outside when no site makes enough.' },
    market: { type: 'vec2', default: [0, 0], doc: 'Where the market is (x, z).' },
    start: { type: 'int', min: -100000, max: 100000, default: 1100 }, end: { type: 'int', min: -100000, max: 100000, default: 2020 }, step: { type: 'int', max: 100000, default: 10, min: 1 },
  },
  reads: ['P', 'points: (number attribs), tag?, from?, until?'], writes: ['points: kind (str), from, to (-1 open), cap, peak, jobs, candidate', 'detail.economy (sites, balance: the largest mismatch t/day over every decade, flows, decades, events by kind, ledger of the last decade)'],
  example: "g.economy('works', places, { kinds: { mill: { make: 'flour', cap: 4, use: { grain: 1.3 }, place: 'river', weights: { power: 3 } } }, demand: { flour: [[1100, 2], [1800, 20]] }, imports: { grain: 1100 } })",
  pitfalls: ['A good used by a kind but neither made nor imported is unmet: the users go short (detail.economy.ledger says how much).', 'Chains must not loop (a good cannot be made, however indirectly, from itself).'],
  cook(ctx, [pts, roads], s) {
    const n = pts.pointCount, P = pts.P, names = pts.points.names().filter(k => k !== 'P' && pts.points.get(k).type !== 'str' && pts.points.get(k).size === 1);
    const tag = pts.points.has('tag') ? pts.points.data('tag') : null;
    const cands = [];
    for (let i = 0; i < n; i++) {
      const a = {}; for (const k of names) a[k] = pts.points.data(k)[i];
      cands.push({ id: `c${i}`, x: P[i * 3], z: P[i * 3 + 2], tags: tag ? String(tag[i]).split(',').map(t => t.trim()).filter(Boolean) : [], access: a, resource: a, from: 'from' in a ? a.from : undefined, until: 'until' in a && a.until > 0 ? a.until : undefined });
    }
    // (the roads' network, and the run's sites, decades and flows as it goes: counted against the node's account)
    const mem = memoryOf(ctx, 'economy');
    // (and its steps, counted as they come: the decades, the sites and candidates looked at, the pairs of makers and users
    // costed, the searches over the roads, and each decade's balance below)
    const tally = workCounter(ctx.limits, 'economy', { where: 'economy', product: 'steps (its decades, sites, candidates and pairs of makers and users, and the searches over its roads)', ask: 'Fewer decades (a longer step), fewer candidates or goods, or demand that opens fewer sites' });
    const cost = roads ? networkCost(networkFromGeometry(roads, { snap: 0.5, mem }), { tally, mem }) : undefined;
    let r;
    try { r = runEconomy({ kinds: s.kinds, candidates: cands, demand: tableDemand(s.demand), imports: s.imports, market: s.market, start: s.start, end: s.end, step: s.step, cost, mem, tally }); }
    catch (e) { if (e?.code === 'over_limit') throw e; ctx.fail('economy', String(e.message), { hint: 'Check that no good is made, however indirectly, from itself.' }); }
    let chars = 0; for (const q of r.sites) chars += String(q.kind).length + String(q.cand).length;
    plannedFits(ctx.limits, { points: r.sites.length, values: 10 * r.sites.length, chars }, `economy (${r.sites.length} sites)`);
    const g = Geometry.fromPositions(Float32Array.from(r.sites.flatMap(q => [q.x, 0, q.z])));
    const kind = g.points.add('kind', 'str', 1).data, from = g.points.add('from', 'f32', 1).data, to = g.points.add('to', 'f32', 1).data, cap = g.points.add('cap', 'f32', 1).data, peak = g.points.add('peak', 'f32', 1).data, jobs = g.points.add('jobs', 'f32', 1).data, cand = g.points.add('candidate', 'str', 1).data;
    r.sites.forEach((q, i) => { kind[i] = q.kind; from[i] = q.from; to[i] = q.to ?? -1; cap[i] = q.cap; peak[i] = q.peak; jobs[i] = q.jobs; cand[i] = q.cand; });
    const ev = {}; for (const e of r.events) ev[e.kind] = (ev[e.kind] ?? 0) + 1;
    const last = r.decades[r.decades.length - 1];
    // (each decade's balance looks at every site there has been and its flows: counted first; the largest of them taken one
    // by one, not spread into Math.max's arguments, which overflow the stack past some 125,000 decades)
    let flows = 0, sitesAndUses = 0; for (const y of r.decades) flows += r.flows[y].length; for (const q of r.sites) sitesAndUses += 1 + Object.keys(q.use).length;
    tally.add(ECONOMY_UNITS.balance * (r.decades.length * sitesAndUses + flows));
    let balance = 0; for (const y of r.decades) balance = Math.max(balance, flowBalance(r, y).worst);
    g.detail.economy = { sites: r.sites.length, balance, flows, decades: r.decades.length, events: ev, ledger: r.ledger[last] };
    return g;
  },
};

export default [network, blocks, skeleton, inset, roofs, parcels, streets, traffic, centrality, buildings, economy];
