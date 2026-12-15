// load: bring a mesh in from a glTF file (.glb, or .gltf with its buffers beside it or embedded). Triangles of every mesh in
// the default scene, placed by their nodes' transforms; normals and the first uv set when the file has them; each mesh node
// a part (prim attribute part, its name in detail.load.parts); each triangle's material by name (prim attribute mat, the
// names in detail.load.materials) when the file gives materials; and the empty nodes (Blender's empties: named nodes with no
// mesh or camera, a pivot or a socket placed in the model) in detail.load.empties, each { name, position, quat, scale,
// extras } where the file puts it (daedala/pieces emptiesOf indexes them by name). With weld, a corner whose uv or normal
// differs from the welded point's keeps its own as a vertex attribute, so a seam welded shut still shades and maps as it
// was drawn. The cache key includes a hash of the file's bytes (and of the .gltf's external buffers), so an edited file is
// read again.
//
// The model is read only from inside the scene's project (and, through MCP, inside the server's root), links followed at
// every step of its path, its last included (project/outdir.js opFile): a link inside the project to a file inside it is
// read; one that leads out, an absolute path elsewhere or a .. that climbs out is refused, in the cache key and the cook
// alike, before a byte of it is read.
import { closeSync, readSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, isAbsolute, sep } from 'node:path';
import { Geometry } from '../geo/geometry.js';
import { DaedalaError } from '../errors.js';
import { confine, openPlainFile } from '../project/confine.js';
import { opFile } from '../project/outdir.js';
import { nodeMemory, plannedFits } from '../geo/limits.js';

const COMPONENTS = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const NORM = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 };
// the most numbers one accessor may hold (64 M): far beyond a mesh worth loading, and a bound on what a file can make us allocate
const MAX_VALUES = 1 << 26;
// the most a whole file may make: numbers read from accessors (all of them together), mesh nodes placed, node depth,
// triangles, primitives placed (empty ones too: a mesh of thousands of empty primitives under a node placed tens of
// thousands of times makes nothing but costs as much); and the numbers an accessor with no buffer view (all zeros, which no
// bytes of the file back) may stand for; and the bytes of the file and each buffer file it names, read as plain files. A
// small file can name the same mesh from many nodes, or a node from itself, or a huge accessor of zeros: bounded, so it
// fails with a message rather than taking the machine's memory. Every other accessor is bounded by the bytes behind it.
// The bytes are one budget for the whole model: the file, each buffer file it names (read once however many buffers
// name it) and its data: URIs, decoded, together; and a model names at most GLTF_LIMITS.buffers buffers.
// The empties' extras (Blender's custom properties) are kept as the file gives them, at most GLTF_LIMITS.extras characters of
// JSON for all of them together, and names (a node's, a material's) at most GLTF_LIMITS.name characters.
export const GLTF_LIMITS = Object.freeze({ values: 1 << 26, nodes: 1 << 16, depth: 256, customAttributes: 32, triangles: 1 << 24, zeros: 1 << 16, primitives: 1 << 18, bytes: 1 << 30, buffers: 256, extras: 1 << 20, name: 256 });
// What a model may still read, in bytes: one per model, shared by its file, its buffer files and its data: URIs.
const modelBudget = () => ({ left: GLTF_LIMITS.bytes });
const spend = (budget, n, what, fail) => {
  if (n > budget.left) fail('bad_file', `${what} would take the model past the ${GLTF_LIMITS.bytes} bytes a model and its buffers may be in all.`, { hint: 'A model this large is not one to load whole: export the part you need.' });
  budget.left -= n;
};
// A model file or one of its buffer files, at the real path its check returned (opFile, bufferFile: a scene may name a link
// to it, followed there once): that path opened as it is, never resolved again (no link at its last step), a plain file,
// still that file once open (real: no link swapped onto its path since the check), its size counted against the model's
// budget before a byte of it is read. Streamed into a hash (h) and/or kept (keep). Not there: 'file_not_found'. What it
// holds (the file kept, or a megabyte at a time) is counted on mem, the node's account, before it is made.
function readModelFile(p, what, budget, fail, { h = null, keep = true, mem = nodeMemory(undefined, 'load') } = {}) {
  let opened;
  try { opened = openPlainFile(p, { code: 'bad_file', what, real: true }); } catch (e) {
    if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR') fail('file_not_found', `No such file: ${p}`, { hint: 'Paths are relative to the scene file\'s folder.' });
    throw e;
  }
  const { fd, size } = opened;
  try {
    spend(budget, size, `${what} (${size} bytes)`, fail);
    mem.reserve(Math.ceil((keep ? size : Math.min(size, 1 << 20) || 1) / 4), `${what} (${size} bytes)`);
    const kept = keep ? Buffer.allocUnsafe(size) : null, buf = kept ?? Buffer.allocUnsafe(Math.min(size, 1 << 20) || 1);
    for (let at = 0, n; at < size; at += n) {
      n = readSync(fd, kept ?? buf, kept ? at : 0, kept ? size - at : Math.min(buf.length, size - at), at);
      if (!n) break;
      if (h) h.update((kept ?? buf).subarray(kept ? at : 0, (kept ? at : 0) + n));
    }
    return kept;
  } finally { closeSync(fd); }
}
// A model's buffers as its JSON names them, checked before any is read: an array of at most GLTF_LIMITS.buffers, each an
// object with no uri (the .glb's own chunk) or a string one.
function bufferList(json, path, fail) {
  const list = json.buffers ?? [];
  if (!Array.isArray(list)) fail('bad_file', `${path}: "buffers" is not a list.`);
  if (list.length > GLTF_LIMITS.buffers) fail('bad_file', `${path} names ${list.length} buffers: at most ${GLTF_LIMITS.buffers} are read.`, { hint: 'Export the model with its data in fewer buffers (a .glb has one).' });
  list.forEach((b, i) => { if (!b || typeof b !== 'object' || (b.uri !== undefined && typeof b.uri !== 'string')) fail('bad_file', `${path}: buffer ${i} is not { uri }.`); });
  return list;
}
// a data: URI's bytes, its decoded size counted first
const dataUri = (uri, i, budget, fail, mem) => { const b64 = uri.slice(uri.indexOf(',') + 1); spend(budget, Math.ceil(b64.length * 3 / 4), `Buffer ${i} (a data: URI)`, fail); mem.reserve(Math.ceil(b64.length * 3 / 16), `Buffer ${i} (a data: URI)`); return Buffer.from(b64, 'base64'); };
const INDEX_TYPES = new Set([5121, 5123, 5125]);

// the model's real path, checked: inside the scene's project and, through MCP, the server's root
const modelPath = (file, graph) => opFile({ graph }, file, 'The model file').file;

// An external buffer's file: a relative path that stays in the .gltf's folder once links are followed. A URI with a scheme
// (other than data:, read where it is), an absolute path or .. is refused: a model from elsewhere must not read other files.
function bufferFile(path, uri, i, fail) {
  let rel = null;
  try { rel = decodeURIComponent(uri); } catch { /* below */ }
  if (rel === null || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(rel) || isAbsolute(rel) || rel.includes('\0') || rel.split(/[\\/]/).includes('..')) {
    fail('bad_file', `Buffer ${i} of ${path} is '${String(uri).slice(0, 120)}': only data: URIs and files in the model's own folder are read.`, { hint: 'Export a .glb, or keep the .bin beside the .gltf.' });
  }
  // (where it really is, links followed: inside the model's folder, which is a real path already, and through MCP inside
  // the server's root; strictly inside, since a folder is not a buffer. Read by readModelFile at exactly that path.)
  const dir = dirname(path);
  try { return confine(dir, `${dir}${sep}${rel}`, { what: `Buffer ${i} of ${path}`, code: 'bad_file', strict: true }); } catch (e) {
    if (e?.code === 'outside_root') throw e;
    fail('bad_file', `Buffer ${i} of ${path} leads outside its folder: ${e.message}`, { hint: 'Keep the .bin beside the .gltf, not behind a link.' });
  }
}

// the file's JSON and binary buffers
function readGltf(path, fail, mem) {
  const budget = modelBudget(), bytes = readModelFile(path, 'The model file', budget, fail, { mem });
  let json, bin = null;
  if (bytes.length >= 12 && bytes.readUInt32LE(0) === 0x46546c67) {   // 'glTF': binary
    let off = 12;
    while (off + 8 <= bytes.length) {
      const len = bytes.readUInt32LE(off), type = bytes.readUInt32LE(off + 4), chunk = bytes.subarray(off + 8, off + 8 + len);
      if (type === 0x4e4f534a) json = JSON.parse(chunk.toString('utf8')); else if (type === 0x004e4942) bin = chunk;
      off += 8 + len;
    }
    if (!json) fail('bad_file', `${path} has no JSON chunk.`);
  } else {
    try { json = JSON.parse(bytes.toString('utf8')); } catch { fail('bad_file', `${path} is neither a .glb nor glTF JSON.`); }
  }
  for (const ext of json.extensionsRequired ?? []) fail('unsupported_file', `${path} needs the glTF extension ${ext}, which load does not read.`, { hint: 'Export without mesh compression (Draco, meshopt).' });
  // each buffer file read once, by where it really is, however many buffers name it
  const files = new Map();
  const buffers = bufferList(json, path, fail).map((b, i) => {
    if (b.uri === undefined) { if (!bin) fail('bad_file', `Buffer ${i} has no data.`); return bin; }
    if (b.uri.startsWith('data:')) return dataUri(b.uri, i, budget, fail, mem);
    const real = bufferFile(path, b.uri, i, fail);
    if (!files.has(real)) files.set(real, readModelFile(real, `Buffer ${i} of the model`, budget, fail, { mem }));
    return files.get(real);
  });
  return { json, buffers };
}

// One accessor's numbers, checked against the bytes behind it before anything is allocated: { data, w }. index: the
// accessor is a primitive's indices (unsigned integers, read as a Uint32Array); otherwise numbers (a Float64Array). mem:
// the node's account the numbers are counted on.
function accessor(gl, buffers, k, fail, { index = false, mem = nodeMemory(undefined, 'load') } = {}) {
  const a = gl.json.accessors?.[k];
  if (!a || typeof a !== 'object') fail('bad_file', `Accessor ${k} is missing.`);
  if (a.sparse) fail('unsupported_file', 'Sparse accessors are not read.');
  const C = COMPONENTS[a.componentType], w = WIDTH[a.type];
  if (!C || !w) fail('bad_file', `Accessor ${k} has component type ${a.componentType} / ${a.type}.`);
  if (index && (w !== 1 || !INDEX_TYPES.has(a.componentType))) fail('bad_file', `Accessor ${k} holds indices, so it must be SCALAR unsigned bytes, shorts or ints, not ${a.type} of component type ${a.componentType}.`);
  if (!Number.isSafeInteger(a.count) || a.count < 0 || a.count * w > MAX_VALUES) fail('bad_file', `Accessor ${k} has ${a.count} elements (at most ${MAX_VALUES / w}).`);
  const Out = index ? Uint32Array : Float64Array;
  // no buffer view: all zeros, as the spec says, which nothing in the file backs: a small, explicit cap
  if (a.bufferView === undefined) {
    if (a.count * w > GLTF_LIMITS.zeros) fail('bad_file', `Accessor ${k} has no buffer view (all zeros) and ${a.count} elements: at most ${Math.floor(GLTF_LIMITS.zeros / w)} are read that way.`, { hint: 'Export the model with its data (a buffer view for every accessor).' });
    return { data: mem.alloc(Out, a.count * w, `accessor ${k}'s numbers`), w };
  }
  const v = gl.json.bufferViews?.[a.bufferView], buf = v ? buffers[v.buffer] : undefined;
  if (!v || !buf) fail('bad_file', `Accessor ${k} names buffer view ${a.bufferView}, which is missing.`);
  const nat = n => n === undefined || (Number.isSafeInteger(n) && n >= 0);
  if (!nat(v.byteOffset) || !nat(a.byteOffset) || !nat(v.byteStride) || !nat(v.byteLength)) fail('bad_file', `Accessor ${k} has a bad offset, stride or length.`);
  const base = (v.byteOffset ?? 0) + (a.byteOffset ?? 0), elem = C.BYTES_PER_ELEMENT * w, stride = v.byteStride || elem;
  // elements may not overlap (a stride shorter than an element would let a few bytes stand for any count)
  if (stride < elem || stride > 252 + elem) fail('bad_file', `Accessor ${k} has a stride of ${stride} bytes for elements of ${elem}.`);
  const end = Math.min(buf.byteLength, v.byteLength !== undefined ? (v.byteOffset ?? 0) + v.byteLength : Infinity);
  if (a.count && base + (a.count - 1) * stride + elem > end) fail('bad_file', `Accessor ${k} (${a.count} x ${a.type}) runs past the end of its buffer.`);
  const out = mem.alloc(Out, a.count * w, `accessor ${k}'s numbers`), dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const get = { 5120: 'getInt8', 5121: 'getUint8', 5122: 'getInt16', 5123: 'getUint16', 5125: 'getUint32', 5126: 'getFloat32' }[a.componentType];
  const scale = a.normalized && !index ? NORM[a.componentType] : 0;
  for (let i = 0; i < a.count; i++) for (let c = 0; c < w; c++) {
    let x = dv[get](base + i * stride + c * C.BYTES_PER_ELEMENT, true);
    if (scale) x = Math.max(x / scale, -1);
    out[i * w + c] = x;
  }
  return { data: out, w };
}

// typed chunks joined into one array of `length` (on mem, the node's account)
function join1(Ctor, chunks, length, mem) {
  const out = mem.alloc(Ctor, length, 'the chunks joined');
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

// 4x4 column-major helpers
const mul = (a, b) => { const o = new Array(16).fill(0); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o; };
const trs = n => {
  if (n.matrix) return n.matrix.slice();
  const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1], [sx, sy, sz] = n.scale ?? [1, 1, 1], [tx, ty, tz] = n.translation ?? [0, 0, 0];
  return [(1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0, tx, ty, tz, 1];
};
// a column-major 4x4 transform as { position, quat, scale } (a mirrored one: its x scale negative), uniformly scaled by s
function decompose(m, s) {
  const sx0 = Math.hypot(m[0], m[1], m[2]), sy = Math.hypot(m[4], m[5], m[6]), sz = Math.hypot(m[8], m[9], m[10]);
  const det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]);
  const sx = det < 0 ? -sx0 : sx0;
  const r00 = sx ? m[0] / sx : 1, r10 = sx ? m[1] / sx : 0, r20 = sx ? m[2] / sx : 0;
  const r01 = sy ? m[4] / sy : 0, r11 = sy ? m[5] / sy : 1, r21 = sy ? m[6] / sy : 0;
  const r02 = sz ? m[8] / sz : 0, r12 = sz ? m[9] / sz : 0, r22 = sz ? m[10] / sz : 1;
  const tr = r00 + r11 + r22;
  let x, y, z, w;
  if (tr > 0) { const k = 2 * Math.sqrt(tr + 1); w = 0.25 * k; x = (r21 - r12) / k; y = (r02 - r20) / k; z = (r10 - r01) / k; }
  else if (r00 > r11 && r00 > r22) { const k = 2 * Math.sqrt(1 + r00 - r11 - r22); w = (r21 - r12) / k; x = 0.25 * k; y = (r01 + r10) / k; z = (r02 + r20) / k; }
  else if (r11 > r22) { const k = 2 * Math.sqrt(1 + r11 - r00 - r22); w = (r02 - r20) / k; x = (r01 + r10) / k; y = 0.25 * k; z = (r12 + r21) / k; }
  else { const k = 2 * Math.sqrt(1 + r22 - r00 - r11); w = (r10 - r01) / k; x = (r02 + r20) / k; y = (r12 + r21) / k; z = 0.25 * k; }
  const l = Math.hypot(x, y, z, w) || 1, r6 = v => Math.round(v * 1e6) / 1e6;
  return { position: [m[12] * s, m[13] * s, m[14] * s].map(r6), quat: [x / l, y / l, z / l, w / l].map(r6), scale: [sx * s, sy * s, sz * s].map(r6) };
}

// the inverse transpose of the upper 3x3, for normals
const normalMatrix = m => {
  const a = [m[0], m[1], m[2]], b = [m[4], m[5], m[6]], c = [m[8], m[9], m[10]];
  const cr = (u, v) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const r0 = cr(b, c), r1 = cr(c, a), r2 = cr(a, b), det = a[0] * r0[0] + a[1] * r0[1] + a[2] * r0[2] || 1;
  return [r0.map(x => x / det), r1.map(x => x / det), r2.map(x => x / det)];   // n' = r0 * n.x + r1 * n.y + r2 * n.z
};

const load = {
  name: 'load', version: 1, category: 'make',
  summary: 'A mesh from a glTF file (.glb or .gltf): every mesh in its scene, placed by the node transforms, with normals and uvs if it has them, material names (prim attribute mat), empty nodes (detail.load.empties: a pivot or a socket by name) and custom attributes (_FOAM in the file: foam). Each mesh node is a part (prim attribute part; names in detail.load.parts).',
  inputs: { min: 0, max: 0 },
  settings: {
    file: { type: 'string', required: true, doc: "Path to the .glb or .gltf, relative to the scene file's folder, inside its project (links followed; through MCP, inside the server's root)." },
    scale: { type: 'number', default: 1, doc: 'Uniform scale applied after the file\'s own transforms (glTF is in metres).' },
    parts: { type: 'string', default: '', doc: 'Only mesh nodes whose name contains this text (case ignored; a name is its first 256 characters, as detail.load.parts keeps it); empty: all.' },
    weld: { type: 'bool', default: false, doc: "Merge points at the same position within each part (closes meshes the file splits at uv or normal seams). The point's uv and N come from one of the merged corners; where the corners' differ, each corner keeps its own as a vertex attribute (vert uv, vert N)." },
  },
  reads: [], writes: ['P', 'N?', 'uv? (f32x2)', 'vert uv? and N? (weld, where corners differ)', 'prim part (i32)', 'prim mat? (str)', 'detail.load (parts, skipped, materials?, empties?)'],
  example: "g.load('statue', { file: 'models/statue.glb', weld: true })",
  pitfalls: ['Compressed meshes (Draco, meshopt) are not read: export without compression.', 'Only triangles are read (points and lines in the file are skipped and counted in detail.load.skipped).'],
  // the bytes of the file (and its external buffers) are part of the cache key
  keyExtra(s, graph) {
    const h = createHash('sha256');
    // the bytes, streamed into the hash as plain files within the model's budget, each buffer file once (a file that is not
    // one, a path that leads out of the project or the MCP root, or a model past its limits, is refused when cooked: the
    // key just says so, and nothing of it is read)
    const budget = modelBudget(), fail = (code, m) => { throw new DaedalaError(code, m); };
    let path;
    try { path = modelPath(s.file, graph); } catch (e) { if (e instanceof DaedalaError) return `refused:${e.code}:${e.message}`; throw e; }
    try {
      const bytes = readModelFile(path, 'The model file', budget, fail, { h, keep: !path.endsWith('.glb') });
      if (bytes) {
        let json = null;
        try { json = JSON.parse(bytes.toString('utf8')); } catch { /* not JSON: reported when cooked */ }
        const seen = new Set();
        if (json && typeof json === 'object') bufferList(json, path, fail).forEach((b, i) => {
          if (typeof b.uri !== 'string' || b.uri.startsWith('data:')) return;
          const p = bufferFile(path, b.uri, i, fail);
          if (!seen.has(p)) { seen.add(p); readModelFile(p, `Buffer ${i} of the model`, budget, fail, { h, keep: false }); }
        });
      }
    } catch (e) { if (e instanceof DaedalaError) return e.code === 'file_not_found' ? 'missing' : `refused:${e.message}`; throw e; }
    return h.digest('hex');
  },
  cook(ctx, _inputs, s) {
    // (what it reads and works in on the node's account: the file and its buffers, the accessors' numbers, the placed
    // copies and the weld's)
    const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'load');
    const path = opFile(ctx, s.file, 'The model file').file, gl = readGltf(path, ctx.fail, mem), J = gl.json;
    // what the file makes, in typed chunks (one per mesh primitive placed), joined at the end: positions, normals and uvs
    // (as doubles, as they are computed), triangles (point indices), each triangle's part, and custom attributes (_NAME
    // in the file: name -> { size, chunks: [{ at (first point), data }] })
    const Pc = [], Nc = [], UVc = [], Tc = [], runs = [], parts = [], empties = [], materials = new Map(), custom = new Map();
    let points = 0, triangles = 0, hasN = true, hasUV = true, skipped = 0, extrasLeft = GLTF_LIMITS.extras;
    // the file's names, as the result keeps them: a string's first GLTF_LIMITS.name characters, else none
    const clipName = v => String(v).slice(0, GLTF_LIMITS.name);
    const nameOf = v => (typeof v === 'string' && v ? clipName(v) : null);
    // the characters of the strings the result keeps in its detail (the parts' names, the empties' names and extras, the
    // materials' names), counted as they are kept against the node's limits (GEO_LIMITS.chars, with the triangles' material
    // names): a small file whose nodes place one long-named mesh many times cannot make its detail large
    let detailChars = 0;
    const keepChars = (n, what) => { detailChars += n; plannedFits(ctx.limits, { chars: detailChars }, `load (node '${ctx.node}'): ${what}`); };
    // a material by its index: its name (or mat_<index> when it has none), once each
    const materialName = k => {
      if (!Number.isInteger(k) || !J.materials?.[k] || typeof J.materials[k] !== 'object') return '';
      if (!materials.has(k)) { const n = nameOf(J.materials[k].name) ?? `mat_${k}`; keepChars(n.length, "its materials' names"); materials.set(k, n); }
      return materials.get(k);
    };
    const want = s.parts.toLowerCase();
    // every accessor read counts against the file's budget (a node graph can read the same one many times over)
    let values = 0, visits = 0, prims = 0;
    const countOf = k => { const a0 = J.accessors?.[k]; return Number.isSafeInteger(a0?.count) && a0.count >= 0 ? a0.count : 0; };
    const read = (k, opts) => {
      const a0 = J.accessors?.[k], need = countOf(k) * (WIDTH[a0?.type] ?? 1);
      if ((values += need) > GLTF_LIMITS.values) ctx.fail('bad_file', `${path} makes more than ${GLTF_LIMITS.values} numbers from its accessors.`, { hint: 'A file whose nodes repeat a mesh this many times is not one to load whole: export the part you need.' });
      return accessor(gl, gl.buffers, k, ctx.fail, { ...opts, mem });
    };
    const onPath = new Set();
    const visit = (k, parent, depth = 0) => {
      const node = Number.isInteger(k) && k >= 0 ? J.nodes?.[k] : undefined;
      if (!node || typeof node !== 'object' || Array.isArray(node)) ctx.fail('bad_file', `${path} names node ${String(k).slice(0, 40)}, which is missing.`);
      if (onPath.has(k)) ctx.fail('bad_file', `${path}: node ${k} is its own ancestor (a cycle in the node tree).`);
      if (depth > GLTF_LIMITS.depth || ++visits > GLTF_LIMITS.nodes) ctx.fail('bad_file', `${path}: its node tree is deeper than ${GLTF_LIMITS.depth} or places more than ${GLTF_LIMITS.nodes} nodes.`);
      onPath.add(k);
      const M = mul(parent, trs(node));
      // an empty: a named node with no mesh, camera or light (a pivot, a socket), where the file places it
      if (node.mesh === undefined && node.camera === undefined && !node.extensions?.KHR_lights_punctual && typeof node.name === 'string' && node.name) {
        let extras;
        if (node.extras !== undefined && node.extras !== null) {
          const text = JSON.stringify(node.extras) ?? '';
          if ((extrasLeft -= text.length) < 0) ctx.fail('bad_file', `${path}: its empties' extras (custom properties) come to more than ${GLTF_LIMITS.extras} characters of JSON (GLTF_LIMITS.extras).`, { hint: 'Export without the large custom properties on the empties.' });
          keepChars(text.length, "its empties' extras");
          extras = JSON.parse(text);
        }
        const name = clipName(node.name);
        keepChars(name.length, "its empties' names");
        empties.push({ name, ...decompose(M, s.scale), ...(extras !== undefined ? { extras } : {}) });
      }
      // (the parts filter reads the name as the result keeps it, clipped: never the whole of a long name, once a visit)
      if (node.mesh !== undefined && (!want || (nameOf(node.name) ?? '').toLowerCase().includes(want))) {
        const mesh = Number.isInteger(node.mesh) && node.mesh >= 0 ? J.meshes?.[node.mesh] : undefined;
        if (!mesh || !Array.isArray(mesh.primitives)) ctx.fail('bad_file', `${path}: node ${k} names mesh ${String(node.mesh).slice(0, 40)}, which is missing.`);
        const id = parts.length, Nm = normalMatrix(M), start = points;
        let count = 0;
        for (const pr of mesh.primitives) {
          // every primitive placed counts, before anything else is done with it (an empty or skipped one too)
          if (++prims > GLTF_LIMITS.primitives) ctx.fail('bad_file', `${path} places more than ${GLTF_LIMITS.primitives} mesh primitives.`, { hint: 'A file whose nodes repeat a mesh this many times is not one to load whole: export the part you need.' });
          if ((pr?.mode ?? 4) !== 4) { skipped++; continue; }
          if (!pr.attributes || typeof pr.attributes !== 'object') ctx.fail('bad_file', `Mesh '${mesh.name ?? node.mesh}' has a primitive with no attributes.`);
          if (pr.extensions && Object.keys(pr.extensions).some(e => /draco|meshopt/i.test(e))) ctx.fail('unsupported_file', `Mesh '${mesh.name ?? node.mesh}' is compressed (${Object.keys(pr.extensions).join(', ')}).`, { hint: 'Export without mesh compression.' });
          // what this file makes in all, per point (position, normal, uv and every custom attribute), within the budget:
          // checked from the accessors' counts before any of them is read
          const base = points, n0 = countOf(pr.attributes.POSITION);
          const customs = Object.keys(pr.attributes).filter(an => an.startsWith('_')), fresh = customs.filter(an => !custom.has(an.slice(1).toLowerCase())).length;
          const perPoint = 8 + [...custom.values()].reduce((a, c) => a + c.size, 0) + fresh * 16;
          if (custom.size + fresh > GLTF_LIMITS.customAttributes) ctx.fail('bad_file', `${path} has more than ${GLTF_LIMITS.customAttributes} custom attributes.`);
          if ((base + n0) * perPoint > GLTF_LIMITS.values) ctx.fail('bad_file', `${path} makes more than ${GLTF_LIMITS.values} numbers for its points (${base + n0} points, ${perPoint} numbers each).`, { hint: 'A file whose nodes repeat a mesh this many times is not one to load whole: export the part you need.' });
          // and its triangles, from the indices' count (or the points'), before they are read
          const nt = Math.floor((pr.indices !== undefined ? countOf(pr.indices) : n0) / 3);
          if (triangles + nt > GLTF_LIMITS.triangles) ctx.fail('bad_file', `${path} makes more than ${GLTF_LIMITS.triangles} triangles.`, { hint: 'A mesh this large is not one to load whole: export the part you need, or decimate it.' });
          const pos = read(pr.attributes.POSITION), n = pos.data.length / 3;
          if (pos.w !== 3) ctx.fail('bad_file', `Mesh '${mesh.name ?? node.mesh}': POSITION is ${pos.w} numbers a point, not 3.`);
          if (n === 0) continue;   // no points: nothing to place (and nothing kept for it)
          const nrmA = pr.attributes.NORMAL !== undefined ? read(pr.attributes.NORMAL) : null, uvA = pr.attributes.TEXCOORD_0 !== undefined ? read(pr.attributes.TEXCOORD_0) : null;
          if ((nrmA && (nrmA.w !== 3 || nrmA.data.length !== n * 3)) || (uvA && (uvA.w !== 2 || uvA.data.length !== n * 2))) ctx.fail('bad_file', `Mesh '${mesh.name ?? node.mesh}': its NORMAL or TEXCOORD_0 does not match its points.`);
          const nrm = nrmA?.data ?? null, uv = uvA?.data ?? null;
          if (!nrm) hasN = false; if (!uv) hasUV = false;
          for (const [an, ak] of Object.entries(pr.attributes)) {
            if (!an.startsWith('_')) continue;
            const acc = read(ak), name = an.slice(1).toLowerCase();
            if (acc.data.length !== n * acc.w) ctx.fail('bad_file', `Custom attribute ${an} has ${acc.data.length / acc.w} values for ${n} points.`);
            let c = custom.get(name); if (!c) { c = { size: acc.w, chunks: [] }; custom.set(name, c); }
            if (c.size !== acc.w) ctx.fail('bad_file', `Custom attribute ${an} has ${acc.w} components in one mesh and ${c.size} in another.`);
            c.chunks.push({ at: base, data: acc.data });
          }
          const P = mem.alloc(Float64Array, n * 3, "a primitive's places"), N = mem.alloc(Float64Array, n * 3, "a primitive's normals"), UV = mem.alloc(Float64Array, n * 2, "a primitive's uvs");
          for (let i = 0; i < n; i++) {
            const x = pos.data[i * 3], y = pos.data[i * 3 + 1], z = pos.data[i * 3 + 2];
            P[i * 3] = (M[0] * x + M[4] * y + M[8] * z + M[12]) * s.scale; P[i * 3 + 1] = (M[1] * x + M[5] * y + M[9] * z + M[13]) * s.scale; P[i * 3 + 2] = (M[2] * x + M[6] * y + M[10] * z + M[14]) * s.scale;
            if (nrm) { const a = nrm[i * 3], b = nrm[i * 3 + 1], c = nrm[i * 3 + 2], v = [0, 1, 2].map(q => Nm[0][q] * a + Nm[1][q] * b + Nm[2][q] * c), l = Math.hypot(...v) || 1; N[i * 3] = v[0] / l; N[i * 3 + 1] = v[1] / l; N[i * 3 + 2] = v[2] / l; }
            if (uv) { UV[i * 2] = uv[i * 2]; UV[i * 2 + 1] = uv[i * 2 + 1]; }
          }
          Pc.push(P); Nc.push(N); UVc.push(UV); points += n;
          const idx = pr.indices !== undefined ? read(pr.indices, { index: true }).data : null, ni = idx ? idx.length : n, m = Math.floor(ni / 3);
          if (idx) for (let q = 0; q < m * 3; q++) if (idx[q] >= n) ctx.fail('bad_file', `Mesh '${mesh.name ?? node.mesh}': index ${q} is ${idx[q]}, but the primitive has ${n} points.`);
          const flip = (M[0] * (M[5] * M[10] - M[6] * M[9]) - M[4] * (M[1] * M[10] - M[2] * M[9]) + M[8] * (M[1] * M[6] - M[2] * M[5])) < 0;   // a mirrored node turns its triangles inside out
          const T = mem.alloc(Uint32Array, m * 3, "a primitive's triangles");
          for (let t = 0; t < m; t++) {
            const a = idx ? idx[t * 3] : t * 3, b = idx ? idx[t * 3 + 1] : t * 3 + 1, c = idx ? idx[t * 3 + 2] : t * 3 + 2;
            T[t * 3] = base + a; T[t * 3 + 1] = base + (flip ? c : b); T[t * 3 + 2] = base + (flip ? b : c);
          }
          Tc.push(T); runs.push([id, m, materialName(pr.material)]); triangles += m; count += m;
        }
        // (its name the node's, else the mesh's, clipped; else mesh <n>: counted with the detail's other strings)
        const partName = nameOf(node.name) ?? nameOf(mesh.name) ?? `mesh ${node.mesh}`;
        keepChars(partName.length, "its parts' names");
        parts.push({ name: partName, triangles: count, points: points - start });
      }
      for (const c of node.children ?? []) visit(c, M, depth + 1);
      onPath.delete(k);
    };
    const scene = J.scenes?.[J.scene ?? 0];
    const roots = scene ? scene.nodes : (J.nodes ?? []).map((_, i) => i).filter(i => !(J.nodes ?? []).some(n => (n.children ?? []).includes(i)));
    const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    for (const r of roots ?? []) visit(r, I);
    if (!triangles) ctx.fail('empty_file', `${path} has no triangles${want ? ` in mesh nodes named like '${s.parts}'` : ''}.`, { hint: want ? `Parts in the file: ${(Array.isArray(J.nodes) ? J.nodes : []).filter(n => n?.mesh !== undefined).slice(0, 20).map(n => nameOf(n.name) ?? '(no name)').join(', ')}` : undefined });

    const P = join1(Float64Array, Pc, points * 3, mem), N = join1(Float64Array, Nc, points * 3, mem), UV = join1(Float64Array, UVc, points * 2, mem);
    const tris = join1(Uint32Array, Tc, triangles * 3, mem), part = mem.alloc(Int32Array, triangles, "the triangles' parts");
    // each triangle's material by name, when the file gives any (its characters in all held to the node's limits first)
    const named = runs.some(r => r[2]);
    if (named) plannedFits(ctx.limits, { chars: detailChars + runs.reduce((t, [, m, name]) => t + m * name.length, 0) }, `load (node '${ctx.node}'): its triangles' material names`);
    const mat = named ? mem.alloc(Array, triangles, "the triangles' material names") : null;
    { let at = 0; for (const [id, m, name] of runs) { part.fill(id, at, at + m); if (mat) mat.fill(name, at, at + m); at += m; } }
    // weld: one point per position within a part
    let Pf = new Float32Array(P), Nf = new Float32Array(N), UVf = new Float32Array(UV), T = tris, Tpart = part, Tmat = mat, keep = null, cornerUV = null, cornerN = null;
    if (s.weld) {
      const ptPart = mem.alloc(Int32Array, points, "the points' parts").fill(-1);
      for (let k = 0; k < triangles; k++) for (let j = 0; j < 3; j++) ptPart[tris[k * 3 + j]] = part[k];
      const map = new Map(), remap = mem.alloc(Int32Array, points, "the points' welded numbers"), kept = [];
      for (let i = 0; i < points; i++) {
        const key = `${ptPart[i]}|${Math.round(P[i * 3] * 1e5)}|${Math.round(P[i * 3 + 1] * 1e5)}|${Math.round(P[i * 3 + 2] * 1e5)}`;
        let j = map.get(key); if (j === undefined) { j = kept.length; map.set(key, j); kept.push(i); } remap[i] = j;
      }
      keep = kept;
      const pick = (src, w) => { const o = mem.alloc(Float32Array, keep.length * w, 'the welded points'); keep.forEach((i, j) => { for (let c = 0; c < w; c++) o[j * w + c] = src[i * w + c]; }); return o; };
      Pf = pick(P, 3); Nf = pick(N, 3); UVf = pick(UV, 2);
      const T2 = mem.alloc(Uint32Array, triangles * 3, 'the welded triangles'), part2 = mem.alloc(Int32Array, triangles, "the welded triangles' parts");
      const mat2 = mat ? mem.alloc(Array, triangles, "the welded triangles' material names") : null;
      // (every corner's own uv and normal, kept where a corner's differs from its welded point's)
      const vUV = hasUV ? mem.alloc(Float32Array, triangles * 6, "the corners' uvs") : null, vN = hasN ? mem.alloc(Float32Array, triangles * 9, "the corners' normals") : null;
      let kt = 0, uvDiff = false, nDiff = false;
      for (let k = 0; k < triangles; k++) {
        const u0 = remap[tris[k * 3]], u1 = remap[tris[k * 3 + 1]], u2 = remap[tris[k * 3 + 2]];
        if (!(u0 !== u1 && u1 !== u2 && u0 !== u2)) continue;
        T2[kt * 3] = u0; T2[kt * 3 + 1] = u1; T2[kt * 3 + 2] = u2; part2[kt] = part[k];
        if (mat2) mat2[kt] = mat[k];
        for (let j = 0; j < 3; j++) {
          const o = tris[k * 3 + j], w = remap[o], c = kt * 3 + j;
          if (vUV) { vUV[c * 2] = UV[o * 2]; vUV[c * 2 + 1] = UV[o * 2 + 1]; if (Math.abs(vUV[c * 2] - UVf[w * 2]) > 1e-5 || Math.abs(vUV[c * 2 + 1] - UVf[w * 2 + 1]) > 1e-5) uvDiff = true; }
          if (vN) { for (let q = 0; q < 3; q++) { vN[c * 3 + q] = N[o * 3 + q]; if (Math.abs(vN[c * 3 + q] - Nf[w * 3 + q]) > 1e-4) nDiff = true; } }
        }
        kt++;
      }
      T = T2.slice(0, kt * 3); Tpart = part2.slice(0, kt); Tmat = mat2 ? mat2.slice(0, kt) : null;
      if (uvDiff) cornerUV = vUV.slice(0, kt * 6);
      if (nDiff) cornerN = vN.slice(0, kt * 9);
    }
    const g = Geometry.fromPositions(Pf);
    // custom attributes (_NAME in the file: name here), zeros where a mesh did not have them; welded as positions are
    for (const [name, c] of custom) {
      let d = new Float32Array(points * c.size);
      for (const ch of c.chunks) d.set(ch.data, ch.at * c.size);
      if (s.weld) { const w = mem.alloc(Float32Array, keep.length * c.size, `the welded ${name}`); keep.forEach((i, j) => { for (let q = 0; q < c.size; q++) w[j * c.size + q] = d[i * c.size + q]; }); d = w; }
      g.points.set(name, 'f32', c.size, d);
    }
    if (hasN) g.points.set('N', 'f32', 3, Nf);
    if (hasUV) g.points.set('uv', 'f32', 2, UVf);
    const nt = Tpart.length, start = new Uint32Array(nt + 1);
    for (let i = 0; i <= nt; i++) start[i] = i * 3;
    g.setTopology(start, T, new Uint8Array(nt).fill(1));
    if (cornerUV) g.verts.set('uv', 'f32', 2, cornerUV);
    if (cornerN) g.verts.set('N', 'f32', 3, cornerN);
    g.prims.add('part', 'i32', 1).data.set(Tpart);
    if (Tmat) g.prims.set('mat', 'str', 1, Tmat);
    g.detail.load = { file: s.file, parts, skipped, ...(materials.size ? { materials: [...new Set(materials.values())] } : {}), ...(empties.length ? { empties } : {}) };
    return g;
  },
};

export default [load];
