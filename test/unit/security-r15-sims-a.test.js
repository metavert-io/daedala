// Security round 15, work budgets for the simulations on a grid or a pool (streampower, combustion, erode, pattern,
// particles): their settings could ask for hours or days of work (streampower's years over a dt of a year, ten billion
// steps; combustion's hour at a thousand frames a second, twenty substeps of two thousand iterations; erode's and
// pattern's two hundred thousand steps over millions of cells; particles' hour at ten thousand frames a second, a hundred
// substeps, and every emitter's dispatch each frame). Each now counts its own units of work from its settings and input
// before anything is made or the GPU is asked for, and holds them to its budget (geo/limits.js WORK_LIMITS), as rope,
// cables, shallow and smoke do. Each test here failed before the budgets (the cases past them run in a child process with
// no GPU and a time limit: before, they went on to ask for the GPU).
//
//   - every budget holds at least ten times the largest real use (the tests, the examples, scenes made with Daedala);
//   - settings past it fail at once with over_limit, naming the product, before the run (or the GPU) starts;
//   - the count is the op's own, exactly: a budget of exactly that passes, a hair less fails; a run of no length is counted;
//   - pattern counts a mesh's busiest point (its neighbours are read one after another), combustion its profiles, particles
//     each emit dispatch; combustion counts the profiles' plain arrays with the rest of the node's memory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { graph, cook } from '../../src/index.js';
import * as L from '../../src/geo/limits.js';
import * as spOp from '../../src/ops/streampower.js';
import * as erodeOp from '../../src/ops/erode.js';
import * as patternOp from '../../src/ops/pattern.js';
import * as fireOp from '../../src/ops/combustion.js';
import * as particlesOp from '../../src/ops/particles.js';
import { tempDir } from './helpers.js';

const INDEX = fileURLToPath(new URL('../../src/index.js', import.meta.url));
// Cook `build` (the body of a graph's function, as text) in a child process with no GPU: { code (the error's, or 'ok'),
// ms, message }. A run that is not refused at once is cut off after `timeout` ms (code null).
function inChild(build, limits = {}, timeout = 30000) {
  const code = `import { graph, cook } from ${JSON.stringify(INDEX)};
const g = graph('child', g => { ${build} });
const t = performance.now();
try { await cook(g, { cacheDir: ${JSON.stringify(tempDir())}, limits: ${JSON.stringify(limits)} }); console.log(JSON.stringify({ code: 'ok', ms: performance.now() - t })); }
catch (e) { console.log(JSON.stringify({ code: e.code ?? String(e), ms: performance.now() - t, message: String(e.message) })); }
process.exit(0);`;
  const r = spawnSync(process.execPath, ['--max-old-space-size=512', '--input-type=module', '-e', code], { encoding: 'utf8', timeout, env: { ...process.env, DAEDALA_NO_GPU: '1' } });
  try { return JSON.parse(r.stdout.trim().split('\n').pop()); } catch { return { code: null, ms: timeout, message: `no answer (${r.signal ?? r.status}): ${r.stderr.slice(-200)}` }; }
}
// a cook's limits whose budget for `key` is `units` times f (f just over 1 passes an exact count, just under fails it)
const workFor = (key, units, f) => ({ work: units / L.WORK_LIMITS[key] * f });
// particles' emitters as the op's check gives them to cook
const emitter = e => ({ at: [0, 1, 0], spread: [0, 0, 0], velocity: [0, 0, 0], velocitySpread: [0, 0, 0], life: [2, 2], rate: 0, burst: 0, time: 0, until: Infinity, kind: 0, onGround: false, size: [0.001, 0.001], ...e });
const particleSettings = s => ({ count: 65536, seconds: 2, fps: 60, substeps: 2, mode: 'ballistic', merge: false, ...s, emitters: s.emitters.map(emitter) });

// ------------------------------------------------------------------ the budgets and the largest real uses
test('each budget holds at least ten times the largest real use', () => {
  const W = L.WORK_LIMITS ?? {};
  const passes = (kd, kdSea, dt, dx, more = {}) => spOp.streampowerPasses?.({ kd, kdSea, dt, dx, ...more });
  const uses = {
    // examples/erosion's world at its longest (12 million years, the param's maximum): 1,024 x 1,024 cells, 2,400 steps of
    // 5,000 years, three creep substeps; Icefall's deep time (512 x 512 cells, 300 steps of 4,000 years) is a thirtieth
    streampower: [spOp.streampowerWork?.(1024 * 1024, 2400, passes(0.02, 2, 5000, 8)).units, spOp.streampowerWork?.(512 * 512, 300, passes(0.01, 2, 4000, 16)).units],
    // examples/erosion's world at erosion 3 (600 iterations over 1,024 x 1,024 cells); its island (4,000 over 256 x 256)
    erode: [erodeOp.erodeWork?.(1024 * 1024, 600).units, erodeOp.erodeWork?.(256 * 256, 4000).units],
    // pattern.test.js's finest maze (192 x 192 texels, 12,000 steps); a reef's textures (256 x 256, 9,000 steps) and a
    // brain coral's dome (an icosphere's upper part, some 6,000 points of six neighbours, 9,000 steps)
    pattern: [patternOp.patternWork?.(192 * 192, 12000).units, patternOp.patternWork?.(256 * 256, 9000).units, patternOp.patternWork?.(6000 + 36000, 9000, 6).units],
    // test/physics/combustion.ts's burners: 32 x 96 x 32 cells, 6 s at 60 fps, 30 iterations
    combustion: [fireOp.combustionWork?.([32, 96, 32], 360, { substeps: 1, iterations: 30 }).units],
    // test/physics/bubbles.ts's swell (74 s at 20 fps, a pool of 400) and particles.ts's terminal fall (6 s, 4 substeps)
    particles: [particlesOp.particlesWork?.(particleSettings({ count: 400, seconds: 74, fps: 20, mode: 'bubble', emitters: [{ burst: 200 }] })).units,
      particlesOp.particlesWork?.(particleSettings({ seconds: 6, substeps: 4, emitters: [{ burst: 500 }] })).units],
  };
  for (const [key, all] of Object.entries(uses)) for (const units of all) {
    assert.ok(units > 0, `${key}: counted`);
    assert.ok(W[key] >= 10 * units, `${key}: ${W[key]} holds ${units} ten times (${(W[key] / units).toFixed(1)}x)`);
  }
});

// ------------------------------------------------------------------ past a budget: refused at once
const field = (size, dx = 1) => `g.heightfield('h', { size: [${size}, ${size}], dx: ${dx}, layers: { height: 'sin(x * 0.05) * 20' } })`;
const OVER = {
  // ten billion steps of a year over 64 x 64 cells
  streampower: [`g.streampower('s', ${field(64)}, { years: 1e10, dt: 1 });`, /cell passes/],
  // an hour at 1,000 fps, 20 substeps of 2,000 iterations over a box of 10 x 10 x 10 cells
  combustion: ["g.combustion('f', [], { min: [0, 0, 0], max: [1, 1, 1], dx: 0.1, seconds: 3600, fps: 1000, substeps: 20, iterations: 2000 });", /profiles/],
  // 200,000 iterations over 1,024 x 1,024 cells
  erode: [`g.erode('e', ${field(1024)}, { iterations: 200000 });`, /cell steps/],
  // 200,000 steps over a texture of 4,096 x 4,096
  pattern: ["g.pattern('p', { res: 4096, steps: 200000 });", /cell steps/],
  // an hour at 10,000 fps, 100 substeps
  particles: ["g.particles('q', { seconds: 3600, fps: 10000, substeps: 100, emitters: [{ at: [0, 1, 0], burst: 10 }] });", /particle passes/],
};
for (const [key, [build, product]] of Object.entries(OVER)) {
  test(`${key}: settings past its budget fail at once with over_limit, naming what they ask, before the work starts`, () => {
    const r = inChild(build);
    assert.equal(r.code, 'over_limit', `${key}: ${r.message}`);
    assert.ok(r.ms < 5000, `${key}: refused in ${r.ms} ms`);
    assert.match(r.message, new RegExp(`WORK_LIMITS\\.${key}\\b`), r.message);
    assert.match(r.message, /would take/, r.message);
    assert.match(r.message, product, r.message);
  });
}

test("pattern over a mesh counts its busiest point's neighbours, which one thread reads one after another", () => {
  // (a sphere of 2 bands and 4,096 segments: its poles each have 4,096 neighbours. Its 4,098 points and 24,576 neighbour
  // entries alone would be counted as 65,536 cells, 1.3e10 cell steps over 200,000 steps, well within the budget; but each
  // step lasts as long as a pole's 4,096 reads one after another, some 150 s on this machine's GPU for the run)
  const r = inChild("g.pattern('p', g.sphere('s', { rows: 2, cols: 4096 }), { steps: 200000, seeds: 1 });");
  assert.equal(r.code, 'over_limit', r.message);
  assert.match(r.message, /WORK_LIMITS\.pattern/, r.message);
  assert.match(r.message, /4096 neighbours of its busiest point/, r.message);
});

test('particles count every emit dispatch: emitters that each add a particle a frame are refused, not dispatched for an hour', () => {
  // (256 emitters adding one particle each a frame for 600 s at 1,000 fps: 600,000 frames over a pool of 65,536 are within
  // the budget, and the particles they add (1.5e8) within the emitters' limit; but each adds them with a dispatch of its own,
  // 1.5e8 of them, some 30 us each: over an hour)
  const r = inChild(`g.particles('q', { seconds: 600, fps: 1000, substeps: 1, emitters: Array.from({ length: 256 }, () => ({ at: [0, 1, 0], rate: 1000 })) });`);
  assert.equal(r.code, 'over_limit', r.message);
  assert.match(r.message, /WORK_LIMITS\.particles/, r.message);
  assert.match(r.message, /153600000 emit dispatches/, r.message);
});

// ------------------------------------------------------------------ the count is exact
test('each count is the op\'s own: a budget of exactly what it counts passes its check, a hair less fails', () => {
  const cases = [
    // 64 x 64 cells (counted as 65,536), 10 steps of 5,000 years at dx 10 (three creep substeps: 16 passes a step)
    ['streampower', `g.streampower('s', ${field(640, 10)}, { years: 50000, dt: 5000 });`, spOp.streampowerWork?.(4096, 10, 16).units, 65536 * 10 * 16 + 4096 * 512],
    // the same with glaciers and valley floors: ten more passes a step
    ['streampower', `g.streampower('s', ${field(640, 10)}, { years: 50000, dt: 5000, ice: { ela: 10 }, lateral: { Amin: 1e6 } });`, spOp.streampowerWork?.(4096, 10, 26).units, 65536 * 10 * 26 + 4096 * 512],
    // 64 x 64 cells (counted as 65,536), 50 iterations
    ['erode', `g.erode('e', ${field(64)}, { iterations: 50 });`, erodeOp.erodeWork?.(4096, 50).units, 65536 * (50 + 32)],
    // 64 x 64 texels (counted as 65,536), 101 steps (run in pairs: 102)
    ['pattern', "g.pattern('p', { res: 64, steps: 101 });", patternOp.patternWork?.(4096, 101).units, 65536 * (102 + 64)],
    // a sphere of 4 bands and 64 segments: its poles' 64 neighbours counted as 2,048 cells each, 131,072, a step
    ['pattern', "g.pattern('p', g.sphere('s', { rows: 4, cols: 64 }), { steps: 100, seeds: 1 });", patternOp.patternWork?.(1090, 100, 64).units, 131072 * (100 + 64)],
    // a box of 4 x 4 x 4 cells (counted as 131,072), 30 frames, 30 iterations; five profiles of 16 columns (16,384)
    ['combustion', "g.combustion('f', [], { min: [0, 0, 0], max: [0.4, 0.4, 0.4], dx: 0.1, seconds: 0.5 });", fireOp.combustionWork?.([4, 4, 4], 30, { substeps: 1, iterations: 30 }).units, 131072 * (30 * 55 + 256) + 5 * 16384 * 512],
    // a pool of 1,000 (counted as 131,072), 60 frames of 2 substeps; a burst (one dispatch) and a rate of 100 a second (at
    // most one dispatch a frame it adds any: 60)
    ['particles', "g.particles('q', { count: 1000, seconds: 1, emitters: [{ at: [0, 1, 0], burst: 500 }, { at: [0, 1, 0], rate: 100 }] });",
      particlesOp.particlesWork?.(particleSettings({ count: 1000, seconds: 1, emitters: [{ burst: 500 }, { rate: 100 }] })).units, 60 * (2 * 131072 + 2 * 64) + 61 * 131072 + 1000 * 256],
  ];
  for (const [key, build, units, want] of cases) {
    assert.equal(units, want, `${key}: counted`);
    // (no GPU here: a run that passes its check goes on to ask for one)
    const pass = inChild(build, workFor(key, units, 1 + 1e-9)), fail = inChild(build, workFor(key, units, 1 - 1e-6));
    assert.equal(pass.code, 'gpu_unavailable', `${key} at its count: ${pass.message}`);
    assert.equal(fail.code, 'over_limit', `${key} under its count: ${fail.message}`);
  }
});

test('a run of no length is counted too: its start, read-back and what is worked out after it', () => {
  for (const build of [`g.streampower('s', ${field(64)}, { years: 0 });`, `g.erode('e', ${field(64)}, { iterations: 1 });`, "g.pattern('p', { res: 64, steps: 0 });",
    "g.combustion('f', [], { min: [0, 0, 0], max: [1, 1, 1], dx: 0.1, seconds: 0 });", "g.particles('q', { seconds: 0, emitters: [{ at: [0, 1, 0], burst: 10 }] });"]) {
    const r = inChild(build, { work: 1e-12 });
    assert.equal(r.code, 'over_limit', `${build}: ${r.message}`);
    assert.match(r.message, /WORK_LIMITS\./, r.message);
  }
});

// ------------------------------------------------------------------ the one raise
test('cook(g, { limits: { work: 64 } }) lifts a run that fails at work 1, and no further than 64 times', () => {
  // streampower: 64 x 64 cells (counted as 65,536), a million steps of 16 passes: twice its budget
  const build = `g.streampower('s', ${field(64)}, { years: 5e9, dt: 5000 });`;
  const units = spOp.streampowerWork?.(4096, 1e6, 16).units ?? 0;
  assert.ok(units > L.WORK_LIMITS?.streampower && units < 64 * L.WORK_LIMITS?.streampower, String(units));
  assert.equal(inChild(build).code, 'over_limit');
  assert.equal(inChild(build, { work: 64 }).code, 'gpu_unavailable', 'lifted: on to the GPU');
  // past 64 times the budget, a larger multiplier gives no more
  assert.equal(inChild(`g.streampower('s', ${field(64)}, { years: 1e10, dt: 1 });`, { work: 1e6 }).code, 'over_limit');
});

// ------------------------------------------------------------------ combustion's profiles, held as memory too
test("combustion counts its profiles' plain arrays (the flames' tops and their sorted copy) with the node's memory", () => {
  // (a box of 4 x 4 x 4 cells for an hour at 1,000 fps: within 64 times its work budget, its buffers some 9,000 values; but
  // 600,000 profiles' tops, two plain arrays of them, 2.4e6 values, more than the 200,000 one node's output may hold here)
  const r = inChild("g.combustion('f', [], { min: [0, 0, 0], max: [0.4, 0.4, 0.4], dx: 0.1, seconds: 3600, fps: 1000 });", { work: 64, values: 200000 });
  assert.equal(r.code, 'over_limit', r.message);
  assert.match(r.message, /would allocate .* the flames' tops of 600000 profiles/, r.message);
});

// ------------------------------------------------------------------ real settings: as before
test('settings as scenes give them still cook (or, with no GPU here, go on to ask for it)', async () => {
  const builds = [
    g => g.streampower('s', g.heightfield('h', { size: [640, 640], dx: 10, layers: { height: 'sin(x * 0.02) * 30' } }), { years: 50000, dt: 5000 }),
    g => g.erode('e', g.heightfield('h', { size: [64, 64], dx: 1, layers: { height: 'sin(x * 0.2) * 3' } }), { iterations: 100 }),
    g => g.pattern('p', { res: 64, steps: 300 }),
    g => g.pattern('p', g.sphere('s', { rows: 16, cols: 32 }), { steps: 200, seeds: 4 }),
    g => g.combustion('f', [], { min: [-1, 0, -1], max: [1, 2.5, 1], dx: 0.1, seconds: 0.2, emitters: [{ a: [0, 0.05, 0], radius: 0.4, fuel: 4, heat: 2000 }] }),
    g => g.particles('q', { seconds: 0.5, emitters: [{ at: [0, 1, 0], rate: 1000 }, { at: [0, 2, 0], burst: 300 }] }),
    g => g.particles('b', { count: 4096, seconds: 0.5, mode: 'bubble', merge: true, level: 1, emitters: [{ at: [0, 0, 0], rate: 400, size: [0.001, 0.003] }] }),
  ];
  for (const build of builds) {
    let r = 'cooked';
    try { await cook(graph(`r${Math.random().toString(36).slice(2)}`, build), { cacheDir: tempDir() }); } catch (e) { r = `${e.code}: ${e.message}`; }
    assert.ok(r === 'cooked' || r.startsWith('gpu_unavailable'), r);
  }
});
