// The shared collider builder (solvers/colliders.js): convex pieces exact to what is drawn, cut where Rapier would take
// them wrongly. Known answers: the pieces' volumes add up to the solid's (a prism's area times its length); no face of a
// piece on the surface has more than 4 corners as Rapier counts them; no piece is longer than COLLIDER_RULES.aspect times its
// thickness; every point of the solid is in a piece and every corner of a piece is on or in the solid; a hull wound
// inward or open is refused; Rapier's colliders hold the volume they were given. And, in Rapier: a cube resting on an
// 8-sided post stays on top (on the post's own hull it sinks: a contact takes 4 corners of a face).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COLLIDER_RULES, hullFaces, rapierFaces, cutCorners, cutAspect, prismPieces, colliderPieces, colliderDescs, withDensity, checkHull, hullVolume, hullExtent, pieceDepth, meshOf, mergedHull, keepsVolume } from '../../src/solvers/colliders.js';
import { getRapier } from '../../src/host/physics.js';

const ngon = (n, r, phase = 0.5) => Array.from({ length: n }, (_, i) => [r * Math.cos(2 * Math.PI * (i + phase) / n), r * Math.sin(2 * Math.PI * (i + phase) / n)]);
// a prism along y over an outline in (x, z), as points
const prismPoints = (sec, h) => { const p = []; for (const y of [-h / 2, h / 2]) for (const [x, z] of sec) p.push(x, y, z); return p; };
// an extrusion along z of loops (outer counter-clockwise, holes clockwise) as a closed mesh: sides and (for one loop) caps
function extrusion(loops, depth) {
  const vertices = [], indices = [];
  for (const L of loops) {
    const base = vertices.length / 3, n = L.length;
    for (const z of [-depth / 2, depth / 2]) for (const [x, y] of L) vertices.push(x, y, z);
    for (let i = 0; i < n; i++) { const j = (i + 1) % n; indices.push(base + i, base + j, base + n + j, base + i, base + n + j, base + n + i); }
    if (loops.length === 1) for (let i = 1; i + 1 < n; i++) indices.push(base, base + i + 1, base + i, base + n, base + n + i, base + n + i + 1);
  }
  return { vertices, indices };
}
const area2 = L => L.reduce((s, p, i) => { const q = L[(i + 1) % L.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;
// (a point in a polygon with holes: even-odd)
const inLoops = (loops, x, y) => { let c = false; for (const L of loops) for (let a = 0, b = L.length - 1; a < L.length; b = a++) { const [xa, ya] = L[a], [xb, yb] = L[b]; if ((ya > y) !== (yb > y) && x < xa + (xb - xa) * (y - ya) / (yb - ya)) c = !c; } return c; };
const surfaceOver4 = pieces => pieces.reduce((t, H) => t + rapierFaces(H).filter(f => f.poly.length > COLLIDER_RULES.faceCorners && f.faces.some(i => !(H.planes ?? []).some(p => Math.abs(Math.abs(p.m[0] * H.faces[i].n[0] + p.m[1] * H.faces[i].n[1] + p.m[2] * H.faces[i].n[2]) - 1) < 1e-9))).length, 0);

test('a hull\'s faces as Rapier merges them: faces 0.02 rad apart are one, 0.04 apart are two', () => {
  // a box whose top is two faces meeting along a ridge, tilted by +-a
  const top = a => { const h = 0.5 * Math.tan(a); return [-0.5, 0, -0.5, 0.5, 0, -0.5, -0.5, 0, 0.5, 0.5, 0, 0.5, -0.5, 1, -0.5, -0.5, 1, 0.5, 0.5, 1, -0.5, 0.5, 1, 0.5, 0, 1 + h, -0.5, 0, 1 + h, 0.5]; };
  const tops = a => rapierFaces(hullFaces(top(a))).filter(f => f.n[1] > 0.9).length;
  assert.equal(tops(0.01), 1, '0.02 rad between the two halves: one face to Rapier');
  assert.equal(tops(0.02), 2, '0.04 rad: two faces');
});

test('a hull cut so that no face on its surface has more than 4 corners: prisms of 5 to 32 sides, exact', () => {
  for (const n of [5, 6, 8, 12, 32]) {
    const H = hullFaces(prismPoints(ngon(n, 0.02), 0.05)), want = Math.abs(area2(ngon(n, 0.02))) * 0.05;
    const pieces = cutCorners(H);
    assert.ok(pieces.length > 1, `${n} sides: cut (${pieces.length} pieces)`);
    assert.equal(surfaceOver4(pieces), 0, `${n} sides: no surface face over 4 corners`);
    const v = pieces.reduce((t, K) => t + hullVolume(K), 0);
    assert.ok(Math.abs(v - want) / want < 1e-9, `${n} sides: volume ${v} against ${want}`);
    // every point of the prism in one piece (or on a cut), none outside it
    for (let k = 0; k < 400; k++) {
      const p = [(k * 0.618 % 1 - 0.5) * 0.045, ((k * 0.414) % 1 - 0.5) * 0.05, ((k * 0.732) % 1 - 0.5) * 0.045], inPrism = pieceDepth(H, p) > 1e-9;
      const inPieces = pieces.filter(K => pieceDepth(K, p) > 1e-9).length;
      assert.equal(inPieces, inPrism ? 1 : 0, `${n} sides: point ${p} in ${inPieces} pieces (in the prism: ${inPrism})`);
    }
  }
});

// (a hull's surface area, for the volume a layer over it holds)
const areaOf = H => H.faces.reduce((s, f) => { let a = [0, 0, 0]; const P = f.poly.map(i => H.V[i]); for (let i = 1; i + 1 < P.length; i++) { const u = P[i].map((x, e) => x - P[0][e]), w = P[i + 1].map((x, e) => x - P[0][e]); a = [a[0] + u[1] * w[2] - u[2] * w[1], a[1] + u[2] * w[0] - u[0] * w[2], a[2] + u[0] * w[1] - u[1] * w[0]]; } return s + Math.hypot(...a) / 2; }, 0);
const seeded = a => () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };

test('the 4-corner cut keeps the whole volume: 20,000 random prisms, their corners crowded to one side (seeded)', () => {
  // Corners on a circle at random angles over 54 to 360 degrees, 5 to 12 of them: their mean lies far off the face's
  // middle, and the slices through it and every second corner spanned more than 180 degrees (two planes through the mean
  // then keep the narrower side: 391 of these 20,000 lost volume, the worst kept 68 %). Each prism's pieces hold its
  // volume to within a layer COLLIDER_RULES.conserve thick over them, and the corners' moves onto a plane (moved) over its
  // surface.
  const rnd = seeded(1), layer = 1e-7;   // m: these prisms' faces are flat, and their cuts held 6.4 nm
  let lost = 0, worst = 1, cut = 0;
  for (let k = 0; k < 20000; k++) {
    const N = 5 + Math.floor(rnd() * 8), span = (0.3 + 1.7 * rnd()) * Math.PI, a0 = rnd() * 2 * Math.PI;
    const ang = Array.from({ length: N }, () => a0 + rnd() * span).sort((a, b) => a - b);
    if (ang.some((a, i) => i && a - ang[i - 1] < 1e-3)) { k--; continue; }
    const r = 0.01 + rnd(), h = r * (0.2 + 2 * rnd()), pts = [];
    for (const y of [-h / 2, h / 2]) for (const a of ang) pts.push(r * Math.cos(a), y, r * Math.sin(a));
    const H = hullFaces(pts), V = hullVolume(H), acc = { moved: 0, uncut: 0, made: 1 }, out = cutCorners(H, [], acc);
    const S = out.reduce((t, K) => t + hullVolume(K), 0), allow = layer * out.reduce((t, K) => t + areaOf(K), 0) + acc.moved * areaOf(H);
    if (out.length > 1) cut++;
    if (Math.abs(S - V) > allow) { lost++; worst = Math.min(worst, S / V); }
  }
  assert.ok(cut > 10000, `${cut} of 20,000 cut (18,098 when written)`);
  assert.equal(lost, 0, `${lost} of 20,000 prisms lost volume (the worst kept ${(worst * 100).toFixed(1)} %)`);
  // (the builder's own check takes hullFaces' tolerance, 2 um: every one of the 391 lost more than that)
  assert.equal(COLLIDER_RULES.conserve, 2e-6);
});

test('a face whose corners crowd one side cut into slices that keep its volume; pieces that do not hold it are refused', () => {
  // corners at 224.4, 253.9, 255.6, 255.8 and 281.3 degrees on a circle: the parallel strips and the fan leave slivers,
  // and the slice from the first corner to the third spans over 180 degrees round the corners' mean: it kept 68 % of the
  // prism in 3 pieces; now that slice is two, 4 pieces (the side faces 0.2 degrees apart, which Rapier takes as one face of
  // 6 corners, are a curved surface's and not cut: curved)
  const ang = [224.4, 253.9, 255.6, 255.8, 281.3].map(d => d * Math.PI / 180), pts = [];
  for (const y of [-0.25, 0.25]) for (const a of ang) pts.push(Math.cos(a), y, Math.sin(a));
  const H = hullFaces(pts), V = hullVolume(H), out = cutCorners(H);
  assert.equal(out.length, 4, `cut into ${out.length}`);
  assert.ok(Math.abs(out.reduce((t, K) => t + hullVolume(K), 0) - V) / V < 1e-9, `the volume kept: ${out.reduce((t, K) => t + hullVolume(K), 0) / V}`);
  // and the check itself: the same pieces less one do not hold it
  assert.equal(keepsVolume(out, V), true);
  assert.equal(keepsVolume(out.slice(1), V), false);
  const { report } = colliderPieces({ points: pts });
  assert.deepEqual([report.pieces, report.refused, report.curved], [4, 0, 1]);
});

test('a slender piece twisted along its length, its long faces warped, is cut across and its lengths hold its volume', () => {
  // (strips 0.2 and 1 m long, 2 by 0.1 mm and 6 by 0.04 mm, the far end turned 0.5 to 8 mrad: their lengths' hulls, each
  // taking corners within 2 um of a face as on it, came to within 0.32 um of the volume over their faces in 135 such
  // strips, and a check at 0.1 um refused 101 of them)
  for (const L of [0.2, 1]) for (const [a, b] of [[1e-3, 5e-5], [3e-3, 2e-5]]) for (const th of [5e-4, 2e-3, 8e-3]) {
    const pts = []; for (const x of [-L / 2, L / 2]) { const t = x > 0 ? th : 0; for (const [u, v] of [[-a, -b], [a, -b], [a, b], [-a, b]]) pts.push(x, u * Math.cos(t) - v * Math.sin(t), u * Math.sin(t) + v * Math.cos(t)); }
    const H = mergedHull(hullFaces(pts)), lengths = cutAspect(H), v = lengths.reduce((t, K) => t + hullVolume(K), 0), want = hullVolume(H);
    assert.ok(lengths.length > 1, `${L} m, ${th} rad: cut`);
    assert.ok(keepsVolume(lengths, want), `${L} m, ${th} rad: ${v} against ${want}`);
    assert.doesNotThrow(() => colliderPieces({ points: pts }), `${L} m, ${th} rad`);
  }
});

test('a slender piece cut across its length: no piece over COLLIDER_RULES.aspect, the volume kept', () => {
  const sec = [[-0.0005, -0.00025], [0.0005, -0.00025], [0.0005, 0.00025], [-0.0005, 0.00025]], H = hullFaces(prismPoints(sec, 0.75));
  const pieces = cutAspect(H);
  assert.ok(pieces.length >= 15, `${pieces.length} lengths`);
  for (const K of pieces) { const e = hullExtent(K); assert.ok(e.length / e.thickness <= COLLIDER_RULES.aspect + 1e-9, `aspect ${e.length / e.thickness}`); }
  const v = pieces.reduce((t, K) => t + hullVolume(K), 0), want = 0.001 * 0.0005 * 0.75;
  assert.ok(Math.abs(v - want) / want < 1e-9, `volume ${v} against ${want}`);
});

test('a prism that is not convex cut into its convex pieces: an L, a T-slot section with a bore, a star knob', () => {
  const L = [[0, 0], [0.04, 0], [0.04, 0.01], [0.01, 0.01], [0.01, 0.04], [0, 0.04]];
  // a 30 mm square section with a slot in each side (6 mm mouth, 8 mm deep, 11 mm under the lips) and a decagonal bore
  // (a 30 mm square section, a slot in each side: a 6 mm mouth, then a head 10 mm wide from 9 to 6 mm off the centre)
  const tslot = [[-15, -15], [-3, -15], [-3, -9], [-5, -9], [-5, -6], [5, -6], [5, -9], [3, -9], [3, -15], [15, -15], [15, -3], [9, -3], [9, -5], [6, -5], [6, 5], [9, 5], [9, 3], [15, 3], [15, 15], [3, 15], [3, 9], [5, 9], [5, 6], [-5, 6], [-5, 9], [-3, 9], [-3, 15], [-15, 15], [-15, 3], [-9, 3], [-9, 5], [-6, 5], [-6, -5], [-9, -5], [-9, -3], [-15, -3]].map(p => p.map(x => x / 1000));
  const outer = area2(tslot) > 0 ? tslot : [...tslot].reverse(), bore = ngon(10, 0.00255).reverse();
  const star = Array.from({ length: 10 }, (_, i) => { const r = i % 2 ? 0.006 : 0.012, a = Math.PI * i / 5; return [r * Math.cos(a), r * Math.sin(a)]; });
  for (const [name, loops] of [['L', [L]], ['T-slot', [outer, bore]], ['star', [star]]]) {
    const depth = 0.05, mesh = extrusion(loops, depth), pieces = prismPieces(mesh, [0, 0, 0], { outline: { axis: 2, loops } });
    assert.ok(pieces && pieces.length > 1, `${name}: cut (${pieces?.length})`);
    const want = loops.reduce((t, l) => t + area2(l), 0) * depth, v = pieces.reduce((t, p) => t + hullVolume(p.H), 0);
    assert.ok(Math.abs(v - Math.abs(want)) / Math.abs(want) < 1e-6, `${name}: volume ${v} against ${want}`);
    // no point of the section outside every piece, no piece's point outside the section (mid-length)
    let lo = [Infinity, Infinity], hi = [-Infinity, -Infinity]; for (const l of loops) for (const [x, y] of l) { lo = [Math.min(lo[0], x), Math.min(lo[1], y)]; hi = [Math.max(hi[0], x), Math.max(hi[1], y)]; }
    for (let i = 0; i <= 60; i++) for (let j = 0; j <= 60; j++) {
      const x = lo[0] + (hi[0] - lo[0]) * (i + 0.37) / 61, y = lo[1] + (hi[1] - lo[1]) * (j + 0.61) / 61, inside = inLoops(loops, x, y), n = pieces.filter(p => pieceDepth(p.H, [x, y, 0]) > 1e-9).length;
      assert.ok(inside ? n === 1 : n === 0, `${name}: (${x}, ${y}) in ${n} pieces, in the section: ${inside}`);
    }
    for (const p of pieces) assert.equal(checkHull(p.H), null, `${name}: a piece is a convex mesh`);
  }
});

test('a prism found from its mesh (its axis, outline and drawn normals), as an extrusion is drawn: the same pieces', () => {
  // the L along z with a normal at each vertex (its two sides' normals summed, as a smooth drawing has them)
  const L = [[0, 0], [0.04, 0], [0.04, 0.01], [0.01, 0.01], [0.01, 0.04], [0, 0.04]], mesh = extrusion([L], 0.05), n = L.length, normals = [];
  const side = (a, b) => { const e = [b[0] - a[0], b[1] - a[1]], l = Math.hypot(...e); return [e[1] / l, -e[0] / l]; };
  for (let k = 0; k < 2; k++) for (let i = 0; i < n; i++) { const a = side(L[(i - 1 + n) % n], L[i]), b = side(L[i], L[(i + 1) % n]), m = [a[0] + b[0], a[1] + b[1]], l = Math.hypot(...m); normals.push(m[0] / l, m[1] / l, 0); }
  const found = prismPieces({ ...mesh, normals }, [0.02, 0.02, 0]), given = prismPieces(mesh, [0.02, 0.02, 0], { outline: { axis: 2, loops: [L] } });
  assert.ok(found && given, 'both cut');
  assert.equal(found.length, given.length);
  const v = list => list.reduce((t, p) => t + hullVolume(p.H), 0);
  assert.ok(Math.abs(v(found) - v(given)) < 1e-12 && Math.abs(v(found) - 0.0007 * 0.05) < 1e-12, `${v(found)} ${v(given)}`);
  // without normals the mesh is not taken as a prism (its corners' cut directions unknown): null, the caller uses its hull
  assert.equal(prismPieces(mesh, [0.02, 0.02, 0]), null);
});

test('the one entry point: a prism\'s pieces, slender ones merged, cut to 4 corners and to the aspect; a convex prism its hull', () => {
  // a 12-sided post (convex): one hull, cut to 4 corners
  const post = colliderPieces({ points: prismPoints(ngon(12, 0.02), 0.3) });
  assert.equal(post.report.from, 'hull');
  assert.equal(surfaceOver4(post.pieces), 0);
  assert.ok(Math.abs(post.report.volume - Math.abs(area2(ngon(12, 0.02))) * 0.3) < 1e-12);
  // two parts merged where their hull stands under mergeGap off them: a notch 0.01 mm deep
  const notch = [[0, 0], [0.04, 0], [0.04, 0.01], [0.0201, 0.01], [0.02, 0.00999], [0.0199, 0.01], [0, 0.01]];
  const m = colliderPieces({ mesh: extrusion([notch], 0.05), outline: { axis: 2, loops: [notch] } });
  assert.equal(m.report.pieces, 1, `${m.report.pieces} pieces from a 0.01 mm notch: ${JSON.stringify(m.report)}`);
  assert.ok(m.report.aspect <= COLLIDER_RULES.aspect + 1e-9);
  // a long thin strip: cut across
  const strip = colliderPieces({ points: prismPoints([[-0.001, -0.0005], [0.001, -0.0005], [0.001, 0.0005], [-0.001, 0.0005]], 1) });
  assert.ok(strip.report.aspectCuts >= 9 && strip.report.aspect <= COLLIDER_RULES.aspect + 1e-9, JSON.stringify(strip.report));
  // flat: refused
  assert.throws(() => colliderPieces({ points: [0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 1] }), e => e.code === 'bad_geometry');
});

test('corners within a hundredth of a millimetre merged; a hull wound inward or open is refused', () => {
  const H = hullFaces([...prismPoints(ngon(4, 0.02, 0.5), 0.04), 0.0141421 + 4e-6, 0.02, 0.0141421]);
  const M = mergedHull(H);
  assert.ok(M.moved <= COLLIDER_RULES.cornerMerge, `moved ${M.moved}`);
  assert.equal(checkHull(M), null);
  const inward = { V: M.V, faces: M.faces.map(f => ({ ...f, poly: [...f.poly].reverse() })) };
  assert.match(checkHull(inward), /inward|twice/);
  const open = { V: M.V, faces: M.faces.slice(1) };
  assert.match(checkHull(open), /not closed|four/);
  const { vertices, indices } = meshOf(M);
  assert.equal(indices.length % 3, 0); assert.equal(vertices.length, M.V.length * 3);
});

test('the mass guard: a plate folded 0.01 rad, whose volume Rapier takes 7 % short with every corner kept, gets its exact mass', async () => {
  const R = await getRapier(), w = new R.World({ x: 0, y: 0, z: 0 });
  // (a 0.1 x 0.1 m plate 2 mm thick, its top two faces meeting along a ridge 0.01 rad up from each side)
  const h = 0.05 * Math.tan(0.01), pts = [-0.05, 0, 0.05].flatMap(x => [-0.05, 0.05].flatMap(z => [[x, 0, z], [x, 0.002 + (x === 0 ? h : 0), z]])).flat();
  const { pieces, report } = colliderPieces({ points: pts }, { corners: false }), want = 0.1 * 0.1 * 0.002 + 0.5 * 0.1 * h * 0.1;
  assert.ok(Math.abs(report.volume - want) / want < 1e-9);
  const plain = w.createCollider(colliderDescs(R, pieces, { place: false })[0].setDensity(1000));
  assert.ok(Math.abs(plain.mass() / (1000 * want) - 1) > 0.05, `Rapier's own volume (measured 2026-12-20: 7.4 % short): ${plain.mass() / (1000 * want)}`);
  const guarded = w.createCollider(withDensity(colliderDescs(R, pieces, { place: false })[0], 1000));
  assert.ok(Math.abs(guarded.mass() / (1000 * want) - 1) < 1e-6, `${guarded.mass() / (1000 * want)}`);
  w.free();
});

test('Rapier: every collider holds the volume it was given; a cube resting on an 8-sided post stays on top', async () => {
  const R = await getRapier();
  const pts = prismPoints(ngon(8, 0.2), 0.4), { pieces } = colliderPieces({ points: pts });
  for (const compound of [true, false]) {
    const descs = colliderDescs(R, pieces, { compound });
    assert.ok(descs.worst <= COLLIDER_RULES.volumeTol, `volume off by ${descs.worst}`);
    // (sizes about a Rapier unit: Rapier's hull contacts go wrong under about 0.02 units, whatever lengthUnit is)
    let worst = 0;
    for (const [dx, dz, tilt] of [[0, 0, 0], [0.06, 0.04, 0], [0, 0, 0.026], [-0.05, 0.06, 0.026]]) {
      const w = new R.World({ x: 0, y: -9.81, z: 0 }); w.timestep = 1 / 240;
      for (const d of colliderDescs(R, pieces, { compound })) w.createCollider(d);
      const q = [Math.sin(tilt / 2) * 0.6, Math.sin(0.15), Math.sin(tilt / 2) * 0.8, 1], ql = Math.hypot(...q);
      const b = w.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(dx, 0.2 + 0.04 + 0.0005 + tilt * 0.08, dz).setRotation({ x: q[0] / ql, y: q[1] / ql, z: q[2] / ql, w: q[3] / ql }));
      w.createCollider(R.ColliderDesc.cuboid(0.04, 0.04, 0.04).setFriction(0.6), b);
      for (let i = 0; i < 120; i++) {
        w.step();
        const t = b.translation(), r = b.rotation();
        for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
          const v = [sx * 0.04, sy * 0.04, sz * 0.04], u = [r.x, r.y, r.z], c1 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]].map(x => 2 * x), c2 = [u[1] * c1[2] - u[2] * c1[1], u[2] * c1[0] - u[0] * c1[2], u[0] * c1[1] - u[1] * c1[0]];
          worst = Math.max(worst, 0.2 - (t.y + v[1] + r.w * c1[1] + c2[1]));
        }
      }
      w.free();
    }
    // (measured 2026-12-19: 0.06-0.10 % of the cube; on the post's own hull, 41 %)
    assert.ok(worst < 0.002 * 0.08, `${compound ? 'compound' : 'separate'}: a corner ${(worst * 1000).toFixed(3)} mm into the post`);
  }
});

test("the machine cuts fixed bodies' hulls by default, every body's with faceCut 'all', none with 'none'", async () => {
  const R = await getRapier(), { createMachine } = await import('../../src/solvers/machine.js');
  const post = prismPoints(ngon(8, 0.2), 0.4);
  const types = faceCut => {
    const M = createMachine(R, { ...(faceCut ? { faceCut } : {}), bodies: [{ name: 'post', kind: 'fixed', shapes: [{ hull: post }] }, { name: 'piece', at: [0, 1, 0], shapes: [{ hull: post }] }] });
    const t = ['post', 'piece'].map(n => M.body(n).cols[0].shape.type); M.free(); return t;
  };
  // (ShapeType: 8 a compound of the cut parts, 9 one convex polyhedron)
  assert.deepEqual(types(undefined), [8, 9]);
  assert.deepEqual(types('all'), [8, 8]);
  assert.deepEqual(types('none'), [9, 9]);
});

test("what the builder refuses of a machine's hull names the body and the shape, in the solver and through the op", async () => {
  // (a rail 10 m long and 0.02 mm thick: cut across its length it would be 5,001 pieces, past COLLIDER_RULES.pieces)
  const R = await getRapier(), { createMachine } = await import('../../src/solvers/machine.js'), { graph, cook } = await import('../../src/index.js'), { tempDir } = await import('./helpers.js');
  const rail = []; for (const x of [-5, 5]) for (const y of [-1e-5, 1e-5]) for (const z of [-1e-5, 1e-5]) rail.push(x, y, z);
  const bodies = [{ name: 'bench', kind: 'fixed', shapes: [{ box: [0.3, 0.02, 0.2] }] }, { name: 'track', kind: 'fixed', shapes: [{ box: [0.1, 0.1, 0.1] }, { hull: rail, name: 'rail' }] }];
  assert.throws(() => createMachine(R, { bodies }), e => e.code === 'over_limit' && /^Body 'track' shape 1 \('rail'\): A piece 10\.0 m long/.test(e.message));
  await assert.rejects(cook(graph('t', g => g.machine('run', [], { seconds: 0.1, bodies })), { cacheDir: tempDir() }), e => e.code === 'over_limit' && e.node === 'run' && /^Body 'track' shape 1 \('rail'\)/.test(e.message));
});

test("a machine's hull the builder refuses fails the run, naming the body and shape; only a flat hull goes to Rapier's own", async () => {
  // (no hull in use trips the builder now, so its refusal is put in: the builder mocked in a child process, colliderPieces
  // refusing the rail's hull as a cut that would not hold its volume)
  const { execFileSync } = await import('node:child_process'), root = new URL('../../', import.meta.url).href;
  const script = `import { mock } from 'node:test';
const root = ${JSON.stringify(root)}, real = await import(root + 'src/solvers/colliders.js');
mock.module(root + 'src/solvers/colliders.js', { namedExports: { ...real, colliderPieces: (input, opts) => { if (input.points?.[0] === -0.25) throw Object.assign(new Error('A piece 0.500 m long would not hold its volume.'), { code: 'bad_geometry' }); return real.colliderPieces(input, opts); } } });
const { createMachine } = await import(root + 'src/solvers/machine.js'), { getRapier } = await import(root + 'src/host/physics.js'), R = await getRapier();
const rail = []; for (const x of [-0.25, 0.25]) for (const y of [-0.01, 0.01]) for (const z of [-0.01, 0.01]) rail.push(x, y, z);
try { createMachine(R, { bodies: [{ name: 'beam', kind: 'fixed', shapes: [{ box: [0.1, 0.1, 0.1] }, { hull: rail, name: 'rail' }] }] }); console.log(JSON.stringify({ made: true })); } catch (e) { console.log(JSON.stringify({ code: e.code, message: e.message })); }`;
  const out = execFileSync(process.execPath, ['--experimental-test-module-mocks', '--no-warnings', '--input-type=module', '-e', script]).toString().trim().split('\n').pop();
  assert.deepEqual(JSON.parse(out), { code: 'bad_machine', message: "Body 'beam' shape 1 ('rail'): A piece 0.500 m long would not hold its volume." });
  // (a hull 1 um thick, flatter than the builder takes: Rapier's own hull of it, as before)
  const R = await getRapier(), { createMachine } = await import('../../src/solvers/machine.js');
  const sheet = []; for (const x of [-0.05, 0.05]) for (const y of [-5e-7, 5e-7]) for (const z of [-0.05, 0.05]) sheet.push(x, y, z);
  const M = createMachine(R, { bodies: [{ name: 'sheet', kind: 'fixed', shapes: [{ hull: sheet }] }] });
  assert.equal(M.body('sheet').cols[0].shape.type, 9, "Rapier's own hull of it"); M.free();
});

test("the rigid op at editions 1 and 2 gives a piece the builder refuses Rapier's own hull, listed; edition 3 fails it", async () => {
  // (the builder's refusal put in: mocked in a child process, refusing the cube (as wide as it is long, at any scale), the
  // other piece not. A dense Voronoi survey at edition 1, 36 fractures of 69,000 pieces, found one piece it refused, whose
  // hull it now closes, below, and none else)
  const { execFileSync } = await import('node:child_process'), root = new URL('../../', import.meta.url).href, { tempDir } = await import('./helpers.js');
  const script = edition => `import { mock } from 'node:test';
const root = ${JSON.stringify(root)}, real = await import(root + 'src/solvers/colliders.js');
mock.module(root + 'src/solvers/colliders.js', { namedExports: { ...real, colliderPieces: (input, opts) => { const p = input.points, ext = e => { let lo = Infinity, hi = -Infinity; for (let j = e; j < p.length; j += 3) { lo = Math.min(lo, p[j]); hi = Math.max(hi, p[j]); } return hi - lo; }; if (Math.abs(ext(0) - ext(1)) < 1e-6 * ext(0)) throw Object.assign(new Error('Rapier makes collider piece 0 with 40.0 % of its volume off.'), { code: 'bad_geometry' }); return real.colliderPieces(input, opts); } } });
const { graph, cook } = await import(root + 'src/index.js');
try {
  const r = await cook(graph('t', g => { const a = g.box('a', { size: [0.2, 0.2, 0.2], center: [0, 0.5, 0] }), b = g.box('b', { size: [0.3, 0.2, 0.2], center: [1, 0.5, 0] }), ground = g.box('ground', { size: [4, 0.2, 2], center: [0, -0.1, 0] }); g.rigid('run', [g.merge('pieces', [a, b]), ground], { seconds: 0.2 }); }, { edition: ${edition} }), { cacheDir: ${JSON.stringify(tempDir())} });
  const d = r.values.get('run').detail.rigid; console.log(JSON.stringify({ fallback: d.colliderFallback ?? null, pieces: d.pieces }));
} catch (e) { console.log(JSON.stringify({ code: e.code, message: e.message })); }`;
  const run = edition => JSON.parse(execFileSync(process.execPath, ['--experimental-test-module-mocks', '--no-warnings', '--input-type=module', '-e', script(edition)]).toString().trim().split('\n').pop());
  for (const edition of [1, 2]) {
    const r = run(edition);
    assert.equal(r.pieces, 2, JSON.stringify(r));
    assert.deepEqual([r.fallback?.count, r.fallback?.pieces?.length], [1, 1], `edition ${edition}: ${JSON.stringify(r)}`);
  }
  const strict = run(3);
  assert.equal(strict.code, 'bad_geometry', JSON.stringify(strict)); assert.match(strict.message, /40\.0 % of its volume off/);
});

test('a dense Voronoi fracture at edition 1 cooks with no piece refused: a float32 piece whose hull has three corners in a row closes', async () => {
  // (a plank 2 m by 1 cm by 10 cm cut into 3,000 pieces, seed 2: piece 587's 225 float32 points make a hull with triangles
  // of no area in one of its faces, three corners in a row; left out of the face round them they were islands in it, the
  // hull did not close (an edge with one face), and the piece was refused: the survey's only one of 69,000)
  const { graph, cook } = await import('../../src/index.js'), { tempDir } = await import('./helpers.js');
  const r = await cook(graph('s', g => { const plank = g.box('plank', { size: [2, 0.01, 0.1], center: [0, 1, 0] }), ground = g.box('ground', { size: [10, 0.2, 10], center: [0, -0.1, 0] }); g.rigid('run', [g.fracture('cut', plank, { count: 3000, seed: 2 }), ground], { seconds: 0.02, fps: 50, substeps: 1 }); }, { edition: 1 }), { cacheDir: tempDir() });
  const d = r.values.get('run').detail.rigid;
  assert.equal(d.pieces, 3000);
  assert.equal(d.colliderFallback, undefined, JSON.stringify(d.colliderFallback));
});

test("what the builder cuts is counted: a machine's hull parts against its colliders, a prism's and a rigid piece's work", async () => {
  // (a machine 4 colliders short of MACHINE_LIMITS.colliders: a grid of tiny boxes, and a 32-sided post the builder cuts
  // into more parts than the 4 it has room for)
  const { graph, cook } = await import('../../src/index.js'), { MACHINE_LIMITS } = await import('../../src/solvers/machine-limits.js'), { tempDir } = await import('./helpers.js');
  const N = MACHINE_LIMITS.colliders - 4, boxes = Array.from({ length: N }, (_, i) => ({ box: [0.001, 0.001, 0.001], at: [(i % 256) * 0.003, 0, Math.floor(i / 256) * 0.003] }));
  const post = prismPoints(ngon(32, 0.03), 0.04);
  await assert.rejects(cook(graph('t', g => g.machine('run', [], { seconds: 0.01, bodies: [{ name: 'grid', kind: 'fixed', at: [0, -1, 0], shapes: boxes }, { name: 'post', kind: 'fixed', at: [5, 0, 0], shapes: [{ hull: post }] }] }), { edition: 1 }), { cacheDir: tempDir() }),
    e => e.code === 'over_limit' && /Body 'post' shape 0: .*room for 4 more \(MACHINE_LIMITS\.colliders\)/.test(e.message));
  // (a prism's pieces: the corners and triangles it tests counted on the counter it is given)
  const star = Array.from({ length: 10 }, (_, i) => { const r = i % 2 ? 0.02 : 0.05, a = Math.PI * i / 5; return [r * Math.cos(a), r * Math.sin(a)]; });
  let w = 0; const counter = { add: n => { w += n; } };
  assert.ok(prismPieces(extrusion([star], 0.03), [0, 0, 0], { outline: { axis: 2, loops: [star] }, work: counter }).length > 1);
  assert.ok(w > 0, `${w} counted`);
  // (a rigid piece cut across its length: its parts told to built, the work on the counter)
  const R = await getRapier(), { createRigidWorld } = await import('../../src/solvers/rigid.js'), told = []; let rw = 0;
  const W = createRigidWorld(R, { gravity: 9.81, size: 0.1, dt: 1 / 240, work: { add: n => { rw += n; } }, built: (...a) => told.push(a) });
  const strip = []; for (const x of [-0.15, 0.15]) for (const y of [-0.0005, 0.0005]) for (const z of [-0.005, 0.005]) strip.push(x, y, z);
  W.addPieces([{ local: Float32Array.from(strip), c: [0, 1, 0], density: 1000 }]); W.free();
  assert.equal(told.length, 1); assert.ok(told[0][0] >= 3, `cut into ${told[0][0]}`); assert.ok(rw > 0);
});

test("a machine's cut hull is made once: a piece broken off is made from its parts, not cut or counted again", async () => {
  // (a fixed breakable shelf of two 32-sided posts, each cut into P parts, in a machine filled to MACHINE_LIMITS.colliders
  // with tiny boxes; a steel ball breaks the shelf. Made again from scratch, a broken piece was held to the room left, one
  // collider, and the run failed as it broke)
  const { graph, cook } = await import('../../src/index.js'), { MACHINE_LIMITS } = await import('../../src/solvers/machine-limits.js'), { tempDir } = await import('./helpers.js');
  const post = (x) => prismPoints(ngon(32, 0.02), 0.02).map((v, i) => (i % 3 === 0 ? v + x : v)), P = colliderPieces({ points: post(0) }, { corners: true }).pieces.length;
  assert.ok(P > 1, `${P} parts`);
  const N = MACHINE_LIMITS.colliders - 2 * P - 1, boxes = Array.from({ length: N }, (_, i) => ({ box: [0.001, 0.001, 0.001], at: [(i % 256) * 0.003, 0, Math.floor(i / 256) * 0.003] }));
  const r = await cook(graph('t', g => g.machine('run', [], { seconds: 0.6, bodies: [
    { name: 'grid', kind: 'fixed', at: [5, -1, 0], shapes: boxes },
    { name: 'shelf', kind: 'fixed', at: [0, 0.4, 0], breakable: 1, shapes: [{ hull: post(-0.025) }, { hull: post(0.025) }] },
    { name: 'ball', at: [-0.025, 0.6, 0], shapes: [{ sphere: 0.02 }], material: 'steel' }], measures: [{ name: 'y', kind: 'height', of: 'ball' }] }), { edition: 1 }), { cacheDir: tempDir() });
  // (the shelf broke and the ball went through it)
  const d = r.values.get('run').detail.machine;
  assert.ok(d.measures.y.final < 0.35, `the ball at ${d.measures.y.final}`);
});

test('two shapes sharing one hull array are each cut and counted; a body made from a copy of a shape too', async () => {
  const R = await getRapier(), { createMachine } = await import('../../src/solvers/machine.js'), told = [];
  const hull = prismPoints(ngon(32, 0.02), 0.02), sh = { hull };
  const M = createMachine(R, { bodies: [{ name: 'a', kind: 'fixed', shapes: [sh, sh] }, { name: 'b', kind: 'fixed', at: [1, 0, 0], shapes: [{ ...sh }] }] }, { built: (parts, points, hullPoints, who) => told.push(who) });
  M.free();
  assert.deepEqual(told, ["Body 'a' shape 0", "Body 'a' shape 1", "Body 'b' shape 0"]);
});

test('what a machine refuses as it runs is its own error, not a crash: a rule naming a body it does not have', async () => {
  const { graph, cook } = await import('../../src/index.js'), { tempDir } = await import('./helpers.js');
  await assert.rejects(cook(graph('t', g => g.machine('run', [], { seconds: 0.3, bodies: [{ name: 'bench', kind: 'fixed', shapes: [{ box: [0.3, 0.02, 0.2] }] }, { name: 'ball', at: [0, 0.1, 0], shapes: [{ sphere: 0.02 }] }], rules: [{ name: 'r', when: { at: 0.1 }, do: [{ release: 'nope' }] }] }), { edition: 1 }), { cacheDir: tempDir() }),
    e => e.code === 'bad_machine' && /names a body 'nope'.*at 0\.1 s/.test(e.message));
});

test("a machine's shapes budget run out while cutting a hull is that budget's error, the shape named, not the colliders' room", async () => {
  const R = await getRapier(), { createMachine } = await import('../../src/solvers/machine.js'), { workCounter } = await import('../../src/geo/limits.js');
  const shapes = workCounter({ work: 1e-7 }, 'machineShapes', { where: 'machine: making its colliders', product: 'points made into hulls' });
  assert.throws(() => createMachine(R, { bodies: [{ name: 'post', kind: 'fixed', shapes: [{ hull: prismPoints(ngon(32, 0.02), 0.02) }] }] }, { work: { shapes }, room: () => 100 }),
    e => e.name === 'DaedalaError' && e.code === 'over_limit' && /^Body 'post' shape 0: .*WORK_LIMITS\.machineShapes/.test(e.message) && !/room for/.test(e.message));
});
