// The height of a createWindWaves sea on the CPU, as a page reads it from its textures, for whatever must stand on the drawn water
// without a GPU (a rider's bake, a check of who floats): the same modes (windModes), the same maps of N x N texels a tile, read
// bilinearly between them as the sampler does, summed over the tiles.
//   const lift = createWindLift({ wind, heading, fetch, cutoff, seed, size, cascades, slopes, ... (createWindWaves's), megabytes, flow })
//   lift.at(x, z, t, out?) -> { h (m), rate (dh/dt, m/s), sx, sz (dh/dx, dh/dz: of the height between the texels, so it steps from
//     one texel to the next as the drawn surface's does) }; lift.exact(x, z, t): the height with every tile's map made for t itself
//     (tens of milliseconds a new t: for checks); lift.modes; lift.stats() { maps (made), kept, bytes }
//   flow: true: at() gives ux, uz too (m/s), the waves' own water at the surface going to and fro along the way each runs (small waves': a wave
//     a cos(k x - w t) moves it by a w cos(k x - w t) / tanh(k depth): forward under a crest, back in a trough). Three transforms a map, not one.
// A function of place and time alone, the same whatever was asked before. The maps are made at ticks of time (TICKS), each with
// its rate of change, and read between two ticks by the cubic through both (Hermite's): over a tick a wave of angular speed w is
// followed to (w dt)^4 / 384 of its height. The horizontal displacement and the fold are not in it.
// References: Tessendorf 2001 (Simulating Ocean Water); the maps are those of solvers/windwaves.js (see its origin).
import { windModes } from './windwaves.js';

/** Seconds between a tile's maps, largest tile first (chosen, for 4 tiles and a cutoff of 8 m: the height within 0.02 mm rms of a map
 *  made for the moment, its rate within 1.5 mm/s). */
export const TICKS = [0.1, 0.1, 0.05, 1 / 30];

export function createWindLift({ megabytes = 512, ticks = null, flow = false, ...o } = {}) {
  const modes = windModes(o), { size: N, bands, loop } = modes, C = bands.length, NN = N * N, mask = N - 1, H = N / 2;
  const dts = ticks ?? (C === 4 ? TICKS : [0.1, 0.05, 1 / 30]);
  if (dts.length !== C) throw new Error(`windlift: ${dts.length} ticks for ${C} tiles`);
  const ct = Float64Array.from({ length: H }, (_, i) => Math.cos(Math.PI * i / H)), st = Float64Array.from({ length: H }, (_, i) => Math.sin(Math.PI * i / H));
  const flip = new Uint32Array(N); for (let i = 0, j = 0; i < N; i++) { flip[i] = j; let b = H; for (; j & b; b >>= 1) j ^= b; j ^= b; }
  const re = new Float64Array(NN), im = new Float64Array(NN);
  // an inverse transform in place, no 1/N (the synthesis sum); a line of zeros is left as it is
  const line = (o0, s) => {
    let any = false; for (let i = 0; i < N && !any; i++) any = re[o0 + i * s] !== 0 || im[o0 + i * s] !== 0; if (!any) return;
    for (let i = 1; i < N; i++) { const j = flip[i]; if (i < j) { const p = o0 + i * s, q = o0 + j * s, a = re[p], b = im[p]; re[p] = re[q]; im[p] = im[q]; re[q] = a; im[q] = b; } }
    for (let L = 1; L < N; L <<= 1) { const w = H / L; for (let k = 0; k < L; k++) { const c = ct[k * w], d = st[k * w]; for (let i = k; i < N; i += 2 * L) { const p = o0 + i * s, q = p + L * s, a = re[q] * c - im[q] * d, b = re[q] * d + im[q] * c; re[q] = re[p] - a; im[q] = im[p] - b; re[p] += a; im[p] += b; } } }
  };
  // a tile's modes that carry a wave
  const live = bands.map((_, c) => { const l = []; for (let e = 0; e < NN; e++) { const E = (c * NN + e) * 4, h = modes.h0; if (h[E] || h[E + 1] || h[E + 2] || h[E + 3]) l.push(e); } return Uint32Array.from(l); });
  let made = 0; const E1 = flow ? 6 : 2;   // (numbers a texel: the height and its rate; ux, uz and theirs)
  const both = () => { for (let z = 0; z < N; z++) line(z * N, 1); for (let x = 0; x < N; x++) line(x, N); };
  // (kept as 16-bit steps of its own largest value, 1/32767 of it: finer than the page's half floats)
  const keep = (out, at) => {
    let p = 0, q = 0; for (let e = 0; e < NN; e++) { p = Math.max(p, Math.abs(re[e])); q = Math.max(q, Math.abs(im[e])); }
    const kp = p ? 32767 / p : 0, kq = q ? 32767 / q : 0;
    for (let e = 0; e < NN; e++) { out[e * E1 + at] = Math.round(re[e] * kp); out[e * E1 + at + 1] = Math.round(im[e] * kq); }
    return [p / 32767, q / 32767];
  };
  // the height and its rate over a tile at t, texel by texel: both real, so one transform makes them (h + i dh/dt)
  const mapAt = (c, t) => {
    re.fill(0); im.fill(0); const h = modes.h0, turns = t / loop - Math.floor(t / loop), l = live[c];
    for (let n = 0; n < l.length; n++) {
      const e = l[n], E = c * NN + e, W = modes.w[E];
      // (windwaves.js's own step: whole numbers of cycles a loop; h~ = h0(k) e^-iwt + conj h0(-k) e^iwt, and its rate)
      const ph = 2 * Math.PI * ((Math.round(W * loop / (2 * Math.PI)) * turns) % 1), co = Math.cos(ph), si = Math.sin(ph), a = h[E * 4], b = h[E * 4 + 1], p = h[E * 4 + 2], q = h[E * 4 + 3];
      const hr = (a + p) * co + (b - q) * si, hi = (b + q) * co + (p - a) * si, rr = W * (-(a + p) * si + (b - q) * co), ri = W * (-(b + q) * si + (p - a) * co);
      re[e] = hr - ri; im[e] = hi + rr;
    }
    both(); made++;
    const out = new Int16Array(NN * E1), [mh, mr] = keep(out, 0), m = { a: out, h: mh, r: mr, x: 0, z: 0, xr: 0, zr: 0, used: 0 };
    // the water's own way at the surface, and how that changes: h0(k) runs along k and conj h0(-k) against it, so their difference, by W k / (|k| tanh)
    for (let d = 0; flow && d < 2; d++) {
      re.fill(0); im.fill(0);
      for (let n = 0; n < l.length; n++) {
        const e = l[n], E = c * NN + e, W = modes.w[E], a = h[E * 4], b = h[E * 4 + 1], p = h[E * 4 + 2], q = h[E * 4 + 3], f = W * modes.stretch[E], X = f * modes.kx[E], Z = f * modes.kz[E];
        const ph = 2 * Math.PI * ((Math.round(W * loop / (2 * Math.PI)) * turns) % 1), co = Math.cos(ph), si = Math.sin(ph);
        const r = d ? W * ((p - a) * si + (b + q) * co) : (a - p) * co + (b + q) * si, i = d ? W * ((q - b) * si - (a + p) * co) : (b - q) * co - (a + p) * si;
        re[e] = X * r - Z * i; im[e] = X * i + Z * r;
      }
      both(); const [x, z] = keep(out, 2 + 2 * d); if (d) { m.xr = x; m.zr = z; } else { m.x = x; m.z = z; }
    }
    return m;
  };
  const BYTES = NN * E1 * 2, most = Math.max(4 * C, Math.floor(megabytes * 2 ** 20 / BYTES)), kept = bands.map(() => new Map());
  let count = 0, clock = 0;
  // (over the limit the quarter of the maps longest unread go)
  const drop = () => { const all = []; kept.forEach((K, c) => K.forEach((m, k) => all.push([m.used, c, k]))); all.sort((p, q) => p[0] - q[0]); for (const [, c, k] of all.slice(0, Math.max(1, all.length >> 2))) { kept[c].delete(k); count--; } };
  const tick = (c, k) => { let m = kept[c].get(k); if (!m) { if (count >= most) drop(); m = mapAt(c, k * dts[c]); kept[c].set(k, m); count++; } m.used = ++clock; return m; };
  // (the last pair of maps a tile was read from: most readings follow one another in time)
  const last = bands.map(() => ({ k: NaN, A: null, B: null }));
  const turn = bands.map(b => [Math.cos(b.turn) * N / b.patch, Math.sin(b.turn) * N / b.patch]);
  const read = { h: 0, rate: 0, sx: 0, sz: 0, ux: 0, uz: 0 };
  function at(x, z, t, out = { h: 0, rate: 0, sx: 0, sz: 0, ux: 0, uz: 0 }) {
    let h = 0, rate = 0, sx = 0, sz = 0, ux = 0, uz = 0;
    for (let c = 0; c < C; c++) {
      const dt = dts[c], k = Math.floor(t / dt), s = t / dt - k, L = last[c];
      if (L.k !== k) { L.A = tick(c, k); L.B = tick(c, k + 1); L.k = k; }
      // (the page's uvOf: the point turned by the tile's turn, in texels, texel i's centre at i patch / N)
      const [cr, sr] = turn[c], u = x * cr + z * sr, v = z * cr - x * sr, iu = Math.floor(u), iv = Math.floor(v), fu = u - iu, fv = v - iv;
      const i0 = iu & mask, i1 = (iu + 1) & mask, j0 = (iv & mask) * N, j1 = ((iv + 1) & mask) * N, p = (j0 + i0) * E1, q = (j0 + i1) * E1, r = (j1 + i0) * E1, w = (j1 + i1) * E1;
      const { a: A, h: Ah, r: Ar } = L.A, { a: B, h: Bh, r: Br } = L.B, s2 = s * s, s3 = s2 * s;
      const h00 = (2 * s3 - 3 * s2 + 1) * Ah, h10 = (s3 - 2 * s2 + s) * dt * Ar, h01 = (3 * s2 - 2 * s3) * Bh, h11 = (s3 - s2) * dt * Br;
      const P = A[p] * h00 + A[p + 1] * h10 + B[p] * h01 + B[p + 1] * h11, Q = A[q] * h00 + A[q + 1] * h10 + B[q] * h01 + B[q + 1] * h11;
      const R = A[r] * h00 + A[r + 1] * h10 + B[r] * h01 + B[r + 1] * h11, W = A[w] * h00 + A[w + 1] * h10 + B[w] * h01 + B[w + 1] * h11;
      const a = 1 - fu, b = 1 - fv; h += (P * a + Q * fu) * b + (R * a + W * fu) * fv;
      const du = (Q - P) * b + (W - R) * fv, dv = (R - P) * a + (W - Q) * fu; sx += du * cr - dv * sr; sz += du * sr + dv * cr;
      const d0 = (6 * s2 - 6 * s) / dt, d00 = d0 * Ah, d10 = (3 * s2 - 4 * s + 1) * Ar, d01 = -d0 * Bh, d11 = (3 * s2 - 2 * s) * Br;
      const f = o => A[o] * d00 + A[o + 1] * d10 + B[o] * d01 + B[o + 1] * d11; rate += (f(p) * a + f(q) * fu) * b + (f(r) * a + f(w) * fu) * fv;
      if (flow) for (let o = 0; o < 2; o++) {
        const c0 = (2 * s3 - 3 * s2 + 1) * (o ? L.A.z : L.A.x), c1 = (s3 - 2 * s2 + s) * dt * (o ? L.A.zr : L.A.xr), c2 = (3 * s2 - 2 * s3) * (o ? L.B.z : L.B.x), c3 = (s3 - s2) * dt * (o ? L.B.zr : L.B.xr);
        const y = i => A[i + 2 + o] * c0 + A[i + 4 + o] * c1 + B[i + 2 + o] * c2 + B[i + 4 + o] * c3, v = (y(p) * a + y(q) * fu) * b + (y(r) * a + y(w) * fu) * fv; if (o) uz += v; else ux += v;
      }
    }
    out.h = h; out.rate = rate; out.sx = sx; out.sz = sz; out.ux = ux; out.uz = uz; return out;
  }
  let own = { t: NaN, maps: null };
  return {
    modes, ticks: dts, at,
    /** The height alone. */
    height: (x, z, t) => at(x, z, t, read).h,
    /** The height and its rate from maps made for t itself. */
    exact(x, z, t) {
      if (own.t !== t) own = { t, maps: bands.map((_, c) => mapAt(c, t)) };
      let h = 0, rate = 0;
      for (let c = 0; c < C; c++) {
        const [cr, sr] = turn[c], u = x * cr + z * sr, v = z * cr - x * sr, iu = Math.floor(u), iv = Math.floor(v), fu = u - iu, fv = v - iv, M = own.maps[c];
        const g = (i, j, o) => M.a[(((iv + j) & mask) * N + ((iu + i) & mask)) * E1 + o], f = o => (g(0, 0, o) * (1 - fu) + g(1, 0, o) * fu) * (1 - fv) + (g(0, 1, o) * (1 - fu) + g(1, 1, o) * fu) * fv;
        h += f(0) * M.h; rate += f(1) * M.r;
      }
      return { h, rate };
    },
    stats: () => ({ maps: made, kept: count, bytes: count * BYTES }),
  };
}
