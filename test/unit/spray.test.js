// Spray (src/nodes/spray.js): the air's drag on a droplet is Stokes' for the smallest and falls to the measured fall speeds
// of raindrops up to 2 mm across (Gunn and Kinzer 1949); mist follows the wind at once, a millimetre drop flies on and
// falls at its own speed; the droplets' phase function is a whole.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three/webgpu';
import { vec3, instancedArray } from 'three/tsl';
import { getGpu, closeGpu } from '../../src/host/gpu.js';
import { dragRateJS, miePhaseJS, createSpray, puffScatterJS, sprayMesh } from '../../src/nodes/spray.js';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

const terminal = r => { let v = 0.1; for (let i = 0; i < 300; i++) v = 9.81 / dragRateJS(r, v); return v; };

test("the drag: Stokes' law for a fine droplet, and the fall speeds measured for raindrops", () => {
  const r = 10e-6, stokes = 18 * 1.8e-5 / (1000 * (2 * r) ** 2);
  assert.ok(Math.abs(dragRateJS(r, 1e-6) / stokes - 1) < 1e-3, 'Stokes at a vanishing Reynolds number');
  // (Gunn and Kinzer 1949, still air at sea level: diameter (mm) -> speed (m/s))
  for (const [d, v] of [[0.1, 0.27], [0.5, 2.06], [1.0, 4.03], [2.0, 6.49]]) {
    const got = terminal(d / 2000);
    assert.ok(Math.abs(got / v - 1) < 0.08, `${d} mm across falls at ${got.toFixed(2)} m/s (measured ${v})`);
  }
});

gpuTest('mist follows the wind at once; a millimetre drop flies on and falls at its own speed', async () => {
  const wind = vec3(7, 0, 0);
  const s = createSpray(gpu.renderer, { count: 64, wind: () => wind });
  // (mist: 50 microns; a drop: 1 mm across; both from rest, 50 m up)
  s.particles.emit({ at: [0, 50, 0], n: 1, life: [10, 10], extra: [50e-6, 0, 0, 0] });
  s.particles.emit({ at: [5, 50, 0], n: 1, life: [10, 10], extra: [0.5e-3, 0, 0, 0] });
  for (let i = 0; i < 12; i++) s.step(1 / 60);   // (0.2 s)
  let v = new Float32Array(await gpu.renderer.getArrayBufferAsync(s.particles.buffers.vel.value));
  assert.ok(v[0] > 0.95 * 7, `mist at ${v[0].toFixed(2)} m/s of the wind's 7 after 0.2 s`);
  for (let i = 0; i < 168; i++) s.step(1 / 60);  // (3 s in all)
  v = new Float32Array(await gpu.renderer.getArrayBufferAsync(s.particles.buffers.vel.value));
  const fall = -v[5], want = terminal(0.5e-3);
  assert.ok(Math.abs(fall / want - 1) < 0.05, `the drop falls at ${fall.toFixed(2)} m/s (its terminal speed ${want.toFixed(2)})`);
  assert.ok(Math.abs(v[4] - 7) < 0.3, `and is carried with the wind (${v[4].toFixed(2)} m/s)`);
});
gpuTest('a step as long as a slow frame (1/15 s) keeps mist with the wind: its relaxation (hundredths of a second) is stepped exactly, never overshooting', async () => {
  const wind = vec3(7, 0, 0);
  const s = createSpray(gpu.renderer, { count: 64, wind: () => wind });
  // (mist of 30 microns, the finest: its drag rate is near 1000/s, 70 times a step of 1/15 s)
  s.particles.emit({ at: [0, 50, 0], n: 1, velocity: [0, 3, 0], life: [10, 10], extra: [30e-6, 0, 0, 0] });
  for (let i = 0; i < 30; i++) s.step(1 / 15);   // (2 s)
  const v = new Float32Array(await gpu.renderer.getArrayBufferAsync(s.particles.buffers.vel.value));
  const fall = terminal(30e-6);   // (its settling speed: Stokes', with Schiller and Naumann's 8 % at Re 0.4)
  assert.ok(Math.abs(v[0] - 7) < 0.01, `with the wind: ${v[0].toFixed(3)} m/s`);
  assert.ok(Math.abs(-v[1] - fall) < 0.02 * fall, `settling at ${(-v[1]).toFixed(4)} m/s (terminal ${fall.toFixed(4)})`);
});

test("a thick puff of mist: what a photon count through it sends back and on, against the two-stream form", () => {
  // (a beam into a slab of droplets of optical depth 0.5 to 6 (a puff's), no absorption, HG g 0.85 (Mie for water droplets
  // of tens of microns); photons counted where they leave: back toward the beam (R), or on after scattering (T))
  let s = 4242; const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const hg = g => { const u = rnd(), t = (1 - g * g) / (1 - g + 2 * g * u); return (1 + g * g - t * t) / (2 * g); };
  for (const tau of [0.5, 1, 2, 4, 6]) {
    let R = 0, T = 0; const N = 60000;
    for (let i = 0; i < N; i++) {
      let z = 0, uz = 1, n = 0;
      for (let k = 0; k < 10000; k++) {
        const d = -Math.log(1 - rnd()), z1 = z + uz * d;
        if (z1 >= tau) { if (n > 0) T++; break; }
        if (z1 <= 0) { R++; break; }
        z = z1; n++;
        const ct = hg(0.85), st = Math.sqrt(Math.max(0, 1 - ct * ct)), sz = Math.sqrt(Math.max(0, 1 - uz * uz));
        uz = uz * ct + sz * st * Math.cos(2 * Math.PI * rnd());
      }
    }
    const m = puffScatterJS(tau);
    assert.ok(Math.abs(m.R - R / N) < 0.02 + 0.15 * R / N, `tau ${tau}: back ${m.R.toFixed(3)}, counted ${(R / N).toFixed(3)}`);
    assert.ok(Math.abs(m.T - T / N) < 0.03, `tau ${tau}: on ${m.T.toFixed(3)}, counted ${(T / N).toFixed(3)}`);
  }
});

gpuTest('a puff in front of a bright sky: what the picture holds is the sky less what the puff takes, and the light it adds, whole', async () => {
  // (one still puff over an even background, seen away from the sun; its light by the same formulas on the CPU)
  const { renderer } = gpu, N = 1, buf = v => instancedArray(new Float32Array(v), 'vec4');
  const sunDir = new THREE.Vector3(0.6, 0, -0.8), sun = 2, amb = 1, sky = 0.36, S = 65, r = 6e-5, drops = 1e8, age = 1;
  const buffers = { pos: buf([0, 0, -10, age]), vel: buf([0, 0, 0, 4]), extra: buf([r, 0, 0, 0]) }, cam = new THREE.PerspectiveCamera(20, 1, 0.1, 100);
  const rt = new THREE.RenderTarget(S, S, { type: THREE.FloatType }), read = async (sun = 2, look = 'mist') => {
    const mesh = sprayMesh({ particles: { buffers, count: N } }, { env: { sunDir: vec3(sunDir.x, sunDir.y, sunDir.z), sunColor: vec3(sun), ambient: vec3(amb) }, look, droplets: [drops, drops] });
    const scene = new THREE.Scene(), back = sun ? sky : amb / Math.PI; scene.background = new THREE.Color(back, back, back); scene.add(mesh); renderer.setRenderTarget(rt); await renderer.renderAsync(scene, cam); renderer.setRenderTarget(null);
    const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, S, S), row = px.length / 4 >= S * S ? Math.round(px.length / 4 / S) : S; return px[((S >> 1) * row + (S >> 1)) * 4];
  };
  const hg = (c, g) => (1 - g * g) / (1 + g * g - 2 * g * c) ** 1.5 / (4 * Math.PI), radius = 0.05 + 0.6 * age, tau = Math.min(6, 2 * Math.PI * r * r * drops / (Math.PI * radius * radius));
  const P = puffScatterJS(tau), c = 0.8, w = (c + 1) / 2;
  const rest = P.multiT * hg(c, 0.85 ** Math.max(tau, 2)) + P.multiR * (1 - w) / Math.PI, adds = sun * (miePhaseJS(c) * P.once + rest), want = sky * (1 - P.R) + adds + amb / Math.PI * P.R;
  const got = await read(); assert.ok(Math.abs(got / want - 1) < 0.02, `the picture holds ${got.toFixed(4)}, the formulas give ${want.toFixed(4)}`);
  // (no light is lost in water drops: under an even sky and no sun, a puff or a drop cannot be told from the sky)
  for (const look of ['mist', 'drops']) { const v = await read(0, look); assert.ok(Math.abs(v / (amb / Math.PI) - 1) < 0.01, `${look} in an even sky: ${v.toFixed(4)} of ${(amb / Math.PI).toFixed(4)}`); }
});

test("the computed phase of mist: what is left beside diffraction's half, forward, dark between 80 and 120 degrees, the rainbow near 140", () => {
  let s = 0; const n = 20000; for (let i = 0; i < n; i++) { const a = (i + 0.5) / n * Math.PI; s += miePhaseJS(Math.cos(a)) * 2 * Math.PI * Math.sin(a) * Math.PI / n; }
  assert.ok(s > 0.5 && s < 0.6, `${s.toFixed(3)} of the light`);
  const p = d => miePhaseJS(Math.cos(d * Math.PI / 180)); assert.ok(p(20) > 5 * p(50) && p(50) > 20 * p(100) && p(140) > 5 * p(120));
});
