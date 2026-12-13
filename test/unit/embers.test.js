// embers: terminal speed in still air, lifted by an updraft faster than that, cooling with the time constant of their size,
// hot landings counted where they land.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu, closeGpu } from '../../src/index.js';
import { vec3, float } from 'three/tsl';

let gpu = null, reason = null;
try { gpu = await getGpu(); } catch (e) { reason = `no WebGPU here: ${e.message}`; }
after(closeGpu);
const gpuTest = (name, fn) => test(name, { skip: reason ?? false }, fn);
const mod = () => import('../../src/solvers/embers.js');
const mean = (a, f) => { let s = 0, n = 0; for (let i = 0; i < a.length / 4; i++) { const v = f(i); if (Number.isFinite(v)) { s += v; n++; } } return s / n; };

gpuTest('in still air an ember falls at its terminal speed; an updraft faster than that lifts it', async () => {
  const { createEmbers } = await mod();
  const e = createEmbers(gpu.renderer, { count: 256, flutter: 0, burnRate: 0, ground: () => float(-1e9) });
  e.emit({ at: [0, 100, 0], size: [0.01, 0.01], temperature: 500, life: [100, 100], n: 256 });
  for (let k = 0; k < 240; k++) e.step(1 / 60);
  const r = await e.readback(), vy = mean(r.vel, i => r.vel[i * 4 + 1]);
  // a 1 cm flake: mass 1 cm^2 x 0.5 mm x 300 kg/m^3, area 1 cm^2, Cd 1, air 1.2 kg/m^3
  const m = 1e-6 * 0.05 * 300, vt = Math.sqrt(2 * m * 9.81 / (1.2 * 1.0 * 1e-4));
  assert.ok(Math.abs(-vy / vt - 1) < 0.03, `falls at ${(-vy).toFixed(3)} m/s, terminal ${vt.toFixed(3)} m/s`);
  const up = createEmbers(gpu.renderer, { count: 64, flutter: 0, burnRate: 0, flow: () => vec3(0, vt * 2, 0) });
  up.emit({ at: [0, 0, 0], size: [0.01, 0.01], temperature: 500, life: [100, 100], n: 64 });
  for (let k = 0; k < 240; k++) up.step(1 / 60);
  const u = await up.readback();
  assert.ok(mean(u.pos, i => u.pos[i * 4 + 1]) > 3, 'risen in an updraft twice its terminal speed');
});

gpuTest('an ember cools toward the air with its time constant (larger, slower)', async () => {
  const { createEmbers } = await mod();
  const e = createEmbers(gpu.renderer, { count: 2, flutter: 0, burnRate: 0, ground: () => float(-1e9) });
  e.emit({ at: [0, 1000, 0], size: [0.01, 0.01], temperature: 1000, life: [100, 100], n: 1 });
  e.emit({ at: [0, 1000, 0], size: [0.04, 0.04], temperature: 1000, life: [100, 100], n: 1 });
  const T0 = (await e.readback()).pos;
  for (let k = 0; k < 600; k++) e.step(1 / 60);
  const T = (await e.readback()).pos;
  // tau = 1200 size + 1 s: 13 s and 49 s; after 10 s, T = T0 exp(-10 / tau)
  for (const [slot, tau] of [[0, 13], [1, 49]]) {
    const want = T0[slot * 4 + 3] * Math.exp(-10 / tau), got = T[slot * 4 + 3];
    assert.ok(Math.abs(got / want - 1) < 0.02, `size ${slot ? 4 : 1} cm: ${got.toFixed(1)} K vs ${want.toFixed(1)} K`);
  }
});

gpuTest('hot embers that reach the ground are counted where they land; cold ones are not', async () => {
  const { createEmbers } = await mod();
  const e = createEmbers(gpu.renderer, { count: 128, flutter: 0, burnRate: 0, ignitionK: 600, ground: p => p.x.mul(0.1).add(2.0) });
  e.emit({ at: [10, 6, 0], size: [0.01, 0.01], temperature: 1000, life: [60, 60], n: 20 });
  e.emit({ at: [-10, 6, 0], size: [0.01, 0.01], temperature: 300, life: [60, 60], n: 20 });
  for (let k = 0; k < 300; k++) e.step(1 / 60);
  const L = await e.landings();
  assert.equal(L.length, 20, `${L.length} landings`);
  for (const l of L) { assert.ok(Math.abs(l.x - 10) < 0.5 && Math.abs(l.y - 3) < 0.1, `landed at ${l.x}, ${l.y}`); assert.ok(l.temperature > 600); }
  assert.equal((await e.landings()).length, 0, 'cleared after reading');
});
