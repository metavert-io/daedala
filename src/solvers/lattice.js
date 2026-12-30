// Lattice panels of thin wooden strips (kumiko, and any pierced screen like it), exact and traced by rays: a grid of strips with smaller slips set in
// its openings, in a frame, as flat panels that can be hinged and folded into solids, or bent round into a drum or a vase. For light through a lattice:
// a lamp inside throws its pattern on the walls, as sharp as the lamp is small, whatever the distance.
//
// Nothing is a mesh. A panel is its pattern in the plane, as a distance worked out from the nearest triangle or square alone, given its depth; a ray is
// first cut to each panel's own box, whose sides are mitred, then stepped by that distance. Lengths in metres, y up.
//
// PATTERNS: 'grid' (strips three ways, bare), 'hemp' (asanoha: from each corner to the middle), 'sesame' (goma: three slips along the sides), 'cherry'
//   (sakura: a ring round each crossing, spokes between), 'stones' (tsumiishi: from the middle to each side) and 'squarehemp' (kakuasa: hemp leaf on a
//   square grid). Drawn from photographs of made panels.
// latticeSize({ side, strip, leaf, depth, leafDepth, round, frame, clearance }) -> size: the grid's side, how wide a strip and a slip are, how deep
//   each is, how far edges are rounded, half a frame's width, and what each mitre is planed back by. All panels traced together share it.
// foldingLantern({ size, cells, ease }) -> { pose(closed, turn), layer, arm, parent, edge, inradius, face, openAngle, middle, half }: twenty triangles hinged edge to edge
//   along their outer faces. pose(j => 0..1, turn) gives the twenty panels, flat on y = 0 at 0 and shut at 1. `ease` planes the inner corners back: a
//   thick panel's inner corners sweep sideways as it swings, and with less than about half its depth off they run into the next one's.
// icosahedronPanels, cubePanels, starPanels, screenPanels, roundPanels ({ size, pattern, ... }) -> thing { panels, ball }: solids about the origin (round
//   ones and screens stand on it). `spread` sets the same strips wider apart. roundPanels takes { girth: t => radius, around, rows }: the pattern keeps
//   its angles, so its height follows from how far it has to climb (`thing.height`).
// placeLattice(thing, { to, turn: v => v, scale }) -> thing.
// packLattice(things, { size, mostPanels, mostRound }) -> { uniforms, panels, girth, count }: Float32Arrays for the three buffers below.
// latticeWGSL({ group, uniforms, panels, girth, mostPanels, mostRound }) -> text to put in front of a shader of your own (raw WebGPU, or wgsl()): it declares the three uniform
//   buffers at those bindings and gives
//     lattice_nearest(o, d, tmax) -> LatticeHit { t, panel, n, part, piece, along, across, z }: the first strip a ray meets (panel -1: none). part 0 a strip of the
//       grid, 1 a slip, 2 the frame; piece tells one stick from the next; along and across it (m) are for its grain.
//     lattice_blocks(o, d, tmax) -> bool: whether anything stands in the way. Cheaper: for shadows.
import { refuse } from './options.js';

const S3 = Math.sqrt(3), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], unit = a => mul(a, 1 / Math.hypot(...a));
const about = (k, t) => { const c = Math.cos(t), s = Math.sin(t); return v => add(add(mul(v, c), mul(cross(k, v), s)), mul(k, dot(k, v) * (1 - c))); };

export const PATTERNS = ['hemp', 'sesame', 'cherry', 'stones', 'squarehemp', 'grid'];
const patternOf = name => { const k = PATTERNS.indexOf(name); if (k < 0) throw new Error(`lattice: no pattern '${name}' (there are ${PATTERNS.join(', ')})`); return k; };
const above = (what, name, v) => { if (!(v > 0) || !Number.isFinite(v)) throw new Error(`${what}: ${name} must be a number above 0, not ${v}`); return v; };
const whole = (what, name, v, most) => { if (!Number.isInteger(v) || v < 1 || v > most) throw new Error(`${what}: ${name} must be a whole number from 1 to ${most}, not ${v}`); return v; };

export function latticeSize({ side = 0.038, strip = 0.0032, leaf = 0.0024, depth = 0.0095, leafDepth = 0.0088, round = 0.0002, frame = 0.0034, clearance = 0, ...rest } = {}) {
  refuse('latticeSize', rest); const size = { side, strip, leaf, depth, leafDepth, round, frame }; for (const [k, v] of Object.entries(size)) above('latticeSize', k, v);
  if (!(clearance >= 0)) throw new Error(`latticeSize: clearance must be 0 or more, not ${clearance}`); if (round * 2 >= Math.min(strip, leaf, depth, leafDepth)) throw new Error('latticeSize: round must be less than half of the thinnest strip'); if (strip > side / 3) throw new Error('latticeSize: a strip wider than a third of the side leaves no openings');
  return { ...size, clearance, half: depth / 2 + 0.0008, frameHalf: depth / 2 + 0.0008 }; } // (half: a frame stands 0.8 mm proud of its strips)

// the twenty faces, standing on one of them: middles, outward normals and the way to a corner, about the middle of the solid
function icosahedron(edge) {
  const g = (1 + Math.sqrt(5)) / 2, V = [[-1, g, 0], [1, g, 0], [-1, -g, 0], [1, -g, 0], [0, -1, g], [0, 1, g], [0, -1, -g], [0, 1, -g], [g, 0, -1], [g, 0, 1], [-g, 0, -1], [-g, 0, 1]], faces = [];
  const near = (i, j) => Math.hypot(...sub(V[i], V[j])) < 2.01; for (let a = 0; a < 12; a++) for (let b = a + 1; b < 12; b++) for (let c = b + 1; c < 12; c++) if (near(a, b) && near(b, c) && near(a, c)) faces.push([a, b, c]);
  const n0 = unit(faces[0].reduce((s, i) => add(s, V[i]), [0, 0, 0])), u0 = unit(sub(V[faces[0][0]], mul(n0, dot(V[faces[0][0]], n0)))), w0 = cross(n0, u0), P = V.map(v => mul([dot(v, u0), -dot(v, n0), dot(v, w0)], edge / 2));
  return { P, faces, inradius: edge * g * g / (2 * S3), face: edge / (2 * S3), at: faces.map(f => { const c = mul(f.reduce((s, i) => add(s, P[i]), [0, 0, 0]), 1 / 3), n = unit(c); return { c, n, x: unit(sub(P[f[0]], c)) }; }) };
}

export function foldingLantern({ size = latticeSize(), cells = 4, ease = 0.005, pattern = 'hemp', ...rest } = {}) {
  refuse('foldingLantern', rest); whole('foldingLantern', 'cells', cells, 32); const kind = patternOf(pattern), half = size.half, edge = cells * size.side, I = icosahedron(edge), { inradius, face } = I, grow = (inradius + half) / inradius, middle = [0, inradius + half, 0], P = I.P.map(p => add(p, middle)), normal = I.at.map(f => f.n), centre = I.at.map(f => f.c), slope = face / inradius;
  const hinge = (i, j) => { const e = I.faces[i].filter(v => I.faces[j].includes(v)); return e.length === 2 ? e.map(v => add(middle, mul(sub(P[v], middle), grow))) : null; };
  // the tree it opens along, from the panel on the table outwards; where two could carry the next, the one on the same side of every arm does
  const layer = Array(20).fill(-1), parent = Array(20).fill(-1), arm = Array(20).fill(0), order = [0]; layer[0] = 0;
  for (let L = 1; L < 6; L++) for (let j = 0; j < 20; j++) { if (layer[j] >= 0) continue; const from = order.filter(i => layer[i] === L - 1 && hinge(i, j)); if (!from.length) continue; const side = i => cross(centre[i], centre[j])[1]; from.sort((a, b) => side(b) - side(a));
    parent[j] = from[0]; layer[j] = L; order.push(j); arm[j] = L === 1 ? arm.filter((_, i) => layer[i] === 1 && i !== j).length : arm[from[0]]; }
  const openAngle = Math.acos(dot(normal[0], normal[order[1]])), hinges = order.map(j => { if (!j) return null; const [a, b] = hinge(parent[j], j), axis = unit(sub(b, a)), up = normal[parent[j]], s = k => dot(about(axis, k * openAngle)(normal[j]), up); return { a, axis, sign: s(1) > s(-1) ? 1 : -1 }; });
  const pose = (closed = () => 1, turn = 0) => { const spin = about([0, 1, 0], turn), M = Array(20), out = Array(20); M[0] = spin;
    order.forEach((j, k) => { if (j) { const h = hinges[k], own = about(h.axis, h.sign * openAngle * (1 - closed(j))), up = M[parent[j]]; M[j] = p => up(add(h.a, own(sub(p, h.a)))); } const c = add(middle, centre[j]), q = M[j](c);
      out[j] = { c: q, n: sub(M[j](add(c, normal[j])), q), x: unit(sub(M[j](P[I.faces[j][0]]), q)), kind: 0, half: [face, edge / 2], pattern: kind, spread: 1, scale: 1, mitre: [slope, slope, slope, ease] }; }); return out; };
  return { pose, layer, arm, parent, edge, inradius, face, openAngle, middle, half };
}

export function icosahedronPanels({ size = latticeSize(), cells = 4, pattern = 'hemp', spread = 1, ...rest } = {}) {
  refuse('icosahedronPanels', rest); const edge = whole('icosahedronPanels', 'cells', cells, 32) * size.side, I = icosahedron(edge), k = I.face / I.inradius, p = patternOf(pattern); above('icosahedronPanels', 'spread', spread);
  return { panels: I.at.map(f => ({ ...f, kind: 0, half: [I.face, edge / 2], pattern: p, spread, scale: 1, mitre: [k, k, k, 0] })), ball: [0, 0, 0, edge * 0.95106 + size.half * 1.3], low: I.inradius + size.half };
}

export function starPanels({ size = latticeSize(), cells = 4, pattern = 'hemp', spread = 2, ...rest } = {}) { // a spire of three panels on each of an icosahedron's faces, its foot open
  refuse('starPanels', rest); const edge = whole('starPanels', 'cells', cells, 32) * size.side, I = icosahedron(edge), high = edge * Math.sqrt(2 / 3), R = edge / S3, p = patternOf(pattern), spire = Math.acos(1 / 3), foot = 1 / Math.tan((Math.acos(-Math.sqrt(5) / 3) + 2 * spire) / 2), side = 1 / Math.tan(spire / 2), panels = []; above('starPanels', 'spread', spread);
  for (const f of I.at) { const y = cross(f.n, f.x), V = [0, 1, 2].map(k => add(f.c, add(mul(f.x, R * Math.cos(k * 2 * Math.PI / 3)), mul(y, R * Math.sin(k * 2 * Math.PI / 3))))), tip = add(f.c, mul(f.n, high));
    V.forEach((a, j) => { const b = V[(j + 1) % 3], c = mul(add(add(a, b), tip), 1 / 3), n = unit(cross(sub(a, tip), sub(b, tip))), out = dot(n, sub(c, f.c)) < 0 ? mul(n, -1) : n; panels.push({ c, n: out, x: unit(sub(tip, c)), kind: 0, half: [I.face, edge / 2], pattern: p, spread, scale: 1, mitre: [foot, side, side, 0] }); }); }
  return { panels, ball: [0, 0, 0, I.inradius + high + size.half * 3], low: I.inradius + high };
}

export function cubePanels({ size = latticeSize(), half = 4 * size.side * S3 / 2, pattern = 'squarehemp', spread = 1, ...rest } = {}) {
  refuse('cubePanels', rest); above('cubePanels', 'half', half); above('cubePanels', 'spread', spread); const p = patternOf(pattern), up = [0, 1, 0];
  return { panels: [[0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].map((n, i) => ({ c: mul(n, half), n, x: i < 2 ? [1, 0, 0] : cross(up, n), kind: 1, half: [half, half], pattern: p, spread, scale: 1, mitre: [1, 1, 0, 0] })), ball: [0, 0, 0, (half + size.half) * S3 + 1e-4], low: half + size.half };
}

export function screenPanels({ size = latticeSize(), leaves = ['sesame', 'hemp', 'cherry'], spread = 2, half = [2 * spread * size.side * S3 / 2, 3.5 * spread * size.side], fold = 0.7, ...rest } = {}) { // fold: 0 shut, 1 flat
  refuse('screenPanels', rest); above('screenPanels', 'spread', spread); above('screenPanels', 'half', half[0]); above('screenPanels', 'half', half[1]); whole('screenPanels', 'leaves', leaves.length, 32); if (!(fold > 0 && fold <= 1)) throw new Error(`screenPanels: fold must be above 0 and at most 1, not ${fold}`);
  const a = Math.PI / 2 * (1 - fold), w = half[0] + size.frame, step = 2 * w * Math.cos(a), high = half[1] + size.frame, n = leaves.length;
  return { panels: leaves.map((name, i) => { const x = [Math.cos(a), 0, (i % 2 ? 1 : -1) * Math.sin(a)]; return { c: [(i - (n - 1) / 2) * step, high, 0], n: cross(x, [0, 1, 0]), x, kind: 1, half, pattern: patternOf(name), spread, scale: 1, mitre: [0, 0, 0, 0] }; }), ball: [0, high, 0, Math.hypot(n * w, high) + 0.02], low: 0 };
}

const ROWS = 65; // of a round form's table, from its foot to its rim
export function roundPanels({ size = latticeSize(), girth, around = 22, rows = 8, pattern = 'hemp', ...rest } = {}) {
  refuse('roundPanels', rest); whole('roundPanels', 'around', around, 512); if (around < 6 || around % 2) throw new Error('roundPanels: around must be an even number from 6, so that the pattern meets itself'); whole('roundPanels', 'rows', rows, 512); if (pattern === 'squarehemp') throw new Error("roundPanels: 'squarehemp' has no round form yet: its squares would not meet"); const kind = patternOf(pattern);
  const g = girth ?? (() => around * size.side * S3 / 2 / (2 * Math.PI)), rise = (t, high) => (g(Math.min(1, t + 1e-4)) - g(Math.max(0, t - 1e-4))) / (Math.min(1, t + 1e-4) - Math.max(0, t - 1e-4)) / high; for (let i = 0; i <= 64; i++) above('roundPanels', 'girth', g(i / 64));
  // a step up is a step round, so every angle is kept: the height is the one at which the pattern has climbed `rows` whole triangles' sides
  const want = rows * (2 * Math.PI / around) * 2 / S3, climb = high => { let s = 0; for (let i = 0; i < 512; i++) { const t = (i + 0.5) / 512; s += Math.hypot(1, rise(t, high)) / g(t) * high / 512; } return s; }; let lo = 1e-4, hi = 1; while (climb(hi) < want) { hi *= 2; if (hi > 1e4) throw new Error('roundPanels: no height fits'); }
  if (climb(lo) >= want) throw new Error('roundPanels: the girth changes too much for so few rows'); for (let i = 0; i < 80; i++) { const m = (lo + hi) / 2; if (climb(m) < want) lo = m; else hi = m; }
  const height = hi, table = new Float32Array(ROWS * 4); let v = 0, wide = 0; for (let i = 0; i < ROWS; i++) { const t = i / (ROWS - 1); table.set([g(t), rise(t, height), v, 0], i * 4); wide = Math.max(wide, g(t)); for (let j = 0; j < 32; j++) { const x = t + (j + 0.5) / 32 / (ROWS - 1); if (x < 1) v += Math.hypot(1, rise(x, height)) / g(x) * height / (ROWS - 1) / 32; } }
  return { panels: [{ c: [0, 0, 0], n: [0, 1, 0], x: [1, 0, 0], kind: 2, half: [wide, height], pattern: kind, spread: 1, scale: 1, mitre: [around, 0, 0, 0], table }], ball: [0, height / 2, 0, Math.hypot(height / 2, wide + size.half * 2)], height, wide, low: 0 };
}

export function placeLattice(thing, { to = [0, 0, 0], turn = v => v, scale = 1, ...rest } = {}) {
  refuse('placeLattice', rest); above('placeLattice', 'scale', scale); const at = v => add(to, mul(turn(v), scale));
  return { ...thing, panels: thing.panels.map(p => ({ ...p, c: at(p.c), n: turn(p.n), x: turn(p.x), scale: p.scale * scale })), ball: [...at(thing.ball.slice(0, 3)), thing.ball[3] * scale] };
}

export const LATTICE_THINGS = 16; // things in one buffer
export function packLattice(things, { size = latticeSize(), mostPanels = 64, mostRound = 2, ...rest } = {}) {
  refuse('packLattice', rest); whole('packLattice', 'mostPanels', mostPanels, 800); whole('packLattice', 'mostRound', mostRound, 60); const count = things.reduce((n, t) => n + t.panels.length, 0); if (things.length > LATTICE_THINGS) throw new Error(`packLattice: ${things.length} things, and room for ${LATTICE_THINGS}`); if (count > mostPanels) throw new Error(`packLattice: ${count} panels, and room for ${mostPanels}: raise mostPanels here and in latticeWGSL`);
  const uniforms = new Float32Array((3 + 2 * LATTICE_THINGS) * 4), panels = new Float32Array(mostPanels * 20), girth = new Float32Array(mostRound * ROWS * 4), tables = []; let j = 0;
  uniforms.set([size.side, size.depth / 2, size.leafDepth / 2, size.round, size.strip / 2, size.leaf / 2, size.frame, size.clearance, things.length, size.half, 0, 0]);
  things.forEach((t, i) => { uniforms.set(t.ball, 12 + i * 4); uniforms.set([j, t.panels.length], 12 + (LATTICE_THINGS + i) * 4); for (const p of t.panels) { let form = 0; if (p.kind === 2) { form = tables.indexOf(p.table); if (form < 0) { form = tables.length; if (form >= mostRound) throw new Error(`packLattice: more than ${mostRound} round forms: raise mostRound here and in latticeWGSL`); tables.push(p.table); girth.set(p.table, form * ROWS * 4); } }
    panels.set([...p.c, p.kind, ...p.n, p.spread, ...p.x, form, ...p.half, p.scale, p.pattern, ...p.mitre], j * 20); j++; } });
  return { uniforms, panels, girth, count };
}

export function latticeWGSL({ group = 0, uniforms = 0, panels = 1, girth = 2, mostPanels = 64, mostRound = 2, ...rest } = {}) {
  refuse('latticeWGSL', rest); for (const [k, v] of Object.entries({ group, uniforms, panels, girth })) if (!Number.isInteger(v) || v < 0) throw new Error(`latticeWGSL: ${k} must be a whole number from 0, not ${v}`); whole('latticeWGSL', 'mostPanels', mostPanels, 800); whole('latticeWGSL', 'mostRound', mostRound, 60);
  return /* wgsl */`
struct LatticeUniforms { a: vec4f, b: vec4f, c: vec4f, balls: array<vec4f, ${LATTICE_THINGS}>, ranges: array<vec4f, ${LATTICE_THINGS}> };
// a: side, half a strip's depth, half a slip's, rounding; b: half a strip's width, half a slip's, half a frame's, clearance; c: things, half a panel's depth
struct LatticePanel { c: vec4f, n: vec4f, x: vec4f, s: vec4f, k: vec4f };
// c.w 0 a triangle, 1 a rectangle, 2 round; n.w how far apart the strips are set; x.w which round form; s: half width (a triangle's inradius), half height, scale, pattern; k: how each edge is mitred, and what is eased off a triangle's inner corners
@group(${group}) @binding(${uniforms}) var<uniform> lattice_u: LatticeUniforms;
@group(${group}) @binding(${panels}) var<uniform> lattice_panels: array<LatticePanel, ${mostPanels}>;
@group(${group}) @binding(${girth}) var<uniform> lattice_girth: array<vec4f, ${mostRound * ROWS}>;
struct LatticeHit { t: f32, panel: i32, n: vec3f, part: i32, piece: f32, along: f32, across: f32, z: f32 };
struct LatticeStick { d: f32, part: i32, piece: f32, along: f32, across: f32 };
const LS3 = 1.7320508; const LM0 = vec2f(-1., 0.); const LM1 = vec2f(.5, .8660254); const LM2 = vec2f(.5, -.8660254); const LNEAR = 6e-6;
fn lattice_deep(d: f32, z: f32, h: f32) -> f32 { let r = lattice_u.a.w; let q = vec2f(d, abs(z) - h) + r; return min(max(q.x, q.y), 0.) + length(max(q, vec2f(0.))) - r; }
// the slips in one triangle; e: how far from each side, in heights of the triangle (they sum to 1); H its height (m)
fn lattice_slip(e: vec3f, H: f32, pattern: i32) -> LatticeStick { let w = lattice_u.b.y; var o: LatticeStick; o.part = 1; var k = 0;
  if (pattern == 1) { let q = abs(e - .19) * H; if (q.y < q.x && q.y <= q.z) { k = 1; } else if (q.z < q.x) { k = 2; } o.d = q[k] - w * .8; o.across = (e[k] - .19) * H; o.along = (e[(k + 1) % 3] - e[(k + 2) % 3]) * H / LS3; o.piece = f32(k); return o; }
  let far = pattern == 0 || pattern == 2; let m = select(min(e.x, min(e.y, e.z)), max(e.x, max(e.y, e.z)), far); if (e.y == m) { k = 1; } else if (e.z == m) { k = 2; } let s = (e[(k + 1) % 3] - e[(k + 2) % 3]) * H / LS3; o.piece = f32(k); o.along = m * H; o.across = s; o.d = abs(s) - w;
  if (pattern == 2) { let ring = abs(m - .735) * H - w * 1.7; o.d = max(o.d, (m - .735) * H); if (ring < o.d) { o.d = ring; o.along = s; o.across = (m - .735) * H; o.piece += 3.; } } return o; }
// squares, a strip aslant from star to star, and in both halves three slips from the corners to the middle; S: a square's side
fn lattice_square(p: vec2f, S: f32) -> LatticeStick { let c = p / S; let i = floor(c); var f = c - i; if ((i32(i.x + i.y) & 1) == 1) { f.x = 1. - f.x; } var g = f; if (f.y > f.x) { g = f.yx; } let e = vec3f(1. - g.x, g.y, (g.x - g.y) * .70710678) * S; let cell = (i.x * 17. + i.y) * 16. + select(0., 5., f.y > f.x);
  var o: LatticeStick; o.part = 1; if (e.z >= e.x && e.z >= e.y) { o.across = (e.x - e.y) * .70710678; o.along = e.x; o.piece = cell; } else if (e.x >= e.y) { o.across = (e.y - e.z) * .5411961; o.along = g.x * S; o.piece = cell + 1.; } else { o.across = (e.x - e.z) * .5411961; o.along = g.y * S; o.piece = cell + 2.; } o.d = abs(o.across) - lattice_u.b.y;
  if (e.z - lattice_u.b.y < o.d) { o.d = e.z - lattice_u.b.y; o.across = select(-e.z, e.z, f.y > f.x); o.along = (g.x + g.y) * .70710678 * S; o.piece = (i.x * 17. + i.y) * 16. + 12.; }
  let q = (c - round(c)) * S; let upright = abs(q.x) < abs(q.y); let near = min(abs(q.x), abs(q.y)) - lattice_u.b.x; if (near < o.d) { o.d = near; o.part = 0; if (upright) { o.across = q.x; o.along = p.y; o.piece = round(c.x); } else { o.across = q.y; o.along = p.x; o.piece = round(c.y) + 1000.; } } return o; }
// the whole pattern at a point p of its plane, z off its middle; H the height of its triangles
fn lattice_flat(p: vec3f, H: f32, pattern: i32) -> LatticeStick { if (pattern == 4) { var o = lattice_square(p.xy, H * 4. / 3.); o.d = lattice_deep(o.d, p.z, lattice_u.a.y); return o; }
  let c0 = p.x / H; let c2 = (-.5 * p.x + LS3 * .5 * p.y) / H; let i = floor(vec2f(c0, c2)); let f = vec2f(c0, c2) - i; let up = f.x + f.y >= 1.; let e = select(vec3f(f.x, 1. - f.x - f.y, f.y), vec3f(1. - f.x, f.x + f.y - 1., 1. - f.y), up);
  var o: LatticeStick; let c = vec3f(c0, c0 + c2, c2); let q = (c - round(c)) * H; let a = abs(q); var k = 0; if (a.y < a.x && a.y <= a.z) { k = 1; } else if (a.z < a.x) { k = 2; } var n = vec2f(1., 0.); if (k == 1) { n = vec2f(.5, LS3 * .5); } else if (k == 2) { n = vec2f(-.5, LS3 * .5); }
  o.d = lattice_deep(a[k] - lattice_u.b.x, p.z, lattice_u.a.y); o.across = q[k]; o.along = dot(p.xy, vec2f(-n.y, n.x)); o.piece = f32(k) * 1000. + round(c[k]); if (pattern == 5) { return o; }
  var s = lattice_slip(e, H, pattern); s.d = lattice_deep(s.d, p.z, lattice_u.a.z); if (s.d < o.d) { s.piece += 8. * (i.x * 33. + i.y * 2. + select(0., 1., up)); return s; } return o; }
fn lattice_frame(o0: LatticeStick, d: f32, along: f32, across: f32, side: f32) -> LatticeStick { var o = o0; if (d < o.d) { o.d = d; o.part = 2; o.piece = side; o.along = along; o.across = across; } return o; }
fn lattice_prof(form: i32, y: f32, top: f32) -> vec3f { let t = clamp(y / top, 0., 1.) * ${ROWS - 1}.; let i = min(i32(t), ${ROWS - 2}); let j = form * ${ROWS} + i; return mix(lattice_girth[j].xyz, lattice_girth[j + 1].xyz, t - f32(i)); }
fn lattice_round(p: vec3f, P: LatticePanel) -> LatticeStick { let form = i32(P.x.w); let top = P.s.y; let r = length(p.xy); var y = clamp(p.z, 0., top); var g = lattice_prof(form, y, top); let c = 1. / (1. + g.y * g.y); let out = r - g.x; let over = max(p.z - top, -p.z); let quick = max((abs(out) * sqrt(c) - lattice_u.c.y - .0005) * .8, over); var o: LatticeStick; if (quick > .004) { o.d = quick; return o; }
  y = clamp(p.z + out * g.y * c, 0., top); g = lattice_prof(form, y, top); let z = (r - g.x) / sqrt(1. + g.y * g.y); let turn = atan2(p.y, p.x) * g.x; o = lattice_flat(vec3f(turn, g.z * g.x, z), g.x * 6.2831853 / P.k.x, i32(P.s.w)); o.d = max(o.d, over); let edge = min(top - p.z, p.z); o = lattice_frame(o, max(lattice_deep(edge - lattice_u.b.z, z, lattice_u.c.y), over), turn, edge, 0.); o.d *= .72; return o; }
// a point of a panel's own space: x and y in its plane, z outwards
fn lattice_at(q: vec3f, P: LatticePanel) -> LatticeStick { let kind = i32(P.c.w); if (kind == 2) { return lattice_round(q, P); } let H = lattice_u.a.x * LS3 * .5 * P.n.w; var o = lattice_flat(vec3f(q.xy + P.s.xy, q.z), H, i32(P.s.w)); let h = lattice_u.c.y;
  if (kind == 1) { let e = P.s.xy - abs(q.xy); let up = e.x < e.y; return lattice_frame(o, lattice_deep(abs(min(e.x, e.y)) - lattice_u.b.z, q.z, h), select(q.x, q.y, up), min(e.x, e.y), select(0., 2., up) + select(0., 1., select(q.y, q.x, up) > 0.)); }
  let a = vec3f(dot(q.xy, LM0), dot(q.xy, LM1), dot(q.xy, LM2)); var k = 0; var m = LM0; if (a.y > a.x && a.y >= a.z) { k = 1; m = LM1; } else if (a.z > a.x) { k = 2; m = LM2; } let e = P.s.x - a[k]; return lattice_frame(o, lattice_deep(abs(e) - lattice_u.b.z, q.z, h), dot(q.xy, vec2f(-m.y, m.x)), e, f32(k)); }
fn lattice_trace(o: vec3f, d: vec3f, tmax: f32, any_: bool) -> LatticeHit { var g: LatticeHit; g.t = tmax; g.panel = -1; let h = lattice_u.c.y;
  for (var i = 0; i < i32(lattice_u.c.x); i++) { let ball = lattice_u.balls[i]; let oc = o - ball.xyz; let near = dot(oc, d); let q0 = near * near - dot(oc, oc) + ball.w * ball.w; if (q0 < 0.) { continue; } let q1 = sqrt(q0); if (q1 - near < 0. || -near - q1 > g.t) { continue; }
    let from_ = i32(lattice_u.ranges[i].x); let to_ = from_ + i32(lattice_u.ranges[i].y);
    for (var j = from_; j < to_; j++) { let P = lattice_panels[j]; let kind = i32(P.c.w); let y = cross(P.n.xyz, P.x.xyz); let v = o - P.c.xyz; let Z = P.s.z; let a = vec3f(dot(v, P.x.xyz), dot(v, y), dot(v, P.n.xyz)) / Z; let b = vec3f(dot(d, P.x.xyz), dot(d, y), dot(d, P.n.xyz)); var t0 = 0.; var t1 = g.t / Z; var into = vec3f(0.);
      if (kind == 2) { let A = max(dot(b.xy, b.xy), 1e-12); let B = dot(a.xy, b.xy); let R = P.s.x + h + .0007; let q = B * B - A * (dot(a.xy, a.xy) - R * R); if (q <= 0.) { continue; } let w = sqrt(q); let iz = 1. / select(b.z, 1e-9, abs(b.z) < 1e-9); let z0 = -a.z * iz; let z1 = (P.s.y - a.z) * iz; t0 = max(max((-B - w) / A, min(z0, z1)), 0.); t1 = min(t1, min((-B + w) / A, max(z0, z1))); if (t0 >= t1) { continue; } }
      else { let bc = dot(a, b); let reach = select(4. * P.s.x * P.s.x, dot(P.s.xy, P.s.xy), kind == 1); let wide = sqrt(reach) + 4. * h + 2. * lattice_u.b.z; if (dot(a, a) - bc * bc > wide * wide) { continue; } // then its box: two faces, its mitred sides, and a triangle's eased corners, all planes
        var miss = false; let planes = select(select(5, 8, P.k.w > 0.), 6, kind == 1);
        for (var p = 0; p < planes; p++) { var N = vec3f(0., 0., 1.); var D = h; if (p == 1) { N.z = -1.; } else if (p > 1 && kind == 1) { let up = p > 3; let s = select(1., -1., (p & 1) == 1); let k = select(P.k.x, P.k.y, up); N = select(vec3f(s, 0., -k), vec3f(0., s, -k), up); D = select(P.s.x, P.s.y, up) + select(-lattice_u.b.w, lattice_u.b.z, k == 0.); }
          else if (p > 1) { let w = (p - 2) % 3; var m = LM0; if (w == 1) { m = LM1; } else if (w == 2) { m = LM2; } if (p < 5) { N = vec3f(m, -P.k[w]); D = P.s.x - lattice_u.b.w; } else { N = vec3f(-m, -2. * P.k[w] - P.k.w / (2. * h)); D = 2. * P.s.x - .0006 - P.k.w * .5; } }
          let den = dot(N, b); let num = D - dot(N, a); if (abs(den) < 1e-9) { if (num < 0.) { miss = true; break; } } else if (den > 0.) { t1 = min(t1, num / den); } else if (num / den > t0) { t0 = num / den; into = N; } }
        if (miss || t0 >= t1) { continue; } }
      var t = t0; let steps = select(160, 130, kind == 2);
      for (var s = 0; s < steps; s++) { let e = lattice_at(a + b * t, P).d; if (e < LNEAR) { if (t * Z < g.t) { g.t = t * Z; g.panel = j; g.n = vec3f(0.); if (s == 0 && t > 1e-6 && abs(into.x) + abs(into.y) > .1) { let w = normalize(into); g.n = P.x.xyz * w.x + y * w.y + P.n.xyz * w.z; } } break; } t += max(e, LNEAR); if (t >= t1) { break; } }
      if (any_ && g.panel >= 0) { return g; } } } return g; }
fn lattice_blocks(o: vec3f, d: vec3f, tmax: f32) -> bool { return lattice_trace(o, d, tmax, true).panel >= 0; }
fn lattice_nearest(o: vec3f, d: vec3f, tmax: f32) -> LatticeHit { var g = lattice_trace(o, d, tmax, false); if (g.panel < 0) { return g; } let P = lattice_panels[g.panel]; let y = cross(P.n.xyz, P.x.xyz); let v = o + d * g.t - P.c.xyz; let q = vec3f(dot(v, P.x.xyz), dot(v, y), dot(v, P.n.xyz)) / P.s.z; let s = lattice_at(q, P); g.part = s.part; g.piece = s.piece; g.along = s.along; g.across = s.across; g.z = q.z;
  if (dot(g.n, g.n) < .5) { let k = vec2f(1.5e-5, 0.); let w = normalize(vec3f(lattice_at(q + k.xyy, P).d - lattice_at(q - k.xyy, P).d, lattice_at(q + k.yxy, P).d - lattice_at(q - k.yxy, P).d, lattice_at(q + k.yyx, P).d - lattice_at(q - k.yyx, P).d) + vec3f(0., 0., 1e-7)); g.n = P.x.xyz * w.x + y * w.y + P.n.xyz * w.z; } return g; }
`;
}
