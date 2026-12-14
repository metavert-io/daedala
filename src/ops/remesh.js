// remesh: an even mesh over the same surface (src/geo/remesh.js), by isotropic remeshing that keeps sharp features, or through
// a signed-distance volume (the sdf op) and marching tetrahedra. Self-contained: this file and the modules it imports.
import { Geometry } from '../geo/geometry.js';
import { meshEdges, polyTriangles } from '../geo/edges.js';
import { isotropic, marchingTets } from '../geo/remesh.js';
import { nearestTo, hausdorff } from '../geo/nearest.js';
import { smoothMesh } from '../geo/trimesh.js';
import { cornerNormals } from '../geo/bevel.js';
import { GEO_LIMITS, plannedFits } from '../geo/limits.js';
import sdfOps from './sdf.js';

const sdfOp = sdfOps.find(o => o.name === 'sdf');

const remesh = {
  name: 'remesh', version: 2, category: 'modify',
  summary: "Rebuild a mesh as even triangles over the same surface. 'isotropic': edges split, collapsed and flipped toward edgeLength and valence 6, points relaxed along the surface and put back on it; sharp edges and corners kept exactly. 'voxel': the mesh turned into a signed-distance volume and back into a surface (marching tetrahedra), then smoothed: closes holes, merges overlapping parts, grows or shrinks by offset; any mesh in, one closed surface out. Reports edge lengths, valence, triangle quality and the distance to the original.",
  inputs: { min: 1, max: 1, doc: "A polygon mesh. 'isotropic' keeps its topology (holes stay holes, borders stay borders); 'voxel' needs it closed enough to tell inside from outside." },
  settings: {
    mode: { type: 'enum', values: ['isotropic', 'voxel'], default: 'isotropic', doc: "'isotropic': even triangles over the same surface, sharp features kept. 'voxel': through a signed-distance volume (closed, one surface, features rounded at the voxel size)." },
    edgeLength: { type: 'number', default: 0, min: 0, doc: "Target edge length (m). 0: the input's mean edge length (isotropic) or the voxel size (voxel)." },
    iterations: { type: 'int', default: 5, min: 0, max: 100, doc: "Passes of split, collapse, flip and relax. In voxel mode, the passes that even out the raw marching-tetrahedra triangles (0: leave them as they come)." },
    featureAngle: { type: 'number', default: 40, min: 0, max: 180, doc: 'Edges turning more than this many degrees are sharp features (with the borders): never flipped, their points moved only along them, corners never moved.' },
    voxel: { type: 'number', default: 0, min: 0, doc: "Voxel mode: the volume's cell size (m). 0: a 96th of the input's largest side. Detail finer than a cell or two is smoothed away; time and memory grow with (size / voxel)^3." },
    offset: { type: 'number', default: 0, doc: 'Voxel mode: grow the surface outward by this much (m), or shrink it with a negative value.' },
    smooth: { type: 'int', default: 4, min: 0, max: 200, doc: "Voxel mode: Taubin smoothing passes on the raw surface (keeps its size), before evening it out." },
    measure: { type: 'bool', default: true, doc: 'Measure the two-way (Hausdorff) distance between the result and the input into detail.remesh.distance.' },
  },
  reads: ['P', 'polygons', '(float point attributes, carried over)'],
  writes: ['P', 'triangles', 'vertex N (corner normals, sharp across features)', '(float point attributes, interpolated from the nearest point of the input)', 'detail.remesh'],
  example: "g.remesh('even', part, { edgeLength: 0.02, featureAngle: 40 })  or  g.remesh('solid', [scan], { mode: 'voxel', voxel: 0.01 })",
  pitfalls: [
    'Isotropic: a target much shorter than the input\'s edges multiplies the triangles (4/3 of the area over edgeLength^2 squared, roughly area / (0.43 edgeLength^2)).',
    'Voxel: sharp edges come out rounded at about the voxel size; thin walls under two voxels may vanish. Inside and outside are decided by ray parity for each separate piece (up to 32 pieces; overlapping pieces make their union): each piece must be closed.',
    'Vertex and prim attributes are dropped; uv especially: unwrap after remeshing.',
  ],
  cook(ctx, [src], s) {
    const t0 = performance.now();
    const E = meshEdges(src), { tri } = polyTriangles(src, E);
    if (!tri.length) ctx.fail('bad_input', 'remesh needs closed polygons.');
    const P0 = Float64Array.from(src.P), T0 = Int32Array.from(tri, v => src.vertPoint[v]);
    const limits = ctx.limits ?? GEO_LIMITS;
    // the triangles even edges of L make of this surface, held to the node's limits before the passes start: each about an
    // equilateral triangle of side L, 0.43 L^2 of the area (and half as many points, three corners each with a normal); the
    // passes themselves stop at the limits (isotropic)
    const planned = (P, T, L) => {
      const tris = Math.ceil(surfaceArea(P, T) / (Math.sqrt(3) / 4 * L * L));
      if (tris > 0) plannedFits(limits, { points: tris / 2, prims: tris, vertices: 3 * tris, values: 3 * tris / 2 + 9 * tris }, `remesh (about ${tris} triangles at edges of ${+L.toPrecision(4)} m)`);
    };
    let res, L, voxel = null;
    if (s.mode === 'isotropic') {
      L = s.edgeLength > 0 ? s.edgeLength : meanEdge(P0, T0);
      if (s.iterations > 0) planned(P0, T0, L);
      res = isotropic(P0, T0, { L, iterations: s.iterations, featureAngle: s.featureAngle, limits });
    } else {
      let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < P0.length; i += 3) for (let c = 0; c < 3; c++) { mn[c] = Math.min(mn[c], P0[i + c]); mx[c] = Math.max(mx[c], P0[i + c]); }
      const dx = s.voxel > 0 ? s.voxel : Math.max(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) / 96;
      const pad = 3 * dx + Math.max(0, s.offset);
      // each separate piece measured on its own and the least distance kept, so overlapping pieces make their union (ray
      // parity over one mesh would take a point inside two pieces for outside)
      const pieces = components(src);
      const vol = sdfOp.cook(ctx, pieces.length <= 32 ? pieces : [src], { dx, box: [mn.map(v => v - pad), mx.map(v => v + pad)], padding: -1, band: 2, sweeps: 1, sign: 'parity', normalsBand: -1, resample: 0.5, name: 'sdf' });
      const mt = marchingTets(vol.fields.get('sdf'), 'sdf', s.offset, limits);
      if (!mt.T.length) ctx.fail('empty_surface', 'The volume has no surface (nothing inside, or the offset shrank it away).', { hint: 'Check the input is closed, or use a smaller negative offset.' });
      const Pm = Array.from(mt.P);
      smoothMesh(Pm, Array.from(mt.T), s.smooth, 0.5);
      L = s.edgeLength > 0 ? s.edgeLength : dx;
      if (s.iterations > 0) planned(Pm, mt.T, L);
      res = s.iterations > 0 ? isotropic(Float64Array.from(Pm), mt.T, { L, iterations: s.iterations, featureAngle: 180, limits }) : { P: Float64Array.from(Pm), T: mt.T, features: new Int32Array(0), stats: {} };
      voxel = { size: dx, cells: vol.fields.get('sdf').dims, rawTriangles: mt.T.length / 3 };
    }
    // the geometry, with float point attributes from the input's nearest point: its points' P and every carried attribute's
    // components, and its corners' normals, held to the node's limits before any of it is made
    const n = res.P.length / 3, nt = res.T.length / 3;
    const carry = [...src.points.map.values()].filter(a => a.type === 'f32' && a.name !== 'P' && a.name !== 'N');
    plannedFits(limits, { points: n, prims: nt, vertices: 3 * nt, values: n * (3 + carry.reduce((t, a) => t + a.size, 0)) + 9 * nt }, `remesh (${n} points with ${carry.length} carried attributes, ${nt} triangles)`);
    const g = Geometry.fromPositions(Float32Array.from(res.P));
    const start = new Uint32Array(nt + 1); for (let t = 0; t <= nt; t++) start[t] = t * 3;
    g.setTopology(start, Uint32Array.from(res.T), new Uint8Array(nt).fill(1));
    if (carry.length) {
      const near = nearestTo(P0, T0), q = new Float64Array(3), data = carry.map(a => new Float32Array(n * a.size));
      for (let i = 0; i < n; i++) {
        const r = near(res.P[i * 3], res.P[i * 3 + 1], res.P[i * 3 + 2], q);
        if (r.tri < 0) continue;
        const [a, b, c] = [T0[r.tri * 3], T0[r.tri * 3 + 1], T0[r.tri * 3 + 2]], w = bary(P0, a, b, c, q);
        carry.forEach((at, k) => { for (let ch = 0; ch < at.size; ch++) data[k][i * at.size + ch] = at.data[a * at.size + ch] * w[0] + at.data[b * at.size + ch] * w[1] + at.data[c * at.size + ch] * w[2]; });
      }
      carry.forEach((at, k) => g.points.set(at.name, 'f32', at.size, data[k]));
    }
    g.verts.set('N', 'f32', 3, cornerNormals(g, null, s.mode === 'isotropic' ? s.featureAngle : 180));
    g.detail = structuredClone(src.detail);
    g.detail.remesh = { mode: s.mode, edgeLength: +L.toPrecision(6), triangles: nt, points: n, trianglesBefore: T0.length / 3, ...quality(res.P, res.T, L), featureEdges: res.features.length / 2, ...(res.stats ? { operations: res.stats } : {}), ...(voxel ? { voxel } : {}) };
    if (s.measure) { const h = hausdorff(res.P, res.T, P0, T0), r6 = x => +x.toPrecision(6); g.detail.remesh.distance = { hausdorff: r6(h.max), toInput: { max: r6(h.aToB.max), mean: r6(h.aToB.mean) }, fromInput: { max: r6(h.bToA.max), mean: r6(h.bToA.mean) } }; }
    g.detail.remesh.ms = +(performance.now() - t0).toFixed(1);
    return g;
  },
};

// the connected pieces of a mesh (points shared by polygons), each as its own geometry
function components(g) {
  const n = g.pointCount, parent = Int32Array.from({ length: n }, (_, i) => i);
  const find = i => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  for (let p = 0; p < g.primCount; p++) for (let v = g.primStart[p] + 1; v < g.primStart[p + 1]; v++) { const a = find(g.vertPoint[v - 1]), b = find(g.vertPoint[v]); if (a !== b) parent[a] = b; }
  const byRoot = new Map();
  for (let p = 0; p < g.primCount; p++) { if (!g.primClosed[p]) continue; const r = find(g.vertPoint[g.primStart[p]]); if (!byRoot.has(r)) byRoot.set(r, []); byRoot.get(r).push(p); }
  if (byRoot.size <= 1) return [g];
  return [...byRoot.values()].map(prims => {
    const polys = prims.map(p => Array.from(g.vertPoint.subarray(g.primStart[p], g.primStart[p + 1])));
    return Geometry.fromPositions(g.P.slice()).setPolys(polys);
  });
}

// the area of a triangle mesh
function surfaceArea(P, T) {
  let a = 0;
  for (let t = 0; t < T.length; t += 3) {
    const i = T[t] * 3, j = T[t + 1] * 3, k = T[t + 2] * 3;
    const ux = P[j] - P[i], uy = P[j + 1] - P[i + 1], uz = P[j + 2] - P[i + 2], wx = P[k] - P[i], wy = P[k + 1] - P[i + 1], wz = P[k + 2] - P[i + 2];
    a += Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx) / 2;
  }
  return a;
}
function meanEdge(P, T) {
  let s = 0, n = 0;
  for (let t = 0; t < T.length; t += 3) for (let k = 0; k < 3; k++) { const a = T[t + k] * 3, b = T[t + (k + 1) % 3] * 3; s += Math.hypot(P[a] - P[b], P[a + 1] - P[b + 1], P[a + 2] - P[b + 2]); n++; }
  return n ? s / n : 1;
}
// barycentric weights of q in triangle abc
function bary(P, a, b, c, q) {
  a *= 3; b *= 3; c *= 3;
  const v0 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], v1 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]], v2 = [q[0] - P[a], q[1] - P[a + 1], q[2] - P[a + 2]];
  const d00 = v0[0] * v0[0] + v0[1] * v0[1] + v0[2] * v0[2], d01 = v0[0] * v1[0] + v0[1] * v1[1] + v0[2] * v1[2], d11 = v1[0] * v1[0] + v1[1] * v1[1] + v1[2] * v1[2];
  const d20 = v2[0] * v0[0] + v2[1] * v0[1] + v2[2] * v0[2], d21 = v2[0] * v1[0] + v2[1] * v1[1] + v2[2] * v1[2], den = d00 * d11 - d01 * d01;
  if (!(Math.abs(den) > 0)) return [1, 0, 0];
  const v = (d11 * d20 - d01 * d21) / den, w = (d00 * d21 - d01 * d20) / den;
  return [1 - v - w, v, w];
}
// edge lengths against the target, valence, and the smallest angle of each triangle
function quality(P, T, L) {
  const lens = [], val = new Map(), minAng = [];
  const seen = new Set();
  for (let t = 0; t < T.length; t += 3) {
    let m = Infinity;
    for (let k = 0; k < 3; k++) {
      const a = T[t + k], b = T[t + (k + 1) % 3], c = T[t + (k + 2) % 3], key = a < b ? a * 67108864 + b : b * 67108864 + a;
      if (!seen.has(key)) { seen.add(key); lens.push(Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2])); val.set(a, (val.get(a) ?? 0) + 1); val.set(b, (val.get(b) ?? 0) + 1); }
      const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2], wx = P[c * 3] - P[a * 3], wy = P[c * 3 + 1] - P[a * 3 + 1], wz = P[c * 3 + 2] - P[a * 3 + 2];
      m = Math.min(m, Math.atan2(Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx), ux * wx + uy * wy + uz * wz));
    }
    minAng.push(m * 180 / Math.PI);
  }
  lens.sort((a, b) => a - b); minAng.sort((a, b) => a - b);
  const q = (arr, f) => arr[Math.min(arr.length - 1, Math.floor(f * arr.length))], r = x => +x.toPrecision(4);
  let six = 0; for (const c of val.values()) if (c === 6) six++;
  return {
    edges: { count: lens.length, mean: r(lens.reduce((a, b) => a + b, 0) / Math.max(1, lens.length) / L), p5: r(q(lens, 0.05) / L), p95: r(q(lens, 0.95) / L), min: r(lens[0] / L), max: r(lens[lens.length - 1] / L), within: r(lens.filter(x => x >= 0.5 * L && x <= 1.5 * L).length / Math.max(1, lens.length)) },
    valence6: r(six / Math.max(1, val.size)),
    minAngle: { mean: r(minAng.reduce((a, b) => a + b, 0) / Math.max(1, minAng.length)), p5: r(q(minAng, 0.05)), min: r(minAng[0] ?? 0) },
  };
}

export default [remesh];
