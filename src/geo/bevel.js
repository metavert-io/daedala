// Bevel and chamfer: chosen edges of a polygon mesh replaced by a strip of `segments` faces following a profile, with
// clean corners.
//
// Around every point the faces form a fan (its one-ring, in order). The chosen edges at a point split its fan into sectors.
//   - A sector between two chosen edges gets one new point, `width` from both edges, measured in the sector's mean plane
//     along its bisector (w / sin(theta / 2) from the point, theta the sector's angle, reflex sectors included): every
//     corner of the sector's faces moves there, so a flat face cut into triangles stays flat.
//   - A chosen edge that ends at the point (the only one there) ends by sliding: its two new points run along the edges
//     beside it, `width` from its line. The faces beyond get the edge's end profile spliced in where the point was (one face:
//     the profile replaces its corner; several in one plane: they become one polygon without the point, cut into
//     triangles; several not in a plane: they keep the point and a cap fills between it and the profile).
// Each end of a chosen edge has a profile from its two new points A and B: a superellipse quarter in the frame of the corner
// M it rounds off (the point itself where two chosen edges meet in a chain, the foot on the edge at a corner of three or
// more), O = A + B - M, P(t) = O + X(t)(A - O) + Y(t)(B - O) with X^e + Y^e = 1: tangent to both faces at its ends. The
// strip between an edge's two end profiles is `segments` quads. Where three chosen edges meet, the hole their profiles
// leave is filled by a triangular grid on the matching superellipsoid octant (a sphere's octant for a round profile on a
// box: its exact rounded corner); four or more by rings round a middle point.
//
// Profile e from `profile` (0..1): e = 2^(4 profile - 1): 0.25 a straight chamfer, 0.5 round (a circle where the faces
// meet square), toward 1 squarer, toward 0 a concave cove.
//
// The width is held back where faces would overlap:
//   - along an edge, by its length: the new points at its two ends may together run no further along it than it is long;
//   - by nearby features: a new point may come no nearer another bevelled edge it does not touch than that edge's own bevel
//     reaches (the first width where the two would meet, solved exactly per edge, times PROXIMITY); then the inner lines
//     of the strips are checked against each other and narrowed where a curved feature still bulges across a straight one;
//   - eased: a narrowed point narrows its neighbours along the strip (TAPER) and the other side of its profile (LEGS), so
//     there is never a notch.
// Before that the mesh is tidied (prepare): an edge at a bevelled point shorter than a tenth of the width (a boolean's
// near-duplicate points) is collapsed; a point in the middle of a straight run of chosen edges close to a corner is
// dissolved into the run (as long as no face turns over or, being a big convex polygon, bends a corner back); and a long
// chosen edge that another feature comes near is split at the feet of that feature's points (triangles fanned across the
// new points), so its bevel can narrow there and nowhere else. A flat face's own diagonals to a point that moves set no
// limit: where its triangles turn over, the faces round them (polygons too) are cut again from their outline, a few steps
// out first and further only if that fails (a wheel's face is one flat region of thousands of long slivers); points inside
// such a piece (a remesh's) go back in, moved into it if a fold had carried them out.
//
// Where a chosen edge ends against a face (a plate's end against a bar's side), the point leaves every far face beside it:
// the first takes the profile in its place, the rest the profile's far end. A sector bent along an edge it holds that is
// not bevelled (a notch's floor and wall) gets its point on that crease, not on a mean plane's bisector. A sharp edge that
// is not bevelled is a wall a moving point stops short of (a pad whose side is lower than the bevel).
//
// bevel(g, s, where) -> { geometry, detail }.
import { Geometry, TYPES } from './geometry.js';
import { meshEdges, edgeAngles, selectEdges, earClip } from './edges.js';
import { fail } from '../errors.js';

// numeric keys for pairs (an edge or point and a point): far quicker than strings for millions of entries
const KEY = 67108864;
const pk = (a, b) => a * KEY + b;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = a => Math.hypot(a[0], a[1], a[2]);
const unit = a => { const l = len(a); return l > 1e-30 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0]; };

export function bevel(g0, s, where = {}) {
  const t0 = performance.now();
  // the chosen edges, on the mesh as it came; then the mesh tidied for the clamp (collinear points near a corner dissolved,
  // long chosen edges split where other features come near), and the same edges chosen on it
  const first = chooseEdges(g0, s, where), prep = prepare(g0, first, s.width);
  const g = prep ? prep.g : g0, E = prep ? meshEdges(g) : first.E, twin = prep ? twinsOf(g, E) : first.twin;
  const sel = prep ? choosePairs(E, twin, prep.chosen) : first.sel;
  const unbevelable = first.unbevelable;
  const Pin = g.P, vp = g.vertPoint, st = g.primStart, nv = g.vertCount, np = g.primCount;
  const { next, prev, edgeOf, primOf } = E, n = s.segments, ex = 2 ** (4 * s.profile - 1);
  const pos = i => [Pin[i * 3], Pin[i * 3 + 1], Pin[i * 3 + 2]];
  const isFace = p => g.primClosed[p] === 1 && st[p + 1] - st[p] >= 3;

  // fans: the corners round each point, in order (next corner across the outgoing side)
  const fanOf = new Int32Array(nv).fill(-1), fans = [];
  for (let p = 0; p < np; p++) {
    if (!isFace(p)) continue;
    for (let c0 = st[p]; c0 < st[p + 1]; c0++) {
      if (fanOf[c0] >= 0) continue;
      let c = c0, closed = false;
      for (let guard = 0; guard <= nv; guard++) { const t = twin[prev[c]]; if (t < 0) break; c = t; if (c === c0) { closed = true; break; } }
      const list = []; let d = c;
      for (let guard = 0; guard <= nv; guard++) { list.push(d); fanOf[d] = fans.length; const t = twin[d]; if (t < 0) break; d = next[t]; if (d === c) break; }
      fans.push({ v: vp[c], corners: list, closed });
    }
  }
  const chosenAt = f => { const out = [], L = f.corners; for (let i = 0; i < L.length; i++) { if (!f.closed && i === L.length - 1) continue; if (sel[edgeOf[L[i]]]) out.push(i); } return out; };
  // open fans (points on a mesh's border) can end one chosen edge, not more: their chosen edges are dropped (until none are)
  let skipped = 0;
  for (let changed = true; changed;) {
    changed = false;
    for (const f of fans) { if (f.closed) continue; const S = chosenAt(f); if (S.length >= 2) { for (const i of S) { sel[edgeOf[f.corners[i]]] = 0; skipped++; } changed = true; } }
  }
  let chosen = 0; for (let k = 0; k < E.count; k++) if (sel[k]) chosen++;

  // ------------------------------------------------------------------ new points, at unit width first (for the clamp)
  // newPts: { from (source point), dir (offset per metre of width), at (fixed position, for profile points later) }
  const newPts = [], rep = new Array(nv), ins = new Map();   // rep: corner -> [point ids]; ins: 'edge:point' -> id
  const addPt = (from, dir) => { newPts.push({ from, dir }); return np0 + newPts.length - 1; };
  const np0 = g.pointCount;
  const limits = [];                                          // [displacement along an edge per unit width, the edge, its point, new point]
  const advance = new Map();                                  // 'edge:point' -> the most any new point there runs along that edge per unit width
  const movesAt = new Uint8Array(g.pointCount);               // points that get new points (their edges' far ends move too)
  const work = [];
  for (const f of fans) { const S = chosenAt(f); if (S.length) { work.push({ f, S }); movesAt[f.v] = 1; } }
  const flatEdge = k => { const h0 = E.he[E.heStart[k]], h1 = twin[h0]; if (h1 < 0) return false; const p0 = primOf[h0], p1 = primOf[h1]; return E.normal[p0 * 3] * E.normal[p1 * 3] + E.normal[p0 * 3 + 1] * E.normal[p1 * 3 + 1] + E.normal[p0 * 3 + 2] * E.normal[p1 * 3 + 2] > 1 - 1e-9; };
  const along = (k, v, a, id) => { if (!(a > 0)) return; limits.push([a, k, v, id]); const key = pk(k, v); advance.set(key, Math.max(advance.get(key) ?? 0, a)); };
  const dirOf = (k, v) => { const a = E.a[k], b = E.b[k], o = a === v ? b : a; return unit(sub(pos(o), pos(v))); };
  // the faces of a run of corners: mean normal and the angle they make at the point
  // the sharpest edge inside a run of corners (between consecutive faces), if it turns more than BENT degrees; else -1
  const bentAt = cs => {
    let best = -1, bestCos = Math.cos(BENT * Math.PI / 180);
    for (let i = 0; i + 1 < cs.length; i++) {
      const p = primOf[cs[i]], q = primOf[cs[i + 1]], c = E.normal[p * 3] * E.normal[q * 3] + E.normal[p * 3 + 1] * E.normal[q * 3 + 1] + E.normal[p * 3 + 2] * E.normal[q * 3 + 2];
      if (c < bestCos) { bestCos = c; best = edgeOf[cs[i]]; }
    }
    return best;
  };
  const sectorInfo = cs => {
    let nrm = [0, 0, 0], theta = 0;
    for (const c of cs) {
      const p = primOf[c]; nrm = add(nrm, mul([E.normal[p * 3], E.normal[p * 3 + 1], E.normal[p * 3 + 2]], E.area[p]));
      // (the corner's angle inside its face, signed about the face's normal: a concave face's reflex corner counts more
      // than a straight angle; measured unsigned it came out as its complement and the point went the wrong way)
      const v = pos(vp[c]), a = sub(pos(vp[next[c]]), v), b = sub(pos(vp[prev[c]]), v), nf = [E.normal[p * 3], E.normal[p * 3 + 1], E.normal[p * 3 + 2]];
      let ang = Math.atan2(dot(cross(a, b), nf), dot(a, b)); if (ang < 0) ang += 2 * Math.PI;
      theta += ang;
    }
    return { nrm: unit(nrm), theta };
  };
  const ends = new Map();     // 'edge:point' -> { X, Y, M (array), kind } : the end of a chosen edge at a point
  const corners3 = [];        // fans where three or more chosen edges meet: { f, S, sectors }
  const terminals = [];       // fans where one chosen edge ends: { f, s, A, B, far: [corner runs] }
  for (const { f, S } of work) {
    const L = f.corners, m = L.length, v = f.v, V = pos(v);
    const at = i => L[((i % m) + m) % m];
    if (S.length >= 2) {
      // mitre sectors between consecutive chosen edges (closed fans only)
      const sectors = [];
      for (let j = 0; j < S.length; j++) {
        const sa = S[j], sb = S[(j + 1) % S.length], cs = [];
        for (let i = sa + 1; ; i++) { cs.push(at(i)); if (((i % m) + m) % m === sb) break; }
        const ka = edgeOf[at(sa)], kb = edgeOf[at(sb)], { nrm, theta } = sectorInfo(cs);
        // the bisector: from edge a's direction, turned into the sector by half its angle
        const da = dirOf(ka, v), ta = unit(sub(da, mul(nrm, dot(da, nrm))));
        const inward = unit(cross(nrm, ta));
        // which way is into the sector: turning edge a's direction by the sector's angle one way or the other, the way that
        // lands on edge b (near a straight angle, where both land alike, toward the middle of the sector's faces by area)
        const db = dirOf(kb, v), tb = unit(sub(db, mul(nrm, dot(db, nrm))));
        let side = dot(add(mul(ta, Math.cos(theta)), mul(inward, Math.sin(theta))), tb) - dot(add(mul(ta, Math.cos(theta)), mul(inward, -Math.sin(theta))), tb);
        if (Math.abs(Math.sin(theta)) < 0.05) {
          let m = [0, 0, 0];
          for (const c of cs) { const q = primOf[c]; m = add(m, mul(sub([E.centre[q * 3], E.centre[q * 3 + 1], E.centre[q * 3 + 2]], V), E.area[q])); }
          side = dot(m, inward);
        }
        const into = side >= 0 ? inward : mul(inward, -1);
        const half = Math.min(Math.max(theta / 2, 0.05), Math.PI - 0.05), bis = add(mul(ta, Math.cos(half)), mul(into, Math.sin(half)));
        let dir = mul(bis, 1 / Math.sin(half));
        // a sector bent along an edge it holds (a notch's floor and wall, meeting in a crease that is not bevelled) has no
        // mean plane to find a bisector in: the point slides along that crease instead, about the width from both chosen
        // edges, so it stays on the surface (a point off it twisted the strips that end there)
        const crease = bentAt(cs);
        if (crease >= 0) {
          const de = dirOf(crease, v), sa2 = len(cross(de, dirOf(ka, v))), sb2 = len(cross(de, dirOf(kb, v)));
          dir = mul(de, 2 / Math.max(sa2 + sb2, 0.1));
        }
        const id = addPt(v, dir);
        for (const c of cs) rep[c] = [id];
        // room: along every edge from the point that bounds or crosses the sector (but not along a flat face's own
        // diagonals to a point that moves too: how a boolean happened to cut the face into triangles says nothing about the
        // room there; nearby features are measured below, and the flat region is cut again if its triangles turn over)
        const ks = [ka, kb]; for (const c of cs.slice(0, -1)) { const k = edgeOf[c]; if (!(flatEdge(k) && movesAt[E.a[k] === v ? E.b[k] : E.a[k]])) ks.push(k); }
        for (const k of ks) along(k, v, dot(dir, dirOf(k, v)), id);
        sectors.push({ id, ka, kb });
      }
      for (let j = 0; j < S.length; j++) {
        const k = edgeOf[at(S[j])], before = sectors[(j - 1 + S.length) % S.length].id, after = sectors[j].id;
        ends.set(pk(k, v), { X: before, Y: after, M: S.length === 2 ? V : null, k, v });
      }
      if (S.length >= 3) corners3.push({ f, S, sectors });
    } else {
      // one chosen edge ends here: slide along the edges beside it
      const s0 = S[0], k = edgeOf[at(s0)], de = dirOf(k, v);
      const slide = (c, side) => {
        const kk = edgeOf[side], d = dirOf(kk, v), sn = len(cross(d, de));
        const a = 1 / Math.max(sn, 0.05);
        const id = addPt(v, mul(d, a));
        along(kk, v, a, id);
        rep[c] = [id]; ins.set(pk(kk, v), id);
        return id;
      };
      const cA = at(s0 + 1), cB = at(s0);
      const A = slide(cA, cA), B = slide(cB, prev[cB]);
      ends.set(pk(k, v), { X: B, Y: A, M: V, k, v });
      // the far corners (keep the point unless spliced)
      const far = [];
      if (f.closed) { const run = []; for (let i = s0 + 2; i < s0 + m; i++) run.push(at(i)); if (run.length) far.push(run); }
      else { const r1 = [], r2 = []; for (let i = s0 + 2; i < m; i++) r1.push(L[i]); for (let i = 0; i < s0; i++) r2.push(L[i]); if (r1.length) far.push(r1); if (r2.length) far.push(r2); }
      terminals.push({ f, k, A, B, far });
    }
  }
  // the clamp: no new point may pass the middle of an edge whose far end moves too (or the end of one whose far end stays),
  // nor come nearer another bevel's edge than that bevel reaches (two features closer than twice the width: each stops just
  // short of the middle between them). 'local': each point is held back only as far as it must be, and the narrowing is
  // eased along each strip (no notch); 'global': the whole bevel narrows to the widest that fits everywhere; 'off': too wide
  // is an error that names that width.
  const pointMax = new Float64Array(newPts.length).fill(Infinity), roomEnds = [];
  // (along an edge both ends may run toward each other: together they may cover no more than its length, each at its own
  // rate; an end whose new points run across the edge, not along it (a point in a gently curving run) leaves the room to the other)
  for (const [a, k, v, id] of limits) {
    const o = E.a[k] === v ? E.b[k] : E.a[k], l = len(sub(pos(o), pos(v))), ao = advance.get(pk(k, o)) ?? 0;
    pointMax[id - np0] = Math.min(pointMax[id - np0], ao > 0 ? l / (a + ao) : 0.98 * l / a);
    (roomEnds[id - np0] ??= []).push(o);
  }
  // (walls: edges not bevelled that still turn sharply, a concave step or an edge below the chosen angle; a point moving
  // across a face may not reach one, or it would fold the face over the step: a wall a fraction of a millimetre tall on
  // a part's end)
  const wall = new Uint8Array(E.count), cosWall = Math.cos(WALL * Math.PI / 180);
  for (let k = 0; k < E.count; k++) {
    if (sel[k]) continue;
    const h0 = E.he[E.heStart[k]], h1 = twin[h0]; if (h1 < 0) continue;
    const p0 = primOf[h0], p1 = primOf[h1];
    if (E.normal[p0 * 3] * E.normal[p1 * 3] + E.normal[p0 * 3 + 1] * E.normal[p1 * 3 + 1] + E.normal[p0 * 3 + 2] * E.normal[p1 * 3 + 2] < cosWall) wall[k] = 1;
  }
  const proximity = nearby(E, sel, newPts, pos, s.width, roomEnds, Pin, wall);
  let byProximity = 0;
  for (let i = 0; i < newPts.length; i++) if (proximity[i] < pointMax[i]) { pointMax[i] = proximity[i]; if (proximity[i] * 0.999 < s.width) byProximity++; }
  let wMax = Infinity; for (const x of pointMax) wMax = Math.min(wMax, x);
  let w = s.width, narrowed = 0, narrowest = s.width, tapered = 0, separated = 0;
  if (s.width > wMax) {
    if (s.clamp === 'off') fail('bevel_too_wide', `A bevel ${s.width} m wide would make faces overlap; the most that fits everywhere is ${wMax.toPrecision(4)} m.`, { ...where, hint: "Lower width, or set clamp: 'local' (each point held back as far as it must be) or 'global' (the most that fits everywhere)." });
    if (s.clamp === 'global') { w = wMax * 0.999; narrowed = newPts.length; narrowest = w; }
  }
  const wid = new Float64Array(newPts.length).fill(w);
  if (s.clamp === 'local') {
    for (let i = 0; i < newPts.length; i++) if (pointMax[i] * 0.999 < w) wid[i] = pointMax[i] * 0.999;
    tapered = taper(E, sel, twin, rep, pos, np0, wid, TAPER, ends);
    // (only where some feature came near: two strips' inner lines can meet only if a point of one came within reach of the
    // other's edge, the nearest two segments come at an end of one of them)
    if (byProximity || prep?.split) separated = separate(E, sel, twin, rep, pos, np0, newPts, wid);
    if (separated) tapered += taper(E, sel, twin, rep, pos, np0, wid, TAPER, ends);
    for (let i = 0; i < newPts.length; i++) if (wid[i] < w * (1 - 1e-9)) { narrowed++; narrowest = Math.min(narrowest, wid[i]); }
  }
  newPts.forEach((q, i) => { q.at = add(pos(q.from), mul(q.dir, wid[i])); });
  const movedTo = new Map();   // points inside a flat region moved back into it (a fold the input brought)
  const P = id => (id < np0 ? movedTo.get(id) ?? pos(id) : newPts[id - np0].at);

  // ------------------------------------------------------------------ profiles at the ends of the chosen edges
  const profiles = new Map();   // 'x:y' -> ids from x to y (x < y as numbers is not assumed; stored both ways)
  const profileIds = (x, y, M) => {
    const key = pk(x, y); let ids = profiles.get(key);
    if (ids) return ids;
    const A = P(x), B = P(y), O = sub(add(A, B), M);
    ids = [x];
    for (let i = 1; i < n; i++) {
      const th = Math.PI / 2 * i / n, c = Math.cos(th), sn = Math.sin(th), N = ex >= 64 ? Math.max(c, sn) : (c ** ex + sn ** ex) ** (1 / ex);
      const X = c / N, Y = sn / N, at = add(O, add(mul(sub(A, O), X), mul(sub(B, O), Y)));
      newPts.push({ from: newPts[x - np0]?.from ?? x, dir: null, at }); ids.push(np0 + newPts.length - 1);
    }
    ids.push(y);
    profiles.set(key, ids); profiles.set(pk(y, x), ids.slice().reverse());
    return ids;
  };
  const endProfile = new Map();
  for (const [key, e] of ends) {
    let M = e.M;
    if (!M) {   // a corner of three or more: the foot of the middle of A and B on the edge
      const V = pos(e.v), d = dirOf(e.k, e.v), mid = mul(add(P(e.X), P(e.Y)), 0.5);
      M = add(V, mul(d, dot(sub(mid, V), d)));
    }
    endProfile.set(key, profileIds(e.X, e.Y, M));
  }
  const profileFor = (k, v, from, to) => { const ids = endProfile.get(pk(k, v)); return ids[0] === from ? ids : ids.slice().reverse(); };

  // ------------------------------------------------------------------ faces out
  const out = [], kind = [], srcPrim = [], srcCorner = [];   // polygons (point ids), 0 original 1 strip 2 corner 3 cap
  const emit = (poly, kd, p, corners) => {
    const q = [], qc = [];
    for (let i = 0; i < poly.length; i++) if (poly[i] !== q[q.length - 1]) { q.push(poly[i]); qc.push(corners[i]); }
    while (q.length > 1 && q[0] === q[q.length - 1]) { q.pop(); qc.pop(); }
    if (q.length < 3) return;
    out.push(q); kind.push(kd); srcPrim.push(p); srcCorner.push(qc);
  };
  // a run of corners as points: each corner's replacement, then what was inserted along its outgoing side
  const cornersToPoints = (cs, poly, pc) => {
    for (const c of cs) {
      const r = rep[c] ?? [vp[c]];
      for (const id of r) { poly.push(id); pc.push(c); }
      const k = edgeOf[c];
      if (k >= 0) { const a = ins.get(pk(k, vp[c])), b = ins.get(pk(k, vp[next[c]])); if (a !== undefined) { poly.push(a); pc.push(c); } if (b !== undefined) { poly.push(b); pc.push(next[c]); } }
    }
  };
  // terminals: splice the profile into the far faces, merge them, or cap
  const spliced = new Uint8Array(np), capped = [];
  for (const T of terminals) {
    const prof = profileFor(T.k, T.f.v, T.A, T.B);   // A ... B
    if (T.f.closed && T.far.length === 1 && T.far[0].length === 1) { rep[T.far[0][0]] = prof.slice(); continue; }
    // several far faces in one plane (a flat face cut into triangles or polygons): the point leaves every one of them. The
    // first (beside A) takes the profile from A to B in its place, the rest B, so each side they share still matches; a
    // face a far point no longer suits is folded flat and put right with the flat faces below. (Merging them into one
    // polygon instead covered a far face twice where it touched two terminals, as a boolean's whole faces do.)
    const run = T.f.closed && T.far.length === 1 ? T.far[0] : null;
    if (run) {
      const n0 = [E.normal[primOf[run[0]] * 3], E.normal[primOf[run[0]] * 3 + 1], E.normal[primOf[run[0]] * 3 + 2]];
      if (run.every(c => dot(n0, [E.normal[primOf[c] * 3], E.normal[primOf[c] * 3 + 1], E.normal[primOf[c] * 3 + 2]]) > 1 - 1e-6)) {
        rep[run[0]] = prof.slice();
        for (let r = 1; r < run.length; r++) rep[run[r]] = [T.B];
        continue;
      }
    }
    // a cap between the point, A, the profile and B (on a mesh's border with nothing beyond: no cap, the profile is border)
    if (!T.far.length) continue;
    capped.push({ poly: [T.f.v, ...prof], pc: [T.f.corners[0], ...prof.map(() => T.f.corners[0])], p: primOf[T.f.corners[0]], merged: false });
  }
  // the original faces, with their corners replaced
  for (let p = 0; p < np; p++) {
    if (!isFace(p) || spliced[p]) continue;
    const cs = []; for (let c = st[p]; c < st[p + 1]; c++) cs.push(c);
    const poly = [], pc = []; cornersToPoints(cs, poly, pc);
    emit(poly, 0, p, pc);
  }
  // merged far faces (cut into triangles in their plane) and caps
  for (const c of capped) {
    if (c.merged) {
      const tmp = Geometry.fromPositions(Float32Array.from(c.poly.flatMap(id => P(id)))); tmp.setPolys([c.poly.map((_, i) => i)]);
      const T2 = meshEdges(tmp);
      for (const t of earClip(tmp.P, tmp.vertPoint, 0, c.poly.length, T2.normal, 0)) emit(t.map(i => c.poly[i]), 0, c.p, t.map(i => c.pc[i]));
    } else emit(c.poly, 3, c.p, c.pc);
  }
  // strips: between the profiles at the two ends of each chosen edge
  const stripDir = new Map();   // 'x>y' for every profile side a strip runs along (caps and corners must run the other way)
  for (let k = 0; k < E.count; k++) {
    if (!sel[k]) continue;
    const h1 = E.he[E.heStart[k]], h2 = twin[h1], a = vp[h1], b = vp[next[h1]];
    const P1a = rep[h1][0], P2a = rep[next[h2]][0], P1b = rep[next[h1]][0], P2b = rep[h2][0];
    const pa = profileFor(k, a, P1a, P2a), pb = profileFor(k, b, P1b, P2b);
    for (let i = 0; i < n; i++) emit([pa[i + 1], pb[i + 1], pb[i], pa[i]], 1, primOf[h1], [h1, next[h1], next[h1], h1]);
    for (let i = 0; i < n; i++) { stripDir.set(pk(pa[i], pa[i + 1]), 1); stripDir.set(pk(pb[i + 1], pb[i]), 1); }
  }
  // corners where three or more chosen edges meet
  let patches = 0;
  for (const { f, S, sectors } of corners3) {
    const v = f.v, L = f.corners, m = L.length, k3 = S.length;
    // the profile of each chosen edge from the sector before it to the sector after it, in fan order
    const sides = S.map((si, j) => profileFor(edgeOf[L[si % m]], v, sectors[(j - 1 + k3) % k3].id, sectors[j].id));
    const qs = sectors.map(x => x.id);
    // the grid's corners in the order its sides run: side j goes from the sector before chosen edge j to the one after it
    const Q = [qs[k3 - 1], ...qs.slice(0, k3 - 1)];
    // the middle of the superellipsoid: the mean of the profiles' frame corners O
    let c = [0, 0, 0];
    for (let j = 0; j < k3; j++) { const e = ends.get(pk(edgeOf[L[S[j]]], v)), Mx = e.M ?? footOf(e); c = add(c, sub(add(P(e.X), P(e.Y)), Mx)); }
    c = mul(c, 1 / k3);
    const polys = [];
    if (k3 === 3) {
      // a triangular grid: (i, j, l), i + j + l = n, corners q0 (i = n), q1 (j = n), q2 (l = n); sides are the profiles
      const id = new Map(), key = (i, j) => i * (n + 1) + j;
      const sideVal = (side, t) => { const f2 = t * n, q = Math.min(n - 1, Math.floor(f2)), r = f2 - q; return add(mul(P(side[q]), 1 - r), mul(P(side[q + 1]), r)); };
      const S3 = b => { const x = b.map(t => Math.sin(Math.PI / 2 * t)), N = ex >= 64 ? Math.max(...x) : (x.reduce((a2, t) => a2 + t ** ex, 0)) ** (1 / ex); return x.reduce((acc, t, f2) => add(acc, mul(sub(P(Q[f2]), c), t / N)), c); };
      const mismatch = (side, from, to, t) => sub(sideVal(side, t), S3([0, 1, 2].map(f2 => (f2 === from ? 1 - t : f2 === to ? t : 0))));
      for (let i = 0; i <= n; i++) for (let j = 0; i + j <= n; j++) {
        const l = n - i - j;
        let pid;
        if (l === 0) pid = sides[0][j]; else if (i === 0) pid = sides[1][l]; else if (j === 0) pid = sides[2][i];
        else {
          const b = [i / n, j / n, l / n];
          let pnt = S3(b);
          pnt = add(pnt, mul(mismatch(sides[0], 0, 1, j / (i + j)), 1 - b[2]));
          pnt = add(pnt, mul(mismatch(sides[1], 1, 2, l / (j + l)), 1 - b[0]));
          pnt = add(pnt, mul(mismatch(sides[2], 2, 0, i / (l + i)), 1 - b[1]));
          newPts.push({ from: v, dir: null, at: pnt }); pid = np0 + newPts.length - 1;
        }
        id.set(key(i, j), pid);
      }
      for (let i = 0; i <= n; i++) for (let j = 0; i + j <= n - 1; j++) {
        polys.push([id.get(key(i, j)), id.get(key(i + 1, j)), id.get(key(i, j + 1))]);
        if (i + j <= n - 2) polys.push([id.get(key(i + 1, j)), id.get(key(i + 1, j + 1)), id.get(key(i, j + 1))]);
      }
    } else {
      // rings round a middle point
      const loop = []; for (const sd of sides) loop.push(...sd.slice(0, -1));
      if (n === 1) polys.push(loop.slice());
      else {
        const C = qs.reduce((acc, q) => add(acc, mul(sub(P(q), c), k3 ** (-1 / ex))), c);
        newPts.push({ from: v, dir: null, at: C }); const cid = np0 + newPts.length - 1;
        const R = Math.max(1, Math.floor(n / 2)), rings = [];
        for (let r = 1; r < R; r++) rings.push(loop.map(b => {
          const t = r / R, lin = add(mul(C, 1 - t), mul(P(b), t)), rad = len(sub(C, c)) * (1 - t) + len(sub(P(b), c)) * t;
          newPts.push({ from: v, dir: null, at: add(c, mul(unit(sub(lin, c)), rad)) }); return np0 + newPts.length - 1;
        }));
        rings.push(loop);
        const inner = rings[0];
        for (let j = 0; j < inner.length; j++) polys.push([cid, inner[j], inner[(j + 1) % inner.length]]);
        for (let r = 0; r + 1 < rings.length; r++) for (let j = 0; j < loop.length; j++) { const j1 = (j + 1) % loop.length; polys.push([rings[r][j], rings[r + 1][j], rings[r + 1][j1], rings[r][j1]]); }
      }
    }
    // the patch runs along each profile the other way from the strip
    const flip = polys.some(q => q.some((x, i) => stripDir.has(pk(x, q[(i + 1) % q.length]))));
    for (const q of polys) emit(flip ? q.slice().reverse() : q, 2, primOf[L[0]], q.map(() => L[0]));
    patches++;
  }
  // caps that run the same way as their strip are turned round
  for (let i = 0; i < out.length; i++) if (kind[i] === 3) { const q = out[i]; if (q.some((x, j) => stripDir.has(pk(x, q[(j + 1) % q.length])))) { q.reverse(); srcCorner[i].reverse(); } }
  function footOf(e) { const V = pos(e.v), d = dirOf(e.k, e.v), mid = mul(add(P(e.X), P(e.Y)), 0.5); return add(V, mul(d, dot(sub(mid, V), d))); }

  // ------------------------------------------------------------------ flat faces cut into triangles, untangled
  // A flat face a boolean cut into long thin triangles can have one turned over when its corners move in: within each run of
  // triangles from faces in one plane, an edge is flipped wherever that turns a triangle back (or out of a sliver) and leaves
  // both triangles the right way up. Whatever cannot be untangled is counted in detail.bevel.turned.
  const nrmOf = p => [E.normal[p * 3], E.normal[p * 3 + 1], E.normal[p * 3 + 2]];
  const signed = (a, b, c, nn) => dot(cross(sub(P(b), P(a)), sub(P(c), P(a))), nn);
  let untangled = 0, turned = 0, split = 0;
  // flat regions: the original faces joined across their sides where they lie in one plane (either way up), each region
  // facing the way most of its area faces. A face facing the other way is folded over in it (the input's own, as a remesh
  // can leave, or the bevel's) and is put right with the rest.
  const region = [], regionN = [];
  {
    const parent = []; const find = x => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    const planeOf = i => { const p = srcPrim[i], n = nrmOf(p); return [n, n[0] * E.centre[p * 3] + n[1] * E.centre[p * 3 + 1] + n[2] * E.centre[p * 3 + 2]]; };
    const byEdge = new Map();
    for (let i = 0; i < out.length; i++) {
      parent[i] = i; if (kind[i] !== 0) continue;
      const q = out[i]; for (let m = 0; m < q.length; m++) { const a = q[m], b = q[(m + 1) % q.length], k = a < b ? pk(a, b) : pk(b, a); let l = byEdge.get(k); if (!l) byEdge.set(k, (l = [])); l.push(i); }
    }
    let size = 0; for (let i = 0; i < g.pointCount; i++) size = Math.max(size, Math.abs(Pin[i * 3]), Math.abs(Pin[i * 3 + 1]), Math.abs(Pin[i * 3 + 2]));
    const tolD = 1e-6 * Math.max(size, 1e-9);
    // (faces facing the same way join; a face facing the other way joins the region round it only when it borders that
    // region on two sides or more, a fold inside it: two sheets pressed back to back along one edge stay apart)
    const across = new Map();
    for (const l of byEdge.values()) for (let x = 1; x < l.length; x++) {
      const [n1, d1] = planeOf(l[0]), [n2, d2] = planeOf(l[x]), c = dot(n1, n2);
      if (c > 1 - 1e-9 && Math.abs(d1 - d2) < tolD) { const ra = find(l[0]), rb = find(l[x]); if (ra !== rb) parent[ra] = rb; }
      else if (c < -1 + 1e-9 && Math.abs(d1 + d2) < tolD) for (const [f, o] of [[l[0], l[x]], [l[x], l[0]]]) { let m = across.get(f); if (!m) across.set(f, (m = [])); m.push(o); }
    }
    for (const [f, others] of across) if (others.length >= 2 && others.every(o => find(o) === find(others[0]))) { const ra = find(f), rb = find(others[0]); if (ra !== rb) parent[ra] = rb; }
    const ref = new Map(), sum = new Map();
    for (let i = 0; i < out.length; i++) {
      if (kind[i] !== 0) continue;
      const r = find(i), n = nrmOf(srcPrim[i]); if (!ref.has(r)) { ref.set(r, n); sum.set(r, 0); }
      sum.set(r, sum.get(r) + Math.sign(dot(n, ref.get(r))) * E.area[srcPrim[i]]);
    }
    const id = new Map();
    for (let i = 0; i < out.length; i++) {
      if (kind[i] !== 0) continue;
      const r = find(i); if (!id.has(r)) { id.set(r, regionN.length); regionN.push(sum.get(r) >= 0 ? ref.get(r) : mul(ref.get(r), -1)); }
      region[i] = id.get(r);
    }
  }
  const rn = i => (region[i] >= 0 ? regionN[region[i]] : nrmOf(srcPrim[i]));
  const regionOf = i => region[i] ?? -1, setRegion = (i, r) => { region[i] = r; };
  // a flat face given whole (a polygon: boolean's polygons, an extrusion's cap) can go concave or turn over when its corners
  // move in, or come folded over in its region: such a face is cut into a fan of triangles here, and the triangles are
  // untangled below like a boolean's
  for (let i = 0, n0 = out.length; i < n0; i++) {
    const q = out[i];
    if (kind[i] !== 0 || q.length <= 3) continue;
    const nn = rn(i); let ok = true;
    for (let k = 0; k < q.length && ok; k++) if (dot(cross(sub(P(q[k]), P(q[(k + q.length - 1) % q.length])), sub(P(q[(k + 1) % q.length]), P(q[k]))), nn) < -1e-12 * Math.max(E.area[srcPrim[i]], 1e-30)) ok = false;
    if (ok) continue;
    const qc = srcCorner[i];
    for (let k = 2; k < q.length; k++) {
      const t = [q[0], q[k - 1], q[k]], tc = [qc[0], qc[k - 1], qc[k]];
      if (k === 2) { out[i] = t; srcCorner[i] = tc; } else { setRegion(out.length, regionOf(i)); out.push(t); kind.push(0); srcPrim.push(srcPrim[i]); srcCorner.push(tc); }
    }
    split++;
  }
  {
    const tri = [], edgeT = new Map();
    for (let i = 0; i < out.length; i++) if (kind[i] === 0 && out[i].length === 3) tri.push(i);
    const addE = (a, b, i) => { const k = a < b ? pk(a, b) : pk(b, a); let l = edgeT.get(k); if (!l) edgeT.set(k, (l = [])); l.push(i); };
    const delE = (a, b, i) => { const k = a < b ? pk(a, b) : pk(b, a), l = edgeT.get(k); if (l) { const j = l.indexOf(i); if (j >= 0) l.splice(j, 1); } };
    for (const i of tri) for (let k = 0; k < 3; k++) addE(out[i][k], out[i][(k + 1) % 3], i);
    const bad = i => { const q = out[i], nn = rn(i), a2 = signed(q[0], q[1], q[2], nn); return a2 <= 1e-12 * Math.max(E.area[srcPrim[i]], 1e-30); };
    for (let round = 0; round < 20; round++) {
      let flips = 0;
      for (const i of tri) {
        if (!bad(i)) continue;
        const nn = rn(i);
        for (let k = 0; k < 3; k++) {
          const q = out[i], a = q[k], b = q[(k + 1) % 3], c = q[(k + 2) % 3], key = a < b ? pk(a, b) : pk(b, a), l = edgeT.get(key);
          if (!l || l.length !== 2) continue;
          const j = l[0] === i ? l[1] : l[0];
          if (regionOf(j) !== regionOf(i) || regionOf(i) < 0) continue;
          const r = out[j]; let d = -1; for (const x of r) if (x !== a && x !== b) d = x;
          if (d < 0 || d === c || edgeT.get(c < d ? pk(c, d) : pk(d, c))?.length) continue;
          if (signed(a, d, c, nn) <= 0 || signed(b, c, d, nn) <= 0) continue;
          // t_i = (a, b, c) -> (a, d, c); t_j = (b, a, d) -> (b, c, d)
          const ci = srcCorner[i], cj = srcCorner[j], src = new Map([[a, ci[k]], [b, ci[(k + 1) % 3]], [c, ci[(k + 2) % 3]], [d, cj[r.indexOf(d)]]]);
          for (let m = 0; m < 3; m++) { delE(q[m], q[(m + 1) % 3], i); delE(r[m], r[(m + 1) % 3], j); }
          out[i] = [a, d, c]; out[j] = [b, c, d];
          srcCorner[i] = out[i].map(x => src.get(x)); srcCorner[j] = out[j].map(x => src.get(x));
          for (let m = 0; m < 3; m++) { addE(out[i][m], out[i][(m + 1) % 3], i); addE(out[j][m], out[j][(m + 1) % 3], j); }
          flips++; break;
        }
      }
      untangled += flips;
      if (!flips) break;
    }
    // regions still tangled: cut into triangles again from their outline (holes bridged in): first the faces within a few
    // steps of the turned triangle, then further out, at most the whole flat region (a wheel's face is one region of
    // thousands of triangles; cutting it all again for one turned triangle costs seconds). Whole polygons in the region
    // (booleans' polygons, an extrusion's cap) are taken in too: a corner moving in can carry a triangle across a polygon
    // that stays convex itself.
    const faceE = new Map();
    const addF = (i) => { const q = out[i]; for (let m = 0; m < q.length; m++) { const a = q[m], b = q[(m + 1) % q.length], k = a < b ? pk(a, b) : pk(b, a); let l = faceE.get(k); if (!l) faceE.set(k, (l = [])); l.push(i); } };
    const delF = (i) => { const q = out[i]; for (let m = 0; m < q.length; m++) { const a = q[m], b = q[(m + 1) % q.length], l = faceE.get(a < b ? pk(a, b) : pk(b, a)); if (l) { const j = l.indexOf(i); if (j >= 0) l.splice(j, 1); } } };
    for (let i = 0; i < out.length; i++) if (kind[i] === 0) addF(i);
    const still = tri.filter(i => bad(i));
    const failed = new Map();   // (a flat region whose pieces could not be cut again three times over is left as it is)
    for (const seed of still) {
      if (!out[seed] || !bad(seed) || (failed.get(regionOf(seed)) ?? 0) >= 3) continue;   // (put right with a neighbour's region)
      const nn = rn(seed), reg = regionOf(seed);
      let last = 0, tried = null, fixed = false;
      for (const depth of [3, 8, 20, 60, Infinity]) {
        const step = new Map([[seed, 0]]), group = [seed];
        for (let q = 0; q < group.length; q++) {
          const i = group[q], d = step.get(i); if (d >= depth) continue;
          const f = out[i];
          for (let k = 0; k < f.length; k++) {
            const a = f[k], b = f[(k + 1) % f.length], l = faceE.get(a < b ? pk(a, b) : pk(b, a));
            for (const j of l ?? []) if (!step.has(j) && out[j] && kind[j] === 0 && regionOf(j) === reg) { step.set(j, d + 1); group.push(j); }
          }
        }
        if (group.length === last || group.length > 4000) break;   // (a whole remeshed face is too much to cut again for one fold)
        last = group.length; tried = group;
        const tris = retriangulate(group.map(i => out[i]), nn, P, (x, p) => movedTo.set(x, p));
        if (!tris) continue;
        fixed = true;
        const cornerOf = new Map(); for (const i of group) out[i].forEach((x, m) => cornerOf.set(x, srcCorner[i][m]));
        // the group's slots take the new triangles (as many again for the polygons it held: pushed after; any left over
        // when there are fewer: emptied)
        for (const i of group) { delF(i); if (out[i].length === 3) for (let m = 0; m < 3; m++) delE(out[i][m], out[i][(m + 1) % 3], i); }
        tris.forEach((t, m) => {
          let i = group[m];
          if (i === undefined) { i = out.length; setRegion(i, reg); out.push(null); kind.push(0); srcPrim.push(srcPrim[seed]); srcCorner.push(null); tri.push(i); }
          out[i] = t; srcCorner[i] = t.map(x => cornerOf.get(x)); addF(i); for (let k = 0; k < 3; k++) addE(t[k], t[(k + 1) % 3], i);
        });
        for (let m = tris.length; m < group.length; m++) out[group[m]] = null;
        untangled += group.length;
        break;
      }
      if (!fixed && tried) failed.set(reg, (failed.get(reg) ?? 0) + 1);
    }
    for (let i = 0; i < out.length; i++) if (out[i] && kind[i] === 0 && out[i].length === 3 && bad(i)) turned++;
  }
  // (faces a region's new cut left empty)
  if (out.some(q => !q)) {
    const keep = []; for (let i = 0; i < out.length; i++) if (out[i]) keep.push(i);
    const pick = a => keep.map(i => a[i]);
    const o2 = pick(out), k2 = pick(kind), s2 = pick(srcPrim), c2 = pick(srcCorner);
    out.length = 0; out.push(...o2); kind.length = 0; kind.push(...k2); srcPrim.length = 0; srcPrim.push(...s2); srcCorner.length = 0; srcCorner.push(...c2);
  }

  // ------------------------------------------------------------------ geometry out
  const used = new Int32Array(np0 + newPts.length).fill(-1), from = [];
  for (const q of out) for (const id of q) if (used[id] < 0) { used[id] = from.length; from.push(id); }
  const nOut = from.length, Pout = new Float32Array(nOut * 3);
  from.forEach((id, i) => { const p = P(id); Pout[i * 3] = p[0]; Pout[i * 3 + 1] = p[1]; Pout[i * 3 + 2] = p[2]; });
  const res = Geometry.fromPositions(Pout);
  res.setPolys(out.map(q => q.map(id => used[id])));
  // point attributes from each new point's source point
  const srcPt = from.map(id => (id < np0 ? id : newPts[id - np0].from));
  for (const a of g.points.map.values()) {
    if (a.name === 'P') continue;
    const d = a.type === 'str' ? new Array(nOut * a.size) : new TYPES[a.type](nOut * a.size);
    for (let i = 0; i < nOut; i++) for (let c = 0; c < a.size; c++) d[i * a.size + c] = a.data[srcPt[i] * a.size + c];
    if (a.name === 'N') continue;   // (normals are made fresh below)
    res.points.set(a.name, a.type, a.size, d);
  }
  // vertex attributes from the corner each output corner came from; prim attributes from the source prim
  const sc = srcCorner.flat();
  for (const a of g.verts.map.values()) {
    if (a.name === 'N') continue;
    const d = a.type === 'str' ? new Array(sc.length * a.size) : new TYPES[a.type](sc.length * a.size);
    for (let i = 0; i < sc.length; i++) for (let c = 0; c < a.size; c++) d[i * a.size + c] = a.data[sc[i] * a.size + c];
    res.verts.set(a.name, a.type, a.size, d);
  }
  for (const a of g.prims.map.values()) {
    if (a.name === 'bevel') continue;
    const d = a.type === 'str' ? new Array(out.length * a.size) : new TYPES[a.type](out.length * a.size);
    for (let i = 0; i < out.length; i++) for (let c = 0; c < a.size; c++) d[i * a.size + c] = a.data[srcPrim[i] * a.size + c];
    res.prims.set(a.name, a.type, a.size, d);
  }
  res.prims.set('bevel', 'i32', 1, Int32Array.from(kind));
  res.verts.set('N', 'f32', 3, cornerNormals(res, n > 1 ? kind : null, s.smoothAngle));
  res.detail = structuredClone(g.detail);
  const detail = { edges: chosen, width: +w.toPrecision(6), requested: s.width, clamp: s.clamp, narrowed, narrowest: +narrowest.toPrecision(6), proximity: byProximity, tapered, separated, split: prep?.split ?? 0, dissolved: prep?.dissolved ?? 0, merged: prep?.merged ?? 0, maxWidth: Number.isFinite(wMax) ? +wMax.toPrecision(6) : null, segments: n, profile: s.profile, exponent: +ex.toPrecision(4), corners: patches, ends: terminals.length, skipped: skipped + unbevelable, faces: out.length, untangled, turned, concave: split, ms: +(performance.now() - t0).toFixed(1) };
  return { geometry: res, detail };
}

/** Corner normals: faces' normals (weighted by area) shared across edges that turn less than `cusp` degrees. Given the
 *  faces' kinds (0 original, 1 strip, 2 corner, 3 cap): the bevel's own faces always share theirs inside it, but never with
 *  the original faces, and where a bevel meets an original face its corners take that face's normal (a profile is tangent
 *  to the face there): flat faces stay flat however they are cut into triangles, and the bevel shades into them smoothly. */
export function cornerNormals(g, kind, cusp) {
  const E = meshEdges(g), cos = Math.cos(cusp * Math.PI / 180), nv = g.vertCount, parent = Int32Array.from({ length: nv }, (_, i) => i);
  const find = i => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const union = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[a] = b; };
  const N = E.normal, A = E.area, bev = p => kind && (kind[p] === 1 || kind[p] === 2);
  for (let k = 0; k < E.count; k++) {
    if (E.heStart[k + 1] - E.heStart[k] !== 2) continue;
    const h0 = E.he[E.heStart[k]], h1 = E.he[E.heStart[k] + 1], p0 = E.primOf[h0], p1 = E.primOf[h1];
    if (g.vertPoint[h0] !== g.vertPoint[E.next[h1]]) continue;
    const d = N[p0 * 3] * N[p1 * 3] + N[p0 * 3 + 1] * N[p1 * 3 + 1] + N[p0 * 3 + 2] * N[p1 * 3 + 2];
    if (kind && bev(p0) !== bev(p1)) continue;
    if (!(bev(p0) && bev(p1)) && d < cos) continue;
    union(h0, E.next[h1]); union(E.next[h0], h1);
  }
  const sum = new Float64Array(nv * 3);
  for (let v = 0; v < nv; v++) { const r = find(v), p = E.primOf[v]; sum[r * 3] += N[p * 3] * A[p]; sum[r * 3 + 1] += N[p * 3 + 1] * A[p]; sum[r * 3 + 2] += N[p * 3 + 2] * A[p]; }
  const out = new Float32Array(nv * 3);
  for (let v = 0; v < nv; v++) { const r = find(v), l = Math.hypot(sum[r * 3], sum[r * 3 + 1], sum[r * 3 + 2]) || 1; out[v * 3] = sum[r * 3] / l; out[v * 3 + 1] = sum[r * 3 + 1] / l; out[v * 3 + 2] = sum[r * 3 + 2] / l; }
  if (kind) {
    // at points where a bevel meets original faces: the bevel's corners take the closest of those faces' normals
    const byPoint = new Map();
    for (let v = 0; v < nv; v++) if (!bev(E.primOf[v])) { const i = g.vertPoint[v]; let l = byPoint.get(i); if (!l) byPoint.set(i, (l = [])); l.push(v); }
    for (let v = 0; v < nv; v++) {
      if (!bev(E.primOf[v])) continue;
      const l = byPoint.get(g.vertPoint[v]); if (!l) continue;
      let best = -2, bw = -1;
      for (const w of l) { const d = out[v * 3] * out[w * 3] + out[v * 3 + 1] * out[w * 3 + 1] + out[v * 3 + 2] * out[w * 3 + 2]; if (d > best) { best = d; bw = w; } }
      if (best > cos) { out[v * 3] = out[bw * 3]; out[v * 3 + 1] = out[bw * 3 + 1]; out[v * 3 + 2] = out[bw * 3 + 2]; }
    }
  }
  return out;
}

// A flat region given as triangles (point ids), cut into triangles again from its outline: the outline's loops in the plane,
// the outer ones counter-clockwise round the normal, holes bridged into the loop round them, then ear clipping. Returns as
// many triangles as the faces given make cut one by one, or null when the outline is not a proper region (it crosses itself).
function retriangulate(tris, nn, P, move = null) {
  const once = new Map();
  for (const q of tris) for (let k = 0; k < q.length; k++) { const a = q[k], b = q[(k + 1) % q.length], key = b * KEY + a; if (once.has(key)) once.delete(key); else once.set(a * KEY + b, [a, b]); }
  const nextOf = new Map(); for (const [a, b] of once.values()) { if (nextOf.has(a)) return null; nextOf.set(a, b); }
  // a frame in the plane
  const ax = Math.abs(nn[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], u = unit(cross(nn, ax)), w = cross(nn, u);
  const xy = new Map(); for (const a of nextOf.keys()) { const p = P(a); xy.set(a, [dot(p, u), dot(p, w)]); }
  const loops = [], seen = new Set();
  for (const a0 of nextOf.keys()) { if (seen.has(a0)) continue; const L = []; let a = a0; while (!seen.has(a)) { seen.add(a); L.push(a); a = nextOf.get(a); if (a === undefined) return null; } loops.push(L); }
  const area = L => { let s2 = 0; for (let i = 0; i < L.length; i++) { const [x1, y1] = xy.get(L[i]), [x2, y2] = xy.get(L[(i + 1) % L.length]); s2 += x1 * y2 - x2 * y1; } return s2 / 2; };
  const inside = (pt, L) => { let c = false; for (let i = 0, j = L.length - 1; i < L.length; j = i++) { const [xi, yi] = xy.get(L[i]), [xj, yj] = xy.get(L[j]); if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) c = !c; } return c; };
  const outers = loops.filter(L => area(L) > 0), holes = loops.filter(L => area(L) <= 0), out = [];
  for (const O of outers) {
    let poly = O.slice();
    const mine = holes.filter(H => inside(xy.get(H[0]), O)).sort((h1, h2) => Math.max(...h2.map(x => xy.get(x)[0])) - Math.max(...h1.map(x => xy.get(x)[0])));
    for (const H of mine) {
      // the hole's rightmost point, bridged to the nearest point of the polygon to its right that it can see
      let hi = 0; for (let i = 1; i < H.length; i++) if (xy.get(H[i])[0] > xy.get(H[hi])[0]) hi = i;
      const [hx, hy] = xy.get(H[hi]);
      let best = -1, bd = Infinity;
      for (let i = 0; i < poly.length; i++) {
        const [x, y] = xy.get(poly[i]); if (x < hx) continue;
        const d = (x - hx) ** 2 + (y - hy) ** 2; if (d >= bd) continue;
        // visible: the bridge crosses no edge of the polygon or the hole
        let blocked = false;
        for (const R of [poly, H]) for (let j = 0; j < R.length && !blocked; j++) { const a = R[j], b = R[(j + 1) % R.length]; if (a === poly[i] || b === poly[i] || a === H[hi] || b === H[hi]) continue; if (segX([hx, hy], [x, y], xy.get(a), xy.get(b))) blocked = true; }
        if (!blocked) { bd = d; best = i; }
      }
      if (best < 0) return null;
      const hr = [...H.slice(hi), ...H.slice(0, hi + 1)];
      poly = [...poly.slice(0, best + 1), ...hr, ...poly.slice(best)];
    }
    // ear clipping (a corner left within a hair of the cut's line, a point on a straight run of the outline, blocks it: the
    // cut would run along the outline past that point and leave it hanging)
    const idx = poly.slice(), cr = (a, b, c) => { const [ax2, ay] = xy.get(a), [bx, by] = xy.get(b), [cx, cy] = xy.get(c); return (bx - ax2) * (cy - ay) - (by - ay) * (cx - ax2); };
    let ext = 0; for (const q of idx) { const [x, y] = xy.get(q); ext = Math.max(ext, Math.abs(x), Math.abs(y)); }
    const tol = 1e-7 * Math.max(ext, 1e-12);
    const side = (a, b, q) => { const [ax2, ay] = xy.get(a), [bx, by] = xy.get(b); return cr(a, b, q) / (Math.hypot(bx - ax2, by - ay) || 1); };
    let guard = 0;
    while (idx.length > 3 && guard++ < 100000) {
      let cut = false;
      for (let k = 0; k < idx.length; k++) {
        const a = idx[(k + idx.length - 1) % idx.length], b = idx[k], c = idx[(k + 1) % idx.length];
        if (side(a, c, b) >= -tol) continue;   // (b must stand clear on the left of the cut c -> a, not on it)
        let ok = true;
        for (const q of idx) { if (q === a || q === b || q === c) continue; if (side(a, b, q) >= -tol && side(b, c, q) >= -tol && side(c, a, q) >= -tol) { const pq = xy.get(q); if (![a, b, c].some(x => xy.get(x)[0] === pq[0] && xy.get(x)[1] === pq[1])) { ok = false; break; } } }
        if (!ok) continue;
        out.push([a, b, c]); idx.splice(k, 1); cut = true; break;
      }
      if (!cut) return null;
    }
    // (the last three too must stand the right way round: an outline that crossed itself can leave them turned over)
    if (idx.length === 3) { if (side(idx[0], idx[2], idx[1]) >= -tol) return null; out.push(idx.slice()); }
  }
  // points inside the region, on none of its outline's loops (a remesh's even triangles have them), go back in: each into
  // the triangle that holds it, then edges flipped toward a Delaunay cut (the outline's own sides stay)
  const crA = (a, b, c) => { const [ax2, ay] = xy.get(a), [bx, by] = xy.get(b), [cx, cy] = xy.get(c); return (bx - ax2) * (cy - ay) - (by - ay) * (cx - ax2); };
  const sideA = (a, b, q) => { const [ax2, ay] = xy.get(a), [bx, by] = xy.get(b); return crA(a, b, q) / (Math.hypot(bx - ax2, by - ay) || 1); };
  let extA = 0; for (const [x, y] of xy.values()) extA = Math.max(extA, Math.abs(x), Math.abs(y));
  const tolA = 1e-7 * Math.max(extA, 1e-12);
  const onLoop = new Set(loops.flat()), inner = [], dropped = [];
  for (const q of tris) for (const x of q) if (!onLoop.has(x) && !inner.includes(x)) inner.push(x);
  for (const x of inner) {
    const p = P(x), pt = [dot(p, u), dot(p, w)]; xy.set(x, pt);
    let hit = -1, onEdge = -1, best = Infinity;
    for (let t = 0; t < out.length && hit < 0; t++) {
      const [a, b, c] = out[t], s1 = sideA(a, b, x), s2 = sideA(b, c, x), s3 = sideA(c, a, x), m = Math.min(s1, s2, s3);
      if (m > tolA) hit = t; else if (m > -tolA && m < best) { best = m; onEdge = t; }
    }
    let t = hit >= 0 ? hit : onEdge;
    if (t < 0 && move) {
      // folded outside the region's outline: back to the middle of its neighbours, if that is inside (it is on no face
      // but this region's, so it may move in the plane)
      const nb = new Set(); for (const q of tris) { const k = q.indexOf(x); if (k >= 0) { nb.add(q[(k + 1) % q.length]); nb.add(q[(k + q.length - 1) % q.length]); } }
      let cx = 0, cy = 0, cnt = 0; for (const y of nb) { const p2 = xy.get(y) ?? (() => { const p3 = P(y); return [dot(p3, u), dot(p3, w)]; })(); cx += p2[0]; cy += p2[1]; cnt++; }
      if (cnt) {
        xy.set(x, [cx / cnt, cy / cnt]);
        for (let k = 0; k < out.length && t < 0; k++) { const [a, b, c] = out[k]; if (Math.min(sideA(a, b, x), sideA(b, c, x), sideA(c, a, x)) > tolA) t = k; }
        if (t >= 0) { const d = dot(P(x), nn); move(x, add(add(mul(u, cx / cnt), mul(w, cy / cnt)), mul(nn, d))); }
      }
    }
    if (t < 0) { dropped.push(x); continue; }   // (nowhere inside to put it: left out, two triangles fewer)
    const [a, b, c] = out[t];
    out[t] = [a, b, x]; out.push([b, c, x], [c, a, x]);
  }
  if (inner.length) {
    const edgeKey = (a, b) => (a < b ? a * KEY + b : b * KEY + a), fixed = new Set();
    for (const L of loops) for (let i = 0; i < L.length; i++) fixed.add(edgeKey(L[i], L[(i + 1) % L.length]));
    const inCircle = (a, b, c, d) => { const [ax2, ay] = xy.get(a), [bx, by] = xy.get(b), [cx, cy] = xy.get(c), [dx, dy] = xy.get(d); const adx = ax2 - dx, ady = ay - dy, bdx = bx - dx, bdy = by - dy, cdx = cx - dx, cdy = cy - dy; return (adx * adx + ady * ady) * (bdx * cdy - cdx * bdy) - (bdx * bdx + bdy * bdy) * (adx * cdy - cdx * ady) + (cdx * cdx + cdy * cdy) * (adx * bdy - bdx * ady); };
    for (let pass = 0; pass < 32; pass++) {
      const at = new Map(); out.forEach((t, i) => { for (let k = 0; k < 3; k++) { const key = edgeKey(t[k], t[(k + 1) % 3]); let l = at.get(key); if (!l) at.set(key, (l = [])); l.push([i, k]); } });
      let flips = 0; const touched = new Set();
      for (const [key, l] of at) {
        if (l.length !== 2 || fixed.has(key)) continue;
        const [[i, k], [j, kj]] = l; if (touched.has(i) || touched.has(j)) continue;
        const a = out[i][k], b = out[i][(k + 1) % 3], c = out[i][(k + 2) % 3], d = out[j][(kj + 2) % 3];
        if (inCircle(a, b, c, d) <= 0) continue;
        if (sideA(a, d, c) <= tolA || sideA(d, b, c) <= tolA) continue;   // (the flipped pair must stand the right way round)
        out[i] = [a, d, c]; out[j] = [d, b, c]; touched.add(i); touched.add(j); flips++;
      }
      if (!flips) break;
    }
  }
  // as many triangles as the faces given would make cut one by one (fewer means the outline lost a piece where the faces
  // folded over each other)
  let want = -2 * dropped.length; for (const q of tris) want += q.length - 2;
  return out.length === want ? out : null;
}
const segX = (p1, p2, p3, p4) => {
  const o = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const d1 = o(p3, p4, p1), d2 = o(p3, p4, p2), d3 = o(p1, p2, p3), d4 = o(p1, p2, p4);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
};

// ------------------------------------------------------------------ choosing edges, and tidying the mesh for the clamp
const TAPER = 0.5;        // how fast a narrowed bevel widens again along its strip (m of width a metre of edge)
const LEGS = 1.5;
const BENT = 35;
const WALL = 20;          // an edge not bevelled that turns more than this is a wall a new point stops short of...
const WALL_STOP = 0.1;    // ...about nine tenths of the way to it          // a sector whose faces turn more than this across an edge inside it is bent along that edge         // the most one face's side of a narrowed bevel may reach past the other's (a round profile stays near round)
const PROXIMITY = 0.96;   // two bevels that would meet stop at this share of the way to where they would touch

const isFaceOf = g => p => g.primClosed[p] === 1 && g.primStart[p + 1] - g.primStart[p] >= 3;
/** twins: the other side of a manifold edge whose faces agree about which way they face (-1: none) */
function twinsOf(g, E) {
  const twin = new Int32Array(g.vertCount).fill(-1), isFace = isFaceOf(g), vp = g.vertPoint;
  for (let k = 0; k < E.count; k++) {
    if (E.heStart[k + 1] - E.heStart[k] !== 2) continue;
    const h0 = E.he[E.heStart[k]], h1 = E.he[E.heStart[k] + 1];
    if (E.primOf[h0] === E.primOf[h1] || !isFace(E.primOf[h0]) || !isFace(E.primOf[h1]) || vp[h0] !== vp[E.next[h1]]) continue;
    twin[h0] = h1; twin[h1] = h0;
  }
  return twin;
}
/** The chosen edges (manifold ones only): by expression or by angle. */
function chooseEdges(g, s, where) {
  const E = meshEdges(g), ang = edgeAngles(g, E), twin = twinsOf(g, E);
  const sel = s.edges ? selectEdges(g, E, s.edges, where, ang) : Uint8Array.from(ang.angle, a => (a > s.angle ? 1 : 0));
  let unbevelable = 0;
  for (let k = 0; k < E.count; k++) if (sel[k] && twin[E.he[E.heStart[k]]] < 0) { sel[k] = 0; unbevelable++; }
  return { E, twin, sel, unbevelable };
}
const pairKey = (a, b) => (a < b ? a * KEY + b : b * KEY + a);
// a grid cell's key from its integer coordinates (exact within 65536 cells either way of the origin; beyond, cells share
// keys, which costs time, never answers: what a cell holds is always checked)
const cellKey = (x, y, z) => (((x & 131071) * 131072) + (y & 131071)) * 131072 + (z & 131071);
/** The edges of a tidied mesh that lie on chosen ones (given as point pairs). */
function choosePairs(E, twin, chosen) {
  const sel = new Uint8Array(E.count);
  for (let k = 0; k < E.count; k++) if (chosen.has(pairKey(E.a[k], E.b[k])) && twin[E.he[E.heStart[k]]] >= 0) sel[k] = 1;
  return sel;
}

/**
 * The mesh tidied for bevelling `w` wide, or null when nothing needs it:
 * - a point in the middle of a straight run of chosen edges (both faces flat round it: a boolean leaves these where it closed
 *   a T-junction) closer than a few widths to its neighbour along the run is dissolved into that neighbour, so a corner's
 *   bevel is not held back by an edge a few millimetres long that is not really there;
 * - a long chosen edge that another bevelled feature comes within a few widths of is split at the feet of that feature's
 *   points, so its bevel can narrow where the feature is near and stay full width elsewhere.
 * Returns { g, chosen (Set of point-pair keys), split (edges split), dissolved (points dissolved) }.
 */
function prepare(g, { E, sel }, w) {
  if (!(w > 0)) return null;
  const P0 = g.P, vp = g.vertPoint, st = g.primStart;
  const n0 = g.pointCount, extraPts = [], cache = new Map();
  const pt = i => { if (i >= n0) return extraPts[i - n0]; let p = cache.get(i); if (!p) cache.set(i, (p = [P0[i * 3], P0[i * 3 + 1], P0[i * 3 + 2]])); return p; };
  let polys = null;   // [{ pts: [point], src: [corner | [c0, c1, t]], prim }]
  const work = () => {
    if (polys) return polys;
    polys = [];
    for (let p = 0; p < g.primCount; p++) { const q = { pts: [], src: [], prim: p }; for (let c = st[p]; c < st[p + 1]; c++) { q.pts.push(vp[c]); q.src.push(c); } polys.push(q); }
    return polys;
  };
  const chosen = new Set(), adj = new Map();   // the chosen edges as point pairs, and each point's chosen neighbours
  const link = (a, b) => { chosen.add(pairKey(a, b)); for (const [x, y] of [[a, b], [b, a]]) { let l = adj.get(x); if (!l) adj.set(x, (l = new Set())); l.add(y); } };
  const unlink = (a, b) => { chosen.delete(pairKey(a, b)); adj.get(a)?.delete(b); adj.get(b)?.delete(a); };
  for (let k = 0; k < E.count; k++) if (sel[k]) link(E.a[k], E.b[k]);
  const ends = key => [Math.floor(key / KEY), key % KEY];
  const newton = q => { let nx = 0, ny = 0, nz = 0; for (let i = 0; i < q.length; i++) { const a = pt(q[i]), b = pt(q[(i + 1) % q.length]); nx += (a[1] - b[1]) * (a[2] + b[2]); ny += (a[2] - b[2]) * (a[0] + b[0]); nz += (a[0] - b[0]) * (a[1] + b[1]); } return [nx, ny, nz]; };
  let dissolved = 0, split = 0, merged = 0;

  // ---- dissolve: near-duplicate points, and points in the middle of a straight run of chosen edges
  const inLine = o => {
    const set = adj.get(o); if (!set || set.size !== 2) return null;
    const l = [...set], O = pt(o), d1 = sub(pt(l[0]), O), d2 = sub(pt(l[1]), O), l1 = len(d1), l2 = len(d2), span = sub(pt(l[1]), pt(l[0])), ls = len(span);
    // in line: between its two neighbours and off the line through them by no more than float32 rounding
    if (Math.min(l1, l2) >= 4 * w || dot(d1, d2) >= 0 || !(ls > 0)) return null;
    const off = len(cross(span, d1)) / ls, tol = 4e-7 * Math.max(Math.abs(O[0]), Math.abs(O[1]), Math.abs(O[2]), ls) + 1e-6 * Math.min(l1, l2);
    return off > tol ? null : { n: l1 <= l2 ? l[0] : l[1], l: Math.min(l1, l2) };
  };
  // collapse o into n, if the mesh stays sound: every edge at o shared by two of its polygons, one each way; the link
  // condition (o and n share no neighbour but the third corners of the triangles on their edge); no polygon turned over
  // or flattened; and, unless the edge is tiny, every polygon round o in one of two planes (o slides along a flat run) and
  // no corner of one bent back (a big convex face, as booleans' polygons come, can go concave while its area stays the
  // right way up)
  let W = null, polysAt = null;
  const ready = () => {
    if (W) return;
    W = work(); polysAt = new Map();
    W.forEach((q, p) => { for (const x of q.pts) { let l = polysAt.get(x); if (!l) polysAt.set(x, (l = new Set())); l.add(p); } });
  };
  const collapse = (o, n, tiny) => {
    const around = [...(polysAt.get(o) ?? [])].filter(p => W[p]);
    if (!around.length || !polysAt.get(n)?.size || !around.some(p => W[p].pts.includes(n))) return false;
    if (!tiny) {
      const planes = [];
      for (const p of around) { const nn = unit(newton(W[p].pts)); if (!planes.some(q => dot(q, nn) > 1 - 1e-9)) planes.push(nn); }
      if (planes.length > 2) return false;
    }
    const sides = new Map();
    for (const p of around) { const q = W[p].pts, m = q.length; for (let i = 0; i < m; i++) { const a = q[i], b = q[(i + 1) % m]; if (a !== o && b !== o) continue; const key = pairKey(a, b); sides.set(key, (sides.get(key) ?? 0) + (a === o ? 1 : 1000)); } }
    for (const x of sides.values()) if (x !== 1001) return false;
    const ring = x => { const r = new Set(); for (const p of polysAt.get(x) ?? []) { if (!W[p]) continue; const q = W[p].pts, m = q.length; for (let i = 0; i < m; i++) if (q[i] === x) { r.add(q[(i + 1) % m]); r.add(q[(i - 1 + m) % m]); } } return r; };
    const ro = ring(o), rn = ring(n), allowed = new Set();
    for (const p of around) { const q = W[p].pts; if (q.includes(n) && q.length === 3) for (const x of q) if (x !== o && x !== n) allowed.add(x); }
    for (const x of ro) if (x !== n && rn.has(x) && !allowed.has(x)) return false;
    for (const p of around) {
      const q = W[p].pts; if (q.includes(n)) continue;
      const moved = q.map(x => (x === o ? n : x)), before = newton(q), after = newton(moved);
      if (dot(before, after) <= 1e-12 * dot(before, before)) return false;
      if (tiny) continue;
      const nn = unit(before), m = q.length;
      for (let k = 0; k < m; k++) {
        const turn = Q => { const a = pt(Q[(k + m - 1) % m]), b = pt(Q[k]), c = pt(Q[(k + 1) % m]), u = sub(b, a), v = sub(c, b); return dot(cross(u, v), nn) / ((len(u) * len(v)) || 1); };
        const t0 = turn(q), t1 = turn(moved);
        if (t1 < -1e-6 && t1 < t0 - 1e-9) return false;   // (no corner bent back, nor one a hair reflex bent further)
      }
    }
    for (const p of around) {
      const q = W[p], out = { pts: [], src: [], prim: q.prim };
      for (let i = 0; i < q.pts.length; i++) { const x = q.pts[i] === o ? n : q.pts[i]; if (out.pts[out.pts.length - 1] !== x) { out.pts.push(x); out.src.push(q.src[i]); } }
      while (out.pts.length > 1 && out.pts[0] === out.pts[out.pts.length - 1]) { out.pts.pop(); out.src.pop(); }
      if (out.pts.length >= 3) { W[p] = out; polysAt.get(n)?.add(p); }
      else { W[p] = null; for (const x of q.pts) polysAt.get(x)?.delete(p); }
    }
    polysAt.delete(o);
    for (const x of [...(adj.get(o) ?? [])]) { unlink(o, x); if (x !== n) link(n, x); }
    adj.delete(o);
    dissolved++;
    return true;
  };
  // tiny edges at a bevelled point (a tenth of the width or less: a boolean's near-duplicate points, a few nanometres apart
  // where two of its cuts nearly meet), shortest first, into the end with more chosen edges
  // (a collapse can bring two more within that: a few passes, over the polygons as they now are)
  for (let pass = 0; pass < 6; pass++) {
    const tiny = [], seen = new Set();
    const consider = (a, b) => {
      if (!adj.has(a) && !adj.has(b)) return;
      const key = pairKey(a, b); if (seen.has(key)) return; seen.add(key);
      const l = len(sub(pt(a), pt(b))); if (l < 0.1 * w) tiny.push({ a, b, l });
    };
    if (!W) { for (let k = 0; k < E.count; k++) consider(E.a[k], E.b[k]); }
    else for (const q of W) if (q) for (let i = 0; i < q.pts.length; i++) consider(q.pts[i], q.pts[(i + 1) % q.pts.length]);
    if (!tiny.length) break;
    ready(); tiny.sort((x, y) => x.l - y.l);
    const gone = new Set(); let done = 0;
    for (const { a, b } of tiny) {
      if (gone.has(a) || gone.has(b)) continue;
      const [o, n] = (adj.get(a)?.size ?? 0) > (adj.get(b)?.size ?? 0) ? [b, a] : [a, b];
      if (collapse(o, n, true)) { gone.add(o); done++; merged++; }
    }
    if (!done) break;
  }
  // then points in the middle of a straight run of chosen edges, nearest first
  let queue = [];
  for (const o of adj.keys()) { const c = inLine(o); if (c) queue.push({ o, l: c.l }); }
  if (queue.length) {
    ready();
    for (let pass = 0; pass < 8 && queue.length; pass++) {
      queue.sort((x, y) => x.l - y.l);
      const again = [];
      for (const { o } of queue) {
        const c = inLine(o); if (!c) continue;
        if (!collapse(o, c.n, false)) continue;
        const cn = inLine(c.n); if (cn) again.push({ o: c.n, l: cn.l });
      }
      queue = again;
    }
  }

  // ---- split: long chosen edges near other bevelled points, at the feet of those points
  const R = 2.5 * w, feature = new Set();
  for (const key of chosen) { const [a, b] = ends(key); feature.add(a); feature.add(b); }
  const cell = R, grid = new Map(), gk = cellKey;
  for (const i of feature) { const p = pt(i), key = gk(Math.floor(p[0] / cell), Math.floor(p[1] / cell), Math.floor(p[2] / cell)); let l = grid.get(key); if (!l) grid.set(key, (l = [])); l.push(i); }
  const splits = new Map();   // pair key -> [{ t, from: a }] sorted by t (t along a -> b, a the smaller id)
  for (const key of chosen) {
    const [a, b] = ends(key), A = pt(a), e = sub(pt(b), A), ee = dot(e, e), l = Math.sqrt(ee);
    if (l < 1.5 * w) continue;
    const lo = [0, 1, 2].map(k => Math.floor((Math.min(A[k], A[k] + e[k]) - R) / cell)), hi = [0, 1, 2].map(k => Math.floor((Math.max(A[k], A[k] + e[k]) + R) / cell));
    if ((hi[0] - lo[0] + 1) * (hi[1] - lo[1] + 1) * (hi[2] - lo[2] + 1) > 200000) continue;   // (a vast edge against a tiny width)
    const found = [];
    for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) {
      for (const u of grid.get(gk(x, y, z)) ?? []) {
        if (u === a || u === b) continue;
        const t = dot(sub(pt(u), A), e) / ee; if (t * l < 0.5 * w || (1 - t) * l < 0.5 * w) continue;
        const d = len(sub(pt(u), add(A, mul(e, t))));
        if (d < R && d > 1e-9 * l) found.push({ t, d });
      }
    }
    if (!found.length) continue;
    found.sort((p, q) => p.t - q.t);
    const keep = [];
    for (const f of found) { const last = keep[keep.length - 1]; if (last && (f.t - last.t) * l < 0.5 * w) { if (f.d < last.d) keep[keep.length - 1] = f; } else keep.push(f); }
    splits.set(key, keep);
  }
  if (splits.size) {
    const W = work(), newPts = [];
    const idsOn = new Map();
    for (const [key, list] of splits) {
      const [a, b] = ends(key), ids = [];
      for (const f of list) { ids.push(n0 + extraPts.length); newPts.push({ a, b, t: f.t }); extraPts.push(add(pt(a), mul(sub(pt(b), pt(a)), f.t))); }
      idsOn.set(key, { a, ids, ts: list.map(f => f.t) });
      chosen.delete(key);
      const chain = [a, ...ids, b];
      for (let i = 0; i + 1 < chain.length; i++) chosen.add(pairKey(chain[i], chain[i + 1]));
      split++;
    }
    const extra = [];
    for (let p = 0; p < W.length; p++) {
      const q = W[p]; if (!q) continue;
      let hit = false; for (let i = 0; i < q.pts.length && !hit; i++) hit = splits.has(pairKey(q.pts[i], q.pts[(i + 1) % q.pts.length]));
      if (!hit) continue;
      const out = { pts: [], src: [], prim: q.prim }, srcOf = new Map();
      const along = (x, y) => { const on = idsOn.get(pairKey(x, y)); return on ? on.ids.map((id, m) => ({ id, t: x === on.a ? on.ts[m] : 1 - on.ts[m] })).sort((u, v) => u.t - v.t).map(o => o.id) : []; };
      for (let i = 0; i < q.pts.length; i++) {
        const x = q.pts[i], y = q.pts[(i + 1) % q.pts.length], j = (i + 1) % q.pts.length;
        out.pts.push(x); out.src.push(q.src[i]); srcOf.set(x, q.src[i]);
        const on = idsOn.get(pairKey(x, y)); if (!on) continue;
        for (const id of along(x, y)) { const t = on.ts[on.ids.indexOf(id)], u = x === on.a ? t : 1 - t; out.pts.push(id); out.src.push([q.src[i], q.src[j], u]); srcOf.set(id, out.src[out.src.length - 1]); }
      }
      if (q.pts.length !== 3) { W[p] = out; continue; }
      // a triangle (a boolean's flat faces come as triangles) stays triangles: fanned from the corner across each split side
      const tris = [];
      const cut = (a, b, c) => {
        for (const [x, y, z] of [[a, b, c], [b, c, a], [c, a, b]]) {
          const mid = along(x, y); if (!mid.length) continue;
          const chain = [x, ...mid, y];
          cut(chain[0], chain[1], z);
          for (let i = 1; i + 2 < chain.length; i++) tris.push([chain[i], chain[i + 1], z]);
          if (chain.length > 2) cut(chain[chain.length - 2], chain[chain.length - 1], z);
          return;
        }
        tris.push([a, b, c]);
      };
      cut(q.pts[0], q.pts[1], q.pts[2]);
      const mk = t => ({ pts: t, src: t.map(x => srcOf.get(x)), prim: q.prim });
      W[p] = mk(tris[0]);
      for (let i = 1; i < tris.length; i++) extra.push(mk(tris[i]));
    }
    W.push(...extra);
    extraPts.newPts = newPts;
  }
  if (!polys) return null;
  return { g: rebuild(g, extraPts, polys.filter(Boolean)), chosen, split, dissolved: dissolved - merged, merged };
}

/** A Geometry from working points and polygons: attributes from the source points, corners and prims (floats interpolated
 *  along split edges, other types from the nearer end). */
function rebuild(g, extraPts, polys) {
  const n0 = g.pointCount, extra = extraPts.newPts ?? [], n = n0 + extra.length, P = new Float32Array(n * 3);
  P.set(g.P.subarray(0, n0 * 3));
  extraPts.forEach((p, i) => { P[(n0 + i) * 3] = p[0]; P[(n0 + i) * 3 + 1] = p[1]; P[(n0 + i) * 3 + 2] = p[2]; });
  const out = Geometry.fromPositions(P);
  out.setPolys(polys.map(q => q.pts));
  const floats = t => t === 'f32' || t === 'f64';
  for (const a of g.points.map.values()) {
    if (a.name === 'P') continue;
    const d = a.type === 'str' ? new Array(n * a.size) : new TYPES[a.type](n * a.size);
    for (let i = 0; i < n0 * a.size; i++) d[i] = a.data[i];
    extra.forEach(({ a: i, b: j, t }, m) => { const o = (n0 + m) * a.size; for (let c = 0; c < a.size; c++) d[o + c] = floats(a.type) ? a.data[i * a.size + c] * (1 - t) + a.data[j * a.size + c] * t : a.data[(t < 0.5 ? i : j) * a.size + c]; });
    out.points.set(a.name, a.type, a.size, d);
  }
  const corners = polys.flatMap(q => q.src);
  for (const a of g.verts.map.values()) {
    const d = a.type === 'str' ? new Array(corners.length * a.size) : new TYPES[a.type](corners.length * a.size);
    corners.forEach((c, m) => {
      for (let k = 0; k < a.size; k++) {
        if (typeof c === 'number') d[m * a.size + k] = a.data[c * a.size + k];
        else d[m * a.size + k] = floats(a.type) ? a.data[c[0] * a.size + k] * (1 - c[2]) + a.data[c[1] * a.size + k] * c[2] : a.data[(c[2] < 0.5 ? c[0] : c[1]) * a.size + k];
      }
    });
    out.verts.set(a.name, a.type, a.size, d);
  }
  for (const a of g.prims.map.values()) {
    const d = a.type === 'str' ? new Array(polys.length * a.size) : new TYPES[a.type](polys.length * a.size);
    polys.forEach((q, m) => { for (let k = 0; k < a.size; k++) d[m * a.size + k] = a.data[q.prim * a.size + k]; });
    out.prims.set(a.name, a.type, a.size, d);
  }
  out.detail = g.detail;
  return out;
}

// ------------------------------------------------------------------ nearby features, and easing the narrowing
/**
 * For each new point (from its source point along its direction, a metre of width at a time): the width at which it would
 * come as near a chosen edge it does not touch as that edge's own bevel reaches (the same width), times PROXIMITY; Infinity
 * where nothing is that near within `w`. Edges at the far end of an edge it already has room along (roomEnds) are left to
 * that rule (a thin plate's two faces). Chosen edges are filed in a grid of cells a reach wide.
 */
function nearby(E, sel, newPts, pos, w, roomEnds, Pq, wall = null) {
  const out = new Float64Array(newPts.length).fill(Infinity);
  if (!(w > 0)) return out;
  let maxDir = 1; for (const q of newPts) if (q.dir) maxDir = Math.max(maxDir, Math.min(len(q.dir), 8));
  const cell = w * (1 + maxDir), grid = new Map(), gk = cellKey;
  const ks = []; for (let k = 0; k < E.count; k++) if (sel[k] || wall?.[k]) ks.push(k);
  for (const k of ks) {
    const A = pos(E.a[k]), B = pos(E.b[k]), d = sub(B, A), steps = Math.min(100000, Math.ceil(len(d) / (cell * 0.5)));
    let last = -1;
    for (let i = 0; i <= steps; i++) {
      const p = add(A, mul(d, i / steps)), key = gk(Math.floor(p[0] / cell), Math.floor(p[1] / cell), Math.floor(p[2] / cell));
      if (key === last) continue; last = key;
      let l = grid.get(key); if (!l) grid.set(key, (l = [])); if (l[l.length - 1] !== k) l.push(k);
    }
  }
  const stamp = new Int32Array(E.count).fill(-1);
  newPts.forEach((q, i) => {
    if (!q.dir) return;
    const v = q.from, V = pos(v), r = w * (1 + len(q.dir)), m = Math.ceil(r / cell);
    const cx = Math.floor(V[0] / cell), cy = Math.floor(V[1] / cell), cz = Math.floor(V[2] / cell);
    let best = Infinity;
    for (let x = cx - m; x <= cx + m; x++) for (let y = cy - m; y <= cy + m; y++) for (let z = cz - m; z <= cz + m; z++) {
      for (const k of grid.get(gk(x, y, z)) ?? []) {
        if (stamp[k] === i || E.a[k] === v || E.b[k] === v) continue;
        stamp[k] = i;
        if (roomEnds[i] && (roomEnds[i].includes(E.a[k]) || roomEnds[i].includes(E.b[k]))) continue;   // (the room along that edge rules)
        // (nothing to solve when the segment's box lies further than the point can reach)
        const a3 = E.a[k] * 3, b3 = E.b[k] * 3;
        let gap2 = 0;
        for (let c = 0; c < 3; c++) { const lo = Math.min(Pq[a3 + c], Pq[b3 + c]), hi = Math.max(Pq[a3 + c], Pq[b3 + c]), x = V[c]; const d = x < lo ? lo - x : x > hi ? x - hi : 0; gap2 += d * d; }
        if (gap2 > r * r) continue;
        const t = firstContact(V, q.dir, pos(E.a[k]), pos(E.b[k]), sel[k] ? 1 : WALL_STOP);
        if (t < best) best = t;
      }
    }
    if (best < w / PROXIMITY) out[i] = best * PROXIMITY;
  });
  return out;
}

/** The least t > 0 at which the point v + d t is as far from the segment ab as c t (Infinity: never; c = 1: another bevel
 *  as wide, c small: an edge not bevelled, a wall not to be reached). The distance to a
 *  segment along a line is the distance to one of its ends or to its middle part, each a quadratic in t: the earliest root
 *  of the three that lies in its own part. */
export function firstContact(v, d, a, b, c = 1) {
  const e = sub(b, a), ee = dot(e, e), q0 = sub(v, a), q1 = sub(v, b), dd = dot(d, d), qe = dot(q0, e), de = dot(d, e), c2 = c * c;
  let best = Infinity;
  const sAt = t => (ee > 0 ? (qe + de * t) / ee : 0);
  const roots = (A, B, C, ok) => {
    let r;
    if (Math.abs(A) <= 1e-14 * (Math.abs(B) + Math.abs(C))) { if (B === 0) return; r = [-C / B]; }
    else { const D = B * B - 4 * A * C; if (D < 0) return; const q = -0.5 * (B + (B >= 0 ? 1 : -1) * Math.sqrt(D)); r = [q / A, q !== 0 ? C / q : 0]; }
    for (const t of r) if (t > 0 && t < best && Number.isFinite(t) && ok(t)) best = t;
  };
  roots(dd - c2, 2 * dot(q0, d), dot(q0, q0), t => sAt(t) <= 0);
  roots(dd - c2, 2 * dot(q1, d), dot(q1, q1), t => sAt(t) >= 1);
  if (ee > 0) roots(dd - de * de / ee - c2, 2 * (dot(q0, d) - qe * de / ee), dot(q0, q0) - qe * qe / ee, t => { const s = sAt(t); return s > 0 && s < 1; });
  return best;
}

/** The inner lines of the strips (on each face, from one new point to the next along a chosen edge), kept apart: where
 *  two from edges that do not touch cross or come within a twentieth of their width of each other, or one reaches the other's
 *  edge, the points at their ends are narrowed (a few rounds). The points are checked one by one against nearby edges
 *  before this; between them a curved feature can still bulge across a straight one. Returns how many points it narrowed. */
function separate(E, sel, twin, rep, pos, np0, newPts, wid) {
  const segs = [];
  for (let k = 0; k < E.count; k++) {
    if (!sel[k]) continue;
    const h1 = E.he[E.heStart[k]], h2 = twin[h1]; if (h2 < 0) continue;
    for (const [x, y] of [[rep[h1]?.[0], rep[E.next[h1]]?.[0]], [rep[E.next[h2]]?.[0], rep[h2]?.[0]]]) {
      if (x === undefined || y === undefined || x < np0 || y < np0 || x === y || !newPts[x - np0].dir || !newPts[y - np0].dir) continue;
      segs.push({ i: x - np0, j: y - np0, a: E.a[k], b: E.b[k] });
    }
  }
  if (segs.length < 2) return 0;
  const at = i => add(pos(newPts[i].from), mul(newPts[i].dir, wid[i]));
  const narrowed = new Uint8Array(wid.length), hop = new Map();
  for (let k = 0; k < E.count; k++) if (sel[k]) for (const [x, y] of [[E.a[k], E.b[k]], [E.b[k], E.a[k]]]) { let l = hop.get(x); if (!l) hop.set(x, (l = [])); l.push(y); }
  const near2 = (s1, s2) => { for (const x of [s1.a, s1.b]) { if (x === s2.a || x === s2.b) return true; for (const y of hop.get(x) ?? []) if (y === s2.a || y === s2.b) return true; } return false; };
  let wTop = 0; for (const x of wid) wTop = Math.max(wTop, x);
  const cell = Math.max(wTop * 2, 1e-12);
  for (let round = 0; round < 16; round++) {
    const T = segs.map(sg => [at(sg.i), at(sg.j)]), grid = new Map(), gk = cellKey, boxes = [];
    segs.forEach((sg, m) => {
      const [p, q] = T[m], A = pos(sg.a), B = pos(sg.b);
      const lo = [0, 1, 2].map(c => Math.floor(Math.min(p[c], q[c], A[c], B[c]) / cell)), hi = [0, 1, 2].map(c => Math.floor(Math.max(p[c], q[c], A[c], B[c]) / cell));
      if ((hi[0] - lo[0] + 1) * (hi[1] - lo[1] + 1) * (hi[2] - lo[2] + 1) > 4096) return;
      boxes[m] = [lo, hi];
      for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) { const key = gk(x, y, z); let l = grid.get(key); if (!l) grid.set(key, (l = [])); l.push(m); }
    });
    const bad = new Set(), stamp = new Int32Array(segs.length).fill(-1);
    const test = (m1, m2) => {
      const s1 = segs[m1], s2 = segs[m2];
      if (near2(s1, s2)) return;
      if (s1.i === s2.i || s1.i === s2.j || s1.j === s2.i || s1.j === s2.j) return;
      const gap = 0.05 * Math.min(wid[s1.i], wid[s1.j], wid[s2.i], wid[s2.j]);
      const [p1, q1] = T[m1], [p2, q2] = T[m2];
      if (segDist(p1, q1, p2, q2) <= gap || segDist(p1, q1, pos(s2.a), pos(s2.b)) <= gap || segDist(p2, q2, pos(s1.a), pos(s1.b)) <= gap) { bad.add(s1.i); bad.add(s1.j); bad.add(s2.i); bad.add(s2.j); }
    };
    for (let m1 = 0; m1 < segs.length; m1++) {
      const b = boxes[m1]; if (!b) continue;
      const [lo, hi] = b;
      for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) {
        for (const m2 of grid.get(gk(x, y, z)) ?? []) {
          if (m2 <= m1 || stamp[m2] === m1) continue; stamp[m2] = m1;
          // (boxes apart by more than the gap: nothing to measure)
          const [l2, h2] = boxes[m2]; if (l2[0] > hi[0] || h2[0] < lo[0] || l2[1] > hi[1] || h2[1] < lo[1] || l2[2] > hi[2] || h2[2] < lo[2]) continue;
          test(m1, m2);
        }
      }
    }
    if (!bad.size) break;
    for (const i of bad) { wid[i] *= 0.8; narrowed[i] = 1; }
  }
  let n = 0; for (const x of narrowed) n += x;
  return n;
}

/** The least distance between segments pq and rs. */
function segDist(p, q, r, s) {
  const d1 = sub(q, p), d2 = sub(s, r), rr = sub(p, r), a = dot(d1, d1), e = dot(d2, d2), f = dot(d2, rr);
  let u, v;
  if (a <= 1e-300 && e <= 1e-300) return len(rr);
  if (a <= 1e-300) { u = 0; v = Math.min(1, Math.max(0, f / e)); }
  else {
    const c = dot(d1, rr);
    if (e <= 1e-300) { v = 0; u = Math.min(1, Math.max(0, -c / a)); }
    else {
      const b = dot(d1, d2), den = a * e - b * b;
      u = den > 1e-300 ? Math.min(1, Math.max(0, (b * f - c * e) / den)) : 0;
      v = (b * u + f) / e;
      if (v < 0) { v = 0; u = Math.min(1, Math.max(0, -c / a)); } else if (v > 1) { v = 1; u = Math.min(1, Math.max(0, (b - c) / a)); }
    }
  }
  return len(sub(add(p, mul(d1, u)), add(r, mul(d2, v))));
}

/** Eases a narrowed bevel back to its width along each strip: no point is more than `slope` times its distance along the
 *  chosen edges wider than its neighbours, and neither side of a profile more than LEGS times the other (a shortest-path
 *  relaxation from the narrowest: each step only widens, so Dijkstra's order holds). Returns how many it narrowed. */
function taper(E, sel, twin, rep, pos, np0, wid, slope, ends = new Map()) {
  const m = wid.length, links = [];
  for (let k = 0; k < E.count; k++) {
    if (!sel[k]) continue;
    const h1 = E.he[E.heStart[k]], h2 = twin[h1]; if (h2 < 0) continue;
    const l = len(sub(pos(E.a[k]), pos(E.b[k])));
    for (const [x, y] of [[rep[h1]?.[0], rep[E.next[h1]]?.[0]], [rep[E.next[h2]]?.[0], rep[h2]?.[0]]]) {
      if (x === undefined || y === undefined || x < np0 || y < np0 || x === y) continue;
      links.push(x - np0, y - np0, l);
    }
  }
  for (const e of ends.values()) if (e.X >= np0 && e.Y >= np0 && e.X !== e.Y) links.push(e.X - np0, e.Y - np0, -1);   // (-1: a profile's two sides)
  if (!links.length) return 0;
  const deg = new Int32Array(m + 1);
  for (let i = 0; i < links.length; i += 3) { deg[links[i] + 1]++; deg[links[i + 1] + 1]++; }
  for (let i = 0; i < m; i++) deg[i + 1] += deg[i];
  const fill = deg.slice(0, m), to = new Int32Array(deg[m]), dl = new Float64Array(deg[m]);
  for (let i = 0; i < links.length; i += 3) { const a = links[i], b = links[i + 1], l = links[i + 2]; to[fill[a]] = b; dl[fill[a]++] = l; to[fill[b]] = a; dl[fill[b]++] = l; }
  const before = wid.slice();
  // a binary heap of (width, point)
  const hw = [], hi = [];
  const push = (x, i) => { hw.push(x); hi.push(i); let c = hw.length - 1; while (c > 0) { const p = (c - 1) >> 1; if (hw[p] <= hw[c]) break; [hw[p], hw[c]] = [hw[c], hw[p]]; [hi[p], hi[c]] = [hi[c], hi[p]]; c = p; } };
  const pop = () => { const x = hw[0], i = hi[0], lx = hw.pop(), li = hi.pop(); if (hw.length) { hw[0] = lx; hi[0] = li; let c = 0; for (;;) { const l = 2 * c + 1, r = l + 1; let s = c; if (l < hw.length && hw[l] < hw[s]) s = l; if (r < hw.length && hw[r] < hw[s]) s = r; if (s === c) break; [hw[s], hw[c]] = [hw[c], hw[s]]; [hi[s], hi[c]] = [hi[c], hi[s]]; c = s; } } return [x, i]; };
  let top = 0; for (const x of wid) top = Math.max(top, x);
  for (let i = 0; i < m; i++) if (wid[i] < top) push(wid[i], i);
  while (hw.length) {
    const [x, i] = pop(); if (x > wid[i]) continue;
    for (let j = deg[i]; j < deg[i + 1]; j++) { const y = to[j], c = dl[j] < 0 ? x * LEGS : x + slope * dl[j]; if (c < wid[y]) { wid[y] = c; push(c, y); } }
  }
  let n = 0; for (let i = 0; i < m; i++) if (wid[i] < before[i]) n++;
  return n;
}
