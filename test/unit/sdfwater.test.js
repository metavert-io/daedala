// Water drawn from a signed distance field (src/nodes/sdfwater.js): a slab of water seen against what lies behind it lets
// that through dimmed by Beer-Lambert over its thickness, by colour (the reds first), at Fresnel's transmission in and out.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu, closeGpu } from '../../src/host/gpu.js';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
after(closeGpu);

test('a slab of water 30 cm thick lets what is behind it through by Beer-Lambert, reds first', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl');
  const { createSdfWater } = await import('../../src/nodes/sdfwater.js');
  const { createMedium } = await import('../../src/solvers/medium.js');
  const { seaOpticsJS, fresnelJS } = await import('../../src/nodes/sea.js');
  const { renderer } = gpu;
  // a box 4 m x 2 m x 4 m; the slab is water between 0.85 and 1.15 m up it (its distance field: |y - 1| - 0.15, in metres)
  const N = [40, 20, 40], vox = 0.1, band = 0.4, data = new Uint16Array(N[0] * N[1] * N[2]);
  for (let k = 0; k < N[2]; k++) for (let j = 0; j < N[1]; j++) for (let i = 0; i < N[0]; i++) data[(k * N[1] + j) * N[0] + i] = THREE.DataUtils.toHalfFloat(Math.max(-band, Math.min(band, Math.abs((j + 0.5) * vox - 1) - 0.15)));
  const sdf = new THREE.Data3DTexture(data, ...N); sdf.format = THREE.RedFormat; sdf.type = THREE.HalfFloatType; sdf.minFilter = sdf.magFilter = THREE.LinearFilter; sdf.needsUpdate = true;
  const medium = createMedium({ type: 'reef' });
  // (no sky, no sun: only the light from behind comes through)
  const env = { sunDir: TSL.uniform(new THREE.Vector3(0, 1, 0)), sunColor: TSL.uniform(new THREE.Color(0, 0, 0)), ambient: TSL.uniform(new THREE.Color(0, 0, 0)), sky: () => TSL.vec3(0), wind: { dir: TSL.uniform(new THREE.Vector2(1, 0)), speed: TSL.uniform(0.5) } };
  const water = createSdfWater({ box: { origin: [-2, -1, -2], size: [4, 2, 4] }, fields: { sdf }, band, voxel: vox, env, medium, turbid: 0, detail: 0, normalStencil: 1 });
  const scene = new THREE.Scene(), back = new THREE.Mesh(new THREE.PlaneGeometry(40, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicNodeMaterial({ color: 0xffffff }));
  // (the backdrop inside the box, below the slab, as the reef is under a barrel: what the water sees through it)
  back.position.y = -0.8; scene.add(back, water.mesh);
  const W = 64, H = 64, cam = new THREE.PerspectiveCamera(20, 1, 0.1, 50); cam.position.set(0, 6, 0); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
  const own = renderer.getDrawingBufferSize; renderer.getDrawingBufferSize = v => v.set(W, H);
  const rt = new THREE.RenderTarget(W, H, { type: THREE.FloatType, depthBuffer: true });
  let px;
  const { trapGpuErrors } = await import('../../src/host/gpu.js');
  try { await trapGpuErrors(gpu, 'the water', async () => { renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null); }); px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H); }
  finally { renderer.getDrawingBufferSize = own; }
  const c = [0, 1, 2].map(ch => px[((H / 2) * W + W / 2) * 4 + ch]);
  const ext = seaOpticsJS(medium).extinction, T = (1 - fresnelJS(1)) ** 2;
  [0, 1, 2].forEach(ch => { const want = Math.exp(-ext[ch] * 0.3) * T; assert.ok(Math.abs(c[ch] / want - 1) < 0.04, `channel ${ch}: ${c[ch].toFixed(4)}, Beer-Lambert gives ${want.toFixed(4)}`); });
  assert.ok(c[0] < c[1] && c[0] < c[2], 'the reds go first');
});

// o.inset: a second pair of frames from the same textures (a finer run of a part of the box), drawn in its window and the
// base pair elsewhere: here the base holds a slab 30 cm thick, the inset's region one 60 cm thick over the box's x from 2
// to 4 m; looked through from above, each shows its own thickness by Beer-Lambert
test('an inset region is drawn in its window, the base pair elsewhere, each by its own thickness', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl');
  const { createSdfWater } = await import('../../src/nodes/sdfwater.js');
  const { createMedium } = await import('../../src/solvers/medium.js');
  const { seaOpticsJS, fresnelJS } = await import('../../src/nodes/sea.js');
  const { renderer } = gpu;
  // (the textures 8 m along x: the box's 4 m (the base), then the inset's region from 4 m, 2 m of it used)
  const N = [80, 20, 40], vox = 0.1, band = 0.4, data = new Uint16Array(N[0] * N[1] * N[2]);
  for (let k = 0; k < N[2]; k++) for (let j = 0; j < N[1]; j++) for (let i = 0; i < N[0]; i++) {
    const half = i < 40 ? 0.15 : 0.3;
    data[(k * N[1] + j) * N[0] + i] = THREE.DataUtils.toHalfFloat(Math.max(-band, Math.min(band, Math.abs((j + 0.5) * vox - 1) - half)));
  }
  const sdf = new THREE.Data3DTexture(data, ...N); sdf.format = THREE.RedFormat; sdf.type = THREE.HalfFloatType; sdf.minFilter = sdf.magFilter = THREE.LinearFilter; sdf.needsUpdate = true;
  const medium = createMedium({ type: 'reef' });
  const env = { sunDir: TSL.uniform(new THREE.Vector3(0, 1, 0)), sunColor: TSL.uniform(new THREE.Color(0, 0, 0)), ambient: TSL.uniform(new THREE.Color(0, 0, 0)), sky: () => TSL.vec3(0), wind: { dir: TSL.uniform(new THREE.Vector2(1, 0)), speed: TSL.uniform(0.5) } };
  const water = createSdfWater({ box: { origin: [-2, -1, -2], size: [4, 2, 4] }, extent: [8, 2, 4], inset: { at: 4, width: 2, feather: 0.2 }, fields: { sdf }, band, voxel: vox, env, medium, turbid: 0, detail: 0, normalStencil: 1 });
  water.setFrames({ inset: { blend: 0, x0A: 2, x0B: 2 } });
  assert.equal(water.U.inOn.value, 1);
  assert.ok(Math.abs(water.U.inLo.value - 2.1) < 1e-9 && Math.abs(water.U.inHi.value - 3.9) < 1e-9, `the window a voxel in from the frames' edges: ${water.U.inLo.value}..${water.U.inHi.value}`);
  const scene = new THREE.Scene(), back = new THREE.Mesh(new THREE.PlaneGeometry(40, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicNodeMaterial({ color: 0xffffff }));
  back.position.y = -0.8; scene.add(back, water.mesh);
  const W = 64, H = 64, cam = new THREE.PerspectiveCamera(40, 1, 0.1, 50); cam.position.set(0, 6, 0); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
  const own = renderer.getDrawingBufferSize; renderer.getDrawingBufferSize = v => v.set(W, H);
  const rt = new THREE.RenderTarget(W, H, { type: THREE.FloatType, depthBuffer: true });
  let px;
  const { trapGpuErrors } = await import('../../src/host/gpu.js');
  try { await trapGpuErrors(gpu, 'the water', async () => { renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null); }); px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H); }
  finally { renderer.getDrawingBufferSize = own; }
  // (the pixel looking down at world x (z = 0): the slab's top at y = 0.15 or 0.3, near enough straight down)
  const at = x => { const v = new THREE.Vector3(x, 0, 0).project(cam), i = Math.round((v.x * 0.5 + 0.5) * W - 0.5), j = Math.round((v.y * 0.5 + 0.5) * H - 0.5); return [0, 1, 2].map(ch => px[(j * W + i) * 4 + ch]); };
  const ext = seaOpticsJS(medium).extinction, T = (1 - fresnelJS(1)) ** 2;
  // (box x 1.5 (world -0.5): the base's 30 cm; box x 2.5 (world 0.5): the inset's 60 cm; each pixel sees the slab a little
  // obliquely: within 6 %)
  for (const [x, L] of [[-0.5, 0.3], [0.5, 0.6]]) {
    const c = at(x), cos = 6 / Math.hypot(6, x);
    [0, 1, 2].forEach(ch => { const want = Math.exp(-ext[ch] * L / cos) * T; assert.ok(Math.abs(c[ch] / want - 1) < 0.06, `world x ${x}, channel ${ch}: ${c[ch].toFixed(4)}, Beer-Lambert over ${L} m gives ${want.toFixed(4)}`); });
  }
  // (with the inset off, the base everywhere)
  water.setFrames({});
  assert.equal(water.U.inOn.value, 0);
});

// a merged stream: the finer run's frames only between the base's times, so a pair about t may have one member that is the
// base's own frame (x0 null): read where the base pair reads it, the window the other member's crop alone
test('an inset member given as the base frame (x0 null) reads the base region; the window is the other member\'s crop', async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl');
  const { createSdfWater } = await import('../../src/nodes/sdfwater.js');
  const { createMedium } = await import('../../src/solvers/medium.js');
  const sdf = new THREE.Data3DTexture(new Uint16Array(8 * 2 * 4), 8, 2, 4);
  const env = { sunDir: TSL.uniform(new THREE.Vector3(0, 1, 0)), sunColor: TSL.uniform(new THREE.Color(1, 1, 1)), ambient: TSL.uniform(new THREE.Color(0, 0, 0)), sky: () => TSL.vec3(0), wind: { dir: TSL.uniform(new THREE.Vector2(1, 0)), speed: TSL.uniform(0.5) } };
  const water = createSdfWater({ box: { origin: [0, 0, 0], size: [4, 2, 4] }, extent: [8, 2, 4], inset: { at: 4, width: 2 }, fields: { sdf }, band: 0.4, voxel: 0.1, env, medium: createMedium({ type: 'reef' }), peel: true });
  const U = water.U, near = (a, b) => Math.abs(a - b) < 1e-9;
  water.setFrames({ inset: { blend: 0.5, peelA: 0.2, peelB: 0.3, x0A: null, x0B: 1 } });
  assert.equal(U.inOn.value, 1);
  assert.ok(near(U.inX0A.value, 4), `the base member read at the base region (x0 = the inset's own offset cancels it): ${U.inX0A.value}`);
  assert.ok(near(U.inLo.value, 1 - 0.3 + 0.1) && near(U.inHi.value, 1 - 0.3 + 2 - 0.1), `the window the tube member's crop, moved by its peel: ${U.inLo.value}..${U.inHi.value}`);
  water.setFrames({ inset: { x0A: null, x0B: null } });
  assert.equal(U.inOn.value, 0, 'two base members: no inset (the base pair draws)');
});

// o.bubbles: the aeration read as a void fraction in bubbles of a given radius: b = 1.5 alpha / r (geometric optics)
test('bubbles scatter 1.5 alpha / r per metre: a void fraction of 0.1 in 1 mm bubbles is 150 per metre', async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl');
  const { createSdfWater } = await import('../../src/nodes/sdfwater.js');
  const { createMedium } = await import('../../src/solvers/medium.js');
  const sdf = new THREE.Data3DTexture(new Uint16Array(8), 2, 2, 2);
  const env = { sunDir: TSL.uniform(new THREE.Vector3(0, 1, 0)), sunColor: TSL.uniform(new THREE.Color(1, 1, 1)), ambient: TSL.uniform(new THREE.Color(0, 0, 0)), sky: () => TSL.vec3(0), wind: { dir: TSL.uniform(new THREE.Vector2(1, 0)), speed: TSL.uniform(0.5) } };
  const mk = o => createSdfWater({ box: { origin: [0, 0, 0], size: [1, 1, 1] }, fields: { sdf }, band: 0.4, voxel: 0.1, env, medium: createMedium({ type: 'reef' }), ...o });
  // (a sphere's extinction efficiency 2: n pi r^2 2 with n = alpha / (4/3 pi r^3))
  const alpha = 0.1, r = 1e-3, n = alpha / (4 / 3 * Math.PI * r ** 3), b = n * Math.PI * r * r * 2;
  assert.ok(Math.abs(mk({ bubbles: { voidAt1: alpha, radius: r } }).U.bubbleScatter.value - b) < 1e-9 * b, `${b} per metre`);
  assert.ok(Math.abs(b - 150) < 1e-9);
  assert.equal(mk({}).U.bubbleScatter.value, 60, 'without o.bubbles, as before');
});

// o.bubbles.radiusChannel: each cell's own Sauter mean radius (as the reference radius over it, in a channel of the
// aeration's texture): smaller bubbles scatter more for the same air (b = 1.5 alpha / r32). A slab of aerated water over a
// bright floor: where the factor is 1 the light comes through as with the reference radius alone; where it is 2 (bubbles
// half the size) less comes through
test('bubbles of half the radius scatter more: less of what lies behind comes through', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl');
  const { createSdfWater } = await import('../../src/nodes/sdfwater.js');
  const { createMedium } = await import('../../src/solvers/medium.js');
  const { renderer } = gpu;
  const N = [40, 20, 40], vox = 0.1, band = 0.4, data = new Uint16Array(N[0] * N[1] * N[2] * 4), H = THREE.DataUtils.toHalfFloat;
  for (let k = 0; k < N[2]; k++) for (let j = 0; j < N[1]; j++) for (let i = 0; i < N[0]; i++) {
    const o = ((k * N[1] + j) * N[0] + i) * 4;
    data[o] = H(Math.max(-band, Math.min(band, Math.abs((j + 0.5) * vox - 1) - 0.15)) / band);
    data[o + 1] = H(0.02);                       // (aeration 0.02: a void fraction of 0.002 at voidAt1 0.1)
    data[o + 2] = H((i < 20 ? 1 : 2) / 8);       // (radius factor 1 on the left half, 2 on the right, over radiusScale 8)
    data[o + 3] = H(0);
  }
  const tex = new THREE.Data3DTexture(data, ...N); tex.format = THREE.RGBAFormat; tex.type = THREE.HalfFloatType; tex.minFilter = tex.magFilter = THREE.LinearFilter; tex.needsUpdate = true;
  const medium = createMedium({ type: 'reef' });
  const env = { sunDir: TSL.uniform(new THREE.Vector3(0, 1, 0)), sunColor: TSL.uniform(new THREE.Color(0, 0, 0)), ambient: TSL.uniform(new THREE.Color(0, 0, 0)), sky: () => TSL.vec3(0), wind: { dir: TSL.uniform(new THREE.Vector2(1, 0)), speed: TSL.uniform(0.5) } };
  const shoot = async bubbles => {
    const water = createSdfWater({ box: { origin: [-2, -1, -2], size: [4, 2, 4] }, fields: { sdf: tex, aeration: tex }, aerationChannel: 'y', sdfScale: band, band, voxel: vox, env, medium, turbid: 0, detail: 0, normalStencil: 1, bubbles });
    const scene = new THREE.Scene(), back = new THREE.Mesh(new THREE.PlaneGeometry(40, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicNodeMaterial({ color: 0xffffff }));
    back.position.y = -0.8; scene.add(back, water.mesh);
    const W = 64, Hh = 64, cam = new THREE.PerspectiveCamera(40, 1, 0.1, 50); cam.position.set(0, 6, 0); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
    const own = renderer.getDrawingBufferSize; renderer.getDrawingBufferSize = v => v.set(W, Hh);
    const rt = new THREE.RenderTarget(W, Hh, { type: THREE.FloatType, depthBuffer: true });
    const { trapGpuErrors } = await import('../../src/host/gpu.js');
    let px;
    try { await trapGpuErrors(gpu, 'the water', async () => { renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null); }); px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, Hh); }
    finally { renderer.getDrawingBufferSize = own; }
    const at = x => { const v = new THREE.Vector3(x, 0, 0).project(cam), i = Math.round((v.x * 0.5 + 0.5) * W - 0.5), j = Math.round((v.y * 0.5 + 0.5) * Hh - 0.5); return px[(j * W + i) * 4 + 1]; };
    return [at(-0.5), at(0.5)];
  };
  const [ref] = await shoot({ voidAt1: 0.1, radius: 1e-3 });
  const [one, two] = await shoot({ voidAt1: 0.1, radius: 1e-3, radiusChannel: 'z', radiusScale: 8 });
  assert.ok(Math.abs(one / ref - 1) < 0.03, `factor 1: as the reference radius alone (${one.toFixed(4)} against ${ref.toFixed(4)})`);
  assert.ok(two < one * 0.97, `bubbles half the size let less through (${two.toFixed(4)} against ${one.toFixed(4)})`);
});

// o.ocean: the water's optics blended toward the ocean's by a weight at each hit, here the page's rule (smoothstep from 8
// to 20 m of depth below the surface): over a bed 30 m down (x > 0) a slab 3 m thick dims what is behind it as the ocean's
// water does, over one a metre down (x < 0) as its own medium (the reef's) does, each by Beer-Lambert (3 m: through 30 cm
// the two waters differ by about 1 %)
test('with an ocean medium, deep water takes the ocean\'s optics and shallow water its own', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl');
  const { createSdfWater } = await import('../../src/nodes/sdfwater.js');
  const { createMedium } = await import('../../src/solvers/medium.js');
  const { seaOpticsJS, fresnelJS } = await import('../../src/nodes/sea.js');
  const { renderer } = gpu;
  const N = [40, 40, 40], vox = 0.1, band = 0.4, data = new Uint16Array(N[0] * N[1] * N[2]);
  for (let k = 0; k < N[2]; k++) for (let j = 0; j < N[1]; j++) for (let i = 0; i < N[0]; i++) data[(k * N[1] + j) * N[0] + i] = THREE.DataUtils.toHalfFloat(Math.max(-band, Math.min(band, Math.abs((j + 0.5) * vox - 2) - 1.5)));
  const sdf = new THREE.Data3DTexture(data, ...N); sdf.format = THREE.RedFormat; sdf.type = THREE.HalfFloatType; sdf.minFilter = sdf.magFilter = THREE.LinearFilter; sdf.needsUpdate = true;
  const reef = createMedium({ type: 'reef' }), ocean = createMedium({ type: 'ocean' });
  const env = { sunDir: TSL.uniform(new THREE.Vector3(0, 1, 0)), sunColor: TSL.uniform(new THREE.Color(0, 0, 0)), ambient: TSL.uniform(new THREE.Color(0, 0, 0)), sky: () => TSL.vec3(0), wind: { dir: TSL.uniform(new THREE.Vector2(1, 0)), speed: TSL.uniform(0.5) } };
  const bed = p => TSL.select(p.x.greaterThan(0), TSL.float(-30), TSL.float(-1));
  const weight = p => TSL.smoothstep(8, 20, p.y.sub(bed(p)));
  const water = createSdfWater({ box: { origin: [-2, -2, -2], size: [4, 4, 4] }, fields: { sdf }, band, voxel: vox, env, medium: reef, ocean: { medium: ocean, weight }, turbid: 0, detail: 0, normalStencil: 1 });
  const scene = new THREE.Scene(), back = new THREE.Mesh(new THREE.PlaneGeometry(40, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicNodeMaterial({ color: 0xffffff }));
  back.position.y = -1.8; scene.add(back, water.mesh);
  const W = 64, H = 64, cam = new THREE.PerspectiveCamera(20, 1, 0.1, 50); cam.position.set(0, 6, 0); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
  const own = renderer.getDrawingBufferSize; renderer.getDrawingBufferSize = v => v.set(W, H);
  const rt = new THREE.RenderTarget(W, H, { type: THREE.FloatType, depthBuffer: true });
  let px;
  const { trapGpuErrors } = await import('../../src/host/gpu.js');
  try { await trapGpuErrors(gpu, 'the water', async () => { renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null); }); px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H); }
  finally { renderer.getDrawingBufferSize = own; }
  // (the pixels 0.6 m either side of the middle along x: which screen side is +x, found from the camera)
  const at = x => { const v = new THREE.Vector3(x, 1.5, 0).project(cam); const i = Math.round((v.x + 1) / 2 * W - 0.5), j = Math.round((v.y + 1) / 2 * H - 0.5); return [0, 1, 2].map(ch => px[(j * W + i) * 4 + ch]); };
  const T = (1 - fresnelJS(1)) ** 2, want = m => seaOpticsJS(m).extinction.map(e => Math.exp(-e * 3) * T);
  const wR = want(reef), wO = want(ocean), deep = at(0.6), shallow = at(-0.6);
  assert.ok(wR.some((v, ch) => Math.abs(v / wO[ch] - 1) > 0.04), `the two waters differ (${wR.map(v => v.toFixed(4))} against ${wO.map(v => v.toFixed(4))})`);
  [0, 1, 2].forEach(ch => {
    assert.ok(Math.abs(deep[ch] / wO[ch] - 1) < 0.04, `deep, channel ${ch}: ${deep[ch].toFixed(4)}, the ocean's water gives ${wO[ch].toFixed(4)}`);
    assert.ok(Math.abs(shallow[ch] / wR[ch] - 1) < 0.04, `shallow, channel ${ch}: ${shallow[ch].toFixed(4)}, its own gives ${wR[ch].toFixed(4)}`);
  });
});

// o.host in time, by U.hostW: at 0 only the page's surface is seen (green, 30 cm up); at 1, past the box's overlap and ramp (0.2 and 0.3 m), the run's own slab is drawn, 30 cm, 15 cm under the
// page's surface
test('host in time: at 0 the page\'s surface alone, at 1 the run\'s own field', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl');
  const { createSdfWater, JOIN_T } = await import('../../src/nodes/sdfwater.js');
  const { createMedium } = await import('../../src/solvers/medium.js');
  const { seaOpticsJS, fresnelJS } = await import('../../src/nodes/sea.js');
  const { renderer } = gpu;
  const N = [40, 20, 40], vox = 0.1, band = 0.4, data = new Uint16Array(N[0] * N[1] * N[2]);
  for (let k = 0; k < N[2]; k++) for (let j = 0; j < N[1]; j++) for (let i = 0; i < N[0]; i++) data[(k * N[1] + j) * N[0] + i] = THREE.DataUtils.toHalfFloat(Math.max(-band, Math.min(band, Math.abs((j + 0.5) * vox - 1) - 0.15)));
  const sdf = new THREE.Data3DTexture(data, ...N); sdf.format = THREE.RedFormat; sdf.type = THREE.HalfFloatType; sdf.minFilter = sdf.magFilter = THREE.LinearFilter; sdf.needsUpdate = true;
  const medium = createMedium({ type: 'reef' });
  const env = { sunDir: TSL.uniform(new THREE.Vector3(0, 1, 0)), sunColor: TSL.uniform(new THREE.Color(0, 0, 0)), ambient: TSL.uniform(new THREE.Color(0, 0, 0)), sky: () => TSL.vec3(0), wind: { dir: TSL.uniform(new THREE.Vector2(1, 0)), speed: TSL.uniform(0.5) } };
  const water = createSdfWater({ box: { origin: [-2, -1, -2], size: [4, 2, 4] }, fields: { sdf }, band, voxel: vox, env, medium, turbid: 0, detail: 0, normalStencil: 1, host: { height: () => TSL.float(0.3), overlap: 0.2, ramp: 0.3 } });
  const scene = new THREE.Scene(), back = new THREE.Mesh(new THREE.PlaneGeometry(40, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicNodeMaterial({ color: 0xffffff }));
  back.position.y = -0.8; scene.add(back, water.mesh);
  // (the page's surface, green, drawn until this water has faded in)
  const page = new THREE.Mesh(new THREE.PlaneGeometry(40, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicNodeMaterial({ color: 0x00ff00 })); page.position.y = 0.3; scene.add(page);
  const W = 32, H = 32, cam = new THREE.PerspectiveCamera(20, 1, 0.1, 50); cam.position.set(0, 6, 0); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
  const { trapGpuErrors } = await import('../../src/host/gpu.js');
  const shot = async w => {
    water.U.hostW.value = w; page.visible = w < JOIN_T;
    const own = renderer.getDrawingBufferSize; renderer.getDrawingBufferSize = v => v.set(W, H);
    const rt = new THREE.RenderTarget(W, H, { type: THREE.FloatType, depthBuffer: true });
    let px;
    try { await trapGpuErrors(gpu, 'the water', async () => { renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null); }); px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H); }
    finally { renderer.getDrawingBufferSize = own; }
    return [0, 1, 2].map(ch => px[((H / 2) * W + W / 2) * 4 + ch]);
  };
  const ext = seaOpticsJS(medium).extinction, T = (1 - fresnelJS(1)) ** 2, want = L => ext.map(e => Math.exp(-e * L) * T);
  const out = await shot(0), inn = await shot(1), wIn = want(0.3);
  assert.ok(out[0] < 0.02 && out[1] > 0.98 && out[2] < 0.02, `at 0: the page's surface (${out.map(v => v.toFixed(3))})`);
  [0, 1, 2].forEach(ch => assert.ok(Math.abs(inn[ch] / wIn[ch] - 1) < 0.04, `eased in, channel ${ch}: ${inn[ch].toFixed(4)}, the 30 cm slab gives ${wIn[ch].toFixed(4)}`));
});

// o.chopDisplace: the surface moved by the wind sea's vertical displacement where it faces up (none where it faces down):
// a chop lifting the water 10 cm everywhere makes the 30 cm slab's top 10 cm higher, its underside where it was, so what is
// behind comes through 40 cm (within 1.2 %: through 30 cm it would be 3.4 % brighter)
test('chopDisplace lifts the upward-facing surface by the chop\'s height, not the underside', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl');
  const { createSdfWater } = await import('../../src/nodes/sdfwater.js');
  const { createMedium } = await import('../../src/solvers/medium.js');
  const { seaOpticsJS, fresnelJS } = await import('../../src/nodes/sea.js');
  const { renderer } = gpu;
  const N = [40, 20, 40], vox = 0.1, band = 0.4, data = new Uint16Array(N[0] * N[1] * N[2]);
  for (let k = 0; k < N[2]; k++) for (let j = 0; j < N[1]; j++) for (let i = 0; i < N[0]; i++) data[(k * N[1] + j) * N[0] + i] = THREE.DataUtils.toHalfFloat(Math.max(-band, Math.min(band, Math.abs((j + 0.5) * vox - 1) - 0.15)));
  const sdf = new THREE.Data3DTexture(data, ...N); sdf.format = THREE.RedFormat; sdf.type = THREE.HalfFloatType; sdf.minFilter = sdf.magFilter = THREE.LinearFilter; sdf.needsUpdate = true;
  const medium = createMedium({ type: 'reef' });
  const env = { sunDir: TSL.uniform(new THREE.Vector3(0, 1, 0)), sunColor: TSL.uniform(new THREE.Color(0, 0, 0)), ambient: TSL.uniform(new THREE.Color(0, 0, 0)), sky: () => TSL.vec3(0), wind: { dir: TSL.uniform(new THREE.Vector2(1, 0)), speed: TSL.uniform(0.5) } };
  // (a chop of one flat lift: displacement (0, 0.1, 0) everywhere, no slope)
  const chop = { tsl: { displacement: () => TSL.vec3(0, 0.1, 0), slope: () => TSL.vec2(0), foam: () => TSL.float(0) }, modes: [], bands: [], __slopeVariance: [] };
  const water = createSdfWater({ box: { origin: [-2, -1, -2], size: [4, 2, 4] }, fields: { sdf }, band, voxel: vox, env, medium, turbid: 0, detail: 0, normalStencil: 1, chopDisplace: true, chop });
  const scene = new THREE.Scene(), back = new THREE.Mesh(new THREE.PlaneGeometry(40, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicNodeMaterial({ color: 0xffffff }));
  back.position.y = -0.8; scene.add(back, water.mesh);
  const W = 32, H = 32, cam = new THREE.PerspectiveCamera(20, 1, 0.1, 50); cam.position.set(0, 6, 0); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
  const own = renderer.getDrawingBufferSize; renderer.getDrawingBufferSize = v => v.set(W, H);
  const rt = new THREE.RenderTarget(W, H, { type: THREE.FloatType, depthBuffer: true });
  let px;
  const { trapGpuErrors } = await import('../../src/host/gpu.js');
  try { await trapGpuErrors(gpu, 'the water', async () => { renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null); }); px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H); }
  finally { renderer.getDrawingBufferSize = own; }
  const c = [0, 1, 2].map(ch => px[((H / 2) * W + W / 2) * 4 + ch]);
  const ext = seaOpticsJS(medium).extinction, T = (1 - fresnelJS(1)) ** 2;
  [0, 1, 2].forEach(ch => { const want = Math.exp(-ext[ch] * 0.4) * T; assert.ok(Math.abs(c[ch] / want - 1) < 0.012, `channel ${ch}: ${c[ch].toFixed(4)}, 40 cm of water gives ${want.toFixed(4)} (30 cm: ${(Math.exp(-ext[ch] * 0.3) * T).toFixed(4)})`); });
});

// o.host: every column of water over the box is this water's, every one outside it the page's, whatever the two heights.
// The page's surface (green) lies 45 cm over the run's slab and is drawn outside the box and 0.3 m in from its sides only,
// 10 cm lower than it says (a mesh's vertices between the points of its height); seen from above, from low outside and along
// a corner, every pixel whose ray comes down to the water, over the box or about it, is drawn (its alpha 1), outside the box
// the page's green, over its middle none of it; and at U.hostW 0 the page's surface alone is seen, drawn whole
test('riseChannel: the lift of the wind waves by the slope kept in the texture is that by six more reads: between two frames, in the inset, at the joined sides', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl'), { createSdfWater } = await import('../../src/nodes/sdfwater.js'), { createMedium } = await import('../../src/solvers/medium.js'), { renderer } = gpu;
  // two frames of a rough, tilted sea in one byte texture each: the box's region, a cell of air, the inset's region; x the distance, y the air, w (d a voxel up - d a voxel down) / 2
  const vox = 0.3, band = 0.6, NX = 40, NY = 24, NZ = 40, IN = 16, OFF = NX + 8, W = OFF + IN, x8 = v => Math.max(-127, Math.min(127, Math.round(v * 127)));
  const make = k => {
    const d = new Int8Array(W * NY * NZ * 4), D = (x, y, z, r) => (y - 3.4 - 0.9 * Math.sin(0.7 * x + k + r) * Math.cos(0.5 * z) - 0.12 * Math.sin(3.1 * x + 2 * z + k)) / Math.hypot(1, 0.8 * Math.cos(0.7 * x + k + r));
    for (let z = 0; z < NZ; z++) for (let y = 0; y < NY; y++) for (let x = 0; x < W; x++) { const i = ((z * NY + y) * W + x) * 4, inset = x >= OFF, X = (inset ? x - OFF + 10 : x) * vox; d[i] = x >= NX && !inset ? 127 : x8(D(X, y * vox, z * vox, inset ? 0.15 : 0) / band); d[i + 1] = x8(0.5 + 0.5 * Math.sin(1.3 * X + z * vox)); }
    for (let z = 0; z < NZ; z++) for (let y = 0; y < NY; y++) for (let x = 0; x < W; x++) { const at = q => d[((z * NY + Math.max(0, Math.min(NY - 1, q))) * W + x) * 4]; d[((z * NY + y) * W + x) * 4 + 3] = Math.round((at(y + 1) - at(y - 1)) / 2); }
    const t = new THREE.Data3DTexture(d, W, NY, NZ); t.format = THREE.RGBAFormat; t.type = THREE.ByteType; t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; return t;
  };
  const tex = [make(0), make(0.6)], chop = { modes: [], bands: [], __slopeVariance: [], tsl: { displacement: xz => TSL.vec3(0, xz.x.mul(1.9).sin().mul(xz.y.mul(1.3).cos()).mul(0.17), 0), slope: () => TSL.vec2(0), foam: () => TSL.float(0) } };
  const env = { sunDir: TSL.vec3(0, 1, 0), sunColor: TSL.vec3(1), ambient: TSL.vec3(1), sky: () => TSL.vec3(1), wind: { dir: TSL.vec2(1, 0), speed: TSL.float(7) } };
  const mk = o => createSdfWater({ box: { origin: [0, 0, 0], size: [NX * vox, NY * vox, NZ * vox] }, extent: [W * vox, NY * vox, NZ * vox], inset: { at: OFF * vox, width: IN * vox, feather: 0.6 }, fields: { sdf: tex, aeration: tex }, aerationChannel: 'y', sdfScale: band, band, voxel: vox, env, medium: createMedium({ type: 'reef' }), turbid: 0, detail: 0, peel: true, chop, chopDisplace: true, host: { height: xz => xz.x.mul(0.2).sin().mul(0.3).add(3.4), overlap: 1, ramp: 4 }, ...o });
  const M = 20000, P = TSL.instancedArray(M, 'vec4'), out = TSL.instancedArray(M, 'vec4'); let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < M; i++) P.value.array.set([0.05 + rnd() * (NX * vox - 0.1), 2 + rnd() * 3, 0.05 + rnd() * (NZ * vox - 0.1), 0], i * 4);
  const read = async w => {
    w.setFrames({ blend: 0.37, peelA: 0.45, peelB: 0.8, inset: { blend: 0.71, peelA: 0.2, peelB: 0.1, x0A: 10 * vox, x0B: 10 * vox + 0.3 } });
    await renderer.computeAsync(TSL.Fn(() => { const q = P.element(TSL.instanceIndex).xyz.toVar(), d = w.field.distance(q).toVar(); out.element(TSL.instanceIndex).assign(TSL.vec4(d, d.sub(w.field.drawn(q)), 0, 0)); })().compute(M));
    return new Float32Array(await renderer.getArrayBufferAsync(out.value)).slice();
  };
  const a = await read(mk({})), b = await read(mk({ riseChannel: 'w' })), E = { side: [], inset: [], rest: [] }; let lifted = 0;
  for (let i = 0; i < M; i++) {
    if (Math.abs(a[i * 4]) >= band * 0.95) continue;
    const x = P.value.array[i * 4], z = P.value.array[i * 4 + 2], side = Math.min(x, z, NX * vox - x, NZ * vox - z);
    if (Math.abs(a[i * 4 + 1]) > 0.02) lifted++; E[side < 5 ? 'side' : x > 3.6 && x < 7.4 ? 'inset' : 'rest'].push(Math.abs(a[i * 4 + 1] - b[i * 4 + 1]));
  }
  assert.ok(lifted > 500, `places with a lift over 2 cm: ${lifted}`);
  for (const [k, v] of Object.entries(E)) { v.sort((p, q) => p - q); if (k !== 'rest') assert.ok(v.length > 200, `${k}: ${v.length} places`); else if (!v.length) continue; const p95 = v[Math.floor(v.length * 0.95)], most = v[v.length - 1]; assert.ok(p95 < 0.002 && most < 0.005, `${k}: ${v.length} places, 95 % within ${(p95 * 100).toFixed(3)} cm, worst ${(most * 100).toFixed(3)}`); }
});

// A sea of swells (half a metre up and down, some 5 m apart) seen from a metre over it along the water, its coarse field without a long step in it: with
// coarseTops each ray meets the water where it does without, between two frames moved along x too, at steps enough for both and coneSteps off (its least step, two
// pixels wide, may cross a crest or not by where it happens to fall: both marches then differ from a fine one, alike).
// The place is compared, how far off each ray meets the water, not the colour: what the light in the water comes to is one of two values at places here, by a
// millimetre of the start; and in 40 steps, too few for either, a third or more of the water that is not reached without it is
// startBlocks is asked the same: each block's first ray leaves none of its pixels past the water, and what is left to them takes few steps
test('coarseTops, startBlocks: a look along the water meets the same water, in far fewer steps', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl'), { createSdfWater } = await import('../../src/nodes/sdfwater.js'), { createMedium } = await import('../../src/solvers/medium.js'), { trapGpuErrors } = await import('../../src/host/gpu.js'), { renderer } = gpu;
  const vox = 0.3, band = 0.6, CELL = 2.4, C = [20, 3, 10], N = C.map(c => c * 8), S = N.map(n => n * vox), sea = (x, z) => 3.2 + 0.5 * Math.sin(1.2 * x) * Math.cos(0.9 * z);
  const field = shift => { const d = new Int8Array(N[0] * N[1] * N[2]); for (let k = 0; k < N[2]; k++) for (let j = 0; j < N[1]; j++) for (let i = 0; i < N[0]; i++) d[(k * N[1] + j) * N[0] + i] = Math.max(-127, Math.min(127, Math.round(127 / band * 0.86 * ((j + 0.5) * vox - sea((i + 0.5) * vox + shift, (k + 0.5) * vox)))));
    const t = new THREE.Data3DTexture(d, ...N); t.format = THREE.RedFormat; t.type = THREE.ByteType; t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; return { d, t }; };
  // (frame B's water stands 0.6 m further on: peelA 0.24, peelB 0.36 bring the two together)
  const A = field(0), B = field(-0.6), reach = [2.4, 9.6], half = Math.fround, NX2 = C[0] * 2, NZ2 = C[2] * 2, top = new Float32Array(NX2 * NZ2).fill(-1000);
  for (const { d } of [A, B]) for (let k = 0; k < N[2]; k++) for (let i = 0; i < N[0]; i++) for (let j = N[1] - 1; j >= 0; j--) if (d[(k * N[1] + j) * N[0] + i] <= 127 * 0.5) { const c = (k >> 2) * NX2 + (i >> 2); top[c] = Math.max(top[c], half((j + 1.5) * vox)); break; }
  const layers = tops => { const H = C[1] + (tops ? 4 : 0), a = new Uint16Array(C[0] * H * C[2] * 2), put = (x, y, z, p, q) => { const at = ((z * H + y) * C[0] + x) * 2; a[at] = THREE.DataUtils.toHalfFloat(p); a[at + 1] = THREE.DataUtils.toHalfFloat(q); };
    for (let z = 0; z < C[2]; z++) for (let x = 0; x < C[0]; x++) for (let y = 0; y < C[1]; y++) put(x, y, z, 0, S[1]);
    if (tops) for (let z = 0; z < NZ2; z++) for (let x = 0; x < NX2; x++) { const T = reach.map(R => { const n = Math.ceil(R / 1.2 - 1e-6); let m = -1000; for (let k = Math.max(0, z - n); k <= Math.min(NZ2 - 1, z + n); k++) for (let i = Math.max(0, x - n); i <= Math.min(NX2 - 1, x + n); i++) m = Math.max(m, top[k * NX2 + i]); return m + 1 / 64; }); put(x >> 1, C[1] + (x & 1) + 2 * (z & 1), z >> 1, ...T); }
    const t = new THREE.Data3DTexture(a, C[0], H, C[2]); t.format = THREE.RGFormat; t.type = THREE.HalfFloatType; t.minFilter = t.magFilter = THREE.NearestFilter; t.needsUpdate = true; return t; };
  const env = { sunDir: TSL.uniform(new THREE.Vector3(0.6, 0.8, 0)), sunColor: TSL.uniform(new THREE.Color(1, 1, 1)), ambient: TSL.uniform(new THREE.Color(0.5, 0.5, 0.5)), sky: d => TSL.vec3(d.y.max(0), 0.3, 0.6), wind: { dir: TSL.uniform(new THREE.Vector2(1, 0)), speed: TSL.uniform(4) } };
  const W = 128, H = 64, shot = async (tops, steps, eye, coneSteps = 2, blocks = 0) => {
    const water = createSdfWater({ box: { origin: [0, 0, 0], size: S }, fields: { sdf: [A.t, B.t] }, sdfScale: band, band, voxel: vox, env, medium: createMedium({ type: 'reef' }), turbid: 0, detail: 0, debug: 'far', peel: true, steps, coneSteps, coarse: layers(tops), coarseCell: CELL, coarseTop: true, ...(tops ? { coarseTops: { layer: C[1], reach } } : {}), ...(blocks ? { startBlocks: blocks } : {}) });
    water.setFrames({ blend: 0.4, peelA: 0.24, peelB: 0.36 });
    const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(24, W / H, 0.05, 200); scene.add(water.mesh); cam.position.set(...eye); cam.lookAt(S[0], 3.1, S[2] / 2); cam.updateMatrixWorld();
    const rt = new THREE.RenderTarget(W, H, { type: THREE.FloatType, depthBuffer: true }), own = renderer.getDrawingBufferSize; renderer.getDrawingBufferSize = v => v.set(W, H); let px;
    try { await trapGpuErrors(gpu, 'the water', async () => { water.start?.render(renderer, cam, W, H); renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null); }); const d = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H); px = Array.from({ length: W * H }, (_, i) => d[i * 4] || Infinity); }
    finally { renderer.getDrawingBufferSize = own; rt.dispose(); }
    return px;
  };
  // (blocks of 4, and of 2 from the third eye outside the box: in so small a picture wider ones are wider there than the ray stands clear of the water)
  for (const eye of [[1, 4.7, 12], [2, 4.4, 3], [-9, 4.6, -4]]) for (const [tops, blocks] of [[true, 0], [false, eye[0] < 0 ? 2 : 4]]) {
    const a = await shot(false, 6000, eye, 0), b = await shot(tops, 6000, eye, 0, blocks), c = await shot(false, 40, eye), d = await shot(tops, 40, eye, 2, blocks); let seen = 0, other = 0, lostC = 0, lostD = 0; const far = [];
    for (let i = 0; i < W * H; i++) { const drawn = a[i] < 100; if (drawn) { seen++; if (!(c[i] < 100)) lostC++; if (!(d[i] < 100)) lostD++; } if (drawn !== b[i] < 100 || Math.abs(a[i] - b[i]) > 0.3) other++; else if (drawn) far.push(Math.abs(a[i] - b[i])); }
    far.sort((p, q) => p - q);
    assert.ok(seen > 1500, `${seen} pixels of water`);
    assert.ok(other <= 0.001 * W * H, `${other} of ${W * H} rays meet the water over 30 cm from where they do without it, or not at all`);
    assert.ok(far[Math.floor(far.length * 0.95)] < 0.05, `95 in 100 within ${far[Math.floor(far.length * 0.95)]} m`);
    if (process.env.SHOW) console.log(`${blocks ? 'blocks' : 'tops'} from ${eye}: seen ${seen}, other ${other}, p50 ${far[far.length >> 1]}, p95 ${far[Math.floor(far.length * 0.95)]}, p99 ${far[Math.floor(far.length * 0.99)]}; not reached in 40 steps: without ${lostC}, with ${lostD}`);
    assert.ok(lostC > (eye[0] < 0 ? 0.05 : 0.1) * seen, `without it, ${lostC} of ${seen} not reached in 40 steps (else this shows nothing)`);
    // (blocks from the third eye: a pixel is so wide there in this small picture that the first look stops where the kept bricks begin, and saves nothing)
    assert.ok(eye[0] < 0 && blocks ? lostD <= lostC : lostD < lostC * (eye[0] < 0 ? 0.8 : 2 / 3), `with it, ${lostD} not reached in 40 steps, without ${lostC}`);
  }
});

test('host: one owner a column, and no pixel over the box left empty', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl');
  const { createSdfWater } = await import('../../src/nodes/sdfwater.js');
  const { createMedium } = await import('../../src/solvers/medium.js');
  const { trapGpuErrors } = await import('../../src/host/gpu.js');
  const { renderer } = gpu;
  const N = [40, 20, 40], vox = 0.1, band = 0.4, data = new Uint16Array(N[0] * N[1] * N[2]);
  for (let k = 0; k < N[2]; k++) for (let j = 0; j < N[1]; j++) for (let i = 0; i < N[0]; i++) data[(k * N[1] + j) * N[0] + i] = THREE.DataUtils.toHalfFloat(Math.max(-band, Math.min(band, (j + 0.5) * vox - 1.15)));
  const sdf = new THREE.Data3DTexture(data, ...N); sdf.format = THREE.RedFormat; sdf.type = THREE.HalfFloatType; sdf.minFilter = sdf.magFilter = THREE.LinearFilter; sdf.needsUpdate = true;
  const medium = createMedium({ type: 'reef' }), Y = 0.6, overlap = 0.3;
  const env = { sunDir: TSL.uniform(new THREE.Vector3(0, 1, 0)), sunColor: TSL.uniform(new THREE.Color(0, 0, 0)), ambient: TSL.uniform(new THREE.Color(0, 0, 0)), sky: () => TSL.vec3(1, 0, 0), wind: { dir: TSL.uniform(new THREE.Vector2(1, 0)), speed: TSL.uniform(0.5) } };
  const water = createSdfWater({ box: { origin: [-2, -1, -2], size: [4, 2, 4] }, fields: { sdf }, band, voxel: vox, env, medium, turbid: 0, detail: 0, normalStencil: 1, host: { height: () => TSL.float(Y), overlap, ramp: 0.8 } });
  const scene = new THREE.Scene(), hidden = TSL.uniform(1), pageMat = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide });
  const inBy = TSL.float(2).sub(TSL.max(TSL.abs(TSL.positionWorld.x), TSL.abs(TSL.positionWorld.z)));
  pageMat.colorNode = TSL.vec3(0, 1, 0); pageMat.opacityNode = TSL.select(inBy.greaterThan(overlap).and(hidden.greaterThan(0.5)), TSL.float(0), TSL.float(1)); pageMat.alphaTest = 0.5;
  const page = new THREE.Mesh(new THREE.PlaneGeometry(60, 60).rotateX(-Math.PI / 2), pageMat); page.position.y = Y - 0.1; scene.add(page, water.mesh);
  const W = 96, H = 96;
  const shot = async (eye, w = 1) => {
    water.U.hostW.value = w; hidden.value = w > 0 ? 1 : 0;
    const cam = new THREE.PerspectiveCamera(40, 1, 0.05, 100); cam.position.set(...eye); cam.lookAt(0, 0.4, 0); cam.updateMatrixWorld();
    const own = renderer.getDrawingBufferSize; renderer.getDrawingBufferSize = v => v.set(W, H);
    const rt = new THREE.RenderTarget(W, H, { type: THREE.FloatType, depthBuffer: true });
    let px;
    try { await trapGpuErrors(gpu, 'the water', async () => { renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null); }); px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H); }
    finally { renderer.getDrawingBufferSize = own; }
    // each pixel's ray to the page's height: its place there, and what was drawn
    const out = [];
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const d = new THREE.Vector3((i + 0.5) / W * 2 - 1, 1 - (j + 0.5) / H * 2, 0.5).unproject(cam).sub(cam.position), s = (Y - eye[1]) / d.y;
      if (s > 0) out.push({ in: 2 - Math.max(Math.abs(eye[0] + d.x * s), Math.abs(eye[2] + d.z * s)), c: [0, 1, 2, 3].map(ch => px[(j * W + i) * 4 + ch]) });
    }
    return out;
  };
  for (const eye of [[0, 8, 0.01], [0, 1.3, 6], [5, 0.9, 5], [-7, 0.75, 1]]) {
    const P = await shot(eye), over = P.filter(p => p.in > -20), empty = over.filter(p => !(p.c[3] > 0.99));
    assert.ok(over.length > 100, `${over.length} pixels on the water from ${eye}`);
    assert.equal(empty.length, 0, `from ${eye}: ${empty.length} of ${over.length} pixels on the water are empty, the first ${empty[0]?.in.toFixed(2)} m in`);
  }
  const top = await shot([0, 8, 0.01]), mean = (P, ch) => P.reduce((s, p) => s + p.c[ch], 0) / P.length;
  assert.ok(mean(top.filter(p => p.in > 1), 1) < 0.02, 'none of the page\'s surface over the middle of the box');
  assert.ok(mean(top.filter(p => p.in < -0.1), 1) > 0.98, 'the page\'s surface alone outside it');
  const before = await shot([0, 8, 0.01], 0);
  assert.ok(before.every(p => p.c[1] > 0.98 && p.c[0] < 0.02), 'before it fades in: the page\'s surface alone');
});

// (o.startBlocks beside o.host: along the box's sides the field runs to the page's height, metres under a sheet that stands there, and the mix of the two
// distances rises faster than either: the first look must not step past the sheet by it)
test('startBlocks, host: a sheet standing where the field is eased from the page is met as without it', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl'), { createSdfWater } = await import('../../src/nodes/sdfwater.js'), { createMedium } = await import('../../src/solvers/medium.js'), { trapGpuErrors } = await import('../../src/host/gpu.js'), { renderer } = gpu;
  const vox = 0.15, band = 0.6, N = [80, 48, 64], S = N.map(n => n * vox), data = new Uint16Array(N[0] * N[1] * N[2]), put = v => THREE.DataUtils.toHalfFloat(Math.max(-band, Math.min(band, v)));
  // (level water 1 m up, and out of it a sheet 0.5 m thick, 6 m tall, across the look 3.1 m in from the side)
  for (let k = 0; k < N[2]; k++) for (let j = 0; j < N[1]; j++) for (let i = 0; i < N[0]; i++) { const x = (i + 0.5) * vox, y = (j + 0.5) * vox; data[(k * N[1] + j) * N[0] + i] = put(Math.min(y - 1, Math.max(Math.abs(x - 3.1) - 0.25, y - 6))); }
  const sdf = new THREE.Data3DTexture(data, ...N); sdf.format = THREE.RedFormat; sdf.type = THREE.HalfFloatType; sdf.minFilter = sdf.magFilter = THREE.LinearFilter; sdf.needsUpdate = true;
  const env = { sunDir: TSL.uniform(new THREE.Vector3(0, 1, 0)), sunColor: TSL.uniform(new THREE.Color(1, 1, 1)), ambient: TSL.uniform(new THREE.Color(1, 1, 1)), sky: () => TSL.vec3(1, 0, 0), wind: { dir: TSL.uniform(new THREE.Vector2(1, 0)), speed: TSL.uniform(0.5) } }, W = 128, H = 64;
  const shot = async blocks => {
    const water = createSdfWater({ box: { origin: [0, 0, 0], size: S }, fields: { sdf }, band, voxel: vox, env, medium: createMedium({ type: 'reef' }), turbid: 0, detail: 0, steps: 4000, coneSteps: 0.1, debug: 'far', host: { height: () => TSL.float(1), overlap: 0.5, ramp: 3 }, ...(blocks ? { startBlocks: blocks } : {}) });
    const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(30, W / H, 0.05, 200); scene.add(water.mesh); cam.position.set(-6, 4.4, S[2] / 2); cam.lookAt(3, 3.4, S[2] / 2); cam.updateMatrixWorld();
    const rt = new THREE.RenderTarget(W, H, { type: THREE.FloatType, depthBuffer: true }), own = renderer.getDrawingBufferSize; renderer.getDrawingBufferSize = v => v.set(W, H); let px;
    try { await trapGpuErrors(gpu, 'the water', async () => { water.start?.render(renderer, cam, W, H); renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null); }); const a = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H); px = Float32Array.from({ length: W * H }, (_, i) => a[i * 4] || 1e3); }
    finally { renderer.getDrawingBufferSize = own; rt.dispose(); }
    return px;
  };
  const a = await shot(0), b = await shot(4); let sheet = 0, lost = 0;
  for (let i = 0; i < W * H; i++) { if (a[i] > 7.5 && a[i] < 10) { sheet++; if (Math.abs(a[i] - b[i]) > 0.05) lost++; } }
  if (process.env.SHOW) console.log(`${sheet} pixels of the sheet, ${lost} not met`);
  assert.ok(sheet > 2000, `${sheet} pixels of the sheet`);
  assert.ok(lost <= 2, `${lost} of ${sheet} rays go past it or meet it elsewhere`);
});

// o.light: the light volume against what is known. A flat sea filling the lower half of a box, the sun 30 degrees up: a point z m
// down is reached along the beam Snell bends (sin t = cos 30 / n) through z / cos t of water, with the share the surface
// lets in, (1 - F) cos i / cos t; with bubbles everywhere in the water, their transport depth 0.15 b on that path is added
const slabLight = async ({ air = 0, elev = 30 }) => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl');
  const { createSdfWater } = await import('../../src/nodes/sdfwater.js'), { createMedium } = await import('../../src/solvers/medium.js');
  const { trapGpuErrors } = await import('../../src/host/gpu.js'), { renderer } = gpu;
  const N = [80, 30, 40], vox = 0.2, band = 0.6, data = new Uint16Array(N[0] * N[1] * N[2]), aerD = new Uint8Array(N[0] * N[1] * N[2]).fill(Math.round(air * 255));
  for (let k = 0; k < N[2]; k++) for (let j = 0; j < N[1]; j++) for (let i = 0; i < N[0]; i++) data[(k * N[1] + j) * N[0] + i] = THREE.DataUtils.toHalfFloat(Math.max(-band, Math.min(band, (j + 0.5) * vox - 4)));
  const t3 = (d, type) => { const t = new THREE.Data3DTexture(d, ...N); t.format = THREE.RedFormat; t.type = type; t.minFilter = t.magFilter = THREE.LinearFilter; t.unpackAlignment = 1; t.needsUpdate = true; return t; };
  const e = elev * Math.PI / 180, env = { sunDir: TSL.uniform(new THREE.Vector3(Math.cos(e), Math.sin(e), 0)), sunColor: TSL.uniform(new THREE.Color(1, 1, 1)), ambient: TSL.uniform(new THREE.Color(1, 1, 1)), sky: () => TSL.vec3(1), wind: { dir: TSL.uniform(new THREE.Vector2(1, 0)), speed: TSL.uniform(0.5) } };
  const water = createSdfWater({ box: { origin: [-8, -4, -4], size: [16, 6, 8] }, fields: { sdf: t3(data, THREE.HalfFloatType), aeration: t3(aerD, THREE.UnsignedByteType) }, band, voxel: vox, env, medium: createMedium({ type: 'reef' }), turbid: 0, bubbles: { voidAt1: 0.1, radius: 1.5e-3 }, light: { cell: 0.8, cellY: 0.5 } });
  const pts = []; for (const y of [-0.5, -1, -2, -3]) pts.push([-3, y, 0]);
  const P = TSL.instancedArray(Float32Array.from(pts.flatMap(([x, y, z]) => [x + 8, y + 4, z + 4, 0])), 'vec4'), out = TSL.instancedArray(pts.length, 'vec4');
  await trapGpuErrors(gpu, 'the light', async () => { water.light(renderer); renderer.compute(TSL.Fn(() => { out.element(TSL.instanceIndex).assign(water.lightVolume.at(P.element(TSL.instanceIndex).xyz)); })().compute(pts.length)); });
  const a = new Float32Array(await renderer.getArrayBufferAsync(out.value));
  return { b: water.U.bubbleScatter.value * Math.round(air * 255) / 255, at: pts.map(([, y], i) => ({ depth: -y, L: a[i * 4], tau: a[i * 4 + 1], sky: a[i * 4 + 2], el: a[i * 4 + 3] })) };
};
test('light: a flat sea\'s sun by Snell, Fresnel and the length of the bent beam; bubbles by their transport depth', { skip: gpuReason ?? false }, async () => {
  const { fresnelJS, SEA_IOR } = await import('../../src/nodes/sea.js');
  for (const elev of [11, 30, 70]) {
    const ci = Math.sin(elev * Math.PI / 180), ct = Math.sqrt(1 - (1 - ci * ci) / SEA_IOR ** 2), into = -Math.log(ci / ct * (1 - fresnelJS(ci)));
    const clear = await slabLight({ elev }), milky = await slabLight({ elev, air: 0.05 });
    clear.at.forEach((q, k) => {
      const L = q.depth / ct, m = milky.at[k];
      assert.ok(Math.abs(q.L - L) < 0.03 * L + 0.06, `sun ${elev} up, ${q.depth} m down: ${q.L.toFixed(3)} m of water, Snell's beam ${L.toFixed(3)}`);
      assert.ok(Math.abs(q.tau - into) < 0.02, `sun ${elev} up: let in e^-${q.tau.toFixed(3)}, Fresnel and the beam's narrowing e^-${into.toFixed(3)}`);
      assert.ok(Math.abs(q.el - ct) < 0.005, `sun ${elev} up: the beam's slope ${q.el.toFixed(3)}, Snell's ${ct.toFixed(3)}`);
      assert.ok(Math.abs(m.tau - q.tau - 0.15 * milky.b * L) < 0.06 * 0.15 * milky.b * L + 0.05, `bubbles of ${milky.b.toFixed(2)}/m, ${q.depth} m down: ${(m.tau - q.tau).toFixed(3)}, 0.15 b L ${(0.15 * milky.b * L).toFixed(3)}`);
    });
  }
});

// (light is not made: under a sky of radiance 1 all round and no sun, a layer of bubbles, thin to thick, sends back no more than
// 1, and more the more of them there are; the backdrop black)
test('light: under an even sky a bubbly layer sends back no more than it gets', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl');
  const { createSdfWater } = await import('../../src/nodes/sdfwater.js'), { createMedium } = await import('../../src/solvers/medium.js'), { trapGpuErrors } = await import('../../src/host/gpu.js');
  const { renderer } = gpu, N = [40, 20, 40], vox = 0.2, band = 0.6, n = N[0] * N[1] * N[2], data = new Uint16Array(n);
  for (let k = 0; k < N[2]; k++) for (let j = 0; j < N[1]; j++) for (let i = 0; i < N[0]; i++) data[(k * N[1] + j) * N[0] + i] = THREE.DataUtils.toHalfFloat(Math.max(-band, Math.min(band, Math.abs((j + 0.5) * vox - 2) - 1)));
  const t3 = (d, type) => { const t = new THREE.Data3DTexture(d, ...N); t.format = THREE.RedFormat; t.type = type; t.minFilter = t.magFilter = THREE.LinearFilter; t.unpackAlignment = 1; t.needsUpdate = true; return t; };
  const env = { sunDir: TSL.uniform(new THREE.Vector3(0.6, 0.8, 0)), sunColor: TSL.uniform(new THREE.Color(0, 0, 0)), ambient: TSL.uniform(new THREE.Color(Math.PI, Math.PI, Math.PI)), sky: () => TSL.vec3(1), wind: { dir: TSL.uniform(new THREE.Vector2(1, 0)), speed: TSL.uniform(0.5) } };
  const shot = async air => {
    const water = createSdfWater({ box: { origin: [-4, -2, -4], size: [8, 4, 8] }, fields: { sdf: t3(data, THREE.HalfFloatType), aeration: t3(new Uint8Array(n).fill(Math.round(air * 255)), THREE.UnsignedByteType) }, band, voxel: vox, env, medium: createMedium({ type: 'reef' }), turbid: 0, detail: 0, bubbles: { voidAt1: 0.1, radius: 1.5e-3 }, light: { cell: 0.8, cellY: 0.5 } });
    const scene = new THREE.Scene(); scene.add(water.mesh);
    const W = 32, H = 32, cam = new THREE.PerspectiveCamera(10, 1, 0.1, 50); cam.position.set(0, 8, 0); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
    const own = renderer.getDrawingBufferSize; renderer.getDrawingBufferSize = v => v.set(W, H);
    const rt = new THREE.RenderTarget(W, H, { type: THREE.FloatType, depthBuffer: true });
    try { await trapGpuErrors(gpu, 'the water', async () => { water.light(renderer); renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null); }); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H); return [0, 1, 2].map(ch => px[((H / 2) * W + W / 2) * 4 + ch]); }
    finally { renderer.getDrawingBufferSize = own; }
  };
  let was = 0;
  for (const air of [0, 0.02, 0.1, 0.4, 1]) { const c = await shot(air); assert.ok(c.every(v => v <= 1.001), `air ${air}: sends back ${c.map(v => v.toFixed(3))}`); assert.ok(c[1] >= was - 1e-3, `air ${air}: ${c[1].toFixed(3)} after ${was.toFixed(3)}`); was = c[1]; }
  assert.ok(was > 0.3, `thick white water is white: ${was.toFixed(3)}`);
});

// (the sky seen out through 2 m of water with exitSpread: without a light volume dimmed by the medium's own extinction; with it by
// absorption and all the scattering, since the scattered light is then the volume's to give. One switch: seenExtinction. Seen from
// below, a sky of radiance 1 overhead and none lower down, so nothing else is in the picture; a backdrop in the water, as the bed is,
// keeps the plain extinction)
test('exitSpread: with the light volume on, the sky seen out through the water keeps only what nothing scattered', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl');
  const { createSdfWater } = await import('../../src/nodes/sdfwater.js'), { createMedium } = await import('../../src/solvers/medium.js'), { trapGpuErrors } = await import('../../src/host/gpu.js');
  const { seaOpticsJS, fresnelJS, SEA_IOR } = await import('../../src/nodes/sea.js');
  const { renderer } = gpu, N = [40, 20, 40], vox = 0.2, band = 0.6, data = new Uint16Array(N[0] * N[1] * N[2]), medium = createMedium({ type: 'reef' }), O = seaOpticsJS(medium);
  for (let k = 0; k < N[2]; k++) for (let j = 0; j < N[1]; j++) for (let i = 0; i < N[0]; i++) data[(k * N[1] + j) * N[0] + i] = THREE.DataUtils.toHalfFloat(Math.max(-band, Math.min(band, Math.abs((j + 0.5) * vox - 2) - 1)));
  const sdf = new THREE.Data3DTexture(data, ...N); sdf.format = THREE.RedFormat; sdf.type = THREE.HalfFloatType; sdf.minFilter = sdf.magFilter = THREE.LinearFilter; sdf.unpackAlignment = 1; sdf.needsUpdate = true;
  const lit = TSL.uniform(1), env = { sunDir: TSL.uniform(new THREE.Vector3(0.6, 0.8, 0)), sunColor: TSL.uniform(new THREE.Color(0, 0, 0)), ambient: TSL.uniform(new THREE.Color(0, 0, 0)), sky: d => TSL.vec3(TSL.select(d.y.greaterThan(0.5), lit, TSL.float(0))), wind: { dir: TSL.uniform(new THREE.Vector2(1, 0)), speed: TSL.uniform(0.5) } };
  const shot = async ({ backdrop, ...more }) => {
    const water = createSdfWater({ box: { origin: [-4, -2, -4], size: [8, 4, 8] }, fields: { sdf }, band, voxel: vox, env, medium, turbid: 0, detail: 0, ...more });
    const scene = new THREE.Scene(), back = new THREE.Mesh(new THREE.PlaneGeometry(40, 40).rotateX(Math.PI / 2), new THREE.MeshBasicNodeMaterial({ color: 0xffffff })); back.position.y = 0.4; back.visible = !!backdrop; scene.add(back, water.mesh);
    const W = 32, H = 32, cam = new THREE.PerspectiveCamera(10, 1, 0.1, 50); cam.position.set(0, -8, 0); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
    const own = renderer.getDrawingBufferSize; renderer.getDrawingBufferSize = v => v.set(W, H);
    const rt = new THREE.RenderTarget(W, H, { type: THREE.FloatType, depthBuffer: true });
    try { await trapGpuErrors(gpu, 'the water', async () => { if (more.light) water.light(renderer); renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null); }); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H); return [0, 1, 2].map(ch => px[((H / 2) * W + W / 2) * 4 + ch]); }
    finally { renderer.getDrawingBufferSize = own; }
  };
  const T = (1 - fresnelJS(1, SEA_IOR)) ** 2, L = 2, light = { cell: 0.8, cellY: 0.5 };
  const off = await shot({ exitSpread: true }), on = await shot({ exitSpread: true, light }); lit.value = 0; const bedOn = await shot({ exitSpread: true, backdrop: true }), bedOff = await shot({ backdrop: true });
  [0, 1, 2].forEach(i => {
    const plain = T * Math.exp(-O.extinction[i] * L), bare = T * Math.exp(-(O.absorption[i] + O.scatter[i]) * L);
    assert.ok(Math.abs(off[i] / plain - 1) < 0.05, `band ${i}, no light volume: ${off[i].toFixed(4)}, ${plain.toFixed(4)}`);
    assert.ok(Math.abs(on[i] / bare - 1) < 0.05, `band ${i}, light volume on: ${on[i].toFixed(4)}, ${bare.toFixed(4)}`);
    assert.ok(Math.abs(bedOn[i] - bedOff[i]) < 1e-5 && bedOn[i] > 0.05, `band ${i}, a backdrop in the box: ${bedOn[i].toFixed(4)}, without ${bedOff[i].toFixed(4)}`);
  });
});

// (light in the water at a rippled surface: the share let out and its mean way, read from exitTable's few angles, against the whole sum
// over the slopes both ways, each facet counted by its area turned to the ray; and with no ripples, the flat surface's own)
test('exitTable: ripples let light out past the flat surface\'s edge, as the sum over all their slopes has it', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl');
  const { exitTable } = await import('../../src/nodes/sdfwater.js'), { SEA_IOR: n } = await import('../../src/nodes/sea.js');
  const { renderer } = gpu, angles = [0, 20, 35, 42, 46, 48, 50, 54, 60, 70], vs = [1e-7, 0.005, 0.0193], tables = vs.map(v => exitTable(v)), N = angles.length * vs.length;
  const T = c => { const q = 1 - n * n * (1 - c * c); if (q <= 0) return [0, 0]; const ct = Math.sqrt(q), rs = (n * c - ct) / (n * c + ct), rp = (n * ct - c) / (n * ct + c); return [1 - (rs * rs + rp * rp) / 2, ct]; };
  const want = (a, v) => { const d = [Math.sin(a), Math.cos(a)]; let W = 0, S = 0, x = 0, y = 0; const sd = Math.sqrt(v), K = 60;
    for (let i = -K; i <= K; i++) for (let j = -K; j <= K; j++) { const u = i / K * 4, w = j / K * 4, zx = u * sd, zz = w * sd, L = Math.hypot(1, zx, zz), c = (d[0] * zx + d[1]) / L; if (c <= 0) continue; const A = Math.exp(-(u * u + w * w) / 2) * c * L, [t, ct] = T(Math.min(c, 1)); W += A; S += A * t; if (t) { x += A * t * (n * d[0] + (ct - n * c) * zx / L); y += A * t * (n * d[1] + (ct - n * c) / L); } }
    return { T: S / W, up: y / Math.hypot(x, y) }; };
  const out = TSL.instancedArray(N, 'vec4'), A = TSL.uniformArray(vs.flatMap(v => angles.map(a => new THREE.Vector2(a * Math.PI / 180, v))));
  await renderer.computeAsync(TSL.Fn(() => { const q = A.element(TSL.instanceIndex), d = TSL.vec3(TSL.sin(q.x), TSL.cos(q.x), 0), k = TSL.instanceIndex.div(angles.length); tables.forEach((at, j) => TSL.If(k.equal(j), () => { const e = at(d, TSL.vec3(0, 1, 0)); out.element(TSL.instanceIndex).assign(TSL.vec4(e.T, e.dir)); })); })().compute(N));
  const got = new Float32Array(await renderer.getArrayBufferAsync(out.value));
  vs.forEach((v, k) => angles.forEach((a, i) => {
    const g = got.slice((k * angles.length + i) * 4, (k * angles.length + i) * 4 + 4), w = want(a * Math.PI / 180, v);
    assert.ok(Math.abs(g[0] - w.T) < 0.015, `slope variance ${v}, ${a} degrees: lets out ${g[0].toFixed(3)}, summed ${w.T.toFixed(3)}`);
    if (w.T > 0.05) assert.ok(Math.abs(Math.acos(Math.min(1, g[2])) - Math.acos(Math.min(1, w.up))) < 0.07, `slope variance ${v}, ${a} degrees: goes ${(Math.acos(Math.min(1, g[2])) * 57.3).toFixed(1)} off the normal, summed ${(Math.acos(w.up) * 57.3).toFixed(1)}`);
  }));
});

// (o.behind: what is seen out through a sheet's far side. The green at the middle of the frame, no light but the sky's of radiance 1 over the
// horizon and `ambient`'s; `water(x, y)`: the distance to the water in the plane of the look (the box's corner at 0, 0), `air(x, y)` its aeration)
async function behindSheet({ water, air = () => 0, at, from, ambient = 0, wind = 0.5, sky = 1, sun = 0, behind, more = {} }) {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl');
  const { createSdfWater } = await import('../../src/nodes/sdfwater.js'), { createMedium } = await import('../../src/solvers/medium.js'), { trapGpuErrors } = await import('../../src/host/gpu.js');
  const { renderer } = gpu, N = [40, 120, 20], vox = 0.2, band = 0.6, n = N[0] * N[1] * N[2], d = new Uint16Array(n), a = new Uint8Array(n), E = Math.PI * ambient;
  for (let k = 0; k < N[2]; k++) for (let j = 0; j < N[1]; j++) for (let i = 0; i < N[0]; i++) { const x = (i + 0.5) * vox, y = (j + 0.5) * vox, m = (k * N[1] + j) * N[0] + i; d[m] = THREE.DataUtils.toHalfFloat(Math.max(-band, Math.min(band, water(x, y)))); a[m] = Math.round(255 * air(x, y)); }
  const t3 = (data, type) => { const t = new THREE.Data3DTexture(data, ...N); t.format = THREE.RedFormat; t.type = type; t.minFilter = t.magFilter = THREE.LinearFilter; t.unpackAlignment = 1; t.needsUpdate = true; return t; };
  const env = { sunDir: TSL.uniform(new THREE.Vector3(0.6, 0.8, 0)), sunColor: TSL.uniform(new THREE.Color(sun, sun, sun)), ambient: TSL.uniform(new THREE.Color(E, E, E)), sky: q => TSL.vec3(TSL.select(q.y.greaterThan(0), TSL.float(sky), TSL.float(0))), wind: { dir: TSL.uniform(new THREE.Vector2(1, 0)), speed: TSL.uniform(wind) } };
  const w = createSdfWater({ box: { origin: [0, 0, -2], size: [8, 24, 4] }, fields: { sdf: t3(d, THREE.HalfFloatType), aeration: t3(a, THREE.UnsignedByteType) }, band, voxel: vox, env, medium: createMedium({ type: 'reef' }), turbid: 0, detail: 0, bubbles: { voidAt1: 0.1, radius: 1.5e-3 }, exitSpread: true, behind, ...more });
  if (more.light) w.light(renderer);
  const scene = new THREE.Scene(); scene.add(w.mesh);
  const W = 32, H = 32, cam = new THREE.PerspectiveCamera(4, 1, 0.1, 80); cam.position.set(...from, 0); cam.up.set(0, 0, 1); cam.lookAt(...at, 0); cam.updateMatrixWorld();
  const own = renderer.getDrawingBufferSize; renderer.getDrawingBufferSize = v => v.set(W, H);
  const rt = new THREE.RenderTarget(W, H, { type: THREE.FloatType, depthBuffer: true });
  try { await trapGpuErrors(gpu, 'the water', async () => { renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null); }); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H); return px[((H / 2) * W + W / 2) * 4 + 1]; }
  finally { renderer.getDrawingBufferSize = own; }
}
const slab = (y0, y1) => (x, y) => Math.abs(y - (y0 + y1) / 2) - (y1 - y0) / 2;
// (straight up through a sheet 0.6 m thick, another water 18 m over it: 24 steps end in the air between, and the sky was drawn there)
test('behind.follow: water far behind a sheet is seen through it, not the sky', { skip: gpuReason ?? false }, async () => {
  const sheet = slab(1, 1.6), roof = slab(20, 22), look = { at: [4, 10], from: [4, -8] }, two = (x, y) => Math.min(sheet(x, y), roof(x, y));
  const open = await behindSheet({ water: sheet, ...look, behind: { follow: true } }), short = await behindSheet({ water: two, ...look, behind: {} }), all = await behindSheet({ water: two, ...look, behind: { follow: true } });
  assert.ok(open > 0.7, `nothing behind the sheet: the sky, ${open.toFixed(3)}`);
  assert.ok(Math.abs(short / open - 1) < 0.01, `24 steps do not get to the water behind: ${short.toFixed(3)}`);
  assert.ok(all < 0.05 * open, `followed to its end the look meets the unlit water: ${all.toFixed(3)}`);
});
// (down onto a rippled sheet 75 degrees off its normal: part of the light is turned back at its underside and leaves upward, toward a wall of water)
test('behind.later: light turned back inside a sheet meets the water on its later way out', { skip: gpuReason ?? false }, async () => {
  const sheet = slab(2, 2.6), wall = (x, y) => Math.max(5 - x, 3 - y), s = Math.sin(75 * Math.PI / 180), c = Math.cos(75 * Math.PI / 180);
  const look = { at: [2, 2.6], from: [2 - 10 * s, 2.6 + 10 * c], wind: 10, water: (x, y) => Math.min(sheet(x, y), wall(x, y)) };
  const once = await behindSheet({ ...look, behind: { follow: true } }), later = await behindSheet({ ...look, behind: { follow: true, later: true } });
  assert.ok(once - later > 0.05, `the later way took the sky at once: ${once.toFixed(3)}, followed ${later.toFixed(3)}`);
});
// (the same look up, the water behind full of bubbles and lit by the sky alone: white, and never brighter than what lights it)
test('behind.foam: bubbly water behind a sheet is seen white', { skip: gpuReason ?? false }, async () => {
  const sheet = slab(1, 1.6), roof = slab(20, 22), look = { at: [4, 10], from: [4, -8], ambient: 1, water: (x, y) => Math.min(sheet(x, y), roof(x, y)), air: (x, y) => (y > 10 ? 1 : 0) };
  const clear = await behindSheet({ ...look, behind: { follow: true } }), white = await behindSheet({ ...look, behind: { follow: true, foam: true } });
  assert.ok(white > clear + 0.1 && white <= 1, `with its bubbles ${white.toFixed(3)}, as clear water ${clear.toFixed(3)}`);
});

// (the same look up at two metres of clear water with the sun through it and no sky: the sheet's own light and, dimmed by the sheet, what the
// eye sees of that water with no sheet before it. The sheet is lit past the water's edge, not through it)
test('behind.light: water with the sun through it is as bright behind a sheet as seen directly, dimmed by the sheet', { skip: gpuReason ?? false }, async () => {
  const sheet = slab(1, 1.6), roof = slab(20, 22), two = (x, y) => Math.min(sheet(x, y), roof(x, y)), look = { at: [4, 10], from: [4, -8] };
  for (const more of [{ light: { cell: 0.5, cellY: 0.4 } }, { sunEnters: true, bodyView: 'level' }]) {
    const lit = { ...look, sky: 0, sun: 1, more }, passes = await behindSheet({ ...look, more, water: sheet, behind: { follow: true } }), own = await behindSheet({ ...lit, water: sheet, behind: { follow: true } }), direct = await behindSheet({ ...lit, water: roof, behind: { follow: true } });
    const dark = await behindSheet({ ...lit, water: two, behind: { follow: true } }), light = await behindSheet({ ...lit, water: two, behind: { follow: true, light: true } }), want = own + passes * direct;
    if (process.env.SHOW) console.log(`${Object.keys(more)}: sheet passes ${passes}, own ${own}, seen directly ${direct}, want ${want}: with ${light}, without ${dark}`);
    assert.ok(Math.abs((light - own) / (want - own) - 1) < 0.15, `behind the sheet ${(light - own).toExponential(2)}, directly and dimmed ${(want - own).toExponential(2)}`);
    assert.ok(dark - own < 0.5 * (want - own), `without it ${(dark - own).toExponential(2)} (else this shows nothing)`);
  }
});

// (a node for the light: that much more than the deep level sea's, dimmed by the sheet before it as the sky's radiance of 1 is)
test('behind.light as a node: so much light is added to the water met, dimmed by the sheet, and none of it is no change', { skip: gpuReason ?? false }, async () => {
  const { float, vec3 } = await import('three/tsl'), sheet = slab(1, 1.6), roof = slab(20, 22), look = { at: [4, 10], from: [4, -8], sky: 0, sun: 1 }, two = (x, y) => Math.min(sheet(x, y), roof(x, y));
  const seen = light => behindSheet({ ...look, water: two, behind: { follow: true, light } }), dark = await seen(false), none = await seen(vec3(0)), some = await seen(vec3(0, 0.5, 0)), twice = await seen(vec3(0, 1, 0).mul(float(1)));
  const passes = await behindSheet({ ...look, sky: 1, sun: 0, water: sheet, behind: { follow: true } });
  if (process.env.SHOW) console.log({ dark, none, some, twice, passes });
  assert.equal(none, dark); assert.ok(Math.abs((twice - dark) / (2 * (some - dark)) - 1) < 1e-3, `twice as much: ${(twice - dark).toExponential(3)}, ${(some - dark).toExponential(3)}`);
  assert.ok(Math.abs((twice - dark) / passes - 1) < 0.05, `added light of 1 comes through as ${(twice - dark).toFixed(4)}, the sky's of 1 as ${passes.toFixed(4)}`);
});

// (thinNormal: a slanted sheet 0.4 m thick, 72.5 degrees up, its normals taken over 0.6 m each way: the sample on the inner side of a component
// lies past the sheet's other face, and the normal comes out nearer the diagonal; and the same face with 3 m of water behind it)
test('thinNormal: a sheet\'s normal is its own, and that of thick water stays as it was', { skip: gpuReason ?? false }, async () => {
  const a = 17.5 * Math.PI / 180, n = [-Math.cos(a), Math.sin(a)], face = (x, y) => (x - 3) * n[0] + (y - 12) * n[1], up = T => thinNormal => behindSheet({ water: (x, y) => Math.max(face(x, y), -T - face(x, y)), at: [3, 12], from: [3 + n[0] * 8, 12 + n[1] * 8], behind: { follow: true }, more: { normalStencil: 3, debug: 'normal', thinNormal } });
  const angle = g => Math.asin(g * 2 - 1) * 180 / Math.PI, sheet = up(0.4), thick = up(3), [plain, own, t0, t1] = [await sheet(false), await sheet(true), await thick(false), await thick(true)].map(angle);
  if (process.env.SHOW) console.log(`the face stands 17.5 degrees up; sheet: without ${plain}, with ${own}; thick water: ${t0}, ${t1}`);
  assert.ok(Math.abs(own - 17.5) < 3, `with it ${own.toFixed(1)} degrees`); assert.ok(Math.abs(plain - 17.5) > 8, `without it ${plain.toFixed(1)} (else this shows nothing)`);
  assert.equal(t1, t0); assert.ok(Math.abs(t0 - 17.5) < 3, `thick water ${t0.toFixed(1)}`);
});

// (behind.blur, on the processor: a sheet 0.7 m thick, slanted, both faces with bumps 1 cm high and 1.1 m long as a particle run leaves them, stored
// on a grid of 0.3 m and clamped at 0.6 m; its far face's normal by both rules against the slanted plane's)
test('behind.blur: in a thin bumpy sheet the smoothed normal lies nearer the sheet\'s than the plain difference', async () => {
  const { fieldNormalJS } = await import('../../src/nodes/sdfwater.js'), vox = 0.3, band = 0.6, n = [0.6, 0.8, 0], t = [0.8, -0.6, 0];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], bump = p => 0.01 * (Math.sin(5.7 * dot(p, t) + 1) + Math.sin(5.7 * p[2] + 2));
  const stored = (i, j, k) => { const p = [i, j, k].map(x => x * vox); return Math.max(-band, Math.min(band, Math.round(127 / band * (Math.abs(dot(p, n) - bump(p)) - 0.35)) * band / 127)); };
  const at = p => { const f = p.map(x => x / vox), c = f.map(Math.floor); let s = 0; for (let m = 0; m < 8; m++) { const o = [m & 1, m >> 1 & 1, m >> 2]; s += stored(...c.map((x, i) => x + o[i])) * o.reduce((w, b, i) => w * (b ? f[i] - c[i] : 1 - f[i] + c[i]), 1); } return s; };
  const off = { plain: [], blurred: [] };
  for (let a = 0; a < 20; a++) for (let b = 0; b < 20; b++) {
    const u = a * 0.13, v = b * 0.13, p = h => n.map((x, i) => x * h + t[i] * u + (i === 2 ? v : 0)); let lo = 0, hi = 0.6; for (let i = 0; i < 20; i++) { const m = (lo + hi) / 2; if (at(p(m)) > 0) hi = m; else lo = m; }
    for (const [k, reach] of [['plain', 0], ['blurred', 0.945]]) off[k].push(Math.acos(Math.min(1, dot(fieldNormalJS(at, p(hi), { stencil: 0.6, reach, band }), n))) * 180 / Math.PI);
  }
  const mid = x => x.sort((a, b) => a - b)[x.length >> 1], [plain, blurred] = [mid(off.plain), mid(off.blurred)];
  assert.ok(blurred < 0.7 * plain, `median angle off the sheet: smoothed ${blurred.toFixed(2)}, plain ${plain.toFixed(2)} degrees`);
});
// (and it leaves a flat sheet as it is)
test('behind.blur: a flat sheet shows the same with it', { skip: gpuReason ?? false }, async () => {
  const look = { water: slab(1, 1.6), at: [4, 10], from: [4, -8] }, plain = await behindSheet({ ...look, behind: { follow: true } }), blurred = await behindSheet({ ...look, behind: { follow: true, blur: true } });
  assert.ok(Math.abs(blurred / plain - 1) < 0.01, `${blurred.toFixed(4)}, without ${plain.toFixed(4)}`);
});

// (light that leaves a rippled sheet about the horizon: the share that goes down, by the table's few moments, against many rays, each through a
// facet drawn by the slopes' normal distribution and counted by its area turned to the ray and what it lets through; the sheet at any slant)
test('belowLevel: the share of the light leaving a rippled sheet that goes below the horizon is that of many rays, within 2 points', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl');
  const { exitTable, belowLevel } = await import('../../src/nodes/sdfwater.js'), { SEA_IOR: n } = await import('../../src/nodes/sea.js'), { renderer } = gpu;
  let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, g = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd()), unit = v => { const l = Math.hypot(...v); return v.map(x => x / l); };
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  for (const v of [0.012, 0.0193]) {
    const cases = [], sd = Math.sqrt(v);
    while (cases.length < 60) {
      const N = unit([g(), g(), g()]), d = unit([g(), g(), g()]), c = dot(d, N); if (c < 0.55 || c > 0.999) continue;
      const si = Math.sqrt(1 - c * c), t = unit(d.map((x, i) => x - c * N[i])), b = cross(N, t); let all = 0, low = 0, tried = 0;
      for (let r = 0; r < 30000; r++) {
        const zx = g() * sd, zz = g() * sd, L = Math.hypot(1, zx, zz), pr = c + si * zx; if (pr <= 0) continue; tried += pr;
        const ci = Math.min(pr / L, 1), q = 1 - n * n * (1 - ci * ci); if (q <= 0) continue;
        const ct = Math.sqrt(q), rs = (n * ci - ct) / (n * ci + ct), rp = (n * ct - ci) / (n * ct + ci), m = (ct - n * ci) / L, w = pr * (1 - (rs * rs + rp * rp) / 2);
        all += w; if ((n * c + m) * N[1] + (n * si + m * zx) * t[1] + m * zz * b[1] < 0) low += w;
      }
      if (all / tried > 0.02 && low / all > 0.01 && low / all < 0.99) cases.push({ N, d, share: low / all });
    }
    const M = cases.length, A = TSL.uniformArray(cases.map(x => new THREE.Vector4(...x.d, 0)), 'vec4'), B = TSL.uniformArray(cases.map(x => new THREE.Vector4(...x.N, 0)), 'vec4'), out = TSL.instancedArray(M, 'float'), at = exitTable(v, n, true);
    await renderer.computeAsync(TSL.Fn(() => { out.element(TSL.instanceIndex).assign(belowLevel(at(A.element(TSL.instanceIndex).xyz, B.element(TSL.instanceIndex).xyz).level).below); })().compute(M));
    const got = new Float32Array(await renderer.getArrayBufferAsync(out.value));
    cases.forEach((x, i) => assert.ok(Math.abs(got[i] - x.share) < 0.02, `slope variance ${v}, case ${i}: ${(100 * got[i]).toFixed(1)} % goes below, many rays ${(100 * x.share).toFixed(1)} %`));
  }
});

// A flat pool: a node's or a mesh's light at the middle of the frame, seen `off` degrees from straight down, looking toward the bearing
// `turn` degrees round from the sun's (+x)
async function poolLight({ off = 0, turn = 0, node = null, mesh = null }) {
  const THREE = await import('three/webgpu'), { renderer } = gpu, { trapGpuErrors } = await import('../../src/host/gpu.js');
  const W = 16, H = 16, t = off * Math.PI / 180, a = turn * Math.PI / 180, cam = new THREE.PerspectiveCamera(2, 1, 0.1, 80), scene = new THREE.Scene();
  cam.position.set(-20 * Math.sin(t) * Math.cos(a), 20 * Math.cos(t), -20 * Math.sin(t) * Math.sin(a)); cam.up.set(0, 0, 1); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
  if (mesh) scene.add(mesh); else { const m = new THREE.MeshBasicNodeMaterial(); m.colorNode = node; scene.add(new THREE.Mesh(new THREE.PlaneGeometry(200, 200).rotateX(-Math.PI / 2), m)); }
  const rt = new THREE.RenderTarget(W, H, { type: THREE.FloatType, depthBuffer: true }), own = renderer.getDrawingBufferSize; renderer.getDrawingBufferSize = v => v.set(W, H); let px;
  try { await trapGpuErrors(gpu, 'the pool', async () => { renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null); px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H); }); }
  finally { renderer.getDrawingBufferSize = own; rt.dispose(); }
  return [0, 1, 2].map(ch => px[((H / 2) * W + W / 2) * 4 + ch]);
}
// (a box 40 x 8 x 40 m, its water level at y = 0, in cells of 0.4 m)
async function poolBox({ env, medium, ...o }) {
  const THREE = await import('three/webgpu'), { createSdfWater } = await import('../../src/nodes/sdfwater.js');
  const N = [100, 20, 100], vox = 0.4, band = 1.6, data = new Uint16Array(N[0] * N[1] * N[2]);
  for (let k = 0; k < N[2]; k++) for (let j = 0; j < N[1]; j++) for (let i = 0; i < N[0]; i++) data[(k * N[1] + j) * N[0] + i] = THREE.DataUtils.toHalfFloat(Math.max(-band, Math.min(band, (j + 0.5) * vox - 6)));
  const sdf = new THREE.Data3DTexture(data, ...N); sdf.format = THREE.RedFormat; sdf.type = THREE.HalfFloatType; sdf.minFilter = sdf.magFilter = THREE.LinearFilter; sdf.needsUpdate = true;
  return createSdfWater({ box: { origin: [-20, -6, -20], size: [40, 8, 40] }, fields: { sdf }, band, voxel: vox, env, medium, detail: 0, normalStencil: 1, ...o }).mesh;
}

// What stands on the bed is seen through all the water over it: the march stops short of the bed or steps past it, and the way that counts is to the bed itself
test('the bed of a pool is seen through the whole way to it', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl'), { createMedium } = await import('../../src/solvers/medium.js');
  const { seaOpticsJS, fresnelJS } = await import('../../src/nodes/sea.js'), medium = createMedium({ type: 'reef' }), ext = seaOpticsJS(medium).extinction, n = 1.34;
  const env = { sunDir: TSL.uniform(new THREE.Vector3(0, 1, 0)), sunColor: TSL.uniform(new THREE.Color(0, 0, 0)), ambient: TSL.uniform(new THREE.Color(0, 0, 0)), sky: () => TSL.vec3(0), wind: { dir: TSL.vec2(1, 0) } };
  for (const depth of [0.5, 1, 3, 4]) for (const off of [0, 60]) {
    const c = Math.cos(off * Math.PI / 180), way = depth / Math.sqrt(1 - (1 - c * c) / (n * n));
    const got = await poolLight({ off, mesh: await poolBox({ env, medium, turbid: 0, bedHeight: () => TSL.float(-depth), solidColor: () => TSL.vec3(0.5) }) });
    for (const ch of [0, 1, 2]) { const want = 0.5 * (1 - fresnelJS(c)) * Math.exp(-ext[ch] * way); assert.ok(Math.abs(got[ch] / want - 1) < 0.03, `${depth} m deep, ${off} degrees off, channel ${ch}: ${got[ch].toFixed(4)}, by its water ${want.toFixed(4)}`); }
  }
});

// The floor of a pool under an even sky (radiance 1 all round), counted path by path in clear water of n 1.34 (Fresnel's law both ways, the
// floor's light turned back down by the surface included): what leaves it, before the surface's loss for the look. A white floor gives
// back all it gets with or without the spread of light leaving water, so the darker ones are the test
test('a pool\'s floor is seen as dark as counted, through the sea\'s shader and through the field\'s', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl'), { createMedium } = await import('../../src/solvers/medium.js');
  const { waterLight, seaOpticsJS, fresnelJS } = await import('../../src/nodes/sea.js'), medium = createMedium({ type: 'reef' }), ext = seaOpticsJS(medium).extinction, n = 1.34, depth = 1;
  const env = { sunDir: TSL.uniform(new THREE.Vector3(0, 1, 0)), sunColor: TSL.uniform(new THREE.Color(0, 0, 0)), ambient: TSL.uniform(new THREE.Color(0, 0, 0)), sky: () => TSL.vec3(0), wind: { dir: TSL.vec2(1, 0) } };
  for (const [albedo, counted] of [[0.05, 0.0266], [0.3, 0.1820], [0.6, 0.4381], [1, 1]]) {
    // (the light on the floor in the water: 0.932 of the sky's let in, and the floor's own turned back down)
    const floor = albedo * 0.932 / (1 - 0.481 * albedo);
    for (const off of [0, 60]) {
      const c = Math.cos(off * Math.PI / 180), way = depth / Math.sqrt(1 - (1 - c * c) / (n * n)), T = 1 - fresnelJS(c);
      const field = await poolLight({ off, mesh: await poolBox({ env, medium, turbid: 0, leaveDrop: true, bedHeight: () => TSL.float(-depth), solidColor: () => TSL.vec3(floor) }) });
      const view = TSL.normalize(TSL.cameraPosition.sub(TSL.positionWorld));
      const sea = await poolLight({ off, node: waterLight({ normal: TSL.vec3(0, 1, 0), view, sunDir: env.sunDir, sunColor: env.sunColor, sky: env.sky, medium, ambient: env.ambient, thickness: TSL.float(way), behind: TSL.vec3(floor), behindIn: TSL.float(1) }).through });
      for (const [who, got] of [['the field\'s', field], ['the sea\'s', sea]]) [1, 2].forEach(ch => { const want = counted * T * Math.exp(-ext[ch] * way); assert.ok(Math.abs(got[ch] / want - 1) < 0.06, `floor ${albedo}, ${off} degrees, ${who} channel ${ch}: ${got[ch].toFixed(4)}, counted ${want.toFixed(4)}`); });
    }
  }
});

// The sun's light scattered in a deep flat pool, counted path by path (n 1.34, absorption 0.2982 0.0525 0.0284 and scattering 0.4411 0.4660
// 0.5037 a metre, the phase function sea.js's PHASE; sun 1 across its beam): all of it that leaves, green and blue. The page's: its scattered
// light and the body's (Rrs). Its orders are fitted to light going forward, so half to 1.3 times the count is asked for here; without
// what the surface lets in, the area and the spread the field's was 3 to 4.7 times it
test('a low sun over a deep pool: the light scattered back is near the count, in both shaders', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl'), { createMedium } = await import('../../src/solvers/medium.js');
  const { waterLight, rrsJS, fresnelJS } = await import('../../src/nodes/sea.js'), medium = createMedium({ type: 'reef' }), a = [0.2982, 0.0525, 0.0284], b = [0.4411, 0.4660, 0.5037];
  for (const [el, rows] of [[7.485, [[30, 90, 0.000752, 0.001587], [30, 180, 0.000604, 0.001309], [60, 90, 0.000867, 0.001781], [60, 180, 0.000630, 0.001377]]], [40, [[30, 90, 0.005648, 0.012463], [30, 180, 0.004855, 0.010800], [60, 90, 0.006708, 0.014004], [60, 180, 0.004975, 0.011467]]]]) {
    const s = Math.sin(el * Math.PI / 180), env = { sunDir: TSL.uniform(new THREE.Vector3(Math.cos(el * Math.PI / 180), s, 0)), sunColor: TSL.uniform(new THREE.Color(1, 1, 1)), ambient: TSL.uniform(new THREE.Color(0, 0, 0)), sky: () => TSL.vec3(0), wind: { dir: TSL.vec2(1, 0), speed: { value: 0 } } };
    for (const [off, turn, g, u] of rows) {
      const T = 1 - fresnelJS(Math.cos(off * Math.PI / 180)), body = [1, 2].map(k => rrsJS(a[k], b[k] * 0.0183) * s * (1 - fresnelJS(s)) * T / (1 - fresnelJS(1)));
      const field = await poolLight({ off, turn, mesh: await poolBox({ env, medium, turbid: 0.3, sunEnters: true, debug: 'scattered' }) });
      const sea = await poolLight({ off, turn, node: waterLight({ normal: TSL.vec3(0, 1, 0), view: TSL.normalize(TSL.cameraPosition.sub(TSL.positionWorld)), sunDir: env.sunDir, sunColor: env.sunColor, sky: env.sky, medium, ambient: env.ambient, turbid: TSL.float(0.3), sunEnters: true }).scattered });
      for (const [who, got] of [['the field\'s', field], ['the sea\'s', sea]]) [g, u].forEach((want, i) => { const r = (got[i + 1] + body[i]) / want; assert.ok(r > 0.5 && r < 1.3, `sun ${el}, look ${off} degrees off, ${turn} round, ${who} ${i ? 'blue' : 'green'}: ${r.toFixed(2)} of the count`); });
    }
  }
});

// a bright bar before a camera that looks down over a pool: standing in the water it is seen through it; held in the air just before
// the water it is only itself, no copy of it in the water beside it
test('a thing in the water is seen through it; one in the air before it is not drawn into it', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl');
  const { createSdfWater } = await import('../../src/nodes/sdfwater.js');
  const { createMedium } = await import('../../src/solvers/medium.js');
  const { trapGpuErrors } = await import('../../src/host/gpu.js');
  const { renderer } = gpu, N = [40, 20, 40], vox = 0.1, band = 0.4, data = new Uint16Array(N[0] * N[1] * N[2]);
  for (let k = 0; k < N[2]; k++) for (let j = 0; j < N[1]; j++) for (let i = 0; i < N[0]; i++) data[(k * N[1] + j) * N[0] + i] = THREE.DataUtils.toHalfFloat(Math.max(-band, Math.min(band, (j + 0.5) * vox - 1)));
  const sdf = new THREE.Data3DTexture(data, ...N); sdf.format = THREE.RedFormat; sdf.type = THREE.HalfFloatType; sdf.minFilter = sdf.magFilter = THREE.LinearFilter; sdf.needsUpdate = true;
  const env = { sunDir: TSL.uniform(new THREE.Vector3(0, 1, 0)), sunColor: TSL.uniform(new THREE.Color(0, 0, 0)), ambient: TSL.uniform(new THREE.Color(0, 0, 0)), sky: () => TSL.vec3(0), wind: { dir: TSL.uniform(new THREE.Vector2(1, 0)), speed: TSL.uniform(0.5) } };
  const water = createSdfWater({ box: { origin: [-2, -1, -2], size: [4, 2, 4] }, fields: { sdf }, band, voxel: vox, env, medium: createMedium({ type: 'reef' }), turbid: 0, detail: 0, normalStencil: 1 });
  const bar = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.05), new THREE.MeshBasicNodeMaterial({ color: 0xffffff })), scene = new THREE.Scene(); scene.add(bar, water.mesh);
  const W = 128, H = 128, cam = new THREE.PerspectiveCamera(40, 1, 0.1, 50); cam.position.set(0, 2.2, 5); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
  const own = renderer.getDrawingBufferSize; renderer.getDrawingBufferSize = v => v.set(W, H); const rt = new THREE.RenderTarget(W, H, { type: THREE.FloatType, depthBuffer: true });
  const shoot = async (y, wet) => { bar.position.set(0, y, 0.6); water.mesh.visible = wet; await trapGpuErrors(gpu, 'the bar', async () => { renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null); }); return renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H); };
  let air, dry, sunk; try { air = await shoot(0.3, true); dry = await shoot(0.3, false); sunk = await shoot(-0.35, true); } finally { renderer.getDrawingBufferSize = own; }
  const bright = px => { let n = 0; for (let i = 0; i < W * H; i++) if (px[i * 4 + 1] > 0.05) n++; return n; };
  assert.ok(bright(dry) > 50, `the bar itself: ${bright(dry)} pixels`); assert.ok(bright(sunk) > 50, `under the water: ${bright(sunk)} pixels`);
  assert.ok(Math.abs(bright(air) - bright(dry)) <= 4, `before the water: ${bright(air)} pixels bright, the bar alone ${bright(dry)}`);
});

// o.scene (the water drawn after the scene, over a picture of it): a dark thing under the surface, before a clear colour a hundred times as bright. The picture is
// read between its texels, the depth at one: along the thing's edge the bright behind it came through as dots
test('a dark thing in the water takes no light from what is behind it in the picture of the scene', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl');
  const { createSdfWater } = await import('../../src/nodes/sdfwater.js');
  const { createMedium } = await import('../../src/solvers/medium.js');
  const { trapGpuErrors } = await import('../../src/host/gpu.js');
  const { renderer } = gpu, N = [40, 20, 40], vox = 0.1, band = 0.4, data = new Uint16Array(N[0] * N[1] * N[2]);
  for (let k = 0; k < N[2]; k++) for (let j = 0; j < N[1]; j++) for (let i = 0; i < N[0]; i++) data[(k * N[1] + j) * N[0] + i] = THREE.DataUtils.toHalfFloat(Math.max(-band, Math.min(band, (j + 0.5) * vox - 1)));
  const sdf = new THREE.Data3DTexture(data, ...N); sdf.format = THREE.RedFormat; sdf.type = THREE.HalfFloatType; sdf.minFilter = sdf.magFilter = THREE.LinearFilter; sdf.needsUpdate = true;
  const env = { sunDir: TSL.uniform(new THREE.Vector3(0, 1, 0)), sunColor: TSL.uniform(new THREE.Color(0, 0, 0)), ambient: TSL.uniform(new THREE.Color(0, 0, 0)), sky: () => TSL.vec3(0), wind: { dir: TSL.uniform(new THREE.Vector2(1, 0)), speed: TSL.uniform(0.5) } };
  const W = 128, H = 128, near = 0.1, far = 50, DARK = 0.2, BRIGHT = 20, pic = new THREE.RenderTarget(W * 2, H * 2, { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthTexture: new THREE.DepthTexture(W * 2, H * 2, THREE.FloatType) });
  const color = TSL.texture(pic.texture), depth = TSL.texture(pic.depthTexture), texel = uv => uv.mul(TSL.vec2(W * 2, H * 2)).floor().add(0.5).div(TSL.vec2(W * 2, H * 2));
  // (a few thin sticks, slanting across the texels)
  const things = new THREE.Scene(); for (let i = 0; i < 5; i++) { const m = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.03, 0.03), new THREE.MeshBasicNodeMaterial({ color: new THREE.Color(DARK, DARK, DARK) })); m.position.set(0, -0.3, 0.2 * i); m.rotation.y = 0.2 + 0.1 * i; things.add(m); }
  const cam = new THREE.PerspectiveCamera(40, 1, near, far); cam.position.set(0, 2.2, 5); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
  const own = renderer.getDrawingBufferSize, rt = new THREE.RenderTarget(W, H, { type: THREE.FloatType, depthBuffer: true });
  const look = async at => {
    const water = createSdfWater({ box: { origin: [-2, -1, -2], size: [4, 2, 4] }, fields: { sdf }, band, voxel: vox, env, medium: createMedium({ type: 'reef' }), turbid: 0, detail: 0, normalStencil: 1,
      scene: { color: uv => color.sample(uv).rgb, viewZ: uv => TSL.perspectiveDepthToViewZ(depth.sample(uv).r, TSL.float(near), TSL.float(far)), ...(at ? { texel: at } : {}) } }), over = new THREE.Scene(); over.add(water.mesh);
    renderer.getDrawingBufferSize = v => v.set(W, H);
    try { await trapGpuErrors(gpu, 'the sticks', async () => { renderer.setRenderTarget(pic); renderer.setClearColor(new THREE.Color(BRIGHT, BRIGHT, BRIGHT), 1); renderer.clear(); renderer.render(things, cam); renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0); renderer.clear(); renderer.render(over, cam); renderer.setRenderTarget(null); }); return await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H); }
    finally { renderer.getDrawingBufferSize = own; }
  };
  const px = await look(texel), between = await look(null); let seen = 0, most = 0, worst = 0;
  for (let i = 0; i < W * H; i++) { if (px[i * 4 + 1] > DARK / 4) seen++; most = Math.max(most, px[i * 4 + 1]); worst = Math.max(worst, between[i * 4 + 1]); }
  if (process.env.SAY) console.log(`same: seen in ${seen}, brightest ${most.toFixed(3)}, read between the texels ${worst.toFixed(3)}`);
  assert.ok(seen > 40, `the sticks are seen in ${seen} pixels`); assert.ok(most <= DARK, `no pixel is brighter than they are: ${most.toFixed(2)}`);
  assert.ok(worst > 2 * DARK, `read between the texels the bright behind them came in: ${worst.toFixed(2)}`);
});

// o.below: the water for a camera in it, a mesh of its own: a level surface seen from below shows the sky inside Snell's window (asin(1 / n) = 48.3
// degrees about straight up) and the water's own mirrored light outside it; foam covers both; toward the bed nothing is drawn
// where the scene has its ground there (a pocket of air that comes down near the bed has none so close behind it, and is drawn)
test('below: Snell\'s window from a camera in the water, foam over it, nothing drawn toward the bed', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl');
  const { createSdfWater } = await import('../../src/nodes/sdfwater.js'), { createMedium } = await import('../../src/solvers/medium.js'), { SEA_IOR, fresnelJS } = await import('../../src/nodes/sea.js'), { trapGpuErrors } = await import('../../src/host/gpu.js');
  const { renderer } = gpu, N = [80, 40, 80], vox = 0.1, band = 0.4, data = new Uint16Array(N[0] * N[1] * N[2]);
  // (8 m x 4 m x 8 m; water from its bed at 0.5 m up to 3 m)
  for (let k = 0; k < N[2]; k++) for (let j = 0; j < N[1]; j++) for (let i = 0; i < N[0]; i++) { const y = (j + 0.5) * vox; data[(k * N[1] + j) * N[0] + i] = THREE.DataUtils.toHalfFloat(Math.max(-band, Math.min(band, Math.max(y - 3, 0.5 - y)))); }
  const sdf = new THREE.Data3DTexture(data, ...N); sdf.format = THREE.RedFormat; sdf.type = THREE.HalfFloatType; sdf.minFilter = sdf.magFilter = THREE.LinearFilter; sdf.needsUpdate = true;
  const env = { sunDir: TSL.uniform(new THREE.Vector3(0, 1, 0)), sunColor: TSL.uniform(new THREE.Color(0, 0, 0)), ambient: TSL.uniform(new THREE.Color(0, 0, 0)), sky: () => TSL.vec3(1), wind: { dir: TSL.uniform(new THREE.Vector2(1, 0)), speed: TSL.uniform(0) } };
  const at = async (deg, foam = null, ground = null) => {
    const w = createSdfWater({ box: { origin: [-4, 0, -4], size: [8, 4, 8] }, fields: { sdf }, band, voxel: vox, env, medium: createMedium({ type: 'reef' }), detail: 0, normalStencil: 1, bedHeight: () => TSL.float(0.5), below: {}, ...(foam ? { foam } : {}), ...(ground ? { scene: { viewZ: () => TSL.float(-ground) } } : {}) });
    const scene = new THREE.Scene(), W = 16, cam = new THREE.PerspectiveCamera(1, 1, 0.05, 50), a = deg * Math.PI / 180; scene.add(w.below); cam.position.set(0, 1.5, 0); cam.up.set(0, 0, 1); cam.lookAt(Math.sin(a), 1.5 + Math.cos(a), 0); cam.updateMatrixWorld();
    const own = renderer.getDrawingBufferSize; renderer.getDrawingBufferSize = v => v.set(W, W); const rt = new THREE.RenderTarget(W, W, { type: THREE.FloatType, depthBuffer: true });
    try { await trapGpuErrors(gpu, 'the water from below', async () => { renderer.setRenderTarget(rt); renderer.setClearColor(0x0000ff, 1); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null); }); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, W), i = (W / 2 * W + W / 2) * 4; return [px[i], px[i + 1], px[i + 2]]; } finally { renderer.getDrawingBufferSize = own; }
  };
  const near = (got, want, what) => assert.ok(Math.abs(got - want) < 0.02, `${what}: ${got}, wanted ${want}`), edge = Math.asin(1 / SEA_IOR) * 180 / Math.PI;
  near((await at(0))[0], 1 - fresnelJS(1), 'straight up'); assert.ok((await at(edge - 1.5))[0] > 0.6, 'just inside the window the sky'); near((await at(edge + 1.5))[0], 0, 'just outside it no sky');
  near((await at(0, () => ({ cover: TSL.float(1), color: TSL.vec3(0) })))[0], 0, 'under foam no sky'); assert.deepEqual((await at(180, null, 1)).map(Math.round), [0, 0, 1], 'toward the bed nothing: the scene\'s own ground stands there, 1 m down');
  near((await at(180, null, 40))[0], 1 - fresnelJS(1), 'near the bed with no ground of the scene\'s there: a pocket of air, drawn');
});

// o.sparkle: the glints of the sun's glitter, counted over a pixel's own area on the surface. A pool in light wind and no sky, looked at from 20 m with the
// sun's mirrored image in the look, deg off straight down; density by the count wanted, lam to a pixel -> what each pixel holds over the darkest
async function glints({ deg, lam, W, wind = 5, time = 3.21 }) {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl'), { createMedium } = await import('../../src/solvers/medium.js'), { coxMunk } = await import('../../src/nodes/sea.js'), { trapGpuErrors } = await import('../../src/host/gpu.js');
  const { renderer } = gpu, a = deg * Math.PI / 180, cos = Math.cos(a), FAR = 20, FOV = 2, wide = FAR * 2 * Math.tan(FOV / 2 * Math.PI / 180) / W, m = coxMunk(wind);
  // (a pixel wide across the look and wide / cos along it; the slope density at level water, for both slopes' variances)
  const density = lam / (wide * wide / cos * (1 / (2 * Math.PI * Math.sqrt(m.up * m.cross))) * Math.PI * 0.0047 ** 2);
  const env = { sunDir: TSL.uniform(new THREE.Vector3(Math.sin(a), Math.cos(a), 0)), sunColor: TSL.uniform(new THREE.Color(1, 1, 1)), ambient: TSL.uniform(new THREE.Color(0, 0, 0)), sky: () => TSL.vec3(0), wind: { dir: TSL.vec2(1, 0), speed: TSL.uniform(wind) } };
  const mesh = await poolBox({ env, medium: createMedium({ type: 'reef' }), turbid: 0, bedHeight: () => TSL.float(-5.5), solidColor: () => TSL.vec3(0), sparkle: { time: TSL.float(time), density } });
  const cam = new THREE.PerspectiveCamera(FOV, 1, 0.1, 80), scene = new THREE.Scene(); scene.add(mesh);
  cam.position.set(-FAR * Math.sin(a), FAR * cos, 0); cam.up.set(0, 0, 1); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
  const rt = new THREE.RenderTarget(W, W, { type: THREE.FloatType, depthBuffer: true }), own = renderer.getDrawingBufferSize; renderer.getDrawingBufferSize = v => v.set(W, W); let px;
  try { await trapGpuErrors(gpu, 'the glints', async () => { renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null); px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, W); }); }
  finally { renderer.getDrawingBufferSize = own; rt.dispose(); }
  const v = Float64Array.from({ length: W * W }, (_, i) => px[i * 4 + 1]), dark = v.reduce((x, y) => Math.min(x, y), Infinity); return { v: v.map(x => x - dark), dark, cos };
}
test('sparkle: at 9 degrees to the water a pixel counts the glints of its own area on it, once', { skip: gpuReason ?? false }, async () => {
  // (a pixel reads its count from two grids, each a Poisson count about lam: one of them, or both, hold a glint)
  const lam = 0.3, { v } = await glints({ deg: 81.4, lam, W: 256 }), mean = v.reduce((a, b) => a + b, 0) / v.length, lit = v.filter(x => x > 0.05 * mean).length / v.length;
  if (process.env.SAY) console.log(`lit ${lit.toFixed(3)}, mean ${mean.toFixed(3)}`);
  assert.ok(lit > 1 - Math.exp(-lam) - 0.05 && lit < 1 - Math.exp(-2 * lam) + 0.05, `${(lit * 100).toFixed(1)} % of the pixels hold a glint, ${((1 - Math.exp(-lam)) * 100).toFixed(0)} to ${((1 - Math.exp(-2 * lam)) * 100).toFixed(0)} wanted`);
});
// (nearly no wind: the slopes lie close about level, and a pixel in 2,000 holds a glint)
test('sparkle: where hardly a glint is expected the one that comes is no brighter than the sun\'s own image mirrored there', { skip: gpuReason ?? false }, async () => {
  const { fresnelJS } = await import('../../src/nodes/sea.js'), { v, dark, cos } = await glints({ deg: 0, lam: 5e-4, W: 512, wind: 0.3 }), most = v.reduce((a, b) => Math.max(a, b), 0) + dark, image = fresnelJS(cos) / 6.8e-5;
  if (process.env.SAY) console.log(`brightest ${most.toFixed(1)}, the sun's image ${image.toFixed(1)}`);
  assert.ok(most > 0.2 * image, `a glint is seen: ${most}`); assert.ok(most < 1.02 * image + dark, `the brightest ${most.toFixed(0)}, the sun's image there ${image.toFixed(0)}`);
});

// o.foam's before(age), as the header has it: with below.carry too, where the ripples' own two places have their ways worked out once (before(age, j))
test('below, its ripples carried: the foam asks where its water was by the age alone, as over the water', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl'), { createSdfWater } = await import('../../src/nodes/sdfwater.js'), { createMedium } = await import('../../src/solvers/medium.js'), { trapGpuErrors } = await import('../../src/host/gpu.js');
  const { renderer } = gpu, N = [40, 40, 40], vox = 0.1, band = 0.4, tex = (channels, of) => { const data = new Uint16Array(N[0] * N[1] * N[2] * channels); for (let k = 0; k < N[2]; k++) for (let j = 0; j < N[1]; j++) for (let i = 0; i < N[0]; i++) of((j + 0.5) * vox).forEach((v, c) => { data[((k * N[1] + j) * N[0] + i) * channels + c] = THREE.DataUtils.toHalfFloat(v); }); const t = new THREE.Data3DTexture(data, ...N); t.format = channels === 1 ? THREE.RedFormat : THREE.RGBAFormat; t.type = THREE.HalfFloatType; t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; return t; };
  // (water to 3 m running at 0.4 m/s along x: 1.5 s ago what is at x = 0 was at -0.6)
  const sdf = tex(1, y => [Math.max(-band, Math.min(band, y - 3))]), velocity = tex(4, () => [0.4, 0, 0, 0]);
  const env = { sunDir: TSL.uniform(new THREE.Vector3(0, 1, 0)), sunColor: TSL.uniform(new THREE.Color(0, 0, 0)), ambient: TSL.uniform(new THREE.Color(0, 0, 0)), sky: () => TSL.vec3(1), wind: { dir: TSL.uniform(new THREE.Vector2(1, 0)), speed: TSL.uniform(5) } };
  const asked = [];
  const look = async edge => {
    const w = createSdfWater({ box: { origin: [-2, 0, -2], size: [4, 4, 4] }, fields: { sdf, velocity }, band, voxel: vox, env, medium: createMedium({ type: 'reef' }), detail: 0, normalStencil: 1, below: { carry: { time: TSL.float(0.7), cycle: 2 } }, foam: ({ before }) => { const q = before(1.5); asked.push(q); return { cover: TSL.step(edge, q.x), color: TSL.vec3(0) }; } });
    const scene = new THREE.Scene(), W = 16, cam = new THREE.PerspectiveCamera(1, 1, 0.05, 50); scene.add(w.below); cam.position.set(0, 1.5, 0); cam.up.set(0, 0, 1); cam.lookAt(0, 3, 0); cam.updateMatrixWorld();
    const own = renderer.getDrawingBufferSize; renderer.getDrawingBufferSize = v => v.set(W, W); const rt = new THREE.RenderTarget(W, W, { type: THREE.FloatType, depthBuffer: true });
    try { await trapGpuErrors(gpu, 'the carried water from below', async () => { renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null); }); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, W); return px[(W / 2 * W + W / 2) * 4]; } finally { renderer.getDrawingBufferSize = own; rt.dispose(); }
  };
  const under = await look(-0.7), clear = await look(-0.5); assert.ok(asked.length > 0);
  assert.ok(under < 0.05 && clear > 0.5, `the foam that lay past -0.7 m covers it (${under}), that past -0.5 m does not (${clear})`);
});

// (a wave as a ray sees it: the sea level at 1 m, a wall of water standing on it from x = 12 to 18 m, 7 m high, and a lip 0.8 m thick out over the pocket before
// it: a ray's way through them is known. The field is kept as a page's is: 0.6 m either side of the surface, by voxels of 0.3 m)
test('the water on a ray\'s way is counted where the ray runs along a face, up to a wall or up through a thin lip, in the looks it is given', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl');
  const { createSdfWater } = await import('../../src/nodes/sdfwater.js'), { createMedium } = await import('../../src/solvers/medium.js'), { seaOpticsJS } = await import('../../src/nodes/sea.js'), { trapGpuErrors } = await import('../../src/host/gpu.js');
  const { renderer } = gpu, vox = 0.3, band = 0.6, N = [90, 40, 40], size = N.map(n => n * vox), data = new Uint16Array(N[0] * N[1] * N[2]);
  const block = (p, a, b) => { const q = p.map((v, i) => Math.max(a[i] - v, v - b[i])); return Math.hypot(...q.map(v => Math.max(v, 0))) + Math.min(Math.max(...q), 0); };
  const at = p => Math.min(p[1] - 1, block(p, [12, -5, -50], [18, 7, 50]), block(p, [6, 6.2, -50], [13, 7, 50]));
  for (let k = 0; k < N[2]; k++) for (let j = 0; j < N[1]; j++) for (let i = 0; i < N[0]; i++) data[(k * N[1] + j) * N[0] + i] = THREE.DataUtils.toHalfFloat(Math.max(-band, Math.min(band, at([(i + 0.5) * vox, (j + 0.5) * vox, 0]))));
  const sdf = new THREE.Data3DTexture(data, ...N); sdf.format = THREE.RedFormat; sdf.type = THREE.HalfFloatType; sdf.minFilter = sdf.magFilter = THREE.LinearFilter; sdf.needsUpdate = true;
  const env = { sunDir: TSL.uniform(new THREE.Vector3(0, 1, 0)), sunColor: TSL.uniform(new THREE.Color(0, 0, 0)), ambient: TSL.uniform(new THREE.Color(0, 0, 0)), sky: () => TSL.vec3(0), wind: { dir: TSL.uniform(new THREE.Vector2(1, 0)), speed: TSL.uniform(0.5) } }, medium = createMedium({ type: 'reef' }), turbid = 0.3;
  const D2R = Math.PI / 180, way = (a, b = 0) => [Math.cos(a * D2R) * Math.cos(b * D2R), Math.sin(a * D2R), Math.cos(a * D2R) * Math.sin(b * D2R)];
  // (where from, which way, how many looks, as many as the water takes for the sun and for the sky; the way by 1 cm steps through the shape itself, to the box's side or 18 m)
  const LOW = 10, UP = 14;
  const rays = [['from the sea up to the wall', [9, 1, 6], way(12), LOW], ['from close before the wall, along it', [11.6, 1, 2], way(4, 75), LOW], ['off the wall\'s face at a slant, up through the lip', [12, 2, 6], way(80, 180), UP], ['straight up through the lip', [8, 1, 6], [0, 1, 0], UP], ['up through the lip at 50 degrees', [9.5, 1, 6], way(50, 180), UP], ['into the wall from its face, toward a low sun', [12, 3, 6], way(7.5), LOW], ['open sky', [3, 1, 6], way(60, 180), UP], ['along the open sea', [1, 1, 1], way(6, 90), LOW]];
  const real = rays.map(([, p, d]) => { let L = 0; for (let t = 0.005; t < 18; t += 0.01) { const q = p.map((v, i) => v + d[i] * t); if (q.some((v, i) => v < 0 || v > size[i])) break; if (at(q) < 0) L += 0.01; } return L; });
  const c = seaOpticsJS(medium).extinction[1] + turbid;
  const count = async more => {
    const water = createSdfWater({ box: { origin: [0, 0, 0], size }, fields: { sdf }, band, voxel: vox, env, medium, turbid, ...more }), got = [];
    for (const n of [UP, LOW]) {
      const own = rays.map((r, i) => [r, i]).filter(([r]) => r[3] === n), P = TSL.uniformArray(own.map(([r]) => new THREE.Vector4(...r[1], 0)), 'vec4'), V = TSL.uniformArray(own.map(([r]) => new THREE.Vector4(...r[2], 0)), 'vec4'), out = TSL.instancedArray(own.length, 'vec4');
      await trapGpuErrors(gpu, 'the way', async () => { renderer.compute(TSL.Fn(() => { const i = TSL.instanceIndex; out.element(i).assign(TSL.vec4(water.lightThrough(P.element(i).xyz, V.element(i).xyz, n, 18), 1)); })().compute(own.length)); });
      const a = new Float32Array(await renderer.getArrayBufferAsync(out.value)); own.forEach(([, i], k) => { got[i] = a[k * 4 + 1]; });
    }
    return got;
  };
  const got = await count({}), was = await count({ evenWays: false }), say = i => `${rays[i][0]}: ${real[i].toFixed(2)} m of water let ${Math.exp(-c * real[i]).toFixed(3)} through, counted ${got[i].toFixed(3)} (by the distance alone ${was[i].toFixed(3)})`;
  if (process.env.SAY) rays.forEach((r, i) => console.log(say(i)));
  // (a ray's looks stand a metre or two apart: one share may be a tenth out, over the rays no more than a twentieth, as pictures of the recorded wave are held to)
  const off = rays.map((r, i) => Math.abs(got[i] - Math.exp(-c * real[i])));
  off.forEach((v, i) => assert.ok(v < 0.1, say(i))); assert.ok(off.reduce((x, y) => x + y) / off.length < 0.05, `mean ${off.map(v => v.toFixed(3))}`);
  // (the first two are the ones that crept: without the cure the wall let everything through)
  assert.ok(was[0] - Math.exp(-c * real[0]) > 0.3 && was[2] - Math.exp(-c * real[2]) > 0.1, `${say(0)}; ${say(2)}`);
});

// (a level sea of dark water under a sky that is 1 everywhere: at a low look all that is seen is Fresnel's share of the sky. The wind's waves on it are stand-ins, one slope or one
// lift everywhere)
test('no reflection is lost in the surface it comes off: not a ripple\'s that turns the look down into the water, nor one from a surface the waves have set lower than the field\'s', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl');
  const { createSdfWater } = await import('../../src/nodes/sdfwater.js'), { createMedium } = await import('../../src/solvers/medium.js'), { fresnelJS } = await import('../../src/nodes/sea.js'), { trapGpuErrors } = await import('../../src/host/gpu.js');
  const { renderer } = gpu, vox = 0.3, band = 0.6, N = [80, 16, 20], size = N.map(n => n * vox), data = new Uint16Array(N[0] * N[1] * N[2]);
  for (let k = 0; k < N[2]; k++) for (let j = 0; j < N[1]; j++) for (let i = 0; i < N[0]; i++) data[(k * N[1] + j) * N[0] + i] = THREE.DataUtils.toHalfFloat(Math.max(-band, Math.min(band, (j + 0.5) * vox - 3)));
  const sdf = new THREE.Data3DTexture(data, ...N); sdf.format = THREE.RedFormat; sdf.type = THREE.HalfFloatType; sdf.minFilter = sdf.magFilter = THREE.LinearFilter; sdf.needsUpdate = true;
  const env = { sunDir: TSL.uniform(new THREE.Vector3(0, 1, 0)), sunColor: TSL.uniform(new THREE.Color(0, 0, 0)), ambient: TSL.uniform(new THREE.Color(0, 0, 0)), sky: () => TSL.vec3(1), wind: { dir: TSL.uniform(new THREE.Vector2(1, 0)), speed: TSL.uniform(0.5) } };
  // (looking along +x at `down` degrees below the level, the middle of the picture on the water 12 m into the box; the share of the sky seen there, in the green)
  const seen = async ({ slope = 0, lift = 0, down }) => {
    const tilt = new THREE.DataTexture(new Float32Array([slope, 0, 0, 0]), 1, 1, THREE.RGBAFormat, THREE.FloatType); tilt.needsUpdate = true;
    const chop = { tsl: { displacement: () => TSL.vec3(0, lift, 0), slope: () => TSL.vec2(slope, 0), foam: () => TSL.float(0), uvOf: xz => xz }, modes: [], bands: slope ? [{ from: 0.1, to: 0.2 }] : [], textures: slope ? [{ slope: tilt }] : [], __slopeVariance: slope ? [{ up: 0, cross: 0 }] : [] };
    const water = createSdfWater({ box: { origin: [0, -3, -3], size }, fields: { sdf }, band, voxel: vox, env, medium: createMedium({ type: 'reef' }), turbid: 0.3, detail: 0, chop, chopDisplace: true });
    const scene = new THREE.Scene(); scene.add(water.mesh); const W = 16, a = down * Math.PI / 180, cam = new THREE.PerspectiveCamera(2, 1, 0.1, 80); cam.position.set(12 - 8 * Math.cos(a), lift + 8 * Math.sin(a), 0); cam.lookAt(12, lift, 0); cam.updateMatrixWorld();
    const own = renderer.getDrawingBufferSize; renderer.getDrawingBufferSize = v => v.set(W, W); const rt = new THREE.RenderTarget(W, W, { type: THREE.FloatType, depthBuffer: true }); let px;
    try { await trapGpuErrors(gpu, 'the reflection', async () => { renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null); }); px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, W); } finally { renderer.getDrawingBufferSize = own; }
    return px[(8 * W + 8) * 4 + 1];
  };
  // (a facet that leans 0.2 away from a look 15 degrees down is seen at the least cosine a drawn normal has, 0.08, and turns the look 6 degrees down into the water)
  const flat = await seen({ down: 3 }), ripple = await seen({ slope: -0.2, down: 15 }), low = await seen({ lift: -0.15, down: 3 }), high = await seen({ lift: 0.15, down: 3 }), F = c => fresnelJS(c);
  if (process.env.SAY) console.log({ flat, ripple, low, high, F3: F(Math.sin(3 * Math.PI / 180)), F08: F(0.08) });
  for (const [k, v, want] of [['the level sea', flat, F(0.08)], ['the ripple', ripple, F(0.08)], ['the surface set lower', low, F(0.08)], ['the surface set higher', high, F(0.08)]]) assert.ok(Math.abs(v / want - 1) < 0.05, `${k}: ${v.toFixed(3)} of the sky, Fresnel gives ${want.toFixed(3)}`);
});

// (a sea of dark water under a sky that is 1 everywhere, a wall of water standing in it 6 m along the ray that a look 15 degrees down is reflected to, turned to meet it at any angle)
test('a reflection that meets water again is reflected there by the angle it meets it at: along a wall most of it, straight into one hardly any (reflectEntry)', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl');
  const { createSdfWater } = await import('../../src/nodes/sdfwater.js'), { createMedium } = await import('../../src/solvers/medium.js'), { seaOpticsJS, fresnelJS } = await import('../../src/nodes/sea.js'), { trapGpuErrors } = await import('../../src/host/gpu.js');
  const { renderer } = gpu, vox = 0.3, band = 0.6, N = [80, 24, 20], size = N.map(n => n * vox), origin = [0, -3, -3], medium = createMedium({ type: 'reef' }), turbid = 0.3, down = 15 * Math.PI / 180, way = 6, x0 = 9;
  const env = { sunDir: TSL.uniform(new THREE.Vector3(0, 1, 0)), sunColor: TSL.uniform(new THREE.Color(0, 0, 0)), ambient: TSL.uniform(new THREE.Color(0, 0, 0)), sky: () => TSL.vec3(1), wind: { dir: TSL.uniform(new THREE.Vector2(1, 0)), speed: TSL.uniform(0.5) } };
  const seen = async (beta, more = {}) => {
    const w = [Math.sin(beta), 0, Math.cos(beta)], at = [x0 + way * Math.cos(down), way * Math.sin(down), 0], data = new Uint16Array(N[0] * N[1] * N[2]);
    for (let k = 0; k < N[2]; k++) for (let j = 0; j < N[1]; j++) for (let i = 0; i < N[0]; i++) {
      const q = [i, j, k].map((v, a) => origin[a] + (v + 0.5) * vox), wall = beta == null ? band : (at[0] - q[0]) * w[0] + (at[2] - q[2]) * w[2]; data[(k * N[1] + j) * N[0] + i] = THREE.DataUtils.toHalfFloat(Math.max(-band, Math.min(band, q[1], wall)));
    }
    const sdf = new THREE.Data3DTexture(data, ...N); sdf.format = THREE.RedFormat; sdf.type = THREE.HalfFloatType; sdf.minFilter = sdf.magFilter = THREE.LinearFilter; sdf.needsUpdate = true;
    const water = createSdfWater({ box: { origin, size }, fields: { sdf }, band, voxel: vox, env, medium, turbid, detail: 0, reflectEntry: true, ...more });
    const scene = new THREE.Scene(); scene.add(water.mesh); const W = 16, cam = new THREE.PerspectiveCamera(1, 1, 0.1, 80); cam.position.set(x0 - 8 * Math.cos(down), 8 * Math.sin(down), 0); cam.lookAt(x0, 0, 0); cam.updateMatrixWorld();
    const own = renderer.getDrawingBufferSize; renderer.getDrawingBufferSize = v => v.set(W, W); const rt = new THREE.RenderTarget(W, W, { type: THREE.FloatType, depthBuffer: true }); let px;
    try { await trapGpuErrors(gpu, 'the wall', async () => { renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null); }); px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, W); } finally { renderer.getDrawingBufferSize = own; }
    return px[(8 * W + 8) * 4 + 1];
  };
  // (of the sky the reflection would show: what gets through the wall, to the box's side, and what the wall reflects again)
  const open = await seen(null), c = seaOpticsJS(medium).extinction[1] + turbid, through = Math.exp(-c * ((size[0] - x0) / Math.cos(down) - way)), rows = [];
  for (const deg of [8, 15, 30, 60]) { const beta = deg * Math.PI / 180, F2 = fresnelJS(Math.cos(down) * Math.sin(beta)); rows.push({ deg, got: await seen(beta) / open, want: 1 - (1 - through) * (1 - F2), level: 1 - (1 - through) * (1 - fresnelJS(Math.sin(down))) }); }
  const say = r => `a wall ${r.deg} degrees to the ray's way: ${r.got.toFixed(3)} of the sky, ${r.want.toFixed(3)} by its angle (${r.level.toFixed(3)} were it level)`;
  if (process.env.SAY) rows.forEach(r => console.log(say(r)));
  for (const r of rows) assert.ok(Math.abs(r.got - r.want) < 0.05, say(r));
  // (facetMirror: the surface's own ray goes the older way, whatever the wall's angle, the same number as with evenWays false: by steps as long as the distance left, which creep up to a wall and seldom get far into it, and the water met taken as level)
  for (const [i, r] of rows.entries()) { const beta = r.deg * Math.PI / 180, got = await seen(beta, { facetMirror: true, lobe: true }), old = await seen(beta, { evenWays: false }); assert.ok(Math.abs(got - old) < 1e-4, `facetMirror, a wall ${r.deg} degrees to the ray's way: ${got} for ${old} with evenWays false`); if (i === 0) assert.ok(Math.abs(got / open - r.got) > 0.2, `it goes another way than without: ${(got / open).toFixed(3)} of the sky beside ${r.got.toFixed(3)}`); }
});

// (a level sea of dark water, its top at y = 0; `down` a dent of 0.3 m with a flat floor 0.5 m across, up to the level again over 0.25 m, as the hollow under a board)
const DENT = { deep: 0.3, floor: 0.25, rim: 0.25, x: 12, z: 0 }, dentJS = (x, z) => { const r = Math.hypot(x - DENT.x, z - DENT.z), k = Math.max(0, Math.min(1, (DENT.floor + DENT.rim - r) / DENT.rim)); return DENT.deep * k * k * (3 - 2 * k); };
// (up: what a colour carries out is raised by it, and lowered again here: a colour under 0 is written as 0; each: every so many pixels are held to the numbers, across and down; air(y): the run's aeration at a height; things: what else is in the scene; wet: false without the water; near: which looks the dent is drawn for, all of them without; apart: by a mesh and a program of its own, 'on' or 'off', 'usual': without that mesh, or a box, [low, high], that mesh drawn over it alone)
async function pressedSea({ press = true, steep = 1.5 * DENT.deep / DENT.rim, foam, up = 0, down = 30, more = {}, W = 32, fov = 8, each = 3, air = null, things = [], wet = true, near = null, apart = null }) {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl');
  const { createSdfWater } = await import('../../src/nodes/sdfwater.js'), { createMedium } = await import('../../src/solvers/medium.js'), { trapGpuErrors } = await import('../../src/host/gpu.js');
  const { renderer } = gpu, vox = 0.3, band = 0.6, N = [80, 16, 20], size = N.map(n => n * vox), data = new Uint16Array(N[0] * N[1] * N[2]);
  for (let k = 0; k < N[2]; k++) for (let j = 0; j < N[1]; j++) for (let i = 0; i < N[0]; i++) data[(k * N[1] + j) * N[0] + i] = THREE.DataUtils.toHalfFloat(Math.max(-band, Math.min(band, (j + 0.5) * vox - 3)));
  const sdf = new THREE.Data3DTexture(data, ...N); sdf.format = THREE.RedFormat; sdf.type = THREE.HalfFloatType; sdf.minFilter = sdf.magFilter = THREE.LinearFilter; sdf.needsUpdate = true;
  let aeration = null; if (air) { const a = new Uint8Array(data.length); for (let k = 0; k < N[2]; k++) for (let j = 0; j < N[1]; j++) for (let i = 0; i < N[0]; i++) a[(k * N[1] + j) * N[0] + i] = Math.round(255 * Math.max(0, Math.min(1, air((j + 0.5) * vox - 3)))); aeration = new THREE.Data3DTexture(a, ...N); aeration.format = THREE.RedFormat; aeration.type = THREE.UnsignedByteType; aeration.minFilter = aeration.magFilter = THREE.LinearFilter; aeration.needsUpdate = true; }
  const env = { sunDir: TSL.uniform(new THREE.Vector3(0, 1, 0)), sunColor: TSL.uniform(new THREE.Color(0, 0, 0)), ambient: TSL.uniform(new THREE.Color(0, 0, 0)), sky: () => TSL.vec3(1), wind: { dir: TSL.uniform(new THREE.Vector2(1, 0)), speed: TSL.uniform(0.5) } };
  const dent = p => TSL.smoothstep(DENT.floor, DENT.floor + DENT.rim, TSL.length(p.xz.sub(TSL.vec2(DENT.x, DENT.z)))).oneMinus().mul(DENT.deep);
  const water = createSdfWater({ box: { origin: [0, -3, -3], size }, fields: { sdf, ...(aeration ? { aeration } : {}) }, band, voxel: vox, env, medium: createMedium({ type: 'reef' }), turbid: 0.3, detail: 0, ...(foam ? { foam } : {}), ...(press ? { press: { near: near ?? (() => TSL.bool(true)), down: typeof press === 'function' ? press : dent, steep: TSL.float(steep), ...(apart ? { apart: true, dry: p => p.y.lessThan(0).and(p.y.add(dent(p)).greaterThan(0)) } : {}) } } : {}), ...more });
  const scene = new THREE.Scene(); scene.add(...(wet ? [water.mesh, ...(water.pressed && apart !== 'usual' ? [water.pressed] : [])] : []), ...things); if (apart) water.drawPressed(Array.isArray(apart) ? new THREE.Matrix4().makeScale(...apart[1].map((v, k) => v - apart[0][k])).setPosition(...apart[0]) : apart !== 'off'); const a = down * Math.PI / 180, cam = new THREE.PerspectiveCamera(fov, 1, 0.1, 80); cam.position.set(12 - 8 * Math.cos(a), 8 * Math.sin(a), 0); cam.lookAt(12, 0, 0); cam.updateMatrixWorld();
  const own = renderer.getDrawingBufferSize; renderer.getDrawingBufferSize = v => v.set(W, W); const rt = new THREE.RenderTarget(W, W, { type: THREE.FloatType, depthBuffer: true }); let px;
  try { await trapGpuErrors(gpu, 'the pressed sea', async () => { renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null); }); px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, W); } finally { renderer.getDrawingBufferSize = own; }
  // (each pixel's ray, and where it meets the dented level: marched in steps of 2 mm and halved)
  const out = [], inv = cam.projectionMatrixInverse; for (let j = 0; j < W; j += each) for (let i = 0; i < W; i += each) {
    const d = new THREE.Vector3((i + 0.5) / W * 2 - 1, 1 - (j + 0.5) / W * 2, 0.5).applyMatrix4(inv).normalize().transformDirection(cam.matrixWorld), at = t => [cam.position.x + d.x * t, cam.position.y + d.y * t, cam.position.z + d.z * t], h = p => p[1] + (press ? dentJS(p[0], p[2]) : 0);
    // (over: how far it goes on after it first comes within voxel * 0.04 of the surface, which the water counts as meeting it: a ray may skim the dent's near rim by less. The normal is held to the dent's slope at the place drawn: at the rim it turns by 10 degrees within that much)
    let t = 0.5, first = null; while (h(at(t)) > 0 && t < 60) { t += 0.002; if (first === null && h(at(t)) < vox * 0.04) first = t; } let lo = t - 0.002, hi = t; for (let k = 0; k < 20; k++) { const m = (lo + hi) / 2; if (h(at(m)) > 0) lo = m; else hi = m; }
    const c = (j * W + i) * 4; out.push({ meets: at(hi), over: t - first, got: [px[c] - up, px[c + 1] - up, px[c + 2] - up] });
  }
  return { px, rows: out, middle: [0, 1, 2].map(k => px[(W / 2 * W + W / 2) * 4 + k]) };
}
const dentSlope = (x, z, h = 1e-4) => [(dentJS(x + h, z) - dentJS(x - h, z)) / (2 * h), (dentJS(x, z + h) - dentJS(x, z - h)) / (2 * h)];

test('press: the surface is drawn where the thing on it has pressed it down to, with the dent\'s own slope, from above and at a low look', { skip: gpuReason ?? false }, async () => {
  const { vec3 } = await import('three/tsl');
  for (const down of [30, 10]) {
    const each = down > 20 ? 3 : 1, { rows } = await pressedSea({ down, each, up: 20, foam: ({ p }) => ({ cover: 1, color: p.add(20) }) }), clear = rows.filter(r => r.over < 0.12), dent = clear.filter(r => r.meets[1] < -0.05), lower = dent.map(r => Math.abs(r.got[1] - r.meets[1]));
    if (process.env.SAY) console.log({ down, places: rows.length, clear: clear.length, dented: dent.length, height: Math.max(...lower) }); assert.ok(clear.length > 0.9 * rows.length && dent.length > 20, `only ${dent.length} of ${rows.length} places in the dent`); assert.ok(Math.max(...lower) < 0.015, `${down} degrees down: the dent ${(100 * Math.max(...lower)).toFixed(1)} cm off its height`);
    const { rows: normals } = await pressedSea({ down, each, up: 20, foam: ({ n }) => ({ cover: 1, color: n.add(20) }) }), turned = normals.map((r, i) => ({ ...r, drawn: rows[i].got })).filter(r => r.over < 0.12).map(r => { const s = dentSlope(r.drawn[0], r.drawn[2]), l = Math.hypot(s[0], 1, s[1]), want = [s[0] / l, 1 / l, s[1] / l], seen = want[0] * -Math.cos(down * Math.PI / 180) + want[1] * Math.sin(down * Math.PI / 180); return { by: 180 / Math.PI * Math.acos(Math.min(1, r.got.reduce((q, v, k) => q + v * want[k], 0) / Math.hypot(...r.got))), seen, slope: Math.hypot(...s) }; }).filter(r => r.seen > 0.15);
    if (process.env.SAY) console.log({ down, normals: turned.length, steepest: Math.max(...turned.map(r => r.slope)), most: Math.max(...turned.map(r => r.by)) }); assert.ok(Math.max(...turned.map(r => r.slope)) > 0.8); assert.ok(Math.max(...turned.map(r => r.by)) < 4, `${down} degrees down: a normal ${Math.max(...turned.map(r => r.by)).toFixed(1)} degrees off the dent's`);
  }
});

test('press: what is cut to a shape: `down` is told how far each place it is asked for lies over the water\'s own surface, in the march, the halvings and the slope', { skip: gpuReason ?? false }, async () => {
  const { smoothstep, length, vec2 } = await import('three/tsl'), r = p => length(p.xz.sub(vec2(DENT.x, DENT.z)));
  // (the same dent, 30 times as deep for every metre by which the distance it is told is off the place's height over this level sea)
  const told = (p, d) => smoothstep(DENT.floor, DENT.floor + DENT.rim, r(p)).oneMinus().mul(DENT.deep).mul(d.sub(p.y).mul(30).add(1)), more = foam => ({ down: 30, up: 20, press: told, foam });
  const { rows } = await pressedSea(more(({ p }) => ({ cover: 1, color: p.add(20) }))), { rows: normals } = await pressedSea(more(({ n }) => ({ cover: 1, color: n.add(20) }))), ok = rows.map((r, i) => ({ ...r, n: normals[i].got })).filter(r => r.over < 0.12), dent = ok.filter(r => r.meets[1] < -0.05);
  const off = Math.max(...dent.map(r => Math.abs(r.got[1] - r.meets[1]))), turned = Math.max(...dent.map(r => { const s = dentSlope(r.got[0], r.got[2]), l = Math.hypot(s[0], 1, s[1]); return 180 / Math.PI * Math.acos(Math.min(1, (r.n[0] * s[0] + r.n[1] + r.n[2] * s[1]) / l / Math.hypot(...r.n))); }));
  if (process.env.SAY) console.log({ dented: dent.length, off, turned }); assert.ok(dent.length > 20); assert.ok(off < 0.015, `${(100 * off).toFixed(1)} cm off its height`); assert.ok(turned < 5, `a normal ${turned.toFixed(1)} degrees off`);
});

// (a surfer's shins in the hollow their board runs in: under the level of the run's water, and dry; and the board itself, half in the water and passed before the look goes into the hollow's far wall)
test('press: what stands in the dent, dry or with its foot in the water, is not drawn once more into the water behind it', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl'), W = 96, none = () => TSL.uniform(new THREE.Color(0, 0, 0)), env = { sunDir: TSL.uniform(new THREE.Vector3(0, 1, 0)), sunColor: none(), ambient: none(), sky: () => TSL.vec3(0), wind: { dir: TSL.uniform(new THREE.Vector2(1, 0)), speed: TSL.uniform(0.5) } };
  // (into the dent alone: a look that meets the level beyond its rim is none of the dent's, and goes on under it, bent down, behind a bar that hangs in the dent's air: in no water, though the run has some there)
  const into = (eye, dir) => TSL.length(eye.xz.add(dir.xz.mul(eye.y.div(dir.y.negate()))).sub(TSL.vec2(DENT.x, DENT.z))).lessThan(DENT.floor + DENT.rim);
  // (its foot in the water: a look close over its upper edge goes in by the dent's floor behind it and is bent down past that foot, which was passed on the way)
  for (const [what, low, high, near] of [['dry', -0.25, -0.05, into], ['its foot in the water', -0.5, -0.25, null]]) {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.03, high - low, 0.3), new THREE.MeshBasicNodeMaterial({ color: 0xffffff })); bar.position.set(DENT.x, (low + high) / 2, DENT.z);
    // (bright places over the bar's own upper edge in the picture: there the look goes into the water behind it)
    const rows = async wet => { const { px } = await pressedSea({ down: 30, W, each: 48, things: [bar], more: { env }, wet, near }), n = Array(W).fill(0); for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) if (px[(j * W + i) * 4 + 1] > 0.05) n[j]++; return n; };
    const alone = await rows(false), seen = await rows(true), top = alone.findIndex(n => n > 0), over = seen.slice(0, top).reduce((a, n) => a + n, 0), own = alone.reduce((a, n) => a + n, 0), all = seen.reduce((a, n) => a + n, 0);
    if (process.env.SAY) console.log({ what, own, all, over }); assert.ok(own > 200, `the bar itself: ${own} pixels`); assert.ok(over <= 4, `${what}: ${over} bright pixels in the water behind it`); if (what === 'dry') assert.ok(Math.abs(all - own) <= 4, `${all} pixels bright, the bar alone ${own}`);
  }
});

test('press.apart: the two programs draw between them what the one does, each look once, the second over the box it is given alone; and none of it while drawPressed says so', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl'), W = 96, colour = (r, g, b) => TSL.uniform(new THREE.Color(r, g, b));
  // (a lit sea with a bright bar in the dent's air, seen by looks into the dent and, through the water, by looks that come by outside of it)
  const env = { sunDir: TSL.uniform(new THREE.Vector3(-0.3, 0.9, 0.2).normalize()), sunColor: colour(3, 2.8, 2.5), ambient: colour(0.6, 0.8, 1), sky: d => TSL.vec3(0.3, 0.5, 0.9).mul(d.y.mul(0.5).add(1)), wind: { dir: TSL.uniform(new THREE.Vector2(1, 0)), speed: TSL.uniform(4) } };
  const into = (eye, dir) => TSL.length(eye.xz.add(dir.xz.mul(eye.y.div(dir.y.negate()))).sub(TSL.vec2(DENT.x, DENT.z))).lessThan(DENT.floor + DENT.rim), bar = () => { const m = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.2, 0.3), new THREE.MeshBasicNodeMaterial({ color: 0xffffff })); m.position.set(DENT.x, -0.15, DENT.z); return m; };
  const shot = async o => (await pressedSea({ down: 30, W, each: 48, things: [bar()], more: { env }, near: into, ...o })).px, apartBy = (a, b) => { let n = 0, most = 0; for (let k = 0; k < W * W; k++) { const d = Math.max(...[0, 1, 2].map(c => Math.abs(a[k * 4 + c] - b[k * 4 + c]))); most = Math.max(most, d); if (d > 1e-3) n++; } return { n, most }; };
  const one = await shot({}), two = await shot({ apart: 'on' }), off = await shot({ apart: 'off' }), none = await shot({ press: false, near: null }), usual = await shot({ apart: 'usual' });
  // (the box about all that is pressed down, and one about half of it)
  const wide = DENT.floor + DENT.rim + 0.01, box = [[DENT.x - wide, -0.4, DENT.z - wide], [DENT.x + wide, 0.01, DENT.z + wide]], boxed = apartBy(one, await shot({ apart: box })), half = apartBy(one, await shot({ apart: [box[0], [DENT.x, ...box[1].slice(1)]] }));
  const same = apartBy(one, two), gone = apartBy(off, none), dent = apartBy(one, none), left = apartBy(usual, two); if (process.env.SAY) console.log({ same, gone, dent, left, boxed, half });
  assert.ok(dent.n > 500, `the dent itself changes ${dent.n} pixels`); assert.ok(left.n > 500, `the usual program leaves ${left.n} pixels to the other`);
  assert.ok(same.n <= 2, `${same.n} pixels differ between one program and two, by ${same.most} at most`); assert.ok(gone.n === 0, `${gone.n} pixels differ from the sea with nothing on it`);
  assert.ok(boxed.n <= 2, `${boxed.n} pixels differ where the second one is drawn over the box round the dent alone, by ${boxed.most} at most`); assert.ok(half.n > 100, `a box round half of it leaves out ${half.n} pixels only`);
});

test('metOnly: a look that meets no water is not worked out, and the picture is the same to the last bit as when it was', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl'), W = 96, colour = (r, g, b) => TSL.uniform(new THREE.Color(r, g, b));
  // (a lit sea with bubbles in it, the sky over it, and a bar that stands in it with its foot in the water: looks that meet the water, looks that meet the bar before it, and looks that meet neither)
  const env = { sunDir: TSL.uniform(new THREE.Vector3(-0.3, 0.4, 0.2).normalize()), sunColor: colour(3, 2.8, 2.5), ambient: colour(0.6, 0.8, 1), sky: d => TSL.vec3(0.3, 0.5, 0.9).mul(d.y.mul(0.5).add(1)), wind: { dir: TSL.uniform(new THREE.Vector2(1, 0)), speed: TSL.uniform(6) } };
  const bar = () => { const m = new THREE.Mesh(new THREE.BoxGeometry(0.3, 2, 0.6), new THREE.MeshBasicNodeMaterial({ color: 0xffaa66 })); m.position.set(DENT.x, 0.4, DENT.z + 1); return m; }, foam = ({ aer }) => ({ cover: aer.mul(0.5), color: TSL.vec3(0.8) });
  const shot = async metOnly => (await pressedSea({ press: false, down: 6, fov: 40, W, each: 48, air: y => 0.2 + y / 10, foam, things: [bar()], more: { env, exitSpread: true, metOnly } })).px, now = await shot(true), was = await shot(false);
  let differ = 0, most = 0, none = 0; for (let k = 0; k < W * W; k++) { const c = [0, 1, 2].map(j => [now[k * 4 + j], was[k * 4 + j]]); if (c.every(([a]) => a === 0)) none++; if (c.some(([a, b]) => a !== b)) { differ++; most = Math.max(most, ...c.map(([a, b]) => Math.abs(a - b))); } }
  if (process.env.SAY) console.log({ of: W * W, none, differ, most }); assert.ok(none > 0.2 * W * W && none < 0.7 * W * W, `${none} of ${W * W} looks meet nothing`); assert.equal(differ, 0, `${differ} pixels differ, by ${most} at most`);
});

test('press: the foam on the water goes down with it: as much in the dent as on the water over that place', { skip: gpuReason ?? false }, async () => {
  const { vec3 } = await import('three/tsl');
  // (the run's air thins out with depth: .6 at the level, .2 at the dent's floor, 30 cm under it)
  const { rows } = await pressedSea({ down: 30, air: y => 0.6 + y * 4 / 3, foam: ({ aer }) => ({ cover: 1, color: vec3(aer) }) }), dent = rows.filter(r => r.over < 0.12 && r.meets[1] < -0.05), off = Math.max(...dent.map(r => Math.abs(r.got[0] - 0.6)));
  if (process.env.SAY) console.log({ dented: dent.length, off }); assert.ok(dent.length > 20); assert.ok(off < 0.02, `${off.toFixed(3)} off the .6 at the level`);
});

test('press: nothing is lost under the level: the pressed-down water mirrors the whole sky, as it does without', { skip: gpuReason ?? false }, async () => {
  const { fresnelJS } = await import('../../src/nodes/sea.js'), { float } = await import('three/tsl'), want = fresnelJS(0.08), W = { down: 3, fov: 2, W: 16 };
  const flat = (await pressedSea({ ...W, press: false })).middle[1], low = (await pressedSea({ ...W, press: () => float(0.15), steep: 0 })).middle[1], facet = (await pressedSea({ ...W, press: () => float(0.15), steep: 0, more: { facetMirror: true } })).middle[1];
  if (process.env.SAY) console.log({ flat, low, facet, want }); for (const [k, v] of [['the level sea', flat], ['pressed down 15 cm', low], ['pressed down 15 cm, with facetMirror', facet]]) assert.ok(Math.abs(v / want - 1) < 0.05, `${k}: ${v.toFixed(3)} of the sky, Fresnel gives ${want.toFixed(3)}`);
});

test('moreAir: air the run knows nothing of is laid on the surface with the run\'s own', { skip: gpuReason ?? false }, async () => {
  const { vec3, smoothstep, length, vec2 } = await import('three/tsl'), air = p => smoothstep(0.2, 0.4, length(p.xz.sub(vec2(DENT.x, DENT.z)))).oneMinus().mul(0.6), js = (x, z) => { const k = Math.max(0, Math.min(1, (0.4 - Math.hypot(x - DENT.x, z - DENT.z)) / 0.2)); return 0.6 * k * k * (3 - 2 * k); };
  const { rows } = await pressedSea({ press: false, foam: ({ aer }) => ({ cover: 1, color: vec3(aer) }), more: { moreAir: ({ p }) => air(p) } }), off = rows.map(r => Math.abs(r.got[0] - js(r.meets[0], r.meets[2])));
  assert.ok(rows.some(r => r.got[0] > 0.5) && rows.some(r => r.got[0] < 0.01)); assert.ok(Math.max(...off) < 0.02, `${Math.max(...off).toFixed(3)} off`);
});

// (skyline: a level sea at a look 4 degrees down, its sky 1 everywhere, a wave behind it to a height given; the mirror's part alone (debug 'refl'), and the page's own sea (sea.js seaSurface's beyond) drawn as a plain sheet at the same place, by the same rule)
async function mirroredBefore({ line, weight = 1, sky = 1, ambient = 0, sheet = false, more = {} }) {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl'), { float, vec2, vec3 } = TSL, { createMedium } = await import('../../src/solvers/medium.js'), { seaSurface, coxMunk } = await import('../../src/nodes/sea.js'), { trapGpuErrors } = await import('../../src/host/gpu.js');
  const env = { sunDir: TSL.uniform(new THREE.Vector3(0, 1, 0)), sunColor: TSL.uniform(new THREE.Color(0, 0, 0)), ambient: TSL.uniform(new THREE.Color(ambient, ambient, ambient)), sky: typeof sky === 'function' ? sky : () => vec3(sky), wind: { dir: TSL.uniform(new THREE.Vector2(1, 0)), speed: TSL.uniform(0.5) } }, beyond = { angle: float(line ?? 0), weight: float(weight) };
  if (!sheet) return (await pressedSea({ press: false, down: 4, fov: 1, W: 16, more: { env, debug: 'refl', minFacing: 0.02, ...(line === null ? {} : { skyline: () => beyond }), ...more } })).middle;   // (minFacing: a look this low turns no normal, as in the sheet)
  const { renderer } = gpu, W = 16, cm = coxMunk(0.5), mat = new THREE.MeshBasicNodeMaterial(), a = 4 * Math.PI / 180, cam = new THREE.PerspectiveCamera(1, 1, 0.1, 80); cam.position.set(12 - 8 * Math.cos(a), 8 * Math.sin(a), 0); cam.lookAt(12, 0, 0); cam.updateMatrixWorld();
  mat.colorNode = seaSurface({ normal: vec3(0, 1, 0), sunDir: env.sunDir, sunColor: env.sunColor, sky: env.sky, medium: createMedium({ type: 'reef' }), variance: vec2(cm.up, cm.cross), thickness: float(1e3), turbid: float(0.3), ambient: env.ambient, behind: vec3(0), beyond: { skyline: beyond.angle, weight: beyond.weight }, debug: 'refl' });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(40, 40).rotateX(-Math.PI / 2), mat), scene = new THREE.Scene(); mesh.position.x = 12; scene.add(mesh);
  const own = renderer.getDrawingBufferSize; renderer.getDrawingBufferSize = v => v.set(W, W); const rt = new THREE.RenderTarget(W, W, { type: THREE.FloatType, depthBuffer: true });
  try { await trapGpuErrors(gpu, 'the sheet', async () => { renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null); }); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, W); return [0, 1, 2].map(k => px[(W / 2 * W + W / 2) * 4 + k]); } finally { renderer.getDrawingBufferSize = own; }
}
test('skyline: before a wave the 3D water mirrors the sky past it and the wave\'s own light under it by shares, and the page\'s sea beside it the same', { skip: gpuReason ?? false }, async () => {
  const { skyShareJS, fresnelJS, coxMunk, seaOpticsJS, rrsJS } = await import('../../src/nodes/sea.js'), { createMedium } = await import('../../src/solvers/medium.js'), TSL = await import('three/tsl'), D = Math.PI / 180, cm = coxMunk(0.5), o = seaOpticsJS(createMedium({ type: 'reef' })), own = [0, 1, 2].map(k => rrsJS(o.absorption[k], o.backscatter[k] + 0.3 * o.extraBackscatter));
  const whole = (await mirroredBefore({ line: null }))[1], all = (await mirroredBefore({ line: 0, weight: 0, sheet: true }))[1], rows = [];
  for (const line of [1, 6, 12, 25, 60]) {
    // (before the wave the slopes seen mirror by their mean share: `by`, of what the sheet mirrors without a wave)
    const { share, mirrored } = skyShareJS({ up: 4 * D, skyline: line * D, cos: Math.sin(4 * D), variance: (cm.up + cm.cross) / 2 }), by = share + (1 - share) * mirrored / whole, sky3 = (await mirroredBefore({ line: line * D }))[1] / whole, sky2 = (await mirroredBefore({ line: line * D, sheet: true }))[1] / all;
    const face3 = (await mirroredBefore({ line: line * D, sky: 0, ambient: 1 })).map(v => v / whole), face2 = (await mirroredBefore({ line: line * D, sky: 0, ambient: 1, sheet: true })).map(v => v / all); rows.push({ line, share, by, sky3, sky2, face3: face3[1], face2: face2[1] });
    if (process.env.SAY) { console.log(rows.at(-1)); if (line === 1) console.log({ whole, all }); }
    assert.ok(Math.abs(sky3 - share * by) < 0.02 && Math.abs(sky2 - share * by) < 0.02, `a wave ${line} degrees high: ${sky3.toFixed(3)} of the sky in the 3D water, ${sky2.toFixed(3)} in the sheet, ${(share * by).toFixed(3)} by the rule`);
    [0, 1, 2].forEach(k => { const want = (1 - share) * by * own[k]; assert.ok(Math.abs(face3[k] - want) < 0.03 * own[k] && Math.abs(face2[k] - want) < 0.03 * own[k], `a wave ${line} degrees high, channel ${k}: the wave's light ${face3[k].toFixed(5)} in the 3D water, ${face2[k].toFixed(5)} in the sheet, ${want.toFixed(5)} by the rule`); });
  }
  assert.ok(rows[0].share > 0.9 && rows.at(-1).share < 0.01, 'from nearly all of the sky to nothing of it');
  assert.ok(Math.abs((await mirroredBefore({ line: 60 * D, weight: 0 }))[1] / whole - 1) < 1e-4, 'no weight: as without it');
  // (a wave hides the low sky first: the light past it is read as much higher as the rule says. A sky as bright as its height over the level, read by hand at the same five facets)
  const height = d => TSL.vec3(TSL.max(d.y, 0)), sd = [cm.up, cm.cross].map(q => Math.sqrt(1.5 * q)), v = [Math.cos(4 * D), Math.sin(4 * D), 0], five = [[0, 0, 1 / 3], [sd[0], 0, 1 / 6], [-sd[0], 0, 1 / 6], [0, sd[1], 1 / 6], [0, -sd[1], 1 / 6]];
  const read = raise => { let q = 0, F = 0; for (const [x, z, w] of five) { const l = Math.hypot(x, 1, z), c = (x * v[0] + v[1]) / l; if (c <= 0) continue; const y = Math.max(2 * c / l - v[1], 0.002), r = Math.hypot(2 * c * x / l - v[0], y, 2 * c * z / l), e = Math.asin(y / r), f = w * fresnelJS(c); q += f * Math.sin(e + raise); F += f; } return q / F; };
  // (facetMirror: the surface itself mirrors the whole sky, as with no wave there and without the lobe)
  const past = { line: 12 * D, sky: height }, alone = (await mirroredBefore({ line: null, sky: height }))[1], facet = (await mirroredBefore({ ...past, more: { lobe: true, facetMirror: true } }))[1], lobe = (await mirroredBefore({ ...past, more: { lobe: true } }))[1];
  if (process.env.SAY) console.log({ alone, facet, lobe }); assert.ok(Math.abs(facet / alone - 1) < 1e-4, `facetMirror: ${facet} mirrored before a wave, ${alone} with none there`); assert.ok(Math.abs(lobe / alone - 1) > 0.1, `without it the wave and the lobe tell: ${lobe} against ${alone}`);
  for (const line of [6, 12]) {
    const { share, raise, mirrored } = skyShareJS({ up: 4 * D, skyline: line * D, cos: Math.sin(4 * D), variance: (cm.up + cm.cross) / 2 }), by = share + (1 - share) * mirrored / whole, want = share * by * read(raise), plain = share * by * read(0), sky3 = (await mirroredBefore({ line: line * D, sky: height }))[1] / whole, sky2 = (await mirroredBefore({ line: line * D, sky: height, sheet: true }))[1] / all;
    if (process.env.SAY) console.log({ line, raise: raise / D, sky3, sky2, want, plain }); assert.ok(Math.abs(sky3 / want - 1) < 0.03 && Math.abs(sky2 / want - 1) < 0.03, `past a wave ${line} degrees high the sky read ${sky3.toFixed(4)} high in the 3D water, ${sky2.toFixed(4)} in the sheet, ${want.toFixed(4)} by the rule`); assert.ok(plain < 0.8 * want, 'without the raise it would tell');
  }
});

// (a sheet of water 2 m thick high over a level sea, the sun straight up; the hook hands out how much of the sun's light it is told reaches the foam)
test('foamOwnLoss: light that comes through water to foam is dimmed by what the water absorbs and throws back, without it by the whole beam\'s loss', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl'), { createSdfWater } = await import('../../src/nodes/sdfwater.js'), { createMedium } = await import('../../src/solvers/medium.js'), { seaOpticsJS, transportExtinctionJS } = await import('../../src/nodes/sea.js'), { trapGpuErrors } = await import('../../src/host/gpu.js');
  const { renderer } = gpu, vox = 0.25, band = 0.6, N = [32, 48, 32], size = N.map(n => n * vox), data = new Uint16Array(N[0] * N[1] * N[2]), medium = createMedium({ type: 'reef' }), o = seaOpticsJS(medium);
  for (let k = 0; k < N[2]; k++) for (let j = 0; j < N[1]; j++) for (let i = 0; i < N[0]; i++) { const y = (j + 0.5) * vox - 3; data[(k * N[1] + j) * N[0] + i] = THREE.DataUtils.toHalfFloat(Math.max(-band, Math.min(band, Math.min(y, Math.abs(y - 6) - 1)))); }
  const sdf = new THREE.Data3DTexture(data, ...N); sdf.format = THREE.RedFormat; sdf.type = THREE.HalfFloatType; sdf.minFilter = sdf.magFilter = THREE.LinearFilter; sdf.needsUpdate = true;
  const env = { sunDir: TSL.uniform(new THREE.Vector3(0, 1, 0)), sunColor: TSL.uniform(new THREE.Color(1, 1, 1)), ambient: TSL.uniform(new THREE.Color(0, 0, 0)), sky: () => TSL.vec3(0), wind: { dir: TSL.uniform(new THREE.Vector2(1, 0)), speed: TSL.uniform(0.5) } };
  const told = async more => {
    const water = createSdfWater({ box: { origin: [-4, -3, -4], size }, fields: { sdf }, band, voxel: vox, env, medium, turbid: 0.3, detail: 0, foam: ({ sunVis }) => ({ cover: 1, color: sunVis }), ...more }), scene = new THREE.Scene(); scene.add(water.mesh);
    const W = 16, cam = new THREE.PerspectiveCamera(4, 1, 0.1, 80); cam.position.set(-3.5, 2.5, 0); cam.lookAt(0, 0, 0); cam.updateMatrixWorld(); const own = renderer.getDrawingBufferSize; renderer.getDrawingBufferSize = v => v.set(W, W); const rt = new THREE.RenderTarget(W, W, { type: THREE.FloatType, depthBuffer: true });
    try { await trapGpuErrors(gpu, 'the sheet over the sea', async () => { renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null); }); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, W); return [0, 1, 2].map(k => px[(W / 2 * W + W / 2) * 4 + k]); } finally { renderer.getDrawingBufferSize = own; }
  };
  const beam = await told({}), kept = await told({ foamOwnLoss: true }); if (process.env.SAY) console.log({ beam, kept });
  [0, 1, 2].forEach(k => {
    const wantB = Math.exp(-2 * (o.extinction[k] + 0.3)), wantO = Math.exp(-2 * transportExtinctionJS(o.absorption[k], o.scatter[k] + 0.3));
    assert.ok(Math.abs(beam[k] / wantB - 1) < 0.1, `channel ${k}: ${beam[k].toFixed(3)} by the beam, 2 m let ${wantB.toFixed(3)} through`); assert.ok(Math.abs(kept[k] / wantO - 1) < 0.05, `channel ${k}: ${kept[k].toFixed(3)}, 2 m of water keep ${wantO.toFixed(3)}`);
  });
  // (skyOn: the light from about a low sun, by lowLightThrough: 2 m of water keep .6 of that, the glow like the sun; past what a wave leaves open, given by the skyline, that much of each comes whole, and the water farther on counts)
  const lowJS = (k, way) => Math.exp(-way * transportExtinctionJS(o.absorption[k], o.scatter[k] + 0.3)) * (1 - 0.4 * (x => x * x * (3 - 2 * x))(Math.min(1, way / 1.5))) * (x => x * x * (3 - 2 * x))(Math.min(1, Math.max(0, (15 - way) / 5))), skyOn = () => TSL.vec3(0), GLOW = [0.2, 0.5, 0.7];
  const low = await told({ foamOwnLoss: true, skyOn }), glow = await told({ foamOwnLoss: true, skyOn, foam: ({ glowVis }) => ({ cover: 1, color: glowVis }) }), none = await told({ foamOwnLoss: true, foam: ({ glowVis }) => ({ cover: 1, color: TSL.float(glowVis ? 1 : 0.25).mul(TSL.vec3(1)) }) });
  const open = { sun: TSL.float(0.25), glow: TSL.vec3(...GLOW), far: TSL.float(3) }, skyline = () => ({ angle: TSL.float(0), weight: TSL.float(0), open }), past = await told({ foamOwnLoss: true, skyOn, skyline }), pastGlow = await told({ foamOwnLoss: true, skyOn, skyline, foam: ({ glowVis }) => ({ cover: 1, color: glowVis }) }), kept2 = await told({ foamOwnLoss: true, skyline });
  if (process.env.SAY) console.log({ low, glow, past, pastGlow, kept2, none });
  [0, 1, 2].forEach(k => {
    const two = lowJS(k, 2), five = lowJS(k, 5); assert.ok(Math.abs(low[k] / two - 1) < 0.05 && Math.abs(glow[k] / two - 1) < 0.05, `channel ${k}: ${low[k].toFixed(3)} and ${glow[k].toFixed(3)} of a low sun's light and its glow's through 2 m, ${two.toFixed(3)} by the law`);
    assert.ok(Math.abs(past[k] - (0.25 + 0.75 * five)) < 0.02 && Math.abs(pastGlow[k] - (GLOW[k] + (1 - GLOW[k]) * five)) < 0.02, `channel ${k}: ${past[k].toFixed(3)} and ${pastGlow[k].toFixed(3)} past the wave`); assert.ok(Math.abs(kept2[k] - kept[k]) < 1e-3, 'a skyline alone changes nothing of it'); assert.ok(Math.abs(none[k] - 0.25) < 1e-3, 'without skyOn the hook is told of no glow');
  });
});

// (a ball of water .4 m in radius, a lip's edge all round, in water that runs at 10 m/s, without air and full of it; the hook hands out the air it is given and the share of it that comes of the edge)
test('crest: the foam is told how much of its air is an edge breaking up: all of it on clear water, none in water white already, nothing without crest', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu'), TSL = await import('three/tsl'), { createSdfWater } = await import('../../src/nodes/sdfwater.js'), { createMedium } = await import('../../src/solvers/medium.js'), { trapGpuErrors } = await import('../../src/host/gpu.js');
  const { renderer } = gpu, vox = 0.1, band = 0.4, N = [32, 32, 32], size = N.map(n => n * vox), half = THREE.DataUtils.toHalfFloat, make = (ch, f) => { const a = new Uint16Array(N[0] * N[1] * N[2] * ch); for (let k = 0; k < N[2]; k++) for (let j = 0; j < N[1]; j++) for (let i = 0; i < N[0]; i++) f(i, j, k).forEach((v, c) => { a[((k * N[1] + j) * N[0] + i) * ch + c] = half(v); }); const t = new THREE.Data3DTexture(a, ...N); t.format = ch === 1 ? THREE.RedFormat : THREE.RGBAFormat; t.type = THREE.HalfFloatType; t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; return t; };
  const sdf = make(1, (i, j, k) => [Math.max(-band, Math.min(band, Math.hypot(...[i, j, k].map(q => (q + 0.5) * vox - 1.6)) - 0.4))]), velocity = make(4, () => [10, 0, 0, 1]), air = v => make(1, () => [v]);
  const env = { sunDir: TSL.uniform(new THREE.Vector3(0, 1, 0)), sunColor: TSL.uniform(new THREE.Color(1, 1, 1)), ambient: TSL.uniform(new THREE.Color(0, 0, 0)), sky: () => TSL.vec3(0), wind: { dir: TSL.uniform(new THREE.Vector2(1, 0)), speed: TSL.uniform(0.5) } };
  const told = async (aeration, more = { crest: [2, 6] }) => {
    const water = createSdfWater({ box: { origin: [-1.6, -1.6, -1.6], size }, fields: { sdf, velocity, aeration: air(aeration) }, band, voxel: vox, env, medium: createMedium({ type: 'reef' }), detail: 0, foam: ({ aer, young }) => ({ cover: 1, color: TSL.vec3(aer, young ?? 0, young ? 1 : 0) }), ...more }), scene = new THREE.Scene(); scene.add(water.mesh);
    const W = 16, cam = new THREE.PerspectiveCamera(2, 1, 0.1, 80); cam.position.set(1, 2, 8); cam.lookAt(0, 0, 0); cam.updateMatrixWorld(); const own = renderer.getDrawingBufferSize; renderer.getDrawingBufferSize = v => v.set(W, W); const rt = new THREE.RenderTarget(W, W, { type: THREE.FloatType, depthBuffer: true });
    try { await trapGpuErrors(gpu, 'the ball', async () => { renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null); }); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, W); return [0, 1, 2].map(k => px[(W / 2 * W + W / 2) * 4 + k]); } finally { renderer.getDrawingBufferSize = own; }
  };
  const clear = await told(0), white = await told(1), without = await told(0, {}); if (process.env.SAY) console.log({ clear, white, without });
  assert.ok(clear[0] > 0.3 && clear[1] > 0.99, `clear water's edge: air ${clear[0].toFixed(2)}, ${clear[1].toFixed(2)} of it the edge's`); assert.ok(white[0] > 0.99 && white[1] < 0.01, `white water's: ${white[0].toFixed(2)}, ${white[1].toFixed(2)}`); assert.deepEqual(without.map(Math.round), [0, 0, 0], 'without crest the hook is told of none');
});
// (what does not change from look to look belongs before a walk's loop: TSL writes a node where it is first asked for, so a ray first used inside a loop brought the drawn normal it comes from, noise and all, in there with it, and
// facetMirror worked that out again at each of its 16 looks: 10 ms of a picture's 41. The program's text says it without a clock: in no loop of eight turns or more is a function of noise called)
test('no walk through the water works the ripples\' noise out again at every look', { skip: gpuReason ?? false }, async () => {
  const { device } = gpu.renderer.backend, make = device.createShaderModule, { float } = await import('three/tsl');
  const body = (s, i) => { let j = s.indexOf('{', i), d = 0; const from = j; do { d += s[j] === '{' ? 1 : s[j] === '}' ? -1 : 0; j++; } while (d && j < s.length); return s.slice(from, j); };
  // (steps: a number of its own for each, or three takes a program of the same text that an earlier test had made, and there is none to read)
  let steps = 170; for (const [name, more] of Object.entries({ facetMirror: { facetMirror: true, lobe: true, skyline: () => ({ angle: float(0.1), weight: float(1) }) }, 'the lobe': { lobe: true, skyline: () => ({ angle: float(0.1), weight: float(1) }) }, 'as it is': {}, 'the older steps': { evenWays: false } })) {
    const texts = []; device.createShaderModule = d => { texts.push(d.code); return make.call(device, d); };
    try { await pressedSea({ press: false, down: 20, fov: 4, W: 16, more: { detail: 0.5, steps: ++steps, ...more } }); } finally { device.createShaderModule = make; }
    const text = texts.filter(s => s.includes('@fragment')).sort((a, b) => b.length - a.length)[0], own = [...text.matchAll(/^fn (\w+)/gm)].map(m => m[1]).filter(f => !f.startsWith('tsl_')), calls = s => own.filter(f => new RegExp(`\\b${f}\\s*\\(`).test(s));
    const loops = [...text.matchAll(/for \( var \w+ : i32 = 0; \w+ < (\d+)/g)].filter(m => +m[1] >= 8).map(m => [+m[1], calls(body(text, m.index))]);
    assert.ok(calls(text).length > 0 && loops.length >= 4, `${name}: the program has noise and walks to look at (${calls(text).length} functions called, ${loops.length} loops)`);
    for (const [turns, f] of loops) assert.deepEqual(f, [], `${name}: a loop of ${turns} turns calls ${f.join(', ')}`);
  }
});
