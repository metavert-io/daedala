// Pattern-welded steel (most people now call it damascus): a stack of two steels welded, folded, drawn out, twisted, hammered square, laid beside others like it,
// and forged to a shape. Nothing is painted on: a point of the finished piece is followed back through all that was done to it, newest first, to the
// place in the first stack where that iron lay, and so to its layer. What grinding uncovers is then simply what lies at that depth, an edge between two
// layers is sharp from any distance, and the figures come out as they do at the forge: stripes at the skin of a twisted bar, stars and nested curves in its middle.
//
// The iron keeps its volume, every small piece of it, at each step:
// - drawn out or forged to a shape, a cross-section stays one and is scaled, and lies where as much iron lies before it as did in the bar;
// - folded, the far half comes over onto the near half, so the faces that meet are the same iron and become one layer: n layers make 2 n - 1. Cut and
//   stacked the same way up, k pieces of n make k n (or k (n - 1) + 1 where the faces that meet are alike);
// - twisted and hammered square again, a section turns as a disc does in its middle, and towards the skin more and more as a square's outline does, its corners pushed into its
//   flats: the iron moves round on closed curves, from circles in the middle to the square at the skin, each round its own once in a whole turn, and by as much as leaves every
//   area as it was. A quarter turn is then exactly a quarter turn. How a hammer really moves the iron of the corners is not known here: these curves are chosen.
// Not in it: the bend of a fold (smiths cut it off), a twisted bar growing shorter, layers that wander or are of unequal thickness (move the point you ask for a little: noise of a
// few layers' thickness), carbon that spreads between layers, grinding and etching (the page's own surface and shading).
//
// Lengths in metres. A bar lies along x from 0 to its length, y up through its layers, z across; y = z = 0 is its middle.
//
// createBar({ layers, width, height, length, first }) -> bar { width, height, length, layers (what a cut across it shows), sizeAt(x) -> [width, height] }, the stack
//   already welded. layers: of equal thickness, the two steels by turns, the lowest of steel `first` (0 or 1; default 0). One layer: a plain bar. Each of these changes the bar and gives it back:
//     draw(width, height)                   hammered to this section; it grows as much longer as it grows thinner
//     fold()                                the half beyond its middle folded over onto the other
//     cut(pieces)                           cut across into equal pieces, stacked the same way up
//     twist(turns, { from, to, ease })      turned this many times between two places along it, right-handed above 0, and square again. from, to: the whole bar if not
//                                           given; ease: over how long the twist sets in at each end (default 0.01)
//     forge([[at, width, height], ...])     to a shape: its section at shares `at` of its length, 0 to 1, straight between; its length follows. Last of all, or before a twist
// weldBars(bars, { first }) -> bar: laid side by side, in order from -z, and welded, as long as the shortest. They must be equally high.
// packSteel(bars) -> { data: Float32Array (write it to a storage buffer), count }: what the two below read. Make it again when a bar was changed.
// steelWhence(packed, index, x, y, z) -> { steel (0 or 1; -1: outside the bar), layer (from 0, the lowest), through (the place in layers: 2.25 is a quarter into the third), bar
//   (which of the bars made by createBar, in the order they are come to), at: [x, y, z] in the first stack }.
// steelShare(through, wide, first) -> the share of steel 1 in a stretch `wide` layers wide round `through`, exactly: so a picture from afar has the right tone and does not flicker.
// weldedSteelWGSL({ group, list }) -> text to put before a shader of your own: a read-only storage buffer at that binding, and
//   fn steel_whence(p: vec3f, index: u32) -> SteelHit { steel: i32, layer: i32, through: f32, first: f32, bar: i32, at: vec3f }
//   fn steel_share(through: f32, wide: f32, first: f32) -> f32
//   In a fragment shader: let h = steel_whence(p, 0u); let tone = steel_share(h.through, fwidth(h.through), h.first);
import { refuse } from './options.js';

export const STEEL_MOST = 65536; // entries in one pack
const STACK = 0, FOLD = 1, CUT = 2, FORGE = 3, TWIST = 4, BARS = 5, MOST_LAYERS = 1e6, EDGE = 1.001;
const above = (what, name, v) => { if (!(v > 0) || !Number.isFinite(v)) throw new Error(`${what}: ${name} must be a number above 0, not ${v}`); return v; };
const whole = (what, name, v, least, most) => { if (!Number.isInteger(v) || v < least || v > most) throw new Error(`${what}: ${name} must be a whole number from ${least} to ${most}, not ${v}`); return v; };
const number = (what, name, v) => { if (!Number.isFinite(v)) throw new Error(`${what}: ${name} must be a number, not ${v}`); return v; };

class Bar {
  constructor(width, height, length, layers, steps) { this.width = width; this.height = height; this.length = length; this.layers = layers; this.steps = steps; this.shape = null; }
  even(what) { if (this.shape) throw new Error(`bar.${what}: this bar has been forged to a shape; do it before forge()`); }
  add(what, ...step) { if (this.steps.length >= 1024) throw new Error(`bar.${what}: at most 1,024 steps to a bar`); this.steps.push(step); return this; }
  sizeAt(x) { if (!this.shape) return [this.width, this.height]; const p = this.shape.find(q => x <= q[1]) ?? this.shape.at(-1), u = Math.max(0, Math.min(1, (x - p[0]) / (p[1] - p[0]))); return [p[2] + (p[3] - p[2]) * u, p[4] + (p[5] - p[4]) * u]; }
  draw(width, height) { this.even('draw'); above('bar.draw', 'width', width); above('bar.draw', 'height', height); const area = this.width * this.height; this.length *= area / (width * height); this.width = width; this.height = height; return this.add('draw', FORGE, 1 / area, [[0, this.length, width, width, height, height, 0, 0]]); }
  fold() { this.even('fold'); const layers = 2 * this.layers - 1; if (layers > MOST_LAYERS) throw new Error(`bar.fold: ${layers} layers are more than ${MOST_LAYERS}`); this.add('fold', FOLD, this.length); this.length /= 2; this.height *= 2; this.layers = layers; return this; }
  cut(pieces) { this.even('cut'); whole('bar.cut', 'pieces', pieces, 1, 1024); const alike = this.layers % 2 === 1, layers = alike ? pieces * (this.layers - 1) + 1 : pieces * this.layers; if (layers > MOST_LAYERS) throw new Error(`bar.cut: ${layers} layers are more than ${MOST_LAYERS}`); this.length /= pieces; this.height *= pieces; this.layers = layers; return this.add('cut', CUT, pieces, this.length); }
  twist(turns, { from = 0, to = this.length, ease = Math.min(0.01, (to - from) / 2), ...rest } = {}) {
    refuse('bar.twist', rest); number('bar.twist', 'turns', turns); number('bar.twist', 'from', from); number('bar.twist', 'to', to); if (!(to > from)) throw new Error(`bar.twist: to (${to}) must be beyond from (${from})`); if (!(ease >= 0 && ease <= (to - from) / 2 + 1e-12)) throw new Error(`bar.twist: ease must be from 0 to half of what is twisted, not ${ease}`);
    return this.add('twist', TWIST, from, to, turns, Math.max(ease, 1e-9)); }
  forge(sections) {
    this.even('forge'); if (!Array.isArray(sections) || sections.length < 2 || sections.length > 4096) throw new Error('bar.forge: give 2 to 4,096 sections [at, width, height]');
    sections.forEach(([at, w, h], i) => { above('bar.forge', 'a width', w); above('bar.forge', 'a height', h); if (i ? !(at > sections[i - 1][0]) : at !== 0) throw new Error('bar.forge: the sections go from 0 to 1, each beyond the last'); }); if (sections.at(-1)[0] !== 1) throw new Error('bar.forge: the sections go from 0 to 1, each beyond the last');
    const part = (a, b) => { const [, w0, h0] = a, [, w1, h1] = b; return w0 * h0 + (w0 * (h1 - h0) + h0 * (w1 - w0)) / 2 + (w1 - w0) * (h1 - h0) / 3; }; let share = 0; for (let i = 1; i < sections.length; i++) share += part(sections[i - 1], sections[i]) * (sections[i][0] - sections[i - 1][0]);
    const area = this.width * this.height; this.length = area * this.length / share; let iron = 0; const list = []; for (let i = 1; i < sections.length; i++) { const a = sections[i - 1], b = sections[i], x0 = a[0] * this.length, x1 = b[0] * this.length; list.push([x0, x1, a[1], b[1], a[2], b[2], iron / area, 0]); iron += part(a, b) * (x1 - x0); }
    this.shape = list; this.width = Math.max(...sections.map(s => s[1])); this.height = Math.max(...sections.map(s => s[2])); return this.add('forge', FORGE, 1 / area, list); }
}

export function createBar({ layers, width, height, length, first = 0, ...rest } = {}) {
  const me = 'createBar'; refuse(me, rest); whole(me, 'layers', layers, 1, 4096); above(me, 'width', width); above(me, 'height', height); above(me, 'length', length); whole(me, 'first', first, 0, 1);
  return new Bar(width, height, length, layers, [[STACK, layers, first, width, height, length]]);
}

export function weldBars(bars) {
  const me = 'weldBars'; if (!Array.isArray(bars) || !bars.length || bars.length > 256 || !bars.every(b => b instanceof Bar)) throw new Error(`${me}: give a list of 1 to 256 bars`); bars.forEach(b => b.even('weldBars'));
  const height = bars[0].height; if (bars.some(b => Math.abs(b.height - height) > 1e-6 * height)) throw new Error(`${me}: the bars must be equally high (${bars.map(b => b.height).join(', ')}): draw() them first`);
  const width = bars.reduce((s, b) => s + b.width, 0); let z = -1; const parts = bars.map(b => { const a = z; z += 2 * b.width / width; return [a, z, new Bar(b.width, b.height, b.length, b.layers, b.steps.slice())]; });
  return new Bar(width, height, Math.min(...bars.map(b => b.length)), Math.max(...bars.map(b => b.layers)), [[BARS, parts]]);
}

export function packSteel(bars) {
  const me = 'packSteel'; if (!Array.isArray(bars) || !bars.length || !bars.every(b => b instanceof Bar)) throw new Error(`${me}: give a list of bars`); const out = bars.map(() => null), put = row => { if (out.length >= STEEL_MOST) throw new Error(`${me}: more than ${STEEL_MOST} entries`); out.push(row); }; let stacks = 0;
  const lay = bar => { const inner = bar.steps[0][0] === BARS ? bar.steps[0][1].map(([a, b, child]) => [a, b, ...lay(child).slice(0, 2)]) : null, from = out.length; let shape = [0, 0]; // (bars welded into this one first, so that each bar's own steps lie together)
    for (const [kind, ...v] of bar.steps) { if (kind === FORGE) { if (v[1] === bar.shape) shape = [out.length, v[1].length]; v[1].forEach(put); put([FORGE, v[1].length, v[0]]); } else if (kind === BARS) { inner.forEach(put); put([BARS, inner.length]); } else if (kind === STACK) put([STACK, v[0], v[1], stacks++, v[2], v[3], v[4]]); else put([kind, ...v]); } return [from, out.length - from, ...shape]; };
  bars.forEach((bar, i) => { const [from, count, ...shape] = lay(bar); out[i] = [from, count, bar.length, bar.width, bar.height, ...shape]; }); const T = curves(), data = new Float32Array(out.length * 8 + T.length); bars.forEach((_, i) => { out[i][7] = out.length; }); out.forEach((row, i) => data.set(row, i * 8)); data.set(T, out.length * 8); return { data, count: bars.length };
}

// The curves the iron moves on as a bar is twisted and squared. `level`: which one a point (m >= n >= 0) is on: about its distance from the middle at the middle, max(m, n) at the skin
const level = (m, n) => { const q = Math.sqrt(m * m + n * n), c = Math.max(0, q * q - q * (m + n) + m * n), f = (1 - m * m) * (1 - n * n), h = (m - n) / 2; return (m + n) / 2 + Math.sqrt(h * h + c * f * f); };
// For an eighth of each curve, from the middle of a side (0) to the corner (1), GRID x GRID: how far round a point is, by its slope n / m, in shares of the area between it and the next
// curve; and back, where the point is that lies so far round, as m and n over the level.
const GRID = 65; let table = null;
function curves() {
  if (table) return table; const N = GRID, FINE = 8, T = new Float32Array(Math.ceil(N * N * 3 / 8) * 8), on = (s, t) => { let a = s / 2, b = 1; for (let i = 0; i < 50; i++) { const m = (a + b) / 2; if (level(m, m * t) < s) a = m; else b = m; } return (a + b) / 2; };
  for (let i = 0; i < N; i++) { const s = Math.max(i / (N - 1), 1e-3), M = (N - 1) * FINE, far = new Float64Array(M + 1), at = new Float64Array(M + 1); let was = 0;
    for (let k = 0; k <= M; k++) { const t = k / M, m = on(s, t), e = 1e-4 * s, up = (level(m, m * t) - level(m - e, (m - e) * t)) / e, now = m / up; at[k] = m; if (k) far[k] = far[k - 1] + (was + now) / 2; was = now; } // (the area of a bit of the ring: m dm dt)
    for (let k = 0; k < N; k++) { T[(i * N + k) * 3] = far[k * FINE] / far[M]; const want = k / (N - 1) * far[M]; let a = 0, b = M; while (b - a > 1) { const c = (a + b) >> 1; if (far[c] <= want) a = c; else b = c; } const u = (want - far[a]) / (far[b] - far[a]), m = at[a] + (at[b] - at[a]) * u; T[(i * N + k) * 3 + 1] = m / s; T[(i * N + k) * 3 + 2] = m * (a + u) / M / s; } }
  return table = T;
}
const read = (D, from, s, t, c) => { const i = Math.min(GRID - 2, Math.floor(s * (GRID - 1))), k = Math.min(GRID - 2, Math.floor(t * (GRID - 1))), u = s * (GRID - 1) - i, v = t * (GRID - 1) - k, q = from + (i * GRID + k) * 3 + c, d = q + GRID * 3; return (D[q] * (1 - v) + D[q + 3] * v) * (1 - u) + (D[d] * (1 - v) + D[d + 3] * v) * u; };
// a section turned by `turn` of a whole turn and hammered square again: back to where the iron was. (a across, b up; `from`: where the curves begin in D)
function squareBack(D, from, a, b, turn) {
  const A = Math.abs(a), B = Math.abs(b), m = Math.max(A, B), n = Math.min(A, B); if (m < 1e-9 || turn === Math.floor(turn)) return [a, b]; const s = Math.min(1, level(m, n)), t = read(D, from, s, n / m, 0); let q = A >= B ? (a > 0 ? (b >= 0 ? t : 8 - t) : b >= 0 ? 4 - t : 4 + t) : b > 0 ? (a >= 0 ? 2 - t : 2 + t) : a >= 0 ? 6 + t : 6 - t; // (how far round, in eighths, from the middle of the +z side)
  q += 8 * turn; q -= 8 * Math.floor(q / 8); const side = Math.floor((q + 1) / 2), off = q - 2 * side, M = s * read(D, from, s, Math.min(1, Math.abs(off)), 1), O = s * read(D, from, s, Math.min(1, Math.abs(off)), 2) * (off < 0 ? -1 : 1); return [[M, O], [-O, M], [-M, -O], [O, -M]][side % 4];
}
const turned = (x, from, to, turns, ease) => { const u = Math.max(0, Math.min(to - from, x - from)), L = to - from, k = 1 / (L - ease); return turns * k * (u < ease ? u * u / (2 * ease) : u > L - ease ? L - ease - (L - u) * (L - u) / (2 * ease) : u - ease / 2); };

export function steelWhence({ data: D, count }, index, x, y, z) {
  if (!(Number.isInteger(index) && index >= 0 && index < count)) throw new Error(`steelWhence: index must be a whole number under ${count}, not ${index}`); const none = { steel: -1, layer: -1, through: 0, first: 0, bar: -1, at: [0, 0, 0] }; let from = D[index * 8], i = from + D[index * 8 + 1] - 1; if (x < -1e-6 || x > D[index * 8 + 2] * (1 + 1e-6)) return none;
  let a = null, b = 0; let [w0, h0, p0, m0] = D.subarray(index * 8 + 3, index * 8 + 7); if (m0) { p0 *= 8; for (let j = 0; j < m0 - 1 && x > D[p0 + 1]; j++) p0 += 8; const u = Math.max(0, Math.min(1, (x - D[p0]) / (D[p0 + 1] - D[p0]))); w0 = D[p0 + 2] + (D[p0 + 3] - D[p0 + 2]) * u; h0 = D[p0 + 4] + (D[p0 + 5] - D[p0 + 4]) * u; } a = 2 * z / w0; b = 2 * y / h0; if (Math.abs(a) > EDGE || Math.abs(b) > EDGE) return none; a = Math.max(-1, Math.min(1, a)); b = Math.max(-1, Math.min(1, b)); // (from here on in shares of the half section)
  for (let guard = 0; guard < STEEL_MOST && i >= from; guard++) { const e = i * 8, kind = D[e];
    if (kind === STACK) { const n = D[e + 1], q = Math.max(0, Math.min(n, (b + 1) / 2 * n)), layer = Math.min(n - 1, Math.floor(q)); return { steel: (layer + D[e + 2]) % 2, layer, through: q, first: D[e + 2], bar: D[e + 3], at: [x, b * D[e + 5] / 2, a * D[e + 4] / 2] }; }
    if (kind === FOLD) { if (b > 0) { x = D[e + 1] - x; b = 1 - 2 * b; } else b = 2 * b + 1; i--; }
    else if (kind === CUT) { const k = D[e + 1], q = (b + 1) / 2 * k, j = Math.min(k - 1, Math.floor(q)); b = 2 * (q - j) - 1; x += j * D[e + 2]; i--; }
    else if (kind === TWIST) { [a, b] = squareBack(D, D[index * 8 + 7] * 8, a, b, turned(x, D[e + 1], D[e + 2], D[e + 3], D[e + 4])); i--; }
    else if (kind === FORGE) { const m = D[e + 1]; let p = (i - m) * 8; for (let j = 0; j < m - 1 && x > D[p + 1]; j++) p += 8; const L = D[p + 1] - D[p], u = (x - D[p]) / L, w = D[p + 2], dw = D[p + 3] - w, h = D[p + 4], dh = D[p + 5] - h; x = D[p + 6] + D[e + 2] * L * u * (w * h + u * ((w * dh + h * dw) / 2 + u * dw * dh / 3)); i -= m + 1; }
    else { const m = D[e + 1]; let p = (i - m) * 8; for (let j = 0; j < m - 1 && a > D[p + 1]; j++) p += 8; a = Math.max(-1, Math.min(1, 2 * (a - D[p]) / (D[p + 1] - D[p]) - 1)); from = D[p + 2]; i = from + D[p + 3] - 1; }
  } return none;
}

export function steelShare(through, wide, first = 0) { const bright = q => { const h = q / 2; return Math.floor(h) + Math.max(0, 2 * (h - Math.floor(h)) - 1); }, w = Math.max(wide, 1e-4), q = through + (first ? 1 : 0); return Math.max(0, Math.min(1, (bright(q + w / 2) - bright(q - w / 2)) / w)); }

export const weldedSteelWGSL = ({ group = 0, list = 0, ...rest } = {}) => { refuse('weldedSteelWGSL', rest); whole('weldedSteelWGSL', 'group', group, 0, 3); whole('weldedSteelWGSL', 'list', list, 0, 999); return `
struct SteelHit { steel: i32, layer: i32, through: f32, first: f32, bar: i32, at: vec3f }
@group(${group}) @binding(${list}) var<storage, read> steel_list: array<array<f32, 8>>;
fn steel_turned(x: f32, lo: f32, hi: f32, turns: f32, ease: f32) -> f32 {
  let L = hi - lo; let u = clamp(x - lo, 0., L); var v = u - ease * .5; if (u < ease) { v = u * u / (2. * ease); } else if (u > L - ease) { v = L - ease - (L - u) * (L - u) / (2. * ease); } return turns * v / (L - ease); }
fn steel_level(m: f32, n: f32) -> f32 { let q = sqrt(m * m + n * n); let c = max(0., q * q - q * (m + n) + m * n); let f = (1. - m * m) * (1. - n * n); let h = (m - n) * .5; return (m + n) * .5 + sqrt(h * h + c * f * f); }
fn steel_entry(base: i32, i: i32, k: i32) -> vec3f { let q = (i * ${GRID} + k) * 3; return vec3f(steel_list[base + q / 8][q % 8], steel_list[base + (q + 1) / 8][(q + 1) % 8], steel_list[base + (q + 2) / 8][(q + 2) % 8]); }
fn steel_curve(base: i32, s: f32, t: f32) -> vec3f { let q = vec2f(s, t) * ${GRID - 1}.; let c = min(vec2i(q), vec2i(${GRID - 2})); let f = q - vec2f(c); return mix(mix(steel_entry(base, c.x, c.y), steel_entry(base, c.x, c.y + 1), f.y), mix(steel_entry(base, c.x + 1, c.y), steel_entry(base, c.x + 1, c.y + 1), f.y), f.x); }
fn steel_back(base: i32, p: vec2f, turn: f32) -> vec2f {
  let a = abs(p); let m = max(a.x, a.y); let n = min(a.x, a.y); if (m < 1e-9 || fract(turn) == 0.) { return p; } let s = min(1., steel_level(m, n)); let t = steel_curve(base, s, n / m).x; var q = 0.;
  if (a.x >= a.y) { q = select(select(4. + t, 4. - t, p.y >= 0.), select(8. - t, t, p.y >= 0.), p.x > 0.); } else { q = select(select(6. - t, 6. + t, p.x >= 0.), select(2. + t, 2. - t, p.x >= 0.), p.y > 0.); }
  q += 8. * fract(turn); q -= 8. * floor(q / 8.); let side = floor((q + 1.) * .5); let off = q - 2. * side; let e = s * steel_curve(base, s, min(1., abs(off))).yz; let o = select(e.y, -e.y, off < 0.);
  switch (i32(side) % 4) { case 0: { return vec2f(e.x, o); } case 1: { return vec2f(-o, e.x); } case 2: { return vec2f(-e.x, -o); } default: { return vec2f(o, -e.x); } } }
fn steel_piece(first: i32, m: i32, v: f32, k: u32) -> i32 { var p = first; for (var j = 0; j < m - 1 && v > steel_list[p][k]; j++) { p++; } return p; }
fn steel_whence(p: vec3f, index: u32) -> SteelHit {
  let none = SteelHit(-1, -1, 0., 0., -1, vec3f(0.)); let head = steel_list[index]; var lo = i32(head[0]); var i = lo + i32(head[1]) - 1; var x = p.x; if (x < -1e-6 || x > head[2] * 1.000001) { return none; }
  var size = vec2f(head[3], head[4]); if (head[6] > 0.) { let e = steel_list[steel_piece(i32(head[5]), i32(head[6]), x, 1u)]; let u = clamp((x - e[0]) / (e[1] - e[0]), 0., 1.); size = vec2f(mix(e[2], e[3], u), mix(e[4], e[5], u)); }
  var q = 2. * p.zy / size; if (max(abs(q.x), abs(q.y)) > ${EDGE}) { return none; } q = clamp(q, vec2f(-1.), vec2f(1.));
  for (var guard = 0; guard < ${STEEL_MOST} && i >= lo; guard++) { let e = steel_list[i]; let kind = i32(e[0]);
    if (kind == ${STACK}) { let through = clamp((q.y + 1.) * .5 * e[1], 0., e[1]); let layer = min(i32(e[1]) - 1, i32(floor(through))); return SteelHit((layer + i32(e[2])) % 2, layer, through, e[2], i32(e[3]), vec3f(x, q.y * e[5] * .5, q.x * e[4] * .5)); }
    if (kind == ${FOLD}) { if (q.y > 0.) { x = e[1] - x; q.y = 1. - 2. * q.y; } else { q.y = 2. * q.y + 1.; } i--; }
    else if (kind == ${CUT}) { let v = (q.y + 1.) * .5 * e[1]; let j = min(e[1] - 1., floor(v)); q.y = 2. * (v - j) - 1.; x += j * e[2]; i--; }
    else if (kind == ${TWIST}) { q = steel_back(i32(head[7]), q, steel_turned(x, e[1], e[2], e[3], e[4])); i--; }
    else if (kind == ${FORGE}) { let m = i32(e[1]); let f = steel_list[steel_piece(i - m, m, x, 1u)]; let L = f[1] - f[0]; let u = (x - f[0]) / L; let w = f[2]; let dw = f[3] - w; let h = f[4]; let dh = f[5] - h; x = f[6] + e[2] * L * u * (w * h + u * ((w * dh + h * dw) * .5 + u * dw * dh / 3.)); i -= m + 1; }
    else { let m = i32(e[1]); let f = steel_list[steel_piece(i - m, m, q.x, 1u)]; q.x = clamp(2. * (q.x - f[0]) / (f[1] - f[0]) - 1., -1., 1.); lo = i32(f[2]); i = lo + i32(f[3]) - 1; }
  } return none; }
fn steel_bright(q: f32) -> f32 { let h = q * .5; return floor(h) + max(0., fract(h) * 2. - 1.); }
fn steel_share(through: f32, wide: f32, first: f32) -> f32 { let w = max(wide, 1e-4); let q = through + first; return clamp((steel_bright(q + w * .5) - steel_bright(q - w * .5)) / w, 0., 1.); }
`; };
