// Parcels: blocks cut into lots, two ways.
// - Frontage strips (after Vanegas et al. 2012, "Procedural generation of parcels in urban modeling"): the block's straight
//   skeleton gives each street edge its own face; the face up to a lot depth is that edge's strip, cut across into lots
//   every so many metres of frontage. What lies deeper than the lot depth is the block's inside (gardens, a courtyard).
// - Oriented-box splitting (OBB, the same paper's second method): cut the block across its smallest bounding box's long
//   axis, again and again, until lots are small enough; a cut that would leave a lot with no street frontage is moved.
// Every lot knows the street edge it fronts. Browser-safe.
import { straightSkeleton, inset } from './skeleton.js';
import { signedArea, clipHalfPlane, splitByLine, minAreaRect, simplifyPolygon, distToSegment, dedupe, centroid } from './geom2.js';
import { rng } from '../rand.js';

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const len = a => Math.hypot(a[0], a[1]);

// which edges of a lot lie on the block's outline (the street): [{ a, b, len }] and the longest
export function frontage(lot, block, tol = 0.05) {
  const out = [];
  for (let i = 0; i < lot.length; i++) {
    const a = lot[i], b = lot[(i + 1) % lot.length], m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], L = len(sub(b, a));
    if (L < 1e-6) continue;
    for (let j = 0; j < block.length; j++) {
      if (distToSegment(m[0], m[1], block[j], block[(j + 1) % block.length]).d < tol && distToSegment(a[0], a[1], block[j], block[(j + 1) % block.length]).d < tol && distToSegment(b[0], b[1], block[j], block[(j + 1) % block.length]).d < tol) { out.push({ a, b, len: L, edge: j }); break; }
    }
  }
  return out;
}

// What a lot holds on the heap, in 4-byte words: its record, its polygon of a few corners and its front, and a caller's
// copy of its attributes
const LOT_WORDS = 192;
// What cutting lots costs, counted (for a caller that gives a counter: tally, { add(n) }, an op's geo/limits.js
// workCounter) before each step, in pairs of corners: a lot's corners against the block's (its frontage), against another
// lot's (the edge they share, their union), against its own (its smallest box), and a cut against each piece of its strip
const PAIRS = Object.freeze({ split: 8, piece: 1 / 4 });

// Frontage strips. block: polygon (either orientation). Options: depth (m), width [min, max] of a lot's frontage (m),
// seed, simplify (m: outline straightened first so curved streets give whole lots), minArea (m²: smaller pieces join
// their neighbour along the strip), mem (an account, { reserve(words, what) }: a node's, geo/limits.js nodeMemory) the
// lots are counted against before they are cut, as many as each street edge's frontage may give, and tally (a counter,
// { add(n) }: an op's, geo/limits.js workCounter) the cutting and merging, in PAIRS (none: nothing counted).
// Returns { block (ccw, cleaned), lots: [{ poly, edge, front: [a, b], depth, area, corner }], inner: [polys], ok }.
export function stripParcels(blockIn, { depth = 20, width = [6, 12], seed = 0, simplify = 1, minArea = 20, mem = null, tally = null } = {}) {
  let block = dedupe(blockIn, 1e-7);
  if (signedArea(block) < 0) block = block.slice().reverse();
  if (simplify > 0) block = simplifyPolygon(block, simplify);
  const sk = straightSkeleton(block, { clean: 0 });
  if (!sk.ok) return { block, lots: [], inner: [block], ok: false };
  const r = rng(seed | 0), lots = [];
  for (const f of sk.faces) {
    const a = block[f.edge], b = block[(f.edge + 1) % block.length], e = sub(b, a), L = len(e), d = [e[0] / L, e[1] / L], n = [-d[1], d[0]];
    // the face up to the lot depth: h = n . (p - a) <= depth  ->  (-n) . p >= ... ; as n . p <= depth + n . a
    const face = f.nodes.map(i => [sk.nodes[i][0], sk.nodes[i][1]]);
    const strip = clipHalfPlane(face, n[0], n[1], depth + n[0] * a[0] + n[1] * a[1]);
    if (strip.length < 3 || signedArea(strip) < 1e-6) continue;
    // the strip's extent along the edge (corner pieces reach past the edge's ends along the bisectors)
    let s0 = Infinity, s1 = -Infinity;
    for (const p of strip) { const s = (p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]; s0 = Math.min(s0, s); s1 = Math.max(s1, s); }
    // cuts across the edge: lots of a frontage drawn from width, the last one stretched to fit
    // (no more of them than the edge's length over the narrowest frontage, and a piece either side of each cut: counted first)
    mem?.reserve(LOT_WORDS * (Math.floor(L / Math.min(width[0], width[1])) + 2), "the lots (along a street edge's frontage)");
    const cuts = []; let s = 0;
    for (;;) { const w = width[0] + (width[1] - width[0]) * r(); if (s + w > L - width[0] * 0.5) break; s += w; cuts.push(s); }
    let pieces = [{ poly: strip, from: s0, to: s1 }];
    for (const c of cuts) {
      tally?.add(PAIRS.piece * pieces.length + PAIRS.split * strip.length);
      const next = [];
      for (const pc of pieces) {
        if (c <= pc.from || c >= pc.to) { next.push(pc); continue; }
        const p = [a[0] + d[0] * c, a[1] + d[1] * c], { left, right } = splitByLine(pc.poly, p, n);
        // left of the line along n is the side toward a (smaller s)
        for (const q of left) next.push({ poly: q, from: pc.from, to: c });
        for (const q of right) next.push({ poly: q, from: c, to: pc.to });
      }
      pieces = next;
    }
    for (const pc of pieces) {
      const A = signedArea(pc.poly); if (A < 1e-6) continue;
      const fa = Math.max(0, pc.from), fb = Math.min(L, pc.to);
      lots.push({ poly: pc.poly, edge: f.edge, front: fb > fa ? [[a[0] + d[0] * fa, a[1] + d[1] * fa], [a[0] + d[0] * fb, a[1] + d[1] * fb]] : null, depth, area: A, corner: pc.from < 0 || pc.to > L });
    }
  }
  // tiny pieces (a corner sliver, a lot with no frontage) join the lot they share the most edge with
  mergeSmall(lots, minArea, tally);
  return { block, lots, inner: inset(block, depth, sk), ok: true };
}

// lots below minArea (or with no frontage) are merged into a neighbour sharing an edge with them; tally: each small lot's
// corners against every other lot's counted before it looks (corners: all the lots' corners, kept as they merge)
function mergeSmall(lots, minArea, tally = null) {
  let changed = true, guard = 0, corners = 0;
  if (tally) for (const l of lots) corners += l.poly.length;
  while (changed && guard++ < 50) {
    changed = false;
    for (let i = 0; i < lots.length; i++) {
      const L = lots[i]; if (L.area >= minArea && L.front) continue;
      tally?.add(L.poly.length * corners);
      let best = -1, bl = 0;
      for (let j = 0; j < lots.length; j++) { if (j === i) continue; const s = sharedLength(L.poly, lots[j].poly); if (s > bl + 1e-9) { bl = s; best = j; } }
      if (best < 0) continue;
      tally?.add(2 * (lots[best].poly.length + L.poly.length) ** 2);
      const u = union2(lots[best].poly, L.poly);
      if (!u) continue;
      const M = lots[best];
      corners += u.length - M.poly.length - L.poly.length;
      M.poly = u; M.area = signedArea(u); M.corner = M.corner || L.corner;
      if (!M.front && L.front) { M.front = L.front; M.edge = L.edge; }
      lots.splice(i, 1); changed = true; break;
    }
  }
}

const onSeg = (p, a, b, tol = 1e-6) => distToSegment(p[0], p[1], a, b).d < tol;
function sharedLength(P, Q) {
  let s = 0;
  for (let i = 0; i < P.length; i++) {
    const a = P[i], b = P[(i + 1) % P.length];
    for (let j = 0; j < Q.length; j++) {
      const c = Q[j], d = Q[(j + 1) % Q.length];
      // overlap of collinear segments ab and cd (opposite directions in two ccw neighbours)
      if (!(onSeg(c, a, b) || onSeg(d, a, b) || onSeg(a, c, d) || onSeg(b, c, d))) continue;
      const L = len(sub(b, a)); if (L < 1e-9) continue;
      const u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
      if (Math.abs((d[0] - c[0]) * u[1] - (d[1] - c[1]) * u[0]) > 1e-6 * (len(sub(d, c)) + 1)) continue;
      if (Math.abs((c[0] - a[0]) * u[1] - (c[1] - a[1]) * u[0]) > 1e-6) continue;
      const t0 = 0, t1 = L, tc = (c[0] - a[0]) * u[0] + (c[1] - a[1]) * u[1], td = (d[0] - a[0]) * u[0] + (d[1] - a[1]) * u[1];
      s += Math.max(0, Math.min(t1, Math.max(tc, td)) - Math.max(t0, Math.min(tc, td)));
    }
  }
  return s;
}

// the union of two ccw polygons that share part of their outlines (and do not overlap): the outline walked round both,
// the shared stretch left out. Both get the other's points that lie on their edges first, so shared stretches match exactly.
export function union2(P0, Q0) {
  const insertOn = (P, Q) => {
    const out = [];
    for (let i = 0; i < P.length; i++) {
      const a = P[i], b = P[(i + 1) % P.length]; out.push(a);
      const on = Q.filter(q => onSeg(q, a, b, 1e-6) && len(sub(q, a)) > 1e-7 && len(sub(q, b)) > 1e-7).map(q => [q, len(sub(q, a))]).sort((x, y) => x[1] - y[1]);
      for (const [q] of on) out.push(q);
    }
    return out;
  };
  const P = insertOn(P0, Q0), Q = insertOn(Q0, P0);
  const key = p => `${Math.round(p[0] * 1e5)},${Math.round(p[1] * 1e5)}`;
  // directed edges of both; an edge whose reverse is also present is shared and dropped
  const edges = [];
  for (const R of [P, Q]) for (let i = 0; i < R.length; i++) edges.push([R[i], R[(i + 1) % R.length]]);
  const set = new Set(edges.map(([a, b]) => key(a) + '>' + key(b)));
  const keep = edges.filter(([a, b]) => !set.has(key(b) + '>' + key(a)) && key(a) !== key(b));
  if (keep.length === edges.length) return null;   // nothing shared
  const from = new Map(); for (const e of keep) { const k = key(e[0]); if (!from.has(k)) from.set(k, []); from.get(k).push(e); }
  const start = keep[0], out = []; let cur = start, guard = 0;
  do { out.push(cur[0]); const nx = from.get(key(cur[1])); if (!nx || !nx.length) return null; cur = nx.shift(); } while (cur !== start && guard++ < keep.length + 2);
  if (guard > keep.length) return null;
  const u = dedupe(out, 1e-7);
  return Math.abs(signedArea(u) - signedArea(P0) - signedArea(Q0)) < 1e-6 * (Math.abs(signedArea(u)) + 1) ? simplifyStraight(u) : null;
}
// drop points that lie on the straight line between their neighbours
function simplifyStraight(p) {
  const out = p.slice();
  for (let i = 0; i < out.length && out.length > 3; i++) {
    const a = out[(i - 1 + out.length) % out.length], b = out[i], c = out[(i + 1) % out.length];
    if (Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) < 1e-9 * (len(sub(c, a)) + 1)) { out.splice(i, 1); i--; }
  }
  return out;
}

// Oriented-box splitting. Options: maxArea (m²: lots larger are split), minWidth (m: no lot narrower than this along its
// street), seed, jitter (0..0.5: how far from the middle a cut may fall), maxDepth (recursion), mem (an account the lots
// are counted against as each is made, as stripParcels', and tally the cutting as stripParcels'). A cut leaving a piece
// with no frontage is tried at the box's other axis; if that fails too the lot stays whole.
// Returns { block, lots: [{ poly, area, front: [a, b] | null }] }.
export function obbParcels(blockIn, { maxArea = 600, minWidth = 8, seed = 0, jitter = 0.2, maxDepth = 14, mem = null, tally = null } = {}) {
  let block = dedupe(blockIn, 1e-7);
  if (signedArea(block) < 0) block = block.slice().reverse();
  const r = rng(seed | 0), lots = [];
  const hasFront = p => { tally?.add(p.length * block.length); return frontage(p, block).some(f => f.len >= minWidth * 0.5); };
  const split = (poly, depth) => {
    const A = signedArea(poly);
    if (A <= maxArea || depth >= maxDepth) { mem?.reserve(LOT_WORDS, 'the lots'); lots.push(poly); return; }
    tally?.add(poly.length * poly.length);
    const box = minAreaRect(poly);
    for (const [ax, az, half] of [[box.ux, box.uz, box.hl], [-box.uz, box.ux, box.hw]]) {
      const axis = [ax, az];
      if (half * 2 < minWidth * 2) continue;
      // the jittered middle first, then further out on either side
      const j = (r() - 0.5) * 2 * jitter;
      for (const f of [j, 0.3, -0.3, 0.55, -0.55]) {
        const t = f * half, p = [box.cx + axis[0] * t, box.cz + axis[1] * t];
        tally?.add(PAIRS.split * poly.length);
        const { left, right } = splitByLine(poly, p, [-axis[1], axis[0]]);
        const pieces = [...left, ...right];
        if (pieces.length < 2 || pieces.some(q => !hasFront(q) && signedArea(q) > 1)) continue;
        for (const q of pieces) split(q, depth + 1);
        return;
      }
    }
    mem?.reserve(LOT_WORDS, 'the lots');
    lots.push(poly);
  };
  split(block, 0);
  if (tally) { let corners = 0; for (const p of lots) corners += p.length; tally.add(corners * block.length); }
  return { block, lots: lots.map(p => { const f = frontage(p, block).sort((x, y) => y.len - x.len)[0]; return { poly: p, area: signedArea(p), front: f ? [f.a, f.b] : null }; }) };
}

export { centroid };
