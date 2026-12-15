// glacier: a valley glacier over a height field by the shallow-ice approximation (src/solvers/glacier.js): its thickness,
// surface and velocity at steady state for a mass balance, the strain rates and stresses of its surface, the crevasses that
// open where the tensile stress passes a threshold (transverse, marginal, splaying, in the icefall), the bergschrund at its
// head; and, run over deep time with `erode`, the valley it carves by sliding (cirques and U-shaped troughs).
import { Geometry } from '../geo/geometry.js';
import { pickField } from './code.js';
import { createGlacier, strainField, crevasseLines, bergschrund, RHO, GRAV } from '../solvers/glacier.js';
import { perlin3, hash01 } from '../rand.js';
import { GEO_LIMITS, loopGuard, overLimit, plannedFits, plannedWork, workCounter } from '../geo/limits.js';
import * as SH from './shapes.js';

// the most bed updates erode makes in one run (each a solve of the ice): deep time at its default step is a few hundred
const ERODE_MAX_UPDATES = 10000;
// the most time steps one glacier cook takes in all (its runs, and with erode every update's relax): the years it may run
// at the step dtMax and cfl allow are checked before the first, and every step counts against it (a courant shrinks them
// further). The real runs take some tens of thousands.
const GLACIER_MAX_STEPS = 1 << 22;
// fallen blocks per serac block, at most (each is a block of its own, made where it lies)
const SERACS_MAX_RUBBLE = 64;

export const CREVASSE_KINDS = ['transverse', 'marginal', 'splaying', 'icefall', 'bergschrund'];
// the layers a glacier writes, besides height (with erode) and erosion
const GLACIER_LAYERS = ['bed', 'ice', 'surface', 'ux', 'uz', 'speed', 'slide', 'balance', 'e1', 'e2', 'eAngle', 'sigma1', 'nye', 'crevasse'];

// What the ice model holds for N cells, array by array, in values (src/solvers/glacier.js createGlacier, velocity,
// strainField, crevasseLines, bergschrund, surface and massBalance; Float64 throughout: two values a cell): the solver's bed,
// thickness, shedding and the balance it is given, its surface and four more working layers, and three for its iterations;
// the velocity (three layers); the strain field's mask (bytes), its two blurred velocities (each with a working copy) and
// its eight layers; the crevasses' surface, edge distance and their axis's two terms, the bergschrund's surface and mask;
// the surface and mass balance read out. With erode: the bed at the start and its erosion, each update's erosion and slope
// relaxation, a fresh solver and its velocity.
function glacierArrays(N, { balance, crevasses, schrund, erode }) {
  const out = [], f64 = (count, what) => { for (let k = 0; k < count; k++) out.push([2 * N, what]); };
  f64(balance ? 4 : 3, "solver's bed, thickness and shedding"); f64(5, "solver's working layers"); f64(3, "solver's iterations");
  f64(3, 'velocity'); out.push([N / 4, "strain field's mask"]); f64(4, "strain field's blurred velocities"); f64(8, "strain field's layers");
  if (crevasses) f64(4, "crevasses' layers");
  if (schrund) { f64(1, "bergschrund's surface"); out.push([N / 4, "bergschrund's mask"]); }
  f64(3, 'surface and mass balance');
  if (erode) { f64(4, "erosion's layers"); f64(balance ? 4 : 3, "fresh solver's bed, thickness and shedding"); f64(8, "fresh solver's working layers"); f64(3, "fresh solver's velocity"); }
  return out;
}

// glacial erosion by sliding (Humphrey and Raymond 1994: rate Kg |u_b|^l), then the bed's slopes relaxed to the talus angle
function erodeBed(G, vel, { Kg, l, dt, talus }) {
  const { nx, nz, dx, bed } = G, N = nx * nz, out = new Float64Array(N);
  for (let c = 0; c < N; c++) { const e = Kg * Math.abs(vel.ub[c]) ** l * dt; bed[c] -= e; out[c] = e; }
  if (talus > 0) {
    const tn = Math.tan(talus * Math.PI / 180) * dx, d = new Float64Array(N);
    for (let pass = 0; pass < 4; pass++) {
      d.fill(0);
      for (let k = 1; k < nz - 1; k++) for (let i = 1; i < nx - 1; i++) {
        const c = k * nx + i;
        for (const o of [1, -1, nx, -nx]) { const ex = bed[c] - bed[c + o] - tn; if (ex > 0) { const m = ex * 0.2; d[c] -= m; d[c + o] += m; } }
      }
      for (let c = 0; c < N; c++) bed[c] += d[c];
    }
  }
  return out;
}

const glacier = {
  name: 'glacier', version: 1, category: 'fields',
  summary: 'A glacier over a height field by the shallow-ice approximation (Glen\'s law creep and Weertman sliding, solved semi-implicitly to steady state for a mass balance): thickness, surface, velocity, strain rates and the tensile stress; crevasses where that stress passes a threshold (lines across its axis, Nye\'s depth, transverse, marginal, splaying and in the icefall), the bergschrund at the head; and with erode, the valley it carves by sliding over deep time (cirques, U-shaped troughs).',
  inputs: { min: 1, max: 1, doc: "A height field whose 'height' layer is the bed (m); with start: 'layer', its ice layer (m) is the ice to start from." },
  settings: {
    field: { type: 'string', default: '', doc: 'Which field (default: the only one).' },
    ela: { type: 'number', default: 3000, doc: 'Equilibrium-line altitude (m): mass balance beta (s - ela) at the surface height s.' },
    beta: { type: 'number', default: 0.007, min: 0, doc: 'Mass-balance gradient (m of ice a year per metre of height). Alpine glaciers: 0.005 to 0.01.' },
    maxAcc: { type: 'number', default: 2, min: 0, doc: 'Most accumulation (m of ice a year).' },
    maxAbl: { type: 'number', default: 10, min: 0, doc: 'Most ablation (m of ice a year).' },
    balanceLayer: { type: 'string', default: '', doc: 'A layer giving the mass balance (m/yr) per cell instead of the ela rule.' },
    shed: { type: 'vec2', default: [35, 50], doc: 'Snow does not stay on beds steeper than these (deg): accumulation falls from all at the first to none at the second (avalanches carry it off headwalls).' },
    A: { type: 'number', default: 2.4e-24, min: 0, doc: 'Glen\'s rate factor (Pa^-3 s^-1); 2.4e-24 is temperate ice (Cuffey and Paterson 2010).' },
    n: { type: 'number', default: 3, min: 1, max: 5, doc: 'Glen\'s exponent.' },
    slide: { type: 'number', default: 5.7e-20, min: 0, doc: 'Sliding factor f_s (Pa^-3 m^2 s^-1) in u_b = f_s tau_b^3 / H (Oerlemans 1997); 0: frozen to its bed.' },
    years: { type: 'number', max: 1e7, default: 1500, min: 0, doc: 'Longest time to run (yr); it stops sooner once steady. At most 4,194,304 time steps in all (dtMax, and cfl cells at maxSpeed, set the step), checked before the first.' },
    steady: { type: 'number', default: 2e-4, min: 0, doc: 'Steady when the volume changes by less than this share of the yearly accumulation a year (0: run all the years).' },
    minYears: { type: 'number', default: 150, min: 0, doc: 'Run at least this long.' },
    start: { type: 'enum', values: ['zero', 'layer'], default: 'zero', doc: "Start from no ice, or from the input's ice layer." },
    courant: { type: 'number', default: 0, min: 0, doc: 'If above 0, time steps at most this multiple of the explicit limit dx^2 / (4 D) (slow; the scheme is implicit and stable without it).' },
    dtMax: { type: 'number', default: 0.5, min: 1e-4, doc: 'Time step (yr). Ice that crosses many cells a step is pulled back where a step overdrains a cell (conserved, see budget); shorter steps follow the transient more closely.' },
    cfl: { type: 'number', default: 8, min: 0.1, doc: 'Steps no longer than the fastest ice (maxSpeed) takes to cross this many cells: the implicit scheme is stable beyond it, but overdrains thin fast ice on steep walls (budget.clipped grows).' },
    maxSpeed: { type: 'number', default: 1500, min: 1, doc: 'The fastest depth-mean speed the flow law may give (m/yr): the SIA runs thin ice on a steep step far too fast (it leaves out the longitudinal stresses that hold it back).' },
    smooth: { type: 'number', default: 40, min: 0, doc: 'Strain rates are taken from the velocity smoothed over this many metres (longitudinal stresses couple the ice over a few thicknesses).' },
    crevasses: { type: 'object', check: SH.shaped(SH.obj({ off: SH.bool, threshold: SH.num(0, 1e12), maxWidth: SH.num(0, 1e4), minWidth: SH.num(0, 1e4), minSpacing: SH.num(0.5, 1e6), maxSpacing: SH.num(0.5, 1e6), spacing: SH.either(SH.oneOf(0), SH.num(0.5, 1e6)), minLength: SH.num(0, 1e7), maxLength: SH.num(0, 1e7), minIce: SH.num(0, 1e5), icefallSlope: SH.num(0, 90), marginBand: SH.num(0, 1e6), seed: SH.num(), step: SH.either(SH.oneOf(0), SH.num(0.05, 1e4)) })), default: {}, doc: 'Crevasse lines: { threshold (Pa, 120e3), maxWidth (m, 4), minWidth (m, 0.25: the narrowest a gap opens away from its tips, which taper to nothing), minSpacing (m, 14), maxSpacing (60), spacing (fixed, 0: 1.6 x depth), minLength (12), maxLength (400), minIce (m, 8), icefallSlope (deg, 22), marginBand (m, 70), seed }. { off: true } for none.' },
    schrund: { type: 'object', check: SH.shaped(SH.obj({ off: SH.bool, thickness: SH.num(0, 1e5), steep: SH.num(0, 90), width: SH.num(0, 1e4), depth: SH.num(0, 1e5), lip: SH.num(0, 1e4), minLength: SH.num(0, 1e7), plugEvery: SH.num(1, 1e7), seed: SH.num() })), default: {}, doc: 'The bergschrund: { thickness (m of ice where it lies, 25), steep (deg: the bed above it, 30), width (m, 4), depth (m, 30), lip (m the upper lip stands higher, 4), minLength (60), plugEvery (m, 140) }. { off: true } for none.' },
    erode: { type: 'object', check: SH.shaped(SH.obj({ years: SH.num(0, 1e12), every: SH.num(0, 1e12), Kg: SH.num(0, 1e3), l: SH.num(0, 10), talus: SH.num(0, 90), relax: SH.num(0, 1e7) })), default: {}, doc: 'Carve the bed over deep time: { years, every (yr between updates of the ice, 2000), Kg (1e-4), l (1), talus (deg, 45), relax (yr of ice flow after each update, 40) }: erosion Kg |u_b|^l by sliding. {} is off. At most 10,000 updates, and 4,194,304 time steps in all (as every run).' },
  },
  reads: ['field: height (the bed), ice? (start), balanceLayer?'],
  writes: ['field: ice (m), surface (m), bed (m), ux, uz (surface velocity, m/yr), speed, slide (sliding speed, m/yr), balance (m/yr), e1, e2 (principal surface strain rates, 1/yr), eAngle (rad, e1\'s axis from +x toward +z), sigma1 (kPa, tensile deviatoric stress), nye (m, crevasse depth), crevasse (0..1: 1 inside a crevasse\'s gap), erosion (m, with erode: the net lowering, after the talus); height becomes the bed carved (with erode) and stays the bed otherwise',
    'polylines: one per crevasse and bergschrund line: prim kind (0 transverse, 1 marginal, 2 splaying, 3 icefall, 4 bergschrund), prim line (its number); point P (on the ice surface), width, depth, sigma1 (kPa), lipUp (bergschrund)',
    'detail.glacier: years, steady, volume, area, budget { balance, outflow, clipped (ice added back where a step left a negative thickness), volume0, residual = volume - (volume0 + balance - outflow + clipped) }, accumulation, ablation, aar, tongue, maxIce, maxSpeed, crevasses { count, byKind }, bergschrund { lines, length, plugs }, ela'],
  example: "g.glacier('ice', bed, { ela: 3050, beta: 0.007, years: 1500, crevasses: { threshold: 120e3 } })",
  pitfalls: [
    'The shallow-ice approximation leaves out longitudinal stresses: velocities on steep thin ice (an icefall) are its weakest part, and strain rates are smoothed (smooth) for that reason.',
    'Cells on the grid\'s edge are held ice-free: ice reaching them leaves (detail.glacier.budget.outflow). Give the glacier room, or end it inside the grid.',
    'Crevasse depth is Nye\'s zero-stress depth for the tensile stress (no water in them): about 20 to 35 m for the usual thresholds.',
    'Run on a few hundred thousand cells at most: the solver is plain JavaScript (about a second per hundred thousand cell-years at 8 m).',
  ],
  cook: async (ctx, [src], s) => {
    const g = src.clone();
    const [, f] = pickField(ctx, g, s.field);
    if (!f.layers.has('height')) ctx.fail('missing_layer', "glacier needs the field's 'height' layer (the bed).");
    const [nx, nz] = f.dims, dx = f.dx, N = nx * nz;
    if (s.start === 'layer' && !f.layers.has('ice')) ctx.fail('missing_layer', "start: 'layer' needs an 'ice' layer.");
    const balance = s.balanceLayer ? (f.layers.has(s.balanceLayer) ? f.layer(s.balanceLayer) : ctx.fail('missing_layer', `balanceLayer names '${s.balanceLayer}', which the field does not have.`)) : null;
    const make = (bed, H) => createGlacier({ nx, nz, dx, bed, H, ela: s.ela, beta: s.beta, maxAcc: s.maxAcc, maxAbl: s.maxAbl, A: s.A, n: s.n, fs: s.slide, balance, courant: s.courant || 1e12, dtMax: s.dtMax, cfl: s.cfl, shed: s.shed, maxSpeed: s.maxSpeed });
    let erosion = null;
    const E = s.erode && Object.keys(s.erode).length ? { every: 2000, Kg: 1e-4, l: 1, talus: 45, relax: 40, ...s.erode } : null;
    if (E) {
      if (!(E.years > 0)) ctx.fail('setting_range', 'erode needs years > 0.');
      // (each update is a fresh solve: a step of no years, or more updates than a run of deep time needs, never ends)
      for (const k of ['years', 'every', 'relax', 'Kg', 'l', 'talus']) if (typeof E[k] !== 'number' || !Number.isFinite(E[k])) ctx.fail('setting_type', `erode.${k} must be a finite number, got ${JSON.stringify(E[k])}.`);
      if (!(E.every > 0) || E.relax < 0) ctx.fail('setting_range', `erode needs every > 0 and relax >= 0 (years), got every ${E.every}, relax ${E.relax}.`);
      if (E.years / E.every > ERODE_MAX_UPDATES) ctx.fail('setting_range', `erode: ${E.years} years in steps of ${E.every} is ${Math.ceil(E.years / E.every)} updates of the ice, more than ${ERODE_MAX_UPDATES}.`, { hint: 'A larger every (years between updates).' });
    }
    // the time steps: the years its runs may take (each update's relax as well, with erode) at the longest step the settings
    // allow (dtMax, and cfl cells at maxSpeed), before the first; then every step taken (a courant shrinks them further)
    // against GLACIER_MAX_STEPS
    const dtMost = Math.min(s.dtMax, s.cfl * dx / s.maxSpeed), most = E ? 2 * s.years + Math.ceil(E.years / E.every) * E.relax : s.years;
    if (!(most / dtMost <= GLACIER_MAX_STEPS)) ctx.fail('setting_range', `glacier: ${most} years at steps of at most ${+dtMost.toPrecision(4)} yr is ${Math.ceil(most / dtMost)} time steps, more than ${GLACIER_MAX_STEPS}.`, { hint: 'Fewer years (it stops sooner once steady), a longer dtMax, a larger cfl, a lower maxSpeed or a coarser field.' });
    // and the cells every step works (WORK_LIMITS.glacier), counted as they go: at least the steps its first run takes before
    // it may stop (minYears, or all its years with steady 0) at the longest step, refused before the first
    const cellsStep = Math.max(N, 1024), ask = 'Fewer years or minYears, a longer dtMax, or a coarser field';
    plannedWork(ctx.limits, 'glacier', Math.floor((s.steady > 0 ? Math.min(s.years, s.minYears) : s.years) / s.dtMax) * cellsStep, { where: 'glacier', product: `cell steps (at least ${Math.floor((s.steady > 0 ? Math.min(s.years, s.minYears) : s.years) / s.dtMax)} steps of at most ${s.dtMax} yr over ${nx} x ${nz} cells)`, ask });
    const steps = loopGuard('glacier: time steps', GLACIER_MAX_STEPS), work = workCounter(ctx.limits, 'glacier', { where: 'glacier', product: `cell steps (${nx} x ${nz} cells a step)`, ask });
    const onStep = () => { steps(); work.add(cellsStep); };
    // what the field comes out with (the layers it has and the ones the glacier adds) and what the cook holds while it runs
    // (the model's arrays; the layers here), before the model is made
    const writes = [...GLACIER_LAYERS, ...(E ? ['height', 'erosion'] : [])], adds = writes.filter(k => !f.layers.has(k)).length;
    plannedFits(ctx.limits, { values: (f.layers.size + adds) * N }, `glacier (${f.layers.size + adds} layers of ${nx} x ${nz} cells)`);
    for (const [v, what] of glacierArrays(N, { balance: !!balance, crevasses: !s.crevasses.off, schrund: !s.schrund.off, erode: !!E })) ctx.reserve(v, `the ice model's ${what} (${nx} x ${nz} cells)`);
    let G = make(f.layer('height'), s.start === 'layer' ? f.layer('ice') : null);
    if (E) {
      const bed0 = Float64Array.from(G.bed);
      G.run(s.years, { tol: s.steady, minYears: s.minYears, onStep });
      for (let t = 0; t < E.years; t += E.every) {
        erodeBed(G, G.velocity(), { Kg: E.Kg, l: E.l, dt: Math.min(E.every, E.years - t), talus: E.talus });
        // (a fresh solver on the new bed, carrying the ice over)
        const budget = G.budget; G = make(G.bed, G.H); Object.assign(G.budget, { ...budget, volume0: budget.volume0 });
        G.run(E.relax, { onStep });
      }
      G.run(s.years, { tol: s.steady, minYears: Math.min(s.minYears, 50), onStep });
      // (the net lowering: what sliding took, less what slid back in from the walls at the talus angle)
      erosion = Float64Array.from(bed0, (b, c) => b - G.bed[c]);
    }
    const runInfo = E ? { years: G.budget.years, steady: 0 } : G.run(s.years, { tol: s.steady, minYears: s.minYears, onStep });
    const vel = G.velocity(); G.vel = vel;
    const F = strainField({ nx, nz, dx, H: G.H, ux: vel.ux, uz: vel.uz, A: s.A, n: s.n, smooth: s.smooth });
    const origin = [f.origin[0], f.origin[2]];
    // (the lines held to the node's points as they are traced: solvers/glacier.js)
    const C = s.crevasses.off ? [] : crevasseLines(G, F, { ...s.crevasses, origin }, ctx.limits ?? GEO_LIMITS);
    const B = s.schrund.off ? [] : bergschrund(G, { ela: s.ela, ...s.schrund, origin });
    // layers
    const f32 = (a, what, fn = v => v) => { const o = ctx.alloc(Float32Array, N, `the glacier's ${what} layer`); for (let c = 0; c < N; c++) o[c] = fn(a[c], c); return o; };
    const surface = G.surface(), mb = G.massBalance();
    if (E) f.setLayer('height', f32(G.bed, 'height'));
    f.setLayer('bed', f32(G.bed, 'bed')); f.setLayer('ice', f32(G.H, 'ice')); f.setLayer('surface', f32(surface, 'surface'));
    f.setLayer('ux', f32(vel.ux, 'ux')); f.setLayer('uz', f32(vel.uz, 'uz')); f.setLayer('speed', f32(vel.ux, 'speed', (u, c) => Math.hypot(u, vel.uz[c])));
    f.setLayer('slide', f32(vel.ub, 'slide')); f.setLayer('balance', f32(mb, 'balance'));
    f.setLayer('e1', f32(F.e1, 'e1')); f.setLayer('e2', f32(F.e2, 'e2')); f.setLayer('eAngle', f32(F.angle, 'eAngle'));
    f.setLayer('sigma1', f32(F.sigma1, 'sigma1', v => v / 1000)); f.setLayer('nye', f32(F.depth, 'nye'));
    if (erosion) f.setLayer('erosion', f32(erosion, 'erosion'));
    // the crevasse mask: inside a line's gap (half its width either side of it)
    const mask = ctx.alloc(Float32Array, N, "the glacier's crevasse layer");
    for (const L of [...C, ...B]) for (let j = 0; j + 1 < L.points.length; j++) {
      const a = L.points[j], b = L.points[j + 1], r = Math.max(a.width, b.width) / 2 + dx;
      const i0 = Math.floor((Math.min(a.x, b.x) - r - origin[0]) / dx), i1 = Math.ceil((Math.max(a.x, b.x) + r - origin[0]) / dx);
      const k0 = Math.floor((Math.min(a.z, b.z) - r - origin[1]) / dx), k1 = Math.ceil((Math.max(a.z, b.z) + r - origin[1]) / dx);
      for (let k = Math.max(0, k0); k <= Math.min(nz - 1, k1); k++) for (let i = Math.max(0, i0); i <= Math.min(nx - 1, i1); i++) {
        const x = origin[0] + (i + 0.5) * dx, z = origin[1] + (k + 0.5) * dx, ex = b.x - a.x, ez = b.z - a.z, L2 = ex * ex + ez * ez || 1e-9;
        const t = Math.max(0, Math.min(1, ((x - a.x) * ex + (z - a.z) * ez) / L2)), d = Math.hypot(x - a.x - ex * t, z - a.z - ez * t), w = (a.width + (b.width - a.width) * t) / 2;
        // (coverage of the cell by the gap, roughly: 1 well inside, fading over a cell at its edge)
        const cov = Math.max(0, Math.min(1, (w - d) / dx + 0.5));
        if (cov > mask[k * nx + i]) mask[k * nx + i] = cov;
      }
    }
    f.setLayer('crevasse', mask);
    // the lines as polylines
    const all = [...C.map(l => ({ ...l, code: CREVASSE_KINDS.indexOf(l.kind) })), ...B.map((l, j) => ({ ...l, code: 4, id: C.length + j }))];
    let np = 0; for (const L of all) np += L.points.length;
    // (the lines' points, seven numbers each, and the lines, two each, held to the node's limits before they are made)
    plannedFits(ctx.limits, { points: np, prims: all.length, vertices: np, values: 7 * np + 2 * all.length }, `glacier (${all.length} crevasse lines of ${np} points)`);
    if (np) {
      const P = new Float32Array(np * 3), W = new Float32Array(np), D = new Float32Array(np), Sg = new Float32Array(np), Lu = new Float32Array(np), polys = [];
      let q = 0;
      for (const L of all) {
        const idx = [];
        for (const p of L.points) { P.set([p.x, p.y, p.z], q * 3); W[q] = p.width; D[q] = p.depth; Sg[q] = (p.sigma1 ?? 0) / 1000; Lu[q] = p.lipUp ?? 0; idx.push(q++); }
        polys.push(idx);
      }
      g.points.count = np; g.points.set('P', 'f32', 3, P); g.points.set('width', 'f32', 1, W); g.points.set('depth', 'f32', 1, D); g.points.set('sigma1', 'f32', 1, Sg); g.points.set('lipUp', 'f32', 1, Lu);
      g.setPolys(polys, false);
      g.prims.set('kind', 'i32', 1, Int32Array.from(all, l => l.code)); g.prims.set('line', 'i32', 1, Int32Array.from(all, (_, j) => j));
    }
    // the budget and the glacier's numbers
    let vol = 0, area = 0, acc = 0, abl = 0, accArea = 0, tongue = Infinity, maxIce = 0, maxSpeed = 0;
    for (let c = 0; c < N; c++) {
      const h = G.H[c]; vol += h; if (h <= 1) continue;
      area++; if (mb[c] > 0) { acc += mb[c]; accArea++; } else abl += mb[c];
      tongue = Math.min(tongue, surface[c]); maxIce = Math.max(maxIce, h); if (h > 5) maxSpeed = Math.max(maxSpeed, Math.hypot(vel.ux[c], vel.uz[c]));
    }
    const cell = dx * dx, b = G.budget;
    const byKind = Object.fromEntries(CREVASSE_KINDS.slice(0, 4).map(k => [k, C.filter(l => l.kind === k).length]));
    g.detail.glacier = {
      years: b.years, steady: runInfo.steady, ela: s.ela, volume: vol * cell, area: area * cell,
      budget: { balance: b.balance, outflow: b.outflow, clipped: b.clipped, volume0: b.volume0, residual: vol * cell - (b.volume0 + b.balance - b.outflow + b.clipped) },
      accumulation: acc * cell, ablation: abl * cell, aar: area ? accArea / area : 0, tongue: Number.isFinite(tongue) ? tongue : null, maxIce, maxSpeed,
      crevasses: { count: C.length, byKind, threshold: (s.crevasses.threshold ?? 120e3) / 1000 },
      bergschrund: { lines: B.length, length: B.reduce((t, l) => t + l.length, 0), plugs: B.flatMap(l => l.plugs) },
      nyeCheck: { rhoG: RHO * GRAV },
    };
    return g;
  },
};

// seracs: the blocks an icefall breaks into. Where the bed under a glacier steepens past `slope` the ice is stretched along
// its flow and across it at once, and crevasses of both sets cut it into blocks of every size, which the step tips, sinks,
// splits and topples. No lattice anywhere:
//   - sites by Poisson-disk sampling with a radius that varies (a smooth field times chance: towers among small blocks),
//     closer along the flow than across it (aspect), biggest first; each block is its site's cell of the power diagram
//     (weights from the radii, so bigger sites get bigger cells);
//   - the slab is stepped: tiers across the flow with wavy fronts, each tier's top flatter than the slope, so its front stands
//     above the surface (a riser) and its back below; the crevasses between tiers are wider;
//   - each cell is shrunk by its own crevasse width to each neighbour, then built as a convex block from half-spaces: walls
//     tilted each its own way (some overhang), a top tilted from the tier's, a few fresh fracture cuts across corners and top
//     edges; some blocks broken down, a few standing as towers; big ones split by a fresh crack into two leaning pieces; the
//     block leaned forward down the step (more where it is steeper), rolled either way, a few toppled;
//   - a rounded snow cap on each top (a pillow overhanging the walls a little), and fallen blocks in the gaps and holes.
// The field gets icefallDrop: how far the ice between the blocks lies below the surface (draw the floor lowered by it).
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit3 = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
// a convex polygon [[x, y, edge]...] (edge: what made the edge from this corner to the next) clipped to n.p <= d
function clipPoly(poly, nx, ny, d, id) {
  const out = [], L = poly.length;
  for (let i = 0; i < L; i++) {
    const A = poly[i], B = poly[(i + 1) % L], sa = nx * A[0] + ny * A[1] - d, sb = nx * B[0] + ny * B[1] - d;
    if (sa <= 0) out.push(A);
    if ((sa <= 0) !== (sb <= 0)) { const t = sa / (sa - sb); out.push([A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, sa <= 0 ? id : A[2]]); }
  }
  return out;
}
const polyArea = q => { let a = 0; for (let i = 0; i < q.length; i++) { const A = q[i], B = q[(i + 1) % q.length]; a += A[0] * B[1] - B[0] * A[1]; } return a / 2; };
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
// a 3D convex polygon clipped to n.p <= d
function clip3(pts, n, d) {
  const out = [], L = pts.length;
  for (let i = 0; i < L; i++) {
    const A = pts[i], B = pts[(i + 1) % L], sa = dot3(n, A) - d, sb = dot3(n, B) - d;
    if (sa <= 0) out.push(A);
    if ((sa <= 0) !== (sb <= 0)) { const t = sa / (sa - sb); out.push([A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t]); }
  }
  return out;
}
// a convex block from half-spaces [{ n, d, tag }] (kept: n.p <= d): each plane's face is a big square in it clipped by all
// the others, wound outward (counter-clockwise seen from outside); planes that bound nothing give no face.
// -> [{ pts, tag, n }]
function convexBlock(planes) {
  const faces = [];
  for (let i = 0; i < planes.length; i++) {
    const { n, d, tag } = planes[i], Ua = unit3(cross3(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])), Va = cross3(n, Ua), R = 2000, c = [n[0] * d, n[1] * d, n[2] * d];
    let pts = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [c[0] + (Ua[0] * a + Va[0] * b) * R, c[1] + (Ua[1] * a + Va[1] * b) * R, c[2] + (Ua[2] * a + Va[2] * b) * R]);
    for (let j = 0; j < planes.length && pts.length >= 3; j++) if (j !== i) pts = clip3(pts, planes[j].n, planes[j].d + 1e-7);
    pts = pts.filter((p, k) => { const q = pts[(k + pts.length - 1) % pts.length]; return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) > 1e-4; });
    if (pts.length < 3) continue;
    let ar = 0; for (let k = 1; k + 1 < pts.length; k++) ar += dot3(cross3([pts[k][0] - pts[0][0], pts[k][1] - pts[0][1], pts[k][2] - pts[0][2]], [pts[k + 1][0] - pts[0][0], pts[k + 1][1] - pts[0][1], pts[k + 1][2] - pts[0][2]]), n) / 2;
    if (ar > 1e-3) faces.push({ pts, tag, n });
  }
  return faces;
}
function support(faces, n) {
  let lo = Infinity, hi = -Infinity;
  for (const f of faces) for (const p of f.pts) { const v = dot3(n, p); if (v < lo) lo = v; if (v > hi) hi = v; }
  return [lo, hi];
}
// faces as a soup { P, T: [a, b, c, tag] } (fans; each face its own points, so its normal is its own)
function facesSoup(faces) {
  const P = [], T = [];
  for (const f of faces) { const b = P.length; for (const p of f.pts) P.push(p); for (let k = 1; k + 1 < f.pts.length; k++) T.push([b, b + k, b + k + 1, f.tag]); }
  return { P, T };
}
// the snow cap on a block's top (its face tagged 0): a pillow from the top's outline, its lip pushed out over the walls and
// drooping, rising in two rings to a crown; thinner on a tilted top, none past about 60 deg. Smooth normals.
function snowCap(faces, thick, over, rand) {
  const top = faces.find(f => f.tag === 0);
  if (!top) return null;
  const L = top.pts, n = L.length, nT = top.n, c = [0, 0, 0];
  for (const p of L) for (let i = 0; i < 3; i++) c[i] += p[i] / n;
  let area = 0; for (let k = 1; k + 1 < n; k++) area += Math.hypot(...cross3([L[k][0] - L[0][0], L[k][1] - L[0][1], L[k][2] - L[0][2]], [L[k + 1][0] - L[0][0], L[k + 1][1] - L[0][1], L[k + 1][2] - L[0][2]])) / 2;
  if (area < 1) return null;
  const h = thick * Math.max(0, Math.min(1, (nT[1] - 0.5) / 0.4)) * (0.6 + 0.8 * rand());
  if (h < 0.15) return null;
  const ring = (f, lift, push, jit) => L.map(p => {
    const dx = p[0] - c[0], dz = p[2] - c[2], dl = Math.hypot(dx, dz) || 1, w = 1 + jit * (rand() - 0.5);
    return [c[0] + (p[0] - c[0]) * f + dx / dl * push + nT[0] * lift * w, c[1] + (p[1] - c[1]) * f + nT[1] * lift * w, c[2] + (p[2] - c[2]) * f + dz / dl * push + nT[2] * lift * w];
  });
  const lip = over * (0.5 + rand());
  const rings = [ring(1, -0.5, -0.1, 0), ring(1, 0.1 * h, lip, 0.6), ring(0.88, 0.62 * h, lip * 0.35, 0.4), ring(0.5, 0.93 * h, 0, 0.3)];
  const P = rings.flat(), T = [];
  P.push([c[0] + nT[0] * h, c[1] + nT[1] * h, c[2] + nT[2] * h]);
  const apex = P.length - 1, at = (r, j) => r * n + (j % n);
  const add = (a, b, e) => {
    const A = P[a], B = P[b], C = P[e], u = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], v = [C[0] - A[0], C[1] - A[1], C[2] - A[2]];
    const cr = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], m = [(A[0] + B[0] + C[0]) / 3 - c[0], (A[1] + B[1] + C[1]) / 3 - c[1], (A[2] + B[2] + C[2]) / 3 - c[2]];
    T.push(dot3(cr, m) >= 0 ? [a, b, e] : [a, e, b]);
  };
  for (let r = 0; r < 3; r++) for (let j = 0; j < n; j++) { add(at(r, j), at(r, j + 1), at(r + 1, j + 1)); add(at(r, j), at(r + 1, j + 1), at(r + 1, j)); }
  for (let j = 0; j < n; j++) add(at(3, j), at(3, j + 1), apex);
  const N = P.map(() => [0, 0, 0]);
  for (const [a, b, e] of T) {
    const A = P[a], B = P[b], C = P[e], u = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], v = [C[0] - A[0], C[1] - A[1], C[2] - A[2]];
    const cr = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    for (const i of [a, b, e]) { N[i][0] += cr[0]; N[i][1] += cr[1]; N[i][2] += cr[2]; }
  }
  return { P, T, N: N.map(unit3), h };
}
// convex hull (monotone chain) of [x, z] points, and its smallest enclosing rectangle: { centre, size [along, across], yaw }
function hull2(pts) {
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]), cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}
function minRect(H) {
  let best = null;
  for (let i = 0; i < H.length; i++) {
    const A = H[i], B = H[(i + 1) % H.length], l = Math.hypot(B[0] - A[0], B[1] - A[1]); if (l < 1e-9) continue;
    const ux = (B[0] - A[0]) / l, uz = (B[1] - A[1]) / l;
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (const q of H) { const a = q[0] * ux + q[1] * uz, b = -q[0] * uz + q[1] * ux; a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b); }
    const ar = (a1 - a0) * (b1 - b0);
    if (!best || ar < best.ar) {
      const ma = (a0 + a1) / 2, mb = (b0 + b1) / 2, long = a1 - a0 >= b1 - b0;
      best = { ar, centre: [ma * ux - mb * uz, ma * uz + mb * ux], size: long ? [a1 - a0, b1 - b0] : [b1 - b0, a1 - a0], yaw: long ? Math.atan2(uz, ux) : Math.atan2(ux, -uz) };
    }
  }
  return best ?? { centre: H[0] ?? [0, 0], size: [0, 0], yaw: 0 };
}

const seracs = {
  name: 'seracs', version: 3, category: 'make',
  summary: 'The blocks an icefall breaks into (seracs), with no lattice: sites by Poisson-disk sampling of varying radius, each block its cell of the power diagram, the slab stepped into tiers across the flow, each cell shrunk by its own crevasse, built as a convex block (walls tilted their own ways, fresh fracture cuts, some broken down, some towers, big ones split), leaned forward down the step, rolled, a few toppled; rounded snow caps on the tops, fallen blocks in the gaps. One mesh (prim fresh: 0 old surface, 1 fresh fracture; snow on the caps) and a layer icefallDrop for the floor between them.',
  inputs: { min: 1, max: 1, doc: 'A glacier result (its field with ice, surface, bed, ux, uz and nye layers).' },
  settings: {
    field: { type: 'string', default: '', doc: 'Which field (default: the only one).' },
    slope: { type: 'number', default: 24, min: 0, max: 80, doc: 'Seracs where the bed is steeper than this (deg).' },
    minIce: { type: 'number', default: 15, min: 0, doc: 'And the ice at least this thick (m).' },
    size: { type: 'vec2', default: [6, 28], doc: 'Least and most block size (m): the Poisson-disk spacing round a site, about a block\'s width across the flow.' },
    aspect: { type: 'number', default: 1.4, min: 0.5, max: 3, doc: 'Blocks are this much wider across the flow than along it (the transverse crevasses lie closer).' },
    sizeScale: { type: 'number', default: 140, min: 1, doc: 'The scale of the size field (m): zones of big blocks and of small ones.' },
    gap: { type: 'vec2', default: [0.8, 4], doc: 'Crevasse width between two blocks (m), least and most; each pair its own, wider between tiers.' },
    tier: { type: 'vec2', default: [30, 60], doc: 'Tier length along the flow (m), least and most; [0, 0] for none.' },
    terrace: { type: 'number', default: 0.55, min: 0, max: 1, doc: 'How much flatter than the slope each tier\'s top is: 0 the blocks follow the slope, 1 level tiers with a drop at each front.' },
    height: { type: 'vec2', default: [10, 32], doc: 'Least and most block height (m); within them Nye\'s depth there, varied.' },
    lean: { type: 'number', default: 16, min: 0, max: 60, doc: 'Most forward lean (deg), reached where the bed is steepest; one in ten leans back a little.' },
    tilt: { type: 'number', default: 10, min: 0, max: 45, doc: 'Random tilt either way of tops, walls and blocks (deg).' },
    topple: { type: 'number', default: 0.06, min: 0, max: 1, doc: 'Share of the smaller blocks (under 16 m) toppled: 30 to 65 deg over, sunk into the gaps.' },
    broken: { type: 'number', default: 0.25, min: 0, max: 1, doc: 'Share broken down or sunk: their tops lowered by 20 to 60 % of their height.' },
    towers: { type: 'number', default: 0.1, min: 0, max: 1, doc: 'Share standing up as towers, 10 to 40 % of their height above the surface.' },
    split: { type: 'number', default: 0.4, min: 0, max: 1, doc: 'Share of big blocks (wider than 12 m) split by a fresh crack into two leaning pieces.' },
    cuts: { type: 'int', default: 4, min: 0, max: 8, doc: 'Most fresh fracture cuts across a block\'s corners and top edges.' },
    holes: { type: 'number', default: 0.05, min: 0, max: 1, doc: 'Share of sites where the blocks have fallen in: a pit with fallen blocks in it.' },
    rubble: { type: 'number', default: 0.5, min: 0, max: SERACS_MAX_RUBBLE, doc: `Fallen blocks per block, lying in the gaps (at most ${SERACS_MAX_RUBBLE}).` },
    cap: { type: 'number', default: 1.2, min: 0, doc: 'Snow cap thickness on the tops (m): rounded, overhanging the walls a little; 0 for none.' },
    corridor: { type: 'array', check: SH.shaped(SH.listOf(SH.obj({ points: SH.listOf(SH.vec(2), 4096, 1), width: SH.num(0, 1e6) }, { required: ['points'] }), 64)), default: [], doc: 'Lanes kept free of blocks, every point of them: [{ points: [[x, z], ...], width (m) }] (a route through the icefall).' },
    region: { type: 'array', check: SH.shaped(SH.listOf(SH.listOf(SH.vec(2), 2, 2), 64)), default: [], doc: 'Only within these rectangles [[x0, z0], [x1, z1]] (one icefall of several glaciers); [] everywhere.' },
    seed: { type: 'int', default: 1 },
  },
  reads: ['field: ice, surface, bed, ux, uz, nye'],
  writes: ['triangles: closed blocks, their caps and fallen pieces; prim block (i32), piece (i32), fresh (f32: 0 an old surface or snow, 1 a fresh fracture, between for crevasse walls), inside (i32: fresh > 0.5), snow (i32: 1 on a cap); point up (0 at the floor, 1 at the top), N (smooth on the caps)', 'the field\'s icefallDrop (m)',
    'detail.seracs: count, pieces, rubble, tiers, area (m^2 of icefall), minBedSlope (deg, the gentlest bed under any block), heights [min, max], flow [x, z], blocks [{ id, site [x, z] (where its cell\'s site is: on the steep bed), at (its footprint\'s centre on the surface), size [along, across, height] (its smallest enclosing rectangle and visible height), yaw (rad of along from +x toward +z), lean [x, z] (top displacement per metre up), bedSlope, footprint [[x, z]...] }]'],
  example: "g.seracs('seracs', ice, { slope: 24, size: [6, 28], tier: [30, 60], corridor: [{ points: [[0, -600], [40, 0]], width: 40 }] })",
  pitfalls: ['Blocks stand on the ice surface lowered by icefallDrop: draw the glacier\'s surface lowered there, or they float on it.', 'The tiers lie across the icefall\'s mean flow: a sharply curving icefall gets its tiers a little askew at its sides.', 'A few thousand blocks at most: each is clipped from half-spaces in plain JavaScript.'],
  cook: async (ctx, [src], s) => {
    const g = new Geometry(), [, f] = pickField(ctx, src.clone(), s.field);
    for (const l of ['ice', 'surface', 'bed', 'ux', 'uz']) if (!f.layers.has(l)) ctx.fail('missing_layer', `seracs needs the glacier's '${l}' layer (cook a glacier first).`);
    if (!(s.size[0] > 0 && s.size[1] >= s.size[0])) ctx.fail('setting_range', 'size needs 0 < least <= most.');
    const [nx, nz] = f.dims, dx = f.dx, ox = f.origin[0], oz = f.origin[2], N = nx * nz;
    const ice = f.layer('ice'), surf = f.layer('surface'), bed = f.layer('bed'), ux = f.layer('ux'), uz = f.layer('uz'), nye = f.layers.has('nye') ? f.layer('nye') : null;
    const bil = (a, x, z) => { let fx = (x - ox) / dx - 0.5, fz = (z - oz) / dx - 0.5; fx = Math.max(0, Math.min(nx - 1.0001, fx)); fz = Math.max(0, Math.min(nz - 1.0001, fz)); const i = Math.floor(fx), k = Math.floor(fz), u = fx - i, v = fz - k, c = k * nx + i; return (a[c] * (1 - u) + a[c + 1] * u) * (1 - v) + (a[c + nx] * (1 - u) + a[c + nx + 1] * u) * v; };
    const slopeAt = (x, z) => Math.atan(Math.hypot(bil(bed, x + dx, z) - bil(bed, x - dx, z), bil(bed, x, z + dx) - bil(bed, x, z - dx)) / (2 * dx)) * 180 / Math.PI;
    const inRegion = (x, z) => !s.region.length || s.region.some(([[a, b], [c, d]]) => x >= Math.min(a, c) && x <= Math.max(a, c) && z >= Math.min(b, d) && z <= Math.max(b, d));
    const inGrid = (x, z) => x >= ox + dx && z >= oz + dx && x <= ox + (nx - 1) * dx && z <= oz + (nz - 1) * dx;
    const icefallAt = (x, z) => inGrid(x, z) && inRegion(x, z) && bil(ice, x, z) >= s.minIce && slopeAt(x, z) >= s.slope;
    // (every place tested against the lanes goes over every segment of them: counted as they go, WORK_LIMITS.corridor)
    let laneSegs = 1; for (const { points } of s.corridor) laneSegs += Math.max(1, points.length - 1);
    const lanes = workCounter(ctx.limits, 'corridor', { where: 'seracs', product: `lane segments tested (${laneSegs - 1} a place)`, ask: 'Fewer corridor points, or fewer and larger blocks' });
    const corridorDist = (x, z) => { lanes.add(laneSegs); let d = Infinity; for (const { points, width } of s.corridor) for (let j = 0; j + 1 < points.length; j++) { const [ax, az] = points[j], [bx, bz] = points[j + 1], ex = bx - ax, ez = bz - az, L2 = ex * ex + ez * ez || 1e-9, t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / L2)); d = Math.min(d, Math.hypot(x - ax - ex * t, z - az - ez * t) - width / 2); } return d; };
    // the icefall: its cells and their mean flow
    let mx = 0, mz = 0, cells = 0;
    const icells = [];
    for (let c = 0; c < N; c++) {
      const x = ox + (c % nx + 0.5) * dx, z = oz + (Math.floor(c / nx) + 0.5) * dx;
      if (ice[c] < s.minIce || !inRegion(x, z) || slopeAt(x, z) < s.slope) continue;
      const sp = Math.hypot(ux[c], uz[c]) || 1; mx += ux[c] / sp; mz += uz[c] / sp; cells++; icells.push(x, z);
    }
    const drop = new Float32Array(N);
    g.detail.seracs = { count: 0, pieces: 0, rubble: 0, tiers: 0, area: cells * dx * dx, minBedSlope: null, heights: [0, 0], flow: [0, 0], blocks: [] };
    if (cells) {
      const fl = Math.hypot(mx, mz) || 1, fx = mx / fl, fz = mz / fl;   // along the flow F = (fx, fz); across C = (-fz, fx)
      let X0 = 0, Z0 = 0; for (let i = 0; i < icells.length; i += 2) { X0 += icells[i]; Z0 += icells[i + 1]; } X0 /= cells; Z0 /= cells;
      const toA = (x, z) => (x - X0) * fx + (z - Z0) * fz, toB = (x, z) => -(x - X0) * fz + (z - Z0) * fx;
      const toW = (a, b) => [X0 + fx * a - fz * b, Z0 + fz * a + fx * b];
      let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
      for (let i = 0; i < icells.length; i += 2) { const a = toA(icells[i], icells[i + 1]), b = toB(icells[i], icells[i + 1]); a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b); }
      const rand = (() => { let t = (s.seed * 2654435761) >>> 0; return () => { t = (t + 0x6d2b79f5) >>> 0; let r = Math.imul(t ^ (t >>> 15), 1 | t); r ^= r + Math.imul(r ^ (r >>> 7), 61 | r); return ((r ^ (r >>> 14)) >>> 0) / 4294967296; }; })();
      const U = (lo, hi) => lo + (hi - lo) * rand(), gauss = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
      const [rmin, rmax] = s.size, asp = s.aspect, pad = rmax * 1.5;
      // 1. sites: candidates with radii from the size field and chance, biggest first; kept if no kept site is nearer than the
      //    mean of the two radii (in the frame scaled by aspect along the flow)
      const A0 = a0 - pad, A1 = a1 + pad, B0 = b0 - pad, B1 = b1 + pad;
      const nCand = Math.min(300000, Math.ceil((A1 - A0) * (B1 - B0) * asp / (rmin * rmin) * 3));
      const cand = [];
      for (let k = 0; k < nCand; k++) {
        const a = U(A0, A1), b = U(B0, B1), nf = 0.5 + 0.5 * perlin3(a / s.sizeScale, b / s.sizeScale, 0.37, s.seed + 5), u = Math.max(0, Math.min(1, 0.55 * nf + 0.45 * rand()));
        cand.push([a, b, rmin + (rmax - rmin) * u * u]);
      }
      cand.sort((p, q) => q[2] - p[2]);
      const cell = rmax, gnx = Math.ceil((A1 - A0) * asp / cell) + 1, gnb = Math.ceil((B1 - B0) / cell) + 1, grid = new Map(), sites = [];
      const gk = (i, j) => j * gnx + i;
      for (const [a, b, r] of cand) {
        const qa = (a - A0) * asp, qb = b - B0, gi = Math.floor(qa / cell), gj = Math.floor(qb / cell);
        let ok = true;
        for (let j = gj - 1; j <= gj + 1 && ok; j++) for (let i = gi - 1; i <= gi + 1 && ok; i++) for (const q of grid.get(gk(i, j)) ?? []) { const S = sites[q]; if (Math.hypot(S.qa - qa, S.qb - qb) < (S.r + r) / 2) { ok = false; break; } }
        if (!ok) continue;
        const id = sites.length, [x, z] = toW(a, b);
        sites.push({ id, a, b, qa, qb, r, x, z, active: false, hole: false });
        const key = gk(gi, gj); if (!grid.has(key)) grid.set(key, []); grid.get(key).push(id);
      }
      for (const S of sites) {
        if (!icefallAt(S.x, S.z) || corridorDist(S.x, S.z) < 0) continue;
        if (rand() < s.holes) S.hole = true; else S.active = true;
      }
      // 2. tiers across the flow: fronts every 30 to 60 m along it, wavy
      const tierOn = s.tier[1] > 0, fronts = [];
      // (a tier of no length, or one that steps backward, would never reach the far end)
      if (tierOn && !(s.tier[0] >= 0 && s.tier[1] >= s.tier[0])) ctx.fail('setting_range', `tier must be [least, most] with 0 <= least <= most (m), or [0, 0] for none; got ${JSON.stringify(s.tier)}.`);
      const guard = loopGuard('seracs: tier fronts along the flow', 1e5);
      if (tierOn) for (let a = A0; a < A1 + s.tier[1]; a += U(s.tier[0], s.tier[1])) { guard(); fronts.push(a); }
      const tierOf = (a, b) => {
        if (!tierOn) return [0, 0.5, 1];
        const aw = a + 0.22 * (s.tier[0] + s.tier[1]) / 2 * perlin3(b / 90, 0.71, 0.13, s.seed + 9);
        let k = 0; while (k + 1 < fronts.length && fronts[k + 1] <= aw) k++;
        const L = (fronts[k + 1] ?? fronts[k] + s.tier[1]) - fronts[k];
        return [k, Math.max(0, Math.min(1, (aw - fronts[k]) / L)), L];
      };
      for (const S of sites) { const [k, t, L] = tierOf(S.a, S.b); S.tier = k; S.t = t; S.L = L; }
      // 3. each active site's cell of the power diagram (weights (r / 2)^2), back in metres, shrunk by its crevasses
      const gapOf = (i, j) => {
        const h = hash01(s.seed + 17, Math.min(i, j), Math.max(i, j)), S = sites[j];
        let w = s.gap[0] + (s.gap[1] - s.gap[0]) * h ** 1.5;
        if (j >= 0 && S && S.tier !== sites[i].tier) w = w * 1.5 + 0.8;
        return w;
      };
      const blocks = [];
      for (const S of sites) {
        if (!S.active) continue;
        let poly = []; for (let k = 0; k < 10; k++) { const t = (k + 0.5) / 10 * Math.PI * 2, R = 1.25 * S.r / Math.cos(Math.PI / 10); poly.push([Math.cos(t) * R, Math.sin(t) * R, -2]); }
        const gi = Math.floor(S.qa / cell), gj = Math.floor(S.qb / cell), wi = (S.r / 2) ** 2;
        for (let j = gj - 3; j <= gj + 3; j++) for (let i = gi - 3; i <= gi + 3; i++) for (const q of grid.get(gk(i, j)) ?? []) {
          if (q === S.id) continue;
          const T = sites[q], da = T.qa - S.qa, db = T.qb - S.qb, D2 = da * da + db * db;
          poly = clipPoly(poly, da, db, (D2 - (T.r / 2) ** 2 + wi) / 2, q);
          if (poly.length < 3) break;
        }
        if (poly.length < 3) continue;
        // (metres: along the flow is scaled back by the aspect)
        let P2 = poly.map(([qa, qb, e]) => [qa / asp, qb, e]);
        const cxy = P2.reduce((m, p) => [m[0] + p[0] / P2.length, m[1] + p[1] / P2.length], [0, 0]);
        const lines = P2.map((A, i) => { const B = P2[(i + 1) % P2.length]; let nx2 = B[1] - A[1], ny2 = -(B[0] - A[0]); const l = Math.hypot(nx2, ny2) || 1; nx2 /= l; ny2 /= l; if (nx2 * ((A[0] + B[0]) / 2 - cxy[0]) + ny2 * ((A[1] + B[1]) / 2 - cxy[1]) < 0) { nx2 = -nx2; ny2 = -ny2; } return [nx2, ny2, nx2 * A[0] + ny2 * A[1], A[2]]; });
        for (const [lx, ly, d, e] of lines) { const w = e >= 0 ? gapOf(S.id, e) : s.gap[0]; P2 = clipPoly(P2, lx, ly, d - w / 2, e); if (P2.length < 3) break; }
        // the corridors: every point of a block at least half their width from their line
        for (const { points, width } of s.corridor) for (let j = 0; j + 1 < points.length; j++) {
          const [pax, paz] = points[j], [pbx, pbz] = points[j + 1], Aa = toA(pax, paz) - S.a, Ab = toB(pax, paz) - S.b, Ba = toA(pbx, pbz) - S.a, Bb = toB(pbx, pbz) - S.b;
          const ea = Ba - Aa, eb = Bb - Ab, L = Math.hypot(ea, eb) || 1, t = (-Aa * ea - Ab * eb) / (L * L);
          if (t < -0.3 || t > 1.3 || Math.abs((-Aa) * (-eb / L) + (-Ab) * (ea / L)) > width / 2 + 3 * rmax) continue;
          let na = -eb / L, nb = ea / L; const side = (0 - Aa) * na + (0 - Ab) * nb; if (side < 0) { na = -na; nb = -nb; }
          // keep (p - A) . n >= width / 2: -n . p <= -n . A - width / 2
          P2 = clipPoly(P2, -na, -nb, -(na * Aa + nb * Ab) - width / 2, -3); if (P2.length < 3) break;
        }
        if (P2.length < 3 || Math.abs(polyArea(P2)) < (rmin * 0.45) ** 2) continue;
        S.poly = P2; blocks.push(S);
      }
      // 4. heights, and the floor between the blocks lowered by most of their height round them
      for (const S of [...blocks, ...sites.filter(q => q.hole)]) {
        const h0 = bil(ice, S.x, S.z), base = Math.min(nye ? bil(nye, S.x, S.z) : h0, h0);
        S.H = Math.max(s.height[0], Math.min(s.height[1], base * Math.exp(0.3 * gauss()) * (1 + 0.25 * S.t)));
        const r = S.poly ? Math.max(...S.poly.map(p => Math.hypot(p[0], p[1]))) : S.r / 2, i0 = Math.floor((S.x - 1.25 * r - ox) / dx), i1 = Math.ceil((S.x + 1.25 * r - ox) / dx), k0 = Math.floor((S.z - 1.25 * r - oz) / dx), k1 = Math.ceil((S.z + 1.25 * r - oz) / dx);
        for (let k = Math.max(0, k0); k <= Math.min(nz - 1, k1); k++) for (let i = Math.max(0, i0); i <= Math.min(nx - 1, i1); i++) {
          const d = Math.hypot(ox + (i + 0.5) * dx - S.x, oz + (k + 0.5) * dx - S.z), w = Math.max(0, 1 - d / (r * 1.25));
          drop[k * nx + i] = Math.max(drop[k * nx + i], S.H * 0.9 * Math.min(1, w * 2));
        }
      }
      // 5. the blocks
      const out = { P: [], N: [], up: [], tris: [], block: [], piece: [], fresh: [], snow: [] };
      let pieceN = 0, rubbleN = 0, hmin = Infinity, hmax = 0, minSlope = Infinity;
      const list = [];
      // (the mesh held to the node's limits as each point and triangle is added, with the field it comes out with: seven
      // numbers a point, five a triangle and its three corners; its points to GEO_LIMITS.builder too, since they grow in
      // plain arrays. Blocks and their rubble stop there, long before memory runs out)
      const lim = { ...GEO_LIMITS, ...ctx.limits }, maxP = Math.min(lim.points, GEO_LIMITS.builder);
      let fieldValues = f.layers.has('icefallDrop') ? 0 : N;
      for (const fl of src.fields.values()) { if (!fl.layers.size) fieldValues += fl.count ?? 0; for (const d of fl.layers.values()) fieldValues += d.length; }
      let np = 0, nt = 0;
      const room = (p, t) => {
        np += p; nt += t;
        if (np > maxP || nt > lim.prims || 3 * nt > lim.vertices || 7 * np + 5 * nt + fieldValues > lim.values) {
          plannedFits(ctx.limits, { points: np, prims: nt, vertices: 3 * nt, values: 7 * np + 5 * nt + fieldValues }, `seracs (${list.length} blocks so far, and their rubble)`);
          overLimit(`seracs would make ${np} points (${list.length} blocks so far, and their rubble), more than the ${GEO_LIMITS.builder} it may hold in plain arrays (GEO_LIMITS.builder)`, 'Larger blocks (size), less rubble, or a smaller region.');
        }
      };
      const emit = (q, place, blockId, fresh, snow, floorY, topY, normals) => {
        const map = new Map(), pid = pieceN++;
        for (const t of q.T) {
          if (t[3] === -1) continue;
          room(0, 1);
          const tri = [];
          for (let k = 0; k < 3; k++) {
            let o = map.get(t[k]);
            if (o === undefined) { room(1, 0); o = out.P.length / 3; map.set(t[k], o); const w = place(q.P[t[k]]); out.P.push(w[0], w[1], w[2]); out.up.push(Math.max(0, Math.min(1, (w[1] - floorY) / Math.max(1, topY - floorY)))); const nn = normals ? place.dir(normals[t[k]]) : [0, 0, 0]; out.N.push(nn[0], nn[1], nn[2]); }
            tri.push(o);
          }
          out.tris.push(tri); out.block.push(blockId); out.piece.push(pid); out.fresh.push(snow ? 0 : fresh(t[3])); out.snow.push(snow ? 1 : 0);
        }
      };
      const tagFresh = t => (t === 0 ? 0 : t);
      for (const S of blocks) {
        const sl = slopeAt(S.x, S.z), s0 = bil(surf, S.x, S.z), e = 6;
        const gu = (bil(surf, S.x + fx * e, S.z + fz * e) - bil(surf, S.x - fx * e, S.z - fz * e)) / (2 * e), gv = (bil(surf, S.x - fz * e, S.z + fx * e) - bil(surf, S.x + fz * e, S.z - fx * e)) / (2 * e);
        const tanS = Math.max(0, -gu), off0 = tierOn ? s.terrace * S.L * tanS * (S.t - 0.5) : 0;
        const kind = rand();
        const shift = kind < s.broken ? -U(0.2, 0.6) * S.H : kind > 1 - s.towers ? U(0.1, 0.4) * S.H : 0;
        const off = off0 + shift, floorL = (s0 - bil(drop, S.x, S.z)) - (s0 + off), bottom = Math.min(floorL - 3, -4);
        hmin = Math.min(hmin, S.H); hmax = Math.max(hmax, S.H); minSlope = Math.min(minSlope, sl);
        // the block in its own frame (u along the flow, y up, v across; the top's centre at the origin)
        let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity; for (const [a, b] of S.poly) { u0 = Math.min(u0, a); u1 = Math.max(u1, a); v0 = Math.min(v0, b); v1 = Math.max(v1, b); }
        const ext = Math.max(u1 - u0, v1 - v0), tl = s.tilt * Math.PI / 180, planes = [];
        // (only the smaller blocks topple: a big one breaks up first)
        const toppled = ext < 16 && rand() < s.topple;
        // walls: each edge's own tilt (a few overhang, most stand or batter a little); the floor; the top
        // (outward from the cell's centroid: shrunk by its gaps, a thin cell need not hold its own site any more)
        const pc = S.poly.reduce((m, p) => [m[0] + p[0] / S.poly.length, m[1] + p[1] / S.poly.length], [0, 0]);
        for (let i = 0; i < S.poly.length; i++) {
          const A = S.poly[i], B = S.poly[(i + 1) % S.poly.length]; let na = B[1] - A[1], nb = -(B[0] - A[0]); const l = Math.hypot(na, nb) || 1; na /= l; nb /= l;
          if (na * (A[0] - pc[0]) + nb * (A[1] - pc[1]) < 0) { na = -na; nb = -nb; }
          const phi = U(-0.8, 0.6) * tl;
          planes.push({ n: [na * Math.cos(phi), Math.sin(phi), nb * Math.cos(phi)], d: (na * A[0] + nb * A[1]) * Math.cos(phi), tag: U(0.45, 0.9) });
        }
        planes.push({ n: [0, -1, 0], d: -bottom, tag: 0.5 });
        planes.push({ n: unit3([-gu * (1 - (tierOn ? s.terrace : 0)) + Math.tan(U(-1, 1) * tl), 1, -gv * 0.7 + Math.tan(U(-1, 1) * tl)]), d: 0, tag: 0 });
        let faces = convexBlock(planes);
        // fresh fracture cuts: across corners (steep, taking 8 to 30 % of the block that way) and top edges (chamfers, 12 to 45 %:
        // ridged and pointed tops)
        const ncut = Math.floor(rand() * (s.cuts + 1));
        for (let c = 0; c < ncut && faces.length; c++) {
          const th = U(0, Math.PI * 2), chamfer = rand() < 0.45, n = chamfer ? unit3([Math.cos(th) * 0.7, U(0.4, 0.85), Math.sin(th) * 0.7]) : unit3([Math.cos(th), U(-0.25, 0.25), Math.sin(th)]);
          const [lo, hi] = support(faces, n); planes.push({ n, d: hi - (hi - lo) * (chamfer ? U(0.12, 0.45) : U(0.08, 0.3)), tag: 1 }); faces = convexBlock(planes);
        }
        if (faces.length < 4) continue;
        // a big block split by a fresh crack (mostly across the flow) into two pieces that lean apart
        let pieces = [{ faces }];
        if (ext > 12 && rand() < s.split) {
          const th = (rand() < 0.65 ? 0 : Math.PI / 2) + U(-0.6, 0.6), n = unit3([Math.cos(th), U(-0.2, 0.2), Math.sin(th)]), [lo, hi] = support(faces, n), d = lo + (hi - lo) * U(0.35, 0.65), w = U(0.4, 1.6);
          const fa = convexBlock([...planes, { n, d, tag: 1 }]), fb = convexBlock([...planes, { n: n.map(v => -v), d: -d, tag: 1 }]);
          const ax = unit3([n[2], 0, -n[0]]), ang = U(3, 10) * Math.PI / 180;
          pieces = [{ faces: fa, move: n.map(v => -v * w / 2), axis: ax, ang: -ang }, { faces: fb, move: n.map(v => v * w / 2), axis: ax, ang }].filter(p => p.faces.length >= 4);
        }
        for (const p of pieces) p.q = facesSoup(p.faces);
        // the lean (about the across axis, from the floor), the roll (about the flow); toppled ones far over and sunk
        const steep = Math.min(1, Math.max(0, (sl - s.slope) / 20));
        let lam = (rand() < 0.1 ? -rand() * 0.35 : (0.25 + 0.75 * steep) * (0.3 + 0.7 * rand())) * s.lean * Math.PI / 180, rho = U(-1, 1) * tl, sink = 0;
        if (toppled) { lam = U(30, 65) * Math.PI / 180 * (rand() < 0.8 ? 1 : -1); rho += U(-0.4, 0.4); sink = U(0.5, 0.8) * Math.max(4, -floorL); }
        const O = [S.x, s0 + off, S.z];
        const makePlace = (lam2, rho2, piece) => {
          const cl = Math.cos(lam2), sn = Math.sin(lam2), cr = Math.cos(rho2), sr = Math.sin(rho2);
          const rot = p => { let [u, y, v] = [p[0], p[1] - floorL, p[2]]; [u, y] = [u * cl + y * sn, -u * sn + y * cl]; [y, v] = [y * cr - v * sr, y * sr + v * cr]; return [u, y + floorL, v]; };
          const rp = p => {
            let r = p;
            if (piece?.axis) {   // the piece's own tip, about its base on the crack, then apart
              const a = piece.axis, c = Math.cos(piece.ang), sN = Math.sin(piece.ang), b = [r[0], r[1] - floorL, r[2]], k = dot3(a, b), cx = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
              r = [b[0] * c + cx[0] * sN + a[0] * k * (1 - c) + piece.move[0], b[1] * c + cx[1] * sN + a[1] * k * (1 - c) + floorL + piece.move[1], b[2] * c + cx[2] * sN + a[2] * k * (1 - c) + piece.move[2]];
            }
            return rot(r);
          };
          const toWorld = p => [O[0] + fx * p[0] - fz * p[2], O[1] + p[1] - sink, O[2] + fz * p[0] + fx * p[2]];
          const place = p => toWorld(rp(p));
          place.dir = nrm => { const a = rp([nrm[0], nrm[1] + floorL, nrm[2]]), b = rp([0, floorL, 0]); return unit3([fx * (a[0] - b[0]) - fz * (a[2] - b[2]), a[1] - b[1], fz * (a[0] - b[0]) + fx * (a[2] - b[2])]); };
          place.up = () => { const a = rp([0, floorL + 1, 0]), b = rp([0, floorL, 0]); return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; };
          return place;
        };
        // (every point clear of the corridors; else upright and still, else none)
        const clearOf = places => { if (!s.corridor.length) return true; for (const { q: pq, place } of places) for (const t of pq.T) for (let k = 0; k < 3; k++) { const w = place(pq.P[t[k]]); if (corridorDist(w[0], w[2]) < 0) return false; } return true; };
        let placed = pieces.map(p => ({ ...p, place: makePlace(lam, rho, p) }));
        if (!clearOf(placed)) { lam = Math.min(Math.abs(lam), 0.08); rho = 0; sink = 0; placed = pieces.map(p => ({ ...p, place: makePlace(lam, rho, p) })); if (!clearOf(placed)) continue; }
        const id = list.length, floorY = s0 - bil(drop, S.x, S.z) - sink;
        let topY = -Infinity; for (const { q: pq, place } of placed) for (const t of pq.T) for (let k = 0; k < 3; k++) topY = Math.max(topY, place(pq.P[t[k]])[1]);
        // (a block sunk all the way under the floor is not there)
        if (topY < floorY + 1) continue;
        const foot = [];
        for (const pc of placed) {
          emit(pc.q, pc.place, id, tagFresh, false, floorY, topY, null);
          for (const t of pc.q.T) for (let k = 0; k < 3; k++) { const w = pc.place(pc.q.P[t[k]]); if (w[1] > floorY + 0.5) foot.push([w[0], w[2]]); }
          if (s.cap > 0 && Math.abs(lam) < 0.6) {
            // (no lip over a corridor: by a lane the cap stops at the wall, or there is none)
            const capClear = c => !c || !s.corridor.length || c.P.every(p => { const w = pc.place(p); return corridorDist(w[0], w[2]) >= 0; });
            let cap = snowCap(pc.faces, s.cap, 0.45, rand);
            if (!capClear(cap)) { cap = snowCap(pc.faces, s.cap, 0, rand); if (!capClear(cap)) cap = null; }
            if (cap) emit({ P: cap.P, T: cap.T.map(t => [...t, 0]) }, pc.place, id, () => 0, true, floorY, topY + cap.h, cap.N);
          }
        }
        const H2 = hull2(foot.length >= 3 ? foot : S.poly.map(([a, b]) => toW(S.a + a, S.b + b))), R = minRect(H2), up = placed[0].place.up(), wu = [fx * up[0] - fz * up[2], up[1], fz * up[0] + fx * up[2]];
        list.push({ id, site: [+S.x.toFixed(2), +S.z.toFixed(2)], at: [+R.centre[0].toFixed(2), +bil(surf, R.centre[0], R.centre[1]).toFixed(2), +R.centre[1].toFixed(2)], size: [+R.size[0].toFixed(2), +R.size[1].toFixed(2), +(topY - floorY).toFixed(2)], yaw: +R.yaw.toFixed(4), lean: [+(wu[0] / wu[1]).toFixed(4), +(wu[2] / wu[1]).toFixed(4)], bedSlope: +sl.toFixed(2), footprint: H2.map(p => [+p[0].toFixed(2), +p[1].toFixed(2)]) });
        // fallen blocks at its foot, in the gaps
        const nr = Math.floor(s.rubble * (0.4 + 1.2 * rand()));
        for (let k = 0; k < nr; k++) rubbleN += fallen(S, U(1.2, 4.5), id) ? 1 : 0;
      }
      // the holes: pits with fallen blocks in them
      for (const S of sites) if (S.hole) { const n = 3 + Math.floor(rand() * 3); for (let k = 0; k < n; k++) rubbleN += fallen(S, U(2, 7), -1) ? 1 : 0; }
      function fallen(S, sz, blockId) {
        // where: by a corner of the block, out in its gap (or anywhere in the pit)
        let wx, wz;
        if (S.poly) { const P = S.poly[Math.floor(rand() * S.poly.length)], l = Math.hypot(P[0], P[1]) || 1, o = 0.6 + sz * 0.3; [wx, wz] = toW(S.a + P[0] + P[0] / l * o, S.b + P[1] + P[1] / l * o); }
        else { const t = rand() * Math.PI * 2, r = Math.sqrt(rand()) * S.r * 0.45; [wx, wz] = toW(S.a + Math.cos(t) * r, S.b + Math.sin(t) * r); }
        if (!inGrid(wx, wz) || corridorDist(wx, wz) < sz) return false;
        const floorY = bil(surf, wx, wz) - bil(drop, wx, wz);
        const hy = sz * U(0.25, 0.4), hz = sz * U(0.3, 0.5);
        const planes = [[[1, 0, 0], sz / 2], [[-1, 0, 0], sz / 2], [[0, 1, 0], hy], [[0, -1, 0], hy], [[0, 0, 1], hz], [[0, 0, -1], hz]].map(([n, d]) => ({ n, d, tag: 0.75 }));
        let faces = convexBlock(planes);
        for (let c = 0; c < 5; c++) { const n = unit3([gauss(), gauss(), gauss()]), [lo, hi] = support(faces, n); planes.push({ n, d: hi - (hi - lo) * U(0.1, 0.35), tag: 1 }); faces = convexBlock(planes); }
        if (faces.length < 4) return false;
        const q = facesSoup(faces);
        const yaw = U(0, Math.PI * 2), pit = U(-0.6, 0.6), rol = U(-0.6, 0.6), cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pit), sp = Math.sin(pit), cr = Math.cos(rol), sr = Math.sin(rol);
        const rot = p => { let [x, y, z] = p; [y, z] = [y * cr - z * sr, y * sr + z * cr]; [x, y] = [x * cp - y * sp, x * sp + y * cp]; [x, z] = [x * cy + z * sy, -x * sy + z * cy]; return [x, y, z]; };
        const place = p => { const r = rot(p); return [wx + r[0], floorY + sz * 0.15 + r[1], wz + r[2]]; };
        emit(q, place, blockId, () => 0.75, false, floorY - 1, floorY + sz, null);
        return true;
      }
      if (list.length) {
        const np = out.P.length / 3;
        g.points.count = np; g.points.set('P', 'f32', 3, Float32Array.from(out.P)); g.points.set('N', 'f32', 3, Float32Array.from(out.N));
        g.points.set('up', 'f32', 1, Float32Array.from(out.up));
        g.setPolys(out.tris, true);
        g.prims.set('block', 'i32', 1, Int32Array.from(out.block)); g.prims.set('piece', 'i32', 1, Int32Array.from(out.piece));
        g.prims.set('fresh', 'f32', 1, Float32Array.from(out.fresh)); g.prims.set('inside', 'i32', 1, Int32Array.from(out.fresh, v => (v > 0.5 ? 1 : 0)));
        g.prims.set('snow', 'i32', 1, Int32Array.from(out.snow));
      }
      Object.assign(g.detail.seracs, { count: list.length, pieces: pieceN, rubble: rubbleN, tiers: tierOn ? new Set(blocks.map(b => b.tier)).size : 0, minBedSlope: list.length ? minSlope : null, heights: list.length ? [hmin, hmax] : [0, 0], flow: [fx, fz], blocks: list });
    }
    const outF = src.clone(), [, f2] = pickField(ctx, outF, s.field); f2.setLayer('icefallDrop', drop);
    g.fields = outF.fields;
    return g;
  },
};

export default [glacier, seracs];
