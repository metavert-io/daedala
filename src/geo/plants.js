// Leaves, flowers, needles and fern fronds, and the twigs that carry them, modelled as real geometry: outlines from formulas,
// veins in the mesh (as relief and lighter shading), bent and tilted in 3D, laid out by rules with seeded randomness. Every
// piece is a grid of quads with five values per point: shade (the shading detail a page multiplies the leaf colour by: about
// 0.72 on a flat blade, lighter on veins), leafid (one value per leaf, flower or needle bundle), wood (0 leaf, 0.5 petal, 1
// wood), tau (how thick one layer of it is: 1 a thin blade, more on veins and stalks) and tube (1 on closed tubes, which a
// line of sight crosses twice).
//
// Built in centimetres, in the plane of a picture: x to the right, y up, z toward the viewer (bake's 'front' view). A spray's
// stem starts at the bottom-centre of its cell; cells keep a 3% margin clear. The ops (leaf, twig) scale to metres.
//
// The presets are plants of a Japanese garden, drawn with Daedala's seeded randomness: Japanese maple, Yoshino cherry in
// flower and in leaf, Japanese black pine, Phyllostachys bamboo, satsuki azalea and its flowers, Japanese cedar, Japanese
// painted fern.
import { rng as mulberry, hash01 } from '../rand.js';
import { GEO_LIMITS, overLimit, loopGuard } from './limits.js';

const PI = Math.PI, PHI = 0.6180339887498949;
export const MARGIN = 0.03;     // empty border inside every cell, as a share of the cell
export const STEM = 0.012;      // where a spray's stem starts, up from the bottom of its cell (pages map a card's foot here)
const rad = d => d * PI / 180;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const lin = (a, b, n) => Array.from({ length: n }, (_, i) => (n === 1 ? a : a + (b - a) * i / (n - 1)));
// vectors [x, y, z]
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const madd = (a, b, k) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = a => Math.hypot(a[0], a[1], a[2]);
const unit = a => { const l = len(a); return l > 1e-12 ? mul(a, 1 / l) : a.slice(); };
/** Unit vector: th clockwise from 'up the picture' (+y), el toward the viewer (+z). */
export const heading = (th, el = 0) => [Math.sin(th) * Math.cos(el), Math.cos(th) * Math.cos(el), Math.sin(el)];
// 3 x 3 matrices, rows
const mv = (M, v) => [M[0][0] * v[0] + M[0][1] * v[1] + M[0][2] * v[2], M[1][0] * v[0] + M[1][1] * v[1] + M[1][2] * v[2], M[2][0] * v[0] + M[2][1] * v[1] + M[2][2] * v[2]];
const mm = (A, B) => A.map(r => [0, 1, 2].map(j => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));
const cols = (a, b, c) => [[a[0], b[0], c[0]], [a[1], b[1], c[1]], [a[2], b[2], c[2]]];
export function rotAxis(axis, ang) {
  const [x, y, z] = unit(axis), c = Math.cos(ang), s = Math.sin(ang), C = 1 - c;
  return [[c + x * x * C, x * y * C - z * s, x * z * C + y * s], [y * x * C + z * s, c + y * y * C, y * z * C - x * s], [z * x * C - y * s, z * y * C + x * s, c + z * z * C]];
}
/** Leaf frame -> picture: local +y turned to heading th in the picture's plane, then tipped by tilt about an in-plane axis. */
const leafMatrix = (th, tilt = 0, taz = 0) => { const c = Math.cos(th), s = Math.sin(th); return mm(rotAxis([Math.cos(taz), Math.sin(taz), 0], tilt), [[c, s, 0], [-s, c, 0], [0, 0, 1]]); };
/** The frame of a flower facing along axis (columns: its x, y, and the way it faces), turned by spin about that axis. */
const flowerFrame = (axis, spin = 0) => {
  const a = unit(axis), ref = Math.abs(a[1]) < 0.95 ? [0, 1, 0] : [0, 0, -1], ex = unit(cross(ref, a)), ey = cross(a, ex), c = Math.cos(spin), s = Math.sin(spin);
  return cols(madd(mul(ex, c), ey, s), madd(mul(ey, c), ex, -s), a);
};
const bezier = (p0, p1, p2, p3, s) => s.map(t => [0, 1, 2].map(k => (1 - t) ** 3 * p0[k] + 3 * t * (1 - t) ** 2 * p1[k] + 3 * t * t * (1 - t) * p2[k] + t ** 3 * p3[k]));
const quadBez = (p0, pc, p1, s) => s.map(t => [0, 1, 2].map(k => (1 - t) ** 2 * p0[k] + 2 * t * (1 - t) * pc[k] + t * t * p1[k]));

/** Seeded randomness for the builders: uniform, normal, integers, choices. */
export class Rnd {
  constructor(...seeds) { this.r = mulberry(Math.floor(hash01(...seeds.map(s => Math.round(s))) * 4294967296)); }
  random() { return this.r(); }
  uniform(a = 0, b = 1) { return a + (b - a) * this.r(); }
  uniforms(a, b, n) { return Array.from({ length: n }, () => this.uniform(a, b)); }
  normal(mu = 0, sd = 1) { const u = 1 - this.r(), v = this.r(); return mu + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * PI * v); }
  integers(lo, hi) { return lo + Math.floor(this.r() * (hi - lo)); }
  choice(arr) { return arr[Math.floor(this.r() * arr.length)]; }
  choiceP(p) { let u = this.r(); for (let i = 0; i < p.length; i++) { u -= p[i]; if (u < 0) return i; } return p.length - 1; }
}
/** Leaf ids spread evenly over 0..1 (golden-ratio sequence), one per leaf or needle bundle. */
class Ids { constructor(off) { this.k = 0; this.off = off; } next() { this.k++; return (this.off + this.k * PHI) % 1; } }

// ------------------------------------------------------------------ the geometry accumulator
const CH = { shade: 0.72, leafid: 0, wood: 0, tau: 1, tube: 0, vein: 0 };
export class Shape {
  constructor() { this.co = []; this.q = []; this.at = { shade: [], leafid: [], wood: [], tau: [], tube: [], vein: [] }; }
  get n() { return this.co.length / 3; }
  /** Points (array of [x, y, z]), quads (indices into those points), values per point (numbers or arrays). */
  add(pts, quads, at = {}) {
    const base = this.n;
    // (checked as it grows: a cell never holds more than GEO_LIMITS.builder points or GEO_LIMITS.prims quads)
    if (base + pts.length > GEO_LIMITS.builder) overLimit(`a twig cell: more than GEO_LIMITS.builder (${GEO_LIMITS.builder}) points`, 'Lower rich, or the counts and lengths in shape.');
    if (this.q.length / 4 + quads.length > GEO_LIMITS.prims) overLimit(`a twig cell: more than GEO_LIMITS.prims (${GEO_LIMITS.prims}) quads`, 'Lower rich, or the counts and lengths in shape.');
    for (const p of pts) this.co.push(p[0], p[1], p[2]);
    for (const q of quads) this.q.push(q[0] + base, q[1] + base, q[2] + base, q[3] + base);
    for (const k in CH) { const v = at[k] ?? CH[k], a = this.at[k]; if (typeof v === 'number') for (let i = 0; i < pts.length; i++) a.push(v); else for (let i = 0; i < pts.length; i++) a.push(v[i]); }
  }
  /** P: rows of points (all rows the same length). wrap closes the columns into a tube. Values: a number, one per row, or rows. */
  grid(P, wrap = false, at = {}) {
    const nu = P.length, nv = P[0].length, pts = [], quads = [], full = {};
    for (const row of P) for (const p of row) pts.push(p);
    for (let r = 0; r < nu - 1; r++) for (let c = 0; c < (wrap ? nv : nv - 1); c++) { const c1 = (c + 1) % nv; quads.push([r * nv + c, r * nv + c1, (r + 1) * nv + c1, (r + 1) * nv + c]); }
    for (const [k, v] of Object.entries(at)) {
      if (typeof v === 'number') { full[k] = v; continue; }
      const o = []; for (let r = 0; r < nu; r++) for (let c = 0; c < nv; c++) o.push(Array.isArray(v[r]) ? v[r][c] : v[r]); full[k] = o;
    }
    this.add(pts, quads, full);
  }
  mark() { return [this.co.length, this.q.length]; }
  rollback([nc, nq]) { this.co.length = nc; this.q.length = nq; for (const k in this.at) this.at[k].length = nc / 3; }
  /** Everything added since the mark lies inside box [xmin, xmax, ymin, ymax]. */
  fits([nc], box) { for (let i = nc; i < this.co.length; i += 3) { const x = this.co[i], y = this.co[i + 1]; if (x < box[0] || x > box[1] || y < box[2] || y > box[3]) return false; } return true; }
  bounds(from = 0) { const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (let i = from; i < this.co.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], this.co[i + k]); hi[k] = Math.max(hi[k], this.co[i + k]); } return [lo, hi]; }
}

const ring = n => Array.from({ length: n }, (_, k) => [Math.cos(k * 2 * PI / n), Math.sin(k * 2 * PI / n)]);
const NEEDLE = [[1, 0], [0.74, 0.60], [0, 0.88], [-0.74, 0.60], [-1, 0], [0, -0.22]];   // half-round needle section
const gradient = C => C.map((_, i) => (i === 0 ? sub(C[1], C[0]) : i === C.length - 1 ? sub(C[i], C[i - 1]) : mul(sub(C[i + 1], C[i - 1]), 0.5)));
const perRow = (v, n) => (typeof v === 'number' ? Array(n).fill(v) : v);

/** A tube along the points C, radius r per point (or one); ends closed. profile: section outline. bump: rows x sides radius factors. */
export function tube(geo, C, r, sides = 8, { profile = null, twist = null, ref = null, bump = null, ...at } = {}) {
  const n = C.length, R = perRow(r, n), T = gradient(C).map(unit);
  if (!ref) { const m = [0, 1, 2].map(k => Math.abs(T.reduce((s, t) => s + t[k], 0) / n)); ref = [0, 0, 0]; ref[m.indexOf(Math.min(...m))] = 1; }
  let N1 = T.map(t => unit(sub(ref, mul(t, dot(t, ref))))), N2 = T.map((t, i) => cross(t, N1[i]));
  if (twist !== null) { const tw = perRow(twist, n); const a = N1.map((v, i) => madd(mul(v, Math.cos(tw[i])), N2[i], Math.sin(tw[i]))), b = N2.map((v, i) => madd(mul(v, Math.cos(tw[i])), N1[i], -Math.sin(tw[i]))); N1 = a; N2 = b; }
  const pr = profile ?? ring(sides), rows = [pr.map(() => C[0])];
  for (let i = 0; i < n; i++) rows.push(pr.map(([a, b], j) => { const rr = R[i] * (bump ? bump[i][j] : 1); return add(C[i], add(mul(N1[i], rr * a), mul(N2[i], rr * b))); }));
  rows.push(pr.map(() => C[n - 1]));
  const pad = v => (typeof v === 'number' ? v : [v[0], ...v, v[v.length - 1]]);
  const padded = {}; for (const [k, v] of Object.entries(at)) padded[k] = pad(v);
  geo.grid(rows, true, { tube: 1, ...padded });
}

/** A spindle-shaped bud from base along d. scales > 0 adds overlapping-scale relief and a little shade variation. */
function bud(geo, base, d, L, R, sides = 10, { scales = 0, shade = 0.6, ...at } = {}) {
  const s = lin(0, 1, 14), dd = unit(d);
  const r = s.map(x => R * Math.sin(PI * clamp(0.18 + 0.82 * x, 0, 1)) ** 0.75 * (1 - 0.35 * x) / 0.83);
  const a = Array.from({ length: sides }, (_, j) => j * 2 * PI / sides);
  const bump = scales ? s.map(x => a.map(aj => 1 + scales * Math.cos(aj * 3 + x * 17) * Math.sin(PI * x))) : null;
  tube(geo, s.map(x => madd(base, dd, x * L)), r, sides, { bump, ...at, shade: s.map(x => shade * (1 - 0.10 * scales * 10 * (0.5 + 0.5 * Math.cos(x * 17)))) });
}

/** Centreline of a blade: heading th and elevation el turning by arc and droop toward the tip; s stations 0..1. */
function ribbon(origin, th0, el0, L, s, arc = 0, droop = 0, pa = 1, pd = 1.6) {
  const T = s.map(x => { const th = th0 + arc * x ** pa, el = el0 + droop * x ** pd; return [Math.sin(th) * Math.cos(el), Math.cos(th) * Math.cos(el), Math.sin(el)]; });
  const C = [origin.slice()];
  for (let i = 1; i < s.length; i++) C.push(madd(C[i - 1], add(T[i - 1], T[i]), (s[i] - s[i - 1]) * L * 0.5));
  return [C, T];
}
/** Blade surface: Y (rows x cols) distance across, Z height along the blade's normal, shear leans rows forward. */
function sweep(C, T, roll, Y, Z, shear = 0) {
  const up = [0, 0, 1];
  return C.map((c, i) => {
    const t = T[i], N0 = unit(sub(up, mul(t, dot(t, up)))), S0 = cross(t, N0), ro = typeof roll === 'number' ? roll : roll[i], cr = Math.cos(ro), sr = Math.sin(ro);
    const S = madd(mul(S0, cr), N0, -sr), N = madd(mul(N0, cr), S0, sr);
    return Y[i].map((y, j) => add(add(c, mul(S, y)), add(mul(N, Z[i][j]), mul(t, shear * Math.abs(y)))));
  });
}
/** Columns of a blade: fractions fr (ascending, last 1) of the half-width each side, a midrib column and two beside it. */
function columns(fr, wl, wr, delta) {
  const rev = fr.slice().reverse(), v = [...rev.map(f => -f), -0.5 * fr[0], 0, 0.5 * fr[0], ...fr];
  const Y = wl.map((l, i) => { const dl = Math.min(typeof delta === 'number' ? delta : delta[i], 0.5 * fr[0] * Math.min(l, wr[i])); return [...rev.map(f => -l * f), -dl, 0, dl, ...fr.map(f => wr[i] * f)]; });
  return [Y, v];
}
const map2 = (A, f) => A.map((row, i) => row.map((x, j) => f(x, i, j)));
const shadeOf = (veinM, veinS, a, b, base = 0.72) => map2(veinM, (m, i, j) => base + a * m + b * veinS[i][j]);
const tauOf = (veinM, veinS, a, b) => map2(veinM, (m, i, j) => 1 + a * m + b * veinS[i][j]);
const veinOf = (veinM, veinS) => map2(veinM, (m, i, j) => Math.max(m, veinS[i][j]));

// ====================================================================== Japanese maple (Acer palmatum)
/** A flat palmate blade (cm): petiole junction at the origin, middle lobe along +y; per lobe its grid, midrib and side-vein weights. */
export function mapleBlade(rnd, width, nl = 7, { p0 = 0.30, rpt = 6, fr = [0.30, 0.64, 1.0], st = {} } = {}) {
  const c = st.shear ?? 0.9;
  let a, l;
  if (nl === 7) { a = [rnd.uniform(36, 43), rnd.uniform(77, 90), rnd.uniform(124, 137)]; l = [rnd.uniform(0.90, 0.97), rnd.uniform(0.68, 0.80), rnd.uniform(0.38, 0.50)]; }
  else if (nl === 5) { a = [rnd.uniform(42, 50), rnd.uniform(90, 104)]; l = [rnd.uniform(0.86, 0.95), rnd.uniform(0.54, 0.68)]; }
  else { a = [rnd.uniform(48, 60)]; l = [rnd.uniform(0.7, 0.85)]; }
  a = a.map(x => rad(x) * (st.spread ?? 1));
  const jit = st.jitter ?? 1;
  const th = [...a.slice().reverse().map(x => -x), 0, ...a].map(x => x + rnd.normal(0, rad(2) * jit));
  let Ls = [...l.slice().reverse(), 1, ...l].map(x => x * (1 + rnd.normal(0, 0.035 * jit)));
  const xs = Ls.map((L, k) => L * Math.sin(th[k])), span = Math.max(...xs) - Math.min(...xs);
  Ls = Ls.map(L => L * width / span);                                 // tip to tip = the stated width
  const Lmax = Math.max(...Ls), slender = st.slender ?? rnd.uniform(0.150, 0.185);
  const Wk = Ls.map(L => L * slender * (1 + 0.5 * (1 - L / Lmax)));  // half-width of each lobe
  const cut = st.cut ?? rnd.uniform(0.24, 0.31);                     // sinus distance / lobe length
  const alpha = th.slice(1).map((t, k) => (t - th[k]) / 2);
  const ds = []; for (let k = 0; k < nl - 1; k++) ds.push(cut * rnd.uniform(0.93, 1.07) * (nl === 7 && (k === 0 || k === nl - 2) ? 1.45 : 1) * Math.min(Ls[k], Ls[k + 1]));
  const aOut = (2 * PI - (th[nl - 1] - th[0])) / 2 - rad(7);          // the open notch where the petiole joins
  const acum = st.acum ?? rnd.uniform(1.8, 2.3), kk = 0.14;          // long drawn-out tips
  const A0 = (st.tooth ?? 0.085) * width / 6;                       // tooth depth
  const d0 = 0.046, gm = 0.030, gs = 0.016, bul = 0.021;             // midrib half-width; groove depths; quilting between veins
  const fold = st.fold ?? rnd.uniform(0.08, 0.2);                   // each lobe keeled along its midrib
  const out = [];
  for (let k = 0; k < nl; k++) {
    const L = Ls[k], sides = {};
    for (const sg of [-1, 1]) {
      const nb = k + sg, [al, d] = nb >= 0 && nb < nl ? [alpha[Math.min(k, nb)], ds[Math.min(k, nb)]] : [aOut, 0];
      const den = Math.cos(al) - c * Math.sin(al), [ksec, u_s, w_s] = den > 0.08 ? [Math.sin(al) / den, d * den, d * Math.sin(al)] : [1e9, 0, 0];
      const W = Math.max(Wk[k] * rnd.uniform(0.93, 1.07), w_s / 0.8);
      // widest point: far enough out that the margin leaves the sinus as a narrow V
      sides[sg] = [ksec, u_s, w_s, W, Math.min(Math.max(0.30 * L, u_s + (W - w_s) * 0.5 * PI / (0.62 * ksec)), 0.5 * L)];
    }
    const u_m = 0.5 * (sides[-1][4] + sides[1][4]), us = [0.012];
    // (a lobe of no length or a step of none (a span of 0 from spread or jitter) is refused, and the rows are counted: a few
    // hundred a lobe at most for any shape a leaf has, so a runaway one stops long before memory or time does)
    if (!(Number.isFinite(L) && L > 0 && Number.isFinite(width) && width > 0)) overLimit(`a maple lobe of length ${L} on a blade ${width} wide: nothing to draw`, 'Keep spread and jitter positive (shape.spread 0 folds every lobe onto the midrib).');
    const guard = loopGuard('maple: rows along a lobe', 1 << 14);
    for (;;) {                                                       // rows: a fixed number per tooth, teeth finer toward the tip
      const u = us[us.length - 1], e = u < u_m ? 1 : Math.cos(0.5 * PI * Math.min((u - u_m) / (L - u_m), 1)), du = p0 * width / 6 * (0.5 + 0.5 * e) / rpt;
      if (!(du > 0) || u + du >= L - 0.4 * du) break;
      guard();
      us.push(u + du);
    }
    us.push(L);
    const nu = us.length;
    const side = (sg, shift) => {
      const [ksec, u_s, w_s, W, um] = sides[sg], teeth = rnd.uniforms(0.6, 1.2, Math.floor(nu / rpt) + 2), w = [], vein = [], ph = [];
      for (let i = 0; i < nu; i++) {
        const u = us[i], rise = w_s + (W - w_s) * Math.sin(0.5 * PI * clamp((u - u_s) / (um - u_s), 0, 1));
        const t2 = clamp((u - um) / (L - um), 0, 1), env = rise * ((1 - kk) * Math.cos(0.5 * PI * t2) ** acum + kk * (1 - t2) ** 0.7);
        const ii = i + shift, s = (ii % rpt + 1) / rpt, tooth = s <= 0.5 ? 1.3 * s : 0.45 + (s - 0.5) * 1.1;   // a small tooth, then the main one
        const amp = Math.min(A0 * teeth[Math.floor(ii / rpt)], 0.45 * env) * sstep(u_s, u_s + 0.10 * L, u);
        w.push(Math.max(Math.min(env - amp * (1 - tooth), ksec * u), 0.003));   // never quite zero: a collapsed row has no normal
        vein.push(ii % rpt === rpt - 1 && u > 0.04 * L ? 1 : 0); ph.push(s);
      }
      return [w, vein, ph];
    };
    const [wl, vl, sl] = side(-1, Math.floor(rpt / 2)), [wr, vr, sr] = side(1, 0);
    const [Y, v] = columns(fr, wl, wr, us.map(u => d0 * width / 6 * (1 - 0.7 * u / L)));
    const P = [], veinM = [], veinS = [];
    for (let i = 0; i < nu; i++) {
      const row = [], vm = [], vs = [];
      for (let j = 0; j < v.length; j++) {
        const left = v[j] < 0, av = Math.abs(v[j]), mid = v[j] === 0 ? 1 : 0, y = Y[i][j];
        const VS = (left ? vl[i] : vr[i]) * (1 - 0.55 * av) * (1 - mid), VM = mid * (1 - 0.45 * us[i] / L), ph = left ? sl[i] : sr[i];
        const Z = (bul * Math.sin(PI * ph) * 4 * av * (1 - av) - gs * VS * (1 - av * av) - gm * VM) * width / 6 + fold * Math.abs(y) * sstep(0, 0.8, us[i]);
        const X = us[i] + c * Math.abs(y);
        row.push([X * Math.sin(th[k]) + y * Math.cos(th[k]), X * Math.cos(th[k]) - y * Math.sin(th[k]), Z]); vm.push(VM); vs.push(VS);
      }
      P.push(row); veinM.push(vm); veinS.push(vs);
    }
    out.push({ P, veinM, veinS, tip: [L * Math.sin(th[k]), L * Math.cos(th[k])], heading: th[k] });
  }
  return out;
}

/** One maple leaf: the flat blade, bent as a whole (cupping, droop toward the tips, a slow wave), then set in place. */
export function mapleLeaf(geo, rnd, origin, th, width, lid, nl = 7, tilt = 0, taz = 0, curl = null, kw = {}) {
  const lobes = mapleBlade(rnd, width, nl, kw), R = width / 2;
  const cx = rnd.uniform(-0.10, 0.14), cy = rnd.uniform(-0.12, 0.08), wv = rnd.uniform(0.02, 0.06), f1 = rnd.uniform(0, 6.28), f2 = rnd.uniform(0, 6.28);
  curl = curl ?? rnd.uniform(-0.03, 0.22); const cdir = rnd.uniform(0, 6.28), M = leafMatrix(th, tilt, taz);
  for (const { P, veinM, veinS } of lobes) {
    const Q = P.map(row => row.map(([X, Y, Z]) => {
      const r = Math.hypot(X, Y);
      const z = Z + (cx * X * X + cy * (Y - 0.3 * R) ** 2) / R + wv * R * Math.sin(2.1 * X / R + f1) * Math.sin(1.8 * Y / R + f2) - curl * (1 + 0.6 * Math.cos(Math.atan2(X, Y) - cdir)) * Math.max(r - 0.5 * R, 0) ** 2 / R;
      return add(mv(M, [X, Y, z]), origin);
    }));
    geo.grid(Q, false, { shade: shadeOf(veinM, veinS, 0.16, 0.12), leafid: lid, tau: tauOf(veinM, veinS, 1.3, 0.6), vein: veinOf(veinM, veinS) });
  }
  return lobes;
}

/** Leaf stalk from p0 (leaving along d0) to p1: woody at the base, leaf-coloured above. */
function petiole(geo, p0, p1, d0, lid, r0 = 0.046, r1 = 0.032, woody = 0.18) {
  const s = lin(0, 1, 12), C = quadBez(p0, madd(p0, d0, 0.45 * len(sub(p1, p0))), p1, s), wood = s.map(x => 1 - sstep(woody * 0.5, woody * 1.5, x));
  tube(geo, C, s.map(x => r0 + (r1 - r0) * x + 0.02 * (1 - sstep(0, 0.12, x))), 6, { wood, shade: wood.map(w => 0.74 - 0.14 * w), leafid: lid, tau: 3.0 });
}

/** Distance from p along heading th (in the picture's plane) to the inner edge of the cell's box. */
function boxReach(box, p, th) {
  const d = heading(th); let t = 1e9;
  for (const i of [0, 1]) { if (d[i] > 1e-6) t = Math.min(t, (box[2 * i + 1] - p[i]) / d[i]); else if (d[i] < -1e-6) t = Math.min(t, (box[2 * i] - p[i]) / d[i]); }
  return t;
}
const cellBox = (cw, ch, pad = 0.04) => [-cw / 2 + MARGIN * cw + pad, cw / 2 - MARGIN * cw - pad, MARGIN * ch + pad, ch - MARGIN * ch - pad];
const stemAt = ch => STEM * ch;

// four sprays: lean, bend and length of the main twig; nodes; from where up the nodes carry leaves instead of side shoots;
// vigour of the left and right side shoots; fork = two leaders (angle, length)
export const MAPLE_SPRAYS = [
  { lean: -4, bend: 14, L: 19.5, nodes: 6, leafy: 0.60, vig: [1.0, 1.0] },
  { lean: 15, bend: -36, L: 20.5, nodes: 7, leafy: 0.60, vig: [0.86, 1.12] },
  { lean: 3, bend: 6, L: 10.5, nodes: 3, leafy: 2.0, vig: [1.0, 0.9], fork: [25, 14.0] },
  { lean: -13, bend: 42, L: 21.0, nodes: 7, leafy: 0.62, vig: [1.1, 1.0] },
];

/** A maple twig from the bottom-centre: older nodes carry opposite side shoots, younger ones opposite pairs of leaves on
 *  2-3 cm petioles, settled into a mosaic; every shoot ends in a pair. bare: the same twig in winter, stout, with buds. */
export function mapleSpray(geo, rnd, cw, ch, v, rich = 0, bare = false, sp = MAPLE_SPRAYS[v % 4]) {
  const box = cellBox(cw, ch), ids = new Ids(rnd.random()), laid = [], K = bare ? 2.4 : 1.0;
  const leaf = (node, thTwig, side, ang, z) => {
    if (bare) return;
    const width = rnd.uniform(Math.min(5.0 + 0.2 * Math.max(rich, 0), 6.0), 6.5); let best = null;
    for (let k = 0; k < 14; k++) {                                   // candidate poses: the one overlapping its neighbours least wins
      const a = ang + rad(rnd.uniform(-16, 16)), Lp = rnd.uniform(2.0, 3.0), hd = thTwig + side * a, bh = hd + side * rad(rnd.uniform(-16, 22));
      const end = madd(node, heading(hd), Lp), ctr = madd(end, heading(bh), 0.27 * width), r = 0.45 * width;
      let cost = 0; for (const q of laid) cost += Math.max(0, r + q[2] - Math.hypot(ctr[0] - q[0], ctr[1] - q[1])) ** 2;
      const far = 0.60 * width; cost += 30 * (Math.max(0, box[0] - ctr[0] + far) + Math.max(0, ctr[0] + far - box[1]) + Math.max(0, box[2] - ctr[1] + far * 0.8) + Math.max(0, ctr[1] + far * 1.15 - box[3])) ** 2;
      if (!best || cost < best[0]) best = [cost, hd, bh, Lp, end, ctr, r];
    }
    const [, hd, bh, , end, ctr, r] = best, tilt = Math.min(Math.abs(rnd.normal(0, rad(11))), rad(25)), lid = ids.next(), mk = geo.mark(), o = [end[0], end[1], z];
    mapleLeaf(geo, rnd, o, bh, width, lid, rnd.random() < 0.2 ? 5 : 7, tilt, rnd.uniform(0, 2 * PI));
    if (!geo.fits(mk, box)) { geo.rollback(mk); return; }
    petiole(geo, node, o, heading(hd, 0.15), lid); laid.push([ctr[0], ctr[1], r]);
  };
  const shoot = (p0, th0, L, bend, r0, r1, level) => {
    const s = lin(0, 1, 28), [C] = ribbon(p0, th0, rnd.uniform(-0.02, 0.05), L, s, bend, 0, 1.3);
    const at = q => [interp(q, s, C), th0 + bend * q ** 1.3];
    let qs;
    if (level === 0) { const nn = Math.max(2, sp.nodes + rich); qs = Array.from({ length: nn }, (_, i) => 0.07 + 0.93 * (i / nn) ** 0.92); }
    else qs = L > 8.0 ? [0.30, 0.56, 0.80] : L > 5.0 ? [0.42, 0.76] : [0.6];
    const swell = s.map(x => qs.reduce((t, q) => t + Math.exp(-(((x - q) * L / 0.22) ** 2)), 0));
    tube(geo, C, s.map((x, i) => (r0 + (r1 - r0) * x) * (1 + 0.28 * swell[i]) * K), 8, { wood: 1.0, shade: s.map((x, i) => 0.60 + 0.06 * Math.sin(x * L * 9.0) - 0.08 * swell[i]), tau: 0.0 });
    qs.forEach((q, j) => {
      const [p, t] = at(q);
      for (const side of j % 2 ? [-1, 1] : [1, -1]) {
        if (level === 0 && q < sp.leafy) {                           // an opposite pair of side shoots, each a small spray of its own
          const ths = t + side * rad(74 - 30 * q + rnd.uniform(-6, 6)), bd = -side * rad(rnd.uniform(4, 24));
          const Ls = Math.min(11.0, boxReach(box, p, ths + 0.5 * bd) - (bare ? 1.6 : 5.2)) * sp.vig[(side + 1) / 2] * rnd.uniform(0.9, 1.0);
          if (Ls > 3.0) { shoot(p, ths, Ls, bd, 0.062, 0.036, 1); continue; }
        }
        if (bare && level < 2 && rnd.random() < (level === 0 ? 0.75 : 0.5)) {   // where summer had a leaf, winter shows the short shoot it grew on
          const ths = t + side * rad(rnd.uniform(38, 64)), Ls = Math.min(level === 0 ? rnd.uniform(2.6, 6.0) : rnd.uniform(1.6, 3.0), boxReach(box, p, ths) - 1.0);
          if (Ls > 1.4) { shoot(p, ths, Ls, -side * rad(rnd.uniform(0, 22)), 0.046, 0.028, 2); continue; }
        }
        leaf(p, t, side, rad(j % 2 === 0 ? rnd.uniform(52, 76) : rnd.uniform(40, 62)), rnd.uniform(0.2, 2.4));
        bud(geo, madd(p, heading(t + side * 1.2), 0.05), heading(t + side * 0.6, 0.2), 0.22 * (bare ? 1.5 : 1), 0.045 * (bare ? 1.35 : 1), 6, { wood: 1.0, shade: 0.5, tau: 0.0 });
      }
    });
    const [p, t] = at(1.0);
    if (level === 0 && sp.fork) {                                    // two leaders
      for (const side of [-1, 1]) shoot(p, t + side * rad(sp.fork[0] + rnd.uniform(-4, 4)), sp.fork[1] * rnd.uniform(0.92, 1.04), -side * rad(rnd.uniform(6, 16)), 0.085, 0.045, bare ? 1 : 2);
      return;
    }
    for (const side of [-1, 1]) leaf(p, t, side, rad(rnd.uniform(16, 32)), rnd.uniform(0.8, 2.8));   // terminal pair and the bud between
    if (bare) for (const side of [-1, 1]) bud(geo, p, heading(t + side * 0.32, 0.1), 0.44, 0.07, 6, { wood: 1.0, shade: 0.5, tau: 0.0 });
    else bud(geo, p, heading(t, 0.1), 0.30, 0.05, 6, { wood: 1.0, shade: 0.5, tau: 0.0 });
  };
  shoot([0, stemAt(ch), 0], rad(sp.lean), sp.L, rad(sp.bend), 0.115, 0.058, 0);
}
const interp = (q, s, C) => { let i = 1; while (i < s.length - 1 && s[i] < q) i++; const f = clamp((q - s[i - 1]) / (s[i] - s[i - 1]), 0, 1); return [0, 1, 2].map(k => C[i - 1][k] + (C[i][k] - C[i - 1][k]) * f); };
const interp1 = (q, s, y) => { let i = 1; while (i < s.length - 1 && s[i] < q) i++; const f = clamp((q - s[i - 1]) / (s[i] - s[i - 1]), 0, 1); return y[i - 1] + (y[i] - y[i - 1]) * f; };

export const MAPLE_SINGLE = [{}, { slender: 0.132, cut: 0.21, acum: 2.5, spread: 1.03, tooth: 0.10 }, { slender: 0.215, cut: 0.33, acum: 1.7, tooth: 0.075 }, { jitter: 2.6, slender: 0.16, cut: 0.26, tooth: 0.095 }];
/** One maple leaf face-on filling about 85% of its cell (fallen and falling leaves); four shapes. */
export function mapleSingle(geo, rnd, cw, ch, v) {
  const st = MAPLE_SINGLE[v % 4], nl = v % 4 === 2 ? 5 : 7, lid = [0.18, 0.62, 0.40, 0.86][v % 4], box = cellBox(cw, ch), seed = rnd.integers(0, 1 << 30);
  const leaf = (g, width, yj) => { const r = new Rnd(seed), o = [0, yj, 0.25]; mapleLeaf(g, r, o, rad(r.uniform(-3, 3)), width, lid, nl, rad(r.uniform(2, 7)), r.uniform(0, 2 * PI), [0.16, 0.26, 0.10, 0.32][v % 4], { p0: 0.26, rpt: 8, fr: [0.2, 0.4, 0.6, 0.8, 1.0], st }); return [r, o]; };
  const probe = new Shape(); leaf(probe, 5.0, 0); const [lo, hi] = probe.bounds(), stub = 0.5;
  const k = Math.min(0.85 * cw / (hi[0] - lo[0]), box[1] / Math.max(-lo[0], hi[0]), (box[3] - box[2] - stub) / (hi[1] - lo[1]));
  const [r, o] = leaf(geo, 5.0 * k, box[2] + stub - lo[1] * k);
  petiole(geo, [r.uniform(-0.1, 0.1), stemAt(ch) + 0.03, 0], o, heading(0, 0.1), lid, 0.05, 0.042, 0.16);
}

// ====================================================================== Japanese black pine (Pinus thunbergii)
/** A stiff half-round needle: slightly bowed and twisted, sharp at the tip. */
export function pineNeedle(geo, rnd, p0, d, L, w, ref, lid) {
  const s = [...lin(0, 0.94, 10), 0.975, 1.0], e1 = unit(cross(d, ref)), e2 = cross(d, e1), k1 = rnd.normal(0, 0.06), k2 = rnd.normal(0, 0.08);
  const D = s.map(x => unit(add(d, add(mul(e1, x * k1), mul(e2, x * x * k2))))), C = [p0.slice()];
  for (let i = 1; i < s.length; i++) C.push(madd(C[i - 1], add(D[i - 1], D[i]), 0.5 * (s[i] - s[i - 1]) * L));
  const r = s.map(x => 0.5 * w * (1 - 0.14 * x) * clamp((1 - x) / 0.045, 0.2, 1) ** 0.75), tw = rnd.uniform(0.7, 2.6) * rnd.choice([-1, 1]);
  tube(geo, C, r, 6, { profile: NEEDLE, twist: s.map(x => tw * x), ref, shade: s.map(x => 0.655 + 0.085 * sstep(0, 0.4, x)), leafid: lid, tau: 1.0 });
}
/** A fascicle: two needles flat faces together in their papery sheath, from p along dw. */
export function needlePair(geo, rnd, p, dw, L, wn, lid) {
  const Lh = rnd.uniform(0.6, 0.95), b = unit(cross(dw, [rnd.normal(), rnd.normal(), rnd.normal()])), e = cross(b, dw), half = rad(rnd.uniform(2.5, 6.5));
  tube(geo, lin(0, 1, 4).map(x => madd(p, dw, x * Lh)), [0.088, 0.086, 0.078, 0.066], 6, { wood: 1.0, shade: [0.46, 0.52, 0.60, 0.66], tau: 0.0 });
  for (const sg of [-1, 1]) { const dn = unit(madd(mul(dw, Math.cos(half)), e, sg * Math.sin(half))); pineNeedle(geo, rnd, add(madd(p, dw, 0.25 * Lh), mul(e, sg * 0.035)), dn, L, wn, mul(cross(e, dn), sg), lid); }
}

export const PINE = [   // shoot length, lean, bend, fascicles, needle length, spread at the bottom and top of the tuft, bud length
  { view: 'side', Ls: 3.4, lean: -3, bend: 0.00, nf: 90, L0: 11.4, spread: [104, 10], pw: 1.0, zone: 0.42, bud: 2.0, r: 0.30 },
  { view: 'side', Ls: 3.0, lean: 6, bend: 0.04, nf: 86, L0: 11.2, spread: [102, 13], pw: 1.0, zone: 0.36, bud: 1.7, r: 0.29 },
  { view: 'top', Ls: 3.2, lean: 0, bend: 0.00, nf: 90, L0: 9.8, spread: [98, 38], pw: 1.5, zone: 0.40, bud: 1.8, r: 0.30 },
  { view: 'side', Ls: 8.2, lean: -9, bend: 0.16, nf: 74, L0: 9.2, spread: [76, 20], pw: 1.0, zone: 0.28, bud: 1.3, r: 0.21 },
];
/** A pine shoot clothed in needle pairs in a spiral round the white candle; the top view looks down the shoot (stem at the cell centre). */
export function pineTuft(geo, rnd, cw, ch, v, rich = 0, sp = PINE[v % 4]) {
  const box = cellBox(cw, ch), ids = new Ids(rnd.random()), top = sp.view === 'top';
  const M = top ? rotAxis([1, 0, 0], PI / 2) : rotAxis([0, 0, 1], -rad(sp.lean)), O = top ? [0, ch / 2, -sp.Ls - 0.4] : [0, stemAt(ch) + 0.08, 0];
  const Ls = sp.Ls, rs = sp.r, s = lin(0, 1, 16), A = s.map(x => [sp.bend * Ls * x * x, Ls * x, 0]), At = gradient(A).map(unit);
  const sides = Array.from({ length: 10 }, (_, j) => j * 2 * PI / 10);
  tube(geo, A.map(a => add(O, mv(M, a))), s.map(x => rs * (1 - 0.1 * x)), 10, { bump: s.map(x => sides.map(a => 1 + 0.07 * Math.cos(a * 5 + x * Ls * 9.0) * Math.cos(x * Ls * 7.0))), wood: 1.0, shade: s.map(x => 0.50 + 0.10 * Math.cos(x * Ls * 7.0)), tau: 0.0 });
  const tip = add(O, mv(M, A[15])), tdir = mv(M, At[15]);
  bud(geo, madd(tip, tdir, -0.1), tdir, sp.bud, rs * 1.02, 12, { scales: 0.05, wood: 1.0, shade: 0.97, tau: 0.0 });   // the candle
  const cand = lin(0.1, 1.0, 8).map(x => madd(tip, tdir, x * sp.bud));
  for (let k = 0; k < 3; k++) {                                     // smaller buds in a ring at its foot
    const az = k * 2.1 + rnd.uniform(0, 1), side = mv(M, [Math.cos(az), 0, Math.sin(az)]);
    bud(geo, madd(tip, side, 0.2), unit(madd(tdir, side, 0.45)), sp.bud * rnd.uniform(0.38, 0.5), rs * 0.52, 8, { scales: 0.04, wood: 1.0, shade: 0.93, tau: 0.0 });
  }
  const flat = top ? 1.0 : 0.42, nf = Math.min(90, sp.nf + 6 * rich), over = Math.max(0, rich - Math.floor((90 - sp.nf) / 6)), s0 = sp.spread[0] + 2 * over;
  for (let i = 0; i < nf; i++) {
    const f = (i + 0.5) / nf, q = sp.zone + (1 - sp.zone) * f ** 0.85, c = interp(q, s, A), t = unit(interp(q, s, At));
    const az = i * 2.39996 + rnd.uniform(-0.25, 0.25), th = rad(s0 + (sp.spread[1] - s0) * f ** sp.pw + rnd.normal(0, 5));
    const radial = [Math.cos(az), 0, Math.sin(az)], d = unit(madd(mul(t, Math.cos(th)), [radial[0], radial[1], radial[2] * flat], Math.sin(th)));
    const p = add(O, mv(M, madd(c, radial, rs * 0.9))), dw = mv(M, d);
    let L = Math.min(sp.L0 + 0.4 * over, 12.0) * rnd.uniform(0.9, 1.06); const hx = Math.hypot(dw[0], dw[1]);
    if (hx > 1e-3) L = Math.min(L, boxReach(box, p, Math.atan2(dw[0], dw[1])) / hx * rnd.uniform(0.88, 0.985));
    if (!top) {                                                      // keep the candle in view: few needles cross in front of it
      let near = false;
      for (const x of lin(0, 1, 14)) { const pt = madd(p, dw, x * L); if (pt[2] > 0 && cand.some(cd => Math.hypot(pt[0] - cd[0], pt[1] - cd[1]) < 0.30)) { near = true; break; } }
      if (near && rnd.random() < 0.85) continue;
    }
    if (L < 5.5 || !(box[0] < p[0] && p[0] < box[1] && box[2] < p[1] && p[1] < box[3])) continue;
    const lid = ids.next(), wn = rnd.uniform(0.140, 0.160) * Math.min(1 + 0.05 * over, 1.2);
    for (let a = 0; a < 5; a++) {
      const mk = geo.mark();
      needlePair(geo, rnd, p, dw, L * 0.93 ** a * rnd.uniform(0.97, 1.0), wn, lid);
      if (geo.fits(mk, box)) break;
      geo.rollback(mk);
    }
  }
}

// ====================================================================== bamboo (Phyllostachys)
/** Lanceolate blade: rounded base on a short stalk, long tapering tip, parallel veins, keeled, drooping toward the tip. */
export function bambooLeaf(geo, rnd, p0, th, L, W, lid, side, arcK = 1.0) {
  const nu = 50, s = lin(0, 1, nu);
  const [C, T] = ribbon(p0, th, rad(rnd.uniform(2, 14)), L, s, side * rad(rnd.uniform(12, 40)) * arcK, -rad(rnd.uniform(22, 50)), 1.7, 1.8);
  const f = s.map(x => { const t = clamp((x - 0.26) / 0.74, 0, 1); return x < 0.26 ? Math.sin(0.5 * PI * clamp(x / 0.26, 0, 1)) ** 0.62 : 0.86 * Math.cos(0.5 * PI * t) ** 1.5 + 0.14 * (1 - t); });
  const w = s.map((x, i) => Math.max(0.5 * W * f[i], x < 0.02 ? 0.035 : 0.004));
  const [Y, v] = columns([1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6, 1.0], w, w, 0.035);
  const near = (a, b) => Math.abs(a - b) < 1e-9;
  const veinM = s.map(() => v.map(x => (x === 0 ? 1 : 0))), veinS = s.map(() => v.map(x => { const av = Math.abs(x); return near(av, 2 / 6) || near(av, 4 / 6) ? 1 : near(av, 1 / 6) || near(av, 3 / 6) || near(av, 5 / 6) ? 0.45 : 0; }));   // parallel veins, every other one stronger
  const k1 = rnd.uniform(0.08, 0.2), k2 = rnd.uniform(0.0, 0.25), Z = Y.map((row, i) => row.map((y, j) => k1 * Math.abs(y) - k2 * y * y / W - 0.016 * veinS[i][j] - 0.030 * veinM[i][j]));
  const r0 = rad(rnd.uniform(-22, 22)), r1 = rad(rnd.uniform(-30, 30));
  geo.grid(sweep(C, T, s.map(x => r0 + r1 * x), Y, Z), false, { shade: shadeOf(veinM, veinS, 0.15, 0.10), leafid: lid, tau: tauOf(veinM, veinS, 1.1, 0.5), vein: veinOf(veinM, veinS) });
}
export const BAMBOO = [   // main twig lean and length; leaves at its tip; branches (position, side, angle, length, leaves, [branch of the branch])
  { lean: -5, L: 9.0, n: 5, br: [[0.45, -1, 44, 4.6, 4]] },
  { lean: 6, L: 8.4, n: 4, br: [[0.36, 1, 46, 4.4, 3], [0.70, -1, 40, 3.6, 4]] },
  { lean: -2, L: 9.6, n: 6, br: [[0.40, 1, 44, 5.2, 3, [0.55, -1, 38, 3.0, 3]]] },
  { lean: 11, L: 7.6, n: 5, br: [[0.55, -1, 50, 5.4, 5]] },
];
/** A wiry bamboo twig with a kink at every node, branching once or twice; each tip carries a fan of leaves. */
export function bambooSpray(geo, rnd, cw, ch, v, rich = 0, sp = BAMBOO[v % 4]) {
  const box = cellBox(cw, ch), ids = new Ids(rnd.random());
  const fan = (tip, th, n, back) => {
    for (let k = 0; k < n; k++) {
      const t = k / Math.max(n - 1, 1), side = (k % 2 ? 1 : -1) * (rnd.random() < 0.5 || k ? 1 : 1);
      const ang0 = k === n - 1 ? rad(rnd.uniform(-9, 9)) : side * rad(68 - 46 * t + rnd.uniform(-8, 8));
      const L0 = clamp((8.4 + 3.2 * t ** 0.7) * rnd.uniform(0.95, 1.05), 8.0, 12.0), base = madd(tip, heading(th), -(1 - t) * back), lid = ids.next();
      for (let a = 0; a < 9; a++) {                                  // a leaf that would leave the cell turns toward the room above
        const hd = (th + ang0) * 0.84 ** a + (a ? rad(rnd.uniform(-7, 7)) : 0), L = Math.max(8.0, L0 * 0.96 ** a), W = clamp(L * rnd.uniform(0.118, 0.140), 1.0, 1.6), mk = geo.mark();
        const st = lin(0, 1, 4).map(x => madd(base, heading(hd, 0.12), x * 0.42));
        tube(geo, st, [0.05, 0.042, 0.040, 0.040], 6, { wood: [1.0, 0.5, 0.0, 0.0], shade: 0.74, leafid: lid, tau: 3.0 });
        bambooLeaf(geo, rnd, st[3], hd, L, W, lid, (k < n - 1 ? side : rnd.choice([-1, 1])) * (a < 3 ? 1 : -1), 0.7 ** a);
        if (geo.fits(mk, box)) break;
        geo.rollback(mk);
      }
    }
  };
  const twig = (p0, th0, L, r0, r1, n, branches) => {
    const nn = Math.max(2, Math.round(L / 3.2)), m = 8 * nn + 1, s = lin(0, 1, m);
    const kink = [0]; for (let j = 0; j < nn - 1; j++) kink.push(kink[j] + rnd.uniform(4, 9) * (j % 2 ? -1 : 1));   // a zigzag from node to node
    const th = s.map(x => th0 + rad(kink[Math.min(Math.floor(x * nn), nn - 1)])), Tn = th.map(t => [Math.sin(t), Math.cos(t), 0.02]), C = [p0.slice()];
    for (let i = 1; i < m; i++) C.push(madd(C[i - 1], add(Tn[i - 1], Tn[i]), 0.5 * L / (m - 1)));
    const node = s.map(x => { let t = 0; for (let j = 1; j <= nn; j++) t += Math.exp(-(((x - j / nn) * L / 0.16) ** 2)); return t; });
    tube(geo, C, s.map((x, i) => (r0 + (r1 - r0) * x) * (1 + 0.4 * node[i])), 7, { wood: 1.0, shade: node.map(x => 0.70 + 0.14 * x), tau: 0.0 });
    for (const [q, side, ang, Lb, nb, sub2] of branches) {
      const i = Math.min(Math.max(Math.round(q * nn) * 8, 8), m - 1);
      twig(C[i], th[i] + side * rad(ang + rnd.uniform(-5, 5)), Lb * rnd.uniform(0.92, 1.05), r1 * 1.05, r1 * 0.85, nb, sub2 ? [sub2] : []);
    }
    fan(C[m - 1], th[m - 1], n, Math.min(2.0, 0.3 * L));
  };
  twig([0, stemAt(ch), 0], rad(sp.lean), sp.L * rnd.uniform(0.96, 1.03), 0.078, 0.050, sp.n, sp.br);
}

// ====================================================================== satsuki azalea
/** Small elliptic-lanceolate leaf: convex and a little recurved, impressed midrib, faint side veins, entire margin. */
export function azaleaLeaf(geo, rnd, p0, th, el, L, W, lid) {
  const nu = 24, s = lin(0, 1, nu), [C, T] = ribbon(p0, th, el, L, s, rad(rnd.uniform(-10, 10)), -rad(rnd.uniform(14, 42)), 1.0, 1.5);
  const w = s.map(x => Math.max(0.5 * W * Math.sin(PI * x ** 1.12) ** 0.85, x < 0.06 ? 0.03 : 0.004));
  const [Y, v] = columns([0.42, 0.76, 1.0], w, w, 0.022);
  const veinM = s.map(() => v.map(x => (x === 0 ? 1 : 0))), veinS = s.map((x, i) => v.map(y => (i % 4 === 2 && x > 0.1 && x < 0.9 ? 1 : 0) * (1 - Math.abs(y)) * (y !== 0 ? 1 : 0)));
  const k = rnd.uniform(0.18, 0.42), Z = Y.map((row, i) => row.map((y, j) => -k * y * y / W - 0.020 * veinM[i][j] - 0.010 * veinS[i][j]));
  geo.grid(sweep(C, T, rad(rnd.uniform(-14, 14)), Y, Z, 0.35), false, { shade: shadeOf(veinM, veinS, 0.14, 0.08), leafid: lid, tau: tauOf(veinM, veinS, 1.1, 0.45), vein: veinOf(veinM, veinS) });
}
const azStem = (geo, rnd, p0, p1, r0, r1) => {
  const s = lin(0, 1, 14), pc = add(mul(add(p0, p1), 0.5), [rnd.uniform(-0.5, 0.5), rnd.uniform(-0.2, 0.4), -0.3]);
  tube(geo, quadBez(p0, pc, p1, s), s.map(x => r0 + (r1 - r0) * x), 7, { wood: 1.0, shade: s.map(x => 0.52 + 0.08 * Math.sin(x * 20)), tau: 0.0 });
};
/** The surface of a clipped azalea: a main shoot ending in a whorl of leaves facing the viewer, side shoots with whorls behind it. */
export function azaleaShoots(geo, rnd, cw, ch, v, rich = 0) {
  const box = cellBox(cw, ch), ids = new Ids(rnd.random());
  const whorl = (c, tx, ty, n, Lmax) => {
    const axis = unit([tx, ty, 1.0]), ex = unit(cross([0, 1, 0], axis)), ey = cross(axis, ex), a0 = rnd.uniform(0, 6.28);
    for (let k = 0; k < n; k++) {
      const f = k / n, az = a0 + k * 2.39996 + rnd.uniform(-0.2, 0.2), el = rad(6 + 58 * f ** 1.5 + rnd.uniform(-5, 5));
      const d = add(mul(add(mul(ex, Math.cos(az)), mul(ey, Math.sin(az))), Math.cos(el)), mul(axis, Math.sin(el))), th = Math.atan2(d[0], d[1]), e = Math.asin(clamp(d[2], -1, 1));
      const L0 = clamp(Lmax * (1 - 0.36 * f ** 1.4) * rnd.uniform(0.92, 1.06), 2.0, 3.5), p = add(add(c, mul(add(mul(ex, Math.cos(az)), mul(ey, Math.sin(az))), 0.10)), mul(axis, 0.035 * k)), lid = ids.next();
      for (let a = 0; a < 8; a++) {                                  // a leaf that would leave the cell stands up toward the viewer
        const L = Math.max(2.0, L0 * 0.93 ** a), W = clamp(L * rnd.uniform(0.28, 0.35), 0.7, 1.2), mk = geo.mark(), st = lin(0, 1, 3).map(x => madd(p, d, x * 0.22));
        tube(geo, st, [0.034, 0.030, 0.030], 5, { wood: [0.8, 0.2, 0.0], shade: 0.70, leafid: lid, tau: 3.0 });
        azaleaLeaf(geo, rnd, st[2], th, Math.min(e + 0.17 * a, 1.25), L, W, lid);
        if (geo.fits(mk, box)) break;
        geo.rollback(mk);
      }
    }
    bud(geo, add(c, mul(axis, 0.03 * n - 0.1)), axis, 0.5, 0.11, 7, { scales: 0.03, wood: 1.0, shade: 0.80, tau: 0.0 });
  };
  const base = [0, stemAt(ch) + 0.12, -0.6], main = [rnd.uniform(-0.7, 0.7), ch * rnd.uniform(0.50, 0.58), 0], cs = [main];
  for (let k = 0; k < [9, 9, 9, 10][v % 4] + rich; k++) {            // side whorls: each as far as possible from those already placed
    let best = -1, bj = null;
    for (let j = 0; j < 80; j++) { const x = rnd.uniform(box[0] + 1.0, box[1] - 1.0), y = rnd.uniform(box[2] + 1.1, box[3] - 1.0), dm = Math.min(...cs.map(c => Math.hypot(x - c[0], y - c[1]))); if (dm > best) { best = dm; bj = [x, y]; } }
    cs.push([bj[0], bj[1], -rnd.uniform(0.7, 2.0)]);
  }
  const fork = madd(base, sub(main, base), rnd.uniform(0.25, 0.4));
  for (const c of cs.slice(1)) { azStem(geo, rnd, fork, c, 0.07, 0.05); whorl(c, rnd.uniform(-0.35, 0.35) + 0.08 * (c[0] - main[0]), rnd.uniform(-0.3, 0.3) + 0.08 * (c[1] - main[1]), rnd.integers(9, 14), rnd.uniform(2.6, 3.3)); }
  azStem(geo, rnd, base, fork, 0.11, 0.095); azStem(geo, rnd, fork, main, 0.095, 0.07);
  whorl(main, rnd.uniform(-0.2, 0.2), rnd.uniform(-0.15, 0.25), rnd.integers(12, 15), 3.45);
}

// ====================================================================== Japanese painted fern (Athyrium niponicum)
/** One pinna: a strip cut almost to its midrib into forward-leaning, toothed lobes, tapering to a point; lightest along the
 *  midrib. Returns its midline and half-width. */
export function fernPinna(geo, rnd, p0, th, el, L, lid, arc, droop, roll, paint = 1.0) {
  const rl = 12, nl = Math.max(3, Math.round(L / 0.50)), nu = nl * rl + 1, t = lin(0, 1, nu);
  const [C, T] = ribbon(p0, th, el, L, t, arc, droop, 1.2, 1.5);
  const Wp = L * rnd.uniform(0.200, 0.230) + 0.16;
  const env = t.map(x => Wp * Math.sin(0.5 * PI * clamp(x / 0.10, 0, 1)) ** 0.6 * (1 - x ** 1.7) ** 0.9);
  const ph = t.map((_, i) => (i % rl) / rl), prof = ph.map((p, i) => Math.sin(PI * p) ** 0.5 * (1 - 0.15 * (i % 3 === 1 ? 1 : 0)));   // a lobe, with small teeth
  const w = t.map((x, i) => { const cut = 0.14 + 0.5 * x ** 1.6; return Math.max(env[i] * (cut + (1 - cut) * prof[i]), 0.006); });   // lobes merge toward the tip
  const kl = rnd.uniform(0.92, 1.0), [Y, v] = columns([0.32, 0.66, 1.0], w.map(x => x * kl), w, 0.022);
  const mid = t.map(() => v.map(x => (x === 0 ? 1 : 0)));
  const veinS = t.map((x, i) => v.map(y => clamp(1 - Math.abs(ph[i] - 0.5) * rl / 1.6, 0, 1) * (1 - 0.6 * Math.abs(y)) * (y !== 0 ? 1 : 0) * (x < 0.95 ? 1 : 0)));   // each lobe's vein
  const glow = t.map((x, i) => v.map(y => Math.exp(-((Math.abs(y) * w[i] / (0.55 * Wp)) ** 2)) * (1 - 0.3 * x)));
  const Z = Y.map((row, i) => row.map((y, j) => { const av = Math.abs(v[j]); return 0.12 * Math.abs(y) + 0.034 * Math.sin(PI * ph[i]) * 4 * av * (1 - av) - 0.018 * mid[i][j] - 0.016 * veinS[i][j] * (1 - av * av) - 0.10 * y * y / Wp; }));
  geo.grid(sweep(C, T, roll, Y, Z, 0.38), false, { shade: map2(mid, (m, i, j) => 0.615 + 0.30 * paint * glow[i][j] + 0.06 * m + 0.07 * veinS[i][j]), leafid: lid, tau: map2(mid, (m, i, j) => 1 + 0.9 * m + 0.45 * veinS[i][j]), vein: veinOf(mid, veinS) });
  return [C, Wp];
}
export const FERN = [   // pairs of pinnae, lean, sideways bend toward the tip, rise at the base, how far the tip arches away
  { pairs: 17, lean: -2, bend: 14, el0: 8, droop: -34 }, { pairs: 15, lean: 3, bend: -20, el0: 12, droop: -44 },
  { pairs: 20, lean: 0, bend: 8, el0: 6, droop: -28 }, { pairs: 14, lean: -4, bend: 24, el0: 10, droop: -40 },
];
export const PINNA_L = [6.6, 5.6, 4.7, 3.9, 3.2, 2.5, 1.9, 1.4];   // lengths of the single pinnae in a pinna atlas, cm
/** One frond: stipe and rachis up the middle, pinnae in near-opposite pairs, longest a third of the way up. Returns its plan:
 *  rachis [[x, y, radius]], pinnae [[foot x, y, tip x, y, length, arc, leafid, side]] in cm (cell frame). */
export function fernFrond(geo, rnd, cw, ch, v, rich = 0, sp = FERN[v % 4]) {
  const box = cellBox(cw, ch, 0.06), ids = new Ids(rnd.random()), laid = [], s = lin(0, 1, 90), p0 = [0, stemAt(ch), 0];
  const path = L => ribbon(p0, rad(sp.lean), rad(sp.el0), L, s, rad(sp.bend), rad(sp.droop), 2.6, 1.5);
  let [C] = path(1.0); const L = (box[3] - box[2] - 0.5) / (C[89][1] - C[0][1]); [C] = path(L);
  const thR = s.map(x => rad(sp.lean) + rad(sp.bend) * x ** 2.6), elR = s.map(x => rad(sp.el0) + rad(sp.droop) * x ** 1.5);
  const at = q => [interp(q, s, C), interp1(q, s, thR), interp1(q, s, elR)];
  const radius = s.map(x => 0.03 + 0.15 * (1 - x) ** 0.8);
  tube(geo, C, radius, 8, { wood: 1.0, shade: s.map(x => 0.50 + 0.12 * x), tau: 0.0 });
  const n = sp.pairs, sb = 0.085 + 0.02 * rnd.random(), st = 0.935, Lmax = Math.min(6.8, (box[1] - box[0]) / 2 + 0.3);
  const lenAt = q => { const xs = [sb, 0.20, 0.33, 0.55, 0.80, st], ys = [0.58, 0.90, 1.0, 0.84, 0.52, 0.20]; if (q <= xs[0]) return ys[0]; for (let i = 1; i < xs.length; i++) if (q <= xs[i]) return ys[i - 1] + (ys[i] - ys[i - 1]) * (q - xs[i - 1]) / (xs[i] - xs[i - 1]); return ys[ys.length - 1]; };
  for (let k = 0; k < n; k++) {
    const f = k / (n - 1), gap = k < n - 1 ? (st - sb) * (1 - (1 - (k + 1) / (n - 1)) ** 1.22 - (1 - (1 - f) ** 1.22)) : 0.01;
    for (const side of [-1, 1]) {
      const q = sb + (st - sb) * (1 - (1 - f) ** 1.22) + (side * (v % 2 ? 1 : -1) > 0 ? 0.42 * gap : 0);
      const [p, th, el] = at(Math.min(q, st)), a = rad(80 - 22 * f + rnd.uniform(-4, 4)), L0 = Lmax * lenAt(q) * rnd.uniform(0.95, 1.03);
      for (let t = 0; t < 6; t++) {
        const Lp = L0 * 0.94 ** t, lid = ids.next(), mk = geo.mark(), elp = el - rad(rnd.uniform(2, 10)), arc = -side * rad(rnd.uniform(8, 20));
        const [Cp] = fernPinna(geo, rnd, add(p, [0, 0, 0.05]), th + side * a, elp, Lp, lid, arc, -rad(rnd.uniform(4, 22)), side * rad(rnd.uniform(-6, 14)));
        if (geo.fits(mk, box)) { laid.push([Cp, Lp, arc, lid, side]); break; }
        geo.rollback(mk);
      }
    }
  }
  const [p, th, el] = at(st), lid = ids.next(), Lt = (1 - st) * L - 0.1;   // the tip of the frond: one last pinna along the rachis
  const [Cp] = fernPinna(geo, rnd, p, th, el, Lt, lid, 0, -0.1, 0); laid.push([Cp, Lt, 0, lid, 0]);
  const rach = []; for (let i = 0; i < 90; i += 4) rach.push([C[i][0], C[i][1], radius[i]]); rach.push([C[89][0], C[89][1], 0.03]);
  return { rachis: rach, pinnae: laid.map(([c, Lp, arc, l, sd]) => [c[0][0], c[0][1], c[c.length - 1][0], c[c.length - 1][1], Lp, arc, l, sd]), length: L };
}
/** One pinna on its own, lying flat and straight from the left-centre of its cell (what a frond near the camera is built of). */
export function fernPinnaSingle(geo, rnd, cw, ch, v) {
  fernPinna(geo, rnd, [-cw / 2 + MARGIN * cw + 0.1, ch / 2, 0], rad(90), 0, PINNA_L[v % PINNA_L.length], 0.5, 0, 0, 0);
}

// ====================================================================== Yoshino cherry (Prunus x yedoensis)
const PETAL = 0.5;   // what petals carry in wood: the blossom colour
/** A cherry petal (cm): base at the origin, tip along +y, upper face +z; broad, widest past the middle, notched, cupped. */
export function petalMesh(rnd, L, { asp = 0.86, notch = 0.11, cup = 0.3, hollow = 0.25, wave = 0.02, skew = 0, ridge = 0, nr = 9, nc = 21 } = {}) {
  const t = lin(0, 1, nr), u = lin(-0.97, 0.97, nc), phi = u.map(x => rad(62) * x);
  const xs = [0.66, 0.745, 0.856, 0.985], ys = [1.3, 0.95, 0.65, 0.42];
  let p = ys[0]; if (asp >= xs[3]) p = ys[3]; else for (let i = 1; i < 4; i++) if (asp <= xs[i]) { p = ys[i - 1] + (ys[i] - ys[i - 1]) * (Math.max(asp, xs[0]) - xs[i - 1]) / (xs[i] - xs[i - 1]); break; }   // outline exponent for the wanted width / length
  const rim = u.map((x, j) => L * Math.cos(0.5 * PI * Math.abs(x)) ** p * (1 - notch * Math.exp(-(Math.abs(phi[j] / 0.11) ** 1.6))) * (1 + skew * x * (1 - x * x) * 2.6));
  const foot = phi.map(a => 0.02 * L / Math.cos(a)), f1 = rnd.uniform(0, 6.28);   // the base is a short straight edge, not a point
  const P = t.map(ti => u.map((x, j) => {
    const r = foot[j] + ti * (rim[j] - foot[j]), X = r * Math.sin(phi[j]), Y = r * Math.cos(phi[j]);
    const Z = cup * (X * X + Y * Y) / L + hollow * X * X / L + wave * L * Math.sin(2.6 * PI * x + f1) * ti * ti - ridge * L * Math.cos(x * 6.5 * PI) ** 8 * Math.sin(PI * ti);
    return [X, Y, Z];
  }));
  return [P, t, u];
}
/** Shade over a petal: deeper pink at the base, lighter over the blade; fine veins. */
const petalShade = (t, u, vein = 0, lo = 0.56, hi = 0.86) => t.map(ti => u.map(x => lo + (hi - lo) * sstep(0.04, 0.62, ti) - vein * Math.cos(x * 6.5 * PI) ** 8 * (1 - 0.7 * ti)));
const petalTau = t => t.map(ti => 1 + 0.6 * (1 - sstep(0, 0.5, ti)));
/** An open blossom facing along axis (c: the mouth of the calyx): five overlapping petals, the dark eye, stamens, calyx and sepals. */
export function cherryFlower(geo, rnd, c, axis, D, lid) {
  const M = flowerFrame(axis, rnd.uniform(0, 2 * PI)), roll = rnd.choice([-1, 1]) * rad(rnd.uniform(7, 14)), cup = rnd.uniform(0.16, 0.40), ez = [0, 0, 1];
  const place = p => add(mv(M, p), c);
  for (let k = 0; k < 5; k++) {
    const [P, t, u] = petalMesh(rnd, 0.5 * D * rnd.uniform(0.92, 1.03) - 0.06, { asp: rnd.uniform(0.82, 0.92), notch: rnd.uniform(0.07, 0.15), cup: cup * rnd.uniform(0.8, 1.2), hollow: rnd.uniform(0.1, 0.4), wave: rnd.uniform(0.01, 0.035), skew: rnd.uniform(-0.05, 0.05) });
    const R1 = rotAxis([0, 1, 0], roll), R2 = rotAxis([0, 0, 1], k * 2 * PI / 5 + rnd.normal(0, 0.07));
    geo.grid(P.map(row => row.map(q => place(mv(R2, add(mv(R1, q), [0, 0.06, 0]))))), false, { shade: petalShade(t, u), leafid: lid, wood: PETAL, tau: petalTau(t).map(x => Array(u.length).fill(x)) });
  }
  const a = ring(10), rr = [0.03, 0.12, 0.21], zz = [-0.07, -0.03, 0.035];   // the eye
  geo.grid(rr.map((r, i) => a.map(([x, y]) => place([r * x, r * y, zz[i]]))), true, { shade: [0.36, 0.42, 0.50], leafid: lid, wood: PETAL, tau: 2.0 });
  const s = [0.0, 0.5, 0.92, 1.0, 1.07, 1.13], ns = rnd.integers(20, 27);
  for (let j = 0; j < ns; j++) {                                    // stamens: a fine filament and a pale anther
    const az = j * 2.39996 + rnd.uniform(-0.3, 0.3), rd = [Math.cos(az), Math.sin(az), 0], spr = rad(rnd.uniform(6, 40)), Lf = rnd.uniform(0.5, 0.9), r0 = rnd.uniform(0.04, 0.15);
    const C = s.map(x => add(add(mul(rd, r0), mul(add(mul(ez, Math.cos(spr)), mul(rd, Math.sin(spr))), x * Lf)), mul(rd, -0.10 * Lf * Math.sin(PI * clamp(x, 0, 1)))));
    tube(geo, C.map(place), [0.020, 0.016, 0.015, 0.040, 0.045, 0.030], 4, { shade: [0.70, 0.84, 0.88, 1.0, 1.0, 1.0], leafid: lid, wood: PETAL, tau: 0.0 });
  }
  const h = 0.5;                                                    // the calyx cup; it ends under the eye
  tube(geo, [-h, -0.72 * h, -0.45 * h, -0.24 * h].map(z => place([0, 0, z])), [0.05, 0.10, 0.125, 0.12], 7, { wood: 1.0, shade: [0.50, 0.56, 0.60, 0.58], leafid: lid, tau: 0.0 });
  const ts = lin(0, 1, 4), w = ts.map(x => 0.115 * (1 - x) ** 0.8 + 0.008);
  for (let k = 0; k < 5; k++) {                                     // sepals: between the petals, behind them
    const R = rotAxis([0, 0, 1], (k + 0.5) * 2 * PI / 5);
    geo.grid(ts.map((x, i) => [-1, 0, 1].map(e => place(mv(R, [w[i] * e, 0.09 + 0.40 * x, -0.035 - 0.14 * x ** 1.5])))), false, { shade: 0.60, leafid: lid, wood: 1.0, tau: 0.0 });
  }
}
/** An unopened blossom: the ovoid of furled petals in its calyx. */
function cherryBud(geo, rnd, b, d, lid) {
  tube(geo, lin(-0.42, 0, 4).map(x => madd(b, d, x)), [0.05, 0.10, 0.12, 0.13], 7, { wood: 1.0, shade: 0.56, leafid: lid, tau: 0.0 });
  bud(geo, madd(b, d, -0.10), d, rnd.uniform(0.95, 1.2), rnd.uniform(0.25, 0.30), 9, { wood: PETAL, shade: 0.66, leafid: lid, tau: 3.0 });
  bud(geo, madd(b, d, -0.12), d, 0.55, 0.215, 7, { wood: 1.0, shade: 0.58, leafid: lid, tau: 0.0 });
}
/** Ovate cherry leaf with a drawn-out tip: rows lean forward along 8-10 pairs of side veins, two sharp teeth to a vein, quilted. */
export function cherryLeaf(geo, rnd, p0, th, el, L, W, lid, side) {
  const nv = rnd.integers(8, 11), rpv = 6, nu = nv * rpv + 8, s = Array.from({ length: nu }, (_, i) => i / (nu - 1)), sm = rnd.uniform(0.33, 0.40);
  const [C, T] = ribbon(p0, th, el, L, s, side * rad(rnd.uniform(-12, 14)), -rad(rnd.uniform(8, 30)), 1.3, 1.6);
  const env = s.map(x => { const t2 = clamp((x - sm) / (1 - sm), 0, 1); return 0.5 * W * (x < sm ? Math.sin(0.5 * PI * clamp(x / sm, 0, 1)) ** 0.72 : 0.86 * Math.cos(0.5 * PI * t2) ** 1.55 + 0.14 * (1 - t2)); });
  const half = shift => {
    const amps = rnd.uniforms(0.7, 1.25, Math.floor(nu / 3) + 3), w = [], vein = [], ph = [];
    for (let i = 0; i < nu; i++) {
      const j = i + shift, tooth = [0.30, 0.68, 1.0][j % 3], amp = Math.min(0.042 * W * amps[Math.floor(j / 3)], 0.42 * env[i]) * sstep(0.03, 0.10, s[i]);
      w.push(Math.max(env[i] - amp * (1 - tooth), 0.004)); vein.push(j % rpv === rpv - 1 && s[i] > 0.05 && s[i] < 0.93 ? 1 : 0); ph.push((j % rpv + 1) / rpv);
    }
    return [w, vein, ph];
  };
  const [wl, vl, pl] = half(3), [wr, vr, pr] = half(0);
  const [Y, v] = columns([0.24, 0.48, 0.72, 0.90, 1.0], wl, wr, s.map(x => 0.040 * (1 - 0.7 * x)));
  const veinS = s.map((x, i) => v.map(y => (y < 0 ? vl[i] : vr[i]) * (1 - 0.5 * Math.abs(y)) * (y !== 0 ? 1 : 0))), veinM = s.map(x => v.map(y => (y === 0 ? 1 : 0) * (1 - 0.4 * x)));
  const k1 = rnd.uniform(0.05, 0.16), k2 = rnd.uniform(0.0, 0.10);
  const Z = Y.map((row, i) => row.map((y, j) => { const av = Math.abs(v[j]), ph = v[j] < 0 ? pl[i] : pr[i]; return 0.036 * Math.sin(PI * ph) * 4 * av * (1 - av) - 0.028 * veinS[i][j] * (1 - av * av) - 0.042 * veinM[i][j] + k1 * Math.abs(y) - k2 * y * y / W; }));
  const r0 = rad(rnd.uniform(-20, 20)), r1 = rad(rnd.uniform(-14, 14));
  geo.grid(sweep(C, T, s.map(x => r0 + r1 * x), Y, Z, 0.8), false, { shade: shadeOf(veinM, veinS, 0.16, 0.12), leafid: lid, tau: tauOf(veinM, veinS, 1.3, 0.6), vein: veinOf(veinM, veinS) });
  return { veins: nv };
}
const leafStalk = (geo, p0, p1, d0, lid, r = 0.05) => tube(geo, quadBez(p0, madd(p0, d0, 0.45 * len(sub(p1, p0))), p1, lin(0, 1, 10)), r, 6, { shade: 0.70, leafid: lid, tau: 3.0 });

export const CHERRY = [   // lean, bend and length of the twig; side twigs (position, side, angle, length, bend); fork = two leaders
  { lean: -5, bend: 14, L: 24.5, side: [[0.15, -1, 56, 14.5, -12], [0.30, 1, 52, 14.0, 14], [0.52, -1, 46, 10.0, -10], [0.68, 1, 44, 8.0, 8]] },
  { lean: 13, bend: -26, L: 17.0, side: [[0.30, 1, 50, 13.0, 18], [0.42, -1, 58, 14.0, -18], [0.74, 1, 56, 8.5, 10]], fork: [24, 9.5] },
  { lean: 4, bend: -12, L: 20.5, side: [[0.24, -1, 62, 10.5, -14], [0.42, 1, 58, 10.0, 12], [0.66, -1, 48, 6.5, -8]] },
  { lean: -11, bend: 26, L: 19.0, side: [[0.20, -1, 58, 9.5, -16], [0.34, 1, 62, 10.5, 14], [0.60, -1, 50, 7.0, -10]] },
];
/** Cells 0 and 1: a dark twig in bloom, an umbel of blossoms on thin stalks at every node. Cells 2 and 3: the same kind of twig
 *  in leaf, one leaf to a node on alternate sides. bare: winter (spurs with fat buds; leaf twigs with short shoots). */
export function cherrySpray(geo, rnd, cw, ch, v, rich = 0, bare = false, sp = CHERRY[v % 4], bloom = v % 4 < 2) {
  const box = cellBox(cw, ch), ids = new Ids(rnd.random()), laid = [], K = bare ? 2.0 : 1.0;
  const umbel = (p, hd, n) => {
    const o = madd(p, heading(hd, rnd.uniform(0.1, 0.7)), rnd.uniform(0.25, 0.5) * (bare ? 2.2 : 1));
    tube(geo, [p, mul(add(p, o), 0.5), o], [0.075 * K, 0.065 * K, 0.06 * K], 6, { wood: 1.0, shade: 0.44, tau: 0.0 });   // the spur
    for (let k = 0; k < 3; k++) bud(geo, madd(o, heading(hd), -0.08), heading(hd + rad(rnd.uniform(-70, 70)), rnd.uniform(0.0, 0.9)), 0.30 * (bare ? 1.6 : 1), 0.07 * (bare ? 1.45 : 1), 6, { wood: 1.0, shade: 0.50, tau: 0.0 });
    if (bare) return;                                               // winter: the spur and its cluster of fat flower buds
    for (let k = 0; k < n; k++) {
      const kind = rnd.choiceP([0.48, 0.31, 0.12, 0.09]), closed = rnd.random() < 0.09, D = rnd.uniform(3.0, 3.5); let best = null;   // face-on, three-quarter, side-on, from behind
      for (let a = 0; a < 12; a++) {                                // candidate poses: the one overlapping its neighbours least wins
        const ph = hd + rad(rnd.uniform(-85, 85)), Lp = rnd.uniform(1.7, 2.3); let pe, ax;
        if (kind === 3) { pe = -rad(rnd.uniform(5, 30)); ax = heading(ph + rad(rnd.uniform(-40, 40)), -rad(rnd.uniform(30, 65))); }
        else if (kind === 2) { pe = rad(rnd.uniform(0, 30)); ax = heading(ph + rad(rnd.uniform(-25, 25)), rad(rnd.uniform(2, 22))); }
        else if (kind === 1) { pe = rad(rnd.uniform(10, 45)); ax = heading(ph + rad(rnd.uniform(-30, 30)), rad(rnd.uniform(32, 58))); }
        else { pe = rad(rnd.uniform(20, 60)); ax = unit(madd([0, 0, 1], heading(ph + rad(rnd.uniform(-60, 60))), rnd.uniform(0, 0.35))); }
        const b = madd(o, heading(ph, pe), Lp), c = madd(b, ax, 0.5), rp = closed ? 0.3 : 0.5 * D * (0.5 + 0.5 * Math.abs(ax[2])), ctr = [c[0] + (closed ? 0 : 0.12 * D) * ax[0], c[1] + (closed ? 0 : 0.12 * D) * ax[1]];
        let cost = 0; for (const q of laid) cost += Math.max(0, 0.8 * (rp + q[2]) - Math.hypot(ctr[0] - q[0], ctr[1] - q[1])) ** 2;
        const far = rp + 0.3; cost += 30 * (Math.max(0, box[0] - ctr[0] + far) + Math.max(0, ctr[0] + far - box[1]) + Math.max(0, box[2] - ctr[1] + far) + Math.max(0, ctr[1] + far - box[3])) ** 2;
        if (!best || cost < best[0]) best = [cost, ph, pe, Lp, ax, b, c, ctr, rp];
      }
      let [, ph, pe, Lp, ax, b, c, ctr, rp] = best; const lid = ids.next(), mk = geo.mark();
      if (closed) { Lp *= 0.75; b = madd(o, heading(ph, pe), Lp); ax = unit(madd(heading(ph, pe), ax, 0.4)); }
      tube(geo, bezier(o, madd(o, heading(ph, pe), 0.5 * Lp), madd(b, ax, -0.6), b, lin(0, 1, 9)), 0.024, 5, { wood: 1.0, shade: 0.52, tau: 0.0 });
      if (closed) cherryBud(geo, rnd, b, ax, lid); else cherryFlower(geo, rnd, c, ax, D, lid);
      if (!geo.fits(mk, box)) { geo.rollback(mk); continue; }
      laid.push([ctr[0], ctr[1], rp]);
    }
  };
  const leaf = (node, t, sd) => {
    if (bare) return;
    let best = null;
    for (let a = 0; a < 16; a++) {
      const hd = t + (sd ? sd * rad(rnd.uniform(38, 112)) : rad(rnd.uniform(-14, 14))), Lp = rnd.uniform(1.6, 2.3), bh = hd + (sd || rnd.choice([-1, 1])) * rad(rnd.uniform(-24, 14));
      const L = rnd.uniform(8.4, 11.0), k = rnd.uniform(0.48, 0.55), end = madd(node, heading(hd), Lp), d = heading(bh);
      const pts = [[0.22, 0.40], [0.48, 0.44], [0.74, 0.28], [1.0, 0.06]].map(([f, r]) => [[end[0] + f * L * d[0], end[1] + f * L * d[1]], r * k * L]);
      let cost = 0; for (const [c, r] of pts) for (const q of laid) cost += Math.max(0, r + q[2] - Math.hypot(c[0] - q[0], c[1] - q[1])) ** 2;
      let out = 0; for (const [c, r] of pts) out += Math.max(0, box[0] - c[0] + r) + Math.max(0, c[0] + r - box[1]) + Math.max(0, box[2] - c[1] + r) + Math.max(0, c[1] + r - box[3]);
      cost += 30 * out ** 2;
      if (!best || cost < best[0]) best = [cost, hd, bh, Lp, L, k, end, pts];
    }
    const [, hd, bh, , L, k, end, pts] = best, lid = ids.next(), o = [end[0], end[1], rnd.uniform(0.2, 2.4)];
    let ok = false;
    for (let a = 0; a < 7; a++) {                                    // a leaf that would leave the cell is made shorter, down to 8 cm
      const La = Math.max(8.0, L * 0.95 ** a), mk = geo.mark();
      cherryLeaf(geo, rnd, o, bh, rnd.uniform(-0.06, 0.2), La, Math.min(k * La, 6.0), lid, sd || 1);
      if (geo.fits(mk, box)) { ok = true; break; }
      geo.rollback(mk);
    }
    if (!ok) return;
    leafStalk(geo, node, o, heading(hd, 0.15), lid); for (const [c, r] of pts) laid.push([c[0], c[1], r]);
  };
  const twig = (p0, th0, L, bend, r0, r1, level, side = [], fork = null) => {
    L = Math.min(L, boxReach(box, p0, th0 + 0.6 * bend) - (bare ? 1.0 : bloom ? 2.6 : 4.0));   // room for the flowers or leaves at its tip
    if (L < 2.5) return;
    const n = Math.max(10, Math.floor(L * 1.5)), s = lin(0, 1, n), [C] = ribbon(p0, th0, rnd.uniform(-0.03, 0.04), L, s, bend, 0, 1.3);
    const at = q => [interp(q, s, C), th0 + bend * q ** 1.3];
    // (a gap of at least 3 mm: a rich enough spray, or a shape's gap of 0, would otherwise never move on)
    const gap = Math.max(0.3, (sp.gap ?? (bloom ? 1.7 : 1.2)) - 0.1 * rich), qs = [], guard = loopGuard('cherry: buds along a twig', GEO_LIMITS.builder);
    for (let q = level === 0 ? 2.6 : 1.5; q < L - 0.8; q += gap) { guard(); qs.push(q); }
    const qn = qs.map(q => (q + rnd.uniform(-0.3, 0.3)) / L);
    const swell = s.map(x => qn.reduce((t, q) => t + Math.exp(-(((x - q) * L / 0.22) ** 2)), 0));
    tube(geo, C, s.map((x, i) => (r0 + (r1 - r0) * x) * (1 + 0.3 * swell[i]) * (level ? K : 1.0 + 0.5 * (K - 1))), 8, { wood: 1.0, shade: s.map((x, i) => 0.46 + 0.04 * Math.sin(x * L * 8.0) - 0.05 * swell[i]), tau: 0.0 });
    for (const [q, sd, ang, Ls, bd] of side) { const [p, t] = at(q); twig(p, t + sd * rad(ang), Ls, rad(bd), Math.max(0.72 * (r0 + (r1 - r0) * q), 0.08), 0.055, level + 1); }
    qn.forEach((q, j) => {
      const [p, t] = at(q), sd = (j + level) % 2 ? 1 : -1;
      if (bloom) umbel(p, t + sd * rad(rnd.uniform(35, 95)), rnd.integers(3, 6));
      else if (bare && level < 3 && rnd.random() < 0.45) twig(p, t + sd * rad(rnd.uniform(40, 66)), rnd.uniform(2.6, 5.5), -sd * rad(rnd.uniform(0, 16)), 0.06, 0.04, 3);   // a short shoot
      else { leaf(p, t, sd); bud(geo, madd(p, heading(t + sd * 1.2), 0.05), heading(t + sd * 0.6, 0.2), 0.34 * (bare ? 1.5 : 1), 0.06 * (bare ? 1.4 : 1), 6, { wood: 1.0, shade: 0.5, tau: 0.0 }); }
    });
    const [p, t] = at(1.0);
    if (fork) { for (const sd of [-1, 1]) twig(p, t + sd * rad(fork[0] + rnd.uniform(-4, 4)), fork[1] * rnd.uniform(0.94, 1.04), -sd * rad(rnd.uniform(6, 16)), r1 * 1.05, 0.055, level + 1); return; }
    if (bloom) umbel(p, t, 5);
    else { leaf(p, t, 0); bud(geo, p, heading(t, 0.1), 0.5 * (bare ? 1.7 : 1), 0.075 * (bare ? 1.7 : 1), 7, { scales: 0.03, wood: 1.0, shade: 0.5, tau: 0.0 }); }
  };
  twig([0, stemAt(ch) + 0.05, 0], rad(sp.lean), sp.L, rad(sp.bend), 0.20, 0.075, 0, sp.side, sp.fork ?? null);
}
export const PETALS = [   // width / length, notch, cupping, hollow, edge wave, lopsidedness; lean, tilt back and roll in degrees
  { asp: 0.88, notch: 0.10, cup: 0.10, hollow: 0.20, wave: 0.015, skew: 0.02, lean: -3, tilt: 6, roll: 4 },
  { asp: 0.80, notch: 0.17, cup: 0.18, hollow: 0.55, wave: 0.030, skew: -0.04, lean: 5, tilt: 10, roll: -16 },
  { asp: 0.93, notch: 0.07, cup: 0.34, hollow: 0.35, wave: 0.010, skew: 0.02, lean: 2, tilt: 12, roll: 6 },
  { asp: 0.85, notch: 0.13, cup: 0.14, hollow: 0.10, wave: 0.060, skew: 0.07, lean: -6, tilt: 4, roll: 10 },
];
/** One cherry petal face-on (fallen and falling petals): its base at the bottom-centre, 80% of the cell high. */
export function petalSingle(geo, rnd, cw, ch, v, rich = 0, st = PETALS[v % 4]) {
  const lid = [0.18, 0.62, 0.40, 0.86][v % 4], [P0, t, u] = petalMesh(rnd, 1.0, { ...st, ridge: 0.004, nr: 40, nc: 81 });
  const R = mm(leafMatrix(rad(st.lean), rad(st.tilt), 0), rotAxis([0, 1, 0], rad(st.roll)));
  const P = P0.map(row => row.map(q => mv(R, q))), lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const row of P) for (const q of row) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], q[k]); hi[k] = Math.max(hi[k], q[k]); }
  const foot = [0, 1, 2].map(k => P[0].reduce((a, q) => a + q[k], 0) / P[0].length), sc = Math.min(0.80 * ch / (hi[1] - lo[1]), 0.84 * cw / (hi[0] - lo[0]));
  geo.grid(P.map(row => row.map(q => [(q[0] - foot[0]) * sc, (q[1] - lo[1]) * sc + stemAt(ch) + 0.03, (q[2] - lo[2]) * sc + 0.1])), false, { shade: petalShade(t, u, 0.035), leafid: lid, wood: PETAL, tau: petalTau(t).map(x => Array(u.length).fill(x)) });
}

// ====================================================================== satsuki azalea in flower
/** One open azalea flower facing along axis (c: the centre of its mouth): a funnel cut into five rounded, ruffled lobes, the
 *  upper one speckled, five long curved stamens and a longer style turning up at their tips. */
export function azaleaFlower(geo, rnd, c, axis, D, lid, spin = 0) {
  const M = flowerFrame(axis, spin), nr = 28, nc = 160, R0 = 0.5 * D, depth = 0.42 * D, f = rnd.uniforms(0, 6.28, 6);
  const rho = lin(0, 1, nr), phi = Array.from({ length: nc }, (_, j) => j * 2 * PI / nc);
  const P = [], shade = [];
  for (let i = 0; i < nr; i++) {
    const row = [], sr = [];
    for (let j = 0; j < nc; j++) {
      const ph = phi[j], k = Math.round((ph - PI / 2) / (2 * PI / 5)), u = (ph - PI / 2 - k * 2 * PI / 5) / (PI / 5), upper = (((k % 5) + 5) % 5) === 0;   // u: -1..1 across each lobe
      const rim = R0 * (1 - 0.30 * Math.abs(u) ** 3.2) * (0.97 + 0.03 * Math.sin(ph + f[0]) + 0.02 * Math.sin(2 * ph + f[1]) + 0.012 * Math.sin(13 * ph + f[2]));
      const r = rim * rho[i] ** 1.5 + 0.10 * (1 - rho[i]) * Math.min(rho[i] / 0.06, 1) + 0.003;   // closed at the foot: the throat is petal all the way down
      const ruffle = Math.sin(4.5 * PI * u + f[3] + 1.7 * k) + 0.5 * Math.sin(9.3 * PI * u + f[4] + 2.3 * k);
      const Z = -depth * (1 - rho[i]) ** 1.7 - 0.05 * D * rho[i] ** 5 + 0.030 * D * rho[i] ** 3 * ruffle - 0.022 * D * rho[i] ** 2 * Math.exp(-((u / 0.10) ** 2));
      row.push(add(mv(M, [r * Math.cos(ph), r * Math.sin(ph), Z]), c));
      const patch = (Math.exp(-((u / 0.62) ** 4)) * (upper ? 1 : 0) + 0.25 * Math.exp(-(((Math.abs(u) - 1) / 0.35) ** 2)) * (Math.abs(Math.sin(ph) - 0.6) < 0.45 ? 1 : 0) * (upper ? 0 : 1)) * sstep(0.28, 0.40, rho[i]) * (1 - sstep(0.60, 0.80, rho[i]));
      const speck = rnd.random() < 0.42 ? 1 : 0;
      sr.push((0.60 + 0.21 * sstep(0.22, 0.68, rho[i]) - 0.035 * Math.exp(-((u / 0.05) ** 2)) * rho[i]) * (1 - patch * (0.10 + 0.34 * speck)));
    }
    P.push(row); shade.push(sr);
  }
  geo.grid(P, true, { shade, leafid: lid, wood: PETAL, tau: rho.map(x => 1 + 0.5 * (1 - sstep(0.2, 0.6, x))) });
  const s = [...lin(0, 0.93, 10), 0.95, 0.975, 1.0], g = D / 4.5;
  for (let j = 0; j < 6; j++) {                                     // five stamens, then the style
    const style = j === 5, x = (style ? rnd.uniform(-0.12, 0.12) : (j - 2) * 0.30 * rnd.uniform(0.8, 1.2)) * g, up = rnd.uniform(0.9, 1.1);
    const tip = style ? [1.05 * x, -0.85 * g, 1.90 * g] : [1.1 * x, -0.72 * g * up, rnd.uniform(1.05, 1.40) * g];
    const C = bezier([0.03 * (j - 2.5), 0, -0.8 * depth], [0.3 * x, -0.5 * g, -0.5 * g], add(tip, [-0.1 * x, -0.55 * g, -0.50 * g]), tip, s).map(q => add(mv(M, q), c));
    if (style) tube(geo, C, [...Array(10).fill(0.027), 0.040, 0.060, 0.045], 5, { shade: [...Array(10).fill(0.88), 0.62, 0.48, 0.48], leafid: lid, wood: PETAL, tau: 0.0 });
    else tube(geo, C, [...Array(10).fill(0.021), 0.050, 0.058, 0.045], 5, { shade: [...Array(10).fill(0.92), 0.42, 0.36, 0.36], leafid: lid, wood: PETAL, tau: 0.0 });
  }
}
export const BLOOM = [   // flowers (x, y, height of the mouth, cm; width; tilt away from the viewer and its direction, degrees); leafy shoots; buds
  { flowers: [[-1.75, 6.15, 3.3, 4.6, 14, -40], [1.75, 5.45, 2.2, 4.8, 16, 60], [-0.45, 2.80, 4.4, 4.7, 12, 170]], whorls: 7, buds: 0 },
  { flowers: [[-1.45, 5.90, 2.2, 5.0, 12, -30], [1.50, 3.20, 3.4, 5.0, 15, 120]], whorls: 8, buds: 2 },
  { flowers: [[1.75, 6.20, 3.4, 4.6, 12, 30], [-1.85, 4.95, 2.0, 4.4, 30, -75], [0.95, 2.75, 4.5, 4.7, 14, 150]], whorls: 7, buds: 0 },
  { flowers: [[0.85, 6.20, 2.2, 4.8, 10, 10], [-1.55, 4.00, 4.4, 4.6, 20, -110], [1.35, 2.75, 3.3, 4.5, 16, 140]], whorls: 7, buds: 1 },
];
/** The azalea shoot in flower: two or three shoots end in an open flower above a flatter rosette; leafy shoots fill the gaps. */
export function azaleaBloom(geo, rnd, cw, ch, v, rich = 0, sp = BLOOM[v % 4]) {
  const box = cellBox(cw, ch), ids = new Ids(rnd.random()), tips = [], sy = ch / 9;   // (the table is laid out for a 9 cm cell)
  const pokes = mk => {                                              // anything added since mk comes up through a flower's corolla?
    for (let i = mk[0]; i < geo.co.length; i += 3) {
      const p = [geo.co[i], geo.co[i + 1], geo.co[i + 2]];
      for (const [, c, ax, D] of tips) {
        const F = flowerFrame(ax), d3 = sub(p, c), q = [F[0][0] * d3[0] + F[1][0] * d3[1] + F[2][0] * d3[2], F[0][1] * d3[0] + F[1][1] * d3[1] + F[2][1] * d3[2], F[0][2] * d3[0] + F[1][2] * d3[1] + F[2][2] * d3[2]];
        const d = Math.hypot(q[0], q[1]) / (0.5 * D);
        if (d < 0.97 && q[2] > -0.42 * D * (1 - Math.min(d, 1) ** (1 / 1.5)) ** 1.7 - 0.15) return true;
      }
    }
    return false;
  };
  const whorl = (c, tx, ty, n, Lmax, elmax = 58, tip = true, stand = 0.17) => {
    const axis = unit([tx, ty, 1.0]), ex = unit(cross([0, 1, 0], axis)), ey = cross(axis, ex), a0 = rnd.uniform(0, 6.28);
    for (let k = 0; k < n; k++) {
      const f = k / n, az = a0 + k * 2.39996 + rnd.uniform(-0.2, 0.2), el = rad(6 + elmax * f ** 1.5 + rnd.uniform(-5, 5)), rdir = add(mul(ex, Math.cos(az)), mul(ey, Math.sin(az)));
      const d = add(mul(rdir, Math.cos(el)), mul(axis, Math.sin(el))), th = Math.atan2(d[0], d[1]), e = Math.asin(clamp(d[2], -1, 1));
      const L0 = clamp(Lmax * (1 - 0.36 * f ** 1.4) * rnd.uniform(0.92, 1.06), 2.0, 3.5), p = add(add(c, mul(rdir, 0.10)), mul(axis, 0.035 * k)), lid = ids.next(); let eo = 0;
      for (let a = 0; a < 8; a++) {                                  // a leaf that would leave the cell stands up; one through a flower lies flatter
        const L = Math.max(2.0, L0 * 0.93 ** a), W = clamp(L * rnd.uniform(0.28, 0.35), 0.7, 1.2), mk = geo.mark(), st = lin(0, 1, 3).map(x => madd(p, d, x * 0.22));
        tube(geo, st, [0.034, 0.030, 0.030], 5, { shade: 0.70, leafid: lid, tau: 3.0 });
        azaleaLeaf(geo, rnd, st[2], th, clamp(e + eo, -0.35, 1.25), L, W, lid);
        const poke = pokes(mk);
        if (geo.fits(mk, box) && !poke) break;
        geo.rollback(mk); eo += poke ? -0.22 : stand;
      }
    }
    if (tip) bud(geo, add(c, mul(axis, 0.03 * n - 0.1)), axis, 0.5, 0.11, 7, { scales: 0.03, wood: 1.0, shade: 0.80, tau: 0.0 });
    return axis;
  };
  const base = [0, stemAt(ch) + 0.12, -0.6];
  for (const [fx, fy, fz, D, tilt, taz] of sp.flowers) {             // the shoot of each flower ends below it
    const ax = unit(add(mul(heading(rad(taz)), Math.sin(rad(tilt))), [0, 0, Math.cos(rad(tilt))])), c = [fx * sy, fy * sy, fz * sy], w = madd(c, ax, -(0.42 * D * sy + 0.8)); w[2] = -0.4;
    tips.push([w, c, ax, D * sy]);
  }
  const main = tips[0][0], fork = madd(base, sub(main, base), rnd.uniform(0.25, 0.4)), cs = tips.map(t => t[0]);
  for (let k = 0; k < sp.whorls + rich; k++) {
    let best = -1, bj = null;
    for (let j = 0; j < 80; j++) { const x = rnd.uniform(box[0] + 1.0, box[1] - 1.0), y = rnd.uniform(box[2] + 1.1, box[3] - 1.0), dm = Math.min(...cs.map(c => Math.hypot(x - c[0], y - c[1]))); if (dm > best) { best = dm; bj = [x, y]; } }
    cs.push([bj[0], bj[1], -rnd.uniform(0.7, 2.0)]);
  }
  cs.slice(tips.length).forEach((c, i) => {
    azStem(geo, rnd, fork, c, 0.07, 0.05); const budded = i < sp.buds;
    const axis = whorl(c, rnd.uniform(-0.35, 0.35) + 0.08 * (c[0] - main[0]), rnd.uniform(-0.3, 0.3) + 0.08 * (c[1] - main[1]), rnd.integers(9, 14), rnd.uniform(2.6, 3.3), 58, !budded);
    if (budded) {                                                    // a flower bud about to open: pointed, petal-coloured, in its small calyx
      const lid = ids.next();
      for (let a = 0; a < 6; a++) {
        const d = unit(madd(axis, heading(rnd.uniform(0, 2 * PI)), 0.9)), mk = geo.mark();
        bud(geo, madd(c, axis, 0.1), d, rnd.uniform(1.8, 2.2), 0.30, 10, { wood: PETAL, shade: 0.64, leafid: lid, tau: 3.0 });
        bud(geo, madd(c, axis, 0.05), d, 0.7, 0.21, 7, { wood: 1.0, shade: 0.62, leafid: lid, tau: 0.0 });
        if (geo.fits(mk, box) && !pokes(mk)) break;
        geo.rollback(mk);
      }
    }
  });
  azStem(geo, rnd, base, fork, 0.11, 0.095);
  for (const [w, c, ax, D] of tips) {
    azStem(geo, rnd, fork, w, 0.095, 0.07); whorl(w, 0.5 * ax[0], 0.5 * ax[1], rnd.integers(11, 15), 3.4, 26.0, false, 0.0);
    tube(geo, lin(0, 1, 5).map(x => madd(w, sub(madd(c, ax, -0.43 * D), w), x)), [0.07, 0.06, 0.06, 0.08, 0.10], 6, { wood: 1.0, shade: 0.60, tau: 0.0 });   // stalk and calyx
    const lid = ids.next(), spin = rad(rnd.uniform(-14, 14));
    for (let a = 0; a < 6; a++) {                                    // a flower that would leave the cell is made a little smaller
      const mk = geo.mark(); azaleaFlower(geo, rnd, c, ax, D * 0.97 ** a, lid, spin);
      if (geo.fits(mk, box)) break;
      geo.rollback(mk);
    }
  }
}

// ====================================================================== Japanese cedar (Cryptomeria japonica)
/** One branchlet along C: a green core clothed in awl-shaped needles in a spiral, each leaving forward and curving back toward
 *  the shoot, shorter at both ends (each a three-sided spike along the chord of its curve). woody: the first part is bare wood. */
export function cedarRope(geo, rnd, C, T, lid, { r0 = 0.20, perCm = 8.0, lmax = 1.35, fresh = 0, woody = 0 } = {}) {
  const arc = [0]; for (let i = 1; i < C.length; i++) arc.push(arc[i - 1] + len(sub(C[i], C[i - 1])));
  const Lr = arc[arc.length - 1], sq = arc.map(a => a / Lr);
  let kw = 0; if (woody > 0) { while (kw < sq.length && sq[kw] < woody) kw++; }
  if (kw >= 2) tube(geo, C.slice(0, kw + 1), sq.slice(0, kw + 1).map(q => r0 * (1.5 - 0.5 * q)), 6, { wood: 1.0, shade: arc.slice(0, kw + 1).map(a => 0.50 + 0.06 * Math.sin(a * 5.0)), tau: 0.0 });
  if (C.length - kw >= 2) tube(geo, C.slice(kw), sq.slice(kw).map(q => r0 * (1 - 0.5 * q)), 5, { shade: sq.slice(kw).map(q => 0.58 + 0.06 * q + fresh), leafid: lid, tau: 2.0 });
  const m0 = Math.max(10, Math.floor(Lr * perCm)), pts = [], quads = [], sh = [];
  for (let i = 0; i < m0; i++) {
    const q = (i + rnd.uniform(0.15, 0.85)) / m0; if (q <= 0.6 * woody) continue;
    const base = interp(q, sq, C), t = unit(interp(q, sq, T)), az = i * 2.39996 + rnd.uniform(-0.4, 0.4);
    const e1 = unit(cross(t, [0, 0, 1])), e2 = cross(t, e1), radial = add(mul(e1, Math.cos(az)), mul(e2, Math.sin(az)));
    const Ln = clamp(lmax * (0.50 + 0.50 * Math.sin(PI * q ** 0.7) ** 0.6) * rnd.uniform(0.8, 1.1), 0.6, 1.5);
    const th0 = rad(rnd.uniform(24, 42)), th1 = Math.max(th0 - rad(rnd.uniform(18, 32)), -0.08), wN = rnd.uniform(0.125, 0.150), sj = rnd.uniform(-0.04, 0.04);
    if (radial[2] <= -0.35) continue;                               // those behind the shoot are never seen
    const D = [0, 0.5, 1].map(k => { const th = th0 + (th1 - th0) * k; return add(mul(t, Math.cos(th)), mul(radial, Math.sin(th))); });
    const foot = madd(base, radial, 0.8 * r0), tip = madd(madd(foot, add(D[0], D[1]), 0.25 * Ln), add(D[1], D[2]), 0.25 * Ln);
    const tang = cross(t, radial), nrm = cross(unit(sub(tip, foot)), tang), o = pts.length;
    for (const [end, wk] of [[foot, 1.0], [tip, 0.10]]) for (let a = 0; a < 3; a++) { const an = a * 2 * PI / 3; pts.push(add(end, add(mul(tang, wN * wk * Math.cos(an)), mul(nrm, wN * wk * Math.sin(an))))); }
    for (let a = 0; a < 3; a++) { const b = (a + 1) % 3; quads.push([o + a, o + b, o + 3 + b, o + 3 + a]); }
    const s0 = 0.63 + fresh + sj; sh.push(s0, s0, s0, s0 + 0.13, s0 + 0.13, s0 + 0.13);
  }
  if (pts.length) geo.add(pts, quads, { shade: sh, leafid: lid, tau: 1.0, tube: 1 });
}
export const CEDAR = [   // lean, bend and length of the branch; side branches' angles at its base and top; droop (degrees); fork = two leaders
  { lean: -3, bend: 8, L: 47.0, spread: [92, 42], droop: 42, dens: 3 },
  { lean: 10, bend: -18, L: 46.0, spread: [88, 44], droop: 50, dens: 3 },
  { lean: 2, bend: 4, L: 22.0, spread: [94, 46], droop: 44, fork: [24, 27.0], dens: 0 },
  { lean: -8, bend: 20, L: 45.0, spread: [96, 46], droop: 62, dens: 3 },
];
/** A cedar branch from the bottom-centre with side branches on alternate sides, each carrying rope-like branchlets that carry
 *  shorter ones, all turning down toward their tips. One leaf id per branchlet, shared with the short ones it carries. */
export function cedarPlume(geo, rnd, cw, ch, v, rich = 0, sp = CEDAR[v % 4]) {
  const box = cellBox(cw, ch, 1.2), ids = new Ids(rnd.random()); rich += sp.dens;
  const inside = (C, pad) => C.every(p => p[0] > box[0] + pad && p[0] < box[1] - pad && p[1] > box[2] && p[1] < box[3] - pad);
  const rope = (p0, th, el, L, level, lid = null) => {
    const sg = Math.abs(Math.sin(th)) > 0.12 ? (Math.sin(th) >= 0 ? 1 : -1) : rnd.choice([-1, 1]);
    const dr = rad(sp.droop * rnd.uniform(0.6, 1.3)) * (level < 3 ? 1.0 : 0.6), eld = rad(rnd.uniform(-14, 8)), up = rad(level === 1 ? rnd.uniform(8, 28) : rnd.uniform(0, 14));
    const edge = rnd.uniform(0.0, 3.0); let C = null, s, ths, els, T;
    for (let a = 0; a < 9; a++) {                                    // a branchlet that would leave the cell is made shorter
      s = lin(0, 1, Math.max(5, Math.floor(L / 0.7) + 2)); ths = s.map(x => th + sg * ((up + dr) * x ** 2.6 - up * x ** 0.8)); els = s.map(x => el + eld * x ** 1.5);   // sweeps up, then droops
      T = s.map((_, i) => [Math.sin(ths[i]) * Math.cos(els[i]), Math.cos(ths[i]) * Math.cos(els[i]), Math.sin(els[i])]);
      const Cc = [p0.slice()]; for (let i = 1; i < s.length; i++) Cc.push(madd(Cc[i - 1], add(T[i - 1], T[i]), (s[i] - s[i - 1]) * L * 0.5));
      if (inside(Cc.slice(1), edge)) { C = Cc; break; }
      L *= 0.8;
    }
    if (!C || L < 1.8) return;
    lid = lid ?? ids.next();                                         // the shortest branchlets share the id of the one that carries them
    cedarRope(geo, rnd, C, T, lid, { r0: 0.24 - 0.02 * level, fresh: 0.03 * (level - 2), woody: level === 1 ? 0.15 : 0 });
    if (level >= 3) return;
    let d = level === 1 ? 1.2 : 1.5, j = rnd.integers(0, 2);
    while (d < L - 1.0) {
      const q = d / L, p = interp(q, s, C), side = j % 2 ? 1 : -1, Lc = ((level === 1 ? 6.5 + 7.0 * (1 - q) : 3.2 + 3.5 * (1 - q))) * rnd.uniform(0.7, 1.2);
      rope(p, interp1(q, s, ths) + side * rad(rnd.uniform(24, 52)), interp1(q, s, els) + rad(rnd.uniform(-25, 25)), Lc, level + 1, level === 2 ? lid : null);
      d += Math.max(0.4, (level === 1 ? 1.8 : 2.0) - 0.1 * rich) * rnd.uniform(0.7, 1.3); j++;
    }
  };
  const branch = (p0, th0, L, bend, r0, r1, bare) => {
    const s = lin(0, 1, 40), [C, T] = ribbon(p0, th0, 0, L, s, bend, 0, 1.4, 1.0), kb = Math.floor(bare * 39);
    tube(geo, C.slice(0, kb + 1), s.slice(0, kb + 1).map(x => r0 + (r1 - r0) * x), 8, { wood: 1.0, shade: s.slice(0, kb + 1).map(x => 0.50 + 0.06 * Math.sin(x * L * 2.2)), tau: 0.0 });
    if (kb < 37) cedarRope(geo, rnd, C.slice(kb), T.slice(kb), ids.next(), { r0: r1 });
    let d = 3.0, j = rnd.integers(0, 2);
    while (d < L - 1.0) {
      const q = d / L, p = interp(q, s, C), side = j % 2 ? 1 : -1, tq = th0 + bend * q ** 1.4, a = sp.spread[0] + (sp.spread[1] - sp.spread[0]) * q + rnd.uniform(-13, 13);
      rope(p, tq + side * rad(a), rad(rnd.uniform(-20, 20)), 26.0 * (1 - 0.45 * q ** 1.6) * rnd.uniform(0.72, 1.1), 1);
      if (d > 6.0) rope(add(p, [0, 0, 0.3]), tq - side * rad(rnd.uniform(6, 34)), rad(rnd.uniform(14, 42)), rnd.uniform(7.0, 13.0), 2);   // one lying over the branch, toward the viewer
      d += Math.max(0.4, 1.9 - 0.1 * rich) * rnd.uniform(0.72, 1.25); j++;
    }
    return [C[39], th0 + bend];
  };
  const fork = sp.fork, [tip, th] = branch([0, stemAt(ch) + 0.18, 0], rad(sp.lean), sp.L, rad(sp.bend), 0.50, fork ? 0.34 : 0.24, fork ? 1.0 : 0.55);
  if (fork) for (const side of [-1, 1]) branch(tip, th + side * rad(fork[0] + rnd.uniform(-3, 3)), fork[1] * rnd.uniform(0.95, 1.05), -side * rad(rnd.uniform(4, 12)), 0.34, 0.2, 0.45);
}

// ====================================================================== desert sprays (the desertplant op's cards)
// One atlas for all of them: every cell 20 x 20 cm, the stem at the bottom-centre; each drawn at the scale its card shows it
// in a plant (a creosote card is about 16 cm across, a palo verde card 30, a mesquite card 34, a brittlebush card 15, an
// ocotillo card 11), so leaves come out their real size.
/** A simple blade from p0 at heading th (in the picture) and elevation el: length L, width W, outline w(t) (0..1). */
function desertBlade(geo, rnd, p0, th, el, L, W, lid, { outline = t => Math.sin(Math.PI * Math.min(1, t * 1.02)) ** 0.8, arc = 0, droop = -0.2, cup = 0.25, shade = 0.72, nu = 12 } = {}) {
  const s = lin(0, 1, nu), [C, T] = ribbon(p0, th, el, L, s, arc, droop, 1, 1.4);
  const w = s.map(x => Math.max(0.5 * W * outline(x), x < 0.05 ? 0.02 : 0.003));
  const [Y, v] = columns([0.55, 1.0], w, w, 0.015);
  const veinM = s.map(() => v.map(x => (x === 0 ? 1 : 0))), veinS = s.map(() => v.map(() => 0));
  const Z = Y.map(row => row.map(y => -cup * y * y / Math.max(0.1, W)));
  geo.grid(sweep(C, T, rnd.uniform(-0.3, 0.3), Y, Z, 0.2), false, { shade: shadeOf(veinM, veinS, 0.1 + 0.0 * shade, 0, shade), leafid: lid, tau: tauOf(veinM, veinS, 0.6, 0), vein: veinOf(veinM, veinS) });
}
/** A twig along points C (cm), radii r0 -> r1; wood. dark: nodes darkened every `node` cm (creosote's swollen nodes). */
function desertTwig(geo, C, r0, r1, { node = 0, sides = 6, shade = 0.55 } = {}) {
  let acc = 0; const along = C.map((c, i) => (i ? (acc += len(sub(c, C[i - 1]))) : 0));
  tube(geo, C, C.map((_, i) => r0 + (r1 - r0) * i / (C.length - 1)), sides, { wood: 1.0, tau: 0, shade: along.map(a => shade * (node ? 1 - 0.55 * Math.max(0, 1 - Math.abs(((a / node) % 1) - 0.5) * 7) : 1)) });
}
/** A wandering polyline from p along heading th, n steps of L/n, turning by `turn` radians in all. */
function walk(rnd, p, th, L, n = 8, turn = 0, jitter = 0.08) {
  const C = [p.slice()]; let q = p, h = th;
  for (let i = 1; i <= n; i++) { h += turn / n + rnd.uniform(-jitter, jitter); q = add(q, [Math.sin(h) * L / n, Math.cos(h) * L / n, rnd.uniform(-0.04, 0.04)]); C.push(q); }
  return C;
}
// creosote bush: a zigzag twig with swollen dark nodes; at each node two opposite leaves, each two falcate leaflets joined at
// their base (bifoliate), dark olive and glossy; side twigs; leaves smaller and crowded toward the tips (scale 0.8)
export function creosoteSpray(geo, rnd, cw, ch, v, rich = 0) {
  const box = cellBox(cw, ch), ids = new Ids(rnd.random()), k = 1 / 0.8;
  const twig = (p, th, L, depth) => {
    const n = Math.max(4, Math.round(L / (1.3 * k))), C = [p.slice()]; let q = p, h = th;
    for (let i = 1; i <= n; i++) { h += (i % 2 ? 1 : -1) * 0.22 + rnd.uniform(-0.06, 0.06); q = add(q, [Math.sin(h) * L / n, Math.cos(h) * L / n, rnd.uniform(-0.05, 0.05)]); C.push(q); }
    desertTwig(geo, C, 0.09 * (depth ? 0.7 : 1), 0.04, { node: L / n, sides: 5, shade: 0.5 });
    for (let i = 1; i <= n; i++) {
      const c = C[i], t = i / n, d = unit(sub(C[i], C[i - 1])), hd = Math.atan2(d[0], d[1]), size = (1.45 - 0.5 * t) * k * rnd.uniform(0.85, 1.1) * (depth ? 0.9 : 1);
      for (const side of [-1, 1]) {
        const lid = ids.next(), a = hd + side * rnd.uniform(0.5, 1.0);
        for (const sp of [-1, 1]) desertBlade(geo, rnd, c, a + sp * 0.32, rnd.uniform(-0.4, 0.5), 0.85 * size, 0.42 * size, lid, { outline: x => Math.sin(Math.PI * Math.min(1, x * 1.05)) ** 0.7 * (1 - 0.25 * x), arc: sp * 0.35, nu: 8, shade: 0.66 + rnd.uniform(-0.04, 0.05) });
      }
      if (depth < 2 && i > 1 && i < n && rnd.random() < (depth ? 0.35 : 0.75) + 0.1 * rich) twig(c, hd + (i % 2 ? -1 : 1) * rnd.uniform(0.4, 0.75), L * rnd.uniform(0.35, 0.6), depth + 1);
    }
  };
  const lean = [0, -0.15, 0.12, 0.05][v % 4];
  twig([0, stemAt(ch), 0], lean, (box[3] - box[2]) * 0.92, 0);
}
// palo verde: stiff green twigs branching alternately at 30-45 degrees, each ending in a spine; sparse tiny leaves (pinnately
// compound, leaflets a few millimetres) at the nodes (scale 1.5)
export function paloverdeSpray(geo, rnd, cw, ch, v, rich = 0) {
  const box = cellBox(cw, ch), ids = new Ids(rnd.random()), k = 1 / 1.5;
  const twig = (p, th, L, r, depth) => {
    const C = walk(rnd, p, th, L, 8, rnd.uniform(-0.2, 0.2), 0.03);
    desertTwig(geo, C, r, r * 0.35, { sides: 5, shade: 0.62 });
    const n = Math.max(2, Math.round(L / 1.6));
    for (let i = 1; i < n; i++) {
      const c = C[Math.round(i / n * 8)], side = i % 2 ? 1 : -1, hd = th + side * rnd.uniform(0.5, 0.8);
      if (depth < 3 && rnd.random() < 0.85) twig(c, hd, L * rnd.uniform(0.42, 0.65), r * 0.68, depth + 1);
      // a small leaf: a short rachis with three to six pairs of leaflets
      if (rnd.random() < 0.55 + 0.1 * rich) {
        const lid = ids.next(), lh = th - side * rnd.uniform(0.4, 0.9), Lr = rnd.uniform(1.2, 2.2) * k, R = walk(rnd, c, lh, Lr, 4, 0, 0.05);
        desertTwig(geo, R, 0.035, 0.02, { sides: 4, shade: 0.66 });
        for (let j = 1; j <= 4; j++) for (const sp of [-1, 1]) desertBlade(geo, rnd, R[j], lh + sp * 1.1, 0.2, 0.42 * k * 1.5, 0.2 * k * 1.5, lid, { nu: 5, shade: 0.7 });
      }
    }
  };
  twig([0, stemAt(ch), 0], [0, 0.1, -0.1, 0.05][v % 4], (box[3] - box[2]) * 0.95, 0.24, 0);
}
// velvet mesquite: twice-pinnate leaves on a short spiny twig: a petiole forking into two (or four) pinnae, each with 12 to 20
// pairs of narrow leaflets; feathery, grey-green (scale 1.7)
export function mesquiteSpray(geo, rnd, cw, ch, v, rich = 0) {
  const box = cellBox(cw, ch), ids = new Ids(rnd.random()), k = 1 / 1.7, H = box[3] - box[2];
  const C = walk(rnd, [0, stemAt(ch), 0], [0, -0.1, 0.12, 0][v % 4], H * 0.35, 6, 0.1, 0.04);
  desertTwig(geo, C, 0.13, 0.08, { sides: 5, shade: 0.42 });
  const leafAt = (c, th) => {
    const lid = ids.next(), Lp = rnd.uniform(1.2, 2.0) * k * 1.4, P = walk(rnd, c, th, Lp, 3, 0, 0.03), f = P[P.length - 1];
    desertTwig(geo, P, 0.045, 0.04, { sides: 4, shade: 0.58 });
    const pairs = rnd.random() < 0.3 ? 2 : 1;
    for (let q = 0; q < pairs; q++) for (const side of [-1, 1]) {
      const ph = th + side * rnd.uniform(0.18, 0.4) * (q ? 2.2 : 1), Lpin = rnd.uniform(5, 8) * k * 1.6 * (q ? 0.8 : 1), R = walk(rnd, f, ph, Lpin, 12, side * rnd.uniform(-0.15, 0.25), 0.02);
      desertTwig(geo, R, 0.035, 0.018, { sides: 4, shade: 0.6 });
      for (let j = 1; j < R.length; j++) for (const sp of [-1, 1]) desertBlade(geo, rnd, R[j], ph + sp * rnd.uniform(1.0, 1.35), rnd.uniform(-0.1, 0.4), 0.66 * k * 1.6 * (1 - 0.3 * j / R.length), 0.27 * k * 1.6, lid, { nu: 5, shade: 0.7 + rnd.uniform(-0.03, 0.03), outline: x => Math.sin(Math.PI * Math.min(1, x * 1.05)) ** 0.5 });
    }
  };
  const nl = 2 + (v % 2) + (rich > 0 ? 1 : 0);
  for (let i = 0; i < nl; i++) { const c = C[Math.min(C.length - 1, 2 + i * 2)], th = (i % 2 ? 1 : -1) * rnd.uniform(0.2, 0.7) + rnd.uniform(-0.1, 0.1); leafAt(c, th); }
  leafAt(C[C.length - 1], rnd.uniform(-0.15, 0.15));
}
// brittlebush: a rosette of six to ten ovate leaves on short stalks round a stem tip, felted silver-grey (scale 0.75)
export function brittlebushSpray(geo, rnd, cw, ch, v, rich = 0) {
  const box = cellBox(cw, ch), ids = new Ids(rnd.random()), k = 1 / 0.75, H = box[3] - box[2];
  const c0 = [0, stemAt(ch), 0], tip = [rnd.uniform(-1, 1), stemAt(ch) + H * rnd.uniform(0.35, 0.45), 0.5];
  desertTwig(geo, [c0, add(mul(add(c0, tip), 0.5), [0.3, 0, 0]), tip], 0.16, 0.12, { sides: 5, shade: 0.5 });
  const n = 7 + (v % 3) + rich;
  for (let i = 0; i < n; i++) {
    const a = i / n * TAU0 + rnd.uniform(-0.2, 0.2), lid = ids.next(), Lk = rnd.uniform(3.6, 5.2) * k * (i < 2 ? 0.7 : 1);
    const el = rnd.uniform(-0.1, 0.6), th = a, p = add(tip, [Math.sin(th) * 0.4, Math.cos(th) * 0.4, 0]);
    const lb = madd(p, [Math.sin(th), Math.cos(th), 0], Lk * 0.18);
    desertTwig(geo, [tip, p, lb], 0.06, 0.05, { sides: 4, shade: 0.6 });
    desertBlade(geo, rnd, lb, th, el, Lk * 0.82, Lk * 0.5, lid, { outline: x => Math.sin(Math.PI * Math.min(1, x * 1.0)) ** 0.75 * (1.1 - 0.35 * x), cup: 0.15, droop: -0.35, nu: 12, shade: 0.74 + rnd.uniform(-0.04, 0.04) });
  }
}
// ocotillo: a stretch of cane with two or three leaf clusters, each four to six obovate leaves from a spine's foot (scale 0.55)
export function ocotilloSpray(geo, rnd, cw, ch, v, rich = 0) {
  const box = cellBox(cw, ch), ids = new Ids(rnd.random()), k = 1 / 0.55, H = box[3] - box[2];
  const C = walk(rnd, [0, stemAt(ch), -1.2], 0, H * 0.98, 6, 0, 0.01);
  const nn = 2 + (v % 2);
  for (let i = 0; i < nn; i++) {
    const c = C[Math.min(C.length - 1, 1 + Math.round(i * 4.5 / nn))], lid = ids.next(), nl = 4 + Math.floor(rnd.random() * 3) + rich;
    for (let q = 0; q < nl; q++) {
      const th = (q / nl - 0.5) * 2.6 + rnd.uniform(-0.25, 0.25) + (i % 2 ? 0.4 : -0.4), L = rnd.uniform(1.8, 3.2) * k;
      desertBlade(geo, rnd, add(c, [0, 0, 0.3]), th, rnd.uniform(0.05, 0.6), L, L * 0.42, lid, { outline: x => Math.pow(Math.sin(Math.PI * Math.min(1, x * 1.0)), 0.6) * (0.55 + 0.6 * x) * (x > 0.85 ? (1 - x) / 0.15 * 0.9 + 0.1 : 1), cup: 0.2, nu: 10, shade: 0.72 + rnd.uniform(-0.04, 0.04) });
    }
  }
}
const TAU0 = 2 * PI;
// A desert spray is drawn at its real size, so a bigger cell grows a longer one (palo verde's twigs branch four deep, each
// level's count growing with its length): built in a cell of at most DESERT_SPRAY_CELL cm a side and `rich` within
// +-DESERT_SPRAY_RICH, the work stays bounded whatever the cell; in a bigger cell the spray stands at its foot with room
// round it.
export const DESERT_SPRAY_CELL = 40, DESERT_SPRAY_RICH = 8;
/** Fit a desert spray into its cell: shifted across so its reach is centred, scaled about the stem's foot if it overflows. */
function fitCell(build) {
  return (geo, rnd, cw, ch, v, rich) => {
    const from = geo.co.length, bw = Math.min(cw, DESERT_SPRAY_CELL), bh = Math.min(ch, DESERT_SPRAY_CELL);
    build(geo, rnd, bw, bh, v, Math.max(-DESERT_SPRAY_RICH, Math.min(DESERT_SPRAY_RICH, rich)));
    // (built in a smaller cell: its foot moved up to where this cell's stem starts)
    if (bh < ch) for (let i = from + 1; i < geo.co.length; i += 3) geo.co[i] += stemAt(ch) - stemAt(bh);
    const box = cellBox(cw, ch, 0.1), [lo, hi] = geo.bounds(from), y0 = stemAt(ch);
    const shift = -(lo[0] + hi[0]) / 2 * 0.6, k = Math.min(1, (box[1] - box[0]) / Math.max(1e-6, hi[0] - lo[0]), (box[3] - y0) / Math.max(1e-6, hi[1] - y0));
    for (let i = from; i < geo.co.length; i += 3) { geo.co[i] = (geo.co[i] + shift) * k; geo.co[i + 1] = y0 + (geo.co[i + 1] - y0) * k; geo.co[i + 2] *= k; }
    const [lo2, hi2] = geo.bounds(from), dx = lo2[0] < box[0] ? box[0] - lo2[0] : hi2[0] > box[1] ? box[1] - hi2[0] : 0;
    if (dx) for (let i = from; i < geo.co.length; i += 3) geo.co[i] += dx;
  };
}

// ====================================================================== presets for the twig op: what a cell holds
// size: cell size in cm [w, h]; levels: 3 where petals carry 0.5 in wood; coverage: the range each cell is steered into
export const TWIGS = {
  maple: { build: (g, r, w, h, v, rich) => mapleSpray(g, r, w, h, v, rich), size: [30, 30], coverage: [0.47, 0.58], levels: 2, seed: 101 },
  maple_bare: { build: (g, r, w, h, v, rich) => mapleSpray(g, r, w, h, v, rich, true), size: [30, 30], levels: 2, seed: 1111 },
  maple_leaf: { build: (g, r, w, h, v) => mapleSingle(g, r, w, h, v), size: [7, 7], levels: 2, seed: 202 },
  pine: { build: pineTuft, size: [16, 16], coverage: [0.36, 0.48], levels: 2, seed: 303 },
  bamboo: { build: bambooSpray, size: [24, 24], levels: 2, seed: 404 },
  azalea: { build: azaleaShoots, size: [9, 9], coverage: [0.66, 0.74], levels: 2, seed: 505 },
  fern: { build: fernFrond, size: [14, 56], levels: 2, seed: 606 },
  fern_pinna: { build: fernPinnaSingle, size: [7.2, 3.6], levels: 2, seed: 616 },
  cherry: { build: (g, r, w, h, v, rich) => cherrySpray(g, r, w, h, v, rich), size: [30, 30], levels: 3, seed: 707 },
  cherry_bare: { build: (g, r, w, h, v, rich) => cherrySpray(g, r, w, h, v, rich, true), size: [30, 30], levels: 3, seed: 1212 },
  petal: { build: petalSingle, size: [2, 2], levels: 3, seed: 808 },
  azalea_flower: { build: azaleaBloom, size: [9, 9], levels: 3, seed: 909 },
  cedar: { build: cedarPlume, size: [60, 60], levels: 3, seed: 1010 },
  // the desert sprays: one 20 cm cell each, for the desertplant op's cards (an atlas of 4 x 5 cells in this order)
  creosote: { build: fitCell(creosoteSpray), size: [20, 20], levels: 2, seed: 1101 },
  paloverde: { build: fitCell(paloverdeSpray), size: [20, 20], levels: 2, seed: 1202 },
  mesquite: { build: fitCell(mesquiteSpray), size: [20, 20], levels: 2, seed: 1303 },
  brittlebush: { build: fitCell(brittlebushSpray), size: [20, 20], levels: 2, seed: 1404 },
  ocotillo: { build: fitCell(ocotilloSpray), size: [20, 20], levels: 2, seed: 1505 },
};
