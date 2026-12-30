// The smoke solver's bursts and reset: inject puts in the mass and the push it is asked for, where it is asked, at the
// time asked; reset brings back the fields it was made with, so a run replayed from its start comes out as it did.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu } from '../../src/index.js';

let gpuReason = null;
try { await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const sum = (a, stride = 1, off = 0) => { let s = 0; for (let i = off; i < a.length; i += stride) s += a[i]; return s; };

test('inject: a burst puts in its mass and its push, centred where it is asked', { skip: gpuReason ?? false }, async () => {
  const { createSmoke } = await import('../../src/solvers/smoke.js');
  const gpu = await getGpu(), dx = 0.05, origin = [-1, 0, -0.5];
  const sim = createSmoke(gpu.renderer, { nx: 24, ny: 16, nz: 20, dx, origin, buoyancy: 0, iterations: 20, openTop: false });
  sim.inject({ at: [-0.4, 0.4, 0], radius: 0.08, mass: 0.002, velocity: [3, 0, 0] });
  // (straight from the buffers the burst wrote: readback also reads the pressure, which a step makes)
  const get = async b => new Float32Array(await gpu.renderer.getArrayBufferAsync(b.value));
  const r = { s: await get(sim.buffers.scalars), u: await get(sim.buffers.u), v: await get(sim.buffers.v), w: await get(sim.buffers.w) }, cell = dx ** 3;
  // the mass: the density summed over the cells times their volume (the blob lies well inside the box)
  const mass = sum(r.s, 2, 0) * cell;
  assert.ok(Math.abs(mass / 0.002 - 1) < 0.02, `mass ${mass} against 0.002`);
  // where: the density's centre is the burst's point
  let cx = 0, cy = 0, w = 0;
  for (let k = 0; k < 20; k++) for (let j = 0; j < 16; j++) for (let i = 0; i < 24; i++) { const d = r.s[(i + 24 * (j + 16 * k)) * 2]; cx += d * (origin[0] + (i + 0.5) * dx); cy += d * (origin[1] + (j + 0.5) * dx); w += d; }
  assert.ok(Math.abs(cx / w + 0.4) < dx * 0.1 && Math.abs(cy / w - 0.4) < dx * 0.1, `centre ${cx / w}, ${cy / w}`);
  // the push: along x only, nothing put across; its peak the burst's 3 m/s at the face nearest the centre (the centre is a
  // cell corner, the x faces sit half a cell up and across: sqrt(0.5) cells off, weight exp(-0.5 / 1.6^2) = 0.82)
  const umax = Math.max(...r.u), vabs = Math.max(...r.v.map(Math.abs)), wabs = Math.max(...r.w.map(Math.abs));
  const rc = 0.08 / dx, expect = 3 * Math.exp(-0.5 / (rc * rc));
  assert.ok(Math.abs(umax - expect) < 1e-3, `peak ${umax} against ${expect}`); assert.ok(vabs < 1e-6 && wabs < 1e-6);
});

test('inject with an axis: a sheet, its mass kept, its spread along the axis and across it as asked', { skip: gpuReason ?? false }, async () => {
  const { createSmoke } = await import('../../src/solvers/smoke.js');
  const gpu = await getGpu(), dx = 0.02, origin = [0, 0, 0], N = 32;
  const sim = createSmoke(gpu.renderer, { nx: N, ny: N, nz: N, dx, origin, buoyancy: 0, iterations: 10, openTop: false });
  // flattened along x: 1.5 cells that way, 5 cells across
  sim.inject({ at: [0.32, 0.32, 0.32], radius: 0.1, axis: [2, 0, 0], axisRadius: 0.03, mass: 0.003 });
  const s = new Float32Array(await gpu.renderer.getArrayBufferAsync(sim.buffers.scalars.value));
  let m = 0, cx = 0, cy = 0, cz = 0, xx = 0, yy = 0, zz = 0;
  for (let k = 0; k < N; k++) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const d = s[(i + N * (j + N * k)) * 2], x = (i + 0.5) * dx - 0.32, y = (j + 0.5) * dx - 0.32, z = (k + 0.5) * dx - 0.32;
    m += d; cx += d * x; cy += d * y; cz += d * z; xx += d * x * x; yy += d * y * y; zz += d * z * z;
  }
  assert.ok(Math.abs(m * dx ** 3 / 0.003 - 1) < 0.02, `mass ${m * dx ** 3} against 0.003`);
  assert.ok(Math.max(Math.abs(cx), Math.abs(cy), Math.abs(cz)) / m < dx * 0.1, 'centred where asked');
  // a Gaussian exp(-x^2 / r^2) has a variance of r^2 / 2: along x 0.03 m, across 0.1 m (the cells' own width adds dx^2 / 12)
  const sd = q => Math.sqrt(q / m);
  assert.ok(Math.abs(sd(xx) / Math.sqrt(0.03 ** 2 / 2 + dx * dx / 12) - 1) < 0.05, `along ${sd(xx)}`);
  for (const q of [yy, zz]) assert.ok(Math.abs(sd(q) / Math.sqrt(0.1 ** 2 / 2 + dx * dx / 12) - 1) < 0.05, `across ${sd(q)}`);
});

test('inject at a time: the burst waits for the clock', { skip: gpuReason ?? false }, async () => {
  const { createSmoke } = await import('../../src/solvers/smoke.js');
  const gpu = await getGpu(), sim = createSmoke(gpu.renderer, { nx: 12, ny: 12, nz: 12, dx: 0.1, buoyancy: 0, iterations: 10, openTop: false });
  sim.inject({ at: [0.6, 0.6, 0.6], radius: 0.15, mass: 0.01, t: 0.1 });
  sim.step(1 / 20); assert.equal(sum((await sim.readback()).s, 2, 0), 0, 'nothing yet at 0.05 s');
  sim.step(1 / 20, 2); assert.ok(sum((await sim.readback()).s, 2, 0) * 1e-3 > 0.009, 'there once the clock reaches 0.1 s');
});

test('reset: a run replayed from its start comes out as it did', { skip: gpuReason ?? false }, async () => {
  const { createSmoke } = await import('../../src/solvers/smoke.js');
  const gpu = await getGpu();
  const run = async sim => { sim.inject({ at: [0.5, 0.3, 0.5], radius: 0.12, mass: 0.004, temperature: 2, velocity: [0, 2, 1] }); for (let k = 0; k < 8; k++) sim.step(1 / 60); return sim.readback(); };
  const sim = createSmoke(gpu.renderer, { nx: 16, ny: 16, nz: 16, dx: 0.0625, buoyancy: 1, weight: 2, iterations: 20 });
  const a = await run(sim);
  sim.reset();
  assert.equal(sim.time, 0);
  const z = await sim.readback(); assert.equal(Math.max(...z.u.map(Math.abs), ...z.s.map(Math.abs), ...z.p.map(Math.abs)), 0, 'back to still air');
  const b = await run(sim);
  for (const key of ['u', 'v', 'w', 's']) assert.deepEqual(b[key], a[key], `${key} the same the second time`);
});
