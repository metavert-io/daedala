// daedala/nodes/palms: a coconut palm's geometry from a seed (the same seed the same palm; heights, fronds and leaflets
// within the ranges asked; leaning toward -z; every part tagged) and its material.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { palmGeometry, palmMaterial, PALM_DEFAULTS } from '../../src/nodes/palms.js';
import { uniform } from 'three/tsl';
import * as THREE from 'three/webgpu';

const counts = g => { const k = g.attributes.kind.array, c = [0, 0, 0, 0]; for (const v of k) c[v]++; return c; };

test('a seed makes the same palm, another seed another', () => {
  const a = palmGeometry(7), b = palmGeometry(7), c = palmGeometry(8);
  assert.deepEqual([...a.geometry.attributes.position.array.slice(0, 300)], [...b.geometry.attributes.position.array.slice(0, 300)]);
  assert.equal(a.geometry.index.count, b.geometry.index.count);
  assert.notEqual(a.height, c.height);
});

test('the palm stands within the ranges asked: height, fronds, leaflets, coconuts, foot at the origin, leaning toward -z', () => {
  for (let seed = 1; seed <= 12; seed++) {
    const { geometry: g, height: H, crown } = palmGeometry(seed);
    assert.ok(H >= PALM_DEFAULTS.height[0] && H <= PALM_DEFAULTS.height[1], `height ${H}`);
    g.computeBoundingBox();
    const bb = g.boundingBox;
    assert.ok(Math.abs(bb.min.y) < 0.3, `the foot at the ground (${bb.min.y})`);
    assert.ok(bb.max.y > H && bb.max.y < H + 4, `the crown's top ${bb.max.y} over a ${H} m trunk`);
    assert.ok(crown[2] < -PALM_DEFAULTS.lean[0] * H * 0.5, `leaning toward -z: crown at z ${crown[2]}`);
    const W = g.attributes.wind.array, fronds = new Set();
    for (let i = 0; i < W.length; i += 4) if (W[i + 1] > 0 || W[i + 2] > 0) fronds.add(W[i + 3]);
    assert.ok(fronds.size >= PALM_DEFAULTS.fronds[0] && fronds.size <= PALM_DEFAULTS.fronds[1] + PALM_DEFAULTS.dead, `${fronds.size} fronds`);
    const [trunk, leaf, dead, nut] = counts(g);
    assert.ok(trunk > 0 && leaf > 0 && dead > 0 && nut > 0, `every part: ${[trunk, leaf, dead, nut]}`);
    // (each leaflet a strip of 2 segments, 6 vertices: pairs x 2 x 6 per living frond, at least)
    assert.ok(leaf >= PALM_DEFAULTS.fronds[0] * PALM_DEFAULTS.leaflets * 2 * 6, `${leaf} leaf vertices`);
    const P = g.attributes.position.array; for (const v of P) assert.ok(Number.isFinite(v));
  }
});

test('options change it: a short, upright palm with few fronds', () => {
  const { geometry: g, height: H, crown } = palmGeometry(3, { height: [4, 4], lean: [0, 0], fronds: [10, 10], dead: 0, leaflets: 20, coconuts: [0, 0] });
  assert.equal(H, 4);
  assert.ok(Math.abs(crown[2]) < 0.2, `upright: ${crown[2]}`);
  const [, , dead, nut] = counts(g);
  assert.equal(dead, 0); assert.equal(nut, 0);
});

test('the material builds with the wind, the sun and the time as uniforms', () => {
  const m = palmMaterial({ wind: uniform(new THREE.Vector3(0, 0, -7)), sunDir: uniform(new THREE.Vector3(-0.9, 0.2, -0.3)), sunIrradiance: uniform(new THREE.Color(3, 2, 1)), time: uniform(0) });
  assert.ok(m.isMeshStandardNodeMaterial);
  assert.ok(m.positionNode && m.colorNode && m.emissiveNode && m.roughnessNode);
  assert.equal(m.side, THREE.DoubleSide);
});
