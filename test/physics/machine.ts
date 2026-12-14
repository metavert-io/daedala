// The machine (rigid bodies on Rapier, with ropes over pulleys) against Newton.
// Pendulum: a small steel bob on a 0.5 m rope let go at 10 degrees swings with the period 2 pi sqrt(L / g) (1 + th^2 / 16)
// = 1.4212 s (the first correction for amplitude); one period is the time between its first and third crossings of the
// vertical.
// Atwood: 0.3 kg and 0.2 kg on a rope over two pulleys accelerate at g (m1 - m2) / (m1 + m2) = 1.962 m/s^2, so the heavier
// one is 0.2453 m lower after 0.5 s; the rope pulls with 2 m1 m2 g / (m1 + m2) = 2.3544 N.
// Rolling: a ball rolling without slipping down a 10 degree slope (no rolling resistance) gains 5/7 g sin 10 = 1.2168 m/s
// each second.
// Measured 2026-12-13: period 1.4209 s; 0.2455 m down, 2.3546 N; 1.2155 m/s.
import { graph } from 'daedala';

export default graph('machine', g => {
  const L = 0.5, th = 10 * Math.PI / 180;
  const swing = g.machine('pendulum', [], {
    seconds: 3, rate: 1200,
    bodies: [{ name: 'bob', at: [L * Math.sin(th), 1 - L * Math.cos(th), 0], shapes: [{ sphere: 0.01 }], material: 'steel', canSleep: false }],
    ropes: [{ name: 'string', ends: [{ body: 'bob' }, { world: [0, 1, 0] }] }],
    measures: [{ name: 'x', kind: 'x', of: 'bob' }],
    stages: [
      { name: 'first', when: { measure: ['x', '<', 0] } },
      { name: 'second', when: { all: [{ stage: 'first' }, { measure: ['x', '>', 0] }] } },
      { name: 'third', when: { all: [{ stage: 'second' }, { measure: ['x', '<', 0] }] } }],
  });
  g.assert('pendulum_period', swing, { expect: 'approx(detail.machine.stages.third.t - detail.machine.stages.first.t, 1.4212, 0.005)', values: ['detail.machine.stages.third.t - detail.machine.stages.first.t'] });

  const atwood = g.machine('atwood', [], {
    seconds: 0.5, rate: 600,
    bodies: [
      { name: 'heavy', at: [-0.1, 0.5, 0], mass: 0.3, shapes: [{ box: [0.02, 0.02, 0.02] }] },
      { name: 'light', at: [0.1, 0.5, 0], mass: 0.2, shapes: [{ box: [0.02, 0.02, 0.02] }] }],
    ropes: [{ name: 'rope', ends: [{ body: 'heavy', at: [-0.1, 0.52, 0] }, { body: 'light', at: [0.1, 0.52, 0] }], over: [[-0.1, 1, 0], [0.1, 1, 0]] }],
    measures: [{ name: 'y', kind: 'height', of: 'heavy' }, { name: 'pull', kind: 'tension', of: 'rope' }],
  });
  g.assert('atwood_drop', atwood, { expect: ['approx(0.5 - detail.machine.measures.y.final, 0.2453, 0.01)', 'approx(detail.machine.measures.pull.final, 2.3544, 0.01)'], values: ['0.5 - detail.machine.measures.y.final', 'detail.machine.measures.pull.final'] });

  const a = 10 * Math.PI / 180, s = Math.sin(a), c = Math.cos(a), r = 0.02;
  const rolling = g.machine('rolling', [], {
    seconds: 1, rate: 600,
    bodies: [
      { name: 'slope', kind: 'fixed', rotate: [0, 0, -10], shapes: [{ box: [2, 0.05, 0.3] }], material: 'oak' },
      { name: 'ball', at: [-1.5 * c + (0.05 + r) * s, 1.5 * s + (0.05 + r) * c, 0], shapes: [{ sphere: r }], material: 'steel', rolling: 0 }],
    measures: [{ name: 'v', kind: 'speed', of: 'ball' }],
  });
  g.assert('rolling_incline', rolling, { expect: 'approx(detail.machine.measures.v.final, 1.2168, 0.01)', values: ['detail.machine.measures.v.final'] });
});
