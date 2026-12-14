// Glaciers by the shallow-ice approximation (plain JavaScript: Node, pages and tests).
//
// Ice flow (Hutter 1983; Cuffey and Paterson 2010, ch. 8): ice of thickness H over a bed b, surface s = b + H, creeps by
// Glen's law (strain rate = A tau^n, n = 3) and slides over its bed (Weertman-type, as in Oerlemans 1997: u_b = f_s tau_b^n / H).
// Its flux is diffusion of the surface:
//   dH/dt = div(D grad s) + m(s),   D = Gd H^(n+2) |grad s|^(n-1) + Gs H^n |grad s|^(n-1),
//   Gd = 2 A (rho g)^n / (n + 2),   Gs = f_s (rho g)^n,
// with the mass balance m(s) = beta (s - ELA), capped at maxAcc above and -maxAbl below, and no melt where there is no ice.
// Solved semi-implicitly: D is taken from the step before and the diffusion of s is implicit, split by direction (a
// backward-Euler tridiagonal solve along every row, then every column, each over the whole step: monotone, no new extrema
// from the diffusion, first order in time, which is all a steady state needs). Diffusion is then stable at steps far beyond
// the explicit limit (an icefall's thin fast ice would need steps of minutes explicitly); the step
// is still kept to a multiple of the explicit one (`courant`) so the lagged D stays a fair guess. The scheme is in flux form,
// so ice is conserved to round-off: what the grid holds changes by the mass balance, less what leaves over the edges (cells
// on the edge are held ice-free) and what clipping negative thicknesses removes (both counted, and reported).
// Faces take the upstream thickness (the cell the surface falls from), which keeps a steep bed step's thin ice moving and
// never pulls ice up out of an empty cell.
//
// Surface velocity (SIA): u_s = -(Cd H^(n+1) + Cs H^(n-1)) |grad s|^(n-1) grad s, Cd = 2 A (rho g)^n / (n + 1) (the
// deformation part's surface value), Cs = f_s (rho g)^n (sliding, the same at the surface and the bed).
// Strain rates from the surface velocity (smoothed over `smooth` m: longitudinal stresses couple the ice over a few
// thicknesses, which the SIA leaves out), their principal values e1 >= e2 and e1's axis; the tensile deviatoric stress along
// it, sigma1 = 2 eta e1, eta = A^(-1/n) e_eff^((1 - n)/n) / 2 (e_eff with e_yy = -(e_xx + e_zz), incompressible).
// Crevasses open where sigma1 passes a threshold (about 100 to 150 kPa: Vaughan 1993), across sigma1's axis, to Nye's (1957)
// depth d = 2 sigma1 / (rho g), never deeper than the ice.
//
//   createGlacier({ nx, nz, dx, bed, H?, ela, beta, maxAcc, maxAbl, A, n, fs, balance? (m/yr per cell, overrides the ela
//     rule), courant, dtMax, shed: [deg0, deg1] (accumulation shed off beds steeper than these, as avalanches do) })
//   -> { H, bed, step(dt), run(years, { tol, minYears }), surface(), velocity(), strain(smooth), stats, budget }
//   strainField(...), crevasseLines(...), bergschrund(...): what the op makes from a solved glacier.
import { GEO_LIMITS, overLimit, workCounter } from '../geo/limits.js';

export const RHO = 917, GRAV = 9.81, SPY = 31556926;

export function createGlacier(o) {
  const { nx, nz, dx } = o, N = nx * nz, n = o.n ?? 3, A = o.A ?? 2.4e-24, fs = o.fs ?? 5.7e-20;
  const rg = RHO * GRAV;
  const Gd = 2 * A * rg ** n / (n + 2) * SPY, Gs = fs * rg ** n * SPY;
  const bed = Float64Array.from(o.bed), H = o.H ? Float64Array.from(o.H, v => Math.max(0, v)) : new Float64Array(N);
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) if (i === 0 || k === 0 || i === nx - 1 || k === nz - 1) H[k * nx + i] = 0;
  const ela = o.ela ?? 3000, beta = o.beta ?? 0.007, maxAcc = o.maxAcc ?? 2, maxAbl = o.maxAbl ?? 10;
  const courant = o.courant || 1e12, dtMax = o.dtMax ?? 0.5, cfl = o.cfl ?? 8;
  const balanceOverride = o.balance ? Float64Array.from(o.balance) : null;
  // accumulation shed by steep beds (snow avalanches off them): 1 below shed[0] deg, 0 above shed[1]
  const shedK = new Float64Array(N).fill(1);
  if (o.shed) {
    const [a0, a1] = o.shed.map(d => Math.tan(d * Math.PI / 180));
    for (let k = 1; k < nz - 1; k++) for (let i = 1; i < nx - 1; i++) {
      const c = k * nx + i, gx = (bed[c + 1] - bed[c - 1]) / (2 * dx), gz = (bed[c + nx] - bed[c - nx]) / (2 * dx), t = Math.hypot(gx, gz);
      shedK[c] = t <= a0 ? 1 : t >= a1 ? 0 : 1 - (t - a0) / (a1 - a0);
    }
  }
  const balanceAt = (c, s) => {
    let m = balanceOverride ? balanceOverride[c] : Math.max(-maxAbl, Math.min(maxAcc, beta * (s - ela)));
    if (m > 0) m *= shedK[c];
    return m;
  };
  // (the surface slope the flow law sees is capped: a cell-sized step at a margin or under an ice cliff is not a slope the
  // ice creeps down for kilometres; 1.2 is 50 deg)
  const G2MAX = (o.maxSlope ?? 1.2) ** 2;
  const s = new Float64Array(N), sStar = new Float64Array(N), Dx = new Float64Array(N), Dz = new Float64Array(N), mb = new Float64Array(N);
  const isEdge = c => { const i = c % nx, k = (c - (c % nx)) / nx; return i === 0 || k === 0 || i === nx - 1 || k === nz - 1; };
  const budget = { years: 0, steps: 0, balance: 0, outflow: 0, clipped: 0, volume0: 0 };
  for (let c = 0; c < N; c++) budget.volume0 += H[c] * dx * dx;
  // (the depth-mean speed the flow law may give is capped at maxSpeed: on a steep step the SIA, which leaves out the
  // longitudinal stresses that hold thin fast ice back, would run it at tens of km a year; real icefalls run at one or two)
  const uMax = o.maxSpeed ?? 1500;
  // Dx[c]: the face between cell c and c + 1 (x); Dz[c]: between c and c + nx (z); from the surface src (H = src - bed)
  const Dface = n === 3
    ? (Hf, g2) => { if (!(Hf > 0)) return 0; const H3 = Hf * Hf * Hf, D = (Gd * H3 * Hf * Hf + Gs * H3) * g2, lim = uMax * Hf / Math.sqrt(g2 > 1e-8 ? g2 : 1e-8); return D < lim ? D : lim; }
    : (Hf, g2) => { if (!(Hf > 0)) return 0; const D = (Gd * Hf ** (n + 2) + Gs * Hf ** n) * g2 ** ((n - 1) / 2); return Math.min(D, uMax * Hf / Math.sqrt(Math.max(g2, 1e-8))); };
  function diffusivity(src = null) {
    let dmax = 0;
    if (!src) { for (let c = 0; c < N; c++) s[c] = bed[c] + H[c]; src = s; }
    const h = c => Math.max(0, src[c] - bed[c]);
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
      const c = k * nx + i;
      if (i < nx - 1) {
        const sx = (src[c + 1] - src[c]) / dx, kp = Math.min(nz - 1, k + 1), km = Math.max(0, k - 1);
        const sz = (src[kp * nx + i] - src[km * nx + i] + src[kp * nx + i + 1] - src[km * nx + i + 1]) / (2 * (kp - km) * dx);
        const D = Dface(src[c] >= src[c + 1] ? h(c) : h(c + 1), Math.min(sx * sx + sz * sz, G2MAX));
        Dx[c] = D; if (D > dmax) dmax = D;
      } else Dx[c] = 0;
      if (k < nz - 1) {
        const sz = (src[c + nx] - src[c]) / dx, ip = Math.min(nx - 1, i + 1), im = Math.max(0, i - 1);
        const sx = (src[k * nx + ip] - src[k * nx + im] + src[(k + 1) * nx + ip] - src[(k + 1) * nx + im]) / (2 * (ip - im) * dx);
        const D = Dface(src[c] >= src[c + nx] ? h(c) : h(c + nx), Math.min(sx * sx + sz * sz, G2MAX));
        Dz[c] = D; if (D > dmax) dmax = D;
      } else Dz[c] = 0;
    }
    return dmax;
  }
  // a tridiagonal solve (Thomas) on scratch arrays
  const maxLen = Math.max(nx, nz), ta = new Float64Array(maxLen), tb = new Float64Array(maxLen), tc = new Float64Array(maxLen), td = new Float64Array(maxLen), tx = new Float64Array(maxLen);
  function thomas(m) {
    for (let j = 1; j < m; j++) { const w = ta[j] / tb[j - 1]; tb[j] -= w * tc[j - 1]; td[j] -= w * td[j - 1]; }
    tx[m - 1] = td[m - 1] / tb[m - 1];
    for (let j = m - 2; j >= 0; j--) tx[j] = (td[j] - tc[j] * tx[j + 1]) / tb[j];
  }
  // the flux out of the grid over a half step: through every face between an inner cell and an edge cell
  const lx = (src, c) => { const i = c % nx; return ((i < nx - 1 ? Dx[c] * (src[c + 1] - src[c]) : 0) - (i > 0 ? Dx[c - 1] * (src[c] - src[c - 1]) : 0)) / (dx * dx); };
  const lz = (src, c) => { const k = (c - (c % nx)) / nx; return ((k < nz - 1 ? Dz[c] * (src[c + nx] - src[c]) : 0) - (k > 0 ? Dz[c - nx] * (src[c] - src[c - nx]) : 0)) / (dx * dx); };
  function edgeFlux(src, dir) {
    // volume per year leaving the inner cells for the edge cells along x (dir 0) or z (dir 1) faces
    let q = 0;
    if (dir === 0) for (let k = 1; k < nz - 1; k++) { const a = k * nx, b = k * nx + nx - 1; q += Dx[a] * (src[a + 1] - src[a]) / dx * dx; q += Dx[b - 1] * (src[b - 1] - src[b]) / dx * dx; }
    else for (let i = 1; i < nx - 1; i++) { const a = i, b = (nz - 1) * nx + i; q += Dz[a] * (src[a + nx] - src[a]) / dx * dx; q += Dz[b - nx] * (src[b - nx] - src[b]) / dx * dx; }
    return q;
  }
  const sOld = new Float64Array(N), sIt = new Float64Array(N), clipMap = new Float64Array(N);
  const picard = o.picard ?? 2;
  function step(dt) {
    diffusivity();
    sOld.set(s);
    // (melt takes no more than the ice there is)
    for (let c = 0; c < N; c++) mb[c] = isEdge(c) ? 0 : Math.max(-H[c] / dt, balanceAt(c, s[c]));
    const r = dt / (dx * dx);
    let out = 0;
    // Picard: the diffusivity again from the new surface, and the step solved again from the old one (implicit in D too)
    for (let it = 0; it < picard; it++) {
      if (it > 0) { for (let c = 0; c < N; c++) sIt[c] = 0.5 * (s[c] + sOld[c]); diffusivity(sIt); }
      // sweep 1: along x, fully implicit over the whole step, with the mass balance
      for (let k = 0; k < nz; k++) {
        for (let i = 0; i < nx; i++) {
          const c = k * nx + i;
          if (i === 0 || i === nx - 1 || k === 0 || k === nz - 1) { ta[i] = 0; tb[i] = 1; tc[i] = 0; td[i] = bed[c]; continue; }
          const a = Dx[c - 1] * r, e = Dx[c] * r;
          ta[i] = -a; tc[i] = -e; tb[i] = 1 + a + e; td[i] = sOld[c] + dt * mb[c];
        }
        thomas(nx); for (let i = 0; i < nx; i++) sStar[k * nx + i] = tx[i];
      }
      out = edgeFlux(sStar, 0) * dt;
      // sweep 2: along z, fully implicit
      for (let i = 0; i < nx; i++) {
        for (let k = 0; k < nz; k++) {
          const c = k * nx + i;
          if (i === 0 || i === nx - 1 || k === 0 || k === nz - 1) { ta[k] = 0; tb[k] = 1; tc[k] = 0; td[k] = bed[c]; continue; }
          const a = Dz[c - nx] * r, e = Dz[c] * r;
          ta[k] = -a; tc[k] = -e; tb[k] = 1 + a + e; td[k] = sStar[c];
        }
        thomas(nz); for (let k = 0; k < nz; k++) s[k * nx + i] = tx[k];
      }
      out += edgeFlux(s, 1) * dt;
    }
    // (edgeFlux counts what flows from inner cells into the edge, as a volume per year times the time)
    // A long implicit step can drain a cell of thin fast ice below its bed (the flux is advective there, and the step is
    // longer than the ice takes to cross a cell). Its deficit is taken back from the neighbours it flowed into (the lower
    // ones, in proportion to the ice they hold), a few passes: ice is conserved; what cannot be taken back is clipped
    // (added) and counted.
    let bal = 0, clip = 0;
    for (let c = 0; c < N; c++) bal += mb[c] * dt * dx * dx;
    for (let pass = 0; pass < 4; pass++) {
      let any = false;
      for (let k = 1; k < nz - 1; k++) for (let i = 1; i < nx - 1; i++) {
        const c = k * nx + i, d = bed[c] - s[c]; if (d <= 0) continue;
        any = true; let have = 0;
        for (const q of [c + 1, c - 1, c + nx, c - nx]) if (s[q] < sOld[c] && s[q] > bed[q]) have += s[q] - bed[q];
        if (have <= 0) continue;
        const f = Math.min(1, d / have);
        for (const q of [c + 1, c - 1, c + nx, c - nx]) if (s[q] < sOld[c] && s[q] > bed[q]) s[q] -= (s[q] - bed[q]) * f;
        s[c] += Math.min(d, have);
      }
      if (!any) break;
    }
    for (let c = 0; c < N; c++) {
      const hn = s[c] - bed[c];
      if (hn < 0) { if (!isEdge(c)) { clip -= hn * dx * dx; clipMap[c] -= hn; } H[c] = 0; } else H[c] = isEdge(c) ? 0 : hn;
    }
    budget.balance += bal; budget.outflow += out; budget.clipped += clip; budget.years += dt; budget.steps++;
  }
  function volume() { let v = 0; for (let c = 0; c < N; c++) v += H[c]; return v * dx * dx; }
  // run until steady (the volume changing by less than tol of the accumulation a year) or for `years`
  function run(years, { tol = 0, minYears = 0, onStep = null } = {}) {
    let t = 0, last = volume(), lastT = 0, rate = Infinity;
    while (t < years) {
      // (the step: at most dtMax, and no longer than the fastest ice takes to cross cfl cells: longer steps overdrain thin
      // fast ice on steep walls, and taking it back is only good for a few cells)
      const dmax = diffusivity(), dt = Math.min(dtMax, years - t, cfl * dx / uMax, dmax > 0 ? courant * dx * dx / (4 * dmax) : dtMax);
      step(dt); t += dt; onStep?.(t);
      if (tol > 0 && t - lastT >= 20) {
        const v = volume(); let acc = 0; for (let c = 0; c < N; c++) if (mb[c] > 0) acc += mb[c] * dx * dx;
        rate = Math.abs(v - last) / (t - lastT) / Math.max(acc, 1); last = v; lastT = t;
        if (t >= minYears && rate < tol) break;
      }
    }
    return { years: t, steady: rate };
  }
  // surface velocity (m/yr) and its sliding part, cell-centred
  function velocity() {
    for (let c = 0; c < N; c++) s[c] = bed[c] + H[c];
    const ux = new Float64Array(N), uz = new Float64Array(N), ub = new Float64Array(N);
    const Cd = 2 * A * rg ** n / (n + 1) * SPY, Cs = Gs;
    for (let k = 1; k < nz - 1; k++) for (let i = 1; i < nx - 1; i++) {
      const c = k * nx + i, h = H[c]; if (h <= 0) continue;
      // (one-sided where a neighbour has no ice: the surface's slope across the margin is not the ice's)
      const one = (p, m) => (H[c + p] > 0 && H[c - m] > 0 ? (s[c + p] - s[c - m]) / 2 : H[c + p] > 0 ? s[c + p] - s[c] : H[c - m] > 0 ? s[c] - s[c - m] : 0) / dx;
      let gx = one(1, 1), gz = one(nx, nx), g = Math.hypot(gx, gz);
      const gm = Math.sqrt(G2MAX); if (g > gm) { gx *= gm / g; gz *= gm / g; g = gm; }
      const gn = g ** (n - 1);
      const kd = Cd * h ** (n + 1) * gn, ks = Cs * h ** (n - 1) * gn;
      // (capped as the flux is: the surface speed at most 1.25 maxSpeed, the sliding share kept)
      let K = kd + ks; const cap = 1.25 * uMax / Math.max(g, 1e-8); const f2 = K > cap ? cap / K : 1;
      ux[c] = -K * f2 * gx; uz[c] = -K * f2 * gz; ub[c] = ks * f2 * g;
    }
    return { ux, uz, ub };
  }
  return {
    nx, nz, dx, N, H, bed, budget, step, run, clipMap, volume, velocity, balanceAt,
    surface: () => Float64Array.from(bed, (b, c) => b + H[c]),
    massBalance: () => { const s2 = Float64Array.from(bed, (b, c) => b + H[c]); return Float64Array.from(s2, (v, c) => (H[c] > 0 ? balanceAt(c, v) : Math.max(0, balanceAt(c, v)))); },
    params: { n, A, fs, ela, beta, maxAcc, maxAbl, Gd, Gs },
  };
}

// a separable box blur (two passes approximate a Gaussian) of a field, over cells where mask is set
function blur(a, nx, nz, r, mask) {
  if (r < 1) return a;
  const tmp = new Float64Array(a.length), out = Float64Array.from(a);
  for (let pass = 0; pass < 2; pass++) {
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) { let s = 0, w = 0; for (let j = -r; j <= r; j++) { const ii = i + j; if (ii < 0 || ii >= nx) continue; const c = k * nx + ii; if (mask && !mask[c]) continue; s += out[c]; w++; } tmp[k * nx + i] = w ? s / w : 0; }
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) { let s = 0, w = 0; for (let j = -r; j <= r; j++) { const kk = k + j; if (kk < 0 || kk >= nz) continue; const c = kk * nx + i; if (mask && !mask[c]) continue; s += tmp[c]; w++; } out[k * nx + i] = w ? s / w : 0; }
  }
  return out;
}

// Strain rates (1/yr) of a surface velocity field, smoothed over `smooth` m, their principal values, e1's axis, and the
// tensile deviatoric stress along it (Pa) and Nye's crevasse depth (m).
export function strainField({ nx, nz, dx, H, ux, uz, A = 2.4e-24, n = 3, smooth = 40, minIce = 2 }) {
  const N = nx * nz, mask = new Uint8Array(N); for (let c = 0; c < N; c++) mask[c] = H[c] > minIce ? 1 : 0;
  const r = Math.max(0, Math.round(smooth / dx / 2));
  const u = blur(ux, nx, nz, r, mask), w = blur(uz, nx, nz, r, mask);
  const exx = new Float64Array(N), ezz = new Float64Array(N), exz = new Float64Array(N), e1 = new Float64Array(N), e2 = new Float64Array(N), angle = new Float64Array(N), sigma1 = new Float64Array(N), depth = new Float64Array(N);
  const d = (a, c, o1, o2) => (mask[c + o1] && mask[c - o2] ? (a[c + o1] - a[c - o2]) / (2 * dx) : mask[c + o1] ? (a[c + o1] - a[c]) / dx : mask[c - o2] ? (a[c] - a[c - o2]) / dx : 0);
  for (let k = 1; k < nz - 1; k++) for (let i = 1; i < nx - 1; i++) {
    const c = k * nx + i; if (!mask[c]) continue;
    const a = d(u, c, 1, 1), b = d(w, c, nx, nx), sh = 0.5 * (d(u, c, nx, nx) + d(w, c, 1, 1));
    exx[c] = a; ezz[c] = b; exz[c] = sh;
    const m = (a + b) / 2, q = Math.hypot((a - b) / 2, sh);
    e1[c] = m + q; e2[c] = m - q; angle[c] = 0.5 * Math.atan2(2 * sh, a - b);
    // effective strain rate (second invariant, e_yy = -(e_xx + e_zz)), per second for Glen's law
    const ee = Math.sqrt(0.5 * (a * a + b * b + (a + b) ** 2) + sh * sh) / SPY;
    const eta = ee > 1e-20 ? 0.5 * A ** (-1 / n) * ee ** ((1 - n) / n) : 0;
    sigma1[c] = 2 * eta * (e1[c] / SPY);
    depth[c] = Math.min(H[c], Math.max(0, 2 * sigma1[c] / (RHO * GRAV)));
  }
  return { exx, ezz, exz, e1, e2, angle, sigma1, depth, mask };
}

// a deterministic generator
export function rng(seed) { let t = (seed >>> 0) + 0x6d2b79f5; return () => { t = (t + 0x6d2b79f5) >>> 0; let r = Math.imul(t ^ (t >>> 15), 1 | t); r ^= r + Math.imul(r ^ (r >>> 7), 61 | r); return ((r ^ (r >>> 14)) >>> 0) / 4294967296; }; }

// Crevasses as lines: traced across sigma1's axis from seeds (strongest first, jittered, `spacing` apart), as far as the
// stress stays past the threshold and the ice is thick enough, never within half a spacing of another; each point's width
// (the opening: from nothing at the threshold to maxWidth at twice it) and depth (Nye's) taper toward the ends.
// Kinds: 'icefall' where the bed is steeper than icefallSlope, 'marginal' within marginBand of the ice's edge and oblique to
// the flow, 'splaying' along the flow, 'transverse' across it.
// With limits (a node's: the op's), the lines' points are held to them as they are traced, and to GEO_LIMITS.builder (they
// grow in plain arrays): no line traces more than twice the points a node may have (it keeps every second), and the lines
// kept no more than it may have in all; and the cells looked at round each seed and traced point for the spacing are held
// to the node's work (WORK_LIMITS.crevasses: a spacing far wider than minSpacing looks at its square). A page or a test
// passes none.
export function crevasseLines(g, F, { threshold = 120e3, spacing = 0, minSpacing = 14, maxSpacing = 60, maxWidth = 4, minWidth = 0.25, minLength = 12, maxLength = 400, minIce = 8, seed = 1, icefallSlope = 22, marginBand = 70, origin = [0, 0], step = 0 } = {}, limits = null) {
  const { nx, nz, dx } = g, N = nx * nz, H = g.H, bed = g.bed, [ox, oz] = origin, rand = rng(seed * 9973 + 7);
  const maxP = limits ? Math.min(limits.points ?? GEO_LIMITS.points, GEO_LIMITS.builder) : Infinity;
  let held = 0;
  const tooMany = (n, what) => overLimit(`glacier's crevasse lines would make more than the ${maxP} points a node may have (GEO_LIMITS.points, and GEO_LIMITS.builder: they are traced in plain arrays): ${n} in ${what}`, 'A higher threshold, a larger step or spacing, or a shorter maxLength.');
  const S = Float64Array.from(bed, (b, c) => b + H[c]), h = step || dx * 0.5;
  // distance to the ice's edge (cells, 8-neighbour chamfer)
  const edge = new Float64Array(N).fill(1e9);
  for (let c = 0; c < N; c++) if (H[c] < 1) edge[c] = 0;
  for (let pass = 0; pass < 2; pass++) {
    const order = pass === 0 ? [0, 1] : [N - 1, -1];
    for (let c = order[0]; pass === 0 ? c < N : c >= 0; c += order[1]) {
      const i = c % nx, k = (c - i) / nx;
      for (const [a, b, w] of pass === 0 ? [[-1, 0, 1], [0, -1, 1], [-1, -1, 1.414], [1, -1, 1.414]] : [[1, 0, 1], [0, 1, 1], [1, 1, 1.414], [-1, 1, 1.414]]) {
        const ii = i + a, kk = k + b; if (ii < 0 || kk < 0 || ii >= nx || kk >= nz) continue; const v = edge[kk * nx + ii] + w; if (v < edge[c]) edge[c] = v;
      }
    }
  }
  const bil = (a, x, z) => { let fx = x / dx - 0.5, fz = z / dx - 0.5; fx = Math.max(0, Math.min(nx - 1.0001, fx)); fz = Math.max(0, Math.min(nz - 1.0001, fz)); const i = Math.floor(fx), k = Math.floor(fz), u = fx - i, v = fz - k, c = k * nx + i; return (a[c] * (1 - u) + a[c + 1] * u) * (1 - v) + (a[c + nx] * (1 - u) + a[c + nx + 1] * u) * v; };
  const near = (a, x, z) => { const i = Math.max(0, Math.min(nx - 1, Math.floor(x / dx))), k = Math.max(0, Math.min(nz - 1, Math.floor(z / dx))); return a[k * nx + i]; };
  // e1's axis is an axis: average it as a doubled angle
  const c2 = Float64Array.from(F.angle, t => Math.cos(2 * t)), s2 = Float64Array.from(F.angle, t => Math.sin(2 * t));
  const axisAt = (x, z) => 0.5 * Math.atan2(bil(s2, x, z), bil(c2, x, z));
  const slopeAt = (x, z) => { const e = dx; return Math.atan(Math.hypot(bil(bed, x + e, z) - bil(bed, x - e, z), bil(bed, x, z + e) - bil(bed, x, z - e)) / (2 * e)) * 180 / Math.PI; };
  const spacingAt = d => spacing || Math.max(minSpacing, Math.min(maxSpacing, 1.6 * d));
  // seeds: every crevassed cell, jittered, strongest first
  const seeds = [];
  for (let c = 0; c < N; c++) if (F.sigma1[c] > threshold && H[c] > minIce) seeds.push([(c % nx + rand()) * dx, (Math.floor(c / nx) + rand()) * dx, F.sigma1[c]]);
  seeds.sort((a, b) => b[2] - a[2]);
  // occupancy: points of the lines so far, hashed by a cell of minSpacing / 2
  const cell = minSpacing / 2, occ = new Map(), key = (x, z) => Math.floor(x / cell) * 1000003 + Math.floor(z / cell);
  const looks = limits ? workCounter(limits, 'crevasses', { where: "glacier's crevasse lines", product: 'cells looked at for their spacing', ask: 'A minSpacing nearer spacing and maxSpacing, or a higher threshold' }) : null;
  const clear = (x, z, r, own) => {
    const R = Math.ceil(r / cell);
    looks?.add((2 * R + 1) ** 2);
    for (let a = -R; a <= R; a++) for (let b = -R; b <= R; b++) { const l = occ.get(key(x + a * cell, z + b * cell)); if (!l) continue; for (const p of l) if (p[2] !== own && Math.hypot(p[0] - x, p[1] - z) < r) return false; }
    return true;
  };
  const mark = (x, z, id) => { const kk = key(x, z); if (!occ.has(kk)) occ.set(kk, []); occ.get(kk).push([x, z, id]); };
  const lines = [];
  for (const [sx, sz] of seeds) {
    const id = lines.length, d0 = bil(F.depth, sx, sz);
    // (the seed's own place, between cell centres, must be past the threshold too)
    if (bil(F.sigma1, sx, sz) < threshold || !clear(sx, sz, spacingAt(d0), -1)) continue;
    let traced = 1;
    const half = dir => {
      const pts = []; let x = sx, z = sz, tx = 0, tz = 0, L = 0;
      const a0 = axisAt(x, z); tx = -Math.sin(a0) * dir; tz = Math.cos(a0) * dir;
      while (L < maxLength / 2) {
        const a = axisAt(x, z); let vx = -Math.sin(a), vz = Math.cos(a);
        if (vx * tx + vz * tz < 0) { vx = -vx; vz = -vz; }
        const nx2 = x + vx * h, nz2 = z + vz * h;
        if (nx2 < dx || nz2 < dx || nx2 > (nx - 1) * dx || nz2 > (nz - 1) * dx) break;
        if (bil(F.sigma1, nx2, nz2) < threshold || bil(H, nx2, nz2) < minIce) break;
        if (!clear(nx2, nz2, spacingAt(bil(F.depth, nx2, nz2)) * 0.5, id)) break;
        x = nx2; z = nz2; tx = vx; tz = vz; L += h;
        if (++traced > 2 * maxP + 2) tooMany(traced, 'one line as it is traced');
        pts.push([x, z]);
      }
      return pts;
    };
    const fwd = half(1), back = half(-1);
    const pts = [...back.reverse(), [sx, sz], ...fwd];
    let len = 0; for (let j = 1; j < pts.length; j++) len += Math.hypot(pts[j][0] - pts[j - 1][0], pts[j][1] - pts[j - 1][1]);
    if (len < minLength) continue;
    // resample to about two points a cell's width... keep every second traced point
    const keep = pts.filter((_, j) => j % 2 === 0 || j === pts.length - 1);
    if ((held += keep.length) > maxP) tooMany(held, 'the lines kept so far');
    let acc = 0; const out = [];
    keep.forEach((p, j) => {
      if (j) acc += Math.hypot(p[0] - keep[j - 1][0], p[1] - keep[j - 1][1]);
      const u = acc / len, taper = Math.sqrt(Math.max(0, Math.sin(Math.PI * Math.min(1, Math.max(0, u))))), sg = bil(F.sigma1, p[0], p[1]);
      const open = Math.max(0, Math.min(1, (sg - threshold) / threshold));
      out.push({ x: p[0] + ox, z: p[1] + oz, y: bil(S, p[0], p[1]), width: Math.max(minWidth, maxWidth * (0.15 + 0.85 * open)) * taper, depth: Math.max(0, Math.min(bil(H, p[0], p[1]), 2 * sg / (RHO * GRAV))) * taper ** 0.5, sigma1: sg });
    });
    for (const p of keep) mark(p[0], p[1], id);
    // the kind, from the middle of the line
    const m = keep[Math.floor(keep.length / 2)], vx = bil(g.vel.ux, m[0], m[1]), vz = bil(g.vel.uz, m[0], m[1]), sp = Math.hypot(vx, vz) || 1;
    const a = keep[0], b = keep[keep.length - 1], tl = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, cosF = Math.abs(((b[0] - a[0]) * vx + (b[1] - a[1]) * vz) / tl / sp);
    const kind = slopeAt(m[0], m[1]) > icefallSlope ? 'icefall' : near(edge, m[0], m[1]) * dx < marginBand && cosF > 0.3 && cosF < 0.92 ? 'marginal' : cosF > 0.7 ? 'splaying' : 'transverse';
    lines.push({ id, kind, points: out, length: len });
  }
  return lines;
}

// The bergschrund: where the moving ice of the accumulation zone pulls away from the ice and snow frozen to the steep rock
// above it. Traced as the contour of ice thickness `thickness` m in the accumulation zone where the bed above it steepens
// past `steep` deg; a gap `width` m wide at most (narrowing at the ends), down to Nye's depth or the ice, the upper lip
// standing `lip` m above the lower. Plugs: the narrowest places, a candidate every `plugEvery` m (avalanche cones fill them).
export function bergschrund(g, { ela, thickness = 25, steep = 30, width = 4, depth = 30, lip = 4, minLength = 60, plugEvery = 140, origin = [0, 0], seed = 1 } = {}) {
  const { nx, nz, dx } = g, H = g.H, bed = g.bed, [ox, oz] = origin, rand = rng(seed * 31 + 5);
  const S = Float64Array.from(bed, (b, c) => b + H[c]);
  const tanS = Math.tan(steep * Math.PI / 180);
  // where the line may lie: accumulation zone, with steep bed within three cells uphill
  const ok = new Uint8Array(nx * nz);
  for (let k = 3; k < nz - 3; k++) for (let i = 3; i < nx - 3; i++) {
    const c = k * nx + i; if (S[c] < ela) continue;
    let steepUp = false;
    for (let a = -3; a <= 3 && !steepUp; a++) for (let b = -3; b <= 3; b++) {
      const q = (k + b) * nx + i + a; if (S[q] <= S[c]) continue;
      const gx = (bed[q + 1] - bed[q - 1]) / (2 * dx), gz = (bed[q + nx] - bed[q - nx]) / (2 * dx);
      if (Math.hypot(gx, gz) > tanS) { steepUp = true; break; }
    }
    ok[c] = steepUp ? 1 : 0;
  }
  // marching squares on H - thickness over the allowed cells: segments, chained into lines
  const segs = [], lerp = (a, b) => (thickness - a) / (b - a);
  for (let k = 0; k < nz - 1; k++) for (let i = 0; i < nx - 1; i++) {
    const c = k * nx + i; if (!(ok[c] || ok[c + 1] || ok[c + nx] || ok[c + nx + 1])) continue;
    const v = [H[c], H[c + 1], H[c + nx + 1], H[c + nx]], P = [[i, k], [i + 1, k], [i + 1, k + 1], [i, k + 1]];
    const cross = [];
    for (let e = 0; e < 4; e++) { const a = v[e], b = v[(e + 1) % 4]; if ((a < thickness) !== (b < thickness)) { const t = lerp(a, b), p = P[e], q = P[(e + 1) % 4]; cross.push([(p[0] + (q[0] - p[0]) * t + 0.5) * dx, (p[1] + (q[1] - p[1]) * t + 0.5) * dx]); } }
    if (cross.length === 2) segs.push(cross);
    else if (cross.length === 4) { segs.push([cross[0], cross[1]]); segs.push([cross[2], cross[3]]); }
  }
  const kp = p => `${Math.round(p[0] * 100)},${Math.round(p[1] * 100)}`, ends = new Map();
  segs.forEach((s, j) => { for (const e of [0, 1]) { const kk = kp(s[e]); if (!ends.has(kk)) ends.set(kk, []); ends.get(kk).push([j, e]); } });
  const used = new Uint8Array(segs.length), lines = [];
  for (let j = 0; j < segs.length; j++) {
    if (used[j]) continue; used[j] = 1;
    let line = [segs[j][0], segs[j][1]];
    for (const dir of [1, 0]) {
      for (;;) {
        const tip = dir ? line[line.length - 1] : line[0], nb = (ends.get(kp(tip)) ?? []).find(([q]) => !used[q]); if (!nb) break;
        used[nb[0]] = 1; const nxt = segs[nb[0]][1 - nb[1]]; if (dir) line.push(nxt); else line.unshift(nxt);
      }
    }
    let len = 0; for (let q = 1; q < line.length; q++) len += Math.hypot(line[q][0] - line[q - 1][0], line[q][1] - line[q - 1][1]);
    if (len >= minLength) lines.push({ line, len });
  }
  lines.sort((a, b) => b.len - a.len);
  const bil = (a, x, z) => { let fx = x / dx - 0.5, fz = z / dx - 0.5; fx = Math.max(0, Math.min(nx - 1.0001, fx)); fz = Math.max(0, Math.min(nz - 1.0001, fz)); const i = Math.floor(fx), k = Math.floor(fz), u = fx - i, v = fz - k, c = k * nx + i; return (a[c] * (1 - u) + a[c + 1] * u) * (1 - v) + (a[c + nx] * (1 - u) + a[c + nx + 1] * u) * v; };
  return lines.map(({ line, len }, id) => {
    let acc = 0; const pts = [];
    const thin = line.filter((_, q) => q % 2 === 0 || q === line.length - 1);
    thin.forEach((p, q) => {
      if (q) acc += Math.hypot(p[0] - thin[q - 1][0], p[1] - thin[q - 1][1]);
      const u = acc / len, taper = Math.sqrt(Math.sin(Math.PI * Math.max(0.02, Math.min(0.98, u)))), wob = 0.75 + 0.5 * rand();
      pts.push({ x: p[0] + ox, z: p[1] + oz, y: bil(S, p[0], p[1]), width: width * taper * wob, depth: Math.min(depth, bil(H, p[0], p[1]) + 4) * taper ** 0.5, lipUp: lip * (0.6 + 0.8 * rand()) * taper, lipDown: 0 });
    });
    // plugs: the narrowest point of every plugEvery metres
    const plugs = []; let from = 0, acc2 = 0, best = null;
    pts.forEach((p, q) => { if (q) acc2 += Math.hypot(p.x - pts[q - 1].x, p.z - pts[q - 1].z); if (!best || p.width < best.width) best = p; if (acc2 - from >= plugEvery || q === pts.length - 1) { if (best) plugs.push({ at: [best.x, best.y, best.z], width: best.width }); from = acc2; best = null; } });
    return { id, kind: 'bergschrund', points: pts, length: len, plugs };
  });
}
