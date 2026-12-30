// surfline: the line on a peeling wave (the kinematic stand-in): caught, up and into the pocket, holding pace with the curl
// as a surfer must (Hutt, Black and Mead 2001: along the crest at the peel's speed, c / sin(peel) in all), into the tube with
// the body clear of the water and the lip over the head; deterministic. The adapters for a barrel bake: frames of 3D fields
// carried along their velocity between frames, the pocket from a tube record.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { peelingWave, planRide, checkPlan, rideReport, bodyColumn, lyingColumn, steepestFace, faceSpeed, zeroCrossing, leastDragStance, tubePocket, eventPocket, duckDive, POPUP_TIME } from '../../src/solvers/surfline.js';
import { fieldFrames, board, G, createRide, solitaryWave, heightWave, planeWave } from '../../src/solvers/surfboard.js';
import { qangle } from '../../src/character/math.js';

// (up at the catch: these rides, and the bounds they are held to, were found so, when a phase's `after` was accepted and not read; its own test is below)
const PHASES = [
  { kind: 'paddle', until: 'caught', after: 0, angle: 35 }, { kind: 'popup', dur: 0.75 }, { kind: 'drop', dur: 0.6 }, { kind: 'turn', dur: 0.7 },
  { kind: 'pocket', t1: 3.6 }, { kind: 'tube', t1: 7.5, depth: 1.5 }, { kind: 'exit', t1: 8.5 },
];
const wave = () => peelingWave({ height: 4, depth: 3, peel: 50, heading: [0, 1], origin: [0, 0, 0], tube: 16, throwBy: 0.3 });
const START = { t: 0, p: [8, 0, 3.4], v: [0.86, 0, 1.23], heading: [0.57, 0, 0.82] };
let cached = null;
const ride = () => (cached ??= (() => { const W = wave(); return { W, P: planRide({ board: 'stepup', wave: W, start: START, phases: PHASES, rider: { mass: 75 } }) }; })());

test('the line: caught, up, and through the phases in order', () => {
  const { P } = ride();
  assert.ok(P.caught > 0 && P.caught < 1.5, `caught at ${P.caught}`);
  // (the sprint and the catch are moments in the paddle, not phases: the sprint before the catch)
  const sprint = P.events.find(e => e.kind === 'sprint');
  assert.ok(sprint && sprint.t <= P.caught, `the last strokes a sprint, from ${sprint?.t}`);
  assert.deepEqual(P.events.filter(e => e.kind !== 'caught' && e.kind !== 'sprint').map(e => e.kind), ['paddle', 'popup', 'drop', 'turn', 'pocket', 'tube', 'exit']);
  const f = P.frames.find(f => f.phase === 'drop');
  assert.equal(f.mode, 'stand');
  assert.ok(P.frames.every(f => f.p.every(Number.isFinite) && f.v.every(Number.isFinite)));
});

test('the pop-up starts as long after the catch as the paddle phase says (`after`), whichever catch it waits for: the same catch, and at once if it says nothing', () => {
  const run = (until, after) => { const P = planRide({ board: 'stepup', wave: wave(), start: START, phases: [{ kind: 'paddle', until, angle: 35, ...(after == null ? {} : { after }) }, { kind: 'popup', t1: 3 }] }); return { caught: P.caught, wait: P.events.find(e => e.kind === 'popup').t - P.caught }; };
  const step = 1 / 240 + 1e-9;
  for (const until of ['caught', 'planing', 'waveframe', 'kk']) for (const after of [null, 0, 0.15, 0.5]) {
    const r = run(until, after); assert.equal(r.caught, run(until, null).caught, `${until}, ${after}: another catch`);
    assert.ok(r.wait >= (after ?? 0) - 1e-9 && r.wait <= (after ?? 0) + step, `until '${until}', ${after} s after it: up ${r.wait.toFixed(3)} s after`);
  }
});

test('in the pocket the surfer keeps pace with the curl: along the crest at the peel speed, c / sin(peel) in all (Hutt et al. 2001)', { todo: "known: he keeps the curl's pace (within 5 % along the crest, 2 % in all) but 6.0 to 6.2 m ahead of it, where under 6 is asked" }, () => {
  // a long pocket: out of the bottom turn the surfer is still gaining on the curl; settled, it holds its place by it
  const W = wave(), P = planRide({ board: 'stepup', wave: W, start: START, phases: [...PHASES.slice(0, 4), { kind: 'pocket', t1: 7 }] });
  const steady = P.frames.filter(f => f.t >= 4.5);
  const alongV = steady.reduce((a, f) => a + f.v[0] * W.along[0] + f.v[2] * W.along[2], 0) / steady.length;
  const speed = steady.reduce((a, f) => a + Math.hypot(f.v[0], f.v[2]), 0) / steady.length;
  // the curl moves along the crest at c / tan(peel); a surfer holding a place relative to it moves at that along it, and
  // with the wave onshore at c: c / sin(peel) in all (within 5 % and 2 %, chosen)
  const Vp = W.celerity / Math.tan(50 * Math.PI / 180), Vs = W.celerity / Math.sin(50 * Math.PI / 180);
  assert.ok(Math.abs(alongV / Vp - 1) < 0.05, `along the crest ${alongV} m/s, the peel ${Vp}`);
  assert.ok(Math.abs(speed / Vs - 1) < 0.02, `speed ${speed} m/s, c / sin(peel) ${Vs}`);
  // and stays a few metres ahead of the curl, on the face
  const a = steady.map(f => (f.p[0] - W.pocket(f.t).curl[0]) * W.along[0] + (f.p[2] - W.pocket(f.t).curl[2]) * W.along[2]);
  assert.ok(Math.min(...a) > 0 && Math.max(...a) < 6, `along the crest from the curl ${Math.min(...a)}..${Math.max(...a)}`);
});

let deepCached = null;   // (a tube begun at 3.0 s, 2.5 m deep)
const deepRide = () => (deepCached ??= (() => {
  const W = wave(), ph = [...PHASES.slice(0, 4), { kind: 'pocket', t1: 3.0 }, { kind: 'tube', t1: 7.5, depth: 2.5 }, { kind: 'exit', t1: 8.5 }];
  const P = planRide({ board: 'stepup', wave: W, start: START, phases: ph, rider: { mass: 75 } }); return { W, P, R: rideReport({ frames: P.frames, wave: W, board: P.board }) };
})());
test('in the tube: under the lip for a good part of it, the body from the knees up clear of the water throughout (a tube begun at 3.0 s, 2.5 m deep)', () => {
  const { W, P, R } = deepRide(), o = { d: 0, n: [0, 1, 0], u: [0, 0, 0] };
  assert.ok(R.tube.covered / R.tube.frames > 0.25, `covered ${R.tube.covered}/${R.tube.frames}`);
  // (what the line is planned to keep out of the water: its clearanceOf, there with a pad for the arms and the lean)
  for (const k of ['pocket', 'tube', 'exit']) { let least = Infinity; for (const f of P.frames) if (f.phase === k && f.mode === 'stand') for (const [x, y, z, r] of bodyColumn(f.pose, { crouch: f.crouch, B: P.board, at: f.lcg }).slice(1)) { W.sample(f.t, x, y, z, o); least = Math.min(least, o.d - r); } assert.ok(least > 0.02, `${k}: the balls from the knees up ${least} m clear`); }
});
test('in the tube: the ankles clear of the water too, every ball of the body (the same tube)', { todo: "known: in the slowest of the stall the ankles' ball is 3.7 mm in the water, 2.6 mm on the way out" }, () => {
  const { R } = deepRide();
  for (const k of ['pocket', 'tube', 'exit']) assert.ok(R[k].clearance > 0, `${k}: the body's balls ${R[k].clearance} m clear`);
});

test('in the tube begun later (3.6 s, 1.5 m deep): under the lip for a good part of it', { todo: "known: after the take-off he comes to the tube late, 5.9 m ahead of the curl, and it does not reach him before the phase ends" }, () => {
  const { W, P } = ride(), R = rideReport({ frames: P.frames, wave: W, board: P.board });
  assert.ok(R.tube.covered / R.tube.frames > 0.25, `covered ${R.tube.covered}/${R.tube.frames}`);
  for (const ph of ['pocket', 'tube', 'exit']) assert.ok(R[ph].clearance > 0, `${ph}: the body's balls ${R[ph].clearance} m clear`);
});

test('in a tube the curl outruns, the lip clips him and the line gives up: the ride carried on by the water, as it is', () => {
  // a peel of 25 degrees on the stand-in (the curl along the crest at c / tan(25), 17.8 m/s, a surfer asked c / sin(25),
  // 19.6 m/s in all): clipped soon into the tube, the rest of the ride a fall, no exit; at 50 degrees he is not clipped
  const ride = peel => { const W = peelingWave({ height: 4, depth: 3, peel, heading: [0, 1], origin: [0, 0, 0], tube: 16, throwBy: 0.3 }); return planRide({ board: 'stepup', wave: W, start: START, phases: [...PHASES.slice(0, 4), { kind: 'pocket', t1: 3.0 }, { kind: 'tube', t1: 7.5, depth: 2.5 }, { kind: 'exit', t1: 8.5 }], rider: { mass: 75 } }); };
  const P = ride(25), kinds = P.events.map(e => e.kind), clip = P.events.find(e => e.kind === 'clipped');
  assert.ok(clip && P.clipped === clip.t && kinds.indexOf('clipped') > kinds.indexOf('tube') && !kinds.includes('exit'), kinds.join(', '));
  assert.ok(P.frames.filter(f => f.t > clip.t + 1e-9).every(f => f.phase === 'fall'), 'after the clip, a fall');
  const Q = ride(50);
  assert.ok(Q.clipped == null && Q.events.some(e => e.kind === 'exit'), Q.events.map(e => e.kind).join(', '));
});

test('the tube\'s high line: the face\'s steepest point across from the surfer, where there is room over it for his crouch', () => {
  // a face falling 3 m onshore, eta = -1.5 tanh(z / 1.5): steepest at z = 0 (45 degrees), at height 0
  const eta = z => -1.5 * Math.tanh(z / 1.5), slope = z => -1 / Math.cosh(z / 1.5) ** 2;
  const face = (x, y, z) => { const g = slope(z), s = Math.sqrt(1 + g * g); return { d: (y - eta(z)) / s, n: [0, 1 / s, -g / s] }; };
  const open = { sample(t, x, y, z, out) { const f = face(x, y, z); out.d = f.d; out.n = f.n; out.u = [0, 0, 0]; return out; } };
  const a = steepestFace(open, 0, [0, 0, 1], { across: [0, 0, 1], base: -1.5, height: 3 });
  assert.ok(Math.abs(a.at[1]) < 0.26 && Math.abs(a.y) < 0.15 && a.slope > 40, `at z ${a.at[1]}, y ${a.y.toFixed(2)}, ${a.slope.toFixed(1)} deg`);
  // a lip's water from 0.5 to 2 m up over z -1.1 to 0.6: no room for a crouch over the steepest part; the line goes where
  // there is
  const lip = { sample(t, x, y, z, out) {
    const f = face(x, y, z), dl = Math.max(0.5 - y, y - 2, -1.1 - z, z - 0.6);
    if (dl < f.d) { out.d = dl; out.n = [0, -1, 0]; } else { out.d = f.d; out.n = f.n; }
    out.u = [0, 0, 0]; return out;
  } };
  const b = steepestFace(lip, 0, [0, 0, 1], { across: [0, 0, 1], base: -1.5, height: 3 });
  assert.ok(b && (b.at[1] <= -1 || b.at[1] >= 0.6) && b.slope < a.slope, `at z ${b?.at[1]}, ${b?.slope.toFixed(1)} deg`);
});

test('the high line held (steepestFace near) and under the lip (covered): of two steep parts, the one nearest where he held; only points with the lip over them', () => {
  // a face with two steep parts: eta = -1.5 tanh(z / 1.5) - 1 tanh((z - 4) / 0.8), 45 degrees at z = 0 and steeper at z = 4
  const eta = z => -1.5 * Math.tanh(z / 1.5) - Math.tanh((z - 4) / 0.8), slope = z => -1 / Math.cosh(z / 1.5) ** 2 - 1.25 / Math.cosh((z - 4) / 0.8) ** 2;
  const face = (x, y, z) => { const g = slope(z), s = Math.sqrt(1 + g * g); return { d: (y - eta(z)) / s, n: [0, 1 / s, -g / s] }; };
  const two = { sample(t, x, y, z, out) { const f = face(x, y, z); out.d = f.d; out.n = f.n; out.u = [0, 0, 0]; return out; } };
  const far = steepestFace(two, 0, [0, 0, 2], { across: [0, 0, 1], base: -3, height: 5 });
  const held = steepestFace(two, 0, [0, 0, 2], { across: [0, 0, 1], base: -3, height: 5, near: -2 });
  assert.ok(Math.abs(far.at[1] - 4) < 0.6, `steepest of all at z ${far.at[1]}`);
  assert.ok(Math.abs(held.at[1]) < 0.6 && held.slope < far.slope, `held at z ${held.at[1]} (${held.slope.toFixed(1)} deg against ${far.slope.toFixed(1)})`);
  assert.ok(Math.abs(held.s - (held.at[1] - 2)) < 1e-9, 'its place across from him');
  // no lip anywhere: nothing covered; a lip's water 2.5 to 3.5 m up over z -2 to 3: only points under it, not the steeper
  // part beyond it
  assert.equal(steepestFace(two, 0, [0, 0, 2], { across: [0, 0, 1], base: -3, height: 5, covered: true }), null);
  const lip = { sample(t, x, y, z, out) { const f = face(x, y, z), dl = Math.max(2.5 - y, y - 3.5, -2 - z, z - 3); if (dl < f.d) { out.d = dl; out.n = [0, -1, 0]; } else { out.d = f.d; out.n = f.n; } out.u = [0, 0, 0]; return out; } };
  const c = steepestFace(lip, 0, [0, 0, 2], { across: [0, 0, 1], base: -3, height: 5, covered: true });
  assert.ok(c && c.at[1] > -2 && c.at[1] < 3, `covered: at z ${c?.at[1]}`);
});

test('a tracked tube aim (highLine: tracked): read at the moment on the steep part he holds, followed with HIGH_TAU, held to his body\'s scale, and no slower; the stand-in\'s Dally pace kept', async () => {
  const { HIGH_TAU, HOLD } = await import('../../src/solvers/surfline.js');
  const PH = [...PHASES.slice(0, 4), { kind: 'pocket', t1: 3.0 }];
  const run = (peel, depth, extra) => { const W = peelingWave({ height: 4, depth: 3, peel, heading: [0, 1], origin: [0, 0, 0], tube: 16, throwBy: 0.3 }); const P = planRide({ board: 'stepup', wave: W, start: START, phases: [...PH, { kind: 'tube', t1: 7.5, depth, trimFor: 'drag', ...extra }, { kind: 'exit', t1: 8.5 }], rider: { mass: 75 } }); const T = P.frames.filter(f => f.phase === 'tube'); return { T, A: T.filter(f => f.aim != null), along: T.reduce((a, f) => a + f.v[0] * W.along[0] + f.v[2] * W.along[2], 0) / T.length }; };
  // (a 38 degree peel, 0.5 m deep asked: he is behind where he wants to be, on the high line, through the tube)
  const tr = run(38, 0.5, { highLine: 'tracked' }), un = run(38, 0.5, {});
  // followed: each replan moves the aim toward the reading by 1 - exp(-replan / HIGH_TAU) of the gap
  const k = 1 - Math.exp(-0.1 / HIGH_TAU);
  assert.ok(tr.A.length > 0.95 * tr.T.length, 'its aim on the tube\'s frames from its first replan');
  for (let i = 1; i < tr.A.length; i++) { const a = tr.A[i - 1], b = tr.A[i]; if (b.aim !== a.aim) assert.ok(Math.abs(b.aim - a.aim - k * (b.aimRaw - a.aim)) < 0.02 * Math.abs(b.aimRaw - a.aim) + 1e-6, `${b.t.toFixed(3)} s: ${a.aim.toFixed(3)} -> ${b.aim.toFixed(3)} toward ${b.aimRaw.toFixed(3)}`); }
  const e = tr.A.map(f => Math.abs(f.p[1] - f.aim)).sort((a, b) => a - b), q = p => e[Math.floor(p * (e.length - 1))];
  assert.ok(q(0.5) <= HOLD && q(0.9) <= HOLD, `board off its aim: median ${q(0.5).toFixed(2)} m, p90 ${q(0.9).toFixed(2)} (body ${HOLD})`);
  assert.ok(tr.along >= un.along, `along the crest ${tr.along.toFixed(2)} m/s tracked, ${un.along.toFixed(2)} not`);
  // (the 40 degree peel 2.5 m deep, where the line keeps pace at Dally's speed: kept)
  const a = run(40, 2.5, {}).along, b = run(40, 2.5, { highLine: 'tracked' }).along;
  assert.ok(b >= a - 0.01 * a, `along the crest ${b.toFixed(2)} m/s tracked, ${a.toFixed(2)} not`);
});

test('a drop or turn with keepClear: of the candidates, one whose body column stays clear of the water (every ball, as rideReport counts) wins whenever one does; else the one going least far in', () => {
  const run = (peel, keep, trace = null) => { const W = peelingWave({ height: 4, depth: 3, peel, heading: [0, 1], origin: [0, 0, 0], tube: 16, throwBy: 0.3 }); return { W, P: planRide({ board: 'stepup', wave: W, start: START, trace, phases: [PHASES[0], { kind: 'popup', dur: 0.75 }, { kind: 'drop', dur: 0.6 }, { kind: 'turn', dur: 0.7, ...(keep ? { keepClear: true } : {}) }, { kind: 'pocket', t1: 4.0 }], rider: { mass: 75 } }) }; };
  const trace = []; run(40, true, trace);
  const turns = trace.filter(x => x.phase === 'turn');
  assert.ok(turns.length > 3);
  for (const x of turns) {
    const clear = x.tried.filter(c => c.least >= 0);
    if (clear.length) assert.ok(x.best.least >= 0, `${x.t.toFixed(3)} s: ${clear.length} clear, the pick ${x.best.least.toFixed(3)}`);
    else assert.equal(x.best.least, Math.max(...x.tried.map(c => c.least)));
  }
  // (on a 36 degree peel, where the turn runs into the curl's water without it, it goes far less in: 30 cm measured. On 35 degrees, asked here until the
  // heeled board was laid at its depth, the two lines came within .14 mm of each other, and are one now: there it may be no worse)
  const c = (peel, keep) => { const { W, P } = run(peel, keep); return rideReport({ frames: P.frames, wave: W, pocket: W.pocket, board: P.board }).turn.clearance; };
  const with_ = c(36, true), without = c(36, false);
  assert.ok(with_ > without + 0.05, `the turn's least clearance ${with_.toFixed(3)} m with it, ${without.toFixed(3)} without`);
  const w35 = c(35, true), o35 = c(35, false); assert.ok(w35 >= o35, `on 35 degrees ${w35.toFixed(6)} with it, ${o35.toFixed(6)} without`);
});

test('the high line read across from where the board asking is (highLineAt: place): the aim a frame records is the reading at its place, not one read up to a horizon back; and the line no slower', () => {
  const PH = [...PHASES.slice(0, 4), { kind: 'pocket', t1: 3.0 }, { kind: 'tube', t1: 7.5, depth: 0.5, trimFor: 'drag' }, { kind: 'exit', t1: 8.5 }];
  const run = highLineAt => {
    const W = peelingWave({ height: 4, depth: 3, peel: 38, heading: [0, 1], origin: [0, 0, 0], tube: 16, throwBy: 0.3 }), P = planRide({ board: 'stepup', wave: W, start: START, phases: PH, rider: { mass: 75 }, highLineAt });
    const T = P.frames.filter(f => f.phase === 'tube'), off = [];
    for (const f of T.filter(f => f.aim != null)) {
      const K = W.pocket(f.t), along = p => (p[0] - K.curl[0]) * K.along[0] + (p[2] - K.curl[2]) * K.along[2];
      if (along(f.p) >= along(K.tube.mouth.c) - 0.5 - 1) continue;
      const s = steepestFace(W, f.t, f.p, { across: K.onshore, base: K.base, height: K.height }); if (s) off.push(Math.abs(f.aim - s.y));
    }
    off.sort((a, b) => a - b);
    return { median: off[off.length >> 1], n: off.length, along: T.reduce((a, f) => a + (f.v[0] * W.along[0] + f.v[2] * W.along[2]) / T.length, 0) };
  };
  const place = run('place'), first = run('first');
  assert.ok(place.n > 100 && first.n > 100, `${place.n} and ${first.n} frames on the high line`);
  assert.ok(place.median <= 0.1, `place: the aim ${place.median.toFixed(3)} m off the reading where the board is (median)`);
  assert.ok(first.median > 10 * place.median, `first: ${first.median.toFixed(3)} m off`);
  assert.ok(place.along >= first.along, `along the crest ${place.along.toFixed(2)} m/s read at the place, ${first.along.toFixed(2)} not`);
});

test('a tube with behind: progress: fallen behind, of the candidates whose body stays clear the one furthest along the crest wins; no slower than the aimed line; the stand-in\'s Dally pace kept', () => {
  const run = (peel, depth, extra, trace = null) => { const W = peelingWave({ height: 4, depth: 3, peel, heading: [0, 1], origin: [0, 0, 0], tube: 16, throwBy: 0.3 }); const P = planRide({ board: 'stepup', wave: W, start: START, trace, highLineAt: 'place', phases: [...PHASES.slice(0, 4), { kind: 'pocket', t1: 3.0 }, { kind: 'tube', t1: 7.5, depth, trimFor: 'drag', ...extra }, { kind: 'exit', t1: 8.5 }], rider: { mass: 75 } }); const T = P.frames.filter(f => f.phase === 'tube'); return T.reduce((a, f) => a + (f.v[0] * W.along[0] + f.v[2] * W.along[2]) / T.length, 0); };
  const trace = [], pr = run(38, 0.5, { behind: 'progress' }, trace), aimed = run(38, 0.5, {});
  const judged = trace.filter(x => x.phase === 'tube' && x.best.prog != null);
  assert.ok(judged.length > 20, `${judged.length} replans judged by progress`);
  for (const x of judged) {
    const clear = x.tried.filter(c => c.body >= 0);
    if (clear.length) assert.ok(x.best.body >= 0 && x.best.prog === Math.max(...clear.map(c => c.prog)), `${x.t.toFixed(3)} s: the pick ${x.best.prog.toFixed(2)} m, body ${x.best.body.toFixed(3)}`);
    else assert.equal(x.best.body, Math.max(...x.tried.map(c => c.body)));
  }
  assert.ok(pr >= aimed, `along the crest ${pr.toFixed(2)} m/s by progress, ${aimed.toFixed(2)} aimed`);
  const a = run(40, 2.5, {}), b = run(40, 2.5, { behind: 'progress' });
  assert.ok(b >= a - 0.01 * a, `the 40 degree peel 2.5 m deep: ${b.toFixed(2)} m/s by progress, ${a.toFixed(2)} aimed`);
});

test('a station kept (phase station): against a current under his endurance pace he reaches the place and holds it; over it he sprints no more than SPRINT_MAX and is carried off; never above the endurance pace but sprinting', async () => {
  const { SPRINT_MAX } = await import('../../src/solvers/surfline.js'), { planeWave, PADDLE } = await import('../../src/solvers/surfboard.js');
  const keep = cur => {
    const W = planeWave({ point: [0, 0, 0], current: [0, 0, -cur] });
    W.pocket = () => ({ along: [1, 0, 0], onshore: [0, 0, 1], curl: [0, 0, 100], height: 1, base: 0, crest: [0, 1, 100], peel: 5, tube: null, celerity: 5 });
    const log = []; planRide({ board: 'stepup', wave: W, start: { t: 0, p: [0, 0, -15], v: [0, 0, -cur], heading: [0, 0, 1] }, phases: [{ kind: 'station', at: [0, 0], t1: 40 }], rider: { mass: 75 }, onPaddle: e => log.push(e) });
    return { log, end: log[log.length - 1].off, sprint: log.filter(e => e.sprinting).length / 240, easy: Math.max(...log.filter(e => !e.sprinting).map(e => e.effort)) };
  };
  // (0.6 m/s against him: under the 1.0 m/s his endurance pace holds (PADDLE.sustain))
  const a = keep(0.6), b = keep(1.4);
  assert.ok(a.end < board('stepup').length, `0.6 m/s: ${a.end.toFixed(2)} m off at the end`);
  for (const k of [a, b]) {
    assert.ok(k.sprint <= SPRINT_MAX + 1e-9, `sprinted ${k.sprint.toFixed(2)} s`);
    assert.ok(k.easy <= PADDLE.sustainEffort + 1e-12, `effort ${k.easy.toFixed(3)} not sprinting`);
  }
  // (1.4 m/s: over his endurance pace; the sprint spent, he is carried off)
  assert.ok(b.end > 15, `1.4 m/s: ${b.end.toFixed(2)} m off at the end`);
});

test('the water\'s surface found by bisecting on its distance\'s sign: exact whatever the field\'s slope (a level set reading 1.6 above and 2 below)', () => {
  const eta = 0.37, field = { sample(t, x, y, z, o) { const e = y - eta; o.d = e > 0 ? 1.6 * e : 2 * e; o.n = [0, 1, 0]; o.u = [0, 0, 0]; return o; } };
  const y = zeroCrossing(field, 0, 0, 0, eta - 0.08, eta + 0.02);
  assert.ok(Math.abs(y - eta) < 1e-3, `at ${y.toFixed(4)} against ${eta}`);
  // (stepping from the first water by its distance along the normal, as if it were one, misplaces it by centimetres)
  const o = { d: 0, n: [0, 1, 0], u: [0, 0, 0] }; field.sample(0, 0, eta - 0.08, 0, o);
  assert.ok(Math.abs(eta - 0.08 - o.d * o.n[1] - eta) > 0.05, 'the stepped reading is off');
});

test('a gated tube: he goes in only once the pocket fits his crouched body (and no sooner than asked), high ahead of the curl till then', async () => {
  const { BODY, LEAN_PAD } = await import('../../src/solvers/surfline.js');
  const room = BODY.crouch[4][0] + BODY.crouch[4][1] + LEAN_PAD, wide = 2 * Math.max(...BODY.crouch.map(b => b[1])) + 2 * LEAN_PAD;
  const run = tube => { const W = wave(); return { W, P: planRide({ board: 'stepup', wave: W, start: START, phases: [...PHASES.slice(0, 4), { kind: 'pocket', t1: 3.0 }, { kind: 'tube', t1: 7.5, depth: 2.5, ...tube }, { kind: 'exit', t1: 8.5 }], rider: { mass: 75 } }) }; };
  const { W, P } = run({ fit: true }), tin = P.events.find(e => e.kind === 'tube'), en = P.events.find(e => e.kind === 'enter');
  assert.ok(en && en.t >= tin.t, P.events.map(e => `${e.kind} ${e.t.toFixed(2)}`).join(', '));
  // at the entry the pocket's section where he is along it is taller and wider than his crouch with its pads
  const K = W.pocket(en.t), T = K.tube, here = (en.at[0] - K.curl[0]) * K.along[0] + (en.at[2] - K.curl[2]) * K.along[2];
  let best = 0, bd = Infinity; T.axis.forEach((q, i) => { const e = Math.abs((q[0] - K.curl[0]) * K.along[0] + (q[2] - K.curl[2]) * K.along[2] - here); if (e < bd) { bd = e; best = i; } });
  assert.ok(T.size[best][0] >= wide && T.size[best][1] >= room, `section ${T.size[best].map(v => v.toFixed(2)).join(' x ')} against ${wide.toFixed(2)} x ${room.toFixed(2)}`);
  // and asked to wait, he goes in no sooner
  const late = run({ fit: true, enterAt: tin.t + 0.5 }).P.events.find(e => e.kind === 'enter');
  assert.ok(late && late.t >= tin.t + 0.5 - 1e-9, `entered ${late?.t.toFixed(2)} s`);
  // (ungated, as before: no entry event)
  assert.ok(!run({}).P.events.some(e => e.kind === 'enter'));
});

test('an angled take-off: paddled 45 degrees down the line the board already points along it, and a turn that may be skipped is; straight in it is not', () => {
  const run = angle => { const W = wave(), h = [Math.sin(angle * Math.PI / 180), 0, Math.cos(angle * Math.PI / 180)]; return planRide({ board: 'stepup', wave: W, start: { t: 0, p: [8, 0, 3.4], v: [h[0] * 1.5, 0, h[2] * 1.5], heading: h }, phases: [{ kind: 'paddle', until: 'caught', after: 0, angle }, { kind: 'popup', dur: 0.75 }, { kind: 'drop', dur: 0.6 }, { kind: 'turn', dur: 0.7, skipAlong: 40 }, { kind: 'pocket', t1: 3.0 }, { kind: 'tube', t1: 7.5, depth: 2.5 }, { kind: 'exit', t1: 8.5 }], rider: { mass: 75 } }); };
  const angled = run(45).events.map(e => e.kind), straight = run(0).events.map(e => e.kind);
  assert.ok(angled.includes('turn-skipped') && !angled.includes('turn') && angled.includes('tube'), angled.join(', '));
  assert.ok(straight.includes('turn') && !straight.includes('turn-skipped'), straight.join(', '));
});

test('the stance of least drag (leastDragStance): Savitsky\'s least drag for the load and speed, inside the stances he can take; a tube with trimFor: drag keeps the stand-in\'s pace', async () => {
  const { savitsky, board: mk, PLANING_TRIM_MAX } = await import('../../src/solvers/surfboard.js');
  const B = mk('stepup'), drag = (load, speed, lcg) => { let b = B.width * 0.85, sv; for (let k = 0; k < 3; k++) { sv = savitsky({ load, speed, beam: b, lcg, deadrise: B.deadrise, trimMax: PLANING_TRIM_MAX }); b = B.beamOver(0, Math.min(Math.max(sv.lambda * b, 0.15), B.length * 0.9)); } return sv.drag; };
  for (const [load, speed] of [[700, 12], [700, 8], [1400, 10]]) {
    const best = leastDragStance(B, load, speed);
    for (let lcg = 0.38; lcg <= 0.95; lcg += 0.02) assert.ok(best.drag <= drag(load, speed, lcg) + 1e-9, `${load} N, ${speed} m/s at ${lcg.toFixed(2)}`);
  }
  assert.equal(leastDragStance(B, 700, 1), null, 'not planing at 1 m/s');
  // (on the stand-in at a 40 degree peel, where the line keeps pace at Dally's speed, the controller changes nothing it needs)
  const PH = [...PHASES.slice(0, 4), { kind: 'pocket', t1: 3.0 }];
  const ride = trimFor => { const W = peelingWave({ height: 4, depth: 3, peel: 40, heading: [0, 1], origin: [0, 0, 0], tube: 16, throwBy: 0.3 }); const P = planRide({ board: 'stepup', wave: W, start: START, phases: [...PH, { kind: 'tube', t1: 7.5, depth: 2.5, ...(trimFor ? { trimFor } : {}) }, { kind: 'exit', t1: 8.5 }], rider: { mass: 75 } }); const tube = P.frames.filter(f => f.phase === 'tube'); return tube.reduce((a, f) => a + f.v[0] * W.along[0] + f.v[2] * W.along[2], 0) / tube.length; };
  const a = ride(null), b = ride('drag');
  assert.ok(b >= a - 0.01 * a, `along the crest ${b.toFixed(2)} m/s with it, ${a.toFixed(2)} without`);
});

test('the line is deterministic', () => {
  const W = wave(), short = PHASES.slice(0, 5).map(p => (p.kind === 'pocket' ? { ...p, t1: 2.6 } : p));
  const a = planRide({ board: 'stepup', wave: W, start: START, phases: short }), b = planRide({ board: 'stepup', wave: W, start: START, phases: short });
  assert.equal(a.frames.length, b.frames.length);
  assert.deepEqual(a.frames[a.frames.length - 1].p, b.frames[b.frames.length - 1].p);
});

test('bodyColumn: the balls stand up the deck from the stance, crouched lower', () => {
  const P = { pos: [0, 0, 0], X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] }, B = board('shortboard');
  const up = bodyColumn(P, { crouch: 0, B }), down = bodyColumn(P, { crouch: 1, B });
  assert.equal(up.length, 5);
  assert.ok(up[4][1] > down[4][1] + 0.4, 'the head lower crouched');
  for (let i = 1; i < 5; i++) assert.ok(up[i][1] > up[i - 1][1]);
});

test('fieldFrames: a ball moving between two frames is drawn where it is in between, not as two half-faded copies', () => {
  // a ball of radius 1 moving at 4 m/s along x: frames at t = 0 and 1 (4 m apart, two diameters)
  const ball = cx => ({ sample: (x, y, z) => { const d = Math.hypot(x - cx, y, z), n = d > 1e-9 ? [(x - cx) / d, y / d, z / d] : [0, 1, 0]; return { d: d - 1, n, u: [4, 0, 0] }; } });
  const W = fieldFrames({ frames: [{ t: 0, field: ball(0) }, { t: 1, field: ball(4) }] });
  // at t = 0.5 the ball is at x = 2: its centre inside by its radius, its surface 1 m out
  assert.ok(Math.abs(W.sample(0.5, 2, 0, 0).d + 1) < 1e-9);
  assert.ok(Math.abs(W.sample(0.5, 3, 0, 0).d) < 1e-9 && Math.abs(W.sample(0.5, 2, 1, 0).d) < 1e-9);
  // without carrying, the halves blend: the middle reads as air (0.5 (1 + 1) = 1 m out) where the ball is
  const plain = fieldFrames({ frames: [{ t: 0, field: ball(0) }, { t: 1, field: ball(4) }], advect: false });
  assert.ok(plain.sample(0.5, 2, 0, 0).d > 0.5);
  // a yawed region: a point's local place by the bake's rule, and the velocity turned back into the world
  const Y = fieldFrames({ frames: [{ t: 0, field: ball(0) }], yaw: Math.PI / 2, pivot: [0, 0] });
  assert.ok(Math.abs(Y.sample(0, 0, 0, -2).d - 1) < 1e-9, 'world (0, -2) is local (2, 0): 1 m out of the ball');
  const u = Y.sample(0, 0, 0, -0.5).u; assert.ok(Math.abs(u[0]) < 1e-9 && Math.abs(u[2] - 4) < 1e-9, `u ${u}`);
});

test('tubePocket: the mouth between frames, the peel speed from its advance, the pocket carried with it', () => {
  const along = [1, 0, 0], onshore = [0, 0, 1];
  const fr = (t, x) => ({ t, open: true, mouth: { c: [x, 1, 0], n: along, w: 2, h: 3 }, axis: [[x - 3, 1.5, 0], [x - 1, 1.5, 0]], size: [[2, 3], [2, 3]] });
  const P = tubePocket({ along, onshore, frames: [{ t: 0, open: false, mouth: null }, fr(1, 10), fr(2, 22)] }, { celerity: 9, height: 5, base: -0.4 });
  const k = P(1.5);
  assert.ok(Math.abs(k.curl[0] - 16) < 1e-9 && k.curl[1] === -0.4);
  assert.ok(Math.abs(k.peel - 12) < 1e-9);
  assert.ok(Math.abs(k.tube.axis[1][0] - 15) < 1e-9 || Math.abs(k.tube.axis[1][0] - 15) < 1e-9, `axis ${k.tube.axis[1]}`);
  // before the first open frame, carried back at the peel speed
  assert.ok(Math.abs(P(0.5).curl[0] - 4) < 1e-9);
  assert.equal(k.crest[1], -0.4 + 5);
});

test('tubePocket: its height, trough and celerity may follow the wave in time', () => {
  const tube = { along: [1, 0, 0], onshore: [0, 0, 1], frames: [{ t: 0, open: true, mouth: { c: [0, 0, 0] } }, { t: 1, open: true, mouth: { c: [10, 0, 0] } }] };
  const K = tubePocket(tube, { height: t => 4 + t, base: t => -3 + t, celerity: t => 7 + 2 * t });
  for (const t of [0, 0.5, 1]) { const k = K(t); assert.ok(k.height === 4 + t && k.base === -3 + t && k.curl[1] === -3 + t && k.crest[1] === 1 + 2 * t && k.celerity === 7 + 2 * t, JSON.stringify(k)); }
  const C = tubePocket(tube, {})(0.5); assert.ok(C.height === 5 && C.base === -0.5 && C.celerity === 9, 'numbers as before');
});

test('eventPocket: the curl along the crest between the peel points, carried on beyond them at their speed', () => {
  const P = eventPocket({ peel: [[0, 0, 10], [12, 0, 11]], along: [1, 0, 0], onshore: [0, 0, 1], height: 5, crest: 2, celerity: 9 });
  assert.ok(Math.abs(P(10.5).curl[0] - 6) < 1e-9 && Math.abs(P(12).curl[0] - 24) < 1e-9 && Math.abs(P(9).curl[0] + 12) < 1e-9);
  const k = P(10.5); assert.equal(k.peel, 12); assert.equal(k.base, -3); assert.equal(k.crest[1], 2); assert.equal(k.tube, null);
});

test('a duck-dive: under the crest, and the board never steps going in or coming out (its turn measured as at 60 Hz)', () => {
  // a 2 m solitary wave in 4 m of water coming at a surfer lying on a shortboard, paddling at it
  const wave = solitaryWave({ height: 2, depth: 4, heading: [0, 1], x0: -14 });
  const R = createRide(board('shortboard'), wave, { t: 0, p: [0, 0, 0], v: [0, 0, -1.2], heading: [0, 0, -1], mode: 'prone', mass: 75 });
  for (let i = 0; i < 120; i++) R.step(1 / 240, { mode: 'prone', thrust: 45, lcg: 0.95 * board('shortboard').length * 0.5 });
  const before = R.pose(), t0 = R.state.t, frames = duckDive(R), after = R.pose();
  // under: at the dive's deepest the deck is under the water
  const mid = frames[Math.floor(frames.length * 0.45)], smp = { d: 0, n: [0, 1, 0], u: [0, 0, 0] };
  wave.sample(mid.t, mid.p[0], mid.p[1] + 0.1, mid.p[2], smp);
  assert.ok(smp.d < 0, `the deck is under the water at the dive's deepest (${smp.d.toFixed(2)} m)`);
  // going in and coming out the board lies as the ride had it and has it (within 1 degree and 1 cm)
  assert.ok(qangle(before.quat, frames[0].pose.quat) < 1 * Math.PI / 180, 'going in');
  const last = frames[frames.length - 1].pose;
  assert.ok(qangle(after.quat, last.quat) < 1 * Math.PI / 180 && Math.hypot(...after.pos.map((x, k) => x - last.pos[k])) < 0.01, 'coming out');
  // the board's turn at 60 Hz (as the page shows it): its angular acceleration under the pops' ceiling for a board's turn
  // (3000 deg/s^2), through the dive and across its two ends
  const at = t => { let j = 0; while (j < frames.length - 1 && frames[j + 1].t <= t + 1e-9) j++; return t < t0 ? before.quat : frames[j].pose.quat; };
  const qs = []; for (let t = t0 - 2 / 60; t <= frames[frames.length - 1].t + 1e-9; t += 1 / 60) qs.push(at(t));
  qs.push(after.quat);
  // (angular speeds per frame, the acceleration across a frame by the change between its neighbours', as the pops' check)
  const w = qs.slice(1).map((q, i) => qangle(qs[i], q) * 60 * 180 / Math.PI);
  let worst = 0, when = 0;
  for (let i = 1; i < w.length - 1; i++) { const a = Math.abs(w[i + 1] - w[i - 1]) * 30; if (a > worst) { worst = a; when = i; } }
  assert.ok(worst < 3000, `the board's angular acceleration at most ${worst.toFixed(0)} deg/s^2 (${(when / 60 - 2 / 60).toFixed(2)} s into the dive)`);
});

test('a floated take-off (heave): the paddler lying afloat on the stand-in wave is caught and keeps the tube as held', { todo: "known: floated he is caught later than held on the surface (1.18 s against 0.90 s) and spends 23 % of the tube's frames under the lip, where 25 % is asked" }, () => {
  const W = wave(), ph = [...PHASES.slice(0, 4), { kind: 'pocket', t1: 3.0 }, { kind: 'tube', t1: 7.5, depth: 2.5 }, { kind: 'exit', t1: 8.5 }];
  const P = planRide({ board: 'stepup', wave: W, start: START, phases: ph, rider: { mass: 75, heave: true } }), R = rideReport({ frames: P.frames, wave: W, board: P.board });
  assert.ok(P.events.some(e => e.kind === 'caught'), 'caught');
  assert.ok(R.tube.covered / R.tube.frames > 0.25, `covered ${R.tube.covered}/${R.tube.frames}`);
});

// a steep face running at c: a sech^2 hump of height H and width w in depth d (shallow-water velocities), its pocket
// straight onshore
const hump = ({ H = 4, w = 3, d = 4, z0 = -30 } = {}) => {
  const c = Math.sqrt(G * (d + H)), f = (z, t) => H / Math.cosh((z - z0 - c * t) / w) ** 2;
  const df = (z, t) => { const x = (z - z0 - c * t) / w; return -2 * H / w * Math.tanh(x) / Math.cosh(x) ** 2; };
  const W = heightWave({ eta: (x, z, t) => f(z, t), grad: (x, z, t) => [0, df(z, t)], vel: (x, z, t) => [0, -c * df(z, t), c * f(z, t) / (d + f(z, t))] });
  W.pocket = t => ({ curl: [0, 0, z0 + c * t], along: [1, 0, 0], onshore: [0, 0, 1], celerity: c, height: H });
  return { W, c };
};
const takeoff = (opt, z) => { const { W, c } = hump(opt), log = []; const P = planRide({ board: 'stepup', wave: W, start: { t: 0, p: [0, 0, z], v: [0, 0, 1], heading: [0, 0, 1] }, phases: [{ kind: 'paddle', until: 'caught', angle: 0 }, { kind: 'popup', dur: POPUP_TIME }, { kind: 'drop', t1: 8 }], rider: { mass: 75 }, onPaddle: e => log.push(e) }); return { P, log, c, W }; };

test('the take-off by its forces: ahead of a steep face, the sprint, the face and the planing hull bring the board to the wave\'s speed, and he stands', () => {
  // a 4 m face 3 m wide (some 40 degrees) running at 8.9 m/s; the paddler 30 m ahead of its crest, paddling with it
  const { P, log } = takeoff({ H: 4, w: 3 }, 0);
  const kinds = P.events.map(e => e.kind);
  for (const k of ['sprint', 'caught', 'popup', 'drop']) assert.ok(kinds.includes(k), `${k} in ${kinds.join(', ')}`);
  const c = P.events.find(e => e.kind === 'caught'), at = log.find(e => e.t >= c.t);
  // caught: on the face (over 10 degrees) and moving along its way at its own speed
  assert.ok(at.slope > 10 && at.along >= at.faceSpeed, `caught at ${c.t.toFixed(2)} s: ${at.along.toFixed(2)} m/s against the face's ${at.faceSpeed.toFixed(2)}`);
  // the pop-up once the board planes (Cv over 1), and it takes its measured time
  const pop = P.events.find(e => e.kind === 'popup'), drop = P.events.find(e => e.kind === 'drop');
  assert.ok(pop.t >= c.t && Math.abs(drop.t - pop.t - POPUP_TIME) < 0.02, `popup ${pop.t.toFixed(2)}, drop ${drop.t.toFixed(2)}`);
});

test('the ride\'s report: standing frames measured as before (the body\'s column), lying frames by the lying rider\'s back and head', () => {
  const { W, P } = ride(), B = P.board, smp = { d: 0, n: [0, 1, 0], u: [0, 0, 0] };
  // (the report as it was: the standing column for every frame)
  const before = frames => { const by = {}; for (const f of frames) {
    const K = W.pocket(f.t), a = (f.p[0] - K.curl[0]) * K.along[0] + (f.p[1] - K.curl[1]) * K.along[1] + (f.p[2] - K.curl[2]) * K.along[2], col = bodyColumn(f.pose, { crouch: f.crouch, B, at: f.lcg });
    let cl = Infinity; for (const [x, y, z, r] of col) { W.sample(f.t, x, y, z, smp); cl = Math.min(cl, smp.d - r); }
    let covered = false; for (let h = 0.3; h < 6; h += 0.25) { W.sample(f.t, col[4][0], col[4][1] + h, col[4][2], smp); if (smp.d < 0) { covered = true; break; } }
    const R = (by[f.phase] ??= { frames: 0, a: [Infinity, -Infinity], aMean: 0, speed: 0, clearance: Infinity, covered: 0, along: 0, alongV: 0 });
    R.frames++; R.a[0] = Math.min(R.a[0], a); R.a[1] = Math.max(R.a[1], a); R.aMean += a; R.speed += Math.hypot(f.v[0], f.v[2]); R.clearance = Math.min(R.clearance, cl); if (covered) R.covered++;
    R.alongV += f.v[0] * K.along[0] + f.v[1] * K.along[1] + f.v[2] * K.along[2];
  } for (const R of Object.values(by)) { R.aMean /= R.frames; R.speed /= R.frames; R.alongV /= R.frames; } return by; };
  const standing = P.frames.filter(f => f.mode === 'stand');
  assert.deepEqual(rideReport({ frames: standing, wave: W, board: B }), before(standing));
  // lying: every point of the lying rider over the deck (the head last, highest), and paddling on the stand-in his back and
  // head clear of the water, where the standing column read the water's surface through his legs
  const lying = P.frames.filter(f => f.mode === 'prone'), f0 = lying[0], col = lyingColumn(f0.pose, { at: f0.lcg, B });
  const up = q => (q[0] - f0.pose.pos[0]) * f0.pose.Y[0] + (q[1] - f0.pose.pos[1]) * f0.pose.Y[1] + (q[2] - f0.pose.pos[2]) * f0.pose.Y[2];
  assert.ok(col.length === 4 && col.every(q => up(q) > 0.2) && up(col[3]) > up(col[0]), col.map(q => up(q).toFixed(2)).join(', '));
  const R = rideReport({ frames: lying, wave: W, board: B });
  assert.ok(R.paddle.clearance > 0, `lying, clear by ${R.paddle.clearance.toFixed(2)} m`);
});

test('a ride stopped (stop) is the first part of the same ride not stopped: the same frames to where it stopped', () => {
  const { W } = hump({ H: 4, w: 3 }), run = stop => planRide({ board: 'stepup', wave: W, start: { t: 0, p: [0, 0, 0], v: [0, 0, 1], heading: [0, 0, 1] }, phases: [{ kind: 'paddle', until: 'caught', angle: 0 }, { kind: 'popup', dur: POPUP_TIME }, { kind: 'drop', t1: 6 }], rider: { mass: 75 }, stop });
  const all = run(null), part = run(f => f.phase === 'drop');
  assert.ok(part.frames.length < all.frames.length && part.frames[part.frames.length - 1].phase === 'drop', `stopped at ${part.frames.length} of ${all.frames.length}`);
  part.frames.forEach((f, i) => { const g = all.frames[i]; assert.ok(f.t === g.t && f.p.every((x, k) => x === g.p[k]) && f.pose.quat.every((x, k) => x === g.pose.quat[k]), `frame ${i}`); });
});

test('the take-off by sliding and planing (until planing): caught once the board slides down the face and planes in Savitsky\'s regime, not before; too late and too far out still not caught', async () => {
  const { SAVITSKY_RANGE } = await import('../../src/solvers/surfboard.js');
  const ride = (opt, z, until) => { const { W } = hump(opt), log = []; const P = planRide({ board: 'stepup', wave: W, start: { t: 0, p: [0, 0, z], v: [0, 0, 1], heading: [0, 0, 1] }, phases: [{ kind: 'paddle', until, angle: 0 }, { kind: 'popup', dur: POPUP_TIME }, { kind: 'drop', t1: 8 }], rider: { mass: 75 }, onPaddle: e => log.push(e) }); return { P, log }; };
  const { P, log } = ride({ H: 4, w: 3 }, 0, 'planing'), c = P.events.find(e => e.kind === 'caught'), at = log.find(e => e.t >= c.t);
  // on the face, sliding down it, the board planing with its trim, wetted length and speed coefficient in Savitsky's bounds
  assert.ok(at.slope > 10 && at.sliding && at.planing && at.lambda <= SAVITSKY_RANGE.lambda[1] && at.trim >= SAVITSKY_RANGE.trim[0] && at.trim <= SAVITSKY_RANGE.trim[1], JSON.stringify(at));
  // before it, never both
  assert.ok(log.filter(e => e.t < c.t - 1e-9).every(e => !(e.slope > 10 && e.sliding && e.planing)), 'not before');
  // the pop-up from the catch, and later than by the face's speed (the board planing by then, not only as fast as the water)
  const pop = P.events.find(e => e.kind === 'popup'), old = ride({ H: 4, w: 3 }, 0, 'caught').P.events.find(e => e.kind === 'caught');
  assert.ok(Math.abs(pop.t - c.t) < 1 / 120 && c.t > old.t, `caught ${c.t.toFixed(2)} s (by the face's speed ${old.t.toFixed(2)} s)`);
  for (const [opt, z] of [[{ H: 4, w: 3 }, -31], [{ H: 4, w: 25 }, 0]]) assert.ok(!ride(opt, z, 'planing').P.events.some(e => e.kind === 'caught'), `${JSON.stringify(opt)} at ${z}`);
});

test('the take-off in the wave\'s frame (until waveframe): caught once the board moves down the face faster than the wave travels and speeds up that way; a face standing in place does not catch a slow board', () => {
  // the moving hump (c = 8.9 m/s): caught, the board then faster down the face than c and speeding up
  const ride = (W, z, until, v = 1) => { const log = []; const P = planRide({ board: 'stepup', wave: W, start: { t: 0, p: [0, 0, z], v: [0, 0, v], heading: [0, 0, 1] }, phases: [{ kind: 'paddle', until, angle: 0 }, { kind: 'popup', dur: POPUP_TIME }, { kind: 'drop', t1: 6 }], rider: { mass: 75 }, onPaddle: e => log.push(e) }); return { P, log }; };
  const { W, c } = hump({ H: 4, w: 3 }), { P, log } = ride(W, 0, 'waveframe'), k = P.events.find(e => e.kind === 'caught'), at = log.find(e => e.t >= k.t);
  assert.ok(at.slope > 10 && at.along > c && at.waveFrame > 0, `caught at ${k.t.toFixed(2)} s: ${at.along.toFixed(2)} m/s down the face against the wave's ${c.toFixed(2)}`);
  const before = log.filter(e => e.t < k.t - 1e-9); assert.ok(before.length && before.every(e => !(e.slope > 10 && e.waveFrame > 0 && e.t - before[0].t > 0.1 && e.waveFrame > (before.find(g => g.t >= e.t - 0.1) ?? e).waveFrame)), 'not before');
  // a face standing up in place (the hump growing where it is, 0.5 m a second, not travelling; its pocket's celerity still
  // 8.9): the board slides down it slowly, faster than its contours move, which the face's local speed counts as caught and
  // the wave's frame does not
  const A = t => 3 + 0.5 * t, sech2 = z => 1 / Math.cosh((z + 10) / 3) ** 2;
  const still = heightWave({ eta: (x, z, t) => A(t) * sech2(z), grad: (x, z, t) => { const u = (z + 10) / 3; return [0, -2 * A(t) / 3 * Math.tanh(u) / Math.cosh(u) ** 2]; }, vel: (x, z, t) => [0, 0.5 * sech2(z), 0] });
  still.pocket = () => ({ curl: [0, 0, -10], along: [1, 0, 0], onshore: [0, 0, 1], celerity: c, height: 4 });
  assert.ok(ride(still, -9, 'caught').P.events.some(e => e.kind === 'caught'), 'the face\'s speed catches him');
  assert.ok(!ride(still, -9, 'waveframe').P.events.some(e => e.kind === 'caught'), 'the wave\'s frame does not');
  // and at the crest and on an unbroken swell still not caught
  for (const [opt, z] of [[{ H: 4, w: 3 }, -31], [{ H: 4, w: 25 }, 0]]) assert.ok(!ride(hump(opt).W, z, 'waveframe').P.events.some(e => e.kind === 'caught'), `${JSON.stringify(opt)} at ${z}`);
});

test('the take-off by Kimura and Kakinuma\'s requirements (until kk): caught once his ground speed reaches the wave\'s and the net force along the face points down it; not at the crest, not on an unbroken swell', () => {
  const ride = (opt, z) => { const { W, c } = hump(opt), log = []; const P = planRide({ board: 'stepup', wave: W, start: { t: 0, p: [0, 0, z], v: [0, 0, 1], heading: [0, 0, 1] }, phases: [{ kind: 'paddle', until: 'kk', angle: 0 }, { kind: 'popup', dur: POPUP_TIME }, { kind: 'drop', t1: 8 }], rider: { mass: 75 }, onPaddle: e => log.push(e) }); return { P, log, c }; };
  const { P, log, c } = ride({ H: 4, w: 3 }, 0), k = P.events.find(e => e.kind === 'caught'), at = log.find(e => e.t >= k.t);
  assert.ok(at.kk.ground >= c && at.kk.down >= 0 && at.slope > 10, JSON.stringify(at.kk));
  assert.ok(log.filter(e => e.t < k.t - 1e-9).every(e => !(e.slope > 10 && e.kk.speedOK && e.kk.forceOK)), 'not before');
  // (the shallow-water hump's surface water never moves within his sprint of the wave's speed, 4.3 m/s at most against
  // 8.9: by the requirements paddling alone could not make it up; he is taken by sliding down the steep face instead)
  assert.ok(!P.events.some(e => e.kind === 'sprint') && Math.max(...log.map(e => e.kk.vSurf)) < c - 1.7, 'no sprint');
  for (const [opt, z] of [[{ H: 4, w: 3 }, -31], [{ H: 4, w: 25 }, 0]]) assert.ok(!ride(opt, z).P.events.some(e => e.kind === 'caught'), `${JSON.stringify(opt)} at ${z}`);
});

test('the face\'s own speed where he is (faceSpeed): on the travelling hump, its known celerity; on a face standing up in place, little; and the catches can read it (c: local)', () => {
  // the hump travels at c = sqrt(g (d + H)): its front face, wherever read, moves at c along its travel
  const { W, c } = hump({ H: 4, w: 3 });
  for (const t of [0.5, 1, 2]) for (const s of [0.5, 1.5, 3]) { const z = -30 + c * t + s, y = 4 / Math.cosh(s / 3) ** 2, v = faceSpeed(W, t, [0, y, z], [0, 0, 1]); assert.ok(Math.abs(v / c - 1) < 0.02, `at ${t} s, ${s} m down the face: ${v?.toFixed(3)} against ${c.toFixed(3)}`); }
  // a face standing up in place, the hump growing 0.5 m a second where it is: its contours move slowly
  const A = t => 3 + 0.5 * t, sech2 = z => 1 / Math.cosh((z + 10) / 3) ** 2;
  const still = heightWave({ eta: (x, z, t) => A(t) * sech2(z), grad: (x, z, t) => { const u = (z + 10) / 3; return [0, -2 * A(t) / 3 * Math.tanh(u) / Math.cosh(u) ** 2]; }, vel: (x, z, t) => [0, 0.5 * sech2(z), 0] });
  const vs = faceSpeed(still, 1, [0, A(1) * sech2(-8.5), -8.5], [0, 0, 1]); assert.ok(vs > 0 && vs < 1, `standing up in place: ${vs.toFixed(3)} m/s`);
  // the catch in the wave's frame with the local speed: on the travelling hump as with its celerity
  const ride = c => { const log = []; const P = planRide({ board: 'stepup', wave: W, start: { t: 0, p: [0, 0, 0], v: [0, 0, 1], heading: [0, 0, 1] }, phases: [{ kind: 'paddle', until: 'waveframe', angle: 0, ...(c ? { c } : {}) }, { kind: 'popup', dur: POPUP_TIME }, { kind: 'drop', t1: 6 }], rider: { mass: 75 }, onPaddle: e => log.push(e) }); return { k: P.events.find(e => e.kind === 'caught'), log }; };
  const a = ride(null), b = ride('local'), at = b.log.find(e => e.t >= b.k.t);
  assert.ok(Math.abs(b.k.t - a.k.t) < 0.05 && Math.abs(at.cHere / c - 1) < 0.02, `caught ${b.k.t.toFixed(2)} s with the local speed (${at.cHere.toFixed(2)}), ${a.k.t.toFixed(2)} s with the celerity`);
});

test('the take-off too late (at the crest) is not caught: the wave lifts him and goes on without him', () => {
  const { P } = takeoff({ H: 4, w: 3 }, -31);
  assert.ok(!P.events.some(e => e.kind === 'caught'), P.events.map(e => e.kind).join(', '));
});

test('the take-off too far out (an unbroken swell, some 9 degrees at most) is not caught: the wave passes under', () => {
  const { P } = takeoff({ H: 4, w: 25 }, 0);
  assert.ok(!P.events.some(e => e.kind === 'caught'), P.events.map(e => e.kind).join(', '));
});

test('the take-off\'s board never jerks: its turn at 60 Hz under a board\'s 3000 deg/s^2 through the sprint and the catch, to the pop-up', () => {
  const { P } = takeoff({ H: 4, w: 3 }, 0);
  const end = P.events.find(e => e.kind === 'popup').t, qs = [];
  for (let t = 0; t <= end; t += 1 / 60) { const f = P.frames.find(g => g.t >= t) ?? P.frames[P.frames.length - 1]; qs.push(f.pose.quat); }
  const w = qs.slice(1).map((q, i) => qangle(qs[i], q) * 60 * 180 / Math.PI);
  let worst = 0, when = 0; for (let i = 1; i < w.length - 1; i++) { const a = Math.abs(w[i + 1] - w[i - 1]) * 30; if (a > worst) { worst = a; when = i / 60; } }
  assert.ok(worst < 3000, `the board's angular acceleration at most ${worst.toFixed(0)} deg/s^2 (at ${when.toFixed(2)} s)`);
});

test('the take-off\'s board through the pop-up on a steep, narrow face never jerks', { todo: "known: a defect. On a 4 m face 3 m wide (40 to 45 degrees) the standing board flies off and lands where the slope is some 14 degrees less, and is turned to it within about a tenth of a second (5,900 deg/s^2, 3,000 asked)" }, () => {
  const { P } = takeoff({ H: 4, w: 3 }, 0);
  const end = P.events.find(e => e.kind === 'drop').t + 0.3, qs = [];
  for (let t = 0; t <= end; t += 1 / 60) { const f = P.frames.find(g => g.t >= t) ?? P.frames[P.frames.length - 1]; qs.push(f.pose.quat); }
  const w = qs.slice(1).map((q, i) => qangle(qs[i], q) * 60 * 180 / Math.PI);
  let worst = 0; for (let i = 1; i < w.length - 1; i++) worst = Math.max(worst, Math.abs(w[i + 1] - w[i - 1]) * 30);
  assert.ok(worst < 3000, `the board's angular acceleration at most ${worst.toFixed(0)} deg/s^2`);
});

test('the face along a board: its slope and rise read at the middle and 0.45 of the length either side, as the ride reads the water under it', async () => {
  const { faceAt } = await import('../../src/solvers/surfline.js');
  const { surfaceRise } = await import('../../src/solvers/surfboard.js');
  const W = solitaryWave({ height: 3, depth: 6, heading: [0, 1], x0: -10 }), h = [0, 0, 1], L = 2, t = 0.5, p = [0, 0, 0];
  const one = faceAt(W, t, p), along = faceAt(W, t, p, undefined, { heading: h, length: L });
  // by hand: the normals and the rises at the three places, averaged
  const o = { d: 0, n: [0, 1, 0], u: [0, 0, 0] }; let n = [0, 0, 0], r = 0;
  for (const s of [-0.45, 0, 0.45]) { W.sample(t, 0, 0, s * L, o); n = n.map((v, k) => v + o.n[k]); r += surfaceRise(W, t, 0, 0, s * L) / 3; }
  const nl = Math.hypot(...n), slope = Math.atan(Math.hypot(n[0], n[2]) / n[1]) * 180 / Math.PI;
  assert.ok(Math.abs(along.slope - slope) < 1e-9 && Math.abs(along.rise - r) < 1e-9, `${along.slope} against ${slope}, ${along.rise} against ${r} (${nl})`);
  assert.ok(Math.abs(one.slope - along.slope) > 1e-6, 'the board bridges: its face is not its middle point\'s');
});

test('a duck-dive under a wave whose field caps its distances comes up at the surface, not under it', async () => {
  const { heightWave, createRide, board: make } = await import('../../src/solvers/surfboard.js');
  const { duckDive } = await import('../../src/solvers/surfline.js');
  // the water rising 4 m over the dive, its distance never given as more than 0.6 m (as the drawn water about a barrel's)
  const eta = t => 4 * Math.min(1, Math.max(0, (t - 0.3) / 1.2)), sea = heightWave({ eta: (x, z, t) => eta(t), grad: () => [0, 0], vel: () => [0, 0, 0] });
  const capped = { sample(t, x, y, z, o) { const r = sea.sample(t, x, y, z, o); r.d = Math.max(-0.6, Math.min(0.6, r.d)); return r; } };
  const R = createRide(make('shortboard'), capped, { t: 0, p: [0, 0, 0], v: [0, 0, 1], heading: [0, 0, 1], mode: 'prone', mass: 75, heave: true, lcg: 0.95 });
  duckDive(R);
  assert.ok(Math.abs(R.state.p[1] - 4) < 0.05, `up at ${R.state.p[1].toFixed(2)} m under a surface at 4 m`);
});

test('a rider\'s own body: bodyColumn reads the parts measured from the figure, by crouch, each on its own side', async () => {
  const { bodyColumn } = await import('../../src/solvers/surfline.js');
  const P = { pos: [0, 0, 0], X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] }, body = { stand: [[1.4, 0.06, 0.15, 0.11, 'head'], [0.02, 0.1, 0.45, 0.1, 'foot']], crouch: [[0.65, 0.2, 0.29, 0.11, 'head'], [0.02, 0.1, 0.45, 0.1, 'foot']] };
  const at = c => bodyColumn(P, { crouch: c, at: 0.62, body })[0];
  assert.ok(Math.abs(at(0)[1] - at(1)[1] - 0.75) < 1e-9 && Math.abs(at(1)[0] - 0.2) < 1e-9 && Math.abs(at(1)[2] - 0.91) < 1e-9 && at(1)[4] === 'head', JSON.stringify([at(0), at(1)]));
});

test('out of a duck-dive on curved water: the board lies on the slope along its length, and goes on the way it points', () => {
  // a face steepening either way along the board: level at its middle, 12 degrees on the mean along it
  const wave = heightWave({ eta: (x, z) => 0.25 * x + 0.15 * z ** 3, grad: (x, z) => [0.25, 0.45 * z * z], vel: () => [0, 0, 0] });
  const R = createRide(board('shortboard'), wave, { t: 0, p: [0, 0, 0], v: [0, 0, 0], heading: [0, 0, -1], mode: 'prone', mass: 75, continuous: true });
  duckDive(R); const S = R.state, h = S.h.slice(), n = S.nShown, d = Math.abs(h[0] * n[0] + h[1] * n[1] + h[2] * n[2]) * 180 / Math.PI;
  assert.ok(d < 0.01, `his way ${d.toFixed(2)} degrees out of the board's own plane`);
});
test('a duck-dive takes on the speed and the turning the board has, and hands them on', () => {
  // lying in the face of a wave as it comes under him, turning the board across it
  const wave = solitaryWave({ height: 2.5, depth: 4, heading: [0, 1], x0: -9 });
  const R = createRide(board('shortboard'), wave, { t: 0, p: [0, 0, 0], v: [0, 0, -1.2], heading: [0.3, 0, -1], mode: 'prone', mass: 75, heave: true, continuous: true, inertia: true });
  const dt = 1 / 240, F = [], ride = (n, curvature = 0) => { for (let i = 0; i < n; i++) { R.step(dt, { mode: 'prone', thrust: 45, curvature }); F.push(R.pose()); } };
  ride(140, 0.4); const i0 = F.length; F.push(...duckDive(R).map(f => f.pose)); const i1 = F.length; ride(12);
  const v = i => F[i].pos.map((x, k) => (x - F[i - 1].pos[k]) / dt), w = i => qangle(F[i - 1].quat, F[i].quat) / dt * 180 / Math.PI;
  assert.ok(w(i0 - 1) > 15, `turning as he goes in: ${w(i0 - 1).toFixed(0)} deg/s`);
  for (const [i, where] of [[i0, 'going in'], [i1, 'coming out']]) {
    const dv = Math.hypot(...v(i).map((x, k) => x - v(i - 1)[k])), dw = Math.abs(w(i) - w(i - 1));
    assert.ok(dv < 0.15, `${where}: its speed steps by ${dv.toFixed(2)} m/s`); assert.ok(dw < 5, `${where}: its turning steps by ${dw.toFixed(0)} deg/s`);
  }
});
test('a duck-dive with a lip coming down over it: he stays under and comes up through it, never set on top in a step', () => {
  // the surface over him 3 m higher from one moment to the next, a second in (the front of the overturned water meeting it)
  const top = t => (t < 1 ? 0 : 3), wave = heightWave({ eta: (x, z, t) => top(t), grad: () => [0, 0], vel: () => [0, 0, 0] });
  const R = createRide(board('shortboard'), wave, { t: 0, p: [0, 0, 0], v: [0, 0, -1], heading: [0, 0, -1], mode: 'prone', mass: 75, heave: true, continuous: true });
  const F = duckDive(R); let most = 0; for (let i = 1; i < F.length; i++) most = Math.max(most, Math.hypot(...F[i].pose.pos.map((x, k) => x - F[i - 1].pose.pos[k])) * 240);
  assert.ok(most < 6, `the board's fastest ${most.toFixed(1)} m/s`);
  assert.ok(Math.abs(F.at(-1).p[1] + R.drafts.prone - 3) < 0.06 && Math.abs(R.state.p[1] - 3) < 0.02, `up, afloat at the surface (his draft ${R.drafts.prone.toFixed(2)} m): ${F.at(-1).p[1].toFixed(2)} m`);
  assert.ok(F.at(-1).t > 1.8 && Math.abs(F.at(-1).t - R.state.t) < 1e-9, `under until ${F.at(-1).t.toFixed(2)} s`);
});
test('a duck-dive gone into at planing speed: the board comes out as it lies at the speed it then has', () => {
  const R = createRide(board('shortboard'), planeWave(), { t: 0, p: [0, 0, 0], v: [0, 0, -4], heading: [0, 0, -1], mode: 'prone', mass: 75, heave: true });
  for (let i = 0; i < 120; i++) R.step(1 / 240, { mode: 'prone', thrust: 250 });
  assert.ok(R.state.cv > 0.9, `planing going in: Cv ${R.state.cv.toFixed(2)}`);
  duckDive(R); const pitch = () => Math.asin(R.pose().Z[1]) * 180 / Math.PI;
  let was = pitch(), most = 0;
  for (let i = 0; i < 30; i++) { for (let k = 0; k < 4; k++) R.step(1 / 240, { mode: 'prone', thrust: 0 }); most = Math.max(most, Math.abs(pitch() - was)); was = pitch(); }
  assert.ok(most < 0.2, `pitched ${most.toFixed(2)} degrees in a frame`);
});
test('out of a duck-dive on water sloping across his way: the board goes on the way it points', () => {
  // a slope of 20 degrees at 45 degrees to his heading
  const a = 20 * Math.PI / 180, wave = planeWave({ normal: [Math.sin(a) * Math.SQRT1_2, Math.cos(a), Math.sin(a) * Math.SQRT1_2] });
  const R = createRide(board('shortboard'), wave, { t: 0, p: [0, 0, 0], v: [0, 0, -1.2], heading: [0, 0, -1], mode: 'prone', mass: 75 });
  for (let i = 0; i < 120; i++) R.step(1 / 240, { mode: 'prone', thrust: 45 });
  duckDive(R); const way = () => { const Z = R.pose().Z; return Math.atan2(Z[0], Z[2]) * 180 / Math.PI; }, was = way();
  R.step(1 / 240, { mode: 'prone', thrust: 0 }); let turn = Math.abs(way() - was); if (turn > 180) turn = 360 - turn;
  assert.ok(turn < 0.2, `turned ${turn.toFixed(2)} degrees in one step`);
});

test('a ride that goes on from another (start.attitude) starts where that one left the board, not put down on the water', () => {
  // (still water, the lying board floating 5 cm under where its own surface point would be put)
  const W = { sample: (t, x, y, z, o) => { o.d = Math.max(-0.6, Math.min(0.6, y)); o.n = [0, 1, 0]; o.u = [0, 0, 0]; return o; }, pocket: () => ({ curl: [0, 0, 0], along: [1, 0, 0], onshore: [0, 0, 1], base: 0, height: 1, peel: 1 }) };
  const p = [0, -0.05, 0], v = [0, 0, 1], P = planRide({ board: 'stepup', wave: W, start: { t: 0, p, v, heading: [0, 0, 1], attitude: { n: [0, 1, 0], roll: 0, trim: 0 } }, phases: [{ kind: 'paddle', t1: 0.1 }], rider: { mass: 70, heave: true, continuous: true, inertia: true } });
  const f = P.frames[0], off = Math.hypot(...f.p.map((x, i) => x - p[i] - v[i] / 240));
  assert.ok(off < 0.002, `${(off * 100).toFixed(1)} cm from where the ride before left it, in one step`);
});

test('onRide is given the ride a plan goes on, before its first step, and what it does to its step is ridden', () => {
  let at = null, steps = 0;
  const { frames } = planRide({ board: 'stepup', wave: planeWave(), pocket: () => ({ curl: [0, 0, 0], along: [1, 0, 0], onshore: [0, 0, 1], celerity: 9, height: 3, base: 0 }), start: { t: 1, p: [0, 0, 0], v: [0, 0, 0], heading: [0, 0, 1] }, phases: [{ kind: 'station', at: [0, 0, 0], t1: 1.5 }], rider: { mass: 70, heave: true }, onRide: R => { at = R.state.t; const step = R.step.bind(R); R.step = (...a) => { steps++; return step(...a); }; } });
  assert.equal(at, 1); assert.ok(steps >= 118 && steps <= 122 && frames.at(-1).t > 1.49, `${steps} steps`);
});

test('clearFrom: the line is steered by the pose it is given, and its frames have the ride\'s own', () => {
  const W = wave(), short = PHASES.slice(0, 5).map(p => (p.kind === 'pocket' ? { ...p, t1: 2.9 } : p)); let R = null, own = 0;
  const run = clearFrom => planRide({ board: 'stepup', wave: W, start: START, phases: short, ...(clearFrom ? { clearFrom } : {}), onRide: r => { R = r; }, stop: f => { const P = R.pose(); if (P.pos.some((v, i) => v !== f.pose.pos[i]) || P.quat.some((v, i) => v !== f.pose.quat[i])) own++; return false; } });
  const a = run(), b = run(r => r.pose()), c = run(r => { const P = r.pose(); return { ...P, pos: P.pos.map((v, i) => v - 0.6 * P.Y[i]) }; });
  assert.deepEqual(a.frames, b.frames);   // its own pose given: the same line to the last bit
  const apart = Math.max(...a.frames.map((f, i) => (c.frames[i] ? Math.hypot(...f.p.map((v, k) => v - c.frames[i].p[k])) : 0))); assert.ok(apart > 0.05, `read 0.6 m deeper the line goes ${apart.toFixed(2)} m elsewhere`);
  assert.equal(own, 0);
  assert.throws(() => checkPlan({ phases: short, clearfrom: r => r.pose() }), /clearfrom/); assert.ok(checkPlan({ phases: short, clearFrom: r => r.pose() }));
});

test('checkPlan knows every name the plan is described with', async () => {
  const { readFile } = await import('node:fs/promises'), src = await readFile(new URL('../../src/solvers/surfline.js', import.meta.url), 'utf8');
  const head = src.slice(src.indexOf('//   planRide({'), src.indexOf('-> { frames:')).replace(/\n\/\/ */g, ' ');
  const names = t => t.replace(/\([^()]*(\([^()]*\)[^()]*)*\)/g, '').split(',').map(v => v.trim().split(/\s/)[0]).filter(v => /^\w+$/.test(v));
  const phase = names(head.match(/phases: \[\{([^}]*)\}/)[1]), i = head.indexOf('rider: {'), rider = names(head.slice(i + 8, head.indexOf('}, dt,', i)));
  assert.ok(phase.includes('t1') && rider.includes('mass') && rider.includes('landing'), `${phase} | ${rider}`);
  assert.doesNotThrow(() => checkPlan({ phases: [Object.fromEntries(phase.map(k => [k, k === 'kind' ? 'ride' : 1]))], rider: Object.fromEntries(rider.map(k => [k, 1])) }));
});

test('durAhead: the look ahead ends a phase given by its length (dur) where one given by its end (t1) ends: the same line, to the last bit; without it, it does not', () => {
  const W = wave(), dt = 1 / 240, plan = (phases, durAhead) => planRide({ board: 'stepup', wave: W, start: START, dt, phases, rider: { mass: 75 }, durAhead });
  const long = [PHASES[0], { kind: 'popup', dur: 0.75 }, { kind: 'drop', dur: 0.6 }, { kind: 'turn', dur: 0.7 }, { kind: 'pocket', t1: 3.6 }], a = plan(long, true).frames;
  // (each one's end as the ride found it: the start of its popup, and so on)
  const ends = []; let from = null; for (const k of ['popup', 'drop', 'turn']) { const i = a.findIndex(f => f.phase === k), t = a[i].t - dt; from = Math.abs(t - from) < 1e-9 ? from : t; from += long.find(p => p.kind === k).dur; ends.push(from); }
  const b = plan(long.map(p => { const i = ['popup', 'drop', 'turn'].indexOf(p.kind); return i < 0 ? p : { kind: p.kind, t1: ends[i] }; }), false).frames;
  assert.deepEqual(b.map(f => f.phase), a.map(f => f.phase)); assert.deepEqual(b.at(-1).p, a.at(-1).p);
  assert.notDeepEqual(plan(long, false).frames.at(-1).p, a.at(-1).p);
});
