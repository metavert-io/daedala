// A stone ball cut into Voronoi pieces (the fracture op), pulled apart from its centre so the cuts show; each piece coloured.
//   daedala test examples/destruction/scenes/fracture-ball.ts
//   daedala render examples/destruction/scenes/fracture-ball.ts exploded --view persp --color shade
import { graph } from 'daedala';

export default graph('fractured-ball', g => {
  const ball = g.noise('stone', g.sphere('ball', { radius: 1, rows: 32, cols: 64 }), { direction: 'normal', amplitude: 0.12, frequency: 1.6, seed: 4 });
  const pieces = g.fracture('pieces', ball, { count: 28, seed: 2 });
  const exploded = g.wrangle('exploded', pieces, {
    reads: ['P', 'centre'], writes: { P: 'f32x3', shade: 'f32' },
    code: ({ n, P, centre, shade }) => { for (let i = 0; i < n; i++) { for (let c = 0; c < 3; c++) P[i * 3 + c] += centre[i * 3 + c] * 0.4; shade[i] = Math.abs(Math.sin(centre[i * 3] * 9.1 + centre[i * 3 + 1] * 4.7 + centre[i * 3 + 2] * 6.3)); } },
  });
  g.assert('pieces_closed', pieces, { expect: ['mesh.openEdges == 0', 'detail.fracture.pieces == 28', 'approx(detail.fracture.piecesVolume, detail.fracture.volume, 1e-4)'], values: ['detail.fracture'] });
  g.output(exploded);
});
