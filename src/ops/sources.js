// Ops that make geometry from nothing.
import { Geometry } from '../geo/geometry.js';
import { fail } from '../errors.js';
import { nodeMemory, plannedFits } from '../geo/limits.js';
import * as SH from './shapes.js';

const grid = {
  name: 'grid', version: 1, category: 'source',
  summary: 'A flat rectangular grid of quads in the XZ plane (Y up), with uv.',
  inputs: { min: 0, max: 0 },
  settings: {
    size: { type: 'vec2', default: [10, 10], min: 0, doc: 'Width along X and depth along Z, in metres.' },
    rows: { type: 'int', default: 10, min: 1, max: 4096, doc: 'Quads along Z.' },
    cols: { type: 'int', default: 10, min: 1, max: 4096, doc: 'Quads along X.' },
    center: { type: 'vec3', default: [0, 0, 0], doc: 'Centre of the grid.' },
  },
  writes: ['P', 'uv'],
  example: "g.grid('ground', { size: [20, 20], rows: 80, cols: 80 })",
  cook(ctx, _, s) {
    // (what it makes, held to the node's limits before it is allocated: a cook's own limits may be far below the settings' maxima)
    plannedFits(ctx.limits, { points: (s.cols + 1) * (s.rows + 1), prims: s.rows * s.cols, vertices: 4 * s.rows * s.cols, values: 5 * (s.cols + 1) * (s.rows + 1) }, `grid (${s.cols} x ${s.rows})`);
    const [W, D] = s.size, nx = s.cols + 1, nz = s.rows + 1, P = new Float32Array(nx * nz * 3), uv = new Float32Array(nx * nz * 2);
    for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
      const i = z * nx + x, u = x / s.cols, v = z / s.rows;
      P[i * 3] = s.center[0] + (u - 0.5) * W; P[i * 3 + 1] = s.center[1]; P[i * 3 + 2] = s.center[2] + (v - 0.5) * D;
      uv[i * 2] = u; uv[i * 2 + 1] = v;
    }
    const g = Geometry.fromPositions(P);
    g.points.set('uv', 'f32', 2, uv);
    const polys = [];
    for (let z = 0; z < s.rows; z++) for (let x = 0; x < s.cols; x++) { const a = z * nx + x; polys.push([a, a + nx, a + nx + 1, a + 1]); }   // counter-clockwise seen from +Y
    return g.setPolys(polys);
  },
};

const box = {
  name: 'box', version: 1, category: 'source',
  summary: 'A closed box made of quads (points shared at edges, so it is watertight).',
  inputs: { min: 0, max: 0 },
  settings: {
    size: { type: 'vec3', default: [1, 1, 1], min: 0, doc: 'Size along X, Y, Z.' },
    center: { type: 'vec3', default: [0, 0, 0] },
    divisions: { type: 'int', default: 1, min: 1, max: 256, doc: 'Quads along each edge of each face.' },
  },
  writes: ['P'],
  example: "g.box('crate', { size: [1, 1, 1], center: [0, 0.5, 0] })",
  cook(ctx, _, s) {
    const d = s.divisions, ids = new Map(), P = [];
    // (six faces of d x d quads, their points shared along the edges)
    const points = 6 * (d - 1) ** 2 + 12 * (d - 1) + 8;
    plannedFits(ctx.limits, { points, prims: 6 * d * d, vertices: 24 * d * d, values: 3 * points }, `box (${d} divisions)`);
    const pt = (i, j, k) => {
      const key = (i * (d + 1) + j) * (d + 1) + k;
      let id = ids.get(key);
      if (id === undefined) { id = P.length / 3; ids.set(key, id); P.push(s.center[0] + (i / d - 0.5) * s.size[0], s.center[1] + (j / d - 0.5) * s.size[1], s.center[2] + (k / d - 0.5) * s.size[2]); }
      return id;
    };
    // each face: a fixed axis at 0 or d, two running axes, wound counter-clockwise seen from outside
    const faces = [[0, d, 1, 2, false], [0, 0, 1, 2, true], [1, d, 2, 0, false], [1, 0, 2, 0, true], [2, d, 0, 1, false], [2, 0, 0, 1, true]];
    const polys = [];
    for (const [ax, at, a1, a2, flip] of faces) {
      for (let u = 0; u < d; u++) for (let v = 0; v < d; v++) {
        const c = (uu, vv) => { const q = [0, 0, 0]; q[ax] = at; q[a1] = uu; q[a2] = vv; return pt(q[0], q[1], q[2]); };
        const quad = [c(u, v), c(u + 1, v), c(u + 1, v + 1), c(u, v + 1)];
        polys.push(flip ? quad.reverse() : quad);
      }
    }
    return Geometry.fromPositions(new Float32Array(P)).setPolys(polys);
  },
};

const sphere = {
  name: 'sphere', version: 1, category: 'source',
  summary: 'A closed UV sphere: quads, with triangles at the poles. Point normals N point outward.',
  inputs: { min: 0, max: 0 },
  settings: {
    radius: { type: 'number', default: 1, min: 0 },
    center: { type: 'vec3', default: [0, 0, 0] },
    rows: { type: 'int', default: 16, min: 2, max: 2048, doc: 'Bands from pole to pole.' },
    cols: { type: 'int', default: 32, min: 3, max: 4096, doc: 'Segments around.' },
  },
  writes: ['P', 'N'],
  example: "g.sphere('ball', { radius: 0.5, center: [0, 0.5, 0] })",
  cook(ctx, _, s) {
    const { rows, cols, radius: r } = s, P = [], N = [];
    // (a ring of cols points between each two bands, and the poles; quads between the rings, triangles at the poles)
    const points = (rows - 1) * cols + 2;
    plannedFits(ctx.limits, { points, prims: rows * cols, vertices: 4 * rows * cols - 2 * cols, values: 6 * points }, `sphere (${rows} x ${cols})`);
    const add = (x, y, z) => { P.push(s.center[0] + x * r, s.center[1] + y * r, s.center[2] + z * r); N.push(x, y, z); return P.length / 3 - 1; };
    const top = add(0, 1, 0), ring = [];
    for (let i = 1; i < rows; i++) {
      const th = Math.PI * i / rows, row = [];
      for (let j = 0; j < cols; j++) { const ph = 2 * Math.PI * j / cols; row.push(add(Math.sin(th) * Math.cos(ph), Math.cos(th), -Math.sin(th) * Math.sin(ph))); }
      ring.push(row);
    }
    const bot = add(0, -1, 0), polys = [];
    for (let j = 0; j < cols; j++) polys.push([top, ring[0][j], ring[0][(j + 1) % cols]]);
    for (let i = 0; i + 1 < ring.length; i++) for (let j = 0; j < cols; j++) { const j1 = (j + 1) % cols; polys.push([ring[i][j], ring[i + 1][j], ring[i + 1][j1], ring[i][j1]]); }
    const last = ring[ring.length - 1];
    for (let j = 0; j < cols; j++) polys.push([bot, last[(j + 1) % cols], last[j]]);
    const g = Geometry.fromPositions(new Float32Array(P));
    g.points.set('N', 'f32', 3, new Float32Array(N));
    return g.setPolys(polys);
  },
};

const line = {
  name: 'line', version: 1, category: 'source',
  summary: 'One polyline: through the given points, or a straight line from `from` to `to` in `segments` pieces.',
  inputs: { min: 0, max: 0 },
  settings: {
    points: { type: 'array', default: undefined, doc: 'Points as [[x, y, z], ...]. Overrides from/to.', check: (v, key, op, node) => { if (v.length < 2 || !v.every(p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite))) fail('setting_type', `line setting 'points' must be at least two [x, y, z] arrays (node '${node}').`, { node, op: 'line' }); return v.map(p => p.slice()); } },
    from: { type: 'vec3', default: [0, 0, 0] },
    to: { type: 'vec3', default: [0, 1, 0] },
    segments: { type: 'int', default: 1, min: 1, max: 1e6 },
    closed: { type: 'bool', default: false, doc: 'Join the last point back to the first (still a curve, not a filled polygon).' },
  },
  writes: ['P'],
  example: "g.line('trunk', { points: [[0, 0, 0], [0.1, 1, 0], [0, 2, 0.1]] })",
  cook(ctx, _, s) {
    const n = s.points ? s.points.length : s.segments + 1;
    plannedFits(ctx.limits, { points: n, prims: 1, vertices: n + (s.closed ? 1 : 0), values: 3 * n }, `line (${n} points)`);
    let pts = s.points;
    if (!pts) {
      // (its points, three numbers each, and their flat copy and the polyline's list, on the node's account)
      const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'line');
      mem.reserve(14 * n, "the line's points (three numbers each, their flat copy and the polyline's list)");
      pts = mem.alloc(Array, n, "the line's points");
      for (let i = 0; i < n; i++) pts[i] = s.from.map((a, c) => a + (s.to[c] - a) * i / s.segments);
    }
    const g = Geometry.fromPositions(new Float32Array(pts.flat()));
    const idx = pts.map((_, i) => i);
    if (s.closed) idx.push(0);
    return g.setPolys([idx], false);
  },
};

const points = {
  name: 'points', version: 1, category: 'source',
  summary: 'Points placed from a list, with optional float attributes per point (a readable way to bring a layout plan in).',
  inputs: { min: 0, max: 0 },
  settings: {
    positions: { type: 'array', required: true, doc: 'Positions as [[x, y, z], ...].', check: (v, key, op, node) => { if (!v.every(p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite))) fail('setting_type', `points setting 'positions' must be [x, y, z] arrays (node '${node}').`, { node, op: 'points' }); return v.map(p => p.slice()); } },
    attribs: { type: 'object', check: SH.shaped(SH.record(SH.listOf(SH.either(SH.num(), SH.listOf(SH.num(), 16)), 1 << 24), 64)), default: {}, doc: 'Per-point float attributes: { name: [v0, v1, ...] } or { name: [[a, b], ...] } for vectors. One entry per point.' },
  },
  writes: ['P', '(your attribs)'],
  example: "g.points('lanterns', { positions: [[1, 0, 2], [-3, 0, 1]], attribs: { height: [1.2, 0.9] } })",
  cook(ctx, _, s) {
    const n = s.positions.length, g = Geometry.fromPositions(new Float32Array(s.positions.flat()));
    for (const [name, vals] of Object.entries(s.attribs)) {
      if (!Array.isArray(vals) || vals.length !== n) ctx.fail('attribute_length', `Attribute '${name}' has ${Array.isArray(vals) ? vals.length : 'no'} values for ${n} points.`);
      const size = Array.isArray(vals[0]) ? vals[0].length : 1, flat = size === 1 ? vals : vals.flat();
      if (!flat.every(Number.isFinite) || flat.length !== n * size) ctx.fail('setting_type', `Attribute '${name}' must hold finite numbers, ${size} per point.`);
      g.points.set(name, 'f32', size, new Float32Array(flat));
    }
    return g;
  },
};

export default [grid, box, sphere, line, points];
