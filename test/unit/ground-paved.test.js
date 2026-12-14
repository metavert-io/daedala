// Paved ground (src/nodes/ground.js's pavedGround), built in the node graph and drawn on the GPU:
// - its nodes build without a GPU (a material takes them), and it refuses what it cannot draw;
// - drawn: stones over sand where density keeps them (contrast), only sand where it keeps none;
// - the marks map's prints press the surface in (the height the march lands on is lower in a print);
// - its self-shadowing: with the key light low the stones shade the ground round them; overhead, or with the relief turned
//   off (enabled 0), nothing is shaded;
// - far off (a stone smaller than a pixel) the stones melt into their mean colour: the picture goes smooth;
// - the existing exports of nodes/ground are all still there (their own tests: ground.test.js);
// - distant (the relief past the march): without it nothing changes; the ripples carry on past `near` while they can be
//   drawn and go flat where they are finer than a pixel; the undulation tilts the ground; the shadows toward a low light
//   carry on past the march, the ripples' as their mean where they are too fine to draw (the same mean as drawn).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three/webgpu';
import { vec3, float, mix, step, uniform } from 'three/tsl';
import { getGpu, closeGpu } from '../../src/host/gpu.js';
import * as GROUND from '../../src/nodes/ground.js';
import { pavedGround, stoneTextures, mapTexture, timeTexture, sampleMap, stoneDensity, PAVED_DEFAULTS } from '../../src/nodes/ground.js';
import { stoneTile, coverTable } from '../../src/ground/stones.js';
import { createMarks } from '../../src/ground/marks.js';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

const TILE = stoneTile({ size: 256, tile: 0.5, seed: 2, cover: 0.75, radius: [0.004, 0.03], height: 0.02, grain: 0.0015 });
const TEX = stoneTextures(TILE);
const MARKS = (() => { const m = createMarks({ origin: [-1, -1], size: [2, 2], cell: 0.01, step: 0.00015, seed: 1 }); m.boot(0, 0, 0, 1, { depth: 0.012 }); return m.bake(); })();
const MTEX = mapTexture(MARKS.data, MARKS.nx, MARKS.nz);
const stones = { data: TEX.data, albedo: TEX.albedo, tile: TILE.tile, height: TILE.height, grain: TILE.grain, size: TILE.size, cover: coverTable(TILE), mean: TILE.mean };
const ground = ({ keep = 0.9, ...o } = {}) => pavedGround({ stones, marks: { texture: MTEX, origin: MARKS.origin, size: MARKS.size, step: MARKS.step }, density: () => float(keep), sand: () => vec3(0.5, 0.42, 0.33), ...o });

// draw a 4 m square of the ground seen from straight above (an orthographic camera `span` m across), W x W pixels
async function draw(G, { span = 2, W = 96, basic = false, height = 3, sun: sunAt = [0.3, 1, 0.2] } = {}) {
  const { renderer } = gpu, scene = new THREE.Scene();
  scene.add(new THREE.AmbientLight(0xffffff, 0.6)); const sun = new THREE.DirectionalLight(0xffffff, 1.5); sun.position.set(...sunAt); scene.add(sun);
  const geo = new THREE.PlaneGeometry(Math.max(4, span * 1.5), Math.max(4, span * 1.5), 4, 4); geo.rotateX(-Math.PI / 2);
  const mat = basic ? new THREE.MeshBasicNodeMaterial() : new THREE.MeshLambertNodeMaterial();
  mat.positionNode = G.positionNode; mat.colorNode = G.colorNode; if (!basic) { mat.normalNode = G.normalNode; mat.receivedShadowNode = G.receivedShadowNode; }
  scene.add(new THREE.Mesh(geo, mat));
  const cam = new THREE.OrthographicCamera(-span / 2, span / 2, span / 2, -span / 2, 0.1, height + 10); cam.up.set(0, 0, -1); cam.position.set(0, height, 0); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
  const rt = new THREE.RenderTarget(W, W, { depthBuffer: true });
  renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null);
  const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, W); rt.dispose(); mat.dispose(); geo.dispose();
  return { px, W, at: (i, j, c = 0) => px[(j * W + i) * 4 + c] };
}
const stats = ({ px, W }) => { let s = 0, s2 = 0; for (let k = 0; k < W * W; k++) { const l = (px[k * 4] + px[k * 4 + 1] + px[k * 4 + 2]) / 3; s += l; s2 += l * l; } const m = s / (W * W); return { mean: m, sd: Math.sqrt(Math.max(0, s2 / (W * W) - m * m)) }; };

test('pavedGround: its nodes build without a GPU; what it cannot draw is refused; the old exports all stay', () => {
  const G = ground();
  for (const k of ['positionNode', 'colorNode', 'normalNode']) assert.ok(G[k]?.isNode, `${k} is a node`);
  assert.ok(G.receivedShadowNode, 'receivedShadowNode');
  for (const k of ['enabled', 'wind', 'lightDir', 'lightPoint', 'pointLight']) assert.ok(G.uniforms[k]?.isNode, `uniform ${k}`);
  const m = new THREE.MeshLambertNodeMaterial(); m.colorNode = G.colorNode; m.normalNode = G.normalNode; m.positionNode = G.positionNode;
  // a caller's own uniforms are used as given
  const own = ground({ uniforms: { enabled: G.uniforms.enabled } });
  assert.equal(own.uniforms.enabled, G.uniforms.enabled);
  assert.throws(() => pavedGround({ density: () => float(1), sand: () => vec3(1) }), /stones needs data and albedo/);
  assert.throws(() => pavedGround({ stones: { ...stones, cover: [] }, density: () => float(1), sand: () => vec3(1) }), /cover/);
  assert.throws(() => pavedGround({ stones, sand: () => vec3(1) }), /density/);
  assert.throws(() => pavedGround({ stones, density: () => float(1), sand: () => vec3(1), marks: { texture: MTEX } }), /marks needs/);
  assert.ok(stoneDensity({ base: 0.5, vary: [[float(0.7), 0.2]], thin: [[float(0.5), 1]] }).isNode);
  assert.ok(sampleMap(MTEX, { origin: [0, 0], size: [2, 2] }, vec3(0).xz).isNode);
  for (const k of ['untiled', 'untiledWith', 'heightBlend', 'aaStep', 'aaBand', 'aaSquare', 'toMean', 'categoryWeights', 'smoothEdge', 'noiseTexture', 'noise4', 'valueNoise', 'flattenImage']) assert.equal(typeof GROUND[k], 'function', `nodes/ground still exports ${k}`);
  assert.equal(PAVED_DEFAULTS.steps[0], 24);
});

gpuTest('pavedGround: stones over sand where density keeps them, only sand where it keeps none', async () => {
  const full = stats(await draw(ground({ keep: 0.95 }))), none = stats(await draw(ground({ keep: 0 })));
  assert.ok(full.mean > 20, `drawn (${full.mean.toFixed(1)})`);
  assert.ok(full.sd > 2.5 * none.sd, `stones make contrast: ${full.sd.toFixed(1)} against bare sand's ${none.sd.toFixed(1)}`);
});

gpuTest("pavedGround: a print in the marks map presses the surface in", async () => {
  // the height where the march lands, drawn as a grey (x 12), from straight above
  const img = await draw(ground({ finish: (c, S) => vec3(S.height.mul(12)) }), { basic: true, span: 1, W: 100 });
  // the print lies along x through the middle (0.29 m long: 29 pixels); its heel and forefoot pressed in
  const line = i => { let s = 0; for (let j = 47; j <= 53; j++) s += img.at(i, j); return s / 7; };
  const heel = line(50 - 10), toe = line(50 + 9), off = (line(10) + line(90)) / 2;
  assert.ok(heel < off - 10 && toe < off - 10, `heel ${heel.toFixed(1)}, toe ${toe.toFixed(1)}, untouched ${off.toFixed(1)}`);
});

gpuTest('pavedGround: with marks.time, a print shows only once it has been made', async () => {
  const m = createMarks({ origin: [-1, -1], size: [2, 2], cell: 0.01, step: 0.00015, seed: 1, time: true }); m.when(30); m.boot(0, 0, 0, 1, { depth: 0.012 });
  const b = m.bake(), now = uniform(0);
  const G = ground({ marks: { texture: mapTexture(b.data, b.nx, b.nz), time: timeTexture(b.time, b.nx, b.nz), now, origin: b.origin, size: b.size, step: b.step }, finish: (c, S) => vec3(S.height.mul(12)) });
  // (the heel's height as grey, against the same ground with no marks at all)
  const heel = async g => { const img = await draw(g, { basic: true, span: 1, W: 100 }); let s = 0; for (let j = 47; j <= 53; j++) s += img.at(40, j); return s / 7; };
  const bare = await heel(ground({ marks: null, finish: (c, S) => vec3(S.height.mul(12)) }));
  now.value = 10; const before = await heel(G); now.value = 40; const after = await heel(G);
  assert.ok(Math.abs(before - bare) < 2 && bare - after > 10, `the heel: ${before.toFixed(1)} before its time, ${after.toFixed(1)} after, ${bare.toFixed(1)} unmarked`);
  assert.throws(() => ground({ marks: { texture: MTEX, time: MTEX, origin: [0, 0], size: [1, 1], step: 0.001 } }), /marks.time/);
});

gpuTest('pavedGround: its stones shade the ground toward a low light, not an overhead one, nor with the relief off', async () => {
  const shade = async (dir, enabled = 1) => {
    const G = ground({ finish: (c, S) => vec3(S.shadow) });
    G.uniforms.lightDir.value.set(...dir).normalize(); G.uniforms.enabled.value = enabled;
    const img = await draw(G, { basic: true }); let dark = 0; for (let k = 0; k < img.W * img.W; k++) if (img.px[k * 4] < 0.5 * 255) dark++;
    return { mean: stats(img).mean / 255, dark: dark / (img.W * img.W) };
  };
  const low = await shade([1, 0.12, 0.3]), high = await shade([0, 1, 0]), off = await shade([1, 0.12, 0.3], 0);
  assert.ok(high.mean > 0.99 && off.mean > 0.99, `overhead ${high.mean.toFixed(3)}, relief off ${off.mean.toFixed(3)}: nothing shaded`);
  assert.ok(low.mean < 0.97 && low.dark > 0.03, `a low light: the ground ${((1 - low.mean) * 100).toFixed(1)} % shaded, ${(low.dark * 100).toFixed(1)} % of it deeply`);
  // a point light (a fire) close by, low: the same
  const G = ground({ finish: (c, S) => vec3(S.shadow) }); G.uniforms.pointLight.value = 1; G.uniforms.lightPoint.value.set(3, 0.3, 0);
  assert.ok(stats(await draw(G, { basic: true })).mean / 255 < 0.95, 'shaded toward a low fire');
});

gpuTest('pavedGround: far off the stones melt into their mean', async () => {
  const near = stats(await draw(ground(), { span: 1, W: 96 })), far = stats(await draw(ground(), { span: 400, W: 96, height: 3 }));
  assert.ok(far.sd < 0.35 * near.sd, `far ${far.sd.toFixed(2)} against near ${near.sd.toFixed(2)}`);
});

gpuTest("pavedGround: a tile's occlusion shades the ground round its stones, and goes with them where density thins them", async () => {
  const T2 = stoneTile({ size: 256, tile: 0.5, seed: 2, cover: 0.75, radius: [0.004, 0.03], height: 0.02, grain: 0.0015, profile: 'dome', occlusion: { radius: 0.006 } }), X2 = stoneTextures(T2);
  const st = { data: X2.data, albedo: X2.albedo, tile: T2.tile, height: T2.height, grain: T2.grain, size: T2.size, cover: coverTable(T2), mean: T2.mean };
  const g = (occ, keep) => pavedGround({ stones: { ...st, occlusion: occ }, density: () => float(keep), sand: () => vec3(0.5, 0.42, 0.33), occlusion: 0.8 });
  const shaded = stats(await draw(g(true, 0.9), { basic: true })).mean, plain = stats(await draw(g(false, 0.9), { basic: true })).mean;
  assert.ok(T2.occlusion && shaded < plain - 3, `with the tile's occlusion ${shaded.toFixed(1)}, without ${plain.toFixed(1)}`);
  const bare = stats(await draw(g(true, 0), { basic: true })).mean, bare0 = stats(await draw(g(false, 0), { basic: true })).mean;
  assert.ok(Math.abs(bare - bare0) < 0.5, `no stones kept, no shade: ${bare.toFixed(2)} against ${bare0.toFixed(2)}`);
});

gpuTest("pavedGround: stone(colour, S) changes the stones by place, each by its own stoneHash; the sand untouched", async () => {
  const white = c => vec3(1, 1, 1);
  const half = (c, S) => mix(c, vec3(1, 1, 1), step(S.stoneHash, 0.5));
  const base = stats(await draw(ground({ keep: 0.95 }), { basic: true })).mean, all = stats(await draw(ground({ keep: 0.95, stone: white }), { basic: true })).mean, some = stats(await draw(ground({ keep: 0.95, stone: half }), { basic: true })).mean;
  assert.ok(all > some + 3 && some > base + 3, `stones whitened: none ${base.toFixed(1)}, about half ${some.toFixed(1)}, all ${all.toFixed(1)}`);
  const sand = stats(await draw(ground({ keep: 0, stone: white }), { basic: true })).mean, sand0 = stats(await draw(ground({ keep: 0 }), { basic: true })).mean;
  assert.ok(Math.abs(sand - sand0) < 0.5, 'no stones kept: nothing changes');
});

gpuTest('pavedGround tintChroma: the repeats tinted in value alone at 0, in colour at 1', async () => {
  // (grey stones on grey sand, near enough that they are drawn as stones: any colour is the repeats' tint)
  const T3 = stoneTile({ size: 128, tile: 0.25, seed: 5, cover: 0.8, radius: [0.004, 0.02], height: 0.02, grain: 0.0015, palette: [{ share: 1, from: [128, 128, 128], to: [128, 128, 128], varnish: 0 }], jitter: { value: 0.1 } }), X3 = stoneTextures(T3);
  const st = { data: X3.data, albedo: X3.albedo, tile: T3.tile, height: T3.height, grain: T3.grain, size: T3.size, cover: coverTable(T3), mean: T3.mean };
  const chroma = async tc => {
    const img = await draw(pavedGround({ stones: st, density: () => float(0.95), sand: () => vec3(0.2, 0.2, 0.2), tintChroma: tc }), { basic: true, span: 1.2, W: 128 });
    let s = 0; for (let k = 0; k < img.W * img.W; k++) { const r = img.px[k * 4], g = img.px[k * 4 + 1], b = img.px[k * 4 + 2]; s += Math.max(r, g, b) - Math.min(r, g, b); }
    return s / (img.W * img.W);
  };
  const c1 = await chroma(1), c0 = await chroma(0);
  assert.ok(c0 < 0.6 && c1 > c0 + 1, `mean chroma ${c0.toFixed(2)} at 0, ${c1.toFixed(2)} at 1`);
});

// ---- distant: the relief past the march (the camera `height` m up puts the whole picture past `near`)
const dist = (o = {}) => ground({ keep: 0, rippleAmount: () => float(1), ...o });

test('pavedGround distant: builds without a GPU, its nodes there only when asked for, and refuses what it cannot use', () => {
  const G = dist({ distant: { ripples: true, undulate: () => float(1) } });
  assert.ok(G.nodes.farShadow?.isNode && G.nodes.resolved?.isNode, 'farShadow and resolved are nodes');
  assert.equal(ground().nodes.farShadow, null, 'none without distant');
  assert.ok(dist({ distant: { ripples: S0 => S0.loose, undulation: [[0.5, 0.004]], fade: [30, 80] } }).nodes.farShadow.isNode);
  assert.equal(PAVED_DEFAULTS.distant.fade[1], 140);
  for (const [bad, re] of [[[], /distant must be an object/], [{ ripples: 1 }, /distant.ripples/], [{ undulate: 0.5 }, /distant.undulate/],
    [{ undulation: [] }, /undulation/], [{ undulation: [[0, 0.01]] }, /undulation/], [{ undulation: Array(5).fill([1, 0.01]) }, /undulation/],
    [{ fade: [80, 30] }, /distant.fade/], [{ fade: [0, Infinity] }, /distant.fade/]]) assert.throws(() => dist({ distant: bad }), re);
});

gpuTest('pavedGround distant: absent, or asking for nothing, the ground is drawn as before', async () => {
  for (const height of [3, 20]) {
    const a = await draw(dist(), { height }), b = await draw(dist({ distant: { ripples: false } }), { height });
    let max = 0; for (let k = 0; k < a.px.length; k++) max = Math.max(max, Math.abs(a.px[k] - b.px[k]));
    assert.ok(max <= 1, `${height} m up: at most ${max} apart`);
  }
});

gpuTest('pavedGround distant: the ripples carry on past near where they can be drawn, flat where finer than a pixel and past the fade', async () => {
  // (a light low across the ripples, so their slopes show; 50 m off, past where the field's own slope has faded)
  const sun = [0, 0.5, 1], sd = async (o, opt) => stats(await draw(dist(o), { sun, ...opt })).sd;
  const close = { span: 1, W: 96, height: 50 }, fine = { span: 60, W: 96, height: 50 }, beyond = { span: 1, W: 96, height: 300 };
  const rip = { distant: { ripples: true } };
  const [c0, c1] = [await sd({}, close), await sd(rip, close)];
  assert.ok(c1 > 3 * c0 && c1 > c0 + 1, `50 m off, drawn: ${c1.toFixed(2)} with the distant ripples, ${c0.toFixed(2)} without`);
  const [f0, f1] = [await sd({}, fine), await sd(rip, fine)];
  // (finer than a pixel: flat, the sand's ripple shade at its mean too, where without it the shade aliases)
  assert.ok(f1 < 0.3 && f1 <= f0 + 0.1, `finer than a pixel, no shimmer: ${f1.toFixed(2)} against ${f0.toFixed(2)}`);
  const [b0, b1] = [await sd({}, beyond), await sd(rip, beyond)];
  assert.ok(Math.abs(b1 - b0) < 0.5, `past the fade nothing: ${b1.toFixed(2)} against ${b0.toFixed(2)}`);
  // (and the amount: a function of S0, here none)
  assert.ok(Math.abs(await sd({ distant: { ripples: () => float(0) } }, close) - c0) < 0.5, 'an amount of 0 draws none');
});

gpuTest('pavedGround distant: the undulation tilts the ground where undulate says, nowhere else', async () => {
  const opt = { span: 6, W: 96, height: 20, sun: [1, 0.35, 0] }, sd = async o => stats(await draw(dist({ rippleAmount: () => float(0), ...o }), opt)).sd;
  const none = await sd({}), on = await sd({ distant: { undulate: () => float(1), undulation: [[0.77, 0.03]] } }), off = await sd({ distant: { undulate: () => float(0), undulation: [[0.77, 0.03]] } });
  assert.ok(on > 4 * none + 0.5 && Math.abs(off - none) < 0.2, `undulated ${on.toFixed(2)}, undulate 0 ${off.toFixed(2)}, none ${none.toFixed(2)}`);
});

gpuTest('pavedGround distant: the shadows toward a low light carry on past the march; the ripples\' mean where too fine to draw', async () => {
  // (the far shadow as grey, the light low along the wind so the ripples' crests shade their troughs)
  const shade = async (o, { dir = [0, 0.12, 1], enabled = 1, ...opt }) => {
    const G = dist(o); G.uniforms.lightDir.value.set(...dir).normalize(); G.uniforms.enabled.value = enabled;
    return stats(await draw({ ...G, colorNode: vec3(G.nodes.farShadow) }, { basic: true, ...opt })).mean / 255;
  };
  const rip = { distant: { ripples: true } }, drawn = { span: 1, W: 96, height: 20 }, fine = { span: 60, W: 96, height: 20 };
  const r1 = await shade(rip, drawn), r2 = await shade(rip, fine), up = await shade(rip, { ...drawn, dir: [0, 1, 0] }), off = await shade(rip, { ...drawn, enabled: 0 });
  assert.ok(r1 < 0.97 && r2 < 0.97, `the ripples shade: ${r1.toFixed(3)} drawn, ${r2.toFixed(3)} finer than a pixel`);
  assert.ok(Math.abs(r1 - r2) < 0.04, `the same mean either way: ${r1.toFixed(3)} and ${r2.toFixed(3)}`);
  assert.ok(up > 0.995 && off > 0.995, `overhead ${up.toFixed(3)}, relief off ${off.toFixed(3)}: none`);
  // the stones' shadows too, and none close up (the march's own there)
  const st = await shade({ keep: 0.95, rippleAmount: () => float(0), distant: {} }, { span: 1, W: 96, height: 20, dir: [1, 0.12, 0.3] });
  const near = await shade({ keep: 0.95, rippleAmount: () => float(0), distant: {} }, { span: 1, W: 96, height: 3, dir: [1, 0.12, 0.3] });
  assert.ok(st < 0.985 && near > 0.999, `the stones past the march ${st.toFixed(3)}, within it ${near.toFixed(3)} (left to the march)`);
});
