// The shared collider builder (solvers/colliders.js): convex pieces exact to what is drawn, cut where Rapier would take
// them wrongly. Known answers: the pieces' volumes add up to the solid's (a prism's area times its length); no face of a
// piece on the surface has more than 4 corners as Rapier counts them; no piece is longer than COLLIDER_RULES.aspect times its
// thickness; every point of the solid is in a piece and every corner of a piece is on or in the solid; a hull wound
// inward or open is refused; Rapier's colliders hold the volume they were given. And, in Rapier: a cube resting on an
// 8-sided post stays on top (on the post's own hull it sinks: a contact takes 4 corners of a face).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COLLIDER_RULES, hullFaces, rapierFaces, cutCorners, cutAspect, prismPieces, colliderPieces, colliderDescs, withDensity, checkHull, hullVolume, hullExtent, pieceDepth, meshOf, mergedHull } from '../../src/solvers/colliders.js';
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
