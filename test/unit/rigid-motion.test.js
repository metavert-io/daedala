// rigid-motion: the rigid world's floating origin (a slow piece 3 km from the world's origin moves only in a world about
// a point near it), keepMotion (the same piece about the world's origin moves as its velocity says, single precision's
// rounding not adding up), the motion lost to rounding measured frame by frame, and fresh contacts (a pair's contact
// points found again after a 5 mm shift that Rapier's own recycling keeps them through).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import R from '@dimforge/rapier3d-simd-compat';
import { originFrame, freshHooks, markFresh, createMotionKeeper, floatSpacing } from '../../src/solvers/rigid-motion.js';
import { createRigidWorld } from '../../src/solvers/rigid.js';
import { createMachine } from '../../src/solvers/machine.js';

await R.init();
const cube = h => { const L = []; for (const a of [-1, 1]) for (const b of [-1, 1]) for (const c of [-1, 1]) L.push(a * h, b * h, c * h); return Float32Array.from(L); };

test('originFrame: positions in less the origin and out plus it, in double precision before they are rounded', () => {
  const F = originFrame([3000, -2, 5]);
  assert.deepEqual(F.toR([3000.25, 0, 5]), { x: 0.25, y: 2, z: 0 });
  assert.deepEqual(F.fromR({ x: 0.25, y: 2, z: 0 }), [3000.25, 0, 5]);
  // (a point 0.1 mm past 3 km: as a single float it is 3000 or 3000.000244; shifted first, it keeps its 0.1 mm)
  const S = F.shift(Float64Array.from([3000.0001, -2, 5]));
  assert.ok(Math.abs(S[0] - 0.0001) < 1e-10, `${S[0]}`);
  assert.equal(originFrame(null).shift(Float32Array.from([1, 2, 3]))[2], 3);
  assert.throws(() => originFrame([0, NaN, 0]), /finite/);
});

// (a 4 cm cube 3 km out, no gravity, moving at 0.3 m/s at 8,000 steps a second: single floats there are 0.24 mm apart,
// and a step moves it 37.5 um, a sixth of one)
const slow = opts => {
  const W = createRigidWorld(R, { gravity: 0, size: 0.04, dt: 1 / 8000, ...opts });
  W.addPieces([{ local: cube(0.02), c: [3000, 1, 0], density: 1000 }], { velocity: [0.3, 0, 0] });
  const x0 = W.transform(0).t.x;
  for (let f = 0; f < 100; f++) { for (let s = 0; s < 8; s++) W.step(); W.frame(); }
  const out = { moved: W.transform(0).t.x - x0, options: W.options() }; W.free(); return out;
};

test('origin: a slow piece 3 km from the world origin moves only in a world about a point near it', () => {
  const W = slow({}), F = slow({ origin: [3000, 0, 0] });
  assert.ok(Math.abs(W.moved) < 1e-3, `about the world's origin: moved ${W.moved} m`);
  assert.ok(Math.abs(F.moved - 0.03) < 1e-6, `about [3000, 0, 0]: moved ${F.moved} m`);
});

test("keepMotion: the slow piece about the world's origin moves as its velocity says, its rounding not adding up; the motion lost is measured", () => {
  const K = slow({ keepMotion: true }), M = slow({ checks: true });
  // (each pose within a float's spacing there of where it went: the 30 mm within one spacing)
  assert.ok(Math.abs(K.moved - 0.03) < floatSpacing(3000), `kept: moved ${K.moved} m`);
  const mk = K.options.motion, mm = M.options.motion;
  // (kept, each frame is out by less than a spacing there, 0.244 mm: more than the 0.1 mm a frame may lose, so some frames
  // are still over; about [3000, 0, 0] none would be)
  assert.ok(mk.kept && mk.frames > 50 && mk.worstMm < 0.245 && mk.over < mm.over, JSON.stringify(mk));
  // (measured only: each 1 ms frame Rapier lost its 0.3 mm)
  assert.ok(!mm.kept && mm.frames > 50 && mm.over > 50 && mm.worstMm > 0.29, JSON.stringify(mm));
  assert.equal(M.options.checks.motion.ok, false);
  const O = slow({ origin: [3000, 0, 0], checks: true }).options.motion; assert.ok(O.frames > 50 && O.over === 0, JSON.stringify(O));
});

test('createMotionKeeper: a body moved by something other than its velocity (the position pass) is not counted as lost', () => {
  const w = new R.World({ x: 0, y: 0, z: 0 }); w.timestep = 1 / 1000;
  const b = w.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(0, 1, 0).setLinvel(0.1, 0, 0)); w.createCollider(R.ColliderDesc.cuboid(0.01, 0.01, 0.01), b);
  const k = createMotionKeeper(w, { dt: 1 / 1000 }); k.add(b);
  for (let s = 0; s < 40; s++) {
    k.before(); w.step();
    if (s === 20) { const t = b.translation(); b.setTranslation({ x: t.x, y: t.y + 0.002, z: t.z }, false); k.moved(b, [0, 0.002, 0]); }
    k.after(); if (s % 10 === 9) k.frame();
  }
  const r = k.report(); assert.ok(r.frames >= 3 && r.over === 0 && r.worstMm < 1e-3, JSON.stringify(r));
});

const boxPts = (hx, hy, hz) => { const p = []; for (const a of [-1, 1]) for (const b of [-1, 1]) for (const c of [-1, 1]) p.push(a * hx, b * hy, c * hz); return Float32Array.from(p); };
// (a bar lying across a narrow rail: its contact points in its own frame sit where the rail crosses it. Shifted 5 mm along
// its length in place and stepped, Rapier keeps the old points (5 % of lengthUnit 0.25 m is 12.5 mm); fresh finds them again)
const shifted = fresh => {
  const w = new R.World({ x: 0, y: 0, z: 0 }); w.timestep = 1 / 1000; w.lengthUnit = 0.25;
  const fb = w.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(0, -0.05, 0)); w.createCollider(R.ColliderDesc.convexHull(boxPts(0.005, 0.05, 0.3)), fb);
  const b = w.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(0, 0.0048, 0).setCanSleep(false)), col = w.createCollider(R.ColliderDesc.convexHull(boxPts(0.15, 0.005, 0.01)), b);
  if (fresh) markFresh(R, col);
  const hooks = fresh ? freshHooks(R) : undefined, q = new R.EventQueue(true);
  w.step(q, hooks);
  const t = b.translation(); b.setTranslation({ x: t.x + 0.005, y: t.y, z: t.z }, true); b.setLinvel({ x: 0, y: 0, z: 0 }, true);
  w.step(q, hooks);
  const xs = []; w.contactPairsWith(col, o => w.contactPair(col, o, (m, flipped) => { for (let k = 0; k < m.numContacts(); k++) xs.push((flipped ? m.localContactPoint2(k) : m.localContactPoint1(k)).x); }));
  w.free(); return Math.min(...xs);
};

test("fresh: a pair's contact points are found again after a 5 mm shift that Rapier's recycling keeps them through", () => {
  // (the rail's 10 mm width crosses the bar at x -5..5 mm in its frame; moved 5 mm along +x, at -10..0)
  assert.ok(Math.abs(shifted(false) + 0.005) < 1e-4, `recycled: ${shifted(false)}`);
  assert.ok(Math.abs(shifted(true) + 0.01) < 1e-4, `fresh: ${shifted(true)}`);
  // (a base filter's verdict is kept: a pair it refuses stays refused)
  const H = freshHooks(R, { filterContactPair: () => null }); assert.equal(H.filterContactPair(), null);
  assert.equal(freshHooks(R).filterContactPair(), R.SolverFlags.COMPUTE_IMPULSE);
});

test("fresh in the worlds: every moving body's colliders ask for the filter, a machine's joined pairs still never collide", () => {
  const W = createRigidWorld(R, { gravity: 9.81, size: 0.05, dt: 1 / 240, fresh: true });
  W.addPieces([{ local: cube(0.02), c: [0, 0.5, 0] }]);
  assert.equal(W.world.getCollider(W.bodies()[0].collider(0).handle).activeHooks() & R.ActiveHooks.FILTER_CONTACT_PAIRS, R.ActiveHooks.FILTER_CONTACT_PAIRS);
  W.free();
  const M = createMachine(R, { fresh: true, joined: [['a', 'b']], bodies: [
    { name: 'floor', kind: 'fixed', at: [0, -0.05, 0], shapes: [{ box: [1, 0.05, 1] }] },
    { name: 'a', at: [0, 0.05, 0], shapes: [{ box: [0.05, 0.05, 0.05] }] }, { name: 'b', at: [0.02, 0.05, 0], shapes: [{ box: [0.05, 0.05, 0.05] }] }] });
  M.run(0.3);
  // (a and b overlap by 80 mm but are joined: neither is pushed out of the other, both rest on the floor)
  assert.ok(Math.abs(M.pose('a').p[0]) < 1e-3 && Math.abs(M.pose('b').p[0] - 0.02) < 1e-3, `${M.pose('a').p} ${M.pose('b').p}`);
  M.free();
});
