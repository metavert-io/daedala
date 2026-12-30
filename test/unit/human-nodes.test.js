// The materials for people (nodes/human) build without a GPU: skin with its scattering lighting model, cloth by each
// look (several garments in one mesh by a per-vertex index), hair, eyes, brows and teeth. Drawn on the GPU (headless,
// skipped without one): the cloth's folds across triangles whose corners are in different folding regions.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { Texture } from 'three/webgpu';
import * as TSL from 'three/tsl';
const { attribute } = TSL;
import { skinMaterial, clothMaterial, hairMaterial, eyeMaterial, cardMaterial, teethMaterial, SkinNodeMaterial } from '../../src/nodes/human.js';
import { getGpu, closeGpu } from '../../src/host/gpu.js';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

test('materials for people build, each with its nodes', () => {
  const tex = new Texture();
  const skin = skinMaterial({ map: tex, tint: [1, 0.95, 0.9], stubble: 0.5 });
  assert.ok(skin instanceof SkinNodeMaterial && skin.colorNode && skin.roughnessNode && skin.wrapNode && skin.scatterColorNode);
  assert.equal(skin.setupLightingModel().constructor.name, 'SkinLightingModel');
  const cloth = clothMaterial({ map: tex, normalMap: tex, aoMap: tex, garment: attribute('garment', 'float'), uvScale: 2.2,
    looks: [{ look: 'canvas', tint: [0.5, 0.4, 0.3] }, { look: 'flannel', pattern: 'buffalo-red', tint: [0.6, 0.1, 0.1] }, { look: 'denim' }, { look: 'flannel', pattern: 'hunter', tint: [0.2, 0.3, 0.2] }] });
  assert.ok(cloth.colorNode && cloth.roughnessNode && cloth.sheenNode && cloth.normalMap === tex);
  for (const m of [hairMaterial({ map: tex }), eyeMaterial({ map: tex }), cardMaterial({ map: tex }), teethMaterial({ map: tex })]) assert.ok(m.colorNode);
  assert.ok(hairMaterial({ map: tex }).alphaTest > 0 && eyeMaterial({ map: tex }).alphaTest > 0);
});

test('a face, eyes, a cornea, a tongue and detailed cloth build their nodes', async () => {
  const { uniformArray } = await import('three/tsl');
  const { corneaMaterial, tongueMaterial, bumpNormal } = await import('../../src/nodes/human.js');
  const tex = new Texture();
  const face = { eyeL: [0.03, 1.75, 0.13], eyeR: [-0.03, 1.75, 0.13], half: 0.03, nose: [0, 1.71, 0.18], mouth: [0, 1.69, 0.166], mouthL: [0.025, 1.69, 0.154],
    mouthR: [-0.025, 1.69, 0.154], chin: [0, 1.65, 0.16], earL: [0.09, 1.75, 0.04], earR: [-0.09, 1.75, 0.04], brow: [0, 1.78, 0.145] };
  const skin = skinMaterial({ map: tex, face, age: 0.62, male: 1, stubble: 0.4 });
  // (the face's relief as a normal, its second specular lobe as a clear coat, its sheen map)
  assert.ok(skin.normalNode && skin.clearcoatNode && skin.clearcoatRoughnessNode && skin.specularIntensityNode && skin.roughnessNode);
  assert.ok(!skinMaterial({ map: tex }).normalNode);
  const eye = eyeMaterial({ map: tex, irises: [{ c: [0.7, 0.3], r: 0.07 }, { c: [0.3, 0.7], r: 0.07 }] });
  assert.ok(eye.roughnessNode && eye.colorNode);
  const cornea = corneaMaterial();
  assert.ok(cornea.transparent && cornea.depthWrite === false && cornea.roughness < 0.05);
  assert.ok(tongueMaterial({ map: tex }).colorNode && typeof bumpNormal === 'function');
  for (const role of ['lashes', 'brows']) { const c = cardMaterial({ map: tex, role }); assert.ok(c.transparent && c.depthWrite === false); }
  const cloth = clothMaterial({
    map: tex, normalMap: tex, garment: attribute('garment', 'float'), looks: [{ look: 'canvas' }, { look: 'flannel', pattern: 'hunter' }, { look: 'denim', procedural: true }],
    seams: attribute('seam', 'vec3'), wrinkles: { attr: attribute('wrinkle', 'vec4'), act: uniformArray(new Array(9).fill(0.5)) },
    body: { hipY: 1, kneeY: 0.52, ankleY: 0.09, waistY: 1.1, chestY: 1.4 }, wear: 0.8, dust: 0.9, knees: 0.5, inside: true,
    details: ['button', 'snap', 'rivet', 'patch', 'flap', 'loop', 'placket', 'fly'].map((kind, i) => ({ kind, at: [0.05 * i, 1.0, 0.12], size: [0.1, 0.12], garment: i % 3 })),
  });
  assert.ok(cloth.normalNode && cloth.metalnessNode && cloth.side === 2);
  // (plain cloth with no options still uses its normal map as before)
  const plain = clothMaterial({ map: tex, normalMap: tex, looks: [{ look: 'felt' }] });
  assert.ok(!plain.normalNode && plain.normalMap === tex);
});

test('close up: scattered skin with hands, beard and marks; strand-lit hair with a hang; the eye\'s white; designed seams', async () => {
  const { uniformArray, uniform } = await import('three/tsl');
  const { Matrix4, Vector3 } = await import('three/webgpu');
  const { HairNodeMaterial } = await import('../../src/nodes/human.js');
  const tex = new Texture();
  const face = { eyeL: [0.03, 1.75, 0.13], eyeR: [-0.03, 1.75, 0.13], half: 0.03, nose: [0, 1.71, 0.18], mouth: [0, 1.69, 0.166], mouthL: [0.025, 1.69, 0.154],
    mouthR: [-0.025, 1.69, 0.154], chin: [0, 1.65, 0.16], earL: [0.075, 1.73, 0.04], earR: [-0.075, 1.73, 0.04], brow: [0, 1.78, 0.145] };
  const skin = skinMaterial({ map: tex, face, age: 0.62, male: 1, subsurface: true, freckles: 0.3, marks: [{ at: [0.04, 1.7, 0.14], r: 0.0014 }, { at: [0, 1.8, 0.14], kind: 'spot' }],
    beard: { amount: 1, length: 0.0013 }, hands: attribute('hand', 'vec4'), thin: attribute('thin', 'float') });
  // (the close-up model: its pre-integrated scattering, its sharper lobe, its relief; no wrap of the plain model)
  assert.ok(skin.scatterTable && skin.oilNode && skin.oilRoughnessNode && skin.normalNode && skin.wrapNode === null && skin.specularIntensityNode);
  assert.equal(skin.setupLightingModel().constructor.name, 'SkinLightingModel');
  // (hands alone switch it on too; the plain skin stays as it was)
  assert.ok(skinMaterial({ map: tex, hands: attribute('hand', 'vec4') }).scatterTable);
  const plain = skinMaterial({ map: tex, stubble: 0.5 });
  assert.ok(plain.wrapNode && !plain.scatterTable && !plain.normalNode && plain.specularIntensity === 0.5);
  for (const debug of ['beard', 'hands', 'pores', 'regions']) assert.ok(skinMaterial({ map: tex, face, subsurface: true, beard: { amount: 1 }, hands: attribute('hand', 'vec4'), debug }).colorNode);
  // hair lit along its strands, twice (cut out, then blended), a ponytail carried and turned to hang
  void uniform; void Matrix4; void Vector3;
  const cut = hairMaterial({ map: tex, tangents: true, along: attribute('along', 'float'), alphaTest: 0.72 }), soft = hairMaterial({ map: tex, tangents: true, soft: true });
  assert.ok(cut instanceof HairNodeMaterial && cut.setupLightingModel().constructor.name === 'HairLightingModel' && !cut.positionNode && cut.alphaTest === 0.72);
  assert.ok(soft.transparent && soft.depthWrite === false && !soft.positionNode);
  assert.ok(!(hairMaterial({ map: tex }) instanceof HairNodeMaterial));
  assert.ok(eyeMaterial({ map: tex, irises: [{ c: [0.7, 0.3], r: 0.07 }, { c: [0.3, 0.7], r: 0.07 }], sclera: true }).colorNode);
  // cloth stitched at designed seams, with per-look thread and rows, a hat's stain, eyelets on a curved surface
  const cloth = clothMaterial({
    map: null, garment: attribute('garment', 'float'), uvScale: 1, seams: attribute('seam', 'vec4'), seamStyle: 'designed',
    looks: [{ look: 'felt', matted: true, hem: false }, { look: 'twill', edgeRows: { count: 8, spacing: 0.0065, first: 0.005 }, thread: [0.3, 0.3, 0.25] }, { look: 'denim', procedural: true, rowGap: [0.004, 0.01], hem: { fold: 0.02, stitch: 0.015 } }],
    wrinkles: { attr: attribute('wrinkle', 'vec4'), act: uniformArray(new Array(9).fill(0.4)) },
    body: { hipY: 1, kneeY: 0.52, ankleY: 0.09, waistY: 1.1, chestY: 1.4, hipX: 0.1, crotchY: 0.93 }, wear: 0.8,
    stain: { attr: attribute('stain', 'float'), amount: 0.9 }, ao: attribute('ao', 'float'),
    details: [{ kind: 'eyelet', at: [0, 1.85, 0.05], normal: [0, 0.8, 0.6], r: 0.0027, garment: 1 }, { kind: 'snap', at: [0, 1.7, -0.1], normal: [0, 0, -1] }],
    shadowOffset: 0.006, shadowLift: 0.2,
  });
  assert.ok(cloth.receivedShadowNode);
  assert.ok(cloth.normalNode && cloth.colorNode && cloth.roughnessNode && cloth.receivedShadowPositionNode);
  assert.ok(!clothMaterial({ looks: [{ look: 'felt' }] }).receivedShadowPositionNode);
});

test('cloth reads its seams and edges at the pixel from a seam map when given one', () => {
  const tex = new Texture(), sm = new Texture();
  // (is this texture read anywhere in the node graph)
  const reads = (node, t) => { const seen = new Set(), walk = n => { if (!n || seen.has(n)) return false; seen.add(n); if (n.isTextureNode && n.value === t) return true; return (n.getChildren?.() ?? []).some(walk); }; return walk(node); };
  const opts = { map: tex, normalMap: tex, uvScale: 2.5, seams: attribute('seam', 'vec4'), seamStyle: 'designed', wear: 0.8, looks: [{ look: 'canvas' }] };
  const withMap = clothMaterial({ ...opts, seamMap: { map: sm, seam: 0.02, edge: 0.032, below: 0.004, texel: 0.0013 } });
  assert.ok(reads(withMap.colorNode, sm) && reads(withMap.normalNode, sm), 'the colour and the relief from the map');
  const without = clothMaterial(opts);
  assert.ok(!reads(without.colorNode, sm) && !reads(without.normalNode, sm) && without.colorNode && without.normalNode);
  // (the map is for designed seams; without seams it is not read)
  assert.ok(!reads(clothMaterial({ map: tex, seamMap: { map: sm }, looks: [{ look: 'canvas' }] }).colorNode, sm));
});

// A strip of cloth 16 x 8 cm seen square on, its columns of corners in the waist's folding region and, between them, in
// none or a hip's (as where a jacket's hem meets the top of the trousers): every triangle has corners in two regions.
// Seated: the hips and the waist bent, the elbows, knees and shoulders straight. `along` runs on smoothly across the
// regions, or is measured in each from its own joint (0 in none) as a garment's has it; or the whole strip is the waist's
const FOLD_COLUMNS = { mixed: [9, 0, 9, 5, 9, 6, 9, 0, 9], waist: [9, 9, 9, 9, 9, 9, 9, 9, 9] }, SEATED = [0, 0, 0, 0, 1, 1, 0, 0, 1];
const ALONG = { smooth: x => x, ownJoint: (x, r) => (r === 9 ? -0.09 + x * 0.2 : r === 0 ? 0 : 0.04 + x * 0.3) };
// (the strip's normal drawn on the GPU: how many pixels tilt, how far, how much it turns from one pixel to the next)
async function drawFolds({ THREE, renderer }, columns, alongOf) {
  const W = 192, H = 96, geo = new THREE.PlaneGeometry(0.16, 0.08, columns.length - 1, 1), P = geo.attributes.position, wr = new Float32Array(P.count * 4);
  for (let v = 0; v < P.count; v++) {
    const x = P.getX(v), r = columns[Math.round((x + 0.08) / 0.02)];
    wr.set([r, r ? 1 : 0, alongOf(x, r), 1], v * 4);   // [region, weight, along the limb (m), side: +1 where it folds]
  }
  geo.setAttribute('wrinkle', new THREE.BufferAttribute(wr, 4));
  const cloth = clothMaterial({ looks: [{ look: 'felt' }], wrinkles: { attr: attribute('wrinkle', 'vec4'), act: TSL.uniformArray(SEATED, 'float') } });
  const m = new THREE.MeshBasicNodeMaterial(); m.colorNode = TSL.vec4(cloth.normalNode.mul(0.5).add(0.5), 1);
  const scene = new THREE.Scene(); scene.add(new THREE.Mesh(geo, m));
  const cam = new THREE.OrthographicCamera(-0.08, 0.08, 0.04, -0.04, 0.1, 2); cam.position.set(0, 0, 1); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
  const rt = new THREE.RenderTarget(W, H, { type: THREE.FloatType });
  renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(null);
  const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H); rt.dispose(); m.dispose(); geo.dispose();
  const N = i => { const v = [px[i * 4] * 2 - 1, px[i * 4 + 1] * 2 - 1, px[i * 4 + 2] * 2 - 1], l = Math.hypot(...v) || 1; return v.map(x => x / l); };
  const s = { drawn: 0, tilted: 0, steep: 0, least: 1, turn: 0 };
  for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 3; x++) {
    const i = y * W + x; if (px[i * 4 + 3] < 0.5) continue;
    const a = N(i), b = N(i + 1); s.drawn++;
    if (a[2] < 0.995) s.tilted++; if (a[2] < 0.5) s.steep++; s.least = Math.min(s.least, a[2]);
    s.turn = Math.max(s.turn, Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])) * 180 / Math.PI);
  }
  return s;
}

// (every way from these nodes to the wrinkle attribute: which of its components, and whether through a vertex-stage value)
function wrinkleReads(roots) {
  const out = [], seen = new Set();
  const walk = (n, parent, inVertex) => {
    if (!n || typeof n !== 'object') return;
    if (typeof n.getAttributeName === 'function' && n.getAttributeName() === 'wrinkle') { out.push({ components: parent?.components ?? 'xyzw', inVertex }); return; }
    const key = `${n.uuid}|${inVertex}`; if (seen.has(key)) return; seen.add(key);
    for (const c of n.getChildren?.() ?? []) walk(c, n, inVertex || n.isVaryingNode === true);
  };
  for (const r of roots) walk(r, null, false);
  return out;
}

test('cloth reads a fold\'s region only per vertex, so a triangle blends the bends of its corners\' regions as values', () => {
  const cloth = clothMaterial({ looks: [{ look: 'denim', procedural: true }, { look: 'canvas' }], garment: attribute('garment', 'float'),
    wrinkles: { attr: attribute('wrinkle', 'vec4'), act: TSL.uniformArray(SEATED, 'float') }, body: { hipY: 1, kneeY: 0.52, ankleY: 0.09, waistY: 1.1, chestY: 1.4, hipX: 0.1, crotchY: 0.93 }, wear: 0.8 });
  const reads = wrinkleReads([cloth.colorNode, cloth.normalNode]);
  assert.ok(reads.some(r => !r.inVertex) && reads.some(r => r.inVertex), 'the folds read the attribute per pixel (along, side) and per vertex (the region)');
  // (the region is the attribute's x: an index, meaningless between two corners' values)
  assert.ok(!reads.some(r => !r.inVertex && /x/.test(r.components)), 'the region is not read per pixel');
});

gpuTest('cloth folds stay smooth across triangles whose corners are in different folding regions', async () => {
  // the folds tilt the normal by up to ~45 deg and turn it gradually from pixel to pixel; a region's index blended across a
  // triangle makes the bend jump inside it, and the normal with it, turned near edge-on (black on a lit cloth)
  const s = await drawFolds(gpu, FOLD_COLUMNS.mixed, ALONG.smooth);
  assert.ok(s.drawn > 192 * 96 * 0.9 && s.tilted > s.drawn * 0.3, `the strip and its folds drawn (${s.drawn} pixels, ${s.tilted} tilted)`);
  assert.equal(s.steep, 0, `${s.steep} pixels with the normal tilted past 60 deg (the least facing: ${s.least.toFixed(3)})`);
  assert.ok(s.turn < 50, `the normal turns up to ${s.turn.toFixed(1)} deg from one pixel to the next`);
  // `along` measured in each region from its own joint: the phase runs several waves across each triangle, and its folds
  // fade there instead of drawing stripes a pixel or two wide
  const r = await drawFolds(gpu, FOLD_COLUMNS.mixed, ALONG.ownJoint);
  assert.equal(r.steep, 0, `measured from each joint: ${r.steep} pixels tilted past 60 deg (the least facing: ${r.least.toFixed(3)})`);
  assert.ok(r.turn < 50, `measured from each joint: the normal turns up to ${r.turn.toFixed(1)} deg from one pixel to the next`);
  // (within one region nothing fades: the folds are drawn over most of the strip)
  const w = await drawFolds(gpu, FOLD_COLUMNS.waist, ALONG.smooth);
  assert.ok(w.tilted > w.drawn * 0.8 && w.steep === 0, `one region: ${w.tilted} of ${w.drawn} pixels tilted, ${w.steep} past 60 deg`);
});

test('wet skin, hair and the surf garments (neoprene, lycra, boardshorts) build; dry, nothing changes', () => {
  const tex = new Texture();
  // a film of water over the skin: a clear coat where there was none
  const dry = skinMaterial({ map: tex }), wet = skinMaterial({ map: tex, wet: 1 });
  assert.ok(!dry.clearcoatNode && wet.clearcoatNode && wet.clearcoatRoughnessNode);
  // wet: 0 is the material as before (the option is opt-in)
  const zero = skinMaterial({ map: tex, wet: 0 });
  assert.equal(!!zero.clearcoatNode, !!dry.clearcoatNode);
  // hair soaked darker and glossier
  const hd = hairMaterial({ map: tex }), hw = hairMaterial({ map: tex, wet: 1 });
  assert.ok(hw.roughness < hd.roughness);
  // the garments: each look builds its colour, roughness, sheen and relief; wet ones a film of water
  const suits = clothMaterial({ looks: [{ look: 'neoprene', tint: [0.03, 0.03, 0.04], accent: [0.1, 0.4, 0.5], accentX: [0.12, 0.15], wet: 1 }, { look: 'lycra', tint: [0.7, 0.2, 0.1], wet: 1 }, { look: 'boardshort', tint: [0.1, 0.2, 0.3], stripes: [[0.15, 0.17]], wet: 0.8 }], garment: attribute('garment', 'float') });
  assert.ok(suits.colorNode && suits.roughnessNode && suits.sheenNode && suits.normalNode && suits.clearcoatNode);
  const dryCloth = clothMaterial({ looks: [{ look: 'boardshort', tint: [0.1, 0.2, 0.3] }] });
  assert.ok(!dryCloth.clearcoatNode);
  // a knit's own gloss is measured, far under a smooth plastic's; a suit's bare rubber keeps a full one; folds build
  assert.ok(suits.specularIntensityNode);
  assert.ok(!clothMaterial({ looks: [{ look: 'neoprene', skin: 'smooth' }] }).specularIntensityNode);
  assert.ok(clothMaterial({ looks: [{ look: 'boardshort', folds: 0.005 }, { look: 'neoprene', folds: 0.002 }], garment: attribute('garment', 'float') }).normalNode);
});

test('folds alone give a cloth its relief, whatever its look', () => {
  assert.ok(!clothMaterial({ looks: [{ look: 'felt' }] }).normalNode);
  for (const look of [{ look: 'felt', folds: 0.002 }, { tint: [0.4, 0.4, 0.4], folds: 0.002 }]) assert.ok(clothMaterial({ looks: [look] }).normalNode, JSON.stringify(look));
});

gpuTest("neoprene: a panel of the accent between accentY's heights, beside one between accentX's distances from the midline", async () => {
  const THREE = await import('three/webgpu'), { renderer } = gpu, W = 64, black = [0.01, 0.01, 0.01], accent = [0, 1, 0];
  const at = async L => {
    const cloth = clothMaterial({ looks: [{ look: 'neoprene', skin: 'smooth', tint: black, accent, ...L }] }), m = new THREE.MeshBasicNodeMaterial(); m.colorNode = cloth.colorNode;
    const scene = new THREE.Scene(), cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10), rt = new THREE.RenderTarget(W, W, { type: THREE.FloatType }); scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), m)); cam.position.z = 5; cam.updateMatrixWorld();
    renderer.setRenderTarget(rt); renderer.render(scene, cam); renderer.setRenderTarget(null); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, W); rt.dispose();
    return (x, y) => px[(Math.floor((1 - y) / 2 * W) * W + Math.floor((x + 1) / 2 * W)) * 4 + 1] > 0.5;
  };
  const band = await at({ accentY: [0.2, 0.6] }), both = await at({ accentY: [0.2, 0.6], accentX: [0.7, 0.9] });
  assert.deepEqual([band(0, 0.4), band(0, 0), band(0, 0.8), band(0.8, -0.5)], [true, false, false, false]); assert.deepEqual([both(0, 0.4), both(0, 0), both(0.8, -0.5), both(-0.8, -0.5)], [true, false, true, true]);
});
