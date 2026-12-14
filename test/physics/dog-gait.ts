// A dog's gaits, against what they must be. Exact answers: a route turning about to a point beside it at the least
// radius r is a half circle, pi r long; a trot's stride is its speed over its rate (1.5 m/s at the dog's rate), its duty
// the gait's, each fore landing with the hind of the other side (Hildebrand's diagonal pairs); a walk's feet land hind,
// fore of the same side, hind, fore of the other (a lateral sequence), each a quarter of a stride after the last; a foot on
// the ground does not move.
import { graph } from 'daedala';
import { dubins } from '../../src/character/quadruped.js';
import { dogSkeleton, createDogMotion } from '../../src/character/dog.js';
import { createRig, fk } from '../../src/character/rig.js';

function run(gait: string, speed: number) {
  const rig = createRig(dogSkeleton()), Q = createDogMotion(rig);
  const plan = Q.plan([{ t: 0, kind: 'stand', at: [0, 0], facing: [0, 1], mood: 'eager' }, { t: 5, kind: 'go', to: [0, 10], facing: [0, 1], gait, speed }], { ground: () => 0, seed: 1 });
  const mv: any = plan.segs.find((s: any) => s.kind === 'move');
  const ff = Q.footfalls(plan, mv).filter((f: any) => f.t - mv.t0 > 2 && f.t - mv.t0 < mv.tMove - 2);
  const lf = ff.filter((f: any) => f.leg === 'LF');
  const stride = Math.hypot(lf[2].at[0] - lf[1].at[0], lf[2].at[2] - lf[1].at[2]);
  let pairs = 0, unpaired = 0, lateral = 0, other = 0, gaps: number[] = [];
  const cyc = ['LH', 'LF', 'RH', 'RF'];
  for (let i = 1; i < ff.length; i++) { if (cyc[(cyc.indexOf(ff[i - 1].leg) + 1) % 4] === ff[i].leg) lateral++; else other++; gaps.push(ff[i].t - ff[i - 1].t); }
  for (const f of ff.filter((f: any) => f.leg[1] === 'F')) { if (ff.some((g: any) => g.leg === (f.leg === 'LF' ? 'RH' : 'LH') && Math.abs(g.t - f.t) < 0.06)) pairs++; else unpaired++; }
  let slide = 0; const prev: any = {};
  for (let k = 0; k < 8 * 60; k++) {
    const t = mv.t0 + 1 + k / 60, r = Q.pose(plan, t, {}), W = fk(rig, r.pose);
    for (const f of r.feet) { const p = W.pos[Q.legInfo[f.leg].foot]; if (f.planted && prev[f.leg]?.planted) slide = Math.max(slide, Math.hypot(p[0] - prev[f.leg].p[0], p[2] - prev[f.leg].p[2])); prev[f.leg] = { p, planted: f.planted }; }
  }
  const period = 1 / Q.spec.gaits[gait].freq(speed);
  return { stride, want: speed / Q.spec.gaits[gait].freq(speed), duty: mv.legs.LF.duty, wantDuty: Q.spec.gaits[gait].duty(speed), pairs, unpaired, lateral, other, quarter: gaps.length ? Math.max(...gaps.map(g => Math.abs(g / period - 0.25))) : 1, slide };
}

export default graph('dog-gait', g => {
  const len = (P: number[][]) => { let s = 0; for (let i = 1; i < P.length; i++) s += Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]); return s; };
  const r = g.generate('gaits', { params: {}, code: ({ detail }: any) => {
    detail.uturn = len(dubins([0, 0], 0, [0.6, 0], Math.PI, 0.3));
    detail.trot = run('trot', 1.5);
    detail.walk = run('walk', 0.85);
    return { P: [0, 0, 0] };
  } });
  g.assert('uturn_is_half_a_circle', r, { expect: 'within(detail.uturn, 0.9425, 0.006)', values: ['detail.uturn'] });
  g.assert('trot_stride_is_speed_over_rate', r, { expect: ['within(detail.trot.stride, detail.trot.want, 0.02)', 'within(detail.trot.duty, detail.trot.wantDuty, 0.000001)'], values: ['detail.trot.stride', 'detail.trot.want'] });
  g.assert('trot_in_diagonal_pairs', r, { expect: ['detail.trot.pairs >= 10', 'detail.trot.unpaired == 0'], values: ['detail.trot.pairs'] });
  g.assert('walk_lateral_sequence_quarters', r, { expect: ['detail.walk.lateral >= 20', 'detail.walk.other == 0', 'detail.walk.quarter < 0.03'], values: ['detail.walk.lateral', 'detail.walk.quarter'] });
  g.assert('planted_feet_still', r, { expect: ['detail.trot.slide < 0.003', 'detail.walk.slide < 0.003'], values: ['detail.trot.slide', 'detail.walk.slide'] });
});
