// The rigid op's water.shallow (a field's shallow water moving its pieces): its nested settings checked as the shallow op's
// are, a run of no frames, and its work counted with the bed it adds as a static collider.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { rejectsWith, tempDir } from './helpers.js';
import { getRapier } from '../../src/host/physics.js';
import { createRigidWorld } from '../../src/solvers/rigid.js';
import { waterPatch } from '../../src/solvers/water-forces.js';

const box = g => g.box('box', { size: [0.4, 0.2, 0.4], center: [0, 0.3, 0] });
const none = g => g.points('none', { positions: [] });
const beach = (g, n = 40, dx = 0.1) => g.heightfield('beach', { size: [n * dx, n * dx], dx, layers: { height: -0.5, water: 0.5 } });

test("water.shallow's settings are checked for their types first: a wrong one is a setting_type, not a crash", async () => {
  for (const shallow of [{ sources: 5 }, { sea: null }, { manning: 'smooth' }, { order: 3 }]) {
    await rejectsWith('setting_type', () => graph('typed', g => g.rigid('r', [box(g), none(g), beach(g)], { seconds: 1, water: { shallow } })));
  }
});

test('water.shallow with no frames to run gives the pieces back where they were', async () => {
  for (const seconds of [0, 0.004]) {
    const { values } = await cook(graph('still', g => g.rigid('r', [box(g), none(g), beach(g)], { seconds, fps: 60, density: 500, water: { shallow: {} } })), { cacheDir: tempDir() });
    const geo = values.get('r');
    assert.ok(geo?.detail?.rigid, `a result for seconds ${seconds}`);
    assert.equal(geo.detail.rigid.water.pieces[0].submerged, 0);
  }
});

test("water.shallow's bed is counted in the rigid op's work before it runs", async () => {
  // a 100 x 100 field at 10 cm: its bed is 19,602 triangles, 153 body steps a step besides the box (rigidWork); at a
  // budget of 40,000 body steps (8e7 x 5e-4) the run is refused, as without the bed (16,400) it would not be
  const big = g => g.heightfield('beach', { size: [10, 10], dx: 0.1, layers: { height: -0.5, water: 0.5 } });
  const e = await rejectsWith('over_limit', () => cook(graph('bed', g => g.rigid('r', [box(g), none(g), big(g)], { seconds: 1, fps: 60, substeps: 4, density: 500, water: { shallow: {} } })), { cacheDir: tempDir(), limits: { work: 5e-4 } }));
  assert.match(e.message, /rigid/);
});

test("a rigid world's water body it does not have is an error, not a dry body", async () => {
  const R = await getRapier(), world = createRigidWorld(R, { size: 0.3 });
  const local = Float32Array.from([-0.1, -0.1, -0.1, 0.1, -0.1, -0.1, -0.1, 0.1, -0.1, 0.1, 0.1, -0.1, -0.1, -0.1, 0.1, 0.1, -0.1, 0.1, -0.1, 0.1, 0.1, 0.1, 0.1, 0.1]);
  const [k] = world.addPieces([{ local, c: [0, 0, 0], density: 500 }]);
  world.addWaterBody(k, { water: (x, z, t) => waterPatch({ level: 0, cx: x, cz: z, t }) });
  world.step();
  assert.ok(world.waterBody(0).submerged > 0);
  assert.throws(() => world.waterBody(1), /no water body 1/);
  world.free();
});
