// How waves break, by the surf similarity (Iribarren) number xi0 = tan(b) / sqrt(H0 / L0) (Battjes 1974, "Surf similarity",
// Proc. 14th Coastal Engineering Conference: spilling below 0.5, plunging from 0.5 to 3.3, collapsing and surging above;
// L0 = g T^2 / (2 pi), H0 the deep-water height), in the 3D liquid (the liquid op's sea, waves from the x0 side, the flume's
// bed a height field), measured by its overturn measure: the largest air pocket an overturning lip encloses, in the planes
// along the flume. Laboratory scale (Froude similarity: the barrel's reef is the same at about 25 times these lengths):
// - plunging: a 1:8 slope, waves 0.15 m high in 0.5 m of water, period 2.4 s: L0 9.0 m, xi0 about 1.0. The lip must throw
//   and land, closing a pocket at least a quarter of the wave's height tall (chosen: the cavity a plunging jet encloses is a
//   third to a half of the wave's height in laboratory photographs; the flume's cells are a twelfth of it).
// - spilling: a 1:40 slope, the same waves at a period of 1.2 s: L0 2.25 m, xi0 about 0.1. No pocket may close, and none
//   may stand more than 0.15 of the wave's height (two cells: the foam of a spilling crest leaves no cavity); and none
//   reaches the quarter of the wave's height the plunging lip must enclose.
// Measured 2026-12-20 (one run): plunging, the largest pocket 0.19 m tall (1.25 H), 0.025 m^2, closed in 72 of 289
// measures; spilling, 9 pockets of two cells or more in 145 measures, 4 closed, the largest 0.025 m (0.17 H), 0.0009 m^2.
import { graph } from 'daedala';

export default graph('iribarren', g => {
  const flume = (name: string, slope: number, period: number, length: number) => {
    // still water 0.5 m deep from x = 0 to 2, then the slope up past the shoreline
    const bed = g.heightfield(`${name}_bed`, { size: [length, 0.1], dx: 0.0125, center: [length / 2, 0.025], layers: { height: `min(-0.5 + max(x - 2, 0) * ${slope}, 0.4)` } });
    return g.liquid(name, [g.points(`${name}_nothing`, { positions: [] }), bed], {
      min: [0, -0.55, 0], max: [length, 0.45, 0.05], dx: 0.0125, seconds: 8 * period, fps: 60, substeps: 1, maxSubsteps: 8, pressure: 'multigrid', cycles: 3,
      sea: { waves: { height: 0.15, period, depth: 0.5 }, sides: ['x0'], band: 1, overturn: 'x' },
    });
  };
  const plunge = flume('plunging', 1 / 8, 2.4, 7.5), spill = flume('spilling', 1 / 40, 1.2, 23);
  g.assert('plunging_lip_encloses_air', plunge, { expect: ['detail.liquid.sea.overturn.closed > 0', 'detail.liquid.sea.overturn.largest.height >= 0.25 * 0.15'], values: ['detail.liquid.sea.overturn'] });
  g.assert('spilling_crest_encloses_none', spill, {
    expect: ['detail.liquid.sea.overturn.closed == 0', '(detail.liquid.sea.overturn.found == 0) || (detail.liquid.sea.overturn.largest.height <= 0.15 * 0.15)'], values: ['detail.liquid.sea.overturn'],
    known: '2026-12-20: the spilling crest traps air at the grid\'s own scale: in 4 of 145 measures a closed pocket, the largest 2 cells (0.025 m, 0.17 of the wave\'s height) tall and 0.0009 m^2 (0.04 H^2): the bubbles a spilling roller entrains, which a bound of two cells did not allow for. No cavity near the plunging lip\'s (0.19 m, 1.25 H, measured the same way)',
  });
  // (and the two told apart by the same bound: the plunging lip's cavity stands a quarter of the wave's height or more, the
  // spilling crest's stays under it)
  g.assert('plunging_and_spilling_told_apart', spill, { expect: ['(detail.liquid.sea.overturn.found == 0) || (detail.liquid.sea.overturn.largest.height < 0.25 * 0.15)'], values: ['detail.liquid.sea.overturn'] });
});
