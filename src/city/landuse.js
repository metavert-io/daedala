// Land value and growth through time (after Weber, Mueller, Wonka & Gross 2009, "Interactive geometric simulation of 4D
// cities"): a street's importance is its betweenness (how many shortest trips pass along it, Brandes 2001); a lot's value
// for each use sums its access (betweenness and distance to the centre over the streets), water, view, slope and nuisance;
// each year the city wants so much floor space of each use, and the best lots for a use are built on, or rebuilt denser
// when their value has outgrown what stands there. Zones painted on lots fix their use. Browser-safe.
import { networkDijkstra, MinHeap } from './network.js';
import { rng } from '../rand.js';

// What betweenness holds while it runs, in 4-byte words (for a caller that counts it, geo/limits.js nodeMemory): its five
// Float64 arrays and a list of predecessors a node slot, a flag a node slot for each search, and an edge slot's total; the
// predecessors (two a node at most from each of its edges), the order and the heap of each search, about 24 an edge
export const betweennessWords = net => 16 * net.x.length + 2 * net.a.length + 24 * net.edgeCount;

// Betweenness centrality of a network's nodes and edges (Brandes 2001), shortest paths by length x weight(attr).
// samples: use that many random sources (scaled up to all), 0 for exact. Pairs counted once (undirected).
export function betweenness(net, { samples = 0, weight = null, seed = 1 } = {}) {
  const nodes = net.nodes(), N = net.x.length, nb = new Float64Array(N), eb = new Float64Array(net.a.length);
  let sources = nodes;
  if (samples > 0 && samples < nodes.length) { const r = rng(seed), pool = nodes.slice(); sources = []; for (let i = 0; i < samples; i++) { const k = Math.floor(r() * pool.length); sources.push(pool[k]); pool.splice(k, 1); } }
  const scale = nodes.length / sources.length;
  const dist = new Float64Array(N), sigma = new Float64Array(N), delta = new Float64Array(N);
  const preds = Array.from({ length: N }, () => []);
  for (const s of sources) {
    for (const v of nodes) { dist[v] = Infinity; sigma[v] = 0; delta[v] = 0; preds[v].length = 0; }
    dist[s] = 0; sigma[s] = 1;
    const order = [], heap = new MinHeap(); heap.push(0, s);
    const done = new Uint8Array(N);
    while (heap.size) {
      const [d, u] = heap.pop(); if (done[u]) continue; done[u] = 1; order.push(u);
      for (const e of net.adj[u]) {
        const v = net.other(e, u), w = net.length(e) * (weight ? weight(net.attr[e]) : 1), nd = d + w;
        if (nd < dist[v] - 1e-9) { dist[v] = nd; sigma[v] = sigma[u]; preds[v].length = 0; preds[v].push([u, e]); heap.push(nd, v); }
        else if (Math.abs(nd - dist[v]) <= 1e-9) { sigma[v] += sigma[u]; preds[v].push([u, e]); }
      }
    }
    for (let i = order.length - 1; i >= 0; i--) {
      const w = order[i];
      for (const [u, e] of preds[w]) { const c = sigma[u] / sigma[w] * (1 + delta[w]); eb[e] += c; delta[u] += c; }
      if (w !== s) nb[w] += delta[w];
    }
  }
  // each pair was counted from both ends
  for (let i = 0; i < N; i++) nb[i] *= scale / 2;
  for (let e = 0; e < eb.length; e++) eb[e] *= scale / 2;
  return { node: nb, edge: eb };
}

// network distance from a set of nodes to every node (metres), and to a point: the nearest node's distance plus the
// straight bit to it
export function networkDistance(net, sources) { return networkDijkstra(net, sources).dist; }

// A lot's value from factors: [{ f: lot => 0..1, w }]: the weighted mean of the goods (w > 0) less the weighted nuisances
// (w < 0, as a share of the goods' weight), kept in 0..1.
export function valueOf(lot, factors) {
  let good = 0, bad = 0, wg = 0;
  for (const { f, w } of factors) { if (w > 0) { good += w * f(lot); wg += w; } else bad += -w * f(lot); }
  return wg > 0 ? Math.max(0, Math.min(1, (good - bad) / wg)) : 0;
}

// Growth. Options:
//   lots: [{ id?, area (m²), from (year it can be built on), until? (year it is lost, e.g. a road cut through), zone? (a
//     use it must have, or 'none' to stay empty) }];
//   uses: [names] in order of priority;
//   score(lot, use, year) -> 0..1, the lot's value for that use then;
//   demand(use, year) -> floor area (m²) wanted;
//   storeys(lot, use, value, year) -> storeys a building put up now would have;
//   coverage(use) -> share of the lot built over (default 0.6);
//   start, end, step (years); rebuildFactor (a building is replaced when a new one would have this many times its floor
//   area, default 2); minAge (years before a building may be replaced, default 40).
// Returns { history: per lot [{ year, use, storeys, value, floor }] (each a building put up; until it is replaced),
//   built: per step { year, floor: { use: m² } } }.
export function growLandUse(o) {
  const { lots, uses, score, demand, storeys, start, end, step = 10 } = o;
  const coverage = o.coverage ?? (() => 0.6), rebuild = o.rebuildFactor ?? 2, minAge = o.minAge ?? 40;
  const cur = lots.map(() => null), history = lots.map(() => []), built = [];
  const floorOf = (lot, use, st) => lot.area * coverage(use) * st;
  for (let year = start; year <= end + 1e-9; year += step) {
    // lots lost this step (a new street through them) are cleared
    lots.forEach((l, i) => { if (cur[i] && l.until !== undefined && year >= l.until) cur[i] = null; });
    const have = Object.fromEntries(uses.map(u => [u, 0]));
    lots.forEach((l, i) => { if (cur[i]) have[cur[i].use] += cur[i].floor; });
    const want = Object.fromEntries(uses.map(u => [u, Math.max(0, demand(u, year) - have[u])]));
    // candidates per use, best first: empty lots, and built ones a denser building would outgrow
    const cands = {};
    for (const u of uses) {
      const list = [];
      lots.forEach((l, i) => {
        if (year < l.from || (l.until !== undefined && year >= l.until)) return;
        if (l.zone === 'none' || (l.zone && l.zone !== u)) return;
        const c = cur[i];
        if (c && (year - c.year < minAge)) return;
        const v = score(l, u, year), st = Math.max(1, Math.round(storeys(l, u, v, year))), f = floorOf(l, u, st);
        if (c && f < c.floor * rebuild) return;
        list.push({ i, v, st, f, gain: f - (c ? (c.use === u ? c.floor : 0) : 0) });
      });
      list.sort((a, b) => b.v - a.v);
      cands[u] = list;
    }
    const taken = new Set(), ptr = Object.fromEntries(uses.map(u => [u, 0]));
    let progress = true;
    while (progress) {
      progress = false;
      for (const u of uses) {
        if (want[u] <= 0) continue;
        const list = cands[u];
        while (ptr[u] < list.length && taken.has(list[ptr[u]].i)) ptr[u]++;
        if (ptr[u] >= list.length) continue;
        const c = list[ptr[u]++]; taken.add(c.i);
        const old = cur[c.i]; if (old) want[old.use] += old.floor;   // a replaced building's floor space must be made up
        cur[c.i] = { year, use: u, storeys: c.st, value: c.v, floor: c.f };
        history[c.i].push({ year, use: u, storeys: c.st, value: c.v, floor: c.f });
        want[u] -= c.f; progress = true;
      }
    }
    const floor = Object.fromEntries(uses.map(u => [u, 0]));
    lots.forEach((l, i) => { if (cur[i]) floor[cur[i].use] += cur[i].floor; });
    built.push({ year, floor });
  }
  return { history, built };
}
