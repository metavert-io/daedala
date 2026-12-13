// Transit lines from demand on a network: trips from homes to jobs by a gravity model over the network's distances
// (T_ij ~ O_i D_j exp(-d_ij / scale)), loaded onto their shortest paths, then lines laid greedily along the busiest
// corridors: each line starts on the busiest edge not yet served and grows both ways along the busiest continuation that
// does not turn back on itself, until it is long enough or the corridor fades; what it serves is taken off the loads
// before the next. Stops every so far along a line, at junctions where there is one near; a timetable's runs.
// Browser-safe.
import { networkDijkstra } from './network.js';

// zones: points with weights snapped to the network's nodes and merged per node; at most `max`, the heaviest kept
function snapZones(net, pts, use, max) {
  const byNode = new Map();
  for (const p of pts) {
    let best = -1, bd = Infinity;
    for (const r of [60, 200, 600]) {
      for (const e of net.edgesNear(p.x - r, p.z - r, p.x + r, p.z + r)) { if (!use(e)) continue; for (const n of [net.a[e], net.b[e]]) { const d = Math.hypot(net.x[n] - p.x, net.z[n] - p.z); if (d < bd) { bd = d; best = n; } } }
      if (best >= 0) break;
    }
    if (best >= 0) byNode.set(best, (byNode.get(best) ?? 0) + p.w);
  }
  return [...byNode].map(([node, w]) => ({ node, w })).sort((a, b) => b.w - a.w).slice(0, max);
}

// Load trips onto the network: returns { load (per edge), trips, od: [{ o, d, t }] }.
// o.origins / o.dests: [{ x, z, w }]; use(e): edges in use; cost(attr, e): per metre (default 1); scale (m): how far
// people go; zones: at most this many origin and destination zones.
export function demandLoads(net, { origins, dests, use = () => true, cost = null, scale = 1500, zones = 40 } = {}) {
  const O = snapZones(net, origins, use, zones), D = snapZones(net, dests, use, zones);
  const load = new Float64Array(net.a.length), od = [];
  const wsum = D.reduce((s, d) => s + d.w, 0) || 1;
  for (const o of O) {
    const { dist, prev } = networkDijkstra(net, [o.node], (a, e) => (use(e) ? (cost ? cost(a, e) : 1) : Infinity));
    // the origin's trips shared among destinations by attraction (doubly unconstrained enough for laying lines)
    let tot = 0; const share = D.map(d => { const v = isFinite(dist[d.node]) && d.node !== o.node ? d.w * Math.exp(-dist[d.node] / scale) : 0; tot += v; return v; });
    if (tot <= 0) continue;
    D.forEach((d, k) => {
      const t = o.w * share[k] / tot * (tot / wsum > 0 ? 1 : 0); if (t <= 0) return;
      od.push({ o: o.node, d: d.node, t });
      for (let n = d.node; n !== o.node;) { const e = prev[n]; if (e < 0) break; load[e] += t; n = net.other(e, n); }
    });
  }
  return { load, od, trips: od.reduce((s, x) => s + x.t, 0) };
}

// Lay `count` lines along the busiest corridors. Returns [{ nodes, edges, length, served }]: each a simple path.
// minLength / maxLength (m); turn: the sharpest turn allowed at a node (cos of the angle between the way in and out,
// -1 = straight on only... 1 = any); fade: stop growing where the load falls below this share of the line's peak.
export function layLines(net, load, { count = 4, minLength = 1500, maxLength = 6000, use = () => true, turn = -0.2, fade = 0.15, overlap = 0.35 } = {}) {
  const L = Float64Array.from(load), lines = [], used = new Uint8Array(net.a.length);
  const dir = (e, n) => { const m = net.other(e, n), l = net.length(e) || 1; return [(net.x[m] - net.x[n]) / l, (net.z[m] - net.z[n]) / l]; };
  for (let k = 0; k < count; k++) {
    let seed = -1, best = 0;
    for (let e = 0; e < L.length; e++) if (net.live[e] && use(e) && L[e] > best && !used[e]) { best = L[e]; seed = e; }
    if (seed < 0 || best <= 0) break;
    const nodes = [net.a[seed], net.b[seed]], edges = [seed], seen = new Set(nodes);
    let length = net.length(seed);
    // grow from either end in turn, the busier continuation first
    for (let g = 0; g < 4000 && length < maxLength; g++) {
      let grown = false;
      for (const end of [0, 1]) {
        const n = end ? nodes[nodes.length - 1] : nodes[0], eIn = end ? edges[edges.length - 1] : edges[0], din = dir(eIn, n);
        let pick = -1, pl = 0;
        for (const f of net.adj[n]) {
          if (f === eIn || !use(f) || seen.has(net.other(f, n))) continue;
          const d = dir(f, n); if (-(din[0] * d[0] + din[1] * d[1]) < turn) continue;   // (din points back along the line)
          const v = L[f] * (used[f] ? overlap : 1); if (v > pl) { pl = v; pick = f; }
        }
        if (pick < 0 || pl < best * fade) continue;
        const m = net.other(pick, n); seen.add(m); length += net.length(pick); grown = true;
        if (end) { nodes.push(m); edges.push(pick); } else { nodes.unshift(m); edges.unshift(pick); }
        if (length >= maxLength) break;
      }
      if (!grown) break;
    }
    if (length < minLength) { used[seed] = 1; L[seed] = 0; k--; if (lines.length + 1 > count * 4) break; continue; }
    let served = 0; for (const e of edges) { served += L[e]; used[e] = 1; L[e] *= 0.2; }
    lines.push({ nodes, edges, length, served });
  }
  return lines;
}

// Stops along a line every `spacing` metres or so, moved to a junction (a node of degree 3 or more) within `snap` when
// there is one. Returns [{ node, s (m along the line), k (index of the edge it stands at the start of) }], ends included.
export function placeStops(net, line, { spacing = 400, snap = 80 } = {}) {
  const s = [0]; for (let i = 0; i < line.edges.length; i++) s.push(s[i] + net.length(line.edges[i]));
  const total = s[s.length - 1], want = [0];
  const n = Math.max(1, Math.round(total / spacing)); for (let i = 1; i < n; i++) want.push(total * i / n); want.push(total);
  const out = [];
  for (const w of want) {
    let best = -1, bs = Infinity;
    for (let i = 0; i < line.nodes.length; i++) { const d = Math.abs(s[i] - w); if (d > snap && !(w === 0 && i === 0) && !(w === total && i === line.nodes.length - 1)) continue; const score = d - (net.adj[line.nodes[i]].length >= 3 ? snap * 0.6 : 0); if (score < bs) { bs = score; best = i; } }
    if (best < 0) { let bd = Infinity; for (let i = 0; i < s.length; i++) if (Math.abs(s[i] - w) < bd) { bd = Math.abs(s[i] - w); best = i; } }
    if (out.length && out[out.length - 1].k === Math.min(best, line.edges.length)) continue;
    out.push({ node: line.nodes[best], s: s[best], k: Math.min(best, line.edges.length) });
  }
  return out;
}

// A timetable: runs every `headway` s from `first` to `last` (s of the day), each taking `run` s end to end; returns the
// departures in [t0, t1): [{ depart, dir (alternating ends) }]
export function timetable({ headway, first = 6 * 3600, last = 23 * 3600, both = true }, t0, t1) {
  const out = [], day = 86400;
  for (let d = Math.floor(t0 / day) * day; d < t1; d += day) for (let t = first; t <= last; t += headway) { const T = d + t; if (T >= t0 && T < t1) { out.push({ depart: T, dir: 1 }); if (both) out.push({ depart: T, dir: -1 }); } }
  return out;
}
