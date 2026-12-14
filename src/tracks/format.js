// Daedala's tracks: where every part of a run was at every frame, compact, for pages to play back and scrub. Rigid parts
// (bodies, pieces) keep a position and a rotation a frame; point sets (cloth, rope ends, anything whose points move) keep
// their points, quantized to their box. A part that stands still keeps only the frames between its first and last
// movement (before them it is where it starts, after them where it ends). Browser-safe, shared by the writer (Node) and the
// player.
//
// A tracks folder: tracks.json (the manifest) and tracks.bin (gzipped). manifest: { format: 'daedala-tracks', version: 1,
// fps, frames, file, bytes, parts: [{ name, first, count, offset, ...meta }], points: [{ name, n, first, count, offset, box:
// [[x, y, z], [x, y, z]], ...meta }], meta }. A rigid frame is 20 bytes: x, y, z (float32), then the rotation's x, y, z, w
// (int16, times 32767). A point frame is 6 bytes a point: x, y, z as uint16 across the box.
export const TRACKS_FORMAT = 'daedala-tracks', TRACKS_VERSION = 1;
export const TRACKS_LIMITS = { frames: 1 << 22, parts: 1 << 16, points: 1 << 22, bytes: 1 << 30 };
const RIGID = 20;

// the frames of a part that differ from their neighbours: [first, last] (inclusive), or [0, 0] when it never moves
export function movingSpan(data, frames, stride, eps = 1e-6) {
  const same = (a, b) => { for (let c = 0; c < stride; c++) if (Math.abs(data[a * stride + c] - data[b * stride + c]) > eps) return false; return true; };
  let first = -1, last = 0;
  for (let f = 1; f < frames; f++) if (!same(f, f - 1)) { if (first < 0) first = f - 1; last = f; }
  return first < 0 ? [0, 0] : [first, last];
}

export function encodeRigid(data, first, count) {
  const out = new Uint8Array(count * RIGID), dv = new DataView(out.buffer);
  let px = 0, py = 0, pz = 0, pw = 1;
  for (let k = 0; k < count; k++) {
    const s = (first + k) * 7, o = k * RIGID;
    // (each rotation on the same side as the last, so playback never blends a rotation with its double)
    const sg = data[s + 3] * px + data[s + 4] * py + data[s + 5] * pz + data[s + 6] * pw < 0 ? -1 : 1, l = Math.hypot(data[s + 3], data[s + 4], data[s + 5], data[s + 6]) || 1;
    px = sg * data[s + 3]; py = sg * data[s + 4]; pz = sg * data[s + 5]; pw = sg * data[s + 6];
    dv.setFloat32(o, data[s], true); dv.setFloat32(o + 4, data[s + 1], true); dv.setFloat32(o + 8, data[s + 2], true);
    for (let c = 0; c < 4; c++) dv.setInt16(o + 12 + c * 2, Math.round(sg * data[s + 3 + c] / l * 32767), true);
  }
  return out;
}
export function decodeRigid(bytes, count) {
  if (bytes.byteLength < count * RIGID) throw new Error(`a rigid track of ${count} frames holds ${bytes.byteLength} bytes`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), out = new Float32Array(count * 7);
  for (let k = 0; k < count; k++) {
    const o = k * RIGID;
    out[k * 7] = dv.getFloat32(o, true); out[k * 7 + 1] = dv.getFloat32(o + 4, true); out[k * 7 + 2] = dv.getFloat32(o + 8, true);
    let l = 0; for (let c = 0; c < 4; c++) { const v = dv.getInt16(o + 12 + c * 2, true) / 32767; out[k * 7 + 3 + c] = v; l += v * v; }
    l = Math.sqrt(l) || 1; for (let c = 0; c < 4; c++) out[k * 7 + 3 + c] /= l;
  }
  return out;
}
export function encodePointFrames(data, n, first, count, box) {
  const out = new Uint8Array(count * n * 6), dv = new DataView(out.buffer), ext = [0, 1, 2].map(c => Math.max(box[1][c] - box[0][c], 1e-9));
  for (let k = 0; k < count; k++) for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) {
    const v = data[((first + k) * n + i) * 3 + c];
    dv.setUint16(((k * n + i) * 3 + c) * 2, Math.round(Math.min(Math.max((v - box[0][c]) / ext[c], 0), 1) * 65535), true);
  }
  return out;
}
export function decodePointFrames(bytes, n, count, box) {
  if (bytes.byteLength < count * n * 6) throw new Error(`a point track of ${count} frames of ${n} points holds ${bytes.byteLength} bytes`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), out = new Float32Array(count * n * 3), ext = [0, 1, 2].map(c => box[1][c] - box[0][c]);
  for (let i = 0; i < count * n * 3; i++) out[i] = box[0][i % 3] + dv.getUint16(i * 2, true) / 65535 * ext[i % 3];
  return out;
}
// Throws when a manifest is not one a player can read safely (a page may load tracks from elsewhere).
export function checkTracks(M, binBytes = Infinity) {
  const bad = why => { throw new Error(`not readable Daedala tracks: ${why}`); };
  const int = (x, max) => Number.isSafeInteger(x) && x >= 0 && x <= max;
  if (!M || typeof M !== 'object' || M.format !== TRACKS_FORMAT) bad(`format ${JSON.stringify(M?.format)}`);
  if (!int(M.frames, TRACKS_LIMITS.frames) || !(M.fps > 0)) bad('frames or fps');
  if (!Array.isArray(M.parts) || M.parts.length > TRACKS_LIMITS.parts || !Array.isArray(M.points ?? [])) bad('parts');
  for (const p of M.parts) { if (!int(p.first, M.frames) || !int(p.count, M.frames) || !int(p.offset, TRACKS_LIMITS.bytes) || p.offset + p.count * RIGID > binBytes) bad(`part ${JSON.stringify(p?.name)}`); }
  for (const p of M.points ?? []) { if (!int(p.n, TRACKS_LIMITS.points) || !int(p.first, M.frames) || !int(p.count, M.frames) || !int(p.offset, TRACKS_LIMITS.bytes) || p.offset + p.count * p.n * 6 > binBytes || !Array.isArray(p.box)) bad(`points ${JSON.stringify(p?.name)}`); }
  return true;
}
export const RIGID_BYTES = RIGID;
