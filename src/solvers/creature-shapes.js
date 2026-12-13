// Creatures: swimming bodies made from a few numbers, and how they move. A fish is lofted along its spine (an oval section,
// deepest a third of the way back, narrowing to the tail's stalk), with a forked, lunate or rounded tail fin, dorsal fins,
// pectorals and an anal fin; a shark is a long fish with a heterocercal tail; a ray (a manta) is a flat diamond of wings with
// horn-like cephalic fins and a whip of a tail; a turtle is a domed shell with a head and four flippers; a jellyfish a bell
// with frilled oral arms; an eel (a moray) a long round body flattening toward its tail, one fin running round its back, tail
// and belly; a comb jelly an egg-shaped body with eight rows of combs (fin 8) from top to bottom. Every point carries where it lies on the body: spine (0 at the nose or the bell's top, 1 at the
// tail's tip or the bell's rim), side (-1 to 1 across: a wing's span), fin (0 body, 1 dorsal, 2 pectoral, 3 tail, 4 anal or
// pelvic, 5 front flippers, 6 back flippers, 7 arms) and for flippers the pivot they turn on.
//
// The swim node (TSL) moves a body by those: a wave running down a fish to its tail, stronger behind (and a shark's mostly in
// its tail), bending into a turn; an eel's whole body in waves (anguilliform); a manta's wings rising and falling with the
// wave running out along them; a turtle's flippers sweeping; a bell pulsing; a comb jelly barely moving (its combs beat in
// light, not in shape). Any fish can open its mouth: gape drops the lower jaw (the points ahead of the jaw's hinge, below
// the mouth line). swimOffset() is the same on the CPU.
//
// buildCreature({ kind, detail, ...shape }) -> { P: Float32Array, index: Uint32Array, spine, side, fin: Float32Array, pivot, edge, ray,
// girth, gill } (edge: on a fin, 0 where it meets the body, 1 on its free outline; ray: on a fin, which of its rays; girth: on a
// fish's body, the distance round from the back's midline, for scales; gill: how far behind the gill cover's edge (or a shark's
// first slit), 9 away from it; around: on a fish's body, 0 on the back's midline to 1 on the belly's; fin 9: an eyeball, its pivot the eye's centre; roundFins: a fish's fins with rounded outlines;
// detail 0 a school's fish, 1 near, 2 a hero's: see DETAIL). A fish also gives eye [x, y, z, radius] (the right eye's centre),
// gillAt [where, curve, slits, gap between slits] and rays (per fin).
// PRESETS: anthias, chromis, jack, clownfish, butterflyfish, parrotfish, napoleon, barracuda, grey-reef-shark, whitetip,
// manta, eagle-ray, hawksbill, green-turtle, moon-jelly, golden-jelly; giant-grouper, giant-trevally, bumphead,
// great-barracuda, moray, comb-jelly, linckia, cushion-star
// swimNode (daedala/solvers/creature) is the same motion in TSL.

export const PRESETS = {
  anthias: { kind: 'fish', depth: 0.3, width: 0.12, peak: 0.35, peduncle: 0.12, tail: 'fork', tailSpan: 0.4, dorsal: [0.18, 0.68, 0.12], pectoral: 0.14, anal: [0.55, 0.7, 0.1], mode: 'carangiform', blunt: 0.4, head: 0.05, eye: [0.09, 0.35, 0.034] },
  chromis: { kind: 'fish', depth: 0.38, width: 0.14, peak: 0.38, peduncle: 0.12, tail: 'fork', tailSpan: 0.42, dorsal: [0.22, 0.66, 0.1], pectoral: 0.14, anal: [0.55, 0.7, 0.12], mode: 'carangiform', blunt: 0.55, head: 0.08, eye: [0.1, 0.38, 0.04] },
  jack: { kind: 'fish', depth: 0.34, width: 0.12, peak: 0.36, peduncle: 0.06, tail: 'fork', tailSpan: 0.48, dorsal: [0.3, 0.72, 0.1], dorsal2: [0.2, 0.3, 0.12], pectoral: 0.2, anal: [0.48, 0.72, 0.08], nose: 1.6, mode: 'carangiform', blunt: 0.3, head: 0.06, eye: [0.08, 0.3, 0.032] },
  clownfish: { kind: 'fish', depth: 0.38, width: 0.18, peak: 0.38, peduncle: 0.2, tail: 'round', tailSpan: 0.36, dorsal: [0.14, 0.44, 0.07], dorsal2: [0.42, 0.74, 0.12], pectoral: 0.15, anal: [0.55, 0.74, 0.12], roundFins: true, mode: 'labriform', blunt: 0.75, head: 0.12, belly: 0.06, mouth: [-0.05, 0.4, 0.045], eye: [0.1, 0.4, 0.036], gill: [0.23, 0.05], rays: { dorsal: 10, dorsal2: 16, pectoral: 17, tail: 18, anal: 13 } },
  butterflyfish: { kind: 'fish', depth: 0.62, width: 0.09, peak: 0.42, peduncle: 0.16, tail: 'truncate', tailSpan: 0.3, dorsal: [0.15, 0.78, 0.12], pectoral: 0.12, anal: [0.45, 0.78, 0.12], nose: 0.6, mode: 'labriform', blunt: 0.15, eye: [0.13, 0.28, 0.03], mouth: [-0.02, 0.2, 0.03] },
  parrotfish: { kind: 'fish', depth: 0.32, width: 0.16, peak: 0.36, peduncle: 0.13, tail: 'lunate', tailSpan: 0.36, dorsal: [0.2, 0.76, 0.06], pectoral: 0.15, anal: [0.6, 0.76, 0.06], nose: 0.8, mode: 'labriform', blunt: 0.55, head: 0.06, eye: [0.1, 0.42, 0.028] },
  napoleon: { kind: 'fish', depth: 0.36, width: 0.17, peak: 0.34, peduncle: 0.16, tail: 'round', tailSpan: 0.32, dorsal: [0.24, 0.76, 0.07], pectoral: 0.16, anal: [0.6, 0.76, 0.07], hump: 0.09, lips: 0.03, mode: 'labriform', blunt: 0.5, roundFins: true, mouth: [-0.06, 0.3, 0.05], eye: [0.12, 0.45, 0.018] },
  barracuda: { kind: 'fish', depth: 0.14, width: 0.1, peak: 0.45, peduncle: 0.07, tail: 'fork', tailSpan: 0.28, dorsal: [0.36, 0.42, 0.06], dorsal2: [0.66, 0.72, 0.06], pectoral: 0.08, anal: [0.66, 0.72, 0.05], nose: 2.2, mode: 'carangiform' },
  'grey-reef-shark': { kind: 'shark', depth: 0.17, width: 0.15, peak: 0.32, peduncle: 0.05, tailSpan: 0.36, dorsal: [0.29, 0.42, 0.17], dorsal2: [0.68, 0.73, 0.04], pectoral: 0.26, anal: [0.66, 0.71, 0.03], nose: 2.4, mode: 'thunniform' },
  whitetip: { kind: 'shark', depth: 0.15, width: 0.13, peak: 0.3, peduncle: 0.05, tailSpan: 0.32, dorsal: [0.34, 0.46, 0.11], dorsal2: [0.68, 0.73, 0.05], pectoral: 0.22, anal: [0.66, 0.71, 0.03], nose: 1.8, mode: 'thunniform' },
  manta: { kind: 'ray', span: 2.3, thickness: 0.12, wingPeak: 0.38, horns: 0.16, tail: 0.25, mode: 'mobuliform' },
  'eagle-ray': { kind: 'ray', span: 1.9, thickness: 0.1, wingPeak: 0.32, horns: 0, snout: 0.12, tail: 1.6, mode: 'mobuliform' },
  hawksbill: { kind: 'turtle', width: 0.78, height: 0.34, flipper: 0.62, beak: 0.06, mode: 'flipper' },
  'green-turtle': { kind: 'turtle', width: 0.82, height: 0.3, flipper: 0.6, beak: 0.03, mode: 'flipper' },
  'moon-jelly': { kind: 'jelly', height: 0.35, arms: 4, armLength: 0.4, mode: 'bell' },
  // big fish on their own: a giant grouper (deep, wide, a big mouth, a rounded tail), a giant trevally (a steep forehead, a
  // deep forked tail), a bumphead parrotfish (the bulging forehead), a great barracuda (long, pike-jawed)
  'giant-grouper': { kind: 'fish', depth: 0.34, width: 0.26, peak: 0.36, peduncle: 0.2, tail: 'round', tailSpan: 0.28, dorsal: [0.24, 0.74, 0.06], pectoral: 0.17, anal: [0.6, 0.76, 0.08], nose: 0.65, lips: 0.03, jaw: 0.13, mode: 'carangiform', blunt: 0.5, roundFins: true, mouth: [-0.04, 0.3, 0.11], eye: [0.12, 0.42, 0.022] },
  'giant-trevally': { kind: 'fish', depth: 0.38, width: 0.13, peak: 0.32, peduncle: 0.05, tail: 'fork', tailSpan: 0.52, dorsal: [0.32, 0.72, 0.1], dorsal2: [0.2, 0.3, 0.1], pectoral: 0.24, anal: [0.48, 0.72, 0.09], hump: 0.04, nose: 0.75, jaw: 0.1, mode: 'carangiform', blunt: 0.4, eye: [0.09, 0.32, 0.024], mouth: [-0.04, 0.35, 0.07] },
  bumphead: { kind: 'fish', depth: 0.38, width: 0.18, peak: 0.36, peduncle: 0.14, tail: 'lunate', tailSpan: 0.4, dorsal: [0.24, 0.76, 0.06], pectoral: 0.15, anal: [0.6, 0.76, 0.06], hump: 0.13, nose: 0.6, jaw: 0.08, mode: 'labriform', blunt: 0.7, eye: [0.13, 0.32, 0.02] },
  'great-barracuda': { kind: 'fish', depth: 0.15, width: 0.1, peak: 0.42, peduncle: 0.07, tail: 'fork', tailSpan: 0.3, dorsal: [0.34, 0.41, 0.07], dorsal2: [0.67, 0.73, 0.06], pectoral: 0.08, anal: [0.67, 0.73, 0.05], nose: 2.4, jaw: 0.16, mode: 'carangiform', eye: [0.11, 0.3, 0.014], mouth: [-0.03, 0.08, 0.12] },
  // a giant moray: long and round, a fin all the way round its back, tail and belly, a gaping mouth
  moray: { kind: 'eel', depth: 0.075, width: 0.06, fin: 0.03, jaw: 0.07, mode: 'anguilliform' },
  // a comb jelly: an egg 1 long, its eight comb rows top to bottom
  'comb-jelly': { kind: 'comb', width: 0.6, rows: 8, mode: 'bell' },
  // sea stars, 1 across: a blue Linckia (five long round arms on a small disc), a cushion star (a puffed pentagon)
  linckia: { kind: 'star', arms: 5, disc: 0.06, armWidth: 0.055, tipWidth: 0.025, height: 0.045, mode: 'crawl' },
  'cushion-star': { kind: 'star', arms: 5, disc: 0.5, armWidth: 0, height: 0.32, cushion: true, mode: 'crawl' },
  'golden-jelly': { kind: 'jelly', height: 0.7, arms: 8, armLength: 0.25, mode: 'bell' },
};

// ---- geometry
function mesh() {
  const P = [], spine = [], side = [], fin = [], pivot = [], edge = [], ray = [], girth = [], gill = [], around = [], idx = [];
  return {
    P, spine, side, fin, pivot, edge, ray, girth, gill, around, idx,
    v(x, y, z, s, sd, f, pv = [0, 0, 0], e = 0, r = 0, gi = 0, gl = 9, ar = 0) { P.push(x, y, z); spine.push(s); side.push(sd); fin.push(f); pivot.push(...pv); edge.push(e); ray.push(r); girth.push(gi); gill.push(gl); around.push(ar); return P.length / 3 - 1; },
    tri(a, b, c) { idx.push(a, b, c); },
    quad(a, b, c, d) { idx.push(a, b, c, a, c, d); },
    done() { return { P: Float32Array.from(P), index: Uint32Array.from(idx), spine: Float32Array.from(spine), side: Float32Array.from(side), fin: Float32Array.from(fin), pivot: Float32Array.from(pivot), edge: Float32Array.from(edge), ray: Float32Array.from(ray), girth: Float32Array.from(girth), gill: Float32Array.from(gill), around: Float32Array.from(around) }; },
  };
}
// how finely a fish is made: a school's (28 rings of 14 sides, each fin one strip from its root to its margin, eyes painted),
// a near one's (56 x 32, fins in 5 rows and 16 or more columns, eyeballs in sockets, a mouth with lips, a gill cover) and a
// hero's (84 x 44, fins in 8 rows and 24 or more columns)
export const DETAIL = [
  { R: 28, C: 14, rows: 1, cols: 0, eye: null, mouth: false },
  { R: 56, C: 32, rows: 5, cols: 16, eye: [12, 7], mouth: true },
  { R: 84, C: 44, rows: 8, cols: 24, eye: [18, 10], mouth: true },
];
// a flat fin: an outline in the body's x-y plane (or x-z), drawn as rays from its root to its margin. Its points on the body
// (onBody: by default the first and the last of the outline) make the root; the rest is its free outline. The fin is a grid:
// columns are rays (each from a point along the root to the matching point along the outline, spaced by length, the
// outline's own corners kept), rows run from the root (edge 0) to the margin (edge 1). ray: which ray a point lies on, in
// rays (0 at the fin's leading end to rays at its trailing end: the fin's spines and soft rays, for shading and flutter).
// round: the free outline's corners cut (twice), for rounded fins. rows/cols: the grid (rows 1: one strip, as cheap as a fan).
function fin(m, pts, f, sGet, sideOf = () => 0, { onBody = [0, pts.length - 1], round = false, sharp = [], pivot, rows = 1, cols = 0, rays = 12 } = {}) {
  // (round: every corner of the free outline cut, twice; otherwise its edges still curved by the same cutting, but the
  // corners listed in sharp kept as points: a forked tail's lobes, a spiny fin's peak)
  let Q = pts.map((p, i) => ({ p: [p[0], p[1], p[2] ?? 0], body: onBody.includes(i), sharp: !round && sharp.includes(i) }));
  for (let it = 0; it < 2; it++) {
    const out = [Q[0]], n = Q.length - 1, mix = (a, b, t) => ({ p: a.p.map((v, k) => v + (b.p[k] - v) * t), body: false, sharp: false });
    for (let i = 0; i < n; i++) {
      const a = Q[i], b = Q[i + 1];
      if (a.body && b.body) { out.push(b); continue; }
      if (i > 0 && !a.sharp) out.push(mix(a, b, 0.25));
      if (i < n - 1 && !b.sharp) out.push(mix(a, b, 0.75));
      if (b.sharp && i < n - 1) out.push(b);
    }
    out.push(Q[n]); Q = out.filter((q, i) => i === 0 || q !== out[i - 1]);
  }
  // the outline, its corners kept, subdivided to at least cols segments (by length)
  const segLen = []; let total = 0;
  for (let i = 0; i + 1 < Q.length; i++) { const l = Math.hypot(...Q[i + 1].p.map((v, k) => v - Q[i].p[k])); segLen.push(l); total += l; }
  const O = [{ p: Q[0].p, body: Q[0].body }];
  for (let i = 0; i + 1 < Q.length; i++) {
    const k = cols > 0 ? Math.max(1, Math.round(cols * segLen[i] / Math.max(total, 1e-9))) : 1;
    for (let j = 1; j <= k; j++) O.push({ p: Q[i].p.map((v, c) => v + (Q[i + 1].p[c] - v) * j / k), body: j === k && Q[i + 1].body });
  }
  // where along the outline each point lies (0..1), and the root: from the first point on the body to the last, each ray's
  // root at the same share along it as its tip along the outline
  const at = [0]; for (let i = 1; i < O.length; i++) at.push(at[i - 1] + Math.hypot(...O[i].p.map((v, k) => v - O[i - 1].p[k])));
  const L = at[at.length - 1] || 1, bodyIdx = O.map((o, i) => (o.body ? i : -1)).filter(i => i >= 0);
  const r0 = O[bodyIdx[0] ?? 0].p, r1 = O[bodyIdx[bodyIdx.length - 1] ?? 0].p;
  const grid = [];
  for (let j = 0; j < O.length; j++) {
    const u = at[j] / L, root = r0.map((v, c) => v + (r1[c] - v) * u), tip = O[j].p, len = Math.hypot(...tip.map((v, c) => v - root[c]));
    const col = [];
    for (let i = 0; i <= rows; i++) {
      const e = i / rows, q = root.map((v, c) => v + (tip[c] - v) * e);
      // (a point that is on the body, or on a ray of no length, is the root: edge 0)
      col.push(m.v(q[0], q[1], q[2], sGet(q), sideOf(q), f, pivot ?? [0, 0, 0], O[j].body || len < 1e-6 ? 0 : e, u * rays, 0));
    }
    grid.push(col);
  }
  for (let j = 0; j + 1 < grid.length; j++) for (let i = 0; i < rows; i++) m.quad(grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i]);
}

const smooth01 = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
// a fish's body and fins. Shape (shares of its length 1 unless said): depth, width, peak (where deepest, share of the body),
// peduncle (the tail's stalk, share of the depth), nose (>1 blunter), hump (a forehead), blunt (0 to 1: a rounded head instead
// of a pointed one), head (the nape and forehead raised, share of the depth: a deeper head), belly (a rounder belly), mouth [height of its line
// at the corner (share of the depth), its rise toward the tip (upturned), its length], lips (their swelling), eye [where
// (spine), how high (share of the head's upper half), radius], gill [where the gill cover's edge crosses the middle
// (spine), how far it curves forward at top and bottom], gills (a shark's slits), rays { dorsal, dorsal2, pectoral, tail,
// anal }, roundFins, detail (0 school, 1 near, 2 hero).
export function fishShape(o) {
  const bodyEnd = o.kind === 'shark' ? 0.86 : 0.8, D = o.depth, W = o.width, pk = o.peak ?? 0.35, ped = o.peduncle ?? 0.12, nose = o.nose ?? 1;
  const blunt = o.blunt ?? 0, head = o.head ?? 0, belly = o.belly ?? 0, hump = o.hump ?? 0;
  // the body's depth along t in [0, bodyEnd] (share of D): up to its deepest a sine (or, blunt, an ellipse: a rounded head,
  // its tip upright), then narrowing to the tail's stalk
  const k = t => {
    const u = t / bodyEnd;
    if (u < pk) { const a = u / pk, sine = Math.pow(Math.sin(a * Math.PI / 2), 1 / nose); return blunt ? sine * (1 - blunt) + Math.pow(Math.max(0, a * (2 - a)), 0.5 / nose) * blunt : sine; }
    const a = (u - pk) / (1 - pk); return ped + (1 - ped) * Math.cos(a * Math.PI / 2) ** 2;
  };
  const humpAt = t => hump * Math.exp(-(((t - 0.12) / 0.08) ** 2));
  const up = t => D * k(t) / 2 * (1 + head * Math.exp(-(((t - 0.2) / 0.13) ** 2))) + humpAt(t) * (o.kind === 'shark' ? 0 : 1);
  const down = t => D * k(t) / 2 * (1 + belly * Math.exp(-(((t - 0.42) / 0.17) ** 2)));
  const cy = t => (o.kind === 'shark' ? -0.15 * D * k(t) : 0) + humpAt(t) * 0.5 * (o.kind === 'shark' ? 1 : 0);
  const wid = t => W * k(t) * (1 - 0.25 * t);
  // a section: narrower toward the back's ridge, fuller in the belly
  const at = (t, a) => { const sy = Math.sin(a), cz = Math.cos(a); return [cy(t) + sy * (sy > 0 ? up(t) : down(t)), cz * wid(t) / 2 * (1 - 0.18 * Math.max(0, sy) ** 2) * (1 + 0.05 * Math.max(0, -sy))]; };
  return { bodyEnd, D, W, k, up, down, cy, wid, at, ped };
}

function fishBody(o) {
  const lv = DETAIL[Math.max(0, Math.min(2, Math.round(o.detail ?? 0)))];
  const m = mesh(), R = lv.R, C = lv.C, sh = fishShape(o), { bodyEnd, D, W, up, down, cy, wid, ped } = sh;
  const sOf = x => 0.5 - x;   // spine: nose at x = +0.5
  const RAYS = { dorsal: 12, dorsal2: 12, pectoral: 14, tail: 18, anal: 10, ...(o.rays ?? {}) };
  // (rings closer together at the head, where the eye, mouth and gill cover are)
  const tOf = u => bodyEnd * (0.55 * u ** 1.6 + 0.45 * u);
  // the mouth: a groove along its line from the tip back to its corner, rising toward the tip, lips swelling either side
  const [mY, mUp, mL] = o.mouth ?? (o.kind === 'shark' ? [-0.2, 0, 0] : [-0.04, 0.45, 0.05]), lips = o.lips ?? 0.02;
  const mouthLine = t => mY * D + mUp * (mL - t);
  // the eye: its centre on the body's surface, the eyeball sunk a little into it, a socket round it
  const [eT, eY, eR] = o.eye ?? (o.kind === 'shark' ? [0.11, 0.35, 0.012] : [0.1, 0.38, 0.034]);
  const eA = Math.asin(Math.max(-0.95, Math.min(0.95, eY))), [ey0, ez0] = sh.at(eT, eA);
  // the gill cover's free edge: down the side of the head, curving forward at top and bottom
  const [gT, gCurve] = o.gill ?? (o.kind === 'shark' ? [0.2, 0] : [0.22, 0.05]);
  const rings = [];
  for (let r = 1; r <= R; r++) {
    const t = tOf(r / R), x = 0.5 - t, ring = [], pts = [];
    for (let c = 0; c < C; c++) {
      const a = c / C * Math.PI * 2;
      let [y, z] = sh.at(t, a);
      if (lv.mouth && t < mL * 1.3 && mL > 0) {
        // (the groove and the lips, deepest at the tip, gone at the mouth's corner)
        const dy = y - mouthLine(t), gw = Math.max(0.004, D * 0.02), fade = 1 - smooth01(mL * 0.75, mL * 1.3, t);
        const rad = Math.hypot(y - cy(t), z), inward = 0.6 * Math.exp(-((dy / gw) ** 2)) - 0.25 * Math.exp(-(((Math.abs(dy) - 1.9 * gw) / gw) ** 2)) * (lips / 0.02);
        const s = Math.max(0.7, 1 - inward * fade * Math.min(0.22, gw * 1.2 / Math.max(rad, 1e-4)));
        y = cy(t) + (y - cy(t)) * s; z *= s;
      }
      if (lv.mouth && o.kind !== 'shark') {
        // the gill cover: its surface stands a hair proud just ahead of its free edge, so the edge catches the light
        const yr = (y - cy(t)) / Math.max(up(t), 1e-4), edgeT = gT - gCurve * yr * yr, d = edgeT - t;
        if (Math.abs(yr) < 0.85 && d > 0 && d < 0.035) { const lift = 1 + 0.025 * (1 - d / 0.035) * (1 - smooth01(0.6, 0.85, Math.abs(yr))); y = cy(t) + (y - cy(t)) * lift; z *= lift; }
        // the socket: a shallow hollow round the eyeball and a soft rim
        const de = Math.hypot(x - (0.5 - eT), y - ey0) / eR;
        if (z * Math.sign(z || 1) > 0 && de < 1.8) { const dip = -0.07 * Math.exp(-(((de - 1.0) / 0.3) ** 2)) + 0.03 * Math.exp(-(((de - 1.55) / 0.25) ** 2)); z *= 1 + dip * eR / Math.max(Math.abs(z), eR); }
      }
      // (gill: how far behind the gill cover's edge this point lies along the body (negative on the cover), where the cover
      // or a shark's slits are; 9 elsewhere)
      const yr0 = (y - cy(t)) / Math.max(y > cy(t) ? up(t) : down(t), 1e-4), reach = o.kind === 'shark' ? 0.45 : 0.85;
      pts.push([x, y, z, Math.abs(yr0) < reach ? t - (gT - gCurve * yr0 * yr0) : 9]);
    }
    // girth: the distance round the section from the back's midline, + on the right side (z > 0), - on the left
    const top = Math.round(C / 4), G = new Array(C).fill(0);
    for (let c = top - 1, acc = 0; c >= top - C / 2 - 1e-9; c--) { const i = ((c % C) + C) % C, j = ((c + 1) % C + C) % C; acc += Math.hypot(pts[i][1] - pts[j][1], pts[i][2] - pts[j][2]); G[i] = acc; }
    for (let c = top + 1, acc = 0; c <= top + C / 2; c++) { const i = c % C, j = (c - 1) % C; acc += Math.hypot(pts[i][1] - pts[j][1], pts[i][2] - pts[j][2]); if (c < top + C / 2) G[i] = -acc; }
    for (let c = 0; c < C; c++) { const a = c / C * Math.PI * 2; ring.push(m.v(pts[c][0], pts[c][1], pts[c][2], t, Math.cos(a), 0, undefined, 0, 0, G[c], pts[c][3], (1 - Math.sin(a)) / 2)); }
    rings.push(ring);
  }
  const tip = m.v(0.5, cy(0) + (lv.mouth ? mouthLine(0) * 0.3 : 0), 0, 0, 0, 0);
  for (let c = 0; c < C; c++) m.tri(tip, rings[0][(c + 1) % C], rings[0][c]);
  for (let r = 0; r + 1 < R; r++) for (let c = 0; c < C; c++) m.quad(rings[r][c], rings[r][(c + 1) % C], rings[r + 1][(c + 1) % C], rings[r + 1][c]);
  const end = m.v(0.5 - bodyEnd - 0.004, cy(bodyEnd), 0, bodyEnd, 0, 0); for (let c = 0; c < C; c++) m.tri(end, rings[R - 1][c], rings[R - 1][(c + 1) % C]);
  // eyeballs: a cap of a sphere on each side, sunk a little into the socket, its pole facing out; pivot is the eye's centre
  // (for shading: the direction from it), fin 9
  if (lv.eye) for (const sd of [-1, 1]) {
    const n = norm3([0, Math.sin(eA) / Math.max(up(eT), 1e-4) * 0.35, sd / Math.max(wid(eT) / 2, 1e-4)]);
    eyeball(m, [0.5 - eT, ey0, sd * ez0], n, eR, eT, sd, lv.eye);
  }
  // the fins, as rays from root to margin
  const fo = { rows: lv.rows, cols: lv.cols };
  const xe = 0.5 - bodyEnd, pd = D * ped * 0.5, T = o.tailSpan ?? 0.4, tl = 1 - bodyEnd, rf = !!o.roundFins, yE = cy(bodyEnd);
  const sGet = p => sOf(p[0]);
  const tailO = { ...fo, rays: RAYS.tail };
  if (o.kind === 'shark') fin(m, [[xe, yE + pd], [xe - tl * 1.25, T * 0.62], [xe - tl * 0.95, T * 0.42], [xe - tl * 0.42, 0.0], [xe - tl * 0.62, -T * 0.32], [xe, yE - pd]], 3, sGet, undefined, { ...tailO, sharp: [1, 4] });
  else if (o.tail === 'fork') fin(m, [[xe, pd], [xe - tl, T * 0.5], [xe - tl * 0.45, 0], [xe - tl, -T * 0.5], [xe, -pd]], 3, sGet, undefined, { ...tailO, sharp: [1, 3], round: rf });
  else if (o.tail === 'lunate') fin(m, [[xe, pd], [xe - tl, T * 0.55], [xe - tl * 0.7, 0], [xe - tl, -T * 0.55], [xe, -pd]], 3, sGet, undefined, { ...tailO, sharp: [1, 3], round: rf });
  else if (o.tail === 'truncate') fin(m, [[xe, pd], [xe - tl * 0.85, T * 0.45], [xe - tl * 0.9, 0], [xe - tl * 0.85, -T * 0.45], [xe, -pd]], 3, sGet, undefined, { ...tailO, round: rf });
  else fin(m, [[xe, pd], [xe - tl * 0.7, T * 0.4], [xe - tl, T * 0.1], [xe - tl, -T * 0.1], [xe - tl * 0.7, -T * 0.4], [xe, -pd]], 3, sGet, undefined, { ...tailO, round: rf });
  // dorsal fins (a swept triangle or a long low fin), the anal fin below
  const topAt = t => cy(t) + up(t), botAt = t => cy(t) - down(t);
  [[o.dorsal, RAYS.dorsal], [o.dorsal2, RAYS.dorsal2]].forEach(([d, rays]) => { if (d) { const [a, b, hgt] = d; fin(m, [[0.5 - a, topAt(a) * 0.95], [0.5 - (a + (b - a) * 0.55), topAt(a + (b - a) * 0.4) + hgt], [0.5 - b, topAt(b) + hgt * 0.35], [0.5 - b, topAt(b) * 0.95]], 1, sGet, undefined, { ...fo, round: rf, rays }); } });
  if (o.anal) { const [a, b, hgt] = o.anal; fin(m, rf ? [[0.5 - a, botAt(a) * 0.95], [0.5 - (a + (b - a) * 0.6), botAt(a + (b - a) * 0.5) - hgt], [0.5 - b, botAt(b) - hgt * 0.5], [0.5 - b, botAt(b) * 0.95]] : [[0.5 - a, botAt(a) * 0.95], [0.5 - b, botAt(b) - hgt * 0.4], [0.5 - (a + (b - a) * 0.6), botAt(a) - hgt]], 4, sGet, undefined, { ...fo, onBody: rf ? [0, 3] : [0], round: rf, sharp: [2], rays: RAYS.anal }); }
  // pectorals: a pair behind the head, out and back and a little down
  const pl = o.pectoral ?? 0.14, ps = o.kind === 'shark' ? 0.24 : 0.28, px = 0.5 - ps, py = o.kind === 'shark' ? -D * 0.3 : -D * 0.12, pw = wid(ps) * 0.5;
  for (const sd of [-1, 1]) {
    const base = [px, py, sd * pw * 0.9];
    const pts = o.kind === 'shark' ? [base, [px - pl * 0.35, py - pl * 0.18, sd * (pw + pl * 0.95)], [px - pl * 0.6, py - pl * 0.15, sd * (pw + pl * 0.8)], [px - pl * 0.4, py, sd * pw * 0.9]] : [base, [px - pl * 0.55, py - pl * 0.1, sd * (pw + pl * 0.55)], [px - pl * 0.8, py - pl * 0.05, sd * (pw + pl * 0.3)], [px - pl * 0.3, py, sd * pw * 0.9]];
    fin(m, pts, 2, p => sOf(p[0]), () => sd, { ...fo, pivot: base, round: rf, sharp: o.kind === 'shark' ? [1] : [], rays: RAYS.pectoral });
  }
  const out = m.done();
  out.eye = [0.5 - eT, ey0, ez0, eR];
  out.gillAt = [gT, gCurve, o.gills ?? (o.kind === 'shark' ? 5 : 1), o.gillGap ?? 0.016];
  out.rays = RAYS;
  return out;
}
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm3 = v => { const l = Math.hypot(...v) || 1; return v.map(c => c / l); };
// an eyeball: a cap of a sphere (radius eR) on the surface point at, its pole along the surface's normal n, sunk a little into
// a socket, its cornea a little flattened; its points fin 9 with the eye's centre as their pivot (spine s, side sd); res: the
// cap's [around, from pole] divisions
function eyeball(m, at, n, eR, s, sd, [NA, NB] = [12, 7], sink = 0.55, flat = 0.8) {
  const c0 = [at[0] - n[0] * sink * eR, at[1] - n[1] * sink * eR, at[2] - n[2] * sink * eR];
  const t1 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], u = norm3(cross3(n, t1)), w = cross3(n, u);
  const pole = m.v(c0[0] + n[0] * eR * flat, c0[1] + n[1] * eR * flat, c0[2] + n[2] * eR * flat, s, sd, 9, c0);
  const rows = [];
  for (let b = 1; b <= NB; b++) {
    const th = b / NB * 1.9, row = [];
    for (let a = 0; a < NA; a++) { const ph = a / NA * Math.PI * 2, d = [0, 1, 2].map(i => n[i] * Math.cos(th) * flat + (u[i] * Math.cos(ph) + w[i] * Math.sin(ph)) * Math.sin(th)); row.push(m.v(c0[0] + d[0] * eR, c0[1] + d[1] * eR, c0[2] + d[2] * eR, s, sd, 9, c0)); }
    rows.push(row);
  }
  // (wound to face out: u x w is n, so the winding turns with the side the eye is on)
  const flip = sd < 0;
  for (let a = 0; a < NA; a++) flip ? m.tri(pole, rows[0][(a + 1) % NA], rows[0][a]) : m.tri(pole, rows[0][a], rows[0][(a + 1) % NA]);
  for (let b = 0; b + 1 < NB; b++) for (let a = 0; a < NA; a++) { const q = [rows[b][a], rows[b][(a + 1) % NA], rows[b + 1][(a + 1) % NA], rows[b + 1][a]]; flip ? m.quad(q[0], q[1], q[2], q[3]) : m.quad(q[0], q[3], q[2], q[1]); }
}

function rayBody(o) {
  const m = mesh(), S = 32, U = 24, span = o.span ?? 2.2, th = o.thickness ?? 0.12, pk = o.wingPeak ?? 0.38;
  // the wings' outline: half-span along the body (s from the head, 0, to the body's end, 1)
  const half = s => span / 2 * Math.pow(Math.sin(Math.PI * Math.min(1, s / (pk * 2))), 0.8) * (s < pk ? 1 : Math.pow(Math.max(0, 1 - (s - pk) / (1 - pk)), 0.9)) + 0.18 * (1 - s) * 0.4;
  const top = [], bot = [];
  for (let i = 0; i <= S; i++) {
    const s = i / S, x = 0.5 - s, hw = Math.max(half(s), 0.02), tr = [], br = [];
    for (let j = 0; j <= U; j++) {
      const u = j / U * 2 - 1, z = u * hw, t = th * Math.pow(Math.max(0, 1 - u * u), 0.8) * Math.sin(Math.PI * Math.min(1, s * 1.1 + 0.05)) * (1 - 0.6 * Math.abs(u)), sweep = -0.25 * Math.abs(u) ** 2 * span * 0.3;
      tr.push(m.v(x + sweep, t * 0.6, z, s, u, 0)); br.push(m.v(x + sweep, -t * 0.4, z, s, u, 0));
    }
    top.push(tr); bot.push(br);
  }
  for (let i = 0; i < S; i++) for (let j = 0; j < U; j++) { m.quad(top[i][j], top[i][j + 1], top[i + 1][j + 1], top[i + 1][j]); m.quad(bot[i][j], bot[i + 1][j], bot[i + 1][j + 1], bot[i][j + 1]); }
  for (let i = 0; i < S; i++) { m.quad(top[i][0], top[i + 1][0], bot[i + 1][0], bot[i][0]); m.quad(top[i][U], bot[i][U], bot[i + 1][U], top[i + 1][U]); }
  // cephalic fins: two lobes ahead of the mouth, curling in
  if (o.horns) for (const sd of [-1, 1]) { const b = [0.5, 0, sd * 0.11]; fin(m, [b, [0.5 + o.horns, -0.02, sd * 0.13], [0.5 + o.horns * 0.9, -0.03, sd * 0.07], [0.5, -0.01, sd * 0.06]], 2, p => 0, () => sd); }
  // the tail: a thin whip
  const tl = o.tail ?? 0.3, t0 = m.v(-0.5, 0.01, -0.02, 1, 0, 3), t1 = m.v(-0.5, 0.01, 0.02, 1, 0, 3), t2 = m.v(-0.5 - tl, 0.0, 0, 1 + tl, 0, 3);
  m.tri(t0, t1, t2); m.tri(t1, t0, t2);
  // eyes (near): on the sides of the head behind the horns, looking out and a little forward
  const lv = DETAIL[Math.max(0, Math.min(2, Math.round(o.detail ?? 0)))];
  if (lv.eye) for (const sd of [-1, 1]) eyeball(m, [0.485, 0.008, sd * 0.1], norm3([0.4, 0.15, sd]), o.eyeR ?? 0.008, 0.02, sd, lv.eye, 0.5);
  const out = m.done(); out.eye = [0.485, 0.008, 0.1, o.eyeR ?? 0.008]; out.gillAt = [0.3, 0, 5, 0.03];
  return out;
}

function turtleBody(o) {
  const m = mesh(), R = 20, C = 24, W = o.width ?? 0.8, H = o.height ?? 0.32;
  // the shell: a dome over an oval (the carapace), a flatter plastron below
  const rings = [];
  for (let r = 0; r <= R; r++) {
    const s = r / R, x = 0.45 - s * 0.9, k = Math.sqrt(Math.max(0, 1 - ((s - 0.45) / 0.55) ** 2)), ring = [];
    for (let c = 0; c < C; c++) { const a = c / C * Math.PI * 2, sz = Math.cos(a), sy = Math.sin(a); ring.push(m.v(x, sy > 0 ? sy * H * k : sy * H * 0.35 * k, sz * W / 2 * k * (1 + 0.06 * Math.cos(a * 2)), s, sz, 0)); }
    rings.push(ring);
  }
  for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) m.quad(rings[r][c], rings[r][(c + 1) % C], rings[r + 1][(c + 1) % C], rings[r + 1][c]);
  // the head on a short neck, the beak
  const hr = [], HR = 8, HC = 10;
  for (let r = 0; r <= HR; r++) { const s = r / HR, x = 0.42 + s * 0.28, rad = 0.09 * Math.sin(Math.PI * Math.min(1, 0.15 + s * 0.9)) + (o.beak ?? 0.04) * (s > 0.85 ? 0 : 0), ring = []; for (let c = 0; c < HC; c++) { const a = c / HC * Math.PI * 2; ring.push(m.v(x, 0.02 + Math.sin(a) * rad * 0.85, Math.cos(a) * rad, -s * 0.3, 0, 0)); } hr.push(ring); }
  for (let r = 0; r < HR; r++) for (let c = 0; c < HC; c++) m.quad(hr[r][c], hr[r][(c + 1) % HC], hr[r + 1][(c + 1) % HC], hr[r + 1][c]);
  // flippers: long paddles in front, short ones behind, each a flattened loft about its root (its pivot)
  const fl = o.flipper ?? 0.6;
  for (const [f, sd, at, len, back] of [[5, -1, 0.22, fl, 0.55], [5, 1, 0.22, fl, 0.55], [6, -1, -0.32, fl * 0.42, 0.3], [6, 1, -0.32, fl * 0.42, 0.3]]) {
    const pv = [at, -0.02, sd * W * 0.38], N = 8, ring = [];
    for (let k = 0; k <= N; k++) { const t = k / N, wdt = len * 0.22 * Math.sin(Math.PI * Math.min(1, 0.12 + t * 0.95)), cx = at - t * len * back, cz = sd * (W * 0.38 + t * len); ring.push([m.v(cx + wdt, -0.02, cz, 0.5, sd, f, pv), m.v(cx - wdt * 0.4, -0.02 - 0.012, cz, 0.5, sd, f, pv), m.v(cx - wdt * 0.4, -0.02 + 0.012, cz, 0.5, sd, f, pv)]); }
    for (let k = 0; k < N; k++) for (let e = 0; e < 3; e++) m.quad(ring[k][e], ring[k][(e + 1) % 3], ring[k + 1][(e + 1) % 3], ring[k + 1][e]);
  }
  return m.done();
}

function jellyBody(o) {
  const m = mesh(), R = 12, C = 28, H = o.height ?? 0.4;
  // the bell: a dome to its rim (spine 0 at the top, 1 at the rim), a thin wall
  const outer = [], inner = [];
  for (let r = 0; r <= R; r++) { const t = r / R, a = t * Math.PI / 2 * 1.08, ro = [], ri = []; for (let c = 0; c < C; c++) { const b = c / C * Math.PI * 2, rad = 0.5 * Math.sin(a) * (1 + 0.04 * Math.sin(b * 8) * t); ro.push(m.v(Math.cos(b) * rad, H * Math.cos(a), Math.sin(b) * rad, t, Math.cos(b), 0)); ri.push(m.v(Math.cos(b) * rad * 0.9, H * Math.cos(a) * 0.85 - 0.02, Math.sin(b) * rad * 0.9, t, Math.cos(b), 0)); } outer.push(ro); inner.push(ri); }
  for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) { m.quad(outer[r][c], outer[r + 1][c], outer[r + 1][(c + 1) % C], outer[r][(c + 1) % C]); m.quad(inner[r][c], inner[r][(c + 1) % C], inner[r + 1][(c + 1) % C], inner[r + 1][c]); }
  for (let c = 0; c < C; c++) m.quad(outer[R][c], inner[R][c], inner[R][(c + 1) % C], outer[R][(c + 1) % C]);
  // oral arms: frilled ribbons hanging below
  const A = o.arms ?? 4, AL = o.armLength ?? 0.4;
  for (let k = 0; k < A; k++) { const b = k / A * Math.PI * 2, N = 10, prev = []; for (let j = 0; j <= N; j++) { const t = j / N, y = -t * AL, r0 = 0.06 + 0.03 * Math.sin(t * 9 + k), w = 0.035 * (1 - t * 0.5); const a = m.v(Math.cos(b) * r0 - Math.sin(b) * w, y, Math.sin(b) * r0 + Math.cos(b) * w, 1 + t, 0, 7), c = m.v(Math.cos(b) * r0 + Math.sin(b) * w, y, Math.sin(b) * r0 - Math.cos(b) * w, 1 + t, 0, 7); if (j) m.quad(prev[0], prev[1], c, a); prev.splice(0, 2, a, c); } }
  return m.done();
}

function eelBody(o) {
  const m = mesh(), R = 64, C = 12, D = o.depth ?? 0.075, W = o.width ?? 0.06, F = o.fin ?? 0.03;
  // the body: round, a little deeper at the head, flattening side to side toward the tail; a blunt snout
  const rings = [];
  for (let r = 0; r <= R; r++) {
    const t = r / R, x = 0.5 - t, nose = Math.pow(Math.sin(Math.min(1, t / 0.06) * Math.PI / 2), 0.6), tail = 1 - Math.pow(Math.max(0, (t - 0.55) / 0.45), 1.6) * 0.92;
    const h = D * nose * (1 + 0.15 * Math.exp(-(((t - 0.1) / 0.06) ** 2))) * Math.max(tail, 0.25), w = W * nose * tail * (1 - 0.5 * Math.max(0, t - 0.5));
    const ring = []; for (let c = 0; c < C; c++) { const a = c / C * Math.PI * 2; ring.push(m.v(x, Math.sin(a) * h / 2, Math.cos(a) * w / 2, t, Math.cos(a), 0)); } rings.push(ring);
  }
  const tip = m.v(0.5 + 0.003, 0, 0, 0, 0, 0); for (let c = 0; c < C; c++) m.tri(tip, rings[0][(c + 1) % C], rings[0][c]);
  for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) m.quad(rings[r][c], rings[r][(c + 1) % C], rings[r + 1][(c + 1) % C], rings[r + 1][c]);
  const end = m.v(-0.5 - 0.004, 0, 0, 1, 0, 0); for (let c = 0; c < C; c++) m.tri(end, rings[R][c], rings[R][(c + 1) % C]);
  // the fin: a ribbon along the back from behind the head, round the tail, forward under the belly to the vent
  const hOf = t => D * Math.max(1 - Math.pow(Math.max(0, (t - 0.55) / 0.45), 1.6) * 0.92, 0.25) / 2;
  const strip = (t0, t1, sg, f) => { let prev = null; for (let k = 0; k <= 40; k++) { const t = t0 + (t1 - t0) * k / 40, x = 0.5 - t, y = sg * hOf(t) * 0.92, hgt = F * Math.sin(Math.PI * Math.min(1, (t - t0) / 0.08 + 0.01)) * (1 + 0.6 * t); const a = m.v(x, y, 0, t, 0, f), b = m.v(x, y + sg * hgt, 0, t, 0, f); if (prev) m.quad(prev[0], a, b, prev[1]); prev = [a, b]; } };
  strip(0.12, 1.0, 1, 1); strip(0.5, 1.0, -1, 4);
  // eyes (near): small, high on the head over the snout
  const lv = DETAIL[Math.max(0, Math.min(2, Math.round(o.detail ?? 0)))], eT = 0.035, eR = o.eyeR ?? 0.005;
  const nz = Math.pow(Math.sin(Math.min(1, eT / 0.06) * Math.PI / 2), 0.6), hh = D * nz * (1 + 0.15 * Math.exp(-(((eT - 0.1) / 0.06) ** 2))) / 2, ww = W * nz / 2, ea = 0.9;
  if (lv.eye) for (const sd of [-1, 1]) eyeball(m, [0.5 - eT, Math.sin(ea) * hh, sd * Math.cos(ea) * ww], norm3([0, Math.sin(ea) / hh, sd * Math.cos(ea) / ww]), eR, eT, sd, lv.eye, 0.5);
  const out = m.done(); out.eye = [0.5 - eT, Math.sin(ea) * hh, Math.cos(ea) * ww, eR]; out.gillAt = [0.1, 0, 1, 0.016];
  return out;
}

function combBody(o) {
  const m = mesh(), R = 24, C = 32, W = o.width ?? 0.6, rows = o.rows ?? 8;
  // an egg (spine 0 at the top, 1 at the mouth below), the comb rows standing a little proud, each point's side its angle round
  // (0..1), its fin 8 on a comb row
  const ring = [];
  for (let r = 0; r <= R; r++) {
    const t = r / R, y = 0.5 - t, rad = W / 2 * Math.sin(Math.PI * Math.min(1, 0.02 + t * 0.98)) * (1 + 0.12 * (t - 0.5)), row = [];
    for (let c = 0; c < C; c++) { const a = c / C * Math.PI * 2, onRow = Math.abs(((c / C * rows) % 1) - 0.5) > 0.42 && t > 0.12 && t < 0.88, rr = rad * (onRow ? 1.06 : 1); row.push(m.v(Math.cos(a) * rr, y, Math.sin(a) * rr, t, c / C, onRow ? 8 : 0)); }
    ring.push(row);
  }
  for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) m.quad(ring[r][c], ring[r + 1][c], ring[r + 1][(c + 1) % C], ring[r][(c + 1) % C]);
  return m.done();
}

function starBody(o) {
  const m = mesh(), n = o.arms ?? 5, H = o.height ?? 0.05;
  if (o.cushion) {
    // a puffed pentagon: rings out from the top, the sides bowed in between the points, flat beneath
    const R = 12, C = 60, top = m.v(0, H, 0, 0, 0, 0), rings = [];
    for (let r = 1; r <= R; r++) { const t = r / R, ring = []; for (let c = 0; c < C; c++) { const a = c / C * 2 * Math.PI, pent = 0.5 * (1 - 0.13 * (1 - Math.cos(n * a)) * 0.5 * 2), rad = pent * Math.sin(t * Math.PI / 2), y = H * Math.cos(t * Math.PI / 2) * (1 - 0.15 * t); ring.push(m.v(Math.cos(a) * rad, y, Math.sin(a) * rad, t, c / C, 0)); } rings.push(ring); }
    for (let c = 0; c < C; c++) m.tri(top, rings[0][(c + 1) % C], rings[0][c]);
    for (let r = 0; r + 1 < R; r++) for (let c = 0; c < C; c++) m.quad(rings[r][c], rings[r][(c + 1) % C], rings[r + 1][(c + 1) % C], rings[r + 1][c]);
    const bot = m.v(0, 0, 0, 0, 0, 0); for (let c = 0; c < C; c++) m.tri(bot, rings[R - 1][c], rings[R - 1][(c + 1) % C]);
    return m.done();
  }
  // the disc, then each arm a tapering tube lying out from it, round above, flatter beneath, its tip rounded
  const disc = o.disc ?? 0.06, w0 = o.armWidth ?? 0.055, w1 = o.tipWidth ?? 0.025, S = 14, C = 10;
  for (let k = 0; k < n; k++) {
    const a = k / n * 2 * Math.PI, d = [Math.cos(a), Math.sin(a)], sd = [-d[1], d[0]], rings = [];
    for (let i = 0; i <= S; i++) {
      const t = i / S, r = disc * 0.5 + (0.5 - disc * 0.5) * t, w = (w0 + (w1 - w0) * t) * (i === S ? 0.4 : 1) * 0.5, hgt = H * (1 - 0.5 * t) * (i === S ? 0.5 : 1), ring = [];
      for (let c = 0; c < C; c++) { const b = c / C * 2 * Math.PI, cx = Math.cos(b), cy = Math.sin(b); ring.push(m.v(d[0] * r + sd[0] * cx * w, (cy > 0 ? cy * hgt : cy * hgt * 0.35) + hgt * 0.35, d[1] * r + sd[1] * cx * w, t, k / n, 10)); }
      rings.push(ring);
    }
    for (let i = 0; i < S; i++) for (let c = 0; c < C; c++) m.quad(rings[i][c], rings[i + 1][c], rings[i + 1][(c + 1) % C], rings[i][(c + 1) % C]);
    const tip = m.v(d[0] * 0.505, H * 0.3, d[1] * 0.505, 1, k / n, 10); for (let c = 0; c < C; c++) m.tri(rings[S][c], tip, rings[S][(c + 1) % C]);
  }
  // the disc's top: a low dome joining the arms
  const DC = 30, cen = m.v(0, H * 1.1, 0, 0, 0, 0), dr = []; for (let c = 0; c < DC; c++) { const a = c / DC * 2 * Math.PI; dr.push(m.v(Math.cos(a) * disc * 0.75, H * 0.7, Math.sin(a) * disc * 0.75, 0.05, c / DC, 0)); }
  for (let c = 0; c < DC; c++) m.tri(cen, dr[(c + 1) % DC], dr[c]);
  return m.done();
}

export function buildCreature(o) {
  const p = { ...(PRESETS[o.preset] ?? {}), ...o };
  const kind = p.kind ?? 'fish';
  const body = kind === 'ray' ? rayBody(p) : kind === 'turtle' ? turtleBody(p) : kind === 'jelly' ? jellyBody(p) : kind === 'eel' ? eelBody(p) : kind === 'comb' ? combBody(p) : kind === 'star' ? starBody(p) : fishBody(p);
  return { kind, mode: p.mode ?? (kind === 'ray' ? 'mobuliform' : kind === 'turtle' ? 'flipper' : kind === 'jelly' || kind === 'comb' ? 'bell' : kind === 'eel' ? 'anguilliform' : kind === 'star' ? 'crawl' : 'carangiform'), jaw: p.jaw ?? 0.1, ...body };
}

// ---- how it moves: the offset added to a body point at rest (body units: the creature one long), for a swimming phase
// (radians), a speed (body lengths a second: more vigour), a turn (rad/s: the body bends into it)
const MODES = { carangiform: 0, labriform: 1, thunniform: 2, mobuliform: 3, flipper: 4, bell: 5, anguilliform: 6, crawl: 7 };
// the lower jaw dropped by gape (body units at the snout), hinged at jaw (spine share from the nose)
const jawDrop = (s, p, gape, jaw) => (gape > 0 && s < jaw && p[1] < 0 ? -gape * (1 - s / jaw) : 0);
// edge and ray (a fin's point: how near its margin, which ray) add a fin's flutter: a ripple running back along the dorsal,
// anal and tail fins, stronger toward the margin; the pectorals rowing, their leading rays ahead of the trailing ones (more in
// labriform swimmers, which swim with them). Without them (0), fins move as before.
export function swimOffset({ spine: s, side, fin, pivot = [0, 0, 0], position: p, edge = 0, ray = 0 }, { phase, speed = 1, turn = 0, mode = 'carangiform', amplitude = 1, gape = 0, jaw = 0.1 }) {
  const md = MODES[mode] ?? 0, A = amplitude * Math.min(1.4, 0.55 + 0.25 * speed);
  if (md === 6) { const z = A * (0.025 + 0.07 * s) * Math.sin(phase - s * 2 * Math.PI * 1.6) + Math.max(-2, Math.min(2, turn)) * 0.05 * s; return [0, jawDrop(s, p, gape, jaw), z]; }
  // a sea star creeping: each arm's tip lifting and curling a little in its own time, the disc still
  if (md === 7) return [0, (fin === 10 ? A * 0.035 * s * s * Math.sin(phase + side * 2 * Math.PI) : 0), 0];
  if (md <= 2) {
    const env = md === 2 ? 0.02 + 0.16 * Math.max(0, (s - 0.55) / 0.45) ** 1.5 : (md === 1 ? 0.35 : 1) * (0.015 + 0.1 * s * s);
    let z = A * env * Math.sin(phase - s * 2 * Math.PI * (md === 2 ? 0.8 : 1.1)) + Math.max(-2, Math.min(2, turn)) * 0.06 * s * s;
    let y = 0;
    if (fin === 2) { const f = md === 1 ? 1 : 0.25; y += f * 0.06 * Math.sin(phase * (md === 1 ? 1 : 0.5)) * Math.abs(p[2]) * 4; z += f * 0.03 * Math.sin(phase + 1) * Math.sign(side); }
    // (the flutter)
    if (fin === 1 || fin === 3 || fin === 4) z += A * 0.012 * edge * edge * Math.sin(phase * 2 - ray * 0.7);
    if (fin === 2) { const f = md === 1 ? 1 : 0.35, w = phase * (md === 1 ? 1 : 0.5) - ray * 0.3; y += f * 0.022 * edge * Math.sin(w); z += f * 0.014 * edge * edge * Math.sin(w + 1.2) * Math.sign(side); }
    return [0, y + jawDrop(s, p, gape, jaw), z];
  }
  if (md === 3) { const u = Math.abs(side); return [0, A * 0.22 * Math.pow(u, 1.6) * Math.sin(phase - u * 1.4) + 0.012 * Math.sin(phase + 0.5), 0]; }
  if (md === 4) {
    if (fin !== 5 && fin !== 6) return [0, 0.004 * Math.sin(phase * 2), 0];
    const d = [p[0] - pivot[0], p[1] - pivot[1], p[2] - pivot[2]], r = Math.hypot(d[0], d[2]), k = fin === 5 ? 1 : 0.35, a = A * k * 0.9 * Math.sin(phase);
    return [-r * 0.25 * k * Math.cos(phase) * 0.6, Math.sin(a) * r, 0];
  }
  // bell: the rim draws in and the dome squeezes, then slowly relaxes
  const pulse = Math.pow(Math.max(0, Math.sin(phase)), 2), rim = Math.min(1, s) ** 2;
  return [-p[0] * 0.18 * rim * pulse * A, -p[1] * 0.12 * pulse * A + (fin === 7 ? 0.04 * Math.sin(phase - (s - 1) * 6) : 0), -p[2] * 0.18 * rim * pulse * A];
}

