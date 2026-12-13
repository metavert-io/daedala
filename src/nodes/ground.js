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
import * as THREE from 'three/webgpu';
import { Fn, float, int, uint, vec2, vec3, vec4, floor, fract, sin, mix, smoothstep, max, min, clamp, abs, dot, select, texture, dFdx, dFdy, fwidth } from 'three/tsl';

const node = v => (typeof v === 'number' ? float(v) : v);

// ---- hashing and value noise (integer hash; the same numbers on every GPU)
const hashU = (ix, iz, seed) => {
  let h = uint(ix).mul(uint(0x27d4eb2d)).bitXor(uint(iz).mul(uint(0x165667b1))).bitXor(uint(seed).mul(uint(0x9e3779b1)));
  h = h.bitXor(h.shiftRight(uint(15))).mul(uint(0x85ebca6b));
  h = h.bitXor(h.shiftRight(uint(13))).mul(uint(0xc2b2ae35));
  return h.bitXor(h.shiftRight(uint(16)));
};
const hash01 = (ix, iz, seed) => float(hashU(ix, iz, seed).bitAnd(uint(0xffffff))).div(16777216);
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
