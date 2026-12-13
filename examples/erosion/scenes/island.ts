// An island worn by rain: fractal hills, eroded on the GPU (the erode op: rain carves the slopes, sediment fills the valleys
// and the shallows, steep faces slump back to the talus angle). The sea is drawn as water up to sea level.
//   daedala test examples/erosion/scenes/island.ts
//   daedala render examples/erosion/scenes/island.ts island --view persp
import { graph } from 'daedala';

const SEA = 4;
export default graph('eroded-island', g => {
  const dome = g.heightfield('dome', { size: [128, 128], dx: 0.5, layers: { height: '34 * exp(-(x * x + z * z) / 1400) - 3' } });
  const rough = g.fieldnoise('rough', dome, { amplitude: 30, size: 45, octaves: 6, roughness: 0.5, seed: 9 });
  const worn = g.erode('worn', rough, { iterations: 4000, capacity: 2, thermalRate: 0.05, evaporation: 0.05, rain: 0.004, seaLevel: SEA, talus: 38 });
  // for the picture: water only in the sea
  const island = g.fieldwrangle('island', worn, { reads: ['height'], writes: ['water'], params: { sea: SEA }, code: ({ n, height, water, params: p }) => { for (let i = 0; i < n; i++) water[i] = Math.max(p.sea - height[i], 0); } });
  g.assert('worn_not_lost', worn, { expect: ['approx(detail.erode.mass, detail.erode.mass0, 1e-4)', 'detail.erode.eroded > 100', 'detail.erode.maxSlopeDeg < 70'], values: ['detail.erode'] });
  g.output(island);
});
