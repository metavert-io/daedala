// The marks map (src/ground/marks.js):
// - Bekker's pressure-sinkage relation against a value worked by hand (dry sand, a 10 cm plate at 10 kPa: 10.27 mm), and a
//   print's depth from a weight: on the relation exactly, twice the weight 2^(1/n) times as deep;
// - a boot print lies along its heading: the pressed cells' long axis is the yaw, the toe's kicked-back rim ahead; a walk's
//   prints alternate either side of the path at its stride, each along the path's heading;
// - paws, knees, dents, footprints, scrapes and drags press in where they should; a press takes the deeper of two, and
//   sand pushed into a hollow fills it a little; a fire's ash is heaviest on its floor and streams downwind;
// - the map's bytes: 128 + height / step, loose, ash and soot; bakeMarks from data is the same as the calls;
// - with time: each cell keeps the time it was first marked; a timed walk's prints get later along the path; marks made
//   without a time are always there; without time the map is as before, byte for byte;
// - everything bounded (MARKS_LIMITS, loop guards) and checked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMarks, bakeMarks, sinkage, SOILS, BOOT_AREA, MARKS_LIMITS, MARK_KINDS, G } from '../../src/ground/marks.js';

const fresh = (o = {}) => createMarks({ origin: [-1, -1], size: [2, 2], cell: 0.004, step: 0.0001, seed: 3, ...o });
const refused = (fn, re) => assert.throws(fn, e => e instanceof Error && !(e instanceof TypeError) && !(e instanceof RangeError) && re.test(e.message), `refused (${re})`);
// the pressed cells (below -thr): their centroid and the direction of their long axis (second moments)
function pressed(m, thr = 1e-4) {
  const { nx, nz, heights: H, origin: o, cell } = m; let n = 0, sx = 0, sz = 0;
  const pts = [];
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) if (H[j * nx + i] < -thr) { const x = o[0] + (i + 0.5) * cell, z = o[1] + (j + 0.5) * cell; pts.push([x, z]); sx += x; sz += z; n++; }
  const cx = sx / n, cz = sz / n; let xx = 0, zz = 0, xz = 0;
  for (const [x, z] of pts) { xx += (x - cx) ** 2; zz += (z - cz) ** 2; xz += (x - cx) * (z - cz); }
  let min = 0; for (const h of m.heights) min = Math.min(min, h);
  return { n, cx, cz, axis: 0.5 * Math.atan2(2 * xz, xx - zz), min };
}
const angleBetween = (a, b) => { let d = Math.abs(a - b) % Math.PI; return Math.min(d, Math.PI - d); };

test("sinkage: Bekker's relation against a hand-worked value; a print's depth from a weight", () => {
  // dry sand (n 1.1, kc 0.99, kphi 1528.43), b = 0.1 m, p = 10 kPa: k = 0.99 / 0.1 + 1528.43 = 1538.33; z = (10 / 1538.33)^(1 / 1.1)
  assert.ok(Math.abs(sinkage(10000, { soil: SOILS.drySand, width: 0.1 }) - 0.010273) < 2e-6);
  assert.ok(Math.abs(sinkage(20000, { width: 0.1 }) / sinkage(10000, { width: 0.1 }) - 2 ** (1 / 1.1)) < 1e-12, 'twice the pressure, 2^(1/n) as deep');
  assert.ok(sinkage(10000, { soil: SOILS.sandyLoam, width: 0.1 }) < sinkage(10000, { width: 0.1 }), 'a firmer soil, a shallower print');
  // a boot under 75 kg: its deepest point (the heel, pressed fully) is that sinkage on the sole's area
  const m = fresh(); m.boot(0, 0, 0, 1, { weight: 75 });
  const want = sinkage(75 * G / (0.29 * 0.105 * BOOT_AREA), { width: 0.105 });
  assert.ok(BOOT_AREA > 0.7 && BOOT_AREA < 0.8, `the sole covers ${BOOT_AREA.toFixed(3)} of its box`);
  assert.ok(Math.abs(-pressed(m).min - want) / want < 0.02, `deepest ${(-pressed(m).min * 1000).toFixed(2)} mm, Bekker ${(want * 1000).toFixed(2)} mm`);
  const m2 = fresh(); m2.boot(0, 0, 0, 1, { weight: 150 });
  assert.ok(Math.abs(pressed(m2).min / pressed(m).min - 2 ** (1 / 1.1)) < 0.01, 'twice the weight');
  const m3 = fresh(); m3.paw(0, 0, 0, { weight: 30 }); const d3 = sinkage(30 * G / (0.0032), { width: 0.034 });
  assert.ok(Math.abs(-pressed(m3).min - d3) / d3 < 0.05, 'a paw from its weight');
  refused(() => sinkage(-1, { width: 0.1 }), /pressure/); refused(() => sinkage(1, { width: 0 }), /width/);
});

test('a boot print lies along its heading, its toe ahead; a walk alternates feet at its stride along the path', () => {
  for (const yaw of [0, 0.7, 2.2, -1.9]) {
    const m = fresh(); m.boot(0, 0, yaw, 1, { depth: 0.01 });
    const p = pressed(m);
    assert.ok(angleBetween(p.axis, yaw) < 0.05, `axis ${p.axis.toFixed(3)} for yaw ${yaw}`);
    // the rim is raised more ahead of the toe than behind the heel
    const { nx, heights: H, origin: o, cell } = m, at = (x, z) => H[Math.floor((z - o[1]) / cell) * nx + Math.floor((x - o[0]) / cell)];
    const ahead = at(Math.cos(yaw) * 0.155, Math.sin(yaw) * 0.155), behind = at(-Math.cos(yaw) * 0.155, -Math.sin(yaw) * 0.155);
    assert.ok(ahead > behind && ahead > 0, `toe rim ${ahead}, heel rim ${behind}`);
  }
  // a walk along a line at 30 degrees, start on the right foot
  const m = createMarks({ origin: [-1, -1], size: [6, 4], cell: 0.005, seed: 1 }), a = Math.PI / 6, path = [[0, 0], [4 * Math.cos(a), 4 * Math.sin(a)]];
  m.walk(path, { speed: 1, depth: 0.008, start: 1 });
  const stride = 0.52 + 0.28, prints = [];
  // (the prints as the connected patches of pressed cells, in order along the path)
  const { nx, nz, heights: H, origin: o, cell } = m, seen = new Uint8Array(nx * nz);
  for (let c0 = 0; c0 < nx * nz; c0++) {
    if (seen[c0] || !(H[c0] < -0.002)) continue;
    let n = 0, ss = 0, sd = 0; const q = [c0]; seen[c0] = 1;
    while (q.length) { const c = q.pop(), i = c % nx, j = (c - i) / nx, x = o[0] + (i + 0.5) * cell, z = o[1] + (j + 0.5) * cell; n++; ss += x * Math.cos(a) + z * Math.sin(a); sd += -x * Math.sin(a) + z * Math.cos(a);
      for (const d of [c + 1, c - 1, c + nx, c - nx]) if (d >= 0 && d < nx * nz && !seen[d] && H[d] < -0.002) { seen[d] = 1; q.push(d); } }
    if (n > 50) prints.push({ s: ss / n, side: sd / n });
  }
  prints.sort((p1, p2) => p1.s - p2.s);
  assert.ok(prints.length >= 4 && prints.length <= 6, `${prints.length} prints over 4 m at ${stride} m`);
  for (let i = 1; i < prints.length; i++) { assert.ok(Math.sign(prints[i].side) !== Math.sign(prints[i - 1].side), 'alternating feet'); assert.ok(Math.abs(prints[i].s - prints[i - 1].s - stride) < 0.05, `a stride ${(prints[i].s - prints[i - 1].s).toFixed(3)} m`); }
  for (const p of prints) assert.ok(Math.abs(Math.abs(p.side) - 0.085) < 0.02, `a foot ${p.side.toFixed(3)} off the line`);
});

test('the other marks press in where they should; the stamp rules; a fire\'s ash', () => {
  const m = fresh(), { nx, heights: H, origin: o, cell } = m, at = (x, z) => H[Math.floor((z - o[1]) / cell) * nx + Math.floor((x - o[0]) / cell)];
  m.dent(0.5, 0.5, { radius: 0.02, depth: 0.008 }); assert.ok(Math.abs(at(0.5, 0.5) + 0.008) < 0.0005); assert.ok(at(0.5 + 0.026, 0.5) > 0, 'the rim raised');
  m.footprint(-0.5, 0.5, 0, { half: [0.2, 0.1], depth: 0.004 }); assert.equal(at(-0.5, 0.5), Math.fround(-0.004)); assert.equal(at(-0.35, 0.55), Math.fround(-0.004), 'flat over its half');
  m.kneel([0.5, -0.5], [0, 1], { knee: 'R', depth: 0.01 }); assert.ok(at(0.5 - 0.12, -0.5 + 0.12) < -0.005, 'the knee ahead and to the side');
  m.drag([-0.8, -0.8], [-0.2, -0.8], { depth: 0.006 }); assert.ok(at(-0.5, -0.8) < -0.004 && at(-0.5, -0.8 + 0.055) > 0, 'a furrow, its edge raised');
  // a press takes the deeper; sand pushed into a hollow fills 30 % of it
  const p = fresh(), A = (x, z) => p.heights[Math.floor((z + 1) / 0.004) * p.nx + Math.floor((x + 1) / 0.004)];
  p.footprint(0, 0, 0, { half: [0.1, 0.1], depth: 0.003 }); p.footprint(0, 0, 0, { half: [0.1, 0.1], depth: 0.002 }); assert.equal(A(0, 0), Math.fround(-0.003));
  p.stamp(0, 0, 0, [0.05, 0.05], () => [0.001, 0]); assert.equal(A(0, 0), Math.fround(Math.fround(-0.003) + 0.001 * 0.3));
  // the fire: ash 1 on its floor, more downwind than up, soot round it
  const f = fresh({ cell: 0.01 }); f.fire([0, 0], { downwind: [1, 0] }); const d = f.bake(), B = (x, z, c) => d.data[(Math.floor((z + 1) / 0.01) * d.nx + Math.floor((x + 1) / 0.01)) * 4 + c];
  assert.equal(B(0, 0, 2), 255); assert.ok(B(0.9, 0, 2) > 3 * B(-0.9, 0, 2), `ash downwind ${B(0.9, 0, 2)}, upwind ${B(-0.9, 0, 2)}`); assert.ok(B(0.7, 0.3, 3) > 50, 'scorched round it');
});

test("the map's bytes; bakeMarks is the same as the calls; seeded", () => {
  const m = fresh(); m.boot(0, 0, 0.3, -1, { depth: 0.005 }); m.stake(0.4, 0.4); const d = m.bake();
  for (let k = 0; k < m.nx * m.nz; k++) assert.equal(d.data[k * 4], Math.max(0, Math.min(255, Math.round(128 + m.heights[k] / 0.0001))));
  const spec = { origin: [-1, -1], size: [2, 2], cell: 0.004, step: 0.0001, seed: 3, walks: [{ path: [[-0.8, 0], [0.8, 0.2]], depth: 0.007 }], marks: [{ kind: 'kneel', at: [0.2, 0.5], facing: [1, 0] }, { kind: 'paw', at: [-0.3, -0.4], yaw: 1 }, { kind: 'stake', at: [0.6, -0.6] }, { kind: 'fire', at: [0, -0.5], downwind: [0, 1] }] };
  const c = fresh(); c.walk([[-0.8, 0], [0.8, 0.2]], { depth: 0.007 }); c.kneel([0.2, 0.5], [1, 0], {}); c.paw(-0.3, -0.4, 1, {}); c.stake(0.6, -0.6, {}); c.fire([0, -0.5], { downwind: [0, 1] });
  assert.deepEqual(bakeMarks(spec).data, c.bake().data);
  assert.deepEqual(bakeMarks(spec).data, bakeMarks(spec).data);
  assert.notDeepEqual(bakeMarks({ ...spec, seed: 4 }).data, bakeMarks(spec).data, 'the seed draws the prints\' depths and the stake\'s turn');
  assert.ok(MARK_KINDS.includes('drag') && MARK_KINDS.includes('fire'));
  refused(() => bakeMarks({ ...spec, marks: [{ kind: 'explode', at: [0, 0] }] }), /kind must be one of/);
});

test('marks: bounded and checked (MARKS_LIMITS, loop guards)', () => {
  refused(() => createMarks({ origin: [0, 0], size: [100, 100], cell: 0.001 }), /MARKS_LIMITS\.texels/);
  refused(() => createMarks({ origin: [0, NaN], size: [1, 1] }), /origin/);
  refused(() => createMarks({ origin: [0, 0], size: [1] }), /size/);
  refused(() => fresh().boot(NaN, 0, 0, 1), /finite/);
  refused(() => fresh({ size: [200, 200], cell: 0.05 }).footprint(100, 100, 0, { half: [60, 60] }), /MARKS_LIMITS\.stampTexels/);
  // a path that would put down more prints than a walk may
  refused(() => fresh().walk([[0, 0], [1e4, 0]], { stride: 0.06 }), /walk: prints/);
  refused(() => fresh().walk(Array.from({ length: MARKS_LIMITS.pathPoints + 1 }, (_, i) => [i * 1e-4, 0])), /path/);
  refused(() => fresh().walk([[0, 0], [1, 0]], { stride: 0.001 }), /stride/);
  // (and each map counts its marks: past MARKS_LIMITS.marks it stops)
  const m = fresh({ cell: 0.1 }); assert.throws(() => { for (let i = 0; i <= MARKS_LIMITS.marks; i++) m.stamp(0, 0, 0, [0.01, 0.01], () => null); }, e => e.code === 'over_limit');
});

test('marks with time: first-marked time per cell, timed walks later along the path, untimed marks always there, the bytes unchanged', () => {
  const plain = fresh(), timed = fresh({ time: true });
  for (const m of [plain, timed]) {
    m.walk([[-0.8, 0], [0.8, 0]], { speed: 0.8, depth: 0.008, t0: 100, t1: 104 });
    m.when(-Infinity); m.dent(0.5, 0.6, { radius: 0.03, depth: 0.006 });
    m.when(50); m.dent(-0.5, -0.6, { radius: 0.03, depth: 0.006 });
    m.when(200); m.dent(-0.5, -0.6, { radius: 0.03, depth: 0.004 });
  }
  const A = plain.bake(), B = timed.bake();
  assert.deepEqual(B.data, A.data, 'the map itself is the same with time on');
  assert.equal(A.time, undefined, 'no time without it');
  const T = B.time, at = (x, z) => T[Math.floor((z - B.origin[1]) / B.cell) * B.nx + Math.floor((x - B.origin[0]) / B.cell)];
  assert.ok(at(0.5, 0.6) < -1e38, 'an untimed mark: always there');
  assert.equal(at(-0.5, -0.6), 50, 'a cell keeps the first time it was marked');
  assert.ok(at(0.9, 0.9) > 1e38, 'never marked');
  // the walk's prints: their cells' times rise along the path from about t0 to t1
  const xs = [], ts = [];
  for (let j = 0; j < B.nz; j++) for (let i = 0; i < B.nx; i++) { const k = j * B.nx + i; if (Math.abs(T[k]) < 1e30 && T[k] >= 100) { xs.push(B.origin[0] + (i + 0.5) * B.cell); ts.push(T[k]); } }
  assert.ok(xs.length > 100, `the walk's cells are timed (${xs.length})`);
  assert.ok(Math.min(...ts) >= 100 && Math.max(...ts) <= 104, `within t0..t1: ${Math.min(...ts).toFixed(2)}..${Math.max(...ts).toFixed(2)}`);
  const mx = xs.reduce((a, b) => a + b) / xs.length, mt = ts.reduce((a, b) => a + b) / ts.length; let c = 0; xs.forEach((x, i) => { c += (x - mx) * (ts[i] - mt); });
  assert.ok(c > 0, 'later along the path');
  refused(() => timed.when(NaN), /when\(t\)/);
});
