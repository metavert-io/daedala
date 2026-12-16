// Skin's optics (nodes/human): light scattered under curved skin, pre-integrated from the measured diffusion profile; the
// skin's curvature from its mesh; the measured specular by region. Drawn on the GPU (headless, skipped without one): a lit
// sphere of skin keeps Lambert's energy (scattering moves light, it adds none), reaches past the terminator by colour and
// further round a tighter curve, is never NaN at grazing angles, and reflects about 0.028 at normal incidence.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import * as TSL from 'three/tsl';
import { skinMaterial, skinScatter, skinFlush, preintegratedSkin, skinCurvature, SKIN_PROFILE, SKIN_SPECULAR, SKIN_IOR, SKIN_SIGMA_TR } from '../../src/nodes/human.js';
import { getGpu, closeGpu } from '../../src/host/gpu.js';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

// (the scattered light round the whole ring, by the trapezoid rule on n steps)
const ringTotal = (k, c, n = 720) => { let s = 0; for (let i = 0; i < n; i++) s += skinScatter(-Math.PI + (2 * Math.PI * (i + 0.5)) / n, k)[c]; return (s * 2 * Math.PI) / n; };

test('the profile is a sum of Gaussians whose weights add to one in each colour, red reaching furthest', () => {
  for (let c = 0; c < 3; c++) assert.ok(Math.abs(SKIN_PROFILE.reduce((s, [, w]) => s + w[c], 0) - 1) < 0.002, `colour ${c}'s weights add to one`);
  const reach = c => SKIN_PROFILE.reduce((s, [v, w]) => s + w[c] * v, 0);   // (the profile's second moment, by colour)
  assert.ok(reach(0) > 3 * reach(1) && reach(1) > reach(2), 'red travels furthest, blue least');
  assert.ok(SKIN_SIGMA_TR[0] < SKIN_SIGMA_TR[1] && SKIN_SIGMA_TR[1] < SKIN_SIGMA_TR[2], 'red survives thickness best');
});

test('flat skin scatters as Lambert\'s cosine; curved skin keeps its energy round the ring and moves it past the terminator', () => {
  for (const th of [0, 0.4, 1.2, Math.PI / 2, 2, 3]) {
    const D = skinScatter(th, 0), c = Math.max(0, Math.cos(th));
    for (let ch = 0; ch < 3; ch++) assert.ok(Math.abs(D[ch] - c) < 1e-9, `flat at ${th}: ${D[ch]} against ${c}`);
  }
  // (the ring's total of max(0, cos) is 2: a normalised profile moves light round the ring but neither adds nor loses it)
  for (const k of [0.02, 0.1, 0.25, 0.5]) for (let c = 0; c < 3; c++) {
    const tot = ringTotal(k, c);
    assert.ok(Math.abs(tot - 2) < 0.03, `curvature ${k}/mm, colour ${c}: the ring's total ${tot.toFixed(4)} (Lambert's 2)`);
  }
  // past the terminator, red first; the tighter the curve, the further
  const past = Math.acos(-0.15);
  for (const k of [0.1, 0.25, 0.5]) { const D = skinScatter(past, k); assert.ok(D[0] > D[1] && D[1] >= D[2] && D[2] >= 0, `at ${k}/mm past the terminator: ${D.map(x => x.toFixed(4))}`); }
  assert.ok(skinScatter(past, 0.5)[0] > 2 * skinScatter(past, 0.1)[0], 'a tighter curve carries red further past the terminator');
  // and less on the lit side's peak, more in red than in blue
  const top = skinScatter(0, 0.5); assert.ok(top[0] < top[2] && top[2] <= 1 && top[0] > 0.6, `the peak ${top.map(x => x.toFixed(3))}`);
  // each colour falls from the light to its back
  for (const k of [0.05, 0.5]) for (let c = 0; c < 3; c++) {
    let last = Infinity; for (let i = 0; i <= 60; i++) { const v = skinScatter((Math.PI * i) / 60, k)[c]; assert.ok(v <= last + 1e-6, `monotone (k ${k}, colour ${c}, step ${i})`); last = v; }
  }
});

test('the pre-integrated table: Lambert on its first row, in 0..1 everywhere, by N.L across and curvature down', () => {
  const T = preintegratedSkin({ angles: 33, rows: 9 });
  assert.equal(T.data.length, 33 * 9 * 4);
  for (let i = 0; i < 33; i++) { const nl = -1 + (2 * i) / 32; for (let c = 0; c < 3; c++) assert.ok(Math.abs(T.data[i * 4 + c] - Math.max(0, nl)) < 1e-6); }
  for (let i = 0; i < T.data.length; i++) assert.ok(T.data[i] >= 0 && T.data[i] <= 1.000001 && Number.isFinite(T.data[i]));
  // (down the table, the red past the terminator grows)
  const at = (row, i, c) => T.data[(row * 33 + i) * 4 + c], i0 = 14;   // N.L = -0.125
  for (let row = 1; row < 9; row++) assert.ok(at(row, i0, 0) >= at(row - 1, i0, 0), `row ${row}`);
});

test('the skin\'s curvature from its mesh: 1/R on a sphere, none on a plane', async () => {
  const { SphereGeometry, PlaneGeometry } = await import('three/webgpu');
  for (const R of [0.01, 0.05]) {
    const g = new SphereGeometry(R, 48, 32), k = skinCurvature(g.attributes.position.array, g.attributes.normal.array, g.index.array);
    const s = Array.from(k).sort((a, b) => a - b), med = s[s.length >> 1];
    assert.ok(Math.abs(med * R - 1) < 0.05, `sphere of ${R} m: median curvature ${med.toFixed(2)} (1/R = ${(1 / R).toFixed(1)})`);
  }
  const p = new PlaneGeometry(0.2, 0.2, 10, 10), kp = skinCurvature(p.attributes.position.array, p.attributes.normal.array, p.index.array);
  assert.ok(Math.max(...kp) < 1e-6, 'a plane is flat');
});

test('the measured specular by region: the nose sharpest and strongest, the reflectance at normal incidence 0.028', () => {
  const m = k => SKIN_SPECULAR[k][0], rho = k => SKIN_SPECULAR[k][1];
  for (const k of Object.keys(SKIN_SPECULAR)) if (k !== 'nose') assert.ok(m('nose') < m(k), `the nose sharper than ${k}`);
  assert.ok(rho('nose') >= Math.max(...Object.keys(SKIN_SPECULAR).map(rho)), 'the nose strongest');
  assert.ok(m('forehead') < m('cheeks') && m('cheeks') < m('chin') && rho('forehead') > rho('cheeks'), 'the T-zone sharper and stronger than the cheeks and the chin');
  const f0 = ((SKIN_IOR - 1) / (SKIN_IOR + 1)) ** 2;
  assert.ok(f0 > 0.027 && f0 < 0.029, `F0 ${f0}`);
  // (no type given keeps the skin's flush as drawn, as type II does; darker types hide it more)
  assert.equal(skinFlush(), 1); assert.equal(skinFlush(2), 1); assert.equal(skinFlush(null, 1.2), 1.2);
  for (let t = 2; t <= 6; t++) assert.ok(skinFlush(t) < skinFlush(t - 1), `type ${t} flushes less than ${t - 1}`);
  // (the close-up skin is set to it, with its sharper lobe, its table and its fine hairs' sheen)
  const s = skinMaterial({ subsurface: true, curvature: TSL.float(20) });
  assert.ok(s.ior === SKIN_IOR && s.scatterTable?.tex && s.curvatureNode && s.oilNode && s.oilRoughnessNode && s.sheenNode && s.f0Node);
});

// ---- on the GPU: a sphere of skin, 6 cm across, lit from +x, seen from +z, drawn in linear light
async function drawSphere({ THREE, renderer }, { curvature = 1 / 0.03, light = [1, 0, 0], albedo = 0.5, size = 160 } = {}) {
  const map = new THREE.DataTexture(new Uint8Array([Math.round(albedo * 255), Math.round(albedo * 255), Math.round(albedo * 255), 255]), 1, 1);
  map.needsUpdate = true;
  const geo = new THREE.SphereGeometry(0.03, 160, 120), mat = skinMaterial({ map, subsurface: true, curvature: TSL.float(curvature) });
  const scene = new THREE.Scene(), L = new THREE.DirectionalLight(0xffffff, 1);
  L.position.set(...light); scene.add(L, L.target, new THREE.Mesh(geo, mat));
  const cam = new THREE.OrthographicCamera(-0.03, 0.03, 0.03, -0.03, 0.01, 1); cam.position.set(0, 0, 0.5); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
  const rt = new THREE.RenderTarget(size, size, { type: THREE.FloatType });
  renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null);
  const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, size, size); rt.dispose(); mat.dispose(); geo.dispose(); map.dispose();
  // each drawn pixel with its normal (the sphere's, from where it is on the disc)
  const out = [], a = (albedo * 255 / 255);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = (y * size + x) * 4; if (!(px[i + 3] > 0.5)) continue;
    const nx = ((x + 0.5) / size) * 2 - 1, ny = ((y + 0.5) / size) * 2 - 1, r2 = nx * nx + ny * ny;
    out.push({ rgb: [px[i], px[i + 1], px[i + 2]], n: r2 < 1 ? [nx, ny, Math.sqrt(1 - r2)] : null, inside: r2 < 0.96 });
  }
  return { px: out, albedo: a };
}

gpuTest('a lit sphere of skin keeps Lambert\'s energy, scatters red furthest past the terminator, more round a tighter curve', async () => {
  const s = await drawSphere(gpu);
  assert.ok(s.px.length > 160 * 160 * 0.7, `the sphere drawn (${s.px.length} pixels)`);
  for (const p of s.px) for (const v of p.rgb) assert.ok(Number.isFinite(v) && v >= 0, `a pixel ${p.rgb}`);
  // (Lambert: albedo / pi x max(0, N.L) for a light of 1 (three's physically correct units: irradiance = intensity))
  const lam = p => (s.albedo / Math.PI) * Math.max(0, p.n[0]);
  const lit = s.px.filter(p => p.inside), sum = c => lit.reduce((t, p) => t + p.rgb[c], 0), sumL = lit.reduce((t, p) => t + lam(p), 0);
  for (let c = 0; c < 3; c++) { const r = sum(c) / sumL; assert.ok(r > 0.93 && r < 1.1, `colour ${c}: the sphere returns ${r.toFixed(3)} of Lambert's light (scattering moves light, it adds none)`); }
  // past the terminator (N.L from -0.15 to -0.02): red, more than green, more than blue
  const band = sph => sph.px.filter(p => p.inside && p.n[0] < -0.02 && p.n[0] > -0.15 && Math.abs(p.n[1]) < 0.5), mean = (ps, c) => ps.reduce((t, p) => t + p.rgb[c], 0) / ps.length;
  const b0 = band(s);
  assert.ok(b0.length > 50 && mean(b0, 0) > 1.5 * mean(b0, 1) && mean(b0, 1) >= mean(b0, 2), `past the terminator: ${[0, 1, 2].map(c => mean(b0, c).toFixed(5))}`);
  // the same sphere taken as a much tighter curve (5 mm): the red past the terminator grows
  const tight = band(await drawSphere(gpu, { curvature: 1 / 0.005 }));
  assert.ok(mean(tight, 0) > 1.5 * mean(b0, 0), `red past the terminator: ${mean(tight, 0).toFixed(5)} round 5 mm, ${mean(b0, 0).toFixed(5)} round 3 cm`);
});

gpuTest('skin lit and seen at grazing angles is never NaN; it reflects about 0.028 of the light at normal incidence', async () => {
  // the light from just behind the rim, and from the camera (the rim at grazing view and light)
  for (const light of [[0, 0.02, -1], [0, 0, 1], [1, 0, 0.0001]]) {
    const s = await drawSphere(gpu, { light });
    for (const p of s.px) for (const v of p.rgb) assert.ok(Number.isFinite(v), `light ${light}: a pixel ${p.rgb}`);
  }
  // black skin, lit and seen head on: what comes back at the sphere's centre is the specular alone, F0 x D(0) / 4 for the
  // two lobes at the measured roughness: about 0.02 of the light (0.028 x (0.85 x 1.2 + 0.15 x 11) / 4). Not the hot,
  // wet spike of a lobe far sharper than skin's (0.1 and more), and not nothing
  const s = await drawSphere(gpu, { light: [0, 0, 1], albedo: 0 });
  const c = s.px.filter(p => p.n && p.n[2] > 0.999), v = c.reduce((t, p) => t + p.rgb[1], 0) / c.length;
  assert.ok(c.length > 0 && v > 0.005 && v < 0.04, `the specular at normal incidence: ${v.toFixed(4)}`);
});
