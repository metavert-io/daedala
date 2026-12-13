// The combustion solver: what lights and what does not, where heat goes, wind, ground, moving the grid, nesting, lights;
// the blackbody colour used to draw it.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook, getGpu, closeGpu } from '../../src/index.js';
import { tempDir } from './helpers.js';

let gpu = null, reason = null;
try { gpu = await getGpu(); } catch (e) { reason = `no WebGPU here: ${e.message}`; }
after(closeGpu);
const gpuTest = (name, fn) => test(name, { skip: reason ?? false }, fn);
const mod = () => import('../../src/solvers/combustion.js');
const run = (sim, seconds) => { for (let k = 0; k < Math.round(seconds * 60); k++) sim.step(1 / 60); };
const box = { nx: 24, ny: 48, nz: 24, dx: 0.1, origin: [-1.2, 0, -1.2], texture: false, turbulence: 0, disturbance: 0 };

gpuTest('fuel with no heat never lights; with heat it burns, and the heat rises above it', async () => {
  const { createCombustion } = await mod();
  const cold = createCombustion(gpu.renderer, box);
  cold.setEmitter(0, { a: [0, 0.3, 0], radius: 0.3, fuel: 2, heat: 0 });
  run(cold, 1.5);
  const c = await cold.stats();
  assert.ok(c.maxT < 1e-3 && c.fuel > 0.05, `cold: max ${c.maxT} K, fuel ${c.fuel}`);
  const lit = createCombustion(gpu.renderer, box);
  lit.setEmitter(0, { a: [0, 0.3, 0], radius: 0.3, fuel: 2, heat: 800 });
  run(lit, 2);
  const s = await lit.stats(), p = await lit.profile();
  assert.ok(s.maxT > 500 && s.soot > 0, `lit: max ${s.maxT.toFixed(0)} K, soot ${s.soot.toFixed(4)}`);
  const centre = p.heat.reduce((a, h, j) => a + h * p.y[j], 0) / p.heat.reduce((a, h) => a + h, 0);
  assert.ok(centre > 0.6, `heat centred at ${centre.toFixed(2)} m, above the source at 0.3 m`);
  const lights = lit.lights(); await new Promise(r => setTimeout(r, 50)); const L = lit.lights().filter(l => l.burn > 0);
  void lights;
  assert.ok(L.length > 0 && L.every(l => Math.hypot(l.x, l.z) < 0.6), `lights at ${JSON.stringify(L.map(l => [l.x.toFixed(2), l.y.toFixed(2), l.z.toFixed(2)]))}`);
});

gpuTest('wind carries the plume downwind; the ground is solid', async () => {
  const { createCombustion } = await mod();
  const ground = new Float32Array(24 * 24); for (let k = 0; k < 24; k++) for (let i = 0; i < 24; i++) ground[k * 24 + i] = 0.2 + 0.25 * (i / 23);   // a slope rising to +x
  const sim = createCombustion(gpu.renderer, { ...box, ground, wind: [2.5, 0, 0], buoyancy: 0.02 });
  sim.setEmitter(0, { a: [-0.6, 0.55, 0], radius: 0.25, fuel: 2, heat: 900 });
  run(sim, 2);
  const r = await sim.readback(), NX = 24, NY = 48;
  let hx = 0, h = 0, inGround = 0;
  for (let k = 0; k < 24; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
    const c = i + NX * (j + NY * k), T = r.s[c * 4 + 1], y = (j + 0.5) * 0.1;
    hx += T * (-1.2 + (i + 0.5) * 0.1); h += T;
    if (y < ground[k * 24 + i] && (T > 1e-4 || r.s[c * 4] > 1e-4)) inGround++;
  }
  assert.ok(hx / h > -0.45, `heat centred at x ${(hx / h).toFixed(2)}, downwind of the source at -0.6`);
  assert.equal(inGround, 0, 'no heat or fuel inside the ground');
});

gpuTest('recenter moves the gas by whole cells, exactly', async () => {
  const { createCombustion } = await mod();
  const sim = createCombustion(gpu.renderer, box);
  sim.setEmitter(0, { a: [0, 0.6, 0], radius: 0.3, fuel: 2, heat: 900 });
  run(sim, 0.5);
  sim.clearEmitters();
  const before = await sim.readback();
  const d = sim.recenter([-1.0, 0.3, -1.2]);   // two cells east, three up
  assert.deepEqual(d, [2, 3, 0]);
  const after = await sim.readback(), NX = 24, NY = 48;
  let worst = 0;
  for (let k = 0; k < 24; k++) for (let j = 0; j < NY - 3; j++) for (let i = 0; i < NX - 2; i++) {
    const a = before.s[((i + 2) + NX * ((j + 3) + NY * k)) * 4 + 1], b = after.s[(i + NX * (j + NY * k)) * 4 + 1];
    worst = Math.max(worst, Math.abs(a - b));
  }
  assert.ok(worst < 1e-4, `worst difference ${worst}`);
});

gpuTest('a coarse grid round a fine one takes up its heat and carries the plume on', async () => {
  const { createCombustion, createNest } = await mod();
  const fine = createCombustion(gpu.renderer, box);
  const coarse = createCombustion(gpu.renderer, { nx: 12, ny: 24, nz: 12, dx: 0.4, origin: [-2.4, 0, -2.4], texture: false, turbulence: 0, disturbance: 0 });
  fine.setEmitter(0, { a: [0, 0.3, 0], radius: 0.3, fuel: 2, heat: 900 });
  const nest = createNest(gpu.renderer, fine, coarse);
  for (let k = 0; k < 150; k++) nest.step(1 / 60);
  const p = await coarse.profile();
  const above = p.heat.reduce((a, h, j) => a + (p.y[j] > 4.8 ? h : 0), 0);
  assert.ok(above > 0, `heat in the coarse grid above the fine box (4.8 m): ${above.toFixed(2)}`);
});

gpuTest('blackbody colour: red when dull, yellow hotter, near white at the sun\'s temperature', async () => {
  const { blackbodyChroma } = await import('../../src/nodes/fire.js');
  const { values } = await cook(graph('t', g => {
    const pts = g.generate('pts', { code: () => ({ P: [1000, 0, 0, 1800, 0, 0, 5800, 0, 0] }) });
    g.kernel('c', pts, { reads: ['P'], writes: { c: 'f32x3' }, code: (T, a) => { a.c.assign(blackbodyChroma(a.P.x)); } });
  }), { cacheDir: tempDir() });
  const c = values.get('c').points.data('c');
  assert.ok(c[0] === 1 && c[1] < 0.2 && c[2] < 0.02, `1000 K: ${[...c.slice(0, 3)]}`);
  assert.ok(c[3] === 1 && c[4] > 0.3 && c[4] < 0.7 && c[5] < c[4], `1800 K: ${[...c.slice(3, 6)]}`);
  assert.ok(Math.min(c[6], c[7], c[8]) > 0.8, `5800 K: ${[...c.slice(6, 9)]}`);
});
