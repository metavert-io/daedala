// The smoke op's checks, obstacles and output.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook, getGpu } from '../../src/index.js';
import { rejectsWith, tempDir } from './helpers.js';

let gpuReason = null;
try { await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const run = (build, targets) => cook(graph('t', build), { cacheDir: tempDir(), ...(targets ? { targets } : {}) });
const box = { min: [0, 0, 0], max: [1, 1, 1], dx: 0.1 };

test('smoke checks its settings', { skip: gpuReason ?? false }, async () => {
  await rejectsWith('missing_setting', () => graph('t', g => g.smoke('s', [], { min: [0, 0, 0] })));
  await rejectsWith('setting_range', () => run(g => g.smoke('s', [], { ...box, seconds: 0, sources: [{ at: [5, 5, 5], radius: 0.01 }] })));
  await rejectsWith('setting_type', () => graph('t', g => g.smoke('s', [], { ...box, sources: [{ at: [0, 0] }] })));
  await rejectsWith('setting_type', () => run(g => g.smoke('s', [], { ...box, seconds: 0, initial: ['1', '0'] })));
  await rejectsWith('setting_range', () => run(g => g.smoke('s', [], { min: [0, 0, 0], max: [0.1, 1, 1], dx: 0.1, seconds: 0 })));
});

test('obstacles: a height field makes the cells under its ground solid, and smoke stays out of them', { skip: gpuReason ?? false }, async () => {
  const { values } = await run(g => g.smoke('s', [g.points('vent', { positions: [[0.5, 0.65, 0.5]], attribs: { radius: [0.15], density: [1], temperature: [1] } }), g.heightfield('ground', { size: [1, 1], dx: 0.1, center: [0.5, 0.5], layers: { height: 0.3 } })], { ...box, seconds: 0.5 }));
  const f = values.get('s').fields.get('smoke'), solid = f.layer('solid'), den = f.layer('density');
  assert.equal(values.get('s').detail.smoke.solid, 300, 'three layers of 10 x 10 cells under 0.3 m');
  for (let c = 0; c < solid.length; c++) if (solid[c] > 0.5) assert.equal(den[c], 0);
  assert.ok(f.layer('density').some(v => v > 0.01), 'the vent made smoke');
});

test("other solvers can be blown by the air: velocityNode on the GPU and velocityAt on a snapshot agree, at world positions", { skip: gpuReason ?? false }, async () => {
  const { createSmoke } = await import('../../src/solvers/smoke.js');
  const { Fn, instancedArray, instanceIndex, vec4 } = await import('three/tsl');
  const gpu = await getGpu(), NX = 12, NY = 8, NZ = 10, origin = [-3, 1, 2], dx = 0.5;
  // a swirl to sample: a wind tunnel's start plus turbulence, a few steps
  const sim = createSmoke(gpu.renderer, { nx: NX, ny: NY, nz: NZ, dx, origin, inflow: 2, turbulence: 3, turbulenceScale: 1, iterations: 20 });
  for (let k = 0; k < 6; k++) sim.step(1 / 30, 1);
  const pts = [[-2.6, 1.4, 2.3], [0.1, 3.3, 4.8], [2.7, 4.6, 6.6], [-1, 2, 3.5]];
  const at = instancedArray(Float32Array.from(pts.flatMap(p => [...p, 0])), 'vec4').toReadOnly(), out = instancedArray(pts.length, 'vec4');
  gpu.renderer.compute(Fn(() => { out.element(instanceIndex).assign(vec4(sim.velocityNode(at.element(instanceIndex).xyz), 0)); })().compute(pts.length));
  const got = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value)), snap = await sim.readVelocity();
  pts.forEach((p, q) => { const v = sim.velocityAt(snap, ...p); for (let c = 0; c < 3; c++) assert.ok(Math.abs(v[c] - got[q * 4 + c]) < 1e-4, `point ${q} component ${c}: CPU ${v[c]} GPU ${got[q * 4 + c]}`); });
  // and the tunnel's wind is there: along x at about its speed
  const mid = sim.velocityAt(snap, 0, 3, 4.5);
  assert.ok(mid[0] > 1 && mid[0] < 3.5, `u ${mid[0]}`);
});

test('a current live: the water sampled anywhere is the current; setCurrent changes its speed, not its direction', { skip: gpuReason ?? false }, async () => {
  const { createSmoke } = await import('../../src/solvers/smoke.js');
  const { Fn, instancedArray, instanceIndex, vec3, vec4 } = await import('three/tsl');
  const gpu = await getGpu(), NX = 24, NY = 6, NZ = 16, dx = 0.5;
  const sim = createSmoke(gpu.renderer, { nx: NX, ny: NY, nz: NZ, dx, current: [0.5, 0.2], origin: [-6, -3, -4], buoyancy: 0, u: new Float32Array((NX + 1) * NY * NZ).fill(0.5), w: new Float32Array(NX * NY * (NZ + 1)).fill(0.2) });
  const out = instancedArray(1, 'vec4'), probe = Fn(() => { out.element(instanceIndex).assign(vec4(sim.velocityNode(vec3(0, -1.5, 0)), 0)); })().compute(1);
  const sample = async () => { gpu.renderer.compute(probe); return new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value)); };
  for (let k = 0; k < 60; k++) sim.step(1 / 30);
  let v = await sample();
  assert.ok(Math.abs(v[0] - 0.5) < 0.01 && Math.abs(v[2] - 0.2) < 0.01 && Math.abs(v[1]) < 0.01, `${v}`);
  sim.setCurrent([0.25, 0.1]);
  for (let k = 0; k < 300; k++) sim.step(1 / 30);
  v = await sample();
  assert.ok(Math.abs(v[0] - 0.25) < 0.02 && Math.abs(v[2] - 0.1) < 0.02, `after setCurrent: ${v}`);
  assert.throws(() => sim.setCurrent([-0.2, 0.1]));
  await rejectsWith('setting_range', () => run(g => g.smoke('s', [], { ...box, seconds: 0, inflow: 1, current: [1, 0] })));
});
