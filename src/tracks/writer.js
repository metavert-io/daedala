// Writing tracks (Node): writeTracks(dir, { fps, frames, parts: [{ name, data: Float32Array (frames x [x, y, z, qx, qy,
// qz, qw]), ...meta }], points: [{ name, n, data: Float32Array (frames x n x 3), ...meta }], meta }) -> the manifest.
// Writes dir/tracks.json and dir/tracks.bin (gzipped); see format.js.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { TRACKS_FORMAT, TRACKS_VERSION, movingSpan, encodeRigid, encodePointFrames } from './format.js';

export function writeTracks(dir, { fps, frames, parts = [], points = [], meta = undefined }) {
  mkdirSync(dir, { recursive: true });
  const blobs = [];
  let offset = 0;
  const outParts = parts.map(({ name, data, ...rest }) => {
    if (data.length !== frames * 7) throw new Error(`track '${name}': ${data.length} values for ${frames} frames of 7`);
    const [a, b] = movingSpan(data, frames, 7), count = b - a + 1, bytes = encodeRigid(data, a, count);
    blobs.push(bytes);
    const p = { name, first: a, count, offset, ...rest }; offset += bytes.byteLength;
    return p;
  });
  const outPoints = points.map(({ name, n, data, ...rest }) => {
    if (data.length !== frames * n * 3) throw new Error(`points '${name}': ${data.length} values for ${frames} frames of ${n} points`);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < data.length; i++) { const c = i % 3; if (data[i] < lo[c]) lo[c] = data[i]; if (data[i] > hi[c]) hi[c] = data[i]; }
    const box = [lo, hi.map((h, c) => Math.max(h, lo[c] + 1e-6))];
    const [a, b] = movingSpan(data, frames, n * 3, 1e-7), count = b - a + 1, bytes = encodePointFrames(data, n, a, count, box);
    blobs.push(bytes);
    const p = { name, n, first: a, count, offset, box, ...rest }; offset += bytes.byteLength;
    return p;
  });
  const raw = Buffer.concat(blobs.map(b => Buffer.from(b.buffer, b.byteOffset, b.byteLength)));
  const gz = gzipSync(raw, { level: 6 });
  writeFileSync(join(dir, 'tracks.bin'), gz);
  const manifest = { format: TRACKS_FORMAT, version: TRACKS_VERSION, fps, frames, file: 'tracks.bin', bytes: raw.length, stored: gz.length, parts: outParts, points: outPoints, ...(meta ? { meta } : {}) };
  writeFileSync(join(dir, 'tracks.json'), JSON.stringify(manifest));
  return manifest;
}
