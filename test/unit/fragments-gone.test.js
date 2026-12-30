// fragmentGeometry's gone (daedala/nodes/fragments): when the material at each vertex eroded away rides in the interleaved
// buffer beside crack, piece, arrive and the skin's normal, as its seventh float, and only when the mesh has it (a
// pipeline binds at most 8 vertex buffers); fragmentMaterial builds with front.gone and without it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three/webgpu';
import { fragmentGeometry, fragmentMaterial } from '../../src/nodes/fragments.js';
import { SOLIDS } from '../../src/solvers/mpm-solid-materials.js';

const mesh = () => ({
  position: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]), normal: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
  crack: new Float32Array([0, 0, 1, 1]), piece: new Uint16Array([0, 0, 1, 1]), index: new Uint32Array([0, 1, 2, 1, 3, 2]), arrive: new Float32Array([0, 0, 1e-5, 2e-5]),
});

test('gone is the seventh float of the interleaved buffer when the mesh has it', () => {
  const g = fragmentGeometry({ ...mesh(), gone: new Float32Array([1e3, 1e3, 5e-5, 6e-5]) }, THREE), a = g.getAttribute('gone');
  assert.ok(a);
  assert.equal(a.data.stride, 7);
  assert.deepEqual([0, 1, 2, 3].map(i => +a.getX(i).toPrecision(6)), [1e3, 1e3, 5e-5, 6e-5]);
  assert.deepEqual([0, 1, 2, 3].map(i => +g.getAttribute('arrive').getX(i).toPrecision(6)), [0, 0, 1e-5, 2e-5]);
});

test('without gone the buffer keeps its six floats and has no gone', () => {
  const g = fragmentGeometry(mesh(), THREE);
  assert.equal(g.getAttribute('gone'), undefined);
  assert.equal(g.getAttribute('arrive').data.stride, 6);
});

test('the material builds with front.gone and without it', () => {
  const time = THREE.TSL.uniform(0);
  for (const gone of [true, false]) assert.ok(fragmentMaterial(THREE, SOLIDS.oak.look, { grainAxis: [1, 0, 0], front: { time, gone } }).colorNode);
});
