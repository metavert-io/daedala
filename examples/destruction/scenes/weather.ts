// How weathered each point of the intact temple is, for the page's marble: ambient occlusion (how much of the sky round its
// normal a point sees, within 2.5 m: creases, the undersides of the cornice, between the columns) and shelter (how much of the
// sky straight above it is hidden: where rain never washes the stone and grime gathers). Measured on the outer faces of the
// pieces (the cut faces are fresh stone) against the intact temple and the ground, with the occlusion op.
//
//   daedala test scenes/weather.ts
//   daedala render scenes/weather.ts weathered --color ao
import { graph } from 'daedala';
import { buildPieces } from './collapse.ts';

export function buildWeather(g: any) {
  return g.once('weather', () => {
    const { stones, platform, pieces } = buildPieces(g);
    const ground = g.box('ground_slab', { size: [120, 1, 120], center: [0, -0.5, 0] });
    const intact = g.merge('intact', [stones, platform]);
    // each point's number before the cut faces go, so the bake can find it again
    const numbered = g.wrangle('numbered', pieces, { writes: { pid: 'i32' }, code: ({ n, pid }: any) => { for (let i = 0; i < n; i++) pid[i] = i; } });
    const outer = g.blast('outer_faces', numbered, { select: 'inside == 1', class: 'prim' });
    const measure = (name: string, target: any, self: boolean) => {
      const ao = g.occlusion(`${name}_ao`, [target, intact, ground], { rays: 32, distance: 2.5, self, bias: 0.004, seed: 2 });
      const up = g.wrangle(`${name}_up`, ao, { writes: { N: 'f32x3' }, code: ({ n, N }: any) => { for (let i = 0; i < n; i++) { N[i * 3] = 0; N[i * 3 + 1] = 1; N[i * 3 + 2] = 0; } } });
      return g.occlusion(`${name}_sky`, [up, intact], { rays: 16, distance: 30, self, bias: 0.004, attribute: 'sky', seed: 3 });
    };
    // the pieces' outer faces are the intact temple's own surface, which shades them; the platform shades itself
    const weathered = measure('pieces', outer, false);
    const platformWeathered = measure('platform', platform, false);
    return { weathered, platformWeathered };
  });
}

export default graph('weather', g => {
  const { weathered, platformWeathered } = buildWeather(g);
  // (faces that lie on another stone, the joints, see nothing: they pull the means down but are never seen)
  g.assert('ao_range', weathered, { expect: ['point.ao.min >= 0', 'point.ao.max <= 1', 'point.ao.nan == 0', 'point.ao.mean > 0.4', 'point.ao.mean < 0.9', 'point.sky.mean > 0.05', 'point.sky.mean < 0.6'], values: ['point.ao', 'point.sky', 'points'] });
  g.assert('platform_range', platformWeathered, { expect: ['point.ao.mean > 0.25', 'point.ao.max > 0.99', 'point.sky.max > 0.8'], values: ['point.ao', 'point.sky'] });
  g.output(weathered);
});
