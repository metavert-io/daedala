// The rigid worlds' options against the physics they stand for.
// Air: a 10 cm cube of expanded polystyrene (30 kg/m^3, 0.03 kg) falling in air reaches its terminal speed
// sqrt(2 m g / (rho cd A)) = sqrt(2 x 0.03 x 9.81 / (1.204 x 1.05 x 0.01)) = 6.823 m/s face down (cd 1.05, a cube face on:
// Hoerner 1965); its time constant vt / g is 0.70 s, so after 5 s it falls at it (the drag taken before each step's
// gravity holds it g dt / 2 = 0.02 m/s over). A 2 cm steel ball barely notices the air over a 1 m drop: under 4.429 m/s,
// by less than 1 %.
// Position pass: a 1 mm slab of 0.5 g under a 5 cm block of 160 g, both resting on the ground, is pressed into it by
// Rapier's soft contacts; with the pass it ends within the slop and a step's sinking of it (0.05 mm and what one step at
// 480 a second lets in before the pass, which comes after it).
// Scale: the machine's pendulum (2 pi sqrt(L / g) (1 + th^2 / 16) = 1.4212 s) swings the same at 100 units a metre.
// Checks: a pile of blocks dropped on the ground checks itself and passes.
// Measured 2026-12-20: 6.844 m/s; 4.413 m/s; the slab 0.314 mm into the ground alone, 0.067 mm with the pass; 1.4209 s.
import { graph } from 'daedala';

export default graph('rigid-options', g => {
  const ground = g.box('ground', { size: [8, 0.5, 8], center: [0, -0.25, 0] });
  const foam = g.rigid('foam', g.box('foam_cube', { size: [0.1, 0.1, 0.1], center: [0, 200, 0] }), { seconds: 5, fps: 60, substeps: 4, density: 30, air: true });
  g.assert('terminal_speed', foam, { expect: 'approx(point.v.mean.y, -6.823, 0.01)', values: ['point.v.mean.y'] });
  // (the same fall at 100 of Rapier's units a metre, in the rigid op and in the machine: the same terminal speed)
  const foam100 = g.rigid('foam_100', g.box('foam_cube_100', { size: [0.1, 0.1, 0.1], center: [0, 200, 0] }), { seconds: 5, fps: 60, substeps: 4, density: 30, air: true, scale: 100 });
  g.assert('terminal_speed_at_100_units', foam100, { expect: 'approx(point.v.mean.y, -6.823, 0.01)', values: ['point.v.mean.y'] });
  const foamMachine = (scale: number) => g.machine(`foam_machine_${scale}`, [], { seconds: 5, rate: 240, air: true, scale, bodies: [{ name: 'foam', at: [0, 200, 0], canSleep: false, shapes: [{ box: [0.05, 0.05, 0.05], mass: 0.03 }] }], measures: [{ name: 'v', kind: 'speed', of: 'foam' }] });
  g.assert('machine_terminal_speed', foamMachine(1), { expect: 'approx(detail.machine.measures.v.final, 6.823, 0.01)', values: ['detail.machine.measures.v.final'] });
  g.assert('machine_terminal_speed_at_100_units', foamMachine(100), { expect: 'approx(detail.machine.measures.v.final, 6.823, 0.01)', values: ['detail.machine.measures.v.final'] });
  const ball = (name: string, air: boolean) => g.rigid(name, g.sphere(`${name}_ball`, { radius: 0.01, center: [0, 1, 0] }), { seconds: Math.sqrt(2 / 9.81), fps: 600, substeps: 1, density: 7850, ...(air ? { air: true } : {}) });
  g.assert('steel_ball_in_air', ball('steel_air', true), { expect: ['point.v.mean.y > -4.429', 'point.v.mean.y < -4.40'], values: ['point.v.mean.y'] });

  const pressed = (name: string, pass: boolean) => g.rigid(name, [g.merge(`${name}_pile`, [
    g.box(`${name}_slab`, { size: [0.02, 0.001, 0.02], center: [0, 0.0005, 0] }),
    g.box(`${name}_block`, { size: [0.05, 0.05, 0.05], center: [0.005, 0.0255, 0] })]), ground], { seconds: 1, fps: 60, substeps: 8, density: 1280, restitution: 0, size: 0.02, ...(pass ? { positionPass: true } : {}) });
  g.assert('rapier_lets_it_in', pressed('pressed_alone', false), { expect: 'bbox.min.y < -0.0002', values: ['bbox.min.y'] });
  g.assert('pass_keeps_it_out', pressed('pressed_pass', true), { expect: 'bbox.min.y > -0.0001', values: ['bbox.min.y', 'detail.rigid.options.positionPass.deepestMm'] });

  const L = 0.5, th = 10 * Math.PI / 180;
  const swing = g.machine('pendulum_scaled', [], {
    seconds: 3, rate: 1200, scale: 100,
    bodies: [{ name: 'bob', at: [L * Math.sin(th), 1 - L * Math.cos(th), 0], shapes: [{ sphere: 0.01 }], material: 'steel', canSleep: false }],
    ropes: [{ name: 'string', ends: [{ body: 'bob' }, { world: [0, 1, 0] }] }],
    measures: [{ name: 'x', kind: 'x', of: 'bob' }],
    stages: [
      { name: 'first', when: { measure: ['x', '<', 0] } },
      { name: 'second', when: { all: [{ stage: 'first' }, { measure: ['x', '>', 0] }] } },
      { name: 'third', when: { all: [{ stage: 'second' }, { measure: ['x', '<', 0] }] } }],
  });
  g.assert('pendulum_period_at_100_units', swing, { expect: 'approx(detail.machine.stages.third.t - detail.machine.stages.first.t, 1.4212, 0.005)', values: ['detail.machine.stages.third.t - detail.machine.stages.first.t'] });

  const pile = g.rigid('pile', [g.merge('pile_blocks', [0, 1, 2, 3].map(i => g.box(`pile_${i}`, { size: [0.2, 0.2, 0.2], center: [0.05 * i, 0.5 + 0.3 * i, 0.03 * i] }))), ground], { seconds: 2, checks: true });
  g.assert('pile_checks_itself', pile, { expect: ['detail.rigid.options.checks.mass.bodies == 4', 'detail.rigid.options.checks.energy.steps == 480'], values: ['detail.rigid.options.checks.energy', 'detail.rigid.options.checks.momentum'] });
});
