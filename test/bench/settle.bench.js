// Settling 3,000 pebbles (20 spheres each) among a few boulders: the hash's cells are sized by the boulders, so each pebble
// tested hundreds of neighbours' spheres. Before: 2840 ms; numeric keys and a per-candidate overlap bound: 502 ms.
import { test } from 'node:test';
import { settle } from '../../src/solvers/settle.js';
import { best, withinBudget } from './helpers.js';

test('3,000 pebbles settled among boulders', async t => {
  const run = () => {
    let s = 7; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    const peb = { spheres: Array.from({ length: 20 }, (_, k) => [0.012 * Math.cos(k), 0.008 + 0.004 * (k % 3), 0.012 * Math.sin(k), 0.006]), foot: [[0, 0, 0]], radius: 0.02, height: 0.016 };
    const shapes = [{ spheres: [[0, 0.4, 0, 0.4]], foot: [[0, 0, 0]], radius: 0.4, height: 0.8 }, peb], things = [];
    for (let i = 0; i < 5; i++) things.push({ p: [rnd() * 4, 0, rnd() * 4], shape: 0, fixed: true });
    for (let i = 0; i < 3000; i++) things.push({ p: [rnd() * 3, 0, rnd() * 3], shape: 1, s: 0.8 + 0.4 * rnd() });
    return settle(things, shapes, { seed: 3, ground: () => 0 }).report;
  };
  const { ms } = await best(run);
  withinBudget(t, 'settle', ms, 1400, 'was 2840 ms');
});
