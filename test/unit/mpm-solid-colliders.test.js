// mpm-solid's box colliders on the grid's own planes (needs WebGPU; skipped without): a face that lies exactly on a plane of
// grid nodes pushes out along its own normal, on every side. A block falls freely beside a wall without friction, and is
// carried by the box under it.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu, closeGpu } from '../../src/host/gpu.js';
import { createSolidMPM, fillSolid } from '../../src/solvers/mpm-solid.js';

let gpuReason = null;
try { await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
after(closeGpu);

test('a block falls beside a box whose face lies on the grid, and rests on one', { skip: gpuReason ?? false }, async () => {
  const { renderer } = await getGpu(), dx = 1 / 256, sp = dx / 2, W = 8 * dx, R4 = 40;   // (exact in 32 bits)
  // (a thousand times gravity for 20 us: on a filling as regular as this one, what 1 g adds in a step of 0.3 us rounds to nothing)
  const g = 9810, T = 2e-5;
  const fall = async (box, half = [W / 2, W / 2, W / 2]) => {
    const f = fillSolid({ min: [0, 0, 0], max: [W, W, W], spacing: sp, inside: () => true, jitter: 0 }), n = f.mat.length;
    const s = createSolidMPM(renderer, { particles: n, grid: [24, 24, 24], dx, origin: [-8 * dx, -8 * dx, -8 * dx], materials: ['concrete'], gravity: g });
    s.setParticles({ pos: f.pos, mat: f.mat });
    s.setColliders([{ kind: 'box', centre: box, halfExtents: half, friction: 0 }]);
    s.step(T, Math.ceil(T / s.dtMax(0.3)));
    const b = await s.read(), v = [0, 0, 0]; for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) v[c] += b[i * R4 + 4 + c] / n;
    return v;
  };
  // (walls twice as high and wide as the block: beside a wall's own top edge the nodes inside it push up)
  const X = [W / 2, W, W], Z = [W, W, W / 2];
  for (const [side, box, half] of [['left', [-W / 2, W / 2, W / 2], X], ['right', [1.5 * W, W / 2, W / 2], X], ['behind', [W / 2, W / 2, -W / 2], Z], ['over it', [W / 2, 1.5 * W, W / 2]]]) {
    const v = await fall(box, half);
    assert.ok(Math.abs(v[1] / (-g * T) - 1) < 0.02, `a box ${side}: falls at ${v[1]} m/s, free ${-g * T}`);
  }
  const v = await fall([W / 2, -W / 2, W / 2]);
  assert.ok(Math.abs(v[1]) < 0.3 * g * T, `a box under it: ${v[1]} m/s`);
});
