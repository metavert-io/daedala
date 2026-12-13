// boolean: union, difference and intersection of closed meshes through Manifold (manifold-3d, exact and robust; see
// src/geo/manifold.js). Self-contained: this file and the geometry modules it imports.
import { loadManifold, toManifold, fromManifold, layoutOf, MANIFOLD_VERSION } from '../geo/manifold.js';
import { mergeCoplanar } from '../geo/coplanar.js';

const boolean = {
  name: 'boolean', version: 2, category: 'modify',
  summary: 'Union, difference or intersection of closed meshes, exact and robust (Manifold): coplanar faces, shared edges and solids that only touch still give a closed, manifold result. Attributes ride along: point and vertex attributes (uv, N, Cd...) carried onto the new faces from the input each came from, prim attributes (materials, parts) copied, and a prim attribute operand saying which input every face came from.',
  inputs: { min: 1, max: Infinity, doc: "Closed meshes, in an array: g.boolean(name, [a, b, c], { operation }). union: all of them together; difference: the first minus all the rest; intersection: what they all share. One input on its own comes back cleaned (triangles, welded, manifold)." },
  settings: {
    operation: { type: 'enum', values: ['union', 'difference', 'intersection'], default: 'union', doc: "'union' (A + B), 'difference' (A - B - C ...), 'intersection' (A & B)." },
    weld: { type: 'number', default: 0, min: 0, doc: 'Join points closer than this (m) along open edges first, so meshes whose points were split along edges (split normals, stones with split_points) close up. 0: only points that coincide.' },
    polygons: { type: 'bool', default: false, doc: "true: flat faces come back as convex polygons (neighbouring triangles in one plane with the same attributes merged, Hertel-Mehlhorn: usually one or two polygons a face) instead of fans of slivers; the same points and surface, still closed. Better for bevel, uv and remesh after it. false: all triangles, as Manifold gives them." },
    split: { type: 'bool', default: false, doc: "false: points stay welded (the result is closed: bevel, remesh and another boolean can follow); a point on the seam between two inputs takes one input's point attributes. true: points are split where the inputs' point attributes disagree (uv and N exact on both sides, for rendering), and the mesh is open along those seams." },
  },
  reads: ['P', 'polygons', '(numeric point, vertex and prim attributes)'],
  writes: ['triangles (or convex polygons with polygons: true)', '(the inputs\' attributes)', 'prim operand (i32: which input the face came from)', 'detail.boolean'],
  keyExtra: () => `manifold-3d@${MANIFOLD_VERSION}`,
  example: "g.boolean('drilled', [plate, hole1, hole2], { operation: 'difference' })",
  pitfalls: [
    'Inputs must be closed and face outward (counter-clockwise seen from outside); an open or inward-facing input is an error naming it.',
    'One input made of several closed pieces (a set of cutters made in one go) is taken as their union: pieces that overlap are joined first (detail.boolean.joined says how many), so they cut cleanly instead of leaving folded sheets where they pass through each other. A hollow (an inner shell facing inward) stays as it is.',
    'The result is all triangles unless polygons is true; flat faces stay flat (their triangles share the source prim\'s attributes). Give polygons: true before bevel and uv: whole faces bevel and unwrap more cleanly than fans of slivers.',
    'Unwrap (uv) after booleans: new faces carry interpolated uvs from their input, which do not make a good unwrap of the result.',
    'An empty result (a difference that removes everything, an intersection of things apart) is an empty geometry, with detail.boolean.empty true.',
  ],
  async cook(ctx, inputs, s) {
    const wasm = await loadManifold(), where = { node: ctx.node, op: 'boolean' }, t0 = performance.now();
    const layout = layoutOf(inputs, where), id0 = wasm.Manifold.reserveIDs(inputs.length);
    const sources = [], parts = [], stats = {};
    let base = 0;
    try {
      for (let k = 0; k < inputs.length; k++) {
        sources.push({ g: inputs[k], faceBase: base });
        parts.push(toManifold(wasm, inputs[k], layout, { faceBase: base, runId: id0 + k, weld: s.weld, index: k, where, stats }));
        base += inputs[k].primCount;
      }
      const vols = parts.map(m => m.volume());
      const { Manifold } = wasm;
      const res = parts.length === 1 ? parts[0] : s.operation === 'union' ? Manifold.union(parts) : s.operation === 'difference' ? Manifold.difference(parts) : Manifold.intersection(parts);
      const status = res.status();
      if (status !== 'NoError') ctx.fail('boolean_failed', `Manifold could not compute the ${s.operation}: ${status}.`, { hint: 'Check the inputs with `daedala inspect` (mesh.openEdges, mesh.nonManifoldEdges).' });
      let g = fromManifold(res, layout, sources, { split: s.split, where });
      const tris = g.primCount;
      let merge = null;
      if (s.polygons && g.primCount) ({ g, detail: merge } = mergeCoplanar(g));
      g.detail = structuredClone(inputs[0].detail);
      const parts2 = res.decompose(), components = parts2.length; for (const p of parts2) p.delete();
      g.detail.boolean = {
        operation: s.operation, inputs: inputs.length, inputVolumes: vols.map(v => +v.toPrecision(9)),
        triangles: tris, ...(merge ? { polygons: merge.after, largestPolygon: merge.largest } : {}), points: g.pointCount, volume: +res.volume().toPrecision(9), area: +res.surfaceArea().toPrecision(9),
        genus: res.isEmpty() ? 0 : res.genus(), components, empty: res.isEmpty(),
        ...(stats.overlapping ? { joined: { inputs: stats.overlapping, pieces: stats.pieces } } : {}),
        ms: +(performance.now() - t0).toFixed(1), library: `manifold-3d ${MANIFOLD_VERSION}`,
      };
      if (res !== parts[0]) res.delete();
      return g;
    } finally {
      for (const m of parts) m.delete();
    }
  },
};

export default [boolean];
