// moss: moss modelled shoot by shoot, leaf by leaf, as clumps (seen from the side, the cards a page stands up near the
// camera) or as patches (seen from above, a ground's moss tile; pieces that cross an edge are meant to wrap, as `bake` does
// in mode 'tile'). Three kinds:
//   haircap   upright stems a few centimetres tall with spirals of narrow pointed leaves (a star seen from above): the low
//             ones spread flat, the top ones stand round the bud; some shoots carry a spore capsule on a red stalk, tipped
//             over under a pale hood. Dry: the leaves fold up against the stem and turn to straw, the lowest first.
//   cushion   pale rounded domes whose skin is a velvet of tiny upright leaf tips (darker and thinner in the seams between
//             domes), over a solid body.
//   feather   a creeping kind: flat fronds with rows of side branches, longest a third of the way along, sweeping toward the
//             tip; the oldest at the foot olive and brown; fronds lying over one another.
// Every point has a colour Cd (linear) and a shade (0..1: how deep in the moss it sits, for the light that reaches it), and
// a part (0 leaf, 1 stem, 2 stalk, 3 capsule, 4 body). Built in metres, y up.
import { Geometry } from '../geo/geometry.js';
import { rng as makeRng } from '../rand.js';
import { GEO_LIMITS, loopGuard, overLimit } from '../geo/limits.js';
import { fail } from '../errors.js';

// cushion domes: a few, each a finite [x, radius, height] in metres, a moss cushion's size (at most a metre across and high)
function checkDomes(v, key, op, node) {
  const bad = m => fail('setting_value', `${op.name} setting '${key}' (node '${node}'): ${m}.`, { node, op: op.name, hint: '[[x, radius, height], ...] in metres, e.g. [[0, 0.0235, 0.021]].' });
  if (v.length > 64) bad('at most 64 domes');
  return v.map((d, k) => {
    if (!Array.isArray(d) || d.length !== 3 || !d.every(Number.isFinite)) bad(`dome ${k} must be [x, radius, height], three finite numbers`);
    if (!(d[1] > 0 && d[1] <= 1 && d[2] >= 0 && d[2] <= 1 && Math.abs(d[0]) <= 100)) bad(`dome ${k}: radius from 0 to 1 m, height from 0 to 1 m, x within 100 m`);
    return d.slice();
  });
}

const PI = Math.PI, GOLDEN = 2.39996323;
const lerp = (a, b, t) => a + (b - a) * t;
const sstep = (a, b, x) => { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); };
const unit = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const frameOf = A => { const ref = Math.abs(A[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], U = unit(cross(ref, A)); return [U, cross(A, U)]; };
const mixc = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

// The modelling happens in centimetres with z up; the geometry leaves in metres with y up.
class Builder {
  constructor(zoff = 0) { this.P = []; this.T = []; this.C = []; this.S = []; this.K = []; this.zoff = zoff; }
  add(pts, tris, cols, shades, part) {
    const base = this.P.length / 3;
    // (checked as it grows: a moss never holds more than GEO_LIMITS.builder points in its plain arrays)
    if (base + pts.length > GEO_LIMITS.builder) overLimit(`moss: more than GEO_LIMITS.builder (${GEO_LIMITS.builder}) points`, 'Fewer shoots, or a smaller patch or dome.');
    for (let i = 0; i < pts.length; i++) { const p = pts[i]; this.P.push(p[0] / 100, p[2] / 100, this.zoff - p[1] / 100); const c = cols[i]; this.C.push(c[0], c[1], c[2]); this.S.push(shades[i]); this.K.push(part); }
    for (const t of tris) this.T.push(base + t[0], base + t[1], base + t[2]);
  }
}

// a pointed leaf: three triangles. B where it leaves the stem, D the way it points, S across it, Ln and Wd its length and
// width (cm), curl how far the tip bends toward its upper face (a share of the length)
function leaf(b, B, D, S, Ln, Wd, curl, c0, c1, c2, shade) {
  const Nf = cross(D, S), mid = add(add(B, mul(D, 0.46 * Ln)), mul(Nf, curl * 0.22 * Ln)), tip = add(add(B, mul(D, Ln * (1 - 0.3 * Math.abs(curl)))), mul(Nf, curl * Ln));
  b.add([add(B, mul(S, -0.32 * Wd)), add(B, mul(S, 0.32 * Wd)), add(mid, mul(S, -0.5 * Wd)), add(mid, mul(S, 0.5 * Wd)), tip], [[0, 1, 3], [0, 3, 2], [2, 3, 4]], [c0, c0, c1, c1, c2], [shade[0], shade[0], shade[1], shade[1], shade[2]], 0);
}
// a strip along a centre line (crossed strips, or flat across S)
function ribbon(b, C, W, cols, shades, part, S = null) {
  const k = C.length, T = C.map((_, i) => unit([C[Math.min(i + 1, k - 1)][0] - C[Math.max(i - 1, 0)][0], C[Math.min(i + 1, k - 1)][1] - C[Math.max(i - 1, 0)][1], C[Math.min(i + 1, k - 1)][2] - C[Math.max(i - 1, 0)][2]]));
  const sides = S ? [C.map(() => S)] : (() => { const fr = T.map(frameOf); return [fr.map(f => f[0]), fr.map(f => f[1])]; })();
  for (const Sd of sides) {
    const pts = [], tris = [], cs = [], ss = [];
    for (let i = 0; i < k; i++) { pts.push(add(C[i], mul(Sd[i], -W[i] / 2)), add(C[i], mul(Sd[i], W[i] / 2))); cs.push(cols[i], cols[i]); ss.push(shades[i], shades[i]); }
    for (let i = 0; i < k - 1; i++) tris.push([2 * i, 2 * i + 1, 2 * i + 3], [2 * i, 2 * i + 3, 2 * i + 2]);
    b.add(pts, tris, cs, ss, part);
  }
}
// a small turned shape: rings of radius R at centres C round the axis A
function lathe(b, C, A, R, cols, shade, part, sides = 6) {
  const [U, V] = frameOf(A), pts = [], tris = [], cs = [], ss = [], k = C.length;
  for (let j = 0; j < k; j++) for (let s = 0; s < sides; s++) { const a = s * 2 * PI / sides; pts.push(add(C[j], mul(add(mul(U, Math.cos(a)), mul(V, Math.sin(a))), R[j]))); cs.push(cols[j]); ss.push(shade); }
  for (let j = 0; j < k - 1; j++) for (let s = 0; s < sides; s++) { const p0 = j * sides + s, p1 = j * sides + (s + 1) % sides; tris.push([p0, p1, p1 + sides], [p0, p1 + sides, p0 + sides]); }
  b.add(pts, tris, cs, ss, part);
}

// ------------------------------------------------------------------ hair-cap
const HAIR = { low: [0.020, 0.046, 0.012], mid: [0.050, 0.118, 0.022], tip: [0.115, 0.215, 0.040], young: [0.20, 0.31, 0.06], straw: [0.23, 0.19, 0.075], rust: [0.15, 0.09, 0.035], stem: [0.07, 0.04, 0.018] };
const NL = 30;
// the fewest points a hair-cap shoot makes (its stem's two crossed strips of four rows, and its leaves of five points each):
// a clump or patch of more shoots than the builder could hold is refused before they are laid out
const SHOOT_POINTS = 16 + NL * 5;
const shootsFit = n => { if (!(n * SHOOT_POINTS <= GEO_LIMITS.builder)) overLimit(`moss: ${n} hair-cap shoots of at least ${SHOOT_POINTS} points each, more than GEO_LIMITS.builder (${GEO_LIMITS.builder}) points`, 'Fewer shoots, or a smaller patch.'); };
const hairRandom = r => ({ phase: r() * 2 * PI, tone: r(), lean: [normal(r), normal(r)], leaf: Array.from({ length: NL }, () => [r(), r(), r()]), sp: Array.from({ length: 6 }, () => r()) });
function normal(r) { const u = Math.max(r(), 1e-9), v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * PI * v); }

/** One hair-cap shoot: foot P (cm), stem length H (cm), its randoms R, dry 0..1, lean, leaf length, spore 0/1, and how
 *  shaded the shoot is overall (deep in a clump, under its neighbours). */
function haircap(b, P, H, R, { dry = 0, lean = 0.18, leafLen = 0.62, spore = false, depth = 0 }) {
  const off = [R.lean[0] * lean * H, R.lean[1] * lean * H], top = [P[0] + off[0], P[1] + off[1], P[2] + Math.sqrt(Math.max(H * H - off[0] * off[0] - off[1] * off[1], 0.04))];
  const A = unit([top[0] - P[0], top[1] - P[1], top[2] - P[2]]), [U, V] = frameOf(A), tone = R.tone;
  const tint = [lerp(0.78, 1.25, tone) * (1 + 0.25 * (tone - 0.5)), lerp(0.78, 1.25, tone), lerp(0.78, 1.25, tone) * (1 - 0.3 * (tone - 0.5))];
  const green = c => [c[0] * tint[0], c[1] * tint[1], c[2] * tint[2]];
  const shadeAt = f => Math.max(0.12, (0.35 + 0.65 * Math.pow(f, 0.7)) * (1 - 0.55 * depth));
  // the stem: brown below, green where the leaves are
  const C = [0, 1 / 3, 2 / 3, 1].map(k => add(P, mul([top[0] - P[0], top[1] - P[1], top[2] - P[2]], k)));
  ribbon(b, C, [0, 1 / 3, 2 / 3, 1].map(k => lerp(0.075, 0.05, k)), [0, 1 / 3, 2 / 3, 1].map(k => mixc(HAIR.stem, green(HAIR.low), k)), [0, 1 / 3, 2 / 3, 1].map(shadeAt), 1);
  for (let i = 0; i < NL; i++) {
    const f = i / (NL - 1), r = R.leaf[i], t = 0.22 + 0.78 * Math.pow(f, 0.85);
    const az = R.phase + i * GOLDEN + (r[0] - 0.5) * 0.5;
    let el = lerp(100, 24, Math.pow(f, 2.4)) * PI / 180 + (r[1] - 0.5) * 0.3;               // the low leaves lie flat, the top ones stand round the bud
    el = lerp(el, lerp(34, 9, f) * PI / 180, dry);                                       // dry: folded up against the stem
    const Rd = add(mul(U, Math.cos(az)), mul(V, Math.sin(az))), D = unit(add(mul(A, Math.cos(el)), mul(Rd, Math.sin(el)))), S = cross(A, Rd);
    const Ln = leafLen * lerp(0.80, 1.05, r[2]) * (0.42 + 0.58 * Math.pow(Math.sin(PI * Math.pow(Math.min(f * 1.18, 1), 0.8)), 0.7)) * lerp(1, 0.8, dry);
    const curl = lerp(-0.20, 0.16, f * f) * lerp(1, -0.4, dry);
    let c0 = mixc(green(HAIR.low), green(HAIR.mid), f), c1 = mixc(green(HAIR.mid), green(HAIR.tip), Math.pow(f, 1.5)), c2 = mixc(green(HAIR.tip), green(HAIR.young), Math.pow(f, 3));
    const age = Math.min(Math.max(dry * lerp(1.25, 0.7, f) + (r[0] - 0.5) * 0.3 * dry, 0), 1);       // the low leaves go first
    c0 = mixc(c0, mul(HAIR.rust, 0.7), age); c1 = mixc(c1, mul(HAIR.straw, 0.8), age); c2 = mixc(c2, mixc(HAIR.straw, HAIR.rust, r[1] * 0.6), age);
    const s = shadeAt(t);
    leaf(b, add(P, mul([top[0] - P[0], top[1] - P[1], top[2] - P[2]], t)), D, S, Ln, 0.105 * lerp(0.85, 1.1, r[0]), curl, c0, c1, c2, [s, Math.min(1, s * 1.08), Math.min(1, s * 1.15)]);
  }
  if (spore) {
    const sp = R.sp, hs = lerp(2.2, 3.6, sp[0]), bend = mul(add(mul(U, Math.cos(sp[1] * 2 * PI)), mul(V, Math.sin(sp[1] * 2 * PI))), 0.12 + 0.3 * sp[2]);
    const steps = [0, 1, 2, 3, 4, 5, 6].map(k => k / 6), seta = steps.map(s => add(add(top, mul(A, hs * s)), mul(bend, hs * s * s)));
    const sc = steps.map(s => mul(mixc([0.30, 0.075, 0.03], [0.42, 0.24, 0.07], s), lerp(0.8, 1.15, sp[3])));
    ribbon(b, seta, steps.map(s => lerp(0.062, 0.046, s)), sc, steps.map(() => 1 - 0.3 * depth), 2);   // (stouter than life: a hair's breadth would not survive being drawn small)
    // the capsule: a small urn tipped over at the top of its stalk, under a pale pointed hood
    const ca = unit(add(add(mul(unit([seta[6][0] - seta[5][0], seta[6][1] - seta[5][1], seta[6][2] - seta[5][2]]), 0.55), mul(bend, 2.0)), mul(A, 0.15))), L = lerp(0.34, 0.46, sp[4]);
    const q = [0.0, 0.12, 0.35, 0.65, 0.88, 1.0, 1.28], rr = [0.025, 0.055, 0.075, 0.075, 0.06, 0.035, 0.004];
    const cc = [[0.34, 0.20, 0.06], [0.30, 0.26, 0.07], [0.26, 0.27, 0.07], [0.30, 0.27, 0.08], [0.40, 0.30, 0.10], [0.52, 0.42, 0.20], [0.55, 0.47, 0.26]].map((c, k) => mixc(c, mul([0.24, 0.12, 0.05], lerp(0.8, 1.3, q[k])), dry));
    lathe(b, q.map(k => add(seta[6], mul(ca, L * k))), ca, rr.map(v => v * lerp(0.9, 1.15, sp[5])), cc, 1 - 0.3 * depth, 3);
  }
}

// ------------------------------------------------------------------ cushion
const CUSH = { low: [0.045, 0.085, 0.030], mid: [0.115, 0.205, 0.070], tip: [0.29, 0.41, 0.17], pale: [0.42, 0.52, 0.29] };
const NV = 6;
/** The velvet on a cushion's skin: a tiny shoot of a few stiff leaf tips standing off the surface at P along Nrm; sunk
 *  0 on the crown .. 1 down in a seam between domes, where it is darker and thinner. */
function velvet(b, P, Nrm, r, size, sunk) {
  const [U, V] = frameOf(Nrm), tone = r(), phase = r() * 2 * PI;
  const k = lerp(0.82, 1.18, tone) * lerp(1, 0.5, sunk), tint = [k * (1 + 0.12 * (tone - 0.5)), k, k * (1 - 0.25 * (tone - 0.5))];
  const shade = (1 - 0.7 * sunk);
  for (let i = 0; i < NV; i++) {
    const r0 = r(), r1 = r(), r2 = r();
    const az = phase + i * 2 * PI / NV * (i < NV - 1 ? 1 : 0) + (r0 - 0.5) * 0.9, el = (i === NV - 1 ? 8 : lerp(22, 46, r1)) * PI / 180;   // the last one stands up in the middle
    const Rd = add(mul(U, Math.cos(az)), mul(V, Math.sin(az))), D = unit(add(mul(Nrm, Math.cos(el)), mul(Rd, Math.sin(el)))), S = cross(Nrm, Rd);
    const Ln = size * lerp(0.75, 1.15, r2) * lerp(1, 0.7, sunk);
    const c0 = [CUSH.mid[0] * tint[0], CUSH.mid[1] * tint[1], CUSH.mid[2] * tint[2]], m = mixc(CUSH.mid, CUSH.tip, 0.6), c1 = [m[0] * tint[0], m[1] * tint[1], m[2] * tint[2]], t2 = mixc(CUSH.tip, CUSH.pale, r0), c2 = [t2[0] * tint[0], t2[1] * tint[1], t2[2] * tint[2]];
    leaf(b, add(P, mul(Nrm, -0.04)), D, S, Ln, 0.085, 0.10, c0, c1, c2, [shade * 0.8, shade * 0.92, shade]);
  }
}
/** A height field as a mesh: X, Y, Z (rows x cols), colours. */
function surface(b, X, Y, Z, cols, shades) {
  const a = Z.length, c = Z[0].length, pts = [], cs = [], ss = [], tris = [];
  for (let i = 0; i < a; i++) for (let j = 0; j < c; j++) { pts.push([X[i][j], Y[i][j], Z[i][j]]); cs.push(cols[i][j]); ss.push(shades[i][j]); }
  for (let i = 0; i < a - 1; i++) for (let j = 0; j < c - 1; j++) { const p0 = i * c + j, p1 = p0 + 1, p2 = p0 + c, p3 = p2 + 1; tris.push([p0, p1, p3], [p0, p3, p2]); }
  b.add(pts, tris, cs, ss, 4);
}

// ------------------------------------------------------------------ feather moss
const FEA = { old: [0.085, 0.075, 0.022], low: [0.085, 0.14, 0.022], mid: [0.17, 0.25, 0.04], tip: [0.33, 0.40, 0.085], axis: [0.16, 0.085, 0.025] };
const NB = 34;
/** A creeping frond from P heading yaw, L long (cm), its tip climbing by rise (0 flat .. 1); shade: how deep it lies. */
function frond(b, P, yaw, L, rise, r, { width = 1, shade = 1 } = {}) {
  const tone = r(), bend = normal(r) * 0.22, F = [Math.cos(yaw), Math.sin(yaw), 0], Sd = [-Math.sin(yaw), Math.cos(yaw), 0];
  const at = t => add(add(add(P, mul(F, L * t)), mul(Sd, bend * L * t * t)), [0, 0, rise * L * (0.25 * t + 0.75 * t * t)]);
  const k = lerp(0.8, 1.2, tone), tint = [k * (1 + 0.3 * (tone - 0.5)), k, k * (1 - 0.3 * (tone - 0.5))], tt = c => [c[0] * tint[0], c[1] * tint[1], c[2] * tint[2]];
  const s9 = [0, 1, 2, 3, 4, 5, 6, 7, 8].map(i => i / 8), up = unit(add(cross(F, Sd), mul(F, -0.6 * rise)));
  ribbon(b, s9.map(at), s9.map(s => lerp(0.11, 0.05, s)), s9.map(s => tt(mixc(FEA.axis, FEA.mid, s * s))), s9.map(() => shade * 0.85), 1, Sd);
  for (let j = 0; j < NB; j++) {
    const f = (j + 0.5) / NB, r0 = r(), r1 = r(), r2 = r(), side = j % 2 === 0 ? 1 : -1, t = 0.06 + 0.92 * f, B = at(t), Tn = unit(add(at(t + 0.02), mul(B, -1)));
    const ang = (lerp(72, 48, f) + (r0 - 0.5) * 16) * PI / 180, Sx = mul(unit(cross(up, Tn)), side);
    const D = unit(add(mul(Tn, Math.cos(ang)), mul(Sx, Math.sin(ang)))), S2 = cross(up, D);
    const env = Math.pow(Math.sin(PI * Math.pow(f, 0.62)), 0.75), Ln = width * L * 0.21 * env * lerp(0.8, 1.15, r1);
    const age = Math.min(Math.max(1.15 - 2.2 * f + (r2 - 0.5) * 0.3, 0), 1);          // the oldest branches, at the foot, go olive and brown
    leaf(b, B, D, S2, Ln, 0.115 * lerp(0.85, 1.15, r2), -0.16 - 0.1 * r0, tt(mixc(FEA.low, FEA.old, age)), tt(mixc(FEA.mid, mul(FEA.old, 1.3), age)), tt(mixc(FEA.tip, FEA.mid, age)), [shade * 0.85, shade * 0.95, shade]);
  }
}

// a smooth field that repeats every T cm: a few waves with whole numbers of crests across the tile (n: its callers' six to
// fourteen)
function waves(r, T, kmax, n) {
  const k = [];
  for (let i = 0; i < n; i++) { let a = Math.floor(r() * (2 * kmax + 1)) - kmax, c = Math.floor(r() * (2 * kmax + 1)) - kmax; if (!a && !c) { a = 1; c = 1; } k.push([a, c]); }
  const ph = k.map(() => r() * 2 * PI), amp = k.map(([a, c]) => lerp(0.5, 1, r()) / Math.max(Math.hypot(a, c), 1)), sum = amp.reduce((s, v) => s + v, 0);
  return (x, y) => { let v = 0; for (let i = 0; i < n; i++) v += amp[i] / sum * Math.cos(2 * PI * (k[i][0] * x + k[i][1] * y) / T + ph[i]); return v; };
}

const moss = {
  name: 'moss', version: 1, category: 'grow',
  summary: "Moss modelled shoot by shoot, leaf by leaf: hair-cap (upright stems with spirals of pointed leaves, some with a spore capsule on a red stalk; dried to straw with the leaves folded up), cushion (pale domes with a velvet of leaf tips) and feather moss (flat fronds with rows of side branches, lying over one another). As a clump seen from the side (a card's picture) or a patch seen from above that is meant to repeat (a ground tile, baked with mode 'tile'). Points carry their colour Cd (linear), a shade (how deep in the moss) and a part.",
  inputs: { min: 0, max: 0 },
  settings: {
    kind: { type: 'enum', values: ['haircap', 'cushion', 'feather'], default: 'haircap' },
    form: { type: 'enum', values: ['clump', 'patch'], default: 'clump', doc: "'clump': one clump about the origin, its foot at y = 0, about width across x and a third of that deep (a tuft card's picture, seen along -z). 'patch': moss over x and z in 0..width (a tile seen from above; shoots near an edge cross it, to be wrapped)." },
    width: { type: 'number', default: 0, min: 0, max: 10, doc: 'Metres across, at most 10 (0: by kind: clumps 5 cm; patches 0.8 m hair-cap, 0.6 cushion, 0.45 feather).' },
    shoots: { type: 'int', default: 0, min: 0, max: GEO_LIMITS.builder, doc: 'Shoots (hair-cap, feather fronds) in a clump, or per square metre in a patch (0: by kind). Cushions: shoots of velvet per square centimetre of dome x 10.' },
    tall: { type: 'number', default: 1, min: 0.1, doc: 'Hair-cap: stem length as a share of the usual (2 to 3 cm in a clump, about 3 cm in a patch).' },
    dry: { type: 'vec2', default: [0, 0], min: 0, doc: 'Hair-cap: how dry the shoots are, a range 0..1 (leaves folded up, straw-coloured).' },
    capsules: { type: 'number', default: 0, min: 0, max: GEO_LIMITS.builder, doc: 'Hair-cap: spore capsules: a count in a clump (one a shoot at most), a share of the shoots in a patch.' },
    domes: { type: 'array', default: [], check: checkDomes, doc: "Cushion clump: [[x, radius, height], ...] in metres, at most 64, each at most 1 m across and high (default one dome of 2.35 cm radius); a patch places its own." },
    rise: { type: 'vec2', default: [0.35, 0.95], min: 0, doc: 'Feather clump: how steeply the fronds climb (0 flat .. 1).' },
    length: { type: 'vec2', default: [0.022, 0.034], min: 0, doc: 'Feather clump: frond lengths (m).' },
    seed: { type: 'int', default: 0 },
  },
  writes: ['P', 'polygons (triangles)', 'Cd (linear colour)', 'shade (0 deep in the moss .. 1 open)', 'part (0 leaf, 1 stem, 2 stalk, 3 capsule, 4 body)', 'detail.moss: shoots, triangles, top (highest point, m), bounds'],
  example: "g.moss('tuft', { kind: 'haircap', form: 'clump', capsules: 3, seed: 1 })",
  pitfalls: [
    'Patches are big: a hair-cap tile 0.8 m across is about two million triangles. Bake it (bake, mode tile) rather than drawing it.',
    'Colours are linear; convert to sRGB when writing an image (writeImage srgb).',
    "A clump's picture is taken from the front (bake view 'front'): it is a slab a few centimetres deep, not round.",
    'A patch includes the dark floor its shoots stand on (part 4), a little wider than the tile: the bake sees the gaps.',
  ],
  cook(ctx, _inputs, s) {
    const r = makeRng(s.seed * 7919 + 101), b = new Builder(s.form === 'patch' ? (s.width || { haircap: 0.8, cushion: 0.6, feather: 0.45 }[s.kind]) : 0);
    let shoots = 0;
    if (s.form === 'clump') {
      const W = (s.width || 0.05) * 100 / 5;                                      // (the shapes are drawn for clumps 5 cm wide)
      if (s.kind === 'haircap') {
        const count = s.shoots || 44, low = Math.floor(count * 2 / 3), xs = [], ys = [];
        shootsFit(count + low);
        for (let i = 0; i < count; i++) xs.push(lerp(-2.4, 2.4, r()) * W); xs.sort((a, c) => a - c); for (let i = 0; i < low; i++) xs.push(lerp(-2.5, 2.5, r()) * W);
        for (let i = 0; i < count; i++) ys.push(normal(r) * 0.7 * W); for (let i = 0; i < low; i++) ys.push(normal(r) * 0.8 * W);
        const all = count + low, cand = [];
        const H = xs.map((x, i) => { const dome = Math.pow(Math.max(1 - (x / (2.9 * W)) ** 2, 0), 0.45); return s.tall * lerp(1.5, 2.9, Math.pow(r(), 0.8)) * lerp(0.55, 1, dome) * (i < count ? 1 : lerp(0.4, 0.62, r())) * W; });
        for (let i = 0; i < count; i++) if (Math.abs(xs[i]) < 1.7 * W && H[i] > 1.5 * s.tall * W) cand.push(i);
        // (shoots picked at random until as many differ as asked for: some tens of tries a shoot at the very most, all of them)
        const spore = new Set(), tries = loopGuard('moss: picking the shoots that carry capsules', 64 * cand.length + 1024);
        for (let k = 0; k < Math.min(Math.round(s.capsules), cand.length); k++) { let j; do { tries(); j = cand[Math.floor(r() * cand.length)]; } while (spore.has(j)); spore.add(j); }
        for (let i = 0; i < all; i++) {
          const R = hairRandom(r); R.lean = [R.lean[0] + xs[i] / W * 0.75, R.lean[1] + ys[i] / W * 0.2];          // the shoots at the rim lean outward
          const dry = lerp(s.dry[0], s.dry[1], r()), depth = i < count ? 0.25 * (1 - Math.min(1, Math.abs(xs[i]) / (2.4 * W))) : 0.7;
          haircap(b, [xs[i], ys[i], -0.25 * W], H[i] + 0.25 * W, R, { dry, spore: spore.has(i), depth });
        }
        shoots = all;
      } else if (s.kind === 'cushion') {
        const domes = s.domes.length ? s.domes.map(([x, rad, h]) => [x * 100, rad * 100, h * 100]) : [[0, 2.35 * W, 2.1 * W]];
        for (const [cx, rad, hgt] of domes) {
          const n = Math.round((s.shoots ? s.shoots / 10 : 950) * rad * rad);
          // (each tries a shoot, some of them on the far side, which are skipped: as many tries as a moss may have points)
          if (!(n <= GEO_LIMITS.builder)) overLimit(`moss: ${n} shoots on a dome of ${rad} cm, more than GEO_LIMITS.builder (${GEO_LIMITS.builder})`, 'Fewer shoots, or a smaller dome.');
          for (let k = 0; k < n; k++) {
            const u = r(), a = r() * 2 * PI, rr = Math.sqrt(u) * rad, z = hgt * Math.sqrt(Math.max(1 - (rr / rad) ** 2, 0)) * (1 + 0.06 * Math.sin(a * 3 + cx));
            const P = [cx + rr * Math.cos(a), rr * Math.sin(a) * 0.8, z - 0.05];
            if (P[1] > 0.9 * W) continue;                                           // the far side is never seen
            const Nr = unit([Math.cos(a) * rr * hgt / (rad * rad), Math.sin(a) * rr * hgt / (rad * rad), Math.sqrt(Math.max(1 - (rr / rad) ** 2, 0.02))]);
            velvet(b, P, Nr, r, 0.34, sstep(0.55, 1, rr / rad) * 0.6);
            shoots++;
          }
          // the body under the velvet, so no light comes through the dome
          const X = [], Y = [], Z = [], C = [], S2 = [];
          for (let i = 0; i <= 8; i++) { const th = PI / 2 * i / 8; X.push([]); Y.push([]); Z.push([]); C.push([]); S2.push([]); for (let j = 0; j <= 24; j++) { const ph = 2 * PI * j / 24; X[i].push(cx + 0.97 * rad * Math.sin(th) * Math.cos(ph)); Y[i].push(0.97 * rad * Math.sin(th) * Math.sin(ph) * 0.8); Z[i].push(0.95 * hgt * Math.cos(th) - 0.05); C[i].push(CUSH.low); S2[i].push(0.3); } }
          surface(b, X, Y, Z, C, S2);
        }
      } else {
        const count = s.shoots || 46, [ri0, ri1] = s.rise, [l0, l1] = s.length.map(v => v * 100);
        for (let i = 0; i < count; i++) {
          let x = lerp(-2.3, 2.3, r()) * W; const y = normal(r) * 0.5 * W, L = lerp(l0, l1, r()) * W;
          let yaw = (r() < 0.5 ? 0 : PI) + normal(r) * 0.7;
          if (x > 1.4 * W) yaw = Math.abs(normal(r) * 0.5); else if (x < -1.4 * W) yaw = PI + normal(r) * 0.5;      // at the rim they reach outward
          x = Math.min(Math.max(x - Math.cos(yaw) * L * 0.5, -2.4 * W), 2.4 * W);
          frond(b, [x, y, lerp(0, 0.35, r()) * W], yaw, L, lerp(ri0, ri1, r()), r, { shade: 0.85 + 0.15 * r() });
        }
        for (let i = 0; i < 60; i++) frond(b, [lerp(-2.5, 2.5, r()) * W, normal(r) * 0.4 * W, 0.05], r() * 2 * PI, lerp(1.5, 2.5, r()) * W, lerp(0, 0.12, r()), r, { shade: 0.55 });   // the mat they grow from
        shoots = count + 60;
      }
    } else {
      const T = (s.width || { haircap: 0.8, cushion: 0.6, feather: 0.45 }[s.kind]) * 100;
      const wrapIdx = (x, y, m) => {                                             // which copies one tile over reach within m of the tile (drawn again there)
        const out = [[0, 0]];
        for (const dx of [-T, 0, T]) for (const dy of [-T, 0, T]) { if (!dx && !dy) continue; const qx = x + dx, qy = y + dy; if (qx > -m && qx < T + m && qy > -m && qy < T + m) out.push([dx, dy]); }
        return out;
      };
      if (s.kind === 'haircap') {
        const d = 0.60 * Math.sqrt(1 / ((s.shoots || 31250) / 31250)), nx = Math.round(T / d), ny = Math.round(T / (d * 0.866));
        const swell = waves(r, T, 2, 6), clumps = waves(r, T, 7, 12), yellow = waves(r, T, 4, 8);
        const capsules = s.capsules;
        shootsFit(nx * ny);
        for (let ix = 0; ix < nx; ix++) for (let iy = 0; iy < ny; iy++) {
          const x = (((ix + 0.5 * (iy % 2)) * T / nx + normal(r) * 0.17) % T + T) % T, y = ((iy * T / ny + normal(r) * 0.17) % T + T) % T;
          const z0 = 0.9 * swell(x, y), H = (2.3 + 0.75 * clumps(x, y) + normal(r) * 0.22) * s.tall, R = hairRandom(r);
          R.tone = Math.min(Math.max(R.tone * 0.6 + 0.2 + 0.3 * yellow(x, y), 0), 1);
          const dry = lerp(s.dry[0], s.dry[1], r()), spore = r() < capsules, depth = 0.3 + 0.3 * (0.5 - 0.5 * clumps(x, y));
          for (const [dx, dy] of wrapIdx(x, y, 1.6)) haircap(b, [x + dx, y + dy, z0 - 1.0], H + 1.0, R, { dry, lean: 0.07, spore, depth });   // (standing straighter than a loose clump: a star from above)
          shoots++;
        }
      } else if (s.kind === 'cushion') {
        // domes on a loose grid, each its own size; the surface is the highest dome at every point (softly); seams stay deep
        const g = 6, cxs = [], cys = [], rad = [], hgt = [];
        for (let i = 0; i < g; i++) for (let j = 0; j < g; j++) { cxs.push((i + 0.5) * T / g + normal(r) * T / g * 0.26); cys.push((j + 0.5) * T / g + normal(r) * T / g * 0.26); const rd = lerp(5, 9, r()); rad.push(rd); hgt.push(rd * lerp(0.40, 0.58, r())); }
        const lump = waves(r, T, 9, 14);
        const surf = (x, y) => { let acc = 0; for (let i = 0; i < cxs.length; i++) { const dx = ((x - cxs[i] + T / 2) % T + T) % T - T / 2, dy = ((y - cys[i] + T / 2) % T + T) % T - T / 2, h = hgt[i] * Math.sqrt(Math.max(1 - (dx * dx + dy * dy) / (rad[i] * rad[i]), 0)); acc += Math.exp(Math.min(h * 3, 50)); } return Math.log(acc) / 3 + 0.22 * lump(x, y); };
        const step = 0.3, m = 1.0, X = [], Y = [], Z = []; let zmin = Infinity, zmax = -Infinity;
        // (the surface's grid, a point every 3 mm across the tile, checked against the builder's limit before it is made)
        const side = Math.floor((T + 2 * m) / step) + 2;
        if (b.P.length / 3 + side * side > GEO_LIMITS.builder) overLimit(`moss: a cushion surface of ${side} x ${side} points, more than GEO_LIMITS.builder (${GEO_LIMITS.builder})`, 'A smaller patch (width).');
        for (let a = -m; a <= T + m + 1e-9; a += step) { const rx = [], ry = [], rz = []; for (let c = -m; c <= T + m + 1e-9; c += step) { const z = surf(a, c); rx.push(a); ry.push(c); rz.push(z); zmin = Math.min(zmin, z); zmax = Math.max(zmax, z); } X.push(rx); Y.push(ry); Z.push(rz); }
        const deep = z => 1 - sstep(zmin + 0.2, zmin + 1.3, z);
        surface(b, X, Y, Z.map(row => row.map(z => z - 0.06)), Z.map(row => row.map(z => mixc(CUSH.low, [0.02, 0.03, 0.012], deep(z)))), Z.map(row => row.map(z => 0.25 + 0.3 * (1 - deep(z)))));
        const d = 0.265 * Math.sqrt(1 / ((s.shoots || 1) / 1)), nn = Math.round(T / d), e = 0.05;
        for (let ix = 0; ix < nn; ix++) for (let iy = 0; iy < nn; iy++) {
          const x = (((ix + 0.5 * (iy % 2)) * T / nn + normal(r) * 0.08) % T + T) % T, y = ((iy * T / nn + normal(r) * 0.08) % T + T) % T, z = surf(x, y);
          const Nr = unit([-(surf(x + e, y) - surf(x - e, y)) / (2 * e), -(surf(x, y + e) - surf(x, y - e)) / (2 * e), 1]);
          const st = r() * 1e9 | 0, rr = makeRng(st);
          for (const [dx, dy] of wrapIdx(x, y, 0.6)) velvet(b, [x + dx, y + dy, z], Nr, makeRng(st), 0.36, deep(z));
          shoots++;
        }
      } else {
        const n = Math.round(T * T * 1.45 * ((s.shoots || 14500) / 14500)), swell = waves(r, T, 2, 6), tuft = waves(r, T, 6, 12);
        for (let k = 0; k < n; k++) {
          const x = r() * T, y = r() * T, L = lerp(2.2, 4.2, r()), layer = r(), z = 0.5 * swell(x, y) + 0.45 * tuft(x, y) + layer * 0.75;
          const rise = Math.min(Math.max(0.04 + 0.18 * layer + 0.10 * tuft(x, y) + normal(r) * 0.05, 0), 0.5), yaw = r() * 2 * PI, st = r() * 1e9 | 0;
          for (const [dx, dy] of wrapIdx(x, y, 4.6)) frond(b, [x + dx, y + dy, z], yaw, L, rise, makeRng(st), { shade: 0.45 + 0.55 * layer });
          shoots++;
        }
      }
    }
    if (s.form === 'patch') {
      // the floor the shoots stand on, dark, a little past the tile: what shows in the gaps between them
      const T = (s.width || { haircap: 0.8, cushion: 0.6, feather: 0.45 }[s.kind]) * 100, m = 6;
      let zf = s.kind === 'haircap' ? -2.5 : s.kind === 'feather' ? -1.2 : Infinity;
      if (zf === Infinity) { let lo = Infinity; for (let i = 1; i < b.P.length; i += 3) lo = Math.min(lo, b.P[i] * 100); zf = lo - 1.0; }
      const fc = s.kind === 'haircap' ? [0.016, 0.030, 0.010] : s.kind === 'feather' ? [0.03, 0.028, 0.012] : [0.02, 0.03, 0.012];
      b.add([[-m, -m, zf], [T + m, -m, zf], [T + m, T + m, zf], [-m, T + m, zf]], [[0, 1, 2], [0, 2, 3]], [fc, fc, fc, fc], [0.1, 0.1, 0.1, 0.1], 4);
    }
    const g = Geometry.fromPositions(Float32Array.from(b.P)), nt = b.T.length / 3;
    g.points.set('Cd', 'f32', 3, Float32Array.from(b.C)); g.points.set('shade', 'f32', 1, Float32Array.from(b.S)); g.points.set('part', 'f32', 1, Float32Array.from(b.K));
    const start = new Uint32Array(nt + 1); for (let t = 0; t <= nt; t++) start[t] = t * 3;
    g.setTopology(start, Uint32Array.from(b.T), new Uint8Array(nt).fill(1));
    let top = -Infinity; const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < b.P.length; i += 3) for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], b.P[i + c]); hi[c] = Math.max(hi[c], b.P[i + c]); }
    top = hi[1];
    g.detail.moss = { kind: s.kind, form: s.form, shoots, triangles: nt, top: +top.toFixed(5), bounds: [lo.map(v => +v.toFixed(4)), hi.map(v => +v.toFixed(4))] };
    return g;
  },
};

export default [moss];
