// Writing a streamed cache (Node): createCacheWriter(dir, { root (the folder the cache must stay in: required), kind:
// 'points' | 'volume', fps, box (points), attributes: [{ name, min, max }] (points' extras), velocity (bool, points), dims,
// origin, dx, bits (volume), framesPerChunk, meta (an object kept in the manifest as it is: what a page needs to play the run
// in its place, a sea's clock, say) }) -> { add(frame), close() -> manifest }. A points frame: { P: Float32Array (xyz), v?,
// extras?: { name: Float32Array } }; a volume frame: { data: Float32Array }.
// The folder is looked at where it really is (confine: inside root, links followed, and through MCP inside the server's
// root) before anything is made or removed in it, and only a cache's own files are removed from it (cache.json and its
// chunks, never a folder or anything else); every file is written by an exclusive temporary file and a rename, so nothing
// is ever written through a link, a pipe or a device that stands where a file goes.
import { closeSync, fstatSync, mkdirSync, openSync, writeFileSync, renameSync, rmSync, readdirSync, lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { FORMAT, VERSION, encodePoints, encodeVolume } from './format.js';
import { confine, fileIn, realish } from '../project/confine.js';
import { DaedalaError } from '../errors.js';

// Write a file by an exclusive temporary file next to it and a rename: whatever stood at the path (a link, a pipe, a device,
// an old file) is replaced, never written through or waited on. `file` is a path its caller has confined.
// real: `file` is the real path confine returned (no link on it). The temporary file is then checked once made, before a
// byte goes in: its folder's path still has no link on it (realish gives it back unchanged) and names the file just made.
// A folder on the path swapped for a link to somewhere else since the check is refused (why 'moved'), and the empty
// temporary file is removed; once the data is in a file made in the checked folder, a later swap can only make the rename
// fail, never put the data elsewhere.
export function writeFileExclusive(file, data, { real = false } = {}) {
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`, fd = openSync(tmp, 'wx');
  try {
    if (real) {
      let ok = false;
      try { const st = fstatSync(fd), l = lstatSync(tmp); ok = st.ino === l.ino && st.dev === l.dev && realish(dirname(file)) === dirname(file); } catch { ok = false; }
      if (!ok) throw new DaedalaError('bad_file', `The folder of ${file} changed while it was written (a link came onto its path), so nothing is written there.`, { hint: 'Something is changing the project\'s folders as Daedala writes: try again once it has stopped.', details: { why: 'moved' } });
    }
    writeFileSync(fd, data);
  } catch (e) { closeSync(fd); rmSync(tmp, { force: true }); throw e; }
  closeSync(fd);
  try { renameSync(tmp, file); } catch (e) { rmSync(tmp, { force: true }); throw e; }
}

const OWN_FILE = /^(cache\.json|c\d{5}\.bin\.gz)$/;
export function createCacheWriter(dir, o) {
  if (!o?.root) throw new Error('createCacheWriter: o.root (the folder the cache must stay in) is required');
  dir = confine(o.root, dir, { what: 'The cache folder' });
  mkdirSync(dir, { recursive: true });
  if (!lstatSync(dir).isDirectory()) throw new Error(`createCacheWriter: ${dir} is not a folder`);
  // (a cache written here before: its own files only)
  for (const e of readdirSync(dir, { withFileTypes: true })) if (!e.isDirectory() && OWN_FILE.test(e.name)) rmSync(join(dir, e.name), { force: true });
  const per = o.framesPerChunk ?? 15, attrs = o.attributes ?? [], frameIndex = [], chunks = [];
  let pending = [], maxCount = 0, total = 0;
  const flush = () => {
    if (!pending.length) return;
    const k = chunks.length, file = `c${String(k).padStart(5, '0')}.bin.gz`, raw = Buffer.concat(pending.map(p => Buffer.from(p.bytes.buffer, p.bytes.byteOffset, p.bytes.byteLength)));
    const gz = gzipSync(raw, { level: 6 });
    writeFileExclusive(fileIn(dir, file, { what: 'A cache chunk' }), gz, { real: true });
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
      writeFileExclusive(fileIn(dir, 'cache.json', { what: 'The cache manifest' }), JSON.stringify(manifest), { real: true });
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
