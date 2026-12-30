// shallow: water flowing over a height field, on the GPU (src/solvers/swe.js).
import { pickField } from './fields.js';
import { fail } from '../errors.js';
import { settle, trapGpuErrors } from '../host/gpu.js';
import { nodeMemory, plannedFits, plannedWork } from '../geo/limits.js';

const G = 9.81, VMAX = 22;   // the solver's gravity and speed cap
// the most substeps a frame: what a person may give, and what the automatic choice may pick (each is a GPU dispatch, five
// at order 2); and how many may be queued for the GPU before the run waits for it to catch up
const SUBSTEPS_MAX = 100000, SETTLE_SUBSTEPS = 2048;
// The work a shallow run does (geo/limits.js WORK_LIMITS.shallow), in cell substeps: every cell, every substep of every
// frame; a small grid counts as SHALLOW_FLOOR cells (each substep's dispatches take their time whatever the grid).
// { units, product }
const SHALLOW_FLOOR = 1 << 14;
export function shallowWork(cells, frames, substeps) {
  return { units: Math.max(cells, SHALLOW_FLOOR) * frames * substeps, product: `cell substeps (${cells} cells${cells < SHALLOW_FLOOR ? `, counted as ${SHALLOW_FLOOR},` : ''} x ${frames} frames x ${substeps} substeps)` };
}
// What the shallow-water solver allocates for n cells, buffer by buffer, in values (src/solvers/swe.js createSWE, readback,
// readRecord, drainedTotal): per cell the water's state twice (a vec4), the bed (copied), the sources and held depths (a
// vec2), what held cells drained, with record its sums (a vec2), with a sea its weights (copied): each on the GPU and in the
// array three.js keeps of it; the second order's stage and slopes (three vec4s), in the arrays three.js keeps of them and,
// at order 2, on the GPU (order 1 never binds them); with dispersion (order 2), its breaking marks and the line solves' two
// sweeps (a value each), the stage's coefficients (a vec4) and those at the far faces (a vec2), the smoothed bed and its slope's
// share (a vec2), with split the step's start (a vec4), each on the GPU and in three.js's array, and the smoothing's three working arrays (one, one and two
// values a cell). Read back: the state and the three or four layers sorted from it, what held cells drained, and the record
// and its two layers.
export function sweBuffers(n, { order = 2, record = false, sea = false, surf = false, dispersion = null, dx = 1, nx = n, nz = 1 } = {}) {
  const B = surfBlock(dx, surf?.scale ?? 1), nb = surf ? Math.ceil(nx / B) * Math.ceil(nz / B) : 0;   // (the surf's blocks, as createSurf makes them)
  const both = (v, what) => [[v, `${what} on the GPU`], [v, `${what} (the array three.js keeps of it)`]];
  return [
    ...both(4 * n, "the water's state"), ...both(4 * n, "the state's second buffer"), ...both(n, 'bed'), ...both(2 * n, 'sources and held depths'), ...both(n, 'drained water'),
    ...(record ? both(2 * n, "record's sums") : []), ...(sea ? both(n, "sea's weights") : []),
    ...["second order's stage", "second order's slopes along x", "second order's slopes along z"].flatMap(what => (order === 2 ? both(4 * n, what) : [[4 * n, `${what} (the array three.js keeps of it)`]])),
    ...(dispersion && order === 2 ? [...both(n, "dispersion's breaking marks"), ...both(n, "dispersion's sweep (c')"), ...both(n, "dispersion's sweep (d')"), ...both(4 * n, "dispersion's coefficients"), ...both(2 * n, "dispersion's coefficients at the far faces"), ...both(2 * n, "dispersion's smoothed bed"), ...(dispersion.split ? both(4 * n, "dispersion's step start") : []), [4 * n, "dispersion's smoothing (working arrays)"]] : []),
    ...(surf ? [...both(4 * n, "surf's foam"), ...both(4 * n, "surf's foam (second buffer)"), ...both(16 * nb, "surf's fronts and rollers"), [4 * n + 8 * nb, "surf's read back"], [6 * n, "surf's layers read back"]] : []),
    [4 * n, 'state read back'], ...['depth', 'momentum along x', 'momentum along z', 'foam'].map(k => [n, `${k} read back`]), [n, 'drained water read back'],
    ...(record ? [[2 * n, 'record read back'], [n, "record's wet time"], [n, "record's run length"]] : []),
  ];
}

// a gauge's record (eta and depth a frame, frame k at (k + 1) / fps) from `from` seconds: its statistics, and the waves between
// zero up-crossings about its mean (each wave's height its highest minus its lowest)
export function gaugeStats(rec, fps, from = 0, dry = 1e-4) {
  if (!rec || !rec.eta.length) return { frames: 0 };
  const k0 = Math.max(0, Math.ceil(from * fps) - 1), eta = rec.eta.subarray(k0), n = eta.length;
  if (!n) return { frames: 0 };
  let sum = 0, wet = 0, lo = Infinity, hi = -Infinity;
  for (let k = 0; k < n; k++) { sum += eta[k]; lo = Math.min(lo, eta[k]); hi = Math.max(hi, eta[k]); if (rec.depth[k0 + k] > dry) wet++; }
  const mean = sum / n; let v = 0; for (let k = 0; k < n; k++) v += (eta[k] - mean) ** 2;
  const sd = Math.sqrt(v / n), ups = [];
  for (let k = 1; k < n; k++) if (eta[k - 1] < mean && eta[k] >= mean) ups.push(k);
  const H = []; for (let w = 1; w < ups.length; w++) { let a = Infinity, b = -Infinity; for (let k = ups[w - 1]; k < ups[w]; k++) { a = Math.min(a, eta[k]); b = Math.max(b, eta[k]); } H.push(b - a); }
  const r = x => +x.toFixed(5);
  return { frames: n, mean: r(mean), sd: r(sd), Hs: r(4 * sd), min: r(lo), max: r(hi), waves: H.length, Hmean: H.length ? r(H.reduce((a, b) => a + b, 0) / H.length) : 0, Hmax: H.length ? r(Math.max(...H)) : 0, Tmean: H.length ? r((ups[ups.length - 1] - ups[0]) / H.length / fps) : 0, wet: r(wet / n) };
}

// the surf's blocks of cells, as solvers/surf.js's surfBlock (about 0.33 m: kept here so the op loads without three.js)
const surfBlock = (dx, scale = 1) => Math.max(1, Math.round(0.33 * scale / dx));
// the layers the surf zone writes (surf)
const SURF_LAYERS = ['surfFoam', 'bubbles', 'stirredSand', 'breaking', 'roller', 'rollerSpeed'];

const shallow = {
  name: 'shallow', version: 8, category: 'simulate',
  summary: "Simulate water flowing over a height field with the shallow-water equations on the GPU: springs, rain, drains, held lakes. Reads the field's height (ground) and water (depth; dry if missing) layers and writes water, u, v (velocity along X and Z) and speed (and with record, wetTime and runLength).",
  inputs: { min: 1, max: 1, doc: 'Geometry with a height field that has height and water layers (u and v are optional starting velocities).' },
  settings: {
    field: { type: 'string', default: '', doc: 'Which field (default: the only one).' },
    seconds: { type: 'number', max: 86400, default: 2, min: 0 },
    fps: { type: 'int', default: 60, min: 1, max: 1000, doc: 'Steps per second (each split into substeps).' },
    substeps: { type: 'int', default: 0, min: 0, max: SUBSTEPS_MAX, doc: '0 picks enough for stability (from the deepest water and the largest drop in the ground). With order 1 it must be even.' },
    record: { type: 'bool', default: false, doc: "Record, per cell, how long it was wet (layer 'wetTime', s) and how far water ran over it while wet ('runLength', m: speed x time): where water stands, where it runs, where it only passes. For stains, silt and grime." },
    sources: {
      type: 'array', default: [], doc: 'Water flowing in, spread evenly over a disc: [{ at: [x, z], radius, flow }] with flow in m^3/s (a spring, a pipe, rain over an area).',
      check: (v, key, op, node) => v.map(e => {
        const ok = e && Array.isArray(e.at) && e.at.length === 2 && e.at.every(Number.isFinite) && Number.isFinite(e.radius) && e.radius > 0 && Number.isFinite(e.flow);
        if (!ok) fail('setting_type', `each source must be { at: [x, z], radius > 0, flow }, got ${JSON.stringify(e)}.`, { node, op: op.name });
        return { at: e.at.slice(), radius: e.radius, flow: e.flow };
      }),
    },
    rain: { type: 'number', default: 0, min: 0, doc: 'Rain falling on the whole field, in mm per hour (a heavy downpour is 50, a monsoon cloudburst 100 or more).' },
    rainLayer: { type: 'string', default: '', doc: "Optional layer multiplying the rain per cell (0: sheltered, 1: open sky, 3: under a roof's downspout)." },
    drain: {
      type: 'object', default: {}, doc: "Cells that take away all the water reaching them, as gutter grates and storm drains: { layer: 'drains' } uses the cells where that layer is above 0.5.",
      check: (v, key, op, node) => {
        if (!Object.keys(v).length) return {};
        if (typeof v.layer !== 'string') fail('setting_type', `drain must be { layer: 'name' }, got ${JSON.stringify(v)}.`, { node, op: op.name });
        return { layer: v.layer };
      },
    },
    sea: {
      type: 'object', default: {}, doc: "An open sea: in the cells a layer weights (0..1, a band along the open edges) the water is drawn toward the sea's level (and with waves, its flow) at rate per second: { layer: 'sea', level: 0, tide: [range m, period s], phase: s, rate: 2, waves: { wind, heading (degrees), fetch, swell: [height, period, heading], seed }, swell: { height, period, heading (degrees, the way it travels), normal (degrees, the way onshore; default heading), regular: 0.9, crossing: 45, spreading: 25, peakedness: 7, youngPeak: 1.15, depth (m at the rim; default the band's mean depth), ramp (s; default two periods) } }. Tides rise and fall; waves run in, break and run up; pools fill and keep what the falling tide leaves. swell is Swash's two swells forcing the band (daedala/solvers/swell: a groundswell carrying regular of the energy and a younger swell crossing it, summed into one cnoidal wave; height is the significant height at the rim, so a regular swell (regular 1) is height / sqrt(2) from crest to trough), only where the bed lies below the sea's level, ramped in from calm over ramp seconds; detail.shallow.sea.swell gives its Hs, Tp, length and Ursell number at the rim.",
      check: (v, key, op, node) => {
        if (!Object.keys(v).length) return {};
        const bad = m => fail('setting_type', `sea ${m} (node '${node}').`, { node, op: op.name });
        if (typeof v.layer !== 'string') bad("needs layer: the name of the layer weighting the sea's band");
        for (const k of Object.keys(v)) if (!['layer', 'level', 'tide', 'phase', 'rate', 'waves', 'swell'].includes(k)) bad(`has no '${k}'`);
        if (v.tide !== undefined && !(Array.isArray(v.tide) && v.tide.length === 2 && v.tide.every(Number.isFinite) && v.tide[1] > 0)) bad('tide must be [range (m), period (s)]');
        let swell;
        if (v.swell !== undefined) {
          const w = v.swell, keys = ['height', 'period', 'heading', 'normal', 'regular', 'crossing', 'spreading', 'peakedness', 'youngPeak', 'depth', 'ramp'];
          if (!w || typeof w !== 'object' || Array.isArray(w)) bad('swell must be an object { height, period, heading, ... }');
          for (const k of Object.keys(w)) if (!keys.includes(k)) bad(`swell has no '${k}'`);
          for (const k of keys) if (w[k] !== undefined && !Number.isFinite(w[k])) bad(`swell ${k} must be a number`);
          if (!(w.height >= 0 && w.height <= 20)) bad('swell needs height (m, 0..20: the significant height at the rim)');
          if (!(w.period > 0.5 && w.period <= 30)) bad('swell needs period (s, 0.5..30)');
          if (w.heading === undefined) bad('swell needs heading (degrees: the way it travels, 0 = +x, 90 = +z)');
          if (w.regular !== undefined && !(w.regular >= 0 && w.regular <= 1)) bad('swell regular is a share, 0..1');
          if (w.depth !== undefined && !(w.depth > 0)) bad('swell depth must be > 0 m');
          if (w.ramp !== undefined && !(w.ramp >= 0)) bad('swell ramp must be >= 0 s');
          for (const k of ['spreading', 'peakedness', 'youngPeak']) if (w[k] !== undefined && !(w[k] > 0)) bad(`swell ${k} must be > 0`);
          swell = { ...w };
        }
        return { layer: v.layer, level: v.level ?? 0, tide: v.tide ?? null, phase: v.phase ?? 0, rate: v.rate ?? 2, waves: v.waves ?? null, ...(swell ? { swell } : {}) };
      },
    },
    foam: {
      type: 'object', default: {}, doc: "Foam where the water breaks, carried with the flow and fading, written as layer 'foam' (0..1, the share of the surface white): { make: 1, life: 6, froude: [0.7, 1.4], slope: [0.25, 0.6] }. Each second a cell turns up to make of its surface white, by how far its Froude number is through froude (fast shallow sheets, swash, hydraulic jumps) and its surface slope through slope (bores, breaking fronts); foam fades by e every life seconds. {} is off.",
      check: (v, key, op, node) => {
        if (!Object.keys(v).length) return {};
        const bad = m => fail('setting_type', `foam ${m} (node '${node}').`, { node, op: op.name });
        for (const k of Object.keys(v)) if (!['make', 'life', 'froude', 'slope'].includes(k)) bad(`has no '${k}'`);
        if (v.make !== undefined && !(Number.isFinite(v.make) && v.make >= 0)) bad('make must be >= 0 (per second)');
        if (v.life !== undefined && !(Number.isFinite(v.life) && v.life > 0)) bad('life must be > 0 seconds');
        for (const k of ['froude', 'slope']) if (v[k] !== undefined && !(Array.isArray(v[k]) && v[k].length === 2 && v[k].every(Number.isFinite) && v[k][1] > v[k][0])) bad(`${k} must be [from, to] with to > from`);
        return { make: v.make ?? 1, life: v.life ?? 6, froude: v.froude ?? [0.7, 1.4], slope: v.slope ?? [0.25, 0.6] };
      },
    },
    hold: {
      type: 'object', default: {}, doc: "Cells held as still water at a level, as a lake or the sea the water runs into: { layer: 'pond', level: 0 } holds the cells where that layer is above 0.5. Water reaching them leaves the simulation.",
      check: (v, key, op, node) => {
        if (!Object.keys(v).length) return {};
        if (typeof v.layer !== 'string' || !Number.isFinite(v.level)) fail('setting_type', `hold must be { layer: 'name', level: number }, got ${JSON.stringify(v)}.`, { node, op: op.name });
        return { layer: v.layer, level: v.level };
      },
    },
    obstacles: { type: 'string', default: '', doc: "A layer of obstacles' heights above the ground (buildings, walls, embankments; 0 open): added to the bed, so water flows round them and piles against them; detail.shallow.obstacleWet counts obstacle cells the water overtops." },
    spill: {
      type: 'object', default: {}, doc: "Where the water leaves over an edge (the brink of a fall or a weir), as points added to the result: { drop: 0.05, depth: 0.001, brink: 'solver' | 'critical' }. A wet cell (deeper than depth) whose bed falls by more than drop to the next cell its water flows into, and which is not itself on the face of a drop, gives a point at the middle of the edge it pours over, on the water's surface, with attributes dir (the flow's direction, x 0 z), out (the way over the edge), speed (m/s), depth (m), q (the flow over the edge per metre, m^2/s: q * dx summed over the points is the flow, m^3/s), drop (how far the bed falls, m) and cell. brink 'critical': speed and depth are the free overfall's (the flow passes critical depth just upstream and leaves the edge at 0.715 of it, Rouse 1936) rather than the brink cell's as solved, which over-speeds the sheet where the lip is worn round. detail.shallow.spill = { points, flow }. {} is off.",
      check: (v, key, op, node) => {
        if (!Object.keys(v).length) return {};
        const bad = m => fail('setting_type', `spill ${m} (node '${node}').`, { node, op: op.name });
        for (const k of Object.keys(v)) if (!['drop', 'depth', 'brink'].includes(k)) bad(`has no '${k}'`);
        if (v.brink !== undefined && !['solver', 'critical'].includes(v.brink)) bad("brink must be 'solver' or 'critical'");
        if (v.drop !== undefined && !(Number.isFinite(v.drop) && v.drop > 0)) bad('drop must be > 0 metres');
        if (v.depth !== undefined && !(Number.isFinite(v.depth) && v.depth >= 0)) bad('depth must be >= 0 metres');
        return { drop: v.drop ?? 0.05, depth: v.depth ?? 1e-3, brink: v.brink ?? 'solver' };
      },
    },
    surf: {
      type: 'object', doc: "The surf zone (daedala/solvers/surf, ported from Swash): where the water breaks, the bores' fronts with rollers carried at their speed by the shallow-water jump relation, and the foam, bubbles and stirred sand they make, as layers surfFoam (0..2: above 1 thick foam, lace below), bubbles (0..1.5), stirredSand (0..1), breaking (0..1, the last frame's), roller (the roller's strength under each cell, 0..1) and rollerSpeed (m/s): { foamGain: 1, foamLife: 5.5 (s), scale: 1 (Froude similarity with Swash's beach: its lengths and depths times scale, its speeds and fill times times sqrt(scale); about the waves' height over 0.4 m, so 10 for a reef's 4 m sets) }. detail.shallow.surf lists the fronts found at the end. Left out: off.",
      check: (v, key, op, node) => {
        const bad = m => fail('setting_type', `surf ${m} (node '${node}').`, { node, op: op.name });
        if (!v || typeof v !== 'object' || Array.isArray(v)) bad('must be an object: {} or { foamGain, foamLife, scale }');
        for (const k of Object.keys(v)) if (!['foamGain', 'foamLife', 'scale'].includes(k)) bad(`has no '${k}'`);
        if (v.scale !== undefined && !(Number.isFinite(v.scale) && v.scale > 0 && v.scale <= 1000)) bad('scale must be above 0 (and at most 1000)');
        if (v.foamGain !== undefined && !(Number.isFinite(v.foamGain) && v.foamGain >= 0)) bad('foamGain must be >= 0');
        if (v.foamLife !== undefined && !(Number.isFinite(v.foamLife) && v.foamLife > 0)) bad('foamLife must be > 0 seconds');
        return { foamGain: v.foamGain ?? 1, foamLife: v.foamLife ?? 5.5, ...(v.scale !== undefined ? { scale: v.scale } : {}) };
      },
    },
    gauges: {
      type: 'object', doc: "Wave gauges: { at: [[x, z], ...] (at most 64), from: 0 (s: the statistics start then) }. Each frame the water's surface at each point (bilinear between cell centres; at the water's edge between those that are wet, or dry, as the cell it stands in) is recorded; detail.shallow.gauges gives each one's mean, sd, Hs (4 sd), min, max, the waves counted between zero up-crossings about the mean (waves, Hmean, Hmax, Tmean) and the share of frames it was wet. Left out: none.",
      check: (v, key, op, node) => {
        const bad = m => fail('setting_type', `gauges ${m} (node '${node}').`, { node, op: op.name });
        if (!v || typeof v !== 'object' || Array.isArray(v)) bad('must be { at: [[x, z], ...], from }');
        for (const k of Object.keys(v)) if (!['at', 'from'].includes(k)) bad(`has no '${k}'`);
        if (!(Array.isArray(v.at) && v.at.length >= 1 && v.at.length <= 64 && v.at.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)))) bad('at must be 1 to 64 points [x, z]');
        if (v.from !== undefined && !(Number.isFinite(v.from) && v.from >= 0)) bad('from must be >= 0 seconds');
        return { at: v.at.map(p => p.slice()), from: v.from ?? 0 };
      },
    },
    sand: {
      type: 'object', default: {}, doc: "Wet sand under the water (daedala/solvers/wetsand, ported from Swash): the bed moves with the water (bed load, Meyer-Peter and Mueller over Shields' threshold for the grain, by the Exner equation; slopes past the angle of repose slump), water soaks into the sand and seeps out of it to and from a ground water table (a Boussinesq aquifer), and the sand's surface keeps its moisture, its film of water and the swash marks the up-rush leaves where it stops: { grain: 0.3 (mm), table: 'resting' (Swash's resting table behind the still waterline, from the sea's level or the water's), a level (m) or a layer's name, floor: '' (a layer of heights the bed may not be cut below: rock), conductivity: 5e-4 (m/s), aquifer: 3 (m), transport: 1, dry: 3600 (s: evaporation dries the surface by e), film: 6 (s) }. Writes height (the moved bed), moisture, film, marks, table, dryFor (s since water covered each cell) and erosion (ground removed, negative where laid down); detail.shallow.sand. {} is off.",
      check: (v, key, op, node) => {
        if (!Object.keys(v).length) return {};
        const bad = m => fail('setting_type', `sand ${m} (node '${node}').`, { node, op: op.name });
        for (const k of Object.keys(v)) if (!['grain', 'table', 'floor', 'conductivity', 'aquifer', 'transport', 'dry', 'film'].includes(k)) bad(`has no '${k}'`);
        const pos = (k, lo, hi) => { if (v[k] !== undefined && !(Number.isFinite(v[k]) && v[k] >= lo && v[k] <= hi)) bad(`${k} must be a number from ${lo} to ${hi}`); };
        pos('grain', 0.06, 8); pos('conductivity', 1e-7, 0.1); pos('aquifer', 0.1, 100); pos('transport', 0, 100); pos('dry', 1, 1e7); pos('film', 0.1, 1e4);
        if (v.table !== undefined && !(Number.isFinite(v.table) || typeof v.table === 'string')) bad("table must be 'resting', a level (m) or a layer's name");
        if (v.floor !== undefined && typeof v.floor !== 'string') bad("floor must be a layer's name");
        return { grain: v.grain ?? 0.3, table: v.table ?? 'resting', floor: v.floor ?? '', conductivity: v.conductivity ?? 5e-4, aquifer: v.aquifer ?? 3, transport: v.transport ?? 1, dry: v.dry ?? 3600, film: v.film ?? 6 };
      },
    },
    order: { type: 'enum', values: [1, 2], default: 2, doc: '2: second-order reconstruction and time steps (sharper waves and fronts, 5 GPU passes a substep). 1: the original first-order scheme (1 pass, smears waves).' },
    dispersion: {
      type: 'object', doc: "Order 2: Madsen and Sørensen's weakly dispersive (Boussinesq-type) terms, so a swell keeps its speed and shape in water up to about its own length deep and shoals as a wave rather than steepening at once into a bore, breaking where it should; where the surface rises faster than onset sqrt(g h) the water is breaking and the terms are let go (Kennedy et al. 2000), so the bore runs on as the shallow-water equations have it. { B: 1/15, onset: 0.65, min (m: still water shallower than this is left hydrostatic): 0.3, split: false (true: the dispersive correction once a frame over the frame's whole step instead of in every stage of every substep: a quarter of the solves or fewer, as accurate for swell; for pages), level (m: where the still water stands, which the terms' depth is taken from: the sea's own with a sea, else left out the mean surface of the starting water; give it for water that starts at two levels, as behind a dam, and for a run that starts dry) }. Over a level bed the correction makes no momentum, so a bore runs at the jump relation's speed; over a slope the terms' own change with the depth gives or takes a little. It solves a tridiagonal system along every row and every column. Left out: off (the shallow-water equations).",
      check: (v, key, op, node) => {
        const bad = m => fail('setting_type', `dispersion ${m} (node '${node}').`, { node, op: op.name });
        if (!v || typeof v !== 'object' || Array.isArray(v)) bad('must be an object: {} or { B, onset, min, split, level }');
        for (const k of Object.keys(v)) if (!['B', 'onset', 'min', 'split', 'level'].includes(k)) bad(`has no '${k}'`);
        if (v.split !== undefined && typeof v.split !== 'boolean') bad('split must be true or false');
        for (const k of ['B', 'onset', 'min']) if (v[k] !== undefined && !(Number.isFinite(v[k]) && v[k] >= 0)) bad(`${k} must be a number >= 0`);
        if (v.level !== undefined && !Number.isFinite(v.level)) bad('level must be a number (m)');
        return { ...v };
      },
    },
    limiter: { type: 'enum', values: ['minmod', 'mc'], doc: "Order 2's slope limiter: 'minmod' (left out: as before, and the cache key with it) or 'mc', the monotonized central limiter, which clips a smooth wave's crests and troughs far less at every substep: a swell run in from a rim keeps its height over hundreds of metres (a 30 s swell up a 1:100 slope: within 1.5 % of Green's law with mc, 5 % low with minmod at 7 substeps a frame)." },
    manning: { type: 'number', default: 0.03, min: 0, max: 1, doc: "Manning's roughness n in s/m^(1/3): 0 is frictionless, 0.03 a natural channel, 0.1 dense brush." },
    dry: { type: 'number', default: 1e-4, min: 1e-7, max: 0.1, doc: 'Depth in metres below which a cell holds no momentum. Larger stops thin sheets sooner and holds fronts back (2 mm, the original demo value, costs a dam-break front about 10%).' },
  },
  reads: ['field: height, water, u?, v?'], writes: ['field: water, u, v, speed, foam?', 'field (with sand): height (moved), moisture, film, marks, table, dryFor, erosion', 'field (with surf): surfFoam, bubbles, stirredSand, breaking, roller, rollerSpeed', 'points (with spill): P, dir, out, speed, depth, q, drop, cell', 'detail.shallow'],
  example: "g.shallow('flood', lake, { seconds: 5, manning: 0.03 })",
  pitfalls: [
    'The edges of the field are walls: water piles up against them.',
    'Thin fronts run behind the exact ones, more so with coarse cells: a dam break 1 m deep with dx 0.05 puts its 1 cm front at 5.08 m after 1 s instead of 5.32 m (order 1: 4.3 m). Use 10 or more cells across the depth scale you care about.',
    'Water thinner than dry (0.1 mm) carries no momentum, so very thin sheets stop.',
    'Speeds are capped at 22 m/s.',
    'detail.shallow.volume and volume0 (m^3) show the water kept: the scheme conserves it exactly apart from rounding, plus detail.shallow.inflow from sources, minus detail.shallow.drained (what held cells took out, m^3); drainRate is what they took in the last second (m^3/s: the outflow once the flow is steady).',
    'To reach a steady flow, run long enough for the water to travel the whole way and settle (minutes of simulated time for a garden stream).',
    "spill finds every brink, a cascade's every step included: pick the one you want by its attributes (drop > 0.3, or a region). Choose drop above the bed's fall from one cell to the next anywhere the water only runs down a slope (dx times the slope). A brink across the grid at an angle is a staircase of cells; their q * dx still add up to the flow.",
  ],
  cook: (ctx, [src], s) => cookShallow(ctx, src, s),
};

// The shallow op's run, shared with the rigid op's water (a field's shallow water moving its pieces): hooks.start(sim, { gpu,
// field, bed, dx, origin }) once the solver is made, hooks.frame(k, sim) after each frame's step (awaited). Returns the field
// as the shallow op does.
export async function cookShallow(ctx, src, s, hooks = null) {
  const g = src.clone();
  const [, f] = pickField(ctx, g, s.field);
  if (!f.layers.has('height')) ctx.fail('missing_layer', "shallow needs the field's 'height' layer (the ground).", { hint: `Layers here: ${[...f.layers.keys()].join(', ')}. Add it in g.heightfield(..., { layers: { height: ... } }).` });
  if (!f.layers.has('water')) f.addLayer('water');   // no water layer: the ground starts dry
  const [nx, nz] = f.dims, n = nx * nz, dx = f.dx, h0 = f.layer('water');
  // (what the field comes out with, the layers it has and the ones the run adds, one number a cell each: held to the node's
  // limits before anything is made or the GPU is asked for)
  const sandOn = Object.keys(s.sand).length > 0;
  const adds = ['u', 'v', 'speed', ...(Object.keys(s.foam).length ? ['foam'] : []), ...(s.record ? ['wetTime', 'runLength'] : []), ...(s.surf ? SURF_LAYERS : []), ...(sandOn ? ['moisture', 'film', 'marks', 'table', 'dryFor', 'erosion'] : [])].filter(k => !f.layers.has(k)).length;
  plannedFits(ctx.limits, { values: (f.layers.size + adds) * n }, `shallow (${f.layers.size + adds} layers of ${nx} x ${nz} cells)`);
  // (its own arrays, one number a cell each, counted with the node's memory as each is made)
  const mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'shallow'), cellArray = what => mem.alloc(Float32Array, n, what);
  // obstacles (buildings, walls, embankments): their height above the ground is added to the bed, so the water goes round
  // them and piles against them (a cell's obstacle should be the most that stands on it: a thin wall still blocks)
  let bed = f.layer('height');
  if (s.obstacles) {
    if (!f.layers.has(s.obstacles)) ctx.fail('missing_layer', `obstacles names the layer '${s.obstacles}', which the field does not have.`, { hint: `Layers here: ${[...f.layers.keys()].join(', ')}.` });
    const ob = f.layer(s.obstacles), raised = cellArray('the bed with its obstacles'); for (let i = 0; i < n; i++) raised[i] = bed[i] + Math.max(0, ob[i]); bed = raised;
    for (let i = 0; i < n; i++) if (ob[i] > 0 && h0[i] > 0) ctx.fail('water_in_obstacle', `Cell ${i} has water (${h0[i]} m) inside an obstacle.`, { hint: 'Start the water outside the obstacles.' });
  }
  const u0 = f.layers.get('u'), v0 = f.layers.get('v');
  let hmax = 0, vol0 = 0, bmin = Infinity, bmax = -Infinity, umax = 0;
  // the sea's highest level (tide and waves) sets how deep the water can get, for the time step
  const seaTop = s.sea.layer ? s.sea.level + (s.sea.tide ? s.sea.tide[0] / 2 : 0) + (s.sea.waves ? 0.12 * (s.sea.waves.wind ?? 8) ** 2 / G + (s.sea.waves.swell?.[0] ?? 0) : 0) + (s.sea.swell?.height ?? 0) : -Infinity;
  for (let i = 0; i < n; i++) {
    if (h0[i] < 0) ctx.fail('setting_range', `The water layer is negative (${h0[i]}) at cell ${i}.`, { hint: "Clamp it: water: 'max(level - height, 0)'." });
    hmax = Math.max(hmax, h0[i]); vol0 += h0[i]; bmin = Math.min(bmin, bed[i]); bmax = Math.max(bmax, bed[i]);
    if (u0 || v0) umax = Math.max(umax, Math.hypot(u0?.[i] ?? 0, v0?.[i] ?? 0));
  }
  vol0 *= dx * dx;
  if (s.sea.layer) hmax = Math.max(hmax, seaTop - bmin);
  // fastest signal: a dam-break front moves at 2 sqrt(g h); falling down the ground adds sqrt(2 g drop); the solver caps speed
  const c = Math.max(Math.min(2 * Math.sqrt(G * hmax) + Math.sqrt(2 * G * (bmax - bmin)) + umax, VMAX + Math.sqrt(G * (hmax + bmax - bmin))), 1e-6);
  // per axis: the four faces together keep depths positive (first order: sum under 1; second order: sum under 1/2)
  const limit = s.order === 2 ? 0.25 : 0.4;
  let sub = s.substeps;
  const even = s.order === 1;
  if (sub === 0) {
    // (no more than a person may give: cells far finer than the drop or the depth would ask for billions a frame)
    const need = Math.ceil(c / (limit * dx * s.fps));
    if (!(need <= SUBSTEPS_MAX)) ctx.fail('too_big', `shallow would need ${Number.isFinite(need) ? need : 'endless'} substeps a frame at fps ${s.fps} for cells of ${dx} m (water ${+hmax.toPrecision(4)} m deep, ground falling ${+(bmax - bmin).toPrecision(4)} m: it could move ${+c.toPrecision(4)} m/s), more than the ${SUBSTEPS_MAX} a frame may have.`, { hint: 'Larger cells (dx), a higher fps, or ground and water with a smaller drop and depth.', details: { substepsNeeded: Number.isFinite(need) ? need : null, waveSpeed: Number.isFinite(c) ? +c.toPrecision(4) : null } });
    sub = Math.max(even ? 2 : 1, need); if (even) sub += sub % 2;
  }
  else if (even && sub % 2) ctx.fail('setting_range', `with order 1, substeps must be even (the solver alternates two buffers), got ${sub}.`, { hint: `Use ${sub + 1}, or 0 to choose automatically.` });
  const courant = c / (s.fps * sub * dx);
  if (courant > limit + 1e-9) {
    const need = Math.ceil(c / (limit * dx * s.fps));
    const needed = even ? need + (need % 2) : need;
    ctx.fail('unstable_settings', `The time step is too long for dx = ${dx}: water could move ${courant.toFixed(2)} of a cell per substep (limit ${limit} at order ${s.order}).`, { hint: `Use substeps >= ${needed} at fps ${s.fps}, or 0 to choose automatically.`, details: { courant: +courant.toFixed(3), waveSpeed: +c.toFixed(2), substepsNeeded: needed } });
  }

  const steps = Math.round(s.seconds * s.fps);
  // the wet sand's own substeps a frame (wetsand.js sandSubsteps: its bed's and its ground water's explicit diffusion), each a
  // few passes over every cell, counted with the solver's: a fine grid asks for them as 1 / dx^2
  let sandSub = { bed: 0, ground: 0 };
  if (sandOn) {
    const { sandSubsteps } = await import('../solvers/wetsand.js');
    sandSub = sandSubsteps({ dt: 1 / s.fps, dx, conductivity: s.sand.conductivity, aquifer: s.sand.aquifer });
  }
  // the work, before anything else is done or the GPU is asked for (shallowWork; with sand, its substeps too); and the cells
  // its sources look at, every cell for each source, however short the run
  const work = shallowWork(n, steps, sub + sandSub.bed + sandSub.ground);
  plannedWork(ctx.limits, 'shallow', work.units, { where: 'shallow', product: work.product, ask: 'Fewer seconds or frames per second, fewer substeps (or a larger dx, which needs fewer), or a smaller field' });
  // (the bed's substeps follow the cells and the frame alone; the ground water's its conductivity and thickness too)
  for (const [k, what, hint] of [['bed', "its bed's", 'Larger cells (dx), or a higher fps.'], ['ground', "its ground water's", 'Larger cells (dx), a higher fps, or a lower sand.conductivity or aquifer.']]) if (sandSub[k] > SUBSTEPS_MAX) ctx.fail('too_big', `shallow's sand would need ${sandSub[k]} of ${what} substeps a frame at fps ${s.fps} for cells of ${dx} m, more than the ${SUBSTEPS_MAX} a frame may have.`, { hint });
  plannedWork(ctx.limits, 'sourceCells', s.sources.length * n, { where: 'shallow', product: `cells looked at for its sources (${s.sources.length} sources x ${n} cells)`, ask: 'Fewer sources, or a smaller field' });
  // gauges: each inside the field (the solver would read the nearest edge cell for one outside it)
  if (s.gauges) for (const [x, z] of s.gauges.at) if (!(x >= f.origin[0] && x <= f.origin[0] + nx * dx && z >= f.origin[2] && z <= f.origin[2] + nz * dx)) ctx.fail('setting_range', `The gauge at (${x}, ${z}) lies outside the field (x from ${f.origin[0]} to ${f.origin[0] + nx * dx}, z from ${f.origin[2]} to ${f.origin[2] + nz * dx}).`, { hint: 'Put every gauge on the field.' });
  // (and the list of a source's cells, at most every cell, one at a time)
  if (s.sources.length) mem.reserve(2 * n, "a source's cells (a plain list)");
  // sources: each one's flow spread evenly over the cells whose centres lie in its disc
  const cx = i => f.origin[0] + ((i % nx) + 0.5) * dx, cz = i => f.origin[2] + (Math.floor(i / nx) + 0.5) * dx;
  let source = null;
  for (const e of s.sources) {
    const cells = [];
    for (let i = 0; i < n; i++) if (Math.hypot(cx(i) - e.at[0], cz(i) - e.at[1]) <= e.radius) cells.push(i);
    if (!cells.length) ctx.fail('setting_range', `The source at (${e.at.join(', ')}) with radius ${e.radius} covers no cell centre of the field.`, { hint: `Cells are ${dx} m; use a radius of at least ${(dx * 0.75).toFixed(3)} and a centre inside the field.` });
    source ??= cellArray('the sources and rain, per cell');
    for (const i of cells) source[i] += e.flow / (cells.length * dx * dx);
  }
  // rain: mm per hour over every cell, times the rain layer if there is one
  let rainTotal = 0;
  if (s.rain > 0) {
    const rate = s.rain / 1000 / 3600, mult = s.rainLayer ? (f.layers.has(s.rainLayer) ? f.layer(s.rainLayer) : ctx.fail('missing_layer', `rainLayer names '${s.rainLayer}', which the field does not have.`, { hint: `Layers here: ${[...f.layers.keys()].join(', ')}.` })) : null;
    source ??= cellArray('the sources and rain, per cell');
    for (let i = 0; i < n; i++) { const r = rate * (mult ? Math.max(mult[i], 0) : 1); source[i] += r; rainTotal += r * dx * dx; }
  }
  // held cells: their depth is kept at level - ground; drains are held empty
  let hold = null, heldCells = 0;
  const layerOf = (what, name) => f.layers.has(name) ? f.layer(name) : ctx.fail('missing_layer', `${what} names the layer '${name}', which the field does not have.`, { hint: `Layers here: ${[...f.layers.keys()].join(', ')}.` });
  if (s.hold.layer) {
    const m = layerOf('hold', s.hold.layer);
    hold = cellArray('the held cells').fill(-1);
    for (let i = 0; i < n; i++) if (m[i] > 0.5) { hold[i] = Math.max(s.hold.level - bed[i], 0); heldCells++; }
  }
  if (s.drain.layer) {
    const m = layerOf('drain', s.drain.layer);
    hold ??= cellArray('the held cells').fill(-1);
    for (let i = 0; i < n; i++) if (m[i] > 0.5) { if (hold[i] < 0) heldCells++; hold[i] = 0; }
  }
  // the sea: its band, its level over time (the tide), and its waves (an ocean, sampled in the solver on the GPU)
  let sea = null, seaLevelAt = null, seaCells = 0;
  if (s.sea.layer) {
    const wgt = layerOf('sea', s.sea.layer), weight = cellArray("the sea's weights");
    for (let i = 0; i < n; i++) { weight[i] = Math.min(1, Math.max(0, wgt[i])); if (weight[i] > 0) seaCells++; }
    if (!seaCells) ctx.fail('setting_range', `The sea layer '${s.sea.layer}' weights no cell.`, { hint: 'Give the band along the open edges a weight of 1, fading inward.' });
    seaLevelAt = t => s.sea.level + (s.sea.tide ? s.sea.tide[0] / 2 * Math.sin(2 * Math.PI * (t + s.sea.phase) / s.sea.tide[1]) : 0);
    sea = { weight, mean: seaLevelAt(0), rate: s.sea.rate };
    if (s.sea.waves) {
      const { createOcean } = await import('../solvers/ocean.js'), { vec2: v2, sqrt: sq, max: mx } = await import('three/tsl'), W = s.sea.waves, deg = Math.PI / 180;
      const ocean = createOcean({ wind: W.wind ?? 8, heading: (W.heading ?? 0) * deg, fetch: W.fetch ?? 20000, swell: W.swell ? { height: W.swell[0], period: W.swell[1], heading: W.swell[2] * deg } : undefined, seed: W.seed ?? 1, choppiness: 0 });
      const dir = [Math.cos((W.heading ?? 0) * deg), Math.sin((W.heading ?? 0) * deg)];
      sea.level = (xz, t) => ocean.tsl.height(xz, t);
      // a wave coming in: shallow-water theory's flow under its crest, u = eta sqrt(g / h), along its heading
      sea.velocity = (xz, t, hT) => { const e = ocean.tsl.height(xz, t), u = e.mul(sq(mx(hT, 0.05).reciprocal().mul(G))); return v2(u.mul(dir[0]), u.mul(dir[1])); };
      sea.stats = ocean.stats;
    }
    if (s.sea.swell) {
      // Swash's swell at the rim (solvers/swell.js), forced only where the bed lies below the sea's level; its depth there
      // is the band's mean depth at mean level, weighted by the band, unless given
      const { createSwell } = await import('../solvers/swell.js'), W = s.sea.swell, deg = Math.PI / 180;
      let dsum = 0, wsum = 0; for (let i = 0; i < n; i++) if (weight[i] > 0 && sea.mean > bed[i]) { dsum += weight[i] * (sea.mean - bed[i]); wsum += weight[i]; }
      const depth = W.depth ?? (wsum > 0 ? dsum / wsum : 0);
      if (!(depth > 0)) ctx.fail('setting_range', `sea swell: the band '${s.sea.layer}' holds no water, so the swell has no depth at the rim.`, { hint: 'Give swell a depth (m), or a band over the sea.' });
      const swell = createSwell({ height: W.height, period: W.period, heading: W.heading * deg, normal: (W.normal ?? W.heading) * deg, regular: W.regular, crossing: W.crossing === undefined ? undefined : W.crossing * deg, spreading: W.spreading, peakedness: W.peakedness, youngPeak: W.youngPeak, depth });
      const ramp = W.ramp ?? 2 * W.period;   // (chosen: two periods from calm)
      swell.setGain(ramp > 0 ? 0 : 1);
      const lv = sea.level, vel = sea.velocity;
      sea.level = lv ? (xz, t) => lv(xz, t).add(swell.tsl.level(xz, t)) : (xz, t) => swell.tsl.level(xz, t);
      sea.velocity = vel ? (xz, t, hT) => vel(xz, t, hT).add(swell.tsl.velocity(xz, t)) : (xz, t) => swell.tsl.velocity(xz, t);
      sea.seaOnly = true;
      sea.swell = { model: swell, ramp };
    }
  }
  // wet sand (sand): where its ground water starts (Swash's resting table behind the still waterline, a level, or a layer; never
  // above the sand: under water the sand is saturated to its surface) and
  // the floor the bed may not be cut below (a layer, and every obstacle: rock and walls do not wear)
  let sandIn = null;
  if (sandOn) {
    const { restingTable } = await import('../solvers/wetsand.js');
    const table = cellArray('the starting ground water'), floor = cellArray("the sand's floor").fill(-1e9);
    if (typeof s.sand.table === 'string' && s.sand.table !== 'resting') { const t = layerOf('sand.table', s.sand.table); for (let i = 0; i < n; i++) table[i] = Math.min(t[i], bed[i]); }
    else if (Number.isFinite(s.sand.table)) { for (let i = 0; i < n; i++) table[i] = Math.min(s.sand.table, bed[i]); }
    else {
      // the still water's level: the sea's, else the wet cells' median surface; inland: each cell's distance from it (a
      // chamfer distance over the grid from the cells under water at the start)
      const wet = []; for (let i = 0; i < n; i++) if (h0[i] > 1e-3) wet.push(bed[i] + h0[i]);
      if (!s.sea.layer && !wet.length) ctx.fail('setting_range', "sand's table 'resting' needs water to start from (a sea, or water in the field), and there is none.", { hint: 'Give sand.table as a level (m) or a layer.' });
      const level = s.sea.layer ? s.sea.level : wet.sort((a, b) => a - b)[wet.length >> 1];
      const dist = cellArray('the distance inland'); for (let i = 0; i < n; i++) dist[i] = (h0[i] > 1e-3 || bed[i] < level) ? 0 : 1e9;
      const c1 = dx, c2 = dx * Math.SQRT2;
      for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) { const i = z * nx + x; let v = dist[i]; if (x > 0) v = Math.min(v, dist[i - 1] + c1); if (z > 0) { v = Math.min(v, dist[i - nx] + c1); if (x > 0) v = Math.min(v, dist[i - nx - 1] + c2); if (x < nx - 1) v = Math.min(v, dist[i - nx + 1] + c2); } dist[i] = v; }
      for (let z = nz - 1; z >= 0; z--) for (let x = nx - 1; x >= 0; x--) { const i = z * nx + x; let v = dist[i]; if (x < nx - 1) v = Math.min(v, dist[i + 1] + c1); if (z < nz - 1) { v = Math.min(v, dist[i + nx] + c1); if (x < nx - 1) v = Math.min(v, dist[i + nx + 1] + c2); if (x > 0) v = Math.min(v, dist[i + nx - 1] + c2); } dist[i] = v; }
      for (let i = 0; i < n; i++) table[i] = Math.min(restingTable(level, dist[i]), bed[i]);
    }
    if (s.sand.floor) { const fl = layerOf('sand.floor', s.sand.floor); for (let i = 0; i < n; i++) floor[i] = fl[i]; }
    if (s.obstacles) { const ob = f.layer(s.obstacles); for (let i = 0; i < n; i++) if (ob[i] > 0) floor[i] = bed[i]; }
    sandIn = { table, floor };
  }
  if (s.dispersion && s.order === 2 && s.dispersion.level !== undefined && s.sea.layer) ctx.fail('setting_range', "dispersion's level is for a run without a sea: with one the still water stands at sea.level.", { hint: 'Leave dispersion.level out.' });
  if (s.dispersion && s.order === 2 && s.dispersion.level === undefined && !s.sea.layer && !h0.some(v => v > 0)) ctx.fail('setting_range', 'dispersion needs the level the still water stands at, and there is no sea and no water to start from.', { hint: 'Give dispersion.level (m).' });
  let h = h0, hu = null, hv = null, foam = null, drained = 0, drainedBefore = null, recorded = null, sandOut = null, sandWater = null, surfRead = null, gaugeRead = null;
  const foamOn = Object.keys(s.foam).length > 0;
  if (steps > 0) {
    // (the solver's buffers, the arrays three.js keeps of them and what is read back, counted with the rest of the node's
    // memory before the GPU is asked for: sweBuffers)
    for (const [v, what] of sweBuffers(n, { order: s.order, record: s.record, sea: !!sea, surf: s.surf || false, dispersion: s.dispersion ?? null, dx, nx, nz })) mem.reserve(v, `the shallow-water solver's ${what} (${nx} x ${nz} cells)`);
    // (the gauges' records: two values a frame each, on the GPU, in three.js's array and read back, sorted into two arrays)
    if (s.gauges) mem.reserve(8 * steps * s.gauges.at.length, `the gauges' records (${s.gauges.at.length} gauges, ${steps} frames)`);
    const gpu = await ctx.gpu();
    const { createSWE } = await import('../solvers/swe.js');
    const q = k => { if (!(u0 || v0)) return null; const a = cellArray('the starting momentum'); for (let i = 0; i < n; i++) a[i] = (k === 0 ? u0?.[i] ?? 0 : v0?.[i] ?? 0) * h0[i]; return a; };
    const sim = createSWE(gpu.renderer, { nx, nz, dx, bed, water: h0, hu: q(0), hv: q(1), manning: s.manning, dry: s.dry, order: s.order, limiter: s.limiter, ...(s.dispersion ? { dispersion: s.dispersion } : {}), source, hold, record: s.record, sea, origin: [f.origin[0], f.origin[2]], ...(s.surf ? { surf: s.surf } : {}), ...(s.gauges ? { gauges: s.gauges.at, gaugeFrames: steps } : {}), foam: foamOn ? s.foam : null });
    // wet sand (sand): on the solver's own bed and water (wetsand.js moves both), its foam for the swash marks
    let sand = null;
    if (sandIn) {
      for (const [v, what] of [[4 * n, 'surface'], [2 * n, 'ground water'], [2 * n, 'bed load'], [2 * n, "faces' fluxes"], [n, "cells' shares"], [n, "water's new depths"], [n, 'floor'], [4 * n, 'texture']]) mem.reserve(2 * v, `the wet sand's ${what} (${nx} x ${nz} cells)`);
      for (const [v, what] of [[4 * n, 'surface read back'], [n, 'table read back'], [n, 'bed read back'], [2 * n, 'bed load read back'], [5 * n, 'layers sorted from them']]) mem.reserve(v, `the wet sand's ${what}`);
      const { createWetSand } = await import('../solvers/wetsand.js'), { float: fl, max: mx, select: sel } = await import('three/tsl');
      const foamOf = sim.surf?.buffer ? (i => sim.surf.buffer.element(i).x.mul(0.5)) : foamOn ? (i => { const w = sim.watA.element(i); return sel(w.x.greaterThan(sim.U.dry), w.w.div(mx(w.x, 1e-6)), fl(0)); }) : null;
      sand = createWetSand(gpu.renderer, { sim, origin: [f.origin[0], f.origin[2]], table: sandIn.table, floor: sandIn.floor, grain: s.sand.grain / 1000, conductivity: s.sand.conductivity, aquifer: s.sand.aquifer, transport: s.sand.transport, dry: s.sand.dry, film: s.sand.film, foam: foamOf });
      let base = Infinity; for (const v of sandIn.table) base = Math.min(base, v);
      sandWater = { start: { ...(await sand.totals(base)), base } };
    }
    await trapGpuErrors(gpu, 'the shallow-water solver', async () => {
      if (hooks?.start) await hooks.start(sim, { gpu, field: f, bed, dx, origin: [f.origin[0], f.origin[2]], substeps: sub });
      // (the run waits for the GPU every 30 frames, and sooner when the substeps queued for it add up)
      let queued = 0;
      for (let k = 0; k < steps; k++) {
        if (hold && k === steps - s.fps) drainedBefore = await sim.drainedTotal();   // one second before the end
        if (sea) sim.U.seaLevel.value = seaLevelAt(k / s.fps);
        if (sea?.swell) sea.swell.model.setGain(sea.swell.ramp > 0 ? Math.min(1, (k + 1) / s.fps / sea.swell.ramp) : 1);
        sim.step(1 / s.fps, sub);
        if (sand) sand.step(1 / s.fps);
        if (hooks?.frame) await hooks.frame(k, sim);
        queued += sub + sandSub.bed + sandSub.ground;
        if (k % 30 === 29 || queued >= SETTLE_SUBSTEPS) { await settle(gpu); queued = 0; }
      }
      ({ h, hu, hv, foam = null } = await sim.readback());
      if (hold) drained = await sim.drainedTotal();
      if (s.record) recorded = await sim.readRecord();
      if (s.surf) surfRead = await sim.surf.read();
      if (s.gauges) gaugeRead = await sim.readGauges();
      if (sand) { sandOut = await sand.readback(); sandWater.end = await sand.totals(sandWater.start.base); sandOut.thetaC = sand.shields.critical; }
    });
  }
  const u = cellArray('the u layer'), v = cellArray('the v layer'), speed = cellArray('the speed layer');
  let vol = 0;
  for (let i = 0; i < n; i++) {
    vol += h[i];
    if (hu && h[i] > s.dry) { u[i] = hu[i] / h[i]; v[i] = hv[i] / h[i]; }
    else if (!hu) { u[i] = u0?.[i] ?? 0; v[i] = v0?.[i] ?? 0; }
    speed[i] = Math.hypot(u[i], v[i]);
    if (!Number.isFinite(h[i]) || !Number.isFinite(speed[i])) ctx.fail('sim_diverged', `The water became ${h[i]} at cell ${i}.`, { hint: 'Use more substeps (or 0 for automatic).' });
  }
  { const w = cellArray('the water layer'); w.set(h); f.setLayer('water', w); }
  f.setLayer('u', u); f.setLayer('v', v); f.setLayer('speed', speed);
  if (foamOn) f.setLayer('foam', foam ?? cellArray('the foam layer'));
  if (s.surf) {
    const from = { surfFoam: 'foam', bubbles: 'bubbles', stirredSand: 'sand', breaking: 'breaking', roller: 'roller', rollerSpeed: 'rollerSpeed' };
    for (const k of SURF_LAYERS) { const a = cellArray(`the ${k} layer`); if (surfRead) a.set(surfRead[from[k]]); f.setLayer(k, a); }
  }
  if (s.record) { f.setLayer('wetTime', recorded?.wet ?? cellArray('the wetTime layer')); f.setLayer('runLength', recorded?.run ?? cellArray('the runLength layer')); }
  let sandDetail = null;
  if (sandOn) {
    // the moved bed (the obstacles taken off again), what moved, and the sand's own layers
    const ground = f.layer('height'), moved = cellArray('the height layer'), erosion = cellArray('the erosion layer');
    let eroded = 0, laid = 0, before = 0, after = 0;
    const ob = s.obstacles ? f.layer(s.obstacles) : null;
    for (let i = 0; i < n; i++) {
      const b = sandOut ? sandOut.bed[i] - (ob ? Math.max(0, ob[i]) : 0) : ground[i];
      moved[i] = b; erosion[i] = ground[i] - b; if (erosion[i] > 0) eroded += erosion[i]; else laid -= erosion[i];
      before += ground[i]; after += b;
      if (!Number.isFinite(b)) ctx.fail('sim_diverged', `The sand's bed became ${b} at cell ${i}.`, { hint: 'Use more frames a second (fps), or lower sand.transport.' });
      if (sandOut && !Number.isFinite(sandOut.table[i])) ctx.fail('sim_diverged', `The sand's ground water became ${sandOut.table[i]} at cell ${i}.`, { hint: 'Use more frames a second (fps), or a lower sand.conductivity.' });
    }
    const layer = (k, what) => { const a = cellArray(`the ${what} layer`); if (sandOut) a.set(sandOut[k]); return a; };
    f.setLayer('height', moved); f.setLayer('erosion', erosion);
    f.setLayer('moisture', layer('moisture', 'moisture')); f.setLayer('film', layer('film', 'film')); f.setLayer('marks', layer('marks', 'marks'));
    f.setLayer('table', sandOut ? layer('table', 'table') : (() => { const a = cellArray('the table layer'); a.set(sandIn.table); return a; })()); f.setLayer('dryFor', layer('since', 'dryFor'));
    const cellA = dx * dx;
    sandDetail = { grain: s.sand.grain, shields: sandOut?.thetaC ?? null, eroded: eroded * cellA, deposited: laid * cellA, volume0: before * cellA, volume: after * cellA,
      water: sandWater?.end ? { surface0: sandWater.start.surface, surface: sandWater.end.surface, ground0: sandWater.start.ground, ground: sandWater.end.ground } : null };
  }
  let spilled = null;
  if (s.spill.drop) {
    if (g.pointCount > 0) ctx.fail('setting_range', 'spill adds points to the result, but the input already has points.', { hint: 'Blast the points first (or sample the field), or take the spill from a field without points.' });
    const { spillPoints } = await import('../solvers/swe.js');
    // (over the bed as the water last saw it: with sand, the one it moved, obstacles and all)
    spilled = spillPoints({ nx, nz, dx, origin: [f.origin[0], f.origin[2]], bed: sandOut ? sandOut.bed : bed, h, u, v, drop: s.spill.drop, depth: s.spill.depth, brink: s.spill.brink, mem });
    // (the points it adds, fourteen numbers each, held with the field's layers to the node's limits before they are made)
    let held = 14 * spilled.points.length;
    for (const t of [g.verts, g.prims]) for (const a of t.map.values()) held += a.data.length;
    for (const fl of g.fields.values()) { if (!fl.layers.size) held += fl.count ?? 0; for (const d of fl.layers.values()) held += d.length; }
    plannedFits(ctx.limits, { points: spilled.points.length, values: held }, `shallow (its field and ${spilled.points.length} spill points)`);
    const m = spilled.points.length, P = new Float32Array(m * 3), dir = new Float32Array(m * 3), out = new Float32Array(m * 3), attr = k => Float32Array.from(spilled.points, q => q[k]);
    spilled.points.forEach((q, k) => { P.set([q.x, q.y, q.z], k * 3); dir.set([q.dir[0], 0, q.dir[1]], k * 3); out.set([q.out[0], 0, q.out[1]], k * 3); });
    g.points.count = m; g.points.set('P', 'f32', 3, P); g.points.set('dir', 'f32', 3, dir); g.points.set('out', 'f32', 3, out);
    for (const k of ['speed', 'depth', 'q', 'drop', 'cell']) g.points.set(k, 'f32', 1, attr(k));
  }
  g.detail.shallow = { seconds: steps / s.fps, fps: s.fps, order: s.order, substeps: sub, inflow: (s.sources.reduce((t, e) => t + e.flow, 0) + rainTotal) * steps / s.fps, rainInflow: rainTotal, held: hold ? heldCells : 0, courant: +courant.toFixed(4), waveSpeedBound: +c.toFixed(3), manning: s.manning, volume0: vol0, volume: vol * dx * dx, ...(hold ? { drained, drainRate: drainedBefore === null ? null : drained - drainedBefore } : {}) };
  if (s.obstacles) { const ob = f.layer(s.obstacles); let wetOb = 0, cells = 0; for (let i = 0; i < n; i++) if (ob[i] > 0) { cells++; if (h[i] > 1e-3) wetOb++; } g.detail.shallow.obstacleCells = cells; g.detail.shallow.obstacleWet = wetOb; }
  if (spilled) g.detail.shallow.spill = { points: spilled.points.length, flow: spilled.flow };
  if (sea) g.detail.shallow.sea = { cells: seaCells, levelEnd: seaLevelAt(steps / s.fps), ...(sea.stats ? { Hs: sea.stats.Hs, Tp: sea.stats.Tp } : {}), ...(sea.swell ? { swell: { ...sea.swell.model.stats, ramp: sea.swell.ramp } } : {}) };
  if (s.gauges) g.detail.shallow.gauges = s.gauges.at.map((at, q) => ({ at, from: s.gauges.from, ...gaugeStats(gaugeRead?.[q], s.fps, s.gauges.from, s.dry) }));
  if (s.surf) {
    const fr = surfRead?.fronts ?? [], strong = fr.filter(q => q.strength > 0.5);
    let foamMax = 0, rollerMax = 0; if (surfRead) for (let i = 0; i < n; i++) { foamMax = Math.max(foamMax, surfRead.foam[i]); rollerMax = Math.max(rollerMax, surfRead.roller[i]); }
    g.detail.shallow.surf = { block: surfBlock(dx, s.surf.scale ?? 1), fronts: fr.length, rollers: strong.length, foamMax: +foamMax.toFixed(4), rollerMax: +rollerMax.toFixed(4), frontList: fr.slice(0, 64).map(q => ({ x: +(f.origin[0] + q.x * dx).toFixed(3), z: +(f.origin[2] + q.z * dx).toFixed(3), height: +q.height.toFixed(4), speed: +q.speed.toFixed(4), strength: +q.strength.toFixed(4), heading: +(q.angle * 180 / Math.PI).toFixed(2) })) };
  }
  if (sandDetail) g.detail.shallow.sand = sandDetail;
  return g;
}

export default [shallow];
