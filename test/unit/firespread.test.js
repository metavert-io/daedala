// firespread: Rothermel's surface fire against BehavePlus (the expected values of firelab/behave's testBehave.cpp, the
// engine of BehavePlus 6: fuel model GS4 at 6/7/8 % dead and 60/90 % live moisture, a 5 mi/h 20-ft wind, a midflame factor
// from 50 % cover of 30 ft trees with crown ratio 0.5, 30 % or 30 degree slopes), the crown fire and ember ignition the same
// way; the ellipse; and the grid: a still fire grows a circle, wind stretches it to Anderson's ratio at any heading, it runs
// up a slope faster than down, breaks hold, crowns start above Van Wagner's threshold only, embers are the same for a seed,
// a change of wind turns the head, retardant holds where it lands thick enough for the fuel, and a 250 x 250 fire runs in
// real time.
// Measured 2026-12-12 against BehavePlus: every value below to 7 significant figures or better (rates 8.876216 ch/h,
// 19.677584 ch/h, crown 10.259921 ch/h; intensity 598.339039 and 1775.061222 Btu/ft/s; ignition 0.548317, 0.507176).
// Grid: a still fire's extents along x, z and the diagonals 159.0 to 160.8 m for a 161 m circle (area 0.997 of pi r^2);
// length per width 1.073 to 2.44 for Anderson's 1.073 to 2.463 with the wind 17 or 40 degrees off the grid (reach 8);
// up a 0.3 slope 0.1091 m/s (Rothermel 0.1100), down it 0.0310 (0.0320). 250 x 250 cells of grass, a 6 m/s wind, 4 m cells,
// advanced 5 s of fire a call (M5 Pro, Node 22): 0.03 ms a call on average, 0.2 ms at the 99th percentile, 1 ms at most; the
// whole burn 0.12 s; creating it 31 ms; a change of wind (setWind) 20 ms.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graph, cook } from '../../src/index.js';
import {
  rothermel, FUEL_MODELS, fuelModel, windAdjustment, lengthToBreadth, eccentricity, rateAt, crownFire, crownInitiation,
  ignitionProbability, createSpread, flameLength, retardantCoverage,
} from '../../src/solvers/firespread.js';
import { rejectsWith, tempDir } from './helpers.js';

const FT = 0.3048, MPH = 0.44704, CHH = 20.1168 / 3600, BTUFTS = 1.05505585 / FT, KWM2 = 1.05505585 / (FT * FT) / 60;
const near = (got, want, rel, what) => assert.ok(Math.abs(got / want - 1) <= rel, `${what}: ${got} vs ${want}`);
const LOW = { d1: 0.06, d10: 0.07, d100: 0.08, herb: 0.6, woody: 0.9 };   // BehavePlus' GS4 "low moisture" scenario
const WAF = windAdjustment({ depth: FUEL_MODELS.GS4.depth, cover: 0.5, height: 30 * FT, base: 15 * FT });   // crown ratio 0.5

test('rothermel: BehavePlus for GS4 (dynamic), up a 30 % slope and across one', () => {
  near(WAF, 0.555 / (Math.sqrt(0.5 * 0.5 / 3 * 30) * Math.log((20 + 0.36 * 30) / (0.13 * 30))), 1e-12, 'sheltered wind adjustment');
  const up = rothermel('GS4', { moisture: LOW, wind: 5 * MPH * WAF, slope: 0.3 });
  near(up.ros / CHH, 8.876216, 1e-6, 'head rate, ch/h');
  near(up.backing / CHH, 2.91614659, 1e-6, 'backing rate');
  near(up.flanking / CHH, 5.08766627, 1e-6, 'flanking rate');
  near(up.intensity / BTUFTS, 598.339039, 1e-6, 'fireline intensity, Btu/ft/s');
  near(up.mxLive * 100, 137.968551, 1e-6, "live moisture of extinction (Albini's), %");
  near(up.moistureLive * 100, 85.874007, 1e-6, 'characteristic live moisture (after curing), %');
  near(up.moistureDead * 100, 6.005463, 1e-6, 'characteristic dead moisture, %');
  near(up.sigma * FT, 1631.128734, 1e-6, 'characteristic SAV, 1/ft');
  const flat = rothermel('GS4', { moisture: LOW, wind: 5 * MPH * WAF });
  near(flat.reactionIntensity / KWM2 * flat.propagatingFlux * (1 + flat.phiW + flat.phiS), 1164.267376, 1e-6, 'heat source, Btu/ft^2/min');
  // wind from 45 degrees (blowing toward 225) on a 30 degree slope facing 95: the wind blows 50 degrees off upslope
  const across = rothermel('GS4', { moisture: LOW, wind: 5 * MPH * WAF, slope: Math.tan(Math.PI / 6), windAngle: -50 * Math.PI / 180 });
  near(across.ros / CHH, 19.677584, 1e-6, 'head rate, wind and slope as vectors');
  near(across.lb, 1.375624, 1e-6, 'length-to-breadth from the effective wind');
  near(rothermel('GS4', { moisture: LOW, wind: 15 * MPH * WAF, slope: Math.tan(Math.PI / 6), windAngle: -50 * Math.PI / 180 }).lb, 1.519936, 1e-6, 'length-to-breadth, 15 mi/h');
  near(rothermel('GS4', { moisture: LOW, wind: 5 * MPH }).lb, 1.590064, 1e-6, 'length-to-breadth, 5 mi/h midflame');
  // Byram's flame length is BehavePlus' 0.45 I^0.46 (ft, Btu/ft/s)
  near(up.flame / FT, 0.45 * 598.339039 ** 0.46, 1e-6, 'flame length');
});

test('fuel models: the 13 and the 40 in SI, dynamic curing, non-burnable ones', () => {
  const codes = Object.keys(FUEL_MODELS);
  for (const k of [...Array.from({ length: 13 }, (_, i) => `FM${i + 1}`), 'GR1', 'GR9', 'GS4', 'SH9', 'TU5', 'TL8', 'TL9', 'SB4', 'NB1', 'NB9']) assert.ok(codes.includes(k), k);
  assert.equal(codes.filter(c => !c.startsWith('FM') && !c.startsWith('NB')).length, 40);
  assert.ok(Math.abs(FUEL_MODELS.GR2.load.herb - 2000 / 43560 * 0.45359237 / (FT * FT)) < 1e-12, 'GR2: 1 ton/acre of herb in kg/m^2');
  assert.ok(Math.abs(FUEL_MODELS.TL8.sav.d1 - 1800 / FT) < 1e-9 && Math.abs(FUEL_MODELS.TL8.depth - 0.3 * FT) < 1e-12);
  assert.ok(FUEL_MODELS.GR2.dynamic && FUEL_MODELS.TU1.dynamic && !FUEL_MODELS.TL8.dynamic && !FUEL_MODELS.SH2.dynamic);
  for (const nb of ['NB1', 'NB2', 'NB3', 'NB8', 'NB9']) { assert.equal(FUEL_MODELS[nb].burnable, false); assert.equal(rothermel(nb, { wind: 5 }).ros, 0); }
  // curing: all the herb is dead below 30 %, none (nearly) at 120 %, linear between (BehavePlus' 1.333 - 1.11 M)
  assert.equal(rothermel('GR2', { moisture: { ...LOW, herb: 0.25 } }).cured, 1);
  assert.ok(Math.abs(rothermel('GR2', { moisture: { ...LOW, herb: 0.75 } }).cured - (1.333 - 1.11 * 0.75)) < 1e-12);
  assert.ok(rothermel('GR2', { moisture: { ...LOW, herb: 1.5 } }).cured === 0);
  // cured grass burns faster: the dead herb dries the bed
  assert.ok(rothermel('GR2', { moisture: { ...LOW, herb: 0.3 }, wind: 2 }).ros > 2 * rothermel('GR2', { moisture: { ...LOW, herb: 1.2 }, wind: 2 }).ros);
  // too wet to burn: dead moisture at the model's extinction stops it
  assert.equal(rothermel('TL8', { moisture: { ...LOW, d1: 0.36, d10: 0.36, d100: 0.36 } }).ros, 0);
  // custom models round-trip
  const custom = fuelModel({ code: 'MY1', depth: 0.3, mx: 0.25, load: { d1: 0.5 } });
  assert.ok(Math.abs(custom.sav.d10 - 109 / FT) < 1e-9 && custom.burnable);
  assert.throws(() => fuelModel('XX9'), /Unknown fuel model/);
});

test('crown fire: Rothermel (1991) rate and Van Wagner thresholds, as BehavePlus', () => {
  const canopy = { base: 6 * FT, density: 0.03 * 0.45359237 / FT ** 3, height: 30 * FT };   // 6 ft base, 0.03 lb/ft^3
  const run = (moisture, mph) => crownFire({ surface: rothermel('GS4', { moisture, wind: mph * MPH * WAF, slope: 0.3 }), canopy, foliar: 1.2, moisture, wind20: mph * MPH });
  const base = run(LOW, 5);
  near(base.ros / CHH, 10.259921, 1e-6, 'crown rate, ch/h');
  near(base.crownIntensity / BTUFTS, 1775.061222, 1e-6, 'crown fireline intensity, Btu/ft/s');
  near(0.2 * (base.crownIntensity / BTUFTS) ** (2 / 3), 29.320557, 1e-6, "crown flame length (Thomas'), ft");
  near(base.lb, 1.625, 1e-12, 'crown length-to-breadth at 5 mi/h');
  assert.equal(base.type, 'torch');
  assert.equal(run({ ...LOW, d1: 0.2 }, 5).type, 'surface');
  assert.equal(run(LOW, 10).type, 'crown');
  // Van Wagner's initiation: (0.010 CBH (460 + 25.9 FMC))^1.5 kW/m
  near(crownInitiation(2, 1.0), (0.010 * 2 * (460 + 2590)) ** 1.5, 1e-12, 'I0');
});

test("ember ignition: Schroeder's probability, as BehavePlus' Ignite", () => {
  const C = f => (f - 32) * 5 / 9;
  near(ignitionProbability(0.06, C(80), 0.5), 0.54831705, 1e-6, '6 %, 80 F, half shade');
  near(ignitionProbability(0.07, C(90), 0.25), 0.50717573, 1e-6, '7 %, 90 F, quarter shade');
  assert.ok(ignitionProbability(0.03, 30, 0) > 0.85 && ignitionProbability(0.25, 15, 1) < 0.02, 'dry fuel takes, wet does not');
});

test('the ellipse: ratio from the effective wind, backing and flanking from it', () => {
  assert.equal(lengthToBreadth(0), 1);
  near(lengthToBreadth(5 * MPH), 1.590064, 1e-6, 'Anderson at 5 mi/h');
  assert.equal(lengthToBreadth(100), 8, 'at most 8');
  const r = rothermel('FM1', { wind: 3 }), e = eccentricity(r.lb);
  near(r.backing, r.ros * (1 - e) / (1 + e), 1e-12, 'backing');
  near(r.flanking, (r.ros + r.backing) / (2 * r.lb), 1e-12, 'flanking');
  near(rateAt(r.ros, e, 0), r.ros, 1e-12, 'head'); near(rateAt(r.ros, e, Math.PI), r.backing, 1e-12, 'back');
  // the rates from the ignition point trace the ellipse: length (head + back), width length / LB
  let wmax = 0; for (let k = 0; k <= 3600; k++) { const th = k * Math.PI / 3600, q = rateAt(r.ros, e, th); wmax = Math.max(wmax, q * Math.sin(th)); }
  near(2 * wmax, (r.ros + r.backing) / r.lb, 1e-6, 'width');
});

// the burnt cells' extent along angle a (and across it), from the cell centres plus a cell
function extent(sim, a) {
  let pmin = Infinity, pmax = -Infinity, qmin = Infinity, qmax = -Infinity, n = 0;
  const c = Math.cos(a), s = Math.sin(a);
  for (let i = 0; i < sim.nx * sim.nz; i++) if (sim.state[i]) {
    n++; const [x, z] = sim.center(i), p = x * c + z * s, q = -x * s + z * c;
    pmin = Math.min(pmin, p); pmax = Math.max(pmax, p); qmin = Math.min(qmin, q); qmax = Math.max(qmax, q);
  }
  return { n, back: -pmin, head: pmax, L: pmax - pmin + sim.dx, W: qmax - qmin + sim.dx };
}

test('grid: with no wind or slope the fire grows a circle, not a diamond', () => {
  const sim = createSpread({ nx: 201, nz: 201, dx: 1, origin: [-100.5, -100.5], models: ['FM1'], moisture: LOW });
  sim.ignite(0, 0, 0);
  sim.advance(80 / rothermel('FM1', { moisture: LOW }).ros);
  const ext = [0, Math.PI / 8, Math.PI / 4, Math.atan2(1, 3), Math.PI / 2].map(a => extent(sim, a).L);
  for (const L of ext) near(L, 161, 0.015, 'diameter');
  near(extent(sim, 0).n, Math.PI * 80 * 80, 0.015, 'area');
});

test('grid: wind stretches it into Anderson\'s ellipse whatever its heading', () => {
  for (const [U, toward] of [[2.5, 0.3], [5, 0.3], [5, 0.7], [10, 0.3]]) {
    const r = rothermel('FM1', { moisture: LOW, wind: U * 0.4 }), T = 200 / (r.ros + r.backing), size = 300;
    const sim = createSpread({ nx: size, nz: size, dx: 1, origin: [-size / 2, -size / 2], models: ['FM1'], moisture: LOW, wind: { speed: U, toward }, windReduction: 0.4 });
    const back = -(100 - r.backing * T);   // the ellipse centred on the origin
    sim.ignite(back * Math.cos(toward), back * Math.sin(toward), 0);
    sim.advance(T);
    const e = extent(sim, toward);
    near(e.L / e.W, r.lb, 0.02, `length per width at ${U} m/s`);
    near(e.L, 200, 0.01, `length at ${U} m/s`);
  }
});

test('grid: it runs up a slope faster than down, as Rothermel says', () => {
  const nx = 301, tan = 0.3, H = new Float32Array(nx * nx);
  for (let k = 0; k < nx; k++) for (let i = 0; i < nx; i++) H[k * nx + i] = tan * (i - 150);
  const sim = createSpread({ nx, nz: nx, dx: 1, origin: [-150.5, -150.5], height: H, models: ['FM1'], moisture: LOW });
  sim.ignite(0, 0, 0);
  const r = rothermel('FM1', { moisture: LOW, slope: tan }), T = 100 / r.ros, ground = Math.sqrt(1 + tan * tan);
  sim.advance(T);
  const e = extent(sim, 0);
  assert.ok(e.head > 3 * e.back, 'upslope much farther');
  near(e.head * ground / T, r.ros, 0.03, 'up the slope');
  near(e.back * ground / T, r.backing, 0.05, 'down the slope');
});

test('grid: a break one cell wide stops a surface fire, straight or dug across it', () => {
  const nx = 200, nz = 100, fuel = new Uint8Array(nx * nz);
  for (let k = 0; k < nz; k++) fuel[k * nx + 100] = 1;
  const sim = createSpread({ nx, nz, dx: 1, origin: [-100, -50], fuel, models: ['FM1', 'NB9'], moisture: LOW, wind: { speed: 5, toward: 0.4 }, windReduction: 0.4 });
  sim.ignite(-50, 0, 0);
  sim.advance(1e6);
  let beyond = 0, near0 = 0;
  for (let c = 0; c < nx * nz; c++) { if (sim.state[c] && c % nx > 100) beyond++; if (sim.state[c] && c % nx === 99) near0++; }
  assert.equal(near0, nz, 'it burns up to the break');
  assert.equal(beyond, 0, 'and no further');
  // dug across the fire's path while it burns: a diagonal line
  const dug = createSpread({ nx, nz, dx: 1, origin: [-100, -50], models: ['FM1'], moisture: LOW, wind: { speed: 5, toward: 0 }, windReduction: 0.4 });
  dug.ignite(-80, 0, 0);
  dug.advance(60);
  assert.ok(dug.removeFuel([[-20, -60], [10, 60]], 0.5) >= 95);
  dug.advance(1e6);
  let past = 0;
  for (let c = 0; c < nx * nz; c++) { const [x, z] = dug.center(c); if (dug.state[c] && x > -20 + (z + 60) * 0.25 + 1.5) past++; }
  assert.equal(past, 0, 'the dug break holds');
  // every cell burns once and burns out after its residence time
  const ev = createSpread({ nx: 40, nz: 40, dx: 1, models: ['FM1'], moisture: LOW, wind: { speed: 4, toward: 1 } });
  ev.ignite(20, 20, 0);
  const all = [...ev.advance(100), ...ev.advance(1e5)], lit = all.filter(e => e.kind !== 'out'), out = all.filter(e => e.kind === 'out');
  assert.equal(new Set(lit.map(e => e.cell)).size, lit.length);
  assert.equal(lit.length, 1600); assert.equal(out.length, 1600);
  for (const o of out) assert.ok(Math.abs(o.t - ev.arrival[o.cell] - ev.residence[o.cell]) < 1e-3 * (1 + o.t));
  assert.ok(ev.state.every(s => s === 2));
});

test('retardant: the coverage each fuel needs, a line ahead that holds, thin coverage that does not, a front put out', () => {
  const G = 3.785411784 / (100 * FT * FT);
  near(retardantCoverage('FM1'), 1 * G, 1e-9, 'short grass, level 1'); near(retardantCoverage('FM10'), 6 * G, 1e-9, 'timber understory, 6');
  near(retardantCoverage('GR2'), 1 * G, 1e-9, 'GR2'); near(retardantCoverage('TL8'), 2 * G, 1e-9, 'conifer litter'); near(retardantCoverage('TU5'), 6 * G, 1e-9, 'TU5');
  assert.equal(retardantCoverage('NB9'), 0);
  const nx = 200, nz = 100, mk = () => createSpread({ nx, nz, dx: 1, origin: [-100, -50], models: ['FM1'], moisture: LOW, wind: { speed: 5, toward: 0 }, windReduction: 0.4 });
  const line = (L, x0 = 20, x1 = 26) => { const cov = new Float32Array(nx * nz); for (let k = 0; k < nz; k++) for (let i = x0 + 100; i < x1 + 100; i++) cov[k * nx + i] = L; return cov; };
  // laid ahead of the head while it runs: enough holds, a tenth of it does not
  const run = L => { const s = mk(); s.ignite(-80, 0, 0); s.advance(60); const r = s.suppress(line(L)); s.advance(1e6); let past = 0; for (let c = 0; c < nx * nz; c++) if (s.state[c] && c % nx >= 126) past++; return { past, held: r.held }; };
  const thick = run(2 * G), thin = run(0.1 * G);
  assert.equal(thick.held, 6 * nz, 'every cell of the line covered'); assert.equal(thick.past, 0, 'the line holds');
  assert.equal(thin.held, 0); assert.ok(thin.past > 1000, 'too thin: the fire crosses');
  // on the front itself: the cells it covers are put out now, send the fire no further, and are not put out again later
  const s = mk(); s.ignite(-80, 0, 0); s.advance(200);
  const front = []; for (let c = 0; c < nx * nz; c++) if (s.state[c] === 1) front.push(c);
  assert.ok(front.length > 20);
  const cov = new Float32Array(nx * nz); for (let c = 0; c < nx * nz; c++) if (s.state[c]) cov[c] = 3 * G;
  const burnedBefore = s.state.reduce((n, v) => n + (v ? 1 : 0), 0);
  const r = s.suppress(cov);
  assert.equal(r.out.length, front.length, 'every flaming cell out'); assert.ok(r.out.every(e => e.kind === 'out' && s.state[e.cell] === 2));
  const later = s.advance(1e6);
  assert.equal(later.filter(e => e.kind !== 'out').length, 0, 'the whole fire covered: it goes no further');
  assert.equal(later.filter(e => e.kind === 'out' && front.includes(e.cell)).length, 0, 'no second out');
  assert.equal(s.state.reduce((n, v) => n + (v ? 1 : 0), 0), burnedBefore);
  // partly covered: the uncovered flank goes on
  const p = mk(); p.ignite(-80, 0, 0); p.advance(200);
  const half = new Float32Array(nx * nz); for (let c = 0; c < nx * nz; c++) if (p.state[c] && Math.floor(c / nx) < 50) half[c] = 3 * G;
  p.suppress(half); const ev = p.advance(1e6);
  assert.ok(ev.some(e => e.kind !== 'out' && Math.floor(e.cell / nx) >= 50), 'the uncovered half spreads');
});

test("grid: crowns start above Van Wagner's threshold and not below", () => {
  const nx = 80, N = nx * nx, wind = { speed: 8, toward: 0 }, waf = 0.15;
  const head = rothermel('TU5', { moisture: LOW, wind: wind.speed * waf }).intensity;
  // the canopy base at which I0 is a given intensity: CBH = I0^(2/3) / (0.010 (460 + 25.9 FMC))
  const baseFor = I => I ** (2 / 3) / (0.010 * (460 + 25.9 * 100));
  const torched = I0 => {
    const canopy = { base: new Float32Array(N).fill(baseFor(I0)), density: new Float32Array(N).fill(0.1), cover: new Float32Array(N).fill(0.6), height: new Float32Array(N).fill(20) };
    const sim = createSpread({ nx, nz: nx, dx: 2, origin: [-80, -80], models: ['TU5'], moisture: { ...LOW, foliar: 1.0 }, wind, windReduction: waf, canopy });
    sim.ignite(-60, 0, 0); sim.advance(1500);
    let n = 0; for (let c = 0; c < N; c++) if (sim.crown[c]) n++;
    return n;
  };
  near(crownInitiation(baseFor(500), 1.0), 500, 1e-9, 'inverse');
  assert.ok(torched(0.8 * head) > 20, 'torches below the head fire\'s intensity');
  assert.equal(torched(1.25 * head), 0, 'not above it');
});

test('grid: embers jump a break, the same for a seed', () => {
  const nx = 160, nz = 80, N = nx * nz, fuel = new Uint8Array(N), canopy = { base: new Float32Array(N), density: new Float32Array(N), cover: new Float32Array(N), height: new Float32Array(N) };
  for (let c = 0; c < N; c++) {
    const i = c % nx;
    if (i >= 70 && i < 76) fuel[c] = 1;   // a 12 m road
    else { canopy.base[c] = 1.5; canopy.density[c] = 0.3; canopy.cover[c] = 0.7; canopy.height[c] = 18; }
  }
  const burn = seed => {
    const sim = createSpread({ nx, nz, dx: 2, origin: [-160, -80], fuel, models: ['TU5', 'NB9'], moisture: { ...LOW, d1: 0.04, foliar: 0.9 }, wind: { speed: 10, toward: 0 }, windReduction: 0.15, canopy, brands: 0.5, seed });
    sim.ignite(-140, 0, 0);
    let spotsTried = 0;
    for (let t = 5; t <= 1500; t += 5) { sim.advance(t); for (const b of sim.firebrands()) { spotsTried++; sim.spot(b.to[0], b.to[1], b.land); } }
    let past = 0; for (let c = 0; c < N; c++) if (sim.state[c] && c % nx >= 76) past++;
    return { arrival: Float32Array.from(sim.arrival), spots: sim.spots, spotsTried, past };
  };
  const a = burn(1), b = burn(1), c = burn(2);
  assert.ok(a.spotsTried > 50 && a.spots > 0, `${a.spotsTried} embers, ${a.spots} spot fires`);
  assert.ok(a.past > 100, `the fire crossed the road by embers (${a.past} cells)`);
  assert.deepEqual(a.arrival, b.arrival, 'the same seed, the same fire');
  assert.equal(a.spots, b.spots);
  assert.notDeepEqual(a.arrival, c.arrival, 'another seed, other spot fires');
  // without embers the road holds
  const still = createSpread({ nx, nz, dx: 2, origin: [-160, -80], fuel, models: ['TU5', 'NB9'], moisture: { ...LOW, d1: 0.04, foliar: 0.9 }, wind: { speed: 10, toward: 0 }, windReduction: 0.15, canopy });
  still.ignite(-140, 0, 0); still.advance(1500);
  let past = 0; for (let c2 = 0; c2 < N; c2++) if (still.state[c2] && c2 % nx >= 76) past++;
  assert.equal(past, 0);
});

test('grid: a change of wind turns the head and keeps what has burnt', () => {
  const sim = createSpread({ nx: 200, nz: 200, dx: 2, origin: [-200, -200], models: ['FM1'], moisture: LOW, wind: { speed: 5, toward: 0 }, windReduction: 0.4 });
  sim.ignite(-100, -100, 0);
  sim.advance(200);
  const before = Float32Array.from(sim.arrival), e0 = extent(sim, Math.PI / 2);
  sim.setWind({ toward: Math.PI / 2 });
  const ev = sim.advance(400);
  for (let c = 0; c < 200 * 200; c++) if (before[c] < Infinity) assert.equal(sim.arrival[c], before[c], 'burnt cells keep their times');
  assert.ok(ev.every(e => e.t > 200 - 1e-9), 'nothing new before the change');
  const e1 = extent(sim, Math.PI / 2);
  const r = rothermel('FM1', { moisture: LOW, wind: 2 });
  assert.ok(e1.head - e0.head > 0.8 * r.ros * 200, `the head now runs toward +z (${(e1.head - e0.head).toFixed(1)} m in 200 s)`);
  // wetter fuel slows it; drier speeds it up
  const slow = sim.advance(450).length;
  sim.setMoisture({ d1: 0.03 });
  const fast = sim.advance(500).length;
  assert.ok(fast > slow, `${fast} cells after drying vs ${slow} before`);
});

test('grid: 250 x 250 advances in real time', () => {
  const nx = 250, N = nx * nx, fuel = new Uint8Array(N), H = new Float32Array(N);
  for (let c = 0; c < N; c++) { const i = c % nx, k = Math.floor(c / nx); H[c] = 20 * Math.sin(i / 30) * Math.cos(k / 40); fuel[c] = (i * 7 + k * 13) % 11 === 0 ? 1 : 0; }
  const sim = createSpread({ nx, nz: nx, dx: 4, origin: [-500, -500], height: H, fuel, models: ['GR2', 'TU1'], moisture: { ...LOW, herb: 0.4 }, wind: { speed: 6, toward: 0.5 } });
  sim.ignite(-300, -300, 0);
  let calls = 0, total = 0, t = 0;
  for (; t < 20000; t += 5) { const a = performance.now(); sim.advance(t); total += performance.now() - a; calls++; }
  let burnt = 0; for (let c = 0; c < N; c++) if (sim.state[c]) burnt++;
  assert.ok(burnt > 0.95 * N, `${burnt} cells burnt`);
  assert.ok(total / calls < 2, `${(total / calls).toFixed(3)} ms a call on average, ${total.toFixed(0)} ms in all`);
});

test('op: firespread over a height field, strict about its inputs', async () => {
  const run = build => cook(graph('t', build), { cacheDir: tempDir() });
  const { values } = await run(g => {
    const ground = g.heightfield('ground', { size: [200, 100], dx: 2, layers: { height: '0.05 * x', fuel: '(x > 60) * 1' } });
    g.firespread('burn', ground, { models: ['GR2', 'NB9'], wind: { speed: 6, toward: 0 }, seconds: 600, ignitions: [[-80, 0]] });
  });
  const b = values.get('burn'), f = b.fields.get('terrain'), d = b.detail.firespread;
  for (const k of ['arrival', 'intensity', 'flame', 'crown', 'severity', 'ros', 'state']) assert.ok(f.layers.has(k), k);
  assert.ok(d.cells > 100 && d.burnedArea === d.cells * 4 && d.headRos > 0 && d.maxIntensity > 0 && d.length > d.width);
  const A = f.layer('arrival'); let past = 0; for (let i = 0; i < A.length; i++) if (A[i] >= 0 && (i % 100) * 2 - 100 > 62) past++;
  assert.equal(past, 0, 'bare ground stops it');
  assert.ok(f.layer('severity').every(v => v >= 0 && v <= 1));
  assert.ok(flameLength(d.maxIntensity) > 0);
  await rejectsWith('setting_value', () => run(g => g.firespread('x', g.heightfield('h', { size: [10, 10], dx: 1 }), { models: ['ZZ1'], ignitions: [[0, 0]] })));
  await rejectsWith('missing_layer', () => run(g => g.firespread('x', g.heightfield('h', { size: [10, 10], dx: 1 }), { models: ['GR2', 'NB9'], ignitions: [[0, 0]] })));
  await rejectsWith('missing_setting', () => run(g => g.firespread('x', g.heightfield('h', { size: [10, 10], dx: 1 }), { models: ['GR2'] })));
  await rejectsWith('outside_field', () => run(g => g.firespread('x', g.heightfield('h', { size: [10, 10], dx: 1 }), { models: ['GR2'], ignitions: [[50, 0]] })));
  await rejectsWith('setting_value', () => run(g => g.firespread('x', g.heightfield('h', { size: [10, 10], dx: 1 }), { models: ['NB9'], ignitions: [[0, 0]] })));
});
