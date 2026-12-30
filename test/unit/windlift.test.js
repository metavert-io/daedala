// The wind sea's height on the CPU (solvers/windlift.js) beside what a page's textures hold and read: the maps by another transform, and the
// modes summed one by one at a texel's own place; the same whatever was asked before; its rate and slope the height's own. No GPU.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { windModes } from '../../src/solvers/windwaves.js';
import { createWindLift } from '../../src/solvers/windlift.js';
import { heightMaps, readMap } from './_windmaps.js';

const SEA = { wind: 7, heading: 265 * Math.PI / 180, fetch: 2000, cutoff: 8, seed: 5, size: 256, cascades: 4 };
let seed = 7; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const rms = a => Math.sqrt(a.reduce((s, x) => s + x * x, 0) / a.length), most = a => a.reduce((s, x) => Math.max(s, Math.abs(x)), 0);

for (const slopes of [undefined, 'measured-tail']) test(`the height read as a page reads its maps (${slopes ?? 'the growth law'})`, () => {
  const lift = createWindLift({ ...SEA, slopes }), m = windModes({ ...SEA, slopes }), off = [], h = [], own = [];
  for (const t of [0.013, 24.871, 57.3, 58.4417, 1100.5]) {
    const maps = heightMaps(m, t);
    for (let i = 0; i < 4000; i++) {
      const X = (rnd() - 0.5) * 2000, Z = (rnd() - 0.5) * 2000, page = m.bands.reduce((s, b, c) => s + readMap(maps[c], b, X, Z), 0);
      off.push(lift.at(X, Z, t).h - page); own.push(lift.exact(X, Z, t).h - page); h.push(page);
    }
  }
  console.log(`${slopes ?? 'as it was'}: height ${(100 * rms(h)).toFixed(2)} cm rms; off the maps by ${(1000 * rms(off)).toFixed(4)} mm rms, ${(1000 * most(off)).toFixed(3)} at most; made for the moment ${(1000 * most(own)).toFixed(4)} at most`);
  assert.ok(rms(h) > 0.02 && rms(off) < 3e-5 && most(off) < 2e-4 && most(own) < 2e-5);
});

test('at a texel the height and its rate are the modes summed one by one', () => {
  const lift = createWindLift({ ...SEA, slopes: 'measured-tail' }), m = lift.modes, N = 256;
  for (const t of [3.3, 57.8]) for (let n = 0; n < 6; n++) {
    // (each tile summed at its own four texels about the place, and read between them)
    const X = rnd() * 300 - 150, Z = rnd() * 300 - 150; let h = 0, rate = 0;
    m.bands.forEach((b, c) => {
      const cr = Math.cos(b.turn), sr = Math.sin(b.turn), u = (X * cr + Z * sr) / b.patch * N, v = (Z * cr - X * sr) / b.patch * N, i0 = Math.floor(u), j0 = Math.floor(v);
      for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const w = (i ? u - i0 : 1 - u + i0) * (j ? v - j0 : 1 - v + j0), lx = (i0 + i) * b.patch / N, lz = (j0 + j) * b.patch / N, x = lx * cr - lz * sr, z = lx * sr + lz * cr;
        // (each wave a e^{i (k x - w t)} and its mirror: the height is twice its real part)
        for (let e = c * N * N; e < (c + 1) * N * N; e++) { const a = m.h0[e * 4], q = m.h0[e * 4 + 1]; if (!a && !q) continue; const ph = m.kx[e] * x + m.kz[e] * z - m.w[e] * t, C = Math.cos(ph), S = Math.sin(ph); h += 2 * w * (a * C - q * S); rate += 2 * w * m.w[e] * (a * S + q * C); }
      }
    });
    const o = lift.at(X, Z, t); assert.ok(Math.abs(o.h - h) < 1e-4, `${o.h} beside ${h}`); assert.ok(Math.abs(o.rate - rate) < 6e-3, `${o.rate} beside ${rate} m/s`);
  }
});

test('a function of place and time alone: asked out of order, back in time and past its memory, the same to the last bit', () => {
  const a = createWindLift({ ...SEA, slopes: 'measured-tail' }), b = createWindLift({ ...SEA, slopes: 'measured-tail', megabytes: 5 });
  const asks = Array.from({ length: 40 }, () => [rnd() * 200, rnd() * 200, 50 + rnd() * 10]), first = asks.map(q => a.at(...q)), back = [...asks].reverse().map(q => b.at(...q)).reverse();
  assert.deepEqual(back, first); assert.ok(b.stats().bytes <= 5 * 2 ** 20 && b.stats().maps > b.stats().kept);
  assert.deepEqual(asks.map(q => a.at(...q)), first);
});

test('the rate and the slope are those of the height it gives', () => {
  const lift = createWindLift({ ...SEA, slopes: 'measured-tail' }), e = 1e-4, de = 1e-6, d = [], r = []; let across = 0;
  for (let i = 0; i < 4000; i++) {
    const X = rnd() * 400, Z = rnd() * 400, t = 40 + rnd() * 2, o = lift.at(X, Z, t), H = (x, z, s) => lift.height(x, z, s);
    r.push(o.rate - (H(X, Z, t + e) - H(X, Z, t - e)) / (2 * e));
    // (where the step does not cross from one texel to the next, whose slopes differ: a short one, so that it does not cross one each way, by
    // which the two differences could agree and both be off)
    const f = (H(X + de, Z, t) - o.h) / de, g = (o.h - H(X - de, Z, t)) / de; if (Math.abs(f - g) > 1e-3) { across++; continue; } d.push(o.sx - (f + g) / 2);
  }
  assert.ok(most(r) < 2e-3, `rate off by ${most(r)}`); assert.ok(d.length > 3000 && most(d) < 1e-3, `slope off by ${most(d)} at ${d.length} places, ${across} left out`);
});

test("the waves' own water goes to and fro as small waves' does: each of them, a cos(k x - w t) high, moves it by a w cos(k x - w t) along its way", () => {
  const lift = createWindLift({ ...SEA, slopes: 'measured-tail', flow: true }), plain = createWindLift({ ...SEA, slopes: 'measured-tail' }), m = lift.modes, N = 256, off = [], all = []; let along = 0;
  for (const t of [3.3, 57.8]) for (let n = 0; n < 6; n++) {
    const X = rnd() * 300 - 150, Z = rnd() * 300 - 150, u = [0, 0];
    m.bands.forEach((b, c) => {
      const cr = Math.cos(b.turn), sr = Math.sin(b.turn), U = (X * cr + Z * sr) / b.patch * N, V = (Z * cr - X * sr) / b.patch * N, i0 = Math.floor(U), j0 = Math.floor(V);
      for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const w = (i ? U - i0 : 1 - U + i0) * (j ? V - j0 : 1 - V + j0), lx = (i0 + i) * b.patch / N, lz = (j0 + j) * b.patch / N, x = lx * cr - lz * sr, z = lx * sr + lz * cr;
        for (let e = c * N * N; e < (c + 1) * N * N; e++) { const a = m.h0[e * 4], q = m.h0[e * 4 + 1]; if (!a && !q) continue; const k = Math.hypot(m.kx[e], m.kz[e]), ph = m.kx[e] * x + m.kz[e] * z - m.w[e] * t, s = 2 * w * (a * Math.cos(ph) - q * Math.sin(ph)) * m.w[e] / k; u[0] += s * m.kx[e]; u[1] += s * m.kz[e]; }
      }
    });
    const o = lift.at(X, Z, t), p = plain.at(X, Z, t); off.push(o.ux - u[0], o.uz - u[1]); all.push(u[0], u[1]);
    assert.deepEqual([o.h, o.rate, o.sx, o.sz], [p.h, p.rate, p.sx, p.sz]); assert.deepEqual([p.ux, p.uz], [0, 0]);
  }
  for (let n = 0; n < 4000; n++) { const o = lift.at(rnd() * 400, rnd() * 400, 40); along += o.h * (o.ux * Math.cos(SEA.heading) + o.uz * Math.sin(SEA.heading)); }
  console.log(`the water's own way: ${rms(all).toFixed(3)} m/s rms, off by ${(1000 * rms(off)).toFixed(2)} mm/s rms, ${(1000 * most(off)).toFixed(2)} at most`);
  assert.ok(rms(all) > 0.05 && most(off) < 6e-3); assert.ok(along > 0, 'forward under the crests, the way the wind blows');
});
