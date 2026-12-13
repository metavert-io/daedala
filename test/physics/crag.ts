// Craggy rock and its ice near a route (the crag op), against what mixed ground is.
// A face 70 deg steep, 100 m high, facing -z, with a gully down it at x = 8 (3 m deep, a few metres across); a route
// straight up it at x = 0; the crag meshed within 12 m of the route at 0.3 m and to 30 m at 0.8 m.
// 1. Craggy: the rock stands out and back from the smooth face by decimetres (a spread of at least 0.15 m, none past what
//    the blocks, swell, niches and cracks allow), a good share of it in cracks and niches, and it is faceted (blocks: many
//    convex edges), nothing not finite.
// 2. Water ice collects where water runs: the flows go downhill all the way, ice covers a minority of the rock, and more of
//    it lies in the gully than its share of the face (the fall line gathers the water there).
// 3. Icicles hang where they would: drip sites face down (under roofs and ice lips).
// 4. Levels: each level's triangles lie within its reach of the route.
import { graph } from 'daedala';

export default graph('crag', g => {
  // the face: z from 0 to 40 rises 110 m (70 deg), a gully at x = 8; the ground before and above it level
  const face = g.heightfield('face', { size: [120, 80], dx: 1, center: [0, 20], layers: { height: 'clamp(2.75 * z, 0, 110) - 3 * exp(-(x - 8) * (x - 8) / 12) * (z > 1 && z < 39)' } });
  const vol = g.sdf('face_sdf', face, { dx: 1, box: [[-45, -6, -10], [45, 116, 50]], use: 'height' });
  const route = g.generate('route_line', {
    code: () => { const P: number[] = [], ids: number[] = []; for (let i = 0; i <= 50; i++) { const t = 4 + i * 0.64, y = 2.75 * t; P.push(0, y, t - 0.6); ids.push(i); } return { P, polys: [ids], closed: false }; },
  });
  const c = g.crag('crag', [vol, route], { band: [24, 32], lods: [{ dx: 0.3, reach: 12 }, { dx: 0.8, reach: 30 }], chunk: 32, flows: { count: 30 }, seed: 2 });
  const stats = g.wrangle('crag_stats', c, {
    reads: ['P', 'N', 'ice', 'crack', 'recess', 'proud', 'edge'], writes: {},
    code: ({ n, P, N, ice, crack, recess, proud, edge, detail }) => {
      let sum = 0, sum2 = 0, cnt = 0, maxOff = 0, cracks = 0, edges = 0, iced = 0, icedGully = 0, gully = 0, nan = 0;
      for (let i = 0; i < n; i++) {
        const x = P[i * 3], y = P[i * 3 + 1];
        if (!Number.isFinite(x + y + P[i * 3 + 2] + N[i * 3])) { nan++; continue; }
        if (y < 25 || y > 85) continue;   // (away from the face's foot and top)
        const off = proud[i] - recess[i]; sum += off; sum2 += off * off; cnt++; maxOff = Math.max(maxOff, Math.abs(off));
        if (crack[i] > 0.5) cracks++; if (edge[i] > 0.5) edges++;
        const inG = Math.abs(x - 8) < 4; if (inG) gully++;
        if (ice[i] > 0.03) { iced++; if (inG) icedGully++; }
      }
      const mean = sum / cnt;
      detail.rock = { points: cnt, spread: Math.sqrt(sum2 / cnt - mean * mean), maxOff, crackShare: cracks / cnt, edgeShare: edges / cnt, nan };
      detail.ice = { share: iced / cnt, gullyShareOfIce: icedGully / Math.max(1, iced), gullyShareOfFace: gully / cnt };
      // flows downhill: every step of every flow goes down
      let up = 0, steps = 0; for (const f of detail.crag.flows) for (let k = 1; k < f.points.length; k++) { steps++; if (f.points[k][1] > f.points[k - 1][1] + 1e-6) up++; }
      detail.flows = { count: detail.crag.flows.length, steps, up };
      detail.dripN = detail.crag.drips.length;
    },
  });
  g.assert('craggy_rock', stats, { expect: ['detail.rock.spread > 0.15', 'detail.rock.maxOff < 3', 'detail.rock.crackShare > 0.05', 'detail.rock.edgeShare > 0.03', 'detail.rock.nan == 0', 'detail.rock.points > 20000'], values: ['detail.rock'] });
  g.assert('ice_where_water_runs', stats, { expect: ['detail.flows.count > 5', 'detail.flows.up == 0', 'detail.ice.share > 0.03', 'detail.ice.share < 0.45', 'detail.ice.gullyShareOfIce > 1.5 * detail.ice.gullyShareOfFace'], values: ['detail.ice', 'detail.flows'] });
  const drips = g.wrangle('crag_drips', c, {
    reads: ['P', 'N'], writes: {},
    code: ({ n, P, N, detail }) => {
      // each drip site's nearest mesh point faces down (it hangs from an underside)
      const D = detail.crag.drips; let down = 0;
      for (const d of D) { let best = 1e9, ny = 0; for (let i = 0; i < n; i += 1) { const e = (P[i * 3] - d[0]) ** 2 + (P[i * 3 + 1] - d[1]) ** 2 + (P[i * 3 + 2] - d[2]) ** 2; if (e < best) { best = e; ny = N[i * 3 + 1]; } } if (ny < -0.1) down++; }
      detail.drip = { count: D.length, down };
    },
  });
  g.assert('icicles_hang_from_undersides', drips, { expect: ['detail.drip.count > 5', 'detail.drip.down >= 0.95 * detail.drip.count'], values: ['detail.drip'] });
  const lods = g.wrangle('crag_lods', c, {
    over: 'prim', reads: ['lod', 'side'], writes: {},
    code: ({ n, lod, side, detail }) => {
      let bad = 0, l0 = 0, l1 = 0;
      for (let t = 0; t < n; t++) { if (lod[t] === 0) { l0++; if (side[t] > 12) bad++; } else { l1++; if (side[t] > 30) bad++; } }
      detail.lodCheck = { l0, l1, bad };
    },
  });
  g.assert('levels_within_reach', lods, { expect: ['detail.lodCheck.bad == 0', 'detail.lodCheck.l0 > 10000', 'detail.lodCheck.l1 > 2000'], values: ['detail.lodCheck', 'detail.crag.lods'] });
});
