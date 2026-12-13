// bevel: round or chamfer chosen edges of a polygon mesh (src/geo/bevel.js does the work). Self-contained: this file and the
// geometry modules it imports.
import { bevel as bevelMesh } from '../geo/bevel.js';

const bevel = {
  name: 'bevel', version: 4, category: 'modify',
  summary: 'Bevel or chamfer edges: each chosen edge becomes a strip of faces following a profile (round, chamfer, square or concave cove), `width` in from it on both faces; where three chosen edges meet the corner is a clean patch (a rounded box corner), where one ends it slides out along its neighbours. Edges by angle or by an expression. Where two features are closer than twice the width (a hole by a slot, the teeth of a wheel) each bevel stops short of the middle between them and eases back to full width along its strip. Smooth corner normals across the bevel, sharp across the rest.',
  inputs: { min: 1, max: 1, doc: 'A closed polygon mesh is best (a box, an extrusion, a boolean result). On a mesh with borders, a point on the border can end one chosen edge, not more.' },
  settings: {
    width: { type: 'number', default: 0.05, min: 0, doc: 'How far the bevel reaches into each face from the edge (m), measured across the face.' },
    segments: { type: 'int', default: 3, min: 1, max: 64, doc: 'Faces across the bevel. 1 is a chamfer (one flat face).' },
    profile: { type: 'number', default: 0.5, min: 0, max: 1, doc: '0.5 round (a quarter circle where the faces meet square); 0.25 straight (a chamfer however many segments); toward 1 squarer; toward 0 a concave cove.' },
    angle: { type: 'number', default: 30, min: 0, max: 180, doc: 'Edges whose faces turn more than this many degrees are bevelled (when edges is empty).' },
    edges: { type: 'string', default: '', doc: "Choose edges by an expression instead: over P (midpoint), angle (degrees), convex (+1/-1/0), length, open, faces, point attributes (mean of the ends) and vertex attributes (a value on a vertex marks the polygon side that starts there), e.g. 'angle > 30 && convex > 0', 'bevel > 0', 'P.y > 0.99'." },
    clamp: { type: 'enum', values: ['local', 'global', 'off'], default: 'local', doc: "Where the bevel would make faces overlap (a short edge, a sharp angle, another feature closer than twice the width): 'local' holds back only the points that must be, easing the narrowing along each strip (no notch: at most half a metre of width a metre along it, and neither face's side more than 1.5 times the other's), 'global' narrows the whole bevel to the widest that fits everywhere, 'off' makes it an error that names that width. detail.bevel.narrowed counts the points held back, proximity those held back by a nearby feature." },
    smoothAngle: { type: 'number', default: 30, min: 0, max: 180, doc: 'Corner normals (vertex N) are shared across edges that turn less than this and inside the bevel, and kept sharp across the rest.' },
  },
  reads: ['P', 'polygons', '(attributes named in edges)'],
  writes: ['P', 'polygons', 'vertex N (corner normals)', 'prim bevel (i32: 0 the original faces, 1 bevel strips, 2 corner patches, 3 end caps)', 'detail.bevel (edges, width, narrowed, narrowest, maxWidth, proximity, tapered, separated, split, dissolved, merged, untangled, turned, ...)'],
  example: "g.bevel('rounded', part, { width: 0.02, segments: 4, angle: 40 })",
  pitfalls: [
    'Flat faces come out flat and whole: never folded over each other or twisted, also where a face is lower than the bevel is wide (a sharp edge that is not chosen stops it) or bends round a crease that is not chosen. Faces the input brought folded (a remesh can leave some) are left as they are.',
    'Bevel before uv: the bevel adds faces the unwrap must see.',
    'Points split along edges (a mesh whose faces have their own points) have no shared edges to bevel: weld them first (boolean with one input welds coincident points).',
    'Width is clamped so bevels do not overlap: along an edge both ends share its length; near another bevelled feature each side stops just short of the middle (detail.bevel.proximity), and long edges near one are split at its points first (split) so they narrow only there. detail.bevel.narrowed (points held back), narrowest and maxWidth (the widest that fits everywhere) say how much.',
    'Booleans leave points in the middle of straight edges (where they cut a face that was a fan of triangles) and pairs of points nanometres apart (where two cuts nearly meet, as the edge of a blank and of a cutter). Edges at a bevelled point shorter than a tenth of the width are merged first (detail.bevel.merged), and in-line points closer than a few widths to a corner dissolved (dissolved), so neither pinches the bevel nor shows. Short edges with a real corner at each end (a remnant a cutter grazed) still narrow it there, eased along the strip.',
    'Normals come out as a vertex attribute N (one per corner): render reads it, and export writes it exactly, splitting points only where their corners\' normals differ.',
  ],
  cook(ctx, [src], s) {
    if (!src.primCount) ctx.fail('bad_input', 'bevel needs polygons.');
    const { geometry, detail } = bevelMesh(src, s, { node: ctx.node, op: 'bevel' });
    geometry.detail.bevel = detail;
    return geometry;
  },
};

export default [bevel];
