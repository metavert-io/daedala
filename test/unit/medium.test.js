// medium: water's optics by wavelength, as lookups for TSL.
// - Daylight through no water is white; through a uniform grey absorber it is that absorber's e^-cL in every colour.
// - Through clear sea water the reds go first (red < green < blue at 10 m), the light thins as it goes, and the water's own
//   colour is blue; a lagoon's is greener and its visibility shorter; the open ocean sees furthest.
// - The surface from below: the critical angle is asin(1 / 1.333) = 48.6 degrees, past it everything is reflected; straight
//   up 2% is reflected ((n - 1) / (n + 1))^2.
// - The TSL lookups give the CPU's numbers; light shafts along a line add up to the integral they stand for.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu, closeGpu } from '../../src/index.js';
import { createMedium, rgbOf, spectrum, WATER_TYPES, PACIFIC_REEF } from '../../src/solvers/medium.js';
import { Fn, instancedArray, instanceIndex, vec3, vec4, float } from 'three/tsl';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

test('white through nothing; a grey absorber dims every colour alike', () => {
  for (const v of rgbOf(() => 1)) assert.ok(Math.abs(v - 1) < 1e-9);
  for (const v of rgbOf(() => Math.exp(-0.08 * 12))) assert.ok(Math.abs(v - Math.exp(-0.96)) < 1e-9);
  const m = createMedium({ type: 'reef' });
  for (const v of m.cpu.beam(0)) assert.ok(Math.abs(v - 1) < 2e-3);
});

test('clear sea water takes the reds first and is blue; a lagoon is greener and murkier; the ocean clearest', () => {
  const reef = createMedium({ type: 'reef' }), lagoon = createMedium({ type: 'lagoon' }), ocean = createMedium({ type: 'ocean' });
  const [r, g, b] = reef.cpu.beam(10);
  assert.ok(r < g && g < b, `at 10 m ${r}, ${g}, ${b}`);
  let last = 2; for (const L of [0, 2, 5, 10, 20, 40]) { const t = reef.cpu.beam(L)[1]; assert.ok(t < last); last = t; }
  const body = reef.cpu.body(5); assert.ok(body[2] > body[1] && body[1] > body[0], `reef water ${body}`);
  const lb = lagoon.cpu.body(3), rb = reef.cpu.body(3);
  assert.ok(lb[1] / lb[2] > rb[1] / rb[2], `lagoon ${lb} greener than reef ${rb}`);
  assert.ok(ocean.visibility > reef.visibility && reef.visibility > lagoon.visibility, `${ocean.visibility}, ${reef.visibility}, ${lagoon.visibility}`);
  assert.ok(reef.visibility > 30 && reef.visibility < 50, `reef visibility ${reef.visibility}`);
  // the red end goes within a few metres of depth; blue reaches far
  const d = reef.cpu.down(15); assert.ok(d[0] < 0.01 && d[2] > 0.4, `${d}`);
  assert.throws(() => spectrum('mud'));
  assert.ok(Object.keys(WATER_TYPES).length >= 5);
});

test("Snell's window: the critical angle, total reflection past it, 2% straight up", () => {
  const m = createMedium();
  assert.ok(Math.abs(m.cpu.criticalAngle * 180 / Math.PI - 48.6) < 0.05);
  assert.equal(m.cpu.fresnel(Math.cos(m.cpu.criticalAngle + 0.01)), 1);
  assert.ok(Math.abs(m.cpu.fresnel(1) - ((1.333 - 1) / (1.333 + 1)) ** 2) < 1e-6);
  assert.ok(m.cpu.fresnel(Math.cos(m.cpu.criticalAngle - 0.02)) > 0.3, 'bright rim at the window\'s edge');
});

gpuTest('the TSL lookups give the CPU numbers; shafts along a line add up to their integral', async () => {
  const m = createMedium({ type: 'reef', level: 0, sunDir: new (await import('three/webgpu')).Vector3(0, 1, 0) });
  const Ls = [0, 1, 3, 7.5, 15, 33, 80], out = instancedArray(Ls.length * 3 + 1, 'vec4'), Lb = instancedArray(Float32Array.from(Ls), 'float');
  const pass = Fn(() => {
    const L = Lb.element(instanceIndex);
    out.element(instanceIndex).assign(vec4(m.beam(L), 0)); out.element(instanceIndex.add(Ls.length)).assign(vec4(m.down(L), 0)); out.element(instanceIndex.add(2 * Ls.length)).assign(vec4(m.body(L), 0));
  })().compute(Ls.length);
  // a level line 10 m long at 5 m depth with even light: sum of sun(5) * b * phase * beam(s) ds
  const shaft = Fn(() => { out.element(Ls.length * 3).assign(vec4(m.shaftsAlong(vec3(0, -5, 0), vec3(1, 0, 0), float(10), () => vec3(1), 200), 0)); })().compute(1);
  gpu.renderer.compute([pass, shaft]);
  const r = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value));
  Ls.forEach((L, i) => { for (const [row, f] of [[0, m.cpu.beam], [1, m.cpu.down], [2, m.cpu.body]]) { const c = f(L), q = (row * Ls.length + i) * 4; for (let k = 0; k < 3; k++) assert.ok(Math.abs(r[q + k] - c[k]) < 4e-3 + 4e-3 * c[k], `row ${row} L ${L} channel ${k}: ${r[q + k]} vs ${c[k]}`); } });
  // the integral on the CPU (the sun overhead, the line level: the phase at 90 degrees)
  const g = 0.82, hg = (1 - g * g) / Math.pow(1 + g * g, 1.5) / (4 * Math.PI), sun = m.cpu.down(5), b = m.cpu.scatter;
  for (let k = 0; k < 3; k++) {
    let sum = 0; for (let j = 0; j < 2000; j++) { const s = (j + 0.5) * 10 / 2000; sum += m.cpu.beam(s)[k] * 10 / 2000; }
    const want = sun[k] * b[k] * hg * sum, got = r[Ls.length * 3 * 4 + k];
    assert.ok(Math.abs(got - want) < 0.03 * want + 1e-6, `channel ${k}: ${got} vs ${want}`);
  }
});

gpuTest('the surface from below is never NaN, inside the window or past it', async () => {
  const m = createMedium();
  const { Fn, instancedArray, instanceIndex, vec3, vec4, float, cos, sin } = await import('three/tsl');
  const out = instancedArray(64, 'vec4');
  const pass = Fn(() => { const a = float(instanceIndex).div(63).mul(1.5), view = vec3(sin(a), cos(a), 0); out.element(instanceIndex).assign(vec4(m.surfaceFromBelow({ normal: vec3(0, 1, 0), view, sky: () => vec3(1, 1, 1), below: () => vec3(0, 0, 0.2) }), 0)); })().compute(64);
  gpu.renderer.compute(pass);
  const r = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value));
  for (let i = 0; i < 64; i++) for (let k = 0; k < 3; k++) assert.ok(Number.isFinite(r[i * 4 + k]), `ray ${i}`);
  assert.ok(r[0] > 0.9 && r[63 * 4] < 0.05, 'the sky straight up, the water mirrored at a glance');
});

test('water as measured: what the instruments gave comes back at their wavelengths', () => {
  const m = PACIFIC_REEF.measured, w = spectrum(PACIFIC_REEF), at = l => w.find(q => q.l === l), aw440 = 0.00635, bw = l => 0.00288 * Math.pow(l / 500, -4.32);
  assert.ok(Math.abs(at(440).a - aw440 - m.aph440 - m.ag440) < 1e-9, `absorption at 440 nm ${at(440).a}`);
  for (const l of [530, 540]) { const bb = at(l).bb - 0.5 * bw(l), b = at(l).b - bw(l); assert.ok(Math.abs(bb / (m.bbp532 * (532 / l) ** m.y) - 1) < 1e-9, `backscattering at ${l}: ${bb}`); assert.ok(Math.abs(bb / b - m.ratio) < 5e-4, `its share of the scattering ${bb / b}`); }
  const c = createMedium({ type: PACIFIC_REEF }).cpu.beam(10); assert.ok(c[0] < c[1] && c[1] > 0.2, `over 10 m the reds go first: ${c}`);
});
