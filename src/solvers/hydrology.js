// Hydrology of a height field, plain JavaScript (Node and pages): depressions filled to their spill level, flow routed to
// the sea, drainage and discharge, rivers as curves with their width and depth from the discharge, lakes as outlines, the
// coastline, and distance fields.
//
// - priorityFlood: Barnes, Lehman and Mulla (2014), "Priority-flood: An optimal depression-filling and watershed-labeling
//   algorithm for digital elevation models" (Priority-Flood+epsilon): outlets seed a priority queue; cells are visited
//   lowest first, each raised to at least the cell that reached it. Gives the plain fill (lakes level, at the height of
//   their spill point), an epsilon-filled surface (every cell drains), and the visiting order (a topological order of the
//   flow: receivers always come before their donors).
// - Rivers: steepest descent (D8) on the epsilon-filled surface; drainage accumulated in reverse visiting order; Strahler
//   orders; reaches between confluences traced to their mouth. Hydraulic geometry after Leopold and Maddock (1953):
//   bankfull width w = 4.0 Qb^0.5 and depth d = 0.35 Qb^0.4 (m, Qb in m^3/s), Qb = bankfull = 4 x mean annual flow.
// - Lakes: connected cells under the plain fill (not sea), with their level, area, deepest point, outline and spill point.
// - contours: marching squares, linear interpolation along cell edges, segments joined into polylines (closed when they
//   close, open where they meet the grid's edge).
// - distance: exact Euclidean distance transform (Felzenszwalb and Huttenlocher 2012).
export const D8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]];

class Heap {
  constructor(cap) { this.k = new Float64Array(cap); this.v = new Int32Array(cap); this.s = new Float64Array(cap); this.n = 0; this.seq = 0; }
  // ties broken by insertion order (FIFO), which keeps flats draining toward where they were entered
  push(key, val) {
    let i = this.n++; const { k, v, s } = this; const q = this.seq++;
    while (i > 0) { const p = (i - 1) >> 1; if (k[p] < key || (k[p] === key && s[p] < q)) break; k[i] = k[p]; v[i] = v[p]; s[i] = s[p]; i = p; }
    k[i] = key; v[i] = val; s[i] = q;
  }
  pop() {
    const { k, v, s } = this, top = v[0], n = --this.n; if (n === 0) return top;
    const key = k[n], val = v[n], sq = s[n]; let i = 0;
    for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && (k[c + 1] < k[c] || (k[c + 1] === k[c] && s[c + 1] < s[c]))) c++; if (k[c] > key || (k[c] === key && s[c] > sq)) break; k[i] = k[c]; v[i] = v[c]; s[i] = s[c]; i = c; }
    k[i] = key; v[i] = val; s[i] = sq; return top;
  }
}

// outlet(i) -> true where water leaves (the sea, the grid's edge...). eps: rise per cell on flats and over lakes (m).
export function priorityFlood({ nx, nz, height, outlet, eps = 1e-5 }) {
  const N = nx * nz, W = new Float64Array(N), W0 = new Float32Array(N), order = new Int32Array(N), parent = new Int32Array(N).fill(-1), seen = new Uint8Array(N);
  const heap = new Heap(N); let n = 0;
  for (let i = 0; i < N; i++) if (outlet(i)) { W[i] = height[i]; W0[i] = height[i]; seen[i] = 1; heap.push(W[i], i); }
  // (no outlet: the lowest cell drains. Its height found in a loop: spread into Math.min, a field of more than about 120,000
  // cells overflows the stack)
  if (!heap.n) { let m = Infinity; for (let i = 0; i < height.length; i++) m = Math.min(m, height[i]); const lo = height.indexOf(m); W[lo] = height[lo]; W0[lo] = height[lo]; seen[lo] = 1; heap.push(W[lo], lo); }
  while (heap.n) {
    const c = heap.pop(); order[n++] = c;
    const x = c % nx, z = (c - x) / nx;
    for (let d = 0; d < 8; d++) {
      const xx = x + D8[d][0], zz = z + D8[d][1]; if (xx < 0 || zz < 0 || xx >= nx || zz >= nz) continue;
      const j = zz * nx + xx; if (seen[j]) continue;
      seen[j] = 1; parent[j] = c;
      W[j] = Math.max(height[j], W[c] + eps); W0[j] = Math.max(height[j], W0[c]);
      heap.push(W[j], j);
    }
  }
  return { filled: W0, route: W, order, parent };
}

// receivers by steepest descent on the routing surface (cell index, -1 at outlets); drainage accumulated in reverse order
export function routeFlow({ nx, nz, dx, route, order, outlet, weight = null }) {
  const N = nx * nz, rcv = new Int32Array(N).fill(-1), area = new Float64Array(N), cell = dx * dx;
  for (let i = 0; i < N; i++) {
    if (outlet(i)) continue;
    const x = i % nx, z = (i - x) / nx; let best = 0, b = -1;
    for (let d = 0; d < 8; d++) {
      const xx = x + D8[d][0], zz = z + D8[d][1]; if (xx < 0 || zz < 0 || xx >= nx || zz >= nz) continue;
      const j = zz * nx + xx, s = (route[i] - route[j]) / (d < 4 ? 1 : Math.SQRT2);
      if (s > best) { best = s; b = j; }
    }
    rcv[i] = b;
  }
  for (let i = 0; i < N; i++) area[i] = cell * (weight ? weight[i] : 1);
  for (let q = N - 1; q >= 0; q--) { const i = order[q], r = rcv[i]; if (r >= 0) area[r] += area[i]; }
  return { receiver: rcv, area };
}

export const hydraulicGeometry = (Q, bankfull = 4) => { const Qb = Math.max(0, Q) * bankfull; return { width: 4.0 * Math.sqrt(Qb), depth: 0.35 * Math.pow(Qb, 0.4) }; };

// Strahler order of the channel cells (channel(i) true), 0 elsewhere
export function strahler({ order, receiver, channel }) {
  const N = order.length, so = new Uint8Array(N), top = new Uint8Array(N), cnt = new Uint8Array(N);
  for (let q = N - 1; q >= 0; q--) {
    const i = order[q]; if (!channel(i)) continue;
    so[i] = top[i] === 0 ? 1 : cnt[i] >= 2 ? top[i] + 1 : top[i];
    const r = receiver[i]; if (r < 0 || !channel(r)) continue;
    if (so[i] > top[r]) { top[r] = so[i]; cnt[r] = 1; } else if (so[i] === top[r]) cnt[r]++;
  }
  return so;
}

// River reaches: from each source (a channel cell no channel drains into) or confluence downstream to the next confluence or
// the mouth. Points at cell centres (y = the routing surface); Q per point; orders; `to` the reach below.
export function traceRivers({ nx, nz, dx, origin = [0, 0], route, receiver, discharge, order: strOrder, channel, mouthKind = () => 'edge', smooth = 2 }) {
  const N = nx * nz, donors = new Uint8Array(N);
  for (let i = 0; i < N; i++) if (channel(i) && receiver[i] >= 0 && channel(receiver[i])) donors[receiver[i]]++;
  // a reach starts at a source (no channel drains into it) or a confluence (two or more do) and runs down to the next
  // confluence (shared with the reach starting there) or out of the channels (the mouth)
  const startOf = new Int32Array(N).fill(-1), reaches = [];
  for (let h = 0; h < N; h++) {
    if (!channel(h) || donors[h] === 1) continue;
    const cells = [h]; let c = h;
    for (;;) { const r = receiver[c]; if (r < 0 || !channel(r)) break; cells.push(r); if (donors[r] >= 2) break; c = r; }
    startOf[h] = reaches.length; reaches.push({ id: reaches.length, cells, end: cells[cells.length - 1] });
  }
  const cx = i => origin[0] + ((i % nx) + 0.5) * dx, cz = i => origin[1] + (Math.floor(i / nx) + 0.5) * dx;
  const out = reaches.map(r => {
    const P = [], Q = [], O = [];
    for (const i of r.cells) { P.push([cx(i), route[i], cz(i)]); Q.push(discharge[i]); O.push(strOrder[i]); }
    return { id: r.id, cells: r.cells, P, Q, order: O[0], last: r.end };
  });
  // the reach each flows into: the one that starts at its last cell (a confluence), or none (it leaves the channels)
  for (const r of out) {
    const s0 = startOf[r.last]; r.to = s0 >= 0 && s0 !== r.id ? s0 : -1;
    r.mouth = r.to >= 0 ? 'river' : mouthKind(r.last, receiver[r.last]);
  }
  // smooth the plan form (Chaikin), keeping the ends; heights and flows interpolated along
  for (const r of out) {
    let P = r.P, Q = r.Q;
    for (let it = 0; it < smooth && P.length > 2; it++) {
      const NP = [P[0]], NQ = [Q[0]];
      for (let k = 0; k + 1 < P.length; k++) { const a = P[k], b = P[k + 1]; NP.push(a.map((v, c) => 0.75 * v + 0.25 * b[c]), a.map((v, c) => 0.25 * v + 0.75 * b[c])); NQ.push(0.75 * Q[k] + 0.25 * Q[k + 1], 0.25 * Q[k] + 0.75 * Q[k + 1]); }
      NP.push(P[P.length - 1]); NQ.push(Q[Q.length - 1]); P = NP; Q = NQ;
    }
    // water never runs uphill
    for (let k = 1; k < P.length; k++) P[k][1] = Math.min(P[k][1], P[k - 1][1]);
    r.P = P; r.Q = Q;
    let len = 0; for (let k = 1; k < P.length; k++) len += Math.hypot(P[k][0] - P[k - 1][0], P[k][2] - P[k - 1][2]);
    r.length = len;
  }
  return out;
}

// Marching squares over cell-centre values: polylines where the field crosses `level`. Each is { closed, points: [[x, z]...] }.
export function contours({ nx, nz, dx, origin = [0, 0], values, level }) {
  const X = i => origin[0] + (i + 0.5) * dx, Z = k => origin[1] + (k + 0.5) * dx;
  const v = (i, k) => values[k * nx + i] - level;
  // edges of the dual grid: horizontal edge (i, k)-(i+1, k) has id 2 (k nx + i), vertical (i, k)-(i, k+1) has id 2 (k nx + i) + 1
  const pt = new Map(), segs = new Map();
  const edgePoint = (id) => {
    if (pt.has(id)) return pt.get(id);
    const c = id >> 1, i = c % nx, k = (c - i) / nx, a = v(i, k), b = id & 1 ? v(i, k + 1) : v(i + 1, k), t = a / (a - b);
    const p = id & 1 ? [X(i), Z(k) + t * dx] : [X(i) + t * dx, Z(k)];
    pt.set(id, p); return p;
  };
  const link = (e1, e2) => { if (!segs.has(e1)) segs.set(e1, []); if (!segs.has(e2)) segs.set(e2, []); segs.get(e1).push(e2); segs.get(e2).push(e1); };
  for (let k = 0; k + 1 < nz; k++) for (let i = 0; i + 1 < nx; i++) {
    const a = v(i, k) > 0, b = v(i + 1, k) > 0, c = v(i + 1, k + 1) > 0, d = v(i, k + 1) > 0, code = (a ? 1 : 0) | (b ? 2 : 0) | (c ? 4 : 0) | (d ? 8 : 0);
    if (code === 0 || code === 15) continue;
    const top = 2 * (k * nx + i), bottom = 2 * ((k + 1) * nx + i), left = 2 * (k * nx + i) + 1, right = 2 * (k * nx + i + 1) + 1;
    const centre = (v(i, k) + v(i + 1, k) + v(i + 1, k + 1) + v(i, k + 1)) > 0;
    switch (code) {
      case 1: case 14: link(left, top); break;
      case 2: case 13: link(top, right); break;
      case 3: case 12: link(left, right); break;
      case 4: case 11: link(right, bottom); break;
      case 6: case 9: link(top, bottom); break;
      case 7: case 8: link(left, bottom); break;
      case 5: if (centre) { link(left, bottom); link(top, right); } else { link(left, top); link(right, bottom); } break;
      case 10: if (centre) { link(left, top); link(right, bottom); } else { link(top, right); link(left, bottom); } break;
    }
  }
  const used = new Set(), lines = [];
  const walk = (start) => {
    const ids = [start]; used.add(start); let prev = -1, cur = start;
    for (;;) { const nb = (segs.get(cur) ?? []).find(e => e !== prev && !used.has(e)); if (nb === undefined) break; ids.push(nb); used.add(nb); prev = cur; cur = nb; }
    return ids;
  };
  // open lines first (their ends have one neighbour), then the loops
  for (const [e, nb] of segs) if (nb.length === 1 && !used.has(e)) { const ids = walk(e); lines.push({ closed: false, points: ids.map(edgePoint) }); }
  for (const [e] of segs) if (!used.has(e)) { const ids = walk(e); lines.push({ closed: true, points: ids.map(edgePoint) }); }
  return lines;
}

// Exact Euclidean distance (m) from every cell centre to the nearest cell where mask is set (Felzenszwalb and Huttenlocher)
export function distance({ nx, nz, dx, mask }) {
  const INF = 1e20, N = nx * nz, f = new Float64Array(N);
  for (let i = 0; i < N; i++) f[i] = mask[i] ? 0 : INF;
  const n = Math.max(nx, nz), v = new Int32Array(n), z = new Float64Array(n + 1), g = new Float64Array(n), d = new Float64Array(n);
  const dt1 = (len) => {
    let k = 0; v[0] = 0; z[0] = -INF; z[1] = INF;
    for (let q = 1; q < len; q++) {
      let s; for (;;) { s = ((g[q] + q * q) - (g[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); if (s <= z[k] && k > 0) k--; else break; }
      if (s <= z[k]) { v[0] = q; z[0] = -INF; z[1] = INF; k = 0; continue; }
      k++; v[k] = q; z[k] = s; z[k + 1] = INF;
    }
    k = 0; for (let q = 0; q < len; q++) { while (z[k + 1] < q) k++; d[q] = (q - v[k]) ** 2 + g[v[k]]; }
  };
  for (let i = 0; i < nx; i++) { for (let k = 0; k < nz; k++) g[k] = f[k * nx + i]; dt1(nz); for (let k = 0; k < nz; k++) f[k * nx + i] = d[k]; }
  for (let k = 0; k < nz; k++) { for (let i = 0; i < nx; i++) g[i] = f[k * nx + i]; dt1(nx); for (let i = 0; i < nx; i++) f[k * nx + i] = d[i]; }
  const out = new Float32Array(N); for (let i = 0; i < N; i++) out[i] = Math.sqrt(f[i]) * dx;
  return out;
}

// Lakes: connected cells (8-neighbour) deeper than minDepth under the plain fill, not in the sea
export function findLakes({ nx, nz, dx, origin = [0, 0], height, filled, sea, minDepth = 0.25, minCells = 4, receiver = null }) {
  const N = nx * nz, label = new Int32Array(N).fill(-1), lakes = [];
  for (let s = 0; s < N; s++) {
    if (label[s] >= 0 || sea(s) || filled[s] - height[s] <= minDepth) continue;
    const id = lakes.length, stack = [s], cells = []; label[s] = id; let deepest = 0;
    while (stack.length) {
      const c = stack.pop(); cells.push(c); deepest = Math.max(deepest, filled[c] - height[c]);
      const x = c % nx, z = (c - x) / nx;
      for (const [a, b] of D8) { const xx = x + a, zz = z + b; if (xx < 0 || zz < 0 || xx >= nx || zz >= nz) continue; const j = zz * nx + xx; if (label[j] >= 0 || sea(j) || filled[j] - height[j] <= minDepth) continue; label[j] = id; stack.push(j); }
    }
    let level = 0; for (const c of cells) level = Math.max(level, filled[c]);
    lakes.push({ id, cells, level, area: cells.length * dx * dx, maxDepth: deepest });
  }
  const keep = lakes.filter(l => l.cells.length >= minCells);
  for (const l of lakes) if (l.cells.length < minCells) for (const c of l.cells) label[c] = -1;
  keep.forEach((l, k) => { for (const c of l.cells) label[c] = k; l.id = k; });
  for (const l of keep) {
    // outline: the mask's 0.5 contour over a window round the lake; the longest loop is the shore
    let x0 = nx, x1 = 0, z0 = nz, z1 = 0; for (const c of l.cells) { const x = c % nx, z = (c - x) / nx; x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
    // (a margin round the lake, past the grid's edge if need be, so a lake touching the edge still gets a closed outline)
    x0 -= 2; z0 -= 2; x1 += 2; z1 += 2;
    const wx = x1 - x0 + 1, wz = z1 - z0 + 1, m = new Float32Array(wx * wz);
    for (const c of l.cells) { const x = c % nx, z = (c - x) / nx; m[(z - z0) * wx + (x - x0)] = 1; }
    const lines = contours({ nx: wx, nz: wz, dx, origin: [origin[0] + x0 * dx, origin[1] + z0 * dx], values: m, level: 0.5 }).filter(q => q.closed).sort((a, b) => b.points.length - a.points.length);
    l.ring = lines[0]?.points ?? [];
    l.holes = lines.slice(1).map(q => q.points);
    // the spill point: the lake cell whose receiver leaves the lake
    l.outlet = null;
    if (receiver) for (const c of l.cells) { const r = receiver[c]; if (r < 0 || label[r] !== l.id) { l.outlet = [origin[0] + ((c % nx) + 0.5) * dx, origin[1] + (Math.floor(c / nx) + 0.5) * dx]; break; } }
  }
  return { lakes: keep, label };
}

const YEAR = 3.15576e7;
// Everything at once: hydrology({ nx, nz, dx, origin, height, seaLevel, rain (mm/yr per cell or a number), runoff (share of
// rain that runs off), edges (true: the grid's edge cells are outlets too), inflows: [{ cell, Q (m^3/s) }] (rivers entering
// from beyond the grid), minQ (m^3/s for a river), minLakeDepth, bankfull, smooth })
export function hydrology(o) {
  const { nx, nz, dx } = o, N = nx * nz, origin = o.origin ?? [0, 0], sea = o.seaLevel ?? 0, height = o.height, edges = o.edges ?? true;
  const isSea = i => height[i] < sea;
  const isEdge = i => { const x = i % nx, z = (i - x) / nx; return x === 0 || z === 0 || x === nx - 1 || z === nz - 1; };
  const outlet = i => isSea(i) || (edges && isEdge(i));
  const pf = priorityFlood({ nx, nz, height, outlet, eps: o.eps ?? 1e-4 });
  const runoff = o.runoff ?? 0.5, rainAt = typeof o.rain === 'number' || o.rain == null ? () => (o.rain ?? 1000) : i => o.rain[i];
  const weight = new Float32Array(N); for (let i = 0; i < N; i++) weight[i] = rainAt(i) / 1000 * runoff;   // m/yr of runoff
  const rf = routeFlow({ nx, nz, dx, route: pf.route, order: pf.order, outlet, weight });
  const discharge = new Float32Array(N); for (let i = 0; i < N; i++) discharge[i] = rf.area[i] / YEAR;
  // rivers from beyond the grid: their flow added down their path
  for (const f of o.inflows ?? []) { let c = f.cell, guard = 0; while (c >= 0 && guard++ < N) { discharge[c] += f.Q; c = rf.receiver[c]; } }
  const { lakes, label } = findLakes({ nx, nz, dx, origin, height, filled: pf.filled, sea: isSea, minDepth: o.minLakeDepth ?? 0.25, receiver: rf.receiver });
  const minQ = o.minQ ?? 0.5;
  const channel = i => discharge[i] >= minQ && !isSea(i) && label[i] < 0;
  const so = strahler({ order: pf.order, receiver: rf.receiver, channel });
  const mouthKind = (c, r) => (r < 0 ? 'edge' : isSea(r) ? 'sea' : label[r] >= 0 ? 'lake' : 'edge');
  const reaches = traceRivers({ nx, nz, dx, origin, route: pf.route, receiver: rf.receiver, discharge, order: so, channel, mouthKind, smooth: o.smooth ?? 2 });
  const bf = o.bankfull ?? 4;
  for (const r of reaches) { r.width = r.Q.map(q => hydraulicGeometry(q, bf).width); r.depth = r.Q.map(q => hydraulicGeometry(q, bf).depth); }
  return { ...pf, receiver: rf.receiver, area: rf.area, discharge, strahler: so, lakes, lakeLabel: label, rivers: reaches, isSea, outlet };
}
