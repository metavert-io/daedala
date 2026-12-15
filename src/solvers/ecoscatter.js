// Ecosystem scatter: plants placed by a density field and a mix of species per biome, plain JavaScript (Node and pages).
// Deterministic and tile-free: a lattice of candidate sites `spacing` apart, fixed in world coordinates; each site is kept
// with probability density x spacing^2 (its own hash), jittered within its cell, and given a species by the biome's shares,
// a size and a turn. Any tiling of the plane gives the same plants (a page can scatter only the tiles round the camera);
// sites are never closer than spacing x (1 - jitter).
//   scatterArea({ x0, z0, x1, z1, spacing, jitter, seed, density(x, z) -> stems/m^2, pick(x, z, r) -> species index (or -1),
//                 clump: { size (m), amount (0..1) }, most }) -> { x, z: Float32Array, species: Uint8Array, scale, turn: Float32Array, count }
//   most: the most plants it may keep (an op's node limits); past it, over_limit before another is kept. Default: no limit
//   but the lattice's (SCATTER_MAX_SITES).
// ECOSYSTEMS: per biome code (daedala/solvers/climate BIOMES), the species and their shares, for a temperate coast.
import { hash01 } from '../rand.js';
import { overLimit } from '../geo/limits.js';

export const SPECIES = ['oak', 'beech', 'birch', 'pine', 'spruce', 'fir', 'alder', 'willow', 'shrub', 'juniper'];
export const ECOSYSTEMS = {
  2: [['alder', 0.5], ['willow', 0.4], ['shrub', 0.1]],                     // marsh
  3: [['oak', 0.5], ['shrub', 0.3], ['birch', 0.2]],                        // grassland (hedges and lone trees)
  4: [['oak', 0.45], ['beech', 0.35], ['birch', 0.1], ['alder', 0.1]],      // broadleaf forest
  5: [['beech', 0.3], ['oak', 0.2], ['pine', 0.25], ['spruce', 0.15], ['birch', 0.1]],   // mixed
  6: [['spruce', 0.45], ['fir', 0.3], ['pine', 0.2], ['birch', 0.05]],      // conifer
  7: [['fir', 0.45], ['spruce', 0.35], ['alder', 0.2]],                     // temperate rainforest
  8: [['shrub', 0.6], ['juniper', 0.25], ['birch', 0.1], ['pine', 0.05]],   // heath and scrub
  9: [['shrub', 0.7], ['juniper', 0.3]],                                    // steppe
  10: [['juniper', 0.6], ['shrub', 0.4]],                                   // alpine meadow
};
export function pickSpecies(biome, r) {
  const list = ECOSYSTEMS[biome]; if (!list) return -1;
  let acc = 0; for (const [name, share] of list) { acc += share; if (r < acc) return SPECIES.indexOf(name); }
  return SPECIES.indexOf(list[list.length - 1][0]);
}

// the most lattice sites one call visits (a 16 km square at 2 m spacing)
export const SCATTER_MAX_SITES = 1 << 26;
export function scatterArea(o) {
  const s = o.spacing ?? 4, jit = Math.max(0, Math.min(1, o.jitter ?? 0.8)), seed = o.seed ?? 1;
  if (!(s > 0) || ![o.x0, o.z0, o.x1, o.z1].every(Number.isFinite)) overLimit(`ecoscatter: spacing ${s} over [${o.x0}, ${o.z0}, ${o.x1}, ${o.z1}] is not an area to sample`, 'Give a positive spacing and an area of four finite numbers.');
  const i0 = Math.floor(o.x0 / s), i1 = Math.ceil(o.x1 / s) - 1, k0 = Math.floor(o.z0 / s), k1 = Math.ceil(o.z1 / s) - 1;
  // (every lattice site is visited: an area and spacing that ask for more of them than a field could hold are refused first)
  const sites = Math.max(0, i1 - i0 + 1) * Math.max(0, k1 - k0 + 1);
  if (sites > SCATTER_MAX_SITES) overLimit(`ecoscatter: ${sites} lattice sites (an area ${(o.x1 - o.x0).toFixed(0)} x ${(o.z1 - o.z0).toFixed(0)} m at ${s} m spacing), more than ${SCATTER_MAX_SITES}`, 'A larger spacing, or a smaller area.');
  const X = [], Z = [], SP = [], SC = [], TU = [], most = o.most ?? Infinity;
  const clumpAt = o.clump ? (x, z) => { const g = o.clump.size, cx = Math.floor(x / g), cz = Math.floor(z / g); return 1 + o.clump.amount * (2 * hash01(seed, cx, cz, 7) - 1); } : () => 1;
  for (let k = k0; k <= k1; k++) for (let i = i0; i <= i1; i++) {
    // the site's own position: its cell's centre plus jitter, so it is the same whatever area asks for it
    const x = (i + 0.5 + (hash01(seed, i, k, 1) - 0.5) * jit) * s, z = (k + 0.5 + (hash01(seed, i, k, 2) - 0.5) * jit) * s;
    if (x < o.x0 || x >= o.x1 || z < o.z0 || z >= o.z1) continue;
    const d = o.density(x, z) * clumpAt(x, z);
    if (!(d > 0) || hash01(seed, i, k, 3) >= d * s * s) continue;
    const sp = o.pick ? o.pick(x, z, hash01(seed, i, k, 4)) : 0; if (sp < 0) continue;
    if (X.length >= most) overLimit(`ecoscatter would keep more than ${most} plants over [${o.x0}, ${o.z0}, ${o.x1}, ${o.z1}] at ${s} m spacing, more than a node may have (GEO_LIMITS.points, seven values a plant within GEO_LIMITS.values)`, 'A larger spacing, a lower maxDensity, or a smaller area.');
    X.push(x); Z.push(z); SP.push(sp); SC.push(0.75 + 0.5 * hash01(seed, i, k, 5)); TU.push(hash01(seed, i, k, 6) * Math.PI * 2);
  }
  return { x: Float32Array.from(X), z: Float32Array.from(Z), species: Uint8Array.from(SP), scale: Float32Array.from(SC), turn: Float32Array.from(TU), count: X.length };
}
