// What nobody asks for changes nothing: a rigid world with none of maxSpeed, contactHz, a piece's own friction, restitution
// or groups, balls or bonds, and a cloth that cannot tear, move as they did before those were there, to the last bit. The
// numbers below were written down with the version before (EXPECTED=1 prints this version's).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getRapier } from '../../src/host/physics.js';
import { createRigidWorld } from '../../src/solvers/rigid.js';
import { createCloth } from '../../src/solvers/cloth.js';

const box = (x, y, z) => Float32Array.from([-x, -y, -z, x, -y, -z, x, y, -z, -x, y, -z, -x, -y, z, x, -y, z, x, y, z, -x, y, z]);
const held = (name, got, want) => { if (process.env.EXPECTED) console.log(name, JSON.stringify(got)); else assert.deepEqual(got, want); };

// a block of twelve glued bricks thrown onto a slope beside a loose stack, three seconds
const RIGID = [9, 15, 0.7879735827445984, 0.44922712445259094, 0.023649150505661964, 0.9690504670143127, 1.3166756629943848, 0.7137250900268555, 0.2827431857585907, 0.9676882028579712, 1.1691428422927856, 0.6621710062026978, 0.11536776274442673, 0.700745165348053, -0.6001510620117188, 0.05912934988737106, 0.06989894807338715, 0.9999998807907104, -0.5562559962272644, 0.5298458337783813, 0.06855866312980652, 0.9999767541885376];
test('a rigid world that uses none of the new options moves exactly as before', async () => {
  const R = await getRapier(), w = createRigidWorld(R, { dt: 1 / 240, size: 0.2, gap: 0.001, glueStrength: 400, angularDamping: 0.1 });
  w.addStatic(Float32Array.from([-4, 0, -4, 4, 0, -4, 4, 0, 4, -4, 0, 4, 0, 0, -1, 2, 1, -1, 2, 1, 1, 0, 0, 1]), Uint32Array.from([0, 2, 1, 0, 3, 2, 4, 6, 5, 4, 7, 6]));
  const bricks = [], stack = [];
  for (let i = 0; i < 12; i++) bricks.push({ local: box(0.1, 0.05, 0.07), c: [-1.5 + 0.2 * (i % 3), 1 + 0.1 * Math.floor(i / 6), 0.14 * (Math.floor(i / 3) % 2)], density: 1800 });
  for (let i = 0; i < 5; i++) stack.push({ local: box(0.09, 0.06, 0.09), c: [0.01 * i - 0.6, 0.06 + 0.121 * i, 0.07], density: 900 });
  w.addPieces(bricks, { cluster: bricks.map(() => 0), velocity: [5, 1, 0.3], angular: [0.5, 1, 2] }); w.addPieces(stack);
  for (let i = 0; i < 720; i++) w.step();
  const got = [w.broken, w.bodyCount()];
  for (const k of [0, 5, 11, 12, 16]) { const { t, q } = w.transform(k); got.push(t.x, t.y, t.z, q.w); }
  w.free();
  held('RIGID', got, RIGID);
});

// a sheet pinned at one corner and tied at another by a tie that breaks, blown about over a box and the ground, two seconds
const CLOTH = [1, 0.6439029322954317, 1.249133433813023, -0.3033695913374256, 1.3252789915303593, 1.0978724270997924, -0.580951752837519, 0.9834393965109378, 1.3335829035849835, 0.35869563609684263, 1.570894338985632, 0.9426016602749288, 0.10844519633528121, 0.7046965845532737, 1.7509667865528664, 1.2900972534079063, 1.9057215911186003, 1.015726657445724, 0.7734764670222295];
test('a cloth without tearing moves exactly as before', () => {
  const N = 13, P = new Float32Array(N * N * 3), tris = [], pinned = new Uint8Array(N * N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) P.set([i / 8, 1.5, j / 8], (j * N + i) * 3);
  for (let j = 0; j + 1 < N; j++) for (let i = 0; i + 1 < N; i++) { const a = j * N + i; tris.push(a, a + N, a + 1, a + 1, a + N, a + N + 1); }
  pinned[0] = 1;
  const c = createCloth({ P, tris: Int32Array.from(tris), density: 0.25, pinned, ties: [{ point: N - 1, anchor: [1.6, 1.6, 0], length: 0.1, strength: 6 }], stretch: 1e-6, bend: 1e-3, ground: () => 0, boxes: [{ min: [0.2, 0, 0.5], max: [0.7, 0.6, 1] }] });
  for (let f = 0; f < 120; f++) c.step(1 / 60, 10, (x, y, z, t) => [3 * t, 0.5, 2 - t], f / 60);
  const got = [c.broken];
  for (const i of [6, 12, 84, 90, 156, 168]) got.push(c.P[i * 3], c.P[i * 3 + 1], c.P[i * 3 + 2]);
  held('CLOTH', got, CLOTH);
});
