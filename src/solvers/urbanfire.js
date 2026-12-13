// Fire in a town, building by building: which houses catch, when, how fiercely they burn, when they fall in, and what
// stops it (wide streets, masonry, firebreaks, water, sprinklers). Plain JavaScript (browser-safe: daedala/solvers/urbanfire),
// so a page or a worker runs it and a test checks the same code. SI units (m, s, kW) unless a name says otherwise.
//
// The town is a graph: each building a node (its footprint, height, storeys, wall and roof), each pair within reach an
// edge carrying what the geometry fixes: the gap between their walls, the width of wall that faces across it, whether
// they share a party wall, and the direction from one to the other. After Himoto and Tanaka's (2008) building-to-building
// model, simplified:
//   - A building burns in stages: it grows as a t-squared fire (alpha by how it is built: 0.047 kW/s^2 "fast" for timber,
//     0.012 "medium" for masonry with timber floors) to full involvement, Q_max = q_full A_footprint sqrt(storeys), never
//     more than the openings let in until its roof fails (Kawagoe: 1500 A_w sqrt(H_w) kW); it burns there until 70 % of its
//     fuel is gone (contents by use, 420-2000 MJ/m^2 of floor, plus its own timber), then dies away linearly (as Eurocode
//     1-1-2's parametric curves and Babrauskas' design fires do). Its roof fails some minutes after it catches (thatch in
//     eight, tile in forty); its frame falls in some time after full involvement (a timber house in half an hour; a
//     masonry shell keeps its walls; concrete stands).
//   - Heat reaches a neighbour three ways. Radiation from the burning wall facing it (its openings at about 1000 C, 140
//     kW/m^2, and a burning timber face, 75 kW/m^2), times the view factor of that wall (a width by height rectangle at
//     the gap's distance, seen from the middle of the neighbour's wall: viewFactor()). Radiation from the flame over the
//     roof once the roof is open: Heskestad's flame length (0.235 Q^(2/5) - 1.02 D), tilted downwind by Thomas' (1963)
//     correlation (cos theta = 0.7 u*^-0.49, u* the wind over the plume's own velocity (g m'' D / rho)^(1/3)), so it leans
//     over the street toward the houses downwind and away from those upwind. And contact: where the tilted flame reaches
//     across the gap it bathes the neighbour at 90 kW/m^2.
//   - A neighbour's wall catches when the heat it has taken in reaches its ignition dose: the flux-time product of a
//     thermally thick solid, (q - q_cr)^2 t = (pi / 4) k rho c (T_ig - T_0)^2 (Spearpoint and Quintiere; wood: q_cr 12
//     kW/m^2, 74 s at 30 kW/m^2). Masonry walls do not burn: their windows break and the rooms behind catch, so their
//     critical flux and dose are higher. The dose cools away (10 minutes) when the flux drops below critical.
//   - Party walls: attached houses pass the fire through the wall and the roof void, after a delay by the wall (a timber
//     partition in 15 minutes, brick in two hours; concrete compartments not at all).
//   - Firebrands: a burning building with its roof open throws competent brands at 0.3 per MW-hour, landing downwind at
//     lognormal distances (median 12 u^0.8 (Q / 10 MW)^0.25 m, within about 15 degrees of the wind); one landing on a roof
//     starts a fire there with that roof's chance (thatch 0.35, wood shingles 0.12, tile 0.015, slate 0.008).
// Fighting it: suppress(i, flow) puts water on a fire: it takes heat away at 2.6 MJ per kilogram at 40 % efficiency
// (1 MW per L/s); where that reaches half the fire's heat release it is brought under control and dies away in minutes,
// else it only takes that much off. protect(i, flow) wets a building's walls (critical flux raised 10 kW/m^2 per L/s, at
// most 30). demolish(i) pulls a building down: it can no longer burn (a firebreak), and a burning one smoulders as rubble.
// Sprinklers hold a fire at about 1.5 MW in the room where it starts and put it out within twenty minutes.
//
// createUrbanFire({ buildings: [{ poly: [[x, z]...], height, storeys?, wall, roof, use?, fuel?, sprinklers? }], wind: {
// speed, toward: [x, z] }, seed, dt: 20, reach: 30, brands: true }) -> { ignite(i, t, cause), advance(t) -> events,
// run(t1), setWind(wind, t), suppress(i, flow, t), protect(i, flow, t), demolish(i, t), hrr(i), stage (Uint8Array: 0 sound,
// 1 growing, 2 fully involved, 3 dying away, 4 burned out, 5 pulled down, 6 put out), ignitedAt, fullAt, roofAt, decayAt, controlledAt,
// collapseAt, outAt, demolishedAt (Float64Array, Infinity: never), cause (Int32Array: the building it caught from, -1
// none, -2 a brand of unknown source), how (Uint8Array: 0 started, 1 radiation, 2 flame contact, 3 party wall, 4 brand),
// saved(i) (brought under control before it was fully involved),
// burning(), summary(), brands (recent flights), links, time }.
// Events: { kind: 'ignite' | 'full' | 'roof' | 'collapse' | 'out' | 'controlled' | 'demolish' | 'brand', i, t, from?, how? }.
import { rng } from '../rand.js';

const SIGMA = 5.670374e-11;   // kW/m^2/K^4
export const STAGE = { sound: 0, growing: 1, full: 2, dying: 3, out: 4, demolished: 5, controlled: 6 };
export const HOW = { started: 0, radiation: 1, contact: 2, party: 3, brand: 4 };

// Walls (timber: a timber frame and boards; halftimber: the frame with plastered panels). combustible: share of the outside face that burns; qcr (kW/m^2) and B ((kW/m^2)^2 s): the dose that ignites what
// is behind the wall (wood: k rho c 0.25, T_ig 375 C: (pi/4) 0.25 350^2 = 24 000); open: share of the wall that is window;
// alpha (kW/s^2) growth; qfull (kW per m^2 of footprint) at full involvement; struct (MJ per m^2 of floor) its own timber;
// collapse [min, max] minutes after full involvement (null: it stands); party: minutes through a shared wall (Infinity: a
// fire wall); emits: kW/m^2 from a burning outside face.
export const WALLS = Object.freeze({
  timber: { combustible: 0.7, qcr: 12, B: 24000, open: 0.18, alpha: 0.047, qfull: 800, struct: 600, collapse: [22, 40], party: 15 },
  // a timber frame with its panels plastered (wattle and daub, lath and plaster): less wood showing, the plaster slows it
  halftimber: { combustible: 0.4, qcr: 15, B: 34000, open: 0.16, alpha: 0.035, qfull: 700, struct: 500, collapse: [28, 50], party: 22 },
  board: { combustible: 1.0, qcr: 12, B: 20000, open: 0.15, alpha: 0.047, qfull: 850, struct: 650, collapse: [18, 32], party: 12 },
  brick: { combustible: 0, qcr: 20, B: 60000, open: 0.22, alpha: 0.012, qfull: 500, struct: 250, collapse: [60, 120], party: 120 },
  stone: { combustible: 0, qcr: 22, B: 70000, open: 0.18, alpha: 0.012, qfull: 450, struct: 220, collapse: [70, 140], party: 150 },
  metal: { combustible: 0, qcr: 18, B: 40000, open: 0.08, alpha: 0.047, qfull: 600, struct: 40, collapse: [15, 35], party: 60 },
  concrete: { combustible: 0, qcr: 26, B: 90000, open: 0.3, alpha: 0.012, qfull: 320, struct: 50, collapse: null, party: Infinity },
  glass: { combustible: 0, qcr: 15, B: 30000, open: 0.7, alpha: 0.012, qfull: 350, struct: 50, collapse: null, party: Infinity },
});
// Roofs. brand: chance a competent firebrand landing on it starts a fire; qcr, B: a combustible roof catching from the
// flame over a neighbour's roof; fails: minutes after the building catches until the roof is open to the sky (null: never).
export const ROOFS = Object.freeze({
  thatch: { brand: 0.35, qcr: 10, B: 6000, fails: 8 },
  shingle: { brand: 0.12, qcr: 12, B: 15000, fails: 15 },
  tile: { brand: 0.015, qcr: Infinity, B: Infinity, fails: 40 },
  slate: { brand: 0.008, qcr: Infinity, B: Infinity, fails: 50 },
  metal: { brand: 0.004, qcr: Infinity, B: Infinity, fails: 30 },
  flat: { brand: 0.004, qcr: Infinity, B: Infinity, fails: null },
});
// Contents (fire load), MJ per m^2 of floor: Eurocode 1-1-2's 80 % fractiles (dwelling 948, office 511, shop 730) eased
// toward their means; stores and warehouses from Bush and Ingberg's surveys.
export const FUEL = Object.freeze({ home: 780, shop: 600, office: 420, industry: 1200, warehouse: 2000, civic: 500 });

// The view factor from a small surface facing a width x height rectangle (emitter) whose centre lies on its normal at
// distance d: four times the corner form, (1 / 2 pi) [X / sqrt(1 + X^2) atan(Y / sqrt(1 + X^2)) + Y / sqrt(1 + Y^2)
// atan(X / sqrt(1 + Y^2))] with X = w / 2d, Y = h / 2d (Howell's catalogue, B-?; the standard fire-engineering form).
export function viewFactor(w, h, d) {
  d = Math.max(d, 1e-3);
  const X = w / (2 * d), Y = h / (2 * d), a = Math.sqrt(1 + X * X), b = Math.sqrt(1 + Y * Y);
  return Math.min(1, (4 / (2 * Math.PI)) * (X / a * Math.atan(Y / a) + Y / b * Math.atan(X / b)));
}
// Heskestad's mean flame height (m) for Q kW over a fire D m across (never below zero)
export const flameLength = (Q, D) => Math.max(0, 0.235 * Math.pow(Math.max(Q, 0), 0.4) - 1.02 * D);
// Thomas' wind tilt from the vertical (radians): cos = 0.7 u*^-0.49 where u* = u / (g m'' D / rho_a)^(1/3), m'' the
// burning rate per unit area (kg/m^2/s: Q / (dHc A), dHc 18 MJ/kg for wood and furnishings)
export function flameTilt(Q, area, D, u) {
  if (u <= 0 || Q <= 0) return 0;
  const m = Q / (18000 * Math.max(area, 1)), uc = Math.cbrt(9.81 * m * D / 1.2), us = u / Math.max(uc, 1e-6);
  return Math.acos(Math.min(1, 0.7 * Math.pow(us, -0.49)));
}
// Kawagoe's ventilation limit: the heat release a compartment's openings allow (kW), A_w m^2 at height H_w m
export const ventilationLimit = (Aw, Hw) => 1500 * Aw * Math.sqrt(Math.max(Hw, 0));
// Time for a thermally thick wall to catch under a steady flux (s; Infinity below the critical flux)
export function timeToIgnition(q, wall = 'timber') { const W = WALLS[wall] ?? WALLS.timber; return q <= W.qcr ? Infinity : W.B / ((q - W.qcr) ** 2); }
// Heat a water flow takes away (kW): 2.6 MJ/kg heating and boiling it, at an efficiency
export const waterCooling = (flow, efficiency = 0.4) => flow * 2600 * efficiency;
// A grey body's emissive power (kW/m^2)
// (T^4 as two squares: the ** operator's last bits differ between engines for powers above 2, and a fire's spread is part
// of a plan that must be the same in a page and in Node)
export const emissive = (T, eps = 0.9) => { const T2 = T * T; return eps * SIGMA * T2 * T2; };

// ---------------------------------------------------------------- geometry
function polyInfo(poly) {
  let A = 0, cx = 0, cz = 0, P = 0, x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (let k = 0; k < poly.length; k++) {
    const [ax, az] = poly[k], [bx, bz] = poly[(k + 1) % poly.length], c = ax * bz - bx * az;
    A += c; cx += (ax + bx) * c; cz += (az + bz) * c; P += Math.hypot(bx - ax, bz - az);
    x0 = Math.min(x0, ax); x1 = Math.max(x1, ax); z0 = Math.min(z0, az); z1 = Math.max(z1, az);
  }
  A /= 2;
  if (Math.abs(A) < 1e-9) { let sx = 0, sz = 0; for (const p of poly) { sx += p[0]; sz += p[1]; } return { area: 0, cx: sx / poly.length, cz: sz / poly.length, perimeter: P, box: [x0, z0, x1, z1] }; }
  return { area: Math.abs(A), cx: cx / (6 * A), cz: cz / (6 * A), perimeter: P, box: [x0, z0, x1, z1] };
}
function segDist(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz, t = L2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / L2)) : 0;
  return Math.hypot(px - ax - dx * t, pz - az - dz * t);
}
export function pointInPoly(x, z, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
// the least distance between two polygons' outlines (0 where they touch or overlap)
function polyGap(A, B) {
  if (pointInPoly(A[0][0], A[0][1], B) || pointInPoly(B[0][0], B[0][1], A)) return 0;
  let d = Infinity;
  for (let i = 0; i < A.length; i++) { const [ax, az] = A[i], [bx, bz] = A[(i + 1) % A.length]; for (const p of B) d = Math.min(d, segDist(p[0], p[1], ax, az, bx, bz)); }
  for (let i = 0; i < B.length; i++) { const [ax, az] = B[i], [bx, bz] = B[(i + 1) % B.length]; for (const p of A) d = Math.min(d, segDist(p[0], p[1], ax, az, bx, bz)); }
  return d;
}
// length of A's outline lying within tol of B's outline (a party wall), sampled every half metre
function sharedLength(A, B, tol = 0.6) {
  let L = 0;
  for (let i = 0; i < A.length; i++) {
    const [ax, az] = A[i], [bx, bz] = A[(i + 1) % A.length], len = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.ceil(len / 0.5));
    for (let s = 0; s < n; s++) {
      const t = (s + 0.5) / n, x = ax + (bx - ax) * t, z = az + (bz - az) * t;
      let d = Infinity; for (let k = 0; k < B.length; k++) { const [cx, cz] = B[k], [ex, ez] = B[(k + 1) % B.length]; d = Math.min(d, segDist(x, z, cx, cz, ex, ez)); if (d < tol) break; }
      if (d < tol) L += len / n;
    }
  }
  return L;
}
// the width of A and B that face each other across the line between their centres: the overlap of their extents along
// the perpendicular
function facingWidth(A, B, nx, nz) {
  const tx = -nz, tz = nx; let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
  for (const p of A) { const s = p[0] * tx + p[1] * tz; a0 = Math.min(a0, s); a1 = Math.max(a1, s); }
  for (const p of B) { const s = p[0] * tx + p[1] * tz; b0 = Math.min(b0, s); b1 = Math.max(b1, s); }
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
}

// The view factor from the middle of B's most exposed wall (at half its height, or half A's if lower) to A's walls that
// face it, from 0 to height hA: A's outline in patches of about 1.5 m, each cos1 cos2 / (pi r^2) dA, summed (walls that face
// away, or that B's wall cannot see, add nothing). Polygons counter-clockwise or clockwise; walls face outward.
export function wallViewFactor(A, hA, B, hB) {
  const sA = orient(A), sB = orient(B), yR = Math.min(hB, hA) * 0.5;
  let best = 0;
  for (let r = 0; r < B.length; r++) {
    const [bx, bz] = B[r], [cx, cz] = B[(r + 1) % B.length], lb = Math.hypot(cx - bx, cz - bz); if (lb < 0.5) continue;
    // B's wall: its middle and outward normal
    const px = (bx + cx) / 2, pz = (bz + cz) / 2, rnx = (cz - bz) / lb * sB, rnz = -(cx - bx) / lb * sB;
    let F = 0;
    for (let e = 0; e < A.length; e++) {
      const [ax, az] = A[e], [dx, dz] = A[(e + 1) % A.length], la = Math.hypot(dx - ax, dz - az); if (la < 0.3) continue;
      const enx = (dz - az) / la * sA, enz = -(dx - ax) / la * sA;
      // only a wall of A facing B's wall, and in front of it
      const mx = (ax + dx) / 2 - px, mz = (az + dz) / 2 - pz;
      if (mx * rnx + mz * rnz <= 0 || -(mx * enx + mz * enz) <= 0) continue;
      const nu = Math.max(1, Math.ceil(la / 1.5)), nv = Math.max(1, Math.ceil(hA / 1.5)), du = la / nu, dv = hA / nv;
      for (let u = 0; u < nu; u++) {
        const t = (u + 0.5) / nu, ex = ax + (dx - ax) * t - px, ez = az + (dz - az) * t - pz;
        const ch = ex * rnx + ez * rnz, ce = -(ex * enx + ez * enz); if (ch <= 0 || ce <= 0) continue;
        for (let v = 0; v < nv; v++) { const ey = (v + 0.5) * dv - yR, r2 = ex * ex + ez * ez + ey * ey; F += (ch * ce) / (Math.PI * r2 * r2) * du * dv; }
      }
    }
    best = Math.max(best, F);
  }
  return Math.min(1, best);
}
function orient(P) { let a = 0; for (let k = 0; k < P.length; k++) { const [x0, z0] = P[k], [x1, z1] = P[(k + 1) % P.length]; a += x0 * z1 - x1 * z0; } return a >= 0 ? 1 : -1; }

// ---------------------------------------------------------------- the fire
export function createUrbanFire(o) {
  const list = o.buildings, n = list.length, dt = o.dt ?? 20, reach = o.reach ?? 30, R = rng(o.seed ?? 1), useBrands = o.brands ?? true;
  const brandRate = o.brandRate ?? 0.3, contactFlux = o.contactFlux ?? 90;
  let wind = { speed: o.wind?.speed ?? 0, toward: normal2(o.wind?.toward ?? [1, 0]) };
  // per building: geometry, materials, fuel
  const info = list.map(b => polyInfo(b.poly));
  const W = list.map(b => WALLS[b.wall] ?? WALLS.brick), RF = list.map(b => ROOFS[b.roof] ?? ROOFS.tile);
  const H = Float64Array.from(list, b => Math.max(2.5, b.height ?? 8)), NS = Float64Array.from(list, (b, i) => Math.max(1, b.storeys ?? Math.round(H[i] / 3)));
  const A = Float64Array.from(info, f => Math.max(4, f.area)), D = Float64Array.from(A, a => Math.sqrt(4 * a / Math.PI));
  const spr = Uint8Array.from(list, b => (b.sprinklers ? 1 : 0));
  // links: neighbours within reach (a grid of the buildings' boxes)
  const cell = Math.max(reach, 20), grid = new Map(), key = (i, k) => i * 73856093 ^ k * 19349663;
  info.forEach((f, i) => { const [x0, z0, x1, z1] = f.box; for (let a = Math.floor((x0 - reach) / cell); a <= Math.floor((x1 + reach) / cell); a++) for (let c = Math.floor((z0 - reach) / cell); c <= Math.floor((z1 + reach) / cell); c++) { const k = key(a, c); let l = grid.get(k); if (!l) grid.set(k, (l = [])); l.push(i); } });
  const adj = Array.from({ length: n }, () => []);   // [j, linkIndex]
  const L = { i: [], j: [], gap: [], width: [], party: [], nx: [], nz: [], fij: [], fji: [] };
  const seen = new Set();
  info.forEach((f, i) => {
    const [x0, z0, x1, z1] = f.box;
    for (let a = Math.floor(x0 / cell); a <= Math.floor(x1 / cell); a++) for (let c = Math.floor(z0 / cell); c <= Math.floor(z1 / cell); c++) {
      for (const j of grid.get(key(a, c)) ?? []) {
        if (j <= i) continue; const pk = i * n + j; if (seen.has(pk)) continue; seen.add(pk);
        const g = info[j]; if (g.box[0] > x1 + reach || g.box[2] < x0 - reach || g.box[1] > z1 + reach || g.box[3] < z0 - reach) continue;
        const gap = polyGap(list[i].poly, list[j].poly); if (gap > reach) continue;
        let nx = g.cx - f.cx, nz = g.cz - f.cz; const nl = Math.hypot(nx, nz) || 1; nx /= nl; nz /= nl;
        const party = gap < 0.6 ? sharedLength(list[i].poly, list[j].poly) : 0;
        const width = Math.max(party, facingWidth(list[i].poly, list[j].poly, nx, nz), 1.5);
        const k = L.i.length; L.i.push(i); L.j.push(j); L.gap.push(gap); L.width.push(width); L.party.push(party); L.nx.push(nx); L.nz.push(nz);
        L.fij.push(party > 1 ? 0 : wallViewFactor(list[i].poly, H[i], list[j].poly, H[j])); L.fji.push(party > 1 ? 0 : wallViewFactor(list[j].poly, H[j], list[i].poly, H[i]));
        adj[i].push(j, k); adj[j].push(i, k);
      }
    }
  });
  const nL = L.i.length;
  // a point index for brands: which footprint a landing falls in
  const pcell = 10, pgrid = new Map();
  info.forEach((f, i) => { const [x0, z0, x1, z1] = f.box; for (let a = Math.floor(x0 / pcell); a <= Math.floor(x1 / pcell); a++) for (let c = Math.floor(z0 / pcell); c <= Math.floor(z1 / pcell); c++) { const k = key(a, c); let l = pgrid.get(k); if (!l) pgrid.set(k, (l = [])); l.push(i); } });
  const buildingAt = (x, z) => { for (const i of pgrid.get(key(Math.floor(x / pcell), Math.floor(z / pcell))) ?? []) if (pointInPoly(x, z, list[i].poly)) return i; return -1; };

  // state
  const stage = new Uint8Array(n), how = new Uint8Array(n), cause = new Int32Array(n).fill(-1);
  const inf = () => new Float64Array(n).fill(Infinity);
  const ignitedAt = inf(), fullAt = inf(), roofAt = inf(), collapseAt = inf(), outAt = inf(), demolishedAt = inf(), decayAt = inf(), controlledAt = inf();
  const Qmax = new Float64Array(n), E = new Float64Array(n), burned = new Float64Array(n), Q = new Float64Array(n);
  const dose = new Float64Array(n), roofDose = new Float64Array(n), flux = new Float64Array(n), roofFlux = new Float64Array(n);
  const water = new Float64Array(n), wet = new Float64Array(n), controlled = new Uint8Array(n), partyDue = new Map();
  for (let i = 0; i < n; i++) {
    const b = list[i], fuel = b.fuel ?? FUEL[b.use] ?? FUEL.home;
    Qmax[i] = W[i].qfull * A[i] * Math.sqrt(NS[i]);
    if (W[i].party === Infinity) Qmax[i] = W[i].qfull * A[i];   // compartments: a floor at a time
    E[i] = (fuel + W[i].struct) * A[i] * NS[i] * 1000;   // kJ
  }
  let time = o.start ?? 0, events = [];
  const brands = [];
  // the heat release of a burning building now (kW)
  function heat(i, t) {
    const s = stage[i]; if (s === STAGE.sound || s === STAGE.out || s === STAGE.controlled && Q[i] < 1) return 0;
    return Q[i];
  }
  function ignite(i, t = time, from = -1, mode = HOW.started) {
    if (stage[i] !== STAGE.sound) return false;
    stage[i] = STAGE.growing; ignitedAt[i] = t; cause[i] = from; how[i] = mode;
    roofAt[i] = RF[i].fails == null ? Infinity : t + RF[i].fails * 60 * (0.8 + 0.4 * R());
    events.push({ kind: 'ignite', i, t, from, how: mode });
    return true;
  }
  function demolish(i, t = time) {
    if (stage[i] === STAGE.demolished || stage[i] === STAGE.out) return false;
    const was = stage[i]; stage[i] = STAGE.demolished; demolishedAt[i] = t;
    // a burning one falls in and smoulders: what is left of its fuel burns low
    if (was === STAGE.growing || was === STAGE.full || was === STAGE.dying) { Q[i] *= 0.2; if (outAt[i] === Infinity) outAt[i] = t + Math.min(4 * 3600, (E[i] - burned[i]) / Math.max(Q[i], 1)); }
    events.push({ kind: 'demolish', i, t });
    return true;
  }
  function setWind(w, t = time) { wind = { speed: w.speed ?? wind.speed, toward: normal2(w.toward ?? wind.toward) }; windKey++; }
  let windKey = 0, linkWindKey = -1;
  const fl = new Float64Array(nL * 2);   // per link and direction: [flame reach along it (m)] cached by wind state
  // radiation and contact from i to j over link k, given i's heat release now
  function fluxTo(i, j, k, sgn, Qi) {
    if (Qi <= 0) return [0, 0];
    const s = Math.min(1, Qi / Math.max(Qmax[i], 1)), Wi = W[i], Wj = W[j];
    const gap = L.gap[k], width = L.width[k];
    const along = (sgn * L.nx[k]) * wind.toward[0] + (sgn * L.nz[k]) * wind.toward[1];
    // attached houses do not face each other: the fire goes through the party wall and the roof void (below), and over a
    // combustible roof
    if (L.party[k] > 1) {
      if (time >= roofAt[i] && RF[j].qcr < Infinity) return [0, 80 * s * (1 + 0.5 * Math.max(0, along) * Math.tanh(wind.speed / 5))];
      return [0, 0];
    }
    // through the openings and off a burning face; the flames out of the windows and off the face lean with the wind,
    // toward the houses downwind and away from those upwind (Law's through-draught flames)
    const Efac = s * (Wi.open * 140 + Wi.combustible * (1 - Wi.open) * 50 * (stage[i] === STAGE.growing ? s : 1));
    const lean0 = Math.tanh(wind.speed / 5);
    let q = 0;
    q += (sgn > 0 ? L.fij[k] : L.fji[k]) * Efac * Math.max(0.25, 1 + (along > 0 ? 0.55 : 0.85) * along * lean0);
    // the flame over the roof, once it is open, leaning with the wind
    let qroof = 0;
    if (time >= roofAt[i] || stage[i] === STAGE.demolished) {
      const Lf = flameLength(Qi, D[i]);
      if (Lf > 0.5) {
        const th = flameTilt(Qi, A[i], D[i], wind.speed);
        const lean = Lf * Math.sin(th) * along, up = Lf * Math.cos(th);
        const dEff = Math.max(0.5, gap - Math.max(0, lean)) + Math.max(0, -lean) * 0.5;
        const vf = viewFactor(Math.min(width, D[i]), Math.max(1, up), dEff + D[i] * 0.25);
        // half its height is level with the neighbour's wall and roof
        q += 0.5 * vf * 60 * s; qroof += vf * 80 * s;
        // contact: the leaning flame reaches across the gap (at the neighbour's height)
        if (lean > gap && H[j] + 2 > H[i] - up * 0.2) {
          // (a masonry wall takes it only through its windows)
          const recv = Wj.combustible + (1 - Wj.combustible) * Math.min(1, Wj.open * 2);
          q += contactFlux * recv * Math.min(1, (lean - gap) / 3 + 0.3) * s;
          qroof += contactFlux * s;
        }
      }
    } else if (stage[i] !== STAGE.growing || s > 0.5) {
      // flames out of the windows (and off a burning face), a few metres up and out, further downwind
      const out = 1.5 + Wi.combustible * 3 * s + Math.max(0, along) * Math.min(4, wind.speed * 0.4);
      if (out > gap) q += contactFlux * 0.5 * s * Math.min(1, Wj.combustible + Wj.open * 2);
    }
    return [q, qroof];
  }
  function step(t, h) {
    // heat release by stage
    for (let i = 0; i < n; i++) {
      const s = stage[i]; if (s !== STAGE.growing && s !== STAGE.full && s !== STAGE.dying && !(s === STAGE.demolished && Q[i] > 0) && !(s === STAGE.controlled && Q[i] > 0)) continue;
      const since = t - ignitedAt[i];
      let q;
      if (s === STAGE.demolished || s === STAGE.controlled) {
        q = Q[i] * Math.exp(-h / (s === STAGE.controlled ? 300 : 1800));
        if (q < 20 || t >= outAt[i]) { q = 0; if (s === STAGE.controlled && outAt[i] === Infinity) { outAt[i] = t; events.push({ kind: 'out', i, t }); } }
      } else if (spr[i] && since > 60) {
        // sprinklers open at about a megawatt and hold the fire there, then put it out
        q = Math.min(1500, W[i].alpha * since * since) * Math.exp(-Math.max(0, since - 240) / 400);
        if (since > 1200 || q < 30) { q = 0; stage[i] = STAGE.controlled; controlled[i] = 1; controlledAt[i] = t; outAt[i] = t; events.push({ kind: 'controlled', i, t }, { kind: 'out', i, t }); }
      } else {
        // the openings limit it until the roof is open; then the fuel does
        const open = t >= roofAt[i] || W[i].combustible > 0.5;
        const Aw = W[i].open * Math.max(info[i].perimeter * 0.5, 6) * H[i], cap = open ? Qmax[i] : Math.min(Qmax[i], ventilationLimit(Aw, 1.5));
        if (s === STAGE.growing) {
          // (wind through broken windows feeds it: faster growth in a gale, as wind-driven room fires grow)
          q = Math.min(cap, W[i].alpha * (1 + 0.06 * wind.speed) * since * since);
          if (q >= Qmax[i] * 0.98 || (q >= cap * 0.98 && since > 1800)) { stage[i] = STAGE.full; fullAt[i] = t; events.push({ kind: 'full', i, t }); const c = W[i].collapse; if (c) collapseAt[i] = t + (c[0] + (c[1] - c[0]) * R()) * 60; }
        } else if (s === STAGE.full) {
          q = cap;
          if (burned[i] >= 0.7 * E[i]) { stage[i] = STAGE.dying; decayAt[i] = t; }
        } else {
          // linear decay of the last 30 %: it takes 2 x 0.3 E / Q_peak
          const span = 2 * 0.3 * E[i] / Math.max(Qmax[i], 1), f = 1 - (t - decayAt[i]) / span;
          q = Qmax[i] * Math.max(0, f);
          if (f <= 0) { q = 0; stage[i] = STAGE.out; outAt[i] = t; events.push({ kind: 'out', i, t }); }
        }
        // water on it
        if (water[i] > 0 && q > 0) {
          const cool = waterCooling(water[i]);
          // (brought under control before it was fully involved: saved; after: put out, but burned)
          if (cool >= 0.5 * q) { controlledAt[i] = t; if (fullAt[i] === Infinity) { stage[i] = STAGE.controlled; controlled[i] = 1; events.push({ kind: 'controlled', i, t }); } else { stage[i] = STAGE.controlled; events.push({ kind: 'controlled', i, t, late: true }); } }
          q = Math.max(0, q - cool);
        }
      }
      // (put out in this very step: it is out now)
      if (q <= 0 && (stage[i] === STAGE.controlled || stage[i] === STAGE.demolished) && outAt[i] === Infinity) { outAt[i] = t; events.push({ kind: 'out', i, t }); }
      Q[i] = q; burned[i] += q * h;
      if (t >= roofAt[i] && roofAt[i] > t - h) events.push({ kind: 'roof', i, t });
      if (t >= collapseAt[i] && collapseAt[i] > t - h) events.push({ kind: 'collapse', i, t });
    }
    // heat to the neighbours
    flux.fill(0); roofFlux.fill(0);
    for (let i = 0; i < n; i++) {
      const Qi = Q[i]; if (Qi <= 0) continue;
      const a = adj[i];
      for (let m = 0; m < a.length; m += 2) {
        const j = a[m], k = a[m + 1]; if (stage[j] !== STAGE.sound) continue;
        const sgn = L.i[k] === i ? 1 : -1;
        const [q, qr] = fluxTo(i, j, k, sgn, Qi);
        flux[j] += q; roofFlux[j] += qr;
        // party walls: through the wall after the wall's delay from full involvement
        if (L.party[k] > 1 && (stage[i] === STAGE.full || stage[i] === STAGE.dying)) {
          const delay = Math.max(W[i].party, W[j].party) * 60; if (delay === Infinity) continue;
          const pk = i * n + j; if (!partyDue.has(pk)) partyDue.set(pk, fullAt[i] + delay * (0.75 + 0.5 * R()));
          if (t >= partyDue.get(pk) && ignite(j, t, i, HOW.party)) {}
        }
      }
    }
    for (let j = 0; j < n; j++) {
      if (stage[j] !== STAGE.sound) continue;
      if (flux[j] <= 0 && dose[j] <= 0 && roofDose[j] <= 0) continue;
      const qcr = W[j].qcr + Math.min(30, wet[j] * 10);
      if (flux[j] > qcr) dose[j] += (flux[j] - qcr) ** 2 * h; else dose[j] *= Math.exp(-h / 600);
      const rq = RF[j].qcr + Math.min(30, wet[j] * 10);
      if (roofFlux[j] > rq) roofDose[j] += (roofFlux[j] - rq) ** 2 * h; else roofDose[j] *= Math.exp(-h / 600);
      if (dose[j] >= W[j].B || roofDose[j] >= RF[j].B) {
        // who gave it the most: the strongest source among its burning neighbours
        let best = -1, bq = 0, mode = HOW.radiation; const a = adj[j];
        for (let m = 0; m < a.length; m += 2) { const i = a[m], k = a[m + 1]; if (Q[i] <= 0) continue; const [q, qr] = fluxTo(i, j, k, L.i[k] === i ? 1 : -1, Q[i]); if (q + qr > bq) { bq = q + qr; best = i; mode = q > contactFlux * 0.4 || qr >= contactFlux * 0.5 ? HOW.contact : HOW.radiation; } }
        ignite(j, t, best, mode);
      }
    }
    // firebrands: from roofs open to the sky
    if (useBrands && wind.speed > 0.5) {
      for (let i = 0; i < n; i++) {
        if (Q[i] < 2000 || !(t >= roofAt[i] || stage[i] === STAGE.demolished)) continue;
        const mean = brandRate * (Q[i] / 1000) * (h / 3600);
        let k = poisson(mean, R);
        while (k-- > 0) {
          const med = 12 * Math.pow(wind.speed, 0.8) * Math.pow(Q[i] / 10000, 0.25), r = med * Math.exp(0.6 * gauss(R));
          const ang = Math.atan2(wind.toward[1], wind.toward[0]) + gauss(R) * 0.26;
          const x0 = info[i].cx, z0 = info[i].cz, x1 = x0 + Math.cos(ang) * r, z1 = z0 + Math.sin(ang) * r;
          const j = buildingAt(x1, z1);
          let lit = false;
          if (j >= 0 && j !== i && stage[j] === STAGE.sound) { const p = RF[j].brand * (wet[j] > 0 ? 0.2 : 1) * (spr[j] ? 0.3 : 1); if (R() < p) lit = ignite(j, t, i, HOW.brand); }
          brands.push({ from: i, x0, z0, x1, z1, t, lit, to: j }); if (brands.length > 4000) brands.splice(0, 1000);
          events.push({ kind: 'brand', i, t, to: j, lit, x: x1, z: z1 });
        }
      }
    }
  }
  function advance(t1) {
    events = [];
    while (time + 1e-9 < t1) { const h = Math.min(dt, t1 - time); time += h; step(time, h); }
    return events;
  }
  return {
    get time() { return time; }, get wind() { return { ...wind }; }, links: nL, list,
    ignite, demolish, setWind, advance,
    run(t1, onStep) { const all = []; while (time < t1) { const ev = advance(Math.min(t1, time + (onStep ? dt : 3600))); all.push(...ev); onStep?.(time, ev); if (!this.active() && time > (o.start ?? 0) + 60) break; } return all; },
    suppress(i, flow, t = time) { water[i] = Math.max(0, flow); },
    protect(i, flow, t = time) { wet[i] = Math.max(0, flow); },
    hrr: i => Q[i], heatOf: heat, saved: i => controlled[i] === 1, stage, how, cause, ignitedAt, fullAt, roofAt, collapseAt, outAt, demolishedAt, decayAt, controlledAt, Qmax, energy: E, burnedEnergy: burned,
    neighbours(i) { const out = []; for (let m = 0; m < adj[i].length; m += 2) out.push(adj[i][m]); return out; },
    link(i, j) { for (let m = 0; m < adj[i].length; m += 2) if (adj[i][m] === j) { const k = adj[i][m + 1]; return { gap: L.gap[k], width: L.width[k], party: L.party[k] }; } return null; },
    active() { for (let i = 0; i < n; i++) if (Q[i] > 0 || stage[i] === STAGE.growing || stage[i] === STAGE.full || stage[i] === STAGE.dying) return true; return false; },
    burning() { const out = []; for (let i = 0; i < n; i++) if (Q[i] > 0) out.push(i); return out; },
    brands, buildingAt,
    summary() {
      let burnedN = 0, demolishedN = 0, controlledN = 0, area = 0, t0 = Infinity, t1 = 0;
      for (let i = 0; i < n; i++) {
        if (ignitedAt[i] < Infinity) { t0 = Math.min(t0, ignitedAt[i]); t1 = Math.max(t1, outAt[i] < Infinity ? outAt[i] : time); if (controlled[i]) controlledN++; else { burnedN++; area += A[i] * NS[i]; } }
        if (demolishedAt[i] < Infinity && ignitedAt[i] === Infinity) demolishedN++;
      }
      return { burned: burnedN, controlled: controlledN, demolished: demolishedN, floorArea: area, start: t0, end: t1, hours: t1 > t0 ? (t1 - t0) / 3600 : 0 };
    },
  };
}

function normal2(v) { const l = Math.hypot(v[0], v[1]) || 1; return [v[0] / l, v[1] / l]; }
function gauss(R) { let u = 0; while (u === 0) u = R(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * R()); }
function poisson(mean, R) { if (mean <= 0) return 0; if (mean > 30) return Math.max(0, Math.round(mean + Math.sqrt(mean) * gauss(R))); const Lm = Math.exp(-mean); let k = 0, p = 1; do { k++; p *= R(); } while (p > Lm); return k - 1; }
