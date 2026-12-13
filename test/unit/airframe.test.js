// kit.airframe: an aircraft from a spec. Its span and length as asked, its wing area the planform's, the main wheels on
// the ground at the origin and a tailwheel's contact where it is asked to be (so a level model sits nose-up), normals
// outward, props tagged per engine, and fewer triangles at each level (a few hundred at the far one).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { airframe, AIR_PART } from '../../src/geo/airframe.js';

const spec = {
  fuselage: { x0: 10, length: 30, width: 3.4, height: 3.6, y: 3.4, nose: 0.1, tail: 0.4, tailR: 0.1, upsweep: 0.3 },
  wings: [{ x: 4, y: 2.2, span: 36, root: 6, tip: 2, thick: 0.14, dihedral: 5, sweep: 10, z0: 1.5 }],
  htail: { x: -16, y: 4.5, span: 12, root: 3.5, tip: 1.5 }, vtail: { x: -16, y: 5, height: 4.4, root: 4.4, tip: 1.7, sweep: 30 },
  engines: [-9, -4, 4, 9].map(z => ({ kind: 'radial', x: 6, y: 2.4, z, r: 0.8, len: 3.6, propR: 2, blades: 3 })),
  gear: { kind: 'tail', main: [0, 4, 3], tail: -17, tailY: 3.0, wheelR: 0.7 },
};

test('dimensions, wing area, gear on the ground', () => {
  const A = airframe(spec, { lod: 0 }), b = A.marks.box;
  assert.ok(Math.abs((b[5] - b[2]) - 36) < 0.2, `span ${b[5] - b[2]}`);
  assert.ok(Math.abs(b[3] - 10) < 0.6 && b[0] < -19.5, `length ${b[0]}..${b[3]}`);
  // the planform: (root + tip) / 2 x the half span outside z0, both sides
  assert.ok(Math.abs(A.marks.wingArea - (6 + 2) / 2 * (18 - 1.5) * 2) < 1e-9);
  // the lowest gear point at the main wheels is on the ground; the tailwheel's contact at tailY
  const P = A.arrays.position, part = A.arrays.part;
  let minMain = Infinity, minTail = Infinity;
  for (let i = 0; i < part.length; i++) { const x = P[i * 3], y = P[i * 3 + 1]; if (part[i] !== AIR_PART.dark) continue; if (Math.abs(x) < 1.5) minMain = Math.min(minMain, y); if (Math.abs(x + 17) < 0.6) minTail = Math.min(minTail, y); }
  assert.ok(Math.abs(minMain) < 0.02, `main wheels at ${minMain}`);
  assert.ok(Math.abs(minTail - 3.0) < 0.05, `tailwheel at ${minTail}`);
  assert.equal(A.marks.hubs.length, 4);
});

test('normals outward on the fuselage, props tagged by engine', () => {
  const A = airframe(spec, { lod: 0 }), P = A.arrays.position, N = A.arrays.normal, part = A.arrays.part;
  let out = 0, all = 0; const props = new Set();
  for (let i = 0; i < part.length; i++) {
    if (part[i] >= AIR_PART.prop) props.add(part[i] - AIR_PART.prop);
    if (part[i] !== AIR_PART.skin) continue;
    const x = P[i * 3]; if (x > 8 || x < -12) continue;
    const dy = P[i * 3 + 1] - 3.4, dz = P[i * 3 + 2]; all++; if (N[i * 3 + 1] * dy + N[i * 3 + 2] * dz > 0) out++;
  }
  assert.ok(out / all > 0.98, `${out} of ${all} outward`);
  assert.deepEqual([...props].sort(), [0, 1, 2, 3]);
});

test('levels of detail', () => {
  const t = [0, 1, 2].map(l => airframe(spec, { lod: l }).tris);
  assert.ok(t[0] > t[1] && t[1] > t[2], t.join('/'));
  assert.ok(t[2] < 400, `far level ${t[2]}`);
  assert.ok(!airframe(spec, { lod: 2 }).arrays.part.some(p => p >= AIR_PART.prop || p === AIR_PART.gear), 'no props or gear far off');
});
