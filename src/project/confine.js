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
// made in the checked folder). What they check is the file system as it is at that moment: a link someone swaps in
// between the check and the open is not guarded against (the threat here is what a project brings with it).
import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DaedalaError } from '../errors.js';
import { runBox } from './context.js';
import { daedalaHome } from './home.js';
import { projectTrust, trustRootOf } from './trust.js';

// a path with links followed as far as it exists (a file not written yet: its nearest folder's real path, then the rest)
export function realish(p) {
  const abs = resolve(p);
  try { return realpathSync(abs); } catch { const up = dirname(abs); return up === abs ? abs : join(realish(up), basename(abs)); }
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
  const realRoot = realish(root), abs = resolve(root, String(path)), at = realish(abs);
  if (box) {
    const b = realish(box);
    if (!isInside(b, at)) throw new DaedalaError('outside_root', `${what} (${abs}) ${at !== abs ? `leads to ${at}, ` : 'is '}outside this MCP server's root (${b}), so it is not read or written.`, { hint: 'Through MCP, every file Daedala touches stays inside the root the user started `daedala mcp --root <dir>` with, links followed. Keep the project\'s files (and its .daedala folder) inside it, or use the command line.' });
  }
  if (isInside(realRoot, at)) return at;
  if (linked && linkedStateAllowed(realRoot)) return at;
  throw new DaedalaError(code, `${what} (${abs}) leads out of the project ${realRoot}${at !== abs ? ` (to ${at})` : ''}, so it is not read or written.`, { hint: hint ?? (linked ? 'A project\'s .daedala folder (and what is in it) stays in the project, unless the project is trusted here (`daedala project trust <dir>`) and you linked it elsewhere yourself. Make it a plain folder (delete the link), or trust the project.' : 'Replace the link with the file itself, or name a file inside the project.') });
}

// The folder a state path must stay in: the one holding its .daedala folder (a project, or the folder of a scene in none);
// for a cache folder given on its own (a script's cook({ cacheDir })), that folder itself.
export function stateBoundary(p) {
  const abs = resolve(p), parts = abs.split(sep), i = parts.lastIndexOf('.daedala');
  return i > 0 ? (parts.slice(0, i).join(sep) || sep) : abs;
}
// A path under a project's .daedala folder (or a cache folder given on its own), checked: its real path.
// opts: { box } (default: the run context's MCP root)
export const statePath = (p, what = 'This state file', opts = {}) => confine(stateBoundary(p), p, { what, linked: true, ...opts });
// The same, or null when it may not be used (for readers that show nothing rather than fail: summaries, followers).
export const statePathOrNull = (p, what, opts) => { try { return statePath(p, what, opts); } catch (e) { if (e instanceof DaedalaError) return null; throw e; } };

// Read a file that must be a plain file (not a link at its last step, not a folder, a pipe or a device), at most `max`
// bytes. The caller has checked where it is (confine); this opens exactly that. code: the error's code.
const NOFOLLOW = constants.O_NOFOLLOW ?? 0, NONBLOCK = constants.O_NONBLOCK ?? 0;
export function readPlainFile(file, { max = 64 * 1024 * 1024, code = 'bad_file', what = 'This file', encoding = 'utf8' } = {}) {
  let fd;
  try { fd = openSync(file, constants.O_RDONLY | NOFOLLOW | NONBLOCK); } catch (e) {
    if (e?.code === 'ELOOP' || e?.code === 'EMLINK') throw new DaedalaError(code, `${what} (${file}) is a symbolic link, so it is not read.`, { hint: 'Replace the link with the file itself.' });
    throw e;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new DaedalaError(code, `${what} (${file}) is not a plain file, so it is not read.`);
    if (st.size > max) throw new DaedalaError(code, `${what} (${file}) is ${st.size} bytes, more than the ${max} this file may be.`);
    return readFileSync(fd, encoding ? { encoding } : undefined);
  } finally { closeSync(fd); }
}
