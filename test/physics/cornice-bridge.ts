// Cornices and snow bridges (the cornice and snowbridge ops), against what they are.
// 1. A cornice grows on the lee of a crest, out over the lee with the prevailing wind: on a sharp ridge (50 deg both sides)
//    it reaches about the overhang asked for past the crest at the crest's height, much further than the snow reaches on
//    the windward side there, and turning the wind round grows it on the other side.
// 2. Its fracture line runs behind the lip's edge (back over the crest, toward the windward side), and it is layered.
// 3. Snow bridges: thinner mid-span than at the lips, their tops sagging mid-span, wide crevasses bridged less than narrow
//    ones, and some holed where part has fallen in.
import { graph } from 'daedala';

export default graph('cornice-bridge', g => {
  // 1, 2: a sharp symmetric ridge along z (crest at x = 0, 40 m high, 50 deg both sides)
  const ridge = g.heightfield('ridge', { size: [120, 60], dx: 1, layers: { height: 'max(40 - 1.19 * abs(x), 0)' } });
  const east = g.cornice('east', ridge, { toward: 0, windSpeed: 16, overhang: 4, temperature: -6, minLength: 10, voxel: 0.3 });
  const west = g.cornice('west', ridge, { toward: 180, windSpeed: 16, overhang: 4, temperature: -6, minLength: 10, voxel: 0.3 });
  const side = (name, node) => g.wrangle(name, node, {
    reads: ['P', 'crack', 'strata'], writes: {},
    code: ({ n, P, crack, strata, detail }) => {
      // at the crest's height (within 2 m of its top), how far the snow reaches each way; the crack's place; the strata
      let top = -1e9; for (let i = 0; i < n; i++) top = Math.max(top, P[i * 3 + 1]);
      let east = 0, west = 0, cx = 0, cc = 0, smin = 1, smax = 0;
      for (let i = 0; i < n; i++) {
        const x = P[i * 3], y = P[i * 3 + 1];
        if (y > top - 2) { east = Math.max(east, x); west = Math.max(west, -x); }
        if (crack[i] > 0.5) { cx += x; cc++; }
        smin = Math.min(smin, strata[i]); smax = Math.max(smax, strata[i]);
      }
      detail.side = { east, west, crackX: cc ? cx / cc : null, crackPoints: cc, strata: [smin, smax] };
    },
  });
  const e = side('east_side', east), w = side('west_side', west);
  g.assert('cornice_in_the_lee', e, { expect: ['approx(detail.side.east, 4, 0.3)', 'detail.side.east > 2 * detail.side.west', 'approx(detail.cornice.maxOverhang, 4, 0.3)'], values: ['detail.side', 'detail.cornice.maxOverhang'] });
  g.assert('wind_turned_cornice_turned', w, { expect: ['approx(detail.side.west, 4, 0.3)', 'detail.side.west > 2 * detail.side.east', 'detail.side.crackX > -0.5'], values: ['detail.side'] });
  g.assert('crack_behind_the_edge_and_layers', e, { expect: ['detail.side.crackPoints > 20', 'detail.side.crackX < 0.5', 'detail.side.strata[1] > 0.9'], values: ['detail.side'] });

  // 3: three straight crevasses across a level glacier, 0.8, 2.2 and 5 m wide, 120 m long
  const cracks = g.generate('crevasses', {
    params: {},
    code: () => {
      const pts = [], width = [], depth = [], prims = [];
      [0.8, 2.2, 5].forEach((wd, k) => { const z = -30 + k * 30, start = pts.length / 3; for (let i = 0; i <= 24; i++) { pts.push(-60 + i * 5, 0, z); width.push(wd); depth.push(25); } prims.push([...Array(25).keys()].map(i => start + i)); });
      return { P: pts, polys: prims, closed: false, attribs: { width: { type: 'f32', data: width }, depth: { type: 'f32', data: depth } } };
    },
  });
  const level = g.heightfield('glacier', { size: [160, 120], dx: 2, layers: { height: 0 } });
  const bridges = g.snowbridge('bridges', [cracks, level], { cover: 0.8, span: 2.5, holes: 1, seed: 3 });
  const shape = g.wrangle('bridge_shape', bridges, {
    reads: ['P', 'thickness', 'span', 'bridge'], writes: {},
    code: ({ n, P, thickness, span, bridge, detail }) => {
      const per = [0, 1, 2].map(() => ({ midT: 0, mc: 0, lipT: 0, lc: 0, midTop: -1e9, lipTop: -1e9 }));
      for (let i = 0; i < n; i++) {
        const b = per[bridge[i]];
        if (span[i] > 0.9) { b.midT += thickness[i]; b.mc++; b.midTop = Math.max(b.midTop, P[i * 3 + 1]); }
        else if (span[i] < 0.1 && span[i] > 0) { b.lipT += thickness[i]; b.lc++; b.lipTop = Math.max(b.lipTop, P[i * 3 + 1]); }
      }
      detail.shape = per.map(b => ({ mid: b.mc ? b.midT / b.mc : null, lip: b.lc ? b.lipT / b.lc : null, sag: b.lipTop - b.midTop }));
    },
  });
  g.assert('bridges_thin_and_sag_mid_span', shape, { expect: ['detail.shape[1].mid < 0.5 * detail.shape[1].lip', 'detail.shape[1].sag > 0.05', 'detail.shape[2].sag > detail.shape[1].sag'], values: ['detail.shape'] });
  const share = g.wrangle('bridged_share', bridges, {
    reads: [], writes: {},
    code: ({ detail }) => { detail.share = detail.snowbridge.crevasses.map(c => c.bridged.reduce((t, [a, b]) => t + b - a, 0) / c.length); },
  });
  g.assert('wide_gaps_bridged_less_and_holed', share, { expect: ['detail.share[0] > detail.share[2]', 'detail.share[0] > 0.4', 'detail.snowbridge.holes > 0'], values: ['detail.share', 'detail.snowbridge.holes'] });
});
