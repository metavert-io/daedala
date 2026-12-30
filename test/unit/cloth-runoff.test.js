import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCloth } from '../../src/solvers/cloth.js';

test('runoff continues after rainfall has stopped', () => {
  const sheet = createCloth({
    P: [0,0,0, 1,0,0, 0,.1,1, 1,.1,1], tris: [0,2,3, 0,3,1],
    pinned: [1,1,1,1], capacity: .003, rain: 0, flow: 30
  });
  sheet.water[3] = .1;
  let received = 0;
  for (let i = 0; i < 60; i++) {
    sheet.step(1/60, 1);
    for (const event of sheet.spills) received += event.mass;
  }
  assert.ok(received > .098);
  assert.ok(Math.abs(.1 - sheet.waterTotal() - received) < 1e-12);
});

test('simultaneous downhill transfers divide available water', () => {
  const sheet = createCloth({
    P: [0,1,0, 1,0,0, 0,0,1, -1,0,0, 0,0,-1],
    tris: [0,1,2, 0,2,3, 0,3,4, 0,4,1], pinned: [1,1,1,1,1],
    rain: 1e-12, flow: 60, capacity: 100
  });
  sheet.water[0] = 1;
  sheet.step(1/60, 1);
  assert.ok(Math.abs(sheet.waterTotal() - 1) < 1e-10);
  for (let i = 1; i < 5; i++) assert.ok(Math.abs(sheet.water[i] - .25) < 1e-10);
});
