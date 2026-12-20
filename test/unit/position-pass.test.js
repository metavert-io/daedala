// position-pass: a numerical position correction after each Rapier step, from the bodies' own convex parts. A box resting
// 2 mm into a fixed floor comes out, no faster than the pass's speed, with its velocities untouched; a light sliver
// pressed into the floor by a piece 220 times its mass comes out and stays out; a corner that crossed the top of a thin
// pad goes back out through the top, not the nearer bottom; a slab born deep inside a bar is left to Rapier; a pair
// Rapier does not collide is not corrected; a face shared by two parts of one body is never pushed out through; a body
// removed from the world is dropped, though Rapier gives its slot to the next body made.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import R from '@dimforge/rapier3d-simd-compat';
import { createPositionPass, partsOfBody, planesOfPart, meshParts } from '../../src/solvers/position-pass.js';
import { createRigidWorld } from '../../src/solvers/rigid.js';
import { createMachine } from '../../src/solvers/machine.js';

await R.init();
// (a world in centimetres: Rapier's units K = 100 a metre)
const K = 100;
const world = (dt = 1 / 8000, iterations = 32, contactHz = null) => {
  const w = new R.World({ x: 0, y: -9.81 * K, z: 0 }); w.timestep = dt; w.lengthUnit = 0.25 * K;
  w.integrationParameters.normalizedAllowedLinearError = 2.5e-4 / 0.25; w.integrationParameters.numSolverIterations = iterations;
  if (contactHz) w.integrationParameters.contact_natural_frequency = contactHz;
  return w;
};
const fixedBox = (w, c, h) => { const b = w.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(c[0] * K, c[1] * K, c[2] * K)); w.createCollider(R.ColliderDesc.cuboid(h[0] * K, h[1] * K, h[2] * K), b); return b; };
const box = (w, c, h, mass, groups = null) => {
  const b = w.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(c[0] * K, c[1] * K, c[2] * K).setCanSleep(false));
  const d = R.ColliderDesc.cuboid(h[0] * K, h[1] * K, h[2] * K).setMass(mass); if (groups != null) d.setCollisionGroups(groups);
  w.createCollider(d, b); return b;
};
// (how deep a body's corners are in a fixed box, by its own geometry: metres)
const depthIn = (b, c, h) => {
  const t = b.translation(), q = b.rotation(); let d = 0;
  for (const P of partsOfBody(R, b)) for (let k = 0; k < P.length; k += 3) {
    const v = [P[k], P[k + 1], P[k + 2]], x = q.x, y = q.y, z = q.z, ww = q.w;
    const ix = ww * v[0] + y * v[2] - z * v[1], iy = ww * v[1] + z * v[0] - x * v[2], iz = ww * v[2] + x * v[1] - y * v[0], iw = -x * v[0] - y * v[1] - z * v[2];
    const p = [ix * ww - iw * x - iy * z + iz * y + t.x, iy * ww - iw * y - iz * x + ix * z + t.y, iz * ww - iw * z - ix * y + iy * x + t.z].map(u => u / K);
    const s = Math.min(...[0, 1, 2].flatMap(e => [p[e] - (c[e] - h[e]), c[e] + h[e] - p[e]]));
    d = Math.max(d, s);
  }
  return d;
};

test('planesOfPart: a box part has its eight corners and six faces', () => {
  const P = []; for (const a of [-1, 1]) for (const b of [-1, 1]) for (const c of [-1, 1]) P.push(a, b * 2, c * 3);
  const p = planesOfPart(P);
  assert.equal(p.V.length / 3, 8); assert.equal(p.P.length / 4, 6);
});

test('a box pressed 2 mm into a fixed floor comes back to deepDepth (0.5 mm) in the same pass, then out at no more than the pass speed, its velocities untouched', () => {
  for (const deepDepth of [5e-4, 0]) {
    const w = world(), floor = fixedBox(w, [0, -0.5, 0], [5, 0.5, 5]), b = box(w, [0, 0.005 + 0.0001, 0], [0.01, 0.005, 0.01], 0.004);
    const pass = createPositionPass(R, w, { K, maxSpeed: 0.2, deepDepth }); pass.add(floor); pass.add(b);
    const dt = w.timestep; let worst = 0, first = null;
    pass.run(dt);   // (the pass sees it above the floor; then it is pressed in)
    const t = b.translation(); b.setTranslation({ x: t.x, y: t.y - 0.0021 * K, z: t.z }, false);
    assert.ok(depthIn(b, [0, -0.5, 0], [5, 0.5, 5]) > 1.99e-3);
    for (let s = 0; s < 400; s++) {
      w.step();
      const v0 = b.linvel(), w0 = b.angvel(), y0 = b.translation().y;
      pass.run(dt);
      const v1 = b.linvel(), w1 = b.angvel();
      assert.deepEqual([v1.x, v1.y, v1.z, w1.x, w1.y, w1.z], [v0.x, v0.y, v0.z, w0.x, w0.y, w0.z]);
      if (s === 0) first = depthIn(b, [0, -0.5, 0], [5, 0.5, 5]); else worst = Math.max(worst, Math.abs(b.translation().y - y0) / K);
    }
    const d = depthIn(b, [0, -0.5, 0], [5, 0.5, 5]), st = pass.stats();
    if (deepDepth) assert.ok(first <= deepDepth + 1e-6, `deepDepth ${deepDepth}: ${(first * 1000).toFixed(4)} mm in after the first pass`);
    else assert.ok(first > 1.9e-3, `no deep part: ${(first * 1000).toFixed(4)} mm in after the first pass`);
    assert.ok(d < 1e-4, `${(d * 1000).toFixed(4)} mm in after 50 ms (stats ${JSON.stringify(st)})`);
    assert.ok(worst <= 0.2 * dt * 1.0001, `deepDepth ${deepDepth}: moved ${worst * 1e6} um in a step after the first, more than 0.2 m/s allows (${0.2 * dt * 1e6})`);
    assert.equal(st.thrown, 0); assert.equal(st.overClamp, 0);
    assert.equal(st.deep > 0, deepDepth > 0);
  }
});

test('a 0.086 g sliver pressed into the floor by a 19 g piece dropped on it comes out and stays out', () => {
  // (a mass ratio of 1:220, as a heap of fragments gives: Rapier alone lets the light one sink)
  const run = withPass => {
    const w = world(1 / 8000, 16), floor = fixedBox(w, [0, -0.5, 0], [5, 0.5, 5]);
    const thin = box(w, [0, 0.00075 + 0.00002, 0], [0.0073, 0.00075, 0.002], 0.086e-3), heavy = box(w, [0.004, 0.0015 + 0.002 + 0.003, 0], [0.01, 0.002, 0.01], 19.1e-3);
    const pass = withPass ? createPositionPass(R, w, { K }) : null; if (pass) { pass.add(floor); pass.add(thin); pass.add(heavy); }
    let after = 0;
    for (let s = 0; s < 4000; s++) { w.step(); pass?.run(w.timestep); if (s > 2400) after = Math.max(after, depthIn(thin, [0, -0.5, 0], [5, 0.5, 5])); }
    return { after, stats: pass?.stats() };
  };
  const alone = run(false), passed = run(true);
  assert.ok(alone.after > 3e-4, `Rapier alone: ${(alone.after * 1000).toFixed(3)} mm in at 0.3-0.5 s`);
  assert.ok(passed.after < 1e-4, `with the pass: ${(passed.after * 1000).toFixed(4)} mm in at 0.3-0.5 s (${JSON.stringify(passed.stats)})`);
  assert.equal(passed.stats.thrown, 0);
});

test('a light piece at the bottom of a heap of six heavy ones comes out of the floor, the heap made room for it (shock propagation)', () => {
  // (a thin piece under a column of fallen pieces sinks at 1-3 cm/s with Rapier alone)
  const run = withPass => {
    const w = world(1 / 8000, 16), floor = fixedBox(w, [0, -0.5, 0], [5, 0.5, 5]);
    const thin = box(w, [0, 0.0005 + 0.00002, 0], [0.004, 0.0005, 0.004], 0.05e-3), heap = [];
    for (let i = 0; i < 6; i++) heap.push(box(w, [0.001 * (i % 2), 0.001 + 0.0005 + 0.0042 * i + 0.0021, 0.001 * ((i >> 1) % 2)], [0.006, 0.002, 0.006], 0.012));
    const pass = withPass ? createPositionPass(R, w, { K }) : null; if (pass) { pass.add(floor); pass.add(thin); for (const b of heap) pass.add(b); }
    let after = 0;
    for (let s = 0; s < 4000; s++) { w.step(); pass?.run(w.timestep); if (s > 2400) after = Math.max(after, depthIn(thin, [0, -0.5, 0], [5, 0.5, 5])); }
    return { after, stats: pass?.stats() };
  };
  const alone = run(false), passed = run(true);
  assert.ok(alone.after > 3e-4, `Rapier alone: ${(alone.after * 1000).toFixed(3)} mm in at 0.3-0.5 s`);
  assert.ok(passed.after < 1e-4, `with the pass: ${(passed.after * 1000).toFixed(4)} mm in at 0.3-0.5 s (${JSON.stringify(passed.stats)})`);
  assert.equal(passed.stats.thrown, 0); assert.equal(passed.stats.overClamp, 0);
});

test('the pass changes no velocity of any body in a heap, so momentum and kinetic energy are as Rapier left them', () => {
  const w = world(1 / 8000, 16), floor = fixedBox(w, [0, -0.5, 0], [5, 0.5, 5]), bodies = [];
  for (let i = 0; i < 12; i++) bodies.push(box(w, [0.003 * (i % 3), 0.0021 + 0.0035 * i, 0.002 * (i % 2)], [0.004 + 0.001 * (i % 2), 0.0015, 0.003], 0.001 * (1 + (i % 4) * 5)));
  const pass = createPositionPass(R, w, { K }); pass.add(floor); for (const b of bodies) pass.add(b);
  let checked = 0;
  for (let s = 0; s < 1600; s++) {
    w.step();
    const before = bodies.map(b => { const v = b.linvel(), a = b.angvel(); return [v.x, v.y, v.z, a.x, a.y, a.z]; });
    const S = pass.run(w.timestep);
    if (S.moved) checked++;
    bodies.forEach((b, i) => { const v = b.linvel(), a = b.angvel(); assert.deepEqual([v.x, v.y, v.z, a.x, a.y, a.z], before[i]); });
  }
  assert.ok(checked > 100, `the pass moved something at ${checked} steps`);
  assert.equal(pass.stats().overClamp, 0);
});

test('a corner that crossed the top of a thin pad goes back out through the top, not through the nearer bottom', () => {
  const w = new R.World({ x: 0, y: 0, z: 0 }); w.lengthUnit = 25;
  const pad = fixedBox(w, [0, 0.001, 0], [0.02, 0.001, 0.02]), b = box(w, [0, 0.002 + 0.0015 + 0.0001, 0], [0.003, 0.0015, 0.003], 0.001);
  const pass = createPositionPass(R, w, { K, maxSpeed: 100 }); pass.add(pad); pass.add(b);
  pass.run(1 / 1000);   // (the pass sees it above the pad)
  // (struck 1.3 mm into the 2 mm pad in one step: its bottom 0.7 mm above the pad's bottom face, nearer than its top)
  const t = b.translation(); b.setTranslation({ x: t.x, y: t.y - 0.0014 * K, z: t.z }, false);
  for (let s = 0; s < 20; s++) pass.run(1 / 1000);
  const y = b.translation().y / K - 0.0015;
  assert.ok(y > 0.002 - 1e-4, `its bottom at ${(y * 1000).toFixed(3)} mm, the pad's top at 2 mm (${JSON.stringify(pass.stats())})`);
});

test('a thin slab born 0.5 mm into a bar at 8 m/s is left to Rapier (untrusted), a pair Rapier does not collide is not corrected', () => {
  const w = new R.World({ x: 0, y: 0, z: 0 }); w.lengthUnit = 25;
  const bar = fixedBox(w, [0, 0, 0], [0.005, 0.005, 0.1]), slab = box(w, [0.005 + 0.0005 - 0.0005, 0, 0], [0.0005, 0.002, 0.002], 0.0002);
  slab.setLinvel({ x: -8 * K, y: 0, z: 0 }, false);
  const pass = createPositionPass(R, w, { K }); pass.add(bar); pass.add(slab);
  const x0 = slab.translation().x; pass.run(1 / 8000); pass.run(1 / 8000);
  assert.equal(slab.translation().x, x0); assert.ok(pass.stats().untrusted >= 8, JSON.stringify(pass.stats()));
  // (groups: the slab strikes nothing; the box resting 1 mm into the floor is left where it is)
  const w2 = new R.World({ x: 0, y: 0, z: 0 }); w2.lengthUnit = 25;
  const floor = fixedBox(w2, [0, -0.5, 0], [5, 0.5, 5]), b = box(w2, [0, 0.005 - 0.0001, 0], [0.01, 0.005, 0.01], 0.004, (1 << 16) | 0);
  const p2 = createPositionPass(R, w2, { K }); p2.add(floor); p2.add(b);
  const y0 = b.translation().y; for (let s = 0; s < 5; s++) p2.run(1 / 1000);
  assert.equal(b.translation().y, y0);
});

test('a face shared by two parts of one body is marked inside it, never one to push a corner out through', () => {
  const w = new R.World({ x: 0, y: 0, z: 0 }); w.lengthUnit = 25;
  // (a fixed body of two boxes side by side, sharing the face x = 0; a small cube's corner 0.1 mm past that face, inside
  // the left part, 0.15 mm under the top: out through the top, not through the shared face into the right part)
  const two = w.createRigidBody(R.RigidBodyDesc.fixed());
  w.createCollider(R.ColliderDesc.cuboid(0.01 * K, 0.01 * K, 0.01 * K).setTranslation(-0.01 * K, 0, 0), two);
  w.createCollider(R.ColliderDesc.cuboid(0.01 * K, 0.01 * K, 0.01 * K).setTranslation(0.01 * K, 0, 0), two);
  const rec = createPositionPass(R, w, { K }).add(two);
  const shared = rec.parts.map(p => [...p.outer].filter(x => !x).length);
  assert.deepEqual(shared, [1, 1]);
});

test('a round cuboid is its true shape: a corner off its rounded corner is outside, one on its flat top or rounded edge goes out along its surface', () => {
  const w = new R.World({ x: 0, y: 0, z: 0 }); w.lengthUnit = 25;
  // (a fixed block, its inner box 20 mm, rounded 2 mm: its outer box 24 mm)
  const blk = w.createRigidBody(R.RigidBodyDesc.fixed()); w.createCollider(R.ColliderDesc.roundCuboid(0.01 * K, 0.01 * K, 0.01 * K, 0.002 * K), blk);
  const cube = c => box(w, c, [0.001, 0.001, 0.001], 0.0001);
  // (inside the outer box at its corner, 0.77 mm outside the rounding: no contact, where the outer box would have one)
  const a = cube([0.0126, 0.0126, 0.0126]), pass = createPositionPass(R, w, { K, maxSpeed: 100 }); pass.add(blk); pass.add(a);
  const a0 = a.translation(); pass.run(1 / 1000); pass.run(1 / 1000);
  assert.equal(pass.stats().contacts, 0); assert.deepEqual(a.translation(), a0);
  // (0.2 mm into the flat top: out to it)
  const b = cube([0.005, 0.0128, 0.005]); pass.add(b);
  for (let s = 0; s < 20; s++) pass.run(1 / 1000);
  assert.ok(b.translation().y / K - 0.001 > 0.012 - 6e-5, `its bottom at ${(b.translation().y / K * 1000 - 1).toFixed(4)} mm, the top at 12`);
  // (a corner that crossed into the rounded edge along x = y: out along its diagonal, to 2 mm from the inner box's edge)
  const c = cube([0.0116 + 0.001, 0.0116 + 0.001, 0.005]); pass.add(c); pass.run(1 / 1000);
  const t = c.translation(); c.setTranslation({ x: t.x - 0.0003 * K, y: t.y - 0.0003 * K, z: t.z }, false);
  for (let s = 0; s < 20; s++) pass.run(1 / 1000);
  const u = c.translation(), dx = u.x / K - 0.001 - 0.01, dy = u.y / K - 0.001 - 0.01;
  assert.ok(Math.hypot(dx, dy) > 0.002 - 6e-5, `its corner ${(Math.hypot(dx, dy) * 1000).toFixed(4)} mm from the inner edge, the rounding 2 mm`);
  assert.ok(Math.abs(dx - dy) < 1e-6, 'out along the diagonal');
  assert.equal(pass.stats().untrusted, 0);
});

test('skip leaves a collider out: a corner only in a skipped one is not corrected', () => {
  const w = new R.World({ x: 0, y: 0, z: 0 }); w.lengthUnit = 25;
  const base = w.createRigidBody(R.RigidBodyDesc.fixed());
  w.createCollider(R.ColliderDesc.cuboid(0.01 * K, 0.01 * K, 0.01 * K), base);
  const pyr = w.createCollider(R.ColliderDesc.cuboid(0.002 * K, 0.002 * K, 0.002 * K).setTranslation(0, 0.011 * K, 0), base);
  const skipped = new Set([pyr.handle]), pass = createPositionPass(R, w, { K, skip: col => skipped.has(col.handle) });
  const rec = pass.add(base); assert.equal(rec.parts.length, 1);
  // (a cube whose bottom is 0.1 mm into the skipped box above the base, 1.9 mm clear of the base)
  const b = box(w, [0, 0.013 - 0.0001 + 0.001, 0], [0.001, 0.001, 0.001], 0.0001); pass.add(b);
  const y0 = b.translation().y; for (let s = 0; s < 5; s++) pass.run(1 / 1000);
  assert.equal(b.translation().y, y0); assert.equal(pass.stats().contacts, 0);
});

test('a body removed from the world is dropped, even when Rapier has given its slot to a new body', () => {
  const w = world(), floor = fixedBox(w, [0, -0.01, 0], [0.05, 0.01, 0.05]), pass = createPositionPass(R, w, { K });
  pass.add(floor);
  const a = box(w, [0, 0.0005, 0], [0.001, 0.001, 0.001], 0.0001); pass.add(a); pass.run(1 / 8000);
  w.removeRigidBody(a);
  const b = box(w, [0.01, 0.0009, 0], [0.001, 0.001, 0.001], 0.0001); pass.add(b);
  assert.ok(w.bodies.contains(a.handle), 'Rapier answers contains() for the new body in the old slot');
  for (let s = 0; s < 3; s++) pass.run(1 / 8000);
  assert.equal(pass.stats().bodies, 2);
  assert.ok(b.translation().y / K > 0.001 - 1e-4, `${b.translation().y / K}`);
});

test('the broad phase finds a corner in the far end of a long fixed post and in a body across several of its cells', () => {
  const w = new R.World({ x: 0, y: 0, z: 0 }); w.lengthUnit = 25;
  const post = fixedBox(w, [0, 0.15, 0], [0.01, 0.15, 0.01]), pass = createPositionPass(R, w, { K, cell: 0.005 });
  pass.add(post);
  // (a 4 mm cube by the post's side 2 mm under its top, 13 cm from its centre, and an 80 mm slab by its other side, each
  // 0.05 mm clear; then pressed in, 1 mm and 0.4 mm)
  const b = box(w, [0.01 + 0.002 + 0.00005, 0.298 - 0.002, 0], [0.002, 0.002, 0.002], 0.0001), s = box(w, [-0.01 - 0.0015 - 0.00005, 0.1, 0], [0.0015, 0.04, 0.008], 0.002);
  pass.add(b); pass.add(s); pass.run(1 / 1000); assert.equal(pass.stats().contacts, 0);
  b.setTranslation({ x: b.translation().x - 0.00105 * K, y: b.translation().y, z: 0 }, true); s.setTranslation({ x: s.translation().x + 0.00045 * K, y: s.translation().y, z: 0 }, true);
  for (let k = 0; k < 40; k++) pass.run(1 / 1000);
  assert.ok(b.translation().x / K - 0.002 > 0.01 - 6e-5, `cube ${((b.translation().x / K - 0.002 - 0.01) * 1000).toFixed(4)} mm`);
  assert.ok(-(s.translation().x / K + 0.0015) > 0.01 - 6e-5, `slab ${((-(s.translation().x / K + 0.0015) - 0.01) * 1000).toFixed(4)} mm`);
});

test('a corner resting in the slop and struck 0.5 mm deeper in one step goes out through the face it rested on, not left to Rapier', () => {
  const w = new R.World({ x: 0, y: 0, z: 0 }); w.lengthUnit = 25;
  const floor = fixedBox(w, [0, -0.01, 0], [0.05, 0.01, 0.05]), pass = createPositionPass(R, w, { K });
  pass.add(floor);
  // (a 2 mm cube 0.03 mm into the floor, under the 0.05 mm slop: not a contact; then 0.5 mm deeper)
  const b = box(w, [0, 0.001 - 0.00003, 0], [0.001, 0.001, 0.001], 0.0001); pass.add(b);
  pass.run(1 / 1000); assert.equal(pass.stats().contacts, 0);
  b.setTranslation({ x: 0, y: b.translation().y - 0.0005 * K, z: 0 }, true);
  for (let k = 0; k < 40; k++) pass.run(1 / 1000);
  assert.equal(pass.stats().untrusted, 0);
  assert.ok(b.translation().y / K - 0.001 > -6e-5, `${((b.translation().y / K - 0.001) * 1000).toFixed(4)} mm`);
});

test('balls, capsules and cylinders are parts too: each pressed 1 mm into the floor comes out', () => {
  for (const [what, desc] of [['ball', () => R.ColliderDesc.ball(0.01 * K)], ['capsule', () => R.ColliderDesc.capsule(0.01 * K, 0.005 * K).setRotation({ x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 })], ['cylinder', () => R.ColliderDesc.cylinder(0.01 * K, 0.008 * K)]]) {
    const w = world(), floor = fixedBox(w, [0, -0.5, 0], [5, 0.5, 5]);
    const b = w.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(0, 0.1 * K, 0).setCanSleep(false)), c = w.createCollider(desc().setDensity(1000 / K ** 3), b);
    const pass = createPositionPass(R, w, { K }); pass.add(floor); pass.add(b);
    assert.ok(partsOfBody(R, b).length === 1, what);
    // (seen by the pass resting on the floor, then struck 1 mm into it, and still: the pass alone, no Rapier step)
    const lowest = what === 'capsule' ? 0.005 : 0.01;   // (the capsule lies along x)
    b.setTranslation({ x: 0, y: (lowest + 1e-5) * K, z: 0 }, false); pass.run(1 / 1000);
    b.setTranslation({ x: 0, y: (lowest - 0.001) * K, z: 0 }, false);
    for (let s = 0; s < 200; s++) pass.run(1 / 1000);
    const y = b.translation().y / K - lowest;
    assert.ok(y > -6e-5 && y < 1e-4, `${what}: its lowest point at ${(y * 1000).toFixed(4)} mm (${JSON.stringify(pass.stats())})`);
  }
});

test("meshParts: a triangle mesh's closed convex parts have an inside; an open sheet and a mesh that is not convex do not", () => {
  const boxMesh = (c, h, V, I) => { const o = V.length / 3; for (const a of [-1, 1]) for (const b of [-1, 1]) for (const d of [-1, 1]) V.push(c[0] + a * h[0], c[1] + b * h[1], c[2] + d * h[2]); for (const [a, b, c2, d] of [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]]) I.push(o + a, o + b, o + c2, o + a, o + c2, o + d); };
  const V = [], I = []; boxMesh([0, 0, 0], [1, 0.5, 1], V, I); boxMesh([5, 0, 0], [0.2, 2, 0.2], V, I);
  // (a sheet: two triangles, open)
  const o = V.length / 3; V.push(10, 0, 0, 11, 0, 0, 11, 0, 1, 10, 0, 1); I.push(o, o + 1, o + 2, o, o + 2, o + 3);
  const M = meshParts(Float32Array.from(V), Uint32Array.from(I));
  assert.equal(M.parts.length, 2); assert.equal(M.skipped, 1); assert.equal(M.parts[0].length, 24);
  // (an L of two boxes sharing a face's corners welded into one closed mesh is not convex: skipped)
  const L = [0, 0, 0, 2, 0, 0, 2, 1, 0, 1, 1, 0, 1, 2, 0, 0, 2, 0], n = 6, VL = [...L, ...L.map((x, k) => (k % 3 === 2 ? 1 : x))], IL = [];
  for (let k = 1; k + 1 < n; k++) { IL.push(0, k + 1, k, n, n + k, n + k + 1); }
  for (let k = 0; k < n; k++) { const j = (k + 1) % n; IL.push(k, j, n + j, k, n + j, n + k); }
  const ML = meshParts(Float32Array.from(VL), Uint32Array.from(IL));
  assert.equal(ML.parts.length, 0); assert.equal(ML.skipped, 1);
});

test('the rigid world: with the pass, a box struck 2 mm into its triangle-mesh floor comes out of it, as of the pass speed', () => {
  // (a static box drawn as triangles, as the rigid op's colliders are: its closed convex part is the pass's floor)
  const run = positionPass => {
    const W = createRigidWorld(R, { gravity: 9.81, size: 0.02, dt: 1 / 8000, ...(positionPass ? { positionPass } : {}) });
    const V = [], I = []; for (const a of [-1, 1]) for (const b of [-1, 1]) for (const d of [-1, 1]) V.push(a * 0.5, -0.05 + b * 0.05, d * 0.5);
    for (const [a, b, c, d] of [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]]) I.push(a, b, c, a, c, d);
    W.addStatic(Float32Array.from(V), Uint32Array.from(I));
    const L = []; for (const a of [-1, 1]) for (const b of [-1, 1]) for (const c of [-1, 1]) L.push(a * 0.01, b * 0.005, c * 0.01);
    W.addPieces([{ local: Float32Array.from(L), c: [0, 0.00501, 0], density: 2500 }]);
    W.step();
    const b = W.bodies()[0], t = b.translation(); b.setTranslation({ x: t.x, y: t.y - 0.002, z: t.z }, false);
    for (let s = 0; s < 40; s++) W.step();
    const depth = 0.005 - W.transform(0).t.y, st = W.options().positionPass; W.free(); return { depth, st };
  };
  const alone = run(null), passed = run(true);
  assert.ok(alone.depth > 1e-3, `Rapier alone: ${(alone.depth * 1000).toFixed(3)} mm in after 5 ms`);
  assert.ok(passed.depth < 1e-4, `with the pass: ${(passed.depth * 1000).toFixed(4)} mm in after 5 ms (${JSON.stringify(passed.st)})`);
  assert.ok(passed.st.deep > 0 && passed.st.thrown === 0, JSON.stringify(passed.st));
});

test('pieces struck into a post of three parts at 2000 Hz x 4: no corner is left to Rapier, none stays in', () => {
  // (the post a 40 mm bar of three hulls cut across x, 2, 36 and 2 mm, as a many-cornered face's cut can leave a thin slab
  // along a face; splinters 1-1.5 x 6-15 x 1-1.5 mm and chunks 4-12 mm, 2,400 kg/m^3, struck at its face at 1-6 m/s from
  // 8 mm off it, spinning up to 200 rad/s, in a world at 100 units a metre. A corner the pass's own move put in, or one
  // struck through the thin slab into the next, came in through a face it was outside of: before 2026-12-20 both were left
  // to Rapier for good (299 corner-passes on these 20), and the pass, still correcting the body's other corners, could hold it in)
  const S = 100, lo = [0, 0.154, -0.02], hi = [0.04, 1.154, 0.02];
  const hull = (a, b) => { const P = []; for (const x of [a[0], b[0]]) for (const y of [a[1], b[1]]) for (const z of [a[2], b[2]]) P.push(x * S, y * S, z * S); return Float32Array.from(P); };
  let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  const rot = (q, v) => { const { x, y, z, w } = q, ix = w * v[0] + y * v[2] - z * v[1], iy = w * v[1] + z * v[0] - x * v[2], iz = w * v[2] + x * v[1] - y * v[0], iw = -x * v[0] - y * v[1] - z * v[2]; return [ix * w + iw * -x + iy * -z - iz * -y, iy * w + iw * -y + iz * -x - ix * -z, iz * w + iw * -z + ix * -y - iy * -x]; };
  let untrusted = 0, crossed = 0, endMost = 0;
  for (let i = 0; i < 20; i++) {
    const chunk = i % 2 === 1, size = chunk ? [0.004 + rnd() * 0.008, 0.004 + rnd() * 0.008, 0.004 + rnd() * 0.008] : [0.001 + rnd() * 0.0005, 0.006 + rnd() * 0.009, 0.001 + rnd() * 0.0005];
    const spin = [0, 1, 2].map(() => (rnd() - 0.5) * 2 * 200), ax = [rnd() - 0.5, rnd() - 0.5, rnd() - 0.5], th = rnd() * Math.PI, l = Math.hypot(...ax), q = { x: ax[0] / l * Math.sin(th / 2), y: ax[1] / l * Math.sin(th / 2), z: ax[2] / l * Math.sin(th / 2), w: Math.cos(th / 2) };
    const corner = [], h = size.map(x => x / 2); for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) corner.push([sx * h[0], sy * h[1], sz * h[2]]);
    const far = Math.max(...corner.map(c => rot(q, c)[0])), y = lo[1] + (hi[1] - lo[1]) * (0.6 + rnd() * 0.3), z = (rnd() - 0.5) * 0.04 * 0.6, v = [1 + rnd() * 5, (rnd() - 0.5) * 4, (rnd() - 0.5) * 2];
    // (Rapier's own world and hulls, not a solver's colliders: what the pass is given is what this measures)
    const w = new R.World({ x: 0, y: -9.81 * S, z: 0 }); w.timestep = 1 / 2000; w.lengthUnit = S;
    w.integrationParameters.numSolverIterations = 4; w.integrationParameters.normalizedAllowedLinearError = 2.5e-4;
    const post = w.createRigidBody(R.RigidBodyDesc.fixed());
    for (const [a, b] of [[lo, [0.002, hi[1], hi[2]]], [[0.002, lo[1], lo[2]], [0.038, hi[1], hi[2]]], [[0.038, lo[1], lo[2]], hi]]) w.createCollider(R.ColliderDesc.convexHull(hull(a, b)).setFriction(0.6).setRestitution(0.15), post);
    const c0 = [lo[0] - far - 0.008, y, z], b = w.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(c0[0] * S, c0[1] * S, c0[2] * S).setRotation(q).setLinvel(v[0] * S, v[1] * S, v[2] * S).setAngvel({ x: spin[0], y: spin[1], z: spin[2] }).setAngularDamping(0.2).setCcdEnabled(true));
    w.createCollider(R.ColliderDesc.convexHull(Float32Array.from(corner.flat(), x => x * S)).setDensity(2400 / S ** 3).setFriction(0.6).setRestitution(0.15), b);
    const pass = createPositionPass(R, w, { K: S }); pass.add(post); pass.add(b);
    for (let s = 0; s < 200; s++) { w.step(); pass.run(1 / 2000); }
    const st = pass.stats(); untrusted += st.untrusted; crossed += st.crossedInPass;
    const t = b.translation(), r = b.rotation();
    for (const c of corner) { const [X, Y, Z] = rot(r, c).map((x, e) => x + [t.x, t.y, t.z][e] / S); if (Y > lo[1] && Y < hi[1]) endMost = Math.max(endMost, Math.min(X - lo[0], hi[0] - X, Z - lo[2], hi[2] - Z)); }
    w.free();
  }
  assert.equal(untrusted, 0, `corners left to Rapier: ${untrusted}`);
  assert.ok(crossed > 0, `corners found to have crossed a face the pass's move or a thin part hid: ${crossed}`);
  assert.ok(endMost < 1e-4, `a piece ends ${(endMost * 1000).toFixed(4)} mm in the post`);
});

test('stopInto: a body moved out of the floor loses its speed into it, and only that; without it the pass changes no velocity', () => {
  for (const stopInto of [false, true]) {
    const w = world(), floor = fixedBox(w, [0, -0.5, 0], [5, 0.5, 5]), b = box(w, [0, 0.005 + 0.0001, 0], [0.01, 0.005, 0.01], 0.004);
    const pass = createPositionPass(R, w, { K, stopInto }); pass.add(floor); pass.add(b);
    pass.run(1 / 8000);   // (seen above the floor; then struck 1 mm into it, still moving down and sideways)
    const t = b.translation(); b.setTranslation({ x: t.x, y: t.y - 0.0011 * K, z: t.z }, false); b.setLinvel({ x: 0.3 * K, y: -1.2 * K, z: 0 }, false);
    pass.run(1 / 8000);
    const v = b.linvel();
    if (stopInto) assert.ok(Math.abs(v.y) < 1e-6 && Math.abs(v.x - 0.3 * K) < 1e-6, `stopInto: ${JSON.stringify(v)}`);
    else assert.deepEqual([v.x, v.y, v.z], [0.3 * K, -1.2 * K, 0]);
  }
});

test('groundMargin: a light piece resting on the floor under a heavy one struck 2 mm into it stays out of the floor; the heavy one moves', () => {
  const run = groundMargin => {
    const w = world(), floor = fixedBox(w, [0, -0.5, 0], [5, 0.5, 5]);
    const light = box(w, [0, 0.002 + 0.00002, 0], [0.01, 0.002, 0.01], 0.0008), heavy = box(w, [0, 0.004 + 0.004 + 0.0001, 0], [0.008, 0.004, 0.008], 0.05);
    const pass = createPositionPass(R, w, { K, groundMargin }); pass.add(floor); pass.add(light); pass.add(heavy);
    pass.run(1 / 8000);
    const t = heavy.translation(); heavy.setTranslation({ x: t.x, y: t.y - 0.0021 * K, z: t.z }, false);
    pass.run(1 / 8000);
    return { light: light.translation().y / K - 0.002, heavyUp: heavy.translation().y / K - (t.y / K - 0.0021) };
  };
  // (without it the light piece, 20 um over the floor and so in no contact with it, is not seen to stand on anything and
  // takes its inverse mass's share of the deep correction: pushed down into the floor)
  const without = run(0), withIt = run(1e-3);
  assert.ok(without.light < -1e-3, `without: the light piece's bottom ${(without.light * 1000).toFixed(3)} mm`);
  assert.ok(withIt.light > -1e-5 && withIt.heavyUp > 1e-3, `with: the light piece's bottom ${(withIt.light * 1000).toFixed(4)} mm, the heavy one up ${(withIt.heavyUp * 1000).toFixed(3)} mm`);
});

test('the lift the pass reports is the potential energy it adds, m g h, at 1 and at 100 units a metre', () => {
  for (const S of [1, 100]) {
    const w = new R.World({ x: 0, y: -9.81 * S, z: 0 }); w.timestep = 1 / 8000; w.lengthUnit = 0.25 * S;
    const floor = w.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(0, -0.5 * S, 0)); w.createCollider(R.ColliderDesc.cuboid(5 * S, 0.5 * S, 5 * S), floor);
    const b = w.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(0, 0.0051 * S, 0).setCanSleep(false)); w.createCollider(R.ColliderDesc.cuboid(0.01 * S, 0.005 * S, 0.01 * S).setMass(0.004), b);
    const pass = createPositionPass(R, w, { K: S, deepDepth: 0 }); pass.add(floor); pass.add(b);
    pass.run(1 / 8000);
    // (struck 1 mm into the floor, then lifted back out by the pass alone, no Rapier step)
    const t = b.translation(); b.setTranslation({ x: t.x, y: t.y - 0.0011 * S, z: t.z }, false);
    const y0 = b.translation().y / S; for (let s = 0; s < 200; s++) pass.run(1 / 8000);
    const lift = b.translation().y / S - y0, st = pass.stats(), want = 0.004 * 9.81 * lift;
    assert.ok(lift > 9e-4, `${S} units a metre: lifted ${(lift * 1000).toFixed(4)} mm`);
    assert.ok(Math.abs(st.potentialJ / want - 1) < 0.01, `${S} units a metre: the pass reports ${st.potentialJ} J for a lift of ${want} J`);
    w.free();
  }
});

test("a body with a gravity scale: the pass's lift counts its own weight", () => {
  const w = new R.World({ x: 0, y: -9.81, z: 0 }); w.timestep = 1 / 8000; w.lengthUnit = 0.25;
  const floor = w.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(0, -0.5, 0)); w.createCollider(R.ColliderDesc.cuboid(5, 0.5, 5), floor);
  const b = w.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(0, 0.0051, 0).setCanSleep(false).setGravityScale(0.25)); w.createCollider(R.ColliderDesc.cuboid(0.01, 0.005, 0.01).setMass(0.004), b);
  const pass = createPositionPass(R, w, { deepDepth: 0 }); pass.add(floor); pass.add(b);
  pass.run(1 / 8000);
  const t = b.translation(); b.setTranslation({ x: t.x, y: t.y - 0.0011, z: t.z }, false);
  const y0 = b.translation().y; for (let s = 0; s < 200; s++) pass.run(1 / 8000);
  const want = 0.004 * 9.81 * 0.25 * (b.translation().y - y0);
  assert.ok(Math.abs(pass.stats().potentialJ / want - 1) < 0.01, `the pass reports ${pass.stats().potentialJ} J for a lift of ${want} J`);
  w.free();
});

test('a body whose gravity pulls it up is not counted thrown when the pass moves it out sideways or down', () => {
  // (gravity scale -1: a box 1.1 mm into a wall, or into a ceiling, moved out by the pass; its m g h changes by nothing
  // sideways and within the move's reach downward. A box with gravity scale 1 moved up out of a floor: the same)
  for (const [gs, into] of [[-1, 'wall'], [-1, 'ceiling'], [1, 'floor']]) {
    const w = new R.World({ x: 0, y: -9.81, z: 0 }); w.timestep = 1 / 8000; w.lengthUnit = 0.25;
    const at = into === 'wall' ? [0.5, 0, 0] : into === 'ceiling' ? [0, 0.5, 0] : [0, -0.5, 0];
    const fix = w.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(...at)); w.createCollider(into === 'wall' ? R.ColliderDesc.cuboid(0.5, 5, 5) : R.ColliderDesc.cuboid(5, 0.5, 5), fix);
    const start = into === 'wall' ? [-0.0101, 0, 0] : into === 'ceiling' ? [0, -0.0051, 0] : [0, 0.0051, 0];
    const b = w.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(...start).setCanSleep(false).setGravityScale(gs)); w.createCollider(R.ColliderDesc.cuboid(0.01, 0.005, 0.01).setMass(0.004), b);
    const pass = createPositionPass(R, w, { deepDepth: 0 }); pass.add(fix); pass.add(b);
    pass.run(1 / 8000);
    const t = b.translation(), d = 0.0011; b.setTranslation(into === 'wall' ? { x: t.x + d, y: t.y, z: t.z } : into === 'ceiling' ? { x: t.x, y: t.y + d, z: t.z } : { x: t.x, y: t.y - d, z: t.z }, false);
    for (let s = 0; s < 200; s++) pass.run(1 / 8000);
    const st = pass.stats(); w.free();
    assert.ok(st.moved > 0, `gravity scale ${gs}, into a ${into}: moved ${st.moved}`);
    assert.equal(st.thrown, 0, `gravity scale ${gs}, into a ${into}: ${JSON.stringify(st.throws.slice(0, 2))}`);
  }
});

test("a machine's joined pair is not pushed apart by the pass: a pin slides into its bracket as it does without it", () => {
  // (no gravity; the pin moves at 0.1 m/s into the fixed bracket it is joined to, whose contacts with it are filtered out)
  const run = positionPass => {
    const M = createMachine(R, { gravity: 0, joined: [['pin', 'bracket']], ...(positionPass ? { positionPass } : {}), bodies: [
      { name: 'bracket', kind: 'fixed', at: [0, 0, 0], shapes: [{ box: [0.02, 0.05, 0.05] }] },
      { name: 'pin', at: [0.05, 0, 0], velocity: [-0.1, 0, 0], canSleep: false, shapes: [{ box: [0.015, 0.005, 0.005] }] }] });
    M.run(0.4); const x = M.pose('pin').p[0]; M.free(); return x;
  };
  const alone = run(null), passed = run(true);
  assert.ok(Math.abs(alone - 0.01) < 1e-3, `without the pass: x ${alone}`);
  assert.ok(Math.abs(passed - alone) < 1e-4, `with the pass: x ${passed}, without ${alone}`);
});
