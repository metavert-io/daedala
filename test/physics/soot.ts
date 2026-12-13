// Soot (smoke's deposit, then weather): a block with an exhaust puffing warm smoke in front of its +z wall. The smoke rises up
// that wall and piles up against it; the weathering turns the pile into soot on that wall, while the wall facing away gets
// none. Walls are numbered by the footprint's edges: 0 faces -z, 1 +x, 2 +z, 3 -x.
import { graph } from 'daedala';

export default graph('soot', g => {
  const fp = g.generate('fp', { code: () => ({ P: [0, 0, 0, 10, 0, 0, 10, 0, 10, 0, 0, 10], polys: [[0, 1, 2, 3]] }) });
  const tagged = g.wrangle('tag', fp, { over: 'prim', writes: { height: 'f32' }, code: ({ n, height }) => { for (let i = 0; i < n; i++) height[i] = 12; } });
  const block = g.extrude('block', tagged, { heightAttrib: 'height' });
  const vent = g.points('vent', { positions: [[5, 1.5, 10.5]], attribs: { radius: [0.4], density: [3], temperature: [4], speed: [0.5] } });
  const fumes = g.smoke('fumes', [vent, block], { min: [-2, 0, -2], max: [12, 14, 14], dx: 0.4, seconds: 12, fps: 15, substeps: 1, iterations: 30, buoyancy: 0.6, dissipation: 0.05, deposit: true });
  g.assert('smoke_piles_up_against_the_block', fumes, { expect: ['fields.smoke.layers.deposit.max > 0'], values: ['fields.smoke.layers.deposit.max', 'detail.smoke.mass'] });
  const aged = g.weather('aged', [g.facade('facade', tagged, { shopfronts: 'none' }), fumes], {});
  g.assert('soot_on_the_wall_the_smoke_climbed', aged, { expect: ['detail.weather.soot', 'detail.weather.byWall[2].soot > 0.5', 'detail.weather.byWall[0].soot < 0.05'], values: ['detail.weather.byWall'] });
  g.output(aged);
});
