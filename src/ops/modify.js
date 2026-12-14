// Ops that change geometry: transform, noise, normal, merge, blast, wrangle.
import { Geometry, AttribTable, TYPES } from '../geo/geometry.js';
import { parse, compileElement } from '../expr.js';
import { fbm3, hash01 } from '../rand.js';
import { fail } from '../errors.js';
import { nodeMemory, plannedFits, plannedWork } from '../geo/limits.js';
import { codeHelpers, inputsFor, HELPER_NAMES } from './code.js';
import { plannedTerms } from './fields.js';

// ------------------------------------------------------------------ transform
function rotMatrix([rx, ry, rz]) {   // degrees, applied X then Y then Z
  const [a, b, c] = [rx, ry, rz].map(d => d * Math.PI / 180);
  const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cc = Math.cos(c), sc = Math.sin(c);
  // R = Rz * Ry * Rx
  return [cc * cb, cc * sb * sa - sc * ca, cc * sb * ca + sc * sa, sc * cb, sc * sb * sa + cc * ca, sc * sb * ca - cc * sa, -sb, cb * sa, cb * ca];
}
const transform = {
  name: 'transform', version: 2, category: 'modify',
  summary: 'Move, rotate and scale. Rotates the vector attributes N and v with the geometry.',
  inputs: { min: 1, max: 1 },
  settings: {
    translate: { type: 'vec3', default: [0, 0, 0] },
    rotate: { type: 'vec3', default: [0, 0, 0], doc: 'Degrees about X, then Y, then Z.' },
    scale: { type: 'scale', default: 1, doc: 'A number, or [x, y, z].' },
    pivot: { type: 'vec3', default: [0, 0, 0], doc: 'Rotation and scale happen about this point.' },
  },
  reads: ['P', 'N?', 'v?'], writes: ['P', 'N', 'v'],
  example: "g.transform('lifted', rock, { translate: [0, 0.5, 0], rotate: [0, 45, 0], scale: 2 })",
  cook(ctx, [src], s) {
    const g = src.clone(), R = rotMatrix(s.rotate), [sx, sy, sz] = s.scale, [px, py, pz] = s.pivot, [tx, ty, tz] = s.translate;
    if (g.pointCount) {
      const P = g.P;
      for (let i = 0; i < g.pointCount; i++) {
        const x = (P[i * 3] - px) * sx, y = (P[i * 3 + 1] - py) * sy, z = (P[i * 3 + 2] - pz) * sz;
        P[i * 3] = R[0] * x + R[1] * y + R[2] * z + px + tx; P[i * 3 + 1] = R[3] * x + R[4] * y + R[5] * z + py + ty; P[i * 3 + 2] = R[6] * x + R[7] * y + R[8] * z + pz + tz;
      }
    }
    // normals use the inverse-transpose of the scale; velocities scale like positions
    // point and per-corner (vertex) vectors alike: bevel and remesh write corner normals as vertex N
    for (const [name, inv, tab] of [['N', true, g.points], ['v', false, g.points], ['N', true, g.verts]]) {
      if (!tab.has(name)) continue;
      const a = tab.get(name);
      if (a.type !== 'f32' || a.size !== 3) continue;
      const V = a.data, k = inv ? [1 / sx, 1 / sy, 1 / sz] : [sx, sy, sz];
      for (let i = 0, n = V.length / 3; i < n; i++) {
        const x = V[i * 3] * k[0], y = V[i * 3 + 1] * k[1], z = V[i * 3 + 2] * k[2];
        let nx = R[0] * x + R[1] * y + R[2] * z, ny = R[3] * x + R[4] * y + R[5] * z, nz = R[6] * x + R[7] * y + R[8] * z;
        if (inv) { const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l; }
        V[i * 3] = nx; V[i * 3 + 1] = ny; V[i * 3 + 2] = nz;
      }
    }
    return g;
  },
};

// ------------------------------------------------------------------ noise
const noise = {
  name: 'noise', version: 1, category: 'modify',
  summary: 'Add fractal Perlin noise to a point attribute: displace P (along Y, along N, or in 3D) or add to a float attribute.',
  inputs: { min: 1, max: 1 },
  settings: {
    attrib: { type: 'string', default: 'P', doc: "Attribute to change: 'P', or any f32 point attribute (created if missing, when size is 1)." },
    direction: { type: 'enum', values: ['y', 'normal', 'xyz'], default: 'y', doc: "For P: 'y' moves points up and down, 'normal' along N (needs N), 'xyz' in all three axes." },
    amplitude: { type: 'number', default: 1 },
    frequency: { type: 'number', default: 1, min: 0, doc: 'Features per metre.' },
    offset: { type: 'vec3', default: [0, 0, 0], doc: 'Shifts the noise pattern.' },
    octaves: { type: 'int', default: 4, min: 1, max: 12 },
    roughness: { type: 'number', default: 0.5, min: 0, max: 1, doc: 'Amplitude kept from one octave to the next.' },
    seed: { type: 'int', default: 0 },
  },
  reads: ['P', 'N (direction normal)'], writes: ['P or attrib'],
  example: "g.noise('hills', ground, { amplitude: 1.5, frequency: 0.1, seed: 4 })",
  pitfalls: ["direction 'normal' needs point normals: add g.normal(...) first (or use a sphere, which has N)."],
  cook(ctx, [src], s) {
    const g = src.clone(), n = g.pointCount, P = g.P, f = s.frequency, o = s.offset;
    const at = (i, k) => fbm3((P[i * 3] + o[0]) * f + k * 31.7, (P[i * 3 + 1] + o[1]) * f, (P[i * 3 + 2] + o[2]) * f, { seed: s.seed, octaves: s.octaves, gain: s.roughness });
    if (s.attrib === 'P') {
      if (s.direction === 'normal') {
        const N = g.points.data('N', { type: 'f32', size: 3 }), d = (ctx.alloc ? ctx : nodeMemory(ctx.limits, 'noise')).alloc(Float32Array, n, 'the displacements');
        for (let i = 0; i < n; i++) d[i] = at(i, 0) * s.amplitude;
        for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) P[i * 3 + c] += N[i * 3 + c] * d[i];
      } else if (s.direction === 'y') {
        for (let i = 0; i < n; i++) P[i * 3 + 1] += at(i, 0) * s.amplitude;
      } else {
        const d = (ctx.alloc ? ctx : nodeMemory(ctx.limits, 'noise')).alloc(Float32Array, n * 3, 'the displacements');
        for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) d[i * 3 + c] = at(i, c) * s.amplitude;
        for (let i = 0; i < n * 3; i++) P[i] += d[i];
      }
    } else {
      const a = g.points.has(s.attrib) ? g.points.get(s.attrib, { type: 'f32' }) : g.points.add(s.attrib, 'f32', 1);
      for (let i = 0; i < n; i++) for (let c = 0; c < a.size; c++) a.data[i * a.size + c] += at(i, c) * s.amplitude;
    }
    return g;
  },
};

// ------------------------------------------------------------------ normal
// (mem: the node's account the normals are counted on; a caller with none counts them on one of its own)
export function pointNormals(g, mem = nodeMemory(undefined, 'normal')) {
  const n = g.pointCount, P = g.P, N = mem.alloc(Float32Array, n * 3, 'the point normals');
  for (let p = 0; p < g.primCount; p++) {
    if (!g.primClosed[p]) continue;
    const a = g.primStart[p], b = g.primStart[p + 1];
    if (b - a < 3) continue;
    // Newell's method: area-weighted normal of the whole polygon
    let nx = 0, ny = 0, nz = 0;
    for (let v = a; v < b; v++) {
      const i = g.vertPoint[v] * 3, j = g.vertPoint[v + 1 < b ? v + 1 : a] * 3;
      nx += (P[i + 1] - P[j + 1]) * (P[i + 2] + P[j + 2]); ny += (P[i + 2] - P[j + 2]) * (P[i] + P[j]); nz += (P[i] - P[j]) * (P[i + 1] + P[j + 1]);
    }
    for (let v = a; v < b; v++) { const k = g.vertPoint[v] * 3; N[k] += nx; N[k + 1] += ny; N[k + 2] += nz; }
  }
  for (let i = 0; i < n; i++) { const l = Math.hypot(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]); if (l > 0) { N[i * 3] /= l; N[i * 3 + 1] /= l; N[i * 3 + 2] /= l; } else N[i * 3 + 1] = 1; }
  return N;
}
const normal = {
  name: 'normal', version: 1, category: 'modify',
  summary: 'Point normals N from the polygons around each point (area-weighted). Points on no polygon get (0, 1, 0).',
  inputs: { min: 1, max: 1 },
  settings: {},
  reads: ['P'], writes: ['N'],
  example: "g.normal('smooth', hills)",
  cook(ctx, [src]) {
    const g = src.clone();
    g.points.delete('N');
    g.points.set('N', 'f32', 3, pointNormals(g, ctx.alloc ? ctx : nodeMemory(ctx.limits, 'normal')));
    return g;
  },
};

// ------------------------------------------------------------------ merge
const merge = {
  name: 'merge', version: 2, category: 'modify',
  summary: 'Combine several geometries into one. Attributes missing from some inputs are filled with zeros (but normals N, point or per corner, are made from the input\'s own faces); an attribute that exists with different types is an error.',
  inputs: { min: 1, max: Infinity, doc: 'Pass an array: g.merge(name, [a, b, c]).' },
  settings: {},
  example: "g.merge('scene', [ground, rocks, trees])",
  cook(ctx, inputs) { return mergeAll(inputs, ctx); },
};
export function mergeAll(inputs, ctx) {
  const out = new Geometry();
  const union = cls => {
    const spec = new Map();
    for (const g of inputs) for (const a of g[cls].map.values()) {
      const s = spec.get(a.name);
      if (s && (s.type !== a.type || s.size !== a.size)) fail('attribute_conflict', `Inputs disagree about ${g[cls].cls} attribute '${a.name}': ${s.type}[${s.size}] and ${a.type}[${a.size}].`, { node: ctx?.node, op: 'merge', hint: 'Make them agree upstream (rename one, or convert it with a wrangle).' });
      spec.set(a.name, { type: a.type, size: a.size });
    }
    return spec;
  };
  const cat = (cls, total) => {
    const t = new AttribTable(inputs[0]?.[cls].cls ?? cls, total);
    for (const [name, { type, size }] of union(cls)) {
      const d = type === 'str' ? new Array(total * size).fill('') : new TYPES[type](total * size);
      let off = 0;
      for (const g of inputs) {
        const tab = g[cls], a = tab.map.get(name);
        if (a) { if (type === 'str') a.data.forEach((v, i) => { d[off * size + i] = v; }); else d.set(a.data, off * size); }
        off += tab.count;
      }
      t.map.set(name, { name, type, size, data: d });
    }
    return t;
  };
  const np = inputs.reduce((a, g) => a + g.pointCount, 0), nv = inputs.reduce((a, g) => a + g.vertCount, 0), nprim = inputs.reduce((a, g) => a + g.primCount, 0);
  // (what the merge makes, held to the node's limits before anything is allocated: many references to one large input
  // would otherwise make it all at once)
  // (and every input's field layers, cloned into it; and the characters of the str attributes, an input's again each time
  // it is merged)
  let values = ['points', 'verts', 'prims'].reduce((a, cls) => { const n = cls === 'points' ? np : cls === 'verts' ? nv : nprim; let v = 0; for (const { size } of union(cls).values()) v += n * size; return a + v; }, 0), chars = 0;
  for (const g of inputs) {
    for (const f of g.fields.values()) for (const d of f.layers.values()) values += d.length;
    for (const t of [g.points, g.verts, g.prims]) for (const a of t.map.values()) if (a.type === 'str') for (const x of a.data) chars += typeof x === 'string' ? x.length : 0;
  }
  plannedFits(ctx?.limits, { points: np, prims: nprim, vertices: nv, values, chars }, `${ctx?.node ? `${ctx.node} (${ctx.op})` : 'a merge'}`);
  const start = new Uint32Array(nprim + 1), vp = new Uint32Array(nv), cl = new Uint8Array(nprim);
  let po = 0, vo = 0, pro = 0;
  for (const g of inputs) {
    for (let v = 0; v < g.vertCount; v++) vp[vo + v] = g.vertPoint[v] + po;
    for (let p = 0; p < g.primCount; p++) { start[pro + p] = g.primStart[p] + vo; cl[pro + p] = g.primClosed[p]; }
    po += g.pointCount; vo += g.vertCount; pro += g.primCount;
  }
  start[nprim] = nv;
  out.setTopology(start, vp, cl);
  out.points = cat('points', np); out.verts = cat('verts', nv); out.prims = cat('prims', nprim);
  // normals an input lacks are made from its own faces, not left at zero (a part that skipped the bevel, merged with one
  // that carries its corner normals, would otherwise go black, and zero normals send occlusion's rays nowhere)
  for (const cls of ['points', 'verts']) {
    const N = out[cls].map.get('N'); if (!N || N.type !== 'f32' || N.size !== 3) continue;
    let off = 0;
    for (const g of inputs) {
      const n = g[cls].count;
      if (!g[cls].has('N') && n) {
        const own = g.points.has('N') && g.points.get('N').size === 3 ? g.points.data('N') : pointNormals(g);
        if (cls === 'points') N.data.set(own, off * 3);
        else for (let v = 0; v < n; v++) { const i = g.vertPoint[v] * 3; N.data[(off + v) * 3] = own[i]; N.data[(off + v) * 3 + 1] = own[i + 1]; N.data[(off + v) * 3 + 2] = own[i + 2]; }
      }
      off += n;
    }
  }
  for (const g of inputs) {
    Object.assign(out.detail, structuredClone(g.detail));
    for (const [k, f] of g.fields) { if (out.fields.has(k)) fail('field_conflict', `Two inputs both have a field named '${k}'.`, { node: ctx?.node, op: 'merge' }); out.fields.set(k, f.clone()); }
  }
  return out;
}

// ------------------------------------------------------------------ blast
const blast = {
  name: 'blast', version: 1, category: 'modify',
  summary: 'Delete the points or prims an expression selects (or keep only those). Deleting points also deletes the prims that use them.',
  inputs: { min: 1, max: 1 },
  settings: {
    select: { type: 'expr', required: true, doc: "Per-element expression over attributes, e.g. 'P.y < 0 || radius > 0.2'. Also: index, count." },
    class: { type: 'enum', values: ['point', 'prim'], default: 'point' },
    keep: { type: 'bool', default: false, doc: 'Keep the selection and delete everything else.' },
    removeUnused: { type: 'bool', default: true, doc: 'When deleting prims, also delete points no remaining prim uses (loose points that were never on a prim stay).' },
  },
  example: "g.blast('above_water', terrain, { select: 'P.y < 0', class: 'point' })",
  pitfalls: ["Use && and || (or and/or); a single & or | is an error, never a silent change of meaning."],
  cook(ctx, [src], s) {
    const g = src, ast = parse(s.select), mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'blast');
    // (the expression on every element of its class, before the first)
    plannedTerms(ctx.limits, 'blast', [[s.select, s.class === 'point' ? g.pointCount : g.primCount, `${s.class}s`]], 'A shorter select expression');
    if (s.class === 'point') {
      const f = compileElement(ast, g.points), keepPt = mem.alloc(Uint8Array, g.pointCount, 'the points kept');
      for (let i = 0; i < g.pointCount; i++) keepPt[i] = (!!f(i)) === s.keep ? 1 : 0;
      return subset(g, keepPt, null, mem);
    }
    const f = compileElement(ast, g.prims), keepPr = mem.alloc(Uint8Array, g.primCount, 'the prims kept');
    for (let i = 0; i < g.primCount; i++) keepPr[i] = (!!f(i)) === s.keep ? 1 : 0;
    let keepPt = null;
    if (s.removeUnused) {
      const usedBefore = mem.alloc(Uint8Array, g.pointCount, 'the points used before'), usedAfter = mem.alloc(Uint8Array, g.pointCount, 'the points used after');
      for (let p = 0; p < g.primCount; p++) for (let v = g.primStart[p]; v < g.primStart[p + 1]; v++) { usedBefore[g.vertPoint[v]] = 1; if (keepPr[p]) usedAfter[g.vertPoint[v]] = 1; }
      keepPt = mem.alloc(Uint8Array, g.pointCount, 'the points kept');
      for (let i = 0; i < g.pointCount; i++) keepPt[i] = usedAfter[i] || !usedBefore[i] ? 1 : 0;
    }
    return subset(g, keepPt, keepPr, mem);
  },
};

// Keep the flagged points and prims (null = keep all). Prims that lose a point are dropped. mem: the node's account its
// working arrays are counted on (the index lists at most the input's points, vertices and prims, eight bytes each).
export function subset(g, keepPt, keepPr, mem = nodeMemory(undefined, 'subset')) {
  mem.reserve(2 * (g.pointCount + g.vertCount + 2 * g.primCount + 1), "the lists of the points, vertices and prims kept");
  const np = g.pointCount, remap = mem.alloc(Int32Array, np, "the points' new numbers").fill(-1), ptIdx = [];
  for (let i = 0; i < np; i++) if (!keepPt || keepPt[i]) { remap[i] = ptIdx.length; ptIdx.push(i); }
  const primIdx = [], vertIdx = [], starts = [0], closed = [];
  for (let p = 0; p < g.primCount; p++) {
    if (keepPr && !keepPr[p]) continue;
    const a = g.primStart[p], b = g.primStart[p + 1];
    let ok = true;
    for (let v = a; v < b; v++) if (remap[g.vertPoint[v]] < 0) { ok = false; break; }
    if (!ok) continue;
    primIdx.push(p); closed.push(g.primClosed[p]);
    for (let v = a; v < b; v++) vertIdx.push(v);
    starts.push(vertIdx.length);
  }
  const out = new Geometry();
  out.setTopology(Uint32Array.from(starts), Uint32Array.from(vertIdx, v => remap[g.vertPoint[v]]), Uint8Array.from(closed));
  out.points = g.points.select(ptIdx); out.verts = g.verts.select(vertIdx); out.prims = g.prims.select(primIdx);
  out.detail = structuredClone(g.detail);
  for (const [k, f] of g.fields) out.fields.set(k, f.clone());
  return out;
}

// ------------------------------------------------------------------ wrangle
// Attribute specs: 'f32', 'f32x2', 'f32x3', 'f32x4', 'i32', 'u32' (and i32x2.. etc.).
export function parseAttrSpec(spec, name, node, op) {
  const m = /^(f32|i32|u32)(?:x([1-9]|1[0-6]))?$/.exec(spec);
  if (!m) fail('setting_type', `Attribute '${name}' has type ${JSON.stringify(spec)}; use f32, f32x2, f32x3, f32x4, i32 or u32.`, { node, op });
  return { type: m[1], size: m[2] ? +m[2] : 1 };
}
const writesSetting = {
  type: 'object', default: {}, doc: "Attributes the code writes, with types: { foam: 'f32', Cd: 'f32x3', id: 'i32' }. Existing attributes keep their values until you change them.",
  check: (v, key, op, node) => { for (const [k, t] of Object.entries(v)) parseAttrSpec(t, k, node, op.name); return { ...v }; },
};

const wrangle = {
  name: 'wrangle', version: 2, category: 'code',
  summary: 'Run your own JavaScript over attribute arrays (numpy style: one call, you loop). Declare what you read and write; anything else is untouched and checked. Up to three more inputs can be queried: nearest point on a curve, inside an outline, ray hits, field samples.',
  inputs: { min: 1, max: 4, doc: 'The geometry to change, then up to three more inputs the code can query as input(1), input(2), input(3).' },
  settings: {
    over: { type: 'enum', values: ['point', 'prim', 'vertex'], default: 'point', doc: 'Which table the arrays come from.' },
    reads: { type: 'strings', default: [], doc: "Attributes the code reads, e.g. ['P', 'N']." },
    writes: writesSetting,
    code: { type: 'function', required: true, doc: '({ n, P, ..., input, noise, randf, rand, fbm, cellular, smooth, lerp, clamp, params, detail }) => { for (let i = 0; i < n; i++) ... }. Vectors are flat: P[i*3], P[i*3+1], P[i*3+2]. input(k) gives { n, P, attr(name), nearest(x, y, z), inside(x, z), intersect(ox, oy, oz, dx, dy, dz), sample(layer, x, z) }. noise is Perlin noise around 0.5; randf(x) hashes any number to [0, 1).' },
    seed: { type: 'int', default: 0, doc: 'Seed for rand, randf, noise, fbm and cellular.' },
    params: { type: 'object', default: {}, doc: 'Values the code reads as params.name. They are part of the cache key; values the function captures from outside are not.' },
  },
  example: "g.wrangle('tint', pts, { reads: ['P'], writes: { Cd: 'f32x3' }, code: ({ n, P, Cd }) => { for (let i = 0; i < n; i++) { Cd[i*3] = P[i*3+1]; Cd[i*3+1] = 0.5; Cd[i*3+2] = 0.2; } } })",
  pitfalls: [
    'Changing an attribute you only declared in reads is an error (declare it in writes).',
    'Writing NaN or Infinity to a float attribute is an error that names the first bad element.',
    'Integer attributes are Int32Array: write whole numbers; fractions are truncated by JavaScript, so round explicitly.',
    'The cache key holds the code\'s source text and the settings: constants the function captures from outside are not in it. Pass them in params.',
  ],
  cook(ctx, [src, ...others], s) {
    const g = src.clone(), table = { point: g.points, prim: g.prims, vertex: g.verts }[s.over], n = table.count;
    const args = { n, detail: g.detail, params: s.params, input: inputsFor(ctx, others), ...codeHelpers(s.seed) };
    const readCopies = [];
    for (const r of s.reads) {
      if (r in (s.writes ?? {})) continue;
      const a = table.get(r);
      args[r] = a.data;
      readCopies.push([r, a.data.slice()]);
    }
    const written = [];
    for (const [w, spec] of Object.entries(s.writes)) {
      const { type, size } = parseAttrSpec(spec, w, ctx.node, 'wrangle');
      const a = table.has(w) ? table.get(w, { type, size }) : table.add(w, type, size);
      args[w] = a.data; written.push(a);
    }
    const reserved = HELPER_NAMES;
    for (const k of [...s.reads, ...Object.keys(s.writes)]) if (reserved.includes(k)) ctx.fail('reserved_name', `'${k}' is a reserved argument name in wrangles; rename the attribute.`);
    s.code(args);
    for (const [r, before] of readCopies) {
      const now = table.get(r).data;
      for (let i = 0; i < before.length; i++) if (now[i] !== before[i] && !(Number.isNaN(now[i]) && Number.isNaN(before[i]))) ctx.fail('undeclared_write', `The code changed '${r}' (element ${Math.floor(i / table.get(r).size)}), which is declared in reads, not writes.`, { hint: `Add ${r} to writes with its type, e.g. writes: { ${r}: '${table.get(r).type}${table.get(r).size > 1 ? 'x' + table.get(r).size : ''}' }.` });
    }
    for (const a of written) {
      if (a.type !== 'f32') continue;
      for (let i = 0; i < a.data.length; i++) if (!Number.isFinite(a.data[i])) ctx.fail('nan_written', `The code wrote ${a.data[i]} to '${a.name}' at ${s.over} ${Math.floor(i / a.size)}.`, { hint: 'Guard divisions and square roots; check the inputs with `daedala inspect`.' });
    }
    return g;
  },
};

// ------------------------------------------------------------------ smooth
const smooth = {
  name: 'smooth', version: 1, category: 'modify',
  summary: "Smooth a mesh by moving each point toward the average of its neighbours (along polygon edges), with Taubin's step back so it keeps its size: weathering, softening chipped stone, relaxing noise.",
  inputs: { min: 1, max: 1 },
  settings: {
    iterations: { type: 'int', default: 10, min: 0, max: 10000 },
    strength: { type: 'number', default: 0.5, min: 0, max: 1, doc: 'How far each step moves a point toward its neighbours (0..1).' },
    keepVolume: { type: 'bool', default: true, doc: "Taubin smoothing: each step is followed by a slightly larger step back, so the shape does not shrink. Off: plain Laplacian smoothing, which shrinks." },
  },
  example: "g.smooth('weathered', stones, { iterations: 12 })",
  pitfalls: ['Separate pieces (copies) are smoothed separately: neighbours come from shared points only.', 'Point normals N are recomputed if the input had them.'],
  cook(ctx, [src], s) {
    // (its passes, each a point and its neighbours, at most two an edge, before anything is made: WORK_LIMITS.smooth)
    const passes = s.iterations * (s.keepVolume ? 2 : 1);
    plannedWork(ctx.limits, 'smooth', passes * (src.pointCount + 2 * src.vertCount), { where: 'smooth', product: `point reads (${passes} passes over ${src.pointCount} points and up to ${2 * src.vertCount} neighbours)`, ask: 'Fewer iterations, or a mesh of fewer points' });
    const g = src.clone(), n = g.pointCount, P = g.P, mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'smooth');
    // (a point's neighbours: a set each, at most two entries an edge, about sixteen bytes a set or an entry, then a list each)
    mem.reserve(4 * (n + 2 * g.vertCount), 'the neighbour sets');
    const nb = mem.alloc(Array, n, 'the neighbour sets'); for (let i = 0; i < n; i++) nb[i] = new Set();
    for (let p = 0; p < g.primCount; p++) {
      const a = g.primStart[p], b = g.primStart[p + 1], nv = b - a, loop = g.primClosed[p] === 1;
      for (let k = 0; k < (loop ? nv : nv - 1); k++) { const u = g.vertPoint[a + k], v = g.vertPoint[a + ((k + 1) % nv)]; if (u !== v) { nb[u].add(v); nb[v].add(u); } }
    }
    const lists = mem.alloc(Array, n, 'the neighbour lists'), tmp = mem.alloc(Float32Array, n * 3, 'the smoothed places');
    for (let i = 0; i < n; i++) { const L = mem.alloc(Int32Array, nb[i].size, 'the neighbour lists'); let k = 0; for (const j of nb[i]) L[k++] = j; lists[i] = L; }
    const pass = f => {
      for (let i = 0; i < n; i++) {
        const L = lists[i];
        if (!L.length) { tmp[i * 3] = P[i * 3]; tmp[i * 3 + 1] = P[i * 3 + 1]; tmp[i * 3 + 2] = P[i * 3 + 2]; continue; }
        let x = 0, y = 0, z = 0;
        for (const j of L) { x += P[j * 3]; y += P[j * 3 + 1]; z += P[j * 3 + 2]; }
        x /= L.length; y /= L.length; z /= L.length;
        tmp[i * 3] = P[i * 3] + f * (x - P[i * 3]); tmp[i * 3 + 1] = P[i * 3 + 1] + f * (y - P[i * 3 + 1]); tmp[i * 3 + 2] = P[i * 3 + 2] + f * (z - P[i * 3 + 2]);
      }
      P.set(tmp);
    };
    const mu = s.strength > 0 ? 1 / (0.1 - 1 / s.strength) : 0;   // Taubin's pass-band 0.1
    for (let it = 0; it < s.iterations; it++) { pass(s.strength); if (s.keepVolume) pass(mu); }
    if (g.points.has('N')) g.points.set('N', 'f32', 3, pointNormals(g, mem));
    return g;
  },
};

export default [transform, noise, normal, merge, blast, wrangle, smooth];
