// Seeded randomness and coherent noise. Nothing in Daedala reads the clock or Math.random: the same seed gives the same
// numbers on every machine and every run.

// mulberry32: small, fast, good enough for placement and jitter.
export function rng(seed = 0) {
  let a = (seed >>> 0) ^ 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A stable hash of integers to [0, 1): for per-element randomness that does not depend on processing order.
export function hash01(...ints) {
  let h = 0x811c9dc5;
  for (const v of ints) {
    h = Math.imul(h ^ (v | 0), 0x01000193);
    h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
  }
  return (h >>> 0) / 4294967296;
}

// Improved Perlin noise (Perlin 2002) with a permutation table shuffled by the seed. Returns roughly [-1, 1].
const noiseTables = new Map();
function perm(seed) {
  let p = noiseTables.get(seed);
  if (p) return p;
  const r = rng(seed), a = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  p = new Uint8Array(512);
  for (let i = 0; i < 512; i++) p[i] = a[i & 255];
  noiseTables.set(seed, p);
  return p;
}
const fade = t => t * t * t * (t * (t * 6 - 15) + 10);
const lerp = (t, a, b) => a + t * (b - a);
function grad(h, x, y, z) {
  const u = (h & 15) < 8 ? x : y, v = (h & 15) < 4 ? y : (h & 15) === 12 || (h & 15) === 14 ? x : z;
  return ((h & 1) ? -u : u) + ((h & 2) ? -v : v);
}
export function perlin3(x, y, z, seed = 0) {
  const p = perm(seed);
  const X = Math.floor(x) & 255, Y = Math.floor(y) & 255, Z = Math.floor(z) & 255;
  x -= Math.floor(x); y -= Math.floor(y); z -= Math.floor(z);
  const u = fade(x), v = fade(y), w = fade(z);
  const A = p[X] + Y, AA = p[A] + Z, AB = p[A + 1] + Z, B = p[X + 1] + Y, BA = p[B] + Z, BB = p[B + 1] + Z;
  return lerp(w,
    lerp(v, lerp(u, grad(p[AA], x, y, z), grad(p[BA], x - 1, y, z)), lerp(u, grad(p[AB], x, y - 1, z), grad(p[BB], x - 1, y - 1, z))),
    lerp(v, lerp(u, grad(p[AA + 1], x, y, z - 1), grad(p[BA + 1], x - 1, y, z - 1)), lerp(u, grad(p[AB + 1], x, y - 1, z - 1), grad(p[BB + 1], x - 1, y - 1, z - 1))));
}

// Fractal sum of octaves. Normalised so the result stays roughly within [-1, 1] whatever the octave count.
export function fbm3(x, y, z, { seed = 0, octaves = 4, lacunarity = 2, gain = 0.5 } = {}) {
  let sum = 0, amp = 1, norm = 0, f = 1;
  for (let o = 0; o < octaves; o++) {
    sum += amp * perlin3(x * f, y * f, z * f, (seed + o * 1013) | 0);
    norm += amp; amp *= gain; f *= lacunarity;
  }
  return sum / norm;
}

// Cellular (Worley) noise: distances from (x, y, z) to the nearest and second-nearest feature points, one per unit cell,
// placed at the cell's centre plus (random - 0.5) * jitter. Returns [d1, d2, id of the nearest cell]. d2 - d1 is 0 on the seams
// between cells and largest at their middles.
export function cellular3(x, y, z, jitter = 0.9, seed = 0) {
  const X = Math.floor(x), Y = Math.floor(y), Z = Math.floor(z);
  let d1 = Infinity, d2 = Infinity, id = 0;
  for (let i = X - 1; i <= X + 1; i++) for (let j = Y - 1; j <= Y + 1; j++) for (let k = Z - 1; k <= Z + 1; k++) {
    const fx = i + 0.5 + (hash01(seed, i, j, k, 1) - 0.5) * jitter, fy = j + 0.5 + (hash01(seed, i, j, k, 2) - 0.5) * jitter, fz = k + 0.5 + (hash01(seed, i, j, k, 3) - 0.5) * jitter;
    const d = Math.hypot(fx - x, fy - y, fz - z);
    if (d < d1) { d2 = d1; d1 = d; id = hash01(seed, i, j, k, 0); } else if (d < d2) d2 = d;
  }
  return [d1, d2, id];
}

// Periodic Perlin noise for seamless tiles: the lattice wraps every px cells along x and py along y, so the noise repeats
// exactly (perlinTile(x + px, y) = perlinTile(x, y)); z is free (a third dimension for variety or time). Roughly [-1, 1].
export function perlinTile(x, y, z, px, py, seed = 0) {
  const p = perm(seed), mx = v => ((v % px) + px) % px, my = v => ((v % py) + py) % py;
  const fx = Math.floor(x), fy = Math.floor(y), fz = Math.floor(z);
  const X = mx(fx) & 255, X1 = mx(fx + 1) & 255, Y = my(fy), Y1 = my(fy + 1), Z = fz & 255;
  x -= fx; y -= fy; z -= fz;
  const u = fade(x), v = fade(y), w = fade(z);
  const h = (i, j, k) => p[(p[(p[i] + j) & 255] + k) & 255];
  return lerp(w,
    lerp(v, lerp(u, grad(h(X, Y, Z), x, y, z), grad(h(X1, Y, Z), x - 1, y, z)), lerp(u, grad(h(X, Y1, Z), x, y - 1, z), grad(h(X1, Y1, Z), x - 1, y - 1, z))),
    lerp(v, lerp(u, grad(h(X, Y, Z + 1), x, y, z - 1), grad(h(X1, Y, Z + 1), x - 1, y, z - 1)), lerp(u, grad(h(X, Y1, Z + 1), x, y - 1, z - 1), grad(h(X1, Y1, Z + 1), x - 1, y - 1, z - 1))));
}

// Periodic cellular (Worley) noise: one feature point per cell of a px x py lattice that wraps. Returns [d1, d2, id] in cell
// units, as cellular3; d2 - d1 is 0 on the seams between cells.
export function cellularTile(x, y, px, py, jitter = 0.9, seed = 0) {
  const X = Math.floor(x), Y = Math.floor(y);
  let d1 = Infinity, d2 = Infinity, id = 0;
  for (let i = X - 2; i <= X + 2; i++) for (let j = Y - 2; j <= Y + 2; j++) {
    const wi = ((i % px) + px) % px, wj = ((j % py) + py) % py;
    const fx = i + 0.5 + (hash01(seed, wi, wj, 1) - 0.5) * jitter, fy = j + 0.5 + (hash01(seed, wi, wj, 2) - 0.5) * jitter;
    const d = Math.hypot(fx - x, fy - y);
    if (d < d1) { d2 = d1; d1 = d; id = hash01(seed, wi, wj, 0); } else if (d < d2) d2 = d;
  }
  return [d1, d2, id];
}
