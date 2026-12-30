// surfboard: Savitsky's planing surface against a published equilibrium table, the friction line, the board's shape (a
// closed mesh facing out, a shortboard's volume), the ride on a steady face (the surface carrying the board's weight across
// it, the speed reaching where the drag balances the slope's pull), the spray against linearised planing theory's jet,
// turns (rolled onto the inside rail, costing speed, skidding past the rail's grip) and leaving the water.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWindLift } from '../../src/solvers/windlift.js';
import { jetShare, savitsky, ittc57, savitskyCL0, board, boardMesh, createRide, seatOf, planeWave, solitaryWave, sweFrames, blendWaves, fieldFrames, heightWave, G, SEA, ROLL_MAX, PLANING_TRIM_MAX, PATCH, heeledLift, heeledRoot, FIN_SHARE } from '../../src/solvers/surfboard.js';

const rel = (a, b) => Math.abs(a / b - 1);

test("Savitsky: a planing hull's equilibrium trim against Sancak (2021)'s table, with its centre-of-pressure constants and with Savitsky's own", () => {
  // Sancak, E. 2021, Determination of optimum trim angles for minimum resistance in planing hulls using the Savitsky method,
  // GMO Journal of Ship and Marine Technology 220:44-58, Table 1 (a hull 17.678 m long, 26.515 m^3, LCG 8.839 m from the
  // transom, beam 4.267 m, deadrise 10 degrees) and Table 2's "standard trim" at 4 to 26 m/s (LCG = LCP; it writes the
  // centre of pressure's constants as 5.236 and 2.40).
  const trims = [1.377, 1.479, 1.620, 1.804, 2.019, 2.218, 2.334, 2.340, 2.261, 2.135, 1.991, 1.846];
  for (let i = 0; i < trims.length; i++) {
    const hull = { load: 1025 * 9.81 * 26.515, speed: 4 + 2 * i, beam: 4.267, lcg: 8.839, deadrise: 10, rho: 1025 };
    const theirs = savitsky({ ...hull, cp: [5.236, 2.40] }), own = savitsky(hull);
    assert.ok(rel(theirs.trim, trims[i]) < 0.0005, `${hull.speed} m/s: ${theirs.trim} deg, table ${trims[i]}`);
    // Savitsky's 5.21 and 2.39 move it by up to 1.2 % (at the lowest speed, where the hull barely planes)
    assert.ok(rel(own.trim, trims[i]) < 0.013, `${hull.speed} m/s (Savitsky's constants): ${own.trim} deg`);
    // its lift is the load: C_Lbeta from C_L0 with the deadrise, C_L0 from trim, lambda and Cv
    assert.ok(rel(savitskyCL0(own.trim, own.lambda, own.cv), own.cl0) < 1e-6);
    assert.ok(rel(own.cl0 - 0.0065 * 10 * own.cl0 ** 0.6, own.clb) < 1e-6);
  }
  // the drag is the pressure on the trimmed bottom plus friction, and both grow with the load
  const a = savitsky({ load: 800, speed: 7, beam: 0.42, lcg: 0.6 }), b = savitsky({ load: 1600, speed: 7, beam: 0.42, lcg: 0.6 });
  assert.ok(Math.abs(a.drag - (a.pressure + a.friction / Math.cos(a.trim * Math.PI / 180))) < 1e-9);
  assert.ok(b.trim > a.trim && b.drag > a.drag);
  // weight further forward: a longer wetted length and a flatter trim
  const fwd = savitsky({ load: 800, speed: 7, beam: 0.42, lcg: 0.75 });
  assert.ok(fwd.lambda > a.lambda && fwd.trim < a.trim);
  // out of its range it says so
  assert.equal(savitsky({ load: 800, speed: 1, beam: 0.42, lcg: 0.6 }).valid, false);
});

test('ITTC 1957: the friction line at known Reynolds numbers', () => {
  assert.ok(rel(ittc57(1e6), 0.075 / 16) < 1e-12);
  assert.ok(rel(ittc57(1e7), 0.075 / 25) < 1e-12);
});

test("the boards: a shortboard's volume, a closed mesh facing outward, the fins below the bottom", () => {
  const S = board('shortboard'), U = board('stepup');
  // a 6'2" x 19.5" x 2.5" thruster holds about 27 to 30 litres; a 6'8" step-up a few more
  assert.ok(S.volume > 0.026 && S.volume < 0.031, `shortboard ${S.volume * 1000} L`);
  assert.ok(U.volume > S.volume && U.volume < 0.036, `step-up ${U.volume * 1000} L`);
  assert.ok(Math.abs(S.halfWidth(S.wide * S.length) * 2 - S.width) < 0.002, 'the wide point is the width');
  assert.equal(S.rocker(0.42 * S.length), 0);
  assert.ok(Math.abs(S.rocker(0) - 0.05) < 1e-9 && Math.abs(S.rocker(S.length) - 0.13) < 1e-9);
  const M = boardMesh(S), P = M.positions, I = M.indices;
  // closed: every edge used twice, once each way
  const edges = new Map();
  for (let i = 0; i < I.length; i += 3) for (let k = 0; k < 3; k++) { const a = I[i + k], b = I[i + (k + 1) % 3], key = `${a},${b}`; edges.set(key, (edges.get(key) ?? 0) + 1); }
  for (const [key, n] of edges) { const [a, b] = key.split(','); assert.equal(n, 1, `edge ${key} used ${n} times`); assert.ok(edges.has(`${b},${a}`), `edge ${key} has no twin`); }
  // facing outward: the divergence theorem gives the enclosed volume as a positive number, near the board's own
  let V6 = 0;
  for (let i = 0; i < I.length; i += 3) {
    const a = I[i] * 3, b = I[i + 1] * 3, c = I[i + 2] * 3;
    V6 += P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c]);
  }
  assert.ok(V6 / 6 > 0, 'the mesh faces inward');
  assert.ok(rel(V6 / 6, S.volume) < 0.02, `mesh ${V6 / 6 * 1000} L, board ${S.volume * 1000} L`);
  // the fins hang their depth below the bottom near the tail
  const F = M.fins.positions; let lo = Infinity, zmax = 0;
  for (let i = 0; i < F.length; i += 3) { lo = Math.min(lo, F[i + 1] - S.bottomAt(F[i + 2], F[i])); zmax = Math.max(zmax, F[i + 2]); }
  assert.ok(lo < -0.105 && lo > -0.125, `fins reach ${lo} m below the bottom`); assert.ok(zmax < 0.45);
});

test('a ride down a steady face: the surface carries the weight across it, and the board speeds up until the drag balances the pull', () => {
  // a face of slope 30 degrees travelling onshore at 8 m/s, the board pointed straight down it, no air
  const th = 30 * Math.PI / 180, W = planeWave({ point: [0, 0, 0], normal: [0, Math.cos(th), Math.sin(th)], speed: 8, heading: [0, 1] });
  const R = createRide('shortboard', W, { heading: [0, -Math.sin(th), Math.cos(th)], v: [0, 0, 8], lcg: 0.6, airArea: 0 });
  for (let i = 0; i < 240 * 30; i++) R.step(1 / 240, { lcg: 0.6 });
  const S = R.state, mg = R.mass * G;
  assert.ok(rel(S.load, mg * Math.cos(th)) < 1e-3, `load ${S.load} N, m g cos ${mg * Math.cos(th)}`);
  // the speed where Savitsky's drag at that load equals m g sin(th), found here by bisection on the drag alone
  const B = board('shortboard');
  const dragAt = V => { let b = 0.4, sv; for (let k = 0; k < 2; k++) { sv = savitsky({ load: mg * Math.cos(th), speed: V, beam: b, lcg: 0.6, deadrise: B.deadrise }); b = B.beamOver(0, Math.min(Math.max(sv.lambda * b, 0.15), B.length * 0.9)); } return savitsky({ load: mg * Math.cos(th), speed: V, beam: b, lcg: 0.6, deadrise: B.deadrise }).drag; };
  let lo = 2, hi = 60; for (let k = 0; k < 60; k++) { const m = (lo + hi) / 2; if (dragAt(m) > mg * Math.sin(th)) hi = m; else lo = m; }
  assert.ok(rel(S.speed, lo) < 0.01, `speed ${S.speed} m/s, balance at ${lo}`);
  assert.equal(S.airborne, false);
  // still on the face: its signed distance stays within the board's draft
  const o = W.sample(S.t, S.p[0], S.p[1], S.p[2]);
  assert.ok(Math.abs(o.d) < 0.03);
});

test('the spray of a straight run, strip by strip: the jet linearised planing theory gives an endless flat plate (rho V pi tau^2 c / 4 across the beam)', () => {
  const flat = planeWave({ normal: [0, 1, 0] });
  const R = createRide('shortboard', flat, { heading: [0, 0, 1], v: [0, 0, 8], lcg: 0.6, airArea: 0 });
  for (let i = 0; i < 120; i++) R.step(1 / 240, { lcg: 0.6 });
  // (the spray comes off the board as it is posed: at the trim it has settled to)
  const S = R.state, jets = R.spray({ endless: true }), rate = jets.reduce((a, e) => a + e.rate, 0);
  const tau = S.trimShown * Math.PI / 180, c = S.lambda * S.beam, want = SEA.rho * S.speed * Math.PI * tau * tau * c / 4 * S.beam;
  assert.ok(rel(rate, want) < 0.05, `spray ${rate} kg/s, Wagner ${want}`);
  // the jets run forward off the board, symmetric about the stringer
  let sx = 0, sz = 0; for (const e of jets) { sx += e.rate * (e.v[0] - S.v[0]); sz += e.rate * (e.v[2] - S.v[2]); }
  assert.ok(Math.abs(sx) < 1e-6 * rate && sz > 0);
});

test("the spray takes no more than the board's push gives: its power is the swirl's share short of the pressure drag's", () => {
  // (an endless plate's pressure drag is all spray, a long narrow one's half: Helmbold's lift, an elliptic wing's induced drag)
  assert.ok(rel(jetShare(0), 0.5) < 1e-12 && jetShare(1e6) > 0.99999 && jetShare(0.5) > 0.5 && jetShare(0.5) < 0.52);
  const flat = planeWave({ normal: [0, 1, 0] }), over = [];
  for (const [v, curvature] of [[8, 0], [8, 0.2], [14, 0.45]]) {
    const R = createRide('shortboard', flat, { heading: [0, 0, 1], v: [0, 0, v], lcg: 0.6, airArea: 0 }); for (let i = 0; i < 120; i++) R.step(1 / 240, { lcg: 0.6, curvature });
    // the energy the thrown water has in the still water, a second, against the load's work on it: load x the bottom's speed into the water, over the wet bottom
    const S = R.state, jets = R.spray(), power = J => J.reduce((a, e) => a + e.rate * (e.v[0] ** 2 + e.v[1] ** 2 + e.v[2] ** 2) / 2, 0), P = R.pose(), sr = S.lambdaShown * S.beam, ch = Math.atan2(R.board.rocker(sr) - R.board.rocker(0), sr), into = -S.load * [0, 1, 2].reduce((a, k) => a + S.v[k] * (P.Y[k] * Math.cos(ch) - P.Z[k] * Math.sin(ch)), 0);
    assert.ok(jets.length > 0 && into > 0, `${jets.length} jets, ${into} W`);
    if (!curvature) assert.ok(rel(power(jets), jetShare(1 / S.lambda) * into) < 0.05, `${power(jets)} W of ${into}`);
    over.push([power(jets) / into, power(R.spray({ endless: true })) / into]);
  }
  assert.ok(over.every(o => o[0] < 0.75), `shares ${over.map(o => o[0])}`);
  assert.ok(over.some(o => o[1] > 3), `endless ${over.map(o => o[1])}`);
});

test('the spray leaves the board as it is drawn: another pose given, the jets are where that one is', () => {
  const flat = planeWave({ normal: [0, 1, 0] }), R = createRide('shortboard', flat, { heading: [0, 0, 1], v: [0, 0, 8], lcg: 0.6, airArea: 0 }); for (let i = 0; i < 120; i++) R.step(1 / 240, { lcg: 0.6 });
  const own = R.spray(), P = R.pose(); assert.deepEqual(R.spray({ pose: P }), own);
  // drawn 3 cm lower, more of the bottom is wet and its spray root lies farther up the board
  const low = R.spray({ pose: { ...P, pos: [P.pos[0], P.pos[1] - 0.03, P.pos[2]] } }), root = J => J.reduce((a, e) => a + e.root[2] * e.rate, 0) / J.reduce((a, e) => a + e.rate, 0); assert.ok(root(low) > root(own) + 0.05, `${root(low)} ${root(own)}`);
});

test('turns: rolled onto the inside rail, the turn costs speed, past the grip the board skids and throws its spray outward', () => {
  const flat = planeWave({ normal: [0, 1, 0] });
  const run = curv => { const R = createRide('shortboard', flat, { heading: [0, 0, 1], v: [0, 0, 8], lcg: 0.6, airArea: 0 }); for (let i = 0; i < 120; i++) R.step(1 / 240, { lcg: 0.6, curvature: curv }); return R; };
  const straight = run(0).state, left = run(0.2).state, right = run(-0.2).state;
  assert.ok(left.roll > 20 && rel(left.roll, -right.roll) < 1e-9, `roll ${left.roll}`);
  // the roll balances the turn: tan(roll) = side force / load is what the forces ask, and the board's roll (its inertia's
  // lag) has come to it
  assert.ok(Math.abs(Math.tan(left.rollTarget * Math.PI / 180) - left.lateral / left.load) < 1e-6);
  // lag) follows it as the turn slows (within 4 degrees, chosen)
  assert.ok(Math.abs(left.roll - left.rollTarget) < 4, `roll ${left.roll}, asked ${left.rollTarget}`);
  assert.ok(left.speed < straight.speed - 0.2, `turning ${left.speed} vs straight ${straight.speed}`);
  // the left rail down: the board's frame turned so its +x (left) side is lower
  const R = run(0.2), P = R.pose(); assert.ok(P.X[1] < -0.3, `left axis ${P.X}`);
  // a turn the rail cannot hold: the curvature's limit at high speed asks for more than the rail's grip
  const fast = createRide('shortboard', flat, { heading: [0, 0, 1], v: [0, 0, 14], lcg: 0.6, airArea: 0 });
  let skid = 0; for (let i = 0; i < 60; i++) { fast.step(1 / 240, { lcg: 0.6, curvature: 0.45 }); skid = Math.max(skid, fast.state.skid); }
  assert.ok(skid > 0 && Math.abs(fast.state.roll) <= ROLL_MAX + 1e-9, `skid ${skid}`);
  // sliding out, the spray goes to the outside of the turn (to the board's right, -x, in a left turn)
  const h = fast.state.h, n = fast.state.n, l = [n[1] * h[2] - n[2] * h[1], n[2] * h[0] - n[0] * h[2], n[0] * h[1] - n[1] * h[0]];
  let out = 0, tot = 0; for (const e of fast.spray()) { const jv = [e.v[0] - fast.state.v[0], e.v[1] - fast.state.v[1], e.v[2] - fast.state.v[2]]; out += e.rate * (jv[0] * l[0] + jv[1] * l[1] + jv[2] * l[2]); tot += e.rate; }
  assert.ok(tot > 0 && out / tot < -0.5, `spray across ${out / tot} m/s`);
});

test('off the lip: a face falling away faster than gravity lets the board fly, and it lands with a blow', () => {
  // a solitary wave's back: running over its crest fast, the board leaves the water
  const W = solitaryWave({ height: 1.5, depth: 2, heading: [0, 1], x0: 0 });
  const R = createRide('shortboard', W, { p: [0, 1.4, -1.2], heading: [0, 0, 1], v: [0, 0, W.celerity + 7], lcg: 0.6, airArea: 0, t: 0 });
  let flew = false, landed = 0;
  for (let i = 0; i < 240 * 2; i++) { R.step(1 / 240, { lcg: 0.6 }); if (R.state.airborne) flew = true; if (R.state.slam > 0) landed = Math.max(landed, R.state.slam); }
  assert.ok(flew, 'never left the water'); assert.ok(landed > 0.3, `landing ${landed} m/s`);
});

test('recorded water rises at its whole rate from its first frame to its last, and not outside them', () => {
  const nx = 8, nz = 8, n = nx * nz, fill = v => new Float32Array(n).fill(v), F = sweFrames({ nx, nz, dx: 1, bed: fill(-5), frames: Array.from({ length: 7 }, (_, i) => ({ t: 2 + i / 30, h: fill(5 + 1.5 * i / 30), hu: fill(0), hv: fill(0) })) });
  for (const t of [2, 2 + 1 / 240, 2 + 1 / 60, 2.1, 2.2 - 1 / 60, 2.2 - 1 / 240, 2.2 - 1e-9]) assert.ok(Math.abs(F.sample(t, 4, 0, 4).u[1] - 1.5) < 1e-3, `${t}: ${F.sample(t, 4, 0, 4).u[1]}`);
  for (const t of [1.9, 2.4]) assert.equal(F.sample(t, 4, 0, 4).u[1], 0);
});

test('waves: the solitary wave travels at sqrt(g (d + H)) and its surface moves with its water; frames and blends read back', () => {
  const W = solitaryWave({ height: 1, depth: 3 });
  assert.ok(rel(W.celerity, Math.sqrt(G * 4)) < 1e-12);
  // the kinematic condition: the surface's rise at a point is the water's velocity through it
  const t = 0.4, x = 0, z = 1.5, e = 1e-4;
  const eta = tt => { const o = W.sample(tt, x, 0, z); return -o.d * Math.sqrt(1 + (o.n[0] / o.n[1]) ** 2 + (o.n[2] / o.n[1]) ** 2); };
  const o = W.sample(t, x, 0, z), rise = (eta(t + e) - eta(t - e)) / (2 * e);
  const slope = -o.n[2] / o.n[1];
  assert.ok(Math.abs(rise - (o.u[1] - o.u[2] * slope)) < 1e-4, `rise ${rise}, w - u slope ${o.u[1] - o.u[2] * slope}`);
  // a shallow-water frame pair: a plane tilting at a known rate reads back bilinear in space and linear in time
  const nx = 8, nz = 8, dx = 0.5, bed = new Float32Array(nx * nz).fill(-2), mk = (tt, a) => ({ t: tt, h: Float32Array.from({ length: nx * nz }, (_, i) => 2 + a * ((i % nx) + 0.5) * dx), hu: new Float32Array(nx * nz).fill(2), hv: new Float32Array(nx * nz) });
  const F = sweFrames({ nx, nz, dx, origin: [0, 0], bed, frames: [mk(0, 0.1), mk(1, 0.2)] });
  const s = F.sample(0.5, 2, 0, 2);
  assert.ok(Math.abs(-s.d * Math.sqrt(1 + 0.15 ** 2) - 0.15 * 2) < 1e-4, `eta ${-s.d}`);
  assert.ok(Math.abs(s.n[0] / s.n[1] + 0.15) < 1e-4, 'slope 0.15');
  assert.ok(Math.abs(F.depth(2, 2, 0.5) - 2 - 0.15 * 2) < 1e-6 && Math.abs(F.depth(-9, 2, 0) - 2 - 0.1 * 0.25) < 1e-6, 'its depth: between cells and frames, and past the edge the last cell\'s');
  // the blend: inside the box the inner wave, outside the outer, between them in between
  const inner = planeWave({ point: [0, 1, 0] }), outer = planeWave({ point: [0, 0, 0] });
  const Bw = blendWaves(inner, outer, { box: [[0, -5, 0], [10, 5, 10]], band: 2 });
  assert.ok(Math.abs(Bw.sample(0, 5, 0, 5).d + 1) < 1e-12 && Math.abs(Bw.sample(0, -1, 0, 5).d) < 1e-12 && Math.abs(Bw.sample(0, 1, 0, 5).d + 0.5) < 1e-12);
});

test('sitting: the weight moves to and from the tail at a person\'s pace and the legs damp the rocking, so on a passing swell the board never jerks', async () => {
  const { createRide, solitaryWave, board, floatDraft, SIT_SHIFT } = await import('../../src/solvers/surfboard.js');
  const { qangle } = await import('../../src/character/math.js');
  // a 2.5 m swell's crest in 8 m of water passing a surfer sat on a step-up, who lies down at 2 s, changes his mind at
  // 2.3 s and sits up again, then lies down for good at 6 s
  const wave = solitaryWave({ height: 2.5, depth: 8, heading: [0, 1], x0: -40 });
  const R = createRide(board('stepup'), wave, { t: 0, p: [0, 0, 0], v: [0, 0, 0], heading: [0.6, 0, -0.8], mode: 'sit', mass: 75 });
  const qs = [], trims = [];
  for (let i = 0; i < 240 * 9; i++) {
    const t = i / 240, mode = t < 2 || (t >= 2.3 && t < 6) ? 'sit' : 'prone';
    R.step(1 / 240, { mode, lcg: 0.95, thrust: 0 });
    if (i % 4 === 3) { qs.push(R.pose().quat); trims.push(R.state.trimShown); }
  }
  // the trim: no step from one frame to the next bigger than a SIT_SHIFT-long minimum-jerk change of the whole difference
  // allows (its fastest is 1.875 times the mean)
  const most = 1.875 * (floatDraft(board('stepup'), 75).sitPitch * 180 / Math.PI - 1.5) / SIT_SHIFT / 60 * 1.05;
  for (let i = 1; i < trims.length; i++) assert.ok(Math.abs(trims[i] - trims[i - 1]) <= most, `trim step ${Math.abs(trims[i] - trims[i - 1]).toFixed(3)} deg at frame ${i}`);
  // the board's turn at 60 Hz, as the pops' check measures it: under a board's 3000 deg/s^2
  const w = qs.slice(1).map((q, i) => qangle(qs[i], q) * 60 * 180 / Math.PI);
  let worst = 0, when = 0;
  for (let i = 1; i < w.length - 1; i++) { const a = Math.abs(w[i + 1] - w[i - 1]) * 30; if (a > worst) { worst = a; when = i / 60; } }
  assert.ok(worst < 3000, `the board's angular acceleration at most ${worst.toFixed(0)} deg/s^2 (at ${when.toFixed(2)} s)`);
});

test('afloat (Archimedes): lying or sitting at rest, the board and rider put aside their weight of water, the board under them', async () => {
  const { floatDraft, sitting, seatOf, board, createRide, planeWave, SEA, PRONE_AREA, TORSO_AREA, HIP_AREA, HIP_HEIGHT, BODY_SHARE, LIMB_DENSITY, suitLift } = await import('../../src/solvers/surfboard.js');
  for (const [id, kg, suit] of [['shortboard', 83, 'full'], ['shortboard', 62, null], ['stepup', 70, null], ['stepup', 53, 'spring']]) {
    const B = board(id), d = floatDraft(B, kg, SEA.rho, { suit }), limbs = (BODY_SHARE.legs + BODY_SHARE.forearmsHands) * kg / LIMB_DENSITY;
    const trunk = h => (h <= HIP_HEIGHT ? HIP_AREA * h : HIP_AREA * HIP_HEIGHT + TORSO_AREA * (h - HIP_HEIGHT));
    // the water put aside weighs what they weigh: the board's volume (sitting, what of it is under), the suit's foam, and the body's part under it
    const under = sitting(B, kg, SEA.rho, { suit }).under * B.volume;
    const prone = (B.volume + suitLift(suit) + PRONE_AREA * d.waterline.prone) * SEA.rho, sit = (under + suitLift(suit) + limbs + trunk(d.waterline.sit)) * SEA.rho;
    assert.ok(Math.abs(prone - kg - B.mass) < 1e-6 && Math.abs(sit - kg - B.mass) < 1e-3, `${id} ${kg} kg: ${prone.toFixed(2)}, ${sit.toFixed(2)} kg`);
    // sitting, the water about the hips or the belly (the seat to the lower chest is some 0.4 m); lying, the deck awash
    assert.ok(d.waterline.sit > 0 && d.waterline.sit < 0.35 && d.waterline.prone > 0 && d.waterline.prone < 0.2, `${id} ${kg} kg: the water ${d.waterline.sit.toFixed(2)} m over the seat, ${d.waterline.prone.toFixed(2)} m over the deck lying`);
    // and a ride at rest shows the bottom under its load's point that deep under a still surface
    for (const mode of ['prone', 'sit']) {
      const R = createRide(B, planeWave(), { t: 0, p: [0, 0, 0], v: [0, 0, 0], heading: [0, 0, 1], mode, mass: kg, suit, lcg: 0.95, heave: true });
      for (let k = 0; k < 240 * 3; k++) R.step(1 / 240, { mode, lcg: 0.95 });
      const P = R.pose(), s = mode === 'sit' ? seatOf(B) : 0.95;
      if (mode === 'sit') {
        // the bottom at the seat itself, and the board's own pitch
        const y = P.pos[1] + P.Y[1] * B.rocker(s) + P.Z[1] * s;
        assert.ok(Math.abs(y + d.sit) < 0.01 && Math.abs(Math.asin(P.Z[1]) - d.sitPitch) < 0.005 && R.state.lcg === s, `${id} ${kg} kg: the seat ${(-y).toFixed(3)} m under, ${d.sit.toFixed(3)} asked; nose up ${(Math.asin(P.Z[1]) * 180 / Math.PI).toFixed(1)}, ${(d.sitPitch * 180 / Math.PI).toFixed(1)} deg asked`);
      }
      assert.ok(Math.abs(R.state.immersion - d[mode]) < 0.01 && Math.abs(R.state.p[1]) < 0.01, `${id} ${kg} kg ${mode}: ${R.state.immersion.toFixed(3)} against ${d[mode].toFixed(3)} m, its reference ${R.state.p[1].toFixed(3)} m`);
    }
  }
});

test('sitting: the board tips until the water under it lifts it where the weight sits: nose up behind its middle, more so the further back or the heavier', async () => {
  const { board, sitting, seatOf, SEA } = await import('../../src/solvers/surfboard.js');
  const B = board('stepup'), deg = (kg, o) => sitting(B, kg, SEA.rho, o).pitch * 180 / Math.PI;
  // summed another way: strips of the whole section under the water's plane (shoelace), their moment about the seat against the board's weight's
  for (const kg of [53, 70, 83]) {
    const r = sitting(B, kg), c = Math.cos(r.pitch), s = Math.sin(r.pitch), S0 = seatOf(B), N = 200, K = 80; let V = 0, M = 0, all = 0, mid = 0;
    for (let i = 0; i < N; i++) {
      const z = (i + 0.5) * B.length / N, q = Array.from({ length: K }, (_, k) => B.section(z, k, K)), top = B.rocker(S0) + (r.depth - (z - S0) * s) / c, cut = q.map(p => [p[0], Math.min(p[1], top)]);
      const area = P => { let A = 0, m = 0; for (let k = 0; k < K; k++) { const a = P[k], b = P[(k + 1) % K], w = a[0] * b[1] - b[0] * a[1]; A += w / 2; m += w * (a[1] + b[1]) / 6; } return [Math.abs(A), Math.abs(A) > 1e-9 ? m / A : 0]; };
      const [A, y] = area(cut), [F, yf] = area(q), arm = h => (z - S0) * c - (h - B.rocker(S0)) * s;
      V += A * B.length / N; M += A * arm(y) * B.length / N; all += F * B.length / N; mid += F * arm(yf) * B.length / N;
    }
    const off = (M * SEA.rho - B.mass * mid / all) / (V * SEA.rho);
    assert.ok(Math.abs(V / all - r.under) < 0.02 && Math.abs(off) < 0.006, `${kg} kg: ${(V / all).toFixed(3)} of the board under, ${r.under.toFixed(3)} said; its lift ${(off * 1000).toFixed(1)} mm off the seat`);
  }
  assert.ok(deg(53) > 0 && deg(70) > deg(53) && deg(83) > deg(70) && deg(70, { seat: seatOf(B) - 0.1 }) > deg(70) + 5 && deg(70, { seat: B.length * 0.5 }) < 0, `nose up ${[53, 70, 83].map(k => deg(k).toFixed(1)).join(', ')} deg`);
});

test('afloat on a swell: sitting or lying, the surfer heaves on the buoyancy and is not flown off it', async () => {
  const { board, createRide, solitaryWave } = await import('../../src/solvers/surfboard.js');
  // a 3 m solitary wave in 12 m of water passing a surfer sitting, and one lying: neither leaves the water
  const swell = solitaryWave({ height: 3, depth: 12, heading: [0, 1], x0: -60 });
  const surface = (W, R) => { const o = { d: 0, n: [0, 1, 0], u: [0, 0, 0] }; W.sample(R.state.t, R.state.p[0], R.state.p[1], R.state.p[2], o); return o.d; };
  for (const [W, mode, name] of [[swell, 'sit', 'the swell, sitting'], [swell, 'prone', 'the swell, lying']]) {
    const R = createRide(board('stepup'), W, { t: 0, p: [0, 0, 0], v: [0, 0, 0], heading: [0, 0, -1], mode, mass: 75, lcg: 0.95, heave: true });
    let off = 0, most = -Infinity;
    for (let i = 0; i < 240 * 9; i++) { R.step(1 / 240, { mode, lcg: 0.95 }); if (!R.state.onWater) off += 1 / 240; most = Math.max(most, surface(W, R)); }
    assert.ok(off === 0, `${name}: off the water ${off.toFixed(2)} s`);
    assert.ok(most < R.drafts[mode], `${name}: its reference at most ${most.toFixed(2)} m over the surface (its draft ${R.drafts[mode].toFixed(2)} m)`);
  }
});

test('afloat on a steep crest: a sitting surfer carried through a 2 m hump with 5 m/s fronts stays in the water', { todo: "known: the hump's crest falls away at some 25 m/s^2, faster than gravity, and the float leaves the water for 0.08 s; one on such a crest lifts off unless its drag holds it, so this may ask more than the physics gives" }, async () => {
  const { board, createRide, heightWave } = await import('../../src/solvers/surfboard.js');
  const c = 10, H = 2, f = (z, t) => { const a = Math.tanh((z - c * t + 30) / 2), b = Math.tanh((z - c * t + 10) / 2); return H / 2 * (a - b); };
  const df = (z, t) => { const a = Math.tanh((z - c * t + 30) / 2), b = Math.tanh((z - c * t + 10) / 2); return H / 4 * ((1 - a * a) - (1 - b * b)); };
  const hump = heightWave({ eta: (x, z, t) => f(z, t), grad: (x, z, t) => [0, df(z, t)], vel: (x, z, t) => [0, -c * df(z, t), 2 * f(z, t) / H] });
  const R = createRide(board('stepup'), hump, { t: 0, p: [0, 0, 0], v: [0, 0, 0], heading: [0, 0, -1], mode: 'sit', mass: 75, heave: true });
  let off = 0;
  for (let i = 0; i < 240 * 9; i++) { R.step(1 / 240, { mode: 'sit' }); if (!R.state.onWater) off += 1 / 240; }
  assert.ok(off === 0, `off the water ${off.toFixed(2)} s`);
});

test('Savitsky past any planing equilibrium: a slam\'s load over a slow run asks a trim past the steepest a planing surface can carry (PLANING_TRIM_MAX, where a plate\'s lift peaks); the forces are taken there, the drag positive and bounded', () => {
  // (Rayleigh's free-streamline plate: its lift, sin a cos a / (4 + pi sin a), greatest at PLANING_TRIM_MAX)
  const lift = a => Math.sin(a * Math.PI / 180) * Math.cos(a * Math.PI / 180) / (4 + Math.PI * Math.sin(a * Math.PI / 180));
  assert.ok(lift(PLANING_TRIM_MAX) > lift(PLANING_TRIM_MAX - 0.5) && lift(PLANING_TRIM_MAX) > lift(PLANING_TRIM_MAX + 0.5));
  const tm = PLANING_TRIM_MAX * Math.PI / 180;
  for (const load of [800, 4000, 15600, 60000, 187000]) for (const speed of [1.3, 2, 4, 8, 16]) {
    const s = savitsky({ load, speed, beam: 0.4, lcg: 0.62, trimMax: PLANING_TRIM_MAX });
    assert.ok(s.trim <= PLANING_TRIM_MAX + 1e-9 && s.drag > 0 && Number.isFinite(s.drag) && s.drag <= load * Math.tan(tm) + s.friction / Math.cos(tm) + 1e-6, `${load} N at ${speed} m/s: trim ${s.trim.toFixed(1)}, drag ${s.drag.toFixed(0)} N`);
  }
  // (unbounded, the solve's trim ran past 90 degrees there and its drag turned negative: a push)
  assert.ok(savitsky({ load: 15600, speed: 2, beam: 0.4, lcg: 0.62 }).trim > 90);
  // (where there is a planing equilibrium the option changes nothing)
  const a = savitsky({ load: 800, speed: 7, beam: 0.42, lcg: 0.6 }), b = savitsky({ load: 800, speed: 7, beam: 0.42, lcg: 0.6, trimMax: PLANING_TRIM_MAX });
  assert.equal(a.drag, b.drag);
});

test('a standing board slammed onto water running with it gains no speed through the water from its drag', () => {
  // dropped at 10 m/s onto a flat sea running at 6 m/s, the board going 2 m/s through it along its heading: the slam's load
  // over so slow a run is past any planing trim; the drag only ever slows the board through the water (an implicit step)
  const W = planeWave({ current: [0, 0, 6] }), B = board('stepup');
  const R = createRide(B, W, { t: 0, p: [0, 0.6, 0], v: [0, -10, 8], heading: [0, 0, 1], mode: 'stand', mass: 75, lcg: 0.62 });
  let worst = 0;
  for (let i = 0; i < 240; i++) { R.step(1 / 240, { mode: 'stand', lcg: 0.62, curvature: 0 }); const v = R.state.v; worst = Math.max(worst, Math.hypot(v[0], v[2] - 6)); }
  assert.ok(Number.isFinite(worst) && worst <= 2 + 1e-6, `through the water at most ${worst.toFixed(2)} m/s (2 at the slam)`);
});

test('buried under a lip in a 3D field: a standing board slammed onto the sea under a lip coming down on it stays as fast as the water and gravity can make it', () => {
  // (the held take-off on the barrel bake that blew up: slammed onto the water with little speed through it, its load past
  // any planing trim, then buried) the sea below y = 0 running onshore at 6 m/s, and a lip over it whose underside comes
  // down from 2.2 m to under the sea's surface in 0.6 s, its water falling at 4.5 m/s and running at 6; the board dropped
  // onto the sea at 10 m/s, 2 m/s through it
  const ceil = t => 2.2 - 4.5 * t, lip = [0, -4.5, 6];
  const field = t => ({ sample(x, y, z) {
    const c = ceil(t), up = y, down = c - y;
    if (up <= 0) return { d: up, n: [0, 1, 0], u: [0, 0, 6] };
    if (down <= 0) return { d: down, n: [0, -1, 0], u: lip.slice() };
    return up < down ? { d: up, n: [0, 1, 0], u: [0, 0, 6] } : { d: down, n: [0, -1, 0], u: lip.slice() };
  } });
  const W = fieldFrames({ frames: Array.from({ length: 31 }, (_, k) => ({ t: k / 30, field: field(k / 30) })), advect: false });
  const R = createRide(board('stepup'), W, { t: 0, p: [0, 0.6, 0], v: [0, -10, 8], heading: [0, 0, 1], mode: 'stand', mass: 75, lcg: 0.62 });
  let worst = 0;
  for (let i = 0; i < 240; i++) { R.step(1 / 240, { mode: 'stand', lcg: 0.62, curvature: 0 }); const S = R.state; worst = Math.max(worst, Math.hypot(...S.v) - (Math.hypot(...lip) + Math.hypot(10, 2) + G * S.t)); assert.ok(S.v.every(Number.isFinite) && S.p.every(Number.isFinite), `finite at ${S.t.toFixed(3)} s`); }
  // (never faster than the fastest water there, the speed it had against the water and what gravity gives in the time)
  assert.ok(worst <= 1e-6, `over the bound by ${worst.toFixed(2)} m/s`);
});

test('a board planing down a face whose surface ripples a little keeps its speed (a planing hull bridges ripples shorter and quicker than it answers to)', () => {
  // a 20 degree face, the standing board settled on it (11.2 m/s), then a 2 cm ripple at 12 Hz on the surface
  const th = 20 * Math.PI / 180, k = Math.tan(th), run = amp => {
    const W = heightWave({ eta: (x, z, t) => -k * z + amp * Math.sin(2 * Math.PI * 12 * t), grad: () => [0, -k], vel: (x, z, t) => [0, amp * 2 * Math.PI * 12 * Math.cos(2 * Math.PI * 12 * t), 0] });
    const R = createRide(board('stepup'), W, { t: 0, p: [0, 0, 0], v: [0, -k * 6, 6], heading: [0, -Math.sin(th), Math.cos(th)], mode: 'stand', mass: 75, lcg: 0.62 });
    for (let i = 0; i < 720; i++) R.step(1 / 240, { mode: 'stand', lcg: 0.62, curvature: 0 });
    return R.state.speed;
  };
  const smooth = run(0), rippled = run(0.02);
  assert.ok(rippled > 0.9 * smooth, `${rippled.toFixed(2)} m/s on the rippled face against ${smooth.toFixed(2)} on the smooth`);
});

test('a 3D field read smoothed in time: a surface that comes out in 0.15 m steps every fifth frame reads as the steady rise it is; a moving surface reads where it is, smoothed or not', async () => {
  const frame = (t, h, u) => ({ t, field: { sample(x, y, z) { return { d: y - h, n: [0, 1, 0], u: u.slice() }; } } });
  // (a still-water surface rising at 0.9 m/s that a solve gives as steps of 0.15 m every 5 frames at 30 fps, its water
  // velocity the true 0.9 m/s up)
  const fr = Array.from({ length: 61 }, (_, k) => frame(k / 30, 0.15 * Math.floor(k / 5), [0, 0.9, 0]));
  const o = { d: 0, n: [0, 1, 0], u: [0, 0, 0] }, worst = smooth => {
    const W = fieldFrames({ frames: fr, advect: false, smooth }), height = t => -W.sample(t, 0, 0, 0, o).d;
    let w = 0; for (let t = 0.3; t < 1.6; t += 1 / 240) w = Math.max(w, Math.abs((height(t + 1 / 240) - height(t)) * 240));
    return w;
  };
  // (unsmoothed a step is climbed within its frame: 4.5 m/s; under a tent of half-width h no faster than a step over h
  // (0.15 / 0.1 = 1.5 m/s for a 0.2 s tent), and with h the steps' own interval (1/6 s) at their mean rise, 0.9 m/s)
  const raw = worst(0), tent = worst(0.2), wide = worst(1 / 3);
  assert.ok(raw > 4 && tent <= 1.5 + 1e-6 && Math.abs(wide - 0.9) < 0.02, `raw ${raw.toFixed(2)}, 0.2 s ${tent.toFixed(2)}, 1/3 s ${wide.toFixed(2)} m/s`);
  // a surface moving with its water (a front at 6 m/s, each frame exact): carried along its velocity, the smoothed
  // reading is where the surface is
  const front = t => ({ t, field: { sample(x, y, z) { const s = z - 6 * t; return { d: y - Math.tanh(s), n: [0, 1, 0], u: [0, 0, 6] }; } } });
  const W = fieldFrames({ frames: Array.from({ length: 31 }, (_, k) => front(k / 30)), smooth: 0.2 });
  for (const [t, z] of [[0.4, 2.4], [0.5, 3.1], [0.6, 3.5]]) assert.ok(Math.abs(-W.sample(t, 0, 0, z, o).d - Math.tanh(z - 6 * t)) < 1e-9, `at ${t} s, z ${z}`);
});

test('a time blend\'s rise is the water\'s: two still, flat surfaces at different heights blended over 0.5 s read no rise, the height blended', async () => {
  const { timeBlend, planeWave, surfaceRise } = await import('../../src/solvers/surfboard.js');
  const { faceAt } = await import('../../src/solvers/surfline.js');
  const W = timeBlend(planeWave({ point: [0, 0, 0] }), planeWave({ point: [0, 1, 0] }), { t0: 1, t1: 5, band: 0.5 }), o = { d: 0, n: [0, 1, 0], u: [0, 0, 0] };
  for (let t = 0.5; t <= 5.5; t += 0.05) {
    W.sample(t, 3, 0, -2, o);
    const want = t <= 1 || t >= 5 ? 0 : Math.min(1, (t - 1) / 0.5, (5 - t) / 0.5), height = -o.d;
    assert.ok(Math.abs(height - want) < 1e-9, `at ${t.toFixed(2)} s the height ${height.toFixed(3)} m, blended ${want.toFixed(3)}`);
    assert.ok(Math.abs(surfaceRise(W, t, 3, 0, -2)) < 1e-9 && Math.abs(faceAt(W, t, [3, 0, -2]).rise) < 1e-9, `at ${t.toFixed(2)} s it reads a rise`);
  }
  // (read by the change of its height instead, the blend itself would seem to lift the water at 2 m/s)
  const plain = { sample: (t, x, y, z, out) => W.sample(t, x, y, z, out) };
  assert.ok(Math.abs(surfaceRise(plain, 1.2, 3, 0, -2) - 2) < 1e-6);
});

test('a field\'s rise is its own water\'s (the kinematic condition): a still surface with its water rising at 1.5 m/s reads 1.5 m/s, a still one none', async () => {
  const { fieldFrames, surfaceRise } = await import('../../src/solvers/surfboard.js');
  // two frames of one flat surface at y = 0 (the distance field y), its water moving up at w m/s: the field says how
  // the water moves, not where the surface will be, so the rise read is the water's
  const frame = (t, w) => ({ t, field: { sample: (x, y, z) => ({ d: y, n: [0, 1, 0], u: [0.7, w, -0.4] }) } });
  for (const w of [0, 1.5]) {
    const W = fieldFrames({ frames: [frame(0, w), frame(1, w)], advect: false });
    assert.ok(Math.abs(surfaceRise(W, 0.5, 2, 0, 3) - w) < 1e-9, `${w} m/s: read ${surfaceRise(W, 0.5, 2, 0, 3)}`);
  }
});

test('a board let go (loose) floats on its own buoyancy: released half a metre under a calm sea it rises no faster than its volume over its mass and the water it carries allow, and stays in the water', async () => {
  const { plateAddedMass, planform } = await import('../../src/solvers/surfboard.js');
  const B = board('stepup'), W = planeWave({ point: [0, 0, 0] }), m = B.mass + 0.2, rho = SEA.rho;
  // (the water a plate carries heaving, strip theory: rho pi (w/2)^2 a metre, half at the surface: for a board, no more than
  // a plate as wide as its widest all along, no less than one of its mean width (the square's mean over the mean's square))
  const ma = plateAddedMass(B), A = planform(B), strip = w => 0.5 * rho * Math.PI * (w / 2) ** 2 * B.length;
  assert.ok(A > 0.5 * B.length * B.width && A < B.length * B.width, `${A.toFixed(3)} m^2`);
  assert.ok(ma >= strip(A / B.length) && ma <= strip(B.width), `${ma.toFixed(1)} kg, between ${strip(A / B.length).toFixed(1)} and ${strip(B.width).toFixed(1)}`);
  const run = loose => {
    const R = createRide(B, W, { t: 0, p: [0, 0, 0], v: [0, 0, 0], heading: [0, 0, 1], mass: 0.2, mode: 'prone', heave: true, lcg: B.length * 0.5, ...(loose ? { loose: true } : {}) });
    R.state.p = [0, -0.5, 0]; R.state.v = [0, 0, 0];
    let up = -Infinity, prev = 0, air = 0;
    for (let i = 0; i < 480; i++) { R.step(1 / 240, { mode: 'prone', curvature: 0, lcg: B.length * 0.5 }); const vy = R.state.v[1]; up = Math.max(up, (vy - prev) * 240); prev = vy; if (R.state.airborne) air++; }
    return { up, air };
  };
  const bound = (B.volume * rho * G - m * G) / (m + ma), L = run(true), H = run(false);
  assert.ok(L.up <= bound + 1e-9, `loose: up to ${L.up.toFixed(2)} m/s^2 against ${bound.toFixed(2)}`);
  assert.equal(L.air, 0, 'never out of the water');
  // (floated as a lying rider is, PRONE_AREA and HEAVE_SUB on a board of 3.8 kg: flung)
  assert.ok(H.up > 50 * bound, `as a lying rider's float: ${H.up.toFixed(0)} m/s^2`);
});

test('held half a metre under, a board comes back as it and its rider float: lying or sitting, up to the surface without a step; standing on it, not carried by it, down to the chest', async () => {
  const { BODY_SHARE, LIMB_DENSITY, LEG, HIP_AREA, HIP_HEIGHT, TORSO_AREA } = await import('../../src/solvers/surfboard.js');
  const B = board('shortboard'), still = planeWave({ point: [0, 0, 0] });
  // (and a sea that tells its distance only near its surface, as a recorded one does)
  const near = { sample(t, x, y, z, o) { still.sample(t, x, y, z, o); o.d = Math.max(-0.6, Math.min(0.6, o.d)); return o; } };
  const run = (W, mode) => {
    const R = createRide(B, W, { t: 0, p: [0, -0.5, 0], v: [0, 0, 0], heading: [0, 0, 1], mass: 75, mode, asIs: true, airArea: 0 });
    let most = 0, last = R.state.p[1], at = null; for (let i = 1; i <= 2400; i++) { R.step(1 / 240, { mode }); most = Math.max(most, Math.abs(R.state.p[1] - last)); last = R.state.p[1]; if (at == null && last > -0.02) at = i / 240; }
    return { y: last, most, at, S: R.state };
  };
  // standing, what carries both: the board's volume, the legs', the hips' and as much of the trunk as it takes
  const rest = (75 + B.mass) / SEA.rho - B.volume - BODY_SHARE.legs * 75 / LIMB_DENSITY - HIP_AREA * HIP_HEIGHT, chest = LEG.length + HIP_HEIGHT + rest / TORSO_AREA + B.thicknessAt(0.6);
  assert.ok(chest > 1.1 && chest < 1.4, `the bottom ${chest.toFixed(2)} m under`);
  for (const [name, W] of [['a wave known all through', still], ['one known near its surface', near]]) {
    for (const mode of ['prone', 'sit']) {
      const r = run(W, mode); assert.ok(r.at < 2 && Math.abs(r.y) < 0.01 && !r.S.buried, `${name}, ${mode}: ${(r.y * 100).toFixed(1)} cm after 10 s, up at ${r.at} s`);
      assert.ok(r.most < 0.012, `${name}, ${mode}: ${(r.most * 100).toFixed(1)} cm in one step`);
    }
    const s = run(W, 'stand'); assert.ok(Math.abs(s.y + chest) < 0.02, `${name}, standing: ${s.y.toFixed(2)} m, carried at ${(-chest).toFixed(2)}`); assert.ok(Math.abs(s.S.v[1]) < 0.01);
  }
});

// the board's turn each 60 Hz frame (deg/s) and the worst step by the page's measure (tools/surfers/pops.mjs): a frame's
// turn against the mean of its neighbours', over that mean or 30 deg/s
const worstTurnStep = async poses => {
  const { qangle } = await import('../../src/character/math.js');
  const w = poses.slice(1).map((q, i) => qangle(poses[i], q) * 60 * 180 / Math.PI);
  let worst = 0; for (let i = 1; i < w.length - 1; i++) { const mean = (w[i - 1] + w[i + 1]) / 2; if (w[i] > 30) worst = Math.max(worst, Math.abs(w[i] - mean) / Math.max(mean, 30)); }
  return worst;
};

test('continuous: standing up in the air off a steep face the board\'s pose does not jump (without it the lying and the standing poses differ there); a loose board landing from a tilt turns smoothly', async () => {
  // in the air off a face 58 degrees steep facing across the board's way (its shown normal), over a calm sea
  const nFace = [0.45, 0.53, 0.72].map((v, i, a) => v / Math.hypot(...a)), W = planeWave({ point: [0, 0, 0] });
  const up = async continuous => {
    const R = createRide(board('stepup'), W, { t: 0, p: [0, 0, 0], heading: [1, 0, 0], mass: 75, mode: 'prone', lcg: 0.95, attitude: { n: nFace, roll: 0, trim: 1.5 }, ...(continuous ? { continuous: true } : {}) });
    Object.assign(R.state, { p: [0, 2.5, 0], v: [6, 1.5, 0], onWater: false, airborne: true });
    const poses = [];
    for (let i = 0; i < 240 * 0.5; i++) { R.step(1 / 240, { mode: i < 60 ? 'prone' : 'stand', curvature: 0, lcg: 0.7 }); if (i % 4 === 3) poses.push(R.pose().quat); }
    assert.ok(R.state.airborne, 'still in the air');
    return worstTurnStep(poses);
  };
  const c = await up(true), d = await up(false);
  assert.ok(c <= 1, `continuous: the worst turn step ${c.toFixed(2)} of its neighbours'`);
  assert.ok(d > 1, `without: ${d.toFixed(2)}`);
  // a loose board tilted 40 degrees off the sea's slope as it lands (continuous: its heading turned in its own plane, not
  // laid on the water's and the shown plane in turn, which turned it toward where the two planes meet)
  const B = board('stepup'), R = createRide(B, W, { t: 0, p: [0, 0, 0], heading: [1, 0, 0], mass: 0.2, mode: 'prone', heave: true, lcg: B.length * 0.5, loose: true, continuous: true, attitude: { n: [0.5, 0.77, 0.41], roll: 0, trim: 3 } });
  Object.assign(R.state, { p: [0, 0.15, 0], v: [3, -1.7, 2], onWater: false, airborne: true });
  const poses = [];
  for (let i = 0; i < 240; i++) { R.step(1 / 240, { mode: 'prone', curvature: 0, lcg: B.length * 0.5 }); if (i % 4 === 3) poses.push(R.pose().quat); }
  const l = await worstTurnStep(poses);
  assert.ok(l <= 1, `landing: the worst turn step ${l.toFixed(2)}`);
});

test('attitude: a ride started from another\'s pose starts in it', () => {
  const W = planeWave({ point: [0, 0, 0] }), n = [0, Math.cos(0.3), Math.sin(0.3)];
  const R = createRide(board('stepup'), W, { t: 0, p: [0, 0, 0], heading: [1, 0, 0], mass: 0.2, mode: 'prone', heave: true, attitude: { n, roll: 20, trim: 4 } });
  // (the deck's normal is the shown normal rolled 20 degrees about the heading and pitched by the trim less the chord's)
  const Y = R.pose().Y, ang = Math.acos(Math.min(1, Y[0] * n[0] + Y[1] * n[1] + Y[2] * n[2])) * 180 / Math.PI;
  assert.ok(ang > 15 && ang < 30, `${ang.toFixed(1)} deg off the shown normal`);
  assert.equal(R.state.roll, 20);
});

test('inertia: a lying board landing on a slope turns to it no faster than the water\'s largest moment on it and the rider allows, about each axis, and lies on it in the end', async () => {
  const { lyingTurn, SUPPORT_MAX } = await import('../../src/solvers/surfboard.js');
  const B = board('stepup'), T = lyingTurn(B, 75), DEG = Math.PI / 180;
  // (the bound, worked out here: the load at most SUPPORT_MAX weights, borne at the rail or the board's end, over the inertia
  // about that axis; a uniform rod's and a plate's, less than the whole with the water it carries)
  const W = (75 + B.mass) * G * SUPPORT_MAX, bound = { roll: W * B.width / 2 / T.inertia.roll, pitch: W * B.length * 0.53 / T.inertia.pitch };
  assert.ok(T.inertia.pitch > (75 * 1.7 ** 2 + B.mass * B.length ** 2) / 12 && T.inertia.roll < T.inertia.pitch, JSON.stringify(T.inertia));
  const run = (axis, inertia, landing) => {
    // a sea sloping 25 degrees along the board (pitch) or across it (roll), the board level: landing on it, or afloat on it
    const a = 25 * DEG, n = axis === 'pitch' ? [0, Math.cos(a), -Math.sin(a)] : [Math.sin(a), Math.cos(a), 0];
    const R = createRide(B, planeWave({ point: [0, 0, 0], normal: n }), { t: 0, p: [0, 0, 0], v: [0, 0, 0], heading: [0, 0, 1], mass: 75, mode: 'prone', heave: true, lcg: 0.95, continuous: true, attitude: { n: [0, 1, 0], roll: 0, trim: 1.5 }, ...(inertia ? { inertia: true } : {}) });
    if (landing) Object.assign(R.state, { p: [0, 0.4, 0], v: [0, -2, 0], onWater: false, airborne: true });
    let worst = 0; const w = [], q = []; const dt = 1 / 240;
    for (let i = 0; i < 480; i++) { R.step(dt, { mode: 'prone', lcg: 0.95 }); q.push(R.state.nShown.slice()); }
    for (let i = 1; i < q.length; i++) w.push([0, 1, 2].map(k => (q[i][k] - q[i - 1][k]) / dt));
    for (let i = 1; i < w.length; i++) worst = Math.max(worst, Math.hypot(...[0, 1, 2].map(k => (w[i][k] - w[i - 1][k]) / dt)));
    const e = q[q.length - 1], off = Math.acos(Math.min(1, e[0] * n[0] + e[1] * n[1] + e[2] * n[2])) / DEG;
    return { worst, off };
  };
  for (const landing of [true, false]) for (const axis of ['roll', 'pitch']) {
    const I = run(axis, true, landing), D = run(axis, false, landing), name = `${axis}, ${landing ? 'landing' : 'afloat'}`;
    // (centripetal acceleration of the unit normal adds w^2: at most a few percent here, allowed as a tenth)
    assert.ok(I.worst <= bound[axis] * 1.1, `${name}: ${(I.worst / DEG).toFixed(0)} deg/s^2 against ${(bound[axis] / DEG).toFixed(0)}`);
    assert.ok(I.off < 2, `${name}: ${I.off.toFixed(1)} deg off the slope after 2 s`);
    // (at PRONE_NORMAL_T's rate, afloat: faster than any moment the water has)
    if (!landing) assert.ok(D.worst > bound[axis], `${name}, without: ${(D.worst / DEG).toFixed(0)} deg/s^2 against ${(bound[axis] / DEG).toFixed(0)}`);
  }
});

test('stopped: a landing takes from a rider the speed he came down at, a drop\'s sqrt(2 g h); a hard turn\'s load is no landing', async () => {
  const { LANDING_MOST } = await import('../../src/solvers/surfline.js');
  const land = h => {
    const v = Math.sqrt(2 * G * h), R = createRide(board('stepup'), planeWave({ point: [0, 0, 0] }), { t: 0, p: [0, 0, 0], v: [0, 0, 8], heading: [0, 0, 1], mode: 'stand', mass: 75, lcg: 0.62 });
    Object.assign(R.state, { p: [0, 0.05, 0], v: [0, -v, 8], onWater: false, airborne: true });
    let most = 0; for (let i = 0; i < 120; i++) { R.step(1 / 240, { mode: 'stand', curvature: 0, lcg: 0.62 }); most = Math.max(most, R.state.stopped); }
    return { v, most };
  };
  for (const h of [0.32, 1.28, 2]) { const { v, most } = land(h); assert.ok(Math.abs(most - v) < 0.2 * v, `from ${h} m, down at ${v.toFixed(2)} m/s: stopped ${most.toFixed(2)}`); }
  assert.ok(land(0.8).most < LANDING_MOST && land(2).most > LANDING_MOST, 'the limit lies between');
  const T = createRide(board('stepup'), planeWave({ point: [0, 0, 0] }), { t: 0, p: [0, 0, 0], v: [0, 0, 11], heading: [0, 0, 1], mode: 'stand', mass: 75, lcg: 0.62 });
  let turn = 0; for (let i = 0; i < 240; i++) { T.step(1 / 240, { mode: 'stand', curvature: 0.12, lcg: 0.62 }); turn = Math.max(turn, T.state.stopped); }
  assert.ok(turn < 1, `a turn at 11 m/s: ${turn.toFixed(2)} m/s`);
});

test("a field that keeps its velocity only by the surface: deeper, the run's own takes over with no step; where neither is kept it is said, never still water", () => {
  // level water at y 0, its velocity stored to 0.6 m down (the share stored falling to nought from 0.3 to 0.6) and 5 m/s there; the run's 5 m/s, slower with depth
  const field = { sample: (x, y, z) => { const held = Math.min(1, Math.max(0, (0.6 + y) / 0.3)); return { d: Math.max(-0.6, Math.min(0.6, y)), n: [0, 1, 0], u: held > 0 ? [0, 0, 5] : [0, 0, 0], held }; } }, frames = [{ t: 0, field }, { t: 1, field }];
  const W = fieldFrames({ frames, advect: false, under: (t, x, y) => [0, 0, 5 + 0.4 * y] }); let last = null, step = 0;
  for (let y = 0.2; y > -3; y -= 0.01) { const u = W.sample(0.5, 0, y, 0).u[2]; if (last != null) step = Math.max(step, Math.abs(u - last)); last = u; }
  assert.ok(step < 0.03, `a step of ${step} m/s in a centimetre`); assert.ok(Math.abs(W.sample(0.5, 0, -2, 0).u[2] - 4.2) < 1e-9); assert.equal(W.unknown.reads, 0);
  const V = fieldFrames({ frames, advect: false }), o = V.sample(0.5, 0, -2, 0); assert.equal(o.known, false); assert.ok(Number.isNaN(o.u[2])); assert.equal(V.unknown.reads, 1); assert.equal(V.sample(0.5, 0, -0.1, 0).u[2], 5);
});
test('a ride put down over a trough starts on the water, though the wave tells its distance only near its surface', () => {
  const w = { sample(t, x, y, z, o = {}) { const d = Math.max(-0.6, Math.min(0.6, y + 4)); o.d = d; o.n = [0, 1, 0]; o.u = Math.abs(y + 4) < 0.6 ? [0, 0, -3] : [0, 0, 0]; return o; } };
  for (const y of [0, -9]) { const R = createRide(board('stepup'), w, { p: [0, y, 0], heading: [0, 0, 1], mode: 'sit', heave: true, mass: 75 }); assert.ok(Math.abs(R.state.p[1] + 4) < 0.05, `put down at ${y} m he starts at ${R.state.p[1]} m, the water at -4`); assert.ok(R.state.v[2] < -2.9, 'moving with the water he sits on'); }
  // (and where there is no water he is not started at all)
  const none = { sample(t, x, y, z, o = {}) { o.d = 0.6; o.n = [0, 1, 0]; o.u = [0, 0, 0]; return o; } };
  assert.throws(() => createRide(board('stepup'), none, { p: [0, 0, 0], heading: [0, 0, 1], mode: 'sit', heave: true, mass: 75 }), /no water found to start on/);
});
test('in the air nothing holds him up: a sitting surfer and a loose board fall at g, though the wave tells its distance only near its surface', () => {
  // (the water drops 4 m away under them in one step)
  let low = 0; const w = { sample(t, x, y, z, o = {}) { o.d = Math.max(-0.6, Math.min(0.6, y + low)); o.n = [0, 1, 0]; o.u = [0, 0, 0]; return o; } };
  for (const o of [{ mode: 'sit', mass: 75 }, { mode: 'prone', loose: true, mass: board('stepup').mass }]) {
    low = 0; const R = createRide(board('stepup'), w, { p: [0, 0, 0], heading: [0, 0, 1], heave: true, ...o }); for (let i = 0; i < 480; i++) R.step(1 / 240);
    low = 4; const v0 = R.state.v[1]; for (let i = 0; i < 96; i++) R.step(1 / 240);
    assert.ok(Math.abs((R.state.v[1] - v0) / 0.4 + 9.81) < 0.1, `${o.mode}: falls at ${(v0 - R.state.v[1]) / 0.4} m/s^2`);
  }
});
test('a ride started from the attitude of another keeps its heading, though the water under it slopes another way', () => {
  const l = Math.hypot(0.35, 1), w = { sample(t, x, y, z, o = {}) { o.d = (y - 0.35 * z) / l; o.n = [0, 1 / l, -0.35 / l]; o.u = [0, 0, 0]; return o; } };
  const n = [0.28, 0.9, -0.32], m = Math.hypot(...n), N = n.map(v => v / m), q = [-0.4, 0, 0.82], k = q[0] * N[0] + q[2] * N[2], g = q.map((v, i) => v - k * N[i]), h = g.map(v => v / Math.hypot(...g));
  const R = createRide(board('stepup'), w, { p: [0, 0, 0], heading: h, mode: 'prone', heave: true, continuous: true, mass: 75, attitude: { n: N, roll: 0, trim: 10 } });
  assert.ok(Math.hypot(...R.state.h.map((v, i) => v - h[i])) < 1e-6, `heading ${R.state.h} from ${h}`);
});

test('a lying board paddled up to planing speed and past it: its pitch comes over with the speed, never in a step', () => {
  // 0.9 to 2.5 m/s through still water, from under CV_PLANE's lower end to over its upper one; its pitch at 60 Hz as the page shows it
  const R = createRide(board('shortboard'), planeWave({ normal: [0, 1, 0] }), { t: 0, p: [0, 0, 0], v: [0, 0, 0.9], heading: [0, 0, 1], mode: 'prone', mass: 75 }), pitch = [];
  for (let i = 0; i < 960; i++) { R.state.v[2] = 0.9 + 1.6 * i / 960; R.step(1 / 240, { mode: 'prone', thrust: 0 }); if (i % 4 === 0) pitch.push(Math.asin(R.pose().Z[1]) * 180 / Math.PI); }
  const steps = pitch.slice(1).map((v, i) => Math.abs(v - pitch[i])), most = Math.max(...steps.slice(30));
  assert.ok(R.state.cv > 1, `past planing: ${R.state.cv.toFixed(2)}`);
  assert.ok(most < 0.2, `the pitch at most ${most.toFixed(2)} degrees in a frame`);
});

test('sitting, carried fast through the water, the board stays as deep as it floats, and lying down at that speed it comes onto the plane with the legs, not in a step', () => {
  const R = createRide(board('shortboard'), planeWave(), { t: 0, p: [0, 0, 0], v: [0, 0, 2.6], heading: [0, 0, 1], mode: 'sit', mass: 75, heave: true, continuous: true, inertia: true });
  const nose = [], deep = []; for (let i = 0; i < 480; i++) { R.state.v[2] = 2.6; R.step(1 / 240, { mode: i < 200 ? 'sit' : 'prone', lcg: 0.95 }); if (i % 4 === 3) { nose.push(Math.asin(R.pose().Z[1]) * 180 / Math.PI); deep.push(R.state.immersion); } }
  assert.ok(R.state.cv > 1, `past planing: ${R.state.cv.toFixed(2)}`);
  assert.ok(Math.max(...deep.slice(0, 50)) - Math.min(...deep.slice(0, 50)) < 1e-9 && deep[10] > 0.2, `sitting ${Math.min(...deep.slice(0, 50)).toFixed(3)} to ${Math.max(...deep.slice(0, 50)).toFixed(3)} m deep`);
  const most = v => Math.max(...v.slice(1).map((x, i) => Math.abs(x - v[i])));
  // (no faster than a minimum-jerk change of the whole over SIT_SHIFT, 1.875 times its mean, half as much again for the planing trim's own change as the weight goes forward)
  const slow = v => 1.5 * 1.875 * (Math.max(...v) - Math.min(...v)) / 0.7 / 60;
  assert.ok(most(nose) < slow(nose) && most(deep) < slow(deep), `the nose at most ${most(nose).toFixed(2)} degrees in a frame (${slow(nose).toFixed(2)} allowed), the depth ${most(deep).toFixed(3)} m (${slow(deep).toFixed(3)})`);
});

test('a paddled board lies nose up as surfers were measured to lie, at a paddle as at rest, and flattens only as its speed lifts it', async () => {
  const { liePitch } = await import('../../src/solvers/surfboard.js');
  for (const name of ['shortboard', 'stepup']) {
    const B = board(name), want = liePitch(B); assert.ok(want > 8.4 && want < 9.6, `${name}: ${want}`);
    const pitch = v => { const R = createRide(B, planeWave(), { t: 0, p: [0, 0, 0], v: [0, 0, v], heading: [0, 0, 1], mode: 'prone', mass: 75, heave: true, lcg: 0.95 }); for (let i = 0; i < 480; i++) { R.state.v[2] = v; R.step(1 / 240, { mode: 'prone', lcg: 0.95 }); } return Math.asin(R.pose().Z[1]) * 180 / Math.PI; };
    const at = [0, 1.1, 2, 7].map(pitch), say = `${name}: ${at.map(a => a.toFixed(1)).join(', ')} deg at 0, 1.1, 2 and 7 m/s, measured ${want.toFixed(1)}`;
    // (the studies' spread between boards and speeds: a degree)
    assert.ok(Math.abs(at[0] - want) < 0.1 && Math.abs(at[1] - want) < 1 && Math.abs(at[2] - want) < 1 && at[3] < at[2], say);
  }
});

test('paddled, a lying board comes up by the share of its weight the speed lifts: hardly at 1.5 m/s, most of it at a take-off', async () => {
  const { dynamicShare, savitskyCL0, floatDraft } = await import('../../src/solvers/surfboard.js'), B = board('shortboard'), rest = floatDraft(B, 75).prone;
  // (Savitsky's lift without its second term, the water put aside, against with it)
  for (const [l, c] of [[3, 0.7], [2, 2], [1.4, 3.5]]) assert.ok(Math.abs(dynamicShare(l, c) - savitskyCL0(4, l, 1e6) / savitskyCL0(4, l, c)) < 1e-6);
  const deep = v => { const R = createRide(B, planeWave(), { t: 0, p: [0, 0, 0], v: [0, 0, v], heading: [0, 0, 1], mode: 'prone', mass: 75, heave: true, lcg: 0.95 }); for (let i = 0; i < 480; i++) { R.state.v[2] = v; R.step(1 / 240, { mode: 'prone', lcg: 0.95 }); } R.pose();
    const S = R.state, up = dynamicShare(S.lambdaShown, S.cv); assert.ok(Math.abs(S.immersion - (rest * (1 - up) + 0.035 * up)) < 1e-9, `at ${v} m/s: ${S.immersion} m, lifted ${up}`); return S.immersion / rest; };
  const at = [0.2, 1.5, 3, 7].map(deep);
  assert.ok(at[0] > 0.98 && at[1] > 0.85 && dynamicShare(1.4, 3.5) > 0.9 && at.every((d, i) => !i || d < at[i - 1]), `of its depth at rest: ${at.map(d => d.toFixed(2)).join(', ')} at 0.2, 1.5, 3 and 7 m/s`);
});

test('sitting up and lying down again, the board slides under the rider over the time his weight moves, not in a step', () => {
  const R = createRide(board('shortboard'), planeWave(), { t: 0, p: [0, 0, 0], v: [0, 0, 0], heading: [0, 0, -1], mode: 'sit', mass: 75, heave: true, continuous: true, inertia: true });
  const dt = 1 / 240; let was = R.pose().pos, most = 0, slid = 0;
  const go = (n, c) => { for (let i = 0; i < n; i++) { R.step(dt, c); const p = R.pose().pos; most = Math.max(most, Math.hypot(...p.map((x, k) => x - was[k])) / dt); was = p; } };
  go(120, { mode: 'sit' }); const z0 = was[2]; go(200, { mode: 'prone', lcg: 0.95 }); slid = Math.abs(was[2] - z0);
  go(60, { mode: 'sit' }); go(200, { mode: 'prone', lcg: 0.95 });   // (a change of mind midway)
  // (at least as far as his weight goes: from the seat to where he lies)
  const way = 0.95 - seatOf(board('shortboard')); assert.ok(way > 0.15 && slid > 0.95 * way, `the board slid ${slid.toFixed(2)} m under him`);
  assert.ok(most < 2, `the board's fastest ${most.toFixed(1)} m/s`);
});

// Driven nose first into calm water: the water can take its energy, never give it more. A body entering water shares its momentum
// with the water it sets moving, V = V0 / (1 + m_added / m) (von Karman 1929, NACA TN 321), so it is never faster after than before;
// and nothing but its speed moves it: a board set back on the surface without a speed is lifted for nothing (m g h) and shows a jump.
// In water that rises as one, the same as seen from that water (Galileo): judged in its frame, at two step lengths.
for (const [hz, rise] of [[240, 0], [480, 0], [240, 3], [480, 3]]) test(`dug in: a standing board driven nose first at 11.5 m/s into water ${rise ? `rising at ${rise} m/s` : 'at rest'} is moved by its speed alone and never gains energy (${hz} steps a second)`, () => {
  const g = 9.81, dt = 1 / hz, W = { sample: (t, x, y, z, o) => { o.d = Math.max(-0.6, Math.min(0.6, y - rise * t)); o.n = [0, 1, 0]; o.u = [0, rise, 0]; return o; } };
  for (const down of [20, 40, 60, 80]) {
    const R = createRide(board('shortboard'), W, { t: 0, p: [0, 0, 0], v: [0, rise, 8], heading: [0, 0, 1], mode: 'stand', mass: 75 }), S = R.state;
    for (let i = 0; i < hz / 2; i++) R.step(dt, { mode: 'stand' });
    const a = down * Math.PI / 180; S.v = [0, rise - 11.5 * Math.sin(a), 11.5 * Math.cos(a)];
    const energy = () => (S.v[0] ** 2 + (S.v[1] - rise) ** 2 + S.v[2] ** 2) / 2 + g * (S.p[1] - rise * S.t), E0 = energy();
    let most = -Infinity, jump = 0;
    for (let i = 0; i < hz; i++) { const p = S.p.slice(); R.step(dt, { mode: 'stand' }); most = Math.max(most, energy()); jump = Math.max(jump, Math.hypot(...S.p.map((x, k) => x - p[k] - S.v[k] * dt))); }
    assert.ok(jump < 0.001, `${down} degrees down: moved ${(jump * 100).toFixed(1)} cm in a step beyond its speed`);
    assert.ok(most <= E0 * (1 + 1e-9), `${down} degrees down: ${most.toFixed(1)} J/kg, from ${E0.toFixed(1)}`);
  }
});

test('a clone is as its ride is, though no place to start on is found under it: beside a steep wall of water, his copy goes on from there', () => {
  // (a wall's edge: the distance told only to 0.6 m either side of it, so a start put down on the water goes up and down across it for ever)
  const W = { wall: false, sample(t, x, y, z, o) { o.d = this.wall ? (y > 0 ? 0.6 : -0.6) : Math.max(-0.6, Math.min(0.6, y)); o.n = [0, 1, 0]; o.u = [0, 0, 0]; return o; } };
  const R = createRide(board('shortboard'), W, { t: 0, p: [0, 0, 0], v: [0, 0, 8], heading: [0, 0, 1], mode: 'stand', mass: 75 });
  W.wall = true; R.state.p = [0, 0.3, 0]; R.state.onWater = false; R.state.airborne = true;
  const C = R.clone(); assert.deepEqual(C.state.p, R.state.p);
  for (let i = 0; i < 10; i++) { R.step(1 / 240, { mode: 'stand' }); C.step(1 / 240, { mode: 'stand' }); }
  assert.deepEqual(C.state.p, R.state.p); assert.deepEqual(C.state.v, R.state.v);
});

test('a board dug into a field that tells its distance under the surface too large, and its water there slower, goes as in one that tells it right', () => {
  const run = wrong => {
    const W = { sample: (t, x, y, z, o) => { const d = y - 3 * t; o.d = d < 0 && wrong ? Math.max(-0.6, d * 1.8) : Math.max(-0.6, Math.min(0.6, d)); o.n = [0, 1, 0]; o.u = [0, d < -0.02 && wrong ? 1.5 : 3, 0]; return o; } };
    const R = createRide(board('shortboard'), W, { t: 0, p: [0, 0, 0], v: [0, 3, 8], heading: [0, 0, 1], mode: 'stand', mass: 75 }), S = R.state; let deep = 0;
    for (let i = 0; i < 120; i++) R.step(1 / 240, { mode: 'stand' });
    S.v = [0, -3, 9]; for (let i = 0; i < 240; i++) { R.step(1 / 240, { mode: 'stand' }); deep = Math.max(deep, 3 * S.t - S.p[1]); }
    return { deep, v: S.v.slice(), p: S.p.slice() };
  };
  const a = run(false), b = run(true);
  assert.ok(Math.abs(a.deep - b.deep) < 0.01 && Math.hypot(...a.v.map((x, k) => x - b.v[k])) < 0.1, `${(a.deep * 100).toFixed(1)} cm deep and ${a.v.map(x => x.toFixed(2))} m/s, told wrong ${(b.deep * 100).toFixed(1)} cm and ${b.v.map(x => x.toFixed(2))}`);
});

test('the semi-gun has the volume its maker gives: 7 ft 2 by 19 1/2 by 2 3/4 inches, 39.4 litres', () => {
  const B = board('semigun'); assert.ok(Math.abs(B.volume * 1000 - 39.4) < 0.2, `${(B.volume * 1000).toFixed(2)} l`);
  assert.ok(Math.abs(B.length - 7.1667 * 0.3048) < 1e-3 && Math.abs(2 * B.halfWidth(B.spec.wide * B.length) - 19.5 * 0.0254) < 1e-3);
});

// ---- a standing board reads its water over its wetted bottom
// deep-water waves along z, `waves`: [height (m, half of crest to trough), length (m), phase]; their water as small waves' (Airy) at the surface
const seaOf = waves => { const w = waves.map(([a, L, f = 0]) => ({ a, k: 2 * Math.PI / L, w: Math.sqrt(G * 2 * Math.PI / L), f })), sum = (z, t, g) => w.reduce((s, c) => s + g(c, c.k * z - c.w * t + c.f), 0);
  return heightWave({ eta: (x, z, t) => sum(z, t, (c, p) => c.a * Math.cos(p)), grad: (x, z, t) => [0, sum(z, t, (c, p) => -c.a * c.k * Math.sin(p))], vel: (x, z, t) => [0, sum(z, t, (c, p) => c.a * c.w * Math.sin(p)), sum(z, t, (c, p) => c.a * c.w * Math.cos(p))] }); };
const onSea = (W, patch, { T = 1.5, y = 0, v = [0, 0, 9] } = {}) => { const R = createRide(board('stepup'), W, { p: [0, y, 0], v, heading: [0, 0, 1], mode: 'stand', mass: 75, lcg: 0.45, airArea: 0, ...(patch ? { patch } : {}) }), out = [];
  for (let i = 0; i < 240 * T; i++) { R.step(1 / 240, { mode: 'stand', lcg: 0.45, curvature: 0 }); const S = R.state; out.push({ load: S.loadRaw / (R.mass * G), smooth: S.load / (R.mass * G), slope: -S.n[2] / S.n[1], speed: S.speed, trim: S.trim, p: S.p.slice(), wetted: S.wetted, air: S.airborne }); }
  return out; };
const spread = (a, k) => Math.sqrt(a.reduce((s, r) => s + r[k] ** 2, 0) / a.length - (a.reduce((s, r) => s + r[k], 0) / a.length) ** 2);
const between = (a, b, k) => Math.sqrt(a.reduce((s, r, i) => s + (r[k] - b[i][k]) ** 2, 0) / a.length);
const near_ = (a, b, e, m) => assert.ok(Math.abs(a - b) <= e, `${m}: ${a} beside ${b}`);
const SHORT = [[0.006, 0.31], [0.009, 0.47, 1], [0.015, 0.83, 2], [0.03, 2.1, 4]], SWELL = [[1, 60]];

test('over its wetted bottom: planing steadily on flat water and down a flat face, speed, trim, load and place are those read at the one point', () => {
  const th = 30 * Math.PI / 180;
  for (const [W, v] of [[planeWave({}), [0, 0, 9]], [planeWave({ normal: [0, Math.cos(th), Math.sin(th)], speed: 8 }), [0, 0, 8]]]) {
    const a = onSea(W, null, { v }), b = onSea(W, [0, 0], { v });
    a.forEach((r, i) => { for (const k of ['load', 'slope', 'speed', 'trim']) assert.ok(Math.abs(r[k] - b[i][k]) < 1e-8 * Math.max(1, Math.abs(b[i][k])), `${k} ${r[k]} beside ${b[i][k]}`); assert.ok(Math.hypot(...r.p.map((v, k) => v - b[i].p[k])) < 1e-8); });
    // (not all of it: stepped, a board carries its weight some millimetres over the reference)
    assert.ok(a.at(-1).wetted > 0.9, `wetted ${a.at(-1).wetted}`);
  }
});

test('over its wetted bottom: a long swell is read as at the one point, waves much shorter than the bottom are nearly bridged', () => {
  const a = onSea(seaOf(SWELL), null), b = onSea(seaOf(SWELL), [0, 0]);
  console.log(`on 60 m swell: load off by ${between(a, b, 'smooth').toFixed(5)} of the weight rms, slope by ${between(a, b, 'slope').toFixed(6)}`);
  assert.ok(between(a, b, 'smooth') < 0.01 && between(a, b, 'slope') < 1e-3);
  for (const [amp, most] of [[0.0015, 0.25]]) {
    const chop = seaOf([[amp, 0.2]]), c = onSea(chop, null).slice(120), d = onSea(chop, [0, 0]).slice(120);
    console.log(`on 0.2 m waves, ${(2000 * amp).toFixed(0)} mm high: slope ${spread(c, 'slope').toFixed(4)} rms (one point ${spread(d, 'slope').toFixed(4)}), load ${spread(c, 'load').toFixed(3)} of the weight (one point ${spread(d, 'load').toFixed(3)})`);
    assert.ok(spread(c, 'slope') < 0.25 * spread(d, 'slope') && spread(c, 'load') < most * spread(d, 'load'));
  }
});

// (16 mm is near the steepest a wave of that length can be. The limits were set before it was measured, a quarter and then a half of the one point's; both were missed,
// 0.71, while a board near deck deep was stopped in one step and its depth reckoned by the trim it would come to)
test('over its wetted bottom: 0.2 m waves 16 mm high shake the load a quarter as much as at the one point', () => {
  const chop = seaOf([[0.008, 0.2]]), c = onSea(chop, null).slice(120), d = onSea(chop, [0, 0]).slice(120), r = k => spread(c, k) / spread(d, k);
  console.log(`on 0.2 m waves, 16 mm high: slope ${r('slope').toFixed(2)} of the one point's, load ${r('load').toFixed(2)}`); assert.ok(r('slope') < 0.25); assert.ok(r('load') < 0.25, `load ${r('load').toFixed(2)} of the one point's`);
});

// a flat bottom landing on flat water, strip by strip (von Karman's momentum, Zarnick 1978), reckoned apart: its trim held, the whole weight on it, the water set going with it
// carried along, the wetted length by how deep its tail is: { half: when half its sinking speed is gone (s), lost: how much of it is in 50 ms, peak (weights) }
function strips(B, m, U, trim, b, w) {
  const rho = SEA.rho, t0 = Math.sin(trim), full = B.length * 0.95, a = rho * Math.PI * b * b / 8, dt = 1e-5, w0 = w, o = { half: null, lost: null, peak: 0 }; let y = 0;
  for (let t = 0; t < 1; t += dt) { const L = Math.min(full, y / t0), v = U * t0 + w, F = a * v * U + 0.5 * rho * b * L * v * v + (L < full ? a * v * w / t0 : 0), acc = (m * G - F * Math.min(1, 2 * L / b)) / (m + a * L); w += acc * dt; y += w * dt; o.peak = Math.max(o.peak, 1 - acc / G); if (o.half == null && w < w0 / 2) o.half = t; if (o.lost == null && t > 0.05) o.lost = 1 - w / w0; if (w <= 0 || (o.lost && o.half)) return o; }
  return o;
}
test('landing: dropped from 0.3 and 0.6 m onto flat water a planing board is stopped by its lift and the water it sets going, as strip theory has it, and its deck is not long under', () => {
  // (from 8 m/s: slower, standing here, no trim a planing bottom can have holds his weight up, and he sinks)
  for (const U of [8, 12]) for (const drop of [0.3, 0.6]) {
    const land = dt => {
      const B = board('stepup'), R = createRide(B, planeWave({}), { v: [0, 0, U], heading: [0, 0, 1], mode: 'stand', mass: 75, lcg: 0.45, airArea: 0 }), S = R.state, c = { mode: 'stand', lcg: 0.45 }, o = { half: null, stop: null, lost: null, peak: 0, under: 0, step: 0 };
      for (let i = 0; i < 0.25 / dt; i++) { R.step(dt, c); S.v[2] = U; } const at = { trim: S.trimShown * Math.PI / 180, b: S.beam, m: R.mass }; S.p[1] += drop; S.v[1] = 0; let t0 = null, was = 0;
      for (let t = 0; t < 1.5; t += dt) { was = S.v[1]; R.step(dt, c); if (t0 == null) { if (!(S.loadRaw > 0)) continue; t0 = t; o.w = -was; } const g1 = S.loadRaw / (R.mass * G); o.peak = Math.max(o.peak, g1); o.step = Math.max(o.step, (S.v[1] - was) / o.w); if (o.half == null && -S.v[1] < o.w / 2) o.half = t - t0 + dt; if (o.lost == null && t - t0 + dt > 0.05) o.lost = 1 + S.v[1] / o.w; if (o.stop == null && S.v[1] >= 0) o.stop = t - t0 + dt; if (-S.p[1] > B.thickness) o.under += dt; }
      return { ...o, s: strips(B, at.m, U, at.trim, at.b, o.w) };
    };
    const o = land(1 / 240), f = land(1 / 960), ms = v => (1000 * v).toFixed(0);
    console.log(`landing at ${o.w.toFixed(1)} m/s, ${U} along: half gone in ${ms(o.half)} ms (strips ${ms(o.s.half)}), ${(100 * o.lost).toFixed(0)} % in 50 ms (${(100 * o.s.lost).toFixed(0)}), stopped in ${ms(o.stop)}, peak ${o.peak.toFixed(1)} weights (${o.s.peak.toFixed(1)}; at 960 steps a second ${f.peak.toFixed(1)}, stopped in ${ms(f.stop)}), deck under ${ms(o.under)} ms`);
    for (const [k, off] of [['half', 1.6], ['lost', 1.6], ['peak', 1.6]]) assert.ok(o[k] < off * o.s[k] && o[k] > o.s[k] / off, `${U} m/s, ${drop} m: ${k} ${o[k]} beside ${o.s[k]}`);
    assert.ok(o.under < 0.2, `deck under ${ms(o.under)} ms`); assert.ok(o.step < 0.35, `${(100 * o.step).toFixed(0)} % of its sinking taken in one step`);
    assert.ok(Math.abs(o.stop - f.stop) < 0.15 * f.stop && Math.abs(o.peak - f.peak) < 0.25 * f.peak, `at 960 steps a second: stopped in ${ms(f.stop)} ms, peak ${f.peak.toFixed(1)}`);
  }
});

test('over its wetted bottom: on water curved as a face is, the slope is the one under the load, though more of the bottom lies ahead of it or behind', () => {
  // (a hollow 3 m in radius, its water still, the board run through it at 9 m/s, up to 12 deg from its bottom)
  const W = heightWave({ eta: (x, z) => z * z / 6, grad: (x, z) => [0, z / 3], vel: () => [0, 0, 0] });
  for (const lcg of [0.38, 0.45, 0.6]) for (const z of [-0.6, 0, 0.4]) {
    const g = z / 3, l = Math.hypot(1, g), R = createRide(board('stepup'), W, { p: [0, z * z / 6, z], v: [0, 9 * g / l, 9 / l], heading: [0, g / l, 1 / l], mode: 'stand', mass: 75, lcg, airArea: 0 }); for (let i = 0; i < 6; i++) R.step(1 / 240, { mode: 'stand', lcg, curvature: 0 });
    const at = W.sample(0, ...R.state.p); assert.ok(R.state.wetted > 0.3, `wetted ${R.state.wetted}`); near_(R.state.n[2] / R.state.n[1], at.n[2] / at.n[1], 0.006, `lcg ${lcg}, from ${z} m`);
  }
});

test('over its wetted bottom: twice the points both ways change the load and the slope by less than 2 %', () => {
  for (const [name, W] of [['swell', seaOf(SWELL)], ['short waves', seaOf(SHORT)]]) {
    const best = onSea(W, PATCH.map(n => 2 * n)), l = Math.sqrt(best.reduce((s, r) => s + r.load ** 2, 0) / best.length), s = Math.sqrt(best.reduce((q, r) => q + r.slope ** 2, 0) / best.length);
    for (const patch of [[4, 2], [8, 4], PATCH]) { const a = onSea(W, patch), dl = between(a, best, 'load') / l, ds = between(a, best, 'slope') / s; console.log(`${name}, ${patch.join(' x ')}: load ${(100 * dl).toFixed(2)} %, slope ${(100 * ds).toFixed(2)} %`); if (patch.join() === PATCH.join()) assert.ok(dl < 0.02 && ds < 0.02, `${name}: ${dl}, ${ds}`); }
  }
});

test('over its wetted bottom: on a wind sea with waves down to 2 cm, along one ride, twice the points both ways read a load and a slope within 2 %', () => {
  const L = createWindLift({ wind: 7, heading: 4.6, fetch: 2000, cutoff: 8, seed: 5, size: 256, cascades: 4, slopes: 'measured-tail', flow: true }), q = {}, c = { mode: 'stand', lcg: 0.45, curvature: 0 };
  const W = heightWave({ eta: (x, z, t) => L.at(x, z, t, q).h, grad: () => [q.sx, q.sz], vel: () => [q.ux, q.rate + q.ux * q.sx + q.uz * q.sz, q.uz] }), ride = (patch, S) => createRide(board('stepup'), W, { p: S?.p, v: S?.v ?? [0, 0, 11], heading: S?.h ?? [0, 0, 1], t: S?.t, mode: 'stand', mass: 75, lcg: 0.45, airArea: 0, patch, asIs: !!S });
  const one = (S, patch) => { const R = ride(patch, S); for (const [k, v] of Object.entries(S)) R.state[k] = Array.isArray(v) ? v.slice() : v; R.state.under = null; R.step(1 / 240, c); return R.state; };
  const R = ride(PATCH); let l = 0, dl = 0, held = 0, n = 0, dn = 0, best = 0;
  // (the load as the ride takes it, over 50 ms)
  for (let i = 0; i < 240; i++) { if (i > 30) { const a = one(R.state, PATCH), b = one(R.state, PATCH.map(v => 2 * v)); best += (b.loadRaw - best) / 12; held += (a.loadRaw - b.loadRaw - held) / 12; l += best ** 2; dl += held ** 2; n += b.n[0] ** 2 + b.n[2] ** 2; dn += (a.n[0] - b.n[0]) ** 2 + (a.n[2] - b.n[2]) ** 2; } R.step(1 / 240, c); }
  console.log(`wind sea: load ${(100 * Math.sqrt(dl / l)).toFixed(2)} %, slope ${(100 * Math.sqrt(dn / n)).toFixed(2)} %`); assert.ok(Math.sqrt(dl / l) < 0.02 && Math.sqrt(dn / n) < 0.02);
});

test('over its wetted bottom: a thin lip over the board, its underside just at the water ahead of the load, is not taken for the water it rides on', () => {
  // from 0.12 m ahead of the load on, a sheet 6 cm thick, falling at 8 m/s, its underside facing down 1 cm in the water there
  const flat = planeWave({}), under = { sample(t, x, y, z, out) { flat.sample(t, x, y, z, out); const zb = 9 * t; const a = z - zb; if (a < 0.12) return out; const lo = -0.01, hi = 0.05, mid = (lo + hi) / 2, d = y < mid ? lo - y : y - hi; if (d < out.d) { out.d = d; const s = y < mid ? -1 : 1; out.n[0] = 0; out.n[1] = s; out.n[2] = 0; out.u[0] = 0; out.u[1] = -8; out.u[2] = 0; } return out; } };
  const a = onSea(flat, null, { T: 0.5 }), b = onSea(under, null, { T: 0.5 });
  const load = Math.max(...b.map((r, i) => Math.abs(r.load - a[i].load))), slope = Math.max(...b.map(r => Math.abs(r.slope)));
  assert.ok(load < 0.05 && slope < 0.01, `load off by ${load.toFixed(3)} of the weight, slope ${slope.toFixed(4)}`);
});

test('over its wetted bottom: touching down it is the one point, as hard a landing, and the bottom wets no faster than the water runs along it', () => {
  for (const W of [planeWave({}), seaOf(SHORT)]) {
    const a = onSea(W, null, { T: 1 }), v = [0, -3, 9], fall = patch => { const R = createRide(board('stepup'), W, { asIs: true, p: [0, 0.4, 0], v, heading: [0, 0, 1], mode: 'stand', mass: 75, lcg: 0.45, airArea: 0, patch }), out = []; R.state.onWater = false; R.state.airborne = true;
      for (let i = 0; i < 120; i++) { R.step(1 / 240, { mode: 'stand', lcg: 0.45, curvature: 0 }); const S = R.state; out.push({ load: S.loadRaw / (R.mass * G), wetted: S.wetted, speed: S.speed, L: S.lambda * S.beam, slam: S.slam }); } return out; };
    const m = fall(PATCH), one = fall([0, 0]), i = m.findIndex(r => r.load > 0); assert.ok(i > 5 && one[i].load > 0);
    assert.equal(m[i].load, one[i].load); assert.equal(m[i].slam, one[i].slam);
    const top = f => Math.max(...f.slice(0, i + 24).map(r => r.load)); console.log(`landing at 4 m/s: hardest ${top(m).toFixed(2)} weights, one point ${top(one).toFixed(2)}`); assert.ok(top(m) > 0.95 * top(one));
    m.forEach((r, k) => { if (k) assert.ok(r.wetted <= m[k - 1].wetted + 12 / 240 / 0.15 + 1e-9 && r.wetted >= 0 && r.wetted <= 1); });
    assert.ok(a.every(r => Number.isFinite(r.load)));
  }
});

// ---- heeled onto a rail

// NACA TN 4187 (Savitsky, Prowse and Lueders 1958), table I(a) and (b): a flat plate 1 beam wide at Cv 14, no yaw: trim, heel (deg), C_L (on the beam
// squared), the wetted length of its low and of its high edge (beams)
const ROLLED = [[6, 5, .08, .90, .30], [6, 5, .125, 2.15, 1.60], [6, 5, .18, 4.55, 4.00], [6, 5, .245, 7.20, 6.75], [6, 10, .08, 1.45, .40], [6, 10, .125, 2.60, 1.60],
  [6, 10, .18, 5.00, 4.00], [6, 10, .245, 8.15, 7.08], [6, 15, .08, 2.05, .40], [6, 15, .125, 3.25, 1.80], [6, 15, .18, 5.70, 4.15], [12, 5, .125, .60, .30],
  [12, 5, .32, 2.38, 2.20], [12, 5, .50, 4.80, 4.60], [12, 10, .125, .80, .20], [12, 10, .32, 2.60, 2.15], [12, 10, .50, 5.40, 4.90], [12, 15, .125, 1.00, .20],
  [12, 15, .32, 3.05, 2.35], [12, 15, .50, 6.05, 5.30]];
// NACA TN 2876 (Chambliss and Boyd 1953), table II: a hull with 40 degrees of dead rise, each side of it a plate heeled 40 degrees: trim, Cv, C_L, chine, keel
const DEAD_RISE_40 = [[4, 10.80, .0364, 1.25, 4.75], [4, 13.63, .0459, 1.75, 5.12], [4, 18.09, .0651, 5.00, 8.50], [4, 19.70, .0549, 3.25, 6.90], [4, 21.75, .0450, 2.50, 6.00],
  [4, 23.12, .0717, 4.75, 8.25], [4, 25.16, .0606, 4.25, 7.75], [6, 10.43, .0784, 2.00, 4.32], [6, 12.45, .0824, 2.37, 4.70], [6, 13.69, .0455, 1.00, 3.32],
  [6, 13.12, .1237, 4.62, 6.95], [6, 16.26, .0806, 2.25, 4.57], [6, 16.99, .0444, .75, 3.07], [6, 17.75, .1217, 5.12, 7.25], [6, 21.87, .0800, 2.75, 4.90],
  [6, 22.88, .1058, 4.12, 6.40], [6, 24.80, .0623, 1.75, 4.25], [12, 10.22, .1224, .85, 1.87], [12, 10.92, .1786, 1.82, 2.85], [12, 12.45, .0825, .40, 1.42],
  [12, 12.41, .2489, 3.12, 4.15], [12, 14.85, .3284, 4.52, 5.55], [12, 15.19, .2400, 3.00, 4.02], [12, 17.78, .1752, 1.88, 2.90], [12, 21.29, .1220, 1.00, 2.02]];
const middle = a => [...a].sort((p, q) => p - q)[a.length >> 1];

test("heeled: a flat plate's lift and wetted shape against two towing tanks, rolled 5 to 15 degrees and, as one side of a hull, 40", () => {
  // (level it is Savitsky's flat plate)
  for (const [trim, lam, speed] of [[4, 1.5, 9], [8, 3, 12]]) assert.ok(Math.abs(heeledLift({ trim, heel: 0, area: lam * 0.16, width: 0.4, speed }) / (0.5 * SEA.rho * speed * speed * 0.16 * savitskyCL0(trim, lam, speed / Math.sqrt(G * 0.4))) - 1) < 1e-12);
  // the lift, C_L = lift / (rho V^2 b^2 / 2), of a plate b wide
  const cl = (trim, heel, area, width, cv) => { const speed = cv * Math.sqrt(G); return heeledLift({ trim, heel, area, width, speed }) / (0.5 * SEA.rho * speed * speed); };
  const rolled = ROLLED.map(([t, r, c, low, high]) => cl(t, r, (low + high) / 2, 1, 14) / c), rms = Math.sqrt(rolled.reduce((s, v) => s + Math.log(v) ** 2, 0) / rolled.length);
  assert.ok(rms < 0.1 && Math.min(...rolled) > 0.8 && Math.max(...rolled) < 1.2, `rolled: computed over measured ${Math.min(...rolled).toFixed(2)} to ${Math.max(...rolled).toFixed(2)}, rms ${rms.toFixed(3)}`);
  const side = 0.5 / Math.cos(40 * Math.PI / 180), hull = DEAD_RISE_40.map(([t, cv, c, chine, keel]) => 2 * cl(t, 40, (chine + keel) / 2 * side, side, cv) / c);
  assert.ok(Math.abs(middle(hull) - 1) < 0.1 && Math.min(...hull) > 0.75 && Math.max(...hull) < 1.25, `40 degrees: ${Math.min(...hull).toFixed(2)} to ${Math.max(...hull).toFixed(2)}, middle ${middle(hull).toFixed(2)}`);
  // a flat plate's lift taken for it is far off at 40 degrees: the heel is what makes the difference
  const level = DEAD_RISE_40.map(([t, cv, c, chine, keel]) => 2 * cl(t, 0, (chine + keel) / 2 * side, side, cv) / c); assert.ok(middle(level) > 1.7, `as if level: ${middle(level).toFixed(2)}`);
  // how much shorter the high edge is wetted than the low one (the precision they give: 0.13 beams rolled, 0.06 on the hull)
  for (const [t, r, , low, high] of ROLLED) assert.ok(Math.abs(low - high - heeledRoot(t, r)) < 0.2, `trim ${t}, rolled ${r}: ${(low - high).toFixed(2)} beams, ${heeledRoot(t, r).toFixed(2)}`);
  const root = DEAD_RISE_40.map(([t, , , chine, keel]) => (keel - chine) / (side * heeledRoot(t, 40))); assert.ok(Math.min(...root) > 0.78 && Math.max(...root) < 1, `40 degrees: ${Math.min(...root).toFixed(2)} to ${Math.max(...root).toFixed(2)} of it`);
});

test('heeled: with no roll the board lies as before a heeled one was laid by its lift (to the last bit where it was measured)', () => {
  const D = Math.PI / 180, was = [[1.0051905822485828e-35,-3.937095893005248,-5.419186128278316,1.005190582248642e-35,-3.737435493087399,-4.980275237976045,2.360408592051871e-49,0.9707872854106052,-0.23994175644332538,-5.8080709829268396e-49],[5.8913347262771637e-36,-1.2704244092608017,-3.4908602415099734,5.891334726294129e-36,-1.1921371890090393,-2.7875165076965325,3.109873669422595e-48,0.9955667010330598,-0.09405819365770411,-1.1936525367423762e-47],[5.229015825771674e-36,-2.459107625315005,-4.259579307134181,5.2290158258007864e-36,-2.2784489735914724,-3.737086890994312,8.717448457175732e-48,0.9815293004641146,-0.1913118719014215,-2.535950632470293e-47]];
  [['stepup', 12.4, .48, 36], ['stepup', 7, .7, 20], ['shortboard', 9, .55, 30]].forEach(([b, V, lcg, face], k) => {
    const n = [0, Math.cos(face * D), -Math.sin(face * D)], h = [0, -Math.sin(face * D), -Math.cos(face * D)], R = createRide(b, planeWave({ point: [0, 0, 0], normal: n }), { t: 0, p: [0, 0, 0], v: h.map(v => v * V), heading: h, mass: 73.8, mode: 'stand', lcg });
    for (let i = 0; i < 120; i++) R.step(1 / 240, { mode: 'stand', lcg, curvature: 0 });
    R.state.roll = 0; const P = R.pose(); [...R.state.p, ...P.pos, ...P.quat].forEach((v, i) => assert.ok(Math.abs(v - was[k][i]) < 1e-12, `${b} at ${V} m/s: ${i} is ${v}, was ${was[k][i]}`));   // (bit for bit on the machine that wrote them; another's sines may differ in the last place)
    // and a hair of roll moves it by a hair, either way
    for (const r of [1e-4, -1e-4]) { R.state.roll = r; const Q = R.pose(), d = Math.hypot(...Q.pos.map((v, i) => v - P.pos[i])); assert.ok(d < 1e-5, `${r} deg of roll moves it ${(1000 * d).toFixed(3)} mm`); }
  });
});

// a board running straight across a face: gravity's pull along the face is the side force it is rolled for, so in the steady run it stands level however steep the face
const across = (face, V, lcg = 0.5, b = 'stepup') => {
  const D = Math.PI / 180, n = [0, Math.cos(face * D), -Math.sin(face * D)], B = board(b), R = createRide(B, planeWave({ point: [0, 0, 0], normal: n }), { t: 0, p: [0, 0, 0], v: [V, 0, 0], heading: [1, 0, 0], mass: 73.8, mode: 'stand', lcg });
  for (let i = 0; i < 240; i++) { R.step(1 / 240, { mode: 'stand', lcg, curvature: 0 }); Object.assign(R.state, { v: [V, 0, 0], p: [0, 0, 0] }); }
  const over = (P, x, s) => n.reduce((a, v, i) => a + v * (P.pos[i] + P.X[i] * x + P.Y[i] * B.bottomAt(s, x) + P.Z[i] * s), 0);
  return { R, B, n, over, D };
};

test('heeled: across a steep face the board lies level, its low side in the water as deep as carries the weight', () => {
  for (const [face, V, lcg] of [[25, 12, 0.5], [36, 12.4, 0.48], [45, 11, 0.55]]) {
    const { R, B, over, D } = across(face, V, lcg), S = R.state, P = R.pose(), say = `face ${face}, ${V} m/s`;
    assert.ok(Math.abs(Math.abs(S.roll) - face) < 1, `${say}: rolled ${S.roll.toFixed(1)}`); assert.ok(P.X[1] ** 2 < 0.02 ** 2, `${say}: level across, ${P.X[1].toFixed(3)}`);
    // what of its bottom is in level water, counted place by place: from the low edge to the still waterline on the bottom and pi / 2 of that with the pile-up
    const N = 400, M = 400, side = over(P, 0.1, 1) < over(P, -0.1, 1) ? 1 : -1; let area = 0, width = 0, front = 0, planform = 0, ahead = 0, low = 9;
    for (let i = 0; i < N; i++) { const s = B.length * 0.97 * (i + 0.5) / N, h = B.halfWidth(s), l = B.length * 0.97 / N, z0 = over(P, side * h, s), z1 = over(P, -side * h, s); low = Math.min(low, z0); ahead += 2 * h * l; if (z0 >= 0) continue; let w = 0; for (let j = 0; j < M; j++) { const u = (j + 0.5) / M; if (z0 + (z1 - z0) * u < 0) w += 2 * h / M; } w = Math.min(2 * h, w * Math.PI / 2); area += w * l; width = Math.max(width, w); front = s; planform = ahead; }
    const trim = (Math.asin(P.Z.reduce((a, v, i) => a + v * S.n[i], 0) / Math.cos(S.roll * D)) + Math.atan2(B.rocker(front) - B.rocker(0), front)) / D, lift = heeledLift({ trim, heel: S.roll, area, width: Math.min(width, planform / front), speed: V });
    assert.ok(Math.abs(lift / (R.mass * G * Math.cos(face * D)) - 1) < 0.12, `${say}: its wetted bottom lifts ${lift.toFixed(0)} N, the weight across the face is ${(R.mass * G * Math.cos(face * D)).toFixed(0)}`);
    assert.ok(low < -0.05 && low > -0.2, `${say}: its low edge ${(100 * low).toFixed(1)} cm`); assert.ok(Math.abs(over(P, 0, lcg)) < 0.05, `${say}: the stringer under his feet ${(100 * over(P, 0, lcg)).toFixed(1)} cm over the water`);
  }
});

test('heeled: nothing in how it lies steps, from rail to rail, slow and fast, and left is right in a mirror', () => {
  for (const V of [4, 6, 9, 12.4, 15]) for (const lcg of [0.42, 0.6, 0.85]) {
    const { R, over } = across(30, V, lcg), S = R.state; let was = null, most = 0, where = 0;
    for (let r = -62; r <= 62; r += 0.25) { S.roll = r; const P = R.pose(); if (was) { const d = Math.hypot(...P.pos.map((v, i) => v - was[i])); if (d > most) { most = d; where = r; } } was = P.pos; }
    assert.ok(most < 0.006, `${V} m/s, weight at ${lcg}: a quarter of a degree of roll moves it ${(1000 * most).toFixed(1)} mm at ${where}`);
    for (const r of [8, 33, 58]) { S.roll = r; const a = R.pose(), la = over(a, 0.1, 0.8), ra = over(a, -0.1, 0.8); S.roll = -r; const b = R.pose(); assert.ok(Math.abs(over(b, -0.1, 0.8) - la) < 1e-9 && Math.abs(over(b, 0.1, 0.8) - ra) < 1e-9, `${r} and ${-r} degrees`); }
  }
});

test('heeled: off the water and on again the board keeps its place under the rider, and its low side is the last to leave and the first to touch', () => {
  // the face drops away under a board running across it, 0.15 m in 0.1 s, and stays there
  const D = Math.PI / 180, n = [0, Math.cos(36 * D), -Math.sin(36 * D)], drop = t => { const u = Math.min(1, Math.max(0, (t - 1) / 0.1)); return -0.15 * u * u * (3 - 2 * u); };
  const W = { sample(t, x, y, z, o) { o.d = n[1] * y + n[2] * z - drop(t); o.n = n.slice(); const v = (drop(t + 1e-4) - drop(t - 1e-4)) / 2e-4; o.u = n.map(c => c * v); return o; } };
  const B = board('stepup'), R = createRide(B, W, { t: 0, p: [0, 0, 0], v: [12, 0, 0], heading: [1, 0, 0], mass: 73.8, mode: 'stand', lcg: 0.5 }), S = R.state; let one = null, two = null, most = 0, air = 0, last = 0, wetAsItLeft = null, wetAsItCame = null;
  for (let i = 0; i < 480; i++) { R.step(1 / 240, { mode: 'stand', lcg: 0.5, curvature: 0 }); const P = R.pose(), at = P.pos.map((v, k) => v - S.p[k]); if (two && S.t > 0.9) most = Math.max(most, Math.hypot(...at.map((v, k) => v - 2 * one[k] + two[k]))); two = one; one = at;
    let low = 9; for (let s = 0; s < 2; s += 0.05) for (const e of [-1, 1]) low = Math.min(low, n.reduce((a, c, k) => a + c * (P.pos[k] + P.X[k] * e * B.halfWidth(s) + P.Y[k] * B.bottomAt(s, B.halfWidth(s)) + P.Z[k] * s), 0) - drop(S.t));
    if (S.airborne && !last) wetAsItLeft ??= low; if (!S.airborne && last) wetAsItCame ??= low; last = S.airborne; air += S.airborne / 240; }
  assert.ok(air > 0.03, `in the air ${air.toFixed(3)} s`); assert.ok(most < 0.002, `from one step to the next it jumps ${(1000 * most).toFixed(1)} mm under him`);
  // (the ride lets go of the water as a flat board does, which is a little before the low side is out)
  assert.ok(wetAsItLeft < 0.01 && wetAsItLeft > -0.08 && wetAsItCame < 0.03 && wetAsItCame > -0.08, `its low edge ${(100 * wetAsItLeft).toFixed(1)} cm over the water as the ride leaves it, ${(100 * wetAsItCame).toFixed(1)} as it comes down`);
});

// ---- the fins' share of the side force (createRide's o.fins)
test('fins: with half the side force on them the board is rolled for the other half, and the ride goes the same way to the last bit', () => {
  for (const [face, V] of [[25, 12], [36, 12.4], [45, 11]]) {
    const D = Math.PI / 180, n = [0, Math.cos(face * D), -Math.sin(face * D)], R = createRide(board('stepup'), planeWave({ point: [0, 0, 0], normal: n }), { t: 0, p: [0, 0, 0], v: [V, 0, 0], heading: [1, 0, 0], mass: 73.8, mode: 'stand', lcg: 0.5, fins: FIN_SHARE });
    for (let i = 0; i < 240; i++) { R.step(1 / 240, { mode: 'stand', lcg: 0.5, curvature: 0 }); Object.assign(R.state, { v: [V, 0, 0], p: [0, 0, 0] }); }
    const want = Math.atan((1 - FIN_SHARE) * Math.tan(face * D)) / D; assert.ok(Math.abs(Math.abs(R.state.roll) - want) < 0.5, `face ${face}: rolled ${R.state.roll.toFixed(1)}, ${want.toFixed(1)} asked`);
    assert.ok(Math.sign(R.state.roll) === Math.sign(across(face, V).R.state.roll), 'to the same side');
  }
  // (a turn up and down a rough face, its water running up it)
  const D = 32 * Math.PI / 180, rough = { sample(t, x, y, z, o) { const h = 0.02 * Math.sin(5 * x) + 0.015 * Math.sin(9 * z + 2), n = [-0.1 * Math.cos(5 * x), Math.cos(D), -Math.sin(D)], l = Math.hypot(...n); o.d = Math.max(-0.6, Math.min(0.6, Math.cos(D) * y - Math.sin(D) * z - h)); o.n = n.map(v => v / l); o.u = [0, 3 * Math.sin(D), 3 * Math.cos(D)]; return o; } };
  const run = o => { const R = createRide(board('stepup'), rough, { t: 0, p: [0, 0, 0], v: [11, 0, 0], heading: [1, 0, 0], mass: 70, mode: 'stand', lcg: 0.5, ...o }), out = []; for (let i = 0; i < 360; i++) { R.step(1 / 240, { mode: 'stand', lcg: 0.5, curvature: 0.04 * Math.sin(i / 40) }); const S = R.state; out.push({ way: [...S.p, ...S.v, ...S.h, S.load, S.trim], roll: S.roll, low: R.pose().X[1] }); } return out; };
  const a = run({}), b = run({ fins: FIN_SHARE }); a.forEach((r, i) => assert.deepEqual(b[i].way, r.way)); assert.ok(a.some((r, i) => Math.abs(r.roll - b[i].roll) > 5), 'and lies otherwise');
});

test('fins: over chop a board that shares its side force with them is rolled by that force alone, not further as it gets light', () => {
  // (a face of 32 degrees with waves 0.9 m long along the way, 2 cm high, the board crossing them at 11 m/s: its load swings some fivefold)
  const D = 32 * Math.PI / 180, k = 2 * Math.PI / 0.9, W = { sample(t, x, y, z, o) { const n = [-0.02 * k * Math.cos(k * x), Math.cos(D), -Math.sin(D)], l = Math.hypot(...n); o.d = Math.max(-0.6, Math.min(0.6, Math.cos(D) * y - Math.sin(D) * z - 0.02 * Math.sin(k * x))); o.n = n.map(v => v / l); o.u = [0, 0, 0]; return o; } };
  const run = o => { const R = createRide(board('stepup'), W, { t: 0, p: [0, 0, 0], v: [11, 0, 0], heading: [1, 0, 0], mass: 70, mode: 'stand', lcg: 0.5, patch: [0, 0], ...o }), out = []; for (let i = 0; i < 480; i++) { R.step(1 / 240, { mode: 'stand', lcg: 0.5, curvature: 0 }); const S = R.state; S.v[0] = 11; if (i > 120) out.push({ roll: S.roll, load: S.load, side: Math.atan((1 - FIN_SHARE) * S.lateral / (R.mass * G * S.nShown[1])) / Math.PI * 180 }); } return out; };
  const of = (a, k) => [Math.min(...a.map(r => r[k])), Math.max(...a.map(r => r[k]))], a = run({}), b = run({ fins: FIN_SHARE }), load = of(a, 'load'), ra = of(a, 'roll'), rb = of(b, 'roll'), side = of(b, 'side');
  assert.ok(load[1] > 3 * load[0], `its load goes from ${load[0].toFixed(0)} to ${load[1].toFixed(0)} N`); assert.ok(rb[0] > side[0] - 0.1 && rb[1] < side[1] + 0.1, `rolled ${rb.map(v => v.toFixed(1))}, ${side.map(v => v.toFixed(1))} for the side force`);
  assert.ok(ra[1] - ra[0] > 2 * (rb[1] - rb[0]), `for the load of the moment it goes over ${(ra[1] - ra[0]).toFixed(1)} degrees, for its share ${(rb[1] - rb[0]).toFixed(1)}`);
});

test('fins: held half by them and half by the rolled bottom, a side force costs about the least drag it can', () => {
  // a face's pull along it (and a turn's), held between the two: the bottom's drag is its load's along the way at the trim heeledLift asks for and its skin's (ITTC 1957), the fins' a
  // wing's for its lift (aspect 1.4) and their own skin's; only what of the fins is under the water counts
  const cost = (R, side, share) => {
    const S = R.state, B = R.board, D = Math.PI / 180, q = 0.5 * SEA.rho * S.speed ** 2, weight = R.mass * G * S.n[1], a = Math.atan((1 - share) * side / weight), H = R.heel(a / D);
    const skin = 0.075 / (Math.log10(S.speed * H.front / SEA.nu) - 2) ** 2, hull = weight / Math.cos(a) * Math.tan(H.trim * D) + q * H.area * skin; let A = 0;
    for (const f of B.fins) { const over = Math.max(0, (B.halfWidth(f.s) - f.x - H.width) * Math.sin(a)), deep = f.depth * Math.cos(a); A += 0.5 * f.base * f.depth * (1 + 0.6 * (1 - f.rake)) * Math.max(0, Math.min(1, 1 - over / deep)); }
    return hull + (share * side) ** 2 / (q * A * Math.PI * 1.4) + q * A * 0.01;
  };
  for (const V of [9, 12, 15]) for (const face of [22, 30, 38]) for (const turn of [0, 0.6]) {
    const { R } = across(face, V), side = R.mass * G * (Math.sin(face * Math.PI / 180) + turn), all = Array.from({ length: 21 }, (_, i) => cost(R, side, i / 20)), least = Math.min(...all), half = cost(R, side, FIN_SHARE), say = `${V} m/s, face ${face}, a turn of ${turn} g: `;
    assert.ok(half < 1.06 * least, `${say}half costs ${(half / least).toFixed(3)} of the least`); assert.ok(all[0] > half && all[20] > half, `${say}all on the bottom ${(all[0] / least).toFixed(2)}, all on the fins ${(all[20] / least).toFixed(2)}`);
  }
});

test('dug in deeper than a recorded wave holds its velocity, a ride goes on with the last it knew, or its surface\'s: never a number that is none', () => {
  // level water running at 5 m/s along z, its velocity held to 0.6 m down and its distance told to 0.6 m
  const field = { sample: (x, y, z) => { const held = Math.min(1, Math.max(0, (0.6 + y) / 0.3)); return { d: Math.max(-0.6, Math.min(0.6, y)), n: [0, 1, 0], u: held > 0 ? [0, 0, 5] : [0, 0, 0], held }; } };
  const W = fieldFrames({ frames: [{ t: 0, field }, { t: 9, field }], advect: false });
  for (const [mode, heave] of [['stand', false], ['off', false], ['prone', true], ['sit', true]]) {
    const R = createRide(board('shortboard'), W, { t: 0, p: [0, -1.5, 0], v: [0, 0, 2], heading: [0, 0, 1], mass: 75, mode, heave, asIs: true });
    for (let i = 0; i < 240; i++) { R.step(1 / 240, { mode }); assert.ok([...R.state.p, ...R.state.v].every(Number.isFinite), `${mode}, step ${i}: ${R.state.p} at ${R.state.v}`); }
    assert.ok(R.state.v[2] > 2 && R.state.v[2] < 5.5, `${mode}: carried along by the water, ${R.state.v[2]} m/s of its 5`);
  }
  assert.ok(W.unknown.reads > 0, 'the wave was asked where it holds none');
  // (and beside another wave, the blend is that one's where this one does not know)
  const box = [[-10, -5, -10], [10, 5, 10]], outer = { sample(t, x, y, z, o) { o.d = y; o.n = [0, 1, 0]; o.u = [0, 0, 3]; return o; } }, V = blendWaves(fieldFrames({ frames: [{ t: 0, field }, { t: 9, field }], advect: false, box }), outer, { box, band: 2 }), at = V.sample(1, 9, -2, 0);
  assert.deepEqual([...at.u], [0, 0, 3]); assert.equal(V.sample(1, 9, -0.1, 0, at).u[2], 4);
});

test('read smoothed in time, a frame that holds no velocity at a place says nothing of it: the others\' is read whole, as without smoothing', () => {
  const of = (u, held) => ({ sample: () => ({ d: -0.1, n: [0, 1, 0], u, held }) }), frames = [{ t: 0, field: of([8, 0, 0], 1) }, { t: 0.1, field: of([0, 0, 0], 0) }];
  for (const smooth of [0, 0.2]) assert.ok(Math.abs(fieldFrames({ frames, advect: false, smooth }).sample(0.05, 0, 0, 0).u[0] - 8) < 1e-9, `smooth ${smooth}`);
});
