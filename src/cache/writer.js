// Writing a streamed cache (Node): createCacheWriter(dir, { root (the folder the cache must stay in: required), kind:
// 'points' | 'volume', fps, box (points), attributes: [{ name, min, max }] (points' extras), velocity (bool, points), dims,
// origin, dx, bits (volume), framesPerChunk, meta (an object kept in the manifest as it is: what a page needs to play the run
// in its place, a sea's clock, say) }) -> { add(frame), close() -> manifest }. A points frame: { P: Float32Array (xyz), v?,
// extras?: { name: Float32Array } }; a volume frame: { data: Float32Array }.
// The folder is looked at where it really is (confine: inside root, links followed, and through MCP inside the server's
// root) before anything is made or removed in it, and only a cache's own files are removed from it (cache.json and its
// chunks, never a folder or anything else); every file is written by an exclusive temporary file and a rename, so nothing
// is ever written through a link, a pipe or a device that stands where a file goes.
import { closeSync, fchmodSync, fstatSync, ftruncateSync, openSync, writeFileSync, renameSync, unlinkSync, readdirSync, lstatSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { FORMAT, VERSION, encodePoints, encodeVolume } from './format.js';
import { confine, fileIn, isInside, isStrictlyInside, makeFolder, mkdirIn, realish, removePlainFile } from '../project/confine.js';
import { DaedalaError } from '../errors.js';

// Write a file by an exclusive temporary file next to it and a rename: whatever stood at the path (a link, a pipe, a device,
// an old file) is replaced, never written through or waited on. `file` is a path its caller has confined. The temporary
// file's name has random bytes in it and is made only if nothing stands there ('wx'), so two writers of one file (two
// requests to the console, two processes) never share one. mode: the file's (0o600 for a private one), set on the temporary
// file before a byte goes in, whatever the umask.
// real: `file` is the real path confine returned (no link on it). The temporary file is then checked once made, before a
// byte goes in: its folder's path still has no link on it (realish gives it back unchanged), the path names the file just
// made, and that file has no other name (its link count is 1: a hard link made to it from elsewhere would keep the data
// there after the rename). After the data is in, and again just before the rename, it is looked at once more: still the
// one name, still at the path, the folder still the one checked; else the file is emptied (the data taken back) and the
// write refused (why 'moved'). On POSIX the file stays open across the rename and is looked at after it: still one name,
// now at `file` itself, in the folder checked; else it is emptied and the write refused, so data a racer made land
// elsewhere (by a hard link, or by moving the temporary file and swapping the folder for a link in the moment before the
// rename) is taken back from wherever it is. The temporary file is removed again when the write fails only while it is
// still the file this made at its own name (never another file that stands at that name where a link leads) and, for real,
// in the folder checked: once data went in, never through a swapped-in link (it is left there, emptied); one a link swapped
// in before it was made put elsewhere, refused at the first look with nothing in it, is removed again at once.
// What is left (Node has no renameat or unlinkat): in the moment between the last look and the rename, a process that swaps
// a folder on the path for a link, and moves the temporary file to where it leads, makes the rename replace the file of that
// name there, and what replaces it is then emptied; in the moment between the look and the removal of an empty temporary
// file, it can have a file of that very name removed where a link it swapped in leads. Both need a process that can already
// write in the folder the link leads to. On Windows the file is closed before the rename, so the look after it is not made:
// there, a process in that moment can also keep the data by a hard link, or have it land where the link leads.
const KEEP_OPEN = process.platform !== 'win32';
export function writeFileExclusive(file, data, { real = false, mode } = {}) {
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`, fd = openSync(tmp, 'wx', mode ?? 0o666);
  let st = null, open = true, wrote = false;
  try { st = fstatSync(fd); } catch { /* checked below */ }
  // (the path still names the file just made; and, for real, in the folder checked)
  const isOurs = () => { try { const l = lstatSync(tmp); return !!st && l.ino === st.ino && l.dev === st.dev; } catch { return false; } };
  const inFolder = () => { try { return realish(dirname(file)) === dirname(file); } catch { return false; } };
  const ours = () => isOurs() && (!real || inFolder());
  const oneName = () => { try { return fstatSync(fd).nlink === 1; } catch { return false; } };
  // (removed again only while its name still names that file and, for real, while its folder is still the one checked or
  // nothing was written in it: never another file that stands at that name somewhere a link leads, never a file that held
  // data through a link)
  const drop = () => { if (real ? ours() || (!wrote && isOurs()) : (!st || isOurs())) { try { unlinkSync(tmp); } catch { /* gone */ } } };
  const takeBack = () => { if (open) { try { ftruncateSync(fd, 0); } catch { /* refused anyway */ } } };
  const close = () => { if (open) { open = false; try { closeSync(fd); } catch { /* closed */ } } };
  const moved = () => new DaedalaError('bad_file', `The folder of ${file} changed while it was written (a link came onto its path, or another name onto the file), so nothing is written there.`, { hint: 'Something is changing the project\'s folders as Daedala writes: try again once it has stopped.', details: { why: 'moved' } });
  try {
    if (mode !== undefined) fchmodSync(fd, mode);
    if (real && !(st && st.nlink === 1 && ours())) throw moved();
    wrote = true;
    writeFileSync(fd, data);
    // (the last look before the rename: one name, at the path, in the folder checked)
    if (real && !(oneName() && ours())) throw moved();
  } catch (e) { if (real && wrote) takeBack(); close(); drop(); throw e; }
  if (!KEEP_OPEN) close();
  try { renameSync(tmp, file); } catch (e) { if (real) takeBack(); close(); drop(); throw e; }
  if (real && open) {
    // (where the rename put it: at `file` itself, the folder still the one checked, the one name it has)
    let landed = false;
    try { const l = lstatSync(file); landed = !!st && l.ino === st.ino && l.dev === st.dev && oneName() && inFolder(); } catch { landed = false; }
    if (!landed) { takeBack(); close(); throw moved(); }
  }
  close();
}

// The folder writeFilesIn fills, where it really is: made (make) with the folders missing on the way, or only looked at
// (a caller that checks before it works, such as demo before it cooks: then null when it is not there yet). Below the
// working folder (a repository the person did not make may be the working folder) no step may be a link unless followLink:
// the folder is where its path names it under the working folder's real path. A folder named out of the working folder is
// the person's own path, followed to its last step, which is not a link unless followLink. followLink: the folder the person
// named may be a link, to the folder they mean (init, plugin new --dir), and is followed where it leads.
export function folderToFill(dir, { what = 'This folder', followLink = false, make = true } = {}) {
  const abs = resolve(String(dir));   // (a trailing slash or a `.` step is no way past the checks: the path as named, resolved)
  const notFolder = () => new DaedalaError('bad_out', `${what} (${abs}) is not a folder.`, { hint: 'Give a folder: one that is new, or a plain folder.' });
  if (followLink) {
    const at = realish(abs);
    if (make) return makeFolder(at, { what, code: 'bad_out' });
    let st = null;
    try { st = lstatSync(at); } catch { return null; }
    if (!st.isDirectory()) throw notFolder();
    return at;
  }
  const cwd = resolve('.'), from = isInside(cwd, abs) ? cwd : dirname(abs);
  let at = make ? makeFolder(realish(from), { what, code: 'bad_out' }) : realish(from);
  for (const seg of relative(from, abs).split(sep).filter(Boolean)) {
    if (make) { at = mkdirIn(at, seg, { what, code: 'bad_out' }); continue; }
    const f = join(at, seg);
    let st = null;
    try { st = lstatSync(f); } catch { return null; }
    if (st.isSymbolicLink()) throw new DaedalaError('bad_out', `${what}: ${f} is a symbolic link (it leads to ${realish(f)}), so nothing is written through it.`, { hint: 'Give a folder that is not a link (the folder it leads to, if that is where you want the files).', details: { why: 'not a plain folder' } });
    if (!st.isDirectory()) throw notFolder();
    at = f;
  }
  let st = null;
  try { st = lstatSync(at); } catch { /* refused below */ }
  if (!st?.isDirectory()) throw notFolder();
  return at;
}

// New files a person asked for, in a folder they named: `daedala init`'s project, `plugin new`'s plugin, `daedala demo`'s
// gallery. files: { 'a/b/name': text } (folders and the file's name joined by '/'; each a plain name: no '.', '..', '\' or
// NUL, all checked before anything is made). The folder is found and made by folderToFill: never through a link below the
// working folder (an untrusted repository could ship `out` or `daedala-demo` as a link to a folder of yours) unless
// followLink (a folder that must be new or empty, which the person named: init, plugin new --dir). Every folder made in it is
// made in a folder still the one checked and is a plain folder, never a link (mkdirIn); every file is named in its real
// folder at its own name (fileIn) and written by writeFileExclusive real, so a link at a file's name is replaced, never
// written through.
export function writeFilesIn(dir, files, { what = 'This folder', followLink = false } = {}) {
  const lower = what.toLowerCase();
  const plan = Object.entries(files).map(([rel, text]) => {
    const segs = String(rel).split('/');
    if (segs.some(s => !s || s === '.' || s === '..' || /[\\/\0]/.test(s))) throw new DaedalaError('bad_out', `${JSON.stringify(String(rel))} is not a plain path inside ${lower}.`);
    return { segs, text };
  });
  const top = folderToFill(dir, { what, followLink });
  for (const { segs, text } of plan) {
    let folder = top;
    for (const seg of segs.slice(0, -1)) {
      folder = mkdirIn(folder, seg, { what: `A folder of ${lower}`, code: 'bad_out' });
      if (!isStrictlyInside(top, folder)) throw new DaedalaError('bad_out', `${folder} is not inside ${lower} (${top}), so nothing is written in it.`, { details: { why: 'moved' } });
    }
    writeFileExclusive(fileIn(folder, segs[segs.length - 1], { what: `A file of ${lower}`, real: true }), text, { real: true });
  }
  return top;
}

const OWN_FILE = /^(cache\.json|c\d{5}\.bin\.gz)$/;
export function createCacheWriter(dir, o) {
  if (!o?.root) throw new Error('createCacheWriter: o.root (the folder the cache must stay in) is required');
  // (made where the check put it, each folder in its real parent, never through a link that came onto the path since)
  dir = makeFolder(confine(o.root, dir, { what: 'The cache folder' }), { what: 'The cache folder' });
  // (a cache written here before: its own plain files only, each looked at just before, in the folder as checked)
  for (const e of readdirSync(dir, { withFileTypes: true })) if (e.isFile() && OWN_FILE.test(e.name)) removePlainFile(dir, e.name);
  const per = o.framesPerChunk ?? 15, attrs = o.attributes ?? [], frameIndex = [], chunks = [];
  let pending = [], maxCount = 0, total = 0;
  const flush = () => {
    if (!pending.length) return;
    const k = chunks.length, file = `c${String(k).padStart(5, '0')}.bin.gz`, raw = Buffer.concat(pending.map(p => Buffer.from(p.bytes.buffer, p.bytes.byteOffset, p.bytes.byteLength)));
    const gz = gzipSync(raw, { level: 6 });
    writeFileExclusive(fileIn(dir, file, { what: 'A cache chunk', real: true }), gz, { real: true });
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
      writeFileExclusive(fileIn(dir, 'cache.json', { what: 'The cache manifest', real: true }), JSON.stringify(manifest), { real: true });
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
