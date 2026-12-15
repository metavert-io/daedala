// export: write geometry to a binary glTF file (.glb) that three.js, Blender, game engines and viewers read.
// Closed polygons become triangles (normals, uvs, Cd as vertex colour), open curves line segments, loose points points;
// height fields a terrain mesh with every layer as an attribute. Other float point attributes go along as glTF custom
// attributes (_NAME, as the format requires). The input passes through unchanged; the op always runs.
//
// With `parts` (a prim attribute naming each polygon's part) the file is a scene of named nodes instead: one mesh node per
// part, placed in a hierarchy (`nodes`: parent, translation, rotation, scale, extras), with materials by name from another prim
// attribute, empties from named loose points, skins (a skeleton of named bones, joints and weights per point, inverse bind
// matrices from the bones' rest placement) and morph targets (point attributes holding offsets). What a graph knows best
// can travel in the detail instead of the settings: detail.gltf = { nodes, skeleton, materials } (several inputs are merged).
//
// The file is kept inside the scene's project (and, through MCP, inside the server's root), links followed at every step
// of its path (project/outdir.js opFile), and written by an exclusive temporary file and a rename at the real path that
// check returned (cache/writer.js writeFileExclusive): never through a link, a pipe or a device standing at its name.
import { basename, dirname } from 'node:path';
import { mergeAll } from './modify.js';
import { fail } from '../errors.js';
import { writeFileExclusive } from '../cache/writer.js';
import { opWriteFile } from '../project/outdir.js';
import { fileIn, makeFolder } from '../project/confine.js';
import * as SH from './shapes.js';
import { nodeMemory } from '../geo/limits.js';

// (a chunk padded to four bytes: with zeros, or with spaces after the JSON)
const PADS = { 0: Buffer.alloc(3), 32: Buffer.alloc(3, 0x20) };
const pad4 = (b, fill = 0) => Buffer.concat([b, PADS[fill].subarray(0, (4 - (b.length % 4)) % 4)]);
const TYPE = { 1: 'SCALAR', 2: 'VEC2', 3: 'VEC3', 4: 'VEC4', 16: 'MAT4' };
const COMPONENT = { Float32Array: 5126, Uint32Array: 5125, Uint16Array: 5123, Uint8Array: 5121, Int16Array: 5122, Int8Array: 5120 };

// ------------------------------------------------------------------ 4x4 matrices, column-major (as glTF stores them)
const I4 = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const mul4 = (a, b) => { const o = new Array(16).fill(0); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o; };
const compose = (t = [0, 0, 0], q = [0, 0, 0, 1], s = [1, 1, 1]) => {
  const [x, y, z, w] = q, [sx, sy, sz] = s;
  return [(1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0, t[0], t[1], t[2], 1];
};
function invert4(m) {
  const a = m, o = new Array(16);
  const b00 = a[0] * a[5] - a[1] * a[4], b01 = a[0] * a[6] - a[2] * a[4], b02 = a[0] * a[7] - a[3] * a[4], b03 = a[1] * a[6] - a[2] * a[5];
  const b04 = a[1] * a[7] - a[3] * a[5], b05 = a[2] * a[7] - a[3] * a[6], b06 = a[8] * a[13] - a[9] * a[12], b07 = a[8] * a[14] - a[10] * a[12];
  const b08 = a[8] * a[15] - a[11] * a[12], b09 = a[9] * a[14] - a[10] * a[13], b10 = a[9] * a[15] - a[11] * a[13], b11 = a[10] * a[15] - a[11] * a[14];
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06, d = 1 / det;
  o[0] = (a[5] * b11 - a[6] * b10 + a[7] * b09) * d; o[1] = (a[2] * b10 - a[1] * b11 - a[3] * b09) * d; o[2] = (a[13] * b05 - a[14] * b04 + a[15] * b03) * d; o[3] = (a[10] * b04 - a[9] * b05 - a[11] * b03) * d;
  o[4] = (a[6] * b08 - a[4] * b11 - a[7] * b07) * d; o[5] = (a[0] * b11 - a[2] * b08 + a[3] * b07) * d; o[6] = (a[14] * b02 - a[12] * b05 - a[15] * b01) * d; o[7] = (a[8] * b05 - a[10] * b02 + a[11] * b01) * d;
  o[8] = (a[4] * b10 - a[5] * b08 + a[7] * b06) * d; o[9] = (a[1] * b08 - a[0] * b10 - a[3] * b06) * d; o[10] = (a[12] * b04 - a[13] * b02 + a[15] * b00) * d; o[11] = (a[9] * b02 - a[8] * b04 - a[11] * b00) * d;
  o[12] = (a[5] * b07 - a[4] * b09 - a[6] * b06) * d; o[13] = (a[0] * b09 - a[1] * b07 + a[2] * b06) * d; o[14] = (a[13] * b01 - a[12] * b03 - a[14] * b00) * d; o[15] = (a[8] * b03 - a[9] * b01 + a[10] * b00) * d;
  return o;
}
const apply = (m, x, y, z, w = 1) => [m[0] * x + m[4] * y + m[8] * z + m[12] * w, m[1] * x + m[5] * y + m[9] * z + m[13] * w, m[2] * x + m[6] * y + m[10] * z + m[14] * w];
// a rotation as given: a quaternion [x, y, z, w], or Euler angles [x, y, z] in radians applied x, then y, then z (three.js's 'XYZ')
function quatOf(r) {
  if (!r) return [0, 0, 0, 1];
  if (r.length === 4) { const l = Math.hypot(...r) || 1; return r.map(v => v / l); }
  const [x, y, z] = r, c1 = Math.cos(x / 2), c2 = Math.cos(y / 2), c3 = Math.cos(z / 2), s1 = Math.sin(x / 2), s2 = Math.sin(y / 2), s3 = Math.sin(z / 2);
  return [s1 * c2 * c3 + c1 * s2 * s3, c1 * s2 * c3 - s1 * c2 * s3, c1 * c2 * s3 + s1 * s2 * c3, c1 * c2 * c3 - s1 * s2 * s3];
}

// ------------------------------------------------------------------ the file
// A glTF document under construction: buffer views and accessors packed into one binary chunk.
/** WebGPU's limit on vertex buffers a render pipeline may bind (maxVertexBuffers' default and the common limit). */
export const MAX_VERTEX_BUFFERS = 8;

// What it holds is counted on mem, the node's account, before it is made: each buffer view's copy in the file's chunks, an
// interleaved view's own array, and the chunks joined and the file they make (a caller with none counts them on its own).
export class GltfWriter {
  constructor(mem = nodeMemory(undefined, 'export')) {
    this.mem = mem;
    this.json = { asset: { version: '2.0', generator: 'Daedala' }, scene: 0, scenes: [{ nodes: [] }], nodes: [], meshes: [], accessors: [], bufferViews: [], buffers: [] };
    this.chunks = []; this.off = 0; this.materialIndex = new Map();
  }
  view(arr, target, what = 'a buffer view') {
    this.mem.reserve(Math.ceil(arr.byteLength / 4) + 1, `${what}'s copy in the file's chunks`);
    const b = pad4(Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength));
    this.json.bufferViews.push({ buffer: 0, byteOffset: this.off, byteLength: arr.byteLength, ...(target ? { target } : {}) });
    this.chunks.push(b); this.off += b.length;
    return this.json.bufferViews.length - 1;
  }
  // arr: a typed array, size components per element; target 34962 (vertex data), 34963 (indices) or none
  accessor(arr, size, { target, minmax = false, normalized = false, what } = {}) {
    const n = arr.length / size, acc = { bufferView: this.view(arr, target, what), componentType: COMPONENT[arr.constructor.name], count: n, type: TYPE[size] };
    if (normalized) acc.normalized = true;
    if (minmax) {
      // (size: the accessor's components, at most 16)
      const mn = [], mx = []; for (let c = 0; c < size; c++) { mn.push(Infinity); mx.push(-Infinity); }
      for (let i = 0; i < n; i++) for (let c = 0; c < size; c++) { const v = arr[i * size + c]; if (v < mn[c]) mn[c] = v; if (v > mx[c]) mx[c] = v; }
      acc.min = n ? mn : mn.map(() => 0); acc.max = n ? mx : mx.map(() => 0);
    }
    this.json.accessors.push(acc);
    return this.json.accessors.length - 1;
  }
  // several float attributes of one vertex table in one buffer view, interleaved (byteStride): one vertex buffer for all
  interleaved(list) {
    const n = list[0].data.length / list[0].size, stride = list.reduce((a, x) => a + x.size, 0), out = this.mem.alloc(Float32Array, n * stride, 'an interleaved buffer view');
    this.mem.reserve(n * stride + 1, "an interleaved buffer view's copy in the file's chunks");
    let off = 0;
    for (const x of list) { for (let i = 0; i < n; i++) for (let c = 0; c < x.size; c++) out[i * stride + off + c] = x.data[i * x.size + c]; off += x.size; }
    const b = pad4(Buffer.from(out.buffer));
    this.json.bufferViews.push({ buffer: 0, byteOffset: this.off, byteLength: out.byteLength, byteStride: stride * 4, target: 34962 });
    this.chunks.push(b); this.off += b.length;
    const view = this.json.bufferViews.length - 1;
    off = 0;
    return list.map(x => { this.json.accessors.push({ bufferView: view, byteOffset: off * 4, componentType: 5126, count: n, type: TYPE[x.size] }); off += x.size; return this.json.accessors.length - 1; });
  }
  material(name, f = {}) {
    if (this.materialIndex.has(name)) return this.materialIndex.get(name);
    this.json.materials ??= [];
    const m = { name, pbrMetallicRoughness: { baseColorFactor: [...(f.color ?? [0.8, 0.8, 0.8]).slice(0, 3), f.opacity ?? 1], metallicFactor: f.metalness ?? 0, roughnessFactor: f.roughness ?? 0.8 } };
    if (f.doubleSided) m.doubleSided = true;
    if (f.emissive) m.emissiveFactor = f.emissive.slice(0, 3);
    if ((f.opacity ?? 1) < 1) m.alphaMode = 'BLEND';
    this.json.materials.push(m); this.materialIndex.set(name, this.json.materials.length - 1);
    return this.json.materials.length - 1;
  }
  // prims: [{ mode, attributes: { NAME: { data, size, normalized? } }, indices?, material?, targets?: [{ POSITION: data, NORMAL?: data }] }]
  mesh(name, prims, extras) {
    const shared = new Map();   // primitives that share a vertex table (one part, several materials) share its accessors
    const once = (data, make) => { if (!shared.has(data)) shared.set(data, make()); return shared.get(data); };
    const primitives = prims.map(p => {
      const attributes = {};
      // WebGPU binds at most 8 vertex buffers a pipeline (and three.js binds every attribute in every pass, shadows too):
      // past that, the custom float attributes go into one interleaved buffer view (one vertex buffer) of their own
      let entries = Object.entries(p.attributes);
      const custom = entries.filter(([k, a]) => k.startsWith('_') && a.data instanceof Float32Array && !a.normalized);
      const buffers = entries.length;
      this.maxBuffers = Math.max(this.maxBuffers ?? 0, buffers);
      if (custom.length >= 2 && (this.interleave === 'always' || (this.interleave !== 'never' && buffers > MAX_VERTEX_BUFFERS))) {
        const ids = once(custom[0][1].data, () => this.interleaved(custom.map(([, a]) => a)));
        custom.forEach(([k], j) => { attributes[k] = ids[j]; });
        entries = entries.filter(([k]) => !custom.some(([c]) => c === k));
        this.interleavedPrims = (this.interleavedPrims ?? 0) + 1;
      }
      this.writtenBuffers = Math.max(this.writtenBuffers ?? 0, entries.length + (attributes[custom[0]?.[0]] !== undefined ? 1 : 0));
      for (const [k, a] of entries) attributes[k] = once(a.data, () => this.accessor(a.data, a.size, { target: 34962, minmax: k === 'POSITION', normalized: a.normalized }));
      const prim = { attributes, mode: p.mode };
      if (p.indices) prim.indices = this.accessor(p.indices, 1, { target: 34963 });
      if (p.material !== undefined) prim.material = p.material;
      if (p.targets?.length) prim.targets = p.targets.map(t => Object.fromEntries(Object.entries(t).map(([k, d]) => [k, once(d, () => this.accessor(d, 3, { target: 34962, minmax: k === 'POSITION', what: `a morph target's ${k}` }))])));
      return prim;
    });
    const m = { name, primitives };
    if (prims[0]?.targets?.length) m.weights = prims[0].targets.map(() => 0);
    if (extras && Object.keys(extras).length) m.extras = extras;
    this.json.meshes.push(m);
    return this.json.meshes.length - 1;
  }
  node(def) { this.json.nodes.push(def); return this.json.nodes.length - 1; }
  skin(def) { (this.json.skins ??= []).push(def); return this.json.skins.length - 1; }
  bytes() {
    this.mem.reserve(Math.ceil(this.off / 4), "the file's chunks joined");
    const bin = Buffer.concat(this.chunks), json = { ...this.json, buffers: [{ byteLength: bin.length }] };
    for (const k of ['materials', 'skins']) if (json[k] && !json[k].length) delete json[k];
    const text = JSON.stringify(json);
    this.mem.reserve(2 * Math.ceil((Buffer.byteLength(text) + 3) / 4), "the file's JSON chunk (its bytes, and padded to four)");
    const js = pad4(Buffer.from(text), 0x20), head = Buffer.alloc(12), c0 = Buffer.alloc(8), c1 = Buffer.alloc(8);
    head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + js.length + 8 + bin.length, 8);
    c0.writeUInt32LE(js.length, 0); c0.writeUInt32LE(0x4e4f534a, 4); c1.writeUInt32LE(bin.length, 0); c1.writeUInt32LE(0x004e4942, 4);
    this.mem.reserve(Math.ceil((28 + js.length + bin.length) / 4), 'the file');
    return Buffer.concat([head, c0, js, c1, bin]);
  }
  // (file: a path its caller has confined: the real path opFile returned, its folder made where that check put it (each
  // missing folder in its real parent, never through a link come onto the path since) and checked again as it is written)
  write(file) { makeFolder(dirname(file), { what: "The export file's folder", code: 'bad_out' }); const out = this.bytes(); writeFileExclusive(fileIn(dirname(file), basename(file), { what: 'The export file', real: true }), out, { real: true }); return out.length; }
}

// one glTF file from a list of primitives, one node each: { mode (0 points, 1 lines, 4 triangles), attributes: { NAME: { data: Float32Array, size } }, indices?: Uint32Array, name }
export function writeGlb(file, prims, { interleave = 'auto', report = null, mem } = {}) {
  const w = new GltfWriter(mem); w.interleave = interleave;
  for (const p of prims) w.json.scenes[0].nodes.push(w.node({ name: p.name, mesh: w.mesh(p.name, [p]) }));
  const bytes = w.write(file);
  if (report) Object.assign(report, { vertexBuffers: w.writtenBuffers ?? 0, interleaved: w.interleavedPrims ?? 0 });
  return bytes;
}

// float point attributes as glTF attributes: P, N, uv, Cd by their standard names, the rest as _NAME (upper case); their
// copies made on mem (the node's account, or a part's own)
function attributesOf(g, pick, skip, mem) {
  const out = {};
  for (const a of g.points.map.values()) {
    if (a.type !== 'f32' && a.type !== 'i32') continue;
    if (skip.includes(a.name)) continue;
    const std = STD[a.name];
    if (!std && pick && !pick.includes(a.name)) continue;
    if (a.size > 4) continue;
    if (std === 'NORMAL' && a.size !== 3) continue;
    if (std === 'TEXCOORD_0' && a.size < 2) continue;
    let data = mem.alloc(Float32Array, a.data.length, `the ${a.name} attribute's copy`), size = a.size;
    data.set(a.data);
    if (std === 'TEXCOORD_0' && size > 2) { data = mem.alloc(Float32Array, g.pointCount * 2, 'the uvs'); for (let k = 0; k < g.pointCount * 2; k++) data[k] = a.data[Math.floor(k / 2) * size + (k % 2)]; size = 2; }
    if (std === 'NORMAL') for (let i = 0; i < g.pointCount; i++) { const l = Math.hypot(data[i * 3], data[i * 3 + 1], data[i * 3 + 2]) || 1; for (let c = 0; c < 3; c++) data[i * 3 + c] /= l; }
    out[std ?? `_${a.name.toUpperCase()}`] = { data, size };
  }
  return out;
}

// Corner attributes: bevel and remesh write their normals per corner (vertex N: sharp across an edge, smooth inside a
// rounded bevel), uv may be per corner, and glTF has only per-point (per-vertex in its sense) attributes. Every vertex
// attribute the file would carry (N, uv, Cd, and the custom ones the settings pick) becomes a point attribute here: a point
// whose corners all agree stays one point, a point whose corners disagree is split into one point per distinct value (a
// cube's corner under a chamfer: three normals, three points; inside a round bevel: one). A vertex attribute wins over a
// point attribute of the same name. Returns the geometry to write (the input itself when there is nothing per corner).
const STD = { P: 'POSITION', N: 'NORMAL', uv: 'TEXCOORD_0', Cd: 'COLOR_0' };
function cornerCarried(a, pick, skip) {
  if (a.type !== 'f32' && a.type !== 'i32') return false;
  if (a.name === 'P' || skip.includes(a.name) || a.size > 4) return false;
  const std = STD[a.name];
  if (!std && pick && !pick.includes(a.name)) return false;
  if (std === 'NORMAL' && a.size !== 3) return false;
  if (std === 'TEXCOORD_0' && a.size < 2) return false;
  return true;
}
export function splitCorners(g, pick = null, skip = [], tol = 1e-6, mem = nodeMemory(undefined, 'export')) {
  const attrs = [...g.verts.map.values()].filter(a => cornerCarried(a, pick, skip));
  if (!attrs.length || !g.vertCount) return { g, split: null };
  // (the corners' points and each point's first, on mem; the lists of the points made, at most a corner or a point each)
  const n = g.pointCount, nv = g.vertCount, vp = mem.alloc(Uint32Array, nv, "the corners' points"), from = [], rep = [], next = [], head = mem.alloc(Int32Array, n, "the points' first corners").fill(-1);
  mem.reserve(6 * (nv + n), 'the lists of the points made');
  const same = (v, w) => {
    for (const a of attrs) { const s = a.size, d = a.data; for (let c = 0; c < s; c++) if (Math.abs(d[v * s + c] - d[w * s + c]) > tol) return false; }
    return true;
  };
  for (let v = 0; v < nv; v++) {
    const p = g.vertPoint[v];
    let id = head[p];
    while (id >= 0 && !same(rep[id], v)) id = next[id];
    if (id < 0) { id = from.length; from.push(p); rep.push(v); next.push(head[p]); head[p] = id; }
    vp[v] = id;
  }
  for (let p = 0; p < n; p++) if (head[p] < 0) { from.push(p); rep.push(-1); next.push(-1); }   // loose points (empties) stay
  const out = g.clone();
  out.points = g.points.select(from);
  out.vertPoint = vp;
  for (const a of attrs) {
    const s = a.size, d = new (a.type === 'i32' ? Int32Array : Float32Array)(from.length * s);
    const pa = g.points.has(a.name) && g.points.get(a.name).size === s ? g.points.get(a.name).data : null;
    rep.forEach((v, id) => { for (let c = 0; c < s; c++) d[id * s + c] = v >= 0 ? a.data[v * s + c] : pa ? pa[from[id] * s + c] : 0; });
    out.points.delete(a.name); out.points.set(a.name, a.type, s, d); out.verts.delete(a.name);
  }
  return { g: out, split: { vertexAttributes: attrs.map(a => a.name), points: n, written: from.length } };
}

// A part's working arrays (its points, attributes, skin, morph targets and indices, and the lists and maps it makes them
// from): each part's are copied into the file's chunks and dropped before the next part's are made, so mem, the node's
// account, holds the most one part has made, counted as each is made (begin() a part)
function partArrays(mem) {
  let now = 0, most = 0;
  const take = (words, what) => { now += words; if (now > most) { mem.reserve(now - most, what); most = now; } };
  return {
    begin() { now = 0; },
    reserve: take,
    alloc(Type, n, what) { take(Math.ceil(n * Type.BYTES_PER_ELEMENT / 4), what); return new Type(n); },
  };
}

// the file as before parts existed: one node per kind of primitive, height fields as terrain meshes
function flatFile(ctx, g, s) {
  const prims = [], pick = s.attributes.length ? s.attributes : null, mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'export');
  // (what it works in on the node's account: the index lists, at most three entries a corner and one a point, plain arrays,
  // and their copies; the attributes' copies; the height fields' grids)
  mem.reserve(6 * g.vertCount + 2 * g.pointCount, "the triangles', segments' and loose points' lists");
  const u32 = (list, what) => { const o = mem.alloc(Uint32Array, list.length, what); o.set(list); return o; };
  const u32f = d => { const o = mem.alloc(Float32Array, d.length, "a height field's layer's copy"); o.set(d); return o; };
  const used = mem.alloc(Uint8Array, g.pointCount, 'the points used'), tris = [], segs = [];
  for (let p = 0; p < g.primCount; p++) {
    const a = g.primStart[p], b = g.primStart[p + 1];
    for (let k = a; k < b; k++) used[g.vertPoint[k]] = 1;
    if (g.primClosed[p] && b - a >= 3) for (let k = a + 1; k + 1 < b; k++) tris.push(g.vertPoint[a], g.vertPoint[k], g.vertPoint[k + 1]);
    else for (let k = a; k + 1 < b; k++) segs.push(g.vertPoint[k], g.vertPoint[k + 1]);
  }
  if (g.pointCount) {
    const attrs = attributesOf(g, pick, [], mem);
    if (tris.length) prims.push({ name: `${ctx.node}_mesh`, mode: 4, attributes: attrs, indices: u32(tris, 'the triangles') });
    if (segs.length) prims.push({ name: `${ctx.node}_curves`, mode: 1, attributes: attrs, indices: u32(segs, 'the segments') });
    const loose = []; for (let i = 0; i < g.pointCount; i++) if (!used[i]) loose.push(i);
    if (loose.length) prims.push({ name: `${ctx.node}_points`, mode: 0, attributes: attrs, indices: u32(loose, 'the loose points') });
  }
  // height fields: a grid of cell centres, two triangles a cell, every layer along as an attribute
  for (const [name, f] of g.fields) {
    if (f.kind !== 'height' || !f.layers.has('height')) continue;
    const [nx, nz] = f.dims, h = f.layer('height'), P = mem.alloc(Float32Array, nx * nz * 3, "a height field's points"), N = mem.alloc(Float32Array, nx * nz * 3, "a height field's normals"), idx = [];
    mem.reserve(12 * nx * nz, "a height field's triangles (a plain list, six entries a cell)");
    for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
      const i = z * nx + x, hx = (h[z * nx + Math.min(x + 1, nx - 1)] - h[z * nx + Math.max(x - 1, 0)]) / ((Math.min(x + 1, nx - 1) - Math.max(x - 1, 0)) * f.dx || 1), hz = (h[Math.min(z + 1, nz - 1) * nx + x] - h[Math.max(z - 1, 0) * nx + x]) / ((Math.min(z + 1, nz - 1) - Math.max(z - 1, 0)) * f.dx || 1), l = Math.hypot(hx, 1, hz);
      P.set([f.origin[0] + (x + 0.5) * f.dx, h[i], f.origin[2] + (z + 0.5) * f.dx], i * 3); N.set([-hx / l, 1 / l, -hz / l], i * 3);
      if (x + 1 < nx && z + 1 < nz) idx.push(i, i + nx, i + 1, i + 1, i + nx, i + nx + 1);
    }
    const attributes = { POSITION: { data: P, size: 3 }, NORMAL: { data: N, size: 3 } };
    for (const [ln, d] of f.layers) if (ln !== 'height' && (!pick || pick.includes(ln))) attributes[`_${ln.toUpperCase()}`] = { data: u32f(d), size: 1 };
    prims.push({ name: `${ctx.node}_${name}`, mode: 4, attributes, indices: u32(idx, "a height field's triangles") });
  }
  if (!prims.length) ctx.fail('nothing_to_export', 'The input has no points, polygons or height fields to write.');
  const report = {}, bytes = writeGlb(ctx.file, prims, { interleave: s.interleave, report, mem });
  return { bytes, summary: { primitives: prims.map(p => ({ name: p.name, mode: ['points', 'lines', '', '', 'triangles'][p.mode], count: p.indices ? p.indices.length / [1, 2, 1, 1, 3][p.mode] : 0, attributes: Object.keys(p.attributes) })), ...report } };
}

// what the settings and the detail say about the scene: nodes by name, the skeleton, material factors
function sceneOf(g, s) {
  const d = g.detail.gltf ?? {}, nodes = {};
  for (const src of [d.nodes ?? {}, s.nodes]) for (const [k, v] of Object.entries(src)) nodes[k] = { ...(nodes[k] ?? {}), ...v, extras: { ...(nodes[k]?.extras ?? {}), ...(v.extras ?? {}) } };
  return { nodes, skeleton: s.skin.skeleton ?? d.skeleton ?? null, materials: { ...(d.materials ?? {}), ...s.materials } };
}

// the scene file: a node per part (and per empty, bone, and every node the settings name), materials by name, skins, morphs
function partsFile(ctx, g, s) {
  const { nodes: defs, skeleton, materials: factors } = sceneOf(g, s);
  const fail = ctx.fail, mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'export');
  const partAttr = g.prims.has(s.parts) ? g.prims.get(s.parts) : null;
  if (!partAttr) fail('missing_attribute', `export parts: there is no prim attribute '${s.parts}'.`, { hint: `Prim attributes: ${g.prims.names().join(', ') || 'none'}. Give each polygon a part name (a str prim attribute).` });
  const partName = p => (partAttr.type === 'str' ? partAttr.data[p] : `${s.parts}_${partAttr.data[p]}`);
  let matAttr = null;
  if (s.material) {
    if (!g.prims.has(s.material)) fail('missing_attribute', `export material: there is no prim attribute '${s.material}'.`, { hint: `Prim attributes: ${g.prims.names().join(', ') || 'none'}.` });
    matAttr = g.prims.get(s.material);
  }
  const matName = p => (!matAttr ? null : matAttr.type === 'str' ? matAttr.data[p] || 'default' : `${s.material}_${matAttr.data[p]}`);

  // triangles (and polylines) by part, then by material (the lists, plain arrays, at most three entries a corner)
  mem.reserve(6 * g.vertCount, "the parts' triangles and segments");
  const byPart = new Map(), used = mem.alloc(Uint8Array, g.pointCount, 'the points used');
  const bucket = (part, mat) => { let pp = byPart.get(part); if (!pp) { pp = new Map(); byPart.set(part, pp); } let b = pp.get(mat); if (!b) { b = { tris: [], segs: [] }; pp.set(mat, b); } return b; };
  for (let p = 0; p < g.primCount; p++) {
    const a = g.primStart[p], b = g.primStart[p + 1], part = partName(p);
    if (!part) fail('bad_part', `Polygon ${p} has an empty ${s.parts}.`, { hint: 'Every polygon needs a part name.' });
    const bk = bucket(part, matName(p));
    for (let k = a; k < b; k++) used[g.vertPoint[k]] = 1;
    if (g.primClosed[p] && b - a >= 3) for (let k = a + 1; k + 1 < b; k++) bk.tris.push(g.vertPoint[a], g.vertPoint[k], g.vertPoint[k + 1]);
    else for (let k = a; k + 1 < b; k++) bk.segs.push(g.vertPoint[k], g.vertPoint[k + 1]);
  }
  // empties: loose points with a name
  const empties = [];
  if (s.empties) {
    if (!g.points.has(s.empties)) fail('missing_attribute', `export empties: there is no point attribute '${s.empties}'.`, { hint: 'Give the points that mark places a str point attribute with their names.' });
    const na = g.points.get(s.empties);
    if (na.type !== 'str') fail('attribute_type', `export empties: '${s.empties}' must be a str point attribute.`);
    const parentOf = g.points.has(s.parts) && g.points.get(s.parts).type === 'str' ? g.points.get(s.parts).data : null;
    for (let i = 0; i < g.pointCount; i++) if (!used[i] && na.data[i]) empties.push({ name: na.data[i], point: i, parent: parentOf?.[i] || null });
  }

  // every node: parts, empties, the ones the settings name; parents by name
  const all = new Map();   // name -> { def, kind }
  const want = name => { if (!all.has(name)) all.set(name, { def: defs[name] ?? {}, kind: 'node' }); return all.get(name); };
  for (const part of byPart.keys()) want(part).kind = 'part';
  for (const e of empties) { if (all.has(e.name) && all.get(e.name).kind === 'empty') fail('duplicate_node', `Two empties are both named '${e.name}'.`); const n = want(e.name); n.kind = 'empty'; n.empty = e; if (!n.def.parent && e.parent) n.def = { ...n.def, parent: e.parent }; }
  for (const k of Object.keys(defs)) want(k);
  for (const [name, n] of all) {
    const p = n.def.parent;
    if (p && !all.has(p)) fail('unknown_parent', `Node '${name}' has parent '${p}', which is not a part, an empty or a node of the file.`, { hint: `Nodes: ${[...all.keys()].join(', ')}.` });
  }
  // world matrices (parents first; cycles are errors)
  const world = new Map(), local = new Map();
  const worldOf = (name, seen = new Set()) => {
    if (world.has(name)) return world.get(name);
    if (seen.has(name)) fail('bad_hierarchy', `The parents of '${name}' go round in a circle.`);
    seen.add(name);
    const n = all.get(name), d = n.def;
    let L = d.matrix ? d.matrix.slice() : compose(d.translation, quatOf(d.rotation), typeof d.scale === 'number' ? [d.scale, d.scale, d.scale] : d.scale);
    const parentW = d.parent ? worldOf(d.parent, seen) : I4();
    if (n.kind === 'empty') {   // an empty sits where its point is (its own rotation and scale, if given, kept)
      const P = g.P, i = n.empty.point, at = apply(invert4(parentW), P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
      L = mul4(compose(at), d.rotation || d.scale ? compose([0, 0, 0], quatOf(d.rotation), typeof d.scale === 'number' ? [d.scale, d.scale, d.scale] : d.scale) : I4());
    }
    const W = mul4(parentW, L);
    world.set(name, W); local.set(name, L);
    return W;
  };
  for (const name of all.keys()) worldOf(name);

  // the skin: bones as nodes, joints and weights per point
  let bones = null, J = null, Wt = null;
  if (skeleton) {
    if (!Array.isArray(skeleton) || !skeleton.length) fail('bad_skeleton', 'The skeleton must be a list of bones: [{ name, parent?, head: [x, y, z], rotation? }].');
    const ja = s.skin.joints, wa = s.skin.weights;
    if (!g.points.has(ja) || !g.points.has(wa)) fail('missing_attribute', `export skin: the points need '${ja}' (bone numbers) and '${wa}' (weights), 4 each.`, { hint: 'Name them with skin: { joints, weights } if they are called something else.' });
    J = g.points.get(ja); Wt = g.points.get(wa);
    if (J.size !== 4 || Wt.size !== 4) fail('attribute_size', `export skin: '${ja}' and '${wa}' must have 4 components (four bones a point).`);
    const index = new Map(skeleton.map((b, k) => [b.name, k]));
    if (index.size !== skeleton.length) fail('bad_skeleton', 'Two bones share a name.');
    bones = skeleton.map((b, k) => {
      if (!b.name || !Array.isArray(b.head) || b.head.length !== 3) fail('bad_skeleton', `Bone ${k} needs a name and a head [x, y, z].`);
      if (b.parent && !index.has(b.parent)) fail('bad_skeleton', `Bone '${b.name}' has parent '${b.parent}', which is not a bone.`);
      if (all.has(b.name)) fail('duplicate_node', `Bone '${b.name}' has the name of a part or node.`);
      return { ...b, W: compose(b.head, quatOf(b.rotation)) };
    });
    for (let i = 0; i < g.pointCount; i++) {
      let sum = 0;
      for (let c = 0; c < 4; c++) { const j = J.data[i * 4 + c], w = Wt.data[i * 4 + c]; if (w < 0 || !Number.isFinite(w)) fail('bad_weights', `Point ${i} has weight ${w}.`); if (w > 0 && !(Number.isInteger(j) && j >= 0 && j < bones.length)) fail('bad_weights', `Point ${i} uses bone ${j}; the skeleton has ${bones.length}.`); sum += w; }
      if (used[i] && !(sum > 0)) fail('bad_weights', `Point ${i} has no weight on any bone.`, { hint: 'Every skinned point needs weights that add up to more than 0 (they are scaled to sum to 1).' });
    }
  }

  // morph targets: point attributes of offsets
  const morphs = Object.entries(s.morphs);
  for (const [t, a] of morphs) {
    if (!g.points.has(a)) fail('missing_attribute', `export morphs: target '${t}' reads point attribute '${a}', which does not exist.`);
    if (g.points.get(a).size !== 3) fail('attribute_size', `export morphs: '${a}' must be a vector (offsets x, y, z).`);
  }

  const w = new GltfWriter(mem), PA = partArrays(mem), nodeIndex = new Map(), summary = { nodes: [], materials: [], skins: 0, morphs: morphs.map(m => m[0]) };
  w.interleave = s.interleave;
  const pick = s.attributes.length ? s.attributes : null;
  const skip = [s.empties, ...(skeleton ? [s.skin.joints, s.skin.weights] : []), ...morphs.map(m => m[1])].filter(Boolean);
  const P = g.P, N = g.points.has('N') && g.points.get('N').size === 3 ? g.points.data('N') : null;

  // one mesh per part
  const meshOf = (name, mats, W) => {
    const Wi = invert4(W), Nm = [Wi[0], Wi[4], Wi[8], Wi[1], Wi[5], Wi[9], Wi[2], Wi[6], Wi[10]];   // the transpose of the inverse of the inverse: normals into local space
    const nrm = (x, y, z) => { const v = [Nm[0] * x + Nm[3] * y + Nm[6] * z, Nm[1] * x + Nm[4] * y + Nm[7] * z, Nm[2] * x + Nm[5] * y + Nm[8] * z], l = Math.hypot(...v) || 1; return v.map(q => q / l); };
    // the points this part uses, in one table shared by its primitives
    PA.begin();
    const ids = [], remap = new Map();
    for (const b of mats.values()) for (const list of [b.tris, b.segs]) for (const i of list) if (!remap.has(i)) { remap.set(i, ids.length); ids.push(i); }
    const n = ids.length, attrs = {};
    PA.reserve(10 * n, "a part's points' list and map");
    const Pl = PA.alloc(Float32Array, n * 3, "a part's points");
    ids.forEach((i, k) => Pl.set(apply(Wi, P[i * 3], P[i * 3 + 1], P[i * 3 + 2]), k * 3));
    attrs.POSITION = { data: Pl, size: 3 };
    for (const [k, a] of Object.entries(attributesOf(g, pick, ['P', ...skip], PA))) {
      if (k === 'POSITION') continue;
      const d = PA.alloc(Float32Array, n * a.size, `a part's ${k}`);
      ids.forEach((i, j) => { for (let c = 0; c < a.size; c++) d[j * a.size + c] = a.data[i * a.size + c]; });
      if (k === 'NORMAL') for (let j = 0; j < n; j++) d.set(nrm(d[j * 3], d[j * 3 + 1], d[j * 3 + 2]), j * 3);
      else if (k.startsWith('_') && d.every(v => v === 0)) continue;   // a custom attribute that is zero over the whole part stays out of it
      attrs[k] = { data: d, size: a.size };
    }
    let skinned = false;
    if (bones) {
      const j4 = PA.alloc(Uint16Array, n * 4, "a part's joints"), w4 = PA.alloc(Float32Array, n * 4, "a part's weights");
      ids.forEach((i, k) => {
        let sum = 0; for (let c = 0; c < 4; c++) sum += Wt.data[i * 4 + c];
        for (let c = 0; c < 4; c++) { const wv = Wt.data[i * 4 + c] / sum; w4[k * 4 + c] = wv; j4[k * 4 + c] = wv > 0 ? J.data[i * 4 + c] : 0; }
      });
      attrs.JOINTS_0 = { data: j4, size: 4 }; attrs.WEIGHTS_0 = { data: w4, size: 4 }; skinned = true;
    }
    // morph targets (offsets into local space; normals' change from the moved shape's own normals), each counted as it is
    // made with the part's arrays: its offsets, and with normals their change, 3 values a point each, held until the part is
    // written (the writer counts its copies); and once a part, the normals' working arrays, made and dropped target by target
    // (the two shapes' normals and the moved points, 9 values a point, and the list of its triangles)
    const withN = !!(attrs.NORMAL && s.morphNormals);
    if (morphs.length && withN) PA.reserve(9 * n + 2 * [...mats.values()].reduce((t, b) => t + b.tris.length, 0), `the morph normals' working arrays of part '${name}' (${n} points)`);
    const once = { alloc: (T, k) => new T(k) };   // (the working arrays' normals: counted once a part, above)
    const targets = morphs.length ? morphs.map(([tn, a]) => {
      const D = g.points.data(a), dl = PA.alloc(Float32Array, n * 3, `morph target '${tn}' of part '${name}'`);
      ids.forEach((i, k) => { const v = apply(Wi, D[i * 3], D[i * 3 + 1], D[i * 3 + 2], 0); dl.set(v, k * 3); });
      const t = { POSITION: dl };
      if (attrs.NORMAL && s.morphNormals) {
        const tri = []; for (const b of mats.values()) for (const i of b.tris) tri.push(remap.get(i));
        const n0 = angleNormals(Pl, tri, n, once), moved = Pl.map((v, q) => v + dl[q]), n1 = angleNormals(moved, tri, n, once), dn = PA.alloc(Float32Array, n * 3, `morph target '${tn}''s normals`);
        for (let q = 0; q < n * 3; q++) dn[q] = n1[q] - n0[q];
        t.NORMAL = dn;
      }
      return t;
    }) : null;
    const prims = [];
    for (const [mat, b] of mats) {
      const material = mat === null ? undefined : w.material(mat, factors[mat]);
      const local = (list, what) => { const o = PA.alloc(Uint32Array, list.length, what); for (let k = 0; k < list.length; k++) o[k] = remap.get(list[k]); return o; };
      if (b.tris.length) prims.push({ mode: 4, attributes: attrs, indices: local(b.tris, "a part's triangles"), material, targets });
      if (b.segs.length) prims.push({ mode: 1, attributes: attrs, indices: local(b.segs, "a part's segments"), material, targets });
    }
    const extras = targets ? { targetNames: morphs.map(m => m[0]) } : undefined;
    return { mesh: w.mesh(name, prims, extras), skinned, points: n, triangles: prims.filter(p => p.mode === 4).reduce((a, p) => a + p.indices.length / 3, 0), attributes: Object.keys(attrs) };
  };

  // write the nodes, parents first so children can be listed
  const order = [], placed = new Set();
  const visit = name => { if (placed.has(name)) return; const p = all.get(name).def.parent; if (p) visit(p); placed.add(name); order.push(name); };
  for (const name of all.keys()) visit(name);
  for (const name of order) {
    const n = all.get(name), L = local.get(name), def = { name };
    if (n.kind === 'empty' || (!n.def.matrix && L)) {
      const t = [L[12], L[13], L[14]];
      const sx = Math.hypot(L[0], L[1], L[2]), sy = Math.hypot(L[4], L[5], L[6]), sz = Math.hypot(L[8], L[9], L[10]);
      const q = n.kind === 'empty' && !n.def.rotation ? [0, 0, 0, 1] : quatOf(n.def.rotation);
      if (t.some(v => Math.abs(v) > 0)) def.translation = t;
      if (q[3] < 1 - 1e-12) def.rotation = q;
      if ([sx, sy, sz].some(v => Math.abs(v - 1) > 1e-9)) def.scale = [sx, sy, sz];
    } else if (n.def.matrix) def.matrix = n.def.matrix;
    if (n.def.extras && Object.keys(n.def.extras).length) def.extras = n.def.extras;
    let info = { name, kind: n.kind, parent: n.def.parent ?? null };
    if (n.kind === 'part') {
      const m = meshOf(name, byPart.get(name), world.get(name));
      def.mesh = m.mesh;
      if (m.skinned) {
        if (n.def.parent || def.translation || def.rotation || def.scale || def.matrix) fail('bad_skin', `The skinned part '${name}' must sit at the root with no transform of its own (its bones place it).`);
        def.skin = -1;   // filled in once the bones exist
      }
      info = { ...info, points: m.points, triangles: m.triangles, attributes: m.attributes, materials: [...byPart.get(name).keys()].filter(x => x !== null) };
    }
    const k = w.node(def); nodeIndex.set(name, k);
    if (n.def.parent) (w.json.nodes[nodeIndex.get(n.def.parent)].children ??= []).push(k); else w.json.scenes[0].nodes.push(k);
    summary.nodes.push(info);
  }
  if (bones) {
    const bi = bones.map(b => {
      const parentW = b.parent ? bones.find(q => q.name === b.parent).W : I4(), L = mul4(invert4(parentW), b.W), def = { name: b.name };
      const t = [L[12], L[13], L[14]]; if (t.some(v => v !== 0)) def.translation = t;
      if (b.rotation) { const q = relativeQuat(b.parent ? bones.find(x => x.name === b.parent).rotation : null, b.rotation); if (q[3] < 1 - 1e-12) def.rotation = q; }
      if (b.extras) def.extras = b.extras;
      return w.node(def);
    });
    bones.forEach((b, k) => { if (b.parent) (w.json.nodes[bi[bones.findIndex(q => q.name === b.parent)]].children ??= []).push(bi[k]); else w.json.scenes[0].nodes.push(bi[k]); });
    const ibm = mem.alloc(Float32Array, bones.length * 16, "the bones' inverse bind matrices"); bones.forEach((b, k) => ibm.set(invert4(b.W), k * 16));
    const roots = bones.map((b, k) => (b.parent ? -1 : bi[k])).filter(k => k >= 0);
    const skin = w.skin({ joints: bi, inverseBindMatrices: w.accessor(ibm, 16), ...(roots.length === 1 ? { skeleton: roots[0] } : {}) });
    for (const nd of w.json.nodes) if (nd.skin === -1) nd.skin = skin;
    summary.skins = 1; summary.bones = bones.map(b => b.name);
  }
  summary.materials = w.json.materials?.map(m => m.name) ?? [];
  summary.vertexBuffers = w.writtenBuffers ?? 0; summary.interleaved = w.interleavedPrims ?? 0;
  if (!byPart.size && !empties.length) fail('nothing_to_export', 'The input has no polygons or named points to write.');
  return { bytes: w.write(ctx.file), summary };
}

// the turn from a parent's rest rotation to its child's (both quaternions [x, y, z, w], or Euler [x, y, z])
function relativeQuat(parent, child) {
  const p = quatOf(parent), c = quatOf(child), pi = [-p[0], -p[1], -p[2], p[3]];
  return [pi[3] * c[0] + pi[0] * c[3] + pi[1] * c[2] - pi[2] * c[1], pi[3] * c[1] - pi[0] * c[2] + pi[1] * c[3] + pi[2] * c[0], pi[3] * c[2] + pi[0] * c[1] - pi[1] * c[0] + pi[2] * c[3], pi[3] * c[3] - pi[0] * c[0] - pi[1] * c[1] - pi[2] * c[2]];
}

// smooth vertex normals of a triangle list over n points, each face counted by its corner's angle (as Blender and most tools
// make them: area weighting leans toward the big triangles of fans and caps); made on mem
function angleNormals(P, tri, n, mem) {
  const N = mem.alloc(Float32Array, n * 3, 'the smooth normals');
  const corner = (o, a, b) => { const ux = P[a] - P[o], uy = P[a + 1] - P[o + 1], uz = P[a + 2] - P[o + 2], vx = P[b] - P[o], vy = P[b + 1] - P[o + 1], vz = P[b + 2] - P[o + 2];
    const l = Math.hypot(ux, uy, uz) * Math.hypot(vx, vy, vz); return l > 0 ? Math.acos(Math.min(1, Math.max(-1, (ux * vx + uy * vy + uz * vz) / l))) : 0; };
  for (let t = 0; t < tri.length; t += 3) {
    const a = tri[t] * 3, b = tri[t + 1] * 3, c = tri[t + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const l = Math.hypot(nx, ny, nz); if (!(l > 0)) continue; nx /= l; ny /= l; nz /= l;
    for (const [o, p, q] of [[a, b, c], [b, c, a], [c, a, b]]) { const w = corner(o, p, q); N[o] += nx * w; N[o + 1] += ny * w; N[o + 2] += nz * w; }
  }
  for (let i = 0; i < n; i++) { const l = Math.hypot(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]) || 1; N[i * 3] /= l; N[i * 3 + 1] /= l; N[i * 3 + 2] /= l; }
  return N;
}

const exportOp = {
  name: 'export', version: 4, category: 'export', sideEffect: true,
  summary: 'Write the input to a binary glTF file (.glb) for three.js, Blender and game engines: polygons as triangles (with normals, uvs, Cd colours; per-corner ones, such as a bevel\'s normals, split the points where the corners differ), curves as lines, loose points as points, height fields as terrain meshes; other attributes as glTF custom attributes. With parts: a scene of named nodes in a hierarchy (pivots, rest rotations, extras), materials by name, empties from named points, skins and morph targets. Passes the input through.',
  inputs: { min: 1, max: Infinity, doc: 'One geometry, or several written into the same file (merged: their parts, empties and detail.gltf together; the merged geometry passes through).' },
  settings: {
    file: { type: 'string', required: true, doc: "Where to write, relative to the scene file's folder, inside its project (links followed; through MCP, inside the server's root); must end in .glb." },
    attributes: { type: 'strings', default: [], doc: 'Extra point attributes to include besides P, N, uv and Cd (as _NAME). Empty: all float attributes.' },
    parts: { type: 'string', default: '', doc: "A prim attribute (str) naming each polygon's part: a mesh node per part, named so. Empty: one node per kind of primitive, as before. In parts mode a custom attribute that is zero over a whole part is left out of it." },
    material: { type: 'string', default: '', doc: 'A prim attribute (str) naming each polygon\'s material: a glTF material per name (no textures); a part with several becomes one mesh with a primitive per material.' },
    materials: { type: 'object', check: SH.shaped(SH.record(SH.obj({ color: SH.vec(3), roughness: SH.num(), metalness: SH.num(), opacity: SH.num(), emissive: SH.vec(3), doubleSided: SH.bool }), 4096)), default: {}, doc: 'Factors per material name: { granite: { color: [r, g, b] (linear), roughness, metalness, opacity, emissive: [r, g, b], doubleSided } }. Also read from detail.gltf.materials.' },
    nodes: { type: 'object', check: SH.shaped(SH.record(SH.obj({ parent: SH.str(256), translation: SH.vec(3), rotation: SH.either(SH.vec(4), SH.vec(3)), scale: SH.either(SH.num(), SH.vec(3)), matrix: SH.vec(16), extras: SH.plain({ max: 4096, lo: -1e300, hi: 1e300, word: 4096, depth: 8 }) }), 65536)), default: {}, doc: "Per node name (a part, an empty, or a node of its own with no mesh): { parent, translation: [x, y, z], rotation: quaternion [x, y, z, w] or Euler [x, y, z] radians (x then y then z), scale, extras: {...} }. Geometry is given where it stands in the file's own frame; a part's points are written in its node's frame, so a translation is a pivot and a rotation a rest pose. Also read from detail.gltf.nodes." },
    empties: { type: 'string', default: '', doc: 'A point attribute (str): loose points (in no polygon) with a name become empty nodes at their place. Their parent: nodes[name].parent, or the point\'s own str attribute named by parts.' },
    skin: { type: 'object', check: SH.shaped(SH.obj({ skeleton: SH.listOf(SH.obj({ name: SH.str(256), parent: SH.either(SH.str(256), SH.oneOf(null)), head: SH.vec(3), rotation: SH.either(SH.vec(4), SH.vec(3)) }), 1024), joints: SH.str(256), weights: SH.str(256) })), default: { joints: 'joints', weights: 'weights' }, doc: "{ skeleton: [{ name, parent?, head: [x, y, z], rotation? }], joints: 'joints', weights: 'weights' }: bones as nodes (rest placement = head and rotation; the inverse bind matrices are its inverse), four bone numbers and weights per point (scaled to sum to 1). The skeleton may come from detail.gltf.skeleton instead." },
    morphs: { type: 'object', check: SH.shaped(SH.record(SH.str(256), 256)), default: {}, doc: "Morph targets: { targetName: 'pointAttribute' }, each attribute holding offsets (x, y, z). Written in this order (target 0 first), named in mesh.extras.targetNames." },
    interleave: { type: 'enum', values: ['auto', 'always', 'never'], default: 'auto', doc: "Custom float attributes in one interleaved buffer view (one vertex buffer): 'auto' when a primitive would otherwise need more than WebGPU's 8 vertex buffers (three.js binds every attribute in every pass, shadows too), 'always', or 'never'. detail.export.vertexBuffers is the most any primitive needs as written." },
    morphNormals: { type: 'bool', default: true, doc: 'With morphs: also write how the normals change (from the moved shape\'s own smooth normals, weighted by corner angle).' },
  },
  reads: ['P', 'N?', 'uv?', 'Cd?', '(other point attributes)', '(vertex N, uv, Cd and others: points split where corners differ)', 'prim parts / material (str)', 'point empties (str)', 'detail.gltf', 'height fields'], writes: ['detail.export'],
  example: "g.export('props_glb', props, { file: 'out/props.glb', parts: 'part', material: 'mat', empties: 'name', nodes: { arm: { parent: 'scarer', translation: [0, 0.25, 0], rotation: [0.66, 0, 0] } } })",
  pitfalls: [
    "WebGPU allows 8 vertex buffers a pipeline: a primitive with more attributes than that gets its custom float attributes interleaved in one buffer view (three.js's GLTFLoader reads them as InterleavedBufferAttributes); interleave: 'never' keeps the old layout.",
    'Simulation frames are not written (only the geometry as it is): bake frames to packs for animation.',
    'glTF custom attribute names are upper case with a leading underscore: foam becomes _FOAM (three.js\'s GLTFLoader lower-cases them: _foam).',
    'Parts are placed where they stand: give a node a translation and rotation to make a pivot and rest pose, not to move the geometry.',
    'A skinned part must be a root node with no transform; every point it uses needs a weight above 0.',
    'Vertex attributes (bevel\'s and remesh\'s corner normals, a vertex uv) are written by splitting points where their corners differ, and win over a point attribute of the same name; detail.export.corners says how many points that made.',
    "three.js's GLTFLoader (0.187) reads an extras key named pivot as its own Object3D pivot and moves the node: name such notes otherwise (hinge, axis).",
  ],
  check(s, node) {
    const t = s.skin;
    if (t.skeleton !== undefined && !Array.isArray(t.skeleton)) fail('setting_type', `export skin.skeleton must be a list of bones (node '${node}').`, { node, op: 'export' });
    s.skin = { joints: 'joints', weights: 'weights', ...t };
  },
  cook(ctx, inputs, s) {
    if (!s.file.endsWith('.glb')) ctx.fail('setting_range', `export writes .glb files; got ${s.file}.`);
    // (inside the scene's project, links followed, and through MCP inside the server's root: the real path, written by rename)
    const { file } = opWriteFile(ctx, s.file, 'The export file');
    let g = inputs[0];
    if (inputs.length > 1) {
      g = mergeAll(inputs, ctx);
      // detail.gltf of every input, merged one level down (nodes by name, materials by name; the first skeleton)
      const gl = {}; for (const x of inputs) { const d = x.detail.gltf; if (!d) continue; for (const k of ['nodes', 'materials']) if (d[k]) gl[k] = { ...(gl[k] ?? {}), ...d[k] }; if (d.skeleton && !gl.skeleton) gl.skeleton = d.skeleton; }
      g.detail.gltf = gl;
    }
    // per-corner attributes (bevel's and remesh's vertex N, a vertex uv) split the points where the corners disagree
    const pick = s.attributes.length ? s.attributes : null;
    const skip = s.parts ? [s.empties, s.skin.joints, s.skin.weights, ...Object.values(s.morphs)].filter(Boolean) : [];
    const { g: gw, split } = splitCorners(g, pick, skip, 1e-6, ctx.alloc ? ctx : nodeMemory(ctx.limits, 'export'));
    const { bytes, summary } = (s.parts ? partsFile : flatFile)({ ...ctx, file }, gw, s);
    if (split) summary.corners = split;
    ctx.output?.(file);   // output provenance (.daedala/outputs.json)
    const out = g.clone();
    out.detail.export = { file: s.file, bytes, ...summary };
    return out;
  },
};

export default [exportOp];
