// Streets that grow, and paths that are worn.
// - growStreets: rule-grown street networks (Parish & Mueller 2001, "Procedural modeling of cities"): proposed segments wait
//   in a queue; each is first bent toward its pattern's goal (a grid, organic wandering, rings and spokes round a centre,
//   or the tensor field's directions), then made to fit what is there (it stops at a street it crosses, snaps to a junction
//   or a street end close by, turns aside from water and steep ground), and if it survives it proposes its continuation
//   and, now and then, branches.
// - wornPaths: the active-walker model (Helbing, Keltsch & Molnar 1997, "Modelling the evolution of human trail systems"):
//   walkers go between places (houses, a well, the fields, the market), each step drawn toward its goal and toward ground
//   others have trodden (the trail potential, a blurred copy of the wear); the ground wears where they step and recovers
//   slowly. Shared trails win: paths bundle into a few. The worn trails are then read out as routes over the worn ground.
// Browser-safe.
import { Network } from './network.js';
import { segIntersect, distToSegment, simplifyLine, chaikin } from './geom2.js';
import { leastCostRoute } from './route.js';
import { rng } from '../rand.js';
import { GEO_LIMITS, overLimit, plannedFits, plannedWork } from '../geo/limits.js';

const TAU = Math.PI * 2;
const wrapPi = a => { while (a > Math.PI) a -= TAU; while (a < -Math.PI) a += TAU; return a; };

// What growing costs, in units of a proposal waiting in the queue (looked at for the earliest, and moved up when one before
// it is taken): a proposal taken (its goal, its fit against the streets near it, its segment added) costs some thousand
export const GROW_UNITS = Object.freeze({ proposal: 1024, queued: 1 });

// Grow streets into `net` (a Network, changed in place). Options:
//   seeds: [{ x, z, angle, kind? }] (or omit to grow from the network's dead ends), rule: 'grid' | 'organic' | 'radial' |
//   'field' | 'suburb', center (radial), field (a TensorField, for 'field' and to straighten others), segment (m, default
//   40), blockLength (m between branches, default 100), branch (chance per segment past blockLength, default 0.9 grid /
//   0.4 organic), snap (m, default 0.35 segment), domain ((x, z) => true where streets may go), maxSegments, kind, width,
//   year, seed, wander (radians, organic), deadEnds (chance a suburb street stops, default 0.06), tally (a counter,
//   { add(n) }: an op's, geo/limits.js workCounter) each proposal is counted against before it is taken, GROW_UNITS (none:
//   nothing is counted).
// Returns { added: edge ids }.
export function growStreets(net, o = {}) {
  const r = rng(o.seed ?? 1), rule = o.rule ?? 'grid', seg = o.segment ?? 40, blockLength = o.blockLength ?? 100;
  const branchP = o.branch ?? (rule === 'grid' || rule === 'field' ? 0.9 : rule === 'suburb' ? 0.35 : 0.4), snap = o.snap ?? seg * 0.35;
  const domain = o.domain ?? (() => true), maxSeg = o.maxSegments ?? 2000, attr = { kind: o.kind ?? 1, width: o.width ?? 8, ...(o.year !== undefined ? { year: o.year } : {}), ...(o.attr ?? {}) };
  const wander = o.wander ?? (rule === 'suburb' ? 0.35 : 0.22), deadEnds = o.deadEnds ?? (rule === 'suburb' ? 0.06 : 0);
  const added = [];
  // queue of proposals: { node, angle, since (m since the last branch), t (delay) }
  const queue = [];
  const push = p => { queue.push(p); };
  if (o.seeds?.length) for (const s of o.seeds) push({ node: net.node(s.x, s.z), angle: s.angle, since: 0, t: 0 });
  else for (const n of net.nodes()) if (net.degree(n) === 1) { const e = net.adj[n][0], m = net.other(e, n); push({ node: n, angle: Math.atan2(net.z[n] - net.z[m], net.x[n] - net.x[m]), since: 0, t: 0 }); }
  // the goal direction at a point, nearest to the proposed angle
  const goal = (x, z, a) => {
    let want = a;
    if (rule === 'organic' || rule === 'suburb') want = a + (r() - 0.5) * 2 * wander;
    else if (rule === 'radial' && o.center) {
      const ra = Math.atan2(z - o.center[1], x - o.center[0]), cands = [ra, ra + Math.PI, ra + Math.PI / 2, ra - Math.PI / 2];
      want = cands.reduce((b, c) => Math.abs(wrapPi(c - a)) < Math.abs(wrapPi(b - a)) ? c : b);
    }
    if (o.field && (rule === 'field' || rule === 'grid' || rule === 'radial')) {
      const [ex, ez] = o.field.dir(x, z, 0), t = Math.atan2(ez, ex), cands = [t, t + Math.PI, t + Math.PI / 2, t - Math.PI / 2];
      const best = cands.reduce((b, c) => Math.abs(wrapPi(c - want)) < Math.abs(wrapPi(b - want)) ? c : b);
      want = rule === 'field' ? best : want + wrapPi(best - want) * 0.5;
    }
    return want;
  };
  let made = 0, guard = 0;
  while (queue.length && made < maxSeg && guard++ < maxSeg * 20) {
    o.tally?.add(GROW_UNITS.proposal + GROW_UNITS.queued * queue.length);
    // the earliest proposal first
    let bi = 0; for (let i = 1; i < queue.length; i++) if (queue[i].t < queue[bi].t) bi = i;
    const p = queue.splice(bi, 1)[0];
    if (!net.nodeLive[p.node]) continue;
    const x0 = net.x[p.node], z0 = net.z[p.node];
    let ang = goal(x0, z0, p.angle), len = seg * (rule === 'organic' || rule === 'suburb' ? 0.7 + 0.6 * r() : 1);
    // local constraints: turn aside from forbidden ground
    // (planned patterns do not bend: they stop short at the edge instead)
    const planned = rule === 'grid' || rule === 'field' || rule === 'radial';
    let ok = false, edgeStop = false;
    for (const turn of planned ? [0] : [0, 0.25, -0.25, 0.5, -0.5]) {
      const a = ang + turn, x1 = x0 + Math.cos(a) * len, z1 = z0 + Math.sin(a) * len;
      if (domain(x1, z1) && domain((x0 + x1) / 2, (z0 + z1) / 2)) { ang = a; ok = true; break; }
    }
    if (!ok && planned) {
      let lo = 0, hi = len;
      for (let it = 0; it < 12; it++) { const m = (lo + hi) / 2; if (domain(x0 + Math.cos(ang) * m, z0 + Math.sin(ang) * m)) lo = m; else hi = m; }
      if (lo >= seg * 0.3) { len = lo; ok = true; edgeStop = true; }
    }
    if (!ok) continue;
    let x1 = x0 + Math.cos(ang) * len, z1 = z0 + Math.sin(ang) * len, stop = edgeStop;
    // a street ahead (within the segment and a snap beyond it): run on to meet it and stop there
    const xr = x0 + Math.cos(ang) * (len + snap), zr = z0 + Math.sin(ang) * (len + snap);
    let best = null;
    for (const e of net.edgesNear(Math.min(x0, xr) - 1, Math.min(z0, zr) - 1, Math.max(x0, xr) + 1, Math.max(z0, zr) + 1)) {
      if (net.a[e] === p.node || net.b[e] === p.node) continue;
      const q = segIntersect([x0, z0], [xr, zr], [net.x[net.a[e]], net.z[net.a[e]]], [net.x[net.b[e]], net.z[net.b[e]]]);
      if (q && q.t > 1e-6 && (!best || q.t < best.t)) best = q;
    }
    if (best) { x1 = best.x; z1 = best.z; stop = true; }
    else {
      // a junction close to the end and nearly straight on: join it
      const n = net.nearestNode(x1, z1, snap);
      if (n >= 0 && n !== p.node && Math.abs(wrapPi(Math.atan2(net.z[n] - z0, net.x[n] - x0) - ang)) < (rule === 'grid' || rule === 'field' ? 0.12 : 0.35)) { x1 = net.x[n]; z1 = net.z[n]; stop = true; }
      else if (net.nearestEdge(x1, z1, snap * 0.7).edge >= 0) continue;   // it would end alongside a street: none
    }
    // too sharp against the streets already at the start: drop it (no slivers)
    const nodeAng = Math.atan2(z1 - z0, x1 - x0);
    if (net.adj[p.node].some(e => { const m = net.other(e, p.node); return Math.abs(wrapPi(Math.atan2(net.z[m] - z0, net.x[m] - x0) - nodeAng)) < 0.5; })) continue;
    if (Math.hypot(x1 - x0, z1 - z0) < seg * 0.2) continue;
    const es = net.addSegment(x0, z0, x1, z1, attr);
    if (!es.length) continue;
    added.push(...es); made++;
    if (stop) continue;
    const end = net.nearestNode(x1, z1, 1e-6 + net.snap);
    if (end < 0) continue;
    if (deadEnds && r() < deadEnds) continue;
    const since = p.since + len;
    push({ node: end, angle: ang, since: since >= blockLength ? 0 : since, t: p.t + 1 });
    if (since >= blockLength) for (const side of [1, -1]) if (r() < branchP) {
      const turn = rule === 'grid' || rule === 'field' || rule === 'radial' ? Math.PI / 2 : Math.PI / 2 + (r() - 0.5) * 0.9;
      push({ node: end, angle: ang + side * turn, since: 0, t: p.t + 3 + r() * 4 });
    }
  }
  return { added };
}

// Separable box blur, repeated (three passes approximate a Gaussian of sigma ~ radius)
function blur(src, nx, nz, rad, passes = 3) {
  let a = Float32Array.from(src), b = new Float32Array(src.length);
  for (let p = 0; p < passes; p++) {
    for (let k = 0; k < nz; k++) { let s = 0; const row = k * nx; for (let i = -rad; i <= rad; i++) s += a[row + Math.max(0, Math.min(nx - 1, i))]; for (let i = 0; i < nx; i++) { b[row + i] = s / (2 * rad + 1); s += a[row + Math.min(nx - 1, i + rad + 1)] - a[row + Math.max(0, i - rad)]; } }
    for (let i = 0; i < nx; i++) { let s = 0; for (let k = -rad; k <= rad; k++) s += b[Math.max(0, Math.min(nz - 1, k)) * nx + i]; for (let k = 0; k < nz; k++) { a[k * nx + i] = s / (2 * rad + 1); s += b[Math.min(nz - 1, k + rad + 1) * nx + i] - b[Math.max(0, k - rad) * nx + i]; } }
  }
  return a;
}

// The pairs of places worn routes are read between: those given, else every pair a trip walks (every place to every
// other when no trips are given), each once whichever way round
function routePairs(routes, trips, places) {
  const list = routes ?? trips ?? places.flatMap((_, i) => places.map((__, j) => [i, j])).filter(([i, j]) => i !== j);
  return new Set(list.map(([a, b]) => a < b ? `${a},${b}` : `${b},${a}`));
}

// Worn paths. Options:
//   places: [{ x, z, weight }] (houses, a well, the market, field gates...), trips: [[from, to, count]] (place indices) or
//   omitted (every place to every other, more often to heavier ones), box: [x0, z0, x1, z1], cell (m, default 3), ground ((x, z) =>
//   height, optional: walkers shy from climbing), walkers (at once, default 40), steps (ticks, default 6000), speed (m per
//   tick, default 0.8 cell), intensity (wear per step, default 1), decay (ticks for wear to fade, default 4000),
//   attraction (how much trodden ground pulls, default 1.4), sigma (m, the trail potential's reach, default 4 cells),
//   minWear (0..1 of the most worn: below this the ground does not count as a path), routes ([[a, b]]: which pairs of places
//   to read worn routes between, default every pair that walked), seed, limits (a node's: what the walk may allocate;
//   GEO_LIMITS when not given).
// Returns { wear: Grid (0..1), paths: [[ [x, z] ...]] (the worn routes between the places that walked them),
//   network: Network of the paths }.
export function wornPaths(o) {
  const r = rng(o.seed ?? 7), [x0, z0, x1, z1] = o.box, cell = o.cell ?? 3;
  const nx = Math.max(4, Math.ceil((x1 - x0) / cell)), nz = Math.max(4, Math.ceil((z1 - z0) / cell)), N = nx * nz, places = o.places;
  // every place to every other, more often to the heavier ones (the well, the market)
  const mean = places.reduce((a, p) => a + (p.weight ?? 1), 0) / places.length, often = q => Math.max(1, Math.round((q.weight ?? 1) / mean));
  // (what the walk holds, counted before any of it is made: the ground's cells (some eight numbers each: the wear, its blur,
  // the routes' costs and distances) held to the limits given; the trips, every place to every other, and the bag they are
  // drawn from, a draw for each time a trip is to be walked (as often as the place it goes to is heavier than the mean:
  // weights that cancel to a mean near 0 ask for millions of draws, or no end of them), in plain arrays, to the builder's)
  let nTrips = 0, draws = 0;
  if (o.trips) { nTrips = o.trips.length; for (const [, , c] of o.trips) if (c > 0) draws += Math.ceil(c); }
  else if (places.length > 1) { nTrips = places.length * (places.length - 1); let all = 0; for (const q of places) { const c = often(q); if (c >= 1) all += c; } draws = (places.length - 1) * all; }
  plannedFits(o.limits, { values: 8 * N }, `worn paths (${nx} x ${nz} ground cells of ${cell} m, some eight numbers each)`);
  if (!(nTrips + draws <= GEO_LIMITS.builder)) overLimit(`worn paths: ${nTrips} trips between ${places.length} places, walked ${draws} times in all, more than GEO_LIMITS.builder (${GEO_LIMITS.builder})`, 'Fewer places, or weights closer to each other (a place is walked to as many times as it is heavier than the mean).');
  // (and the work, before any of it is done: the walk, every walker every step and the ground every step (its blur and
  // decay), and the worn routes read after it, each a least-cost route over the ground; none when nothing is walked)
  const steps = o.steps ?? 6000, nWalkers = o.walkers ?? 40, nRoutes = draws > 0 ? routePairs(o.routes ?? null, o.trips ?? null, places).size : 0;
  if (draws > 0) {
    plannedWork(o.limits, 'walkers', nWalkers * steps, { where: 'worn paths', product: `walker-steps (${nWalkers} walkers x ${steps} steps)`, ask: 'Fewer walkers or fewer steps' });
    plannedWork(o.limits, 'walkGrid', N * steps, { where: 'worn paths', product: `cell-steps (${nx} x ${nz} ground cells of ${cell} m x ${steps} steps)`, ask: 'Fewer steps, a larger cell or a smaller box' });
    plannedWork(o.limits, 'routes', nRoutes * N, { where: 'worn paths', product: `route-cells (${nRoutes} routes between places, each over ${nx} x ${nz} ground cells)`, ask: 'Fewer places or routes, a larger cell or a smaller box' });
  }
  const G = new Float32Array(N), attraction = o.attraction ?? 1.4, speed = (o.speed ?? 0.8) * cell, intensity = o.intensity ?? 1;
  const decay = o.decay ?? 4000, sigmaCells = Math.max(1, Math.round((o.sigma ?? 4 * cell) / cell)), Gmax = 20;
  const trips = o.trips ?? (() => {
    const out = [];
    places.forEach((p, i) => places.forEach((q, j) => { if (i !== j) out.push([i, j, often(q)]); }));
    return out;
  })();
  const bag = []; for (const [a, b, c] of trips) for (let k = 0; k < c; k++) bag.push([a, b]);
  if (!bag.length) return { wear: { nx, nz, dx: cell, origin: [x0, z0], data: G }, paths: [], network: new Network({ snap: cell }) };
  const pick = () => bag[Math.floor(r() * bag.length)];
  const walkers = Array.from({ length: nWalkers }, () => { const [a, b] = pick(); return { x: places[a].x, z: places[a].z, to: b, from: a }; });
  let V = new Float32Array(N);
  const idx = (x, z) => Math.max(0, Math.min(nz - 1, Math.floor((z - z0) / cell))) * nx + Math.max(0, Math.min(nx - 1, Math.floor((x - x0) / cell)));
  const Vat = (x, z) => V[idx(x, z)];
  const groundAt = o.ground;
  for (let t = 0; t < steps; t++) {
    if (t % 25 === 0) V = blur(G, nx, nz, sigmaCells);
    for (const w of walkers) {
      const tx = places[w.to].x, tz = places[w.to].z; let dx = tx - w.x, dz = tz - w.z; const dl = Math.hypot(dx, dz);
      if (dl < speed * 1.5) { w.from = w.to; const [a, b] = pick(); w.to = a === w.from ? b : (r() < 0.5 ? a : b); if (w.to === w.from) w.to = (w.from + 1) % places.length; continue; }
      dx /= dl; dz /= dl;
      // the trail potential's slope, as a unit-ish vector scaled by how worn the ground is around
      const e = cell, gx = (Vat(w.x + e, w.z) - Vat(w.x - e, w.z)) / (2 * e), gz = (Vat(w.x, w.z + e) - Vat(w.x, w.z - e)) / (2 * e), gl = Math.hypot(gx, gz);
      let ex = dx, ez = dz;
      if (gl > 1e-6) { const pull = attraction * Math.min(1, gl * cell * 4 / Gmax * 8); ex += gx / gl * pull; ez += gz / gl * pull; }
      if (groundAt) { const h0 = groundAt(w.x, w.z), hx = (groundAt(w.x + e, w.z) - h0) / e, hz = (groundAt(w.x, w.z + e) - h0) / e, climb = ex * hx + ez * hz; ex -= hx * climb * 3; ez -= hz * climb * 3; }
      // never walk away from the goal
      if (ex * dx + ez * dz < 0.2) { ex = dx; ez = dz; }
      const el = Math.hypot(ex, ez) || 1;
      w.x += ex / el * speed; w.z += ez / el * speed;
      const j = idx(w.x, w.z); G[j] += intensity * (1 - G[j] / Gmax);
    }
    if (t % 10 === 0) for (let j = 0; j < N; j++) G[j] *= 1 - 10 / decay;
  }
  let gm = 0; for (let j = 0; j < N; j++) gm = Math.max(gm, G[j]);
  const wear = Float32Array.from(G, g => g / (gm || 1));
  // the worn routes: least-cost routes where trodden ground is cheap
  const minWear = o.minWear ?? 0.15, H = { nx, nz, dx: cell, origin: [x0, z0], data: new Float32Array(N) };
  const cost = { nx, nz, dx: cell, origin: [x0, z0], data: Float32Array.from(wear, v => 4 / (0.15 + v) - 3.5) };
  const pairs = routePairs(o.routes ?? null, trips, places);
  const net = new Network({ snap: cell * 1.2, cell: cell * 8 }), paths = [];
  for (const k of pairs) {
    const [a, b] = k.split(',').map(Number);
    const res = leastCostRoute(H, [places[a].x, places[a].z], [places[b].x, places[b].z], { reach: 2, slopeWeight: 0, steepCost: 0, cost, samples: 2 });
    if (!res.ok) continue;
    const pts = chaikin(simplifyLine(res.points, cell * 0.6), 2);
    paths.push(pts); net.addPolyline(pts, { kind: 0, width: 3 });
  }
  return { wear: { nx, nz, dx: cell, origin: [x0, z0], data: wear }, paths, network: net, minWear };
}

// Join dead ends to the street ahead of them (within reach, roughly straight on), and drop the short spurs that remain.
export function tidyNetwork(net, { reach = 40, spur = 12, attr = null } = {}) {
  let joined = 0, dropped = 0;
  for (const n of net.nodes()) {
    if (net.degree(n) !== 1) continue;
    const e = net.adj[n][0], m = net.other(e, n), dx = net.x[n] - net.x[m], dz = net.z[n] - net.z[m], L = Math.hypot(dx, dz) || 1;
    const x1 = net.x[n] + dx / L * reach, z1 = net.z[n] + dz / L * reach;
    let best = null;
    for (const f of net.edgesNear(Math.min(net.x[n], x1), Math.min(net.z[n], z1), Math.max(net.x[n], x1), Math.max(net.z[n], z1))) {
      if (f === e || net.a[f] === n || net.b[f] === n) continue;
      const q = segIntersect([net.x[n], net.z[n]], [x1, z1], [net.x[net.a[f]], net.z[net.a[f]]], [net.x[net.b[f]], net.z[net.b[f]]]);
      if (q && q.t > 1e-6 && (!best || q.t < best.t)) best = q;
    }
    if (best) { net.addSegment(net.x[n], net.z[n], best.x, best.z, attr ?? net.attr[e]); joined++; }
  }
  // short dead-end spurs
  let changed = true;
  while (changed) {
    changed = false;
    for (const n of net.nodes()) if (net.degree(n) === 1) { const e = net.adj[n][0]; if (net.length(e) < spur && net.degree(net.other(e, n)) > 2) { net.removeEdge(e); dropped++; changed = true; } }
  }
  return { joined, dropped };
}

export { distToSegment };
