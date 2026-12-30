// Playing a streamed cache back (pages and Node): createCachePlayer(renderer, { url (the cache's folder) or load(file) ->
// ArrayBuffer (a chunk as stored), ahead (chunks to fetch ahead, 2), loop (true) }) -> a player. Await player.ready, then each
// frame call player.update(t) (seconds into the cache): it fetches and decodes chunks ahead of t, and puts the frame at t on
// the GPU.
// Points: buffers.pos (vec4: xyz, w 1 alive / 0 not), buffers.vel (vec4), buffers.extra (vec4: up to four extra attributes),
// moved on from the stored frame by its velocity to t (so 30 stored frames play smoothly at 60 or 120); NP (the most points)
// and dx (a size for drawing): the shape daedala/solvers/liquid-surface draws from. A whitewater cache (attributes kind, age
// and life: the liquid op's) plays as a whitewater pool: buffers.kind, pos.w its age, vel.w its life (0: none), count, so
// whitewaterMesh draws it and a liquid surface takes it as its foam.
// Volumes: texture (a Data3DTexture of the frame's values), and frameData (Float32Array).
import * as THREE from 'three/webgpu';
import { Fn, If, vec4, instancedArray, instanceIndex, uniform, float, select } from 'three/tsl';
import { FORMAT, decodePoints, decodeVolume } from './format.js';

// What a cache may ask for: a page may be playing a cache from elsewhere, so a manifest's sizes are checked before anything
// is allocated, and a chunk is unpacked to no more than its frames add up to (a small gzip file can unpack to gigabytes).
export const CACHE_LIMITS = { points: 1 << 24, voxels: 1 << 27, chunk: 1 << 30 };
const CHUNK_FILE = /^[A-Za-z0-9._-]+$/;
const count = (x, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(x) && x >= 0 && x <= max;

// Throws when a manifest is not one this player can play safely; returns, per chunk, the bytes its frames add up to.
export function checkManifest(M) {
  const bad = why => { throw new Error(`not a playable Daedala cache: ${why}`); };
  if (M === null || typeof M !== 'object' || M.format !== FORMAT) bad(`format ${JSON.stringify(M?.format)}`);
  if (M.kind === 'points') {
    if (!count(M.maxCount, CACHE_LIMITS.points)) bad(`maxCount ${JSON.stringify(M.maxCount)} (at most ${CACHE_LIMITS.points})`);
    if (M.attributes !== undefined && !Array.isArray(M.attributes)) bad('attributes is not a list');
  } else if (M.kind === 'volume') {
    if (!Array.isArray(M.dims) || M.dims.length !== 3 || !M.dims.every(d => count(d) && d > 0) || M.dims[0] * M.dims[1] * M.dims[2] > CACHE_LIMITS.voxels) bad(`dims ${JSON.stringify(M.dims)} (at most ${CACHE_LIMITS.voxels} values)`);
  } else bad(`kind ${JSON.stringify(M.kind)}`);
  if (!Array.isArray(M.chunks) || !Array.isArray(M.frameIndex) || M.frames !== M.frameIndex.length) bad('its chunks and frames do not agree');
  for (const c of M.chunks) if (!c || typeof c.file !== 'string' || !CHUNK_FILE.test(c.file) || c.file === '.' || c.file === '..') bad(`chunk file ${JSON.stringify(c?.file)}`);
  const need = M.chunks.map(() => 0);
  for (const f of M.frameIndex) {
    if (!f || !count(f.chunk) || f.chunk >= M.chunks.length || !count(f.offset) || !count(f.bytes)) bad('a frame has a bad chunk, offset or length');
    need[f.chunk] = Math.max(need[f.chunk], f.offset + f.bytes);
    if (need[f.chunk] > CACHE_LIMITS.chunk) bad(`a chunk of more than ${CACHE_LIMITS.chunk} bytes`);
  }
  return need;
}

// A chunk as stored, unpacked (when it is gzipped) to at most max bytes.
export async function gunzip(buf, max = CACHE_LIMITS.chunk) {
  // (a server that sends the .gz chunks with Content-Encoding: gzip, as Vite's does, has the browser unpack them on the way:
  // they arrive plain, and unpacking them again failed every chunk)
  const b = new Uint8Array(buf);
  if (!(b[0] === 0x1f && b[1] === 0x8b)) return b;
  const tooBig = () => new Error(`a cache chunk unpacks to more than ${max} bytes`);
  if (typeof DecompressionStream !== 'undefined') {
    const reader = new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip')).getReader(), parts = [];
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
    return out;
  }
  const { gunzipSync } = await import('node:zlib');
  try { return new Uint8Array(gunzipSync(b, { maxOutputLength: Math.max(1, max) })); } catch (e) { if (e?.code === 'ERR_BUFFER_TOO_LARGE' || e instanceof RangeError) throw tooBig(); throw e; }
}

export function createCachePlayer(renderer, o) {
  const load = o.load ?? (async file => (await fetch(`${o.url.replace(/\/$/, '')}/${file}`)).arrayBuffer());
  const chunks = new Map();   // chunk index -> Promise<Uint8Array>
  let M = null, NP = 0, cur = -1, white = null, need = [];
  // Frames on their way, frame -> { n, done }, and the counts of requests: n of the last one, of the one on display. A frame
  // takes as long as its chunk takes to come, so an earlier request may finish after a later one: it is then dropped.
  const coming = new Map();
  let asked = 0, shown = 0;
  const frameNo = t => { const n = M.frames, f = Math.floor(t * M.fps); return o.loop === false ? Math.min(Math.max(f, 0), n - 1) : ((f % n) + n) % n; };
  const U = { frac: uniform(0) };
  const player = {
    manifest: null, NP: 0, dx: o.dx ?? 0.03, buffers: null, texture: null, frameData: null, U, frame: -1,
    ready: (async () => {
      M = JSON.parse(new TextDecoder().decode(new Uint8Array(await load('cache.json'))));
      need = checkManifest(M);
      player.manifest = M;
      if (M.kind === 'points') {
        NP = player.NP = Math.max(1, M.maxCount);
        const base = instancedArray(NP, 'vec4'), vel = instancedArray(NP, 'vec4'), pos = instancedArray(NP, 'vec4'), extra = instancedArray(NP, 'vec4');
        player.buffers = { pos, vel, extra, base };
        const at = name => (M.attributes ?? []).findIndex(a => a.name === name);
        if (at('kind') >= 0 && at('life') >= 0) { white = { kind: at('kind'), age: at('age'), life: at('life') }; player.buffers.kind = instancedArray(NP, 'float'); player.count = NP; }
        player.move = Fn(() => {
          const b = base.element(instanceIndex), v = vel.element(instanceIndex);
          pos.element(instanceIndex).assign(vec4(b.xyz.add(v.xyz.mul(U.frac)), b.w));
        })().compute(NP);
        // (the size to draw at: the cell size the run kept in its manifest, else a guess from how many points fill the box)
        if (!o.dx && M.meta?.dx) player.dx = M.meta.dx;
        else if (!o.dx && M.box) player.dx = Math.cbrt((M.box[1][0] - M.box[0][0]) * (M.box[1][1] - M.box[0][1]) * (M.box[1][2] - M.box[0][2]) * 8 / Math.max(M.maxCount, 1)) * 0.5;
      } else {
        const [a, b, c] = M.dims;
        player.frameData = new Float32Array(a * b * c);
        const tex = new THREE.Data3DTexture(player.frameData, a, b, c);
        tex.format = THREE.RedFormat; tex.type = THREE.FloatType; tex.minFilter = tex.magFilter = THREE.LinearFilter; tex.unpackAlignment = 1; tex.needsUpdate = true;
        player.texture = tex;
      }
      return player;
    })(),
    chunkOf(f) { return M.frameIndex[f].chunk; },
    fetchChunk(k) {
      if (k < 0 || k >= M.chunks.length) return null;
      if (!chunks.has(k)) chunks.set(k, load(M.chunks[k].file).then(b => gunzip(b, need[k])));
      return chunks.get(k);
    },
    // the frame at time t: fetch what is coming, use the frame if it is here (else keep showing the last one)
    async frameAt(f) {
      const idx = M.frameIndex[f], data = await this.fetchChunk(idx.chunk), bytes = data.subarray(idx.offset, idx.offset + idx.bytes);
      return M.kind === 'points' ? decodePoints(bytes, M.box, M.attributes, M.velocity) : decodeVolume(bytes, M.dims[0] * M.dims[1] * M.dims[2], idx.lo, idx.hi, M.bits);
    },
    update(t) {
      if (!M) return;
      const fpos = t * M.fps, f = frameNo(t);
      U.frac.value = M.kind === 'points' ? Math.min(Math.max(fpos - Math.floor(fpos), 0), 1) / M.fps : 0;
      const k = M.frameIndex[f].chunk;
      for (let a = 0; a <= (o.ahead ?? 2); a++) this.fetchChunk(o.loop === false ? Math.min(k + a, M.chunks.length - 1) : (k + a) % M.chunks.length);
      // drop chunks well behind
      for (const key of chunks.keys()) if (key < k - 1 && !(o.loop !== false && k >= M.chunks.length - 2)) chunks.delete(key);
      // (a chunk that failed to arrive is asked for again next time, not kept as a failure)
      const n = ++asked;
      if (f === cur) shown = n;                          // (on display already: whatever is still on its way was asked for before)
      else if (coming.has(f)) coming.get(f).n = n;
      else {
        const r = { n };
        r.done = this.frameAt(f).then(d => { if (r.n > shown) { shown = r.n; this.upload(f, d); } }, () => { chunks.delete(M.frameIndex[f].chunk); }).finally(() => coming.delete(f));
        coming.set(f, r);
      }
      if (M.kind === 'points' && this.frame >= 0) renderer.compute(this.move);
    },
    upload(f, d) {
      cur = f; this.frame = f;
      if (M.kind === 'volume') { this.frameData.set(d); this.texture.needsUpdate = true; return; }
      const { base, vel, extra } = this.buffers, b = base.value.array, v = vel.value.array, e = extra.value.array;
      b.fill(0); v.fill(0);
      for (let i = 0; i < d.count; i++) {
        b[i * 4] = d.P[i * 3]; b[i * 4 + 1] = d.P[i * 3 + 1]; b[i * 4 + 2] = d.P[i * 3 + 2]; b[i * 4 + 3] = 1;
        if (d.v) { v[i * 4] = d.v[i * 3]; v[i * 4 + 1] = d.v[i * 3 + 1]; v[i * 4 + 2] = d.v[i * 3 + 2]; v[i * 4 + 3] = 1; }
        for (let a = 0; a < Math.min(4, d.extras.length); a++) e[i * 4 + a] = d.extras[a][i];
      }
      // (a whitewater pool's: age in pos.w, life in vel.w, the kind on its own; past the frame's count, none alive)
      if (white) {
        const k = this.buffers.kind.value.array; k.fill(0);
        for (let i = 0; i < d.count; i++) { b[i * 4 + 3] = white.age >= 0 ? d.extras[white.age][i] : 0; v[i * 4 + 3] = Math.max(d.extras[white.life][i], 1e-3); k[i] = Math.round(d.extras[white.kind][i]); }
        this.buffers.kind.value.needsUpdate = true;
      }
      base.value.needsUpdate = true; vel.value.needsUpdate = true; extra.value.needsUpdate = true;
    },
    // (for stills, tests and tools: wait until the frame at t is on the GPU; it stays until update or settle asks for another)
    async settle(t) { this.update(t); await coming.get(frameNo(t))?.done; this.update(t); },
  };
  void If; void float; void select;
  return player;
}
