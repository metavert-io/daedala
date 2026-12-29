// Glass, traced: each check has an answer known beforehand.
// - turned: a ball's and a shell's field against the exact distance, normal and depth in the wall; volume; a smooth axis; how much
//   of the view a ball fills.
// - glassoptics: a glass gives out no more than a black body, a layer that takes in everything gives out exactly that, a clear
//   layer goes on letting everything through; Beer's law stacks; Planck's brightness at the freezing point of gold.
// - the tracer: clear glass in even light cannot be seen; it never adds light.
// - caustics: far from the glass the light is untouched, and what a clear glass takes from one place it gives to others.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu, closeGpu } from '../../src/index.js';
import { wallProfile, solidProfile, viewFactors, createTurnedField } from '../../src/solvers/turned.js';
import { createGlass, fresnel, glassShape, toSkin } from '../../src/nodes/glass.js';
import { createGlassCaustics } from '../../src/solvers/glasscaustics.js';
import { createLightBaker } from '../../src/solvers/lightbake.js';
import { GLASSES, LAMBDA, blackbody, coolingWall, copper, createGlassOptics, glowing, luminance, mixedTables, mixture, opticsTables, planck, sheetEmissivity, transmitted, viscosity } from '../../src/solvers/glassoptics.js';
import { cos, sin, step, vec2, vec3 } from 'three/tsl';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

const R = 0.1, H = 0.01, TAU = Math.PI * 2;
const shell = wallProfile({ centre: Array.from({ length: 41 }, (_, i) => { const a = -Math.PI / 2 + i / 40 * Math.PI * 0.6; return [i ? R * Math.cos(a) : 0, R * Math.sin(a), H]; }), per: 8 });
const ballOutline = (r, y = 0) => Array.from({ length: 41 }, (_, i) => { const a = -Math.PI / 2 + i / 40 * Math.PI; return [i % 40 ? r * Math.cos(a) : 0, r * Math.sin(a) + y]; });
const ball = solidProfile({ outline: ballOutline(R), per: 8 });
const bowl = wallProfile({ centre: [[0, 0.0062, 0.0110], [0.036, 0.0070, 0.0104], [0.080, 0.0262, 0.0058], [0.128, 0.0600, 0.0040], [0.1510, 0.0850, 0.0046]] });

test('a ball has a ball\'s volume, and a profile off the axis or too short is refused', () => {
  assert.ok(Math.abs(ball.volume / (4 / 3 * Math.PI * R ** 3) - 1) < 1e-3, `${ball.volume}`);
  assert.throws(() => wallProfile({ centre: [[0.1, 0, 0.01], [0.2, 0, 0.01], [0.3, 0, 0.01]] }), /starts on the axis/);
  assert.throws(() => wallProfile({ centre: [[0, 0, 0.01], [0.2, 0, 0.01]] }), /at least three points/);
  assert.throws(() => solidProfile({ outline: [[0, 0], [NaN, 1], [0, 2]] }), /at least three points/);
});

test('a wall by its two skins: the same ball as by its middle; a smooth floor over a foot', () => {
  const by = (k, t) => Array.from({ length: 41 }, (_, i) => { const a = -Math.PI / 2 + i / 40 * Math.PI * 0.6, c = [Math.cos(a), Math.sin(a)]; return k === 'centre' ? [i ? R * c[0] : 0, R * c[1], t] : [i ? (R + t / 2) * c[0] : 0, (R + t / 2) * c[1], i ? (R - t / 2) * c[0] : 0, (R - t / 2) * c[1]]; });
  const a = wallProfile({ centre: by('centre', H), per: 8 }), b = wallProfile({ skins: by('skins', H), per: 8 });
  assert.ok(Math.abs(a.volume / b.volume - 1) < 2e-3, `${a.volume} and ${b.volume} m^3`); assert.ok(Math.abs(a.length - b.length) < 1e-4); assert.equal(b.centre.length, a.centre.length); assert.ok(b.centre.every((p, i) => Math.abs(p[2] - H) < 1e-4 && Math.hypot(p[0] - a.centre[i][0], p[1] - a.centre[i][1]) < 1e-4)); assert.equal(b.surface.length, a.surface.length);
  assert.throws(() => wallProfile({}), /centre\) or its two skins/); assert.throws(() => wallProfile({ centre: by('centre', H), skins: by('skins', H) }), /one of them/); assert.throws(() => wallProfile({ skins: [[0, 0, 0, 0.01], [0.01, 0, 0.01, 0.01], [0.02, 0, 0.02, 0]] }), /apart/);
});

test('an option a module does not have stops the run and is named, its nested ones too', () => {
  const field = { profile: shell, U: { thin: {} } }, glass = more => () => createGlass({ field, optics: {}, surroundings: () => 0, light: () => 0, ...more });
  assert.throws(() => wallProfile({ centre: [[0, 0, 0.01], [0.1, 0, 0.01], [0.2, 0, 0.01]], pre: 8 }), /wallProfile has no option 'pre'/); assert.throws(() => solidProfile({ outline: ballOutline(1), smooth: 1 }), /no option 'smooth'/);
  assert.throws(glass({ canes: { count: 4, rods: [{ at: 0, width: 0.2, depth: 0.5, thick: 0.2 }] }, veil: { from: 0.4, to: 0.6 } }), /not both in one glass/);
  assert.throws(() => viewFactors(ball, { radii: [0], height: 1 }), /viewFactors has no option 'height'/); assert.throws(() => createTurnedField(null, { size: 1 }), /no option 'size'/); assert.throws(() => coolingWall({ thickness: 0.004, form: 900 }), /no option 'form'/);
  assert.throws(() => opticsTables(['clear'], { cell: 9 }), /no option 'cell'/); assert.throws(() => createGlassCaustics(null, { glass: {}, sources: [], resolution: 9 }), /no option 'resolution'/); assert.throws(() => createLightBaker(null, { positions: [], lights: [], bounce: 2 }), /no option 'bounce'/);
  assert.throws(glass({ coat: [] }), /createGlass has no option 'coat'/); assert.throws(glass({ coats: [{ glass: 'cobalt', from: 0, to: 1, strenght: 0.2 }] }), /a coat has no option 'strenght' \(it has glass, from, to, strength, vary, under, other\)/); assert.throws(glass({ optics: { mixes: () => false }, coats: [{ glass: 'cobalt', from: 0, to: 1, vary: () => 1, other: () => 1 }] }), /`other` is for a coat of two glasses/); assert.throws(glass({ coats: [{ glass: 'cobalt', from: 0, to: 1, under: () => 0 }] }), /has `under` only where something is `raised`/);
  assert.throws(glass({ canes: { count: 3, rods: [{ at: 0, width: 1, deep: 0.5 }] } }), /a rod has no option 'deep'/); assert.throws(glass({ U: { coats: [], warp: [] }, coats: [{ glass: 'cobalt', from: 0.3, to: 0.4 }] }), /U is another glass's, of 0 coats/); assert.throws(glass({ flecks: [{ depth: 0.1, color: [1, 1, 1] }] }), /flecks has no option 'color'/); assert.throws(glass({ sag: { by: [0, 0], form: 1 } }), /the sag has no option 'form'/);
  assert.throws(glass({ seeds: { size: [1e-4, 2e-4], every: 0.01, rise: 0.2 } }), /`rise` says how seeds are drawn out: give them `drawn` too/);
  for (const depth of [-0.2, 1.2]) assert.throws(glass({ canes: { count: 3, rods: [{ at: 0, width: 0.2, depth, thick: 0.3 }] } }), /lies outside the glass/); assert.throws(glass({ canes: { count: 3, rods: [{ at: 0, width: 0.2, depth: 0.5, thick: 0.3 }], ragged: 0.01 } }), /say where, with `ends`/);
  for (const [depth, shallower] of [[0.5, 0.5], [0.9, () => 0.5]]) assert.throws(glass({ canes: { count: 3, rods: [{ at: 0, width: 0.2, depth, thick: 0.3 }], shallower } }), /`shallower` is s => how deep the canes lie there .* no rod may reach out by the inner one/);
});

test('how much of the view a ball fills from a level surface: the exact total, and each half as its skin adds up', () => {
  const y = -0.15, radii = [0, 0.05, 0.1, 0.25, 0.6], f = viewFactors(ball, { radii, y, parts: 2, rays: 8192 }), N = 300;
  radii.forEach((r, i) => {
    const exact = R * R * -y / Math.hypot(y, r) ** 3, halves = [0, 0]; assert.ok(Math.abs(f[2 * i] + f[2 * i + 1] - exact) < 0.002 + 0.01 * exact, `${r} m out: ${f[2 * i] + f[2 * i + 1]}, not ${exact}`);
    // each patch of skin by its slant to the point, its distance, and how high it stands over the level
    for (let j = 0; j < N; j++) for (let k = 0; k < N; k++) {
      const b = Math.PI * ((j + 0.5) / N - 0.5), a = TAU * (k + 0.5) / N, n = [Math.cos(b) * Math.cos(a), Math.sin(b), Math.cos(b) * Math.sin(a)], q = [R * n[0] - r, R * n[1] - y, R * n[2]], d = Math.hypot(...q), slant = -(q[0] * n[0] + q[1] * n[1] + q[2] * n[2]) / d;
      if (slant > 0) halves[b < 0 ? 0 : 1] += slant * q[1] / d / (Math.PI * d * d) * R * R * Math.cos(b) * Math.PI / N * TAU / N;
    }
    for (const h of [0, 1]) assert.ok(Math.abs(f[2 * i + h] - halves[h]) < 0.002 + 0.01 * exact, `${r} m out, half ${h}: ${f[2 * i + h]}, not ${halves[h]}`);
  });
});

async function texels(t, N) {
  const b = gpu.device.createBuffer({ size: N * N * 8, usage: 9 }), e = gpu.device.createCommandEncoder();
  e.copyTextureToBuffer({ texture: gpu.renderer.backend.get(t).texture }, { buffer: b, bytesPerRow: N * 8 }, [N, N]); gpu.device.queue.submit([e.finish()]);
  await b.mapAsync(1); const a = new Uint16Array(b.getMappedRange()).slice(); b.destroy(); const h = gpu.THREE.DataUtils.fromHalfFloat; return i => h(a[i]);
}
gpuTest('the field gives the exact distance, normal and depth of a shell and a ball', async () => {
  const N = 512, f = createTurnedField(gpu.renderer, { res: [N, N] });
  for (const [name, p, exact] of [['shell', shell, r => Math.abs(r - R) - H / 2], ['ball', ball, r => r - R]]) {
    f.set(p).bake(); const d = await texels(f.distance, N), c = await texels(f.coords, N), B = f.U.box.value; let far = 0, turn = 0, deep = 0, n = 0;
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const x = B.x + (i + 0.5) / N * B.z, y = B.y + (j + 0.5) / N * B.w, r = Math.hypot(x, y), k = (j * N + i) * 4, e = exact(r);
      if (Math.abs(e) > 0.004 || (name === 'shell' && Math.atan2(y, x) > 0.1)) continue; n++;
      far = Math.max(far, Math.abs(d(k) / 100 - e)); const a = d(k + 1), b = d(k + 2), out = name === 'shell' && r < R ? -1 : 1;
      turn = Math.max(turn, out * (a * x + b * y) > 0 ? Math.abs(a * y - b * x) / r / Math.hypot(a, b) : 1);
      if (name === 'shell' && e < 0) deep = Math.max(deep, Math.abs(c(k + 1) - (0.5 - (r - R) / H)));
    }
    assert.ok(n > 10000 && far < 6e-6, `${name}: ${(far * 1e6).toFixed(1)} um off`); assert.ok(turn < 1e-3, `${name}: normals ${(Math.asin(turn) * 57.3).toFixed(3)} degrees off`); assert.ok(deep < 2e-3, `${name}: depth in the wall ${deep} off`);
  }
  f.dispose();
});

test('glow and colour come from one spectrum: Kirchhoff, Beer and Planck hold', () => {
  const black = { absorb: () => 1e9 }, none = { absorb: () => 0 }, blue = { absorb: l => (l > 500 ? 4000 : 20) };
  // gold freezes at 1064.18 C (1337.33 K): spectral radiance at 650 nm, Planck's law in SI
  assert.ok(Math.abs(planck(650, 1337.33) / (1.191042972e-16 / ((650e-9) ** 5 * (Math.exp(0.01438776877 / (650e-9 * 1337.33)) - 1))) - 1) < 1e-9);
  for (const c of [600, 900, 1150]) {
    const all = blackbody(c); glowing(black, 0.01, c).forEach((v, k) => assert.ok(Math.abs(v - all[k]) <= 1e-9 * Math.max(...all)));
    assert.ok(luminance(glowing(blue, 3e-4, c)) < luminance(all)); assert.equal(luminance(glowing(none, 0.1, c)), 0);
  }
  transmitted(none, 1).forEach(v => assert.ok(Math.abs(v - 1) < 1e-9)); transmitted(black, 1).forEach(v => assert.ok(v < 1e-9));
  assert.ok(luminance(glowing(blue, 3e-4, 900)) > 20 * luminance(glowing({ absorb: () => 2 }, 4e-3, 900)), 'a thin layer of colour outshines the clear wall');
  assert.equal(LAMBDA.length, 41);
});

test('a wall cools, faster when thin, and never below the room; the melt stiffens as NIST\'s glass does', () => {
  const thin = coolingWall({ thickness: 0.003, room: 30 }), thick = coolingWall({ thickness: 0.009, room: 30 });
  assert.equal(thin(0), 900); for (const s of [2, 10, 60]) { assert.ok(thin(s) < thick(s)); assert.ok(thin(s) < thin(s - 1)); } assert.ok(thin(1e5) >= 30);
  // SRM 710a: 10^6.6 Pa s near 725 C (softening), 10^12 near 556 C (annealing)
  assert.ok(Math.abs(Math.log10(viscosity(725)) - 6.6) < 0.1); assert.ok(Math.abs(Math.log10(viscosity(556)) - 12) < 0.1);
});

test('the measured glasses: a bowl\'s blue, an orange that slides to red as it heats, and cobalt that outshines clear and white', () => {
  const [r, g, b] = transmitted('cobalt', 3e-4, 20); assert.ok(b > 0.6 && r < 0.05 && g < 0.06, `0.3 mm of cobalt: ${[r, g, b]}`);
  const o = transmitted('orange', 0.003, 20); assert.ok(o[0] > 0.95 && o[1] > 0.1 && o[1] < 0.2 && o[2] < 0.01, `orange: ${o}`);
  // SCHOTT OG570: half the light at 3 mm through at 570 nm when cold; about 629 nm at 500 C and 687 at 900 by its band gap's drift
  const edge = (c, g = 'orange') => { const a = LAMBDA.map(l => GLASSES[g].absorb(l, c) * 0.003); for (let i = 0; i < 40; i++) if (a[i] > Math.LN2 && a[i + 1] <= Math.LN2) return 380 + 10 * (i + (a[i] - Math.LN2) / (a[i] - a[i + 1])); };
  for (const [c, nm] of [[20, 570], [500, 629], [900, 687]]) assert.ok(Math.abs(edge(c) - nm) < 4, `${c} C: ${edge(c)} nm`);
  assert.ok(Math.abs(edge(20, 'tangerine') - 590) < 4, `tangerine: ${edge(20, 'tangerine')} nm`);
  assert.ok(transmitted('orange', 0.003, 600)[0] < 0.3 * o[0]);
  const at = (n, m) => luminance(glowing(n, m, 900)); assert.ok(at('cobalt', 3e-4) > 20 * at('clear', 0.004)); assert.ok(at('cobalt', 3e-4) > 100 * at('white', 6e-4)); assert.ok(at('cobalt', 3e-4) < luminance(blackbody(900)));
  assert.ok(copper()[0] > 1.5 * copper()[1] && copper()[1] > copper()[2]);
});

test('thin clear glass radiates part of what a black body does, and a 4 mm wall cools as measured rods say it should', () => {
  // total emissivity of 1.5 mm rods near 800 C: 0.45 to 0.59 (Weiss 1964); a rod's mean chord is about two thirds of its width
  const e = sheetEmissivity(0.0015 * 0.6, 800); assert.ok(e > 0.4 && e < 0.62, `${e}`); assert.ok(sheetEmissivity(0.05, 900) > 0.8 && sheetEmissivity(0.05, 900) < 0.95);
  const w = coolingWall({ thickness: 0.004, from: 900 }); let s = 0; while (w(s) > 700) s += 0.25; assert.ok(s > 15 && s < 24, `900 to 700 C in ${s} s`);
});

test('the page tables hold the same numbers', () => {
  { const all = opticsTables(['clear', 'cobalt', 'orange', 'white', 'black']); for (const k of ['pass', 'glow']) assert.ok(all[k].every(v => v >= 0 && v < 1e3), `${k}: every entry is a number, and none is below 0`); }
  GLASSES._test = { absorb: l => 100 + l };
  try { const t = opticsTables(['_test'], { cells: 32, temps: 5 }); assert.deepEqual([...t.pass.slice(0, 3)], [1, 1, 1]);
    const i = 4 * (32 * 4 + 31), g = glowing('_test', 0.5, t.t1); for (let k = 0; k < 3; k++) assert.ok(Math.abs(t.glow[i + k] ** 2 - g[k]) <= 1e-3 * g[k] + 1e-6); } finally { delete GLASSES._test; }
});

gpuTest('every ray lands on the glass, under a flared lip too, and crosses the wall it entered', async () => {
  const { renderer, THREE } = gpu, { Fn, If, Loop, float, int, bool, vec4, instancedArray, instanceIndex, select, max, dot, abs, clamp, normalize, reflect, refract, uniform } = await import('three/tsl');
  const flared = wallProfile({ centre: [[0, 0.0060, 0.0108], [0.036, 0.0067, 0.0101], [0.050, 0.0100, 0.0088], [0.067, 0.0180, 0.0071], [0.086, 0.0302, 0.0057], [0.105, 0.0446, 0.0048], [0.123, 0.0590, 0.0043], [0.138, 0.0706, 0.0041], [0.1490, 0.0786, 0.0042], [0.1556, 0.0826, 0.0048]] });
  const field = createTurnedField(renderer).set(flared).bake(), warp = [{ turns: 2, wide: 0.011, phase: 0.6, from: 0.05, to: 0.155 }, { turns: 3, lift: 0.0021, phase: 1.1, from: 0.05, to: 0.155 }], shape = glassShape(field, warp, warp.map(w => ({ wide: uniform(w.wide ?? 0), lift: uniform(w.lift ?? 0), phase: uniform(w.phase) })));
  const N = 160, legs = 5, cam = new THREE.PerspectiveCamera(5, 4, 0.01, 9), out = instancedArray(N * N * legs, 'vec4'); cam.position.set(0, 0.25, 1.12); cam.lookAt(0, 0.066, 0.13); cam.updateMatrixWorld();   // (the hollow under the front of the lip, where a step can pass right through the skin)
  const eye = uniform(cam.position), unproject = uniform(cam.matrixWorld.clone().multiply(cam.projectionMatrixInverse));
  renderer.compute(Fn(() => {
    const id = int(instanceIndex), x = float(id.mod(N)).add(0.5).div(N).mul(2).sub(1), y = float(id.div(N)).add(0.5).div(N).mul(2).sub(1), q = unproject.mul(vec4(x, y, 0.5, 1)), o = vec3(eye).toVar(), d = normalize(q.xyz.div(q.w).sub(eye)).toVar(), inside = bool(false).toVar(), gone = bool(false).toVar();
    Loop({ start: int(0), end: int(legs), type: 'int', condition: '<' }, ({ i }) => { const at = id.mul(legs).add(i); out.element(at).assign(vec4(0)); If(gone.not(), () => {
      const side = select(inside, float(-1), float(1)).toVar(), r = shape.span(o, d).toVar(), { t, found } = toSkin(shape, o, d, side, select(inside, float(1e-4), max(r.x, 5e-5)), select(inside, float(2), r.y).toVar()), p = o.add(d.mul(t)).toVar(), s = shape.skin(p), n = s.n.toVar();
      If(found.not(), () => { gone.assign(true); }).Else(() => { out.element(at).assign(vec4(1, abs(s.d), t, select(inside, float(1), float(0)))); const c = clamp(abs(dot(n, d)), 0.002, 1), eta = select(inside, float(1.52), float(1 / 1.52)), F = fresnel(c, eta).toVar();
        If(F.greaterThanEqual(0.9999), () => { d.assign(normalize(reflect(d, n))); o.assign(p.sub(n.mul(1e-5))); }).Else(() => { d.assign(normalize(refract(d, n.mul(side), eta))); o.assign(p.sub(n.mul(side).mul(1e-5))); inside.assign(inside.not()); }); }); }); });
  })().compute(N * N));
  const v = new Float32Array(await renderer.getArrayBufferAsync(out.value)); let hits = 0, worst = 0, off = 0, skips = 0, walls = 0;
  for (let i = 0; i < v.length; i += 4) { if (!v[i]) continue; hits++; worst = Math.max(worst, v[i + 1]); if (v[i + 1] > 4e-6) off++; if (v[i + 3]) { walls++; if (v[i + 2] < 1.5e-4) skips++; } }
  assert.ok(hits > 20000, `${hits} hits`); assert.ok(off < hits * 2e-4, `${off} of ${hits} land more than 4 um off the glass (worst ${(worst * 1e6).toFixed(0)} um)`); assert.ok(skips < walls * 2e-3, `${skips} of ${walls} skip the wall`);
  field.dispose();
});

// a picture of glass in surroundings of 1: every pixel it covers should read 1
async function vanish(profile, eye, bounces, { hot = 0, look = [0, 0.04, 0], fov = 34, size = [480, 270], row = null, of = 0, white = null, edge = 1, lens = 0, itself = 0, tune = null, ...more } = {}) {
  const { renderer, THREE } = gpu, [W, HH] = size, field = createTurnedField(renderer).set(profile).bake();
  const g = createGlass({ field, optics: { pass: () => vec3(1), glow: () => vec3(0) }, surroundings: () => vec3(1), light: () => vec3(0), samples: 1, bounces, warp: [{ turns: 2, wide: 0.01, from: 0.03, to: 0.15 }], ...more }); g.U.hot.value = hot; g.U.edge.value = edge; g.U.lens.value = lens; g.U.itself.value = itself; if (white) g.U.white.value.set(...white); tune?.(g.U);
  const cam = new THREE.PerspectiveCamera(fov, W / HH, 0.01, 9), scene = new THREE.Scene(), rt = new THREE.RenderTarget(W, HH, { type: THREE.HalfFloatType });
  cam.position.set(...eye); cam.lookAt(...look); cam.updateMatrixWorld(); scene.add(g.mesh); renderer.setClearColor(0, 0); renderer.setRenderTarget(rt); renderer.render(scene, cam);
  const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, HH), h = THREE.DataUtils.fromHalfFloat, v = [];
  const line = row === null ? null : Array.from({ length: W }, (_, i) => h(px[4 * (row * W + i) + of]));
  for (let i = 0; i < px.length; i += 4) if (h(px[i + 3]) > 0.99) v.push(h(px[i])); renderer.setRenderTarget(null); rt.dispose(); field.dispose(); v.sort((a, b) => a - b);
  return { n: v.length, mean: v.reduce((a, b) => a + b, 0) / v.length, most: v[v.length - 1], least: v[0], half: v[v.length >> 1], line };
}
gpuTest('clear glass in even light cannot be seen, and never adds light', async () => {
  const round = solidProfile({ outline: ballOutline(0.08, 0.08) });
  for (const [name, p, eye, least, more] of [['a bowl', bowl, [0, 0.3, 0.55], 0.98], ['a ball', round, [0, 0.1, 0.6], 0.99], ['a ball, sagging', round, [0, 0.1, 0.6], 0.98, { sag: { by: [0.03, -0.015], from: 0.11, to: 0 } }],
    ['a rippled bowl', bowl, [0, 0.3, 0.55], 0.975, { relief: ({ turn, s }) => vec2(sin(turn.mul(40).add(s.mul(90))).mul(0.025), sin(turn.mul(7).add(s.mul(60))).mul(0.02)) }]]) {
    const r = await vanish(p, eye, 24, more); assert.ok(r.n > 8000, `${name}: ${r.n} pixels`); assert.ok(r.mean > least, `${name}: loses ${((1 - r.mean) * 100).toFixed(1)} % of the light`); assert.ok(r.most < 1.002, `${name}: adds light (${r.most})`); assert.ok(r.half > 0.99);
  }
});

gpuTest('white canes that take in nothing, in clear glass in even light, cannot be seen, wherever in the wall they lie', async () => {
  for (const depth of [0.01, 0.1, 0.3, 0.5, 0.7, 0.9, 0.99]) for (const [name, rod] of [['broad ones', { width: 0.30, thick: 0.16 }], ['thin ones', { width: 0.04, thick: 0.10 }], ['ones far thinner toward their sides', { width: 0.155, thick: 0.22, lens: 3 }]]) {
    const r = await vanish(bowl, [0, 0.3, 0.55], 24, { light: () => vec3(1), white: [1, 1, 1], canes: { count: 16, rods: [{ at: 0, depth, ...rod }] } }); if (process.env.SHOW) console.log(`${name}, ${depth} of the way in: ${r.mean.toFixed(4)} on the whole, ${r.half.toFixed(4)} in the middle, ${r.least.toFixed(4)} to ${r.most.toFixed(4)}`);
    assert.ok(r.n > 8000); assert.ok(r.mean > 0.995 && r.least > 0.97 && r.most < 1.002, `${name}, ${depth} of the way in: ${r.mean} on the whole, from ${r.least} to ${r.most}`);
  }
});

gpuTest('what sits askew on the axis: its skin is where it was moved to, its normal stands square on it, and the hull holds all of it; tipped until it would fold, it is refused', async () => {
  const { renderer, THREE } = gpu, { Fn, instancedArray, instanceIndex, uniform, vec4 } = await import('three/tsl'), a = 0.05, field = createTurnedField(renderer).set(solidProfile({ outline: ballOutline(a), per: 8 })).bake(), askew = { by: [0.0020, 0.0010], tip: [-0.08, 0.18], from: 0, to: 0.030 };
  // where a bit of the straight glass stands in the askew one (its height settles in a few rounds)
  const moved = ({ by, tip, from, to }, x, y, z) => { const e = h => { const k = Math.min(Math.max((h - from) / (to - from), 0), 1); return k * k * (3 - 2 * k); }; let h = y; for (let i = 0; i < 80; i++) h = y + e(h) * ((x + e(h) * by[0]) * tip[0] + (z + e(h) * by[1]) * tip[1]); return new THREE.Vector3(x + e(h) * by[0], h, z + e(h) * by[1]); };
  // on a ball, and which way its skin faces there, by its slopes round and up
  const on = (q, t) => moved(askew, a * Math.cos(q) * Math.cos(t), a * Math.sin(q), a * Math.cos(q) * Math.sin(t)), N = 1200, at = new Float32Array(4 * N), n = [], d = 1e-5;
  for (let i = 0; i < N; i++) { const q = -1.45 + 2.9 * (i * 0.7548777 % 1), t = TAU * (i * 0.5698403 % 1), p = on(q, t); at.set([p.x, p.y, p.z, 0], 4 * i); n.push(on(q + d, t).sub(on(q - d, t)).cross(on(q, t + d).sub(on(q, t - d))).normalize()); }
  const shape = glassShape(field, [], [], null, null, null, null, null, { by: uniform(new THREE.Vector2(...askew.by)), tip: uniform(new THREE.Vector2(...askew.tip)), from: uniform(askew.from), over: askew.to - askew.from, off: 0.0023, rise: uniform(0.0106) }), points = instancedArray(at, 'vec4'), out = instancedArray(N, 'vec4');
  renderer.compute(Fn(() => { const s = shape.skin(points.element(instanceIndex).xyz); out.element(instanceIndex).assign(vec4(s.n, s.d)); })().compute(N));
  const v = new Float32Array(await renderer.getArrayBufferAsync(out.value)); let off = 0, turned = 0; for (let i = 0; i < N; i++) { off = Math.max(off, Math.abs(v[4 * i + 3])); turned = Math.max(turned, Math.acos(Math.min(n[i].dot(new THREE.Vector3(v[4 * i], v[4 * i + 1], v[4 * i + 2])), 1))); }
  if (process.env.SHOW) console.log(`askew: at most ${(off * 1e6).toFixed(1)} um and ${(turned * 180 / Math.PI).toFixed(2)} degrees off`); assert.ok(off < 2e-5, `its skin is up to ${off} m off`); assert.ok(turned < 0.01, `its normal is up to ${turned} radians off`);
  const glass = (field, more) => createGlass({ field, optics: { pass: () => vec3(1), glow: () => vec3(0) }, surroundings: () => vec3(1), light: () => vec3(0), ...more });
  // the hull, against a stub with a flat top, which goes farther aside and higher than the hull stands off the glass anyway
  const stub = createTurnedField(renderer).set(solidProfile({ outline: [[0, -0.05], [0.015, -0.05], [0.028, -0.048], [0.030, -0.04], [0.030, 0], [0.030, 0.04], [0.028, 0.048], [0.015, 0.05], [0, 0.05]] })).bake(), far = { by: [0.007, 0.006], tip: [0.25, 0.2], from: -0.01, to: 0.035 };
  // (and the same tipped from below its foot up, which then stands lower on one side)
  for (const how of [far, { ...far, from: -0.09, to: -0.02 }]) { const m = glass(stub, { askew: how }).mesh.geometry, P = m.attributes.position, S = stub.profile.surface, T = [0, 1, 2].map(() => new THREE.Vector3()), plane = new THREE.Plane(), c = new THREE.Vector3(), all = []; let most = -1; for (let i = 0; i < S.length; i += 12) for (let k = 0; k < 24; k++) all.push(moved(how, S[i] * Math.cos(k * TAU / 24), S[i + 1], S[i] * Math.sin(k * TAU / 24)));
    for (let k = 0; k < m.index.count; k += 3) { T.forEach((q, j) => q.fromBufferAttribute(P, m.index.getX(k + j))); if (T[1].clone().sub(T[0]).cross(T[2].clone().sub(T[0])).length() < 1e-10) continue; plane.setFromCoplanarPoints(...T); const side = Math.sign(plane.distanceToPoint(c)); for (const p of all) most = Math.max(most, -side * plane.distanceToPoint(p)); }
    if (process.env.SHOW) console.log(`askew: ${all.length} places, the nearest ${(-most * 1e3).toFixed(1)} mm inside the hull`); assert.ok(all.length > 1000 && most < 0, `the glass stands ${most} m out of its hull`);
    // a level ray to each of those places: it is looked for as far as there, and no less
    const wide = Math.hypot(...how.tip) * (0.030 + Math.hypot(...how.by)), s = glassShape(stub, [], [], null, null, null, null, null, { by: uniform(new THREE.Vector2(...how.by)), tip: uniform(new THREE.Vector2(...how.tip)), from: uniform(how.from), over: how.to - how.from, off: Math.hypot(...how.by), rise: uniform(wide) });
    const to = instancedArray(new Float32Array(all.flatMap((p, i) => [p.x, p.y, p.z, i * 2.399963])), 'vec4'), got = instancedArray(all.length, 'vec4'); renderer.compute(Fn(() => { const p = to.element(instanceIndex), d = vec3(cos(p.w), 0, sin(p.w)); got.element(instanceIndex).assign(vec4(s.span(p.xyz.sub(d.mul(0.3)), d), 0, 0)); })().compute(all.length));
    const t = new Float32Array(await renderer.getArrayBufferAsync(got.value)); let cut = 0; all.forEach((_, i) => { if (!(t[4 * i] < 0.3 && t[4 * i + 1] > 0.3)) cut++; }); assert.equal(cut, 0, `${cut} places of ${all.length} lie out of what a ray looks through`); }
  stub.dispose();
  const seen = await vanish(solidProfile({ outline: ballOutline(0.08, 0.08) }), [0, 0.1, 0.6], 24, { warp: [], askew: { by: [0.003, 0], tip: [0.05, 0.12], from: 0.08, to: 0.13 } }); assert.ok(seen.n > 8000 && seen.mean > 0.98 && seen.half > 0.99 && seen.most < 1.002, `in even light: ${JSON.stringify({ ...seen, line: 0 })}`);
  assert.throws(() => glass(field, { askew: { ...askew, tip: [0.5, 0] } }), /folds the glass over itself: glass this wide can be tipped by 0\.3\d/); assert.throws(() => glass(field, { askew: { ...askew, to: -1 } }), /`to` is the higher/); assert.throws(() => glass(field, { askew: { ...askew, lean: 1 } }), /what is askew has no option 'lean'/);
  assert.throws(() => createGlassCaustics(renderer, { glass: glass(field, { askew }), y: -0.06, sources: [{ name: 'lamp', points: [[0.3, 1, 0]] }] }).trace(), /part of this one is askew/); field.dispose();
});

gpuTest('a bowl that mirrors itself: images weaker than asked for are let go of and nothing else is, and stronger ones fade in', async () => {
  // half a hollow ball, looked into from far above. Its inner skin sends what comes within 30 degrees of square straight out again, and the rest on to its own other side, the more of it the flatter it comes
  const a = 0.08, high = 4, wall = 0.004, half = wallProfile({ centre: Array.from({ length: 41 }, (_, i) => { const q = i / 40 * Math.PI / 2; return [(a + wall / 2) * Math.sin(q), -(a + wall / 2) * Math.cos(q), wall]; }), per: 8 }), n = 1.52, W = 480;
  const F = c => { const s = Math.sqrt(1 - (1 - c * c) / (n * n)), p = (c - n * s) / (c + n * s), q = (s - n * c) / (s + n * c); return (p * p + q * q) / 2; }, seen = async itself => (await vanish(half, [0, high, 1e-4], 24, { look: [0, 0, 0], fov: 1.6, size: [W, 270], row: 135, warp: [], itself })).line;
  const all = await seen(0), some = await seen(0.05), wide = Math.tan(0.8 * Math.PI / 180) * high * W / 270; let kept = 0, lost = 0, fading = 0, worst = 0;
  for (let i = 0; i < W; i++) {
    const x = ((i + 0.5) / W * 2 - 1) * wide, k = x / high, b = high / (1 + k * k), down = b + Math.sqrt(b * b - (high * high - a * a) / (1 + k * k)), at = Math.abs(down * k) / a, q = Math.asin(Math.min(at, 1)) * 180 / Math.PI; if (!(at < 0.97) || Math.abs(q - 30) < 2) continue;
    const c = Math.cos(q * Math.PI / 180 - Math.atan(Math.abs(k))), f = F(c), less = q < 30 ? 0 : f * (1 - Math.min(Math.max((f - 0.05) / 0.05, 0), 1)); assert.ok(all[i] > 0.985 && all[i] < 1.002, `all of it, ${q.toFixed(1)} degrees off square: ${all[i]}`);
    worst = Math.max(worst, Math.abs(all[i] - some[i] - less)); if (less === 0) kept++; else if (f < 0.05) lost++; else fading++;
  }
  if (process.env.SHOW) console.log(`its own image: ${kept} pixels keep all, ${lost} lose it, in ${fading} it fades in; at most ${worst.toFixed(4)} off`); assert.ok(kept > 100 && lost > 30 && fading > 30, `${kept}, ${lost}, ${fading}`); assert.ok(worst < 0.006, `up to ${worst} off`);   // (a pixel there is up to 0.6 degrees wide, over which that changes by 0.003)
});

gpuTest('light still waiting when the bounces run out: taken to look like what was found, it neither adds nor loses any, and a dark thing in the glass spreads no further than it should', async () => {
  const eye = [0, 0.02, 0.6], look = [0, 0, 0], even = await vanish(shell, eye, 4, { look, warp: [] }); assert.ok(even.n > 8000 && even.mean > 0.99 && even.most < 1.002, `in even light: mean ${even.mean}, most ${even.most}`);
  // the lower part of the ball stands round something black, or its far wall is black outside: with few bounces, what the rays have found is mostly that. What matters is that the outer skin's own mirror image is not
  // among what still waits: while it was, the first of these was 0.046 off with four bounces and 0.036 with five, and the second 0.066 with five
  const black = { inside: p => p.y.lessThan(-0.02).and(p.length().lessThan(R)), behind: p => p.z.lessThan(0).and(p.length().greaterThan(R)) }, rows = [90, 120, 150];
  const off = async (where, bounces) => { let e = 0, n = 0; const core = { holds: black[where], shade: () => vec3(0) }; for (const row of rows) { const a = (await vanish(shell, eye, bounces, { look, core, row, warp: [] })).line, b = (await vanish(shell, eye, 40, { look, core, row, warp: [] })).line; for (let i = 0; i < a.length; i++) if (b[i] > 0 || a[i] > 0) { e += Math.abs(a[i] - b[i]); n++; } } return e / n; };
  for (const [where, bounces, most] of [['inside', 4, 0.027], ['inside', 5, 0.027], ['behind', 5, 0.037]]) { const e = await off(where, bounces); if (process.env.SHOW) console.log('black', where, 'and', bounces, 'bounces:', e.toFixed(4), 'off'); assert.ok(e < most, `black ${where}, ${bounces} bounces against forty: off by ${e}`); }
});

gpuTest('light caught in the wall when the bounces run out: the glass goes on as it has been, so hot glass keeps its own light in a dark room, and is not seen in one as hot', async () => {
  // grey glass that takes in a third of the light in 10 mm, and gives out what it takes in: 1, where it is thick
  const { exp } = await import('three/tsl'), K = 40, hot = { pass: (_, l) => exp(l.mul(-K)).toVec3(), glow: (_, l) => exp(l.mul(-K)).oneMinus().toVec3() }, eye = [0, 0.3, 0.55], shot = { optics: hot, hot: 1, warp: [] };
  for (const bounces of [3, 4, 6]) { const r = await vanish(bowl, eye, bounces, { ...shot, surroundings: () => vec3(1) }); if (process.env.SHOW) console.log(`in a room as hot, ${bounces} bounces: ${r.mean.toFixed(4)}, from ${r.least.toFixed(4)} to ${r.most.toFixed(4)}`); assert.ok(r.n > 8000 && r.least > 0.985 && r.most < 1.002, `in a room as hot as it is, ${bounces} bounces: from ${r.least} to ${r.most}`); }
  // in a dark room, against forty bounces, from as many on as it takes to go through both walls; and against light that is out at once, into the dark
  const dark = { ...shot, surroundings: () => vec3(0), fov: 20 }, rows = [80, 110, 140, 170, 200], off = async (bounces, more) => { let e = 0, n = 0, d = 0; for (const row of rows) { const a = (await vanish(bowl, eye, bounces, { ...dark, ...more, row })).line, b = (await vanish(bowl, eye, 40, { ...dark, row })).line; a.forEach((v, i) => { if (b[i] > 0) { e += Math.abs(v - b[i]); d += v - b[i]; n++; } }); } return { off: e / n, more: d / n, n }; };
  const out = { tune: U => { U.leaves.value.set(1, 1); } }; for (const [bounces, most] of [[5, 0.008], [6, 0.009], [8, 0.005]]) { const now = await off(bounces), was = await off(bounces, out); if (process.env.SHOW) console.log(`in a dark room, ${bounces} bounces: ${now.off.toFixed(4)} off (${now.more.toFixed(4)}), and ${was.off.toFixed(4)} (${was.more.toFixed(4)}) if all of it left at once; ${now.n} pixels`); assert.ok(now.n > 500 && now.off < most, `${bounces} bounces: ${now.off} off what forty say`); assert.ok(now.off < was.off * 0.6, `${bounces} bounces: ${now.off} off, and ${was.off} if all of it left at once`); }
});

gpuTest('a solid outside the glass, seen through it: its edge is as soft as it says, what goes past it goes on, and as bright as the room it cannot be seen', async () => {
  const { dot, float, max, select, smoothstep, sqrt } = await import('three/tsl'), r = 0.03, back = -0.25, eye = [0, 0, 0.6], solid = solidProfile({ outline: ballOutline(0.08), per: 8 }), at = { look: [0, 0, 0], warp: [], row: 135 };
  // an upright round bar behind a ball. soft: over how far on either side of its edge a ray is stopped in part (m)
  const bar = (soft, tell) => ({ origin: o, dir: d, ...ray }) => { tell?.(ray); const A = max(dot(d.xz, d.xz), 1e-9), c = o.xz.sub(vec2(0, back)).toVar(), b = dot(c, d.xz).div(A), miss = sqrt(max(dot(c, c).sub(b.mul(b).mul(A)), 0)).toVar(), t = b.negate().sub(sqrt(max(float(r * r).sub(miss.mul(miss)), 0).div(A))).toVar(), met = select(miss.lessThan(r + soft).and(t.greaterThan(1e-5)), t, 1e9); return soft ? vec2(met, smoothstep(-soft, soft, float(r).sub(miss))) : met; };
  const look = (soft, light, tell) => vanish(solid, eye, 24, { ...at, core: { holds: p => p.y.greaterThan(9), meets: bar(soft, tell), shade: () => vec3(light), ...(soft ? { edged: true } : {}) } });
  let told = null; const even = await look(0.004, 1, ray => { told = ray; }); assert.ok(even.n > 8000 && even.mean > 0.99 && even.most < 1.002, `as bright as the room: mean ${even.mean}, most ${even.most}`); assert.ok(told.wide && told.spread, 'it is told how wide the ray is, and how much it spreads');
  const hard = await look(0, 0), soft = await look(0.008, 0), between = l => l.filter(v => v > 0.10 && v < 0.90).length, sum = l => l.reduce((a, b) => a + b, 0);
  if (process.env.SHOW) console.log('outside: even', even.mean, even.most, 'pixels at its edges', between(hard.line), between(soft.line), 'light in the row', sum(hard.line).toFixed(1), sum(soft.line).toFixed(1));
  assert.ok(between(hard.line) <= 4 && between(soft.line) >= 8, `${between(hard.line)} pixels at its hard edges, ${between(soft.line)} at its soft ones`); assert.ok(Math.abs(sum(hard.line) - sum(soft.line)) < 0.02 * sum(hard.line), `a soft edge takes as much light as a hard one: ${sum(hard.line)} and ${sum(soft.line)}`);
});

gpuTest('a solid that stands in the glass: as bright as the room it cannot be seen; its edge is as soft as it says; and what goes past it goes on in the glass behind it', async () => {
  const { dot, float, max, select, smoothstep, sqrt } = await import('three/tsl'), r = 0.03, eye = [0, 0, 0.6], solid = solidProfile({ outline: ballOutline(0.08), per: 8 }), at = { look: [0, 0, 0], warp: [], row: 135 };
  // an upright round bar in a ball; soft: over how much of its depth its edge comes in (m); most: how much of the light it stops at all
  const bar = (soft, most = 1) => ({ origin: o, dir: d }) => { const A = max(dot(d.xz, d.xz), 1e-9), b = dot(o.xz, d.xz).div(A), miss = sqrt(max(dot(o.xz, o.xz).sub(b.mul(b).mul(A)), 0)).toVar(), half = sqrt(max(float(r * r).sub(miss.mul(miss)), 0).div(A)).toVar(), from = b.negate().sub(half).toVar(); return select(miss.lessThan(r).and(from.greaterThan(1e-5)), vec3(from, smoothstep(0, soft, float(r).sub(miss)).mul(most), half.mul(2)), vec3(1e9, 0, 0)); };
  const look = (stands, light, more) => vanish(solid, eye, 24, { ...at, core: { stands, shade: () => vec3(light) }, ...more });
  const even = await look(bar(0.004), 1); assert.ok(even.n > 8000 && even.mean > 0.99 && even.most < 1.002, `as bright as the room: mean ${even.mean}, most ${even.most}`);
  const dark = await look(bar(1e-5), 0), half = await look(bar(1e-5, 0.5), 0), soft = await look(bar(0.006), 0), between = l => l.filter(v => v > 0.10 && v < 0.90).length, mid = l => l[l.length >> 1];
  // (straight through its middle: the outer skin sends back 4 % of the room's light, and so does the far one, once more through the bar)
  const F = 0.04; assert.ok(Math.abs(mid(dark.line) - F) < 0.003, `black, it leaves ${mid(dark.line)} in the middle`); assert.ok(Math.abs(mid(half.line) - (F + (1 - F) * 0.5 * (1 - F + F * 0.5))) < 0.01, `stopping half, it leaves ${mid(half.line)}`);
  if (process.env.SHOW) console.log('stands: even', even.mean, even.most, 'middle', mid(dark.line), mid(half.line), 'pixels at its edges', between(dark.line), between(soft.line)); assert.ok(between(dark.line) <= 4 && between(soft.line) >= 8, `${between(dark.line)} pixels at its hard edges, ${between(soft.line)} at its soft ones`);
  // one that reaches out of the glass behind has nothing for the rest to go on in: it stops all of it, and nothing that lies in the glass elsewhere is seen there
  const out_ = (soft, most) => ({ origin, dir }) => { const v = bar(soft, most)({ origin, dir }).toVar(); return vec3(v.xy, select(v.x.lessThan(1e8), float(0.5), float(0))); }, white = { white: [5, 5, 5], light: () => vec3(1), canes: { count: 16, rods: [{ at: 0, width: 1, depth: 0.3, thick: 0.5 }], ends: [-1, 0.001] } }, through = await look(out_(1e-5, 0.5), 0), lone = await look(out_(1e-5, 0.5), 0, white); if (process.env.SHOW) console.log('reaching out of the glass', mid(through.line), mid(lone.line));
  assert.ok(Math.abs(mid(through.line) - F) < 0.003 && Math.abs(mid(lone.line) - F) < 0.003, `reaching out of the glass behind, it leaves ${mid(through.line)} in the middle, and ${mid(lone.line)} with white at the ball's foot`);
  const glass = core => createGlass({ field: createTurnedField(gpu.renderer).set(solid).bake(), optics: { pass: () => vec3(1), glow: () => vec3(0) }, surroundings: () => vec3(1), light: () => vec3(0), core });
  assert.throws(() => glass({ holds: p => p.x.greaterThan(0), stands: bar(0.004), shade: () => vec3(0) }), /one of them/); assert.throws(() => glass({ shade: () => vec3(0) }), /one of them/);
});

gpuTest('seeds: no place likelier than another, also below the origin, where they stood in rows; as many as are asked for; and drawn out the way they are told', async () => {
  // a ball of clear glass that hangs below the origin, in even light, seen from the side: what is dark in it is a bubble's edge. dark: how dark each pixel is; rows: the share of the picture's rows (and of its columns) across the ball's middle that have any of it
  const { renderer, THREE } = gpu, a = 0.05, W = 480, H_ = 480, eye = [0, -0.6, 1.4], fov = 3.4, h = THREE.DataUtils.fromHalfFloat, field = createTurnedField(renderer).set(solidProfile({ outline: ballOutline(a, -0.6), per: 8 })).bake();
  const see = async seeds => { const g = createGlass({ field, optics: { pass: () => vec3(1), glow: () => vec3(0) }, surroundings: () => vec3(1), light: () => vec3(0), samples: 1, seeds: { size: [0.0004, 0.0004], every: 0.010, ...seeds } }), cam = new THREE.PerspectiveCamera(fov, W / H_, 0.01, 9), scene = new THREE.Scene(), rt = new THREE.RenderTarget(W, H_, { type: THREE.HalfFloatType });
    cam.position.set(...eye); cam.lookAt(0, -0.6, 0); cam.updateMatrixWorld(); scene.add(g.mesh); renderer.setClearColor(0, 0); renderer.setRenderTarget(rt); renderer.render(scene, cam); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H_); renderer.setRenderTarget(null); rt.dispose();
    const dark = Array.from({ length: H_ }, (_, j) => Float32Array.from({ length: W }, (_, i) => Math.max(1 - h(px[4 * (j * W + i)]), 0))), from = 130, to = 350, any = f => { let n = 0; for (let k = from; k < to; k++) { for (let q = from; q < to; q++) if (f(k, q) > 0.2) { n++; break; } } return n / (to - from); };   // (the middle: past it the ball bends the lattice)
    let sum = 0, right = 0, up = 0, both = 0; for (let j = from; j < to; j++) for (let i = from; i < to; i++) { const v = dark[j][i]; sum += v; both += v * v; right += v * dark[j][i + 6]; up += v * dark[j + 6][i]; }
    return { sum, rows: any((k, q) => dark[k][q]), columns: any((k, q) => dark[q][k]), right: right / both, up: up / both }; };
  // (a bubble is 5 pixels wide, a cube of the lattice 58, and the ball ten cubes thick: with one place for all of them no more than six rows in ten had any, though the ball, a lens, spreads them)
  const all = await see({}), half = await see({ share: () => 0.5 }), none = await see({ share: () => 0 }), long = await see({ size: [0.0002, 0.0002], share: () => 1, drawn: () => 8 }), round = await see({ size: [0.0002, 0.0002] }); field.dispose();
  if (process.env.SHOW) console.log('seeds:', { all, half, none, long, round });
  assert.ok(all.rows > 0.7 && all.columns > 0.7, `bubbles in ${all.rows} of the rows and ${all.columns} of the columns`); assert.ok(Math.abs(half.sum / all.sum - 0.5) < 0.12 && none.sum < all.sum * 0.01, `half as many are ${half.sum / all.sum} of all, and none ${none.sum / all.sum}`);
  assert.ok(long.right > long.up * 2 && Math.abs(round.right - round.up) < 0.1, `drawn out round the axis: alike 6 pixels to the side ${long.right}, up ${long.up}; round: ${round.right}, ${round.up}`);
});

gpuTest('seeds: in a thin wall none is cut by the skin: each is as round as it is drawn, and no larger than there is room for', async () => {
  // a ball blown so thin that most of its bubbles would reach out of the glass, of glass that bends no light, before even light. round: how much longer than wide each patch of dark is that touches no other
  const { renderer, THREE } = gpu, a = 0.05, W = 900, h = THREE.DataUtils.fromHalfFloat, field = createTurnedField(renderer).set(wallProfile({ centre: Array.from({ length: 61 }, (_, i) => { const t = -Math.PI / 2 + i / 60 * Math.PI * 0.92; return [i ? a * Math.cos(t) : 0, a * Math.sin(t), 0.0020]; }), per: 8 })).bake();
  const g = createGlass({ field, optics: { pass: () => vec3(1), glow: () => vec3(0) }, surroundings: () => vec3(1), light: () => vec3(0), samples: 1, bounces: 6, ior: 1.0001, seeds: { size: [0.0008, 0.0008], every: 0.0056, share: () => 0.9 } }), cam = new THREE.PerspectiveCamera(2.6, 1, 0.01, 9), scene = new THREE.Scene(), rt = new THREE.RenderTarget(W, W, { type: THREE.HalfFloatType }); cam.position.set(0, 0, 1.4); cam.lookAt(0, 0, 0); cam.updateMatrixWorld(); scene.add(g.mesh);
  renderer.setClearColor(0, 0); renderer.setRenderTarget(rt); renderer.render(scene, cam); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, W); renderer.setRenderTarget(null); rt.dispose(); g.material.dispose(); field.dispose();
  const dark = Float32Array.from({ length: W * W }, (_, i) => Math.max(1 - h(px[4 * i]), 0)), seen = new Uint8Array(W * W), found = []; for (let i = 0; i < W * W; i++) if (dark[i] > 0.10 && !seen[i]) { const todo = [i], all = []; seen[i] = 1; while (todo.length) { const k = todo.pop(); all.push(k); for (const n of [k - 1, k + 1, k - W, k + W, k - W - 1, k - W + 1, k + W - 1, k + W + 1]) if (n >= 0 && n < W * W && !seen[n] && dark[n] > 0.10) { seen[n] = 1; todo.push(n); } } if (all.length > 60) found.push(all); }
  const round = found.map(all => { const x = all.map(k => k % W), y = all.map(k => Math.floor(k / W)), size = [x, y].map(v => Math.max(...v) - Math.min(...v) + 1), n = all.length, c = [x, y].map(v => v.reduce((p, q) => p + q, 0) / n), at = Math.hypot(c[0] - W / 2, c[1] - W / 2) / W; const [xx, xy, yy] = [[x, x], [x, y], [y, y]].map(([p, q], k) => p.reduce((v, _, i) => v + (p[i] - c[[0, 0, 1][k]]) * (q[i] - c[[0, 1, 1][k]]), 0) / n), t = (xx + yy) / 2, d = Math.sqrt(((xx - yy) / 2) ** 2 + xy * xy); return { at, wide: Math.max(...size), long: Math.sqrt((t + d) / Math.max(t - d, 1e-9)) }; }).filter(b => b.at < 0.42), one = round.filter(b => b.wide < 26).map(b => b.long).sort((p, q) => q - p);
  if (process.env.SHOW) console.log(round.length, 'patches, of which single:', one.length, 'the longest, for its width:', one.slice(0, 8).map(v => v.toFixed(2)).join(' ')); assert.ok(one.length > 25, `${one.length} bubbles`); assert.ok(one[0] < 1.2, `${one.filter(v => v >= 1.2).length} of ${one.length} are not round: ${one[0].toFixed(2)} times as long as wide`);
});

gpuTest('seeds: every bubble is there, whole and where it is, in how few pieces soever the way through the glass is taken, as the glass turns, and drawn out too', async () => {
  // a ball of glass that bends no light, in even light, so that each bubble can be looked for where the lattice's own numbers put it. How dark it is round there is as much for each of them, as they are all of one size
  const { renderer, THREE } = gpu, a = 0.05, W = 720, E = 0.0056, SIZE = 0.0003, SHARE = 0.12, h = THREE.DataUtils.fromHalfFloat, field = createTurnedField(renderer).set(solidProfile({ outline: ballOutline(a), per: 8 })).bake();
  const hash = n => { const u = Math.imul(n >>> 0, 747796405) + 2891336453 >>> 0, w = Math.imul((u >>> (u >>> 28) + 4 ^ u) >>> 0, 277803737) >>> 0; return (w >>> 22 ^ w) >>> 0; }, cam = new THREE.PerspectiveCamera(4.6, 1, 0.01, 9); cam.position.set(0, 0.02, 1.4); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
  const see = async (pieces, turn, drawn, share = SHARE) => { const g = createGlass({ field, optics: { pass: () => vec3(1), glow: () => vec3(0) }, surroundings: () => vec3(1), light: () => vec3(0), samples: 1, bounces: 6, ior: 1.0001, pieces, seeds: { size: [SIZE, SIZE], every: E, share: () => share, ...(drawn > 1 && { drawn: () => drawn, rise: 0.2 }) } }), scene = new THREE.Scene(), rt = new THREE.RenderTarget(W, W, { type: THREE.HalfFloatType }); g.U.turn.value = turn; scene.add(g.mesh);
    renderer.setClearColor(0, 0); renderer.setRenderTarget(rt); renderer.render(scene, cam); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, W); renderer.setRenderTarget(null); rt.dispose(); g.material.dispose(); return Float32Array.from({ length: W * W }, (_, i) => Math.max(1 - h(px[4 * i]), 0)); };
  const places = (turn, share = SHARE, within = a - 0.004) => { const room = Math.min(SIZE * 1.4 / E, 0.4), K = Math.ceil(a / E), at = []; for (let x = -K; x < K; x++) for (let y = -K; y < K; y++) for (let z = -K; z < K; z++) {
    const id = (x + 512) + (y + 512) * 1024 + (z + 512) * 1048576, r = hash(id + 2 ** 30), c = [x, y, z].map((q, i) => (q + ((r >>> [0, 10, 22][i] & 1023) + 0.5) / 1024 * (1 - 2 * room) + room) * E); if (hash(id) / 2 ** 32 >= share || Math.hypot(...c) > within) continue;
    const ct = Math.cos(turn), st = Math.sin(turn), p = new THREE.Vector3(c[0] * ct - c[2] * st, c[1], c[2] * ct + c[0] * st).project(cam); at.push([(p.x * 0.5 + 0.5) * W - 0.5, (0.5 - p.y * 0.5) * W - 0.5]); } return at; };
  let whole = 0; for (const [pieces, turn, drawn] of [[24, 0, 1], [10, 0, 1], [3, 0, 1], [10, 0.9, 1], [4, 2.2, 1], [10, 0.9, 6], [4, 2.2, 6], [10, 0.9, 200]]) {
    const dark = await see(pieces, turn, drawn), at = places(turn);
    // (those that stand alone before the eye: no other within a dozen pixels)
    const alone = at.filter((p, i) => at.every((q, k) => k === i || Math.hypot(p[0] - q[0], p[1] - q[1]) > 13)), sums = alone.map(([x, y]) => { let v = 0; for (let j = -5; j <= 5; j++) for (let i = -5; i <= 5; i++) v += dark[(Math.round(y) + j) * W + Math.round(x) + i]; return v; }).sort((p, q) => p - q), half = sums[sums.length >> 1];
    // (each round one as dark as the most of them are in the first picture; drawn out, turned to the eye more or less, they differ)
    whole ||= half; const least = drawn > 1 ? 0.25 : 0.7, gone = sums.filter(v => v < whole * least).length; if (process.env.SHOW) console.log(pieces, 'pieces, turned by', turn, 'drawn out', drawn, 'times:', alone.length, 'stand alone, of', at.length, '; half of them darker than', half.toFixed(2), 'the least', sums[0].toFixed(2), '; missing or cut:', gone);
    assert.ok(whole > 3 && alone.length > 80); assert.equal(gone, 0, `${gone} of ${alone.length} bubbles missing or cut, in ${pieces} pieces, turned by ${turn}, drawn out ${drawn} times`);
  }
  // Drawn out, none has lost an end: what is dark of it reaches as far to the one side of its middle as to the other. lean: the third moment along its length, by the second. (Fewer of them, so that most stand alone, looked at from 48 sides)
  const leans = [], TURN = 0.13; for (let k = 0; k < 48; k++) { const turn = k * TURN, dark = await see(10, turn, 6, 0.025), at = places(turn, 0.025), all = places(turn, 0.025, a + 0.003);
    for (const [x, y] of at.filter(p => Math.hypot(p[0] - W / 2, p[1] - W / 2) < W * 0.4 && all.filter(q => Math.hypot(p[0] - q[0], p[1] - q[1]) < 40).length === 1)) { const P = []; for (let j = -19; j <= 19; j++) for (let i = -19; i <= 19; i++) { const v = dark[(Math.round(y) + j) * W + Math.round(x) + i]; if (v > 0.06) P.push([i, j, v]); }
      const m = P.reduce((q, p) => q + p[2], 0), c = [0, 1].map(k => P.reduce((q, p) => q + p[k] * p[2], 0) / m), [xx, xy, yy] = [[0, 0], [0, 1], [1, 1]].map(([k, l]) => P.reduce((q, p) => q + (p[k] - c[k]) * (p[l] - c[l]) * p[2], 0) / m), an = Math.atan2(2 * xy, xx - yy) / 2, t = P.map(p => [(p[0] - c[0]) * Math.cos(an) + (p[1] - c[1]) * Math.sin(an), p[2]]), [m2, m3] = [2, 3].map(e => t.reduce((q, [u, v]) => q + u ** e * v, 0) / m); leans.push(Math.abs(m3) / m2 ** 1.5); } }
  leans.sort((p, q) => q - p); if (process.env.SHOW) console.log(leans.length, 'drawn out six times and quite alone; the most lopsided:', leans.slice(0, 8).map(v => v.toFixed(2)).join(' ')); assert.ok(leans.length > 400 && leans[0] < 0.4, `${leans.filter(v => v >= 0.4).length} of ${leans.length} bubbles have lost an end: ${leans[0]}`);
  field.dispose();
});

// glasses that take in every colour alike, so that only the book-keeping is tried: a black body is 1
const grey = { clear: 4, cobalt: 9000, orange: 6000, black: 1e9 }, greyOptics = tsl => ({ pass: (g, l) => tsl.exp(tsl.float(l).mul(-grey[g])).toVec3(), glow: (g, l) => tsl.float(1).sub(tsl.exp(tsl.float(l).mul(-grey[g]))).toVec3() });
const CANES = { count: 16, rods: [{ at: 0, width: 0.24, depth: 0.63, thick: 0.24 }, { at: 0.42, width: 0.05, depth: 0.70, thick: 0.10 }], twist: () => 0 };
gpuTest('hot glass in an oven at its own heat cannot be seen, white canes, a white veil and copper chips neither', async () => {
  const optics = greyOptics(await import('three/tsl')), warm = { optics, light: () => vec3(1), hot: 1 }, coats = [{ glass: 'cobalt', from: 0.30, to: 0.42, strength: 0.26 }];
  const pieces = { plain: { coats }, canes: { coats, canes: CANES }, 'canes side by side with the colour': { coats: [{ glass: 'cobalt', from: 0.50, to: 0.62, strength: 0.26 }], canes: { count: 16, rods: [{ at: 0, width: 0.24, depth: 0.56, thick: 0.30, lens: 1 }, { at: 0.42, width: 0.05, depth: 0.56, thick: 0.20, lens: 1, missing: 0.3 }] } }, veil: { coats: [{ glass: 'orange', from: 0.20, to: 0.44, strength: 0.16 }, { glass: 'orange', from: 0.62, to: 0.82, strength: 0.19 }], veil: { from: 0.46, to: 0.60, strength: 3200 } },
    chips: { coats, flecks: [{ depth: 0.9, around: 74, along: 0.0072, size: [0.001, 0.002], share: 0.6, tilt: 0.2, colour: [0.5, 0.4, 0.3], shine: 0.6, soft: 0.3, body: [0.4, 0.3, 0.2] }] },
    goldstone: { coats, flecks: [{ depth: 0.9, around: 74, along: 0.0072, size: [0.001, 0.002], share: 0.6, tilt: 0.6, colour: [0.5, 0.4, 0.3], shine: 0.6, soft: 0.05, body: [0.4, 0.3, 0.2], grain: 0.0002 }] },
    'a crowd of plates': { coats, flecks: [{ depth: 0.9, around: 2048, along: 0.00024, size: [0.00012, 0.00022], within: ({ s }) => s.mul(90).sin().mul(0.5).add(0.5), tilt: 0.2, colour: [0.5, 0.4, 0.3], shine: 0.6, soft: 0.05, body: [0.4, 0.3, 0.2] }] },
    'torn leaf': { coats, flecks: [{ depth: 0.9, around: 160, along: 0.003, within: ({ s }) => s.mul(90).sin().mul(0.5).add(0.5), torn: () => vec3(2, 1.3, 1), tilt: 0.1, colour: [0.5, 0.4, 0.3], shine: 0.6, soft: 0.05, body: [0.4, 0.3, 0.2] }] },
    // (what comes to it from outside is thrown out again without being followed through the skin: so it has a sum of its own to get right)
    'torn leaf on the very skin': { coats, flecks: [{ depth: 0.002, around: 160, along: 0.003, within: ({ s }) => s.mul(90).sin().mul(0.5).add(0.5), torn: () => vec3(2, 1.3, 1), tilt: 0.1, colour: [0.9, 0.9, 0.9], shine: 1, soft: 0.05, body: [0.02, 0.02, 0.02] }] } };
  for (const [name, more] of Object.entries(pieces)) { const r = await vanish(bowl, [0, 0.3, 0.55], 24, { ...warm, ...more }); if (process.env.SHOW) console.log(name, r.mean.toFixed(4), r.most.toFixed(4)); assert.ok(r.n > 8000); assert.ok(Math.abs(r.mean - 1) < 0.02 && r.most < 1.03, `${name}: mean ${r.mean.toFixed(3)}, most ${r.most.toFixed(3)}`); }
});

// (the test above holds for a metal of any colour, black too: what it does not throw back it glows. A crowd of plates did throw back nothing, and it did not notice)
gpuTest('metal under the skin throws back light of its own colour: single flecks, a crowd of plates near by and far off, and leaf', async () => {
  // a ball's shell from outside, straight before the eye, all metal just under its skin. Of light that is 1 all round: what the skin turns back, and what comes back off the metal and out, some of that only at the second or third time
  const { float } = await import('three/tsl'), T = 0.005, r = 0.1, W = 240, F = ((1.52 - 1) / (1.52 + 1)) ** 2, colour = [0.9, 0.5, 0.2], shine = 0.8;
  const wall = wallProfile({ centre: Array.from({ length: 61 }, (_, i) => { const a = -Math.PI / 2 + i / 60 * Math.PI * 0.62; return [i ? r * Math.cos(a) : 0, r * Math.sin(a), T]; }), per: 8 });
  const metal = { depth: 0.9, tilt: 0, soft: 0, colour, shine }, crowd = { ...metal, within: () => float(1) };
  // (the single one is 24 mm across, in the middle of its place or up to 7 mm beside it: the view, 3 mm wide, lies within it)
  for (const [name, fleck, wide] of [['one fleck', { ...metal, around: 18, along: Math.PI / 2 * r / 3.5, size: [0.05, 0.05], share: 1 }, 0.0015], ['plates, one by one', { ...crowd, around: 512, along: 0.0012, size: [0.01, 0.01] }, 0.02], ['plates, by the hundred', { ...crowd, around: 8192, along: 0.000075, size: [0.001, 0.001] }, 0.02], ['plates, three deep', { ...crowd, around: 2048, along: 0.0003, size: [0.004, 0.004], layers: 3 }, 0.02], ['leaf, whole as it was laid', { ...crowd, around: 64, along: 0.004, torn: () => vec3(1, 1, 1) }, 0.02]])
    for (const of of [0, 1, 2]) {
      const { line } = await vanish(wall, [0, 0, 0.6], 24, { look: [0, 0, 0], fov: 2 * Math.atan(wide / 0.5 * 135 / 240) * 180 / Math.PI, size: [W, 135], row: 67, of, warp: [], flecks: [fleck] }), R = colour[of] * shine, sure = F + (1 - F) ** 2 * R / (1 - F * R), got = line.slice(W / 2 - 20, W / 2 + 20).sort((a, b) => a - b)[20];
      if (process.env.SHOW) console.log(name, of, got.toFixed(3), sure.toFixed(3)); assert.ok(Math.abs(got - sure) < 0.02, `${name}: ${got.toFixed(3)} of colour ${of}, for ${sure.toFixed(3)}`);
    }
});

gpuTest('a crowd of plates flashes with a small lamp as often, and on the whole as brightly, as its plates do one by one when each mirrored ray is followed: near by, far off, from behind the wall, and with a light that has a direction only', async () => {
  const { float, dot, length, select, uniform } = await import('three/tsl'), T = 0.005, r = 0.1, at = [0.26, 0.10, 0.90], R = 0.07, W = 400, HH = 225, wide = 0.030;
  const wall = wallProfile({ centre: Array.from({ length: 61 }, (_, i) => { const a = -Math.PI / 2 + i / 60 * Math.PI * 0.62; return [i ? r * Math.cos(a) : 0, r * Math.sin(a), T]; }), per: 8 });
  const lit = ({ origin, dir }) => { const to = vec3(...at).sub(origin).toVar(), t = dot(to, dir); return vec3(select(t.greaterThan(0).and(length(to.sub(dir.mul(t))).lessThan(R)), float(1), float(0))); }, dark = () => vec3(0), away = Math.hypot(at[0], at[1], at[2] - r), sun = uniform(new gpu.THREE.Vector3(at[0] / away, at[1] / away, (at[2] - r) / away));
  // (all of them metal and as many as there is room for; the seen part of the wall holds some 9000 of them, one by one)
  const plates = { depth: 0.95, tilt: 0.2, soft: 0, colour: [1, 1, 1], shine: 1, within: () => float(1) }, near = { ...plates, around: 4096, along: 0.00016, size: [0.0002, 0.0002] }, fine = { ...plates, around: 32768, along: 0.00002, size: [0.00003, 0.00003] }, lamp = [{ at, r: R, radiance: () => vec3(1) }], look = { look: [0, 0, 0.1], fov: 2 * Math.atan(wide / 2 / 0.5 * HH / W) * 180 / Math.PI, size: [W, HH], warp: [] };
  const seen = async (flecks, surroundings, eye = [0, 0, 0.6]) => (await vanish(wall, eye, 24, { ...look, surroundings, flecks: [flecks] })).mean, one = await seen(near, lit);
  for (const [name, got] of [['plate by plate', await seen({ ...near, sparks: lamp }, dark)], ['by the hundred', await seen({ ...fine, sparks: lamp }, dark)], ['a direction', await seen({ ...near, sparks: [{ way: sun, half: R / away, radiance: () => vec3(1) }] }, dark)]]) { if (process.env.SHOW) console.log(name, got.toFixed(5), 'followed ray by ray', one.toFixed(5)); assert.ok(Math.abs(got / one - 1) < 0.15, `${name}: ${got} for ${one}`); }
  // (leaf is one sheet, wrinkled anyhow: what its wrinkles throw to the eye of that lamp is reckoned from how they lean. Near by, where each is seen, and from so far that a look takes in several. What the glass's own skin mirrors of the lamp, as black leaf shows it, is no part of that)
  const leaf = { depth: 0.95, tilt: 0.2, soft: 0, colour: [1, 1, 1], shine: 1, within: () => float(1), torn: () => vec3(1, 1, 1), around: 256, along: 0.0025 };
  for (const [name, from] of [['near by', [0, 0, 0.6]], ['far off', [0, 0, 1.6]]]) { const near_ = { ...look, fov: from[2] > 1 ? 2 * Math.atan(wide / 2 / 1.5 * HH / W) * 180 / Math.PI : look.fov }, mean = async (more, surroundings) => (await vanish(wall, from, 24, { ...near_, surroundings, flecks: [{ ...leaf, ...more }] })).mean, got = await mean({ sparks: lamp }, dark), one_ = await mean({}, lit) - await mean({ shine: 0 }, lit); if (process.env.SHOW) console.log('leaf,', name, got.toFixed(5), 'followed ray by ray', one_.toFixed(5)); assert.ok(Math.abs(got / one_ - 1) < 0.15, `leaf, ${name}: ${got} for ${one_}`); }
  assert.throws(() => createGlass({ field: createTurnedField(gpu.renderer), optics: { pass: () => vec3(1), glow: () => vec3(0) }, surroundings: dark, light: dark, flecks: [{ ...near, burns: 3 }] }), /`burns`.*is for metal with `sparks`/);
});

// (black leaf, whole, close under the outer skin, and white canes laid over it, which lie a little deeper than its depth says: seen straight on, in light that is 1)
gpuTest('metal that was on the glass before the canes hides none of them, and what lies between them it hides', async () => {
  const { float } = await import('three/tsl'), wall = wallProfile({ centre: Array.from({ length: 61 }, (_, i) => { const a = -Math.PI / 2 + i / 60 * Math.PI * 0.62; return [i ? 0.1 * Math.cos(a) : 0, 0.1 * Math.sin(a), 0.005]; }), per: 8 }), W = 480;
  const black = { depth: 0.02, tilt: 0, soft: 0, colour: [0, 0, 0], shine: 0, within: () => float(1), torn: () => vec3(1, 1, 1), around: 256, along: 0.0025 }, canes = { count: 96, rods: [{ at: 0, width: 0.36, depth: 0.25, thick: 0.3, uneven: 0.3, stray: 0.2 }] };
  const line = async flecks => (await vanish(wall, [0, 0, 0.6], 24, { look: [0, 0, 0], fov: 2 * Math.atan(0.03 / 0.5 * 135 / 240) * 180 / Math.PI, size: [W, 270], row: 135, ior: 1.0001, warp: [], light: () => vec3(1), surroundings: () => vec3(0.5), canes, flecks })).line;
  const none = await line([]), over = await line([black]), under = await line([{ ...black, under: true }]), W0 = Math.max(...none), whole = (l, from) => l.reduce((q, v) => q + (v - from) / (W0 - from), 0) / l.length;
  // (with no leaf the canes of the near wall are seen and between them those of the far one, which the leaf hides: so of the picture's width the near ones take c, where both together take 1 - (1 - c)^2)
  const both = whole(none, 0.5), near = whole(under, 0), sure = 1 - Math.sqrt(1 - both); let stray = 0; for (let x = 1; x < W - 1; x++) if (Math.max(...[-1, 0, 1].map(d => under[x + d])) - Math.min(...[-1, 0, 1].map(d => under[x + d])) < 0.1) stray = Math.max(stray, Math.min(under[x], Math.abs(under[x] - none[x])));   // (but for the canes' edges)
  if (process.env.SHOW) console.log('white', W0.toFixed(3), 'leaf over all of it', Math.max(...over).toFixed(3), 'canes over the leaf', near.toFixed(3), 'should be', sure.toFixed(3), 'neither white nor black', stray.toFixed(3)); assert.ok(Math.max(...over) < 0.02, `whole leaf over all of it lets ${Math.max(...over)} by`); assert.ok(Math.abs(near - sure) < 0.05, `canes take up ${near.toFixed(3)} of it, for ${sure.toFixed(3)}`); assert.ok(stray < 0.02, `neither cane nor leaf: ${stray.toFixed(3)}`);
  assert.throws(() => createGlass({ field: createTurnedField(gpu.renderer), optics: { pass: () => vec3(1), glow: () => vec3(0) }, surroundings: () => vec3(0), light: () => vec3(0), flecks: [{ ...black, under: true }] }), /in glass that has canes/);
});

// (black leaf in glass that bends nothing, and so many times as wide and as long as when it was laid on: of each wall it hides one part in that many times that many. Seen through two walls, below the lip of either, by the light behind)
gpuTest('leaf that has torn hides as much as there was of it, near by and far off, on the glass and in the light under it, and the light under it knows plates too', async () => {
  const { float, texture, vec4 } = await import('three/tsl'), { renderer, THREE } = gpu, r = 0.1, wall = wallProfile({ centre: Array.from({ length: 61 }, (_, i) => { const a = -Math.PI / 2 + i / 60 * Math.PI * 0.62; return [i ? r * Math.cos(a) : 0, r * Math.sin(a), 0.005]; }), per: 8 });
  const black = { depth: 0.9, tilt: 0.1, soft: 0, colour: [0, 0, 0], shine: 0, within: () => float(1) }, leaf = (x, y, more) => ({ ...black, around: 240, along: 0.003, torn: () => vec3(x, y, 1), ...more });
  for (const [x, y, more = {}] of [[1, 1], [1.5, 1], [2, 1.5], [3.5, 1.2], [1, 1, { larger: 0.62 }], [2, 1.5, { larger: 0.62 }], [1, 1, { lost: 0.3 }], [1.5, 1, { larger: 0.62, lost: 0.1 }]]) for (const size of [[480, 270], [48, 27]]) {
    const { mean } = await vanish(wall, [0, 0, 0.6], 24, { look: [0, 0, 0], fov: 2 * Math.atan(0.024 / 0.5) * 180 / Math.PI, size, ior: 1.0001, warp: [], flecks: [leaf(x, y, more)] }), sure = (1 - (1 - (more.lost ?? 0)) / (x * y)) ** 2;
    if (process.env.SHOW) console.log(`drawn out ${x} by ${y}, ${size[0]} wide: ${mean.toFixed(3)} comes through, ${sure.toFixed(3)} would`); assert.ok(Math.abs(mean - sure) < 0.025, `drawn out ${x} by ${y} ${JSON.stringify(more)}, ${size[0]} wide: ${mean.toFixed(3)} comes through, for ${sure.toFixed(3)}`);
  }
  // (what comes through the bowl to the ground, against what does with nothing in it: some of it has crossed one wall, some two)
  const field = createTurnedField(renderer).set(bowl).bake(), N = 128, rt = new THREE.RenderTarget(N, N, { type: THREE.HalfFloatType }), quad = new THREE.QuadMesh(new THREE.MeshBasicNodeMaterial()), h = THREE.DataUtils.fromHalfFloat, plain = { pass: () => vec3(1), glow: () => vec3(0) };
  const lands = async flecks => { const glass = createGlass({ field, optics: plain, surroundings: () => vec3(0), light: () => vec3(0), flecks }), c = createGlassCaustics(renderer, { glass, size: 0.8, res: N, sources: [{ name: 'lamp', points: [[0.05, 2, 0]] }] }).trace().update(0.3); quad.material.fragmentNode = vec4(texture(c.texture).level(0).rgb, 1); quad.material.needsUpdate = true; renderer.setRenderTarget(rt); quad.render(renderer); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, N, N); renderer.setRenderTarget(null); c.dispose(); let sum = 0; for (let i = 0; i < N * N; i++) sum += h(px[4 * i]) / N / N; return sum; };
  const none = await lands([]), all = await lands([leaf(1, 1)]), half = await lands([leaf(2, 1)]), gone = await lands([leaf(1, 1, { lost: 0.5 })]), plates = await lands([{ ...black, around: 512, along: 0.0002, size: [0.0002, 0.0002], share: 0.5 }]), share = v => (v - all) / (none - all);
  if (process.env.SHOW) console.log('on the ground, of what lands with none:', 'half torn', share(half).toFixed(3), 'plates', share(plates).toFixed(3)); assert.ok(none - all > 0.02, `whole leaf lets nothing through: ${none} without, ${all} with`); assert.ok(share(half) > 0.25 - 1e-3 && share(half) < 0.5 + 1e-3, `half of each wall is open: ${share(half)}`); assert.ok(Math.abs(share(gone) - share(half)) < 0.01, `and as much with half of it lost: ${share(gone)}`);   // (from a quarter, if all of it crossed two walls, to a half, if one: a lamp high over an open bowl shines through one)
  // (0.2 mm squares, every second place filled, in places 0.2 mm high and as wide as a 512th of the way round: over the bowl's wall, 40 to 150 mm from its axis, a twentieth to a fifth of it)
  assert.ok(share(plates) > 0.75 && share(plates) < 0.98, `plates cast a shadow: ${share(plates)}`); assert.throws(() => createGlassCaustics(renderer, { glass: createGlass({ field, optics: plain, surroundings: () => vec3(0), light: () => vec3(0), flecks: [{ depth: 0.9, around: 74, along: 0.0072, size: [0.001, 0.002], share: 0.6, tilt: 0.2, colour: [1, 1, 1] }] }), sources: [{ name: 'lamp', points: [[0, 2, 0]] }] }), /what single flecks cast/);
  assert.throws(() => createGlass({ field, optics: plain, surroundings: () => vec3(0), light: () => vec3(0), flecks: [{ ...leaf(1, 1), size: [1, 1] }] }), /it has no `size`/); assert.throws(() => createGlass({ field, optics: plain, surroundings: () => vec3(0), light: () => vec3(0), flecks: [{ ...black, around: 512, along: 0.0002, size: [0.0002, 0.0002], lost: 0.1 }] }), /for leaf that is `torn`/); rt.dispose(); field.dispose();
});

// Light sent straight at a wall with one white rod in it and a coat beyond, followed one path at a time: what comes back through the
// same skin, and what the coat keeps. By Helmholtz and Kirchhoff that is what a viewer sees of light on the wall, and of the wall's glow.
// (coat.gap: how wide, m, it is missing over each rod. x0: where across the rod, in its half widths; or `anywhere`)
// (`lens`: how much of its white is there where it is `flat` as deep as in its middle)
const thins = (flat, lens) => (lens <= 1 ? 1 - lens + lens * flat : flat ** lens);
function counted(rod, x0, { H, repeat, coat, S = 20000, N = 4000 }) {
  const n = 1.52, free = 0.75 / S; let s = 7; const rnd = () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const F = c => { const s2 = n * n * (1 - c * c); if (s2 >= 1) return 1; const t = Math.sqrt(1 - s2), a = (n * c - t) / (n * c + t), b = (c - n * t) / (c + n * t); return (a * a + b * b) / 2; }, hw = rod.width / 2 * repeat, hh = rod.thick / 2 * H, mid = rod.depth * H, F0 = ((n - 1) / (n + 1)) ** 2;
  let back = 0, through = 0, straight = 0;   // (straight: of what gets through, the share that met no white on its way)
  for (let k = 0; k < N; k++) { let met = false; let x = x0 === 'anywhere' ? (k + 0.5) / N * repeat : x0 * hw, y = H, dx = 0, dy = -1, l = 0;
    for (let i = 0; i < 20000 && l * coat.k < 12; i++) { const at = (X, Y) => { const X1 = X - Math.round(X / repeat) * repeat; return (X1 / hw) ** 2 + ((Y - mid) / hh) ** 2 < 1; }, white = at(x, y), X1 = Math.abs(x - Math.round(x / repeat) * repeat);
      let go = white ? -Math.log(1 - rnd()) * free : Math.min(4e-4, Math.max(Math.hypot(Math.max(X1 - hw, 0), Math.max(Math.abs(y - mid) - hh, 0)), 1.2e-5)), to = y + dy * go, skin = 0; if (to <= 0) { go = -y / dy; skin = -1; } else if (to >= H) { go = (H - y) / dy; skin = 1; } to = y + dy * go;
      const lo = Math.max(Math.min(y, to), coat.from * H), hi = Math.min(Math.max(y, to), coat.to * H); if (hi > lo && !white && !(X1 < (coat.gap ?? 0) / 2)) l += (hi - lo) / Math.max(Math.abs(dy), 1e-9); x += dx * go; y = to;
      if (skin) { y = skin < 0 ? 1e-9 : H - 1e-9; if (rnd() < F(Math.abs(dy))) dy = -dy; else { const w = (1 - F0) * Math.exp(-l * coat.k); if (skin > 0) back += w; else { through += w; if (!met) straight += w; } break; } }
      else if (white && at(x, y) && !(rod.lens && rnd() > thins(Math.sqrt(1 - ((x - Math.round(x / repeat) * repeat) / hw) ** 2), rod.lens))) { met = true; const z = 2 * rnd() - 1; dx = Math.sqrt(1 - z * z) * Math.cos(TAU * rnd()); dy = z; } } }
  return { back: back / N, through: through / N, straight: straight / N, kept: 1 - F0 - (back + through) / N };
}
gpuTest('white canes in a coloured wall: what they send back, and how they glow, against light paths counted one by one', async () => {
  const optics = greyOptics(await import('three/tsl')), T = 0.005, r = 0.1, away = 0.6, W = 240, repeat = TAU * r / 16, k = 9000 * 0.26;
  // a ball's shell from outside, a cane straight ahead up its side with the coat beyond it (counted from the other skin: 1 - w)
  const wall = wallProfile({ centre: Array.from({ length: 61 }, (_, i) => { const a = -Math.PI / 2 + i / 60 * Math.PI * 0.62; return [i ? r * Math.cos(a) : 0, r * Math.sin(a), T]; }), per: 8 });
  const shot = { look: [0, 0, 0], fov: 2 * Math.atan(0.04 * 135 / 240) * 180 / Math.PI, size: [W, 135], row: 67, warp: [], optics, coats: [{ glass: 'cobalt', from: 0.58, to: 0.70, strength: 0.26 }], surroundings: () => vec3(0), white: [1, 1, 1] };
  for (const [name, width, thick] of [['a broad cane', 0.24, 0.24], ['a flat thread', 0.05, 0.10], ['a round thread', 0.05, 0.24]]) {
    const rod = { at: 0, width, depth: 0.37, thick }, more = { ...shot, canes: { count: 16, rods: [rod] } }, eye = [0, 0, away];
    const lit = (await vanish(wall, eye, 24, { ...more, light: () => vec3(1) })).line, hot = (await vanish(wall, eye, 24, { ...more, hot: 1 })).line;
    for (const x of [0, 0.5, 0.8]) {
      const c = counted({ ...rod, depth: 1 - rod.depth }, x, { H: T, repeat, coat: { from: 0.30, to: 0.42, k } }), i = Math.round(W / 2 - 0.5 + x * width / 2 * repeat / (away - r - T / 2) / 0.04 * W / 2), sends = lit[i], glows = hot[i];
      assert.ok(Math.abs(sends - c.back) < 0.04, `${name}, ${x} of the way to its edge: sends back ${sends.toFixed(3)}, counted ${c.back.toFixed(3)}`); assert.ok(Math.abs(glows - c.kept) < 0.04, `${name}, ${x} of the way to its edge: glows ${glows.toFixed(3)}, counted ${c.kept.toFixed(3)}`);
      const j = Math.round(W / 2 - 0.5 - x * width / 2 * repeat / (away - r - T / 2) / 0.04 * W / 2); assert.ok(Math.abs(lit[j] - sends) < 0.03 && Math.abs(hot[j] - glows) < 0.03, `${name}, as far the other way: sends back ${lit[j].toFixed(3)} against ${sends.toFixed(3)}, glows ${hot[j].toFixed(3)} against ${glows.toFixed(3)}`);   // (its left side is its right side's mirror image)
      if (process.env.SHOW) console.log(name, x, 'sends back', sends.toFixed(3), 'counted', c.back.toFixed(3), '| glows', glows.toFixed(3), 'counted', c.kept.toFixed(3));
    }
  }
});

gpuTest('U.lens: the skin nearest to the eye is sharp, and what lies behind it is as soft as a lens that wide sees it, just under the far skin of a solid ball too', async () => {
  const { exp, float, select } = await import('three/tsl'), shot = { look: [0, 0, 0], size: [480, 135], row: 67, fov: 0.65, warp: [], optics: { pass: (g, l) => (g === 'cobalt' ? exp(float(l).mul(-900)).toVec3() : vec3(1)), glow: () => vec3(0) } };
  // a coat that is as strong as what it is told of the blur: by the light it stops one reads that off. (An index of 1: no light is mirrored or bent)
  const stops = async (vary, lens) => -Math.log((await vanish(ball, [0, 0, 0.6], 6, { ...shot, ior: 1.0001, lens, coats: [{ glass: 'cobalt', from: 0, to: 0.05, strength: 1, vary }] })).line[340]);
  const near = turn => turn.greaterThan(0), at = side => async lens => (await stops(({ turn, blur }) => select(side(turn), float(blur), 0), lens)) / (await stops(({ turn }) => select(side(turn), 1, 0), 0));
  const here = at(near), there = at(turn => near(turn).not()), lens = 0.05, [a, b, c, d] = [await here(0), await here(lens), await there(0), await there(lens)], far = 2 * lens * 2 * R / R;
  if (process.env.SHOW) console.log({ here: [a, b], there: [c, d], far }); assert.ok(a < 0.002 && c < 0.002, `through a pinhole both are sharp: ${a}, ${c} radians`);
  assert.ok(b < 0.02 * far, `the near coat stays so: ${b}`); assert.ok(Math.abs(d / far - 1) < 0.04, `the far one is ${d} radians wide, by the lens and the way it is ${far}`);
});

gpuTest('U.mirrors: what the first skin mirrors gets so much of the lens\'s softness, and what is seen through the glass still gets all of it', async () => {
  // surroundings as bright as the look at them is wide (radians), met by the middle of a ball: of black glass, which shows only what its skin mirrors, and of clear glass
  const lens = 0.05, F = (0.52 / 2.52) ** 2, look = async (black, lens, mirrors) => (await vanish(ball, [0, 0, 0.6], 6, { look: [0, 0, 0], size: [480, 135], row: 67, fov: 0.65, warp: [], lens, optics: { pass: () => vec3(black ? 0 : 1), glow: () => vec3(0) }, surroundings: ({ spread }) => vec3(spread), tune: U => { U.mirrors.value = mirrors; } })).line[240];
  const bare = await look(true, 0, 1), much = []; for (const m of [1, 0.25, 0]) much.push((await look(true, lens, m) - bare) / F / lens); const [all, less] = [await look(false, lens, 1), await look(false, lens, 0)], through = (all - less) / F / lens;
  if (process.env.SHOW) console.log({ much, all, less, through }); [1, 0.25, 0].forEach((m, i) => assert.ok(Math.abs(much[i] - m) < 0.03, `asked for ${m} of the lens's softness, the mirror image has ${much[i]}`));
  assert.ok(less > 0.5 * lens && Math.abs(through - 1) < 0.1, `through clear glass it was ${all} wide, and is ${less}: less by ${through} times what the skin's own image gives`);
});

gpuTest('U.edge softens a cane over so many pixels, and leaves alone what the glass in front of it has blurred', async () => {
  const optics = greyOptics(await import('three/tsl')), { step } = await import('three/tsl'), W = 480, shot = { look: [0, 0, 0], size: [W, 135], row: 67, warp: [], optics, white: [1, 1, 1], surroundings: () => vec3(0), canes: { count: 24, rods: [{ at: 0.25, width: 0.12, depth: 0.5, thick: 0.4 }] } }, eye = [0, 0, 0.6];
  const wall = wallProfile({ centre: Array.from({ length: 61 }, (_, i) => { const a = -Math.PI / 2 + i / 60 * Math.PI * 0.62; return [i ? 0.1 * Math.cos(a) : 0, 0.1 * Math.sin(a), 0.005]; }), per: 8 });
  // the canes of the far wall, alone in the light, seen through a hazy near one: each spreads there over some 2 mm, and by not a pixel (0.05 mm) more however softly the near ones are drawn
  const far = async edge => { const { line } = await vanish(wall, eye, 24, { ...shot, edge, haze: 2, fov: 0.65, light: ({ point }) => step(point.z, 0).toVec3() }); return Math.max(...line) - Math.min(...line); }, a = await far(1), b = await far(3);
  assert.ok(a > 0.1, `they are seen: ${a}`); assert.ok(Math.abs(b / a - 1) < 0.08, `as clearly with their edges softened over three pixels as over one: ${b} against ${a}`);
  // and one of the near wall: from white to nothing over as many pixels more as were asked for
  const near = async edge => { const { line } = await vanish(wall, eye, 24, { ...shot, edge, fov: 0.65, light: ({ point }) => step(0, point.z).toVec3() }), most = Math.max(...line), i = line.indexOf(most); let from = i, to = i; while (line[to] > 0.85 * most) to++; from = to; while (line[to] > 0.15 * most) to++; return to - from; }, one = await near(1), eight = await near(8);
  if (process.env.SHOW) console.log({ far: [a, b], near: [one, eight] }); assert.ok(eight - one >= 3 && eight - one <= 8, `the near one's edge takes ${one} pixels, and ${eight} when it is to be softened over eight`);
  // left hard (over none), they are as white as ever, and there is as much of them: on a wall so wide that it hardly bends, where a look is no wider than the pixel itself
  const wide = wallProfile({ centre: Array.from({ length: 61 }, (_, i) => { const a = -Math.PI / 2 + i / 60 * Math.PI * 0.62; return [i ? 0.4 * Math.cos(a) : 0, 0.4 * Math.sin(a), 0.005]; }), per: 8 });
  const all = async edge => { const { line } = await vanish(wide, [0, 0, 0.9], 24, { ...shot, canes: { ...shot.canes, count: 96 }, edge, fov: 3, light: ({ point }) => step(0, point.z).toVec3() }); return [Math.max(...line), line.reduce((q, v) => q + v, 0) / line.length]; }, soft = await all(1), hard = await all(0);
  if (process.env.SHOW) console.log('white, at the most and on the whole: over one pixel', soft, 'left hard', hard); assert.ok(soft[0] > 0.5 && soft[1] > 0.05); for (const k of [0, 1]) assert.ok(Math.abs(hard[k] / soft[k] - 1) < 0.03, `left hard, ${['at the most', 'on the whole'][k]} ${hard[k]}; over one pixel ${soft[k]}`);
});

gpuTest('white near the middle of a wall is lit from the side it faces, all the way across', async () => {
  // the nearer skin changes at the wall's middle, and white lies near it: lit from outside only, a cane must not go dark where its own depth passes
  // the middle (one at 0.56 of the wall, 0.17 thick, does so near its edges: it showed as saw teeth). So it reads as wide on one row as on the
  // next, on an upright part of the ball and on slanting ones
  const optics = greyOptics(await import('three/tsl')), { step } = await import('three/tsl'), W = 480;
  const wall = wallProfile({ centre: Array.from({ length: 61 }, (_, i) => { const a = -Math.PI / 2 + i / 60 * Math.PI * 0.62; return [i ? 0.1 * Math.cos(a) : 0, 0.1 * Math.sin(a), 0.005]; }), per: 8 });
  for (const lean of [0, -0.4, -0.8]) { let before = null; for (const row of [15, 45, 75, 105]) {
    const way = [0, Math.sin(lean), Math.cos(lean)], { line } = await vanish(wall, way.map(v => v * 0.6), 24, { look: way.map(v => v * 0.1), fov: 0.8, size: [W, 135], row, warp: [], optics, coats: [], canes: { count: 16, rods: [{ at: 0, width: 0.40, depth: 0.56, thick: 0.17 }] }, surroundings: () => vec3(0), white: [1, 1, 1], light: ({ normal }) => step(0, normal.dot(vec3(...way))).toVec3() });
    const most = line[W / 2], reach = way_ => { const k = Array.from({ length: W / 2 }, (_, i) => line[way_ > 0 ? W / 2 + i : W / 2 - 1 - i]).findIndex(v => v < most * 0.55); return k < 0 ? W / 2 : k; }, edge = reach(1), other = reach(-1); let jump = 0; for (let i = W / 2 - edge + 6; i < W / 2 + edge - 6; i++) jump = Math.max(jump, Math.abs(line[i + 1] - line[i]) / most);
    if (process.env.SHOW) console.log(lean, row, 'white', most.toFixed(3), 'to its right edge', edge, 'to its left', other, 'px, the greatest step', jump.toFixed(3));
    assert.ok(most > 0.3 && edge > 40, `lean ${lean}, row ${row}: the cane reads ${most.toFixed(3)} and is ${2 * edge} pixels wide`); assert.ok(jump < 0.06, `lean ${lean}, row ${row}: a step of ${jump.toFixed(3)} of its brightness from one pixel to the next`);
    assert.ok(Math.abs(edge - other) <= 2, `lean ${lean}, row ${row}: ${edge} pixels to its right edge and ${other} to its left (a broad cane lies on both sides of its repeat's start)`);
    assert.ok(before === null || Math.abs(edge - before) <= 2, `lean ${lean}, row ${row}: half its width is ${edge} pixels, and ${before} thirty rows away`); before = edge;
  } }
});

gpuTest('a cane hides what is behind it where it reaches past the skin, and where one looks into it at a lip, as it does within the wall; and one that is only milky lets as much through in how few pieces soever the way is taken', async () => {
  // straight ahead up a ball's side a cane, across from it none, and no light on it: what is seen there is what the skins mirror, and what comes through
  const shell = T => wallProfile({ centre: Array.from({ length: 61 }, (_, i) => { const a = -Math.PI / 2 + i / 60 * Math.PI * 0.62; return [i ? R * Math.cos(a) : 0, R * Math.sin(a), T]; }), per: 8 }), W = 120, shot = { look: [0, 0, 0], size: [W, 67], row: 33, fov: 0.4, warp: [], white: [0, 0, 0] };
  const through = async (wall, rod, S, { eye = [0, 0, 0.6], ...more } = {}) => (await vanish(wall, eye, 24, { ...shot, canes: rod && { count: 15, rods: [{ at: 0.75, width: 0.30, ...rod }] }, tune: U => { U.whiteness.value = S; }, ...more })).line[W / 2];
  const thin = shell(0.006), within = await through(thin, { depth: 0.30, thick: 0.10 }, 1e5); assert.ok(Math.abs(within - 0.0426) < 0.004, `within the wall it is opaque: ${within}`);
  for (const [depth, thick] of [[0.042, 0.10], [0.026, 0.056], [0, 0.20], [0.97, 0.10]]) { const past = await through(thin, { depth, thick }, 1e5); if (process.env.SHOW) console.log(`depth ${depth}, ${thick} thick: ${past.toFixed(4)} comes through, ${within.toFixed(4)} within the wall`); assert.ok(Math.abs(past - within) < 0.004, `depth ${depth}, ${thick} thick: ${past} comes through, and ${within} within the wall`); }
  // into the lip of an upright wall, six degrees off its line, from the inside: the cane that the wall ends in is met at once, and followed for a hand's breadth
  const tube = wallProfile({ centre: [[0, 0, 0.006], [0.030, 0.0005, 0.006], [0.050, 0.004, 0.006], [0.058, 0.014, 0.006], [0.060, 0.030, 0.006], [0.060, 0.100, 0.006]] }), lean = 6 * Math.PI / 180, at = [0, 0.103, 0.060];
  const lip = await through(tube, { depth: 0.5, thick: 0.40 }, 1e5, { eye: [0, at[1] + 0.6 * Math.cos(lean), at[2] - 0.6 * Math.sin(lean)], look: at }); if (process.env.SHOW) console.log('into the lip', lip); assert.ok(Math.abs(lip - within) < 0.004, `into the lip: ${lip} comes through, and ${within} within the wall`);
  // and into it nearer the inner skin than the canes lie, away from them: none is met, however much of a repeat a look takes in as the glass turns. (They stop short of the foot, which the look meets farther on)
  const slant = 8 * Math.PI / 180, rim = [0, 0.10286, 0.0591], past_ = []; for (const share of [0, 0.25, 0.5, 1]) past_.push(await through(tube, null, 1e5, { eye: [0, rim[1] + 0.6 * Math.cos(slant), rim[2] + 0.6 * Math.sin(slant)], look: rim, ior: 1.0001, canes: { count: 15, rods: [{ at: 0.75, width: 0.5, depth: 0.30, thick: 0.40 }], ends: [0.09, 1] }, tune: U => { U.whiteness.value = 1e5; U.sweep.value = TAU / 15 * share; } }));
  if (process.env.SHOW) console.log('into the lip, past the canes, by how far it turns:', past_); for (const v of past_) assert.ok(v > 0.99, `into the lip past the canes, as it turns by none, a quarter, half and all of a repeat: ${past_} comes through`);
  // milky: by its own law, exp(-4 / 3 S d), in glass that mirrors nothing (or some of the light would go through it twice)
  const heavy = shell(0.012);
  for (const S of [30, 83, 250]) { const law = Math.exp(-4 / 3 * S * 0.6 * 0.012), got = []; for (const pieces of [1, 2, 3]) got.push(await through(heavy, { depth: 0.5, thick: 0.6 }, S, { pieces, ior: 1.0001 })); if (process.env.SHOW) console.log(`S ${S}: ${got.map(v => v.toFixed(3))} in one, two and three pieces, by its law ${law.toFixed(3)}`); for (const v of got) assert.ok(Math.abs(v - law) < 0.02, `S ${S}: ${got} in one, two and three pieces, by its law ${law}`); }
  // and two of them one behind the other in a wall of 40 mm: the farther one gets what comes through the nearer, in however many pieces each is met
  const deep = shell(0.040), two = [0.27, 0.73].map(depth => ({ at: 0.75, width: 0.30, depth, thick: 0.4 }));
  for (const S of [20, 60]) { const law = Math.exp(-4 / 3 * S * 0.8 * 0.040), got = []; for (const pieces of [1, 2, 3, 5, 8, 20]) got.push(await through(deep, null, S, { canes: { count: 15, rods: two }, pieces, ior: 1.0001 })); if (process.env.SHOW) console.log(`S ${S}, two of them: ${got.map(v => v.toFixed(4))} in one to twenty pieces, by their law ${law.toFixed(4)}`); for (const v of got) assert.ok(Math.abs(v - law) < 0.005, `S ${S}, two of them: ${got} in one to twenty pieces, by their law ${law}`); }
});

gpuTest('canes finer than a pixel let as much light through as they do close to, and are as white: those that are only milky, those thinned toward their edges, and those that lie in a coat of colour', async () => {
  // a wall seen straight on, in glass that bends no light: lit from behind, with canes that take in all that meets them; then from before, with white ones. The mean over a window six repeats wide, the glass turned by eighths of a half repeat
  const { renderer, THREE } = gpu, { exp, float } = await import('three/tsl'), h = THREE.DataUtils.fromHalfFloat, wall = T => wallProfile({ centre: Array.from({ length: 81 }, (_, i) => { const a = -Math.PI / 2 + i / 80 * Math.PI * 0.75; return [i ? (R - T / 2) * Math.cos(a) : 0, (R - T / 2) * Math.sin(a), T]; }), per: 8 });
  const two = lens => [{ at: 0, width: 0.145, depth: 0.30, thick: 0.10, lens }, { at: 0.5, width: 0.04, depth: 0.30, thick: 0.056, lens }], optics = { pass: (g, l) => (g === 'cobalt' ? exp(float(l).mul(-2600)).toVec3() : vec3(1)), glow: () => vec3(0) };
  for (const [name, T, S, rods, coats] of [['milky', 0.006, 1000, two(0), []], ['milky and thinned', 0.006, 1000, two(1), []], ['in a coat', 0.0025, 20000, [{ at: 0.2, width: 0.145, depth: 0.10, thick: 0.10 }, { at: 0.7, width: 0.038, depth: 0.08, thick: 0.05 }], [{ glass: 'cobalt', from: 0.01, to: 0.14, strength: 1 }]]]) {
    const field = createTurnedField(renderer).set(wall(T)).bake(), cam = new THREE.PerspectiveCamera(2 * Math.atan(R * Math.sin(18 * Math.PI / 180) / 6 / (1 - R)) * 180 / Math.PI, 6, 0.01, 9); cam.position.set(0, 0, 1); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
    for (const white of [0, 1]) {
      const g = createGlass({ field, optics, surroundings: ({ dir }) => dir.z.lessThan(0).select(vec3(1 - white), vec3(0)), light: () => vec3(white), samples: 1, bounces: 8, ior: 1.0001, pieces: 20, coats, canes: { count: 60, rods } }), scene = new THREE.Scene(); if (!white) g.U.white.value.set(0, 0, 0); g.U.whiteness.value = S; scene.add(g.mesh); renderer.setClearColor(0, 0);
      const mean = async W => { const rt = new THREE.RenderTarget(W, W / 6, { type: THREE.HalfFloatType }); let sum = 0, n = 0; for (let k = 0; k < 8; k++) { g.U.turn.value = TAU / 60 * k / 16; renderer.setRenderTarget(rt); renderer.render(scene, cam); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, W / 6); for (let i = 0; i < px.length; i += 4) { sum += h(px[i]); n++; } } renderer.setRenderTarget(null); rt.dispose(); return sum / n; };
      const near = await mean(1536), got = []; for (const W of [72, 36, 18, 12, 6]) got.push(await mean(W)); g.material.dispose(); if (process.env.SHOW) console.log(`${name}, ${white ? 'how white' : 'what comes through'}: ${near.toFixed(3)} close to; a pixel a twelfth of a repeat, a sixth, a third, a half and a whole one: ${got.map(v => v.toFixed(3))}`);
      for (const v of got) assert.ok(Math.abs(v / near - 1) < 0.06, `${name}, ${white ? 'how white' : 'what comes through'}: ${got} by the size of a pixel, ${near} close to`);
    }
    field.dispose();
  }
});

gpuTest('canes seen from so far that a pixel takes in a third of a repeat, or a whole one, let as much light through on the whole as they do close to: in a thin wall, and on both sides of a solid ball and of a heavy piece', async () => {
  // in glass that bends no light. How the canes of the far side fall between those of the near one changes across a picture (a moire), and with it how much comes through: so it is the mean over the glass turned by eighths of a half repeat, in a window six repeats wide
  const { renderer, THREE } = gpu, h = THREE.DataUtils.fromHalfFloat, wall = T => wallProfile({ centre: Array.from({ length: 81 }, (_, i) => { const a = -Math.PI / 2 + i / 80 * Math.PI * 0.75; return [i ? (R - T / 2) * Math.cos(a) : 0, (R - T / 2) * Math.sin(a), T]; }), per: 8 });
  for (const [name, profile, rod] of [['a wall of 5 mm', wall(0.005), { depth: 0.30, thick: 0.20 }], ['a wall of 40 mm', wall(0.040), { depth: 0.10, thick: 0.10 }], ['a solid ball', ball, { depth: 0.06, thick: 0.06 }]]) {
    const field = createTurnedField(renderer).set(profile).bake(), g = createGlass({ field, optics: { pass: () => vec3(1), glow: () => vec3(0) }, surroundings: () => vec3(1), light: () => vec3(0), samples: 1, bounces: 8, ior: 1.0001, pieces: 20, canes: { count: 60, rods: [{ at: 0.3, width: 0.35, ...rod }] } }), scene = new THREE.Scene(); g.U.white.value.set(0, 0, 0); g.U.whiteness.value = 1e5; scene.add(g.mesh);
    const cam = new THREE.PerspectiveCamera(2 * Math.atan(R * Math.sin(18 * Math.PI / 180) / 6 / (1 - R)) * 180 / Math.PI, 6, 0.01, 9); cam.position.set(0, 0, 1); cam.lookAt(0, 0, 0); cam.updateMatrixWorld(); renderer.setClearColor(0, 0);
    const mean = async W => { const rt = new THREE.RenderTarget(W, W / 6, { type: THREE.HalfFloatType }); let sum = 0, n = 0; for (let k = 0; k < 8; k++) { g.U.turn.value = TAU / 60 * k / 16; renderer.setRenderTarget(rt); renderer.render(scene, cam); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, W / 6); for (let j = 0; j < W / 6; j++) for (let i = 0; i < W; i++) { sum += h(px[4 * (j * W + i)]); n++; } } renderer.setRenderTarget(null); rt.dispose(); return sum / n; };
    const near = await mean(768), got = []; for (const W of [72, 36, 18, 12, 6]) got.push(await mean(W)); field.dispose(); g.material.dispose(); if (process.env.SHOW) console.log(`${name}: ${near.toFixed(3)} close to; a pixel a twelfth of a repeat, a sixth, a third, a half and a whole one: ${got.map(v => v.toFixed(3))}`);
    for (const v of got) assert.ok(Math.abs(v - near) < 0.02, `${name}: ${got} by the size of a pixel, ${near} close to`);
  }
});

// A ball's shell with canes in it, in glass that bends no light: what comes through it of the light behind (white: 0), or what its canes send back of the light before it (1). A picture six times as wide as it is high, W pixels wide, with the glass turned by `turn`
const hollowBall = T => wallProfile({ centre: Array.from({ length: 81 }, (_, i) => { const a = -Math.PI / 2 + i / 80 * Math.PI * 0.75; return [i ? (R - T / 2) * Math.cos(a) : 0, (R - T / 2) * Math.sin(a), T]; }), per: 8 }), mean = a => a.reduce((q, v) => q + v, 0) / a.length;
const apartBy = (a, b) => Math.sqrt(mean(Array.from(a, (v, i) => (v - b[i]) ** 2))), evened = (big, B, W) => { const f = B / W, H = W / 6, o = new Float64Array(W * H); big.forEach((v, i) => { o[Math.floor(Math.floor(i / B) / f) * W + Math.floor(i % B / f)] += v / f / f; }); return o; };
const pictures = async (field, { white = 0, S = 60000, x = 0, from = 'outside', fov = 1, sweep = 0, blue = 0, hot = 0, pure = false, ...more }) => {
  const { renderer, THREE } = gpu, { exp, float } = await import('three/tsl'), h = THREE.DataUtils.fromHalfFloat, hollow = from === 'hollow';
  const g = createGlass({ field, optics: { pass: (glass, l) => (glass === 'cobalt' ? exp(float(l).mul(-blue)).toVec3() : vec3(1)), glow: () => vec3(0) }, surroundings: () => vec3(1 - white), light: ({ point }) => vec3(white).mul(hollow ? 1 : point.z.greaterThan(0).select(float(1), float(0))), samples: 1, bounces: 6, ior: 1.0001, pieces: 20, ...more }); if (!white) g.U.white.value.set(0, 0, 0); g.U.whiteness.value = S; g.U.sweep.value = sweep; g.U.hot.value = hot; if (pure) g.U.white.value.set(1, 1, 1); if (hollow) g.material.side = THREE.BackSide;
  const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(fov, 6, 0.001, 9); cam.position.set(x, 0, hollow ? 0 : 1); cam.lookAt(x, 0, -1); cam.updateMatrixWorld(); scene.add(g.mesh);
  return { draw: async (W, turn = 0) => { g.U.turn.value = turn; const rt = new THREE.RenderTarget(W, W / 6, { type: THREE.HalfFloatType }); renderer.setClearColor(0, 0); renderer.setRenderTarget(rt); renderer.render(scene, cam); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, W / 6); renderer.setRenderTarget(null); rt.dispose(); return Float64Array.from({ length: W * W / 6 }, (_, i) => h(px[4 * i])); }, end: () => g.material.dispose(), U: g.U };
};

gpuTest('a cane that the skin cuts through stops as much light and is as white as what is left of it, pixel by pixel, however large a pixel: from outside, and aslant from the hollow', async () => {
  // (what comes through is asked from the hollow, through one wall: from outside a look goes through two, and more or less of it comes through as the canes of the one fall behind or between those of the other, which no one look a pixel can tell)
  const field = createTurnedField(gpu.renderer).set(hollowBall(0.002)).bake();
  for (const [name, rod] of [['more than half out of the glass', { depth: -0.06, thick: 0.30 }], ['half out of the glass', { depth: 0, thick: 0.30 }], ['a third out', { depth: 0.05, thick: 0.30 }], ['just within', { depth: 0.15, thick: 0.30 }]]) for (const [from, white] of [['hollow', 0], ['hollow', 1], ['outside', 1]]) {
    const p = await pictures(field, { white, from, x: 0.08, fov: from === 'hollow' ? 1.5 : 0.18, canes: { count: 240, rods: [{ at: 0.3, width: 0.20, ...rod }] } }), off = [0, 0, 0]; let least = 1, most = 0; for (let k = 0; k < 4; k++) { const turn = TAU / 240 * k / 4, big = await p.draw(1152, turn); for (const v of big) { least = Math.min(least, v); most = Math.max(most, v); } for (const [i, W] of [144, 36, 12].entries()) off[i] += apartBy(await p.draw(W, turn), evened(big, 1152, W)) / 4; } p.end();
    if (process.env.SHOW) console.log(`${name}, from ${from}, ${white ? 'how white' : 'what comes through'}: ${off.map(v => v.toFixed(3))} off; from ${least.toFixed(3)} to ${most.toFixed(3)}`); assert.ok(least >= 0 && most < 1.001, `${name}, from ${from}: a pixel of ${least}, one of ${most}`); for (const v of off) assert.ok(v < 0.025, `${name}, from ${from}, ${white ? 'how white' : 'what comes through'}: ${off} off, by the size of a pixel`);
  }
  field.dispose();
});

gpuTest('a cane that the skin cuts, set in the colour of that skin: what it sends back, what comes round it from the other side and how it glows, against light paths counted one by one, from outside and from the hollow', async () => {
  // half of each lies in the glass, and the colour round the first third of a millimetre of that: four times as deep as broad, as deep as broad, four times as broad as deep, and a thin one; equally white all across, or thinner toward their sides. From outside one sees the flat face that the skin has cut, from the hollow their round side.
  // (In clear glass that takes in nothing, as the paths have it. And what the inner skin mirrors is the wall across, which glows as this one does)
  const { step } = await import('three/tsl'), own = greyOptics(await import('three/tsl')), optics = { pass: (g, l) => (g === 'clear' ? vec3(1) : own.pass(g, l)), glow: (g, l) => (g === 'clear' ? vec3(0) : own.glow(g, l)) }, T = 0.020, N = 16, S = 7500, W = 288, k = grey.cobalt, to = 0.017, F0 = (0.52 / 2.52) ** 2, field = createTurnedField(gpu.renderer).set(hollowBall(T)).bake(), off = [], by = {};
  for (const [name, width, thick] of [['four times as deep as broad', 0.055, 0.42], ['as deep as broad', 0.055, 0.108], ['four times as broad as deep', 0.110, 0.054], ['a thin one', 0.0143, 0.23]]) for (const lens of [0, 1, 3]) for (const from of ['outside', 'hollow']) {
    const hollow = from === 'hollow', rod = { at: 0, width, depth: 0.012, thick, lens }, half = width / 2 * TAU * R / N, wide = 2.4 * half, o = { white: 1, pure: true, S, from, ior: 1.52, bounces: 24, optics, coats: [{ glass: 'cobalt', from: 0, to }], canes: { count: N, rods: [rod] }, fov: 2 * Math.atan(wide / 6 / (hollow ? R : 1 - R)) * 180 / Math.PI };
    const line = async more => { const p = await pictures(field, { ...o, ...more }), a = await p.draw(W); p.end(); return a.subarray(24 * W, 25 * W); }, side = v => ({ point, normal }) => step(0, normal.z.mul(v)).mul(hollow ? 1 : step(0, point.z)).toVec3(), lit = await line({ light: side(1) }), other = await line({ light: side(-1) }), hot = await line({ light: () => vec3(0), hot: 1 });
    // (one that is far thinner toward its sides may be off by a little more there: a known limit)
    for (const x of [0, 0.4, 0.8]) {
      const c = counted(hollow ? rod : { ...rod, depth: 1 - rod.depth }, x, { H: T, repeat: TAU * R / N, S, coat: hollow ? { from: 0, to, k } : { from: 1 - to, to: 1, k } }), i = Math.round(W / 2 - 0.5 + x * half / wide * W / 2), got = [lit[i], other[i], hot[i] * (hollow ? 1 - F0 : 1)], want = [c.back, c.through - c.straight, c.kept + (hollow ? 0 : c.straight)];   // (through the thin sides of one some comes straight on: that is not seen on the white, but past it; and from outside, hot, it is the wall across that one sees there)
      if (process.env.SHOW) console.log(`${name}${lens ? `, thinner toward its sides (${lens})` : ''}, from ${from}, ${x} of the way to its edge: sends back ${got[0].toFixed(3)}, counted ${want[0].toFixed(3)} | lets through ${got[1].toFixed(3)}, counted ${want[1].toFixed(3)} | glows ${got[2].toFixed(3)}, counted ${want[2].toFixed(3)}`);
      got.forEach((v, j) => { off.push(v - want[j]); (by[lens] ??= []).push(v - want[j]); assert.ok(Math.abs(v - want[j]) < (lens > 1 ? 0.08 : 0.065), `${name}, from ${from}, ${x} of the way to its edge: ${['sends back', 'lets through', 'glows'][j]} ${v.toFixed(3)}, counted ${want[j].toFixed(3)}`); });
    }
  }
  field.dispose(); const rms = Math.sqrt(mean(off.map(v => v * v))); if (process.env.SHOW) console.log('off by', rms.toFixed(4), 'on the whole'); assert.ok(rms < 0.03, `${rms} off on the whole`);
  for (const [lens, set] of Object.entries(by)) { const a = Math.sqrt(mean(set.map(v => v * v))); if (process.env.SHOW) console.log(`lens ${lens}: ${a.toFixed(4)} off on the whole and ${Math.max(...set.map(Math.abs)).toFixed(3)} at the most`); assert.ok(a < 0.03, `lens ${lens}: ${a} off on the whole`); }
});

gpuTest('canes so thin that light goes straight through some of them: what is seen past them, what comes through them of the light behind and what they send back, against light paths counted one by one; and U.stops tells how much is seen straight through them', async () => {
  // rods 20 mm broad in a clear wall of 5 mm, 1.5 mm deep in their middle, from a quarter of a free length to four; equally white all across, or thinner toward their sides. (When a look was stopped half as often again as the light from behind, one saw less straight through such a rod than there is to be seen, and it too dark against the light: by 0.14 at the most, and 0.066 on the whole. What went straight through it, was mirrored by the skin behind and came straight back is seen in that skin, and not on the white)
  const T = 0.005, N = 16, repeat = TAU * R / N, W = 288, wide = 0.012, field = createTurnedField(gpu.renderer).set(hollowBall(T)).bake(), BEHIND = ({ point, normal }) => step(normal.z, 0).mul(step(0, point.z)).toVec3(), F0 = (0.52 / 2.52) ** 2, off = [];
  for (const S of [125, 250, 500, 1000, 2000]) for (const lens of [0, 3]) { const rod = { at: 0, width: 0.51, depth: 0.5, thick: 0.3, lens }, o = { pure: true, S, ior: 1.52, bounces: 24, canes: { count: N, rods: [rod] }, fov: 2 * Math.atan(wide / 6 / (1 - R)) * 180 / Math.PI }, all = [];
    for (const more of [{ white: 1, light: BEHIND }, { white: 1, light: BEFORE }, { from: 'hollow', pure: false, surroundings: ({ dir }) => step(dir.z, 0).toVec3(), fov: 2 * Math.atan(wide / 6 / R) * 180 / Math.PI }]) { const p = await pictures(field, { ...o, ...more }), a = await p.draw(W); all.push(a.subarray(24 * W, 25 * W)); if (S === 500 && !lens && more.surroundings) { p.U.stops.value = 2; const b = (await p.draw(W))[24 * W + W / 2], a_ = a[24 * W + W / 2]; assert.ok(Math.abs(b / a_ - Math.exp(-(2 - 4 / 3) * S * 0.0015)) < 0.01, `stopped twice for 4 / 3 times: ${b / a_} as much is seen straight through it`); } p.end(); }
    for (const x of [0, 0.5, 0.8]) { const c = counted({ ...rod, depth: 1 - rod.depth }, x, { H: T, repeat, S, coat: { from: 0, to: 0, k: 0 }, N: 6000 }), i = Math.round(W / 2 - 0.5 + x * rod.width / 2 * repeat / wide * W / 2), want = [c.through - c.straight, c.back - F0 * (c.straight / (1 - F0)) ** 2, c.straight]; all.forEach((a, j) => off.push(a[i] - want[j]));
      if (process.env.SHOW) console.log(`S d ${(S * 0.0015 * thins(Math.sqrt(1 - x * x), lens) * Math.sqrt(1 - x * x)).toFixed(2)} (lens ${lens}, ${x} of the way to its edge): lets through ${all[0][i].toFixed(3)}, counted ${want[0].toFixed(3)}; sends back ${all[1][i].toFixed(3)}, counted ${want[1].toFixed(3)}; straight through it ${all[2][i].toFixed(3)}, counted ${want[2].toFixed(3)}`); } }
  field.dispose(); const rms = Math.sqrt(mean(off.map(v => v * v))), most = Math.max(...off.map(Math.abs)); if (process.env.SHOW) console.log(`off by ${rms.toFixed(4)} on the whole, ${most.toFixed(3)} at the most`); assert.ok(rms < 0.02 && most < 0.05, `${rms} off on the whole, ${most} at the most`);
});

gpuTest('a broad cane in a wall with the light behind it: how bright it is from its middle to its side, against light paths counted one by one, set in blue and in clear glass, from outside and from the hollow; no bright hem', async () => {
  // 3.9 mm broad in a wall of 6 mm, cut by its outer skin, from three and a half to nine free lengths deep in its middle, as white all across, and far thinner toward its sides: as on the wall of a bowl with the sun behind it. (What comes through it leaves by its sides too, and blue keeps that. Without this the sides of the thin-sided one were drawn 1.6 times as bright as its middle)
  const { exp, float } = await import('three/tsl'), T = 0.006, S = 7000, N = 20, every = TAU * R / N, W = 576, half = 0.00195, wide = 1.3 * half, xs = [0, 0.2, 0.4, 0.55, 0.7, 0.8], field = createTurnedField(gpu.renderer).set(hollowBall(T)).bake(), all = {}, optics = { pass: (g, l) => (g === 'cobalt' ? exp(float(l).mul(-12000)).toVec3() : vec3(1)), glow: () => vec3(0) };
  for (const from of ['outside', 'hollow']) for (const blue of [true, false]) for (const Sd of [3.5, 6.5, 9]) for (const lens of [0, 3]) { const hollow = from === 'hollow', rod = { at: 0, width: 2 * half / every, depth: 0.012, thick: 2 * (Sd / S / T - 0.012), lens }, light = ({ point, normal }) => step(normal.z, 0).mul(hollow ? 1 : step(0, point.z)).toVec3();
    const p = await pictures(field, { white: 1, pure: true, S, from, ior: 1.52, bounces: 24, optics, light, coats: blue ? [{ glass: 'cobalt', from: 0, to: 0.05 }] : [], canes: { count: N, rods: [rod] }, fov: 2 * Math.atan(wide / 6 / (hollow ? R : 1 - R)) * 180 / Math.PI }); const a = (await p.draw(W)).subarray(48 * W, 49 * W); p.end();
    const got = xs.map(x => a[Math.round(W / 2 - 0.5 + x / 1.3 * W / 2)]), want = xs.map(x => { const c = counted(hollow ? rod : { ...rod, depth: 1 - rod.depth }, x, { H: T, repeat: every, S, coat: blue ? (hollow ? { from: 0, to: 0.05, k: 12000 } : { from: 0.95, to: 1, k: 12000 }) : { from: 0, to: 0, k: 0 }, N: 10000 }); return c.through - c.straight; }), hem = v => Math.max(...v) / v[0], set = all[`${blue ? 'blue' : 'clear'}, from ${from}`] ??= []; got.forEach((v, i) => set.push(v - want[i]));
    if (process.env.SHOW) console.log(`${blue ? 'blue' : 'clear'}, from ${from}, S d ${Sd}, lens ${lens}: from its middle to its side ${got.map(v => v.toFixed(3)).join(' ')}, counted ${want.map(v => v.toFixed(3)).join(' ')}; the brightest place ${hem(got).toFixed(2)} times its middle, counted ${hem(want).toFixed(2)}`); if (blue) assert.ok(hem(got) < 1.2 * hem(want), `from ${from}, S d ${Sd}, lens ${lens}: its side is ${hem(got)} times as bright as its middle, counted ${hem(want)}`); }
  field.dispose(); for (const [name, set] of Object.entries(all)) { const rms = Math.sqrt(mean(set.map(v => v * v))); if (process.env.SHOW) console.log(`${name}: off by ${rms.toFixed(4)}`); assert.ok(rms < (name.startsWith('blue') ? 0.015 : 0.05), `${name}: ${rms} off on the whole`); }
});

gpuTest('canes pinched together till they touch, with so many times as much white in the way: against light paths through ones that are so broad and so deep', async () => {
  // as they lie at the closed end of a piece: cut by its skin, 2.4 mm deep in a clear wall of 8 mm, pinched to twice their share, which closes them, and so twice as deep. What they send back on the whole of light before them, and what they let by from behind. (Told as so much milkier white, they would count as lying farther apart, by free lengths, and light
  // that leaves the side of one as lost: up to 0.09 too dark, and 0.11 too much let by. Where they lie six free lengths apart they are too dark by 0.06 still, for only half of what leaves one is reckoned to be caught by the next: a known limit)
  const T = 0.008, S = 7000, thick = 2 * (0.0024 / T - 0.012), field = createTurnedField(gpu.renderer).set(hollowBall(T)).bake(), BEHIND = ({ point, normal }) => step(normal.z, 0).mul(step(0, point.z)).toVec3();
  for (const every of [0.9, 2, 4]) { const N = Math.round(TAU * R / every * 1e3), repeat = TAU * R / N, all = [], c = counted({ at: 0, width: 1, depth: 1 - 0.012, thick: 2 * (0.0048 / T - 0.012), lens: 3 }, 'anywhere', { H: T, repeat, S, coat: { from: 0, to: 0, k: 0 } }), want = [c.back, c.through - c.straight];
    for (const light of [BEFORE, BEHIND]) { const p = await pictures(field, { white: 1, pure: true, S, ior: 1.52, bounces: 24, light, canes: { count: N, rods: [{ at: 0.5, width: 0.5, depth: 0.012, thick, lens: 3 }], gathered: [9, 2, 2] }, fov: 2 * Math.atan(repeat / 2 / 6 / (1 - R)) * 180 / Math.PI }); let q = 0; for (let j = 0; j < 4; j++) q += mean((await p.draw(144, TAU / N * j / 4)).subarray(12 * 144, 13 * 144)) / 4; all.push(q); p.end(); }
    if (process.env.SHOW) console.log(`${every} mm from one to the next: send back ${all[0].toFixed(3)}, counted ${want[0].toFixed(3)}; let by ${all[1].toFixed(3)}, counted ${want[1].toFixed(3)}`); assert.ok(Math.abs(all[0] - want[0]) < 0.07 && Math.abs(all[1] - want[1]) < 0.07, `${every} mm from one to the next: send back ${all[0]}, counted ${want[0]}; let by ${all[1]}, counted ${want[1]}`); }
  field.dispose();
});

gpuTest('what a skin throws back from where canes close round the axis comes down farther out, where there is room between them: the floor of a bowl seen from above, against light paths counted one by one', async () => {
  // a flat floor 10 mm deep, its canes and its blue in the under skin, 18 of them, 3 mm deep, pinched together from 11 mm in till they are one white disc; lit from above. (As if they lay as close all round, that disc sent back nearly twice the light it does, and blazed out of the bowl)
  const { renderer, THREE } = gpu, { exp, float } = await import('three/tsl'), H = 0.010, wide = 0.06, S = 7000, N = 18, k = 12000, blue = 0.05, rod = { at: 0, width: 0.23, depth: 0.012, thick: 2 * (0.3 - 0.012) }, gathered = [0.011, 14], field = createTurnedField(renderer).set(wallProfile({ centre: Array.from({ length: 25 }, (_, i) => [wide * i / 24, 0, H]), per: 8 })).bake();
  const n = 1.52, F0 = ((n - 1) / (n + 1)) ** 2, F = c => { const s2 = n * n * (1 - c * c); if (s2 >= 1) return 1; const t = Math.sqrt(1 - s2), a = (n * c - t) / (n * c + t), b = (c - n * t) / (c + n * t); return (a * a + b * b) / 2; }; let q = 7; const rnd = () => { q = (q + 0x6D2B79F5) | 0; let t = Math.imul(q ^ (q >>> 15), 1 | q); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const white = (x, y, z) => { const r = Math.hypot(x, z); let u = Math.atan2(x, z) * N / TAU - rod.at; u -= Math.round(u); return (u / (rod.width / 2 * Math.min(Math.max(gathered[0] / Math.max(r, 1e-6), 1), gathered[1]))) ** 2 + ((y / H - rod.depth) / (rod.thick / 2)) ** 2 < 1; }, high = (rod.depth + rod.thick / 2) * H, free = 0.75 / S;
  // (straight down on a ring from r0 to r1: how much finds its way back out at the top. Free ways are drawn as if it were white all over, and where it is not nothing happens but that the blue takes its share)
  const comesBack = (r0, r1, paths) => { let back = 0; for (let j = 0; j < paths; j++) { const r = Math.sqrt(r0 * r0 + (r1 * r1 - r0 * r0) * rnd()), a = TAU * rnd(); let x = r * Math.cos(a), z = r * Math.sin(a), y = H, dx = 0, dy = -1, dz = 0, l = 0;
    for (let i = 0; i < 40000 && l * k < 12; i++) { let go, skin = 0, meets = false; if (y > high) { if (Math.abs(dy) < 1e-6) break; go = dy > 0 ? (H - y) / dy : (high - y) / dy + 1e-9; if (dy > 0) skin = 1; } else { go = -Math.log(1 - rnd()) * free; meets = true; const most = y < blue * H * 1.5 ? 1e-4 : 1; if (go > most) { go = most; meets = false; } const to = y + dy * go; if (to <= 0) { go = -y / dy; skin = -1; meets = false; } else if (to >= high) { go = (high - y) / dy + 1e-9; meets = false; } }
      const y1 = y + dy * go, lo = Math.min(y, y1), hi = Math.min(Math.max(y, y1), blue * H); if (hi > lo && !white(x + dx * go / 2, (lo + hi) / 2, z + dz * go / 2)) l += (hi - lo) / Math.max(Math.abs(dy), 1e-9); x += dx * go; y = y1; z += dz * go; if (Math.hypot(x, z) > wide) break;
      if (skin) { y = skin < 0 ? 1e-9 : H - 1e-9; if (rnd() < F(Math.abs(dy))) dy = -dy; else { if (skin > 0) back += Math.exp(-l * k); break; } } else if (meets && white(x, y, z)) { const c = 2 * rnd() - 1, s = Math.sqrt(1 - c * c), p = TAU * rnd(); dx = s * Math.cos(p); dz = s * Math.sin(p); dy = c; } } }
    return back / paths * (1 - F0); };
  const g = createGlass({ field, optics: { pass: (glass, l) => (glass === 'cobalt' ? exp(float(l).mul(-k)).toVec3() : vec3(1)), glow: () => vec3(0) }, surroundings: () => vec3(0), light: ({ normal }) => step(0, normal.y).toVec3(), samples: 1, bounces: 24, pieces: 10, ior: n, coats: [{ glass: 'cobalt', from: 0, to: blue }], canes: { count: N, rods: [rod], gathered } }); g.U.whiteness.value = S; g.U.white.value.set(1, 1, 1);
  const scene = new THREE.Scene(), W = 256, half = 0.02, cam = new THREE.PerspectiveCamera(2 * Math.atan(half / 0.5) * 180 / Math.PI, 1, 0.01, 9); cam.position.set(0, 0.5 + H / 2, 0); cam.up.set(0, 0, -1); cam.lookAt(0, 0, 0); cam.updateMatrixWorld(); scene.add(g.mesh); const rt = new THREE.RenderTarget(W, W, { type: THREE.HalfFloatType }); renderer.setClearColor(0, 0); renderer.setRenderTarget(rt); renderer.render(scene, cam); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, W); renderer.setRenderTarget(null); rt.dispose(); g.material.dispose(); field.dispose();
  const rings = [[0, 0.002], [0.003, 0.005], [0.007, 0.009], [0.013, 0.017]], got = rings.map(([r0, r1]) => { let sum = 0, many = 0; for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) { const r = Math.hypot(i - W / 2 + 0.5, j - W / 2 + 0.5) / (W / 2) * half; if (r >= r0 && r < r1) { sum += THREE.DataUtils.fromHalfFloat(px[4 * (j * W + i)]); many++; } } return sum / many; }), want = rings.map(([r0, r1]) => comesBack(r0, r1, 6000));
  if (process.env.SHOW) console.log(rings.map(([r0, r1], i) => `${r0 * 1e3} to ${r1 * 1e3} mm from the axis: sends back ${got[i].toFixed(3)}, counted ${want[i].toFixed(3)}`).join('; ')); got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 0.06, `${rings[i][0] * 1e3} to ${rings[i][1] * 1e3} mm from the axis: ${v}, counted ${want[i]}`));
});

gpuTest('canes that lie shallower than they are told are ones that are told so shallow: from outside and from the hollow, lit, before the light and hot, in however many pieces the way is taken; and where that changes along the wall, by what it is there', async () => {
  const { float } = await import('three/tsl'), own = greyOptics(await import('three/tsl')), T = 0.008, W = 288, N = 16, field = createTurnedField(gpu.renderer).set(hollowBall(T)).bake(), told = k => [{ at: 0, width: 0.16, depth: 0.03 * k, thick: 0.50 * k, lens: 3 }, { at: 0.42, width: 0.05, depth: 0.45 * k, thick: 0.30 * k, lens: 1 }, { at: 0.7, width: 0.05, depth: 0.10 * k, thick: 0.10 * k }], farthest = (a, b) => a.reduce((q, v, i) => Math.max(q, Math.abs(v - b[i])), 0);
  // (at the row that is looked at closely s is a quarter of the way round the ball)
  const here = (R - T / 2) * Math.PI / 2, off = []; for (const from of ['outside', 'hollow']) for (const pieces of [1, 3, 20]) for (const more of [{ white: 1, pure: true }, { white: 0 }, { white: 1, light: () => vec3(0), hot: 1 }]) {
    const see = async canes => { const p = await pictures(field, { S: 2000, from, pieces, ior: 1.52, bounces: 12, optics: { pass: (g, l) => (g === 'clear' ? vec3(1) : own.pass(g, l)), glow: (g, l) => (g === 'clear' ? vec3(0) : own.glow(g, l)) }, coats: [{ glass: 'cobalt', from: 0, to: 0.06 }], canes: { count: N, ...canes }, fov: from === 'hollow' ? 5 : 0.55, ...more }), a = await p.draw(W); p.end(); return a; };
    const want = await see({ rods: told(0.4) }), got = await see({ rods: told(1), shallower: () => float(0.4) }), along = await see({ rods: told(1), shallower: s => float(s).sub(here).mul(3).add(0.4) }), deep = await see({ rods: told(1) }), row = a => a.subarray(24 * W, 25 * W); off.push([farthest(got, want), farthest(row(along), row(want)), farthest(deep, want)]);
    if (process.env.SHOW) console.log(`from ${from}, ${pieces} pieces, ${more.hot ? 'hot' : more.white ? 'lit' : 'before the light'}: ${off.at(-1).map(v => v.toExponential(1)).join(' ')} (told so, told so along the wall, and not told)`); }
  field.dispose(); const [a, b, c] = [0, 1, 2].map(k => off.map(v => v[k])); assert.ok(Math.max(...a) < 0.004, `${Math.max(...a)} off`); assert.ok(Math.max(...b) < 0.02, `where it changes along the wall: ${Math.max(...b)} off`); assert.ok(Math.min(...c) > 0.05, `and it matters: ${Math.min(...c)}`);
});

gpuTest('`light` is told what asks for it: white, or flecks', async () => {
  const field = createTurnedField(gpu.renderer).set(hollowBall(0.005)).bake(), asked = async more => { const all = new Set(), p = await pictures(field, { ...more, light: ({ of }) => { all.add(of); return vec3(0); } }); await p.draw(12); p.end(); return [...all].join(); }, flecks = [{ depth: 0.86, around: 300, along: 0.002, size: [0.0002, 0.0006], share: 0.8, tilt: 0.35, colour: [0.95, 0.5, 0.2], body: [0.2, 0.1, 0.05], shine: 0.7, soft: 0.4 }];
  assert.equal(await asked({ canes: { count: 16, rods: [{ at: 0, width: 0.3, depth: 0.5, thick: 0.2 }] } }), 'white'); assert.equal(await asked({ veil: { from: 0.4, to: 0.6 } }), 'white'); assert.equal(await asked({ flecks }), 'flecks'); field.dispose();
});

gpuTest('a cane that turns is as soft as the mean of many pictures of it standing still, one that the skin cuts and one seen aslant too', async () => {
  const field = createTurnedField(gpu.renderer).set(hollowBall(0.004)).bake(), step = TAU / 60;
  for (const [name, rod] of [['a round one', { width: 0.10, depth: 0.5, thick: 0.6 }], ['one in the skin', { width: 0.20, depth: 0, thick: 0.4 }]]) for (const x of [0, 0.08]) for (const white of [0, 1]) {
    const o = { white, x, ...(white ? {} : { from: 'hollow', fov: x ? 3 : 9 }), canes: { count: 60, rods: [{ at: 0.3, ...rod }] } }, still = await pictures(field, o), off = []; for (const part of [0.05, 0.2]) { const sum = new Float64Array(288 * 48), turns = await pictures(field, { ...o, sweep: step * part }); for (let k = 0; k < 24; k++) (await still.draw(288, step * part * ((k + 0.5) / 24 - 0.5))).forEach((v, i) => { sum[i] += v / 24; }); off.push(apartBy(await turns.draw(288), sum)); turns.end(); } still.end();
    if (process.env.SHOW) console.log(`${name}, ${x ? 'aslant' : 'straight on'}, ${white ? 'how white' : 'what comes through'}: ${off.map(v => v.toFixed(4))} off`); for (const v of off) assert.ok(v < 0.007, `${name}, ${x ? 'aslant' : 'straight on'}, ${white ? 'how white' : 'what comes through'}: ${off} off`);
  }
  field.dispose();
});

gpuTest('of two canes that one look takes in both are seen: no line where the one takes over from the other', async () => {
  // a thin one and one three times as deep beside it, both a little milky, in motion: against the mean of many stills; and how sharply the brightness turns, from one pixel to the next
  const field = createTurnedField(gpu.renderer).set(hollowBall(0.004)).bake(), step = TAU / 60, W = 1152, o = { white: 1, S: 2000, canes: { count: 60, rods: [{ at: 0.20, width: 0.04, depth: 0.1, thick: 0.05 }, { at: 0.28, width: 0.04, depth: 0.1, thick: 0.15 }] } }, still = await pictures(field, o);
  const bends = a => { let m = 0; for (let i = 96 * W + 2; i < 97 * W - 3; i++) m = Math.max(m, Math.abs(a[i + 1] - a[i] - (a[i] - a[i - 1] + a[i + 2] - a[i + 1]) / 2)); return m; };
  for (const part of [0.1, 0.2, 0.4]) { const sum = new Float64Array(W * W / 6), turns = await pictures(field, { ...o, sweep: step * part }); for (let k = 0; k < 48; k++) (await still.draw(W, step * part * ((k + 0.5) / 48 - 0.5))).forEach((v, i) => { sum[i] += v / 48; }); const got = await turns.draw(W), off = apartBy(got, sum), [a, b] = [bends(got), bends(sum)]; turns.end();
    if (process.env.SHOW) console.log(`turned by ${part} of a repeat: ${off.toFixed(4)} off; it bends by ${a.toFixed(4)} at the most, the stills by ${b.toFixed(4)}`); assert.ok(off < 0.004, `turned by ${part} of a repeat: ${off} off`); assert.ok(a < 1.5 * b, `turned by ${part} of a repeat: ${a} from one pixel to the next, and ${b} in the mean of the stills`); }
  still.end(); field.dispose();
});

gpuTest('canes set in the skin and in its colour are as white, and let as much by, from however far they are seen, straight on and aslant', async () => {
  const N = 60, field = createTurnedField(gpu.renderer).set(hollowBall(0.004)).bake(), rods = [{ at: 0, width: 0.145, depth: 0.012, thick: 0.165 }, { at: 0.44, width: 0.038, depth: 0.008, thick: 0.092 }, { at: 0.58, width: 0.038, depth: 0.008, thick: 0.092 }];
  for (const [from, x] of [['outside', 0], ['outside', 0.05], ['outside', 0.08], ['hollow', 0], ['hollow', 0.05]]) for (const white of [1, 0]) { const reach = Math.sqrt(R * R - x * x), p = await pictures(field, { white, S: 7500, x, from, blue: 12000, fov: 2 * Math.atan(TAU * R / N / 2 / (from === 'hollow' ? reach : 1 - reach)) * 180 / Math.PI, coats: [{ glass: 'cobalt', from: 0, to: 0.02 }], canes: { count: N, rods } }), all = [];
    for (const per of [200, 50, 25, 12, 6, 3, 2, 1]) { let q = 0; for (let k = 0; k < 8; k++) q += mean(await p.draw(per * 6, TAU / N * k / 8)) / 8; all.push(q); } p.end(); const [near, ...far] = all;
    if (process.env.SHOW) console.log(`from ${from}, ${x ? `aslant (${x})` : 'straight on'}, ${white ? 'how white' : 'what comes through'}: ${near.toFixed(4)} close to; 50, 25, 12, 6, 3, 2 pixels and one to a repeat: ${far.map(v => v.toFixed(4))}`); for (const v of far) assert.ok(Math.abs(v / near - 1) < (from === 'hollow' ? 0.05 : 0.09), `from ${from}, ${x} m aside, ${white ? 'how white' : 'what comes through'}: ${far} by the size of a pixel, ${near} close to`); }
  field.dispose();
});

gpuTest('what goes by beside a cane in dark glass is dimmed, and what is on its way through the cane is not: as much comes through in however many pieces the way is taken, and however large a pixel', async () => {
  // (a cane that is there from skin to skin, in a heavy wall one half of which is dark. From the hollow, through one wall)
  const N = 60, field = createTurnedField(gpu.renderer).set(hollowBall(0.020)).bake(), rod = { at: 0.3, width: 0.20, depth: 0.5, thick: 0.9 };
  for (const [what, coat] of [['its outer half', { from: 0, to: 0.5 }], ['its inner half', { from: 0.5, to: 1 }]]) for (const pieces of [1, 2, 4]) {
    const p = await pictures(field, { from: 'hollow', blue: 200, fov: 3, pieces, coats: [{ glass: 'cobalt', ...coat }], canes: { count: N, rods: [rod] } }), off = [0, 0, 0]; let all = 0; for (let k = 0; k < 4; k++) { const turn = TAU / N * k / 4, big = await p.draw(1152, turn); all += mean(big) / 4; for (const [i, W] of [144, 36, 12].entries()) off[i] += apartBy(await p.draw(W, turn), evened(big, 1152, W)) / 4; } p.end();
    if (process.env.SHOW) console.log(`dark in ${what}, in ${pieces} pieces at the most: ${all.toFixed(4)} comes through on the whole; ${off.map(v => v.toFixed(4))} off, by the size of a pixel`); for (const v of off) assert.ok(all > 0.05 && v < 0.002, `dark in ${what}, in ${pieces} pieces at the most: ${off} off, of ${all}`);
  }
  field.dispose();
});

gpuTest('light that comes through one milky cane meets the next: a heavy ball full of them, in however many pieces the way is taken, against each ray followed step by step', async () => {
  const N = 120, T = 0.040, rod = { at: 0.3, width: 0.30, depth: 0.10, thick: 0.20 }, X = 0.05, fov = 0.5, k = Math.tan(fov * Math.PI / 360) * 6, field = createTurnedField(gpu.renderer).set(hollowBall(T)).bake();
  const white = (x, z) => { const w = (R - Math.hypot(x, z)) / T; if (w < 0 || w > 1) return false; let u = Math.atan2(x, z) * N / TAU - rod.at; u -= Math.round(u); return (u / (rod.width / 2)) ** 2 + ((w - rod.depth) / (rod.thick / 2)) ** 2 < 1; };
  for (const S of [100, 400]) {
    let law = 0; const M = 160, ds = 4e-5; for (let i = 0; i < M; i++) { const dx = ((i + 0.5) / M * 2 - 1) * k; let l = 0; for (let t = 0.9; t < 1.1; t += ds) if (white(X + dx * t, 1 - t)) l += ds; law += Math.exp(-4 / 3 * S * l * Math.hypot(dx, 1)) / M; }
    const got = []; for (const pieces of [4, 8, 20]) { const p = await pictures(field, { S, x: X, fov, pieces, canes: { count: N, rods: [rod] } }); let q = 0; for (let j = 0; j < 4; j++) q += mean(await p.draw(576, TAU / N * j / 4)) / 4; got.push(q); p.end(); }
    if (process.env.SHOW) console.log(`S ${S}: ${got.map(v => v.toFixed(4))} comes through, in 4, 8 and 20 pieces at the most; step by step ${law.toFixed(4)}`); for (const v of got) assert.ok(Math.abs(v - law) < 0.02, `S ${S}: ${got} comes through, in 4, 8 and 20 pieces at the most, and step by step ${law}`);
  }
  field.dispose();
});

gpuTest('a coat that varies: twice as strong all over is a coat of twice the strength, and where it is thicker less comes through', async () => {
  const optics = greyOptics(await import('three/tsl')), shot = { look: [0, 0.03, 0.09], fov: 9, size: [480, 135], row: 40, optics, warp: [] }, coat = (strength, vary) => ({ ...shot, coats: [{ glass: 'orange', from: 0.2, to: 0.8, strength, ...(vary ? { vary } : {}) }] });
  const [plain, twice, varied, half] = [await vanish(bowl, [0, 0.12, 0.7], 24, coat(0.01)), await vanish(bowl, [0, 0.12, 0.7], 24, coat(0.02)), await vanish(bowl, [0, 0.12, 0.7], 24, coat(0.01, () => 2)), await vanish(bowl, [0, 0.12, 0.7], 24, coat(0.01, ({ turn }) => sin(turn).step(0).add(1)))].map(r => r.line);
  const apart = (a, b) => a.reduce((q, v, i) => q + Math.abs(v - b[i]), 0) / a.length; assert.ok(apart(twice, varied) < 1e-3, `twice by vary is ${apart(twice, varied).toFixed(4)} off twice by strength`); assert.ok(apart(plain, twice) > 0.02);
  assert.ok(apart(half, plain) > 0.002 && apart(half, twice) > 0.002, 'strong on one side only');
});

// (light that falls on the outside of the near wall, and on nothing else)
const BEFORE = ({ point, normal }) => step(0, normal.z).mul(step(0, point.z)).toVec3();
gpuTest('the coat over white canes counts for what of it is there: one that varies, one with gaps in it, and one told in parts', async () => {
  // a wall of 10 mm lit from before, and then glowing in the dark (the coat only)
  const { float, abs, clamp, max } = await import('three/tsl'), own = greyOptics(await import('three/tsl')), optics = { pass: (g, l) => (g === 'clear' ? vec3(1) : own.pass(g, l)), glow: (g, l) => (g === 'clear' ? vec3(0) : own.glow(g, l)) }, N = 16, repeat = TAU * R / N, W = 288, far = [];
  const look = async (T, rods, coats, S = 7500) => { const field = createTurnedField(gpu.renderer).set(hollowBall(T)).bake(), out = []; for (const hot of [0, 1]) { const p = await pictures(field, { white: 1, pure: true, S, hot, ior: 1.52, bounces: 24, optics, coats, canes: { count: N, rods }, fov: 2 * Math.atan(repeat / 2 / 6 / (1 - R)) * 180 / Math.PI, light: hot ? () => vec3(0) : BEFORE }); out.push(await p.draw(W)); p.end(); } field.dispose(); return out; };
  const worst = (a, b) => Math.max(...[0, 1].map(k => a[k].reduce((q, v, i) => Math.max(q, Math.abs(v - b[k][i])), 0))), rod = [{ at: 0, width: 0.30, depth: 0.5, thick: 0.2 }], thin = { glass: 'cobalt', from: 0.1, to: 0.2, strength: 0.1 };
  const none = worst(await look(0.010, rod, [{ ...thin, vary: () => float(0) }]), await look(0.010, rod, [])), tenth = worst(await look(0.010, rod, [{ ...thin, vary: () => float(0.1) }]), await look(0.010, rod, [{ ...thin, strength: 0.01 }]));
  if (process.env.SHOW) console.log(`none of it by \`vary\`, against no coat: ${none.toFixed(4)} off at the most; a tenth by \`vary\` against a tenth of the strength: ${tenth.toFixed(4)}`); assert.ok(none < 0.002, `none of a coat is ${none} off no coat`); assert.ok(tenth < 0.002, `a tenth of it by vary is ${tenth} off a tenth of the strength`);
  // from skin to skin, in one or as three that touch: over canes in the middle of the wall, nearer the outer skin, and so thick that they and it have one middle
  for (const [name, r, strength] of [['canes in the middle', rod[0], 0.01], ['canes in the middle, a darker one', rod[0], 0.04], ['canes nearer the skin', { ...rod[0], depth: 0.3 }, 0.01], ['canes half as deep as the wall', { ...rod[0], thick: 0.5 }, 0.01]]) {
    const one = await look(0.010, [r], [{ glass: 'cobalt', from: 0, to: 1, strength }]), three = await look(0.010, [r], [[0, 0.35], [0.35, 0.65], [0.65, 1]].map(([from, to]) => ({ glass: 'cobalt', from, to, strength }))), off = worst(one, three), c = counted(r.depth === 0.5 ? r : { ...r, depth: 1 - r.depth }, 0, { H: 0.010, repeat, S: 7500, coat: { from: 0, to: 1, k: grey.cobalt * strength } }), i = 24 * W + W / 2;
    if (process.env.SHOW) console.log(`${name}: in one part and in three ${off.toFixed(4)} apart at the most; sends back ${one[0][i].toFixed(4)}, counted ${c.back.toFixed(4)}; glows ${one[1][i].toFixed(4)}, counted ${c.kept.toFixed(4)}`); far.push([name, off, one[0][i] - c.back, one[1][i] - c.kept]);
  }
  // and with a gap over each cane, 24 mm wide, in the skin of a wall of 5 mm: light gets in there, and what the skins throw to and fro meets the coat beside it
  const gap = 0.024, coat = { glass: 'cobalt', from: 0, to: 0.1, strength: 1, vary: ({ turn, blur }) => { const u = float(turn).mul(N / TAU), w = abs(u.sub(u.add(0.5).floor())).mul(repeat), b = max(float(blur).mul(R), 1e-5); return clamp(w.sub(gap / 2).div(b).add(0.5), 0, 1); } }, thread = { at: 0, width: 0.055, depth: 0.5, thick: 0.4 };
  const [lit, hot] = await look(0.005, [thread], [coat]), g = counted(thread, 0, { H: 0.005, repeat, S: 7500, coat: { from: 0.9, to: 1, k: grey.cobalt, gap }, N: 8000 }), i = 24 * W + W / 2; if (process.env.SHOW) console.log(`under a gap: sends back ${lit[i].toFixed(4)}, counted ${g.back.toFixed(4)}; glows ${hot[i].toFixed(4)}, counted ${g.kept.toFixed(4)}`); far.push(['under a gap', 0, lit[i] - g.back, hot[i] - g.kept, 0.06]);
  // (the gap has a limit of its own. What the skins throw to and fro meets the coat as if it lay evenly round about, as much of it as there is on the whole, and here all of it lies aside and is as good as black: 0.04 too much is sent back and 0.05 too little kept, which is known and not mended)
  for (const [name, off, a, b, most = 0.05] of far) { assert.ok(off < 0.008, `${name}: in one part and in three ${off} apart`); assert.ok(Math.abs(a) < most && Math.abs(b) < most, `${name}: sends back ${a} more than counted, glows ${b} more`); }
});

gpuTest('a cane that the skin only just cuts: no step along the edge of its flat face, and as white as light paths counted one by one have it', async () => {
  const N = 16, T = 0.010, repeat = TAU * R / N, W = 576, S = 7500, field = createTurnedField(gpu.renderer).set(hollowBall(T)).bake(), off = [];
  for (const thick of [0.165, 0.40]) for (const part of [0.45, 0.7, 0.9, 0.98, 1.1]) {
    const rod = { at: 0, width: 0.145, depth: part * thick / 2, thick }, half = rod.width / 2 * repeat, wide = 1.3 * half, p = await pictures(field, { white: 1, pure: true, S, ior: 1.52, bounces: 24, light: BEFORE, canes: { count: N, rods: [rod] }, fov: 2 * Math.atan(wide / 6 / (1 - R)) * 180 / Math.PI }), a = (await p.draw(W)).subarray(48 * W, 49 * W); p.end();
    let step = 0; for (let i = Math.ceil(W / 2 * (1 - 0.94 / 1.3)); i < W / 2 * (1 + 0.94 / 1.3); i++) step = Math.max(step, Math.abs(a[i + 1] - a[i])); const row = [0, 0.3, 0.6, 0.85].map(x => { const v = a[Math.round(W / 2 - 0.5 + x / 1.3 * W / 2)], c = counted({ ...rod, depth: 1 - rod.depth }, x, { H: T, repeat, S, coat: { from: 0, to: 0, k: 0 }, N: 2500 }).back; off.push(v - c); return `${v.toFixed(3)} (${c.toFixed(3)})`; });
    if (process.env.SHOW) console.log(`its middle ${part} of its half depth under the skin, ${thick} thick: from its middle to its edge ${row.join(' ')}, counted in brackets; the greatest step ${step.toFixed(4)}`); assert.ok(step < 0.03, `middle ${part} of its half depth, ${thick} thick: a step of ${step} between two pixels`);
  }
  field.dispose(); const rms = Math.sqrt(mean(off.map(v => v * v))), most = Math.max(...off.map(Math.abs)); if (process.env.SHOW) console.log('off by', rms.toFixed(4), 'on the whole,', most.toFixed(3), 'at the most'); assert.ok(rms < 0.08 && most < 0.2, `${rms} off on the whole, ${most} at the most`);
});

gpuTest('canes that clear with the heat, in turned glass hotter inside than out: each is as clear as it is hot where it lies, in a thin wall and in one so thick that the way is taken in two; and white under a cool coat is no brighter than that coat is hot', async () => {
  const N = 16, { float, exp } = await import('three/tsl'), keeps = c => float(1).sub(float(c).sub(600).mul(0.95 / 300)), heat = ({ w }) => float(w).mul(300).add(600), W = 144, i = 12 * W + W / 2;
  for (const [T, depth] of [[0.005, 0.1], [0.005, 0.85], [0.0085, 0.5], [0.0095, 0.5], [0.0095, 0.1]]) { const field = createTurnedField(gpu.renderer).set(hollowBall(T)).bake(), rod = { at: 0, width: 0.5, depth, thick: 0.1 }, see = async temperature => { const p = await pictures(field, { S: 3000, from: 'hollow', fov: 1, pieces: 10, temperature, canes: { count: N, rods: [rod], keeps } }), a = await p.draw(W); p.end(); return a[i]; }, got = await see(heat), want = await see(() => float(600 + 300 * depth));
    field.dispose(); if (process.env.SHOW) console.log(`a wall of ${T * 1e3} mm, canes at ${depth}: ${got.toFixed(4)} comes through, ${want.toFixed(4)} where all of the glass is as hot as they are`); assert.ok(Math.abs(got - want) < 0.005, `${T * 1e3} mm, canes at ${depth}: ${got} comes through, ${want} where all is as hot as they are`); }
  // (only the coat glows, and it lies in the outer tenth of the wall: so how hot the rest is makes no difference)
  const field = createTurnedField(gpu.renderer).set(hollowBall(0.005)).bake(), optics = { pass: (g, l) => (g === 'cobalt' ? exp(float(l).mul(-9000)).toVec3() : vec3(1)), glow: (g, l, c) => (g === 'cobalt' ? float(1).sub(exp(float(l).mul(-9000))).mul(exp(float(c).sub(615).div(60))).toVec3() : vec3(0)) };
  const glows = async temperature => { const p = await pictures(field, { white: 1, pure: true, S: 7500, hot: 1, ior: 1.52, bounces: 24, optics, light: () => vec3(0), temperature, fov: 0.2, coats: [{ glass: 'cobalt', from: 0, to: 0.1 }], canes: { count: N, rods: [{ at: 0, width: 0.3, depth: 0.5, thick: 0.2 }] } }), a = await p.draw(W); p.end(); return a[i]; }, got = await glows(heat), want = await glows(() => float(615)); field.dispose();
  if (process.env.SHOW) console.log(`white behind a cool coat: ${got.toFixed(4)}, ${want.toFixed(4)} where all of the glass is as cool`); assert.ok(Math.abs(got / want - 1) < 0.05 && got < 1.01, `white behind a cool coat: ${got}, and ${want} where all of the glass is as cool`);
});

gpuTest('canes so close together that light leaving one is caught by the next, against light paths counted one by one, from a thirtieth of a millimetre from one to the next to ten', async () => {
  // in the outer fifth of a clear wall of 5 mm, a coat under them: what they send back on the whole, what they let by to be kept
  const T = 0.005, S = 7500, rod = { at: 0, width: 0.22, depth: 0.12, thick: 0.16 }, k = grey.cobalt, own = greyOptics(await import('three/tsl')), optics = { pass: (g, l) => (g === 'clear' ? vec3(1) : own.pass(g, l)), glow: (g, l) => (g === 'clear' ? vec3(0) : own.glow(g, l)) }, field = createTurnedField(gpu.renderer).set(hollowBall(T)).bake();
  for (const every of [0.03, 0.1, 0.3, 1, 3, 10]) { const N = Math.round(TAU * R / every * 1e3), repeat = TAU * R / N, o = { white: 1, pure: true, S, ior: 1.52, bounces: 24, optics, coats: [{ glass: 'cobalt', from: 0.5, to: 0.7 }], canes: { count: N, rods: [rod] }, fov: 2 * Math.atan(repeat / 2 / 6 / (1 - R)) * 180 / Math.PI }, all = [];
    for (const hot of [0, 1]) { const p = await pictures(field, { ...o, hot, ...(hot && { light: () => vec3(0) }) }); let q = 0; for (let j = 0; j < 4; j++) q += mean((await p.draw(144, TAU / N * j / 4)).subarray(12 * 144, 13 * 144)) / 4; all.push(q); p.end(); }
    const c = counted({ ...rod, depth: 1 - rod.depth }, 'anywhere', { H: T, repeat, S, coat: { from: 0.3, to: 0.5, k }, N: 3000 }); if (process.env.SHOW) console.log(`${every} mm from one to the next: send back ${all[0].toFixed(4)}, counted ${c.back.toFixed(4)}; the wall glows ${all[1].toFixed(4)}, counted ${c.kept.toFixed(4)}`);
    assert.ok(Math.abs(all[0] - c.back) < 0.03 && Math.abs(all[1] - c.kept) < 0.03, `${every} mm from one to the next: send back ${all[0]}, counted ${c.back}; the wall glows ${all[1]}, counted ${c.kept}`); }
  field.dispose();
});

gpuTest('the ends of what may be asked of a cane give numbers: a sliver of a rod, none of them there, a look along the axis', async () => {
  const field = createTurnedField(gpu.renderer).set(hollowBall(0.005)).bake(), N = 16;
  for (const [name, rod, more] of [['a hundredth of it in the glass', { depth: -0.49, thick: 1, width: 0.3 }], ['half of that', { depth: -0.495, thick: 1, width: 0.3 }], ['a sliver at the inner skin', { depth: 1.1485, thick: 0.3, width: 0.3 }], ['every one of them missing', { depth: 0.3, thick: 0.2, width: 0.3, missing: 1 }], ['no wider than nothing', { depth: 0.3, thick: 0.2, width: 1e-4 }], ['wider than their room', { depth: 0.3, thick: 0.2, width: 2 }]]) for (const S of [7500, 20000, 1e6]) for (const white of [0, 1]) for (const x of [0, 0.09]) {
    const p = await pictures(field, { white, S, x, fov: 3, ior: 1.52, bounces: 12, canes: { count: N, rods: [{ at: 0, ...rod }] }, ...more }), a = await p.draw(192); p.end(); let bad = 0, least = 1, most = 0; for (const v of a) { if (!Number.isFinite(v)) bad++; else { least = Math.min(least, v); most = Math.max(most, v); } } assert.ok(!bad && least >= 0 && most < 1.003, `${name}, S ${S}, ${white ? 'how white' : 'what comes through'}, ${x} m aside: ${bad} pixels are no number, the others from ${least} to ${most}`); }
  field.dispose(); const down = await vanish(bowl, [0, 0.6, 1e-9], 12, { light: () => vec3(1), white: [1, 1, 1], look: [0, 0, 0], fov: 4, canes: { count: N, rods: [{ at: 0, depth: 0.5, thick: 0.3, width: 0.3 }] } }); assert.ok(Number.isFinite(down.mean) && down.most < 1.002 && down.least > 0.9, `along the axis: from ${down.least} to ${down.most}, ${down.mean} on the whole`);
});

gpuTest('when the legs run out it is the faintest light that is let go: few bounces read as many do, flakes or none', async () => {
  // a wall full of flakes, each of which throws a ray aside: the outer skin's own reflection, put by first, must not be the one that is lost (it
  // was, and left ragged patches)
  const optics = greyOptics(await import('three/tsl')), { step } = await import('three/tsl'), shot = { look: [0, 0.03, 0.09], fov: 9, size: [480, 135], optics, coats: [{ glass: 'orange', from: 0.2, to: 0.8, strength: 0.02 }], surroundings: ({ dir }) => step(dir.y, 0).mul(0.9).add(0.1).toVec3(),
    flecks: [{ depth: 0.86, around: 300, along: 0.002, size: [0.0002, 0.0006], share: 0.8, tilt: 0.35, colour: [0.95, 0.5, 0.2], shine: 0.7, soft: 0.4 }] };
  const apart = []; for (const row of [30, 50, 60, 70, 80]) {
    const few = (await vanish(bowl, [0, 0.12, 0.7], 14, { ...shot, row })).line, many = (await vanish(bowl, [0, 0.12, 0.7], 60, { ...shot, row })).line;
    apart.push(few.reduce((q, v, i) => q + Math.abs(v - many[i]), 0) / few.length); if (process.env.SHOW) console.log('row', row, 'reads', (many.reduce((q, v) => q + v, 0) / many.length).toFixed(3), 'and is', apart.at(-1).toFixed(4), 'off');
  }
  const off = apart.reduce((q, v) => q + v, 0) / apart.length; assert.ok(off < 0.008, `14 bounces read ${off.toFixed(4)} off what 60 do`);
});

gpuTest('the outer skin\'s own mirror image is whole, however few the bounces', async () => {
  // a lamp behind the eye, mirrored in a shell. A ray that goes on through both its walls first has used up five bounces before it is out again: the mirror image must not be what is left
  const { step } = await import('three/tsl'), W = 480, away = 0.6, r = R + H / 2, lamp = 0.6, wide = 0.18, shot = { look: [0, 0, 0], fov: 2 * Math.atan(wide * 135 / W) * 180 / Math.PI, size: [W, 135], row: 67, warp: [], surroundings: ({ dir }) => step(lamp, dir.z).mul(10).toVec3() };
  const share = c => { const s = Math.sqrt(1 - c * c) / 1.52, q = Math.sqrt(1 - s * s), a = (c - 1.52 * q) / (c + 1.52 * q), b = (q - 1.52 * c) / (q + 1.52 * c); return (a * a + b * b) / 2; };
  for (const bounces of [3, 4, 5, 24]) {
    const { line } = await vanish(shell, [0, 0, away], bounces, shot); let seen = 0, least = 9;
    for (let i = 0; i < W; i++) { const x = ((i + 0.5) / W * 2 - 1) * wide, l = Math.hypot(x, 1), d = [x / l, -1 / l], b = away * d[1], q = b * b - away * away + r * r; if (q <= 0) continue;
      const far = -b - Math.sqrt(q), n = [far * d[0] / r, (away + far * d[1]) / r], c = -(d[0] * n[0] + d[1] * n[1]); if (d[1] + 2 * c * n[1] < lamp + 0.02) continue; seen++; least = Math.min(least, line[i] / (10 * share(c))); }
    if (process.env.SHOW) console.log(bounces, 'bounces:', seen, 'pixels mirror the lamp, at least', least.toFixed(3), 'of what the skin alone sends back'); assert.ok(seen > 100 && least > 0.98, `${bounces} bounces: of ${seen} pixels one reads ${least.toFixed(3)} of what the outer skin alone sends back`);
  }
});

gpuTest('a cased wall: what is in the casing is told from the inner skin, however thick the wall; where a cane lies, and that it wanders', async () => {
  const { renderer } = gpu, { Fn, instancedArray, instanceIndex, vec4, float, uniform } = await import('three/tsl'), { rodOf } = await import('../../src/nodes/glass.js'), N = 64;
  // a flat floor 12 mm thick with a foot ring under it, running out into a 4 mm wall
  const foot = wallProfile({ skins: [[0, 0.003, 0, 0.012], [0.02, 0.003, 0.02, 0.0125], [0.028, 0.000, 0.028, 0.0132], [0.034, 0.000, 0.034, 0.0140], [0.038, 0.006, 0.037, 0.0146], [0.06, 0.0165, 0.058, 0.0205], [0.09, 0.034, 0.087, 0.0372], [0.12, 0.06, 0.1165, 0.0620]] }), field = createTurnedField(renderer).set(foot).bake(), CASE = 0.0035, shape = glassShape(field, [], [], null, null, null, uniform(CASE)), out = instancedArray(N * 2, 'vec4');
  // down through the floor from just under its inner skin; at each step: how far down, and what the glass says of the place
  const from = [0.031, 0.0136];
  renderer.compute(Fn(() => { const down = float(instanceIndex.mod(N)).add(0.5).div(N).mul(0.012), g = shape.inGlass(vec3(from[0], float(from[1]).sub(down), 0)).toVar(); out.element(instanceIndex).assign(vec4(down, g.z, g.w, shape.casing(vec3(from[0], from[1], 0), vec3(from[0], 0.0001, 0)))); })().compute(N));
  const v = new Float32Array(await renderer.getArrayBufferAsync(out.value)); for (let i = 0; i < N; i++) { const [down, w, h, c] = v.subarray(4 * i, 4 * i + 4); assert.ok(Math.abs(h - CASE) < 1e-5 && Math.abs((1 - w) * CASE - down) < 2.5e-4, `${(down * 1e3).toFixed(2)} mm down it reads w ${w.toFixed(3)} in a casing of ${(h * 1e3).toFixed(2)} mm`); assert.ok(Math.abs(c - CASE / 0.0135) < 0.01, `the casing is ${c.toFixed(3)} of the way down`); }
  // round the lip, on the glass itself, it goes from the outer skin to the inner one and nowhere else (it ran wild there, and the canes frayed)
  const lip = foot.surface.subarray((foot.surface.length / 12 - 1 - Math.round((foot.surface.length / 12 - 32) / 2) - 31) * 12), at_ = i => { const S = foot.surface, M = S.length / 12, first = (M - 32) / 2, k = Math.round(first + 32 * i / (N - 1)) * 12; return [S[Math.min(k, S.length - 12)], S[Math.min(k, S.length - 12) + 1]]; }, spots = Array.from({ length: N }, (_, i) => at_(i)), { uniformArray } = await import('three/tsl'), table = uniformArray(spots.map(([x, y]) => new gpu.THREE.Vector2(x, y)), 'vec2');
  renderer.compute(Fn(() => { const p = table.element(instanceIndex), g = shape.inGlass(vec3(p.x, p.y, 0)).toVar(); out.element(instanceIndex).assign(vec4(g.y, g.z, g.w, 0)); })().compute(N)); const q = new Float32Array(await renderer.getArrayBufferAsync(out.value)); let odd = 0; for (let i = 0; i < N; i++) if (!(q[4 * i + 1] > -0.12 && q[4 * i + 1] < 1.12)) odd++; assert.ok(lip.length && odd === 0, `${odd} of ${N} points on the lip lie outside the wall: ${Array.from({ length: N }, (_, i) => q[4 * i + 1].toFixed(2)).join(' ')}`);
  // a rod: the same place every time, no more aside than it may be, and to and fro along the wall
  const rod = { at: 0.3, width: 0.2, uneven: 0.5, stray: 0.1, wander: [0.05, 0.04] }; renderer.compute(Fn(() => { const i = float(instanceIndex), r = rodOf(rod, 1, i.div(8).floor(), i.mod(8).mul(0.005)); out.element(instanceIndex).assign(vec4(r.at, r.half, 0, 0)); })().compute(N));
  const p = new Float32Array(await renderer.getArrayBufferAsync(out.value)); let most = 0, apart = 0; for (let i = 0; i < N; i++) { most = Math.max(most, Math.abs(p[4 * i] - 0.3)); assert.ok(p[4 * i + 1] >= 0.05 - 1e-6 && p[4 * i + 1] <= 0.15 + 1e-6); if (i % 8) apart = Math.max(apart, Math.abs(p[4 * i] - p[4 * i - 4])); } assert.ok(most <= 0.1 + 1e-6 && apart > 0.01, `it strays ${most.toFixed(3)} and moves ${apart.toFixed(3)} from one place to the next`); field.dispose();
});

gpuTest('a rod that `thins` gets wider and narrower along the wall, by no more than it was told, and no two alike; and where it is wider there is as much less of it one behind the other: across it there lies as much white everywhere', async () => {
  const { renderer } = gpu, { Fn, instancedArray, instanceIndex, vec4, float } = await import('three/tsl'), { rodOf } = await import('../../src/nodes/glass.js'), RODS = 12, ALONG = 64, out = instancedArray(RODS * ALONG, 'vec4');
  const wide = async rod => { renderer.compute(Fn(() => { const i = float(instanceIndex), r = rodOf(rod, 1, i.div(ALONG).floor(), i.mod(ALONG).mul(0.1 / ALONG)); out.element(instanceIndex).assign(vec4(r.at, r.half, r.half.mul(r.much ?? 1), 0)); })().compute(RODS * ALONG)); return new Float32Array(await renderer.getArrayBufferAsync(out.value)); };
  const even = await wide({ at: 0.3, width: 0.2, uneven: 0.4 }), thins = await wide({ at: 0.3, width: 0.2, uneven: 0.4, thins: [0.3, 0.05] }), shapes = [];
  for (let k = 0; k < RODS; k++) {
    const own = Array.from({ length: ALONG }, (_, i) => thins[4 * (k * ALONG + i) + 1] / even[4 * (k * ALONG + i) + 1]), least = Math.min(...own), most = Math.max(...own); shapes.push(own);
    assert.ok(least >= 0.7 - 1e-5 && most <= 1.3 + 1e-5, `rod ${k} is from ${least.toFixed(3)} to ${most.toFixed(3)} times as wide as it would be`); assert.ok(least < 0.85 && most > 1.15, `rod ${k} hardly changes: from ${least.toFixed(3)} to ${most.toFixed(3)}`);
    for (let i = 0; i < ALONG; i++) { assert.equal(thins[4 * (k * ALONG + i)], even[4 * (k * ALONG + i)], 'it stays in its place'); assert.ok(Math.abs(thins[4 * (k * ALONG + i) + 2] / even[4 * (k * ALONG + i) + 1] - 1) < 1e-5, 'and holds as much white'); }
  }
  for (let k = 1; k < RODS; k++) assert.ok(Math.max(...shapes[k].map((v, i) => Math.abs(v - shapes[k - 1][i]))) > 0.1, `rods ${k - 1} and ${k} thin alike`);
  // and so it is drawn: one that lets nearly all by, seen through one wall, row by row: how wide it is, and how much of it there is in the way
  const field = createTurnedField(renderer).set(hollowBall(0.005)).bake(), W = 288, p = await pictures(field, { S: 50, from: 'hollow', fov: 2.6, canes: { count: 16, rods: [{ at: 0, width: 0.3, depth: 0.5, thick: 0.4, lens: 2, thins: [0.5, 0.004] }] } }), px = await p.draw(W); p.end(); field.dispose();
  const rows = Array.from({ length: W / 6 }, (_, j) => px.subarray(j * W, (j + 1) * W)), broad = rows.map(r => r.filter(v => v < 0.998).length), holds = rows.map(r => r.reduce((q, v) => q - Math.log(v), 0)), all = mean(holds), off = Math.max(...holds.map(v => Math.abs(v / all - 1)));
  if (process.env.SHOW) console.log(`from ${Math.min(...broad)} to ${Math.max(...broad)} pixels wide, and holds as much but for ${(off * 100).toFixed(2)} %`); assert.ok(Math.max(...broad) > 1.4 * Math.min(...broad), 'it is hardly wider anywhere'); assert.ok(off < 0.02, `there is ${off} more or less of it somewhere`);
});

gpuTest('what a rod has by chance can be reckoned off the graphics card too, up to repeat 6700: where it lies, how broad it is there, and over what length of its own it gets wider and narrower', async () => {
  const { renderer } = gpu, { Fn, hash, instancedArray, instanceIndex, vec4, float } = await import('three/tsl'), { chanceOf, rodOf } = await import('../../src/nodes/glass.js'), MANY = 6700, ALONG = 6, out = instancedArray(MANY * ALONG, 'vec4'), rod = { at: 0.3, width: 0.2, uneven: 0.5, stray: 0.1, wander: [0.05, 0.04], thins: [0.3, 0.05, 0.4] };
  // (three.js's hash() of a whole number; and what rodOf says of itself, in full numbers)
  const hashed = x => { const s = Math.trunc(x) >>> 0, a = (Math.imul(s, 747796405) + 2891336453) >>> 0, w = Math.imul(((a >>> ((a >>> 28) + 4)) ^ a) >>> 0, 277803737) >>> 0; return (((w >>> 22) ^ w) >>> 0) / 4294967296; };
  // (and those that a glass is handed are the ones that the card draws, each by its name)
  let apart_ = 0; const names = { place: [3.77, 17.3, 11], broad: [7.13, 31.7, 3], strays: [5.77, 13.7, 23], pace: [4.57, 29.3, 17], wave: [6.19, 11.3, 31], ripple: [8.83, 7.9, 43], there: [5.31, 23.9, 7], stops: [9.71, 41.3, 5] };
  for (const [name, [a, b, c]] of Object.entries(names)) for (const ri of [0, 1, 2]) { renderer.compute(Fn(() => { out.element(instanceIndex).assign(vec4(hash(float(instanceIndex).mul(a).add(ri * b + c + 0.005)), 0, 0, 0)); })().compute(MANY)); const v = new Float32Array(await renderer.getArrayBufferAsync(out.value)); for (let k = 0; k < MANY; k++) apart_ = Math.max(apart_, Math.abs(v[4 * k] - chanceOf(name, ri, k))); }
  if (process.env.SHOW) console.log(`handed over and drawn on the card: ${apart_.toExponential(1)} apart`); assert.ok(apart_ < 1e-6, `handed over and drawn on the card: ${apart_} apart`);
  const own = (k, ri) => { const h = (a, b) => hashed(k * a + b + 0.005); return { at: rod.at + (h(3.77, ri * 17.3 + 11) - 0.5) * rod.stray, wide: 1 + rod.uneven * (h(7.13, ri * 31.7 + 3) * 2 - 1), phase: h(5.77, ri * 13.7 + 23) * TAU, waves: [h(6.19, ri * 11.3 + 31) * TAU, h(8.83, ri * 7.9 + 43) * TAU], fast: TAU / (0.05 * (1 + 0.4 * (h(4.57, ri * 29.3 + 17) * 2 - 1))) }; };
  for (const ri of [0, 1, 2]) { renderer.compute(Fn(() => { const i = float(instanceIndex), r = rodOf(rod, ri, i.div(ALONG).floor(), i.mod(ALONG).mul(0.013)); out.element(instanceIndex).assign(vec4(r.at, r.half, 0, 0)); })().compute(MANY * ALONG)); const v = new Float32Array(await renderer.getArrayBufferAsync(out.value)); let off = 0, least = 1, most = 0;
    for (let k = 0; k < MANY; k++) { const o = own(k, ri), over = TAU / o.fast; least = Math.min(least, over); most = Math.max(most, over); for (let j = 0; j < ALONG; j++) { const s = j * 0.013, at = o.at + 0.05 * Math.sin(s * TAU / 0.04 + o.phase), half = 0.1 * o.wide * (1 + 0.3 * (0.65 * Math.sin(s * o.fast + o.waves[0]) + 0.35 * Math.sin(2.3 * s * o.fast + o.waves[1]))); off = Math.max(off, Math.abs(v[4 * (k * ALONG + j)] - at), Math.abs(v[4 * (k * ALONG + j) + 1] - half)); } }
    if (process.env.SHOW) console.log(`rod ${ri} of ${MANY} repeats: ${off.toExponential(1)} of a repeat apart at the most; they take from ${(least * 1e3).toFixed(0)} to ${(most * 1e3).toFixed(0)} mm over it`); assert.ok(off < 1e-5, `rod ${ri}: ${off} of a repeat apart`); assert.ok(least < 0.0305 && most > 0.0695, `they take from ${least} to ${most} m`); }
  const field = createTurnedField(renderer).set(hollowBall(0.005)).bake(), glass = more => createGlass({ field, optics: { pass: () => vec3(1), glow: () => vec3(0) }, surroundings: () => vec3(0), light: () => vec3(0), canes: { count: 16, rods: [{ at: 0, width: 0.2, depth: 0.5, thick: 0.2, ...more }] } }); for (const thins of [[0.3], [0.3, 0], [0.3, 0.05, 1], [0.3, 0.05, -0.1], [0.3, 0.05, 0.1, 0.1]]) assert.throws(() => glass({ thins }), /`thins` is/, `${thins}`); for (const lens of [-1, 5, NaN]) assert.throws(() => glass({ lens }), /`lens` is 0 to 4/, `${lens}`); field.dispose();
});

gpuTest('another lot of rods is another, in the glass and in its shadow, each rod where it is reckoned to be; and the first lot comes back', async () => {
  const { renderer, THREE } = gpu, { Fn, instancedArray, instanceIndex, vec4, float, texture, uniform } = await import('three/tsl'), { rodOf } = await import('../../src/nodes/glass.js'), N = 16, W = 960, wide = 0.05, field = createTurnedField(renderer).set(hollowBall(0.005)).bake(), rod = { at: 0.2, width: 0.12, depth: 0.5, thick: 0.3, stray: 0.7, uneven: 0.4 };
  // (turned so that the middle of each repeat looks at the eye: how far aside its rod is seen there, by the middle of its white; and where rodOf has it)
  const p = await pictures(field, { white: 1, pure: true, S: 60000, canes: { count: N, rods: [rod] }, fov: 2 * Math.atan(wide / 6 / (1 - R)) * 180 / Math.PI }), out = instancedArray(N, 'vec4'), lot = uniform(0), at = Fn(() => { const r = rodOf(rod, 0, float(instanceIndex).add(lot.mul(N)), 0); out.element(instanceIndex).assign(vec4(r.at, r.half, 0, 0)); })().compute(N), r = R - 0.0025;
  const aside = a => { const x = -r * Math.sin(a), z = r * Math.cos(a); return x / (1 - z) * (1 - R); }, whole = [];
  for (const n of [0, 3, 0]) { p.U.lot.value = lot.value = n; renderer.compute(at); const q = new Float32Array(await renderer.getArrayBufferAsync(out.value)), rows = []; let off = 0;
    for (let k = 0; k < N; k++) { const a = (await p.draw(W, TAU / 4 - (k + 0.5) / N * TAU)).subarray(80 * W, 81 * W), mid = (q[4 * k] - 0.5) / N * TAU, half = q[4 * k + 1] / N * TAU, from = aside(mid + half) - 3e-4, to = aside(mid - half) + 3e-4; let sum = 0, all = 0; for (let i = 0; i < W; i++) { const x = ((i + 0.5) / W * 2 - 1) * wide; if (x > from && x < to) { sum += a[i]; all += a[i] * x; } } rows.push(a); off = Math.max(off, Math.abs(all / sum - (from + to) / 2)); }
    whole.push(rows); if (process.env.SHOW) console.log(`lot ${n}: rods seen ${(off * 1e3).toFixed(2)} mm from where they are reckoned to be, at the most`); assert.ok(off < 3e-4, `lot ${n}: a rod is seen ${off} m from its place`); }
  p.end(); const apart = (a, b) => mean(a.map((r, k) => mean(Array.from(r, (v, i) => Math.abs(v - b[k][i]))))); assert.ok(apart(whole[0], whole[2]) < 1e-6 && apart(whole[0], whole[1]) > 0.05, `${apart(whole[0], whole[2])} and ${apart(whole[0], whole[1])}`);
  // and its shadow is that of a rod which was put there: one round the whole bowl
  const M = 128, rt = new THREE.RenderTarget(M, M, { type: THREE.HalfFloatType }), quad = new THREE.QuadMesh(new THREE.MeshBasicNodeMaterial()), one = { depth: 0.5, thick: 0.3 }, own = { ...one, at: 0.2, width: 0.03, stray: 0.7, uneven: 0.4 }, throws = async (rod, n) => { const g = createGlass({ field: bowl_, optics: { pass: () => vec3(1), glow: () => vec3(0) }, surroundings: () => vec3(0), light: () => vec3(0), canes: { count: 1, rods: [rod] } }); g.U.lot.value = n; const c = createGlassCaustics(renderer, { glass: g, size: 0.5, res: M, sources: [{ name: 'lamp', points: [[0.05, 2, 0]] }] }).trace().update(0); quad.material.fragmentNode = vec4(texture(c.texture).level(0).rgb, 1); quad.material.needsUpdate = true; renderer.setRenderTarget(rt); quad.render(renderer); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, M, M); renderer.setRenderTarget(null); c.dispose(); return [Float64Array.from({ length: M * M }, (_, i) => THREE.DataUtils.fromHalfFloat(px[4 * i]))]; }, bowl_ = createTurnedField(renderer).set(bowl).bake();
  renderer.compute(Fn(() => { const r = rodOf(own, 0, float(instanceIndex), 0); out.element(instanceIndex).assign(vec4(r.at, r.half, 0, 0)); })().compute(N)); const q = new Float32Array(await renderer.getArrayBufferAsync(out.value)), first = await throws(own, 0); for (const n of [0, 5, 11]) { const a = await throws(own, n), b = await throws({ ...one, at: q[4 * n], width: 2 * q[4 * n + 1] }, 0); if (process.env.SHOW) console.log(`the shadow of lot ${n}: ${apart(a, b).toExponential(1)} from that of a rod put there, ${apart(a, first).toExponential(1)} from the first lot's`); assert.ok(apart(a, b) < 1e-5 && (n === 0 || apart(a, first) > 1e-3), `lot ${n}: ${apart(a, b)}, ${apart(a, first)}`); }
  rt.dispose(); bowl_.dispose();
  field.dispose();
});

gpuTest('a lot whose rods have a rhythm of their own: in the glass, pinched together or not, and in its shadow it is as if the rods had been told so; and the other lots are as they were', async () => {
  const { renderer, THREE } = gpu, { texture, vec4 } = await import('three/tsl'), W = 480, N = 16, field = createTurnedField(renderer).set(hollowBall(0.005)).bake(), rods = [{ at: 0.15, width: 0.12, depth: 0.5, thick: 0.3, stray: 0.2, uneven: 0.4, thins: [0.3, 0.02, 0.3] }, { at: 0.55, width: 0.05, depth: 0.4, thick: 0.2, stray: 0.1, uneven: 0.3, wander: [0.02, 0.03] }];
  const beat = [{ at: 0.02, times: 1.6 }, { at: 0.82, times: 0.6 }], rhythm = (lot, id, ri) => (lot === 3 ? beat[ri] : null), told = rods.map((r, i) => ({ ...r, at: beat[i].at, width: r.width * beat[i].times })), apart = (a, b) => { let sum = 0, most = 0; for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); sum += d; most = Math.max(most, d); } return [sum / a.length, most]; };
  for (const gathered of [null, [0.03, 2, 1]]) { const seen = async (list, more, lot) => { const p = await pictures(field, { white: 1, pure: true, S: 60000, canes: { count: N, rods: list, ...(gathered && { gathered }), ...more }, fov: 40 }); p.U.lot.value = lot; const a = await p.draw(W, 0.3); p.end(); return a; };
    const [own, so, before, first, was] = [await seen(rods, { rhythm }, 3), await seen(told, {}, 3), await seen(rods, {}, 3), await seen(rods, { rhythm }, 0), await seen(rods, {}, 0)], [far] = apart(own, so), [moved] = apart(own, before); if (process.env.SHOW) console.log(`${gathered ? 'pinched' : 'as laid'}: ${far.toExponential(1)} from rods that were told so, ${moved.toExponential(1)} from the lot without a rhythm; the first lot ${apart(first, was)[0].toExponential(1)} from what it was`);
    const [same] = apart(first, was); assert.ok(moved > 1e-3 && far < moved / 100, `${far} and ${moved}`); assert.ok(same < moved / 100, `${same}`); }   // (a hundredth of what the rhythm changes)
  const M = 128, rt = new THREE.RenderTarget(M, M, { type: THREE.HalfFloatType }), quad = new THREE.QuadMesh(new THREE.MeshBasicNodeMaterial()), bowl_ = createTurnedField(renderer).set(bowl).bake(), throws = async (canes, n) => { const g = createGlass({ field: bowl_, optics: { pass: () => vec3_(1), glow: () => vec3_(0) }, surroundings: () => vec3_(0), light: () => vec3_(0), canes: { count: N, ...canes } }); g.U.lot.value = n; const c = createGlassCaustics(renderer, { glass: g, size: 0.5, res: M, sources: [{ name: 'lamp', points: [[0.05, 2, 0]] }] }).trace().update(0); quad.material.fragmentNode = vec4(texture(c.texture).level(0).rgb, 1); quad.material.needsUpdate = true; renderer.setRenderTarget(rt); quad.render(renderer); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, M, M); renderer.setRenderTarget(null); c.dispose(); return Float64Array.from({ length: M * M }, (_, i) => THREE.DataUtils.fromHalfFloat(px[4 * i])); }, { vec3: vec3_ } = await import('three/tsl');
  const [own, so, before] = [await throws({ rods, rhythm }, 3), await throws({ rods: told }, 3), await throws({ rods }, 3)]; if (process.env.SHOW) console.log(`the shadow: ${apart(own, so)[0].toExponential(1)} from that of rods that were told so, ${apart(own, before)[0].toExponential(1)} from the lot without a rhythm`); assert.ok(apart(own, so)[0] < 1e-5 && apart(own, before)[0] > 1e-3, `${apart(own, so)[0]} and ${apart(own, before)[0]}`);
  const glass = canes => () => createGlass({ field, optics: { pass: () => vec3_(1), glow: () => vec3_(0) }, surroundings: () => vec3_(0), light: () => vec3_(0), canes: { count: N, rods, ...canes } }); assert.throws(glass({ rhythm: 3 }), /`rhythm` is a function/); assert.throws(glass({ rhythm, rods: [{ ...rods[0], stray: 0 }] }), /`stray` and `uneven`/); assert.throws(glass({ rhythm: () => ({ at: 0.6, times: 1 }) }), /reaches half a repeat/); assert.throws(glass({ rhythm: () => ({ at: 0.2 }) }), /gives \{ at, times \}/); assert.throws(glass({ rhythm, count: 400 }), /up to 512 rods/);
  rt.dispose(); bowl_.dispose(); field.dispose();
});

gpuTest('caustics keep the light: none lost far away, and a clear bowl only moves it', async () => {
  const { renderer, THREE } = gpu, field = createTurnedField(renderer).set(bowl).bake();
  const glass = createGlass({ field, optics: { pass: () => vec3(1), glow: () => vec3(0) }, surroundings: () => vec3(0), light: () => vec3(0) });
  const c = createGlassCaustics(renderer, { glass, size: 0.8, res: 256, sources: [{ name: 'lamp', points: [[0.05, 2, 0], [-0.05, 2, 0.05]] }] }).trace().update(0.3);
  const N = 256, rt = new THREE.RenderTarget(N, N, { type: THREE.HalfFloatType }), quad = new THREE.QuadMesh(new THREE.MeshBasicNodeMaterial()); const { texture, vec4 } = await import('three/tsl');
  quad.material.fragmentNode = vec4(texture(c.texture).level(0).rgb, 1); renderer.setRenderTarget(rt); quad.render(renderer); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, N, N), h = THREE.DataUtils.fromHalfFloat; let mean = 0, most = 0; for (let i = 0; i < N * N; i++) { const v = h(px[4 * i]); mean += v / N / N; most = Math.max(most, v); }
  assert.ok(Math.abs(h(px[0]) - 1) < 1e-3, 'far from the bowl the light is as it was');
  // a bowl reflects 4 % at each of its four skins and throws a little beyond the square: a few percent of its own shadow
  const shadow = Math.PI * 0.153 ** 2 / 0.64; assert.ok(mean < 1.001 && mean > 1 - 0.35 * shadow, `mean ${mean}, the bowl's shadow is ${shadow} of the square`); assert.ok(most > 1.3, `it gathers light somewhere (${most})`);
  // ribs in the glass gather the light into lines: brighter ones than smooth glass makes, and no more light in all; they turn with it
  const ribbed = createGlass({ field, optics: { pass: () => vec3(1), glow: () => vec3(0) }, surroundings: () => vec3(0), light: () => vec3(0), relief: ({ turn: a }) => vec2(sin(a.mul(36)).mul(0.03), 0) });
  const read = async k => { quad.material.fragmentNode = vec4(texture(k.texture).level(0).rgb, 1); quad.material.needsUpdate = true; renderer.setRenderTarget(rt); quad.render(renderer); const v = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, N, N), a = []; for (let i = 0; i < N * N; i++) a.push(h(v[4 * i])); return a; };
  const lines = createGlassCaustics(renderer, { glass: ribbed, size: 0.8, res: 256, sources: [{ name: 'lamp', points: [[0.05, 2, 0], [-0.05, 2, 0.05]], lines: true, net: 176 }] }).trace(), at0 = await read(lines.update(0)), at1 = await read(lines.update(Math.PI / 36)), smooth_ = await read(c.update(0));
  const sum = a => a.reduce((x, y) => x + y, 0) / a.length, rough = a => Math.sqrt(sum(a.map((v, i) => (i % N && i % N < N - 1 ? (v - (a[i - 1] + a[i + 1]) / 2) ** 2 : 0))));
  assert.ok(Math.abs(sum(at0) - sum(smooth_)) < 0.01, `ribs keep the light: ${sum(at0)} against ${sum(smooth_)}`); assert.ok(rough(at0) > 1.25 * rough(smooth_), `they draw lines (${rough(at0)} against ${rough(smooth_)})`); assert.ok(sum(at0.map((v, i) => Math.abs(v - at1[i]))) > 0.002, 'the lines turn with the glass'); lines.dispose();
  // two sources share one sheet, each on its own tile: the same source reads the same from either place
  const two = createGlassCaustics(renderer, { glass, size: 0.8, res: 256, sources: [{ name: 'far', points: [[3, 1, 0]] }, { name: 'lamp', points: [[0.05, 2, 0], [-0.05, 2, 0.05]] }] }).trace().update(0.3), { instancedArray, instanceIndex, Fn, float } = await import('three/tsl'), M = 1024, out = instancedArray(M, 'vec4');
  const at = i => vec3(float(i).mod(32).add(0.5).div(32).sub(0.5).mul(0.7), 0, float(i).div(32).floor().add(0.5).div(32).sub(0.5).mul(0.7));
  renderer.compute(Fn(() => { const p = at(instanceIndex).toVar(); out.element(instanceIndex).assign(vec4(c.node('lamp', p).y, two.node('lamp', p).y, two.node('far', p).y, 0)); })().compute(M)); const r = new Float32Array(await renderer.getArrayBufferAsync(out.value)); let off = 0, apart = 0; for (let i = 0; i < M; i++) { off = Math.max(off, Math.abs(r[4 * i] - r[4 * i + 1])); apart = Math.max(apart, Math.abs(r[4 * i] - r[4 * i + 2])); }
  assert.ok(off < 5e-3, `the same source on another tile: ${off} apart`); assert.ok(apart > 0.1); assert.throws(() => c.node('sun', vec3(0)), /no source called 'sun'/);
  renderer.setRenderTarget(null); two.dispose(); c.dispose(); field.dispose();
});

gpuTest('what falls on the inside of a hollow glass has come through the wall across from it: as much, and of the colour, as that lets through where the light crossed it; none of it where the light comes in at the mouth', async () => {
  // a ball's shell, open at the top. In glass that bends no light, with a coat in it that is there and not there by turns, going round and going up: from a point inside, straight toward the lamp, through the one wall or out at the mouth
  const { renderer } = gpu, { Fn, instancedArray, instanceIndex, vec4, exp, float, sign } = await import('three/tsl'), T = 0.005, r = R - T, field = createTurnedField(renderer).set(hollowBall(T)).bake(), K = 400, spin = 0.4, away = 3, up = 0.35, lamp = [0, away * Math.sin(up), -away * Math.cos(up)], N = 4096, out = instancedArray(N, 'vec4');
  const optics = { pass: (g, l) => (g === 'cobalt' ? exp(vec3(1, 2, 3).mul(float(l).mul(-K))) : vec3(1)), glow: () => vec3(0) }, look = (ior, coats, sources) => { const g = createGlass({ field, optics, surroundings: () => vec3(0), light: () => vec3(0), ior, coats }); return createGlassCaustics(renderer, { glass: g, size: 1, res: 512, blur: 0.0002, sources }); };
  const place = i => { const a = -1.2 + 1.7 * ((i % 64) + 0.5) / 64, b = Math.PI * ((i / 64 | 0) + 0.5) / 64; return [r * Math.cos(a) * Math.cos(b), r * Math.sin(a), r * Math.cos(a) * Math.sin(b)]; }, at = i => { const a = float(i).mod(64).add(0.5).div(64).mul(1.7).sub(1.2), b = float(i).div(64).floor().add(0.5).div(64).mul(Math.PI); return vec3(a.cos().mul(b.cos()), a.sin(), a.cos().mul(b.sin())).mul(r); };
  const read = async c => { renderer.compute(Fn(() => { out.element(instanceIndex).assign(vec4(c.inner('lamp', at(instanceIndex)), 0)); })().compute(N)); return new Float32Array(await renderer.getArrayBufferAsync(out.value)); };
  const parts = s => Math.sin(s * 160), waves = a => Math.sin(6 * a), c = look(1.0001, [{ glass: 'cobalt', from: 0.2, to: 0.8, vary: ({ turn, s }) => sign(sin(float(turn).mul(6)).mul(sin(float(s).mul(160)))).mul(0.5).add(0.5) }], [{ name: 'lamp', points: [lamp], inside: true, net: 224 }, { name: 'other', points: [[1, 2, 0]] }]).trace().update(spin), v = await read(c);
  let off = 0, n = 0, dark = 0, open = 0; for (let i = 0; i < N; i++) { const p = place(i), d = lamp.map((q, k) => q - p[k]), l = Math.hypot(...d), w = d.map(q => q / l), b = p[0] * w[0] + p[1] * w[1] + p[2] * w[2], far = rad => -b + Math.sqrt(b * b - r * r + rad * rad); if (b > -0.3 * r) continue;   // (only where the light comes from across the hollow, and not all but along the wall)
    const t0 = far(r), t1 = far(R), mid = p.map((q, k) => q + w[k] * (t0 + t1) / 2), high = Math.asin(mid[1] / Math.hypot(...mid)); if (Math.abs(high - 0.25 * Math.PI) < 0.08) continue; if (high > 0.25 * Math.PI) { open++; dark = Math.max(dark, v[4 * i]); continue; }
    const s = (high + Math.PI / 2) * (R - T / 2), turn = Math.atan2(mid[2], mid[0]) + spin; if (Math.abs(parts(s)) < 0.45 || Math.abs(waves(turn)) < 0.45) continue; const there = parts(s) * waves(turn) > 0; n++; for (let k = 0; k < 3; k++) off = Math.max(off, Math.abs(v[4 * i + k] - (there ? Math.exp(-K * (k + 1) * (t1 - t0) * 0.6) : 1))); }
  if (process.env.SHOW) console.log(`${n} places: ${off.toFixed(4)} off at the most; ${open} that the lamp reaches through the mouth: ${dark.toFixed(4)}`); assert.ok(n > 300 && off < 0.004, `of ${n} places one is ${off} off`); assert.ok(open > 200 && dark < 1e-3, `through the mouth: ${dark}`);
  // and in clear glass as it is: two skins throw some back, and the wall is a weak lens. A ray a little aside of the axis goes in at one skin, which bends it inward, and out at the other, which bends it out a little more: by how much it is farther aside when it has crossed the hollow. (Along the middle of the far side: the skins are told in a table, and one place is off another by a hundredth)
  const n_ = 1.52, inward = -(n_ - 1) / (n_ * R), aside = 1 + inward * T, outward = n_ * inward + aside * (n_ - 1) / r, F0 = ((n_ - 1) / (n_ + 1)) ** 2, want = (1 - F0) ** 2 / (aside + outward * 2 * r) ** 2, clear = look(n_, [], [{ name: 'lamp', points: [[0, 1e-3, -40]], inside: true }]).trace().update(0);
  renderer.compute(Fn(() => { const a = float(instanceIndex).add(0.5).div(64).sub(0.5).mul(0.4); out.element(instanceIndex).assign(vec4(clear.inner('lamp', vec3(0, a.sin().mul(r), a.cos().mul(r))), 0)); })().compute(64)); const got = new Float32Array(await renderer.getArrayBufferAsync(out.value)).subarray(0, 256).reduce((q, v, i) => (i % 4 ? q : q + v / 64), 0);
  if (process.env.SHOW) console.log(`through clear glass: ${got.toFixed(4)}, by hand ${want.toFixed(4)}`); assert.ok(Math.abs(got - want) < 0.015, `through clear glass: ${got}, and by hand ${want}`); assert.throws(() => c.inner('other', vec3(0)), /shines on the `inside`/); c.dispose(); clear.dispose(); field.dispose();
});

gpuTest('caustics fitted to another shape are those of a net made for it', async () => {
  const { renderer, THREE } = gpu, field = createTurnedField(renderer).set(bowl).bake(), cup = wallProfile({ centre: [[0, 0.0062, 0.0110], [0.030, 0.0072, 0.0104], [0.046, 0.0300, 0.0060], [0.052, 0.0800, 0.0044], [0.056, 0.1300, 0.0046]] }), N = 256, h = THREE.DataUtils.fromHalfFloat, { uv, vec4 } = await import('three/tsl');
  const glass = createGlass({ field, optics: { pass: () => vec3(1), glow: () => vec3(0) }, surroundings: () => vec3(0), light: () => vec3(0) }), sources = [{ name: 'lamp', points: [[0.05, 2, 0], [-0.05, 2, 0.05]] }, { name: 'low', points: [[2, 1, 0.3]] }], more = { size: 0.8, res: N, sources };
  const rt = new THREE.RenderTarget(N, N, { type: THREE.HalfFloatType }), quad = new THREE.QuadMesh(new THREE.MeshBasicNodeMaterial()), read = async c => { const out = []; for (const { name } of sources) { quad.material.fragmentNode = vec4(c.node(name, vec3(uv().x.sub(0.5).mul(0.8), 0, uv().y.sub(0.5).mul(0.8))), 1); quad.material.needsUpdate = true; renderer.setRenderTarget(rt); quad.render(renderer); const v = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, N, N); for (let i = 0; i < N * N; i++) out.push(h(v[4 * i])); } renderer.setRenderTarget(null); return out; }, apart = (a, b) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i])), 0);
  const kept = createGlassCaustics(renderer, { glass, ...more }).trace().update(0), before = await read(kept), lifted = new THREE.Matrix4().makeTranslation(0.03, 0.02, 0);
  field.set(cup).bake(); const fresh = createGlassCaustics(renderer, { glass, pose: lifted, ...more }).trace().update(0), own = await read(fresh), after = await read(kept.fit(lifted).trace().update(0));
  assert.ok(apart(own, before) > 0.5, 'the two shapes throw different light'); assert.ok(apart(own, after) < 2e-3, `fitted, it is ${apart(own, after)} from one made for that shape`); fresh.dispose(); kept.dispose(); field.dispose();
});
gpuTest('the canes\' shadows begin and stop where the canes do', async () => {
  const { renderer, THREE } = gpu, { float, texture, vec4 } = await import('three/tsl'), field = createTurnedField(renderer).set(bowl).bake(), N = 128, rt = new THREE.RenderTarget(N, N, { type: THREE.HalfFloatType }), quad = new THREE.QuadMesh(new THREE.MeshBasicNodeMaterial());
  const throws = async (canes, S) => { const glass = createGlass({ field, optics: { pass: () => vec3(1), glow: () => vec3(0) }, surroundings: () => vec3(0), light: () => vec3(0), canes }); if (S) glass.U.whiteness.value = S; const c = createGlassCaustics(renderer, { glass, size: 0.5, res: N, sources: [{ name: 'lamp', points: [[0.05, 2, 0]] }] }).trace().update(0); quad.material.fragmentNode = vec4(texture(c.texture).level(0).rgb, 1); quad.material.needsUpdate = true; renderer.setRenderTarget(rt); quad.render(renderer); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, N, N), a = Float64Array.from({ length: N * N }, (_, i) => THREE.DataUtils.fromHalfFloat(px[4 * i])); renderer.setRenderTarget(null); c.dispose(); return a; };
  const rods = [{ at: 0, width: 0.4, depth: 0.5, thick: 0.3 }], none = await throws(null), all = await throws({ count: 16, rods }), wide = await throws({ count: 16, rods, ends: [-1, 1] }), away = await throws({ count: 16, rods, ends: [5, 6] }), half = await throws({ count: 16, rods, ends: [-1, 0.09] }), torn = await throws({ count: 16, rods, ends: [-1, 0.09], ragged: 0.03 });
  const apart = (a, b) => a.reduce((q, v, i) => q + Math.abs(v - b[i]), 0) / a.length; assert.ok(apart(all, none) > 0.02, `canes throw a shadow: ${apart(all, none)}`); assert.ok(apart(wide, all) < 1e-4); assert.ok(apart(away, none) < 1e-4); assert.ok(apart(half, all) > 0.1 * apart(all, none) && apart(half, none) > 0.1 * apart(all, none), `canes over part of the wall: ${apart(half, all)} from all of it, ${apart(half, none)} from none`);
  // and a cane darkens nothing beside itself, however far it may stray: one as fine as a hair throws next to no shadow
  const hair = apart(await throws({ count: 1, rods: [{ ...rods[0], width: 1e-5, stray: 0.7 }] }), none); if (process.env.SHOW) console.log(`one as fine as a hair: ${hair.toExponential(1)}`); assert.ok(hair < 1e-4, `one as fine as a hair throws a shadow: ${hair}`);
  // of a cane that reaches out of the glass, only what lies in it stops light: half of one twice as thick is as much as a whole one (milky ones: strong white throws as dark a shadow, thick or thin)
  const milky = (depth, thick) => throws({ count: 16, rods: [{ at: 0, width: 0.4, depth, thick }] }, 300), whole = await milky(0.5, 0.2), thick = await milky(0.5, 0.4), off = apart(thick, whole); assert.ok(off > 0.003, `one twice as thick throws a darker shadow: ${off}`);
  for (const [side, depth] of [['outer', 0], ['inner', 1]]) { const cut = apart(await milky(depth, 0.4), whole); if (process.env.SHOW) console.log(`half out of the ${side} skin: ${cut.toExponential(1)} from a whole one half as thick, ${off.toExponential(1)} lies between that and one as thick as it`); assert.ok(cut < 0.02 * off, `half out of the ${side} skin: ${cut} from a whole one half as thick, and one as thick as it is ${off} from that`); }
  // canes that turn clear as they get hot throw the shadow they have when the glass is cold, as all of it is taken to be here
  const clears = c => float(c).lessThan(500).select(float(0.4), float(0)), some = await throws({ count: 16, rods, keeps: clears }, 750), known = await throws({ count: 16, rods }, 300), full = await throws({ count: 16, rods }, 750); assert.ok(apart(some, known) < 1e-6 && apart(full, known) > 1e-3, `with 0.4 of its white: ${apart(some, known)} from one that never had more, and one with all of it ${apart(full, known)}`);
  // canes that lie shallower than they are told throw the shadow of ones that are told so shallow, cut by the skin or not
  for (const depth of [0.012, 0.5]) { const told = k => [{ at: 0, width: 0.4, depth: depth * k, thick: 0.4 * k, lens: 1 }], so = await throws({ count: 16, rods: told(0.3) }, 300), shallow = await throws({ count: 16, rods: told(1), shallower: () => float(0.3) }, 300), full_ = await throws({ count: 16, rods: told(1) }, 300); if (process.env.SHOW) console.log(`shallower, ${depth} deep: ${apart(shallow, so).toExponential(1)}, not told ${apart(full_, so).toExponential(1)}`); assert.ok(apart(shallow, so) < 1e-6 && apart(full_, so) > 1e-3, `shallower: ${apart(shallow, so)} from ones told so shallow, and ${apart(full_, so)} not told`); }
  // canes that take twice their share throw the shadow of canes twice as wide, and closed, with three times as much white in the way, that of a sheet of it three times as milky
  const one = [{ at: 0, width: 0.2, depth: 0.5, thick: 0.3 }], twice = await throws({ count: 16, rods: one, gathered: [5, 2] }), narrow = await throws({ count: 16, rods: one }), sheet = await throws({ count: 16, rods: [{ ...one[0], width: 1 }] }, 900), closed = await throws({ count: 16, rods: one, gathered: [5, 5, 3] }, 300); if (process.env.SHOW) console.log(`pinched: ${apart(twice, all).toExponential(1)} from canes twice as wide, ${apart(narrow, all).toExponential(1)} not pinched; closed: ${apart(closed, sheet).toExponential(1)}`);
  assert.ok(apart(twice, all) < 1e-6 && apart(narrow, all) > 1e-3 && apart(closed, sheet) < 1e-6, `twice their share: ${apart(twice, all)} from canes twice as wide; closed: ${apart(closed, sheet)} from a sheet`);
  // canes that stop unevenly end a little before or after the others, and on the whole at the same place
  assert.ok(apart(torn, half) > 0.02 * apart(half, all), `uneven ends move the shadows: ${apart(torn, half)}`); const share = apart(torn, all) / apart(half, all); assert.ok(share > 0.75 && share < 1.25, `as much of the wall is left without canes: ${share}`); rt.dispose(); field.dispose();
});
assert.equal(typeof fresnel, 'function');

test('a place for a glass takes another while the page runs, and only such a place does', async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl'), optics = createGlassOptics(THREE, TSL, ['clear', { name: 'coat', glass: 'cobalt' }], { cells: 24, temps: 5 }), half = v => THREE.DataUtils.fromHalfFloat(v);
  assert.deepEqual(optics.names, ['clear', 'coat', 'black']); const [pass, glow] = optics.tables, row = (x, g, j, i) => Array.from(x.image.data.slice(((g * 5 + j) * 24 + i) * 4, ((g * 5 + j) * 24 + i) * 4 + 3), half), was = Array.from(pass.image.data), version = pass.version;
  const l = Math.exp(Math.log(1e-6) + (Math.log(0.5) - Math.log(1e-6)) * 12 / 23), near = (a, b) => a.every((v, k) => Math.abs(v - b[k]) < 2e-3 * Math.max(Math.abs(b[k]), 1));
  assert.ok(near(row(pass, 1, 0, 12), transmitted('cobalt', l, 20)));
  optics.fill('coat', 'orange'); assert.ok(pass.version > version && glow.version > 0); assert.ok(near(row(pass, 1, 0, 12), transmitted('orange', l, 20))); assert.ok(near(row(glow, 1, 3, 12), glowing('orange', l, 20 + 1220 * 3 / 4).map(Math.sqrt)));
  const others = Array.from(pass.image.data); for (let i = 0; i < was.length; i++) if (Math.floor(i / (5 * 24 * 4)) !== 1) assert.equal(others[i], was[i]);   // (and the others stay as they were)
  const own = { absorb: () => 300 }; optics.fill('coat', own); assert.ok(near(row(pass, 1, 0, 12), [1, 1, 1].map(() => Math.exp(-300 * l))));
  assert.throws(() => optics.fill('clear', 'cobalt'), /not a place that was kept for a glass \(coat\)/); assert.throws(() => optics.fill('coat', 'mauve'), /no glass called 'mauve'/); assert.throws(() => createGlassOptics(THREE, TSL, [{ name: 'coat', glas: 'cobalt' }]), /no option 'glas'/); assert.throws(() => createGlassOptics(THREE, TSL, ['clear', { name: 'clear', glass: 'cobalt' }]), /'clear' is there twice/);
});

test('a place for two glasses holds every mixture of them: the first at one end, the other at the other, and between them what light has left that crossed so much of each', async () => {
  const n = 5, cells = 24, temps = 5, block = cells * temps * 4, mixed = mixedTables('cobalt', 'orange', n, { cells, temps }); let worst = 0;
  for (let q = 0; q < n; q++) { const alone = opticsTables([q === 0 ? 'cobalt' : q === n - 1 ? 'orange' : mixture('cobalt', 'orange', q / (n - 1))], { cells, temps }); for (const k of ['pass', 'glow']) for (let i = 0; i < block; i++) worst = Math.max(worst, Math.abs(mixed[k][q * block + i] - alone[k][i]) / Math.max(1, Math.abs(alone[k][i]))); } assert.ok(worst < 1e-6, `worked out together and one by one they are ${worst} apart`);
  // (light that goes through a layer of each: what one leaves of a wavelength, the other thins again)
  const l = 0.0002, half = mixture('cobalt', 'orange', 0.5), layers = { absorb: (nm, c) => GLASSES.cobalt.absorb(nm, c) + GLASSES.orange.absorb(nm, c) }; transmitted(half, 2 * l).forEach((v, k) => assert.ok(Math.abs(v - transmitted(layers, l)[k]) < 1e-9));
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl'), optics = createGlassOptics(THREE, TSL, ['clear', { name: 'pair', glass: 'cobalt', mixed: n }, 'orange'], { cells, temps }), of = v => THREE.DataUtils.fromHalfFloat(v), [pass, glow] = optics.tables, rows = (x, b) => Array.from(x.image.data.slice(b * block, (b + 1) * block), of);
  assert.equal(pass.image.height, (1 + n + 1 + 1) * temps); assert.ok(optics.mixes('pair') && !optics.mixes('clear')); const clear = rows(pass, 0), orange = rows(pass, 1 + n), black = rows(glow, 2 + n), same = (a, b) => assert.ok(a.every((v, i) => Math.abs(v - b[i]) < 2e-3 * Math.max(1, Math.abs(b[i]))));
  // (before it has two, all of it is the one, whatever share is asked for)
  for (let q = 0; q < n; q++) same(rows(pass, 1 + q), opticsTables(['cobalt'], { cells, temps }).pass);
  optics.fill('pair', 'cobalt', 'orange'); for (let q = 0; q < n; q++) { same(rows(pass, 1 + q), mixed.pass.subarray(q * block, (q + 1) * block)); same(rows(glow, 1 + q), mixed.glow.subarray(q * block, (q + 1) * block)); }
  optics.fill('pair', 'orange'); for (let q = 0; q < n; q++) same(rows(pass, 1 + q), orange); assert.deepEqual([rows(pass, 0), rows(pass, 1 + n), rows(glow, 2 + n)], [clear, orange, black]);   // (and its neighbours stay as they were)
  assert.throws(() => optics.pass('orange', 0.001, 20, 0.5), /'orange' holds one glass/); assert.throws(() => createGlassOptics(THREE, TSL, [{ name: 'pair', glass: 'cobalt', mixed: 1.5 }]), /in how many steps/); assert.throws(() => createGlassOptics(THREE, TSL, [{ name: 'one', glass: 'cobalt' }]).fill('one', 'cobalt', 'orange'), /a place for one glass/);
  assert.throws(() => optics.fill('pair', 'cobalt', 'mauve'), /no glass called 'mauve'/); assert.throws(() => mixedTables('cobalt', 'orange', 4, { cell: 9 }), /no option 'cell'/);
});

gpuTest('a coat of two glasses: where all of it is the one, or the other, or so much of each, it is a coat of that; lit, and glowing, with white canes under it; and so is the light that it throws', async () => {
  const { THREE, renderer } = gpu, TSL = await import('three/tsl'), { float, texture, vec4 } = TSL, optics = createGlassOptics(THREE, TSL, ['clear', { name: 'pair', glass: 'cobalt', mixed: 5 }, 'cobalt', 'orange', { name: 'some', glass: mixture('cobalt', 'orange', 0.25) }]); optics.fill('pair', 'cobalt', 'orange');
  const N = 16, repeat = TAU * R / N, W = 288, rod = [{ at: 0, width: 0.30, depth: 0.5, thick: 0.2 }], field = createTurnedField(renderer).set(hollowBall(0.010)).bake(), coat = { from: 0.1, to: 0.2, strength: 0.2 }, share = by => ({ glass: 'pair', ...coat, vary: at => vec2(1, by(at)), other: by }), alone = glass => ({ glass, ...coat, vary: () => float(1) });
  const look = async c => { const out = []; for (const hot of [0, 1]) { const p = await pictures(field, { white: 1, pure: true, S: 7500, hot, ior: 1.52, bounces: 24, optics, coats: [c], canes: { count: N, rods: rod }, fov: 2 * Math.atan(repeat / 2 / 6 / (1 - R)) * 180 / Math.PI, light: hot ? () => vec3(0) : BEFORE, ...(hot ? { temperature: () => float(900) } : {}) }); out.push(await p.draw(W)); p.end(); } return out; };
  const apart = (a, b) => [0, 1].map(k => a[k].reduce((q, v, i) => Math.max(q, Math.abs(v - b[k][i])), 0) / Math.max(...b[k])), cobalt = await look(alone('cobalt')), orange = await look(alone('orange')), differ = apart(cobalt, orange), found = {}; assert.ok(Math.min(...differ) > 0.05, `the two are ${differ} apart`);
  for (const [name, by, want] of [['none of the second', () => float(0), cobalt], ['all of it', () => float(1), orange], ['a quarter', () => float(0.25), await look(alone('some'))]]) { found[name] = apart(await look(share(by)), want); assert.ok(Math.max(...found[name]) < 0.002, `${name}: ${found[name]} off a coat of that`); }
  // ... and on the table
  const stands = createTurnedField(renderer).set(bowl).bake(), M = 128, rt = new THREE.RenderTarget(M, M, { type: THREE.HalfFloatType }), quad = new THREE.QuadMesh(new THREE.MeshBasicNodeMaterial());
  const throws = async c => { const glass = createGlass({ field: stands, optics, surroundings: () => vec3(0), light: () => vec3(0), coats: [c] }), l = createGlassCaustics(renderer, { glass, size: 0.5, res: M, sources: [{ name: 'lamp', points: [[0.05, 2, 0]] }] }).trace().update(0); quad.material.fragmentNode = vec4(texture(l.texture).level(0).rgb, 1); quad.material.needsUpdate = true; renderer.setRenderTarget(rt); quad.render(renderer); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, M, M); renderer.setRenderTarget(null); l.dispose(); return Float64Array.from({ length: 3 * M * M }, (_, i) => THREE.DataUtils.fromHalfFloat(px[4 * Math.floor(i / 3) + i % 3])); };
  const mean = (a, b) => a.reduce((q, v, i) => q + Math.abs(v - b[i]), 0) / a.length, one = await throws(alone('cobalt')), other = await throws(alone('orange')), some = await throws(alone('some')); assert.ok(mean(one, other) > 0.01);
  for (const [name, by, want] of [['none of the second', () => float(0), one], ['all of it', () => float(1), other], ['a quarter', () => float(0.25), some]]) { const off = mean(await throws(share(by)), want); assert.ok(off < 1e-5 + 1e-3 * mean(one, other), `the light thrown, ${name}: ${off} off that of a coat of that`); }
  // (on one side the one and on the other side the other: neither coat's light, and no brighter anywhere than the brighter of them)
  const both = await throws(share(({ turn }) => step(0, sin(turn)))); assert.ok(mean(both, one) > 0.1 * mean(one, other) && mean(both, other) > 0.1 * mean(one, other)); if (process.env.SHOW) console.log(found, mean(one, other), mean(both, one), mean(both, other)); rt.dispose(); field.dispose(); stands.dispose(); optics.dispose();
});
