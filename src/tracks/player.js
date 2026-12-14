// Playing tracks back (pages and Node; no three.js): where every part of a baked run is at any time, scrubbed forwards or
// back. loadTracks(url (the folder) | { load(file) -> ArrayBuffer }) -> tracks:
//   fps, frames, duration, manifest, parts (names), points (names), index(name) (a part's index, -1 if none),
//   pose(k, t, out) -> { p: [x, y, z], q: [x, y, z, w] } (k a part's index or name; positions blended, rotations by
//     slerp between the frames either side of t; before a part's first movement it is where it starts, after its last
//     where it ends), apply(k, t, object) (sets object.position and object.quaternion: any three.js Object3D),
//   matrix(k, t, out16) (column-major, for an InstancedMesh's setMatrixAt), pointsAt(name, t, out) (a point set at t:
//     Float32Array of n x 3, blended), moving(k, t) (whether the part moves at t)
// The binary is gzipped; a server that unpacks it on the way (Content-Encoding) is fine too.
import { TRACKS_FORMAT, TRACKS_LIMITS, checkTracks, decodeRigid, decodePointFrames } from './format.js';
export * from './format.js';

// A file as stored, unpacked (when it is gzipped) to at most max bytes: a small gzip file can unpack to gigabytes. In Node
// zlib stops at the limit itself (maxOutputLength). Elsewhere (pages) the packed bytes go into the decompressor 4 KiB at a
// time, so one step can unpack to only a few MB before the running count is checked, and the output goes into one buffer
// of max bytes (never a second copy).
const GZ_SLICE = 4096;
export async function gunzipBounded(buf, max) {
  const b = new Uint8Array(buf), tooBig = () => new Error(`tracks: the binary unpacks to more than the ${max} bytes its manifest says`);
  if (!(b[0] === 0x1f && b[1] === 0x8b)) { if (b.byteLength > max) throw tooBig(); return b; }
  if (typeof process !== 'undefined' && process.versions?.node) {
    const { gunzipSync } = await import('node:zlib');
    let out;
    try { out = gunzipSync(b, { maxOutputLength: Math.max(1, max) }); } catch (e) { if (e?.code === 'ERR_BUFFER_TOO_LARGE' || e instanceof RangeError) throw tooBig(); throw e; }
    if (out.byteLength > max) throw tooBig();
    return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
  }
  let at = 0;
  const source = new ReadableStream({
    pull(c) { if (at >= b.byteLength) { c.close(); return; } c.enqueue(b.subarray(at, Math.min(at + GZ_SLICE, b.byteLength))); at += GZ_SLICE; },
  }, { highWaterMark: 0 });
  const reader = source.pipeThrough(new DecompressionStream('gzip')).getReader(), out = new Uint8Array(max);
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (n + value.byteLength > max) { await reader.cancel().catch(() => {}); throw tooBig(); }
    out.set(value, n); n += value.byteLength;
  }
  return n === max ? out : out.subarray(0, n);
}

// A response's body, given up as soon as it passes max bytes (a server may send anything).
async function readCapped(r, max, file) {
  const tooBig = () => new Error(`tracks: ${file} is more than ${max} bytes`);
  const len = Number(r.headers?.get?.('content-length'));
  if (Number.isFinite(len) && len > max) { await r.body?.cancel?.().catch(() => {}); throw tooBig(); }
  if (!r.body?.getReader) { const a = await r.arrayBuffer(); if (a.byteLength > max) throw tooBig(); return a; }
  const reader = r.body.getReader(), parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { await reader.cancel().catch(() => {}); throw tooBig(); }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.byteLength; }
  return out.buffer;
}

export async function loadTracks(src) {
  const load = typeof src === 'string'
    ? async (file, max) => { const r = await fetch(`${src.replace(/\/$/, '')}/${file}`); if (!r.ok) throw new Error(`tracks: ${file}: ${r.status}`); return readCapped(r, max, file); }
    : src.load;
  const json = new Uint8Array(await load('tracks.json', TRACKS_LIMITS.json));
  if (json.byteLength > TRACKS_LIMITS.json) throw new Error(`tracks: tracks.json is more than ${TRACKS_LIMITS.json} bytes`);
  const M = JSON.parse(new TextDecoder().decode(json));
  if (M?.format !== TRACKS_FORMAT) throw new Error(`not Daedala tracks (format ${JSON.stringify(M?.format)})`);
  // (the manifest checked before its binary is asked for: its name, and how many bytes it may unpack to)
  const need = checkTracks(M);
  const cap = need + (1 << 16), stored = await load(M.file ?? 'tracks.bin', cap);
  if (stored.byteLength > cap) throw new Error(`tracks: ${M.file ?? 'tracks.bin'} is more than ${cap} bytes`);
  const bin = await gunzipBounded(stored, need);
  return tracksFrom(M, bin);
}

export function tracksFrom(M, bin) {
  checkTracks(M, bin?.byteLength ?? 0);
  const rigid = M.parts.map(p => decodeRigid(bin.subarray(p.offset, p.offset + p.count * 20), p.count));
  const pts = (M.points ?? []).map(p => decodePointFrames(bin.subarray(p.offset, p.offset + p.count * p.n * 6), p.n, p.count, p.box));
  const idx = new Map(M.parts.map((p, k) => [p.name, k])), pidx = new Map((M.points ?? []).map((p, k) => [p.name, k]));
  const fps = M.fps, duration = (M.frames - 1) / fps;
  const at = (p, t) => {
    // the frame index within the part's stored frames and the blend toward the next
    const f = Math.min(Math.max(t * fps, 0), M.frames - 1), local = f - p.first;
    if (local <= 0) return [0, 0, 0];
    if (local >= p.count - 1) return [p.count - 1, p.count - 1, 0];
    const a = Math.floor(local); return [a, a + 1, local - a];
  };
  const kOf = k => (typeof k === 'string' ? idx.get(k) ?? -1 : k);
  const tracks = {
    manifest: M, fps, frames: M.frames, duration, parts: M.parts.map(p => p.name), points: (M.points ?? []).map(p => p.name),
    index: name => idx.get(name) ?? -1,
    pose(k, t, out = { p: [0, 0, 0], q: [0, 0, 0, 1] }) {
      const i = kOf(k); if (i < 0) throw new Error(`tracks: no part ${JSON.stringify(k)}`);
      const d = rigid[i], [a, b, s] = at(M.parts[i], t), A = a * 7, B = b * 7;
      for (let c = 0; c < 3; c++) out.p[c] = d[A + c] + (d[B + c] - d[A + c]) * s;
      let dot = 0; for (let c = 0; c < 4; c++) dot += d[A + 3 + c] * d[B + 3 + c];
      const sg = dot < 0 ? -1 : 1; dot = Math.abs(dot);
      if (s === 0 || dot > 0.9995) {
        let l = 0; for (let c = 0; c < 4; c++) { out.q[c] = d[A + 3 + c] + (sg * d[B + 3 + c] - d[A + 3 + c]) * s; l += out.q[c] ** 2; }
        l = Math.sqrt(l) || 1; for (let c = 0; c < 4; c++) out.q[c] /= l;
      } else {
        const th = Math.acos(dot), sn = Math.sin(th), wa = Math.sin((1 - s) * th) / sn, wb = Math.sin(s * th) / sn * sg;
        for (let c = 0; c < 4; c++) out.q[c] = d[A + 3 + c] * wa + d[B + 3 + c] * wb;
      }
      return out;
    },
    apply(k, t, object) { const o = this.pose(k, t); object.position.set(o.p[0], o.p[1], o.p[2]); object.quaternion.set(o.q[0], o.q[1], o.q[2], o.q[3]); return object; },
    matrix(k, t, m = new Float32Array(16), scale = [1, 1, 1]) {
      const { p, q } = this.pose(k, t), [x, y, z, w] = q, [sx, sy, sz] = scale;
      m[0] = (1 - 2 * (y * y + z * z)) * sx; m[1] = 2 * (x * y + z * w) * sx; m[2] = 2 * (x * z - y * w) * sx; m[3] = 0;
      m[4] = 2 * (x * y - z * w) * sy; m[5] = (1 - 2 * (x * x + z * z)) * sy; m[6] = 2 * (y * z + x * w) * sy; m[7] = 0;
      m[8] = 2 * (x * z + y * w) * sz; m[9] = 2 * (y * z - x * w) * sz; m[10] = (1 - 2 * (x * x + y * y)) * sz; m[11] = 0;
      m[12] = p[0]; m[13] = p[1]; m[14] = p[2]; m[15] = 1;
      return m;
    },
    moving(k, t) { const p = M.parts[kOf(k)], f = t * fps; return p.count > 1 && f >= p.first && f <= p.first + p.count - 1; },
    pointsAt(name, t, out = null) {
      const i = pidx.get(name); if (i === undefined) throw new Error(`tracks: no point set ${JSON.stringify(name)}`);
      const p = M.points[i], d = pts[i], n = p.n, [a, b, s] = at(p, t), o = out ?? new Float32Array(n * 3);
      for (let j = 0; j < n * 3; j++) o[j] = d[a * n * 3 + j] + (d[b * n * 3 + j] - d[a * n * 3 + j]) * s;
      return o;
    },
  };
  return tracks;
}
