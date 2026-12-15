// The materials for people (nodes/human) build without a GPU: skin with its scattering lighting model, cloth by each
// look (several garments in one mesh by a per-vertex index), hair, eyes, brows and teeth.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Texture } from 'three/webgpu';
import { attribute } from 'three/tsl';
import { skinMaterial, clothMaterial, hairMaterial, eyeMaterial, cardMaterial, teethMaterial, SkinNodeMaterial } from '../../src/nodes/human.js';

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
  // (the close-up model: its scattering by colour, its oily lobe, its relief; no wrap of the plain model)
  assert.ok(skin.profileNode && skin.oilNode && skin.oilRoughnessNode && skin.normalNode && skin.wrapNode === null && skin.specularIntensityNode);
  assert.equal(skin.setupLightingModel().constructor.name, 'SkinLightingModel');
  // (hands alone switch it on too; the plain skin stays as it was)
  assert.ok(skinMaterial({ map: tex, hands: attribute('hand', 'vec4') }).profileNode);
  const plain = skinMaterial({ map: tex, stubble: 0.5 });
  assert.ok(plain.wrapNode && !plain.profileNode && !plain.normalNode && plain.specularIntensity === 0.5);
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
