// Micro-relief (the microrelief op, daedala/ground/relief) against what must hold.
// - Flat sites: on a site the ground is exactly the field it was given (the relief adds nothing there, to the last bit).
// - Coppice mounds trail downwind: sand caught by a shrub drifts to its lee, so a mound's height lies downwind of its
//   shrub (its centroid along the wind, in the mound's radii, is positive; about 0.3 for a tail 1.3 to 1.9 radii long).
// - The relief stays within what it was asked for: swells under 10 cm a scale, mounds at most 24 cm, hollows and rills a
//   few centimetres deep.
import { graph } from 'daedala';

export default graph('microrelief', g => {
  const ground = g.heightfield('ground', { size: [56, 56], dx: 0.08, layers: { height: '0.012 * z + 0.004 * x' } });
  const camp = g.microrelief('camp', ground, {
    seed: 2417, sites: [{ id: 'ring', at: [0, 0], r: 1.15 }, { id: 'tent', at: [-6.5, -3.5], r: 2.3 }, { id: 'pile', at: [2.6, -1.2], r: 0.7 }],
    routes: [[[0, 0], [-6.5, -3.5]], [[0, 0], [2.6, -1.2]]], downwind: [0.342, 0.94],
  });
  g.assert('sites_stay_flat', camp, { expect: ['detail.microrelief.siteChange == 0', 'detail.microrelief.counts.mounds == 66'], values: ['detail.microrelief.siteChange', 'detail.microrelief.counts'] });
  g.assert('mounds_trail_downwind', camp, { expect: ['detail.microrelief.tails > 0.15', 'detail.microrelief.tails < 0.6'], values: ['detail.microrelief.tails'] });
  g.assert('relief_in_range', camp, { expect: ['detail.microrelief.added[1] < 0.45', 'detail.microrelief.added[0] > -0.3', 'fields.terrain.layers.sand.max > 0.9', 'fields.terrain.layers.settled.max == 1'], values: ['detail.microrelief.added'] });
});
