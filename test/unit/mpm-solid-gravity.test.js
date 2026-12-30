// Gravity in daedala/solvers/mpm-solid (needs WebGPU; skipped without). A stiff solid's substep is so short that what
// gravity adds in one is under the smallest step of the grid's fixed point, of a collider's push and of a 32-bit position:
// rounded to the nearest, a block at rest hardly fell and the floor read its weight wrong. Here, on a perfectly regular filling
// and on a loose one: a block let go falls by g t^2 / 2, a block on the floor stays there and carries its weight, a block
// that nothing pushes keeps its momentum, and the same run gives the same bits.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu, closeGpu } from '../../src/host/gpu.js';
import { createSolidMPM, fillSolid } from '../../src/solvers/mpm-solid.js';

let gpuReason = null;
try { await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
after(closeGpu);
const skip = gpuReason ?? false, R4 = 40, g = 9.81;

// a block of 8 x 8 x 8 cells, its lower corner at `at`, eight cells of air round it; mean(): its centre's way and velocity
async function block({ dx = 1 / 256, jitter = 0, at = [0, 0, 0], gravity = g, vel = null, colliders = [] }) {
  const { renderer } = await getGpu(), W = 8 * dx, sp = dx / 2;
  const f = fillSolid({ min: at, max: at.map(x => x + W), spacing: sp, inside: () => true, jitter }), n = f.mat.length;
  const s = createSolidMPM(renderer, { particles: n, grid: [24, 24, 24], dx, origin: at.map(x => x - 8 * dx), materials: ['concrete'], gravity });
  const v = new Float32Array(n * 3); if (vel) for (let i = 0; i < n; i++) v.set(vel(f.pos[i * 3] - at[0] - W / 2, f.pos[i * 3 + 1] - at[1] - W / 2, f.pos[i * 3 + 2] - at[2] - W / 2), i * 3);
  const start = () => { s.setParticles({ pos: f.pos, mat: f.mat, vel: v }); s.setColliders(colliders); };
  start();
  const mean = b => { const way = [0, 0, 0], v = [0, 0, 0]; for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) { way[c] += (b[i * R4 + c] - f.pos[i * 3 + c]) / n; v[c] += b[i * R4 + 4 + c] / n; } return { way, v }; };
  return { s, n, start, mean, mass: n * s.params[0].rho * s.Vp };
}
const mm = x => (x * 1000).toFixed(6);

test('a block at rest falls by g t^2 / 2, on a regular filling and a loose one', { skip }, async () => {
  const T = 0.002;
  // (0.3 us; the usual substep, 0.77 us at 10 mm cells; and 0.3 us a metre from the origin, where a position's smallest
  // step is 6e-8 to 1.2e-7 m and the way in a substep at most 6e-9)
  for (const [what, dx, at, dt] of [['0.3 us', 1 / 256, [0, 0, 0], 3e-7], ['the usual substep', 0.01, [0, 0, 0], null], ['0.3 us, 1 m away', 1 / 256, [1, 1, 1], 3e-7]]) for (const jitter of [0, 1]) {
    const b = await block({ dx, at, jitter }), N = Math.ceil(T / (dt ?? b.s.dtMax(0.3)) - 1e-6);
    b.s.step(T, N);
    const { way, v } = b.mean(await b.s.read()), free = g * T * T / 2;
    console.log(`# measured: ${what} (${N} substeps), jitter ${jitter}: way ${mm(-way[1])} mm of ${mm(free)}, speed ${(-v[1]).toFixed(6)} m/s of ${(g * T).toFixed(6)}`);
    assert.ok(Math.abs(-way[1] / free - 1) < 0.01, `${what}, jitter ${jitter}: fell ${mm(-way[1])} mm in 2 ms, g t^2 / 2 is ${mm(free)}`);
    assert.ok(Math.abs(-v[1] / (g * T) - 1) < 0.01, `${what}, jitter ${jitter}: falls at ${-v[1]} m/s, g t is ${g * T}`);
    assert.ok(Math.hypot(way[0], way[2]) < 0.01 * free, `${what}, jitter ${jitter}: went sideways ${mm(way[0])} ${mm(way[2])} mm`);
  }
});

test('a block on the floor stays there and the floor carries its weight', { skip }, async () => {
  const T = 0.002;
  for (const jitter of [0, 1]) {
    const b = await block({ jitter, colliders: [{ kind: 'plane', p0: [0, 0, 0], normal: [0, 1, 0], friction: 0.5 }] }), N = Math.ceil(T / 3e-7);
    // (2 ms to come to rest: its own weight, put on at once, rings through it at first)
    b.s.step(T, N); const a = b.mean(await b.s.read()), J0 = (await b.s.readColliders())[0].impulse;
    b.s.step(T, N); const z = b.mean(await b.s.read()), J1 = (await b.s.readColliders())[0].impulse;
    const carried = (J0[1] - J1[1]) / T / (b.mass * g), sank = z.way[1] - a.way[1];
    console.log(`# measured: jitter ${jitter}: the floor carries ${carried.toFixed(4)} of the weight; the block moved ${mm(a.way[1])} mm, then ${mm(sank)} (free, ${mm(g * T * T / 2)} and ${mm(1.5 * g * T * T)})`);
    assert.ok(Math.abs(carried - 1) < 0.01, `jitter ${jitter}: the floor carries ${carried} of the block's weight`);
    assert.ok(Math.hypot(...z.way) < 0.01 * g * (2 * T) ** 2 / 2, `jitter ${jitter}: the block moved ${z.way.map(mm).join(' ')} mm in 4 ms`);
  }
});

test('a block that nothing pushes keeps its momentum', { skip }, async () => {
  const T = 0.002, N = Math.ceil(T / 3e-7);
  // (a slow drift, a millimetre a second or two, and a faster one with a spin and a stretch in it)
  for (const [what, v0, vel] of [['slow', [0.001, -0.002, 0.0015], () => [0.001, -0.002, 0.0015]], ['fast', [1, -2, 1.5], (x, y, z) => [1 - 20 * y + 5 * x, -2 + 20 * x, 1.5 - 5 * z]]]) for (const jitter of [0, 1]) {
    const b = await block({ jitter, gravity: 0, vel }), at0 = b.mean(await b.s.read()).v;
    b.s.step(T, N);
    const v = b.mean(await b.s.read()).v, drift = Math.hypot(...v.map((x, c) => x - at0[c])), rel = drift / Math.hypot(...v0);
    console.log(`# measured: ${what}, jitter ${jitter}: its mean velocity changed by ${drift.toExponential(2)} m/s of ${Math.hypot(...v0).toFixed(4)} (${(rel * 100).toExponential(1)} %)`);
    assert.ok(rel < 0.001, `${what}, jitter ${jitter}: its mean velocity went from ${at0} to ${v} m/s`);
  }
});

test('a free ball falls by g t^2 / 2', { skip }, async () => {
  const T = 0.002, y0 = 0.02, b = await block({ at: [0, 0.1, 0], colliders: [{ kind: 'capsule', p0: [0.2, y0, 0], radius: 0.005, mass: 0.004 }] });
  b.s.step(T, Math.ceil(T / 3e-7));
  const c = (await b.s.readColliders())[0], way = Math.fround(y0) - c.p0[1], free = g * T * T / 2;
  console.log(`# measured: the ball fell ${mm(way)} mm of ${mm(free)}`);
  assert.ok(Math.abs(way / free - 1) < 0.02, `fell ${mm(way)} mm, g t^2 / 2 is ${mm(free)}`);
  assert.deepEqual(c.p0, c.p1, 'a ball stays a ball');
});

test('the same run gives the same bits', { skip }, async () => {
  const colliders = [{ kind: 'plane', p0: [0, 0, 0], normal: [0, 1, 0], friction: 0.5 }, { kind: 'capsule', p0: [-0.0125, 1 / 64, 1 / 64], radius: 0.01, velocity: [40, 0, 0], mass: 0.03 }];
  const run = async b => { b.s.step(2e-4, 800); return [new Uint32Array((await b.s.read()).buffer), await b.s.readColliders()]; };
  const b = await block({ jitter: 0.3, colliders }), one = await run(b);
  b.start(); const again = await run(b), other = await run(await block({ jitter: 0.3, colliders }));
  let broken = 0; const f = new Float32Array(one[0].buffer); for (let i = 0; i < b.n; i++) if (f[i * R4 + 7] > 0.5) broken++;
  console.log(`# measured: the ball at ${one[1][1].velocity[0].toFixed(2)} m/s after it, ${broken} of ${b.n} particles broken`);
  assert.ok(broken > 0 && one[1][1].velocity[0] < 39, 'the ball struck it');
  for (const [what, r] of [['set again', again], ['a solver of its own', other]]) {
    assert.ok(one[0].every((x, i) => x === r[0][i]), `${what}: particles differ`);
    assert.deepEqual(r[1], one[1], `${what}: colliders differ`);
  }
});
