// campfire: a campfire at the scale of its pieces (src/solvers/campfire.js): fuel laid by hand over time, lit, its pieces
// heated, dried, charred, burned through, broken and settled, its draft, flames, ember bed, smoke, sparks and light. Outputs
// the live wood at one time as points (one per segment) with its state; detail.campfire has the fire's numbers.
import { Geometry } from '../geo/geometry.js';
import { fail } from '../errors.js';
import { createCampfire, heskestad, WOOD_TYPES, CAMPFIRE_LIMITS } from '../solvers/campfire.js';
import * as SH from './shapes.js';
import { plannedWork, workCounter } from '../geo/limits.js';

const round = x => (Number.isFinite(x) ? +(+x).toPrecision(5) : x);

function checkFuel(v, key, op, node) {
  const bad = msg => fail('setting_value', msg, { node, op: op.name });
  if (!Array.isArray(v)) bad(`${key} must be an array of pieces`);
  if (v.length > CAMPFIRE_LIMITS.pieces) bad(`${key} has ${v.length} pieces, more than CAMPFIRE_LIMITS.pieces (${CAMPFIRE_LIMITS.pieces})`);
  v.forEach((f, i) => {
    const where = `${key}[${i}]${f && f.id ? ` (${f.id})` : ''}`;
    if (!f || typeof f !== 'object') bad(`${where} is not a piece`);
    if (typeof f.type !== 'string' || !Object.hasOwn(WOOD_TYPES, f.type)) bad(`${where}: type '${f.type}' is not one of ${Object.keys(WOOD_TYPES).join(', ')}`);
    for (const k of ['length', 'diameter', 'tPlace']) if (!Number.isFinite(f[k])) bad(`${where}: ${k} must be a number`);
    if (!(f.length > 0 && f.diameter > 0)) bad(`${where}: length and diameter must be positive (m)`);
    if (f.length > CAMPFIRE_LIMITS.length || f.diameter > CAMPFIRE_LIMITS.diameter) bad(`${where}: length at most ${CAMPFIRE_LIMITS.length} m and diameter at most ${CAMPFIRE_LIMITS.diameter} m (CAMPFIRE_LIMITS)`);
    const p = f.pose?.pos, q = f.pose?.quat;
    if (!Array.isArray(p) || p.length !== 3 || !p.every(Number.isFinite) || !Array.isArray(q) || q.length !== 4 || !q.every(Number.isFinite)) bad(`${where}: pose needs pos [x, y, z] and quat [x, y, z, w]`);
  });
  return structuredClone(v);
}

const campfire = {
  name: 'campfire', version: 1, category: 'simulate',
  summary: 'A campfire built piece by piece: tinder, kindling, sticks, splits and logs laid by hand over time, lit by a match, burning through the fuel, air and heat cycle. Each piece is cut into segments that heat by radiation (view factors between pieces, the flames, the ember bed) and convection, dry, char inward at the rate burning wood does, give off gas that flames when there is enough of it and a pilot, glow where their char meets air, break where they have burned through and settle; the draft through the structure limits what burns inside; the bed of coals and ash builds up beneath. Outputs the live wood at a time as points; detail.campfire has the heat release, flame height (Heskestad), the plume, smoke, sparks, light and the bookkeeping.',
  inputs: { min: 0, max: 0 },
  settings: {
    fuel: { type: 'array', default: [], doc: "The pieces in the order they are laid: { id, type: tinder | kindling | stick | split | log, length (m), diameter (m; a split's log), tPlace (s), pose: { pos: [x, y, z] (its middle), quat: [x, y, z, w] (its long axis is local +Y; a split's bark faces local +Z) }, moisture? }. At most 256 pieces, each at most 5 m long and 1 m across (CAMPFIRE_LIMITS).",
      check: checkFuel },
    ignition: { type: 'object', check: SH.shaped(SH.obj({ t: SH.num(0, 1e9), point: SH.vec(3), burn: SH.num(0, 1e6), hrr: SH.num(0, 1e6) })), default: {}, doc: 'The match: { t (s), point: [x, y, z] }, held to the piece nearest the point for burn (9) seconds; empty: no match.' },
    blow: { type: 'array', check: SH.shaped(SH.listOf(SH.either(SH.listOf(SH.either(SH.num(), SH.vec(3)), 5, 2)), 256)), default: [], doc: 'Someone blowing on the fire: [[t0, t1, [x, y, z], speed m/s, mouth [x, y, z]], ...]. With a mouth, each span is a breath (in, then out) whose jet strikes the point and spreads over the fuel some 15 cm round, more downstream, keeping the speed (2 m/s) on average, and leans the flames away; without one, a steady stream within 15 cm of the point.' },
    wind: { type: 'array', check: SH.shaped(SH.either(SH.vec(2), SH.listOf(SH.vec(3), 4096))), default: [0, 0], doc: 'The breeze at 2 m: [vx, vz] (m/s), or samples [[t, vx, vz], ...] interpolated in time.' },
    ring: { type: 'object', check: SH.shaped(SH.obj({ centre: SH.vec(3), innerRadius: SH.num(0, 100) })), default: {}, doc: "The fire ring: { centre: [x, y, z], innerRadius } (the bed of coals forms at its centre and stays inside it)." },
    burner: { type: 'object', check: SH.shaped(SH.obj({ hrr: SH.num(0, 1e6), diameter: SH.num(0, 100), at: SH.vec(3), until: SH.num(0, 1e9) })), default: {}, doc: 'A gas burner for checks: { hrr (kW), diameter (m), at: [x, y, z], until (s) }.' },
    exposure: { type: 'object', check: SH.shaped(SH.obj({ flux: SH.num(0, 1e6), flames: SH.bool })), default: {}, doc: 'A fixed heat flux on every piece, as in a cone calorimeter, for checks: { flux (kW/m^2), flames: false }.' },
    seconds: { type: 'number', default: 1500, min: 0.1, max: 36000, doc: 'How long to run (s), from start.' },
    start: { type: 'number', default: 0, min: 0, max: CAMPFIRE_LIMITS.time, doc: 'The time the run starts (s).' },
    at: { type: 'number', default: -1, doc: 'The time whose wood is output (s); -1: the end.' },
    dt: { type: 'number', default: 0.1, min: 0.01, max: 0.5, doc: 'Time step (s).' },
    every: { type: 'number', default: 10, min: 0.5, doc: "How often detail.campfire.series records the fire (s)." },
    ambient: { type: 'number', default: 300, min: 230, max: 330, doc: 'The air temperature (K).' },
    seed: { type: 'int', default: 0 },
  },
  reads: [],
  writes: ['points: one per live segment at `at`: Ts, Tc (K), char (share of its radius charred), mass (share of its dry mass left), flame (m), Q (kW), piece (i32), kind (i32: 0 wood, 1 twig, 2 tinder)', 'detail.campfire'],
  example: "g.campfire('fire', { fuel: [{ id: 't', type: 'tinder', length: 0.15, diameter: 0.1, tPlace: 0, pose: { pos: [0, 0.05, 0], quat: [0, 0, 0.7071, 0.7071] } }], ignition: { t: 5, point: [0, 0.05, 0] }, seconds: 120 })",
  pitfalls: [
    'Lay pieces as they would rest: a piece laid by hand stands as laid until what it leans on breaks or burns away; then it falls onto what is under it.',
    'A big piece laid on a small fire smothers it: lay sticks while the kindling is fully alight, splits once the sticks are, logs on a bed of coals.',
    'The heat release follows how much wood is alight: half a dozen splits and four logs at once make a bonfire of a few hundred kilowatts.',
    'It runs on the CPU: about a second for a few minutes of a small fire, some tens of seconds for a long evening with a full load.',
  ],
  cook(ctx, inputs, s) {
    const fuel = s.fuel;
    const empty = o => !o || !Object.keys(o).length;
    if (!fuel.length && empty(s.burner)) ctx.fail('missing_setting', 'campfire needs fuel (or a burner, for checks).', { hint: "Give fuel: [{ id, type: 'tinder', length, diameter, tPlace, pose: { pos, quat } }, ...]." });
    let wind = s.wind;
    if (Array.isArray(wind[0])) {
      const w = wind.map(r => r.map(Number));
      wind = t => { let i = 0; while (i < w.length - 2 && w[i + 1][0] < t) i++; const a = w[i], b = w[Math.min(i + 1, w.length - 1)], f = b[0] > a[0] ? Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0]))) : 0; return [a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f]; };
    }
    // (its steps, each going over every pair of the most segments its fuel may make and its breeze and blowing, before the
    // fire is made: WORK_LIMITS.campfire; and its view factors, worked out again whenever pieces move, counted as they are)
    const segs = fuel.reduce((a, f) => a + (WOOD_TYPES[f.type]?.shape === 'bundle' ? CAMPFIRE_LIMITS.bundleSegments : 8), 0);
    const stepsAll = Math.max(0, Math.ceil(s.seconds / s.dt - 1e-9)), perStep = segs * segs + 64 * segs + 1024 + (Array.isArray(s.wind[0]) ? s.wind.length : 0) + s.blow.length;
    const ask = 'Fewer seconds, a longer dt, or fewer pieces of fuel (a tinder bundle is up to 16 segments, any other piece up to 8)';
    plannedWork(ctx.limits, 'campfire', stepsAll * perStep, { where: 'campfire', product: `segment pairs (${stepsAll} steps over up to ${segs} segments)`, ask });
    const work = workCounter(ctx.limits, 'campfire', { where: 'campfire', product: 'segment pairs (its steps, and its view factors each time pieces move)', ask });
    work.add(stepsAll * perStep);
    const fire = createCampfire({
      fuel, ignition: empty(s.ignition) ? null : s.ignition, blow: s.blow, wind, ring: empty(s.ring) ? undefined : s.ring,
      burner: empty(s.burner) ? null : s.burner, exposure: empty(s.exposure) ? null : s.exposure, ambient: s.ambient, dt: s.dt, seed: s.seed, t0: s.start, work,
    });
    const end = s.start + s.seconds, at = s.at < 0 ? end : Math.min(Math.max(s.at, s.start), end);
    const series = { t: [], hrr: [], flame: [], glow: [], flameHeight: [], plume: [], smoke: [], bed: [], bedT: [] };
    let peak = { hrr: 0, t: s.start }, snap = null, firstCatch = null, firstFlame = null;
    const counts = {};
    // the exposure check: the middle segment of the first piece, its char depth over time
    const charAt = [];
    const record = () => {
      const r = fire.series();
      series.t.push(round(fire.t)); series.hrr.push(round(r.hrr)); series.flame.push(round(r.hrrFlame)); series.glow.push(round(r.hrrGlow)); series.flameHeight.push(round(r.flameHeight));
      series.plume.push(round(fire.plumeFlameHeight())); series.smoke.push(round(r.smoke.rate * 1000)); series.bed.push(round(r.bed.mass)); series.bedT.push(round(r.bed.T));
      if (!empty(s.exposure) && fire.pieces.length) { const p = fire.pieces[0], seg = p.segs[Math.floor(p.segs.length / 2)]; charAt.push([fire.t, (fire.F.r0[seg] - fire.F.rv[seg]) * 1000]); }
    };
    const snapshot = () => {
      const F = fire.F, P = [], A = { Ts: [], Tc: [], char: [], mass: [], flame: [], Q: [], piece: [], kind: [] };
      fire.segmentFlames();
      for (let i = 0; i < fire.S; i++) {
        if (!F.alive[i]) continue;
        P.push(F.cx[i], F.cy[i], F.cz[i]);
        A.Ts.push(F.Ts[i]); A.Tc.push(F.Tc[i]); A.char.push(F.kind[i] === 2 ? F.f[i] : Math.max(0, (F.r0[i] - F.rv[i]) / F.r0[i])); A.mass.push((F.mV[i] + F.mC[i]) / F.mV0[i]);
        A.flame.push(F.flame[i]); A.Q.push(F.Q[i]); A.piece.push(F.piece[i]); A.kind.push(F.kind[i]);
      }
      return { P, A, series: fire.series(), plume: fire.plumeFlameHeight() };
    };
    let next = s.start;
    // (a whole number of steps: the loop ends whatever the times add up to)
    const steps = Math.max(0, Math.ceil(s.seconds / s.dt - 1e-9));
    for (let k = 0; k < steps; k++) {
      if (fire.t >= next - 1e-9) { record(); next += s.every; }
      if (!snap && fire.t >= at - 1e-9) snap = snapshot();
      for (const e of fire.step()) {
        counts[e.kind] = (counts[e.kind] ?? 0) + 1;
        if (e.kind === 'catch' && firstCatch === null) firstCatch = e.t;
      }
      const q = fire.glob.Q;
      if (q > peak.hrr) peak = { hrr: q, t: fire.t };
      if (firstFlame === null && fire.glob.Qflame > 0.05) firstFlame = fire.t;
    }
    record();
    if (!snap) snap = snapshot();
    const g = Geometry.fromPositions(Float32Array.from(snap.P));
    for (const [k, v] of Object.entries(snap.A)) {
      if (k === 'piece' || k === 'kind') g.points.set(k, 'i32', 1, Int32Array.from(v));
      else g.points.set(k, 'f32', 1, Float32Array.from(v));
    }
    const T = fire.totals, dry0 = fire.pieces.filter(p => p.parent < 0).reduce((a, p) => a + p.mass0, 0);
    // what is left: sound wood and char in the pieces, the bed's wood, char and ash, the pieces' ash
    let left = fire.bed.mC + fire.bed.mV + fire.bed.mAsh;
    for (let i = 0; i < fire.S; i++) if (fire.F.alive[i]) left += fire.F.mV[i] + fire.F.mC[i] + fire.F.mAsh[i];
    // the char front's mean speed over the run (mm/min), as a char rate is measured
    const charRate = charAt.length > 1 ? charAt[charAt.length - 1][1] / ((charAt[charAt.length - 1][0] - charAt[0][0]) / 60) : null;
    const S = snap.series;
    g.detail = {
      campfire: {
        at: round(at), pieces: fire.pieces.length, liveSegments: snap.P.length / 3,
        hrr: round(S.hrr), hrrFlame: round(S.hrrFlame), hrrGlow: round(S.hrrGlow), flameHeight: round(S.flameHeight), plumeFlameHeight: round(snap.plume), D: round(S.D),
        heskestad: round(heskestad(S.hrrFlame + S.bed.Qgas, S.D)), tilt: round(S.tilt), colourTemp: round(S.colourTemp), lumens: round(S.light.lumens),
        smoke: { rate: round(S.smoke.rate * 1000), rgb: S.smoke.rgb.map(round), opacity: round(S.smoke.opacity) }, air: { phi: round(S.air.phi), draft: round(S.air.draft) },
        bed: { mass: round(fire.bed.mC), ash: round(fire.bed.mAsh), T: round(fire.bed.T), R: round(fire.bed.R) },
        peak: { hrr: round(peak.hrr), t: round(peak.t) }, firstCatch: firstCatch === null ? null : round(firstCatch), firstFlame: firstFlame === null ? null : round(firstFlame),
        energy: round(T.energy / 1e6), volatilesBurned: round(T.volatilesBurned), charBurned: round(T.charBurned), dryLost: round(T.dryLost), steam: round(T.steam), smokeMass: round(T.smoke),
        heatOfCombustion: T.dryLost > 0 ? round(T.energy / T.dryLost / 1e6) : null,
        accounting: T.volatilesBurned + T.charBurned > 0 ? round(T.energy / (T.volatilesBurned * fire.constants.dHv + T.charBurned * fire.constants.dHc)) : null,
        massIn: round(dry0), massLeft: round(left), massBalance: dry0 > 0 ? round((left + T.dryLost) / dry0) : null,
        charRate: charRate === null ? null : round(charRate), charDepth: charAt.length ? round(charAt[charAt.length - 1][1]) : null,
        events: counts, series,
      },
    };
    return g;
  },
};

export default [campfire];
