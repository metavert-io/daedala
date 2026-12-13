// A tower as an impostor: one building from the facade op, coloured by material, photographed from 144 directions over the
// upper hemisphere into atlases (colour, normal, depth) that a page draws as one camera-facing quad per tower. A few hundred
// towers then cost about as much as a few hundred quads (daedala/nodes/impostor).
//
//   daedala test scenes/impostor.ts
//   in a script (bake.mjs):  writeImpostor((await cook(g)).values.get('tower_imp'), 'web/public/data/impostor/tower')
//   in a page (main.js):     const atlas = await loadImpostorAtlas('data/impostor/tower.json');
//                            const towers = createImpostors(atlas, { capacity: 600 }); towers.set(k, x, y, z, scale, turn, 0, 1)
import { graph } from 'daedala';

// ---------------------------------------------------------------- the tower: a 12 x 10 m footprint, 38 m tall
export function buildTower(g) {
  return g.once('tower', () => {
    const lot = g.generate('lot', { code: () => ({ P: [-6, 0, -5, 6, 0, -5, 6, 0, 5, -6, 0, 5], polys: [[0, 1, 2, 3]] }) });
    const tagged = g.wrangle('tagged', lot, { over: 'prim', writes: { height: 'f32', front: 'f32x3' }, code: ({ n, height, front }) => { for (let i = 0; i < n; i++) { height[i] = 38; front[i * 3 + 2] = 1; } } });
    const tower = g.facade('tower', tagged, { seed: 3, cornice: 0.5 });
    // albedo (Cd, linear) and roughness by material: walls, frames, glass, trim, shop glass, shutters, ... (see city-block.ts)
    return g.wrangle('painted', tower, {
      reads: ['mat'], writes: { Cd: 'f32x3', roughness: 'f32' },
      params: { colors: [[0.42, 0.36, 0.3], [0.08, 0.08, 0.09], [0.05, 0.07, 0.09], [0.55, 0.52, 0.48], [0.06, 0.08, 0.1], [0.3, 0.3, 0.32], [0.15, 0.1, 0.08], [0.2, 0.2, 0.21], [0.4, 0.38, 0.35], [0.25, 0.25, 0.25], [0.12, 0.08, 0.06], [0.5, 0.5, 0.5], [0.9, 0.2, 0.1], [0.1, 0.1, 0.1]] },
      code: ({ n, mat, Cd, roughness, params }) => {
        for (let i = 0; i < n; i++) { const m = Math.round(mat[i]); Cd.set(params.colors[m] ?? params.colors[0], i * 3); roughness[i] = m === 2 || m === 4 ? 0.15 : 0.85; }
      },
    });
  });
}

// ---------------------------------------------------------------- the impostor: 12 x 12 views, 96 texels across each
export function buildImpostor(g) {
  return g.once('impostor', () => g.impostor('tower_imp', buildTower(g), { frames: 12, size: 96, across: 'tall' }));
}

export default graph('impostor', g => {
  const imp = buildImpostor(g);
  // the atlas is 12 frames of 96 texels across; 'tall' frames span the tower's width, not its whole bounding sphere, so
  // they come out taller than wide with the same texel size both ways (about 17 cm)
  g.assert('baked', imp, {
    expect: ['detail.impostor.W == 1152', 'detail.impostor.H > detail.impostor.W', 'detail.impostor.coverage > 0.2', 'detail.impostor.radius > 19'],
    values: ['detail.impostor.H', 'detail.impostor.coverage', 'detail.impostor.radius', 'detail.impostor.extent'],
  });
  g.output(imp);
});
