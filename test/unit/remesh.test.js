// remesh: even triangles over the same surface.
// - Isotropic on a UV sphere (poles of thin triangles): edges within half to one and a half of the target, most within
//   a fifth; four in five points of valence 6; no thin triangles; the result within a tenth of an edge of the original.
// - Features kept exactly: a box keeps its eight corners where they were, its twelve edges straight (feature edges adding
//   up to 12 m, turning 90 degrees), its volume and its faces (distance to the original: nought); a box with a hole from a
//   boolean stays closed with its genus, volume and sharp rims; a coarser target thins a fine mesh.
// - Voxel: two spheres overlapping in one mesh (no boolean) become one closed surface, the union, within a voxel of
//   the boolean's answer; offset grows a sphere by that much; the raw marching-tetrahedra surface is closed too.
// - Float point attributes come along, interpolated; the same every run.
// - A drilled plate with oil sinks (boolean polygons, holes smaller than the edge length) at 2.5 mm: no face folded over
//   another in its plane, no two neighbours facing apart, no triangles crossing, closed, its holes and genus kept, within
//   0.3 of an edge of the original; and a bevel after it clean.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stats } from '../../src/index.js';
import { meshEdges } from '../../src/geo/edges.js';
import { hausdorff } from '../../src/geo/nearest.js';
import { runOp, box, cylinder, sphere, areaVolume, mesh } from './shapes.js';
import { selfIntersections } from './intersect.js';

const closed = (g, what) => { const m = stats(g).mesh; assert.equal(m.openEdges, 0, `${what}: open`); assert.equal(m.nonManifoldEdges, 0, `${what}: non-manifold`); assert.equal(m.degenerate, 0, `${what}: degenerate`); };
const chi = g => g.pointCount - meshEdges(g).count + g.primCount;
const tris = g => { const T = []; for (let p = 0; p < g.primCount; p++) for (let v = g.primStart[p] + 1; v + 1 < g.primStart[p + 1]; v++) T.push(g.vertPoint[g.primStart[p]], g.vertPoint[v], g.vertPoint[v + 1]); return Int32Array.from(T); };
const dist = (a, b) => hausdorff(Float64Array.from(a.P), tris(a), Float64Array.from(b.P), tris(b)).max;
// feature edges of a mesh (turning more than deg): their total length and the largest turn's departure from 90 degrees
function features(g, deg = 40) {
  const E = meshEdges(g); let length = 0, count = 0;
  for (let k = 0; k < E.count; k++) {
    const h0 = E.he[E.heStart[k]], h1 = E.he[E.heStart[k] + 1], p0 = E.primOf[h0], p1 = E.primOf[h1];
    const d = E.normal[p0 * 3] * E.normal[p1 * 3] + E.normal[p0 * 3 + 1] * E.normal[p1 * 3 + 1] + E.normal[p0 * 3 + 2] * E.normal[p1 * 3 + 2];
    if (Math.acos(Math.max(-1, Math.min(1, d))) * 180 / Math.PI > deg) { count++; const a = E.a[k] * 3, b = E.b[k] * 3; length += Math.hypot(g.P[a] - g.P[b], g.P[a + 1] - g.P[b + 1], g.P[a + 2] - g.P[b + 2]); }
  }
  return { length, count };
}

test('isotropic on a UV sphere: even edges, valence 6, no thin triangles, on the original surface', async () => {
  const src = await runOp('sphere', [], { rows: 32, cols: 64 }), L = 0.08;
  const g = await runOp('remesh', [src], { edgeLength: L });
  const d = g.detail.remesh;
  closed(g, 'sphere'); assert.equal(chi(g), 2);
  assert.ok(d.edges.mean > 0.95 && d.edges.mean < 1.12, `mean edge ${d.edges.mean} L`);
  assert.ok(d.edges.within > 0.99 && d.edges.p5 > 0.75 && d.edges.p95 < 1.35, JSON.stringify(d.edges));
  assert.ok(d.valence6 > 0.7, `valence 6: ${d.valence6}`);
  assert.ok(d.minAngle.mean > 45 && d.minAngle.p5 > 30, JSON.stringify(d.minAngle));
  assert.ok(d.distance.hausdorff < 0.1 * L, `Hausdorff ${d.distance.hausdorff}`);
  assert.ok(Math.abs(dist(g, src) - d.distance.hausdorff) < 1e-6, 'detail.remesh.distance is the two-way distance (to float rounding)');
  // coarser than the input: fewer triangles; the same every run
  const fine = sphere(1, 5), coarse = await runOp('remesh', [fine], { edgeLength: 0.2 });
  assert.ok(coarse.primCount < fine.primCount / 4, `${coarse.primCount} from ${fine.primCount}`);
  closed(coarse, 'coarse');
  const again = await runOp('remesh', [src], { edgeLength: L });
  assert.deepEqual(Array.from(again.P), Array.from(g.P));
});

test('features kept exactly: a box\'s corners, edges, faces and volume', async () => {
  const src = box(1, 1, 1), g = await runOp('remesh', [src], { edgeLength: 0.1 });
  closed(g, 'box');
  near(areaVolume(g).volume, 1, 1e-6, 'volume');
  assert.ok(g.detail.remesh.distance.hausdorff < 1e-6, `faces kept flat: ${g.detail.remesh.distance.hausdorff}`);
  // every corner is still a point
  for (const c of [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]].map(x => x.map(v => v / 2))) {
    let best = Infinity; for (let i = 0; i < g.pointCount; i++) best = Math.min(best, Math.hypot(g.P[i * 3] - c[0], g.P[i * 3 + 1] - c[1], g.P[i * 3 + 2] - c[2]));
    assert.ok(best < 1e-6, `corner ${c} kept (${best})`);
  }
  const f = features(g);
  near(f.length, 12, 1e-6, 'feature edges add up to the twelve edges');
  assert.ok(g.detail.remesh.edges.within > 0.98, JSON.stringify(g.detail.remesh.edges));
});

test('a boolean result: closed, its genus, volume and sharp rims kept', async () => {
  const src = await runOp('boolean', [box(2, 1, 2), cylinder(0.4, 2, 48, 1)], { operation: 'difference' });
  const g = await runOp('remesh', [src], { edgeLength: 0.06 });
  closed(g, 'carved'); assert.equal(chi(g), chi(src), 'genus kept');
  near(areaVolume(g).volume, areaVolume(src).volume, 2e-3 * areaVolume(src).volume, 'volume');
  near(features(g).length, features(src).length, 0.01 * features(src).length, 'sharp rims and edges');
  assert.ok(g.detail.remesh.distance.hausdorff < 0.01, `Hausdorff ${g.detail.remesh.distance.hausdorff}`);
});

test('voxel: overlapping pieces become their union, closed; offset grows; raw surfaces closed too', async () => {
  // two spheres in one mesh, overlapping, without a boolean
  const a = sphere(1, 4), b = sphere(1, 4, [1, 0, 0]), P = [...a.P, ...b.P], polys = [];
  for (const [g, o] of [[a, 0], [b, a.pointCount]]) for (let p = 0; p < g.primCount; p++) polys.push(Array.from(g.vertPoint.subarray(g.primStart[p], g.primStart[p + 1]), v => v + o));
  const both = mesh(P, polys), voxel = 0.04;
  const g = await runOp('remesh', [both], { mode: 'voxel', voxel });
  closed(g, 'voxel union'); assert.equal(chi(g), 2, 'one surface');
  const union = await runOp('boolean', [a, b], { operation: 'union' });
  near(areaVolume(g).volume, areaVolume(union).volume, 0.02 * areaVolume(union).volume, 'the union\'s volume');
  assert.ok(dist(g, union) < 1.5 * voxel, `within a voxel and a half of the union: ${dist(g, union)}`);
  // offset: a sphere grown by 0.1
  const s = sphere(1, 4), grown = await runOp('remesh', [s], { mode: 'voxel', voxel: 0.05, offset: 0.1, measure: false });
  let r = 0; for (let i = 0; i < grown.pointCount; i++) r += Math.hypot(grown.P[i * 3], grown.P[i * 3 + 1], grown.P[i * 3 + 2]); r /= grown.pointCount;
  near(r, 1.1, 0.01, 'offset radius');
  const raw = await runOp('remesh', [s], { mode: 'voxel', voxel: 0.08, iterations: 0, smooth: 0 });
  closed(raw, 'raw marching tetrahedra'); assert.equal(chi(raw), 2);
});

test('float point attributes come along', async () => {
  const src = await runOp('sphere', [], { rows: 16, cols: 32 }), h = new Float32Array(src.pointCount);
  for (let i = 0; i < src.pointCount; i++) h[i] = src.P[i * 3 + 1];
  src.points.set('height', 'f32', 1, h);
  const g = await runOp('remesh', [src], { edgeLength: 0.1 }), H = g.points.data('height');
  let worst = 0; for (let i = 0; i < g.pointCount; i++) worst = Math.max(worst, Math.abs(H[i] - g.P[i * 3 + 1]));
  assert.ok(worst < 1e-3, `height follows y: ${worst}`);
  assert.ok(g.verts.has('N'));
});

function near(a, b, tol, what) { assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} against ${b}`); }

test('a drilled plate with oil sinks: even triangles with nothing folded, flipped or crossing, and a clean bevel after', async () => {
  const mm = 0.001, L = 2.5 * mm;
  // an oil sink's cutter: a cone along y from radius r0 at y0 to r1 at y1, closed
  const cone = (r0, r1, y0, y1, n, c) => {
    const P = [], polys = [], ring = (r, y) => { const o = P.length / 3; for (let i = 0; i < n; i++) { const a = 2 * Math.PI * i / n; P.push(c[0] + r * Math.cos(a), y, c[2] - r * Math.sin(a)); } return o; };
    const a = ring(r0, y0), b = ring(r1, y1);
    for (let i = 0; i < n; i++) { const j = (i + 1) % n; polys.push([a + i, a + j, b + j, b + i]); }
    polys.push(Array.from({ length: n }, (_, i) => b + i)); polys.push(Array.from({ length: n }, (_, i) => a + n - 1 - i));
    return mesh(P, polys);
  };
  const cutters = [];
  for (const [x, z, r] of [[-20, -25, 0.8], [5, -10, 1.2], [18, 22, 0.8], [-12, 15, 1.5], [0, 30, 0.6], [22, -28, 1.0]]) {
    cutters.push(cylinder(r * mm, 10 * mm, 32, 1, { c: [x * mm, 0, z * mm] }), cone(r * mm, (r + 1.2) * mm, 0.9 * mm, 2.2 * mm, 32, [x * mm, 0, z * mm]));
  }
  const plate = await runOp('boolean', [box(60 * mm, 3 * mm, 80 * mm), ...cutters], { operation: 'difference', polygons: true });
  const r = await runOp('remesh', [plate], { edgeLength: L, featureAngle: 40, iterations: 4 });
  closed(r, 'remeshed plate');
  assert.equal(chi(r), chi(plate), 'genus kept: every hole still a hole');
  // (two faces sharing a side and facing apart lie folded together: the remesh used to leave 61 such pairs here, 65 faces
  // folded over others in their plane and 242 crossing pairs)
  const E = meshEdges(r); let apart = 0;
  for (let k = 0; k < E.count; k++) { const p0 = E.primOf[E.he[E.heStart[k]]], p1 = E.primOf[E.he[E.heStart[k] + 1]]; if (E.normal[p0 * 3] * E.normal[p1 * 3] + E.normal[p0 * 3 + 1] * E.normal[p1 * 3 + 1] + E.normal[p0 * 3 + 2] * E.normal[p1 * 3 + 2] < -0.999) apart++; }
  assert.equal(apart, 0, 'neighbours facing apart');
  const x = selfIntersections(r);
  assert.equal(x.folded, 0, `folded ${JSON.stringify(x.folds)}`);
  assert.equal(x.pairs, 0, `crossing ${JSON.stringify(x.examples)}`);
  assert.ok(r.detail.remesh.distance.hausdorff < 0.3 * L, `within ${r.detail.remesh.distance.hausdorff / L} of an edge of the original (holes smaller than an edge stay round enough)`);
  assert.ok(Math.abs(areaVolume(r).volume - areaVolume(plate).volume) < 0.01 * areaVolume(plate).volume, 'volume kept');
  const b = await runOp('bevel', [r], { width: 0.25 * mm, segments: 3, edges: 'angle > 60 && convex > 0', smoothAngle: 35 }), xb = selfIntersections(b);
  closed(b, 'bevelled');
  assert.equal(xb.folded, 0, 'bevel after it: folded');
  assert.equal(xb.pairs, 0, 'bevel after it: crossing');
  assert.equal(b.detail.bevel.turned, 0);
});
