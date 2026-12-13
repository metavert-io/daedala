// Traffic: the Intelligent Driver Model against its own steady state, and cars on a street grid.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDM, idmAccel, equilibriumGap, equilibriumSpeed, fundamentalFlow, ringRoad, createTraffic } from '../../src/city/traffic.js';
import { Network } from '../../src/city/network.js';
import { signalPlan } from '../../src/city/junctions.js';

test('IDM: at the equilibrium gap a car neither speeds up nor slows; free road gives v0', () => {
  for (const v of [2, 6, 10, 13]) assert.ok(Math.abs(idmAccel(v, equilibriumGap(v), 0)) < 1e-9, `v ${v}`);
  assert.ok(Math.abs(equilibriumSpeed(1e9) - IDM.v0) < 1e-6);
  assert.equal(equilibriumSpeed(IDM.s0), 0);
  // the formula itself, written out at v = 10: (2 + 14) / sqrt(1 - (10 / 13.9)^4)
  assert.ok(Math.abs(equilibriumGap(10) - 16 / Math.sqrt(1 - (10 / 13.9) ** 4)) < 1e-12);
});

test('IDM on a ring road: a disturbed stream settles to the equilibrium spacing and the fundamental diagram flow', () => {
  // free flow (stable) and dense (stable) densities
  for (const [n, L] of [[20, 2000], [60, 600]]) {
    const ring = ringRoad(n, L, IDM, { perturb: 3 });
    for (let t = 0; t < 600 / 0.05; t++) ring.step(0.05);
    const want = equilibriumSpeed(L / n - IDM.length);
    const vs = ring.cars.map(c => c.v), mean = vs.reduce((a, b) => a + b, 0) / n;
    assert.ok(Math.abs(mean - want) / want < 0.01, `n ${n}: mean speed ${mean} vs ${want}`);
    assert.ok(Math.max(...vs) - Math.min(...vs) < 0.05 * want, 'the disturbance has died out');
    // flow past a point = density x speed = the fundamental diagram's
    const rho = n / L; assert.ok(Math.abs(rho * mean - fundamentalFlow(rho)) / fundamentalFlow(rho) < 0.01);
  }
});

test('IDM: the fundamental diagram rises with density, peaks, and falls to zero at jam density', () => {
  const jam = 1 / (IDM.s0 + IDM.length);
  const qs = [0.005, 0.01, 0.02, 0.03, 0.05, 0.08, 0.1, 0.13, jam * 0.999].map(r => fundamentalFlow(r));
  const peak = qs.indexOf(Math.max(...qs));
  for (let i = 1; i <= peak; i++) assert.ok(qs[i] > qs[i - 1], 'rising');
  for (let i = peak + 1; i < qs.length; i++) assert.ok(qs[i] < qs[i - 1], 'falling');
  assert.ok(qs[qs.length - 1] < 0.01 * qs[peak]);
  assert.ok(qs[peak] > 0.4 && qs[peak] < 0.7, `capacity ${qs[peak] * 3600} veh/h`);
});

test('traffic on a street grid: cars never run into each other and keep to the limits', () => {
  const net = new Network();
  for (let i = 0; i <= 4; i++) { net.addSegment(0, i * 120, 480, i * 120, { kind: i === 2 ? 2 : 1 }); net.addSegment(i * 120, 0, i * 120, 480, { kind: 1 }); }
  const tr = createTraffic(net, { cars: 120, seed: 4 });
  assert.ok(tr.cars.length > 80);
  let minGap = Infinity, maxV = 0;
  for (let t = 0; t < 2000; t++) {
    tr.step(0.1);
    if (t % 10) continue;
    const byLane = new Map();
    for (const c of tr.cars) { const k = c.e * 2 + (net.a[c.e] === c.from ? 0 : 1); if (!byLane.has(k)) byLane.set(k, []); byLane.get(k).push(c); maxV = Math.max(maxV, c.v); }
    for (const l of byLane.values()) { l.sort((a, b) => a.s - b.s); for (let i = 1; i < l.length; i++) minGap = Math.min(minGap, l[i].s - l[i - 1].s - IDM.length); }
  }
  assert.ok(minGap > 0, `closest gap ${minGap}`);
  assert.ok(maxV <= 14 + 1e-6, `fastest ${maxV}`);
  const moved = [...tr.counts].reduce((a, b) => a + b, 0);
  assert.ok(moved > 300, `${moved} street entries in 200 s`);
});

test('ops: traffic counts cars per street in a graph', async () => {
  const { graph, cook } = await import('../../src/index.js');
  const { tempDir } = await import('./helpers.js');
  const { values } = await cook(graph('t', g => {
    const s = g.streets('grid', { method: 'grow', rule: 'grid', box: [-300, -300, 300, 300], segment: 40, blockLength: 120, maxSegments: 300 });
    g.traffic('rush', s, { cars: 80, seconds: 120 });
  }), { cacheDir: tempDir() });
  const r = values.get('rush'); assert.ok(r.detail.traffic.cars > 40); assert.ok(r.prims.data('traffic').some(v => v > 0));
});

test('level of detail: far cars step less often (a fraction of the work), and the traffic still never conflicts, never runs into the car ahead and carries about as many cars', () => {
  // a 1.2 km grid of main streets with signals at every crossing, the camera at one corner
  const grid = () => { const net = new Network(); for (let i = 0; i <= 12; i++) { net.addSegment(0, i * 100, 1200, i * 100, { kind: 2 }); net.addSegment(i * 100, 0, i * 100, 1200, { kind: 2 }); } return net; };
  const run = lod => {
    const net = grid(), plans = new Map();
    for (const n of net.nodes()) if (net.adj[n].length >= 3) plans.set(n, { control: 'signal', ...signalPlan(net, n, { first: net.adj[n][0], offset: (n * 7) % 30 }) });
    const tr = createTraffic(net, { cars: 500, seed: 6, control: n => plans.get(n) ?? null });
    let stepped = 0, calls = 0, badRes = 0, overlap = 0;
    for (let t = 0; t < 3000; t++) {
      tr.step(0.05, lod ? { lod: { x: 0, z: 0, near: 250, far: 600 } } : {});
      stepped += tr.stepped / Math.max(1, tr.cars.length); calls++;
      if (t % 5) continue;
      // reservations: no two conflicting movements held in a box at once
      for (const n of plans.keys()) { const j = tr.junction(n), r = [...j.res.values()]; for (let a = 0; a < r.length; a++) for (let b = a + 1; b < r.length; b++) if (r[a][0] !== r[b][0] && j.table.conflicts(r[a][0], r[a][1], r[b][0], r[b][1])) badRes++; }
      // nobody into the car ahead in a lane
      const lanes = new Map(); for (const c of tr.cars) { const k = c.e * 2 + (net.a[c.e] === c.from ? 0 : 1); if (!lanes.has(k)) lanes.set(k, []); lanes.get(k).push(c); }
      for (const l of lanes.values()) { l.sort((p, q) => p.s - q.s); for (let i = 1; i < l.length; i++) if (l[i].s - l[i].len - l[i - 1].s < -0.5) overlap++; }
    }
    return { share: stepped / calls, badRes, overlap, moved: [...tr.counts].reduce((a, b) => a + b, 0), cars: tr.cars.length };
  };
  const full = run(false), lod = run(true);
  assert.ok(full.share > 0.99, `without a level of detail every car steps (${full.share.toFixed(2)})`);
  assert.ok(lod.share < 0.45, `with one, far fewer: ${lod.share.toFixed(2)} of the cars a step`);
  assert.equal(lod.badRes, 0, 'no conflicting reservations'); assert.equal(lod.overlap, 0, 'nobody into the car ahead');
  assert.ok(Math.abs(lod.moved - full.moved) / full.moved < 0.15, `streets entered: ${lod.moved} with, ${full.moved} without`);
});
