// tracks: rigid frames and point frames survive encoding to within their quantization; a part that stands still keeps only
// the frames it moves in; rotations stay on one side so playback never blends a rotation with its double; the player
// slerps between frames and blends points; a written folder loads back; a manifest that points past its data is refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { movingSpan, encodeRigid, decodeRigid, encodePointFrames, decodePointFrames, checkTracks, RIGID_BYTES } from '../../src/tracks/format.js';
import { writeTracks } from '../../src/tracks/writer.js';
import { loadTracks } from '../../src/tracks/player.js';
import { tempDir } from './helpers.js';

const qz = a => [0, 0, Math.sin(a / 2), Math.cos(a / 2)];
// a part that sits still for `still` frames, turns about z and slides along x for `moving` frames, then sits still again
const rigidRun = (frames, still, moving) => {
  const d = new Float32Array(frames * 7);
  for (let f = 0; f < frames; f++) {
    const s = Math.min(Math.max(f - still, 0), moving) / moving, q = qz(s * Math.PI);
    d.set([s * 2, 1, -0.5, ...q], f * 7);
  }
  return d;
};

test('rigid frames round-trip: positions exact (float32), rotations within int16', () => {
  const frames = 50, d = rigidRun(frames, 0, frames - 1), bytes = encodeRigid(d, 0, frames);
  assert.equal(bytes.byteLength, frames * RIGID_BYTES);
  const back = decodeRigid(bytes, frames);
  for (let i = 0; i < frames * 7; i++) {
    const c = i % 7, err = Math.abs(back[i] - d[i]);
    // (a rotation may come back as its double, -q: compare up to sign)
    if (c >= 3) { const f = Math.floor(i / 7), sg = Math.sign(back.slice(f * 7 + 3, f * 7 + 7).reduce((a, v, k) => a + v * d[f * 7 + 3 + k], 0)); assert.ok(Math.abs(sg * back[i] - d[i]) < 1e-4, `rotation ${i}: ${back[i]} vs ${d[i]}`); }
    else assert.ok(err < 1e-6, `position ${i}: ${back[i]} vs ${d[i]}`);
  }
  assert.throws(() => decodeRigid(bytes.subarray(0, 10), frames), /holds 10 bytes/);
});

test('rotations stay on one side from frame to frame (no flips to the double)', () => {
  // the source flips sign every other frame, as a solver may hand it over
  const frames = 20, d = new Float32Array(frames * 7);
  for (let f = 0; f < frames; f++) { const q = qz(f * 0.1).map(v => (f % 2 ? -v : v)); d.set([0, 0, 0, ...q], f * 7); }
  const back = decodeRigid(encodeRigid(d, 0, frames), frames);
  for (let f = 1; f < frames; f++) {
    let dot = 0; for (let c = 0; c < 4; c++) dot += back[f * 7 + 3 + c] * back[(f - 1) * 7 + 3 + c];
    assert.ok(dot > 0, `frames ${f - 1} and ${f} on opposite sides (${dot})`);
  }
});

test('point frames round-trip within their box over 65535', () => {
  const n = 4, frames = 6, d = new Float32Array(frames * n * 3), box = [[-1, 0, 2], [3, 0.5, 2.25]];
  for (let i = 0; i < d.length; i++) { const c = i % 3; d[i] = box[0][c] + (box[1][c] - box[0][c]) * ((i * 0.37) % 1); }
  const back = decodePointFrames(encodePointFrames(d, n, 0, frames, box), n, frames, box);
  for (let i = 0; i < d.length; i++) { const c = i % 3, q = (box[1][c] - box[0][c]) / 65535; assert.ok(Math.abs(back[i] - d[i]) <= q * 0.51, `point value ${i}: ${back[i]} vs ${d[i]}`); }
});

test('movingSpan: the frames a part moves in, [0, 0] if it never does', () => {
  assert.deepEqual(movingSpan(rigidRun(30, 5, 10), 30, 7), [5, 15]);
  assert.deepEqual(movingSpan(new Float32Array(10 * 7).fill(1), 10, 7), [0, 0]);
  const still = rigidRun(30, 5, 10); still[20 * 7] += 1e-7;
  assert.deepEqual(movingSpan(still, 30, 7), [5, 15], 'below eps is still');
});

test('writeTracks + loadTracks: still parts keep one frame, poses before, between and after, slerp halfway, points blended', async () => {
  const fps = 10, frames = 40, dir = tempDir();
  const turning = rigidRun(frames, 10, 10), fixed = rigidRun(frames, frames, 1);
  const n = 2, pts = new Float32Array(frames * n * 3);
  for (let f = 0; f < frames; f++) pts.set([f * 0.01, 0, 0, 1, f * 0.02, 0], f * n * 3);
  const M = writeTracks(dir, { fps, frames, parts: [{ name: 'lever', look: 'oak' }, { name: 'base' }].map((p, i) => ({ ...p, data: i ? fixed : turning })), points: [{ name: 'string', n, data: pts }], meta: { start: 1.5 } });
  assert.equal(M.parts[0].first, 10); assert.equal(M.parts[0].count, 11); assert.equal(M.parts[0].look, 'oak');
  assert.equal(M.parts[1].count, 1, 'a part that never moves keeps one frame');
  assert.deepEqual(M.meta, { start: 1.5 });
  assert.equal(checkTracks(M), M.bytes, 'checkTracks gives the bytes the binary must hold');

  const files = { 'tracks.json': readFileSync(join(dir, 'tracks.json')), 'tracks.bin': readFileSync(join(dir, 'tracks.bin')) };
  assert.equal(files['tracks.bin'][0], 0x1f, 'the binary is gzipped');
  const T = await loadTracks({ load: async f => files[f].buffer.slice(files[f].byteOffset, files[f].byteOffset + files[f].byteLength) });
  assert.equal(T.duration, (frames - 1) / fps); assert.deepEqual(T.parts, ['lever', 'base']); assert.deepEqual(T.points, ['string']);
  assert.equal(T.index('base'), 1); assert.equal(T.index('nothing'), -1);

  const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} vs ${b}`);
  // before its first movement the lever is where it starts; after its last, where it ends
  near(T.pose('lever', 0).p[0], 0, 1e-6, 'before'); near(T.pose('lever', 3.5).p[0], 2, 1e-6, 'after');
  assert.equal(T.moving('lever', 0.5), false); assert.equal(T.moving('lever', 1.5), true); assert.equal(T.moving('base', 1.5), false);
  // halfway between two frames: positions blended, rotation slerped (frames 14 and 15 are 18 degrees apart)
  const mid = T.pose('lever', 1.45), want = qz(4.5 / 10 * Math.PI);
  near(mid.p[0], 0.9, 1e-5, 'blended x');
  const dot = Math.abs(mid.q.reduce((a, v, c) => a + v * want[c], 0));
  assert.ok(dot > 1 - 1e-6, `slerped rotation ${mid.q} vs ${want}`);
  near(Math.hypot(...mid.q), 1, 1e-6, 'unit rotation');
  // matrix: a half turn about z maps x to -x
  const m = T.matrix('lever', 3.5); near(m[0], -1, 1e-4, 'rotated x axis'); near(m[12], 2, 1e-6, 'translation');
  const obj = { position: { set(...v) { this.v = v; } }, quaternion: { set(...v) { this.v = v; } } };
  T.apply('base', 2, obj); near(obj.position.v[0], 0, 1e-6, 'apply');
  // points: blended between frames, within the box's quantization
  const s = T.pointsAt('string', 0.55);
  near(s[0], 5.5 * 0.01, 1e-4, 'first point'); near(s[4], 5.5 * 0.02, 1e-4, 'second point');
  assert.throws(() => T.pose('nothing', 0), /no part/); assert.throws(() => T.pointsAt('nothing', 0), /no point set/);
});

test('checkTracks refuses a manifest a player cannot read safely', () => {
  const ok = { format: 'daedala-tracks', version: 1, fps: 30, frames: 10, parts: [{ name: 'a', first: 0, count: 10, offset: 0 }], points: [{ name: 'p', n: 2, first: 0, count: 10, offset: 200, box: [[0, 0, 0], [1, 1, 1]] }] };
  assert.equal(checkTracks(ok, 200 + 10 * 2 * 6), 200 + 10 * 2 * 6);
  const bad = [
    [{ ...ok, format: 'other' }, /format/],
    [{ ...ok, frames: -1 }, /frames or fps/],
    [{ ...ok, fps: 0 }, /frames or fps/],
    [{ ...ok, parts: 'a' }, /parts/],
    [{ ...ok, parts: [{ name: 'a', first: 0, count: 11, offset: 0 }] }, /part "a"/],
    [{ ...ok, parts: [{ name: 'a', first: 0, count: 10, offset: 1.5 }] }, /part "a"/],
    [{ ...ok, points: [{ ...ok.points[0], box: null }] }, /points "p"/],
  ];
  for (const [M, why] of bad) assert.throws(() => checkTracks(M, 1e6), why);
  assert.throws(() => checkTracks(ok, 200), /points "p"/, 'points past the end of the data');
  assert.throws(() => checkTracks(null), /format/);
});

test('loadTracks refuses something that is not tracks', async () => {
  const load = async () => new TextEncoder().encode(JSON.stringify({ format: 'nope' })).buffer;
  await assert.rejects(loadTracks({ load }), /not Daedala tracks/);
});
