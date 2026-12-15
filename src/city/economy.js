// Economies on a land and its network over time: what the ground holds (resources), production chains (resource ->
// processing -> goods -> market) whose sites are chosen by access, opened as demand grows, closed when their resource
// runs out or their era passes, and reused; the goods' flows between them, balanced; and footfall on the streets (where
// shops cluster). Browser-safe, plain data in and out.
//
//   resourceFields(G, opts)      timber, stone, ore, clay, fish, fertile and water-power fields from a land's grids
//   runEconomy(spec)             the chains stepped decade by decade: sites, flows, a ledger and events
//   networkCost(net, opts)       a cost between points over a network (snapped to its nodes; Dijkstra, cached)
//   footfall(net, opts)          per edge: trips through it (betweenness) and people drawn to attractors near it
import { rng, hash01 } from '../rand.js';
import { networkDijkstra } from './network.js';
import { betweenness } from './landuse.js';

const clamp01 = v => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a, b, v) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };

// ---------------------------------------------------------------------------------------------------------------- resources
// G: { grid: { nx, nz, dx, origin }, height, slope, vegetation, biome, hardness, geology, alluvium, fertility, discharge,
// coastDist, riverDist, water, shelter } (Float32Array / Uint8Array per cell; any may be missing). Codes as the world pack's:
// biomes 4..7 forest (6 conifer), water 1 sea 2 lake 3 river; rocks 0 alluvium 1 sandstone 2 shale 3 limestone 4 granite
// 5 basalt 6 schist 7 till. opts: { seed, oreBodies (count), forestBiomes, stoneRocks, oreRocks, clayRocks }.
// Returns { grid, timber, stone, ore, clay, fish, fertile, power (Float32Array 0..1 each), bodies: [{ x, z, len, wid, angle,
// grade }] } where:
//   timber  standing wood worth felling: canopy cover in forest biomes (conifers count a little more), on ground not too steep
//   stone   building stone near the surface: hard enough to stand as blocks (sandstone, limestone, granite, basalt), under
//           thin cover (little alluvium), on a slope or a valley side where a face can be opened
//   ore     metal ore: bodies placed by the geology (hard, old rocks; more where rocks meet), richest where exposed: in
//           valleys that cut them and on steep ground; zero outside the bodies. opts.near { x, z, r, count } puts that
//           many of them in the hills within r of a point (a town's reach)
//   clay    brick clay: shale and glacial till, thick fine river silt, and the low flat ground along a river (floodplain
//           and estuarine clays)
//   fish    fishing grounds: sheltered sea within a few km of the coast, lakes and big rivers
//   fertile farmland quality (the land's own fertility)
//   power   fast water for mills: a river's flow times its fall (cells along channels), highest on steep reaches of
//           middling streams
export function resourceFields(G, opts = {}) {
  const { nx, nz, dx, origin } = G.grid, N = nx * nz, seed = opts.seed ?? 1;
  const forest = new Set(opts.forestBiomes ?? [4, 5, 6, 7]), stoneR = new Set(opts.stoneRocks ?? [1, 3, 4, 5]), oreR = new Set(opts.oreRocks ?? [4, 5, 6, 3]), clayR = new Set(opts.clayRocks ?? [2, 7]);
  const get = (name, j, d = 0) => (G[name] ? G[name][j] : d);
  const timber = new Float32Array(N), stone = new Float32Array(N), ore = new Float32Array(N), clay = new Float32Array(N), fish = new Float32Array(N), fertile = new Float32Array(N), power = new Float32Array(N);
  // ore bodies: lenses in the hard rocks, more likely where two rocks meet (a contact), long along a strike
  const contact = new Uint8Array(N);
  if (G.geology) for (let k = 1; k + 1 < nz; k++) for (let i = 1; i + 1 < nx; i++) { const j = k * nx + i, g = G.geology[j]; if (G.geology[j + 1] !== g || G.geology[j - 1] !== g || G.geology[j + nx] !== g || G.geology[j - nx] !== g) contact[j] = 1; }
  const R = rng(seed * 7919 + 17), bodies = [], want = opts.oreBodies ?? 9, near = opts.near ?? null;
  // (near: { x, z, r, count }: that many of the bodies within r of a point, e.g. in reach of a town)
  for (let t = 0; t < 60000 && bodies.length < want; t++) {
    const inNear = near && bodies.filter(b => Math.hypot(b.x - near.x, b.z - near.z) < near.r).length < (near.count ?? 2);
    let i = Math.floor(R() * nx), k = Math.floor(R() * nz);
    if (inNear && t < 30000) { const a = R() * Math.PI * 2, rr = Math.sqrt(R()) * near.r; i = Math.floor((near.x + Math.cos(a) * rr - origin[0]) / dx); k = Math.floor((near.z + Math.sin(a) * rr - origin[1]) / dx); if (i < 0 || k < 0 || i >= nx || k >= nz) continue; }
    const j = k * nx + i;
    if (get('water', j) || !oreR.has(get('geology', j, 4)) || get('hardness', j, 0.6) < 0.35) continue;
    if (!contact[j] && R() < 0.75) continue;
    const x = origin[0] + (i + 0.5) * dx, z = origin[1] + (k + 0.5) * dx;
    if (bodies.some(b => Math.hypot(b.x - x, b.z - z) < (inNear ? 900 : 1500))) continue;
    if (inNear && get('slope', j) < 0.06) continue;   // (in the hills, not under the town's plain)
    bodies.push({ x, z, len: 300 + R() * 700, wid: 90 + R() * 160, angle: R() * Math.PI, grade: 0.55 + R() * 0.45 });
  }
  // the region's stretch of each river cell's fall: the height drop over about 200 m downstream along the steepest way
  const H = G.height, step = Math.max(1, Math.round(200 / dx));
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
    const j = k * nx + i, w = get('water', j), x = origin[0] + (i + 0.5) * dx, z = origin[1] + (k + 0.5) * dx;
    const slope = get('slope', j), biome = get('biome', j, 3), rock = get('geology', j, 0), hard = get('hardness', j, 0.5), all = get('alluvium', j);
    fertile[j] = w ? 0 : get('fertility', j);
    if (!w) {
      const veg = get('vegetation', j);
      timber[j] = forest.has(biome) ? clamp01(veg * (biome === 6 ? 1.15 : 1)) * smooth(0.9, 0.45, slope) : veg * 0.25;
      stone[j] = stoneR.has(rock) ? smooth(0.25, 0.7, hard) * smooth(3, 0.5, all) * (0.35 + 0.65 * smooth(0.05, 0.3, slope)) : 0;
      const silt = smooth(1, 6, all) * smooth(0.08, 0.02, slope) * smooth(600, 120, get('riverDist', j, 1e9));
      // estuarine and floodplain clays: low, flat ground by a river (whatever the drawn sediment's depth)
      const est = 0.7 * smooth(0.06, 0.015, slope) * smooth(500, 100, get('riverDist', j, 1e9)) * smooth(40, 6, H[j] - (opts.seaLevel ?? 0)) * smooth(0, 3, H[j] - (opts.seaLevel ?? 0));
      clay[j] = Math.max(clayR.has(rock) ? 0.75 * smooth(0.25, 0.02, slope) : 0, silt, est);
      let o = 0;
      for (const b of bodies) {
        const ux = Math.cos(b.angle), uz = Math.sin(b.angle), px = x - b.x, pz = z - b.z, s = (px * ux + pz * uz) / b.len, d = (-px * uz + pz * ux) / b.wid;
        const r = s * s + d * d; if (r < 1) o = Math.max(o, b.grade * (1 - r * 0.6));
      }
      // exposed where a valley cuts it (near a river) or the ground is steep
      if (o > 0) o *= 0.3 + 0.7 * Math.max(smooth(900, 150, get('riverDist', j, 1e9)), smooth(0.04, 0.25, slope));
      ore[j] = clamp01(o);
    } else {
      const shelter = get('shelter', j), cd = -get('coastDist', j, 0);
      fish[j] = w === 1 ? clamp01((0.45 + 0.55 * shelter) * smooth(6000, 600, cd) * smooth(0, 150, cd)) : w === 2 ? 0.5 : 0.35;
    }
    // water power: where a channel carries water with a fall (a reach's power ~ rho g Q dH), scaled to 0..1 at ~500 kW
    const q = get('discharge', j);
    if (q > 0.3 && (w === 3 || get('riverDist', j, 1e9) < dx) && H[j] > (opts.seaLevel ?? 0) + 2) {
      let drop = 0, ci = i, ck = k;
      for (let s = 0; s < step; s++) { let bi = -1, bh = H[ck * nx + ci]; for (let dk = -1; dk <= 1; dk++) for (let di = -1; di <= 1; di++) { const ii = ci + di, kk = ck + dk; if (ii < 0 || kk < 0 || ii >= nx || kk >= nz) continue; if (H[kk * nx + ii] < bh) { bh = H[kk * nx + ii]; bi = kk * nx + ii; } } if (bi < 0) break; ci = bi % nx; ck = (bi - ci) / nx; }
      drop = Math.max(0, H[j] - H[ck * nx + ci]);
      const kw = 9.81 * Math.min(q, 60) * Math.min(drop, 12) * (step * dx > 0 ? 3 / Math.max(3, step * dx / 30) : 1);
      power[j] = clamp01(kw / 500) * smooth(200, 40, q);
    }
  }
  return { grid: { nx, nz, dx, origin }, timber, stone, ore, clay, fish, fertile, power, bodies };
}

// sample a 0..1 field at (x, z) (nearest cell)
export function sampleField(grid, data, x, z) {
  const i = Math.floor((x - grid.origin[0]) / grid.dx), k = Math.floor((z - grid.origin[1]) / grid.dx);
  return i >= 0 && k >= 0 && i < grid.nx && k < grid.nz ? data[k * grid.nx + i] : 0;
}

// Local maxima of a field above a threshold, at least `spacing` apart, best first: candidate sites for extraction.
// Returns [{ x, z, value, i, k }]. within(x, z) may restrict them.
export function fieldPeaks(grid, data, { threshold = 0.3, spacing = 400, max = 40, within = null } = {}) {
  const { nx, nz, dx, origin } = grid, out = [];
  const r = Math.max(1, Math.round(spacing / dx / 3));
  for (let k = r; k < nz - r; k++) for (let i = r; i < nx - r; i++) {
    const j = k * nx + i, v = data[j]; if (v < threshold) continue;
    let top = true; for (let dk = -r; dk <= r && top; dk++) for (let di = -r; di <= r; di++) if (data[(k + dk) * nx + i + di] > v) { top = false; break; }
    if (!top) continue;
    const x = origin[0] + (i + 0.5) * dx, z = origin[1] + (k + 0.5) * dx;
    if (within && !within(x, z)) continue;
    out.push({ x, z, value: v, i, k });
  }
  out.sort((a, b) => b.value - a.value);
  const kept = [];
  for (const p of out) { if (kept.length >= max) break; if (kept.every(q => Math.hypot(q.x - p.x, q.z - p.z) >= spacing)) kept.push(p); }
  return kept;
}

// ---------------------------------------------------------------------------------------------------------------- the chains
// spec:
//   kinds: { name: { make: good, cap (t/day at full work), use: { good: t per t made }, from, to (years it may run),
//            jobs (at full work), resource?: name (candidates must hold it), reserve?: t per unit of the candidate's
//            resource (none: endless), place?: tag a candidate must carry, weights: { accessName: w } (the score is the
//            weighted mean of the candidate's access values), minScore?, spacing? (m from sites of the same kind),
//            idle? (years at no work before it closes; default 20), power?, maxSites? } }
//   candidates: [{ id, x, z, tags: [..], access: { name: 0..1 }, resource?: { name: 0..1 } }]
//   demand(good, year) -> t/day the market (people, exports) takes; imports: { good: firstYear } goods that may come from
//   outside when sites cannot make enough (their flows come from 'import'); markets: { good: 'market' | 'export' } where
//   final demand goes (default 'market');
//   start, end, step (years); a site with nothing to do for `idle` years (default 30) closes; cost(a, b, good, year) -> cost of a tonne from a to b (a, b: site objects, or { market }
//   / { import } objects with x, z); reuse(site, year) -> { year, as } | null for a closed site; mem (an account,
//   { reserve(words, what) }: a node's, geo/limits.js nodeMemory) what the run keeps is counted against before it is made:
//   each site as it opens, each decade's ledger, work and flows, and the largest list of pairs a good's flows are drawn
//   from (none: nothing is counted); tally (a counter, { add(n) }: an op's, geo/limits.js workCounter) the run's steps
//   are counted against as they come, in ECONOMY_UNITS (none: nothing is counted).
// Candidates may carry from / until (years they can be taken: a lot before its street, land before it is drained).
// Returns { sites, decades: [year...], flows: { year: [flow] }, ledger: { year: { good: { need, made, imported, unmet } } },
//   events: [{ site, year, kind: 'open'|'close'|'reuse', as?, why? }], work: { year: { siteId: share 0..1 } }, short: { year:
//   { siteId: { good: t/day it needed and could not have } } } } (what cannot be had falls on the market first).
// Each decade: the final demand is set, then for each good from the finished goods back to the raw ones (reverse
// topological order of the chains), what is needed = final demand + what the processing sites downstream use; the open
// sites making it share the work (pro rata to capacity, at most full); when they cannot make enough, new sites of the
// newest kind that can are opened at the best free candidates until they can (else it is imported or left unmet). Flows
// then carry each good from its makers to its users, cheapest pairs first, so every site's inputs and outputs balance.
// What a run keeps on the heap, in 4-byte words: a site (its record and its three events at most) and 6 more a key of its
// use and access; a decade (its year, flows and shortfall lists) and a good's line in its ledger; a site's work in a decade;
// a flow; a pair a flow may be drawn from; a candidate in a kind's list
const ECONOMY_WORDS = Object.freeze({ site: 96, key: 6, decade: 32, good: 32, work: 6, flow: 24, pair: 12, pool: 8 });
// What a run's steps cost, in units of about a tenth of a microsecond: a decade (its ledger and maps), a good and an open
// site in it (the closures, the work, the flows' makers and users), a candidate scored for a kind's list and one looked at
// when sites open (and each open site it is kept apart from, by a kind's spacing), a pair of maker and user costed and
// sorted, a network node or edge searched for a cost (networkCost), a site's balance in a decade (economy op)
export const ECONOMY_UNITS = Object.freeze({ decade: 16, good: 1, open: 1, pool: 4, look: 1, apart: 1 / 16, pair: 4, search: 1, balance: 2 });

export function runEconomy(spec) {
  const kinds = spec.kinds, names = Object.keys(kinds), start = spec.start ?? 1100, end = spec.end ?? 2020, step = spec.step ?? 10;
  const W = ECONOMY_WORDS, U = ECONOMY_UNITS, mem = spec.mem ?? null, tally = spec.tally ?? null;
  let pairsHeld = 0;
  const demand = spec.demand ?? (() => 0), imports = spec.imports ?? {}, markets = spec.markets ?? {}, cost = spec.cost ?? ((a, b) => Math.hypot(a.x - b.x, a.z - b.z));
  const cand = spec.candidates ?? [];
  // goods and their order: a good comes after every good used to make it
  const goods = new Set(); for (const k of names) { goods.add(kinds[k].make); for (const g of Object.keys(kinds[k].use ?? {})) goods.add(g); }
  for (const g of Object.keys(imports)) goods.add(g);
  const after = new Map([...goods].map(g => [g, new Set()]));
  for (const k of names) for (const g of Object.keys(kinds[k].use ?? {})) after.get(kinds[k].make).add(g);
  const order = [], seen = new Map();
  const visit = (g, path = new Set()) => { if (seen.get(g) === 2) return; if (path.has(g)) throw new Error(`economy: the chains loop through ${g}`); path.add(g); for (const h of after.get(g) ?? []) visit(h, path); path.delete(g); seen.set(g, 2); order.push(g); };
  for (const g of goods) visit(g);
  const downstreamFirst = order.slice().reverse();
  // (how many kinds make each good: those its sites may open from, each counting its open sites)
  const makers = new Map(); for (const k of names) makers.set(kinds[k].make, (makers.get(kinds[k].make) ?? 0) + 1);
  const sites = [], open = [], byGood = new Map(), taken = new Map(), events = [], flows = {}, ledger = {}, work = {}, short = {}, decades = [];
  const mk = { x: spec.market?.[0] ?? 0, z: spec.market?.[1] ?? 0, id: 'market' };
  const exp = { x: spec.exportAt?.[0] ?? mk.x, z: spec.exportAt?.[1] ?? mk.z, id: 'export' };
  const imp = good => ({ x: spec.importAt?.[good]?.[0] ?? spec.importAt?.default?.[0] ?? mk.x, z: spec.importAt?.[good]?.[1] ?? spec.importAt?.default?.[1] ?? mk.z, id: 'import' });
  const score = (c, k) => { const w = kinds[k].weights ?? {}; let s = 0, t = 0; for (const [a, wt] of Object.entries(w)) { const v = a in (c.access ?? {}) ? c.access[a] : (c.resource?.[a] ?? 0); s += wt * v; t += Math.abs(wt); } return t ? s / t : 0; };
  // each kind's candidates (its place, its resource, its least score), best first: fixed for the whole run
  const pools = new Map();
  const poolOf = k => {
    if (pools.has(k)) return pools.get(k);
    mem?.reserve(W.pool * cand.length, "the economy's candidates for each kind");
    tally?.add(U.pool * cand.length * (1 + Math.log2(cand.length + 1)));
    const K = kinds[k], list = [];
    for (const c of cand) { if (K.place && !(c.tags ?? []).includes(K.place)) continue; if (K.resource && !((c.resource?.[K.resource] ?? 0) > (K.minResource ?? 0.05))) continue; const sc = score(c, k); if (sc < (K.minScore ?? 0)) continue; list.push({ c, s: sc }); }
    list.sort((a, b) => b.s - a.s || (a.c.id < b.c.id ? -1 : 1)); pools.set(k, list); return list;
  };
  const eligible = (c, k, y) => {
    const K = kinds[k];
    if ((c.from ?? -Infinity) > y || (c.until ?? Infinity) <= y) return false;
    const t = taken.get(c.id); if (t && t.until > y) return false;
    if (K.spacing && open.some(s => s.kind === k && Math.hypot(s.x - c.x, s.z - c.z) < K.spacing)) return false;
    return true;
  };
  const openSite = (k, c, y) => {
    mem?.reserve(W.site + W.key * (Object.keys(kinds[k].use ?? {}).length + Object.keys(c.access ?? {}).length), "the economy's sites");
    const K = kinds[k], s = { id: `s${sites.length}`, kind: k, make: K.make, cand: c.id, x: c.x, z: c.z, from: y, to: null, cap: K.cap * (c.capScale ?? 1), jobs: K.jobs ?? 0, use: { ...(K.use ?? {}) },
      reserve: K.resource && K.reserve ? K.reserve * (c.resource?.[K.resource] ?? 0) * (c.capScale ?? 1) : Infinity, mined: 0, idle: 0, score: score(c, k), access: { ...(c.access ?? {}) }, peak: 0, why: null };
    sites.push(s); open.push(s); taken.set(c.id, { site: s.id, until: Infinity });
    if (!byGood.has(K.make)) byGood.set(K.make, []);
    byGood.get(K.make).push(s);
    events.push({ site: s.id, year: y, kind: 'open' });
    return s;
  };
  const closeSite = (s, y, why) => {
    s.to = y; s.why = why; const i = open.indexOf(s); if (i >= 0) open.splice(i, 1);
    const L = byGood.get(s.make); L.splice(L.indexOf(s), 1);
    events.push({ site: s.id, year: y, kind: 'close', why });
    const r = spec.reuse?.(s, y) ?? null;
    s.reuse = r;
    // a site's ground is free again only if it is not reused (a reuse keeps it)
    taken.set(s.cand, { site: s.id, until: r ? Infinity : y + (spec.fallow ?? 30) });
    if (r) events.push({ site: s.id, year: r.year, kind: 'reuse', as: r.as });
  };
  for (let y = start; y <= end; y += step) {
    mem?.reserve(W.decade + W.good * goods.size, "the economy's decades (their ledgers)");
    tally?.add(U.decade + U.good * goods.size + U.open * open.length);
    decades.push(y);
    // closures: an era passed, a resource worked out, idle too long
    for (const s of open.slice()) {
      const K = kinds[s.kind];
      if (K.to !== undefined && y >= K.to) closeSite(s, y, 'era');
      else if (s.mined >= s.reserve) closeSite(s, y, 'exhausted');
      else if (s.idle >= (K.idle ?? 30)) closeSite(s, y, 'idle');
    }
    const need = new Map([...goods].map(g => [g, 0])), finalD = new Map();
    for (const g of goods) { const d = Math.max(0, demand(g, y)); finalD.set(g, d); need.set(g, d); }
    const made = new Map(), share = new Map(), led = {}, imported = new Map();
    for (const g of downstreamFirst) {
      const N = need.get(g);
      let list = byGood.get(g) ?? [];
      let C = list.reduce((t, s) => t + s.cap, 0);
      if (C < N - 1e-9) {
        tally?.add(U.good * names.length + U.open * 2 * (makers.get(g) ?? 0) * open.length);
        // the newest kinds that make it and may run now, best candidates first
        const ks = names.filter(k => kinds[k].make === g && (kinds[k].from ?? -1e9) <= y && y < (kinds[k].to ?? 1e9) && (kinds[k].maxSites ?? Infinity) > open.filter(s => s.kind === k).length).sort((a, b) => (kinds[b].from ?? 0) - (kinds[a].from ?? 0));
        for (const k of ks) {
          let nOpen = open.filter(s => s.kind === k).length;
          for (const { c } of poolOf(k)) {
            if (C >= N - 1e-9) break;
            if ((kinds[k].maxSites ?? Infinity) <= nOpen) break;
            tally?.add(U.look + (kinds[k].spacing ? U.apart * open.length : 0));
            if (!eligible(c, k, y)) continue;
            const s = openSite(k, c, y); C += s.cap; nOpen++;
          }
          if (C >= N - 1e-9) break;
        }
        list = byGood.get(g) ?? [];
      }
      const u = C > 0 ? Math.min(1, N / C) : 0, out = Math.min(N, C);
      for (const s of list) { share.set(s, u); s.made = s.cap * u; s.peak = Math.max(s.peak, s.made); for (const [h, r] of Object.entries(s.use)) need.set(h, need.get(h) + s.made * r); }
      made.set(g, out);
      let short = N - out, im = 0;
      if (short > 1e-9 && imports[g] !== undefined && y >= imports[g]) { im = short; short = 0; }
      imported.set(g, im);
      led[g] = { need: N, made: out, imported: im, unmet: Math.max(0, short), final: finalD.get(g) };
    }
    ledger[y] = led;
    // (idle: nothing at all to do; a site sharing even a little work stays open)
    mem?.reserve(W.work * open.length, "the economy's work, a site a decade");
    const w = {}; for (const s of open) { const u = share.get(s) ?? 0; w[s.id] = u; s.idle = u <= 1e-9 ? s.idle + step : 0; if (s.reserve < Infinity) s.mined += s.cap * u * 365 * step; }
    work[y] = w;
    // flows: each good from its makers (and imports) to its users (sites, then the market or export), cheapest first
    const F = [], sh = {};
    tally?.add(U.open * 2 * goods.size * open.length);
    for (const g of goods) {
      const supply = [], users = [];
      for (const s of byGood.get(g) ?? []) if (s.made > 1e-9) supply.push({ at: s, left: s.made });
      if (imported.get(g) > 1e-9) supply.push({ at: imp(g), left: imported.get(g) });
      // what cannot be had falls on the market first, then on the sites that use it, pro rata (their shortfall)
      const fd = finalD.get(g), um = led[g]?.unmet ?? 0, fromMarket = Math.min(um, fd);
      let needP = 0; for (const s of open) { const r = s.use[g]; if (r && s.made > 1e-9) needP += s.made * r; }
      const cut = needP > 1e-12 ? Math.min(1, (um - fromMarket) / needP) : 0;
      for (const s of open) { const r = s.use[g]; if (r && s.made > 1e-9) { users.push({ at: s, left: s.made * r * (1 - cut) }); if (cut > 0) (sh[s.id] ??= {})[g] = s.made * r * cut; } }
      if (fd - fromMarket > 1e-9) users.push({ at: markets[g] === 'export' ? exp : mk, left: fd - fromMarket });
      if (!supply.length || !users.length) continue;
      // (every maker to every user: the largest such list is counted, once; each pair's flow uses up one side or the other)
      if (mem) {
        const np = supply.length * users.length;
        if (np > pairsHeld) { mem.reserve(W.pair * (np - pairsHeld), "the economy's pairs of makers and users (a good's, in a decade)"); pairsHeld = np; }
        mem.reserve(W.flow * (supply.length + users.length), "the economy's flows");
      }
      tally?.add(U.pair * supply.length * users.length);
      const pairs = [];
      for (const a of supply) for (const b of users) if (a.at !== b.at) pairs.push({ a, b, c: cost(a.at, b.at, g, y) });
      pairs.sort((p, q) => p.c - q.c);
      for (const p of pairs) {
        const t = Math.min(p.a.left, p.b.left); if (t <= 1e-9) continue;
        p.a.left -= t; p.b.left -= t;
        F.push({ from: p.a.at.id, to: p.b.at.id, good: g, tonnesPerDay: t });
      }
    }
    flows[y] = F; short[y] = sh;
  }
  for (const s of open) s.to = null;
  return { sites, decades, flows, ledger, events, work, short, order };
}

// The balance of one decade's flows: for every site, what flowed in of each good against what its work used, and what
// flowed out against what it made; for the market, what arrived against the final demand met. Returns the largest
// mismatch (t/day) and where.
export function flowBalance(result, year) {
  const F = result.flows[year] ?? [], led = result.ledger[year] ?? {}, work = result.work[year] ?? {};
  const inflow = new Map(), outflow = new Map(), key = (id, g) => id + '|' + g;
  for (const f of F) { inflow.set(key(f.to, f.good), (inflow.get(key(f.to, f.good)) ?? 0) + f.tonnesPerDay); outflow.set(key(f.from, f.good), (outflow.get(key(f.from, f.good)) ?? 0) + f.tonnesPerDay); }
  let worst = 0, where = null;
  const check = (v, w, what) => { const d = Math.abs(v - w); if (d > worst) { worst = d; where = what; } };
  for (const s of result.sites) {
    const u = work[s.id]; if (u === undefined) continue;
    const m = s.cap * u;
    check(outflow.get(key(s.id, s.make)) ?? 0, m, `${s.id} makes ${s.make}`);
    for (const [g, r] of Object.entries(s.use)) check((inflow.get(key(s.id, g)) ?? 0) + (result.short?.[year]?.[s.id]?.[g] ?? 0), m * r, `${s.id} uses ${g}`);
  }
  for (const [g, L] of Object.entries(led)) { const got = (inflow.get(key('market', g)) ?? 0) + (inflow.get(key('export', g)) ?? 0); check(got, L.final - Math.min(L.unmet, L.final), `market ${g}`); }
  return { worst, where };
}

// ---------------------------------------------------------------------------------------------------------------- the network
// A cost between two points over a network: each point goes to the nearest point on an edge within `snap` m (or the
// nearest node at all), paying the straight way there times `offroad`, then along that edge to either end; Dijkstra from
// each end node is cached. weight(attr, e) scales an edge's length (e.g. by its kind or year); tally (a counter, { add(n) }:
// an op's, geo/limits.js workCounter) each search is counted against before it is made, in ECONOMY_UNITS, and mem (an
// account, { reserve(words, what) }: a node's) the searches it keeps, as the cache fills (none: nothing is counted).
// Returns cost(a, b) with a, b = { x, z } (or [x, z]).
export function networkCost(net, { weight = null, offroad = 2, snap = 200, cache = 96, tally = null, mem = null } = {}) {
  const nodes = net.nodes(), memo = new Map(), near = new Map(), U = ECONOMY_UNITS;
  let held = 0;
  const w = e => (weight ? weight(net.attr[e], e) : 1);
  // where a point joins the network: [[node, cost to it], ...] (an edge's two ends, or one node)
  const joinOf = (x, z) => {
    const key = Math.round(x * 2) + ',' + Math.round(z * 2); if (near.has(key)) return near.get(key);
    tally?.add(U.search * (16 + nodes.length / 16));
    const q = net.nearestEdge(x, z, snap); let out;
    if (q.edge >= 0) { const e = q.edge, L = net.length(e) * w(e), off = q.d * offroad; out = { e, t: q.t, L, off, ends: [[net.a[e], off + q.t * L], [net.b[e], off + (1 - q.t) * L]] }; }
    else { let n = -1, bd = Infinity; for (const m of nodes) { const d = (net.x[m] - x) ** 2 + (net.z[m] - z) ** 2; if (d < bd) { bd = d; n = m; } } out = n < 0 ? null : { e: -1, ends: [[n, Math.sqrt(bd) * offroad]] }; }
    near.set(key, out); return out;
  };
  const from = n => {
    if (memo.has(n)) return memo.get(n);
    tally?.add(U.search * (nodes.length + net.edgeCount));
    // (a search's distances and way back, three words a node slot; the cache holds one more than its size for a moment)
    if (held <= cache) { held++; mem?.reserve(3 * net.x.length, "the searches over the network its costs are cached from"); }
    const d = networkDijkstra(net, [n], weight).dist; memo.set(n, d); if (memo.size > cache) memo.delete(memo.keys().next().value); return d;
  };
  return (a, b) => {
    const ax = a.x ?? a[0], az = a.z ?? a[1], bx = b.x ?? b[0], bz = b.z ?? b[1];
    const A = joinOf(ax, az), B = joinOf(bx, bz); if (!A || !B) return Math.hypot(ax - bx, az - bz) * offroad;
    // both on the same edge: straight along it
    if (A.e >= 0 && A.e === B.e) return A.off + B.off + Math.abs(A.t - B.t) * A.L;
    let best = Infinity;
    for (const [na, ca] of A.ends) { const d = from(na); for (const [nb, cb] of B.ends) { const v = ca + d[nb] + cb; if (v < best) best = v; } }
    return Number.isFinite(best) ? best : Math.hypot(ax - bx, az - bz) * offroad;
  };
}

// Footfall on each edge: the trips that pass along it (betweenness over the edges standing, sampled) plus the people
// walking to attractors (a market, a station, a square: { x, z, weight, reach }) near it, by distance. Returns a
// Float64Array per edge id, scaled so the busiest edge is 1. include(attr) picks the edges counted.
export function footfall(net, { samples = 80, seed = 1, attractors = [], include = null, mix = 0.6 } = {}) {
  let n2 = net;
  if (include) { n2 = net.clone(); for (const e of n2.edges()) if (!include(n2.attr[e])) n2.removeEdge(e); }
  const b = betweenness(n2, { samples, seed });
  let bm = 0; for (const e of n2.edges()) bm = Math.max(bm, b.edge[e]);
  const out = new Float64Array(net.a.length);
  for (const e of net.edges()) {
    if (include && !include(net.attr[e])) continue;
    const mx = (net.x[net.a[e]] + net.x[net.b[e]]) / 2, mz = (net.z[net.a[e]] + net.z[net.b[e]]) / 2;
    let pull = 0; for (const a of attractors) pull += (a.weight ?? 1) * Math.exp(-Math.hypot(mx - a.x, mz - a.z) / (a.reach ?? 300));
    out[e] = mix * (bm ? Math.sqrt(b.edge[e] / bm) : 0) + (1 - mix) * Math.min(1, pull);
  }
  let m = 0; for (let e = 0; e < out.length; e++) m = Math.max(m, out[e]);
  if (m > 0) for (let e = 0; e < out.length; e++) out[e] /= m;
  return out;
}

// a stable pseudo-random in 0..1 for a site and a salt (for the pages' choices: which reuse, which look)
export const siteHash = (id, salt = 0) => hash01(String(id).split('').reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7), salt);
