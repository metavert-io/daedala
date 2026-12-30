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
  const { renderer } = await getGpu(), dx = 1 / 256, sp = dx / 2, W = 8 * dx, T = 0.002, R4 = 40;   // (exact in 32 bits)
  const fall = async box => {
    const f = fillSolid({ min: [0, 0, 0], max: [W, W, W], spacing: sp, inside: () => true, jitter: 0 }), n = f.mat.length;
    const s = createSolidMPM(renderer, { particles: n, grid: [24, 24, 24], dx, origin: [-8 * dx, -8 * dx, -8 * dx], materials: ['concrete'], gravity: 9.81 });
    s.setParticles({ pos: f.pos, mat: f.mat });
    s.setColliders([{ kind: 'box', centre: box, halfExtents: [W / 2, W / 2, W / 2], friction: 0 }]);
    s.step(T, Math.ceil(T / s.dtMax(0.3)));
    const b = await s.read(), v = [0, 0, 0]; for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) v[c] += b[i * R4 + 4 + c] / n;
    return v;
  };
  for (const [side, box] of [['left', [-W / 2, W / 2, W / 2]], ['right', [1.5 * W, W / 2, W / 2]], ['behind', [W / 2, W / 2, -W / 2]], ['over it', [W / 2, 1.5 * W, W / 2]]]) {
    const v = await fall(box);
    assert.ok(Math.abs(v[1] / (-9.81 * T) - 1) < 0.02, `a box ${side}: falls at ${v[1]} m/s, free ${-9.81 * T}`);
  }
  const v = await fall([W / 2, -W / 2, W / 2]);
  assert.ok(Math.abs(v[1]) < 0.3 * 9.81 * T, `a box under it: ${v[1]} m/s`);
});
