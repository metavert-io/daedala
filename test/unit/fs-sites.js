// The raw file-system and process calls in Daedala's src/, found by reading the code (not running it): what
// security-fs-inventory.test.js holds against its list. A call counts when it is made through a name imported from node:fs,
// node:fs/promises or node:child_process (or fs.x on a namespace import, fs.promises.x, and x on `promises` imported from
// node:fs), a dynamic import() of anything but a string literal, a dynamic import() of node:fs, node:fs/promises or
// node:child_process themselves ('import(fs)': whatever is then called through it is not seen, so the import itself must be
// listed), a require made with createRequire, or `new Worker(`. Comments and the insides of strings and regular expressions
// are skipped, so a word in a message or a comment is never a call.
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export const KINDS = {
  read: ['readFileSync', 'readFile', 'createReadStream', 'openSync', 'open', 'readdirSync', 'readdir', 'opendirSync', 'opendir', 'readlinkSync', 'readlink'],
  write: ['writeFileSync', 'writeFile', 'appendFileSync', 'appendFile', 'createWriteStream', 'renameSync', 'rename', 'rmSync', 'rm', 'unlinkSync', 'unlink', 'rmdirSync', 'rmdir', 'copyFileSync', 'copyFile', 'cpSync', 'cp', 'symlinkSync', 'symlink', 'linkSync', 'truncateSync', 'truncate'],
  exec: ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'],
};
const API = new Set(Object.values(KINDS).flat());
const FS_MODULES = new Set(['node:fs', 'fs', 'node:fs/promises', 'fs/promises', 'node:child_process', 'child_process']);

// The code of a module with comments, strings, template text and regular expressions blanked (line breaks kept, so line
// numbers stay right); a template's ${...} stays code. strings: keep quoted strings ('...' and "...") as written (to read
// the module a dynamic import names).
export function codeOf(src, { strings = false } = {}) {
  let out = '', i = 0, prev = '';
  const n = src.length;
  const regexCanStart = () => /[(,=:[!&|?{};+\-*%<>~^]$|^$/.test(prev) || /\b(return|typeof|case|in|of|new|delete|void|throw|yield|await)$/.test(out.trimEnd());
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { const e = src.indexOf('*/', i + 2), end = e < 0 ? n : e + 2; out += src.slice(i, end).replace(/[^\n]/g, ' '); i = end; continue; }
    if (c === '"' || c === "'") { let j = i + 1; while (j < n && src[j] !== c && src[j] !== '\n') { if (src[j] === '\\') j++; j++; } out += strings ? src.slice(i, j + 1) : c + c; i = j + 1; prev = c; continue; }
    if (c === '`') {
      let j = i + 1;
      out += '`';
      while (j < n) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === '`') { j++; break; }
        if (src[j] === '$' && src[j + 1] === '{') {
          let depth = 1, k = j + 2;
          while (k < n && depth) { if (src[k] === '{') depth++; else if (src[k] === '}') depth--; k++; }
          out += '${' + codeOf(src.slice(j + 2, k - 1), { strings }) + '}';
          j = k; continue;
        }
        if (src[j] === '\n') out += '\n';
        j++;
      }
      out += '`'; i = j; prev = '`'; continue;
    }
    if (c === '/' && regexCanStart()) {
      let j = i + 1, cls = false;
      while (j < n && src[j] !== '\n') { if (src[j] === '\\') { j += 2; continue; } if (src[j] === '[') cls = true; else if (src[j] === ']') cls = false; else if (src[j] === '/' && !cls) break; j++; }
      out += '/r/'; i = j + 1;
      while (/[a-z]/.test(src[i] ?? '')) i++;
      prev = '/'; continue;
    }
    out += c;
    if (!/\s/.test(c)) prev = c;
    i++;
  }
  return out;
}

// [{ file (relative, with /), line, api }] for one module's source
export function sitesIn(file, src) {
  const out = [], names = new Map(), spaces = new Set();
  // imports from the file system and process modules: { a, b as c } and * as ns / default
  for (const m of src.matchAll(/import\s+([^'";]+?)\s+from\s+['"]([^'"]+)['"]/g)) {
    if (!FS_MODULES.has(m[2])) continue;
    const spec = m[1].trim();
    const braces = /\{([^}]*)\}/.exec(spec);
    if (braces) for (const part of braces[1].split(',')) {
      const [orig, local] = part.trim().split(/\s+as\s+/);
      if (orig && API.has(orig)) names.set(local ?? orig, orig);
      else if (orig === 'promises') spaces.add(local ?? orig);   // (node:fs's promises: a namespace of its own)
    }
    const ns = /\*\s+as\s+(\w+)/.exec(spec) ?? /^(\w+)\s*(,|$)/.exec(spec);
    if (ns) spaces.add(ns[1]);
  }
  const requires = [...src.matchAll(/(?:const|let|var)\s+(\w+)\s*=\s*createRequire\(/g)].map(m => m[1]);
  const lines = codeOf(src).split('\n'), quoted = codeOf(src, { strings: true }).split('\n');
  lines.forEach((l, k) => {
    for (const m of l.matchAll(/(?<![\w$.])(\w+)\s*\(/g)) if (names.has(m[1])) out.push({ file, line: k + 1, api: names.get(m[1]) });
    for (const m of l.matchAll(/(?<![\w$.])(\w+)\.(\w+)\s*\(/g)) if (spaces.has(m[1]) && API.has(m[2])) out.push({ file, line: k + 1, api: m[2] });
    for (const m of l.matchAll(/(?<![\w$.])(\w+)\.promises\.(\w+)\s*\(/g)) if (spaces.has(m[1]) && API.has(m[2])) out.push({ file, line: k + 1, api: m[2] });
    for (const m of l.matchAll(/(?<![\w$.])import\s*\(\s*([^)]?)/g)) if (!/['"`]/.test(m[1])) out.push({ file, line: k + 1, api: 'import()' });
    // (a string literal: the module it names, read from the line with its strings kept)
    for (const m of (quoted[k] ?? '').matchAll(/(?<![\w$.])import\s*\(\s*(['"])([^'"]*)\1/g)) if (FS_MODULES.has(m[2])) out.push({ file, line: k + 1, api: 'import(fs)' });
    for (const r of requires) for (const _ of l.matchAll(new RegExp(`(?<![\\w$.])${r}\\s*\\(`, 'g'))) out.push({ file, line: k + 1, api: 'require()' });
    for (const _ of l.matchAll(/\bnew\s+Worker\s*\(/g)) out.push({ file, line: k + 1, api: 'Worker' });
  });
  return out;
}

// every site under root/src
export function scan(root) {
  const files = [];
  const walk = d => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (e.isFile() && /\.(m?js)$/.test(e.name)) files.push(p); } };
  walk(join(root, 'src'));
  return files.sort().flatMap(f => sitesIn(relative(root, f).split(sep).join('/'), readFileSync(f, 'utf8')));
}
