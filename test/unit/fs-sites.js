// The raw file-system and process calls in Daedala's src/, found by reading the code (not running it): what
// security-fs-inventory.test.js holds against its list. A call counts when it is made through a name imported from node:fs,
// node:fs/promises or node:child_process (or fs.x on a namespace import, fs.promises.x, x on `promises` imported from
// node:fs, fs['x'] with the name written out, and an optional call: fs.x?.()), through a name or a namespace bound from one
// of those modules in the code (`const fs = await import('node:fs')`, `const { rmSync } = fs`, `const fs2 = fs`, a
// require made with createRequire, process.getBuiltinModule), or on such a module directly
// (`createRequire(import.meta.url)('node:fs').rmSync(...)`). These count as sites of their own, which must be listed: a
// dynamic import() of anything but a fixed string (a template with ${...} in it is not one), a dynamic import(),
// process.getBuiltinModule() or re-export (`export ... from`) of node:fs, node:fs/promises or node:child_process themselves
// ('import(fs)': whatever is then called through it may not be seen, so the import itself must be listed), a
// getBuiltinModule() of anything but a fixed string, fs[name] with the name not written out ('fs[]'), a require made with
// createRequire, and `new Worker(`. Comments and the insides of strings and regular expressions are skipped, so a word in
// a message or a comment is never a call. (What a text scan cannot see: a function passed as a value, uncalled, such as
// list.forEach(unlinkSync); and a module object passed to other code.)
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export const KINDS = {
  read: ['readFileSync', 'readFile', 'createReadStream', 'openSync', 'open', 'readdirSync', 'readdir', 'opendirSync', 'opendir', 'readlinkSync', 'readlink'],
  // (everything that changes the file system: files and folders made, written, renamed, removed, copied, linked, their
  // modes changed, and writes and truncation through a descriptor)
  write: ['writeFileSync', 'writeFile', 'appendFileSync', 'appendFile', 'createWriteStream', 'renameSync', 'rename', 'rmSync', 'rm', 'unlinkSync', 'unlink', 'rmdirSync', 'rmdir', 'copyFileSync', 'copyFile', 'cpSync', 'cp', 'symlinkSync', 'symlink', 'linkSync', 'link', 'truncateSync', 'truncate',
    'mkdirSync', 'mkdir', 'mkdtempSync', 'mkdtemp', 'chmodSync', 'chmod', 'fchmodSync', 'fchmod', 'writeSync', 'write', 'ftruncateSync', 'ftruncate'],
  exec: ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'],
};
const API = new Set(Object.values(KINDS).flat());
const FS_MODULES = new Set(['node:fs', 'fs', 'node:fs/promises', 'fs/promises', 'node:child_process', 'child_process']);
const MOD = String.raw`(?<q>['"\x60])([^'"\x60]*)\k<q>`;   // a module named by a fixed string: '...', "..." or `...` (with no ${...})

// The code of a module with comments, strings, template text and regular expressions blanked (line breaks kept, so line
// numbers stay right); a template's ${...} stays code. strings: keep quoted strings ('...' and "...") and templates with no
// ${...} in them as written (to read the module a dynamic import names).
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
      let j = i + 1, t = '`', subs = false;
      while (j < n) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === '`') { j++; break; }
        if (src[j] === '$' && src[j + 1] === '{') {
          let depth = 1, k = j + 2;
          while (k < n && depth) { if (src[k] === '{') depth++; else if (src[k] === '}') depth--; k++; }
          t += '${' + codeOf(src.slice(j + 2, k - 1), { strings }) + '}';
          subs = true; j = k; continue;
        }
        if (src[j] === '\n') t += '\n';
        j++;
      }
      out += strings && !subs ? src.slice(i, j) : `${t}\``; i = j; prev = '`'; continue;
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

const escape = s => s.replace(/[$]/g, '\\$');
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
  const code = codeOf(src), quotedAll = codeOf(src, { strings: true });
  const requires = [...code.matchAll(/(?:\b(?:const|let|var)\s+|,\s*)([\w$]+)\s*=\s*createRequire\s*\(/g)].map(m => m[1]);
  // an expression that is one of those modules: an import(), process.getBuiltinModule() or a require of it, by a fixed string
  const modCall = () => `(?:(?:await\\s+)?import|process\\s*\\.\\s*getBuiltinModule|createRequire\\s*\\([^()]*\\)${requires.map(r => `|${escape(r)}`).join('')})\\s*\\(\\s*${MOD}\\s*\\)`;
  // names and namespaces the code binds from those modules (or from a namespace already known), until nothing new is found
  for (let round = 0, grew = true; grew && round < 8; round++) {
    grew = false;
    const known = [...spaces].map(escape).join('|'), from = `(?:${modCall()}|(${known || '(?!)'})(\\s*\\.\\s*promises)?(?=\\s*(?:[;,)\\n]|$)))`;
    for (const m of quotedAll.matchAll(new RegExp(`(?:\\b(?:const|let|var)\\s+|,\\s*)([\\w$]+)\\s*=\\s*\\(?\\s*${from}`, 'g'))) {
      const mod = m[3], ns = m[4];
      if ((mod !== undefined && FS_MODULES.has(mod)) || ns !== undefined) { if (!spaces.has(m[1])) { spaces.add(m[1]); grew = true; } }
    }
    for (const m of quotedAll.matchAll(new RegExp(`(?:\\b(?:const|let|var)\\s+|,\\s*)\\{([^}]*)\\}\\s*=\\s*\\(?\\s*${from}`, 'g'))) {
      const mod = m[3], ns = m[4], promisesOf = !!m[5];
      if (!((mod !== undefined && FS_MODULES.has(mod)) || ns !== undefined)) continue;
      for (const part of m[1].split(',')) {
        const [orig, local] = part.split('=')[0].split(':').map(s => s.trim());
        const as = local || orig;
        if (!orig || !as) continue;
        if (API.has(orig) && names.get(as) !== orig) { names.set(as, orig); grew = true; }
        else if (orig === 'promises' && !promisesOf && !spaces.has(as)) { spaces.add(as); grew = true; }
      }
    }
  }
  const lines = code.split('\n'), quoted = quotedAll.split('\n');
  const spaceOf = n => spaces.has(n);
  // (a name starts where it is not inside another name nor after a member's dot; a spread's three dots are no member's, so
  // [...readdirSync(d)] is a call)
  lines.forEach((l, k) => {
    const q = quoted[k] ?? '', at = api => out.push({ file, line: k + 1, api });
    for (const m of l.matchAll(/(?<![\w$])(?<![^.]\.)(?<!^\.)([\w$]+)\s*(?:\?\.\s*)?\(/g)) if (names.has(m[1])) at(names.get(m[1]));
    for (const m of l.matchAll(/(?<![\w$])(?<![^.]\.)(?<!^\.)([\w$]+)\s*\??\.\s*([\w$]+)\s*(?:\?\.\s*)?\(/g)) if (spaceOf(m[1]) && API.has(m[2])) at(m[2]);
    for (const m of l.matchAll(/(?<![\w$])(?<![^.]\.)(?<!^\.)([\w$]+)\s*\??\.\s*promises\s*\??\.\s*([\w$]+)\s*(?:\?\.\s*)?\(/g)) if (spaceOf(m[1]) && API.has(m[2])) at(m[2]);
    // fs['x'](...) (the name written out: read with the strings kept), and fs[name](...) (not: any call at all)
    for (const m of q.matchAll(new RegExp(`(?<![\\w$.])([\\w$]+)\\s*(?:\\??\\.\\s*promises\\s*)?(?:\\?\\.)?\\s*\\[\\s*${MOD}\\s*\\]\\s*(?:\\?\\.\\s*)?\\(`, 'g'))) if (spaceOf(m[1]) && API.has(m[3])) at(m[3]);
    for (const m of l.matchAll(/(?<![\w$])(?<![^.]\.)(?<!^\.)([\w$]+)\s*(?:\??\.\s*promises\s*)?(?:\?\.)?\s*\[([^\]]*)\]\s*(?:\?\.\s*)?\(/g)) if (spaceOf(m[1]) && !/^\s*(''|""|``)\s*$/.test(m[2])) at('fs[]');
    // a call on one of the modules itself: getBuiltinModule('node:fs').x(...), (await import('node:fs')).x(...)
    for (const m of q.matchAll(new RegExp(`${modCall()}\\s*\\)?\\s*\\??\\.\\s*([\\w$]+)\\s*(?:\\?\\.\\s*)?\\(`, 'g'))) if (FS_MODULES.has(m[2]) && API.has(m[3])) at(m[3]);
    // import(): of anything but a fixed string (a template with ${...} is not one); of the modules themselves
    for (const m of l.matchAll(/(?<![\w$])(?<![^.]\.)(?<!^\.)import\s*\(\s*([^)]?)/g)) {
      if (!/['"`]/.test(m[1])) at('import()');
      else if (m[1] === '`' && /^`[^`]*\$\{/.test(l.slice(m.index + m[0].length - 1))) at('import()');
    }
    for (const m of q.matchAll(new RegExp(`(?<![\\w$.])import\\s*\\(\\s*${MOD}`, 'g'))) if (FS_MODULES.has(m[2])) at('import(fs)');
    // process.getBuiltinModule(): of the modules themselves, or of a name not written out
    for (const m of l.matchAll(/\bgetBuiltinModule\s*\(\s*([^)]?)/g)) {
      if (!/['"`]/.test(m[1]) || (m[1] === '`' && /^`[^`]*\$\{/.test(l.slice(m.index + m[0].length - 1)))) at('import()');
    }
    for (const m of q.matchAll(new RegExp(`\\bgetBuiltinModule\\s*\\(\\s*${MOD}`, 'g'))) if (FS_MODULES.has(m[2])) at('import(fs)');
    // a re-export of the modules: export { x } from 'node:fs', export * from 'node:fs'
    for (const m of q.matchAll(new RegExp(`\\bexport\\s*(?:\\*\\s*(?:as\\s+[\\w$]+\\s*)?|\\{[^}]*\\}\\s*)from\\s*${MOD}`, 'g'))) if (FS_MODULES.has(m[2])) at('import(fs)');
    for (const r of requires) for (const _ of l.matchAll(new RegExp(`(?<![\\w$.])${escape(r)}\\s*\\(`, 'g'))) at('require()');
    for (const _ of l.matchAll(/(?<![\w$])(?<![^.]\.)(?<!^\.)createRequire\s*\([^()]*\)\s*\(/g)) at('require()');
    for (const _ of l.matchAll(/\bnew\s+Worker\s*\(/g)) at('Worker');
  });
  return out;
}

// every .js and .mjs file under root/src, sorted
export function sourceFiles(root) {
  const files = [];
  const walk = d => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (e.isFile() && /\.m?js$/.test(e.name)) files.push(p); } };
  walk(join(root, 'src'));
  return files.sort();
}

// every site under root/src
export function scan(root) {
  return sourceFiles(root).flatMap(f => sitesIn(relative(root, f).split(sep).join('/'), readFileSync(f, 'utf8')));
}

// Where the function that holds the code at `index` begins: the `{` of the innermost function body around it (after `=>`,
// or after the parameters of a function or a method), else 0 (the module itself). code: codeOf's.
const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'with', 'return', 'typeof', 'await', 'yield']);
export function functionStart(code, index) {
  for (let i = index - 1, depth = 0; i >= 0; i--) {
    if (code[i] === '}') depth++;
    else if (code[i] === '{') {
      if (depth) { depth--; continue; }
      const before = code.slice(0, i).trimEnd();
      if (before.endsWith('=>')) return i;
      if (before.endsWith(')')) {
        let d = 0, j = before.length - 1;
        for (; j >= 0; j--) { if (before[j] === ')') d++; else if (before[j] === '(' && --d === 0) break; }
        const head = /([\w$]+)\s*$/.exec(before.slice(0, j))?.[1];
        if (head && !KEYWORDS.has(head)) return i;
      }
    }
  }
  return 0;
}

// The writers of a project's or a person's files (writeFileExclusive, appendPlainFile) whose file is not named by fileIn
// where it is written: fileIn(...) itself, or a name whose last assignment before the call, in the same function, is
// `name = fileIn(...)`. Comments, strings and regular expressions are skipped (codeOf). Returns 'file: call' lines.
export function fileInWrites(rel, src) {
  const t = codeOf(src), bad = [];
  for (const m of t.matchAll(/(?<![\w$]|function\s+)\b(writeFileExclusive|appendPlainFile)\s*\(\s*/g)) {
    const at = m.index + m[0].length, arg = t.slice(at, at + 80);
    if (/^fileIn\s*\(/.test(arg)) continue;
    const id = /^([A-Za-z_$][\w$]*)\s*[,)]/.exec(arg)?.[1];
    if (id) {
      const body = t.slice(functionStart(t, m.index), m.index), sets = [...body.matchAll(new RegExp(`(?<![\\w$.])${escape(id)}\\s*=(?![=>])\\s*`, 'g'))], last = sets[sets.length - 1];
      if (last && /^fileIn\s*\(/.test(body.slice(last.index + last[0].length))) continue;
    }
    bad.push(`${rel}: ${m[1]}(${arg.split('\n')[0].slice(0, 60)}`);
  }
  return bad;
}
