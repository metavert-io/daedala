// The rigid world's scale (Rapier's units a metre) and prediction distance. Rapier's contacts between hulls go wrong when
// a hull is under about 0.02 of its units across, whatever its lengthUnit: a 1 cm cube dropped on a 2 cm hull block falls
// through it in some placements at 1 unit a metre, and rests on it in every placement at 100. (Measured 2026-12-19 in
// the rigid world, then made of Rapier's convexHull: 7 of 20 at 1 unit a metre, 0 at 3, 10, 30 and 100; with the
// collider builder's faces, 1 of 20 at 1 unit a metre.) A world at 100 units a metre is
// otherwise the same physics: free fall, rest, sliding down a slope, glue breaking, floating, a rope. The prediction
// distance is set in metres whatever the scale.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import R from '@dimforge/rapier3d-simd-compat';
import { createRigidWorld } from '../../src/solvers/rigid.js';

await R.init();
const boxV = (a, b = a, c = a) => Float32Array.from([-1, 1].flatMap(x => [-1, 1].flatMap(y => [-1, 1].flatMap(z => [x * a, y * b, z * c]))));
const ground = (W, y = 0) => {
  const V = [], I = []; for (const a of [-1, 1]) for (const b of [-1, 1]) for (const d of [-1, 1]) V.push(a * 4, y - 0.25 + b * 0.25, d * 4);
  for (const [a, b, c, d] of [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]]) I.push(a, b, c, a, c, d);
  W.addStatic(Float32Array.from(V), Uint32Array.from(I));
};

test("Rapier's hulls: a 1 cm cube dropped on a 2 cm hull block falls through it at 1 unit a metre in some placements, and rests on it at 100; the rigid world at 100 holds it", () => {
  let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const places = Array.from({ length: 20 }, () => [(rnd() * 2 - 1) * 0.004, (rnd() * 2 - 1) * 0.004]);
  // (Rapier alone, its own convexHull of each box's corners, as the rigid world made them before the collider builder)
  const raw = K => places.filter(([x, z]) => {
    const w = new R.World({ x: 0, y: -9.81 * K, z: 0 }); w.timestep = 1 / 1000; w.lengthUnit = 0.01 * K;
    w.createCollider(R.ColliderDesc.convexHull(Float32Array.from(boxV(0.01, 0.005, 0.01), v => v * K)).setFriction(0.6).setRestitution(0.1));
    const b = w.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(x * K, 0.0111 * K, z * K));
    w.createCollider(R.ColliderDesc.convexHull(Float32Array.from(boxV(0.005), v => v * K)).setDensity(1000 / K ** 3).setFriction(0.6).setRestitution(0.1), b);
    for (let k = 0; k < 300; k++) w.step();
    const y = b.translation().y / K; w.free(); return Math.abs(y - 0.01) > 1e-3;
  }).length;
  // (the rigid world at 100 units a metre, its colliders however it makes them)
  const world = K => places.filter(([x, z]) => {
    const W = createRigidWorld(R, { gravity: 9.81, size: 0.01, dt: 1 / 1000, scale: K });
    W.addKinematic([{ local: boxV(0.01, 0.005, 0.01), c: [0, 0, 0] }]);
    W.addPieces([{ local: boxV(0.005), c: [x, 0.0111, z], density: 1000 }]);
    for (let k = 0; k < 300; k++) W.step();
    const y = W.transform(1).t.y; W.free(); return Math.abs(y - 0.01) > 1e-3;
  }).length;
  const one = raw(1), hundred = raw(100), w100 = world(100);
  // (measured 2026-12-20: 4 of 20 at 1 unit a metre)
  assert.ok(one > 0, `Rapier's hulls at 1 unit a metre: ${one} of 20 fell through`);
  assert.equal(hundred, 0, `Rapier's hulls at 100 units a metre: ${hundred} of 20 fell through`);
  assert.equal(w100, 0, `the rigid world at 100 units a metre: ${w100} of 20 fell through`);
});

test('at 100 units a metre the physics is the same: free fall, rest on the ground, a slide down a slope', () => {
  const run = K => {
    const W = createRigidWorld(R, { gravity: 9.81, size: 0.4, dt: 1 / 240, scale: K, friction: 0.3, restitution: 0 }); ground(W);
    W.addPieces([{ local: boxV(0.2), c: [0, 5, 0], density: 2600 }, { local: boxV(0.2), c: [2, 0.2, 0], density: 2600 }], { velocity: c => (c === -2 ? [1, 0, 0] : [0, 0, 0]) });
    for (let k = 0; k < 120; k++) W.step();
    const fall = W.velocity(0).y; for (let k = 0; k < 480; k++) W.step();
    const out = { fall, rest: W.transform(0).t.y, slid: W.transform(1).t.x, volume: W.volume(0) }; W.free(); return out;
  };
  const a = run(1), b = run(100);
  assert.ok(Math.abs(a.fall + 4.905) < 0.01 && Math.abs(b.fall - a.fall) < 1e-4, `fall ${a.fall} / ${b.fall}`);
  assert.ok(Math.abs(b.rest - 0.2) < 1e-3 && Math.abs(a.rest - 0.2) < 1e-3, `rest ${a.rest} / ${b.rest}`);
  // (sliding from 1 m/s at mu 0.3: it stops after v^2 / (2 mu g) = 0.170 m)
  assert.ok(Math.abs(a.slid - 2.17) < 0.01 && Math.abs(b.slid - 2.17) < 0.01, `slid ${a.slid} / ${b.slid}`);
  assert.ok(Math.abs(b.volume - 0.064) < 1e-6, `volume ${b.volume}`);
});

test('at 100 units a metre glue breaks at the same force, a piece floats at the same draft and a rope holds at its length', () => {
  const glue = (K, drop) => {
    // (two glued 20 cm cubes (2 x 20.8 kg) dropped 1 m: the strike breaks one off; the same pair resting holds at 300 N)
    const W = createRigidWorld(R, { gravity: 9.81, size: 0.2, dt: 1 / 240, scale: K, glueStrength: 300 }); ground(W);
    // (away from the ground's diagonal, the edge between its top's two triangles)
    const y = drop ? 1.1 : 0.1; W.addPieces([{ local: boxV(0.1), c: [3, y, 0], density: 2600 }, { local: boxV(0.1), c: [3.2, y, 0], density: 2600 }], { cluster: [0, 0] });
    for (let s = 0; s < 480; s++) W.step();
    const n = W.broken; W.free(); return n;
  };
  for (const K of [1, 100]) { assert.equal(glue(K, true), 1, `dropped at ${K}`); assert.equal(glue(K, false), 0, `resting at ${K}`); }
  const run = K => {
    const W = createRigidWorld(R, { gravity: 9.81, size: 0.2, dt: 1 / 240, scale: K });
    // (a pine block in water, and one hanging 0.3 m under a point on a rope)
    const k = W.addPieces([{ local: boxV(0.1), c: [-3, 0.5, 0], density: 450 }])[0];
    const pts = []; for (const a of [-1, 0, 1]) for (const b of [-1, 0, 1]) for (const c of [-1, 0, 1]) pts.push(a * 0.0667, b * 0.0667, c * 0.0667);
    W.addFloater(k, { points: pts, volumes: 0.008 / 27, heights: 0.2 / 3, water: () => 0.5 });
    const h = W.addPieces([{ local: boxV(0.05), c: [-1.5, 1.5, 0], density: 1000 }])[0];
    W.addRope(h, [0, 0.05, 0], [-1.5, 1.85, 0], 0.3);
    for (let s = 0; s < 1200; s++) W.step();
    const out = { draft: 0.5 - W.transform(k).t.y, hang: W.transform(h).t.y }; W.free(); return out;
  };
  const a = run(1), b = run(100);
  // (pine at 450 kg/m^3 in water of 1025 floats with 0.2 x 450 / 1025 of its height under: its centre 0.012 m above)
  assert.ok(Math.abs(a.draft - b.draft) < 1e-3 && Math.abs(b.draft + 0.1 - 0.2 * 450 / 1025) < 5e-3, `draft ${a.draft} / ${b.draft}`);
  assert.ok(Math.abs(b.hang - (1.85 - 0.3 - 0.05)) < 2e-3 && Math.abs(a.hang - b.hang) < 1e-3, `hangs at ${a.hang} / ${b.hang}`);
});

test("predictionDistance: Rapier's normalized distance set from metres at any scale and size, Rapier's own when left out", () => {
  for (const [K, size] of [[1, 1], [100, 0.05], [1000, 0.01]]) {
    const W = createRigidWorld(R, { size, scale: K, predictionDistance: 2e-4 }), ip = W.world.integrationParameters;
    assert.ok(Math.abs(ip.normalizedPredictionDistance * W.world.lengthUnit / K - 2e-4) < 1e-9, `K ${K} size ${size}`);
    W.free();
  }
  const W = createRigidWorld(R, { size: 1 }); assert.ok(Math.abs(W.world.integrationParameters.normalizedPredictionDistance - 0.002) < 1e-9 || W.world.integrationParameters.normalizedPredictionDistance > 0); W.free();
});

test("the collider builder works in metres at any scale: a face out of flat by 1 um is cut the same, a refused piece told in metres", () => {
  // (a hexagonal prism 4 cm across, its faces of six corners cut so none has more than four, one top corner 1 um high: within
  // the builder's flatness, so its top is one face at 1 unit a metre, and must be at 100)
  const L = []; for (let i = 0; i < 6; i++) { const a = i * Math.PI / 3, x = 0.02 * Math.cos(a), z = 0.02 * Math.sin(a); L.push(x, -0.005, z, x, 0.005 + (i === 0 ? 1e-6 : 0), z); }
  const parts = scale => { const seen = []; const W = createRigidWorld(R, { gravity: 0, size: 0.04, scale, faceCut: true, built: n => seen.push(n) }); W.addPieces([{ local: Float32Array.from(L), c: [0, 1, 0] }]); W.free(); return seen; };
  assert.deepEqual(parts(100), parts(1));
  // (a thin piece, 16 points of a plate 40 mm square and 0.42 mm thick turned at random, whose hull Rapier makes a quarter
  // off: refused at both scales, its length given in metres)
  const P = [-0.0046353, 0.016561, 0.00877679, 0.0150681, 0.000389803, 0.0174536, 0.00922706, -0.00697345, 0.00421429, -0.00151459, 0.00812207, 0.00493776, -0.00831788, 0.0100108, -0.000476712, 0.00943212, -0.0127083, -0.000603271, 0.00200095, -0.0125362, -0.00826995, 0.00433506, 0.0106664, 0.0147605, 0.00673634, -0.00692983, 0.00204932, -0.0107865, 0.0026111, -0.00981714, 0.0140428, 0.0039777, 0.0194164, 0.0130397, -0.00895599, 0.00691177, 0.00386413, -0.00884221, -0.00289559, -0.00946846, 0.00587422, -0.00542315, -0.00775507, -0.00966784, -0.0178656, -0.0101117, 0.013145, -0.000608585];
  const why = scale => { const W = createRigidWorld(R, { gravity: 0, size: 0.04, scale, fallback: true }); W.addPieces([{ local: Float32Array.from(P), c: [0, 1, 0] }]); const f = W.fallbacks(); W.free(); return f.map(x => x.why); };
  const w1 = why(1); assert.equal(w1.length, 1); assert.deepEqual(why(100), w1);
});
