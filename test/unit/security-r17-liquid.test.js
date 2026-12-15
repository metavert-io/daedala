// Security round 17 (liquid's jets and fills): a jet was counted for stop - start of the run, though the run turns it on for
// the whole of every frame whose time falls in [start, stop), so ten thousand jets on for 1e-36 s each needed some two
// thousand particles and then emitted through every substep of a frame, tens of millions of dispatches; and there was no
// end to how many jets or fills a liquid took, nor to the dispatches they made, which the work budget never saw (a fill of
// no lattice points still dispatched a million threads). Now a liquid takes at most 64 jets and 256 fills, a jet is counted
// for the frames it is on, what the jets emit in a frame is held to the capacity, their emission and the fills' lattices
// and dispatches are counted with the run's work, and a fill of no points dispatches nothing. Each failed before its fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { graph, cook, getGpu, DaedalaError } from '../../src/index.js';
import { WORK_LIMITS } from '../../src/geo/limits.js';
import * as L from '../../src/ops/liquid.js';
import { rejectsWith, tempDir } from './helpers.js';

const GPU = !process.env.DAEDALA_NO_GPU;
const SRC = fileURLToPath(new URL('../../src/', import.meta.url));
const name = () => `l${Math.random().toString(36).slice(2)}`;
const cookIt = (build, limits) => cook(graph(name(), build), { cacheDir: tempDir(), ...(limits ? { limits } : {}) });
// cooked, or the GPU is not here
const outcome = async (build, limits) => { try { await cookIt(build, limits); return 'cooked'; } catch (e) { return `${e.code}: ${e.message}`; } };
const refusedAtBuild = (settings, code, want) => assert.throws(() => graph(name(), g => { g.liquid('w', [], settings); }), e => e instanceof DaedalaError && e.code === code && want.test(e.message), JSON.stringify(settings).slice(0, 120));

// the review's box: 10 x 10 x 10 cells, a second at one frame a second and 200 substeps, a capacity of two million
const box = { min: [0, 0, 0], max: [0.5, 0.5, 0.5], dx: 0.05, seconds: 1, fps: 1, substeps: 200, maxSubsteps: 200, pressure: 'multigrid', cycles: 1, particles: 2_000_000 };
const flash = { at: [0.25, 0.25, 0.25], velocity: [1e10, 0, 0], radius: 1e10, start: 0, stop: 1e-36 };
const jet = { at: [0.25, 0.25, 0.25], velocity: [0.5, 0, 0], radius: 0.02 };

test('a liquid takes at most 64 jets: the review\'s 10,000 and 65 are refused when the node is made', () => {
  refusedAtBuild({ ...box, jets: Array.from({ length: 10000 }, () => ({ ...flash })) }, 'setting_range', /10000 jets; at most 64/);
  refusedAtBuild({ ...box, jets: Array.from({ length: 65 }, () => ({ ...jet })) }, 'setting_range', /65 jets; at most 64/);
  graph(name(), g => { g.liquid('w', [], { ...box, jets: Array.from({ length: 64 }, () => ({ ...jet })) }); });
});

test('a jet on for less than a frame is counted for the whole frame it is on: the review\'s jets need more than the capacity', async () => {
  // (in a child with a time limit: before, the 64 jets on for 1e-36 s needed some thirteen particles, passed, and on the
  // GPU emitted through all 200 substeps of the first frame, 31 dispatches of 65,536 a jet a substep)
  const dir = tempDir(), script = join(dir, 'jets.mjs');
  writeFileSync(script, `const { graph, cook } = await import(${JSON.stringify(join(SRC, 'index.js'))});
let out;
try { await cook(graph('j', g => { g.liquid('w', [], ${JSON.stringify({ ...box, jets: Array.from({ length: 64 }, () => flash) })}); }), { cacheDir: ${JSON.stringify(dir)} }); out = { code: 'cooked' }; }
catch (e) { out = { code: e.code, message: e.message }; }
console.log(JSON.stringify(out)); process.exit(0);`);
  const r = spawnSync(process.execPath, [script], { encoding: 'utf8', timeout: 60000, env: { ...process.env } });
  assert.equal(r.status, 0, `${r.signal ?? ''} ${r.stderr.slice(-400)}`);
  const out = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.equal(out.code, 'setting_range', JSON.stringify(out));
  assert.match(out.message, /The fills and jets need about .* particles; the capacity is 2000000/, out.message);
});

test("a jet's frames are those the run turns it on in, start <= m / fps < stop, a whole frame each", () => {
  // (against the run's own test, frame by frame, over starts and stops on, between and off its frames, and runs with a
  // spin-up before frame 0)
  let seed = 12345; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let c = 0; c < 2000; c++) {
    const fps = [1, 24, 30, 60, 7][c % 5], first = -Math.floor(rnd() * 20), last = Math.floor(rnd() * 60) - 1;
    const at = () => { const m = Math.floor(rnd() * 100) - 30; return [m / fps, m / fps + (rnd() - 0.5) * 1e-9, m / fps + rnd() / fps, (m + 1e-36) / fps][Math.floor(rnd() * 4)]; };
    const start = at(), stop = rnd() < 0.1 ? Infinity : at();
    const got = L.jetOn({ start, stop }, fps, first, last);
    let want = 0, from = null;
    for (let m = first; m <= last; m++) if (m / fps >= start && m / fps < stop) { want++; from ??= m; }
    assert.equal(got.frames, want, JSON.stringify({ fps, first, last, start, stop, got }));
    if (want) assert.equal(got.from, from);
  }
  // (a jet on for 1e-36 s from 0 is on for frame 0; one between two frames is on for none, as the run has it)
  assert.equal(L.jetOn({ start: 0, stop: 1e-36 }, 1, 0, 0).frames, 1);
  assert.equal(L.jetOn({ start: 0.25, stop: 0.26 }, 30, 0, 44).frames, 0);
  // what it needs is its frames' worth, and what the jets emit in a frame together is the most of those on at once
  const Vp = 0.05 ** 3 / 8, J = L.liquidJets([{ ...jet, start: 0, stop: 1e-36 }, { ...jet, start: 0, stop: Infinity }, { ...jet, start: 2, stop: 3 }], { fps: 1, first: 0, last: 9, Vp });
  const one = J.list[0].frame;
  assert.deepEqual(J.list.map(j => j.frames), [1, 10, 1]);
  assert.ok(J.list[0].need === one && Math.abs(J.list[1].need - 10 * one) <= 1e-9 * one, JSON.stringify(J));
  assert.ok(Math.abs(J.peak - 2 * one) <= 1e-12 * one, JSON.stringify(J));
});

// a run that takes four substeps every frame (the fewest and the most), six frames, a capacity given: its plan is
// liquidWork's, with what the jets emit and the fills lay counted with it
const plain = { min: [0, 0, 0], max: [0.5, 0.5, 0.5], dx: 0.05, seconds: 0.2, fps: 30, substeps: 4, maxSubsteps: 4, pressure: 'multigrid', cycles: 1, particles: 20000 };
const runBase = () => L.liquidWork({ cells: 1000, particles: 20000, frames: 6, substeps: 4, iterations: 1, readParticles: 1, readGrid: 1 }).units;

test("what the jets emit, each substep they are on, is counted with the run's work before it runs", async () => {
  const jets = Array.from({ length: 64 }, () => ({ ...jet }));
  const Vp = 0.05 ** 3 / 8, list = L.liquidJets(jets.map(j => ({ ...j, start: 0, stop: Infinity })), { fps: 30, first: 0, last: 5, Vp }).list;
  const jetUnits = L.jetRunWork(list, { fps: 30, k: 4, Vp, np: 20000 }), base = runBase();
  assert.ok(jetUnits > 0.1 * base, `${jetUnits} against ${base}`);
  // (a budget past the run without its jets, short of it with them: refused, naming them; before, it ran)
  const e = await rejectsWith('over_limit', () => cookIt(g => { g.liquid('w', [], { ...plain, jets }); }, { work: (base + jetUnits / 2) / WORK_LIMITS.liquid }));
  assert.match(e.message, /for what the jets emit/, e.message);
  const r = await outcome(g => { g.liquid('w', [], { ...plain, jets }); }, { work: (base + jetUnits) * (1 + 1e-9) / WORK_LIMITS.liquid });
  assert.ok(r === 'cooked' || r.startsWith('gpu_unavailable'), r);
  // and the substeps a frame takes past the fewest are counted with what the jets on in it emit in them
  assert.equal(L.jetsPast(list, list.map(() => true), { fps: 30, k: 4, fewest: 4, Vp, np: 20000 }), 0);
  assert.equal(L.jetsPast(list, list.map(() => false), { fps: 30, k: 40, fewest: 4, Vp, np: 20000 }), 0);
  const past = L.jetsPast(list, list.map(() => true), { fps: 30, k: 40, fewest: 4, Vp, np: 20000 });
  assert.ok(past >= 64 * 36 * L.JET_DISPATCH, String(past));
});

test('a liquid takes at most 256 fills: the review\'s 100,000 and 257 are refused when the node is made', () => {
  const tiny = { min: [0, 0, 0], max: [1e-6, 1e-6, 1e-6] };
  refusedAtBuild({ min: [0, 0, 0], max: [0.2, 0.2, 0.2], dx: 0.05, seconds: 0, fills: Array.from({ length: 100000 }, () => ({ ...tiny })) }, 'setting_range', /100000 fills; at most 256/);
  refusedAtBuild({ ...plain, fills: Array.from({ length: 257 }, () => ({ ...tiny })) }, 'setting_range', /257 fills; at most 256/);
  graph(name(), g => { g.liquid('w', [], { ...plain, fills: Array.from({ length: 256 }, () => ({ ...tiny })) }); });
});

test("the fills' lattices and dispatches are counted with the run's work before it runs", async () => {
  // (256 fills of one lattice point each: a dispatch each)
  const fills = Array.from({ length: 256 }, (_, k) => ({ min: [0.025 * (k % 16), 0.025 * Math.floor(k / 16), 0], max: [0.025 * (k % 16 + 1), 0.025 * (Math.floor(k / 16) + 1), 0.025] }));
  const { fillLattice } = await import('../../src/solvers/liquid.js');
  const laid = fills.map(f => fillLattice(f, 0.025, L.FILL_BATCH));
  assert.ok(laid.every(l => l.total === 1 && l.dispatches === 1), JSON.stringify(laid.slice(0, 2)));
  const fillUnits = 256 * (L.FILL_DISPATCH + L.LIQUID_PARTICLE), base = runBase();
  const e = await rejectsWith('over_limit', () => cookIt(g => { g.liquid('w', [], { ...plain, fills }); }, { work: (base + fillUnits / 2) / WORK_LIMITS.liquid }));
  assert.match(e.message, /the fills' 256 dispatches/, e.message);
  const r = await outcome(g => { g.liquid('w', [], { ...plain, fills }); }, { work: (base + fillUnits) * (1 + 1e-9) / WORK_LIMITS.liquid });
  assert.ok(r === 'cooked' || r.startsWith('gpu_unavailable'), r);
  // (the dispatches as fill() makes them: a layer, rows of a layer, runs of a row, a block of at most B points each)
  for (const [n, B] of [[[3, 4, 5], 1000], [[3, 4, 5], 12], [[3, 4, 5], 7], [[30, 1, 2], 7], [[0, 4, 5], 7], [[10, 10, 10], 1000], [[10, 10, 10], 99]]) {
    const l = fillLattice({ min: [0, 0, 0], max: n.map(v => v * 0.5) }, 0.5, B);
    const [n0, n1, n2] = n; let want = 0;
    if (n0 * n1 * n2 === 0) want = 0; else if (n0 * n1 * n2 <= B) want = 1;
    else for (let k = 0; k < n2; k += Math.max(1, Math.floor(B / (n0 * n1)))) { if (n0 * n1 <= B) { want++; continue; } for (let j = 0; j < n1; j += Math.max(1, Math.min(n1, Math.floor(B / n0)))) { if (n0 <= B) { want++; continue; } for (let i = 0; i < n0; i += Math.min(n0, B)) want++; } }
    assert.equal(l.dispatches, want, JSON.stringify({ n, B, l }));
  }
});

test('a fill of no lattice points dispatches nothing', { skip: !GPU && 'needs a GPU' }, async () => {
  const { createLiquid } = await import('../../src/solvers/liquid.js');
  const gpu = await getGpu(), sim = createLiquid(gpu.renderer, { nx: 4, ny: 4, nz: 4, dx: 0.05, origin: [0, 0, 0], particles: 4096 });
  const compute = gpu.renderer.compute; let calls = 0;
  gpu.renderer.compute = function (...a) { calls++; return compute.apply(this, a); };
  try {
    assert.equal(sim.fill({ min: [0, 0, 0], max: [1e-6, 1e-6, 1e-6] }), 0);
    assert.equal(calls, 0, 'a fill of no points dispatched');
    assert.equal(sim.fill({ min: [0, 0, 0], max: [0.025, 0.025, 0.025] }), 1);
    assert.equal(calls, 1);
  } finally { gpu.renderer.compute = compute; }
  await gpu.device.queue.onSubmittedWorkDone();
  assert.equal((await sim.stats()).alive, 1);
});
