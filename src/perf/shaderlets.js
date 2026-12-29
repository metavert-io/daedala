// A page's big shaders on every browser (plain JavaScript, browser-safe: import from 'daedala/perf/shaderlets'): what a shader sets once is written as
// a value, not as a variable.
//
// three.js writes every step of a node graph as a variable of the whole shader (var<private>). WebGPU promises room for 8,192 bytes of those and no more.
// Chrome lets a shader have more; Safari refuses it ("The combined byte size of all variables in the private address space exceeds 8192 bytes"), and the
// thing that wears it is simply not there. daedala/nodes/glass with a coat, canes and chips in it came to 25,000 bytes. Nearly all of them are set once and read a few lines on:
// those need no room of their own, and are as well a `let`, where they are set. With that the same glass takes 5,800 bytes, and its shader compiles in three quarters of the time.
//
// shaderLets(renderer) once, after renderer.init() and before anything is drawn: every shader that renderer makes from then on goes through onceAsLet. -> the renderer
// onceAsLet(wgsl) -> the shader with those written as values. It takes what three.js writes (one statement to a line, the variables named nodeVar and a number, `fn main` last), and does the same as before: a
//   variable is left as it is if it is set more than once or in parts, read before it is set or outside of the block that sets it, pointed at, read by another function, or an array.
// privateBytes(wgsl) -> how many bytes of such variables a shader asks for, laid out one after another as WGSL lays out a struct: for a test that a page's shaders stay under PRIVATE_BYTES.
const NAME = /\bnodeVar\d+\b/g, DECLARED = /^\s*var<private>\s+(nodeVar\d+)\s*:\s*(.+);\s*$/, SET = /^(\s*)(nodeVar\d+) = (.*);\s*$/, PART = /^\s*(?:\.\w+|\[[^\]]*\])*\s*(?:[-+*/%&|^]|<<|>>)?=(?!=)/;

export const PRIVATE_BYTES = 8192;

export function onceAsLet(wgsl) {
  const lines = wgsl.split('\n'), main = lines.findIndex(l => /^\s*fn main\s*\(/.test(l)); if (main < 0) return wgsl;
  const vars = new Map(); for (let i = 0; i < main; i++) { const m = DECLARED.exec(lines[i]); if (m) vars.set(m[1], { at: i, type: m[2], set: -1, block: null, seen: false, stays: m[2].startsWith('array') }); }
  if (!vars.size) return wgsl;
  // a function that reads one of them, and has no variable of its own by that name
  let own = new Set(); for (let i = 0; i < main; i++) { const l = lines[i]; if (DECLARED.test(l)) continue; if (/^\s*fn /.test(l)) own = new Set(); for (const m of l.matchAll(/\b(?:var|let|const) (nodeVar\d+)\b/g)) own.add(m[1]); for (const [n] of l.matchAll(NAME)) if (!own.has(n) && vars.has(n)) vars.get(n).stays = true; }
  // main, line by line: the block that each stands in, where a variable is set, and where it is read
  let block = { up: null, deep: 0 }; const within = (b, a) => { while (b && b.deep > a.deep) b = b.up; return b === a; };
  for (let i = main; i < lines.length; i++) {
    const l = lines[i], t = l.trim(); if (t.startsWith('}')) block = block.up ?? block;
    const m = SET.exec(l), set = m && vars.get(m[2]); if (set) { if (set.seen || set.set >= 0) set.stays = true; else { set.set = i; set.block = block; } }
    const read = set ? m[3] : l; for (const k of read.matchAll(NAME)) { const v = vars.get(k[0]); if (!v) continue; v.seen = true;
      if (v.set < 0 || v.set === i || !within(block, v.block) || read[k.index - 1] === '&' || (!set && !read.slice(0, k.index).trim() && PART.test(read.slice(k.index + k[0].length)))) v.stays = true; }
    if (t.endsWith('{')) block = { up: block, deep: block.deep + 1 };
  }
  const gone = new Set(); for (const v of vars.values()) if (!v.stays && v.set >= 0) { gone.add(v.at); lines[v.set] = lines[v.set].replace(SET, (_, s, n, is) => `${s}let ${n} : ${v.type} = ${is};`); }   // (with its type: 1 is as well a float to a variable of that type)
  return gone.size ? lines.filter((_, i) => !gone.has(i)).join('\n') : wgsl;
}

const SIZES = { f32: [4, 4], i32: [4, 4], u32: [4, 4], bool: [4, 4], vec2: [8, 8], vec3: [12, 16], vec4: [16, 16] };
const room = type => { const t = type.trim(), a = /^array<\s*(.+?)\s*,\s*(\d+)\s*>$/.exec(t); if (a) { const [size, align] = room(a[1]); return [Math.ceil(size / align) * align * +a[2], align]; }
  const m = /^mat([234])x([234])/.exec(t); if (m) { const align = m[2] === '2' ? 8 : 16; return [+m[1] * align, align]; } return SIZES[t.replace(/<.*/, '')] ?? [0, 1]; };   // (a struct, as what a shader returns, is not counted: 0)
export function privateBytes(wgsl) {
  let n = 0; for (const m of wgsl.matchAll(/^\s*var<private>\s+\w+\s*:\s*([^;=]+?)\s*[;=]/gm)) { const [size, align] = room(m[1]); n = Math.ceil(n / align) * align + size; } return n;
}

export function shaderLets(renderer) {
  const { backend } = renderer; if (typeof backend?.createProgram !== 'function') throw new Error('shaderLets: this renderer has no WebGPU backend yet (await renderer.init() first), or a three.js that makes its shaders in another way');
  const make = backend.createProgram; backend.createProgram = function (program) { const { code } = program; program.code = onceAsLet(code); try { return make.call(this, program); } finally { program.code = code; } };
  return renderer;
}
