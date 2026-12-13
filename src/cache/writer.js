// Writing a streamed cache (Node): createCacheWriter(dir, { kind: 'points' | 'volume', fps, box (points), attributes:
// [{ name, min, max }] (points' extras), velocity (bool, points), dims, origin, dx, bits (volume), framesPerChunk, meta (an
// object kept in the manifest as it is: what a page needs to play the run in its place, a sea's clock, say) })
// -> { add(frame), close() -> manifest }. A points frame: { P: Float32Array (xyz), v?, extras?: { name: Float32Array } };
// a volume frame: { data: Float32Array }.
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { FORMAT, VERSION, encodePoints, encodeVolume } from './format.js';

export function createCacheWriter(dir, o) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const per = o.framesPerChunk ?? 15, attrs = o.attributes ?? [], frameIndex = [], chunks = [];
  let pending = [], maxCount = 0, total = 0;
  const flush = () => {
    if (!pending.length) return;
    const k = chunks.length, file = `c${String(k).padStart(5, '0')}.bin.gz`, raw = Buffer.concat(pending.map(p => Buffer.from(p.bytes.buffer, p.bytes.byteOffset, p.bytes.byteLength)));
    const gz = gzipSync(raw, { level: 6 });
    writeFileSync(join(dir, file), gz);
    let off = 0;
    for (const p of pending) { frameIndex.push({ chunk: k, offset: off, bytes: p.bytes.byteLength, ...p.meta }); off += p.bytes.byteLength; }
    chunks.push({ file, first: frameIndex.length - pending.length, count: pending.length, bytes: gz.length });
    total += gz.length; pending = [];
  };
  return {
    add(frame) {
      if (o.kind === 'volume') {
        const e = encodeVolume(frame.data, o.bits ?? 8);
        pending.push({ bytes: e.bytes, meta: { lo: e.lo, hi: e.hi } });
      } else {
        const e = encodePoints(frame.P, o.velocity === false ? null : frame.v, attrs.map(a => frame.extras?.[a.name] ?? new Float32Array(frame.P.length / 3)), o.box, attrs);
        maxCount = Math.max(maxCount, e.count);
        pending.push({ bytes: e.bytes, meta: { count: e.count, vmax: e.vmax } });
      }
      if (pending.length >= per) flush();
    },
    close() {
      flush();
      const manifest = { format: FORMAT, version: VERSION, kind: o.kind, fps: o.fps, frames: frameIndex.length, chunks, frameIndex, bytes: total, ...(o.meta ? { meta: o.meta } : {}),
        ...(o.kind === 'volume' ? { dims: o.dims, origin: o.origin, dx: o.dx, bits: o.bits ?? 8 } : { box: o.box, maxCount, attributes: attrs, velocity: o.velocity !== false }) };
      writeFileSync(join(dir, 'cache.json'), JSON.stringify(manifest));
      return manifest;
    },
  };
}

// Only the points a surface needs: those within `depth` metres of the top of their layer of water in their column (columns `dx`
// wide in x and z; a layer is a run of points with no gap of more than a cell and a half), so a cache of a deep body of water
// keeps its skin and what is thrown up, not its interior; and water under spray or a sheet thrown over it keeps its own skin
// (taking only the top of each column, it lost it, and the surface drawn from the cache had holes under every splash).
// keep(x, z, top) (optional): whether a layer whose top is at that height, in the column centred at x, z, is kept at all
// (at sea: only what stands clear of the sea). P: xyz per point; returns the indices kept, in order.
export function nearTop(P, { dx, depth, keep = null }) {
  const n = P.length / 3, cols = new Map();
  for (let i = 0; i < n; i++) { const k = `${Math.floor(P[i * 3] / dx)},${Math.floor(P[i * 3 + 2] / dx)}`; let c = cols.get(k); if (!c) cols.set(k, (c = [])); c.push(i); }
  const out = new Uint8Array(n), gap = 1.5 * dx;
  for (const [k, c] of cols) {
    c.sort((a, b) => P[b * 3 + 1] - P[a * 3 + 1]);
    const [ci, ck] = k.split(',').map(Number), x = (ci + 0.5) * dx, z = (ck + 0.5) * dx;
    let top = Infinity, on = true;
    for (let q = 0; q < c.length; q++) {
      const y = P[c[q] * 3 + 1];
      if (q === 0 || P[c[q - 1] * 3 + 1] - y > gap) { top = y; on = !keep || keep(x, z, top); }
      if (on && top - y <= depth) out[c[q]] = 1;
    }
  }
  const kept = []; for (let i = 0; i < n; i++) if (out[i]) kept.push(i);
  return kept;
}
