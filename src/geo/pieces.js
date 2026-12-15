// daedala/pieces: a cooked geometry as a machine's draw pieces, and a loaded model's empties by name. Plain functions, no
// three.js, no Node: a page, a script and the machine op share them.
//
//   geoToDrawPieces(geo, { by, only, frame, material, collide, look, mass, density, at, rotate, quat })
//     The geometry's polygons as daedala/solvers/machine-drawn mesh pieces ({ mesh: { vertices, indices, uvs? }, name,
//     look, material, collide, ... }), one a group of its prims: by `by`, a prim attribute (default: mat when the geometry
//     has it, as `load` writes from a glTF's materials, else part, as `load` writes a piece a mesh node, else one piece of
//     everything). A group's key names its piece (name and look: the page draws it with that material); a load's part
//     keys are its parts' names (detail.load.parts). only: the keys to keep (a string or a list). frame: { at, quat }, the
//     frame the vertices are given in (a body's: v' = quat^-1 (v - at)); origin: [x, y, z], the same as frame.at alone.
//     The rest is copied onto every piece (collide 'decompose' unless given). A corner keeps its own uv where the
//     geometry has vertex uvs (one point a corner where they differ), else its point's.
//
//   emptiesOf(geo) -> { [name]: { position, quat, scale, extras? } }
//     detail.load.empties (a glTF's empty nodes: pivots and sockets placed in the model), by name, each a copy; an object
//     with no prototype (look a name up with Object.hasOwn, or `in`), the first of two empties with one name kept.
import { triangulate } from './geometry.js';

const qrot = (q, v) => { const u = [q[0], q[1], q[2]], c = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], t = c(u, v).map(x => x * 2), w = c(u, t); return [v[0] + t[0] * q[3] + w[0], v[1] + t[1] * q[3] + w[1], v[2] + t[2] * q[3] + w[2]]; };
const finite3 = v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);

export function emptiesOf(geo) {
  // (no prototype: a glTF name is only ever its own entry, never __proto__'s setter or an inherited toString)
  const out = Object.create(null);
  for (const e of geo?.detail?.load?.empties ?? []) {
    if (!e || typeof e.name !== 'string' || !e.name || Object.hasOwn(out, e.name) || ![e.position, e.quat, e.scale].every(Array.isArray)) continue;
    out[e.name] = { position: [...e.position], quat: [...e.quat], scale: [...e.scale], ...(e.extras !== undefined ? { extras: structuredClone(e.extras) } : {}) };
  }
  return out;
}

// the attribute a geometry's prims are grouped by when none is named: mat, else part, else none (one piece)
export const groupAttribute = (geo, by) => (by !== undefined && by !== null ? by : geo.prims.has('mat') ? 'mat' : geo.prims.has('part') ? 'part' : null);

/**
 * The triangles of a geometry, grouped as geoToDrawPieces groups them: Map key -> the corners (vertex indices) of its
 * triangles. Exported for a caller that counts what the pieces will hold before they are made (the machine op).
 */
export function pieceGroups(geo, { by, only } = {}) {
  const attr = groupAttribute(geo, by);
  if (attr !== null && !geo.prims.has(attr)) throw new Error(`there is no prim attribute '${attr}' to group the pieces by`);
  const a = attr !== null ? geo.prims.get(attr) : null, parts = attr === 'part' ? geo.detail?.load?.parts : null;
  const keyOf = p => {
    if (!a) return '';
    const raw = a.size === 1 ? a.data[p] : Array.from(a.data.slice(p * a.size, (p + 1) * a.size)).join(',');
    return parts && Number.isInteger(raw) && typeof parts[raw]?.name === 'string' ? parts[raw].name : String(raw);
  };
  const keep = only === undefined || only === null ? null : new Set([].concat(only).map(String));
  const { tri, prim } = triangulate(geo), groups = new Map();
  for (let t = 0; t < tri.length; t += 3) {
    const k = keyOf(prim[t / 3]);
    if (keep && !keep.has(k)) continue;
    let list = groups.get(k);
    if (!list) groups.set(k, list = []);
    list.push(tri[t], tri[t + 1], tri[t + 2]);
  }
  return groups;
}

export function geoToDrawPieces(geo, { by, only, frame, origin, material, collide = 'decompose', look, mass, density, at, rotate, quat } = {}) {
  if (!geo?.primCount) return [];
  const f = frame ?? (origin ? { at: origin } : null);
  if (f && ((f.at !== undefined && !finite3(f.at)) || (f.quat !== undefined && !(Array.isArray(f.quat) && f.quat.length === 4 && f.quat.every(Number.isFinite))))) throw new Error('frame is { at: [x, y, z], quat: [x, y, z, w] }');
  const fa = f?.at ?? [0, 0, 0], fq = f?.quat ? (() => { const l = Math.hypot(...f.quat) || 1; return [-f.quat[0] / l, -f.quat[1] / l, -f.quat[2] / l, f.quat[3] / l]; })() : null;
  const toFrame = (x, y, z) => { const v = [x - fa[0], y - fa[1], z - fa[2]]; return fq ? qrot(fq, v) : v; };
  const vUV = geo.verts.has('uv') && geo.verts.get('uv').size === 2 ? geo.verts.data('uv') : null;
  const pUV = !vUV && geo.points.has('uv') && geo.points.get('uv').size === 2 ? geo.points.data('uv') : null;
  const pieces = [];
  for (const [key, corners] of pieceGroups(geo, { by, only })) {
    const vertices = [], indices = [], uvs = vUV || pUV ? [] : null, index = new Map();
    for (const v of corners) {
      const p = geo.vertPoint[v];
      const u = vUV ? vUV[v * 2] : pUV ? pUV[p * 2] : 0, w = vUV ? vUV[v * 2 + 1] : pUV ? pUV[p * 2 + 1] : 0;
      // (one point a corner whose uv differs from another's at the same point: a seam stays a seam)
      const k = vUV ? `${p}|${u}|${w}` : p;
      let i = index.get(k);
      if (i === undefined) {
        i = vertices.length / 3; index.set(k, i);
        const q = toFrame(geo.P[p * 3], geo.P[p * 3 + 1], geo.P[p * 3 + 2]);
        vertices.push(Math.round(q[0] * 1e6) / 1e6, Math.round(q[1] * 1e6) / 1e6, Math.round(q[2] * 1e6) / 1e6);
        if (uvs) uvs.push(u, w);
      }
      indices.push(i);
    }
    pieces.push({
      mesh: { vertices, indices, ...(uvs ? { uvs } : {}) },
      ...(key ? { name: key, look: look ?? key } : look !== undefined ? { look } : {}),
      ...(material !== undefined ? { material } : {}),
      ...(collide !== undefined ? { collide } : {}),
      ...(mass !== undefined ? { mass } : {}),
      ...(density !== undefined ? { density } : {}),
      ...(at !== undefined ? { at: [...at] } : {}),
      ...(rotate !== undefined ? { rotate: [...rotate] } : {}),
      ...(quat !== undefined ? { quat: [...quat] } : {}),
    });
  }
  return pieces;
}
