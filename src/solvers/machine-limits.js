// What a machine may ask for: the machine op's own bounds, beside GEO_LIMITS (src/geo/limits.js). A machine's settings are
// lists of plain objects (bodies, ropes, draw pieces) whose sizes no schema type holds, so their counts are checked here
// before anything is made. Each limit is at least ten times what the largest machine made with Daedala so far asks (85
// bodies of 5,200 colliders, 100 parts, 27 s at 960 steps a second, its parts at 120 poses a second, cloth, seven ropes,
// two liquid regions and a sand region, its walls of up to 1,551 boxes): what it asks is in the comments, [n].
//
// The work a run does (the making of its colliders, its cloths, its ropes, the contacts, the broken pieces, the regions on
// the GPU, the audit) is held to the machine's budgets in WORK_LIMITS (machineShapes, machineCloth, machineRopes...:
// geo/limits.js plannedWork and workCounter), as every other op's work is, and what it holds to the node's account.
export const MACHINE_LIMITS = Object.freeze({
  // its bodies, whatever they collide as (a body drawn only is still stepped and recorded) [85]
  bodies: 1 << 14,
  // what the bodies' shapes and draw pieces make
  colliders: 1 << 16,        // colliders in all, every body's shapes and what its draw pieces make [5,200]
  hullPoints: 1 << 16,       // points of one hull shape, or of a mesh made into hulls (hull.js HULL_LIMITS)
  hullPointsTotal: 1 << 21,  // points of every hull in all, the bodies' shapes and what their pieces and draw pieces make [7,474]
  meshTriangles: 1 << 20,    // triangles of one mesh collider (a fixed body's triangle mesh), or of all a fractured body's pieces
  pieces: 1 << 12,           // pieces one body takes from an input (piecesFrom) [16]
  // a draw piece's own numbers (machine-drawn.js checkPiece) [segments 127, rings 20, radial 10, colliderSegments 16,
  // profile 12, tube points 128]
  segments: 2048, rings: 512, radial: 256, capSegments: 64, bevelSegments: 16, curveSegments: 256, colliderSegments: 256,
  profile: 512, tubePoints: 2048, outline: 2048, holes: 256, maxHulls: 64,
  // ropes, and the fixed pulleys one runs over [7; 2]
  ropes: 1024, pulleys: 256,
  // a liquid or sand region's boxes (every shape of its walls, and with contain of what its box meets): what it may hold,
  // and be given in a frame [1,551]
  regionBodies: 1 << 14,
  sandSubsteps: 4096,        // a sand region's substeps a frame (its cell size and the frame's length) [275]
  // the interpenetration audit: pairs of parts it keeps track of (near each other at some pose), and pairs side by side
  // along its sweep's axis in one pose
  auditPairs: 1 << 20, auditCandidates: 1 << 22,
});

// The most points a piece made into one hull (collide: 'hull', a part sphere, a tapered cylinder, an extrusion, a mesh) can
// have, from its numbers alone, before three.js draws it: a sphere's (segments + 1) x (rings + 1), a cylinder's two rings
// and centres, an extrusion's outline and holes at each of its layers (two, four bevelled), a lathe's profile at each of its
// colliders' angles, a mesh's points. 0 for a piece that makes no hull.
export function pieceHullPoints(p, mode = p?.collide === true || p?.collide === undefined ? 'auto' : p?.collide) {
  const len = v => (Array.isArray(v) || ArrayBuffer.isView(v) ? v.length : 0), seg = p.segments;
  if (p.sphere !== undefined) {
    const whole = (p.phi?.[1] ?? Math.PI * 2) >= Math.PI * 2 - 1e-6 && (p.theta?.[1] ?? Math.PI) >= Math.PI - 1e-6;
    return whole && mode !== 'hull' ? 0 : ((seg ?? 24) + 1) * ((p.rings ?? Math.max(8, Math.round((seg ?? 24) * 2 / 3))) + 1);
  }
  if (p.cylinder) { const [, a, b = a] = p.cylinder; return p.open || (Math.abs(a - b) < 1e-9 && mode !== 'hull') ? 0 : 2 * ((seg ?? 24) + 1) + 2; }
  if (p.extrude) return (p.extrude.bevel ? 4 : 2) * (len(p.extrude.outline) + (Array.isArray(p.extrude.holes) ? p.extrude.holes.reduce((t, h) => t + len(h), 0) : 0));
  if (p.lathe && mode === 'hull') return len(p.lathe.profile) * ((p.colliderSegments ?? Math.min(seg ?? 32, 16)) + 1);
  return 0;
}

// What in a draw piece (solvers/machine-drawn) is past MACHINE_LIMITS: a message, or null when it is within them. (Its
// numbers' own sense, such as a segment count of zero, is three.js's to judge; only their size is held here, so a piece
// cannot ask for a mesh or a set of colliders without end.) collides: whether it is made into colliders (collideAsDrawn);
// a mesh's points are a hull's only then, and so are a piece's made into one hull.
export function checkPiece(p, { collides = true } = {}) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return 'a piece is an object';
  const L = MACHINE_LIMITS, len = v => (Array.isArray(v) || ArrayBuffer.isView(v) ? v.length : 0);
  const at = (v, max, what) => (v !== undefined && !(typeof v === 'number' && v <= max) ? `${what} ${JSON.stringify(v)} is past the ${max} a piece may have (MACHINE_LIMITS)` : null);
  for (const [k, max] of [['segments', L.segments], ['rings', L.rings], ['radial', L.radial], ['capSegments', L.capSegments], ['bevelSegments', L.bevelSegments], ['colliderSegments', L.colliderSegments]]) { const m = at(p[k], max, k); if (m) return m; }
  if (p.torus !== undefined && p.torus[2] !== undefined && !(p.torus[2] > 0 && p.torus[2] <= Math.PI * 2 + 1e-9)) return `torus's arc ${JSON.stringify(p.torus[2])} must be above 0 and at most 2 pi`;
  if (p.lathe && len(p.lathe.profile) > L.profile) return `a lathe's profile of ${len(p.lathe.profile)} points is past the ${L.profile} it may have (MACHINE_LIMITS.profile)`;
  if (p.tube && len(p.tube.points) > L.tubePoints) return `a tube of ${len(p.tube.points)} points is past the ${L.tubePoints} it may have (MACHINE_LIMITS.tubePoints)`;
  if (p.extrude) {
    const e = p.extrude, m = at(e.curveSegments, L.curveSegments, 'extrude.curveSegments'); if (m) return m;
    if (len(e.outline) > L.outline) return `an outline of ${len(e.outline)} points is past the ${L.outline} it may have (MACHINE_LIMITS.outline)`;
    if (len(e.holes) > L.holes) return `${len(e.holes)} holes are past the ${L.holes} an extrusion may have (MACHINE_LIMITS.holes)`;
    for (const h of Array.isArray(e.holes) ? e.holes : []) if (len(h) > L.outline) return `a hole of ${len(h)} points is past the ${L.outline} it may have (MACHINE_LIMITS.outline)`;
  }
  if (p.decompose) { const m = at(p.decompose.maxHulls, L.maxHulls, 'decompose.maxHulls'); if (m) return m; }
  if (p.mesh) {
    const nv = len(p.mesh.vertices) / 3, nt = len(p.mesh.indices) / 3;
    if (nt > L.meshTriangles) return `a mesh of ${Math.ceil(nt)} triangles is past the ${L.meshTriangles} it may have (MACHINE_LIMITS.meshTriangles)`;
    // (made into hulls, as a dynamic body's mesh is: its points are a hull's)
    if (collides && p.collide !== 'trimesh' && p.collide !== false && nv > L.hullPoints) return `a mesh of ${Math.ceil(nv)} points made into hulls is past the ${L.hullPoints} a hull may have (MACHINE_LIMITS.hullPoints): collide: 'trimesh' for a fixed body`;
  }
  // (a piece made into one hull: its drawn points are the hull's, counted from its numbers before it is drawn)
  if (collides && p.collide !== false) { const n = pieceHullPoints(p); if (n > L.hullPoints) return `a piece made into one hull of up to ${n} points is past the ${L.hullPoints} a hull may have (MACHINE_LIMITS.hullPoints): fewer segments, rings or outline points`; }
  return null;
}
