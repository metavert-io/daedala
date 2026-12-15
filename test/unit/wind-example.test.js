// The wind example's own op (examples/wind/plugins/windtunnel.js: windslices): what one run may ask for is bounded when the
// graph is built, and the probes' spectra end on any record, however short.
//
//   - a record of fewer than four steps after the spin-up once looped without end in the shedding's spectrum (its stretch
//     and its hop were 0), filling memory until Node stopped; a record too short for a spectrum gives null now;
//   - the run's steps, the probes and what they record, the spectra's work and the grid the slices are resampled onto were
//     unbounded (a long measure allocated a 16 GB record, a fine grid 10^15 cells).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validateSettings } from '../../src/graph/graph.js';
import { DaedalaError } from '../../src/index.js';
import { tempDir } from './helpers.js';

const PLUGIN = fileURLToPath(new URL('../../examples/wind/plugins/windtunnel.js', import.meta.url));
const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));
const mod = await import(PLUGIN), { default: plugin, plan, spectra, WIND_LIMITS } = mod;
const op = plugin.ops.find(o => o.name === 'windslices');

// a small tunnel round a ball, a probe behind it; `extra` changes it
const base = { min: [-1, 0, -1.02], max: [1.4, 1, 1.02], dx: 0.1, inflow: 1, fps: 30, substeps: 1, iterations: 10, spinup: 0.1, slices: 1, every: 1 / 30, gridMin: [-0.5, 0, -0.5], gridMax: [0.5, 0.8, 0.5], gridDx: 0.1, wake: [[0.3, 0.1, -0.3], [1, 0.8, 0.3]], probes: [[0.8, 0.4, 0.05]], measure: 0, base: 0 };
const settings = extra => validateSettings(op, { ...base, ...extra }, 'w');
const refused = (extra, code = 'setting_range') => assert.throws(() => settings(extra), e => e instanceof DaedalaError && e.code === code, JSON.stringify(extra).slice(0, 120));

test('the spectra end on a record of any length; too short a record for one gives null, not a frequency of 0', () => {
  for (let n = 1; n <= 40; n++) {
    const first = 3, steps = first + n, rec = Float32Array.from({ length: steps * 4 * 2 }, (_, i) => Math.sin(i * 0.7));
    const r = spectra(rec, [[0, 0, 0], [1, 0, 0]], { first, steps, fps: 30 });
    assert.equal(r.probes.length, 2);
    if (n < 8) assert.equal(r.probes[0].frequency, null, `n = ${n}: no frequency`); else assert.ok(r.probes[0].frequency > 0, `n = ${n}: a frequency`);
    if (n < 24) assert.equal(r.shedding, null, `n = ${n}: no shedding`); else { assert.ok(r.shedding.frequency > 0, `n = ${n}`); assert.equal(r.shedding.stretches, 3); }
    for (const p of r.probes) assert.ok(p.mean.every(Number.isFinite) && p.std.every(Number.isFinite));
  }
  // no probes: nothing to measure
  assert.deepEqual(spectra(new Float32Array(0), [], { first: 0, steps: 100, fps: 30 }), { probes: [], shedding: null });
});

test('the example\'s own settings are within the bounds, at the slowest and the fastest wind its scene allows', () => {
  for (const wind of [0.5, 2, 8]) {
    const every = 0.4 / wind, fps = Math.round(6 / every);
    const p = plan(settings({ fps, every: 6 / fps, spinup: 20 / wind, slices: 25, measure: 60 / wind, probes: Array.from({ length: 42 }, (_, i) => [0.5 + (i % 7) * 0.1, 0.5, -0.5 + Math.floor(i / 7) * 0.1]) }));
    assert.ok(p.steps < WIND_LIMITS.steps / 50, `${p.steps} steps at ${wind} m/s`);
  }
});

test('every windslices setting has a bound, as the core ops\' do: object and array settings a check, counts and durations a max', () => {
  // (the rules of security-settings.test.js, which walks the core's ops; this op is a project plugin's)
  const durations = ['spinup', 'measure', 'every'];
  for (const [k, spec] of Object.entries(op.settings)) {
    if (['object', 'array', 'any'].includes(spec.type)) assert.equal(typeof spec.check, 'function', `${k}: a check`);
    if (spec.type === 'int') assert.ok(spec.max !== undefined, `${k}: a max`);
    if (durations.includes(k)) assert.ok(spec.max !== undefined, `${k}: a max`);
  }
  assert.equal(typeof op.check, 'function', 'what the settings ask for together is checked when the graph is built');
});

test('settings that asked for an endless run, a huge record or grid, or a spectrum of hours are refused when the graph is built', () => {
  refused({ measure: 1e6 });                                          // above the setting's max
  refused({ measure: 3600, fps: 1000 });                              // 3.6 million steps
  refused({ spinup: 3600, fps: 100 });                                // 360 000 steps
  refused({ every: 3600, slices: 200 });                              // 720 000 steps
  refused({ every: 1e-3 });                                           // not a whole step at 30 fps (0.03 steps)
  refused({ probes: Array.from({ length: 257 }, () => [0.8, 0.4, 0.05]) }, 'setting_type');
  refused({ probes: [[0.8, 0.4]] }, 'setting_type');
  refused({ probes: [[50, 0.4, 0.05]] });                             // outside the tunnel
  refused({ probes: Array.from({ length: 256 }, () => [0.8, 0.4, 0.05]), measure: 3600, fps: 27 });   // 25 M records
  refused({ probes: Array.from({ length: 100 }, () => [0.8, 0.4, 0.05]), measure: 300, fps: 30 });   // 9000^2 * 101
  refused({ gridMin: [0, 0, 0], gridMax: [100, 100, 100], gridDx: 0.001 });   // 10^15 cells
  refused({ gridMin: [0, 0, 0], gridMax: [10, 10, 10], gridDx: 0.05, slices: 100 });   // 8 M cells, 401 layers
  refused({ gridMin: [1, 0, 0], gridMax: [0, 1, 1] });                // a grid of no cells
  refused({ wake: [[0, 0, 0]] }, 'setting_type');
  refused({ max: [1e4, 1e4, 1e4], dx: 1 }, 'too_big');                // 10^12 tunnel cells
  // and within them it plans as before
  const p = plan(settings({ measure: 1 }));
  assert.deepEqual([p.first, p.steps, p.n, p.per0], [3, 33, 30, 1]);
});

// (on the GPU, in a child with a time and a memory limit: before the fix this filled memory until Node stopped)
test('a run with fewer than four steps after the spin-up ends, its shedding null', { timeout: 180000 }, () => {
  const child = measure => spawnSync(process.execPath, ['--max-old-space-size=1024', '--input-type=module', '-e', `
import plugin from ${JSON.stringify(PLUGIN)};
import { Geometry, Field, DaedalaError, getGpu, closeGpu } from ${JSON.stringify(INDEX)};
const op = plugin.ops.find(o => o.name === 'windslices');
const dims = [24, 14, 24], dx = 0.1, origin = [-1.2, -0.2, -1.2], sdf = new Float32Array(dims[0] * dims[1] * dims[2]);
for (let k = 0; k < dims[2]; k++) for (let j = 0; j < dims[1]; j++) for (let i = 0; i < dims[0]; i++) sdf[i + dims[0] * (j + dims[1] * k)] = Math.hypot(origin[0] + (i + 0.5) * dx, origin[1] + (j + 0.5) * dx - 0.4, origin[2] + (k + 0.5) * dx) - 0.25;
const obst = new Geometry(), f = new Field({ kind: 'volume', dims, origin, dx }); f.setLayer('sdf', sdf); obst.fields.set('sdf', f);
let out;
try { const g = await op.cook({ node: 'w', gpu: getGpu, fail: (c, m, x) => { throw new DaedalaError(c, m, x); }, log() {} }, [obst], { ...${JSON.stringify(base)}, measure: ${measure} }); out = { shedding: g.detail.windslices.shedding, frequency: g.detail.windslices.probes[0].frequency }; }
catch (e) { out = { code: e.code }; }
console.log(JSON.stringify(out)); await closeGpu();`], { encoding: 'utf8', timeout: 60000, cwd: tempDir() });
  for (const measure of [0, 0.0667, 0.1]) {
    const r = child(measure);
    assert.equal(r.status, 0, `measure ${measure}: stopped (${r.signal ?? r.status}) ${r.stderr.slice(-300)}`);
    const out = JSON.parse(r.stdout.trim().split('\n').pop());
    if (out.code === 'gpu_unavailable') return;
    assert.deepEqual(out, { shedding: null, frequency: null }, `measure ${measure}`);
  }
});

test('what a run holds in all is worked out from its buffers and held to the node\'s values; each buffer to what the GPU holds in one', () => {
  const { runValues, largestBuffer } = mod;
  // (before: 16 M tunnel cells and 16 M grid cells just inside the counts' limits allocated some 7 GB, and the sources' buffer
  // alone, 256 MB, was past the 128 MiB WebGPU holds in one by default)
  const big = { min: [0, 0, 0], max: [4, 2, 2], dx: 0.01, gridMin: [0, 0, 0], gridMax: [4, 2, 2], gridDx: 0.01, slices: 3, every: 1, fps: 9, spinup: 3600, measure: 0, probes: Array.from({ length: 256 }, () => [1, 1, 1]) };
  assert.throws(() => settings(big), e => e.code === 'over_limit');
  // the node's own limits, when the cook gives them
  const ex = settings({ measure: 1 });
  assert.throws(() => plan(ex, 'w', { values: 1000 }), e => e.code === 'over_limit');
  // a run within the values, one of whose buffers is past what one storage buffer holds at the default 128 MiB
  const p = plan({ ...ex, min: [0, 0, 0], max: [3, 2, 2], dx: 0.01, probes: [] }, 'w', { values: 2 ** 31 });
  assert.ok(largestBuffer(p) > 2 ** 27, `${largestBuffer(p)} bytes`);
  assert.equal(runValues({ NC: 1, NU: 0, NV: 0, NW: 0, GC: 0, slices: 1, records: 0 }), 20);
});

test('the wind scene\'s finest cell fits: its run within the node\'s values and each buffer within 128 MiB', async () => {
  // (the tunnel's box and grid as the scene has them, at its finest cell)
  const cell = 0.035, wind = 2, every = 0.4 / wind, fps = Math.round(6 / every);
  const p = plan(settings({ min: [-2.5, 0, -2.5 + cell / 5], max: [7, 5, 2.5 + cell / 5], dx: cell, fps, every: 6 / fps, spinup: 20 / wind, slices: 25, measure: 60 / wind, gridMin: [-1.6, 0, -1.8], gridMax: [5.2, 3.6, 1.8], gridDx: 0.1, probes: Array.from({ length: 42 }, () => [3, 1.5, 0]) }));
  assert.ok(mod.largestBuffer(p) <= 2 ** 27);
});
