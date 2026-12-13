// Lightning (the lightning op, and the growth rule in daedala/solvers/lightning).
// - The dielectric breakdown model grown from one seed in a circle held at the other potential makes a fractal whose
//   mass-radius dimension depends on eta alone: Niemeyer, Pietronero and Wiesmann (1984, Phys. Rev. Lett. 52, 1033) found
//   1.75 +- 0.02 for eta = 1 (diffusion-limited aggregation's class, 1.71) and 1.89 +- 0.01 for eta = 0.5. Measured here,
//   eight clusters of radius 70 sites, the potential relaxed in a window round each new site as a bolt's is: 1.74 +- 0.07
//   and 1.86 +- 0.03.
// - The electrogeometric model's striking distance, 10 I^0.65 m: 91.2 m at 30 kA.
// - Strikes prefer the tallest point: under a cloud base at 400 m, a 35 m snag on top of a 20 m spur, with 20 m trees on its
//   flanks, takes 23 of 24 strikes (a tree the other). With no snag or trees the strikes spread 39 m (rms) along the spur.
// - Weak strokes get past (the electrogeometric model's shielding failures): a lone 30 m snag on the spur takes all 24 at
//   30 kA but 16 of 24 at 10 kA, whose striking distance is 45 m.
import { graph } from 'daedala';
import { growDBM } from 'daedala/solvers/lightning';

export default graph('lightning', g => {
  for (const [name, eta, D, tol] of [['dbm_eta1', 1, 1.75, 0.08], ['dbm_eta05', 0.5, 1.89, 0.06]] as const) {
    const cluster = g.generate(name, { params: { eta, radius: 70, seeds: 8 }, code: ({ params, detail }: any) => {
      const dims: number[] = [];
      let first: any = null;
      for (let s = 1; s <= params.seeds; s++) { const c = growDBM({ eta: params.eta, radius: params.radius, seed: s }); dims.push(c.massDimension); first ??= c; }
      const mean = dims.reduce((a, b) => a + b, 0) / dims.length;
      detail.dbm = { dimension: mean, spread: Math.sqrt(dims.reduce((a, b) => a + (b - mean) ** 2, 0) / dims.length), each: dims };
      const P: number[] = [];
      for (let s = 0; s < first.count; s++) P.push(first.points[s * 2], 0, first.points[s * 2 + 1]);
      return { P };
    } });
    g.assert(`${name}_dimension`, cluster, { expect: `within(detail.dbm.dimension, ${D}, ${tol})`, values: ['detail.dbm.dimension', 'detail.dbm.spread'] });
  }

  // a spur along z, 20 m high; a 35 m snag on its crest, 20 m trees down its flanks
  const spur = g.heightfield('spur', { size: [320, 320], dx: 4, layers: { height: '20 * exp(-(x * x) / 2000)' } });
  const stand = g.generate('stand', { code: () => ({ P: [0, 20, 0, -60, 20 * Math.exp(-1.8), 30, 50, 20 * Math.exp(-1.25), -40], attribs: { height: [35, 20, 20] } }) });
  const storm = g.lightning('storm', [spur, stand], { cloudHeight: 400, radius: 40, count: 24, seed: 1 });
  g.assert('strikes_the_tallest', storm, { expect: ['detail.lightning.struck[0] >= 20', 'approx(detail.lightning.strikeDistance, 91.228, 1e-4)'], values: ['detail.lightning.struck', 'detail.lightning.ground'] });
  const open = g.lightning('open', spur, { cloudHeight: 400, radius: 40, count: 24, seed: 1 });
  g.assert('open_ground_spreads', open, { expect: ['detail.lightning.ground == 24', 'detail.lightning.spread > 25'], values: ['detail.lightning.spread'] });

  const lone = g.generate('lone', { code: () => ({ P: [0, 20, 0], attribs: { height: [30] } }) });
  const strong = g.lightning('at_30kA', [spur, lone], { cloudHeight: 400, radius: 40, count: 24, seed: 1, current: 30 });
  g.assert('shields_at_30kA', strong, { expect: 'detail.lightning.struck[0] >= 22', values: ['detail.lightning.struck'] });
  const weak = g.lightning('at_10kA', [spur, lone], { cloudHeight: 400, radius: 40, count: 24, seed: 1, current: 10 });
  g.assert('weak_strokes_get_past', weak, { expect: ['detail.lightning.ground >= 3', 'detail.lightning.struck[0] >= 8'], values: ['detail.lightning.struck', 'detail.lightning.strikeDistance'] });
});
