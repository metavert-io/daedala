// Lightning that chooses its path by physics. Browser-safe: plain JavaScript, no three.js, no Node APIs.
//
// The stepped leader grows by the dielectric breakdown model (Niemeyer, Pietronero and Wiesmann 1984, Phys. Rev. Lett. 52,
// 1033): the electric potential is solved on a lattice (Laplace's equation, red-black SOR) with the cloud base at the
// cloud's potential (1), the ground and grounded conductors at 0 and the channel at the cloud's potential less a small drop
// along it; each step one lattice site next to the channel joins it, chosen with probability proportional to |E|^eta, E the
// potential difference across the bond to it. Sites where the field is below `threshold` of the strongest do not break down
// (the leader advances from its stressed tips; without it a 1 km bolt at 4 m cells is a bush of ten thousand sites, the
// model's own branching at that scale). The potential starts as the cloud's undisturbed field (a ramp from the ground to the
// cloud base in every column), relaxed round the conductors; after each step it is relaxed in a window round the new site,
// which keeps a bolt in a 400 m x 400 m x 1 km box at 4 m cells near 50-100 ms. The box's sides let the field through.
// growDBM runs the same growth in the classic radial geometry (a seed in a circle held at the other potential) to check it
// against the published fractal dimensions.
//
// Tall grounded objects pull the zero potential up into the field and concentrate it round their tops, but at a few metres
// a cell that reaches only tens of metres: what gives them most of their strikes is the upward connecting leader. When the
// leader comes within the striking distance of a grounded object (the electrogeometric model: r = 10 I^0.65 m for a peak
// current of I kA; Love 1973), an upward leader grows from it (by the same rule, held at the ground's potential) and the two
// grow toward each other until they touch; flat ground starts one at a slightly shorter distance (0.9 r, as electrogeometric
// models of lines use). The lattice path is then smoothed and refined by midpoint displacement into segments of a few metres
// whose direction changes by about 16 degrees on average seen from the side, as measured on photographs of real channels
// (Hill 1968, J. Geophys. Res. 73, 1897; Idone and Orville 1988, Geophys. Res. Lett. 15, 645).
//
// createLightning({ cloud: { y, center: [x, z], radius, pull? (0..1: how strongly the leader keeps under the cloud's centre,
//   where its charge is; 0, the default, lets the field alone decide) }, groundAt: (x, z) => y, conductors?: [{ x, z, y0?, top, radius? }],
//   bounds: { min: [x, y, z], max: [x, y, z] }, cell = 4 (m), eta = 2.5, threshold = 0.85, current = 30 (kA, peak), seed = 0,
//   drop = 0.05 (the share of the cloud's mean field the channel keeps along itself), segment = 3 (m), window = 6 (cells),
//   sweeps = 4, maxSteps, most (the most points the bolt may be refined into: an op's node limits; past it, over_limit
//   before a segment's points are made; default none), mem (an op's node account, { reserve(values, what) }: the refined
//   points counted on it as they are made; default none), work (an op's work counter, { add(units) }: the lattice's sites as
//   it is set up, every site each relaxation passes over, and every candidate and site each step looks at, counted before
//   each pass; default none) })
// -> { points: Float32Array (x, y, z), parent: Int32Array (-1 the start, at the cloud base), main: Uint8Array (1 on the
//      channel the return stroke follows, cloud to strike point), width: Float32Array (1 on the main channel, less on branches
//      by their size), order: Int32Array (0 main, 1 its branches, ...), branch: Int32Array (one run of points per branch; a
//      branch's first point's parent is on the branch it leaves), time: Float32Array (ms after the leader set out that it
//      reached each point), strike: { x, y, z, conductor: index or -1 }, length (m of the main channel), steps (leader
//      steps: lattice sites grown), timing: { leaderMs, returnStrokeUs, restrikes: [ms after the first return stroke...] },
//      strikeDistance (m) }
// strikeDistance(currentKA) -> m;  thunderDelay(distanceM, temperatureC = 15) -> s (the speed of sound in dry air).
// growDBM({ dimension: 2 | 3, radius, eta, sites, seed, diagonal, window, sweeps }) -> { points (lattice offsets from the
//   seed), parent, count, radius, massDimension, gyrationDimension };  massRadiusDimension(points, dimension, rmin, rmax) -> D.

import { overLimit } from '../geo/limits.js';

const FREE = 0, EDGE = 1, GROUND = 2, COND = 3, DOWN = 4, UP = 5, WALL = 6;
const LEADER_SPEED = 2e5;        // m/s, a stepped leader's mean speed (Rakov and Uman 2003, Lightning: Physics and Effects)
const RETURN_SPEED = 1e8;        // m/s, a return stroke's (about a third of the speed of light)
const GROUND_FACTOR = 0.9;       // flat ground strikes at this share of the striking distance to an object

// mulberry32, as daedala's rng: the same seed gives the same bolt on every machine
function rng(seed = 0) {
  let a = (seed >>> 0) ^ 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const gauss = rand => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());

// The striking distance (m) of the electrogeometric model for a first return stroke of currentKA kA peak.
export function strikeDistance(currentKA) { return 10 * Math.pow(Math.max(currentKA, 0), 0.65); }

// Seconds for thunder to travel distanceM metres: the speed of sound in dry air, 331.3 sqrt(1 + T / 273.15) m/s (340.3 at 15 C).
export function thunderDelay(distanceM, temperatureC = 15) { return distanceM / (331.3 * Math.sqrt(1 + temperatureC / 273.15)); }

// ------------------------------------------------------------------------------------------------ the lattice and its growth
// A lattice of nx x ny x nz sites (nz = 1: a plane), index i + nx (j + ny k), with the potential phi and what each site is.
function lattice(nx, ny, nz) {
  return { nx, ny, nz, sy: nx, sz: nx * ny, phi: new Float64Array(nx * ny * nz), kind: new Uint8Array(nx * ny * nz) };
}

// The sites a relaxation of this box passes over in one sweep (clamped as relax clamps it)
function boxSites(L, i0, i1, j0, j1, k0, k1) {
  const di = Math.min(i1, L.nx - 2) - Math.max(i0, 1) + 1, dj = Math.min(j1, L.ny - 2) - Math.max(j0, 1) + 1;
  const dk = L.nz === 1 ? 1 : Math.min(k1, L.nz - 2) - Math.max(k0, 1) + 1;
  return Math.max(0, di) * Math.max(0, dj) * Math.max(0, dk);
}
// Red-black SOR over a box of sites (clamped inside the lattice's outer layer, which is always fixed).
function relax(L, i0, i1, j0, j1, k0, k1, sweeps, omega) {
  const { nx, ny, nz, sy, sz, phi, kind } = L;
  i0 = Math.max(i0, 1); i1 = Math.min(i1, nx - 2); j0 = Math.max(j0, 1); j1 = Math.min(j1, ny - 2);
  if (nz === 1) {
    for (let s = 0; s < sweeps; s++) for (let c = 0; c < 2; c++) for (let j = j0; j <= j1; j++) {
      const st = i0 + ((i0 + j + c) & 1);
      for (let x = st + nx * j, e = i1 + nx * j; x <= e; x += 2) {
        if (kind[x] !== FREE) continue;
        phi[x] += omega * ((phi[x - 1] + phi[x + 1] + phi[x - sy] + phi[x + sy]) * 0.25 - phi[x]);
      }
    }
    return;
  }
  k0 = Math.max(k0, 1); k1 = Math.min(k1, nz - 2);
  const sixth = 1 / 6;
  // the box's sides let the field through (zero flux): their sites copy the one inside after every half-sweep
  const walls = [];
  if (i0 === 1) walls.push([0, 1]);
  if (i1 === nx - 2) walls.push([nx - 1, -1]);
  if (k0 === 1) walls.push([0, sz]);
  if (k1 === nz - 2) walls.push([(nz - 1) * sz, -sz]);
  for (let s = 0; s < sweeps; s++) for (let c = 0; c < 2; c++) {
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) {
      const st = i0 + ((i0 + j + k + c) & 1);
      for (let x = st + nx * (j + ny * k), e = i1 + nx * (j + ny * k); x <= e; x += 2) {
        if (kind[x] !== FREE) continue;
        phi[x] += omega * ((phi[x - 1] + phi[x + 1] + phi[x - sy] + phi[x + sy] + phi[x - sz] + phi[x + sz]) * sixth - phi[x]);
      }
    }
    for (const [base, inward] of walls) {
      if (inward === 1 || inward === -1) { for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) { const x = base + nx * (j + ny * k); if (kind[x] === WALL) phi[x] = phi[x + inward]; } }
      else for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const x = base + i + nx * j; if (kind[x] === WALL) phi[x] = phi[x + inward]; }
    }
  }
}

// Growth neighbourhoods: the 4 or 8 sites round one in a plane, the 6 or 26 in space. dist in lattice units.
function neighbourhood(L, diagonal) {
  const out = [], plane = L.nz === 1;
  for (let dk = plane ? 0 : -1; dk <= (plane ? 0 : 1); dk++) for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
    const m = Math.abs(di) + Math.abs(dj) + Math.abs(dk);
    if (!m || (!diagonal && m > 1)) continue;
    out.push({ di, dj, dk, off: di + L.sy * dj + L.sz * dk, dist: Math.sqrt(m) });
  }
  return out;
}

// The dielectric breakdown growth of one or two clusters on a lattice. Cluster 0 is held above its surroundings (it grows
// where (its potential - phi) is largest), cluster 1 below them (where phi - its potential is). E at a candidate is that
// difference over the bond's length to the power `bond` (1: the field along the bond; 0: the difference across it, which
// does not favour the lattice's axes over its diagonals). Each site's potential is its parent's less (cluster 0) or plus
// (cluster 1) dropPerCell per unit of lattice distance. After a site joins, the potential is relaxed in a window round it
// and the weights E^eta of the candidates in that window are brought up to date. With a threshold, only candidates whose E
// is at least that share of the largest can grow, and those below `prune` times it are dropped from the lists now and then.
function grower(L, { eta, diagonal, rand, window: W, sweeps, omega = 1.6, dropPerCell = 0, threshold = 0, prune = 0.5, bond = 1, count = null }) {
  const nbr = neighbourhood(L, diagonal), { nx, ny, phi, kind } = L, plane = L.nz === 1;
  const sites = { idx: [], parent: [], cluster: [], pot: [], step: [] };
  const siteAt = new Map();   // lattice index -> site
  const cand = [0, 1].map(() => ({ n: 0, idx: new Int32Array(1024), par: new Int32Array(1024), w: new Float64Array(1024), d: new Float32Array(1024), ijk: new Int32Array(3072), slot: new Map() }));
  let steps = 0;
  const coords = x => { const i = x % nx, r = (x - i) / nx, j = r % ny; return [i, j, (r - j) / ny]; };
  const weight = (c, q) => {
    const C = cand[c], e = (c === 0 ? sites.pot[C.par[q]] - phi[C.idx[q]] : phi[C.idx[q]] - sites.pot[C.par[q]]) / (bond === 1 ? C.d[q] : Math.pow(C.d[q], bond));
    return e > 0 ? Math.pow(e, eta) : 0;
  };
  const grow = C => {
    const g = (A, T) => { const b = new T(2 * A.length); b.set(A); return b; };
    C.idx = g(C.idx, Int32Array); C.par = g(C.par, Int32Array); C.w = g(C.w, Float64Array); C.d = g(C.d, Float32Array); C.ijk = g(C.ijk, Int32Array);
  };
  // a site joins cluster c (parent site p, -1 for a seed); returns what it touches: { site, ground, conductor, other }
  function join(x, c, p, pot) {
    const s = sites.idx.length;
    sites.idx.push(x); sites.parent.push(p); sites.cluster.push(c); sites.pot.push(pot); sites.step.push(steps);
    siteAt.set(x, s); kind[x] = c === 0 ? DOWN : UP; phi[x] = pot;
    const C = cand[c], touch = { site: s, ground: -1, conductor: -1, other: -1 };
    const [i, j, k] = coords(x);
    for (const o of nbr) {
      const y = x + o.off, ky = kind[y];
      if (ky === FREE) {
        const q = C.slot.get(y);
        if (q === undefined) {
          if (C.n === C.idx.length) grow(C);
          const r = C.n++;
          C.idx[r] = y; C.par[r] = s; C.d[r] = o.dist; C.ijk[r * 3] = i + o.di; C.ijk[r * 3 + 1] = j + o.dj; C.ijk[r * 3 + 2] = k + o.dk;
          C.slot.set(y, r);
        } else if (o.dist < C.d[q]) { C.par[q] = s; C.d[q] = o.dist; }
      } else if (ky === GROUND && touch.ground < 0) touch.ground = y;
      else if (ky === COND && touch.conductor < 0) touch.conductor = y;
      else if (ky === (c === 0 ? UP : DOWN) && touch.other < 0) touch.other = siteAt.get(y);
    }
    // relax round the new site, then refresh the weights of both clusters' candidates in the window
    box(i - W, i + W, j - W, j + W, plane ? 0 : k - W, plane ? 0 : k + W, sweeps);
    return touch;
  }
  // relax a box of sites and refresh the weights of the candidates in it (every candidate of both clusters looked at)
  function box(i0, i1, j0, j1, k0, k1, n) {
    count?.(boxSites(L, i0, i1, j0, j1, k0, k1) * n + cand[0].n + cand[1].n);
    relax(L, i0, i1, j0, j1, k0, k1, n, omega);
    for (let cc = 0; cc < 2; cc++) {
      const D = cand[cc], ijk = D.ijk;
      for (let q = 0; q < D.n; q++) {
        const a = ijk[q * 3], b = ijk[q * 3 + 1], e = ijk[q * 3 + 2];
        if (a >= i0 && a <= i1 && b >= j0 && b <= j1 && e >= k0 && e <= k1) D.w[q] = weight(cc, q);
      }
    }
  }
  // take candidate r out of list D (the last one fills its slot)
  const remove = (D, r) => { D.slot.delete(D.idx[r]); const last = --D.n; if (r !== last) { D.idx[r] = D.idx[last]; D.par[r] = D.par[last]; D.w[r] = D.w[last]; D.d[r] = D.d[last]; D.ijk.copyWithin(r * 3, last * 3, last * 3 + 3); D.slot.set(D.idx[r], r); } };
  // one step of cluster c: pick a candidate by |E|^eta and join it; null when nothing can grow. With an aim (lattice
  // coordinates), only candidates nearer to it than the site they grow from are considered (if there are any).
  function step(c, aim = null, pull = null) {
    const C = cand[c], w0 = C.w;
    // (its candidates looked at: for the strongest, the total and the pick, and the prune now and then; again for a pull or
    // an aim)
    count?.(C.n * (4 + (pull ? 1 : 0) + (aim ? 1 : 0)));
    // a pull (the downward leader kept under its cloud's charge): each candidate's weight scaled by how far it stays from the
    // vertical axis through pull.at, relative to pull.radius (lattice units)
    let w = w0;
    if (pull) { w = new Float64Array(C.n); for (let q = 0; q < C.n; q++) { const a = C.ijk[q * 3] - pull.at[0], e = C.ijk[q * 3 + 2] - pull.at[1], r2 = (a * a + e * e) / (pull.radius * pull.radius); w[q] = w0[q] * Math.exp(-pull.strength * r2); } }
    let ok = null;
    if (aim) {
      ok = new Uint8Array(C.n);
      let any = false;
      for (let q = 0; q < C.n; q++) {
        const [pi, pj, pk] = coords(sites.idx[C.par[q]]), a = C.ijk[q * 3] - aim[0], b = C.ijk[q * 3 + 1] - aim[1], e = C.ijk[q * 3 + 2] - aim[2];
        if (a * a + b * b + e * e < (pi - aim[0]) ** 2 + (pj - aim[1]) ** 2 + (pk - aim[2]) ** 2) { ok[q] = 1; any = true; }
      }
      if (!any) ok = null;
    }
    let total = 0, most = 0;
    if (threshold > 0) for (let q = 0; q < C.n; q++) if (w[q] > most && (!ok || ok[q])) most = w[q];
    const cut = threshold > 0 ? Math.pow(threshold, eta) * most : 0;
    // with a threshold, sites far below it (the field round the old channel only weakens as the leader goes on) are dropped
    // from the list now and then; one comes back if a site next to it joins
    if (threshold > 0 && !ok && !pull && steps % 16 === 0 && C.n > 256) {
      const drop = Math.pow(threshold * prune, eta) * most;
      for (let q = C.n - 1; q >= 0; q--) if (w[q] < drop) remove(C, q);
    }
    for (let q = 0; q < C.n; q++) if (w[q] >= cut && (!ok || ok[q])) total += w[q];
    if (!(total > 0)) return null;
    let u = rand() * total, q = -1;
    for (let r = 0; r < C.n; r++) { if (w[r] < cut || !(w[r] > 0) || (ok && !ok[r])) continue; q = r; u -= w[r]; if (u <= 0) break; }
    const x = C.idx[q], p = C.par[q], d = C.d[q];
    // take it out of its list, and out of the other cluster's
    remove(C, q);
    const other = cand[1 - c], qo = other.slot.get(x);
    if (qo !== undefined) remove(other, qo);
    steps++;
    return join(x, c, p, sites.pot[p] + (c === 0 ? -1 : 1) * dropPerCell * d);
  }
  // seed a cluster at a lattice site (relaxing a wider window round it first)
  function seed(x, c, pot) {
    const [i, j, k] = coords(x);
    kind[x] = c === 0 ? DOWN : UP; phi[x] = pot;
    count?.(boxSites(L, i - 2 * W, i + 2 * W, j - 2 * W, j + 2 * W, plane ? 0 : k - 2 * W, plane ? 0 : k + 2 * W) * sweeps * 3);
    relax(L, i - 2 * W, i + 2 * W, j - 2 * W, j + 2 * W, plane ? 0 : k - 2 * W, plane ? 0 : k + 2 * W, sweeps * 3, omega);
    return join(x, c, -1, pot);
  }
  return { sites, seed, step, coords, box, get steps() { return steps; } };
}

// ------------------------------------------------------------------------------------------------ the classic radial check
// The dielectric breakdown model as Niemeyer, Pietronero and Wiesmann ran it: one seed at the centre of a circle (or sphere)
// of radius `radius` lattice units, the seed at potential 1 and the circle at 0, the cluster grown to `sites` sites (or until
// it comes within 4 sites of the circle). Their fractal dimension in the plane: 1.75 +- 0.02 for eta = 1, 1.89 +- 0.01 for
// eta = 0.5 (eta = 1 is diffusion-limited aggregation's class, 1.71).
export function growDBM({ dimension = 2, radius = 60, eta = 1, sites = 8000, seed = 0, diagonal = false, window = 10, sweeps = 8 } = {}) {
  const R = radius, n = 2 * R + 3, c = R + 1, plane = dimension === 2;
  const L = lattice(n, n, plane ? 1 : n), r0 = 0.5;
  for (let k = 0; k < L.nz; k++) for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = i + n * (j + n * k), r = Math.hypot(i - c, j - c, plane ? 0 : k - c);
    if (r >= R) { L.kind[x] = EDGE; L.phi[x] = 0; continue; }
    const rr = Math.max(r, r0);
    L.phi[x] = plane ? 1 - Math.log(rr / r0) / Math.log(R / r0) : (1 / rr - 1 / R) / (1 / r0 - 1 / R);
  }
  const g = grower(L, { eta, diagonal, rand: rng(seed), window, sweeps });
  const centre = c + n * (c + n * (plane ? 0 : c));
  g.seed(centre, 0, 1);
  let rmax = 0;
  while (g.sites.idx.length < sites) {
    const t = g.step(0); if (!t) break;
    const [i, j, k] = g.coords(g.sites.idx[t.site]);
    rmax = Math.max(rmax, Math.hypot(i - c, j - c, plane ? 0 : k - c));
    if (rmax > R - 4) break;
  }
  const N = g.sites.idx.length, points = new Int32Array(N * dimension);
  for (let s = 0; s < N; s++) {
    const [i, j, k] = g.coords(g.sites.idx[s]);
    points[s * dimension] = i - c; points[s * dimension + 1] = j - c; if (!plane) points[s * dimension + 2] = k - c;
  }
  return { points, parent: Int32Array.from(g.sites.parent), count: N, radius: rmax, massDimension: massRadiusDimension(points, dimension, 3, rmax * 0.6), gyrationDimension: gyrationDimension(points, dimension) };
}

// The mass-radius dimension: the slope of ln N(< r) against ln r for r from rmin to rmax (N(< r) sites within r of the seed).
export function massRadiusDimension(points, dimension, rmin, rmax) {
  const n = points.length / dimension, rs = new Float64Array(n);
  for (let s = 0; s < n; s++) { let q = 0; for (let c = 0; c < dimension; c++) q += points[s * dimension + c] ** 2; rs[s] = Math.sqrt(q); }
  rs.sort();
  const xs = [], ys = [];
  for (let r = rmin, cnt = 0; r <= rmax; r *= 1.12) { while (cnt < n && rs[cnt] <= r) cnt++; xs.push(Math.log(r)); ys.push(Math.log(cnt)); }
  return slope(xs, ys);
}
// The radius of gyration as the cluster grew: R_g ~ N^(1/D).
function gyrationDimension(points, dimension) {
  const xs = [], ys = [], sum = new Float64Array(dimension);
  let sq = 0;
  for (let s = 0; s < points.length / dimension; s++) {
    for (let c = 0; c < dimension; c++) { const v = points[s * dimension + c]; sum[c] += v; sq += v * v; }
    const m = s + 1;
    if (m >= 50 && m % 10 === 0) { let rg2 = sq / m; for (let c = 0; c < dimension; c++) rg2 -= (sum[c] / m) ** 2; xs.push(Math.log(Math.sqrt(rg2))); ys.push(Math.log(m)); }
  }
  return slope(xs, ys);
}
function slope(xs, ys) {
  const n = xs.length, mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0, sxx = 0;
  for (let k = 0; k < n; k++) { sxy += (xs[k] - mx) * (ys[k] - my); sxx += (xs[k] - mx) ** 2; }
  return sxy / sxx;
}

// ------------------------------------------------------------------------------------------------ a bolt
export function createLightning(opts) {
  const o = { cell: 4, eta: 2.5, threshold: 0.85, current: 30, seed: 0, drop: 0.05, segment: 3, window: 6, sweeps: 4, conductors: [], ...opts };
  const bad = m => { throw new Error(`createLightning: ${m}`); };
  const { cloud, groundAt, bounds } = o;
  if (!cloud || !Number.isFinite(cloud.y) || !Array.isArray(cloud.center) || !(cloud.radius >= 0)) bad('cloud needs { y, center: [x, z], radius }');
  if (!(o.eta > 0) || !(o.threshold >= 0 && o.threshold < 1) || !(o.current > 0) || !(o.segment > 0) || !(o.window >= 1) || !(o.sweeps >= 1)) bad('eta, current, segment > 0; 0 <= threshold < 1; window, sweeps >= 1');
  if (typeof groundAt !== 'function') bad('groundAt must be a function (x, z) => y');
  if (!bounds || !Array.isArray(bounds.min) || !Array.isArray(bounds.max)) bad('bounds needs { min: [x, y, z], max: [x, y, z] }');
  const h = o.cell, [x0, y0, z0] = bounds.min, [x1, y1, z1] = bounds.max;
  if (!(h > 0)) bad('cell must be > 0');
  if (!(x1 - x0 >= 4 * h && z1 - z0 >= 4 * h && y1 - y0 >= 4 * h)) bad(`bounds must be at least 4 cells (${4 * h} m) on every side`);
  if (cloud.y > y1 || cloud.y < y0 + 4 * h) bad(`the cloud base (y ${cloud.y}) must be inside the bounds (y ${y0 + 4 * h}..${y1})`);
  const nx = Math.floor((x1 - x0) / h + 1e-9) + 1, ny = Math.floor((y1 - y0) / h + 1e-9) + 1, nz = Math.floor((z1 - z0) / h + 1e-9) + 1;
  if (nx * ny * nz > 32e6) bad(`${nx} x ${ny} x ${nz} sites is too many: use a larger cell or smaller bounds`);
  const count = o.work ? n => o.work.add(n) : null;
  count?.(nx * ny * nz);   // (the lattice set up, site by site)
  const rand = rng(o.seed), L = lattice(nx, ny, nz), { phi, kind, sy, sz } = L;
  const X = i => x0 + i * h, Y = j => y0 + j * h, Z = k => z0 + k * h;
  const I = x => Math.min(nx - 2, Math.max(1, Math.round((x - x0) / h))), J = y => Math.min(ny - 2, Math.max(1, Math.round((y - y0) / h))), K = z => Math.min(nz - 2, Math.max(1, Math.round((z - z0) / h)));
  const at = (i, j, k) => i + nx * (j + ny * k);
  const cloudJ = Math.min(ny - 1, Math.ceil((cloud.y - y0) / h - 1e-9));   // the first layer at or above the cloud base

  // the cloud's undisturbed field: in every column a ramp from the ground (0) to the cloud base (1)
  const ground = new Float32Array(nx * nz);
  let gmin = Infinity, gmax = -Infinity;
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
    const g0 = groundAt(X(i), Z(k));
    if (!Number.isFinite(g0)) bad(`groundAt(${X(i)}, ${Z(k)}) is ${g0}`);
    const g = Math.max(g0, y0);   // the box's floor is ground wherever the terrain is lower
    if (g >= cloud.y - 2 * h) bad(`the ground at (${X(i)}, ${Z(k)}) is ${g}, not below the cloud base (${cloud.y}) by 2 cells`);
    ground[i + nx * k] = g; gmin = Math.min(gmin, g); gmax = Math.max(gmax, g);
    for (let j = 0; j < ny; j++) {
      const x = at(i, j, k), y = Y(j);
      if (j >= cloudJ) { kind[x] = EDGE; phi[x] = 1; }
      else if (y <= g) { kind[x] = GROUND; phi[x] = 0; }
      else { phi[x] = (y - g) / (cloud.y - g); if (i === 0 || k === 0 || i === nx - 1 || k === nz - 1) kind[x] = WALL; }
    }
  }
  const groundNear = (x, z) => ground[I(x) + nx * K(z)];

  // grounded conductors: their sites held at 0, the field round them relaxed
  const conductors = (o.conductors ?? []).map((c, n) => {
    if (!Number.isFinite(c.x) || !Number.isFinite(c.z) || !Number.isFinite(c.top)) bad(`conductor ${n} needs x, z and top`);
    const base = Number.isFinite(c.y0) ? c.y0 : groundAt(c.x, c.z), radius = c.radius ?? 0.3;
    if (!(c.top > base)) bad(`conductor ${n}: top (${c.top}) must be above its base (${base})`);
    if (c.top >= cloud.y - 2 * h) bad(`conductor ${n} reaches within 2 cells of the cloud base`);
    if (c.x < x0 + h || c.x > x1 - h || c.z < z0 + h || c.z > z1 - h) bad(`conductor ${n} at (${c.x}, ${c.z}) is outside the bounds`);
    return { x: c.x, z: c.z, base, top: c.top, radius };
  });
  const condAt = new Map();   // lattice index -> conductor
  const condTop = conductors.map((c, n) => {
    const ci = I(c.x), ck = K(c.z), rc = Math.floor(c.radius / h + 0.5);
    let topJ = J(c.top);
    count?.(rc >= 0 ? (2 * rc + 1) ** 2 * Math.max(0, topJ - Math.max(1, J(c.base) - 1) + 1) : 0);   // (its sites: a disc's columns)
    for (let dk = -rc; dk <= rc; dk++) for (let di = -rc; di <= rc; di++) {
      if (di * di + dk * dk > rc * rc + 1e-9) continue;
      for (let j = Math.max(1, J(c.base) - 1); j <= topJ; j++) { const x = at(ci + di, j, ck + dk); if (kind[x] === FREE || kind[x] === GROUND) { kind[x] = COND; phi[x] = 0; condAt.set(x, n); } }
    }
    return at(ci, topJ, ck);
  });
  if (conductors.length) {
    // relax round them: the union of their windows when they stand together, else each on its own
    const win = conductors.map(c => { const r = Math.max(3, Math.ceil(1.2 * (c.top - c.base) / h)); return [I(c.x) - r, I(c.x) + r, J(c.base) - 2, J(c.top) + r, K(c.z) - r, K(c.z) + r]; });
    const vol = w => (w[1] - w[0] + 1) * (w[3] - w[2] + 1) * (w[5] - w[4] + 1);
    const box = win.reduce((a, w) => [Math.min(a[0], w[0]), Math.max(a[1], w[1]), Math.min(a[2], w[2]), Math.max(a[3], w[3]), Math.min(a[4], w[4]), Math.max(a[5], w[5])]);
    const each = win.reduce((t, w) => t + vol(w), 0);
    for (const w of vol(box) <= each ? [box] : win) { count?.(boxSites(L, w[0], w[1], w[2], w[3], w[4], w[5]) * 30); relax(L, w[0], w[1], w[2], w[3], w[4], w[5], 30, 1.8); }
  }

  // the leader sets out from a point under the cloud base within radius of its centre
  const a = 2 * Math.PI * rand(), rr = cloud.radius * Math.sqrt(rand());
  const sx = Math.min(x1 - 2 * h, Math.max(x0 + 2 * h, cloud.center[0] + rr * Math.cos(a))), szz = Math.min(z1 - 2 * h, Math.max(z0 + 2 * h, cloud.center[1] + rr * Math.sin(a)));
  const startIdx = at(I(sx), cloudJ - 1, K(szz));
  if (kind[startIdx] !== FREE) bad('the leader has nowhere to start: the ground or a conductor is right under the cloud');
  const H = cloud.y - (gmin + gmax) / 2;
  const g = grower(L, { eta: o.eta, diagonal: true, rand, window: o.window, sweeps: o.sweeps, dropPerCell: o.drop * h / H, threshold: o.threshold, prune: 0.9, bond: 0, count });
  const pullOf = cloud.pull > 0 ? { at: [(cloud.center[0] - x0) / h, (cloud.center[1] - z0) / h], radius: Math.max(2, (cloud.radius + 30) / h), strength: 3 * cloud.pull } : null;
  g.seed(startIdx, 0, 1);

  const rs = Math.max(1.5 * h, strikeDistance(o.current)), rg = Math.max(1.5 * h, GROUND_FACTOR * rs);
  const site = s => { const [i, j, k] = g.coords(g.sites.idx[s]); return [X(i), Y(j), Z(k)]; };
  const maxSteps = o.maxSteps ?? 40 * ny + 4000;
  let target = null;   // { x, y, z, conductor, up (its upward leader's first site, -1 none), direct? } once chosen
  let link = null;     // [downward site, upward site] where they touched, or [downward site, -1] to join it to the target
  let lowest = 0, gap = null;
  const launch = (s, cn) => {
    let A, cell;
    if (cn >= 0) { const c = conductors[cn]; A = [c.x, c.top, c.z]; cell = condTop[cn] + sy; }
    else {
      // the nearest point of the ground to the leader's tip
      const [px, py, pz] = site(s), r = Math.ceil(rg / h) + 1, pi = I(px), pk = K(pz);
      count?.(Math.max(0, Math.min(nz - 2, pk + r) - Math.max(1, pk - r) + 1) * Math.max(0, Math.min(nx - 2, pi + r) - Math.max(1, pi - r) + 1) + ny);
      let best = Infinity, bi = pi, bk = pk;
      for (let k = Math.max(1, pk - r); k <= Math.min(nz - 2, pk + r); k++) for (let i = Math.max(1, pi - r); i <= Math.min(nx - 2, pi + r); i++) {
        const d = Math.hypot(X(i) - px, ground[i + nx * k] - py, Z(k) - pz);
        if (d < best) { best = d; bi = i; bk = k; }
      }
      A = [X(bi), ground[bi + nx * bk], Z(bk)];
      let j = 1; while (j < ny - 1 && kind[at(bi, j, bk)] === GROUND) j++;
      cell = at(bi, j, bk);
    }
    if (kind[cell] !== FREE) return { x: A[0], y: A[1], z: A[2], conductor: cn, up: -1, direct: true, cell };
    const t = g.seed(cell, 1, 0);
    if (t.other >= 0) link = [t.other, t.site];
    return { x: A[0], y: A[1], z: A[2], conductor: cn, up: t.site };
  };
  const closest = s => {   // which object the site at s is within striking distance of (conductors first), or null
    count?.(8 * conductors.length + 1);   // (each conductor's distance, about eight sites' relaxation)
    const [px, py, pz] = site(s);
    let best = -1, ratio = Infinity;
    conductors.forEach((c, n) => {
      const dh = Math.max(0, Math.hypot(px - c.x, pz - c.z) - c.radius), dv = py > c.top ? py - c.top : py < c.base ? c.base - py : 0;
      const q = Math.hypot(dh, dv) / rs;
      if (q <= ratio) { ratio = q; best = n; }
    });
    const qg = (py - groundNear(px, pz)) / rg;
    if (qg < ratio) { ratio = qg; best = -1; }
    return ratio <= 1 ? best : null;
  };
  let turn = 0;
  while (!link && g.steps < maxSteps) {
    // once an upward leader has set out it takes two steps to the downward leader's one, heading for the downward leader's
    // nearest site: the field between them, which the windows round each step resolve only near each tip, draws it there
    const up = target && !target.direct && ++turn % 3 !== 0;
    const t = g.step(up ? 1 : 0, up && gap?.pair ? g.coords(g.sites.idx[gap.pair[0]]) : null, up ? null : pullOf);
    if (!t) { if (up) { target.direct = true; continue; } break; }
    if (t.other >= 0) { link = up ? [t.other, t.site] : [t.site, t.other]; break; }
    if (!up && (t.ground >= 0 || t.conductor >= 0)) {
      // the leader reached the ground or a conductor itself
      const cn = t.conductor >= 0 ? condAt.get(t.conductor) : -1, [px, , pz] = site(t.site);
      target = cn >= 0 ? { x: conductors[cn].x, y: conductors[cn].top, z: conductors[cn].z, conductor: cn, up: -1 } : { x: px, y: groundAt(px, pz), z: pz, conductor: -1, up: -1 };
      link = [t.site, -1]; break;
    }
    if (!up) {
      if (site(t.site)[1] < site(lowest)[1]) lowest = t.site;
      if (!target) { const cn = closest(t.site); if (cn !== null) { target = launch(t.site, cn); if (target.up >= 0) gap = { d: Infinity, pair: null, from: target.up }; } }
    }
    if (gap && !link) {
      // the two leaders feel each other across the gap: keep the closest pair of their sites and relax the box between them
      // (the window round each new site alone would leave an upward leader blind to a downward one tens of metres off)
      const from = gap.from ?? t.site, p = site(from), other = g.sites.cluster[from] === 0 ? 1 : 0;
      gap.from = undefined;
      count?.(g.sites.idx.length);
      for (let q = 0; q < g.sites.idx.length; q++) if (g.sites.cluster[q] === other) {
        const r = site(q), d = (r[0] - p[0]) ** 2 + (r[1] - p[1]) ** 2 + (r[2] - p[2]) ** 2;
        if (d < gap.d) { gap.d = d; gap.pair = other === 0 ? [q, from] : [from, q]; }
      }
      if (gap.pair) {
        const [a, b] = gap.pair.map(q => g.coords(g.sites.idx[q])), m = 4;
        g.box(Math.min(a[0], b[0]) - m, Math.max(a[0], b[0]) + m, Math.min(a[1], b[1]) - m, Math.max(a[1], b[1]) + m, Math.min(a[2], b[2]) - m, Math.max(a[2], b[2]) + m, 8);
      }
    }
  }
  if (!link) {
    // out of steps without touching: join the leader's nearest point to its target (or its lowest to the ground below) directly
    if (!target) { const [px, , pz] = site(lowest); target = { x: px, y: groundAt(px, pz), z: pz, conductor: -1, up: -1 }; link = [lowest, -1]; }
    else {
      let best = 0, bd = Infinity;
      count?.(g.sites.idx.length);
      for (let s = 0; s < g.sites.idx.length; s++) if (g.sites.cluster[s] === 0) { const p = site(s), d = Math.hypot(p[0] - target.x, p[1] - target.y, p[2] - target.z); if (d < bd) { bd = d; best = s; } }
      link = [best, -1];
    }
  }
  if (link[1] === -1) target.up = -1;
  return assemble(g, site, link, target, cloud, o, rand, h);
}

// The tree of lattice sites from the cloud to the strike point, smoothed and refined into the bolt.
function assemble(g, site, [down, up], target, cloud, o, rand, h) {
  const S = g.sites, n = S.idx.length, most = o.most ?? Infinity;
  // node 0..n-1 the sites, n the start in the cloud, n + 1 the strike point. Parent links run from the cloud.
  const parent = new Int32Array(n + 2).fill(-2), P = new Float64Array((n + 2) * 3), when = new Float64Array(n + 2);
  for (let s = 0; s < n; s++) { const p = site(s); for (let c = 0; c < 3; c++) P[s * 3 + c] = p[c] + (rand() - 0.5) * 0.6 * h; when[s] = S.step[s]; if (S.cluster[s] === 0) parent[s] = S.parent[s] >= 0 ? S.parent[s] : n; }
  const root = n, end = n + 1;
  P[root * 3] = P[0]; P[root * 3 + 1] = cloud.y; P[root * 3 + 2] = P[2]; parent[root] = -1; when[root] = 0;
  P[end * 3] = target.x; P[end * 3 + 1] = target.y; P[end * 3 + 2] = target.z;
  if (up >= 0) {
    // the upward leader hangs from where it touched: its path back to the object reversed, its other branches as they were
    let prev = down;
    for (let s = up; s >= 0; s = S.parent[s]) { const next = S.parent[s]; parent[s] = prev; prev = s; if (next < 0) { parent[end] = s; break; } }
    for (let s = 0; s < n; s++) if (S.cluster[s] === 1 && parent[s] === -2) parent[s] = S.parent[s];
  } else parent[end] = down;
  when[end] = g.steps;
  // keep only what reaches the cloud (an upward leader that never touched is dropped)
  const N = n + 2, keep = new Uint8Array(N), children = Array.from({ length: N }, () => []);
  const reaches = new Int8Array(N);   // 0 unknown, 1 yes, -1 no
  reaches[root] = 1;
  const reach = s => { const path = []; let t = s; while (t >= 0 && reaches[t] === 0) { path.push(t); t = parent[t]; } const r = t >= 0 && reaches[t] === 1 ? 1 : -1; for (const q of path) reaches[q] = r; return r; };
  for (let s = 0; s < N; s++) if (parent[s] !== -2 && reach(s) === 1) keep[s] = 1;
  for (let s = 0; s < N; s++) if (keep[s] && s !== root) children[parent[s]].push(s);
  // the main channel, subtree sizes, heirs (the child that continues a branch: the main one, else the largest)
  const onMain = new Uint8Array(N);
  for (let s = end; s >= 0; s = parent[s]) onMain[s] = 1;
  const order = [], size = new Float64Array(N);
  (function walk() { const st = [root]; while (st.length) { const s = st.pop(); order.push(s); for (const c of children[s]) st.push(c); } })();
  for (let q = order.length - 1; q >= 0; q--) { const s = order[q]; size[s] += 1; if (s !== root) size[parent[s]] += size[s]; }
  const heir = new Int32Array(N).fill(-1);
  for (const s of order) { let best = -1; for (const c of children[s]) if (best < 0 || onMain[c] > onMain[best] || (onMain[c] === onMain[best] && size[c] > size[best])) best = c; heir[s] = best; }
  let mainSize = 0; for (let s = 0; s < N; s++) mainSize += onMain[s];
  const nodeWidth = s => (onMain[s] ? 1 : Math.min(0.6, Math.max(0.04, 0.6 * Math.sqrt(size[s] / mainSize))));
  // branches: from the root along heirs; every other child starts a branch of its own
  const out = { P: [], parent: [], main: [], width: [], order: [], branch: [], time: [] }, emitted = new Int32Array(N).fill(-1);
  const smoothed = new Float64Array(N * 3);
  const queue = [[root, -1, 0]];   // [first node, the node it hangs from, order]
  const sigma = 0.08;              // midpoint displacement per unit of segment length (with the smoothing: Hill's 16 degrees)
  for (let b = 0; b < queue.length; b++) {
    const [first, from, ord] = queue[b];
    const chain = []; for (let s = first; s >= 0; s = heir[s]) chain.push(s);
    // positions: the point it hangs from (already smoothed), then its own (lattice sites moved up to 0.3 cell at random, so no
    // branch runs along the lattice); smoothed four times with the ends held
    const pts = [], nodes = from >= 0 ? [from, ...chain] : chain;
    for (const s of nodes) pts.push(s === from ? [smoothed[s * 3], smoothed[s * 3 + 1], smoothed[s * 3 + 2]] : [P[s * 3], P[s * 3 + 1], P[s * 3 + 2]]);
    for (let pass = 0; pass < 4; pass++) {
      const prev = pts.map(p => p.slice());
      for (let q = 1; q < pts.length - 1; q++) for (let c = 0; c < 3; c++) pts[q][c] = 0.25 * prev[q - 1][c] + 0.5 * prev[q][c] + 0.25 * prev[q + 1][c];
    }
    nodes.forEach((s, q) => { if (s !== from) { smoothed[s * 3] = pts[q][0]; smoothed[s * 3 + 1] = pts[q][1]; smoothed[s * 3 + 2] = pts[q][2]; } });
    // emit: refine each segment by midpoint displacement down to about `segment` metres (its points counted before they are
    // made: each midpoint's own array and the lists of them while a segment is made, seven numbers in plain arrays and nine
    // in the typed ones made from them, about fifty values a point)
    const room = k => {
      if (out.main.length + k > most) overLimit(`lightning would refine its bolt into more than ${most} points (segments of about ${o.segment} m on a lattice of ${h} m cells), more than a node may have`, 'A longer segment, a coarser cell, or fewer bolts.');
      o.mem?.reserve(50 * k, "the refined bolt's points");
    };
    const emit = (p, par, s, w, t) => { const id = out.main.length; out.P.push(p[0], p[1], p[2]); out.parent.push(par); out.main.push(s >= 0 && onMain[s] ? 1 : 0); out.width.push(w); out.order.push(ord); out.branch.push(b); out.time.push(t); return id; };
    let last = from >= 0 ? emitted[from] : -1;
    for (let q = 0; q < nodes.length; q++) {
      const s = nodes[q];
      if (s === from) continue;
      if (q > 0) {
        const a = pts[q - 1], c = pts[q], sa = nodes[q - 1], len = Math.hypot(c[0] - a[0], c[1] - a[1], c[2] - a[2]);
        const levels = Math.max(0, Math.ceil(Math.log2(len / o.segment)));
        room(2 ** levels);
        const mids = refine(a, c, levels, sigma, rand), m = mids.length + 1;
        const wc = nodeWidth(s), wa = sa === from ? wc : nodeWidth(sa), ta = when[sa], tc = when[s];
        // points inside a segment are on the main channel when both its ends are
        mids.forEach((p, r) => { const f = (r + 1) / m, id = emit(p, last, onMain[sa] && onMain[s] ? sa : -1, wa + (wc - wa) * f, ta + (tc - ta) * f); last = id; });
      }
      if (q === 0) room(1);
      last = emitted[s] = emit(pts[q], last, s, nodeWidth(s), when[s]);
    }
    chain.forEach(s => { for (const c of children[s]) if (c !== heir[s]) queue.push([c, s, ord + 1]); });
  }
  const M = out.main.length, points = Float32Array.from(out.P), main = Uint8Array.from(out.main);
  let length = 0;
  for (let q = 0; q < M; q++) if (main[q] && out.parent[q] >= 0 && main[out.parent[q]]) { const p = out.parent[q]; length += Math.hypot(points[q * 3] - points[p * 3], points[q * 3 + 1] - points[p * 3 + 1], points[q * 3 + 2] - points[p * 3 + 2]); }
  // timing: the leader at its mean speed down the main channel; the return stroke up it at a third of light's; then the
  // flash's later strokes (a quarter of flashes have one stroke, the rest about four; intervals log-normal round 60 ms)
  const total = Math.max(1, g.steps), ms = length / LEADER_SPEED * 1000;
  const time = Float32Array.from(out.time, t => t / total * ms);
  const restrikes = [];
  let t = 0;
  while (restrikes.length < 9 && rand() < 0.75) { t += 60 * Math.exp(0.5 * gauss(rand)); restrikes.push(Math.round(t * 10) / 10); }
  return {
    points, parent: Int32Array.from(out.parent), main, width: Float32Array.from(out.width), order: Int32Array.from(out.order), branch: Int32Array.from(out.branch), time,
    strike: { x: target.x, y: target.y, z: target.z, conductor: target.conductor }, length, steps: g.steps,
    timing: { leaderMs: ms, returnStrokeUs: length / RETURN_SPEED * 1e6, restrikes },
    strikeDistance: strikeDistance(o.current),
  };
}

// Midpoint displacement between a and b, `levels` times: each midpoint moved off the line by a 2D Gaussian (perpendicular to
// its segment) of sigma times the segment's length. Returns the new points in order (not a or b).
function refine(a, b, levels, sigma, rand) {
  if (levels <= 0) return [];
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], len = Math.hypot(d[0], d[1], d[2]) || 1, u = d.map(v => v / len);
  // two directions across the segment
  const helper = Math.abs(u[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  let p = [u[1] * helper[2] - u[2] * helper[1], u[2] * helper[0] - u[0] * helper[2], u[0] * helper[1] - u[1] * helper[0]];
  const pl = Math.hypot(p[0], p[1], p[2]); p = p.map(v => v / pl);
  const q = [u[1] * p[2] - u[2] * p[1], u[2] * p[0] - u[0] * p[2], u[0] * p[1] - u[1] * p[0]];
  const g1 = gauss(rand) * sigma * len, g2 = gauss(rand) * sigma * len;
  const m = [0, 1, 2].map(c => (a[c] + b[c]) / 2 + p[c] * g1 + q[c] * g2);
  return [...refine(a, m, levels - 1, sigma, rand), m, ...refine(m, b, levels - 1, sigma, rand)];
}
