// The surf solvers ported from Swash: the swell beyond the rim (linear theory's velocity at the depth there; the CPU and the
// GPU agreeing), the surf's rollers carried with their bores, its blocks as the shallow op reserves them, the gauges kept on
// the field, the ocean's and the wind waves' bands under a cutoff, and the wind waves' textures read where their transform
// put each value. The GPU's checks skip themselves when the machine has no WebGPU adapter.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu, closeGpu } from '../../src/host/gpu.js';
import { graph, cook } from '../../src/index.js';
import { createSwell, wavenumber } from '../../src/solvers/swell.js';
import { createSurf, surfBlock } from '../../src/solvers/surf.js';
import { sweBuffers } from '../../src/ops/water.js';
import { createOcean, jonswap, jonswapShare } from '../../src/solvers/ocean.js';
import { layoutBands, windModes, createWindWaves } from '../../src/solvers/windwaves.js';
import { Fn, instancedArray, instanceIndex, vec4, uniform, texture } from 'three/tsl';
import { rejectsWith, tempDir } from './helpers.js';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

test("the swell's velocity beyond the rim is linear theory's at the depth there: eta omega / (k h)", () => {
  // a small regular swell (a sine: its Ursell number at the rim 0.1) out to 12 m water, sampled 400 m beyond the rim
  const sw = createSwell({ height: 0.01 * Math.SQRT2, period: 6, heading: Math.PI / 2, regular: 1, depth: 5, farDepth: 12, shoal: 150, rim: [0, 0] });
  const w = 2 * Math.PI / 6, k = wavenumber(w, 12), want = w / (k * 12);
  let eta = 0, u = 0;
  for (let t = 0; t < 6; t += 0.01) { const o = sw.open(0, -400, t); eta = Math.max(eta, Math.abs(o.height)); u = Math.max(u, Math.abs(o.velocity[1])); }
  assert.ok(Math.abs(u / eta / want - 1) < 0.02, `u / eta ${u / eta} against ${want}`);
});

gpuTest("the swell's open sea on the GPU is the CPU's: height, slopes, the lost slope variance and the velocity", async () => {
  const sw = createSwell({ height: 0.8, period: 9, heading: Math.PI / 2 + 0.2, normal: Math.PI / 2, depth: 2.5, farDepth: 12, rim: [0, -30] });
  const pts = [[0, 0], [3, -10], [5, -30.1], [2, -60], [-4, -120], [10, -250]], T = 37.3, FP = 4;
  const P = instancedArray(Float32Array.from(pts.flat()), 'vec2').toReadOnly(), out = instancedArray(pts.length * 2, 'vec4'), t = uniform(T);
  const pass = Fn(() => { const p = P.element(instanceIndex), i = instanceIndex.mul(2); out.element(i).assign(sw.tsl.open(p, t, FP)); out.element(i.add(1)).assign(vec4(sw.tsl.openVelocity(p, t, FP), 0, 0)); })().compute(pts.length);
  gpu.renderer.compute(pass);
  const a = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value));
  pts.forEach(([x, z], j) => {
    const o = sw.open(x, z, T, FP), g = a.subarray(j * 8, j * 8 + 8), close = (p, q, what) => assert.ok(Math.abs(p - q) <= 1e-4 * Math.max(1, Math.abs(q)) + 2e-6, `${what} at (${x}, ${z}): GPU ${p}, CPU ${q}`);
    close(g[0], o.height, 'height'); close(g[1], o.slope[0], 'slope x'); close(g[2], o.slope[1], 'slope z'); assert.ok(o.lost > 1e-6 && Math.abs(g[3] - o.lost) <= 1e-3 * o.lost, `lost at (${x}, ${z}): GPU ${g[3]}, CPU ${o.lost}`); close(g[4], o.velocity[0], 'velocity x'); close(g[5], o.velocity[1], 'velocity z');
  });
});

test("the shallow op reserves the surf's blocks as createSurf makes them, on a long thin field too", () => {
  // a 2000 x 1 strip at 5 cm: blocks of 7 cells, ceil(2000 / 7) x 1 = 286 of them, 16 values each on the GPU
  const dx = 0.05, B = surfBlock(dx), blocks = Math.ceil(2000 / B) * Math.ceil(1 / B);
  const got = sweBuffers(2000, { surf: true, dx, nx: 2000, nz: 1 }).filter(([, what]) => /fronts and rollers on the GPU/.test(what)).reduce((t, [v]) => t + v, 0);
  assert.ok(got >= 16 * blocks, `${got} values for ${blocks} blocks`);
});

gpuTest("a roller is carried at its bore's velocity: moving with it, it keeps what its front gives it", async () => {
  // a weak bore (Stoker's 0.6 m onto 0.3 m: 0.4362 m deep behind it, running 0.715 m/s, the bore at 2.291 m/s; its roller's
  // strength about 0.46) moved by hand along a strip one block (7 cells of 5 cm) a frame, so a roller carried at the bore's
  // velocity lands on the blocks exactly: on the face, after 15 frames it is what the front gives it (its first frame's over
  // the share that frame charges), within 1 % (chosen)
  const nx = 600, nz = 8, dx = 0.05, hm = 0.4362, um = 0.715, h0 = 0.3, S = 2.291, span = surfBlock(dx) * dx, dt = span / S;
  const state = x0 => { const a = new Float32Array(nx * nz * 4); for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) { const e = (z * nx + x) * 4, X = (x + 0.5) * dx, s = 0.5 - 0.5 * Math.tanh((X - x0) / (1.5 * dx)), h = h0 + (hm - h0) * s; a[e] = h; a[e + 1] = h * um * s; } return a; };
  const run = async frames => {
    const watA = instancedArray(state(5), 'vec4'), bed = instancedArray(nx * nz, 'float').toReadOnly();
    const sim = { NX: nx, NZ: nz, NN: nx * nz, cell: dx, watA, bed, U: {} }, surf = createSurf(gpu.renderer, sim);
    for (let k = 0; k < frames; k++) { watA.value.array.set(state(5 + span * k)); watA.value.needsUpdate = true; surf.update(dt); }
    return (await surf.read()).roller.slice(0, nx);
  };
  const charge = 1 - Math.exp(-dt / 0.12), first = await run(1), carried = await run(15), shift = 14 * surfBlock(dx);
  let top = 0, worst = 0;
  for (let x = 0; x + shift < nx; x++) top = Math.max(top, first[x] / charge);
  for (let x = 0; x + shift < nx; x++) if (first[x] > 0) worst = Math.max(worst, Math.abs(carried[x + shift] - first[x] / charge));
  assert.ok(top > 0.1, `a roller: ${top}`);
  assert.ok(worst < 0.01 * top, `on the face the carried roller is off by ${worst} of ${top}`);
});

test('a wave gauge off the field is refused', async () => {
  const g = graph('gauged', g => { const f = g.heightfield('pool', { size: [4, 4], dx: 0.25, layers: { height: 0, water: 0.1 } }); g.shallow('run', f, { seconds: 1, gauges: { at: [[50, 0]] } }); });
  await rejectsWith('setting_range', () => cook(g, { cacheDir: tempDir() }));
});

test('an ocean cut off longer than 110 m keeps its long waves\' share of the wind sea', () => {
  // a 200 m cutoff: its frequency 0.555 rad/s, under the 0.75 rad/s the wind sea's waves started from
  const o = createOcean({ wind: 15, fetch: 200000, cutoff: 200, seed: 2 }), J = jonswap(15, 200000), w1 = Math.sqrt(9.81 * 2 * Math.PI / 200);
  const HsLaw = 0.0016 * Math.sqrt(9.81 * 200000 / 225) * 225 / 9.81, want = HsLaw * Math.sqrt(jonswapShare(J, w1));
  assert.ok(want > 0.1, `the long waves' share: Hs ${want}`);
  assert.ok(Math.abs(o.stats.Hs / want - 1) < 0.01, `Hs ${o.stats.Hs} against ${want}`);
});

test("an ocean under a long cutoff: every wind-sea wave longer than the cutoff, the same Hs, its energy where JONSWAP's is", () => {
  // cutoffs of 40 to 200 m for a 15 m/s wind over 200 km (its spectrum peaking at 0.70 rad/s): no wind-sea wave shorter than
  // the cutoff; Hs the growth law's share below the cutoff (within 1 %, chosen); and the waves' energy-weighted mean frequency
  // nearer JONSWAP's below the cutoff than waves from 0.75 rad/s to the cutoff's frequency would put it (why the long waves
  // start from half the cutoff's frequency once it is under 1.5 rad/s)
  const U = 15, F = 200000, J = jonswap(U, F), HsLaw = 0.0016 * Math.sqrt(9.81 * F / (U * U)) * U * U / 9.81;
  const mean = (a, b, n = 20000) => { const r = Math.log(b / a) / n; let m0 = 0, m1 = 0; for (let i = 0; i < n; i++) { const w = a * Math.exp((i + 0.5) * r); m0 += J.S(w) * w * r; m1 += J.S(w) * w * w * r; } return m1 / m0; };
  for (const cutoff of [40, 60, 100, 200]) {
    const o = createOcean({ wind: U, fetch: F, cutoff, seed: 2 }), w1 = Math.sqrt(9.81 * 2 * Math.PI / cutoff), sea = o.waves.filter(v => v.kind === 'sea');
    for (const v of sea) assert.ok(2 * Math.PI / v.k >= cutoff * (1 - 1e-9), `cutoff ${cutoff}: a wave ${2 * Math.PI / v.k} m long`);
    const want = HsLaw * Math.sqrt(jonswapShare(J, w1));
    assert.ok(Math.abs(o.stats.Hs / want - 1) < 0.01, `cutoff ${cutoff}: Hs ${o.stats.Hs} against ${want}`);
    if (w1 <= 0.75) continue;
    const truth = mean(0.3 * J.wp, w1), from075 = mean(0.75, w1);
    let e0 = 0, e1 = 0; for (const v of sea) { e0 += v.a * v.a; e1 += v.a * v.a * v.w; }
    assert.ok(Math.abs(e1 / e0 / truth - 1) < Math.abs(from075 / truth - 1), `cutoff ${cutoff}: mean frequency ${e1 / e0}, JONSWAP's ${truth}, from 0.75 rad/s ${from075}`);
  }
});

gpuTest('the whitecaps come from the cascade carrying the most of the wind waves, not a sliver the cutoff leaves', async () => {
  // a 0.98 m cutoff at 256 texels: the largest tile keeps only a sliver of its band (its top is 6.48 rad/m, the cutoff's 6.41)
  const ww = createWindWaves(gpu.renderer, { wind: 14, fetch: 80000, size: 256, cascades: 3, cutoff: 0.98 });
  const v = ww.bands.map((_, c) => { let s = 0; for (let e = c * 256 * 256; e < (c + 1) * 256 * 256; e++) s += ww.modes.h0[e * 4] ** 2 + ww.modes.h0[e * 4 + 1] ** 2; return s; });
  assert.equal(ww.foamBand, v.indexOf(Math.max(...v)), `foam from cascade ${ww.foamBand}; the variances ${v}`);
  assert.notEqual(ww.foamBand, 0);
});

test('every wind-wave cascade is cut to waves shorter than the cutoff, an empty one carrying nothing', () => {
  for (const [size, cascades, cutoff] of [[128, 3, 0.5], [256, 3, 0.8], [128, 4, 1], [256, 3, 8]]) {
    const kc = 2 * Math.PI / cutoff, bands = layoutBands(size, cascades, cutoff);
    for (const b of bands) assert.ok(b.from <= b.to && (b.from === b.to || b.from >= kc - 1e-9), `${size} ${cascades} ${cutoff}: band ${b.from}..${b.to}`);
    const m = windModes({ size, cascades, cutoff, wind: 10 });
    m.expected.forEach((v, c) => assert.ok(v >= 0, `band ${c}: expected variance ${v}`));
    for (let e = 0; e < m.w.length; e++) if (m.w[e]) assert.ok(Math.hypot(m.kx[e], m.kz[e]) >= kc - 1e-6, `a mode longer than the cutoff: k ${Math.hypot(m.kx[e], m.kz[e])}`);
  }
});

gpuTest("the wind waves' textures are read at the texel their transform filled", async () => {
  const ww = createWindWaves(gpu.renderer, { wind: 10, fetch: 20000, size: 128, cascades: 3, cutoff: 8 });
  ww.step(3.7);
  const fields = (await ww.readback()).fields, N = 128, picks = [[17, 40], [63, 5], [100, 99]];
  for (let c = 0; c < 3; c++) {
    const P = instancedArray(Float32Array.from(picks.flatMap(([i, j]) => ww.texelPoint(c, i, j))), 'vec2').toReadOnly(), out = instancedArray(picks.length, 'float');
    const pass = Fn(() => { out.element(instanceIndex).assign(texture(ww.textures[c].displacement, ww.tsl.uvOf(P.element(instanceIndex), ww.bands[c])).level(0).y); })().compute(picks.length);
    gpu.renderer.compute(pass);
    const a = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value));
    picks.forEach(([i, j], k) => { const want = fields[c].dy[j * N + i]; assert.ok(Math.abs(a[k] - want) <= 2e-3 * Math.abs(want) + 1e-5, `cascade ${c} texel (${i}, ${j}): read ${a[k]}, filled ${want}`); });
  }
});
