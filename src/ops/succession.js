// succession: ecology after a fire (src/solvers/succession.js): plants competing, spreading and growing over simulated years
// on burned ground, from the stand that was there before. Outputs the plants alive at one year, or the snags.
import { Geometry } from '../geo/geometry.js';
import { fail } from '../errors.js';
import { pickField, sampler } from './code.js';
import { createSuccession, kernelOf, resolveSpecies, SPECIES_ORDER, SPECIES_PARAMS, ORIGINS } from '../solvers/succession.js';
import { plannedFits, plannedWork } from '../geo/limits.js';

const REGIONS = ['all', 'burned', 'severe', 'unburned'];
const NB = 9;   // the light's height bands (src/solvers/succession.js)
// the most species a run may override or add (each new one like an existing one): every species has its own tables, seed
// grids and histories, and each is looked up among the others as the list is made
const MAX_SPECIES = 4096;

// What the model holds while it runs, array by array, in values (src/solvers/succession.js createSuccession, its years and
// atArrays), its grids worked out as it works them out: the model's patches (cells of max(dx, the field's cell)); the herb
// clumps, as coarse as it takes for every herb and fungus to fit a third of maxPlants; the seedlings' sites, as coarse as
// it takes for two a site to fit what is left (woodyCap). Per patch: its environment and indices, moisture's two effects
// and the cover for each species, the light's bands and their sums and four working layers, four layers for each herb (and
// two more at the start and each year), a seed bank for each species that keeps one; per site and species each year's
// young (Int32) and how many are there (a byte); the herbs' cover, height and vigor by clump, every year; the woody plants'
// height, stems and vigor every year each lives, in plain arrays and then typed ones, and the lists of those alive; the
// plants at one year (twelve and a half values each). The woody plants alive at once are at most woodyCap, and at most the
// stand's survivors and two a site of each species; the plants, those and every herb and fungus clump. Per species: the
// light response's table; for those whose seed flies (an exp or 2Dt kernel), the kernel's spectrum on the seed grid's
// transform (M x M, Float64, as the model works it out), with one imaginary part and the rain's four transforms while they
// are made; for those and the serotinous, five seed grids (two years' crops, the fire's two, the rain); and every year the
// cover in each region (plain arrays), the year's sprouts, deaths and seed (some forty values a species) and the cover
// history's copy. (The records ever made, past those alive at once, the snags and morels, the pools build() makes of them
// and the lists read out of them are counted by the model as it makes them: createSuccession's mem.)
// Returns { arrays: [[values, what]...], plants: the most plants alive at once }.
function successionArrays(f, s, species, standN) {
  const [nx, nz] = f.dims, P = Math.max(s.dx, f.dx), W = nx * f.dx, D = nz * f.dx;
  const npx = Math.max(1, Math.ceil(W / P - 1e-9)), npz = Math.max(1, Math.ceil(D / P - 1e-9)), NP = npx * npz;
  const NS = species.length, NH = species.filter(sp => sp.form === 'herb').length, NF = species.filter(sp => sp.form === 'fungus').length, banks = species.filter(sp => sp.seedBank > 0).length;
  const grid = q => Math.ceil(npx / q) * Math.ceil(npz / q), most = Math.max(npx, npz);
  let q = 1; while ((NH + NF) * grid(q) > 0.35 * s.maxPlants && q < most) q++;
  const NCL = grid(q), woodyCap = Math.max(0, s.maxPlants - (NH + NF) * NCL);
  let qw = 1; while (2 * grid(qw) > woodyCap && qw < most) qw++;
  const NW = grid(qw), live = Math.min(woodyCap, standN + 2 * NW * NS), plants = Math.min(s.maxPlants, live + (NH + NF) * NCL), out = [];
  for (const what of ['severity', 'wetness', 'area', 'clump', 'site', 'stand cell', 'canopy', 'bare ground', 'nitrogen', 'low cover', 'herb total', 'free room', 'light at the ground']) out.push([NP, `patches' ${what}`]);
  out.push([NP / 4, "patches' regions"]);
  for (const what of ['moisture', 'growth by moisture', 'cover']) out.push([NS * NP, `${what} by species and patch`]);
  for (const what of ['leaf area', 'smoothed leaf area', 'working leaf area', 'occupancy']) out.push([NB * NP, `${what} by band and patch`]);
  out.push([(NB + 1) * NP, 'leaf area above each band']);
  for (let k = 0; k < 6 * NH; k++) out.push([NP, 'a herb layer']);
  for (let k = 0; k < banks; k++) out.push([NP, 'a seed bank']);
  out.push([NW * NS, "each year's young by site and species"], [NW * NS / 4, "each year's count by site and species"]);
  for (let y = 0; y <= s.years; y++) out.push([3 * NH * NCL, "a year's herb cover by clump"]);
  for (let y = 0; y <= s.years; y++) out.push([6 * live, "a year's woody sizes (plain arrays)"]);
  for (let k = 0; k < 3; k++) out.push([live * (s.years + 1), "the woody plants' sizes over the years"]);
  out.push([4 * live, 'lists of the woody plants alive (plain arrays)'], [12.5 * plants, 'the plants at one year']);
  // per species
  const flying = species.filter(sp => (sp.form === 'tree' || sp.form === 'shrub') && (sp.dispersal?.kernel === 'exp' || sp.dispersal?.kernel === '2dt'));
  const flies = new Set(flying), seeded = flying.length + species.filter(sp => !flies.has(sp) && sp.serotiny > 0 && sp.serotinousSeeds > 0).length;
  const SC = Math.max(4, 2 * P, Math.max(W, D) / 100), gx = Math.ceil(W / SC), gz = Math.ceil(D / SC), GN = Math.max(gx, gz);
  let M = 8;
  if (flying.length) {
    let Kc = -Infinity;
    for (const sp of flying) Kc = Math.max(Kc, Math.ceil(kernelOf(sp.dispersal).radius(0.975) / SC));
    while (M < GN + 2 * Kc && M < 256) M *= 2;
    for (const sp of flying) out.push([2 * M * M, `seed kernel spectrum for ${sp.name} (${M} x ${M})`]);
    out.push([2 * M * M, 'seed kernel imaginary part, while each is made'], [8 * M * M + 6 * M, 'seed rain transforms']);
  }
  out.push([1026 * NS, 'light response tables, one a species'], [5 * seeded * gx * gz, `seed grids (five of ${gx} x ${gz} for each of ${seeded} species)`]);
  out.push([8 * NS * (s.years + 1), 'cover by species and region, every year (plain arrays)'], [40 * NS * s.years, 'sprouts, deaths and seed by species, every year (plain arrays)'], [4 * (NS + 1) * (s.years + 1), 'cover history, copied']);
  // (and its work a year: WORK_LIMITS.succession: each patch for each species, and for each pair of them (a species' seedlings
  // look at the others' records in their sites; measured), eight a plant alive, and each flying species' seed rain transforms)
  const perYear = NP * (NS + 16 + NS * NS / 8) + 8 * plants + (flying.length ? flying.length * 4 * M * M * Math.log2(M) : 0);
  return { arrays: out, plants, work: { perYear, NP, NS } };
}
const round = x => +(+x).toPrecision(4);

const succession = {
  name: 'succession', version: 1, category: 'simulate',
  summary: "Ecology after a fire: life returning to burned ground, year by year, from an individual-based forest-and-understory model (gap-model style). From the fire's severity and the stand before it, decides what burned and what survived; then fireweed blows in onto the ash, grasses resprout, lupine and snowbrush come from the soil's seed bank, morels fruit the first spring or two, aspen suckers from burned aspen roots, lodgepole seeds rain from serotinous cones, and pines and firs seed in from survivors and unburned edges; they grow by the light reaching them, shade and crowd each other out, and snags fall. Outputs the plants alive at one year (or the snags) with cover by species over time.",
  inputs: { min: 1, max: 2, doc: 'A height field with a severity layer (0 unburned .. 1 stand-replacing; height and wetness layers are used if present), then optionally the stand before the fire: points with species (str name, or int index into the species list), height (m) and alive (1, or 0 for a tree already dead).' },
  settings: {
    years: { type: 'int', default: 60, min: 1, max: 400, doc: 'Years to simulate after the fire.' },
    at: { type: 'number', default: -1, doc: 'The year to output (t = 0 is the fire, late in the summer; 0.75 is the first spring, 1 a year on); -1: the last year.' },
    output: { type: 'enum', values: ['plants', 'snags'], default: 'plants', doc: "'plants': the plants alive at `at`; 'snags': every snag dead by `at` (standing 1 if not yet fallen)." },
    dx: { type: 'number', default: 2, min: 0.25, max: 50, doc: "The model's cell (m): light, herb cover and where seedlings take root are computed on this grid (at least the field's cell)." },
    maxPlants: { type: 'int', default: 60000, min: 100, max: 5e6, doc: 'The most plants alive at once (a drawing budget): herbs are clumps on a coarser grid, seedlings join cohorts, so the total stays within it.' },
    species: { type: 'object', default: {}, doc: `Parameters overridden by species, e.g. { lodgepole: { serotiny: 0.9 }, fireweed: { background: 80 } }; a new species needs like: 'existing'. Species in order (the stand's int index): ${SPECIES_ORDER.join(', ')}. Parameters (see src/solvers/succession.js): ${SPECIES_PARAMS.join(', ')}.`,
      check: (v, key, op, node) => {
        const k = Object.keys(v).length;
        if (k > MAX_SPECIES) fail('setting_range', `species overrides ${k} species, more than the ${MAX_SPECIES} a run may.`, { node, op: op.name });
        try { resolveSpecies(v); } catch (e) { fail('setting_value', e.message, { node, op: op.name }); }
        return structuredClone(v);
      } },
    field: { type: 'string', default: '', doc: 'Which field (default: the only one).' },
    severity: { type: 'string', default: 'severity', doc: 'The layer with burn severity (0..1).' },
    wetness: { type: 'string', default: 'wetness', doc: "A layer of wetness (0 dry .. 1 by water), used if the field has it; '' to ignore." },
    edges: { type: 'enum', values: ['none', 'continue'], default: 'none', doc: "Seed from beyond the field: 'none', or 'continue' (the stand goes on past the edges as it is at them)." },
    fireSeason: { type: 'number', default: 0.62, min: 0.58, max: 0.9, doc: "The fire's date as a share of the calendar year (0.62: mid-August); the seasons inside each year follow from it." },
    wind: { type: 'vec2', default: [0, 0], doc: 'Snags fall leaning this way (x, z; 1 is a strong lean).' },
    seed: { type: 'int', default: 0 },
  },
  reads: ['field: severity, height?, wetness?', 'stand points: species (str or int), height, alive?'],
  writes: ["plants: P (on the ground), species (i32), height, crown (one plant's radius), stems (plants it stands for), spread (radius they stand in), age, born, died (1e9: alive at the run's end), vigor (green and growing, 0..1, by season), bloom (0..1), id (i32), origin (i32: seed, sucker, seedbank, survivor, resprout, fruit)", 'snags: P, species, height, died, fall, direction (radians, atan2(dz, dx)), standing (i32), cause (i32: fire, before, mortality)', 'detail.succession'],
  example: "g.succession('regrowth', [burn, stand], { years: 60, at: 25 })",
  pitfalls: [
    'Severity is per cell: 0 unburned, 1 stand-replacing (every tree dies); thick-barked large ponderosa survive low severity.',
    "detail.succession.history[region][species][year] is cover by whole year (late summer) and peak[region][species] its highest ('severe' is severity >= 0.7, 'burned' >= 0.1, 'unburned' < 0.1; canopy: trees over 5 m).",
    'Stems and spread: a record may stand for many plants (a clump of fireweed, a thicket of seedlings); draw stems plants within spread of P.',
    "Seed comes only from inside the field unless edges is 'continue'; fireweed's wind-borne seed comes from anywhere (its background).",
    'Pages can run the same model live and read any year without re-running: daedala/solvers/succession.',
  ],
  cook(ctx, [ground, stand], s) {
    const [, f] = pickField(ctx, ground, s.field);
    if (f.kind !== 'height') ctx.fail('missing_field', 'succession needs a height field.');
    if (!f.layers.has(s.severity)) ctx.fail('missing_layer', `The field has no '${s.severity}' layer of burn severity.`, { hint: `Layers here: ${[...f.layers.keys()].join(', ')}. Name it with severity: '...'.` });
    const [nx, nz] = f.dims, sev = f.layer(s.severity), wet = s.wetness && f.layers.has(s.wetness) ? f.layer(s.wetness) : null, hgt = f.layers.has('height') ? f.layer('height') : null;
    for (let i = 0; i < sev.length; i++) if (!(sev[i] >= 0 && sev[i] <= 1)) ctx.fail('setting_range', `Severity is ${sev[i]} at cell ${i}; it must be 0..1.`);
    const at = s.at < 0 ? s.years : s.at;
    if (at > s.years) ctx.fail('setting_range', `at ${at} is after the run's ${s.years} years.`, { hint: 'Raise years or lower at.' });
    const species = resolveSpecies(s.species), names = species.map(sp => sp.name);
    // what the node may come out with (the plants alive at one year, fifteen numbers each) and what the model holds while it
    // runs (and the stand's trees, plain objects of some twenty values each), before it is made
    const standN = stand?.pointCount ?? 0, plan = successionArrays(f, s, species, standN);
    plannedWork(ctx.limits, 'succession', s.years * plan.work.perYear, { where: 'succession', product: `patch steps (${s.years} years of ${plan.work.NP} patches and ${plan.work.NS} species, up to ${plan.plants} plants)`, ask: 'Fewer years or species, a larger dx, or a smaller field' });
    if (s.output === 'plants') plannedFits(ctx.limits, { points: plan.plants, values: 15 * plan.plants }, `succession (up to ${plan.plants} plants alive at once)`);
    for (const [v, what] of plan.arrays) ctx.reserve(v, `succession's ${what}`);
    ctx.reserve(20 * standN, "the stand's trees");
    // the stand before the fire
    const before = [];
    if (stand && stand.pointCount) {
      if (!stand.points.has('species')) ctx.fail('missing_attribute', 'The stand needs a point attribute species (str name, or int index into the species list).', { hint: `Species in order: ${names.join(', ')}.` });
      const sa = stand.points.get('species'), H = stand.points.data('height'), al = stand.points.has('alive') ? stand.points.data('alive') : null, P = stand.P;
      for (let i = 0; i < stand.pointCount; i++) {
        let name;
        if (sa.type === 'str') name = sa.data[i];
        else { const k = Math.round(sa.data[i]); if (!(k >= 0 && k < names.length)) ctx.fail('setting_range', `Stand point ${i} has species ${sa.data[i]}; indices run 0..${names.length - 1}.`, { hint: `Species in order: ${names.join(', ')}.` }); name = names[k]; }
        before.push({ x: P[i * 3], z: P[i * 3 + 2], species: name, height: H[i], alive: al ? al[i] > 0.5 : true });
      }
    }
    let sim;
    try {
      sim = createSuccession({ nx, nz, dx: f.dx, origin: [f.origin[0], f.origin[2]], severity: sev, height: hgt, wetness: wet, before, species: s.species, seed: s.seed, maxPlants: s.maxPlants, cell: Math.max(s.dx, f.dx), edges: s.edges, fireSeason: s.fireSeason, wind: s.wind, mem: ctx });
      sim.run(s.years);
    } catch (e) {
      if (e?.code) throw e;
      const m = String(e?.message ?? e);
      ctx.fail(m.startsWith('before[') ? 'bad_input' : m.includes('budget') ? 'too_big' : 'setting_value', m.replace(/^before\[(\d+)\]/, 'Stand point $1'), m.includes('budget') ? { hint: 'Raise maxPlants, or thin the stand.' } : undefined);
    }
    const groundAt = hgt ? sampler(f, ctx) : null, yAt = (x, z) => (groundAt ? groundAt(x, z)(hgt) : 0);

    let g;
    const snags = sim.snags, A = sim.atArrays(at);
    if (s.output === 'snags') {
      const list = snags.filter(sn => sn.died <= at);
      plannedFits(ctx.limits, { points: list.length, values: 10 * list.length }, `succession (${list.length} snags)`);
      const P = new Float32Array(list.length * 3);
      list.forEach((sn, k) => { P[k * 3] = sn.x; P[k * 3 + 1] = yAt(sn.x, sn.z); P[k * 3 + 2] = sn.z; });
      g = Geometry.fromPositions(P);
      const f32 = fn => Float32Array.from(list, fn), causes = ['fire', 'before', 'mortality'];
      g.points.set('species', 'i32', 1, Int32Array.from(list, sn => names.indexOf(sn.species)));
      g.points.set('height', 'f32', 1, f32(sn => sn.height)); g.points.set('died', 'f32', 1, f32(sn => sn.died)); g.points.set('fall', 'f32', 1, f32(sn => sn.fall)); g.points.set('direction', 'f32', 1, f32(sn => sn.direction));
      g.points.set('standing', 'i32', 1, Int32Array.from(list, sn => (sn.fall > at ? 1 : 0))); g.points.set('cause', 'i32', 1, Int32Array.from(list, sn => causes.indexOf(sn.cause)));
    } else {
      const m = A.count;
      plannedFits(ctx.limits, { points: m, values: 15 * m }, `succession (${m} plants)`);
      const P = new Float32Array(m * 3);
      for (let k = 0; k < m; k++) { P[k * 3] = A.x[k]; P[k * 3 + 1] = yAt(A.x[k], A.z[k]); P[k * 3 + 2] = A.z[k]; }
      g = Geometry.fromPositions(P);
      g.points.set('species', 'i32', 1, Int32Array.from(A.species));
      for (const a of ['height', 'crown', 'stems', 'spread', 'age', 'born', 'vigor', 'bloom']) g.points.set(a, 'f32', 1, A[a]);
      g.points.set('died', 'f32', 1, A.died.map(v => (Number.isFinite(v) ? v : 1e9)));
      g.points.set('id', 'i32', 1, A.id); g.points.set('origin', 'i32', 1, Int32Array.from(A.origin));
    }

    // what happened: cover by species and region, at `at` and every whole year; peaks; snags; morels
    const counts = {}, stemsBy = {};
    for (const n of names) { counts[n] = 0; stemsBy[n] = 0; }
    for (let k = 0; k < A.count; k++) { counts[names[A.species[k]]]++; stemsBy[names[A.species[k]]] += A.stems[k]; }
    const H = sim.coverHistory, cover = {}, history = {}, canopy = {};
    // (the cover history as plain arrays in detail.succession: every region's species and canopy, a number a year, counted first)
    { let hn = 0; for (const r of REGIONS) for (const v of Object.values(H[r])) hn += v.length; ctx.reserve(2 * hn, `the cover history in detail.succession (plain arrays of ${hn} numbers)`); }
    for (const r of REGIONS) {
      cover[r] = Object.fromEntries(Object.entries(sim.cover(at, r)).map(([k, v]) => [k, round(v)]));
      history[r] = Object.fromEntries(Object.entries(H[r]).map(([k, v]) => [k, Array.from(v, round)]));
      const c = H[r].canopy, a = Math.floor(at), b = Math.min(s.years, a + 1);
      canopy[r] = round(c[a] + (c[b] - c[a]) * (at - a));
    }
    const peak = {};   // the highest cover of each species in each region, and its year
    for (const r of REGIONS) { peak[r] = {}; for (const n of [...names, 'canopy']) { const h = H[r][n]; let y = 0; for (let k = 1; k < h.length; k++) if (h[k] > h[y]) y = k; peak[r][n] = { year: y, cover: round(h[y]) }; } }
    const halfFall = {};
    for (const n of names) {
      const fire = snags.filter(sn => sn.cause === 'fire' && sn.species === n).map(sn => sn.fall).sort((a, b) => a - b);
      if (fire.length) { const t = fire[Math.floor((fire.length - 1) / 2)]; halfFall[n] = t <= s.years ? round(t) : -1; }
    }
    const plants = sim.plants, fungi = new Set(species.filter(sp => sp.form === 'fungus').map(sp => sp.name)), morels = plants.filter(p => fungi.has(p.species));
    const sevAt = (x, z) => sev[Math.min(nz - 1, Math.max(0, Math.floor((z - f.origin[2]) / f.dx))) * nx + Math.min(nx - 1, Math.max(0, Math.floor((x - f.origin[0]) / f.dx)))];
    g.detail = structuredClone(ground.detail ?? {});
    g.detail.succession = {
      years: s.years, at, seed: s.seed, cell: sim.stats.cell, clump: sim.stats.clump, species: names, origins: ORIGINS,
      plants: A.count, stems: Math.round(A.stems.reduce((a, b) => a + b, 0)), records: plants.length, maxLive: sim.stats.maxLive, budget: s.maxPlants,
      counts, stemsBy: Object.fromEntries(Object.entries(stemsBy).map(([k, v]) => [k, Math.round(v)])), cover, canopy, peak, history,
      area: Object.fromEntries(Object.entries(sim.regions.area).map(([k, v]) => [k, round(v)])),
      snags: snags.length, snagsStanding: snags.filter(sn => sn.died <= at && sn.fall > at).length, snagsFallen: snags.filter(sn => sn.fall <= at).length, halfFall,
      morels: { stems: morels.reduce((a, p) => a + p.stems[0], 0), clumps: morels.length, first: morels.length ? round(Math.min(...morels.map(p => p.born))) : -1, last: morels.length ? round(Math.max(...morels.map(p => p.died))) : -1, onUnburned: morels.filter(p => sevAt(p.x, p.z) < 0.1).length },
    };
    return g;
  },
};

export default [succession];
