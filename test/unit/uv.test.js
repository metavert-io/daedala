// uv: unwrapping and packing.
// - A box unwraps into its six faces with no distortion at all; a capped cylinder into two caps and one rolled-out side
//   (cut open along one line), with none either; a flat plate with holes lies flat in one chart with no cut at all, an exact
//   similarity of its plane (what a dial's numerals are drawn through).
// - Hard surface (booleans and bevels): no seam ever runs through a flat face. A machined bracket keeps every flat face whole
//   in one chart and packs over 60 % of the square; a clock wheel's two faces are one chart each, crossings and arbor hole
//   and all, laid flat exactly; a faceted cylinder with rounded rims unrolls its side whole; a rounded box keeps its six faces
//   exact with the bevel's strips and corners charted round them.
// - Polygons a bevel or a boolean leaves degenerate: a side of no length between two points in the same place, corners in a
//   straight line along a side; the point only such a corner touches is put where it lies (on its twin, on the line), so the
//   polygon is not stretched across its chart: nothing folds, nothing overlaps. detail.uv.pack.overlap says whether texels
//   are covered twice by two charts (packing) or within one (a fold, or input faces lying over each other).
// - Bands: a bevel's rows and the wall between them round an edge are charted as strips laid out row by row, not cut into
//   pieces by curvature: a bevelled coin's rim is a few near-rectangles holding the bevels and the wall together; a 96-tooth
//   cycloidal clock wheel (crossed out to six spokes, bevelled 0.1 mm) makes a few hundred charts instead of thousands,
//   every chart within the budget's stretch, its two faces still whole and exact, nothing overlapping.
// - A sphere: shapes are kept (conformal: corner angles within a degree or two on average), and the stretch in area across
//   each chart stays within what any conformal map of a cap that size must have: stereographic projection's sec^4(theta/2)
//   from middle to edge; a smaller curvature budget gives more, smaller charts with less stretch.
// - No chart overlaps another or itself (texel centres covered twice: none), nothing is turned over, everything lies in the
//   unit square, and the packing fills it (charts of a box of many sizes: over 70 %).
// - One texel density: texelDensity fixes it (and too large is an error naming the largest that fits); padding keeps charts
//   apart by at least that many texels.
// - Seams can be marked by an expression over the edges (a vertex attribute marks a side); output 'vertex' keeps the mesh
//   closed; the same mesh gives the same uvs every run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook, stats } from '../../src/index.js';
import { uvMetrics } from '../../src/geo/uvunwrap.js';
import { runOp, box, cylinder, sphere, torus, holedPlate, mesh, prism, rod, clockWheel, bracketParts, cycloidalWheelParts } from './shapes.js';
import { meshEdges } from '../../src/geo/edges.js';
import { rejectsWith, tempDir } from './helpers.js';

const zero = (d, tol = 1e-3) => {
  assert.ok(d.angle.max < tol * 100, `angle error ${d.angle.max} degrees`);
  assert.ok(d.conformal.max < 1 + tol, `conformal ${d.conformal.max}`);
  assert.ok(d.area.max < 1 + tol, `area ${d.area.max}`);
};
const uvOf = g => (g.verts.has('uv') ? { per: 'vertex', d: g.verts.data('uv') } : { per: 'point', d: g.points.data('uv') });
// every corner's uv in the unit square
const inSquare = g => { const { per, d } = uvOf(g); for (let v = 0; v < g.vertCount; v++) { const i = per === 'vertex' ? v : g.vertPoint[v]; assert.ok(d[i * 2] >= 0 && d[i * 2] <= 1 && d[i * 2 + 1] >= 0 && d[i * 2 + 1] <= 1, `uv ${d[i * 2]}, ${d[i * 2 + 1]} outside the square`); } };

test('a box: six charts, no distortion, nothing overlapping, inside the square', async () => {
  const g = await runOp('uv', [box(1, 2, 3, 4)]);
  const d = g.detail.uv;
  assert.equal(d.charts, 6);
  zero(d.distortion);
  assert.equal(d.flipped, 0); assert.equal(d.pack.overlapTexels, 0);
  inSquare(g);
  // a chart per face: every prim of one face has the same chart
  const ch = g.prims.data('chart'), per = new Map();
  for (let p = 0; p < g.primCount; p++) per.set(ch[p], (per.get(ch[p]) ?? 0) + 1);
  assert.deepEqual([...per.values()], [16, 16, 16, 16, 16, 16]);
  // split points: the same corners as before, open along the twelve edges only
  assert.equal(g.primCount, 96);
  assert.equal(stats(g).mesh.openEdges, 12 * 4 * 2);
});

test('a capped cylinder: two caps and one side rolled out flat, cut along one line', async () => {
  for (const capPolygon of [false, true]) {
    const g = await runOp('uv', [cylinder(0.5, 1.5, 32, 6, { capPolygon })]);
    const d = g.detail.uv;
    assert.equal(d.charts, 3, `capPolygon ${capPolygon}: ${d.charts} charts`);
    assert.equal(d.topologyCuts, 6, 'the side (a tube) is cut open along one line of six edges');
    zero(d.distortion);
    assert.equal(d.pack.overlapTexels, 0);
    // the side is a rectangle: 2 pi r by h, at the density of the caps
    const uv = uvOf(g), ch = g.prims.data('chart'), side = ch[0];
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (let p = 0; p < g.primCount; p++) if (ch[p] === side) for (let v = g.primStart[p]; v < g.primStart[p + 1]; v++) { const i = g.vertPoint[v]; u0 = Math.min(u0, uv.d[i * 2]); u1 = Math.max(u1, uv.d[i * 2]); v0 = Math.min(v0, uv.d[i * 2 + 1]); v1 = Math.max(v1, uv.d[i * 2 + 1]); }
    const long = Math.max(u1 - u0, v1 - v0), short = Math.min(u1 - u0, v1 - v0), perim = 32 * 2 * 0.5 * Math.sin(Math.PI / 32);
    assert.ok(Math.abs(long / short - perim / 1.5) < 1e-3, `side ${long.toFixed(4)} x ${short.toFixed(4)}, want ratio ${(perim / 1.5).toFixed(4)}`);
    assert.ok(Math.abs(long / d.pack.texelDensity * 1024 - perim) < 1e-3 * perim, 'the side keeps the texel density');
  }
});

// the planar faces of a mesh (faces joined across edges where they lie in one plane), each with its faces and area
function flatFaces(g) {
  const E = meshEdges(g), P = g.P, st = g.primStart, vp = g.vertPoint, N = E.normal, id = new Int32Array(g.primCount).fill(-1), out = [];
  let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i++) { lo[i % 3] = Math.min(lo[i % 3], P[i]); hi[i % 3] = Math.max(hi[i % 3], P[i]); }
  const tol = 1e-5 * Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  const order = [...Array(g.primCount).keys()].sort((a, b) => E.area[b] - E.area[a]);
  for (const s0 of order) {
    if (id[s0] >= 0) continue;
    const n = [N[s0 * 3], N[s0 * 3 + 1], N[s0 * 3 + 2]], o = vp[st[s0]] * 3, d0 = n[0] * P[o] + n[1] * P[o + 1] + n[2] * P[o + 2], list = [s0];
    id[s0] = out.length;
    for (let q = 0; q < list.length; q++) {
      const p = list[q];
      for (let v = st[p]; v < st[p + 1]; v++) {
        const k = E.edgeOf[v]; if (k < 0 || E.heStart[k + 1] - E.heStart[k] !== 2) continue;
        const h = E.he[E.heStart[k]] === v ? E.he[E.heStart[k] + 1] : E.he[E.heStart[k]], w = E.primOf[h];
        if (id[w] >= 0 || N[w * 3] * n[0] + N[w * 3 + 1] * n[1] + N[w * 3 + 2] * n[2] < 0.5) continue;
        let ok = true; for (let u = st[w]; u < st[w + 1] && ok; u++) { const i = vp[u] * 3; ok = Math.abs(n[0] * P[i] + n[1] * P[i + 1] + n[2] * P[i + 2] - d0) <= tol; }
        if (ok) { id[w] = out.length; list.push(w); }
      }
    }
    out.push({ faces: list, area: list.reduce((a, p) => a + E.area[p], 0), normal: n });
  }
  return out;
}
// the affine map from a flat face's points (in its own plane) to their uvs, least squares: its singular values and the
// largest residual, as a share of the face's size in uv
function affineFit(g, faces, normal) {
  const uv = uvOf(g), P = g.P, n = normal, ax = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  let e1 = [n[1] * ax[2] - n[2] * ax[1], n[2] * ax[0] - n[0] * ax[2], n[0] * ax[1] - n[1] * ax[0]]; const l = Math.hypot(...e1); e1 = e1.map(x => x / l);
  const e2 = [n[1] * e1[2] - n[2] * e1[1], n[2] * e1[0] - n[0] * e1[2], n[0] * e1[1] - n[1] * e1[0]];
  const rows = [];
  for (const p of faces) for (let v = g.primStart[p]; v < g.primStart[p + 1]; v++) {
    const i = g.vertPoint[v], j = uv.per === 'vertex' ? v : i, x = P[i * 3] * e1[0] + P[i * 3 + 1] * e1[1] + P[i * 3 + 2] * e1[2], y = P[i * 3] * e2[0] + P[i * 3 + 1] * e2[1] + P[i * 3 + 2] * e2[2];
    rows.push([x, y, uv.d[j * 2], uv.d[j * 2 + 1]]);
  }
  // normal equations for u = a x + b y + c and v = d x + e y + f
  const S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], bu = [0, 0, 0], bv = [0, 0, 0];
  for (const [x, y, u, w] of rows) { const r = [x, y, 1]; for (let a = 0; a < 3; a++) { for (let b = 0; b < 3; b++) S[a][b] += r[a] * r[b]; bu[a] += r[a] * u; bv[a] += r[a] * w; } }
  const solve = b => { const M = S.map((r, i) => [...r, b[i]]); for (let c = 0; c < 3; c++) { let piv = c; for (let r = c + 1; r < 3; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r; [M[c], M[piv]] = [M[piv], M[c]]; for (let r = 0; r < 3; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k < 4; k++) M[r][k] -= f * M[c][k]; } } return M.map((r, i) => r[3] / M[i][i]); };
  const [a, b, c] = solve(bu), [d, e, f] = solve(bv);
  let res = 0, u0 = Infinity, u1 = -Infinity;
  for (const [x, y, u, w] of rows) { res = Math.max(res, Math.hypot(a * x + b * y + c - u, d * x + e * y + f - w)); u0 = Math.min(u0, u); u1 = Math.max(u1, u); }
  const ss = a * a + b * b + d * d + e * e, det = a * e - b * d, disc = Math.sqrt(Math.max(0, ss * ss - 4 * det * det));
  return { s1: Math.sqrt((ss + disc) / 2), s2: Math.sqrt(Math.max(0, (ss - disc) / 2)), det, residual: res / (u1 - u0) };
}
// every flat face of `src` bigger than `share` of its area in one chart of `g` (same prims: uv only splits points)
function flatFacesWhole(src, g, share = 0.002) {
  const ch = g.prims.data('chart'), faces = flatFaces(src), total = faces.reduce((a, f) => a + f.area, 0), big = faces.filter(f => f.area > share * total);
  return { big, split: big.filter(f => new Set(f.faces.map(p => ch[p])).size > 1) };
}

test('a flat plate with holes lies flat in one chart, uncut, an exact similarity of its plane', async () => {
  const g = await runOp('uv', [holedPlate(2, 0.5, 32)]);
  const d = g.detail.uv;
  assert.equal(d.charts, 1);
  assert.equal(d.topologyCuts, 0, 'a flat chart needs no cut to reach its hole');
  zero(d.distortion);
  // a drilled plate (boolean: three holes and a keyhole slot through it), its face as a dial's would be: one chart each, and
  // the face's uv an exact similarity of the plane (equal singular values, no shear, nothing off it by more than rounding)
  const plate = prism([[-0.15, -0.1], [0.15, -0.1], [0.15, 0.1], [-0.15, 0.1]], -0.002, 0.002);
  const drilled = await runOp('boolean', [plate, rod(0.02, -0.01, 0.01, 48, -0.08, 0), rod(0.012, -0.01, 0.01, 40, 0.05, 0.04), rod(0.012, -0.01, 0.01, 40, 0.05, -0.04), box(0.006, 0.02, 0.03, 1, [0.1, 0, 0])], { operation: 'difference' });
  for (const [label, src] of [['drilled', drilled], ['drilled and bevelled', await runOp('bevel', [drilled], { width: 0.0008, segments: 3 })]]) {
    const u = await runOp('uv', [src]);
    const top = flatFaces(src).sort((a, b) => b.area - a.area).find(f => f.normal[1] > 0.99);
    const ch = u.prims.data('chart');
    assert.equal(new Set(top.faces.map(p => ch[p])).size, 1, `${label}: the face is one chart`);
    const fit = affineFit(u, top.faces, top.normal);
    assert.ok(Math.abs(fit.s1 / fit.s2 - 1) < 1e-5, `${label}: singular values ${fit.s1} and ${fit.s2}`);
    assert.ok(fit.residual < 1e-5, `${label}: residual ${fit.residual} of the face's size`);
    assert.ok(Math.abs(fit.det) > 0, label);
    assert.equal(u.detail.uv.pack.overlapTexels, 0, label);
  }
});

test('hard surface: a machined bracket keeps every flat face whole and packs over 60 % of the square', async () => {
  const { plate, boss, cutters } = bracketParts();
  const body = await runOp('boolean', [plate, boss], { operation: 'union' });
  const carved = await runOp('boolean', [body, ...cutters], { operation: 'difference' });
  for (const segments of [2, 4]) {
    const src = await runOp('bevel', [carved], { width: 0.035, segments, angle: 30 });
    const g = await runOp('uv', [src]);
    const d = g.detail.uv, { big, split } = flatFacesWhole(src, g);
    assert.equal(split.length, 0, `${segments} segments: ${split.length} of ${big.length} flat faces cut by a seam`);
    assert.ok(big.length >= 15, `${big.length} flat faces`);
    assert.ok(d.pack.efficiency > 0.6, `${segments} segments: efficiency ${d.pack.efficiency}`);
    assert.equal(d.pack.overlapTexels, 0); assert.equal(d.flipped, 0);
    assert.ok(d.distortion.conformal.mean < 1.01 && d.distortion.area.mean < 1.01, JSON.stringify(d.distortion));
    inSquare(g);
  }
});

test('hard surface: a clock wheel (teeth and crossings cut, edges rounded) has each face in one chart, laid flat exactly', async () => {
  const cut = await runOp('boolean', clockWheel({ teeth: 60, windows: 4 }), { operation: 'difference' });
  assert.equal(cut.detail.boolean.genus, 5, 'four crossings and the arbor hole');
  const src = await runOp('bevel', [cut], { width: 0.0002, segments: 2 });
  const t0 = performance.now(), g = await runOp('uv', [src]), ms = performance.now() - t0;
  const d = g.detail.uv, ch = g.prims.data('chart');
  // the two faces: the largest flat faces, facing up and down
  const faces = flatFaces(src).sort((a, b) => b.area - a.area).slice(0, 2);
  assert.ok(faces.every(f => Math.abs(f.normal[1]) > 0.999), 'the two largest flat faces are the wheel\'s faces');
  for (const f of faces) {
    assert.equal(new Set(f.faces.map(p => ch[p])).size, 1, 'one chart, holes and all');
    const fit = affineFit(g, f.faces, f.normal);
    assert.ok(Math.abs(fit.s1 / fit.s2 - 1) < 1e-5 && fit.residual < 1e-5, JSON.stringify(fit));
  }
  const { split } = flatFacesWhole(src, g);
  assert.equal(split.length, 0, 'no flat face cut');
  assert.equal(d.pack.overlapTexels, 0); assert.equal(d.flipped, 0);
  assert.ok(d.distortion.conformal.mean < 1.01 && d.distortion.angle.mean < 0.2 && d.distortion.area.mean < 1.01, JSON.stringify(d.distortion));
  assert.ok(ms < 40000, `${ms.toFixed(0)} ms`);
});

test('hard surface: a faceted cylinder with rounded rims unrolls its side whole; a rounded box keeps its faces exact', async () => {
  for (const sides of [16, 32]) {
    const c = await runOp('boolean', [cylinder(0.3, 1.2, sides, 1, { capPolygon: true })]);
    const src = await runOp('bevel', [c], { width: 0.03, segments: 3, angle: 30 });
    const g = await runOp('uv', [src]), ch = g.prims.data('chart');
    // the side: every facet (the flat faces facing sideways) in one chart, which is a rectangle at the caps' density
    const side = flatFaces(src).filter(f => Math.abs(f.normal[1]) < 1e-6 && f.area > 0.01);
    assert.equal(side.length, sides);
    assert.equal(new Set(side.flatMap(f => f.faces.map(p => ch[p]))).size, 1, `${sides} sides: the side in one chart`);
    assert.equal(flatFacesWhole(src, g).split.length, 0);
    assert.ok(g.detail.uv.pack.efficiency > 0.6, `${sides} sides: efficiency ${g.detail.uv.pack.efficiency}`);
    assert.equal(g.detail.uv.pack.overlapTexels, 0);
  }
  const src = await runOp('bevel', [box(1, 0.6, 0.8, 1)], { width: 0.05, segments: 4 });
  const g = await runOp('uv', [src]), d = g.detail.uv;
  const faces = flatFaces(src).filter(f => f.area > 0.1);
  assert.equal(faces.length, 6);
  for (const f of faces) {
    const fit = affineFit(g, f.faces, f.normal);
    assert.ok(Math.abs(fit.s1 / fit.s2 - 1) < 1e-5 && fit.residual < 1e-5, `a face: ${JSON.stringify(fit)}`);
  }
  assert.equal(flatFacesWhole(src, g).split.length, 0);
  assert.ok(d.pack.efficiency > 0.7, `efficiency ${d.pack.efficiency}`);
  assert.equal(d.pack.overlapTexels, 0); assert.equal(d.flipped, 0);
  assert.ok(d.distortion.area.max < 1.5, JSON.stringify(d.distortion));
});

test('a sphere keeps shapes, and its stretch stays within the conformal bound for its charts', async () => {
  const src = sphere(1, 5);
  const g = await runOp('uv', [src], { output: 'vertex' });
  const d = g.detail.uv;
  assert.equal(d.charts, 8, 'a sphere holds 4 pi: eight charts at the default budget of 2 sr');
  assert.ok(d.distortion.conformal.mean < 1.01 && d.distortion.angle.mean < 0.5, `shapes kept: ${JSON.stringify(d.distortion)}`);
  assert.equal(d.flipped, 0); assert.equal(d.pack.overlapTexels, 0);
  // each chart: the stretch in area from its least to its most stretched triangles (the 1st to 99th percentile) against
  // stereographic projection's sec^4(theta / 2) for the cap of the chart's own angular radius theta
  const P = src.P, uv = g.verts.data('uv'), ch = g.prims.data('chart'), charts = new Map();
  for (let p = 0; p < g.primCount; p++) {
    const [a, b, c] = [0, 1, 2].map(k => g.vertPoint[p * 3 + k]), w = [0, 1, 2].map(k => p * 3 + k);
    const cen = [0, 1, 2].map(i => (P[a * 3 + i] + P[b * 3 + i] + P[c * 3 + i]) / 3), l = Math.hypot(...cen);
    const e = [0, 1, 2].map(i => P[b * 3 + i] - P[a * 3 + i]), f = [0, 1, 2].map(i => P[c * 3 + i] - P[a * 3 + i]);
    const A3 = Math.hypot(e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]) / 2;
    const A2 = ((uv[w[1] * 2] - uv[w[0] * 2]) * (uv[w[2] * 2 + 1] - uv[w[0] * 2 + 1]) - (uv[w[1] * 2 + 1] - uv[w[0] * 2 + 1]) * (uv[w[2] * 2] - uv[w[0] * 2])) / 2;
    if (!charts.has(ch[p])) charts.set(ch[p], []);
    charts.get(ch[p]).push({ r: A2 / A3, n: cen.map(x => x / l) });
  }
  for (const [c, list] of charts) {
    const m = [0, 1, 2].map(i => list.reduce((s, t) => s + t.n[i], 0)), ml = Math.hypot(...m);
    const theta = Math.max(...list.map(t => Math.acos(Math.min(1, (t.n[0] * m[0] + t.n[1] * m[1] + t.n[2] * m[2]) / ml))));
    const r = list.map(t => t.r).sort((x, y) => x - y), q = f => r[Math.floor(f * (r.length - 1))];
    const stretch = q(0.99) / q(0.01), bound = 1 / Math.cos(theta / 2) ** 4;
    assert.ok(stretch <= bound * 1.05, `chart ${c}: stretch ${stretch.toFixed(3)}, bound for a ${(theta * 180 / Math.PI).toFixed(1)} degree cap ${bound.toFixed(3)}`);
    assert.ok(stretch > 1.05, `chart ${c}: a curved chart cannot be flat (${stretch.toFixed(3)})`);
  }
  // a smaller budget: more charts, less stretch
  const g2 = await runOp('uv', [src], { curvature: 0.6 });
  assert.ok(g2.detail.uv.charts > 16, `${g2.detail.uv.charts} charts at 0.6 sr`);
  assert.ok(g2.detail.uv.distortion.area.mean < d.distortion.area.mean, `area stretch ${g2.detail.uv.distortion.area.mean} at 0.6 sr, ${d.distortion.area.mean} at 2`);
});

test('a torus and a UV sphere: disks only, nothing turned over or overlapping', async () => {
  for (const [name, src] of [['torus', torus()], ['uv sphere', (await cook(graph('t', g => g.sphere('s', { rows: 24, cols: 48 })), { cacheDir: tempDir() })).values.get('s')]]) {
    const g = await runOp('uv', [src]);
    const d = g.detail.uv;
    assert.equal(d.flipped, 0, name); assert.equal(d.pack.overlapTexels, 0, name);
    assert.ok(d.distortion.conformal.mean < 1.05, `${name}: ${JSON.stringify(d.distortion)}`);
    inSquare(g);
  }
});

test('packing: charts of many sizes fill the square; padding keeps them apart', async () => {
  // twelve boxes of different sizes: 72 rectangles
  const parts = [];
  for (let i = 0; i < 12; i++) parts.push(box(0.3 + (i % 4) * 0.25, 0.2 + (i % 3) * 0.3, 0.4 + (i % 5) * 0.15, 1, [i * 2, 0, 0]));
  const P = [], polys = [];
  for (const b of parts) { const o = P.length / 3; P.push(...b.P); for (let p = 0; p < b.primCount; p++) polys.push(Array.from(b.vertPoint.subarray(b.primStart[p], b.primStart[p + 1]), x => x + o)); }
  const many = mesh(P, polys);
  const g = await runOp('uv', [many], { padding: 2 });
  const d = g.detail.uv;
  assert.equal(d.charts, 72);
  assert.ok(d.pack.efficiency > 0.7, `efficiency ${d.pack.efficiency}`);
  assert.equal(d.pack.overlapTexels, 0);
  // padding: no two charts closer than 2 texels (at 1024): rasterise each chart grown by a texel and look for contact
  const res = 1024, owner = new Int32Array(res * res).fill(-1), uv = g.points.data('uv'), ch = g.prims.data('chart');
  let touching = 0;
  for (let p = 0; p < g.primCount; p++) {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let v = g.primStart[p]; v < g.primStart[p + 1]; v++) { const i = g.vertPoint[v]; x0 = Math.min(x0, uv[i * 2]); x1 = Math.max(x1, uv[i * 2]); y0 = Math.min(y0, uv[i * 2 + 1]); y1 = Math.max(y1, uv[i * 2 + 1]); }
    for (let y = Math.floor(y0 * res - 0.9); y <= Math.floor(y1 * res + 0.9); y++) for (let x = Math.floor(x0 * res - 0.9); x <= Math.floor(x1 * res + 0.9); x++) {
      if (x < 0 || y < 0 || x >= res || y >= res) continue;
      const o = owner[y * res + x];
      if (o >= 0 && o !== ch[p]) touching++; else owner[y * res + x] = ch[p];
    }
  }
  assert.equal(touching, 0, 'charts grown by most of a texel never meet');
});

test('texel density: fixed when asked; too large is an error naming what fits', async () => {
  const src = box(1, 1, 1, 2);
  const g = await runOp('uv', [src], { texelDensity: 256, resolution: 1024 });
  assert.equal(g.detail.uv.pack.texelDensity, 256);
  // a unit face at 256 texels a metre is a quarter of the square wide
  const uv = g.points.data('uv'), ch = g.prims.data('chart');
  let x0 = Infinity, x1 = -Infinity;
  for (let p = 0; p < g.primCount; p++) if (ch[p] === 0) for (let v = g.primStart[p]; v < g.primStart[p + 1]; v++) { const i = g.vertPoint[v]; x0 = Math.min(x0, uv[i * 2]); x1 = Math.max(x1, uv[i * 2]); }
  assert.ok(Math.abs((x1 - x0) - 0.25) < 1e-4, `face ${x1 - x0} wide`);
  const err = await rejectsWith('uv_overflow', () => runOp('uv', [src], { texelDensity: 2000, resolution: 1024 }));
  assert.match(err.hint, /about \d+/);
});

test('seams from an expression; vertex output keeps the mesh closed; the same every run', async () => {
  // a flat grid with a vertex attribute marking the sides along x = 0: two charts
  const n = 8, P = [], polys = [];
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) P.push(i / n - 0.5, 0, j / n - 0.5);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const a = j * (n + 1) + i; polys.push([a, a + n + 1, a + n + 2, a + 1]); }
  const grid = mesh(P, polys), seam = new Float32Array(grid.vertCount);
  for (let v = 0; v < grid.vertCount; v++) { const p = Math.floor(v / 4), next = v % 4 === 3 ? v - 3 : v + 1; const x1 = grid.P[grid.vertPoint[v] * 3], x2 = grid.P[grid.vertPoint[next] * 3]; if (Math.abs(x1) < 1e-6 && Math.abs(x2) < 1e-6) seam[v] = 1; void p; }
  grid.verts.set('seam', 'f32', 1, seam);
  const g = await runOp('uv', [grid], { seams: 'seam > 0' });
  assert.equal(g.detail.uv.charts, 2);
  assert.equal(g.detail.uv.hardSeams, n);
  zero(g.detail.uv.distortion);
  const h = await runOp('uv', [grid], { seams: 'abs(P.z) < 0.01 && open == 0' });
  assert.equal(h.detail.uv.charts, 2, 'a seam along z = 0 by position');
  await rejectsWith('unknown_name', () => runOp('uv', [grid], { seams: 'sseam > 0' }));
  // vertex output: points shared, closed
  const c = cylinder(0.5, 1, 24, 3);
  const v1 = await runOp('uv', [c], { output: 'vertex' }), v2 = await runOp('uv', [c], { output: 'vertex' });
  assert.equal(v1.pointCount, c.pointCount);
  assert.equal(stats(v1).mesh.openEdges, 0);
  assert.deepEqual(Array.from(v1.verts.data('uv')), Array.from(v2.verts.data('uv')), 'the same every run');
  const m = uvMetrics(v1, v1.verts.data('uv'));
  assert.equal(m.overlapTexels, 0);
});

test('in a graph: describe-able settings, detail for asserts', async () => {
  const v = (await cook(graph('t', g => {
    const b = g.box('b', { size: [1, 1, 1], divisions: 2 });
    const u = g.uv('u', b, { padding: 8, resolution: 2048 });
    g.assert('flat', u, { expect: ['detail.uv.distortion.area.max < 1.001', 'detail.uv.pack.overlapTexels == 0', 'detail.uv.charts == 6'] });
  }), { cacheDir: tempDir() }));
  assert.ok(v.asserts.every(a => a.ok), JSON.stringify(v.asserts));
});

test('degenerate polygons: a side of no length and corners in a line neither stretch nor fold their chart', async () => {
  // a sphere (curved: its charts are solved, not laid flat), one triangle made a polygon with a corner twice (a second point
  // in the same place), another with two corners on one of its sides
  const src = sphere(1, 3), P = Array.from(src.P), polys = [];
  for (let p = 0; p < src.primCount; p++) polys.push(Array.from(src.vertPoint.subarray(src.primStart[p], src.primStart[p + 1])));
  const twin = P.length / 3, [a, b, c] = polys[10];
  P.push(P[b * 3], P[b * 3 + 1], P[b * 3 + 2]);
  polys[10] = [a, twin, b, c];
  const [d, e, f] = polys[200], m1 = P.length / 3, m2 = m1 + 1;
  for (const t of [1 / 3, 2 / 3]) P.push(...[0, 1, 2].map(k => P[d * 3 + k] + (P[e * 3 + k] - P[d * 3 + k]) * t));
  polys[200] = [d, m1, m2, e, f];
  for (const output of ['point', 'vertex']) {
    const g = await runOp('uv', [mesh(P, polys)], { output }), u = g.detail.uv;
    assert.equal(u.pack.overlapTexels, 0, `${output}: ${JSON.stringify(u.pack.overlap)}`);
    assert.equal(u.flipped, 0, output);
    const uvAt = (prim, k) => { const v = g.primStart[prim] + k, d2 = uvOf(g), i = d2.per === 'vertex' ? v : g.vertPoint[v]; return [d2.d[i * 2], d2.d[i * 2 + 1]]; };
    // the twin corner on its point; the corners on the side where they lie along it
    const t0 = uvAt(10, 1), t1 = uvAt(10, 2);
    assert.ok(Math.hypot(t0[0] - t1[0], t0[1] - t1[1]) < 1e-6, `${output}: twin corners at ${t0} and ${t1}`);
    const q = [0, 1, 2, 3].map(k => uvAt(200, k));
    for (const [k, t] of [[1, 1 / 3], [2, 2 / 3]]) {
      const want = [q[0][0] + (q[3][0] - q[0][0]) * t, q[0][1] + (q[3][1] - q[0][1]) * t], len = Math.hypot(q[3][0] - q[0][0], q[3][1] - q[0][1]);
      assert.ok(Math.hypot(q[k][0] - want[0], q[k][1] - want[1]) < 0.02 * len, `${output}: corner ${k} at ${q[k]}, on the side at ${want}`);
    }
  }
});

// each chart's stretch in area (its most against its least stretched triangles, 1st to 99th percentile, slivers left out),
// and the faces of each chart
function chartStretch(g) {
  const E = meshEdges(g), uv = uvOf(g), P = g.P, ch = g.prims.data('chart'), per = new Map();
  for (let p = 0; p < g.primCount; p++) {
    const s0 = g.primStart[p], n = g.primStart[p + 1] - s0;
    for (let k = 1; k + 1 < n; k++) {
      const vs = [s0, s0 + k, s0 + k + 1], pt = vs.map(v => g.vertPoint[v]), t = vs.map(v => (uv.per === 'vertex' ? v : g.vertPoint[v]));
      const e = [0, 1, 2].map(i => P[pt[1] * 3 + i] - P[pt[0] * 3 + i]), f = [0, 1, 2].map(i => P[pt[2] * 3 + i] - P[pt[0] * 3 + i]);
      const A3 = Math.hypot(e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]) / 2, l = Math.max(Math.hypot(...e), Math.hypot(...f));
      if (A3 < 1e-6 * l * l) continue;
      const A2 = ((uv.d[t[1] * 2] - uv.d[t[0] * 2]) * (uv.d[t[2] * 2 + 1] - uv.d[t[0] * 2 + 1]) - (uv.d[t[1] * 2 + 1] - uv.d[t[0] * 2 + 1]) * (uv.d[t[2] * 2] - uv.d[t[0] * 2])) / 2;
      const c = per.get(ch[p]) ?? per.set(ch[p], { r: [], faces: new Set() }).get(ch[p]); c.r.push(A2 / A3); c.faces.add(p);
    }
    void E;
  }
  return [...per.values()].map(c => { c.r.sort((a, b) => a - b); const q = x => c.r[Math.floor(x * (c.r.length - 1))]; return { stretch: q(0.99) / q(0.01), faces: c.faces }; });
}
// the curvature budget's stretch (the default 2 sr): sec^4 of half a cap's angle
const BUDGET = 1 / Math.cos(Math.acos(1 - 2 / (2 * Math.PI)) / 2) ** 4;

test('bands: a bevelled coin\'s rim is charted as a few rectangles holding its bevels and wall together', async () => {
  const coin = await runOp('boolean', [rod(0.012, -0.001, 0.001, 192)], { polygons: true });
  const src = await runOp('bevel', [coin], { width: 0.0002, segments: 2, edges: 'angle > 60 && convex > 0' });
  const g = await runOp('uv', [src]), d = g.detail.uv, E = meshEdges(src), kind = src.prims.data('bevel');
  assert.ok(d.bands >= 1, `bands ${d.bands}`);
  // the rim: the wall's faces and the bevels' strips; its charts hold both, and each is near a rectangle
  const rim = new Set(); for (let p = 0; p < src.primCount; p++) if (Math.abs(E.normal[p * 3 + 1]) < 0.99) rim.add(p);
  const per = chartStretch(g).filter(c => [...c.faces].some(p => rim.has(p)));
  assert.ok(per.length <= 8, `${per.length} charts round the rim`);
  const ch = g.prims.data('chart'), uv = uvOf(g);
  for (const c of per) {
    assert.ok(c.stretch <= BUDGET, `stretch ${c.stretch}`);
    const kinds = new Set([...c.faces].map(p => kind[p])); assert.ok(kinds.has(0) && kinds.has(1), 'bevels and wall in one chart');
    // fill of its smallest rectangle (the rectangle along its own long side)
    const pts = []; for (const p of c.faces) for (let v = g.primStart[p]; v < g.primStart[p + 1]; v++) { const i = uv.per === 'vertex' ? v : g.vertPoint[v]; pts.push([uv.d[i * 2], uv.d[i * 2 + 1]]); }
    let area = 0; for (const p of c.faces) { const s0 = g.primStart[p], n = g.primStart[p + 1] - s0; for (let k = 1; k + 1 < n; k++) { const at = j => { const i = uv.per === 'vertex' ? s0 + j : g.vertPoint[s0 + j]; return [uv.d[i * 2], uv.d[i * 2 + 1]]; }; const [a, b, e] = [at(0), at(k), at(k + 1)]; area += Math.abs((b[0] - a[0]) * (e[1] - a[1]) - (b[1] - a[1]) * (e[0] - a[0])) / 2; } }
    let best = Infinity; for (let i = 0; i < 180; i++) { const th = Math.PI * i / 180, cs = Math.cos(th), sn = Math.sin(th); let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity; for (const [x, y] of pts) { const u = x * cs + y * sn, v = -x * sn + y * cs; x0 = Math.min(x0, u); x1 = Math.max(x1, u); y0 = Math.min(y0, v); y1 = Math.max(y1, v); } best = Math.min(best, (x1 - x0) * (y1 - y0)); }
    assert.ok(area / best > 0.9, `a rim chart fills ${(area / best).toFixed(3)} of its rectangle`);
    void ch;
  }
  assert.equal(d.pack.overlapTexels, 0); assert.equal(d.flipped, 0);
});

test('bands: a bevelled 96-tooth cycloidal wheel makes a few hundred charts, each within the stretch budget, faces exact', async () => {
  // the wheel as the demo makes its wheels: the teeth cut with their cycloidal cutters, crossed out to six spokes, an arbor
  // hole; cut with polygons; every convex edge bevelled 0.1 mm in two segments
  const [blank, spaces, info] = cycloidalWheelParts({ N: 96 });
  const toXY = gm => { const P = gm.P; for (let i = 0; i < P.length; i += 3) { const y = P[i + 1]; P[i + 1] = -P[i + 2]; P[i + 2] = y; } return gm; };
  const t = 0.0021, rim = info.rootR - 0.0025, hub = info.R * 0.18, spoke = info.R * 0.07, cutters = [];
  for (let k = 0; k < 6; k++) {
    const a0 = 2 * Math.PI * k / 6, a1 = 2 * Math.PI * (k + 1) / 6, da = Math.asin(spoke / 2 / rim), db = Math.asin(spoke / 2 / hub), pts = [];
    for (let i = 0; i <= 40; i++) { const a = a0 + da + (a1 - a0 - 2 * da) * i / 40; pts.push([rim * Math.cos(a), rim * Math.sin(a)]); }
    for (let i = 0; i <= 8; i++) { const a = a1 - db - (a1 - a0 - 2 * db) * i / 8; pts.push([hub * Math.cos(a), hub * Math.sin(a)]); }
    cutters.push(toXY(prism(pts.map(([x, y]) => [x, -y]), -t, t)));
  }
  cutters.push(toXY(rod(0.0012, -t, t, 24)));
  const cut = await runOp('boolean', [blank, spaces, ...cutters], { operation: 'difference', polygons: true });
  assert.equal(cut.detail.boolean.genus, 7);
  const src = await runOp('bevel', [cut], { width: 0.0001, segments: 2, edges: 'angle > 60 && convex > 0' });
  const t0 = performance.now(), g = await runOp('uv', [src], { resolution: 2048, padding: 2 }), ms = performance.now() - t0, d = g.detail.uv;
  assert.ok(d.charts < 600, `${d.charts} charts (bands ${d.bands}, merged ${d.merged})`);
  assert.ok(d.bands > 100, `${d.bands} bands`);
  assert.ok(d.pack.efficiency > 0.25, `efficiency ${d.pack.efficiency}`);
  assert.equal(d.pack.overlapTexels, 0); assert.equal(d.flipped, 0);
  const worst = Math.max(...chartStretch(g).map(c => c.stretch));
  assert.ok(worst <= BUDGET * 1.001, `worst chart stretch ${worst} (budget ${BUDGET})`);
  assert.ok(d.distortion.conformal.mean < 1.01 && d.distortion.area.mean < 1.01, JSON.stringify(d.distortion));
  // the two faces: one chart each, exact
  const faces = flatFaces(src).sort((a, b) => b.area - a.area).slice(0, 2), ch = g.prims.data('chart');
  for (const f of faces) {
    assert.ok(Math.abs(f.normal[2]) > 0.999);
    assert.equal(new Set(f.faces.map(p => ch[p])).size, 1);
    const fit = affineFit(g, f.faces, f.normal);
    assert.ok(Math.abs(fit.s1 / fit.s2 - 1) < 1e-5 && fit.residual < 1e-5, JSON.stringify(fit));
  }
  assert.equal(flatFacesWhole(src, g).split.length, 0);
  assert.ok(ms < 20000, `${ms.toFixed(0)} ms`);
});
