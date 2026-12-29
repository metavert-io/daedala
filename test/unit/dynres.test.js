// Dynamic resolution (src/perf/dynres.js): a machine that cannot hold the target at full scale is brought down to the
// scale it can hold and stays there (no see-saw); one with room goes back up; changes are at most one a second.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createResolution } from '../../src/perf/dynres.js';

// a page whose frame takes cost(scale) ms of work, shown at the next 60 Hz refresh
const run = (cost, seconds, r) => { let t = 0; const changes = []; while (t < seconds * 1000) { const work = cost(r.scale), dt = Math.ceil(work / (1000 / 60) - 1e-9) * (1000 / 60); const before = r.scale; r.feed(dt); if (r.scale !== before) changes.push(t); t += dt; } return changes; };

test('too slow at full scale: steps down to the scale that holds 60 fps, and stays', () => {
  const applied = [], r = createResolution({ apply: s => applied.push(s) });
  // (the GPU's work grows with the pixels: 22 ms at full scale, so 0.8 or below fits in a refresh)
  const changes = run(s => 22 * s * s + 1, 60, r);
  assert.ok(r.scale <= 0.85 && r.scale >= 0.6, `settled at ${r.scale}`);
  assert.ok(22 * r.scale * r.scale + 1 <= 1000 / 60, 'the settled scale fits in a refresh');
  for (let i = 1; i < changes.length; i++) assert.ok(changes[i] - changes[i - 1] >= 990, 'at most one change a second');
  assert.ok(changes.length <= 8, `no see-saw: ${changes.length} changes in a minute (${r.history.map(h => `${h.to}:${h.why}`).join(' ')})`);
  assert.deepEqual(applied[applied.length - 1], r.scale);
});

test('room to spare: goes back up to full scale after a slow patch', () => {
  const r = createResolution();
  run(s => 30 * s * s, 10, r);              // a heavy view: down
  const low = r.scale;
  run(s => 8 * s * s, 30, r);               // a light one: back up
  assert.ok(low < 1 && r.scale === 1, `down to ${low}, back to ${r.scale}`);
});

test('never below min; ignores a frame after the tab was hidden', () => {
  const r = createResolution({ min: 0.7 });
  run(() => 80, 20, r);
  assert.equal(r.scale, 0.7);
  r.feed(5000); assert.equal(r.scale, 0.7);
});

test('a step up that brings dropped frames is taken back, though the median is good; frames that drop at every scale are not its fault', () => {
  const run = dropsAt => { const r = createResolution({ min: 0.6, apply: () => {} }); r.reset(0.8); let k = 0; for (let t = 0; t < 12000;) { const dt = k++ % 25 === 0 && dropsAt(r.scale) ? 33.3 : 16.6; r.feed(dt); t += dt; } return r; };
  const a = run(s => s > 0.85); assert.ok(a.history.some(h => h.why === 'probe' && h.to === 0.9), 'it tries 0.9'); assert.ok(a.history.some(h => h.why === 'drops' && h.from === 0.9), `and comes back: ${JSON.stringify(a.history)}`); assert.ok(!a.history.some(h => h.to === 1));
  const b = run(() => true); assert.ok(!b.history.some(h => h.why === 'drops') && b.scale === 1, `something else on the machine drops them: ${JSON.stringify(b.history)}`);
});

test('with a most given to reset: no step up goes past it, a slow patch is still made up for, and the next reset lifts it', () => {
  const r = createResolution({ min: 0.5 }); r.reset(0.8, 0.8);
  run(s => 8 * s * s, 20, r);               // room to spare, and it stays
  assert.equal(r.scale, 0.8); assert.equal(r.history.length, 0);
  run(s => 40 * s * s, 6, r); const low = r.scale;
  run(s => 8 * s * s, 60, r);               // down for a slow patch, and back, no farther
  assert.ok(low < 0.8 && r.scale === 0.8, `down to ${low}, back to ${r.scale}`);
  r.reset(0.8); run(s => 8 * s * s, 20, r);
  assert.equal(r.scale, 1);
  // (a page may keep to a share it worked out itself, which is no round number)
  const odd = createResolution({ min: 0.5 }); odd.reset(0.8257546, 0.8257546); run(s => 8 * s * s, 20, odd); assert.deepEqual(odd.history, [], 'nor by a rounding');
  odd.reset(0.6, 0.8257546); run(s => 8 * s * s, 30, odd); assert.equal(odd.scale, 0.825);
});
