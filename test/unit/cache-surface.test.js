// The cache's surface option: only the points near the top of their column are kept (the skin of a body of water and what is
// thrown above it), whatever the columns' heights.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nearTop } from '../../src/cache/writer.js';

test('nearTop keeps each column\'s top layer and the points thrown above it', () => {
  // two columns 0.1 m wide: one water from 0 to 1 m (a point every 0.1 m), one from 0 to 0.5 m with a drop at 2 m above it
  const P = [];
  for (let y = 0.05; y < 1; y += 0.1) P.push(0.05, y, 0.05);
  for (let y = 0.05; y < 0.5; y += 0.1) P.push(0.15, y, 0.05);
  P.push(0.15, 2.0, 0.05);
  const keep = nearTop(Float32Array.from(P), { dx: 0.1, depth: 0.25 }).map(i => [P[i * 3], +P[i * 3 + 1].toFixed(2)]);
  // first column: its top three layers (0.95, 0.85, 0.75); second: the drop, and the water's own top under it (0.45 to 0.25)
  assert.deepEqual(keep.filter(([x]) => x < 0.1).map(([, y]) => y), [0.75, 0.85, 0.95]);
  assert.deepEqual(keep.filter(([x]) => x > 0.1).map(([, y]) => y), [0.25, 0.35, 0.45, 2]);
});

test('nearTop keeps only the layers a keep test passes: at sea, what stands clear of it', () => {
  // three columns 0.1 m wide, the sea's surface at 0.5: water to 0.52 (level with it), to 0.9 (standing clear), and to 0.5
  // with a drop at 1.4 over it
  const P = [];
  for (let y = 0.05; y < 0.52; y += 0.1) P.push(0.05, y, 0.05);
  for (let y = 0.05; y < 0.9; y += 0.1) P.push(0.15, y, 0.05);
  for (let y = 0.05; y < 0.5; y += 0.1) P.push(0.25, y, 0.05);
  P.push(0.25, 1.4, 0.05);
  const keep = nearTop(Float32Array.from(P), { dx: 0.1, depth: 0.25, keep: (x, z, top) => top > 0.5 + 0.1 }).map(i => [+P[i * 3].toFixed(2), +P[i * 3 + 1].toFixed(2)]);
  assert.deepEqual(keep.filter(([x]) => x < 0.1), []);
  assert.deepEqual(keep.filter(([x]) => x > 0.1 && x < 0.2).map(([, y]) => y), [0.65, 0.75, 0.85]);
  assert.deepEqual(keep.filter(([x]) => x > 0.2).map(([, y]) => y), [1.4]);
});
