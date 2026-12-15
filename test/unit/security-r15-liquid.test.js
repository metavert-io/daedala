// Security round 15 (liquid): the work budget counts the substeps a run takes, not the most each frame may take; the
// obstacles' rays and the search for the sea's biggest sets are counted too, and the sea's ocean is held as the ocean op
// holds its own. A fill of more lattice points than one dispatch fills is filled a block at a time. Each failed before its
// fix, but the last (a run of no length with a mesh, which cooks on both: kept to show it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { WORK_LIMITS } from '../../src/geo/limits.js';
import { liquidWork } from '../../src/ops/liquid.js';
import { rejectsWith, tempDir } from './helpers.js';

const GPU = !process.env.DAEDALA_NO_GPU;
const name = () => `l${Math.random().toString(36).slice(2)}`;
const cookIt = (build, limits) => cook(graph(name(), build), { cacheDir: tempDir(), ...(limits ? { limits } : {}) });
// cooked, or the GPU is not here
const outcome = async (build, limits) => { try { await cookIt(build, limits); return 'cooked'; } catch (e) { return `${e.code}: ${e.message}`; } };
// a budget of about `units` cell passes, as the cook's own work multiplier
const workFor = units => ({ work: units / WORK_LIMITS.liquid });

// a pool at rest in a 1 m box (20 x 20 x 20 cells, counted as 131,072): it takes the fewest substeps every frame
const pool = (extra = {}) => g => { g.liquid('w', [], { min: [0, 0, 0], max: [1, 1, 1], dx: 0.05, seconds: 0.5, fps: 60, substeps: 1, maxSubsteps: 40, pressure: 'multigrid', cycles: 3, fills: [{ min: [0, 0, 0], max: [1, 0.4, 1] }], ...extra }); };

test('liquid counts the substeps it takes, not the most a frame may take', async () => {
  // (30 frames at the fewest, one substep, come to about 1e8 cell passes; at the most a frame may take, forty, about 3e9:
  // before, that was what was counted, and the run was refused under a budget of 4e8 it fits in)
  const atMost = liquidWork({ cells: 8000, particles: 40000, frames: 30, substeps: 40, iterations: 3 }).units;
  assert.ok(atMost > 2e9, String(atMost));
  const r = await outcome(pool(), workFor(4e8));
  if (GPU) assert.equal(r, 'cooked');
  else assert.match(r, /^gpu_unavailable/, r);
});

test('a run that takes more substeps than its fewest fails as soon as its budget is spent, mid-run', { skip: !GPU && 'needs a GPU' }, async () => {
  // (a dam break, its column falling: past the first frames a frame takes more substeps than one at cfl 0.25; the budget
  // fits the fewest substeps and a little more, so it is spent part way)
  const dam = g => { g.liquid('w', [], { min: [0, 0, 0], max: [1, 1, 0.5], dx: 0.05, seconds: 1, fps: 30, substeps: 1, maxSubsteps: 100, cfl: 0.25, pressure: 'multigrid', cycles: 3, fills: [{ min: [0, 0, 0], max: [0.3, 0.9, 0.5] }] }); };
  const fewest = liquidWork({ cells: 4000, particles: 20000, frames: 30, substeps: 1, iterations: 3 }).units;
  const e = await rejectsWith('over_limit', () => cookIt(dam, workFor(3 * fewest)));
  assert.match(e.message, /liquid has taken more than .* cell passes \(the run, its substeps counted as they are taken/, e.message);
  // and with room for them, it runs to its end
  assert.equal(await outcome(dam, workFor(400 * fewest)), 'cooked');
});

test("the sea's ocean is held as the ocean op holds its own, and a side is named once", async () => {
  const at = sea => g => { g.liquid('w', [], { min: [0, -1, 0], max: [2, 1, 2], dx: 0.1, seconds: 0.1, sea }); };
  for (const [sea, want] of [
    [{ ocean: { wind: 10, components: 1e6 }, time: 'biggest', search: 86400 }, /ocean\.components: a whole number from 4 to 512/],
    [{ ocean: { wind: 10, swellComponents: 1000 } }, /ocean\.swellComponents/],
    [{ ocean: { wind: 10, waves: 5 } }, /unknown key 'waves'/],
    [{ ocean: { wind: 10, swell: { height: 1, period: 'long' } } }, /ocean\.swell/],
    [{ ocean: 'calm' }, /ocean: an object/],
    [{ waves: { height: 0.2, period: 3 }, sides: ['x0', 'x0', 'x0'] }, /each at most once/],
  ]) {
    const e = await rejectsWith('setting_type', () => cookIt(at(sea)));
    assert.match(e.message, want, `${JSON.stringify(sea)}: ${e.message}`);
  }
  // a sea as scenes give one: as before
  const r = await outcome(at({ ocean: { wind: 10, fetch: 30000, heading: 0, choppiness: 0.55, seed: 7, swell: { height: 1, period: 8, heading: 0.15 } }, time: 'biggest', search: 60 }));
  assert.ok(r === 'cooked' || r.startsWith('gpu_unavailable'), r);
});

test("the search for the sea's biggest sets is counted with the run, before anything is made", async () => {
  // (a day's search over 576 waves, every quarter second: some 2e8 wave samples, the rest of the run nothing much)
  const e = await rejectsWith('over_limit', () => cookIt(g => { g.liquid('w', [], { min: [0, -1, 0], max: [2, 1, 2], dx: 0.1, seconds: 0, sea: { ocean: { wind: 10, components: 512, swellComponents: 64 }, time: 'biggest', search: 86400 } }); }, workFor(1e9)));
  assert.match(e.message, /wave samples searching for the biggest sets/, e.message);
});

test("liquid's obstacles count the rays they cast, whatever the run's length", async () => {
  // (a run of no length in a box of 100^3 cells round a block: a ray up from every cell, a million, before anything else)
  const e = await rejectsWith('over_limit', () => cookIt(g => {
    const rock = g.box('rock', { size: [1, 1, 1], center: [1, 0.5, 1] });
    g.liquid('w', [g.points('none', { positions: [] }), rock], { min: [0, 0, 0], max: [2, 2, 2], dx: 0.02, seconds: 0 });
  }, { work: 1e-3 }));
  assert.match(e.message, /WORK_LIMITS\.obstacleRays/, e.message);
});

test('a fill of more lattice points than one dispatch fills is filled a block at a time', { skip: !GPU && 'needs a GPU' }, async () => {
  // (a slab 1.2 m across at a 0.8 cm spacing: 150 x 75 x 150 = 1,687,500 lattice points; before, the solver refused more than
  // 1,048,576 in one fill and the op crashed)
  const { values } = await cookIt(g => { g.liquid('w', [], { min: [0, 0, 0], max: [1.2, 1.2, 1.2], dx: 0.016, seconds: 0.02, fills: [{ min: [0, 0, 0], max: [1.2, 0.6, 1.2] }] }); });
  assert.equal(values.get('w').pointCount, 1687500);
});

test('a run of no length with a mesh to fill, or a mesh in the way, cooks', { skip: !GPU && 'needs a GPU' }, async () => {
  const block = g => g.box('b', { size: [0.4, 0.4, 0.4], center: [0.5, 0.3, 0.5] });
  const S = { min: [0, 0, 0], max: [1, 1, 1], dx: 0.05, seconds: 0 };
  for (const build of [g => { g.liquid('w', [block(g)], S); }, g => { g.liquid('w', [g.points('none', { positions: [] }), block(g)], { ...S, fills: [{ min: [0, 0, 0], max: [1, 0.2, 1] }] }); }, g => { g.liquid('w', [block(g)], { ...S, track: true, whitewater: true }); }]) {
    assert.equal(await outcome(build), 'cooked');
  }
});
