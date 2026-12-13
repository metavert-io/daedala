// spill: where water leaves over an edge (the shallow op's spill setting and a live solver's spill()). A channel running into a
// step pours its whole flow over the brink: the points' q * dx add up to the inflow; they lie along the brink only (not on
// the face below it, nor along the gentle slope above it), point the way the water goes, and the live solver finds the same.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { tempDir } from './helpers.js';
import { getGpu, closeGpu } from '../../src/host/gpu.js';
import { createSWE, spillPoints } from '../../src/solvers/swe.js';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

// a channel 0.3 m wide between walls, falling 1 % along x, ending at x = 0.4 in a step 0.3 m down onto a floor that drains
const Q = 0.003, layers = {
  height: '(abs(z) > 0.15) * 0.5 + (x < 0.4) * (0.3 - 0.01 * x) + (x >= 0.4) * 0 ',
  drains: 'x > 0.85',
};
gpuTest('the shallow op\'s spill: a channel ending at a step pours its whole flow over the brink, and only there', async () => {
  const { values } = await cook(graph('spill', g => {
    const ch = g.heightfield('channel', { size: [2, 0.5], dx: 0.025, layers });
    g.output(g.shallow('flow', ch, { seconds: 25, manning: 0.02, sources: [{ at: [-0.85, 0], radius: 0.1, flow: Q }], drain: { layer: 'drains' }, spill: { drop: 0.1 } }));
  }), { cacheDir: tempDir() });
  const out = values.get('flow'), sp = out.detail.shallow.spill, P = out.points.data('P'), q = out.points.data('q'), dir = out.points.data('dir'), drop = out.points.data('drop');
  assert.ok(Math.abs(sp.flow - Q) / Q < 0.04, `the flow over the brink ${(sp.flow * 1000).toFixed(3)} l/s for ${Q * 1000} l/s in (drained ${out.detail.shallow.drainRate?.toFixed(5)})`);
  assert.equal(sp.points, 12, 'one point per cell across the 0.3 m channel');
  let sum = 0;
  for (let k = 0; k < sp.points; k++) {
    sum += q[k] * 0.025;
    assert.ok(Math.abs(P[k * 3] - 0.4) < 1e-6, `point ${k} at x ${P[k * 3]} (the brink is at 0.4)`);
    assert.ok(Math.abs(P[k * 3 + 2]) < 0.15 && dir[k * 3] > 0.9 && Math.abs(drop[k] - 0.296) < 0.01, `point ${k}: z ${P[k * 3 + 2]}, dir ${dir[k * 3]}, drop ${drop[k]}`);
  }
  assert.ok(Math.abs(sum - sp.flow) < 1e-9);
});

gpuTest('a live solver\'s spill finds the same brink and flow as spillPoints on its read-back state', async () => {
  const nx = 80, nz = 20, dx = 0.025, bed = new Float32Array(nx * nz), source = new Float32Array(nx * nz), hold = new Float32Array(nx * nz).fill(-1);
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
    const x = -1 + (i + 0.5) * dx, z = -0.25 + (k + 0.5) * dx, c = k * nx + i;
    bed[c] = (Math.abs(z) > 0.15 ? 0.5 : 0) + (x < 0.4 ? 0.3 - 0.01 * x : 0);
    if (Math.hypot(x + 0.85, z) <= 0.1) source[c] = 1;
    if (x > 0.85) hold[c] = 0;
  }
  const cells = source.reduce((a, v) => a + v, 0); for (let c = 0; c < source.length; c++) source[c] *= Q / (cells * dx * dx);
  const sim = createSWE(gpu.renderer, { nx, nz, dx, origin: [-1, -0.25], bed, water: new Float32Array(nx * nz), source, hold, order: 2, manning: 0.02 });
  for (let k = 0; k < 25 * 60; k++) sim.step(1 / 60, 12);
  const live = sim.spill({ drop: 0.1 }); live.update();
  const got = await live.read(), r = await sim.readback(), u = r.h.map((h, i) => h > 1e-4 ? r.hu[i] / h : 0), v = r.h.map((h, i) => h > 1e-4 ? r.hv[i] / h : 0);
  const cpu = spillPoints({ nx, nz, dx, origin: [-1, -0.25], bed, h: r.h, u, v, drop: 0.1 });
  assert.equal(got.points.length, cpu.points.length); assert.ok(Math.abs(got.flow - cpu.flow) < 1e-6 * Math.max(1, cpu.flow * 1e6), `${got.flow} vs ${cpu.flow}`);
  assert.ok(Math.abs(got.flow - Q) / Q < 0.04, `live flow over the brink ${(got.flow * 1000).toFixed(3)} l/s`);
  got.points.forEach((p, k) => { assert.equal(p.cell, cpu.points[k].cell); assert.ok(Math.abs(p.x - 0.4) < 1e-6); });
});

test('brink critical: the free overfall leaves the edge at 0.715 of critical depth (Rouse), the flow kept', async () => {
  const { overfallBrink, spillPoints } = await import('../../src/solvers/swe.js');
  const b = overfallBrink(0.025), yc = Math.cbrt(0.025 ** 2 / 9.81);
  assert.ok(Math.abs(b.critical - yc) < 1e-12 && Math.abs(b.depth - 0.715 * yc) < 1e-12 && Math.abs(b.speed * b.depth - 0.025) < 1e-12, JSON.stringify(b));
  // a channel 4 cells wide running fast and shallow (supercritical, as a shallow solve over a worn lip leaves it) onto a 0.5 m step
  const nx = 10, nz = 4, dx = 0.025, bed = new Float32Array(nx * nz), h = new Float32Array(nx * nz), u = new Float32Array(nx * nz), v = new Float32Array(nx * nz);
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) { const c = k * nx + i; bed[c] = i < 6 ? 0.5 : 0; if (i < 6) { h[c] = 0.015; u[c] = 1.6; } }
  const solved = spillPoints({ nx, nz, dx, bed, h, u, v, drop: 0.2 }), crit = spillPoints({ nx, nz, dx, bed, h, u, v, drop: 0.2, brink: 'critical' });
  assert.equal(crit.points.length, 4); assert.ok(Math.abs(crit.flow - solved.flow) < 1e-12, 'the same flow either way');
  for (const p of crit.points) { assert.ok(Math.abs(p.speed * p.depth - p.q) < 1e-9); assert.ok(p.speed < 1.0 && p.speed > 0.6, `leaves at ${p.speed.toFixed(3)} m/s, not the solved 1.6`); }
});
