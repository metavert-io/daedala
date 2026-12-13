// Transit lines from demand, stops, timetables; canal pounds and locks: the chamber against Torricelli's law, water
// used per lockful, boats worked through a flight.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Network } from '../../src/city/network.js';
import { demandLoads, layLines, placeStops, timetable } from '../../src/city/transit.js';
import { canalProfile, lockLevel, createLock } from '../../src/city/canal.js';

// a 2 km square grid of 100 m blocks; homes spread out to the west, jobs bunched in the east
function town() {
  const net = new Network({ snap: 0.5, cell: 60 });
  for (let i = 0; i <= 20; i++) { net.addSegment(0, i * 100, 2000, i * 100, { kind: i === 10 ? 2 : 1 }); net.addSegment(i * 100, 0, i * 100, 2000, { kind: i === 10 ? 2 : 1 }); }
  const origins = [], dests = [];
  for (let i = 0; i < 400; i++) { const a = (i * 0.6180339) % 1, b = (i * 0.7548777) % 1; origins.push({ x: a * 900, z: b * 2000, w: 1 }); }
  for (let i = 0; i < 100; i++) { const a = (i * 0.6180339) % 1, b = (i * 0.7548777) % 1; dests.push({ x: 1500 + a * 400, z: 800 + b * 400, w: 4 }); }
  return { net, origins, dests };
}

test('demand on the network: trips from homes to jobs loaded onto their shortest paths', () => {
  const { net, origins, dests } = town();
  const d = demandLoads(net, { origins, dests, zones: 30 });
  assert.ok(d.trips > 30 && d.od.length > 300, `${d.trips} trips, ${d.od.length} pairs`);
  // the busiest edges run west to east (toward the jobs)
  const top = net.edges().sort((p, q) => d.load[q] - d.load[p]).slice(0, 20);
  const eastWest = top.filter(e => Math.abs(net.z[net.a[e]] - net.z[net.b[e]]) < 1).length;
  assert.ok(eastWest > 14, `${eastWest} of the 20 busiest edges run east-west`);
  // trips leave the homes: what loads the westernmost edges is what started there
  const west = net.edges().filter(e => Math.max(net.x[net.a[e]], net.x[net.b[e]]) < 950).reduce((s, e) => s + d.load[e], 0);
  assert.ok(west > 0);
});

test('lines along the busiest corridors: simple connected paths, the first through the busiest edge, more lines serve more', () => {
  const { net, origins, dests } = town();
  const d = demandLoads(net, { origins, dests, zones: 30 });
  const lines = layLines(net, d.load, { count: 4, minLength: 800, maxLength: 3000 });
  assert.equal(lines.length, 4);
  let maxE = 0; for (const e of net.edges()) if (d.load[e] > d.load[maxE]) maxE = e;
  assert.ok(lines[0].edges.includes(maxE), 'the first line runs over the busiest edge');
  for (const l of lines) {
    assert.ok(l.length >= 800 && l.length <= 3000 + 200);
    assert.equal(new Set(l.nodes).size, l.nodes.length, 'no node twice');
    for (let i = 0; i < l.edges.length; i++) { const e = l.edges[i]; assert.ok(new Set([net.a[e], net.b[e]]).has(l.nodes[i]) && new Set([net.a[e], net.b[e]]).has(l.nodes[i + 1]), 'edges join up'); }
  }
  // the share of loaded metres on some line grows with the number of lines
  const served = ls => { const on = new Set(ls.flatMap(l => l.edges)); let a = 0, b = 0; for (const e of net.edges()) { const w = d.load[e] * net.length(e); a += w; if (on.has(e)) b += w; } return b / a; };
  const s1 = served(lines.slice(0, 1)), s4 = served(lines);
  assert.ok(s4 > s1 * 1.6 && s4 > 0.2, `served ${s1.toFixed(2)} with one line, ${s4.toFixed(2)} with four`);
});

test('stops: every few hundred metres along a line, both ends, on junctions when one is near', () => {
  const { net, origins, dests } = town();
  const d = demandLoads(net, { origins, dests, zones: 30 }), [line] = layLines(net, d.load, { count: 1, minLength: 1500, maxLength: 2500 });
  const st = placeStops(net, line, { spacing: 400, snap: 60 });
  assert.equal(st[0].s, 0); assert.ok(Math.abs(st[st.length - 1].s - line.length) < 1e-6);
  for (let i = 1; i < st.length; i++) { const g = st[i].s - st[i - 1].s; assert.ok(g > 250 && g < 560, `gap ${g}`); }
  assert.ok(st.slice(1, -1).every(x => net.adj[x.node].length >= 3), 'inner stops at junctions');
  const tt = timetable({ headway: 600, first: 3600, last: 7200 }, 0, 86400);
  assert.equal(tt.length, 14); assert.equal(tt[0].depart, 3600);
});

test('a lock fills and empties as Torricelli has it: sqrt(dh) falls linearly, T = 2 A sqrt(dh0) / (cd a sqrt(2 g))', () => {
  const spec = { upper: 12.5, lower: 10, area: 22 * 2.2, sluice: 0.5, cd: 0.6 };
  const { T } = lockLevel(spec, 10, 1, 0), want = 2 * spec.area * Math.sqrt(2.5) / (0.6 * 0.5 * Math.sqrt(2 * 9.81));
  assert.ok(Math.abs(T - want) < 1e-9 && T > 60 && T < 300, `fills in ${T.toFixed(0)} s`);
  // half the time leaves a quarter of the head (sqrt halves)
  const h = lockLevel(spec, 10, 1, T / 2).level;
  assert.ok(Math.abs((12.5 - h) - 2.5 / 4) < 1e-9);
  assert.equal(lockLevel(spec, 10, 1, T + 5).level, 12.5);
  assert.ok(Math.abs(lockLevel(spec, 12.5, -1, T).level - 10) < 1e-9, 'empties in the same time');
  // and a numerical integration of A dh/dt = -cd a sqrt(2 g dh) agrees
  let dh = 2.5, t = 0; while (dh > 1e-4) { dh -= 0.6 * 0.5 * Math.sqrt(2 * 9.81 * dh) / spec.area * 0.01; t += 0.01; }
  assert.ok(Math.abs(t - T) / T < 0.01);
});

test('boats through a lock: gates shut before the paddles open, the level follows, a lockful used going up', () => {
  const lock = createLock({ upper: 13, lower: 10, length: 22, width: 2.2, sluice: 0.5, gate: 10, move: 20 });
  const up = lock.arrive({ dir: 1 }), down = lock.arrive({ dir: -1 });
  let bad = 0, t = 0;
  while ((!up.done || !down.done) && t < 3600) {
    lock.step(0.5); t += 0.5; const s = lock.state;
    if (s.paddles && (s.lowerGate > 0 || s.upperGate > 0)) bad++;            // never both a gate open and the paddles drawn
    if (s.lowerGate > 0 && Math.abs(s.level - 10) > 0.01) bad++;              // a lower gate opens only at the lower level
    if (s.upperGate > 0 && Math.abs(s.level - 13) > 0.01) bad++;
  }
  assert.equal(bad, 0); assert.ok(up.done && down.done);
  assert.equal(lock.state.passed, 2);
  // one fill to raise the first boat; the boat going down finds the chamber full: a lockful in all
  assert.ok(Math.abs(lock.state.used - 22 * 2.2 * 3) / (22 * 2.2 * 3) < 0.01, `used ${lock.state.used.toFixed(1)} m3`);
  assert.ok(t > 2 * lock.fillTime(), `${t} s for two passages`);
});

test('a canal profile: level pounds climbing by locks of at most the rise allowed, a flight where the land is steep', () => {
  // a valley floor rising gently, then a steep step of 15 m, then level
  const pts = Array.from({ length: 300 }, (_, i) => [i * 10, 0]);
  const ground = x => (x < 1200 ? 5 + x * 0.004 : x < 1500 ? 9.8 + (x - 1200) * 0.05 : 24.8);
  const p = canalProfile(pts, ground, { start: 3.5, maxRise: 3, minPound: 45 });
  for (let i = 1; i < p.level.length; i++) assert.ok(p.level[i] >= p.level[i - 1], 'never down');
  for (const l of p.locks) { assert.ok(l.rise <= 3 + 1e-9 && l.rise >= 1.2 - 1e-9); assert.equal(l.upper - l.lower, l.rise); }
  for (let i = 1; i < p.locks.length; i++) assert.ok(p.locks[i].s - p.locks[i - 1].s >= 45 - 1e-9);
  assert.ok(Math.abs(p.rise - (24.8 - 1.6 - 3.5)) < 1.6, `climbs ${p.rise} m`);
  // the steep step makes a flight: four or more locks within 450 m
  const flight = p.locks.filter(l => l.s > 1150 && l.s < 1600);
  assert.ok(flight.length >= 4, `${flight.length} locks in the flight`);
  // the water stays in a shallow cut, never far above the land
  for (let i = 0; i < pts.length; i++) assert.ok(p.level[i] <= ground(pts[i][0]) + 0.5, `at ${pts[i][0]} m the water is ${(p.level[i] - ground(pts[i][0])).toFixed(1)} m above the land`);
  assert.equal(p.pounds.length, p.locks.length + 1);
});
