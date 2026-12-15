// Ground litter (src/nodes/litter.js):
// - scatterLitter keeps a piece with the chance keep() gives it: where it is 1 there are about ten times as many as where it
//   is 0.1, over the same area; exclude() keeps them off; never more than count a variant;
// - pebbles are sunk by their size times sink, twigs lie lift above the ground; every piece within its size range;
//   pebbles take colours between their palette kind's two, tones lie in 0..1;
// - the same seed, the same litter; aroundSources drifts its pieces downwind of their sources;
// - the geometry builders make closed-enough, finite meshes; bad settings are refused (LITTER_LIMITS).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three/webgpu';
import { scatterLitter, pebbleGeometry, twigGeometry, barkChipGeometry, pebbleMaterial, litterMaterial, annulus, aroundSources, LITTER_LIMITS } from '../../src/nodes/litter.js';

const ground = (x, z) => 0.1 * Math.sin(x) + 0.05 * z;
const positions = mesh => { const out = [], m = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3(); for (let i = 0; i < mesh.count; i++) { mesh.getMatrixAt(i, m); m.decompose(p, q, s); out.push({ x: p.x, y: p.y, z: p.z, s: s.x }); } return out; };

test('scatterLitter: density by keep(), exclusion, at most count; sunk and lifted pieces; colours and tones', () => {
  const pal = [{ share: 1, from: [200, 100, 50], to: [100, 50, 25], varnish: 0 }];
  const { group, counts, meshes } = scatterLitter({ heightAt: ground, seed: 5, sets: [
    { name: 'pebbles', variants: 2, count: 3000, tries: 4000, geometry: v => pebbleGeometry(v), place: annulus({ radius: [0, 10], bias: 0.5 }), keep: x => (x > 0 ? 1 : 0.1), exclude: (x, z) => Math.hypot(x, z) < 2, size: [0.02, 0.03, 2], sink: [0.25, 0.15], tilt: [0.4, 0.4], palette: pal },
    { name: 'twigs', variants: 1, count: 50, geometry: () => twigGeometry(1), place: annulus({ radius: [3, 4] }), size: [0.7, 0.6], lift: 0.002 },
  ] });
  assert.equal(group.children.length, 3); assert.equal(meshes[0].name, 'pebbles-0'); assert.equal(meshes[2].name, 'twigs');
  const peb = [...positions(meshes[0]), ...positions(meshes[1])];
  assert.equal(counts.pebbles, peb.length); assert.ok(meshes.every(m => m.count <= m.instanceMatrix.count));
  const east = peb.filter(p => p.x > 0).length, west = peb.length - east;
  assert.ok(east / west > 7 && east / west < 14, `kept where keep is 1: ${east}, where 0.1: ${west}`);
  assert.ok(peb.every(p => Math.hypot(p.x, p.z) >= 2), 'none where excluded');
  for (const p of peb) { const sunk = ground(p.x, p.z) - p.y; assert.ok(p.s >= 0.02 - 1e-9 && p.s <= 0.05 + 1e-9 && sunk >= 0.25 * p.s - 1e-6 && sunk <= 0.4 * p.s + 1e-6, 'sunk by its size'); }
  for (const p of positions(meshes[2])) { assert.ok(Math.abs(p.y - ground(p.x, p.z) - 0.002) < 1e-6); assert.ok(p.s >= 0.7 && p.s <= 1.3); }
  const c = meshes[0].instanceColor.array; for (let i = 0; i < meshes[0].count; i++) { const r = c[i * 3], g = c[i * 3 + 1]; assert.ok(r > g * 2 && r <= 0.6 * 1.1 && r > 0, 'between the kind\'s colours'); }
  const tone = meshes[2].geometry.attributes.tone.array; for (let i = 0; i < meshes[2].count; i++) assert.ok(tone[i] >= 0 && tone[i] <= 1);
  // the same seed, the same litter
  const again = scatterLitter({ heightAt: ground, seed: 5, sets: [{ name: 'pebbles', variants: 2, count: 3000, tries: 4000, geometry: v => pebbleGeometry(v), place: annulus({ radius: [0, 10], bias: 0.5 }), keep: x => (x > 0 ? 1 : 0.1), exclude: (x, z) => Math.hypot(x, z) < 2, size: [0.02, 0.03, 2], sink: [0.25, 0.15], tilt: [0.4, 0.4], palette: pal }] });
  assert.deepEqual(Array.from(again.meshes[0].instanceMatrix.array), Array.from(meshes[0].instanceMatrix.array));
});

test('aroundSources: near its sources, blown downwind; skipped sources skipped', () => {
  const src = [{ x: 0, z: 0, radius: 1 }, { x: 10, z: 0, radius: 1, bare: true }];
  const place = aroundSources(src, { share: 1, spread: [0.2, 0.5], drift: [0, 2], skip: s => (s.bare ? 1 : 0) });
  let R = 0; const rnd = () => { R = (R * 16807 + 11) % 2147483647; return R / 2147483647; }; R = 7;
  let n = 0, sz = 0, none = 0;
  for (let i = 0; i < 4000; i++) { const p = place(rnd); if (!p) { none++; continue; } assert.ok(Math.hypot(p[0], p[1] - 1) < 2, 'by the shrub that has one'); sz += p[1]; n++; }
  assert.ok(none > 1500 && none < 2500, `the bare source passed over (${none} of 4000)`);
  assert.ok(sz / n > 0.8, `blown downwind: mean ${(sz / n).toFixed(2)} m along the drift`);
});

test('the geometry builders and materials', () => {
  for (const g of [pebbleGeometry(3), twigGeometry(4, { length: 0.3, radius: 0.006 }), barkChipGeometry()]) {
    const P = g.attributes.position.array, N = g.attributes.normal.array;
    assert.ok(P.length > 30 && P.every(Number.isFinite) && N.every(Number.isFinite));
    g.computeBoundingBox(); assert.ok(g.boundingBox.max.x > 0);
  }
  const p = pebbleGeometry(3); p.computeBoundingBox(); assert.ok(p.boundingBox.max.y < p.boundingBox.max.x + 0.2, 'flattened');
  assert.ok(pebbleMaterial().colorNode && litterMaterial({ grain: [40, 0.15, 0.92] }).colorNode);
});

test('scatterLitter: settings checked (LITTER_LIMITS)', () => {
  const ok = { name: 'a', geometry: () => pebbleGeometry(1), place: annulus() };
  assert.throws(() => scatterLitter({ sets: [ok] }), /heightAt/);
  assert.throws(() => scatterLitter({ heightAt: ground, sets: [{ ...ok, count: LITTER_LIMITS.count + 1 }] }), /count/);
  assert.throws(() => scatterLitter({ heightAt: ground, sets: [{ ...ok, variants: 0 }] }), /variants/);
  assert.throws(() => scatterLitter({ heightAt: ground, sets: [{ ...ok, tries: LITTER_LIMITS.tries + 1 }] }), /tries/);
  assert.throws(() => scatterLitter({ heightAt: ground, sets: [{ ...ok, place: null }] }), /place/);
  assert.throws(() => scatterLitter({ heightAt: ground, sets: [{ ...ok, palette: [{ share: 1, from: [0, 0], to: [0, 0, 0] }] }] }), /palette/);
  assert.throws(() => aroundSources([]), /sources/);
});
