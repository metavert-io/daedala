// The one safe file layer: every file Daedala reads or writes on behalf of a project (its params file, its plugin lockfile,
// everything under its .daedala folder: the cache, the cache index, the run log, graph snapshots, outputs.json) and, through
// MCP, on behalf of the server's root, is looked at where it really is (links followed) before it is opened:
//
//   - through MCP it must be inside the server's root (the run context's box): 'outside_root';
//   - it must be inside the project's real folder: 'outside_project' (or the caller's own code for it). A link that leads
//     out of the project is followed only for a project's state (.daedala and what is in it), and only when that project
//     is trusted here (and, through MCP, only to a place still inside the server's root): a person may keep a trusted
//     project's cache on another disk (`ln -s /Volumes/Big/x .daedala`), but a project from elsewhere never reaches a
//     file outside through a link it brought, and an agent through MCP never reaches one outside its root.
//
// The functions return the real path, which is what the caller then opens where it can (a file that is not there yet is
// made in the checked folder). A path is resolved once and the result checked: a caller never hands a path these return
// back to them as if it were one a project named (statePath finds the project from the .daedala in the path it is given,
// so a resolved path, which may have lost it, has no boundary at all and is refused). The real path is in one canonical form
// (realish: each name as the file system holds it), so paths compared by their text compare the folders themselves.
//
// What they check is the file system as it is at that moment. The readers then open exactly that path (O_NOFOLLOW at its
// last step) and, given real: true, make sure once it is open that no link came onto it since (openPlainFile); the
// writers make the same sure of the temporary file they write, before the rename and (on POSIX) after it, taking the data
// back when it is not where it should be (cache/writer.js writeFileExclusive); and a folder Daedala makes is made in a
// folder still the one checked and looked at after (mkdirIn, makeFolder). What is left to a process changing the
// project's folders while Daedala works in them (Node has no openat, mkdirat, renameat or unlinkat): an empty temporary
// file or an empty folder made where a swapped-in link led; a rename that fails, or that replaces a file of its name where
// such a link leads with an emptied one; and a plain file of its name removed there. Each needs a process that can already
// write where the link leads. The threat here is what a project brings with it, and what a caller names.
//
// The readers here are the only way Daedala reads a file a project (or a caller) chose: readPlainFile and openPlainFile
// open exactly the path they are given, refuse a link at its last step, never wait on a pipe or a device, and read at most
// a set number of bytes; readFileIn and readJsonIn confine first (a project's daedala.json and package.json, a package's
// package.json). appendPlainFile is how a state file is added to (the run log): it creates or opens exactly the path it is
// given, never through a link at its last step and never a pipe or a device. test/unit/security-fs-inventory.test.js fails
// when a raw read or write appears anywhere else in src/ without a reason.
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readlinkSync, readSync, realpathSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, parse as parsePath, relative, resolve, sep } from 'node:path';
import { DaedalaError } from '../errors.js';
import { rootReal, runBox } from './context.js';
import { daedalaHome } from './home.js';
import { projectTrust, trustRootOf } from './trust.js';

// Where a path really is, the way the kernel would follow it: each component left to right from the root, every link
// followed where it is met (its target read and walked in its place, relative to the folder the walk is really in), and a
// `..` taken from the folder the walk has reached, after the links before it, never by cutting the text (`sym/..` is the
// parent of where `sym` leads, not the folder holding `sym`). A component that is not there is taken as a folder that will
// be made (so a file not written yet is its real folder, then its name), and a link whose target is not there (a dangling
// link) is followed to where it leads, since that is where a file written through it would land. At most LINK_HOPS links
// are followed; more (a loop) is a DaedalaError 'bad_link'. A relative path is from the working folder, its `..` kept for
// the walk.
//
// The answer is in one canonical form: the part of it that is there named as the file system names it (realPath), the
// rest as given. On a volume that ignores case or Unicode form (macOS's APFS and HFS+, Windows' NTFS: the defaults) a
// path can name a folder in many spellings (NODE_MODULES for node_modules, OUT for out); every check that compares paths
// or their names (inside a root, a package's node_modules, a plugin's unhashed folders, the folders a page never serves)
// sees the folder's own name, never the caller's spelling of it.
const LINK_HOPS = 40;
const SPLIT = process.platform === 'win32' ? /[\\/]+/ : /\/+/;
const rootOf = p => parsePath(p).root || sep;
// Where a path that is there really is, links followed and every name as the file system holds it (the native realpath:
// on macOS and Windows it returns a folder's own case and Unicode form, where Node's JavaScript one keeps the caller's).
// The one function Daedala resolves a path with (test/unit/security-r9.test.js holds src/ to it); throws as realpath does.
export const realPath = p => realpathSync.native(p);
// p (a path realish walked: no link in the part that is there) with that part named as the file system names it
function canonical(p) {
  const tail = [];
  for (let head = p; ;) {
    try { const r = realPath(head); return tail.length ? join(r, ...tail.reverse()) : r; } catch { /* not there (yet) */ }
    const up = dirname(head);
    if (up === head) return p;
    tail.push(basename(head)); head = up;
  }
}
// A folder's name compared with one of the names Daedala refuses (node_modules, out, .git...): as the file system would
// match it. Where volumes usually ignore case (macOS, Windows) a name in any case is that folder, so a refusal holds
// whatever spelling reached it; elsewhere names match exactly. Only for refusing: what a check allows matches exactly.
export const FOLDS_CASE = process.platform === 'darwin' || process.platform === 'win32';
export const nameKey = FOLDS_CASE ? s => String(s).normalize('NFC').toLowerCase() : s => String(s);
// is this name one of `set`'s (a Set of names), as the file system would match it
const folded = new WeakMap();
export const namedIn = (set, s) => {
  if (set.has(s)) return true;
  if (!FOLDS_CASE) return false;
  let f = folded.get(set);
  if (!f) folded.set(set, f = new Set([...set].map(nameKey)));
  return f.has(nameKey(s));
};
export function realish(p) {
  const raw = String(p), abs = isAbsolute(raw) ? raw : `${process.cwd()}${sep}${raw}`;
  let cur = rootOf(abs), hops = 0;
  const queue = abs.slice(cur.length).split(SPLIT);
  while (queue.length) {
    const seg = queue.shift();
    if (!seg || seg === '.') continue;
    if (seg === '..') { cur = dirname(cur); continue; }
    const next = join(cur, seg);
    let st = null;
    try { st = lstatSync(next); } catch { /* not there (or not a folder on the way): taken as one to be made */ }
    if (st?.isSymbolicLink()) {
      if (++hops > LINK_HOPS) throw new DaedalaError('bad_link', `${abs} goes through more than ${LINK_HOPS} symbolic links (a loop), so it is not used.`, { hint: 'Replace the links with the file or folder itself.' });
      const target = readlinkSync(next);
      if (isAbsolute(target)) cur = rootOf(target);
      queue.unshift(...target.slice(isAbsolute(target) ? rootOf(target).length : 0).split(SPLIT));
      continue;
    }
    cur = next;
  }
  return canonical(cur);
}
// A path with its folders where they really are (realish) and its last step as named: for a reader of a file no check
// confined (a git pointer file, a scene found by a walk), so openPlainFile's real check holds the folders and O_NOFOLLOW
// still refuses a link at the name itself. The folders are walked as the path is written, the kernel's way (a `..` after
// a link is taken from where the link leads, never cut out of the text first); the last step must be a name, not `.` or
// `..` (a DaedalaError 'bad_path').
export function inRealFolder(p) {
  const raw = String(p), abs = isAbsolute(raw) ? raw : `${process.cwd()}${sep}${raw}`, parts = abs.split(SPLIT), name = parts.pop();
  if (!name || name === '.' || name === '..') throw new DaedalaError('bad_path', `${abs} does not end in a file's name, so it names no file.`);
  return join(realish(abs.slice(0, abs.length - name.length) || rootOf(abs)), name);
}
// A file named directly in a folder, to be written (a project's daedala.json, its plugin lockfile): the folder where it
// really is (and, through MCP, inside the server's root), the name as named and never followed, so the rename that writes
// it replaces a link there rather than writing through it (cache/writer.js writeFileExclusive real). name: one plain name.
// real: `dir` is a path a check already resolved (confine, statePath, realish, inRealFolder): it is not resolved again but
// held to that, so a folder on it swapped for a link since the check is refused (why 'moved'), never followed to wherever
// the link leads. Every caller says which (test/unit/security-r12.test.js): true, or false for a folder named here for
// the first time (a project's folder as its person named it).
export function fileIn(dir, name, { what = 'This file', code = 'bad_file', box = runBox(), real: checked } = {}) {
  const n = String(name);
  if (!n || n === '.' || n === '..' || /[\\/\0]/.test(n)) throw new DaedalaError(code, `${what}: '${n}' is not one plain file name.`);
  const real = realish(dir);
  if (checked && real !== resolve(String(dir))) throw new DaedalaError(code, `${what}: its folder ${resolve(String(dir))} changed since it was checked (it now leads to ${real}), so nothing is written there.`, { hint: 'Something is changing the folders as Daedala writes: try again once it has stopped.', details: { why: 'moved' } });
  if (box) { const b = rootReal(box); if (!isInside(b, real)) throw new DaedalaError('outside_root', `${what} (in ${real}) is outside this MCP server's root (${b}), so it is not written.`, { hint: 'Through MCP, every file Daedala touches stays inside the root the user started `daedala mcp --root <dir>` with.' }); }
  return join(real, n);
}
// Is `dir` (a real path a check returned) still that: no link on it now? (false for anything that cannot be resolved)
export const stillReal = dir => { try { return realish(dir) === dir; } catch { return false; } };
// The folder `name` in `dir`, a folder a check resolved (real), made when it is not there: dir must still have no link on
// it, looked at just before the folder is made (stillReal), and what then stands at the name must be a plain folder (never
// a link, a file or anything else) whose real path is dir and that name. Returns that real path (the name as the file system
// holds it). Else a DaedalaError (code): why 'moved' when dir changed, 'not a plain folder' for what stands at the name.
// name: one plain name. mode: a new folder's (0o700 for a private one). (What a process changing dir's path between that
// look and the mkdir can do, Node having no mkdirat: have an empty folder of that name made where a link it swapped in
// leads, which the look after refuses.)
export function mkdirIn(dir, name, { what = 'This folder', code = 'bad_file', mode } = {}) {
  const n = String(name);
  if (!n || n === '.' || n === '..' || /[\\/\0]/.test(n)) throw new DaedalaError(code, `${what}: '${n}' is not one plain folder name.`);
  const moved = () => new DaedalaError(code, `${what}: its folder ${dir} changed since it was checked (a link came onto its path), so nothing is made in it.`, { hint: 'Something is changing the folders as Daedala writes: try again once it has stopped.', details: { why: 'moved' } });
  if (!stillReal(dir)) throw moved();
  const f = join(dir, n);
  try { mkdirSync(f, mode === undefined ? undefined : { mode }); } catch (e) { if (e?.code !== 'EEXIST') throw e; }
  let st = null;
  try { st = lstatSync(f); } catch { /* refused below */ }
  if (!st?.isDirectory()) throw new DaedalaError(code, `${what}: ${f} is ${st?.isSymbolicLink() ? 'a symbolic link' : 'not a plain folder'}, so nothing is made or written in it.`, { hint: st?.isSymbolicLink() ? 'Give a folder that is not a link (the folder it leads to, if that is where you want the files), or make it a plain folder.' : 'Delete it, or give another folder.', details: { why: 'not a plain folder' } });
  let real = null;
  try { real = realPath(f); } catch { /* refused below */ }
  if (!real || dirname(real) !== dir) throw moved();
  return real;
}
// Make the folder `dir`, a path a check resolved (realish, confine, statePath: real where it is there, the rest as named),
// and the folders missing on the way to it, each in its real parent by mkdirIn: a link on the way, or a folder changed since
// the check, is refused, never made through. Returns dir.
export function makeFolder(dir, { what = 'This folder', code = 'bad_file', mode } = {}) {
  const want = String(dir), missing = [];
  let at = want;
  for (;;) {
    try { lstatSync(at); break; } catch { /* not there: made below */ }
    const up = dirname(at);
    if (up === at) break;
    missing.unshift(basename(at)); at = up;
  }
  for (const n of missing) at = mkdirIn(at, n, { what, code, mode });
  if (at !== want || !stillReal(at)) throw new DaedalaError(code, `${what}: ${want} changed since it was checked (a link came onto its path), so nothing is made in it.`, { hint: 'Something is changing the folders as Daedala writes: try again once it has stopped.', details: { why: 'moved' } });
  let st = null;
  try { st = lstatSync(at); } catch { /* refused below */ }
  if (!st?.isDirectory()) throw new DaedalaError(code, `${what}: ${at} is not a folder, so nothing is written in it.`, { details: { why: 'not a plain folder' } });
  return at;
}
// Remove a file Daedala keeps for a project (an old cache entry, an old graph snapshot, the oldest run log), named in a
// folder a check resolved (`dir`, real) by its own name: only when it is a plain file there (never a link, a folder or
// anything else, which stay as they are) and the folder still has no link on it, looked at just before. Returns whether
// it removed it. (What a process changing the folder between that look and the removal can do, Node having no unlinkat:
// make it remove a plain file of that very name where a link it swapped in leads.)
export function removePlainFile(dir, name) {
  const f = join(dir, String(name));
  if (dirname(f) !== dir || !stillReal(dir)) return false;
  let st;
  try { st = lstatSync(f); } catch { return false; }
  if (!st.isFile()) return false;
  try { unlinkSync(f); return true; } catch { return false; }
}
// Rename a file Daedala keeps (the run log, rotated) to another name in the same checked folder: only when it is a plain
// file and what stands at the new name is nothing or a plain file, the folder still with no link on it, looked at just
// before; else a DaedalaError (code), nothing moved. (The same window as removePlainFile's is left.)
export function renamePlainFile(dir, from, to, { code = 'bad_file', what = 'This file' } = {}) {
  const a = join(dir, String(from)), b = join(dir, String(to));
  if (dirname(a) !== dir || dirname(b) !== dir) throw new DaedalaError(code, `${what}: '${from}' and '${to}' must be plain names in ${dir}.`);
  const kind = f => { try { const st = lstatSync(f); return st.isFile() ? 'file' : st.isSymbolicLink() ? 'link' : 'other'; } catch { return 'none'; } };
  if (!stillReal(dir)) throw new DaedalaError(code, `${what}: its folder ${dir} changed since it was checked (a link came onto its path), so nothing is moved.`, { details: { why: 'moved' } });
  const ka = kind(a), kb = kind(b);
  if (ka !== 'file' || (kb !== 'none' && kb !== 'file')) throw new DaedalaError(code, `${what}: ${ka !== 'file' ? a : b} is ${(ka !== 'file' ? ka : kb) === 'link' ? 'a symbolic link' : 'not a plain file'}, so nothing is moved.`, { hint: 'Delete it; Daedala makes it again.', details: { why: 'not a plain file' } });
  renameSync(a, b);
}
export const isInside = (root, p) => { const r = relative(root, p); return r === '' || (r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r)); };
// Strictly inside: in root and not root itself. A file Daedala writes is never the folder it must stay in (writing one
// renames a temporary file beside it over it, and beside the root is outside it).
export const isStrictlyInside = (root, p) => { const r = relative(root, p); return r !== '' && r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r); };

// May a link out of this project be followed for its state? Only a project trusted here (asked again at most every few
// seconds per folder, since a long-lived process logs many times a second).
const linkedCache = new Map();   // Daedala's home + real project folder -> { ok, at }
function linkedStateAllowed(realRoot) {
  const id = `${daedalaHome()}\0${realRoot}`, c = linkedCache.get(id), now = Date.now();
  if (c && now - c.at < 3000) return c.ok;
  let ok = false;
  try { const tr = trustRootOf(realRoot); ok = !!tr && projectTrust(tr).trusted; } catch { ok = false; }
  linkedCache.set(id, { ok, at: now });
  return ok;
}
export const forgetLinkedState = () => linkedCache.clear();

// Where `path` (relative to root, or absolute) really is, when it may be used for this project; else a DaedalaError.
//   what:   what the file is, for the message ('The params file', 'The run log', ...)
//   box:    the MCP server's root (default: the run context's), which nothing may leave
//   linked: a link out of the project is followed when the project is trusted and the call is not boxed outside it (state)
//   code:   the error code for leaving the project (default 'outside_project')
//   strict: a file, which is never the folder it must stay in (nor the MCP root) itself: a file is written by a temporary
//           file beside it renamed over it, and beside the root is outside it
export function confine(root, path, { what = 'This file', box = runBox(), linked = false, code = 'outside_project', hint, strict = false } = {}) {
  // (the path as named, its `..` left for realish to take where the walk really is: never cut out of the text first)
  const realRoot = rootReal(root), abs = isAbsolute(String(path)) ? String(path) : `${resolve(root)}${sep}${path}`, at = realish(abs);
  const itself = (dir, c, where) => new DaedalaError(c, `${what} (${abs}) ${at !== abs ? `leads to ${at}, which is` : 'is'} ${where} (${dir}) itself, not a file in it, so it is not read or written.`, { details: { why: 'the folder itself' }, hint: 'Name a file inside the folder (e.g. out/picture.png).' });
  if (box) {
    const b = rootReal(box);
    if (!isInside(b, at)) throw new DaedalaError('outside_root', `${what} (${abs}) ${at !== abs ? `leads to ${at}, ` : 'is '}outside this MCP server's root (${b}), so it is not read or written.`, { hint: 'Through MCP, every file Daedala touches stays inside the root the user started `daedala mcp --root <dir>` with, links followed. Keep the project\'s files (and its .daedala folder) inside it, or use the command line.' });
    if (strict && at === b) throw itself(b, 'outside_root', "this MCP server's root");
  }
  if (strict && at === realRoot) throw itself(realRoot, code, 'the project folder');
  if (isInside(realRoot, at)) return at;
  if (linked && linkedStateAllowed(realRoot)) return at;
  throw new DaedalaError(code, `${what} (${abs}) leads out of the project ${realRoot}${at !== abs ? ` (to ${at})` : ''}, so it is not read or written.`, { details: { why: 'outside' }, hint: hint ?? (linked ? 'A project\'s .daedala folder (and what is in it) stays in the project, unless the project is trusted here (`daedala project trust <dir>`) and you linked it elsewhere yourself. Make it a plain folder (delete the link), or trust the project.' : 'Replace the link with the file itself, or name a file inside the project.') });
}

// The folder a state path must stay in: the one holding the last .daedala folder in it (a project, or the folder of a scene
// in none); null when the path has no .daedala folder in it (the caller then says which folder it stays in: statePath's
// root). Never the path itself: a path that leads somewhere through a link would be its own boundary.
export function stateBoundary(p) {
  const abs = resolve(p), parts = abs.split(sep), i = parts.lastIndexOf('.daedala');
  return i > 0 ? (parts.slice(0, i).join(sep) || sep) : null;
}
// The folder a state folder (a project's .daedala, or a cache folder a script named itself: cook({ cacheDir })) stays in,
// from the path as its caller named it: the folder holding the .daedala, or the named folder itself.
export const stateRootOf = state => stateBoundary(state) ?? resolve(state);
// A path under a project's .daedala folder, checked: its real path. Its boundary comes from the .daedala in the path as
// given, or opts.root (stateRootOf the state folder the path was joined from); a path with neither is refused.
// opts: { box (default: the run context's MCP root), root }
export function statePath(p, what = 'This state file', { root, ...opts } = {}) {
  const bound = root ?? stateBoundary(p);
  if (!bound) throw new DaedalaError('bad_state_path', `${what} (${resolve(p)}) is not inside a .daedala folder, and no folder was named for it to stay in.`, { hint: 'This is a bug in Daedala: a state file must be named from its project\'s .daedala folder (or the cache folder a script named), never from a path already resolved.' });
  return confine(bound, p, { what, linked: true, ...opts });
}
// The same, or null when it may not be used (for readers that show nothing rather than fail: summaries, followers).
export const statePathOrNull = (p, what, opts) => { try { return statePath(p, what, opts); } catch (e) { if (e instanceof DaedalaError) return null; throw e; } };

// Open a file that must be a plain file (not a link at its last step, not a folder, a pipe or a device) for reading,
// without ever waiting on it: { fd, size, mtimeMs }. The caller has checked where it is (confine) and closes fd.
// code: the error's code.
// real: `file` is the real path confine (or realish) returned, so no link is on it. Once the file is open, that is made
// sure of again: the path still has no link on it (realish gives it back unchanged) and still names the file that was
// opened (the same device and inode). A folder on the path swapped for a link to somewhere else between the check and the
// open (O_NOFOLLOW guards only the last step) is then refused, why 'moved', before a byte is read. Every reader of a file a
// project or a caller chose passes it (readFileIn, the model and cache readers, outputs' hashes).
const NOFOLLOW = constants.O_NOFOLLOW ?? 0, NONBLOCK = constants.O_NONBLOCK ?? 0;
export function openPlainFile(file, { code = 'bad_file', what = 'This file', real = false } = {}) {
  let fd;
  try { fd = openSync(file, constants.O_RDONLY | NOFOLLOW | NONBLOCK); } catch (e) {
    if (e?.code === 'ELOOP' || e?.code === 'EMLINK') throw new DaedalaError(code, `${what} (${file}) is a symbolic link, so it is not read.`, { hint: 'Replace the link with the file itself.', details: { why: 'link' } });
    throw e;
  }
  let st;
  try { st = fstatSync(fd); } catch (e) { closeSync(fd); throw e; }
  if (!st.isFile()) { closeSync(fd); throw new DaedalaError(code, `${what} (${file}) is not a plain file, so it is not read.`, { details: { why: 'not a plain file' } }); }
  if (real && !stillAt(file, st)) { closeSync(fd); throw new DaedalaError(code, `${what} (${file}) changed while it was opened (a link came onto its path), so it is not read.`, { hint: 'Something is changing the project\'s folders as Daedala reads them: try again once it has stopped.', details: { why: 'moved' } }); }
  return { fd, size: st.size, mtimeMs: st.mtimeMs };
}
// is the real path `file` still that (no link on it) and the file `st` describes?
function stillAt(file, st) {
  try { const l = lstatSync(file); return l.ino === st.ino && l.dev === st.dev && realish(file) === file; } catch { return false; }
}

// Add text to a state file (the run log) at the path confine or statePath returned: created if it is not there (mode
// 0644, as a write would make it), never through a link at its last step (O_NOFOLLOW) and never a pipe or a device (the
// open does not wait, and what it opened must be a plain file). code: the error's code. real: `file` is the real path
// the check returned; once open, it must still be that and name the file opened (as openPlainFile's real), before a byte
// is written.
export function appendPlainFile(file, text, { code = 'bad_file', what = 'This file', real = false } = {}) {
  let fd;
  try { fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | NOFOLLOW | NONBLOCK, 0o644); } catch (e) {
    if (e?.code === 'ELOOP' || e?.code === 'EMLINK') throw new DaedalaError(code, `${what} (${file}) is a symbolic link, so it is not written.`, { hint: 'Replace the link with the file itself.', details: { why: 'link' } });
    throw e;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new DaedalaError(code, `${what} (${file}) is not a plain file, so it is not written.`, { details: { why: 'not a plain file' } });
    if (real && !stillAt(file, st)) throw new DaedalaError(code, `${what} (${file}) changed while it was opened (a link came onto its path), so it is not written.`, { hint: 'Something is changing the project\'s folders as Daedala writes: try again once it has stopped.', details: { why: 'moved' } });
    const buf = Buffer.from(String(text), 'utf8');
    let at = 0;
    while (at < buf.length) at += writeSync(fd, buf, at, buf.length - at);
  } finally { closeSync(fd); }
}

// Read a file that must be a plain file (openPlainFile), at most `max` bytes. The caller has checked where it is
// (confine); this opens exactly that. encoding: null for a Buffer.
export function readPlainFile(file, { max = 64 * 1024 * 1024, code = 'bad_file', what = 'This file', encoding = 'utf8', real = false } = {}) {
  const { fd, size } = openPlainFile(file, { code, what, real });
  try {
    if (size > max) throw new DaedalaError(code, `${what} (${file}) is ${size} bytes, more than the ${max} this file may be.`, { details: { why: 'too large' } });
    return readFileSync(fd, encoding ? { encoding } : undefined);
  } finally { closeSync(fd); }
}

// Up to `bytes` bytes of a plain file (openPlainFile) from `start` (default: the end's last `bytes`, when start is
// 'tail'): what a reader needs of a file it only looks into (a scene's text, a picture's size, the end of a log).
// Returns { buf, size, start }.
export function readPlainRange(file, { bytes, start = 0, code = 'bad_file', what = 'This file', real = false } = {}) {
  const { fd, size } = openPlainFile(file, { code, what, real });
  try {
    const from = start === 'tail' ? Math.max(0, size - bytes) : Math.min(start, size), n = Math.max(0, Math.min(bytes, size - from));
    const buf = Buffer.alloc(n);
    let got = 0;
    while (got < n) { const k = readSync(fd, buf, got, n - got, from + got); if (!k) break; got += k; }
    return { buf: buf.subarray(0, got), size, start: from };
  } finally { closeSync(fd); }
}

// The file `rel` of the folder `dir` (a project, a package, a plugin), read where it really is: inside dir's real folder
// (links followed) and, through MCP, inside the server's root (confine; opts.box null for a read that is Daedala's own, such
// as a trust fingerprint, which must not depend on who asks), and a plain file of at most `max` bytes (readPlainFile).
// null when there is nothing there (not even a link). opts: { what, code, max, box, hint, encoding }.
export function readFileIn(dir, rel, { what = 'This file', code = 'bad_file', max = 4 * 1024 * 1024, box, hint, encoding = 'utf8' } = {}) {
  const abs = resolve(dir, String(rel));
  try { lstatSync(abs); } catch (e) { if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR') return null; throw e; }
  const at = confine(dir, abs, { what, code, hint, ...(box !== undefined ? { box } : {}) });
  return readPlainFile(at, { max, code, what, encoding, real: true });
}

// The same, parsed as JSON: the value, or null when there is no such file. Not JSON: a DaedalaError (code) whose message
// quotes the parser, which saw only the folder's own file.
export function readJsonIn(dir, rel, opts = {}) {
  const text = readFileIn(dir, rel, opts);
  if (text === null) return null;
  try { return JSON.parse(text); } catch (e) {
    throw new DaedalaError(opts.code ?? 'bad_file', `${resolve(dir, String(rel))} is not valid JSON: ${e.message}`, { hint: opts.hint, details: { file: resolve(dir, String(rel)) } });
  }
}
// readJsonIn, or null for anything wrong (a reader that only wants a field: a package's name or version)
export const readJsonInOrNull = (dir, rel, opts) => { try { return readJsonIn(dir, rel, opts); } catch { return null; } };
