// streambed.
// - The largest grain water can move is Manning's bed shear against Shields' threshold: a known number for a known flow.
// - A flume whose water runs faster downstream sorts its bed coarser downstream, cell for cell the movable grain.
// - A stone standing in a current has a hollow scoured at its upstream face and a tail of sand in its lee; the shaping
//   stays within its limits and under the water's surface; nothing is laid inside the stone.
// - A shore sloping into still water is sorted by height: silt deep down, sand in the shallows, coarse at the waterline,
//   with a step cut where the water laps it.
// - Gravel lies thicker on coarse bed than on silt, none inside a stone, sizes in their range, the same every run; in fast
//   water dipping upstream with long axes across the flow.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import { movableGrain } from '../../src/ops/streambed.js';
import { tempDir } from './helpers.js';

const run = async build => (await cook(graph('t', build), { cacheDir: tempDir() })).values;
const field = g => [...g.fields.values()][0];
const at = (f, layer, x, z) => { const i = Math.floor((x - f.origin[0]) / f.dx), j = Math.floor((z - f.origin[2]) / f.dx); return f.layer(layer)[j * f.dims[0] + i]; };
const cylinder = g => g.generate('stone', { code: () => {
  const P = [], polys = [], n = 24, r = 0.1, h = 0.3;
  for (let k = 0; k < n; k++) { const a = k / n * 2 * Math.PI; P.push(r * Math.cos(a), -0.02, r * Math.sin(a), r * Math.cos(a), h, r * Math.sin(a)); }
  for (let k = 0; k < n; k++) { const a = 2 * k, b = 2 * ((k + 1) % n); polys.push([a, b, b + 1, a + 1]); }
  polys.push(Array.from({ length: n }, (_, k) => 2 * (n - 1 - k))); polys.push(Array.from({ length: n }, (_, k) => 2 * k + 1));
  return { P, polys };
} });

test("the movable grain: Manning's bed shear against Shields", () => {
  // tau = rho g n^2 u^2 / h^(1/3); D = tau / (theta_c (rho_s - rho) g)
  const u = 1, h = 0.1, n = 0.035, tau = 1000 * 9.81 * n * n * u * u / Math.cbrt(h), D = tau / (0.047 * 1650 * 9.81);
  assert.ok(Math.abs(movableGrain(u, h) - D) < 1e-12);
  assert.ok(Math.abs(D - 0.0340) < 0.0005, `1 m/s, 10 cm deep: ${(D * 1000).toFixed(1)} mm`);
  assert.ok(movableGrain(2, h) / movableGrain(1, h) > 3.99 && movableGrain(2, h) / movableGrain(1, h) < 4.01, 'as the square of the speed');
});

test('a flume: faster water, coarser bed', async () => {
  const v = await run(g => {
    const cells = g.heightfield('cells', { size: [2, 0.5], dx: 0.0125, layers: { height: 0 } });
    const flow = g.heightfield('flow', { size: [2.2, 0.6], dx: 0.025, name: 'flow', layers: { height: 0, water: 0.05, u: '0.05 + (x + 1.1) * 0.55', v: 0 } });
    g.streambed('bed', [cells, flow], { gravel: 20000, seed: 3 });
  });
  const b = v.get('bed'), f = field(b);
  // mean grain in ten bands down the flume rises band by band
  const bands = Array.from({ length: 10 }, (_, k) => { let s = 0, c = 0; for (let x = -1 + k * 0.2 + 0.01; x < -1 + (k + 1) * 0.2; x += 0.0125) for (let z = -0.2; z < 0.2; z += 0.0125) { s += at(f, 'grain', x, z); c++; } return s / c; });
  for (let k = 1; k < 10; k++) assert.ok(bands[k] > bands[k - 1] - 0.02, `band ${k}: ${bands.map(x => x.toFixed(2)).join(' ')}`);
  assert.ok(bands[0] < 0.4 && bands[9] > 0.75, `sand where it is slow, coarse where it is fast: ${bands[0].toFixed(2)} .. ${bands[9].toFixed(2)}`);
  // each cell keeps what its water moves
  const x = 0.5, u = 0.05 + (x + 1.1) * 0.55;
  assert.ok(Math.abs(at(f, 'moves', x + 0.006, 0.006) - movableGrain(u, 0.05)) / movableGrain(u, 0.05) < 0.02);
  // more small stones on the coarse half
  const P = b.P; let slow = 0, fast = 0; for (let i = 0; i < b.pointCount; i++) (P[i * 3] < 0 ? slow++ : fast++);
  assert.ok(fast > 1.3 * slow, `gravel: ${slow} on the slow half, ${fast} on the fast`);
  const size = b.points.data('size'); for (const s of size) assert.ok(s >= 0.009 - 1e-6 && s <= 0.045 + 1e-6);
  // in the fast water they lie as the current leaves them: flat faces dipping upstream, long axes across the flow
  const up = b.points.data('up'), yaw = b.points.data('yaw'); let dip = 0, across = 0, m = 0;
  for (let i = 0; i < b.pointCount; i++) if (P[i * 3] > 0.5) { dip += up[i * 3]; across += Math.abs(Math.cos(yaw[i])); m++; }   // (yaw 0 lays the long axis along x)
  assert.ok(dip / m < -0.05, `faces tipped to face upstream (-x): mean up.x ${(dip / m).toFixed(3)}`);
  assert.ok(across / m < 0.5, `long axes across the current: mean |cos yaw| ${(across / m).toFixed(3)} (0.64 at random)`);
  const again = (await run(g => {
    const cells = g.heightfield('cells', { size: [2, 0.5], dx: 0.0125, layers: { height: 0 } });
    const flow = g.heightfield('flow', { size: [2.2, 0.6], dx: 0.025, name: 'flow', layers: { height: 0, water: 0.05, u: '0.05 + (x + 1.1) * 0.55', v: 0 } });
    g.streambed('bed', [cells, flow], { gravel: 20000, seed: 3 });
  })).get('bed');
  assert.deepEqual(Array.from(again.P), Array.from(P), 'the same every run');
});

test('a stone in a current: a hollow upstream, a tail in its lee, kept under the water', async () => {
  const v = await run(g => {
    const cells = g.heightfield('cells', { size: [1.2, 0.8], dx: 0.0125, layers: { height: 0 } });
    const flow = g.heightfield('flow', { size: [1.4, 1.0], dx: 0.025, name: 'flow', layers: { height: 0, water: 0.1, u: 0.8, v: 0 } });
    g.streambed('bed', [cells, flow, cylinder(g)], { gravel: 20000 });
  });
  const b = v.get('bed'), f = field(b), dz = f.layer('dz'), lev = f.layer('level'), H = f.layer('height'), lim = [-0.02, 0.005];
  const up = at(f, 'dz', -0.125, 0.0), flank = at(f, 'dz', -0.03, 0.125), lee = Math.max(at(f, 'dz', 0.2, 0.0), at(f, 'dz', 0.24, 0.0), at(f, 'dz', 0.28, 0.0)), far = at(f, 'dz', -0.45, 0.3);
  assert.ok(up < -0.012, `scoured at the upstream face: ${up.toFixed(4)}`);
  assert.ok(flank < -0.004, `and round the flanks: ${flank.toFixed(4)}`);
  assert.ok(lee > 0.001, `a tail of sand in its lee: ${lee.toFixed(4)}`);
  assert.ok(Math.abs(far) < 0.004, `nothing much far from it: ${far.toFixed(4)}`);
  for (let i = 0; i < dz.length; i++) { assert.ok(dz[i] >= lim[0] - 1e-9 && dz[i] <= lim[1] + 1e-9); assert.ok(H[i] + dz[i] <= lev[i] - 0.006 + 1e-9); }
  assert.equal(at(f, 'covered', 0.006, 0.006), 1, 'the stone covers its own cells');
  const P = b.P; for (let i = 0; i < b.pointCount; i++) assert.ok(Math.hypot(P[i * 3], P[i * 3 + 2]) > 0.09, 'no gravel inside the stone');
  assert.equal(b.detail.streambed.pieces, 1);
});

test('a shore into still water: sorted by height, a step at the waterline', async () => {
  const v = await run(g => {
    const slope = '0.15 - (x + 1) * 0.4';                   // +0.15 at x = -1 down to -0.65 at x = 1: the waterline at x = -0.625
    const cells = g.heightfield('cells', { size: [2, 0.4], dx: 0.0125, layers: { height: slope, shore: '-(x + 0.625)' } });
    const flow = g.heightfield('flow', { size: [2.2, 0.6], dx: 0.025, name: 'flow', layers: { height: slope, water: 'max(0 - height, 0)', u: 0, v: 0 } });
    g.streambed('bed', [cells, flow], {});
  });
  const f = field(v.get('bed')), xOf = e => (0.15 - e) / 0.4 - 1;
  const gAt = e => at(f, 'grain', xOf(e), 0.05);
  assert.ok(gAt(-0.6) < 0.17, `silt deep down: ${gAt(-0.6).toFixed(2)}`);
  assert.ok(gAt(-0.1) > 0.17 && gAt(-0.1) < 0.5, `sand in the shallows: ${gAt(-0.1).toFixed(2)}`);
  assert.ok(gAt(-0.005) > 0.7, `coarse at the waterline: ${gAt(-0.005).toFixed(2)}`);
  assert.ok(at(f, 'dz', xOf(-0.012), 0.05) < -0.003, `a step where the water laps: ${at(f, 'dz', xOf(-0.012), 0.05).toFixed(4)}`);
});
