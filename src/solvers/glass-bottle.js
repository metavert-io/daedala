// A glass bottle full of water, its pressure raised until it bursts: the wall fails where the hoop stress of the water's
// pressure reaches the glass's strength, the crack runs along the bottle (across the hoop stress) at the terminal crack speed
// and forks as it goes, the pieces fly off on the water as it bursts out.
//
// The bottle (BOTTLE): a refillable one of about a litre: 38.25 mm outer radius (the refillable mineral-water bottle of
// Müller-Simon and Barklage-Hilgefort, Glastech. Ber. 62, 1989), a 3.5 mm wall (chosen: refillable bottles are 3-4 mm), a
// 200 mm body, a shoulder to a 13.5 mm neck. Sealed and full, water is pumped in (or it is squeezed: the water is all but
// incompressible, K = 2.2 GPa), so its pressure rises until the wall's hoop stress p r / t (a thin cylinder) reaches the
// glass's strength, 40 MPa
// (chosen within 28-69 MPa, the strength of container glass blown in iron and paste moulds that paper cites): a burst at
// p r / t = 40 MPa, 3.8 MPa, within the 2.8-4.0 MPa its bottles burst at (burstPressure).
// The crack network (bottleFracture), on the wall unrolled (u round it from the front, v up it, the seam at the back):
//  - it starts at the outside of the wall at mid-height (where the hoop stress is greatest), runs both ways along the bottle
//    (across the hoop stress, the larger principal stress) at the terminal crack speed (1,510 m/s, as glass-cracks.js);
//  - it forks first where the mirror ends, r_b = (A_b / sigma)^2 from the origin (Quinn 2016 section 7.3: sigma r_b^1/2 =
//    A_b, 2.0 MPa m^1/2), into branches at Preston's angle for the stress ratio 1/2 (90 degrees between them), and again each
//    time it has run three times as far as the mirror at the stress then (chosen: forkEvery 3), turning slowly back along
//    the bottle;
//  - the stress falls as the cracks open and the water lets go: e^(-t / tau), tau the time a pressure wave in water crosses the
//    bottle and back twice (4 R / c_w, c_w = 1,480 m/s); a crack arrests when it no longer has the stress to run (K_Ic at 10 mm);
//  - neighbouring cracks closer than the shell's bending length (sqrt(R t) / (3 (1 - nu^2))^1/4) shield each other: the
//    later one stops;
//  - near the base and the shoulder the cracks turn round the bottle (the highest stresses are at the base's curve: that
//    paper again): the base and the neck come away as pieces of their own.
// The burst (burstKinematics): the water moves out at Joukowsky's u = p / (rho c) where the release of its pressure has
// passed (the liquid solver keeps it incompressible: the column spreads and slumps), spray through the opening cracks at
// that speed (burstSpray); the wall's pieces take a share of the glass's own strain energy.
//
// Plain JavaScript, no imports but Daedala's own glass solvers; the water itself runs in daedala/solvers/liquid.
// bottleShape(o) -> { profile, R, Ri, H, volume, mass, ... }   burstPressure({ strength, R, wall }) -> Pa
// bottleFracture({ shape, strength, seed }) -> { cracks, shards, net, stats }   (shards' polygons in (u, v))
// bottlePieces(fracture, shape, { centre }) -> pieces: [{ kind: 'wall' | 'base' | 'neck', poly, c, p, q, local, corners,
//   mass, IbInv, rb, times }]   (each with its world pose at rest and its own frame)
// burstKinematics(shape, { pressure, strength, share }) -> { uJ, vWall, Ewater, Eglass, velocity(x, y, z) -> [vx, vy, vz] }
// burstSpray(fracture, shape, { centre, count, uJ }) -> droplets [{ p, v, t, size }]
import { shardsFromNetwork, glassRandom, polyArea, polyCentroid, SODA_LIME } from './glass-cracks.js';

export const WATER = { rho: 1000, K: 2.2e9, c: 1480 };     // density, bulk modulus (Pa), speed of sound (m/s), at 20 C
export const BOTTLE = { R: 0.03825, wall: 0.0035, body: 0.2, shoulder: 0.045, neckR: 0.0135, neck: 0.06, base: 0.006, strength: 40e6 };

export function bottleShape(o = {}) {
  const b = { ...BOTTLE, ...o }, R = b.R, t = b.wall, Ri = R - t, Rm = R - t / 2;
  // the outer profile (r, y) from the base up: base, body, shoulder (a smooth turn), neck, lip
  const profile = [[0, 0], [R - 0.004, 0], [R, 0.004], [R, b.body]];
  for (let k = 1; k <= 8; k++) { const a = k / 8, s = (1 - Math.cos(a * Math.PI)) / 2; profile.push([R + (b.neckR - R) * s, b.body + b.shoulder * a]); }
  profile.push([b.neckR, b.body + b.shoulder + b.neck], [b.neckR + 0.0015, b.body + b.shoulder + b.neck + 0.004]);
  // inside: a body of radius Ri over the base's thickness, the shoulder's frustum, the neck's bore (wall 3 mm there)
  const ri = b.neckR - 0.003, vBody = Math.PI * Ri * Ri * (b.body - b.base), vShoulder = Math.PI * b.shoulder / 3 * (Ri * Ri + Ri * ri + ri * ri), vNeck = Math.PI * ri * ri * b.neck;
  const volume = vBody + vShoulder + vNeck;
  const glass = Math.PI * (R * R - Ri * Ri) * b.body + Math.PI * R * R * b.base + 2 * Math.PI * ((R + b.neckR) / 2) * t * b.shoulder + Math.PI * (b.neckR ** 2 - ri ** 2) * b.neck;
  return { ...b, Ri, Rm, ri, H: b.body + b.shoulder + b.neck + 0.004, profile, volume, glassVolume: glass, glassMass: glass * SODA_LIME.rho, waterMass: volume * WATER.rho };
}

// Barlow's thin-cylinder hoop stress, sigma = p r / t, at the mean radius
export function burstPressure({ strength = BOTTLE.strength, R = BOTTLE.R, wall = BOTTLE.wall } = {}) {
  return strength * wall / (R - wall / 2);
}

export function bottleFracture(o = {}) {
  const shape = o.shape ?? bottleShape(), g = { ...SODA_LIME, ...o.glass }, rnd = glassRandom(o.seed ?? 5);
  const sigma0 = o.strength ?? shape.strength, Rm = shape.Rm, t = shape.wall;
  const W = 2 * Math.PI * Rm, H = shape.body - shape.base - 0.004;     // the wall from above the heel to the shoulder
  const u0 = -W / 2, u1 = W / 2, v0 = -H / 2, v1 = H / 2;
  const tau = 4 * shape.R / WATER.c, A_b = g.KB;
  const lambda = Math.sqrt(Rm * t) / Math.pow(3 * (1 - g.nu * g.nu), 0.25);
  const sigmaAt = tt => sigma0 * Math.exp(-tt / tau);
  const arrestStress = g.KIc / Math.sqrt(Math.PI * 0.01);
  const ds = o.step ?? 0.0012, tEnd = o.tEnd ?? 0.0015, vT = g.vT;
  const r0 = 0.0012;                                                       // (the origin drawn as a ring this small)
  const cracks = [], segs = [], junctions = [], cell = 0.008, grid = new Map();
  const keyAt = (x, y) => Math.floor((x - u0) / cell) * 4096 + Math.floor((y - v0) / cell);
  const addSeg = (cr, k) => {
    const P = cr.pts, ax = P[(k - 1) * 3], ay = P[(k - 1) * 3 + 1], bx = P[k * 3], by = P[k * 3 + 1], id = segs.length;
    segs.push([ax, ay, bx, by, cr.id, k]);
    for (let x = Math.floor((Math.min(ax, bx) - u0) / cell); x <= Math.floor((Math.max(ax, bx) - u0) / cell); x++) for (let y = Math.floor((Math.min(ay, by) - v0) / cell); y <= Math.floor((Math.max(ay, by) - v0) / cell); y++) { const key = x * 4096 + y; (grid.get(key) ?? grid.set(key, []).get(key)).push(id); }
  };
  const q = [], push = e => { q.push(e); let i = q.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (q[p].t <= q[i].t) break; [q[p], q[i]] = [q[i], q[p]]; i = p; } };
  const pop = () => { const top = q[0], last = q.pop(); if (q.length) { q[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < q.length && q[l].t < q[m].t) m = l; if (r < q.length && q[r].t < q[m].t) m = r; if (m === i) break; [q[m], q[i]] = [q[i], q[m]]; i = m; } } return top; };
  const newCrack = (kind, u, v, tt, du, dv, extra = {}) => { const cr = { id: cracks.length, kind, pts: [u, v, tt], du, dv, end: 0, since: 0, len: 0, alive: true, ...extra }; cracks.push(cr); push({ t: tt, cr }); return cr; };
  const crossAt = (px, py, qx, qy, ax, ay, bx, by) => { const rx = qx - px, ry = qy - py, sx = bx - ax, sy = by - ay, d = rx * sy - ry * sx; if (Math.abs(d) < 1e-20) return -1; const tt = ((ax - px) * sy - (ay - py) * sx) / d, uu = ((ax - px) * ry - (ay - py) * rx) / d; return tt > 1e-9 && tt <= 1 && uu >= 0 && uu <= 1 ? tt : -1; };
  // the origin, at the front, mid-height: two cracks along the bottle
  const t0 = t / vT;
  for (const s of [1, -1]) { const a = s * Math.PI / 2 + (rnd() - 0.5) * 0.1; newCrack('radial', Math.cos(a) * r0, Math.sin(a) * r0, t0, Math.cos(a), Math.sin(a), { start: a, nextFork: (A_b / sigma0) ** 2 }); }
  let firstFork = null, forks = 0, shielded = 0, arrested = 0, vMax = 0;
  const band = 0.012;                                                     // (within this of the base and shoulder, cracks turn round the bottle)
  function advance(cr, tt) {
    const P = cr.pts, n = P.length / 3, x = P[(n - 1) * 3], y = P[(n - 1) * 3 + 1];
    const s = sigmaAt(tt);
    if (s < arrestStress) { cr.alive = false; cr.end = 1; arrested++; return; }
    // fork where it has run as far as the mirror at this stress, at Preston's angle for sigma_axial / sigma_hoop = 1/2
    if (cr.kind !== 'ring' && cr.since >= cr.nextFork && cracks.length < 600) {
      const half = 45 * Math.PI / 180 * (0.8 + 0.4 * rnd());
      cr.alive = false; cr.end = 3; forks++;
      if (!firstFork) firstFork = { at: Math.hypot(x, y), t: tt, sigma: s };
      for (const k of [-1, 1]) {
        const c = Math.cos(k * half), sn = Math.sin(k * half);
        newCrack('branch', x, y, tt, cr.du * c - cr.dv * sn, cr.du * sn + cr.dv * c, { nextFork: (A_b / sigmaAt(tt)) ** 2 * (o.forkEvery ?? 3) * (0.7 + 0.6 * rnd()) });
      }
      return;
    }
    // the way it runs: along the bottle (across the hoop stress); near the base and shoulder, round it
    let du = cr.du, dv = cr.dv;
    const nearEnd = y < v0 + band || y > v1 - band;
    if (nearEnd && cr.kind !== 'ring') { cr.kind = 'ring'; cr.sense = du >= 0 ? 1 : -1; }
    if (cr.kind === 'ring') { du += (cr.sense - du) * 0.25; dv += (0 - dv) * 0.25; }
    else { const sv = dv >= 0 ? 1 : -1; du += (0 - du) * 0.035; dv += (sv - dv) * 0.035; }
    const wob = (rnd() - 0.5) * 0.12; du -= dv * wob; dv += du * wob;
    const l = Math.hypot(du, dv); du /= l; dv /= l;
    const step = ds * (0.8 + 0.4 * rnd());
    let nx = x + du * step, ny = y + dv * step, tn = tt + step / vT;
    // shielding: an older crack running alongside within the bending length takes the stress this one would have run on
    if (cr.kind !== 'ring' && cr.since > 2 * lambda) {
      for (let gx = Math.floor((nx - lambda - u0) / cell); gx <= Math.floor((nx + lambda - u0) / cell); gx++) {
        const l2 = grid.get(gx * 4096 + Math.floor((ny - v0) / cell)); if (!l2) continue;
        for (const id of l2) {
          const S = segs[id]; if (S[4] === cr.id) continue;
          const sx = S[2] - S[0], sy = S[3] - S[1], sl = Math.hypot(sx, sy) || 1;
          if (Math.abs(sx * du + sy * dv) / sl < 0.8) continue;                         // (only one running alongside)
          const d = Math.abs((nx - S[0]) * sy - (ny - S[1]) * sx) / sl;
          if (d < lambda && cracks[S[4]].pts[S[5] * 3 + 2] < tt) { cr.alive = false; cr.end = 1; shielded++; return; }
        }
      }
    }
    let best = -1, bs = 2;
    for (let gx = Math.floor((Math.min(x, nx) - u0) / cell); gx <= Math.floor((Math.max(x, nx) - u0) / cell); gx++) for (let gy = Math.floor((Math.min(y, ny) - v0) / cell); gy <= Math.floor((Math.max(y, ny) - v0) / cell); gy++) {
      const l2 = grid.get(gx * 4096 + gy); if (!l2) continue;
      for (const id of l2) { const S = segs[id]; if (S[4] === cr.id && S[5] === n - 1) continue; if ((S[0] === x && S[1] === y) || (S[2] === x && S[3] === y)) continue; const sc = crossAt(x, y, nx, ny, S[0], S[1], S[2], S[3]); if (sc >= 0 && sc < bs) { bs = sc; best = id; } }
    }
    let end = 0;
    if (best >= 0) { nx = x + (nx - x) * bs; ny = y + (ny - y) * bs; tn = tt + step * bs / vT; const S = segs[best]; junctions.push([S[4], S[5], nx, ny, tn]); end = 2; }
    else if (nx < u0 || nx > u1 || ny < v0 || ny > v1) {
      let sc = 1; if (nx < u0) sc = Math.min(sc, (u0 - x) / (nx - x)); if (nx > u1) sc = Math.min(sc, (u1 - x) / (nx - x)); if (ny < v0) sc = Math.min(sc, (v0 - y) / (ny - y)); if (ny > v1) sc = Math.min(sc, (v1 - y) / (ny - y));
      nx = Math.min(Math.max(x + (nx - x) * sc, u0), u1); ny = Math.min(Math.max(y + (ny - y) * sc, v0), v1); tn = tt + step * sc / vT; end = 4;
    }
    P.push(nx, ny, tn); addSeg(cr, n);
    const moved = Math.hypot(nx - x, ny - y); cr.len += moved; cr.since += moved; cr.du = du; cr.dv = dv; cr.v = vT; vMax = vT;
    if (end) { cr.alive = false; cr.end = end; return; }
    if (tn < tEnd) push({ t: tn, cr });
  }
  while (q.length) { const e = pop(); if (e.t > tEnd) break; if (e.cr.alive) advance(e.cr, e.t); }
  for (const cr of cracks) if (cr.alive) { cr.alive = false; cr.end = 1; }
  const net = { cracks, junctions, iu: 0, iv: 0, rRing: r0, cone: { front: r0, back: r0, mid: r0 }, W, H };
  const { shards, plug, lines } = shardsFromNetwork(net, { rnd });
  // the front's speed: the furthest a tip has got against its time
  let lead = 0, leadT = 0; for (const cr of cracks) { const P = cr.pts; for (let i = 0; i < P.length / 3; i++) { const r = Math.hypot(P[i * 3], P[i * 3 + 1]); if (P[i * 3 + 2] < 6e-5 && r > lead) { lead = r; leadT = P[i * 3 + 2]; } } }
  return { cracks, shards: [...plug, ...shards], lines, net, W, H, shape, sigma0, tau, lambda,
    stats: { cracks: cracks.length, forks, shielded, arrested, firstFork, mirror: (A_b / sigma0) ** 2, frontSpeed: leadT > t0 ? (lead - r0) / (leadT - t0) : 0, vMax, tLast: Math.max(...cracks.map(c => c.pts[c.pts.length - 1])) } };
}

// The pieces in the world: the wall's (curved, each in its own frame: u round it, v up it, the normal out), the base and the
// neck with its shoulder. centre: the bottle's base centre (world). Each piece's mass and inertia from samples over it.
export function bottlePieces(fr, shape, { centre = [0, 0, 0], rho = SODA_LIME.rho } = {}) {
  const S = shape, Rm = S.Rm, t = S.wall, yMid = S.base + 0.002 + fr.H / 2, out = [];
  const wallPoint = (u, v, r) => { const th = u / Rm; return [centre[0] + r * Math.sin(th), centre[1] + yMid + v, centre[2] + r * Math.cos(th)]; };
  const inside = (P, x, y) => { let c = false; for (let i = 0, n = P.length / 2, j = n - 1; i < n; j = i++) { const xi = P[i * 2], yi = P[i * 2 + 1], xj = P[j * 2], yj = P[j * 2 + 1]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c; } return c; };
  // a body's own frame from its samples: centre of mass, inertia (world axes of the frame given), inverse
  const massProps = (samples, basis) => {
    let m = 0; const c = [0, 0, 0]; for (const [p, dm] of samples) { m += dm; for (let k = 0; k < 3; k++) c[k] += p[k] * dm; }
    for (let k = 0; k < 3; k++) c[k] /= m;
    const I = new Array(9).fill(0);
    for (const [p, dm] of samples) { const d = [0, 1, 2].map(k => p[k] - c[k]), l = basis.map(e => d[0] * e[0] + d[1] * e[1] + d[2] * e[2]), r2 = l[0] ** 2 + l[1] ** 2 + l[2] ** 2; for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) I[a * 3 + b] += dm * ((a === b ? r2 : 0) - l[a] * l[b]); }
    // (a thin piece's samples on its mid-surface miss its thickness: added as for a plate)
    return { m, c, I };
  };
  const inv3 = m => { const [a, b, c, d, e, f, g, h, i] = m, A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g, det = a * A + b * B + c * C || 1e-30; return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, -(a * f - c * d) / det, C / det, -(a * h - b * g) / det, (a * e - b * d) / det]; };
  const quatOf = (U, V, N) => { const m00 = U[0], m01 = V[0], m02 = N[0], m10 = U[1], m11 = V[1], m12 = N[1], m20 = U[2], m21 = V[2], m22 = N[2], tr = m00 + m11 + m22; let q; if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; q = [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, s / 4]; } else if (m00 > m11 && m00 > m22) { const s = Math.sqrt(1 + m00 - m11 - m22) * 2; q = [s / 4, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]; } else if (m11 > m22) { const s = Math.sqrt(1 + m11 - m00 - m22) * 2; q = [(m01 + m10) / s, s / 4, (m12 + m21) / s, (m02 - m20) / s]; } else { const s = Math.sqrt(1 + m22 - m00 - m11) * 2; q = [(m02 + m20) / s, (m12 + m21) / s, s / 4, (m10 - m01) / s]; } const l = Math.hypot(...q); return q.map(x => x / l); };
  for (const sh of fr.shards) {
    const P = sh.front, A = Math.abs(polyArea(P)); if (A < 4e-6) continue;
    const [cu, cv] = polyCentroid(P), th = cu / Rm;
    const U = [Math.cos(th), 0, -Math.sin(th)], V = [0, 1, 0], N = [Math.sin(th), 0, Math.cos(th)];
    // samples on a 2 mm lattice over it, each a little column of glass through the wall
    let lo = [Infinity, Infinity], hi = [-Infinity, -Infinity]; for (let k = 0; k < P.length; k += 2) { lo = [Math.min(lo[0], P[k]), Math.min(lo[1], P[k + 1])]; hi = [Math.max(hi[0], P[k]), Math.max(hi[1], P[k + 1])]; }
    const st = 0.002, samples = [];
    for (let x = lo[0] + st / 2; x < hi[0]; x += st) for (let y = lo[1] + st / 2; y < hi[1]; y += st) if (inside(P, x, y)) samples.push([wallPoint(x, y, Rm), rho * t * st * st]);
    if (samples.length < 3) samples.push([wallPoint(cu, cv, Rm), rho * t * A]);
    const mp = massProps(samples, [U, V, N]);
    const I = mp.I; I[0] += mp.m * t * t / 12; I[4] += mp.m * t * t / 12;      // (the wall's thickness)
    // its corners (for its contacts): the outline at both faces, in its frame about its centre of mass
    const corners = [];
    for (let k = 0; k < P.length; k += 2) for (const r of [Rm - t / 2, Rm + t / 2]) { const w = wallPoint(P[k], P[k + 1], r), d = [0, 1, 2].map(j => w[j] - mp.c[j]); corners.push([d[0] * U[0] + d[1] * U[1] + d[2] * U[2], d[0] * V[0] + d[1] * V[1] + d[2] * V[2], d[0] * N[0] + d[1] * N[1] + d[2] * N[2]]); }
    let rb = 0; for (const p of corners) rb = Math.max(rb, Math.hypot(...p));
    out.push({ kind: 'wall', poly: P, uv: [cu, cv], p: mp.c, q: quatOf(U, V, N), basis: [U, V, N], mass: mp.m, IbInv: inv3(I), corners, rb, times: sh.times, t: sh.t, area: A });
  }
  // the base (a thick disc with its heel) and the shoulder with the neck: whole pieces, their mass from their volume
  const solid = (kind, y0, y1, rOut, rIn) => {
    const samples = []; const nR = 6, nA = 24, nY = Math.max(2, Math.round((y1 - y0) / 0.004));
    for (let a = 0; a < nA; a++) for (let ir = 0; ir < nR; ir++) for (let iy = 0; iy < nY; iy++) {
      const fy = (iy + 0.5) / nY, y = y0 + (y1 - y0) * fy, ro = rOut(fy), ri = rIn(fy), r = ri + (ro - ri) * (ir + 0.5) / nR, th = (a + 0.5) / nA * Math.PI * 2;
      const dV = (ro - ri) / nR * r * (Math.PI * 2 / nA) * (y1 - y0) / nY;
      samples.push([[centre[0] + r * Math.sin(th), centre[1] + y, centre[2] + r * Math.cos(th)], rho * dV]);
    }
    const U = [1, 0, 0], V = [0, 1, 0], N = [0, 0, 1], mp = massProps(samples, [U, V, N]);
    const corners = []; for (let a = 0; a < 12; a++) { const th = a / 12 * Math.PI * 2; for (const fy of [0, 1]) { const r = rOut(fy), y = y0 + (y1 - y0) * fy; corners.push([centre[0] + r * Math.sin(th) - mp.c[0], centre[1] + y - mp.c[1], centre[2] + r * Math.cos(th) - mp.c[2]]); } }
    let rb = 0; for (const p of corners) rb = Math.max(rb, Math.hypot(...p));
    return { kind, p: mp.c, q: [0, 0, 0, 1], basis: [U, V, N], mass: mp.m, IbInv: inv3(mp.I), corners, rb, t: 0, y0, y1 };
  };
  const yBase1 = S.base + 0.002 + 0.0, yTop0 = yMid + fr.H / 2;
  out.push(solid('base', 0, yBase1, () => S.R, fy => (fy < 0.6 ? 0 : S.Ri * (fy - 0.6) / 0.4)));
  out.push(solid('neck', yTop0, S.H, fy => { const y = yTop0 + (S.H - yTop0) * fy; if (y < S.body + S.shoulder) { const a = (y - S.body) / S.shoulder, s = (1 - Math.cos(Math.max(a, 0) * Math.PI)) / 2; return S.R + (S.neckR - S.R) * s; } return S.neckR; }, fy => { const y = yTop0 + (S.H - yTop0) * fy; if (y < S.body + S.shoulder) { const a = (y - S.body) / S.shoulder, s = (1 - Math.cos(Math.max(a, 0) * Math.PI)) / 2; return S.Ri + (S.ri - S.Ri) * s; } return S.ri; }));
  return out;
}

// The burst's motion. The water: when the wall gives, the release of its pressure runs into it as a wave, and the water it
// has passed moves out at u = p / (rho c) (Joukowsky's relation, c the speed of sound in water: 2.6 m/s at 3.8 MPa); given as
// a radial velocity u r / R_i, which the liquid solver's projection makes incompressible (the column spreads out and slumps
// as a free column of water must), and as spray through the opening cracks. The glass: the strain energy its wall holds,
// (s_h^2 + s_a^2 - 2 nu s_h s_a) / 2E a unit volume with s_a = s_h / 2 (a closed vessel: the pressure on its ends pulls
// along it at half the hoop stress), over the body's wall (the base and the shoulder are stressed far less), a share of it
// as the wall's pieces' motion (chosen 70 %: the rest to sound and the cracks). The water's p^2 V / 2K is reported too (it
// leaves mostly as sound). The two are the work the pressure did on the bottle: p^2 V (1/K + (5/2 - 2 nu) R / E t) / 2 for
// a thin closed cylinder free to lengthen (the wall's share by its volume's growth).
export function burstKinematics(shape, { pressure, strength = shape.strength, share = 0.7, glass = SODA_LIME } = {}) {
  const g = { ...SODA_LIME, ...glass }, p = pressure ?? burstPressure({ strength, R: shape.R, wall: shape.wall });
  const sh = strength, sa = sh / 2, Ewater = p * p * shape.volume / (2 * WATER.K);
  const wallVolume = Math.PI * (shape.R * shape.R - shape.Ri * shape.Ri) * (shape.body - shape.base), wallMass = wallVolume * g.rho;
  const Eglass = (sh * sh + sa * sa - 2 * g.nu * sh * sa) / (2 * g.E) * wallVolume;
  const uJ = p / (WATER.rho * WATER.c), vWall = Math.sqrt(2 * share * Eglass / wallMass);
  return { pressure: p, Ewater, Eglass, uJ, vWall, energy: share * Eglass, velocity: (dx, dy, dz) => { const k = uJ / shape.Ri; return [dx * k, 0, dz * k]; } };
}

// Spray through the cracks: droplets thrown from points along the crack lines as each opens (its time), out of the wall at
// Joukowsky's speed (0.6 to 1.4 of it, spread 25 degrees), sizes 0.3 to 2 mm. -> [{ p, v, t, size }] (world, times from the
// first crack)
export function burstSpray(fr, shape, { centre = [0, 0, 0], count = 2500, uJ, seed = 13 } = {}) {
  const rnd = glassRandom(seed), Rm = shape.Rm, yMid = shape.base + 0.002 + fr.H / 2, segs = [];
  let total = 0; for (const l of fr.lines) for (let k = 1; k < l.pts.length / 3; k++) { const L = Math.hypot(l.pts[k * 3] - l.pts[k * 3 - 3], l.pts[k * 3 + 1] - l.pts[k * 3 - 2]); segs.push([l.pts, k, total += L]); }
  const u = uJ ?? burstPressure({ strength: shape.strength, R: shape.R, wall: shape.wall }) / (WATER.rho * WATER.c), out = [];
  for (let n = 0; n < count && total > 0; n++) {
    const want = rnd() * total; let lo = 0, hi = segs.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (segs[m][2] < want) lo = m + 1; else hi = m; }
    const [pts, k] = segs[lo], f = rnd(), uu = pts[k * 3 - 3] + (pts[k * 3] - pts[k * 3 - 3]) * f, vv = pts[k * 3 - 2] + (pts[k * 3 + 1] - pts[k * 3 - 2]) * f, tt = pts[k * 3 - 1] + (pts[k * 3 + 2] - pts[k * 3 - 1]) * f;
    const th = uu / Rm + (rnd() - 0.5) * 0.45, sp = u * (0.6 + 0.8 * rnd()), up = (rnd() - 0.5) * 0.45;
    out.push({ p: [centre[0] + shape.R * Math.sin(uu / Rm), centre[1] + yMid + vv, centre[2] + shape.R * Math.cos(uu / Rm)], v: [Math.sin(th) * sp, up * sp, Math.cos(th) * sp], t: tt, size: 0.0003 + rnd() * rnd() * 0.0017 });
  }
  return out;
}
