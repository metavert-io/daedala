// The sea's surface (src/nodes/sea.js): Fresnel's law for water; Cox and Munk's slopes; the sun's glitter reflects the
// right share of the sun's light and peaks where a mirror would; the water's phase function keeps Petzold's mean cosine
// and backscattered share; clear ocean water leaves the light measured from it (remote-sensing reflectance); the
// march through a height field finds the far surface; the FFT cascades' slope variance is what their fields carry; the
// sky mirrored past a wave's skyline is what a count over the slopes gives; the light a ruffled sea mirrors, by the two
// reads that stand for the slopes one sees, is what such a count gives, with and without a wave behind it.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { Fn, instancedArray, instanceIndex, uniform, vec2, vec3, vec4, float } from 'three/tsl';
import { getGpu, closeGpu } from '../../src/host/gpu.js';
import { fresnelJS, fresnel, coxMunk, glitterJS, maskingJS, visibleWeightJS, waterPhaseJS, hgPhaseJS, seaOpticsJS, rrsJS, thicknessInHeightfield, cascadeSlopeVariance, DEEP, SEA_IOR, PHASE, PHASE_G, transportExtinctionJS, forwardOrdersJS, seaFromBelow, skyShareJS, lobeNodesJS, seenFacetsJS, seenReadsJS, partsJS, overLineJS, slopeAccount, glitterSparkle } from '../../src/nodes/sea.js';
import { windModes } from '../../src/solvers/windwaves.js';
import { createMedium } from '../../src/solvers/medium.js';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);
const deg = Math.PI / 180;
const erf = x => { const t = 1 / (1 + 0.3275911 * Math.abs(x)), y = 1 - t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-x * x); return x < 0 ? -y : y; };
const sphere = (f, a0 = 0, a1 = Math.PI, n = 100000) => { let s = 0; for (let i = 0; i < n; i++) { const a = a0 + (a1 - a0) * (i + 0.5) / n; s += f(Math.cos(a)) * 2 * Math.PI * Math.sin(a) * (a1 - a0) / n; } return s; };

test("Fresnel's law for sea water: 2.1 % straight down, all of it at grazing, total reflection from below past 48.3 degrees", () => {
  assert.ok(Math.abs(fresnelJS(1) - ((SEA_IOR - 1) / (SEA_IOR + 1)) ** 2) < 1e-12, 'normal incidence: ((n - 1) / (n + 1))^2');
  assert.ok(Math.abs(fresnelJS(1) - 0.0211) < 2e-4);
  assert.ok(fresnelJS(Math.cos(89.9 * deg)) > 0.98 && fresnelJS(Math.cos(89.99 * deg)) > 0.998, 'grazing: everything reflected');
  let last = 0; for (let a = 0; a < 90; a += 1) { const F = fresnelJS(Math.cos(a * deg)); assert.ok(F >= last - 1e-12, 'rises with the angle'); last = F; }
  const crit = Math.asin(1 / SEA_IOR);
  assert.equal(fresnelJS(Math.cos(crit + 0.01), 1 / SEA_IOR), 1, 'from below past the critical angle: total');
  assert.ok(fresnelJS(Math.cos(crit - 0.02), 1 / SEA_IOR) < 1);
});

gpuTest('the shader Fresnel is the same law', async () => {
  const cs = [1, 0.9, 0.7, 0.5, 0.3, 0.15, 0.05, 0.01], n = cs.length, out = instancedArray(n, 'vec4'), inp = instancedArray(Float32Array.from(cs.flatMap(c => [c, 0, 0, 0])), 'vec4');
  gpu.renderer.compute(Fn(() => { const c = inp.element(instanceIndex).x; out.element(instanceIndex).assign(vec4(fresnel(c), fresnel(c, 1 / SEA_IOR), 0, 0)); })().compute(n));
  const r = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value));
  cs.forEach((c, i) => { assert.ok(Math.abs(r[i * 4] - fresnelJS(c)) < 1e-4, `air to water at cos ${c}`); assert.ok(Math.abs(r[i * 4 + 1] - fresnelJS(c, 1 / SEA_IOR)) < 1e-4, `water to air at cos ${c}`); });
});

test("Cox and Munk's mean square slopes of a clean sea (1954)", () => {
  const a = coxMunk(0), b = coxMunk(10);
  assert.ok(Math.abs(a.up) < 1e-12 && Math.abs(a.cross - 0.003) < 1e-12);
  assert.ok(Math.abs(b.up - 0.0316) < 1e-9 && Math.abs(b.cross - 0.0222) < 1e-9 && Math.abs(b.total - 0.0538) < 1e-9);
});

test("the sun's glitter: over every direction it sends the share of the sun's light Fresnel's law reflects, and peaks at the mirror", () => {
  // a level sea, the sun 30 degrees up toward +x, the wind along x: the radiance per unit of the sun's irradiance (across its
  // beam), times cos(view), integrated over the hemisphere, is the light the sea reflects per unit area: the irradiance on
  // it (cos of the sun from the normal) times Fresnel's share (masking takes a little at grazing)
  for (const [el, wind] of [[30, 3], [50, 7]]) {
    const sun = [Math.cos(el * deg), Math.sin(el * deg), 0], cm = coxMunk(wind), variance = [cm.up, cm.cross];
    let tot = 0, best = { v: 0, a: 0 };
    const NT = 360, NP = 360;
    for (let i = 0; i < NT; i++) for (let j = 0; j < NP; j++) {
      const th = (i + 0.5) / NT * Math.PI / 2, ph = (j + 0.5) / NP * 2 * Math.PI, v = [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)];
      const r = glitterJS({ view: v, sun, wind: [1, 0], variance }), dw = Math.sin(th) * (Math.PI / 2 / NT) * (2 * Math.PI / NP);
      tot += r * Math.cos(th) * dw;
      if (r > best.v) best = { v: r, a: { th, ph } };
    }
    const F = fresnelJS(Math.sin(el * deg)) * Math.sin(el * deg);
    assert.ok(tot > 0.85 * F && tot < 1.1 * F, `sun ${el} deg, wind ${wind} m/s: reflects ${tot.toFixed(4)}, Fresnel gives ${F.toFixed(4)}`);
    // (the brightest view: at the mirror's azimuth, toward -x, and between the horizon and the mirror's elevation: the
    // radiance carries 1 / cos(view), which draws the glitter's peak toward the horizon on a rough sea)
    const up = 90 - best.a.th / deg;
    assert.ok(Math.abs(Math.cos(best.a.ph) + 1) < 0.01 && up > 0 && up <= el + 1, `peak toward the mirror (${up.toFixed(1)} deg up)`);
  }
  // on a calm sea the peak is the mirror's
  const sun = [Math.cos(30 * deg), Math.sin(30 * deg), 0], calm = coxMunk(0.3);
  let best = { v: 0, up: 0 };
  for (let up = 0.5; up < 60; up += 0.1) { const v = [-Math.cos(up * deg), Math.sin(up * deg), 0], r = glitterJS({ view: v, sun, variance: [calm.up, calm.cross] }); if (r > best.v) best = { v: r, up }; }
  assert.ok(Math.abs(best.up - 30) < 1.5, `calm: peak ${best.up.toFixed(1)} deg up`);
});

test("Smith's masking: none from overhead, more toward grazing, more on a rougher sea", () => {
  assert.equal(maskingJS(1, 0.02), 0);
  assert.ok(maskingJS(Math.cos(80 * deg), 0.02) > maskingJS(Math.cos(60 * deg), 0.02));
  assert.ok(maskingJS(Math.cos(80 * deg), 0.05) > maskingJS(Math.cos(80 * deg), 0.01));
});

test("the water's phase function: a whole, with Petzold's mean cosine (0.924) and backscattered share (0.0183)", () => {
  assert.ok(Math.abs(sphere(waterPhaseJS) - 1) < 1e-3, 'normalised');
  const g = sphere(c => waterPhaseJS(c) * c), back = sphere(waterPhaseJS, Math.PI / 2, Math.PI);
  assert.ok(Math.abs(g - 0.924) < 0.003, `mean cosine ${g.toFixed(4)}`);
  assert.ok(Math.abs(back - 0.0183) < 0.001, `backscattered ${back.toFixed(4)}`);
  // (the single lobe it replaced, g 0.88, sends half again as much back and about twice the light at 30 degrees)
  assert.ok(sphere(c => hgPhaseJS(c, 0.88), Math.PI / 2, Math.PI) > 1.3 * back);
  const r30 = hgPhaseJS(Math.cos(30 * deg), 0.88) / waterPhaseJS(Math.cos(30 * deg));
  assert.ok(r30 > 1.5 && r30 < 2.5, `at 30 degrees: ${r30.toFixed(2)} times`);
});

test('clear ocean water leaves the light measured from it: Rrs about 0.008/sr in the blue, nearly none in the red', () => {
  const o = seaOpticsJS(createMedium({ type: 'ocean' }));
  // (oligotrophic ocean: Rrs(443) 0.008 to 0.015 /sr, Rrs(555) about 0.001 to 0.002 (e.g. Morel and Maritorena 2001's
  // clearest waters); here the colours' band averages)
  assert.ok(o.rrs[2] > 0.005 && o.rrs[2] < 0.016, `blue ${o.rrs[2].toFixed(4)}`);
  assert.ok(o.rrs[1] > 0.0005 && o.rrs[1] < 0.004, `green ${o.rrs[1].toFixed(4)}`);
  assert.ok(o.rrs[0] < 0.0005, `red ${o.rrs[0].toFixed(5)}`);
  // (more backscatter, as bubbles and sand in a breaker give: brighter, and the blue first)
  assert.ok(rrsJS(0.02, 0.05) > rrsJS(0.02, 0.005) && rrsJS(0.02, 0.005) > rrsJS(0.02, 0.0005));
});

gpuTest('the march through a height field finds the far surface, and says DEEP when there is none within reach', async () => {
  // a level surface at y = 0 (and a 1 m high step at x > 5); rays from inside the water
  const height = xz => xz.x.greaterThan(5).select(float(1), float(0));
  const cases = [
    [[0, -1, 0], [Math.SQRT1_2, Math.SQRT1_2, 0], Math.SQRT2],   // up at 45 degrees: out at sqrt 2
    [[0, -0.5, 0], [0, 1, 0], 0.5],                             // straight up
    [[0, -1, 0], [0, -1, 0], DEEP],                              // down: never
    [[4.5, -0.5, 0], [1, 0, 0], DEEP],                           // along, under the step's water: never within 8 m
  ];
  const inp = instancedArray(Float32Array.from(cases.flatMap(([o, d]) => [...o, 0, ...d, 0])), 'vec4'), out = instancedArray(cases.length, 'float');
  gpu.renderer.compute(Fn(() => { const i = instanceIndex.mul(2), o = inp.element(i).xyz, d = inp.element(i.add(1)).xyz; out.element(instanceIndex).assign(thicknessInHeightfield({ height, origin: o, dir: d, steps: 16, length: 8 })); })().compute(cases.length));
  const r = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value));
  cases.forEach(([, , want], i) => assert.ok(Math.abs(r[i] - want) < (want === DEEP ? 1 : 0.02), `case ${i}: ${r[i]} vs ${want}`));
});

gpuTest("the FFT cascades' slope variance (from their modes) is what their slope fields carry (Parseval)", async () => {
  const { createWindWaves } = await import('../../src/solvers/windwaves.js');
  const ww = createWindWaves(gpu.renderer, { wind: 7, heading: 0.4, fetch: 30000, cutoff: 8, size: 256, cascades: 4, seed: 3 });
  ww.step(12.5);
  const sv = cascadeSlopeVariance(ww.modes), { fields } = await ww.readback(), cw = Math.cos(0.4), sw = Math.sin(0.4);
  fields.forEach((f, c) => {
    let up = 0, cross = 0; const n = f.sx.length;
    for (let i = 0; i < n; i++) { const a = f.sx[i] * cw + f.sz[i] * sw, b = -f.sx[i] * sw + f.sz[i] * cw; up += a * a; cross += b * b; }
    up /= n; cross /= n;
    // (one moment of a random sea: its variance is within a sampling spread of the expected; the slope fields are at the
    // displaced points, which changes them by the choppiness: a quarter, chosen as the bound)
    assert.ok(Math.abs(up / sv[c].up - 1) < 0.25, `cascade ${c} along the wind: ${up.toExponential(3)} vs ${sv[c].up.toExponential(3)}`);
    assert.ok(Math.abs(cross / sv[c].cross - 1) < 0.25, `cascade ${c} across: ${cross.toExponential(3)} vs ${sv[c].cross.toExponential(3)}`);
  });
});

test("light through a slab of water by the similarity relation: what a photon-by-photon count with Petzold's phase function lets through", () => {
  // (a collimated beam into a slab of water, a = 0.06/m (green), b = 0.6/m (the surf's water), 1, 2 and 4 m thick, a lip
  // to a wave's crest; photons scattered by the fitted two-term phase function, absorbed along every path, counted where
  // they leave the far side; a seeded generator, so the count is the same each run)
  let s = 12345; const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const hg = g => { const u = rnd(), t = (1 - g * g) / (1 - g + 2 * g * u); return (1 + g * g - t * t) / (2 * g); };
  const slab = (a, b, L, N = 40000) => {
    let T = 0;
    for (let i = 0; i < N; i++) {
      let z = 0, uz = 1, w = 1;
      for (let k = 0; k < 2000; k++) {
        const d = -Math.log(1 - rnd()) / b, z1 = z + uz * d;
        if (z1 >= L) { T += w * Math.exp(-a * (L - z) / uz); break; }
        if (z1 < 0) break;
        w *= Math.exp(-a * d); z = z1;
        const ct = hg(rnd() < PHASE.a ? PHASE.g1 : PHASE.g2), st = Math.sqrt(Math.max(0, 1 - ct * ct)), sz = Math.sqrt(Math.max(0, 1 - uz * uz));
        uz = uz * ct + sz * st * Math.cos(2 * Math.PI * rnd());
      }
    }
    return T / N;
  };
  assert.ok(Math.abs(PHASE_G - 0.924) < 0.001, `the mean cosine: ${PHASE_G.toFixed(4)}`);
  for (const L of [1, 2, 4]) {
    const mc = slab(0.06, 0.6, L), sim = Math.exp(-transportExtinctionJS(0.06, 0.6) * L), beam = Math.exp(-0.66 * L);
    // (the relation is a little conservative here (it counts as lost the light scattered aside that still gets through):
    // within 12 % of the count, where the beam's law is short by a factor of 1.8 to 10)
    assert.ok(Math.abs(sim / mc - 1) < 0.12, `${L} m: similarity ${sim.toFixed(3)}, counted ${mc.toFixed(3)}`);
    assert.ok(beam / mc < 0.6, `${L} m: the beam's ${beam.toFixed(3)} is far short of it`);
  }
});

test("the sun's light through a lip by successive orders of scattering: what a photon count lets through at each angle", () => {
  // (a collimated beam into slabs of 0.5 to 4 m of the surf's water (a 0.06, b 0.6 /m), photons scattered by the fitted
  // phase function in three dimensions, counted by the angle they leave at (5-degree to 15-degree bins from 5 to 60 degrees),
  // as radiance per unit of the beam's irradiance; the successive-orders sum, read at each bin's middle, within 15 %)
  let s = 777; const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const hg = g => { const u = rnd(), t = (1 - g * g) / (1 - g + 2 * g * u); return (1 + g * g - t * t) / (2 * g); };
  const edges = [5, 10, 20, 30, 45, 60].map(d => d * Math.PI / 180);
  const count = (a, b, L, N = 120000) => {
    const H = new Float64Array(edges.length - 1);
    for (let i = 0; i < N; i++) {
      let z = 0, ux = 0, uy = 0, uz = 1, w = 1, n = 0;
      for (let k = 0; k < 4000; k++) {
        const d = -Math.log(1 - rnd()) / b, z1 = z + uz * d;
        if (z1 >= L) { if (n > 0) { const th = Math.acos(Math.min(1, uz)); for (let j = 0; j < H.length; j++) if (th >= edges[j] && th < edges[j + 1]) { H[j] += w * Math.exp(-a * (L - z) / uz); break; } } break; }
        if (z1 < 0) break;
        w *= Math.exp(-a * d); z = z1; n++;
        const ct = hg(rnd() < PHASE.a ? PHASE.g1 : PHASE.g2), st = Math.sqrt(Math.max(0, 1 - ct * ct)), ph = 2 * Math.PI * rnd();
        if (Math.abs(uz) > 0.99999) { ux = st * Math.cos(ph); uy = st * Math.sin(ph); uz = ct * Math.sign(uz); }
        else { const den = Math.sqrt(1 - uz * uz), nx = st * (ux * uz * Math.cos(ph) - uy * Math.sin(ph)) / den + ux * ct, ny = st * (uy * uz * Math.cos(ph) + ux * Math.sin(ph)) / den + uy * ct, nz = -st * Math.cos(ph) * den + uz * ct; ux = nx; uy = ny; uz = nz; }
      }
    }
    return [...H].map((h, j) => h / N / (2 * Math.PI * (Math.cos(edges[j]) - Math.cos(edges[j + 1]))) / Math.cos((edges[j] + edges[j + 1]) / 2));
  };
  for (const L of [0.5, 1, 2, 4]) {
    const mc = count(0.06, 0.6, L);
    mc.forEach((v, j) => {
      const th = (edges[j] + edges[j + 1]) / 2, model = forwardOrdersJS(Math.cos(th), L, 0.06, 0.6) / Math.cos(th);
      assert.ok(Math.abs(model / v - 1) < 0.15, `${L} m at ${(th * 180 / Math.PI).toFixed(1)} deg: orders ${model.toExponential(2)}, counted ${v.toExponential(2)}`);
    });
  }
});

// waterLight's bodyView (opt-in): the water's own light leaves through the surface once, at the view's slant: the body
// seen at a cosine c is (1 - F(c)) / (1 - F(1)) of what it is seen straight down; without it, the same at every slant
gpuTest("the water's own light leaves at the view's slant by Fresnel's transmission (bodyView), once", async () => {
  const { waterLight } = await import('../../src/nodes/sea.js');
  const medium = createMedium({ type: 'ocean' }), cs = [1, 0.5, 0.2, 0.05], n = cs.length, out = instancedArray(n * 2, 'vec4');
  const inp = instancedArray(Float32Array.from(cs.flatMap(c => [Math.sqrt(1 - c * c), c, 0, 0])), 'vec4');
  gpu.renderer.compute(Fn(() => {
    const v = inp.element(instanceIndex).xyz, args = { normal: vec3(0, 1, 0), view: v, sunDir: vec3(0, 1, 0), sunColor: vec3(1), sky: () => vec3(0), medium, ambient: vec3(1) };
    out.element(instanceIndex.mul(2)).assign(vec4(waterLight({ ...args, bodyView: true }).body, 0));
    out.element(instanceIndex.mul(2).add(1)).assign(vec4(waterLight(args).body, 0));
  })().compute(n));
  const a = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value));
  const at = (i, k) => a[(i * 2 + k) * 4 + 1];
  cs.forEach((c, i) => {
    const want = (1 - fresnelJS(c)) / (1 - fresnelJS(1));
    assert.ok(Math.abs(at(i, 0) / at(0, 0) - want) < 0.01, `cos ${c}: ${(at(i, 0) / at(0, 0)).toFixed(4)} of straight down, Fresnel gives ${want.toFixed(4)}`);
    assert.ok(Math.abs(at(i, 1) / at(0, 1) - 1) < 1e-4, `without it the same at cos ${c}`);
  });
});

// visibleWeight (Smith's masking of drawn facets finer than the shape, Heitz 2014 eqs. 16 and 43): the visible normals are
// a distribution, so a facet's weight averages to 1 over the slopes it is drawn from (Gaussian, along and across the
// wind), at any view, grazing ones too; 0 for a facet turned from the eye; 1 for the level facet seen from overhead
test("Smith's visible-normal weight of a drawn facet averages to 1 over its slopes, at a grazing look too", () => {
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  for (const variance of [[0.01, 0.01], [0.02, 0.006]]) for (const a of [80, 87, 89]) for (const az of [0, 60]) {
    const th = a * deg, ph = az * deg, view = [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)];
    let s = 0; const N = 200000;
    for (let i = 0; i < N; i++) s += visibleWeightJS({ normal: [-gauss() * Math.sqrt(variance[0]), 1, -gauss() * Math.sqrt(variance[1])], view, variance });
    assert.ok(Math.abs(s / N - 1) < 0.01, `${variance} at ${a} deg, azimuth ${az}: mean ${(s / N).toFixed(4)}`);
  }
  assert.equal(visibleWeightJS({ normal: [0, 1, 0], view: [0, 1, 0], variance: [0.01, 0.01] }), 1, 'overhead, level');
  const th = 87 * deg;
  assert.equal(visibleWeightJS({ normal: [-0.5, 1, 0], view: [Math.sin(th), Math.cos(th), 0], variance: [0.01, 0.01] }), 0, 'turned from the eye (the eye toward +x)');
  assert.ok(visibleWeightJS({ normal: [0.1, 1, 0], view: [Math.sin(th), Math.cos(th), 0], variance: [0.01, 0.01] }) > 1.5, 'facing it at a grazing look: weighted up');
});

gpuTest("visibleWeight (TSL) matches its plain twin over a level surface", async () => {
  const { visibleWeight } = await import('../../src/nodes/sea.js');
  const cases = [[[0, 1, 0], 0], [[-0.1, 1, 0.05], 87], [[0.08, 1, -0.02], 85], [[-0.2, 1, 0.1], 89], [[0.05, 1, 0], 60]];
  const n = cases.length, out = instancedArray(n, 'vec4');
  const inp = instancedArray(Float32Array.from(cases.flatMap(([m, a]) => [...m, 0, Math.sin(a * deg), Math.cos(a * deg), 0, 0])), 'vec4');
  gpu.renderer.compute(Fn(() => {
    const m = inp.element(instanceIndex.mul(2)).xyz, v = inp.element(instanceIndex.mul(2).add(1)).xyz;
    out.element(instanceIndex).assign(vec4(visibleWeight({ normal: m, geometric: vec3(0, 1, 0), view: v, variance: vec3(0.02, 0.006, 0).xy, wind: vec3(1, 0, 0).xy }), 0, 0, 0));
  })().compute(n));
  const a = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value));
  cases.forEach(([m, ang], i) => {
    const want = visibleWeightJS({ normal: m, view: [Math.sin(ang * deg), Math.cos(ang * deg), 0], variance: [0.02, 0.006], wind: [1, 0] });
    assert.ok(Math.abs(a[i * 4] - want) < 2e-3 * Math.max(1, want), `case ${i}: TSL ${a[i * 4].toFixed(4)}, plain ${want.toFixed(4)}`);
  });
});

gpuTest('the wind ripples on a steep face stay put when its normal wavers, far from the origin, slope the right way up, and keep their strength where patterns blend', async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl'), { chopOnFace } = await import('../../src/nodes/sea.js'), { renderer } = gpu;
  // (a chop of one band: 24 waves in all directions, 3 to 6 to a tile of 16 m, their slopes in its texture)
  const S = 256, LEN = 16, waves = []; for (let kx = -6; kx <= 6; kx++) for (let kz = 0; kz <= 6; kz++) { const k = Math.hypot(kx, kz); if (k >= 3 && k <= 6 && waves.length < 24 && (kx * 7 + kz * 3) % 2 === 0) waves.push([kx, kz, 0.03 / k, (kx * 1.7 + kz * 2.9 + 40) % (2 * Math.PI)]); }
  const slopeAt = (u, v) => { let a = 0, c = 0; for (const [kx, kz, h, ph] of waves) { const s = h * Math.cos(2 * Math.PI * (kx * u + kz * v) / LEN + ph); a += kx * s; c += kz * s; } return [a, c]; };
  const data = new Uint16Array(S * S * 4); let sum = 0;
  for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) { const [a, c] = slopeAt((i + 0.5) / S * LEN, (j + 0.5) / S * LEN); data[(j * S + i) * 4] = THREE.DataUtils.toHalfFloat(a); data[(j * S + i) * 4 + 1] = THREE.DataUtils.toHalfFloat(c); sum += a * a + c * c; }
  const A = Math.sqrt(sum / S / S), tex = new THREE.DataTexture(data, S, S, THREE.RGBAFormat, THREE.HalfFloatType); tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.minFilter = tex.magFilter = THREE.LinearFilter; tex.needsUpdate = true;
  const chop = { __slopeVariance: [{ up: A * A / 2, cross: A * A / 2 }], bands: [{ from: 1, to: 2 }], textures: [{ slope: tex }], tsl: { uvOf: xz => TSL.vec2(xz).div(LEN) } };
  // (4096 places about a point 300 m from the origin, on the plane of `plane`, 40 m each way)
  const n = 4096, out = instancedArray(n, 'vec4'), at = instancedArray(n, 'vec4'), unit = v => { const l = Math.hypot(...v); return v.map(x => x / l); };
  const run = async (normal, plane = normal) => {
    const p = unit(plane), a = unit(Math.abs(p[1]) > 0.9 ? [1, -p[0] / p[1], 0] : [p[2], 0, -p[0]]), c = [p[1] * a[2] - p[2] * a[1], p[2] * a[0] - p[0] * a[2], p[0] * a[1] - p[1] * a[0]];
    await renderer.computeAsync(Fn(() => {
      const i = float(instanceIndex), u = i.mul(0.754877666).fract().sub(0.5).mul(40), v = i.mul(0.569840291).fract().sub(0.5).mul(40), P = vec3(300, 4, 300).add(vec3(...a).mul(u)).add(vec3(...c).mul(v)), r = chopOnFace(chop, { normal: vec3(...unit(normal)), place: P, level: P.xz, footprint: float(0.001) });
      out.element(instanceIndex).assign(vec4(r.slope, 0)); at.element(instanceIndex).assign(vec4(P, 0));
    })().compute(n));
    return [new Float32Array(await renderer.getArrayBufferAsync(out.value)), new Float32Array(await renderer.getArrayBufferAsync(at.value))];
  };
  const rms = (a, b) => { let s = 0; for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) s += (a[i * 4 + c] - (b ? b[i * 4 + c] : 0)) ** 2; return Math.sqrt(s / n); };
  const d = Math.PI / 180, [still, P] = await run([0, 0, 1]), size = rms(still);
  assert.ok(Math.abs(size / A - 1) < 0.05, `the face's ripples: slope ${size.toFixed(4)}, the pattern's ${A.toFixed(4)}`);
  // (waves of 2.7 m and more: a pattern that slid by 3 cm would differ by 7 % at the most; read at the distance along a direction turned
  // with the normal it slid 5 m here for a degree)
  for (const [name, v] of [['about the vertical', [Math.sin(d), 0, Math.cos(d)]], ['up and down', [0, Math.sin(d), Math.cos(d)]]]) { const e = rms((await run(v, [0, 0, 1]))[0], still) / size; assert.ok(e < 0.05, `the normal turned one degree ${name}: the ripples change by ${(100 * e).toFixed(1)} % of their size`); }
  let e2 = 0; for (let i = 0; i < n; i++) { const [sx, sy] = slopeAt(P[i * 4], P[i * 4 + 1]); e2 += (still[i * 4] - sx) ** 2 + (still[i * 4 + 1] - sy) ** 2; }
  assert.ok(Math.sqrt(e2 / n) < 0.05 * A, `the slopes along the face and up it are the pattern's own (off by ${(100 * Math.sqrt(e2 / n) / A).toFixed(1)} %)`);
  // (between the two steep patterns, and between them and the level one: the same strength within a fifth)
  for (const v of [[1, 0, 1], [0.35, 0.62, 0.7], [0, 0.62, 0.78]]) { const r = rms((await run(v))[0]) / size; assert.ok(r > 0.8 && r < 1.2, `a face looking along ${v}: ripples ${r.toFixed(2)} times the pattern's`); }
});

gpuTest("seaFromBelow: spread shares window and mirror as the mean over the slopes not drawn does, and leaves a still surface as it was", async () => {
  // (a white sky over water that sends nothing back: the light seen is the window's share. Against a sum over 200,000 facets of a Gaussian of slopes, each by the size it is seen at)
  const n = 40, medium = createMedium({ type: 'ocean' }), out = instancedArray(n, 'vec4'), v = [0.0001, 0.02], at = i => 0.35 + 0.6 * i / (n - 1);
  gpu.renderer.compute(Fn(() => {
    const c = float(instanceIndex).div(n - 1).mul(0.6).add(0.35), view = vec3(c.mul(c).oneMinus().sqrt(), c.negate(), 0), o = { normal: vec3(0, 1, 0), view, sunDir: vec3(0, 1, 0), sunColor: vec3(0), ambient: vec3(0), sky: () => vec3(1), medium };
    out.element(instanceIndex).assign(vec4(seaFromBelow({ ...o, variance: vec2(1e-7) }).x, seaFromBelow({ ...o, spread: true, variance: vec2(1e-7) }).x, seaFromBelow({ ...o, spread: true, variance: vec2(v[1] / 2) }).x, seaFromBelow({ ...o, variance: vec2(v[1] / 2) }).x));
  })().compute(n));
  const o = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value)); let worst = 0, step = 0, was = 0;
  for (let i = 0; i < n; i++) {
    const c = at(i), s = Math.sqrt(1 - c * c); let sum = 0, all = 0;
    // (i = (-s, c, 0) up along the look; a facet's normal (-a, 1, -b) over its length)
    for (let j = 0; j < 400; j++) for (let k = 0; k < 40; k++) { const q = (x, m) => { const z = -3.5 + 7 * (x + 0.5) / m; return [z, Math.exp(-z * z / 2)]; }, [za, wa] = q(j, 400), [zb, wb] = q(k, 40), sd = Math.sqrt(v[1] / 2), a = za * sd, b = zb * sd, L = Math.hypot(a, 1, b), ci = (s * a + c) / L; if (ci <= 0) continue; const w = wa * wb * ci; all += w; sum += w * (1 - fresnelJS(ci, 1 / 1.34)); }
    worst = Math.max(worst, Math.abs(o[4 * i + 2] - sum / all)); if (i) { step = Math.max(step, Math.abs(o[4 * i + 2] - o[4 * i - 2])); was = Math.max(was, Math.abs(o[4 * i + 3] - o[4 * i - 1])); }
    assert.ok(Math.abs(o[4 * i] - o[4 * i + 1]) < 0.03, `still, cos ${c.toFixed(3)}: ${o[4 * i]} and ${o[4 * i + 1]}`);
  }
  assert.ok(worst < 0.04, `largest difference from the sum ${worst.toFixed(3)}`); assert.ok(step < 0.12 && was > 0.3, `the window's edge: a step of ${was.toFixed(2)} was, ${step.toFixed(2)} is`);
});

// skyShare (what a wave standing behind the water hides of the sky it mirrors): the closed form against a count over the slopes, each facet by its area turned to the eye and by Fresnel's share of what
// it mirrors, its ray followed; one that starts below the level is thrown up off the water before it, by Fresnel's share again. At a low look the facets one sees lean toward the eye, so the mirrored
// rays go up by degrees more than the drawn facet's own; those that lean most mirror least
test("the sky mirrored past a wave's skyline: the closed form holds to a count over the slopes, each with its area turned to the eye and what it mirrors", () => {
  const count = (s, look, tilt) => { const v = [Math.cos(look), Math.sin(look), 0], n = [Math.sin(tilt), Math.cos(tilt), 0], e = [Math.cos(tilt), -Math.sin(tilt), 0], rays = []; let area = 0, light = 0;
    for (let a = -100; a <= 100; a++) for (let b = -20; b <= 20; b++) { const x = a / 20 * s, z = b / 4 * s, l = Math.sqrt(1 + x * x + z * z), m = [(n[0] + e[0] * x) / l, (n[1] + e[1] * x) / l, z / l], c = m[0] * v[0] + m[1] * v[1]; if (c <= 0) continue; const q = c * l * Math.exp(-(a * a / 400 + b * b / 16) / 2); area += q; light += q * fresnelJS(c);
      let up = Math.asin(Math.max(-1, Math.min(1, 2 * c * m[1] - v[1]))), w = c * l * fresnelJS(c) * Math.exp(-(a * a / 400 + b * b / 16) / 2); if (up < 0) { up = -up; w *= fresnelJS(Math.sin(up)); } rays.push([up, w]); }
    const all = rays.reduce((q, r) => q + r[1], 0), mean = rays.reduce((q, r) => q + r[0] * r[1], 0) / all; return line => { let w = 0, h = 0; for (const [up, g] of rays) if (up > line) { w += g; h += g * up; } return { share: w / all, raise: w ? h / w - mean : 0, mirrored: light / area }; }; };
  let worst = 0, high = 0, bare = 0, plain = 0, off = 0, alone = 0; const say = [];
  for (const s of [0.05, 0.08, 0.12]) for (const look of [2, 4, 8, 15, 30]) for (const tilt of [-3, 0, 6]) {
    if (look + tilt < 1) continue; const of = count(s, look * deg, tilt * deg), up = (look + 2 * tilt) * deg, cos = Math.sin((look + tilt) * deg);
    for (const line of [0, 2, 5, 10, 20, 35]) { const want = of(line * deg), got = skyShareJS({ up, skyline: line * deg, cos, variance: s * s }); worst = Math.max(worst, Math.abs(got.share - want.share)); if (want.share > 0.05) high = Math.max(high, Math.abs(got.raise - want.raise) / deg);
      off = Math.max(off, Math.abs(got.mirrored - want.mirrored)); alone = Math.max(alone, fresnelJS(cos) - want.mirrored);
      bare = Math.max(bare, Math.abs((1 - erf((line * deg - up) / (2 * s) / Math.SQRT2)) / 2 - want.share)); plain = Math.max(plain, want.raise / deg); say.push([s, look, tilt, line, want.share, got.share, want.raise / deg, got.raise / deg]); }   // (bare: the spread alone, about the drawn facet's own ray)
  }
  if (process.env.SAY) { console.log({ worst, high, bare, plain, off, alone }); for (const r of say.filter(r => Math.abs(r[4] - r[5]) > 0.015 || (r[4] > 0.05 && Math.abs(r[6] - r[7]) > 0.4)).slice(0, 30)) console.log(r.map(v => +v.toFixed(3)).join(' ')); }
  assert.ok(worst < 0.03, `${worst.toFixed(3)} off the count`); assert.ok(bare > 0.3, `without the lean ${bare.toFixed(3)} off: the count would not tell`); assert.ok(high < 1 && plain > 10, `the sky past the line ${high.toFixed(1)} degrees off its height by the count (it stands up to ${plain.toFixed(0)} higher)`);
  assert.ok(off < 0.01 && alone > 0.3, `what the slopes seen mirror together ${off.toFixed(4)} off the count, by the drawn facet alone ${alone.toFixed(2)} too much`);
  const none = skyShareJS({ up: 0.03, skyline: 0, cos: 0.03, variance: 0.0064 }); assert.ok(Math.abs(none.share - 1) < 1e-6 && none.raise < 1e-6, 'nothing behind: all of the sky, as it stands'); assert.ok(skyShareJS({ up: 0.1, skyline: 1.2, cos: 0.1, variance: 0.0064 }).share < 1e-4, 'under a wall nothing of the sky'); assert.ok(skyShareJS({ up: 1.2, skyline: 0.1, cos: 0.6, variance: 0.0064 }).share > 0.9999, 'far over it all');
});

gpuTest('skyShare (TSL) matches its plain twin', async () => {
  const { skyShare } = await import('../../src/nodes/sea.js'), cases = [[0, 4, 0, 0], [0, 4, 0, 2], [0, 4, 0, 10], [0.05, 4, 0, 25], [-0.04, 8, 0.05, 12], [0, 20, 0, 30], [0.2, 10, 0, 40], [1.2, 5, 0, 60]], v2 = [0.0082, 0.0046];
  const n = cases.length, out = instancedArray(n, 'vec4'), inp = instancedArray(Float32Array.from(cases.flatMap(([x, a, z, l]) => [x, 1, z, l * deg, Math.cos(a * deg), Math.sin(a * deg), 0, 0])), 'vec4');   // (the eye toward +x: a facet whose normal leans to +x is turned to it)
  gpu.renderer.compute(Fn(() => { const m = inp.element(instanceIndex.mul(2)), v = inp.element(instanceIndex.mul(2).add(1)).xyz; const q = skyShare({ normal: m.xyz, view: v, variance: vec2(...v2), skyline: m.w }); out.element(instanceIndex).assign(vec4(q.share, q.raise, q.mirrored, 0)); })().compute(n));
  const a = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value));
  cases.forEach(([x, look, z, line], i) => {
    const l = Math.hypot(x, 1, z), m = [x / l, 1 / l, z / l], v = [Math.cos(look * deg), Math.sin(look * deg), 0], c = m[0] * v[0] + m[1] * v[1], rise = Math.asin(2 * c * m[1] - v[1]);
    const want = skyShareJS({ up: rise, skyline: line * deg, cos: c, variance: (v2[0] + v2[1]) / 2 });
    assert.ok(Math.abs(a[i * 4] - want.share) < 2e-3 && Math.abs(a[i * 4 + 1] - want.raise) < 2e-3 && Math.abs(a[i * 4 + 2] - want.mirrored) < 2e-3, `${x} ${look} ${line}: ${[0, 1, 2].map(k => a[i * 4 + k].toFixed(4))}, plain ${[want.share, want.raise, want.mirrored].map(v => v.toFixed(4))}`);
  });
});

// a made world for the light a ruffled sea mirrors: a sky bright low down, dark overhead, a glow about a sun 7.5 degrees up; under the level the sea, which mirrors it once more
const worldSun = [Math.cos(0.131), Math.sin(0.131), 0], again = y => fresnelJS(Math.max(-y, 0.02));
const world = r => { const e = Math.asin(Math.min(1, Math.abs(r[1]))), g = Math.acos(Math.min(1, Math.max(-1, r[0] * worldSun[0] + Math.abs(r[1]) * worldSun[1]))); return (0.12 + 0.5 * Math.exp(-e / 0.22) + 6 * Math.exp(-g / 0.12)) * (r[1] < 0 ? again(r[1]) : 1); };
// counted: every slope (across too) by its area turned to the eye, its own Fresnel's share and its own ray; `line`: something of the light `wave` stands behind as high as that (rad), as a ray sees it, and mirrored in the water between
const countLobe = (look, az, su, sc, line = 0, wave = 0) => {
  const v = [-Math.cos(az) * Math.cos(look), Math.sin(look), -Math.sin(az) * Math.cos(look)], ca = Math.cos(az), sa = Math.sin(az), M = 140; let W = 0, F = 0, L = 0, open = 0;
  for (let i = 0; i < M; i++) for (let j = 0; j < M; j++) {
    const zx = -4.5 + 9 * (i + 0.5) / M, zy = -4.5 + 9 * (j + 0.5) / M, x = zx * su, y = zy * sc, l = Math.hypot(x, 1, y), m = [-(x * ca - y * sa) / l, 1 / l, -(x * sa + y * ca) / l], c = v[0] * m[0] + v[1] * m[1] + v[2] * m[2]; if (c <= 0) continue;
    const w = Math.exp(-(zx * zx + zy * zy) / 2) * c * l, f = fresnelJS(c), r = v.map((q, k) => 2 * c * m[k] - q), over = Math.abs(Math.asin(Math.max(-1, Math.min(1, r[1])))) >= line; W += w; F += w * f; if (over) open += w * f; L += w * f * (over ? world(r) : wave * (r[1] < 0 ? again(r[1]) : 1));
  }
  return { F: F / W, L: L / W, open: open / F };
};
// a read of that world blurred as a map filtered for a GGX lobe of the roughness is, `up` over the level, `az` from the sun
const readBlurred = (az, up, rough) => {
  const R = [Math.cos(az) * Math.cos(up), Math.sin(up), Math.sin(az) * Math.cos(up)], al = rough * rough, h0 = Math.hypot(R[0], R[2]) || 1, U = [-R[2] / h0, 0, R[0] / h0], V = [R[1] * U[2] - R[2] * U[1], R[2] * U[0] - R[0] * U[2], R[0] * U[1] - R[1] * U[0]], N = 1500; let s = 0, w = 0;
  for (let n = 0; n < N; n++) { const x = (n + 0.5) / N, ph = 2.399963229728653 * n, ct = Math.sqrt((1 - x) / (1 + (al * al - 1) * x)), st = Math.sqrt(1 - ct * ct), c = 2 * ct * ct - 1; if (c <= 0) continue; w += c; s += c * world([0, 1, 2].map(i => 2 * ct * (R[i] * ct + st * (U[i] * Math.cos(ph) + V[i] * Math.sin(ph))) - R[i])); }
  return s / w;
};

test('the slopes one sees: three nodes keep the mean, the spread and the lean of (a + x) N(x) past -a, to the fifth moment', () => {
  for (const a of [0.01, 0.3, 1, 2, 3.5, 6, 20]) {
    let W = 0; const M = [0, 0, 0, 0, 0, 0], lo = Math.max(-a, -8); for (let i = 0; i < 20000; i++) { const x = lo + (8 - lo) * (i + 0.5) / 20000, w = (a + x) * Math.exp(-x * x / 2); W += w; for (let k = 1; k < 6; k++) M[k] += w * x ** k; }
    const m = M[1] / W, sd = Math.sqrt(M[2] / W - m * m), { z, share } = lobeNodesJS(a); assert.ok(Math.abs(share[0] + share[1] + share[2] - 1) < 1e-9, 'the shares make a whole');
    for (let k = 1; k < 6; k++) { const got = z.reduce((s, zi, i) => s + share[i] * (m + sd * zi) ** k, 0), want = M[k] / W; assert.ok(Math.abs(got - want) < 0.005 * Math.max(1, Math.abs(want)), `moment ${k} at a = ${a}: ${got} for ${want}`); }
  }
});

test('two reads for the three facets: the first four moments of their light, and all of it', () => {
  for (const cos of [0.01, 0.05, 0.2, 0.5, 0.9]) for (const [along, across] of [[0.022, 0.016], [0.0064, 0.0064], [0.001, 0.004]]) {
    const f = seenFacetsJS({ cos, along, across }), r = seenReadsJS(f), sum = (L, w) => [0, 1, 2, 3].map(k => L.reduce((a, q) => a + w(q) * Math.tan(q.turn / 2) ** k, 0)), a = sum(f, q => q.share * q.F), b = sum(r, q => q.F);
    a.forEach((x, k) => assert.ok(Math.abs(x - b[k]) < 1e-6 + 1e-3 * Math.abs(x) * (k > 1 && along < across), `moment ${k} at cos ${cos}: ${b[k]} for ${x}`)); assert.ok(r[0].turn <= r[1].turn && r.every(q => q.F > 0), 'the low one first, both with light');
  }
});

test('the light a ruffled sea mirrors: two reads against a count over its slopes, looks of 1 to 45 degrees', () => {
  const cm = coxMunk(7); let one = 0, two = 0, n = 0;
  for (const [su, sc] of [[Math.sqrt(cm.up), Math.sqrt(cm.cross)], [0.08, 0.08], [0.03, 0.03]]) for (const aside of [0, 20, 60, 180]) for (const at of [1, 2, 4, 8, 15, 30, 45]) {
    const look = at * deg, az = aside * deg, C = countLobe(look, az, su, sc); let F = 0, L = 0; for (const f of seenReadsJS(seenFacetsJS({ cos: Math.sin(look), along: su * su, across: sc * sc }))) { F += f.F; L += f.F * readBlurred(az, look + f.turn, f.rough); }
    const flat = fresnelJS(Math.sin(look)) * readBlurred(az, look, (su * su + sc * sc) ** 0.25); one += (flat / C.L - 1) ** 2; two += (L / C.L - 1) ** 2; n++;
    assert.ok(Math.abs(F - C.F) < 0.01, `the share mirrored at ${at} degrees: ${F} for ${C.F}`); assert.ok(L / C.L > 0.75 && L / C.L < 1.25, `the light at ${at} degrees, ${aside} from the sun: ${(L / C.L).toFixed(2)} of the count's`);
  }
  assert.ok(Math.sqrt(two / n) < 0.1, `within a tenth of the count (rms): ${Math.sqrt(two / n).toFixed(3)}`); assert.ok(Math.sqrt(one / n) > 0.3, 'which the drawn facet alone, blurred alike all round, is not');
});

test('a wave behind that sea: each read shares itself between the wave and the sky over it', () => {
  const cm = coxMunk(7), su = Math.sqrt(cm.up), sc = Math.sqrt(cm.cross), wave = 0.05; let e = 0, l = 0, n = 0;
  for (const aside of [40, 90, 180]) for (const at of [2, 5, 10, 20, 30]) for (const line of [0, 5, 12, 25, 45]) {
    const look = at * deg, az = aside * deg, C = countLobe(look, az, su, sc, line * deg, wave), O = countLobe(look, az, su, sc), f = seenReadsJS(seenFacetsJS({ cos: Math.sin(look), along: su * su, across: sc * sc })), rays = f.map(q => look + q.turn), P = partsJS(rays, f.map(q => q.F)); let L = 0, F = 0, open = 0;
    f.forEach((q, i) => { const o = overLineJS({ rise: P.rise[i], spread: P.spread, ray: rays[i], line: line * deg }); F += q.F; open += q.F * o.share; L += q.F * (o.share * o.gain * readBlurred(az, o.read, q.rough) + (1 - o.share) * wave); if (line === 0) assert.ok(Math.abs(o.share - 1) < 1e-6 && Math.abs(o.read - rays[i]) < 1e-6 && Math.abs(o.gain - 1) < 1e-6, 'nothing behind: the open sea'); });
    e += (open / F - C.open) ** 2; l += ((L - C.L) / O.L) ** 2; n++;
  }
  assert.ok(Math.sqrt(e / n) < 0.05, `the share over the line within .05 (rms): ${Math.sqrt(e / n).toFixed(3)}`); assert.ok(Math.sqrt(l / n) < 0.06, `the light within 6 % of the open sea's (rms): ${Math.sqrt(l / n).toFixed(3)}`);
  // (a ray that crosses the level before a wave: no step)
  const at = rise => { const o = overLineJS({ rise, spread: 0.12, line: 0.3 }); return o.share * o.gain * (o.read < 0 ? again(Math.sin(o.read)) : 1); }; assert.ok(Math.abs(at(1e-4) / at(-1e-4) - 1) < 0.01, 'no step where a ray crosses the level');
});

gpuTest('on the card the lobe is the one in numbers: its reads, its share over a line, the light through skyReflection', async () => {
  const { seenReads, skyReflection } = await import('../../src/nodes/sea.js'), v2 = [0.022, 0.016], cases = []; for (const tilt of [-6, 0, 12, 35]) for (const look of [1, 4, 12, 40]) for (const line of [0, 8, 25]) for (const turn of [0, 70]) cases.push([tilt, look, line, turn]);
  const n = cases.length, inp = instancedArray(new Float32Array(cases.flatMap(([tilt, look, line, turn]) => { const a = turn * deg, t = tilt * deg, k = look * deg; return [-Math.sin(t) * Math.cos(a), Math.cos(t), -Math.sin(t) * Math.sin(a), line * deg, -Math.cos(k) * Math.cos(a), Math.sin(k), -Math.cos(k) * Math.sin(a), 0]; })), 'vec4'), out = instancedArray(n * 3, 'vec4');
  // (a sky by its height alone, no map: a ray that goes down is turned up and mirrored once more)
  const skyOf = h => 0.2 + Math.exp(-3 * h), sky = d => vec3(d.y.mul(-3).exp().add(0.2));
  gpu.renderer.compute(Fn(() => {
    const m = inp.element(instanceIndex.mul(2)), v = inp.element(instanceIndex.mul(2).add(1)).xyz, f = seenReads({ normal: m.xyz, view: v, variance: vec2(...v2) }), q = skyReflection({ normal: m.xyz, view: v, sky, variance: vec2(...v2), lobe: true, past: { line: m.w, weight: float(1), light: vec3(0.05) } });
    out.element(instanceIndex.mul(3)).assign(vec4(f[0].F, f[1].F, f[0].rough, 0)); out.element(instanceIndex.mul(3).add(1)).assign(vec4(f[0].ray.y, f[1].ray.y, 0, 0)); out.element(instanceIndex.mul(3).add(2)).assign(vec4(q.fresnel, q.before.x, q.color.x, 0));
  })().compute(n));
  const got = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value));
  cases.forEach(([tilt, look, line, turn], i) => {
    const c = Math.sin((look + tilt) * deg); if (c < 0.03) return; const k = Math.cos(turn * deg) ** 2, along = v2[1] + (v2[0] - v2[1]) * k, across = v2[0] + (v2[1] - v2[0]) * k, f = seenReadsJS(seenFacetsJS({ cos: c, along, across })), rises = f.map(q => (look + 2 * tilt) * deg + q.turn).map(r => (r > Math.PI / 2 ? Math.PI - r : r)), P = partsJS(rises, f.map(q => q.F)), g = [...got.slice(i * 12, i * 12 + 12)], say = `tilt ${tilt}, look ${look}, line ${line}, turned ${turn}`; let F = 0, before = 0;
    f.forEach((q, j) => { const w = q.F, o = overLineJS({ rise: P.rise[j], spread: P.spread, ray: rises[j], line: line * deg }); F += w; before += w * (o.share * o.gain * skyOf(Math.max(Math.abs(Math.sin(o.read)), 0.002)) * (o.read < 0 ? again(Math.sin(o.read)) : 1) + (1 - o.share) * 0.05); assert.ok(Math.abs(g[j] - w) < 2e-3, `${say}: read ${j} mirrors ${g[j]} for ${w}`); assert.ok(Math.abs(g[4 + j] - Math.sin(rises[j])) < 4e-3, `${say}: its ray ${g[4 + j]} for ${Math.sin(rises[j])}`); });
    assert.ok(Math.abs(g[2] - f[0].rough) < 3e-3, `${say}: its blur`); assert.ok(Math.abs(g[8] - F) < 3e-3, `${say}: the mean share`); assert.ok(Math.abs(g[9] - before) < 0.01, `${say}: before the line ${g[9]} for ${before}`);
  });
});

gpuTest('the lobe as a share asked for at every picture: at 1 the lobe and at 0 the drawn facet, each to the last bit, with nothing standing behind the facet; between them the two in that share', async () => {
  const { skyReflection } = await import('../../src/nodes/sea.js'), variance = vec2(0.022, 0.016), looks = [1, 4, 12, 40], n = looks.length, W = uniform(1), sky = d => vec3(d.y.mul(-3).exp().add(0.2), d.y, 0.5), inp = instancedArray(new Float32Array(looks.flatMap(k => [-Math.cos(k * deg), Math.sin(k * deg), 0, 8 * deg])), 'vec4'), out = instancedArray(n * 3, 'vec4');
  const run = async lobe => { gpu.renderer.compute(Fn(() => { const v = inp.element(instanceIndex), q = skyReflection({ normal: vec3(0, 1, 0), view: v.xyz, sky, variance, lobe, ...(lobe ? { past: { line: v.w, weight: float(1), light: vec3(0.05) } } : {}) }); out.element(instanceIndex.mul(3)).assign(vec4(q.color, q.fresnel)); out.element(instanceIndex.mul(3).add(1)).assign(vec4(q.before ?? q.color, 1)); })().compute(n)); return [...new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value))]; };
  const seen = await run(true), facet = await run(false), at = async w => { W.value = w; return run(W); }, one = await at(1), none = await at(0), third = await at(0.25);
  assert.deepEqual(one, seen); assert.deepEqual(none, facet); assert.ok(seen.some((x, i) => Math.abs(x - facet[i]) > 0.1), 'the two are not the same'); third.forEach((x, i) => assert.ok(Math.abs(x - (0.25 * seen[i] + 0.75 * facet[i])) < 1e-5, `number ${i}: ${x}`));
});

test("slopeAccount after a new wind counts the new wind's drawn slopes, not those of the wind before", () => {
  // (setWind puts new modes in the chop's place)
  const o = { fetch: 30000, cutoff: 60, cascades: 3, size: 128, slopes: 'measured-tail' }, chop = { modes: windModes({ ...o, wind: 15 }) }, calm = windModes({ ...o, wind: 4 });
  const strong = slopeAccount({}, chop); chop.modes = calm;
  assert.deepEqual(slopeAccount({}, chop), slopeAccount({}, { modes: calm }));
  chop.modes = windModes({ ...o, wind: 15 }); assert.deepEqual(slopeAccount({}, chop), strong);
});

gpuTest('glitterSparkle: as many pixels without a glint as a Poisson count over the pixel on the surface leaves, looked at straight down and at 9 degrees', async () => {
  // pixels w across the look; their length on the surface w / cos, their area w^2 / cos, chosen a power of two across so one grid is read
  const n = 40000, density = 2500, SUN = Math.PI * 0.0047 ** 2;
  for (const cos of [1, 0.15]) {
    const side = 2 ** -5, w = side * Math.sqrt(cos), lam = 0.5, p = lam / (density * side * side * SUN), out = instancedArray(n, 'float');
    gpu.renderer.compute(Fn(() => {
      const i = instanceIndex.toInt(), glitter = float(1).toVar(); glitter.slopeDensity = float(p);
      out.element(i).assign(glitterSparkle({ glitter, position: vec2(float(i.mod(200)).add(0.5), float(i.div(200)).add(0.5)).mul(side), footprint: float(w / cos), view: vec3(Math.sqrt(1 - cos * cos), cos, 0), normal: vec3(0, 1, 0), time: float(3.21), density }));
    })().compute(n));
    const r = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value)), none = r.filter(v => v === 0).length / n, mean = r.reduce((a, b) => a + b, 0) / n;
    assert.ok(Math.abs(none - Math.exp(-lam)) < 0.02, `cos ${cos}: ${(100 * none).toFixed(1)} % without a glint, Poisson ${(100 * Math.exp(-lam)).toFixed(1)} %`);
    assert.ok(Math.abs(mean - 1) < 0.05, `cos ${cos}: the mean light ${mean}`);
  }
});

gpuTest('glitterSparkle: the mean count of glints is the expected one, down to one in 2,000 pixels, each cell drawn apart from its neighbours and from its next moment', async () => {
  const W = 2000, n = W * W, density = 2500, SUN = Math.PI * 0.0047 ** 2, side = 2 ** -5, lamU = uniform(0.1), timeU = uniform(3.21), out = instancedArray(n, 'float');
  const pass = Fn(() => {
    const i = instanceIndex.toInt(), glitter = float(1).toVar(); glitter.slopeDensity = lamU.div(density * side * side * SUN);
    out.element(i).assign(glitterSparkle({ glitter, position: vec2(float(i.mod(W)).sub(W / 2).add(0.5), float(i.div(W)).sub(W / 2).add(0.5)).mul(side), footprint: float(side), view: vec3(0, 1, 0), normal: vec3(0, 1, 0), time: timeU, density }));
  })().compute(n);
  const at = async (lam, time = 3.21) => { lamU.value = lam; timeU.value = time; gpu.renderer.compute(pass); return new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value)).slice(); };
  for (const lam of [0.0005, 0.002, 0.01, 0.1]) {
    const mean = (await at(lam)).reduce((a, b) => a + b, 0) / n, four = 4 / Math.sqrt(lam * n);
    if (process.env.SAY) console.log(`expected ${lam}: ${mean.toFixed(3)} of it drawn, four standard errors ${four.toFixed(3)}`);
    assert.ok(Math.abs(mean - 1) < four, `${lam} a pixel: ${mean} of it drawn, within ${four} wanted`);
  }
  const now = await at(0.1), next = await at(0.1, 3.25), p2 = (1 - Math.exp(-0.1)) ** 2, both = (a, b, d) => { let c = 0; for (let i = 0; i + d < n; i++) if (a[i] > 0 && b[i + d] > 0) c++; return c / (n - d); };
  for (const [name, q] of [['beside', both(now, now, 1)], ['over', both(now, now, W)], ['a moment on', both(now, next, 0)]]) assert.ok(Math.abs(q / p2 - 1) < 4 / Math.sqrt(p2 * n), `${name}: ${q / p2} of the pairs there are by chance`);
});
