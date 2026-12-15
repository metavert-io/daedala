// Solids in the material point method (needs WebGPU; skipped without): a bucket holding sand is pushed down by its weight; a
// square silo drains at a steady rate, and two orifice sizes drain in the ratio Beverloo's law gives, (D - k dx)^(5/2), with
// the empty annulus k a few cells wide as it is in a grid of this size; a bucket of copper plate half a cell thick holds the
// sand poured into it, every grain, and is pushed down by its weight; and sand poured onto a plate stands in a heap at its
// angle of repose.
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


// A round bucket as a machine makes one (eight wall plates round a disc floor: daedala/solvers/machine's shapes as the
// machine op hands them over), of copper plate 3 mm thick in cells 6 mm across (half a cell), 5 cm of sand in it and a stream
// of 0.12 kg poured in from 4 cm over its rim. Without the cell size the colliders have only the grid's nodes, which such a
// plate hardly holds: every grain falls through (checked first, over a second). With it: no grain is ever outside the walls or
// under the floor, and at rest the bucket is pushed down by the weight of what it holds, within 2 %.
async function thinBucket({ thin, pour = 0.25, seconds }) {
  const { createMPM } = await import('../../src/solvers/mpm.js');
  const { createMpmColliders } = await import('../../src/solvers/mpm-bodies.js');
  const r = (await getGpu()).renderer, dx = 0.006, pm = rho * dx ** 3 / 8, t = 0.003, R = 0.046, H = 0.11, y0 = 0.03, n = 8, u = 0.25, rs = 0.01, h0 = y0 + H + 0.04;
  const min = [-0.09, 0, -0.09], max = [0.09, h0 + pour + 0.02, 0.09], grid = max.map((h, c) => Math.ceil((h - min[c]) / dx) + 6), origin = min.map(v => v - 3 * dx);
  const col = createMpmColliders({ maxBodies: n + 1, particleMass: pm, floor: { y: 0, friction: 0.6 }, friction: 0.45, ...(thin ? { dx } : {}) });
  // (the floor a cylinder of half-height t / 2: the rounded box the machine makes of it; the walls lean on it as roundVessel's do)
  const half = (R + t) * Math.tan(Math.PI / n) + t * 0.5, plates = [{ position: [0, y0 - t / 2, 0], halfExtents: [R, 0, R], radius: t / 2 }];
  for (let k = 0; k < n; k++) { const a = k / n * 2 * Math.PI; plates.push({ position: [Math.sin(a) * (R + t / 2), y0 + (H - t) / 2, Math.cos(a) * (R + t / 2)], quaternion: [0, Math.sin(a / 2), 0, Math.cos(a / 2)], halfExtents: [half, (H + t) / 2, t / 2] }); }
  col.setBodies(plates);
  const list = [], holds = [], s = dx / 2, m = 0.4 * dx, Rin = R * Math.cos(Math.PI / n) - m;
  for (let x = -R + s / 2; x < R; x += s) for (let y = y0 + m + s / 2; y < y0 + 0.05; y += s) for (let z = -R + s / 2; z < R; z += s) if (Math.hypot(x, z) < Rin - s / 2) { list.push(x, y, z, 2, 0, 0, 0, 0); holds.push(0, 0); }
  for (let x = -rs + s / 2; x < rs; x += s) for (let y = h0 + s / 2; y < h0 + pour; y += s) for (let z = -rs + s / 2; z < rs; z += s) if (Math.hypot(x, z) < rs) { list.push(x, y, z, 2, 0, 0, 0, 0); holds.push(0.3 + (y - h0) / u, 0); }
  const N = list.length / 8, mpm = createMPM(r, { particles: N, grid, dx, origin, floorY: 0, boundary: col.boundary, collide: col.collide, ghostWalls: true });
  mpm.setParticles(Float32Array.from(list)); mpm.setHolds(Float32Array.from(holds));
  // outside: beyond the middle of a wall (below the rim), or under the middle of the floor
  const outside = P => { let o = 0; for (let i = 0; i < N; i++) { if (P[i * 4 + 3] < 0.5 || P[i * 4 + 1] > y0 + H) continue; let pr = -1; for (let k = 0; k < n; k++) { const a = k / n * 2 * Math.PI; pr = Math.max(pr, P[i * 4] * Math.sin(a) + P[i * 4 + 2] * Math.cos(a)); } if (P[i * 4 + 1] < y0 - t / 2 || pr > R + t / 2) o++; } return o; };
  const frames = Math.round(seconds * 60);
  let worst = 0, down = 0;
  for (let f = 0; f < frames; f++) {
    col.clear(r); mpm.step(1 / 60, substeps(dx));
    if (f % 6 === 5 || f >= frames - 30) worst = Math.max(worst, outside(new Float32Array(await r.getArrayBufferAsync(mpm.pPos.value))));
    if (f >= frames - 30) down -= (await col.readForces(r, 1 / 60)).reduce((a, b) => a + b.force[1], 0) / 30;
  }
  const P = new Float32Array(await r.getArrayBufferAsync(mpm.pPos.value));
  let held = 0; for (let i = 0; i < N; i++) if (P[i * 4 + 3] > 0.5 && P[i * 4 + 1] < y0 + H && P[i * 4 + 1] > y0 - t) held++;
  return { N, worst, held, down, weight: held * pm * g };
}

test('a bucket of plate half a cell thick holds the sand poured into it, and feels its weight', { skip: gpuReason ?? false }, async t => {
  const grid = await thinBucket({ thin: false, pour: 0.001, seconds: 1 });
  assert.ok(grid.worst > grid.N * 0.5, `without the cell size, ${grid.worst} of ${grid.N} grains fall through plate half a cell thick (the grid's nodes alone)`);
  const b = await thinBucket({ thin: true, seconds: 3 });
  t.diagnostic(`grid alone: ${grid.worst} of ${grid.N} grains through; thin walls: ${b.worst} outside, ${b.held} of ${b.N} held, pushed down ${b.down.toFixed(3)} N for ${b.weight.toFixed(3)} N (${(b.down / b.weight).toFixed(4)})`);
  assert.equal(b.worst, 0, `${b.worst} grains got outside the walls or under the floor`);
  assert.ok(b.held > b.N * 0.97, `${b.held} of ${b.N} grains in the bucket`);
  assert.ok(Math.abs(b.down - b.weight) < b.weight * 0.02, `the bucket is pushed down by ${b.down} N; the sand in it weighs ${b.weight} N`);
});

// Sand poured onto a plate (the floor of a bucket) heaps up at its angle of repose, 30 to 35 degrees for dry sand. A stream
// 24 mm across falls 14 cm at 0.17 kg/s for 2.4 s (0.42 kg); the heap's flank, its 95th-percentile surface fitted from 30 % to
// 80 % of its radius, must stand at 30 to 35 degrees. At these cells (6 mm: the heap is seven cells tall) a heap stands well
// below the friction angle the solver's coefficient means (sqrt(J2) <= mu p matched to Mohr-Coulomb in triaxial compression):
// the default 0.62 (27 degrees) heaps at 10 to 15, 0.77 (32 degrees) at 25, 1.0 (42 degrees) at 32, its height over its
// radius at 35. (Lifting a tube of it, the same: 24 degrees at 0.62, 25 at 0.77; and at 0.77 it is 27 in 4 mm cells and 28 in
// 3 mm ones: the shortfall is the coarse grid's, the skin of a heap a few cells tall.) So a bench's sand takes 1.0 (the
// machine op's grainFriction), and the default stays 0.62, which matches granular collapses at a metre's scale
// (test/physics/sand-column.ts: there 0.77 runs out 2.2 m and 1.0 1.9 m, against Lube's 2.86).
test('sand poured onto a plate heaps at its angle of repose', { skip: gpuReason ?? false }, async t => {
  const { createMPM } = await import('../../src/solvers/mpm.js');
  const { createMpmColliders } = await import('../../src/solvers/mpm-bodies.js');
  const r = (await getGpu()).renderer, dx = 0.006, pm = rho * dx ** 3 / 8, L = 0.2, py = 0.02, rs = 0.012, h0 = 0.14, Hc = 0.6, u = 0.25;
  const min = [-L, 0, -L], max = [L, h0 + Hc + 0.02, L], grid = max.map((h, c) => Math.ceil((h - min[c]) / dx) + 6), origin = min.map(v => v - 3 * dx);
  const col = createMpmColliders({ maxBodies: 1, particleMass: pm, floor: { y: 0, friction: 0.6 }, friction: 0.6, dx });
  col.setBodies([{ position: [0, py - 0.0015, 0], halfExtents: [L - 0.01, 0.0015, L - 0.01] }]);
  const list = [], holds = [], s = dx / 2;
  for (let x = -rs + s / 2; x < rs; x += s) for (let y = h0 + s / 2; y < h0 + Hc; y += s) for (let z = -rs + s / 2; z < rs; z += s) if (Math.hypot(x, z) < rs) { list.push(x, y, z, 2, 0, 0, 0, 0); holds.push((y - h0) / u, 0); }
  const N = list.length / 8, mpm = createMPM(r, { particles: N, grid, dx, origin, floorY: 0, boundary: col.boundary, collide: col.collide, ghostWalls: true, friction: { sand: 1.0 } });
  mpm.setParticles(Float32Array.from(list)); mpm.setHolds(Float32Array.from(holds));
  for (let f = 0; f < (Hc / u + 0.6) * 60; f++) { col.clear(r); mpm.step(1 / 60, substeps(dx)); }
  const P = new Float32Array(await r.getArrayBufferAsync(mpm.pPos.value)), pts = [];
  for (let i = 0; i < N; i++) if (P[i * 4 + 3] > 0.5) pts.push([Math.hypot(P[i * 4], P[i * 4 + 2]), P[i * 4 + 1] - py]);
  const radii = pts.map(p => p[0]).sort((a, b) => a - b), Rd = radii[Math.floor(radii.length * 0.99)];
  const bins = Array.from({ length: Math.ceil(Rd / dx) + 1 }, () => []);
  for (const [rr, y] of pts) if (rr < bins.length * dx) bins[Math.floor(rr / dx)].push(y);
  const all = bins.map((ys, b) => { ys.sort((a, c) => a - c); return [(b + 0.5) * dx, ys.length > 3 ? ys[Math.floor(ys.length * 0.95)] : 0]; }), prof = all.filter(([x]) => x >= 0.3 * Rd && x <= 0.8 * Rd);
  const mx = prof.reduce((a, p) => a + p[0], 0) / prof.length, my = prof.reduce((a, p) => a + p[1], 0) / prof.length;
  let sxy = 0, sxx = 0; for (const [x, y] of prof) { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; }
  const angle = Math.atan(-sxy / sxx) * 180 / Math.PI;
  t.diagnostic(`flank ${angle.toFixed(1)} degrees; height over radius ${(Math.atan(all[0][1] / Rd) * 180 / Math.PI).toFixed(1)} degrees (${(all[0][1] * 1000).toFixed(0)} mm, ${(Rd * 1000).toFixed(0)} mm); ${N} grains`);
  assert.ok(angle >= 30 && angle <= 35, `the heap's flank stands at ${angle.toFixed(1)} degrees (radius ${(Rd * 1000).toFixed(0)} mm, ${N} grains)`);
});
