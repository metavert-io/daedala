// The forest and the boulders, scattered by rule over the maps (maps.ts): conifers on gentle, low, settled ground (none on
// scree, fresh silt, river beds, lakes or snow, thinning to a ragged treeline), in groves and clearings (ecoscatter);
// boulders on scree below the cliffs and a few on the fans (scatter). How much each ground cell is under trees is given
// back to the light (cover), for the dark forest floor.
//   daedala test scenes/forest.ts
import { graph } from 'daedala';
import { SIZE, buildParams, buildGrid } from './world.ts';
import { buildMasks, buildSnowline } from './maps.ts';

export function buildForestParams(g) {
  return g.once('forest-params', () => ({
    forest: g.param('forest', { type: 'number', default: 1, min: 0, max: 2, step: 0.05, doc: 'How dense the forest is (1: as shipped).' }),
  }));
}

// where trees stand (0..1) and the biome (6: conifer forest, whose ecosystem is spruce, fir, pine and a little birch)
export function buildVegetation(g) {
  return g.once('vegetation', () => {
    const p = buildParams(g);
    return g.fieldwrangle('vegetation', [buildGrid(g), buildMasks(g)], {
      writes: ['height', 'vegetation', 'biome', 'rocky'],
      seed: p.seed + 11, params: { sea: p.sea, treeline: buildSnowline(g) - 110 },
      code: ({ n, x, z, height, vegetation, biome, rocky, input, fbm, smooth, params: q }) => {
        const m = [...input(1).geo.fields.values()][0], L = k => m.layer(k);
        height.set(L('height'));
        const slope = L('slope'), acc = L('acc'), debris = L('debris'), silt = L('silt'), lakeext = L('lakeext'), snow = L('snow');
        for (let i = 0; i < n; i++) {
          const h = height[i], s = slope[i];
          const clump = 0.5 + 0.6 * fbm(x[i] / 1100, 0.2, z[i] / 1100, 3, 0.5) + 0.3 * fbm(x[i] / 260, 3.3, z[i] / 260, 2, 0.5);
          vegetation[i] = smooth(q.sea + 4, q.sea + 16, h) * (1 - smooth(q.treeline - 220, q.treeline, h + 180 * (clump - 0.5)))
            * (1 - smooth(26, 38, s)) * (1 - smooth(0.32, 0.55, acc[i])) * (1 - smooth(0.35, 0.7, debris[i]) * smooth(14, 26, s))
            * (1 - smooth(0.55, 0.85, silt[i])) * (1 - smooth(0.02, 0.2, lakeext[i])) * (1 - snow[i]) * smooth(0.34, 0.58, clump);
          biome[i] = 6;
          rocky[i] = smooth(0.3, 0.7, debris[i]) * smooth(16, 28, s) * (1 - smooth(40, 52, s)) * smooth(q.sea + 6, q.sea + 30, h) * (1 - smooth(0.4, 0.6, acc[i]))
            + 0.25 * smooth(0.5, 0.9, silt[i]) * smooth(q.sea + 6, q.sea + 30, h) * (1 - smooth(0.02, 0.2, lakeext[i]));
        }
      },
    });
  });
}

// trees: ecoscatter on the vegetation layer (spacing keeps trunks apart; groves and gaps from its clump)
export function buildTrees(g) {
  return g.once('trees', () => {
    const p = buildParams(g), f = buildForestParams(g);
    return g.ecoscatter('trees', buildVegetation(g), { densityLayer: 'vegetation', biomeLayer: 'biome', maxDensity: 0.0125 * f.forest, spacing: 6, jitter: 0.9, clump: { size: 70, amount: 0.35 }, seed: p.seed + 13 });
  });
}

// boulders: points scattered over a grid laid on the ground, weighted by the rocky layer
export function buildRocks(g) {
  return g.once('rocks', () => {
    const p = buildParams(g), veg = buildVegetation(g);
    const plane = g.grid('rock_ground', { size: [SIZE * 0.98, SIZE * 0.98], rows: 512, cols: 512 });
    const weighted = g.wrangle('rock_weights', [plane, veg], {
      reads: ['P'], writes: { P: 'f32x3', rocky: 'f32' },
      code: ({ n, P, rocky, input }) => { const f = input(1); for (let i = 0; i < n; i++) { rocky[i] = Math.max(0, f.sample('rocky', P[i * 3], P[i * 3 + 2])); P[i * 3 + 1] = f.sample('height', P[i * 3], P[i * 3 + 2]); } },
    });
    const pts = g.scatter('rock_points', weighted, { count: 26000, seed: p.seed + 17, densityAttrib: 'rocky' });
    return g.wrangle('rocks', [pts, veg], {
      reads: ['P'], writes: { P: 'f32x3', size: 'f32', yaw: 'f32', model: 'f32' },
      seed: p.seed + 19,
      code: ({ n, P, size, yaw, model, input, randf }) => {
        const f = input(1);
        for (let i = 0; i < n; i++) {
          P[i * 3 + 1] = f.sample('height', P[i * 3], P[i * 3 + 2]);
          size[i] = 3 + 9 * Math.pow(randf(i * 3 + 1), 1.6); yaw[i] = randf(i * 3 + 2) * Math.PI * 2; model[i] = randf(i * 3 + 3) < 0.5 ? 0 : 1;
        }
      },
    });
  });
}

// how much of each cell the crowns cover (for the dark ground under the forest), from the trees themselves
export function buildCover(g) {
  return g.once('cover', () => g.fieldwrangle('cover', [buildVegetation(g), buildTrees(g)], {
    writes: ['cover'],
    code: ({ n, nx, nz, dx, cover, input }) => {
      const t = input(1), P = t.P, ox = -nx * dx / 2, oz = -nz * dx / 2;
      for (let k = 0; k < t.n; k++) {
        const i = Math.floor((P[k * 3] - ox) / dx), j = Math.floor((P[k * 3 + 2] - oz) / dx);
        if (i >= 0 && j >= 0 && i < nx && j < nz) cover[j * nx + i] += 1;
      }
      const s = Float32Array.from(cover), tmp = new Float32Array(n);
      for (let pass = 0; pass < 3; pass++) {
        for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) { const c = j * nx + i; tmp[c] = (s[c - (i > 0 ? 1 : 0)] + 2 * s[c] + s[c + (i < nx - 1 ? 1 : 0)]) / 4; }
        for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) { const c = j * nx + i; s[c] = (tmp[c - (j > 0 ? nx : 0)] + 2 * tmp[c] + tmp[c + (j < nz - 1 ? nx : 0)]) / 4; }
      }
      // a crown about 5 m across over a 64 m^2 cell: two trees a cell is closed canopy
      for (let c = 0; c < n; c++) cover[c] = Math.min(1, s[c] * 0.55);
    },
  }));
}

export default graph('eroded-world-forest', g => {
  const trees = buildTrees(g), rocks = buildRocks(g), cover = buildCover(g);
  // a forest of the right size, every tree on land and none in the water; the boulders on the ground
  g.assert('forest_size', trees, { expect: ['points > 60000', 'points < 260000', 'bbox.min.y > 0'], values: ['points', 'detail.ecoscatter.perSpecies', 'bbox'] });
  g.assert('boulders', rocks, { expect: ['points == 26000', 'point.size.min >= 3', 'point.size.max <= 12'], values: ['points', 'point.size'] });
  g.assert('canopy', cover, { expect: ['fields.terrain.layers.cover.mean > 0.05', 'fields.terrain.layers.cover.max <= 1'], values: ['fields.terrain.layers.cover'] });
  g.output(trees, rocks, cover);
});
