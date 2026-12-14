// Solids in the material point method (needs WebGPU; skipped without): a bucket holding sand is pushed down by its weight; a
// square silo drains at a steady rate, and two orifice sizes drain in the ratio Beverloo's law gives, (D - k dx)^(5/2), with
// the empty annulus k a few cells wide as it is in a grid of this size.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu } from '../../src/index.js';

let gpuReason = null;
try { await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }

const rho = 1550, g = 9.81;
const substeps = dx => Math.ceil(2.5 * Math.sqrt(900 + 4 * 500 / 3) / dx / 60);

test('a bucket of sand at rest is pushed down by the sand\'s weight', { skip: gpuReason ?? false }, async () => {
  const { createMPM } = await import('../../src/solvers/mpm.js');
  const { createMpmColliders } = await import('../../src/solvers/mpm-bodies.js');
  const r = (await getGpu()).renderer, dx = 0.006, pm = rho * dx ** 3 / 8, t = 0.006;
  const min = [-0.08, 0, -0.08], max = [0.08, 0.2, 0.08], grid = max.map((h, c) => Math.ceil((h - min[c]) / dx) + 6), origin = min.map(v => v - 3 * dx);
  const col = createMpmColliders({ maxBodies: 8, particleMass: pm, floor: { y: 0, friction: 0.6 } });
  // a bottom and four walls round an inside 0.08 x 0.08, from y 0.02
  col.setBodies([
    { position: [0, 0.02 - t, 0], halfExtents: [0.04 + t, t, 0.04 + t] },
    { position: [-0.04 - t, 0.06, 0], halfExtents: [t, 0.05, 0.04 + t] }, { position: [0.04 + t, 0.06, 0], halfExtents: [t, 0.05, 0.04 + t] },
    { position: [0, 0.06, -0.04 - t], halfExtents: [0.04, 0.05, t] }, { position: [0, 0.06, 0.04 + t], halfExtents: [0.04, 0.05, t] }]);
  const list = [], s = dx / 2;
  for (let x = -0.04 + s / 2; x < 0.04; x += s) for (let y = 0.02 + s / 2; y < 0.07; y += s) for (let z = -0.04 + s / 2; z < 0.04; z += s) list.push(x, y, z, 2, 0, 0, 0, 0);
  const N = list.length / 8, mpm = createMPM(r, { particles: N, grid, dx, origin, floorY: 0, boundary: col.boundary, ghostWalls: true });
  mpm.setParticles(Float32Array.from(list));
  let F = null;
  // (settled: its grains pack down where they meet before they come to rest)
  for (let f = 0; f < 90; f++) { col.clear(r); mpm.step(1 / 60, substeps(dx)); if (f === 89) F = await col.readForces(r, 1 / 60); }
  const down = -F.reduce((a, b) => a + b.force[1], 0), weight = N * pm * g;
  assert.ok(Math.abs(down - weight) < weight * 0.02, `the bucket is pushed down by ${down} N; the sand weighs ${weight} N`);
  const side = F.reduce((a, b) => a + Math.abs(b.force[0]) + Math.abs(b.force[2]), 0) / 2;
  assert.ok(side > 0, 'the sand pushes out on the walls too');
});

// a square silo 0.12 wide holding 0.108 deep of sand above a square hole of side D in its floor; the sand left in it at 0.4,
// 0.75 and 1.1 s
async function silo(D) {
  const { createMPM } = await import('../../src/solvers/mpm.js');
  const { createMpmColliders } = await import('../../src/solvers/mpm-bodies.js');
  const r = (await getGpu()).renderer, dx = 0.005, pm = rho * dx ** 3 / 8;
  const W = 0.06, H = 0.12, base = 0.12, t = 2 * dx, a = D / 2;
  const min = [-W - 0.02, 0, -W - 0.02], max = [W + 0.02, base + H + 0.01, W + 0.02], grid = max.map((h, c) => Math.ceil((h - min[c]) / dx) + 6), origin = min.map(v => v - 3 * dx);
  const col = createMpmColliders({ maxBodies: 8, particleMass: pm, floor: { y: 0, friction: 0.6 } });
  col.setBodies([
    // the floor: four plates round the hole
    { position: [-(a + W) / 2, base - t, 0], halfExtents: [(W - a) / 2, t, W] }, { position: [(a + W) / 2, base - t, 0], halfExtents: [(W - a) / 2, t, W] },
    { position: [0, base - t, -(a + W) / 2], halfExtents: [a, t, (W - a) / 2] }, { position: [0, base - t, (a + W) / 2], halfExtents: [a, t, (W - a) / 2] },
    { position: [-W - t, base + H / 2, 0], halfExtents: [t, H / 2 + t, W + 2 * t] }, { position: [W + t, base + H / 2, 0], halfExtents: [t, H / 2 + t, W + 2 * t] },
    { position: [0, base + H / 2, -W - t], halfExtents: [W, H / 2 + t, t] }, { position: [0, base + H / 2, W + t], halfExtents: [W, H / 2 + t, t] }]);
  const list = [], s = dx / 2;
  for (let x = -W + s / 2; x < W; x += s) for (let y = base + s / 2; y < base + H * 0.9; y += s) for (let z = -W + s / 2; z < W; z += s) list.push(x, y, z, 2, 0, 0, 0, 0);
  const mpm = createMPM(r, { particles: list.length / 8, grid, dx, origin, floorY: 0, boundary: col.boundary, ghostWalls: true });
  mpm.setParticles(Float32Array.from(list));
  const inside = async () => { const p = new Float32Array(await r.getArrayBufferAsync(mpm.pPos.value)); let n = 0; for (let i = 0; i < mpm.NP; i++) if (p[i * 4 + 3] > 0.5 && p[i * 4 + 1] > base - t) n++; return n * pm; };
  const left = [];
  for (let f = 1; f <= 66; f++) { mpm.step(1 / 60, substeps(dx)); if (f === 24 || f === 45 || f === 66) left.push(await inside()); }
  return { dx, early: (left[0] - left[1]) / 0.35, late: (left[1] - left[2]) / 0.35 };
}

test('a silo drains at a steady rate, and a wider hole faster by Beverloo\'s (D - k dx)^(5/2)', { skip: gpuReason ?? false }, async () => {
  const small = await silo(0.03), big = await silo(0.04);
  for (const [D, s] of [[0.03, small], [0.04, big]]) {
    assert.ok(s.early > 0, `D ${D}: drains (${s.early} kg/s)`);
    assert.ok(Math.abs(s.late - s.early) < 0.15 * s.early, `D ${D}: ${s.early} kg/s from 0.4 to 0.75 s, ${s.late} from 0.75 to 1.1 s`);
  }
  // the ratio of the rates gives the empty annulus: (0.04 - x) / (0.03 - x) = ratio^(2/5)
  const q = ((big.early + big.late) / (small.early + small.late)) ** 0.4, k = (0.04 - 0.03 * q) / (1 - q) / small.dx;
  assert.ok(k >= 1 && k <= 3.5, `k = ${k} cells (rates ${small.early}, ${big.early} kg/s)`);
});

