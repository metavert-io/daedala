// What a machine's bodies look like, and what they collide as: one source. A body's `draw` is a list of pieces, each a
// primitive or a mesh in the body's frame; `drawnGeometry(piece)` makes the three.js geometry a page draws, and
// `drawnColliders(piece, kind)` the colliders the machine op simulates, from the same numbers, so what you see is what
// collides and a part drawn but forgotten in the physics cannot happen.
//
// A piece: one of
//   box: [hx, hy, hz]                         half extents
//   roundBox: [hx, hy, hz, r]                 half extents of the whole (rounding included), rounded by r
//   sphere: r                                 (phi: [start, length], theta: [start, length] in radians for part of one)
//   cylinder: [halfHeight, r] or [halfHeight, rTop, rBottom]   (open: true and thickness: a tube's wall)
//   capsule: [halfHeight, r]    cone: [halfHeight, r]         (along the piece's y; a cone's tip up)
//   torus: [R, r] or [R, r, arc]              a ring about the piece's z (three.js's TorusGeometry)
//   tube: { points: [[x, y, z], ...], radius, smooth (a Catmull-Rom curve through them, true), closed }
//   lathe: { profile: [[r, y], ...] }         turned about the piece's y; a closed outline (from the axis back to it, for a
//                                             solid: a cup's wall and floor in one)
//   extrude: { outline: [[x, y], ...], holes: [[[x, y], ...]], depth }   in the piece's xy, centred on z
//   mesh: { vertices: [x, y, z, ...], indices: [...] }
// and: at, rotate ([x, y, z] degrees about the world's x, then y, then z: the machine's own convention) or quat, segments
// (around; a lathe's colliders take colliderSegments, at most 16 unless it says), material (the machine's: friction, restitution, density), look (a name for the page's own material), mass (kg,
// shared among its colliders by volume), density, collide (true; false: drawn only, a decoration; 'hull': one convex hull
// of it; 'decompose': convex pieces; 'trimesh': as a triangle mesh, for fixed bodies), thickness (an open tube's wall).
//
// Colliders: primitives exactly (a box as a box, a sphere as a ball, a capsule, a cylinder, a cone); a ring and a tube as
// capsules along their centre line; a lathe that is convex as one hull, otherwise its outline cut into convex pieces
// (Hertel and Mehlhorn), each turned sector by sector as the drawing is (the hull of a piece between two of the drawing's
// angles is exactly the drawn solid there); an extrusion as its hull; a mesh as a hull, a set of hulls (split by planes until
// each is nearly convex), or, fixed, a triangle mesh. Every collider is in the body's frame, as the machine takes shapes.
//
// Bounded: checkPiece(piece) says what in a piece is past MACHINE_LIMITS (its segments, rings, radial and the like, a
// lathe's profile, a tube's points, an extrusion's outline and holes, a mesh's size, the points of a piece made into one
// hull, decompose.maxHulls), and the machine op refuses such a piece when the graph is built; drawnColliders checks it too,
// and takes `most`, the colliders it may make, stopping (over_limit) past it, and `work`, a counter ({ add(n) }) shared by
// every piece of a machine, that what making them takes is counted on before it is done (SHAPE_WORK: the points made into
// hulls, the triangles a decomposition cuts, the corners an outline's ear clipping tries). A lathe's pieces and a mesh's
// decomposition count their own work too (loopGuard), for a page that gives no counter.
//
// Plain functions; the module imports three.js for the geometry, so pages and the machine op (Node) share it.
import * as THREE from 'three/webgpu';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { convexHullFaces, hullPlanes, hullDistance } from './hull.js';
import { prismPieces } from './colliders.js';
import { MACHINE_LIMITS, checkPiece } from './machine-limits.js';
import { loopGuard, overLimit } from '../geo/limits.js';
export { convexHullFaces, checkPiece };

const DEG = Math.PI / 180;
// What making colliders takes, in points made into hulls (three.js's quickhull, a few microseconds a point): a triangle cut
// by a decomposition's plane costs about a twentieth of one, a corner tried by ear clipping a five-hundredth
export const SHAPE_WORK = Object.freeze({ hullPoint: 1, triangle: 1 / 16, corner: 1 / 512 });
const qmul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const qaxis = (ax, rad) => { const l = Math.hypot(...ax) || 1, s = Math.sin(rad / 2); return [ax[0] / l * s, ax[1] / l * s, ax[2] / l * s, Math.cos(rad / 2)]; };
const qrot = (q, v) => { const u = [q[0], q[1], q[2]], c = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], t = c(u, v).map(x => x * 2), w = c(u, t); return [v[0] + t[0] * q[3] + w[0], v[1] + t[1] * q[3] + w[1], v[2] + t[2] * q[3] + w[2]]; };
const qnorm = q => { const l = Math.hypot(...q) || 1; return q.map(c => c / l); };
const r6 = v => Math.round(v * 1e6) / 1e6;
// degrees about the world's x, then y, then z (the machine's rotate)
export const eulerQuat = ([x = 0, y = 0, z = 0]) => qmul(qaxis([0, 0, 1], z * DEG), qmul(qaxis([0, 1, 0], y * DEG), qaxis([1, 0, 0], x * DEG)));
export const pieceQuat = p => (p.quat ? qnorm(p.quat) : p.rotate ? eulerQuat(p.rotate) : [0, 0, 0, 1]);
export const PIECE_KINDS = ['box', 'roundBox', 'sphere', 'cylinder', 'capsule', 'cone', 'torus', 'tube', 'lathe', 'extrude', 'mesh'];
export const pieceKind = p => PIECE_KINDS.find(k => p[k] !== undefined) ?? null;


// ---------------------------------------------------------------- the drawing
// the piece's geometry in its own frame (its at and rotation are the mesh's position and quaternion)
export function drawnGeometry(p) {
  const k = pieceKind(p), seg = p.segments;
  switch (k) {
    case 'box': return new THREE.BoxGeometry(p.box[0] * 2, p.box[1] * 2, p.box[2] * 2);
    case 'roundBox': { const [hx, hy, hz, r] = p.roundBox; return copyGeometry(new RoundedBoxGeometry(hx * 2, hy * 2, hz * 2, p.bevelSegments ?? 2, Math.min(r, hx, hy, hz))); }
    case 'sphere': return new THREE.SphereGeometry(p.sphere, seg ?? 24, p.rings ?? Math.max(8, Math.round((seg ?? 24) * 2 / 3)), p.phi?.[0] ?? 0, p.phi?.[1] ?? Math.PI * 2, p.theta?.[0] ?? 0, p.theta?.[1] ?? Math.PI);
    case 'cylinder': { const [hh, a, b] = p.cylinder; return new THREE.CylinderGeometry(a, b ?? a, hh * 2, seg ?? 24, 1, !!p.open); }
    case 'capsule': return new THREE.CapsuleGeometry(p.capsule[1], p.capsule[0] * 2, p.capSegments ?? 4, seg ?? 12);
    case 'cone': return new THREE.ConeGeometry(p.cone[1], p.cone[0] * 2, seg ?? 24);
    case 'torus': return new THREE.TorusGeometry(p.torus[0], p.torus[1], p.radial ?? 8, seg ?? 24, p.torus[2] ?? Math.PI * 2);
    case 'tube': { const t = tubePath(p); return new THREE.TubeGeometry(t.curve, t.n, p.tube.radius, p.radial ?? 6, !!p.tube.closed); }
    case 'lathe': return new THREE.LatheGeometry(p.lathe.profile.map(([r, y]) => new THREE.Vector2(r, y)), seg ?? 32, p.lathe.phiStart ?? 0, p.lathe.phiLength ?? Math.PI * 2);
    case 'extrude': {
      const e = p.extrude, sh = new THREE.Shape(e.outline.map(([x, y]) => new THREE.Vector2(x, y)));
      for (const h of e.holes ?? []) sh.holes.push(new THREE.Path(h.map(([x, y]) => new THREE.Vector2(x, y))));
      const g = new THREE.ExtrudeGeometry(sh, { depth: e.depth, bevelEnabled: !!e.bevel, bevelThickness: e.bevel ?? 0, bevelSize: e.bevel ?? 0, bevelSegments: 1, curveSegments: e.curveSegments ?? 6 });
      g.translate(0, 0, -e.depth / 2);
      return g;
    }
    case 'mesh': {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(p.mesh.vertices), 3));
      if (p.mesh.indices) g.setIndex(Array.from(p.mesh.indices));
      if (p.mesh.uvs) g.setAttribute('uv', new THREE.BufferAttribute(Float32Array.from(p.mesh.uvs), 2));
      g.computeVertexNormals();
      return g;
    }
    default: throw new Error(`A drawn piece has none of ${PIECE_KINDS.join(', ')}: ${JSON.stringify(Object.keys(p))}`);
  }
}
// (an addon's geometry copied into this three.js's own classes: the addons import 'three', a page may have 'three/webgpu')
function copyGeometry(src) {
  const g = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'uv']) { const a = src.getAttribute(name); if (a) g.setAttribute(name, new THREE.BufferAttribute(Float32Array.from(a.array), a.itemSize)); }
  if (src.index) g.setIndex(Array.from(src.index.array));
  for (const gr of src.groups ?? []) g.addGroup(gr.start, gr.count, gr.materialIndex);   // (a box's faces, for a material each)
  return g;
}
// a tube's centre line: the curve the drawing follows, and the points along it the drawing's rings stand at
function tubePath(p) {
  const pts = p.tube.points.map(v => new THREE.Vector3(...v));
  const curve = p.tube.smooth === false ? (() => { const c = new THREE.CurvePath(); for (let i = 1; i < pts.length; i++) c.add(new THREE.LineCurve3(pts[i - 1], pts[i])); return c; })() : new THREE.CatmullRomCurve3(pts, !!p.tube.closed);
  const n = p.segments ?? Math.max(2, (pts.length - 1) * (p.tube.smooth === false ? 1 : 2));
  return { curve, n };
}
// the piece's vertices in its own frame (for hulls)
export function drawnPoints(p) {
  const g = drawnGeometry(p), a = g.getAttribute('position').array, out = [];
  for (let i = 0; i < a.length; i += 3) out.push([a[i], a[i + 1], a[i + 2]]);
  g.dispose?.();
  return out;
}

// ---------------------------------------------------------------- colliders
// a capsule along a-b (in the piece's frame) as a machine shape (capsules stand along y)
function segCapsule(a, b, r) {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], L = Math.hypot(...d);
  if (L < 1e-9) return { sphere: r, at: a.slice() };
  const u = d.map(v => v / L), c = u[1], ax = [u[2], 0, -u[0]], s = Math.hypot(...ax);   // y x u
  const q = s < 1e-9 ? (c > 0 ? [0, 0, 0, 1] : [1, 0, 0, 0]) : qaxis(ax, Math.atan2(s, c));
  return { capsule: [L / 2, r], at: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], quat: q };
}
// (a hull's points, each once: at most MACHINE_LIMITS.hullPoints of them, a hull being one convex piece)
const hullOf = (pts, work = null) => {
  work?.add(pts.length * SHAPE_WORK.hullPoint);
  const seen = new Set(), flat = [];
  for (const v of pts) { const k = v.map(x => Math.round(x * 1e6)).join(','); if (!seen.has(k)) { seen.add(k); flat.push(...v); if (flat.length > 3 * MACHINE_LIMITS.hullPoints) overLimit(`a drawn piece made into one hull has more than ${MACHINE_LIMITS.hullPoints} points (MACHINE_LIMITS.hullPoints)`, 'Fewer segments, rings or outline points: a hull is one convex piece.'); } }
  return { hull: flat.map(r6) };
};

// The colliders a piece makes, in the body's frame: [{ box | roundBox | sphere | cylinder | capsule | cone | hull | mesh,
// at, quat, material, density, friction, restitution }] (none when collide is false). kind: the body's ('fixed' allows a
// triangle mesh).
// most: the colliders it may make (MACHINE_LIMITS.colliders); past it, over_limit. work: a counter what making them takes
// is counted on (SHAPE_WORK), or none.
export function drawnColliders(p, kind = 'dynamic', { most = MACHINE_LIMITS.colliders, work = null } = {}) {
  const bad = checkPiece(p); if (bad) throw new Error(bad);
  if (p.collide === false) return [];
  const k = pieceKind(p), mode = p.collide === true || p.collide === undefined ? 'auto' : p.collide, local = [];
  const solid = () => local.push(hullOf(drawnPoints(p), work));
  switch (k) {
    case 'box': local.push({ box: p.box.slice() }); break;
    // (a rounded box as drawn: the hull of its drawn corners. Rapier's round cuboid of the same size stands outside the drawn
    // facets by their sagitta, 0.25-0.51 mm on a 5 mm rounding, and tipped a cube resting on it about its diagonal)
    case 'roundBox': { const [hx, hy, hz, r0] = p.roundBox, r = Math.min(r0, hx, hy, hz); if (r > 0) solid(); else local.push({ box: [hx, hy, hz] }); break; }
    case 'sphere': if ((p.phi?.[1] ?? Math.PI * 2) >= Math.PI * 2 - 1e-6 && (p.theta?.[1] ?? Math.PI) >= Math.PI - 1e-6 && mode !== 'hull') local.push({ sphere: p.sphere }); else solid(); break;
    case 'cylinder': {
      const [hh, a, b0] = p.cylinder, b = b0 ?? a;
      if (p.open) local.push(...openTube(hh, a, b, p.thickness ?? 0.001, p.colliderSegments ?? Math.min(p.segments ?? 24, 24)));
      else if (Math.abs(a - b) < 1e-9 && mode !== 'hull') local.push({ cylinder: [hh, a] });
      else solid();
      break;
    }
    case 'capsule': local.push({ capsule: p.capsule.slice() }); break;
    case 'cone': local.push({ cone: p.cone.slice() }); break;
    case 'torus': {
      const [R, r, arc = Math.PI * 2] = p.torus, n = Math.max(3, Math.round((p.colliderSegments ?? p.segments ?? 24) * arc / (Math.PI * 2)));
      for (let i = 0; i < n; i++) { const a0 = arc * i / n, a1 = arc * (i + 1) / n; local.push(segCapsule([R * Math.cos(a0), R * Math.sin(a0), 0], [R * Math.cos(a1), R * Math.sin(a1), 0], r)); }
      break;
    }
    case 'tube': {
      const t = tubePath(p), r = p.tube.radius;
      let prev = t.curve.getPointAt(0).toArray();
      for (let i = 1; i <= t.n; i++) { const cur = t.curve.getPointAt(i / t.n).toArray(); local.push(segCapsule(prev, cur, r)); prev = cur; }
      break;
    }
    case 'lathe': local.push(...latheColliders(p, mode, most, work)); break;
    // (an extrusion whose outline is convex and has no holes: its hull; otherwise its convex pieces, exactly as drawn
    // (solvers/colliders.js prismPieces): its hull would fill its notches and holes)
    case 'extrude': local.push(...extrudeColliders(p, mode, work)); break;
    case 'mesh': {
      if (mode === 'trimesh' || (mode === 'auto' && kind === 'fixed')) local.push({ mesh: { vertices: Array.from(p.mesh.vertices), indices: Array.from(p.mesh.indices) } });
      else if (mode === 'decompose') for (const h of decomposeMesh(p.mesh.vertices, p.mesh.indices, { ...(p.decompose ?? {}), maxHulls: Math.min(p.decompose?.maxHulls ?? 8, most), work })) local.push(hullOf(h, work));
      else solid();
      break;
    }
    default: throw new Error(`A drawn piece has none of ${PIECE_KINDS.join(', ')}`);
  }
  if (local.length > most) overLimit(`a drawn piece makes ${local.length} colliders, past the ${most} the machine has room for (MACHINE_LIMITS.colliders)`, 'Fewer segments (colliderSegments), a simpler profile, or collide: false on decoration.');
  // into the body's frame: the piece's place and turn, then its own
  const at = p.at ?? [0, 0, 0], q = pieceQuat(p);
  const extra = {}; for (const key of ['material', 'density', 'friction', 'restitution']) if (p[key] !== undefined) extra[key] = p[key];
  return local.map(s => {
    if (s.hull) { const h = s.hull, out = []; for (let i = 0; i < h.length; i += 3) { const v = qrot(q, [h[i], h[i + 1], h[i + 2]]); out.push(r6(v[0] + at[0]), r6(v[1] + at[1]), r6(v[2] + at[2])); } return { hull: out, ...extra }; }
    if (s.mesh) { const v = s.mesh.vertices, out = []; for (let i = 0; i < v.length; i += 3) { const w = qrot(q, [v[i], v[i + 1], v[i + 2]]); out.push(r6(w[0] + at[0]), r6(w[1] + at[1]), r6(w[2] + at[2])); } return { mesh: { vertices: out, indices: s.mesh.indices }, ...extra }; }
    const c = qrot(q, s.at ?? [0, 0, 0]), lq = s.quat ?? [0, 0, 0, 1];
    const { at: _a, quat: _q, ...shape } = s;
    return { ...shape, at: [r6(c[0] + at[0]), r6(c[1] + at[1]), r6(c[2] + at[2])], quat: qnorm(qmul(q, lq)).map(r6), ...extra };
  });
}
// an extrusion's colliders: its hull where its outline is convex with no holes (or collide: 'hull'), else its convex pieces
// (prismPieces: cut at each inward corner, a hole joined to the outline, each piece the drawn solid in its polygon), each a
// hull. A bevelled one is found from its drawing (its rings offset along their normals), a plain one from its outline.
function extrudeColliders(p, mode, work) {
  const e = p.extrude, loops = [e.outline, ...(e.holes ?? [])].map(l => l.map(([x, y]) => [x, y]));
  const plain = !e.holes?.length && convex2(cleanPolygon(e.outline));
  if (mode === 'hull' || plain) return [hullOf(drawnPoints(p), work)];
  const g = drawnGeometry(p), P = Array.from(g.getAttribute('position').array), N = g.getAttribute('normal') ? Array.from(g.getAttribute('normal').array) : null;
  const I = g.index ? Array.from(g.index.array) : Array.from({ length: P.length / 3 }, (_, i) => i);
  g.dispose?.();
  work?.add(P.length / 3 * SHAPE_WORK.hullPoint);
  const pieces = prismPieces({ vertices: P, indices: I, normals: N }, [0, 0, 0], { ...(e.bevel ? {} : { outline: { axis: 2, loops } }), work });
  if (!pieces) return [hullOf(drawnPoints(p), work)];
  return pieces.map(({ H }) => hullOf(H.V, work));
}
// an open tube's wall (a sleeve, a can without ends): a ring of hulls, each a sector of the wall between two of its angles
function openTube(hh, rTop, rBot, t, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const pts = [];
    for (const a of [i / n * Math.PI * 2, (i + 1) / n * Math.PI * 2]) for (const [r, y] of [[rTop, hh], [rBot, -hh], [rTop - t, hh], [rBot - t, -hh]]) pts.push([r * Math.sin(a), y, r * Math.cos(a)]);
    const b = boxOfPoints(pts); out.push({ box: b.half.map(r6), at: b.centre.map(r6), quat: b.quat.map(r6) });
  }
  return out;
}

// ---------------------------------------------------------------- a lathe's convex pieces, as boxes
// (three.js's LatheGeometry puts a profile point (r, y) at (r sin a, y, r cos a))
// The outline is cut into convex pieces; each piece, sector by sector as the drawing turns, is the box that fits it best,
// and a piece whose box stands more than `fit` (2 mm) out of it is cut in two (across its longer side) until it fits.
// Boxes, not hulls: Rapier's ball-against-polyhedron contact lets balls through small flat hulls (a cup's floor a few
// millimetres thick), while a ball against a box is exact.
// (bounded: at most `most` boxes, and the points made into sector hulls counted, at most 2^24 for one lathe)
function latheColliders(p, mode, most = MACHINE_LIMITS.colliders, work = null) {
  const seg = p.segments ?? 32, nc = p.colliderSegments ?? Math.min(seg, 16), phi0 = p.lathe.phiStart ?? 0, phiL = p.lathe.phiLength ?? Math.PI * 2;
  const poly = cleanPolygon(p.lathe.profile.map(([r, y]) => [Math.max(0, r), y])), fit = p.fit ?? 0.002;
  const at = (v, a) => [v[0] * Math.sin(a), v[1], v[0] * Math.cos(a)];
  const angles = Array.from({ length: nc + 1 }, (_, i) => phi0 + phiL * i / nc);
  if (mode === 'hull') { const pts = []; for (const v of poly) for (const a of angles) pts.push(at(v, a)); return [hullOf(pts, work)]; }
  const out = [], spent = loopGuard("a lathe's colliders (points made into sector hulls)", 1 << 24);
  const sectorBoxes = (pc, depth) => {
    const boxes = [];
    for (let i = 0; i < nc; i++) {
      for (let k = 0; k < 2 * pc.length; k++) spent();
      const pts = []; for (const v of pc) for (const a of [angles[i], angles[i + 1]]) pts.push(at(v, a));
      // (two hulls of the sector's points: its box's, and its planes')
      const b = boxOfPoints(pts, work), planes = hullPlanes(pts, work);
      if (planes && depth < 4) {
        // (how far the box stands out of the solid it stands for, at its corners)
        let worst = 0;
        for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) { const c = add3(b.centre, qrot(b.quat, [sx * b.half[0], sy * b.half[1], sz * b.half[2]])); worst = Math.max(worst, hullDistance(planes, c).d); }
        if (worst > fit) return null;
      }
      boxes.push({ box: b.half.map(r6), at: b.centre.map(r6), quat: b.quat.map(r6) });
    }
    return boxes;
  };
  const place = (pc, depth = 0) => {
    const boxes = sectorBoxes(pc, depth);
    if (boxes) { if (out.length + boxes.length > most) overLimit(`a lathe makes more than ${most} colliders, past what the machine has room for (MACHINE_LIMITS.colliders)`, 'Fewer colliderSegments, a simpler profile, or a larger fit.'); out.push(...boxes); return; }
    // cut across the longer side: r or y
    const rs = pc.map(v => v[0]), ys = pc.map(v => v[1]), wr = Math.max(...rs) - Math.min(...rs), wy = Math.max(...ys) - Math.min(...ys);
    const ax = wr >= wy ? 0 : 1, mid = ax === 0 ? (Math.max(...rs) + Math.min(...rs)) / 2 : (Math.max(...ys) + Math.min(...ys)) / 2;
    for (const side of [-1, 1]) { const h = clipHalf(pc, ax, mid, side); if (h.length >= 3) place(h, depth + 1); }
  };
  for (const pc of convexPieces2(poly, work)) place(pc);
  return out;
}
// a convex polygon's part on one side of the line coordinate[ax] = at
function clipHalf(P, ax, at, side) {
  const out = [], inside = v => (v[ax] - at) * side >= 0;
  for (let i = 0; i < P.length; i++) {
    const a = P[i], b = P[(i + 1) % P.length];
    if (inside(a)) out.push(a);
    if (inside(a) !== inside(b)) { const t = (at - a[ax]) / (b[ax] - a[ax]); out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
  }
  return cleanPolygon(out);
}

// ---------------------------------------------------------------- 2D: convex pieces of a simple polygon
const area2 = P => { let s = 0; for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length]; s += a[0] * b[1] - b[0] * a[1]; } return s / 2; };
const cross2 = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
// no repeated or collinear points, counter-clockwise
export function cleanPolygon(P0) {
  let P = [];
  for (const v of P0) if (!P.length || Math.hypot(v[0] - P.at(-1)[0], v[1] - P.at(-1)[1]) > 1e-9) P.push(v);
  if (P.length > 1 && Math.hypot(P[0][0] - P.at(-1)[0], P[0][1] - P.at(-1)[1]) <= 1e-9) P.pop();
  let changed = true;
  while (changed && P.length > 3) { changed = false; for (let i = 0; i < P.length; i++) { const a = P[(i + P.length - 1) % P.length], b = P[i], c = P[(i + 1) % P.length]; if (Math.abs(cross2(a, b, c)) < 1e-12 * Math.max(1e-6, Math.hypot(c[0] - a[0], c[1] - a[1]))) { P.splice(i, 1); changed = true; break; } } }
  if (area2(P) < 0) P.reverse();
  return P;
}
export function convex2(P) { for (let i = 0; i < P.length; i++) if (cross2(P[i], P[(i + 1) % P.length], P[(i + 2) % P.length]) < -1e-14) return false; return true; }
const inTri = (p, a, b, c) => cross2(a, b, p) >= -1e-15 && cross2(b, c, p) >= -1e-15 && cross2(c, a, p) >= -1e-15;
// ear clipping, then Hertel and Mehlhorn: triangles merged across their diagonals while the merge stays convex
export function convexPieces2(P, work = null) {
  P = cleanPolygon(P);
  if (P.length < 3) return [];
  if (convex2(P)) return [P];
  const idx = P.map((_, i) => i), tris = [], step = loopGuard('convex pieces of an outline', 1 << 28);
  let guard = 0;
  while (idx.length > 3 && guard++ < 10000) {
    let cut = false;
    for (let k = 0; k < idx.length; k++) {
      step(); work?.add(idx.length * SHAPE_WORK.corner);
      const i0 = idx[(k + idx.length - 1) % idx.length], i1 = idx[k], i2 = idx[(k + 1) % idx.length];
      if (cross2(P[i0], P[i1], P[i2]) <= 1e-15) continue;
      if (idx.some(j => j !== i0 && j !== i1 && j !== i2 && inTri(P[j], P[i0], P[i1], P[i2]))) continue;
      tris.push([i0, i1, i2]); idx.splice(k, 1); cut = true; break;
    }
    if (!cut) break;   // (a degenerate polygon: what is left becomes one piece)
  }
  if (idx.length >= 3) tris.push(idx.slice());
  // merge across shared edges while convex
  let polys = tris.map(t => t.slice());
  for (let again = true; again;) {
    again = false;
    for (let a = 0; a < polys.length && !again; a++) for (let b = a + 1; b < polys.length && !again; b++) {
      const A = polys[a], B = polys[b];
      step(); work?.add(A.length * (B.length + P.length) * SHAPE_WORK.corner);
      for (let i = 0; i < A.length && !again; i++) {
        const u = A[i], v = A[(i + 1) % A.length], j = B.indexOf(v);
        if (j < 0 || B[(j + 1) % B.length] !== u) continue;
        // A ... u v ...; B ... v u ...: join A's u..v with B's u..v going round B
        const merged = [];
        for (let s = 0; s < A.length; s++) { merged.push(A[(i + 1 + s) % A.length]); if (A[(i + 1 + s) % A.length] === u) break; }
        const ju = B.indexOf(u);
        for (let s = 1; s < B.length - 1; s++) merged.push(B[(ju + s) % B.length]);
        if (convex2(merged.map(m => P[m]))) { polys[a] = merged; polys.splice(b, 1); again = true; }
      }
    }
  }
  return polys.map(pl => pl.map(i => P[i]));
}

// ---------------------------------------------------------------- 3D: a mesh into nearly convex pieces
// Split by planes (across the longest of the three axes through the centre of the vertices, the one that leaves the least
// hull volume) until a piece's volume is within `tolerance` of its hull's, or `maxHulls` is reached. Volumes of a closed
// mesh's pieces by the divergence theorem from a point on the cutting plane (the cap's share is then nothing). Returns lists
// of points, one per hull.
// (bounded: at most MACHINE_LIMITS.maxHulls hulls, a mesh of at most MACHINE_LIMITS.meshTriangles triangles and
// MACHINE_LIMITS.hullPoints points, and the triangles its cuts clip counted, at most 2^26)
export function decomposeMesh(vertices, indices, o = {}) {
  const tol = o.tolerance ?? 0.12, maxHulls = Math.min(o.maxHulls ?? 8, MACHINE_LIMITS.maxHulls), work = o.work ?? null;
  if (indices.length / 3 > MACHINE_LIMITS.meshTriangles) overLimit(`a mesh of ${Math.ceil(indices.length / 3)} triangles to cut into convex pieces, past the ${MACHINE_LIMITS.meshTriangles} it may have (MACHINE_LIMITS.meshTriangles)`);
  if (vertices.length / 3 > MACHINE_LIMITS.hullPoints) overLimit(`a mesh of ${Math.ceil(vertices.length / 3)} points to cut into convex pieces, past the ${MACHINE_LIMITS.hullPoints} it may have (MACHINE_LIMITS.hullPoints)`);
  const clipped = loopGuard('cutting a mesh into convex pieces (triangles clipped)', 1 << 26);
  const V = []; for (let i = 0; i < vertices.length; i += 3) V.push([vertices[i], vertices[i + 1], vertices[i + 2]]);
  const T = []; for (let i = 0; i < indices.length; i += 3) T.push([V[indices[i]], V[indices[i + 1]], V[indices[i + 2]]]);
  const vol = (tris, o3) => { let s = 0; for (const [a, b, c] of tris) { const A = [a[0] - o3[0], a[1] - o3[1], a[2] - o3[2]], B = [b[0] - o3[0], b[1] - o3[1], b[2] - o3[2]], C = [c[0] - o3[0], c[1] - o3[1], c[2] - o3[2]]; s += A[0] * (B[1] * C[2] - B[2] * C[1]) - A[1] * (B[0] * C[2] - B[2] * C[0]) + A[2] * (B[0] * C[1] - B[1] * C[0]); } return s / 6; };
  // (a part's points, each once: its triangles share their corners)
  const pointsOf = tris => { const out = [], seen = new Set(); for (const t of tris) for (const v of t) { const k = v[0] * 73856093 + v[1] * 19349663 + v[2] * 83492791; if (!seen.has(k)) { seen.add(k); out.push(v); } } return out; };
  const clip = (tris, ax, at, side) => {
    const out = [], inside = v => (v[ax] - at) * side >= 0;
    const cut = (p, q) => { const t = (at - p[ax]) / (q[ax] - p[ax]); return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t]; };
    work?.add(tris.length * SHAPE_WORK.triangle);
    for (const t of tris) {
      clipped();
      // (a face lying in the plane belongs to the side its solid is on: behind its outward normal)
      if (t.every(v => Math.abs(v[ax] - at) < 1e-9)) { const u = [t[1][0] - t[0][0], t[1][1] - t[0][1], t[1][2] - t[0][2]], w = [t[2][0] - t[0][0], t[2][1] - t[0][1], t[2][2] - t[0][2]], nx = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]][ax]; if (nx * side < 0) out.push(t); continue; }
      const poly = [];
      for (let i = 0; i < 3; i++) { const p = t[i], q = t[(i + 1) % 3]; if (inside(p)) poly.push(p); if (inside(p) !== inside(q)) poly.push(cut(p, q)); }
      // (what only touches the plane from the other side is not this side's)
      if (!t.some(v => (v[ax] - at) * side > 1e-9)) continue;
      for (let i = 1; i + 1 < poly.length; i++) out.push([poly[0], poly[i], poly[i + 1]]);
    }
    return out;
  };
  const piece = (tris, ref) => ({ tris, ref, v: Math.abs(vol(tris, ref)), h: hullVolume(pointsOf(tris), work) });
  const c0 = V.reduce((a, v) => [a[0] + v[0] / V.length, a[1] + v[1] / V.length, a[2] + v[2] / V.length], [0, 0, 0]);
  let parts = [piece(T, c0)];
  while (parts.length < maxHulls) {
    parts.sort((a, b) => (b.h - b.v) - (a.h - a.v));
    const p = parts[0];
    if (!(p.h > 0) || (p.h - p.v) / p.h <= tol) break;
    work?.add(p.tris.length * SHAPE_WORK.triangle);
    const pts = pointsOf(p.tris), c = pts.reduce((a, v) => [a[0] + v[0] / pts.length, a[1] + v[1] / pts.length, a[2] + v[2] / pts.length], [0, 0, 0]);
    // (planes across each axis: through the centre, and at the vertices' own coordinates, where a concave corner is)
    let best = null;
    for (let ax = 0; ax < 3; ax++) {
      const vals = [...new Set(pts.map(v => Math.round(v[ax] * 1e6) / 1e6))].sort((a, b) => a - b);
      if (vals.length < 3) continue;
      const lo = vals[0], hi = vals.at(-1), cands = new Set([c[ax]]);
      const inner = vals.filter(x => x > lo + (hi - lo) * 0.05 && x < hi - (hi - lo) * 0.05);
      for (let k = 0; k < inner.length; k += Math.max(1, Math.floor(inner.length / 12))) cands.add(inner[k]);
      for (const at of cands) {
        const ref = c.slice(); ref[ax] = at;
        const A = clip(p.tris, ax, at, 1), B = clip(p.tris, ax, at, -1);
        if (A.length < 4 || B.length < 4) continue;
        const pa = piece(A, ref), pb = piece(B, ref), cost = pa.h + pb.h;
        if (!best || cost < best.cost) best = { cost, pa, pb };
      }
    }
    if (!best || best.cost > p.h * 0.98) break;
    parts = [best.pa, best.pb, ...parts.slice(1)];
  }
  // (each part as its hull's own corners: a part's triangles repeat their corners, and a fine mesh's flat runs add points
  // inside the hull's faces that neither its shape nor a collider needs)
  return parts.map(p => hullCorners(pointsOf(p.tris), work));
}
function hullCorners(pts, work = null) {
  const faces = convexHullFaces(pts, work); if (!faces) return pts;
  const seen = new Set(), out = [];
  for (const f of faces) for (const v of f) { const k = v.map(x => Math.round(x * 1e7)).join(); if (!seen.has(k)) { seen.add(k); out.push(v); } }
  return out;
}
// a convex hull's volume (quickhull in three.js's addons would do; a small gift-wrap-free bound: the tetrahedra from the
// centroid to every face of the points' hull, by incremental hull)
export function hullVolume(points, work = null) {
  const faces = convexHullFaces(points, work);
  if (!faces) return 0;
  const c = points.reduce((a, v) => [a[0] + v[0] / points.length, a[1] + v[1] / points.length, a[2] + v[2] / points.length], [0, 0, 0]);
  let s = 0;
  for (const [a, b, d] of faces) { const A = [a[0] - c[0], a[1] - c[1], a[2] - c[2]], B = [b[0] - c[0], b[1] - c[1], b[2] - c[2]], C = [d[0] - c[0], d[1] - c[1], d[2] - c[2]]; s += Math.abs(A[0] * (B[1] * C[2] - B[2] * C[1]) - A[1] * (B[0] * C[2] - B[2] * C[0]) + A[2] * (B[0] * C[1] - B[1] * C[0])) / 6; }
  return s;
}
// ---------------------------------------------------------------- boxes that fit hulls (for solvers that take boxes)
// The box (centre, rotation, half extents) of least volume among the points' principal axes and the axes of their
// hull's larger faces: a sector of a cup's wall fits its box to within the wall's own curve.
export function boxOfPoints(points, work = null) {
  const n = points.length, c = points.reduce((a, v) => [a[0] + v[0] / n, a[1] + v[1] / n, a[2] + v[2] / n], [0, 0, 0]);
  const frames = [];
  // principal axes (Jacobi on the covariance)
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const v of points) { const d = [v[0] - c[0], v[1] - c[1], v[2] - c[2]]; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i][j] += d[i] * d[j]; }
  frames.push(jacobi3(C));
  const faces = convexHullFaces(points, work) ?? [];
  const area = f => { const a = f[0], b = f[1], d = f[2], u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [d[0] - a[0], d[1] - a[1], d[2] - a[2]]; return [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]]; };
  for (const f of faces.map(f => ({ f, n: area(f) })).sort((a, b) => Math.hypot(...b.n) - Math.hypot(...a.n)).slice(0, 8)) {
    const z = f.n.map(x => x / (Math.hypot(...f.n) || 1));
    // the plane's own principal axes
    const t0 = Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], x0 = norm3(sub3(t0, z.map(v => v * dot3(t0, z)))), y0 = cross3(z, x0);
    let sxx = 0, syy = 0, sxy = 0; for (const v of points) { const d = sub3(v, c), a = dot3(d, x0), b = dot3(d, y0); sxx += a * a; syy += b * b; sxy += a * b; }
    const th = 0.5 * Math.atan2(2 * sxy, sxx - syy), x = norm3(add3(x0.map(v => v * Math.cos(th)), y0.map(v => v * Math.sin(th)))), y = cross3(z, x);
    frames.push([x, y, z]);
  }
  let best = null;
  for (const [ax, ay, az] of frames) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const v of points) { const d = sub3(v, c), p = [dot3(d, ax), dot3(d, ay), dot3(d, az)]; for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); } }
    const half = [0, 1, 2].map(k => (hi[k] - lo[k]) / 2), vol = half[0] * half[1] * half[2];
    if (!best || vol < best.vol) { const m = [0, 1, 2].map(k => (hi[k] + lo[k]) / 2); best = { vol, half, centre: add3(c, add3(add3(ax.map(v => v * m[0]), ay.map(v => v * m[1])), az.map(v => v * m[2]))), axes: [ax, ay, cross3(ax, ay)] }; }
  }
  return { centre: best.centre, quat: quatOfAxes(best.axes), half: best.half };
}
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], add3 = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], norm3 = a => { const l = Math.hypot(...a) || 1; return a.map(v => v / l); };
function jacobi3(A0) {
  const A = A0.map(r => r.slice()), V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let it = 0; it < 50; it++) {
    let p = 0, q = 1; for (const [i, j] of [[0, 2], [1, 2]]) if (Math.abs(A[i][j]) > Math.abs(A[p][q])) { p = i; q = j; }
    if (Math.abs(A[p][q]) < 1e-18) break;
    const th = 0.5 * Math.atan2(2 * A[p][q], A[q][q] - A[p][p]), c = Math.cos(th), s = Math.sin(th);
    for (let k = 0; k < 3; k++) { const a = A[k][p], b = A[k][q]; A[k][p] = c * a - s * b; A[k][q] = s * a + c * b; }
    for (let k = 0; k < 3; k++) { const a = A[p][k], b = A[q][k]; A[p][k] = c * a - s * b; A[q][k] = s * a + c * b; }
    for (let k = 0; k < 3; k++) { const a = V[k][p], b = V[k][q]; V[k][p] = c * a - s * b; V[k][q] = s * a + c * b; }
  }
  const x = norm3([V[0][0], V[1][0], V[2][0]]), y0 = [V[0][1], V[1][1], V[2][1]], y = norm3(sub3(y0, x.map(v => v * dot3(y0, x))));
  return [x, y, cross3(x, y)];
}
function quatOfAxes([x, y, z]) {
  const m00 = x[0], m11 = y[1], m22 = z[2], tr = m00 + m11 + m22;
  let q;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; q = [(y[2] - z[1]) / s, (z[0] - x[2]) / s, (x[1] - y[0]) / s, s / 4]; }
  else if (m00 > m11 && m00 > m22) { const s = Math.sqrt(1 + m00 - m11 - m22) * 2; q = [s / 4, (y[0] + x[1]) / s, (z[0] + x[2]) / s, (y[2] - z[1]) / s]; }
  else if (m11 > m22) { const s = Math.sqrt(1 + m11 - m00 - m22) * 2; q = [(y[0] + x[1]) / s, s / 4, (z[1] + y[2]) / s, (z[0] - x[2]) / s]; }
  else { const s = Math.sqrt(1 + m22 - m00 - m11) * 2; q = [(z[0] + x[2]) / s, (z[1] + y[2]) / s, s / 4, (x[1] - y[0]) / s]; }
  return qnorm(q);
}
