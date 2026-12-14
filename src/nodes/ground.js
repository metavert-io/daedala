// Ground materials for a page's terrain (three.js TSL): photo textures whose tile never shows, materials blended by their
// own relief, patterns that fade to their average before they alias, categorical maps (land cover, biome codes) drawn with
// smooth edges instead of their grid's stair-steps, and a noise texture that is cheaper than noise maths and filters itself
// with distance.
//
// untiled(tex, uv, { seed, cells, grad }) -> { color: vec4, blend, offA, offB, grad }
//   A texture sampled so its repeat never shows (Quilez's technique 3): a smooth random field over the uvs picks one of
//   eight offsets of the texture per patch of about 1 / cells tiles; next to each patch boundary the two offsets are
//   blended over a band that follows the texture's own content (so the seam runs along its features, not straight).
//   grad: [ddx(uv), ddy(uv)] for textureSampleGrad (in a fragment shader: omit it for dFdx/dFdy of uv taken here, at the
//   call, which must be in uniform control flow; pass explicit ones inside branches or in compute, [vec2(0), vec2(0)] for
//   the top mip). level: a mip level instead of gradients (compute shaders, where three has no textureSampleGrad).
//   layer: the layer of an array texture (many materials in one texture and one sampler: WebGPU allows 16 a stage).
//   field: your own 0..1 patch field instead of the built-in value noise (a smoother noise you already have).
// untiledWith(tex, t) -> vec4: another texture through the same offsets and blend (a normal or ORM map for the colour's
//   sample t)
// heightBlend([{ weight, height }, ...], { depth = 0.2 }) -> [float]: weights for materials blended by their relief: where
//   two meet, the higher one's grains show through the lower (grass between stones, sand in a rock's cracks), over a band
//   of `depth` in height units; the weights sum to one and a layer with no weight stays at none.
// aaStep(edge, x, width?) -> float: a step from 0 to 1 at edge, box-filtered over the pixel's footprint (fwidth(x), or a
//   width given): an edge in a shader that never stair-steps or crawls.
// aaBand(x, lo, hi, width?) -> float: 1 between lo and hi, filtered the same way.
// aaSquare(x, duty, width?) -> float: a square wave of period 1 (1 for the first `duty` of each period), filtered: rows,
//   stripes and hedges that turn into their average share when finer than a pixel instead of shimmering.
// toMean(value, mean, footprint, size) -> value faded to its mean as the pixel's footprint grows past the feature's size.
// categoryWeights(codeAt(i, k), f, sets) -> { [name]: float }: for a grid of category codes (cell centres at whole grid
//   coordinates f), each set's bilinear share of the four cells round the point: 1 deep inside the set, 0 outside, smooth
//   across its edges. smoothEdge(weight, wobble = 0, width?) turns a share into a clean, antialiased edge (its 0.5 contour,
//   moved by a wobble so it runs organically rather than along the grid).
// noiseTexture({ size = 256, cells = 32, seed = 1 }) -> THREE.DataTexture: four independent channels of tileable gradient
//   noise (cells x cells lattice over the tile), mipmapped and repeating. noise4(tex, p, size, cells = 32) -> vec4 in about
//   [-1, 1], features `size` across. One sample gives four noises; mip-mapping fades each to its mean where it would be
//   finer than a pixel (no shimmer at a distance). Sample it in uniform control flow.
// valueNoise(p, seed) -> float 0..1: smooth value noise from an integer hash (no texture).
// flattenImage(rgba, size, { radius = size / 8 }) -> Uint8ClampedArray: a tileable photo texture (RGBA bytes, size x
//   size) with its slow brightness changes taken out (each pixel scaled by the image's mean luminance over its own
//   neighbourhood's, a wrapped box of radius pixels), its fine grain kept. A photo's blotches are what make a tile show
//   and what make untiled()'s patches differ; the page puts its own large-scale variety back with noise.
//   (Plain JavaScript; the page or a bake runs it once.)
// pavedGround({ stones, marks, density, press, rippleAmount, flat, sand, finish, ... }) -> { positionNode, normalNode,
//   colorNode, receivedShadowNode, uniforms, nodes }: ground with real relief close up: a tile of packed stones
//   (daedala/ground/stones), sand grain and wind ripples and the marks left on it (daedala/ground/marks), by parallax
//   occlusion in world space, self-shadowed toward the sun or a fire, its stones thinned by a density the caller gives,
//   faded to the stones' mean colour where they are smaller than a pixel (more in the section below).
// stoneTextures(tile), mapTexture(bytes, w, h, { repeat }), timeTexture(times, w, h), sampleMap(tex, { origin, size }, xz), stoneDensity({ base,
//   vary, thin, max }): the textures and fields pavedGround reads.
import * as THREE from 'three/webgpu';
import { Fn, Loop, If, Break, float, int, uint, vec2, vec3, vec4, floor, fract, sin, cos, mix, smoothstep, step, max, min, clamp, abs, dot, select, texture, dFdx, dFdy, fwidth, hash, pow, length, normalize, positionWorld, positionLocal, cameraPosition, normalWorld, transformNormalToView, mx_noise_float, uniform } from 'three/tsl';

const node = v => (typeof v === 'number' ? float(v) : v);

// ---- hashing and value noise (integer hash; the same numbers on every GPU)
const hashU = (ix, iz, seed) => {
  let h = uint(ix).mul(uint(0x27d4eb2d)).bitXor(uint(iz).mul(uint(0x165667b1))).bitXor(uint(seed).mul(uint(0x9e3779b1)));
  h = h.bitXor(h.shiftRight(uint(15))).mul(uint(0x85ebca6b));
  h = h.bitXor(h.shiftRight(uint(13))).mul(uint(0xc2b2ae35));
  return h.bitXor(h.shiftRight(uint(16)));
};
const hash01 = (ix, iz, seed) => float(hashU(ix, iz, seed).bitAnd(uint(0xffffff))).div(16777216);
// (2D gradient noise, unit gradients at the lattice, and its gradient worked out: vec3(value, d/dx, d/dy), the value
// within about +-0.7, as mx_noise_float's; one evaluation)
const gradNoiseD = (p, seed) => {
  const c = floor(p), f = fract(p), ix = int(c.x), iz = int(c.y);
  const g = (dx, dz) => { const h = hashU(ix.add(int(dx)), iz.add(int(dz)), seed); return normalize(vec2(float(h.bitAnd(uint(0xffff))), float(h.shiftRight(uint(16)))).div(65535).mul(2).sub(1).add(vec2(1e-4, 0))); };
  const ga = g(0, 0), gb = g(1, 0), gc = g(0, 1), gd = g(1, 1);
  const va = dot(ga, f), vb = dot(gb, f.sub(vec2(1, 0))), vc = dot(gc, f.sub(vec2(0, 1))), vd = dot(gd, f.sub(vec2(1, 1)));
  const u = f.mul(f).mul(f).mul(f.mul(f.mul(6).sub(15)).add(10)), du = f.mul(f).mul(30).mul(f.mul(f.sub(2)).add(1)), k = va.sub(vb).sub(vc).add(vd);
  const n = va.add(u.x.mul(vb.sub(va))).add(u.y.mul(vc.sub(va))).add(u.x.mul(u.y).mul(k));
  const d = ga.add(gb.sub(ga).mul(u.x)).add(gc.sub(ga).mul(u.y)).add(ga.sub(gb).sub(gc).add(gd).mul(u.x.mul(u.y))).add(du.mul(vec2(u.y, u.x).mul(k).add(vec2(vb, vc)).sub(va)));
  return vec3(n, d.x, d.y);
};
export const valueNoise = Fn(([p, seed]) => {
  const c = floor(p), f = fract(p), ix = int(c.x), iz = int(c.y), s = int(seed);
  const u = f.mul(f).mul(f.mul(-2).add(3));
  const a = hash01(ix, iz, s), b = hash01(ix.add(1), iz, s), c2 = hash01(ix, iz.add(1), s), d = hash01(ix.add(1), iz.add(1), s);
  return mix(mix(a, b, u.x), mix(c2, d, u.x), u.y);
});

// ---- textures without a visible tile
export function untiled(tex, uv, o = {}) {
  const cells = o.cells ?? 0.6, seed = o.seed ?? 0;
  const level = o.level ?? null, grad = level == null ? (o.grad ?? [dFdx(uv), dFdy(uv)]) : null, layer = o.layer ?? null;
  const tap = (t, q) => { let n = texture(t, q); if (layer != null) n = n.depth(node(layer)); return level == null ? n.grad(grad[0], grad[1]) : n.level(node(level)); };
  // (the patch field on a lattice turned off the texture's axes, so patches never line up with the tile's own square)
  const r = uv.mul(cells), k = o.field ?? valueNoise(vec2(r.x.mul(0.799).sub(r.y.mul(0.602)), r.x.mul(0.602).add(r.y.mul(0.799))), seed), l = k.mul(8), ia = floor(l), f = fract(l);
  // (offsets are fractions of the tile: whole tiles would change nothing on a repeating texture)
  const offA = sin(vec2(3, 7).mul(ia)), offB = sin(vec2(3, 7).mul(ia.add(1)));
  const a = tap(tex, uv.add(offA)), b = tap(tex, uv.add(offB));
  const blend = smoothstep(0.2, 0.8, f.sub(dot(a.rgb.sub(b.rgb), vec3(0.1))));
  return { color: mix(a, b, blend), blend, offA, offB, uv, tap };
}
export const untiledWith = (tex, t) => mix(t.tap(tex, t.uv.add(t.offA)), t.tap(tex, t.uv.add(t.offB)), t.blend);

// ---- materials blended by their relief
export function heightBlend(layers, { depth = 0.2 } = {}) {
  const d = node(depth);
  // (a layer with no weight is pushed far down: it neither shows nor sets the level the others are measured from)
  const on = layers.map(L => smoothstep(0, 0.02, node(L.weight)));
  const top = layers.map((L, i) => node(L.height).add(node(L.weight)).sub(float(1).sub(on[i]).mul(4)));
  let ma = top[0]; for (let i = 1; i < top.length; i++) ma = max(ma, top[i]);
  const b = top.map((t, i) => max(t.sub(ma).add(d), 0).mul(on[i]));
  let sum = b[0]; for (let i = 1; i < b.length; i++) sum = sum.add(b[i]);
  return b.map(v => v.div(max(sum, 1e-5)));
}

// ---- edges and patterns that never alias
const widthOf = (x, width) => (width != null ? node(width) : max(fwidth(x), 1e-6));
export const aaStep = (edge, x, width = null) => clamp(node(x).sub(node(edge)).div(widthOf(node(x), width)).add(0.5), 0, 1);
export const aaBand = (x, lo, hi, width = null) => { const w = widthOf(node(x), width); return aaStep(lo, x, w).sub(aaStep(hi, x, w)); };
// (the integral of the square wave, so a pixel's box over it is a difference of two)
const squareInt = (x, d) => floor(x).mul(d).add(min(fract(x), d));
export const aaSquare = (x, duty, width = null) => {
  const X = node(x), d = node(duty), w = max(widthOf(X, width), 1e-4);
  return clamp(squareInt(X.add(w.mul(0.5)), d).sub(squareInt(X.sub(w.mul(0.5)), d)).div(w), 0, 1);
};
export const toMean = (value, mean, footprint, size) => mix(value, mean, smoothstep(node(size).mul(0.5), node(size).mul(2), node(footprint)));

// ---- categorical grids with smooth edges
export function categoryWeights(codeAt, f, sets) {
  const i = floor(f.x), k = floor(f.y), u = f.x.sub(i), v = f.y.sub(k);
  const c = [codeAt(i, k), codeAt(i.add(1), k), codeAt(i, k.add(1)), codeAt(i.add(1), k.add(1))].map(q => q.round());
  const w = [float(1).sub(u).mul(float(1).sub(v)), u.mul(float(1).sub(v)), float(1).sub(u).mul(v), u.mul(v)];
  const isIn = (q, list) => { let s = q.equal(list[0]); for (let j = 1; j < list.length; j++) s = s.or(q.equal(list[j])); return select(s, float(1), float(0)); };
  const out = {};
  for (const [name, list] of Object.entries(sets)) { let s = float(0); for (let j = 0; j < 4; j++) s = s.add(w[j].mul(isIn(c[j], list))); out[name] = s; }
  return out;
}
export const smoothEdge = (weight, wobble = 0, width = null) => aaStep(0.5, node(weight).add(node(wobble)), width);

// ---- a noise texture
const mix32 = h => { h = Math.imul(h ^ (h >>> 16), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35); return (h ^ (h >>> 16)) >>> 0; };
export function noiseTexture({ size = 256, cells = 32, seed = 1 } = {}) {
  const data = new Uint8Array(size * size * 4), per = size / cells;
  const fade = t => t * t * t * (t * (t * 6 - 15) + 10);
  for (let ch = 0; ch < 4; ch++) {
    const g = new Float32Array(cells * cells * 2);
    for (let j = 0; j < cells * cells; j++) { const a = mix32(Math.imul(j + 1, 0x9e3779b1) ^ Math.imul(seed * 4 + ch + 1, 0x27d4eb2d)) / 4294967296 * Math.PI * 2; g[j * 2] = Math.cos(a); g[j * 2 + 1] = Math.sin(a); }
    const vals = new Float32Array(size * size); let lo = Infinity, hi = -Infinity, mean = 0;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const fx = (x + 0.5) / per, fy = (y + 0.5) / per, i0 = Math.floor(fx), j0 = Math.floor(fy), tx = fx - i0, ty = fy - j0;
      const dot = (di, dj) => { const j = ((j0 + dj) % cells) * cells + ((i0 + di) % cells); return g[j * 2] * (tx - di) + g[j * 2 + 1] * (ty - dj); };
      const u = fade(tx), v = fade(ty), n = (dot(0, 0) * (1 - u) + dot(1, 0) * u) * (1 - v) + (dot(0, 1) * (1 - u) + dot(1, 1) * u) * v;
      vals[y * size + x] = n; lo = Math.min(lo, n); hi = Math.max(hi, n); mean += n;
    }
    mean /= size * size;
    // (centred on its mean and scaled to fill the bytes: 0.5 is the mean, so a far, fully filtered sample reads 0)
    const s = 0.5 / Math.max(hi - mean, mean - lo, 1e-6);
    for (let j = 0; j < size * size; j++) data[j * 4 + ch] = Math.max(0, Math.min(255, Math.round((0.5 + (vals[j] - mean) * s) * 255)));
  }
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true;
  t.colorSpace = THREE.NoColorSpace; t.anisotropy = 4; t.needsUpdate = true;
  t.userData.cells = cells;
  return t;
}
export const noise4 = (tex, p, size, cells = tex.userData?.cells ?? 32) => texture(tex, p.div(node(size).mul(cells))).mul(2).sub(1);

// ---- flatten a tileable texture's slow changes (plain JavaScript)
export function flattenImage(rgba, size, { radius = Math.max(1, Math.round(size / 8)) } = {}) {
  const N = size, L = new Float64Array(N * N);
  for (let j = 0; j < N * N; j++) L[j] = 0.2126 * rgba[j * 4] + 0.7152 * rgba[j * 4 + 1] + 0.0722 * rgba[j * 4 + 2];
  // a wrapped box blur, rows then columns (running sums)
  const blur1 = (src, dst, stride, step) => {
    for (let r = 0; r < N; r++) {
      const base = r * stride; let s = 0;
      for (let k = -radius; k <= radius; k++) s += src[base + (((k % N) + N) % N) * step];
      for (let c = 0; c < N; c++) { dst[base + c * step] = s / (2 * radius + 1); s += src[base + ((c + radius + 1) % N) * step] - src[base + (((c - radius) % N) + N) % N * step]; }
    }
  };
  const a = new Float64Array(N * N), b = new Float64Array(N * N);
  blur1(L, a, N, 1); blur1(a, b, 1, N);
  let mean = 0; for (let j = 0; j < N * N; j++) mean += L[j]; mean /= N * N;
  const out = new Uint8ClampedArray(rgba.length);
  for (let j = 0; j < N * N; j++) { const f = mean / Math.max(b[j], 1); for (let c = 0; c < 3; c++) out[j * 4 + c] = rgba[j * 4 + c] * f; out[j * 4 + 3] = rgba[j * 4 + 3]; }
  return out;
}

// ---------------------------------------------------------------------------------------------------- paved ground
// Ground with real relief close up: a tile of packed stones (daedala/ground/stones), sand grain and wind ripples, and
// the marks left on it (daedala/ground/marks), found by marching the view ray down through that height field (parallax
// occlusion in world space, refined between its last two steps) and shadowed by marching up toward the key light (the
// sun, or a fire after dark). Further off its normals and colour come from the same field, and past where a stone is
// smaller than a pixel, from the stones' mean colour at the cover kept there.
//
// Two textures make it: the stone tile (R height, G rank, B hash, A grain) and its premultiplied albedo, wrapping; and
// optionally the marks map (R height change, G loose, B ash, A soot) over its rectangle. The caller says, per point:
//   density(S0) -> 0..1   the stones kept (a stone stays where its rank is under it): stoneDensity() helps build one
//   press(S0) -> 0..1     how far the stones stand (trodden ground presses them in; default 1 - 0.6 x loose)
//   rippleAmount(S0)      how much the wind's ripples show (default 0)
//   flat(xz) -> 0..1      where the ground is smooth and bare (under a tent's floor): no relief there
//   sand(S) -> colour     the matrix's colour (linear) before its grain, ripples and the stones' shade (S.grit(c) adds
//                         the odd dark and pale grain); finish(colour, S) -> colour: anything drawn over it all
//   stone(colour, S)      the stones' colour (linear) changed by place (S.stoneHash: 0..1, each stone's own), e.g. the
//                         pale undersides of stones turned over on trodden ground
//   tintChroma (1)        how much of each repeat's random tint is colour rather than value (0: value alone)
//   shadow.bias (0, m)    lifts the stones' self-shadow test: no dashed acne where the march lands a hair inside a stone
//   distant               the relief past the march, as shading, so nothing changes where the march fades out:
//                         { ripples (true: the march's own amount; false; or S0 => amount), undulate (S0 => 0..1: where
//                         the ground has hummocks and scours too small for its mesh; none without it), undulation
//                         ([[size m, height m]...]: two octaves, 0.77 m at 6 mm and 0.32 m at 2.5 mm), fade ([60, 140] m) }.
//                         The ripples' slope is exact and fades where a ripple is narrower than about two pixels, the sand's
//                         ripple shade going to its mean there; the stones' and ripples' shadows toward the light carry on
//                         by the march's own test, the ripples' as their mean where they are too fine to draw
// S0 = { xz, P, dist, V, loose, ash, soot, flat }: the mesh's point (marks sampled there); S = S0 + { at (where the ray
// landed), height, shadow, grain, tone, stone, kept, ripple, grit }.
//
//   const g = pavedGround({ stones, marks, density, press, rippleAmount, flat, sand, finish, ...settings })
//   material.positionNode = g.positionNode; material.normalNode = g.normalNode; material.colorNode = g.colorNode;
//   material.receivedShadowNode = g.receivedShadowNode;  g.uniforms: { enabled, wind, lightDir, lightPoint, pointLight }
//   stones: { data, albedo (textures: stoneTextures(tile)), tile, height, grain, size, cover (coverTable(tile)), mean, turn,
//     occlusion (true when the tile was made with stoneTile's occlusion: its B is then how open each texel is, and the ground
//     is darkened by `occlusion` (0.6) times its shade, with the stone that casts it) }
//   marks:  { texture (mapTexture(m.data, m.nx, m.nz)), origin, size: [w, d], step, time?, now? } or null; time
//           (timeTexture(m.time, m.nx, m.nz)) and now (a node: the story time, s) show only the marks made by now
// The mesh is drawn in world space (no transform); it is lifted by `top - offset - 0.55 x grain` close up, so the sand
// between the stones lies where the mesh would be.
//
// stoneTextures(tile) -> { data, albedo }: the tile's two textures (repeating, mipmapped, linear data)
// mapTexture(bytes, w, h, { repeat }) -> THREE.DataTexture: an RGBA map for these (mipmapped, linear data)
// timeTexture(times, w, h) -> THREE.DataTexture: a marks map's first-marked times, nearest
// sampleMap(tex, { origin, size }, xz) -> vec4: a map over a square or rectangle (size: a length or [w, d]), 0 off it
// stoneDensity({ base, vary: [[noise 0..1, amount]...], thin: [[mask 0..1, k]...], max }) -> float: a density that varies
//   at every scale (each noise moves it by amount x (noise - 0.5)) and thins where masks say (x (1 - k x mask))
const toColor = c => (c?.isColor ? c : new THREE.Color(c));
export function mapTexture(bytes, w, h, { repeat = false, anisotropy = 8 } = {}) {
  const t = new THREE.DataTexture(bytes, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.anisotropy = anisotropy; t.colorSpace = THREE.NoColorSpace; t.needsUpdate = true;
  return t;
}
// timeTexture(times, w, h) -> THREE.DataTexture: a marks map's times (createMarks({ time: true }).bake().time), one float a
// cell, read nearest (a cell's time is not blended with its neighbour's)
export function timeTexture(times, w, h) {
  const t = new THREE.DataTexture(times instanceof Float32Array ? times : Float32Array.from(times), w, h, THREE.RedFormat, THREE.FloatType);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; t.magFilter = t.minFilter = THREE.NearestFilter; t.generateMipmaps = false; t.colorSpace = THREE.NoColorSpace; t.needsUpdate = true;
  return t;
}
export const stoneTextures = tile => ({ data: mapTexture(tile.data, tile.size, tile.size, { repeat: true }), albedo: mapTexture(tile.albedo, tile.size, tile.size, { repeat: true }) });
// (1 inside the unit square, 0 outside: step products, so a map's edge is where its texels end)
const inside = uv => step(0, uv.x).mul(step(0, uv.y)).mul(step(uv.x, 1)).mul(step(uv.y, 1));
export function sampleMap(tex, { origin, size }, xz) {
  const sz = Array.isArray(size) ? vec2(size[0], size[1]) : size;
  const uv = xz.sub(vec2(origin[0], origin[1])).div(sz);
  return texture(tex, uv.clamp(0, 1)).mul(inside(uv));
}
export function stoneDensity({ base, vary = [], thin = [], max: cap = 0.98 }) {
  let d = node(base);
  for (const [n, k] of vary) d = d.add(node(n).sub(0.5).mul(k));
  for (const [m, k] of thin) d = d.mul(float(1).sub(k === 1 ? node(m) : node(m).mul(k)));
  return d.clamp(0, cap);
}

export const PAVED_DEFAULTS = Object.freeze({
  offset: 0.013, top: 0.046, ripple: 0.0035, near: [4.5, 7.5], steps: [24, 14], closeUnder: 2.5, slant: 0.06,
  shadow: Object.freeze({ rises: [0.002, 0.005, 0.0095, 0.016, 0.026], soft: [0.45, 0.0012], strength: 0.92, above: 0.015, least: 0.05, bias: 0 }),
  normals: Object.freeze({ fade: [12, 35], least: 0.0022, footprint: 0.8, marks: 0.009 }),
  ripples: Object.freeze({ wavelength: 0.075, wander: 0.9, swing: 2.2, skew: 0.65, shade: 0.06 }),
  grain: Object.freeze({ shade: 0.14, base: 0.93 }), keep: 0.015, cavity: 0.5, blur: 6, tint: [0.16, 0.92], toneScale: 2.1, toneLift: 0.08,
  far: Object.freeze({ fade: [5, 16], mean: 1.05, cover: 0.9 }),
  colours: Object.freeze({ ash: '#a9a49c', ashDark: '#5f5b56', soot: '#1c1916' }), ashNoise: 14, occlusion: 0.6,
  distant: Object.freeze({ fade: [60, 140], undulation: [[0.77, 0.006], [0.32, 0.0025]] }),
});
export function pavedGround(o = {}) {
  const D = PAVED_DEFAULTS, S = o.stones;
  if (!S?.data?.isTexture || !S?.albedo?.isTexture) throw new Error('pavedGround: stones needs data and albedo textures (stoneTextures(tile))');
  for (const k of ['tile', 'height', 'grain', 'size']) if (!(typeof S[k] === 'number' && S[k] > 0 && Number.isFinite(S[k]))) throw new Error(`pavedGround: stones.${k} must be a positive number, got ${S[k]}`);
  if (!Array.isArray(S.cover) || S.cover.length < 2 || S.cover.length > 1025 || !S.cover.every(Number.isFinite)) throw new Error('pavedGround: stones.cover must be a cover table (coverTable(tile): 2 to 1025 numbers)');
  if (!Array.isArray(S.mean) || S.mean.length !== 3 || !S.mean.every(Number.isFinite)) throw new Error('pavedGround: stones.mean must be the stones\' mean colour [r, g, b] (linear)');
  if (typeof o.density !== 'function' || typeof o.sand !== 'function') throw new Error('pavedGround: density(S0) and sand(S) are required functions');
  const Mk = o.marks ?? null;
  if (Mk && (!Mk.texture?.isTexture || !Array.isArray(Mk.origin) || !Array.isArray(Mk.size) || !(Mk.step > 0))) throw new Error('pavedGround: marks needs { texture, origin: [x, z], size: [w, d], step }');
  if (Mk?.time && (!Mk.time.isTexture || !Mk.now?.isNode)) throw new Error('pavedGround: marks.time needs a texture (timeTexture(m.time, m.nx, m.nz)) and marks.now a node (the story time, s)');
  if (o.distant != null) {
    const d = o.distant, num = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
    if (typeof d !== 'object' || Array.isArray(d)) throw new Error('pavedGround: distant must be an object { ripples, undulate, undulation, fade }');
    if (d.ripples != null && typeof d.ripples !== 'boolean' && typeof d.ripples !== 'function') throw new Error('pavedGround: distant.ripples must be true, false or a function S0 => amount');
    if (d.undulate != null && typeof d.undulate !== 'function') throw new Error('pavedGround: distant.undulate must be a function S0 => 0..1');
    if (d.undulation != null && !(Array.isArray(d.undulation) && d.undulation.length >= 1 && d.undulation.length <= 4 && d.undulation.every(u => Array.isArray(u) && u.length === 2 && num(u[0], 0.01, 100) && num(u[1], 0, 1)))) throw new Error('pavedGround: distant.undulation must be 1 to 4 octaves [size (0.01 to 100 m), height (0 to 1 m)]');
    if (d.fade != null && !(Array.isArray(d.fade) && d.fade.length === 2 && num(d.fade[0], 0, 1e5) && num(d.fade[1], 0, 1e5) && d.fade[0] < d.fade[1])) throw new Error('pavedGround: distant.fade must be [from, to] m, from < to');
  }
  const offset = o.offset ?? D.offset, top = o.top ?? D.top, RIP = o.ripple ?? D.ripple, [n0, n1] = o.near ?? D.near, [stepsClose, stepsFar] = o.steps ?? D.steps;
  const closeUnder = o.closeUnder ?? D.closeUnder, slant = o.slant ?? D.slant;
  const SH = { ...D.shadow, ...(o.shadow ?? {}) }, NM = { ...D.normals, ...(o.normals ?? {}) }, RP = { ...D.ripples, ...(o.ripples ?? {}) }, GN = { ...D.grain, ...(o.grain ?? {}) }, FAR = { ...D.far, ...(o.far ?? {}) };
  const CL = { ...D.colours, ...(o.colours ?? {}) }, ashC = toColor(CL.ash), ashDarkC = toColor(CL.ashDark), sootC = toColor(CL.soot);
  const keepW = o.keep ?? D.keep, cavity = o.cavity ?? D.cavity, blur = o.blur ?? D.blur, [tintK, tintB] = o.tint ?? D.tint, toneScale = o.toneScale ?? D.toneScale, toneLift = o.toneLift ?? D.toneLift;
  const HS = S.height, GR = S.grain, LIFT = top - offset - GR * 0.55;
  const U = {
    enabled: o.uniforms?.enabled ?? uniform(1), wind: o.uniforms?.wind ?? uniform(new THREE.Vector2(0, 1)),
    lightDir: o.uniforms?.lightDir ?? uniform(new THREE.Vector3(0, 1, 0)), lightPoint: o.uniforms?.lightPoint ?? uniform(new THREE.Vector3(0, 1, 0)), pointLight: o.uniforms?.pointLight ?? uniform(0),
  };
  const turn = S.turn ?? 0.37, rotC = Math.cos(turn), rotS = Math.sin(turn);
  const tileUV = xz => vec2(xz.x.mul(rotC).sub(xz.y.mul(rotS)), xz.x.mul(rotS).add(xz.y.mul(rotC))).div(S.tile);
  const marksUV = Mk ? (xz => xz.sub(vec2(Mk.origin[0], Mk.origin[1])).div(vec2(Mk.size[0], Mk.size[1]))) : null;
  const camD = p => length(p.sub(cameraPosition));
  // (wind ripples: crests across the wind, a gentle stoss and a steep lee, their lines wandering)
  const ripple = xz => { const ph = dot(xz, U.wind).div(RP.wavelength).add(mx_noise_float(vec3(xz.x.mul(RP.wander), 1.3, xz.y.mul(RP.wander))).mul(RP.swing)), q = ph.mul(6.2832); return sin(q.add(sin(q).mul(RP.skew))).mul(0.5).add(0.5); };
  // ---- close up the mesh is lifted so the sand between the stones lies on it; it fades with the relief
  let lift = float(LIFT).mul(float(1).sub(smoothstep(n0, n1, camD(positionLocal)))).mul(U.enabled);
  if (o.flat) lift = lift.mul(float(1).sub(o.flat(positionLocal.xz)));
  const positionNode = positionLocal.add(vec3(0, lift, 0));
  const P = positionWorld, xz0 = P.xz, dist = camD(P), V = normalize(P.sub(cameraPosition));
  // ---- what the marks say at the mesh's point (constant over the few centimetres the march travels)
  let cuv0 = null, loose = float(0), ash = float(0), soot = float(0);
  // (with marks.time and marks.now: only what has been made by now, by the time the mesh's point was first marked)
  let made = float(1);
  if (Mk) {
    cuv0 = marksUV(xz0); const cIn = inside(cuv0), Cm = texture(Mk.texture, cuv0.clamp(0, 1));
    if (Mk.time) made = step(texture(Mk.time, cuv0.clamp(0, 1)).r, Mk.now).toVar();
    loose = Cm.g.mul(cIn).mul(made); ash = Cm.b.mul(cIn); soot = Cm.a.mul(cIn);
  }
  const flat0 = o.flat ? o.flat(xz0).toVar() : null;
  const S0 = { xz: xz0, P, dist, V, loose, ash, soot, flat: flat0 ?? float(0) };
  const dens = o.density(S0).toVar();
  const press = (o.press ? o.press(S0) : float(1).sub(loose.mul(0.6))).toVar();
  const ripAmt = (o.rippleAmount ? o.rippleAmount(S0) : float(0)).toVar();
  let kk = float(1).sub(smoothstep(n0, n1, dist)).mul(U.enabled);
  if (flat0) kk = kk.mul(float(1).sub(flat0));
  const k = kk.toVar();
  // (the textures' gradients, taken here in uniform control flow, for every sample the marches take)
  const uv0 = tileUV(xz0), gx = dFdx(uv0), gy = dFdy(uv0), cgx = Mk ? dFdx(cuv0) : null, cgy = Mk ? dFdy(cuv0) : null;
  // the field in two parts: the fine one (stones, grain, ripples: the tile) and the marks (their map)
  const fineAt = xz => {
    const T = texture(S.data, tileUV(xz)).grad(gx, gy), kept = float(1).sub(smoothstep(dens.sub(keepW), dens.add(keepW), T.g));
    return T.a.mul(GR).add(ripple(xz).mul(RIP).mul(ripAmt)).add(T.r.mul(HS).mul(kept).mul(press));
  };
  const marksAt = xz => { const cu = marksUV(xz); return texture(Mk.texture, cu.clamp(0, 1)).grad(cgx, cgy).r.sub(128 / 255).mul(255 * Mk.step).mul(inside(cu)).mul(made); };
  const hAt = Mk ? (xz => float(offset).add(marksAt(xz)).add(fineAt(xz))) : (xz => float(offset).add(fineAt(xz)));
  // ---- the march along the view ray down through the field; the first crossing, refined between the last two steps
  const pom = Fn(() => {
    const pom = vec4(xz0.x, xz0.y, hAt(xz0), 1).toVar();
    If(k.greaterThan(0.002), () => {
      // (more steps close to the eye, where a stone's side would show the slices)
      const dir = V.xz.div(max(V.y.negate(), slant)).mul(k), N = select(dist.lessThan(closeUnder), stepsClose, stepsFar), ds = float(top).div(float(N));
      const sPrev = float(0).toVar(), dPrev = float(top).sub(pom.z).toVar();
      Loop({ start: 1, end: N.add(1), type: 'int', condition: '<', name: 'i' }, ({ i }) => {
        const sI = float(i).mul(ds), x = xz0.add(dir.mul(sI)), d = float(top).sub(hAt(x));
        If(sI.greaterThanEqual(d), () => {
          const f0 = sPrev.sub(dPrev), f1 = sI.sub(d), t = f0.div(f0.sub(f1).min(-1e-6)).clamp(0, 1), sh = mix(sPrev, sI, t);
          pom.assign(vec4(xz0.add(dir.mul(sh)), float(top).sub(sh), 1)); Break();
        });
        sPrev.assign(sI); dPrev.assign(d);
      });
      // ---- the stones' shadows toward the key light: march up toward it, the nearest occluder's penumbra
      const Lw = normalize(mix(U.lightDir, U.lightPoint.sub(P), U.pointLight));
      If(Lw.y.greaterThan(SH.above), () => {
        const run = Lw.xz.div(max(Lw.y, SH.least)), occ = float(0).toVar();
        for (const rise of SH.rises) {
          const hh = hAt(pom.xy.add(run.mul(rise)));
          occ.assign(max(occ, hh.sub(pom.z.add(SH.bias ? rise + SH.bias : rise)).div(rise * SH.soft[0] + SH.soft[1])));
        }
        pom.w.assign(float(1).sub(occ.clamp(0, 1).mul(k).mul(SH.strength)));
      });
    });
    return pom;
  })().toVar('pom');
  const xz = pom.xy, h = pom.z;
  // ---- the surface where the ray landed: its slope from the field (fading out far off, where it would only shimmer)
  const fp = length(fwidth(xz0)), e = max(NM.least, fp.mul(NM.footprint)), nf = float(1).sub(smoothstep(NM.fade[0], NM.fade[1], dist));
  // (with `distant` the ripples leave the field's slope past the march, and come back below exact and filtered)
  const DS = o.distant ?? null, nearOnly = DS ? float(1).sub(smoothstep(n0, n1, dist)) : null;
  const stonesAt = q => { const T = texture(S.data, tileUV(q)).grad(gx, gy), kp = float(1).sub(smoothstep(dens.sub(keepW), dens.add(keepW), T.g)); return T.a.mul(GR).add(T.r.mul(HS).mul(kp).mul(press)); };
  // (fineN in fineAt's order, so that within `near` it is fineAt to the bit)
  const fineN = DS && DS.ripples !== false ? (q => { const T = texture(S.data, tileUV(q)).grad(gx, gy), kp = float(1).sub(smoothstep(dens.sub(keepW), dens.add(keepW), T.g)); return T.a.mul(GR).add(ripple(q).mul(RIP).mul(ripAmt).mul(nearOnly)).add(T.r.mul(HS).mul(kp).mul(press)); }) : fineAt;
  const f0 = fineN(xz), fx = fineN(xz.add(vec2(e, 0))).sub(f0).div(e), fz = fineN(xz.add(vec2(0, e))).sub(f0).div(e);
  let tilt;
  if (Mk) {
    // (the marks are a map of their own cell: their slope by central differences about a cell apart, so their outlines are
    // smooth curves rather than the cells' steps)
    const em = NM.marks, mx = marksAt(xz.add(vec2(em, 0))).sub(marksAt(xz.sub(vec2(em, 0)))).div(2 * em), mz = marksAt(xz.add(vec2(0, em))).sub(marksAt(xz.sub(vec2(0, em)))).div(2 * em);
    tilt = vec3(fx.add(mx).negate(), 0, fz.add(mz).negate());
  } else tilt = vec3(fx.negate(), 0, fz.negate());
  let tiltAll = tilt.mul(nf), farShadow = null, resolved = null;
  if (DS) {
    const DF = DS.fade ?? D.distant.fade, fd = float(1).sub(smoothstep(DF[0], DF[1], dist)), beyond = smoothstep(n0, n1, dist);
    const on = flat0 ? U.enabled.mul(float(1).sub(flat0)) : U.enabled, reach = beyond.mul(fd).mul(on).toVar();
    const rippling = DS.ripples !== false, rq = q => sin(q.add(sin(q).mul(RP.skew))).mul(0.5).add(0.5);
    const phase = q => dot(q, U.wind).div(RP.wavelength).add(mx_noise_float(vec3(q.x.mul(RP.wander), 1.3, q.y.mul(RP.wander))).mul(RP.swing));
    // (the ripples' phase here and how fine they are on screen, in uniform control flow: fwidth needs it)
    // (and the phase's gradient in the world from its screen derivatives and the point's: the phase changes over metres,
    // so a pixel's difference is exact enough, and costs nothing more; the wind's where the two are parallel, at the horizon)
    const p0 = rippling ? phase(xz0).toVar() : null, H = rippling ? (DS.ripples === true || DS.ripples == null ? ripAmt : node(DS.ripples(S0))).mul(RIP).toVar() : null;
    let gp = null;
    if (rippling) {
      const px = dFdx(p0), py = dFdy(p0), a = dFdx(xz0), b = dFdy(xz0), det = a.x.mul(b.y).sub(a.y.mul(b.x));
      resolved = float(1).sub(smoothstep(0.22, 0.55, abs(px).add(abs(py)))).toVar();
      gp = select(abs(det).greaterThan(1e-12), vec2(px.mul(b.y).sub(py.mul(a.y)), a.x.mul(py).sub(b.x.mul(px))).div(det), U.wind.div(RP.wavelength)).toVar();
    }
    const Lw = normalize(mix(U.lightDir, U.lightPoint.sub(P), U.pointLight)), run = Lw.xz.div(max(Lw.y, SH.least));
    // past the march, and only where it reaches (x, z: the ripples' slope; y: the shadow left)
    const far = Fn(() => {
      const out = vec3(0, 1, 0).toVar();
      If(reach.greaterThan(0.0005), () => {
        // the ripples: height RIP x amount x r(q), r(q) = sin(q + skew sin q) / 2 + 1/2 with q = 2 pi phase, so their
        // slope is r'(q) 2 pi grad(phase); faded in over `near`, out over the distant fade, and where a ripple is narrower
        // than about two pixels
        let qr = null, dq = null;
        if (rippling) {
          qr = p0.mul(6.2832);
          const dr = cos(qr.add(sin(qr).mul(RP.skew))).mul(cos(qr).mul(RP.skew).add(1)).mul(0.5 * 6.2832), sr = gp.mul(dr).mul(H).mul(resolved).mul(reach);
          out.x.assign(sr.x); out.z.assign(sr.y); dq = dot(gp, run).mul(6.2832);
        }
        // the shadows toward the key light, by the march's own test (the same rises, softness and strength) on the stones
        // as this mip level has them and the ripples by their phase (straight over the few centimetres it looks); the
        // marks' are left to the march (they lie close by)
        If(Lw.y.greaterThan(SH.above), () => {
          const F0 = stonesAt(xz0), rel = SH.rises.map(rise => stonesAt(xz0.add(run.mul(rise))).sub(F0).sub(SH.bias ? rise + SH.bias : rise));
          const occAt = q => {
            const r0 = q ? rq(q) : null; let occ = float(0);
            SH.rises.forEach((rise, i) => { occ = max(occ, (q ? rel[i].add(H.mul(rq(q.add(dq.mul(rise))).sub(r0))) : rel[i]).div(rise * SH.soft[0] + SH.soft[1])); });
            return occ.clamp(0, 1);
          };
          const occ = (rippling ? occAt(qr) : occAt(null)).toVar();
          // (where the ripples are too fine to draw, the mean over a ripple, at 8 phases fixed in it: the mean does not then
          // follow the ripples it stands for; a low light shades only a narrow band of a ripple's phases, which fewer miss)
          if (rippling) If(resolved.lessThan(0.999), () => { const M = 8; let mean = float(0); for (let j = 0; j < M; j++) mean = mean.add(occAt(float(6.2832 * j / M))); occ.assign(mix(mean.div(M), occ, resolved)); });
          out.y.assign(float(1).sub(occ.mul(SH.strength).mul(reach)));
        });
      });
      return out;
    })().toVar();
    farShadow = far.y;
    // the undulation: hummocks and scours the mesh is too coarse for, each octave [size (m), height (m)] a gradient noise
    // with its slope worked out, each faded where it would be finer than about three pixels
    let su = vec2(0, 0);
    if (DS.undulate) {
      (DS.undulation ?? D.distant.undulation).forEach(([size, ht], i) => {
        const g = gradNoiseD(xz0.div(size), 101 + i);
        su = su.add(vec2(g.y, g.z).mul(ht / size).mul(float(1).sub(smoothstep(0.3, 0.7, fp.div(size)))));
      });
      su = su.mul(node(DS.undulate(S0))).mul(fd).mul(on);
    }
    tiltAll = tiltAll.add(vec3(far.x.add(su.x).negate(), 0, far.z.add(su.y).negate()));
  }
  const nW = normalize(normalWorld.add(tiltAll));
  // ---- its colour: the stone there (the albedo tile: premultiplied, so a mip level is its stones' mean) or the sand,
  // faded to their mean where a stone is smaller than a pixel
  const T = texture(S.data, tileUV(xz)).grad(gx, gy), Ta = texture(S.albedo, tileUV(xz)).grad(gx, gy), Tb = texture(S.data, tileUV(xz)).grad(gx.mul(blur), gy.mul(blur));
  const kept = float(1).sub(smoothstep(dens.sub(keepW), dens.add(keepW), T.g)), stone = T.r.mul(kept).mul(press);
  // (each repeat of the tile a little differently tinted, so no two neighbouring patches of stones match)
  const tileId = floor(tileUV(xz)), tint0 = vec3(hash(tileId.dot(vec2(1, 157))), hash(tileId.dot(vec2(7, 311))), hash(tileId.dot(vec2(13, 59)))).mul(tintK).add(tintB);
  // (tintChroma below 1 keeps the repeats' tints nearer a change of value alone: no repeat cast blue or lilac)
  const tc = o.tintChroma ?? 1, tint = tc === 1 ? tint0 : mix(vec3(tint0.x.add(tint0.y).add(tint0.z).div(3)), tint0, tc);
  const grain = T.a, tone = mx_noise_float(vec3(xz.x.mul(toneScale), 5.3, xz.y.mul(toneScale))).mul(0.5).add(0.5);
  let stoneLin = pow(Ta.rgb.div(max(Ta.a, 0.004)), vec3(2.2)).mul(tint).mul(mix(1, 1 + toneLift, smoothstep(0.65, 0.85, tone)));
  const grit = c => c.mul(float(1).sub(smoothstep(0.82, 0.95, grain).mul(0.28)).add(smoothstep(0.16, 0.05, grain).mul(0.18)));
  // (a value of each stone's own, from its rank's bits, for a caller to vary stones by: which are turned over, say)
  const stoneHash = fract(T.g.mul(255 * 0.6180339887));
  const SX = { ...S0, at: xz, height: h, shadow: pom.w, grain, tone, stone, kept, ripple: ripple(xz), grit, density: dens, press, rippleAmount: ripAmt, relief: k, stoneHash };
  if (o.stone) stoneLin = o.stone(stoneLin, SX);
  let sand = o.sand(SX);
  sand = sand.mul(grain.mul(GN.shade).add(GN.base)).mul((resolved ? mix(float(0.5), ripple(xz), resolved) : ripple(xz)).mul(RP.shade).mul(ripAmt).add(1 - RP.shade / 2));
  // (the sand round a stone's foot in its shade: the blurred height above this point's)
  const cav = Tb.r.mul(kept).sub(stone).clamp(0, 1);
  sand = sand.mul(float(1).sub(cav.mul(cavity)));
  let col = mix(sand, stoneLin, Ta.a.mul(kept).mul(smoothstep(0.0, 0.06, stone).mul(0.6).add(0.4)));
  const cover = S.cover, nC = cover.length - 1;
  const covAt = d => { const x = d.clamp(0, 1).mul(nC), i = floor(x), f = x.sub(i); let lo = float(cover[0]), hi = float(cover[1]); for (let q = 1; q < nC; q++) { lo = select(i.greaterThanEqual(q), float(cover[q]), lo); hi = select(i.greaterThanEqual(q), float(cover[q + 1]), hi); } return mix(lo, hi, f); };
  const meanCol = mix(sand, vec3(...S.mean).mul(FAR.mean), covAt(dens).mul(FAR.cover));
  const fpA = abs(dFdx(xz0).x.mul(dFdy(xz0).y).sub(dFdx(xz0).y.mul(dFdy(xz0).x))).sqrt();
  col = mix(col, meanCol, smoothstep(FAR.fade[0], FAR.fade[1], fpA.mul(S.size / S.tile)));
  // (the tile's occlusion, when it has one: the sand at a stone's foot and its lower flanks in their shade, fading with
  // the stone where the density thins it; mip-filtered far off)
  if (S.occlusion) col = col.mul(float(1).sub(float(1).sub(T.b).mul(kept).mul(o.occlusion ?? D.occlusion)));
  // the marks' ash and soot
  if (Mk) {
    col = mix(col, mix(ashC, ashDarkC, mx_noise_float(vec3(xz.x.mul(o.ashNoise ?? D.ashNoise), 2.2, xz.y.mul(o.ashNoise ?? D.ashNoise))).mul(0.5).add(0.5).mul(0.6)), ash.mul(0.92));
    col = mix(col, sootC, soot.mul(0.85).mul(float(1).sub(ash.mul(0.4))));
  }
  if (o.finish) col = o.finish(col, SX);
  return {
    positionNode, colorNode: col, normalNode: transformNormalToView(nW), receivedShadowNode: Fn(([shadow]) => (farShadow ? shadow.mul(pom.w).mul(farShadow) : shadow.mul(pom.w))), uniforms: U,
    nodes: { pom, at: xz, height: h, shadow: pom.w, density: dens, press, rippleAmount: ripAmt, relief: k, normal: nW, stone, kept, grain, tone, farShadow, resolved },
  };
}
