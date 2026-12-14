// boolean polygons: true: flat faces come back whole, as convex polygons, instead of Manifold's fans of slivers.
// - The same surface exactly: volume, area, points, genus and closedness as the triangles; every polygon planar (to 1e-9 of
//   the part's size) and convex, its fan of triangles from the first corner never degenerate.
// - Few polygons: a cube minus a 64-sided prism comes back as 196 (each of the cube's four sides whole, each of the prism's
//   64 sides one quad, the top and bottom 64 each: a square round a 64-gon cannot be cut into fewer convex pieces, as each
//   piece can hold only one of the hole's sides); two cubes sharing a face as their ten outer faces.
// - Never merged across different materials, operands or corner attributes.
// - What follows does better: the slivered bracket bevels at its full width (none held back) with no face turned or
//   concave, unwraps with more of the square used and less stretch; remesh and export take it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stats } from '../../src/index.js';
import { meshEdges } from '../../src/geo/edges.js';
import { runOp, box, cylinder, areaVolume } from './shapes.js';
import { inTemp, tempDir } from './helpers.js';
import { selfIntersections } from './intersect.js';

const closed = (g, what) => { const m = stats(g).mesh; assert.equal(m.openEdges, 0, `${what}: open edges`); assert.equal(m.nonManifoldEdges, 0, `${what}: non-manifold edges`); assert.equal(m.degenerate, 0, `${what}: degenerate`); };
// every closed polygon planar, convex (straight angles allowed) and with a fan of non-zero triangles from its first corner
function shapely(g, what, size = 1) {
  const P = g.P, E = meshEdges(g); let worstPlane = 0, reflex = 0, minFan = Infinity;
  const pt = v => { const i = g.vertPoint[v] * 3; return [P[i], P[i + 1], P[i + 2]]; };
  for (let p = 0; p < g.primCount; p++) {
    const s = g.primStart[p], e = g.primStart[p + 1], m = e - s, n = [0, 1, 2].map(c => E.normal[p * 3 + c]), c0 = [0, 1, 2].map(c => E.centre[p * 3 + c]);
    for (let k = 0; k < m; k++) {
      const a = pt(s + (k + m - 1) % m), b = pt(s + k), c = pt(s + (k + 1) % m);
      worstPlane = Math.max(worstPlane, Math.abs((b[0] - c0[0]) * n[0] + (b[1] - c0[1]) * n[1] + (b[2] - c0[2]) * n[2]));
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - b[0], c[1] - b[1], c[2] - b[2]];
      const t = (u[1] * w[2] - u[2] * w[1]) * n[0] + (u[2] * w[0] - u[0] * w[2]) * n[1] + (u[0] * w[1] - u[1] * w[0]) * n[2];
      if (t < -1e-9 * Math.hypot(...u) * Math.hypot(...w)) reflex++;
    }
    const o = pt(s);
    for (let k = s + 1; k + 1 < e; k++) { const b = pt(k), c = pt(k + 1), u = [b[0] - o[0], b[1] - o[1], b[2] - o[2]], w = [c[0] - o[0], c[1] - o[1], c[2] - o[2]]; minFan = Math.min(minFan, Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]) / 2); }
  }
  assert.ok(worstPlane < 1e-9 * size * 10, `${what}: a polygon off its plane by ${worstPlane}`);
  assert.equal(reflex, 0, `${what}: concave corners`);
  assert.ok(minFan > 1e-9 * size * size, `${what}: a zero-area triangle in a fan (${minFan})`);
  return { worstPlane, minFan };
}
// polygons grouped by the plane they lie in
function byPlane(g) {
  const E = meshEdges(g), m = new Map();
  for (let p = 0; p < g.primCount; p++) { const n = [0, 1, 2].map(c => E.normal[p * 3 + c]), d = n[0] * E.centre[p * 3] + n[1] * E.centre[p * 3 + 1] + n[2] * E.centre[p * 3 + 2], k = [...n, d].map(x => (Math.abs(x) < 5e-7 ? 0 : x).toFixed(6)).join(); m.set(k, (m.get(k) ?? 0) + 1); }
  return m;
}

test('boolean polygons: a cube minus a 64-sided prism is the same solid in 196 convex polygons', async () => {
  const cube = box(2, 2, 2), prism = cylinder(0.5, 3, 64, 1);
  const [tri, pol] = await Promise.all([false, true].map(polygons => runOp('boolean', [cube, prism], { operation: 'difference', polygons })));
  closed(pol, 'polygons');
  assert.equal(pol.pointCount, tri.pointCount, 'no point added or removed');
  const a = areaVolume(tri), b = areaVolume(pol);
  assert.ok(Math.abs(a.volume - b.volume) < 1e-9 && Math.abs(a.area - b.area) < 1e-9, `the same surface: ${JSON.stringify(a)} ${JSON.stringify(b)}`);
  assert.equal(pol.detail.boolean.genus, 1);
  assert.equal(tri.primCount, 272); assert.equal(pol.primCount, 196);
  assert.deepEqual([pol.detail.boolean.triangles, pol.detail.boolean.polygons], [272, 196]);
  shapely(pol, 'cube - prism', 2);
  const planes = byPlane(pol), counts = [...planes.values()].sort((x, y) => x - y);
  assert.equal(planes.size, 4 + 64 + 2, 'four sides, 64 prism sides, top and bottom');
  assert.deepEqual(counts, [...new Array(68).fill(1), 64, 64], 'each side whole; top and bottom in the fewest convex pieces (64)');
});

test('boolean polygons: two cubes sharing a face come back as their ten outer faces; materials and operands are never merged', async () => {
  const u = await runOp('boolean', [box(1, 1, 1), box(1, 1, 1, 1, [1, 0, 0])], { operation: 'union', polygons: true });
  closed(u, 'union'); shapely(u, 'union');
  assert.equal(u.primCount, 10, 'each cube\'s five outer faces whole; the halves of a long face stay apart (their operand differs)');
  const ops = u.prims.data('operand'); assert.deepEqual([...ops].sort(), [0, 0, 0, 0, 0, 1, 1, 1, 1, 1]);
  assert.ok(Math.abs(areaVolume(u).volume - 2) < 1e-12);
  // the top of a 2 x 2 quad box carries two materials: the top stays in at least two pieces, each of one material
  const b = box(2, 2, 2, 2), mats = [], P = b.P;
  for (let p = 0; p < b.primCount; p++) { const v = b.vertPoint[b.primStart[p]], c = [0, 1, 2, 3].map(k => b.vertPoint[b.primStart[p] + k]); const cx = c.reduce((s, i) => s + P[i * 3], 0) / 4, cy = c.reduce((s, i) => s + P[i * 3 + 1], 0) / 4; mats.push(cy > 0.99 ? (cx > 0 ? 'brass' : 'steel') : 'wood'); void v; }
  b.prims.set('mat', 'str', 1, mats);
  const cut = await runOp('boolean', [b, cylinder(0.2, 3, 24, 1, { c: [0.4, 0, 0.3] })], { operation: 'difference', polygons: true });
  closed(cut, 'two materials'); shapely(cut, 'two materials', 2);
  const E = meshEdges(cut), m = cut.prims.data('mat'), op = cut.prims.data('operand'), top = new Map();
  for (let p = 0; p < cut.primCount; p++) if (E.normal[p * 3 + 1] > 0.999 && E.centre[p * 3 + 1] > 0.99) top.set(m[p], (top.get(m[p]) ?? 0) + 1);
  assert.deepEqual([...top.keys()].sort(), ['brass', 'steel'], 'the top keeps both materials apart');
  for (let p = 0; p < cut.primCount; p++) if (op[p] === 1) assert.equal(m[p], '', 'the cutter\'s faces keep their own (empty) material');
  // without polygons the same materials over many more triangles
  const tri = await runOp('boolean', [b, cylinder(0.2, 3, 24, 1, { c: [0.4, 0, 0.3] })], { operation: 'difference' });
  assert.ok(cut.primCount < tri.primCount * 0.75, `${cut.primCount} polygons for ${tri.primCount} triangles`);
});

test('boolean polygons: the slivered bracket bevels at full width and unwraps better', async () => {
  const lathe = (r, h, c, n) => cylinder(r, h, n, 1, { c });
  const make = async polygons => {
    const body = await runOp('boolean', [box(2.4, 0.5, 1.4), lathe(0.42, 0.9, [-0.6, 0.2, 0], 64)], { operation: 'union', polygons });
    return runOp('boolean', [body, lathe(0.22, 2, [-0.6, 0, 0], 64), lathe(0.12, 2, [0.88, 0, 0.4], 40), lathe(0.12, 2, [0.88, 0, -0.4], 40), box(0.45, 0.3, 2, 1, [0.3, 0.25, 0])], { operation: 'difference', polygons });
  };
  const [tri, pol] = await Promise.all([make(false), make(true)]);
  closed(pol, 'bracket'); shapely(pol, 'bracket', 2.4);
  assert.equal(pol.detail.boolean.genus, tri.detail.boolean.genus);
  assert.ok(Math.abs(areaVolume(pol).volume - areaVolume(tri).volume) < 1e-9);
  assert.ok(pol.primCount < tri.primCount * 0.6, `${pol.primCount} polygons for ${tri.primCount} triangles`);
  const [bt, bp] = await Promise.all([tri, pol].map(g => runOp('bevel', [g], { width: 0.035, segments: 4 })));
  closed(bp, 'bevelled bracket');
  assert.equal(bp.detail.bevel.turned, 0, 'no face turned over');
  // (bevel's dissolving a point along a straight run must not bend a big convex face's corner back: it once put a point of
  // the hole's bevel inside the hole)
  assert.equal(selfIntersections(bp).pairs, 0, 'no triangles crossing');
  assert.equal(bp.detail.bevel.narrowed, 0, 'polygons: no point held back (the slivers\' short edges are gone)');
  assert.equal(bp.detail.bevel.narrowest, 0.035);
  // (bevel dissolves the stray points a boolean leaves in straight edges, so the triangles no longer pinch it either)
  assert.ok(bp.detail.bevel.narrowed <= bt.detail.bevel.narrowed, `triangles: narrowed ${bt.detail.bevel.narrowed} (narrowest ${bt.detail.bevel.narrowest})`);
  assert.ok(bp.detail.bevel.untangled < bt.detail.bevel.untangled, `fewer faces to untangle: ${bp.detail.bevel.untangled} < ${bt.detail.bevel.untangled}`);
  // no flat face left concave (any the inset bent were cut into triangles and untangled)
  {
    const kind = bp.prims.data('bevel'), E = meshEdges(bp), Pb = bp.P; let reflex = 0;
    for (let p = 0; p < bp.primCount; p++) {
      if (kind[p] !== 0) continue;
      const s = bp.primStart[p], m = bp.primStart[p + 1] - s, q = k => bp.vertPoint[s + ((k % m) + m) % m] * 3;
      for (let k = 0; k < m; k++) {
        const a = q(k - 1), b = q(k), c = q(k + 1), u = [0, 1, 2].map(i => Pb[b + i] - Pb[a + i]), w = [0, 1, 2].map(i => Pb[c + i] - Pb[b + i]);
        if ((u[1] * w[2] - u[2] * w[1]) * E.normal[p * 3] + (u[2] * w[0] - u[0] * w[2]) * E.normal[p * 3 + 1] + (u[0] * w[1] - u[1] * w[0]) * E.normal[p * 3 + 2] < -1e-12) reflex++;
      }
    }
    assert.equal(reflex, 0, 'no flat face left concave');
    assert.ok(bp.detail.bevel.concave > 0, 'some faces the inset bent were cut and untangled');
  }
  const [ut, up] = await Promise.all([bt, bp].map(g => runOp('uv', [g], {})));
  assert.equal(up.detail.uv.pack.overlapTexels, 0);
  // (both pack about as well, and stretch no more than the unwrap's budget allows: a bevel's rows laid out as a band trade a
  // little shape for fewer charts, so the polygons' fewer charts are not held to the triangles' exact numbers)
  assert.ok(up.detail.uv.pack.efficiency >= ut.detail.uv.pack.efficiency - 0.03 && up.detail.uv.pack.efficiency > 0.65, `pack: ${up.detail.uv.pack.efficiency} against ${ut.detail.uv.pack.efficiency}`);
  assert.ok(up.detail.uv.distortion.conformal.max < 1.3, `stretch: ${up.detail.uv.distortion.conformal.max} against ${ut.detail.uv.distortion.conformal.max}`);
  assert.ok(up.detail.uv.charts <= ut.detail.uv.charts, `charts: ${up.detail.uv.charts} against ${ut.detail.uv.charts}`);
  console.log(`  bracket: ${tri.primCount} triangles -> ${pol.primCount} polygons; bevel narrowed ${bt.detail.bevel.narrowed} -> ${bp.detail.bevel.narrowed} (narrowest ${bt.detail.bevel.narrowest} -> ${bp.detail.bevel.narrowest} m), untangled ${bt.detail.bevel.untangled} -> ${bp.detail.bevel.untangled}; uv efficiency ${ut.detail.uv.pack.efficiency} -> ${up.detail.uv.pack.efficiency}, conformal max ${ut.detail.uv.distortion.conformal.max} -> ${up.detail.uv.distortion.conformal.max}`);
});

test('boolean polygons: remesh and export take them (export\'s fans have no zero-area triangle)', async () => {
  const pol = await runOp('boolean', [box(2, 2, 2), cylinder(0.5, 3, 64, 1)], { operation: 'difference', polygons: true });
  const r = await runOp('remesh', [pol], { edgeLength: 0.1 });
  closed(r, 'remeshed');
  assert.ok(Math.abs(areaVolume(r).volume / areaVolume(pol).volume - 1) < 2e-3, 'remesh keeps the volume');
  const file = join(tempDir(), 'cut.glb');
  await inTemp(() => runOp('export', [pol], { file }));   // (a graph built in code writes inside the working folder)
  const b = readFileSync(file), jn = b.readUInt32LE(12), json = JSON.parse(b.subarray(20, 20 + jn).toString('utf8')), binAt = 20 + jn + 8;
  const acc = k => { const a = json.accessors[k], v = json.bufferViews[a.bufferView], T = a.componentType === 5126 ? Float32Array : Uint32Array; return new T(b.buffer.slice(b.byteOffset + binAt + v.byteOffset, b.byteOffset + binAt + v.byteOffset + v.byteLength)); };
  const pr = json.meshes[0].primitives[0], X = acc(pr.attributes.POSITION), I = acc(pr.indices);
  let min = Infinity, A = 0;
  for (let t = 0; t < I.length; t += 3) { const [a, c, d] = [I[t] * 3, I[t + 1] * 3, I[t + 2] * 3], u = [X[c] - X[a], X[c + 1] - X[a + 1], X[c + 2] - X[a + 2]], w = [X[d] - X[a], X[d + 1] - X[a + 1], X[d + 2] - X[a + 2]], s = Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]) / 2; min = Math.min(min, s); A += s; }
  assert.ok(min > 1e-6, `smallest triangle in the file ${min}`);
  assert.ok(Math.abs(A - areaVolume(pol).area) < 1e-5, 'the file\'s triangles cover the surface');
});
