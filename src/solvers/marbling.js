// Marbling (ebru, suminagashi, marbled paper): colour floating on a bath, thrown on, pushed about by its neighbours, drawn with a needle or a comb, and lifted
// off with paper. For a page's own WebGPU shader.
//
// Two parts, and neither smears a picture:
// - The film. Each drop carries a surfactant (ox gall), and the film of it runs from where it is crowded to where it is not, in a closed tray, so a strong
//   colour thrown late squeezes the earlier ones into veins. g is how much lies on a spot, 1 where the film just closes: thinner than that it does not press,
//   denser it presses by g - rest (a linear law: chosen). u = -k grad(pressure), dg/dt + div(g u) = 0, nothing leaves through the walls. A tap of the brush
//   begins a chapter with its own map of where the film went from then until the next, and the maps stand in the layers of one texture.
// - The list. What was done to the bath, in order. A point is followed back through it, newest first, through the maps too, until it lands inside a drop: an
//   edge is as sharp after a thousand strokes as when it fell. A needle moves the film as Oseen flow has it: a long stroke by far exp(-|off| / near), a short
//   one by equation 14 of A. Jaffer, "Oseen Flow in Paint Marbling" (arXiv 1702.02106). A comb is a row of long strokes, less what runs back between its teeth.
// Lengths in metres, the tray's middle at (0, 0), times in seconds.
//
// createMarbleList({ tray: { w, h }, most }) -> list { data (Float32Array, eight numbers an entry: write it to a storage buffer), count, clear(), and one
//   call for each thing that is done; each says false when the list is full }:
//     tap(tap, layer, landing)              a tap of the brush: its drops as they land, then the film's map `layer` (see below)
//     drop(x, y, r, colour, seed)           a drop that makes room for itself at once, without a film: what was at sqrt(d^2 - r^2) is now at d (Lu et al.,
//                                           "Mathematical Marbling", IEEE CG&A 2012). For a page that needs no film.
//     line(x, y, dx, dy, long, far, near)   a long straight stroke from (x, y) along the unit direction, `long` of it done; both ends are eased (chosen)
//     stroke(x0, y0, x1, y1, near)          a short piece of any curve, 5 mm or less
//     comb(x, y, dx, dy, long, far, gap)    its teeth `gap` apart, one of them on (x, y), drawn along the unit direction
//     lift(w, h)                            what lies within w and h of the middle is gone with the paper
// marbleWhence(list, x, y, { from, to, map }) -> { colour, at: [x, y], seed }: the walk back in plain numbers; map(layer, x, y) -> [dx, dy] stands in for the
//   film's maps. colour -1: bare bath, and `at` is where on it; -2: taken by the paper; else `at` is the place in the drop, 1 at its rim.
// marblingWGSL({ group, list, maps, sampler, tray }) -> text to put before a shader of your own. It declares a read-only storage buffer (the list), a
//   texture_2d_array<f32> (film.maps) and a filtering sampler (clamped) at those bindings, and gives marble_whence(p: vec2f, count: i32, from: i32) ->
//   MarbleHit { colour: i32, at: vec2f, seed: f32 }. It stops before entry `from`: to go on from a kept picture of the first entries, sample it at `at`.
// await createMarbleFilm(device, { tray, nx, ny, layers, k, rest, calm, land, least }) -> film { maps (rgba16float, nx x ny x layers), sync(ops, t),
//   landing(drop), count, live, crowding(), clear(), destroy() }. ops: the sitting in order of time, of which it reads the taps { kind: MARBLE.tap, at,
//   drops: [{ x, y, r, colour, seed, land? }], lift?: [w, h] } and the needle's { kind: MARBLE.stroke, at, x, y, x1, y1, near }; others it passes over
//   (a line or a comb does not carry the crowding). sync brings the film to time t: on from where it stands, or taken up again from an earlier chapter. It
//   knows a tap by its being the same object. r is the radius a drop would open to alone; it lands at landing(drop). live: still moving. `calm` seconds
//   after the last tap the film is taken as at rest (chosen: a tray this size is even only after a minute, and left that long a drop 16 cm across ends within 2% of
//   its share of the surfactant, where after 5 s it has 93% of it). crowding() reads g back (nx x ny). Known limit: at the film's own edge on a bare bath the
//   map is off by a cell or two, so a small drop thrown alone is drawn too small (2 cm across: 71% of its room on 512 cells, 98% on 1024); in a covered
//   bath there is no such edge.
// class PlainFilm: the same film in plain JavaScript, with its flow kept so a point can be followed back(x, y). For checks and small grids.
import { refuse } from './options.js';

export const MARBLE = { drop: 0, line: 1, stroke: 2, press: 3, laid: 4, tap: 5, comb: 6, lift: 7 };
const TRAY = { w: 0.50, h: 0.35 };
const above = (what, name, v) => { if (!(v > 0) || !Number.isFinite(v)) throw new Error(`${what}: ${name} must be a number above 0, not ${v}`); return v; };
const whole = (what, name, v, least, most) => { if (!Number.isInteger(v) || v < least || v > most) throw new Error(`${what}: ${name} must be a whole number from ${least} to ${most}, not ${v}`); return v; };
const trayOf = (what, tray) => { refuse(`${what}: tray`, tray, ['w', 'h']); above(what, 'tray.w', tray.w); above(what, 'tray.h', tray.h); return tray; };

export function createMarbleList({ tray = TRAY, most = 4096, ...rest } = {}) {
  refuse('createMarbleList', rest); trayOf('createMarbleList', tray); whole('createMarbleList', 'most', most, 1, 65536);
  const data = new Float32Array(most * 8), put = (...v) => { if (list.count >= most) return false; data.set(v, list.count * 8); list.count++; return true; };
  const list = {
    data, tray, most, count: 0, clear() { list.count = 0; },
    drop: (x, y, r, colour, seed = 0) => r > 1e-5 && put(x, y, r * r, MARBLE.drop, colour, seed, 0, 0),
    tap(tap, layer, landing) { let ok = true; for (const d of tap.drops) { const r = landing(d); ok = put(d.x, d.y, r * r, MARBLE.laid, d.colour, d.seed ?? 0, 0, 0) && ok; } if (tap.lift) ok = list.lift(...tap.lift) && ok; return put(layer, 0, 0, MARBLE.press, 0, 0, 0, 0) && ok; },
    line: (x, y, dx, dy, long, far, near) => put(x, y, far, MARBLE.line, dx, dy, long, near),
    stroke: (x0, y0, x1, y1, near) => (x0 !== x1 || y0 !== y1) && put(x0, y0, near, MARBLE.stroke, x1, y1, 0, 0),
    comb: (x, y, dx, dy, long, far, gap) => put(x, y, far, MARBLE.comb, dx, dy, long, gap),
    lift: (w, h) => put(w, h, 0, MARBLE.lift, 0, 0, 0, 0),
  };
  return list;
}

const smooth = x => { x = Math.max(0, Math.min(1, x)); return x * x * (3 - 2 * x); };
// a stroke starts over 1.7 times what it carries and stops over 12 mm (both chosen)
const along = (t, long, far) => smooth(t / (1.7 * far)) * smooth((long - t) / 0.012 + 0.5);
function lineBack(px, py, ax, ay, far, dx, dy, long, near) { const x = px - ax, y = py - ay, k = far * along(x * dx + y * dy, long, far) * Math.exp(-Math.abs(x * dy - y * dx) / near); return [px - dx * k, py - dy * k]; }
// exp(-|off| / L) summed over all the teeth, in closed form, scaled to 1 at a tooth and less its mean: in a closed tray what goes one way comes back between.
// L is .3 of the gap (chosen); it eases off over the last 3 cm before the short walls
function combBack(px, py, ax, ay, far, dx, dy, long, gap, wide) {
  const x = px - ax, y = py - ay, o = Math.abs(((x * dy - y * dx) / gap % 1 + 1.5) % 1 - 0.5) * gap, L = 0.3 * gap, h = gap / 2 / L;
  const k = far * along(x * dx + y * dy, long, far) * smooth((wide / 2 - Math.abs(px)) / 0.03) * (Math.cosh((gap / 2 - o) / L) - Math.sinh(h) / h) / Math.cosh(h); return [px - dx * k, py - dy * k];
}
// (taken at the middle of its own step: in one plain step, colour wound round and round gained 4% in area)
function strokeBack(px, py, x0, y0, L, x1, y1) {
  let nx = x1 - x0, ny = y1 - y0; const long = Math.hypot(nx, ny); nx /= long; ny /= long;
  const part = (ux, uy, qx, qy) => { const x = (ux - qx) * nx + (uy - qy) * ny, y = -(ux - qx) * ny + (uy - qy) * nx, r = Math.max(1e-7, Math.hypot(x, y)), e = Math.exp(-r / L); return [(1 - y * y / (r * L)) * e, x * y / (r * L) * e]; };
  const step = (ux, uy) => { const a = part(ux, uy, x0, y0), b = part(ux, uy, x1, y1), fx = long / 2 * (a[0] + b[0]), fy = long / 2 * (a[1] + b[1]); return [fx * nx - fy * ny, fx * ny + fy * nx]; };
  const h = step(px, py), f = step(px - h[0] / 2, py - h[1] / 2); return [px - f[0], py - f[1]];
}

export function marbleWhence(list, px, py, { from = 0, to = list.count, map = () => [0, 0], ...rest } = {}) {
  refuse('marbleWhence', rest); const D = list.data;
  for (let i = to - 1; i >= from; i--) {
    const q = i * 8, ax = D[q], ay = D[q + 1], az = D[q + 2], kind = D[q + 3], bx = D[q + 4], by = D[q + 5], bz = D[q + 6], bw = D[q + 7], x = px - ax, y = py - ay, d = x * x + y * y;
    if (kind === MARBLE.drop || kind === MARBLE.laid) { if (d < az) { const r = Math.sqrt(az); return { colour: bx, at: [x / r, y / r], seed: by }; } if (kind === MARBLE.drop) { const k = Math.sqrt(1 - az / d); px = ax + x * k; py = ay + y * k; } }
    else if (kind === MARBLE.line) [px, py] = lineBack(px, py, ax, ay, az, bx, by, bz, bw);
    else if (kind === MARBLE.comb) [px, py] = combBack(px, py, ax, ay, az, bx, by, bz, bw, list.tray.w);
    else if (kind === MARBLE.stroke) [px, py] = strokeBack(px, py, ax, ay, az, bx, by);
    else if (kind === MARBLE.press) { const [dx, dy] = map(ax, px, py); px += dx; py += dy; }
    else if (Math.abs(px) < ax && Math.abs(py) < ay) return { colour: -2, at: [px, py], seed: 0 };
  }
  return { colour: -1, at: [px, py], seed: 0 };
}

// (a short stroke, for both shaders)
const STROKE = p => /* wgsl */`fn ${p}part(p: vec2f, q: vec2f, n: vec2f, L: f32) -> vec2f { let d = p - q; let x = dot(d, n); let y = d.y * n.x - d.x * n.y; let r = max(1e-7, length(d)); return vec2f(1. - y * y / (r * L), x * y / (r * L)) * exp(-r / L); }
fn ${p}step(p: vec2f, a: vec2f, b: vec2f, n: vec2f, L: f32, long: f32) -> vec2f { let f = .5 * long * (${p}part(p, a, n, L) + ${p}part(p, b, n, L)); return vec2f(f.x * n.x - f.y * n.y, f.x * n.y + f.y * n.x); }
fn ${p}stroke(p: vec2f, a: vec2f, b: vec2f, L: f32) -> vec2f { let s = b - a; let long = length(s); let n = s / long; let h = ${p}step(p, a, b, n, L, long); return p - ${p}step(p - .5 * h, a, b, n, L, long); }`;

export function marblingWGSL({ group = 0, list = 0, maps = 1, sampler = 2, tray = TRAY, ...rest } = {}) {
  refuse('marblingWGSL', rest); trayOf('marblingWGSL', tray); for (const [k, v] of Object.entries({ group, list, maps, sampler })) whole('marblingWGSL', k, v, 0, 1000);
  return /* wgsl */`
struct MarbleOp { a: vec4f, b: vec4f };
struct MarbleHit { colour: i32, at: vec2f, seed: f32 };
@group(${group}) @binding(${list}) var<storage, read> marble_ops: array<MarbleOp>;
@group(${group}) @binding(${maps}) var marble_maps: texture_2d_array<f32>;
@group(${group}) @binding(${sampler}) var marble_sampler: sampler;
const MARBLE_TRAY = vec2f(${Number(tray.w)}, ${Number(tray.h)});
${STROKE('marble_')}
fn marble_along(t: f32, long: f32, far: f32) -> f32 { return smoothstep(0., 1., t / (1.7 * far)) * smoothstep(0., 1., (long - t) / .012 + .5); }
fn marble_whence(at: vec2f, count: i32, start: i32) -> MarbleHit { var p = at;
  for (var i = count - 1; i >= start; i--) { let o = marble_ops[i]; let v = p - o.a.xy; let kind = i32(o.a.w);
    switch kind {
      case ${MARBLE.drop}, ${MARBLE.laid}: { let d = dot(v, v); if (d < o.a.z) { return MarbleHit(i32(o.b.x), v / sqrt(o.a.z), o.b.y); } if (kind == ${MARBLE.drop}) { p = o.a.xy + v * sqrt(1. - o.a.z / d); } }
      case ${MARBLE.line}: { let off = abs(v.x * o.b.y - v.y * o.b.x); if (off < o.b.w * 12.) { p -= o.b.xy * o.a.z * marble_along(dot(v, o.b.xy), o.b.z, o.a.z) * exp(-off / o.b.w); } }
      case ${MARBLE.stroke}: { let m = p - .5 * (o.a.xy + o.b.xy); let reach = 12. * o.a.z + distance(o.a.xy, o.b.xy); if (dot(m, m) < reach * reach) { p = marble_stroke(p, o.a.xy, o.b.xy, o.a.z); } }
      case ${MARBLE.press}: { p += textureSampleLevel(marble_maps, marble_sampler, p / MARBLE_TRAY + .5, i32(o.a.x), 0.).xy; }
      case ${MARBLE.comb}: { let gap = o.b.w; let L = .3 * gap; let h = .5 * gap / L; let off = abs(fract((v.x * o.b.y - v.y * o.b.x) / gap + .5) - .5) * gap;
        p -= o.b.xy * o.a.z * marble_along(dot(v, o.b.xy), o.b.z, o.a.z) * smoothstep(0., 1., (.5 * MARBLE_TRAY.x - abs(p.x)) / .03) * (cosh((.5 * gap - off) / L) - sinh(h) / h) / cosh(h); }
      case ${MARBLE.lift}: { if (all(abs(p) < o.a.xy)) { return MarbleHit(-2, p, 0.); } }
      default: {} } }
  return MarbleHit(-1, p, 0.); }
`;
}

const FILM = /* wgsl */`struct U { n: vec2u, count: u32, first: u32, size: vec2f, k: f32, rest: f32, mu: f32, nu: f32, mt: f32, dt: f32 };
struct Op { a: vec4f, b: vec4f };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read_write> a: array<f32>;   // the newer stage
@group(0) @binding(2) var<storage, read_write> b: array<f32>;   // the older one, written over
@group(0) @binding(3) var<storage, read_write> m: array<vec2f>;
@group(0) @binding(4) var<storage, read_write> o: array<vec2f>;
@group(0) @binding(5) var<storage, read_write> pack: array<vec2u>;
@group(0) @binding(6) var<storage, read> list: array<Op>;
@group(0) @binding(7) var<storage, read_write> begun: array<f32>;
@group(0) @binding(8) var<storage, read_write> v: array<vec2f>;
fn at(i: vec2i) -> u32 { let c = clamp(i, vec2i(0), vec2i(u.n) - 1); return u32(c.y) * u.n.x + u32(c.x); }
fn cell() -> vec2f { return u.size / vec2f(u.n); }
fn place(i: vec2u) -> vec2f { return (vec2f(i) + .5) * cell() - .5 * u.size; }
fn P(g: f32) -> f32 { return max(0., g - u.rest); }
// one stage of RKL1 (Meyer, Balsara, Aslam 2014): many times the plain step's reach, still in flux form, so nothing is lost
@compute @workgroup_size(8, 8) fn stage(@builtin(global_invocation_id) id: vec3u) { if (any(id.xy >= u.n)) { return; } let i = vec2i(id.xy); let q = at(i); let g = a[q]; let d = cell(); var s = 0.;
  for (var f = 0; f < 4; f++) { let e = array(vec2i(1, 0), vec2i(-1, 0), vec2i(0, 1), vec2i(0, -1))[f]; let h = a[at(i + e)]; let w = select(d.y, d.x, f < 2); s += (P(h) - P(g)) * (h + g) * .5 / (w * w); }
  b[q] = u.mu * g + u.nu * b[q] + u.mt * u.dt * u.k * s; }
// the flow, on the walls between cells, from the mean of the pressure before (begun) and after (a)
fn mean(i: vec2i) -> f32 { let q = at(i); return .5 * (P(a[q]) + P(begun[q])); }
const NONE = 1e9;
fn film(i: vec2i) -> f32 { let q = at(i); return .5 * (a[q] + begun[q]); }
fn across(i: vec2i, e: vec2i, d: f32) -> f32 { let j = i + e; if (any(j < vec2i(0)) || any(j >= vec2i(u.n))) { return 0.; } if (film(j) < .5 * u.rest) { return NONE; } return -u.k * (mean(j) - mean(i)) / d; }
fn both(p: f32, q: f32) -> f32 { if (p == NONE) { return q; } if (q == NONE) { return p; } return .5 * (p + q); }
@compute @workgroup_size(8, 8) fn speed(@builtin(global_invocation_id) id: vec3u) { if (any(id.xy >= u.n)) { return; } let i = vec2i(id.xy); var r = vec2f(NONE); var least = 9.; for (var y = -2; y < 3; y++) { for (var x = -2; x < 3; x++) { least = min(least, film(i + vec2i(x, y))); } } // (the outermost cells are partly filled and their speed is noise: it comes from just inside)
  if (least >= .5 * u.rest) { let d = cell(); r = vec2f(both(across(i, vec2i(1, 0), d.x), across(i, vec2i(-1, 0), -d.x)), both(across(i, vec2i(0, 1), d.y), across(i, vec2i(0, -1), -d.y))); } v[at(i)] = r; }
// past its own edge the film's motion is carried on over the bare bath, first cell by cell, then in longer and longer steps (u.first): the map would tear there else (from v to o, then from o to v)
fn wider(i: vec2i, back: bool) -> vec2f { let q = at(i); let was = select(v[q], o[q], back); var s = vec2f(0.); var n = vec2f(0.); for (var y = -1; y < 2; y++) { for (var x = -1; x < 2; x++) { let k = at(i + vec2i(x, y) * i32(u.first)); let w = select(v[k], o[k], back); let ok = select(vec2f(0.), vec2f(1.), w < vec2f(1e8)); s += select(vec2f(0.), w, w < vec2f(1e8)); n += ok; } } return select(was, select(vec2f(NONE), s / max(n, vec2f(1.)), n > vec2f(0.)), was > vec2f(1e8)); }
@compute @workgroup_size(8, 8) fn widen(@builtin(global_invocation_id) id: vec3u) { if (any(id.xy >= u.n)) { return; } o[at(vec2i(id.xy))] = wider(vec2i(id.xy), false); }
@compute @workgroup_size(8, 8) fn widenback(@builtin(global_invocation_id) id: vec3u) { if (any(id.xy >= u.n)) { return; } v[at(vec2i(id.xy))] = wider(vec2i(id.xy), true); }
fn known(i: vec2i) -> vec2f { let w = v[at(i)]; return select(w, vec2f(0.), w > vec2f(1e8)); }
fn flow(p: vec2f) -> vec2f { let c = (p + .5 * u.size) / cell() - .5; let i = vec2i(floor(c)); let t = c - vec2f(i); return mix(mix(known(i), known(i + vec2i(1, 0)), t.x), mix(known(i + vec2i(0, 1)), known(i + vec2i(1, 1)), t.x), t.y); }
fn cubic(t: f32) -> vec4f { return vec4f(((-.5 * t + 1.) * t - .5) * t, (1.5 * t - 2.5) * t * t + 1., ((-1.5 * t + 2.) * t + .5) * t, (.5 * t - .5) * t * t); }
fn moved(p: vec2f) -> vec2f { let c = (p + .5 * u.size) / cell() - .5; let i = vec2i(floor(c)); let x = cubic(c.x - f32(i.x)); let y = cubic(c.y - f32(i.y)); var s = vec2f(0.); for (var k = 0; k < 4; k++) { for (var l = 0; l < 4; l++) { s += m[at(i + vec2i(l - 1, k - 1))] * x[l] * y[k]; } } let c0 = m[at(i)]; let c1 = m[at(i + vec2i(1, 0))]; let c2 = m[at(i + vec2i(0, 1))]; let c3 = m[at(i + 1)]; return clamp(s, min(min(c0, c1), min(c2, c3)), max(max(c0, c1), max(c2, c3))); }
@compute @workgroup_size(8, 8) fn follow(@builtin(global_invocation_id) id: vec3u) { if (any(id.xy >= u.n)) { return; } let p = place(id.xy); let h = flow(p); let w = flow(p - .5 * u.dt * h); let q = p - u.dt * w; o[at(vec2i(id.xy))] = q - p + moved(q); }
// (a.w 1: no drop but the paper, which takes all within b.yz.) drops: a.xy where, a.z the radius it lands with, b.x the room it wants. A dome, thinning to nothing at its rim
@compute @workgroup_size(8, 8) fn drops(@builtin(global_invocation_id) id: vec3u) { if (any(id.xy >= u.n)) { return; } let p = place(id.xy); let q = at(vec2i(id.xy)); var s = 0.;
  for (var i = 0u; i < u.count; i++) { let d = list[u.first + i]; let e = p - d.a.xy; if (d.a.w > .5 && all(abs(p) < d.b.yz)) { a[q] = 0.; } if (dot(e, e) > (d.a.z + length(cell())) * (d.a.z + length(cell()))) { continue; } if (d.a.w > .5) { continue; } var c = 0.; for (var k = 0; k < 16; k++) { let w = e + (vec2f(f32(k & 3), f32(k >> 2)) - 1.5) * .25 * cell(); let h = max(0., 1. - dot(w, w) / (d.a.z * d.a.z)); c += h * h; } s += c / 16. * 3. * d.b.x / (3.14159265 * d.a.z * d.a.z); }
  a[q] += s; m[q] = vec2f(0.); }
${STROKE('')}
// the needle carries the crowding with it (short strokes, newest first)
@compute @workgroup_size(8, 8) fn carry(@builtin(global_invocation_id) id: vec3u) { if (any(id.xy >= u.n)) { return; } var p = place(id.xy);
  for (var i = i32(u.count) - 1; i >= 0; i--) { let s = list[u.first + u32(i)]; p = stroke(p, s.a.xy, s.b.xy, s.a.z); }
  let c = (p + .5 * u.size) / cell() - .5; let i = vec2i(floor(c)); let t = c - vec2f(i); b[at(vec2i(id.xy))] = mix(mix(a[at(i)], a[at(i + vec2i(1, 0))], t.x), mix(a[at(i + vec2i(0, 1))], a[at(i + vec2i(1, 1))], t.x), t.y); }
// kept as half floats: the map, and how crowded it was when the drops fell (so that a sitting can be taken up again from there)
@compute @workgroup_size(8, 8) fn save(@builtin(global_invocation_id) id: vec3u) { if (any(id.xy >= u.n)) { return; } let q = at(vec2i(id.xy)); pack[q] = vec2u(pack2x16float(m[q]), pack[q].y); }
@compute @workgroup_size(8, 8) fn first(@builtin(global_invocation_id) id: vec3u) { if (any(id.xy >= u.n)) { return; } let q = at(vec2i(id.xy)); pack[q] = vec2u(0u, pack2x16float(vec2f(a[q], 0.))); }
@compute @workgroup_size(8, 8) fn load(@builtin(global_invocation_id) id: vec3u) { if (any(id.xy >= u.n)) { return; } let q = at(vec2i(id.xy)); a[q] = unpack2x16float(pack[q].y).x; }
`;

const STRIDE = 256, SLOTS = 512, FRAME = 1 / 60, MOST_AT_ONCE = 4096;
export async function createMarbleFilm(device, { tray = TRAY, nx = 512, ny = 358, layers = 97, k = 6e-4, rest = 1, calm = 5, land = 0.42, least = 2.25 * Math.max(tray.w / nx, tray.h / ny), ...others } = {}) {
  const me = 'createMarbleFilm'; refuse(me, others); trayOf(me, tray); whole(me, 'nx', nx, 8, 2048); whole(me, 'ny', ny, 8, 2048); whole(me, 'layers', layers, 1, 256); if (nx * ny * layers * 8 > 2 ** 30) throw new Error(`${me}: ${layers} maps of ${nx} by ${ny} would take more than 1 GiB: fewer layers or cells`); for (const [n, v] of Object.entries({ k, calm, land, least })) above(me, n, v); if (!(rest >= 0)) throw new Error(`${me}: rest must be 0 or more, not ${rest}`);
  const module = device.createShaderModule({ code: FILM }), N = nx * ny, made = [], buf = (size, usage) => { const b = device.createBuffer({ size, usage }); made.push(b); return b; };
  const layout = device.createBindGroupLayout({ entries: [0, 1, 2, 3, 4, 5, 6, 7, 8].map(binding => ({ binding, visibility: 4, buffer: binding ? { type: binding === 6 ? 'read-only-storage' : 'storage' } : { type: 'uniform', hasDynamicOffset: true, minBindingSize: 48 } })) }), all = device.createPipelineLayout({ bindGroupLayouts: [layout] });
  const pipes = {}; await Promise.all(['stage', 'speed', 'widen', 'widenback', 'follow', 'drops', 'carry', 'save', 'first', 'load'].map(async e => { pipes[e] = await device.createComputePipelineAsync({ layout: all, compute: { module, entryPoint: e } }); }));
  // (usage: 4 copied from, 8 copied to, 64 uniform, 128 storage)
  const uni = buf(STRIDE * SLOTS, 64 | 8), A = buf(N * 4, 128 | 8 | 4), B = buf(N * 4, 128 | 8 | 4), M = buf(N * 8, 128 | 8), O = buf(N * 8, 128 | 4), wide = Math.ceil(nx / 32) * 256, pack = buf(N * 8, 128 | 8 | 4), list = buf(MOST_AT_ONCE * 32, 128 | 8), begun = buf(N * 4, 128 | 8), V = buf(N * 8, 128), row = wide === nx * 8 ? null : buf(wide * ny, 8 | 4);
  const group = (x, y) => device.createBindGroup({ layout, entries: [uni, x, y, M, O, pack, list, begun, V].map((buffer, binding) => ({ binding, resource: { buffer, ...(binding ? {} : { size: 48 }) } })) }), groups = [group(A, B), group(B, A)];
  const maps = device.createTexture({ size: [nx, ny, layers], format: 'rgba16float', usage: 1 | 2 | 4 }); made.push(maps); // (copied from and to, and sampled)
  let taps = [], time = 0, peak = 2;
  // work: a list of [pipeline, group, settings]; or a function given the encoder
  function run(work) {
    const data = new ArrayBuffer(STRIDE * work.length), e = device.createCommandEncoder(); let pass = null;
    work.forEach((w, i) => { if (typeof w === 'function') { pass?.end(); pass = null; w(e); return; } const s = w[2] ?? {}; new Uint32Array(data, i * STRIDE, 4).set([nx, ny, s.count ?? 0, s.first ?? 0]); new Float32Array(data, i * STRIDE + 16, 8).set([tray.w, tray.h, k, rest, s.mu ?? 0, s.nu ?? 0, s.mt ?? 0, s.dt ?? 0]);
      pass ??= e.beginComputePass(); pass.setPipeline(pipes[w[0]]); pass.setBindGroup(0, groups[w[1]], [i * STRIDE]); pass.dispatchWorkgroups(Math.ceil(nx / 8), Math.ceil(ny / 8)); }); pass?.end(); device.queue.writeBuffer(uni, 0, data); device.queue.submit([e.finish()]);
  }
  // (a texture is copied in rows of a multiple of 256 bytes)
  const rows = (e, a, b) => { for (let j = 0; j < ny; j++) e.copyBufferToBuffer(a[0], j * a[1], b[0], j * b[1], nx * 8); };
  const store = layer => e => { if (row) rows(e, [pack, nx * 8], [row, wide]); e.copyBufferToTexture({ buffer: row ?? pack, bytesPerRow: wide }, { texture: maps, origin: [0, 0, layer] }, [nx, ny]); };
  const fetch = layer => { const e = device.createCommandEncoder(); e.copyTextureToBuffer({ texture: maps, origin: [0, 0, layer] }, { buffer: row ?? pack, bytesPerRow: wide }, [nx, ny]); if (row) rows(e, [row, wide], [pack, nx * 8]); device.queue.submit([e.finish()]); };
  function clear() { const e = device.createCommandEncoder(); for (const b of [A, B, M]) e.clearBuffer(b); device.queue.submit([e.finish()]); taps = []; time = 0; }
  const landing = d => d.land ?? Math.max(least, d.r * land);
  function begin(tap, strokes) {
    if (tap.drops.length > MOST_AT_ONCE) throw new Error(`${me}: a tap holds at most ${MOST_AT_ONCE} drops, not ${tap.drops.length}`);
    for (let i = 0; i < strokes.length; i += MOST_AT_ONCE) { const some = strokes.slice(i, i + MOST_AT_ONCE), f = new Float32Array(some.length * 8); some.forEach((s, j) => f.set([s.x, s.y, s.near, 0, s.x1, s.y1, 0, 0], j * 8)); device.queue.writeBuffer(list, 0, f); run([['carry', 0, { count: some.length }], e => e.copyBufferToBuffer(B, 0, A, 0, N * 4)]); }
    const work = [['first', 0]]; let top = 0;
    if (tap.lift) { device.queue.writeBuffer(list, 0, new Float32Array([0, 0, 1, 1, 0, ...tap.lift, 0])); work.push(['drops', 0, { count: 1 }]); run(work); work.length = 0; top = 2; }
    // how crowded it is where the drops of this tap lie thickest on each other: for the length of the first steps
    const f = new Float32Array(Math.max(1, tap.drops.length) * 8); tap.drops.forEach((d, i) => { const r = landing(d); f.set([d.x, d.y, r, 0, Math.PI * d.r * d.r, 0, 0, 0], i * 8); let s = 0; for (const o of tap.drops) if (Math.hypot(o.x - d.x, o.y - d.y) < r + landing(o)) s += 3 * (o.r / landing(o)) ** 2; top = Math.max(top, s); }); device.queue.writeBuffer(list, 0, f);
    run([...work, ['drops', 0, { count: tap.drops.length }], store(taps.length)]); peak = top + 3; taps.push(tap); time = tap.at;
  }
  // forward to `to`, in steps short enough that the film moves less than about a cell in each: a drop bursts open, its radius going as the fourth root of its
  // age, so the steps begin at a few microseconds and lengthen with that age; the bound on the crowding falls as the drops open (never set below 4).
  // The steps are always the same ones, whatever the screen's own rhythm, so that a piece replayed is the same piece: the film stands at the last whole step
  // before `to`, and only the next tap, or rest, cuts one short
  function forward(to, cut) {
    const last = taps.at(-1); if (!last) return; const still = last.at + calm, end = Math.min(to, still), d = Math.min(tray.w / nx, tray.h / ny); let some = false;
    while (time < end - 1e-9) {
      const age = time - last.at, step = Math.min(FRAME, 0.15 * (age + 1e-4)); if (time + step > end && !cut && to < still) break; some = true;
      const dt = Math.min(end - time, step), most = Math.min(peak, 4 + 0.3 / Math.max(age, 1e-4)); let s = Math.ceil((Math.sqrt(1 + 8 * dt * 4 * k * most / (0.9 * d * d)) - 1) / 2) + 1; s += s % 2;
      if (s > SLOTS - 24) throw new Error(`${me}: k is too large for cells this small (one step would take ${s} stages): fewer cells or a smaller k`);
      const work = [e => e.copyBufferToBuffer(A, 0, begun, 0, N * 4), e => e.copyBufferToBuffer(A, 0, B, 0, N * 4)], w = 2 / (s * s + s);
      for (let j = 1; j <= s; j++) work.push(['stage', (j + 1) % 2, { mu: j === 1 ? 1 : (2 * j - 1) / j, nu: j === 1 ? 0 : (1 - j) / j, mt: (j === 1 ? 1 : (2 * j - 1) / j) * w, dt }]);
      work.push(['speed', 0], ...[1, 1, 1, 1, 2, 4, 8, 16].map((first, i) => [i % 2 ? 'widenback' : 'widen', 0, { first }]), ['follow', 0, { dt }], e => e.copyBufferToBuffer(O, 0, M, 0, N * 8)); run(work); time = end - time - dt < 1e-9 ? end : time + dt;
    }
    if (some || cut) run([['save', 0], store(taps.length - 1)]);
  }
  return {
    maps, nx, ny, layers, tray, landing, clear, get count() { return taps.length; }, get live() { return taps.length > 0 && time - taps.at(-1).at < calm; },
    sync(ops, t) {
      const want = [], between = []; let some = []; for (const o of ops) { if (o.at > t) break; if (o.kind === MARBLE.tap) { want.push(o); between.push(some); some = []; } else if (o.kind === MARBLE.stroke) some.push(o); }
      if (want.length > layers) throw new Error(`${me}: ${want.length} taps, and maps for ${layers}: ask for more layers`);
      let same = 0; while (same < taps.length && same < want.length && taps[same] === want[same]) same++;
      if (same < taps.length || t < time - 1e-9) { if (!same) clear(); else { taps.length = same - 1; fetch(same - 1); run([['load', 0]]); begin(want[same - 1], []); } }
      for (let i = taps.length; i < want.length; i++) { if (taps.length) forward(want[i].at, true); begin(want[i], between[i]); } if (this.live) forward(t, false);
    },
    async crowding() { const b = device.createBuffer({ size: N * 4, usage: 1 | 8 }), e = device.createCommandEncoder(); e.copyBufferToBuffer(A, 0, b, 0, N * 4); device.queue.submit([e.finish()]); await b.mapAsync(1); const g = new Float32Array(b.getMappedRange()).slice(); b.destroy(); return g; },
    destroy() { for (const b of made) b.destroy(); },
  };
}

export class PlainFilm {
  constructor({ w, h, nx, ny, k = 6e-4, rest = 1, ...others }) { const me = 'PlainFilm'; refuse(me, others); trayOf(me, { w, h }); whole(me, 'nx', nx, 2, 1024); whole(me, 'ny', ny, 2, 1024); above(me, 'k', k); if (!(rest >= 0)) throw new Error(`${me}: rest must be 0 or more, not ${rest}`); Object.assign(this, { w, h, nx, ny, k, rest, dx: w / nx, dy: h / ny, t: 0 }); this.g = new Float64Array(nx * ny); this.u = new Float64Array((nx + 1) * ny); this.v = new Float64Array(nx * (ny + 1)); this.past = []; }
  // `area`: the room the drop takes when nothing presses on it (m^2), let down as a dome of radius r, thinning to
  // nothing at its rim as a drop does (a flat disc's cliff was blurred by the grid, and 3% of the gall leaked out). Each cell from 8 x 8 points, scaled so the amount is exact
  drop(x, y, r, area) { const { nx, ny, dx, dy, w, h } = this, part = new Map(); let sum = 0;
    for (let j = Math.max(0, Math.floor((y - r + h / 2) / dy)); j <= Math.min(ny - 1, Math.floor((y + r + h / 2) / dy)); j++) for (let i = Math.max(0, Math.floor((x - r + w / 2) / dx)); i <= Math.min(nx - 1, Math.floor((x + r + w / 2) / dx)); i++) {
      let c = 0; for (let b = 0; b < 8; b++) for (let a = 0; a < 8; a++) c += Math.max(0, 1 - (((i + (a + .5) / 8) * dx - w / 2 - x) ** 2 + ((j + (b + .5) / 8) * dy - h / 2 - y) ** 2) / (r * r)) ** 2; if (c) { part.set(j * nx + i, c); sum += c; } }
    for (const [q, c] of part) this.g[q] += area * c / sum / (dx * dy); }
  total() { let s = 0; for (const g of this.g) s += g; return s * this.dx * this.dy; }
  flow() { const { nx, ny, g, u, v, k, rest, dx, dy } = this, P = q => Math.max(0, g[q] - rest); let top = 0;
    for (let j = 0; j < ny; j++) for (let i = 1; i < nx; i++) { const q = j * nx + i; u[j * (nx + 1) + i] = -k * (P(q) - P(q - 1)) / dx; }
    for (let j = 1; j < ny; j++) for (let i = 0; i < nx; i++) { const q = j * nx + i; v[q] = -k * (P(q) - P(q - nx)) / dy; }
    for (const a of g) if (a > top) top = a; return .2 * Math.min(dx, dy) ** 2 / (k * Math.max(top, rest)); }
  // (the density at a wall between two cells is their mean: with the linear law that is second order, where the upwind one was first)
  // forward by `time`. keep: the flow is kept in `past`, steps put together until something has moved half a cell, so any point can be followed back through it
  run(time, keep = false) { const { nx, ny, g, u, v, dx, dy } = this, end = this.t + time; while (this.t < end - 1e-12) { const dt = Math.min(this.flow(), end - this.t), n = new Float64Array(g);
      for (let j = 0; j < ny; j++) for (let i = 1; i < nx; i++) { const q = j * nx + i, a = u[j * (nx + 1) + i], f = a * (g[q - 1] + g[q]) / 2 * dt / dx; n[q] += f; n[q - 1] -= f; }
      for (let j = 1; j < ny; j++) for (let i = 0; i < nx; i++) { const q = j * nx + i, a = v[q], f = a * (g[q - nx] + g[q]) / 2 * dt / dy; n[q] += f; n[q - nx] -= f; }
      if (keep) this.keep(dt); g.set(n); this.t += dt; } if (keep) this.shut(); return this; }
  keep(dt) { const { u, v } = this, p = this.open ??= { t: this.t, dt: 0, u: new Float32Array(u.length), v: new Float32Array(v.length) }; let far = 0; for (const [a, b] of [[p.u, u], [p.v, v]]) for (let q = 0; q < a.length; q++) { a[q] += b[q] * dt; const d = Math.abs(a[q]); if (d > far) far = d; } p.dt += dt; if (far > .5 * Math.min(this.dx, this.dy)) this.shut(); }
  shut() { const p = this.open; if (!p) return; for (const a of [p.u, p.v]) for (let q = 0; q < a.length; q++) a[q] /= p.dt; this.past.push(p); this.open = null; }
  // where what is now at (x, y) was at time `then`
  back(x, y, then = 0) { const { nx, ny, dx, dy, w, h } = this; const at = (F, N, M, a, b) => { a = Math.max(0, Math.min(N - 1.000001, a)); b = Math.max(0, Math.min(M - 1.000001, b)); const i = Math.floor(a), j = Math.floor(b), s = a - i, t = b - j, q = j * N + i; return (F[q] * (1 - s) + F[q + 1] * s) * (1 - t) + (F[q + N] * (1 - s) + F[q + N + 1] * s) * t; };
    const go = (p, a, b) => [at(p.u, nx + 1, ny, (a + w / 2) / dx, (b + h / 2) / dy - .5), at(p.v, nx, ny + 1, (a + w / 2) / dx - .5, (b + h / 2) / dy)];
    for (let n = this.past.length - 1; n >= 0 && this.past[n].t >= then - 1e-12; n--) { const p = this.past[n], f = go(p, x, y), m = go(p, x - f[0] * p.dt / 2, y - f[1] * p.dt / 2); x -= m[0] * p.dt; y -= m[1] * p.dt; } return [x, y]; }
}
