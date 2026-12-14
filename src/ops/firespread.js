// firespread: a wildland fire over a height field (src/solvers/firespread.js, which pages run live): Rothermel's surface fire
// on standard fuel models, spread by least travel time with the wind and slope per direction, crown fires (Van Wagner,
// Rothermel 1991) and optionally embers that start spot fires.
import { fail } from '../errors.js';
import { pickField } from './code.js';
import { createSpread, fuelModel, FUEL_MODELS } from '../solvers/firespread.js';
import { loopGuard, plannedFits, workCounter } from '../geo/limits.js';

// the longest fire time a run takes (s): a year, so every step of its clock moves it on
const FIRE_MAX_SECONDS = 365 * 86400;

// What the fire model holds for n cells, array by array, in values (src/solvers/firespread.js createSpread): the ground
// (when the field has none), its slope two ways, the canopy's thresholds (four layers), the spread's terms (six), the
// state, arrival, intensity, flame, crown, residence, severity and rate of spread, the tentative and scheduled arrivals
// (Float64) and where each came from (Int32); the bytes (fuel, canopy, no fuel, doused, state, crown, schedule, direction);
// and its two heaps of (time, cell), counted at a cell each and doubled as they grow (past that, the model counts their
// growth itself, on the node's account).
function spreadArrays(n, ground) {
  const out = ground ? [] : [[n, 'ground']];
  for (const what of ['slope x', 'slope z', 'critical flame', 'critical rate', 'critical intensity', 'wind reduction', 'spread terms (K1)', 'spread terms (E)', 'heading x', 'heading z', 'spread terms (HPA)', 'residence terms', 'arrival', 'intensity', 'flame', 'residence', 'severity', 'rate of spread', 'cells each arrival came from']) out.push([n, what]);
  out.push([2 * n, 'tentative arrival'], [2 * n, 'scheduled arrival'], [2 * n, 'bytes (fuel, canopy, no fuel, doused, state, crown, schedule, direction)'], [12 * n, 'heaps']);
  return out;
}

const MOIST = ['d1', 'd10', 'd100', 'herb', 'woody', 'foliar'];
const DEFAULT_MOISTURE = { d1: 0.06, d10: 0.07, d100: 0.08, herb: 0.6, woody: 0.9, foliar: 1.0 };
const LAYER = { type: 'string', default: '' };

const firespread = {
  name: 'firespread', version: 1, category: 'simulate',
  summary: "Wildland fire over a height field: Rothermel's surface fire on the standard fuel models (Anderson's 13, Scott and Burgan's 40), spreading by least travel time with wind and slope in every direction (elliptical, Anderson's length-to-breadth), crown fires that torch or run (Van Wagner's thresholds, Rothermel's 1991 crown rate) and optional embers that light spot fires. Adds arrival, intensity, flame, crown, severity, ros and state layers.",
  inputs: { min: 1, max: 2, doc: "A height field (its 'height' layer is the ground; a layer of fuel model indices, optional canopy layers), then optional ignition points (P; a point attribute t, seconds, lights them later)." },
  settings: {
    field: { type: 'string', default: '', doc: 'Which field (default: the only one).' },
    models: {
      type: 'array', default: ['FM1'], doc: `Fuel models the fuel layer indexes: codes (${Object.keys(FUEL_MODELS).join(', ')}) or objects { code, depth (m), mx, load: { d1, d10, d100, herb, woody } (kg/m^2), sav: {...} (1/m), heat: { dead, live } (kJ/kg), dynamic }. NB codes do not burn.`,
      check: (v, key, op, node) => {
        if (!v.length) fail('setting_range', 'firespread needs at least one fuel model.', { node, op: op.name });
        if (v.length > 256) fail('setting_range', `At most 256 fuel models, got ${v.length}.`, { node, op: op.name });
        for (const m of v) { try { fuelModel(m); } catch (e) { fail('setting_value', e.message, { node, op: op.name, hint: "Codes such as 'GR2', 'TL8', 'TU5', 'NB9'." }); } }
        return structuredClone(v);
      },
    },
    fuelLayer: { type: 'string', default: 'fuel', doc: "The layer of indices into models (0, 1, ...). Without it every cell is models[0] (only when there is one model)." },
    canopyBase: { ...LAYER, doc: 'Layer: canopy base height (m), where the crowns start.' },
    canopyDensity: { ...LAYER, doc: 'Layer: canopy bulk density (kg/m^3; open pine 0.05, dense fir 0.3).' },
    canopyCover: { ...LAYER, doc: 'Layer: canopy cover (0..1); shelters the wind and shades embers.' },
    canopyHeight: { ...LAYER, doc: 'Layer: canopy height (m). Crown fire needs it (and canopyBase below it).' },
    moisture: {
      type: 'object', default: DEFAULT_MOISTURE, doc: 'Fuel moisture, fractions of dry mass: { d1, d10, d100 (dead by timelag class), herb, woody (live), foliar (the canopy; 1.0 is 100 %) }.',
      check: (v, key, op, node) => {
        const out = { ...DEFAULT_MOISTURE };
        for (const [k, x] of Object.entries(v)) {
          if (!MOIST.includes(k)) fail('setting_type', `moisture has no '${k}'.`, { node, op: op.name, hint: `Keys: ${MOIST.join(', ')}.` });
          if (typeof x !== 'number' || !Number.isFinite(x) || x < 0 || x > 5) fail('setting_range', `moisture.${k} must be a fraction from 0 to 5 (0.06 is 6 %), got ${JSON.stringify(x)}.`, { node, op: op.name });
          out[k] = x;
        }
        return out;
      },
    },
    wind: {
      type: 'object', default: { speed: 0, toward: 0 }, doc: 'Wind 20 ft (6.1 m) above the vegetation: { speed (m/s), toward (degrees in the x-z plane from +x toward +z: where it blows) }.',
      check: (v, key, op, node) => {
        for (const k of Object.keys(v)) if (!['speed', 'toward'].includes(k)) fail('setting_type', `wind has no '${k}'.`, { node, op: op.name, hint: 'Keys: speed, toward.' });
        const speed = v.speed ?? 0, toward = v.toward ?? 0;
        if (typeof speed !== 'number' || !(speed >= 0) || !Number.isFinite(speed) || typeof toward !== 'number' || !Number.isFinite(toward)) fail('setting_range', `wind needs speed >= 0 (m/s) and toward (degrees), got ${JSON.stringify(v)}.`, { node, op: op.name });
        return { speed, toward };
      },
    },
    windReduction: { type: 'number', default: -1, max: 1, doc: 'The midflame share of the 20-ft wind. -1: per cell from the fuel depth in the open and the canopy under trees (Albini and Baughman).' },
    windLimit: { type: 'enum', values: ['none', 'rothermel', 'andrews'], default: 'none', doc: "Cap on the effective wind: Rothermel's 0.9 I_R, the 2013 revision 96.8 I_R^(1/3), or none (BehavePlus' default)." },
    seconds: { type: 'number', default: 600, min: 0, max: FIRE_MAX_SECONDS, doc: 'Fire time to run (s), at most a year.' },
    ignitions: {
      type: 'array', default: [], doc: 'Where and when it is lit: [[x, z], [x, z, t], ...] (t in seconds, default 0). Points in the second input are lit too.',
      check: (v, key, op, node) => v.map(p => {
        if (!Array.isArray(p) || (p.length !== 2 && p.length !== 3) || !p.every(Number.isFinite)) fail('setting_type', `ignitions are [x, z] or [x, z, t], got ${JSON.stringify(p)}.`, { node, op: op.name });
        return [p[0], p[1], p[2] ?? 0];
      }),
    },
    spotting: { type: 'bool', default: false, doc: 'Embers from torching and crowning cells start spot fires down the wind (Albini, Schroeder).' },
    brands: { type: 'number', default: 0.25, min: 0, doc: 'Firebrands per torching cell, on average (twice for a crowning one). The brands sent in all are held to a budget (WORK_LIMITS.firebrands).' },
    stencil: { type: 'enum', values: [8, 16, 32], default: 16, doc: 'Neighbours each cell spreads to directly.' },
    reach: { type: 'int', default: 8, min: 0, max: 32, doc: 'Cells a straight line of spread may run from an earlier cell (any angle); 0: the stencil alone.' },
    crownResidence: { type: 'number', default: 60, min: 0, doc: 'Seconds a torching or crowning cell keeps burning.' },
    airTemperature: { type: 'number', default: 25, min: -40, max: 60, doc: 'Air temperature (C): ember ignition and crown scorch.' },
    seed: { type: 'int', default: 0, doc: 'Seed for embers (the same seed, the same spot fires).' },
  },
  reads: ['field: height?, fuel layer, canopy layers?', 'second input: P, t?'],
  writes: ['field: arrival (s, -1 not reached), intensity (kW/m), flame (m), crown (0 surface, 1 torching, 2 crowning), severity (0..1), ros (m/s), state (0 unburnt, 1 burning, 2 out)', 'detail.firespread'],
  example: "g.firespread('burn', forest, { models: ['TL8', 'TU5', 'GR2', 'NB9'], fuelLayer: 'fuel', canopyBase: 'cbh', canopyDensity: 'cbd', canopyCover: 'cover', canopyHeight: 'trees', moisture: { d1: 0.05, d10: 0.06, d100: 0.08, herb: 0.4, woody: 0.8, foliar: 0.95 }, wind: { speed: 6, toward: 30 }, seconds: 1800, ignitions: [[-200, -150]], spotting: true })",
  pitfalls: [
    "The wind is the 20-ft wind, above the vegetation: under a canopy only a tenth or so of it reaches the flames. Give windReduction to set the share directly.",
    'Rates are along the ground; arrival is -1 where the fire did not reach by seconds. Cells hold one fuel model each: make cells smaller than the features that matter (a road, a break).',
    'Crown fire needs canopyHeight above canopyBase; it runs actively only where its rate (Rothermel 1991) reaches 3 / density m/min, so light canopies torch but do not crown.',
    'A non-burnable cell (NB models, or fuel too wet to burn) stops the surface fire however narrow; only embers (spotting) cross it.',
  ],
  cook(ctx, [src, pts], s) {
    const g = src.clone();
    const [fname, f] = pickField(ctx, g, s.field);
    if (f.kind !== 'height') ctx.fail('bad_field', `Field '${fname}' is a ${f.kind} field; firespread needs a height field.`);
    const [nx, nz] = f.dims, n = nx * nz, dx = f.dx;
    const layer = (what, name) => (f.layers.has(name) ? f.layer(name) : ctx.fail('missing_layer', `${what} names the layer '${name}', which the field does not have.`, { hint: `Layers here: ${[...f.layers.keys()].join(', ')}.` }));
    const models = s.models.map(fuelModel);
    // what the field comes out with (the layers it has and the seven the fire adds) and what the cook holds while it burns
    // (the model's arrays; the fuel and the seven layers here), before any is made
    const adds = ['arrival', 'intensity', 'flame', 'crown', 'severity', 'ros', 'state'].filter(k => !f.layers.has(k)).length;
    plannedFits(ctx.limits, { values: (f.layers.size + adds) * n }, `firespread (${f.layers.size + adds} layers of ${nx} x ${nz} cells)`);
    for (const [v, what] of spreadArrays(n, f.layers.has('height'))) ctx.reserve(v, `the fire model's ${what} (${nx} x ${nz} cells)`);
    let fuel;
    if (s.fuelLayer && f.layers.has(s.fuelLayer)) {
      const L = f.layer(s.fuelLayer);
      fuel = ctx.alloc(Uint8Array, n, "the cells' fuel models");
      for (let i = 0; i < n; i++) {
        const k = Math.round(L[i]);
        if (!(k >= 0 && k < models.length) || Math.abs(L[i] - k) > 1e-3) ctx.fail('setting_range', `The fuel layer '${s.fuelLayer}' is ${L[i]} at cell ${i}; it must be a whole index into the ${models.length} models.`, { hint: `models: ${s.models.map(m => (typeof m === 'string' ? m : m.code ?? 'custom')).join(', ')}.` });
        fuel[i] = k;
      }
    } else if (models.length === 1) fuel = ctx.alloc(Uint8Array, n, "the cells' fuel models");
    else ctx.fail('missing_layer', `There is no fuel layer '${s.fuelLayer}' to choose among the ${models.length} models.`, { hint: `Layers here: ${[...f.layers.keys()].join(', ')}. Add one (e.g. with fieldwrangle) or give a single model.` });
    const canopy = {};
    for (const [k, name] of [['base', s.canopyBase], ['density', s.canopyDensity], ['cover', s.canopyCover], ['height', s.canopyHeight]]) if (name) canopy[k] = layer(`canopy${k[0].toUpperCase()}${k.slice(1)}`, name);
    const origin = [f.origin[0], f.origin[2]];
    const sim = createSpread({
      nx, nz, dx, origin, height: f.layers.has('height') ? f.layer('height') : undefined, fuel, models, canopy,
      moisture: s.moisture, wind: { speed: s.wind.speed, toward: s.wind.toward * Math.PI / 180 },
      windReduction: s.windReduction >= 0 ? s.windReduction : undefined, windLimit: s.windLimit === 'none' ? false : s.windLimit,
      stencil: s.stencil, reach: s.reach, brands: s.brands, crownResidence: s.crownResidence, airTemperature: s.airTemperature, seed: s.seed,
      // (no list of what happened: nothing here reads it; the heaps' growth past spreadArrays' count is counted on the node's
      // account as it comes)
      events: false, mem: ctx,
    });
    const lights = s.ignitions.slice();
    if (pts) {
      const P = pts.P, T = pts.points.has('t') ? pts.points.data('t') : null;
      for (let i = 0; i < pts.pointCount; i++) lights.push([P[i * 3], P[i * 3 + 2], T ? T[i] : 0]);
    }
    if (!lights.length) ctx.fail('missing_setting', 'firespread needs somewhere to start: ignitions [[x, z]] or points in the second input.', { hint: 'ignitions: [[0, 0]]' });
    lights.sort((a, b) => a[2] - b[2]);
    for (const [x, z, t] of lights) {
      if (sim.cellAt(x, z) < 0) ctx.fail('outside_field', `Ignition (${x}, ${z}) is outside the field (x ${origin[0]}..${origin[0] + nx * dx}, z ${origin[1]}..${origin[1] + nz * dx}).`);
      if (!(t >= 0)) ctx.fail('setting_range', `Ignition times must be >= 0, got ${t}.`);
      if (sim.ignite(x, z, t) < 0) ctx.fail('setting_value', `Ignition (${x}, ${z}) is on fuel that cannot burn (model ${models[fuel[sim.cellAt(x, z)]].code} at this moisture).`, { hint: 'Move it onto fuel, or lower the moisture.' });
    }
    let brandsSent = 0;
    if (s.spotting) {
      const step = Math.min(Math.max(s.seconds / 600, 1), 10);
      const guard = loopGuard('firespread: steps of the fire clock', Math.ceil(s.seconds / step) + 2);
      // (each torching cell's brands counted before they are made, and each spotted as it is made: none are kept)
      const sent = workCounter(ctx.limits, 'firebrands', { where: 'firespread', product: 'firebrands', ask: 'Fewer brands per torching cell, or less fire time' });
      const spot = b => { brandsSent++; sim.spot(b.to[0], b.to[1], b.land); }, count = n => sent.add(n);
      for (let t = 0; t < s.seconds;) {
        guard();
        t = Math.min(t + step, s.seconds);
        sim.advance(t);
        sim.firebrands(spot, count);
      }
    } else sim.advance(s.seconds);

    // layers and a summary
    const out = (what, from) => { const a = ctx.alloc(Float32Array, n, `the fire's ${what} layer`); if (from) a.set(from); return a; };
    const A = out('arrival'), I = out('intensity', sim.intensity), Fl = out('flame', sim.flame), C = out('crown', sim.crown), S = out('severity', sim.severity), R = out('ros', sim.ros), St = out('state', sim.state);
    let cells = 0, burning = 0, torch = 0, active = 0, maxI = 0, maxF = 0, headRos = 0, edges = 0;
    const w = s.wind.toward * Math.PI / 180, cw = Math.cos(w), sw = Math.sin(w);
    let pmin = Infinity, pmax = -Infinity, qmin = Infinity, qmax = -Infinity;
    for (let i = 0; i < n; i++) {
      if (!sim.state[i]) { A[i] = -1; continue; }
      A[i] = sim.arrival[i]; cells++;
      if (sim.state[i] === 1) burning++;
      if (sim.crown[i] === 1) torch++; else if (sim.crown[i] === 2) active++;
      if (I[i] > maxI) maxI = I[i]; if (Fl[i] > maxF) maxF = Fl[i]; if (R[i] > headRos) headRos = R[i];
      const ix = i % nx, iz = (i - ix) / nx, x = origin[0] + (ix + 0.5) * dx, z = origin[1] + (iz + 0.5) * dx;
      const p = x * cw + z * sw, q = -x * sw + z * cw;
      if (p < pmin) pmin = p; if (p > pmax) pmax = p; if (q < qmin) qmin = q; if (q > qmax) qmax = q;
      if (ix === 0 || !sim.state[i - 1]) edges++; if (ix === nx - 1 || !sim.state[i + 1]) edges++;
      if (iz === 0 || !sim.state[i - nx]) edges++; if (iz === nz - 1 || !sim.state[i + nx]) edges++;
    }
    for (const [k, d] of [['arrival', A], ['intensity', I], ['flame', Fl], ['crown', C], ['severity', S], ['ros', R], ['state', St]]) f.setLayer(k, d);
    const span = dx * (Math.abs(cw) + Math.abs(sw)), r4 = v => +v.toPrecision(6);
    g.detail.firespread = {
      seconds: s.seconds, cells, burnedArea: r4(cells * dx * dx), perimeter: r4(edges * dx), burning,
      length: cells ? r4(pmax - pmin + span) : 0, width: cells ? r4(qmax - qmin + span) : 0,
      headRos: r4(headRos), maxIntensity: r4(maxI), maxFlame: r4(maxF), crownCells: torch + active, torchCells: torch, activeCells: active,
      spots: sim.spots, brands: brandsSent, ignitions: lights.length, crownRate: r4(sim.crownRate),
    };
    return g;
  },
};

export default [firespread];
