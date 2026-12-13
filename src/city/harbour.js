// Harbours: ships' routes over water, kept off the shore, and berths booked so that no two ships ever hold one berth at
// once. Browser-safe (plain arrays), so a page's worker, a bake and a test run the same code.
//
// shoreCost({ nx, nz, dx, origin, data: water (non-zero: water) }, { shoreDist, clearance, penalty, depth, minDepth })
//   -> a cost grid: Infinity on land (and where depth(x, z) < minDepth), 1 in open water, rising to 1 + penalty toward the
//   shore within `clearance` metres (shoreDist(x, z): metres from the shore, positive out at sea).
// seaField(costGrid, goals: [[x, z], ...]) -> { ...grid, dist: Float32Array, goals }: Dijkstra from the goals' cells over the
//   eight neighbours, a move costing its length times the mean of its two cells' costs (Infinity: never entered).
// seaRoute(field, from, { passable(x, z), step, smooth, snap }) -> { points: [[x, z], ...], length, ok, goal }: down the
//   field from `from` to the nearest goal; then shortened (string pulling: a straight line replaces a stretch when every cell
//   it crosses is passable and no costlier than the dearest cell of the stretch, so it keeps the stretch's clearance),
//   rounded (Chaikin) and resampled every `step` m. Every point and every step between is checked against passable() and
//   the field; a rounding that cuts a corner falls back to the straight shortened line. ok is false when `from` cannot
//   reach a goal (then points is [from]).
// routeClear(points, passable, step) -> true when every point along the polyline, every `step` m, is passable.
// createBerths(berths, { gap }) -> { book({ fits, from, duration, latest, prefer }), cancel(b), occupied(id, t), bookings(id),
//   all() }: a calendar per berth. book() finds the earliest window of `duration` s at or after `from` on a berth that
//   fits(berth) accepts (ties: prefer(berth) lowest, then the berth's order) and returns { berth, t0, t1 } or null after
//   `latest`. A berth's bookings never overlap, each kept `gap` s clear of the next (the ship gone before another comes in).
import { MinHeap } from './network.js';
import { chaikin, resample } from './geom2.js';

const cellOf = (G, x, z) => [Math.floor((x - G.origin[0]) / G.dx), Math.floor((z - G.origin[1]) / G.dx)];
const centreOf = (G, i, k) => [G.origin[0] + (i + 0.5) * G.dx, G.origin[1] + (k + 0.5) * G.dx];
const inside = (G, i, k) => i >= 0 && k >= 0 && i < G.nx && k < G.nz;

export function shoreCost(water, { shoreDist = null, clearance = 200, penalty = 8, depth = null, minDepth = 0 } = {}) {
  const { nx, nz } = water, data = new Float32Array(nx * nz);
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
    const c = k * nx + i;
    if (!water.data[c]) { data[c] = Infinity; continue; }
    const [x, z] = centreOf(water, i, k);
    if (depth && depth(x, z) < minDepth) { data[c] = Infinity; continue; }
    const d = shoreDist ? shoreDist(x, z) : clearance;
    const near = Math.max(0, 1 - d / clearance);
    data[c] = 1 + penalty * near * near;
  }
  return { nx, nz, dx: water.dx, origin: water.origin.slice(), data };
}

const N8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
export function seaField(G, goals) {
  const { nx, nz } = G, dist = new Float32Array(nx * nz).fill(Infinity), heap = new MinHeap();
  for (const g of goals) { const [i, k] = cellOf(G, g[0], g[1]); if (!inside(G, i, k)) continue; const c = k * nx + i; if (!(G.data[c] < Infinity)) continue; dist[c] = 0; heap.push(0, c); }
  while (heap.size) {
    const [d, c] = heap.pop(); if (d > dist[c]) continue;
    const i = c % nx, k = (c - i) / nx, cc = G.data[c];
    for (const [a, b] of N8) {
      const ii = i + a, kk = k + b; if (ii < 0 || kk < 0 || ii >= nx || kk >= nz) continue;
      const n = kk * nx + ii, cn = G.data[n]; if (!(cn < Infinity)) continue;
      // (no corner cutting between two land cells)
      if (a && b && !(G.data[k * nx + ii] < Infinity && G.data[kk * nx + i] < Infinity)) continue;
      const nd = Math.fround(d + Math.hypot(a, b) * G.dx * (cc + cn) / 2);   // (as stored: the heap's key is the field's value)
      if (nd < dist[n]) { dist[n] = nd; heap.push(nd, n); }
    }
  }
  return { ...G, dist, goals: goals.map(g => g.slice()) };
}

// the cells a segment crosses (sampled every quarter cell), and the dearest of their costs (Infinity: it leaves the water)
function segMaxCost(F, a, b) {
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.ceil(L / (F.dx * 0.25)));
  let m = 0;
  for (let s = 0; s <= n; s++) { const t = s / n, [i, k] = cellOf(F, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t); if (!inside(F, i, k)) return Infinity; const c = F.data[k * F.nx + i]; if (!(c < Infinity)) return Infinity; if (c > m) m = c; }
  return m;
}
export function routeClear(points, passable, step = 2) {
  for (let i = 0; i < points.length; i++) {
    const a = points[i]; if (!passable(a[0], a[1])) return false;
    if (i + 1 < points.length) { const b = points[i + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.ceil(L / step); for (let s = 1; s < n; s++) { const t = s / n; if (!passable(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)) return false; } }
  }
  return true;
}
export function seaRoute(F, from, { passable = () => true, step = 20, smooth = 3, snap = 4 } = {}) {
  const { nx } = F;
  let [i, k] = cellOf(F, from[0], from[1]);
  // a start on land or just off the grid: the nearest reachable cell within `snap` cells
  if (!inside(F, i, k) || !(F.dist[k * nx + i] < Infinity)) {
    let best = null, bd = Infinity;
    for (let b = -snap; b <= snap; b++) for (let a = -snap; a <= snap; a++) { const ii = i + a, kk = k + b; if (!inside(F, ii, kk) || !(F.dist[kk * nx + ii] < Infinity)) continue; const d = a * a + b * b; if (d < bd) { bd = d; best = [ii, kk]; } }
    if (!best) return { points: [from.slice()], length: 0, ok: false, goal: null };
    [i, k] = best;
  }
  // down the field, cell by cell
  const cells = [[i, k]];
  for (let guard = 0; guard < F.nx * F.nz && F.dist[k * nx + i] > 0; guard++) {
    let bi = -1, bk = -1, bd = F.dist[k * nx + i];
    for (const [a, b] of N8) { const ii = i + a, kk = k + b; if (!inside(F, ii, kk)) continue; const d = F.dist[kk * nx + ii]; if (d < bd) { bd = d; bi = ii; bk = kk; } }
    if (bi < 0) break;
    i = bi; k = bk; cells.push([i, k]);
  }
  // the goal it reached
  const end = centreOf(F, i, k); let goal = F.goals[0] ?? end, gd = Infinity;
  for (const g of F.goals) { const d = Math.hypot(g[0] - end[0], g[1] - end[1]); if (d < gd) { gd = d; goal = g; } }
  const raw = [from.slice(), ...cells.slice(1, -1).map(([a, b]) => centreOf(F, a, b)), goal.slice()];
  const costAt = p => { const [a, b] = cellOf(F, p[0], p[1]); return inside(F, a, b) ? F.data[b * nx + a] : Infinity; };
  // string pulling, keeping clearance: a straight line no dearer than the stretch it replaces
  const pulled = [raw[0]];
  let a = 0;
  while (a < raw.length - 1) {
    let best = a + 1, dear = Math.max(costAt(raw[a]), costAt(raw[a + 1]));
    for (let b = a + 2; b < raw.length; b++) {
      dear = Math.max(dear, costAt(raw[b]));
      if (b - a > 400) break;
      if (segMaxCost(F, raw[a], raw[b]) <= dear * 1.0001 && routeClear([raw[a], raw[b]], passable, F.dx * 0.25)) best = b;
    }
    pulled.push(raw[best]); a = best;
  }
  const ok = p => routeClear(p, passable, Math.min(step, F.dx) * 0.25) && p.every((q, j) => j === 0 || j === p.length - 1 || costAt(q) < Infinity);
  // the smoothest that stays clear: rounded, else the shortened line, else the cells' own chain (which the field keeps off
  // what is not passable)
  let points = resample(chaikin(pulled, smooth), step);
  if (!ok(points)) points = resample(pulled, step);
  if (!ok(points)) points = pulled;
  if (!ok(points)) points = raw;
  let length = 0; for (let j = 1; j < points.length; j++) length += Math.hypot(points[j][0] - points[j - 1][0], points[j][1] - points[j - 1][1]);
  return { points, length, ok: true, goal };
}

export function createBerths(berths, { gap = 0 } = {}) {
  const cal = new Map(berths.map(b => [b.id, []]));   // each berth's bookings, sorted by t0
  const earliest = (list, from, dur) => {
    let t = from;
    for (const b of list) { if (b.t1 + gap <= t) continue; if (b.t0 >= t + dur + gap) break; t = Math.max(t, b.t1 + gap); }
    return t;
  };
  return {
    berths,
    book({ fits = () => true, from = 0, duration, latest = Infinity, prefer = null }) {
      let best = null;
      berths.forEach((b, order) => {
        if (!fits(b)) return;
        const t = earliest(cal.get(b.id), from, duration), p = prefer ? prefer(b) : 0;
        if (t > latest) return;
        if (!best || t < best.t - 1e-9 || (Math.abs(t - best.t) <= 1e-9 && (p < best.p || (p === best.p && order < best.order)))) best = { b, t, p, order };
      });
      if (!best) return null;
      const booking = { berth: best.b, t0: best.t, t1: best.t + duration };
      const list = cal.get(best.b.id); list.push(booking); list.sort((x, y) => x.t0 - y.t0);
      return booking;
    },
    // end a booking early (a ship that leaves sooner) or drop it
    cancel(booking, at = null) { const list = cal.get(booking.berth.id), j = list.indexOf(booking); if (j < 0) return; if (at === null || at <= booking.t0) list.splice(j, 1); else booking.t1 = Math.min(booking.t1, at); },
    occupied(id, t) { return cal.get(id).find(b => b.t0 <= t && t < b.t1) ?? null; },
    bookings(id) { return cal.get(id).slice(); },
    all() { return [...cal.values()].flat(); },
    // bookings that ended before t are forgotten (a long-running page)
    forget(t) { for (const [id, list] of cal) cal.set(id, list.filter(b => b.t1 + gap > t)); },
  };
}
