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
//   - array: new Array(n), Array(n), Array.from({ length: n });
//   - buffer: new ArrayBuffer(n), new SharedArrayBuffer(n), Buffer.alloc(n) and Buffer.allocUnsafe(n);
//   - gpu: three.js's instancedArray(n) and attributeArray(n), new StorageBufferAttribute(...),
//     StorageInstancedBufferAttribute or IndirectStorageBufferAttribute, and WebGPU's device.createBuffer(...);
//   - texture: new DataTexture, Data3DTexture, DataArrayTexture, StorageTexture, Storage3DTexture, StorageArrayTexture and
//     RenderTarget (a GPU texture of the size it is given);
//   - layer: a field and its layers, new Field(...) and field.addLayer(...) (a Float32Array a cell of the dims it is given);
//   - select: an attribute table's copy for a list of indices, table.select(list) (every attribute, a row an index).
//
// The counted calls are found too, as kinds of their own: alloc (ctx.alloc, or alloc on whatever holds the node's account),
// reserve (the same for reserve) and fits (plannedFits). Not counted as raw: a Geometry's attributes as an op adds them to
// its output (table.add: the output's counts, which plannedFits and the cook's checkGeometry hold to its limits, times an
// attribute's size), three.js's BufferAttribute
// and geometries (they wrap arrays already made), uniformArray (a uniform buffer, at most 64 KiB on any device), and the
// copies a plain array makes as it goes (slice, map, spread, push). Comments and the insides of strings and regular
// expressions are skipped (fs-sites.js codeOf), so a word in a message or a comment is never an allocation.
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { codeOf } from './fs-sites.js';

export { codeOf };

const TYPED = '(?:Float32|Float64|Int8|Int16|Int32|Uint8|Uint8Clamped|Uint16|Uint32|BigInt64|BigUint64)Array';
export const RAW = ['typed', 'dynamic', 'from', 'array', 'buffer', 'gpu', 'texture', 'layer', 'select'];
export const COUNTED = ['alloc', 'reserve', 'fits'];
// built-in classes that are not arrays: new on one of them is no allocation this scan counts
const BUILTINS = new Set(['Map', 'Set', 'WeakMap', 'WeakSet', 'WeakRef', 'Error', 'TypeError', 'RangeError', 'SyntaxError', 'Promise', 'URL', 'URLSearchParams', 'Worker', 'DataView', 'Date', 'RegExp', 'Proxy', 'Function', 'Object', 'TextEncoder', 'TextDecoder', 'AbortController', 'FinalizationRegistry', 'Intl']);
const TEXTURES = 'DataTexture|Data3DTexture|DataArrayTexture|StorageTexture|Storage3DTexture|StorageArrayTexture|RenderTarget';
const STORAGE = 'StorageBufferAttribute|StorageInstancedBufferAttribute|IndirectStorageBufferAttribute';

const PATTERNS = [
  ['typed', new RegExp(`(?<![\\w$.])new\\s+${TYPED}\\s*\\(`, 'g')],
  ['from', new RegExp(`(?<![\\w$.])${TYPED}\\s*\\.\\s*(?:from|of)\\s*\\(`, 'g')],
  ['array', /(?<![\w$.])(?:new\s+)?Array\s*\(/g],
  ['array', /(?<![\w$.])Array\s*\.\s*from\s*\(\s*\{\s*length\b/g],
  ['buffer', /(?<![\w$.])new\s+(?:Shared)?ArrayBuffer\s*\(/g],
  ['buffer', /(?<![\w$.])Buffer\s*\.\s*alloc(?:Unsafe|UnsafeSlow)?\s*\(/g],
  ['gpu', /(?<![\w$.])(?:instancedArray|attributeArray)\s*\(/g],
  ['gpu', /\.\s*createBuffer\s*\(/g],
  ['gpu', new RegExp(`(?<![\\w$.])new\\s+(?:[\\w$]+\\.)?(?:${STORAGE})\\s*\\(`, 'g')],
  ['texture', new RegExp(`(?<![\\w$.])new\\s+(?:[\\w$]+\\.)?(?:${TEXTURES})\\s*\\(`, 'g')],
  ['layer', /(?<![\w$.])new\s+Field\s*\(/g],
  ['layer', /\.\s*addLayer\s*\(/g],
  ['select', /\.\s*select\s*\(/g],
  ['alloc', /(?<![\w$.])alloc\s*\(/g],
  ['alloc', /(?:[\w$)\]])\s*\.\s*alloc\s*\(/g],
  ['reserve', /(?<![\w$.])reserve\s*\(/g],
  ['reserve', /(?:[\w$)\]])\s*\.\s*reserve\s*\(/g],
  ['fits', /(?<![\w$])plannedFits\s*\(/g],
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

// [{ file, line, kind }] for one module's source
export function sitesIn(file, src) {
  const out = [], code = codeOf(src), known = namesOf(code), lines = code.split('\n');
  const typedName = new RegExp(`^${TYPED}$`), skip = new RegExp(`^(?:Array|ArrayBuffer|SharedArrayBuffer|${TEXTURES}|${STORAGE})$`);
  lines.forEach((l, k) => {
    // (Buffer.alloc is a buffer, not the node's account; a method named alloc on something else is the account)
    const masked = l.replace(/(?<![\w$.])Buffer\s*\.\s*alloc/g, m => m.replace('alloc', 'ALOC'));
    for (const [kind, re] of PATTERNS) for (const _ of (kind === 'alloc' ? masked : l).matchAll(re)) out.push({ file, line: k + 1, kind });
    // new on something that is not a typed array type by name: a parenthesised expression, a .constructor, an index, or a
    // name neither imported nor declared here (a parameter or a local, which holds a constructor chosen as it runs)
    for (const m of l.matchAll(/(?<![\w$.])new(?:\s*(\()|\s+([\w$]+(?:\s*\.\s*[\w$]+)*\s*(?:\[[^\]]*\])?)\s*\()/g)) {
      const t = m[1] ?? m[2].replace(/\s+/g, '');
      if (t === '(' || /\.constructor$/.test(t) || /\]$/.test(t)) { out.push({ file, line: k + 1, kind: 'dynamic' }); continue; }
      if (t.includes('.') || typedName.test(t) || skip.test(t) || BUILTINS.has(t) || known.has(t)) continue;
      out.push({ file, line: k + 1, kind: 'dynamic' });
    }
  });
  return out;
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
