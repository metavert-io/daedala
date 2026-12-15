// A climbing route over a mountain, planned the way a guidebook line goes, and the anchors a climber would need on it.
// Plain JavaScript (no three.js): the route op, tests and pages share it.
//
//   1. The ground: a height field with what lies on it (surface: rock, ice, firn, snow, glacier ice, moraine; the glacier;
//      open crevasses and the snowbridges over them; the bergschrund; serac blocks; a cornice and its fracture line; snow
//      depth), and what the planner reads off it: slope, distance to the nearest crevasse and serac, lines of weakness
//      (grooves and cracks: ground concave across the fall line; ramps and ledges: ground flatter than the face round it).
//   2. The line: least cost (A*) from waypoint to waypoint over the grid, 16 headings. Walking ground costs by Tobler's
//      hiking function; steep snow, scrambling and climbing cost more and more with the angle, less along weaknesses;
//      open crevasses, serac blocks and the cornice back to its fracture line cannot be entered; a snowbridge can, at a
//      price (short crossings); crevasse lips and serac walls are given a berth. Then smoothed and resampled every metre.
//   3. Sections: each metre is hiking, glacier, icefall, bergschrund, pitch (technical), snow slope or ridge (or the summit),
//      by its ground and angle, filtered so short flickers join their neighbours. Each section has its grade.
//   4. Pitches: the technical ground cut into rope lengths with belays at ledges, never more than `maxPitch` apart.
//   5. Anchors, by rule: a belay station at each belay (two bolts and chains in rock, two ice screws in ice, two pickets or a
//      deadman in snow), only on sound ground; on each pitch a first piece soon off the belay, a piece before every hard or
//      exposed move and within a spacing that tightens as the climbing gets harder; fixed lines on the pitches and on exposed
//      traverses, anchored at both ends and every 15 to 30 m, with a sling where the rope would cross a rock edge; a
//      handline over the bergschrund; wands across the glacier (closer at snowbridges); cairns along the moraine path.
//
// planRoute(ground, { waypoints: [[x, z], ...] (start first, summit last), ...settings, limits?, mem? }) -> { samples,
//   sections, pitches, anchors, lines, moves, grades, report }. A caller that does not trust its settings (an op) gives its
//   node's limits, which hold the legs' searches to a work budget (WORK_LIMITS.routeLegs: the cells of every leg's box), and
//   its memory account ({ reserve(words, what) }: geo/limits.js nodeMemory), which the line, its dense copy and the samples
//   (one every step metres of its length, with the anchors and lines that follow them) are counted against before they are
//   made. A page gives neither.
// makeGround({ nx, nz, dx, origin: [x, z] (first cell's centre), height, layers: { surface, glacier, crevasse, bridge,
//   schrund, serac, cornice, blocked (water, private ground: never entered), icefall (1 in the icefall's zone), snowDepth, ledge,
//   weakness }, mem }) -> ground: its grids (slope, gradients, surface and snow depth where not given, the distances to
//   crevasses and seracs, weakness and ledges where not given) made on mem, the node's account (an op's: ctx), else on one of
//   its own

import { anchorFrame, ropePoint, throughPoint, toWorld } from '../geo/gear.js';
import { nodeMemory, plannedWork } from '../geo/limits.js';

export const SURFACE = { rock: 0, ice: 1, firn: 2, snow: 3, glacier: 4, moraine: 5 };
export const SURFACE_NAMES = ['rock', 'ice', 'firn', 'snow', 'glacier ice', 'moraine'];
export const SECTIONS = ['hike', 'glacier', 'icefall', 'bergschrund', 'pitch', 'snow', 'ridge', 'summit'];
export const ANCHOR_KINDS = ['station', 'bolt', 'piton', 'screw', 'vthread', 'picket', 'deadman', 'sling', 'wand', 'cairn'];
const DEG = 180 / Math.PI;

export const DEFAULTS = {
  maxPitch: 55,            // m of rope between belays at most
  minPitch: 22,            // m: a belay sooner than this only at the top of the ground
  pitchAngle: 45,          // deg: snow and firn this steep or more are climbed in pitches
  rockPitchAngle: 47,      // deg: rock and ice this steep or more are pitches (below it: scrambling, moved together)
  snowAngle: 27,           // deg: snow this steep is a snow slope (boot track on steep snow)
  fixedEvery: [15, 30],    // m between a fixed line's anchors
  wandEvery: 30,           // m between wands on the glacier
  cairnEvery: 45,          // m between cairns on the moraine path
  crevasseMargin: 6,       // m of berth from open crevasses
  seracMargin: 10,         // m of berth from serac walls
  icefallReach: 30,        // m: glacier this near seracs is the icefall
  exposedDrop: 30,         // m: a move above this drop is exposed
  summitLength: 6,         // m at the end that are the summit
  bridgeMin: 0.35,         // a snowbridge this strong (0..1) can be crossed
  bridgeCost: 5,           // cost factor on a snowbridge
  descentCost: 0,          // extra cost on climbing down steep ground: a move down ground steeper than about 45 deg costs up to
                           // 1 + descentCost times as much (at 70 deg and more): down-climbing is slow and the worst place to fall,
                           // so a party traverses below a hump rather than over it and down its far side (0: off)
  smooth: 6,               // smoothing passes over the planned line
  step: 1,                 // m between samples
  margin: 200,             // m round the waypoints the planner may wander
  eyeHeight: 1.65,
};

// --------------------------------------------------------------------------------------------------------- the ground
export function makeGround({ nx, nz, dx, origin, height, layers = {}, mem = nodeMemory(undefined, 'route') }) {
  const N = nx * nz, x0 = origin[0], z0 = origin[1];
  const L = name => (layers[name] && layers[name].length === N ? layers[name] : null);
  const H = height;
  const cell = (x, z) => [Math.min(Math.max(Math.round((x - x0) / dx), 0), nx - 1), Math.min(Math.max(Math.round((z - z0) / dx), 0), nz - 1)];
  const bil = (A, x, z) => {
    const fx = Math.min(Math.max((x - x0) / dx, 0), nx - 1.0001), fz = Math.min(Math.max((z - z0) / dx, 0), nz - 1.0001);
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, k = j * nx + i;
    return (A[k] * (1 - u) + A[k + 1] * u) * (1 - v) + (A[k + nx] * (1 - u) + A[k + nx + 1] * u) * v;
  };
  // slope (deg) per cell from central differences
  const grid = what => mem.alloc(Float32Array, N, `the ground's ${what}`);
  const slope = grid('slope'), gx = grid('gradients'), gz = grid('gradients');
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i, a = H[j * nx + Math.max(i - 1, 0)], b = H[j * nx + Math.min(i + 1, nx - 1)], c = H[Math.max(j - 1, 0) * nx + i], d = H[Math.min(j + 1, nz - 1) * nx + i];
    gx[k] = (b - a) / (dx * (Math.min(i + 1, nx - 1) - Math.max(i - 1, 0)) || 1); gz[k] = (d - c) / (dx * (Math.min(j + 1, nz - 1) - Math.max(j - 1, 0)) || 1);
    slope[k] = Math.atan(Math.hypot(gx[k], gz[k])) * DEG;
  }
  // surface: given, or rock where steep and snow elsewhere
  let surface = L('surface');
  if (!surface) { surface = grid('surface'); for (let k = 0; k < N; k++) surface[k] = slope[k] > 40 ? SURFACE.rock : SURFACE.snow; }
  const zero = grid('empty layer');
  const glacier = L('glacier') ?? zero, icefall = L('icefall') ?? zero, crevasse = L('crevasse') ?? zero, bridge = L('bridge') ?? zero, schrund = L('schrund') ?? zero, serac = L('serac') ?? zero, cornice = L('cornice') ?? zero, blocked = L('blocked') ?? zero;
  let snowDepth = L('snowDepth');
  if (!snowDepth) { snowDepth = grid('snow depth'); for (let k = 0; k < N; k++) { const s = surface[k]; snowDepth[k] = s === SURFACE.snow ? 2 : s === SURFACE.firn ? 4 : 0; } }
  // distances (m) to open crevasses (the bergschrund's gap counts) and to serac blocks
  const crevDist = distanceTo(nx, nz, dx, k => (crevasse[k] > 0.5 || schrund[k] > 0.5) && bridge[k] < 0.5, mem);
  const seracDist = distanceTo(nx, nz, dx, k => serac[k] > 0.5, mem);
  // weakness and ledges where not given: concave across the fall line (grooves, cracks) and flatter than the face round it
  let weakness = L('weakness'), ledge = L('ledge');
  if (!weakness || !ledge) {
    const W = grid('weakness'), Lg = grid('ledges'), r = Math.max(1, Math.round(6 / dx));
    const around = boxMean(slope, nx, nz, r, mem);
    for (let j = 1; j < nz - 1; j++) for (let i = 1; i < nx - 1; i++) {
      const k = j * nx + i, g = Math.hypot(gx[k], gz[k]);
      if (around[k] < 35) continue;
      // curvature across the fall line: the second derivative along the contour (positive: a groove)
      const ux = g > 1e-6 ? -gz[k] / g : 1, uz = g > 1e-6 ? gx[k] / g : 0;
      const hp = bil(H, x0 + (i + ux) * dx, z0 + (j + uz) * dx), hm = bil(H, x0 + (i - ux) * dx, z0 + (j - uz) * dx);
      const curv = (hp + hm - 2 * H[k]) / (dx * dx);
      W[k] = Math.min(1, Math.max(0, curv * 4));
      Lg[k] = Math.min(1, Math.max(0, (around[k] - slope[k] - 10) / 20));
      W[k] = Math.max(W[k], Lg[k] * 0.6);
    }
    weakness = weakness ?? W; ledge = ledge ?? Lg;
  }
  const at = (A, x, z) => { const [i, j] = cell(x, z); return A[j * nx + i]; };
  const g = {
    nx, nz, dx, x0, z0, H, slope, gx, gz, surface, glacier, icefall, crevasse, bridge, schrund, serac, cornice, blocked, snowDepth, crevDist, seracDist, weakness, ledge,
    cell, bil, at,
    heightAt: (x, z) => bil(H, x, z),
    normalAt(x, z) { const hx = (bil(H, x + dx * 0.5, z) - bil(H, x - dx * 0.5, z)) / dx, hz = (bil(H, x, z + dx * 0.5) - bil(H, x, z - dx * 0.5)) / dx, l = Math.sqrt(1 + hx * hx + hz * hz); return [-hx / l, 1 / l, -hz / l]; },
    slopeAt(x, z) { const n = g.normalAt(x, z); return Math.acos(Math.min(1, n[1])) * DEG; },
    surfaceAt: (x, z) => Math.round(at(surface, x, z)),
  };
  return g;
}

function boxMean(A, nx, nz, r, mem) {
  const tmp = mem.alloc(Float32Array, A.length, "the slope's mean (a pass)"), out = mem.alloc(Float32Array, A.length, "the slope's mean");
  for (let j = 0; j < nz; j++) { let s = 0, c = 0; for (let i = -r; i < nx + r; i++) { if (i + r < nx && i + r >= 0) { s += A[j * nx + i + r]; c++; } if (i - r - 1 >= 0 && i - r - 1 < nx) { s -= A[j * nx + i - r - 1]; c--; } if (i >= 0 && i < nx) tmp[j * nx + i] = s / c; } }
  for (let i = 0; i < nx; i++) { let s = 0, c = 0; for (let j = -r; j < nz + r; j++) { if (j + r < nz && j + r >= 0) { s += tmp[(j + r) * nx + i]; c++; } if (j - r - 1 >= 0 && j - r - 1 < nz) { s -= tmp[(j - r - 1) * nx + i]; c--; } if (j >= 0 && j < nz) out[j * nx + i] = s / c; } }
  return out;
}

// distance (m) from every cell to the nearest cell where inside(k): two chamfer passes (3-4 weights: within 8 % of Euclidean)
export function distanceTo(nx, nz, dx, inside, mem = nodeMemory(undefined, 'route')) {
  const D = mem.alloc(Float32Array, nx * nz, 'the distances').fill(1e9), a = dx, b = dx * Math.SQRT2;
  for (let k = 0; k < nx * nz; k++) if (inside(k)) D[k] = 0;
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i; let d = D[k];
    if (i > 0) d = Math.min(d, D[k - 1] + a);
    if (j > 0) { d = Math.min(d, D[k - nx] + a); if (i > 0) d = Math.min(d, D[k - nx - 1] + b); if (i < nx - 1) d = Math.min(d, D[k - nx + 1] + b); }
    D[k] = d;
  }
  for (let j = nz - 1; j >= 0; j--) for (let i = nx - 1; i >= 0; i--) {
    const k = j * nx + i; let d = D[k];
    if (i < nx - 1) d = Math.min(d, D[k + 1] + a);
    if (j < nz - 1) { d = Math.min(d, D[k + nx] + a); if (i < nx - 1) d = Math.min(d, D[k + nx + 1] + b); if (i > 0) d = Math.min(d, D[k + nx - 1] + b); }
    D[k] = d;
  }
  return D;
}

// ------------------------------------------------------------------------------------------------------- the line
// the ground's own difficulty per cell (a factor on distance; Infinity where no one goes)
function cellCosts(G, o) {
  const N = G.nx * G.nz, C = new Float32Array(N);
  for (let k = 0; k < N; k++) {
    if (G.serac[k] > 0.5 || G.cornice[k] > 0.5 || G.blocked[k] > 0.5) { C[k] = Infinity; continue; }
    const open = G.crevasse[k] > 0.5 || G.schrund[k] > 0.5;
    if (open && G.bridge[k] < o.bridgeMin) { C[k] = Infinity; continue; }
    const th = G.slope[k], s = Math.round(G.surface[k]), w = G.weakness[k], snowy = s === SURFACE.snow || s === SURFACE.firn;
    let c;
    if (th < 30) c = 1 + th * 0.015;
    else if (th < (snowy ? o.pitchAngle : o.rockPitchAngle)) c = (snowy ? 1.8 : 2.4) + (th - 30) * 0.06;
    else c = (s === SURFACE.ice || s === SURFACE.glacier ? 3.5 : snowy ? 3.2 : 4.2) + (th - 45) * 0.12;
    if (th >= 38) c *= 1 - 0.5 * w;
    c *= [1.1, 1.6, 1.15, 1.2, 1.25, 1.15][s] ?? 1.2;
    // (loose moraine and scree steeper than 40 degrees: a bank no one climbs if there is any way round)
    if (s === SURFACE.moraine && th > 40) c *= 3 + (th - 40) * 0.2;
    if (open) c *= o.bridgeCost;
    if (G.glacier[k] > 0.5) c += 3 * Math.max(0, 1 - G.crevDist[k] / o.crevasseMargin);
    c += 4 * Math.max(0, 1 - G.seracDist[k] / o.seracMargin);
    C[k] = c;
  }
  return C;
}

const NB = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1], [1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]];

// every cell a straight segment passes through, in cell coordinates (cells centred on whole numbers), touching corners
// included (Amanatides and Woo, both cells taken where it passes exactly through a corner): ok(i, j) for each; false as soon
// as one is not
export function segmentCells(fx, fz, tx, tz, ok) {
  let i = Math.round(fx), j = Math.round(fz);
  const ti = Math.round(tx), tj = Math.round(tz), dx = tx - fx, dz = tz - fz;
  const si = Math.sign(dx), sj = Math.sign(dz);
  const tdx = si ? Math.abs(1 / dx) : Infinity, tdz = sj ? Math.abs(1 / dz) : Infinity;
  let tmx = si ? ((i + 0.5 * si) - fx) / dx : Infinity, tmz = sj ? ((j + 0.5 * sj) - fz) / dz : Infinity;
  if (!ok(i, j)) return false;
  for (let guard = 0; guard < 10000 && (i !== ti || j !== tj); guard++) {
    if (Math.abs(tmx - tmz) < 1e-9) { if (!ok(i + si, j) || !ok(i, j + sj)) return false; i += si; j += sj; tmx += tdx; tmz += tdz; }
    else if (tmx < tmz) { i += si; tmx += tdx; } else { j += sj; tmz += tdz; }
    if (tmx > 1 + 1e-9 && tmz > 1 + 1e-9 && (i !== ti || j !== tj)) { i = ti; j = tj; }
    if (!ok(i, j)) return false;
  }
  return true;
}

// the box a leg's search keeps to: round its two ends, margin metres wider each way, within the grid: [i0, i1, j0, j1]
function legBox(G, from, to, o) {
  const [si, sj] = G.cell(from[0], from[1]), [ti, tj] = G.cell(to[0], to[1]), pad = Math.round(o.margin / G.dx);
  return [Math.max(0, Math.min(si, ti) - pad), Math.min(G.nx - 1, Math.max(si, ti) + pad), Math.max(0, Math.min(sj, tj) - pad), Math.min(G.nz - 1, Math.max(sj, tj) + pad)];
}

// What a route holds on the heap, in 4-byte words: a cell of its line (the cell, its [x, z]); a point of the line's dense
// copy ([x, y, z]); a sample (its record of the ground there, about 25 numbers and four small arrays, and its share of the
// anchors, lines, moves and the packed detail that follow it: measured, some 800 bytes)
const ROUTE_WORDS = Object.freeze({ cell: 20, dense: 20, sample: 256 });

// A* over the grid between two points, inside a box; returns the cells' (x, z) or null
function leg(G, C, from, to, o) {
  const { nx, nz, dx, x0, z0, H } = G;
  const [si, sj] = G.cell(from[0], from[1]), [ti, tj] = G.cell(to[0], to[1]);
  const [i0, i1, j0, j1] = legBox(G, from, to, o);
  const N = nx * nz, dist = new Float64Array(N).fill(Infinity), parent = new Int32Array(N).fill(-1), done = new Uint8Array(N);
  const s = sj * nx + si, t = tj * nx + ti;
  // the ends are always enterable (a waypoint on a bridge or a ledge)
  const cost = k => (k === s || k === t ? Math.min(C[k], 4) : C[k]);
  const hx = x0 + ti * dx, hz = z0 + tj * dx, hy = H[t];
  const heur = k => 0.84 * Math.hypot(x0 + (k % nx) * dx - hx, H[k] - hy, z0 + Math.floor(k / nx) * dx - hz);
  const heap = new Heap(); dist[s] = 0; heap.push(heur(s), s);
  while (heap.size) {
    const u = heap.pop(); if (done[u]) continue; done[u] = 1;
    if (u === t) break;
    const ui = u % nx, uj = (u - ui) / nx, cu = cost(u);
    for (const [di, dj] of NB) {
      const vi = ui + di, vj = uj + dj;
      if (vi < i0 || vi > i1 || vj < j0 || vj > j1) continue;
      const v = vj * nx + vi; if (done[v]) continue;
      let cv = cost(v);
      if (!Number.isFinite(cv) || !Number.isFinite(cu)) continue;
      // a diagonal or a knight's move: every cell it passes through (corners included) may be entered, and it costs the
      // dearest of them (no cutting a crevasse's corner, no hopping a narrow one)
      if (di && dj) {
        let worst = cv;
        if (!segmentCells(ui, uj, vi, vj, (ci, cj) => { const c = cost(cj * nx + ci); if (!Number.isFinite(c)) return false; if (c > worst) worst = c; return true; })) continue;
        cv = worst;
      }
      const h = dx * Math.hypot(di, dj), dy = H[v] - H[u], L3 = Math.hypot(h, dy), grade = dy / h;
      const mean = (cu + cv) / 2;
      // walking ground: Tobler's hiking function (time per metre); climbing ground is already priced by its factor
      const effort = mean < 2.5 ? Math.exp(3.5 * Math.min(Math.abs(grade + 0.05), 1.2)) / 1.19 : 1;
      // (down steep ground: dearer, by descentCost, from 45 deg to 70)
      const down = o.descentCost > 0 && grade < -1 ? 1 + o.descentCost * Math.min(1, (-grade - 1) / 1.75) : 1;
      const d = dist[u] + L3 * mean * effort * down;
      if (d < dist[v]) { dist[v] = d; parent[v] = u; heap.push(d + heur(v), v); }
    }
  }
  if (!Number.isFinite(dist[t])) return null;
  // (the line's cells, counted before they are listed: up to every cell of the box, round a maze of seracs)
  if (o.mem) { let n = 0; for (let k = t; k >= 0; k = parent[k]) n++; o.mem.reserve(n * ROUTE_WORDS.cell, "the route's line (a leg's cells)"); }
  const cells = []; for (let k = t; k >= 0; k = parent[k]) cells.push(k); cells.reverse();
  return { cells, cost: dist[t] };
}

class Heap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(key, id) { const k = this.k, v = this.v; let i = k.length; k.push(key); v.push(id); while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= key) break; k[i] = k[p]; v[i] = v[p]; i = p; } k[i] = key; v[i] = id; }
  pop() { const k = this.k, v = this.v, top = v[0], lk = k.pop(), lv = v.pop(), n = k.length; if (n) { let i = 0; for (;;) { const a = 2 * i + 1, b = a + 1; let m = i, mk = lk; if (a < n && k[a] < mk) { m = a; mk = k[a]; } if (b < n && k[b] < mk) m = b; if (m === i) break; k[i] = k[m]; v[i] = v[m]; i = m; } k[i] = lk; v[i] = lv; } return top; }
}

// smoothing that never moves a point onto ground dearer than it was by much (or blocked)
function smoothLine(G, C, pts, passes) {
  const costAt = (x, z) => { const [i, j] = G.cell(x, z); return C[j * G.nx + i]; };
  for (let p = 0; p < passes; p++) {
    for (let k = 1; k + 1 < pts.length; k++) {
      const a = pts[k - 1], b = pts[k], c = pts[k + 1], x = b[0] * 0.5 + (a[0] + c[0]) * 0.25, z = b[1] * 0.5 + (a[1] + c[1]) * 0.25;
      const now = costAt(b[0], b[1]), then = costAt(x, z);
      if (!(Number.isFinite(then) && then <= now * 1.15 + 0.05)) continue;
      // (and the two segments it would make cross nothing blocked: a narrow crevasse between two points)
      const cc = (px, pz) => [(px - G.x0) / G.dx, (pz - G.z0) / G.dx], open = (ci, cj) => ci < 0 || cj < 0 || ci >= G.nx || cj >= G.nz || Number.isFinite(C[cj * G.nx + ci]);
      const clear = [a, c].every(e => { const [fx, fz] = cc(x, z), [tx, tz] = cc(e[0], e[1]); return segmentCells(fx, fz, tx, tz, open); });
      if (clear) { b[0] = x; b[1] = z; }
    }
  }
  return pts;
}

// ------------------------------------------------------------------------------------------------------- the route
export function planRoute(G, opts) {
  const o = { ...DEFAULTS, ...opts };
  const wp = o.waypoints;
  if (!wp || wp.length < 2) throw new Error('planRoute needs waypoints: the start, any via points, the summit');
  // (the legs' searches, each over its box: held to the work budget before any starts)
  if (o.limits) {
    let cells = 0; for (let k = 0; k + 1 < wp.length; k++) { const [i0, i1, j0, j1] = legBox(G, wp[k], wp[k + 1], o); cells += (i1 - i0 + 1) * (j1 - j0 + 1); }
    plannedWork(o.limits, 'routeLegs', cells, { where: 'route', product: `cells searched (${wp.length - 1} legs, each over its box of the ${G.nx} x ${G.nz} grid)`, ask: 'Fewer waypoints, a smaller margin or a coarser field' });
  }
  // (the cells' costs, and a leg's search, one leg at a time: its costs, parents and cells done, a cell each, on the account)
  o.mem?.reserve(G.nx * G.nz, "the cells' costs");
  o.mem?.reserve(Math.ceil(13 * G.nx * G.nz / 4), "a leg's search (one leg at a time)");
  const C = cellCosts(G, o);
  // 1. the line, leg by leg
  let xz = [], cost = 0;
  for (let k = 0; k + 1 < wp.length; k++) {
    const r = leg(G, C, wp[k], wp[k + 1], o);
    if (!r) return { ok: false, failedLeg: k, from: wp[k], to: wp[k + 1] };
    cost += r.cost;
    const pts = r.cells.map(c => [G.x0 + (c % G.nx) * G.dx, G.z0 + Math.floor(c / G.nx) * G.dx]);
    pts[0] = [wp[k][0], wp[k][1]]; pts[pts.length - 1] = [wp[k + 1][0], wp[k + 1][1]];
    xz.push(...(k ? pts.slice(1) : pts));
  }
  smoothLine(G, C, xz, o.smooth);
  // 2. samples every step metres of 3D arc (a dense copy of the line first, a few points a cell: counted before it is made)
  if (o.mem) { let n = 1; for (let k = 0; k + 1 < xz.length; k++) n += Math.max(1, Math.ceil(Math.hypot(xz[k + 1][0] - xz[k][0], xz[k + 1][1] - xz[k][1]) / (G.dx * 0.25))); o.mem.reserve(n * ROUTE_WORDS.dense, "the route's line (its dense copy)"); }
  const dense = [];
  for (let k = 0; k + 1 < xz.length; k++) {
    const a = xz[k], b = xz[k + 1], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (G.dx * 0.25)));
    for (let s = 0; s < n; s++) { const x = a[0] + (b[0] - a[0]) * s / n, z = a[1] + (b[1] - a[1]) * s / n; dense.push([x, G.heightAt(x, z), z]); }
  }
  { const e = xz[xz.length - 1]; dense.push([e[0], G.heightAt(e[0], e[1]), e[1]]); }
  // (one sample every step metres of the line's 3D length, and what follows them: counted before any is made)
  if (o.mem) {
    let L3 = 0; for (let k = 1; k < dense.length; k++) { const a = dense[k - 1], b = dense[k]; L3 += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]); }
    o.mem.reserve((Math.floor(L3 / o.step) + 3) * ROUTE_WORDS.sample, `the route's samples (one every ${o.step} m of its ${+L3.toPrecision(4)} m), its anchors and lines`);
  }
  const P = [dense[0]]; let acc = 0;
  for (let k = 1; k < dense.length; k++) {
    const a = dense[k - 1], b = dense[k], L = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    let t = o.step - acc;
    while (t <= L) { const f = t / L; P.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f]); t += o.step; }
    acc = L - (t - o.step);
  }
  if (Math.hypot(...P[P.length - 1].map((v, c) => v - dense[dense.length - 1][c])) > o.step * 0.3) P.push(dense[dense.length - 1]);
  // a sample the resampling left grazing a cell no one may enter (a crevasse's tip, a serac's corner) is moved off it, up to
  // a metre and a half, to the nearest clear ground
  const blockedAt = (x, z) => { const [i, j] = G.cell(x, z); return !Number.isFinite(C[j * G.nx + i]); };
  for (let k = 1; k + 1 < P.length; k++) {
    if (!blockedAt(P[k][0], P[k][2])) continue;
    let best = null;
    for (const r of [0.5, 1, 1.5]) { for (let a = 0; a < 16 && !best; a++) { const x = P[k][0] + r * Math.cos(a * Math.PI / 8), z = P[k][2] + r * Math.sin(a * Math.PI / 8); if (!blockedAt(x, z)) best = [x, G.heightAt(x, z), z]; } if (best) break; }
    if (best) P[k] = best;
  }
  const samples = describe(G, P, o);
  // 3. sections
  const sections = sectionise(samples, o);
  // 4..5. pitches and anchors
  const anchors = [], lines = [], moves = [], pitches = [];
  // every anchor: its frame (normal out, the fall line down) and where a fixed line would be tied off at it
  const add = a => {
    a.id = anchors.length; a.frame = anchorFrame(a.normal); a.rope = toWorld(a.frame, a.at, ropePoint(a.kind));
    // protection with a quickdraw: a fixed line passing it runs through the draw's lower carabiner (a redirect)
    if (a.role === 'protection' && a.draw === 'quickdraw') a.through = toWorld(a.frame, a.at, throughPoint(a.kind));
    anchors.push(a); return a;
  };
  add.list = anchors;
  placePitches(G, samples, sections, pitches, moves, add, o);
  placeFixedLines(G, samples, sections, pitches, anchors, lines, add, o);
  placeHandlines(G, samples, sections, lines, add, o);
  placeMarkers(G, samples, sections, add, o);
  const grades = [...new Set(sections.map(s => s.grade))];
  for (const s of sections) s.gradeIndex = grades.indexOf(s.grade);
  const report = check(G, samples, sections, pitches, anchors, lines, moves, o);
  return { ok: true, cost, samples, sections, pitches, anchors, lines, moves, grades, report, overall: overallGrade(sections, pitches) };
}

// what the ground is like at each sample
function describe(G, P, o) {
  const n = P.length, out = [];
  let s = 0;
  for (let k = 0; k < n; k++) {
    const [x, y, z] = P[k];
    if (k) s += Math.hypot(x - P[k - 1][0], y - P[k - 1][1], z - P[k - 1][2]);
    const a = P[Math.max(k - 2, 0)], b = P[Math.min(k + 2, n - 1)];
    let hx = b[0] - a[0], hz = b[2] - a[2]; const hl = Math.hypot(hx, hz) || 1; hx /= hl; hz /= hl;
    const N = G.normalAt(x, z), slope = Math.acos(Math.min(1, N[1])) * DEG, [i, j] = G.cell(x, z), c = j * G.nx + i;
    // the fall line (downhill, horizontal) and how much of the way runs across it
    const fl = Math.hypot(N[0], N[2]), fx = fl > 1e-6 ? N[0] / fl : 0, fz = fl > 1e-6 ? N[2] / fl : 0;
    const across = 1 - Math.abs(hx * fx + hz * fz);
    out.push({
      i: k, s, p: [x, y, z], N, slope, heading: [hx, hz], fall: [fx, fz], across,
      surface: Math.round(G.surface[c]), glacier: G.glacier[c] > 0.5, icefall: G.icefall[c] > 0.5, open: G.crevasse[c] > 0.5 || G.schrund[c] > 0.5, bridge: G.bridge[c],
      schrund: G.schrund[c] > 0.5, crevDist: G.crevDist[c], seracDist: G.seracDist[c], serac: G.serac[c] > 0.5,
      ledge: G.ledge[c], weakness: G.weakness[c], snowDepth: G.snowDepth[c],
      exposure: exposure(G, x, z, y), ridge: ridgeness(G, x, z, y, hx, hz),
    });
  }
  return out;
}

// how far a fall would go: down the fall line until the ground flattens out (or 600 m), plus a crevasse's depth at its lip
function exposure(G, x, z, y) {
  let cx = x, cz = z, flat = 0, low = y;
  for (let k = 0; k < 600; k++) {
    const n = G.normalAt(cx, cz), l = Math.hypot(n[0], n[2]);
    if (l < 1e-4) break;
    cx += n[0] / l * G.dx; cz += n[2] / l * G.dx;
    low = Math.min(low, G.heightAt(cx, cz));
    if (Math.acos(Math.min(1, n[1])) * DEG < 28) { if (++flat >= 3) break; } else flat = 0;
  }
  let e = y - low;
  const [i, j] = G.cell(x, z), c = j * G.nx + i;
  if (G.crevDist[c] < 2.5) e = Math.max(e, 25);
  return e;
}

// on a ridge: the highest ground within 15 m across the way is a crest (falling away on both sides of it: a sharp arete
// within 8 m, a broad one within 20 m), and the route keeps near it. The crest's drop (m: the lesser side, the 8 m measure
// or a third of the 20 m one), 0 when there is none.
function ridgeness(G, x, z, y, hx, hz) {
  const px = -hz, pz = hx;
  let best = -Infinity, off = 0;
  for (let o = -15; o <= 15; o += 1) { const h = G.heightAt(x + px * o, z + pz * o); if (h > best) { best = h; off = o; } }
  if (Math.abs(off) >= 15) return 0;
  const at = d => G.heightAt(x + px * (off + d), z + pz * (off + d));
  const near = Math.min(best - at(-8), best - at(8)), far = Math.min(best - at(-20), best - at(20));
  return Math.max(0, near, far >= 5 ? far / 3 + 2 : 0);
}

function techAngle(sm, o) { return sm.surface === SURFACE.snow || sm.surface === SURFACE.firn ? o.pitchAngle : o.rockPitchAngle; }

function classify(sm, total, o) {
  if (sm.s > total - o.summitLength) return 'summit';
  if (sm.schrund || (sm.open && sm.glacier && sm.slope > 30)) return 'bergschrund';
  // (the icefall: where the layer says, or near seracs; its steps up to 50 degrees are walked and cramponed, not pitched)
  if (sm.glacier && sm.icefall && sm.slope < 50) return 'icefall';
  if (sm.glacier && sm.slope < 35) return sm.seracDist < o.icefallReach ? 'icefall' : 'glacier';
  // (loose ground is never pitched: no anchor holds in it; a steep bank of it is scrambled)
  if (sm.slope >= techAngle(sm, o) && sm.surface !== SURFACE.moraine) return 'pitch';
  // (a moraine's crest is the moraine path, not a ridge to climb)
  if (sm.ridge > 3 && sm.slope < 50 && sm.surface !== SURFACE.moraine) return 'ridge';
  if ((sm.surface === SURFACE.snow || sm.surface === SURFACE.firn) && sm.slope >= o.snowAngle) return 'snow';
  return 'hike';
}

function sectionise(samples, o) {
  const total = samples[samples.length - 1].s, n = samples.length;
  let kind = samples.map(sm => classify(sm, total, o));
  // the bergschrund is the gap and a few metres each side of it
  const schr = kind.map(k => k === 'bergschrund');
  for (let k = 0; k < n; k++) if (schr[k]) for (let d = -3; d <= 4; d++) { const q = k + d; if (q >= 0 && q < n && kind[q] !== 'summit') kind[q] = 'bergschrund'; }
  // a majority over a window, then runs shorter than 10 m join their longer neighbour (the gap and the summit stay)
  const win = Math.max(2, Math.round((o.sectionWindow ?? 8) / o.step)), keep = new Set(['bergschrund', 'summit']);
  kind = kind.map((k, i) => {
    if (keep.has(k)) return k;
    const count = {}; for (let d = -win; d <= win; d++) { const q = kind[i + d]; if (q && !keep.has(q)) count[q] = (count[q] ?? 0) + 1; }
    // pitch wins ties: steep ground is never smoothed into walking
    return Object.entries(count).sort((a, b) => b[1] - a[1] || (b[0] === 'pitch') - (a[0] === 'pitch'))[0]?.[0] ?? k;
  });
  for (let pass = 0; pass < 8; pass++) {
    const runs = toRuns(kind);
    let changed = false;
    for (let r = 0; r < runs.length; r++) {
      const R = runs[r]; if (keep.has(R.kind)) continue;
      const len = samples[R.to].s - samples[R.from].s;
      if (len >= (o.minSection ?? 25) || runs.length === 1) continue;
      const prev = runs[r - 1], next = runs[r + 1];
      const pick = !prev ? next : !next ? prev : keep.has(prev.kind) ? next : keep.has(next.kind) ? prev : (prev.to - prev.from >= next.to - next.from ? prev : next);
      if (!pick || keep.has(pick.kind)) continue;
      for (let i = R.from; i <= R.to; i++) kind[i] = pick.kind;
      changed = true;
    }
    if (!changed) break;
  }
  // a short stretch of open glacier between two of the icefall is the icefall's (under 120 m)
  { const runs = toRuns(kind); for (let r = 1; r + 1 < runs.length; r++) if (runs[r].kind === 'glacier' && runs[r - 1].kind === 'icefall' && runs[r + 1].kind === 'icefall' && samples[runs[r].to].s - samples[runs[r].from].s < 120) for (let i = runs[r].from; i <= runs[r].to; i++) kind[i] = 'icefall'; }
  return toRuns(kind).map((R, idx) => {
    const ss = samples.slice(R.from, R.to + 1);
    for (const sm of ss) sm.section = idx;
    const ground = dominant(ss.map(sm => sm.surface)), maxSlope = Math.max(...ss.map(sm => sm.slope));
    const sec = { index: idx, kind: R.kind, from: R.from, to: R.to, s0: samples[R.from].s, s1: samples[R.to].s, length: samples[R.to].s - samples[R.from].s, rise: samples[R.to].p[1] - samples[R.from].p[1], ground, groundName: SURFACE_NAMES[ground], maxSlope: +maxSlope.toFixed(1), meanSlope: +(ss.reduce((a, sm) => a + sm.slope, 0) / ss.length).toFixed(1), maxExposure: Math.round(Math.max(...ss.map(sm => sm.exposure))) };
    sec.name = sectionName(sec);
    sec.grade = sectionGrade(sec, ss);
    return sec;
  });
}
const toRuns = kind => { const runs = []; for (let i = 0; i < kind.length; i++) { if (!runs.length || runs[runs.length - 1].kind !== kind[i]) runs.push({ kind: kind[i], from: i, to: i }); else runs[runs.length - 1].to = i; } return runs; };
const dominant = list => { const c = {}; for (const v of list) c[v] = (c[v] ?? 0) + 1; return +Object.entries(c).sort((a, b) => b[1] - a[1])[0][0]; };

function sectionName(sec) {
  switch (sec.kind) {
    case 'hike': return sec.ground === SURFACE.snow || sec.ground === SURFACE.firn ? 'Boot track' : sec.ground === SURFACE.moraine ? 'Moraine path' : sec.ground === SURFACE.rock ? 'Scramble' : 'Path on the ice';
    case 'glacier': return 'Glacier crossing';
    case 'icefall': return 'Icefall corridor';
    case 'bergschrund': return 'Bergschrund';
    case 'pitch': return sec.ground === SURFACE.rock ? 'Rock pitches' : sec.ground === SURFACE.glacier ? 'Ice step' : sec.ground === SURFACE.ice ? 'Ice pitches' : 'Steep snow pitches';
    case 'snow': return 'Snow slope';
    case 'ridge': return 'Summit ridge';
    case 'summit': return 'Summit';
  }
  return sec.kind;
}

// grades: hiking (T1..T6, the mountain hiking scale), alpine (F, PD, AD, D, TD), rock (UIAA I..VII), water ice (WI2..WI6),
// mixed (M3..M7) and snow by its angle
const UIAA = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];
export function rockGrade(slope, weakness) { const g = slope < 45 ? 1 : slope < 55 ? 2 : slope < 63 ? 3 : slope < 71 ? 4 : slope < 79 ? 5 : 6; return Math.max(0, g - (weakness > 0.5 ? 1 : 0)); }
export function iceGrade(slope) { return slope < 55 ? 2 : slope < 65 ? 3 : slope < 75 ? 4 : slope < 85 ? 5 : 6; }
function pitchGradeText(ss) {
  const sl = ss.map(sm => sm.slope).sort((a, b) => a - b), top = sl[Math.floor(sl.length * 0.9)] ?? sl[sl.length - 1];
  const w = ss.reduce((a, sm) => a + sm.weakness, 0) / ss.length, gnd = dominant(ss.map(sm => sm.surface));
  const mixed = ss.some(sm => sm.surface === SURFACE.rock) && ss.some(sm => sm.surface === SURFACE.ice);
  if (gnd === SURFACE.rock && !mixed) return { text: UIAA[rockGrade(top, w)], level: rockGrade(top, w) };
  if (mixed) { const m = Math.min(7, rockGrade(top, w) + 1); return { text: `M${m}`, level: m - 1 }; }
  if (gnd === SURFACE.ice || gnd === SURFACE.glacier) { const i = iceGrade(top); return { text: `WI${i}`, level: i }; }
  return { text: `snow ${Math.round(top)}°`, level: top > 60 ? 4 : top > 50 ? 3 : 2 };
}
function sectionGrade(sec, ss) {
  switch (sec.kind) {
    case 'hike': return sec.ground === SURFACE.rock ? (sec.meanSlope < 30 ? 'T4' : sec.meanSlope < 38 ? 'T5' : 'T6') : sec.meanSlope < 12 ? 'T2' : sec.meanSlope < 20 ? 'T3' : 'T4';
    case 'glacier': return 'F';
    case 'icefall': return 'PD';
    case 'bergschrund': return 'PD+';
    case 'pitch': return pitchGradeText(ss).text;
    case 'snow': return `PD, ${Math.round(sec.maxSlope)}°`;
    case 'ridge': return sec.maxExposure > 200 ? 'AD, exposed' : 'PD+';
    case 'summit': return '';
  }
  return '';
}
function overallGrade(sections, pitches) {
  const top = Math.max(0, ...pitches.map(p => p.level ?? 0));
  return ['PD', 'PD+', 'AD', 'AD+', 'D', 'D+', 'TD'][Math.min(6, Math.max(0, top - 1 + (sections.some(s => s.kind === 'ridge') ? 1 : 0)))];
}

// ------------------------------------------------------------------------------------------------------------ anchors
// what an anchor here would go into: 'rock', 'ice', 'snow' (hard: pickets), 'soft' (deep soft snow: a deadman), or null
// (unsound: loose moraine, a serac's face, snow too thin over rock to hold and too thick to clear)
export function anchorGround(G, x, z) {
  const [i, j] = G.cell(x, z), c = j * G.nx + i, s = Math.round(G.surface[c]), d = G.snowDepth[c];
  if (G.serac[c] > 0.5 || G.seracDist[c] < 1.5) return null;
  if ((G.crevasse[c] > 0.5 || G.schrund[c] > 0.5)) return null;
  if (s === SURFACE.moraine) return null;
  if (s === SURFACE.rock) return d < 0.3 ? 'rock' : d >= 0.9 ? (d >= 1.5 ? 'soft' : 'snow') : null;
  if (s === SURFACE.ice || s === SURFACE.glacier) return 'ice';
  if (s === SURFACE.firn) return 'snow';
  if (s === SURFACE.snow) return d >= 1.5 ? 'soft' : d >= 0.7 ? 'snow' : (G.slope[c] > 40 ? 'rock' : null);
  return null;
}

// the nearest sample to s (index)
const atS = (samples, s) => { let lo = 0, hi = samples.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (samples[m].s < s) lo = m; else hi = m; } return Math.abs(samples[lo].s - s) <= Math.abs(samples[hi].s - s) ? lo : hi; };

// a sound sample near index k (within reach m along the route), preferring k itself, then nearer ones
function soundNear(G, samples, k, reach, lo = 0, hi = samples.length - 1) {
  const s0 = samples[k].s;
  let best = -1, bd = Infinity;
  for (let q = lo; q <= hi; q++) {
    const d = Math.abs(samples[q].s - s0); if (d > reach) continue;
    if (!anchorGround(G, samples[q].p[0], samples[q].p[2])) continue;
    if (d < bd) { bd = d; best = q; }
  }
  return best;
}

// a point on the surface beside the route at sample k: `side` m to the right of the way, `up` m up the slope (both
// measured along the surface: on a steep face a metre up it is only cos(slope) of a metre across the map)
function beside(G, sm, side = 0, up = 0) {
  const rx = sm.heading[1], rz = -sm.heading[0], c = Math.max(0.05, sm.N[1]);
  // (the way across the slope stays level: no shortening; the heading's own part along the fall line does shorten)
  const along = rx * sm.fall[0] + rz * sm.fall[1], sx = side * (1 - Math.abs(along) * (1 - c)), uh = up * c;
  const x = sm.p[0] + rx * sx - sm.fall[0] * uh, z = sm.p[2] + rz * sx - sm.fall[1] * uh;
  return [x, G.heightAt(x, z), z];
}

const PIECE = { rock: 'bolt', ice: 'screw', snow: 'picket', soft: 'picket' };

function station(G, samples, k, add, info) {
  // the climber stands at sample k; on a ledge the station goes into the wall behind it at chest height (the foot of the
  // next steep step within 4 m, a metre up it), not into the ledge's floor
  let ks = k;
  if (samples[k].slope < 40) for (let q = k + 1; q < samples.length && samples[q].s - samples[k].s <= 4; q++) if (samples[q].slope > 50) { ks = q; break; }
  const sm = samples[ks], gnd = anchorGround(G, sm.p[0], sm.p[2]) ?? anchorGround(G, samples[k].p[0], samples[k].p[2]) ?? 'rock';
  const master = beside(G, sm, 0, ks !== k ? 1.0 : 0.5), N = G.normalAt(master[0], master[2]);
  const st = add({ kind: 'station', role: 'belay', at: master, normal: N, ground: sm.surface, groundKind: gnd, s: samples[k].s, sample: k, ...info });
  // two points 0.35 to 0.6 m apart across the slope, one a little higher: they share the load at the master point
  const spread = gnd === 'rock' ? 0.18 : gnd === 'ice' ? 0.22 : 0.35, rise = gnd === 'rock' ? 0.55 : 0.6;
  const kind = gnd === 'rock' ? 'bolt' : gnd === 'ice' ? 'screw' : gnd === 'soft' ? 'deadman' : 'picket';
  const parts = [];
  // the points level across the fall line (whatever way the route crosses the face), one a little higher, up the slope
  // from the ring along the surface
  const F = anchorFrame(N), level = (side, up) => { const q = [master[0] + F[0][0] * side - F[2][0] * up, 0, master[2] + F[0][2] * side - F[2][2] * up]; return [q[0], G.heightAt(q[0], q[2]), q[2]]; };
  const pieces = kind === 'deadman' ? [[0, rise + 0.3]] : [[-spread, rise - 0.5], [spread, rise - 0.5 + 0.06]];
  for (const [side, up] of pieces) {
    const p = level(side, up), own = anchorGround(G, p[0], p[2]) ?? gnd;
    // each piece goes into what is under it (a bolt where the rock shows, a screw where the ice does)
    const pk = kind === 'deadman' ? (own === 'soft' || own === 'snow' ? 'deadman' : PIECE[own]) : own === gnd ? kind : own === 'soft' ? 'picket' : PIECE[own];
    parts.push(add({ kind: pk, role: 'belay', at: p, normal: G.normalAt(p[0], p[2]), ground: G.surfaceAt(p[0], p[2]), groundKind: own, s: samples[k].s, sample: k, station: st.id, ...info }).id);
  }
  // a deadman is backed up by a picket above it
  if (kind === 'deadman') { const p = level(0.3, rise + 0.6); parts.push(add({ kind: 'picket', role: 'belay', at: p, normal: G.normalAt(p[0], p[2]), ground: sm.surface, groundKind: 'snow', s: samples[k].s, sample: k, station: st.id, ...info }).id); }
  st.parts = parts;
  // a line leaving the station runs on from the wall where it is, not back down to the stance
  if (ks !== k) { let q = ks; while (q + 1 < samples.length && samples[q].s < samples[ks].s + 1.0) q++; st.courseFrom = q; st.sWall = samples[q].s; }
  // the station's ring: between its two points' tie-ins, 22 cm down the fall line and 4 cm off the surface
  const tie = parts.slice(0, 2).map(id => add.list[id].rope), mid = tie.length > 1 ? tie[0].map((v, i) => (v + tie[1][i]) / 2) : tie[0];
  st.rope = mid.map((v, i) => v + st.frame[2][i] * 0.22 + st.frame[1][i] * 0.02);
  st.hardware = kind === 'bolt' ? 'two bolts with hangers, chains to a ring' : kind === 'screw' ? 'two ice screws equalised with a sling to a locking carabiner' : kind === 'deadman' ? 'a buried deadman plate backed up by a picket' : 'two pickets buried crosswise, equalised with a sling';
  return st;
}

function placePitches(G, samples, sections, pitches, moves, add, o) {
  // contiguous technical sections are one stretch of pitches
  const tech = [];
  for (const sec of sections) if (sec.kind === 'pitch') { const last = tech[tech.length - 1]; if (last && last.to + 1 >= sec.from) last.to = sec.to; else tech.push({ from: sec.from, to: sec.to }); }
  for (const T of tech) {
    // the first belay: at the foot, on sound ground a few metres back if need be
    let k0 = soundNear(G, samples, T.from, 6, Math.max(0, T.from - 8), T.to);
    if (k0 < 0) k0 = T.from;
    const belays = [k0];
    let k = k0;
    while (samples[T.to].s - samples[k].s > o.maxPitch) {
      const s0 = samples[k].s, left = samples[T.to].s;
      let best = -1, bs = -Infinity;
      for (let q = k + 1; q <= T.to; q++) {
        const d = samples[q].s - s0; if (d < o.minPitch) continue; if (d > o.maxPitch) break;
        if (!anchorGround(G, samples[q].p[0], samples[q].p[2])) continue;
        // ledges first, longer pitches next, and not leaving a scrap of a last pitch
        const tail = left - samples[q].s, score = 2.2 * samples[q].ledge + 0.9 * d / o.maxPitch - (tail > 0 && tail < o.minPitch * 0.6 ? 1.5 : 0) - 0.02 * Math.max(0, samples[q].slope - 60);
        if (score > bs) { bs = score; best = q; }
      }
      if (best < 0) { best = atS(samples, s0 + o.maxPitch); while (best > k + 1 && samples[best].s - s0 > o.maxPitch) best--; }
      belays.push(best); k = best;
    }
    let kt = soundNear(G, samples, T.to, 6, T.to - 3, Math.min(samples.length - 1, T.to + 8));
    if (kt < 0 || samples[kt].s - samples[k].s > o.maxPitch) kt = T.to;
    if (kt > k) belays.push(kt);
    const first = pitches.length;
    for (let b = 0; b + 1 < belays.length; b++) {
      const a = belays[b], z = belays[b + 1], ss = samples.slice(a, z + 1), g = pitchGradeText(ss);
      const pitch = { index: pitches.length, from: a, to: z, s0: samples[a].s, s1: samples[z].s, length: +(samples[z].s - samples[a].s).toFixed(1), grade: g.text, level: g.level, ground: dominant(ss.map(sm => sm.surface)), protection: [], belays: [] };
      pitches.push(pitch);
    }
    // stations at every belay (shared by the pitch below and the one above)
    const stations = belays.map((k, b) => station(G, samples, k, add, { pitch: first + Math.min(b, belays.length - 2), protects: b === 0 ? 'the belay at the foot of the first pitch' : b === belays.length - 1 ? 'the belay at the top of the last pitch' : `the belay between pitch ${first + b} and pitch ${first + b + 1}` }));
    // (a pitch's protection starts from its station: on the wall above a ledge, a few metres on from the stance)
    for (let b = 0; b + 1 < belays.length; b++) { const pt = pitches[first + b]; pt.belays = [stations[b].id, stations[b + 1].id]; pt.protectFrom = Math.min(stations[b].courseFrom ?? pt.from, pt.to - 2); pt.p0 = samples[pt.protectFrom].s; protectPitch(G, samples, pt, moves, add, o); }
  }
}

// protection on a pitch: the first piece soon off the belay (so a fall never comes onto the anchor), a piece a metre or so
// below every hard or exposed move (the start of a steeper step than the pitch's own, or of a traverse high over a drop),
// and the gaps never wider than the climbing allows: 8 m under 55 degrees, 6 m to 70, 4 m above
function protectPitch(G, samples, pitch, moves, add, o) {
  const ss = samples.slice(pitch.from, pitch.to + 1), median = [...ss.map(sm => sm.slope)].sort((a, b) => a - b)[Math.floor(ss.length / 2)];
  const from = pitch.protectFrom ?? pitch.from, s0 = samples[from].s, sEnd = samples[pitch.to].s;
  let last = s0;
  const place = (k, why) => {
    // (never later than asked: a gap only closes)
    let q = soundNear(G, samples, k, 1.2, from + 1, Math.min(k, pitch.to - 1));
    if (q < 0) q = k;
    // (beside the line if that is sound, else on the line itself; neither sound: no piece here)
    const sm = samples[q], b = beside(G, sm, 0.25, 0), p = anchorGround(G, b[0], b[2]) ? b : anchorGround(G, sm.p[0], sm.p[2]) ? sm.p.slice() : null;
    if (!p) return null;
    const gnd = anchorGround(G, p[0], p[2]);
    const kind = gnd === 'rock' ? (sm.weakness > 0.45 ? 'piton' : 'bolt') : PIECE[gnd];
    const a = add({ kind, role: 'protection', at: p, normal: G.normalAt(p[0], p[2]), ground: G.surfaceAt(p[0], p[2]), groundKind: gnd, s: sm.s, sample: q, pitch: pitch.index, draw: kind === 'picket' ? 'sling' : 'quickdraw', protects: why });
    pitch.protection.push(a.id); last = sm.s; steepest = sm.slope;
    return a;
  };
  // the moves: where the ground turns hard (steeper than the pitch's middle by 6 degrees, a step up of 8 degrees in 3 m, or
  // over 75), or exposed (high over a drop and across the slope or along a crest): each run's start, and every 4 m along it
  let runStart = -Infinity, inRun = false, steepest = 0;
  for (let k = from + 1; k < pitch.to; k++) {
    const sm = samples[k];
    if (sEnd - sm.s < 1.5) break;
    if (sm.s - last < 0.01) steepest = sm.slope;
    // (the gap allowed is set by the steepest ground since the last piece, and by what is just ahead: a mantel onto a ledge
    // is clipped before, not after)
    const ahead = samples[Math.min(pitch.to, atS(samples, sm.s + 2))];
    steepest = Math.max(steepest, sm.slope, ahead.slope);
    const prev = samples[Math.max(from, atS(samples, sm.s - 3))];
    const hard = sm.slope >= median + 6 || sm.slope - prev.slope > 8 || sm.slope >= 75;
    const exposed = sm.exposure >= o.exposedDrop && (sm.across > 0.6 || sm.ridge > 2);
    const flagged = hard || exposed;
    if (flagged && (!inRun || sm.s - runStart >= 4)) {
      runStart = sm.s; inRun = true;
      const up = Math.round(sm.s - s0);
      moves.push({ s: sm.s, sample: k, pitch: pitch.index, hard, exposed, slope: +sm.slope.toFixed(1), exposure: Math.round(sm.exposure) });
      if (sm.s - last > 2.5) { place(Math.max(from + 1, atS(samples, sm.s - 1)), hard && exposed ? `the hard, exposed move ${up} m up the pitch` : hard ? `the steep move ${up} m up the pitch` : `the exposed traverse ${up} m up the pitch`); continue; }
    }
    if (!flagged) inRun = false;
    const gap = steepest < 55 ? 8 : steepest < 70 ? 6 : 4;
    if (last === s0 && sm.s - s0 >= 2.5) place(k, 'the first clip off the belay, so a fall never comes onto the anchor');
    else if (sm.s - last >= gap - 0.05) place(k, `a runner on ${Math.round(sm.slope)}\u00b0 ground`);
  }
}

// fixed lines on the pitches and the exposed traverses: anchored at both ends and every 15 to 30 m, the belays and the
// protection used where they fall in the window, a fixed point of their own where none does; a sling at any rock edge
function placeFixedLines(G, samples, sections, pitches, anchors, lines, add, o) {
  const runs = [];
  // the pitches: stretch by stretch
  for (const sec of sections) if (sec.kind === 'pitch') { const last = runs[runs.length - 1]; if (last && last.kind === 'fixed' && last.to + 1 >= sec.from) last.to = sec.to; else runs.push({ kind: 'fixed', from: sec.from, to: sec.to, why: 'headwall' }); }
  // exposed ground elsewhere: steep (33 degrees or more), high above a drop (50 m) and crossing the slope (or over 40
  // degrees whichever way it goes), on ground that takes anchors (no fixed line across loose moraine); gaps under 10 m
  // closed, 20 m or more
  const exposedAt = sm => sm.slope >= 33 && sm.exposure >= 50 && (sm.across > 0.45 || sm.slope >= 40) && sm.surface !== SURFACE.moraine && !['pitch', 'bergschrund', 'summit', 'glacier', 'icefall'].includes(sections[sm.section].kind);
  const flags = samples.map(exposedAt);
  for (let k = 0, last = -1; k < samples.length; k++) if (flags[k]) { if (last >= 0 && samples[k].s - samples[last].s < 10) for (let q = last + 1; q < k; q++) if (!['pitch', 'bergschrund', 'summit', 'glacier', 'icefall'].includes(sections[samples[q].section].kind)) flags[q] = true; last = k; }
  let start = -1;
  for (let k = 0; k <= samples.length; k++) {
    const on = k < samples.length && flags[k];
    if (on && start < 0) start = k;
    if (!on && start >= 0) { if (samples[k - 1].s - samples[start].s >= 20) runs.push({ kind: 'fixed', from: start, to: k - 1, why: 'exposed traverse' }); start = -1; }
  }
  for (const R of runs) {
    // anchors along the run: the start, then every 15 to 30 m, the end
    const usable = anchors.filter(a => a.sample >= R.from - 6 && a.sample <= R.to + 6 && (a.kind === 'station' || a.role === 'protection')).sort((a, b) => a.s - b.s);
    const chain = [];
    const startAnchor = usable.find(a => a.kind === 'station' && Math.abs(a.s - samples[R.from].s) < 7) ?? fixedPoint(G, samples, R.from, R, add, 'the fixed line\'s lower end');
    chain.push(startAnchor);
    const sEnd = samples[R.to].s;
    while (sEnd - chain[chain.length - 1].s > o.fixedEvery[1]) {
      const s0 = chain[chain.length - 1].s;
      const inWin = usable.filter(a => a.s >= s0 + o.fixedEvery[0] && a.s <= s0 + o.fixedEvery[1]);
      // a belay station first, then the protection nearest 22 m on
      const pick = inWin.find(a => a.kind === 'station') ?? inWin.sort((a, b) => Math.abs(a.s - s0 - 22) - Math.abs(b.s - s0 - 22))[0];
      chain.push(pick ?? fixedPoint(G, samples, atS(samples, s0 + 22), R, add, 'an intermediate fixed-line anchor'));
    }
    const endAnchor = usable.filter(a => a.kind === 'station' && Math.abs(a.s - sEnd) < 7).pop() ?? fixedPoint(G, samples, R.to, R, add, 'the fixed line\'s upper end');
    // (an intermediate of our own too near the end is dropped: the end anchor does its work)
    if (chain.length > 1 && endAnchor.s - chain[chain.length - 1].s < 10 && chain[chain.length - 1].kind !== 'station' && chain[chain.length - 1].role === 'fixed') chain.pop();
    // (and the last span no longer than the rule either: a point of its own halfway)
    if (endAnchor !== chain[chain.length - 1] && endAnchor.s - chain[chain.length - 1].s > o.fixedEvery[1]) chain.push(fixedPoint(G, samples, atS(samples, (endAnchor.s + chain[chain.length - 1].s) / 2), R, add, 'an intermediate fixed-line anchor'));
    if (endAnchor !== chain[chain.length - 1]) chain.push(endAnchor);
    const inChain0 = new Set(chain.map(a => a.id));
    slingEdges(G, samples, chain, usable.filter(a => a.through && !inChain0.has(a.id)), add, 'fixed', 'the fixed line');
    // ropes of at most 100 m, end to end at shared anchors; through the quickdraws on the protection between
    const inChain = new Set(chain.map(a => a.id)), redirects = usable.filter(a => a.through && !inChain.has(a.id));
    let first = 0;
    for (let c = 1; c < chain.length; c++) {
      if (chain[c].s - chain[first].s > 100 && c - 1 > first) { pushLine(G, samples, lines, chain.slice(first, c), 'fixed', R.why, redirects); first = c - 1; }
    }
    pushLine(G, samples, lines, chain.slice(first), 'fixed', R.why, redirects);
    for (const r of redirects) if (lines.some(L => L.through.includes(r.id))) r.protects += '; the fixed line runs through its quickdraw';
    for (const a of chain) { a.fixed = true; if (a.role === 'protection') a.protects += '; the fixed line is clipped here'; }
  }
}

// a sling at rock edges: where the rope between two pins (the anchors, and the redirects between them) would pass inside
// the rock, a deviation at the worst point, until no edge is left uncovered (slings go into the chain, in order)
function slingEdges(G, samples, chain, redirects, add, role, what) {
  const pinnedSeq = () => [...chain, ...redirects.filter(r => r.s > chain[0].s + 1 && r.s < chain[chain.length - 1].s - 1 && !chain.some(a => Math.abs(a.s - r.s) < 1)).map(r => ({ ...r, rope: r.through, redirect: true }))].sort((a, b) => a.s - b.s);
  for (let guard = 0; guard < 200; guard++) {
    let worst = null;
    const seq = pinnedSeq();
    for (let c = 0; c + 1 < seq.length; c++) {
      const e = edgeOf(G, samples, seq[c], seq[c + 1]);
      if (e && !slingCovers(chain, samples[e.k].s) && (!worst || e.depth > worst.depth)) worst = { ...e, c: chain.indexOf(chain.filter(a => a.s <= samples[e.k].s).pop() ?? chain[0]) };
    }
    if (!worst) break;
    const sm = samples[worst.k], b = beside(G, sm, 0.2, 0), p = ['rock', 'ice'].includes(anchorGround(G, b[0], b[2])) ? b : sm.p.slice(), gk = anchorGround(G, p[0], p[2]) === 'ice' ? 'ice' : 'rock';
    const sl = add({ kind: 'sling', role, at: p, normal: G.normalAt(p[0], p[2]), ground: G.surfaceAt(p[0], p[2]), groundKind: gk, s: sm.s, sample: worst.k, protects: `a rock edge: ${what} is redirected through a sling on ${gk === 'ice' ? 'an ice screw' : 'a bolt'} so it cannot saw over it`, edge: +worst.depth.toFixed(3) });
    chain.splice(worst.c + 1, 0, sl);
  }
}

function fixedPoint(G, samples, k, R, add, why) {
  let q = soundNear(G, samples, k, 4, Math.max(0, R.from - 6), Math.min(samples.length - 1, R.to + 6));
  if (q < 0) q = k;
  const sm = samples[q], gnd = anchorGround(G, sm.p[0], sm.p[2]) ?? 'rock';
  const kind = gnd === 'rock' ? 'bolt' : gnd === 'ice' ? 'vthread' : gnd === 'soft' ? 'deadman' : 'picket';
  const p = beside(G, sm, 0.15, 0.2);
  return add({ kind, role: 'fixed', at: p, normal: G.normalAt(p[0], p[2]), ground: sm.surface, groundKind: gnd, s: sm.s, sample: q, protects: why });
}

// where the straight rope from a to b would pass inside rock: the route's ground standing out past the chord (measured from
// the chord's nearest point along the ground's own normal) by more than 8 cm (a rope laid over a rounded bulge by less does
// not saw); the worst sample, the edge's apex
function edgeOf(G, samples, a, b) {
  const lo = Math.min(a.sample, b.sample), hi = Math.max(a.sample, b.sample);
  // (the rope runs through each anchor's carabiner, a few centimetres off the surface)
  const A = ropeAt(a), B = ropeAt(b), d = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2] || 1;
  let worst = null;
  for (let k = lo + 1; k < hi; k++) {
    const sm = samples[k]; if (sm.surface !== SURFACE.rock) continue;
    const q = sm.p, t = Math.min(1, Math.max(0, ((q[0] - A[0]) * d[0] + (q[1] - A[1]) * d[1] + (q[2] - A[2]) * d[2]) / dd));
    const c = [A[0] + d[0] * t, A[1] + d[1] * t, A[2] + d[2] * t], depth = (q[0] - c[0]) * sm.N[0] + (q[1] - c[1]) * sm.N[1] + (q[2] - c[2]) * sm.N[2];
    if (depth > 0.08 && (!worst || depth > worst.depth)) worst = { k, depth };
  }
  return worst;
}

// a sling's rope protector covers the rounded edge for a couple of metres either side of it
const slingCovers = (chain, s) => chain.some(a => a.kind === 'sling' && Math.abs(a.s - s) <= 2.5);

// where a fixed line runs through an anchor (gear.js's ropePoint in the anchor's frame; a station's ring)
const ropeAt = a => a.rope;

function pushLine(G, samples, lines, chain, kind, why, redirects = []) {
  // the rope's course: anchor to anchor along the route's own ground, 4 cm off the surface, through the redirects between
  // (the quickdraws on the protection it passes: tied at the anchors, running through the draws)
  const pts = [], pins = [], pinIds = [], through = [];
  for (let c = 0; c < chain.length; c++) {
    pins.push(pts.length); pinIds.push(chain[c].id); pts.push(ropeAt(chain[c]));
    if (c + 1 < chain.length) {
      const a = chain[c], b = chain[c + 1], lo = Math.min(a.courseFrom ?? a.sample, b.sample), hi = Math.max(a.sample, b.sample);
      const via = redirects.filter(r => r.s > a.s + 1 && r.s < b.s - 1).sort((x, y) => x.s - y.s);
      for (let k = lo + 1; k < hi; k++) {
        const sm = samples[k], t = (sm.s - a.s) / ((b.s - a.s) || 1);
        while (via.length && via[0].s <= sm.s) { const r = via.shift(); pins.push(pts.length); pinIds.push(r.id); through.push(r.id); pts.push(r.through.slice()); }
        // between the anchors' sideways offsets, on the ground
        const off = 0.2, rx = sm.heading[1], rz = -sm.heading[0], x = sm.p[0] + rx * off, z = sm.p[2] + rz * off, N = G.normalAt(x, z), y = G.heightAt(x, z);
        if (t > 0 && t < 1) pts.push([x + N[0] * 0.04, y + N[1] * 0.04, z + N[2] * 0.04]);
      }
      for (const r of via) { pins.push(pts.length); pinIds.push(r.id); through.push(r.id); pts.push(r.through.slice()); }
    }
  }
  lines.push({ id: lines.length, kind, why, model: kind === 'handline' ? 'handline-11' : 'static-10.5', anchors: chain.map(a => a.id), through, pinIds, points: pts, pins, length: +pts.reduce((L, p, i) => (i ? L + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1], p[2] - pts[i - 1][2]) : 0), 0).toFixed(1) });
}

function placeHandlines(G, samples, sections, lines, add, o) {
  for (const sec of sections) {
    if (sec.kind !== 'bergschrund') continue;
    // below the lower lip and above the upper one, on sound snow
    let lo = soundNear(G, samples, Math.max(0, sec.from - 2), 6, Math.max(0, sec.from - 10), sec.to), hi = soundNear(G, samples, Math.min(samples.length - 1, sec.to + 3), 6, sec.from, Math.min(samples.length - 1, sec.to + 12));
    if (lo < 0) lo = Math.max(0, sec.from - 2); if (hi < 0) hi = Math.min(samples.length - 1, sec.to + 3);
    // (the piece goes into what is under it, half a metre beside the track)
    const mk = (k, why) => { const sm = samples[k], p = beside(G, sm, 0.5, 0), gnd = anchorGround(G, p[0], p[2]) ?? anchorGround(G, sm.p[0], sm.p[2]) ?? 'snow', kind = gnd === 'rock' ? 'bolt' : gnd === 'ice' ? 'screw' : gnd === 'soft' ? 'deadman' : 'picket'; return add({ kind, role: 'handline', at: p, normal: G.normalAt(p[0], p[2]), ground: G.surfaceAt(p[0], p[2]), groundKind: gnd, s: sm.s, sample: k, protects: why }); };
    const chain = [mk(lo, 'the handline\'s lower anchor, below the bergschrund')];
    // intermediates every 15 m on a long crossing
    for (let s = samples[lo].s + 15; s < samples[hi].s - 8; s += 15) chain.push(mk(atS(samples, s), 'the handline across the snow plug'));
    chain.push(mk(hi, 'the handline\'s upper anchor, above the upper lip'));
    // (a lip of rock between its anchors takes a sling too, as on the fixed lines)
    slingEdges(G, samples, chain, [], add, 'handline', 'the handline');
    pushLine(G, samples, lines, chain, 'handline', 'bergschrund');
  }
}

// wands across the glacier (every wandEvery, at each end of a snowbridge and where the line turns); cairns along the path
function placeMarkers(G, samples, sections, add, o) {
  for (const sec of sections) {
    const glacier = sec.kind === 'glacier' || sec.kind === 'icefall', path = sec.kind === 'hike' && (sec.ground === SURFACE.moraine || sec.ground === SURFACE.rock);
    if (!glacier && !path) continue;
    const every = glacier ? o.wandEvery : o.cairnEvery, kind = glacier ? 'wand' : 'cairn', side = glacier ? 0.9 : 1.4;
    const at = [];
    for (let s = sec.s0 + 2; s <= sec.s1 - 2; s += every) at.push({ k: atS(samples, s), why: glacier ? 'marks the line across the glacier' : 'marks the path over the moraine' });
    if (glacier) {
      // snowbridges: a wand each side of every crossing
      for (let k = sec.from; k <= sec.to; k++) {
        const sm = samples[k], prev = samples[k - 1];
        if (!prev) continue;
        // (a narrow crevasse is stepped across; a wider one crossed on a snowbridge, one at a time)
        if (sm.open && !prev.open) at.push({ k: Math.max(sec.from, atS(samples, sm.s - 2.5)), why: sm.bridge < 0.6 ? 'a narrow crevasse: a long step across, rope tight' : 'the near end of a snowbridge: cross one at a time, rope tight' });
        if (!sm.open && prev.open) at.push({ k: Math.min(sec.to, atS(samples, sm.s + 2.5)), why: prev.bridge < 0.6 ? 'the far side of the narrow crevasse' : 'the far end of the snowbridge' });
      }
    }
    // turns: the heading swinging more than 35 degrees over 12 m
    for (let k = sec.from + 6; k <= sec.to - 6; k += 3) {
      const a = samples[k - 6].heading, b = samples[k + 6].heading, turn = Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1])) * DEG;
      if (turn > 35) at.push({ k, why: glacier ? 'the line turns here to keep off a crevasse' : 'the path turns here' });
    }
    at.sort((a, b) => a.k - b.k);
    const kept = [];
    for (const m of at) { const last = kept[kept.length - 1]; if (last && samples[m.k].s - samples[last.k].s < (glacier ? 4 : 15)) { if (/snowbridge|narrow crevasse/.test(m.why)) kept[kept.length - 1] = m; continue; } kept.push(m); }
    for (const m of kept) {
      const sm = samples[m.k], p = beside(G, sm, side, 0);
      add({ kind, role: 'marker', at: p, normal: [0, 1, 0], ground: sm.surface, groundKind: null, s: sm.s, sample: m.k, section: sec.index, protects: m.why });
    }
  }
}

// ---------------------------------------------------------------------------------------------------------- the checks
function check(G, samples, sections, pitches, anchors, lines, moves, o) {
  const r = {};
  r.maxPitch = pitches.length ? Math.max(...pitches.map(p => p.length)) : 0;
  r.pitches = pitches.length;
  // every move on a pitch flagged hard or exposed has a piece (or a belay) at it or within 3 m below it
  // (a station counts where it is on the wall, a few metres on from its stance when that is a ledge)
  r.unprotectedMoves = moves.filter(m => !anchors.some(a => { const as = a.sWall ?? a.s; return (a.role === 'protection' || a.kind === 'station') && as <= m.s + 0.01 && as >= m.s - 3; })).length;
  r.moves = moves.length;
  // anchors on sound ground (markers aside): the ground under each holds the kind of anchor it is
  r.unsound = anchors.filter(a => a.role !== 'marker' && a.kind !== 'station' && !soundFor(G, a)).map(a => a.id);
  // fixed-line spans: 15-30 m apart (the last may be shorter), no rock edge crossed without a sling
  const spans = [];
  let edges = 0;
  for (const L of lines) {
    const chain = L.anchors.map(id => anchors[id]), points = chain.filter(a => a.kind !== 'sling');
    // (the rope runs straight between consecutive pins: the anchors and the redirects)
    const pinned = (L.pinIds ?? L.anchors).map(id => anchors[id]).map(a => (a.through && !L.anchors.includes(a.id) ? { ...a, rope: a.through } : a));
    for (let c = 0; c + 1 < pinned.length; c++) { const e = edgeOf(G, samples, pinned[c], pinned[c + 1]); if (e && !slingCovers(chain, samples[e.k].s)) edges++; }
    // (the spans between the line's anchoring points: slings at edges are deviations, not anchors of the line)
    for (let c = 0; c + 1 < points.length; c++) spans.push({ length: points[c + 1].s - points[c].s, last: c + 2 === points.length, kind: L.kind });
  }
  const fixedSpans = spans.filter(x => x.kind === 'fixed'), inner = fixedSpans.filter(x => !x.last).map(x => x.length), all = fixedSpans.map(x => x.length);
  r.fixedSpans = all.length ? { min: +Math.min(...(inner.length ? inner : all)).toFixed(1), max: +Math.max(...all).toFixed(1), lastMin: +Math.min(...all).toFixed(1) } : null;
  r.rockEdgesUnprotected = edges;
  // the route never enters an open crevasse except on a bridge, a serac or the cornice zone
  const openOn = samples.filter(sm => sm.open && sm.bridge < o.bridgeMin);
  r.onOpenCrevasse = openOn.length; if (openOn.length) r.openAt = openOn.slice(0, 6).map(sm => [+sm.s.toFixed(1), +sm.p[0].toFixed(1), +sm.p[2].toFixed(1)]);
  r.onSerac = samples.filter(sm => sm.serac).length;
  r.inCornice = samples.filter(sm => { const [i, j] = G.cell(sm.p[0], sm.p[2]); return G.cornice[j * G.nx + i] > 0.5; }).length;
  r.counts = Object.fromEntries(ANCHOR_KINDS.map(k => [k, anchors.filter(a => a.kind === k).length]));
  r.length = +samples[samples.length - 1].s.toFixed(1);
  r.ascent = +(samples[samples.length - 1].p[1] - samples[0].p[1]).toFixed(1);
  return r;
}

function soundFor(G, a) {
  const gnd = anchorGround(G, a.at[0], a.at[2]);
  if (!gnd) return false;
  if (a.kind === 'bolt' || a.kind === 'piton') return gnd === 'rock';
  if (a.kind === 'sling') return gnd === 'rock' || gnd === 'ice';
  if (a.kind === 'screw' || a.kind === 'vthread') return gnd === 'ice';
  if (a.kind === 'picket') return gnd === 'snow' || gnd === 'soft';
  if (a.kind === 'deadman') return gnd === 'soft' || gnd === 'snow';
  return true;
}

// ------------------------------------------------------------------------------------------------- the climb's camera
// keys for a first-person climb along the route: the eye at eyeHeight over the ground (out from the face on steep ground) at
// a believable pace compressed into `duration` seconds (long walks compressed most), and where it looks: ahead along the
// line; on pitches at the next anchor, or at the rope in hand when that is far; down the exposure while it holds at each
// belay; into a crevasse as it comes to a snowbridge or passes near one. A stop with a card at the start of each section.
// Three moments to take in, each optional:
//   bridge: { at: [x, z] (the crossing nearest it; by default the longest), min (m of span, 2), pace (m/s across, 0.9), look
//     (s held to each side, 2.2), down (deg, 38), card: { title, rows, note } }: a snowbridge crossed slowly, a pause in its
//     middle to look left and right along the crevasse and down into it, then on
//   views: [{ look: [x, y, z], along: [x, z] (look this way: a feature seen in profile), away: [x, z] (stand on the other
//     side of it), dist: [near, far] (m, [20, 90]), hold (s, 6), title, rows, note }]: a hold on the approach to a feature
//     (a cornice from below on its windward side), framed on it, with a card
//   panorama: { seconds (28), down (deg, 14: the first look, at the ground just climbed), out (deg, 3: then out at the
//     horizon), at: [x, z] (where to stand for it, walked to from the route's end: the highest safe point, with a ground;
//     by default the route's end), floor (m: the height stood on there when it is not the ground's, e.g. a cornice's
//     windward snow), toward: [x, z] (faced first: by default back down the route, the glacier's middle), radius (m, 600), marks:
//     [{ at: [x, y, z], title, text }] (a caption as the turn comes to each), card }: at the top, a slow full turn, eased in
//     and out
// Their holds, and the slow walk, are part of `duration`.
// -> { keys: [[t, eye, look, kind]], cards: [{ t, section, title, grade, ground, length, rise, anchors } or { t, kind:
//   'view', title, rows, note, hold }], captions: [[t, title, text]], holds, bridge, panorama, duration }
export function climbKeys(plan, o = {}) {
  // (the slow walk over a bridge takes longer than the walk it replaces: measured once, and the rest made that much faster)
  const first = climbOnce(plan, o, 0), over = first.duration - (o.duration ?? 240);
  return over > 0.5 ? climbOnce(plan, o, over) : first;
}
function climbOnce(plan, { eyeHeight = 1.65, duration = 240, stops = true, stopTime = 3.5, belayHold = 2.2, ground = null, bridge = null, views = [], panorama = null } = {}, pad = 0) {
  const { samples, sections, anchors } = plan, keys = [], cards = [], holds = [], captions = [];
  // real time per metre at a believable pace (m/s): walking, roped on a glacier, threading seracs, climbing
  const pace = { hike: 1.1, glacier: 0.9, icefall: 0.6, bergschrund: 0.25, pitch: 0.12, snow: 0.5, ridge: 0.4, summit: 0.3 };
  let tReal = 0;
  const realAt = []; for (let k = 0; k < samples.length; k++) { if (k) tReal += (samples[k].s - samples[k - 1].s) / (pace[sections[samples[k].section].kind] ?? 0.5); realAt.push(tReal); }
  const belays = anchors.filter(a => a.kind === 'station'), nBelays = stops ? belays.filter(b => sections.some(sec => b.sample > sec.from && b.sample < sec.to)).length : 0;
  const BR = bridge ? bridgeStop(plan, bridge, ground) : null, VW = (views ?? []).map(v => viewStop(plan, v, eyeHeight)).filter(Boolean);
  const PANO = panorama ? { seconds: panorama.seconds ?? 28, lead: 1.2, tail: 1.5 } : null;
  if (PANO && panorama.at && (ground || Number.isFinite(panorama.floor))) { const top = samples[samples.length - 1]; PANO.lead = Math.max(PANO.lead, Math.hypot(panorama.at[0] - top.p[0], panorama.at[1] - top.p[2]) / 0.7 + 0.8); }
  const secReal = sections.map(sec => realAt[sec.to] - realAt[sec.from]), w = secReal.map(t => Math.max(t, 1) ** 0.45);
  const fixed = pad + (stops ? stopTime * sections.length : 0) + belayHold * nBelays + (BR ? BR.seconds : 0) + VW.reduce((a, v) => a + v.hold, 0) + (PANO ? PANO.lead + PANO.seconds + PANO.tail : 0);
  const scale = Math.max(1, duration - fixed) / w.reduce((a, b) => a + b, 0);
  const step = Math.max(1, Math.round(4 / (plan.step ?? 1)));
  let T = 0, bridgeOut = null;
  for (const [i, sec] of sections.entries()) {
    const span = w[i] * scale;
    let ks = [];
    for (let k = sec.from; k <= sec.to; k += step) ks.push(k);
    if (ks[ks.length - 1] !== sec.to) ks.push(sec.to);
    // (the snowbridge's stretch is keyed by its own walk, from where it slows to where it is back to pace)
    const br = BR && BR.kIn > sec.from && BR.kIn <= sec.to ? BR : null;
    if (br) { ks = ks.filter(k => k < br.kIn || k > br.kOut); ks.push(br.kIn); ks.sort((a, b) => a - b); }
    if (stops) {
      cards.push({ t: +T.toFixed(2), section: sec.index, title: sec.name, grade: sec.grade, ground: sec.groundName, length: Math.round(sec.length), rise: Math.round(sec.rise), anchors: anchorSummary(anchors, sec) });
      const k = ks[0], e = eye(samples[k], eyeHeight), l = look(plan, k, sec.kind, e);
      keys.push([+T.toFixed(3), e, l, 'stop']); T += stopTime; keys.push([+T.toFixed(3), e, l, sec.kind]);
    }
    const t0 = T, secBelays = belays.filter(b => b.sample > sec.from && b.sample < sec.to), secViews = VW.filter(v => v.k > sec.from && v.k <= sec.to);
    let extra = 0;
    const tAt = k => t0 + (secReal[i] > 0 ? (realAt[k] - realAt[sec.from]) / secReal[i] : 0) * span + extra;
    for (const [n, k] of ks.entries()) {
      if (br && k === br.kIn) {
        const tIn = tAt(k), W = bridgeWalk(plan, br, eyeHeight, sec.length / Math.max(span, 1e-6));
        for (const q of W.keys) keys.push([+(tIn + q[0]).toFixed(3), q[1], q[2], 'bridge']);
        captions.push([+(tIn + W.mid).toFixed(2), br.card?.title ?? 'Snowbridge', br.text]);
        cards.push({ t: +(tIn + W.mid).toFixed(2), kind: 'view', hold: W.hold, title: br.card?.title ?? 'Snowbridge', rows: br.card?.rows ?? [['Span', `${br.span.toFixed(0)} m over the crevasse`], ['Crossed', 'one at a time, the rope tight, between the wands']], note: br.card?.note ?? null });
        bridgeOut = { t: +(tIn + W.mid).toFixed(2), hold: W.hold, at: br.mid, span: +br.span.toFixed(1) };
        extra += W.duration - (tAt(br.kOut) - tIn);
        continue;
      }
      // (the stop's last key already stands at the section's first point)
      if (!(stops && k === ks[0])) { const e = eye(samples[k], eyeHeight); keys.push([+tAt(k).toFixed(3), e, look(plan, k, sec.kind, e), sec.kind]); }
      const next = ks[n + 1] ?? k + step;
      // a belay on the way: hold there looking down the exposure, then go on
      const b = secBelays.find(b => b.sample >= k && b.sample < next);
      if (b) {
        const kb = b.sample, eb = eye(samples[kb], eyeHeight), tb = tAt(kb);
        const down = downLook(samples[kb], eb);
        keys.push([+(tb + 0.01).toFixed(3), eb, down, 'belay']); keys.push([+(tb + belayHold).toFixed(3), eb, down, 'belay']);
        holds.push({ t: +tb.toFixed(2), station: b.id, pitch: b.pitch });
        extra += belayHold;
      }
      // a view on the way: hold there, framed on it, with its card
      const v = secViews.find(v => v.k >= k && v.k < next);
      if (v) {
        const ev = eye(samples[v.k], eyeHeight), tv = tAt(v.k);
        keys.push([+(tv + 0.01).toFixed(3), ev, v.look, 'view']); keys.push([+(tv + v.hold).toFixed(3), ev, v.look, 'view']);
        cards.push({ t: +(tv + 0.8).toFixed(2), kind: 'view', hold: v.hold - 1.2, title: v.title, rows: v.rows ?? [], note: v.note ?? null });
        if (v.title) captions.push([+(tv + 0.01).toFixed(2), v.title, v.caption ?? '']);
        extra += v.hold;
      }
    }
    T = t0 + span + extra;
  }
  // the top: a slow full turn, eased in and out: first back down the way up and a little down, then out at the horizon
  let panoOut = null;
  if (PANO) {
    const top = samples[samples.length - 1], e0 = eye(top, eyeHeight), R = panorama.radius ?? 600;
    // (stepped up to the stand-point when there is one: on the ground's height there, eye high)
    const e = panorama.at && (ground || Number.isFinite(panorama.floor)) ? [panorama.at[0], (Number.isFinite(panorama.floor) ? panorama.floor : ground.heightAt(panorama.at[0], panorama.at[1])) + eyeHeight, panorama.at[1]] : e0, walk = Math.hypot(e[0] - e0[0], e[1] - e0[1], e[2] - e0[2]);
    if (walk > 0.3) { PANO.lead = Math.max(PANO.lead, walk / 0.7 + 0.8); keys.push([+(T + walk / 0.7).toFixed(3), e, [e[0] + (e[0] - e0[0]) * 20, e[1] - 2, e[2] + (e[2] - e0[2]) * 20], 'panorama']); }
    const glac = samples.filter(sm => sm.glacier), tw = panorama.toward ?? (glac.length ? [glac.reduce((a, sm) => a + sm.p[0], 0) / glac.length, glac.reduce((a, sm) => a + sm.p[2], 0) / glac.length] : [samples[0].p[0], samples[0].p[2]]);
    const yaw0 = Math.atan2(tw[0] - e[0], -(tw[1] - e[2])), D = (panorama.down ?? 14) * Math.PI / 180, O = (panorama.out ?? 3) * Math.PI / 180;
    // (bearings clockwise from north, north being -z; the turn is clockwise)
    const at = (yaw, pitch) => [e[0] + Math.sin(yaw) * Math.cos(pitch) * R, e[1] - Math.sin(pitch) * R, e[2] - Math.cos(yaw) * Math.cos(pitch) * R];
    const ease = u => 0.5 - 0.5 * Math.cos(Math.PI * u), sm3 = u => u * u * (3 - 2 * u), tilt = u => D + (O - D) * sm3(Math.min(1, u / 0.35));
    const tS = T + PANO.lead, n = Math.ceil(PANO.seconds / 0.5), yaws = [];
    keys.push([+tS.toFixed(3), e, at(yaw0, D), 'panorama']);
    for (let j = 1; j <= n; j++) { const u = j / n, y = yaw0 + 2 * Math.PI * ease(u); keys.push([+(tS + u * PANO.seconds).toFixed(3), e, at(y, tilt(u)), 'panorama']); yaws.push([+(tS + u * PANO.seconds).toFixed(2), +y.toFixed(4)]); }
    keys.push([+(tS + PANO.seconds + PANO.tail).toFixed(3), e, at(yaw0 + 2 * Math.PI, O), 'panorama']);
    // a caption as the turn comes to each mark (the eased angle inverted)
    for (const m of panorama.marks ?? []) {
      const b = Math.atan2(m.at[0] - e[0], -(m.at[2] - e[2])), f = (((b - yaw0) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) / (2 * Math.PI);
      captions.push([+(tS + Math.acos(1 - 2 * f) / Math.PI * PANO.seconds).toFixed(2), m.title, m.text ?? '']);
    }
    if (panorama.card) cards.push({ t: +tS.toFixed(2), kind: 'view', hold: Math.min(10, PANO.seconds), title: panorama.card.title, rows: panorama.card.rows ?? [], note: panorama.card.note ?? null });
    panoOut = { t: +tS.toFixed(2), seconds: PANO.seconds, eye: e.map(v => +v.toFixed(3)), yaw0: +yaw0.toFixed(4), yaws };
    T = tS + PANO.seconds + PANO.tail;
  }
  keys.sort((a, b) => a[0] - b[0]);
  // no two keys at one time (a path's timing divides by the gaps)
  for (let k = 1; k < keys.length; k++) if (keys[k][0] <= keys[k - 1][0]) keys[k][0] = +(keys[k - 1][0] + 0.01).toFixed(3);
  captions.sort((a, b) => a[0] - b[0]); cards.sort((a, b) => a.t - b.t);
  return { keys, cards, captions, holds, bridge: bridgeOut, panorama: panoOut, duration: +T.toFixed(2) };
}

// the snowbridge to stop on: a run of samples over a crevasse on a bridge sound enough to walk (0.6 and up: not a narrow
// gap stepped across), the one nearest `at` or the longest; where the walk slows (24 m before its near lip), its middle,
// where it is back to pace (16 m past the far lip), and the crevasse's run there (the open cells round it, or across the line)
function bridgeStop(plan, o, G) {
  const { samples, sections } = plan, runs = [];
  for (let k = 0; k < samples.length; k++) {
    const sm = samples[k]; if (!(sm.open && !sm.schrund && sm.bridge >= 0.6)) continue;
    const r = runs[runs.length - 1]; if (r && k - r.b <= 2) r.b = k; else runs.push({ a: k, b: k });
  }
  for (const r of runs) r.span = samples[r.b].s - samples[r.a].s + (plan.step ?? 1);
  const ok = runs.filter(r => r.span >= (o.min ?? 2));
  if (!ok.length) return null;
  const mid = r => samples[(r.a + r.b) >> 1].p;
  const r = o.at ? ok.sort((x, y) => Math.hypot(mid(x)[0] - o.at[0], mid(x)[2] - o.at[1]) - Math.hypot(mid(y)[0] - o.at[0], mid(y)[2] - o.at[1]))[0] : ok.sort((x, y) => y.span - x.span)[0];
  if (o.at && Math.hypot(mid(r)[0] - o.at[0], mid(r)[2] - o.at[1]) > 40) return null;
  const sec = sections[samples[r.a].section], sA = samples[r.a].s, sB = samples[r.b].s;
  const kIn = Math.max(sec.from + 1, atS(samples, sA - 24)), kA = Math.max(kIn, atS(samples, sA - 3)), kM = (r.a + r.b) >> 1, kB = Math.min(sec.to, atS(samples, sB + 3)), kOut = Math.min(sec.to, Math.max(kB, atS(samples, sB + 16)));
  // the crevasse's run: the principal axis of the open cells within 12 m of the middle (across the line without a ground)
  const sm = samples[kM], h = sm.heading, left = [h[1], -h[0]];
  let axis = left.slice();
  if (G) {
    let n = 0, mx = 0, mz = 0; const pts = [];
    for (let dz = -12; dz <= 12; dz += G.dx) for (let dx = -12; dx <= 12; dx += G.dx) {
      if (dx * dx + dz * dz > 144) continue;
      const [i, j] = G.cell(sm.p[0] + dx, sm.p[2] + dz); if (i < 0 || j < 0 || i >= G.nx || j >= G.nz) continue;
      const c = j * G.nx + i; if (G.crevasse[c] > 0.5 && !(G.schrund[c] > 0.5)) { pts.push([dx, dz]); mx += dx; mz += dz; n++; }
    }
    if (n > 4) {
      mx /= n; mz /= n; let a = 0, b = 0, c = 0; for (const [x, z] of pts) { a += (x - mx) ** 2; b += (x - mx) * (z - mz); c += (z - mz) ** 2; }
      const th = 0.5 * Math.atan2(2 * b, a - c); axis = [Math.cos(th), Math.sin(th)];
    }
  }
  if (axis[0] * left[0] + axis[1] * left[1] < 0) axis = [-axis[0], -axis[1]];
  return { ...o, kIn, kA, kM, kB, kOut, span: r.span, mid: sm.p.map(v => +v.toFixed(2)), left: axis, seconds: 0.8 + 2.2 + 1.6 + 1.6 + 1.8 + 2 * (o.look ?? 2.2), text: o.text ?? `${r.span.toFixed(0)} m of snow over the crevasse: one at a time, the rope tight` };
}

// the walk over the bridge: slowing from the section's pace to a careful walk over 21 m, across to the middle, a pause to
// look ahead, then left along the crevasse and down into it, then right (by way of ahead, so the gaze swings round the
// front), ahead again, across and back up to pace. Times from the walk's start; the middle's moment; how long it holds.
function bridgeWalk(plan, br, eyeHeight, vTour) {
  const { samples } = plan, slow = br.pace ?? 0.9, vT = Math.max(vTour, slow), keys = [];
  const sIn = samples[br.kIn].s, sA = samples[br.kA].s, sB = samples[br.kB].s, sOut = samples[br.kOut].s;
  const ss = u => u * u * (3 - 2 * u);
  const v = s => (s < sA ? slow + (vT - slow) * (1 - ss(Math.min(1, (s - sIn) / Math.max(sA - sIn, 1e-6)))) : s > sB ? slow + (vT - slow) * ss(Math.min(1, (s - sB) / Math.max(sOut - sB, 1e-6))) : slow);
  const ahead = (k, down = 0.3) => { const q = samples[Math.min(samples.length - 1, k + 8)].p, e = eye(samples[k], eyeHeight); return [q[0], e[1] - down - 0.6, q[2]]; };
  let t = 0;
  for (let k = br.kIn; k <= br.kM; k++) { if (k > br.kIn) t += (samples[k].s - samples[k - 1].s) / v((samples[k].s + samples[k - 1].s) / 2); if (k === br.kIn || k === br.kM || k >= br.kA || (k - br.kIn) % 2 === 0) keys.push([t, eye(samples[k], eyeHeight), ahead(k)]); }
  const mid = t, eM = eye(samples[br.kM], eyeHeight), a = br.left, dn = Math.tan((br.down ?? 38) * Math.PI / 180) * 9, hd = samples[br.kM].heading, hold = br.look ?? 2.2;
  const side = sgn => [eM[0] + a[0] * 9 * sgn + hd[0] * 0.8, eM[1] - dn, eM[2] + a[1] * 9 * sgn + hd[1] * 0.8], front = [eM[0] + hd[0] * 9, eM[1] - dn * 0.5, eM[2] + hd[1] * 9];
  for (const [dt, l] of [[0.8, ahead(br.kM)], [2.2, side(1)], [hold, side(1)], [1.6, front], [1.6, side(-1)], [hold, side(-1)], [1.8, ahead(br.kM)]]) { t += dt; keys.push([t, eM, l]); }
  const held = t - mid;
  for (let k = br.kM + 1; k <= br.kOut; k++) { t += (samples[k].s - samples[k - 1].s) / v((samples[k].s + samples[k - 1].s) / 2); if (k === br.kOut || k <= br.kB || (k - br.kB) % 2 === 0) keys.push([t, eye(samples[k], eyeHeight), ahead(k)]); }
  return { keys, mid, hold: held, duration: t };
}

// a view's vantage: on the route before the feature (where the route comes nearest it), within `dist` of it, below it, not on
// its far side, looking as nearly `along` as the route allows
function viewStop(plan, v, eyeHeight) {
  const { samples } = plan, L = v.look, dist = v.dist ?? [20, 90], n2 = q => { const l = Math.hypot(q[0], q[1]) || 1; return [q[0] / l, q[1] / l]; };
  const al = v.along ? n2(v.along) : null, aw = v.away ? n2(v.away) : null;
  let kn = 0, dn = Infinity; for (let k = 0; k < samples.length; k++) { const d = Math.hypot(samples[k].p[0] - L[0], samples[k].p[2] - L[2]); if (d < dn) { dn = d; kn = k; } }
  let best = -1, bs = -Infinity;
  for (let k = 1; k < kn; k++) {
    const sm = samples[k], dx = L[0] - sm.p[0], dz = L[2] - sm.p[2], d = Math.hypot(dx, dz);
    if (d < dist[0] || d > dist[1] || sm.p[1] + eyeHeight > L[1] + 0.5) continue;
    if (aw && (sm.p[0] - L[0]) * aw[0] + (sm.p[2] - L[2]) * aw[1] > 0) continue;
    // (in line with the feature, then nearer the middle of the range)
    const sc = (al ? Math.abs(dx * al[0] + dz * al[1]) / d : 1) - 0.002 * Math.abs(d - (dist[0] + dist[1]) / 2);
    if (sc > bs) { bs = sc; best = k; }
  }
  return best >= 0 ? { ...v, k: best, hold: v.hold ?? 6 } : null;
}

function eye(sm, h) {
  // on steep ground the eye stands out from the face (a climber leans back off it) as well as up
  const steep = Math.min(1, Math.max(0, (sm.slope - 35) / 40)), up = h * (1 - 0.45 * steep), out = 0.55 * steep;
  return [sm.p[0] + sm.N[0] * out, sm.p[1] + up + sm.N[1] * out * 0.2, sm.p[2] + sm.N[2] * out];
}
// down the fall line from a belay: what a fall would cross
function downLook(sm, e) { return [e[0] + sm.fall[0] * 12, e[1] - 10, e[2] + sm.fall[1] * 12]; }
function look(plan, k, kind, e) {
  const { samples, anchors } = plan, sm = samples[k];
  const ahead = samples[Math.min(samples.length - 1, k + (kind === 'pitch' ? 6 : 14))].p;
  if (kind === 'pitch' || kind === 'bergschrund') {
    const next = anchors.find(a => (a.role === 'protection' || a.kind === 'station' || a.role === 'fixed' || a.role === 'handline') && a.s > sm.s + 0.5 && a.s < sm.s + 10);
    if (next) return next.rope ?? next.at;
    // the rope in hand: just ahead and below the eye, where the fixed line runs up the face
    const r = samples[Math.min(samples.length - 1, k + 2)];
    return [r.p[0] + r.N[0] * 0.1, r.p[1] + 0.3, r.p[2] + r.N[2] * 0.1];
  }
  if ((kind === 'glacier' || kind === 'icefall') && sm.crevDist < 7) {
    // a crevasse beside the line (or the one a bridge spans): look along it and down into it
    const side = [sm.heading[1], -sm.heading[0]], flip = (k >> 3) % 2 ? 1 : -1;
    return [e[0] + side[0] * 10 * flip + sm.heading[0] * 4, e[1] - 4, e[2] + side[1] * 10 * flip + sm.heading[1] * 4];
  }
  return ahead;
}
function anchorSummary(anchors, sec) {
  const on = anchors.filter(a => a.s >= sec.s0 - 1 && a.s <= sec.s1 + 1 && a.kind !== 'station'), c = {};
  for (const a of on) c[a.kind] = (c[a.kind] ?? 0) + 1;
  const st = anchors.filter(a => a.kind === 'station' && a.s >= sec.s0 - 1 && a.s <= sec.s1 + 1).length;
  if (st) c.station = st;
  return c;
}

// A plan as plain JSON (the route op's detail.route, a page's pack): sections, pitches, anchors (with their tie-in points and
// fall lines), lines, moves, grades, the report and the climb's keys
export function packRoute(plan, climb = null) {
  const R = plan.report, f = v => +v.toFixed(3);
  return {
    overall: plan.overall, length: R.length, ascent: R.ascent,
    sections: plan.sections.map(x => ({ index: x.index, kind: x.kind, name: x.name, grade: x.grade, ground: x.groundName, s0: +x.s0.toFixed(1), s1: +x.s1.toFixed(1), length: +x.length.toFixed(1), rise: +x.rise.toFixed(1), maxSlope: x.maxSlope, meanSlope: x.meanSlope, maxExposure: x.maxExposure })),
    pitches: plan.pitches.map(p => ({ index: p.index, length: p.length, grade: p.grade, ground: SURFACE_NAMES[p.ground], belays: p.belays, protection: p.protection, s0: +p.s0.toFixed(1), s1: +p.s1.toFixed(1), p0: +(p.p0 ?? p.s0).toFixed(1) })),
    anchors: plan.anchors.map(a => ({ id: a.id, kind: a.kind, role: a.role, at: a.at.map(f), normal: a.normal.map(v => +v.toFixed(4)), rope: a.rope.map(f), ...(a.through ? { through: a.through.map(f) } : {}), fall: a.frame[2].map(v => +v.toFixed(4)), ground: SURFACE_NAMES[a.ground], s: +a.s.toFixed(1), ...(a.pitch !== undefined ? { pitch: a.pitch } : {}), ...(a.station !== undefined ? { station: a.station } : {}), ...(a.parts ? { parts: a.parts, hardware: a.hardware } : {}), ...(a.sWall ? { sWall: +a.sWall.toFixed(1) } : {}), ...(a.draw ? { draw: a.draw } : {}), ...(a.fixed ? { fixed: true } : {}), ...(a.edge ? { edge: a.edge, on: a.groundKind } : {}), protects: a.protects })),
    lines: plan.lines.map(L => ({ id: L.id, kind: L.kind, why: L.why, model: L.model, anchors: L.anchors, through: L.through ?? [], pinIds: L.pinIds ?? L.anchors, length: L.length })),
    moves: plan.moves, grades: plan.grades, report: R, climb,
  };
}
