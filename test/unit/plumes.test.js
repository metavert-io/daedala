// Plumes: each puff rises, slows, grows and drifts downwind, fades in and out over its life, and starts again; nothing out
// of its years; a day-shift stack only wisps at night; the GPU mesh holds capacity x puffs and sends only what is in use.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { puffAt, createPlumes, PLUME_LOOK } from '../../src/nodes/plumes.js';

test('a puff rises and drifts downwind as it ages, grows, and fades at both ends of its life', () => {
  const e = { x: 0, y: 40, z: 0, kind: 0, seed: 3 }, wind = [3, 0, 0];
  let prev = null;
  for (let t = 0; t < 400; t += 0.5) {
    const q = puffAt(e, 0, t, { wind, puffs: 10 });
    assert.ok(q.position[1] >= 40 && q.opacity >= 0 && q.opacity <= PLUME_LOOK[0].opacity + 1e-9);
    if (prev && q.age > prev.age) { assert.ok(q.position[1] >= prev.position[1] - 1e-9, 'rises'); assert.ok(q.position[0] >= prev.position[0] - 1e-9, 'downwind'); assert.ok(q.size >= prev.size - 1e-9, 'grows'); }
    prev = q;
  }
  // young and old puffs are faint, the middle-aged ones visible
  const ages = []; for (let t = 0; t < 200; t += 0.25) ages.push(puffAt(e, 2, t, { wind, puffs: 10 }));
  const young = ages.filter(q => q.age < 0.004), mid = ages.filter(q => q.age > 0.2 && q.age < 0.4), old = ages.filter(q => q.age > 0.98);
  assert.ok(young.every(q => q.opacity < 0.12) && old.every(q => q.opacity < 0.01) && mid.every(q => q.opacity > 0.15));
  // the steam of a short life rises fast and is gone sooner than coal smoke
  assert.ok(PLUME_LOOK[1].life < PLUME_LOOK[0].life);
});

test('years and shifts: nothing outside its years; a day-shift stack only wisps at night', () => {
  const e = { x: 0, y: 30, z: 0, kind: 0, born: 1850, died: 1960, shift: 0 }, at = (o) => puffAt(e, 1, 50, { puffs: 8, ...o }).opacity;
  assert.equal(at({ year: 1800 }), 0); assert.equal(at({ year: 1970 }), 0);
  assert.ok(at({ year: 1900, tod: 13 }) > 0 && at({ year: 1900, tod: 2 }) < at({ year: 1900, tod: 13 }) * 0.2);
  const night = { ...e, shift: 1 }; assert.ok(puffAt(night, 1, 50, { puffs: 8, year: 1900, tod: 2 }).opacity === puffAt(night, 1, 50, { puffs: 8, year: 1900, tod: 13 }).opacity);
});

test('the mesh: capacity x puffs instances, set and commit send only those in use', () => {
  const P = createPlumes({ capacity: 20, puffs: 6 });
  for (let k = 0; k < 5; k++) P.set(k, { x: k, y: 10, z: 0, kind: k % 5, born: 1800, died: 1900 });
  P.count = 5; P.commit();
  assert.equal(P.mesh.count, 30);
  const A = P.mesh.geometry.getAttribute('pa');
  assert.equal(A.updateRanges.length, 1); assert.equal(A.updateRanges[0].count, 30 * 4);
  assert.notEqual(A.usage, 35048, 'no DynamicDrawUsage');
});
