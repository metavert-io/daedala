// glass-rigid: glass shards as rigid bodies that collide. A chip the ball drives out flies at its 60 m/s (Rapier's speed
// limit is 400 length units a second, so the world's unit is 0.25 m); pieces driven out through the pane push the
// neighbours they strike and the momentum the launches put in is kept; a shard dropped on the floor strikes it, comes to
// rest and is settled there (each body weighing what its piece does); a long shard falling 1.3 m onto the floor snaps (EN 16612's 45 MPa, as glass-shards); a shard
// flung at another target strikes it and bounces while it is whole, and goes through the hole once the ball has made it;
// a recorded run plays back where the world had its pieces.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import R from '@dimforge/rapier3d-simd-compat';
import { annealedFracture } from '../../src/solvers/glass-cracks.js';
import { launchAnnealed } from '../../src/solvers/glass-shards.js';
import { createShardWorld, shardTracks } from '../../src/solvers/glass-rigid.js';

await R.init();
const sq = (u0, v0, a, b = a) => [u0, v0, u0 + a, v0, u0 + a, v0 + b, u0, v0 + b];
const upright = (x, y) => ({ origin: [x, y, 0], U: [0, 0, -1], V: [0, 1, 0], N: [1, 0, 0] });

test('a chip driven out of the pane flies at its 60 m/s', () => {
  const S = createShardWorld(R, { pieces: [{ front: sq(0, 0, 0.01), back: sq(0, 0, 0.01), t: 0, v: [60, 0, 0], w: [0, 0, 0] }], frame: upright(0, 1.3), thickness: 0.004, gravity: 0, dt: 1 / 2000 });
  S.step(0.004);
  assert.ok(Math.abs(S.bodyOf[0].linvel().x - 60) < 0.1, `${S.bodyOf[0].linvel().x} m/s`);
});

test('pieces driven out push the neighbours they strike, and the momentum the launches put in is kept', () => {
  const frame = upright(1.2, 1.3);
  const fr = annealedFracture({ width: 0.5, height: 0.5, thickness: 0.004, speed: 58, seed: 1 });
  const L = launchAnnealed(fr, { frame, ball: { v: [58, 0, 0], mass: 0.5138, radius: 0.025 } });
  const S = createShardWorld(R, { pieces: L.pieces, frame, thickness: 0.004, gravity: 0, dt: 1 / 2000 });
  S.step(0.002);
  const M = S.momentum(), J = S.injected;
  assert.ok(J[0] > 1, `injected ${J[0]}`);
  assert.ok(Math.hypot(...M.map((x, k) => x - J[k])) < 0.01 * Math.hypot(...J), `world ${M} vs launched ${J}`);
  assert.ok(S.pieces.filter(p => p.free).length > L.pieces.filter(p => p.t <= 0.002).length, 'neighbours struck free');
});

test('a shard dropped on the floor strikes it, comes to rest and is settled where it lies', () => {
  // (10 cm onto the floor, on its edge: 1.4 m/s at the corner, under the 2.2 m/s strike that would snap it)
  const S = createShardWorld(R, { pieces: [{ front: sq(-0.01, -0.01, 0.02), back: sq(-0.01, -0.01, 0.02), t: 0, v: [0, 0, 0], w: [0.5, 0.2, 0] }], frame: upright(0, 0.1), thickness: 0.004, dt: 1 / 1000, record: {} });
  S.step(2.0);
  const hits = S.allEvents.filter(e => e.kind === 'hit').length, y = S.bodyOf[0].translation().y;
  assert.ok(hits >= 1, `${hits} strikes`);
  assert.ok(S.pieces[0].settled > 0, 'settled');
  assert.ok(y > 0 && y < 0.012, `rests at ${y} m`);
});

test('a long shard that falls 1.3 m onto the floor snaps; a small one does not', () => {
  const drop = (a, b) => {
    const f = { origin: [0, 1.3, 0], U: [1, 0, 0], V: [0, 0.2, 0.98], N: [0, -0.98, 0.2] };
    const n = Math.hypot(...f.V); f.V = f.V.map(x => x / n); const m = Math.hypot(...f.N); f.N = f.N.map(x => x / m);
    const S = createShardWorld(R, { pieces: [{ front: sq(-a / 2, -b / 2, a, b), back: sq(-a / 2, -b / 2, a, b), t: 0, v: [0, 0, 0], w: [0, 0, 0] }], frame: f, thickness: 0.004, dt: 1 / 2000, record: {} });
    S.step(1.0);
    return S.allEvents.filter(e => e.kind === 'split').length;
  };
  assert.ok(drop(0.1, 0.02) >= 1, 'a 100 x 20 mm sliver breaks');
  assert.equal(drop(0.015, 0.015), 0, 'a 15 mm chip does not');
});

test('a shard flung at another target bounces off it while it is whole, and goes through the hole once it is there', () => {
  // a pane across x at 0.5 m, its hole (50 mm half-width round y = 1, z = 0) open from 0.1 s
  const gates = [{ id: 'next', min: [0.497, 0.75, -0.25], max: [0.503, 1.25, 0.25], hole: { at: [0.5, 1.0, 0], r: 0.05, t: 0.1 } }];
  const fly = t => {
    const S = createShardWorld(R, { pieces: [{ front: sq(-0.005, -0.005, 0.01), back: sq(-0.005, -0.005, 0.01), t, v: [10, 0, 0], w: [0, 0, 0] }], frame: upright(0, 1.0), thickness: 0.004, gravity: 0, dt: 1 / 2000, gates });
    S.step(t + 0.15);
    return { x: S.bodyOf[0].translation().x, vx: S.bodyOf[0].linvel().x, hits: S.gateHits.next ?? 0 };
  };
  const early = fly(0), late = fly(0.12);
  assert.ok(early.hits >= 1 && early.vx < 0 && early.x < 0.5, `before the hole: ${JSON.stringify(early)}`);
  assert.ok(late.x > 0.6 && late.vx > 9 && !late.hits, `through the hole: ${JSON.stringify(late)}`);
});

test('a recorded run plays back where the world had its pieces', () => {
  const frame = upright(0, 0.6);
  const S = createShardWorld(R, { pieces: [0, 1, 2].map(k => ({ front: sq(k * 0.03, 0, 0.025), back: sq(k * 0.03, 0, 0.025), t: 0.01 * k, v: [k - 1, 1, 0], w: [3, k, 0] })), frame, thickness: 0.004, dt: 1 / 1000, record: {} });
  const P = [0, 0, 0], Q = [0, 0, 0, 1];
  S.step(0.25);
  const T = shardTracks(S.pieces, S.tracks, S.frameTimes), t = S.frameTimes[S.frameTimes.length - 1];
  for (let i = 0; i < 3; i++) {
    T.pose(i, t, P, Q); const b = S.bodyOf[i].translation();
    assert.ok(Math.hypot(P[0] - b.x, P[1] - b.y, P[2] - b.z) < 1e-6, `piece ${i}: ${P} vs ${[b.x, b.y, b.z]}`);
  }
});

test('its clock keeps to the time asked for, in steps of any length', () => {
  const world = () => createShardWorld(R, { pieces: [{ front: sq(0, 0, 0.01), back: sq(0, 0, 0.01), t: 0, v: [1, 0, 0], w: [0, 0, 0] }], frame: upright(0, 1.3), thickness: 0.004, gravity: 0, dt: 1 / 2000 });
  // (a page at 60 frames a second, and slow motion with frames a tenth of an inner step long)
  for (const [n, d] of [[60, 1 / 60], [500, 1 / 20000]]) {
    const S = world(); for (let k = 0; k < n; k++) S.step(d);
    assert.ok(S.time >= n * d - 1e-9 && S.time < n * d + 1 / 2000 + 1e-9, `${n} steps of ${d} s: ${S.time} s`);
  }
});

test('shards at rest are let go again when what they lie on goes, and each frame keeps one pose', () => {
  // two chips let go one after the other over a shelf (a target with a hole wider than itself, open from 1.4 s); the second
  // lies on the first
  const chip = sq(-0.01, -0.01, 0.02), shelf = { id: 'shelf', min: [-0.1, 0.5, -0.1], max: [0.1, 0.52, 0.1], hole: { at: [0, 0.51, 0], r: 0.3, t: 1.4 } };
  const S = createShardWorld(R, { pieces: [0, 0.5].map(t => ({ front: chip, back: chip, t, v: [0, 0, 0], w: [0, 0, 0] })), frame: { origin: [0, 0.54, 0], U: [1, 0, 0], V: [0, 0, 1], N: [0, -1, 0] }, thickness: 0.004, dt: 1 / 1000, lazy: true, maxGen: 0, gates: [shelf], record: {} });
  const y = i => S.bodyOf[i].translation().y;
  S.step(1.35);
  assert.ok(S.pieces.every(p => p.settled > 0) && y(0) > 0.52 && y(1) > y(0) + 0.003, `at rest on the shelf, one on the other: ${y(0)}, ${y(1)}`);
  S.step(1.2);
  assert.ok(y(0) < 0.02 && y(1) < 0.02, `on the floor once the shelf is gone: ${y(0)}, ${y(1)}`);
  assert.ok(S.pieces.every(p => p.settled > 1.4), 'and at rest there');
  const T = shardTracks(S.pieces, S.tracks, S.frameTimes), P = [0, 0, 0], Q = [0, 0, 0, 1];
  for (let i = 0; i < 2; i++) {
    const f = S.tracks[i].f; for (let k = 1; k < f.length; k++) assert.ok(f[k] > f[k - 1], `piece ${i}: frame ${f[k]} after ${f[k - 1]}`);
    T.pose(i, S.time, P, Q); assert.ok(Math.abs(P[1] - y(i)) < 5e-5, `piece ${i} played back at ${P[1]}, lies at ${y(i)}`);
  }
});

test('a shard at rest on the floor stays at rest when what stood beside it goes', () => {
  // (a box standing 0.1 mm from the chip's edge until the ball goes through it at 1.4 s)
  const chip = sq(-0.01, -0.01, 0.02), post = { id: 'post', min: [0.0098, 0, -0.1], max: [0.05, 0.1, 0.1], hole: { at: [0.03, 0.05, 0], r: 0.3, t: 1.4 } };
  const S = createShardWorld(R, { pieces: [{ front: chip, back: chip, t: 0, v: [0, 0, 0], w: [0, 0, 0] }], frame: { origin: [0, 0.01, 0], U: [1, 0, 0], V: [0, 0, 1], N: [0, -1, 0] }, thickness: 0.004, dt: 1 / 1000, lazy: true, maxGen: 0, gates: [post] });
  S.step(1.35); const at = S.pieces[0].settled;
  assert.ok(at > 0, 'at rest beside the post');
  S.step(0.6);
  assert.equal(S.pieces[0].settled, at, 'and not let go when it went');
});
