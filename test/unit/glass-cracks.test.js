// glass: soda-lime glass breaking as it is measured to. The crack front runs at the terminal crack speed (1,510 m/s,
// Schardin et al. 1954; 1,460-1,600 m/s across six studies in Quinn, NIST SP 960-16e2, 2016, Table 5.1) and no faster;
// the radial cracks number what Vandenberghe, Vermorel and Villermaux measured (PRL 110, 174302, 2013: 11 on 0.15 mm glass
// struck at 10.1 m/s; n growing as V^1/2); the Hertzian cone leaves the struck face at 22.5-27.5 degrees slowly (Quinn
// section 6.7.5) and 50-60 degrees at 250 m/s (Knight, Swain and Chaudhri 1977); fully tempered glass breaks finely
// enough for EN 12150-1 (at least 40 particles in a 50 x 50 mm square) and ANSI Z97.1-2015 (the ten largest no heavier than
// 6,452 mm^2 of the pane), its count growing as the fourth power of the stored stress (Barsom 1968); laminated glass holds
// UN ECE R43's 2.26 kg ball dropped 4 m and EN 356 P2A's 4.11 kg ball dropped 3 m (6.8 mm laminate is rated P2A), and a
// 0.51 kg ball at 55 m/s (770 J) tears through; every piece's momentum is what the ball lost.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { annealedFracture, temperedFracture, radialCrackCount, coneAngle, crackSpeed, en12150Count, z97Largest, SODA_LIME } from '../../src/solvers/glass-cracks.js';
import { createShards, launchAnnealed, launchTempered } from '../../src/solvers/glass-shards.js';
import { createLaminate } from '../../src/solvers/glass-laminate.js';

const frame = { origin: [1.2, 1.3, 0], U: [0, 0, -1], V: [0, 1, 0], N: [1, 0, 0] };
const ball = speed => ({ v: [speed, 0, 0], mass: 0.5138, radius: 0.025 });

test('the crack front runs at the terminal crack speed of soda-lime glass, never faster', () => {
  const fr = annealedFracture({ width: 0.5, height: 0.5, thickness: 0.004, speed: 60, seed: 1 });
  assert.ok(fr.stats.vMax <= SODA_LIME.vT + 1e-9, `fastest tip ${fr.stats.vMax}`);
  assert.ok(Math.abs(fr.stats.frontSpeed - 1510) / 1510 < 0.02, `front ${fr.stats.frontSpeed} m/s`);
  // Freund's speed: none below K_Ic, the terminal speed reached by 1.5 K_Ic
  assert.equal(crackSpeed(0.7e6), 0);
  assert.equal(crackSpeed(1.5 * SODA_LIME.KIc), SODA_LIME.vT);
});

test('the radial cracks number what was measured on struck glass, growing as the square root of the speed', () => {
  // Vandenberghe et al. 2013: glass slides 0.15 mm thick (Y = 61 GPa, rho = 2380), 80 mm across, 11 cracks at 10.1 m/s
  const glass = { E: 61e9, nu: 0.22, rho: 2380 };
  const fr = annealedFracture({ width: 0.08, height: 0.08, thickness: 0.15e-3, speed: 10.1, glass, seed: 2, tEnd: 2e-4 });
  assert.ok(Math.abs(fr.N0 - 11) <= 1, `${fr.N0} radial cracks`);
  const n10 = radialCrackCount({ thickness: 0.15e-3, speed: 10, glass }), n40 = radialCrackCount({ thickness: 0.15e-3, speed: 40, glass });
  assert.ok(Math.abs(n40 / n10 - 2) < 0.01, `n(40) / n(10) = ${n40 / n10}`);
  // a 0.5 m pane: the frozen star as the law says; the cracks that run on beyond it a little fewer (they shield
  // each other)
  const g = annealedFracture({ width: 0.5, height: 0.5, thickness: 0.004, speed: 60, seed: 1 });
  const far = g.cracks.filter(c => c.kind !== 'ring' && c.reach > 2 * g.rCore).length;
  assert.ok(Math.abs(g.N0 - g.nLaw) < 1, `${g.N0} vs ${g.nLaw}`);
  assert.ok(far > 0.6 * g.nLaw && far < 1.1 * g.nLaw, `${far} run past 2 r_f (law ${g.nLaw})`);
});

test('the Hertzian cone leaves the struck face at the measured angle', () => {
  const angleOf = speed => { const fr = annealedFracture({ width: 0.2, height: 0.2, thickness: 0.004, speed, seed: 3, tEnd: 1e-4 }); return Math.atan2(fr.thickness, fr.cone.back - fr.cone.front) * 180 / Math.PI; };
  const slow = angleOf(2), fast = angleOf(250);
  assert.ok(slow >= 22.5 && slow <= 27.5, `slow cone ${slow} degrees`);
  assert.ok(fast >= 50 && fast <= 60, `fast cone ${fast} degrees`);
  assert.ok(Math.abs(angleOf(60) - coneAngle(60)) < 1e-6);
});

test('fully tempered glass breaks as finely as EN 12150-1 and ANSI Z97.1 require, its count as the stress to the fourth', () => {
  const T = temperedFracture({ width: 0.5, height: 0.5, thickness: 0.006, surface: 100e6, seed: 3 });
  const en = en12150Count(T.cells, { width: 0.5, height: 0.5, impact: [0, 0] });
  assert.ok(en.count >= 40, `${en.count} in the coarsest 50 x 50 mm square`);
  const z = z97Largest(T.cells, { thickness: 0.006 });
  assert.ok(z.mass <= z.limit, `ten largest ${z.mass} kg, limit ${z.limit}`);
  // the cells tile the pane
  assert.ok(Math.abs(T.cells.reduce((a, c) => a + c.area, 0) - 0.25) < 1e-9);
  // the front frees the furthest fragment at its measured speed (Nielsen et al. 2009: 1,466 m/s)
  const last = Math.max(...T.cells.map(c => c.t)), corner = Math.hypot(0.25, 0.25) / 1466;
  assert.ok(Math.abs(last - corner) / corner < 0.03, `last fragment free at ${last} s`);
  // at ASTM C1048's least surface compression for fully tempered glass (69 MPa) the fragments are coarser, by the fourth
  // power of the stress (Barsom 1968)
  const L = temperedFracture({ width: 0.5, height: 0.5, thickness: 0.006, surface: 69e6, seed: 3 });
  const ratio = T.cells.length / L.cells.length;
  assert.ok(Math.abs(ratio / (100 / 69) ** 4 - 1) < 0.1, `count ratio ${ratio}`);
});

test('every piece carries what the ball lost, and keeps it in flight until gravity and the floor act', () => {
  for (const kind of ['annealed', 'tempered']) {
    const b = { ...ball(58), v: [58, 1.2, 0.1] };
    const fr = kind === 'annealed' ? annealedFracture({ width: 0.5, height: 0.5, thickness: 0.004, speed: 58, seed: 4 }) : temperedFracture({ width: 0.5, height: 0.5, thickness: 0.006, seed: 4 });
    const L = kind === 'annealed' ? launchAnnealed(fr, { frame, ball: b }) : launchTempered(fr, { frame, ball: b });
    const lost = b.v.map((x, k) => (x - L.ball[k]) * b.mass);
    const carried = [0, 0, 0]; for (const p of L.pieces) if (!p.held) for (let k = 0; k < 3; k++) carried[k] += p.m * p.v[k];
    assert.ok(Math.hypot(...lost.map((x, k) => x - carried[k])) < 1e-9 * b.mass * 58, `${kind}: ${lost} vs ${carried}`);
    assert.ok(L.ball[0] / b.v[0] > 0.85 && L.ball[0] / b.v[0] < 1, `${kind} keeps ${L.ball[0] / b.v[0]} of its speed`);
    // in flight the pieces keep it, less gravity's pull (2 ms: none has reached the floor 1.3 m below)
    const S = createShards({ pieces: L.pieces, frame, thickness: fr.thickness ?? 0.006 });
    S.step(0.002);
    const M = S.momentum(), want = [0, 0, 0];
    for (const pc of S.pieces) { if (pc.held || pc.release > 0.002) continue; const src = L.pieces[pc.id]; for (let k = 0; k < 3; k++) want[k] += pc.mass * src.v[k]; want[1] -= pc.mass * 9.81 * (0.002 - pc.release); }
    assert.ok(Math.hypot(...M.map((x, k) => x - want[k])) < 1e-9, `${kind} in flight: ${M} vs ${want}`);
  }
});

test('a shard that strikes the floor hard snaps; one that lands gently does not', () => {
  // a 100 x 20 mm sliver of 4 mm glass dropped flat-ish from 1.3 m (5 m/s) and from 5 cm (1 m/s)
  const sliver = [-0.05, -0.01, 0.05, -0.01, 0.05, 0.01, -0.05, 0.01];
  const drop = h => {
    const f = { origin: [0, h, 0], U: [1, 0, 0], V: [0, 0.2, 0.98], N: [0, -0.98, 0.2] };
    const n = Math.hypot(...f.V); f.V = f.V.map(x => x / n); const m = Math.hypot(...f.N); f.N = f.N.map(x => x / m);
    const S = createShards({ pieces: [{ front: sliver, back: sliver, t: 0, v: [0, 0, 0], w: [0, 0, 0] }], frame: f, thickness: 0.004, record: true });
    S.step(1.2);
    return S.allEvents.filter(e => e.kind === 'split').length;
  };
  assert.ok(drop(1.3) >= 1, 'from 1.3 m it breaks');
  assert.equal(drop(0.05), 0, 'from 5 cm it does not');
});

test('laminated glass holds the standards\' balls and tears under a fast one', () => {
  const strike = ({ W, H, mass, R, v, spacing = 0.01, T = 0.06 }) => {
    const f = { origin: [0, 1.5, 0], U: [0, 0, -1], V: [0, 1, 0], N: [1, 0, 0] };
    const L = createLaminate({ width: W, height: H, frame: f, impact: [0, 0], ball: { p: [-R - 0.004, 1.5, 0], v: [v, 0, 0], mass, radius: R }, spacing });
    for (let t = 0; t < T; t += 0.002) L.step(0.002);
    return L;
  };
  const r43 = strike({ W: 0.3, H: 0.3, mass: 2.26, R: 0.041, v: Math.sqrt(2 * 9.81 * 4) });
  assert.ok(!r43.torn && r43.held, 'R43: the 2.26 kg ball from 4 m is held');
  const p2a = strike({ W: 1.1, H: 0.9, mass: 4.11, R: 0.05, v: Math.sqrt(2 * 9.81 * 3), spacing: 0.025, T: 0.08 });
  assert.ok(!p2a.torn && p2a.held, 'EN 356 P2A: the 4.11 kg ball from 3 m is held');
  const g = strike({ W: 0.5, H: 0.5, mass: 0.5138, R: 0.025, v: 55, T: 0.02 });
  assert.ok(g.torn && g.through, 'a 0.51 kg ball at 55 m/s tears through');
  // what the ball lost is what it pushed into the sheet
  const lost = [55 - g.ball.vThrough[0], -g.ball.vThrough[1] - 9.81 * g.ball.tThrough, -g.ball.vThrough[2]].map(x => x * 0.5138), J = g.ball.impulseThrough;
  assert.ok(Math.hypot(...lost.map((x, k) => x - J[k])) < 1e-6, `${lost} vs ${J}`);
});

test('a shard flying toward either bound is there until it reaches it, and not after', () => {
  const chip = [-0.01, -0.01, 0.01, -0.01, 0.01, 0.01, -0.01, 0.01], f = { origin: [0, 5, 0], U: [0, 0, -1], V: [0, 1, 0], N: [1, 0, 0] };
  for (const way of [1, -1]) {
    // (10 m/s over 0.5 m: there at 50 ms)
    const S = createShards({ pieces: [{ front: chip, back: chip, t: 0, v: [10 * way, 0, 0], w: [0, 0, 0] }], frame: f, thickness: 0.004, bounds: [-0.5, 0.5] });
    S.step(0.04); assert.equal(S.pieces[0].died, Infinity, `${way > 0 ? 'right' : 'left'}: gone at ${S.pieces[0].died} s, 10 cm short of the bound`);
    S.step(0.02); assert.ok(Math.abs(S.pieces[0].died - 0.05) < 0.002, `${way > 0 ? 'right' : 'left'}: gone at ${S.pieces[0].died} s`);
  }
});

test('a shard sliding toward either bound is there when its slide takes it there', () => {
  const chip = [-0.01, -0.01, 0.01, -0.01, 0.01, 0.01, -0.01, 0.01], f = { origin: [0, 0.03, 0], U: [1, 0, 0], V: [0, 0, 1], N: [0, -1, 0] };
  const reach = way => {
    // (3 m/s from 3 cm up: down within 0.3 m, then a slide of a metre or so: the bound is 0.6 m off)
    const S = createShards({ pieces: [{ front: chip, back: chip, t: 0, v: [3 * way, 0, 0], w: [0, 0, 0] }], frame: f, thickness: 0.004, bounds: [-0.6, 0.6], record: true });
    for (let k = 0; k < 400 && S.pieces[0].died === Infinity; k++) S.step(0.0025);
    return S.pieces[0].died;
  };
  const right = reach(1), left = reach(-1);
  assert.ok(right > 0.2 && right < 0.5, `right: there at ${right} s`);
  assert.ok(Math.abs(left - right) < 1e-3, `left: there at ${left} s, right at ${right} s`);
});

test('a long shard\'s axis runs along it however it lies in the pane', () => {
  for (const a of [0, 22.5, 45, 90, 135, 160]) {
    const c = Math.cos(a * Math.PI / 180), s = Math.sin(a * Math.PI / 180), P = [[-0.05, -0.01], [0.05, -0.01], [0.05, 0.01], [-0.05, 0.01]].flatMap(([x, y]) => [x * c - y * s, x * s + y * c]);
    const S = createShards({ pieces: [{ front: P, back: P, t: 0, v: [0, 0, 0], w: [0, 0, 0] }], frame: { origin: [0, 1, 0], U: [0, 0, -1], V: [0, 1, 0], N: [1, 0, 0] }, thickness: 0.004 });
    const x = S.pieces[0].axis;
    assert.ok(Math.abs(x[0] * c + x[1] * s) > 0.999, `at ${a} degrees: axis ${x}`);
  }
});
