// campfire: the correlations against their sources, then pieces of wood: drying holds at the boil, thin wood catches before
// thick, a lone log goes out where three together keep burning, the bookkeeping holds, the same seed gives the same fire,
// heat falls off with distance, and a hot dog browns faster nearer the fire.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCampfire, mccaffrey, heskestad, flameTilt, cylinderView, blackbody, roastHotdog, hCylinder, preignition, runCampfire } from '../../src/solvers/campfire.js';

const lying = (pos, axis = 'x') => ({ pos, quat: axis === 'x' ? [0, 0, Math.SQRT1_2, Math.SQRT1_2] : [Math.SQRT1_2, 0, 0, Math.SQRT1_2] });

test("McCaffrey's plume: 873 K above 300 K air in the continuous flame, continuous between regions, falling as z^-5/3 above", () => {
  assert.ok(Math.abs(mccaffrey(0.05, 100).dT - 872.7) < 1);
  for (const zs of [0.08, 0.2]) { const z = zs * Math.pow(50, 0.4); const a = mccaffrey(z * 0.999, 50).dT, b = mccaffrey(z * 1.001, 50).dT; assert.ok(Math.abs(a / b - 1) < 0.05, `${zs}: ${a} vs ${b}`); }
  const r = mccaffrey(2, 30).dT / mccaffrey(4, 30).dT; assert.ok(Math.abs(r - Math.pow(2, 5 / 3)) < 1e-6);
});

test("Heskestad's flame height, and no tilt in still air, more in a stronger breeze", () => {
  assert.ok(Math.abs(heskestad(1000, 1) - (0.235 * Math.pow(1000, 0.4) - 1.02)) < 1e-12);
  assert.equal(heskestad(1, 1), 0);
  assert.equal(flameTilt(40, 0.5, 0), 0);
  assert.ok(flameTilt(40, 0.5, 3) > flameTilt(40, 0.5, 1));
  assert.equal(preignition(0), 250);
});

test('view factors: a cylinder at the middle of a sphere of patches sees all of it once', () => {
  // each patch stands as a thin cylinder broadside to the centre, its projected area the patch's area
  let sum = 0; const R = 2, n = 120;
  for (let i = 0; i < n; i++) for (let j = 0; j < 2 * n; j++) {
    const th = (i + 0.5) * Math.PI / n, ph = (j + 0.5) * Math.PI / n, e = [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)];
    const dA = R * R * Math.sin(th) * (Math.PI / n) * (Math.PI / n);
    const perp = Math.abs(e[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], d = perp[0] * e[0] + perp[1] * e[1] + perp[2] * e[2], a = [perp[0] - d * e[0], perp[1] - d * e[1], perp[2] - d * e[2]], l = Math.hypot(...a);
    sum += cylinderView(0.1, [0, 1, 0], dA / 2, 1, a.map(v => v / l), e, R);
  }
  assert.ok(Math.abs(sum - 1) < 0.01, `sum ${sum}`);
});

test('a convection coefficient: a thin stick takes heat faster than a log, and a breeze faster than still air', () => {
  assert.ok(hCylinder(1, 0.01, 600, 1000) > hCylinder(1, 0.1, 600, 1000));
  assert.ok(hCylinder(2, 0.05, 600, 1000) > hCylinder(0, 0.05, 600, 1000));
});

test('blackbody colours: red at 1000 K, warmer and whiter as it heats; efficacy rises steeply', () => {
  const a = blackbody(1000).rgb, b = blackbody(1500).rgb, c = blackbody(3000).rgb;
  assert.equal(Math.max(...a), 1);
  assert.ok(a[1] < b[1] && b[1] < c[1] && a[2] <= b[2] && b[2] < c[2]);
  assert.ok(blackbody(1300).efficacy > 10 * blackbody(1000).efficacy);
});

test('drying: wet wood under a flux holds at the boil until its water is gone, then heats on', () => {
  const f = createCampfire({ fuel: [{ id: 'w', type: 'stick', length: 0.3, diameter: 0.02, tPlace: 0, moisture: 0.4, pose: lying([0, 0.3, 0]) }], exposure: { flux: 25, flames: false } });
  const s = 1; let held = 0;
  for (let k = 0; k < 400; k++) { f.step(); if (Math.abs(f.F.Ts[s] - 373) < 0.5 && f.F.mWs[s] > 0) held++; }
  assert.ok(held > 20, `held at 373 K for ${held} steps`);
  f.advance(200);
  assert.ok(f.F.mWs[s] === 0 && f.F.Ts[s] > 450, `dry and hotter: ${f.F.Ts[s]}`);
});

test('thin wood catches before thick in the same exposure, and chars through sooner', () => {
  const f = createCampfire({ fuel: [
    { id: 'thin', type: 'kindling', length: 0.3, diameter: 0.009, tPlace: 0, pose: lying([0, 0.3, 0]) },
    { id: 'thick', type: 'log', length: 0.3, diameter: 0.1, tPlace: 0, pose: lying([0, 0.3, 1]) },
  ], exposure: { flux: 40, flames: false } });
  const charStart = { thin: Infinity, thick: Infinity };
  for (let k = 0; k < 3000; k++) { f.step(); for (const p of f.pieces) { const s = p.segs[1]; if (charStart[p.id] === Infinity && f.F.rv[s] < f.F.r0[s]) charStart[p.id] = f.t; } }
  assert.ok(charStart.thin < charStart.thick, JSON.stringify(charStart));
  const thin = f.pieces.find(p => p.id === 'thin'), thick = f.pieces.find(p => p.id === 'thick');
  const frac = p => p.segs.reduce((a, s) => a + (f.F.alive[s] ? f.F.mV[s] : 0), 0) / p.mass0;
  assert.ok(frac(thin) < frac(thick), `${frac(thin)} < ${frac(thick)}`);
});

test('the bookkeeping: heat is what burned times its heat of combustion; mass is kept; the same seed gives the same fire', () => {
  const fuel = [{ id: 't', type: 'tinder', length: 0.15, diameter: 0.09, tPlace: 0, pose: lying([0, 0.045, 0]) }];
  for (let k = 0; k < 6; k++) { const a = Math.PI * 2 * k / 6, u = [Math.cos(a) * -0.4, 0.92, Math.sin(a) * -0.4], l = Math.hypot(...u); const c = [0.12 * Math.cos(a) + u[0] / l * 0.15, 0.15, 0.12 * Math.sin(a) + u[2] / l * 0.15];
    const w = 1 + u[1] / l, cr = [u[2] / l, 0, -u[0] / l], n = Math.hypot(...cr, w); fuel.push({ id: `k${k}`, type: 'kindling', length: 0.3, diameter: 0.009, tPlace: 1, pose: { pos: c, quat: [cr[0] / n, 0, cr[2] / n, w / n] } }); }
  const run = () => runCampfire({ fuel, ignition: { t: 3, point: [0.07, 0.045, 0] }, seed: 4 }, { until: 150, every: 1 });
  const a = run(), b = run(), T = a.totals;
  assert.ok(T.energy > 0);
  assert.ok(Math.abs(T.energy / (T.volatilesBurned * 14e6 + T.charBurned * 30e6) - 1) < 1e-9);
  assert.deepEqual(a.totals, b.totals);
  assert.deepEqual(a.events.length, b.events.length);
  const m0 = a.pieces.filter(p => p.parent < 0).reduce((s, p) => s + p.mass0, 0), F = a.fire.F, bed = a.fire.bed;
  let left = bed.mC + bed.mV + bed.mAsh; for (let i = 0; i < a.S; i++) if (F.alive[i]) left += F.mV[i] + F.mC[i] + F.mAsh[i];
  assert.ok(Math.abs((left + T.dryLost) / m0 - 1) < 1e-6, `${left + T.dryLost} vs ${m0}`);
  // mass only goes down, piece by piece, frame by frame
  for (let s = 0; s < a.S; s++) { let last = Infinity; for (let fr = 0; fr < a.frames; fr++) { const m = a.fields.mass[fr * a.S + s]; if (m > 0) { assert.ok(m <= last + 1e-5); last = m; } } }
});

test('logs warm each other: a log among burning neighbours takes in their radiation, which a log alone does not', () => {
  const lit = ids => ids.map((id, k) => ({ id, type: 'log', length: 0.4, diameter: 0.1, tPlace: 0, pose: lying([0, 0.05, (k - (ids.length - 1) / 2) * 0.11]) }));
  const run = n => { const f = createCampfire({ fuel: lit(['a', 'b', 'c'].slice(0, n)), burner: { hrr: 25, diameter: 0.4, at: [0, 0, 0] } }); f.advance(300); const mid = f.pieces[(n - 1) / 2].segs[2]; return { q: f.F.qPieces[mid], T: f.F.Ts[mid] }; };
  const one = run(1), three = run(3);
  assert.ok(three.q > one.q + 5000, `radiation from neighbours: alone ${one.q.toFixed(0)}, among two ${three.q.toFixed(0)} W/m^2`);
});

test('heat at a point falls with distance from the fire, and a hot dog nearer it roasts faster', () => {
  const f = createCampfire({ burner: { hrr: 60, diameter: 0.4, at: [0, 0, 0] }, bed: { mass: 0.5, T: 1200 } });
  f.advance(2);
  const q = d => f.heatAt([d, 0.25, 0]).radiation;
  assert.ok(q(0.3) > q(0.6) && q(0.6) > q(1.2), `${q(0.3)} ${q(0.6)} ${q(1.2)}`);
  const heat = (t, p) => f.heatAt(p), path = x => [[0, x, 0.25, 0], [300, x, 0.25, 0]];
  const near = roastHotdog({ heat, path: path(0.3) }), far = roastHotdog({ heat, path: path(0.6) });
  const end = r => r[r.length - 1];
  assert.ok(end(near)[1] > end(far)[1] + 10 && end(near)[3] >= end(far)[3], `skin ${end(near)[1]} vs ${end(far)[1]} K, browning ${end(near)[3]} vs ${end(far)[3]}`);
  assert.ok(near.some(r => Math.abs(r[1] - 373) < 1 && r[0] > 5), 'its wet skin holds at the boil a while');
});

test('solids: a piece that falls against one rests on it and against its edge, not in it; without it the piece goes through; solids nowhere near change nothing', () => {
  // a block standing on flat ground: 6 cm tall, its near face at x = 0.2; a stick held in the air, a third of it over the
  // block, let go (nothing under it: it falls at once)
  const H = 0.06, X0 = 0.2, r = 0.01;
  const block = (x, z) => (x >= X0 && x <= 0.6 && Math.abs(z) <= 0.3 ? H : -Infinity);
  const stick = () => [{ id: 's', type: 'stick', length: 0.3, diameter: 2 * r, tPlace: 0, pose: lying([0.12, 0.3, 0]) }];
  const axisOf = f => { const p = f.pieces[0], q = p.quat, h = (p.y1 - p.y0) / 2, [x, y, z, w] = q;
    const a = [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)];
    return Array.from({ length: 101 }, (_, i) => { const u = (i / 100 - 0.5) * 2 * h; return [p.pos[0] + a[0] * u, p.pos[1] + a[1] * u, p.pos[2] + a[2] * u]; }); };
  // (how far a point on the axis is from the block: outside it, positive)
  const clear = ([x, y, z]) => { const dx = Math.max(X0 - x, 0, x - 0.6), dy = Math.max(y - H, 0), dz = Math.max(Math.abs(z) - 0.3, 0); const out = Math.hypot(dx, dy, dz); return out > 0 ? out : -Math.min(x - X0, H - y); };
  const run = solids => { const f = createCampfire({ fuel: stick(), seed: 3, ...(solids ? { solids } : {}) }); f.advance(6); return f; };
  const free = run(null), held = run(block);
  assert.ok(free.pieces[0].poses.length > 1 && held.pieces[0].poses.length > 1, 'both fell');
  // (without the block's solid the stick lies flat on the ground, through the block)
  assert.ok(Math.min(...axisOf(free).map(clear)) < -0.03, `went through: ${Math.min(...axisOf(free).map(clear))}`);
  // (with it: nowhere closer to the block than its own radius, less a millimetre and a half for the sampled ball)
  const pts = axisOf(held), cl = Math.min(...pts.map(clear));
  assert.ok(cl >= r - 0.0015, `clear of the block by ${cl}`);
  // (and resting, not hanging: it touches the block, and its other end lies on the ground)
  assert.ok(cl <= r + 0.004, `touches the block: ${cl}`);
  const low = pts.reduce((a, p) => (p[1] < a[1] ? p : a));
  assert.ok(low[1] <= r + 0.003 && low[0] < X0, `its low end on the ground: ${low}`);
  // a solid nowhere near the fire changes nothing
  const far = run((x, z) => (x > 5 ? 1 : -Infinity));
  assert.deepEqual(far.pieces[0].poses, free.pieces[0].poses);
  assert.throws(() => createCampfire({ fuel: stick(), solids: 3 }), /solids must be a function/);
});

// Where a falling piece lies on the solids was found by trying every pair of its samples and checking every sample against
// each pair's line: cubic in the samples, and a long thin piece over a solid has some 1,700 (a 5 m stick 6 mm across), so a
// fall took seconds (and up to 26 such searches as it slid back). restLine reads the check from the samples' upper hull
// and picks the same pair, to the bit: here against that plain search, on samples shaped as solids make them and on
// awkward ones (all level, on a slope, a cap, a cup, ties, points 1e-6 over a line, near-equal us).
const plainRestLine = (xs, ys) => {
  const N = xs.length; let best = null;
  for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) {
    if (Math.abs(xs[j] - xs[i]) < 1e-9) continue;
    const m = (ys[j] - ys[i]) / (xs[j] - xs[i]), c = ys[i] - m * xs[i];
    if (Math.abs(m) > 0.9) continue;
    let ok = true; for (let k = 0; k < N; k++) if (c + m * xs[k] < ys[k] - 1e-6) { ok = false; break; }
    if (ok && (!best || c < best.c)) best = { c, m };
  }
  return best;
};
test('restLine: the same line as the plain search over every pair, in about the square of the samples', async () => {
  const { restLine } = await import('../../src/solvers/campfire.js');
  let s = 12345; const rnd = () => { s = (s * 1103515245 + 12345) >>> 0; return s / 4294967296; };
  // (samples as lineAt makes them: seven along the piece, then fine ones over the solids, out to its ends)
  const piece = (L, n, top, bed = () => 0) => { const xs = [], ys = []; for (let k = 0; k < 7; k++) { const u = (k / 6 - 0.5) * L * 0.92; xs.push(u); ys.push(Math.max(bed(u), top(u))); } for (let k = 0; k <= n; k++) { const u = -L / 2 + L * k / n, y = top(u); if (y > bed(u)) { xs.push(u); ys.push(y); } } return [xs, ys]; };
  const cases = [
    piece(5, 300, () => 0.4), piece(5, 300, u => 0.4 + 0.3 * u), piece(5, 300, u => 0.4 + 1.3 * u), piece(3, 250, u => 0.2 - 0.1 * u * u),
    piece(3, 250, u => 0.05 * u * u), piece(2, 200, u => (u < -0.3 ? 0.4 : -Infinity), () => 0.003), piece(2, 200, u => (u > 0.1 && u < 0.5 ? 0.2 : -Infinity)),
    piece(1.2, 150, u => 0.06 * Math.abs(Math.sin(5 * u)) + 0.01), piece(0.6, 120, u => (Math.abs(u) < 0.2 ? 0.05 : 0.04)),
    [[0, 1, 2, 3], [0, 1e-6, 0, 2e-6]], [[0, 1, 2], [0, 0.5 + 1e-6, 1]], [[0, 0, 1, 1e-17, 2], [0, 0.2, 0.1, 0.3, 0]], [[0], [1]], [[], []],
    [[0, 1, 2, 3], [5, 5, 5, 5]], [[0, 1e-10, 2], [0, 1, 0]],
  ];
  for (let r = 0; r < 300; r++) { const n = 2 + Math.floor(rnd() * 40), xs = [], ys = []; for (let k = 0; k < n; k++) { xs.push(Math.round((rnd() - 0.5) * 8 * (r % 3 ? 1 : 64)) / (r % 3 ? 4 : 256)); ys.push(r % 4 ? rnd() * 0.5 : Math.round(rnd() * 4) / 8 + (rnd() < 0.3 ? 1e-6 : 0)); } cases.push([xs, ys]); }
  for (const [xs, ys] of cases) {
    const want = plainRestLine(xs, ys), got = restLine(xs, ys);
    if (want === null) { assert.equal(got, null); continue; }
    assert.ok(got && Object.is(got.c, want.c) && Object.is(got.m, want.m), `${JSON.stringify(got)} vs ${JSON.stringify(want)} over ${xs.length} samples`);
  }
  // (points looked at: the plain search looks at every point for every pair that passes, some N^3 / 2 over a level solid)
  for (const top of [() => 0.4, u => 0.2 - 0.1 * u * u, u => 0.05 * u * u, u => 0.4 + 0.3 * u]) {
    const [xs, ys] = piece(5, 1667, top), tally = { looks: 0 }, N = xs.length;
    restLine(xs, ys, tally);
    assert.ok(tally.looks <= 4 * N * N, `${tally.looks} looks for ${N} samples`);
  }
});

test('solids: a long thin piece falling onto a solid lies as before, and an op\'s count is told its samples', () => {
  const work = () => { let t = 0; return { add(n) { t += n; }, get total() { return t; } }; };
  const fire = (solids, w) => { const f = createCampfire({ fuel: [{ id: 's', type: 'stick', length: 5, diameter: 0.006, tPlace: 0, pose: lying([0.5, 1, 0]) }], solids, seed: 2, ...(w ? { work: w } : {}) }); f.advance(4); return f; };
  const a = work(), b = work(), on = fire(() => 0.4, a), off = fire((x, z) => (x > 50 ? 0.4 : -Infinity), b);
  assert.equal(on.pieces[0].poses.length, 2, 'it fell');
  assert.ok(Math.abs(on.pieces[0].pos[1] - 0.403) < 1e-9, `on the solid: ${on.pieces[0].pos[1]}`);
  // (its 1,675 samples squared, the seven along it and the fine ones over the solid, told once for its one search)
  assert.ok(a.total - b.total >= 1675 ** 2 - 49, `${a.total - b.total} more for the solid`);
});

// Two samples at nearly one u (a few units in the last place apart) make an edge of the hull far steeper or shallower
// than its neighbours. The hull was built by one test (a cross product) and its slopes by another (each edge's own), and
// for such an edge the two disagreed: the slopes stopped falling, the search for the corner a line touches landed on the
// wrong side, a far corner went unchecked, and a line 5.8 cm under a sample was taken. The slopes now come from the edges
// the hull keeps and fall strictly by construction.
test('restLine: a near-duplicate pair at a peak hides no corner (the line is the plain search\'s)', async () => {
  const { restLine } = await import('../../src/solvers/campfire.js');
  const us = [-1.75, -0.75, 0.25, 0.25 + 5 * 2 ** -54, 1.25], ys = [1e-6, 0.721, 1.5 + 1e-6, 1.5 + 1e-6 + 2 ** -52, 1e-6];
  const want = plainRestLine(us, ys), got = restLine(us, ys);
  assert.ok(want && got && Object.is(got.c, want.c) && Object.is(got.m, want.m), `${JSON.stringify(got)} vs ${JSON.stringify(want)}`);
  for (let k = 0; k < us.length; k++) assert.ok(!(got.c + got.m * us[k] < ys[k] - 1e-6), `sample ${k} over the line`);
});

// Thousands of seeded cases built to break the hull's reading: near-duplicate us (a few ulps apart, or equal), points at
// one u, the repro's shape with random sizes, slopes at +-0.9, straight runs, ties, points 1e-6 over a line, tiny and large
// scales and points past an eighth of the largest double (which go to the plain search). Each the plain search's line, to
// the bit.
test('restLine: near-duplicate samples, straight runs, extreme slopes and scales: the plain search\'s line, to the bit', async () => {
  const { restLine } = await import('../../src/solvers/campfire.js');
  let s = 20261215; const rnd = () => { s = (s * 1103515245 + 12345) >>> 0; return s / 4294967296; };
  const F = new Float64Array(1), B = new BigInt64Array(F.buffer);
  const ulps = (x, n) => { F[0] = x; B[0] += BigInt(n); return F[0]; };   // (x moved n units in its last place)
  const same = (xs, ys) => { const a = plainRestLine(xs, ys), b = restLine(xs, ys); return (a === null && b === null) || (a && b && Object.is(a.c, b.c) && Object.is(a.m, b.m)); };
  let cases = 0; const bad = [];
  // the repro's shape: a far corner L, a point under the chord L-P, a peak P with its twin a few ulps on, a far point R
  for (let r = 0; r < 3000; r++) {
    const sc = [1, 4, 0.25, 16, 1 / 16, 1024][r % 6];
    const u0 = (0.05 + rnd()) * sc, h = (0.5 + 2 * rnd()) * sc, dL = (1 + 2 * rnd()) * sc, sL = 0.5 + 0.38 * rnd(), yL = h - sL * dL;
    const xs = [u0 - dL, u0 - dL / 2, u0, ulps(u0, 1 + Math.floor(rnd() * 8)), u0 + (0.5 + rnd()) * sc];
    const ys = [yL + 1e-6, yL + 1e-6 + sL * dL / 2 * (0.9 + 0.09 * rnd()), h + 1e-6, ulps(h + 1e-6, Math.floor(rnd() * 7) - 2), h - 1.4 * sc + 1e-6];
    cases++; if (!same(xs, ys)) bad.push(['peak', r]);
  }
  // general: scattered, on a slope of +-0.9, straight runs, caps, ties, peaks; each point perhaps with a near twin
  for (let r = 0; r < 4000; r++) {
    const sc = [1, 1, 1e-3, 1e3, 1e6, 1e-6, 1e12, 1e300, 2e307][r % 9], N = 3 + Math.floor(rnd() * 20), kind = r % 6, xs = [], ys = [];
    for (let k = 0; k < N; k++) {
      const u = Math.round((rnd() - 0.5) * 16) / 4 * sc, w = u / sc;
      const y = sc * [rnd(), 0.3 + (r % 2 ? 0.9 : -0.9) * w, 0.5 + 0.4 * w, 1 - 0.05 * w * w, Math.round(rnd() * 4) / 4, 1.5 - Math.abs(w) * (0.6 + 0.6 * rnd())][kind];
      xs.push(u); ys.push(y);
      const d = rnd();
      if (d < 0.35 && u !== 0) { xs.push(ulps(u, (1 + Math.floor(rnd() * 8)) * (rnd() < 0.5 ? 1 : -1))); ys.push(y === 0 ? 1e-300 : ulps(y, Math.floor(rnd() * 9) - 4)); }
      else if (d < 0.5) { xs.push(u); ys.push(y + (rnd() - 0.5) * 1e-6 * sc); }
      else if (d < 0.6) { xs.push(u + 5e-10 * sc); ys.push(y + 1e-6); }
    }
    for (let k = xs.length - 1; k > 0; k--) { const j = Math.floor(rnd() * (k + 1)); [xs[k], xs[j]] = [xs[j], xs[k]]; [ys[k], ys[j]] = [ys[j], ys[k]]; }
    cases++; if (!same(xs, ys)) bad.push([kind, r]);
  }
  assert.equal(cases, 7000);
  assert.deepEqual(bad, [], `${bad.length} of ${cases} differ: ${JSON.stringify(bad.slice(0, 5))}`);
});

test('a breath from a mouth: the fire burns on as under a steady stream; each out-breath heats the glowing char it reaches, more downstream of where it strikes, and leans the flames away', () => {
  // two sticks glowing over a small burner (the ring elsewhere): one downstream of the point blown at, one beside it
  const stick = (id, pos, axis) => ({ id, type: 'stick', length: 0.15, diameter: 0.02, tPlace: 0, pose: lying(pos, axis) });
  const mk = mouth => createCampfire({ fuel: [stick('on', [0.05, 0.03, 0], 'z'), stick('off', [0, 0.03, 0.07], 'x')], burner: { hrr: 6, diameter: 0.2, at: [0, 0, 0] }, ring: { centre: [5, 0, 5], innerRadius: 0.45 },
    blow: [[200, 204, [0, 0.03, 0], 2, ...(mouth ? [mouth] : [])]] });
  const a = mk([-0.3, 0.1, 0]), b = mk(null);
  const seg = (f, id, at) => { const p = f.pieces.find(q => q.id === id); let best = -1, bd = Infinity; for (const s of p.segs) { const d = Math.hypot(f.F.cx[s] - at[0], f.F.cz[s] - at[2]); if (d < bd) { bd = d; best = s; } } return best; };
  a.advance(200.6); b.advance(200.6);
  const inBlow = a.series().blow;
  a.advance(202.6); b.advance(202.6);
  const sOn = seg(a, 'on', [0.05, 0, 0]), sOff = seg(a, 'off', [0, 0, 0.07]);
  assert.ok(a.F.mdotOx[sOn] > 0, 'the stick glows (its char burns)');
  assert.equal(inBlow, 0, 'no jet in the in-breath');
  assert.ok(a.F.dTb[sOn] > 20, `an out-breath heats the char it reaches (at its height): ${a.F.dTb[sOn].toFixed(1)} K`);
  assert.ok(a.F.dTb[sOn] > a.F.dTb[sOff], `downstream of where it strikes more than beside: ${a.F.dTb[sOn].toFixed(1)} vs ${a.F.dTb[sOff].toFixed(1)} K`);
  assert.ok(a.series().blow > 0.5 && a.series().blowDir[0] > 0.9, 'its jet reaches the fire from the mouth, running +x');
  // (the fire's own course is the steady stream's: the breaths add their response on top)
  assert.deepEqual(Array.from(a.F.Ts.subarray(0, a.S)), Array.from(b.F.Ts.subarray(0, b.S)));
});
