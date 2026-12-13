// boolean: Manifold's exact booleans on Daedala meshes.
// - Volumes and areas against exact answers: a cube minus a 64-sided prism through it (the prism's own exact volume and
//   area, and the round hole's within the polygon's error), two spheres' lens against the formula, and the identities
//   V(A + B) + V(A & B) = V(A) + V(B) and V(A - B) = V(A) - V(A & B).
// - Every result is closed and manifold (no open or over-shared edges), with the genus the shape has (a hole through: 1).
// - Coplanar and degenerate cases give the right answer and never crash: two cubes sharing a face, A - A, A & A, A + A,
//   solids touching at an edge or a corner, a notch flush with a face, faces off by a rounding error, sliver triangles,
//   one input on its own, many inputs.
// - Attributes ride along: uv on the faces they came from (linear where they were linear), vertex attributes per corner,
//   prim attributes (a material by name) copied, operand naming the input; split separates points where they disagree.
// - Loud failures: an open input, an inward-facing input; weld closes a mesh whose points were split.
// - One input made of several closed pieces that overlap (a plate's cutters made in one go: pivot holes, countersinks round
//   them, a recess flush with the face) cuts exactly as the same pieces given one by one: the same volume, area and genus,
//   no faces left lying over each other; a hollow (an inner shell facing inward) stays hollow.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook, stats } from '../../src/index.js';
import { runOp, box, cylinder, sphere, areaVolume, mesh, prism, rod } from './shapes.js';
import { rejectsWith, tempDir } from './helpers.js';

const closed = (g, what) => { const m = stats(g).mesh; assert.equal(m.openEdges, 0, `${what}: open edges`); assert.equal(m.nonManifoldEdges, 0, `${what}: non-manifold edges`); };
const near = (a, b, rel, what) => assert.ok(Math.abs(a - b) <= rel * Math.abs(b), `${what}: ${a} against ${b} (${((a - b) / b * 100).toPrecision(3)} %)`);
const diff = (a, b) => runOp('boolean', [a, b], { operation: 'difference' });

test('a cube minus a prism through it: exact volume and area, closed, genus 1', async () => {
  const n = 64, r = 0.5, cube = box(2, 2, 2), g = await diff(cube, cylinder(r, 3, n, 1));
  const polyArea = n / 2 * r * r * Math.sin(2 * Math.PI / n), perim = 2 * n * r * Math.sin(Math.PI / n);
  near(g.detail.boolean.volume, 8 - polyArea * 2, 1e-6, 'volume');
  near(areaVolume(g).volume, 8 - polyArea * 2, 1e-6, 'volume measured from the triangles');
  near(areaVolume(g).area, 24 - 2 * polyArea + perim * 2, 1e-6, 'area');
  near(g.detail.boolean.volume, 8 - Math.PI * r * r * 2, 1.2e-3, 'against the round hole');
  closed(g, 'cube - prism');
  assert.equal(g.detail.boolean.genus, 1);
  assert.equal(g.detail.boolean.components, 1);
  // a blind hole (a prism into the top only): genus 0, the floor of the hole is a new face of the prism
  const blind = await diff(cube, cylinder(r, 1, n, 1, { c: [0, 1, 0] }));
  near(blind.detail.boolean.volume, 8 - polyArea * 0.5, 1e-6, 'blind hole');
  assert.equal(blind.detail.boolean.genus, 0); closed(blind, 'blind hole');
});

test('spheres: the lens against its formula, and the volume identities', async () => {
  const a = sphere(1, 6), b = sphere(1, 6, [1.2, 0, 0]), d = 1.2;
  const [u, i, m] = await Promise.all(['union', 'intersection', 'difference'].map(operation => runOp('boolean', [a, b], { operation })));
  const lens = Math.PI * (4 + d) * (2 - d) ** 2 / 12, va = areaVolume(a).volume;
  // (an icosphere of 40960 faces is 0.014 % short of the sphere's volume; the lens's own facets about as much)
  near(i.detail.boolean.volume, lens, 1e-3, 'lens');
  near(u.detail.boolean.volume + i.detail.boolean.volume, 2 * va, 1e-6, 'V(A + B) + V(A & B) = V(A) + V(B)');
  near(m.detail.boolean.volume, va - i.detail.boolean.volume, 1e-6, 'V(A - B) = V(A) - V(A & B)');
  for (const [g, w] of [[u, 'union'], [i, 'intersection'], [m, 'difference']]) { closed(g, w); assert.equal(g.detail.boolean.genus, 0, w); }
  // apart: nothing in common
  const apart = await runOp('boolean', [a, sphere(1, 3, [5, 0, 0])], { operation: 'intersection' });
  assert.equal(apart.detail.boolean.empty, true); assert.equal(apart.primCount, 0);
});

test('coplanar, touching and degenerate cases: right answers, never a crash', async () => {
  const c = () => box(1, 1, 1);
  const cases = [
    ['two cubes sharing a face', [c(), box(1, 1, 1, 1, [1, 0, 0])], 'union', 2, 10],
    ['A - A', [c(), c()], 'difference', 0, 0],
    ['A & A', [c(), c()], 'intersection', 1, 6],
    ['A + A', [c(), c()], 'union', 1, 6],
    ['touching at an edge', [c(), box(1, 1, 1, 1, [1, 1, 0])], 'union', 2, 12],
    ['touching at a corner', [c(), box(1, 1, 1, 1, [1, 1, 1])], 'union', 2, 12],
    ['a notch flush with the top', [c(), box(0.5, 0.5, 2, 1, [0, 0.25, 0])], 'difference', 0.75, 6.5],
    ['a cube inside, sharing three faces', [c(), box(0.5, 0.5, 0.5, 1, [0.25, 0.25, 0.25])], 'difference', 0.875, 6],
    ['faces off by a rounding error', [c(), box(1, 1, 1, 1, [1 + 1e-7, 0, 0])], 'union', 2, null],
    ['a finer cube against a coarse one', [box(1, 1, 1, 7), box(1, 1, 1, 3, [0.5, 0.5, 0.5])], 'union', 2 - 0.125, null],
  ];
  for (const [what, inputs, operation, vol, area] of cases) {
    const g = await runOp('boolean', inputs, { operation });
    assert.ok(Math.abs(g.detail.boolean.volume - vol) < 1e-5, `${what}: volume ${g.detail.boolean.volume}, want ${vol}`);
    if (area !== null) assert.ok(Math.abs(g.detail.boolean.area - area) < 1e-5, `${what}: area ${g.detail.boolean.area}, want ${area}`);
    closed(g, what);
  }
  // sliver and zero-area triangles in an input: still a box
  const P = [-0.5, -0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, -0.5, -0.5, 0.5, -0.5, -0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5, 0.5, 0.5, -0.5, 0.5, 0.5, 0, -0.5, -0.5];
  // the bottom-front edge split at its middle (point 8): the front face as a fan through it, the bottom with a sliver
  const polys = [[0, 3, 2, 1, 8], [4, 5, 6, 7], [0, 8, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  const odd = mesh(P, polys);
  const g = await runOp('boolean', [odd, box(0.5, 0.5, 0.5, 1, [0.5, 0.5, 0.5])], { operation: 'difference' });
  assert.ok(Math.abs(g.detail.boolean.volume - (1 - 0.25 ** 3)) < 1e-6, `with a split edge: ${g.detail.boolean.volume}`);
  closed(g, 'with a split edge');
  // one input: cleaned and closed; many: a plate minus three holes
  const one = await runOp('boolean', [box(1, 1, 1, 2)]);
  assert.equal(one.detail.boolean.volume, 1); closed(one, 'one input');
  const plate = box(3, 0.2, 1), holes = [-1, 0, 1].map(x => cylinder(0.2, 1, 32, 1, { c: [x, 0, 0] }));
  const drilled = await runOp('boolean', [plate, ...holes], { operation: 'difference' });
  assert.equal(drilled.detail.boolean.genus, 3); closed(drilled, 'drilled');
  assert.deepEqual([...new Set(drilled.prims.data('operand'))].sort(), [0, 1, 2, 3]);
});

test('attributes: uv kept on the faces they came from, materials copied, operand, split', async () => {
  // a cube whose points carry a uv that is linear in position (u = x + 0.5, v = z + 0.5), a vertex attribute per corner and
  // a material; a cylinder with another material
  const a = box(1, 1, 1, 2), uv = new Float32Array(a.pointCount * 2), corner = new Float32Array(a.vertCount);
  for (let i = 0; i < a.pointCount; i++) { uv[i * 2] = a.P[i * 3] + 0.5; uv[i * 2 + 1] = a.P[i * 3 + 2] + 0.5; }
  for (let v = 0; v < a.vertCount; v++) corner[v] = v % 4;
  a.points.set('uv', 'f32', 2, uv); a.verts.set('corner', 'f32', 1, corner);
  a.prims.set('mat', 'str', 1, new Array(a.primCount).fill('wood'));
  const b = cylinder(0.25, 2, 32, 1); b.prims.set('mat', 'str', 1, new Array(b.primCount).fill('steel'));
  const g = await diff(a, b);
  closed(g, 'with attributes');
  const op = g.prims.data('operand'), mat = g.prims.data('mat');
  for (let p = 0; p < g.primCount; p++) assert.equal(mat[p], op[p] === 0 ? 'wood' : 'steel', `face ${p}: ${mat[p]} from operand ${op[p]}`);
  assert.ok(op.includes(1), 'the hole has faces from the cylinder');
  // on the cube's own faces (top and bottom where the hole cuts them), uv follows position exactly
  const P = g.P, U = g.points.data('uv');
  let worst = 0, checked = 0;
  for (let p = 0; p < g.primCount; p++) {
    if (op[p] !== 0) continue;
    for (let v = g.primStart[p]; v < g.primStart[p + 1]; v++) { const i = g.vertPoint[v]; if (Math.abs(Math.abs(P[i * 3 + 1]) - 0.5) > 1e-6) continue; worst = Math.max(worst, Math.abs(U[i * 2] - P[i * 3] - 0.5), Math.abs(U[i * 2 + 1] - P[i * 3 + 2] - 0.5)); checked++; }
  }
  assert.ok(checked > 100 && worst < 1e-5, `uv on the cut faces: worst ${worst} over ${checked} corners`);
  assert.ok(g.verts.has('corner'), 'vertex attributes come back per corner');
  // split: points separate where the cube's and the cylinder's uvs disagree (along the rims of the hole)
  const s = await runOp('boolean', [a, b], { operation: 'difference', split: true });
  assert.ok(s.pointCount > g.pointCount, `split: ${s.pointCount} points against ${g.pointCount}`);
  assert.ok(stats(s).mesh.openEdges > 0, 'split opens the mesh along the rims');
  // the same every run
  const g2 = await diff(a, b);
  assert.deepEqual(Array.from(g2.P), Array.from(g.P));
});

test('failures are loud: an open input, an inward-facing one; weld closes split points', async () => {
  const open = box(1, 1, 1);
  const P = Array.from(open.P), polys = []; for (let p = 0; p < 5; p++) polys.push(Array.from(open.vertPoint.subarray(open.primStart[p], open.primStart[p + 1])));
  const e = await rejectsWith('not_closed', () => diff(mesh(P, polys), box(0.5, 0.5, 0.5)));
  assert.match(e.message, /Input 0/); assert.match(e.message, /4 open edges/);
  const inv = box(1, 1, 1), all = []; for (let p = 0; p < 6; p++) all.push(Array.from(inv.vertPoint.subarray(inv.primStart[p], inv.primStart[p + 1])).reverse());
  await rejectsWith('inside_out', () => diff(box(2, 2, 2), mesh(Array.from(inv.P), all)));
  // a box whose faces have their own points (split along every edge, as split normals leave it)
  const b = box(1, 1, 1), SP = [], sp = [];
  for (let p = 0; p < 6; p++) { const q = []; for (let v = b.primStart[p]; v < b.primStart[p + 1]; v++) { const i = b.vertPoint[v]; q.push(SP.length / 3); SP.push(b.P[i * 3], b.P[i * 3 + 1], b.P[i * 3 + 2]); } sp.push(q); }
  const g = await diff(mesh(SP, sp), cylinder(0.2, 2, 16, 1));
  closed(g, 'welded'); assert.ok(g.detail.boolean.volume < 1 && g.detail.boolean.volume > 0.8);
});

test('in a graph: cache key names the library; asserts on the detail', async () => {
  const r = await cook(graph('t', g => {
    const a = g.box('a', { size: [2, 1, 2] }), b = g.sphere('b', { radius: 0.8, rows: 24, cols: 48, center: [0, 0.5, 0] });
    const c = g.boolean('carved', [a, b], { operation: 'difference' });
    g.assert('closed', c, { expect: ['mesh.openEdges == 0', 'mesh.nonManifoldEdges == 0', 'detail.boolean.volume < 4', 'detail.boolean.genus == 0'] });
  }), { cacheDir: tempDir() });
  assert.ok(r.asserts.every(a => a.ok), JSON.stringify(r.asserts));
  const k1 = graph('k', g => g.boolean('x', [g.box('a'), g.box('b', { center: [0.5, 0, 0] })])).keys().get('x');
  assert.equal(typeof k1, 'string');
});

// several closed meshes as one (their points and polygons side by side)
const merged = parts => { const P = [], polys = []; for (const g of parts) { const o = P.length / 3; P.push(...g.P); for (let p = 0; p < g.primCount; p++) polys.push(Array.from(g.vertPoint.subarray(g.primStart[p], g.primStart[p + 1]), v => v + o)); } return mesh(P, polys); };
// a cone frustum along y (radius r0 at y0, r1 at y1), closed
const frustum = (r0, r1, y0, y1, n, cx, cz) => {
  const P = [], polys = [];
  for (const [r, y] of [[r0, y0], [r1, y1]]) for (let i = 0; i < n; i++) { const a = 2 * Math.PI * i / n; P.push(cx + r * Math.cos(a), y, cz - r * Math.sin(a)); }
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; polys.push([i, j, n + j, n + i]); }
  polys.push([...Array(n).keys()].map(i => n + i)); polys.push([...Array(n).keys()].reverse());
  const g = mesh(P, polys); return areaVolume(g).volume < 0 ? mesh(P, polys.map(q => q.slice().reverse())) : g;
};
// faces facing +y at a level: their summed area against what they cover (texel centres covered twice)
function doubledAt(g, y) {
  const R = 400, cnt = new Uint8Array(R * R), P = g.P, vp = g.vertPoint, st = g.primStart; let dbl = 0;
  for (let p = 0; p < g.primCount; p++) {
    const n = st[p + 1] - st[p]; if (n < 3) continue;
    if ([...Array(n).keys()].some(k => Math.abs(P[vp[st[p] + k] * 3 + 1] - y) > 1e-7)) continue;
    const q = [...Array(n).keys()].map(k => { const i = vp[st[p] + k] * 3; return [(P[i] + 0.04) / 0.08 * R, (P[i + 2] + 0.04) / 0.08 * R]; });
    let a2 = 0; for (let k = 0; k < n; k++) { const [x0, z0] = q[k], [x1, z1] = q[(k + 1) % n]; a2 += x0 * z1 - x1 * z0; }
    if (a2 > 0) continue;                                                // (facing +y: clockwise seen in x, z)
    for (let k = 1; k + 1 < n; k++) {
      const [a, b, c] = [q[0], q[k + 1], q[k]], e = (u, w, x, z) => (w[0] - u[0]) * (z - u[1]) - (w[1] - u[1]) * (x - u[0]);
      for (let zz = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))); zz <= Math.min(R - 1, Math.ceil(Math.max(a[1], b[1], c[1]))); zz++) for (let xx = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))); xx <= Math.min(R - 1, Math.ceil(Math.max(a[0], b[0], c[0]))); xx++) {
        if (e(a, b, xx + 0.5, zz + 0.5) <= 0 || e(b, c, xx + 0.5, zz + 0.5) <= 0 || e(c, a, xx + 0.5, zz + 0.5) <= 0) continue;
        if (cnt[zz * R + xx]++) dbl++;
      }
    }
  }
  return dbl;
}

test('one input of overlapping closed pieces cuts as their union; a hollow stays hollow', async () => {
  // a plate 3 mm thick, its face at y = 0; three pivot holes, each with a countersink overlapping it whose top is flush with the
  // face; two through holes whose tops are flush with the face; a recess 0.6 mm deep, flush, overlapping one hole
  const plate = prism([[-0.03, -0.03], [0.03, -0.03], [0.03, 0.03], [-0.03, 0.03]], -0.003, 0);
  const pieces = [];
  for (const [x, z] of [[-0.015, -0.01], [0, 0.012], [0.016, -0.004]]) {
    pieces.push(rod(0.0009, -0.004, 0.001, 32, x, z));                 // the hole, through and out
    pieces.push(frustum(0.0009 * 0.4, 0.0024, -0.0012, 0, 32, x, z));   // the oil sink, its top flush with the face
  }
  pieces.push(rod(0.002, -0.004, 0, 40, -0.02, 0.02), rod(0.0015, -0.004, 0, 40, 0.02, 0.02));
  pieces.push(prism([[0.008, 0.006], [0.022, 0.006], [0.022, 0.02], [0.008, 0.02]], -0.0006, 0));
  const one = await diff(plate, merged(pieces)), apart = await runOp('boolean', [plate, ...pieces], { operation: 'difference' });
  near(one.detail.boolean.volume, apart.detail.boolean.volume, 1e-9, 'volume against the pieces given one by one');
  near(one.detail.boolean.area, apart.detail.boolean.area, 1e-9, 'area');
  assert.equal(one.detail.boolean.genus, apart.detail.boolean.genus);
  assert.equal(one.detail.boolean.genus, 5, 'three pivot holes and two plain holes through');
  assert.deepEqual(one.detail.boolean.joined, { inputs: 1, pieces: pieces.length });
  assert.equal(doubledAt(one, 0), 0, 'no faces left lying over each other on the face');
  closed(one, 'plate');
  // the unwrap of the same, after the polygons are merged back: nothing over anything else
  const u = await runOp('uv', [await runOp('boolean', [plate, merged(pieces)], { operation: 'difference', polygons: true })], { resolution: 2048, padding: 2 });
  assert.equal(u.detail.uv.pack.overlapTexels, 0);
  // pieces that do not overlap are left as they are (nothing joined), and a hollow box (an inner shell facing inward) stays hollow
  const apartPieces = merged([rod(0.001, -0.004, 0.001, 24, -0.01, 0), rod(0.001, -0.004, 0.001, 24, 0.01, 0)]);
  assert.equal((await diff(plate, apartPieces)).detail.boolean.joined, undefined);
  const outer = box(1, 1, 1), inner = box(0.5, 0.5, 0.5), hollowPolys = [];
  for (let p = 0; p < outer.primCount; p++) hollowPolys.push(Array.from(outer.vertPoint.subarray(outer.primStart[p], outer.primStart[p + 1])));
  for (let p = 0; p < inner.primCount; p++) hollowPolys.push(Array.from(inner.vertPoint.subarray(inner.primStart[p], inner.primStart[p + 1]), v => v + outer.pointCount).reverse());
  const hollow = mesh([...outer.P, ...inner.P], hollowPolys), h = await runOp('boolean', [hollow]);
  near(h.detail.boolean.volume, 1 - 0.125, 1e-9, 'the hollow\'s volume');
  assert.equal(h.detail.boolean.joined, undefined);
});
