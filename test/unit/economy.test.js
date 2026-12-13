// Economy: resources from a land's grids, production chains that balance every decade, sites that follow access, closures
// (an era passing, a worked-out resource) and reuse, footfall on a network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runEconomy, flowBalance, resourceFields, fieldPeaks, networkCost, footfall } from '../../src/city/economy.js';
import { Network } from '../../src/city/network.js';

// a toy region: candidates on a 20 x 20 lattice 100 m apart; timber in the west, clay in the south, a river along x = 1000
// (water access), a railway along z = 1500 from 1860 (rail access), the market at the centre
function toyCandidates() {
  const out = [];
  for (let i = 0; i < 20; i++) for (let k = 0; k < 20; k++) {
    const x = i * 100, z = k * 100;
    out.push({ id: `c${i}_${k}`, x, z, tags: ['land'], resource: { timber: Math.max(0, 1 - x / 900), clay: Math.max(0, (z - 1200) / 700) },
      access: { water: Math.exp(-Math.abs(x - 1000) / 150), rail: Math.exp(-Math.abs(z - 1500) / 200), road: 1 - Math.hypot(x - 1000, z - 1000) / 1500, labour: Math.exp(-Math.hypot(x - 1000, z - 1000) / 600) } });
  }
  return out;
}
const KINDS = {
  logging: { make: 'logs', cap: 10, from: 1100, jobs: 6, resource: 'timber', reserve: 40000, weights: { timber: 3, road: 1 }, spacing: 250 },
  sawpit: { make: 'planks', cap: 4, use: { logs: 1.6 }, from: 1100, to: 1700, jobs: 4, weights: { labour: 2, road: 1 } },
  sawmill: { make: 'planks', cap: 20, use: { logs: 1.4 }, from: 1700, jobs: 15, weights: { water: 3, timber: 1, road: 1 } },
  claypit: { make: 'clay', cap: 30, from: 1600, jobs: 5, resource: 'clay', reserve: 300000, weights: { clay: 3, road: 1 } },
  brickworks: { make: 'bricks', cap: 25, use: { clay: 1.2, coal: 0.15 }, from: 1650, jobs: 30, weights: { clay: 2, rail: 1, labour: 1 } },
  factory: { make: 'goods', cap: 50, use: { planks: 0.3, coal: 0.5 }, from: 1860, jobs: 300, weights: { rail: 4, labour: 2 } },
};
const DEMAND = (g, y) => g === 'planks' ? 6 + Math.max(0, y - 1500) * 0.05 : g === 'bricks' ? (y >= 1650 ? 20 + (y - 1650) * 0.08 : 0) : g === 'goods' ? (y >= 1860 ? 40 + (y - 1860) * 0.4 : 0) : 0;
const spec = () => ({ kinds: KINDS, candidates: toyCandidates(), demand: DEMAND, imports: { coal: 1650 }, start: 1100, end: 2000, step: 10, market: [1000, 1000], importAt: { default: [1900, 1500] },
  reuse: (s, y) => (s.kind === 'sawmill' || s.kind === 'factory' ? { year: y + 15, as: 'lofts' } : s.kind === 'claypit' ? { year: y + 5, as: 'lake' } : null) });

test('chains balance every decade: what each site makes flows out, what it uses flows in, the market gets its demand', () => {
  const r = runEconomy(spec());
  assert.ok(r.sites.length > 5, `${r.sites.length} sites`);
  for (const y of r.decades) {
    const b = flowBalance(r, y);
    assert.ok(b.worst < 1e-6, `${y}: ${b.worst} t/day off at ${b.where}`);
    for (const [g, L] of Object.entries(r.ledger[y])) assert.ok(L.unmet < 1e-6 || g === 'logs' && false, `${y} ${g}: ${L.unmet} unmet`);
  }
  // planks: sawpits before 1700, sawmills after; coal imported for the brickworks and factories
  const kindAt = (y, k) => r.sites.filter(s => s.kind === k && s.from <= y && (s.to ?? 1e9) > y).length;
  assert.ok(kindAt(1500, 'sawpit') > 0 && kindAt(1500, 'sawmill') === 0);
  assert.ok(kindAt(1800, 'sawpit') === 0 && kindAt(1800, 'sawmill') > 0);
  assert.ok(r.ledger[1900].coal.imported > 0 && r.ledger[1900].coal.made === 0);
});

test('sites follow access: sawmills on the river, factories on the railway, logging in the woods, better than the field', () => {
  const r = runEconomy(spec()), C = toyCandidates();
  const mean = (list, f) => list.reduce((t, c) => t + f(c), 0) / list.length;
  const saw = r.sites.filter(s => s.kind === 'sawmill'), fac = r.sites.filter(s => s.kind === 'factory'), log = r.sites.filter(s => s.kind === 'logging');
  assert.ok(saw.length && fac.length && log.length);
  assert.ok(mean(saw, s => Math.abs(s.x - 1000)) < 150, 'sawmills within 150 m of the river on average');
  assert.ok(mean(fac, s => Math.abs(s.z - 1500)) < 150, 'factories within 150 m of the railway on average');
  assert.ok(mean(log, s => s.x) < mean(C, c => c.x) * 0.5, 'logging in the western woods');
  // move the railway: the factories move with it
  const moved = spec(); for (const c of moved.candidates) c.access.rail = Math.exp(-Math.abs(c.z - 400) / 200);
  const r2 = runEconomy(moved), fac2 = r2.sites.filter(s => s.kind === 'factory');
  assert.ok(mean(fac2, s => Math.abs(s.z - 400)) < 150, 'moved railway, moved factories');
});

test('closures: sites close when their era passes or their resource is worked out, others open, and closed sites are reused', () => {
  const r = runEconomy(spec());
  const pits = r.sites.filter(s => s.kind === 'sawpit');
  assert.ok(pits.every(s => s.to !== null && s.to <= 1700 && s.why === 'era'));
  const worked = r.sites.filter(s => s.why === 'exhausted');
  assert.ok(worked.length > 0, 'some logging or clay pit worked out');
  for (const s of worked) assert.ok(r.sites.some(t => t.kind === s.kind && t.from >= s.to), `${s.kind} replaced`);
  const reused = r.events.filter(e => e.kind === 'reuse');
  assert.ok(reused.length > 0 && reused.every(e => r.sites.find(s => s.id === e.site).reuse.as === e.as));
  // deterministic
  const again = runEconomy(spec());
  assert.deepEqual(again.sites.map(s => [s.kind, s.x, s.z, s.from, s.to]), r.sites.map(s => [s.kind, s.x, s.z, s.from, s.to]));
});

test('shortfalls: an input nobody can make falls on the market first, then on its users (recorded), and the books still balance', () => {
  const r = runEconomy({ kinds: { mill: { make: 'flour', cap: 10, use: { grain: 1.3 }, from: 0, weights: {} } }, candidates: [{ id: 'a', x: 0, z: 0, access: {} }], demand: g => (g === 'flour' ? 5 : g === 'grain' ? 2 : 0), start: 0, end: 10, step: 10 });
  for (const y of r.decades) { assert.ok(flowBalance(r, y).worst < 1e-9); assert.ok(Math.abs(r.short[y].s0.grain - 6.5) < 1e-9, 'the mill went short of all its grain'); }
  // a candidate only from a year: nothing opens there before it
  const r2 = runEconomy({ kinds: { mill: { make: 'flour', cap: 10, from: 0, weights: {} } }, candidates: [{ id: 'a', x: 0, z: 0, from: 30, access: {} }], demand: () => 5, start: 0, end: 50, step: 10 });
  assert.equal(r2.sites[0].from, 30);
});

test('the chains must not loop', () => {
  assert.throws(() => runEconomy({ kinds: { a: { make: 'x', cap: 1, use: { y: 1 } }, b: { make: 'y', cap: 1, use: { x: 1 } } }, candidates: [] }), /loop/);
});

test('resources: timber in forest, ore only in its bodies where exposed, clay on silt by rivers, fish at sea, power on steep streams', () => {
  const nx = 64, nz = 64, dx = 20, N = nx * nz, grid = { nx, nz, dx, origin: [0, 0] };
  const f = () => new Float32Array(N), u = () => new Uint8Array(N);
  const G = { grid, height: f(), slope: f(), vegetation: f(), biome: u(), hardness: f(), geology: u(), alluvium: f(), fertility: f(), discharge: f(), coastDist: f(), riverDist: f(), water: u(), shelter: f() };
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
    const j = k * nx + i;
    G.height[j] = 100 - i * 1.2; G.slope[j] = i < 20 ? 0.3 : 0.03;
    G.vegetation[j] = 0.8; G.biome[j] = i < 32 ? 6 : 3;
    G.geology[j] = i < 24 ? 4 : i < 28 ? 6 : 2; G.hardness[j] = i < 28 ? 0.8 : 0.2; G.alluvium[j] = i > 40 ? 4 : 0.2;
    G.riverDist[j] = Math.abs(k - 32) * dx; G.discharge[j] = Math.abs(k - 32) < 1 ? 5 : 0; G.water[j] = i > 58 ? 1 : (k === 32 ? 3 : 0);
    G.coastDist[j] = (58 - i) * dx; G.shelter[j] = 0.8;
  }
  const R = resourceFields(G, { seed: 3, oreBodies: 4 });
  const at = (name, i, k) => R[name][k * nx + i];
  assert.ok(at('timber', 10, 10) > 0.5 && at('timber', 50, 10) < 0.3, 'timber in the conifer forest');
  assert.ok(at('stone', 10, 10) > 0.3 && at('stone', 50, 10) === 0, 'stone on the granite slope, none on the silt');
  assert.ok(at('clay', 50, 30) > 0.5, 'clay on the silt by the river');
  assert.ok(at('fish', 62, 10) > 0.3 && at('fish', 10, 10) === 0, 'fish at sea');
  assert.ok(at('power', 10, 32) > 0 && at('power', 10, 10) === 0, 'power only on the stream');
  // ore only inside the bodies (and only on the hard rocks)
  let outside = 0; for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) { const x = (i + 0.5) * dx, z = (k + 0.5) * dx; if (R.ore[k * nx + i] > 0 && !R.bodies.some(b => Math.hypot(x - b.x, z - b.z) < b.len + 1)) outside++; }
  assert.equal(outside, 0);
  const peaks = fieldPeaks(grid, R.timber, { threshold: 0.4, spacing: 200 });
  assert.ok(peaks.length > 0 && peaks.every((p, i) => peaks.every((q, j) => i === j || Math.hypot(p.x - q.x, p.z - q.z) >= 200)));
});

test('network cost and footfall: costs follow the streets, footfall is highest on the through street and near attractors', () => {
  const net = new Network();
  // a ladder: a main street along x, side streets every 100 m
  net.addPolyline([[0, 0], [1000, 0]], { kind: 2 });
  for (let x = 0; x <= 1000; x += 100) net.addPolyline([[x, 0], [x, 200]], { kind: 1 });
  net.addPolyline([[0, 200], [1000, 200]], { kind: 1 });
  const cost = networkCost(net);
  assert.ok(Math.abs(cost({ x: 0, z: 0 }, { x: 1000, z: 0 }) - 1000) < 1e-6);
  assert.ok(Math.abs(cost({ x: 50, z: 200 }, { x: 450, z: 200 }) - 400) < 1e-6);
  const ff = footfall(net, { samples: 0, attractors: [{ x: 500, z: 0, weight: 1, reach: 150 }] });
  let best = -1, bv = -1; for (const e of net.edges()) if (ff[e] > bv) { bv = ff[e]; best = e; }
  assert.equal(net.attr[best].kind, 2, 'the busiest edge is on the main street');
  const mid = net.nearestEdge(500, 0, 60).edge, end = net.nearestEdge(950, 0, 60).edge;
  assert.ok(ff[mid] > ff[end], 'busier near the attractor');
});

test('op: economy cooks sites from candidate points, balanced, following access', async () => {
  const { graph, cook } = await import('../../src/index.js');
  const { tempDir } = await import('./helpers.js');
  const { values } = await cook(graph('t', g => {
    const places = g.generate('places', { code: () => { const P = [], power = [], tag = []; for (let i = 0; i < 40; i++) { P.push(i * 50, 0, 0); power.push(Math.exp(-Math.abs(i - 30) / 3)); tag.push(i % 2 ? 'river' : 'town'); } return { P, attribs: { power: { type: 'f32', data: power }, tag: { type: 'str', data: tag } } }; } });
    g.economy('works', places, { kinds: { mill: { make: 'flour', cap: 4, use: { grain: 1.3 }, from: 1100, place: 'river', weights: { power: 3 } } }, demand: { flour: [[1100, 2], [1800, 20]] }, imports: { grain: 1100 }, start: 1100, end: 1800, step: 50 });
  }), { cacheDir: tempDir() });
  const w = values.get('works'), d = w.detail.economy;
  assert.ok(d.sites >= 5 && d.balance < 1e-9, JSON.stringify(d));
  const P = w.P, nW = w.pointCount; let mean = 0; for (let i = 0; i < nW; i++) mean += Math.abs(P[i * 3] / 50 - 30); mean /= nW;
  assert.ok(mean < 6, `mills near the fast water (mean ${mean} places off)`);
  assert.ok(w.points.data('kind').every(k => k === 'mill'));
});
