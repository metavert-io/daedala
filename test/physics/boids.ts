// Boids (the boids op): a school of fish.
// - From headings spread 60 degrees either side it falls into line: polarization (the length of the mean heading) above
//   0.95; without alignment it does not.
// - It keeps its spacing: no two fish closer than half the separation distance, the typical gap near it.
// - Every fish keeps between its least and most speed.
// - Sent to a goal past a rock, it goes round: none ends inside the rock, and most reach the far side.
// - Given a vortex it mills: round the axis in the vortex's sense, near its radius (a tornado of jacks).
// - Given a tall vortex with a lean, it mills as one column: several times taller than wide, with no empty levels in it (not
//   a stack of balls), its top carried downstream by the lean.
// - A predator swimming through scatters it: the school splits round it and closes behind, leaving a hole round it
//   (no fish within 1.5 m of it).
// - With every steering weight at zero it is carried by the current exactly: its centre moves at the current's speed.
import { graph } from 'daedala';

const ball = (n: number, r: number, c: number[]) => Array.from({ length: n }, (_, i) => {
  const u = ((i * 0.618034) % 1) * 2 - 1, a = i * 2.399963, rr = r * Math.cbrt(((i * 0.7548777) % 1) + 0.001);
  return [c[0] + rr * Math.sqrt(1 - u * u) * Math.cos(a), c[1] + rr * u, c[2] + rr * Math.sqrt(1 - u * u) * Math.sin(a)];
});

export default graph('boids', g => {
  const fish = { maxSpeed: 1.6, minSpeed: 0.4, cruise: 1.0, radius: 2, separation: 0.5, align: 1.5, cohere: 0.5, maxForce: 3 };
  // a school spread at its spacing, each fish heading somewhere within 60 degrees either side of +x
  const loose = g.wrangle('loose', g.points('spawn', { positions: ball(400, 3.5, [0, 0, 0]) }), { writes: { v: 'f32x3' }, code: ({ n, v, randf }: any) => {
    for (let i = 0; i < n; i++) { const a = (randf(i) - 0.5) * 2.1, b = (randf(i + 0.5) - 0.5) * 1.2; v[i * 3] = Math.cos(a) * Math.cos(b); v[i * 3 + 1] = Math.sin(b); v[i * 3 + 2] = Math.sin(a) * Math.cos(b); }
  } });
  const school = g.boids('school', loose, { species: [fish], seconds: 10 });
  g.assert('falls_into_line', school, { expect: 'detail.boids.perSpecies[0].polarization > 0.95', values: ['detail.boids.perSpecies[0].polarization'] });
  const unaligned = g.boids('unaligned', loose, { species: [{ ...fish, align: 0 }], seconds: 10 });
  g.assert('not_without_alignment', unaligned, { expect: 'detail.boids.perSpecies[0].polarization < 0.85', values: ['detail.boids.perSpecies[0].polarization'] });
  g.assert('keeps_its_spacing', school, { expect: ['detail.boids.perSpecies[0].nearest.min > 0.5 / 2', 'within(detail.boids.perSpecies[0].nearest.mean, 0.5, 0.25)'], values: ['detail.boids.perSpecies[0].nearest'] });
  g.assert('speeds_within_limits', school, { expect: ['detail.boids.perSpecies[0].minSpeed >= 0.4 - 1e-3', 'detail.boids.perSpecies[0].maxSpeed <= 1.6 + 1e-3'], values: ['detail.boids.perSpecies[0].minSpeed', 'detail.boids.perSpecies[0].maxSpeed'] });

  // a rock (a sphere 3 m across) between the school and its goal
  const rock = g.sphere('rock', { radius: 1.5, center: [0, 0, 0], rows: 24, cols: 48 });
  const solid = g.sdf('rock_sdf', rock, { dx: 0.2, box: [[-12, -6, -6], [12, 6, 6]] });
  const west = g.points('west', { positions: ball(300, 1.2, [-7, 0, 0]) });
  const round = g.boids('round_the_rock', [west, solid], { species: [{ ...fish, goal: [7, 0, 0], goalWeight: 1.5, avoid: 0.6, lookahead: 1 }], seconds: 14 });
  g.assert('goes_round_the_rock', round, { expect: ['detail.boids.insideSolid == 0', 'detail.boids.minClearance > 0', 'detail.boids.perSpecies[0].centroid[0] > 4'], values: ['detail.boids.minClearance', 'detail.boids.perSpecies[0].centroid'] });

  // a mill: jacks round a vertical axis, 4 m out, 1.2 m/s anticlockwise seen from above (+y)
  const jacks = g.points('jacks', { positions: ball(400, 3, [0, 0, 0]) });
  const mill = g.boids('tornado', jacks, { species: [{ ...fish, vortex: [0, 0, 0], vortexRadius: 4, vortexSpeed: 1.2, vortexHeight: 2, vortexWeight: 2 }], seconds: 15 });
  g.assert('mills_round_the_axis', mill, { expect: ['detail.boids.perSpecies[0].vortex.meanTangentialSpeed > 0.8', 'within(detail.boids.perSpecies[0].vortex.meanRadius, 4, 1.2)'], values: ['detail.boids.perSpecies[0].vortex'] });

  // a jack tornado: one column 16 m tall, 2 m round at the base and wider at the top, ragged, bent 3 m along +x at the top
  const column = g.points('column', { positions: ball(600, 3, [0, 0, 0]) });
  const tall = g.boids('column_mill', column, { species: [{ ...fish, radius: 1.6, cohere: 0.15, vortex: [0, 0, 0], vortexRadius: 1.8, vortexSpeed: 1.2, vortexHeight: 8, vortexWeight: 2, vortexTaper: 0.5, vortexLean: [3, 0, 0], vortexFill: 0.5, vortexSpread: 0.4 }], seconds: 30 });
  g.assert('mills_as_one_column', tall, { expect: ['detail.boids.perSpecies[0].vortex.height > 2.2 * detail.boids.perSpecies[0].vortex.width', 'detail.boids.perSpecies[0].vortex.gaps == 0', 'detail.boids.perSpecies[0].vortex.lean[0] > 1', 'detail.boids.perSpecies[0].vortex.meanTangentialSpeed > 0.6'], values: ['detail.boids.perSpecies[0].vortex'] });

  // a predator swims through the school at 3 m/s
  const bait = g.points('bait', { positions: ball(500, 2.5, [0, 0, 0]) });
  const scatter = g.boids('scatter', bait, { species: [{ ...fish, fleeRadius: 5, flee: 4, goal: [0, 0, 0], goalWeight: 0.3, goalRadius: 3 }], predators: [{ at: [-6, 0, 0], velocity: [3, 0, 0], radius: 5 }], seconds: 3 });
  g.assert('scatters_from_a_predator', scatter, { expect: 'detail.boids.perSpecies[0].predator.nearest > 1.5', values: ['detail.boids.perSpecies[0].predator'] });

  // drifting: no steering at all, a 0.5 m/s current along z, the fish swimming 0.6 m/s along x
  const lattice = Array.from({ length: 216 }, (_, i) => [((i % 6) - 2.5) * 1.2, ((Math.floor(i / 6) % 6) - 2.5) * 1.2, (Math.floor(i / 36) - 2.5) * 1.2]);
  const drifters = g.wrangle('drifters', g.points('d0', { positions: lattice }), { writes: { v: 'f32x3' }, code: ({ n, v }: any) => { for (let i = 0; i < n; i++) v[i * 3] = 0.6; } });
  const drift = g.boids('drift', drifters, { species: [{ ...fish, separate: 0, separateOthers: 0, align: 0, cohere: 0, wander: 0, minSpeed: 0.6, cruise: 0.6, maxSpeed: 0.6 }], flow: [0, 0, 0.5], seconds: 4 });
  g.assert('carried_by_the_current', drift, { expect: ['approx(detail.boids.perSpecies[0].centroid[2], 2.0, 0.02)', 'within(detail.boids.perSpecies[0].centroid[0] - 2.4, 0, 0.05)'], values: ['detail.boids.perSpecies[0].centroid'] });
});
