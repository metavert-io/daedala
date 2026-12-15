// Security round 16 (the machine): a liquid region's jets. What a jet emits in a frame (pi r^2 v dt over a particle's
// volume, v from its head of water) was counted nowhere: a jet of a large radius and head in a region of small cells asked
// its solver for some 1e18 particles in one substep, emitted in batches of 65,536, for days. Each region's jets are now held
// to its particles and their work to WORK_LIMITS.machineLiquid, when it starts and frame by frame, before the GPU steps; a
// jet's radius must be above nothing and its direction a direction. Each test here failed before its fix (but the cases
// that show real settings work as before).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { graph, cook, DaedalaError } from '../../src/index.js';
import { tempDir } from './helpers.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
// a snippet in a child of its own, with a time limit: what used to emit without end (with a GPU) or stop at the GPU
const child = (code, { timeout = 30000 } = {}) => spawnSync(process.execPath, ['--max-old-space-size=512', '--input-type=module', '-e', code], { cwd: ROOT, encoding: 'utf8', timeout, env: process.env });
const name = () => `t${Math.random().toString(36).slice(2)}`;

// a tap far larger than its region: a radius of 100 m and a head of 10 km over cells of 0.1 mm (and of 6 mm)
const tap = (dx, extra = {}) => ({ seconds: 0.1, fps: 60, rate: 60, couple: true, bodies: [{ name: 'floor', kind: 'fixed', shapes: [{ box: [1, 0.1, 1] }] }], rules: [{ when: { at: 0 }, do: [{ start: 'tap' }] }],
  liquids: [{ name: 'tap', min: [0, 0, 0], max: [0.001 * (dx > 1e-3 ? 30 : 1), 0.001 * (dx > 1e-3 ? 30 : 1), 0.001 * (dx > 1e-3 ? 30 : 1)], dx, particles: 1000, jets: [{ at: [0.0005, 0.0005, 0.0005], dir: [0, -1, 0], radius: 100, head: { height: 1e4, area: 1e9, volume: 1e9 } }], ...extra }] });

test("a liquid region's jets are held to its particles before it starts, before the GPU is asked for", () => {
  for (const dx of [1e-4, 0.006]) {
    const r = child(`
      const { graph, cook } = await import('./src/index.js'), { mkdtempSync } = await import('node:fs'), { join } = await import('node:path'), { tmpdir } = await import('node:os');
      const t0 = Date.now();
      try { await cook(graph('t', g => g.machine('run', [], ${JSON.stringify(tap(dx))})), { cacheDir: mkdtempSync(join(tmpdir(), 'r16-')) }); console.log(JSON.stringify({ code: 'cooked', ms: Date.now() - t0 })); }
      catch (e) { console.log(JSON.stringify({ code: e.code, message: e.message.slice(0, 300), ms: Date.now() - t0 })); }`);
    assert.equal(r.status, 0, `dx ${dx}: exit ${r.status} ${r.signal ?? ''} (timed out: the jet emitted without end): ${r.stderr.slice(-300)}`);
    const out = JSON.parse(r.stdout.trim().split('\n').at(-1));
    // (refused, as the region starts: with or without a GPU here, before it is asked for)
    assert.equal(out.code, 'over_limit', `dx ${dx}: ${JSON.stringify(out)}`);
    assert.match(out.message, /would emit .* particles a frame from its jets, more than the 1000/);
  }
});

test("a jet's radius must be above nothing and its direction a direction", () => {
  for (const jet of [{ at: [0, 0.05, 0], radius: 0 }, { at: [0, 0.05, 0], dir: [0, 0, 0] }]) {
    assert.throws(() => graph(name(), g => g.machine('run', [], { seconds: 0.1, bodies: [{ name: 'floor', kind: 'fixed', shapes: [{ box: [1, 0.1, 1] }] }], liquids: [{ name: 'w', min: [-0.05, 0, -0.05], max: [0.05, 0.1, 0.05], jets: [jet] }] })), e => e instanceof DaedalaError && e.code === 'setting_range' && /jets\[0\]/.test(e.message), JSON.stringify(jet));
  }
});

test('a tap as scenes give one runs as before (or the GPU is not here)', async () => {
  // (a vessel's tap: 3 mm across, its head 10 cm, into a region of 6 mm cells: a few dozen particles a frame)
  const settings = { seconds: 0.2, fps: 60, rate: 600, bodies: [{ name: 'floor', kind: 'fixed', at: [0, -0.05, 0], shapes: [{ box: [0.5, 0.05, 0.5] }] }], rules: [{ when: { at: 0 }, do: [{ start: 'w' }] }],
    liquids: [{ name: 'w', min: [-0.05, 0, -0.05], max: [0.05, 0.12, 0.05], jets: [{ at: [0, 0.1, 0], dir: [0, -1, 0], radius: 0.003, head: { height: 0.1, area: 0.002, volume: 0.0002 } }], measures: [{ name: 'held', body: 'floor', box: [[-0.05, 0.05, -0.05], [0.05, 0.2, 0.05]] }] }] };
  try {
    const d = (await cook(graph(name(), g => g.machine('run', [], settings)), { cacheDir: tempDir() })).values.get('run').detail.machine;
    assert.ok(d.regions.w.count > 0, JSON.stringify(d.regions.w));
  } catch (e) { assert.equal(e.code, 'gpu_unavailable', e.message); }
});
