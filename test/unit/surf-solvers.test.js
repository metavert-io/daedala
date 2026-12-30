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
import { createSWE, checkSWE, stillLevel } from '../../src/solvers/swe.js';
import { sweBuffers } from '../../src/ops/water.js';
import { createOcean, jonswap, jonswapShare } from '../../src/solvers/ocean.js';
import { layoutBands, windModes, createWindWaves } from '../../src/solvers/windwaves.js';
import { Fn, instancedArray, instanceIndex, vec4, uniform, texture, select, int, float } from 'three/tsl';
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

gpuTest("o.breaking: foam, bubbles and rollers only where the flow solver says the water breaks", async () => {
  // the bore above held still under createSurf for half a second along a strip 8 cells wide; the breaking state given is 1 for
  // x under 6 m and nought past it, or nought everywhere, with the front at 5 m (inside) and at 9 m (outside)
  const nx = 600, nz = 8, dx = 0.05, hm = 0.4362, um = 0.715, h0 = 0.3, edge = 6 / dx;
  const run = async (x0, breaking) => {
    const a = new Float32Array(nx * nz * 4);
    for (let i = 0; i < nx * nz; i++) { const s = 0.5 - 0.5 * Math.tanh((((i % nx) + 0.5) * dx - x0) / (1.5 * dx)), h = h0 + (hm - h0) * s; a[i * 4] = h; a[i * 4 + 1] = um * s; }
    const surf = createSurf(gpu.renderer, { NX: nx, NZ: nz, NN: nx * nz, cell: dx, watA: instancedArray(a, 'vec4'), bed: instancedArray(nx * nz, 'float').toReadOnly(), U: {} }, breaking ? { breaking } : {});
    for (let k = 0; k < 30; k++) surf.update(1 / 60);
    const r = await surf.read(), top = v => v.reduce((m, q) => Math.max(m, q), 0);
    return { foam: top(r.foam), bubbles: top(r.bubbles), roller: top(r.roller), breaking: r.breaking };
  };
  const inside = i => select(int(i).mod(nx).lessThan(edge), float(1), float(0));
  const own = await run(9);
  assert.ok(own.foam > 0.05 && own.roller > 0.1, `without it this module's own measure whitens the front: foam ${own.foam}, roller ${own.roller}`);
  for (const [what, r] of [['no breaking anywhere', await run(5, () => float(0))], ['a front outside the breaking water', await run(9, inside)]]) {
    assert.equal(r.roller, 0, `${what}: a roller of ${r.roller}`);
    if (what.startsWith('no')) assert.deepEqual([r.foam, r.bubbles], [0, 0], what);
  }
  const lit = await run(5, inside);
  assert.ok(lit.foam > 0.05 && lit.roller > 0.1, `a front in breaking water: foam ${lit.foam}, roller ${lit.roller}`);
  lit.breaking.forEach((b, i) => assert.equal(b, i % nx < edge ? 1 : 0, `the breaking state at cell ${i}`));
});

gpuTest("surf.solverBreaking: the shallow solver's surf zone takes its own breaking state, cell for cell", async () => {
  // a mound of water 0.5 m high let go in the middle of a basin 1 m deep: its fronts are steep and break from
  // the start. The water is the same with it or without
  const nx = 240, nz = 8, dx = 0.1, n = nx * nz, bed = new Float32Array(n).fill(-1);
  const water = Float32Array.from({ length: n }, (_, i) => (Math.abs(((i % nx) + 0.5) * dx - 12) < 2 ? 1.5 : 1));
  const run = async solverBreaking => {
    const sim = createSWE(gpu.renderer, { nx, nz, dx, order: 2, manning: 0.01, bed, water, dispersion: { level: 0 }, surf: { solverBreaking } });
    for (let k = 0; k < 60; k++) sim.step(1 / 60, 4);
    return { broke: (await sim.readHistory()).broke, surf: await sim.surf.read(), h: (await sim.readback()).h };
  };
  const on = await run(true), off = await run(false);
  let some = 0, apart = 0;
  for (let i = 0; i < n; i++) { const b = Math.min(1, on.broke[i]); if (b > 0.5) some++; assert.ok(Math.abs(on.surf.breaking[i] - b) < 1e-5, `cell ${i}: the surf's ${on.surf.breaking[i]}, the solver's ${b}`); apart = Math.max(apart, Math.abs(off.surf.breaking[i] - b)); }
  assert.ok(some > 0 && some < n, `${some} of ${n} cells break`);
  assert.ok(apart > 0.5, `without it the surf's own measure differs (by ${apart} at most)`);
  assert.deepEqual(on.h, off.h, 'the depth is the same');
});

gpuTest("dispersion.split: water whose surface rises faster than onset sqrt(g h) breaks, as with the correction in every stage", async () => {
  // two streams meet in 2 m of water, its surface still level: between them it rises at 4.6 m/s, 1.04 sqrt(g h), four cells of
  // a row faster than the 0.65 that breaks it; after one step no crest nor slope is near its own limit
  const nx = 64, nz = 4, n = nx * nz, one = async dispersion => {
    const s = createSWE(gpu.renderer, { nx, nz, dx: 1, order: 2, limiter: 'mc', dry: 1e-4, manning: 0, bed: new Float32Array(n).fill(-2), water: new Float32Array(n).fill(2), hu: Float32Array.from({ length: n }, (_, i) => -2 * 6.9 * Math.tanh((i % nx + 0.5 - 32) / 3)), dispersion });
    s.step(1 / 60, 2); return Array.from((await s.readHistory()).broke, b => b > 0.5);
  };
  const want = Array.from({ length: n }, (_, i) => Math.abs(i % nx + 0.5 - 32) < 2);
  for (const split of [false, true]) { assert.deepEqual(await one({ split }), want, `split ${split}`); assert.ok((await one({ split, onset: 1.2 })).every(b => !b), `split ${split}, a higher onset`); }
});

gpuTest("dispersion: a bore runs at the jump relation's speed", async () => {
  // 4 m of water running into 2 m at rest: the jump relation's flow behind, no friction, 1 m cells; settled for 8 s, then timed
  // over 5: within 2 % (chosen) of sqrt(g h2 (h1 + h2) / (2 h1)) for the depth measured 15 to 40 m behind the front
  const G = 9.81, nx = 400, nz = 4, n = nx * nz, h1 = 2, h2 = 4, S = Math.sqrt(G * h2 * (h1 + h2) / (2 * h1)), left = i => i % nx < 200;
  const make = (o, dispersion) => createSWE(gpu.renderer, { nx, nz, dx: 1, order: 2, limiter: 'mc', dry: 1e-4, ...o, dispersion });
  const bore = make({ manning: 0, bed: new Float32Array(n).fill(-h1), water: Float32Array.from({ length: n }, (_, i) => (left(i) ? h2 : h1)), hu: Float32Array.from({ length: n }, (_, i) => (left(i) ? h2 * S * (1 - h1 / h2) : 0)) }, { split: true, level: 0 });
  const front = h => { for (let i = nx - 2; i > 0; i--) if (h[i] > 3) return i + 0.5 + (h[i] - 3) / (h[i] - h[i + 1]); return NaN; };
  const run = async s => { for (let k = 0; k < s * 60; k++) bore.step(1 / 60, 2); const { h } = await bore.readback(); return { x: front(h), h }; };
  const a = await run(8), b = await run(5); let d = 0; for (let i = Math.round(b.x - 40), e = i + 25; i < e; i++) d += b.h[i] / 25;
  const speed = (b.x - a.x) / 5, want = Math.sqrt(G * d * (h1 + d) / (2 * h1));
  assert.ok(Math.abs(speed / want - 1) < 0.02 && Math.abs(d / h2 - 1) < 0.02, `${speed} m/s against ${want}, ${d} m deep`);
});

gpuTest("dispersion: over a level bed the correction makes no momentum where water breaks; over a slope what the terms' own depth makes", async () => {
  // one step from the same start with the correction (split: once, at the step's end) and without: the discharge it adds, summed
  const G = 9.81, B = 1 / 15, nx = 256, nz = 4, n = nx * nz, dt = 1 / 60, X = i => i % nx + 0.5;
  const step = async (o, dispersion) => { const s = createSWE(gpu.renderer, { nx, nz, dx: 1, order: 2, limiter: 'mc', dry: 1e-4, manning: 0, ...o, ...(dispersion ? { dispersion: { split: true, level: 0, ...dispersion } } : {}) }); s.step(dt, 2); return { hu: (await s.readback()).hu, broke: dispersion ? (await s.readHistory()).broke : null }; };
  const sum = f => { let s = 0; for (let i = nx; i < 2 * nx; i++) s += f(i); return s; };
  // 4 m of water 80 m long on 2 m, running as the jump relation has it: both its ends break at once. The momentum made, as a share of what the pressure at one end gives in the step
  const S = Math.sqrt(G * 4 * 6 / 4), mound = i => X(i) > 88 && X(i) < 168, bore = { bed: new Float32Array(n).fill(-2), water: Float32Array.from({ length: n }, (_, i) => (mound(i) ? 4 : 2)), hu: Float32Array.from({ length: n }, (_, i) => (mound(i) ? 2 * S : 0)) }, push = G * (16 - 4) / 2 * dt;
  const none = await step(bore), made = async d => { const r = await step(bore, d); assert.ok(r.broke.some(v => v > 0.5) && r.broke.some(v => v === 0)); return Math.abs(sum(i => r.hu[i] - none.hu[i])) / push; };
  const kept = await made({});
  assert.ok(kept < 1e-4, `made on the level bed: ${kept}`);
  // a hump 0.5 m high over the foot of a slope of 1:10, nothing breaks: the sum of the terms' own, 2 (B + 1/3) d d' P_xt + 3 B g d^2 d' eta_xx, within 5 % (chosen: 1 m cells over the slope's foot)
  const d = i => 10 - Math.min(7, Math.max(0, X(i) - 128) / 10), eta = i => 0.5 * Math.exp(-(((X(i) - 135) / 12) ** 2)), slope = { bed: Float32Array.from({ length: n }, (_, i) => -d(i)), water: Float32Array.from({ length: n }, (_, i) => d(i) + eta(i)) };
  const free = await step(slope), with_ = await step(slope, {}), at = i => (d(i + 1) - d(i - 1)) / 2;
  const got = sum(i => with_.hu[i] - free.hu[i]), want = -sum(i => (i % nx < 2 || i % nx > nx - 3 ? 0 : 2 * (B + 1 / 3) * d(i) * at(i) * (with_.hu[i + 1] - with_.hu[i - 1]) / 2 + 3 * B * G * dt * d(i) ** 2 * at(i) * (eta(i + 1) - 2 * eta(i) + eta(i - 1))));
  assert.ok(with_.broke.every(v => v === 0) && Math.abs(got / want - 1) < 0.05, `made over the slope: ${got} m2/s, the terms' own ${want}`);
});

gpuTest("dispersion and the gauges: how high a dry rock stands is nothing to the water beside it", async () => {
  // the 4 m bore above past a rock one cell across that no water tops, 0.25 m cells: 5 m above the still water, or 50 (the
  // smoothed bed the dispersive terms see left as the first one's). One gauge in the water beside the rock, one on it
  const G = 9.81, nx = 128, nz = 20, n = nx * nz, h1 = 2, h2 = 4, S = Math.sqrt(G * h2 * (h1 + h2) / (2 * h1)), left = i => i % nx < 40, rock = 10 * nx + 80;
  const run = async (top, dispersion) => {
    const bed = new Float32Array(n).fill(-h1), depth = i => (i === rock ? 0 : left(i) ? h2 : h1); bed[rock] = 5;
    const sim = createSWE(gpu.renderer, { nx, nz, dx: 0.25, order: 2, limiter: 'mc', manning: 0, bed, water: Float32Array.from({ length: n }, (_, i) => depth(i)), hu: Float32Array.from({ length: n }, (_, i) => (left(i) ? h2 * S * (1 - h1 / h2) : 0)), dispersion: { level: 0, ...dispersion }, gauges: [[79.8 * 0.25, 10.5 * 0.25], [80.4 * 0.25, 10.6 * 0.25]], gaugeFrames: 120 });
    sim.bed.value.array[rock] = top; sim.bed.value.needsUpdate = true;
    for (let k = 0; k < 120; k++) sim.step(1 / 60, 2);
    return { ...await sim.readback(), broke: (await sim.readHistory()).broke, gauges: await sim.readGauges() };
  };
  for (const split of [false, true]) {
    const low = await run(5, { split }), high = await run(50, { split });
    assert.ok(low.broke.some((b, i) => b > 0.5 && Math.abs(i % nx - 80) < 8) && low.h[rock] === 0, 'the bore has reached the rock, and the rock is dry');
    for (const k of ['h', 'hu', 'hv']) assert.deepEqual(high[k], low[k], `${k}, split ${split}`);
    // beside the rock: the level the wet cells have, whatever the rock's; on it: dry, at the rock's own height
    const beside = low.gauges[0], on = low.gauges[1];
    assert.deepEqual(high.gauges[0], beside);
    assert.ok(Math.abs(beside.eta[0]) < 1e-6 && Math.abs(beside.depth[0] - h1) < 1e-6, `at rest the gauge beside the rock reads ${beside.eta[0]}, ${beside.depth[0]} m deep`);
    assert.ok(on.eta.every(v => Math.abs(v - 5) < 1e-5) && on.depth.every(v => v === 0), `the gauge on the rock reads ${on.eta[0]}, ${on.depth[0]} m deep`);
  }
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

gpuTest("dispersion without a sea: the still level is the starting water's, so a basin at 12 m sloshes as one at 0, and not as without dispersion", async () => {
  // one wavelength of a standing wave in 5 m of water, its period changed by dispersion
  const nx = 80, nz = 4, n = nx * nz, run = async (level, dispersion) => {
    const sim = createSWE(gpu.renderer, { nx, nz, dx: 0.4, order: 2, limiter: 'mc', manning: 0, dry: 1e-4, bed: new Float32Array(n).fill(level - 5), water: Float32Array.from({ length: n }, (_, i) => 5 + 0.1 * Math.cos(2 * Math.PI * (i % nx + 0.5) / nx)), ...(dispersion ? { dispersion } : {}) });
    for (let k = 0; k < 240; k++) sim.step(1 / 60, 4); return (await sim.readback()).h;
  };
  const low = await run(0, {}), high = await run(12, {}), told = await run(12, { level: 12 }), none = await run(12, null), off = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
  assert.ok(off(low, none) > 0.02, `dispersion tells: ${off(low, none)} m`); assert.ok(off(high, low) < 1e-3, `at 12 m: ${off(high, low)} m off the one at 0`); assert.ok(off(told, high) < 1e-3);
});

test('dispersion: a run that starts dry without a sea says which level it needs, and none is taken beside a sea', async () => {
  const run = (settings, wet) => cook(graph('t', g => { const f = g.heightfield('f', { size: [8, 8], dx: 0.5, layers: { height: 0, water: wet ? 1 : 0, edge: 1 } }); g.shallow('s', f, { seconds: 0.1, ...settings }); }), { cacheDir: tempDir() });
  await rejectsWith('setting_range', () => run({ dispersion: {} }, false));
  await rejectsWith('setting_range', () => run({ dispersion: { level: 1 }, sea: { layer: 'edge', level: 0 } }, true));
  assert.throws(() => checkSWE({ order: 2, dispersion: { level: 1 }, sea: { weight: [], mean: 0 } }), /no level beside it/); assert.throws(() => stillLevel([0, 0], [0, 0]), /starts dry/);
  assert.ok(Math.abs(stillLevel([10, 10, 14], [2, 2, 0]) - 12) < 1e-12);
});

gpuTest('dispersion on a grid one cell wide: the water goes as in the middle of a wide one, and none of it sideways', async () => {
  // (a beach at the far end, dry above the water: whether the cells about one hold water is read across the grid too)
  const nx = 200, floor = i => Math.min(-4 + Math.max(i - 150, 0) * 0.125, 1), run = async nz => { const n = nx * nz, sim = createSWE(gpu.renderer, { nx, nz, dx: 0.5, order: 2, limiter: 'mc', manning: 0, dry: 1e-4, bed: Float32Array.from({ length: n }, (_, i) => floor(i % nx)), water: Float32Array.from({ length: n }, (_, i) => Math.max(0.4 * Math.exp(-(((i % nx - 60) / 8) ** 2)) - floor(i % nx), 0)), dispersion: { split: true } }); for (let k = 0; k < 120; k++) sim.step(1 / 60, 2); return sim.readback(); };
  const one = await run(1), wide = await run(5); let most = 0; for (let i = 0; i < nx; i++) most = Math.max(most, Math.abs(one.h[i] - wide.h[2 * nx + i]));
  if (process.env.SAY) console.log(`one cell wide against five: ${most} m apart`);
  assert.ok(most < 1e-4, `${most} m apart`); assert.ok(one.hv.every(v => Math.abs(v) < 1e-6), `sideways ${Math.max(...one.hv.map(Math.abs))} m2/s`);
});
