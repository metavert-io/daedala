// Height fields: grids of cells in the XZ plane carrying layers (the ground, water depth, anything else).
import { Geometry, Field, AttribTable } from '../geo/geometry.js';
import { parse, compileElement } from '../expr.js';
import { fail } from '../errors.js';
import { nodeMemory, plannedFits, plannedWork } from '../geo/limits.js';
import { pickField, sampler, codeHelpers, inputsFor } from './code.js';
import { fbm3 } from '../rand.js';

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

// The work of an expression evaluated element by element (WORK_LIMITS.expressions): the terms of its parse (each name,
// number, operator and call) past the first 16 x the elements it is evaluated on. A string setting may be a megabyte long:
// some 300,000 terms. (The first 16 on every element are held by the output's own limits: a field's layers x cells, a
// geometry's points or prims, at most GEO_LIMITS.values, some 4e9 terms, a minute or so.)
export const exprTerms = ast => {
  let n = 0;
  for (const stack = [ast]; stack.length;) {
    const a = stack.pop();
    if (Array.isArray(a)) { for (const x of a) stack.push(x); continue; }
    if (!a || typeof a !== 'object') continue;
    if (a.k) n++;
    for (const v of Object.values(a)) if (v && typeof v === 'object') stack.push(v);
  }
  return n;
};
/** Throws over_limit unless evaluating each of the expressions (sources) on its count of elements fits the budget. */
export function plannedTerms(limits, where, list, ask) {
  let units = 0; const parts = [];
  for (const [src, count, on] of list) { const t = exprTerms(parse(src)); units += Math.max(0, t - 16) * count; if (parts.length < 4) parts.push(`${t} terms on ${count} ${on}`); }
  plannedWork(limits, 'expressions', units, { where, product: `terms evaluated past each expression's first 16 (${parts.join(', ')}${list.length > 4 ? `, and ${list.length - 4} more` : ''})`, ask });
}

const layersSetting = {
  type: 'object', default: { height: '0' },
  doc: "Layers in order, each a number or an expression in x and z (cell centres, metres) and the layers before it: { height: '0.3 * exp(-(x^2 + z^2) / 0.3)', water: 'max(0.2 - height, 0)' }.",
  check: (v, key, op, node) => {
    const out = {};
    for (const [name, e] of Object.entries(v)) {
      if (!NAME.test(name)) fail('setting_type', `Layer names must be identifiers, got '${name}'.`, { node, op: op.name });
      if (typeof e === 'number' && Number.isFinite(e)) { out[name] = String(e); continue; }
      if (typeof e !== 'string') fail('setting_type', `Layer '${name}' must be a number or an expression string.`, { node, op: op.name });
      try { parse(e); } catch (err) { err.node = node; err.op = op.name; throw err; }
      out[name] = e;
    }
    if (!Object.keys(out).length) fail('setting_range', 'A height field needs at least one layer.', { node, op: op.name });
    return out;
  },
};

const heightfield = {
  name: 'heightfield', version: 1, category: 'source',
  summary: 'A height field: a grid of square cells in the XZ plane with layers computed from expressions in x and z (the ground is the layer height; shallow adds water).',
  inputs: { min: 0, max: 0 },
  settings: {
    size: { type: 'vec2', required: true, min: 0, doc: 'Extent along X and Z in metres; each must be a whole number of cells.' },
    dx: { type: 'number', default: 0.1, min: 1e-4, doc: 'Cell size in metres.' },
    center: { type: 'vec2', default: [0, 0], doc: 'Centre in X and Z.' },
    name: { type: 'string', default: 'terrain', doc: 'Name of the field in the geometry (fields.<name> in stats).' },
    layers: layersSetting,
  },
  example: "g.heightfield('lake', { size: [4, 4], dx: 0.05, layers: { height: '0.3 * exp(-(x^2 + z^2) / 0.3)', water: 'max(0.2 - height, 0)' } })",
  pitfalls: ['Expressions see x and z at cell centres, index and count, and the layers listed before them.', 'Layer values must be finite: a NaN names the cell.'],
  cook(ctx, _inputs, s) {
    if (!NAME.test(s.name)) ctx.fail('setting_type', `Field names must be identifiers, got '${s.name}'.`);
    const dims = s.size.map(v => Math.round(v / s.dx));
    s.size.forEach((v, k) => { if (dims[k] < 1 || Math.abs(dims[k] * s.dx - v) > 1e-6 * Math.max(1, v)) ctx.fail('setting_range', `size ${v} is not a whole number of ${s.dx} m cells.`, { hint: `Use ${Math.max(1, dims[k]) * s.dx} or another multiple of dx.` }); });
    const n = dims[0] * dims[1];
    if (n > 16e6) ctx.fail('too_big', `The field would have ${(n / 1e6).toFixed(1)} million cells.`, { hint: 'Increase dx or shrink size.' });
    // (every layer is a value a cell: all of them held to the node's limits before the first is made)
    plannedFits(ctx.limits, { values: n * Object.keys(s.layers).length }, `heightfield (${n} cells, ${Object.keys(s.layers).length} layers)`);
    // (and every layer's expression, on every cell, before the first is evaluated)
    plannedTerms(ctx.limits, 'heightfield', Object.entries(s.layers).map(([name, e]) => [e, n, `cells (${name})`]), 'Shorter expressions or fewer layers, or a larger dx');
    const origin = [s.center[0] - dims[0] * s.dx / 2, 0, s.center[1] - dims[1] * s.dx / 2];
    const f = new Field({ kind: 'height', dims, origin, dx: s.dx });
    const table = new AttribTable('cell', n), X = table.add('x').data, Z = table.add('z').data;
    for (let k = 0; k < n; k++) { X[k] = origin[0] + ((k % dims[0]) + 0.5) * s.dx; Z[k] = origin[2] + (Math.floor(k / dims[0]) + 0.5) * s.dx; }
    for (const [name, e] of Object.entries(s.layers)) {
      const fn = compileElement(parse(e), table), d = new Float32Array(n);
      for (let k = 0; k < n; k++) {
        const v = +fn(k);
        if (!Number.isFinite(v)) ctx.fail('nan_written', `Layer '${name}' is ${v} at x = ${X[k].toFixed(3)}, z = ${Z[k].toFixed(3)}: ${e}`);
        d[k] = v;
      }
      f.setLayer(name, d);
      table.set(name, 'f32', 1, d);
    }
    const g = new Geometry();
    g.fields.set(s.name, f);
    return g;
  },
};

const sample = {
  name: 'sample', version: 1, category: 'fields',
  summary: "Read a height field's layers at points: one point per position, or evenly spaced along a line, with an attribute per layer (interpolated between cell centres). P.y is the height layer if there is one.",
  inputs: { min: 1, max: 1 },
  settings: {
    field: { type: 'string', default: '', doc: 'Which field (default: the only one).' },
    layers: { type: 'strings', default: [], doc: 'Layers to read (default: all).' },
    positions: {
      type: 'array', default: [], doc: 'Points as [x, z] pairs.',
      check: (v, key, op, node) => { for (const p of v) if (!Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite)) fail('setting_type', `positions must be [x, z] pairs, got ${JSON.stringify(p)}.`, { node, op: op.name }); return v.map(p => p.slice()); },
    },
    line: {
      type: 'object', default: {}, doc: 'Evenly spaced points: { from: [x, z], to: [x, z], count }.',
      check: (v, key, op, node) => {
        if (!Object.keys(v).length) return {};
        const ok = ['from', 'to'].every(k => Array.isArray(v[k]) && v[k].length === 2 && v[k].every(Number.isFinite)) && Number.isInteger(v.count) && v.count >= 2;
        if (!ok) fail('setting_type', `line must be { from: [x, z], to: [x, z], count >= 2 }, got ${JSON.stringify(v)}.`, { node, op: op.name });
        return { from: v.from.slice(), to: v.to.slice(), count: v.count };
      },
    },
  },
  check(s, node) {
    if (!s.positions.length && !s.line.count) fail('missing_setting', `sample needs positions or a line (node '${node}').`, { node, op: 'sample', hint: "positions: [[0, 0]] or line: { from: [-5, 0], to: [5, 0], count: 101 }" });
  },
  example: "g.sample('gauge', flood, { positions: [[0, 0], [3, 0]], layers: ['water', 'u'] })",
  cook(ctx, [src], s) {
    const [, f] = pickField(ctx, src, s.field);
    const names = s.layers.length ? s.layers : [...f.layers.keys()];
    // (the points it makes, a layer's value on each, held to the node's limits before they are made)
    const count = s.positions.length + (s.line.count || 0);
    plannedFits(ctx.limits, { points: count, values: count * (3 + names.length) }, `sample (${count} points)`);
    const pts = s.positions.slice();
    if (s.line.count) for (let k = 0; k < s.line.count; k++) { const t = k / (s.line.count - 1); pts.push([0, 1].map(c => s.line.from[c] + (s.line.to[c] - s.line.from[c]) * t)); }
    const at = sampler(f, ctx), P = new Float32Array(pts.length * 3);
    const g = Geometry.fromPositions(P);
    const outs = names.map(n => [f.layer(n), g.points.add(n, 'f32', 1).data]);
    const hasHeight = f.layers.has('height');
    pts.forEach(([x, z], k) => {
      const w = at(x, z);
      for (const [d, o] of outs) o[k] = w(d);
      P[k * 3] = x; P[k * 3 + 1] = hasHeight ? w(f.layer('height')) : 0; P[k * 3 + 2] = z;
    });
    return g;
  },
};

const layerList = { type: 'strings', default: [], check: (v, key, op, node) => { for (const n of v) if (!NAME.test(n)) fail('setting_type', `Layer names must be identifiers, got '${n}'.`, { node, op: op.name }); return v.slice(); } };

const fieldwrangle = {
  name: 'fieldwrangle', version: 1, category: 'code',
  summary: "Run your own JavaScript over a height field's layers (one call, you loop over the cells), with the other inputs' points and curves at hand: nearest point on a curve, inside an outline, noise.",
  inputs: { min: 1, max: 4, doc: 'The geometry with the field, then up to three more inputs the code can query as input(1), input(2), input(3).' },
  settings: {
    field: { type: 'string', default: '', doc: 'Which field (default: the only one).' },
    reads: { ...layerList, doc: "Layers the code reads, e.g. ['height']." },
    writes: { ...layerList, doc: 'Layers the code writes (created, zero-filled, if missing).' },
    code: { type: 'function', required: true, doc: "({ n, nx, nz, dx, x, z, height, ..., input, noise, fbm, cellular, smooth, lerp, clamp, rand, detail }) => { for (let i = 0; i < n; i++) ... }. x and z are the cell centres; cell i is column i % nx, row floor(i / nx). input(k) gives { n, P, attr(name), nearest(x, y, z) -> { dist, prim, t, x, y, z, at(name) }, inside(x, z), sample(layer, x, z) }. noise(x, y, z) is Perlin noise around 0.5; cellular(x, y, z, jitter) returns [d1, d2, id]. For seamless tiles: tnoise(u, v, nu, nv), tfbm(u, v, nu, nv, octaves, gain), tcellular(u, v, nu, nv, jitter) repeat every whole u and v (nu x nv lattice cells to a tile)." },
    seed: { type: 'int', default: 0, doc: 'Seed for noise, fbm, cellular and rand.' },
    params: { type: 'object', default: {}, doc: 'Values the code reads as params.name (numbers, arrays, objects). They are part of the cache key; values the function captures from outside are not, so pass layout data here.' },
  },
  example: "g.fieldwrangle('carve', [ground, river], { reads: ['height'], writes: ['height', 'river'], code: ({ n, x, z, height, river, input, smooth }) => { const c = input(1); for (let i = 0; i < n; i++) { const q = c.nearest(x[i], 0, z[i]); river[i] = q.dist; height[i] -= 0.3 * (1 - smooth(0.5, 1.5, q.dist)); } } })",
  pitfalls: [
    'Changing a layer listed only in reads is an error; writing NaN or Infinity names the cell.',
    'nearest measures in 3D: flatten curves to y = 0 (or query at their height) for distances seen from above.',
    'inside works on closed loops: closed polygons, or polylines that end on their first point (line with closed: true, resample).',
    'The cache key holds the code\'s source text and the settings: constants the function captures from outside are not in it. Pass them in params.',
  ],
  cook(ctx, [src, ...others], s) {
    const g = src.clone();
    const [, f] = pickField(ctx, g, s.field);
    const [nx, nz] = f.dims, n = nx * nz;
    // (what the field comes out with, the layers it has and the ones writes adds, held to the node's limits before any is
    // made; and the copy of each layer named in reads, which the code's changes are checked against, counted while it runs)
    const adds = new Set(s.writes.filter(k => !f.layers.has(k))).size, copies = s.reads.filter(r => !s.writes.includes(r)).length;
    plannedFits(ctx.limits, { values: (f.layers.size + adds) * n }, `fieldwrangle (${f.layers.size + adds} layers of ${nx} x ${nz} cells)`);
    const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'fieldwrangle');
    mem.reserve(copies * n, `fieldwrangle's copies of the ${copies} layers it reads (${nx} x ${nz} cells)`);
    const x = mem.alloc(Float32Array, n, "the cells' x"), z = mem.alloc(Float32Array, n, "the cells' z");
    for (let i = 0; i < n; i++) { x[i] = f.origin[0] + ((i % nx) + 0.5) * f.dx; z[i] = f.origin[2] + (Math.floor(i / nx) + 0.5) * f.dx; }
    const input = inputsFor(ctx, others);
    const args = { n, nx, nz, dx: f.dx, x, z, input, detail: g.detail, params: s.params, ...codeHelpers(s.seed) };
    const reserved = [...Object.keys(args)];
    for (const k of [...s.reads, ...s.writes]) if (reserved.includes(k)) ctx.fail('reserved_name', `'${k}' is a reserved argument name in field code; rename the layer.`);
    const before = [];
    for (const r of s.reads) { if (s.writes.includes(r)) continue; const d = f.layer(r); args[r] = d; before.push([r, d.slice()]); }
    for (const w of s.writes) args[w] = f.layers.has(w) ? f.layer(w) : f.addLayer(w);
    s.code(args);
    for (const [r, b] of before) { const d = f.layer(r); for (let i = 0; i < n; i++) if (d[i] !== b[i] && !(Number.isNaN(d[i]) && Number.isNaN(b[i]))) ctx.fail('undeclared_write', `The code changed layer '${r}' (cell ${i}), which is declared in reads, not writes.`, { hint: `Add '${r}' to writes.` }); }
    for (const w of s.writes) { const d = f.layer(w); for (let i = 0; i < n; i++) if (!Number.isFinite(d[i])) ctx.fail('nan_written', `The code wrote ${d[i]} to layer '${w}' at x = ${x[i].toFixed(3)}, z = ${z[i].toFixed(3)}.`, { hint: 'Guard divisions and square roots.' }); }
    return g;
  },
};

const fieldnoise = {
  name: 'fieldnoise', version: 1, category: 'fields',
  summary: "Add fractal noise (fBm of Perlin noise) to a height field's layer: rolling ground, lumps, ripples.",
  inputs: { min: 1, max: 1 },
  settings: {
    field: { type: 'string', default: '', doc: 'Which field (default: the only one).' },
    layer: { type: 'string', default: 'height' },
    amplitude: { type: 'number', default: 1, doc: 'Peak to peak, roughly: the noise added lies within about plus or minus half of it.' },
    size: { type: 'number', default: 1, min: 1e-6, doc: 'Feature size in metres (the largest octave).' },
    octaves: { type: 'int', default: 3, min: 1, max: 12 },
    roughness: { type: 'number', default: 0.5, min: 0, max: 1, doc: 'How much each finer octave keeps of the one before.' },
    seed: { type: 'int', default: 0 },
  },
  example: "g.fieldnoise('undulation', ground, { amplitude: 0.22, size: 7, octaves: 3, roughness: 0.45 })",
  cook(ctx, [src], s) {
    const g = src.clone();
    const [, f] = pickField(ctx, g, s.field);
    const d = f.layers.has(s.layer) ? f.layer(s.layer) : f.addLayer(s.layer), [nx] = f.dims;
    for (let i = 0; i < d.length; i++) {
      const x = f.origin[0] + ((i % nx) + 0.5) * f.dx, z = f.origin[2] + (Math.floor(i / nx) + 0.5) * f.dx;
      d[i] += s.amplitude * 0.5 * fbm3(x / s.size, 0.37, z / s.size, { seed: s.seed, octaves: s.octaves, gain: s.roughness });
    }
    return g;
  },
};

export { pickField, sampler };
export default [heightfield, sample, fieldwrangle, fieldnoise];
