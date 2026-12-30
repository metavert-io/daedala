// Drawing the liquid: the screen-space surface's smoothed depth.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu } from '../../src/index.js';

let gpuReason = null;
try { await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }

test('a sheet of water seen across at a low angle comes out smooth: its depth follows the plane, no steps from row to row', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu');
  const { instancedArray } = await import('three/tsl');
  const { createLiquidSurface } = await import('../../src/solvers/liquid-surface.js');
  const { renderer } = await getGpu();
  // a slab 8 m square and 0.4 m deep, particles on a jittered lattice (dx 0.1), seen from 0.6 m up and 5 m back (about 7
  // degrees across it)
  const dx = 0.1, sp = dx / 2, pts = [];
  let seed = 3; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  for (let x = -4; x < 4; x += sp) for (let z = -4; z < 4; z += sp) for (let y = -0.4; y < 0; y += sp) pts.push(x + rnd() * sp * 0.5, y + rnd() * sp * 0.5, z + rnd() * sp * 0.5, 1);
  const src = { buffers: { pos: instancedArray(Float32Array.from(pts), 'vec4') }, NP: pts.length / 4, dx, spacing: sp };
  const surface = createLiquidSurface(renderer, src, { radius: 1.3 * dx, smooth: 5 * dx, scale: 0.75 });
  const W = 960, H = 540, own = renderer.getDrawingBufferSize;
  renderer.getDrawingBufferSize = v => v.set(W, H);   // (headless: no canvas to size it)
  try {
    const cam = new THREE.PerspectiveCamera(42, W / H, 0.05, 100); cam.position.set(0, 0.6, 5); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
    surface.update(cam);
  } finally { renderer.getDrawingBufferSize = own; }
  const rt = surface.targets.smoothed, w = rt.width, h = rt.height, px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, w, h), nc = px.length / (w * h);
  // a flat surface's inverse depth is linear down the screen: its second differences against its first, down the middle
  // columns. Measured 2026-12-12: 0.048 (the filter's ranges measured from the depth, and its taps a texel here and there,
  // left the particles' rows in it: 0.43, seen as fine horizontal streaks)
  let s2 = 0, s1 = 0, n = 0;
  for (let x = Math.floor(w * 0.3); x < w * 0.7; x += 3) {
    const col = []; for (let y = 0; y < h; y++) { const z = px[(y * w + x) * nc]; col.push(z > 0 ? 1 / z : NaN); }
    for (let y = 2; y < h - 2; y++) { const a = col[y - 1], b = col[y], c = col[y + 1]; if (![a, b, c].every(Number.isFinite)) continue; s2 += (a - 2 * b + c) ** 2; s1 += ((c - a) / 2) ** 2; n++; }
  }
  assert.ok(n > 5000, `the sheet fills the view's middle: ${n} samples`);
  const rough = Math.sqrt(s2 / s1);
  assert.ok(rough < 0.12, `row to row roughness ${rough.toFixed(3)}`);
});

test('a region drawn over its host shows nothing where its water lies at the host\'s level: no fins off its sides', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu');
  const { instancedArray, vec3 } = await import('three/tsl');
  const { createLiquidSurface } = await import('../../src/solvers/liquid-surface.js');
  const { renderer } = await getGpu();
  // a region 2 m square whose water stands exactly at its host's surface, a slope falling 0.2 in 1 toward the camera, seen
  // from 4 m back and 0.5 m up: the region's near side, a wall of water under the host's surface, faces the camera
  const dx = 0.1, sp = dx / 2, pts = [], host = z => 0.2 * z;
  let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  for (let x = -1 + sp / 2; x < 1; x += sp) for (let z = -1 + sp / 2; z < 1; z += sp) for (let y = -0.8; y < host(z) - sp / 2; y += sp) pts.push(x + rnd() * sp * 0.3, y + rnd() * sp * 0.3, z + rnd() * sp * 0.3, 1);
  const src = { buffers: { pos: instancedArray(Float32Array.from(pts), 'vec4') }, NP: pts.length / 4, dx, spacing: sp };
  const surface = createLiquidSurface(renderer, src, { radius: 1.3 * dx, smooth: 4 * dx, scale: 0.75, sink: 'auto',
    fadeBoxes: [{ min: [-1, -5, -1], max: [1, 5, 1], width: 0.4 }], over: { margin: 0.3, own: [] }, host: { height: xz => xz.y.mul(0.2), color: () => vec3(0) } });
  surface.mesh.material.emissiveNode = vec3(1, 0, 1);   // (the region's surface in magenta, nothing else lit)
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(20, 20).rotateX(-Math.PI / 2), new THREE.MeshBasicNodeMaterial({ color: 0x0000ff }));
  plane.geometry.attributes.position.array.forEach((v, i, a) => { if (i % 3 === 1) a[i] = host(a[i + 1]); });
  const scene = new THREE.Scene(); scene.add(plane, surface.mesh);
  const W = 640, H = 360, own = renderer.getDrawingBufferSize, rt = new THREE.RenderTarget(W, H, { depthBuffer: true });
  renderer.getDrawingBufferSize = v => v.set(W, H);
  let px;
  try {
    const cam = new THREE.PerspectiveCamera(42, W / H, 0.05, 100); cam.position.set(0, 0.5, -4); cam.lookAt(0, -0.2, 0); cam.updateMatrixWorld();
    surface.update(cam);
    renderer.setRenderTarget(rt); renderer.render(scene, cam); renderer.setRenderTarget(null);
    px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H);
  } finally { renderer.getDrawingBufferSize = own; }
  // the region's pixels: magenta, where the host's surface is blue. Measured 2026-12-12: none (before: 7.7 % of the view, a
  // band along the region's near side: its wall of water, up to twice the margin under the host's surface, carried along
  // the line of sight toward the camera to the host's height and left showing over the host's lower water there)
  let shown = 0; for (let i = 0; i < W * H; i++) if (px[i * 4] > 128 && px[i * 4 + 2] > 128) shown++;
  assert.ok(shown < W * H * 0.002, `the region shows on ${(shown / (W * H) * 100).toFixed(2)} % of the view`);
});

test('a region\'s mask leaves it out where it is 0 and shows it where it is 1', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu');
  const { instancedArray, vec3, float, select } = await import('three/tsl');
  const { createLiquidSurface } = await import('../../src/solvers/liquid-surface.js');
  const { renderer } = await getGpu();
  // a slab 2 m square standing a metre over its host, seen from above; masked off where x > 0
  const dx = 0.1, sp = dx / 2, pts = [];
  for (let x = -1 + sp / 2; x < 1; x += sp) for (let z = -1 + sp / 2; z < 1; z += sp) for (let y = 0.6; y < 1; y += sp) pts.push(x, y, z, 1);
  const src = { buffers: { pos: instancedArray(Float32Array.from(pts), 'vec4') }, NP: pts.length / 4, dx, spacing: sp };
  const surface = createLiquidSurface(renderer, src, { radius: 1.3 * dx, smooth: 4 * dx, over: { margin: 0.3, own: [] }, host: { height: () => float(0) },
    fadeBoxes: [{ min: [-1, -5, -1], max: [1, 5, 1], width: 0.2 }], mask: W => select(W.x.greaterThan(0), float(0), float(1)) });
  surface.mesh.material.emissiveNode = vec3(1, 0, 1);
  const scene = new THREE.Scene(); scene.add(surface.mesh);
  const W = 400, H = 400, own = renderer.getDrawingBufferSize, rt = new THREE.RenderTarget(W, H, { depthBuffer: true });
  renderer.getDrawingBufferSize = v => v.set(W, H);
  let px;
  try {
    const cam = new THREE.PerspectiveCamera(50, 1, 0.05, 100); cam.position.set(0, 4, 0.01); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
    surface.update(cam); renderer.setRenderTarget(rt); renderer.render(scene, cam); renderer.setRenderTarget(null);
    px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H);
  } finally { renderer.getDrawingBufferSize = own; }
  // (x > 0 is the right half of the view from above with z toward the camera: count each half's magenta)
  let left = 0, right = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4; if (px[i] > 128 && px[i + 2] > 128) { if (x < W / 2) left++; else right++; } }
  assert.ok(left > 5000, `shown where the mask is 1: ${left} pixels`);
  assert.ok(right < left * 0.01, `left out where it is 0: ${right} pixels`);
});

test('a falling stream of particles strung out like beads is drawn as one unbroken rope when stretched along its fall', { skip: gpuReason ?? false }, async t => {
  const THREE = await import('three/webgpu');
  const { instancedArray } = await import('three/tsl');
  const { createLiquidSurface } = await import('../../src/solvers/liquid-surface.js');
  const { renderer } = await getGpu();
  // a stream 0.5 m long falling at 2 m/s, one particle every 3 radii down it (a thin jet at a liquid's cell size: beads with
  // gaps between them), seen side on from 1.2 m
  const dx = 0.02, r = 0.5 * dx, pts = [], vel = [];
  for (let y = -0.25; y < 0.25; y += 3 * r) { pts.push(0, y, 0, 1); vel.push(0, -2, 0, 1); }
  const src = { buffers: { pos: instancedArray(Float32Array.from(pts), 'vec4'), vel: instancedArray(Float32Array.from(vel), 'vec4') }, NP: pts.length / 4, dx, spacing: dx / 2 };
  const W = 400, H = 400, own = renderer.getDrawingBufferSize;
  // the smoothed depth's coverage down the stream's middle column, from 0.2 m above its middle to 0.2 m below
  const coverage = async opts => {
    const surface = createLiquidSurface(renderer, src, { radius: r, smooth: 0.5 * dx, scale: 1, iterations: 1, ...opts });
    renderer.getDrawingBufferSize = v => v.set(W, H);
    try {
      const cam = new THREE.PerspectiveCamera(30, 1, 0.05, 100); cam.position.set(0, 0, 1.2); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
      surface.update(cam);
      const rt = surface.targets.depth, px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, rt.width, rt.height), nc = px.length / (rt.width * rt.height);
      // (0.2 m at 1.2 m through a 30 degree view: the rows within 0.37 of the half height of the middle)
      const ppm = rt.height / 2 / (1.2 * Math.tan(15 * Math.PI / 180)), x = rt.width >> 1, y0 = Math.round(rt.height / 2 - 0.2 * ppm), y1 = Math.round(rt.height / 2 + 0.2 * ppm);
      let hit = 0; for (let y = y0; y < y1; y++) if (px[(y * rt.width + x) * nc] > 0) hit++;
      return hit / (y1 - y0);
    } finally { renderer.getDrawingBufferSize = own; }
  };
  const round = await coverage({}), stretched = await coverage({ stretch: 0.02 });
  t.diagnostic(`covered: round ${round.toFixed(3)}, stretched ${stretched.toFixed(3)}`);
  // measured 2026-12-14: beads drawn round cover two thirds of the line (gaps between them); stretched, all of it
  assert.ok(round < 0.8, `round beads leave gaps: ${round.toFixed(3)} of the line covered`);
  assert.ok(stretched > 0.999, `stretched along the fall, the stream is unbroken: ${stretched.toFixed(3)} covered`);
});

test('without stretch or thin, a surface draws its particles round, as before', { skip: gpuReason ?? false }, async () => {
  const { instancedArray } = await import('three/tsl');
  const { createLiquidSurface } = await import('../../src/solvers/liquid-surface.js');
  const { renderer } = await getGpu();
  // a source with velocities: they are read only when stretch or thin asks for them
  const src = { buffers: { pos: instancedArray(Float32Array.from([0, 0, 0, 1]), 'vec4'), vel: instancedArray(Float32Array.from([0, -2, 0, 1]), 'vec4') }, NP: 1, dx: 0.02 };
  const a = createLiquidSurface(renderer, src, {}), b = createLiquidSurface(renderer, { ...src, buffers: { pos: src.buffers.pos } }, {});
  assert.equal(a.mesh.material.type, b.mesh.material.type);
});

test('colorAt and normal let a page shade the surface: its colour from the world point and its thickness', { skip: gpuReason ?? false }, async () => {
  const THREE = await import('three/webgpu');
  const { instancedArray, vec3, select, float } = await import('three/tsl');
  const { createLiquidSurface } = await import('../../src/solvers/liquid-surface.js');
  const { renderer } = await getGpu();
  // a slab seen from above, lit by nothing but its own colour: red where x < 0, green where x > 0
  const dx = 0.1, sp = dx / 2, pts = [];
  for (let x = -1 + sp / 2; x < 1; x += sp) for (let z = -1 + sp / 2; z < 1; z += sp) for (let y = 0.6; y < 1; y += sp) pts.push(x, y, z, 1);
  const src = { buffers: { pos: instancedArray(Float32Array.from(pts), 'vec4') }, NP: pts.length / 4, dx, spacing: sp };
  let sawThick = false;
  const surface = createLiquidSurface(renderer, src, { radius: 1.3 * dx, smooth: 4 * dx, absorption: [1e3, 1e3, 1e3],
    colorAt: ({ W, thick }) => { sawThick = !!thick; return select(W.x.lessThan(0), vec3(1, 0, 0), vec3(0, 1, 0)); }, normal: ({ N }) => N });
  surface.mesh.material.emissiveNode = surface.mesh.material.colorNode.rgb;
  const scene = new THREE.Scene(); scene.add(surface.mesh);
  const W = 200, H = 200, own = renderer.getDrawingBufferSize, rt = new THREE.RenderTarget(W, H, { depthBuffer: true });
  renderer.getDrawingBufferSize = v => v.set(W, H);
  let px;
  try {
    const cam = new THREE.PerspectiveCamera(50, 1, 0.05, 100); cam.position.set(0, 4, 0.01); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
    surface.update(cam); renderer.setRenderTarget(rt); renderer.render(scene, cam); renderer.setRenderTarget(null);
    px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H);
  } finally { renderer.getDrawingBufferSize = own; }
  let red = 0, green = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4; if (px[i] > 100 && px[i + 1] < 60) { if (x < W / 2) red++; } else if (px[i + 1] > 100 && px[i] < 60) { if (x >= W / 2) green++; } }
  assert.ok(sawThick, 'colorAt is given the thickness');
  assert.ok(red > 2000 && green > 2000, `red on the left ${red}, green on the right ${green}`);
  void float;
});

// a puddle: one layer of particles on a floor, a disc 0.25 m across, on a lattice (dx 9 mm, as a litre bottle's water is
// baked), seen from 50 degrees up at about a pixel and a quarter per millimetre; the surface drawn magenta over a blue floor.
// Returns the drawn pixels' outline: its radius from their middle at every half degree
const puddle = async (opts, { elev = 50, dist = 0.9, W = 800, H = 450, fov = 33, row = false, column = false, normals = false } = {}) => {
  const THREE = await import('three/webgpu');
  const { instancedArray, vec3, vec4, cameraWorldMatrix } = await import('three/tsl');
  const { createLiquidSurface } = await import('../../src/solvers/liquid-surface.js');
  const { renderer } = await getGpu();
  const dx = 0.009, sp = dx / 2, pts = [];
  let seed = 11; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  // (row: a single file of particles instead, a rivulet one particle wide)
  // (column: a block of water 10 cm square and 30 cm tall in the air, from 15 cm above the floor, as a bottle's water falls)
  if (row) for (let x = -0.2; x <= 0.2; x += sp) pts.push(x, sp / 2, 0, 1);
  else if (column) for (let x = -0.05; x <= 0.05; x += sp) for (let y = 0.15; y <= 0.45; y += sp) for (let z = -0.05; z <= 0.05; z += sp) pts.push(x + rnd() * sp * 0.2, y + rnd() * sp * 0.2, z + rnd() * sp * 0.2, 1);
  else for (let x = -0.25; x <= 0.25; x += sp) for (let z = -0.25; z <= 0.25; z += sp) if (x * x + z * z < 0.25 * 0.25) pts.push(x + rnd() * sp * 0.2, sp / 2 + (normals ? (rnd() + 0.5) * sp : 0), z + rnd() * sp * 0.2, 1);
  const src = { buffers: { pos: instancedArray(Float32Array.from(pts), 'vec4') }, NP: pts.length / 4, dx, spacing: sp };
  const surface = createLiquidSurface(renderer, src, { radius: 0.8 * dx, smooth: 3 * dx, scale: 0.75, ...opts });
  // (normals: drawn as the normal's height in the world, 0 to 1 in green, over the same magenta; 'facing': as how far it
  // faces the camera)
  const N = surface.mesh.material.normalNode;
  surface.mesh.material.emissiveNode = normals === 'facing' ? vec3(1, N.z.clamp(0, 1), 1) : normals ? vec3(1, cameraWorldMatrix.mul(vec4(N, 0)).y.clamp(0, 1), 1) : vec3(1, 0, 1);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(4, 4).rotateX(-Math.PI / 2), new THREE.MeshBasicNodeMaterial({ color: 0x0000ff }));
  const scene = new THREE.Scene(); scene.add(floor, surface.mesh);
  const own = renderer.getDrawingBufferSize, rt = new THREE.RenderTarget(W, H, { depthBuffer: true });
  renderer.getDrawingBufferSize = v => v.set(W, H);
  let px;
  const e = elev * Math.PI / 180;
  const cam = new THREE.PerspectiveCamera(fov, W / H, 0.05, 100); cam.position.set(0, dist * Math.sin(e), dist * Math.cos(e)); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
  try {
    surface.update(cam); renderer.setRenderTarget(rt); renderer.render(scene, cam); renderer.setRenderTarget(null);
    px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H);
  } finally { renderer.getDrawingBufferSize = own; }
  const wet = (x, y) => x >= 0 && y >= 0 && x < W && y < H && px[(y * W + x) * 4] > 128 && px[(y * W + x) * 4 + 2] > 128;
  let cx = 0, cy = 0, n = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (wet(x, y)) { cx += x; cy += y; n++; }
  cx /= n; cy /= n;
  const radii = [];
  for (let a = 0; a < 720; a++) { const t = a * Math.PI / 360, c = Math.cos(t), s = Math.sin(t); let r = 0; for (let q = 0; q < 600; q += 0.25) if (wet(Math.round(cx + c * q), Math.round(cy + s * q))) r = q; radii.push(r); }
  return { radii, n, cam, px, W, H, wet };
};
// how far the outline strays from itself smoothed over 8 degrees either side (px, root mean square; a perfectly drawn
// ellipse this size strays 0.39 px, from its pixels alone), and how often it jumps 2 px or more from one half degree to
// the next (a step: none on that ellipse)
const ragged = radii => { let s = 0; for (let i = 0; i < radii.length; i++) { let m = 0; for (let k = -16; k <= 16; k++) m += radii[(i + k + radii.length) % radii.length]; s += (radii[i] - m / 33) ** 2; } return Math.sqrt(s / radii.length); };
const steps = radii => radii.filter((r, i) => Math.abs(radii[(i + 1) % radii.length] - r) >= 2).length;

test('a puddle\'s outline, with edge, is a smooth curve: not the particles\' lattice, nor the mesh\'s cells in steps', { skip: gpuReason ?? false }, async t => {
  const plain = await puddle({ sink: 'auto' }), smooth = await puddle({ sink: 'auto', edge: { width: 0.009 } });
  const a = ragged(plain.radii), b = ragged(smooth.radii), sa = steps(plain.radii), sb = steps(smooth.radii);
  t.diagnostic(`outline strays ${a.toFixed(2)} px with ${sa} steps without edge, ${b.toFixed(2)} px with ${sb} with it (${plain.n} and ${smooth.n} pixels)`);
  // measured 2026-12-18: without edge 1.00 px and 33 steps (the mesh's cells, 4 px, cut whole at the outline); with it 0.62
  // px and 1 step
  assert.ok(b < 0.75, `with edge the outline strays ${b.toFixed(2)} px from a smooth curve`);
  assert.ok(sb <= 4, `with edge the outline has ${sb} steps of 2 px or more`);
  // (and it keeps its size: the outline is smoothed, not eaten away)
  assert.ok(Math.abs(smooth.n / plain.n - 1) < 0.06, `the puddle keeps its size: ${smooth.n} pixels against ${plain.n}`);
  // (nor is a rivulet one particle wide eaten away: the disc narrows round water that is thin all round)
  const r0 = await puddle({ sink: 'auto' }, { row: true }), r1 = await puddle({ sink: 'auto', edge: { width: 0.009 } }, { row: true });
  t.diagnostic(`a rivulet: ${r0.n} pixels without edge, ${r1.n} with it`);
  assert.ok(r1.n > r0.n * 0.6, `a rivulet one particle wide stays drawn: ${r1.n} pixels against ${r0.n}`);
});

test('a puddle on a floor, with floor, is drawn flat: its normals the floor\'s, not its particles\' bumps', { skip: gpuReason ?? false }, async t => {
  // (its particles at heights a particle's spacing apart, as a bake's spread water lies, seen from 6 degrees up)
  const view = { elev: 6, dist: 0.9, normals: true };
  const spread = async opts => {
    const r = await puddle({ sink: 'auto', ...opts }, view);
    let n = 0, s = 0, s2 = 0; for (let y = 0; y < r.H; y++) for (let x = 0; x < r.W; x++) if (r.wet(x, y)) { const g = r.px[(y * r.W + x) * 4 + 1] / 255; n++; s += g; s2 += g * g; }
    return { n, mean: s / n, sd: Math.sqrt(Math.max(s2 / n - (s / n) ** 2, 0)) };
  };
  const plain = await spread({}), flat = await spread({ floor: { y: 0, depth: 0.012 } });
  t.diagnostic(`normals' height: ${plain.mean.toFixed(2)} +- ${plain.sd.toFixed(2)} without floor, ${flat.mean.toFixed(2)} +- ${flat.sd.toFixed(2)} with it (${plain.n}, ${flat.n} pixels)`);
  assert.ok(flat.n > 1000, `the puddle is drawn: ${flat.n} pixels`);
  assert.ok(flat.mean > 0.97 && flat.sd < 0.05, `with floor its normals point up: ${flat.mean.toFixed(3)} +- ${flat.sd.toFixed(3)}`);
});

test('with floor, the edge rounds only the water lying on it: a column in the air keeps its silhouette\'s normals', { skip: gpuReason ?? false }, async t => {
  // (the share of the pixels drawn both ways whose normal, drawn as how far it faces the camera, the edge's lip turns by
  // more than 0.15: the edge with its lip against the same edge with none)
  const turned = async (shape, view) => {
    const floor = { y: 0, depth: 0.012 };
    const a = await puddle({ sink: 'auto', floor, edge: { width: 0.009, lip: 0 } }, { ...shape, ...view, normals: 'facing' }), b = await puddle({ sink: 'auto', floor, edge: { width: 0.009 } }, { ...shape, ...view, normals: 'facing' });
    let n = 0, off = 0; for (let y = 0; y < a.H; y++) for (let x = 0; x < a.W; x++) if (a.wet(x, y) && b.wet(x, y)) { n++; if (Math.abs(a.px[(y * a.W + x) * 4 + 1] - b.px[(y * a.W + x) * 4 + 1]) / 255 > 0.15) off++; }
    return { n, f: off / n };
  };
  const col = await turned({ column: true }, { elev: 2, dist: 1.8 }), pud = await turned({}, { elev: 20, dist: 0.9 });
  t.diagnostic(`normals turned by the lip: ${(col.f * 100).toFixed(2)} % of a column in the air (${col.n} pixels), ${(pud.f * 100).toFixed(2)} % of a puddle on the floor (${pud.n})`);
  assert.ok(col.n > 1000 && pud.n > 1000, `both are drawn: ${col.n} and ${pud.n} pixels`);
  assert.ok(col.f < 0.002, `the column's normals are its own: ${(col.f * 100).toFixed(2)} % turned`);
  // measured 2026-12-18: the lip turned 3.77 % of the column (its silhouette) and 1.74 % of the puddle; with floor
  // keeping it to the film, 0.00 % and 1.62 %
  assert.ok(pud.f > 0.008, `the puddle's edge still rounds: ${(pud.f * 100).toFixed(2)} % turned`);
});

test('a surface\'s passes hold no more than their channels: depth one, the smoothed depth and thickness two', { skip: gpuReason ?? false }, async t => {
  const THREE = await import('three/webgpu');
  const { instancedArray } = await import('three/tsl');
  const { createLiquidSurface } = await import('../../src/solvers/liquid-surface.js');
  const { renderer } = await getGpu();
  const src = { buffers: { pos: instancedArray(Float32Array.from([0, 0, 0, 1]), 'vec4') }, NP: 1, dx: 0.02 };
  const W = 1920, H = 1080, own = renderer.getDrawingBufferSize, before = renderer.info.memory.texturesSize;
  const surface = createLiquidSurface(renderer, src, { radius: 0.02, smooth: 0.06, scale: 0.75 });
  renderer.getDrawingBufferSize = v => v.set(W, H);
  try {
    const cam = new THREE.PerspectiveCamera(40, W / H, 0.05, 100); cam.position.set(0, 0, 1); cam.updateMatrixWorld();
    surface.update(cam);
  } finally { renderer.getDrawingBufferSize = own; }
  const mb = (renderer.info.memory.texturesSize - before) / 2 ** 20;
  const ch = rt => ({ [THREE.RedFormat]: 1, [THREE.RGFormat]: 2 }[rt.texture.format] ?? 4);
  t.diagnostic(`its passes at 1080p (1440 x 810): ${mb.toFixed(1)} MB; channels: depth ${ch(surface.targets.depth)}, thickness ${ch(surface.targets.thickness)}, smoothed ${ch(surface.targets.smoothed)}`);
  // measured 2026-12-18: 66.7 MB with every pass four channels (three 32-bit, one 16-bit, and the depth pass's depth buffer)
  assert.ok(mb < 40, `the passes hold ${mb.toFixed(1)} MB at 1080p`);
  assert.equal(ch(surface.targets.depth), 1);
  assert.equal(ch(surface.targets.smoothed), 2);
  assert.equal(ch(surface.targets.thickness), 2);
  // (and the thickness is still added up in its two channels: a particle in view leaves some)
  const tr = surface.targets.thickness, tp = await renderer.readRenderTargetPixelsAsync(tr, 0, 0, tr.width, tr.height);
  let most = 0; for (let i = 0; i < tp.length; i += 2) most = Math.max(most, Number(tp[i]));
  assert.ok(most > 0, 'the particle left no thickness');
});
