// bevel: edges rounded or chamfered, with clean corners.
// - A bevelled cube against exact answers: its flat faces keep (L - 2w)^2 each; each edge's strip is (L - 2w) times the
//   profile's length (2 n w sin(pi / 4n) for a round one); a chamfer's volume is L^3 - 6 w^2 (L - 2w) - 20/3 w^3; a round
//   bevel's volume tends to the rounded box's (L - 2w)^3 + 6 (L - 2w)^2 w + 3 pi (L - 2w) w^2 + 4/3 pi w^3, closer with
//   more segments, and its corners to a sphere's octant (pi w^2 / 2 each); profile 0.25 is a chamfer however many segments.
// - One edge bevelled on its own runs the full length and ends in the end faces: exactly L times its profile's area removed.
// - Every result is closed, manifold and wound one way, with the same genus as before (a box, an octahedron's four-edge
//   corners, a cylinder's rims, a boolean result with holes and concave steps, concave edges that fill instead of cut).
// - Normals are smooth across a round bevel (one normal per point inside it, meeting the flat faces' within half a step)
//   and sharp across a chamfer.
// - Clamping: 'local' holds back only the points that must be, 'global' narrows the whole bevel, 'off' is an error naming
//   the widest that fits. Edges by an expression; prim attributes ride along; the same every run.
// - Features closer than twice the width (a hole near a slot, two holes, a clock wheel's teeth and crossings): no two
//   triangles of the result cross; each bevel stops short of the middle between them, eases back to full width along its
//   strip, and stays full width where nothing is near; a point a boolean left in a straight edge does not pinch a corner.
// - A real clock wheel (96 cycloidal teeth sampled finely, cut from a blank, given as triangles or as whole polygons, with
//   and without the nanometre pairs of points a boolean leaves where blank and cutters nearly meet): nothing turned over or
//   crossing, closed, no point held back to under half the width, in well under a few seconds.
// - Flat faces never folded over themselves or twisted into bow-ties, on the shapes that did: a plate's end against a bar's
//   side given as whole polygons (one far face beside two ends of bevels), notches with floors round a nut (corners bent
//   along a crease that is not bevelled), a raised pad whose side is lower than the bevel over a ridged face.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stats } from '../../src/index.js';
import { meshEdges } from '../../src/geo/edges.js';
import { runOp, box, cylinder, mesh, areaVolume, clockWheelParts, cycloidalWheelParts, prism } from './shapes.js';
import { rejectsWith } from './helpers.js';
import { selfIntersections } from './intersect.js';
import { firstContact } from '../../src/geo/bevel.js';
import { edgeAngles } from '../../src/geo/edges.js';

// closed, manifold, every edge's two sides running opposite ways; and the Euler characteristic (genus)
function sound(g, what) {
  const m = stats(g).mesh, E = meshEdges(g);
  assert.equal(m.openEdges, 0, `${what}: open edges`); assert.equal(m.nonManifoldEdges, 0, `${what}: non-manifold edges`); assert.equal(m.degenerate, 0, `${what}: degenerate`);
  let bad = 0; for (let k = 0; k < E.count; k++) { const h0 = E.he[E.heStart[k]], h1 = E.he[E.heStart[k] + 1]; if (g.vertPoint[h0] !== g.vertPoint[E.next[h1]]) bad++; }
  assert.equal(bad, 0, `${what}: edges whose faces disagree about which way they face`);
  return g.pointCount - E.count + g.primCount;
}
const areaOf = (g, which) => { let A = 0; const b = g.prims.data('bevel'), P = g.P; for (let p = 0; p < g.primCount; p++) { if (!which(b[p])) continue; const s = g.primStart[p], e = g.primStart[p + 1], a = g.vertPoint[s] * 3; for (let v = s + 1; v + 1 < e; v++) { const i = g.vertPoint[v] * 3, j = g.vertPoint[v + 1] * 3; const ux = P[i] - P[a], uy = P[i + 1] - P[a + 1], uz = P[i + 2] - P[a + 2], wx = P[j] - P[a], wy = P[j + 1] - P[a + 1], wz = P[j + 2] - P[a + 2]; A += Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx) / 2; } } return A; };
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} against ${b}`);
const L = 1, w = 0.1;

test('a bevelled cube: flat faces, strips, corners and volume against exact answers', async () => {
  const chamfer = await runOp('bevel', [box(L, L, L)], { width: w, segments: 1 });
  assert.equal(sound(chamfer, 'chamfer'), 2);
  near(areaVolume(chamfer).volume, L ** 3 - 6 * w * w * (L - 2 * w) - 20 / 3 * w ** 3, 1e-6, 'chamfer volume');
  near(areaOf(chamfer, b => b === 0), 6 * (L - 2 * w) ** 2, 1e-6, 'chamfer: flat faces');
  near(areaOf(chamfer, b => b === 1), 12 * (L - 2 * w) * w * Math.SQRT2, 1e-6, 'chamfer: strips');
  near(areaOf(chamfer, b => b === 2), 8 * Math.sqrt(3) / 4 * 2 * w * w, 1e-6, 'chamfer: corner triangles (equilateral, sides w sqrt 2)');
  const rounded = (L - 2 * w) ** 3 + 6 * (L - 2 * w) ** 2 * w + 3 * Math.PI * (L - 2 * w) * w * w + 4 / 3 * Math.PI * w ** 3;
  let lastErr = Infinity;
  for (const n of [2, 4, 8, 16]) {
    const g = await runOp('bevel', [box(L, L, L)], { width: w, segments: n });
    assert.equal(sound(g, `n ${n}`), 2);
    near(areaOf(g, b => b === 0), 6 * (L - 2 * w) ** 2, 1e-6, `n ${n}: flat faces`);
    near(areaOf(g, b => b === 1), 12 * (L - 2 * w) * 2 * n * w * Math.sin(Math.PI / (4 * n)), 1e-6, `n ${n}: strips`);
    const err = Math.abs(areaVolume(g).volume - rounded);
    assert.ok(err < lastErr / 3, `n ${n}: volume error ${err} after ${lastErr} (falls like 1 / n^2)`);
    assert.ok(err < 2 * w * w * L * (Math.PI / (4 * n)) ** 2 * 6, `n ${n}: volume ${areaVolume(g).volume} against the rounded box's ${rounded}`);
    lastErr = err;
    if (n === 16) near(areaOf(g, b => b === 2), 8 * Math.PI * w * w / 2, 0.01 * 4 * Math.PI * w * w, 'corners: sphere octants');
  }
  // profile 0.25 is a straight chamfer whatever the segments
  const flat = await runOp('bevel', [box(L, L, L)], { width: w, segments: 4, profile: 0.25 });
  near(areaVolume(flat).volume, areaVolume(chamfer).volume, 1e-6, 'profile 0.25');
  // squarer keeps more, a cove less than a chamfer
  const sq = await runOp('bevel', [box(L, L, L)], { width: w, segments: 6, profile: 0.85 }), cove = await runOp('bevel', [box(L, L, L)], { width: w, segments: 6, profile: 0.1 });
  sound(sq, 'square'); sound(cove, 'cove');
  assert.ok(areaVolume(sq).volume > rounded && areaVolume(cove).volume < areaVolume(chamfer).volume, `square ${areaVolume(sq).volume}, cove ${areaVolume(cove).volume}`);
});

test('one edge on its own: full length, ending in the end faces, exactly L times its profile area removed', async () => {
  for (const n of [1, 3, 6]) {
    const g = await runOp('bevel', [box(L, L, L)], { width: w, segments: n, edges: 'P.y > 0.49 && P.z > 0.49' });
    assert.equal(g.detail.bevel.edges, 1); assert.equal(g.detail.bevel.ends, 2);
    assert.equal(sound(g, `one edge n ${n}`), 2);
    // the removed cross-section: between the corner and the profile's polyline (points w (1 - sin t), w (1 - cos t))
    const pts = [[0, 0], [w, 0]];
    for (let i = 1; i < n; i++) { const t = Math.PI / 2 * i / n; pts.push([w - w * Math.sin(t), w - w * Math.cos(t)]); }
    pts.push([0, w]);
    let area = 0; for (let i = 0; i < pts.length; i++) { const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length]; area += x1 * y2 - x2 * y1; }
    near(areaVolume(g).volume, L ** 3 - Math.abs(area) / 2 * L, 1e-6, `one edge n ${n}`);
  }
});

test('closed, manifold, one winding and the same genus on harder shapes', async () => {
  const oct = mesh([1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1], [[0, 2, 4], [2, 1, 4], [1, 3, 4], [3, 0, 4], [2, 0, 5], [1, 2, 5], [3, 1, 5], [0, 3, 5]]);
  const carved = await runOp('boolean', [box(2, 1, 2), cylinder(0.4, 2, 48, 1), box(0.6, 0.6, 3, 1, [0.75, 0.5, 0])], { operation: 'difference' });
  const Lshape = await runOp('boolean', [box(2, 1, 1), box(1, 2, 1, 1, [-0.5, 0.5, 0])], { operation: 'union' });
  for (const [what, src, set] of [
    ['octahedron (four edges at each corner)', oct, { width: 0.1, segments: 4 }],
    ['octahedron chamfer', oct, { width: 0.1, segments: 1 }],
    ['cylinder rims', cylinder(0.5, 1, 32, 2), { width: 0.08, segments: 4 }],
    ['cylinder with polygon caps', cylinder(0.5, 1, 32, 1, { capPolygon: true }), { width: 0.08, segments: 3 }],
    ['a boolean result (triangles, a hole, a step)', carved, { width: 0.05, segments: 4 }],
    ['an L (concave edges)', Lshape, { width: 0.1, segments: 4 }],
    ['a box of many quads', box(1, 1, 1, 4), { width: 0.05, segments: 3 }],
  ]) {
    const chi0 = sound(src, `${what} before`), g = await runOp('bevel', [src], set);
    assert.equal(sound(g, what), chi0, `${what}: genus kept`);
    assert.ok(g.detail.bevel.edges > 0, `${what}: some edges bevelled`);
    assert.ok(areaVolume(g).volume > 0, `${what}: faces outward`);
  }
  // a boolean's flat faces come cut into long thin triangles; moving their corners in must not turn any over (they are
  // flipped or the flat region cut again): a plate with a boss, a bore, two holes and a slot
  const lathe = (r, h, c, n) => cylinder(r, h, n, 1, { c });
  const body = await runOp('boolean', [box(2.4, 0.5, 1.4), lathe(0.42, 0.9, [-0.6, 0.2, 0], 64)], { operation: 'union' });
  const bracket = await runOp('boolean', [body, lathe(0.22, 2, [-0.6, 0, 0], 64), lathe(0.12, 2, [0.88, 0, 0.4], 40), lathe(0.12, 2, [0.88, 0, -0.4], 40), box(0.45, 0.3, 2, 1, [0.3, 0.25, 0])], { operation: 'difference' });
  const bb = await runOp('bevel', [bracket], { width: 0.035, segments: 4 });
  assert.equal(sound(bb, 'bracket'), sound(bracket, 'bracket before'));
  assert.equal(bb.detail.bevel.turned, 0, 'no face turned over');
  assert.ok(bb.detail.bevel.untangled > 0, 'the slivers needed untangling');
  {
    const E2 = meshEdges(bb), kind = bb.prims.data('bevel'); let down = 0;
    // flat faces at the top (y = 0.25 plane) all face up
    for (let p = 0; p < bb.primCount; p++) if (kind[p] === 0 && Math.abs(E2.centre[p * 3 + 1] - 0.25) < 1e-4 && E2.normal[p * 3 + 1] < 0.99) down++;
    assert.equal(down, 0, 'top faces face up');
  }
  // concave edges fill: bevelling only the L's inner edges adds material
  const fill = await runOp('bevel', [Lshape], { width: 0.1, segments: 6, edges: 'convex < 0' });
  sound(fill, 'concave fillet');
  assert.ok(areaVolume(fill).volume > areaVolume(Lshape).volume, `fillet adds: ${areaVolume(fill).volume} > ${areaVolume(Lshape).volume}`);
  // a smooth mesh with no sharp edges: nothing to bevel, the same mesh back
  const s0 = cylinder(0.5, 1, 32, 2), none = await runOp('bevel', [s0], { angle: 95 });
  assert.equal(none.detail.bevel.edges, 0); assert.equal(none.primCount, s0.primCount);
});

test('normals: smooth across a round bevel and into the faces, sharp across a chamfer', async () => {
  const n = 8, g = await runOp('bevel', [box(L, L, L)], { width: w, segments: n });
  const N = g.verts.data('N'), kind = g.prims.data('bevel'), byPoint = new Map();
  for (let p = 0; p < g.primCount; p++) for (let v = g.primStart[p]; v < g.primStart[p + 1]; v++) { const i = g.vertPoint[v]; if (!byPoint.has(i)) byPoint.set(i, []); byPoint.get(i).push({ v, k: kind[p], p }); }
  let worst = 0, seam = 0;
  for (const [i, list] of byPoint) {
    if (!list.some(x => x.k > 0)) continue;
    // one normal at every point of the bevel, whatever face it is seen from
    for (const x of list) for (const y of list) { const d = N[x.v * 3] * N[y.v * 3] + N[x.v * 3 + 1] * N[y.v * 3 + 1] + N[x.v * 3 + 2] * N[y.v * 3 + 2]; worst = Math.max(worst, Math.acos(Math.min(1, d))); }
    // and close to the rounded surface's own normal: from the nearest point of the inner box (half the cube less w)
    const P = [g.P[i * 3], g.P[i * 3 + 1], g.P[i * 3 + 2]], c = P.map(x => Math.max(-(L / 2 - w), Math.min(L / 2 - w, x))), r = P.map((x, k) => x - c[k]), rl = Math.hypot(...r);
    const x = list[0], d = (N[x.v * 3] * r[0] + N[x.v * 3 + 1] * r[1] + N[x.v * 3 + 2] * r[2]) / rl;
    seam = Math.max(seam, Math.acos(Math.min(1, d)));
  }
  assert.ok(worst < 1e-3, `normals at a bevel point differ by ${worst * 180 / Math.PI} degrees`);
  assert.ok(seam < (Math.PI / 2) / n / 2 + 0.02, `normals off the rounded surface by up to ${seam * 180 / Math.PI} degrees`);
  const c = await runOp('bevel', [box(L, L, L)], { width: w, segments: 1 }), Nc = c.verts.data('N'), kc = c.prims.data('bevel');
  // a chamfer's strip corners carry the strip's own normal (45 degrees from both faces)
  for (let p = 0; p < c.primCount; p++) if (kc[p] === 1) for (let v = c.primStart[p]; v < c.primStart[p + 1]; v++) { const nn = [Nc[v * 3], Nc[v * 3 + 1], Nc[v * 3 + 2]].map(Math.abs).sort(); near(nn[0], 0, 1e-5, 'chamfer normal'); near(nn[2], Math.SQRT1_2, 1e-5, 'chamfer normal'); }
});

test('clamping: local, global, off; edges by expression; attributes; the same every run', async () => {
  // a box with one short edge: a thin plate 0.04 thick
  const plate = box(1, 0.04, 1);
  const loc = await runOp('bevel', [plate], { width: 0.1, segments: 2 });
  sound(loc, 'local clamp');
  assert.ok(loc.detail.bevel.narrowed > 0 && loc.detail.bevel.narrowest < 0.02 + 1e-9, JSON.stringify(loc.detail.bevel));
  const glob = await runOp('bevel', [plate], { width: 0.1, segments: 2, clamp: 'global' });
  sound(glob, 'global clamp');
  assert.ok(glob.detail.bevel.narrowest < 0.0201, 'the whole bevel narrowed');
  // global narrows everything, so the big faces keep more of their area than with local
  assert.ok(areaOf(glob, b => b === 0) > areaOf(loc, b => b === 0));
  const err = await rejectsWith('bevel_too_wide', () => runOp('bevel', [plate], { width: 0.1, clamp: 'off' }));
  assert.match(err.message, /0\.02/);
  // edges by an expression over a vertex attribute (marks the sides that start at it): the top square's four edges
  const b = box(1, 1, 1), mark = new Float32Array(b.vertCount);
  for (let v = 0; v < b.vertCount; v++) { const p = Math.floor(v / 4), nx = (v % 4 === 3 ? v - 3 : v + 1); if (b.P[b.vertPoint[v] * 3 + 1] > 0.49 && b.P[b.vertPoint[nx] * 3 + 1] > 0.49) mark[v] = 1; void p; }
  b.verts.set('bev', 'f32', 1, mark);
  b.prims.set('mat', 'str', 1, ['a', 'b', 'c', 'd', 'e', 'f']);
  const g = await runOp('bevel', [b], { width: 0.1, segments: 3, edges: 'bev > 0' });
  assert.equal(g.detail.bevel.edges, 4); assert.equal(g.detail.bevel.ends, 0, 'four edges in a loop: no ends');
  sound(g, 'top loop');
  const mat = g.prims.data('mat'), kind = g.prims.data('bevel');
  assert.ok(mat.every(m => 'abcdef'.includes(m)), 'materials copied');
  assert.equal(kind.filter(k => k === 1).length, 4 * 3);
  const g2 = await runOp('bevel', [b], { width: 0.1, segments: 3, edges: 'bev > 0' });
  assert.deepEqual(Array.from(g2.P), Array.from(g.P));
  await rejectsWith('unknown_name', () => runOp('bevel', [b], { edges: 'bevv > 0' }));
});

// the bracket of the hard-surface shots: a plate with a boss, a bore, two holes at x = holeX and a slot
async function bracket(holeX) {
  const lathe = (r, h, c, n) => cylinder(r, h, n, 1, { c });
  const body = await runOp('boolean', [box(2.4, 0.5, 1.4), lathe(0.42, 0.9, [-0.6, 0.2, 0], 64)], { operation: 'union' });
  return runOp('boolean', [body, lathe(0.22, 2, [-0.6, 0, 0], 64), lathe(0.12, 2, [holeX, 0, 0.4], 40), lathe(0.12, 2, [holeX, 0, -0.4], 40), box(0.45, 0.3, 2, 1, [0.3, 0.25, 0])], { operation: 'difference' });
}
// the total length of the edges turning more than `angle`, for bounds on what a bevel can take away
const sharpLength = (g, angle = 30) => { const E = meshEdges(g), A = edgeAngles(g, E); let l = 0; for (let k = 0; k < E.count; k++) if (A.angle[k] > angle) { const a = E.a[k] * 3, b = E.b[k] * 3; l += Math.hypot(g.P[a] - g.P[b], g.P[a + 1] - g.P[b + 1], g.P[a + 2] - g.P[b + 2]); } return l; };

test('firstContact: the width at which a point running from its edge meets another bevel', () => {
  // a long edge 2 cm away, straight toward it: the two bevels meet halfway
  near(firstContact([0, 0, 0], [1, 0, 0], [0.02, 0, -5], [0.02, 0, 5]), 0.01, 1e-12, 'parallel');
  // running away, or along it: never
  assert.equal(firstContact([0, 0, 0], [-1, 0, 0], [0.02, 0, -5], [0.02, 0, 5]), Infinity);
  // toward the end of a segment 1 away (a bisector 1 / sin 45 long, at 45 degrees to it): |v + d t - a| = t
  const d = [1, 1, 0], t = firstContact([0, 0, 0], d, [2, 0, 0], [3, 0, 0]);
  near(Math.hypot(t - 2, t), t, 1e-9, 'end of a segment');
});

test('features closer than twice the width: a hole 1.5 cm from a slot, bevelled 3.5 cm', async () => {
  const src = await bracket(0.66), gap = 0.66 - 0.12 - 0.525, w = 0.035;
  const g = await runOp('bevel', [src], { width: w, segments: 4 }), d = g.detail.bevel;
  assert.equal(sound(g, 'bracket, hole near the slot'), sound(src, 'before'), 'genus kept');
  assert.equal(selfIntersections(src).pairs, 0, 'the boolean result is clean');
  const x = selfIntersections(g);
  assert.equal(x.pairs, 0, `crossing triangles: ${JSON.stringify(x.examples)}`);
  assert.equal(d.turned, 0, 'no flat face turned over');
  assert.ok(d.proximity > 0 && d.split > 0, JSON.stringify(d));
  // each side stops short of the middle of the 1.5 cm web, the rest of the bevel keeps its width
  assert.ok(d.narrowest > 0.4 * gap && d.narrowest < 0.5 * gap, `narrowest ${d.narrowest} for a ${gap} m web`);
  assert.ok(d.narrowed < 0.1 * (g.pointCount), `${d.narrowed} points narrowed`);
  // it takes material away, and no more than a quarter of w^2 along every sharp edge (a round bevel's corner is 0.21 w^2)
  const removed = areaVolume(src).volume - areaVolume(g).volume;
  assert.ok(removed > 0 && removed < sharpLength(src) * w * w * 0.25, `removed ${removed}`);
  // the slot's edge eases in and out of the narrowing: the width of its bevel (read where the strip meets the slot's wall,
  // x = 0.525, a width below the top) changes by no more than half a metre per metre along the edge
  const line = [];
  for (let i = 0; i < g.pointCount; i++) { const px = g.P[i * 3], py = g.P[i * 3 + 1], pz = g.P[i * 3 + 2]; if (Math.abs(px - 0.525) < 1e-6 && py < 0.25 - 1e-4 && py > 0.25 - w - 1e-4 && pz < -0.2 && pz > -0.62) line.push([pz, 0.25 - py]); }
  line.sort((a, b) => a[0] - b[0]);
  let steep = 0; for (let i = 1; i < line.length; i++) if (Math.abs(line[i][1] - line[i - 1][1]) > 0.5 * (line[i][0] - line[i - 1][0]) + 1e-4) steep++;
  assert.ok(line.length > 4 && steep === 0, `${steep} steep steps along ${line.length} points of the slot's inner line`);
  // (the wall's side of the profile follows the top's to within half as much again)
  assert.ok(Math.min(...line.map(q => q[1])) < 0.75 * gap && Math.max(...line.map(q => q[1])) > 0.99 * w, 'narrow by the hole, full width away from it');
  // global narrows the whole bevel to what fits by the web; off names that width
  const glob = await runOp('bevel', [src], { width: w, segments: 4, clamp: 'global' });
  assert.equal(selfIntersections(glob).pairs, 0); sound(glob, 'global');
  assert.ok(glob.detail.bevel.width < 0.5 * gap, JSON.stringify(glob.detail.bevel));
  const err = await rejectsWith('bevel_too_wide', () => runOp('bevel', [src], { width: w, clamp: 'off' }));
  assert.match(err.message, new RegExp(d.maxWidth.toPrecision(4).slice(0, 5)));
});

test('a point a boolean left in a straight edge does not pinch the corner beside it', async () => {
  // the bracket's slot meets the front face at a corner whose vertical edge the boolean split 9.4 mm up: that point used to
  // hold the corner's bevel to 4.7 mm; now it is dissolved into the run and the whole bevel keeps its 3.5 cm
  const src = await bracket(0.88), g = await runOp('bevel', [src], { width: 0.035, segments: 4 }), d = g.detail.bevel;
  assert.equal(sound(g, 'bracket'), sound(src, 'before'));
  assert.equal(selfIntersections(g).pairs, 0);
  assert.ok(d.dissolved > 0, JSON.stringify(d));
  assert.equal(d.narrowed, 0, 'no point held back');
  assert.equal(d.narrowest, 0.035);
});

test('two holes 2 cm apart, bevelled 1.5 cm: each stops just short of the middle', async () => {
  const r = 0.05, gap = 0.02, at = r + gap / 2;
  const src = await runOp('boolean', [box(0.6, 0.1, 0.4), cylinder(r, 1, 32, 1, { c: [-at, 0, 0] }), cylinder(r, 1, 32, 1, { c: [at, 0, 0] })], { operation: 'difference' });
  const g = await runOp('bevel', [src], { width: 0.015, segments: 3 }), d = g.detail.bevel;
  assert.equal(sound(g, 'two holes'), sound(src, 'before'));
  assert.equal(selfIntersections(g).pairs, 0);
  assert.ok(d.narrowest > 0.45 * gap && d.narrowest < 0.5 * gap, JSON.stringify(d));
  // the plate's outer edges, far from both holes, keep the full width
  let full = 0; for (let i = 0; i < g.pointCount; i++) if (Math.abs(Math.abs(g.P[i * 3]) - (0.3 - 0.015)) < 1e-6 && Math.abs(g.P[i * 3 + 1] - 0.05) < 1e-6) full++;
  assert.ok(full >= 2, 'the outer edges keep their width');
});

test('a clock wheel: 60 teeth, five crossings, every edge bevelled 0.15 and 0.3 mm', async () => {
  const parts = clockWheelParts(), wheel = await runOp('boolean', parts, { operation: 'difference' });
  const chi = sound(wheel, 'the wheel');
  assert.equal(selfIntersections(wheel).pairs, 0, 'the boolean result is clean');
  for (const w of [0.00015, 0.0003]) {
    const t0 = performance.now(), g = await runOp('bevel', [wheel], { width: w, segments: 2 }), ms = performance.now() - t0, d = g.detail.bevel;
    assert.equal(sound(g, `bevel ${w}`), chi, 'genus kept');
    const x = selfIntersections(g);
    assert.equal(x.pairs, 0, `${w}: crossing triangles: ${JSON.stringify(x.examples)}`);
    assert.equal(d.turned, 0);
    assert.ok(areaVolume(g).volume > 0 && areaVolume(g).volume < areaVolume(wheel).volume, 'faces outward, material taken off');
    assert.ok(ms < 5000, `cooked in ${ms} ms`);
    // the boolean leaves points along the straight sides where the blank's cap was cut; none of them may pinch the bevel
    assert.ok(d.dissolved > 0, JSON.stringify(d));
    if (w === 0.00015) assert.equal(d.narrowed, 0, 'at 0.15 mm nothing is near enough to narrow it');
    else assert.ok(d.narrowed < 0.02 * g.pointCount, `${d.narrowed} points narrowed`);
  }
});

test('a cycloidal clock wheel: 96 teeth of 30 points, bevelled 0.1 mm, as triangles and as polygons', async () => {
  const w = 0.0001;
  // (as triangles with and without the near pairs; as polygons with them: the four take ten seconds, mostly the crossing check)
  for (const crownOff of [0, 2e-8]) {
    const [blank, spaces, { tipR }] = cycloidalWheelParts({ crownOff });
    for (const polygons of crownOff ? [false, true] : [false]) {
      const what = `${polygons ? 'polygons' : 'triangles'}${crownOff ? ', crowns a hair off the cutters' : ''}`;
      const wheel = await runOp('boolean', [blank, spaces], { operation: 'difference', polygons });
      const chi = sound(wheel, what);
      const t0 = performance.now(), g = await runOp('bevel', [wheel], { width: w, segments: 2, edges: 'angle > 60' }), ms = performance.now() - t0, d = g.detail.bevel;
      assert.equal(sound(g, `${what}: bevelled`), chi, `${what}: genus kept`);
      assert.equal(d.turned, 0, `${what}: no face turned over`);
      const x = selfIntersections(g);
      assert.equal(x.pairs, 0, `${what}: crossing triangles ${JSON.stringify(x.examples)}`);
      assert.ok(d.narrowest >= 0.5 * w, `${what}: narrowed to ${d.narrowest} at ${d.narrowed} points`);
      if (!crownOff) assert.equal(d.narrowed, 0, `${what}: nothing near enough to narrow it`);
      else assert.ok(d.merged > 0, `${what}: the near pairs merged (${d.merged})`);
      assert.ok(areaVolume(g).volume > 0 && areaVolume(g).volume < areaVolume(wheel).volume);
      assert.ok(ms < 3000, `${what}: ${ms.toFixed(0)} ms`);
      // the teeth keep their tips: nothing of the result reaches past the crowns
      let far = 0; for (let i = 0; i < g.pointCount; i++) far = Math.max(far, Math.hypot(g.P[i * 3], g.P[i * 3 + 1]));
      assert.ok(far <= tipR * 1.004, `${what}: reaches ${far} for tips at ${tipR}`);
    }
  }
});

// twisted polygons: two sides that do not meet at a corner cross, in the polygon's own plane (a bow-tie quad)
function twisted(g) {
  const P = g.P; let n = 0;
  for (let p = 0; p < g.primCount; p++) {
    const s = g.primStart[p], m = g.primStart[p + 1] - s; if (m < 4) continue;
    const pts = []; for (let v = s; v < s + m; v++) { const i = g.vertPoint[v] * 3; pts.push([P[i], P[i + 1], P[i + 2]]); }
    const N = [0, 0, 0]; for (let k = 0; k < m; k++) { const a = pts[k], b = pts[(k + 1) % m]; N[0] += (a[1] - b[1]) * (a[2] + b[2]); N[1] += (a[2] - b[2]) * (a[0] + b[0]); N[2] += (a[0] - b[0]) * (a[1] + b[1]); }
    const ax = Math.abs(N[0]) > Math.abs(N[1]) ? (Math.abs(N[0]) > Math.abs(N[2]) ? 0 : 2) : (Math.abs(N[1]) > Math.abs(N[2]) ? 1 : 2), u = (ax + 1) % 3, w = (ax + 2) % 3;
    const q = pts.map(x => [x[u], x[w]]), o = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    let bad = false;
    for (let i = 0; i < m && !bad; i++) for (let j = i + 2; j < m && !bad; j++) {
      if (i === 0 && j === m - 1) continue;
      const a = q[i], b = q[(i + 1) % m], c = q[j], d = q[(j + 1) % m], d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
      if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) bad = true;
    }
    if (bad) n++;
  }
  return n;
}

test('flat faces stay flat and whole: no folds, no bow-ties (a T-joint, notched floors, a pad lower than the bevel)', async () => {
  const set = { segments: 2, edges: 'angle > 60 && convex > 0' };
  const cases = [];
  // a plate's end against a bar's side, both as whole polygons: the bar's side is one face beside the ends of two bevels
  // (the plate's side edges stop at it). It was taken twice, once for each end: 23 folded pairs, an edge on three faces.
  cases.push(['a T-joint', await runOp('boolean', [box(6, 70, 4, 1, [0, 35, 0]), box(7, 6.5, 33.5, 1, [0, 73.25, 14.75])], { operation: 'union', polygons: true }), 0.2]);
  // notches with floors cut round a nut: at a notch's corner the faces between two bevelled edges bend round the floor's
  // crease (not bevelled), and a point set by the mean plane's bisector left the surface: 8 strips twisted into bow-ties
  {
    const cut = [];
    for (let i = 0; i < 12; i++) { const a = 2 * Math.PI * i / 12, c = Math.cos(a), s = Math.sin(a); cut.push(prism([[4.2 * c - 0.25 * s, 4.2 * s + 0.25 * c], [5.6 * c - 0.25 * s, 5.6 * s + 0.25 * c], [5.6 * c + 0.25 * s, 5.6 * s - 0.25 * c], [4.2 * c + 0.25 * s, 4.2 * s - 0.25 * c]].map(([x, z]) => [x, -z]), -3.4, 3.4)); }
    cases.push(['a notched nut', await runOp('boolean', [cylinder(5, 10, 64, 1), ...cut], { operation: 'difference', polygons: true }), 0.08]);
  }
  // a raised pad on a ridged face, its side 0.025 to 0.06 high, its foot a concave edge not bevelled: the pad's edge
  // bevelled 0.12 ran down its side past the foot (4 folded pairs); an edge not bevelled that turns sharply is a wall
  {
    const body = prism([[-3, -1], [3, -1], [3, -0.08], [0, 0.025], [-3, -0.08]].map(([x, y]) => [x, -y]), -2, 2), P = body.P;
    for (let i = 0; i < P.length; i += 3) { const y = P[i + 1]; P[i + 1] = -P[i + 2]; P[i + 2] = y; }
    cases.push(['a pad lower than the bevel', await runOp('boolean', [body, box(2.2, 0.05, 2, 1, [0, 0.025, -1])], { operation: 'union', polygons: true }), 0.12]);
  }
  for (const [what, src, width] of cases) {
    const g = await runOp('bevel', [src], { ...set, width });
    assert.equal(sound(g, what), sound(src, `${what} before`), `${what}: genus kept`);
    const x = selfIntersections(g);
    assert.equal(x.folded, 0, `${what}: faces folded over each other in one plane ${JSON.stringify(x.folds)}`);
    assert.equal(twisted(g), 0, `${what}: twisted faces`);
    if (what !== 'a notched nut') assert.equal(x.pairs, 0, `${what}: crossing triangles`);
  }
});
