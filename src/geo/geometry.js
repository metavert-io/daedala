// Geometry: points, vertices and primitives, each a table of named attributes stored as typed arrays, plus detail values
// (one per geometry), dense fields (heightfields and volumes) and optional simulation frames.
//
// Topology is a polygon soup: primitive i owns vertices primStart[i] .. primStart[i+1]-1, vertex v refers to point
// vertPoint[v], and primClosed[i] says whether the primitive is a closed polygon (1) or an open polyline (0).
// Attribute types are strict: 'f32', 'i32', 'u32' or 'str', with a fixed number of components. Writing the wrong type or
// size is an error, never a silent conversion.
import { DaedalaError, fail, suggest } from '../errors.js';
import { GEO_CEILING } from './limits.js';

export const TYPES = { f32: Float32Array, i32: Int32Array, u32: Uint32Array, str: Array };
const typeOfArray = a => (a instanceof Float32Array ? 'f32' : a instanceof Int32Array ? 'i32' : a instanceof Uint32Array ? 'u32' : Array.isArray(a) ? 'str' : null);

function alloc(type, n, fill) {
  const C = TYPES[type];
  if (!C) fail('bad_attribute_type', `Unknown attribute type '${type}'.`, { hint: "Use 'f32', 'i32', 'u32' or 'str'." });
  if (type === 'str') return new Array(n).fill(fill ?? '');
  const a = new C(n);
  if (fill) a.fill(fill);
  return a;
}

export class AttribTable {
  constructor(cls, count = 0) { this.cls = cls; this.count = count; this.map = new Map(); }
  names() { return [...this.map.keys()]; }
  has(name) { return this.map.has(name); }

  // get(name) or get(name, { type, size }): the attribute, checked against what the caller expects.
  get(name, expect) {
    const a = this.map.get(name);
    if (!a) {
      const names = this.names(), close = suggest(name, names);
      fail('missing_attribute', `There is no ${this.cls} attribute '${name}'.`, {
        hint: names.length ? `${this.cls} attributes here: ${names.join(', ')}.${close.length ? ` Did you mean ${close.join(' or ')}?` : ''}` : `This geometry has no ${this.cls} attributes.`,
      });
    }
    if (expect) {
      if (expect.type && expect.type !== a.type) fail('attribute_type', `${this.cls} attribute '${name}' is ${a.type}, not ${expect.type}.`, { hint: 'Convert it explicitly with a wrangle that declares the new type.' });
      if (expect.size && expect.size !== a.size) fail('attribute_size', `${this.cls} attribute '${name}' has ${a.size} components, not ${expect.size}.`);
    }
    return a;
  }
  data(name, expect) { return this.get(name, expect).data; }

  // add: creates the attribute (filled with `fill`), or returns the existing one if it already has this type and size.
  add(name, type = 'f32', size = 1, fill = 0) {
    checkName(name);
    const old = this.map.get(name);
    if (old) {
      if (old.type !== type || old.size !== size) fail('attribute_conflict', `${this.cls} attribute '${name}' already exists as ${old.type}[${old.size}]; cannot re-create it as ${type}[${size}].`, { hint: 'Delete it first, or use another name.' });
      return old;
    }
    if (!Number.isInteger(size) || size < 1 || size > 16) fail('attribute_size', `Attribute '${name}' size must be 1..16, got ${size}.`);
    const a = { name, type, size, data: alloc(type, this.count * size, fill) };
    this.map.set(name, a);
    return a;
  }

  // set: installs data you built yourself. The array type must match `type` and its length must be count * size.
  set(name, type, size, data) {
    checkName(name);
    const t = typeOfArray(data);
    if (t !== type) fail('attribute_type', `Data for ${this.cls} attribute '${name}' is ${data?.constructor?.name}, but the type is ${type}.`, { hint: `Pass a ${TYPES[type]?.name ?? type}.` });
    if (data.length !== this.count * size) fail('attribute_length', `Data for ${this.cls} attribute '${name}' has ${data.length} values; ${this.count} ${this.cls}s x ${size} = ${this.count * size} expected.`);
    const old = this.map.get(name);
    if (old && (old.type !== type || old.size !== size)) fail('attribute_conflict', `${this.cls} attribute '${name}' exists as ${old.type}[${old.size}]; cannot replace it with ${type}[${size}].`, { hint: 'Delete it first, or use another name.' });
    const a = { name, type, size, data };
    this.map.set(name, a);
    return a;
  }
  delete(name) { this.map.delete(name); }

  // resize keeps existing values and fills new elements with zeros (or empty strings).
  resize(n) {
    for (const a of this.map.values()) {
      if (a.type === 'str') { a.data.length = n * a.size; a.data.fill('', this.count * a.size); continue; }
      const b = alloc(a.type, n * a.size);
      b.set(a.data.subarray(0, Math.min(a.data.length, n * a.size)));
      a.data = b;
    }
    this.count = n;
  }

  // keep: a new table with only the elements whose index is listed (in that order).
  select(indices) {
    const t = new AttribTable(this.cls, indices.length);
    for (const a of this.map.values()) {
      const d = alloc(a.type, indices.length * a.size), s = a.size;
      for (let i = 0; i < indices.length; i++) for (let c = 0; c < s; c++) d[i * s + c] = a.data[indices[i] * s + c];
      t.map.set(a.name, { name: a.name, type: a.type, size: s, data: d });
    }
    return t;
  }

  clone() {
    const t = new AttribTable(this.cls, this.count);
    for (const a of this.map.values()) t.map.set(a.name, { name: a.name, type: a.type, size: a.size, data: a.data.slice() });
    return t;
  }
}

function checkName(name) {
  if (typeof name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) fail('bad_attribute_name', `Attribute name ${JSON.stringify(name)} is not valid.`, { hint: 'Use letters, digits and underscores, starting with a letter or underscore.' });
}

// A dense grid of samples. kind 'height': a 2D heightfield in the XZ plane, dims [nx, nz], sample (ix, iz) at
// x = origin[0] + (ix + 0.5) * dx, z = origin[2] + (iz + 0.5) * dx, index iz * nx + ix; the layer 'height' holds world y.
// kind 'volume': dims [nx, ny, nz], index (iz * ny + iy) * nx + ix, sample centres likewise.
// kind 'atlas': a 2D texture with no place in the world, dims [nx, ny], index iy * nx + ix; points address it through
// their own uv attribute (e.g. weather's wuv2). dx is the texel size in metres where that means something.
export class Field {
  constructor({ kind = 'height', dims, origin = [0, 0, 0], dx = 1 }) {
    if (!['height', 'volume', 'atlas'].includes(kind)) fail('bad_field', `Field kind must be 'height', 'volume' or 'atlas', got ${kind}.`);
    const want = kind === 'volume' ? 3 : 2;
    if (!Array.isArray(dims) || dims.length !== want || !dims.every(n => Number.isInteger(n) && n > 0)) fail('bad_field', `A ${kind} field needs ${want} positive integer dims, got ${JSON.stringify(dims)}.`);
    this.kind = kind; this.dims = dims.slice(); this.origin = origin.slice(); this.dx = dx;
    this.layers = new Map();
  }
  get count() { return this.dims.reduce((a, b) => a * b, 1); }
  layer(name) {
    const l = this.layers.get(name);
    if (!l) fail('missing_layer', `This field has no layer '${name}'.`, { hint: `Layers: ${[...this.layers.keys()].join(', ') || 'none'}.` });
    return l;
  }
  addLayer(name, fill = 0) {
    checkName(name);
    let l = this.layers.get(name);
    if (!l) { l = new Float32Array(this.count); if (fill) l.fill(fill); this.layers.set(name, l); }
    return l;
  }
  setLayer(name, data) {
    checkName(name);
    if (!(data instanceof Float32Array) || data.length !== this.count) fail('bad_field', `Layer '${name}' must be a Float32Array of ${this.count} samples.`);
    this.layers.set(name, data);
  }
  clone() {
    const f = new Field({ kind: this.kind, dims: this.dims, origin: this.origin, dx: this.dx });
    for (const [k, v] of this.layers) f.layers.set(k, v.slice());
    return f;
  }
}

export class Geometry {
  constructor() {
    this.points = new AttribTable('point');
    this.verts = new AttribTable('vertex');
    this.prims = new AttribTable('prim');
    this.detail = {};
    this.primStart = new Uint32Array([0]);
    this.vertPoint = new Uint32Array(0);
    this.primClosed = new Uint8Array(0);
    this.fields = new Map();
    this.frames = null;   // { fps, times: Float32Array, attribs: Map(name -> { size, data: Float32Array(frames * points * size) }) }
  }
  get pointCount() { return this.points.count; }
  get primCount() { return this.primClosed.length; }
  get vertCount() { return this.vertPoint.length; }
  get P() { return this.points.data('P', { type: 'f32', size: 3 }); }

  static fromPositions(P) {
    if (!(P instanceof Float32Array) || P.length % 3) fail('bad_geometry', 'Positions must be a Float32Array of x, y, z triples.');
    const g = new Geometry();
    g.points.count = P.length / 3;
    g.points.set('P', 'f32', 3, P);
    return g;
  }

  // Replace the topology. start has primCount + 1 entries; vertPoint has start[last] entries.
  setTopology(start, vertPoint, closed) {
    if (!(start instanceof Uint32Array) || !(vertPoint instanceof Uint32Array) || !(closed instanceof Uint8Array)) fail('bad_geometry', 'Topology arrays must be Uint32Array, Uint32Array, Uint8Array.');
    if (start.length !== closed.length + 1 || start[0] !== 0 || start[start.length - 1] !== vertPoint.length) fail('bad_geometry', 'Topology arrays do not agree in length.');
    this.primStart = start; this.vertPoint = vertPoint; this.primClosed = closed;
    this.prims = new AttribTable('prim', closed.length);
    this.verts = new AttribTable('vertex', vertPoint.length);
    return this;
  }

  // Build topology from a list of point-index lists.
  setPolys(polys, closed = true) {
    let nv = 0;
    for (const p of polys) nv += p.length;
    const start = new Uint32Array(polys.length + 1), vp = new Uint32Array(nv), cl = new Uint8Array(polys.length);
    let v = 0;
    polys.forEach((p, i) => { start[i] = v; for (const q of p) vp[v++] = q; cl[i] = (Array.isArray(closed) ? closed[i] : closed) ? 1 : 0; });
    start[polys.length] = v;
    return this.setTopology(start, vp, cl);
  }

  clone() {
    const g = new Geometry();
    g.points = this.points.clone(); g.verts = this.verts.clone(); g.prims = this.prims.clone();
    g.detail = structuredClone(this.detail);
    g.primStart = this.primStart.slice(); g.vertPoint = this.vertPoint.slice(); g.primClosed = this.primClosed.slice();
    for (const [k, f] of this.fields) g.fields.set(k, f.clone());
    if (this.frames) g.frames = { fps: this.frames.fps, times: this.frames.times.slice(), attribs: new Map([...this.frames.attribs].map(([k, a]) => [k, { size: a.size, data: a.data.slice() }])) };
    return g;
  }

  // Throws bad_geometry if the tables and the topology disagree. Run on every op's output.
  validate() {
    const bad = m => { throw new DaedalaError('bad_geometry', m, { hint: 'An op produced inconsistent geometry; this is a bug in that op.' }); };
    if (this.verts.count !== this.vertPoint.length) bad(`vertex table has ${this.verts.count} rows for ${this.vertPoint.length} vertices`);
    if (this.prims.count !== this.primClosed.length) bad(`prim table has ${this.prims.count} rows for ${this.primClosed.length} prims`);
    if (this.primStart.length !== this.primClosed.length + 1) bad('primStart length');
    const n = this.points.count;
    for (let i = 0; i < this.vertPoint.length; i++) if (this.vertPoint[i] >= n) bad(`vertex ${i} refers to point ${this.vertPoint[i]} of ${n}`);
    for (const t of [this.points, this.verts, this.prims]) for (const a of t.map.values()) if (a.data.length !== t.count * a.size) bad(`${t.cls} attribute ${a.name} has ${a.data.length} values for ${t.count} x ${a.size}`);
    if (n > 0 && !this.points.has('P')) bad('points without P');
  }
}

// ---------------------------------------------------------------- binary form (cache files)
// 'DGEO1\n', u32 header length, JSON header, then 8-byte-aligned blobs listed in the header.
const MAGIC = Buffer.from('DGEO1\n');
// What a cache file may be: its bytes in all, and its JSON header's (which holds the detail and the str attributes): its
// bytes, the objects and arrays in it and how deeply they nest, counted in its text before it is parsed (a parse makes
// many times the text's size of memory from small objects). A reader checks them, and the header against the file's size,
// before it reads the body (graph/cook.js readCacheFile); a cook does not write a result past them to the disk cache (it
// is kept in memory for the process only).
export const DGEO_LIMITS = Object.freeze({ bytes: 2 ** 30, header: 2 ** 25, containers: 2 ** 20, depth: 256 });
// (no prototype: a header's ctor 'constructor' or 'toString' names nothing)
const CTORS = Object.freeze(Object.assign(Object.create(null), { Float32Array, Int32Array, Uint32Array, Uint8Array }));

export function encode(g) {
  const blobs = [];
  let off = 0;
  const put = arr => {
    const b = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength), pad = (8 - (off % 8)) % 8;
    if (pad) { blobs.push(Buffer.alloc(pad)); off += pad; }
    const ref = { ctor: arr.constructor.name, offset: off, length: arr.length };
    blobs.push(b); off += b.byteLength;
    return ref;
  };
  const table = t => ({ count: t.count, attribs: [...t.map.values()].map(a => ({ name: a.name, type: a.type, size: a.size, ...(a.type === 'str' ? { values: a.data } : { blob: put(a.data) }) })) });
  const header = {
    points: table(g.points), verts: table(g.verts), prims: table(g.prims), detail: g.detail,
    primStart: put(g.primStart), vertPoint: put(g.vertPoint), primClosed: put(g.primClosed),
    fields: [...g.fields].map(([name, f]) => ({ name, kind: f.kind, dims: f.dims, origin: f.origin, dx: f.dx, layers: [...f.layers].map(([ln, d]) => ({ name: ln, blob: put(d) })) })),
    frames: g.frames ? { fps: g.frames.fps, times: put(g.frames.times), attribs: [...g.frames.attribs].map(([name, a]) => ({ name, size: a.size, blob: put(a.data) })) } : null,
  };
  const hj = Buffer.from(JSON.stringify(header)), len = Buffer.alloc(4);
  len.writeUInt32LE(hj.length);
  const head = Buffer.concat([MAGIC, len, hj]), pad = (8 - (head.length % 8)) % 8;
  return Buffer.concat([head, Buffer.alloc(pad), ...blobs]);
}

// A cache file back into a Geometry. Cache files are read from projects, so every part is checked before anything is
// allocated: the header within the file, each blob's type, offset and length within the payload (and all of them together
// no more than the payload holds: in a file encode wrote they never overlap), the tables and topology consistent. Anything
// else is bad_cache_file (a cook then cooks the node again).
const badDgeo = why => fail('bad_cache_file', `Not a readable Daedala geometry file: ${why}.`, { hint: 'Delete it (daedala cache --prune); the node cooks again.' });
const isObj = o => o !== null && typeof o === 'object' && !Array.isArray(o);
// A cache file's header length from its first 10 bytes, checked against the file's size and DGEO_LIMITS.header.
export function dgeoHeaderLength(head, size) {
  if (!head || head.length < 10 || size < 10 || !head.subarray(0, 6).equals(MAGIC)) fail('bad_cache_file', 'Not a Daedala geometry file.');
  const hl = head.readUInt32LE(6);
  if (hl > DGEO_LIMITS.header) badDgeo(`its header is ${hl} bytes, more than the ${DGEO_LIMITS.header} a header may be (DGEO_LIMITS.header)`);
  if (10 + hl > size) badDgeo('its header runs past the end');
  return hl;
}
// A cache file's header (its JSON text) parsed and checked against a file of `size` bytes before its body is read: every
// blob it lists is an array type it may be, at an offset and of a length inside the payload, and all of them together no
// more than the payload holds. Returns { header, base (where the payload starts) }. decode checks the rest.
// The objects and arrays a header's JSON text holds, and how deeply they nest, counted in the text (strings skipped)
// before it is parsed: past DGEO_LIMITS.containers or DGEO_LIMITS.depth it is bad_cache_file.
export function dgeoHeaderScan(text) {
  let containers = 0, depth = 0, inStr = false;
  for (let i = 0, n = text.length; i < n; i++) {
    const c = text[i];
    if (inStr) { if (c === 0x5c) i++; else if (c === 0x22) inStr = false; continue; }
    if (c === 0x22) inStr = true;
    else if (c === 0x7b || c === 0x5b) {
      if (++containers > DGEO_LIMITS.containers) badDgeo(`its header holds more than ${DGEO_LIMITS.containers} objects and arrays (DGEO_LIMITS.containers)`);
      if (++depth > DGEO_LIMITS.depth) badDgeo(`its header nests deeper than ${DGEO_LIMITS.depth} (DGEO_LIMITS.depth)`);
    } else if (c === 0x7d || c === 0x5d) depth--;
  }
}
// The array type each blob must be: an attribute's by its type, the topology's and a field's and the frames' fixed.
const BLOB_CTOR = Object.freeze({ f32: 'Float32Array', i32: 'Int32Array', u32: 'Uint32Array' });
export function dgeoHeader(text, size) {
  const hl = text.length;
  if (hl > DGEO_LIMITS.header) badDgeo(`its header is ${hl} bytes, more than the ${DGEO_LIMITS.header} a header may be (DGEO_LIMITS.header)`);
  dgeoHeaderScan(text);
  let header;
  try { header = JSON.parse(text.toString()); } catch { badDgeo('its header is not JSON'); }
  if (!isObj(header)) badDgeo('its header is not an object');
  const base = 10 + hl + ((8 - ((10 + hl) % 8)) % 8);
  let budget = Math.max(0, size - base);
  // each blob: the array type it must be (only), an offset and a length inside the payload, and (length) the number of
  // values it must hold
  const ref = (r, only, length) => {
    if (!isObj(r) || typeof r.ctor !== 'string' || !Object.hasOwn(CTORS, r.ctor) || (only && r.ctor !== only)) badDgeo(`a blob has the array type ${JSON.stringify(r?.ctor)}`);
    const C = CTORS[r.ctor];
    if (!Number.isSafeInteger(r.offset) || !Number.isSafeInteger(r.length) || r.offset < 0 || r.length < 0 || r.offset % C.BYTES_PER_ELEMENT) badDgeo('a blob has a bad offset or length');
    if (length !== undefined && r.length !== length) badDgeo('a blob holds a number of values its table does not');
    const n = r.length * C.BYTES_PER_ELEMENT;
    if (base + r.offset + n > size) badDgeo('a blob runs past the end of the file');
    if ((budget -= n) < 0) badDgeo('its blobs add up to more than the file holds');
  };
  // the topology first: a prim's start for every prim and one past the last, a point for every vertex
  ref(header.primStart, 'Uint32Array'); ref(header.vertPoint, 'Uint32Array'); ref(header.primClosed, 'Uint8Array');
  if (header.primStart.length !== header.primClosed.length + 1) badDgeo('its topology arrays do not agree');
  // the tables: a count, and attributes that hold count x size values each (a str attribute's own strings)
  const table = (cls, t, count) => {
    if (!isObj(t) || !Number.isSafeInteger(t.count) || t.count < 0 || !Array.isArray(t.attribs)) badDgeo(`its ${cls} table is malformed`);
    if (count !== undefined && t.count !== count) badDgeo(`its ${cls} table has ${t.count} rows for ${count}`);
    for (const a of t.attribs) {
      if (!isObj(a) || typeof a.name !== 'string' || !Object.hasOwn(TYPES, a.type) || !Number.isInteger(a.size) || a.size < 1 || a.size > 16) badDgeo(`a ${cls} attribute is malformed`);
      if (a.type === 'str') { if (!Array.isArray(a.values) || a.values.length !== t.count * a.size) badDgeo(`${cls} attribute ${a.name} has the wrong number of strings`); }
      else ref(a.blob, BLOB_CTOR[a.type], t.count * a.size);
    }
  };
  table('point', header.points); table('vertex', header.verts, header.vertPoint.length); table('prim', header.prims, header.primClosed.length);
  // fields: a kind, its dims (positive whole numbers, cells no more than GEO_CEILING.values), and layers of one float a cell
  if (header.fields !== undefined && !Array.isArray(header.fields)) badDgeo('its fields are malformed');
  for (const f of header.fields ?? []) {
    if (!isObj(f) || typeof f.name !== 'string' || !Array.isArray(f.layers) || !['height', 'volume', 'atlas'].includes(f.kind)) badDgeo('a field is malformed');
    const want = f.kind === 'volume' ? 3 : 2;
    if (!Array.isArray(f.dims) || f.dims.length !== want || !f.dims.every(n => Number.isSafeInteger(n) && n > 0)) badDgeo(`field ${f.name}'s dims are malformed`);
    const cells = f.dims.reduce((a, b) => a * b, 1);
    if (!(cells <= GEO_CEILING.values)) badDgeo(`field ${f.name} has ${cells} cells, more than the ${GEO_CEILING.values} any node may have (GEO_CEILING.values)`);
    for (const l of f.layers) { if (!isObj(l) || typeof l.name !== 'string') badDgeo('a field layer is malformed'); ref(l.blob, 'Float32Array', cells); }
  }
  // frames: a frame rate (a number, when there is one), times and attributes of floats
  if (header.frames !== undefined && header.frames !== null) {
    const fr = header.frames;
    if (!isObj(fr) || !Array.isArray(fr.attribs) || (fr.fps !== undefined && fr.fps !== null && !(typeof fr.fps === 'number' && Number.isFinite(fr.fps)))) badDgeo('its frames are malformed');
    ref(fr.times, 'Float32Array');
    for (const a of fr.attribs) { if (!isObj(a) || typeof a.name !== 'string' || !Number.isInteger(a.size) || a.size < 1 || a.size > 16) badDgeo('a frame attribute is malformed'); ref(a.blob, 'Float32Array'); }
  }
  return { header, base };
}
// What a cache file's header (dgeoHeader's) says the geometry holds, in the shape limits.js checkGeometry counts: its
// tables' counts and each attribute's number of values (a str attribute's own strings), its fields' layers and its frames'
// arrays by their lengths. Nothing is allocated for the body: a cook holds a cache file to its limits before reading it.
export function dgeoShape(h) {
  const list = x => (Array.isArray(x) ? x : []), len = r => ({ length: Number.isSafeInteger(r?.length) && r.length >= 0 ? r.length : 0 });
  const table = t => ({ count: Number.isSafeInteger(t?.count) ? t.count : 0, map: new Map(list(t?.attribs).map((a, i) => [i, { name: a?.name, type: a?.type, size: a?.size, data: a?.type === 'str' ? list(a.values) : len(a?.blob) }])) });
  const points = table(h.points), verts = table(h.verts), prims = table(h.prims);
  return {
    pointCount: points.count, primCount: len(h.primClosed).length, vertCount: len(h.vertPoint).length, points, verts, prims,
    fields: new Map(list(h.fields).map((f, i) => [i, { count: Array.isArray(f?.dims) ? f.dims.reduce((a, b) => a * b, 1) : 0, layers: new Map(list(f?.layers).map((l, k) => [k, len(l?.blob)])) }])),
    frames: h.frames ? { times: len(h.frames.times), attribs: new Map(list(h.frames.attribs).map((a, k) => [k, { size: a?.size, data: len(a?.blob) }])) } : null,
  };
}

export function decode(buf) {
  const bad = badDgeo;
  const hl = dgeoHeaderLength(buf, buf?.length ?? 0);
  const { header, base } = dgeoHeader(buf.subarray(10, 10 + hl), buf.length);
  let budget = Math.max(0, buf.length - base);
  const get = (r, only) => {
    if (!isObj(r) || typeof r.ctor !== 'string' || !Object.hasOwn(CTORS, r.ctor) || (only && !only.includes(r.ctor))) bad(`a blob has the array type ${JSON.stringify(r?.ctor)}`);
    const C = CTORS[r.ctor];
    if (!Number.isSafeInteger(r.offset) || !Number.isSafeInteger(r.length) || r.offset < 0 || r.length < 0 || r.offset % C.BYTES_PER_ELEMENT) bad('a blob has a bad offset or length');
    const n = r.length * C.BYTES_PER_ELEMENT, at = base + r.offset;
    if (at + n > buf.length) bad('a blob runs past the end of the file');
    if ((budget -= n) < 0) bad('its blobs add up to more than the file holds');
    const bytes = buf.subarray(at, at + n);
    return new C(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  };
  const table = (cls, h) => {
    if (!isObj(h) || !Number.isSafeInteger(h.count) || h.count < 0 || !Array.isArray(h.attribs)) bad(`its ${cls} table is malformed`);
    const t = new AttribTable(cls, h.count);
    for (const a of h.attribs) {
      if (!isObj(a) || typeof a.name !== 'string' || !Object.hasOwn(TYPES, a.type) || !Number.isInteger(a.size) || a.size < 1 || a.size > 16) bad(`a ${cls} attribute is malformed`);
      const data = a.type === 'str' ? a.values : get(a.blob);
      if (a.type === 'str' ? !(Array.isArray(data) && data.every(v => typeof v === 'string')) : typeOfArray(data) !== a.type) bad(`${cls} attribute ${a.name} is not ${a.type}`);
      t.map.set(a.name, { name: a.name, type: a.type, size: a.size, data });
    }
    return t;
  };
  const g = new Geometry();
  try {
    g.points = table('point', header.points); g.verts = table('vertex', header.verts); g.prims = table('prim', header.prims);
    g.detail = isObj(header.detail) ? header.detail : {};
    g.primStart = get(header.primStart, ['Uint32Array']); g.vertPoint = get(header.vertPoint, ['Uint32Array']); g.primClosed = get(header.primClosed, ['Uint8Array']);
    // every prim's vertices in order, the last ending at the last vertex (triangulate and the preview size their arrays by them)
    const S = g.primStart;
    if (S.length !== g.primClosed.length + 1 || S[0] !== 0 || S[S.length - 1] !== g.vertPoint.length) bad('its topology arrays do not agree');
    for (let i = 1; i < S.length; i++) if (S[i] < S[i - 1]) bad('its prims do not start in order');
    if (!Array.isArray(header.fields ?? [])) bad('its fields are malformed');
    for (const f of header.fields ?? []) {
      if (!isObj(f) || typeof f.name !== 'string' || !Array.isArray(f.layers)) bad('a field is malformed');
      const F = new Field(f);
      for (const l of f.layers) { const d = get(l?.blob); if (typeof l.name !== 'string' || d.length !== F.count) bad(`field ${f.name}'s layer has the wrong length`); F.layers.set(l.name, d); }
      g.fields.set(f.name, F);
    }
    if (header.frames) {
      const fr = header.frames;
      if (!isObj(fr) || !Array.isArray(fr.attribs)) bad('its frames are malformed');
      g.frames = { fps: fr.fps, times: get(fr.times), attribs: new Map(fr.attribs.map(a => { if (!isObj(a) || typeof a.name !== 'string' || !Number.isInteger(a.size) || a.size < 1) bad('a frame attribute is malformed'); return [a.name, { size: a.size, data: get(a.blob) }]; })) };
    }
    g.validate();
  } catch (e) {
    if (e instanceof DaedalaError && e.code === 'bad_cache_file') throw e;
    bad(String(e?.message ?? e));
  }
  return g;
}

// Triangles of every closed polygon (fan triangulation; fine for the convex polygons procedural ops make).
// Returns { tri: Uint32Array of vertex indices, prim: Uint32Array prim per triangle }.
export function triangulate(g) {
  let n = 0;
  for (let p = 0; p < g.primCount; p++) if (g.primClosed[p]) n += Math.max(0, g.primStart[p + 1] - g.primStart[p] - 2);
  const tri = new Uint32Array(n * 3), prim = new Uint32Array(n);
  let t = 0;
  for (let p = 0; p < g.primCount; p++) {
    if (!g.primClosed[p]) continue;
    const a = g.primStart[p], b = g.primStart[p + 1];
    for (let v = a + 1; v + 1 < b; v++) { tri[t * 3] = a; tri[t * 3 + 1] = v; tri[t * 3 + 2] = v + 1; prim[t++] = p; }
  }
  return { tri, prim };
}
