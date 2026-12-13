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
// so a resolved path, which may have lost it, has no boundary at all and is refused). What they check is the file system
// as it is at that moment: a link someone swaps in between the check and the open is not guarded against beyond O_NOFOLLOW
// on the last step (the threat here is what a project brings with it).
//
// The readers here are the only way Daedala reads a file a project (or a caller) chose: readPlainFile and openPlainFile
// open exactly the path they are given, refuse a link at its last step, never wait on a pipe or a device, and read at most
// a set number of bytes; readFileIn and readJsonIn confine first (a project's daedala.json and package.json, a package's
// package.json). appendPlainFile is how a state file is added to (the run log): it creates or opens exactly the path it is
// given, never through a link at its last step and never a pipe or a device. test/unit/security-fs-inventory.test.js fails
// when a raw read or write appears anywhere else in src/ without a reason.
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readlinkSync, readSync, writeSync } from 'node:fs';
import { dirname, isAbsolute, join, parse as parsePath, relative, resolve, sep } from 'node:path';
import { DaedalaError } from '../errors.js';
import { runBox } from './context.js';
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
const LINK_HOPS = 40;
const SPLIT = process.platform === 'win32' ? /[\\/]+/ : /\/+/;
const rootOf = p => parsePath(p).root || sep;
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
  return cur;
}
export const isInside = (root, p) => { const r = relative(root, p); return r === '' || (r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r)); };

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
export function confine(root, path, { what = 'This file', box = runBox(), linked = false, code = 'outside_project', hint } = {}) {
  // (the path as named, its `..` left for realish to take where the walk really is: never cut out of the text first)
  const realRoot = realish(root), abs = isAbsolute(String(path)) ? String(path) : `${resolve(root)}${sep}${path}`, at = realish(abs);
  if (box) {
    const b = realish(box);
    if (!isInside(b, at)) throw new DaedalaError('outside_root', `${what} (${abs}) ${at !== abs ? `leads to ${at}, ` : 'is '}outside this MCP server's root (${b}), so it is not read or written.`, { hint: 'Through MCP, every file Daedala touches stays inside the root the user started `daedala mcp --root <dir>` with, links followed. Keep the project\'s files (and its .daedala folder) inside it, or use the command line.' });
  }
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
const NOFOLLOW = constants.O_NOFOLLOW ?? 0, NONBLOCK = constants.O_NONBLOCK ?? 0;
export function openPlainFile(file, { code = 'bad_file', what = 'This file' } = {}) {
  let fd;
  try { fd = openSync(file, constants.O_RDONLY | NOFOLLOW | NONBLOCK); } catch (e) {
    if (e?.code === 'ELOOP' || e?.code === 'EMLINK') throw new DaedalaError(code, `${what} (${file}) is a symbolic link, so it is not read.`, { hint: 'Replace the link with the file itself.', details: { why: 'link' } });
    throw e;
  }
  let st;
  try { st = fstatSync(fd); } catch (e) { closeSync(fd); throw e; }
  if (!st.isFile()) { closeSync(fd); throw new DaedalaError(code, `${what} (${file}) is not a plain file, so it is not read.`, { details: { why: 'not a plain file' } }); }
  return { fd, size: st.size, mtimeMs: st.mtimeMs };
}

// Add text to a state file (the run log) at the path confine or statePath returned: created if it is not there (mode
// 0644, as a write would make it), never through a link at its last step (O_NOFOLLOW) and never a pipe or a device (the
// open does not wait, and what it opened must be a plain file). code: the error's code.
export function appendPlainFile(file, text, { code = 'bad_file', what = 'This file' } = {}) {
  let fd;
  try { fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | NOFOLLOW | NONBLOCK, 0o644); } catch (e) {
    if (e?.code === 'ELOOP' || e?.code === 'EMLINK') throw new DaedalaError(code, `${what} (${file}) is a symbolic link, so it is not written.`, { hint: 'Replace the link with the file itself.', details: { why: 'link' } });
    throw e;
  }
  try {
    if (!fstatSync(fd).isFile()) throw new DaedalaError(code, `${what} (${file}) is not a plain file, so it is not written.`, { details: { why: 'not a plain file' } });
    const buf = Buffer.from(String(text), 'utf8');
    let at = 0;
    while (at < buf.length) at += writeSync(fd, buf, at, buf.length - at);
  } finally { closeSync(fd); }
}

// Read a file that must be a plain file (openPlainFile), at most `max` bytes. The caller has checked where it is
// (confine); this opens exactly that. encoding: null for a Buffer.
export function readPlainFile(file, { max = 64 * 1024 * 1024, code = 'bad_file', what = 'This file', encoding = 'utf8' } = {}) {
  const { fd, size } = openPlainFile(file, { code, what });
  try {
    if (size > max) throw new DaedalaError(code, `${what} (${file}) is ${size} bytes, more than the ${max} this file may be.`, { details: { why: 'too large' } });
    return readFileSync(fd, encoding ? { encoding } : undefined);
  } finally { closeSync(fd); }
}

// Up to `bytes` bytes of a plain file (openPlainFile) from `start` (default: the end's last `bytes`, when start is
// 'tail'): what a reader needs of a file it only looks into (a scene's text, a picture's size, the end of a log).
// Returns { buf, size, start }.
export function readPlainRange(file, { bytes, start = 0, code = 'bad_file', what = 'This file' } = {}) {
  const { fd, size } = openPlainFile(file, { code, what });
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
  return readPlainFile(at, { max, code, what, encoding });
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
