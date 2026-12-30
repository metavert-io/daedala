// The rigid world's speed limit: Rapier holds every body under 400 length units a second, and the world's length unit is
// the pieces' size, so 5 cm pieces are held to 20 m/s. With maxSpeed a 5 cm piece and a 50 mm ball launched at 60 m/s keep
// it, and the contact tolerances stay those of the pieces' size; without it the world is as it was.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getRapier } from '../../src/host/physics.js';
import { createRigidWorld } from '../../src/solvers/rigid.js';

const cube = h => Float32Array.from([-1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1].map(v => v * h));

test('a 0.05 m piece and a 50 mm ball launched at 60 m/s keep their speed', async () => {
  const R = await getRapier(), w = createRigidWorld(R, { dt: 1e-4, size: 0.05, gravity: 0, maxSpeed: 150 });
  const [k] = w.addPieces([{ local: cube(0.025), c: [0, 1, 0], density: 2400 }], { velocity: [60, 0, 0] });
  const b = w.addSphere([0, 2, 0], 0.025, { velocity: [0, 0, 60], ccd: false });
  for (let i = 0; i < 100; i++) w.step();
  assert.ok(Math.abs(w.velocity(k).x - 60) < 1e-3, `piece at ${w.velocity(k).x} m/s`);
  assert.ok(Math.abs(w.velocity(b).z - 60) < 1e-3, `ball at ${w.velocity(b).z} m/s`);
  assert.ok(Math.abs(w.transform(k).t.x - 0.6) < 1e-4, 'it travelled 0.6 m in 10 ms');
  // the tolerances are the size's: allowed error and prediction distance in metres as with the unit at 0.05
  const ip = w.world.integrationParameters, raw = new R.World({ x: 0, y: 0, z: 0 }); raw.lengthUnit = 0.05;
  const rp = raw.integrationParameters, abs = (p, u) => [p.normalizedAllowedLinearError * u, p.normalizedPredictionDistance * u];
  const [e1, d1] = abs(ip, w.world.lengthUnit), [e0, d0] = abs(rp, 0.05);
  assert.ok(Math.abs(e1 - e0) < 1e-9 && Math.abs(d1 - d0) < 1e-9, `allowed error ${e1} (${e0}), prediction ${d1} (${d0}) m`);
  raw.free();
  w.free();
});

test('maxSpeed raises the limit further, and a world whose size already allows it is unchanged', async () => {
  const R = await getRapier(), fast = createRigidWorld(R, { dt: 1e-4, size: 0.05, gravity: 0, maxSpeed: 300 });
  const [k] = fast.addPieces([{ local: cube(0.025), c: [0, 1, 0], density: 2400 }], { velocity: [250, 0, 0] });
  for (let i = 0; i < 10; i++) fast.step();
  assert.ok(Math.abs(fast.velocity(k).x - 250) < 1e-3);
  const big = createRigidWorld(R, { dt: 1e-3, size: 1, maxSpeed: 150 });
  assert.equal(big.world.lengthUnit, 1);
  fast.free(); big.free();
});

test('without maxSpeed the length unit and the tolerances are the size\'s, as Rapier gives them', async () => {
  const R = await getRapier(), w = createRigidWorld(R, { dt: 1e-4, size: 0.05 }), raw = new R.World({ x: 0, y: 0, z: 0 });
  assert.ok(Math.abs(w.world.lengthUnit - 0.05) < 1e-9);
  for (const k of ['normalizedAllowedLinearError', 'normalizedPredictionDistance', 'contact_natural_frequency']) assert.equal(w.world.integrationParameters[k], raw.integrationParameters[k], k);
  w.free(); raw.free();
});

test('a ball in a scaled world falls and flies as in a metre one, and bonds are refused there', async () => {
  const R = await getRapier(), go = o => {
    const w = createRigidWorld(R, { dt: 1e-3, size: 0.05, maxSpeed: 150, ...o }), k = w.addSphere([1, 2, 3], 0.025, { velocity: [30, 0, 0] });
    for (let i = 0; i < 100; i++) w.step();
    const t = w.transform(k).t, v = w.velocity(k), m = w.volume(k); w.free(); return [t.x, t.y, t.z, v.x, v.y, v.z, m * 1e4];
  };
  const a = go({}), b = go({ scale: 100, origin: [1, 1, 1] });
  a.forEach((x, i) => assert.ok(Math.abs(x - b[i]) < 1e-3, `${i}: ${x} against ${b[i]}`));
  const w = createRigidWorld(R, { size: 0.05, scale: 100 });
  assert.throws(() => w.addBonds([]), /not with scale/);
  w.free();
});
