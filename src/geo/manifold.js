// Daedala geometry in and out of Manifold (manifold-3d: exact, robust mesh booleans in WebAssembly; Apache-2.0; pinned).
//
// loadManifold() -> the WebAssembly module, loaded once.
// toManifold(wasm, g, layout, { faceBase, runId, weld, stats }) -> a Manifold of g's closed polygons (cut into triangles).
//   Every point and vertex attribute named in the layout rides along as a vertex property (manifold interpolates them onto
//   new vertices from the face they lie on); each triangle's faceID is faceBase + its prim, so output faces name their
//   source. An input of several closed pieces that overlap (a set of cutters made as one mesh) is their union: Manifold
//   takes one mesh as one solid, and pieces passing through each other would leave folded sheets and slivers in the
//   result. stats.pieces / stats.overlapping count what was joined.
// fromManifold(m, layout, sources, { split }) -> Geometry: triangles, points welded (or split where properties differ),
//   attributes back in their classes, prim attributes copied from the source prims, prim attribute `operand`.
// layoutOf(inputs) -> the attributes every input contributes (the union; missing ones are zero).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Geometry, TYPES } from './geometry.js';
import { meshEdges, polyTriangles } from './edges.js';
import { fail } from '../errors.js';

// (the package's own version, part of the boolean op's cache keys: an upgrade re-cooks)
// null when manifold-3d is not installed: Daedala still loads, and only a boolean says so when it cooks
export const MANIFOLD_VERSION = (() => {
  try { return JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.resolve('manifold-3d'))), 'package.json'), 'utf8')).version; }
  catch { return null; }
})();

let loading = null;
export function loadManifold() {
  if (!MANIFOLD_VERSION) fail('missing_dependency', 'The boolean op needs the manifold-3d package, which is not installed.', { hint: 'Run `npm install` in the Daedala folder (manifold-3d is a dependency).' });
  loading ??= import('manifold-3d').then(async ({ default: Module }) => { const m = await Module(); m.setup(); return m; });
  return loading;
}

const NUMERIC = a => a.type !== 'str';

/** The point and vertex attributes the inputs carry, laid out as property channels after x, y, z. */
export function layoutOf(inputs, where = {}) {
  const spec = new Map();
  for (const g of inputs) for (const [cls, t] of [['point', g.points], ['vertex', g.verts]]) for (const a of t.map.values()) {
    if (!NUMERIC(a) || (cls === 'point' && a.name === 'P')) continue;
    const key = `${cls}:${a.name}`, s = spec.get(key);
    if (s && (s.type !== a.type || s.size !== a.size)) fail('attribute_conflict', `Inputs disagree about ${cls} attribute '${a.name}': ${s.type}[${s.size}] and ${a.type}[${a.size}].`, { ...where, hint: 'Make them agree upstream (rename one, or convert it with a wrangle).' });
    if (!s) spec.set(key, { cls, name: a.name, type: a.type, size: a.size });
  }
  let off = 3;
  const list = [...spec.values()];
  for (const a of list) { a.offset = off; off += a.size; }
  return { attribs: list, numProp: off, vertex: list.some(a => a.cls === 'vertex') };
}

/** A Manifold from g's closed polygons. Throws a DaedalaError when they do not close up. */
export function toManifold(wasm, g, layout, { faceBase = 0, runId = 0, weld = 0, index = 0, where = {}, stats = null } = {}) {
  const { Manifold, Mesh } = wasm;
  const E = meshEdges(g), { tri, prim } = polyTriangles(g, E), nt = prim.length, P = g.P, vp = g.vertPoint, np = layout.numProp;
  if (!nt) fail('bad_input', `Input ${index} has no closed polygons.`, { ...where, hint: 'boolean works on closed meshes (box, sphere, extrude, sweep with caps, load...).' });
  const pa = layout.attribs.map(a => (a.cls === 'point' && g.points.has(a.name) ? g.points.get(a.name).data : null));
  const va = layout.attribs.map(a => (a.cls === 'vertex' && g.verts.has(a.name) ? g.verts.get(a.name).data : null));
  // property vertices: one per point, and more where a point's corners carry different vertex attributes
  const first = new Int32Array(g.pointCount).fill(-1), props = [], from = [], mFrom = [], mTo = [], tv = new Uint32Array(nt * 3);
  const row = new Float64Array(np);
  const fillRow = v => {
    const i = vp[v];
    row[0] = P[i * 3]; row[1] = P[i * 3 + 1]; row[2] = P[i * 3 + 2];
    layout.attribs.forEach((a, k) => { const d = a.cls === 'point' ? pa[k] : va[k], e = a.cls === 'point' ? i : v; for (let c = 0; c < a.size; c++) row[a.offset + c] = d ? d[e * a.size + c] : 0; });
  };
  const same = q => { for (let c = 3; c < np; c++) if (Math.fround(row[c]) !== props[q * np + c]) return false; return true; };
  const alts = layout.vertex ? new Map() : null;
  for (let k = 0; k < nt * 3; k++) {
    const v = tri[k], i = vp[v];
    let q = first[i];
    if (q < 0 || alts) {
      fillRow(v);
      if (q >= 0 && !same(q)) {
        const list = alts.get(i) ?? [];
        q = list.find(x => same(x)) ?? -1;
        if (q < 0) { q = from.length; from.push(i); for (let c = 0; c < np; c++) props.push(Math.fround(row[c])); list.push(q); alts.set(i, list); mFrom.push(q); mTo.push(first[i]); }
      } else if (q < 0) { q = from.length; first[i] = q; from.push(i); for (let c = 0; c < np; c++) props.push(Math.fround(row[c])); }
    }
    tv[k] = q;
  }
  const faceID = new Uint32Array(nt); for (let t = 0; t < nt; t++) faceID[t] = faceBase + prim[t];
  let mesh = new Mesh({
    numProp: np, vertProperties: Float32Array.from(props), triVerts: tv, faceID,
    mergeFromVert: Uint32Array.from(mFrom), mergeToVert: Uint32Array.from(mTo),
    runOriginalID: Uint32Array.from([runId]), runIndex: Uint32Array.from([0, nt * 3]),
  });
  mesh = mesh.merge(weld);
  let m;
  try { m = new Manifold(mesh); } catch (e) {
    if (e?.name !== 'ManifoldError') throw e;
    const { open, shared } = edgeDefects(g);
    fail('not_closed', `Input ${index} is not a closed surface whose faces agree about which way they face (${e.code}: ${open} open edges, ${shared} edges shared by more than two faces).`, { ...where, hint: 'Close it (caps on sweeps and extrusions), weld points split along edges (the weld setting), or rebuild it closed with remesh mode voxel.' });
  }
  const vol = m.volume();
  if (vol < 0) { m.delete(); fail('inside_out', `Input ${index} faces inward (its volume is ${vol.toPrecision(4)}).`, { ...where, hint: 'Reverse its polygons (counter-clockwise seen from outside), e.g. by loading or making it the other way round.' }); }
  // separate closed pieces, each facing outward (not a hollow: an inner, inward-facing shell keeps the input as it is), that
  // overlap: their union
  const pieces = m.decompose();
  if (pieces.length > 1 && pieces.every(q => q.volume() > 0)) {
    let sum = 0; for (const q of pieces) sum += q.volume();
    const u = wasm.Manifold.union(pieces);
    if (u.status() === 'NoError' && u.volume() < sum * (1 - 1e-9) - 1e-30) {
      if (stats) { stats.pieces = (stats.pieces ?? 0) + pieces.length; stats.overlapping = (stats.overlapping ?? 0) + 1; }
      for (const q of pieces) q.delete();
      m.delete();
      return u;
    }
    u.delete();
  }
  for (const q of pieces) q.delete();
  return m;
}

function edgeDefects(g) {
  const E = meshEdges(g); let open = 0, shared = 0;
  for (let k = 0; k < E.count; k++) { const n = E.heStart[k + 1] - E.heStart[k]; if (n === 1) open++; else if (n > 2) shared++; }
  return { open, shared };
}

/** Geometry from a Manifold's mesh. sources: [{ g, faceBase }] by input, to copy prim attributes and name the operand. */
export function fromManifold(m, layout, sources, { split = false, where = {} } = {}) {
  const o = m.getMesh(), np = o.numProp, VP = o.vertProperties, TV = o.triVerts, nv = o.numVert, nt = o.numTri;
  // geometric vertices: property vertices joined by the merge vectors
  const rep = Int32Array.from({ length: nv }, (_, i) => i);
  const find = i => { while (rep[i] !== i) { rep[i] = rep[rep[i]]; i = rep[i]; } return i; };
  for (let k = 0; k < o.mergeFromVert.length; k++) { const a = find(o.mergeFromVert[k]), b = find(o.mergeToVert[k]); if (a !== b) rep[a] = b; }
  // which input each property vertex belongs to (the first input among the triangles using it): a point on the seam
  // between two inputs takes its point attributes from the earlier input (the part being cut, not the cutter)
  const bases = sources.map(s => s.faceBase), fid = o.faceID;
  const operandOf = f => { let k = 0; while (k + 1 < bases.length && f >= bases[k + 1]) k++; return k; };
  const pvOp = new Int32Array(nv).fill(1 << 30);
  for (let t = 0; t < nt; t++) { const k = fid.length ? operandOf(fid[t]) : 0; for (let c = 0; c < 3; c++) { const i = TV[t * 3 + c]; if (k < pvOp[i]) pvOp[i] = k; } }
  // output points: one per geometric vertex, or per distinct property vertex when split
  const pointOf = new Int32Array(nv).fill(-1), srcOf = [];
  if (split) {
    const seen = new Map();
    for (let i = 0; i < nv; i++) {
      let key = String(find(i)); for (let c = 3; c < np; c++) key += ',' + VP[i * np + c];
      let id = seen.get(key); if (id === undefined) { id = srcOf.length; seen.set(key, id); srcOf.push(i); }
      pointOf[i] = id;
    }
  } else {
    const idOf = new Int32Array(nv).fill(-1);
    for (let i = 0; i < nv; i++) {
      const r = find(i);
      if (idOf[r] < 0) { idOf[r] = srcOf.length; srcOf.push(i); } else if (pvOp[i] < pvOp[srcOf[idOf[r]]]) srcOf[idOf[r]] = i;
      pointOf[i] = idOf[r];
    }
  }
  // (only points some triangle uses)
  const used = new Uint8Array(srcOf.length); for (let k = 0; k < nt * 3; k++) used[pointOf[TV[k]]] = 1;
  const keep = [], remap = new Int32Array(srcOf.length).fill(-1);
  for (let i = 0; i < srcOf.length; i++) if (used[i]) { remap[i] = keep.length; keep.push(srcOf[i]); }
  const n = keep.length, Pout = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) Pout[i * 3 + c] = VP[keep[i] * np + c];
  const g = Geometry.fromPositions(Pout), vpo = new Uint32Array(nt * 3);
  for (let k = 0; k < nt * 3; k++) vpo[k] = remap[pointOf[TV[k]]];
  const start = new Uint32Array(nt + 1); for (let t = 0; t <= nt; t++) start[t] = t * 3;
  g.setTopology(start, vpo, new Uint8Array(nt).fill(1));
  // attributes back in their classes (integers rounded, N made unit length again)
  for (const a of layout.attribs) {
    const count = a.cls === 'point' ? n : nt * 3, d = new TYPES[a.type](count * a.size);
    for (let e = 0; e < count; e++) {
      const pv = a.cls === 'point' ? keep[e] : TV[e];
      for (let c = 0; c < a.size; c++) { const x = VP[pv * np + a.offset + c]; d[e * a.size + c] = a.type === 'f32' ? x : Math.round(x); }
    }
    if (a.name === 'N' && a.type === 'f32' && a.size === 3) for (let e = 0; e < count; e++) { const l = Math.hypot(d[e * 3], d[e * 3 + 1], d[e * 3 + 2]); if (l > 0) for (let c = 0; c < 3; c++) d[e * 3 + c] /= l; }
    (a.cls === 'point' ? g.points : g.verts).set(a.name, a.type, a.size, d);
  }
  // prim attributes from the source prims, and which input each face came from
  const srcOfFace = t => { const f = fid.length ? fid[t] : 0; let k = 0; while (k + 1 < bases.length && f >= bases[k + 1]) k++; return [k, f - bases[k]]; };
  const spec = new Map();
  for (const s of sources) for (const a of s.g.prims.map.values()) {
    const x = spec.get(a.name);
    if (x && (x.type !== a.type || x.size !== a.size)) fail('attribute_conflict', `Inputs disagree about prim attribute '${a.name}': ${x.type}[${x.size}] and ${a.type}[${a.size}].`, { ...where, hint: 'Make them agree upstream.' });
    spec.set(a.name, { type: a.type, size: a.size });
  }
  const operand = new Int32Array(nt), from = [];
  for (let t = 0; t < nt; t++) { const [k, p] = srcOfFace(t); operand[t] = k; from.push([k, p]); }
  for (const [name, { type, size }] of spec) {
    if (name === 'operand') continue;
    const d = type === 'str' ? new Array(nt * size).fill('') : new TYPES[type](nt * size);
    for (let t = 0; t < nt; t++) { const [k, p] = from[t], a = sources[k].g.prims.map.get(name); if (a) for (let c = 0; c < size; c++) d[t * size + c] = a.data[p * size + c]; }
    g.prims.set(name, type, size, d);
  }
  g.prims.set('operand', 'i32', 1, operand);
  return g;
}

