// Playing tracks back (pages and Node; no three.js): where every part of a baked run is at any time, scrubbed forwards or
// back. loadTracks(url (the folder) | { load(file) -> ArrayBuffer }) -> tracks:
//   fps, frames, duration, manifest, parts (names), points (names), index(name) (a part's index, -1 if none),
//   pose(k, t, out) -> { p: [x, y, z], q: [x, y, z, w] } (k a part's index or name; positions blended, rotations by
//     slerp between the frames either side of t; before a part's first movement it is where it starts, after its last
//     where it ends), apply(k, t, object) (sets object.position and object.quaternion: any three.js Object3D),
//   matrix(k, t, out16) (column-major, for an InstancedMesh's setMatrixAt), pointsAt(name, t, out) (a point set at t:
//     Float32Array of n x 3, blended), moving(k, t) (whether the part moves at t)
// The binary is gzipped; a server that unpacks it on the way (Content-Encoding) is fine too.
import { TRACKS_FORMAT, checkTracks, decodeRigid, decodePointFrames } from './format.js';
export * from './format.js';

async function gunzipAll(buf) {
  const b = new Uint8Array(buf);
  if (!(b[0] === 0x1f && b[1] === 0x8b)) return b;
  if (typeof DecompressionStream !== 'undefined') return new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  const { gunzipSync } = await import('node:zlib');
  return new Uint8Array(gunzipSync(b));
}

export async function loadTracks(src) {
  const load = typeof src === 'string' ? async file => { const r = await fetch(`${src.replace(/\/$/, '')}/${file}`); if (!r.ok) throw new Error(`tracks: ${file}: ${r.status}`); return r.arrayBuffer(); } : src.load;
  const M = JSON.parse(new TextDecoder().decode(new Uint8Array(await load('tracks.json'))));
  if (M?.format !== TRACKS_FORMAT) throw new Error(`not Daedala tracks (format ${JSON.stringify(M?.format)})`);
  const bin = await gunzipAll(await load(M.file ?? 'tracks.bin'));
  checkTracks(M, bin.byteLength);
  return tracksFrom(M, bin);
}

export function tracksFrom(M, bin) {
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
