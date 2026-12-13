// harbour: ships' routes over water and berths without clashes. Known answers: on open water the route is the straight
// line; round an island it never touches land (checked every metre) and keeps the shore's clearance where the water allows;
// into a bay through a narrow mouth it goes through the mouth; the field falls monotonically along a route; a start on land
// snaps to the nearest water; a cut-off start says so. Berths: random bookings never overlap on any berth (gap included),
// each starts as early as a berth allows, and a booking that can't start by `latest` is refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shoreCost, seaField, seaRoute, routeClear, createBerths } from '../../src/city/harbour.js';

// a 4 x 4 km sea at 20 m cells with land described by a predicate; the shore distance by brute force over the land cells
function sea(isLand, n = 200, dx = 20) {
  const origin = [-n * dx / 2, -n * dx / 2], data = new Uint8Array(n * n), land = [];
  for (let k = 0; k < n; k++) for (let i = 0; i < n; i++) { const x = origin[0] + (i + 0.5) * dx, z = origin[1] + (k + 0.5) * dx; const l = isLand(x, z); data[k * n + i] = l ? 0 : 1; if (l) land.push([x, z]); }
  const water = { nx: n, nz: n, dx, origin, data };
  const shoreDist = (x, z) => { let d = Infinity; for (const p of land) d = Math.min(d, Math.hypot(p[0] - x, p[1] - z)); return d; };
  const passable = (x, z) => !isLand(x, z);
  return { water, shoreDist, passable };
}

test('open water: the straight line', () => {
  const s = sea(() => false), G = shoreCost(s.water, { shoreDist: () => 1e9 }), F = seaField(G, [[1500, 1500]]);
  const r = seaRoute(F, [-1500, -1200], { passable: s.passable, step: 10 });
  assert.ok(r.ok);
  const straight = Math.hypot(3000, 2700);
  assert.ok(r.length < straight * 1.005, `${r.length} against ${straight}`);
  assert.deepEqual(r.points[r.points.length - 1], [1500, 1500]);
});

test('round an island: never on land, the clearance kept, the field falling along the way', () => {
  const R = 500, island = (x, z) => Math.hypot(x, z) < R, s = sea(island);
  const G = shoreCost(s.water, { shoreDist: s.shoreDist, clearance: 150, penalty: 10 }), F = seaField(G, [[1600, 0]]);
  const r = seaRoute(F, [-1600, 30], { passable: s.passable, step: 10 });
  assert.ok(r.ok);
  assert.ok(routeClear(r.points, s.passable, 1), 'a point of the route is on land');
  // every metre of it at least the clearance off the island, less a cell's rounding
  let near = Infinity;
  for (let j = 1; j < r.points.length; j++) { const a = r.points[j - 1], b = r.points[j]; for (let t = 0; t <= 1; t += 0.1) near = Math.min(near, Math.hypot(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t) - R); }
  assert.ok(near > 150 - 25, `came within ${near.toFixed(1)} m of the island`);
  // not far longer than going round at that clearance (half the way round a circle of R + clearance, plus the run in)
  assert.ok(r.length < 2 * 1600 - 2 * (R + 150) + Math.PI * (R + 150) + 200, `${r.length}`);
  const fieldAt = p => { const i = Math.floor((p[0] - F.origin[0]) / F.dx), k = Math.floor((p[1] - F.origin[1]) / F.dx); return F.dist[k * F.nx + i]; };
  for (let j = 10; j < r.points.length; j += 10) assert.ok(fieldAt(r.points[j]) <= fieldAt(r.points[j - 10]) + 1e-3);
});

test('into a bay through its narrow mouth, from a start on the land, and a cut-off start says so', () => {
  // land everywhere north of z = 0 except a bay (a disc) that opens to the south through a 120 m mouth
  const bay = (x, z) => Math.hypot(x, z - 900) < 600, mouth = (x, z) => Math.abs(x) < 60 && z > -10 && z < 400;
  const isLand = (x, z) => z > 0 && !bay(x, z) && !mouth(x, z), s = sea(isLand);
  const G = shoreCost(s.water, { shoreDist: s.shoreDist, clearance: 100, penalty: 6 }), F = seaField(G, [[0, 900]]);
  const r = seaRoute(F, [-1500, -1500], { passable: s.passable, step: 10 });
  assert.ok(r.ok && routeClear(r.points, s.passable, 1));
  // it went in through the mouth
  assert.ok(r.points.some(p => Math.abs(p[0]) < 60 && p[1] > 100 && p[1] < 300));
  // a start just on the land snaps to the water beside it
  const r2 = seaRoute(F, [-75, 200], { passable: s.passable, step: 10 });
  assert.ok(r2.ok && routeClear(r2.points.slice(1), s.passable, 1));
  // a lake shut off from the sea: no route
  const lake = (x, z) => Math.hypot(x - 1200, z - 1500) < 200, s3 = sea((x, z) => z > 0 && !bay(x, z) && !mouth(x, z) && !lake(x, z));
  const F3 = seaField(shoreCost(s3.water, {}), [[0, 900]]);
  assert.equal(seaRoute(F3, [1200, 1500], { passable: s3.passable }).ok, false);
});

test('berths: random bookings never overlap, each as early as it can be, none after latest', () => {
  const berths = Array.from({ length: 6 }, (_, i) => ({ id: i, length: [40, 40, 120, 120, 200, 60][i] }));
  const B = createBerths(berths, { gap: 30 });
  let seed = 9; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const made = [];
  for (let n = 0; n < 400; n++) {
    const L = 20 + rnd() * 160, from = rnd() * 20000, duration = 300 + rnd() * 3000;
    const b = B.book({ fits: x => x.length >= L, from, duration, latest: from + 4000 });
    if (!b) continue;
    made.push(b);
    assert.ok(b.berth.length >= L && b.t0 >= from && b.t0 <= from + 4000 && Math.abs(b.t1 - b.t0 - duration) < 1e-9);
  }
  assert.ok(made.length > 60, `${made.length} booked`);   // (demand is about four times what six berths hold)
  for (const br of berths) {
    const list = B.bookings(br.id);
    for (let j = 1; j < list.length; j++) assert.ok(list[j].t0 >= list[j - 1].t1 + 30 - 1e-9, `berth ${br.id}: ${list[j - 1].t1} then ${list[j].t0}`);
  }
  // as early as it can be: a fresh calendar, a berth busy 0..100, a booking from 50 starts at 100 + gap
  const C = createBerths([{ id: 'a' }], { gap: 5 });
  C.book({ from: 0, duration: 100 });
  const c = C.book({ from: 50, duration: 10 }); assert.equal(c.t0, 105);
  assert.equal(C.book({ from: 0, duration: 10, latest: 100 }), null);
  // a gap before a later booking is used when it is long enough
  const D = createBerths([{ id: 'a' }], { gap: 0 }); D.book({ from: 100, duration: 50 });
  assert.equal(D.book({ from: 0, duration: 60 }).t0, 0); assert.equal(D.book({ from: 0, duration: 60 }).t0, 150);
  assert.ok(D.occupied('a', 120) && !D.occupied('a', 70));
});
