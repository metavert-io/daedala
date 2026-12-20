// A machine's surroundings (the room it stands in, given once): they collide as drawn at every edition, and machine.json
// gives them to the page; a part that falls past every fixed body, or is still falling at the end, is reported
// (detail.machine.fell) with the time it went.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { graph, cook } from '../../src/index.js';
import { fallen } from '../../src/solvers/machine-audit.js';
import { tempDir } from './helpers.js';

const run = async (settings, out = null) => (await cook(graph('t', g => g.machine('run', [], { seconds: 1.2, rate: 600, ...(out ? { out } : {}), ...settings })), { cacheDir: tempDir(), keepGoing: true })).values.get('run').detail.machine;
// a steel ball rolled off a bench 0.4 m up; a floor and a wall as the surroundings
const bench = { name: 'bench', kind: 'fixed', at: [0, 0.4, 0], shapes: [{ box: [0.3, 0.02, 0.2] }] };
const ball = { name: 'ball', at: [0.25, 0.45, 0], velocity: [1.5, 0, 0], shapes: [{ sphere: 0.02 }], material: 'steel' };
const room = [{ box: [2, 0.05, 2], at: [0, -0.05, 0], material: 'pine', look: 'floor' }, { box: [0.05, 1, 2], at: [1.2, 1, 0], look: 'wall' }];

test('without surroundings, the ball rolled off the bench falls past every fixed body: reported, with when', async () => {
  const d = await run({ bodies: [bench, ball], measures: [{ name: 'y', kind: 'height', of: 'ball' }] });
  assert.ok(d.measures.y.final < -1, `it fell on: ${d.measures.y.final}`);
  assert.equal(d.lowestFixed, 0.38);
  assert.equal(d.fell.length, 1);
  assert.equal(d.fell[0].part, 'ball'); assert.equal(d.fell[0].why, 'below');
  // (off the bench's edge at 0.05 m at 1.5 m/s, then 0.07 m of fall below its top: 0.033 + 0.12 s)
  assert.ok(d.fell[0].t > 0.1 && d.fell[0].t < 0.2, `went below at ${d.fell[0].t} s`);
});

test('with surroundings it lands on the floor, at edition 1 and with collideAsDrawn; machine.json gives the room to the page', async () => {
  for (const ed2 of [false, true]) {
    // (a graph built in code writes inside the working folder's project, or the working folder: a temporary one)
    const dir = tempDir(), prev = process.cwd();
    process.chdir(dir);
    let d; try { d = await run({ ...(ed2 ? { collideAsDrawn: true } : {}), surroundings: room, bodies: [bench, ball], measures: [{ name: 'y', kind: 'height', of: 'ball' }] }, 'out'); } finally { process.chdir(prev); }
    assert.ok(Math.abs(d.measures.y.final - 0.02) < 0.002, `rests on the floor: ${d.measures.y.final}`);
    assert.equal(d.fell.length, 0, JSON.stringify(d.fell));
    const doc = JSON.parse(readFileSync(join(dir, 'out', 'machine.json'), 'utf8'));
    assert.deepEqual(doc.surroundings.map(p => p.look), ['floor', 'wall']);
  }
});

test('a part still falling at the end of the run is reported as falling', () => {
  // (a part in free fall over its last frames, never below the lowest fixed point; one at rest)
  const fps = 60, n = 10, falling = new Float32Array(n * 7), still = new Float32Array(n * 7);
  for (let f = 0; f < n; f++) { falling[f * 7 + 1] = 5 - 0.5 * 9.81 * (f / fps) ** 2; still[f * 7 + 1] = 1; }
  const r = fallen({ parts: [{ name: 'a', body: 'a', kind: 'dynamic', data: falling }, { name: 'b', body: 'b', kind: 'dynamic', data: still }, { name: 'c', body: 'c', kind: 'fixed', data: falling }], fps, lowest: 0 });
  assert.equal(r.length, 1); assert.equal(r[0].part, 'a'); assert.equal(r[0].why, 'falling');
  assert.ok(r[0].vy < -1.3 && r[0].vy > -1.6, `${r[0].vy}`);
});
