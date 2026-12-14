// Writing tracks (Node): writeTracks(dir, { fps, frames, parts: [{ name, data: Float32Array (frames x [x, y, z, qx, qy,
// qz, qw]), ...meta }], points: [{ name, n, data: Float32Array (frames x n x 3), ...meta }], meta }, { root }) -> the
// manifest. Writes dir/tracks.json and dir/tracks.bin (gzipped); see format.js. The folder is looked at where it really is
// (confine: links followed) and must stay inside `root` (default: the folder itself) and, through MCP, inside the server's
// root; it is made there, each missing folder in its real parent (makeFolder: never through a link come onto the path
// since); both files are written by an exclusive temporary file and a rename (never through a link, a pipe or a device).
// loadTracksIn(dir, { max }) reads tracks back in Node: each file inside dir (readFileIn: a plain file, at most max bytes).
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { TRACKS_FORMAT, TRACKS_VERSION, TRACKS_LIMITS, movingSpan, encodeRigid, encodePointFrames } from './format.js';
import { writeFileExclusive } from '../cache/writer.js';
import { confine, fileIn, makeFolder, readFileIn } from '../project/confine.js';
import { loadTracks } from './player.js';

export function writeTracks(dir, { fps, frames, parts = [], points = [], meta = undefined }, { root = dir } = {}) {
  dir = makeFolder(confine(root, dir, { what: 'The tracks folder' }), { what: 'The tracks folder', code: 'bad_out' });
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
  writeFileExclusive(fileIn(dir, 'tracks.bin', { what: 'The tracks', real: true }), gz, { real: true });
  const manifest = { format: TRACKS_FORMAT, version: TRACKS_VERSION, fps, frames, file: 'tracks.bin', bytes: raw.length, stored: gz.length, parts: outParts, points: outPoints, ...(meta ? { meta } : {}) };
  writeFileExclusive(fileIn(dir, 'tracks.json', { what: 'The tracks manifest', real: true }), JSON.stringify(manifest), { real: true });
  return manifest;
}

export function loadTracksIn(dir, { max = TRACKS_LIMITS.bytes } = {}) {
  // each file read only up to what the player says it may be (tracks.json's cap, then what the manifest needs), never more
  return loadTracks({ load: (file, limit) => {
    const cap = Math.min(file === 'tracks.json' ? TRACKS_LIMITS.json : max, limit ?? max);
    const b = readFileIn(dir, file, { what: 'A tracks file', max: cap, encoding: null });
    if (b === null) throw new Error(`tracks: no ${file} in ${dir}`);
    return b.byteOffset === 0 && b.byteLength === b.buffer.byteLength ? b.buffer : b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  } });
}
