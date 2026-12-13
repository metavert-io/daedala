// urbanfire: building-to-building fire spread. The heat transfer pieces against their formulas, then whole towns: the
// fire runs downwind, timber burns where masonry holds, a firebreak stops it, water early saves what water late cannot,
// sprinklers keep a fire in its room, attached rows burn along, the same seed gives the same fire.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createUrbanFire, viewFactor, flameLength, flameTilt, ventilationLimit, timeToIgnition, waterCooling, emissive, STAGE, HOW } from '../../src/solvers/urbanfire.js';

// a grid of detached houses (w x d m, gap m apart), wall and roof for all; returns the buildings and their grid places
function town({ nx = 15, nz = 15, w = 10, d = 10, gap = 6, wall = 'timber', roof = 'tile', height = 8, storeys = 2, attached = false } = {}) {
  const out = [], at = [];
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
    const x = i * (w + (attached ? 0 : gap)), z = k * (d + gap);
    out.push({ poly: [[x, z], [x + w, z], [x + w, z + d], [x, z + d]], height, storeys, wall, roof, use: 'home' });
    at.push([i, k]);
  }
  return { buildings: out, at, idx: (i, k) => k * nx + i };
}
const burnedSet = f => { const s = []; for (let i = 0; i < f.stage.length; i++) if (f.ignitedAt[i] < Infinity && !f.saved(i)) s.push(i); return s; };

test('view factor: a small far panel is A / (pi d^2); a vast near one is 1; a square at half its side is 0.554', () => {
  const small = viewFactor(1, 1, 20), expect = 1 / (Math.PI * 400);
  assert.ok(Math.abs(small / expect - 1) < 0.01, `${small} vs ${expect}`);
  assert.ok(viewFactor(1e4, 1e4, 1) > 0.999);
  // X = Y = 1 per quadrant: 4 x (1 / 2 pi) x 2 x (1/sqrt 2) atan(1/sqrt 2)
  const sq = viewFactor(10, 10, 5), exact = 4 / (2 * Math.PI) * 2 * Math.SQRT1_2 * Math.atan(Math.SQRT1_2);
  assert.ok(Math.abs(sq - exact) < 1e-9 && Math.abs(sq - 0.554) < 0.001, `${sq}`);
});

test('flames: Heskestad\'s length, Thomas\' tilt (none in still air, more in a stronger wind), Kawagoe\'s limit', () => {
  // 1 MW over a 1 m pan: 0.235 x 1000^0.4 - 1.02 = 2.71 m
  assert.ok(Math.abs(flameLength(1000, 1) - (0.235 * Math.pow(1000, 0.4) - 1.02)) < 1e-9);
  assert.equal(flameTilt(50000, 100, 11.3, 0), 0);
  const t4 = flameTilt(50000, 100, 11.3, 4), t10 = flameTilt(50000, 100, 11.3, 10);
  assert.ok(t4 > 0.3 && t10 > t4 && t10 < Math.PI / 2, `${t4} ${t10}`);
  assert.ok(Math.abs(ventilationLimit(2, 2) - 1500 * 2 * Math.SQRT2) < 1e-9);
  assert.ok(Math.abs(waterCooling(10) - 10400) < 1e-9, 'ten litres a second take about ten megawatts');
  assert.ok(Math.abs(emissive(1273) - 0.9 * 5.670374e-11 * 1273 ** 4) < 1e-9 && emissive(1273) > 120 && emissive(1273) < 140);
});

test('a wooden wall catches in about 74 s at 30 kW/m^2, never below 12, and brick needs far more', () => {
  assert.ok(Math.abs(timeToIgnition(30) - 24000 / 324) < 1e-9 && Math.abs(timeToIgnition(30) - 74) < 1);
  assert.equal(timeToIgnition(11.9), Infinity);
  assert.equal(timeToIgnition(19, 'brick'), Infinity);
  assert.ok(timeToIgnition(40, 'brick') > 4 * timeToIgnition(40, 'timber'));
});

test('the graph: neighbours within reach, gaps measured wall to wall, party walls found', () => {
  const T = town({ nx: 3, nz: 1, attached: true });
  const f = createUrbanFire({ buildings: T.buildings, wind: { speed: 0, toward: [1, 0] } });
  const l = f.link(0, 1); assert.ok(l && l.gap < 0.01 && Math.abs(l.party - 10) < 1.5, JSON.stringify(l));
  const D = town({ nx: 2, nz: 1, gap: 7 }), g = createUrbanFire({ buildings: D.buildings, wind: { speed: 0, toward: [1, 0] } });
  assert.ok(Math.abs(g.link(0, 1).gap - 7) < 1e-9 && g.link(0, 1).party === 0);
});

test('the fire runs downwind: much further and faster with the wind than against it', () => {
  const T = town({ nx: 21, nz: 9 }), c = T.idx(10, 4);
  const f = createUrbanFire({ buildings: T.buildings, wind: { speed: 8, toward: [1, 0] }, seed: 3 });
  f.ignite(c, 0); f.run(4 * 3600);
  const s = burnedSet(f), down = s.filter(i => T.at[i][0] > 10).length, up = s.filter(i => T.at[i][0] < 10).length;
  const far = Math.max(...s.map(i => T.at[i][0])) - 10, back = 10 - Math.min(...s.map(i => T.at[i][0]));
  assert.ok(down >= 2 * Math.max(1, up) && far > back, `downwind ${down}, upwind ${up}; reach ${far} columns downwind, ${back} upwind`);
  // the first house downwind catches before the first one upwind (if that catches at all)
  const tDown = f.ignitedAt[T.idx(11, 4)], tUp = f.ignitedAt[T.idx(9, 4)];
  assert.ok(tDown < tUp, `downwind at ${tDown.toFixed(0)} s, upwind at ${tUp}`);
});

test('timber burns where masonry holds: the same town and wind, brick and tile burn far less', () => {
  const run = (wall, roof) => { const T = town({ nx: 15, nz: 15, gap: 6, wall, roof }), f = createUrbanFire({ buildings: T.buildings, wind: { speed: 7, toward: [1, 0.3] }, seed: 5 }); f.ignite(T.idx(4, 7), 0); f.run(12 * 3600); return burnedSet(f).length; };
  const timber = run('timber', 'thatch'), brick = run('brick', 'tile'), stone = run('stone', 'slate');
  assert.ok(timber > 4 * brick && brick >= 1 && stone <= brick + 2, `timber and thatch ${timber}, brick and tile ${brick}, stone and slate ${stone}`);
});

test('a firebreak stops the flames; brands from burning roofs can jump it onto thatch', () => {
  // a long town with the wind along it; at two hours pull down columns 12-15 (a gap of 65 m) ahead of the front
  const runIt = (brk, roof, brands) => {
    const T = town({ nx: 30, nz: 7, gap: 5, roof }), f = createUrbanFire({ buildings: T.buildings, wind: { speed: 6, toward: [1, 0] }, seed: 9, brands });
    f.ignite(T.idx(2, 3), 0);
    f.advance(2 * 3600);
    if (brk) for (let i = 0; i < T.buildings.length; i++) if (T.at[i][0] >= 12 && T.at[i][0] <= 15 && f.stage[i] === STAGE.sound) f.demolish(i, f.time);
    f.run(30 * 3600);
    return burnedSet(f).filter(i => T.at[i][0] > 15).length;
  };
  const without = runIt(false, 'tile', false), withBreak = runIt(true, 'tile', false);
  assert.ok(without > 10, `without a break ${without} burn beyond column 15`);
  assert.equal(withBreak, 0, `with the break ${withBreak} burn beyond it`);
  const thatch = runIt(true, 'thatch', true);
  assert.ok(thatch > 0, `thatched roofs downwind catch from brands across the break: ${thatch}`);
});

test('water early saves what water late cannot: the response time decides the outcome', () => {
  const runIt = (minutes, flow) => {
    const T = town({ nx: 11, nz: 11, gap: 6 }), f = createUrbanFire({ buildings: T.buildings, wind: { speed: 5, toward: [1, 0] }, seed: 2 }), c = T.idx(5, 5);
    f.ignite(c, 0); f.advance(minutes * 60);
    // the crew puts water on every house burning when it arrives (and on any that catch after), the flow shared out
    for (let t = minutes * 60; t < 12 * 3600; t += 60) { const b = f.burning(); for (const i of b) f.suppress(i, flow / Math.max(1, b.length)); f.advance(t + 60); }
    return burnedSet(f).length;
  };
  const early = runIt(6, 60), late = runIt(90, 60), never = runIt(12 * 60, 0);
  assert.ok(early <= 2 && late > early && never >= late, `arriving at 6 min: ${early} burned; at 90 min: ${late}; no one comes: ${never}`);
});

test('sprinklers keep a fire in its room; the same building without them burns out', () => {
  const b = [{ poly: [[0, 0], [30, 0], [30, 20], [0, 20]], height: 30, storeys: 8, wall: 'concrete', roof: 'flat', use: 'office', sprinklers: true },
    { poly: [[40, 0], [70, 0], [70, 20], [40, 20]], height: 30, storeys: 8, wall: 'concrete', roof: 'flat', use: 'office' }];
  const f = createUrbanFire({ buildings: b, wind: { speed: 4, toward: [1, 0] } });
  f.ignite(0, 0); f.run(6 * 3600);
  assert.equal(f.stage[0], STAGE.controlled); assert.equal(f.fullAt[0], Infinity); assert.equal(f.ignitedAt[1], Infinity);
  const g = createUrbanFire({ buildings: b.map(x => ({ ...x, sprinklers: false })), wind: { speed: 4, toward: [1, 0] } });
  g.ignite(0, 0); g.run(12 * 3600);
  assert.ok(g.fullAt[0] < Infinity && g.stage[0] === STAGE.out);
});

test('an attached timber row burns along through its party walls, against the wind too; brick party walls hold for hours', () => {
  const row = wall => { const T = town({ nx: 12, nz: 1, attached: true, wall, roof: 'tile' }), f = createUrbanFire({ buildings: T.buildings, wind: { speed: 4, toward: [-1, 0] } }); f.ignite(0, 0); f.run(8 * 3600); return f; };
  const t = row('timber'), b = row('brick');
  const tLast = t.ignitedAt[11];
  assert.ok(tLast < 8 * 3600 && t.how[1] === HOW.party, `the timber row's last house at ${(tLast / 3600).toFixed(1)} h; the second caught by ${t.how[1]}`);
  const bReach = [...b.ignitedAt].filter(v => v < Infinity).length;
  assert.ok(bReach < 6, `brick row: ${bReach} houses in 8 hours`);
});

test('every fire that catches goes out: burned out, put out or pulled down, each with its time', () => {
  const T = town({ nx: 12, nz: 12, gap: 5 }), f = createUrbanFire({ buildings: T.buildings, wind: { speed: 6, toward: [1, 0] }, seed: 4 });
  f.ignite(T.idx(2, 6), 0); f.advance(3600);
  // flows that knock some fires down to nothing in one step, others not
  for (let t = 3600; t < 30 * 3600; t += 120) { for (const i of f.burning()) f.suppress(i, i % 3 === 0 ? 200 : 2); if (t === 3 * 3600) for (let i = 0; i < T.buildings.length; i++) if (T.at[i][0] === 9) f.demolish(i, t); f.advance(t + 120); }
  for (let i = 0; i < T.buildings.length; i++) if (f.ignitedAt[i] < Infinity) assert.ok(f.outAt[i] < Infinity && f.outAt[i] >= f.ignitedAt[i], `building ${i}: caught at ${f.ignitedAt[i]}, out at ${f.outAt[i]}`);
  assert.equal(f.active(), false);
});

test('the same seed gives the same fire', () => {
  const go = () => { const T = town({ nx: 12, nz: 12, wall: 'timber', roof: 'thatch' }), f = createUrbanFire({ buildings: T.buildings, wind: { speed: 9, toward: [1, 1] }, seed: 42 }); f.ignite(T.idx(3, 3), 0); f.run(6 * 3600); return Array.from(f.ignitedAt).map(v => (v === Infinity ? -1 : Math.round(v))); };
  assert.deepEqual(go(), go());
});
