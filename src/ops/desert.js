// desertplant and desertscatter: the plants of an upland desert of the American Southwest, modelled by species
// (src/geo/desert.js), and placed the way they grow there (src/solvers/desertscatter.js).
import { Geometry } from '../geo/geometry.js';
import { fail } from '../errors.js';
import { pickField, sampler } from './code.js';
import { buildPlant, PRESETS, SPECIES, PART, MAT, SPRAYS, DESERT_LIMITS } from '../geo/desert.js';
import { desertScatter, nearestNeighbour, DESERT_SPECIES, DESERT_SCATTER_LIMITS } from '../solvers/desertscatter.js';
import * as SH from './shapes.js';
import { nodeMemory } from '../geo/limits.js';

const desertplant = {
  name: 'desertplant', version: 1, category: 'grow',
  summary: "One desert plant, modelled whole by species: saguaro (pleated ribs, areoles every 2.5 cm with their spines, arms by age, a corky foot on old ones, the odd woodpecker cavity with its callused rim), teddy-bear cholla (joints of tubercles thick with straw-gold spines, a dead dark trunk, fallen joints rooting round it), chain-fruit cholla (a little tree with hanging chains of fruit), prickly pear (obovate pads on pads, areoles on a lattice, purple fruit on the rims), ocotillo (whip-like canes, spines and, after rain, clusters of leaves), barrel cactus (deep ribs, hooked red-tan spines, leaning south-south-west, yellow fruit and late flowers), palo verde (green bark, an open dome of twigs), mesquite (dark twisting trunks, feathery leaves, bean pods), creosote bush (an open vase of grey stems with dark nodes, leaves toward the tips) and brittlebush (a silvery dome, dry flower stalks). Three levels of detail: spines as needles close up, a soft shell of spines in the middle distance. Leaves come as cards for the twig op's desert sprays.",
  inputs: { min: 0, max: 0 },
  settings: {
    preset: { type: 'enum', values: Object.keys(PRESETS), required: true, doc: 'The species: saguaro, teddybear, chainfruit, pricklypear, ocotillo, barrel, paloverde, mesquite, creosote, brittlebush.' },
    height: { type: 'number', default: 0, min: 0, max: DESERT_LIMITS.height, doc: "Height in metres, 0.05 to 25 (0: drawn from the species' range by the seed: saguaro 3-12, teddybear 0.8-1.6, chainfruit 1.8-3.5, pricklypear 0.5-1.3, ocotillo 2.5-6, barrel 0.4-1.2, paloverde 3.5-7, mesquite 4-8, creosote 0.9-2.4, brittlebush 0.4-1)." },
    seed: { type: 'int', default: 0, doc: 'Which plant: every seed a different one. The same seed gives the same plant at every level of detail.' },
    lod: { type: 'int', default: 0, min: 0, max: 2, doc: '0 close up (spines as needles, fine rings), 1 the middle distance (no needles: a fuzz shell where spines make the look), 2 far (few sides, only what makes the silhouette).' },
    arms: { type: 'int', default: -1, min: -1, max: DESERT_LIMITS.arms, doc: 'saguaro: how many arms (-1: by its height, as its age gives them: none under 4 m).' },
    ribs: { type: 'int', default: 0, min: 0, max: DESERT_LIMITS.ribs, doc: 'saguaro: how many ribs (0: 12 to 24 by its size).' },
    holes: { type: 'int', default: -1, min: -1, max: DESERT_LIMITS.holes, doc: 'saguaro: woodpecker cavities (-1: by chance on old plants).' },
    leafy: { type: 'number', default: 1, min: 0, max: 1, doc: 'ocotillo: the share of its canes in leaf (1 after rain, 0 bare in drought; between, some canes leafing from part way up).' },
    flowers: { type: 'bool', default: true, doc: 'barrel: a few late-summer flowers among the fruit.' },
  },
  writes: ['points: P (m, the foot at the origin), N, part (geo/desert.js PART), mat (0 body, 1 spine, 2 card, 3 fuzz), along (m from the stem\'s base), crest (1 on a rib\'s crest; a card\'s depth in the crown), tone, uv (a card\'s 0..1, a pad\'s metres, a fuzz shell\'s metres), kind (a card\'s atlas cell: 4 x spray + variant, sprays creosote, paloverde, mesquite, brittlebush, ocotillo; a pad\'s face; a spine\'s colour 0 living, 1 grey, 2 red-tan, 3 white), sway (0 foot .. 1 limber tips)', 'prims: triangles', 'detail.desertplant: preset, seed, lod, height and the species\' numbers (ribs, arms, holes, lean, canes...), triangles by mat'],
  example: "g.desertplant('saguaro', { preset: 'saguaro', height: 8, seed: 3, lod: 1 })",
  pitfalls: [
    'lod 0 is heavy (a tall saguaro or a chain-fruit cholla is 100 to 200 thousand triangles of needles): draw it only close to the camera.',
    'Cards (mat 2) need the twig op\'s desert sprays as an atlas, 4 columns by 5 rows in SPRAYS order (cell = 4 x spray + variant).',
    'Fuzz shells (mat 3) are meant to be drawn translucent and soft; drawn opaque they look like felt.',
  ],
  cook(ctx, _in, s) {
    const opts = { seed: s.seed, lod: s.lod };
    if (s.height > 0 && s.height < DESERT_LIMITS.minHeight) ctx.fail('setting_range', `desertplant setting 'height' must be 0 (the species' own) or at least ${DESERT_LIMITS.minHeight} m, got ${s.height}.`);
    if (s.height > 0) opts.height = s.height;
    if (s.preset === 'saguaro') { if (s.arms >= 0) opts.arms = s.arms; if (s.ribs > 0) opts.ribs = s.ribs; if (s.holes >= 0) opts.holes = s.holes; }
    if (s.preset === 'ocotillo') opts.leafy = s.leafy;
    if (s.preset === 'barrel') opts.flowers = s.flowers;
    const { mesh, info } = buildPlant(s.preset, opts);
    return plantGeometry(mesh, info);
  },
};

/** A PlantMesh as Geometry: points with every value, triangles as prims, detail.desertplant. */
export function plantGeometry(mesh, info) {
  const g = Geometry.fromPositions(Float32Array.from(mesh.P));
  g.points.set('N', 'f32', 3, mesh.normals());
  for (const k of ['part', 'along', 'crest', 'tone', 'kind', 'sway', 'mat']) g.points.set(k, 'f32', 1, Float32Array.from(mesh.A[k]));
  const uv = new Float32Array(mesh.n * 2); for (let i = 0; i < mesh.n; i++) { uv[i * 2] = mesh.A.u[i]; uv[i * 2 + 1] = mesh.A.v[i]; }
  g.points.set('uv', 'f32', 2, uv);
  const nt = mesh.T.length / 3, start = new Uint32Array(nt + 1);
  for (let t = 0; t <= nt; t++) start[t] = t * 3;
  g.setTopology(start, Uint32Array.from(mesh.T), new Uint8Array(nt).fill(1));
  const byMat = [0, 0, 0, 0]; for (let t = 0; t < mesh.T.length; t += 3) byMat[mesh.A.mat[mesh.T[t]]]++;
  g.detail.desertplant = { ...info, triangles: nt, byMat: { body: byMat[0], spine: byMat[1], card: byMat[2], fuzz: byMat[3] }, parts: PART, mats: MAT, sprays: SPRAYS };
  return g;
}

function checkDensities(v, key, op, node) {
  for (const [k, x] of Object.entries(v)) {
    if (!Object.hasOwn(DESERT_SPECIES, k)) fail('setting_value', `${op.name} setting '${key}': unknown species '${k}' (${Object.keys(DESERT_SPECIES).join(', ')}).`, { node, op: op.name });
    if (!(typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= DESERT_SCATTER_LIMITS.multiplier)) fail('setting_range', `${op.name} setting '${key}': ${k} must be a number from 0 to ${DESERT_SCATTER_LIMITS.multiplier}, got ${JSON.stringify(x)}.`, { node, op: op.name });
  }
  return { ...v };
}

const desertscatter = {
  name: 'desertscatter', version: 1, category: 'place',
  summary: "Place desert plants the way they grow: dart throwing with variable radii (a Poisson disk), species by species from the biggest down, each kept by its habitat (water, rock, the wash's bed, slope) and only where no plant already stands within competition x the sum of their root radii, so plants on the dry flats come out evenly spaced (creosote bush's near-regular pattern) and thick where water gathers. Young saguaros grow under nurse trees (palo verde, mesquite); teddy-bear cholla grows in dense patches on rocky slopes. Points carry species, size, scale, yaw, nurse and colony.",
  inputs: { min: 1, max: 1, doc: 'A height field with the habitat layers (names below; any missing layer counts as 0).' },
  settings: {
    field: { type: 'string', default: '', doc: 'Which field (default: the only one).' },
    water: { type: 'string', default: 'water', doc: 'Layer of wetness 0..1 (high along a wash and its banks). A layer of 0..255 is read as bytes.' },
    rock: { type: 'string', default: 'rock', doc: 'Layer of rocky or bouldery ground 0..1.' },
    wash: { type: 'string', default: 'wash', doc: "Layer of a wash's sandy bed 0..1: no plants there." },
    exclude: { type: 'string', default: 'exclude', doc: 'Layer 0..1: no plants where it is over 0.5 (a campsite, paths).' },
    species: { type: 'strings', default: Object.keys(DESERT_SPECIES), doc: 'Which species, from mesquite, paloverde, saguaro, ocotillo, chainfruit, creosote, pricklypear, barrel, brittlebush, teddybear.' },
    density: { type: 'number', default: 1, min: 0, max: DESERT_SCATTER_LIMITS.multiplier, doc: 'A multiplier on every species\' density (each species has its number: plants per square metre where its habitat is perfect, times the area, times its mean habitat there).' },
    densities: { type: 'object', default: {}, doc: "Multipliers per species, e.g. { creosote: 0.5, chainfruit: 0.2 } (each 0 to 10).", check: checkDensities },
    competition: { type: 'number', default: 0.85, min: 0, max: DESERT_SCATTER_LIMITS.spacing, doc: 'Plants of one species stand at least this x the sum of their root radii apart (1: roots just touching).' },
    between: { type: 'number', default: 0.5, min: 0, max: DESERT_SCATTER_LIMITS.spacing, doc: 'The same between plants of different species.' },
    nurse: { type: 'number', default: 0.55, min: 0, max: 1, doc: 'The chance that a nurse tree (palo verde, mesquite) shelters a young saguaro.' },
    variants: { type: 'object', check: SH.shaped(SH.record(SH.int(1, 256), 64)), default: {}, doc: "How many variants each species has (e.g. { saguaro: 6 }): writes variant = the size's share of them (variant 0 the smallest)." },
    seed: { type: 'int', default: 1 },
    area: { type: 'array', check: SH.shaped(SH.either(SH.listOf(SH.num(), 0), SH.vec(4))), default: [], doc: 'Only within [x0, z0, x1, z1] (default: the whole field; clipped to it).' },
  },
  reads: ['field: height and the habitat layers'],
  writes: ['points: P (on the ground), species (index into detail.desertscatter.species), size (0..1, relative age), variant, scale, yaw (radians), nurse (the nurse plant\'s point, or -1), colony (-1 or the patch)', 'detail.desertscatter: species, counts, density, clarkEvans per species (Clark and Evans\' R: 1 random, above 1 regular)'],
  example: "g.desertscatter('plants', land, { water: 'water', rock: 'rock', wash: 'wash', exclude: 'camp', seed: 3 })",
  pitfalls: ['Big areas at full density are many plants: creosote alone is about 1 per 14 square metres of flat; use density or area.', 'Slope comes from the height layer: give the field its real height.'],
  cook(ctx, [src], s) {
    const [, f] = pickField(ctx, src, s.field);
    const at = sampler(f, ctx), [nx, nz] = f.dims, dx = f.dx;
    const L = name => (f.layers.has(name) ? f.layer(name) : null);
    const H = L('height'), Wt = L(s.water), Rk = L(s.rock), Ws = L(s.wash), Ex = L(s.exclude);
    const norm = d => { if (!d) return null; let mx = 0; for (let i = 0; i < d.length; i += 97) mx = Math.max(mx, d[i]); return mx > 1.5 ? 1 / 255 : 1; };
    const kW = norm(Wt), kR = norm(Rk), kB = norm(Ws), kE = norm(Ex);
    const [ox, , oz] = f.origin, X0 = ox + dx * 0.5, Z0 = oz + dx * 0.5, X1 = ox + (nx - 0.5) * dx, Z1 = oz + (nz - 0.5) * dx;
    let area = [X0, Z0, X1, Z1];
    if (s.area.length) {
      const a = s.area;
      if (a.length !== 4 || !a.every(x => typeof x === 'number' && Number.isFinite(x)) || !(a[2] > a[0] && a[3] > a[1])) ctx.fail('setting_value', `desertscatter: area must be [x0, z0, x1, z1] with x1 > x0 and z1 > z0, got ${JSON.stringify(a).slice(0, 80)}.`);
      // (clipped to the field: nothing grows off it)
      area = [Math.max(a[0], X0), Math.max(a[1], Z0), Math.min(a[2], X1), Math.min(a[3], Z1)];
      if (!(area[2] > area[0] && area[3] > area[1])) ctx.fail('setting_value', `desertscatter: area ${JSON.stringify(a)} is off the field (${[X0, Z0, X1, Z1].map(x => +x.toFixed(3)).join(', ')}).`);
    }
    const env = (x, z) => {
      const S = at(Math.min(X1, Math.max(X0, x)), Math.min(Z1, Math.max(Z0, z)));
      let slope = 0;
      if (H) { const e = dx, hx = (at(Math.min(X1, x + e), z)(H) - at(Math.max(X0, x - e), z)(H)) / (2 * e), hz = (at(x, Math.min(Z1, z + e))(H) - at(x, Math.max(Z0, z - e))(H)) / (2 * e); slope = Math.min(1, Math.hypot(hx, hz) / 0.6); }
      return { water: Wt ? S(Wt) * kW : 0, rock: Rk ? S(Rk) * kR : 0, wash: Ws ? S(Ws) * kB : 0, exclude: Ex ? S(Ex) * kE : 0, height: H ? S(H) : 0, slope };
    };
    const sp = Object.fromEntries(s.species.map(n => { if (!Object.hasOwn(DESERT_SPECIES, n)) ctx.fail('setting_value', `desertscatter: unknown species '${n}'.`, { hint: `Species: ${Object.keys(DESERT_SPECIES).join(', ')}.` }); return [n, DESERT_SPECIES[n]]; }));
    const r = desertScatter({ area, at: env, species: sp, seed: s.seed, density: s.density, densities: s.densities, competition: s.competition, between: s.between, nurse: s.nurse });
    const n = r.plants.length, P = new Float32Array(n * 3), mem = ctx.alloc ? ctx : nodeMemory(ctx.limits, 'desertscatter'), A = () => mem.alloc(Float32Array, n, "the plants' attributes");
    const spc = A(), size = A(), variant = A(), scale = A(), yaw = A(), nurse = A(), colony = A();
    r.plants.forEach((p, i) => {
      P[i * 3] = p.x; P[i * 3 + 1] = p.y; P[i * 3 + 2] = p.z; spc[i] = p.species; size[i] = p.size; scale[i] = p.scale; yaw[i] = p.yaw; nurse[i] = p.nurse; colony[i] = p.colony;
      const nv = s.variants[r.species[p.species]] ?? 0; variant[i] = nv ? Math.min(nv - 1, Math.floor(p.size * nv)) : 0;
    });
    const g = Geometry.fromPositions(P);
    for (const [k, d] of Object.entries({ species: spc, size, variant, scale, yaw, nurse, colony })) g.points.set(k, 'f32', 1, d);
    const ce = {};
    r.species.forEach((name, i) => { if (r.counts[name] >= 10) ce[name] = +nearestNeighbour(r.plants, { species: i, area, edge: 4 }).R.toFixed(3); });
    g.detail.desertscatter = { species: r.species, counts: r.counts, count: n, density: r.stats.density, clarkEvans: ce, area };
    return g;
  },
};

export default [desertplant, desertscatter];
export { SPECIES };
