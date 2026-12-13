// Succession after a fire (the succession op): tested behaviour, where there is no closed-form answer. A 160 x 160 m slope
// burned stand-replacing on its west (severity 1 for x < 25 m, fading to 0 by x = 40 m; unburned beyond), with about 770
// trees before the fire: Douglas fir, subalpine fir and ponderosa, a lodgepole stand in the north-west, an aspen clone in
// the south-west. Measured (seed 1):
// - fireweed in the severe part peaks in year 4 at 0.38 cover; by years 15 and 20 it is down to 0.08 and 0.04;
// - on the unburned strip the canopy holds (0.83 before, 0.90 at year 60) and fireweed never covers more than 0.02;
// - conifer cover in the severe part (the species' covers added): 0.17 at year 10, 0.56 at 30, 0.82 at 60; snowbrush peaks
//   at 0.41 in year 9 and is 0.002 by 60;
// - the median fire-killed snag is down after 14.5 years for Douglas fir (cited 15.5), 9.1 for ponderosa (9.5), 9.9 for
//   lodgepole (10);
// - morels fruit in the first two springs only (t 0.73 to 1.84; 3,100 of them at t = 0.78), none on unburned ground;
// - 308 aspen sucker cohorts in year 5, every one within 15 m of a burned aspen; none from seed;
// - lodgepole seedlings in year 5: 5,700 stems/ha within 10 m of the burned serotinous lodgepoles, 1.4 stems/ha 50 m from any;
// - at most 7,600 plants alive at once (budget 60,000); with a budget of 1,500, at most 1,200.
import { graph } from 'daedala';

export default graph('succession', g => {
  const burn = g.heightfield('burn', { size: [160, 160], dx: 1, layers: { height: '0.04 * x', severity: 'clamp((40 - x) / 15, 0, 1)' } });
  // the stand: species 0 douglas, 1 ponderosa, 2 subalpine, 3 lodgepole, 4 aspen
  const stand = g.generate('stand', { params: { spacing: 5 }, code: ({ params, rand }: any) => {
    const P: number[] = [], sp: number[] = [], h: number[] = [];
    let k = 0;
    for (let z = -78; z < 78; z += params.spacing) for (let x = -78; x < 78; x += params.spacing) {
      k++;
      if (rand(k, 1) < 0.25) continue;
      const jx = x + (rand(k, 2) - 0.5) * 3, jz = z + (rand(k, 3) - 0.5) * 3, u = rand(k, 4);
      const s = jz < -30 && jx < 0 ? 3 : Math.hypot(jx + 40, jz - 40) < 12 ? 4 : u < 0.6 ? 0 : u < 0.85 ? 2 : 1;
      P.push(jx, 0, jz); sp.push(s); h.push([30, 28, 18, 20, 14][s] * (0.6 + 0.5 * rand(k, 5)));
    }
    return { P, attribs: { species: { type: 'i32', data: sp }, height: h } };
  } });

  const S = 'detail.succession', H = `${S}.history`;
  const regrowth = g.succession('regrowth', [burn, stand], { years: 60, at: 20, seed: 1 });
  g.assert('fireweed_peaks_early', regrowth, { expect: [`${S}.peak.severe.fireweed.year >= 1`, `${S}.peak.severe.fireweed.year <= 5`, `${S}.peak.severe.fireweed.cover > 0.15`, `${H}.severe.fireweed[0] == 0`], values: [`${S}.peak.severe.fireweed`] });
  g.assert('fireweed_shaded_out_by_15_20', regrowth, { expect: [`${H}.severe.fireweed[15] < 0.5 * ${S}.peak.severe.fireweed.cover`, `${H}.severe.fireweed[20] < 0.5 * ${S}.peak.severe.fireweed.cover`], values: [`${H}.severe.fireweed[15]`, `${H}.severe.fireweed[20]`] });
  g.assert('unburned_stays_forest', regrowth, { expect: [`${H}.unburned.canopy[60] > 0.6`, `${S}.peak.unburned.fireweed.cover < 0.03`], values: [`${H}.unburned.canopy[0]`, `${H}.unburned.canopy[60]`, `${S}.peak.unburned.fireweed`] });
  const conifers = (y: number) => ['douglas', 'ponderosa', 'subalpine', 'lodgepole'].map(n => `${H}.severe.${n}[${y}]`).join(' + ');
  g.assert('conifers_rise_over_decades', regrowth, { expect: [`${conifers(10)} < ${conifers(30)}`, `${conifers(30)} < ${conifers(60)}`, `${conifers(60)} > 0.6`, `${H}.severe.canopy[60] > 0.5`], values: [conifers(10), conifers(30), conifers(60)] });
  g.assert('intolerant_shrubs_shaded_out', regrowth, { expect: [`${S}.peak.severe.snowbrush.cover > 0.15`, `${H}.severe.snowbrush[60] < 0.1 * ${S}.peak.severe.snowbrush.cover`], values: [`${S}.peak.severe.snowbrush`, `${H}.severe.snowbrush[60]`] });
  g.assert('half_the_snags_down_by_the_half_fall_time', regrowth, { expect: [`within(${S}.halfFall.douglas, 15.5, 3)`, `within(${S}.halfFall.ponderosa, 9.5, 2.5)`, `within(${S}.halfFall.lodgepole, 10, 2.5)`], values: [`${S}.halfFall`] });
  g.assert('within_budget', regrowth, { expect: [`${S}.maxLive <= ${S}.budget`, 'points <= 60000'], values: [`${S}.maxLive`, 'points'] });

  // morels: the first spring after the fire, on burned ground, gone after the second
  const spring = g.succession('first_spring', [burn, stand], { years: 3, at: 0.78, seed: 1 });
  g.assert('morels_first_springs_burned_ground', spring, { expect: [`${S}.counts.morel > 100`, `${S}.morels.first > 0`, `${S}.morels.last < 2`, `${S}.morels.onUnburned == 0`], values: [`${S}.morels`, `${S}.stemsBy.morel`] });
  const third = g.succession('third_spring', [burn, stand], { years: 3, at: 2.78, seed: 1 });
  g.assert('no_morels_after_year_2', third, { expect: `${S}.counts.morel == 0` });

  // aspen suckers and lodgepole seedlings in year 5, measured against the stand
  const early = g.succession('year5', [burn, stand], { years: 5, seed: 1 });
  const reach = g.generate('reach', [early, stand], { params: { reach: 15 }, code: ({ input, params, detail }: any) => {
    const pl = input(1), st = input(2), sp = pl.attr('species'), org = pl.attr('origin'), ss = st.attr('species');
    const aspens: number[][] = [];
    for (let i = 0; i < st.n; i++) if (ss[i] === 4) aspens.push([st.P[i * 3], st.P[i * 3 + 2]]);
    let suckers = 0, beyond = 0, fromSeed = 0;
    for (let i = 0; i < pl.n; i++) {
      if (sp[i] !== 4) continue;
      if (org[i] === 0) fromSeed++;
      if (org[i] !== 1) continue;
      suckers++;
      if (Math.min(...aspens.map(a => Math.hypot(a[0] - pl.P[i * 3], a[1] - pl.P[i * 3 + 2]))) > params.reach) beyond++;
    }
    detail.aspen = { suckers, beyond, fromSeed };
    return { P: [] };
  } });
  g.assert('aspen_suckers_within_root_reach', reach, { expect: ['detail.aspen.suckers > 20', 'detail.aspen.beyond == 0', 'detail.aspen.fromSeed == 0'], values: ['detail.aspen'] });
  const density = g.generate('lodgepole_density', [early, stand], { params: { near: 10, far: 50 }, code: ({ input, params, detail }: any) => {
    const pl = input(1), st = input(2), sp = pl.attr('species'), org = pl.attr('origin'), stems = pl.attr('stems'), ss = st.attr('species');
    const lp: number[][] = [];
    for (let i = 0; i < st.n; i++) if (ss[i] === 3) lp.push([st.P[i * 3], st.P[i * 3 + 2]]);
    const dist = (x: number, z: number) => Math.min(...lp.map(a => Math.hypot(a[0] - x, a[1] - z)));
    const severe = (x: number) => x < 29;
    const sum = [0, 0], area = [0, 0];
    for (let i = 0; i < pl.n; i++) {
      if (sp[i] !== 3 || org[i] !== 0) continue;
      const x = pl.P[i * 3], z = pl.P[i * 3 + 2], d = dist(x, z);
      if (d < params.near) sum[0] += stems[i]; else if (d > params.far && severe(x)) sum[1] += stems[i];
    }
    for (let x = -79; x < 80; x += 2) for (let z = -79; z < 80; z += 2) { const d = dist(x, z); if (d < params.near) area[0] += 4; else if (d > params.far && severe(x)) area[1] += 4; }
    detail.lodgepole = { near: sum[0] / area[0] * 1e4, far: sum[1] / area[1] * 1e4, nearArea: area[0], farArea: area[1] };
    return { P: [] };
  } });
  g.assert('lodgepole_denser_near_burned_serotinous_trees', density, { expect: ['detail.lodgepole.nearArea > 1000', 'detail.lodgepole.farArea > 1000', 'detail.lodgepole.near > 2000', 'detail.lodgepole.near > 20 * max(detail.lodgepole.far, 1)'], values: ['detail.lodgepole'] });

  // a small drawing budget holds (herbs as larger clumps, seedlings in larger cohorts)
  const tight = g.succession('tight', [burn, stand], { years: 25, maxPlants: 1500, seed: 1 });
  g.assert('small_budget_holds', tight, { expect: [`${S}.maxLive <= 1500`, 'points <= 1500', `${S}.peak.severe.fireweed.cover > 0.15`], values: [`${S}.maxLive`, 'points'] });
});
