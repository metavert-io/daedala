// The vertex-animation texture's encoding and its playback on the CPU, in plain JavaScript (no three.js): shared by the vat
// op (which measures its own error with it) and daedala/nodes/vat (which plays it on the GPU and re-exports these).
// ------------------------------------------------------------------ shared math (JS)
const sgn = v => (v < 0 ? -1 : 1);
export function octPack([x, y, z], bits = 8) {
  const s = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1; let u = x / s, v = z / s;
  if (y < 0) [u, v] = [(1 - Math.abs(v)) * sgn(u), (1 - Math.abs(u)) * sgn(v)];
  const m = (1 << bits) - 1;
  return (Math.round((u * 0.5 + 0.5) * m) << bits) | Math.round((v * 0.5 + 0.5) * m);
}
// 16 + 16 bits, as two numbers (a texel's two channels)
export function octPack16([x, y, z]) {
  const s = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1; let u = x / s, v = z / s;
  if (y < 0) [u, v] = [(1 - Math.abs(v)) * sgn(u), (1 - Math.abs(u)) * sgn(v)];
  return [Math.round((u * 0.5 + 0.5) * 65535), Math.round((v * 0.5 + 0.5) * 65535)];
}
export function octUnpack16(a, b) {
  let u = a / 65535 * 2 - 1, v = b / 65535 * 2 - 1;
  const y = 1 - Math.abs(u) - Math.abs(v);
  if (y < 0) [u, v] = [(1 - Math.abs(v)) * sgn(u), (1 - Math.abs(u)) * sgn(v)];
  const l = Math.hypot(u, y, v) || 1;
  return [u / l, y / l, v / l];
}
export function octUnpack(w, bits = 8) {
  const m = (1 << bits) - 1; let u = ((w >> bits) & m) / m * 2 - 1, v = (w & m) / m * 2 - 1;
  const y = 1 - Math.abs(u) - Math.abs(v);
  if (y < 0) [u, v] = [(1 - Math.abs(v)) * sgn(u), (1 - Math.abs(u)) * sgn(v)];
  const l = Math.hypot(u, y, v) || 1;
  return [u / l, y / l, v / l];
}
// where in the animation time t (s) falls: the two frames and the share of the second
export function vatFrame(m, t, loop = m.loop ?? 'loop') {
  const n = m.frames, x = t * m.fps;
  if (n < 2) return [0, 0, 0];
  if (loop === 'loop') { const p = ((x % n) + n) % n, f0 = Math.floor(p); return [f0, (f0 + 1) % n, p - f0]; }
  if (loop === 'pingpong') { const L = 2 * (n - 1), p = ((x % L) + L) % L, q = p <= n - 1 ? p : L - p, f0 = Math.min(n - 2, Math.floor(q)); return [f0, f0 + 1, q - f0]; }
  const q = Math.min(n - 1, Math.max(0, x)), f0 = Math.min(n - 2, Math.floor(q));
  return [f0, f0 + 1, q - f0];
}

// the op's field (rows from the bottom) as the texture's data (rows from frame 0 down)
export function textureData(m, field) {
  const data = new (m.format === 'u8' ? Uint8Array : Uint16Array)(m.W * m.H * 4), L = ['r', 'g', 'b', 'a'].map(k => field.layers.get(k));
  for (let y = 0; y < m.H; y++) for (let x = 0; x < m.W; x++) { const i = (m.H - 1 - y) * m.W + x, o = (y * m.W + x) * 4; for (let c = 0; c < 4; c++) data[o + c] = L[c][i]; }
  return data;
}

// ------------------------------------------------------------------ the CPU playback (the GPU's, in JS)
const qrot = (q, v) => {
  const [x, y, z, w] = q, tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
};
/**
 * decodeRaw({ manifest, data, P, N, piece, pivot }, i, t, { loop }) -> { P, N }: point i at time t (s), as the vertex shader
 * plays it (P, N: the rest pose; piece, pivot: rigid's per-point piece and its pivot at rest).
 */
export function decodeRaw(raw, i, t, { loop } = {}) {
  const m = raw.manifest, d = raw.data, [f0, f1, a] = vatFrame(m, t, loop), q = m.format === 'u8' ? 255 : 65535;
  const P = raw.P, Nr = raw.N;
  const texel = (k, f, pair = 0) => { const kk = m.kind === 'rigid' ? k * 2 + pair : k, x = kk % m.W, y = f * m.rowsPerFrame + Math.floor(kk / m.W), o = (y * m.W + x) * 4; return [d[o], d[o + 1], d[o + 2], d[o + 3]]; };
  const unq = (v, c) => m.lo[c] + v / q * (m.hi[c] - m.lo[c]);
  if (m.kind === 'rigid') {
    const pc = raw.piece[i], pv = raw.pivot, piv = [pv[i * 3], pv[i * 3 + 1], pv[i * 3 + 2]];
    const at = f => { const A = texel(pc, f, 0), B = texel(pc, f, 1); return { c: [0, 1, 2].map(c => unq(A[c], c)), r: B.map(v => v / 65535 * 2 - 1) }; };
    const x0 = at(f0), x1 = at(f1), s = x0.r[0] * x1.r[0] + x0.r[1] * x1.r[1] + x0.r[2] * x1.r[2] + x0.r[3] * x1.r[3] < 0 ? -1 : 1;
    let r = x0.r.map((v, c) => v * (1 - a) + x1.r[c] * s * a); const l = Math.hypot(...r) || 1; r = r.map(v => v / l);
    const c = x0.c.map((v, k) => v * (1 - a) + x1.c[k] * a), local = [P[i * 3] - piv[0], P[i * 3 + 1] - piv[1], P[i * 3 + 2] - piv[2]], w = qrot(r, local);
    return { P: [c[0] + w[0], c[1] + w[1], c[2] + w[2]], N: qrot(r, [Nr[i * 3], Nr[i * 3 + 1], Nr[i * 3 + 2]]) };
  }
  const st = m.stride ?? 1;
  const off = f => { const T = texel(i * st, f); return { o: m.format === 'half' ? [halfToFloat(T[0]), halfToFloat(T[1]), halfToFloat(T[2])] : [0, 1, 2].map(c => unq(T[c], c)), n: st === 2 ? (([a, b]) => octUnpack16(a, b))(texel(i * 2 + 1, f)) : octUnpack(T[3], m.format === 'u8' ? 4 : 8) }; };
  const A = off(f0), B = off(f1), n = A.n.map((v, c) => v * (1 - a) + B.n[c] * a), nl = Math.hypot(...n) || 1;
  return { P: [0, 1, 2].map(c => P[i * 3 + c] + A.o[c] * (1 - a) + B.o[c] * a), N: n.map(v => v / nl) };
}
export function halfToFloat(h) {
  const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 0x1f, f = h & 0x3ff;
  if (e === 0) return s * f * 2 ** -24;
  if (e === 31) return f ? NaN : s * Infinity;
  return s * (1 + f / 1024) * 2 ** (e - 15);
}
export function floatToHalf(v) {
  const f32 = new Float32Array([v]), u = new Uint32Array(f32.buffer)[0], s = (u >>> 16) & 0x8000, e = ((u >>> 23) & 0xff) - 127 + 15, m = u & 0x7fffff;
  if (e <= 0) { if (e < -10) return s; const mm = (m | 0x800000) >> (1 - e); return s | ((mm + 0x1000) >> 13); }
  if (e >= 31) return s | 0x7c00;
  const h = s | (e << 10) | (m >> 13), r = m & 0x1fff;
  return r > 0x1000 || (r === 0x1000 && (h & 1)) ? h + 1 : h;
}

