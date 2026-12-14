// shortestpath: the cheapest routes over a mesh's edges from a set of start points to a set of end points (Dijkstra from all
// the starts at once, so each end is reached from its nearest start). An edge costs its length, times the mean of the cost
// attribute at its two points if one is named. Output 'tree': the points on any route, each with its parent, as branch curves
// (rivers, veins, lightning, cracks); 'paths': one polyline per end.
import { Geometry } from '../geo/geometry.js';
import { parse, compileElement } from '../expr.js';
import { leastCostRoute, profile, bilinear, mask } from '../city/route.js';
import { nodeMemory, plannedFits, plannedWork } from '../geo/limits.js';
import { plannedTerms } from './fields.js';

// a binary heap of (key, id)
class Heap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(key, id) {
    const k = this.k, v = this.v; let i = k.length; k.push(key); v.push(id);
    while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= key) break; k[i] = k[p]; v[i] = v[p]; i = p; }
    k[i] = key; v[i] = id;
  }
  pop() {
    const k = this.k, v = this.v, top = v[0], lk = k.pop(), lv = v.pop(), n = k.length;
    if (n) {
      let i = 0;
      for (;;) { const a = 2 * i + 1, b = a + 1; let m = i, mk = lk; if (a < n && k[a] < mk) { m = a; mk = k[a]; } if (b < n && k[b] < mk) { m = b; } if (m === i) break; k[i] = k[m]; v[i] = v[m]; i = m; }
      k[i] = lk; v[i] = lv;
    }
    return top;
  }
}

const shortestpath = {
  name: 'shortestpath', version: 2, category: 'grow',
  summary: 'The cheapest routes over a mesh\'s edges from start points to end points (each end from its nearest start). Output a tree (the points on any route with parent, cost, flow and branch depth, as branch curves) or one polyline per end.',
  inputs: { min: 1, max: 2, doc: 'A mesh: its polygon edges are the graph. Or (over: field) points to route between, and a second input with a height field: routes then run over the field\'s grid, as highways and railways do.' },
  settings: {
    from: { type: 'expr', required: true, doc: "Start points, e.g. 'root > 0.5' or 'index == 0'." },
    to: { type: 'expr', required: true, doc: "End points, e.g. 'tip > 0.5'." },
    cost: { type: 'string', default: '', doc: 'A point attribute: an edge costs its length times the mean of this at its ends. Empty: length only.' },
    output: { type: 'enum', values: ['tree', 'paths'], default: 'tree', doc: "tree: each route point once, with parent, cost, length (along the route from its start), flow (ends at or beyond it), root, depth (branch order) and tip; one curve per branch (the child carrying the most flow continues its parent's curve). paths: one polyline per end, start to end." },
    over: { type: 'enum', values: ['mesh', 'field'], default: 'mesh', doc: "mesh: along the first input's edges. field: over the second input's height field (Galin et al. 2010): least cost with slope, bridge and steepness costs, a k-cell neighbourhood for smooth headings, and each route's own grade-limited height (cuttings, embankments, tunnels, bridges). Always output 'paths'." },
    layer: { type: 'string', default: 'height', doc: 'field: the height layer.' },
    water: { type: 'string', default: '', doc: 'field: a layer > 0 on water (bridges cost extra there and keep clearance over it).' },
    waterLevel: { type: 'number', default: 0, doc: 'field: the water surface for bridge clearance (m).' },
    reach: { type: 'int', default: 3, min: 1, max: 6, doc: 'field: the neighbourhood (cells): 1 is eight headings, 3 is 32.' },
    maxGrade: { type: 'number', default: 0.06, min: 0.001, doc: 'field: the steepest the route may climb (m/m): about 0.06 for a highway, 0.02 for a main-line railway.' },
    slopeWeight: { type: 'number', default: 8, min: 0, doc: 'field: extra cost per unit of grade.' },
    steepCost: { type: 'number', default: 6, min: 0, doc: 'field: extra cost per metre steeper than maxGrade (it will be a cutting or a tunnel).' },
    bridgeCost: { type: 'number', default: 4, min: 0, doc: 'field: extra cost per metre over water.' },
    tunnelDepth: { type: 'number', default: 14, min: 0, doc: 'field: deeper than this below the ground the route is a tunnel (m).' },
    clearance: { type: 'number', default: 8, min: 0, doc: 'field: bridge deck height over the water (m).' },
  },
  reads: ['P', 'cost attribute?', '(float point attribs, carried)', 'field: the second input\'s height field'], writes: ['tree: parent, cost, length, flow, root, depth, tip, end, source (i32), prim depth', 'paths: cost, length, source; prim end', 'field: points ground, road (heights), kind (0 ground, 1 bridge, 2 tunnel), P.y = road; prims end, length, cost, maxGrade', 'detail.shortestpath'],
  example: "g.shortestpath('veins', surface, { from: 'root > 0.5', to: 'tip > 0.5', cost: 'resistance' })",
  pitfalls: ['Routes follow mesh edges: a coarse mesh gives zigzags (smooth the result, or use a finer mesh).', 'Ends no start can reach (another piece of the mesh) are counted in detail.shortestpath.unreached.'],
  cook(ctx, [src, terrain], s) {
    if (s.over === 'field') return routeOverField(ctx, src, terrain, s);
    const g = src, n = g.pointCount, P = g.P;
    if (!g.primCount) ctx.fail('no_polygons', 'shortestpath needs a mesh (polygons): its edges are the graph.');
    // (from on every point twice at most, to on every point once, before either is evaluated)
    plannedTerms(ctx.limits, 'shortestpath', [[s.from, 2 * g.pointCount, 'points (from)'], [s.to, g.pointCount, 'points (to)']], 'Shorter from and to expressions');
    const isFrom = compileElement(parse(s.from), g.points), isTo = compileElement(parse(s.to), g.points);
    let cost = null;
    if (s.cost) { if (!g.points.has(s.cost)) ctx.fail('missing_attribute', `There is no point attribute '${s.cost}' for the cost.`, { hint: `Point attributes: ${[...g.points.map.keys()].join(', ')}` }); cost = g.points.data(s.cost); }
    // adjacency from polygon edges (and polyline segments), and the search: on the node's account (the neighbour sets and
    // the heap, at most a point and two entries an edge each, about sixteen bytes an entry)
    const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'shortestpath');
    mem.reserve(8 * (n + 2 * g.vertCount), "the neighbour sets and the search's heap");
    const nb = mem.alloc(Array, n, 'the neighbour sets'); for (let i = 0; i < n; i++) nb[i] = new Set();
    for (let p = 0; p < g.primCount; p++) {
      const a = g.primStart[p], b = g.primStart[p + 1], m = b - a;
      for (let e = 0; e < m; e++) { if (!g.primClosed[p] && e === m - 1) break; const u = g.vertPoint[a + e], v = g.vertPoint[a + (e + 1) % m]; if (u !== v) { nb[u].add(v); nb[v].add(u); } }
    }
    const dist = mem.alloc(Float64Array, n, "the points' costs").fill(Infinity), len = mem.alloc(Float64Array, n, "the points' lengths"), parent = mem.alloc(Int32Array, n, "the points' parents").fill(-1), rootOf = mem.alloc(Int32Array, n, "the points' starts").fill(-1), done = mem.alloc(Uint8Array, n, 'the points done'), heap = new Heap();
    let starts = 0;
    for (let i = 0; i < n; i++) if (isFrom(i)) { dist[i] = 0; rootOf[i] = i; heap.push(0, i); starts++; }
    if (!starts) ctx.fail('no_starts', `No point matches from: ${s.from}.`);
    while (heap.size) {
      const u = heap.pop(); if (done[u]) continue; done[u] = 1;
      for (const v of nb[u]) {
        if (done[v]) continue;
        const l = Math.hypot(P[v * 3] - P[u * 3], P[v * 3 + 1] - P[u * 3 + 1], P[v * 3 + 2] - P[u * 3 + 2]), d = dist[u] + l * (cost ? (cost[u] + cost[v]) / 2 : 1);
        if (d < dist[v]) { dist[v] = d; len[v] = len[u] + l; parent[v] = u; rootOf[v] = rootOf[u]; heap.push(d, v); }
      }
    }
    const ends = []; let unreached = 0;
    for (let i = 0; i < n; i++) if (isTo(i) && !isFrom(i)) { if (Number.isFinite(dist[i])) ends.push(i); else unreached++; }
    if (!ends.length) ctx.fail('no_routes', unreached ? `None of the ${unreached} end points can be reached from a start.` : `No point matches to: ${s.to} (apart from the starts).`);
    // carry the input's float attributes, except those this op writes
    const written = s.output === 'paths' ? ['cost', 'length', 'source'] : ['parent', 'root', 'source', 'cost', 'length', 'flow', 'depth', 'tip', 'end'];
    const floats = [...g.points.map.values()].filter(a => a.type === 'f32' && a.name !== 'P' && !written.includes(a.name));

    if (s.output === 'paths') {
      // (each end's route is its own polyline, start to end: on a long chain of points that is about n^2 / 2 points in all.
      // Each point's hops from its start, found once along the parents, give their count, held to the node's limits first)
      const hops = mem.alloc(Int32Array, n, "the routes' hops").fill(-1), up = [];
      let total = 0;
      for (const e of ends) {
        let w = e; while (w >= 0 && hops[w] < 0) { up.push(w); w = parent[w]; }
        for (let h = w >= 0 ? hops[w] : -1; up.length;) hops[up.pop()] = ++h;
        total += hops[e] + 1;
      }
      const carried = floats.reduce((t, a) => t + a.size, 0);
      plannedFits(ctx.limits, { points: total, prims: ends.length, vertices: total, values: total * (6 + carried) + ends.length }, `shortestpath (${ends.length} paths, ${total} points in all)`);
      const Pout = [], cs = [], ls = [], srcs = [], polys = [], endOf = [];
      for (const e of ends) {
        const route = []; for (let w = e; w >= 0; w = parent[w]) route.push(w); route.reverse();
        const base = srcs.length; route.forEach(w => { Pout.push(P[w * 3], P[w * 3 + 1], P[w * 3 + 2]); cs.push(dist[w]); ls.push(len[w]); srcs.push(w); });
        polys.push(route.map((_, k) => base + k)); endOf.push(e);
      }
      const out = Geometry.fromPositions(Float32Array.from(Pout));
      for (const a of floats) { const d = new Float32Array(srcs.length * a.size); srcs.forEach((w, k) => { for (let c = 0; c < a.size; c++) d[k * a.size + c] = a.data[w * a.size + c]; }); out.points.set(a.name, 'f32', a.size, d); }
      out.points.set('cost', 'f32', 1, Float32Array.from(cs)); out.points.set('length', 'f32', 1, Float32Array.from(ls)); out.points.set('source', 'i32', 1, Int32Array.from(srcs));
      out.setPolys(polys, false); out.prims.add('end', 'i32', 1).data.set(endOf);
      out.detail = { ...structuredClone(g.detail), shortestpath: { starts, ends: ends.length, unreached, maxCost: Math.max(...ends.map(e => dist[e])), maxLength: Math.max(...ends.map(e => len[e])) } };
      return out;
    }

    // tree: every point on a route, once; flow = ends at or beyond it
    const flow = mem.alloc(Float64Array, n, "the points' flow"), on = mem.alloc(Uint8Array, n, 'the points on a route'), isEnd = mem.alloc(Uint8Array, n, 'the ends');
    for (const e of ends) { isEnd[e] = 1; for (let w = e; w >= 0; w = parent[w]) { flow[w]++; on[w] = 1; } }
    mem.reserve(2 * n, 'the points on a route, in order');
    const order = []; for (let i = 0; i < n; i++) if (on[i]) order.push(i);
    order.sort((a, b) => dist[a] - dist[b]);   // parents before children
    const heir = mem.alloc(Int32Array, n, "the points' heirs").fill(-1), heirFlow = mem.alloc(Float64Array, n, "the heirs' flow").fill(-1), depth = mem.alloc(Int32Array, n, "the points' depths");
    for (const p of order) { const q = parent[p]; if (q >= 0 && flow[p] > heirFlow[q]) { heirFlow[q] = flow[p]; heir[q] = p; } }
    for (const p of order) { const q = parent[p]; depth[p] = q < 0 ? 0 : depth[q] + (heir[q] === p ? 0 : 1); }
    const idx = mem.alloc(Int32Array, n, "the points' new numbers").fill(-1); order.forEach((p, k) => { idx[p] = k; });
    const m = order.length, polys = [], pdepth = [];
    for (const p of order) {
      const q = parent[p];
      if (q >= 0 && heir[q] === p) continue;   // continues its parent's curve
      if (q < 0 && heir[p] < 0) continue;      // a start nothing grew from
      const curve = q >= 0 ? [idx[q]] : [];
      for (let w = p; w >= 0; w = heir[w]) curve.push(idx[w]);
      polys.push(curve); pdepth.push(depth[p]);
    }
    const out = Geometry.fromPositions(Float32Array.from(order.flatMap(p => [P[p * 3], P[p * 3 + 1], P[p * 3 + 2]])));
    for (const a of floats) { const d = new Float32Array(m * a.size); order.forEach((w, k) => { for (let c = 0; c < a.size; c++) d[k * a.size + c] = a.data[w * a.size + c]; }); out.points.set(a.name, 'f32', a.size, d); }
    const col = (f, T = Float32Array) => T.from(order.map(f));
    out.points.set('parent', 'i32', 1, col(p => (parent[p] >= 0 ? idx[parent[p]] : -1), Int32Array));
    out.points.set('root', 'i32', 1, col(p => idx[rootOf[p]], Int32Array));
    out.points.set('source', 'i32', 1, col(p => p, Int32Array));
    out.points.set('cost', 'f32', 1, col(p => dist[p])); out.points.set('length', 'f32', 1, col(p => len[p])); out.points.set('flow', 'f32', 1, col(p => flow[p]));
    out.points.set('depth', 'f32', 1, col(p => depth[p])); out.points.set('tip', 'f32', 1, col(p => (heir[p] < 0 ? 1 : 0))); out.points.set('end', 'f32', 1, col(p => isEnd[p]));
    out.setPolys(polys, false); out.prims.add('depth', 'i32', 1).data.set(pdepth);
    out.detail = { ...structuredClone(g.detail), shortestpath: { starts, ends: ends.length, unreached, points: m, curves: polys.length, maxCost: Math.max(...ends.map(e => dist[e])), maxLength: Math.max(...ends.map(e => len[e])), maxFlow: Math.max(...order.map(p => flow[p])), maxDepth: Math.max(...pdepth) } };
    return out;
  },
};

// routes between points over a height field, each from its nearest start
function routeOverField(ctx, pts, terrain, s) {
  if (!terrain) ctx.fail('missing_input', "over: 'field' needs a second input with a height field.");
  const F = [...terrain.fields.values()].find(f => f.kind === 'height' && f.layers.has(s.layer));
  if (!F) ctx.fail('missing_layer', `The second input has no height field with a '${s.layer}' layer.`);
  const grid = name => ({ nx: F.dims[0], nz: F.dims[1], dx: F.dx, origin: [F.origin[0], F.origin[2]], data: F.layer(name) });
  const H = grid(s.layer), W = s.water ? grid(s.water) : null;
  plannedTerms(ctx.limits, 'shortestpath', [[s.from, pts.pointCount, 'points (from)'], [s.to, pts.pointCount, 'points (to)']], 'Shorter from and to expressions');
  const isFrom = compileElement(parse(s.from), pts.points), isTo = compileElement(parse(s.to), pts.points), P = pts.P;
  const starts = [], ends = [];
  for (let i = 0; i < pts.pointCount; i++) { if (isFrom(i)) starts.push(i); else if (isTo(i)) ends.push(i); }
  if (!starts.length) ctx.fail('no_starts', `No point matches from: ${s.from}.`);
  if (!ends.length) ctx.fail('no_routes', `No point matches to: ${s.to} (apart from the starts).`);
  // (each end's route is a search over the whole field, held to a work budget before any starts: the routes x the field's
  // cells, a cell counted once for every 4 headings its neighbourhood has (each move samples the ground and the water five
  // times; measured, the most this allows takes about two minutes at any reach, the water everywhere))
  const headings = mask(s.reach).length, cells = F.dims[0] * F.dims[1];
  plannedWork(ctx.limits, 'routes', ends.length * cells * headings / 4, { where: 'shortestpath', product: `route-cells (${ends.length} routes over ${F.dims[0]} x ${F.dims[1]} cells, ${headings} headings: ${headings / 4} a cell)`, ask: 'Fewer ends, a coarser field or a smaller reach' });
  const Pout = [], ground = [], road = [], kind = [], polys = [], endA = [], lenA = [], costA = [], gradeA = [];
  for (const e of ends) {
    const ex = P[e * 3], ez = P[e * 3 + 2];
    const st = starts.reduce((b, i) => Math.hypot(P[i * 3] - ex, P[i * 3 + 2] - ez) < Math.hypot(P[b * 3] - ex, P[b * 3 + 2] - ez) ? i : b, starts[0]);
    const res = leastCostRoute(H, [P[st * 3], P[st * 3 + 2]], [ex, ez], { reach: s.reach, maxGrade: s.maxGrade, slopeWeight: s.slopeWeight, steepCost: s.steepCost, bridgeCost: s.bridgeCost, water: W });
    if (!res.ok) continue;
    // (every route's points so far and this one's, held to the node's limits before they are kept)
    const kept = Pout.length / 3 + res.points.length, prims = polys.length + 1;
    plannedFits(ctx.limits, { points: kept, prims, vertices: kept, values: 6 * kept + 4 * prims }, `shortestpath (${prims} routes over the field, ${kept} points)`);
    const pr = profile(res.points, (x, z) => bilinear(H, x, z), { maxGrade: s.maxGrade, tunnelDepth: s.tunnelDepth, clearance: s.clearance, waterLevel: W ? (x, z) => (bilinear(W, x, z) > 0.5 ? s.waterLevel : null) : null });
    const base = Pout.length / 3;
    res.points.forEach(([x, z], k) => { Pout.push(x, pr.road[k], z); ground.push(pr.ground[k]); road.push(pr.road[k]); kind.push(pr.kind[k]); });
    polys.push(res.points.map((_, k) => base + k)); endA.push(e); lenA.push(res.length); costA.push(res.cost); gradeA.push(pr.maxGrade);
  }
  if (!polys.length) ctx.fail('no_routes', 'No end could be reached over the field.');
  const out = Geometry.fromPositions(Float32Array.from(Pout));
  out.setPolys(polys, false);
  out.points.set('ground', 'f32', 1, Float32Array.from(ground)); out.points.set('road', 'f32', 1, Float32Array.from(road)); out.points.set('kind', 'f32', 1, Float32Array.from(kind));
  out.prims.set('end', 'i32', 1, Int32Array.from(endA)); out.prims.set('length', 'f32', 1, Float32Array.from(lenA)); out.prims.set('cost', 'f32', 1, Float32Array.from(costA)); out.prims.set('maxGrade', 'f32', 1, Float32Array.from(gradeA));
  out.detail = { shortestpath: { over: 'field', starts: starts.length, ends: ends.length, routes: polys.length, maxLength: Math.max(...lenA), maxGrade: Math.max(...gradeA), bridges: kind.filter(k => k === 1).length, tunnels: kind.filter(k => k === 2).length } };
  return out;
}

// subdivide: every triangle into four at its edge midpoints (shared edges share their midpoint), so a mesh gets finer and its
// new points all have six neighbours. Float point attributes are interpolated; prim attributes copied to the four children.
const subdivide = {
  name: 'subdivide', version: 1, category: 'modify',
  summary: 'Split every triangle into four at its edge midpoints, levels times: a finer mesh with even edges (for routes, scattering, simulation). Point attributes are interpolated.',
  inputs: { min: 1, max: 1, doc: 'A triangle mesh (other polygons are triangulated as fans first).' },
  settings: { levels: { type: 'int', default: 1, min: 1, max: 4, doc: 'Each level makes four times the triangles.' } },
  reads: ['P', '(float point attribs)'], writes: ['P', '(float point attribs, interpolated)', '(prim attribs, copied)'],
  example: "g.subdivide('finer', surface, { levels: 1 })",
  cook(ctx, [src], s) {
    let g = src;
    for (let level = 0; level < s.levels; level++) {
      const n = g.pointCount, floats = [...g.points.map.values()].filter(a => a.type === 'f32'), tris = [], from = [];
      // (the level's triangles (fans of the closed polygons), four each: held to the node's limits, with their prim
      // attributes, before any is made; then their points, once the edges are known)
      let T = 0; for (let p = 0; p < g.primCount; p++) { const c = g.primStart[p + 1] - g.primStart[p]; if (c >= 3 && g.primClosed[p]) T += c - 2; }
      let primValues = 0, chars = 0;
      for (const at of g.prims.map.values()) { primValues += 4 * T * at.size; if (at.type === 'str') for (const x of at.data) chars += 4 * (typeof x === 'string' ? x.length : 0); }
      plannedFits(ctx.limits, { prims: 4 * T, vertices: 12 * T, values: primValues, chars }, `subdivide (level ${level + 1}: ${4 * T} triangles)`);
      for (let p = 0; p < g.primCount; p++) { const a = g.primStart[p], b = g.primStart[p + 1]; if (b - a < 3 || !g.primClosed[p]) continue; for (let k = a + 1; k + 1 < b; k++) { tris.push([g.vertPoint[a], g.vertPoint[k], g.vertPoint[k + 1]]); from.push(p); } }
      if (!tris.length) ctx.fail('no_polygons', 'subdivide needs closed polygons.');
      const mid = new Map(), pairs = [];
      const midpoint = (u, v) => { const key = u < v ? u * n + v : v * n + u; let m = mid.get(key); if (m === undefined) { m = n + pairs.length; mid.set(key, m); pairs.push([u, v]); } return m; };
      const corners = tris.map(([a, b, c]) => [a, b, c, midpoint(a, b), midpoint(b, c), midpoint(c, a)]);
      const total = n + pairs.length;
      plannedFits(ctx.limits, { points: total, prims: 4 * T, vertices: 12 * T, values: total * floats.reduce((t, a) => t + a.size, 0) + primValues, chars }, `subdivide (level ${level + 1}: ${total} points)`);
      const out = [];
      for (const [a, b, c, ab, bc, ca] of corners) out.push([a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]);
      const next = Geometry.fromPositions(new Float32Array(total * 3));
      for (const at of floats) {
        const d = new Float32Array(total * at.size); d.set(at.data.subarray(0, n * at.size));
        pairs.forEach(([u, v], k) => { for (let c = 0; c < at.size; c++) d[(n + k) * at.size + c] = (at.data[u * at.size + c] + at.data[v * at.size + c]) / 2; });
        if (at.name === 'P') next.points.map.get('P').data.set(d); else next.points.set(at.name, 'f32', at.size, d);
      }
      if (next.points.has('N')) { const N = next.points.data('N'); for (let i = 0; i < total; i++) { const l = Math.hypot(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]) || 1; for (let c = 0; c < 3; c++) N[i * 3 + c] /= l; } }
      next.setPolys(out);
      for (const at of g.prims.map.values()) { const d = new (at.data.constructor)(out.length * at.size); from.forEach((p, t) => { for (let q = 0; q < 4; q++) for (let c = 0; c < at.size; c++) d[(t * 4 + q) * at.size + c] = at.data[p * at.size + c]; }); next.prims.set(at.name, at.type, at.size, d); }
      next.detail = structuredClone(g.detail);
      g = next;
    }
    return g;
  },
};

export default [shortestpath, subdivide];
