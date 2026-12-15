// microrelief: the centimetre-to-decimetre relief of ground people use, added to a height field (src/ground/relief.js):
// swells, coppice mounds trailing downwind, hollows, rills, and flat sites where things were set down.
import { microRelief, reliefMaps, RELIEF_LIMITS } from '../ground/relief.js';
import { plannedFits, workCounter, overLimit } from '../geo/limits.js';
import { fail } from '../errors.js';
import { pickField } from './code.js';
import * as SH from './shapes.js';

const checkSites = (v, key, op, node) => v.map((S, i) => {
  if (!S || typeof S !== 'object' || !Array.isArray(S.at) || S.at.length !== 2 || !S.at.every(Number.isFinite) || !(Number.isFinite(S.r) && S.r >= 0)) fail('setting_value', `${op.name} setting '${key}'[${i}] must be { id, at: [x, z], r } with a radius of 0 or more.`, { node, op: op.name });
  return { id: String(S.id ?? i), at: [S.at[0], S.at[1]], r: S.r };
});
// (the nested settings' shapes: the keys microRelief reads and the ranges it holds them to, so a misspelt key is an error)
const X = RELIEF_LIMITS.extent;
const DRAWN = SH.either(SH.vec(2, -X, X), SH.vec(3, -X, X));
const RING = SH.obj({ inner: SH.num(0, X), width: SH.num(0, X), bias: SH.num(0.05, 20) });
const PLACED = { count: SH.int(0, RELIEF_LIMITS.features), tries: SH.int(0, RELIEF_LIMITS.tries), ring: RING };
const checkRoutes = SH.shaped(SH.listOf(SH.listOf(SH.vec(2, -X, X), 2, 2), RELIEF_LIMITS.routes));
const checkSwells = SH.shaped(SH.obj({ heights: SH.vec(3, 0, 100), scale: SH.num(1e-4, 1e4), calm: SH.num(0, 100), grow: SH.listOf(SH.vec(3, -X, X), 16) }));
const checkMounds = SH.shaped(SH.obj({ ...PLACED, size: DRAWN, tail: DRAWN, radius: SH.vec(2, 0, X), height: SH.vec(2, 0, X), gap: SH.num(0, X), bare: SH.either(SH.vec(2, 0, RELIEF_LIMITS.features), SH.oneOf(null)) }));
const checkHollows = SH.shaped(SH.obj({ ...PLACED, rx: DRAWN, rz: DRAWN, depth: DRAWN, gap: SH.num(0, X), moundGap: SH.num(0, X) }));
const checkRills = SH.shaped(SH.obj({ ...PLACED, length: DRAWN, width: DRAWN, depth: DRAWN, meander: DRAWN, wave: DRAWN, phase: DRAWN, margin: SH.num(0, X), moundGap: SH.num(0, X), gap: SH.num(0, X), reach: SH.num(0, X) }));

const microrelief = {
  name: 'microrelief', version: 1, category: 'fields',
  summary: "The small relief of ground people use, added to a height field: swells growing out from a centre, coppice mounds (sand caught round shrubs, lobed, their tails trailing downwind), shallow hollows and meandering rills, each placed by a seeded draw clear of the routes and the sites; on the sites (a fire ring, a tent's pad, a seat) the ground stays exactly as it was, the relief fading in beyond them. Writes the layers a material needs to dress it: windblown sand, a rill's floor, a hollow's crust, how trampled the ground is, how settled.",
  inputs: { min: 1, max: 1, doc: 'A height field: its height layer is the settled ground (kept exactly on the sites).' },
  settings: {
    field: { type: 'string', default: '', doc: 'Which field (default: the only one).' },
    layer: { type: 'string', default: 'height', doc: 'The layer the relief is added to.' },
    seed: { type: 'int', default: 1, min: 0, max: 0xffffffff, doc: 'Where the mounds, hollows and rills fall.' },
    centre: { type: 'vec2', default: [0, 0], min: -RELIEF_LIMITS.extent, max: RELIEF_LIMITS.extent, doc: 'The middle of the place (x, z): swells are calmest there and features are placed on rings round it.' },
    sites: { type: 'array', default: [], doc: "Flat places: [{ id, at: [x, z], r }] (m). The ground is left as it is within r and the relief fades in over siteFade beyond.", check: checkSites },
    routes: { type: 'array', default: [], doc: 'Paths kept clear of mounds, hollows and rills: [[[x, z], [x, z]], ...].', check: checkRoutes },
    downwind: { type: 'vec2', default: [0, 1], min: -1, max: 1, doc: 'The way the prevailing wind blows (a unit direction in x, z): mounds trail that way.' },
    fall: { type: 'vec2', default: [0, 0], min: -1, max: 1, doc: 'The way the ground falls, which the rills run down (a direction in x, z); [0, 0]: straight away from the centre.' },
    clear: { type: 'number', default: 5.5, min: 0, max: RELIEF_LIMITS.extent, doc: 'No features within this distance of the centre (m).' },
    bounds: { type: 'vec2', default: [5, 25], min: 0, max: RELIEF_LIMITS.extent, doc: 'Features are drawn only between these distances from the centre (m).' },
    siteFade: { type: 'number', default: 0.7, min: 1e-4, max: RELIEF_LIMITS.extent, doc: 'How far beyond a site the relief takes to come in (m).' },
    swells: { type: 'object', default: {}, doc: 'Swells: { heights: [three heights, m, large to small], scale (1: features about 9, 3.4 and 1 m across), calm (their share at the centre), grow: [[from, to, amount]...] (more of them with distance) }.', check: checkSwells },
    mounds: { type: 'object', default: {}, doc: "Coppice mounds: { count, tries, ring: { inner, width, bias }, size: [least, spread, power], radius: [at size 0, per size], height: [at size 0, per size], tail: [least, spread], gap, bare: [every, from] }. Drawn values are [least, spread] (least + spread x a draw 0..1). size's least is 0 or more, radius at size 0 at least 0.001 m, tail's least at least 0.01.", check: checkMounds },
    hollows: { type: 'object', default: {}, doc: "Hollows: { count, tries, ring, rx, rz, depth (drawn [least, spread], m), gap, moundGap }. rx's and rz's least at least 0.001 m.", check: checkHollows },
    rills: { type: 'object', default: {}, doc: "Rills: { count, tries, ring, length, width, depth, meander, wave, phase (drawn), margin, moundGap, gap, reach }. length's least at least 0.01 m, width's and wave's at least 0.001 m.", check: checkRills },
    maps: { type: 'bool', default: true, doc: 'Write the layers sand, rill, crust, trample and settled (0..1) for a material.' },
  },
  reads: ['field: the layer the relief is added to'],
  writes: ['field layers: <layer> (+ the relief; unchanged on the sites), and with maps: sand (windblown sand on and downwind of the mounds), rill (a rill\'s washed floor), crust (a hollow\'s crust), trample (round the sites and along the routes), settled (1 on a site, 0 a fade beyond)', 'detail.microrelief: mounds, hollows, rills (their shapes, as data), counts, siteChange (the largest change on a site: 0), added ([least, most] added, m), tails (how far a mound\'s sand lies downwind of its shrub, in its radii, on average)'],
  example: "g.microrelief('camp', ground, { seed: 3, sites: [{ id: 'fire', at: [0, 0], r: 1.2 }, { id: 'tent', at: [-6, -3], r: 2.2 }], routes: [[[0, 0], [-6, -3]]], downwind: [0.34, 0.94] })",
  pitfalls: [
    'The field needs cells a few centimetres across for the rills (10 to 30 cm wide) and the mounds\' lumps to show; at a metre a cell only the swells and the mounds remain.',
    'Features are placed on rings round the centre (mounds 6 to 23 m out by default): give a ring that fits your field, or they fall off it.',
    'On a site the layer is left exactly as it was: set things down there at the field\'s own height.',
  ],
  cook(ctx, [src], s) {
    // (the output: the input copied, with the relief's layers added to its field (five with maps), held to the node's
    // limits before it is copied)
    {
      const [, f0] = pickField(ctx, src, s.field), cells = f0.dims[0] * f0.dims[1];
      let held = 0;
      for (const t of [src.points, src.verts, src.prims]) for (const a of t.map.values()) held += a.data.length;
      for (const f of src.fields.values()) { if (!f.layers.size) held += f.count ?? 0; for (const d of f.layers.values()) held += d.length; }
      const adds = s.maps ? ['sand', 'rill', 'crust', 'trample', 'settled'].filter(l => !f0.layers.has(l)).length : 0;
      plannedFits(ctx.limits, { values: held + adds * cells }, `microrelief (the input's ${held} values and ${adds} layers of ${f0.dims[0]} x ${f0.dims[1]} cells)`);
      // (with maps: reliefMaps' feature map over the field, RGBA bytes (a value a cell), held to its sizes and counted on
      // the node's account before anything is copied or placed)
      if (s.maps) {
        if (f0.dims[0] > 1 << 14 || f0.dims[1] > 1 << 14 || cells > RELIEF_LIMITS.texels) overLimit(`microrelief: maps over ${f0.dims[0]} x ${f0.dims[1]} cells, more than reliefMaps makes (16384 a side, RELIEF_LIMITS.texels (${RELIEF_LIMITS.texels}) in all)`, 'Use a coarser field or a smaller area, or maps: false.');
        ctx.reserve(cells, `microrelief's feature map (${f0.dims[0]} x ${f0.dims[1]} RGBA texels)`);
      }
    }
    // (the work, held to WORK_LIMITS.microrelief, each part counted before it is done: the placement's tries as they are
    // made (microRelief), every cell against every feature and site, each mound's tail, and the maps' passes (reliefMaps))
    const work = workCounter(ctx.limits, 'microrelief', { where: 'microrelief', product: 'evaluations', ask: 'Use a coarser field, a smaller area, fewer tries or fewer features' });
    const g = src.clone();
    const [name, f] = pickField(ctx, g, s.field);
    if (!f.layers.has(s.layer)) ctx.fail('missing_layer', `microrelief: field '${name}' has no layer '${s.layer}'.`, { hint: `Layers: ${[...f.layers.keys()].join(', ')}.` });
    const [fx, fz] = s.fall, fallen = Math.hypot(fx, fz) > 1e-9;
    const relief = microRelief({
      seed: s.seed, centre: s.centre, sites: s.sites, routes: s.routes, downwind: s.downwind, clear: s.clear, bounds: s.bounds, siteFade: s.siteFade,
      swells: s.swells, mounds: s.mounds, hollows: s.hollows, rills: { ...s.rills, downhill: fallen ? () => Math.atan2(fx, -fz) * 180 / Math.PI : null }, work,
    });
    const [nx, nz] = f.dims, dx = f.dx, [ox, , oz] = f.origin;
    // (every cell: its height against every feature and site, and how settled it is against every site again)
    const nf = relief.mounds.length + relief.hollows.length + relief.rills.length;
    work.add(nx * nz * (1 + nf + 2 * s.sites.length));
    const H = f.layer(s.layer);
    let siteChange = 0, lo = Infinity, hi = -Infinity;
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
      const x = ox + (i + 0.5) * dx, z = oz + (k + 0.5) * dx, c = k * nx + i, before = H[c];
      H[c] += relief.heightAt(x, z);
      const d = H[c] - before; lo = Math.min(lo, d); hi = Math.max(hi, d);
      if (relief.settledAt(x, z) >= 1) siteChange = Math.max(siteChange, Math.abs(d));
    }
    // (how far each mound's sand lies downwind of its shrub: the centroid of its height along the wind, in its radii)
    // (a mound with no extent along the wind has no tail to measure: R / 20 would never step)
    const [wx, wz] = relief.downwind; let tails = 0;
    work.add(relief.mounds.length * 42 * 42);
    for (const m of relief.mounds) {
      let w = 0, a = 0; const R = m.radius * m.tail * 1.4, st = R / 20;
      if (!(R > 0)) continue;
      for (let u = -R; u <= R; u += st) for (let v = -R; v <= R; v += st) { const h = relief.moundAt(m, m.x + u, m.z + v); w += h; a += h * (u * wx + v * wz); }
      tails += w > 0 ? a / w / m.radius : 0;
    }
    if (s.maps) {
      const { features } = reliefMaps(relief, { origin: [ox, oz], size: [nx * dx, nz * dx], n: [nx, nz], work });
      work.add(nx * nz * (4 + s.sites.length));
      const layers = ['sand', 'rill', 'crust', 'trample'].map(l => (f.layers.has(l) ? f.layer(l) : f.addLayer(l)));
      const settled = f.layers.has('settled') ? f.layer('settled') : f.addLayer('settled');
      for (let c = 0; c < nx * nz; c++) { for (let q = 0; q < 4; q++) layers[q][c] = features.data[c * 4 + q] / 255; }
      for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) settled[k * nx + i] = relief.settledAt(ox + (i + 0.5) * dx, oz + (k + 0.5) * dx);
    }
    const counts = { mounds: relief.mounds.length, hollows: relief.hollows.length, rills: relief.rills.length };
    g.detail.microrelief = { counts, siteChange, added: [lo, hi], tails: relief.mounds.length ? tails / relief.mounds.length : 0, mounds: relief.mounds, hollows: relief.hollows, rills: relief.rills, sites: relief.sites, field: name };
    return g;
  },
};

export default [microrelief];
