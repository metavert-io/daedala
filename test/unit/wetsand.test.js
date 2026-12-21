// wetsand: wet sand under the swash (ported from Swash), on a stand-in for the shallow-water solver whose water is set by hand.
// The ground water spreads as a Boussinesq aquifer (a step in it, erfc; a tide at a vertical beach face, Nielsen 1990), and
// water moving between it and the surface is conserved; bed load is Meyer-Peter and Mueller's above Shields' threshold and
// nothing below it, the bed moving by the Exner equation and never cut below its floor; the surface's moisture settles to the
// damp band capillary rise holds over the table (Hallin et al. 2023); swash marks are laid at the end of an up-rush.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { getGpu, closeGpu } from '../../src/host/gpu.js';
import { createWetSand, bedLoad, criticalShields, strickler, retained, band } from '../../src/solvers/wetsand.js';
import { instancedArray, uniform } from 'three/tsl';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tempDir } from './helpers.js';

let gpu = null, gpuReason = null;
try { gpu = await getGpu(); } catch (e) { gpuReason = `no WebGPU here: ${e.message}`; }
const gpuTest = (name, fn) => test(name, { skip: gpuReason ?? false }, fn);
after(closeGpu);

// a stand-in for createSWE: the water's state (h, hu, hv, foam h) and the bed, set by hand
function fakeWater(nx, nz, dx, bed, state) {
  const watA = instancedArray(Float32Array.from(state ?? new Float32Array(nx * nz * 4)), 'vec4');
  return { NX: nx, NZ: nz, cell: dx, watA, bed: instancedArray(Float32Array.from(bed), 'float').toReadOnly(), U: { dry: uniform(1e-4), manning: uniform(0.03) } };
}
const setWater = (sim, state) => { sim.watA.value.array.set(state); sim.watA.value.needsUpdate = true; };
// the complementary error function (Abramowitz and Stegun 7.1.26, |error| < 1.5e-7)
const erfc = x => { const s = x < 0 ? -1 : 1, a = Math.abs(x), t = 1 / (1 + 0.3275911 * a), y = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-a * a); return s > 0 ? y : 2 - y; };

test('the laws on the CPU: Shields, Strickler, Meyer-Peter and Mueller, the retention curve', () => {
  // 0.3 mm quartz sand in water: D* 7.6, Shields' threshold about 0.037 (Soulsby and Whitehouse 1997)
  assert.ok(Math.abs(criticalShields(3e-4) - 0.0375) < 0.001, `${criticalShields(3e-4)}`);
  assert.ok(Math.abs(strickler(3e-4) - 0.01224) < 1e-4);
  assert.equal(bedLoad(0.15, 0.05), 0, 'slow water moves no sand');
  const q = bedLoad(1, 0.05, { cap: false }), theta = strickler(3e-4) ** 2 / (Math.cbrt(0.05) * 1.65 * 3e-4);
  assert.ok(Math.abs(q / (8 * (theta - criticalShields(3e-4)) ** 1.5 * Math.sqrt(1.65 * 9.81 * 2.7e-11)) - 1) < 1e-9);
  // the retention curve: nearly saturated 0.2 m over the table, a third at 0.5 m, 0.12 at 1 m (Hallin et al. 2023)
  assert.ok(retained(0.2) > 0.9 && Math.abs(retained(0.5) - 0.36) < 0.05 && Math.abs(retained(1) - 0.12) < 0.03, `${retained(0.2)} ${retained(0.5)} ${retained(1)}`);
  assert.ok(band(1) === 0 && band(0.3) > 0.6);
});

gpuTest('a step in the ground water spreads as erfc(x / 2 sqrt(kappa t)), kappa = K D / S_y', async tc => {
  const nx = 240, nz = 2, dx = 0.5, bed = new Float32Array(nx * nz).fill(5), table = new Float32Array(nx * nz);
  for (let i = 0; i < nx * nz; i++) table[i] = (i % nx) < nx / 2 ? 1 : 0;
  const sim = fakeWater(nx, nz, dx, bed), K = 1e-3, D = 3, Sy = 0.3, kappa = K * D / Sy;
  const sand = createWetSand(gpu.renderer, { sim, table, conductivity: K, aquifer: D, drainable: Sy });
  const dt = 2, steps = 1500;   // (kappa dt / dx^2 = 0.08)
  for (let k = 0; k < steps; k++) sand.step(dt);
  const r = await sand.readback(), t = dt * steps;
  let worst = 0;
  for (let i = 0; i < nx; i++) {
    const x = (i + 0.5 - nx / 2) * dx, want = 0.5 * erfc(x / (2 * Math.sqrt(kappa * t)));
    worst = Math.max(worst, Math.abs(r.table[i] - want));
  }
  tc.diagnostic(`largest difference from erfc: ${worst.toExponential(2)} m on a 1 m step`);
  assert.ok(worst < 0.005, `largest difference ${worst} m`);
});

gpuTest('a tide at a vertical beach face: the water table rises and falls inland, its range falling as exp(-k x) and lagging by k x (Nielsen 1990)', async t => {
  // the sea in the first two columns (bed 2 m down, water to the tide's level); the beach 4 m high, the table under it
  const nx = 120, nz = 2, dx = 1, sea = 2, bed = new Float32Array(nx * nz), K = 2e-3, D = 4, Sy = 0.3, kappa = K * D / Sy;
  for (let i = 0; i < nx * nz; i++) bed[i] = (i % nx) < sea ? -2 : 4;
  const sim = fakeWater(nx, nz, dx, bed), sand = createWetSand(gpu.renderer, { sim, table: 0, conductivity: K, aquifer: D, drainable: Sy, seepage: 0.02, floor: bed });   // (a face of rock: it never slumps)
  const T = 3 * 3600, A = 0.5, w = 2 * Math.PI / T, dt = 15, steps = Math.round(4 * T / dt);   // (kappa dt / dx^2 = 0.4: stable under 0.5 in 1-D)
  const state = new Float32Array(nx * nz * 4), probes = [6, 12, 18], rec = probes.map(() => []), times = [];
  for (let k = 0; k < steps; k++) {
    const t = k * dt, tide = A * Math.sin(w * t);
    for (let z = 0; z < nz; z++) for (let i = 0; i < sea; i++) state[(z * nx + i) * 4] = tide + 2;
    setWater(sim, state); sand.step(dt);
    if (t >= 3 * T && k % 8 === 0) { const r = await sand.readback(); probes.forEach((p, j) => rec[j].push(r.table[p])); times.push(t + dt); }
  }
  // each probe's range and phase over the last tide, by its first Fourier coefficient
  const kk = Math.sqrt(w / (2 * kappa));
  probes.forEach((p, j) => {
    let c = 0, s = 0, m = 0; rec[j].forEach(v => { m += v; }); m /= rec[j].length;
    rec[j].forEach((v, n) => { c += (v - m) * Math.cos(w * times[n]); s += (v - m) * Math.sin(w * times[n]); });
    const amp = 2 * Math.hypot(c, s) / rec[j].length, lag = Math.atan2(-c, s);
    const x = (p + 0.5) - (sea - 0.5);   // (metres from the face: the probe's centre from the last sea cell's, where the head is the tide's)
    const ampWant = A * Math.exp(-kk * x), lagWant = kk * x;
    t.diagnostic(`x ${x} m: range ${amp.toFixed(4)} (Nielsen ${ampWant.toFixed(4)}), lag ${lag.toFixed(3)} rad (${lagWant.toFixed(3)})`);
    assert.ok(Math.abs(amp / ampWant - 1) < 0.03, `x ${x}: range ${amp} vs ${ampWant}`);
    assert.ok(Math.abs(lag - lagWant) < 0.03, `x ${x}: lag ${lag} vs ${lagWant} rad`);
  });
});

gpuTest('water soaking in and seeping out is conserved: the surface water plus the drainable porosity times the table', async () => {
  const nx = 40, nz = 30, dx = 0.25, n = nx * nz, bed = new Float32Array(n), table = new Float32Array(n), state = new Float32Array(n * 4);
  for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
    const i = z * nx + x; bed[i] = 0.02 * x + 0.1 * Math.sin(z * 0.4);
    table[i] = x < 8 ? bed[i] + 0.2 : bed[i] - 0.5;        // a seepage face low down, dry sand above
    if (x > 20 && x < 30 && z > 10 && z < 20) state[i * 4] = 0.03;   // a puddle on the dry sand
  }
  const sim = fakeWater(nx, nz, dx, bed, state), sand = createWetSand(gpu.renderer, { sim, table, conductivity: 1e-3 });
  const a = await sand.totals(-2);
  for (let k = 0; k < 400; k++) sand.step(1 / 30);
  const b = await sand.totals(-2), w = new Float32Array(await gpu.renderer.getArrayBufferAsync(sim.watA.value));
  assert.ok(Math.abs(b.total - a.total) < 1e-5 * a.total, `${a.total} -> ${b.total}`);
  // the puddle soaked in, at least in part; water seeped out of the face below
  let puddle = 0, face = 0;
  for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) { const i = z * nx + x; if (x > 20 && x < 30 && z > 10 && z < 20) puddle += w[i * 4]; if (x < 8) face += w[i * 4]; }
  assert.ok(puddle < 0.03 * 81 * 0.9, `the puddle: ${puddle / 81} m deep on average`);
  assert.ok(face > 0, 'the seepage face is wet');
});

gpuTest('bed load: Meyer-Peter and Mueller over Shields, by the Exner equation, never below the floor; slow water moves nothing', async t => {
  const nx = 60, nz = 6, dx = 0.25, n = nx * nz, bed = new Float32Array(n), floor = new Float32Array(n), h = 0.05;
  for (let i = 0; i < n; i++) floor[i] = (i % nx) < 20 ? 0 : -1;   // rock (no sand on it) for the first 20 columns
  const run = async (u, steps, dt) => {
    const state = new Float32Array(n * 4); for (let i = 0; i < n; i++) { state[i * 4] = h; state[i * 4 + 1] = h * u; }
    const sim = fakeWater(nx, nz, dx, bed, state), sand = createWetSand(gpu.renderer, { sim, floor, table: -5 });
    // (hold the water as set: the stand-in has no flow of its own, and nothing soaks in at a table 5 m down... until it does)
    for (let k = 0; k < steps; k++) { setWater(sim, state); sand.step(dt); }
    return sand.readback();
  };
  const slow = await run(0.15, 20, 0.05);
  assert.ok(slow.bed.every(v => v === 0), 'u 0.15 m/s in 5 cm: under the threshold, the bed is untouched');
  const dt = 0.05, steps = 4, fast = await run(1, steps, dt), q = bedLoad(1, h);
  t.diagnostic(`1 m/s in 5 cm: q ${q.toExponential(3)} m^2/s; the first sandy column fell ${(-fast.bed[20]).toExponential(4)} m against ${(q * dt * steps / (0.6 * dx)).toExponential(4)}`);
  const want = q * dt * steps / (0.6 * dx);   // the first sandy column loses what it carries away, over the packing
  for (let z = 0; z < nz; z++) {
    assert.ok(Math.abs(-fast.bed[z * nx + 20] / want - 1) < 1e-3, `drop ${-fast.bed[z * nx + 20]} vs ${want}`);
    assert.equal(fast.bed[z * nx + 10], 0, 'the rock upstream keeps its height: nothing to take');
    assert.ok(Math.abs(fast.bed[z * nx + 35]) < 1e-9, 'uniform load: nothing changes inside the patch');
  }
  let sum = 0; for (const v of fast.bed) sum += v;
  assert.ok(Math.abs(sum) < 1e-6, `sand conserved (${sum})`);
  assert.ok(fast.bed[nx - 1] > 0, 'it piles against the far wall');
});

gpuTest('the surface: soaked under water, then drains to the damp band the table holds; the film fades; marks at the end of an up-rush', async () => {
  const nx = 30, nz = 4, dx = 0.25, n = nx * nz, bed = new Float32Array(n), state = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) bed[i] = 0.04 * (i % nx);   // 1:25 up toward +x
  const sim = fakeWater(nx, nz, dx, bed, state), sand = createWetSand(gpu.renderer, { sim, table: 0, dry: 3600 });
  // a thin up-rush over the first 12 columns, stopping there, for half a second
  for (let i = 0; i < n; i++) if (i % nx < 12) state[i * 4] = i % nx === 11 ? 0.004 : 0.02;
  for (let k = 0; k < 15; k++) { setWater(sim, state); sand.step(1 / 30); }
  let r = await sand.readback();
  assert.ok(r.moisture[5] > 0.95 && r.film[5] > 0.95, 'soaked and filmed under the water');
  assert.ok(r.marks[11] > 0 && r.marks[5] === 0 && r.marks[20] === 0, `a mark at the up-rush's end only (${r.marks[11]})`);
  // the water gone: a minute later the surface is back on the damp band over its table
  state.fill(0);
  for (let k = 0; k < 1800; k++) { setWater(sim, state); sand.step(1 / 30); }
  r = await sand.readback();
  for (const i of [3, 8, 15, 25]) {
    const want = band(bed[i] - r.table[i]);
    assert.ok(r.moisture[i] >= want - 1e-3 && r.moisture[i] < want + 0.06, `x ${i}: ${r.moisture[i]} vs the band's ${want}`);
  }
  assert.ok(r.film[5] < 0.01, 'the film has gone');
  assert.ok(r.marks[11] > 0, 'the mark stays');
});

gpuTest('the ground water and the water above it change together, the same on every run: no cell reads a depth another is writing', async () => {
  // standing water 2 to 52 mm deep on sand saturated to its surface, its bed and so its heads uneven, on a grid wide enough for
  // many workgroups: 30 steps of the exchange, twice. The water above and in the sand kept within 1e-8 of what there was
  // (chosen: float rounding), and the two runs' water the same to the last bit
  const run = async () => {
    const nx = 256, nz = 256, dx = 0.1, n = nx * nz, bed = new Float32Array(n), state = new Float32Array(n * 4);
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < n; i++) { bed[i] = 0.02 * Math.sin(i * 0.37) + 0.01 * rnd(); state[i * 4] = 0.002 + 0.05 * rnd(); }
    const sim = fakeWater(nx, nz, dx, bed, state), sand = createWetSand(gpu.renderer, { sim, table: Float32Array.from(bed), conductivity: 1e-3, aquifer: 3, drainable: 0.3, floor: bed, transport: 0 });
    const before = await sand.totals(-1);
    for (let k = 0; k < 30; k++) sand.step(1 / 60);
    const after = await sand.totals(-1), w = new Float32Array(await gpu.renderer.getArrayBufferAsync(sim.watA.value));
    return { drift: Math.abs(after.total - before.total) / before.total, depths: Array.from({ length: n }, (_, i) => w[i * 4]) };
  };
  const a = await run(), b = await run();
  assert.ok(a.drift < 1e-8 && b.drift < 1e-8, `water kept to ${a.drift} and ${b.drift}`);
  let differ = 0; for (let i = 0; i < a.depths.length; i++) if (a.depths[i] !== b.depths[i]) differ++;
  assert.equal(differ, 0, `${differ} cells' water differs between two runs`);
});

test("the sand's substeps are counted before it runs: a field of tenth-millimetre cells is refused, not run", () => {
  // 20 x 20 cells of 0.1 mm, a second at one frame: its bed would take 41.7 million substeps in the frame (slumping's explicit
  // diffusion), its ground water 2.5 million; past shallow's work. Run in a child with a time limit: before the substeps were
  // counted it tried to queue them all
  const index = fileURLToPath(new URL('../../src/index.js', import.meta.url));
  const r = spawnSync(process.execPath, ['--max-old-space-size=2048', '--input-type=module', '-e', `import { graph, cook } from ${JSON.stringify(index)};
let out = { code: 'cooked' };
try { await cook(graph('tiny', g => { const f = g.heightfield('f', { size: [0.002, 0.002], dx: 1e-4, layers: { height: 0, water: 0 } }); g.shallow('s', f, { seconds: 1, fps: 1, sand: { table: -1 } }); }), { cacheDir: process.argv[1] }); } catch (e) { out = { code: e.code ?? String(e), message: e.message }; }
console.log(JSON.stringify(out)); process.exit(0);`, tempDir()], { encoding: 'utf8', timeout: 60000 });
  assert.equal(r.status, 0, `stopped: ${r.signal ?? r.status} ${r.stderr.slice(-300)}`);
  const out = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.equal(out.code, 'over_limit', JSON.stringify(out));
});

test("the sand's bed asking for too many substeps is told what changes them: its cells and its frames", async () => {
  // 1 mm cells at one frame a second: the bed would take 416,667 substeps in a frame (slumping's explicit diffusion), past
  // the 100,000 a frame may have; its conductivity and aquifer do not change that
  const { graph, cook } = await import('../../src/index.js'), { rejectsWith } = await import('./helpers.js');
  const e = await rejectsWith('too_big', () => cook(graph('fine', g => { const f = g.heightfield('f', { size: [0.05, 0.05], dx: 1e-3, layers: { height: 0, water: 0 } }); g.shallow('s', f, { seconds: 1, fps: 1, sand: { table: -1 } }); }), { cacheDir: tempDir() }));
  assert.match(e.message, /bed's/);
  assert.match(e.hint, /cells/); assert.doesNotMatch(e.hint, /conductivity|aquifer/);
});
