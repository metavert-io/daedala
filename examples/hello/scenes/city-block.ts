// A city block from footprints, with the facade op: a row of towers along a street (x = 0, running along z) with their
// shopfronts on it, set-back windows, ledges, units under the windows, parapets and roof clutter; a second row behind
// drawn flat (lod 1), as distant buildings would be. Every point carries `mat` (0 wall, 1 frame, 2 glass, 3 trim, 4 shop
// glass, 5 shutter, 6 fascia, 7 roof, 8 parapet, 9 roof stuff, 10 door, 11 unit, 12 beacon), which the page shades by.
//
//   daedala test scenes/city-block.ts
//   daedala render scenes/city-block.ts block --view persp --color mat
import { graph } from 'daedala';

// ---------------------------------------------------------------- the lots: footprints as closed polygons at y = 0
export function buildLots(g) {
  return g.once('lots', () => {
    const seed = g.param('block_seed', { type: 'int', default: 7, min: 0, max: 999, doc: 'The city block\'s lots, heights and styles.' });
    // seven to nine lots along the street (x < 0), each 7 to 13 m wide; three deeper ones behind
    const lots = g.generate('lots', { seed, code: ({ randf }) => {
      const P: number[] = [], polys: number[][] = [];
      const lot = (x0: number, x1: number, z0: number, z1: number) => { const b = P.length / 3; P.push(x0, 0, z0, x1, 0, z0, x1, 0, z1, x0, 0, z1); polys.push([b, b + 1, b + 2, b + 3]); };
      let z = 0, k = 0;
      while (z < 60) { const w = 7 + randf(++k) * 6; lot(-14 - randf(++k) * 6, -1, z, z + w); z += w + 0.4 + randf(++k); }
      for (let q = 0; q < 3; q++) lot(-34, -24, q * 20, q * 20 + 18);
      return { P, polys };
    } });
    // Prim attributes the facade op reads per building: its height, which way its front faces (+x, the street), its level
    // of detail, and any of the op's own settings by name, so each building gets a style of its own.
    return g.wrangle('tagged', lots, {
      over: 'prim', seed,
      writes: { height: 'f32', lod: 'f32', front: 'f32x3', balconies: 'f32', bayWindows: 'f32', cornice: 'f32', fins: 'f32', ribbon: 'f32', units: 'f32' },
      code: ({ n, height, lod, front, balconies, bayWindows, cornice, fins, ribbon, units, randf }) => {
        for (let i = 0; i < n; i++) {
          const far = i >= n - 3, style = Math.floor(randf(i + 50) * 4);   // 0 plain, 1 balconies, 2 bay windows, 3 offices
          height[i] = far ? 40 + Math.round(randf(i + 3) * 30) : 14 + Math.round(randf(i + 9) * 32);
          lod[i] = far ? 1 : 0;
          front[i * 3] = 1;
          balconies[i] = style === 1 ? 0.35 : 0;
          bayWindows[i] = style === 2 ? 0.4 : 0;
          ribbon[i] = style === 3 ? 1 : 0;
          fins[i] = style === 3 ? 0.25 : 0;
          cornice[i] = style === 0 ? 0.6 : 0;
          units[i] = style === 3 ? 0 : 0.25;
        }
      },
    });
  });
}

// ---------------------------------------------------------------- the buildings
export function buildBlock(g) {
  return g.once('block', () => {
    const seed = g.param('block_seed', { type: 'int', default: 7, min: 0, max: 999, doc: 'The city block\'s lots, heights and styles.' });
    return g.facade('block', buildLots(g), { seed });
  });
}

export default graph('city-block', g => {
  const block = buildBlock(g);
  g.assert('block_built', block, {
    expect: ['detail.facade.buildings >= 8', 'detail.facade.windows > 500', 'detail.facade.shopfronts > 3'],
    values: ['detail.facade.buildings', 'detail.facade.windows', 'detail.facade.shopfronts', 'detail.facade.polygons'],
  });
  // standing on the ground, no taller than the tallest lot plus its roof clutter, every material id known
  g.assert('block_in_bounds', block, { expect: ['within(bbox.min.y, 0, 0.01)', 'bbox.max.y < 80', 'point.mat.max <= 13'], values: ['bbox.size'] });
  g.output(block);
});
