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
