// Floating (the rigid world's floaters and ropes): a box floats at the draft Archimedes gives; moored in a current it hangs
// downstream on its taut line; on a long wave it rides up and down with the surface; a kinematic float carries it with the tide.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getRapier } from '../../src/host/physics.js';
import { createRigidWorld } from '../../src/solvers/rigid.js';

// a 1 x 0.5 x 1 m box as a piece (its eight corners about its centre), and its floater points: slabs filling it
const boxPiece = (c, density) => ({ c, density, local: Float32Array.from([-0.5, -0.25, -0.5, 0.5, -0.25, -0.5, 0.5, 0.25, -0.5, -0.5, 0.25, -0.5, -0.5, -0.25, 0.5, 0.5, -0.25, 0.5, 0.5, 0.25, 0.5, -0.5, 0.25, 0.5]) });
const slabs = () => { const P = []; for (const y of [-0.125, 0.125]) for (const x of [-0.375, -0.125, 0.125, 0.375]) for (const z of [-0.375, -0.125, 0.125, 0.375]) P.push(x, y, z); return { points: P, volumes: 0.5 / 32, heights: 0.25 }; };

test('a box of 400 kg/m^3 floats with the draft Archimedes gives (0.195 m in sea water)', async () => {
  const R = await getRapier(), w = createRigidWorld(R, { dt: 1 / 240, size: 0.5 });
  const [k] = w.addPieces([boxPiece([0, 1, 0], 400)]);
  const fl = w.addFloater(k, { ...slabs(), water: () => 0 });
  for (let i = 0; i < 240 * 12; i++) w.step();
  const y = w.transform(k).t.y, draft = 200 / 1025;
  assert.ok(Math.abs(y - (0.25 - draft)) < 0.01, `centre at ${y}, expected ${0.25 - draft}`);
  assert.ok(Math.abs(w.floaterSubmerged(fl) - draft) < 0.005);
  w.free();
});

test('moored in a current it hangs downstream on its taut line', async () => {
  const R = await getRapier(), w = createRigidWorld(R, { dt: 1 / 240, size: 0.5 });
  const [k] = w.addPieces([boxPiece([-1, 0.05, 0], 400)]);
  w.addFloater(k, { ...slabs(), water: () => 0, flow: () => [0.6, 0, 0] });
  w.addRope(k, [-0.5, 0.25, 0], [-3, 0.3, 0], 2.5);   // its upstream top edge on a 2.5 m line to a stake upstream
  for (let i = 0; i < 240 * 30; i++) w.step();
  const end = w.pointOf(k, [-0.5, 0.25, 0]), d = Math.hypot(end[0] + 3, end[1] - 0.3, end[2]);
  assert.ok(d > 2.45 && d < 2.56, `line length ${d}`);
  assert.ok(end[0] > -0.6, `hangs downstream: end at x ${end[0]}`);
  w.free();
});

test('on a long wave it rides up and down with the surface', async () => {
  const R = await getRapier(), w = createRigidWorld(R, { dt: 1 / 240, size: 0.5 });
  const [k] = w.addPieces([boxPiece([0, 0.055, 0], 400)]);
  const a = 0.3, L = 40, T = Math.sqrt(2 * Math.PI * L / 9.81), eta = (x, z, t) => a * Math.sin(2 * Math.PI * (x / L - t / T));
  w.addFloater(k, { ...slabs(), water: eta });
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < 240 * 20; i++) { w.step(); if (i > 240 * 8) { const y = w.transform(k).t.y; lo = Math.min(lo, y); hi = Math.max(hi, y); } }
  assert.ok(Math.abs((hi - lo) / 2 / a - 1) < 0.2, `rides ${((hi - lo) / 2).toFixed(3)} m on a ${a} m wave`);
  w.free();
});

test('a kinematic float carries its moored boat up with the tide', async () => {
  const R = await getRapier(), w = createRigidWorld(R, { dt: 1 / 240, size: 0.5 });
  const [fl] = w.addKinematic([{ c: [0, 0.1, 0], density: 500, local: Float32Array.from([-1.5, -0.2, -1, 1.5, -0.2, -1, 1.5, 0.2, -1, -1.5, 0.2, -1, -1.5, -0.2, 1, 1.5, -0.2, 1, 1.5, 0.2, 1, -1.5, 0.2, 1]) }]);
  const [k] = w.addPieces([boxPiece([0, 0.055, 2.6], 400)]);
  let tide = 0;
  w.addFloater(k, { ...slabs(), water: () => tide });
  w.addRope(k, [0, 0.25, -0.5], { piece: fl, at: [0, 0.2, 1] }, 0.8);
  for (let i = 0; i < 240 * 10; i++) { tide = Math.min(1, i / (240 * 6)); w.moveKinematic(fl, [0, 0.1 + tide, 0]); w.step(); }
  assert.ok(Math.abs(w.transform(fl).t.y - 1.1) < 1e-3);
  assert.ok(Math.abs(w.transform(k).t.y - (1.055)) < 0.03, `boat at ${w.transform(k).t.y}`);
  w.free();
});
