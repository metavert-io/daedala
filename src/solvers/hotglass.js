// Hot glass on a turning pipe: gathered, rolled on steel, twisted, blown, opened and spun out, as the liquid it is, its stiffness following its heat
// over eight powers of ten. Plain JavaScript (Node, workers and pages); a step of the default mesh takes a few milliseconds.
//
// A piece that keeps turning while it is soft stays round, so what moves is its section: the half plane (r, y), y along the pipe, between an outer
// skin and an inner one (the bubble's, however small it still is). One mesh of quads carries it from the first gather to the finished bowl: from the
// axis at the tip to the pipe or, once broken off, to the lip (`along`), and from the outer skin to the inner (`across`).
//   flow    slow viscous flow with its inertia, the volume of every quad held; pushed by gravity along the axis, the spin, surface tension, the breath
//           and the tools. The shape is free: nothing is steered toward an answer
//   twist   the turning about the axis is solved as well (its shear, its inertia), so a held tip winds the glass up where it is softest and thinnest, and
//           a bowl flung open lags behind its foot
//   heat    conduction; what glass radiates in three bands (nearly clear to 2.8 um, cloudy to 5, opaque beyond: Liu et al. 2016) from its depth
//           and from its skin; still air; and what cold steel takes where it touches
//   glass   every point keeps its place in the piece as it was: s (m along the skin), w (0 outer skin, 1 inner) and how far it has been turned. Colour is
//           given in those (daedala/nodes/glass), so it never blurs however far the glass is drawn out. The mesh is laid afresh as it stretches; these
//           three are read off the old one, not carried by a grid the glass flows through
//
// createHotGlass({ outer: [[r, y], ...], inner: [[r, y], ...], celsius: number or ({ r, y, s, w }) => C, along: 128, across: 10, melt }) -> piece
//   both skins from the axis to the end; metres. melt: { viscosity: C => Pa s, density, tension (N/m), heat (J/kg/K), conduct (W/m/K), stiffest (Pa s: no
//   glass is taken as stiffer), bands: [1/m, 1/m] }, a studio soda-lime by default.
// piece.step(dt, { gravity, holds, tools, breath, air, open, turning, feed, still }) -> what it did. All optional:
//   gravity  (m/s^2) along +y: -9.8 for a piece hanging straight down from its pipe
//   holds    [{ where: ({ i, j, r, y, s, w, end }) => bool, u, v, turning, celsius, conduct }]: glass held by the pipe, a punty or tweezers: its velocity out from
//            the axis and along it (m/s; leave one out and it is free), its turning (rad/s), and what the holder's heat does (conduct: W/m^2/K). Its turning and its
//            heat end where `where` does, between the mesh's rows too
//   tools    [{ side: 'outer' or 'inner', gap: (r, y) => [d, nr, ny], velocity: [vr, vy], celsius, conduct, share }]: solid things the skin may not enter: how
//            far a point is from one (m, negative inside) and which way is out; they slip. share: the part of each turn it touches
//   breath   { flow (m^3/s), most (Pa) }: air driven in through the pipe at this rate, as long as it takes no more pressure than that; { flow: 0 } is a
//            thumb over the pipe. Without it the bubble is open to the room
//   air      { celsius, blows (W/m^2/K) }: the surroundings, the room or the inside of a fire; either a number, or ({ r, y }) => it, at the outer skin
//            (a lip deep in the fire, its foot at the door; a jet of air on the shoulder)
//   open     how much of the room the inner skin sees, 0 (a closed vessel) to 1; reckoned from the shape when left out
//   turning  (rad/s): of the rod it is told by: `turn` is measured from it
//   feed     ({ s, y }) => m/s: glass added at the outer skin, as thickness a second (what was picked up, melting in)
//   still    true once all of it is stiffer than melt.stiffest: it keeps its shape, turns as one and only cools, in steps as long as `dt`. (The flow takes no
//            glass as stiffer than that, so over minutes even cold glass would creep.) Softer glass stops the run
// piece.cut({ end: s }) breaks it at s along the skin: what lies beyond goes with the pipe and a lip is left. piece.cut({ tip: y }) snips the tip off there.
// piece.gather(thickness, celsius): more glass from the pot over the outside, thickness: ({ s, y }) => m. It lies at w below 0.
// piece.save() -> the piece as it is; piece.load(saved) goes back to it.
// piece.shape() -> { N, M, r, y, celsius, turn, s, w, u, v }: the mesh, node i * (M + 1) + j. piece.volume, .cavity (m^3), .pressure (Pa), .open, .time
import { refuse } from './options.js';
import { shareBelow, studioViscosity } from './glassoptics.js';

const TAU = Math.PI * 2, SIGMA = 5.670374e-8;

// ---------------------------------------------------------------- numbers
// a symmetric positive system whose entries keep within `hb` of the diagonal, solved by Cholesky. A holds it, L is worked in.
function banded(n, hb) {
  const B = hb + 1, A = new Float64Array(n * B), L = new Float64Array(n * B), D = new Float64Array(n);
  return {
    A, L, B, hb, n,
    // the diagonal's place
    at: p => p * B + hb,
    factor() {
      for (let p = 0; p < n; p++) {
        const P = p * B + hb - p, q0 = p > hb ? p - hb : 0;
        for (let q = q0; q < p; q++) { const Q = q * B + hb - q; let s = L[P + q]; for (let k = q - hb > q0 ? q - hb : q0; k < q; k++) s -= L[P + k] * L[Q + k]; L[P + q] = s * D[q]; }
        let s = L[P + p]; for (let k = q0; k < p; k++) s -= L[P + k] * L[P + k];
        if (!(s > 0)) throw new Error(`createHotGlass: the flow cannot be solved (row ${p} of ${n}): the mesh has turned over`);
        s = Math.sqrt(s); L[P + p] = s; D[p] = 1 / s;
      }
    },
    solve(x) {
      for (let p = 0; p < n; p++) { const P = p * B + hb - p; let s = x[p]; for (let k = p > hb ? p - hb : 0; k < p; k++) s -= L[P + k] * x[k]; x[p] = s * D[p]; }
      for (let p = n - 1; p >= 0; p--) { const P = p * B + hb - p, v = x[p] *= D[p]; for (let k = p > hb ? p - hb : 0; k < p; k++) x[k] -= L[P + k] * v; }
      return x;
    },
  };
}
// the share of what a point gives out every way that gets out through a flat skin, tau of absorption away (twice it: E2)
const E2 = (() => {
  const N = 1200, MOST = 12, t = new Float64Array(N + 2), e1 = x => (x <= 1 ? -Math.log(x) - 0.57721566 + x * (0.99999193 + x * (-0.24991055 + x * (0.05519968 + x * (-0.00976004 + x * 0.00107857))))
    : Math.exp(-x) / x * ((((x + 8.5733287401) * x + 18.0590169730) * x + 8.6347608925) * x + 0.2677737343) / ((((x + 9.5733223454) * x + 25.6329561486) * x + 21.0996530827) * x + 3.9584969228));   // (Abramowitz and Stegun 5.1.53, 5.1.56)
  for (let i = 0; i <= N + 1; i++) { const x = i / N * MOST; t[i] = i ? Math.exp(-x) - x * e1(x) : 1; }
  return x => { if (x >= MOST) return 0; const k = x / MOST * N, i = k | 0; return t[i] + (t[i + 1] - t[i]) * (k - i); };
})();
// a function of temperature, by the degree
const byDegree = (f, most = 1500) => { const t = Float64Array.from({ length: most + 2 }, (_, c) => f(c)); const at = c => { const x = c < 0 ? 0 : c > most ? most : c, i = x | 0; return t[i] + (t[i + 1] - t[i]) * (x - i); }; at.slope = c => { const i = c < 0 ? 0 : c > most ? most : c | 0; return t[i + 1] - t[i]; }; return at; };
// ratios of a row of steps that add up to `total`, the first no longer than `first`, each longer than the last by the same factor -> shares, 0 to 1
function graded(total, M, first, out) {
  if (total / M <= first) { for (let j = 0; j <= M; j++) out[j] = j / M; return out; }
  let a = 1, b = 4; for (let k = 0; k < 40; k++) { const q = (a + b) / 2, sum = first * (q ** M - 1) / (q - 1); if (sum < total) a = q; else b = q; }
  const q = (a + b) / 2, all = q ** M - 1; for (let j = 0; j <= M; j++) out[j] = (q ** j - 1) / all; return out;
}

// ---------------------------------------------------------------- a mesh and its readings
// Read at (x, e), places along and across counted in quads: smooth through the nodes (Catmull-Rom); past the axis it is its own mirror image (r, u odd), past
// any other edge it goes straight on.
const FIELDS = ['r', 'y', 'u', 'v', 'om', 'T', 'turn', 's', 'w'];
const make = (N, M) => { const o = { N, M, J: M + 1, n: (N + 1) * (M + 1) }; for (const k of FIELDS) o[k] = new Float64Array(o.n); return o; };
function reader(mesh) {
  const { N, M, J } = mesh, ix = new Int32Array(4), wx = new Float64Array(4), ox = new Float64Array(4), dx = new Float64Array(4), pdx = new Float64Array(4), je = new Int32Array(4), we = new Float64Array(4), de = new Float64Array(4);
  const weights = (x, most, idx, w, d) => {
    let i = Math.floor(x); if (i < 0) i = 0; if (i > most - 1) i = most - 1; const f = x - i, f2 = f * f, f3 = f2 * f;
    w[0] = -f / 2 + f2 - f3 / 2; w[1] = 1 - 2.5 * f2 + 1.5 * f3; w[2] = f / 2 + 2 * f2 - 1.5 * f3; w[3] = -f2 / 2 + f3 / 2;
    d[0] = -0.5 + 2 * f - 1.5 * f2; d[1] = -5 * f + 4.5 * f2; d[2] = 0.5 + 4 * f - 4.5 * f2; d[3] = -f + 1.5 * f2;
    idx[0] = i - 1; idx[1] = i; idx[2] = i + 1; idx[3] = i + 2;
  };
  const onward = (g, a, b, idx, w, d) => { w[a] += 2 * w[g]; w[b] -= w[g]; d[a] += 2 * d[g]; d[b] -= d[g]; w[g] = d[g] = 0; idx[g] = idx[a]; };
  const at = {
    x: 0, e: 0,
    go(x, e) {
      at.x = x; at.e = e; weights(x, N, ix, wx, dx); weights(e, M, je, we, de);
      if (ix[3] > N) onward(3, 2, 1, ix, wx, dx); if (je[0] < 0) onward(0, 1, 2, je, we, de); if (je[3] > M) onward(3, 2, 1, je, we, de);
      for (let k = 0; k < 4; k++) { ox[k] = wx[k]; pdx[k] = dx[k]; } if (ix[0] < 0) { ix[0] = 1; ox[0] = -wx[0]; pdx[0] = -dx[0]; }
      return at;
    },
    // odd: r and u change sign across the axis
    get(f, odd = false) { const W = odd ? ox : wx; let v = 0; for (let a = 0; a < 4; a++) { const row = ix[a] * J; let q = 0; for (let b = 0; b < 4; b++) q += we[b] * f[row + je[b]]; v += W[a] * q; } return v; },
    dx(f, odd = false) { const W = odd ? pdx : dx; let v = 0; for (let a = 0; a < 4; a++) { const row = ix[a] * J; let q = 0; for (let b = 0; b < 4; b++) q += we[b] * f[row + je[b]]; v += W[a] * q; } return v; },
    de(f, odd = false) { const W = odd ? ox : wx; let v = 0; for (let a = 0; a < 4; a++) { const row = ix[a] * J; let q = 0; for (let b = 0; b < 4; b++) q += de[b] * f[row + je[b]]; v += W[a] * q; } return v; },
    // the place in the mesh of a point in space, from a guess
    find(r, y, x, e) {
      let far = Infinity;
      for (let k = 0; k < 14; k++) {
        at.go(x, e); const R = r - at.get(mesh.r, true), Y = y - at.get(mesh.y); far = Math.abs(R) + Math.abs(Y); if (far < 1e-9) break;
        const a = at.dx(mesh.r, true), b = at.de(mesh.r, true), c = at.dx(mesh.y), d = at.de(mesh.y), det = a * d - b * c; if (Math.abs(det) < 1e-16) break;
        const p = (d * R - b * Y) / det, q = (a * Y - c * R) / det, k_ = Math.min(1, 1.5 / Math.max(Math.abs(p), Math.abs(q), 1e-9)); x = Math.min(Math.max(x + p * k_, 0), N); e = Math.min(Math.max(e + q * k_, 0), M);
      }
      at.go(x, e); at.far = far; return at;
    },
    far: 0,
  };
  return at;
}
// a way over a mesh, given in its own places: how long it is, and where a point part of the way along it lies -> [x, e]
function way(at, mesh, legs) {
  const P = []; for (const [x0, e0, x1, e1, n] of legs) for (let k = P.length ? 1 : 0; k <= n; k++) P.push([x0 + (x1 - x0) * k / n, e0 + (e1 - e0) * k / n]);
  const L = [0]; let r = 0, y = 0; P.forEach(([x, e], i) => { at.go(x, e); const a = at.get(mesh.r, true), b = at.get(mesh.y); if (i) L.push(L[i - 1] + Math.hypot(a - r, b - y)); r = a; y = b; });
  let k = 1; return { length: L.at(-1), at(l) { if (l < L[k - 1]) k = 1; while (k < L.length - 1 && L[k] < l) k++; const t = Math.min(Math.max((l - L[k - 1]) / Math.max(L[k] - L[k - 1], 1e-12), 0), 1); return [P[k - 1][0] + (P[k][0] - P[k - 1][0]) * t, P[k - 1][1] + (P[k][1] - P[k - 1][1]) * t]; } };
}

const cone = (a, b, c, d) => (d - b) * (a * a + a * c + c * c) * Math.PI / 3;   // the volume a line from (a, b) to (c, d) sweeps down to the axis, signed

// ---------------------------------------------------------------- the piece
export function createHotGlass({ outer, inner, celsius = 1050, along = 128, across = 10, melt = {}, skinCell = 0.0009, every = 6, strain = 0.04, ...rest }) {
  refuse('createHotGlass', rest);
  const G = { viscosity: studioViscosity, density: 2400, tension: 0.3, heat: 1300, conduct: 1.5, stiffest: 1e8, bands: [30.7, 476], ...melt }; refuse('createHotGlass: melt', melt, ['viscosity', 'density', 'tension', 'heat', 'conduct', 'stiffest', 'bands']);
  for (const [k, p] of [['outer', outer], ['inner', inner]]) if (!Array.isArray(p) || p.length < 3 || p.some(q => q.length !== 2 || !q.every(Number.isFinite) || q[0] < 0) || p[0][0] !== 0) throw new Error(`createHotGlass: ${k} is [[r, y], ...] from the axis (r = 0) to the end, at least three points, in metres`);
  const N = along, M = across, J = M + 1, NODES = (N + 1) * J, HB = 2 * M + 5;
  const mu = byDegree(c => Math.min(G.viscosity(c), G.stiffest)), black = c => SIGMA * (c + 273.15) ** 4, um = (l, c) => shareBelow(l * (c + 273.15));
  const glow = [byDegree(c => black(c) * um(2.8, c)), byDegree(c => black(c) * (um(5, c) - um(2.8, c))), byDegree(c => 0.9 * black(c) * (1 - um(5, c)))];

  // where the lines across the wall end on the inner skin. Evenly along both skins would do for a wall, but round a small bubble in a big gather such lines graze
  // it, or pass through it: each line goes to the nearest place on it instead, evened out over a few rows -> its points there. `on`: t (0 to 1) => [r, y, ...]
  const FINE = 3, SPREAD = 60, near_ = new Float64Array(N + 1), cp = new Float64Array(N + 1);
  const square = (O, on) => {
    const K = FINE * N, P = Array.from({ length: K + 1 }, (_, k) => on(k / K));
    for (let i = 0; i <= N; i++) { const [a, b] = O[i], q = P[i * FINE], fair = 0.02 * ((a - q[0]) ** 2 + (b - q[1]) ** 2); let least = Infinity; for (let k = 0; k <= K; k++) { const d = (P[k][0] - a) ** 2 + (P[k][1] - b) ** 2 + fair * (k / FINE / N - i / N) ** 2 * 16; if (d < least) { least = d; near_[i] = k / K; } } }
    // (the spacing kept as even as nearness allows: one tridiagonal system, its ends held)
    near_[0] = 0; near_[N] = 1; const x = near_; cp[0] = 0; for (let i = 1; i < N; i++) { const b = 1 + 2 * SPREAD, d = b - SPREAD * cp[i - 1]; cp[i] = SPREAD / d; x[i] = (x[i] + SPREAD * x[i - 1]) / d; } for (let i = N - 1; i > 0; i--) x[i] += cp[i] * x[i + 1];
    const least = 0.15 / N; for (let i = 1; i < N; i++) x[i] = Math.max(x[i], x[i - 1] + least); for (let i = N - 1; i > 0; i--) x[i] = Math.min(x[i], x[i + 1] - least);
    return Array.from(x, t => on(t));
  };

  // ---- the first mesh: both skins as given, straight lines between them
  const along_ = P => { const L = [0]; for (let i = 1; i < P.length; i++) L.push(L[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1])); let k = 1; return { length: L.at(-1), at: l => { if (l < L[k - 1]) k = 1; while (k < L.length - 1 && L[k] < l) k++; const t = Math.min(Math.max((l - L[k - 1]) / Math.max(L[k] - L[k - 1], 1e-12), 0), 1); return [P[k - 1][0] + (P[k][0] - P[k - 1][0]) * t, P[k - 1][1] + (P[k][1] - P[k - 1][1]) * t]; } }; };
  let m = make(N, M), end = 'held'; const row = new Float64Array(J), V0 = new Float64Array(N * M), Vn = new Float64Array(N * M), held = new Float64Array(N * M);
  { const A = along_(outer), B = along_(inner), O = Array.from({ length: N + 1 }, (_, i) => A.at(i / N * A.length)), I = square(O, t => B.at(t * B.length)); for (let i = 0; i <= N; i++) { const a = O[i], b = I[i]; graded(Math.hypot(a[0] - b[0], a[1] - b[1]), M, skinCell, row); for (let j = 0; j <= M; j++) { const n = i * J + j; m.r[n] = a[0] + (b[0] - a[0]) * row[j]; m.y[n] = a[1] + (b[1] - a[1]) * row[j]; m.s[n] = i / N * A.length; m.w[n] = row[j]; m.T[n] = typeof celsius === 'function' ? celsius({ r: m.r[n], y: m.y[n], s: m.s[n], w: row[j] }) : celsius; } } }

  // ---- what each quad holds, and how that changes as its corners move
  const quad = (i, j, g = null) => { // its volume; g: the eight slopes of it (r, y of its corners in turn)
    const a = i * J + j, id = [a, a + J, a + J + 1, a + 1]; let v = 0; if (g) g.fill(0);
    for (let k = 0; k < 4; k++) { const q = (k + 1) % 4, p0 = id[k], p1 = id[q], r0 = m.r[p0], r1 = m.r[p1], dy = m.y[p1] - m.y[p0], s = r0 * r0 + r0 * r1 + r1 * r1; v += dy * s; if (g) { g[2 * k] += dy * (2 * r0 + r1); g[2 * q] += dy * (2 * r1 + r0); g[2 * k + 1] -= s; g[2 * q + 1] += s; } }
    if (g) for (let k = 0; k < 8; k++) g[k] *= Math.PI / 3; return v * Math.PI / 3;
  };
  const measure = into => { let all = 0; for (let i = 0; i < N; i++) for (let j = 0; j < M; j++) all += into[i * M + j] = quad(i, j); return all; };
  measure(V0);

  // ---- laying the mesh afresh. `ways`: the outer and the inner skin and the end line as ways over the old mesh; each new node is found in the old one, and what
  // the glass there is and does is read off it
  const relay = (old, ways) => {
    const at = reader(old), z = make(N, M), h1 = new Float64Array(J), O = [], E = []; let lost = 0;
    const read = n => { for (const f of FIELDS) z[f][n] = at.get(old[f], f === 'r' || f === 'u'); };
    const place = ([x, e]) => { at.go(x, e); return [at.get(old.r, true), at.get(old.y), x, e]; };
    for (let i = 0; i <= N; i++) O.push(place(ways.outer(i / N)));
    const I = square(O, t => place(ways.inner(t)));
    if (ways.end) for (let j = 0; j <= M; j++) E.push(place(ways.end(j / M)));
    const wide = i => Math.hypot(O[i][0] - I[i][0], O[i][1] - I[i][1]), H = wide(Math.max(0, N - 6));
    let back = 0;
    for (let i = N; i >= 0; i--) {
      const [a, b, xa, ea] = O[i], [c, d, xc, ec] = I[i]; graded(wide(i), M, skinCell, h1); if (i < N) back += Math.hypot(O[i + 1][0] - a, O[i + 1][1] - b);
      // (near a lip the lines bulge as it does, less and less within a wall's thickness and a half)
      const bulge = E.length ? Math.max(0, 1 - back / (1.5 * H)) ** 2 : 0; let x = xa, e = ea;
      for (let j = 0; j <= M; j++) {
        const n = i * J + j;
        if (E.length && i === N) { at.go(E[j][2], E[j][3]); read(n); continue; } if (j === 0) { at.go(xa, ea); read(n); continue; } if (j === M) { at.go(xc, ec); read(n); continue; }
        let R = a + (c - a) * h1[j], Y = b + (d - b) * h1[j]; if (bulge) { const f = h1[j] * M, k = Math.min(Math.floor(f), M - 1), t = f - k, off = q => E[k][q] + (E[k + 1][q] - E[k][q]) * t - (E[0][q] + (E[M][q] - E[0][q]) * h1[j]); R += bulge * off(0); Y += bulge * off(1); }
        at.find(R, Y, xa + (xc - xa) * h1[j], j === 1 ? Math.min(1, old.M) : Math.min(e + 1, old.M)); x = at.x; e = at.e; if (at.far > 2e-5) lost++; read(n); z.r[n] = R; z.y[n] = Y;
      }
    }
    for (let j = 0; j <= M; j++) { z.r[j] = 0; z.u[j] = 0; }
    return { z, lost };
  };
  // how open a quad of a mesh is: the least that one of its four Gauss points stands for over their mean. 1: a parallelogram; 0: it is about to fold
  const opening = ({ r, y }, i, j) => { const a = i * J + j, id = [a, a + J, a + J + 1, a + 1], of = (W, f) => W[0] * f[id[0]] + W[1] * f[id[1]] + W[2] * f[id[2]] + W[3] * f[id[3]], d = Xg.map((X, k) => of(X, r) * of(Eg[k], y) - of(X, y) * of(Eg[k], r)); return 4 * Math.min(...d) / d.reduce((p, q) => p + q, 0); };
  // the ways of the piece as it is: evenly along both skins. A lip is one round edge: its two corners are only marks on it, kept a quarter circle from its crown. inward: they are to draw in toward that now, whatever else would have them do
  const itself = (old, inward = false) => {
    const at = reader(old), n = old.N, k = old.M;
    if (end === 'held') { const a = way(at, old, [[0, 0, n, 0, 4 * n]]), b = way(at, old, [[0, k, n, k, 4 * n]]); return { outer: t => a.at(t * a.length), inner: t => b.at(t * b.length) }; }
    const all = way(at, old, [[0, 0, n, 0, 4 * n], [n, 0, n, k, 4 * k], [n, k, 0, k, 4 * n]]), o = way(at, old, [[0, 0, n, 0, 4 * n]]).length, l = way(at, old, [[n, 0, n, k, 4 * k]]).length, b = (n - 6) * (k + 1), H = Math.hypot(old.r[b] - old.r[b + k], old.y[b] - old.y[b + k]), crown = o + l / 2; let q = Math.min(Math.PI / 4 * H, o * 0.2);
    // (a lip thinner than the wall behind it: its marks draw in until the way round between them is a half circle's. And one broken square keeps its marks at its
    // corners till the fire has rounded them; then they slide, a little each time. Where the skin has run so straight at a mark that a quad's corner there is all but
    // flat, they draw in toward the crown by up to a third, where it still bends: as a bead gathers on a hot edge, a fine mesh folded over there)
    const spot = d => { const [x, e] = all.at(d); at.go(x, e); return [at.get(old.r, true), at.get(old.y)]; }; for (let i = 0; i < 24; i++) { const c = spot(crown - q), d = spot(crown + q); if (2 * q < 1.62 * Math.hypot(c[0] - d[0], c[1] - d[1])) break; q *= 0.9; }
    const turn_ = (a, b, c) => { const p = old.r[b] - old.r[a], r_ = old.y[b] - old.y[a], s = old.r[c] - old.r[b], u_ = old.y[c] - old.y[b]; return Math.atan2(p * u_ - r_ * s, p * s + r_ * u_); }, c0 = n * (k + 1), bends = [turn_(c0 - k - 1, c0, c0 + 1), -turn_(c0 - 1, c0 + k, c0 + k - 1)], sharp = Math.max(...bends.map(Math.abs)), least = Math.min(...bends);
    q = sharp > 0.9 ? l / 2 : l / 2 + Math.min(Math.max((least < 0.22 ? 0.65 : 1) * q - l / 2, -0.06 * H), least > 0.22 && least < 0.35 ? 0 : 0.06 * H);
    // (a thick lip with a flat crown bends round before it comes to its marks, and beyond the bend the line that ends the mesh ran along the skin: the last quad there was squeezed to a sliver, and folded. Such a pair of marks draws in until both their quads are open again, and does not go out before. Beside a lip that is
    // round these are open by 0.6 and more)
    const open = Math.min(opening(old, n - 1, 0), opening(old, n - 1, k - 1)); if (inward || open < 0.35) q = l / 2 - 0.06 * H; else if (open < 0.5) q = Math.min(q, l / 2);
    return { outer: t => all.at(t * (crown - q)), inner: t => all.at(all.length - t * (all.length - crown - q)), end: t => all.at(crown - q + 2 * q * t) };
  };
  const adopt = ({ z, lost }, keep) => { m = z; const all = measure(Vn), k = keep / all; for (let e = 0; e < V0.length; e++) V0[e] = Vn[e] * k; stats.lost += lost; stats.laid++; since = 0; };
  const total = () => { let a = 0; for (let e = 0; e < V0.length; e++) a += V0[e]; return a; };
  const refresh = (inward = false) => adopt(relay(m, itself(m, inward)), total());

  // ---- the three systems: the flow (r and y a node), the turning, the heat
  const flow = banded(2 * NODES, HB), spin = banded(NODES, M + 2), warm = banded(NODES, M + 2), mass = new Float64Array(NODES), size = new Float64Array(NODES), force = new Float64Array(2 * NODES), push = new Float64Array(2 * NODES), x0 = new Float64Array(2 * NODES), x1 = new Float64Array(2 * NODES), xw = new Float64Array(NODES), xe = new Float64Array(NODES), xt = new Float64Array(NODES), stick = new Float64Array(NODES), stickTo = new Float64Array(NODES), Ta = new Float64Array(N + 1), Ba = new Float64Array(N + 1);
  const stats = { steps: 0, solves: 0, laid: 0, lost: 0, contacts: 0, fastest: 0 }; let since = 0, drawn = 0, time = 0, pressure = 0, fastest = 0, openNow = 0;
  const GP = 1 / Math.sqrt(3), Ng = [], Xg = [], Eg = []; for (const e of [-GP, GP]) for (const x of [-GP, GP]) { Ng.push([(1 - x) * (1 - e) / 4, (1 + x) * (1 - e) / 4, (1 + x) * (1 + e) / 4, (1 - x) * (1 + e) / 4]); Xg.push([-(1 - e) / 4, (1 - e) / 4, (1 + e) / 4, -(1 + e) / 4]); Eg.push([-(1 - x) / 4, -(1 + x) / 4, (1 + x) / 4, (1 - x) / 4]); }
  const ke = new Float64Array(64), kw = new Float64Array(16), kt = new Float64Array(16), gv = new Float64Array(8), dr = new Float64Array(4), dy = new Float64Array(4);

  const assemble = dt => {
    const { r, y, T } = m; flow.A.fill(0); spin.A.fill(0); warm.A.fill(0); mass.fill(0); size.fill(0); force.fill(0); push.fill(0); let least = Infinity;
    for (let i = 0; i < N; i++) for (let j = 0; j < M; j++) {
      const a = i * J + j, id = [a, a + J, a + J + 1, a + 1]; ke.fill(0); kw.fill(0); kt.fill(0); let mean = 0;
      const r0 = r[id[0]], r1 = r[id[1]], r2 = r[id[2]], r3 = r[id[3]], y0 = y[id[0]], y1 = y[id[1]], y2 = y[id[2]], y3 = y[id[3]], T0 = T[id[0]], T1 = T[id[1]], T2 = T[id[2]], T3 = T[id[3]];
      for (let g = 0; g < 4; g++) {
        const n = Ng[g], X = Xg[g], E = Eg[g], xr = X[0] * r0 + X[1] * r1 + X[2] * r2 + X[3] * r3, xy = X[0] * y0 + X[1] * y1 + X[2] * y2 + X[3] * y3, er = E[0] * r0 + E[1] * r1 + E[2] * r2 + E[3] * r3, ey = E[0] * y0 + E[1] * y1 + E[2] * y2 + E[3] * y3;
        const det = Math.max(xr * ey - xy * er, 1e-13); if (xr * ey - xy * er < least) { least = xr * ey - xy * er; stats.tight = [i, j]; }
        const rg = n[0] * r0 + n[1] * r1 + n[2] * r2 + n[3] * r3, dv = det * TAU * rg, q = mu(n[0] * T0 + n[1] * T1 + n[2] * T2 + n[3] * T3), k = q * dv; mean += q / 4;
        for (let p = 0; p < 4; p++) { dr[p] = (ey * X[p] - xy * E[p]) / det; dy[p] = (xr * E[p] - er * X[p]) / det; const h = dv * n[p]; size[id[p]] += h; mass[id[p]] += h * G.density; }
        for (let p = 0; p < 4; p++) for (let s = 0; s <= p; s++) {
          const rr = dr[p] * dr[s], yy = dy[p] * dy[s], hoop = n[p] * n[s] / (rg * rg);
          ke[2 * p * 8 + 2 * s] += k * (2 * rr + 2 * hoop + yy); ke[(2 * p + 1) * 8 + 2 * s + 1] += k * (2 * yy + rr); ke[(2 * p + 1) * 8 + 2 * s] += k * dr[p] * dy[s]; if (s < p) ke[2 * p * 8 + 2 * s + 1] += k * dy[p] * dr[s];
          kw[p * 4 + s] += k * rg * rg * (rr + yy); kt[p * 4 + s] += G.conduct * dv * (rr + yy);
        }
      }
      // its volume held, and put right by a third of what it is out
      const e = i * M + j, v = quad(i, j, gv), stiff = 1e4 * mean / v, want = 0.3 * (V0[e] - v) / dt; Vn[e] = v;
      for (let p = 0; p < 8; p++) { for (let s = 0; s <= p; s++) ke[p * 8 + s] += stiff * gv[p] * gv[s]; force[2 * id[p >> 1] + (p & 1)] += stiff * want * gv[p]; }
      for (let p = 0; p < 8; p++) { const P = 2 * id[p >> 1] + (p & 1); for (let s = 0; s <= p; s++) { const S = 2 * id[s >> 1] + (s & 1); flow.A[P > S ? P * flow.B + HB - P + S : S * flow.B + HB - S + P] += ke[p * 8 + s]; } }
      for (let p = 0; p < 4; p++) for (let s = 0; s <= p; s++) { const P = Math.max(id[p], id[s]), S = Math.min(id[p], id[s]), k = P * spin.B + spin.hb - P + S; spin.A[k] += kw[p * 4 + s]; warm.A[k] += kt[p * 4 + s]; }
    }
    if (least <= 0) stats.folded = (stats.folded ?? 0) + 1;
    return least;
  };
  // the skins' own pull, on every free edge; and the push of a pascal inside
  const skins = () => {
    const { r, y } = m, pull = (a, b) => { const ra = r[a], rb = r[b], ey = y[b] - y[a], er = rb - ra, l = Math.hypot(er, ey) || 1e-12, k = G.tension * Math.PI, w = ra + rb; force[2 * a] -= k * (l - w * er / l); force[2 * b] -= k * (l + w * er / l); force[2 * a + 1] += k * w * ey / l; force[2 * b + 1] -= k * w * ey / l; };
    for (let i = 0; i < N; i++) { pull(i * J, (i + 1) * J); pull(i * J + M, (i + 1) * J + M); } if (end === 'free') for (let j = 0; j < M; j++) pull(N * J + j, N * J + j + 1);
    for (let i = 0; i < N; i++) { const a = i * J + M, b = a + J, ra = r[a], rb = r[b], ey = y[b] - y[a], s = ra * ra + ra * rb + rb * rb, k = Math.PI / 3; push[2 * a] += k * ey * (2 * ra + rb); push[2 * b] += k * ey * (2 * rb + ra); push[2 * a + 1] -= k * s; push[2 * b + 1] += k * s; }
  };
  const cavity = () => { let v = 0; for (let i = 0; i < N; i++) { const a = i * J + M, b = a + J; v += cone(m.r[a], m.y[a], m.r[b], m.y[b]); } return v; };
  // how much of what the inner skin sends out leaves by the mouth: a cavity's opening over its own skin
  const reckonOpen = () => { if (end === 'held') return 0; let a = 0; for (let i = 0; i < N; i++) { const p = i * J + M, q = p + J; a += Math.PI * (m.r[p] + m.r[q]) * Math.hypot(m.r[q] - m.r[p], m.y[q] - m.y[p]); } return Math.min(1, Math.PI * m.r[N * J + M] ** 2 / Math.max(a, 1e-9)); };

  const WIDER = 0.25;   // rows: nodes that are held act as a patch so much wider than the last of them, for the glass between that and the next gives way in a straight line. Measured against the exact answer for a disc turned on thick glass (Reissner and Sagoci 1944), on 96 to 256 rows
  const EASE = 0.03;   // m/s: a tool found inside the glass presses it out no faster than this (chosen; tools move at a few cm/s)
  const known = ['gravity', 'holds', 'tools', 'breath', 'air', 'open', 'turning', 'feed', 'still'], fixedU = new Float64Array(2 * NODES), fixed = new Uint8Array(2 * NODES), fixedW = new Float64Array(NODES), fixedOm = new Uint8Array(NODES);
  let touching = new Map();

  const substep = (dt, now) => {
    const { gravity = 0, holds = [], tools = [], breath = null, air = {}, turning = 0, feed = null, still = false } = now, around = { celsius: 25, blows: 15, ...air };
    if (since >= every) refresh(); since++;
    if (feed) { held.set(V0); for (let i = 0; i < N; i++) { const a = i * J, b = a + J; V0[i * M] += Math.max(0, feed({ s: (m.s[a] + m.s[b]) / 2, y: (m.y[a] + m.y[b]) / 2 })) * dt * Math.PI * (m.r[a] + m.r[b]) * Math.hypot(m.r[b] - m.r[a], m.y[b] - m.y[a]); } }
    const { r, y, u, v, om, T } = m; if (assemble(dt) <= 0) { if (feed) V0.set(held); if (since > 1) { refresh(); return substep(dt, now); } if (end === 'free' && stats.tight[0] > N - 3 && drawn < 6) { drawn++; refresh(true); return substep(dt, now); } throw new Error(`createHotGlass: the mesh has folded over at ${time.toFixed(3)} s (quad ${stats.tight}), and laying it afresh does not help`); } drawn = 0; skins();
    // who holds what
    fixed.fill(0); fixedOm.fill(0); stick.fill(0); stickTo.fill(0); for (let k = 0; k <= M; k++) { fixed[2 * k] = 1; fixedU[2 * k] = 0; }
    for (const h of holds) for (let i = 0; i <= N; i++) for (let j = 0; j <= M; j++) { const n = i * J + j; if (j > 0 && j < M && i > 0 && i < N && !h.within) continue; if (!h.where({ i, j, r: r[n], y: y[n], s: m.s[n], w: m.w[n], end: i === N })) continue; if (h.u !== undefined && i > 0) { fixed[2 * n] = 1; fixedU[2 * n] = h.u; } if (h.v !== undefined) { fixed[2 * n + 1] = 1; fixedU[2 * n + 1] = h.v; } if (h.turning !== undefined) { fixedOm[n] = 1; fixedW[n] = h.turning; } if (h.conduct) { stick[n] += h.conduct; stickTo[n] += h.conduct * h.celsius; } }
    // Where a hold ends between two rows of a skin, it ends there and not at the nearest row. (Taken to whole rows, tweezers 4.0 mm wide wound a tip just as far as ones of 4.5, and on a mesh of other rows by a third more.) Its edge is told by `where`,
    // asked along the way from the last row that is held to the next, as if that were the next; a `where` that goes by the mesh's own numbers says no all the way, and is left as it is. The turning is then a mean of the two that whole rows give
    const edges = []; for (const h of holds) if (h.turning !== undefined || h.conduct) for (const j of [0, M]) for (let i = 0; i < N; i++) {
      const a = i * J + j, b = a + J, ask = (t, i_) => !!h.where({ i: i_, j, r: r[a] + (r[b] - r[a]) * t, y: y[a] + (y[b] - y[a]) * t, s: m.s[a] + (m.s[b] - m.s[a]) * t, w: m.w[a] + (m.w[b] - m.w[a]) * t, end: i_ === N }), A = ask(0, i); if (A === ask(1, i + 1)) continue;
      const [last, next, beyond] = A ? [a, b, i + 1] : [b, a, i], from = t => ask(A ? t : 1 - t, beyond); if (!from(-0.5)) continue; let lo = 0, hi = 1; for (let k = 0; k < 7; k++) { const t = (lo + hi) / 2; if (from(t)) lo = t; else hi = t; }
      if (h.conduct) { const k = lo - 0.5, n = k < 0 ? last : next; stick[n] += k * h.conduct; stickTo[n] += k * h.conduct * h.celsius; }   // (a row stands for half the way to the next)
      if (h.turning !== undefined) { const k = lo - WIDER; if (k < 0) fixedOm[last] = 0; edges.push({ n: k < 0 ? last : next, share: k < 0 ? 1 + k : k, w: h.turning }); } }

    let rate = 0; if (still) { x0.fill(0); xw.fill(turning); touching = new Map(); stats.contacts = 0; pressure = fastest = 0; } else {
    // ---- the turning
    const wound = (x, more = null) => { spin.L.set(spin.A); for (let n = 0; n < NODES; n++) { const I = mass[n] * r[n] * r[n] / dt, d = spin.at(n); spin.L[d] += I + 1e-12; x[n] = I * om[n]; if (fixedOm[n] || n === more?.n) { const k = 1e8 * (spin.L[d] + 1e-9); spin.L[d] += k; x[n] += k * (n === more?.n ? more.w : fixedW[n]); } } spin.factor(); return spin.solve(x); };
    wound(xw); if (edges.length) { const free = xw.slice(); for (const e of edges) { wound(xe, e); for (let n = 0; n < NODES; n++) xw[n] += e.share * (xe[n] - free[n]); } }

    // ---- the flow
    for (let n = 0; n < NODES; n++) { const k = mass[n] / dt; flow.A[flow.at(2 * n)] += k; flow.A[flow.at(2 * n + 1)] += k; force[2 * n] += k * u[n] + mass[n] * xw[n] * xw[n] * r[n]; force[2 * n + 1] += k * v[n] + mass[n] * gravity; }
    // the tools within reach of the skin
    const near = []; tools.forEach((t, k) => { const inner_ = t.side === 'inner'; const look = n => { const [d, nr, ny] = t.gap(r[n], y[n]), vt = t.velocity ?? [0, 0]; if (d < 0.004) near.push({ key: k * NODES + n, n, k, d, nr, ny, least: vt[0] * nr + vt[1] * ny + (d < 0 ? Math.min(-0.4 * d / dt, EASE) : -d / dt) }); }; for (let i = 0; i <= N; i++) look(i * J + (inner_ ? M : 0)); if (end === 'free') for (let j = 1; j < M; j++) look(N * J + j); });
    const on = new Set(near.filter(c => touching.has(c.key)).map(c => c.key)); let p = 0;
    for (let round = 0; round < 12; round++) {
      flow.L.set(flow.A); x0.set(force); x1.set(push); stats.solves++;
      for (const c of near) if (on.has(c.key)) { const a = flow.at(2 * c.n), b = flow.at(2 * c.n + 1), k = c.stiff = 1e3 * Math.max(flow.A[a], flow.A[b]); flow.L[a] += k * c.nr * c.nr; flow.L[b] += k * c.ny * c.ny; flow.L[b - 1] += k * c.nr * c.ny; x0[2 * c.n] += k * c.least * c.nr; x0[2 * c.n + 1] += k * c.least * c.ny; }
      for (let q = 0; q < 2 * NODES; q++) if (fixed[q]) { const d = flow.at(q), k = 1e8 * flow.A[d]; flow.L[d] += k; x0[q] += k * fixedU[q]; }
      flow.factor(); flow.solve(x0); p = 0;
      if (breath) { flow.solve(x1); let a = 0, b = 0; for (let i = 0; i <= N; i++) { const n = 2 * (i * J + M); a += push[n] * x0[n] + push[n + 1] * x0[n + 1]; b += push[n] * x1[n] + push[n + 1] * x1[n + 1]; } p = (breath.flow - a) / Math.max(b, 1e-30); const most = breath.most ?? 5000; p = Math.min(Math.max(p, -most), most); for (let q = 0; q < 2 * NODES; q++) x0[q] += p * x1[q]; }
      let changed = false; for (const c of near) { const s = x0[2 * c.n] * c.nr + x0[2 * c.n + 1] * c.ny - c.least; if (on.has(c.key)) { if (s > 1e-7) { on.delete(c.key); changed = true; } } else if (s < -1e-6) { on.add(c.key); changed = true; } }
      if (!changed) break;
    }
    touching = new Map(near.filter(c => on.has(c.key)).map(c => [c.key, c])); stats.contacts = touching.size; pressure = p;
    // how fast anything stretches: a step may not stretch it by more than a few hundredths
    for (let i = 0; i < N; i++) for (let j = 0; j < M; j++) { const a = i * J + j; for (const [p_, q] of [[a, a + J], [a, a + 1], [a, a + J + 1]]) { const er = r[q] - r[p_], ey = y[q] - y[p_], k = Math.abs((x0[2 * q] - x0[2 * p_]) * er + (x0[2 * q + 1] - x0[2 * p_ + 1]) * ey) / (er * er + ey * ey); if (k > rate) rate = k; } } fastest = rate;
    if (rate * dt > 2.5 * strain && dt > 1e-4) { if (feed) V0.set(held); return -rate; }   // (too long a step: do it again, shorter)
    }

    // ---- the heat: every quad's share of what glass at this depth sends out and takes in, the skins, the air, whatever touches it
    warm.L.set(warm.A); openNow = now.open ?? reckonOpen(); const F = openNow, varies = typeof around.celsius === 'function', gusts = typeof around.blows === 'function';
    for (let i = 0; i <= N; i++) {
      const Tair = Ta[i] = varies ? around.celsius({ r: r[i * J], y: y[i * J] }) : around.celsius; Ba[i] = gusts ? around.blows({ r: r[i * J], y: y[i * J] }) : around.blows; let thick = 0; row[0] = 0; for (let j = 1; j <= M; j++) { const a = i * J + j; thick += Math.hypot(r[a] - r[a - 1], y[a] - y[a - 1]); row[j] = thick; }
      for (let j = 0; j <= M; j++) { const n = i * J + j, c = T[n]; let out = 0, more = 0; for (let b = 0; b < 2; b++) { const K = G.bands[b], w = 4 * K * 0.95 * 0.5 * (E2(K * row[j]) + F * E2(K * (thick - row[j]))) * size[n]; out += w * (glow[b](c) - glow[b](Tair)); more += w * glow[b].slope(c); } const d = warm.at(n), k = mass[n] * G.heat / dt; warm.L[d] += k + more; xt[n] = k * c - out + more * c; }
    }
    const face = (a, b, seen, by) => { const area = Math.PI * (r[a] + r[b]) * Math.hypot(r[b] - r[a], y[b] - y[a]) / 2; for (const n of [a, b]) { const Tair = Ta[(n / J) | 0], blow = by * Ba[(n / J) | 0], c = T[n], more = seen * glow[2].slope(c), d = warm.at(n); warm.L[d] += area * (more + blow); xt[n] += area * (more * c - seen * (glow[2](c) - glow[2](Tair)) + blow * Tair); if (stick[n]) { warm.L[d] += area * stick[n]; xt[n] += area * stickTo[n]; } } };
    for (const c of touching.values()) { const t = tools[c.k]; if (t.conduct) { stick[c.n] += t.conduct * (t.share ?? 1); stickTo[c.n] += t.conduct * (t.share ?? 1) * (t.celsius ?? 100); } }
    for (let i = 0; i < N; i++) { face(i * J, (i + 1) * J, 1, 1); face(i * J + M, (i + 1) * J + M, F, F); } for (let j = 0; j < M; j++) face(N * J + j, N * J + j + 1, end === 'free' ? 1 : 0, end === 'free' ? 1 : 0);
    warm.factor(); warm.solve(xt);

    // ---- everything moves
    for (let n = 0; n < NODES; n++) { u[n] = x0[2 * n]; v[n] = x0[2 * n + 1]; r[n] = Math.max(0, r[n] + u[n] * dt); y[n] += v[n] * dt; T[n] = xt[n]; om[n] = xw[n]; m.turn[n] += (om[n] - turning) * dt; }
    for (let j = 0; j <= M; j++) r[j] = 0;
    time += dt; stats.steps++; stats.fastest = Math.max(stats.fastest, rate); return rate;
  };

  let next = 1 / 240;
  const piece = {
    step(dt, now = {}) {
      refuse('createHotGlass: step', now, known); (now.holds ?? []).forEach(h => refuse('createHotGlass: a hold', h, ['where', 'u', 'v', 'turning', 'celsius', 'conduct', 'within'])); (now.tools ?? []).forEach(t => refuse('createHotGlass: a tool', t, ['side', 'gap', 'velocity', 'celsius', 'conduct', 'share'])); refuse('createHotGlass: breath', now.breath, ['flow', 'most']); refuse('createHotGlass: air', now.air, ['celsius', 'blows']);
      if (now.still) { if (now.tools?.length || now.breath || now.feed) throw new Error('createHotGlass: step: held still, it takes no tools, breath or feed'); const hot = Math.max(...m.T); if (G.viscosity(hot) < G.stiffest) throw new Error(`createHotGlass: step: at ${hot.toFixed(0)} C it is still too soft to be held still`); substep(dt, now); return piece; }
      let left = dt; while (left > 1e-9) { let h = Math.min(left, next); if (left - h < 0.25 * h) h = left; const rate = substep(h, now); if (rate < 0) { next = Math.max(h * strain / -rate / h * 0.8, 5e-5); next = Math.min(next, h / 2); continue; } left -= h; next = Math.min(next * 1.5, Math.max(strain / Math.max(rate, 1e-6), 5e-5), touching.size ? 1 / 60 : 1 / 12); }
      return piece;
    },
    // laid afresh now, not when it next falls due
    refresh() { refresh(); return piece; },
    cut({ end: at_, tip, ...rest_ }) {
      refuse('createHotGlass: cut', rest_); const at = reader(m), all = total();
      if (at_ !== undefined) { // broken across at s along the outer skin: the line there becomes the lip
        let x = N; while (x > 1 && m.s[(x - 1) * J] > at_) x--; const a = m.s[(x - 1) * J], b = m.s[x * J], c = Math.min(Math.max(x - 1 + (at_ - a) / Math.max(b - a, 1e-12), 4), N), whole = measure(Vn), o = way(at, m, [[0, 0, c, 0, 4 * N]]), i = way(at, m, [[0, M, c, M, 4 * N]]);
        end = 'free'; const got = relay(m, { outer: t => o.at(t * o.length), inner: t => i.at(t * i.length), end: t => [c, t * M] }); m = got.z; const now_ = measure(Vn); adopt(got, all * now_ / whole);
      }
      if (tip !== undefined) { // snipped straight across below: the axis starts higher, a flat face runs out from it to the old skin
        const whole = measure(Vn); let k = 0; while (k < N && m.y[k * J] < tip) k++; if (k < 1 || k > N - 8) throw new Error(`createHotGlass: cut: the tip does not reach y = ${tip}`);
        const x = k - (m.y[k * J] - tip) / Math.max(m.y[k * J] - m.y[(k - 1) * J], 1e-12); at.go(x, 0); const rad = at.get(m.r, true), flat = [], n = 24; for (let q = 0; q <= n; q++) { const [px, pe] = flat.at(-1) ?? [0.01, M * 0.05]; at.find(rad * q / n, tip, q ? px : 0, pe); flat.push(q ? [at.x, at.e] : [0, at.e]); } flat[n] = [x, 0];
        const skin_ = way(at, m, [[x, 0, N, 0, 4 * N]]), len = rad + skin_.length, inn = way(at, m, [[0, M, N, M, 4 * N]]), was = itself(m);
        const got = relay(m, { outer: t => { const l = t * len; if (l < rad) { const q = l / rad * n, i = Math.min(Math.floor(q), n - 1); return flat[i].map((c, z) => c + (flat[i + 1][z] - c) * (q - i)); } return skin_.at(l - rad); }, inner: t => inn.at(t * inn.length), ...(end === 'free' ? { end: was.end } : {}) }); m = got.z; const now_ = measure(Vn); adopt(got, all * now_ / whole);
      }
      return piece;
    },
    gather(thickness, hot) {
      // rows laid outside the old skin along its normals, at the pot's heat, their w going on below 0 as steeply as it ran just under it
      const K = 8, old = make(N, M + K), P = old.J, all = total(), was = measure(Vn);
      for (let i = 0; i <= N; i++) {
        const a = i * J, b = Math.max(0, i - 1) * J, c = Math.min(N, i + 1) * J, er = i ? m.r[c] - m.r[b] : 1, ey = i ? m.y[c] - m.y[b] : 0, l = Math.hypot(er, ey), nr = i ? ey / l : 0, ny = i ? -er / l : -1, d = Math.max(thickness({ s: m.s[a], y: m.y[a] }), 0), per = (m.w[a + 1] - m.w[a]) / Math.max(Math.hypot(m.r[a + 1] - m.r[a], m.y[a + 1] - m.y[a]), 1e-9);
        for (let j = 0; j <= M + K; j++) { const n = i * P + j, q = a + Math.max(0, j - K); for (const f of FIELDS) old[f][n] = m[f][q]; if (j < K) { const t = d * (1 - j / K); old.r[n] = Math.max(0, m.r[a] + nr * t); old.y[n] = m.y[a] + ny * t; old.w[n] = m.w[a] - per * t; old.T[n] = hot; } }
      }
      const at = reader(old), k = old.M, a = way(at, old, [[0, 0, N, 0, 4 * N]]), b = way(at, old, [[0, k, N, k, 4 * N]]); const got = relay(old, { outer: t => a.at(t * a.length), inner: t => b.at(t * b.length), ...(end === 'free' ? { end: t => [N, t * k] } : {}) }); m = got.z; const now_ = measure(Vn); adopt(got, all + now_ - was); return piece;
    },
    shape: () => ({ N, M, r: m.r, y: m.y, celsius: m.T, turn: m.turn, s: m.s, w: m.w, u: m.u, v: m.v, om: m.om }),
    // the piece as it is now, to go back to or to start another from (typed arrays and numbers: it can be cloned, sent or stored)
    save: () => ({ N, M, end, time, volumes: V0.slice(), ...Object.fromEntries(FIELDS.map(f => [f, m[f].slice()])) }),
    load(was) { if (was?.N !== N || was?.M !== M) throw new Error(`createHotGlass: load: a piece of ${N} by ${M} quads, not ${was?.N} by ${was?.M}`); m = make(N, M); for (const f of FIELDS) m[f].set(was[f]); V0.set(was.volumes); end = was.end; time = was.time; touching = new Map(); since = 0; next = 1 / 240; pressure = fastest = 0; return piece; },
    // read at a place on a skin: i (0 the tip, 1 the end), j (0 outer, 1 inner)
    at(i, j) { const a = reader(m).go(i * N, j * M); return { r: a.get(m.r, true), y: a.get(m.y), s: a.get(m.s), w: a.get(m.w), celsius: a.get(m.T), turn: a.get(m.turn), u: a.get(m.u, true), v: a.get(m.v) }; },
    get volume() { return measure(Vn); }, get cavity() { return cavity(); }, get pressure() { return pressure; }, get open() { return openNow; }, get time() { return time; }, get end() { return end; }, get fastest() { return fastest; }, stats,
    // for a wall held still or let go at its end, as a test wants it: 'held' or 'free'
    set end(v) { if (!['held', 'free'].includes(v)) throw new Error(`createHotGlass: the end is held or free, not '${v}'`); end = v; },
  };
  return piece;
}
