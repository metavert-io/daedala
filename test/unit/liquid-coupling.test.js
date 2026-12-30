// The liquid with the other water: shallow water handing volume back and forth across a region's sides (kept exactly), and a
// region at sea following the waves (the sea's orbital velocity and level at its sides).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu } from '../../src/index.js';

let gpuReason = null;
try { await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }

async function channel(still) {
  const { createLiquid } = await import('../../src/solvers/liquid.js');
  const { createSWE } = await import('../../src/solvers/swe.js');
  const { coupleShallow } = await import('../../src/solvers/liquid-swe.js');
  const gpu = await getGpu();
  // a channel 6 m x 1.2 m (cells 0.1 m), water 0.3 m deep behind a dam at x = 1.5 (or everywhere, still); the region from
  // x = 2.5 to 3.5, z = -0.5 to 0.5
  const dxs = 0.1, SNX = 60, SNZ = 12, origin = [0, -0.6];
  const bed = new Float32Array(SNX * SNZ), water = new Float32Array(SNX * SNZ);
  for (let k = 0; k < SNZ; k++) for (let i = 0; i < SNX; i++) water[k * SNX + i] = (i + 0.5) * dxs < 1.5 || still ? 0.3 : 0;
  const swe = createSWE(gpu.renderer, { nx: SNX, nz: SNZ, dx: dxs, bed, water, manning: 0, order: 2, dry: 1e-4, origin });
  const liquid = createLiquid(gpu.renderer, { nx: 20, ny: 16, nz: 20, dx: 0.05, origin: [2.5, 0, -0.5], particles: 300000, iterations: 10 });
  const cp = coupleShallow(gpu.renderer, liquid, swe, { origin, bed });
  return { gpu, swe, liquid, cp, SNX, SNZ, dxs };
}

test('shallow water through a liquid region: the volume is kept, water passes, and the footprint goes back', { skip: gpuReason ?? false }, async () => {
  const { swe, liquid, cp, SNX, SNZ, dxs } = await channel(false);
  cp.claim();
  const v0 = await cp.volumes();
  let worst = 0;
  for (let f = 0; f < 150; f++) {
    liquid.step(1 / 60, 'auto'); cp.exchange(1 / 60); swe.step(1 / 60, 8);
    if (f % 30 === 29) { const v = await cp.volumes(); worst = Math.max(worst, Math.abs(v.total - v0.total) / v0.total); }
  }
  const mid = await cp.volumes();
  assert.ok(mid.liquid > 0.05, `the region holds water: ${mid.liquid}`);
  const w = await swe.readback(); let beyond = 0; for (let k = 0; k < SNZ; k++) for (let i = 36; i < SNX; i++) beyond += w.h[k * SNX + i] * dxs * dxs;
  assert.ok(beyond > 0.05, `water came out the far side: ${beyond} m^3`);
  assert.ok(worst < 1e-5, `volume kept to ${worst}`);
  cp.retire();
  const v1 = await cp.volumes();
  assert.equal(v1.liquid, 0);
  assert.ok(Math.abs(v1.total - v0.total) / v0.total < 1e-5, `after retiring: ${v1.total} vs ${v0.total}`);
});

test('still shallow water stays still round a liquid region', { skip: gpuReason ?? false }, async () => {
  const { swe, liquid, cp, SNX, SNZ } = await channel(true);
  cp.claim();
  for (let f = 0; f < 90; f++) { liquid.step(1 / 60, 'auto'); cp.exchange(1 / 60); swe.step(1 / 60, 8); }
  const w = await swe.readback(), st = await liquid.stats();
  let um = 0; for (let c = 0; c < SNX * SNZ; c++) if (w.h[c] > 1e-3 && w.h[c] < 100) um = Math.max(um, Math.hypot(w.hu[c], w.hv[c]) / w.h[c]);
  assert.ok(um < 0.05, `shallow water still: ${um} m/s`);
  // (which particles the hand-off takes away is decided by a race on the GPU, so a single one may twitch: judge the many)
  const { pos, vel } = await liquid.readback(), sp = [];
  for (let i = 0; i < liquid.NP; i++) if (pos[i * 4 + 3] > 0.5) sp.push(Math.hypot(vel[i * 4], vel[i * 4 + 1], vel[i * 4 + 2]));
  sp.sort((a, b) => a - b);
  assert.ok(sp[Math.floor(sp.length * 0.99)] < 0.03 && st.maxSpeed < 0.2, `liquid still: 99 % under ${sp[Math.floor(sp.length * 0.99)]} m/s, fastest ${st.maxSpeed}`);
});

test('a liquid region at sea follows the waves: its level and its velocity', { skip: gpuReason ?? false }, async () => {
  const { createLiquid } = await import('../../src/solvers/liquid.js');
  const { createOcean } = await import('../../src/solvers/ocean.js');
  const { coupleOcean } = await import('../../src/solvers/liquid-ocean.js');
  const gpu = await getGpu();
  // a swell 0.3 m high, period 3 s, in water 1 m deep (wavelength 8.7 m); a box 2 m across in it
  const ocean = createOcean({ wind: 0.5, fetch: 1000, depth: 1, swell: { height: 0.3, period: 3, heading: 0 }, seed: 1 });
  const dx = 0.0625, N = 32, NY = 24, origin = [-1, 0, -1];
  const liquid = createLiquid(gpu.renderer, { nx: N, ny: NY, nz: N, dx, origin, particles: 200000, iterations: 10, sides: { x0: 'flow', x1: 'flow', z0: 'flow', z1: 'flow' } });
  const sea = coupleOcean(gpu.renderer, liquid, ocean, { level: 1 });
  sea.fillToSea();
  const surf = (g, i, k) => { let top = -1; for (let j = NY - 1; j >= 0; j--) if (g.info[(i + N * (j + NY * k)) * 4 + 1] === 1) { top = j; break; } const a = g.info[(i + N * (top + NY * k)) * 4], b = g.info[(i + N * (top + 1 + NY * k)) * 4]; return (top + 0.5 + Math.min(1, Math.max(0, (a - 0.5) / Math.max(a - b, 1e-6)))) * dx; };
  let e2 = 0, s2 = 0, ve = 0, vs = 0;
  const { FD, FO } = liquid.faceLayout, ci = 16, cj = 9, ck = 16;   // near the centre, 0.4 m under the mean level
  for (let f = 0; f < 300; f++) {
    liquid.step(1 / 60, 'auto');
    if (f % 6 === 5 && f > 120) {
      const t = (f + 1) / 60, g = await liquid.readGrid(), x = origin[0] + (ci + 0.5) * dx, z = origin[2] + (ck + 0.5) * dx;
      e2 += (surf(g, ci, ck) - 1 - ocean.heightAt(x, z, t)) ** 2; s2 += ocean.heightAt(x, z, t) ** 2;
      const u = (g.faces[(FO[0] + ci + FD[0][0] * (cj + FD[0][1] * ck)) * 4] + g.faces[(FO[0] + ci + 1 + FD[0][0] * (cj + FD[0][1] * ck)) * 4]) / 2, uo = ocean.velocityAt(x, (cj + 0.5) * dx - 1, z, t)[0];
      ve += (u - uo) ** 2; vs += uo ** 2;
    }
  }
  const surfErr = Math.sqrt(e2 / s2), velErr = Math.sqrt(ve / vs);
  assert.ok(surfErr < 0.45, `surface off the sea's by ${surfErr.toFixed(3)} of the wave's size`);
  assert.ok(velErr < 0.3, `velocity off the sea's by ${velErr.toFixed(3)} of its size`);
});

test('a region at sea with the gentler band (shape 2): at its side the crest is the sea\'s, within a cell', { skip: gpuReason ?? false }, async () => {
  const { createLiquid } = await import('../../src/solvers/liquid.js');
  const { createOcean } = await import('../../src/solvers/ocean.js');
  const { coupleOcean } = await import('../../src/solvers/liquid-ocean.js');
  const gpu = await getGpu();
  // the swell above (0.3 m, 3 s, 1 m deep) through the same box; a column two cells in from its x0 side, in the band
  const ocean = createOcean({ wind: 0.5, fetch: 1000, depth: 1, swell: { height: 0.3, period: 3, heading: 0 }, seed: 1 });
  const dx = 0.0625, N = 32, NY = 24, origin = [-1, 0, -1];
  const liquid = createLiquid(gpu.renderer, { nx: N, ny: NY, nz: N, dx, origin, particles: 200000, iterations: 10, sides: { x0: 'flow', x1: 'flow', z0: 'flow', z1: 'flow' } });
  const sea = coupleOcean(gpu.renderer, liquid, ocean, { level: 1, shape: 2 });
  sea.fillToSea();
  const surf = (g, i, k) => { let top = -1; for (let j = NY - 1; j >= 0; j--) if (g.info[(i + N * (j + NY * k)) * 4 + 1] === 1) { top = j; break; } const a = g.info[(i + N * (top + NY * k)) * 4], b = g.info[(i + N * (top + 1 + NY * k)) * 4]; return (top + 0.5 + Math.min(1, Math.max(0, (a - 0.5) / Math.max(a - b, 1e-6)))) * dx; };
  const ci = 2, ck = 16, x = origin[0] + (ci + 0.5) * dx, z = origin[2] + (ck + 0.5) * dx;
  let crestL = -Infinity, crestS = -Infinity, e2 = 0, n = 0;
  for (let f = 0; f < 300; f++) {
    liquid.step(1 / 60, 'auto');
    if (f % 6 === 5 && f > 120) {
      const t = (f + 1) / 60, g = await liquid.readGrid(), hl = surf(g, ci, ck) - 1, hs = ocean.heightAt(x, z, t);
      crestL = Math.max(crestL, hl); crestS = Math.max(crestS, hs); e2 += (hl - hs) ** 2; n++;
    }
  }
  assert.ok(Math.abs(crestL - crestS) <= dx, `the crest at the side ${crestL.toFixed(3)} m against the sea's ${crestS.toFixed(3)} (a cell ${dx})`);
  assert.ok(Math.sqrt(e2 / n) <= dx, `the surface at the side off the sea's by ${Math.sqrt(e2 / n).toFixed(3)} m rms (a cell ${dx})`);
  assert.throws(() => coupleOcean(gpu.renderer, liquid, ocean, { level: 1, shape: 0 }), /shape must be a positive exponent/);
});

test('the sea at a finite depth moves the whole water column: cosh along, sinh up (CPU and TSL agree)', { skip: gpuReason ?? false }, async () => {
  const { createOcean } = await import('../../src/solvers/ocean.js');
  const { Fn, instancedArray, instanceIndex, vec4, float } = await import('three/tsl');
  const gpu = await getGpu();
  const ocean = createOcean({ wind: 0.5, fetch: 1000, depth: 2, swell: { height: 0.4, period: 5, heading: 0.3 }, seed: 4 });
  const pts = [[0.3, -0.2, 1.1], [2.5, -1.5, -0.7], [-1.2, -1.95, 3.3]], t = 1.7;
  const at = instancedArray(Float32Array.from(pts.flatMap(p => [...p, 0])), 'vec4').toReadOnly(), out = instancedArray(pts.length, 'vec4');
  gpu.renderer.compute(Fn(() => { out.element(instanceIndex).assign(vec4(ocean.tsl.velocity(at.element(instanceIndex).xyz, float(t)), 0)); })().compute(pts.length));
  const got = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value));
  pts.forEach((p, q) => { const v = ocean.velocityAt(...p, t); for (let c = 0; c < 3; c++) assert.ok(Math.abs(v[c] - got[q * 4 + c]) < 2e-3, `point ${q} component ${c}: CPU ${v[c]} GPU ${got[q * 4 + c]}`); });
  // near the bed the flow along is still most of the surface's (shallow-ish water), not the deep-water fall-off
  const top = Math.hypot(...ocean.velocityAt(0, -0.05, 0, 0.2).filter((_, c) => c !== 1)), bed = Math.hypot(...ocean.velocityAt(0, -1.98, 0, 0.2).filter((_, c) => c !== 1));
  assert.ok(bed > 0.5 * top, `along at the bed ${bed}, near the surface ${top}`);
});

test('a region at sea can be moved: the band follows the box', { skip: gpuReason ?? false }, async () => {
  const { createLiquid } = await import('../../src/solvers/liquid.js');
  const { createOcean } = await import('../../src/solvers/ocean.js');
  const { coupleOcean } = await import('../../src/solvers/liquid-ocean.js');
  const gpu = await getGpu();
  const ocean = createOcean({ wind: 0.5, fetch: 1000, depth: 1, swell: { height: 0.3, period: 3, heading: 0 }, seed: 1 });
  const liquid = createLiquid(gpu.renderer, { nx: 16, ny: 20, nz: 16, dx: 0.0625, origin: [-0.5, 0, -0.5], particles: 80000, iterations: 6, sides: { x0: 'flow', x1: 'flow', z0: 'flow', z1: 'flow' } });
  const sea = coupleOcean(gpu.renderer, liquid, ocean, { level: 0.8 });
  sea.fillToSea();
  for (let f = 0; f < 20; f++) liquid.step(1 / 60, 'auto');
  liquid.relocate([3.5, 0, 2.5]);
  for (let f = 0; f < 90; f++) liquid.step(1 / 60, 'auto');   // the band tops the empty box up to the sea where it now is
  const { pos } = await liquid.readback(); let n = 0, out = 0;
  for (let i = 0; i < liquid.NP; i++) if (pos[i * 4 + 3] > 0.5) { n++; if (pos[i * 4] < 3.5 || pos[i * 4] > 4.5 || pos[i * 4 + 2] < 2.5 || pos[i * 4 + 2] > 3.5) out++; }
  assert.ok(n > 2000 && out === 0, `${n} particles where the box now is, ${out} outside it`);
});

test('wave sources: one wave and the open sea brought to a depth (shoaled, its phase kept at the anchor); CPU and TSL agree', { skip: gpuReason ?? false }, async () => {
  const { regularWaves, openSea, biggestSets } = await import('../../src/solvers/liquid-ocean.js');
  const { createOcean } = await import('../../src/solvers/ocean.js');
  const { Fn, instancedArray, instanceIndex, vec4, float } = await import('three/tsl');
  const gpu = await getGpu();
  // one wave, 1 m high, 6 s, in 3 m of water: its wavelength from the dispersion relation (w^2 = g k tanh k d: 30.7 m), crest
  // a half-height
  const w = regularWaves({ height: 1, period: 6, depth: 3 });
  assert.ok(Math.abs(w.w ** 2 - 9.81 * w.k * Math.tanh(w.k * 3)) < 1e-9 && Math.abs(w.wavelength - 30.72) < 0.02, `wavelength ${w.wavelength}`);
  assert.ok(Math.abs(w.heightAt(0, 0, 0) - 0.5) < 1e-9);
  // shoaling: a swell (about 8 s) from deep water into 3 m (kh about 0.45): H / H0 = sqrt(cg0 / cg), cg0 = g / 2w, cg = (w / k)
  // (1 + 2kh / sinh 2kh) / 2 (linear theory: 0.98 to 1.2 for the swell's periods there); its phase at the anchor is the open sea's
  const ocean = createOcean({ wind: 0.5, fetch: 1000, swell: { height: 1, period: 8, heading: 0 }, seed: 2 });
  const sea = openSea(ocean, { depth: 3, anchor: [10, -4], breaking: 10 });
  for (const c of sea.components.filter(c => c.a > 0.01)) {
    const k = Math.hypot(c.kx, c.kz), cg = (c.w / k) * 0.5 * (1 + 2 * k * 3 / Math.sinh(2 * k * 3)), ks = Math.sqrt(9.81 / (2 * c.w) / cg);
    assert.ok(Math.abs(c.w ** 2 - 9.81 * k * Math.tanh(k * 3)) < 1e-9 && Math.abs(c.ks - ks) < 1e-9 && c.ks > 0.9 && c.ks < 1.25, `shoaling coefficient ${c.ks} (${ks})`);
  }
  const sea0 = openSea(ocean, { depth: 3, anchor: [10, -4], breaking: 10 }), t = 3.3;
  // (at the anchor, the same sum as the open sea's linear part, each wave scaled by its coefficient)
  let open = 0; for (const v of ocean.waves) open += v.a * Math.cos(v.kx * 10 + v.kz * -4 - v.w * t + v.phase) * (sea0.components[ocean.waves.indexOf(v)].ks);
  assert.ok(Math.abs(sea0.heightAt(10, -4, t) - open) < 1e-9);
  // depth-limited: a gale's sea in 1 m is held to Hs 0.6 m
  const gale = openSea(createOcean({ wind: 20, fetch: 50000, seed: 3 }), { depth: 1 });
  assert.ok(Math.abs(gale.Hs - 0.6) < 1e-6, `Hs ${gale.Hs}`);
  // CPU and TSL agree (height and velocity), for both
  const pts = [[0.3, -0.4, 1.1, 0.7], [5.5, -2.2, -3.0, 4.1]];
  for (const src of [w, sea]) {
    const at = instancedArray(Float32Array.from(pts.flat()), 'vec4').toReadOnly(), out = instancedArray(pts.length * 2, 'vec4');
    gpu.renderer.compute(Fn(() => { const p = at.element(instanceIndex); out.element(instanceIndex.mul(2)).assign(vec4(src.tsl.velocity(p.xyz, p.w), src.tsl.height(p.xz, p.w))); })().compute(pts.length));
    const got = new Float32Array(await gpu.renderer.getArrayBufferAsync(out.value));
    pts.forEach(([x, y, z, tt], q) => {
      const v = src.velocityAt(x, y, z, tt), h = src.heightAt(x, z, tt);
      for (let c = 0; c < 3; c++) assert.ok(Math.abs(v[c] - got[q * 8 + c]) < 2e-3, `velocity ${c}: CPU ${v[c]} GPU ${got[q * 8 + c]}`);
      assert.ok(Math.abs(h - got[q * 8 + 3]) < 2e-3, `height: CPU ${h} GPU ${got[q * 8 + 3]}`);
    });
  }
  // the biggest sets: the start of the highest-running stretch
  const t0 = biggestSets(sea, 10, -4, { span: 120, window: 10 });
  assert.ok(t0 >= 0 && t0 <= 120);
});

test('a region at sea bakes a stretch of big sets into a streamed cache, the sea\'s clock and level kept with it', { skip: gpuReason ?? false }, async () => {
  const { graph, cook } = await import('../../src/index.js');
  const { tempDir } = await import('./helpers.js');
  const { createCachePlayer } = await import('../../src/cache/player.js');
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const top = tempDir(), dir = join(top, 'sets');
  // (a graph with no scene file writes inside the working folder: the test runs in its own)
  const prev = process.cwd(); process.chdir(top);
  const { values } = await cook(graph('t', g => {
    g.liquid('pier', [], { min: [-1, -1, -1], max: [1, 0.8, 1], dx: 0.125, seconds: 1, fps: 30, pressure: 'multigrid', cycles: 2,
      sea: { ocean: { wind: 12, fetch: 20000, swell: { height: 1.2, period: 9 }, seed: 4 }, depth: 4, sides: ['x0', 'x1', 'z0', 'z1', 'y0'], time: 'biggest', search: 120 },
      cache: { dir, fps: 15 } });
  }), { cacheDir: tempDir() }).finally(() => process.chdir(prev));
  const d = values.get('pier').detail.liquid;
  assert.equal(d.cache.frames, 16);
  const M = JSON.parse(readFileSync(join(dir, 'cache.json'), 'utf8'));
  assert.equal(M.meta.sea.time0, d.sea.time0);
  assert.equal(M.meta.sea.depth, 4);
  assert.ok(d.sea.time0 > 0, 'it starts where the sets run highest, not at 0');
  const gpu = await getGpu(), player = createCachePlayer(gpu.renderer, { load: async f => readFileSync(join(dir, f)), loop: false });
  await player.ready; await player.settle(0.5);
  const pos = new Float32Array(await gpu.renderer.getArrayBufferAsync(player.buffers.base.value));
  let n = 0; for (let i = 0; i < player.NP; i++) if (pos[i * 4 + 3] > 0.5) n++;
  assert.ok(n > 5000, `${n} particles in the frame at 0.5 s`);
});

test('a region at sea comes out the same every time: which particles go and which slots new ones take do not depend on the GPU\'s order of work', { skip: gpuReason ?? false }, async () => {
  const { createLiquid } = await import('../../src/solvers/liquid.js');
  const { createOcean } = await import('../../src/solvers/ocean.js');
  const { coupleOcean } = await import('../../src/solvers/liquid-ocean.js');
  const gpu = await getGpu();
  // the sea region above, run twice from the same start; particles are compared by where they are (their slots may differ)
  const run = async () => {
    const ocean = createOcean({ wind: 0.5, fetch: 1000, depth: 1, swell: { height: 0.3, period: 3, heading: 0 }, seed: 1 });
    const liquid = createLiquid(gpu.renderer, { nx: 32, ny: 24, nz: 32, dx: 0.0625, origin: [-1, 0, -1], particles: 200000, iterations: 10, sides: { x0: 'flow', x1: 'flow', z0: 'flow', z1: 'flow' } });
    const sea = coupleOcean(gpu.renderer, liquid, ocean, { level: 1 });
    sea.fillToSea();
    for (let f = 0; f < 240; f++) liquid.step(1 / 60, 2);
    const { pos } = await liquid.readback(), rows = [];
    for (let i = 0; i < pos.length / 4; i++) if (pos[i * 4 + 3] > 0.5) rows.push(`${pos[i * 4]},${pos[i * 4 + 1]},${pos[i * 4 + 2]}`);
    return rows.sort();
  };
  const a = await run(), b = await run();
  assert.ok(a.length > 10000, `${a.length} particles`);
  assert.equal(b.length, a.length, 'as many particles both times');
  assert.ok(a.every((r, i) => r === b[i]), `the particles differ: ${a.filter((r, i) => r !== b[i]).length} of ${a.length}`);
});

test('a region at sea at its capacity keeps its free list true: every particle removed is a free slot again, none lost', { skip: gpuReason ?? false }, async () => {
  const { createLiquid } = await import('../../src/solvers/liquid.js');
  const { regularWaves, coupleOcean } = await import('../../src/solvers/liquid-ocean.js');
  const gpu = await getGpu();
  // (the box holds fewer particles than the sea fills it with, so the sea's inflow runs the free list out every substep; the
  // particles the zone then removed while the list's top was below 0 were written outside it, their slots lost for good:
  // 175 of 100 000 in this run)
  const NP = 100000;
  const liquid = createLiquid(gpu.renderer, { nx: 32, ny: 24, nz: 32, dx: 0.0625, origin: [-1, 0, -1], particles: NP, iterations: 10, sides: { x0: 'flow', x1: 'flow', z0: 'flow', z1: 'flow' } });
  const sea = coupleOcean(gpu.renderer, liquid, regularWaves({ height: 0.3, period: 2 }), { level: 1 });
  sea.fillToSea();
  for (let f = 0; f < 120; f++) liquid.step(1 / 60, 2);
  const st = await liquid.stats(), { pos } = await liquid.readback();
  const free = new Int32Array(await gpu.renderer.getArrayBufferAsync(liquid.buffers.free.value));
  let alive = 0; for (let i = 0; i < NP; i++) if (pos[i * 4 + 3] > 0.5) alive++;
  assert.ok(st.free >= 0, `the free list's top ${st.free}`);
  assert.ok(st.removed > 0, 'the zone removed particles');
  assert.equal(st.alive, alive, 'the count of particles alive is the particles marked alive');
  const slots = new Set();
  for (let k = 0; k < st.free; k++) { const s = free[k]; assert.ok(s >= 0 && s < NP && !slots.has(s) && !(pos[s * 4 + 3] > 0.5), `free slot ${k}: ${s}`); slots.add(s); }
  assert.equal(alive + st.free, NP, 'every slot alive or free');
});

test('the biggest sets are searched within a bound: a search longer than the samples allowed is refused before any is made', async () => {
  const { biggestSets, regularWaves, BIGGEST_SAMPLES } = await import('../../src/solvers/liquid-ocean.js');
  const sea = regularWaves({ height: 1, period: 5 });
  // (before, a search of 2e8 s allocated 800 million samples and ran for minutes; 1e12 s failed to allocate)
  for (const span of [2e8, 1e12, Infinity, NaN, -1]) assert.throws(() => biggestSets(sea, 0, 0, { span, window: 20 }), /biggestSets/, `span ${span}`);
  assert.throws(() => biggestSets(sea, 0, 0, { span: 600, window: 20, step: 0 }), /biggestSets/);
  assert.ok(BIGGEST_SAMPLES >= (86400 + 3600) / 0.25, 'a day of search and an hour of run, at the quarter second');
  assert.equal(biggestSets(sea, 0, 0, { span: 0, window: 0 }), 0);
  const t = biggestSets(sea, 0, 0, { span: 60, window: 10 });
  assert.ok(t >= 0 && t <= 60);
});

test('the sea\'s volumes in and out are counted in particles: net and gained the very same number when every particle is accounted for', async () => {
  const { fluxBetween } = await import('../../src/solvers/liquid-ocean.js');
  // 80 particles of 0.15 m cells are 0.03375 m^3: on the edge of the report's rounding to four places. Summed as differences
  // of volumes, net and gained came out a few 1e-15 apart and rounded to 0.0338 and 0.0337 (a check of the balance failed
  // on a run that kept every particle); from the counts they are one number.
  const Vp = 0.15 ** 3 / 8, r = v => +v.toFixed(4);
  let s = 7; const R = () => (s = (s * 16807) % 2147483647) % 20000;
  let apartBefore = 0;
  for (let t = 0; t < 1000; t++) {
    const c0 = { inflow: 1000 + R(), added: R(), removed: R(), left: R() }, alive0 = 150000 + R();
    const d = { inflow: 124000 + R(), added: 13000 + R(), removed: 15000 + R() };
    const c1 = { inflow: c0.inflow + d.inflow, added: c0.added + d.added, removed: c0.removed + d.removed, left: c0.left + d.inflow + d.added - d.removed - 80 };
    const f = fluxBetween({ counts: c0, alive: alive0 }, { counts: c1, alive: alive0 + 80 }, Vp);
    assert.equal(f.imbalance, 0);
    assert.equal(f.net, f.gained);
    assert.equal(r(f.net), r(f.gained));
    const vol = k => c1[k] * Vp - c0[k] * Vp, before = vol('inflow') + vol('added') - vol('removed') - vol('left');
    if (r(before) !== r((alive0 + 80) * Vp - alive0 * Vp)) apartBefore++;
  }
  assert.ok(apartBefore > 100, `the old way rounded ${apartBefore} of 1000 apart`);
  // a particle lost without being counted is an imbalance of one
  assert.equal(fluxBetween({ counts: { inflow: 0, added: 0, removed: 0, left: 0 }, alive: 10 }, { counts: { inflow: 5, added: 0, removed: 0, left: 0 }, alive: 14 }, Vp).imbalance, 1);
});

test('a region at sea at its capacity reports every particle accounted for (imbalance 0): none lost from the free list', { skip: gpuReason ?? false }, async () => {
  const { graph, cook } = await import('../../src/index.js');
  const { tempDir } = await import('./helpers.js');
  // (with the zone removing particles while the free list's top was below 0, these came out 103 and 92 particles short)
  for (const particles of [12000, 16000]) {
    const { values } = await cook(graph('s', g => g.liquid('sea', [], { min: [-1, -0.6, -1], max: [1, 0.6, 1], dx: 0.1, seconds: 3, fps: 30, substeps: 1, maxSubsteps: 4, pressure: 'multigrid', cycles: 3, particles, sea: { waves: { height: 0.3, period: 2 }, settle: 0.5 } })), { cacheDir: tempDir() });
    const f = values.get('sea').detail.liquid.sea.flux;
    assert.equal(f.imbalance, 0, `${particles}: ${JSON.stringify(f)}`);
    assert.equal(f.net, f.gained);
    assert.ok(f.added > 0 && f.removed > 0 && f.out > 0, 'the zone added and removed, and water left');
  }
});
