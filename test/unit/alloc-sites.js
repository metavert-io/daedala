// The raw allocations in Daedala's ops and solvers (src/ops, src/solvers), found by reading the code (not running it): what
// security-r14-alloc-inventory.test.js holds against its list. An op's settings can come from a caller it does not trust, so
// what it allocates is counted before it is made (geo/limits.js: plannedFits for its output, ctx.alloc for its own typed
// arrays, ctx.reserve for what a solver or the GPU will allocate); a raw allocation is one that does none of that itself.
// The kinds:
//
//   - typed: new Float32Array(...) and every other typed array type (Int8 to BigUint64, Uint8Clamped);
//   - dynamic: new on a constructor chosen as it runs (new (a ? Int32Array : Float32Array)(n), new a.data.constructor(n),
//     new C[type](n), or a name the file neither imports nor declares as a class: a parameter or a local, such as new T(n));
//   - from: Float32Array.from(...) and .of(...) for every typed array type;
//   - array: new Array(n), Array(n), Array.from(...) (a list of a given length, Array.from({ length: n }), or a copy of
//     whatever it is given);
//   - buffer: new ArrayBuffer(n), new SharedArrayBuffer(n), Buffer.alloc(n), Buffer.allocUnsafe(n), Buffer.from(...) and
//     Buffer.concat(...);
//   - gpu: three.js's instancedArray(n) and attributeArray(n), new StorageBufferAttribute(...),
//     StorageInstancedBufferAttribute or IndirectStorageBufferAttribute, and WebGPU's device.createBuffer(...);
//   - texture: new DataTexture, Data3DTexture, DataArrayTexture, StorageTexture, Storage3DTexture, StorageArrayTexture and
//     RenderTarget, and WebGPU's device.createTexture(...) (a GPU texture of the size it is given);
//   - layer: a field and its layers, new Field(...) and field.addLayer(...) (a Float32Array a cell of the dims it is given);
//   - select: an attribute table's copy for a list of indices, table.select(list) (every attribute, a row an index).
//
// The counted calls are found too, as kinds of their own: alloc (ctx.alloc, or alloc on whatever holds the node's account),
// reserve (the same for reserve), fits (plannedFits) and work (plannedWork and workCounter: a budget for its loops). So
// are the calls of the helpers that allocate for an op in their own modules, as the kind helper: meshTree and meshQuery (a
// ray tree over a geometry's polygons), fieldTriangles and triGeo (a height field as triangles, and a geometry of them),
// triangulate, pointNormals, reliefMaps (ground/relief.js: a relief's maps, RGBA bytes over a field) and .clone() (a copy
// of a whole geometry); no raw site of the file that calls them, but an
// op that calls one counts in that file too (security-r14-alloc-inventory.test.js). Not counted as raw: a Geometry's attributes as an op adds them to
// its output (table.add: the output's counts, which plannedFits and the cook's checkGeometry hold to its limits, times an
// attribute's size), three.js's BufferAttribute
// and geometries (they wrap arrays already made), uniformArray (a uniform buffer, at most 64 KiB on any device), and the
// copies a plain array makes as it goes (slice, map, spread, push). Comments and the insides of strings and regular
// expressions are skipped (fs-sites.js codeOf), so a word in a message or a comment is never an allocation.
//
// What sizes each raw site (its `size`), read from the code round it:
//
//   - 'fixed': its arguments are constants: numbers, and names the module binds at its top level to constants (or imports
//     in capitals, such as GEO_LIMITS.builder), with Math's functions; a new Field, which holds no cells itself (its layers
//     are made by addLayer, a site of its own, or installed by setLayer from an array made elsewhere); a view on an
//     array's own buffer (new Uint32Array(a.buffer), Buffer.from(a.buffer, ...)), which makes no new elements;
//   - 'output': the array it makes goes into the op's output as it is made, and nowhere else first: it is an argument of
//     an output call (an attribute table's set(name, type, size, data), Geometry.fromPositions, setTopology, setPolys, a
//     field's setLayer or layers.set, a geometry's fields.set), or the value of a geometry's points, verts, prims,
//     primStart, vertPoint, primClosed or frames; or it is assigned to a name (pushed onto a list, or returned by an arrow
//     function given a name) that the function declaring that name passes to one of those, as a whole argument. A field's
//     new layer (addLayer) is output unless the field is one the op made itself (new Field) and never adds to a geometry;
//   - undefined: anything else, such as an array the op works in (a copy, a query, scratch, flags, a map, a buffer shared
//     with worker threads, a copy for the GPU) or one it returns to a caller. An array made and at once changed into
//     another (new Float32Array(n).map(...)) is one of these too; .fill and .subarray keep the array they are called on.
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { codeOf } from './fs-sites.js';

export { codeOf };

const TYPED = '(?:Float32|Float64|Int8|Int16|Int32|Uint8|Uint8Clamped|Uint16|Uint32|BigInt64|BigUint64)Array';
export const RAW = ['typed', 'dynamic', 'from', 'array', 'buffer', 'gpu', 'texture', 'layer', 'select'];
export const COUNTED = ['alloc', 'reserve', 'fits', 'work'];
export const HELPERS = ['meshTree', 'meshQuery', 'fieldTriangles', 'triGeo', 'triangulate', 'pointNormals', 'reliefMaps', 'clone'];
// built-in classes that are not arrays: new on one of them is no allocation this scan counts
const BUILTINS = new Set(['Map', 'Set', 'WeakMap', 'WeakSet', 'WeakRef', 'Error', 'TypeError', 'RangeError', 'SyntaxError', 'Promise', 'URL', 'URLSearchParams', 'Worker', 'DataView', 'Date', 'RegExp', 'Proxy', 'Function', 'Object', 'TextEncoder', 'TextDecoder', 'AbortController', 'FinalizationRegistry', 'Intl']);
const TEXTURES = 'DataTexture|Data3DTexture|DataArrayTexture|StorageTexture|Storage3DTexture|StorageArrayTexture|RenderTarget';
const STORAGE = 'StorageBufferAttribute|StorageInstancedBufferAttribute|IndirectStorageBufferAttribute';

// where a name starts: not inside another name nor after a member's dot (a spread's three dots are no member's)
const START = String.raw`(?<![\w$])(?<![^.]\.)(?<!^\.)`;
const PATTERNS = [
  ['typed', new RegExp(`${START}new\\s+${TYPED}\\s*\\(`, 'g')],
  ['from', new RegExp(`${START}${TYPED}\\s*\\.\\s*(?:from|of)\\s*\\(`, 'g')],
  ['array', new RegExp(`${START}(?:new\\s+)?Array\\s*\\(`, 'g')],
  ['array', new RegExp(`${START}Array\\s*\\.\\s*from\\s*\\(`, 'g')],
  ['buffer', new RegExp(`${START}new\\s+(?:Shared)?ArrayBuffer\\s*\\(`, 'g')],
  ['buffer', new RegExp(`${START}Buffer\\s*\\.\\s*(?:alloc(?:Unsafe|UnsafeSlow)?|from|concat)\\s*\\(`, 'g')],
  ['gpu', new RegExp(`${START}(?:instancedArray|attributeArray)\\s*\\(`, 'g')],
  ['gpu', /\.\s*createBuffer\s*\(/g],
  ['gpu', new RegExp(`${START}new\\s+(?:[\\w$]+\\.)?(?:${STORAGE})\\s*\\(`, 'g')],
  ['texture', new RegExp(`${START}new\\s+(?:[\\w$]+\\.)?(?:${TEXTURES})\\s*\\(`, 'g')],
  ['texture', /\.\s*createTexture\s*\(/g],
  ['layer', new RegExp(`${START}new\\s+Field\\s*\\(`, 'g')],
  ['layer', /\.\s*addLayer\s*\(/g],
  ['select', /\.\s*select\s*\(/g],
  ['alloc', /(?<![\w$.])alloc\s*\(/g],
  ['alloc', /(?:[\w$)\]])\s*\.\s*alloc\s*\(/g],
  ['reserve', /(?<![\w$.])reserve\s*\(/g],
  ['reserve', /(?:[\w$)\]])\s*\.\s*reserve\s*\(/g],
  ['fits', /(?<![\w$])plannedFits\s*\(/g],
  ['work', /(?<![\w$])(?:plannedWork|workCounter)\s*\(/g],
  // (a helper called, by name or as a member, not declared: function meshTree(g) is no call)
  ['helper', new RegExp(`(?<!\\bfunction\\s*\\*?\\s*)(?<![\\w$])(?:${HELPERS.filter(h => h !== 'clone').join('|')})\\s*\\(`, 'g')],
  ['helper', /\.\s*clone\s*\(/g],
];

// the names a module imports, and the classes and functions it declares: new on one of these is a class, not an array
function namesOf(code) {
  const out = new Set();
  for (const m of code.matchAll(/import\s+([^;]+?)\s+from\b/g)) {
    const spec = m[1];
    for (const b of spec.matchAll(/\{([^}]*)\}/g)) for (const part of b[1].split(',')) { const w = part.trim().split(/\s+as\s+/); if (w[0]) out.add((w[1] ?? w[0]).trim()); }
    for (const ns of spec.matchAll(/\*\s*as\s+([\w$]+)/g)) out.add(ns[1]);
    const def = /^([\w$]+)\s*(,|$)/.exec(spec.trim()); if (def) out.add(def[1]);
  }
  for (const m of code.matchAll(/(?<![\w$.])(?:class|function\*?)\s+([\w$]+)/g)) out.add(m[1]);
  return out;
}

// [{ file, line, kind, size }] for one module's source (size: what sizes a raw site, above; the counted calls have none)
export function sitesIn(file, src) {
  const out = [], code = codeOf(src), known = namesOf(code), lines = code.split('\n'), reader = readerOf(code);
  const typedName = new RegExp(`^${TYPED}$`), skip = new RegExp(`^(?:Array|ArrayBuffer|SharedArrayBuffer|${TEXTURES}|${STORAGE})$`);
  let at = 0;
  lines.forEach((l, k) => {
    const site = (kind, m, open) => { const s = { file, line: k + 1, kind }; if (RAW.includes(kind)) s.size = sizeOf(reader, kind, at + m.index, at + open); out.push(s); };
    // (Buffer.alloc is a buffer, not the node's account; a method named alloc on something else is the account)
    const masked = l.replace(/(?<![\w$.])Buffer\s*\.\s*alloc/g, m => m.replace('alloc', 'ALOC'));
    for (const [kind, re] of PATTERNS) for (const m of (kind === 'alloc' ? masked : l).matchAll(re)) site(kind, m, l.indexOf('(', m.index));
    // new on something that is not a typed array type by name: a parenthesised expression, a .constructor, an index, or a
    // name neither imported nor declared here (a parameter or a local, which holds a constructor chosen as it runs)
    for (const m of l.matchAll(new RegExp(String.raw`${START}new(?:\s*(\()|\s+([\w$]+(?:\s*\.\s*[\w$]+)*\s*(?:\[[^\]]*\])?)\s*\()`, 'g'))) {
      const t = m[1] ?? m[2].replace(/\s+/g, '');
      // (its arguments' bracket: after the parenthesised constructor, or the one the match ends with)
      const open = () => { const o = m.index + m[0].length - 1; if (!m[1]) return o; const c = reader.match[at + o] - at; return l.indexOf('(', c + 1); };
      if (t === '(' || /\.constructor$/.test(t) || /\]$/.test(t)) { site('dynamic', m, open()); continue; }
      if (t.includes('.') || typedName.test(t) || skip.test(t) || BUILTINS.has(t) || known.has(t)) continue;
      site('dynamic', m, open());
    }
    at += l.length + 1;
  });
  return out;
}

// ------------------------------------------------------------------ what sizes a raw site
// A module's code read once: every bracket's partner (match), the innermost bracket open at each place (top), which
// braces are function bodies, the names bound to constants at its top level, and its output calls.
function readerOf(code) {
  const n = code.length, match = new Int32Array(n).fill(-1), top = new Int32Array(n), stack = [];
  for (let i = 0; i < n; i++) {
    top[i] = stack.length ? stack[stack.length - 1] : -1;
    const c = code[i];
    if (c === '(' || c === '[' || c === '{') stack.push(i);
    else if ((c === ')' || c === ']' || c === '}') && stack.length) { const o = stack.pop(); match[o] = i; match[i] = o; }
  }
  const r = { code, match, top };
  // (names imported in capitals are constants: GEO_LIMITS, LATEST_EDITION)
  const imported = new Set();
  for (const m of code.matchAll(/import\s+([^;]+?)\s+from\b/g)) for (const b of m[1].matchAll(/\{([^}]*)\}/g)) for (const part of b[1].split(',')) { const w = part.trim().split(/\s+as\s+/); const k = (w[1] ?? w[0]).trim(); if (/^[A-Z][A-Z0-9_]*[A-Z0-9]$/.test(k)) imported.add(k); }
  r.consts = constsOf(r, imported);
  // the fields the op makes itself (x = new Field(...)) and never adds to a geometry: what it adds to them is not output
  const made = [...code.matchAll(/(?<![\w$.])([\w$]+)\s*=\s*new\s+Field\s*\(/g)].map(m => m[1]);
  r.working = new Set();
  r.outCalls = outCallsOf(r);
  for (const f of made) if (!r.outCalls.some(o => o.name === 'fields.set' && o.args.some(a => a === f))) r.working.add(f);
  r.outCalls = r.outCalls.filter(o => !(o.field && r.working.has(o.field)));
  return r;
}
const prevAt = (code, i) => { let j = i - 1; while (j >= 0 && /\s/.test(code[j])) j--; return j; };
const wordBefore = (code, j) => /[\w$]+$/.exec(code.slice(Math.max(0, j - 40), j + 1))?.[0] ?? '';
const NOT_CALLEE = /^(?:if|for|while|switch|catch|with|return|typeof|case|in|of|new|delete|void|throw|yield|await|else|do|instanceof)$/;
// a '(' that calls something (not a grouping, an if's or a for's)
function isCall(r, o) {
  const j = prevAt(r.code, o); if (j < 0) return false;
  const c = r.code[j];
  if (c === ')' || c === ']') return true;
  return /[\w$]/.test(c) && !NOT_CALLEE.test(wordBefore(r.code, j));
}
// a '{' that opens a block (a function's body, an if's...) rather than an object
function isBlock(r, o) {
  const j = prevAt(r.code, o); if (j < 0) return true;
  const c = r.code[j];
  if (c === ')' || c === ';' || c === '{' || c === '}') return true;
  if (c === '>' && r.code[j - 1] === '=') return true;
  return /[\w$]/.test(c) && /^(?:else|try|do|finally)$/.test(wordBefore(r.code, j));
}
// a function's body: [params start, body open] for every enclosing function, innermost first
function functionsAround(r, i) {
  const out = [];
  for (let b = r.top[i]; b >= 0; b = r.top[b]) {
    if (r.code[b] !== '{') continue;
    const j = prevAt(r.code, b); if (j < 0) continue;
    if (r.code[j] === ')') { const o = r.match[j]; if (o >= 0 && !/^(?:if|for|while|switch|catch|with)$/.test(wordBefore(r.code, prevAt(r.code, o)))) out.push([o, b]); }
    else if (r.code[j] === '>' && r.code[j - 1] === '=') { const k = prevAt(r.code, j - 1); out.push([r.code[k] === ')' ? r.match[k] : k - wordBefore(r.code, k).length + 1, b]); }
  }
  return out;
}
// the top-level arguments of the call whose '(' is at o
function argsOf(r, o) {
  const out = [], e = r.match[o]; if (e < 0) return out;
  let s = o + 1;
  for (let i = o + 1; i < e; i++) { const c = r.code[i]; if (c === '(' || c === '[' || c === '{') { i = r.match[i]; continue; } if (c === ',') { out.push(r.code.slice(s, i).trim()); s = i + 1; } }
  const last = r.code.slice(s, e).trim(); if (last || out.length) out.push(last);
  return out;
}
// the output calls: [{ at: '(' index, name, args, field: the receiver's first name for a field's own calls }]
function outCallsOf(r) {
  const out = [];
  for (const m of r.code.matchAll(/(?:\.\s*(fields|layers|map)\s*\.\s*set|\.\s*(set|setTopology|setPolys|setLayer)|(?<![\w$])(fromPositions))\s*\(/g)) {
    const o = m.index + m[0].length - 1, args = argsOf(r, o), name = m[1] ? `${m[1]}.set` : m[2] ?? m[3];
    if (name === 'set' && args.length !== 4) continue;   // (a typed array's set, a Map's: not an attribute table's)
    // (an attribute table's own map: an attribute { name, type, size, data } put in it, its data the array)
    if (name === 'map.set') { const d = /^\{[\s\S]*\bdata\s*:\s*([\w$]+)\s*[,}]/.exec(args[1] ?? ''); if (!d) continue; args.push(d[1]); }
    const field = name === 'setLayer' || name === 'layers.set' ? /([\w$]+)[\w$.\s]*$/.exec(r.code.slice(Math.max(0, m.index - 80), m.index).replace(/^[\s\S]*[^\w$.\s]/, ''))?.[1] : undefined;
    out.push({ at: o, name, args, field });
  }
  return out;
}
// the names bound at the top level (a line's first column) to constants: numbers, other such names, Math's, tables of them
function constsOf(r, imported) {
  const decl = [];
  for (const m of r.code.matchAll(/^(?:export\s+)?const\s+/gm)) {
    let i = m.index + m[0].length;
    for (;;) {
      const d = /^([\w$]+)\s*=(?!=)/.exec(r.code.slice(i, i + 200)); if (!d) break;
      let j = i + d[0].length;
      for (; j < r.code.length; j++) { const c = r.code[j]; if (c === '(' || c === '[' || c === '{') { j = r.match[j]; if (j < 0) break; continue; } if (c === ',' || c === ';' || (c === '\n' && /^\S/.test(r.code.slice(j + 1, j + 2)))) break; }
      if (j < 0) break;
      decl.push([d[1], r.code.slice(i + d[0].length, j)]);
      if (r.code[j] !== ',') break;
      i = j + 1; while (/\s/.test(r.code[i] ?? '')) i++;
    }
  }
  const out = new Set();
  out.imported = imported;
  for (let more = true; more;) { more = false; for (const [k, v] of decl) if (!out.has(k) && constant(v.replace(/Object\s*\.\s*freeze/g, '').replace(/(?<=[{,]\s*)[\w$]+\s*:/g, ''), out)) { out.add(k); more = true; } }
  return out;
}
// numbers, blanked strings, Math's functions, constant names (with their members), operators and brackets only (no =:
// an arrow is not a constant)
function constant(text, consts) {
  const t = text.replace(/''|""|``/g, '0').replace(/(?<![\w$.])(?:0[xXbBoO][\da-fA-F_]+|(?:\d[\d_]*(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)n?(?![\w$])/g, '0')
    .replace(/(?<![\w$.])Math\s*\.\s*[\w$]+/g, '0').replace(/(?<![\w$.])(true|false|null|Infinity)(?![\w$])/g, '0')
    .replace(/(?<![\w$.])([A-Za-z_$][\w$]*)(?:\s*\.\s*[A-Za-z_$][\w$]*)*/g, (w, name) => (consts.has(name) || consts.imported?.has(name) ? '0' : w))
    .replace(/===|!==|==|!=|<=|>=/g, '<');
  return /^[\s0+\-*/%()<>&|^~,?:![\]{}]*$/.test(t);
}
// a raw site's size: 'fixed', 'output' or undefined (above); at: where the site starts, open: its arguments' '('
function sizeOf(r, kind, at, open) {
  const { code, match } = r, close = match[open];
  if (open < 0 || close < 0) return undefined;
  const args = code.slice(open + 1, close);
  // fixed: constant arguments (an array of a given length: that length)
  if (kind === 'layer' && /new\s+Field\s*\($/.test(code.slice(at, open + 1))) return 'fixed';
  // (a view on an array's own buffer makes no new elements)
  if ((kind === 'typed' || (kind === 'buffer' && /Buffer\s*\.\s*from\s*\($/.test(code.slice(at, open + 1)))) && /^\s*[\w$.]+\s*\.\s*buffer\s*(?:,|$)/.test(args)) return 'fixed';
  if (kind !== 'select' && kind !== 'layer') {
    const o = code.indexOf('{', open), len = /^\s*\{/.test(args) ? /^\s*length\s*:([\s\S]*)$/.exec(code.slice(o + 1, match[o])) : null;
    if (constant(len ? len[1] : args, r.consts)) return 'fixed';
  }
  // the site's whole expression: from its receiver (x.addLayer, y.points.select) to its call's end, with .fill and .subarray
  let start = at;
  if (code[at] === '.') { start = at; while (start > 0 && /[\w$.\s]/.test(code[start - 1])) start--; while (/\s/.test(code[start])) start++; }
  let end = close + 1;
  for (;;) {
    const m = /^\s*\.\s*(fill|subarray)\s*\(/.exec(code.slice(end, end + 40)); if (!m) break;
    end = match[end + m[0].length - 1] + 1; if (end <= 0) return undefined;
  }
  if (/^\s*(?:\.|\[)/.test(code.slice(end, end + 20)) && !/^\s*\.\s*toReadOnly/.test(code.slice(end, end + 20))) return undefined;   // made and at once changed into another
  // a field's new layer: output unless the op made the field itself and keeps it
  if (kind === 'layer') { const f = /^([\w$]+)/.exec(code.slice(start, at))?.[1]; return f && r.working.has(f) ? undefined : 'output'; }
  // out through the brackets round it: an output call's argument, a pushed value, a list's or an object's member
  let b = r.top[start], from = start;
  for (; b >= 0; from = b, b = r.top[b]) {
    const c = code[b];
    if (c === '(') {
      if (!isCall(r, b)) continue;
      if (r.outCalls.some(o => o.at === b)) return 'output';
      const push = /([\w$]+)\s*\.\s*push\s*$/.exec(code.slice(Math.max(0, b - 60), b));
      return push ? flows(r, push[1], b, false) : undefined;
    }
    if (c === '[') { const j = prevAt(code, b); if (j >= 0 && (/[\w$)\]]/.test(code[j]) && !NOT_CALLEE.test(wordBefore(code, j)))) return undefined; continue; }
    if (!isBlock(r, b)) continue;
    break;
  }
  // at the statement: what is it assigned to? (the text before it in its statement, brackets elided, back to ; or ,)
  let pre = '';
  for (let i = from - 1, stop = b; i > stop; i--) {
    const c = code[i];
    if (c === ')' || c === ']' || c === '}') { const o = match[i]; if (o < 0 || o <= stop) break; pre = `@${pre}`; i = o; continue; }
    if (c === ';' || c === ',') break;
    pre = c + pre;
  }
  const arrow = /(?<![\w$.])([\w$]+)\s*=\s*(?:@|[\w$]+)\s*=>\s*$/.exec(pre);
  if (arrow) return flows(r, arrow[1], at, true);
  const eq = [...pre.matchAll(/(?<![=!<>])=(?![=>])/g)].pop();
  if (!eq) return undefined;
  const left = pre.slice(0, eq.index).trimEnd(), right = pre.slice(eq.index + 1).trim();
  if (right && !/(?:\?|:|\|\||\?\?|&&)$/.test(right)) return undefined;
  if (/\.\s*(?:points|verts|prims|primStart|vertPoint|primClosed|frames)$/.test(left)) return 'output';
  const name = /(?:^|[^\w$.])([\w$]+)$/.exec(left)?.[1];
  return name ? flows(r, name, at, false) : undefined;
}
// does name (or, for an arrow, a call of it) go into the output in the function that declares it (or the module)?
function flows(r, name, at, call, via = false) {
  const { code } = r, w = name.replace(/\$/g, '\\$');
  let scope = [0, code.length];
  for (const [p, b] of functionsAround(r, at)) {
    const body = code.slice(b, r.match[b] + 1), params = code.slice(p, b);
    const declared = new RegExp(`(?<![\\w$.])${w}(?![\\w$])`).test(params)
      || new RegExp(`\\b(?:const|let|var)\\s+(?:${w}(?![\\w$])|[^;]*?,\\s*${w}\\s*(?:=(?![=>])|,|;)|[{[][^=;]*?(?<![\\w$.])${w}(?![\\w$])[^=;]*?[}\\]]\\s*=)`).test(body);
    if (declared) { scope = [p, r.match[b] + 1]; break; }
  }
  const whole = new RegExp(call ? `^${w}\\s*\\(` : `^(?:[^()]*[?:]\\s*)?${w}(?:\\s*\\.\\s*subarray\\s*\\(.*\\))?\\s*(?::.*)?$`, 's');
  for (const o of r.outCalls) if (o.at > scope[0] && o.at < scope[1] && o.args.some(a => whole.test(a))) return 'output';
  const text = code.slice(scope[0], scope[1]);
  // (pushed whole onto a list that goes into the output: a curve's points onto the polygons setPolys takes)
  if (!call && !via) for (const m of text.matchAll(new RegExp(`([\\w$]+)\\s*\\.\\s*push\\s*\\(\\s*${w}\\s*\\)`, 'g'))) if (m[1] !== name && flows(r, m[1], scope[0] + m.index, false, true)) return 'output';
  if (!call && new RegExp(`\\.\\s*(?:points|verts|prims|primStart|vertPoint|primClosed)\\s*=\\s*${w}(?![\\w$])`).test(text)) return 'output';
  for (const m of text.matchAll(/\.\s*frames\s*=\s*\{/g)) { const o = scope[0] + m.index + m[0].length - 1; if (new RegExp(`(?<![\\w$.])${w}(?![\\w$])`).test(code.slice(o, r.match[o] + 1))) return 'output'; }
  return undefined;
}

// every site in root's src/ops and src/solvers
export function scan(root) {
  const files = [];
  const walk = d => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (e.isFile() && /\.m?js$/.test(e.name)) files.push(p); } };
  for (const d of ['src/ops', 'src/solvers']) walk(join(root, d));
  return files.sort().flatMap(f => sitesIn(relative(root, f).split(sep).join('/'), readFileSync(f, 'utf8')));
}

// file -> { kind: [lines] }
export function byFile(sites) {
  const by = new Map();
  for (const s of sites) { const m = by.get(s.file) ?? {}; (m[s.kind] ??= []).push(s.line); by.set(s.file, m); }
  return by;
}
