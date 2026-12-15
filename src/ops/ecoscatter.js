// ecoscatter: plants scattered over a height field by a density layer and the species mix of each biome
// (src/solvers/ecoscatter.js). Deterministic and tile-free.
import { pickField, sampler } from './fields.js';
import { Geometry } from '../geo/geometry.js';
import { scatterArea, pickSpecies, SPECIES, ECOSYSTEMS } from '../solvers/ecoscatter.js';
import * as SH from './shapes.js';
import { GEO_LIMITS, plannedFits } from '../geo/limits.js';

const ecoscatter = {
  name: 'ecoscatter', version: 1, category: 'place',
  summary: 'Scatter plants over a height field as ecosystems: a density layer (stems per square metre, or a 0..1 cover times maxDensity) and, per biome, a mix of species with their shares. Points sit on the ground with attributes species (index into detail.ecoscatter.species), scale and turn. Deterministic and tile-free: any area gives the same plants where it overlaps another.',
  inputs: { min: 1, max: 1, doc: 'A height field with the density and biome layers.' },
  settings: {
    field: { type: 'string', default: '', doc: 'Which field (default: the only one).' },
    densityLayer: { type: 'string', default: 'vegetation', doc: 'Layer of plant density: 0..1 cover (times maxDensity), or stems/m^2 with maxDensity 1.' },
    maxDensity: { type: 'number', default: 0.04, min: 0, doc: 'Stems per square metre where the density layer is 1 (a closed temperate forest: about 0.03-0.06).' },
    biomeLayer: { type: 'string', default: 'biome', doc: 'Layer of biome codes (daedala/solvers/climate BIOMES); biomes with no ecosystem get no plants.' },
    spacing: { type: 'number', default: 4, min: 0.1, doc: 'Lattice spacing, m: no two plants closer than spacing x (1 - jitter); density above 1 / spacing^2 is capped.' },
    jitter: { type: 'number', default: 0.8, min: 0, max: 1 },
    clump: { type: 'object', check: SH.shaped(SH.either(SH.obj({}), SH.obj({ size: SH.num(0.01, 1e6), amount: SH.num(0, 1) }, { required: ['size', 'amount'] }))), default: {}, doc: 'Groves and gaps: { size (m), amount (0..1) } multiplies the density per clump cell by 1 +- amount.' },
    seed: { type: 'int', default: 1 },
    area: { type: 'array', check: SH.shaped(SH.either(SH.listOf(SH.num(), 0), SH.vec(4))), default: [], doc: 'Only within [x0, z0, x1, z1] (default: the whole field).' },
  },
  reads: ['field: densityLayer, biomeLayer, height'], writes: ['points: P (on the ground), species, scale, turn, biome', 'detail.ecoscatter: species, count, perSpecies'],
  example: "g.ecoscatter('trees', land, { densityLayer: 'vegetation', maxDensity: 0.04, spacing: 4 })",
  cook(ctx, [src], s) {
    const [, f] = pickField(ctx, src, s.field);
    for (const l of [s.densityLayer, s.biomeLayer]) if (!f.layers.has(l)) ctx.fail('missing_layer', `ecoscatter needs the layer '${l}'.`, { hint: `Layers here: ${[...f.layers.keys()].join(', ')}.` });
    const at = sampler(f, ctx), dens = f.layer(s.densityLayer), bio = f.layer(s.biomeLayer), hgt = f.layers.has('height') ? f.layer('height') : null;
    const [nx, nz] = f.dims, cellOf = (x, z) => Math.min(nz - 1, Math.max(0, Math.floor((z - f.origin[2]) / f.dx))) * nx + Math.min(nx - 1, Math.max(0, Math.floor((x - f.origin[0]) / f.dx)));
    const [x0, z0, x1, z1] = s.area.length === 4 ? s.area : [f.origin[0], f.origin[2], f.origin[0] + nx * f.dx, f.origin[2] + nz * f.dx];
    // (the plants, seven numbers each, kept only while the node may have them: the scatter stops before one more than that)
    const L = ctx.limits ?? GEO_LIMITS, most = Math.min(L.points, Math.floor(L.values / 7));
    const r = scatterArea({ x0, z0, x1, z1, spacing: s.spacing, jitter: s.jitter, seed: s.seed, clump: Object.keys(s.clump).length ? s.clump : null,
      density: (x, z) => at(x, z)(dens) * s.maxDensity, pick: (x, z, u) => pickSpecies(Math.round(bio[cellOf(x, z)]), u), most });
    plannedFits(ctx.limits, { points: r.count, values: 7 * r.count }, `ecoscatter (${r.count} plants)`);
    const P = new Float32Array(r.count * 3), B = new Float32Array(r.count);
    for (let i = 0; i < r.count; i++) { P[i * 3] = r.x[i]; P[i * 3 + 1] = hgt ? at(r.x[i], r.z[i])(hgt) : 0; P[i * 3 + 2] = r.z[i]; B[i] = Math.round(bio[cellOf(r.x[i], r.z[i])]); }
    const g = Geometry.fromPositions(P);
    g.points.set('species', 'f32', 1, Float32Array.from(r.species)); g.points.set('scale', 'f32', 1, r.scale); g.points.set('turn', 'f32', 1, r.turn); g.points.set('biome', 'f32', 1, B);
    const per = {}; for (const sp of r.species) per[SPECIES[sp]] = (per[SPECIES[sp]] ?? 0) + 1;
    g.detail.ecoscatter = { species: SPECIES, count: r.count, perSpecies: per, area: (x1 - x0) * (z1 - z0), ecosystems: Object.keys(ECOSYSTEMS).map(Number) };
    return g;
  },
};

export default [ecoscatter];
