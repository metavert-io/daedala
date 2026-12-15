// What Daedala's page modules export (solvers, nodes, kit, sound, director, tracks...), read from their text without
// importing them (a GPU or browser module costs too much to import just to list it): every exported function with its
// parameters (and the keys of an options object it destructures), class and constant, every name of a declaration that
// exports several (export const A = 1, B = 2), the names an export list gives (export { a, b as c }), and what a module
// re-exports from another of Daedala's own files (export * from './x.js', export { a } from './x.js'), each with the
// comment above it. Shared by `daedala catalog` (a module's entry) and scripts/gen-types.mjs (types/modules.d.ts).
//
// The files read are Daedala's own (its package.json's exports, and the relative files they re-export from), inside its
// own folder: never a path a project or a caller gives.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const IDENT = /^[A-Za-z_$][\w$]*$/;

function cleanComment(block) {
  return block
    .replace(/^\s*\/\*\*?|\*\/\s*$/g, '')
    .split('\n')
    .map(l => l.replace(/^\s*(?:\/\/|\*)\s?/, '').trimEnd())
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// the comment just above line lineIdx: a block comment ending on the line before, or a run of // lines
function leadingDoc(lines, lineIdx) {
  const buf = [];
  let i = lineIdx - 1;
  while (i >= 0 && !lines[i].trim()) i--;
  if (i >= 0 && /\*\/\s*$/.test(lines[i])) {
    while (i >= 0) {
      buf.unshift(lines[i]);
      if (/^\s*\/\*/.test(lines[i])) break;
      i--;
    }
    return cleanComment(buf.join('\n'));
  }
  while (i >= 0 && /^\s*\/\//.test(lines[i])) {
    buf.unshift(lines[i]);
    i--;
  }
  return buf.length ? cleanComment(buf.join('\n')) : '';
}

// Walk text from `from`, skipping strings, template literals, comments and regular expressions, calling at(i, c, depth) at
// every other character (an opening bracket counted in depth already, a closing one still); at returns true to stop.
// Returns the index stopped at (or text.length).
function walk(text, from, at) {
  let depth = 0, str = null, prev = '';
  for (let i = from; i < text.length; i++) {
    const c = text[i], n = text[i + 1];
    if (str) {
      if (c === '\\') { i++; continue; }
      if (c === str) { str = null; prev = c; }
      continue;
    }
    if (c === '/' && n === '/') { while (i < text.length && text[i] !== '\n') i++; i--; continue; }
    if (c === '/' && n === '*') { const e = text.indexOf('*/', i + 2); i = e < 0 ? text.length : e + 1; continue; }
    if (c === '"' || c === "'" || c === '`') { str = c; continue; }
    // a regular expression (a / where a value starts): to its closing /, its classes and escapes skipped
    if (c === '/' && (prev === '' || '(,=:[!&|?{};+-*%<>~^'.includes(prev))) {
      let cls = false, j = i + 1;
      for (; j < text.length && text[j] !== '\n'; j++) {
        if (text[j] === '\\') { j++; continue; }
        if (text[j] === '[') cls = true; else if (text[j] === ']') cls = false; else if (text[j] === '/' && !cls) break;
      }
      if (j < text.length && text[j] === '/') { i = j; prev = '/x'; continue; }
    }
    if (c === '(' || c === '[' || c === '{') depth++;
    if (at(i, c, depth)) return i;
    if (c === ')' || c === ']' || c === '}') depth--;
    if (!/\s/.test(c)) prev = c;
  }
  return text.length;
}
// the index of a parameter's or a declarator's own = (at the top level, not ==, =>, <=, >= or !=), or -1
function topLevelEq(t) {
  const i = walk(t, 0, (k, c, depth) => depth === 0 && c === '=' && t[k + 1] !== '=' && t[k + 1] !== '>' && !'=!<>'.includes(t[k - 1] ?? ''));
  return i < t.length ? i : -1;
}

// the text inside the balanced brackets that open at `open`
function balanced(text, open) {
  const end = walk(text, open, (i, c, depth) => (c === ')' || c === ']' || c === '}') && depth === 1);
  return text.slice(open + 1, end);
}

// Split a list at its top-level commas.
export function splitParams(raw) {
  const out = [];
  let start = 0;
  walk(raw, 0, (i, c, depth) => { if (c === ',' && depth === 0) { out.push(raw.slice(start, i)); start = i + 1; } return false; });
  out.push(raw.slice(start));
  return out.map(s => s.trim()).filter(Boolean);
}

// The top-level keys of a destructuring pattern like `{ r = 0.008, mat = 'default', ...rest } = {}` (null if it is not one)
function destructuredKeys(param) {
  const t = param.trim();
  if (!t.startsWith('{')) return null;
  const keys = [];
  for (const part of splitParams(balanced(t, 0))) {
    if (part.startsWith('...')) continue;
    const m = /^([A-Za-z_$][\w$]*)/.exec(part);
    if (m) keys.push(m[1]);
  }
  return keys;
}

/**
 * A JavaScript parameter list as TypeScript declaration parameters: every name once (a destructured object is `options`,
 * then `options2`, `options3`... never a name another parameter has), a parameter with a default (and every one after it)
 * optional, a destructured object typed by its keys, the rest any.
 */
export function toTsParams(rawParams) {
  const parts = splitParams(rawParams), out = [], used = new Set();
  for (const p of parts) { const m = /^(?:\.\.\.)?([A-Za-z_$][\w$]*)\s*(?:=|$)/.exec(p.replace(/\s+/g, ' ').trim()); if (m) used.add(m[1]); }
  const fresh = base => { let n = base, k = 2; while (used.has(n)) n = `${base}${k++}`; used.add(n); return n; };
  let optional = false;
  for (const [idx, raw] of parts.entries()) {
    const p = raw.replace(/\s+/g, ' ').trim();
    const hasDefault = topLevelEq(p) >= 0;
    if (hasDefault) optional = true;
    const q = optional ? '?' : '';
    if (p.startsWith('...')) { out.push(`...${IDENT.test(p.slice(3).trim()) ? p.slice(3).trim() : fresh('args')}: any[]`); break; }
    const keys = destructuredKeys(p);
    if (keys) { out.push(`${fresh('options')}${q}: { ${keys.map(k => `${k}?: any; `).join('')}[key: string]: any }`); continue; }
    if (p.startsWith('[')) { out.push(`${fresh(`arg${idx}`)}${q}: any[]`); continue; }
    const m = /^([A-Za-z_$][\w$]*)/.exec(p);
    out.push(`${m ? m[1] : fresh(`arg${idx}`)}${q}: any`);
  }
  return out.join(', ');
}

// The declarators of a `const`/`let`/`var` declaration starting at `from` (after the keyword), up to its end: [{ names,
// init }] (names: the declared binding, or every name a destructuring pattern binds)
function declarators(text, from) {
  const end = walk(text, from, (i, c, depth) => depth === 0 && (c === ';' || (c === '\n' && /^\s*(?:export|import|const|let|var|function|class|async|\/\/|\/\*|$)/.test(text.slice(i + 1, i + 40)) && !/[,=(+\-*/&|?:]\s*$/.test(text.slice(from, i)))));
  return splitParams(text.slice(from, end)).map(d => {
    const eq = topLevelEq(d);
    const lhs = (eq < 0 ? d : d.slice(0, eq)).trim(), init = eq < 0 ? '' : d.slice(eq + 1).trim();
    if (IDENT.test(lhs)) return { names: [lhs], init };
    // a destructuring pattern: the names it binds (a key's own name, or what it renames it to)
    const names = [];
    const pat = s => {
      const t = s.trim();
      if (t.startsWith('{') || t.startsWith('[')) { for (const part of splitParams(balanced(t, 0))) { const x = part.replace(/^\.\.\./, ''); const colon = walk(x, 0, (i, c, depth) => depth === 0 && c === ':'); if (t.startsWith('{') && colon < x.length) pat(x.slice(colon + 1)); else pat(x); } return; }
      const m = /^([A-Za-z_$][\w$]*)/.exec(t);
      if (m) names.push(m[1]);
    };
    pat(lhs);
    return { names, init: '' };
  });
}

// An initializer that is a function: { async, params } (or null)
function functionInit(init) {
  const t = init.trim();
  let m = /^(async\s+)?function\s*\*?\s*[A-Za-z_$]?[\w$]*\s*\(/.exec(t);
  if (m) return { async: !!m[1], params: balanced(t, m[0].length - 1).replace(/\s+/g, ' ').trim() };
  m = /^(async\s+)?\(/.exec(t);
  if (m) {
    const open = m[0].length - 1, inner = balanced(t, open), after = t.slice(open + inner.length + 2);
    if (/^\s*=>/.test(after)) return { async: !!m[1], params: inner.replace(/\s+/g, ' ').trim() };
    return null;
  }
  m = /^(async\s+)?([A-Za-z_$][\w$]*)\s*=>/.exec(t);
  if (m) return { async: !!m[1], params: m[2] };
  return null;
}

/** A module's text -> [{ name, kind: 'function' | 'class' | 'const' | 'default', async?, params?, doc }] */
export function extractSignatures(text, filePath = null, seen = new Set()) {
  if (filePath) {
    if (seen.has(filePath)) return [];
    seen.add(filePath);
  }
  const lines = text.split('\n');
  const offsets = [0];
  for (let i = 0; i < lines.length; i++) offsets.push(offsets[i] + lines[i].length + 1);
  const lineAt = idx => { let lo = 0, hi = lines.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (offsets[mid] <= idx) lo = mid; else hi = mid - 1; } return lo; };

  // the module's top-level declarations, exported or not (for an export list naming them)
  const defs = new Map();
  for (const m of text.matchAll(/^(?:export\s+)?(async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/gm)) {
    defs.set(m[2], { name: m[2], kind: 'function', async: !!m[1], params: balanced(text, m.index + m[0].length - 1).replace(/\s+/g, ' ').trim(), doc: leadingDoc(lines, lineAt(m.index)) });
  }
  for (const m of text.matchAll(/^(?:export\s+)?class\s+([A-Za-z_$][\w$]*)/gm)) defs.set(m[1], { name: m[1], kind: 'class', doc: leadingDoc(lines, lineAt(m.index)) });
  const declared = [];
  for (const m of text.matchAll(/^(export\s+)?(?:const|let|var)\s+/gm)) {
    const doc = leadingDoc(lines, lineAt(m.index));
    for (const d of declarators(text, m.index + m[0].length)) {
      const fn = d.names.length === 1 ? functionInit(d.init) : null;
      for (const name of d.names) {
        const s = fn ? { name, kind: 'function', async: fn.async, params: fn.params, doc } : { name, kind: 'const', doc };
        if (!defs.has(name)) defs.set(name, s);
        if (m[1]) declared.push(s);
      }
    }
  }

  const out = new Map();
  const put = s => { if (!out.has(s.name)) out.set(s.name, s); };
  for (const m of text.matchAll(/^export\s+(?:async\s+)?(function\s*\*?|class)\s*([A-Za-z_$][\w$]*)/gm)) put(defs.get(m[2]) ?? { name: m[2], kind: m[1].startsWith('class') ? 'class' : 'function', doc: '' });
  for (const s of declared) put(s);
  // another of Daedala's own files, read for what this one re-exports from it
  const from = rel => {
    if (!filePath || !rel.startsWith('.')) return null;
    const sub = resolve(dirname(filePath), rel);
    if (!existsSync(sub) || seen.has(sub)) return null;
    try { return extractSignatures(readFileSync(sub, 'utf8'), sub, seen); } catch { return null; }
  };
  for (const m of text.matchAll(/^export\s*\{([^}]*)\}\s*(?:from\s*['"]([^'"]+)['"])?/gm)) {
    const sub = m[2] !== undefined ? from(m[2]) : null;
    for (const part of m[1].split(',')) {
      const cleaned = part.trim();
      if (!cleaned) continue;
      const [local, exported] = cleaned.split(/\s+as\s+/).map(s => s.trim()), name = exported ?? local;
      if (!IDENT.test(name) || name === 'default') continue;
      const d = m[2] !== undefined ? sub?.find(s => s.name === local) : defs.get(local);
      put(d ? { ...d, name } : { name, kind: 'const', doc: '' });
    }
  }
  for (const m of text.matchAll(/^export\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from/gm)) put({ name: m[1], kind: 'const', doc: '' });
  for (const m of text.matchAll(/^export\s+\*\s+from\s*['"](\.[^'"]+)['"]/gm)) for (const s of from(m[1]) ?? []) if (s.kind !== 'default') put(s);
  if (/^export\s+default\b/m.test(text)) out.set('default', { name: 'default', kind: 'default', doc: '' });
  return [...out.values()];
}
