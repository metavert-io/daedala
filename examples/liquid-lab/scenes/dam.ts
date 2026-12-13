// The dam break: a column of water 0.9 m long and 0.9 m tall across the tank's whole width, released at t = 0 (the page lifts
// a gate), runs down the tank round a concrete block, climbs the far wall, falls back and sloshes. The liquid op (FLIP/APIC
// on the GPU), the block as its obstacle (the tank scene's sdf), whitewater where it breaks.
// - Volume: no particle is lost but the few that spill over the far wall's rim (the tank is open at the top: the run-up on
//   the far wall reaches it), and the volume the liquid fills stays within 1 % of the start, less what spilled, through the
//   impacts.
// - The front: between t = 0.2 and 0.4 s it runs faster than a wave on still water of the column's depth (c0 = sqrt(g h0) =
//   2.97 m/s) and slower than Ritter's ideal front, 2 c0 (no real front reaches it).
// - It reaches the far wall within 0.8 s and runs up it higher than the column stood.
//
//   daedala test scenes/dam.ts            daedala params set tankDx=0.03 && daedala test scenes/dam.ts
import { graph } from 'daedala';
import { TANK, DAM, nothing } from './lib.ts';
import { buildTank, tankDx } from './tank.ts';

// the run; with a cache dir (the bake), the same run written as a streamed cache for the page's baked playback
export function buildDam(g: any, cache: any = null) {
  return g.once(cache ? 'dam_baked' : 'dam', () => {
    const { blockSdf } = buildTank(g), dx = cache?.dx ?? tankDx(g), [LX, LY, LZ] = TANK.size;
    const dam = g.liquid(cache ? 'dam_baked' : 'dam', [nothing(g), blockSdf], {
      min: [0, 0, 0], max: [LX, LY, LZ], dx, seconds: cache ? cache.seconds : DAM.seconds, fps: 30, substeps: 2, maxSubsteps: 16,
      fills: [{ min: [0, 0, 0], max: [DAM.column[0], DAM.column[1], LZ] }], track: !cache,
      ...(cache ? { whitewater: true, whitewaterOptions: { count: 120000 }, cache: { dir: cache.dir, fps: cache.fps, whitewater: true, ...(cache.surface ? { surface: cache.surface } : {}) } } : {}),
    });
    return { dam };
  });
}

export default graph('dam-break', g => {
  const { dam } = buildDam(g);
  const c0 = Math.sqrt(9.81 * DAM.column[1]).toFixed(4), front = '(detail.liquid.series[12].max[0] - detail.liquid.series[6].max[0]) / 0.2';
  const Vp = (tankDx(g) ** 3 / 8).toExponential(6), kept = `(detail.liquid.volume0 - detail.liquid.left * ${Vp})`;
  g.assert('keeps_every_particle', dam, { expect: ['detail.liquid.particles + detail.liquid.left == detail.liquid.series[0].particles', 'detail.liquid.left < 0.03 * detail.liquid.series[0].particles'], values: ['detail.liquid.particles', 'detail.liquid.left', 'detail.liquid.substeps'] });
  g.assert('keeps_its_volume', dam, { expect: [`detail.liquid.volumeMin > 0.99 * ${kept}`, 'detail.liquid.volumeMax < 1.01 * detail.liquid.volume0'], values: [`detail.liquid.volumeMin / ${kept}`, 'detail.liquid.volumeMax / detail.liquid.volume0', 'detail.liquid.left'] });
  g.assert('front_between_c0_and_ritter', dam, { expect: [`${front} > ${c0}`, `${front} < 2 * ${c0}`], values: [`${front} / ${c0}`, 'detail.liquid.series[6].max[0]', 'detail.liquid.series[12].max[0]'] });
  g.assert('climbs_the_far_wall', dam, { expect: [`detail.liquid.series[24].max[0] > ${TANK.size[0] - 0.05}`, `max(detail.liquid.series[27].max[1], detail.liquid.series[30].max[1], detail.liquid.series[33].max[1]) > ${DAM.column[1]}`], values: ['detail.liquid.series[24].max', 'detail.liquid.series[27].max[1]', 'detail.liquid.series[30].max[1]', 'detail.liquid.series[33].max[1]'] });
  g.output(dam);
});
