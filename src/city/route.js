// Least-cost routes over terrain for highways and railways (after Galin et al. 2010, "Procedural generation of roads"):
// Dijkstra over a height-field grid whose edges reach out to a k-cell neighbourhood (smooth headings, not eight), each
// edge costing its length times (1 + slope penalty) plus extra per metre where it crosses water (a bridge) or climbs
// steeper than the route may (a cutting or a tunnel, which the vertical profile then decides). The profile is the road's
// own height along the route: as close to the ground as the grade limit allows, with bridges over water. Where the road
// runs deeper than tunnelDepth below the ground it is a tunnel, higher than viaduct above it (or over water) a bridge.
// Browser-safe.
import { MinHeap } from './network.js';

// A grid: { nx, nz, dx, origin: [x0, z0], data } (cell centres at origin + (i + 0.5) dx), as the world pack's fields.
export function bilinear(G, x, z) {
  const fx = (x - G.origin[0]) / G.dx - 0.5, fz = (z - G.origin[1]) / G.dx - 0.5;
  const i = Math.max(0, Math.min(G.nx - 2, Math.floor(fx))), k = Math.max(0, Math.min(G.nz - 2, Math.floor(fz)));
  const tx = Math.max(0, Math.min(1, fx - i)), tz = Math.max(0, Math.min(1, fz - k)), d = G.data, n = G.nx;
  return (d[k * n + i] * (1 - tx) + d[k * n + i + 1] * tx) * (1 - tz) + (d[(k + 1) * n + i] * (1 - tx) + d[(k + 1) * n + i + 1] * tx) * tz;
}

// the neighbourhood: every (di, dk) with |di|, |dk| <= k and gcd 1 (so no two moves point the same way)
export function mask(k) {
  const gcd = (a, b) => (b ? gcd(b, a % b) : Math.abs(a)), out = [];
  for (let a = -k; a <= k; a++) for (let b = -k; b <= k; b++) if ((a || b) && gcd(Math.abs(a), Math.abs(b)) === 1) out.push([a, b]);
  return out;
}

export const ROUTE_DEFAULTS = { reach: 3, maxGrade: 0.06, slopeWeight: 8, steepCost: 6, water: null, bridgeCost: 4, cost: null, avoid: null, samples: 4, box: null };

// The cost of the move (a, b) from cell (i, k): its length times (1 + slopeWeight * grade), plus steepCost per metre (up to
// 4x as the grade doubles) where steeper than maxGrade, bridgeCost per metre over water and the extra cost grid; Infinity
// where avoid() says no.
export function edgeCost(H, i, k, a, b, o) {
  const { nx, dx } = H, h = H.data, x0 = H.origin[0], z0 = H.origin[1];
  const u = k * nx + i, v = (k + b) * nx + i + a, L = Math.hypot(a, b) * dx, g = Math.abs(h[v] - h[u]) / L;
  let c = L * (1 + o.slopeWeight * g) + (g > o.maxGrade ? L * o.steepCost * Math.min(4, g / o.maxGrade) : 0);
  let wet = 0, extra = 0;
  for (let q = 0; q <= o.samples; q++) {
    const f = q / o.samples, pi = Math.round(i + a * f), pk = Math.round(k + b * f), j = pk * nx + pi;
    if (o.water && o.water.data[j] > 0) wet++;
    if (o.cost) extra += o.cost.data[j];
    if (o.avoid && o.avoid(x0 + (pi + 0.5) * dx, z0 + (pk + 0.5) * dx)) return Infinity;
  }
  return c + L * (wet / (o.samples + 1)) * o.bridgeCost + L * extra / (o.samples + 1);
}

// Route from (x0, z0) to (x1, z1) over a height grid. Options:
//   reach (k for the neighbourhood, default 3), maxGrade (m/m, default 0.06), slopeWeight (default 8), steepCost (extra per
//   metre steeper than maxGrade, default 6, scaled by how much steeper), water (grid: > 0 water; or null), bridgeCost (extra per metre over water,
//   default 4), cost (grid of extra cost per metre, optional: e.g. avoid towns), avoid ((x, z) => true to forbid),
//   samples (per edge, for water and cost, default 4).
// Returns { ok, cost, cells: [[i, k]], points: [[x, z]] (cell centres), length }.
export function leastCostRoute(H, from, to, o = {}) {
  const P = { ...ROUTE_DEFAULTS, ...o }, { reach, box } = P;
  const { nx, nz, dx } = H, x0 = H.origin[0], z0 = H.origin[1], h = H.data;
  const cell = (x, z) => [Math.max(0, Math.min(nx - 1, Math.floor((x - x0) / dx))), Math.max(0, Math.min(nz - 1, Math.floor((z - z0) / dx)))];
  const [si, sk] = cell(from[0], from[1]), [ti, tk] = cell(to[0], to[1]);
  // optional window (cells) to keep big grids quick: [i0, k0, i1, k1]
  const [bi0, bk0, bi1, bk1] = box ?? [0, 0, nx - 1, nz - 1];
  const M = mask(reach), N = nx * nz, dist = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1), done = new Uint8Array(N);
  const heap = new MinHeap(), s = sk * nx + si, t = tk * nx + ti;
  const cx = i => x0 + (i + 0.5) * dx, cz = k => z0 + (k + 0.5) * dx;
  dist[s] = 0; heap.push(0, s);
  // A*: the straight-line distance is a lower bound (every edge costs at least its length)
  const hx = (i, k) => Math.hypot(i - ti, k - tk) * dx;
  heap.k[0] = hx(si, sk);
  while (heap.size) {
    const [, u] = heap.pop(); if (done[u]) continue; done[u] = 1;
    if (u === t) break;
    const ui = u % nx, uk = (u - ui) / nx;
    for (const [a, b] of M) {
      const vi = ui + a, vk = uk + b;
      if (vi < bi0 || vk < bk0 || vi > bi1 || vk > bk1) continue;
      const v = vk * nx + vi; if (done[v]) continue;
      const c = edgeCost(H, ui, uk, a, b, P); if (!Number.isFinite(c)) continue;
      const nd = dist[u] + c;
      if (nd < dist[v]) { dist[v] = nd; prev[v] = u; heap.push(nd + hx(vi, vk), v); }
    }
  }
  if (!Number.isFinite(dist[t])) return { ok: false, cost: Infinity, cells: [], points: [], length: 0 };
  const cells = []; for (let w = t; w >= 0; w = prev[w]) cells.push([w % nx, Math.floor(w / nx)]);
  cells.reverse();
  const points = cells.map(([i, k]) => [cx(i), cz(k)]);
  points[0] = [from[0], from[1]]; points[points.length - 1] = [to[0], to[1]];
  let length = 0; for (let q = 1; q < points.length; q++) length += Math.hypot(points[q][0] - points[q - 1][0], points[q][1] - points[q - 1][1]);
  return { ok: true, cost: dist[t], cells, points, length };
}

// The road's height along a polyline: as near the ground as the grade allows; over water at least clearance above it.
// ground: (x, z) => height; waterLevel: (x, z) => level or null (dry). Returns { s, ground, road, kind } per point, kind
// 0 on the ground (cut or fill under cutDepth), 1 bridge (over water or higher than viaduct above ground), 2 tunnel
// (deeper than tunnelDepth below ground).
export function profile(pts, ground, { maxGrade = 0.06, waterLevel = null, clearance = 8, tunnelDepth = 14, viaduct = 12, iterations = 60 } = {}) {
  const n = pts.length, s = new Float64Array(n), g = new Float64Array(n), floor = new Float64Array(n).fill(-Infinity), wet = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (i) s[i] = s[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    g[i] = ground(pts[i][0], pts[i][1]);
    const w = waterLevel ? waterLevel(pts[i][0], pts[i][1]) : null;
    if (w !== null && w !== undefined && w > g[i] - 0.01) { floor[i] = w + clearance; wet[i] = 1; }
  }
  // the bridge deck rises to its clearance a little before and after the water
  const r = Float64Array.from(g, (v, i) => Math.max(v, floor[i]));
  const clampPasses = () => {
    for (let i = 1; i < n; i++) { const d = maxGrade * (s[i] - s[i - 1]); r[i] = Math.min(Math.max(r[i], r[i - 1] - d), r[i - 1] + d); r[i] = Math.max(r[i], floor[i]); }
    for (let i = n - 2; i >= 0; i--) { const d = maxGrade * (s[i + 1] - s[i]); r[i] = Math.min(Math.max(r[i], r[i + 1] - d), r[i + 1] + d); r[i] = Math.max(r[i], floor[i]); }
  };
  for (let it = 0; it < iterations; it++) {
    clampPasses();
    // relax toward the ground (half way), keeping the floor
    for (let i = 0; i < n; i++) r[i] = Math.max(floor[i], r[i] + 0.5 * (g[i] - r[i]));
  }
  clampPasses(); clampPasses();
  // the ends stay on the ground where the grade allows
  const kind = new Uint8Array(n);
  for (let i = 0; i < n; i++) kind[i] = wet[i] || r[i] - g[i] > viaduct ? 1 : g[i] - r[i] > tunnelDepth ? 2 : 0;
  // runs of one kind shorter than three points join their surroundings (no 20 m tunnels)
  for (let i = 1; i + 1 < n; i++) if (kind[i] !== kind[i - 1] && kind[i] !== kind[i + 1] && kind[i - 1] === kind[i + 1]) kind[i] = kind[i - 1];
  let maxG = 0; for (let i = 1; i < n; i++) maxG = Math.max(maxG, Math.abs(r[i] - r[i - 1]) / Math.max(1e-9, s[i] - s[i - 1]));
  return { s: Array.from(s), ground: Array.from(g), road: Array.from(r), kind: Array.from(kind), maxGrade: maxG };
}
