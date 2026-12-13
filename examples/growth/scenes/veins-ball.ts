// Veins grown over a lumpy ball (the shortestpath op): 600 tips drain to two roots along the cheapest routes through a noise
// cost, so they merge like rivers; each vein is as thick as the tips it feeds (flow^0.4).
//   daedala test examples/growth/scenes/veins-ball.ts
//   daedala render examples/growth/scenes/veins-ball.ts veins --view persp --color width
import { graph } from 'daedala';

export default graph('veins', g => {
  const ball = g.subdivide('fine', g.noise('lumpy', g.sphere('ball', { radius: 1, rows: 40, cols: 80 }), { direction: 'normal', amplitude: 0.15, frequency: 1.3, seed: 6 }), { levels: 1 });
  const ground = g.wrangle('cost_and_ends', ball, {
    reads: ['P'], writes: { cost: 'f32', root: 'f32', tip: 'f32' }, seed: 1,
    code: ({ n, P, cost, root, tip, noise, randf }) => {
      let lo = 0; for (let i = 0; i < n; i++) if (P[i * 3 + 1] < P[lo * 3 + 1]) lo = i;
      let hi = 0; for (let i = 0; i < n; i++) if (P[i * 3 + 1] > P[hi * 3 + 1]) hi = i;
      for (let i = 0; i < n; i++) { const b = noise(P[i * 3] * 2.5, P[i * 3 + 1] * 2.5, P[i * 3 + 2] * 2.5); cost[i] = 0.2 + 12 * b * b; tip[i] = randf(i + 0.5) < 600 / n ? 1 : 0; }
      root[lo] = 1; root[hi] = 1; tip[lo] = 0; tip[hi] = 0;
    },
  });
  const tree = g.shortestpath('tree', ground, { from: 'root > 0.5', to: 'tip > 0.5', cost: 'cost' });
  const veins = g.wrangle('widths', tree, { reads: ['flow'], writes: { width: 'f32', pscale: 'f32' }, code: ({ n, flow, width, pscale }) => { for (let i = 0; i < n; i++) { width[i] = flow[i] ** 0.4; pscale[i] = 0.004 * width[i]; } } });
  const tubes = g.sweep('veins', g.smooth('relaxed', veins, { iterations: 6, keepVolume: false }), { divisions: 6, caps: false });
  g.assert('rivers_merge', tree, { expect: ['detail.shortestpath.unreached == 0', 'detail.shortestpath.curves < detail.shortestpath.ends', 'detail.shortestpath.maxFlow > 150'], values: ['detail.shortestpath'] });
  g.output(tubes, ball);
});
