// bake: geometry rasterised into texture layers, on the CPU (the same texels every run), supersampled. For leaf and flower
// atlases (sprays photographed face-on, one per cell), seamless tiles (bark, moss, gravel modelled as geometry and wrapped
// across the edges), and any picture of a shape from straight above or in front. The result is an atlas field; writeImage
// (from 'daedala') packs its layers into the channels of a PNG.
import { Geometry, Field, triangulate } from '../geo/geometry.js';
import { VIEWS, toView, rasterize, occlusion, dilate } from '../geo/raster.js';
import { fail, suggest } from '../errors.js';
import { plannedFits, nodeMemory, plannedWork } from '../geo/limits.js';

const BUILTIN = ['alpha', 'normal', 'height', 'thickness', 'occlusion'];
// occlusion's own values: a radius and slab of metres, and the directions and elevations each texel looks along (every
// texel works through all of them, so they are counts within reach: 256 directions, 64 elevations)
const OCCLUSION_KEYS = { radius: [0, Infinity], slab: [0, Infinity], dirs: [1, 256], elevations: [1, 64] };
function checkOcclusion(v, key, op, node) {
  for (const [k, x] of Object.entries(v)) {
    const r = OCCLUSION_KEYS[k], bad = m => fail('setting_value', `${op.name} setting '${key}' (node '${node}'): ${m}.`, { node, op: op.name, hint: 'occlusion: { radius, dirs, slab, elevations }.' });
    if (!r) bad(`'${k}' is not one of ${Object.keys(OCCLUSION_KEYS).join(', ')}`);
    if (typeof x !== 'number' || Number.isNaN(x) || x < r[0] || x > r[1] || (r[1] !== Infinity && !Number.isInteger(x)) || (k === 'radius' && !Number.isFinite(x))) bad(`'${k}' must be ${r[1] === Infinity ? 'a number' : 'a whole number'} from ${r[0]}${r[1] === Infinity ? ' up' : ` to ${r[1]}`}, got ${JSON.stringify(x)}`);
  }
  return { ...v };
}
const SUFFIX = { Cd: ['r', 'g', 'b', 'a'] };
const comp = (name, size) => size === 1 ? [name] : (SUFFIX[name] ?? ['x', 'y', 'z', 'w']).slice(0, size).map(s => `${name}_${s}`);

const bake = {
  name: 'bake', version: 1, category: 'export',
  summary: "Rasterise geometry into texture layers on the CPU, supersampled: what the nearest surface shows (colour Cd, any float attribute such as ids and masks, its normal as seen, its height toward the viewer), coverage, the sum of what every line of sight crosses (thickness), and sky visibility from the viewer's side (occlusion). Top-down or front views of a frame in metres; one image, an atlas of cells (each piece to the cell its attribute names), or a seamless tile (geometry wrapped across the edges). An atlas field; writeImage packs layers into PNG channels.",
  inputs: { min: 1, max: 1, doc: 'Polygons (closed prims; polylines and points are ignored). Point normals N are used if present, else face normals.' },
  settings: {
    view: { type: 'enum', values: Object.keys(VIEWS), default: 'front', doc: "'front': looking along -z, image right = +x, up = +y, toward the viewer +z (leaves and sprays built in the xy plane, clumps seen from the side). 'top': looking down, right = +x, up = -z, toward the viewer +y (tiles, things lying flat). 'side': looking along -x, right = -z, up = +y." },
    frame: { type: 'vec4', required: true, doc: 'The part of the view plane the image shows, in metres: [u0, v0, u1, v1] (left, bottom, right, top). For an atlas: the frame of one cell, the same for every cell (build each piece in its cell\'s own frame).' },
    res: { type: 'vec2', default: [512, 512], min: 1, max: 16384, doc: 'Texels across and up the whole image (atlas: the whole sheet; each cell gets res / cells).' },
    samples: { type: 'int', default: 4, min: 1, max: 8, doc: 'Samples per texel along each axis (4: 16 per texel), averaged.' },
    mode: { type: 'enum', values: ['image', 'atlas', 'tile'], default: 'image', doc: "'image': one picture of the frame. 'atlas': cells x rows of pictures, each showing the pieces whose cellAttrib names it. 'tile': one picture that repeats seamlessly: whatever crosses an edge comes back in at the opposite one." },
    cells: { type: 'vec2', default: [1, 1], min: 1, doc: 'Atlas columns and rows. Cell k is column k % cols, row floor(k / cols) counted from the TOP (k = 0 top-left), as pages address atlases.' },
    cellAttrib: { type: 'string', default: 'cell', doc: 'Prim (or point) attribute naming the cell of each piece in an atlas.' },
    layers: { type: 'strings', default: ['alpha', 'normal', 'height'], doc: "What to make: 'alpha' (coverage 0..1), 'normal' (normal_x, normal_y, normal_z: x right, y up the image, z toward the viewer; turned toward the viewer when twoSided), 'height' (the nearest surface's distance toward the viewer, metres; texels nothing covers get the lowest height in the frame), 'thickness' (sum over every surface the line of sight crosses of thicknessAttrib, or 1 a crossing: two for a closed tube), 'occlusion' (sky visibility from the viewer's side, cosine-weighted: 1 open, lower under what lies nearer the viewer), and any point or prim attribute (the nearest surface's value; vectors as name_x, _y, _z; Cd as Cd_r, _g, _b)." },
    sums: { type: 'strings', default: [], doc: "Attributes added up over every crossing like thickness, each as layer <name>_sum (e.g. how much wood lies behind a leaf)." },
    thicknessAttrib: { type: 'string', default: 'thickness', doc: 'Attribute the thickness layer adds up (1 a crossing where there is none).' },
    occlusion: { type: 'object', default: {}, check: checkOcclusion, doc: "{ radius: metres the horizon is searched out to (default a twentieth of the frame), dirs: directions (16), slab: metres (0: what lies nearer the viewer is the top of a solid; > 0: surfaces are layers this thick and light passes beneath them, as under leaves and needles), elevations: per direction with slab (8) }." },
    dilate: { type: 'bool', default: true, doc: 'Fill the empty texels of every layer but alpha from the nearest covered ones (push-pull; per cell in an atlas), so mip-maps never fetch black.' },
    twoSided: { type: 'bool', default: true, doc: 'Normals turned to face the viewer (leaves seen from either side).' },
    name: { type: 'string', default: 'bake', doc: 'Name of the field.' },
  },
  reads: ['P', 'N (optional)', 'the attributes named in layers and sums', 'cellAttrib (atlas)'],
  writes: ["fields: <name> (kind 'atlas', dims res, origin [u0, v0, 0], dx = texel width; rows from the bottom of the image up)", 'detail.bake: view, frame, res, cells, layers, coverage per cell (share of texels over 0.5), triangles'],
  example: "g.bake('maple_atlas', sprays, { view: 'front', mode: 'atlas', cells: [2, 2], frame: [-0.15, 0, 0.15, 0.3], res: [2048, 2048], layers: ['alpha', 'normal', 'thickness', 'occlusion', 'shade', 'leafid', 'wood'], sums: ['woodx'] })",
  pitfalls: [
    'Rows run up the image (row 0 at the bottom, v0); writeImage writes the top row first, as PNG does, and a page that loads it with flipY sees uv (0, 0) at the bottom-left.',
    'The frame is in view coordinates: for view top, v is -z (north up), so a frame [x0, -z1, x1, -z0] shows x0..x1, z0..z1.',
    'Thickness counts surfaces: a closed tube is crossed twice. Give an attribute half the value on tubes to count them once.',
    'A tile wraps what crosses its edges, but only by one tile: keep pieces smaller than the frame.',
    'Big atlases of dense geometry take seconds to minutes (millions of triangles at 16 samples a texel); the result is cached.',
  ],
  cook(ctx, [src], s) {
    const [u0, v0, u1, v1] = s.frame;
    if (!(u1 > u0 && v1 > v0)) ctx.fail('setting_range', `frame must have u1 > u0 and v1 > v0, got ${JSON.stringify(s.frame)}.`);
    const [W, H] = s.res, [cols, rows] = s.mode === 'atlas' ? s.cells : [1, 1];
    if (![W, H, cols, rows].every(Number.isInteger)) ctx.fail('setting_type', `res and cells must be whole numbers, got res ${JSON.stringify(s.res)}, cells ${JSON.stringify(s.cells)}.`);
    if (W % cols || H % rows) ctx.fail('setting_range', `res ${W} x ${H} does not split into ${cols} x ${rows} cells.`, { hint: 'Make res a multiple of cells.' });
    const cw = W / cols, ch = H / rows;
    const known = new Set([...src.points.names(), ...src.prims.names()]);
    const want = [...s.layers], layersOut = [];
    for (const l of want) if (!BUILTIN.includes(l) && !known.has(l)) {
      const close = suggest(l, [...BUILTIN, ...known]);
      ctx.fail('missing_attribute', `layer '${l}' is neither a built-in layer nor an attribute of the input.`, { hint: `Built-in: ${BUILTIN.join(', ')}. Attributes: ${[...known].join(', ') || 'none'}.${close.length ? ` Did you mean ${close.join(' or ')}?` : ''}` });
    }
    for (const a of s.sums) if (!known.has(a)) ctx.fail('missing_attribute', `sums names '${a}', which the input does not have.`, { hint: `Attributes: ${[...known].join(', ') || 'none'}.` });
    const attrOf = name => {
      if (src.points.has(name)) { const a = src.points.get(name); if (a.type === 'str') ctx.fail('attribute_type', `'${name}' is a string attribute.`); return { at: 'point', size: a.size, data: a.data }; }
      const a = src.prims.get(name); if (a.type === 'str') ctx.fail('attribute_type', `'${name}' is a string attribute.`); return { at: 'prim', size: a.size, data: a.data };
    };
    // (the sheet it makes, every layer's texels, held to the node's limits before a cell is drawn)
    const chans = want.reduce((a, l) => a + (l === 'normal' ? 3 : BUILTIN.includes(l) ? 1 : attrOf(l).size), 0) + s.sums.length;
    plannedFits(ctx.limits, { values: W * H * chans }, `bake (${W} x ${H} texels, ${chans} channels)`);
    const { tri: tv, prim } = triangulate(src);
    // (its working arrays, a few numbers a triangle or a texel, on the node's account)
    const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'bake');
    const nt = prim.length, tris = mem.alloc(Uint32Array, nt * 3, "the triangles' corners");
    for (let i = 0; i < tv.length; i++) tris[i] = src.vertPoint[tv[i]];
    const P = src.pointCount ? src.P : new Float32Array(0), view = VIEWS[s.view], pts = toView(P, s.view);
    let dmin = Infinity; for (let i = 0; i < nt * 3; i++) dmin = Math.min(dmin, pts.D[tris[i]]);
    if (!Number.isFinite(dmin)) dmin = 0;
    // normals in view space
    let normal = null;
    if (want.includes('normal') || want.includes('occlusion')) {
      let N = null;
      if (src.points.has('N')) {
        const n = src.points.data('N', { type: 'f32', size: 3 }); N = mem.alloc(Float32Array, n.length, 'the normals in view space');
        for (let i = 0; i < n.length; i += 3) { N[i] = n[i] * view.u[0] + n[i + 1] * view.u[1] + n[i + 2] * view.u[2]; N[i + 1] = n[i] * view.v[0] + n[i + 1] * view.v[1] + n[i + 2] * view.v[2]; N[i + 2] = n[i] * view.d[0] + n[i + 1] * view.d[1] + n[i + 2] * view.d[2]; }
      }
      normal = want.includes('normal') ? { data: N, twoSided: s.twoSided } : null;
    }
    const channels = want.filter(l => !BUILTIN.includes(l)).map(l => ({ name: l, ...attrOf(l) }));
    const sums = [];
    if (want.includes('thickness')) sums.push({ name: 'thickness', ...(known.has(s.thicknessAttrib) ? attrOf(s.thicknessAttrib) : { at: 'point', data: null }) });
    for (const a of s.sums) { const A = attrOf(a); if (A.size !== 1) ctx.fail('attribute_size', `sums needs single values; '${a}' has ${A.size}.`); sums.push({ name: `${a}_sum`, ...A }); }
    // which cell each triangle goes to
    let cellOf = null, outside = 0;
    if (s.mode === 'atlas') {
      if (!known.has(s.cellAttrib)) ctx.fail('missing_attribute', `An atlas needs a cell for every piece: the input has no attribute '${s.cellAttrib}'.`, { hint: "Give each piece a prim attribute cell (0 = top-left), or name another with cellAttrib." });
      const c = attrOf(s.cellAttrib); cellOf = mem.alloc(Int32Array, nt, "the triangles' cells");
      for (let t = 0; t < nt; t++) { const v = c.at === 'prim' ? c.data[prim[t] * c.size] : c.data[tris[t * 3] * c.size]; cellOf[t] = Math.round(v); if (!(cellOf[t] >= 0 && cellOf[t] < cols * rows)) outside++; }
    }
    // (its work, before the first cell is drawn: WORK_LIMITS.bake): every triangle's box in samples as its cell clips it (a
    // tile's three images across, for its wrap), each cell's own (its triangles picked out, its tiles of samples: some
    // 16,384), every layer's texels, and occlusion's looks (each texel along every direction, and at every elevation with a
    // slab: six a look, each up to twelve steps)
    {
      const S = s.samples, SW = cw * S, SH = ch * S, sx = SW / (u1 - u0), sy = SH / (v1 - v0), wrap = s.mode === 'tile';
      const xlo = wrap ? -SW : 0, xhi = wrap ? 2 * SW : SW, ylo = wrap ? -SH : 0, yhi = wrap ? 2 * SH : SH, U = pts.U, V = pts.V;
      let boxes = 0;
      for (let t = 0; t < nt; t++) {
        if (cellOf && !(cellOf[t] >= 0 && cellOf[t] < cols * rows)) continue;
        const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
        const w = Math.min(xhi - 1, Math.floor((Math.max(U[a], U[b], U[c]) - u0) * sx - 0.5)) - Math.max(xlo, Math.ceil((Math.min(U[a], U[b], U[c]) - u0) * sx - 0.5)) + 1;
        const h = Math.min(yhi - 1, Math.floor((Math.max(V[a], V[b], V[c]) - v0) * sy - 0.5)) - Math.max(ylo, Math.ceil((Math.min(V[a], V[b], V[c]) - v0) * sy - 0.5)) + 1;
        if (w > 0 && h > 0) boxes += w * h;
      }
      const looks = want.includes('occlusion') ? (s.occlusion.dirs ?? 16) * ((s.occlusion.slab ?? 0) > 0 ? 1 + (s.occlusion.elevations ?? 8) : 1) : 0;
      plannedWork(ctx.limits, 'bake', boxes + cols * rows * ((cellOf ? 2 * nt : 0) + 16384) + W * H * (chans + 8 + 6 * looks), { where: 'bake', product: `samples (${boxes} in the triangles' boxes at ${S} x ${S} a texel, ${cols * rows} cells, ${W} x ${H} texels of ${chans} channels${looks ? `, ${looks} occlusion looks a texel` : ''})`, ask: 'Fewer samples, cells, texels or occlusion dirs and elevations, or fewer or smaller triangles' });
    }
    const field = new Field({ kind: 'atlas', dims: [W, H], origin: [u0, v0, 0], dx: (u1 - u0) / cw });
    const alpha = field.addLayer('alpha'), coverage = [];
    const texel = [(u1 - u0) / cw, (v1 - v0) / ch];
    const occR = (s.occlusion.radius ?? (u1 - u0) / 20) / texel[0];
    for (let c = 0; c < cols * rows; c++) {
      let sel = tris, selPrim = prim;
      if (cellOf) {
        let m = 0; for (let t = 0; t < nt; t++) if (cellOf[t] === c) m++;
        sel = mem.alloc(Uint32Array, m * 3, "a cell's triangles"); selPrim = mem.alloc(Uint32Array, m, "a cell's triangles' prims"); m = 0;
        for (let t = 0; t < nt; t++) if (cellOf[t] === c) { sel[m * 3] = tris[t * 3]; sel[m * 3 + 1] = tris[t * 3 + 1]; sel[m * 3 + 2] = tris[t * 3 + 2]; selPrim[m++] = prim[t]; }
      }
      const r = rasterize({ pts, tris: sel, triPrim: selPrim, frame: s.frame, w: cw, h: ch, samples: s.samples, wrap: s.mode === 'tile', channels, normal, height: want.includes('height') || want.includes('occlusion'), sums });
      const a = r.alpha;
      if (r.layers.has('height')) { const hl = r.layers.get('height'); for (let i = 0; i < hl.length; i++) if (!(a[i] > 0)) hl[i] = dmin; }
      if (want.includes('occlusion')) r.layers.set('occlusion', occlusion(r.layers.get('height'), a, cw, ch, { radius: occR, dirs: s.occlusion.dirs ?? 16, texel, wrap: s.mode === 'tile', slab: s.occlusion.slab ?? 0, elevations: s.occlusion.elevations ?? 8 }));
      if (!want.includes('height')) r.layers.delete('height');
      if (s.dilate) { const wt = mem.alloc(Float32Array, a.length, "a cell's weights"); for (let i = 0; i < a.length; i++) wt[i] = a[i] >= 0.05 ? a[i] : 0; for (const [k, l] of r.layers) r.layers.set(k, dilate(l, wt, cw, ch)); }
      // into the sheet: cell column c % cols, row floor(c / cols) from the top (field rows run up)
      const ox = (c % cols) * cw, oy = (rows - 1 - Math.floor(c / cols)) * ch;
      const put = (name, d) => { const L = field.layers.get(name) ?? field.addLayer(name); for (let y = 0; y < ch; y++) L.set(d.subarray(y * cw, (y + 1) * cw), (oy + y) * W + ox); };
      put('alpha', a);
      for (const [k, l] of r.layers) put(k, l);
      let full = 0; for (let i = 0; i < a.length; i++) if (a[i] > 0.5) full++;
      coverage.push(+(full / a.length).toFixed(4));
    }
    // vector channels: name_0.. -> name_x.. (Cd_r..)
    for (const c of channels) if (c.size > 1) { const names = comp(c.name, c.size); for (let k = 0; k < c.size; k++) { const d = field.layers.get(`${c.name}_${k}`); field.layers.delete(`${c.name}_${k}`); field.layers.set(names[k], d); } }
    if (!want.includes('alpha')) field.layers.delete('alpha');
    for (const k of field.layers.keys()) layersOut.push(k);
    const g = new Geometry();
    g.fields.set(s.name, field);
    g.detail.bake = { view: s.view, mode: s.mode, frame: s.frame, res: [W, H], cells: [cols, rows], samples: s.samples, texel, layers: layersOut, coverage, triangles: nt, ...(outside ? { outside } : {}) };
    return g;
  },
};

export default [bake];
