// Cornices and snow bridges (the cornice and snowbridge ops), against what they are.
// 1. A cornice grows on the lee of a crest, out over the lee with the prevailing wind: on a sharp ridge (50 deg both sides)
//    it reaches about the overhang asked for past the crest at the crest's height, much further than the snow reaches on
//    the windward side there, and turning the wind round grows it on the other side.
// 2. Its fracture line runs behind the lip's edge (back over the crest, toward the windward side), and it is layered.
// 3. Snow bridges: thinner mid-span than at the lips, their tops sagging mid-span, wide crevasses bridged less than narrow
//    ones, and some holed where part has fallen in.
// 4. Real crevasses taper to nothing at their tips and some are short (12 m): no bridge where the gap is narrower than
//    minWidth, nothing not finite, and the far version (strip) is a light ribbon over the same stretches.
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

  // 4: tapered (width and depth 0 at both tips) and short crevasses, as a glacier's are
  const tapered = g.generate('tapered_crevasses', {
    code: () => {
      const P: number[] = [], width: number[] = [], depth: number[] = [], polys: number[][] = [];
      [[60, 3.0], [12, 1.5], [30, 0.6], [40, 4.0]].forEach(([len, wmax], k) => {
        const n = Math.max(3, Math.round(len / 2)), s0 = P.length / 3, ids: number[] = [];
        for (let i = 0; i <= n; i++) { const t = i / n, x = -len / 2 + len * t; P.push(x, 0, -40 + k * 25); const taper = Math.sin(Math.PI * t); width.push(wmax * taper); depth.push(25 * taper); ids.push(s0 + i); }
        polys.push(ids);
      });
      return { P, polys, closed: false, attribs: { width: { type: 'f32', data: width }, depth: { type: 'f32', data: depth } } };
    },
  });
  const tb = g.snowbridge('tapered_bridges', [tapered, level], { cover: 1, span: 6, holes: 1, seed: 2 });
  const ts = g.snowbridge('tapered_strips', [tapered, level], { cover: 1, span: 6, mode: 'strip' });
  const tips = g.wrangle('tapered_tips', tb, {
    reads: ['P'], writes: {},
    code: ({ n, P, detail }) => {
      // no bridge within the tips where the gap is under minWidth (sin(pi t) * wmax < 0.2: the last few metres)
      let atTip = 0; for (let i = 0; i < n; i++) { const x = P[i * 3], z = P[i * 3 + 2], k = Math.round((z + 40) / 25), len = [60, 12, 30, 40][k] ?? 0; if (Math.abs(x) > len / 2 - 0.5) atTip++; }
      detail.tips = { atTip, points: n, bridged: detail.snowbridge.crevasses.map(c => c.bridged.length) };
    },
  });
  g.assert('tapered_and_short_crevasses', tips, { expect: ['point.P.nan == 0', 'detail.tips.atTip == 0', 'detail.tips.points > 100'], values: ['detail.tips'] });
  g.assert('far_bridges_are_light_ribbons', ts, { expect: ['prims > 10', 'prims < 2000', 'point.P.nan == 0'], values: ['prims'] });

  // 5: a designed crossing: a 6 m gap, 100 m long, bridged only where its bridged attribute says (x from -6 to +6), open
  // either side of it, whatever cover and span would give
  const designed = g.generate('designed_crevasse', {
    code: () => {
      const P: number[] = [], width: number[] = [], depth: number[] = [], bridged: number[] = [], ids: number[] = [];
      for (let i = 0; i <= 50; i++) { const x = -50 + i * 2; P.push(x, 0, 0); width.push(6); depth.push(35); bridged.push(Math.abs(x) <= 6 ? 1 : 0); ids.push(i); }
      return { P, polys: [ids], closed: false, attribs: { width: { type: 'f32', data: width }, depth: { type: 'f32', data: depth }, bridged: { type: 'f32', data: bridged } } };
    },
  });
  const db = g.snowbridge('designed_bridge', [designed, level], { cover: 0.1, span: 0.5, holes: 1, sag: 0.09, lip: 1.4, mid: 0.3, seed: 4 });
  const dspan = g.wrangle('designed_span', db, {
    reads: ['P', 'span', 'thickness'], writes: {},
    code: ({ n, P, span, thickness, detail }) => {
      let x0 = Infinity, x1 = -Infinity, midTop = -1e9, lipTop = -1e9, midT = 0, mc = 0;
      for (let i = 0; i < n; i++) { const x = P[i * 3]; x0 = Math.min(x0, x); x1 = Math.max(x1, x); if (Math.abs(x) < 3) { if (span[i] > 0.9) { midTop = Math.max(midTop, P[i * 3 + 1]); midT += thickness[i]; mc++; } else if (span[i] < 0.1 && span[i] > 0) lipTop = Math.max(lipTop, P[i * 3 + 1]); } }
      detail.designed = { x0, x1, sag: lipTop - midTop, mid: mc ? midT / mc : null, bridged: detail.snowbridge.crevasses[0].bridged };
    },
  });
  g.assert('designed_crossing_bridged_where_asked', dspan, { expect: ['detail.designed.x0 > -9', 'detail.designed.x1 < 9', 'detail.designed.x0 < -4', 'detail.designed.x1 > 4', 'detail.designed.sag > 0.3', 'detail.designed.mid < 0.6'], values: ['detail.designed'] });
});
