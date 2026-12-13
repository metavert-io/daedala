// succession: ecology after a fire (src/solvers/succession.js and the succession op). There is no closed-form answer; these
// are the behaviours that must hold, checked on a 250 x 250 m ground at 1 m cells (a stand-replacing core 70 m across the
// middle, a moderate ring fading to unburned corners; a lodgepole stand to the north-east, an aspen clone west of centre;
// about 1,950 trees before the fire) run for 100 years. Measured (seed 1):
// - fireweed in the severe core peaks in year 4 at 0.32 cover and is down to 0.04 by year 15, 0.01 by year 20;
// - morels fruit only at t 0.73 to 1.84 (the first two springs), every one on burned ground (2,285 clumps);
// - 611 aspen sucker cohorts, the farthest 14.98 m from an aspen the fire killed (root reach 15 m);
// - lodgepole seedlings in year 5: 7,150 stems/ha within 10 m of burned serotinous lodgepoles, 2 stems/ha 60 m from any;
// - unburned ground keeps its canopy (0.70 before, never below 0.63, 0.87 after 100 years); fireweed there never covers more
//   than 0.02;
// - conifer cover in the severe core (the species' covers added): 0.03 just after the fire, 0.23 at year 10, 0.67 at 30, 1.01
//   at 60 (canopy 0.86); snowbrush peaks at 0.38 in year 9 and is 0.001 by 60; aspen peaks at 0.11 (year 16) and is 0.013 by
//   100 as the conifers close over it;
// - fire-killed snags down by their half-fall time: ponderosa 0.50 (9.5 y), Douglas fir 0.56 (15.5 y), lodgepole 0.51 (10 y),
//   subalpine fir 0.56 (12 y, assumed); 1-4% by year 2; 57% fall downhill;
// - the same seed gives the same plants; at most 15,835 plants alive at once against a 60,000 budget (2,494 against 3,000);
// - a 100-year run over 250 x 250 m at 1 m cells takes 2.0-2.3 s in Node 22 (Apple silicon).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSuccession, kernelOf, season, lightResponse, resolveSpecies } from '../../src/solvers/succession.js';
import { hash01 } from '../../src/rand.js';
import { graph, cook } from '../../src/index.js';
import { rejectsWith, tempDir } from './helpers.js';

// the test ground
function land({ size = 250, dx = 1, seed = 1, maxPlants = 60000, years = 0 } = {}) {
  const nx = Math.round(size / dx), nz = nx, x0 = -size / 2, z0 = -size / 2, s = size / 250;
  const severity = new Float32Array(nx * nz), height = new Float32Array(nx * nz), wetness = new Float32Array(nx * nz);
  const sevAt = (x, z) => { const r = Math.hypot(x, z) / s; return r < 70 ? 1 : r < 95 ? 1 - 0.7 * (r - 70) / 25 : r < 105 ? 0.3 * (105 - r) / 10 : 0; };
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
    const x = x0 + (i + 0.5) * dx, z = z0 + (k + 0.5) * dx;
    severity[k * nx + i] = sevAt(x, z); height[k * nx + i] = 0.05 * x + 3 * Math.sin(z / 30); wetness[k * nx + i] = 0.35 + 0.3 * Math.exp(-((z + 60 * s) ** 2) / 400);
  }
  const before = [];
  let k = 0;
  for (let z = z0 + 2; z < z0 + size - 2; z += 4.5) for (let x = x0 + 2; x < x0 + size - 2; x += 4.5) {
    const jx = x + (hash01(7, k, 1) - 0.5) * 3, jz = z + (hash01(7, k, 2) - 0.5) * 3; k++;
    if (hash01(7, k, 3) < 0.35) continue;
    let sp;
    if (jx > 10 * s && jz < -10 * s) sp = 'lodgepole';
    else if (Math.hypot(jx + 40 * s, jz - 20 * s) < 18 * s) sp = 'aspen';
    else if (jz > 50 * s) sp = hash01(7, k, 4) < 0.6 ? 'ponderosa' : 'douglas';
    else sp = hash01(7, k, 4) < 0.6 ? 'douglas' : 'subalpine';
    const H = { lodgepole: 20, aspen: 14, ponderosa: 28, douglas: 30, subalpine: 18 }[sp];
    before.push({ x: jx, z: jz, species: sp, height: H * (0.6 + 0.5 * hash01(7, k, 5)), alive: hash01(7, k, 6) > 0.03 });
  }
  const sim = createSuccession({ nx, nz, dx, origin: [x0, z0], severity, height, wetness, before, seed, maxPlants });
  if (years) sim.run(years);
  return { sim, before, sevAt };
}
let shared = null, ms = 0;
const big = () => { if (!shared) { const t = performance.now(); shared = land({ years: 100 }); ms = performance.now() - t; } return shared; };
const CONIFERS = ['douglas', 'ponderosa', 'subalpine', 'lodgepole'];

test('a 100-year run over 250 x 250 m at 1 m cells takes seconds, within its plant budget', () => {
  const { sim } = big();
  assert.equal(sim.year, 100);
  assert.ok(ms < 20000, `took ${ms.toFixed(0)} ms`);
  assert.ok(sim.stats.maxLive <= 60000 && sim.stats.maxLive > 5000, `${sim.stats.maxLive} alive at most`);
  for (const t of [0, 0.8, 3, 10, 40, 100]) assert.ok(sim.at(t).length <= 60000);
});

test('after a stand-replacing fire fireweed peaks within years 1-5 and falls below half its peak by years 15-20', () => {
  const H = big().sim.coverHistory.severe.fireweed;
  let peak = 1; for (let y = 1; y < H.length; y++) if (H[y] > H[peak]) peak = y;
  assert.ok(peak >= 1 && peak <= 5, `peak in year ${peak}`);
  assert.ok(H[peak] > 0.15, `peak cover ${H[peak].toFixed(3)}`);
  assert.equal(H[0], 0, 'nothing on the ash the day after');
  assert.ok(H[15] < 0.5 * H[peak] && H[20] < 0.5 * H[peak], `year 15 ${H[15].toFixed(3)}, year 20 ${H[20].toFixed(3)} against a peak of ${H[peak].toFixed(3)}`);
});

test('morels fruit only in the first two springs, and only on burned ground', () => {
  const { sim, sevAt } = big();
  const morels = sim.plants.filter(p => p.species === 'morel');
  assert.ok(morels.length > 100, `${morels.length} clumps of morels`);
  for (const m of morels) {
    assert.ok(m.born > 0 && m.died < 2, `fruiting ${m.born.toFixed(2)} to ${m.died.toFixed(2)}`);
    assert.ok(m.died - m.born < 0.1, 'a morel lasts weeks');
    assert.ok(sevAt(m.x, m.z) >= 0.1, `a morel at (${m.x.toFixed(1)}, ${m.z.toFixed(1)}) on ground of severity ${sevAt(m.x, m.z).toFixed(2)}`);
  }
  const first = sim.at(0.78).filter(p => p.species === 'morel').length, second = sim.at(1.78).filter(p => p.species === 'morel').length;
  assert.ok(first > second && second > 0, `first spring ${first} clumps, second ${second}`);
  for (const t of [0.3, 2.78, 3.78, 10.78]) assert.equal(sim.at(t).filter(p => p.species === 'morel').length, 0, `no morels at ${t}`);
});

test('aspen suckers come up only within root reach of aspens that burned', () => {
  const { sim, before, sevAt } = big();
  const burned = before.filter(t => t.species === 'aspen' && t.alive !== false && sevAt(t.x, t.z) > 0.5);
  const suckers = sim.plants.filter(p => p.species === 'aspen' && p.origin === 'sucker');
  assert.ok(burned.length > 10 && suckers.length > 50, `${suckers.length} sucker cohorts from ${burned.length} burned aspens`);
  const reach = sim.species.find(s => s.name === 'aspen').sucker.reach;
  for (const p of suckers) assert.ok(Math.min(...burned.map(t => Math.hypot(t.x - p.x, t.z - p.z))) <= reach + 1e-6, `a sucker at (${p.x.toFixed(1)}, ${p.z.toFixed(1)}) out of reach`);
  assert.ok(!sim.plants.some(p => p.species === 'aspen' && p.origin === 'seed'), 'no aspen from seed');
});

test('lodgepole seedlings are far denser near burned serotinous lodgepoles than elsewhere', () => {
  const { sim, before, sevAt } = big();
  const burned = before.filter(t => t.species === 'lodgepole' && t.alive !== false && sevAt(t.x, t.z) >= 0.9), all = before.filter(t => t.species === 'lodgepole');
  const d = (x, z, L) => { let m = Infinity; for (const t of L) m = Math.min(m, Math.hypot(t.x - x, t.z - z)); return m; };
  const near = [0, 0], far = [0, 0];
  for (const p of sim.at(5)) if (p.species === 'lodgepole' && p.origin === 'seed') { if (d(p.x, p.z, burned) < 10) near[0] += p.stems; else if (d(p.x, p.z, all) > 60 && sevAt(p.x, p.z) >= 0.9) far[0] += p.stems; }
  for (let x = -124; x < 125; x += 2) for (let z = -124; z < 125; z += 2) { if (d(x, z, burned) < 10) near[1] += 4; else if (d(x, z, all) > 60 && sevAt(x, z) >= 0.9) far[1] += 4; }
  const dn = near[0] / near[1] * 1e4, df = far[0] / far[1] * 1e4;
  assert.ok(near[1] > 2000 && far[1] > 2000, 'both areas sampled');
  assert.ok(dn > 2000, `near: ${dn.toFixed(0)} stems/ha`);
  assert.ok(dn > 20 * Math.max(df, 1), `near ${dn.toFixed(0)} against far ${df.toFixed(0)} stems/ha`);
});

test('unburned ground stays forested and fireweed stays rare there', () => {
  const H = big().sim.coverHistory;
  assert.ok(H.unburned.canopy[0] > 0.6 && H.unburned.canopy[100] > 0.6, `canopy ${H.unburned.canopy[0].toFixed(2)} -> ${H.unburned.canopy[100].toFixed(2)}`);
  for (let y = 0; y <= 100; y++) assert.ok(H.unburned.canopy[y] > 0.5, `canopy ${H.unburned.canopy[y].toFixed(2)} in year ${y}`);
  const fw = Math.max(...H.unburned.fireweed), peak = Math.max(...H.severe.fireweed);
  assert.ok(fw < 0.03 && peak > 10 * fw, `fireweed at most ${fw.toFixed(3)} unburned, ${peak.toFixed(3)} burned`);
});

test('conifer cover rises over decades while shade-intolerant species decline under the closing canopy', () => {
  const H = big().sim.coverHistory.severe, con = y => CONIFERS.reduce((a, n) => a + H[n][y], 0);
  assert.ok(con(0) < 0.05 && con(10) < con(30) && con(30) < con(60), `conifers ${[0, 10, 30, 60].map(y => con(y).toFixed(2)).join(' -> ')}`);
  assert.ok(con(60) > 0.6 && H.canopy[60] > 0.6, `conifers ${con(60).toFixed(2)}, canopy ${H.canopy[60].toFixed(2)} at 60`);
  const peakOf = a => Math.max(...a);
  assert.ok(peakOf(H.snowbrush) > 0.2 && H.snowbrush[60] < 0.1 * peakOf(H.snowbrush), `snowbrush peak ${peakOf(H.snowbrush).toFixed(2)}, ${H.snowbrush[60].toFixed(3)} at 60`);
  assert.ok(H.aspen[100] < 0.5 * peakOf(H.aspen), `aspen peak ${peakOf(H.aspen).toFixed(2)}, ${H.aspen[100].toFixed(3)} at 100`);
  assert.ok(H.lupine[30] < 0.2 * peakOf(H.lupine), 'lupine gone');
});

test('about half the fire-killed snags are down by the cited half-fall time, very few in the first two years', () => {
  const sim = big().sim;
  for (const name of ['ponderosa', 'douglas', 'lodgepole', 'subalpine']) {
    const half = sim.species.find(s => s.name === name).snag.halfFall, sn = sim.snags.filter(s => s.cause === 'fire' && s.species === name);
    assert.ok(sn.length >= 30, `${sn.length} ${name} snags`);
    const down = sn.filter(s => s.fall <= half).length / sn.length, early = sn.filter(s => s.fall <= 2).length / sn.length;
    assert.ok(down > 0.35 && down < 0.65, `${name}: ${down.toFixed(2)} down by ${half} years`);
    assert.ok(early < 0.1, `${name}: ${early.toFixed(2)} down by year 2`);
  }
  for (const s of sim.snags) assert.ok(Number.isFinite(s.direction) && s.fall > Math.max(s.died, 0), 'every snag has a fall year after its death and a direction');
  // the falls lean downhill: the ground rises toward +x, so more fall toward -x
  const fire = sim.snags.filter(s => s.cause === 'fire'), west = fire.filter(s => Math.cos(s.direction) < 0).length / fire.length;
  assert.ok(west > 0.55, `${west.toFixed(2)} fall downhill`);
});

test('plants are kept as whole-year sizes a page can read at any time without re-running', () => {
  const sim = big().sim, byId = new Map(sim.plants.map(p => [p.id, p]));
  for (const t of [0.9, 4.3, 27.75, 63.2]) {
    const now = sim.at(t);
    for (let k = 0; k < now.length; k += 97) {
      const a = now[k], b = sim.sizeAt(byId.get(a.id), t);
      assert.ok(b, `plant ${a.id} is alive at ${t}`);
      assert.ok(Math.abs(a.height - b.height) < 1e-4 && a.stems === b.stems && Math.abs(a.crown - b.crown) < 1e-4, `plant ${a.id} (${a.species}) at ${t}: ${a.height} / ${b.height}, ${a.stems} / ${b.stems}`);
    }
  }
  // a tree grows through the season and holds still in winter
  const tree = sim.plants.find(p => p.species === 'douglas' && p.born > 0 && p.died > 40);
  const h = t => sim.sizeAt(tree, t).height;
  assert.ok(h(20.3) === h(20.6) && h(20.9) > h(20.6) && h(21) > h(20), 'growth in the growing season only');
  // fireweed is up and green in summer, flowering in late summer, down and brown in winter
  const fw = sim.at(4.0).filter(p => p.species === 'fireweed'), fwW = sim.at(4.45).filter(p => p.species === 'fireweed');
  assert.ok(fw.reduce((a, p) => a + p.bloom, 0) / fw.length > 0.3 && fwW.every(p => p.bloom === 0 && p.vigor === 0), 'fireweed blooms in summer, is dormant in winter');
  assert.ok(fwW.reduce((a, p) => a + p.height, 0) < 0.3 * fw.reduce((a, p) => a + p.height, 0), 'its stalks lie down under the snow');
});

test('events come in order of time; cover can be asked of any ground', () => {
  const sim = big().sim, ev = sim.events;
  for (let k = 1; k < ev.length; k++) assert.ok(ev[k].year >= ev[k - 1].year, 'sorted by year');
  for (const kind of ['sprout', 'die', 'seed', 'bloom', 'fall']) assert.ok(ev.some(e => e.kind === kind), `${kind} events`);
  assert.ok(ev.some(e => e.kind === 'seed' && e.serotinous && e.species === 'lodgepole' && e.year < 0.1), 'the fire opens the serotinous cones');
  assert.equal(ev.filter(e => e.kind === 'fall').length, sim.snags.filter(s => s.fall <= 100).length, 'a fall for every snag down');
  const bloom = ev.find(e => e.kind === 'bloom' && e.species === 'fireweed');
  assert.ok(sim.season(bloom.year + 0.02).phase === 'flowering' && bloom.until > bloom.year, 'fireweed blooms in summer');
  const c = sim.cover(30, (x, z) => x < -20), all = sim.cover(30);
  for (const v of [...Object.values(c), ...Object.values(all)]) assert.ok(v >= 0 && v <= 1);
  assert.ok(c.douglas > 0.1 && all.douglas > 0.1);
});

test('the same seed gives the same plants; another seed others; the budget holds when small', () => {
  const a = land({ size: 120, seed: 3, years: 30 }).sim, b = land({ size: 120, seed: 3, years: 30 }).sim, c = land({ size: 120, seed: 4, years: 30 }).sim;
  assert.deepEqual(a.atArrays(30), b.atArrays(30));
  assert.deepEqual(a.snags, b.snags);
  assert.notDeepEqual(a.atArrays(30).x, c.atArrays(30).x);
  const small = land({ maxPlants: 3000, years: 40 }).sim;
  assert.ok(small.stats.maxLive <= 3000, `${small.stats.maxLive} alive at most`);
  for (let t = 0; t <= 40; t += 0.37) assert.ok(small.at(t).length <= 3000, `${small.at(t).length} at ${t}`);
  assert.ok(Math.max(...small.coverHistory.severe.fireweed) > 0.15, 'still the same story');
  assert.throws(() => land({ maxPlants: 1000 }), /budget/);
});

test('kernels have their mean distance; light response; seasons; species overrides', () => {
  for (const d of [{ kernel: 'exp', mean: 15 }, { kernel: '2dt', mean: 35, shape: 1.5 }, { kernel: '2dt', mean: 20, shape: 3 }]) {
    const k = kernelOf(d);
    let m = 0, mass = 0;
    for (let r = 0.005; r < 40000; r += r < 200 ? 0.01 : 1) { const w = 2 * Math.PI * r * k.pdf(r) * (r < 200 ? 0.01 : 1); m += r * w; mass += w; }
    assert.ok(Math.abs(mass - 1) < 0.01 && Math.abs(m / mass - d.mean) / d.mean < 0.03, `${d.kernel}: mass ${mass.toFixed(3)}, mean ${(m / mass).toFixed(2)} for ${d.mean}`);
    assert.ok(Math.abs(k.cdf(k.radius(0.9)) - 0.9) < 0.01);
  }
  assert.ok(Math.abs(lightResponse(1, 0.9) - 1) < 1e-9 && Math.abs(lightResponse(1, 0.1) - 1) < 1e-9, 'full light: full growth');
  assert.ok(lightResponse(0.15, 0.85) > 2 * lightResponse(0.15, 0.1), 'in shade the tolerant grow');
  assert.equal(season(0.75).phase, 'greenup'); assert.equal(season(0.95).phase, 'flowering'); assert.equal(season(0.4).phase, 'dormant'); assert.equal(season(1.05).phase, 'seed');
  const sp = resolveSpecies({ lodgepole: { serotiny: 0.9 }, larch: { like: 'ponderosa', maxHeight: 45, deciduous: true } });
  assert.equal(sp.find(s => s.name === 'lodgepole').serotiny, 0.9);
  assert.equal(sp.at(-1).name, 'larch'); assert.equal(sp.at(-1).fecundity, sp.find(s => s.name === 'ponderosa').fecundity);
  assert.throws(() => resolveSpecies({ fireweed: { colour: 1 } }), /unknown parameter 'colour'/);
  assert.throws(() => resolveSpecies({ oak: { maxHeight: 20 } }), /like/);
});

const run = build => cook(graph('t', build), { cacheDir: tempDir() });
const ground = g => g.heightfield('burn', { size: [60, 60], dx: 1, layers: { height: '0.02 * x', severity: 'clamp((10 - x) / 10, 0, 1)' } });
const trees = (g, species) => g.generate('stand', { params: { species }, code: ({ params }) => {
  const P = [], sp = [], h = [];
  for (let z = -27; z < 28; z += 6) for (let x = -27; x < 28; x += 6) { P.push(x, 0, z); sp.push(params.species); h.push(20); }
  return { P, attribs: { species: { type: 'i32', data: sp }, height: h } };
} });

test('the op: plants on the ground at a year with their attributes, the snags, and the story in detail', async () => {
  const { values } = await run(g => {
    const b = ground(g), st = trees(g, 3);
    g.succession('plants', [b, st], { years: 12, at: 6 });
    g.succession('snags', [b, st], { years: 12, at: 6, output: 'snags' });
  });
  const p = values.get('plants'), s = values.get('snags'), d = p.detail.succession;
  for (const a of ['species', 'height', 'crown', 'stems', 'spread', 'age', 'born', 'died', 'vigor', 'bloom', 'id', 'origin']) assert.ok(p.points.has(a), `plants have ${a}`);
  for (let i = 0; i < p.pointCount; i += 13) assert.ok(Math.abs(p.P[i * 3 + 1] - 0.02 * p.P[i * 3]) < 0.05, 'on the ground');
  assert.equal(d.plants, p.pointCount);
  assert.ok(d.counts.lodgepole > 0 && d.stemsBy.fireweed > 0 && d.history.severe.fireweed.length === 13, 'regrowth');
  assert.ok(d.morels.clumps > 0 && d.morels.onUnburned === 0 && d.morels.last < 2);
  assert.equal(s.pointCount, d.snagsStanding + d.snagsFallen, 'the snags dead by then, standing or down');
  assert.ok(d.snags >= s.pointCount);
  const standing = s.points.data('standing'), fall = s.points.data('fall');
  for (let i = 0; i < s.pointCount; i++) assert.equal(standing[i], fall[i] > 6 ? 1 : 0);
  assert.equal(d.snagsStanding, standing.reduce((a, v) => a + v, 0));
});

test('the op refuses what it cannot use, and says why', async () => {
  await rejectsWith('missing_layer', () => run(g => g.succession('x', [g.heightfield('h', { size: [10, 10], dx: 1, layers: { height: 0 } })], {})));
  await rejectsWith('setting_range', () => run(g => g.succession('x', [ground(g)], { years: 5, at: 9 })));
  await rejectsWith('setting_range', () => run(g => g.succession('x', [ground(g), trees(g, 12)], { years: 5 })));
  await rejectsWith('bad_input', () => run(g => g.succession('x', [ground(g), trees(g, 7)], { years: 5 })));   // lupine is not a tree
  await rejectsWith('setting_value', () => run(g => g.succession('x', [ground(g)], { species: { fireweed: { colour: 1 } } })));
  await rejectsWith('too_big', () => run(g => g.succession('x', [g.heightfield('calm', { size: [60, 60], dx: 1, layers: { severity: 0 } }), trees(g, 0)], { years: 5, maxPlants: 100 })));
});
