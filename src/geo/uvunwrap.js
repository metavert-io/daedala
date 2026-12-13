// UV unwrapping: a polygon mesh cut into charts, each flattened conformally and packed into the unit square.
//
//   1. Seams: open and non-manifold edges, edges whose faces disagree about which way they face, edges that turn more than
//      `angle` degrees, and edges a user marks (an expression over the edge table, e.g. 'seam > 0').
//   2. Flat faces: the faces of each region the seams leave are grouped into planar clusters (a flat face, whatever triangles a
//      boolean left it as). A seam never runs through one: every later cut falls between clusters. A region that holds too
//      much curvature (below), or a flat face with holes that a seam would have to cross, has its major flat faces taken out
//      as charts of their own, whole, holes and all, laid on their own plane exactly (no cut is needed to reach a hole in a
//      flat chart): a flat face with holes, or one wide compared with the bends round it (a box's face next to its bevel; not
//      a cylinder's facet nor a bevel's strip); each takes the strips along its straight edges with it. What is left is
//      charted on its own. First its bands: quads in a grid along an edge (a bevel's rows and the wall between them round a
//      wheel's teeth or a hole), each laid out in the plane rung by rung, as long as fits the square, split across where
//      rows differ too much in length (a bevel round a tight curve beside its wall) and kept within the budget's stretch.
//      Then its big developable sheets (a cylinder's side, a hole's wall: facets that share long sides, joined unless that
//      would close the fan round a point where the surface curves) become charts, and the rest goes on to 3.
//   3. Charts by curvature: a set of faces is split in two (by the way its faces point: two seeds as far apart in direction as
//      the set allows, grown over it cheapest first, a planar cluster at a time) until each holds no more than `curvature`
//      steradians of Gaussian curvature (the angle defect summed over its inner points). Flat and rolled (developable)
//      surfaces hold none, so they unroll whole; a sphere holds 4 pi. A thin strip left over from a hard surface (the bevel
//      round a part's edges) may hold more and still lie flat by bending in the plane: it is tried whole, a length that fits
//      the square at a time, and kept if it stretches no more than a cap of the budget's solid angle would.
//   4. Disks: a chart that is not a disk (a tube, a curved face with a hole, a handle) gets the cut graph of Erickson and
//      Whittlesey: the edges a spanning tree of its faces does not cross (the tree crossing the flattest edges first, so the
//      cuts run along the sharpest), with dangling branches pruned.
//   5. Flattening: a flat chart is laid on its plane; a developable one unfolded triangle by triangle; others by least-squares
//      conformal maps (Levy et al. 2002), two points pinned far apart, solved directly (or by conjugate gradients) from the
//      unfolding. A chart that comes out folded (a triangle turned over, or its outline crossing itself) is split in two and
//      flattened again. Small charts are then joined to a neighbour (never a flat face's) when the two lie flat together
//      within the budget's stretch and still fit the square. A chart too long for the square (a wheel's toothed side rolled
//      out) or bent so its bounding rectangle is mostly empty (a strip round a corner) is cut across between clusters and
//      flattened again (not a flat face's, which keeps its holes).
//   6. Packing: each chart scaled to its true area (one texel density for all), turned to its smallest bounding rectangle,
//      then dropped into the square from above by its own outline column by column (a skyline that keeps every chart's
//      shape, not its box), trying quarter turns, with `padding` texels between charts. The scale is the largest that fits,
//      or the one `texelDensity` asks for. Then the charts again as they really are, on a grid of texels, biggest first where
//      each comes lowest: small charts drop into the holes and hollows of big ones (a wheel's crossings, a plate's bores) and
//      the corners the skyline cannot reach, so a larger scale fits; kept when it does.
//
// unwrap(g, settings, where) -> { uv: Float32Array (2 per vertex), chart: Int32Array (per prim, -1 none), root: Int32Array
//   (per vertex: the chart point it maps to; vertices sharing a root share a uv), detail }
// uvMetrics(g, uv, resolution) -> distortion and overlap numbers for any uv per vertex.
import { meshEdges, edgeAngles, selectEdges, polyTriangles } from './edges.js';
import { fail } from '../errors.js';
import { ndOrder, choleskyHermitian, cholSolveHermitian } from './sparse.js';

const TAU = 2 * Math.PI;
const now = () => performance.now();

// ------------------------------------------------------------------ a binary min-heap of (cost, id)
class Heap {
  constructor() { this.c = []; this.k = []; }
  get size() { return this.c.length; }
  push(cost, id) {
    const c = this.c, k = this.k; let i = c.length; c.push(cost); k.push(id);
    while (i > 0) { const p = (i - 1) >> 1; if (c[p] <= cost) break; c[i] = c[p]; k[i] = k[p]; i = p; }
    c[i] = cost; k[i] = id;
  }
  pop() {
    const c = this.c, k = this.k, top = k[0], lc = c.pop(), lk = k.pop(), n = c.length;
    this.lastCost = n ? undefined : lc;
    if (n) {
      this.lastCost = c[0];
      let i = 0;
      for (;;) { let m = 2 * i + 1; if (m >= n) break; if (m + 1 < n && c[m + 1] < c[m]) m++; if (c[m] >= lc) break; c[i] = c[m]; k[i] = k[m]; i = m; }
      c[i] = lc; k[i] = lk;
    }
    return top;
  }
}

// ------------------------------------------------------------------ the unwrap
export function unwrap(g, o, where = {}) {
  const T0 = now(), ms = {};
  const E = meshEdges(g), ang = edgeAngles(g, E), nv = g.vertCount, np = g.primCount, vp = g.vertPoint, st = g.primStart, P = g.P;
  const { tri, prim: triPrim } = polyTriangles(g, E);
  const nt = triPrim.length, ptStart = new Int32Array(np + 1);
  for (let t = 0; t < nt; t++) ptStart[triPrim[t] + 1]++;
  for (let p = 0; p < np; p++) ptStart[p + 1] += ptStart[p];
  // corner angles (the sum over the triangles a corner is part of: the polygon's angle there) and triangle areas
  const cornerAngle = new Float64Array(nv), triArea = new Float64Array(nt);
  for (let t = 0; t < nt; t++) {
    const v = [tri[t * 3], tri[t * 3 + 1], tri[t * 3 + 2]];
    triArea[t] = areaOf(P, vp[v[0]], vp[v[1]], vp[v[2]]);
    for (let k = 0; k < 3; k++) cornerAngle[v[k]] += angleAt(P, vp[v[k]], vp[v[(k + 1) % 3]], vp[v[(k + 2) % 3]]);
  }
  const face = new Uint8Array(np);
  for (let p = 0; p < np; p++) if (g.primClosed[p] && st[p + 1] - st[p] >= 3 && ptStart[p + 1] > ptStart[p] && E.area[p] > 0) face[p] = 1;
  const other = (k, v) => (E.he[E.heStart[k]] === v ? E.he[E.heStart[k] + 1] : E.he[E.heStart[k]]);

  // 1. seams
  const cut = new Uint8Array(E.count), user = o.seams ? selectEdges(g, E, o.seams, where, ang) : null;
  let hardSeams = 0;
  for (let k = 0; k < E.count; k++) {
    const n = E.heStart[k + 1] - E.heStart[k];
    if (n !== 2) { cut[k] = 1; continue; }
    const h0 = E.he[E.heStart[k]], h1 = E.he[E.heStart[k] + 1], p0 = E.primOf[h0], p1 = E.primOf[h1];
    if (p0 === p1 || !face[p0] || !face[p1] || vp[h0] !== vp[E.next[h1]]) { cut[k] = 1; continue; }
    if (ang.angle[k] > o.angle || (user && user[k])) { cut[k] = 1; hardSeams++; }
  }
  // regions: faces joined across edges that are not seams
  const region = new Int32Array(np).fill(-1), regions = [];
  for (let p0 = 0; p0 < np; p0++) {
    if (!face[p0] || region[p0] >= 0) continue;
    const list = [p0]; region[p0] = regions.length;
    for (let q = 0; q < list.length; q++) {
      const p = list[q];
      for (let v = st[p]; v < st[p + 1]; v++) {
        const k = E.edgeOf[v]; if (k < 0 || cut[k]) continue;
        const w = E.primOf[other(k, v)]; if (region[w] < 0) { region[w] = regions.length; list.push(w); }
      }
    }
    regions.push(Int32Array.from(list));
  }
  ms.seams = +(now() - T0).toFixed(1);

  // working state for one chart at a time
  const stamp = new Int32Array(np), xcut = new Uint8Array(E.count), parent = new Int32Array(nv).fill(-1);
  const angleSum = new Float64Array(nv), openAt = new Uint8Array(nv), side = new Int8Array(np).fill(-1);
  let mark = 0;
  const find = i => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const union = (a, b) => { a = find(a); b = find(b); if (a !== b) { if (a < b) parent[b] = a; else parent[a] = b; } };
  const internal = (k, v) => !cut[k] && !xcut[k] && stamp[E.primOf[v]] === mark && stamp[E.primOf[other(k, v)]] === mark;
  // (a polygon's side of no length between two points that lie in the same place, as a bevel leaves where it narrows to
  // nothing: its two corners are one point of the chart, or the polygon would be stretched across it)
  let posTol = 0;
  { let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity; for (let i = 0; i < P.length; i += 3) { x0 = Math.min(x0, P[i]); x1 = Math.max(x1, P[i]); y0 = Math.min(y0, P[i + 1]); y1 = Math.max(y1, P[i + 1]); z0 = Math.min(z0, P[i + 2]); z1 = Math.max(z1, P[i + 2]); } posTol = 1e-9 * (Math.hypot(x1 - x0, y1 - y0, z1 - z0) || 1); }
  const collapsed = new Uint8Array(nv);
  for (let v = 0; v < nv; v++) { const w = E.next[v]; if (w >= 0 && vp[v] !== vp[w] && dist(P, vp[v], vp[w]) <= posTol) collapsed[v] = 1; }
  const joinCorners = faces => {
    for (const p of faces) for (let v = st[p]; v < st[p + 1]; v++) parent[v] = v;
    for (const p of faces) for (let v = st[p]; v < st[p + 1]; v++) {
      if (collapsed[v]) union(v, E.next[v]);
      const k = E.edgeOf[v]; if (k < 0 || !internal(k, v)) continue;
      const w = other(k, v); if (w < v) continue;
      union(v, E.next[w]); union(E.next[v], w);
    }
  };

  const charts = [], root = new Int32Array(nv).fill(-1), chartOf = new Int32Array(np).fill(-1);
  let splits = 0, refolds = 0, topoCuts = 0, worst = 0, majors = 0, eased = 0, shortened = 0, bands = 0, merged = 0;
  const budget = o.curvature;
  // planar clusters (flat faces, whatever triangles a boolean left them as): charts are only ever cut between them
  const CL = planarClusters();
  ms.clusters = +(now() - T0 - ms.seams).toFixed(1);
  // the stretch in area a chart may have when it holds more curvature than the budget (a thin strip round a bevelled edge
  // holds a lot but bends in the plane instead of stretching): what a spherical cap of the budget's solid angle has under
  // a conformal map, sec^4(theta / 2) from its middle to its edge
  const capTheta = Math.acos(Math.max(-1, 1 - Math.min(budget, 4 * Math.PI) / TAU)), maxStretch = 1 / Math.cos(capTheta / 2) ** 4;
  // the longest piece of a thin strip tried whole: half the side of a square holding the whole surface
  let surfaceArea = 0; for (let p = 0; p < np; p++) if (face[p]) surfaceArea += E.area[p];
  const pieceLength = 0.5 * Math.sqrt(surfaceArea);
  // stage 0: a region as the seams left it; 1: what is left of a region once its flat faces are taken out; 2: a flat face
  const queue = regions.map(f => ({ faces: f, stage: 0 }));
  run();
  mergeSmall();
  // charts too long for the square (a wheel's toothed side rolled out is a strip hundreds of times longer than wide): cut
  // across, between clusters, until each fits
  for (let round = 0; round < 10; round++) {
    let total = 0; for (const c of charts) total += c.area;
    const Lmax = 0.6 * Math.sqrt(total), keep = [];
    let any = false;
    for (const c of charts) {
      const r = c.faces.length > 1 ? rectOf(c.u, c.v) : null;
      // too long for the square, or a bent strip whose bounding rectangle is mostly empty (an L or a U round corners)
      if (c.band || c.major || !r || !((r.long > Lmax && r.long >= 3 * r.short) || (c.area < 0.3 * r.long * r.short && r.long > 0.05 * Lmax))) { keep.push(c); continue; }
      const halves = cutAcross(c, r);
      if (!halves) { keep.push(c); continue; }
      for (const k of c.cuts) xcut[k] = 0;                                  // (its own topology cuts go with it)
      any = true; shortened++;
      for (const h of halves) queue.push({ faces: h, stage: 1, long: true });
    }
    if (!any) break;
    charts.length = 0; charts.push(...keep);
    run();
  }
  for (let id = 0; id < charts.length; id++) for (const p of charts[id].faces) chartOf[p] = id;
  ms.flatten = +(now() - T0 - ms.seams - ms.clusters).toFixed(1);

  function run() {
    while (queue.length) {
      const item = queue.pop(), faces = item.faces, stage = item.stage;
      mark++;
      for (const p of faces) stamp[p] = mark;
      joinCorners(faces);
      const single = isSingle(faces);
      // the curvature inside: angle defect at points whose fan is closed within the chart
      let K = 0; worst = 0;
      if (faces.length > 1 && budget < Infinity && !single) {
        // (sums kept at each root vertex; open[r] = mark when the root's fan reaches the chart's edge)
        for (const p of faces) for (let v = st[p]; v < st[p + 1]; v++) { const r = find(v); angleSum[r] = 0; openAt[r] = 0; }
        for (const p of faces) for (let v = st[p]; v < st[p + 1]; v++) {
          const r = find(v); angleSum[r] += cornerAngle[v];
          const k1 = E.edgeOf[v], k2 = E.edgeOf[E.prev[v]];
          if (k1 < 0 || k2 < 0 || !internal(k1, v) || !internal(k2, E.prev[v])) openAt[r] = 1;
        }
        for (const p of faces) for (let v = st[p]; v < st[p + 1]; v++) { const r = find(v); if (r === v && !openAt[r]) { const d = Math.abs(TAU - angleSum[r]); K += d; if (d > worst) worst = d; } }
      }
      const over = K > budget;
      // a region with flat faces in it that would have to be cut (it holds too much curvature, or a flat face with holes
      // would need a seam to reach its holes): its flat faces become charts of their own, whole, and the rest is charted
      // without them
      if (stage === 0 && !single) {
        const parts = takeMajors(faces, over);
        if (parts) { for (const q of parts) queue.push(q); continue; }
      }
      // a major flat face with the strips along its edges: unfolded exactly as one, or the face alone and the strips back
      // with the rest (they overlapped, as strips round a hole's corners do)
      if (stage === 2 && !single) {
        const flat = over ? { ok: false } : flatten(faces, true, null, true);
        if (flat.ok) { accept(faces, flat, [], 'face'); charts[charts.length - 1].major = true; continue; }
        const c = item.major, alone = CL.list.slice(CL.start[c], CL.start[c + 1]), own = new Set(alone);
        queue.push({ faces: alone, stage: 2, major: c });
        for (const piece of components(Array.from(faces).filter(p => !own.has(p)))) queue.push({ faces: piece, stage: 1 });
        continue;
      }
      // bands: strips of quads running along an edge (a bevel's rows, a wheel's toothed side between them), each laid out as
      // a strip in the plane, as long as fits the square, cut only where the band ends (a corner, a mitre) or must be
      if (over && stage < 2 && !item.banded && !item.long) {
        const parts = takeBands(faces);
        if (parts) { for (const q of parts) queue.push(q); continue; }
      }
      // what is left over: its big developable sheets (a cylinder's side, a hole's wall, a wheel's toothed side) become charts
      // of their own, so they unroll whole instead of being cut up with the curved bits round them
      if (over && stage < 2 && !item.sheeted && !item.long) {
        const parts = takeSheets(faces);
        if (parts) { for (const q of parts) queue.push(q); continue; }
      }
      if (over) {
        // a thin strip may hold more curvature than the budget and still lie flat with little stretch: try it, a length that
        // fits the square at a time (a long one, such as the band round a wheel's teeth, is first cut in two where it is
        // furthest apart)
        if (stage < 2 && !item.long && thin(faces)) {
          if (extent(faces) > pieceLength) { for (const half of bisect(faces, true, true)) for (const piece of components(half)) queue.push({ faces: piece, stage, sheeted: item.sheeted }); splits++; continue; }
          if (tryWhole(faces)) { eased++; continue; }
        }
        for (const half of bisect(faces, stage > 0)) for (const piece of components(half)) queue.push({ faces: piece, stage: stage === 2 ? 1 : stage, long: item.long, sheeted: item.sheeted });
        splits++; continue;
      }
      // a disk: cut it open if it is not (a flat face lies flat with its holes as they are)
      const added = single ? [] : makeDisk(faces);
      if (added.length) { topoCuts += added.length; joinCorners(faces); }
      const flat = flatten(faces, worst < 1e-5, single ? CL.normalOf(CL.id[faces[0]]) : null);
      if (!flat.ok && faces.length > 1) {
        for (const k of added) xcut[k] = 0;
        // (it folds: a band round a hole, rolled out by the conformal map, laps over itself; take its bands out first)
        if (stage < 2 && !item.banded && !item.long) {
          mark++; for (const p of faces) stamp[p] = mark; joinCorners(faces);
          for (const p of faces) for (let v = st[p]; v < st[p + 1]; v++) { const r = find(v); angleSum[r] = 0; openAt[r] = 1; }
          const parts = takeBands(faces);
          if (parts) { for (const q of parts) queue.push(q); continue; }
        }
        for (const half of bisect(faces, stage > 0)) for (const piece of components(half)) queue.push({ faces: piece, stage: stage === 2 ? 1 : stage, long: item.long, sheeted: item.sheeted });
        refolds++; continue;
      }
      // (what is left of a hard-surface part is held to the budget's stretch too: a ring round a small hole rolled out by the
      // conformal map can stretch threefold from its inner edge to its outer; as a band it does not)
      if (stage === 1 && faces.length > 1 && !item.long && stretchOf(flat) > maxStretch) {
        for (const k of added) xcut[k] = 0;
        if (!item.banded) {
          mark++; for (const p of faces) stamp[p] = mark; joinCorners(faces);
          const parts = takeBands(faces);
          if (parts) { for (const q of parts) queue.push(q); continue; }
        }
        for (const half of bisect(faces, true)) for (const piece of components(half)) queue.push({ faces: piece, stage, banded: true, sheeted: item.sheeted });
        splits++; continue;
      }
      accept(faces, flat, added);
      if (stage === 2) charts[charts.length - 1].major = true;
    }
  }
  // Small charts joined to a neighbour (across edges that are not seams; never into a flat face's chart) when the two lie
  // flat together within the budget's stretch, fold nowhere and still fit the square: the bits a hard-surface part is
  // cut into (a bevel's rows round a tooth, a wall's facets) gather into fewer, larger charts. Smallest first.
  function mergeSmall() {
    const small = 0.0025 * surfaceArea, Lfit = 0.6 * Math.sqrt(surfaceArea), maxFaces = 300;
    const cid = new Int32Array(np).fill(-1), alive = [];
    charts.forEach((c, i) => { alive.push(true); for (const p of c.faces) cid[p] = i; });
    const order = charts.map((c, i) => i).filter(i => !charts[i].major && charts[i].area < small).sort((a, b) => charts[a].area - charts[b].area || a - b);
    for (const i of order) {
      if (!alive[i]) continue;
      const c = charts[i], shared = new Map();
      for (const p of c.faces) for (let v = st[p]; v < st[p + 1]; v++) {
        const k = E.edgeOf[v]; if (k < 0 || cut[k] || E.heStart[k + 1] - E.heStart[k] !== 2) continue;
        const j = cid[E.primOf[other(k, v)]]; if (j < 0 || j === i || !alive[j] || charts[j].major) continue;
        shared.set(j, (shared.get(j) ?? 0) + dist(P, vp[v], vp[E.next[v]]));
      }
      const cands = [...shared].sort((a, b) => b[1] - a[1]).slice(0, 2);
      for (const [j] of cands) {
        const d = charts[j];
        if (c.faces.length + d.faces.length > maxFaces) continue;
        const union = Int32Array.from([...d.faces, ...c.faces]);
        for (const e of c.cuts) xcut[e] = 0;
        for (const e of d.cuts) xcut[e] = 0;
        mark++;
        for (const p of union) stamp[p] = mark;
        joinCorners(union);
        const added = makeDisk(union);
        if (added.length) joinCorners(union);
        const flat = flatten(union, true);                              // (laid out exactly when it unfolds so: two strips)
        let ok = flat.ok;
        if (ok) {
          const r = [];
          for (let t = 0; t < flat.T.length / 3; t++) {
            if (!(flat.A3[t] > 0) || flat.thin[t]) continue;
            const a = flat.T[t * 3], b = flat.T[t * 3 + 1], e = flat.T[t * 3 + 2];
            r.push(((flat.u[b] - flat.u[a]) * (flat.v[e] - flat.v[a]) - (flat.v[b] - flat.v[a]) * (flat.u[e] - flat.u[a])) / 2 / flat.A3[t]);
          }
          r.sort((a, b) => a - b);
          const q = f => r[Math.floor(f * (r.length - 1))], rc = rectOf(flat.u, flat.v);
          ok = r.length > 0 && q(0.01) > 0 && q(0.99) / q(0.01) <= maxStretch && rc.long <= Lfit && flat.area >= 0.5 * rc.long * rc.short;
        }
        if (!ok) {
          for (const e of added) xcut[e] = 0;
          for (const e of c.cuts) xcut[e] = 1;
          for (const e of d.cuts) xcut[e] = 1;
          continue;
        }
        for (const p of union) for (let v = st[p]; v < st[p + 1]; v++) root[v] = find(v);
        const id = charts.length;
        charts.push({ faces: union, ...flat, cuts: added, why: 'merged', band: c.band && d.band });
        alive[i] = alive[j] = false; alive.push(true);
        for (const p of union) cid[p] = id;
        merged++;
        // the merged chart may be small still: try it again later
        if (flat.area < small) order.push(id);
        break;
      }
    }
    const keep = charts.filter((c, i) => alive[i]);
    charts.length = 0; charts.push(...keep);
  }
  function accept(faces, flat, cuts = [], why = 'chart') {
    for (const p of faces) for (let v = st[p]; v < st[p + 1]; v++) root[v] = find(v);
    charts.push({ faces, ...flat, cuts, why });
  }
  // a set of faces in pieces joined across edges that are not seams (every chart is one piece)
  function components(faces) {
    mark++;
    for (const p of faces) stamp[p] = mark;
    const out = [], done = new Set();
    for (const p0 of faces) {
      if (done.has(p0)) continue;
      const list = [p0]; done.add(p0);
      for (let q = 0; q < list.length; q++) {
        const p = list[q];
        for (let v = st[p]; v < st[p + 1]; v++) { const k = E.edgeOf[v]; if (k < 0 || cut[k] || E.heStart[k + 1] - E.heStart[k] !== 2) continue; const w = E.primOf[other(k, v)]; if (stamp[w] === mark && !done.has(w)) { done.add(w); list.push(w); } }
      }
      out.push(Int32Array.from(list));
    }
    return out;
  }
  // the faces all in one planar cluster
  function isSingle(faces) { const c = CL.id[faces[0]]; if (c < 0) return false; for (const p of faces) if (CL.id[p] !== c) return false; return true; }
  // the diagonal of the faces' bounding box
  function extent(faces) {
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (const p of faces) for (let v = st[p]; v < st[p + 1]; v++) { const i = vp[v] * 3; if (P[i] < x0) x0 = P[i]; if (P[i] > x1) x1 = P[i]; if (P[i + 1] < y0) y0 = P[i + 1]; if (P[i + 1] > y1) y1 = P[i + 1]; if (P[i + 2] < z0) z0 = P[i + 2]; if (P[i + 2] > z1) z1 = P[i + 2]; }
    return Math.hypot(x1 - x0, y1 - y0, z1 - z0);
  }
  // the stretch in area of a flattened chart: its most against its least stretched triangles (1st to 99th percentile)
  function stretchOf(flat) {
    const r = [];
    for (let t = 0; t < flat.T.length / 3; t++) {
      if (!(flat.A3[t] > 0) || (flat.thin && flat.thin[t])) continue;
      const i = flat.T[t * 3], j = flat.T[t * 3 + 1], k = flat.T[t * 3 + 2];
      r.push(((flat.u[j] - flat.u[i]) * (flat.v[k] - flat.v[i]) - (flat.v[j] - flat.v[i]) * (flat.u[k] - flat.u[i])) / 2 / flat.A3[t]);
    }
    if (!r.length) return 1;
    r.sort((a, b) => a - b);
    const q = f => r[Math.floor(f * (r.length - 1))];
    return q(0.01) > 0 ? q(0.99) / q(0.01) : Infinity;
  }
  // thin: twice the area over the outline's length (a strip's width) under a quarter of the square root of the area
  function thin(faces) {
    let A = 0, L = 0;
    for (const p of faces) {
      A += E.area[p];
      for (let v = st[p]; v < st[p + 1]; v++) { const k = E.edgeOf[v]; if (k < 0 || !internal(k, v)) L += dist(P, vp[v], vp[E.next[v]]); }
    }
    return L > 0 && 2 * A / L < 0.25 * Math.sqrt(A);
  }
  // flatten as it is and keep it if nothing folds and the stretch in area (1st to 99th percentile) is within the budget's
  function tryWhole(faces) {
    const added = makeDisk(faces);
    if (added.length) joinCorners(faces);
    const flat = flatten(faces, false);
    if (flat.ok) {
      const r = [];
      for (let t = 0; t < flat.T.length / 3; t++) {
        if (!(flat.A3[t] > 0) || flat.thin[t]) continue;
        const i = flat.T[t * 3], j = flat.T[t * 3 + 1], k = flat.T[t * 3 + 2];
        r.push(((flat.u[j] - flat.u[i]) * (flat.v[k] - flat.v[i]) - (flat.v[j] - flat.v[i]) * (flat.u[k] - flat.u[i])) / 2 / flat.A3[t]);
      }
      r.sort((a, b) => a - b);
      const q = f => r[Math.floor(f * (r.length - 1))];
      if (r.length && q(0.01) > 0 && q(0.99) / q(0.01) <= maxStretch) { topoCuts += added.length; accept(faces, flat, added, 'whole'); return true; }
    }
    for (const k of added) xcut[k] = 0;
    joinCorners(faces);
    return false;
  }
  // take a region's major flat faces out (see planarClusters): null when it has none to take, or nothing else. Each takes
  // the strips along its straight edges with it (a bevel's strips along a box's edge, laid out beside the face as flaps:
  // the same exact unfolding, fewer and squarer charts); not a band round a curved edge, which would bend the face.
  function takeMajors(faces, over) {
    const seen = new Set(), maj = [];
    let holed = false;
    for (const p of faces) { const c = CL.id[p]; if (c >= 0 && CL.major[c] && !seen.has(c)) { seen.add(c); maj.push(c); if (CL.chi[c] < 1) holed = true; } }
    if (!maj.length || !(over || holed)) return null;
    const G = sheetGroups(faces, true), byRoot = new Map(), rest = [];
    for (const p of faces) {
      const r = G.fnd(G.cid.get(CL.id[p]));
      if (G.majorRoot.has(r)) { let l = byRoot.get(r); if (!l) byRoot.set(r, (l = [])); l.push(p); } else rest.push(p);
    }
    const out = [];
    for (const [r, l] of byRoot) { out.push({ faces: Int32Array.from(l), stage: 2, major: G.majorRoot.get(r) }); majors++; }
    for (const piece of components(rest)) out.push({ faces: piece, stage: 1 });
    return out.length > 1 ? out : null;
  }
  // Planar clusters of a set of faces grouped into developable sheets (its curvature already summed at its roots): clusters
  // merged across their flattest shared sides first, when they share a long side (or are much the same size), unless a merge
  // would close the fan round a point where the surface curves (that point would be inside the sheet). Major flat faces take
  // no part; with `attach`, each then takes (biggest first) the sheets that lie along one of its sides, within a right angle
  // of its way of facing, when that closes no curved fan: a face and the strips along its straight edges, which unfold
  // together exactly. -> { n, cid (cluster -> index), cl (index -> cluster), fnd (index -> its group), majorRoot (group ->
  // its major cluster) }, or null for a set of one cluster.
  function sheetGroups(faces, attach) {
    const cid = new Map(), cl = [];
    for (const p of faces) { const c = CL.id[p]; if (!cid.has(c)) { cid.set(c, cl.length); cl.push(c); } }
    const n = cl.length; if (n < 2) return null;
    const up = Int32Array.from({ length: n }, (_, i) => i), fnd = i => { while (up[i] !== i) { up[i] = up[up[i]]; i = up[i]; } return i; };
    const isMajor = i => attach && CL.major[cl[i]] === 1;
    // the points where the surface curves, inside the set, and the groups round each
    const curvedOf = Array.from({ length: n }, () => new Set()), count = new Map(), fan = new Map();
    for (const p of faces) for (let v = st[p]; v < st[p + 1]; v++) {
      const r = find(v); if (openAt[r] || Math.abs(TAU - angleSum[r]) < 1e-6) continue;
      const c = cid.get(CL.id[p]);
      let f = fan.get(r); if (!f) fan.set(r, (f = new Set()));
      if (!f.has(c)) { f.add(c); curvedOf[c].add(r); }
    }
    for (const [r, f] of fan) count.set(r, f.size);
    const shared = new Map(), turn = new Map();
    for (const p of faces) for (let v = st[p]; v < st[p + 1]; v++) {
      const k = E.edgeOf[v]; if (k < 0 || !internal(k, v)) continue;
      const w = E.primOf[other(k, v)]; if (CL.id[w] === CL.id[p] || w < p) continue;
      const a = cid.get(CL.id[p]), b = cid.get(CL.id[w]), key = Math.min(a, b) * n + Math.max(a, b), l = dist(P, vp[v], vp[E.next[v]]);
      shared.set(key, (shared.get(key) ?? 0) + l); turn.set(key, Math.max(turn.get(key) ?? 0, ang.angle[k]));
    }
    // a merge of two groups, unless it closes a curved fan
    const merge = (x, y) => {
      let a = fnd(x), b = fnd(y); if (a === b) return false;
      if (curvedOf[a].size > curvedOf[b].size) { const t = a; a = b; b = t; }
      for (const r of curvedOf[a]) if (curvedOf[b].has(r) && count.get(r) - 1 <= 1) return false;
      for (const r of curvedOf[a]) { if (curvedOf[b].has(r)) count.set(r, count.get(r) - 1); else curvedOf[b].add(r); }
      curvedOf[a] = curvedOf[b]; up[a] = b;
      return true;
    };
    // neighbouring clusters that share a long side (each at least 35 % of its outline: the facets of a rolled or extruded
    // surface, a bevel's strips along a straight edge; not a strip against the face it rounds, nor a ring of small quads
    // against the wall it runs round, which would join the sheet tooth by tooth), or, between clusters much the same size, a
    // side at least 12 % of each outline (the small quads of a ring running round a curved edge: one developable band)
    const pairs = [], toMajor = [];
    for (const [key, l] of shared) {
      const a = Math.floor(key / n), b = key % n, pa = CL.perim[cl[a]], pb = CL.perim[cl[b]], ra = CL.area[cl[a]] / CL.area[cl[b]];
      if (isMajor(a) || isMajor(b)) { const [m, o] = isMajor(a) ? [a, b] : [b, a]; if (!isMajor(o) && l >= 0.35 * CL.perim[cl[o]]) toMajor.push([l, m, o]); continue; }
      if ((l >= 0.35 * pa && l >= 0.35 * pb) || (l >= 0.12 * pa && l >= 0.12 * pb && ra < 2.5 && ra > 0.4)) pairs.push([turn.get(key), a, b]);
    }
    pairs.sort((a, b) => a[0] - b[0]);
    for (const [, a, b] of pairs) merge(a, b);
    const majorRoot = new Map();
    if (attach) {
      const members = new Map();
      for (let i = 0; i < n; i++) { const r = fnd(i); let l = members.get(r); if (!l) members.set(r, (l = [])); l.push(i); }
      const majs = [...new Set(toMajor.map(t => t[1]))];
      for (let i = 0; i < n; i++) if (isMajor(i) && !majs.includes(i)) majs.push(i);
      majs.sort((a, b) => CL.area[cl[b]] - CL.area[cl[a]] || a - b);
      const owned = new Set(majs);
      for (const m of majs) {
        const nm = CL.normalOf(cl[m]);
        for (const [, , o] of toMajor.filter(t => t[1] === m).sort((a, b) => b[0] - a[0])) {
          const r = fnd(o); if (owned.has(r)) continue;
          const list = members.get(r) ?? [o];
          if (list.some(i => isMajor(i))) continue;
          if (!list.every(i => { const q = CL.normalOf(cl[i]); return q[0] * nm[0] + q[1] * nm[1] + q[2] * nm[2] > -1e-3; })) continue;
          if (merge(m, r)) owned.add(r);
        }
        majorRoot.set(fnd(m), cl[m]);
      }
    }
    return { n, cid, cl, fnd, majorRoot };
  }
  // Developable sheets of a set of faces (its curvature already summed at its roots): planar clusters merged across the
  // flattest edges first, unless a merge would close the fan round a point where the surface curves (that point would be
  // inside the sheet). A sheet with a fifth of the set's area or more (and more than one cluster) is taken out as a chart of
  // its own; the rest goes on in connected pieces. null when there is nothing to take.
  // Bands (a set's quads in a grid along an edge): each quad's two chains of quads, through opposite sides; a chain that ends
  // at both ends within 16 quads, while the other chain through the same quads runs on (closed, or at least twice as long),
  // is a cross-section; cross-sections side by side, the same length and in step, make a band. Each band is laid out in
  // the plane rung by rung (a rung: the points between two cross-sections), every rung a straight line as long as it is
  // across the surface, the next rung as far along as the rows between them are long (fitted, with a turn for rows that
  // differ in length as a bevel's do round a curve). Pieces as long as fits the square (and turning no more than about 60
  // degrees) are charts when they stretch no more than the curvature budget allows and fold nowhere; the rest goes on.
  // Returns null when nothing was taken, else the set's remaining faces in pieces.
  function takeBands(faces) {
    const quad = p => {
      if (stamp[p] !== mark || st[p + 1] - st[p] !== 4) return false;
      for (let v = st[p]; v < st[p + 1]; v++) if (collapsed[v] || vp[v] === vp[E.next[v]]) return false;
      return true;
    };
    // the quad across side k of p and the corner it shares that side from (-1: none)
    const across = (p, k) => { const v = st[p] + k, e = E.edgeOf[v]; if (e < 0 || !internal(e, v)) return -1; const w = other(e, v); return quad(E.primOf[w]) ? w : -1; };
    const isQ = new Map(); let nq = 0;
    for (const p of faces) if (quad(p)) isQ.set(p, nq++);
    if (nq < 4) return null;
    // chains: id per (quad, pair of sides); members in order, each with the side it is left by toward the next
    const chainOf = new Int32Array(nq * 2).fill(-1), chains = [];
    for (const [p0, i0] of isQ) for (let d = 0; d < 2; d++) {
      if (chainOf[i0 * 2 + d] >= 0) continue;
      const id = chains.length, walk = (p, out) => {
        const seq = [];
        for (let guard = 0; guard < nq + 1; guard++) {
          const w = across(p, out); if (w < 0) return { seq, closed: false };
          const q = E.primOf[w], sin = w - st[q];
          if (q === p0) return { seq, closed: true };
          seq.push({ p: q, d: sin & 1, in: sin, out: (sin + 2) & 3 }); p = q; out = (sin + 2) & 3;
        }
        return { seq, closed: false };
      };
      const fw = walk(p0, d), bw = fw.closed ? { seq: [], closed: true } : walk(p0, d + 2);
      const members = [...bw.seq.reverse().map(x => ({ p: x.p, d: x.d, in: x.out, out: x.in })), { p: p0, d, in: d + 2, out: d }, ...fw.seq];
      let dup = false;
      for (const m of members) { const k = isQ.get(m.p) * 2 + m.d; if (chainOf[k] >= 0) dup = true; chainOf[k] = id; }
      chains.push({ members, closed: fw.closed || dup });
    }
    // which way each quad is crossed: the pair of opposite sides where the surface turns more (a bevel's creases run along
    // it, so crossing it turns 20 to 45 degrees a quad; along it, round a smooth edge, a few); a side on the set's edge counts
    // as a sharp turn (the band ends there); -1 where the two pairs turn alike
    const turnAt = (p, k) => { const v = st[p] + k, e = E.edgeOf[v]; return e < 0 || !internal(e, v) ? 90 : ang.angle[e]; };
    const crossPair = new Int8Array(nq).fill(-1);
    for (const [p, i] of isQ) {
      const t0 = (turnAt(p, 0) + turnAt(p, 2)) / 2, t1 = (turnAt(p, 1) + turnAt(p, 3)) / 2;
      if (Math.abs(t0 - t1) > 5) crossPair[i] = t0 > t1 ? 0 : 1;
    }
    // cross-sections: open, short chains through the quads the way they are crossed (none the other way)
    const MAXX = 16, cross = new Uint8Array(chains.length);
    for (let c = 0; c < chains.length; c++) {
      const ch = chains[c], n = ch.members.length;
      if (ch.closed || n > MAXX) continue;
      let agree = 0, against = 0;
      for (const m of ch.members) { const cp = crossPair[isQ.get(m.p)]; if (cp === m.d) agree++; else if (cp >= 0) against++; }
      if (agree > 0 && !against) cross[c] = 1;
    }
    // bands: from each cross-section not yet used, step both ways to the cross-section beside it, in step
    const usedX = new Uint8Array(chains.length), taken = new Set(), out = [];
    const sideTo = (m, toChain) => {                                     // the along side of member m leading to chain toChain
      for (const k of [(m.d + 1) & 3, (m.d + 3) & 3]) { const w = across(m.p, k); if (w >= 0) { const q = E.primOf[w], i = isQ.get(q); if (i !== undefined && (chainOf[i * 2] === toChain || chainOf[i * 2 + 1] === toChain)) return { k, w }; } }
      return null;
    };
    const step = (c, k0) => {                                             // the cross-section beside c through side k0 of its first quad
      const m0 = chains[c].members[0], w = across(m0.p, k0); if (w < 0) return null;
      const q = E.primOf[w], i = isQ.get(q); if (i === undefined) return null;
      const c2 = chainOf[i * 2 + ((w - st[q]) & 1 ^ 1)];
      if (c2 < 0 || !cross[c2] || usedX[c2] || chains[c2].members.length !== chains[c].members.length) return null;
      // every member's neighbour that way is in c2, in step (the same order or reversed throughout)
      const A = chains[c].members, B = chains[c2].members, pos = new Map(B.map((m, j) => [m.p, j]));
      let dir = 0;
      const sides = [];
      for (let j = 0; j < A.length; j++) {
        const sd = sideTo(A[j], c2); if (!sd) return null;
        const jj = pos.get(E.primOf[sd.w]); if (jj === undefined) return null;
        const dj = jj === j ? 1 : jj === A.length - 1 - j ? -1 : 0;
        if (!dj || (dir && dj !== dir && A.length > 1)) return null;
        dir = dir || dj; sides.push(sd.k);
      }
      return { c2, sides, reversed: dir < 0 && A.length > 1 };
    };
    for (let c0 = 0; c0 < chains.length; c0++) {
      if (!cross[c0] || usedX[c0]) continue;
      usedX[c0] = 1;
      // the band's cross-sections in order: grow forward from c0 through one along side of its first quad, then backward
      const m0 = chains[c0].members[0], ks = [(m0.d + 1) & 3, (m0.d + 3) & 3];
      const grow = (k) => {
        const seq = []; let c = c0, kk = k;
        for (;;) {
          const r = step(c, kk); if (!r) break;
          // orient the next chain like this one: its members in the same order
          if (r.reversed) { chains[r.c2].members.reverse(); for (const m of chains[r.c2].members) { const t = m.in; m.in = m.out; m.out = t; } }
          usedX[r.c2] = 1; seq.push({ c: r.c2, sides: r.sides });
          // onward: the first member's side away from the chain we came from
          const nm = chains[r.c2].members[0], back = across(nm.p, (nm.d + 1) & 3), backQ = back >= 0 ? E.primOf[back] : -1;
          kk = backQ >= 0 && isQ.has(backQ) && (chainOf[isQ.get(backQ) * 2] === c || chainOf[isQ.get(backQ) * 2 + 1] === c) ? (nm.d + 3) & 3 : (nm.d + 1) & 3;
          c = r.c2;
        }
        return seq;
      };
      const fwd = grow(ks[0]), bwd = grow(ks[1]);
      // the cross-sections from one end to the other, and the sides between them (as point chains: the rungs)
      const xs = [...bwd.map(x => x.c).reverse(), c0, ...fwd.map(x => x.c)];
      if (xs.length < 3) continue;
      const rungs = [];
      // a rung: the points along the shared sides of two cross-sections, from the members' start end to their end
      const rungOf = (c, kSides) => {
        const M = chains[c].members, pts = [];
        for (let j = 0; j < M.length; j++) {
          const v = st[M[j].p] + kSides[j], a = vp[v], b = vp[E.next[v]];
          // the side's end nearer the chain's start: the one it shares with the member's side toward the previous member
          const prevSide = st[M[j].p] + M[j].in, pa = vp[prevSide], pb = vp[E.next[prevSide]];
          const first = a === pa || a === pb ? a : b, second = first === a ? b : a;
          if (j === 0) pts.push(first); pts.push(second);
        }
        return pts;
      };
      // sides of each cross-section toward the next one (and, for the first, toward nothing: its outer rung)
      const sidesToward = (i, toward) => {                               // members' sides of xs[i] toward xs[toward] (or away)
        const M = chains[xs[i]].members;
        if (toward >= 0 && toward < xs.length) return M.map(m => sideTo(m, xs[toward])?.k);
        const nb = xs[i + (toward < 0 ? 1 : -1)];
        return M.map(m => { const t = sideTo(m, nb); return t ? (t.k + 2) & 3 : undefined; });
      };
      let okBand = true;
      for (let i = 0; i <= xs.length; i++) {
        const ks2 = i < xs.length ? sidesToward(i, i - 1) : sidesToward(xs.length - 1, xs.length);
        if (ks2.some(k => k === undefined)) { okBand = false; break; }
        rungs.push(rungOf(xs[Math.min(i, xs.length - 1)], ks2));
      }
      if (!okBand) continue;
      // lay it out in pieces
      for (const piece of layBand(xs, rungs)) {
        if (piece.ok) { for (const p of piece.faces) taken.add(p); }
      }
    }
    if (!taken.size) return null;
    const rest = Array.from(faces).filter(p => !taken.has(p));
    for (const piece of components(rest)) out.push({ faces: piece, stage: 1, banded: true });
    return out;

    // the cross-sections xs and their rungs (xs.length + 1 point chains) laid out and accepted piece by piece; a piece that
    // stretches too much (rows of a bevel shorter round a tight curve than the wall between them) is split across, at the
    // sharpest crease between its rows, and its halves laid out again
    function layBand(xs, rungs) {
      const K = xs.length, n = chains[xs[0]].members.length;
      const d3 = (a, b) => Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2]);
      // (each rung oriented like the one before: its first point joined to the first point before it by a side of a quad)
      for (let k = 0; k < K; k++) {
        const p = chains[xs[k]].members[0].p, a = rungs[k][0], b = rungs[k + 1][0], c = rungs[k + 1][rungs[k + 1].length - 1];
        let joined = false, joinedEnd = false;
        for (let v = st[p]; v < st[p + 1]; v++) { const x = vp[v], y = vp[E.next[v]]; if ((x === a && y === b) || (x === b && y === a)) joined = true; if ((x === a && y === c) || (x === c && y === a)) joinedEnd = true; }
        if (!joined && joinedEnd) rungs[k + 1].reverse();
      }
      const Lmax = 0.6 * Math.sqrt(surfaceArea), TURN = Math.PI / 2, pieces = [];
      // the crease at each rail (between members j - 1 and j): its mean turn along the band
      const crease = new Float64Array(n + 1);
      for (let k = 0; k < K; k++) { const M = chains[xs[k]].members; for (let j = 1; j < n; j++) { const v = st[M[j].p] + M[j].in, e = E.edgeOf[v]; if (e >= 0) crease[j] += ang.angle[e]; } }
      const run = (ka, kb, i0, i1) => {
        let k0 = ka;
        while (k0 < kb) {
          let len = 0, turn = 0, k1 = k0;
          const steps = [], width = rungWidth(k0, i0, i1);
          while (k1 < kb) {
            const st2 = fit(k1, i0, i1);
            // (an arc fills less of its rectangle the longer and more turned it is: turn times length kept under about five
            // widths, so it fills at least about 60 %)
            if (k1 > k0 && (len + st2.ds > Lmax || Math.abs(turn + st2.dth) > TURN || Math.abs(turn + st2.dth) * (len + st2.ds) > 5.3 * width)) break;
            steps.push(st2); len += st2.ds; turn += st2.dth; k1++;
          }
          const r = lay(k0, k1, i0, i1, steps);
          if (r.ok || i1 - i0 < 2) pieces.push(r);
          else {
            // split where the rows' lengths fall into two groups most alike within (a bevel's rows apart from the wall)
            const len = []; for (let j = i0; j < i1; j++) { let L = 0; for (let k = k0; k < k1; k++) L += d3(rungs[k][j], rungs[k + 1][j]) + d3(rungs[k][j + 1], rungs[k + 1][j + 1]); len.push(L); }
            let sj = i0 + 1, best = Infinity;
            for (let j = i0 + 1; j < i1; j++) {
              const sse = g => { const m = g.reduce((a, x) => a + x, 0) / g.length; return g.reduce((a, x) => a + (x - m) ** 2, 0); };
              const e = sse(len.slice(0, j - i0)) + sse(len.slice(j - i0)) - 1e-9 * crease[j];
              if (e < best) { best = e; sj = j; }
            }
            run(k0, k1, i0, sj); run(k0, k1, sj, i1);
          }
          k0 = k1;
        }
      };
      run(0, K, 0, n);
      return pieces;

      function rungWidth(k, i0, i1) { let w = 0; for (let i = i0 + 1; i <= i1; i++) w += d3(rungs[k][i - 1], rungs[k][i]); return w; }
      // rows' lengths between rungs k and k + 1 (points i0..i1) against their place across: l = ds - w dtheta
      function fit(k, i0, i1) {
        const a = rungs[k], b = rungs[k + 1], wa = across(a), wb = across(b);
        let sw = 0, sl = 0, sww = 0, swl = 0; const m = i1 - i0 + 1;
        for (let i = i0; i <= i1; i++) { const w = (wa[i - i0] + wb[i - i0]) / 2, l = d3(a[i], b[i]); sw += w; sl += l; sww += w * w; swl += w * l; }
        const vw = sww - sw * sw / m, dth = vw > 1e-30 ? -(swl - sw * sl / m) / vw : 0;
        return { ds: (sl + dth * sw) / m, dth };
        function across(r) { const v = [0]; for (let i = i0 + 1; i <= i1; i++) v.push(v[v.length - 1] + d3(r[i - 1], r[i])); const c = v[v.length - 1] / 2; return v.map(x => x - c); }
      }

      function lay(ka, kb, i0, i1, steps) {
        const acrossAt = r => { const v = [0]; for (let i = i0 + 1; i <= i1; i++) v.push(v[v.length - 1] + d3(r[i - 1], r[i])); const c = v[v.length - 1] / 2; return v.map(x => x - c); };
        // rung positions in the plane
        const X = [], Y = [];
        let th = 0, ox = 0, oy = 0;
        for (let k = ka; k <= kb; k++) {
          if (k > ka) { const s0 = steps[k - ka - 1], tm = th + s0.dth / 2; ox += s0.ds * Math.cos(tm); oy += s0.ds * Math.sin(tm); th += s0.dth; }
          const w = acrossAt(rungs[k]);
          X.push(w.map(x => ox - x * Math.sin(th))); Y.push(w.map(x => oy + x * Math.cos(th)));
        }
        // the faces of the piece and their corners' places: member j of cross-section k spans rungs k and k + 1, points j, j + 1
        const facesP = [], place = new Map();
        for (let k = ka; k < kb; k++) {
          const M = chains[xs[k]].members;
          for (let j = i0; j < i1; j++) {
            const p = M[j].p, kk = k - ka, jj = j - i0; facesP.push(p);
            const pos = new Map([[rungs[k][j], [X[kk][jj], Y[kk][jj]]], [rungs[k][j + 1], [X[kk][jj + 1], Y[kk][jj + 1]]], [rungs[k + 1][j], [X[kk + 1][jj], Y[kk + 1][jj]]], [rungs[k + 1][j + 1], [X[kk + 1][jj + 1], Y[kk + 1][jj + 1]]]]);
            for (let v = st[p]; v < st[p + 1]; v++) { const q = pos.get(vp[v]); if (!q) return { ok: false, faces: [] }; place.set(v, q); }
          }
        }
        // its own corners joined only within it: cut along its end rungs (and wherever the band meets itself)
        mark++;
        for (const p of facesP) stamp[p] = mark;
        const cuts = [];
        for (const p of facesP) for (let v = st[p]; v < st[p + 1]; v++) {
          const e = E.edgeOf[v]; if (e < 0 || !internal(e, v)) continue;
          const w = other(e, v); if (E.primOf[w] === p) continue;
          const q1 = place.get(v), q2 = place.get(E.next[w]);
          if (!q2 || Math.hypot(q1[0] - q2[0], q1[1] - q2[1]) > 1e-9 * (Lmax + 1)) { if (!xcut[e]) { xcut[e] = 1; cuts.push(e); } }
        }
        joinCorners(facesP);
        const flat = chartFrom(facesP, place);
        const restore = () => { for (const e of cuts) xcut[e] = 0; };
        if (!flat) { restore(); return { ok: false, faces: facesP }; }
        // within the budget's stretch, nothing turned over, the outline not crossing itself
        const r = [];
        for (let t = 0; t < flat.T.length / 3; t++) {
          if (!(flat.A3[t] > 0) || flat.thin[t]) continue;
          const i = flat.T[t * 3], j = flat.T[t * 3 + 1], k = flat.T[t * 3 + 2];
          r.push(((flat.u[j] - flat.u[i]) * (flat.v[k] - flat.v[i]) - (flat.v[j] - flat.v[i]) * (flat.u[k] - flat.u[i])) / 2 / flat.A3[t]);
        }
        r.sort((a, b) => a - b);
        const q = f => r[Math.floor(f * (r.length - 1))];
        if (!r.length || !(q(0) > 0) || q(0.99) / q(0.01) > maxStretch || outlineCrosses(flat.T, flat.u.length, flat.u, flat.v, flat.border)) {
          // laid out by the conformal map instead (it spreads the stretch over the piece), before cutting it across
          if (tryWhole(facesP)) { const c = charts[charts.length - 1]; c.band = true; c.cuts = [...c.cuts, ...cuts]; bands++; return { ok: true, faces: facesP }; }
          restore(); return { ok: false, faces: facesP };
        }
        accept(facesP, flat, cuts, 'band');
        charts[charts.length - 1].band = true;
        bands++;
        return { ok: true, faces: facesP };
      }
    }
  }
  // A chart from given places of its corners (a band's layout): its points by root, triangles, outline and true scale.
  function chartFrom(faces, place) {
    const local = new Map(), U = [], V = [];
    for (const p of faces) for (let v = st[p]; v < st[p + 1]; v++) {
      const r = find(v), q = place.get(v);
      if (!local.has(r)) { local.set(r, U.length); U.push(q[0]); V.push(q[1]); }
      else { const i = local.get(r); if (Math.abs(U[i] - q[0]) + Math.abs(V[i] - q[1]) > 1e-9 * (Math.abs(q[0]) + Math.abs(q[1]) + 1e-6)) return null; }
    }
    const T = [], A3 = [];
    for (const p of faces) for (let t = ptStart[p]; t < ptStart[p + 1]; t++) {
      const a = local.get(find(tri[t * 3])), b = local.get(find(tri[t * 3 + 1])), c = local.get(find(tri[t * 3 + 2]));
      if (a === b || b === c || a === c) continue;
      T.push(a, b, c); A3.push(triArea[t]);
    }
    const n = U.length, u = Float64Array.from(U), v = Float64Array.from(V), m = T.length / 3, thin = new Uint8Array(m);
    let a3 = 0, a2 = 0;
    for (let t = 0; t < m; t++) { const i = T[t * 3], j = T[t * 3 + 1], k = T[t * 3 + 2]; a2 += ((u[j] - u[i]) * (v[k] - v[i]) - (v[j] - v[i]) * (u[k] - u[i])) / 2; }
    if (a2 < 0) for (let i = 0; i < n; i++) v[i] = -v[i];               // (laid out the other way round: its mirror)
    a2 = 0;
    for (let t = 0; t < m; t++) {
      const i = T[t * 3], j = T[t * 3 + 1], k = T[t * 3 + 2];
      a3 += A3[t]; a2 += ((u[j] - u[i]) * (v[k] - v[i]) - (v[j] - v[i]) * (u[k] - u[i])) / 2;
      const l = Math.max(Math.hypot(u[j] - u[i], v[j] - v[i]), Math.hypot(u[k] - u[i], v[k] - v[i]), Math.hypot(u[k] - u[j], v[k] - v[j]));
      if (A3[t] < 1e-6 * l * l) thin[t] = 1;
    }
    if (!(a2 > 0)) return null;
    // (nothing turned over, thin or not, past rounding)
    for (let t = 0; t < m; t++) { const i = T[t * 3], j = T[t * 3 + 1], k = T[t * 3 + 2]; if (((u[j] - u[i]) * (v[k] - v[i]) - (v[j] - v[i]) * (u[k] - u[i])) / 2 < -1e-3 * a2 / m) return null; }
    const sc = Math.sqrt(a3 / a2); for (let i = 0; i < n; i++) { u[i] *= sc; v[i] *= sc; }
    return { ok: true, local, T: Int32Array.from(T), A3, thin, border: borderSegments(T), u, v, area: a3, iters: 0, folded: false };
  }
  function takeSheets(faces) {
    const G = sheetGroups(faces, false); if (!G) return null;
    const { n, fnd, cid } = G;
    const area = new Float64Array(n), size = new Int32Array(n);
    let total = 0;
    for (const p of faces) { const s0 = fnd(cid.get(CL.id[p])); area[s0] += E.area[p]; total += E.area[p]; }
    for (let i = 0; i < n; i++) size[fnd(i)]++;
    const big = new Set();
    for (let i = 0; i < n; i++) if (fnd(i) === i && size[i] > 1 && area[i] >= 0.2 * total) big.add(i);
    if (!big.size || (big.size === 1 && area[[...big][0]] > total * (1 - 1e-9))) return null;
    const bySheet = new Map(), rest = [];
    for (const p of faces) { const s0 = fnd(cid.get(CL.id[p])); if (big.has(s0)) { let l = bySheet.get(s0); if (!l) bySheet.set(s0, (l = [])); l.push(p); } else rest.push(p); }
    const out = [];
    for (const l of bySheet.values()) for (const piece of components(l)) out.push({ faces: piece, stage: 1, sheeted: true });
    if (rest.length) for (const piece of components(rest)) out.push({ faces: piece, stage: 1, sheeted: true });
    return out;
  }
  // a long chart cut across its length, between clusters, near its middle by area; each side in connected pieces
  function cutAcross(c, r) {
    const byCluster = new Map();
    for (const p of c.faces) {
      let x = 0, m = 0;
      for (let v = st[p]; v < st[p + 1]; v++) { const q = c.local.get(root[v]); x += c.u[q] * r.cs + c.v[q] * r.sn; m++; }
      const key = CL.id[p] >= 0 ? CL.id[p] : -1 - p, e = byCluster.get(key) ?? { x: 0, a: 0, faces: [] };
      e.x += (x / m) * E.area[p]; e.a += E.area[p]; e.faces.push(p); byCluster.set(key, e);
    }
    if (byCluster.size < 2) return null;
    const groups = [...byCluster.values()].map(e => ({ x: e.x / (e.a || 1), a: e.a, faces: e.faces })).sort((a, b) => a.x - b.x);
    let tot = 0; for (const e of groups) tot += e.a;
    // the split nearest the middle by area, with something on each side
    let acc = 0, k = 0, bestGap = Infinity;
    for (let i = 0; i < groups.length - 1; i++) { acc += groups[i].a; const gap = Math.abs(acc - tot / 2); if (gap < bestGap) { bestGap = gap; k = i; } }
    const sides = [groups.slice(0, k + 1).flatMap(e => e.faces), groups.slice(k + 1).flatMap(e => e.faces)];
    if (!sides[1].length) return null;
    const out = [];
    for (const half of sides) out.push(...components(half));
    return out;
  }

  // ---------------------------------------------------------------- planar clusters
  // Faces joined across edges that are not seams, lying in one plane (every point within a hair of the seed face's plane: a
  // hundred-thousandth of the mesh's size, or the float precision of its coordinates: what a bevel leaves of a flat face) and
  // facing its way; the biggest faces seed
  // them, so the slivers a boolean leaves join the face they came from. Per cluster: area, outline length, Euler
  // characteristic (1 for a disk, 1 - h with h holes) and whether it is major: a flat face that has holes, or is wide (twice
  // its area over its outline's length) compared with the bends round it (each neighbour's width over the angle it turns:
  // a bevel's radius, a faceted cylinder's own radius). A box face next to its bevel is major; a facet of a cylinder, a
  // bevel's strip or a facet of a sphere is not.
  function planarClusters() {
    const npt = g.pointCount;
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity, mag = 0;
    for (let i = 0; i < npt * 3; i += 3) { const x = P[i], y = P[i + 1], z = P[i + 2]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z; mag = Math.max(mag, Math.abs(x), Math.abs(y), Math.abs(z)); }
    const tol = Math.max(1e-5 * Math.hypot(x1 - x0, y1 - y0, z1 - z0), 6e-7 * mag, 1e-15);
    const id = new Int32Array(np).fill(-1), N = E.normal;
    const order = [];
    for (let p = 0; p < np; p++) if (face[p]) order.push(p);
    order.sort((a, b) => E.area[b] - E.area[a] || a - b);
    const start = [0], list = [], nrm = [];
    let count = 0;
    for (const s of order) {
      if (id[s] >= 0) continue;
      const c = count++, nx = N[s * 3], ny = N[s * 3 + 1], nz = N[s * 3 + 2];
      let d0 = 0; for (let v = st[s]; v < st[s + 1]; v++) { const i = vp[v] * 3; d0 += nx * P[i] + ny * P[i + 1] + nz * P[i + 2]; } d0 /= st[s + 1] - st[s];
      id[s] = c; const from = list.length; list.push(s);
      for (let q = from; q < list.length; q++) {
        const p = list[q];
        for (let v = st[p]; v < st[p + 1]; v++) {
          const k = E.edgeOf[v]; if (k < 0 || cut[k]) continue;
          const w = E.primOf[other(k, v)]; if (id[w] >= 0 || !face[w]) continue;
          if (N[w * 3] * nx + N[w * 3 + 1] * ny + N[w * 3 + 2] * nz < 0.5) continue;
          let ok = true;
          for (let u = st[w]; u < st[w + 1]; u++) { const i = vp[u] * 3; if (Math.abs(nx * P[i] + ny * P[i + 1] + nz * P[i + 2] - d0) > tol) { ok = false; break; } }
          if (ok) { id[w] = c; list.push(w); }
        }
      }
      start.push(list.length); nrm.push(nx, ny, nz);
    }
    const area = new Float64Array(count), perim = new Float64Array(count), chi = new Int32Array(count), width = new Float64Array(count);
    const ptStamp = new Int32Array(npt), edStamp = new Int32Array(E.count);
    for (let c = 0; c < count; c++) {
      let V = 0, Ed = 0;
      for (let q = start[c]; q < start[c + 1]; q++) {
        const p = list[q]; area[c] += E.area[p];
        for (let v = st[p]; v < st[p + 1]; v++) {
          if (ptStamp[vp[v]] !== c + 1) { ptStamp[vp[v]] = c + 1; V++; }
          const k = E.edgeOf[v];
          if (k >= 0 && edStamp[k] !== c + 1) { edStamp[k] = c + 1; Ed++; }
          const w = k >= 0 && E.heStart[k + 1] - E.heStart[k] === 2 ? E.primOf[other(k, v)] : -1;
          if (w < 0 || id[w] !== c) perim[c] += dist(P, vp[v], vp[E.next[v]]);
        }
      }
      chi[c] = V - Ed + (start[c + 1] - start[c]);
      width[c] = perim[c] > 0 ? 2 * area[c] / perim[c] : Infinity;
    }
    const major = new Uint8Array(count);
    for (let c = 0; c < count; c++) {
      let bend = 0, len = 0;
      for (let q = start[c]; q < start[c + 1]; q++) {
        const p = list[q];
        for (let v = st[p]; v < st[p + 1]; v++) {
          const k = E.edgeOf[v]; if (k < 0 || cut[k] || E.heStart[k + 1] - E.heStart[k] !== 2) continue;
          const w = E.primOf[other(k, v)], cw = id[w]; if (cw === c || cw < 0) continue;
          const th = ang.angle[k] * Math.PI / 180; if (!(th > 1e-6)) continue;
          const l = dist(P, vp[v], vp[E.next[v]]); len += l; bend += l * Math.min(width[cw], 1e30) / th;
        }
      }
      if (chi[c] < 1 || (len > 0 && width[c] >= 2 * bend / len)) major[c] = 1;
    }
    return { id, start: Int32Array.from(start), list: Int32Array.from(list), area, perim, chi, width, major, count, normalOf: c => [nrm[c * 3], nrm[c * 3 + 1], nrm[c * 3 + 2]] };
  }

  // ---------------------------------------------------------------- 2. split a chart in two by the way its faces point
  // atomic: whole planar clusters go to one side or the other (no seam through a flat face)
  function bisect(faces, atomic = false, bySpace = false) {
    const N = E.normal, Ar = E.area, C = E.centre;
    if (atomic && isSingle(faces)) atomic = false;
    let ax = 0, ay = 0, az = 0; for (const p of faces) { ax += N[p * 3] * Ar[p]; ay += N[p * 3 + 1] * Ar[p]; az += N[p * 3 + 2] * Ar[p]; }
    const dotN = (p, x, y, z) => N[p * 3] * x + N[p * 3 + 1] * y + N[p * 3 + 2] * z;
    let s1 = faces[0], best = Infinity;
    for (const p of faces) { const d = dotN(p, ax, ay, az); if (d < best) { best = d; s1 = p; } }
    let s2 = s1; best = Infinity;
    for (const p of faces) { const d = dotN(p, N[s1 * 3], N[s1 * 3 + 1], N[s1 * 3 + 2]); if (d < best) { best = d; s2 = p; } }
    // nearly flat (it folded in the plane, or is curved too little to tell): seeds far apart in space instead
    let spatial = bySpace || best > 0.999;
    if (spatial) {
      const far = (from) => { let b = -1, q = from; for (const p of faces) { const d = (C[p * 3] - C[from * 3]) ** 2 + (C[p * 3 + 1] - C[from * 3 + 1]) ** 2 + (C[p * 3 + 2] - C[from * 3 + 2]) ** 2; if (d > b) { b = d; q = p; } } return q; };
      s1 = far(faces[0]); s2 = far(s1);
    }
    if (atomic && CL.id[s1] === CL.id[s2]) {
      // the other seed in another cluster: the most different way of facing (or the farthest) outside the first's
      best = Infinity; let s3 = -1;
      for (const p of faces) {
        if (CL.id[p] === CL.id[s1]) continue;
        const d = spatial ? -((C[p * 3] - C[s1 * 3]) ** 2 + (C[p * 3 + 1] - C[s1 * 3 + 1]) ** 2 + (C[p * 3 + 2] - C[s1 * 3 + 2]) ** 2) : dotN(p, N[s1 * 3], N[s1 * 3 + 1], N[s1 * 3 + 2]);
        if (d < best) { best = d; s3 = p; }
      }
      if (s3 >= 0) s2 = s3;
    }
    if (s1 === s2) { const h = faces.length >> 1; return [faces.slice(0, h), faces.slice(h)]; }
    let seeds = [s1, s2];
    // a face taken takes its whole cluster with it
    const take = (p, j, heap) => {
      const c = atomic ? CL.id[p] : -1;
      if (c < 0) { side[p] = j; return [p]; }
      const out = [];
      for (let q = CL.start[c]; q < CL.start[c + 1]; q++) { const f = CL.list[q]; if (stamp[f] === mark && side[f] < 0) { side[f] = j; out.push(f); } }
      void heap; return out;
    };
    for (let it = 0; it < 3; it++) {
      for (const p of faces) side[p] = -1;
      const dir = seeds.map(s => [N[s * 3], N[s * 3 + 1], N[s * 3 + 2]]), cen = seeds.map(s => [C[s * 3], C[s * 3 + 1], C[s * 3 + 2]]);
      let span = 0; for (const p of faces) span = Math.max(span, (C[p * 3] - cen[0][0]) ** 2 + (C[p * 3 + 1] - cen[0][1]) ** 2 + (C[p * 3 + 2] - cen[0][2]) ** 2);
      span = span || 1;
      const cost = (p, j) => spatial
        ? ((C[p * 3] - cen[j][0]) ** 2 + (C[p * 3 + 1] - cen[j][1]) ** 2 + (C[p * 3 + 2] - cen[j][2]) ** 2) / span
        : 1 - dotN(p, dir[j][0], dir[j][1], dir[j][2]) + 1e-3 * ((C[p * 3] - cen[j][0]) ** 2 + (C[p * 3 + 1] - cen[j][1]) ** 2 + (C[p * 3 + 2] - cen[j][2]) ** 2) / span;
      const heap = new Heap();
      for (let j = 0; j < 2; j++) heap.push(0, seeds[j] * 2 + j);
      while (heap.size) {
        const it2 = heap.pop(), p0 = Math.floor(it2 / 2), j = it2 & 1;
        if (side[p0] >= 0) continue;
        for (const p of take(p0, j, heap)) for (let v = st[p]; v < st[p + 1]; v++) {
          const k = E.edgeOf[v]; if (k < 0 || !internal(k, v)) continue;
          const w = E.primOf[other(k, v)]; if (side[w] < 0) heap.push(cost(w, j), w * 2 + j);
        }
      }
      // re-seed each half at its most typical face
      const next = [];
      for (let j = 0; j < 2; j++) {
        let nx = 0, ny = 0, nz = 0, cx = 0, cy = 0, cz = 0, a = 0;
        for (const p of faces) if (side[p] === j) { nx += N[p * 3] * Ar[p]; ny += N[p * 3 + 1] * Ar[p]; nz += N[p * 3 + 2] * Ar[p]; cx += C[p * 3] * Ar[p]; cy += C[p * 3 + 1] * Ar[p]; cz += C[p * 3 + 2] * Ar[p]; a += Ar[p]; }
        if (!a) { next.push(seeds[j]); continue; }
        cx /= a; cy /= a; cz /= a;
        let b = -Infinity, q = seeds[j];
        for (const p of faces) if (side[p] === j) { const sc = spatial ? -((C[p * 3] - cx) ** 2 + (C[p * 3 + 1] - cy) ** 2 + (C[p * 3 + 2] - cz) ** 2) : dotN(p, nx, ny, nz) - 1e-6 * ((C[p * 3] - cx) ** 2 + (C[p * 3 + 1] - cy) ** 2 + (C[p * 3 + 2] - cz) ** 2); if (sc > b) { b = sc; q = p; } }
        next.push(q);
      }
      if (next[0] === seeds[0] && next[1] === seeds[1]) break;
      seeds = next;
    }
    // straighter borders: a face whose neighbours are mostly on the other side goes over (a few passes), then each half keeps
    // only what joins its seed (stray bits go to the other half)
    const nbOf = (p, f) => { for (let v = st[p]; v < st[p + 1]; v++) { const k = E.edgeOf[v]; if (k >= 0 && internal(k, v)) f(E.primOf[other(k, v)]); } };
    for (let pass = 0; pass < (atomic ? 0 : 4); pass++) {
      let moved = 0;
      for (const p of faces) {
        if (side[p] < 0 || p === seeds[0] || p === seeds[1]) continue;
        let same = 0, diff = 0; nbOf(p, w => { if (side[w] === side[p]) same++; else if (side[w] >= 0) diff++; });
        if (diff > same && diff >= 2) { side[p] ^= 1; moved++; }
      }
      if (!moved) break;
    }
    for (let j = 0; j < 2; j++) {
      const reach = [seeds[j]], seen = new Set(reach);
      for (let q = 0; q < reach.length; q++) nbOf(reach[q], w => { if (side[w] === j && !seen.has(w)) { seen.add(w); reach.push(w); } });
      for (const p of faces) if (side[p] === j && !seen.has(p)) side[p] = j ^ 1;
    }
    const halves = [[], []], left = [];
    for (const p of faces) { const j = side[p]; if (j < 0) left.push(p); else halves[j].push(p); }
    // faces the growth could not reach (cut off by the chart's own topology cuts) go with the first half
    for (const p of left) halves[0].push(p);
    if (!halves[0].length || !halves[1].length) { const h = faces.length >> 1; return [faces.slice(0, h), faces.slice(h)]; }
    return halves.map(h => Int32Array.from(h));
  }

  // ---------------------------------------------------------------- 3. cut a chart into a disk; returns the edges cut
  function makeDisk(faces) {
    // vertices (roots), internal edges, boundary sides
    const roots = new Set(); let inner = 0, sides = 0;
    const outEnd = new Map();   // boundary: root -> the root its boundary side runs to
    for (const p of faces) for (let v = st[p]; v < st[p + 1]; v++) {
      roots.add(find(v));
      const k = E.edgeOf[v];
      if (k >= 0 && internal(k, v)) { if (other(k, v) > v) inner++; }
      else { sides++; outEnd.set(find(v), find(E.next[v])); }
    }
    let loops = 0; const seen = new Set();
    for (const r of outEnd.keys()) {
      if (seen.has(r)) continue;
      loops++; let q = r, guard = 0;
      while (!seen.has(q) && guard++ < 1e7) { seen.add(q); q = outEnd.get(q); if (q === undefined) break; }
    }
    const chi = roots.size - (inner + sides) + faces.length;
    if (chi === 1 && loops === 1) return [];
    // a spanning tree of the faces crossing the flattest edges first (Prim's); the edges it does not cross may be cut
    const inTree = new Set(), crossed = new Uint8Array(0), heap = new Heap(), treeEdge = new Set();
    void crossed;
    heap.push(0, -1 - faces[0]);
    const pending = new Map();
    while (heap.size) {
      const item = heap.pop();
      let p;
      if (item < 0) p = -1 - item;
      else { const k = item >> 1; const v = pending.get(k); p = E.primOf[other(k, v)]; if (inTree.has(p)) continue; treeEdge.add(k); }
      if (inTree.has(p)) continue;
      inTree.add(p);
      for (let v = st[p]; v < st[p + 1]; v++) {
        const k = E.edgeOf[v]; if (k < 0 || !internal(k, v)) continue;
        if (inTree.has(E.primOf[other(k, v)])) continue;
        pending.set(k, v); heap.push(ang.angle[k] * (1 + 1e-9 * k), k * 2);
      }
    }
    // the cut graph: edges the tree did not cross, plus the boundary; prune dangling branches
    const cand = [], adj = new Map(), deg = new Map();
    const addAdj = (r, e) => { let l = adj.get(r); if (!l) adj.set(r, (l = [])); l.push(e); deg.set(r, (deg.get(r) ?? 0) + 1); };
    for (const p of faces) for (let v = st[p]; v < st[p + 1]; v++) {
      const k = E.edgeOf[v];
      if (k >= 0 && internal(k, v)) {
        if (other(k, v) < v || treeEdge.has(k)) continue;
        const id = cand.length; cand.push({ k, a: find(v), b: find(E.next[v]), alive: true });
        addAdj(cand[id].a, id); addAdj(cand[id].b, id);
      } else { addAdj(find(v), -1); addAdj(find(E.next[v]), -1); }
    }
    const stack = [];
    for (const [r, d] of deg) if (d === 1) stack.push(r);
    while (stack.length) {
      const r = stack.pop();
      if (deg.get(r) !== 1) continue;
      const e = adj.get(r).find(id => id >= 0 && cand[id].alive);
      if (e === undefined) continue;                                     // (its one edge is a border side: never pruned)
      cand[e].alive = false; deg.set(r, 0);
      const q = cand[e].a === r ? cand[e].b : cand[e].a;
      deg.set(q, deg.get(q) - 1);
      if (deg.get(q) === 1) stack.push(q);
    }
    let out = cand.filter(c => c.alive).map(c => c.k);
    if (!out.length && loops === 0) out = cutPath(faces);                 // a closed sphere: open it along a path
    for (const k of out) xcut[k] = 1;
    return out;
  }
  // the path between two far points of a closed chart (Dijkstra over its edges)
  function cutPath(faces) {
    const nb = new Map(), edgeBetween = new Map();
    for (const p of faces) for (let v = st[p]; v < st[p + 1]; v++) {
      const k = E.edgeOf[v]; if (k < 0 || !internal(k, v)) continue;
      const a = find(v), b = find(E.next[v]), w = dist(P, vp[v], vp[E.next[v]]);
      if (!nb.has(a)) nb.set(a, []); nb.get(a).push([b, w, k]);
    }
    const dij = from => {
      const d = new Map([[from, 0]]), via = new Map(), heap = new Heap(), keyOf = [], idx = new Map();
      const id = r => { let i = idx.get(r); if (i === undefined) { i = keyOf.length; keyOf.push(r); idx.set(r, i); } return i; };
      heap.push(0, id(from));
      let far = from;
      while (heap.size) {
        const r = keyOf[heap.pop()], dr = d.get(r);
        far = r;
        for (const [b, w, k] of nb.get(r) ?? []) { const nd = dr + w; if (nd < (d.get(b) ?? Infinity)) { d.set(b, nd); via.set(b, [r, k]); heap.push(nd, id(b)); } }
      }
      return { far, via };
    };
    const start = find(st[faces[0]]), a = dij(start).far, { far: b, via } = dij(a), out = [];
    for (let q = b; q !== a && via.has(q); q = via.get(q)[0]) out.push(via.get(q)[1]);
    return out;
  }

  // ---------------------------------------------------------------- 4. least-squares conformal map of one chart
  // developable: no inner point has an angle defect, so the unfolding is the answer when it agrees with every triangle
  function flatten(faces, developable, plane = null, exactOnly = false) {
    // local points
    const local = new Map(), pos = [];
    for (const p of faces) for (let v = st[p]; v < st[p + 1]; v++) { const r = find(v); if (!local.has(r)) { local.set(r, pos.length / 3); const i = vp[v] * 3; pos.push(P[i], P[i + 1], P[i + 2]); } }
    const n = pos.length / 3, T = [], A3 = [];
    for (const p of faces) for (let t = ptStart[p]; t < ptStart[p + 1]; t++) {
      const a = local.get(find(tri[t * 3])), b = local.get(find(tri[t * 3 + 1])), c = local.get(find(tri[t * 3 + 2]));
      if (a === b || b === c || a === c) continue;                    // (a corner collapsed onto another)
      T.push(a, b, c); A3.push(triArea[t]);
    }
    const m = T.length / 3;
    // triangle frames: local coordinates of each corner, gradients of the hat functions
    // (a triangle thinner than a millionth of its length, such as one a polygon's corners in a line leave,
    // has no shape for the map to keep: it is left out of the solve, and a point only such triangles hold is put back on
    // the line between the two it lies between)
    const G = new Float64Array(m * 6), W = new Float64Array(m), F = new Float64Array(m * 6), thin = new Uint8Array(m), live = new Uint8Array(n);
    for (let t = 0; t < m; t++) {
      const i = T[t * 3] * 3, j = T[t * 3 + 1] * 3, k = T[t * 3 + 2] * 3;
      const ex = pos[j] - pos[i], ey = pos[j + 1] - pos[i + 1], ez = pos[j + 2] - pos[i + 2], fx = pos[k] - pos[i], fy = pos[k + 1] - pos[i + 1], fz = pos[k + 2] - pos[i + 2];
      const lij = Math.hypot(ex, ey, ez);
      const nx = ey * fz - ez * fy, ny = ez * fx - ex * fz, nz = ex * fy - ey * fx, nl = Math.hypot(nx, ny, nz);
      if (lij < 1e-30 || nl < 1e-30) { thin[t] = 1; continue; }
      const xx = ex / lij, xy = ey / lij, xz = ez / lij, zx = nx / nl, zy = ny / nl, zz = nz / nl;
      const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
      const Pj = lij, Pkx = fx * xx + fy * xy + fz * xz, Pky = fx * yx + fy * yy + fz * yz, twoA = Pj * Pky;
      F[t * 6] = 0; F[t * 6 + 1] = 0; F[t * 6 + 2] = Pj; F[t * 6 + 3] = 0; F[t * 6 + 4] = Pkx; F[t * 6 + 5] = Pky;
      const lmax = Math.max(Pj, Math.hypot(Pkx, Pky), Math.hypot(Pkx - Pj, Pky));
      if (Math.abs(twoA) < 2e-6 * lmax * lmax) { thin[t] = 1; continue; }
      live[T[t * 3]] = live[T[t * 3 + 1]] = live[T[t * 3 + 2]] = 1;
      // grad phi_i = R90(Pk - Pj) / 2A, grad phi_j = R90(Pi - Pk) / 2A, grad phi_k = R90(Pj - Pi) / 2A; R90(x, y) = (-y, x)
      G[t * 6] = -(Pky - 0) / twoA; G[t * 6 + 1] = (Pkx - Pj) / twoA;
      G[t * 6 + 2] = -(0 - Pky) / twoA; G[t * 6 + 3] = (0 - Pkx) / twoA;
      G[t * 6 + 4] = 0; G[t * 6 + 5] = Pj / twoA;
      W[t] = twoA / 2;
    }
    // start: a flat chart laid on its plane (exact), any other unfolded triangle by triangle across its edges (exact for a
    // developable one, but its turn drifts with rounding over long distances, so it is checked)
    const u = new Float64Array(n), vv = new Float64Array(n), placed = new Uint8Array(n);
    let iters = 0, solved = false;
    if (developable || plane) {
      const Nn = E.normal, Ar = E.area; let nx = 0, ny = 0, nz = 0;
      if (plane) [nx, ny, nz] = plane;
      else for (const p of faces) { nx += Nn[p * 3] * Ar[p]; ny += Nn[p * 3 + 1] * Ar[p]; nz += Nn[p * 3 + 2] * Ar[p]; }
      const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
      let flatOk = l > 0;
      if (!plane) for (const p of faces) if (Nn[p * 3] * nx + Nn[p * 3 + 1] * ny + Nn[p * 3 + 2] * nz < 1 - 1e-9) { flatOk = false; break; }
      if (flatOk) {
        const ax = Math.abs(nx) < 0.9 ? [1, 0, 0] : [0, 1, 0];
        let tx = ny * ax[2] - nz * ax[1], ty = nz * ax[0] - nx * ax[2], tz = nx * ax[1] - ny * ax[0]; const tl = Math.hypot(tx, ty, tz); tx /= tl; ty /= tl; tz /= tl;
        const bx = ny * tz - nz * ty, by = nz * tx - nx * tz, bz = nx * ty - ny * tx;
        for (let i = 0; i < n; i++) { u[i] = pos[i * 3] * tx + pos[i * 3 + 1] * ty + pos[i * 3 + 2] * tz; vv[i] = pos[i * 3] * bx + pos[i * 3 + 1] * by + pos[i * 3 + 2] * bz; }
        solved = true;
      }
    }
    if (!solved) unfold(T, F, n, u, vv, placed);
    if (developable && !solved) {
      // every triangle's sides as laid out against its own (a cut graph's dead ends or any curvature would show here)
      let bad = false;
      for (let t = 0; t < m && !bad; t++) {
        if (!W[t]) continue;
        const i = T[t * 3], j = T[t * 3 + 1], k = T[t * 3 + 2];
        const l1 = Math.hypot(u[j] - u[i], vv[j] - vv[i]), l2 = Math.hypot(u[k] - u[i], vv[k] - vv[i]), l3 = Math.hypot(u[k] - u[j], vv[k] - vv[j]);
        const e1 = F[t * 6 + 2], e2 = Math.hypot(F[t * 6 + 4], F[t * 6 + 5]), e3 = Math.hypot(F[t * 6 + 4] - F[t * 6 + 2], F[t * 6 + 5]);
        if (Math.abs(l1 - e1) > 1e-4 * e1 || Math.abs(l2 - e2) > 1e-4 * e2 || Math.abs(l3 - e3) > 1e-4 * e3) bad = true;
      }
      solved = !bad;
    }
    if (!solved && exactOnly) return { ok: false, reason: 'not developable' };
    if (!solved) {
      // pins: two border points far apart
      const border = borderPoints(T, n).filter(i => live[i]);
      let pa = border.length ? border[0] : 0, pb = pa;
      for (let r = 0; r < 2; r++) { let bd = -1; const from = pa; for (const q of border) { const d = (u[q] - u[from]) ** 2 + (vv[q] - vv[from]) ** 2; if (d > bd) { bd = d; pb = q; } } if (r === 0) { pa = pb; } }
      const pinned = new Uint8Array(n); pinned[pa] = 1; pinned[pb] = 1;
      for (let i = 0; i < n; i++) if (!live[i]) pinned[i] = 1;          // (put back afterwards)
      // sparse rows: neighbours of each point (and itself)
      const cnt = new Int32Array(n + 1);
      for (let t = 0; t < m; t++) for (let q = 0; q < 3; q++) cnt[T[t * 3 + q] + 1] += 2;
      for (let i = 0; i < n; i++) cnt[i + 1] += cnt[i] + 1;
      const raw = new Int32Array(cnt[n]), fillAt = cnt.slice(0, n);
      for (let i = 0; i < n; i++) raw[fillAt[i]++] = i;
      for (let t = 0; t < m; t++) for (let q = 0; q < 3; q++) { const i = T[t * 3 + q]; raw[fillAt[i]++] = T[t * 3 + (q + 1) % 3]; raw[fillAt[i]++] = T[t * 3 + (q + 2) % 3]; }
      const rs = new Int32Array(n + 1), colL = [];
      for (let i = 0; i < n; i++) {
        const row = Array.from(raw.subarray(cnt[i], fillAt[i])).sort((a, b) => a - b);
        for (let q = 0; q < row.length; q++) if (q === 0 || row[q] !== row[q - 1]) colL.push(row[q]);
        rs[i + 1] = colL.length;
      }
      const col = Int32Array.from(colL), L = new Float64Array(col.length), K = new Float64Array(col.length);
      const at = (i, j) => { for (let q = rs[i]; q < rs[i + 1]; q++) if (col[q] === j) return q; return -1; };
      for (let t = 0; t < m; t++) {
        const w = W[t]; if (!w) continue;
        for (let a = 0; a < 3; a++) {
          const i = T[t * 3 + a], ai = G[t * 6 + a * 2], bi = G[t * 6 + a * 2 + 1];
          for (let b = 0; b < 3; b++) {
            const j = T[t * 3 + b], aj = G[t * 6 + b * 2], bj = G[t * 6 + b * 2 + 1], q = at(i, j);
            L[q] += w * (ai * aj + bi * bj);
            K[q] += w * (bi * aj - ai * bj);
          }
        }
      }
      if (n > 3 && pa !== pb && !solveDirect(n, rs, col, L, K, u, vv, pinned)) iters = solveCG(n, rs, col, L, K, u, vv, pinned, 1e-7);
    }
    // points only thin triangles hold: on the line between the two points each lies between, as far along it as in 3D
    for (let pass = 0, moved = true; moved && pass < 8; pass++) {
      moved = false;
      for (let t = 0; t < m; t++) {
        if (!thin[t]) continue;
        const q = [T[t * 3], T[t * 3 + 1], T[t * 3 + 2]], d = (a, b) => Math.hypot(pos[a * 3] - pos[b * 3], pos[a * 3 + 1] - pos[b * 3 + 1], pos[a * 3 + 2] - pos[b * 3 + 2]);
        // the two furthest apart are the ends; the third lies between them
        let e0 = q[0], e1 = q[1], mid = q[2], best = d(q[0], q[1]);
        if (d(q[1], q[2]) > best) { best = d(q[1], q[2]); e0 = q[1]; e1 = q[2]; mid = q[0]; }
        if (d(q[0], q[2]) > best) { best = d(q[0], q[2]); e0 = q[0]; e1 = q[2]; mid = q[1]; }
        if (live[mid] || !live[e0] || !live[e1] || !(best > 0)) continue;
        const f = Math.min(1, Math.max(0, d(e0, mid) / best));
        u[mid] = u[e0] + (u[e1] - u[e0]) * f; vv[mid] = vv[e0] + (vv[e1] - vv[e0]) * f; live[mid] = 2; moved = true;
      }
    }
    // checks: turned-over triangles and an outline that crosses itself
    let a3 = 0, a2 = 0, flips = 0;
    for (let t = 0; t < m; t++) {
      const i = T[t * 3], j = T[t * 3 + 1], k = T[t * 3 + 2];
      const s = ((u[j] - u[i]) * (vv[k] - vv[i]) - (vv[j] - vv[i]) * (u[k] - u[i])) / 2;
      a3 += A3[t]; a2 += s;
      if (A3[t] > 0 && !thin[t] && s < (plane ? -1e-6 * A3[t] : 0)) flips++;
    }
    if (!(a2 > 0)) return { ok: false, reason: 'collapsed' };
    // (a triangle too thin to keep a shape in the solve may still turn over across a real stretch of the chart: one whose
    // corners the triangles round it pulled apart, at a point where a polygon's side bends; that is a fold too)
    for (let t = 0; t < m && !plane; t++) {
      if (!thin[t]) continue;
      const i = T[t * 3], j = T[t * 3 + 1], k = T[t * 3 + 2];
      if (((u[j] - u[i]) * (vv[k] - vv[i]) - (vv[j] - vv[i]) * (u[k] - u[i])) / 2 < -1e-3 * a2 / m) flips++;
    }
    const scale = Math.sqrt(a3 / a2);
    for (let i = 0; i < n; i++) { u[i] *= scale; vv[i] *= scale; }
    if (flips && !plane) return { ok: false, reason: 'flipped', flips };
    const border = borderSegments(T);
    // (a flat face laid on its own plane is the answer whatever these say: anything turned over is in the input)
    if (!plane && outlineCrosses(T, n, u, vv, border)) return { ok: false, reason: 'overlap' };
    return { ok: true, local, T: Int32Array.from(T), A3, thin, border, u, v: vv, area: a3, iters, folded: flips > 0 };
  }

  // ---------------------------------------------------------------- 5. pack
  const T1 = now();
  for (const c of charts) orient(c, o.rotate);
  const pack = packCharts(charts, o, where);
  ms.pack = +(now() - T1).toFixed(1);
  // the uv of every vertex
  const uv = new Float32Array(nv * 2);
  for (const c of charts) {
    const { s, x: ox, y: oy, turn } = c.place;
    for (const p of c.faces) for (let v = st[p]; v < st[p + 1]; v++) {
      const q = c.local.get(root[v]);
      let x = c.u[q], y = c.v[q];
      [x, y] = turnBy(x - c.box[0], y - c.box[1], c.box[2] - c.box[0], c.box[3] - c.box[1], turn);
      uv[v * 2] = (ox + x * s) / pack.R; uv[v * 2 + 1] = (oy + y * s) / pack.R;
    }
  }
  // seams in the result: manifold edges whose two sides do not share their points' uvs
  let seamEdges = 0;
  for (let k = 0; k < E.count; k++) {
    if (E.heStart[k + 1] - E.heStart[k] !== 2) continue;
    const h0 = E.he[E.heStart[k]], h1 = E.he[E.heStart[k] + 1];
    if (root[h0] < 0 || root[h1] < 0 || root[h0] !== root[E.next[h1]] || root[h1] !== root[E.next[h0]]) seamEdges++;
  }
  const metrics = uvMetrics(g, uv, { resolution: o.resolution, tri, triPrim, E, chartOf });
  const detail = {
    charts: charts.length, seamEdges, hardSeams, splits, refolds, topologyCuts: topoCuts, flatFaces: majors, bands, merged, eased, shortened,
    distortion: metrics.distortion, flipped: metrics.flipped,
    pack: { efficiency: metrics.efficiency, used: pack.used, packer: pack.packer, texelDensity: +(pack.s * o.resolution / pack.R).toPrecision(6), resolution: o.resolution, padding: o.padding, overlapTexels: metrics.overlapTexels, overlap: metrics.overlap },
    ms: { ...ms, total: +(now() - T0).toFixed(1) },
  };
  return { uv, chart: chartOf, root, detail };
}

// ------------------------------------------------------------------ geometry helpers
function areaOf(P, a, b, c) {
  a *= 3; b *= 3; c *= 3;
  const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
  return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
}
function angleAt(P, o, a, b) {
  o *= 3; a *= 3; b *= 3;
  const ux = P[a] - P[o], uy = P[a + 1] - P[o + 1], uz = P[a + 2] - P[o + 2], vx = P[b] - P[o], vy = P[b + 1] - P[o + 1], vz = P[b + 2] - P[o + 2];
  const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
  return Math.atan2(Math.hypot(cx, cy, cz), ux * vx + uy * vy + uz * vz);
}
const dist = (P, a, b) => Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2]);

// Lay the chart's triangles flat one after another across shared edges (each in its own shape): an exact flattening of a
// developable chart, and a start the solver only has to correct for a curved one.
function unfold(T, F, n, u, v, placed) {
  const m = T.length / 3, edgeTri = new Map(), key = (a, b) => (a < b ? a * 4294967296 + b : b * 4294967296 + a);
  for (let t = 0; t < m; t++) for (let q = 0; q < 3; q++) { const k = key(T[t * 3 + q], T[t * 3 + (q + 1) % 3]); const l = edgeTri.get(k); if (l) l.push(t); else edgeTri.set(k, [t]); }
  const done = new Uint8Array(m);
  let offset = 0;
  for (let t0 = 0; t0 < m; t0++) {
    if (done[t0] || (F[t0 * 6 + 2] === 0 && F[t0 * 6 + 5] === 0)) continue;
    // a new piece (a chart is one piece unless degenerate triangles break it): start beside the last
    for (let q = 0; q < 3; q++) { const i = T[t0 * 3 + q]; if (!placed[i]) { u[i] = F[t0 * 6 + q * 2] + offset; v[i] = F[t0 * 6 + q * 2 + 1]; placed[i] = 1; } }
    done[t0] = 1;
    const queue = [t0];
    for (let h = 0; h < queue.length; h++) {
      const t = queue[h];
      for (let q = 0; q < 3; q++) for (const s of edgeTri.get(key(T[t * 3 + q], T[t * 3 + (q + 1) % 3]))) {
        if (done[s]) continue;
        if (F[s * 6 + 2] === 0 && F[s * 6 + 5] === 0) { done[s] = 1; continue; }
        // two corners placed: put the third where the triangle's own shape puts it
        let a = -1, b = -1;
        for (let r = 0; r < 3; r++) { const i = T[s * 3 + r], j = T[s * 3 + (r + 1) % 3]; if (placed[i] && placed[j]) { a = r; b = (r + 1) % 3; break; } }
        if (a < 0) continue;
        const c = (a + 2) % 3, ia = T[s * 3 + a], ib = T[s * 3 + b], ic = T[s * 3 + c];
        done[s] = 1; queue.push(s);
        if (placed[ic]) continue;
        const ax = F[s * 6 + a * 2], ay = F[s * 6 + a * 2 + 1], bx = F[s * 6 + b * 2], by = F[s * 6 + b * 2 + 1], cx = F[s * 6 + c * 2], cy = F[s * 6 + c * 2 + 1];
        // the similarity taking (a, b) in the triangle's frame to their places
        const dx = bx - ax, dy = by - ay, Dx = u[ib] - u[ia], Dy = v[ib] - v[ia], d2 = dx * dx + dy * dy || 1;
        const re = (Dx * dx + Dy * dy) / d2, im = (Dy * dx - Dx * dy) / d2, px = cx - ax, py = cy - ay;
        u[ic] = u[ia] + re * px - im * py; v[ic] = v[ia] + im * px + re * py; placed[ic] = 1;
      }
    }
    let mx = -Infinity; for (let i = 0; i < n; i++) if (placed[i]) mx = Math.max(mx, u[i]); offset = mx + 1;
  }
}

function borderPoints(T, n) {
  const m = T.length / 3, count = new Map(), key = (a, b) => (a < b ? a * 4294967296 + b : b * 4294967296 + a);
  for (let t = 0; t < m; t++) for (let q = 0; q < 3; q++) { const k = key(T[t * 3 + q], T[t * 3 + (q + 1) % 3]); count.set(k, (count.get(k) ?? 0) + 1); }
  const on = new Uint8Array(n);
  for (const [k, c] of count) if (c === 1) { on[Math.floor(k / 4294967296)] = 1; on[k % 4294967296] = 1; }
  const out = []; for (let i = 0; i < n; i++) if (on[i]) out.push(i);
  return out;
}

// The conformal map's normal equations [[L, K], [-K, L]] (u, v) = 0 with the pinned points held, solved directly: the
// Hermitian system (L - iK) z = b for z = u + iv, by sparse Cholesky in a nested-dissection order. Returns false when the
// factorisation fails.
function solveDirect(n, rs, col, L, K, u, v, pinned) {
  const free = new Int32Array(n).fill(-1); let nf = 0;
  for (let i = 0; i < n; i++) if (!pinned[i]) free[i] = nf++;
  const fs = new Int32Array(nf + 1), fa = [], old = new Int32Array(nf);
  for (let i = 0; i < n; i++) if (free[i] >= 0) old[free[i]] = i;
  for (let f = 0; f < nf; f++) {
    const i = old[f];
    for (let q = rs[i]; q < rs[i + 1]; q++) { const j = free[col[q]]; if (j >= 0 && j !== f) fa.push(j); }
    fs[f + 1] = fa.length;
  }
  const perm = ndOrder(nf, fs, Int32Array.from(fa)), pos = new Int32Array(nf);
  for (let q = 0; q < nf; q++) pos[perm[q]] = q;
  // H = L - iK on z = u + iv: its upper triangle in compressed columns (column of point i, rows of its neighbours j:
  // H(j, i) = L[i][j] + i K[i][j]); pinned neighbours move to the right-hand side, -H(i, j) z_j
  const Cp = new Int32Array(nf + 1), Ci = [], Cr = [], Cm = [], br = new Float64Array(nf), bm = new Float64Array(nf);
  for (let q = 0; q < nf; q++) {
    const i = old[perm[q]];
    for (let e = rs[i]; e < rs[i + 1]; e++) {
      const jl = col[e], j = free[jl], l = L[e], k = K[e];
      if (j < 0) { br[q] -= l * u[jl] + k * v[jl]; bm[q] -= l * v[jl] - k * u[jl]; continue; }
      const r = pos[j];
      if (r <= q) { Ci.push(r); Cr.push(l); Cm.push(k); }
    }
    Cp[q + 1] = Ci.length;
  }
  const F = choleskyHermitian(nf, Cp, Int32Array.from(Ci), Float64Array.from(Cr), Float64Array.from(Cm));
  if (!F) return false;
  cholSolveHermitian(F, br, bm);
  for (let q = 0; q < nf; q++) { const i = old[perm[q]]; u[i] = br[q]; v[i] = bm[q]; }
  return true;
}

// conjugate gradients on [[L, K], [-K, L]] (u, v) = 0 with the pinned points held, Jacobi-preconditioned
function solveCG(n, rs, col, L, K, u, v, pinned, tol) {
  const ru = new Float64Array(n), rv = new Float64Array(n), pu = new Float64Array(n), pv = new Float64Array(n), qu = new Float64Array(n), qv = new Float64Array(n), d = new Float64Array(n);
  const mul = (xu, xv, yu, yv) => {
    for (let i = 0; i < n; i++) {
      let a = 0, b = 0;
      for (let q = rs[i]; q < rs[i + 1]; q++) { const j = col[q], l = L[q], k = K[q]; a += l * xu[j] + k * xv[j]; b += l * xv[j] - k * xu[j]; }
      yu[i] = a; yv[i] = b;
    }
  };
  for (let i = 0; i < n; i++) for (let q = rs[i]; q < rs[i + 1]; q++) if (col[q] === i) d[i] = L[q] > 0 ? L[q] : 1;
  mul(u, v, ru, rv);
  let rr0 = 0;
  for (let i = 0; i < n; i++) { if (pinned[i]) { ru[i] = rv[i] = 0; } else { ru[i] = -ru[i]; rv[i] = -rv[i]; } rr0 += ru[i] * ru[i] + rv[i] * rv[i]; }
  // the scale of the system, so a chart already solved (an exact unfolding) stops at once
  let bscale = 0; for (let i = 0; i < n; i++) bscale += d[i] * d[i] * (u[i] * u[i] + v[i] * v[i]);
  const stop = tol * tol * Math.max(bscale, 1e-300);
  if (rr0 <= stop) return 0;
  let rz = 0;
  for (let i = 0; i < n; i++) { pu[i] = ru[i] / d[i]; pv[i] = rv[i] / d[i]; rz += ru[i] * pu[i] + rv[i] * pv[i]; }
  const maxIt = Math.max(200, Math.min(20000, Math.ceil(30 * Math.sqrt(n)) + 200));
  let it = 0;
  for (; it < maxIt; it++) {
    mul(pu, pv, qu, qv);
    let pq = 0; for (let i = 0; i < n; i++) if (!pinned[i]) pq += pu[i] * qu[i] + pv[i] * qv[i];
    if (!(pq > 0)) break;
    const alpha = rz / pq;
    let rr = 0;
    for (let i = 0; i < n; i++) {
      if (pinned[i]) continue;
      u[i] += alpha * pu[i]; v[i] += alpha * pv[i]; ru[i] -= alpha * qu[i]; rv[i] -= alpha * qv[i];
      rr += ru[i] * ru[i] + rv[i] * rv[i];
    }
    if (rr <= stop) { it++; break; }
    let rz2 = 0; for (let i = 0; i < n; i++) if (!pinned[i]) rz2 += (ru[i] * ru[i] + rv[i] * rv[i]) / d[i];
    const beta = rz2 / rz; rz = rz2;
    for (let i = 0; i < n; i++) { if (pinned[i]) { pu[i] = pv[i] = 0; continue; } pu[i] = ru[i] / d[i] + beta * pu[i]; pv[i] = rv[i] / d[i] + beta * pv[i]; }
  }
  return it;
}

// the chart's outline: the sides only one of its triangles has, as pairs of points
function borderSegments(T) {
  const m = T.length / 3, count = new Map(), key = (a, b) => (a < b ? a * 4294967296 + b : b * 4294967296 + a);
  for (let t = 0; t < m; t++) for (let q = 0; q < 3; q++) { const k = key(T[t * 3 + q], T[t * 3 + (q + 1) % 3]); count.set(k, (count.get(k) ?? 0) + 1); }
  const segs = [];
  for (const [k, c] of count) if (c === 1) segs.push(Math.floor(k / 4294967296), k % 4294967296);
  return Int32Array.from(segs);
}

// whether a chart's outline crosses itself (border edges tested in a grid of cells)
function outlineCrosses(T, n, u, v, segs = borderSegments(T)) {
  const ns = segs.length / 2;
  if (ns < 4) return false;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, len = 0;
  for (let s = 0; s < ns; s++) { const a = segs[s * 2], b = segs[s * 2 + 1]; len += Math.hypot(u[a] - u[b], v[a] - v[b]); for (const i of [a, b]) { x0 = Math.min(x0, u[i]); x1 = Math.max(x1, u[i]); y0 = Math.min(y0, v[i]); y1 = Math.max(y1, v[i]); } }
  const cell = Math.max(2 * len / ns, (x1 - x0 + y1 - y0) / 4096, 1e-12), nx = Math.max(1, Math.ceil((x1 - x0) / cell)), ny = Math.max(1, Math.ceil((y1 - y0) / cell));
  const grid = new Map();
  for (let s = 0; s < ns; s++) {
    const a = segs[s * 2], b = segs[s * 2 + 1];
    const i0 = Math.floor((Math.min(u[a], u[b]) - x0) / cell), i1 = Math.floor((Math.max(u[a], u[b]) - x0) / cell), j0 = Math.floor((Math.min(v[a], v[b]) - y0) / cell), j1 = Math.floor((Math.max(v[a], v[b]) - y0) / cell);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const c = j * (nx + 1) + i; const l = grid.get(c); if (l) l.push(s); else grid.set(c, [s]); }
  }
  void ny;
  // (sides that only touch, such as the two sides of a cut through a flat chart, are not crossings: a tolerance in area)
  const eps = 1e-9 * ((x1 - x0) ** 2 + (y1 - y0) ** 2);
  const orient = (ax, ay, bx, by, cx, cy) => { const o = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax); return Math.abs(o) < eps ? 0 : o; };
  for (const l of grid.values()) {
    for (let x = 0; x < l.length; x++) for (let y = x + 1; y < l.length; y++) {
      const a = segs[l[x] * 2], b = segs[l[x] * 2 + 1], c = segs[l[y] * 2], d = segs[l[y] * 2 + 1];
      if (a === c || a === d || b === c || b === d) continue;
      const o1 = orient(u[a], v[a], u[b], v[b], u[c], v[c]), o2 = orient(u[a], v[a], u[b], v[b], u[d], v[d]);
      const o3 = orient(u[c], v[c], u[d], v[d], u[a], v[a]), o4 = orient(u[c], v[c], u[d], v[d], u[b], v[b]);
      if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) return true;
    }
  }
  return false;
}

// ------------------------------------------------------------------ chart orientation and packing
// Turn a chart to its smallest bounding rectangle (rotating calipers over its convex hull); box = [x0, y0, x1, y1].
function orient(c, rotate) {
  const n = c.u.length, u = c.u, v = c.v;
  if (rotate && n >= 3) {
    const hull = convexHull(u, v);
    let best = Infinity, bc = 1, bs = 0;
    for (let k = 0; k < hull.length; k++) {
      const a = hull[k], b = hull[(k + 1) % hull.length], dx = u[b] - u[a], dy = v[b] - v[a], l = Math.hypot(dx, dy);
      if (l < 1e-15) continue;
      const cs = dx / l, sn = dy / l;
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const q of hull) { const x = u[q] * cs + v[q] * sn, y = -u[q] * sn + v[q] * cs; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      const area = (x1 - x0) * (y1 - y0);
      if (area < best * (1 - 1e-9)) { best = area; bc = cs; bs = sn; }
    }
    for (let i = 0; i < n; i++) { const x = u[i] * bc + v[i] * bs, y = -u[i] * bs + v[i] * bc; u[i] = x; v[i] = y; }
  }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < n; i++) { x0 = Math.min(x0, u[i]); x1 = Math.max(x1, u[i]); y0 = Math.min(y0, v[i]); y1 = Math.max(y1, v[i]); }
  c.box = [x0, y0, x1, y1];
}
// the smallest rectangle round a chart (without turning it): { long, short, cs, sn (the long side's direction) }
function rectOf(u, v) {
  const hull = convexHull(u, v);
  let best = Infinity, out = { long: 0, short: 0, cs: 1, sn: 0 };
  for (let k = 0; k < hull.length; k++) {
    const a = hull[k], b = hull[(k + 1) % hull.length], dx = u[b] - u[a], dy = v[b] - v[a], l = Math.hypot(dx, dy);
    if (l < 1e-15) continue;
    const cs = dx / l, sn = dy / l;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const q of hull) { const x = u[q] * cs + v[q] * sn, y = -u[q] * sn + v[q] * cs; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    const w = x1 - x0, h = y1 - y0;
    if (w * h < best * (1 - 1e-9)) { best = w * h; out = w >= h ? { long: w, short: h, cs, sn } : { long: h, short: w, cs: -sn, sn: cs }; }
  }
  return out;
}
function convexHull(u, v) {
  const idx = Array.from({ length: u.length }, (_, i) => i).sort((a, b) => u[a] - u[b] || v[a] - v[b]);
  const cross = (o, a, b) => (u[a] - u[o]) * (v[b] - v[o]) - (v[a] - v[o]) * (u[b] - u[o]);
  const lo = [], hi = [];
  for (const p of idx) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
  for (let k = idx.length - 1; k >= 0; k--) { const p = idx[k]; while (hi.length >= 2 && cross(hi[hi.length - 2], hi[hi.length - 1], p) <= 0) hi.pop(); hi.push(p); }
  lo.pop(); hi.pop();
  return lo.concat(hi);
}
// a point of a w x h box turned by quarter turns (counter-clockwise), back into the box's first quadrant
function turnBy(x, y, w, h, turn) {
  switch (turn) {
    case 1: return [h - y, x];
    case 2: return [w - x, h - y];
    case 3: return [y, w - x];
    default: return [x, y];
  }
}

// The lowest and highest covered texel of a chart in every column, at `s` texels a metre, turned by `turn` quarter turns,
// widened by `pad` texels all round: { cols, lo: Float64Array, hi: Float64Array }.
function allSides(T) { const out = new Int32Array(T.length * 2); for (let t = 0; t < T.length; t += 3) for (let q = 0; q < 3; q++) { out[(t + q) * 2] = T[t + q]; out[(t + q) * 2 + 1] = T[t + (q + 1) % 3]; } return out; }
function profile(c, s, turn, pad) {
  const bw = c.box[2] - c.box[0], bh = c.box[3] - c.box[1], [W, H] = turn & 1 ? [bh, bw] : [bw, bh];
  const inner = Math.max(1, Math.ceil(W * s - 1e-9)), p = Math.ceil(pad), cols = inner + 2 * p;
  const lo = new Float64Array(cols).fill(Infinity), hi = new Float64Array(cols).fill(-Infinity);
  // (a chart with triangles turned over, from faces of the input lying over each other, may reach past its outline: every
  // side of every triangle then)
  if (!c.sides) c.sides = c.folded ? allSides(c.T) : c.border;
  const B = c.sides, X = new Float64Array(c.u.length), Y = new Float64Array(c.u.length);
  if (!c.borderPoints) c.borderPoints = Int32Array.from(new Set(B));
  for (const i of c.borderPoints) { const [x, y] = turnBy(c.u[i] - c.box[0], c.v[i] - c.box[1], bw, bh, turn); X[i] = x * s; Y[i] = y * s; }
  // a region's highest and lowest point in a column lie on its outline: each border side, in every column it passes through
  const take = (col, y) => { if (col < 0 || col >= inner) return; if (y < lo[col + p]) lo[col + p] = y; if (y > hi[col + p]) hi[col + p] = y; };
  for (let e = 0; e < B.length; e += 2) {
    let ax = X[B[e]], ay = Y[B[e]], bx = X[B[e + 1]], by = Y[B[e + 1]];
    if (ax > bx) { let t = ax; ax = bx; bx = t; t = ay; ay = by; by = t; }
    const c0 = Math.max(0, Math.floor(ax)), c1 = Math.min(inner - 1, Math.floor(bx - 1e-9));
    take(Math.min(inner - 1, Math.floor(ax)), ay); take(Math.min(inner - 1, Math.max(0, Math.floor(bx - 1e-9))), by);
    if (bx - ax < 1e-12) continue;
    const k = (by - ay) / (bx - ax);
    for (let col = c0 + 1; col <= c1; col++) { const y = ay + k * (col - ax); take(col - 1, y); take(col, y); }
  }
  // widened by the padding: every column takes its neighbours within p, then p more above and below
  const L = new Float64Array(cols).fill(Infinity), Hh = new Float64Array(cols).fill(-Infinity);
  for (let k = 0; k < cols; k++) for (let j = Math.max(0, k - p); j <= Math.min(cols - 1, k + p); j++) { if (lo[j] < L[k]) L[k] = lo[j]; if (hi[j] > Hh[k]) Hh[k] = hi[j]; }
  for (let k = 0; k < cols; k++) if (L[k] !== Infinity) { L[k] = Math.floor(L[k] - pad); Hh[k] = Math.ceil(Hh[k] + pad); }
  return { cols, lo: L, hi: Hh, shift: p };
}

// Drop every chart into a strip R texels wide at scale s: returns the height used, or Infinity when a chart is too wide.
// A chart at column x drops to the lowest y its outline clears the skyline at, so its top is that y plus its own height;
// the lowest top wins (then the lowest x), over every quarter turn.
function skyline(charts, s, pad, R, turns, keep) {
  const H = new Float64Array(R);
  let top = 0;
  for (const c of charts) {
    let best = null;
    for (const turn of turns) {
      const pr = profile(c, s, turn, pad);
      if (pr.cols > R) continue;
      let maxHi = -Infinity; for (let k = 0; k < pr.cols; k++) if (pr.hi[k] > maxHi) maxHi = pr.hi[k];
      const ks = [], los = [];
      for (let k = 0; k < pr.cols; k++) if (pr.lo[k] !== Infinity) { ks.push(k); los.push(pr.lo[k]); }
      const nk = ks.length, limit0 = best ? best.t2 - maxHi : Infinity;
      for (let x = 0; x + pr.cols <= R; x++) {
        const limit = best ? Math.min(limit0, best.t2 - maxHi) : Infinity;
        let y = 0, k = 0;
        for (; k < nk; k++) { const need = H[x + ks[k]] - los[k]; if (need > y) { y = need; if (y >= limit) break; } }
        if (k < nk) continue;
        const t2 = y + maxHi;
        if (!best || t2 < best.t2 - 1e-9) best = { t2, y, x, turn, pr };
      }
    }
    if (!best) return Infinity;
    const { x, y, pr, turn } = best;
    for (let k = 0; k < pr.cols; k++) if (pr.hi[k] !== -Infinity) H[x + k] = Math.max(H[x + k], y + pr.hi[k]);
    top = Math.max(top, best.t2);
    if (keep) c.place = { s, x: x + pr.shift, y, turn };
  }
  return top;
}

// A chart's texels at `s` texels a metre turned by `turn`, every texel any of its triangles touches, grown by `pad` texels:
// per row, runs [a, b) of covered texels (from the mask's corner; the chart's box corner sits at (pad, pad)).
function chartMask(c, s, turn, pad) {
  const bw = c.box[2] - c.box[0], bh = c.box[3] - c.box[1], [W, H] = turn & 1 ? [bh, bw] : [bw, bh];
  const w = Math.ceil(W * s + 1e-9) + 2 * pad + 1, h = Math.ceil(H * s + 1e-9) + 2 * pad + 1, words = (w + 31) >>> 5;
  const bits = new Uint32Array(h * words), n = c.u.length, X = new Float64Array(n), Y = new Float64Array(n);
  for (let i = 0; i < n; i++) { const [x, y] = turnBy(c.u[i] - c.box[0], c.v[i] - c.box[1], bw, bh, turn); X[i] = x * s + pad; Y[i] = y * s + pad; }
  const T = c.T, set = (row, x0, x1) => { for (let x = x0; x <= x1; x++) bits[row * words + (x >>> 5)] |= 1 << (x & 31); };
  const xs = [];
  for (let t = 0; t < T.length; t += 3) {
    const a = T[t], b = T[t + 1], d = T[t + 2], y0 = Math.min(Y[a], Y[b], Y[d]), y1 = Math.max(Y[a], Y[b], Y[d]);
    for (let j = Math.max(0, Math.floor(y0)); j <= Math.min(h - 1, Math.floor(y1)); j++) {
      // the triangle's reach across the row's band [j, j + 1]: its corners inside it and its sides where they cross its edges
      xs.length = 0;
      for (const i of [a, b, d]) if (Y[i] >= j && Y[i] <= j + 1) xs.push(X[i]);
      for (const [i, q] of [[a, b], [b, d], [d, a]]) for (const yy of [j, j + 1]) if ((Y[i] - yy) * (Y[q] - yy) < 0) xs.push(X[i] + (X[q] - X[i]) * (yy - Y[i]) / (Y[q] - Y[i]));
      if (!xs.length) continue;
      set(j, Math.max(0, Math.floor(Math.min(...xs))), Math.min(w - 1, Math.floor(Math.max(...xs))));
    }
  }
  // runs per row, grown by pad across and then down and up
  const runs = [];
  for (let j = 0; j < h; j++) {
    const r = []; let x = 0;
    while (x < w) {
      if (!(bits[j * words + (x >>> 5)] & (1 << (x & 31)))) { x++; continue; }
      let e = x; while (e < w && (bits[j * words + (e >>> 5)] & (1 << (e & 31)))) e++;
      const a0 = Math.max(0, x - pad), b0 = Math.min(w, e + pad);
      if (r.length && a0 <= r[r.length - 1]) r[r.length - 1] = Math.max(r[r.length - 1], b0); else r.push(a0, b0);
      x = e;
    }
    runs.push(r);
  }
  const grown = [];
  for (let j = 0; j < h; j++) {
    const all = [];
    for (let q = Math.max(0, j - pad); q <= Math.min(h - 1, j + pad); q++) for (let k = 0; k < runs[q].length; k += 2) all.push([runs[q][k], runs[q][k + 1]]);
    all.sort((p, q) => p[0] - q[0]);
    const r = [];
    for (const [a0, b0] of all) { if (r.length && a0 <= r[r.length - 1]) r[r.length - 1] = Math.max(r[r.length - 1], b0); else r.push(a0, b0); }
    grown.push(r);
  }
  const widest = new Int32Array(h);
  let jmax = 0;
  for (let j = 0; j < h; j++) { for (let k = 0; k < grown[j].length; k += 2) widest[j] = Math.max(widest[j], grown[j][k + 1] - grown[j][k]); if (widest[j] > widest[jmax]) jmax = j; }
  return { w, h, rows: grown, widest, jmax };
}

// Pack on a grid of R x R texels: each chart, biggest first, where its top comes lowest (then leftmost), over every quarter
// turn, its covered texels clear of everything placed (holes in other charts included). Returns whether all fit; with
// `scaleOut` > 0 it writes each chart's place (in texels of a grid scaleOut times finer).
function rasterPack(charts, s, pad, R, turns, scaleOut) {
  const occ = Array.from({ length: R }, () => []), free = new Int32Array(R).fill(R), feas = [];
  const longestFree = r => { let best = 0, at = 0; for (let k = 0; k < r.length; k += 2) { best = Math.max(best, r[k] - at); at = r[k + 1]; } return Math.max(best, R - at); };
  for (const c of charts) {
    let best = null;
    for (const turn of turns) {
      const m = chartMask(c, s, turn, pad);
      if (m.w > R || m.h > R) continue;
      for (let y = 0; y + m.h <= R; y++) {
        if (best && y + m.h >= best.top) break;
        if (m.widest[m.jmax] > free[y + m.jmax]) continue;
        let ok = true;
        for (let j = 0; j < m.h; j++) if (m.widest[j] > free[y + j]) { ok = false; break; }
        if (!ok) continue;
        // the places along x it could go: where its widest run lies in a free stretch of that row, less every place where one
        // of its runs meets an occupied run
        feas.length = 0;
        {
          const ar = occ[y + m.jmax], mr = m.rows[m.jmax]; let wa = 0;
          for (let k = 2; k < mr.length; k += 2) if (mr[k + 1] - mr[k] > mr[wa + 1] - mr[wa]) wa = k;
          const a0 = mr[wa], b0 = mr[wa + 1];
          let g0 = 0;
          for (let k = 0; k <= ar.length; k += 2) {
            const g1 = k < ar.length ? ar[k] : R;
            const lo = Math.max(0, g0 - a0), hi = Math.min(R - m.w, g1 - b0);
            if (hi >= lo) feas.push(lo, hi);
            if (k < ar.length) g0 = ar[k + 1];
          }
        }
        for (let j = 0; j < m.h && feas.length; j++) {
          const mr = m.rows[j], ar = occ[y + j];
          if (!mr.length || !ar.length) continue;
          for (let a = 0; a < mr.length && feas.length; a += 2) {
            // only the occupied runs that could meet this run somewhere in the feasible range (runs are sorted and apart)
            const minC = feas[0] + mr[a], maxC = feas[feas.length - 1] + mr[a + 1];
            let b0 = 0, b1 = ar.length >> 1;
            while (b0 < b1) { const mid = (b0 + b1) >> 1; if (ar[mid * 2 + 1] <= minC) b0 = mid + 1; else b1 = mid; }
            for (let b = b0 * 2; b < ar.length && feas.length; b += 2) {
            if (ar[b] >= maxC) break;
            const lo = ar[b] - mr[a + 1] + 1, hi = ar[b + 1] - mr[a] - 1;
            if (hi < feas[0] || lo > feas[feas.length - 1]) continue;
            // subtract [lo, hi] from the feasible intervals
            for (let f = 0; f < feas.length; f += 2) {
              const f0 = feas[f], f1 = feas[f + 1];
              if (hi < f0 || lo > f1) continue;
              const keep = [];
              if (lo > f0) keep.push(f0, lo - 1);
              if (hi < f1) keep.push(hi + 1, f1);
              feas.splice(f, 2, ...keep); f += keep.length - 2;
            }
            }
          }
        }
        if (!feas.length) continue;
        best = { top: y + m.h, x: feas[0], y, turn, m };
        break;
      }
    }
    if (!best) return false;
    const { x, y, m } = best;
    for (let j = 0; j < m.h; j++) {
      const mr = m.rows[j]; if (!mr.length) continue;
      const ar = occ[y + j], all = [];
      for (let k = 0; k < ar.length; k += 2) all.push([ar[k], ar[k + 1]]);
      for (let k = 0; k < mr.length; k += 2) all.push([mr[k] + x, mr[k + 1] + x]);
      all.sort((p, q) => p[0] - q[0]);
      const r = [];
      for (const [a0, b0] of all) { if (r.length && a0 <= r[r.length - 1]) r[r.length - 1] = Math.max(r[r.length - 1], b0); else r.push(a0, b0); }
      occ[y + j] = r; free[y + j] = longestFree(r);
    }
    if (scaleOut) c.place = { s: s * scaleOut, x: (x + pad) * scaleOut, y: (y + pad) * scaleOut, turn: best.turn };
  }
  return true;
}

function packCharts(charts, o, where) {
  const R = Math.min(o.resolution, 1024), pad = o.padding * R / o.resolution, turns = o.rotate ? [0, 1, 2, 3] : [0];
  let total = 0; for (const c of charts) total += c.area;
  const order = charts.slice().sort((a, b) => (b.box[2] - b.box[0]) * (b.box[3] - b.box[1]) - (a.box[2] - a.box[0]) * (a.box[3] - a.box[1]) || Math.max(b.box[2] - b.box[0], b.box[3] - b.box[1]) - Math.max(a.box[2] - a.box[0], a.box[3] - a.box[1]));
  if (!charts.length) return { R, s: 0, used: [0, 0] };
  const fits = (scale, r) => skyline(order, scale, pad * r / R, r, turns, false) <= r;
  let s;
  if (o.texelDensity > 0) {
    s = o.texelDensity * R / o.resolution;
    const h = skyline(order, s, pad, R, turns, true);
    if (h > R) {
      const fit = search();
      fail('uv_overflow', `At ${o.texelDensity} texels a metre the charts need ${Number.isFinite(h) ? (h / R).toFixed(2) : 'more than one'} squares of ${o.resolution} texels.`, { ...where, hint: `The most that fits one square is about ${(fit * o.resolution / R).toPrecision(4)} texels a metre: lower texelDensity, raise resolution, or set texelDensity 0 to fill the square.` });
    }
  } else {
    s = search();
    skyline(order, s, pad, R, turns, true);
  }
  // then the charts as they really are, holes and hollows too, on a grid of texels: small charts drop into the holes and
  // corners the skyline cannot reach, so a larger scale fits; kept when it does better
  let packer = 'skyline';
  // (thousands of charts take too long on the grid for what it gains: the skyline's packing stands)
  if (charts.length > 1 && charts.length <= 1500 && !(o.texelDensity > 0)) {
    // (the scale is searched on a coarser grid, then placed on the finer one, a little lower if it must)
    const Rr = Math.min(R, 512), Rc = Math.min(R, 256);
    // (two quarter turns: the other two give much the same outlines, and the grid is the costly part)
    const rturns = turns.length > 2 ? [0, 1] : turns;
    const tryAt = (sc, r, keep) => rasterPack(order, sc * r / R, Math.max(1, Math.ceil(pad * r / R - 1e-9)), r, rturns, keep ? R / r : 0);
    let lo = 0, hi = 0;
    if (tryAt(s * 1.02, Rc, false)) {
      lo = s * 1.02; hi = lo * 1.1;
      while (hi < s * 1.6 && tryAt(hi, Rc, false)) { lo = hi; hi *= 1.1; }
      for (let it = 0; it < 3; it++) { const mid = (lo + hi) / 2; if (tryAt(mid, Rc, false)) lo = mid; else hi = mid; }
    }
    for (let it = 0; it < 4 && lo > s; it++, lo = Math.max(s, lo * 0.97)) if (tryAt(lo, Rr, false)) { s = lo; packer = 'raster'; break; }
    // (the finer grid wastes less round each chart: a little more may fit)
    if (packer === 'raster') for (let it = 0; it < 3 && tryAt(s * 1.03, Rr, false); it++) s *= 1.03;
    if (packer === 'raster') tryAt(s, Rr, true); else skyline(order, s, pad, R, turns, true);
  }
  let ux = 0, uy = 0;
  for (const c of charts) {
    const bw = c.box[2] - c.box[0], bh = c.box[3] - c.box[1], [w, h] = c.place.turn & 1 ? [bh, bw] : [bw, bh];
    ux = Math.max(ux, (c.place.x + w * s) / R); uy = Math.max(uy, (c.place.y + h * s) / R);
  }
  return { R, s, used: [+ux.toFixed(4), +uy.toFixed(4)], packer };
  // the largest scale whose packing fits the square: bisection on a coarse strip, then a narrow one at full width (the
  // packing is close to monotonic in the scale)
  function search() {
    const Rc = Math.min(R, 256), sMax = Math.sqrt(Rc * Rc / Math.max(total, 1e-300));
    let lo = 0, hi = sMax;
    for (const f of [0.5, 0.25, 0.1, 0.02, 0.004]) if (fits(sMax * f, Rc)) { lo = sMax * f; break; }
    if (lo === 0) lo = sMax * 0.001;
    for (let it = 0; it < 16 && hi - lo > lo * 3e-3; it++) { const mid = (lo + hi) / 2; if (fits(mid, Rc)) lo = mid; else hi = mid; }
    if (Rc === R) return lo;
    // at full width: start just below the coarse answer and climb in small steps
    const k = R / Rc;
    let a = lo * k * 0.96, b = Math.min(hi * k * 1.04, Math.sqrt(R * R / Math.max(total, 1e-300)));
    while (!fits(a, R) && a > lo * k * 0.2) { b = a; a *= 0.9; }
    for (let it = 0; it < 7 && b - a > a * 2e-3; it++) { const mid = (a + b) / 2; if (fits(mid, R)) a = mid; else b = mid; }
    return a;
  }
}

// ------------------------------------------------------------------ metrics for any uv per vertex
// distortion: angle (mean and largest difference between a corner's angle on the surface and in uv, degrees, area-weighted),
// conformal (sigma1 / sigma2 of each triangle's map, 1 = keeps shapes), area (how far a triangle's share of the uv differs
// from its share of the surface, max(r, 1/r) with r normalised over the whole mesh, 1 = one texel density everywhere);
// flipped (triangles turned over); efficiency (uv area covered in the unit square); overlapTexels (texel centres, at up to
// 2048 a side, that two triangles cover).
export function uvMetrics(g, uv, o = {}) {
  const E = o.E ?? meshEdges(g), { tri } = o.tri ? o : polyTriangles(g, E), P = g.P, vp = g.vertPoint, nt = tri.length / 3;
  let A3 = 0, A2 = 0;
  const r = new Float64Array(nt), w = new Float64Array(nt), conf = new Float64Array(nt), angErr = new Float64Array(nt);
  let flipped = 0;
  for (let t = 0; t < nt; t++) {
    const i = tri[t * 3], j = tri[t * 3 + 1], k = tri[t * 3 + 2], a = vp[i] * 3, b = vp[j] * 3, c = vp[k] * 3;
    const ex = P[b] - P[a], ey = P[b + 1] - P[a + 1], ez = P[b + 2] - P[a + 2], fx = P[c] - P[a], fy = P[c + 1] - P[a + 1], fz = P[c + 2] - P[a + 2];
    const l1 = Math.hypot(ex, ey, ez), nx = ey * fz - ez * fy, ny = ez * fx - ex * fz, nz = ex * fy - ey * fx, nl = Math.hypot(nx, ny, nz);
    if (l1 < 1e-30 || nl < 1e-30) continue;
    const area = nl / 2;
    // (a sliver thinner than a millionth of its longest side has no shape to keep: rounding decides which way it faces)
    const lmax = Math.max(l1, Math.hypot(fx, fy, fz), Math.hypot(fx - ex, fy - ey, fz - ez));
    if (area < 1e-6 * lmax * lmax) continue;
    // local frame: (0, 0), (l1, 0), (px, py)
    const px = (fx * ex + fy * ey + fz * ez) / l1, py = nl / l1;
    const u0 = uv[i * 2], v0 = uv[i * 2 + 1], du1 = uv[j * 2] - u0, dv1 = uv[j * 2 + 1] - v0, du2 = uv[k * 2] - u0, dv2 = uv[k * 2 + 1] - v0;
    const a2 = (du1 * dv2 - dv1 * du2) / 2;
    if (a2 < 0) flipped++;
    // J = [du1 du2; dv1 dv2] * inv([l1 px; 0 py])
    const j11 = du1 / l1, j21 = dv1 / l1, j12 = (du2 - j11 * px) / py, j22 = (dv2 - j21 * px) / py;
    const ss = j11 * j11 + j12 * j12 + j21 * j21 + j22 * j22, det = j11 * j22 - j12 * j21, disc = Math.sqrt(Math.max(0, ss * ss - 4 * det * det));
    const s1 = Math.sqrt((ss + disc) / 2), s2 = Math.sqrt(Math.max(0, (ss - disc) / 2));
    conf[t] = s2 > 0 ? s1 / s2 : Infinity;
    // corner angles
    const A = [[0, 0], [l1, 0], [px, py]], B = [[0, 0], [du1, dv1], [du2, dv2]];
    let e = 0; for (let q = 0; q < 3; q++) e += Math.abs(ang2(A, q) - ang2(B, q));
    angErr[t] = e / 3 * 180 / Math.PI;
    r[t] = Math.abs(a2) / area; w[t] = area; A3 += area; A2 += Math.abs(a2);
  }
  const k = A3 > 0 && A2 > 0 ? A3 / A2 : 1;
  let am = 0, aM = 0, cm = 0, cM = 0, rm = 0, rM = 0;
  for (let t = 0; t < nt; t++) {
    if (!w[t]) continue;
    const q = r[t] * k, rr = q > 0 ? Math.max(q, 1 / q) : Infinity;
    am += angErr[t] * w[t]; aM = Math.max(aM, angErr[t]);
    if (Number.isFinite(conf[t])) { cm += conf[t] * w[t]; cM = Math.max(cM, conf[t]); }
    if (Number.isFinite(rr)) { rm += rr * w[t]; rM = Math.max(rM, rr); }
  }
  const f = x => +x.toPrecision(5);
  const distortion = A3 > 0 ? { angle: { mean: f(am / A3), max: f(aM) }, conformal: { mean: f(cm / A3), max: f(cM) }, area: { mean: f(rm / A3), max: f(rM) } } : null;
  // coverage of the unit square, and texels two triangles cover
  // (split into texels two charts cover, a packing fault, and texels one chart covers twice: a chart folded over itself, or
  // faces of the input lying over each other in one plane)
  const res = Math.min(o.resolution ?? 1024, 2048), cover = new Int32Array(res * res), chartOf = o.chartOf, triPrim = o.triPrim;
  const tally = { all: 0, within: 0 };
  for (let t = 0; t < nt; t++) {
    const i = tri[t * 3], j = tri[t * 3 + 1], q = tri[t * 3 + 2];
    raster(uv[i * 2] * res, uv[i * 2 + 1] * res, uv[j * 2] * res, uv[j * 2 + 1] * res, uv[q * 2] * res, uv[q * 2 + 1] * res, res, cover, chartOf && triPrim ? chartOf[triPrim[t]] + 1 : 1, tally);
  }
  return { distortion, flipped, efficiency: f(A2), overlapTexels: tally.all, overlap: { betweenCharts: tally.all - tally.within, withinCharts: tally.within } };
}
function ang2(V, q) {
  const o = V[q], a = V[(q + 1) % 3], b = V[(q + 2) % 3], ux = a[0] - o[0], uy = a[1] - o[1], vx = b[0] - o[0], vy = b[1] - o[1];
  return Math.atan2(Math.abs(ux * vy - uy * vx), ux * vx + uy * vy);
}
// texel centres inside a triangle (top-left rule, so neighbours never both cover one), marked with `mark`; counts in tally
// those already covered (all) and those covered by the same mark (within)
function raster(x0, y0, x1, y1, x2, y2, res, cover, mark, tally) {
  let ar = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
  if (ar === 0) return;
  if (ar < 0) { let t = x1; x1 = x2; x2 = t; t = y1; y1 = y2; y2 = t; ar = -ar; }
  const ia = Math.max(0, Math.ceil(Math.min(x0, x1, x2) - 0.5)), ib = Math.min(res - 1, Math.floor(Math.max(x0, x1, x2) - 0.5));
  const ja = Math.max(0, Math.ceil(Math.min(y0, y1, y2) - 0.5)), jb = Math.min(res - 1, Math.floor(Math.max(y0, y1, y2) - 0.5));
  const topLeft = (ax, ay, bx, by) => (ay === by && bx < ax) || by < ay;   // (counter-clockwise, y up: left edges go down)
  const b0 = topLeft(x1, y1, x2, y2) ? 0 : -1e-12, b1 = topLeft(x2, y2, x0, y0) ? 0 : -1e-12, b2 = topLeft(x0, y0, x1, y1) ? 0 : -1e-12;
  for (let j = ja; j <= jb; j++) for (let i = ia; i <= ib; i++) {
    const px = i + 0.5, py = j + 0.5;
    const w0 = (x2 - x1) * (py - y1) - (y2 - y1) * (px - x1), w1 = (x0 - x2) * (py - y2) - (y0 - y2) * (px - x2), w2 = (x1 - x0) * (py - y0) - (y1 - y0) * (px - x0);
    if (w0 + b0 < 0 || w1 + b1 < 0 || w2 + b2 < 0 || (w0 === 0 && b0) || (w1 === 0 && b1) || (w2 === 0 && b2)) continue;
    const c = cover[j * res + i];
    if (c) { tally.all++; if (c === mark) tally.within++; } else cover[j * res + i] = mark;
  }
}
