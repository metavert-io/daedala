// The set: the turned stone plinth the figure stands on, and the blossom the page instances at the vein ends.
//   daedala test scenes/set.ts
//   daedala render scenes/set.ts plinth --view persp
//   daedala render scenes/set.ts blossom --view top --color part
import { graph } from 'daedala';

// a low turned drum: a softened top edge, a straight side, a small step in to a recessed foot. Its top is at y = 0.02, so the
// figure's flattened foot (0 to 3 cm) sits in it
export function buildPlinth(g: any) {
  return g.once('plinth', () => g.generate('plinth', {
    params: {
      sides: 160,
      // [radius, height] from the top's middle, over the edge and down the side, to the middle underneath
      profile: [[0, 0.02], [0.96, 0.02], [1.0, 0.016], [1.025, 0.005], [1.038, -0.012], [1.042, -0.035], [1.042, -0.16], [1.036, -0.176], [1.02, -0.186],
        [0.985, -0.19], [0.975, -0.2], [0.972, -0.215], [0.972, -0.33], [0, -0.33]],
    },
    code: ({ params: p, kit }) => kit.lathe(p.profile, p.sides).outward().build({ uvs: false }),
  }));
}

// one blossom (the leaf op's cherry blossom: five notched petals, the eye, stamens, calyx), about two units across, turned
// to face +y; part 0 the petals, 1 the stamens and the eye (the wood the leaf op marks)
export function buildBlossom(g: any) {
  return g.once('blossom', () => {
    const flower = g.transform('blossom_up', g.leaf('blossom_leaf', { preset: 'blossom', size: 2, seed: 3 }), { rotate: [-90, 0, 0] });
    return g.wrangle('blossom', flower, { reads: ['wood'], writes: { part: 'f32' }, code: ({ n, wood, part }) => { for (let i = 0; i < n; i++) part[i] = wood[i] > 0.75 ? 1 : 0; } });
  });
}

export default graph('set', g => {
  const plinth = buildPlinth(g), blossom = buildBlossom(g);
  g.assert('plinth_closed', plinth, { expect: ['mesh.openEdges == 0', 'bbox.max.y > 0.0199', 'bbox.max.y < 0.0201', 'bbox.size.x > 2.0', 'bbox.size.x < 2.1'], values: ['bbox.size', 'points'] });
  g.assert('blossom_faces_up', blossom, { expect: ['points > 500', 'bbox.size.x > 1.6', 'bbox.size.y < 0.5', 'bbox.min.y > -0.05', 'point.part.max == 1', 'point.part.mean < 0.5'], values: ['bbox.size', 'point.part.mean'] });
  g.output(plinth, blossom);
});
