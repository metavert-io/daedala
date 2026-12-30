// Wear for hard surfaces (daedala/nodes/wear): chipped edges, grime, dust, smudges and roughness breakup, in the
// material's own shader.
// - Without a GPU: wear and wearMasks build their nodes onto a node material (every kind, both spaces, the relief), and
//   options they cannot use are refused with what was wrong.
// - Drawn: the curvature from the screen derivatives is metric: 1/r on spheres of radius 4 mm, 2 cm and 1 m, seen near
//   and far (within 12 %), positive on them and negative inside a hollow (a sphere turned inside out: concave); so the edge mask is on for a 4 mm round and
//   off for a 1 m one, and the cavity mask on only inside. Dust settles only where the normal looks up. Every layer at
//   amount 0 is nothing. The same seed draws the same wear twice, bit for bit; another seed draws another. Scuffs lie only
//   in the hands' band of world heights and grime at the base only near the floor (none of either without them).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three/webgpu';
import { vec4, float, positionWorld } from 'three/tsl';
import { getGpu, closeGpu } from '../../src/host/gpu.js';
import { wear, wearMasks, WEAR_KINDS } from '../../src/nodes/wear.js';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

const W = 48;
// draw meshes with a basic material whose colour is the given vec4 node; return the covered pixels' rgba
async function draw(objects, cam, colour, { side = THREE.FrontSide } = {}) {
  const scene = new THREE.Scene(), mat = new THREE.MeshBasicNodeMaterial({ side });
  mat.colorNode = colour; mat.outputNode = null;
  for (const o of objects) { o.material = mat; scene.add(o); }
  const rt = new THREE.RenderTarget(W, W, { type: THREE.FloatType, depthBuffer: true });
  gpu.renderer.setRenderTarget(rt); gpu.renderer.setClearColor(0x000000, 0); gpu.renderer.clear(); gpu.renderer.render(scene, cam); gpu.renderer.setRenderTarget(null);
  const px = await gpu.renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, W);
  rt.dispose(); mat.dispose();
  const out = [];
  for (let i = 0; i < W * W; i++) if (px[i * 4 + 3] > 0.5) out.push([px[i * 4], px[i * 4 + 1], px[i * 4 + 2], i]);
  return out;
}
const camera = (eye, look = [0, 0, 0], fov = 40, near = null) => {
  const d = Math.hypot(eye[0] - look[0], eye[1] - look[1], eye[2] - look[2]);
  const c = new THREE.PerspectiveCamera(fov, 1, near ?? d * 0.05, d * 20); c.position.set(...eye); c.lookAt(...look); c.updateMatrixWorld(); return c;
};
const sphere = r => new THREE.Mesh(new THREE.SphereGeometry(r, 96, 48));
// a hollow: a sphere turned inside out (normals inward, faces wound to face the middle), its inside a concave surface
const hollow = r => {
  const g = new THREE.SphereGeometry(r, 96, 48), N = g.attributes.normal, I = g.index.array;
  for (let i = 0; i < N.array.length; i++) N.array[i] = -N.array[i];
  for (let k = 0; k < I.length; k += 3) { const t = I[k]; I[k] = I[k + 2]; I[k + 2] = t; }
  return new THREE.Mesh(g);
};
const median = a => { const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
// (the middle of a sphere seen square on: pixels within half its radius of the view's centre)
const middle = (px, frac = 0.5) => px.filter(p => { const x = (p[3] % W) - W / 2 + 0.5, y = Math.floor(p[3] / W) - W / 2 + 0.5; return Math.hypot(x, y) < W * frac / 2; });

test('wear and wearMasks build their nodes; options they cannot use are refused', () => {
  for (const kind of WEAR_KINDS) for (const space of ['world', 'object']) {
    const m = new THREE.MeshStandardNodeMaterial({ color: 0x336699, roughness: 0.4 });
    assert.equal(wear(m, { kind, space, seed: 3, relief: 0.0001 }), m);
    for (const k of ['colorNode', 'roughnessNode', 'metalnessNode']) assert.ok(m[k]?.isNode, `${kind} ${space}: ${k}`);
    if (kind === 'paint') assert.ok(m.normalNode?.isNode, 'the relief sets a normal');
  }
  const k = wearMasks({ edge: float(0.2), cavity: 0.1, amount: { dust: 0 } });
  for (const n of ['curvature', 'edge', 'chip', 'bare', 'cavity', 'dust', 'smudge', 'breakup', 'scuff', 'scratch', 'base']) assert.ok(k[n]?.isNode, n);
  assert.ok(wear(new THREE.MeshStandardNodeMaterial(), { hands: [0.8, 1.5], floor: { y: 0, reach: 0.25 } }).colorNode?.isNode, 'hands and floor');
  const m = new THREE.MeshStandardNodeMaterial();
  assert.throws(() => wear({}, {}), /wear: give a node material/);
  assert.throws(() => wear(m, { kind: 'gold' }), /kind must be one of 'paint', 'metal', 'chrome', 'anodised', 'rubber'/);
  assert.throws(() => wear(m, { space: 'view' }), /space must be 'world' or 'object'/);
  assert.throws(() => wear(m, { amount: { rust: 0.5 } }), /amount has no layer 'rust'/);
  assert.throws(() => wear(m, { amount: { dust: 2 } }), /amount.dust must be a number from 0 to 1/);
  assert.throws(() => wearMasks({ edgeRadius: 0 }), /edgeRadius must be above 0/);
  assert.throws(() => wearMasks({ seed: 'a' }), /seed must be a finite number/);
  assert.throws(() => wearMasks({ hands: [1.5, 0.8] }), /hands must be \[lo, hi\], world heights in m with lo below hi/);
  assert.throws(() => wearMasks({ hands: 1 }), /hands must be \[lo, hi\]/);
  assert.throws(() => wearMasks({ floor: 'ground' }), /floor must be a world height \(m\) or \{ y, reach \}/);
  assert.throws(() => wearMasks({ floor: { y: 0, reach: 0 } }), /with reach above 0/);
  assert.throws(() => wear(m, { amount: { scuff: 1.5 } }), /amount.scuff must be a number from 0 to 1/);
});

gpuTest('the curvature is metric: 1/r on spheres of 4 mm, 2 cm and 1 m, near and far; negative inside', async () => {
  for (const r of [0.004, 0.02, 1]) for (const d of [3, 9]) {
    const k = wearMasks({});
    // (written as k r / 4 + 0.5: the target keeps 0..1)
    const px = middle(await draw([sphere(r)], camera([0, 0, r * d]), vec4(k.curvature.mul(r * 0.25).add(0.5), 0, 0, 1)));
    assert.ok(px.length > 50, `r ${r}, ${d} radii off: covered`);
    const med = (median(px.map(p => p[0])) - 0.5) * 4;
    assert.ok(Math.abs(med - 1) < 0.12, `r ${r} at ${d} radii: curvature x r ${med.toFixed(3)} (want 1)`);
  }
  // inside a hollow, seen from its middle: concave
  const k = wearMasks({});
  const px = middle(await draw([hollow(0.02)], camera([0, 0, 0.002], [0, 0, -1], 40, 0.0002), vec4(k.curvature.mul(0.02 * 0.25).add(0.5), 0, 0, 1)), 0.6);
  const med = (median(px.map(p => p[0])) - 0.5) * 4;
  assert.ok(Math.abs(med + 1) < 0.12, `inside: curvature x r ${med.toFixed(3)} (want -1)`);
});

gpuTest('edges and cavities by curvature: a 4 mm round is an edge and a 1 m one is not; the cavity mask only inside', async () => {
  const k = wearMasks({ edgeRadius: 0.012, amount: { grime: 1 } });
  const small = middle(await draw([sphere(0.004)], camera([0, 0, 0.02]), vec4(k.edge, k.cavity, 0, 1)));
  const big = middle(await draw([sphere(1)], camera([0, 0, 4]), vec4(k.edge, k.cavity, 0, 1)));
  assert.ok(small.every(p => p[0] > 0.99), `4 mm: edge ${Math.min(...small.map(p => p[0]))}`);
  assert.ok(big.every(p => p[0] === 0 && p[1] === 0), '1 m: no edge, no cavity');
  assert.ok(small.every(p => p[1] === 0), 'convex: no cavity');
  const inside = middle(await draw([hollow(0.004)], camera([0, 0, 0.0005], [0, 0, -1], 40, 0.00005), vec4(k.edge, k.cavity, 0, 1)), 0.6);
  assert.ok(inside.every(p => p[0] === 0) && inside.some(p => p[1] > 0.3), 'concave: cavity, no edge');
});

gpuTest('dust settles only where the normal looks up; amounts of 0 draw nothing', async () => {
  const k = wearMasks({ amount: { dust: 1 } });
  const top = await draw([sphere(1)], camera([0, 6, 0.001]), vec4(k.dust, 0, 0, 1));
  const bottom = await draw([sphere(1)], camera([0, -6, 0.001]), vec4(k.dust, 0, 0, 1));
  assert.ok(top.some(p => p[0] > 0.3), 'dust on top');
  // (seen from below, only the faces looking down: none within the middle third)
  assert.ok(middle(bottom, 0.6).every(p => p[0] === 0), 'no dust underneath');
  const none = wearMasks({ amount: { edge: 0, grime: 0, dust: 0, smudge: 0, breakup: 0 } });
  for (const [r, d] of [[0.004, 5], [1, 4]]) {
    const px = await draw([sphere(r)], camera([0, r * d * 0.5, r * d]), vec4(none.chip.add(none.bare).add(none.cavity), none.dust.add(none.smudge), none.breakup, 1));
    assert.ok(px.every(p => p[0] === 0 && p[1] === 0 && p[2] === 0), `amounts 0, r ${r}: nothing`);
  }
});

gpuTest('the same seed draws the same wear twice, bit for bit; another seed another', async () => {
  const masks = seed => { const k = wearMasks({ seed, amount: { edge: 1, dust: 1, smudge: 1 } }); return vec4(k.chip.add(k.bare), k.dust, k.smudge.add(k.breakup), 1); };
  const cam = camera([0.01, 0.012, 0.02]);
  const a = await draw([sphere(0.008)], cam, masks(1)), b = await draw([sphere(0.008)], cam, masks(1)), c = await draw([sphere(0.008)], cam, masks(2));
  assert.equal(a.length, b.length);
  assert.ok(a.every((p, i) => p[0] === b[i][0] && p[1] === b[i][1] && p[2] === b[i][2]), 'seed 1 twice: identical');
  assert.ok(a.some((p, i) => p[0] !== c[i][0] || p[1] !== c[i][1] || p[2] !== c[i][2]), 'seeds 1 and 2 differ');
});

gpuTest('scuffs lie in the hands\' band of world heights, grime at the base near the floor; neither without them', async () => {
  // a wall 2 m wide and 2 m tall standing on the floor (y 0), seen square on; blue: each pixel's own height / 2
  const wall = () => { const g = new THREE.Mesh(new THREE.PlaneGeometry(2, 2, 8, 8)); g.position.set(0, 1, 0); g.updateMatrixWorld(); return g; };
  const cam = new THREE.OrthographicCamera(-1.05, 1.05, 2.05, -0.05, 0.1, 10); cam.position.set(0, 0, 5); cam.updateMatrixWorld();
  const k = wearMasks({ hands: [0.9, 1.4], floor: { y: 0, reach: 0.3 } });
  const px = (await draw([wall()], cam, vec4(k.scuff, k.base, positionWorld.y.mul(0.5), 1))).map(p => ({ scuff: p[0], base: p[1], y: p[2] * 2 }));
  assert.ok(px.length > 1500, 'covered');
  const inBand = px.filter(p => p.y > 0.95 && p.y < 1.35), outBand = px.filter(p => p.y < 0.9 - 0.13 || p.y > 1.4 + 0.13);
  assert.ok(inBand.some(p => p.scuff > 0.2), `scuffs at hand height (max ${Math.max(...inBand.map(p => p.scuff)).toFixed(3)})`);
  assert.ok(outBand.every(p => p.scuff === 0), 'no scuffs above or below the band');
  const low = px.filter(p => p.y < 0.08), high = px.filter(p => p.y > 0.3 * 1.4 + 0.02);
  assert.ok(low.some(p => p.base > 0.2), `grime at the base (max ${Math.max(...low.map(p => p.base)).toFixed(3)})`);
  assert.ok(high.every(p => p.base === 0), 'no grime above its reach');
  const none = wearMasks({});
  const plain = await draw([wall()], cam, vec4(none.scuff, none.base, none.scratch, 1));
  assert.ok(plain.every(p => p[0] === 0 && p[1] === 0 && p[2] === 0), 'without hands and floor: none');
});

gpuTest('a material with maps keeps them under the wear', async () => {
  // (a blue-green map, a rough one with 0.8 in green and 0.6 in blue: the material's own 0.5 rough and 1 metal times them)
  const map = px => { const t = new THREE.DataTexture(new Uint8Array(px), 1, 1); t.needsUpdate = true; return t; };
  const m = new THREE.MeshStandardNodeMaterial({ map: map([51, 102, 204, 255]), roughnessMap: map([0, 204, 0, 255]), metalnessMap: map([0, 0, 153, 255]), roughness: 0.5, metalness: 1 });
  m.color.setRGB(1, 0.5, 1);
  wear(m, { kind: 'metal', amount: { edge: 0, grime: 0, dust: 0, smudge: 0, breakup: 0 } });
  const show = async (node, m) => {
    const scene = new THREE.Scene(), o = sphere(1); m.fragmentNode = node; m.needsUpdate = true; o.material = m; scene.add(o);
    const rt = new THREE.RenderTarget(W, W, { type: THREE.FloatType, depthBuffer: true });
    gpu.renderer.setRenderTarget(rt); gpu.renderer.setClearColor(0x000000, 0); gpu.renderer.clear(); gpu.renderer.render(scene, camera([0, 0, 4])); gpu.renderer.setRenderTarget(null);
    const px = await gpu.renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, W), at = (W / 2 * W + W / 2) * 4; rt.dispose(); return Array.from(px.slice(at, at + 4));
  };
  const near = (a, b, what) => b.forEach((x, i) => assert.ok(Math.abs(a[i] - x) < 0.01, `${what}: ${a} for ${b}`));
  near(await show(vec4(m.colorNode.rgb, 1), m), [0.2, 0.2, 0.8], 'colour');
  near(await show(vec4(m.roughnessNode, m.metalnessNode, 0, 1), m), [0.4, 0.6], 'roughness and metalness');
  // chipped paint's relief stands on the material's own normal or bump map
  const ramp = new THREE.DataTexture(new Uint8Array(Array.from({ length: 64 * 4 }, (_, i) => (i % 4 === 3 ? 255 : (i >> 2) * 4))), 64, 1); ramp.magFilter = THREE.LinearFilter; ramp.needsUpdate = true;
  const normal = maps => { const p = new THREE.MeshStandardNodeMaterial(maps); wear(p, { kind: 'paint', relief: 1e-4 }); return show(vec4(p.normalNode.mul(0.5).add(0.5), 1), p); };
  const plain = await normal({});
  for (const [what, maps] of [['normal map', { normalMap: map([200, 128, 220, 255]) }], ['bump map', { bumpMap: ramp, bumpScale: 5 }]]) {
    const n = await normal(maps); assert.ok(Math.hypot(n[0] - plain[0], n[1] - plain[1], n[2] - plain[2]) > 0.02, `${what}: ${n} beside ${plain}`);
  }
});
