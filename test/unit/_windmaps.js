// A wind sea's maps on the CPU, for the tests: the texels createWindWaves's assemble pass writes (256 a side, choppiness 1), by an inverse
// FFT written apart from the solver's and from solvers/windlift.js's, and the sampler's reading between them.
const N = 256;

function fft(re, im, o, st) {
  for (let i = 1, j = 0; i < N; i++) { let b = N >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { const p = o + i * st, q = o + j * st; [re[p], re[q]] = [re[q], re[p]]; [im[p], im[q]] = [im[q], im[p]]; } }
  for (let L = 2; L <= N; L <<= 1) for (let i = 0; i < N; i += L) for (let k = 0; k < L / 2; k++) {
    const c = Math.cos(2 * Math.PI * k / L), s = Math.sin(2 * Math.PI * k / L), p = o + (i + k) * st, q = p + L / 2 * st, a = re[q] * c - im[q] * s, b = re[q] * s + im[q] * c;
    re[q] = re[p] - a; im[q] = im[p] - b; re[p] += a; im[p] += b;
  }
}
/** A real field over tile c at time t, from f(re, im of the height's mode, kx, kz, stretch) -> [re, im]. */
function fieldMap(m, c, t, f) {
  const re = new Float64Array(N * N), im = new Float64Array(N * N);
  for (let e = 0; e < N * N; e++) {
    const E = c * N * N + e, h = m.h0, w = Math.round(m.w[E] * m.loop / 2 / Math.PI) * 2 * Math.PI / m.loop, C = Math.cos(w * t), S = Math.sin(w * t);   // (whole cycles a loop, as the page's step has them: the stored w is a 32-bit float)
    const hr = (h[E * 4] + h[E * 4 + 2]) * C + (h[E * 4 + 1] - h[E * 4 + 3]) * S, hi = (h[E * 4 + 1] + h[E * 4 + 3]) * C + (h[E * 4 + 2] - h[E * 4]) * S;
    [re[e], im[e]] = f(hr, hi, m.kx[E], m.kz[E], m.stretch[E]);
  }
  for (let r = 0; r < N; r++) fft(re, im, r * N, 1);
  for (let r = 0; r < N; r++) fft(re, im, r, N);
  return re;
}
/** The height at every texel of every tile. */
export const heightMaps = (m, t) => m.bands.map((_, c) => fieldMap(m, c, t, (r, i) => [r, i]));
/** The slope at every texel of every tile, at the displaced point: [d/dx, d/dz]. */
export function slopeMaps(m, t) {
  return m.bands.map((_, c) => {
    const field = f => fieldMap(m, c, t, f);
    const hx = field((r, i, x) => [-x * i, x * r]), hz = field((r, i, x, z) => [-z * i, z * r]);
    const xx = field((r, i, x, z, s) => [-x * x * s * r, -x * x * s * i]), zz = field((r, i, x, z, s) => [-z * z * s * r, -z * z * s * i]), xz = field((r, i, x, z, s) => [-x * z * s * r, -x * z * s * i]);
    const out = [new Float64Array(N * N), new Float64Array(N * N)];
    for (let e = 0; e < N * N; e++) {
      const gx = 1 + xx[e], gz = 1 + zz[e], sh = xz[e], J = Math.max(gx * gz - sh * sh, 0.3), a = (gz * hx[e] - sh * hz[e]) / J, b = (gx * hz[e] - sh * hx[e]) / J, k = 1 / Math.sqrt(1 + 0.35 * (a * a + b * b));
      out[0][e] = a * k; out[1][e] = b * k;
    }
    return out;
  });
}
/** A tile's map read at a world place between its texels. */
export function readMap(A, b, X, Z) {
  const cr = Math.cos(b.turn), sr = Math.sin(b.turn), u = (X * cr + Z * sr) / b.patch * N, v = (Z * cr - X * sr) / b.patch * N, i0 = Math.floor(u), j0 = Math.floor(v), fu = u - i0, fv = v - j0, w = q => ((q % N) + N) % N;
  return (A[w(j0) * N + w(i0)] * (1 - fu) + A[w(j0) * N + w(i0 + 1)] * fu) * (1 - fv) + (A[w(j0 + 1) * N + w(i0)] * (1 - fu) + A[w(j0 + 1) * N + w(i0 + 1)] * fu) * fv;
}
