// uv: unwrap a mesh into texture coordinates (src/geo/uvunwrap.js does the work): seams by angle, curvature and your own
// marks, a conformal flattening per chart (least-squares conformal maps), packed into the unit square with padding, turned
// to fit, at one texel density. Self-contained: everything this op needs is in this file and the geometry modules it imports.
import { unwrap } from '../geo/uvunwrap.js';
import { nodeMemory, plannedFits } from '../geo/limits.js';

const uv = {
  name: 'uv', version: 4, category: 'modify',
  summary: 'Unwrap a mesh into texture coordinates: seams where edges turn sharply, where the surface curves too much to lie flat, and wherever you mark them, never through a flat face (a flat face of a boolean or bevel result stays whole in one chart, holes and all, laid flat exactly); each chart flattened conformally (least-squares conformal maps), then packed into the unit square with padding, turned to fit, into the holes of other charts, at one texel density. Reports angle and area distortion and how full the square is.',
  inputs: { min: 1, max: 1, doc: 'A polygon mesh (triangles, quads or other convex polygons). Run it after boolean and bevel, which change the surface.' },
  settings: {
    angle: { type: 'number', default: 60, min: 0, max: 180, doc: 'Edges whose faces turn more than this many degrees are seams (a box: its 12 edges; a 32-sided cylinder: only its rims).' },
    seams: { type: 'string', default: '', doc: "More seams: an expression over the edges, e.g. 'seam > 0' (a vertex attribute marks the side that starts at that vertex; either side marks the edge), 'P.y < 0.01', 'angle > 20 && convex < 0'. Edge attributes: P (midpoint), angle (degrees), convex (+1/-1/0), length, open, faces, and the mesh's point attributes (mean of the two ends) and vertex attributes." },
    curvature: { type: 'number', default: 2, min: 0.05, doc: 'The most Gaussian curvature one chart may hold, in steradians (the angle defect summed over its inner points). Flat and rolled surfaces hold none and unroll whole; a sphere holds 4 pi, so 2 cuts it into eight charts (each stretched up to about 1.5 times in area from middle to edge). Lower: less stretch, more seams.' },
    resolution: { type: 'int', default: 1024, min: 16, max: 16384, doc: 'The texture size (texels a side) the padding and texel density refer to.' },
    padding: { type: 'number', default: 4, min: 0, max: 256, doc: 'Texels kept clear round every chart, at that resolution (so mipmaps and filtering do not bleed between charts).' },
    texelDensity: { type: 'number', default: 0, min: 0, doc: 'Texels a metre at that resolution. 0: the largest that fits the square. Too large to fit is an error that names the largest that does.' },
    rotate: { type: 'bool', default: true, doc: 'Turn charts to their smallest bounding rectangle, and by quarter turns while packing (fills the square better).' },
    output: { type: 'enum', values: ['point', 'vertex'], default: 'point', doc: "'point': points are split along seams and uv is a point attribute (what export, render and pages read). 'vertex': points stay shared (the mesh stays closed) and uv is a vertex attribute." },
    name: { type: 'string', default: 'uv', doc: 'Name of the uv attribute written.' },
  },
  reads: ['P', 'polygons', '(attributes named in seams)'],
  writes: ['uv (point or vertex, f32x2)', 'prim chart (i32: which chart, -1 for none)', 'detail.uv'],
  example: "g.uv('unwrapped', part, { angle: 50, padding: 4, resolution: 2048 })",
  pitfalls: [
    "Points split by 'point' output make the mesh open along the seams: run boolean, bevel, remesh and sdf before uv, not after.",
    'Seams come from the polygons: points that are already split (a mesh with split normals) are seams whatever the settings.',
    'Polygons should be convex (non-convex ones are cut by ear clipping first); open polylines and loose points get uv (0, 0).',
    'detail.uv.distortion.area compares texel density across the whole mesh: 1 is even; detail.uv.pack.efficiency is the share of the square the charts cover (padding and the gaps between charts are the rest).',
    'detail.uv.pack.overlapTexels counts texels covered twice; detail.uv.pack.overlap splits them into betweenCharts (a packing fault) and withinCharts (a chart over itself: almost always faces of the input lying over each other in one plane, or a polygon twisted across itself, which no unwrap can lay flat: fix them where they are made).',
    'Hard surface: a flat face (a planar cluster) is never cut; one with holes, or wide beside its bevels, is a chart of its own, an exact similarity of its plane, so a texture drawn for it (a dial, a label) lines up (detail.uv.flatFaces counts them). A bevel\'s rows and the wall between them round an edge are charted as bands, strips laid out row by row as long as fits the square (detail.uv.bands); small charts left over are joined to a neighbour where the two lie flat together (detail.uv.merged). Every one is held to the stretch the curvature budget allows: round a tight curve (a wheel\'s tooth tips) a band splits into its bevel and its wall; a larger curvature lets more stretch and so fewer, longer charts.',
    'Very many charts (over about 1,500) are packed by the skyline alone (no filling of holes), and at 1024 texels each needs its padding round it: unwrap parts separately, or raise resolution.',
  ],
  cook(ctx, [src], s) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(s.name)) ctx.fail('setting_type', `uv name must be an attribute name, got '${s.name}'.`);
    const r = unwrap(src, s, { node: ctx.node, op: 'uv' });
    let g;
    if (s.output === 'vertex') {
      g = src.clone();
      g.verts.delete(s.name);
      g.verts.set(s.name, 'f32', 2, r.uv);
    } else {
      // one point per chart point: corners that share a root share a point; everything else keeps its own
      const n = src.pointCount, idOf = new Map(), from = [], vp = new Uint32Array(src.vertCount), U = [];
      for (let v = 0; v < src.vertCount; v++) {
        const key = r.root[v] >= 0 ? r.root[v] : -1 - src.vertPoint[v];
        let id = idOf.get(key);
        if (id === undefined) { id = from.length; idOf.set(key, id); from.push(src.vertPoint[v]); U.push(r.root[v] >= 0 ? r.uv[v * 2] : 0, r.root[v] >= 0 ? r.uv[v * 2 + 1] : 0); }
        vp[v] = id;
      }
      // loose points (on no polygon) stay too
      const used = (ctx.alloc ? ctx : nodeMemory(ctx.limits, 'uv')).alloc(Uint8Array, n, 'the points used'); for (let v = 0; v < src.vertCount; v++) used[src.vertPoint[v]] = 1;
      for (let i = 0; i < n; i++) if (!used[i]) { from.push(i); U.push(0, 0); }
      // (the points it comes out with, each with every point attribute of the input and the uv, and what the vertices and
      // prims keep, held to the node's limits before the copy is made)
      let size = 2, kept = r.chart.length;
      for (const a of src.points.map.values()) if (a.name !== s.name) size += a.size;
      for (const a of src.verts.map.values()) if (a.name !== s.name) kept += a.data.length;
      for (const a of src.prims.map.values()) if (a.name !== 'chart') kept += a.data.length;
      plannedFits(ctx.limits, { points: from.length, values: from.length * size + kept }, `uv (${from.length} points, one a chart corner, ${size} values each)`);
      g = src.clone();
      g.points = src.points.select(from);
      g.points.delete(s.name);
      g.points.set(s.name, 'f32', 2, Float32Array.from(U));
      g.vertPoint = vp;
      if (g.verts.has(s.name)) g.verts.delete(s.name);
    }
    g.prims.delete('chart');
    g.prims.set('chart', 'i32', 1, r.chart);
    g.detail.uv = { ...r.detail, output: s.output, attribute: s.name };
    return g;
  },
};

export default [uv];
