// Daedala's streamed caches: a run's frames, compact, in chunks a page fetches as it plays. Shared by the writer (Node) and
// the player (pages and Node).
//
// A cache is a folder: cache.json (the manifest) and chunk files c00000.bin.gz, c00001.bin.gz, ... each holding a few frames,
// gzipped. Points (particles, bodies' corners, any point set whose count may change frame to frame): per frame, the count,
// then positions as three uint16 per point within the cache's box, velocities as three int8 per point scaled by the frame's
// fastest speed, then each extra attribute as one uint8 per point (scaled to its range). Volumes (fields on a fixed grid):
// per frame the values as uint8 or uint16 between the frame's least and greatest.
//
// manifest: { format: 'daedala-cache', version: 1, kind: 'points' | 'volume', fps, frames, box: [[x, y, z], [x, y, z]],
//   maxCount, attributes: [{ name, min, max }], dims, origin, dx, bits, chunks: [{ file, first, count, bytes }],
//   frameIndex: [{ chunk, offset, bytes, count, vmax, lo, hi }] }
export const FORMAT = 'daedala-cache', VERSION = 1;

// one frame of points into bytes: P (xyz), v (xyz) or null, extras: [Float32Array per point] scaled by their [min, max]
export function encodePoints(P, v, extras, box, attrs) {
  const n = P.length / 3, ext = box[1].map((h, c) => Math.max(h - box[0][c], 1e-9));
  let vmax = 0;
  if (v) for (let i = 0; i < v.length; i++) vmax = Math.max(vmax, Math.abs(v[i]));
  const bytes = new Uint8Array(4 + 4 + n * 6 + (v ? n * 3 : 0) + n * extras.length + 8), dv = new DataView(bytes.buffer);
  dv.setUint32(0, n, true); dv.setFloat32(4, vmax, true);
  let o = 8;
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) { dv.setUint16(o, Math.round(Math.min(Math.max((P[i * 3 + c] - box[0][c]) / ext[c], 0), 1) * 65535), true); o += 2; }
  if (v) for (let i = 0; i < n * 3; i++) dv.setInt8(o++, vmax > 0 ? Math.round(v[i] / vmax * 127) : 0);
  extras.forEach((a, k) => { const { min, max } = attrs[k]; for (let i = 0; i < n; i++) bytes[o++] = Math.round(Math.min(Math.max((a[i] - min) / Math.max(max - min, 1e-9), 0), 1) * 255); });
  return { bytes: bytes.subarray(0, o), count: n, vmax };
}
// bytes back into arrays: { count, P, v, extras }. The count is checked against the bytes there are before anything is
// allocated (a frame says how many points it holds; a cache from elsewhere may say more than it has).
export function decodePoints(bytes, box, attrs, hasV) {
  if (bytes.byteLength < 8) throw new Error(`a points frame of ${bytes.byteLength} bytes is too short`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), n = dv.getUint32(0, true), vmax = dv.getFloat32(4, true);
  if (8 + n * (6 + (hasV ? 3 : 0) + attrs.length) > bytes.byteLength) throw new Error(`a points frame says ${n} points but holds ${bytes.byteLength} bytes`);
  const ext = box[1].map((h, c) => h - box[0][c]), P = new Float32Array(n * 3);
  let o = 8;
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) { P[i * 3 + c] = box[0][c] + dv.getUint16(o, true) / 65535 * ext[c]; o += 2; }
  let v = null;
  if (hasV) { v = new Float32Array(n * 3); for (let i = 0; i < n * 3; i++) v[i] = dv.getInt8(o++) / 127 * vmax; }
  const extras = attrs.map(({ min, max }) => { const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = min + bytes[o++] / 255 * (max - min); return a; });
  return { count: n, P, v, extras };
}
export function encodeVolume(data, bits = 8) {
  let lo = Infinity, hi = -Infinity; for (const x of data) { lo = Math.min(lo, x); hi = Math.max(hi, x); }
  const span = Math.max(hi - lo, 1e-12), q = bits === 16 ? new Uint16Array(data.length) : new Uint8Array(data.length), top = bits === 16 ? 65535 : 255;
  for (let i = 0; i < data.length; i++) q[i] = Math.round((data[i] - lo) / span * top);
  return { bytes: new Uint8Array(q.buffer), lo, hi };
}
export function decodeVolume(bytes, n, lo, hi, bits = 8) {
  if (!Number.isSafeInteger(n) || n < 0 || n * (bits === 16 ? 2 : 1) > bytes.byteLength) throw new Error(`a volume frame of ${n} values holds ${bytes.byteLength} bytes`);
  const top = bits === 16 ? 65535 : 255, q = bits === 16 ? new Uint16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + n * 2)) : bytes, out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = lo + q[i] / top * (hi - lo);
  return out;
}
