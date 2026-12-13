// generate: new geometry from your own JavaScript (points, and polygons or polylines through them).
import { Geometry } from '../geo/geometry.js';
import { codeHelpers, inputsFor } from './code.js';
import { parseAttrSpec } from './modify.js';
import { Mesh } from '../geo/kit.js';

const generate = {
  name: 'generate', version: 1, category: 'code',
  summary: 'Make new geometry from your own JavaScript: return points, their attributes, and optionally polygons or polylines through them. Inputs (if any) can be queried as in wrangle: input(1), input(2)...',
  inputs: { min: 0, max: 4, doc: 'Optional inputs the code reads as input(1), input(2), input(3), input(4).' },
  settings: {
    code: { type: 'function', required: true, doc: "({ input, params, noise, randf, rand, fbm, cellular, curl, spline, quat, smooth, lerp, clamp, kit, detail }) => ({ P: [x, y, z, ...], attribs: { name: { type: 'f32x3', data: [...] } }, polys: [[0, 1, 2], ...], closed: true, primAttribs: { part: { type: 'str', data: ['lid', ...] } } }). P and data are flat arrays (or typed arrays); closed is one value or one per poly (false: polylines). Types f32, f32xN, i32, u32, or str (names: an array of strings, one per point or polygon). Or return a kit mesh (kit.mesh(), kit.lathe(...), ...): it is built for you (mesh.build({ defaults }) to choose)." },
    params: { type: 'object', default: {}, doc: 'Values the code reads as params.name; part of the cache key (values the function captures from outside are not).' },
    seed: { type: 'int', default: 0, doc: 'Seed for rand, randf, noise, fbm, cellular and curl.' },
  },
  example: "g.generate('post', { code: ({ kit }) => kit.lathe([[0.1, 0], [0.1, 1], [0.06, 1.1], [0, 1.15]], 12, { mat: 'granite' }) }) or g.generate('ring', { params: { n: 12 }, code: ({ params }) => { const P = []; for (let i = 0; i < params.n; i++) { const a = i / params.n * 6.2832; P.push(Math.cos(a), 0, Math.sin(a)); } return { P, polys: [[...Array(params.n).keys()]] }; } })",
  pitfalls: [
    'Return flat arrays: P is [x0, y0, z0, x1, ...]; a vector attribute is flat too, size values per point.',
    'Everything is checked: lengths, NaNs, polygon indices. Errors name the attribute or polygon.',
    "Names (a part, a material) are str attributes: primAttribs: { part: { type: 'str', data: [...] } }, one string per polygon.",
    'kit shapes with an axis are made round z and turned to it (default y); a model written z-up (as in Blender) is turned with mesh.zUp().',
  ],
  cook(ctx, inputs, s) {
    const detail = {};
    let out = s.code({ input: inputsFor(ctx, inputs), params: s.params, detail, ...codeHelpers(s.seed) });
    if (out instanceof Mesh) out = out.build();   // a kit mesh: built with its defaults (normals, uvs, tags, mat and part)
    if (!out || typeof out !== 'object') ctx.fail('bad_output', 'The code must return an object: { P, attribs?, polys?, closed? }.');
    const P = Float32Array.from(out.P ?? []);
    if (P.length % 3) ctx.fail('bad_output', `P has ${P.length} numbers, not a multiple of 3.`, { hint: 'P is flat: [x0, y0, z0, x1, y1, z1, ...].' });
    for (let i = 0; i < P.length; i++) if (!Number.isFinite(P[i])) ctx.fail('nan_written', `P[${i}] (point ${Math.floor(i / 3)}) is ${P[i]}.`);
    const g = Geometry.fromPositions(P), n = P.length / 3;
    // attributes of a table (points or polygons): typed numbers, or str (one name per element)
    const fill = (table, list, count, what) => {
      for (const [name, a] of Object.entries(list ?? {})) {
        const spec = Array.isArray(a) || ArrayBuffer.isView(a) ? { type: 'f32', data: a } : a;
        if (name === 'P' && what === 'point') ctx.fail('reserved_name', 'Positions go in P, not in attribs.');
        if (spec.type === 'str') {
          const d = Array.from(spec.data ?? []);
          if (d.length !== count) ctx.fail('attribute_length', `Attribute '${name}' has ${d.length} names for ${count} ${what}s.`);
          for (let i = 0; i < d.length; i++) if (typeof d[i] !== 'string') ctx.fail('attribute_type', `Attribute '${name}' is a str attribute, but ${what} ${i} has ${JSON.stringify(d[i])}.`);
          table.set(name, 'str', 1, d);
          continue;
        }
        const { type, size } = parseAttrSpec(spec.type ?? 'f32', name, ctx.node, 'generate');
        const C = type === 'f32' ? Float32Array : type === 'i32' ? Int32Array : Uint32Array, d = C.from(spec.data ?? []);
        if (d.length !== count * size) ctx.fail('attribute_length', `Attribute '${name}' has ${d.length} values for ${count} ${what}s of size ${size}.`);
        if (type === 'f32') for (let i = 0; i < d.length; i++) if (!Number.isFinite(d[i])) ctx.fail('nan_written', `Attribute '${name}' is ${d[i]} at ${what} ${Math.floor(i / size)}.`);
        table.set(name, type, size, d);
      }
    };
    fill(g.points, out.attribs, n, 'point');
    if (out.polys?.length) {
      for (const [k, poly] of out.polys.entries()) {
        if (!Array.isArray(poly) && !ArrayBuffer.isView(poly)) ctx.fail('bad_output', `polys[${k}] is not a list of point numbers.`);
        for (const v of poly) if (!Number.isInteger(v) || v < 0 || v >= n) ctx.fail('bad_output', `polys[${k}] refers to point ${v}; there are ${n} points.`);
      }
      g.setPolys(out.polys.map(p => Array.from(p)), out.closed ?? true);
    }
    if (out.primAttribs && !out.polys?.length) ctx.fail('bad_output', 'primAttribs were returned without polys.');
    fill(g.prims, out.primAttribs, g.primCount, 'polygon');
    Object.assign(g.detail, detail);
    return g;
  },
};

export default [generate];
