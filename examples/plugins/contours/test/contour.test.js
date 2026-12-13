// The contour node builds a TSL node, and its CPU twin draws a line at every spacing and none between.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { float } from 'three/tsl';
import { contourLines, contourMask } from '../nodes/contour.js';

test('contourLines makes a node', () => {
  const n = contourLines({ height: float(1.25), spacing: float(0.5) });
  assert.ok(n && n.isNode, 'a TSL node');
});

test('contourMask: lines at each spacing, clear between', () => {
  for (const h of [0, 0.5, 1, -1.5]) assert.equal(contourMask(h, 0.5, 0.01), 1, `a line at ${h}`);
  for (const h of [0.25, 0.75, -1.25]) assert.equal(contourMask(h, 0.5, 0.01), 0, `clear at ${h}`);
});
