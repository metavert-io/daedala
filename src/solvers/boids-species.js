// The boids solver's settings per species, their defaults, and what each does (no three.js here: ops read it eagerly).
export const SPECIES = {
  maxSpeed: 2, minSpeed: 0.3, cruise: 1, speedRate: 0.8,   // m/s; how fast (1/s) speed settles toward cruise
  maxForce: 4,                                            // m/s^2: the most it can turn or speed up
  radius: 2,                                              // m: neighbours it sees (matches heading and closes on its own kind)
  separation: 0.6, separate: 1.5, separateOthers: 1,      // m kept from others; weights (own kind, other kinds)
  align: 1, cohere: 0.6, alignZone: 0.6,                 // weights; the share of the way from separation to radius that aligns
  fov: 300,                                               // degrees it sees round its heading (not straight behind)
  goal: [0, 0, 0], goalWeight: 0, goalRadius: 0,          // drawn toward goal once further than goalRadius
  goalRamp: 2,                                             // (m) the goal's pull grows to full over this far past goalRadius: short for a fish holding a spot
  vortex: [0, 0, 0], vortexAxis: [0, 1, 0], vortexRadius: 4, vortexSpeed: 0, vortexHeight: 4, vortexWeight: 0,   // a mill round the axis
  //   (vortex is the column's middle; it reaches vortexHeight m either way along the axis)
  vortexTaper: 0,           // the radius at the top over the radius at the bottom, less one (0.5: half as wide again at the top)
  vortexLean: [0, 0, 0],    // m the column's top is carried off the axis (bent from the base, as a current bends a tornado)
  vortexFill: 0,            // how thick the milling shell is, a share of the radius (0: all on the ring; 0.6: ragged)
  vortexSpread: 0,          // pull of each agent toward its own level in the column (spreads it through its height)
  vortexLoose: 0,           // share of the agents away from the mill at any moment (each in turn drifts out and back)
  fleeRadius: 6, flee: 3,                                 // predators closer than fleeRadius
  avoid: 1.5, avoidWeight: 4, lookahead: 0.8,             // keep avoid m off solids, looking lookahead s ahead
  drift: 1,                                               // share of the current that carries it
  ceiling: 1e6, floor: -1e6,                              // y it keeps under and over (m)
  wander: 0.3,                                            // m/s^2 of slow random steering
  beat: 2, idleBeat: 1,                                   // tail beats per metre travelled, and per second at rest
};
