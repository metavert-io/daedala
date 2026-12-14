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
