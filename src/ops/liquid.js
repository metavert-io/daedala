// liquid: water in 3D in a box on the GPU (src/solvers/liquid.js): particles on a staggered grid (FLIP or APIC), a
// pressure projection that converges, a sub-cell free surface; filled from boxes, spheres, closed meshes or points; jets;
// obstacles from closed meshes, height fields or a signed-distance volume; floating bodies pushed by the liquid's own pressure.
import { Geometry, Field } from '../geo/geometry.js';
import { fail } from '../errors.js';
import { meshQuery } from '../geo/query.js';
import { trapGpuErrors } from '../host/gpu.js';
import { solidCells, sdfFromSolid, meshTriangles, meshTreeWords } from './obstacles.js';
import { GEO_LIMITS, nodeMemory, overLimit, plannedFits, plannedWork, workCounter } from '../geo/limits.js';
import * as SH from './shapes.js';

const vec = (v, n) => Array.isArray(v) && v.length === n && v.every(Number.isFinite);
const SIDE_NAMES = ['x0', 'x1', 'y0', 'y1', 'z0', 'z1'];
// the most particles a run may have (the particles setting's most, and what the automatic capacity stays within)
const MAX_PARTICLES = 16e6;

// What a run holds while it cooks, in values (4-byte words), each with what it is: the solver's buffers (src/solvers/
// liquid.js, liquid-whitewater.js and particles.js) on the GPU and the arrays three.js keeps of them, what is read back of
// them, the obstacles' distances on the GPU, and the result. dims: the grid's cells; NP particles; W whitewater's pool (0:
// none); bodies: with floating bodies; track: frames recorded (0: none); cache: the cache setting, when one is written; sdf:
// the obstacles' distances (their number: a volume's cells, or the grid's), 0 for none; air: the air's pressure pressed on
// the liquid (the air setting). [[values, what]...]
// Every buffer the solver makes is counted twice, once on the GPU and once for the typed array three.js keeps of it
// (instancedArray holds the array it uploads from, or one it makes of the buffer's size, for as long as the buffer lives:
// real memory, as large as the buffer). A buffer made over an array the op already holds and has counted (the obstacles'
// distances) is counted once, on the GPU. (liquidValues, the capacity rule, counts one copy of each buffer: the run's state,
// held to limits.values as a result would be; this account holds both copies and what is read back to MEMORY_FACTOR times
// that.) The obstacles' cells and distances on the CPU are counted as they are made, before the fill: not here.
export function liquidMemory([NX, NY, NZ], NP, W, { bodies = false, track = 0, cache = null, sdf = 0, air = false } = {}) {
  const NC = NX * NY * NZ, NF = (NX + 1) * NY * NZ + NX * (NY + 1) * NZ + NX * NY * (NZ + 1);
  const both = (v, what) => [[v, `${what} on the GPU`], [v, `${what} (the array three.js keeps of it)`]];
  // (the multigrid's levels, as the solver makes them: each axis of three cells or more halved, at most twelve levels)
  let levels = 0;
  for (let d = [NX, NY, NZ], l = 1; ; l++) {
    levels += d[0] * d[1] * d[2];
    const cz = d.map(v => v >= 3);
    if (!cz.some(Boolean) || d[0] * d[1] * d[2] <= 64 || l >= 12) break;
    d = d.map((v, a) => (cz[a] ? Math.ceil(v / 2) : v));
  }
  return [
    // the particles: positions, velocities, APIC's affine vectors (vec4s), the free list
    ...both(4 * NP, "the particles' positions"), ...both(4 * NP, "the particles' velocities"), ...both(12 * NP, "the particles' affine vectors"), ...both(NP, 'the free list'),
    // the faces: momentum and weight, velocity, the velocity from the particles and a spare (vec4s)
    ...both(2 * NF, "the faces' momenta"), ...both(4 * NF, "the faces' velocities"), ...both(4 * NF, "the faces' velocities from the particles"), ...both(4 * NF, "the faces' spare velocities"),
    // the cells: density, info, solids' velocity, solid, pressure, the volume correction, the multigrid's levels, the bodies'
    ...both(NC, "the cells' densities"), ...both(4 * NC, "the cells' info"), ...both(4 * NC, "the solids' velocities"), ...both(NC, 'the solid cells'),
    ...both(4 * NC, "the pressure's vectors"), ...both(2 * NC, 'the volume correction'), ...both(4 * levels, "the multigrid's levels"), ...(bodies ? both(2 * NC, "the bodies' pressures") : []),
    // (air pressed on the liquid: the air's pressure, a cell's float)
    ...(air ? both(NC, "the air's pressure") : []),
    // the obstacles' distances on the GPU (three.js keeps the op's own array of them)
    ...(sdf ? [[sdf, "the obstacles' distances on the GPU"]] : []),
    // read back: the particles, and the grid (info, pressure, faces, the multigrid's first level, the correction)
    [4 * NP, "the particles' positions read back"], [4 * NP, "the particles' velocities read back"],
    [4 * NC, "the cells' info read back"], [4 * NC, 'the pressure read back'], [4 * NF, 'the faces read back'], [4 * NC, "the multigrid's first level read back"], [2 * NC, 'the correction read back'],
    // whitewater: its pool's positions, velocities, kinds and sizes, the merging's gas (only the array three.js keeps: no
    // pass of spray, foam and bubbles uses it), and what is read back of the four
    ...(W ? [...both(4 * W, "whitewater's positions"), ...both(4 * W, "whitewater's velocities"), ...both(W, "whitewater's kinds"), ...both(W, "whitewater's sizes"), [W, "whitewater's gas (the array three.js keeps of it)"], [10 * W, 'whitewater read back']] : []),
    // track's record of every frame, and the result: the particles (P and v, and whitewater's three), the grid's six layers
    ...(track ? [[32 * track, "track's record of every frame"]] : []),
    // a cache's frame: its particles (and with surface, those kept and the columns they are sorted in), whitewater's
    ...(cache ? [[6 * NP, "a cache frame's particles"], ...(cache.surface > 0 ? [[12 * NP, "a cache frame's surface"]] : []), ...(cache.whitewater && W ? [[9 * W, "a cache frame's whitewater"]] : [])] : []),
    [6 * (NP + W), "the result's particles"], ...(W ? [[3 * (NP + W), "the result's whitewater"]] : []), [6 * NC, "the result's grid"],
  ];
}

// The work a run does, in cell passes (WORK_LIMITS.liquid). Each substep, every cell once for each pressure iteration (mgpcg) or
// cycle (multigrid) and LIQUID_STEP times more (the rest of the substep's passes), a small grid counted as LIQUID_FLOOR cells
// (what a substep's dispatches cost however small the grid), and every particle of the capacity LIQUID_PARTICLE times (to
// the grid, back and moved); each frame, whitewater's pool and its tries once; each time the particles are read back and
// gone through (track's frames, a cache's, the sea's start and run-up, the end), each particle LIQUID_READ times, and each
// time the grid is (track's frames, the sea's measures, the end), each cell twice that; filling a mesh, LIQUID_RAY a ray; at
// sea, the search for the biggest sets LIQUID_WAVE for each wave at each of its samples; the fills, their dispatches and
// lattice points; and the jets, what they emit each substep they are on (jetFrame).
// The substeps are counted as they are taken: before anything is made, the fewest every frame takes (`substeps`), so a run
// that cannot fit even so fails at once; then, frame by frame, each substep a frame takes past those, before it is run
// (liquidSubstep, a work counter), so a run that is fast for long fails as soon as its budget is spent. What a frame takes
// depends only on the settings and the simulation (the fastest particle of the last frame), never on a clock.
// Measured on an Apple M5 Pro, its GPU shared with other work: a cell pass takes 0.4 to 2.6 ns (the most in long runs at sea,
// which measure the sea every few frames), a ray cast 150 to 500 ns, a particle read back and measured about 25 ns.
// WORK_LIMITS.liquid is about eleven times the largest real run as it is taken (liquid-lab's notch at sea: 3,840 frames at
// 1.05 substeps a frame on average, 2.2e10, about a minute here), so the most it allows takes some 4 to 11 minutes: ten
// times the notch cannot fit in three, the notch alone taking about one. { units, product }
export const LIQUID_FLOOR = 1 << 17, LIQUID_STEP = 16, LIQUID_PARTICLE = 4, LIQUID_READ = 24, LIQUID_RAY = 512, LIQUID_WAVE = 16;
// a substep's cell passes: every cell (a small grid as LIQUID_FLOOR) for each iteration and LIQUID_STEP more, and every
// particle of the capacity LIQUID_PARTICLE times
export const liquidSubstep = ({ cells, particles = 0, iterations }) => Math.max(cells, LIQUID_FLOOR) * (iterations + LIQUID_STEP) + particles * LIQUID_PARTICLE;
// What jets emit, and filling the fills: a dispatch of JET_BATCH threads (the solver's emitBatch) counted JET_DISPATCH, an
// eighth of a cell pass a thread, and one of FILL_BATCH (its fillBatch) FILL_DISPATCH at the same rate; each particle made,
// or lattice point tried, LIQUID_PARTICLE
export const JET_BATCH = 1 << 16, JET_DISPATCH = 8192, FILL_BATCH = 1 << 20, FILL_DISPATCH = 1 << 17;
// fills: { points, dispatches } (the fills' lattice points and the dispatches they take: fillLattice); jets: the units of
// what the jets emit (jetFrame's, summed over the frames each is on)
export function liquidWork({ cells, particles = 0, frames, substeps, iterations, whitewater = 0, readParticles = 0, readGrid = 0, rays = 0, waveSamples = 0, fills = null, jets = 0 }) {
  const fillUnits = fills ? fills.dispatches * FILL_DISPATCH + fills.points * LIQUID_PARTICLE : 0;
  const units = frames * substeps * liquidSubstep({ cells, particles, iterations }) + frames * whitewater
    + LIQUID_READ * (readParticles * particles + 2 * readGrid * cells) + rays * LIQUID_RAY + waveSamples * LIQUID_WAVE + fillUnits + jets;
  const terms = [`${frames} frames x ${substeps} substeps x (${cells} cells${cells < LIQUID_FLOOR ? `, counted as ${LIQUID_FLOOR},` : ''} x (${iterations} + ${LIQUID_STEP})${particles ? ` + ${particles} particles x ${LIQUID_PARTICLE}` : ''})`];
  if (whitewater) terms.push(`${frames} frames x ${whitewater} of whitewater's pool and tries`);
  if (readParticles && particles) terms.push(`${readParticles} reads x ${particles} particles x ${LIQUID_READ}`);
  if (readGrid) terms.push(`${readGrid} reads x ${cells} cells x ${2 * LIQUID_READ}`);
  if (rays) terms.push(`${rays} rays filling a mesh x ${LIQUID_RAY}`);
  if (waveSamples) terms.push(`${waveSamples} wave samples searching for the biggest sets x ${LIQUID_WAVE}`);
  if (fillUnits) terms.push(`the fills' ${fills.dispatches} dispatches x ${FILL_DISPATCH} and ${fills.points} lattice points x ${LIQUID_PARTICLE}`);
  if (jets) terms.push(`${jets} for what the jets emit (${JET_DISPATCH} a dispatch and ${LIQUID_PARTICLE} a particle, each substep they are on)`);
  return { units, product: `cell passes (${terms.join(' + ')})` };
}

// What jets emit in a frame of dtf at k substeps, as the solver makes them (each substep, a jet that is on emits
// pi r^2 v h / Vp particles, what is left of a particle carried, at most np at once, in batches of JET_BATCH):
// { particles, units } (JET_DISPATCH a batch and LIQUID_PARTICLE a particle). jets: [{ radius, v (m/s), on }]
export function jetFrame(jets, { dtf, k, Vp, np }) {
  let particles = 0, units = 0;
  for (const j of jets) {
    if (!j.on || !(j.v > 0)) continue;
    const each = Math.PI * j.radius ** 2 * j.v * dtf / k / Vp, n = Math.min(Math.ceil(each) + 1, np);
    particles += each * k; units += k * (JET_DISPATCH * Math.ceil(n / JET_BATCH) + LIQUID_PARTICLE * n);
  }
  return { particles, units };
}

// The frames a jet is on in: the run turns it on for frame m (its time m / fps; the spin-up's frames before 0) when
// start <= m / fps < stop, so a jet on for a moment, far less than a frame, is on for the whole frame it falls in. The
// frames from `first` to `last`: [from, to), each found as the run tests it (a search over the frames, 64 steps at most).
export function jetOn({ start, stop }, fps, first, last) {
  const least = test => { let lo = first, hi = last + 1; while (lo < hi) { const m = Math.floor((lo + hi) / 2); if (test(m)) hi = m; else lo = m + 1; } return lo; };
  const from = least(m => m / fps >= start), to = least(m => !(m / fps < stop));
  return { from, to, frames: Math.max(0, to - from) };
}
// The jets of a run (checked settings: at, velocity, radius, start, stop) over its frames `first` to `last` at fps, a
// particle Vp m^3: each one's frames and what it emits in a frame (pi r^2 |v| / fps / Vp); what they all need over the run
// (each its frames' worth); and the most they emit in one frame together (the sum of those on, at the frame each starts).
export function liquidJets(jets, { fps, first, last, Vp }) {
  const list = jets.map(j => {
    const v = Math.hypot(...j.velocity), on = jetOn(j, fps, first, last);
    return { radius: j.radius, v, ...on, need: Math.PI * j.radius ** 2 * v * (on.frames / fps) / Vp, frame: Math.PI * j.radius ** 2 * v / fps / Vp };
  });
  let peak = 0;
  for (const a of list) if (a.frames) peak = Math.max(peak, list.reduce((t, b) => t + (b.frames && b.from <= a.from && a.from < b.to ? b.frame : 0), 0));
  return { list, need: list.reduce((t, a) => t + a.need, 0), peak };
}
// The work of what the jets emit over the run at k substeps a frame (liquidJets' list): each jet's jetFrame for its frames
export const jetRunWork = (list, { fps, k, Vp, np }) => list.reduce((t, a) => t + (a.frames ? a.frames * jetFrame([{ radius: a.radius, v: a.v, on: true }], { dtf: 1 / fps, k, Vp, np }).units : 0), 0);
// What the jets on in a frame (on[q]: jet q of liquidJets' list) emit at k substeps past what they emit at the fewest, as
// the run counts each substep a frame takes past those (0 at the fewest or with none on)
export function jetsPast(list, on, { fps, k, fewest, Vp, np }) {
  const now = list.filter((a, q) => on[q]).map(a => ({ radius: a.radius, v: a.v, on: true }));
  if (!now.length || !(k > fewest)) return 0;
  const at = n => jetFrame(now, { dtf: 1 / fps, k: n, Vp, np }).units;
  return Math.max(0, at(k) - at(fewest));
}

// The mesh fill's jitter (seed = seed x 16807 mod 2^31 - 1 from 7, three draws a site, the sites in the lattice's order) as
// it stands before site (i, j, k) of a lattice of n = [n0, n1, n2] sites: 7 x 16807^(3 (i + n0 (j + n1 k))), found by
// powers, so a fill that visits only some of the sites gives each the jitter it had when every one was visited. Products in
// halves of 16 bits stay exact in a double. rowSeed(n) -> (i, j, k) => seed
const PM = 2147483647;
const mulmod = (a, b) => ((a * Math.floor(b / 65536)) % PM * 65536 + a * (b % 65536)) % PM;
const powmod = (a, e) => { let r = 1; for (a %= PM; e > 0; e = Math.floor(e / 2)) { if (e % 2) r = mulmod(r, a); a = mulmod(a, a); } return r; };
export function rowSeed(n) {
  const site = powmod(16807, 3), row = powmod(site, n[0]), slab = powmod(row, n[1]);
  return (i, j, k) => mulmod(mulmod(mulmod(7, powmod(slab, k)), powmod(row, j)), powmod(site, i));
}

// the most fills and jets a liquid may have (each fill is a dispatch or more before the run, each jet one or more every
// substep it is on; a machine's liquid region takes as many jets)
export const MAX_FILLS = 256, MAX_JETS = 64;
const checkFills = (v, key, op, node) => {
  if (v.length > MAX_FILLS) fail('setting_range', `${op.name} (node '${node}'): ${v.length} fills; at most ${MAX_FILLS}.`, { node, op: op.name, hint: 'Join the fills into fewer boxes or spheres.' });
  return v.map((e, k) => checkFill(e, k, op, node));
};
const checkFill = (e, k, op, node) => {
  const bad = m => fail('setting_type', `${op.name} fill ${k} (node '${node}'): ${m}`, { node, op: op.name });
  if (!e || typeof e !== 'object') bad('each fill is an object.');
  for (const name of Object.keys(e)) if (!['min', 'max', 'centre', 'radius', 'velocity'].includes(name)) bad(`unknown key '${name}'.`);
  const box = e.min !== undefined || e.max !== undefined, ball = e.centre !== undefined || e.radius !== undefined;
  if (box === ball) bad('give a box (min, max) or a sphere (centre, radius).');
  if (box && !(vec(e.min, 3) && vec(e.max, 3) && e.min.every((m, c) => m < e.max[c]))) bad('min and max must be [x, y, z] with min < max.');
  if (ball && !(vec(e.centre, 3) && Number.isFinite(e.radius) && e.radius > 0)) bad('centre must be [x, y, z] and radius a number > 0.');
  if (e.velocity !== undefined && !vec(e.velocity, 3)) bad('velocity must be [x, y, z].');
  return { ...e, velocity: e.velocity ?? [0, 0, 0] };
};
const checkJets = (v, key, op, node) => {
  if (v.length > MAX_JETS) fail('setting_range', `${op.name} (node '${node}'): ${v.length} jets; at most ${MAX_JETS}.`, { node, op: op.name, hint: 'Fewer jets: one wider nozzle for several side by side.' });
  return v.map((e, k) => checkJet(e, k, op, node));
};
const checkJet = (e, k, op, node) => {
  const bad = m => fail('setting_type', `${op.name} jet ${k} (node '${node}'): ${m}`, { node, op: op.name });
  if (!e || typeof e !== 'object') bad('each jet is an object.');
  for (const name of Object.keys(e)) if (!['at', 'velocity', 'radius', 'start', 'stop'].includes(name)) bad(`unknown key '${name}'.`);
  if (!vec(e.at, 3) || !vec(e.velocity, 3) || !(Math.hypot(...e.velocity) > 0)) bad('at and velocity must be [x, y, z], the velocity not zero.');
  if (!(Number.isFinite(e.radius) && e.radius > 0)) bad('radius must be a number > 0 (m).');
  // (start and stop: seconds, a number; stop may also be Infinity, as it is when not given)
  if (e.start !== undefined && !Number.isFinite(e.start)) bad('start must be a number (s).');
  if (e.stop !== undefined && e.stop !== Infinity && !Number.isFinite(e.stop)) bad('stop must be a number (s), or Infinity.');
  return { at: e.at, velocity: e.velocity, radius: e.radius, start: e.start ?? 0, stop: e.stop ?? Infinity };
};

// the longest spinup (as long as a run may be) and the longest stretch of the sea's clock searched for its biggest sets (a day)
const SEA_MAX_SPINUP = 3600, SEA_MAX_SEARCH = 86400;
const SEA_KEYS = ['waves', 'ocean', 'depth', 'anchor', 'breaking', 'level', 'sides', 'band', 'rate', 'tolerance', 'time', 'search', 'settle', 'spinup', 'runup', 'gauges', 'overturn'];
// sea.ocean: what createOcean (src/solvers/ocean.js) takes, held as the ocean op holds its own (at most 512 wind-sea waves,
// and 64 of swell): every wave is evaluated at every sample of the search for the biggest sets and at every column of the
// sea's zone, every frame
const OCEAN_NUMBERS = ['wind', 'fetch', 'heading', 'choppiness', 'seed', 'gravity', 'depth', 'tile'];
function checkOcean(o, bad) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) bad('ocean: an object (wind, fetch, heading, choppiness, seed, swell, components...).');
  for (const k of Object.keys(o)) {
    if (OCEAN_NUMBERS.includes(k)) { if (!Number.isFinite(o[k])) bad(`ocean.${k}: a number.`); }
    else if (k === 'components') { if (!(Number.isInteger(o[k]) && o[k] >= 4 && o[k] <= 512)) bad('ocean.components: a whole number from 4 to 512.'); }
    else if (k === 'swellComponents') { if (!(Number.isInteger(o[k]) && o[k] >= 0 && o[k] <= 64)) bad('ocean.swellComponents: a whole number from 0 to 64.'); }
    else if (k === 'swell') {
      const w = o[k];
      if (!w || typeof w !== 'object' || Array.isArray(w) || Object.keys(w).some(q => !['height', 'period', 'heading'].includes(q)) || !Object.values(w).every(Number.isFinite)) bad('ocean.swell: { height, period, heading }, numbers.');
    } else bad(`ocean: unknown key '${k}' (${[...OCEAN_NUMBERS, 'components', 'swellComponents', 'swell'].join(', ')}).`);
  }
  if (o.tile !== undefined && !(o.tile > 0)) bad('ocean.tile: metres, more than 0.');
  if (o.gravity !== undefined && !(o.gravity > 0)) bad('ocean.gravity: more than 0.');
  if (o.depth !== undefined && !(o.depth > 0)) bad('ocean.depth: metres, more than 0.');
}
function checkSea(v, key, op, node) {
  const bad = m => fail('setting_type', `sea (node '${node}'): ${m}`, { node, op: op.name });
  if (!v || typeof v !== 'object') bad('an object.');
  if (!Object.keys(v).length) return {};
  for (const k of Object.keys(v)) if (!SEA_KEYS.includes(k)) bad(`unknown key '${k}' (${SEA_KEYS.join(', ')}).`);
  if (!!v.waves === !!v.ocean) bad('give waves (one wave) or ocean (a sea).');
  if (v.waves && !(v.waves.height >= 0 && v.waves.period > 0)) bad('waves needs height (m) and period (s).');
  if (v.depth !== undefined && !(v.depth > 0 && v.ocean)) bad('depth (> 0) goes with ocean: the sea brought to that depth.');
  if (v.sides !== undefined && !(Array.isArray(v.sides) && v.sides.length && v.sides.every(sd => ['x0', 'x1', 'z0', 'z1', 'y0'].includes(sd)) && new Set(v.sides).size === v.sides.length)) bad("sides: a list of 'x0', 'x1', 'z0', 'z1', 'y0', each at most once.");
  if (v.ocean !== undefined) checkOcean(v.ocean, bad);
  if (v.time !== undefined && v.time !== 'biggest' && !Number.isFinite(v.time)) bad("time: seconds, or 'biggest'.");
  if (v.anchor !== undefined && !vec(v.anchor, 2)) bad('anchor: [x, z].');
  // (spinup is run as frames before the first kept, as seconds are; search is sampled every quarter second, a number each)
  if (v.spinup !== undefined && !(v.spinup >= 0 && v.spinup <= SEA_MAX_SPINUP)) bad(`spinup: seconds from 0 to ${SEA_MAX_SPINUP}.`);
  if (v.search !== undefined && !(v.search >= 0 && v.search <= SEA_MAX_SEARCH)) bad(`search: seconds from 0 to ${SEA_MAX_SEARCH}.`);
  if (v.gauges !== undefined && !(Array.isArray(v.gauges) && v.gauges.length <= 256 && v.gauges.every(q => vec(q, 2)))) bad('gauges: a list of at most 256 [x, z].');
  if (v.overturn !== undefined && !['x', 'z'].includes(v.overturn)) bad("overturn: 'x' or 'z', the axis the waves travel along.");
  return { ...v };
}
// air (opt-in): the air the liquid closes over keeps a pressure of its own (src/solvers/liquid-surf.js trappedAir)
const AIR_KEYS = ['apply', 'axis', 'cd', 'minVolume', 'gamma', 'eps'];
function checkAir(v, key, op, node) {
  const bad = m => fail('setting_type', `air (node '${node}'): ${m}`, { node, op: op.name });
  if (!v || typeof v !== 'object' || Array.isArray(v)) bad('an object.');
  for (const k of Object.keys(v)) if (!AIR_KEYS.includes(k)) bad(`unknown key '${k}' (${AIR_KEYS.join(', ')}).`);
  if (v.apply !== undefined && typeof v.apply !== 'boolean') bad('apply: true (the liquid feels the pressure) or false (measured only).');
  if (v.axis !== undefined && !['x', 'z'].includes(v.axis)) bad("axis: 'x' or 'z' (the planes are across it: a tube's axis, along a wave's crest).");
  if (v.cd !== undefined && !(v.cd > 0 && v.cd <= 1)) bad("cd: the orifices' discharge coefficient, more than 0 and at most 1.");
  if (v.minVolume !== undefined && !(v.minVolume >= 0)) bad('minVolume: m^3, 0 or more.');
  if (v.gamma !== undefined && !(v.gamma >= 1 && v.gamma <= 2)) bad('gamma: from 1 (isothermal) to 2.');
  if (v.eps !== undefined && !(v.eps > 0)) bad('eps: Pa, more than 0.');
  return { ...v };
}

const liquid = {
  name: 'liquid', version: 1, category: 'simulate',
  summary: 'Water in 3D in a box on the GPU: particles on a staggered grid (FLIP or APIC), a pressure projection that converges (multigrid-preconditioned conjugate gradients), a sub-cell free surface, volume kept. Filled from boxes, spheres, closed meshes or points; jets; obstacles from closed meshes, height fields or a signed-distance volume; floating bodies pushed by the liquid\'s own pressure. Outputs the particles and a volume field.',
  inputs: { min: 0, max: 3, doc: 'Optional liquid to start with (closed meshes are filled; loose points are particles as they are, with v), then optional obstacles (closed meshes, a height field below its height layer, a volume field with an sdf layer), then optional floating bodies (each connected part a body; density per piece or the setting; one the collider builder refuses collides as Rapier\'s own hull of it, listed in detail.liquid.colliderFallback: { count, bodies, why }). An input you skip: an empty g.points(name, { positions: [] }).' },
  settings: {
    min: { type: 'vec3', required: true, doc: 'Lower corner of the box (m).' },
    max: { type: 'vec3', required: true, doc: 'Upper corner of the box (m).' },
    dx: { type: 'number', default: 0.05, min: 1e-4, doc: 'Cell size (m). Eight particles per cell at rest.' },
    seconds: { type: 'number', max: 3600, default: 2, min: 0 },
    fps: { type: 'int', default: 30, min: 1, max: 10000 },
    substeps: { type: 'int', default: 2, min: 1, max: 200, doc: 'The fewest substeps per frame; more are taken when the liquid is fast, so that no particle moves more than `cfl` cells in one.' },
    maxSubsteps: { type: 'int', default: 40, min: 1, max: 1000, doc: 'The most substeps per frame.' },
    cfl: { type: 'number', default: 1, min: 0.1, max: 5, doc: 'Cells a particle may move per substep.' },
    fills: { type: 'array', default: [], check: checkFills, doc: 'Liquid at the start: [{ min, max } or { centre, radius }, velocity]. Particles on the rest lattice, jittered. At most 256.' },
    jets: { type: 'array', default: [], check: checkJets, doc: 'Jets: [{ at: [x, y, z] (the nozzle\'s centre), velocity: [x, y, z], radius (m), start, stop (s) }]. Each adds the volume that flows through its disc, for the whole of every frame whose time is in [start, stop). At most 64.' },
    transfer: { type: 'enum', values: ['apic', 'flip'], default: 'apic', doc: "apic: smooth, keeps rotation, a little damping; flip: livelier splashes (mixed with `flip` of PIC)." },
    flip: { type: 'number', default: 0.97, min: 0, max: 1, doc: 'With transfer flip: the share of FLIP (the rest PIC).' },
    pressure: { type: 'enum', values: ['mgpcg', 'multigrid'], default: 'mgpcg', doc: 'mgpcg: conjugate gradients with a multigrid V-cycle, to the tolerance; multigrid: `cycles` of those steps from the last substep\'s pressure (faster, looser; for pages).' },
    iterations: { type: 'int', default: 16, min: 1, max: 500, doc: 'mgpcg: most iterations per substep.' },
    tolerance: { type: 'number', default: 1e-4, min: 1e-10, max: 1, doc: 'mgpcg: stop when the preconditioned residual has fallen by this much.' },
    cycles: { type: 'int', default: 3, min: 1, max: 100, doc: 'multigrid: conjugate-gradient steps (each with a V-cycle) per substep.' },
    gravity: { type: 'vec3', default: [0, -9.81, 0] },
    density: { type: 'number', default: 1000, min: 1, doc: 'kg/m^3: for pressures and the forces on bodies.' },
    viscosity: { type: 'number', default: 0, min: 0, doc: 'Kinematic viscosity (m^2/s); 0: inviscid (water at these scales). Mud or honey: 0.01 to 1.' },
    correction: { type: 'number', default: 0.5, min: 0, max: 2, doc: 'How hard crowded particles are spread again each substep (keeps the volume).' },
    sides: { type: 'object', default: {}, doc: "The box's sides: { x0, x1, y0, y1, z0, z1 }: 'wall', 'open' (liquid leaves and is gone) or 'flow' (the sea's sides: set by `sea`). Default: walls, open top.",
      check: (v, key, op, node) => { for (const [k, w] of Object.entries(v)) if (!SIDE_NAMES.includes(k) || !['wall', 'open', 'flow'].includes(w)) fail('setting_type', `sides: '${k}': '${w}' (node '${node}'): sides are x0, x1, y0, y1, z0, z1, each 'wall', 'open' or 'flow'.`, { node, op: op.name }); return { ...v }; } },
    sea: { type: 'object', default: {}, check: checkSea, doc: "The box set into the sea (src/solvers/liquid-ocean.js): its sea sides open to the waves, which come in and go out through them. { waves: { height, period, heading, depth } (one wave, linear theory) or ocean: { wind, fetch, heading, depth, swell: { height, period, heading }, seed, choppiness } (createOcean); depth (m: the water's depth at the box, its sets brought from the open sea with linear shoaling: openSea), anchor: [x, z], breaking (largest Hs / depth), level (the sea's mean level, 0), sides (at sea: of x0, x1, z0, z1, y0; default the four walls), band (m), rate (1/s), tolerance, time (the sea's clock at the start (s), or 'biggest': the start of the highest-running stretch of the sea at the box within `search` s), search (s, 600, at most a day: 86400), settle (s before measuring, two periods), spinup (s run before the first frame kept, at most 3600; with a cache 3: the box starts flat at the sea's mean level, whatever the waves are doing, and takes a few seconds to settle into them; the sea's clock at the cache's first frame is still `time`), runup (true: the highest ground the water reaches), overturn ('x' or 'z', the axis the waves travel along: the largest air pocket an overturning lip encloses, in the planes along that axis, measured with the rest; a plunging breaker makes one, a spilling one does not) }. Without fills the box starts filled to the sea's level. Reported in detail.liquid.sea: the mean level against the sea's (first and last period), each sea side's surface against the sea's just inside it, the volumes in and out, the run-up." },
    air: { type: 'object', check: checkAir, doc: "Opt-in (left out: as before, and the cache key with it): the air the liquid closes over keeps a pressure of its own and pushes back (src/solvers/liquid-surf.js trappedAir). Air with liquid or a solid over it, cut plane by plane across `axis` and joined across the planes into connected regions; each region's air compressed adiabatically (gamma 1.4) and let out to the open air through its openings as through an orifice (discharge coefficient cd, 0.6: chosen), its pressure the free surface's in the pressure solve. Updated after every substep (each substep then a step of its own). { apply (true; false: measured, not pressed on the liquid), axis ('x' or 'z', 'x'), cd (0.6), minVolume (m^3, 2: a smaller region is carried but not pressed on the liquid), gamma (1.4), eps (Pa, 1: the orifice law eased below it) }. Reported in detail.liquid.air: the updates, the most regions pressed at once, the pressures' range (Pa over the ambient), the fastest jet out of an opening and the fastest air along the axis (m/s), the air's mass at the first and last update (m^3 at the ambient pressure) and what escaped, was lost (squeezed with nowhere to go: entrained) and was made (new air, at the ambient or its region's density), and over the run's second half the four largest regions' mean volume and pressure (by size, each update)." },
    particles: { type: 'int', default: 0, min: 0, max: 16e6, doc: 'Capacity: the most particles at once, at most 16 million (0: from the fills and jets, within the same).' },
    bodyDensity: { type: 'number', default: 500, min: 1, doc: 'kg/m^3 of floating bodies without a density attribute.' },
    bodyDrag: { type: 'number', default: 0.5, min: 0, doc: 'Skin drag of the liquid on bodies (a drag coefficient per touching cell face).' },
    addedMass: { type: 'number', default: 0.5, min: 0, max: 5, doc: "Share of the water a body displaces that it carries as extra (weightless) inertia: keeps light bodies steady while the water's push arrives a frame late (src/solvers/liquid-rigid.js). Where they rest is unchanged." },
    whitewater: { type: 'bool', default: false, doc: "Spray, foam and bubbles made where the liquid churns and breaks (src/solvers/liquid-whitewater.js). They join the output's points with a `whitewater` attribute (1 spray, 2 foam, 3 bubbles; 0 the liquid's own), age and life." },
    whitewaterOptions: { type: 'object', default: {}, doc: 'For whitewater: { count (pool, at most 16 million), tries (liquid particles tried a step, at most 16 million), trappedAir, crest (rates), life: [min, max] (s), speed: [from, to] (m/s), buoyancy (m/s^2) }.',
      check: SH.shaped(SH.obj({ count: SH.int(1, 1 << 24), tries: SH.int(1, 1 << 24), trappedAir: SH.num(0, 1e6), crest: SH.num(0, 1e6), life: SH.vec(2, 0, 1e4), speed: SH.vec(2, 0, 1e4), buoyancy: SH.num(-1e4, 1e4) })) },
    cache: { type: 'object', default: {}, doc: "Write the run as a streamed cache for pages (daedala/cache): { dir (relative to the scene file), fps (default the op's), whitewater (also write its whitewater, to dir/whitewater), surface (m: keep only the water within this depth of the top of its column, the skin a surface drawing needs and what is thrown up; a deep body's cache is then a fraction of the size) }. Written when the node cooks: clear its cache entry to write it again. above (m, at sea, with surface: only the water standing more than this over the sea's surface, and what is thrown up: what a surface drawn over the sea shows; the rest of a region at sea is left out)",
      check: (v, key, op, node) => { for (const k of Object.keys(v)) if (!['dir', 'fps', 'whitewater', 'surface', 'above'].includes(k)) fail('setting_type', `cache has no '${k}' (node '${node}').`, { node, op: op.name }); if (Object.keys(v).length && typeof v.dir !== 'string') fail('setting_type', `cache needs a dir (node '${node}').`, { node, op: op.name }); return { ...v }; } },
    probes: { type: 'array', default: [], doc: 'Points [x, y, z] (world m) where the end state is reported (detail.liquid.probe0, probe1, ...: density, pressure, vx, vy, vz).',
      check: (v, key, op, node) => v.map(p => { if (!vec(p, 3)) fail('setting_type', `probes must be [x, y, z] points (node '${node}').`, { node, op: op.name }); return p.slice(); }) },
    track: { type: 'bool', default: false, doc: 'Record per frame (detail.liquid.series): time, particles, volume (occupancy), densest cell, fastest particle, the liquid\'s extent.' },
  },
  reads: ['fill: closed polygons, or points P, v?', 'obstacles: closed polygons, height field (height), volume (sdf)', 'bodies: P (connected parts), density?'],
  writes: ['points: P, v', "field 'liquid': density, pressure, vx, vy, vz, type", 'detail.liquid'],
  example: "g.liquid('dam', [], { min: [0, 0, 0], max: [2, 1, 0.5], dx: 0.04, seconds: 3, fills: [{ min: [0, 0, 0], max: [0.5, 0.8, 0.5] }] })",
  pitfalls: [
    'Memory and time grow with (size / dx)^3 for the grid and with the liquid\'s volume / dx^3 for the particles (eight per cell).',
    'A thin sheet or jet narrower than about two cells breaks into drops (it is under-resolved): make dx smaller or the jet wider.',
    'Bodies are rounded boxes in the liquid (each piece\'s bounding box in its own frame); their collisions with each other and the obstacles are Rapier\'s.',
  ],
  cook: async (ctx, [fillIn, obstacles, bodyIn], s) => {
    const dims = s.max.map((v, c) => Math.round((v - s.min[c]) / s.dx));
    if (dims.some(d => d < 2)) ctx.fail('setting_range', 'The box must be at least two cells along each axis.');
    const [NX, NY, NZ] = dims, NC = NX * NY * NZ, dx = s.dx;
    if (NC > 16e6) ctx.fail('too_big', `The grid would have ${(NC / 1e6).toFixed(1)} million cells.`, { hint: 'Increase dx or shrink the box.' });
    // Everything the settings say is counted before anything is made: the grid it makes (six layers), what the grid and
    // whitewater's pool hold (and a capacity given with them), the work, the obstacles' arrays; then the fill, never past what
    // the run may hold; then the particles at capacity and all the solver holds, before the GPU is asked for
    const lim = ctx.limits ?? GEO_LIMITS, mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'liquid');
    plannedFits(lim, { values: 6 * NC }, `liquid (a grid of ${NX} x ${NY} x ${NZ} cells, six layers)`);
    const PPC = 8, Vp = dx ** 3 / PPC, spacing = dx / 2;
    const WW = s.whitewater ? s.whitewaterOptions.count ?? 65536 : 0, tries = s.whitewater ? s.whitewaterOptions.tries ?? 8192 : 0;
    // what the grid and whitewater's pool hold (one copy of each buffer: liquidValues), and with them a capacity given, within
    // the node's values; an automatic capacity, and a mesh's fill, are held to the particles they leave room for
    const { liquidValues, fillLattice } = await import('../solvers/liquid.js');
    const airOn = !!s.air && s.air.apply !== false;
    const runValues = particles => liquidValues({ particles, nx: NX, ny: NY, nz: NZ, whitewater: WW, airPressure: airOn });
    const gridValues = runValues(0);
    if (s.particles || gridValues > lim.values) plannedFits(lim, { values: runValues(s.particles || 0) }, "the liquid's particles and grid");
    const room = Math.floor((lim.values - gridValues) / (runValues(1) - gridValues));   // (the particles that leaves room for)
    // the frames: those kept, and at sea the spin-up run before them (the sea's clock then reads `time` at the first kept);
    // what is read back: the particles in track's every frame, a cache's every one it writes, at sea the first frame kept
    // (and at each measure, with runup), and at the end; the grid in track's every frame, the sea's measures (twenty a
    // second), and at the end
    const steps = Math.round(s.seconds * s.fps), seaOn = !!Object.keys(s.sea).length;
    const spin = seaOn ? (s.sea.spinup ?? (s.cache.dir ? 3 : 0)) : 0, spinSteps = Math.round(spin * s.fps);
    const cfps = s.cache.fps ?? s.fps;
    if (s.cache.dir && !(cfps > 0 && Number.isInteger(s.fps / cfps))) ctx.fail('setting_range', `cache.fps (${cfps}) must divide fps (${s.fps}).`);
    const seaReads = seaOn ? Math.ceil((steps + spinSteps) / Math.max(1, Math.round(s.fps / 20))) : 0, trackReads = s.track ? steps : 0;
    const readParticles = trackReads + (s.cache.dir ? Math.floor(steps / (s.fps / cfps)) + 1 : 0) + (seaOn ? 1 + (s.sea.runup ? seaReads : 0) : 0) + 1;
    // (air: the cells read back after every substep, at the fewest; those past them counted as they are taken)
    const airReads = s.air ? (steps + spinSteps) * s.substeps : 0, airRead = 2 * LIQUID_READ * NC;
    const readGrid = trackReads + seaReads + 1 + airReads;
    // (the fewest substeps every frame takes, before anything is made: those it takes past them are counted as it goes; at
    // sea, the search for the biggest sets: its samples, every wave of the sea at each)
    const iters = s.pressure === 'mgpcg' ? s.iterations : s.cycles;
    const waves = seaOn && s.sea.ocean ? (s.sea.ocean.components ?? 48) + (s.sea.ocean.swellComponents ?? 8) : 1;
    const waveSamples = seaOn && s.sea.time === 'biggest' ? Math.ceil(((s.sea.search ?? 600) + s.seconds) / 0.25) * waves : 0;
    // (and, with the run at its capacity, the fills' lattices and dispatches, and what the jets emit over the frames each is
    // on at the fewest substeps: those past them are counted as they are taken)
    const fillSpecs = s.fills.map(f => (f.centre ? { sphere: { centre: f.centre, radius: f.radius }, velocity: f.velocity } : { min: f.min, max: f.max, velocity: f.velocity }));
    const fillsLaid = fillSpecs.reduce((t, f) => { const l = fillLattice(f, spacing, FILL_BATCH); return { points: t.points + l.total, dispatches: t.dispatches + l.dispatches }; }, { points: 0, dispatches: 0 });
    const work = (particles, rays = 0, more = {}) => liquidWork({ cells: NC, particles, frames: steps + spinSteps, substeps: s.substeps, iterations: iters, whitewater: WW + tries, readParticles, readGrid, rays, waveSamples, ...more });
    const ask = 'Fewer seconds or frames per second, fewer substeps (maxSubsteps) or pressure iterations, or fewer cells (a larger dx or a smaller box)';
    const workBase = work(0);
    plannedWork(ctx.limits, 'liquid', workBase.units, { where: 'liquid', product: workBase.product, ask });
    // obstacles: a signed-distance volume if there is one, else solid cells and a rough distance from them (two passes and
    // the result), each counted before it is made
    const sdfField = obstacles ? [...obstacles.fields.values()].find(f => f.kind === 'volume' && f.layers.has('sdf')) : null;
    const { createSdf } = await import('../solvers/sdf.js');
    let sdf = sdfField ? createSdf({ data: sdfField.layer('sdf'), dims: sdfField.dims, origin: sdfField.origin, dx: sdfField.dx }) : null;
    // (the obstacles' cells through the node's account, and every ray they cast counted before it is cast)
    const rays0 = workCounter(ctx.limits, 'obstacleRays', { where: 'liquid', product: "rays cast finding the obstacles' cells (and their triangles placed in a tree)", ask: 'Fewer cells (a larger dx or a smaller box), or simpler obstacles' });
    const solid = solidCells(obstacles, { dims, min: s.min, dx, sdf, work: rays0, mem });
    if (!sdf && solid.some(v => v > 0.5)) { mem.reserve(3 * NC, "the obstacles' distances (two passes and the result)"); sdf = createSdf({ data: sdfFromSolid(solid, dims, dx), dims, origin: s.min, dx }); }
    // starting liquid from the first input: loose points as particles; closed meshes filled on the rest lattice
    let startP = null, startV = null, rays = 0, gpu = null, capGpu = null;
    const { liquidCapacity } = await import('../solvers/liquid.js');
    if (fillIn?.pointCount) {
      if (fillIn.primCount) {
        // (what the GPU holds, before the fill: it stops there)
        gpu = await ctx.gpu(); capGpu = liquidCapacity(gpu.device);
        // (the mesh's ray tree: what it holds, and its triangles placed in it (each counted as a ray), before it is built)
        const fillWork = workCounter(ctx.limits, 'liquid', { where: 'liquid', product: 'cell passes (the run, and the rays filling the first input)', ask: `${ask}, or a smaller mesh to fill` });
        fillWork.add(workBase.units);
        const nt = meshTriangles(fillIn);
        fillWork.add(nt * LIQUID_RAY);
        mem.reserve(meshTreeWords(nt), `the first input's ray tree (${nt} triangles)`);
        const q = meshQuery(fillIn), bb = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]], P = fillIn.P;
        for (let i = 0; i < fillIn.pointCount; i++) for (let c = 0; c < 3; c++) { bb[0][c] = Math.min(bb[0][c], P[i * 3 + c]); bb[1][c] = Math.max(bb[1][c], P[i * 3 + c]); }
        // (inside: an odd number of the mesh's surfaces above, each ray reaching past its top from anywhere in its bounds;
        // every ray counted with the run's work)
        const up = 2 * (bb[1][1] - bb[0][1]) + 1;
        const inside = (x, y, z) => { let n = 0, oy = y; for (let t = 0; t < 64; t++) { rays++; fillWork.add(LIQUID_RAY); const h = q.intersect(x, oy, z, 0, up, 0); if (!h) break; n++; oy = h.y + 1e-5; } return n % 2 === 1; };
        // (the lattice laid from the mesh's corner, as it always was, each site jittered by up to a quarter of the spacing;
        // only its sites that may fall in the box are visited (a lattice clamped to the box), each with the jitter it always
        // had: the generator's draws for the sites before a row, skipped, rowSeed)
        const n = bb[0].map((v, c) => Math.max(1, Math.round((bb[1][c] - v) / spacing)));
        const i0 = bb[0].map((v, c) => Math.max(0, Math.floor((s.min[c] - v) / spacing - 1))), i1 = bb[0].map((v, c) => Math.min(n[c] - 1, Math.ceil((s.max[c] - v) / spacing)));
        const sites = i0.reduce((t, v, c) => t * Math.max(0, i1[c] - v + 1), 1);
        // (no more sites than the largest grid's lattice holds)
        if (!(sites <= 16e6 * PPC)) ctx.fail('too_big', `Filling the first input would test ${sites} lattice sites, more than ${16e6 * PPC}.`, { hint: 'Increase dx, or give a smaller mesh to fill.' });
        // (the particles found, in a typed array that doubles as it fills, each one counted with what the node holds; never
        // more than a run may have, than the node's points (each becomes a particle of the result), than its values leave
        // beside the grid, than this GPU holds, or than a capacity given)
        const most = Math.min(s.particles || MAX_PARTICLES, MAX_PARTICLES, lim.points, room, capGpu.particles);
        const past = s.particles && most === s.particles ? 'the capacity given' : most === capGpu.particles ? `the ${most} this GPU holds (${capGpu.bytes} bytes in one buffer, 48 a particle)` : most === room ? `the ${most} the node's values leave beside its grid (GEO_LIMITS.values)` : most < MAX_PARTICLES ? `the ${most} points a node may have (GEO_LIMITS.points)` : `the ${MAX_PARTICLES} a run may have`;
        let pts = mem.alloc(Float32Array, 3 * Math.min(sites, most, 1 << 16), 'the particles filling the first input'), m = 0, tested = 0;
        let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
        const draws = rowSeed(n);
        for (let k = i0[2]; k <= i1[2]; k++) for (let j = i0[1]; j <= i1[1]; j++) {
          seed = draws(i0[0], j, k);
          for (let i = i0[0]; i <= i1[0]; i++) {
            const x = bb[0][0] + (i + 0.5 + rnd() * 0.5) * spacing, y = bb[0][1] + (j + 0.5 + rnd() * 0.5) * spacing, z = bb[0][2] + (k + 0.5 + rnd() * 0.5) * spacing;
            tested++;
            if (x < s.min[0] || x > s.max[0] || y < s.min[1] || y > s.max[1] || z < s.min[2] || z > s.max[2]) continue;
            if (!inside(x, y, z) || (sdf && sdf.distanceAt(x, y, z) < 0)) continue;
            if (m === most) {
              if (s.particles && most === s.particles) ctx.fail('too_big', `Filling the first input makes more than ${most} particles, the capacity given.`, { hint: 'Increase dx, or give a smaller mesh to fill.' });
              if (most === capGpu.particles) ctx.fail('too_big', `Filling the first input makes more than ${most} particles, more than this GPU holds (${capGpu.bytes} bytes in one buffer, 48 a particle; ${tested} of its ${sites} lattice sites tested).`, { hint: 'Increase dx, or give a smaller mesh to fill.' });
              overLimit(`liquid would fill the first input with more than ${most} particles, more than ${past} (${tested} of its ${sites} lattice sites tested)`, 'Increase dx, or give a smaller mesh to fill.');
            }
            if (3 * m === pts.length) { const more = mem.alloc(Float32Array, Math.min(2 * pts.length, 3 * Math.min(sites, most)), 'the particles filling the first input'); more.set(pts); pts = more; }
            pts[3 * m] = x; pts[3 * m + 1] = y; pts[3 * m + 2] = z; m++;
          }
        }
        startP = pts.subarray(0, 3 * m);
      } else {
        // (loose points: each a particle, counted with what the node holds)
        startP = mem.alloc(Float32Array, 3 * fillIn.pointCount, 'the particles of the first input'); startP.set(fillIn.P);
        if (fillIn.points.has('v')) { startV = mem.alloc(Float32Array, 3 * fillIn.pointCount, "the first input's velocities"); startV.set(fillIn.points.data('v', { type: 'f32', size: 3 })); }
      }
    }
    // capacity: what the fills and jets will need, with room to spare (a jet what it emits over the frames it is on, a whole
    // frame each: liquidJets)
    let need = (startP?.length ?? 0) / 3;
    for (const f of s.fills) need += f.centre ? (4 / 3) * Math.PI * f.radius ** 3 / Vp : f.max.reduce((t, v, c) => t * (v - f.min[c]), 1) / Vp;
    const jetPlan = liquidJets(s.jets, { fps: s.fps, first: -spinSteps, last: steps - 1, Vp });
    for (const j of jetPlan.list) need += j.need;
    // (at sea: the box full to the sea's level and the highest crests, with room for the water coming and going; its cells
    // clear of the obstacles: a box round a stack is mostly rock. A guess on the generous side: a capacity given is not
    // held to it, and the automatic one stays within what one storage buffer may hold, 128 MB of the particles' affine
    // vectors)
    const hard = need;
    // (what the box must hold: the fills and jets and, at sea, the water it is filled with to the sea's level; need adds room
    // to spare for the water coming and going)
    let fillNeed = hard;
    if (seaOn) {
      const lv = s.sea.level ?? 0, crest = s.sea.waves ? s.sea.waves.height : 1.5 * (s.sea.ocean?.swell?.height ?? 0) + 0.5, [nx, ny, nz] = dims, top = Math.min(s.max[1], lv + crest);
      let open = 0; for (let k = 0; k < nz; k++) for (let j = 0; j < ny && s.min[1] + (j + 0.5) * s.dx < top; j++) for (let i = 0; i < nx; i++) if (!(solid[i + nx * (j + ny * k)] > 0.5)) open++;
      need += open * PPC * 1.3;
      fillNeed = hard + open * PPC;
    }
    let NP = s.particles || Math.min(16e6, Math.max(4096, Math.ceil(need * 1.25 + 1024)));
    // (a need that is not a number fits nothing: refused, never let past as NaN > NP would be)
    if (!(Number.isFinite(need) && Number.isFinite(hard) && Number.isFinite(fillNeed))) ctx.fail('setting_range', `The fills and jets need ${need} particles, not a count.`, { hint: 'Check the fills\' and jets\' sizes, speeds and times.' });
    if ((s.particles ? hard : fillNeed) > NP) ctx.fail('setting_range', `The fills and jets need about ${Math.round(s.particles ? hard : fillNeed)} particles; the capacity is ${NP}.`, { hint: s.particles ? 'Raise particles, or 0 for automatic.' : 'Increase dx, or fill less.' });
    // (an automatic capacity is kept within what the node's values leave beside its grid and whitewater's pool; one given was
    // held to them above, before anything was made)
    if (!s.particles) NP = Math.min(NP, room);
    if (!s.particles && fillNeed > NP) plannedFits(lim, { values: runValues(Math.ceil(fillNeed)) }, "the liquid's particles and grid");
    // (and what the jets emit together in one frame, at most, within the particles the run holds, as a machine's liquid region
    // holds its jets each frame: the capacity above holds what they emit over the whole run, so this one cannot be past it
    // unless that is wrong; a capacity this GPU cannot hold is refused below, never cut under what the fills and jets need)
    if (!(jetPlan.peak <= NP)) ctx.fail('setting_range', `The jets would emit ${jetPlan.peak.toPrecision(3)} particles in one frame, more than the ${NP} the run may hold.`, { hint: 'A smaller jet radius or speed, a coarser dx, a higher fps, or more particles.' });
    // what it makes, at most: every particle and whitewater's whole pool live at the end (P and v, and whitewater's three),
    // and the grid's six layers, held to the node's limits before the GPU is asked for
    plannedFits(lim, { points: NP + WW, values: (6 + (WW ? 3 : 0)) * (NP + WW) + 6 * NC }, `liquid (${NP} particles${WW ? ` and ${WW} of whitewater` : ''} at most, and a grid of ${NX} x ${NY} x ${NZ} cells)`);

    // bodies: each connected part of the third input, a rounded box in the liquid and a convex body in Rapier
    let world = null, bodyList = [], fellBack = null;
    if (bodyIn?.pointCount) {
      const { getRapier } = await import('../host/physics.js');
      const { createRigidWorld } = await import('../solvers/rigid.js');
      const R = await getRapier();
      // (the third input's parts (two numbers a point, and the root of each) and each body's points about its centre, three)
      mem.reserve(5 * bodyIn.pointCount, "the bodies' parts and points about their centres");
      const parts = connectedParts(bodyIn), groups = new Map();
      for (let i = 0; i < bodyIn.pointCount; i++) { const k = parts[i]; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); }
      const dens = bodyIn.points.has('density') ? bodyIn.points.data('density', { type: 'f32', size: 1 }) : null;
      const P = bodyIn.P;
      bodyList = [...groups.values()].map(idx => {
        const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        for (const i of idx) for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], P[i * 3 + c]); hi[c] = Math.max(hi[c], P[i * 3 + c]); }
        const c = lo.map((v, q) => (v + hi[q]) / 2), local = new Float32Array(idx.length * 3);
        idx.forEach((i, j) => { for (let q = 0; q < 3; q++) local[j * 3 + q] = P[i * 3 + q] - c[q]; });
        return { idx, c, local, half: hi.map((v, q) => (v - lo[q]) / 2), density: dens ? dens[idx[0]] : s.bodyDensity };
      });
      if (bodyList.length > 64) ctx.fail('setting_range', `${bodyList.length} bodies; at most 64.`);
      const size = Math.min(...bodyList.map(b => 2 * Math.max(...b.half)));
      world = createRigidWorld(R, { gravity: -s.gravity[1], size, dt: 1 / (s.fps * s.substeps), friction: 0.5, restitution: 0.05 });
      {
        // the box's floor and walls as static colliders, so bodies stay in it; and the obstacles' polygons
        const [x0, y0, z0] = s.min, [x1, y1, z1] = s.max, t = 0.5;
        for (const [a, b] of [[[x0 - t, y0 - t, z0 - t], [x1 + t, y0, z1 + t]], [[x0 - t, y0, z0 - t], [x0, y1, z1 + t]], [[x1, y0, z0 - t], [x1 + t, y1, z1 + t]], [[x0, y0, z0 - t], [x1, y1, z0]], [[x0, y0, z1], [x1, y1, z1 + t]]]) {
          const V = new Float32Array([a[0], a[1], a[2], b[0], a[1], a[2], b[0], b[1], a[2], a[0], b[1], a[2], a[0], a[1], b[2], b[0], a[1], b[2], b[0], b[1], b[2], a[0], b[1], b[2]]);
          world.addStatic(V, new Uint32Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5]));
        }
      }
      if (obstacles?.primCount) {
        const { triangulate } = await import('../geo/geometry.js'), { tri } = triangulate(obstacles);
        // (Rapier's copy of the obstacles: their triangles' corners and points)
        mem.reserve(tri.length + 3 * obstacles.pointCount, "the obstacles' triangles and points for the bodies' world");
        const I = new Uint32Array(tri.length);
        for (let k = 0; k < tri.length; k++) I[k] = obstacles.vertPoint[tri[k]];
        world.addStatic(Float32Array.from(obstacles.P), I);
      }
      // (a body the collider builder refuses collides as Rapier's own hull of it, as before the builder, at every edition, and
      // is listed (detail.liquid.colliderFallback); one with no hull, flat or a single point, fails the cook)
      try { world.addPieces(bodyList.map(b => ({ local: b.local, c: b.c, density: b.density }))); } catch (e) {
        if ((e?.code !== 'bad_geometry' && e?.code !== 'over_limit') || e.piece === undefined) throw e;
        const n = bodyList[e.piece].idx.length;
        ctx.fail(e.code, /no convex hull/.test(e.message) ? `Body ${e.piece} of the third input, ${n} points, has no convex hull: it is flat or a single point.` : `Body ${e.piece} of the third input (${n} points): ${String(e.message).replace(/^Piece \d+: /, '')}`, { hint: 'A floating body needs some thickness: give it a closed, solid shape.' });
      }
    }

    // and what it and its solver hold while it cooks (liquidMemory), and the work at its capacity (with the rays a mesh's fill
    // cast), counted before the GPU is asked for
    for (const [v, what] of liquidMemory(dims, NP, WW, { bodies: bodyList.length > 0, track: s.track ? steps : 0, cache: s.cache.dir ? s.cache : null, sdf: sdf ? sdf.data.length : 0, air: airOn })) mem.reserve(v, what);
    // (and what the run makes again each time it measures, once: track's densities a cell, the run-up's columns)
    if (s.track) mem.reserve(NC, "a measure's densities");
    if (seaOn && s.sea.runup) mem.reserve(Math.ceil(2.25 * NX * NZ), "the run-up's columns");
    // (overturn: a plane's four masks and its stacks of cells at each measure, the larger plane's cells four times)
    if (seaOn && s.sea.overturn) mem.reserve(4 * Math.max(NX, NZ) * NY, "the overturn measure's planes");
    // (air: the cells read back, two labels and a pressure a cell, and the covered cells' list and air)
    if (s.air) mem.reserve(9 * NC, "the trapped air's cells");
    const workAll = work(NP, rays, { fills: fillsLaid, jets: jetRunWork(jetPlan.list, { fps: s.fps, k: s.substeps, Vp, np: NP }) });
    plannedWork(ctx.limits, 'liquid', workAll.units, { where: 'liquid', product: workAll.product, ask });
    // (and as it runs: what that counted, then each substep a frame takes past the fewest, with what the jets on emit in it,
    // before it is run)
    const runWork = workCounter(ctx.limits, 'liquid', { where: 'liquid', product: `cell passes (the run, its substeps counted as they are taken: ${s.substeps} to ${Math.max(s.substeps, s.maxSubsteps)} a frame over ${steps + spinSteps} frames, ${NX} x ${NY} x ${NZ} cells, ${NP} particles)`, ask });
    runWork.add(workAll.units);
    const perSubstep = liquidSubstep({ cells: NC, particles: NP, iterations: iters });
    gpu ??= await ctx.gpu();
    const { createLiquid } = await import('../solvers/liquid.js');
    // (within what the GPU may hold, before anything is allocated: a capacity given or needed past it is refused; the
    // automatic one, its room to spare past it, is held to it; whitewater's pool, its positions and velocities a buffer each)
    capGpu ??= liquidCapacity(gpu.device);
    const NF = (NX + 1) * NY * NZ + NX * (NY + 1) * NZ + NX * NY * (NZ + 1);
    if (NF > capGpu.faces) ctx.fail('too_big', `The grid's ${NX} x ${NY} x ${NZ} cells have ${NF} faces; this GPU holds at most ${capGpu.faces} in one buffer (${capGpu.bytes} bytes).`, { hint: 'Increase dx or shrink the box.' });
    if (WW > capGpu.whitewater) ctx.fail('too_big', `A whitewater pool of ${WW} (whitewaterOptions.count) is more than this GPU holds: at most ${capGpu.whitewater} (${capGpu.bytes} bytes in one buffer, 16 a particle of the pool).`, { hint: `Lower whitewaterOptions.count to ${capGpu.whitewater} or less.` });
    if (NP > capGpu.particles) {
      if (s.particles || fillNeed > capGpu.particles) ctx.fail('too_big', `${s.particles ? `A capacity of ${s.particles} particles` : `The fills and jets need about ${Math.round(hard)} particles, which`} is more than this GPU holds: at most ${capGpu.particles} (${capGpu.bytes} bytes in one buffer, 48 a particle).`, { hint: s.particles ? `Lower particles to ${capGpu.particles} or less, or 0 for automatic.` : 'Increase dx, or fill less.' });
      NP = capGpu.particles;
    }
    const seaSides = seaOn ? (s.sea.sides ?? ['x0', 'x1', 'z0', 'z1']) : [];
    const sides = Object.fromEntries(SIDE_NAMES.map(k => [k, seaSides.includes(k) ? 'flow' : s.sides[k] ?? (k === 'y1' ? 'open' : 'wall')]));
    const sim = createLiquid(gpu.renderer, { nx: NX, ny: NY, nz: NZ, dx, origin: s.min, particles: NP, maxValues: lim.values, perCell: PPC, gravity: s.gravity, density: s.density, transfer: s.transfer, flip: s.flip, pressure: s.pressure, iterations: s.iterations, tolerance: s.tolerance, cycles: s.cycles, viscosity: s.viscosity, correction: s.correction, solid, sdf, sides, maxBodies: bodyList.length, bodyDrag: s.bodyDrag, cfl: s.cfl, minSubsteps: s.substeps, maxSubsteps: Math.max(s.substeps, s.maxSubsteps), ...(airOn ? { airPressure: true } : {}) });
    // the sea: a wave source, the coupling, and what is measured against it
    let seaSrc = null, seaCp = null, seaM = null, groundOf = null, seaFlux = null;
    if (seaOn) {
      const { coupleOcean, regularWaves, openSea, biggestSets, fluxBetween } = await import('../solvers/liquid-ocean.js');
      seaFlux = fluxBetween;
      const sv = s.sea, centre = [(s.min[0] + s.max[0]) / 2, (s.min[2] + s.max[2]) / 2];
      if (sv.waves) seaSrc = regularWaves({ height: sv.waves.height, period: sv.waves.period, heading: sv.waves.heading ?? 0, depth: sv.waves.depth ?? Infinity });
      else {
        const { createOcean } = await import('../solvers/ocean.js');
        const ocean = createOcean(sv.ocean);
        seaSrc = sv.depth ? openSea(ocean, { depth: sv.depth, anchor: sv.anchor ?? centre, breaking: sv.breaking ?? 0.6 }) : ocean;
      }
      const period = sv.waves ? sv.waves.period : seaSrc.stats?.Tp ?? 2 * Math.PI / seaSrc.components.reduce((m, c) => (c.a > m.a ? c : m)).w;
      const t0 = sv.time === 'biggest' ? biggestSets(seaSrc, ...(sv.anchor ?? centre), { span: sv.search ?? 600, window: s.seconds }) : (sv.time ?? 0);
      // (the zone: a fifth of the box across from its sea sides, at least four cells)
      const ext = { x0: s.max[0] - s.min[0], x1: s.max[0] - s.min[0], z0: s.max[2] - s.min[2], z1: s.max[2] - s.min[2] };
      const band = sv.band ?? Math.max(4 * dx, 0.2 * Math.min(...seaSides.filter(k => k !== 'y0').map(k => ext[k])));
      seaCp = coupleOcean(gpu.renderer, sim, seaSrc, { level: sv.level ?? 0, sides: seaSides, band, rate: sv.rate, tolerance: sv.tolerance, time: t0 - spin });
      // (the ground under a point, for the run-up: the obstacles' height field)
      const hf = obstacles ? [...obstacles.fields.values()].find(f => f.kind === 'height' && f.layers.has('height')) : null;
      if (hf) { const { sampler } = await import('./code.js'), at = sampler(hf, { fail: () => null }), H = hf.layer('height'); groundOf = (x, z) => at(x, z)(H); }
      seaM = { period, t0, settle: sv.settle ?? 2 * period, every: Math.max(1, Math.round(s.fps / 20)), samples: [], sideErr: Object.fromEntries(seaSides.filter(k => k !== 'y0').map(k => [k, { e2: 0, s2: 0, sum: 0, n: 0 }])), runup: -Infinity, gauges: (sv.gauges ?? []).map(q => ({ at: q, h: [] })), overturn: { measures: 0, found: 0, closed: 0, largest: null } };
    }
    const series = [], bodyOut = [];
    let state, grid, st, volume0 = 0, subsUsed = 0, subsMax = 0;
    const means = [], bodyTrack = [];
    let coupler = null, white = null, caching = null;
    if (world) {
      const { coupleBodies } = await import('../solvers/liquid-rigid.js');
      coupler = coupleBodies(sim, world.bodies().map((body, k) => ({ body, halfExtents: bodyList[k].half })), { addedMass: s.addedMass, gravity: -s.gravity[1], density: s.density });
    }
    const airM = s.air ? (await import('../solvers/liquid-surf.js')).trappedAir(sim, { axis: s.air.axis, cd: s.air.cd, minVolume: s.air.minVolume, gamma: s.air.gamma, eps: s.air.eps, apply: airOn }) : null;
    const airR = airM ? { updates: 0, regions: 0, maxDp: 0, minDp: 0, maxJet: 0, maxSpeed: 0, first: null, last: null, stats: null, means: [0, 1, 2, 3].map(() => ({ volume: 0, dp: 0, n: 0 })) } : null;
    const bodyState = () => bodyList.map((b, k) => {
      const { t, q } = world.transform(k), v = world.velocity(k), body = world.bodies()[k] ?? null;
      const w = body ? body.angvel() : { x: 0, y: 0, z: 0 };
      return { position: [t.x, t.y, t.z], quaternion: [q.x, q.y, q.z, q.w], halfExtents: b.half, radius: 0, velocity: [v.x, v.y, v.z], angular: [w.x, w.y, w.z] };
    });
    await trapGpuErrors(gpu, 'the liquid solver', async () => {
      if (startP) sim.setParticles(startP, startV);
      if (world) coupler.sync();   // (fills keep out of the bodies)
      for (const f of fillSpecs) sim.fill(f);
      if (seaCp && !s.fills.length && !startP) seaCp.fillToSea();
      const jets = s.jets.map(j => sim.addJet({ centre: j.at, velocity: j.velocity, radius: j.radius, on: false }));
      await gpu.device.queue.onSubmittedWorkDone();
      volume0 = (await sim.stats()).volume;
      // (the flux from here, should the run end before measuring begins)
      if (seaCp) seaM.fluxStart = await seaCp.flux();
      const measure = async t => {
        const [{ pos, vel }, g2, s2] = await Promise.all([sim.readback(), sim.readGrid(), sim.stats()]);
        let vmax = 0; const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < NP; i++) if (pos[i * 4 + 3] > 0.5) { vmax = Math.max(vmax, Math.hypot(vel[i * 4], vel[i * 4 + 1], vel[i * 4 + 2])); for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], pos[i * 4 + c]); hi[c] = Math.max(hi[c], pos[i * 4 + c]); } }
        let dmax = 0; const dn = new Float32Array(NC); for (let c = 0; c < NC; c++) { dn[c] = g2.info[c * 4]; dmax = Math.max(dmax, dn[c]); }
        series.push({ t: +t.toFixed(4), particles: s2.alive, volume: +occupiedVolume(dn, dims, dx).toPrecision(6), densest: +dmax.toFixed(3), fastest: +vmax.toFixed(3), min: lo.map(v => +v.toFixed(4)), max: hi.map(v => +v.toFixed(4)) });
      };
      if (s.whitewater) { const { createWhitewater } = await import('../solvers/liquid-whitewater.js'); white = createWhitewater(gpu.renderer, sim, s.whitewaterOptions); }
      if (s.cache.dir) {
        const { createCacheWriter } = await import('../cache/writer.js'), { join } = await import('node:path'), { opOutDir } = await import('../project/outdir.js');
        // (cfps: checked to divide fps before anything was made)
        const { root, dir } = opOutDir(ctx, s.cache.dir, 'The liquid\'s cache folder');
        // (at sea, the manifest keeps the sea's clock at the cache's start and its level, and the sea itself, so a page plays the
        // run with its own sea drawn in step round it)
        // (and the liquid's cell size, the size a page draws its particles at)
        const meta = seaM ? { dx, sea: { time0: seaM.t0, level: seaCp.U.level.value, sides: seaSides, ...(s.sea.waves ? { waves: s.sea.waves } : { ocean: s.sea.ocean, ...(s.sea.depth ? { depth: s.sea.depth, anchor: s.sea.anchor ?? [(s.min[0] + s.max[0]) / 2, (s.min[2] + s.max[2]) / 2] } : {}) }) } } : null;
        caching = { dir, every: s.fps / cfps, liquid: createCacheWriter(dir, { root, kind: 'points', fps: cfps, box: [s.min, s.max], meta: meta ?? { dx } }) };
        if (s.cache.whitewater && white) caching.white = createCacheWriter(join(dir, 'whitewater'), { root, kind: 'points', fps: cfps, box: [s.min.map(v => v - 1), s.max.map(v => v + 3)], attributes: [{ name: 'kind', min: 0, max: 2 }, { name: 'age', min: 0, max: 10 }, { name: 'life', min: 0, max: 10 }], ...(meta ? { meta } : {}) });
      }
      // (each frame's live particles in typed arrays of just their number, as the result's are; counted in liquidMemory)
      const writeCache = async t => {
        const { pos, vel } = await sim.readback();
        let n = 0; for (let i = 0; i < NP; i++) if (pos[i * 4 + 3] > 0.5) n++;
        const P = new Float32Array(3 * n), v = new Float32Array(3 * n);
        for (let i = 0, m = 0; i < NP; i++) if (pos[i * 4 + 3] > 0.5) { for (let c = 0; c < 3; c++) { P[m * 3 + c] = pos[i * 4 + c]; v[m * 3 + c] = vel[i * 4 + c]; } m++; }
        // (cache.surface: only the water within that many metres of the top of its column, what a surface drawing needs)
        if (s.cache.surface > 0) {
          const { nearTop } = await import('../cache/writer.js'), keep = nearTop(P, { dx: s.dx, depth: s.cache.surface, keep: seaCp && s.cache.above !== undefined ? (x, z, top) => top > seaCp.heightAt(x, z, t) + s.cache.above : null });
          const KP = new Float32Array(3 * keep.length), Kv = new Float32Array(3 * keep.length);
          keep.forEach((i, m) => { for (let c = 0; c < 3; c++) { KP[m * 3 + c] = P[i * 3 + c]; Kv[m * 3 + c] = v[i * 3 + c]; } });
          caching.liquid.add({ P: KP, v: Kv });
        } else caching.liquid.add({ P, v });
        if (caching.white) {
          let W; try { W = await white.pool.readback(); } catch { W = { kind: [], pos: [], vel: [] }; }   // (before its first step it is not on the GPU)
          let nw = 0; for (let i = 0; i < W.kind.length; i++) if (W.vel[i * 4 + 3] > 0) nw++;
          const WP = new Float32Array(3 * nw), Wv = new Float32Array(3 * nw), kind = new Float32Array(nw), age = new Float32Array(nw), life = new Float32Array(nw);
          for (let i = 0, m = 0; i < W.kind.length; i++) if (W.vel[i * 4 + 3] > 0) { for (let c = 0; c < 3; c++) { WP[m * 3 + c] = W.pos[i * 4 + c]; Wv[m * 3 + c] = W.vel[i * 4 + c]; } kind[m] = W.kind[i]; age[m] = W.pos[i * 4 + 3]; life[m] = W.vel[i * 4 + 3]; m++; }
          caching.white.add({ P: WP, v: Wv, extras: { kind, age, life } });
        }
      };
      // the sea: each column's surface (where the density crosses half above its top liquid cell) against the sea's there
      const surfAt = (info, i, k) => {
        let top = -1; for (let j = NY - 1; j >= 0; j--) if (info[(i + NX * (j + NY * k)) * 4 + 1] === 1) { top = j; break; }
        if (top < 0) return NaN;
        const a = info[(i + NX * (top + NY * k)) * 4], b = top + 1 < NY ? info[(i + NX * (top + 1 + NY * k)) * 4] : 0;
        return s.min[1] + (top + 0.5 + Math.min(1, Math.max(0, (a - 0.5) / Math.max(a - b, 1e-6)))) * dx;
      };
      const seaMeasure = async t => {
        const [g2, s2] = await Promise.all([sim.readGrid(), sim.stats()]), info = g2.info, band = seaCp.band;
        const X = i => s.min[0] + (i + 0.5) * dx, Z = k => s.min[2] + (k + 0.5) * dx;
        // inside: the columns clear of the zone (all but a cell's rim if the zone fills the box)
        const away = (i, k) => { const d = { x0: X(i) - s.min[0], x1: s.max[0] - X(i), z0: Z(k) - s.min[2], z1: s.max[2] - Z(k) }; return seaSides.every(sd => sd === 'y0' || d[sd] > band); };
        let m = 0, n = 0, m2 = 0, n2 = 0;
        for (let k = 1; k < NZ - 1; k++) for (let i = 1; i < NX - 1; i++) {
          const h = surfAt(info, i, k); if (!Number.isFinite(h)) continue;
          const e = h - seaCp.heightAt(X(i), Z(k), t);
          m2 += e; n2++; if (away(i, k)) { m += e; n++; }
        }
        // each sea side: the columns a cell inside it (its middle, clear of the corners)
        for (const sd of Object.keys(seaM.sideErr)) {
          const E = seaM.sideErr[sd], along = sd[0] === 'x' ? NZ : NX;
          const edge = along > 6 ? 2 : 0;
          for (let q = edge; q < along - edge; q++) {
            const i = sd === 'x0' ? 1 : sd === 'x1' ? NX - 2 : q, k = sd === 'z0' ? 1 : sd === 'z1' ? NZ - 2 : q, h = surfAt(info, i, k);
            if (!Number.isFinite(h)) continue;
            const sv = seaCp.heightAt(X(i), Z(k), t), lv = seaCp.U.level.value;
            E.e2 += (h - sv) ** 2; E.s2 += (sv - lv) ** 2; E.sum += h - sv; E.n++;
          }
        }
        seaM.samples.push({ t, inside: n ? m / n : m2 / Math.max(n2, 1), volume: s2.alive * Vp });
        for (const G of seaM.gauges) { const i = Math.min(NX - 1, Math.max(0, Math.floor((G.at[0] - s.min[0]) / dx))), k = Math.min(NZ - 1, Math.max(0, Math.floor((G.at[1] - s.min[2]) / dx))), h = surfAt(info, i, k); if (Number.isFinite(h)) G.h.push(h); }
        if (!seaM.flux0) seaM.flux0 = await seaCp.flux();
        // (overturn: the largest air pocket under a lip so far, in the planes along the waves' axis; and how many measures
        // found one standing two cells or more, closed or not)
        if (s.sea.overturn) {
          const { overturnInPlanes } = await import('../solvers/liquid-surf.js'), o = overturnInPlanes(info, dims, dx, s.sea.overturn), O = seaM.overturn;
          O.measures++;
          if (o && o.height >= 2 * dx) { O.found++; if (o.closed) O.closed++; if (!O.largest || o.area > O.largest.area) O.largest = { ...o, t: +t.toFixed(3) }; }
        }
        if (s.sea.runup) {
          if (groundOf) {
            // the highest ground the water covers, as a run-up gauge reads it: the columns where the water lying on the ground
            // (particles within three cells of it) is at least a third of a cell deep, joined to the sea (from the columns
            // whose ground is under it); spray landing apart from the sheet does not count
            const { pos } = await sim.readback(), cnt = new Int32Array(NX * NZ), gcol = new Float32Array(NX * NZ);
            for (let k = 0; k < NZ; k++) for (let i = 0; i < NX; i++) gcol[i + NX * k] = groundOf(s.min[0] + (i + 0.5) * dx, s.min[2] + (k + 0.5) * dx);
            for (let q = 0; q < NP; q++) {
              if (!(pos[q * 4 + 3] > 0.5)) continue;
              const i = Math.min(NX - 1, Math.max(0, Math.floor((pos[q * 4] - s.min[0]) / dx))), k = Math.min(NZ - 1, Math.max(0, Math.floor((pos[q * 4 + 2] - s.min[2]) / dx)));
              if (pos[q * 4 + 1] - gcol[i + NX * k] < 3 * dx) cnt[i + NX * k]++;
            }
            const lv = seaCp.U.level.value, need = Math.ceil(dx / 3 * dx * dx / Vp), seen = new Uint8Array(NX * NZ), queue = [];
            for (let c = 0; c < NX * NZ; c++) if (gcol[c] < lv - 2 * dx) { seen[c] = 1; queue.push(c); }
            while (queue.length) {
              const c = queue.pop(), i = c % NX, k = (c - i) / NX;
              if (gcol[c] > -Infinity) seaM.runup = Math.max(seaM.runup, gcol[c]);
              for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                const ii = i + a, kk = k + b; if (ii < 0 || kk < 0 || ii >= NX || kk >= NZ) continue;
                const n = ii + NX * kk; if (seen[n] || cnt[n] < need) continue; seen[n] = 1; queue.push(n);
              }
            }
          } else {
            // (no height field: the top solid cell of each column whose cell above holds water)
            for (let k = 0; k < NZ; k++) for (let i = 0; i < NX; i++) {
              let js = -1; for (let j = NY - 1; j >= 0; j--) if (info[(i + NX * (j + NY * k)) * 4 + 1] === 2) { js = j; break; }
              if (js < 0 || js + 1 >= NY) continue;
              if (info[(i + NX * (js + 1 + NY * k)) * 4] > 0.3) seaM.runup = Math.max(seaM.runup, s.min[1] + (js + 1) * dx);
            }
          }
        }
      };
      // (the first frame kept, at sea: the mean of the region's surface less the sea's over every column with water, and its
      // spread: how far a cache's first frame is from having settled into the waves)
      // (from the particles, as a cache holds them: a column's surface is its highest particle with four more within a cell and
      // a half under it, plus half their spacing)
      const startMeasure = async t => {
        const { pos } = await sim.readback(), cols = new Map(), d = [];
        for (let q = 0; q < NP; q++) {
          if (!(pos[q * 4 + 3] > 0.5)) continue;
          const i = Math.floor((pos[q * 4] - s.min[0]) / dx), k = Math.floor((pos[q * 4 + 2] - s.min[2]) / dx);
          if (i < 0 || k < 0 || i >= NX || k >= NZ) continue;
          (cols.get(i + NX * k) ?? cols.set(i + NX * k, []).get(i + NX * k)).push(pos[q * 4 + 1]);
        }
        for (const [c, ys] of cols) {
          ys.sort((a, b) => b - a);
          for (let q = 0; q + 4 < ys.length; q++) if (ys[q] - ys[q + 4] < 1.5 * dx) { const i = c % NX, k = (c - i) / NX; d.push(ys[q] + sim.spacing / 2 - seaCp.heightAt(s.min[0] + (i + 0.5) * dx, s.min[2] + (k + 0.5) * dx, t)); break; }
        }
        const mu = d.length ? d.reduce((a, b) => a + b, 0) / d.length : NaN;
        seaM.start = { at: +t.toFixed(3), mean: +mu.toFixed(4), rms: +Math.sqrt(d.reduce((a, b) => a + (b - mu) ** 2, 0) / Math.max(d.length, 1)).toFixed(4), columns: d.length };
      };
      if (seaM && !spinSteps) await startMeasure(0);
      if (caching && !spinSteps) await writeCache(0);
      if (s.track) series.push({ t: 0, particles: (await sim.stats()).alive, volume: +volume0.toPrecision(6) });
      for (let k = 0; k < steps + spinSteps; k++) {
        const t = (k - spinSteps) / s.fps;
        jets.forEach((j, q) => { j.on = t >= s.jets[q].start && t < s.jets[q].stop; });
        if (world) coupler.sync();
        const n = sim.substepsFor(1 / s.fps); subsUsed += n; subsMax = Math.max(subsMax, n);
        if (n > s.substeps) runWork.add((n - s.substeps) * perSubstep + jetsPast(jetPlan.list, jets.map(j => j.on), { fps: s.fps, k: n, fewest: s.substeps, Vp, np: NP }));
        if (airM) {
          if (n > s.substeps) runWork.add((n - s.substeps) * airRead);
          for (let j = 0; j < n; j++) {
            sim.step(1 / (s.fps * n), 1, { more: j > 0 });   // (a frame's substeps all told: what the bodies get, and the next frame's count)
            const a = airM.update(new Float32Array(await gpu.renderer.getArrayBufferAsync(sim.buffers.cells.value)), 1 / (s.fps * n));
            airR.updates++; airR.regions = Math.max(airR.regions, a.regions); airR.maxDp = Math.max(airR.maxDp, a.maxDp); airR.minDp = Math.min(airR.minDp, a.minDp);
            airR.maxJet = Math.max(airR.maxJet, a.maxJet); airR.maxSpeed = Math.max(airR.maxSpeed, a.maxSpeed); airR.first ??= a.mass; airR.last = a.mass; airR.stats = a;
            if (k - spinSteps >= steps / 2) a.list.slice(0, 4).forEach((g2, q) => { const m = airR.means[q]; m.volume += g2.volume; m.dp += (g2.dpMin + g2.dpMax) / 2; m.n++; });
          }
        } else sim.step(1 / s.fps, n);
        if (world) {
          await coupler.apply();
          world.world.timestep = 1 / (s.fps * n);
          for (let j = 0; j < n; j++) world.step();
          if (k - spinSteps >= steps / 2) bodyState().forEach((b, q) => { const m = means[q] ??= [0, 0, 0, 0]; for (let c = 0; c < 3; c++) m[c] += b.position[c]; m[3]++; });
          if (s.track) bodyTrack.push(bodyState().map(b => b.position.map(v => +v.toFixed(4))));
        }
        if (white) white.step(1 / s.fps);
        if (seaM && spinSteps && k + 1 === spinSteps) await startMeasure((k + 1) / s.fps);
        if (caching && k + 1 >= spinSteps && (k + 1 - spinSteps) % caching.every === 0) await writeCache((k + 1) / s.fps);
        await sim.stats();   // (the fastest speed, for the next frame's substeps)
        if (s.track) await measure((k + 1) / s.fps);
        if (seaM && (k + 1) / s.fps >= seaM.settle && (k + 1) % seaM.every === 0) await seaMeasure((k + 1) / s.fps);
      }
      [state, grid, st] = await Promise.all([sim.readback(), sim.readGrid(), sim.stats()]);
      if (white) state.white = await white.pool.readback();
    });
    // the particles: the live ones, then whitewater's (in typed arrays of just their number: counted above, with the result)
    const W = state.white;
    let nLiquid = 0, nWhite = 0;
    for (let i = 0; i < NP; i++) if (state.pos[i * 4 + 3] > 0.5) nLiquid++;
    if (W) for (let i = 0; i < W.kind.length; i++) if (W.vel[i * 4 + 3] > 0) nWhite++;
    const P = new Float32Array(3 * (nLiquid + nWhite)), v = new Float32Array(3 * (nLiquid + nWhite)), counts = [0, 0, 0];
    let m = 0;
    for (let i = 0; i < NP; i++) {
      if (!(state.pos[i * 4 + 3] > 0.5)) continue;
      const p = [state.pos[i * 4], state.pos[i * 4 + 1], state.pos[i * 4 + 2]], u = [state.vel[i * 4], state.vel[i * 4 + 1], state.vel[i * 4 + 2]];
      if (![...p, ...u].every(Number.isFinite)) ctx.fail('sim_diverged', `Particle ${i} became ${p} / ${u}.`, { hint: 'Use more substeps.' });
      P.set(p, 3 * m); v.set(u, 3 * m); m++;
    }
    const n = nLiquid + nWhite, tag = W ? new Float32Array(n) : null, age = W ? new Float32Array(n) : null, life = W ? new Float32Array(n) : null;
    if (W) for (let i = 0; i < W.kind.length; i++) {
      if (!(W.vel[i * 4 + 3] > 0)) continue;
      P[3 * m] = W.pos[i * 4]; P[3 * m + 1] = W.pos[i * 4 + 1]; P[3 * m + 2] = W.pos[i * 4 + 2]; v[3 * m] = W.vel[i * 4]; v[3 * m + 1] = W.vel[i * 4 + 1]; v[3 * m + 2] = W.vel[i * 4 + 2];
      const k = Math.round(W.kind[i]); tag[m] = k + 1; age[m] = W.pos[i * 4 + 3]; life[m] = W.vel[i * 4 + 3]; counts[k]++; m++;
    }
    const g = Geometry.fromPositions(P);
    g.points.set('v', 'f32', 3, v);
    if (W) { g.points.set('whitewater', 'f32', 1, tag); g.points.set('age', 'f32', 1, age); g.points.set('life', 'f32', 1, life); }
    // the grid: density (share of rest), pressure (Pa), velocity at cell centres, type (0 air, 1 liquid, 2 solid)
    const f = new Field({ kind: 'volume', dims, origin: s.min, dx });
    const L = n => new Float32Array(NC);
    const den = L(), pre = L(), vx = L(), vy = L(), vz = L(), type = L();
    const { FD, FO } = sim.faceLayout, face = (c, i, j, k) => grid.faces[(FO[c] + i + FD[c][0] * (j + FD[c][1] * k)) * 4];
    let occ = 0, dmax = 0, pmax = 0;
    for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
      const c = i + NX * (j + NY * k);
      den[c] = grid.info[c * 4]; type[c] = grid.info[c * 4 + 1]; pre[c] = type[c] === 1 ? grid.cg[c * 4] * grid.pressureScale : 0;
      vx[c] = (face(0, i, j, k) + face(0, i + 1, j, k)) / 2; vy[c] = (face(1, i, j, k) + face(1, i, j + 1, k)) / 2; vz[c] = (face(2, i, j, k) + face(2, i, j, k + 1)) / 2;
      occ += Math.min(1, den[c]); dmax = Math.max(dmax, den[c]); pmax = Math.max(pmax, pre[c]);
    }
    for (const [name, d] of [['density', den], ['pressure', pre], ['vx', vx], ['vy', vy], ['vz', vz], ['type', type]]) f.setLayer(name, d);
    g.fields.set('liquid', f);
    if (world) {
      fellBack = world.fallbacks();
      bodyState().forEach((b, k) => bodyOut.push({ meanX: means[k] ? means[k][0] / means[k][3] : b.position[0], meanY: means[k] ? means[k][1] / means[k][3] : b.position[1], meanZ: means[k] ? means[k][2] / means[k][3] : b.position[2], x: b.position[0], y: b.position[1], z: b.position[2], qx: b.quaternion[0], qy: b.quaternion[1], qz: b.quaternion[2], qw: b.quaternion[3], vx: b.velocity[0], vy: b.velocity[1], vz: b.velocity[2], half: bodyList[k].half, density: bodyList[k].density }));
      world.free();
    }
    const vols = series.map(e => e.volume);
    // the sea's report: the mean level inside against the sea's over the first and the last period measured, each side's
    // surface against the sea's just inside it, the volumes in and out
    async function seaReport() {
      const S = seaM.samples, per = seaM.period, lv = seaCp.U.level.value;
      const span = (a, b) => { const q = S.filter(e => e.t >= a && e.t < b); return q.length ? { inside: q.reduce((x, e) => x + e.inside, 0) / q.length, volume: q.reduce((x, e) => x + e.volume, 0) / q.length } : null; };
      const tA = S.length ? S[0].t : 0, tB = S.length ? S[S.length - 1].t : 0, first = span(tA, tA + per), last = span(tB - per, tB + 1e-6);
      // (the volumes since measuring began: what came in and went out, and what the box gained; from the particles' counts,
      // so that a box that kept count has net and gained the same number, imbalance 0: fluxBetween)
      const f1 = await seaCp.flux(), f0 = seaM.flux0 ?? seaM.fluxStart;
      const fl = seaFlux(f0, f1, Vp), net = fl.net;
      const r = v => +v.toFixed(4);
      return {
        period: +per.toFixed(3), time0: +seaM.t0.toFixed(2), spinup: spin, start: seaM.start ?? null, level: lv, from: +seaM.settle.toFixed(2), samples: S.length, periods: +((tB - tA) / per).toFixed(2), band: r(seaCp.band),
        ...(seaSrc.Hs !== undefined ? { Hs: r(seaSrc.Hs) } : seaSrc.stats ? { Hs: r(seaSrc.stats.Hs) } : {}),
        mean: first && last ? { first: r(first.inside), last: r(last.inside), drift: r(last.inside - first.inside), all: r(S.reduce((x, e) => x + e.inside, 0) / S.length) } : null,
        volume: first && last ? { first: r(first.volume), last: r(last.volume), drift: r(last.volume - first.volume) } : null,
        sides: Object.fromEntries(Object.entries(seaM.sideErr).map(([k, E]) => [k, { rms: r(Math.sqrt(E.e2 / Math.max(E.n, 1))), rel: r(Math.sqrt(E.e2 / Math.max(E.s2, 1e-12))), bias: r(E.sum / Math.max(E.n, 1)) }])),
        flux: { inflow: r(fl.inflow), added: r(fl.added), removed: r(fl.removed), out: r(fl.left), net: r(net), gained: r(fl.gained), imbalance: fl.imbalance, balance: r(Math.abs(net) / Math.max(fl.inflow + fl.left, 1e-9) * 2), corrected: r((fl.added + fl.removed) / Math.max(fl.inflow + fl.left, 1e-9)) },
        ...(s.sea.runup ? { runup: Number.isFinite(seaM.runup) ? r(seaM.runup - lv) : null } : {}),
        ...(s.sea.overturn ? { overturn: { measures: seaM.overturn.measures, found: seaM.overturn.found, closed: seaM.overturn.closed, largest: seaM.overturn.largest ? { ...seaM.overturn.largest, area: r(seaM.overturn.largest.area), height: r(seaM.overturn.largest.height), width: r(seaM.overturn.largest.width), at: seaM.overturn.largest.at.map(r) } : null } } : {}),
        // gauges: the surface's mean (setup) and wave height there (crest to trough, averaged per period; and 2 sqrt 2 sd)
        ...(seaM.gauges.length ? Object.fromEntries(seaM.gauges.map((G, q) => {
          const h = G.h, n = h.length, mu = n ? h.reduce((a, b) => a + b, 0) / n : NaN, sd = n ? Math.sqrt(h.reduce((a, b) => a + (b - mu) ** 2, 0) / n) : NaN;
          const per = Math.max(2, Math.round(seaM.period * s.fps / seaM.every)); let hh = 0, m = 0;
          for (let a = 0; a + per <= n; a += per) { const seg = h.slice(a, a + per); hh += Math.max(...seg) - Math.min(...seg); m++; }
          return [`gauge${q}`, { at: G.at, mean: r(mu - lv), height: r(m ? hh / m : NaN), height2: r(2 * Math.SQRT2 * sd), samples: n }];
        })) : {}),
      };
    }
    // the surface: in each column with liquid, the height where the density crosses half (between the top liquid cell and
    // the air above it), over the columns
    const hs = [];
    for (let k = 0; k < NZ; k++) for (let i = 0; i < NX; i++) {
      let top = -1; for (let j = NY - 1; j >= 0; j--) if (type[i + NX * (j + NY * k)] === 1) { top = j; break; }
      if (top < 0) continue;
      const a = den[i + NX * (top + NY * k)], b = top + 1 < NY ? den[i + NX * (top + 1 + NY * k)] : 0, th = Math.min(1, Math.max(0, (a - 0.5) / Math.max(a - b, 1e-6)));
      hs.push(s.min[1] + (top + 0.5 + th) * dx);
    }
    const surface = hs.length ? { mean: +(hs.reduce((x, y) => x + y, 0) / hs.length).toFixed(4), min: +Math.min(...hs).toFixed(4), max: +Math.max(...hs).toFixed(4), columns: hs.length } : null;
    const tri = (arr, x, y, z) => {
      const q = [x, y, z].map((v, c) => Math.min(Math.max((v - s.min[c]) / dx - 0.5, 0), dims[c] - 1.000001)), b = q.map(Math.floor), t = q.map((v, c) => v - b[c]);
      const at = (a, bb, cc) => arr[Math.min(b[0] + a, NX - 1) + NX * (Math.min(b[1] + bb, NY - 1) + NY * Math.min(b[2] + cc, NZ - 1))];
      const l = (bb, cc) => at(0, bb, cc) * (1 - t[0]) + at(1, bb, cc) * t[0];
      return (l(0, 0) * (1 - t[1]) + l(1, 0) * t[1]) * (1 - t[2]) + (l(0, 1) * (1 - t[1]) + l(1, 1) * t[1]) * t[2];
    };
    const probes = Object.fromEntries(s.probes.map((p, k) => [`probe${k}`, { at: p, density: +tri(den, ...p).toFixed(4), pressure: +tri(pre, ...p).toFixed(2), vx: +tri(vx, ...p).toFixed(4), vy: +tri(vy, ...p).toFixed(4), vz: +tri(vz, ...p).toFixed(4) }]));
    g.detail.liquid = {
      ...(caching ? { cache: (() => { const m = caching.liquid.close(), w = caching.white?.close(); ctx.output?.(`${caching.dir}/cache.json`); return { dir: caching.dir, frames: m.frames, bytes: m.bytes + (w?.bytes ?? 0), whitewater: !!w }; })() } : {}),
      dims, cells: NC, capacity: NP, particles: st.alive, ...(W ? { whitewater: { spray: counts[0], foam: counts[1], bubbles: counts[2] } } : {}), seconds: steps / s.fps, substeps: { mean: +(subsUsed / Math.max(steps, 1)).toFixed(2), max: subsMax },
      volume0: +volume0.toPrecision(6), volume: +(st.alive * Vp).toPrecision(6), occupied: +occupiedVolume(den, dims, dx).toPrecision(6),
      left: st.left, densest: +dmax.toFixed(3), maxPressure: +pmax.toFixed(1), surface, ...probes,
      pressure: { method: s.pressure, ...(s.pressure === 'mgpcg' ? { iterations: st.cg.iterations, reduction: +Math.sqrt(Math.max(st.cg.rz, 0) / Math.max(st.cg.rz0, 1e-30)).toExponential(2) } : { cycles: s.cycles }) },
      ...(series.length ? { series, volumeMin: Math.min(...vols), volumeMax: Math.max(...vols) } : {}),
      ...(bodyTrack.length ? { bodyTrack } : {}),
      ...(seaM ? { sea: await seaReport() } : {}),
      ...(airR ? { air: { applied: airOn, updates: airR.updates, regions: airR.regions, maxDp: +airR.maxDp.toFixed(1), minDp: +airR.minDp.toFixed(1), maxJet: +airR.maxJet.toFixed(2), maxSpeed: +airR.maxSpeed.toFixed(2),
        mass: { first: +(airR.first ?? 0).toPrecision(6), last: +(airR.last ?? 0).toPrecision(6) }, escaped: +(airR.stats?.escaped ?? 0).toPrecision(6), lost: +(airR.stats?.lost ?? 0).toPrecision(6), made: +(airR.stats?.born ?? 0).toPrecision(6),
        mean: airR.means.filter(m => m.n).map(m => ({ volume: +(m.volume / m.n).toPrecision(5), dp: +(m.dp / m.n).toFixed(1), updates: m.n })) } } : {}),
      ...(bodyOut.length ? { bodies: bodyOut, ...Object.fromEntries(bodyOut.map((b, k) => [`body${k}`, b])) } : {}),
      ...(fellBack?.length ? { colliderFallback: { count: fellBack.length, bodies: fellBack.slice(0, 100).map(f => f.piece), why: fellBack[0].why } } : {}),
    };
    return g;
  },
};

// The volume the liquid fills: each cell's density (share of rest) averaged over its 3 x 3 x 3 neighbourhood, mirrored at
// the box's walls (so the average keeps the total, even for a film on a wall, and a uniform liquid reads 1 up to them),
// capped at 1 per cell, summed. Crowding (compression) shows as a loss; particle noise mostly averages out.
export function occupiedVolume(den, [NX, NY, NZ], dx) {
  let occ = 0;
  const cl = (v, n) => (v < 0 ? 0 : v >= n ? n - 1 : v);
  for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
    let t = 0;
    for (let c = -1; c <= 1; c++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) t += den[cl(i + a, NX) + NX * (cl(j + b, NY) + NY * cl(k + c, NZ))];
    occ += Math.min(1, t / 27);
  }
  return occ * dx ** 3;
}

function connectedParts(g) {
  const n = g.pointCount, up = Int32Array.from({ length: n }, (_, i) => i);
  const root = i => { while (up[i] !== i) { up[i] = up[up[i]]; i = up[i]; } return i; };
  for (let p = 0; p < g.primCount; p++) { const a = g.primStart[p], b = g.primStart[p + 1]; for (let k = a + 1; k < b; k++) { const x = root(g.vertPoint[a]), y = root(g.vertPoint[k]); if (x !== y) up[x] = y; } }
  return Int32Array.from({ length: n }, (_, i) => root(i));
}

export default [liquid];
