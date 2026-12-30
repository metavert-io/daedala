// A position pass for Rapier worlds (numerical, not physics): after each step, every corner of a body that lies inside
// another body's convex part is moved back out along a face of that part, the bodies sharing the correction by their
// inverse masses and inertias, over a few Gauss-Seidel iterations (non-linear Gauss-Seidel position correction: Catto,
// "Iterative Dynamics with Temporal Coherence", GDC 2005, and Box2D's b2ContactSolver::SolvePositionConstraints; Rapier
// itself corrected positions this way before its soft contacts). It changes positions, and velocities only with stopInto:
// a body pushed out of one that does not move loses its speed into it (the worlds turn this on, rigid-motion.js
// PASS_DEFAULTS); it gives no body kinetic energy, and leaves every momentum as it was but what stopInto takes away into
// a fixed body; what it does give, the potential energy of a body lifted out of what it was in, it counts.
//
// Why: Rapier's soft contacts push a resting overlap out at about (2 pi 60 Hz)^2 h of its depth a second, h the substep
// (9.6/s at 8,000 substeps a second, none at 2,048,000), so a light piece pressed into a fixed body by a heavy one or a
// heap sinks in and never comes back out; and its contacts on a hull of many corners can let an edge sink into it.
//
// Where the contacts come from: not Rapier's manifolds (a deep contact's normal from EPA can point through the other body,
// and a manifold is a step old), but each body's own convex parts, given as their corners: a corner of one body inside a
// part of another is a contact, its depth the distance to the face it is pushed out through. That face is the one the
// corner crossed (outside it, or no deeper than the slop, at the poses the last pass left; inside now), so a thin piece
// more than halfway into a thin part is not pushed out through the far side; else the face it was pushed out through
// last time; else (a corner that has been inside since the pass first saw it) the nearest. Faces shared with another
// part of the same body are inside it and never used: a corner is in a part when it is behind all of the part's faces
// (a shared one within the slop), and its depth is to the nearest outer face, the body's surface; the face it crossed may
// be any outer face of any of the body's parts (a corner struck through a thin part into the next came in through the
// first one's face), as of the poses the last pass left or, failing that, those it found (a corner the pass's own move
// put in came in through a face it was outside of before that move). Each contact is kept as Box2D keeps one: the corner in its body's
// frame, the face in the other's, and its separation measured again from the bodies' poses at every iteration (Rapier
// is not asked again). Edge against edge is not found (no corner inside): Rapier's own contacts are left to it. Which
// bodies are near: sweep and prune along x (the boxes of each fixed body's parts, made once, and of the other bodies'
// spheres, kept sorted from pass to pass), a pair of parts tried only where each one's sphere reaches the other's box;
// only the bodies awake are read each pass.
//
// createPositionPass(R, world, { K (Rapier's units a metre, 1), slop (m: a corner this deep is left, 5e-5), iterations
//   (4), beta (the share of a contact's depth past the slop corrected each iteration, 0.2, as Box2D's), maxSpeed (m/s: the
//   fastest the pass moves any point of a body, its correction clamped to that over the step, 0.2: 0.2 mm a step at 1,000
//   steps a second, under a thin piece's thickness), deepDepth (m: a corner deeper than this is brought back to it in the
//   same pass, outside the clamp, before the clamped iterations; 5e-4, 0 for none), gravity (m/s^2, 9.81, for the energy
//   it counts), datum (m: the height that energy's m g h is measured from, the floor's, 0), shock (the cosine past which
//   a contact's face counts as up or down for shock propagation, below; 0.5, false for none: y is up), groundMargin (m: a
//   moving body with a corner within this over a body that does not move stands on it, for shock propagation, though no
//   corner of it is in it: 0, none), stopInto (true: a body moved out of a body that does not move loses its velocity
//   into the face it was moved out through, as an inelastic contact would take it: the one velocity the pass changes;
//   false), trustDepth (m, 2.5e-4), skip(collider), skipPair(bodyA, bodyB) (true for two bodies whose contacts the
//   caller's world leaves out though their groups let them meet, a machine's joined pairs: never corrected),
//   onMoved(body, dCom (m, world), q (its rotation now)) })
// -> { add(body, parts?, { groups }), remove(body), run(dt) -> stats of the pass, stats() -> totals, bodies, datum (m: settable) }
//   parts: [Float32Array | number[] (x y z ..., the part's corners in the body's frame, Rapier's units) | { round: true, t,
//   q, h, rr } (a round cuboid; a ball is one with no box, a capsule one with a box along its axis)], or left out to take
//   its colliders' own (partsOfBody, below; skip(collider) (an option of the pass) leaves out any it is true of). A
//   triangle mesh (meshParts) has an inside only where it is closed and convex. groups: Rapier's collision
//   groups (membership << 16 | filter; its first collider's when left out): a pair Rapier does not collide is not
//   corrected either. Only awake dynamic bodies are moved, and a body the pass moves is not woken; fixed ones (and settled
//   pieces made fixed) are pushed out of, never moved; two asleep, or one asleep against a fixed one, are not corrected
//   (every 64th pass their deepest corner is measured: stats' asleepMm).
//   A pass's stats: contacts (corners inside), deep (corners deeper than deepDepth), deepMost (m: the most the deep part
//   moved a body's corners), corrected, moved (bodies), clamped (bodies held to maxSpeed), reversed
//   (bodies whose correction turned back on the last one's), nearest (corners pushed out through the nearest face, no
//   crossed or kept one: inside since first seen, no deeper than trustDepth), untrusted (corners inside since first seen
//   and deeper than trustDepth: born inside, or struck in before the pass knew them: left to Rapier), crossedInPass
//   (corners the last pass's own move put in, pushed out through the face they crossed then), deepest (m), most (m: the
//   most any corner of a body moved, measured), potential (J the pass lifted bodies by: m g s h, s a body's gravity scale), overClamp (bodies a corner of
//   which moved further than maxSpeed allows, past the deep part's move: never, by construction), thrown (bodies whose
//   mechanical energy, 1/2 m v^2 + 1/2 w.I.w + m g s (y - datum), rose across the pass by more than 1 % of it beyond the lift
//   the clamp and the deep part allow, m g |s| (maxSpeed dt + its deep move), or over the clamp: the pass never changes a
//   velocity, so only a lift past those or a turn of a spinning body can; a thin piece on the floor lifted its 25 um is
//   3 % of its m g h, and is the pass doing its work), thrownLiteral (a rise of more than 1 % with no allowance for the
//   lift, for comparison), launched (bodies
//   the pass moved whose energy at the next pass, after Rapier's step, was above what the pass left by more than 1 % of
//   the larger of it and m g r, r the body's radius: Rapier throwing what the pass moved, or a strike; listed), ms.
// planesOfPart(points) -> { V (Float64Array of the hull's corners), P (Float64Array: nx ny nz d per face, n . x <= d inside),
//   c (centre), r (radius about it) } or null when it is flat
import { hullPlanes } from './hull.js';

export function planesOfPart(points) {
  const pts = []; for (let k = 0; k < points.length; k += 3) pts.push([points[k], points[k + 1], points[k + 2]]);
  const planes = hullPlanes(pts); if (!planes || planes.length < 4) return null;
  // (its corners: the points on three faces or more)
  const sc = pts.reduce((a, p) => Math.max(a, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2])), 0), tol = 1e-9 * Math.max(1, sc) + 1e-12;
  const V = [];
  for (const p of pts) {
    let on = 0; for (const q of planes) if (Math.abs(q.n[0] * p[0] + q.n[1] * p[1] + q.n[2] * p[2] - q.d) < tol * 1e3) on++;
    if (on >= 3 && !V.some(v => Math.abs(v[0] - p[0]) + Math.abs(v[1] - p[1]) + Math.abs(v[2] - p[2]) < tol * 1e3)) V.push(p);
  }
  const c = [0, 0, 0]; for (const v of V) for (let e = 0; e < 3; e++) c[e] += v[e] / V.length;
  let r = 0; for (const v of V) r = Math.max(r, Math.hypot(v[0] - c[0], v[1] - c[1], v[2] - c[2]));
  const P = new Float64Array(planes.length * 4); planes.forEach((q, i) => P.set([q.n[0], q.n[1], q.n[2], q.d], i * 4));
  return { V: Float64Array.from(V.flat()), P, c, r };
}

// (quaternions [x, y, z, w])
const qrot = (q, v, o) => {
  const [x, y, z, w] = q, ix = w * v[0] + y * v[2] - z * v[1], iy = w * v[1] + z * v[0] - x * v[2], iz = w * v[2] + x * v[1] - y * v[0], iw = -x * v[0] - y * v[1] - z * v[2];
  o[0] = ix * w + iw * -x + iy * -z - iz * -y; o[1] = iy * w + iw * -y + iz * -x - ix * -z; o[2] = iz * w + iw * -z + ix * -y - iy * -x; return o;
};
const qinvrot = (q, v, o) => qrot([-q[0], -q[1], -q[2], q[3]], v, o);

// (the squared distance from a point to a box, 0 inside it)
const boxD2 = (x, lo, hi) => { let d = 0; for (let e = 0; e < 3; e++) { const t = x[e] < lo[e] ? lo[e] - x[e] : x[e] > hi[e] ? x[e] - hi[e] : 0; d += t * t; } return d; };
const qmul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];

// (the sides of the polygon a cylinder or a cone is taken as: its inner hull, at most r (1 - cos(pi / 24)), 0.86 % of its
// radius, short of its round side: chosen)
export const ROUND_SIDES = 24;
// a body's colliders as convex parts in its frame: convex hulls (a round one as its inner hull: up to its radius short),
// cuboids, round cuboids exactly ({ round, t, q, h, rr }: the inner box, at t turned by q, and the radius round it), balls
// and capsules exactly (a round cuboid with no box, or a box along y), cylinders and cones as the inner hull of their
// ROUND_SIDES-gon, triangle meshes as their closed convex parts (meshParts), and compounds of those, each at its place
// on the body; the rest left to Rapier, and any collider skip(collider) is true of (a caller's colliders that are there
// for Rapier's contacts only). A ball's or a capsule's own corners, for its contacts in other parts, are 14 points of
// its surface (roundPart): a ball a little into a slope is found by the one nearest the slope's normal.
export function partsOfBody(R, body, skip = null) {
  const out = [], T = R.ShapeType;
  const put = (shape, t, q) => {
    if (shape.type === T.Compound) { shape.shapes.forEach((sh, i) => { const p = shape.positions[i], r = shape.rotations?.[i] ?? { x: 0, y: 0, z: 0, w: 1 }, pt = qrot(q, [p.x, p.y, p.z], [0, 0, 0]); put(sh, [t[0] + pt[0], t[1] + pt[1], t[2] + pt[2]], qmul(q, [r.x, r.y, r.z, r.w])); }); return; }
    let L = null;
    if (shape.type === T.Cuboid || shape.type === T.RoundCuboid) {
      const h = shape.halfExtents, rr = shape.type === T.RoundCuboid ? shape.borderRadius ?? 0 : 0;
      if (rr > 0) { out.push({ round: true, t: t.slice(), q: q.slice(), h: [h.x, h.y, h.z], rr }); return; }
      L = []; for (const a of [-1, 1]) for (const b of [-1, 1]) for (const c of [-1, 1]) L.push(a * h.x, b * h.y, c * h.z);
    } else if (shape.type === T.Ball) { out.push({ round: true, t: t.slice(), q: q.slice(), h: [0, 0, 0], rr: shape.radius }); return; }
    else if (shape.type === T.Capsule) { out.push({ round: true, t: t.slice(), q: q.slice(), h: [0, shape.halfHeight, 0], rr: shape.radius }); return; }
    else if (shape.type === T.Cylinder || shape.type === T.Cone) {
      L = []; const hh = shape.halfHeight, r = shape.radius;
      for (let k = 0; k < ROUND_SIDES; k++) { const a = 2 * Math.PI * k / ROUND_SIDES; L.push(r * Math.cos(a), -hh, r * Math.sin(a)); if (shape.type === T.Cylinder) L.push(r * Math.cos(a), hh, r * Math.sin(a)); }
      if (shape.type === T.Cone) L.push(0, hh, 0);
    } else if (shape.type === T.ConvexPolyhedron || shape.type === T.RoundConvexPolyhedron) L = Array.from(shape.vertices);
    else if (shape.type === T.TriMesh) { for (const M of meshParts(shape.vertices, shape.indices).parts) put({ type: T.ConvexPolyhedron, vertices: M }, t, q); return; }
    if (!L) return;
    const P = new Float64Array(L.length), o = [0, 0, 0]; for (let k = 0; k < L.length; k += 3) { qrot(q, [L[k], L[k + 1], L[k + 2]], o); P[k] = o[0] + t[0]; P[k + 1] = o[1] + t[1]; P[k + 2] = o[2] + t[2]; }
    out.push(P);
  };
  for (let c = 0; c < body.numColliders(); c++) {
    const col = body.collider(c); if (col.isSensor() || (skip && skip(col))) continue;
    const t = col.translationWrtParent() ?? { x: 0, y: 0, z: 0 }, q = col.rotationWrtParent() ?? { x: 0, y: 0, z: 0, w: 1 };
    put(col.shape, [t.x, t.y, t.z], [q.x, q.y, q.z, q.w]);
  }
  return out;
}

// (the most triangles a connected piece of a mesh may have to be tried as a part: chosen, as the convexity test is
// triangles times corners)
export const MESH_PART_TRIANGLES = 4096;
// A triangle mesh's parts that have an inside: each connected piece of it (corners within 1e-9 of its size counted as
// one) that is closed (every edge in two triangles) and convex (every corner of it on or behind every triangle's plane,
// within 1e-7 of its size), as its corners; the others are counted in skipped (open, not convex, or more than
// MESH_PART_TRIANGLES triangles). V: x y z ..., I: three a triangle. -> { parts: [Float64Array], skipped }
export function meshParts(V, I) {
  const n = V.length / 3; let sc = 0; for (let k = 0; k < V.length; k++) sc = Math.max(sc, Math.abs(V[k]));
  const tol = 1e-9 * Math.max(sc, 1e-6), key = k => `${Math.round(V[k * 3] / tol)},${Math.round(V[k * 3 + 1] / tol)},${Math.round(V[k * 3 + 2] / tol)}`;
  const id = new Int32Array(n), seen = new Map(); for (let k = 0; k < n; k++) { const s = key(k); if (!seen.has(s)) seen.set(s, seen.size); id[k] = seen.get(s); }
  const up = Int32Array.from({ length: seen.size }, (_, i) => i), root = i => { while (up[i] !== i) { up[i] = up[up[i]]; i = up[i]; } return i; };
  for (let t = 0; t < I.length; t += 3) for (const e of [1, 2]) { const a = root(id[I[t]]), b = root(id[I[t + e]]); if (a !== b) up[a] = b; }
  const comps = new Map(); for (let t = 0; t < I.length; t += 3) { const r = root(id[I[t]]); let c = comps.get(r); if (!c) comps.set(r, c = []); c.push(t); }
  const rep = new Float64Array(seen.size * 3); for (let k = 0; k < n; k++) rep.set([V[k * 3], V[k * 3 + 1], V[k * 3 + 2]], id[k] * 3);
  const parts = []; let skipped = 0;
  for (const tris of comps.values()) {
    if (tris.length > MESH_PART_TRIANGLES) { skipped++; continue; }
    const edges = new Map(), corners = new Set();
    for (const t of tris) for (let e = 0; e < 3; e++) { const a = id[I[t + e]], b = id[I[t + (e + 1) % 3]]; corners.add(a); if (a === b) continue; const k = a < b ? a * 4294967296 + b : b * 4294967296 + a; edges.set(k, (edges.get(k) ?? 0) + 1); }
    let ok = corners.size >= 4; for (const c of edges.values()) if (c !== 2) { ok = false; break; }
    if (ok) {
      // (each triangle's plane, wound either way: every corner on one side of it, within tol)
      const C = [...corners]; let ext = 0; for (const c of C) for (let e = 0; e < 3; e++) ext = Math.max(ext, Math.abs(rep[c * 3 + e]));
      const ctol = 1e-7 * Math.max(ext, 1e-6);
      for (const t of tris) {
        const a = id[I[t]] * 3, b = id[I[t + 1]] * 3, c = id[I[t + 2]] * 3, u = [rep[b] - rep[a], rep[b + 1] - rep[a + 1], rep[b + 2] - rep[a + 2]], v = [rep[c] - rep[a], rep[c + 1] - rep[a + 1], rep[c + 2] - rep[a + 2]];
        const nn = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...nn); if (!(l > 0)) continue;
        let lo = 0, hi = 0; for (const k of C) { const s = (nn[0] * (rep[k * 3] - rep[a]) + nn[1] * (rep[k * 3 + 1] - rep[a + 1]) + nn[2] * (rep[k * 3 + 2] - rep[a + 2])) / l; if (s < lo) lo = s; if (s > hi) hi = s; }
        if (lo < -ctol && hi > ctol) { ok = false; break; }
      }
      if (ok) { const P = new Float64Array(C.length * 3); C.forEach((k, j) => P.set([rep[k * 3], rep[k * 3 + 1], rep[k * 3 + 2]], j * 3)); parts.push(P); continue; }
    }
    skipped++;
  }
  return { parts, skipped };
}

// a round cuboid as a part: its corners (each corner of each flat face, where the face meets the rounding, and the point
// of each rounded corner along its diagonal), its centre and radius
function roundPart(x) {
  // (a ball's or a capsule's box has no width along some axes, and its corners there are one: each point kept once)
  const { t, q, h, rr } = x, V = [], o = [0, 0, 0], s3 = rr / Math.sqrt(3), seen = new Set();
  for (const a of [-1, 1]) for (const b of [-1, 1]) for (const c of [-1, 1]) for (const off of [[a * rr, 0, 0], [0, b * rr, 0], [0, 0, c * rr], [a * s3, b * s3, c * s3]]) {
    const l = [a * h[0] + off[0], b * h[1] + off[1], c * h[2] + off[2]], k = l.join(','); if (seen.has(k)) continue; seen.add(k);
    qrot(q, l, o); V.push(o[0] + t[0], o[1] + t[1], o[2] + t[2]);
  }
  return { round: true, t, q, h, rr, V: Float64Array.from(V), c: t.slice(), r: Math.hypot(...h) + rr };
}
// (a point l, in the body's frame, against a round cuboid: out = [separation, normal in the part's frame (3)], lr the
// point in the part's frame; exact: outside the inner box its distance from it less the radius, inside it the depth to
// its nearest face plus the radius)
export function roundAt(p, l, out, lr) {
  qinvrot(p.q, [l[0] - p.t[0], l[1] - p.t[1], l[2] - p.t[2]], lr);
  const d = [0, 1, 2].map(e => lr[e] - Math.max(-p.h[e], Math.min(p.h[e], lr[e]))), dist = Math.hypot(...d);
  if (dist > 0) { out[0] = dist - p.rr; out[1] = d[0] / dist; out[2] = d[1] / dist; out[3] = d[2] / dist; return out; }
  let e = 0, m = Infinity; for (let k = 0; k < 3; k++) { const s = p.h[k] - Math.abs(lr[k]); if (s < m) { m = s; e = k; } }
  out[0] = -(m + p.rr); out[1] = out[2] = out[3] = 0; out[1 + e] = lr[e] < 0 ? -1 : 1; return out;
}

// (how deep a point is in a part: a hull's least distance to a face, a round cuboid's exactly; 0 outside)
export function depthIn(P, x, y, z) { let d = Infinity; for (let i = 0; i < P.length; i += 4) { const s = P[i + 3] - (P[i] * x + P[i + 1] * y + P[i + 2] * z); if (s <= 0) return 0; if (s < d) d = s; } return d; }
// (how far a point is outside a hull part: its greatest distance past a face's plane, 0 or less inside)
const outsideBy = (p, x, y, z) => { const P = p.P; let o = -Infinity; for (let i = 0; i < P.length; i += 4) { const s = P[i] * x + P[i + 1] * y + P[i + 2] * z - P[i + 3]; if (s > o) o = s; } return o; };
// (how deep a point is in a part of a body of several: inside it, its faces shared with another part counted within
// margin, and its depth the least distance to an outer face, the body's surface: a corner on the face between two parts,
// 2 mm into the whole, is 2 mm deep in both, not in neither)
export function depthOuter(p, x, y, z, margin = 0) {
  const P = p.P, o = p.outer; if (!o) return depthIn(P, x, y, z);
  let d = Infinity, any = false;
  for (let i = 0, f = 0; i < P.length; i += 4, f++) {
    const s = P[i + 3] - (P[i] * x + P[i + 1] * y + P[i + 2] * z);
    if (o[f]) { if (s <= 0) return 0; any = true; if (s < d) d = s; } else if (s < -margin) return 0;
  }
  return any ? d : depthIn(P, x, y, z);
}
const sd0 = [0, 0, 0, 0], lr0 = [0, 0, 0];
export const inside = (p, x, y, z) => p.round ? Math.max(0, -roundAt(p, [x, y, z], sd0, lr0)[0]) : depthIn(p.P, x, y, z);
// parts (corner lists, or { round, t, q, h, rr }) made ready: each hull's planes and corners and which of its faces are
// shared with another of the parts (a point just outside its middle in another: inside the whole, never a face to push
// out through: outer 0), a round cuboid's corners; K: the units a metre (the tolerance of shared faces, 1 um)
export function preparedParts(parts, K = 1) {
  const list = [];
  for (const x of parts) { const p = x.round ? roundPart(x) : planesOfPart(x); if (p) list.push(p); }
  // (each part's box in its body's frame, for the broad phase: its corners', a round cuboid's grown by its radius)
  for (const p of list) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k < p.V.length; k += 3) for (let e = 0; e < 3; e++) { lo[e] = Math.min(lo[e], p.V[k + e]); hi[e] = Math.max(hi[e], p.V[k + e]); }
    if (p.round) for (let e = 0; e < 3; e++) { lo[e] -= p.rr; hi[e] += p.rr; }
    p.lo = lo; p.hi = hi;
  }
  for (const p of list) {
    if (p.round) continue;
    const n = p.P.length / 4; p.outer = new Uint8Array(n);
    for (let f = 0; f < n; f++) {
      const nx = p.P[f * 4], ny = p.P[f * 4 + 1], nz = p.P[f * 4 + 2], d = p.P[f * 4 + 3], m = [0, 0, 0]; let cnt = 0;
      for (let k = 0; k < p.V.length; k += 3) if (Math.abs(nx * p.V[k] + ny * p.V[k + 1] + nz * p.V[k + 2] - d) < 1e-6 * K + 1e-9 * p.r) { m[0] += p.V[k]; m[1] += p.V[k + 1]; m[2] += p.V[k + 2]; cnt++; }
      if (!cnt) { p.outer[f] = 1; continue; }
      const e = 1e-6 * K, x = m[0] / cnt + nx * e, y = m[1] / cnt + ny * e, z = m[2] / cnt + nz * e;
      p.outer[f] = list.some(q => q !== p && inside(q, x, y, z) > 0) ? 0 : 1;
    }
  }
  return list;
}

export function createPositionPass(R, world, o = {}) {
  const K = o.K ?? 1, slop = (o.slop ?? 5e-5) * K, trust = (o.trustDepth ?? 2.5e-4) * K, iters = o.iterations ?? 4, beta = o.beta ?? 0.2, vmax = (o.maxSpeed ?? 0.2) * K, deepK = (o.deepDepth ?? 5e-4) * K, g = o.gravity ?? 9.81, shock = o.shock ?? 0.5, gm = (o.groundMargin ?? 0) * K, stopInto = !!o.stopInto;
  let datum = (o.datum ?? 0) * K;
  const recs = new Map();   // body handle -> its record
  // (the broad phase's boxes: each fixed body's parts', made once, and the others' each pass; kept in the order of their
  // low x from pass to pass)
  let fixedNew = [], order = [];
  let nextId = 0;
  const T = { crossedInPass: 0, passes: 0, contacts: 0, deep: 0, deepMost: 0, corrected: 0, moved: 0, clamped: 0, reversed: 0, nearest: 0, untrusted: 0, deepest: 0, most: 0, potential: 0, overClamp: 0, thrown: 0, thrownLiteral: 0, launched: 0, asleep: 0, ms: 0, worstStep: 0, reversals: [], throws: [], launches: [] };
  // add a body: its parts' planes and corners, which faces are shared with another of its parts, its radius
  function add(body, parts = null, { groups = null } = {}) {
    if (!parts) parts = partsOfBody(R, body, o.skip);
    if (groups == null) { groups = 0xffffffff; for (let c = 0; c < body.numColliders(); c++) { const col = body.collider(c); if (!col.isSensor() && !(o.skip && o.skip(col))) { groups = col.collisionGroups(); break; } } }
    const list = preparedParts(parts, K);
    if (!list.length) return null;
    let r = 0; for (const p of list) r = Math.max(r, Math.hypot(...p.c) + p.r);
    const rec = { body, parts: list, r, groups, fixed: body.isFixed(), prevP: null, prevQ: null, lastDir: null, keep: new Map(), keepNow: new Map(), id: nextId++ };
    if (rec.fixed) fixedNew.push(rec);
    rec.box = rec.fixed ? null : { rec, lo: [0, 0, 0], hi: [0, 0, 0] };
    recs.set(body.handle, rec); return rec;
  }
  // (a body gone: marked; its boxes are dropped at the next pass)
  const gone = r => { r.gone = true; };
  const remove = body => { const r = recs.get(body.handle); if (r) gone(r); recs.delete(body.handle); };
  // (how deep a point is in a part: the least distance to a face, 0 outside)
  // (1/2 m v^2 + 1/2 w.I.w, I turned to the pose q, + m g (y - datum) at the centre of mass: J)
  function energyOf(r, q, p) {
    const f = [q[3] * r.pf[0] + q[0] * r.pf[3] + q[1] * r.pf[2] - q[2] * r.pf[1], q[3] * r.pf[1] - q[0] * r.pf[2] + q[1] * r.pf[3] + q[2] * r.pf[0], q[3] * r.pf[2] + q[0] * r.pf[1] - q[1] * r.pf[0] + q[2] * r.pf[3], q[3] * r.pf[3] - q[0] * r.pf[0] - q[1] * r.pf[1] - q[2] * r.pf[2]];
    const wl = qinvrot(f, r.w, [0, 0, 0]), c = qrot(q, r.lc, [0, 0, 0]);
    return (0.5 * r.m * (r.v[0] ** 2 + r.v[1] ** 2 + r.v[2] ** 2) + 0.5 * (r.pI[0] * wl[0] ** 2 + r.pI[1] * wl[1] ** 2 + r.pI[2] * wl[2] ** 2) + r.m * g * (r.gs ?? 1) * K * (p[1] + c[1] - datum)) / (K * K);
  }
  // (q turned by the rotation vector th, world: exp(th) q)
  function turned(q, th) {
    const a = Math.hypot(...th); if (!(a > 0)) return q.slice();
    const h = a / 2, sn = Math.sin(h) / a, dq = [th[0] * sn, th[1] * sn, th[2] * sn, Math.cos(h)];
    const nq = [dq[3] * q[0] + dq[0] * q[3] + dq[1] * q[2] - dq[2] * q[1], dq[3] * q[1] - dq[0] * q[2] + dq[1] * q[3] + dq[2] * q[0], dq[3] * q[2] + dq[0] * q[1] - dq[1] * q[0] + dq[2] * q[3], dq[3] * q[3] - dq[0] * q[0] - dq[1] * q[1] - dq[2] * q[2]];
    const ln = Math.hypot(...nq); return nq.map(x => x / ln);
  }
  // (the rotation vector from q0 to q: q q0^-1 = exp(th))
  function turnOf(q0, q) {
    const a = [-q0[0], -q0[1], -q0[2], q0[3]], d = [q[3] * a[0] + q[0] * a[3] + q[1] * a[2] - q[2] * a[1], q[3] * a[1] - q[0] * a[2] + q[1] * a[3] + q[2] * a[0], q[3] * a[2] + q[0] * a[1] - q[1] * a[0] + q[2] * a[3], q[3] * a[3] - q[0] * a[0] - q[1] * a[1] - q[2] * a[2]];
    if (d[3] < 0) for (let e = 0; e < 4; e++) d[e] = -d[e];
    const sn = Math.hypot(d[0], d[1], d[2]); if (!(sn > 0)) return [0, 0, 0];
    const ang = 2 * Math.atan2(sn, d[3]); return [d[0] / sn * ang, d[1] / sn * ang, d[2] / sn * ang];
  }
  const canPair = (a, b) => ((a.groups >>> 16) & b.groups & 0xffff) !== 0 && ((b.groups >>> 16) & a.groups & 0xffff) !== 0;

  function run(dt) {
    const t0 = performance.now(), S = { crossedInPass: 0, contacts: 0, deep: 0, deepMost: 0, corrected: 0, moved: 0, clamped: 0, reversed: 0, nearest: 0, untrusted: 0, deepest: 0, most: 0, potential: 0, overClamp: 0, thrown: 0, thrownLiteral: 0, launched: 0, asleep: 0 }, sample = T.passes % 64 === 0;
    // the bodies this pass: poses (double), masses, which may move (awake dynamic)
    const live = [], pass = T.passes;
    for (const rec of recs.values()) {
      // (gone from the world: Rapier gives a removed body's slot to the next body made, and contains() then answers for
      // that one, so the body itself is compared)
      const b = rec.body; if (world.bodies.get(b.handle) !== b) { gone(rec); recs.delete(b.handle); continue; }
      // (a pose read when the body is awake or was at the last pass, or has none yet: asleep (or made fixed where it
      // settled) it has not moved; a fixed body is read once, as the pass never moves it and one let go is added again)
      const act = !rec.fixed && !b.isSleeping(); if (act) rec.act = pass;
      if (!rec.p || act || (!rec.fixed && rec.act === pass - 1)) { const t = b.translation(), q = b.rotation(); rec.p = [t.x, t.y, t.z]; rec.q = [q.x, q.y, q.z, q.w]; }
      rec.moves = act && b.isDynamic();
      rec.asleep = sample && !act && !rec.fixed && b.isDynamic();
      rec.dp = null;
      live.push(rec);
      // (moved by the last pass: its energy now, after Rapier's step, against what the pass left)
      if (rec.E1 !== undefined) {
        if (b.isDynamic()) {
          const v = b.linvel(), av = b.angvel(); rec.v = [v.x, v.y, v.z]; rec.w = [av.x, av.y, av.z];
          const E = energyOf(rec, rec.q, rec.p), lim = 0.01 * Math.max(Math.abs(rec.E1), rec.m * g * rec.r / K);
          if (E - rec.E1 > lim) { S.launched++; if (T.launches.length < 50) T.launches.push({ body: b.handle, pass: T.passes, J: +(E - rec.E1).toPrecision(3), of: +rec.E1.toPrecision(3) }); }
        }
        rec.E1 = undefined;
      }
    }
    if (!live.some(r => r.moves)) { finish(live, S, t0); return S; }
    // (the broad phase: sweep and prune along x. Each fixed body's parts' boxes in the world, made once; each other
    // body's sphere's box, this pass; sorted by their low x (an insertion sort, as the order changes little from pass to
    // pass), each box is tried against those after it whose low x is under its high x)
    if (fixedNew.length) {
      for (const r of fixedNew) {
        if (r.gone || !r.p) continue;
        for (const p of r.parts) {
          // (the part's box in the world: its turned box's)
          const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], o = [0, 0, 0];
          for (const x of [p.lo[0], p.hi[0]]) for (const y of [p.lo[1], p.hi[1]]) for (const z of [p.lo[2], p.hi[2]]) { qrot(r.q, [x, y, z], o); for (let e = 0; e < 3; e++) { const v = o[e] + r.p[e]; lo[e] = Math.min(lo[e], v); hi[e] = Math.max(hi[e], v); } }
          order.push({ rec: r, lo, hi });
        }
      }
      fixedNew = fixedNew.filter(r => !r.gone && !r.p);
    }
    for (const r of live) if (!r.fixed) {
      const b = r.box; for (let e = 0; e < 3; e++) { b.lo[e] = r.p[e] - r.r; b.hi[e] = r.p[e] + r.r; }
      if (!b.listed) { b.listed = true; order.push(b); }
    }
    if (order.some(b => b.rec.gone)) order = order.filter(b => !b.rec.gone);
    for (let k = 1; k < order.length; k++) { const b = order[k], x = b.lo[0]; let m = k - 1; while (m >= 0 && order[m].lo[0] > x) { order[m + 1] = order[m]; m--; } order[m + 1] = b; }
    // the contacts: each moving body against what is near, both ways (its corners in their parts, theirs in its)
    // (a pair of bodies whose boxes meet: once, where one of them moves (or, measuring, one is asleep and neither moves);
    // a fixed body met by several of its parts' boxes is tried once)
    const C = [], met = new Set();
    const pairOf = (a, b) => {
      if (a === b) return;
      const ms = a.moves || b.moves; if (!ms && !(sample && (a.asleep || b.asleep))) return;
      if (a.fixed || b.fixed) { const k = Math.min(a.id, b.id) * 1048576 + Math.max(a.id, b.id); if (met.has(k)) return; met.add(k); }
      if (!a.fixed && !b.fixed) { const dx = a.p[0] - b.p[0], dy = a.p[1] - b.p[1], dz = a.p[2] - b.p[2], rr = a.r + b.r; if (dx * dx + dy * dy + dz * dz > rr * rr) return; }
      if (!canPair(a, b) || (o.skipPair && o.skipPair(a.body, b.body))) return;
      cornersIn(a, b, !ms); cornersIn(b, a, !ms);
    };
    const w = [0, 0, 0], l = [0, 0, 0], lp = [0, 0, 0], tmp = [0, 0, 0], sd = [0, 0, 0, 0], sp = [0, 0, 0, 0], lr = [0, 0, 0];
    // (a contact's normal (world, c.nw) and separation (negative inside) at the poses now, its corner at pa (world))
    const measureC = (c, pa) => {
      const { B } = c;
      if (!c.rp) { const nw = c.nw = qrot(B.q, c.n, [0, 0, 0]); return nw[0] * pa[0] + nw[1] * pa[1] + nw[2] * pa[2] - (c.d + nw[0] * B.p[0] + nw[1] * B.p[1] + nw[2] * B.p[2]); }
      w[0] = pa[0] - B.p[0]; w[1] = pa[1] - B.p[1]; w[2] = pa[2] - B.p[2]; qinvrot(B.q, w, l);
      const p = c.rp, n0 = c.n0; roundAt(p, l, sd, lr);
      let n = [sd[1], sd[2], sd[3]], sep = sd[0];
      if (n[0] * n0[0] + n[1] * n0[1] + n[2] * n0[2] < 0.5) { n = n0; sep = n0[0] * lr[0] + n0[1] * lr[1] + n0[2] * lr[2] - (p.h[0] * Math.abs(n0[0]) + p.h[1] * Math.abs(n0[1]) + p.h[2] * Math.abs(n0[2]) + p.rr); }
      c.nw = qrot(B.q, qrot(p.q, n, [0, 0, 0]), [0, 0, 0]); return sep;
    };
    const cornerW = c => { const pa = qrot(c.A.q, c.la, [0, 0, 0]); pa[0] += c.A.p[0]; pa[1] += c.A.p[1]; pa[2] += c.A.p[2]; return pa; };
    // (A's corners in B's parts: in B's frame, now and at the poses the last pass left)
    const cB = [];
    function cornersIn(A, B, measure = false) {
      if (!measure && !A.moves && !B.moves) return;
      // (B's parts' centres in A's frame)
      for (let bi = 0; bi < B.parts.length; bi++) { const c = cB[bi] ?? (cB[bi] = [0, 0, 0]); qrot(B.q, B.parts[bi].c, w); w[0] += B.p[0] - A.p[0]; w[1] += B.p[1] - A.p[1]; w[2] += B.p[2] - A.p[2]; qinvrot(A.q, w, c); }
      for (let ai = 0; ai < A.parts.length; ai++) {
        const pa = A.parts[ai];
        // (the part's centre in B's frame; a pair of parts is tried where each one's sphere reaches the other's box)
        qrot(A.q, pa.c, w); w[0] += A.p[0] - B.p[0]; w[1] += A.p[1] - B.p[1]; w[2] += A.p[2] - B.p[2]; qinvrot(B.q, w, l);
        for (let bi = 0; bi < B.parts.length; bi++) {
          const pb = B.parts[bi];
          if (boxD2(l, pb.lo, pb.hi) > pa.r * pa.r || boxD2(cB[bi], pa.lo, pa.hi) > pb.r * pb.r) continue;
          for (let v = 0; v < pa.V.length; v += 3) {
            tmp[0] = pa.V[v]; tmp[1] = pa.V[v + 1]; tmp[2] = pa.V[v + 2];
            qrot(A.q, tmp, w); w[0] += A.p[0] - B.p[0]; w[1] += A.p[1] - B.p[1]; w[2] += A.p[2] - B.p[2]; qinvrot(B.q, w, l);
            if (pb.round) {
              // (a round cuboid: pushed out along its own surface's normal, measured again each iteration; the normal it
              // was entered by, or kept, or (inside since first seen, no deeper than trustDepth) the nearest surface's
              // is held, and where the surface's turns more than 60 degrees from it, past the middle of a thin pad, the
              // plane of the box's support along it is used instead)
              roundAt(pb, l, sd, lr); const d = -sd[0]; if (!(d > slop)) { if (gm > 0 && A.moves && !B.moves && sd[0] <= gm) A.grounded = T.passes; continue; }
              if (measure) { S.asleep = Math.max(S.asleep, d); continue; }
              const ck = (ai * 4096 + v / 3) * 65536 + bi, kb = A.keep.get(B.id); let n0 = null;
              if (A.prevP && B.prevP) {
                tmp[0] = pa.V[v]; tmp[1] = pa.V[v + 1]; tmp[2] = pa.V[v + 2];
                qrot(A.prevQ, tmp, w); w[0] += A.prevP[0] - B.prevP[0]; w[1] += A.prevP[1] - B.prevP[1]; w[2] += A.prevP[2] - B.prevP[2]; qinvrot(B.prevQ, w, lp);
                roundAt(pb, lp, sp, lr); if (sp[0] > -slop) n0 = [sp[1], sp[2], sp[3]];
              }
              if (!n0 && kb && kb.has(ck)) n0 = kb.get(ck);
              if (!n0) { if (d > trust) { S.untrusted++; continue; } n0 = [sd[1], sd[2], sd[3]]; S.nearest++; }
              let m = A.keepNow.get(B.id); if (!m) A.keepNow.set(B.id, m = new Map()); m.set(ck, n0);
              C.push({ A, B, la: [pa.V[v], pa.V[v + 1], pa.V[v + 2]], rp: pb, n0 });
              S.deepest = Math.max(S.deepest, d);
              continue;
            }
            const d = depthOuter(pb, l[0], l[1], l[2], slop);
            // (a moving body with a corner on or within groundMargin over a body that does not move rests on it: grounded,
            // for shock propagation, though no contact of it is corrected)
            if (!(d > slop)) { if (gm > 0 && A.moves && !B.moves && A.grounded !== T.passes && outsideBy(pb, l[0], l[1], l[2]) <= gm) A.grounded = T.passes; continue; }
            if (measure) { S.asleep = Math.max(S.asleep, d); continue; }
            // the face to push it out through: one it crossed since the last pass (outside it then, or no deeper than the
            // slop: a corner resting in the slop and struck deep in one step came in through it), else the one it went out
            // through last time, else the nearest; never one shared with another of B's parts. Crossed: any outer face
            // of any of B's parts (a corner struck through a thin part into the next came in through the first one's
            // face), at the poses the last pass left or, failing that, those it found (a corner the last pass's own move
            // put in came in through a face it was outside of before that move)
            const ck = -1 - (ai * 4096 + v / 3), kb = A.keep.get(B.id);   // (a hull corner's key: apart from a round part's)
            let fq = -1, face = -1, fd = Infinity;
            const crossed = (PA, QA, PB, QB) => {
              tmp[0] = pa.V[v]; tmp[1] = pa.V[v + 1]; tmp[2] = pa.V[v + 2];
              qrot(QA, tmp, w); w[0] += PA[0] - PB[0]; w[1] += PA[1] - PB[1]; w[2] += PA[2] - PB[2]; qinvrot(QB, w, lp);
              for (let qi = 0; qi < B.parts.length; qi++) {
                const pq = B.parts[qi]; if (pq.round) continue;
                for (let f = 0; f < pq.P.length / 4; f++) {
                  if (!pq.outer[f]) continue;
                  const was = pq.P[f * 4] * lp[0] + pq.P[f * 4 + 1] * lp[1] + pq.P[f * 4 + 2] * lp[2] - pq.P[f * 4 + 3]; if (!(was > -slop)) continue;
                  const now = pq.P[f * 4 + 3] - (pq.P[f * 4] * l[0] + pq.P[f * 4 + 1] * l[1] + pq.P[f * 4 + 2] * l[2]);
                  if (now > 0 && now < fd) { fd = now; face = f; fq = qi; }
                }
              }
            };
            if (A.prevP && B.prevP) crossed(A.prevP, A.prevQ, B.prevP, B.prevQ);
            if (face < 0 && A.prev0P && B.prev0P && (A.prev0P !== A.prevP || B.prev0P !== B.prevP)) { crossed(A.prev0P, A.prev0Q, B.prev0P, B.prev0Q); if (face >= 0) S.crossedInPass++; }
            if (face < 0 && kb && kb.has(ck)) { const k = kb.get(ck), pq = B.parts[k.q]; if (pq && !pq.round) { const now = pq.P[k.f * 4 + 3] - (pq.P[k.f * 4] * l[0] + pq.P[k.f * 4 + 1] * l[1] + pq.P[k.f * 4 + 2] * l[2]); if (now > 0) { fq = k.q; face = k.f; fd = now; } } }
            if (face < 0) {
              // (inside since the pass first saw it: deeper than trustDepth, born inside or struck in before the pass
              // knew it, it is not trusted and left to Rapier; shallower, out through the nearest face)
              if (d > trust) { S.untrusted++; continue; }
              for (let f = 0; f < pb.P.length / 4; f++) { if (!pb.outer[f]) continue; const s = pb.P[f * 4 + 3] - (pb.P[f * 4] * l[0] + pb.P[f * 4 + 1] * l[1] + pb.P[f * 4 + 2] * l[2]); if (s < fd) { fd = s; face = f; fq = bi; } }
              if (face >= 0) S.nearest++;
            }
            if (face < 0) continue;
            const pf = B.parts[fq];
            let m = A.keepNow.get(B.id); if (!m) A.keepNow.set(B.id, m = new Map()); m.set(ck, { q: fq, f: face });
            C.push({ A, B, la: [pa.V[v], pa.V[v + 1], pa.V[v + 2]], n: [pf.P[face * 4], pf.P[face * 4 + 1], pf.P[face * 4 + 2]], d: pf.P[face * 4 + 3] });
            S.deepest = Math.max(S.deepest, fd);
          }
        }
      }
    }
    // (the sweep; every 64th pass the asleep bodies' depth in what does not move is measured too, not corrected)
    for (let k = 0; k < order.length; k++) {
      const A = order[k], ra = A.rec, hx = A.hi[0];
      for (let m = k + 1; m < order.length; m++) {
        const B = order[m]; if (B.lo[0] > hx) break;
        if (A.lo[1] > B.hi[1] || B.lo[1] > A.hi[1] || A.lo[2] > B.hi[2] || B.lo[2] > A.hi[2]) continue;
        pairOf(ra, B.rec);
      }
    }
    S.contacts = C.length;
    if (!C.length) { finish(live, S, t0); return S; }
    // masses: inverse mass, the centre of mass (world), the world inverse inertia (held over the pass)
    for (const c of C) for (const r of [c.A, c.B]) {
      if (r.im !== undefined && r.imPass === T.passes) continue;
      r.imPass = T.passes;
      if (!r.moves) { r.im = 0; r.II = null; continue; }
      const b = r.body, lc = b.localCom(), I = b.effectiveWorldInvInertia();
      r.im = b.invMass(); r.lc = [lc.x, lc.y, lc.z];
      r.II = [I.m11, I.m12, I.m13, I.m12, I.m22, I.m23, I.m13, I.m23, I.m33];
      r.p0 = r.p.slice(); r.q0 = r.q.slice(); r.budget = vmax * dt; r.dx = [0, 0, 0]; r.pd = null; r.qd = null; r.deep = 0;
      // (its energy before the pass, for the thrown count: kinetic, turning, and m g y)
      const v = b.linvel(), av = b.angvel(), pI = b.principalInertia(), pf = b.principalInertiaLocalFrame();
      r.v = [v.x, v.y, v.z]; r.w = [av.x, av.y, av.z]; r.pI = [pI.x, pI.y, pI.z]; r.pf = [pf.x, pf.y, pf.z, pf.w]; r.m = b.mass(); r.gs = b.gravityScale();
      r.E0 = energyOf(r, r.q0, r.p0);
      // (its farthest corner from its centre of mass: a turn of a moves no point more than a times it)
      let rm = 0; for (const p of r.parts) rm = Math.max(rm, Math.hypot(p.c[0] - r.lc[0], p.c[1] - r.lc[1], p.c[2] - r.lc[2]) + p.r); r.rm = rm;
    }
    const mul = (M, v) => [M[0] * v[0] + M[1] * v[1] + M[2] * v[2], M[3] * v[0] + M[4] * v[1] + M[5] * v[2], M[6] * v[0] + M[7] * v[1] + M[8] * v[2]];
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const comW = r => { qrot(r.q, r.lc, tmp); return [r.p[0] + tmp[0], r.p[1] + tmp[1], r.p[2] + tmp[2]]; };
    // (move a body by dx at its centre of mass and turn it by th about it; the clamp is the whole pass's, in finish: a
    // budget spent contact by contact would go to the first corners in the list and tip the body over a pass at a time)
    const apply = (r, dx, th) => {
      const c0 = comW(r), a = Math.hypot(...th);
      if (a > 0) r.q = turned(r.q, th);
      // (the centre of mass where it was, then moved: the body's origin follows its turn about it)
      qrot(r.q, r.lc, tmp);
      for (let e = 0; e < 3; e++) r.p[e] = c0[e] + dx[e] - tmp[e];
    };
    // (shock propagation: Guendelman, Bridson and Fedkiw, "Nonconvex Rigid Bodies with Stacking", SIGGRAPH 2003. In a
    // contact whose face points up (or down) more than shock (the cosine, 0.5), the body below is held if it stands on
    // something fixed, through any chain of contacts, and only the one above moves: a light piece under a heavy one, or
    // under a heap, goes out of what holds it up and the rest make room, instead of being pushed back in by the weight of
    // numbers (Gauss-Seidel, like Rapier's own solver, moves a 1:220 pair at 1/220 of the rate). The contacts are taken
    // from the ground up, by how many contacts each body is from a fixed one.)
    if (shock !== false) {
      const adj = new Map(), lv = new Map(), Q = [];
      for (const c of C) { for (const [x, y] of [[c.A, c.B], [c.B, c.A]]) { let l = adj.get(x); if (!l) adj.set(x, l = []); l.push(y); } }
      for (const r of adj.keys()) if (!r.moves) { lv.set(r, 0); Q.push(r); }
      for (const r of adj.keys()) if (r.moves && r.grounded === T.passes) { lv.set(r, 1); Q.push(r); }
      for (let h = 0; h < Q.length; h++) for (const y of adj.get(Q[h])) if (!lv.has(y)) { lv.set(y, lv.get(Q[h]) + 1); Q.push(y); }
      for (const c of C) {
        measureC(c, cornerW(c)); const nw = c.nw, la = lv.get(c.A) ?? Infinity, lb = lv.get(c.B) ?? Infinity;
        c.hold = nw[1] > shock && c.A.moves && c.B.moves && lb < Infinity ? 2 : nw[1] < -shock && c.A.moves && c.B.moves && la < Infinity ? 1 : 0;
        c.lv = Math.min(la, lb);
      }
      C.sort((x, y) => x.lv - y.lv);
    }
    // (one Gauss-Seidel sweep of the contacts: each corrected by share of its depth past `past`)
    const sweep = (share, past, first) => {
      for (const c of C) {
        const { A, B } = c;
        // the corner (world) and the face (world) at the poses now: its separation along the face's normal
        const pa = cornerW(c), sep = measureC(c, pa), nw = c.nw;   // (sep negative inside)
        const Cc = Math.min(0, share * (sep + past)); if (!(Cc < 0)) continue;
        if (first) first(c);
        // (stopInto: the face of a body that does not move that a moving one is pushed out of, for its velocity into it)
        if (stopInto && A.moves && !B.moves) (A.into ??= []).push(nw.slice()); else if (stopInto && B.moves && !A.moves) (B.into ??= []).push(nw.map(x => -x));
        const imA = c.hold === 1 ? 0 : A.im, imB = c.hold === 2 ? 0 : B.im;
        const ca = imA ? comW(A) : null, cb = imB ? comW(B) : null;
        const ra = ca ? [pa[0] - ca[0], pa[1] - ca[1], pa[2] - ca[2]] : null, rb = cb ? [pa[0] - cb[0], pa[1] - cb[1], pa[2] - cb[2]] : null;
        // (A's corner goes out along +n, B's face away from it: impulse along n on A, -n on B)
        let k = imA + imB, ua = null, ub = null;
        if (ra) { const rn = cross(ra, nw); ua = mul(A.II, rn); k += rn[0] * ua[0] + rn[1] * ua[1] + rn[2] * ua[2]; }
        if (rb) { const rn = cross(rb, nw); ub = mul(B.II, rn); k += rn[0] * ub[0] + rn[1] * ub[1] + rn[2] * ub[2]; }
        if (!(k > 0)) continue;
        const P = -Cc / k;
        if (imA) apply(A, nw.map(x => x * P * imA), ua.map(x => x * P));
        if (imB) apply(B, nw.map(x => -x * P * imB), ub.map(x => -x * P));
      }
    };
    // (deep: the depth past deepDepth corrected whole, before the clamped iterations and outside their clamp: a corner a
    // strike drove deeper than that within a step comes out of it in the same pass; the rest as below)
    if (deepK > 0) {
      let any = false; for (const c of C) { const pa = cornerW(c); if (measureC(c, pa) < -deepK) { any = true; S.deep++; } }
      if (any) {
        for (let it = 0; it < iters; it++) sweep(1, deepK, null);
        for (const r of live) if (r.im && r.imPass === T.passes && (r.p.some((x, e) => x !== r.p0[e]) || r.q.some((x, e) => x !== r.q0[e]))) {
          r.pd = r.p.slice(); r.qd = r.q.slice();
          qrot(r.q0, r.lc, tmp); const c0 = [r.p0[0] + tmp[0], r.p0[1] + tmp[1], r.p0[2] + tmp[2]]; qrot(r.qd, r.lc, tmp);
          r.deep = Math.hypot(r.pd[0] + tmp[0] - c0[0], r.pd[1] + tmp[1] - c0[1], r.pd[2] + tmp[2] - c0[2]) + Math.hypot(...turnOf(r.q0, r.qd)) * r.rm;
        }
      }
    }
    for (let it = 0; it < iters; it++) sweep(beta, slop, it === 0 ? () => S.corrected++ : null);
    finish(live, S, t0);
    return S;
  }
  // write the moved bodies back once, keep the poses for the next pass's crossed faces, and count
  function finish(live, S, t0) {
    const tmp = [0, 0, 0];
    for (const r of live) {
      if (r.im && r.imPass === T.passes && r.dx && (r.p.some((x, e) => x !== r.p0[e]) || r.q.some((x, e) => x !== r.q0[e]))) {
        const b = r.body;
        // the clamp: the whole pass's move of its centre of mass and turn about it (after the deep part, if any),
        // scaled down together so that no corner moves further than maxSpeed dt (|dx| + |th| rm bounds every corner's
        // move: a chord is no longer than its arc)
        const ps = r.pd ?? r.p0, qs = r.qd ?? r.q0;
        qrot(qs, r.lc, tmp); const cs = [ps[0] + tmp[0], ps[1] + tmp[1], ps[2] + tmp[2]];
        qrot(r.q, r.lc, tmp); let dxc = [r.p[0] + tmp[0] - cs[0], r.p[1] + tmp[1] - cs[1], r.p[2] + tmp[2] - cs[2]];
        let th = turnOf(qs, r.q); const cost = Math.hypot(...dxc) + Math.hypot(...th) * r.rm;
        if (cost > r.budget) {
          const s = r.budget / cost; r.clampedNow = true; dxc = dxc.map(x => x * s); th = th.map(x => x * s);
          r.q = turned(qs, th); qrot(r.q, r.lc, tmp);
          for (let e = 0; e < 3; e++) r.p[e] = cs[e] + dxc[e] - tmp[e];
        }
        // (its whole move, from where the pass found it)
        qrot(r.q0, r.lc, tmp); const c0 = [r.p0[0] + tmp[0], r.p0[1] + tmp[1], r.p0[2] + tmp[2]]; qrot(r.q, r.lc, tmp);
        r.dx = [r.p[0] + tmp[0] - c0[0], r.p[1] + tmp[1] - c0[1], r.p[2] + tmp[2] - c0[2]];
        S.deepMost = Math.max(S.deepMost, r.deep);
        b.setTranslation({ x: r.p[0], y: r.p[1], z: r.p[2] }, false); b.setRotation({ x: r.q[0], y: r.q[1], z: r.q[2], w: r.q[3] }, false);
        if (r.into) { const v = b.linvel(), vv = [v.x, v.y, v.z]; for (const n of r.into) { const vn = vv[0] * n[0] + vv[1] * n[1] + vv[2] * n[2]; if (vn < 0) for (let e = 0; e < 3; e++) vv[e] -= vn * n[e]; } b.setLinvel({ x: vv[0], y: vv[1], z: vv[2] }, false); S.stopped = (S.stopped ?? 0) + 1; }
        S.moved++; if (r.clampedNow) S.clamped++;
        // (how far its corners moved, measured from the two poses: never past the clamp)
        let mv = 0; const a0 = [0, 0, 0], a1 = [0, 0, 0];
        for (const p of r.parts) for (let k = 0; k < p.V.length; k += 3) { tmp[0] = p.V[k]; tmp[1] = p.V[k + 1]; tmp[2] = p.V[k + 2]; qrot(r.q0, tmp, a0); qrot(r.q, tmp, a1); mv = Math.max(mv, Math.hypot(a1[0] + r.p[0] - a0[0] - r.p0[0], a1[1] + r.p[1] - a0[1] - r.p0[1], a1[2] + r.p[2] - a0[2] - r.p0[2])); }
        S.most = Math.max(S.most, mv); const over = mv > (r.budget + r.deep) * (1 + 1e-6) + 1e-9 * K; if (over) S.overClamp++;
        // (the lift's m g h, J: dx is in Rapier's units, K a metre; the body's own gravity scale on g)
        S.potential += b.mass() * g * r.gs * r.dx[1] / K;
        // (what the move may change its m g h by, either way: a body whose gravity pulls it up as much as one pulled down)
        const E1 = energyOf(r, r.q, r.p), allow = r.m * g * Math.abs(r.gs) * (r.budget + r.deep) / K;
        if (over || E1 - r.E0 > 0.01 * Math.abs(r.E0) + allow) { S.thrown++; if (T.throws.length < 50) T.throws.push({ body: b.handle, pass: T.passes, J: +(E1 - r.E0).toPrecision(3), of: +r.E0.toPrecision(3), over }); }
        if (E1 - r.E0 > 0.01 * Math.abs(r.E0)) S.thrownLiteral++;
        r.E1 = E1;
        // (a correction that turns back on the last one: logged)
        const L = Math.hypot(...r.dx), dir = r.dx.map(x => x / (L || 1));
        if (r.lastDir && r.lastDir[0] * dir[0] + r.lastDir[1] * dir[1] + r.lastDir[2] * dir[2] < -0.5) { S.reversed++; if (T.reversals.length < 50) T.reversals.push({ body: b.handle, pass: T.passes, mm: +(L / K * 1000).toFixed(4) }); }
        r.lastDir = dir;
        if (o.onMoved) o.onMoved(b, r.dx.map(x => x / K), r.q);
      } else if (r.moves) r.lastDir = null;
      r.clampedNow = false; r.im = undefined; r.into = undefined;
      // (the poses the pass left, and those it found: the same unless it moved the body)
      r.prev0P = r.p0 && r.imPass === T.passes ? r.p0 : r.p; r.prev0Q = r.q0 && r.imPass === T.passes ? r.q0 : r.q; r.prevP = r.p; r.prevQ = r.q;   // (run makes new arrays each pass)
      // (the faces kept: those of the corners inside at this pass, for the next)
      if (r.keep.size || r.keepNow.size) { r.keep = r.keepNow; r.keepNow = new Map(); }
    }
    T.passes++;
    const ms = performance.now() - t0; T.ms += ms; T.worstStep = Math.max(T.worstStep, ms);
    for (const k of ['crossedInPass', 'contacts', 'deep', 'corrected', 'moved', 'clamped', 'reversed', 'nearest', 'untrusted', 'potential', 'overClamp', 'thrown', 'thrownLiteral', 'launched']) T[k] += S[k];
    T.deepest = Math.max(T.deepest, S.deepest / K); T.most = Math.max(T.most, S.most / K); T.asleep = Math.max(T.asleep, S.asleep / K); T.deepMost = Math.max(T.deepMost, S.deepMost / K);
    S.ms = ms; S.deepest /= K; S.most /= K; S.asleep /= K; S.deepMost /= K;
  }
  const stats = () => ({ bodies: recs.size, passes: T.passes, contacts: T.contacts, crossedInPass: T.crossedInPass, corrected: T.corrected, moved: T.moved, clamped: T.clamped, reversed: T.reversed, nearest: T.nearest, untrusted: T.untrusted, deep: T.deep, deepMostMm: +(T.deepMost * 1000).toFixed(4), deepestMm: +(T.deepest * 1000).toFixed(4), mostMm: +(T.most * 1000).toFixed(5), potentialJ: +T.potential.toPrecision(4), overClamp: T.overClamp, thrown: T.thrown, thrownLiteral: T.thrownLiteral, throws: T.throws.slice(0, 10), launched: T.launched, launches: T.launches.slice(0, 10), asleepMm: +(T.asleep * 1000).toFixed(4), ms: +T.ms.toFixed(1), msPerPass: T.passes ? +(T.ms / T.passes).toFixed(4) : 0, worstMs: +T.worstStep.toFixed(3), reversals: T.reversals.slice(0, 10) });
  return { add, remove, run, stats, bodies: recs, get datum() { return datum / K; }, set datum(y) { datum = y * K; } };
}
