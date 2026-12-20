// Colliders as Rapier takes them: one builder for every solver that hands Rapier convex pieces (the machine's bodies, the
// rigid op's pieces, and code of a project's own). A piece is given as its points (the hull of them), a hull already made,
// or a closed mesh (a prism that is not convex, an extrusion with notches or a hole, is cut into the convex pieces it is
// made of); what comes out are convex pieces, each exact (its corners the drawn ones), cut where Rapier would take them
// wrongly, and then Rapier's collider descriptions of them, checked against what was asked for.
//
// What Rapier does with a convex polyhedron (measured on Rapier 0.21.0, parry 0.31.1, 2026-12-19):
//   1. A contact takes at most the first 4 corners of a face (parry's support face: num_vertices.min(4)), and faces that
//      share an edge are one face when their normals are within 1 - sqrt(f32 eps), 0.0263 rad (from_convex_mesh: 0.026
//      merged, 0.0265 did not). On a face with more corners a resting piece is held at one point, tips and sinks: an 8 mm
//      cube 11-19 mm into 40 mm posts and prisms of 8 sides or more in 0.3 s, 5 mm into one of 6, none into 4 or 5. So a
//      face of more than 4 corners, as Rapier counts them (rapierFaces), is cut by parallel planes until none is (cutCorners).
//   2. A slender piece: contacts were exact to an aspect (longest extent over shortest) of 200; the first wrong ones came
//      at 300 (a plate, 1 of 200 placements) and 500 (a wedge prism, 2 of 60); at 1,000, 4-6 of 200. A piece past ASPECT
//      (100, chosen: a third of the first failure) is cut across its length (cutAspect).
//   3. Rapier's own hull of a slender piece loses corners: a box 1,500 times as long as it is thick kept 0.667 of its
//      volume, at 2,000 none (flat), and 2,000 x 1 x 1 stopped the WebAssembly module. So each piece goes to Rapier as its
//      own faces (ColliderDesc.convexMesh), its hull only where Rapier will not take the faces.
//   4. A convex mesh wound inward is taken without a word and gives wrong contacts (about 60 % of resting placements, at
//      every aspect): every mesh made here is checked outward and closed, and Rapier's volume of every collider is
//      checked against the piece's own (VOLUME_TOL): a collider that is not what was asked for is an error, not a run
//      with wrong contacts (the mass guard: a sliver Rapier made flat once gave its piece a density 1e11 times too much).
//   5. Rapier's ray casts on hulls are converged to about 1e-3 of the coordinates' scale (parry's GJK, sqrt(10 f32 eps)):
//      at one unit a metre, half of 4,096 rays down a 30 mm post were out by up to a millimetre. Nothing here asks Rapier
//      where a surface is: the queries (pieceDepth, the checks) use the pieces' own face planes.
//   (World settings, not colliders, also matter: a hull's contacts go wrong when it is under about 0.02 Rapier units
//   across (half-extent), whatever lengthUnit says, so a world of small parts wants more units a metre; and contacts are
//   predicted 0.02 lengthUnit ahead: in a world whose lengthUnit is 1 m, a 2.55 mm cube is held at the mouth of a
//   4.85 mm bore by the speculative contacts with its walls, and falls freely with a prediction of 0.2 mm.)
//
//   hullFaces(points, c)           -> { V: [[x, y, z]] about c, faces: [{ n, k, poly }] } (f64; n.x = k on a face, n outward)
//   rapierFaces(H)                 -> H's faces as Rapier merges them (each with every corner on its boundary)
//   cutCorners(H, planes)          -> [H]: no face on the surface with more than 4 corners as Rapier counts them
//   cutAspect(H, most)             -> [H]: none longer than `most` times its thickness
//   prismPieces(mesh, opts)        -> null (convex, or not a prism) | [{ H, planes }]: a prism cut into its convex pieces
//   colliderPieces(input, opts)    -> { pieces: [H], report }: all of the above, the one entry point
//   meshOf(H)                      -> { vertices: Float32Array, indices: Uint32Array }, outward
//   checkHull(H)                   -> null | what is wrong with it (not closed, not outward, not convex)
//   colliderDescs(R, pieces, opts) -> [ColliderDesc] (one compound when asked), each checked against its piece, each with
//                                    exactVolume (the pieces', in the world's units^3)
//   withDensity(desc, density)     -> desc, its mass density x its exact volume (the mass guard), or Rapier's density
//   pieceDepth(H, p)               -> how far p is inside H (its nearest face's plane), 0 outside
//   keepsVolume(pieces, whole)     -> whether pieces cut from a solid hold its volume (every cut is checked so: a cut that
//                                    does not is refused, or for the cut across a length an error)
import { ConvexHull } from 'three/addons/math/ConvexHull.js';
import { Vector3 } from 'three';

// The rules, each measured or chosen as said above and below.
export const COLLIDER_RULES = Object.freeze({
  faceCorners: 4,          // the most corners of a face Rapier's contacts use (measured)
  mergeAngle: 0.03,        // rad: faces sharing an edge counted as one when within this (chosen: above Rapier's 0.0263)
  aspect: 100,             // longest extent over shortest a piece may have (chosen: a third of the first failure, 300)
  cornerMerge: 1e-5,       // m: corners this close are one, at their mean (chosen: a hundredth of a millimetre)
  volumeTol: 0.25,         // Rapier's volume of a collider against what it was given, relative (chosen: the losses it is
                           // for were 33 % and 100 %, a slender hull's lost corners; Rapier's own merging of faces within
                           // 0.0263 rad, folds it takes as flat, moves the volume it computes with every corner kept, by
                           // 1.45 % on a 7.6 mm wedge and 7.4 % on a 2 mm plate folded 0.01 rad: its mass is set from the
                           // exact volume instead, withDensity)
  slender: 0.02,           // a prism's convex part thinner than this over its length (2 area / longest edge^2) is merged
  mergeGap: 2e-5,          // m: into a neighbour where their hull stands this little off them (chosen: 0.02 mm)
  depth: 8,                // the most rounds of cutting one piece takes (chosen)
  cutPieces: 16,           // the most pieces the 4-corner cut makes of one piece (chosen; past it, faces left uncut, counted:
                           // a fracture piece's many-cornered faces, cut each in turn, made up to 1,879)
  sliver: 0.1,             // no piece the 4-corner cut leaves is thinner than this share of the piece first given (chosen:
                           // cut pieces 15 um and 2 um thick lost 31 % and 68 % of their volume in Rapier)
  pieces: 4096,            // the most pieces one input may become (chosen: past it, over_limit)
  conserve: 2e-6,          // m: a cut's pieces hold the volume of what was cut to within a layer this thick over their
                           // faces, or the cut is refused (chosen: hullFaces' own tolerance, a corner within 2 um of a
                           // face's plane taken onto it. Cuts of flat-faced prisms held 6.4 nm; the lengths of slender
                           // strips twisted 0.5-8 mrad along their length, their long faces warped, 0.32 um, which 0.1 um
                           // refused in 101 of 135; each of the 391 prisms a slice spanning over 180 degrees lost volume
                           // from lost more than this, up to 32 %)
});

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = a => Math.hypot(a[0], a[1], a[2]);
const bad = (msg, extra = {}) => Object.assign(new Error(msg), { code: 'bad_geometry', ...extra });

// ---------------------------------------------------------------- a hull and its faces
// A hull's faces from three.js's quickhull: its triangles (a closed surface, each wound outward) grown into faces, each from
// its largest triangle across shared edges to every neighbour whose corners are within `tol` of its plane (single-precision
// points metres from the origin, and the points quickhull keeps within its tolerance of a face: a sliver triangle's own
// normal says nothing, and one left out was a hole in the face round it); a face's corners are its boundary's, in order
// round its outward normal, but for points
// that touch fewer than three faces: a point on the edge between two faces, or one a face's boundary runs straight
// through, is not a corner (three faces meet at every corner of a convex solid), so neighbouring faces always meet edge
// to edge and the whole is closed. (Earlier, each face's corners came from a 2-D hull of its points: a point on an edge was
// a corner of one face and not of the next, and a convex mesh made of them was not closed.)
// points: [x, y, z, ...] (any array) or [[x, y, z], ...]. tol (m): 2e-6, or a thousandth of the hull's size if that is less.
export function hullFaces(points, c = [0, 0, 0], tol = null) {
  const pts = [];
  if (points.length && Array.isArray(points[0])) for (const p of points) pts.push(new Vector3(p[0] - c[0], p[1] - c[1], p[2] - c[2]));
  else for (let j = 0; j + 2 < points.length; j += 3) pts.push(new Vector3(points[j] - c[0], points[j + 1] - c[1], points[j + 2] - c[2]));
  const empty = { V: [], faces: [] };
  if (pts.length < 4) return empty;
  WORK?.add(pts.length);
  let h; try { h = new ConvexHull().setFromPoints(pts); } catch { return empty; }
  if (h.faces.length < 4) return empty;
  let size = 0; for (const v of h.vertices) size = Math.max(size, v.point.length());
  const T = tol ?? Math.min(2e-6, 1e-3 * size);
  // (the triangles: corners as indices into the hull's points, by identity)
  const ids = new Map(), P = [], id = p => { let i = ids.get(p); if (i === undefined) { ids.set(p, i = P.length); P.push(p); } return i; };
  const tris = h.faces.map(f => { const v = []; let e = f.edge; do { v.push(id(e.head().point)); e = e.next; } while (e !== f.edge && v.length < 64); return { n: f.normal, v, area: f.area }; });
  const edgeTri = new Map(); tris.forEach((t, i) => t.v.forEach((a, j) => edgeTri.set(`${a},${t.v[(j + 1) % t.v.length]}`, i)));
  // (faces grown from the largest triangle left)
  const faceOf = new Int32Array(tris.length).fill(-1), order = tris.map((_, i) => i).sort((a, b) => tris[b].area - tris[a].area), regions = [];
  for (const seed of order) {
    if (faceOf[seed] >= 0) continue;
    const n = tris[seed].n, k = n.dot(P[tris[seed].v[0]]), r = regions.length, list = [seed], stack = [seed];
    faceOf[seed] = r;
    while (stack.length) {
      const t = tris[stack.pop()];
      for (let j = 0; j < t.v.length; j++) {
        const o = edgeTri.get(`${t.v[(j + 1) % t.v.length]},${t.v[j]}`);
        if (o === undefined || faceOf[o] >= 0) continue;
        const u = tris[o];
        if (u.n.dot(n) > 0 && u.v.every(i => Math.abs(n.dot(P[i]) - k) < T)) { faceOf[o] = r; list.push(o); stack.push(o); }
      }
    }
    regions.push(list);
  }
  // (an island of slivers, triangles less than T high whose own normals say nothing (three corners in a row, area 0), that
  // borders one face only and lies in its plane, joins it: left as faces of their own, they were holes in it, its boundary
  // more than one loop, and the hull's faces did not close; a float32 fracture piece of 225 points was so)
  {
    const sliver = t => { let L = 0; for (let j = 0; j < 3; j++) L = Math.max(L, P[t.v[j]].distanceTo(P[t.v[(j + 1) % 3]])); return 2 * t.area <= T * L; };
    const thin = regions.map(list => list.every(ti => sliver(tris[ti]))), seen = new Uint8Array(regions.length);
    const across = r => { const out = new Set(); for (const ti of regions[r]) { const t = tris[ti]; for (let j = 0; j < 3; j++) { const o = edgeTri.get(`${t.v[(j + 1) % 3]},${t.v[j]}`); if (o !== undefined && faceOf[o] !== r) out.add(faceOf[o]); } } return out; };
    for (let r = 0; r < regions.length; r++) {
      if (!thin[r] || seen[r]) continue;
      // (the island: thin regions joined edge to edge; the faces round it)
      const isle = [r], round = new Set(); seen[r] = 1;
      for (let q = 0; q < isle.length; q++) for (const o of across(isle[q])) { if (thin[o] && !seen[o]) { seen[o] = 1; isle.push(o); } else if (!thin[o]) round.add(o); }
      if (round.size !== 1) continue;
      const [R] = round, s0 = tris[regions[R][0]], n = s0.n, k = n.dot(P[s0.v[0]]);
      if (!isle.every(i => regions[i].every(ti => tris[ti].v.every(v => Math.abs(n.dot(P[v]) - k) < T)))) continue;
      for (const i of isle) { for (const ti of regions[i]) { faceOf[ti] = R; regions[R].push(ti); } regions[i] = []; }
    }
  }
  // (each face's boundary: its triangles' edges whose other side is another face's, chained in order)
  const loops = regions.map((list, r) => {
    if (!list.length) return [];
    const next = new Map();
    for (const ti of list) { const t = tris[ti]; for (let j = 0; j < t.v.length; j++) { const a = t.v[j], b = t.v[(j + 1) % t.v.length], o = edgeTri.get(`${b},${a}`); if (o === undefined || faceOf[o] !== r) next.set(a, b); } }
    const start = next.keys().next().value, loop = [];
    for (let a = start, guard = 0; guard <= next.size; guard++) { loop.push(a); a = next.get(a); if (a === start || a === undefined) break; }
    return loop;
  });
  // (corners: points on the boundaries of three faces or more)
  const touches = new Map(); loops.forEach(L => { for (const a of new Set(L)) touches.set(a, (touches.get(a) ?? 0) + 1); });
  const V = [], vi = new Map(), faces = [];
  loops.forEach((L, r) => {
    const poly = L.filter(a => (touches.get(a) ?? 0) >= 3);
    if (poly.length < 3) return;
    // (its normal: the area-weighted mean of its triangles'; its plane through its furthest corner along that)
    let nx = 0, ny = 0, nz = 0; for (const ti of regions[r]) { const t = tris[ti]; nx += t.n.x * t.area; ny += t.n.y * t.area; nz += t.n.z * t.area; }
    const l = Math.hypot(nx, ny, nz), n = [nx / l, ny / l, nz / l];
    const idx = poly.map(a => { let i = vi.get(a); if (i === undefined) { vi.set(a, i = V.length); V.push([P[a].x, P[a].y, P[a].z]); } return i; });
    faces.push({ n, k: Math.max(...idx.map(i => dot(n, V[i]))), poly: idx });
  });
  return faces.length >= 4 ? { V, faces } : empty;
}
// (a counter, { add(n) }, the points made into hulls are counted on while colliderPieces runs: its caller's work)
let WORK = null;
// a hull's corners within `d` of each other taken as one, at their mean (a rounded box's cap has corners 5 um apart where
// its fillets meet its edges, and as 12 corners it held a resting cube at one); `moved`: how far a corner moved (m)
export function mergedHull(H, d = COLLIDER_RULES.cornerMerge) {
  const V = H.V, root = V.map((_, i) => i), find = i => (root[i] === i ? i : (root[i] = find(root[i])));
  // (a grid of cells d across: only corners in the same or a neighbouring cell are compared)
  const cells = new Map(), cell = v => v.map(x => Math.floor(x / d));
  V.forEach((v, i) => { const k = cell(v).join(','); let l = cells.get(k); if (!l) cells.set(k, l = []); l.push(i); });
  V.forEach((v, i) => { const c = cell(v); for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let e = -1; e <= 1; e++) for (const j of cells.get(`${c[0] + a},${c[1] + b},${c[2] + e}`) ?? []) if (j > i && len(sub(v, V[j])) < d) root[find(i)] = find(j); });
  const groups = new Map(); V.forEach((v, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(v); });
  if (groups.size === V.length) return { ...H, moved: 0 };
  let moved = 0;
  const W = [...groups.values()].map(g => { const m = [0, 1, 2].map(e => g.reduce((a, v) => a + v[e], 0) / g.length); for (const v of g) moved = Math.max(moved, len(sub(v, m))); return m; });
  return { ...hullFaces(W.flat()), moved };
}
// a hull's volume (its faces fanned from its first corner)
export function hullVolume(H) {
  if (!H.V.length) return 0;
  const o = H.V[0]; let v = 0;
  for (const f of H.faces) for (let i = 1; i + 1 < f.poly.length; i++) { const a = sub(H.V[f.poly[0]], o), b = sub(H.V[f.poly[i]], o), d = sub(H.V[f.poly[i + 1]], o); v += dot(a, cross(b, d)) / 6; }
  return v;
}
// a hull's surface area
export function hullArea(H) {
  let s = 0;
  for (const f of H.faces) { let a = [0, 0, 0]; const P = f.poly.map(i => H.V[i]); for (let i = 1; i + 1 < P.length; i++) { const c = cross(sub(P[i], P[0]), sub(P[i + 1], P[0])); a = [a[0] + c[0], a[1] + c[1], a[2] + c[2]]; } s += len(a) / 2; }
  return s;
}
// whether pieces cut from a solid of volume `whole` hold that volume: to within a layer COLLIDER_RULES.conserve thick over
// the pieces' faces
export function keepsVolume(pieces, whole) {
  let v = 0, a = 0; for (const K of pieces) { v += hullVolume(K); a += hullArea(K); }
  return whole > 0 && Math.abs(v - whole) <= COLLIDER_RULES.conserve * a;
}
// how far p is inside a hull: its nearest face's plane (0 outside)
export function pieceDepth(H, p) {
  let d = Infinity;
  for (const f of H.faces) { const s = dot(f.n, p) - f.k; if (s >= 0) return 0; d = Math.min(d, -s); }
  return d;
}

// ---------------------------------------------------------------- faces as Rapier counts them
// Faces sharing an edge whose normals are within mergeAngle merged, each merged face's corners every corner on its boundary
// (Rapier's face keeps them all), in order round its normal (their mean, by area).
const MERGE = Math.cos(COLLIDER_RULES.mergeAngle);
export function rapierFaces(H) {
  const { V, faces } = H, root = faces.map((_, i) => i), find = i => (root[i] === i ? i : (root[i] = find(root[i]))), edges = new Map();
  faces.forEach((f, i) => f.poly.forEach((a, j) => { const b = f.poly[(j + 1) % f.poly.length], key = a < b ? `${a},${b}` : `${b},${a}`; if (!edges.has(key)) edges.set(key, []); edges.get(key).push(i); }));
  for (const fs of edges.values()) if (fs.length === 2 && dot(faces[fs[0]].n, faces[fs[1]].n) > MERGE) root[find(fs[0])] = find(fs[1]);
  const groups = new Map(); faces.forEach((f, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(i); });
  const out = [];
  for (const g of groups.values()) {
    if (g.length === 1) { out.push({ ...faces[g[0]], faces: g }); continue; }
    const inG = new Set(g), corners = new Set(), n = [0, 0, 0];
    for (const [key, fs] of edges) if (fs.filter(i => inG.has(i)).length === 1) for (const v of key.split(',')) corners.add(+v);
    for (const i of g) { const P = faces[i].poly.map(j => V[j]); for (let j = 1; j + 1 < P.length; j++) { const cr = cross(sub(P[j], P[0]), sub(P[j + 1], P[0])); for (let e = 0; e < 3; e++) n[e] += cr[e]; } }
    const nn = n.map(x => x / len(n)), a = cross(nn, Math.abs(nn[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]), e1 = a.map(x => x / len(a)), e2 = cross(nn, e1);
    const C = [...corners], m = [0, 1, 2].map(e => C.reduce((s, i) => s + V[i][e], 0) / C.length), ang = i => { const w = sub(V[i], m); return Math.atan2(dot(w, e2), dot(w, e1)); };
    C.sort((i, j) => ang(i) - ang(j));
    out.push({ n: nn, k: Math.max(...C.map(i => dot(nn, V[i]))), poly: C, faces: g });
  }
  return out;
}

// (a convex polytope clipped to m.x <= d: its corners inside or on the plane and where its edges cross it, their hull again)
function clipHull(H, m, d) {
  const { V, faces } = H, s = V.map(v => dot(m, v) - d), pts = V.filter((_, i) => s[i] <= 1e-12), seen = new Set();
  for (const f of faces) for (let i = 0; i < f.poly.length; i++) {
    const a = f.poly[i], b = f.poly[(i + 1) % f.poly.length], key = Math.min(a, b) * 1e7 + Math.max(a, b);
    if (seen.has(key)) continue; seen.add(key);
    if (s[a] < -1e-12 && s[b] > 1e-12 || s[a] > 1e-12 && s[b] < -1e-12) { const t = s[a] / (s[a] - s[b]); pts.push(V[a].map((x, e) => x + (V[b][e] - x) * t)); }
  }
  return pts.length < 4 ? { V: [], faces: [] } : hullFaces(pts.flat());
}
// a face lying on one of the cut planes ({ m, d }: m.x = d), inside the part, not its surface
const onCut = (planes, f) => planes.some(p => Math.abs(Math.abs(dot(p.m, f.n)) - 1) < 1e-9 && Math.abs(f.k - Math.sign(dot(p.m, f.n)) * p.d) < 1e-9);

// A hull cut into convex pieces so that no face of a piece on the hull's surface has more than 4 corners (Rapier's): the
// face of most corners over 4 is cut by parallel planes square to it through its corners, so that between two planes it is
// a strip of 4 corners at most, and the pieces between them fill the hull, overlapping nowhere. Corners within cornerMerge
// of each other along the cut take one plane, at their mean, and every corner of the hull that near a plane is moved onto
// it (a plane for each would leave a piece that thin). The planes' direction is the one, along an edge of the face or square
// to one (of its edges of 0.1 mm or more), that takes the fewest planes, then leaves the widest narrowest strip. Only the
// hull's own flat faces of more than 4 corners are cut (a face Rapier makes of faces within FLAT of each other; a finely
// drawn sphere's faces that Rapier merges, 0.026 rad apart, are not: cut, a 3,000-point ball became 17 slabs) (each piece again until none of them is left, COLLIDER_RULES.depth rounds
// at most): on a curved hull (a lathe's, a sphere's part) the planes also cross its sloping faces, and what they leave of
// them, five corners at most, is not cut again (a resting cube sank into faces of 6 corners or more, not 5); and no hull
// becomes more than COLLIDER_RULES.cutPieces pieces (past that its faces are left as they are, and counted: `uncut`).
// planes: the cuts already made (their faces are inside the part). The result's `moved`: how far a corner was moved onto a
// plane (m).
const FLAT = 0.01;   // rad (chosen: a star knob's top, three faces 0.002 rad apart that Rapier took as one of 8 corners, is cut)
const SLICE_GAP = 1e-3;   // rad: a slice's angle must be under 180 degrees by this (chosen), else it is two
export function cutCorners(H, planes = [], acc = { moved: 0, uncut: 0, made: 1 }, depth = 0, targets = null) {
  const most = COLLIDER_RULES.faceCorners;
  // (a face Rapier takes as one that is flat, its parts' normals within FLAT of its own: a curved surface's faces that
  // Rapier merges, on a finely drawn sphere, are left as they are, and counted)
  const all = rapierFaces(H).filter(f => f.poly.length > most && f.faces.some(i => !onCut(planes, H.faces[i])));
  const over = all.filter(f => f.faces.every(i => dot(H.faces[i].n, f.n) > Math.cos(FLAT)));
  if (depth === 0) acc.curved = (acc.curved ?? 0) + all.length - over.length;
  // (the hull's own faces of more than 4 corners, the only ones cut: their planes)
  if (!targets) targets = over.map(f => ({ n: f.n, k: f.k }));
  const target = f => targets.some(t => dot(t.n, f.n) > 1 - 1e-9 && Math.abs(t.k - f.k) < 1e-7 * (1 + Math.abs(t.k)) + 1e-9);
  const big = over.filter(target).sort((a, b) => b.poly.length - a.poly.length)[0];
  const done = out => Object.assign(out, { moved: acc.moved, uncut: acc.uncut, curved: acc.curved ?? 0, refused: acc.refused ?? 0 });
  if (!big || depth >= COLLIDER_RULES.depth) { if (big) acc.uncut++; return done([H]); }
  const P = big.poly.map(i => H.V[i]), n = big.n, TOL = COLLIDER_RULES.cornerMerge;
  let best = null; const edges = P.map((p, i) => sub(P[(i + 1) % P.length], p)), longest = Math.max(...edges.map(len));
  for (const e of edges) {
    if (!(len(e) >= Math.min(1e-4, longest))) continue;
    const ep = e.map((x, k) => x - n[k] * dot(n, e));
    for (const m0 of [cross(ep, n), ep]) {
      const m = m0.map(x => x / len(m0)), xs = P.map(p => dot(m, p)).sort((a, b) => a - b), lv = [];
      for (const x of xs) { const l = lv[lv.length - 1]; if (l && x - l.last < TOL) { l.sum += x; l.n++; l.last = x; } else lv.push({ sum: x, n: 1, last: x }); }
      const at = lv.map(v => v.sum / v.n), cuts = at.slice(1, -1), gap = Math.min(...at.slice(1).map((x, k) => x - at[k]));
      if (cuts.length && (!best || cuts.length < best.cuts.length || cuts.length === best.cuts.length && gap > best.gap)) best = { m, cuts, gap };
    }
  }
  // (or a fan: planes square to the face through the diagonals from one corner to every second corner after it, so that
  // between two of them the face is a quad (or a triangle): a face whose corners all project apart, a Voronoi piece's,
  // takes as many parallel planes as it has corners less two, and the strips between corners a hundredth of a millimetre
  // apart along them were slivers Rapier could not hold; the fan's wedges are about half as many. Of these and the slices
  // below, the one of fewest pieces is used (in that order when as few), and none that leaves a piece thinner than `sliver`
  // of the piece first given or takes the piece past cutPieces: the face is then left as it is, and counted (uncut))
  const thick0 = acc.base ?? (acc.base = hullExtent(H).thickness);
  const cands = [];
  if (best) {
    let moved = 0;
    const V = H.V.map(v => { const x = dot(best.m, v), d = best.cuts.find(d => Math.abs(x - d) < TOL); if (d === undefined) return v; moved = Math.max(moved, Math.abs(d - x)); return v.map((u, e) => u + best.m[e] * (d - x)); });
    const G = hullFaces(V.flat()), pieces = [];
    for (let i = 0; i <= best.cuts.length; i++) {
      let K = G;
      if (i > 0) K = clipHull(K, best.m.map(x => -x), -best.cuts[i - 1]);
      if (i < best.cuts.length && K.V.length) K = clipHull(K, best.m, best.cuts[i]);
      if (K.V.length >= 4) pieces.push(K);
    }
    cands.push({ pieces, own: best.cuts.map(d => ({ m: best.m, d })), moved, whole: hullVolume(G) });
  }
  const fan = fanCut(P, n);
  if (fan) {
    const pieces = [];
    for (let i = 0; i <= fan.planes.length; i++) {
      let K = H;
      if (i > 0) K = clipHull(K, fan.planes[i - 1].map(x => -x), -dot(fan.planes[i - 1], fan.v0));
      if (i < fan.planes.length && K.V.length) K = clipHull(K, fan.planes[i], dot(fan.planes[i], fan.v0));
      if (K.V.length >= 4) pieces.push(K);
    }
    cands.push({ pieces, own: fan.planes.map(m => ({ m, d: dot(m, fan.v0) })), moved: 0, whole: hullVolume(H) });
  }
  // (or slices round the face's middle: planes square to it through its centre and every second corner, a cake's cuts, each
  // slice's part of the face a quad of the centre and three corners: a finely drawn cylinder's end, 32 corners, whose
  // parallel strips and fan's wedges by its rim were slivers. A slice is what lies between two planes through the centre,
  // which is its wedge only while the wedge's angle is under 180 degrees: past that the two half-spaces meet on the
  // narrower side and leave out the rest (corners crowded to one side of the face, their mean far off its middle, kept 68 %
  // of a prism). So where two rays a corner apart are not under 180 degrees apart (by SLICE_GAP), the corner between them
  // is a ray too: two neighbouring corners always are, seen from inside a convex face.)
  if (P.length >= 5) {
    const c = [0, 1, 2].map(e => P.reduce((a, p) => a + p[e], 0) / P.length), u = P.map(p => sub(p, c));
    const under = (i, j) => dot(cross(u[i], u[j]), n) > Math.sin(SLICE_GAP) * len(u[i]) * len(u[j]);
    const rays = [];
    for (let j = 0; j < P.length; j++) if (j % 2 === 0 || !under(j - 1, (j + 1) % P.length)) rays.push(j);
    const ms = [];
    for (const j of rays) { const m0 = cross(n, u[j]), l = len(m0); if (l > 0) ms.push(m0.map(x => x / l)); }
    if (ms.length >= 3) {
      const pieces = [];
      for (let j = 0; j < ms.length; j++) {
        const a = ms[j], b = ms[(j + 1) % ms.length];
        let K = clipHull(H, a.map(x => -x), -dot(a, c));
        if (K.V.length) K = clipHull(K, b, dot(b, c));
        if (K.V.length >= 4) pieces.push(K);
      }
      cands.push({ pieces, own: ms.map(m => ({ m, d: dot(m, c) })), moved: 0, whole: hullVolume(H) });
    }
  }
  const ok = c => c.pieces.length > 1 && acc.made + c.pieces.length - 1 <= COLLIDER_RULES.cutPieces && c.pieces.every(K => hullExtent(K).thickness >= COLLIDER_RULES.sliver * thick0);
  // (and none whose pieces do not hold the volume of what they were cut from, the hull with its corners moved onto the
  // planes: a cut that loses or adds any is refused, counted (refused), and the next one tried, or none)
  const kept = c => { if (keepsVolume(c.pieces, c.whole)) return true; acc.refused = (acc.refused ?? 0) + 1; return false; };
  const pick = cands.filter(c => ok(c) && kept(c)).sort((a, b) => a.pieces.length - b.pieces.length)[0];
  if (!pick) { acc.uncut++; return done([H]); }
  acc.made += pick.pieces.length - 1; acc.moved = Math.max(acc.moved, pick.moved);
  const out = [];
  for (const K of pick.pieces) out.push(...cutCorners(K, [...planes, ...pick.own], acc, depth + 1, targets));
  return done(out);
}

// (a face's fan: P its corners in order round its normal n; from the corner v0 whose diagonals stand furthest from the
// other corners, the planes square to the face through v0 and every second corner after it, each m (unit) with the corners
// before that diagonal on m.x <= m.v0, in order: { v0, planes: [m] }; null for 4 corners or fewer)
function fanCut(P, n) {
  const N = P.length; if (N <= 4) return null;
  let best = null;
  for (let a = 0; a < N; a++) {
    const v0 = P[a], ms = [];
    for (let j = 2; j < N - 1; j += 2) { const d = sub(P[(a + j) % N], v0), m0 = cross(n, d), l = len(m0); if (!(l > 0)) { ms.length = 0; break; } ms.push(m0.map(x => x / l)); }
    if (!ms.length) continue;
    // (how close a corner comes to a plane it is not on: the thinnest wedge)
    let thin = Infinity;
    ms.forEach((m, k) => { const on = new Set([a, (a + 2 * (k + 1)) % N]); P.forEach((p, i) => { if (!on.has(i)) thin = Math.min(thin, Math.abs(dot(m, sub(p, v0)))); }); });
    if (!best || thin > best.thin) best = { v0, planes: ms, thin };
  }
  return best;
}
// A hull's length and thickness: its longest extent (along the line through its two corners furthest apart) and its
// least width over its faces' normals (a convex body's least width is along a face's normal or between two edges; the
// faces' is the bound used, at most a little more than the least).
export function hullExtent(H) {
  let L = 0, a = null, b = null;
  for (let i = 0; i < H.V.length; i++) for (let j = i + 1; j < H.V.length; j++) { const d = len(sub(H.V[i], H.V[j])); if (d > L) { L = d; a = H.V[i]; b = H.V[j]; } }
  let t = Infinity;
  for (const f of H.faces) { let lo = Infinity; for (const v of H.V) lo = Math.min(lo, dot(f.n, v)); t = Math.min(t, f.k - lo); }
  return { length: L, thickness: t, axis: a ? sub(b, a).map(x => x / (L || 1)) : [1, 0, 0] };
}
// A hull longer than `most` times its thickness cut across its length (square to the line through its furthest corners)
// into equal lengths that are not. planes: as cutCorners' (the new cuts are added to it, returned on each piece).
export function cutAspect(H, most = COLLIDER_RULES.aspect, planes = []) {
  const { length, thickness, axis } = hullExtent(H);
  if (!(thickness > 0) || length / thickness <= most) return [Object.assign(H, { planes })];
  const n = Math.ceil(length / thickness / most), xs = H.V.map(v => dot(axis, v)), lo = Math.min(...xs), hi = Math.max(...xs), out = [];
  if (!(n <= COLLIDER_RULES.pieces)) throw Object.assign(bad(`A piece ${length.toPrecision(3)} m long and ${thickness.toPrecision(3)} m thick would be cut into ${n} lengths, more than ${COLLIDER_RULES.pieces} (COLLIDER_RULES.pieces).`), { code: 'over_limit', hint: 'A piece too thin for its length: drawn thicker, or in shorter pieces.' });
  const cuts = Array.from({ length: n - 1 }, (_, i) => lo + (hi - lo) * (i + 1) / n), own = cuts.map(d => ({ m: axis, d }));
  for (let i = 0; i < n; i++) {
    let K = H;
    if (i > 0) K = clipHull(K, axis.map(x => -x), -cuts[i - 1]);
    if (i < n - 1 && K.V.length) K = clipHull(K, axis, cuts[i]);
    if (K.V.length >= 4) out.push(Object.assign(K, { planes: [...planes, ...own] }));
  }
  if (!keepsVolume(out, hullVolume(H))) throw bad(`A piece ${length.toPrecision(3)} m long and ${thickness.toPrecision(3)} m thick, cut across into ${n} lengths, would not hold its volume (${out.reduce((t, K) => t + hullVolume(K), 0).toPrecision(6)} m^3 of ${hullVolume(H).toPrecision(6)}).`);
  return out;
}

// ---------------------------------------------------------------- a prism that is not convex
// A drawn prism (an extrusion of an outline with notches or holes, its ends perhaps rounded: a T-slot extrusion, a star
// knob) cut into its convex pieces exactly as it is built: its hull would fill its slots and its bore (11.5 mm deep under a
// 40 mm T-slot extrusion's side over its slot, its bore through its whole length). The outline (the section at mid-length)
// is cut at each corner that turns inward, from the corner straight into the material along the corner's own drawn normal
// where the mesh has normals (a drawing that offsets its rounded ends' rings along it keeps the rounding on the cut) or its
// bisector, to the first edge it meets; a hole is joined to the outline by the first of its corners' cuts. Each piece is
// the drawn solid in its polygon along the whole length: the drawn vertices in it, where the drawn edges cross its cuts, and
// where the line along the axis through a corner between two cuts meets the drawn ends; their hull. Two parts that share a
// cut are merged where their hull stands at most mergeGap off them (the slender ones first: thinner than `slender`, 2 area
// over longest edge^2): a cut at each corner of a fillet leaves slivers a hundredth of a millimetre thick.
//   mesh: { vertices, indices, normals? } (normals per vertex, as drawn). opts: { outline: { axis, loops: [[[u, v], ...]] }
//   (the outline when it is known: an extrusion's own; else found from the mesh), slender, mergeGap, work (a counter,
//   { add(n) }: the points made into hulls and the corners and triangles tested counted on it) }
//   -> null (convex, or not a prism) | [{ H (about c), planes: [{ m, d }] (its sides on a cut: m.x = d, m outward) }]
export function prismPieces(mesh, c = [0, 0, 0], opts = {}) {
  const prev = WORK; WORK = opts.work ?? prev;
  try { return prismPieces1(mesh, c, opts); } finally { WORK = prev; }
}
// (what making a prism's pieces takes, besides the points made into hulls: each corner or edge tested against a side, and
// each triangle against each corner between two cuts, at a 512th of a hull's point (chosen, as machine-drawn's SHAPE_WORK
// takes a corner tried))
const TESTED = 1 / 512;
function prismPieces1(mesh, c, opts) {
  const P = mesh.vertices, I = mesh.indices; if (!P || !I || P.length < 18) return null;
  const pr = opts.outline ? outlineOf(opts.outline, mesh, c) : profileOf(mesh, c); if (!pr) return null;
  if (pr.loops.length === 1 && pr.loops[0].every((q, i, L) => turn(L[(i - 1 + L.length) % L.length].p, q.p, L[(i + 1) % L.length].p) > -1e-9)) return null;
  let polys = convexParts(pr.loops); if (!polys) return null;
  polys = mergeParts(polys, opts.slender ?? COLLIDER_RULES.slender, opts.mergeGap ?? COLLIDER_RULES.mergeGap);
  const n = P.length / 3, X = Array.from({ length: n }, (_, i) => [P[i * 3] - c[0], P[i * 3 + 1] - c[1], P[i * 3 + 2] - c[2]]);
  const edges = new Set(); for (let j = 0; j + 2 < I.length; j += 3) for (let e = 0; e < 3; e++) { const a = I[j + e], b = I[j + (e + 1) % 3]; if (a !== b) edges.add(a < b ? a * n + b : b * n + a); }
  const to3 = (u, v, z = 0) => { const x = [0, 0, 0]; x[pr.U] = u; x[pr.V] = v; x[pr.ax] = z; return x; };
  const lo = Math.min(...X.map(x => x[pr.ax])), hi = Math.max(...X.map(x => x[pr.ax]));
  return polys.map(poly => {
    // (its sides as planes along the axis, m outward (right of the side, the material on its left): m.x = d)
    const S = poly.map((q, i) => { const b = poly[(i + 1) % poly.length].p, e = [b[0] - q.p[0], b[1] - q.p[1]], l = Math.hypot(...e), m = to3(e[1] / l, -e[0] / l); return { m, d: dot(m, to3(...q.p)), cut: q.cut }; });
    WORK?.add(((X.length + edges.size) * S.length + poly.filter((q, i) => q.cut && poly[(i - 1 + poly.length) % poly.length].cut).length * I.length / 3) * TESTED);
    // (inside: within 2 um of each wall (single-precision corners metres from the origin) and 10 um of each cut, a corner
    // so near a cut moved onto it)
    const pts = [], within = x => S.every(s => dot(s.m, x) - s.d <= (s.cut ? 1e-5 : 2e-6));
    for (const x of X) if (within(x)) { let y = x; for (const s of S) if (s.cut && Math.abs(dot(s.m, y) - s.d) < 1e-5) { const g = s.d - dot(s.m, y); y = y.map((q, e) => q + s.m[e] * g); } pts.push(y); }
    for (const k of edges) {
      const a = X[Math.floor(k / n)], b = X[k % n];
      for (const s of S) { if (!s.cut) continue; const da = dot(s.m, a) - s.d, db = dot(s.m, b) - s.d; if (da * db >= 0 || Math.abs(da) < 1e-5 || Math.abs(db) < 1e-5) continue; const t = da / (da - db), x = a.map((q, e) => q + (b[e] - q) * t); if (within(x)) pts.push(x); }
    }
    // (a corner between two cuts, inside the material: where the line along the axis through it meets the drawn surface at
    // each end; where it meets none (a mesh's cap not whole), the ends' planes)
    poly.forEach((q, i) => {
      if (!q.cut || !poly[(i - 1 + poly.length) % poly.length].cut) return;
      const [u0, v0] = q.p; let zlo = Infinity, zhi = -Infinity;
      for (let j = 0; j + 2 < I.length; j += 3) {
        const A = X[I[j]], B = X[I[j + 1]], C = X[I[j + 2]], a = [A[pr.U] - u0, A[pr.V] - v0], b = [B[pr.U] - u0, B[pr.V] - v0], cc = [C[pr.U] - u0, C[pr.V] - v0];
        const w0 = b[0] * cc[1] - b[1] * cc[0], w1 = cc[0] * a[1] - cc[1] * a[0], w2 = a[0] * b[1] - a[1] * b[0], sw = w0 + w1 + w2;
        if (Math.abs(sw) < 1e-18 || !(w0 / sw >= -1e-9 && w1 / sw >= -1e-9 && w2 / sw >= -1e-9)) continue;
        const z = (w0 * A[pr.ax] + w1 * B[pr.ax] + w2 * C[pr.ax]) / sw; zlo = Math.min(zlo, z); zhi = Math.max(zhi, z);
      }
      const mid = (lo + hi) / 2;
      pts.push(to3(u0, v0, zlo < mid ? zlo : lo), to3(u0, v0, zhi > mid ? zhi : hi));
    });
    return { H: mergedHull(hullFaces(pts.flat())), planes: S.filter(s => s.cut).map(({ m, d }) => ({ m, d })) };
  }).filter(p => p.H.V.length >= 4);
}
const turn = (a, p, b) => { const u = [p[0] - a[0], p[1] - a[1]], w = [b[0] - p[0], b[1] - p[1]]; return (u[0] * w[1] - u[1] * w[0]) / (Math.hypot(...u) * Math.hypot(...w)); };
// (an outline given: loops of [u, v] in the plane square to `axis` (0, 1, 2), each turned so the material is on its left,
// each corner's normal from the mesh's drawn normals where a vertex lies on it at mid-length, else none: the bisector)
function outlineOf({ axis, loops }, mesh, c) {
  const U = (axis + 1) % 3, V = (axis + 2) % 3, area = L => L.reduce((s, p, i) => { const r = L[(i + 1) % L.length]; return s + (p[0] * r[1] - r[0] * p[1]) / 2; }, 0);
  const A = loops.map(area), outer = A.map(Math.abs).indexOf(Math.max(...A.map(Math.abs)));
  const L = loops.map((l, i) => ((i === outer) === (A[i] > 0) ? l : [...l].reverse()).map(p => ({ p: [p[0] - c[U], p[1] - c[V]], n: null })));
  return { ax: axis, U, V, loops: L };
}
// (the outline from the mesh: the prism's axis is the coordinate with the fewest values, its rings, 8 at most; a prism's
// two rings either side of the middle are one outline; the section's loops each with the material on its left, each corner
// with its drawn normal (the side's, in the plane))
function profileOf(mesh, c) {
  const P = mesh.vertices, I = mesh.indices, N = mesh.normals, n = P.length / 3, q7 = x => Math.round(x * 1e7);
  if (!N) return null;
  let ax = -1, few = Infinity;
  for (let e = 0; e < 3; e++) { const s = new Set(); for (let j = e; j < P.length; j += 3) s.add(q7(P[j] - c[e])); if (s.size < few) { few = s.size; ax = e; } }
  if (few > 8) return null;
  const U = (ax + 1) % 3, V = (ax + 2) % 3;
  let zmin = Infinity, zmax = -Infinity; for (let j = ax; j < P.length; j += 3) { zmin = Math.min(zmin, P[j] - c[ax]); zmax = Math.max(zmax, P[j] - c[ax]); }
  const mid = (zmin + zmax) / 2;
  const zs = [...new Set(Array.from({ length: n }, (_, i) => q7(P[i * 3 + ax] - c[ax])))], below = Math.max(...zs.filter(z => z < mid * 1e7)), above = Math.min(...zs.filter(z => z > mid * 1e7));
  const ring = z => new Set(Array.from({ length: n }, (_, i) => i).filter(i => q7(P[i * 3 + ax] - c[ax]) === z).map(i => `${q7(P[i * 3 + U] - c[U])},${q7(P[i * 3 + V] - c[V])}`));
  if (!isFinite(below) || !isFinite(above)) return null;
  const rb = ring(below), ra = ring(above);
  if (rb.size !== ra.size || [...rb].some(k => !ra.has(k))) return null;
  const key = i => `${q7(P[i * 3] - c[0])},${q7(P[i * 3 + 1] - c[1])},${q7(P[i * 3 + 2] - c[2])}`, at = i => [P[i * 3] - c[0], P[i * 3 + 1] - c[1], P[i * 3 + 2] - c[2]];
  const pts = new Map(), link = new Map(), crossing = (i, j) => {
    const ki = key(i), kj = key(j), k = ki < kj ? ki + '|' + kj : kj + '|' + ki;
    if (!pts.has(k)) {
      const a = ki < kj ? at(i) : at(j), b = ki < kj ? at(j) : at(i), t = (mid - a[ax]) / (b[ax] - a[ax]), side = Math.hypot(b[U] - a[U], b[V] - a[V]) < 1e-9, nn = side ? [N[i * 3 + U], N[i * 3 + V]] : null;
      pts.set(k, { p: [a[U] + (b[U] - a[U]) * t, a[V] + (b[V] - a[V]) * t], n: nn && Math.hypot(...nn) > 0.5 ? nn.map(x => x / Math.hypot(...nn)) : null });
    }
    return k;
  };
  for (let j = 0; j + 2 < I.length; j += 3) {
    const v = [I[j], I[j + 1], I[j + 2]], s = v.map(i => P[i * 3 + ax] - c[ax] - mid), ks = [];
    for (let e = 0; e < 3; e++) if (s[e] < 0 !== s[(e + 1) % 3] < 0) ks.push(crossing(v[e], v[(e + 1) % 3]));
    if (ks.length !== 2 || ks[0] === ks[1]) continue;
    for (const [x, y] of [[ks[0], ks[1]], [ks[1], ks[0]]]) { if (!link.has(x)) link.set(x, new Set()); link.get(x).add(y); }
  }
  const left = new Set(link.keys()), loops = [];
  while (left.size) {
    const s = left.values().next().value, L = [s]; left.delete(s); let prev = null, cur = s;
    for (;;) { const nx = [...link.get(cur)].find(k => k !== prev && left.has(k)); if (!nx) break; L.push(nx); left.delete(nx); prev = cur; cur = nx; }
    if (L.length < 3 || !link.get(cur).has(s)) return null;
    loops.push(L.map(k => pts.get(k)));
  }
  // (a point on the line between its two neighbours, within 10 nm: a side's two triangles' crossings, not a corner)
  const clean = L => { let out = L; for (let k = 0; k < 3; k++) out = out.filter((q, i) => { const a = out[(i - 1 + out.length) % out.length].p, b = out[(i + 1) % out.length].p, p = q.p; return Math.abs((p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0])) / Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-8; }); return out; };
  const area = L => L.reduce((s, q, i) => { const r = L[(i + 1) % L.length]; return s + (q.p[0] * r.p[1] - r.p[0] * q.p[1]) / 2; }, 0);
  const cl = loops.map(clean), A = cl.map(area), outer = A.map(Math.abs).indexOf(Math.max(...A.map(Math.abs)));
  if (cl.some(L => L.some(q => !q.n))) return null;
  return { ax, U, V, loops: cl.map((L, i) => ((i === outer) === (A[i] > 0) ? L : [...L].reverse())) };
}
// (the outline cut into convex polygons: [[{ p, cut (the edge from it to the next is a cut) }]]; a corner turning inward
// (right, the material on the left) is cut from along -n, or where -n is not inside its corner (a corner a cut already
// split, or no drawn normal), along its corner's bisector; the cut runs to the first edge it meets (a corner within 1 nm of
// where it meets is met), and splits its loop in two or joins two loops)
function convexParts(loops) {
  const regions = [loops.map(L => L.map(q => ({ p: q.p, n: q.n, cut: false })))], out = [];
  for (let guard = 0; regions.length && guard < 10000; guard++) {
    const R = regions.pop();
    let li = -1, i = -1;
    for (let a = 0; a < R.length && li < 0; a++) for (let b = 0; b < R[a].length; b++) { const L = R[a]; if (turn(L[(b - 1 + L.length) % L.length].p, L[b].p, L[(b + 1) % L.length].p) < -1e-9) { li = a; i = b; break; } }
    if (li < 0) { if (R.length === 1) out.push(R[0]); else return null; continue; }
    const L = R[li], v = L[i], pv = L[(i - 1 + L.length) % L.length].p, nv = L[(i + 1) % L.length].p;
    const din = [v.p[0] - pv[0], v.p[1] - pv[1]], dout = [nv[0] - v.p[0], nv[1] - v.p[1]], ln = x => Math.hypot(...x);
    let d = v.n ? [-v.n[0], -v.n[1]] : null;
    if (!d || !((din[0] * d[1] - din[1] * d[0]) > 0 && (dout[0] * d[1] - dout[1] * d[0]) > 0)) { const a = din.map(x => -x / ln(din)), b = dout.map(x => x / ln(dout)); d = [-(a[0] + b[0]), -(a[1] + b[1])]; if (ln(d) < 1e-12) d = [-din[1], din[0]]; }
    d = d.map(x => x / ln(d));
    let best = null;
    R.forEach((K, lj) => K.forEach((A, j) => {
      if (lj === li && (j === i || (j + 1) % K.length === i)) return;
      const a = A.p, b = K[(j + 1) % K.length].p, e = [b[0] - a[0], b[1] - a[1]], den = d[0] * e[1] - d[1] * e[0]; if (Math.abs(den) < 1e-18) return;
      const w = [a[0] - v.p[0], a[1] - v.p[1]], t = (w[0] * e[1] - w[1] * e[0]) / den, s = (w[0] * d[1] - w[1] * d[0]) / den;
      if (t > 1e-9 && s > -1e-9 && s < 1 + 1e-9 && (!best || t < best.t - 1e-12)) best = { t, lj, j, s };
    }));
    if (!best) return null;
    const K = R[best.lj], el = ln([K[(best.j + 1) % K.length].p[0] - K[best.j].p[0], K[(best.j + 1) % K.length].p[1] - K[best.j].p[1]]);
    let k;
    if (best.s * el < 1e-9) k = best.j; else if ((1 - best.s) * el < 1e-9) k = (best.j + 1) % K.length;
    else { K.splice(best.j + 1, 0, { p: [v.p[0] + d[0] * best.t, v.p[1] + d[1] * best.t], n: null, cut: K[best.j].cut }); k = best.j + 1; if (best.lj === li && k <= i) i++; }
    const copy = q => ({ ...q });
    if (best.lj === li) {
      const M = R[li], A = [], B = [];
      for (let x = i; ; x = (x + 1) % M.length) { A.push(copy(M[x])); if (x === k) break; }
      for (let x = k; ; x = (x + 1) % M.length) { B.push(copy(M[x])); if (x === i) break; }
      A[A.length - 1].cut = true; B[B.length - 1].cut = true;
      const others = R.filter((_, x) => x !== li), inside = (poly, q) => { let c = false; for (let a = 0, b = poly.length - 1; a < poly.length; b = a++) { const pa = poly[a].p, pb = poly[b].p; if ((pa[1] > q[1]) !== (pb[1] > q[1]) && q[0] < pa[0] + (pb[0] - pa[0]) * (q[1] - pa[1]) / (pb[1] - pa[1])) c = !c; } return c; };
      regions.push([A, ...others.filter(H => inside(A, H[0].p))], [B, ...others.filter(H => !inside(A, H[0].p))]);
    } else {
      const M = R[li], Q = R[best.lj], J = [];
      for (let x = 0; x <= M.length; x++) J.push(copy(M[(i + x) % M.length]));
      J[J.length - 1].cut = true;
      for (let x = 0; x <= Q.length; x++) J.push(copy(Q[(k + x) % Q.length]));
      J[J.length - 1].cut = true;
      regions.push([J, ...R.filter((_, x) => x !== li && x !== best.lj)]);
    }
  }
  return regions.length ? null : out;
}
// (parts merged: two parts that share a cut whose union's hull stands at most `gap` off the union become that hull (a cut
// at a fillet's corner, a notch shallower than the gap: nothing a contact can tell), the slender ones (thinner than
// `slender`: 2 area / longest edge^2) first, each across its longest cut edge first; the merged part's edges on the outline
// are the outline's, its cut edges those of the two that are still cuts)
function mergeParts(polys, slender, gap) {
  if (!(gap > 0)) return polys;
  const area = P => P.reduce((s, q, i) => { const r = P[(i + 1) % P.length].p; return s + (q.p[0] * r[1] - r[0] * q.p[1]) / 2; }, 0);
  const longest = P => Math.max(...P.map((q, i) => Math.hypot(P[(i + 1) % P.length].p[0] - q.p[0], P[(i + 1) % P.length].p[1] - q.p[1])));
  const thin = P => 2 * Math.abs(area(P)) / longest(P) ** 2;
  const same = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9;
  const list = polys.map(P => P.map(q => ({ ...q })));
  for (let round = 0, merged = true; merged && round < 4 * list.length; round++) {
    merged = false;
    const order = list.map((A, a) => ({ a, t: thin(A) })).sort((x, y) => (x.t < slender) === (y.t < slender) ? x.a - y.a : x.t < slender ? -1 : 1).map(x => x.a);
    for (const a of order) {
      if (merged) break;
      const A = list[a];
      const cand = [];
      A.forEach((q, i) => { if (!q.cut) return; const u = q.p, v = A[(i + 1) % A.length].p; list.forEach((B, b) => { if (b === a) return; B.forEach((r, j) => { if (r.cut && same(r.p, v) && same(B[(j + 1) % B.length].p, u)) cand.push({ b, i, j, l: Math.hypot(v[0] - u[0], v[1] - u[1]) }); }); }); });
      cand.sort((x, y) => y.l - x.l);
      for (const { b, i, j } of cand) {
        // (A from v round to u, then B on from u to v: u's edge out is B's, not the cut between them)
        const B = list[b], U = [];
        for (let x = 1; x < A.length; x++) U.push(A[(i + x) % A.length]);
        U.push({ ...A[i], cut: B[(j + 1) % B.length].cut });
        for (let x = 2; x < B.length; x++) U.push(B[(j + x) % B.length]);
        // (their union's hull, and how far it stands off the union: each corner of the union off the hull's boundary)
        const H = hullOf2(U); if (!H) continue;
        let off = 0; for (const q of U) { let d = Infinity; for (let x = 0; x < H.length; x++) { const p0 = H[x].p, p1 = H[(x + 1) % H.length].p, e = [p1[0] - p0[0], p1[1] - p0[1]], l = Math.hypot(...e); d = Math.min(d, Math.abs((q.p[0] - p0[0]) * e[1] - (q.p[1] - p0[1]) * e[0]) / l); } off = Math.max(off, d); }
        if (off > gap) continue;
        list[a] = H; list.splice(b, 1); merged = true; break;
      }
    }
  }
  return list;
}
// (a 2-D convex hull of polygon corners, counter-clockwise, corners on a straight run of it kept (a corner where another
// cut ends on this one's edge), each keeping its cut flag (the edge from it); null if flat)
function hullOf2(Q) {
  const P = [...Q].sort((a, b) => a.p[0] - b.p[0] || a.p[1] - b.p[1]);
  const cr = (o, a, b) => (a.p[0] - o.p[0]) * (b.p[1] - o.p[1]) - (a.p[1] - o.p[1]) * (b.p[0] - o.p[0]);
  const chain = list => { const out = []; for (const p of list) { while (out.length >= 2 && cr(out[out.length - 2], out[out.length - 1], p) < -1e-18) out.pop(); out.push(p); } return out; };
  const lo = chain(P), hi = chain([...P].reverse()), H = [...lo.slice(0, -1), ...hi.slice(0, -1)];
  if (H.length < 3) return null;
  // (an edge of the hull is what it was where its two ends were joined in the union; one that spans corners the hull left
  // out stands over the outline (the gap merging allows), not a cut)
  return H.map((q, i) => { const r = H[(i + 1) % H.length], k = Q.indexOf(q); return { ...q, cut: Q[(k + 1) % Q.length] === r ? !!q.cut : false }; });
}

// ---------------------------------------------------------------- the one entry point
// input: { points } (a convex piece: the hull of them) | { hull: H } | { mesh: { vertices, indices, normals? }, outline? }
// (a prism that may not be convex: cut into its pieces; any other mesh, its hull). opts: { c (the point the pieces are
// about, default [0, 0, 0]), aspect (COLLIDER_RULES.aspect; 0: no cut), corners (true: the 4-corner cut), slender,
// mergeGap, most (pieces, COLLIDER_RULES.pieces), work (a counter, { add(n) }: the points made into hulls as it cuts, and a
// prism's tests, counted on it; the hull of the points given is the caller's to count) }
// -> { pieces: [H], report: { from: 'hull' | 'prism', pieces, cornerCuts, aspectCuts, uncut (faces of over 4 corners left
//      as they are: cutPieces reached), curved (faces of over 4 corners Rapier makes of a curved surface's, not cut),
//      refused (4-corner cuts tried and refused, their pieces not holding the volume cut), moved (corners moved, m), volume,
//      thinnest (the least thickness of a piece, m), aspect (the most) } }
export function colliderPieces(input, opts = {}) {
  const prev = WORK; WORK = opts.work ?? prev;
  try { return colliderPieces1(input, opts); } finally { WORK = prev; }
}
function colliderPieces1(input, opts) {
  const c = opts.c ?? [0, 0, 0], most = opts.most ?? COLLIDER_RULES.pieces, aspect = opts.aspect ?? COLLIDER_RULES.aspect;
  let base = null, from = 'hull';
  if (input.mesh && input.mesh.indices?.length) {
    const pp = prismPieces(input.mesh, c, { outline: input.outline, slender: opts.slender, mergeGap: opts.mergeGap });
    if (pp) { base = pp.map(p => Object.assign(p.H, { planes: p.planes })); from = 'prism'; }
  }
  if (!base) {
    // (the hull of what is given is the caller's to count, as it counts the points it gives (a machine's hullPoints); what
    // cutting it makes is counted here)
    const w = WORK; WORK = null;
    let H; try { H = input.hull ?? mergedHull(hullFaces(input.points ?? input.mesh?.vertices ?? [], c)); } finally { WORK = w; }
    if (!H.V.length) throw bad('A piece has no convex hull: its points are flat, on a line, or fewer than four.');
    base = [Object.assign(H, { planes: [] })];
  }
  const acc = { moved: base.reduce((m, H) => Math.max(m, H.moved ?? 0), 0), uncut: 0, curved: 0, refused: 0, made: 1, base: Math.min(...base.map(H => hullExtent(H).thickness)) };
  let cornerCuts = 0, aspectCuts = 0, out = [];
  const push = list => { out.push(...list); if (out.length > most) throw Object.assign(bad(`A piece makes more than ${most} colliders (COLLIDER_RULES.pieces).`), { code: 'over_limit', hint: 'A simpler piece: fewer corners on its faces, or not so long and thin.' }); };
  for (const H of base) {
    // (the aspect cut first, so a long strip is cut across; then the 4-corner cut of each length; a length the 4-corner cut
    // left long and thin is cut across again, once)
    const lengths = aspect > 0 ? cutAspect(H, aspect, H.planes) : [H];
    if (lengths.length > 1) aspectCuts += lengths.length - 1;
    for (const K of lengths) {
      const cut = opts.corners === false ? [K] : cutCorners(K, K.planes ?? [], acc);
      if (cut.length > 1) cornerCuts += cut.length - 1;
      for (const J of cut) { const again = aspect > 0 ? cutAspect(J, aspect, J.planes ?? K.planes ?? []) : [J]; if (again.length > 1) aspectCuts += again.length - 1; push(again); }
    }
  }
  let volume = 0, thinnest = Infinity, worst = 0;
  for (const H of out) { volume += hullVolume(H); const e = hullExtent(H); thinnest = Math.min(thinnest, e.thickness); worst = Math.max(worst, e.length / e.thickness); }
  return { pieces: out, report: { from, pieces: out.length, cornerCuts, aspectCuts, uncut: acc.uncut, curved: acc.curved, refused: acc.refused, moved: acc.moved, volume, thinnest, aspect: worst } };
}

// ---------------------------------------------------------------- to Rapier
// a hull's faces as triangles, wound outward (each face's corners are in order round its outward normal)
export function meshOf(H, scale = 1, shift = [0, 0, 0]) {
  const idx = []; for (const f of H.faces) for (let i = 1; i + 1 < f.poly.length; i++) idx.push(f.poly[0], f.poly[i], f.poly[i + 1]);
  const vertices = new Float32Array(H.V.length * 3); H.V.forEach((v, i) => { vertices[i * 3] = (v[0] + shift[0]) * scale; vertices[i * 3 + 1] = (v[1] + shift[1]) * scale; vertices[i * 3 + 2] = (v[2] + shift[2]) * scale; });
  return { vertices, indices: Uint32Array.from(idx) };
}
// what is wrong with a hull as a convex mesh: an edge not used twice (not closed), a face wound inward (its triangles'
// normals against its own), a corner outside a face's plane by more than tol (2 um, as hullFaces takes a face's points;
// at most a thousandth of the hull's size) and a millionth of its size (not convex), no volume; null when nothing is
export function checkHull(H, tol = 2e-6) {
  if (!H?.V?.length || H.faces.length < 4) return 'it has fewer than four faces';
  const E = new Map();
  for (const f of H.faces) for (let i = 0; i < f.poly.length; i++) { const a = f.poly[i], b = f.poly[(i + 1) % f.poly.length], k = `${a},${b}`; if (E.has(k)) return `the edge ${a}-${b} is used twice the same way (faces wound unlike)`; E.set(k, 1); }
  for (const k of E.keys()) { const [a, b] = k.split(','); if (!E.has(`${b},${a}`)) return `the edge ${a}-${b} has one face (it is not closed)`; }
  let size = 0; for (const v of H.V) size = Math.max(size, len(v));
  for (const f of H.faces) {
    const P = f.poly.map(i => H.V[i]); let a = [0, 0, 0];
    for (let i = 1; i + 1 < P.length; i++) { const cr = cross(sub(P[i], P[0]), sub(P[i + 1], P[0])); a = [a[0] + cr[0], a[1] + cr[1], a[2] + cr[2]]; }
    if (!(dot(a, f.n) > 0)) return 'a face is wound inward (its corners turn against its normal)';
    for (const v of H.V) if (dot(f.n, v) - f.k > Math.min(tol, 1e-3 * size) + 1e-6 * size) return 'a corner stands outside a face (it is not convex)';
  }
  if (!(hullVolume(H) > 0)) return 'it has no volume';
  return null;
}
// a scratch world per Rapier module, to read back what Rapier made of a collider (its volume)
const scratch = new WeakMap();
function rapierVolume(R, desc) {
  let w = scratch.get(R); if (!w) scratch.set(R, w = new R.World({ x: 0, y: 0, z: 0 }));
  const col = w.createCollider(desc), v = col.volume(); w.removeCollider(col, false);
  return v;
}
// Rapier's collider descriptions of a piece's convex pieces (hulls about the piece's point `at`, m), in a world K units a
// metre about O (m): each its own faces as a convex mesh (Rapier's hull of them where it will not take them), checked
// first (checkHull) and after (Rapier's volume against the piece's, COLLIDER_RULES.volumeTol): what Rapier would make
// wrongly is an error. opts: { scale (K, 1), origin (O, [0, 0, 0]), at ([0, 0, 0]), compound (true: one collider, a
// compound of the pieces, when there are several), place (true: each piece's corners about its own centre, single
// precision keeping its millimetres far from the origin, and the collider placed at (centre + at - O) K by translation;
// false: the corners (or a compound's parts) where they are in the caller's frame, (V + at - O) K, and the caller places
// the collider: a machine's shape, set at its place and turn in its body), check (true) }
// -> [ColliderDesc], with .volumes (each piece's, m^3) and .worst (the largest relative volume difference found)
export function colliderDescs(R, pieces, opts = {}) {
  const K = opts.scale ?? 1, O = opts.origin ?? [0, 0, 0], at = opts.at ?? [0, 0, 0], shift = [at[0] - O[0], at[1] - O[1], at[2] - O[2]], check = opts.check !== false;
  const inFrame = opts.place === false, compound = opts.compound !== false && pieces.length > 1;
  let worst = 0;
  const made = pieces.map((H, j) => {
    if (check) { const why = checkHull(H); if (why) throw bad(`Collider piece ${j} is not a convex mesh Rapier can take: ${why}.`, { piece: j }); }
    // (about its own centre, so single-precision corners keep their millimetres far from the origin, placed by translation
    // or as a compound's part; in the caller's frame only for one piece that frame holds to within ROUNDING of its volume)
    const m = H.V.reduce((a, v) => [a[0] + v[0] / H.V.length, a[1] + v[1] / H.V.length, a[2] + v[2] / H.V.length], [0, 0, 0]);
    let mesh = meshOf(H, K, m.map(x => -x)), centre = m.map((x, k) => (x + shift[k]) * K), own = true;
    if (inFrame && !compound) {
      const f = meshOf(H, K, shift);
      if (Math.abs(meshVolume(f) - meshVolume(mesh)) <= ROUNDING * Math.abs(meshVolume(mesh))) { mesh = f; centre = [0, 0, 0]; own = false; }
    }
    // (what Rapier is given is single precision: its volume is that mesh's, and Rapier's collider is checked against it)
    const { vertices, indices } = mesh, want = meshVolume(mesh);
    let desc = R.ColliderDesc.convexMesh(vertices, indices), kind = 'mesh';
    const off = d => { if (!d) return Infinity; const v = rapierVolume(R, d); return Math.abs(v - want) / want; };
    let e = check ? off(desc) : 0;
    if (!(e <= COLLIDER_RULES.volumeTol)) { const d2 = R.ColliderDesc.convexHull(vertices), e2 = check ? off(d2) : 0; if (e2 < e) { desc = d2; e = e2; kind = 'hull'; } }
    if (!desc || (check && !(e <= COLLIDER_RULES.volumeTol))) throw bad(`Rapier makes collider piece ${j} with ${desc ? `${(e * 100).toPrecision(3)} % of its volume off` : 'nothing'} (${hullExtent(H).length.toPrecision(3)} m long, ${hullExtent(H).thickness.toPrecision(3)} m thick).`, { piece: j, hint: 'A piece too thin for Rapier\'s single precision: drawn thicker, or cut (colliderPieces cuts what is longer than COLLIDER_RULES.aspect times its thickness).' });
    worst = Math.max(worst, e);
    return { desc, kind, vertices, indices, centre, own, volume: hullVolume(H) };
  });
  let out;
  // (a compound: several pieces, or one about its own centre in a caller's frame)
  if (compound || (inFrame && made[0]?.own)) {
    const shapes = made.map(p => (p.kind === 'mesh' ? new R.ConvexPolyhedron(p.vertices, p.indices) : new R.ConvexPolyhedron(p.vertices, null)));
    out = [R.ColliderDesc.compound(shapes, made.map(p => ({ x: p.centre[0], y: p.centre[1], z: p.centre[2] })), made.map(() => ({ x: 0, y: 0, z: 0, w: 1 })))];
  } else out = made.map(p => (inFrame ? p.desc : p.desc.setTranslation(p.centre[0], p.centre[1], p.centre[2])));
  // (the mass guard: each collider's exact volume, the pieces' own, for its mass: Rapier's polyhedron of a piece whose faces
  // it merges within 0.0263 rad holds a volume off by up to 13.6 % (a destruction example's piece, every corner kept), and
  // a mass from density and that volume with it; a caller sets the mass from this instead: massOf)
  if (out.length === 1) out[0].exactVolume = made.reduce((t, p) => t + p.volume, 0) * K ** 3;
  else out.forEach((d, j) => { d.exactVolume = made[j].volume * K ** 3; });
  return Object.assign(out, { volumes: made.map(p => p.volume), worst });
}
// a collider's mass from its density (kg/m^3, or per unit^3 in a scaled world) and its exact volume where the builder made
// it (colliderDescs' exactVolume), else Rapier's (setDensity): the desc
export const withDensity = (desc, density) => (desc.exactVolume > 0 ? desc.setMass(density * desc.exactVolume) : desc.setDensity(density));
// (a closed mesh's volume, its single-precision corners taken as they are, in double precision)
function meshVolume({ vertices: v, indices: t }) {
  let s = 0;
  for (let i = 0; i < t.length; i += 3) {
    const a = t[i] * 3, b = t[i + 1] * 3, c = t[i + 2] * 3;
    s += v[a] * (v[b + 1] * v[c + 2] - v[b + 2] * v[c + 1]) - v[a + 1] * (v[b] * v[c + 2] - v[b + 2] * v[c]) + v[a + 2] * (v[b] * v[c + 1] - v[b + 1] * v[c]);
  }
  return s / 6;
}
// (how much of a piece's volume single precision may take away in the caller's frame before it is made about its own centre)
const ROUNDING = 1e-5;
