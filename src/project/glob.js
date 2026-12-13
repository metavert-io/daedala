// Small globs for manifests: `*` and `?` within one path segment, `**` across segments, `{a,b}` alternatives. Paths are
// relative to the project root, with forward slashes. Expanding never enters node_modules, .git or .daedala, never follows
// symbolic links, and stops after `limit` files.
//
// Matching never backtracks: a glob is read into a few kinds of steps and run as a set of states over the path, one
// character at a time (time grows with the glob's length times the path's, never faster). A glob longer than
// GLOB_LIMITS.length, with more wildcards or brace alternatives than the limits, or with a '{' it never closes, is a
// problem (globProblem; the manifest check reports it) and matches nothing.
import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export const SKIP_DIRS = new Set(['node_modules', '.git', '.daedala', '.hg', '.svn']);
export const GLOB_LIMITS = Object.freeze({ length: 1024, wildcards: 64, alternatives: 64 });

// '{a,b}x' -> ['ax', 'bx'] (nested braces too); null when a brace is never closed or there are too many alternatives. A
// '}' or ',' outside braces is a plain character, as before.
const unclosed = glob => { let d = 0; for (const c of glob) { if (c === '{') d++; else if (c === '}' && d) d--; } return d > 0; };
function expandBraces(glob) {
  let out = [''];
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c !== '{') { out = out.map(s => s + c); continue; }
    // the matching '}', and the top-level commas between
    let depth = 0, j = i, parts = [], start = i + 1;
    for (; j < glob.length; j++) {
      if (glob[j] === '{') depth++;
      else if (glob[j] === '}') { if (--depth === 0) break; }
      else if (glob[j] === ',' && depth === 1) { parts.push(glob.slice(start, j)); start = j + 1; }
    }
    if (j >= glob.length) return null;   // never closed
    parts.push(glob.slice(start, j));
    const alts = [];
    for (const p of parts) { const e = expandBraces(p); if (!e) return null; alts.push(...e); }
    const next = [];
    for (const s of out) for (const a of alts) { next.push(s + a); if (next.length > GLOB_LIMITS.alternatives) return null; }
    out = next;
    i = j;
  }
  return out;
}

// What is wrong with a glob, or null.
export function globProblem(glob) {
  if (typeof glob !== 'string' || !glob) return 'is empty';
  if (glob.length > GLOB_LIMITS.length) return `is longer than ${GLOB_LIMITS.length} characters`;
  if ((glob.match(/[*?]/g) ?? []).length > GLOB_LIMITS.wildcards) return `has more than ${GLOB_LIMITS.wildcards} wildcards`;
  if (unclosed(glob)) return 'has a { that is never closed';
  if (!expandBraces(glob)) return `has more than ${GLOB_LIMITS.alternatives} {a,b} alternatives`;
  return null;
}

// One alternative (no braces) as steps: ['c', char] a character, ['one'] any one character but '/', ['star'] any run of
// them, ['any'] any run of characters ('**' not followed by '/'), ['dirs'] zero or more whole folders ('**/').
function steps(glob) {
  const s = [];
  for (let i = 0; i < glob.length;) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') { s.push(['dirs']); i += 3; } else { s.push(['any']); i += 2; }
    } else if (c === '*') { s.push(['star']); i++; }
    else if (c === '?') { s.push(['one']); i++; }
    else { s.push(['c', c]); i++; }
  }
  return s;
}

// Run steps over a path as a set of states. State k: at step k; for 'dirs', state k means "at the start of a folder name"
// and state -(k+1) "inside one" (it must end with '/').
function runs(st, path) {
  const n = st.length;
  // states reachable without reading a character: a loop step can be skipped
  const close = set => {
    const stack = [...set];
    while (stack.length) {
      const k = stack.pop();
      if (k >= 0 && k < n && ['star', 'any', 'dirs'].includes(st[k][0]) && !set.has(k + 1)) { set.add(k + 1); stack.push(k + 1); }
    }
    return set;
  };
  let cur = close(new Set([0]));
  for (const ch of path) {
    const next = new Set();
    for (const k of cur) {
      if (k < 0) { const j = -k - 1; if (ch === '/') next.add(j); else next.add(k); continue; }
      if (k >= n) continue;
      const [t, c] = st[k];
      if (t === 'c') { if (ch === c) next.add(k + 1); }
      else if (t === 'one') { if (ch !== '/') next.add(k + 1); }
      else if (t === 'star') { if (ch !== '/') next.add(k); }
      else if (t === 'any') next.add(k);
      else if (t === 'dirs') { if (ch !== '/') next.add(-(k + 1)); }
    }
    if (!next.size) return false;
    cur = close(next);
  }
  return cur.has(n);
}

// A matcher for a glob: { test(path) } (a glob with a problem matches nothing).
export function globMatcher(glob) {
  const alts = globProblem(glob) ? [] : expandBraces(glob).map(steps);
  return { glob, test: path => alts.some(st => runs(st, String(path))) };
}
// the name this had when it built a regular expression; it gives the same { test(path) }
export const globToRegExp = globMatcher;

// The folder part before the first wildcard ('web/public/data/**' -> 'web/public/data'), where a walk can start.
export function globBase(glob) {
  const parts = glob.split('/'), base = [];
  for (const p of parts.slice(0, -1)) { if (/[*?{]/.test(p)) break; base.push(p); }
  return base.join('/');
}

// a base folder that is, or passes through, a symbolic link, node_modules, .git or .daedala (or is not a folder): never
// walked
function unwalkable(root, rel) {
  let p = root;
  for (const seg of rel.split('/').filter(Boolean)) {
    if (SKIP_DIRS.has(seg)) return true;
    p = join(p, seg);
    try { if (!lstatSync(p).isDirectory()) return true; } catch { return true; }
  }
  return false;
}

// Files under root matching any of the globs, sorted, as relative paths. { files, truncated }.
export function expandGlobs(root, globs, { limit = 20000 } = {}) {
  const list = (Array.isArray(globs) ? globs : [globs]).filter(g => g && !globProblem(g));
  const res = list.map(globMatcher), found = new Set();
  let seen = 0, truncated = false;
  const bases = [...new Set(list.map(globBase))].sort();
  // walk each distinct base once (a base inside another base is covered by the outer walk)
  const roots = bases.filter((b, k) => !bases.some((o, j) => j !== k && (o === '' ? b !== '' : b.startsWith(o + '/'))));
  const walk = rel => {
    if (truncated) return;
    let entries;
    try { entries = readdirSync(rel ? join(root, rel) : root, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(r); }
      else if (e.isFile()) {
        if (++seen > limit) { truncated = true; return; }
        if (res.some(x => x.test(r))) found.add(r);
      }
    }
  };
  for (const b of roots) if (!b || !unwalkable(root, b)) walk(b);
  return { files: [...found].sort(), truncated };
}
