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
// What a manifest may ask for (a page may load tracks from elsewhere): checked before anything is fetched or allocated. bytes:
// the binary, unpacked; decoded: all the parts and point sets together once decoded (float32); json: tracks.json itself.
// (bytes is the most the decoded cap allows packed: a rigid frame is 20 bytes packed and 28 decoded, a point 6 and 12)
export const TRACKS_LIMITS = { frames: 1 << 22, parts: 1 << 16, points: 1 << 22, sets: 1 << 12, bytes: Math.ceil((1 << 29) * 20 / 28), decoded: 1 << 29, json: 1 << 26 };
// tracks.bin's name in the manifest: one plain file in the tracks folder
export const TRACKS_FILE = /^[A-Za-z0-9._-]+$/;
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
  if (!Number.isSafeInteger(count) || count < 0) throw new Error(`a rigid track of ${count} frames`);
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
  if (!Number.isSafeInteger(n) || n < 0 || !Number.isSafeInteger(count) || count < 0) throw new Error(`a point track of ${count} frames of ${n} points`);
  if (bytes.byteLength < count * n * 6) throw new Error(`a point track of ${count} frames of ${n} points holds ${bytes.byteLength} bytes`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), out = new Float32Array(count * n * 3), ext = [0, 1, 2].map(c => box[1][c] - box[0][c]);
  for (let i = 0; i < count * n * 3; i++) out[i] = box[0][i % 3] + dv.getUint16(i * 2, true) / 65535 * ext[i % 3];
  return out;
}
// Throws when a manifest is not one a player can read safely (a page may load tracks from elsewhere); returns the bytes of
// the unpacked binary its parts and point sets reach (what tracks.bin must hold, and all it may be unpacked to). binBytes:
// the binary's length, when it is known. Every entry is checked on its own and all of them together: what they decode to
// adds up across them (entries that share bytes each decode their own copy), and that sum is capped.
export function checkTracks(M, binBytes = Infinity) {
  const bad = why => { throw new Error(`not readable Daedala tracks: ${why}`); };
  const int = (x, max) => Number.isSafeInteger(x) && x >= 0 && x <= max;
  const finite3 = v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
  if (!M || typeof M !== 'object' || M.format !== TRACKS_FORMAT) bad(`format ${JSON.stringify(M?.format)}`);
  if (!int(M.frames, TRACKS_LIMITS.frames) || M.frames < 1 || !Number.isFinite(M.fps) || !(M.fps > 0)) bad('frames or fps');
  if (M.file !== undefined && (typeof M.file !== 'string' || !TRACKS_FILE.test(M.file) || M.file === '.' || M.file === '..')) bad(`file ${JSON.stringify(M.file)}`);
  const points = M.points ?? [];
  if (!Array.isArray(M.parts) || M.parts.length > TRACKS_LIMITS.parts) bad('parts');
  if (!Array.isArray(points) || points.length > TRACKS_LIMITS.sets) bad('points');
  const limit = Math.min(binBytes, TRACKS_LIMITS.bytes);
  let need = 0, decoded = 0, packed = 0;
  const span = (p, what, frameBytes) => {
    if (!int(p.first, M.frames) || !int(p.count, M.frames) || p.count < 1 || p.first + p.count > M.frames || !int(p.offset, TRACKS_LIMITS.bytes)) bad(what);
    const end = p.offset + p.count * frameBytes;
    if (!(end <= limit)) bad(`${what}: past the end of the binary`);
    need = Math.max(need, end); packed += p.count * frameBytes;
  };
  for (const p of M.parts) {
    if (!p || typeof p !== 'object') bad('a part that is not an object');
    span(p, `part ${JSON.stringify(p.name)}`, RIGID);
    decoded += p.count * 7 * 4;
    if (decoded > TRACKS_LIMITS.decoded) bad(`more than ${TRACKS_LIMITS.decoded} bytes once decoded`);
  }
  for (const p of points) {
    if (!p || typeof p !== 'object') bad('a point set that is not an object');
    if (!int(p.n, TRACKS_LIMITS.points) || p.n < 1) bad(`points ${JSON.stringify(p.name)}`);
    if (!Array.isArray(p.box) || p.box.length !== 2 || !finite3(p.box[0]) || !finite3(p.box[1])) bad(`points ${JSON.stringify(p.name)}: box`);
    span(p, `points ${JSON.stringify(p.name)}`, p.n * 6);
    decoded += p.count * p.n * 3 * 4;
    if (decoded > TRACKS_LIMITS.decoded) bad(`more than ${TRACKS_LIMITS.decoded} bytes once decoded`);
  }
  // the writer packs entries end to end from 0, so the bytes they reach are never more than the bytes they hold: a manifest
  // with gaps (an entry far out in an otherwise empty binary) would make a small file unpack to a huge one
  if (need > packed) bad(`entries reach ${need} bytes but hold only ${packed} (gaps in the binary)`);
  return need;
}
export const RIGID_BYTES = RIGID;
