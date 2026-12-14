// What a machine may ask for and the work its run may do: the machine op's own bounds, beside GEO_LIMITS (src/geo/limits.js).
// A machine's settings are lists of plain objects (bodies, ropes, draw pieces) whose sizes no schema type holds, so their
// counts are checked here before anything is made, and the work its run does past what its settings fix (contacts found as
// it goes, the audit's pairs, broken pieces near each other) is counted as it is done. The counts are the machine's own,
// never a clock: whether a run fits does not depend on the computer or its load. Each limit and budget is at least ten
// times what the largest machine made with Daedala so far asks (85 bodies of 5,200 colliders, 100 parts, 27 s at 960 steps
// a second, its parts at 120 poses a second, cloth, seven ropes, two liquid regions and a sand region, its walls of up to
// 1,551 boxes): what it asks is in the comments, [n]. The budgets of the work it does on the GPU (sand, the regions'
// boxes) allow tens of minutes there; the rest about one to five minutes on an Apple M-series machine.
//
// plannedMachineWork(limits, key, units, { where, product, ask }) and machineWorkCounter(limits, key, ...) -> { add(n), total }
// throw over_limit past MACHINE_WORK[key] times the cook's own `limits.work` (a multiplier, at most MACHINE_WORK_CEILING:
// cook(g, { limits: { work: 4 } }) from a script; no scene setting reaches it), as limits.js's other guards do.
import { overLimit } from '../geo/limits.js';

export const MACHINE_LIMITS = Object.freeze({
  // what the bodies' shapes and draw pieces make
  colliders: 1 << 16,        // colliders in all, every body's shapes and what its draw pieces make [5,200]
  hullPoints: 1 << 16,       // points of one hull shape, or of a mesh made into hulls (hull.js HULL_LIMITS)
  meshTriangles: 1 << 20,    // triangles of one mesh collider (a fixed body's triangle mesh), or of all a fractured body's pieces
  pieces: 1 << 12,           // pieces one body takes from an input (piecesFrom) [16]
  // a draw piece's own numbers (machine-drawn.js checkPiece) [segments 127, rings 20, radial 10, colliderSegments 16,
  // profile 12, tube points 128]
  segments: 2048, rings: 512, radial: 256, capSegments: 64, bevelSegments: 16, curveSegments: 256, colliderSegments: 256,
  profile: 512, tubePoints: 2048, outline: 2048, holes: 256, maxHulls: 64,
  // ropes [7]
  ropes: 1024,
  // a liquid or sand region's boxes (every shape of its walls, and with contain of what its box meets): what it may hold,
  // and be given in a frame [1,551]
  regionBodies: 1 << 14,
  sandSubsteps: 4096,        // a sand region's substeps a frame (its cell size and the frame's length) [275]
  // the interpenetration audit: pairs of parts it keeps track of (near each other at some pose), and pairs side by side
  // along its sweep's axis in one pose
  auditPairs: 1 << 20, auditCandidates: 1 << 22,
});

export const MACHINE_WORK = Object.freeze({
  ropes: 2 ** 34,            // ropeContacts: bead passes, beads x iterations x (frames x substeps + its settling) [4.4e8]
  contacts: 2 ** 35,         // clothContacts and ropeContacts: colliders tried, point by point, substep by substep [2.5e9]
  pieces: 2 ** 30,           // pieceContacts: broken pieces' pairs and their corners tried, step by step [2.9e7]
  sand: 2 ** 38,             // a sand region's cell and particle substeps, (cells + particles) x substeps x frames [1.7e10]
  regionBodies: 2 ** 47,     // the regions' boxes, (cells + particles) x boxes, each frame (a sand region's, each substep) [6.0e12]
  audit: 2 ** 35,            // the audit: poses placed, pairs tried and surface points measured [1.3e9]
  auditParticles: 2 ** 27,   // the audit's particle checks: particles and the colliders round them, checked frames [8.2e6]
});

// The most the cook's own limits.work may multiply them by
export const MACHINE_WORK_CEILING = 64;
const workOf = limits => { const w = limits?.work; return typeof w === 'number' && w > 0 ? Math.min(w, MACHINE_WORK_CEILING) : 1; };
const big = n => (Number.isFinite(n) ? (n >= 1e6 ? n.toPrecision(3) : String(Math.ceil(n))) : String(n));
const budget = (limits, key) => { if (!Object.hasOwn(MACHINE_WORK, key)) throw new Error(`machine: no MACHINE_WORK.${key}`); return MACHINE_WORK[key] * workOf(limits); };
const named = (limits, key) => `MACHINE_WORK.${key}${workOf(limits) !== 1 ? ` x ${workOf(limits)}` : ''}`;
const hint = (ask, limits) => `${ask ?? 'Lower the settings that drive this work'}, or raise every budget for this cook from a script: cook(g, { limits: { work: N } }), at most ${MACHINE_WORK_CEILING} (now ${workOf(limits)}).`;

/** Throws over_limit unless `units` of work (counted from the settings before the loop starts) fit the budget. */
export function plannedMachineWork(limits, key, units, { where = 'machine', product = 'units of work', ask } = {}) {
  const b = budget(limits, key);
  if (!(units <= b)) overLimit(`${where} would take ${big(units)} ${product}, more than the ${big(b)} it may (${named(limits, key)})`, hint(ask, limits));
}

/** A counter for work only known as it goes: add(n) throws over_limit once the total passes the budget. */
export function machineWorkCounter(limits, key, { where = 'machine', product = 'units of work', ask } = {}) {
  const b = budget(limits, key);
  let total = 0;
  return {
    add(n) { total += n; if (!(total <= b)) overLimit(`${where} has taken more than the ${big(b)} ${product} it may (${named(limits, key)})`, hint(ask, limits)); },
    get total() { return total; },
  };
}

// What in a draw piece (solvers/machine-drawn) is past MACHINE_LIMITS: a message, or null when it is within them. (Its
// numbers' own sense, such as a segment count of zero, is three.js's to judge; only their size is held here, so a piece
// cannot ask for a mesh or a set of colliders without end.) collides: whether it is made into colliders (collideAsDrawn);
// a mesh's points are a hull's only then.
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
  return null;
}
